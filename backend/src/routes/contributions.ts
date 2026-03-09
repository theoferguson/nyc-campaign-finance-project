import { Router } from "express";
import db from "../db/connection.js";

export const contributionRoutes = Router();

// List contributions with filters
contributionRoutes.get("/", async (req, res) => {
  try {
    const {
      candidate_id,
      entity_id,
      min_amount,
      max_amount,
      start_date,
      end_date,
      limit = 50,
      offset = 0,
    } = req.query;

    let query = db("contributions")
      .join("donors_raw", "contributions.donor_raw_id", "donors_raw.id")
      .select(
        "contributions.*",
        "donors_raw.name as donor_name",
        "donors_raw.employer",
        "donors_raw.occupation"
      );

    if (candidate_id) query = query.where("contributions.candidate_id", candidate_id);
    if (entity_id) query = query.where("contributions.entity_id", entity_id);
    if (min_amount) query = query.where("amount_cents", ">=", Number(min_amount));
    if (max_amount) query = query.where("amount_cents", "<=", Number(max_amount));
    if (start_date) query = query.where("contributed_at", ">=", start_date);
    if (end_date) query = query.where("contributed_at", "<=", end_date);

    const contributions = await query
      .orderBy("contributed_at", "desc")
      .limit(Number(limit))
      .offset(Number(offset));

    res.json({ data: contributions, count: contributions.length });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch contributions" });
  }
});

// Aggregate stats
contributionRoutes.get("/stats", async (req, res) => {
  try {
    const { candidate_id, year } = req.query;

    let query = db("contributions");

    if (candidate_id) query = query.where("candidate_id", candidate_id);
    if (year) query = query.whereRaw("EXTRACT(YEAR FROM contributed_at) = ?", [Number(year)]);

    const stats = await query.select(
      db.raw("COUNT(*) as total_contributions"),
      db.raw("SUM(amount_cents) as total_cents"),
      db.raw("AVG(amount_cents) as avg_cents"),
      db.raw("MAX(amount_cents) as max_cents"),
      db.raw("COUNT(DISTINCT donor_raw_id) as unique_donors")
    ).first();

    res.json({ data: stats });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch stats" });
  }
});
