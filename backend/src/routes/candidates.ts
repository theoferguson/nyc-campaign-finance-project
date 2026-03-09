import { Router } from "express";
import db from "../db/connection.js";

export const candidateRoutes = Router();

// List candidates with search, sort, pagination
candidateRoutes.get("/", async (req, res) => {
  try {
    const {
      office,
      year,
      party,
      q,
      sort = "name",
      order = "asc",
      limit = 50,
      offset = 0,
    } = req.query;

    let query = db("candidates").select("candidates.*");
    let countQuery = db("candidates");

    // Filters
    if (office) {
      query = query.where("office", office);
      countQuery = countQuery.where("office", office);
    }
    if (year) {
      query = query.where("election_year", Number(year));
      countQuery = countQuery.where("election_year", Number(year));
    }
    if (party) {
      query = query.where("party", party);
      countQuery = countQuery.where("party", party);
    }
    if (q && typeof q === "string") {
      const pattern = `%${q}%`;
      query = query.whereRaw("LOWER(name) LIKE LOWER(?)", [pattern]);
      countQuery = countQuery.whereRaw("LOWER(name) LIKE LOWER(?)", [pattern]);
    }

    // Sort
    const validSorts = ["name", "office", "party", "election_year"];
    const sortCol = validSorts.includes(sort as string) ? (sort as string) : "name";
    const sortOrder = order === "desc" ? "desc" : "asc";

    const [{ count: total }] = await countQuery.count("* as count");

    const candidates = await query
      .orderBy(sortCol, sortOrder)
      .limit(Number(limit))
      .offset(Number(offset));

    // Distinct values for filter dropdowns
    const offices = await db("candidates")
      .distinct("office")
      .whereNotNull("office")
      .orderBy("office");
    const years = await db("candidates")
      .distinct("election_year")
      .whereNotNull("election_year")
      .orderBy("election_year", "desc");

    res.json({
      data: candidates,
      total: Number(total),
      limit: Number(limit),
      offset: Number(offset),
      filters: {
        offices: offices.map((r: any) => r.office).filter(Boolean),
        years: years.map((r: any) => r.election_year).filter(Boolean),
      },
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch candidates" });
  }
});

// Get candidate detail with top donors
candidateRoutes.get("/:id", async (req, res) => {
  try {
    const candidate = await db("candidates")
      .where("id", req.params.id)
      .first();

    if (!candidate) {
      return res.status(404).json({ error: "Candidate not found" });
    }

    const topDonors = await db("contributions")
      .join("donors_raw", "contributions.donor_raw_id", "donors_raw.id")
      .leftJoin("donor_entities", "contributions.entity_id", "donor_entities.id")
      .where("contributions.candidate_id", req.params.id)
      .select(
        db.raw("COALESCE(donor_entities.canonical_name, donors_raw.name) as donor_name"),
        db.raw("SUM(contributions.amount_cents) as total_cents"),
        db.raw("COUNT(*) as contribution_count")
      )
      .groupByRaw("COALESCE(donor_entities.canonical_name, donors_raw.name)")
      .orderBy("total_cents", "desc")
      .limit(20);

    res.json({ data: { ...candidate, topDonors } });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch candidate" });
  }
});
