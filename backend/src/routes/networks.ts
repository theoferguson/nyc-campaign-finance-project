import { Router } from "express";
import db from "../db/connection.js";

export const networkRoutes = Router();

// Entity-candidate contribution matrix
networkRoutes.get("/matrix", async (req, res) => {
  try {
    const { min_amount, limit = 100, community_id } = req.query;

    let entitiesQuery = db("donor_entities")
      .select("id", "canonical_name", "community_id", "total_donated_cents");

    if (min_amount) {
      entitiesQuery = entitiesQuery.where("total_donated_cents", ">=", Number(min_amount));
    }
    if (community_id) {
      entitiesQuery = entitiesQuery.where("community_id", Number(community_id));
    }

    const entities = await entitiesQuery
      .orderBy("total_donated_cents", "desc")
      .limit(Number(limit));

    if (entities.length === 0) {
      return res.json({ entities: [], candidates: [], matrix: [] });
    }

    const entityIds = entities.map((e: any) => e.id);

    const matrix = await db("contributions")
      .whereIn("entity_id", entityIds)
      .select(
        "entity_id",
        "candidate_id",
        db.raw("SUM(amount_cents) as total_cents"),
        db.raw("COUNT(*) as count")
      )
      .groupBy("entity_id", "candidate_id");

    const candidateIds = Array.from(new Set(matrix.map((m: any) => m.candidate_id)));

    const candidates = candidateIds.length > 0
      ? await db("candidates")
          .whereIn("id", candidateIds)
          .select("id", "name", "office")
      : [];

    res.json({ entities, candidates, matrix });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch contribution matrix" });
  }
});

// Entity detail with connections
networkRoutes.get("/entities/:id", async (req, res) => {
  try {
    const entityId = req.params.id;

    const entity = await db("donor_entities").where("id", entityId).first();

    if (!entity) {
      return res.status(404).json({ error: "Entity not found" });
    }

    const aliases = await db("donors_raw")
      .where("entity_id", entityId)
      .select("id", "name", "address", "city", "state", "zip", "employer", "occupation");

    const contributions = await db("contributions")
      .join("candidates", "contributions.candidate_id", "candidates.id")
      .where("contributions.entity_id", entityId)
      .select(
        "contributions.*",
        "candidates.name as candidate_name",
        "candidates.office"
      )
      .orderBy("contributions.contributed_at", "desc");

    // Find connected entities: those who donated to the same candidates
    const candidateIds = Array.from(new Set(contributions.map((c: any) => c.candidate_id)));

    let connectedEntities: any[] = [];
    if (candidateIds.length > 0) {
      connectedEntities = await db("contributions")
        .join("donor_entities", "contributions.entity_id", "donor_entities.id")
        .whereIn("contributions.candidate_id", candidateIds)
        .andWhereNot("contributions.entity_id", entityId)
        .select(
          "donor_entities.id",
          "donor_entities.canonical_name",
          "donor_entities.community_id",
          db.raw("COUNT(DISTINCT contributions.candidate_id) as overlap_count"),
          db.raw("SUM(contributions.amount_cents) as total_cents")
        )
        .groupBy("donor_entities.id", "donor_entities.canonical_name", "donor_entities.community_id")
        .orderBy("overlap_count", "desc")
        .limit(20);
    }

    // Community info
    let community = null;
    if (entity.community_id != null) {
      const communityStats = await db("donor_entities")
        .where("community_id", entity.community_id)
        .select(
          db.raw("COUNT(*) as member_count"),
          db.raw("SUM(total_donated_cents) as total_donated_cents")
        )
        .first();
      community = { community_id: entity.community_id, ...communityStats };
    }

    res.json({
      data: {
        ...entity,
        aliases,
        contributions,
        connectedEntities,
        community,
      },
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch entity details" });
  }
});

// List all communities
networkRoutes.get("/communities", async (req, res) => {
  try {
    const communities = await db("donor_entities")
      .whereNotNull("community_id")
      .select(
        "community_id",
        db.raw("COUNT(*) as member_count"),
        db.raw("SUM(total_donated_cents) as total_donated_cents")
      )
      .groupBy("community_id")
      .orderBy("total_donated_cents", "desc");

    // Enrich each community with top candidates and top members
    const enriched = await Promise.all(
      communities.map(async (c: any) => {
        const topMembers = await db("donor_entities")
          .where("community_id", c.community_id)
          .select("canonical_name", "total_donated_cents as total_cents")
          .orderBy("total_donated_cents", "desc")
          .limit(5);

        const topCandidates = await db("contributions")
          .join("candidates", "contributions.candidate_id", "candidates.id")
          .join("donor_entities", "contributions.entity_id", "donor_entities.id")
          .where("donor_entities.community_id", c.community_id)
          .select(
            "candidates.name",
            db.raw("SUM(contributions.amount_cents) as total_cents")
          )
          .groupBy("candidates.name")
          .orderBy("total_cents", "desc")
          .limit(5);

        return {
          community_id: c.community_id,
          member_count: c.member_count,
          total_donated_cents: c.total_donated_cents,
          top_candidates: topCandidates,
          top_members: topMembers,
        };
      })
    );

    res.json({ data: enriched });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch communities" });
  }
});

// Community detail
networkRoutes.get("/communities/:id", async (req, res) => {
  try {
    const communityId = Number(req.params.id);

    const members = await db("donor_entities")
      .where("community_id", communityId)
      .orderBy("total_donated_cents", "desc");

    if (members.length === 0) {
      return res.status(404).json({ error: "Community not found" });
    }

    const memberIds = members.map((m: any) => m.id);

    const contributions = await db("contributions")
      .join("candidates", "contributions.candidate_id", "candidates.id")
      .whereIn("contributions.entity_id", memberIds)
      .select(
        "contributions.*",
        "candidates.name as candidate_name",
        "candidates.office"
      )
      .orderBy("contributions.contributed_at", "desc");

    // Shared candidates
    const sharedCandidates = await db("contributions")
      .join("candidates", "contributions.candidate_id", "candidates.id")
      .whereIn("contributions.entity_id", memberIds)
      .select(
        "candidates.id",
        "candidates.name",
        "candidates.office",
        db.raw("COUNT(DISTINCT contributions.entity_id) as donor_count"),
        db.raw("SUM(contributions.amount_cents) as total_cents")
      )
      .groupBy("candidates.id", "candidates.name", "candidates.office")
      .orderBy("donor_count", "desc");

    // Temporal patterns: contributions aggregated by month
    const temporalPatterns = await db("contributions")
      .whereIn("entity_id", memberIds)
      .select(
        db.raw("TO_CHAR(contributed_at, 'YYYY-MM') as month"),
        db.raw("COUNT(*) as count"),
        db.raw("SUM(amount_cents) as total_cents")
      )
      .groupByRaw("TO_CHAR(contributed_at, 'YYYY-MM')")
      .orderBy("month");

    // Entity-to-entity connections within the community
    // Two entities are connected if they donated to the same candidate
    const connections = await db.raw(`
      SELECT
        c1.entity_id as source_entity_id,
        c2.entity_id as target_entity_id,
        COUNT(DISTINCT c1.candidate_id) as shared_candidates,
        SUM(c1.amount_cents) + SUM(c2.amount_cents) as combined_cents
      FROM contributions c1
      JOIN contributions c2
        ON c1.candidate_id = c2.candidate_id
        AND c1.entity_id < c2.entity_id
      WHERE c1.entity_id = ANY(?)
        AND c2.entity_id = ANY(?)
      GROUP BY c1.entity_id, c2.entity_id
      ORDER BY shared_candidates DESC
    `, [memberIds, memberIds]);

    res.json({
      data: {
        community_id: communityId,
        members,
        contributions,
        sharedCandidates,
        temporalPatterns,
        connections: connections.rows,
      },
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch community details" });
  }
});

// Force graph data
networkRoutes.get("/graph", async (req, res) => {
  try {
    const { community_id, min_amount } = req.query;

    let entitiesQuery = db("donor_entities")
      .select("id", "canonical_name as name", "community_id", "total_donated_cents as total_cents");

    if (community_id) {
      entitiesQuery = entitiesQuery.where("community_id", Number(community_id));
    }
    if (min_amount) {
      entitiesQuery = entitiesQuery.where("total_donated_cents", ">=", Number(min_amount));
    }

    const entities = await entitiesQuery.orderBy("total_donated_cents", "desc");

    if (entities.length === 0) {
      return res.json({ nodes: [], edges: [] });
    }

    const entityIds = entities.map((e: any) => e.id);

    // Get edges: entity -> candidate contributions
    const edges = await db("contributions")
      .whereIn("entity_id", entityIds)
      .select(
        "entity_id as source",
        "candidate_id as target",
        db.raw("SUM(amount_cents) as weight")
      )
      .groupBy("entity_id", "candidate_id");

    // Get the candidate nodes
    const candidateIds = Array.from(new Set(edges.map((e: any) => e.target)));

    const candidates = candidateIds.length > 0
      ? await db("candidates")
          .whereIn("id", candidateIds)
          .select(
            "id",
            "name",
            "office"
          )
      : [];

    // Compute total_cents per candidate from the edges
    const candidateTotals: Record<number, number> = {};
    for (const edge of edges) {
      candidateTotals[edge.target] = (candidateTotals[edge.target] || 0) + Number(edge.weight);
    }

    const entityNodes = entities.map((e: any) => ({
      id: e.id,
      name: e.name,
      type: "entity" as const,
      community_id: e.community_id,
      total_cents: e.total_cents,
    }));

    const candidateNodes = candidates.map((c: any) => ({
      id: c.id,
      name: c.name,
      type: "candidate" as const,
      community_id: null,
      total_cents: candidateTotals[c.id] || 0,
    }));

    res.json({
      nodes: [...entityNodes, ...candidateNodes],
      edges,
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch graph data" });
  }
});
