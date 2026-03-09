"""
Entity resolution pipeline for ~400k donor records.

Stages:
1. Multi-strategy blocking (Soundex last-name, ZIP prefix, employer token)
2. Sorted-neighborhood within large blocks to cap comparisons
3. Feature extraction with weighted Jaro-Winkler / token-set-ratio signals
4. Union-Find with path compression for transitive closure
5. Co-donation bipartite graph projection + Louvain community detection
6. Temporal burst detection (7-day windows per candidate)
"""

from __future__ import annotations

import logging
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import timedelta
from itertools import combinations

import community as community_louvain  # python-louvain
import jellyfish
import networkx as nx
from thefuzz import fuzz

from config import (
    MATCH_THRESHOLD,
    MAX_BLOCK_SIZE,
    SORTED_NEIGHBORHOOD_WINDOW,
    WEIGHTS,
)

logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Data structures
# ---------------------------------------------------------------------------

@dataclass
class DonorRecord:
    id: str
    name: str
    address: str | None
    city: str | None
    state: str | None
    zip: str | None
    employer: str | None
    occupation: str | None
    # derived helpers (populated once)
    _last_name_soundex: str | None = field(default=None, repr=False)
    _zip5: str | None = field(default=None, repr=False)
    _employer_token: str | None = field(default=None, repr=False)
    _sort_key: str = field(default="", repr=False)

    def __post_init__(self) -> None:
        parts = self.name.split()
        last = parts[-1] if parts else self.name
        self._last_name_soundex = jellyfish.soundex(last) if last else None
        self._zip5 = (self.zip or "")[:5] or None
        # First meaningful token of employer (lowered), used as blocking key
        if self.employer:
            tokens = self.employer.lower().split()
            # Skip very short/common tokens
            skip = {"the", "of", "and", "inc", "llc", "corp", "co", "a", "an"}
            for t in tokens:
                if t not in skip and len(t) > 2:
                    self._employer_token = t
                    break
        # Sort key for sorted-neighborhood: soundex + name
        self._sort_key = (self._last_name_soundex or "") + self.name.lower()


@dataclass
class ClusterResult:
    entity_id: str | None  # set after DB insert
    canonical_name: str
    canonical_address: str | None
    confidence: float
    member_ids: list[str]
    community_id: int | None = None


@dataclass
class TemporalBurst:
    candidate_id: str
    entity_ids: list[str]
    window_start: str  # ISO date
    window_end: str
    count: int


# ---------------------------------------------------------------------------
# Union-Find with path compression + union by rank
# ---------------------------------------------------------------------------

class UnionFind:
    __slots__ = ("parent", "rank")

    def __init__(self) -> None:
        self.parent: dict[str, str] = {}
        self.rank: dict[str, int] = {}

    def find(self, x: str) -> str:
        if x not in self.parent:
            self.parent[x] = x
            self.rank[x] = 0
        # path compression (iterative to avoid stack overflow on 400k nodes)
        root = x
        while self.parent[root] != root:
            root = self.parent[root]
        while self.parent[x] != root:
            self.parent[x], x = root, self.parent[x]
        return root

    def union(self, x: str, y: str) -> None:
        rx, ry = self.find(x), self.find(y)
        if rx == ry:
            return
        if self.rank[rx] < self.rank[ry]:
            rx, ry = ry, rx
        self.parent[ry] = rx
        if self.rank[rx] == self.rank[ry]:
            self.rank[rx] += 1

    def clusters(self) -> dict[str, list[str]]:
        groups: dict[str, list[str]] = {}
        for x in self.parent:
            root = self.find(x)
            groups.setdefault(root, []).append(x)
        return groups


# ---------------------------------------------------------------------------
# Multi-strategy blocking
# ---------------------------------------------------------------------------

def _add_to_blocks(
    blocks: dict[str, list[DonorRecord]],
    key: str | None,
    donor: DonorRecord,
) -> None:
    if key:
        blocks.setdefault(key, []).append(donor)


def build_blocks(donors: list[DonorRecord]) -> list[list[DonorRecord]]:
    """
    Three blocking strategies merged:
      1. Soundex of last name
      2. 5-digit ZIP prefix
      3. First meaningful employer token
    Returns de-duplicated block lists.
    """
    soundex_blocks: dict[str, list[DonorRecord]] = {}
    zip_blocks: dict[str, list[DonorRecord]] = {}
    employer_blocks: dict[str, list[DonorRecord]] = {}

    for d in donors:
        _add_to_blocks(soundex_blocks, d._last_name_soundex, d)
        _add_to_blocks(zip_blocks, d._zip5, d)
        _add_to_blocks(employer_blocks, d._employer_token, d)

    # Merge all block lists (keep only blocks with >1 member)
    all_blocks: list[list[DonorRecord]] = []
    for bmap in (soundex_blocks, zip_blocks, employer_blocks):
        for group in bmap.values():
            if len(group) > 1:
                all_blocks.append(group)

    logger.info(
        "Blocking complete: %d blocks from 3 strategies (%d donors)",
        len(all_blocks),
        len(donors),
    )
    return all_blocks


# ---------------------------------------------------------------------------
# Sorted-neighborhood within large blocks
# ---------------------------------------------------------------------------

def _pairs_from_block(block: list[DonorRecord]) -> list[tuple[DonorRecord, DonorRecord]]:
    """
    If block is small enough, return all O(n^2) pairs.
    Otherwise use sorted-neighborhood with a sliding window.
    """
    if len(block) <= MAX_BLOCK_SIZE:
        return list(combinations(block, 2))

    # Sort by derived key so similar records are adjacent
    sorted_block = sorted(block, key=lambda d: d._sort_key)
    pairs: list[tuple[DonorRecord, DonorRecord]] = []
    w = SORTED_NEIGHBORHOOD_WINDOW
    for i in range(len(sorted_block)):
        for j in range(i + 1, min(i + w + 1, len(sorted_block))):
            pairs.append((sorted_block[i], sorted_block[j]))
    return pairs


# ---------------------------------------------------------------------------
# Feature extraction & similarity
# ---------------------------------------------------------------------------

def compute_similarity(a: DonorRecord, b: DonorRecord) -> tuple[float, dict[str, float]]:
    """Weighted similarity across 5 signals. Returns (score, signal_dict)."""
    signals: dict[str, float] = {}

    # Name: Jaro-Winkler (weight 0.35)
    signals["name"] = jellyfish.jaro_winkler_similarity(a.name, b.name)

    # Address: token-set-ratio (weight 0.25)
    addr_a = f"{a.address or ''} {a.city or ''}"
    addr_b = f"{b.address or ''} {b.city or ''}"
    signals["address"] = fuzz.token_set_ratio(addr_a, addr_b) / 100.0

    # ZIP: exact 5-digit match (weight 0.15)
    signals["zip"] = 1.0 if (a._zip5 and b._zip5 and a._zip5 == b._zip5) else 0.0

    # Employer: token-set-ratio (weight 0.15)
    if a.employer and b.employer:
        signals["employer"] = fuzz.token_set_ratio(a.employer, b.employer) / 100.0
    else:
        signals["employer"] = 0.0

    # Occupation: fuzzy ratio (weight 0.10)
    if a.occupation and b.occupation:
        signals["occupation"] = fuzz.ratio(a.occupation, b.occupation) / 100.0
    else:
        signals["occupation"] = 0.0

    score = sum(WEIGHTS[k] * signals[k] for k in WEIGHTS)
    return score, signals


# ---------------------------------------------------------------------------
# Core resolution: blocking + pairwise + union-find
# ---------------------------------------------------------------------------

def resolve(donors: list[DonorRecord]) -> tuple[dict[str, list[str]], UnionFind]:
    """
    Run blocking, pairwise comparison, and union-find clustering.
    Returns (cluster_id -> [donor_ids], uf).
    """
    uf = UnionFind()

    # Ensure every donor is represented in union-find (singletons too)
    for d in donors:
        uf.find(d.id)

    blocks = build_blocks(donors)

    seen_pairs: set[tuple[str, str]] = set()
    comparisons = 0
    matches = 0

    for block in blocks:
        pairs = _pairs_from_block(block)
        for a, b in pairs:
            pair_key = (min(a.id, b.id), max(a.id, b.id))
            if pair_key in seen_pairs:
                continue
            seen_pairs.add(pair_key)
            comparisons += 1

            score, _ = compute_similarity(a, b)
            if score >= MATCH_THRESHOLD:
                uf.union(a.id, b.id)
                matches += 1

    logger.info(
        "Pairwise done: %d comparisons, %d matches (%.2f%% match rate)",
        comparisons,
        matches,
        (matches / comparisons * 100) if comparisons else 0,
    )
    return uf.clusters(), uf


def pick_canonical(
    members: list[DonorRecord],
) -> tuple[str, str | None, float]:
    """
    Choose canonical name (most frequent) and address (from that name).
    Returns (canonical_name, canonical_address, confidence).
    """
    name_counts: Counter[str] = Counter(d.name for d in members)
    canonical_name = name_counts.most_common(1)[0][0]

    # Address from the record bearing the canonical name
    canonical_address: str | None = None
    for d in members:
        if d.name == canonical_name and d.address:
            canonical_address = d.address
            break

    # Confidence: average pairwise name similarity within cluster
    if len(members) <= 1:
        confidence = 1.0
    else:
        sims = []
        sample = members[:20]  # cap to avoid O(n^2) on huge clusters
        for i, a in enumerate(sample):
            for b in sample[i + 1 :]:
                sims.append(jellyfish.jaro_winkler_similarity(a.name, b.name))
        confidence = sum(sims) / len(sims) if sims else 0.85

    return canonical_name, canonical_address, round(confidence, 4)


# ---------------------------------------------------------------------------
# Co-donation graph + Louvain community detection
# ---------------------------------------------------------------------------

def build_co_donation_graph(
    contributions: list[dict],
) -> tuple[nx.Graph, dict[str, int]]:
    """
    Build a bipartite graph (entity_id -> candidate_id) from contributions,
    then project to entity-entity co-donation graph weighted by number of
    shared candidates.

    Args:
        contributions: list of dicts with keys entity_id, candidate_id

    Returns:
        (co_donation_graph, partition) where partition maps entity_id -> community_id
    """
    # Build bipartite graph
    B = nx.Graph()
    entity_nodes: set[str] = set()
    candidate_nodes: set[str] = set()

    for c in contributions:
        eid = c["entity_id"]
        cid = c["candidate_id"]
        if not eid or not cid:
            continue
        e_node = f"e_{eid}"
        c_node = f"c_{cid}"
        entity_nodes.add(e_node)
        candidate_nodes.add(c_node)
        B.add_node(e_node, bipartite=0)
        B.add_node(c_node, bipartite=1)
        B.add_edge(e_node, c_node)

    logger.info(
        "Bipartite graph: %d entity nodes, %d candidate nodes, %d edges",
        len(entity_nodes),
        len(candidate_nodes),
        B.number_of_edges(),
    )

    if not entity_nodes:
        return nx.Graph(), {}

    # Project to entity-entity graph weighted by shared candidates
    G = nx.Graph()
    # Build adjacency lookup: candidate -> set of entity neighbors
    cand_to_entities: dict[str, set[str]] = defaultdict(set)
    for c_node in candidate_nodes:
        if c_node in B:
            for neighbor in B.neighbors(c_node):
                cand_to_entities[c_node].add(neighbor)

    # Create weighted edges between entities sharing candidates
    edge_weights: Counter[tuple[str, str]] = Counter()
    for c_node, entities in cand_to_entities.items():
        entity_list = sorted(entities)
        for i in range(len(entity_list)):
            for j in range(i + 1, len(entity_list)):
                edge_weights[(entity_list[i], entity_list[j])] += 1

    for (e1, e2), weight in edge_weights.items():
        G.add_edge(e1, e2, weight=weight)

    logger.info(
        "Co-donation graph: %d nodes, %d edges",
        G.number_of_nodes(),
        G.number_of_edges(),
    )

    # Louvain community detection
    if G.number_of_nodes() > 0:
        partition = community_louvain.best_partition(G, weight="weight", random_state=42)
    else:
        partition = {}

    # Strip "e_" prefix from keys
    cleaned_partition: dict[str, int] = {}
    for node, comm_id in partition.items():
        if node.startswith("e_"):
            cleaned_partition[node[2:]] = comm_id

    num_communities = len(set(cleaned_partition.values())) if cleaned_partition else 0
    logger.info("Louvain detected %d communities", num_communities)

    return G, cleaned_partition


# ---------------------------------------------------------------------------
# Temporal burst detection
# ---------------------------------------------------------------------------

def detect_temporal_bursts(
    contributions: list[dict],
    window_days: int = 7,
    min_group_size: int = 3,
) -> list[TemporalBurst]:
    """
    Find groups of entities that donated to the same candidate within
    a sliding window of `window_days` days.

    Args:
        contributions: list of dicts with entity_id, candidate_id, contributed_at (date)
        window_days: size of sliding window
        min_group_size: minimum distinct entities to count as a burst

    Returns:
        list of TemporalBurst
    """
    from datetime import date

    # Group contributions by candidate_id
    by_candidate: dict[str, list[tuple[date, str]]] = defaultdict(list)
    for c in contributions:
        eid = c.get("entity_id")
        cid = c.get("candidate_id")
        d = c.get("contributed_at")
        if not eid or not cid or not d:
            continue
        if isinstance(d, str):
            d = date.fromisoformat(d)
        by_candidate[cid].append((d, eid))

    bursts: list[TemporalBurst] = []
    window = timedelta(days=window_days)

    for cid, donations in by_candidate.items():
        if len(donations) < min_group_size:
            continue
        # Sort by date
        donations.sort(key=lambda x: x[0])

        # Sliding window
        left = 0
        for right in range(len(donations)):
            while donations[right][0] - donations[left][0] > window:
                left += 1

            # Distinct entities in current window
            window_entities = set(d[1] for d in donations[left : right + 1])
            if len(window_entities) >= min_group_size:
                bursts.append(
                    TemporalBurst(
                        candidate_id=cid,
                        entity_ids=sorted(window_entities),
                        window_start=donations[left][0].isoformat(),
                        window_end=donations[right][0].isoformat(),
                        count=len(window_entities),
                    )
                )

    # De-duplicate overlapping bursts: keep the largest per candidate
    best_bursts: dict[str, TemporalBurst] = {}
    for b in bursts:
        key = b.candidate_id
        if key not in best_bursts or b.count > best_bursts[key].count:
            best_bursts[key] = b

    result = sorted(best_bursts.values(), key=lambda b: b.count, reverse=True)
    logger.info("Temporal burst detection found %d bursts", len(result))
    return result
