# NYS Campaign Finance Tracker

A full-stack platform for analyzing ~400k NYC campaign finance donor records. Performs entity resolution to deduplicate donors, detects donation communities via graph analysis, and identifies coordinated giving patterns through temporal burst detection.

## Architecture

```
Frontend (React/Vite :5173)
    ↓ API calls
Backend (Express :3001)
    ↓ enqueues jobs          ↓ queries
BullMQ Workers ←→ Redis (:6379)    PostgreSQL (:5433)
    ↓ HTTP
Resolution Service (FastAPI :8000)
```

| Layer | Stack |
|---|---|
| Frontend | React 18, React Router 6, Recharts, TypeScript, Vite |
| Backend | Express, Knex.js, TypeScript |
| Workers | BullMQ, ioredis |
| Resolution | FastAPI, SQLAlchemy, NetworkX, python-louvain, jellyfish, thefuzz |
| Database | PostgreSQL 16 (pg_trgm for fuzzy search) |
| Cache/Queue | Redis 7 |

## Getting Started

### Prerequisites

- Node.js 20+
- Docker & Docker Compose
- [Fly CLI](https://fly.io/docs/flyctl/install/) (`flyctl`) — for database access

### 1. Start local services

```bash
docker compose up -d
```

This starts Redis (port 6379). PostgreSQL is hosted on Fly.io.

### 2. Connect to the Fly Postgres database

The database runs on Fly.io. To access it locally, open a proxy tunnel:

```bash
fly proxy 15432:5432 --app nys-campfin-db
```

Keep this running in a separate terminal. The backend connects to `localhost:15432`.

### 3. Backend setup

```bash
cd backend
cp .env.example .env
npm install
```

Update `backend/.env` with the Fly Postgres connection:

```
DATABASE_URL=postgres://nys_campfin_resolution:<password>@localhost:15432/nys_campfin_resolution
REDIS_URL=redis://localhost:6379
PORT=3001
RESOLUTION_SERVICE_URL=https://nys-campfin-resolution.fly.dev
RESOLUTION_API_TOKEN=<token>
```

Run migrations (only needed once or after schema changes):

```bash
npx tsx node_modules/.bin/knex migrate:latest --knexfile src/db/knexfile.ts
```

Start the API server:

```bash
npm run dev
```

### 4. Frontend setup

```bash
cd frontend
npm install
npm run dev
```

### 5. Start the background worker

```bash
cd backend
npm run worker:dev
```

### 6. Load data / run resolution

Use the Operations page at `http://localhost:5173/resolution`:

- **Data Sync** — fetches ~840k rows of contribution data from the NYC Campaign Finance Board
- **Entity Resolution** — runs the ML pipeline on Fly.io (no local compute needed)

Or trigger via the API:

```bash
curl -X POST http://localhost:3001/api/resolution/sync   # data sync
curl -X POST http://localhost:3001/api/resolution/run    # entity resolution
```

### Running resolution locally (optional)

To run the resolution service locally instead of on Fly.io:

```bash
cd resolution
python -m venv venv
source venv/bin/activate
pip install -r requirements.txt
python src/main.py
```

Then set `RESOLUTION_SERVICE_URL=http://localhost:8000` in `backend/.env`.

### Fully local setup (without Fly.io)

To run everything locally including the database:

```bash
docker compose up -d   # starts both PostgreSQL (:5433) and Redis (:6379)
```

Use the local database URL in `backend/.env`:

```
DATABASE_URL=postgres://campfin:campfin_dev@localhost:5433/nys_campaign_finance
RESOLUTION_SERVICE_URL=http://localhost:8000
```

You'll need to run the resolution service locally (see above).

## Data Pipeline

### Data Sync

Fetches CSV contribution data from the NYC Campaign Finance Board for election cycles 2017, 2021, and 2025. Parses and batch-inserts donor records, candidate records, and contribution transactions into PostgreSQL.

### Entity Resolution

The resolution pipeline processes ~400k raw donor records through five stages:

**Stage 1 — Blocking**
Reduces the O(n^2) comparison space using three blocking strategies:
- Soundex on last name (phonetic matching)
- 5-digit ZIP code prefix grouping
- First employer token matching

Large blocks (>200 records) use a sorted-neighborhood approach with a sliding window of 20.

**Stage 2 — Pairwise Similarity**
Within each block, records are compared using five weighted signals:

| Signal | Weight | Method |
|---|---|---|
| Name | 0.35 | Jaro-Winkler distance |
| Address | 0.25 | Token-set ratio |
| ZIP | 0.15 | Exact 5-digit match |
| Employer | 0.15 | Token-set ratio |
| Occupation | 0.10 | Fuzzy ratio |

Pairs scoring above the 0.82 threshold are considered matches.

**Stage 3 — Transitive Clustering**
Union-Find with path compression groups matched pairs into entity clusters. Each cluster gets a canonical name and address chosen by frequency.

**Stage 4 — Community Detection**
Builds a co-donation graph (entities linked by shared candidate contributions) and runs the Louvain algorithm for community detection via modularity optimization.

**Stage 5 — Temporal Burst Detection**
Identifies groups of 3+ entities donating to the same candidate within a 7-day sliding window, flagging potential coordinated giving patterns.

### Configuration

Resolution parameters are tunable in `resolution/src/config.py`:

```python
MATCH_THRESHOLD = 0.82        # minimum similarity score for a match
MAX_BLOCK_SIZE = 200          # sorted-neighborhood window cap
SORTED_NEIGHBORHOOD_WINDOW = 20
DONOR_BATCH_SIZE = 50_000     # donors loaded per batch
COMMIT_BATCH_SIZE = 5_000     # rows per DB commit batch
```

## Background Workers

Heavy processes (data sync and entity resolution) run in an isolated BullMQ worker process, separate from the API server:

- **Crash isolation** — worker failures don't bring down the API
- **Automatic retry** — 3 attempts with exponential backoff (5s, 10s, 20s)
- **Lock keep-alive** — extends BullMQ locks every 30s during long-running jobs
- **Progress tracking** — job status and stats stored in `process_runs` table
- **Stale run cleanup** — on restart, marks interrupted jobs as failed

Start the worker:

```bash
cd backend
npm run worker:dev   # with file watching
npm run worker       # production
```

## Database Schema

### Core Tables

- **`candidates`** — campaign candidates (name, office, party, election year)
- **`donors_raw`** — raw as-filed donor records (~400k rows)
- **`contributions`** — individual contribution transactions
- **`donor_entities`** — resolved/clustered donor identities
- **`entity_edges`** — similarity pairs between entities
- **`process_runs`** — job execution history for data sync and resolution

### Key Indexes

- Trigram GIN index on `donors_raw.name` for fuzzy text search
- Unique constraint on `(name, address, source)` for donor deduplication
- Indexes on contribution dates, candidates, and entity foreign keys

## API Endpoints

### Candidates
- `GET /api/candidates` — list with filters (office, year, party, search)
- `GET /api/candidates/:id` — detail with top donors

### Donors
- `GET /api/donors` — browse raw donor records
- `GET /api/donors/search?q=` — fuzzy text search via pg_trgm
- `GET /api/donors/entities` — list resolved entities
- `GET /api/donors/entities/:id` — entity detail with aliases

### Contributions
- `GET /api/contributions` — list with filters (candidate, entity, date range, amount)
- `GET /api/contributions/stats` — aggregation stats

### Network Analysis
- `GET /api/networks/matrix` — entity-candidate contribution matrix
- `GET /api/networks/entities/:id` — entity connections and co-donors
- `GET /api/networks/communities` — list detected communities
- `GET /api/networks/communities/:id` — community detail with temporal patterns
- `GET /api/networks/graph` — force graph node/edge data

### Operations
- `GET /api/resolution/status` — database counts, active runs, last sync/resolution
- `GET /api/resolution/runs` — job execution history
- `POST /api/resolution/run` — trigger entity resolution (enqueued via BullMQ)
- `POST /api/resolution/sync` — trigger data sync (enqueued via BullMQ)

## Frontend Pages

| Route | Page | Description |
|---|---|---|
| `/` | Candidates | Searchable, sortable candidate list with filters |
| `/candidates/:id` | Candidate Detail | Top donors and contribution breakdown |
| `/donors` | Donor Search | Browse + fuzzy search across raw donor records |
| `/network` | Network Matrix | Entity-candidate contribution heatmap |
| `/network/entities/:id` | Entity Detail | Resolved entity profile, aliases, co-donors |
| `/communities` | Communities | Louvain community browser with member/candidate details |
| `/graph` | Force Graph | Interactive force-directed network visualization |
| `/resolution` | Operations | Data pipeline status, sync/resolution triggers, run history |
| `/methodology` | Methodology | Algorithm documentation and data source details |

## Environment Variables

### Backend (`backend/.env`)

```
DATABASE_URL=postgres://nys_campfin_resolution:<password>@localhost:15432/nys_campfin_resolution
REDIS_URL=redis://localhost:6379
PORT=3001
RESOLUTION_SERVICE_URL=https://nys-campfin-resolution.fly.dev
RESOLUTION_API_TOKEN=<token>
```

### Resolution Service (Fly.io)

Configured via `fly secrets`:

| Secret | Purpose |
|---|---|
| `DATABASE_URL` | Fly Postgres connection (auto-attached) |
| `RESOLUTION_API_TOKEN` | Bearer token for API auth |

### Resolution Service (local)

Uses `DATABASE_URL` from environment. Defaults to `postgresql://campfin:campfin_dev@localhost:5433/nys_campaign_finance`.

## Project Structure

```
├── docker-compose.yml          # PostgreSQL + Redis
├── backend/
│   ├── src/
│   │   ├── index.ts            # Express server
│   │   ├── db/
│   │   │   ├── connection.ts   # Knex instance
│   │   │   ├── knexfile.ts     # DB config + migration paths
│   │   │   └── migrations/     # Schema migrations
│   │   ├── routes/
│   │   │   ├── candidates.ts
│   │   │   ├── contributions.ts
│   │   │   ├── donors.ts
│   │   │   ├── networks.ts
│   │   │   └── resolution.ts   # Operations + job triggers
│   │   ├── scrapers/
│   │   │   └── nyc-cfb.ts      # NYC CFB CSV importer
│   │   └── workers/
│   │       ├── queues.ts       # BullMQ queue definitions
│   │       └── worker.ts       # Background job handlers
│   └── package.json
├── resolution/
│   ├── src/
│   │   ├── main.py             # FastAPI endpoints
│   │   ├── resolver.py         # Core resolution algorithm
│   │   └── config.py           # Tunable parameters
│   └── requirements.txt
└── frontend/
    ├── src/
    │   ├── main.tsx            # Router setup
    │   ├── App.tsx             # Layout + navigation
    │   ├── hooks/useApi.ts     # Data fetching hook
    │   └── pages/              # 9 page components
    └── package.json
```

## Data Sources

All data comes from the [NYC Campaign Finance Board](https://www.nyccfb.info/DataLibrary) public filings. The system imports contribution CSVs for the 2017, 2021, and 2025 election cycles.

## Limitations

- Entity resolution is probabilistic — some matches may be false positives or missed
- Currently limited to NYC CFB data (NYS Board of Elections data not yet integrated)
- Contributor information is self-reported and may contain errors
- Community detection identifies statistical patterns, not necessarily intentional coordination
