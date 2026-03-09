import os
from dotenv import load_dotenv

load_dotenv()

_db_url = os.getenv(
    "DATABASE_URL",
    "postgresql://campfin:campfin_dev@localhost:5433/nys_campaign_finance",
)
# SQLAlchemy requires "postgresql://" not "postgres://"
DATABASE_URL = _db_url.replace("postgres://", "postgresql://", 1) if _db_url.startswith("postgres://") else _db_url

REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379")

# Bearer token for API authentication (set via RESOLUTION_API_TOKEN env var)
API_TOKEN = os.getenv("RESOLUTION_API_TOKEN", "")

# Resolution thresholds
MATCH_THRESHOLD = 0.82

WEIGHTS = {
    "name": 0.35,
    "address": 0.25,
    "zip": 0.15,
    "employer": 0.15,
    "occupation": 0.10,
}

# Blocking config
MAX_BLOCK_SIZE = 200          # sorted-neighborhood window cap
SORTED_NEIGHBORHOOD_WINDOW = 20  # sliding window width within large blocks
DONOR_BATCH_SIZE = 50_000     # donors loaded per batch during resolution
COMMIT_BATCH_SIZE = 5_000     # rows per DB commit batch
