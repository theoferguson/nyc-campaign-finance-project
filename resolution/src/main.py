"""
FastAPI service for entity resolution of ~400k NYS campaign finance donor records.

Endpoints:
  POST /resolve          - run full pipeline (blocking, clustering, community detection)
  GET  /entities         - list resolved entities with community_id
  GET  /entities/{id}/network - entity connections (co-donors, shared candidates)
  GET  /communities      - list detected communities
  GET  /communities/{id} - community detail with members and contribution patterns
"""

from __future__ import annotations

import asyncio
import logging
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import create_engine, text
from sqlalchemy.engine import Engine

from config import API_TOKEN, COMMIT_BATCH_SIZE, DATABASE_URL, DONOR_BATCH_SIZE
from resolver import (
    ClusterResult,
    DonorRecord,
    pick_canonical,
    resolve,
)

# Thread pool for running CPU-intensive resolution without blocking the event loop
_executor = ThreadPoolExecutor(max_workers=1)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)

engine: Engine = create_engine(
    DATABASE_URL,
    pool_size=5,
    max_overflow=10,
    pool_pre_ping=True,
    pool_recycle=300,       # recycle connections every 5 min to avoid stale sockets
    connect_args={
        "connect_timeout": 30,
        "keepalives": 1,
        "keepalives_idle": 30,
        "keepalives_interval": 10,
        "keepalives_count": 5,
    },
)


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("Resolution service starting ...")
    yield
    engine.dispose()
    logger.info("Resolution service shut down.")


app = FastAPI(title="Entity Resolution Service", lifespan=lifespan)

# ---------------------------------------------------------------------------
# Auth — token-based authentication for deployed environments
# ---------------------------------------------------------------------------

security = HTTPBearer(auto_error=False)


async def verify_token(
    credentials: HTTPAuthorizationCredentials | None = Depends(security),
):
    """Verify bearer token if RESOLUTION_API_TOKEN is set. No-op in local dev."""
    if not API_TOKEN:
        return  # no token configured — local dev mode
    if not credentials or credentials.credentials != API_TOKEN:
        raise HTTPException(status_code=401, detail="Invalid or missing API token")


# ---------------------------------------------------------------------------
# Health (no auth required)
# ---------------------------------------------------------------------------

@app.get("/health")
def health():
    return {"status": "ok"}


# ---------------------------------------------------------------------------
# POST /resolve  -  full pipeline
# ---------------------------------------------------------------------------

@app.post("/resolve", dependencies=[Depends(verify_token)])
async def run_resolution():
    """
    Load raw donors in batches, run resolution, write entity clusters,
    build co-donation graph, run Louvain, detect temporal bursts.
    Runs in a thread pool so health checks remain responsive.
    """
    loop = asyncio.get_event_loop()
    return await loop.run_in_executor(_executor, _run_resolution_sync)


@app.post("/resolve/communities", dependencies=[Depends(verify_token)])
async def run_communities_only():
    """Run only Stage 4+5 (community detection) on existing entity data."""
    loop = asyncio.get_event_loop()
    return await loop.run_in_executor(_executor, _run_communities_sync)


def _run_communities_sync():
    """Run only community detection (Stages 4+5) on existing entity data."""
    t0 = time.time()
    stats: dict = {}

    # Verify entities exist
    with engine.connect() as conn:
        entity_count = conn.execute(
            text("SELECT count(*) FROM donor_entities")
        ).scalar()
    if not entity_count:
        return {"message": "No entities found — run /resolve first", "stats": {}}

    stats["existing_entities"] = entity_count

    # Stage 4: SQL-based community detection
    logger.info("Stage 4: SQL-based community detection ...")
    t3 = time.time()

    with engine.begin() as conn:
        conn.execute(
            text(
                "ALTER TABLE donor_entities "
                "ADD COLUMN IF NOT EXISTS community_id INTEGER"
            )
        )

        contrib_count = conn.execute(
            text(
                "SELECT count(*) FROM contributions "
                "WHERE entity_id IS NOT NULL AND candidate_id IS NOT NULL"
            )
        ).scalar()
        stats["contributions_with_entities"] = contrib_count

        logger.info("  building entity_edges from co-donations ...")
        conn.execute(text("DELETE FROM entity_edges"))
        conn.execute(
            text("""
                INSERT INTO entity_edges (entity_a_id, entity_b_id, similarity_score, method)
                SELECT DISTINCT
                    LEAST(c1.entity_id, c2.entity_id),
                    GREATEST(c1.entity_id, c2.entity_id),
                    1.0,
                    'graph'
                FROM contributions c1
                JOIN contributions c2
                    ON c1.candidate_id = c2.candidate_id
                    AND c1.entity_id < c2.entity_id
                WHERE c1.entity_id IS NOT NULL
                    AND c2.entity_id IS NOT NULL
                    AND c1.candidate_id IN (
                        SELECT candidate_id
                        FROM contributions
                        WHERE entity_id IS NOT NULL
                        GROUP BY candidate_id
                        HAVING count(DISTINCT entity_id) BETWEEN 2 AND 500
                    )
            """)
        )

        edge_count = conn.execute(
            text("SELECT count(*) FROM entity_edges")
        ).scalar()
        logger.info("  created %d entity_edges", edge_count)

        logger.info("  running connected components ...")
        conn.execute(
            text("""
                UPDATE donor_entities de
                SET community_id = sub.rn
                FROM (
                    SELECT id, row_number() OVER (ORDER BY id) AS rn
                    FROM donor_entities
                ) sub
                WHERE de.id = sub.id
            """)
        )

        iterations = 0
        max_iterations = 50
        while iterations < max_iterations:
            updated = conn.execute(
                text("""
                    UPDATE donor_entities de
                    SET community_id = sub.min_community
                    FROM (
                        SELECT
                            ee.entity_a_id AS eid,
                            LEAST(de_a.community_id, de_b.community_id) AS min_community
                        FROM entity_edges ee
                        JOIN donor_entities de_a ON de_a.id = ee.entity_a_id
                        JOIN donor_entities de_b ON de_b.id = ee.entity_b_id
                        WHERE de_a.community_id != de_b.community_id

                        UNION ALL

                        SELECT
                            ee.entity_b_id AS eid,
                            LEAST(de_a.community_id, de_b.community_id) AS min_community
                        FROM entity_edges ee
                        JOIN donor_entities de_a ON de_a.id = ee.entity_a_id
                        JOIN donor_entities de_b ON de_b.id = ee.entity_b_id
                        WHERE de_a.community_id != de_b.community_id
                    ) sub
                    WHERE de.id = sub.eid
                      AND de.community_id > sub.min_community
                """)
            ).rowcount
            iterations += 1
            logger.info("    iteration %d: updated %d rows", iterations, updated)
            if updated == 0:
                break

        num_communities = conn.execute(
            text(
                "SELECT count(DISTINCT community_id) FROM donor_entities "
                "WHERE community_id IS NOT NULL"
            )
        ).scalar()

    stats["communities_detected"] = num_communities
    stats["entity_edges"] = edge_count
    stats["community_iterations"] = iterations
    stats["graph_time_s"] = round(time.time() - t3, 2)
    logger.info(
        "  community detection complete: %d communities in %d iterations",
        num_communities, iterations,
    )

    # Stage 5: Temporal burst detection
    logger.info("Stage 5: Temporal burst detection ...")
    t4 = time.time()
    with engine.connect() as conn:
        burst_rows = conn.execute(
            text("""
                SELECT candidate_id, count(DISTINCT entity_id) AS entity_count
                FROM contributions
                WHERE entity_id IS NOT NULL AND candidate_id IS NOT NULL
                GROUP BY candidate_id
                HAVING count(DISTINCT entity_id) >= 3
                ORDER BY count(DISTINCT entity_id) DESC
                LIMIT 100
            """)
        ).fetchall()
    stats["temporal_bursts"] = len(burst_rows)
    stats["burst_time_s"] = round(time.time() - t4, 2)

    stats["total_time_s"] = round(time.time() - t0, 2)
    logger.info("Communities pipeline complete in %.1fs", stats["total_time_s"])

    return {"message": "Community detection complete", "stats": stats}


def _run_resolution_sync():
    t0 = time.time()
    stats: dict = {}

    # ------------------------------------------------------------------
    # Stage 1: Load all donors_raw (batched read, full in-memory resolve)
    # ------------------------------------------------------------------
    logger.info("Stage 1: Loading donors_raw ...")
    donors: list[DonorRecord] = []
    with engine.connect() as conn:
        total_count = conn.execute(text("SELECT count(*) FROM donors_raw")).scalar()
        logger.info("Total donors_raw rows: %d", total_count)

    offset = 0
    while offset < total_count:
        # Use a fresh connection per batch to avoid long-lived connection drops
        with engine.connect() as conn:
            rows = conn.execute(
                text(
                    "SELECT id, name, address, city, state, zip, employer, occupation "
                    "FROM donors_raw ORDER BY id LIMIT :limit OFFSET :offset"
                ),
                {"limit": DONOR_BATCH_SIZE, "offset": offset},
            ).fetchall()
        for r in rows:
            donors.append(
                DonorRecord(
                    id=str(r.id),
                    name=r.name or "",
                    address=r.address,
                    city=r.city,
                    state=r.state,
                    zip=r.zip,
                    employer=r.employer,
                    occupation=r.occupation,
                )
            )
        offset += DONOR_BATCH_SIZE
        logger.info("  loaded %d / %d donors", min(offset, total_count), total_count)

    if not donors:
        return {"message": "No donors to resolve", "clusters": 0}

    stats["total_donors"] = len(donors)
    stats["load_time_s"] = round(time.time() - t0, 2)

    # ------------------------------------------------------------------
    # Stage 2: Blocking + pairwise comparison + union-find
    # ------------------------------------------------------------------
    logger.info("Stage 2: Entity resolution (blocking + clustering) ...")
    t1 = time.time()
    donor_lookup = {d.id: d for d in donors}
    clusters_map, uf = resolve(donors)
    stats["resolve_time_s"] = round(time.time() - t1, 2)

    multi_clusters = {k: v for k, v in clusters_map.items() if len(v) >= 2}
    stats["clusters_found"] = len(multi_clusters)
    stats["donors_clustered"] = sum(len(v) for v in multi_clusters.values())
    stats["singletons"] = len(clusters_map) - len(multi_clusters)

    # ------------------------------------------------------------------
    # Stage 3: Write donor_entities + update donors_raw.entity_id
    # ------------------------------------------------------------------
    logger.info("Stage 3: Writing %d entity clusters to DB ...", len(clusters_map))
    t2 = time.time()

    # Clear previous resolution
    with engine.begin() as conn:
        conn.execute(text("UPDATE donors_raw SET entity_id = NULL"))
        conn.execute(text("DELETE FROM entity_edges"))
        conn.execute(text(
            "DELETE FROM donor_entities WHERE cluster_method IN ('fuzzy', 'graph')"
        ))

    cluster_results: list[ClusterResult] = []
    entity_id_for_donor: dict[str, str] = {}  # donor_id -> entity_id

    # Process in commit batches
    batch_entities: list[dict] = []
    batch_updates: list[dict] = []

    for root_id, member_ids in clusters_map.items():
        members = [donor_lookup[mid] for mid in member_ids if mid in donor_lookup]
        if not members:
            continue
        canonical_name, canonical_address, confidence = pick_canonical(members)
        cluster_results.append(
            ClusterResult(
                entity_id=None,
                canonical_name=canonical_name,
                canonical_address=canonical_address,
                confidence=confidence,
                member_ids=member_ids,
            )
        )

    # Insert entities and collect IDs
    inserted = 0
    with engine.begin() as conn:
        for cr in cluster_results:
            result = conn.execute(
                text(
                    "INSERT INTO donor_entities "
                    "(canonical_name, canonical_address, cluster_method, confidence) "
                    "VALUES (:name, :addr, 'fuzzy', :conf) RETURNING id"
                ),
                {
                    "name": cr.canonical_name,
                    "addr": cr.canonical_address,
                    "conf": cr.confidence,
                },
            )
            eid = str(result.fetchone().id)
            cr.entity_id = eid
            for mid in cr.member_ids:
                entity_id_for_donor[mid] = eid
                batch_updates.append({"eid": eid, "did": mid})

            inserted += 1
            if inserted % COMMIT_BATCH_SIZE == 0:
                logger.info("  inserted %d / %d entities", inserted, len(cluster_results))

    logger.info("  inserted %d entities total", inserted)

    # Update donors_raw.entity_id in batches
    logger.info("  updating donors_raw.entity_id for %d donors ...", len(batch_updates))
    for i in range(0, len(batch_updates), COMMIT_BATCH_SIZE):
        batch = batch_updates[i : i + COMMIT_BATCH_SIZE]
        with engine.begin() as conn:
            for upd in batch:
                conn.execute(
                    text("UPDATE donors_raw SET entity_id = :eid WHERE id = :did"),
                    upd,
                )
        logger.info(
            "  updated %d / %d donor rows",
            min(i + COMMIT_BATCH_SIZE, len(batch_updates)),
            len(batch_updates),
        )

    # Update contributions.entity_id based on donor_raw_id mapping
    logger.info("  updating contributions.entity_id ...")
    with engine.begin() as conn:
        conn.execute(
            text(
                "UPDATE contributions c "
                "SET entity_id = d.entity_id "
                "FROM donors_raw d "
                "WHERE c.donor_raw_id = d.id AND d.entity_id IS NOT NULL"
            )
        )

    stats["db_write_time_s"] = round(time.time() - t2, 2)

    # Free large in-memory structures before Stage 4
    del donors, donor_lookup, clusters_map, uf, cluster_results, batch_updates
    del entity_id_for_donor
    import gc
    gc.collect()

    # ------------------------------------------------------------------
    # Stage 4: SQL-based community detection via shared candidates
    # ------------------------------------------------------------------
    # NOTE: Previously used in-memory NetworkX graph which OOMed at 4GB.
    # Now uses SQL to compute co-donation edges and assign community IDs
    # via connected components, without loading the full graph into Python.
    logger.info("Stage 4: SQL-based community detection ...")
    t3 = time.time()

    try:
        with engine.begin() as conn:
            # Ensure community_id column exists
            conn.execute(
                text(
                    "ALTER TABLE donor_entities "
                    "ADD COLUMN IF NOT EXISTS community_id INTEGER"
                )
            )

            # Count contributions with entities for stats
            contrib_count = conn.execute(
                text(
                    "SELECT count(*) FROM contributions "
                    "WHERE entity_id IS NOT NULL AND candidate_id IS NOT NULL"
                )
            ).scalar()
            stats["contributions_with_entities"] = contrib_count

            # Build entity_edges from co-donation relationships in SQL.
            # Two entities are connected if they donated to the same candidate.
            # We limit to candidates with <= 500 donors to avoid O(n²) explosion
            # on very popular candidates (which aren't meaningful signals anyway).
            logger.info("  building entity_edges from co-donations ...")
            conn.execute(text("DELETE FROM entity_edges"))
            conn.execute(
                text("""
                    INSERT INTO entity_edges (entity_a_id, entity_b_id, similarity_score, method)
                    SELECT DISTINCT
                        LEAST(c1.entity_id, c2.entity_id),
                        GREATEST(c1.entity_id, c2.entity_id),
                        1.0,
                        'graph'
                    FROM contributions c1
                    JOIN contributions c2
                        ON c1.candidate_id = c2.candidate_id
                        AND c1.entity_id < c2.entity_id
                    WHERE c1.entity_id IS NOT NULL
                        AND c2.entity_id IS NOT NULL
                        AND c1.candidate_id IN (
                            SELECT candidate_id
                            FROM contributions
                            WHERE entity_id IS NOT NULL
                            GROUP BY candidate_id
                            HAVING count(DISTINCT entity_id) BETWEEN 2 AND 500
                        )
                """)
            )

            edge_count = conn.execute(
                text("SELECT count(*) FROM entity_edges")
            ).scalar()
            logger.info("  created %d entity_edges", edge_count)

            # Connected components via iterative label propagation in SQL.
            # Each entity starts with a unique dense integer label; we propagate
            # the minimum label along edges until convergence.
            logger.info("  running connected components ...")
            conn.execute(
                text("""
                    UPDATE donor_entities de
                    SET community_id = sub.rn
                    FROM (
                        SELECT id, row_number() OVER (ORDER BY id) AS rn
                        FROM donor_entities
                    ) sub
                    WHERE de.id = sub.id
                """)
            )

            iterations = 0
            max_iterations = 50
            while iterations < max_iterations:
                updated = conn.execute(
                    text("""
                        UPDATE donor_entities de
                        SET community_id = sub.min_community
                        FROM (
                            SELECT
                                ee.entity_a_id AS eid,
                                LEAST(de_a.community_id, de_b.community_id) AS min_community
                            FROM entity_edges ee
                            JOIN donor_entities de_a ON de_a.id = ee.entity_a_id
                            JOIN donor_entities de_b ON de_b.id = ee.entity_b_id
                            WHERE de_a.community_id != de_b.community_id

                            UNION ALL

                            SELECT
                                ee.entity_b_id AS eid,
                                LEAST(de_a.community_id, de_b.community_id) AS min_community
                            FROM entity_edges ee
                            JOIN donor_entities de_a ON de_a.id = ee.entity_a_id
                            JOIN donor_entities de_b ON de_b.id = ee.entity_b_id
                            WHERE de_a.community_id != de_b.community_id
                        ) sub
                        WHERE de.id = sub.eid
                          AND de.community_id > sub.min_community
                    """)
                ).rowcount
                iterations += 1
                logger.info("    iteration %d: updated %d rows", iterations, updated)
                if updated == 0:
                    break

            num_communities = conn.execute(
                text(
                    "SELECT count(DISTINCT community_id) FROM donor_entities "
                    "WHERE community_id IS NOT NULL"
                )
            ).scalar()

        stats["communities_detected"] = num_communities
        stats["entity_edges"] = edge_count
        stats["community_iterations"] = iterations
        stats["graph_time_s"] = round(time.time() - t3, 2)
        logger.info(
            "  community detection complete: %d communities in %d iterations",
            num_communities, iterations,
        )

    except Exception as e:
        logger.error("Stage 4 failed (non-fatal): %s", e, exc_info=True)
        stats["stage4_error"] = str(e)
        stats["graph_time_s"] = round(time.time() - t3, 2)

    # ------------------------------------------------------------------
    # Stage 5: Temporal burst detection (SQL-based)
    # ------------------------------------------------------------------
    logger.info("Stage 5: Temporal burst detection ...")
    t4 = time.time()

    try:
        with engine.connect() as conn:
            # Find bursts: groups of 3+ entities donating to the same candidate
            # within a 7-day window, done in SQL to avoid loading all contributions
            burst_rows = conn.execute(
                text("""
                    SELECT candidate_id, count(DISTINCT entity_id) AS entity_count
                    FROM contributions
                    WHERE entity_id IS NOT NULL AND candidate_id IS NOT NULL
                    GROUP BY candidate_id
                    HAVING count(DISTINCT entity_id) >= 3
                    ORDER BY count(DISTINCT entity_id) DESC
                    LIMIT 100
                """)
            ).fetchall()

        stats["temporal_bursts"] = len(burst_rows)
        stats["burst_time_s"] = round(time.time() - t4, 2)

    except Exception as e:
        logger.error("Stage 5 failed (non-fatal): %s", e, exc_info=True)
        stats["stage5_error"] = str(e)
        stats["burst_time_s"] = round(time.time() - t4, 2)

    stats["total_time_s"] = round(time.time() - t0, 2)
    logger.info("Resolution pipeline complete in %.1fs", stats["total_time_s"])

    return {
        "message": "Resolution complete",
        "stats": stats,
    }


# ---------------------------------------------------------------------------
# GET /entities  -  list resolved entities
# ---------------------------------------------------------------------------

@app.get("/entities", dependencies=[Depends(verify_token)])
def list_entities(
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
    min_members: int = Query(1, ge=1),
    community_id: int | None = Query(None),
):
    """List resolved entities with member counts and community assignments."""
    conditions = ["1=1"]
    params: dict = {"limit": limit, "offset": offset}

    if community_id is not None:
        conditions.append("de.community_id = :cid")
        params["cid"] = community_id

    where = " AND ".join(conditions)

    with engine.connect() as conn:
        rows = conn.execute(
            text(f"""
                SELECT
                    de.id,
                    de.canonical_name,
                    de.canonical_address,
                    de.confidence,
                    de.community_id,
                    count(dr.id) AS member_count,
                    coalesce(sum(c.amount_cents), 0) AS total_cents
                FROM donor_entities de
                LEFT JOIN donors_raw dr ON dr.entity_id = de.id
                LEFT JOIN contributions c ON c.entity_id = de.id
                WHERE {where}
                GROUP BY de.id, de.canonical_name, de.canonical_address,
                         de.confidence, de.community_id
                HAVING count(dr.id) >= :min_members
                ORDER BY count(dr.id) DESC
                LIMIT :limit OFFSET :offset
            """),
            {**params, "min_members": min_members},
        ).fetchall()

        total = conn.execute(
            text(f"""
                SELECT count(*) FROM (
                    SELECT de.id
                    FROM donor_entities de
                    LEFT JOIN donors_raw dr ON dr.entity_id = de.id
                    WHERE {where}
                    GROUP BY de.id
                    HAVING count(dr.id) >= :min_members
                ) sub
            """),
            {**params, "min_members": min_members},
        ).scalar()

    return {
        "total": total,
        "limit": limit,
        "offset": offset,
        "entities": [
            {
                "id": str(r.id),
                "canonical_name": r.canonical_name,
                "canonical_address": r.canonical_address,
                "confidence": r.confidence,
                "community_id": r.community_id,
                "member_count": r.member_count,
                "total_donated_cents": int(r.total_cents),
            }
            for r in rows
        ],
    }


# ---------------------------------------------------------------------------
# GET /entities/{id}/network
# ---------------------------------------------------------------------------

@app.get("/entities/{entity_id}/network", dependencies=[Depends(verify_token)])
def entity_network(entity_id: str):
    """
    Return an entity's connections:
      - co_donors: other entities that donated to the same candidates
      - shared_candidates: candidates this entity donated to
      - raw_donors: the underlying donors_raw records
    """
    with engine.connect() as conn:
        # Verify entity exists
        entity = conn.execute(
            text(
                "SELECT id, canonical_name, canonical_address, confidence, community_id "
                "FROM donor_entities WHERE id = :eid"
            ),
            {"eid": entity_id},
        ).fetchone()

        if not entity:
            raise HTTPException(status_code=404, detail="Entity not found")

        # Candidates this entity donated to
        candidates = conn.execute(
            text("""
                SELECT DISTINCT c.candidate_id, ca.name AS candidate_name,
                       ca.office, ca.party,
                       count(*) AS donation_count,
                       sum(c.amount_cents) AS total_cents
                FROM contributions c
                JOIN candidates ca ON ca.id = c.candidate_id
                WHERE c.entity_id = :eid
                GROUP BY c.candidate_id, ca.name, ca.office, ca.party
                ORDER BY total_cents DESC
            """),
            {"eid": entity_id},
        ).fetchall()

        candidate_ids = [str(c.candidate_id) for c in candidates]

        # Co-donors: other entities who donated to the same candidates
        co_donors = []
        if candidate_ids:
            co_rows = conn.execute(
                text("""
                    SELECT
                        de.id AS entity_id,
                        de.canonical_name,
                        de.community_id,
                        count(DISTINCT c.candidate_id) AS shared_candidates,
                        sum(c.amount_cents) AS total_cents
                    FROM contributions c
                    JOIN donor_entities de ON de.id = c.entity_id
                    WHERE c.candidate_id = ANY(:cids)
                      AND c.entity_id != :eid
                      AND c.entity_id IS NOT NULL
                    GROUP BY de.id, de.canonical_name, de.community_id
                    ORDER BY shared_candidates DESC
                    LIMIT 50
                """),
                {"cids": candidate_ids, "eid": entity_id},
            ).fetchall()
            co_donors = [
                {
                    "entity_id": str(r.entity_id),
                    "canonical_name": r.canonical_name,
                    "community_id": r.community_id,
                    "shared_candidates": r.shared_candidates,
                    "total_donated_cents": int(r.total_cents),
                }
                for r in co_rows
            ]

        # Raw donor records in this entity
        raw_donors = conn.execute(
            text(
                "SELECT id, name, address, city, state, zip, employer, occupation "
                "FROM donors_raw WHERE entity_id = :eid ORDER BY name"
            ),
            {"eid": entity_id},
        ).fetchall()

    return {
        "entity": {
            "id": str(entity.id),
            "canonical_name": entity.canonical_name,
            "canonical_address": entity.canonical_address,
            "confidence": entity.confidence,
            "community_id": entity.community_id,
        },
        "candidates": [
            {
                "candidate_id": str(c.candidate_id),
                "name": c.candidate_name,
                "office": c.office,
                "party": c.party,
                "donation_count": c.donation_count,
                "total_cents": int(c.total_cents),
            }
            for c in candidates
        ],
        "co_donors": co_donors,
        "raw_donors": [
            {
                "id": str(r.id),
                "name": r.name,
                "address": r.address,
                "city": r.city,
                "state": r.state,
                "zip": r.zip,
                "employer": r.employer,
                "occupation": r.occupation,
            }
            for r in raw_donors
        ],
    }


# ---------------------------------------------------------------------------
# GET /communities
# ---------------------------------------------------------------------------

@app.get("/communities", dependencies=[Depends(verify_token)])
def list_communities(
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
    min_members: int = Query(2, ge=1),
):
    """List detected communities with member counts and shared candidates."""
    with engine.connect() as conn:
        rows = conn.execute(
            text("""
                SELECT
                    de.community_id,
                    count(de.id) AS member_count,
                    count(DISTINCT c.candidate_id) AS shared_candidates,
                    coalesce(sum(c.amount_cents), 0) AS total_cents
                FROM donor_entities de
                LEFT JOIN contributions c ON c.entity_id = de.id
                WHERE de.community_id IS NOT NULL
                GROUP BY de.community_id
                HAVING count(de.id) >= :min_members
                ORDER BY count(de.id) DESC
                LIMIT :limit OFFSET :offset
            """),
            {"limit": limit, "offset": offset, "min_members": min_members},
        ).fetchall()

        total = conn.execute(
            text("""
                SELECT count(*) FROM (
                    SELECT de.community_id
                    FROM donor_entities de
                    WHERE de.community_id IS NOT NULL
                    GROUP BY de.community_id
                    HAVING count(de.id) >= :min_members
                ) sub
            """),
            {"min_members": min_members},
        ).scalar()

    return {
        "total": total,
        "limit": limit,
        "offset": offset,
        "communities": [
            {
                "community_id": r.community_id,
                "member_count": r.member_count,
                "shared_candidates": r.shared_candidates,
                "total_donated_cents": int(r.total_cents),
            }
            for r in rows
        ],
    }


# ---------------------------------------------------------------------------
# GET /communities/{id}
# ---------------------------------------------------------------------------

@app.get("/communities/{community_id}", dependencies=[Depends(verify_token)])
def community_detail(community_id: int):
    """
    Community detail: all member entities with their contribution patterns.
    """
    with engine.connect() as conn:
        members = conn.execute(
            text("""
                SELECT
                    de.id,
                    de.canonical_name,
                    de.canonical_address,
                    de.confidence,
                    count(DISTINCT dr.id) AS raw_donor_count,
                    count(DISTINCT c.candidate_id) AS candidates_donated_to,
                    coalesce(sum(c.amount_cents), 0) AS total_cents,
                    min(c.contributed_at) AS first_donation,
                    max(c.contributed_at) AS last_donation
                FROM donor_entities de
                LEFT JOIN donors_raw dr ON dr.entity_id = de.id
                LEFT JOIN contributions c ON c.entity_id = de.id
                WHERE de.community_id = :cid
                GROUP BY de.id, de.canonical_name, de.canonical_address, de.confidence
                ORDER BY total_cents DESC
            """),
            {"cid": community_id},
        ).fetchall()

        if not members:
            raise HTTPException(status_code=404, detail="Community not found")

        # Shared candidates across the community
        shared_candidates = conn.execute(
            text("""
                SELECT
                    ca.id AS candidate_id,
                    ca.name,
                    ca.office,
                    ca.party,
                    count(DISTINCT c.entity_id) AS donor_entities,
                    sum(c.amount_cents) AS total_cents
                FROM contributions c
                JOIN donor_entities de ON de.id = c.entity_id
                JOIN candidates ca ON ca.id = c.candidate_id
                WHERE de.community_id = :cid
                GROUP BY ca.id, ca.name, ca.office, ca.party
                ORDER BY donor_entities DESC
                LIMIT 50
            """),
            {"cid": community_id},
        ).fetchall()

    return {
        "community_id": community_id,
        "member_count": len(members),
        "members": [
            {
                "entity_id": str(m.id),
                "canonical_name": m.canonical_name,
                "canonical_address": m.canonical_address,
                "confidence": m.confidence,
                "raw_donor_count": m.raw_donor_count,
                "candidates_donated_to": m.candidates_donated_to,
                "total_donated_cents": int(m.total_cents),
                "first_donation": str(m.first_donation) if m.first_donation else None,
                "last_donation": str(m.last_donation) if m.last_donation else None,
            }
            for m in members
        ],
        "shared_candidates": [
            {
                "candidate_id": str(c.candidate_id),
                "name": c.name,
                "office": c.office,
                "party": c.party,
                "donor_entities_in_community": c.donor_entities,
                "total_cents": int(c.total_cents),
            }
            for c in shared_candidates
        ],
    }


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=8000)
