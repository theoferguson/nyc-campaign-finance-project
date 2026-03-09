import { Router } from "express";
import db from "../db/connection.js";

export const donorRoutes = Router();

// List all donors with search, filters, sort, pagination
donorRoutes.get("/", async (req, res) => {
  try {
    const {
      q,
      state,
      city,
      sort = "name",
      order = "asc",
      limit = 50,
      offset = 0,
    } = req.query;

    let query = db("donors_raw").select(
      "donors_raw.id",
      "donors_raw.name",
      "donors_raw.address",
      "donors_raw.city",
      "donors_raw.state",
      "donors_raw.zip",
      "donors_raw.employer",
      "donors_raw.occupation"
    );
    let countQuery = db("donors_raw");

    if (q && typeof q === "string") {
      const pattern = `%${q}%`;
      query = query.whereRaw("LOWER(donors_raw.name) LIKE LOWER(?)", [pattern]);
      countQuery = countQuery.whereRaw("LOWER(name) LIKE LOWER(?)", [pattern]);
    }
    if (state && typeof state === "string") {
      query = query.where("donors_raw.state", state);
      countQuery = countQuery.where("state", state);
    }
    if (city && typeof city === "string") {
      query = query.whereRaw("LOWER(donors_raw.city) = LOWER(?)", [city]);
      countQuery = countQuery.whereRaw("LOWER(city) = LOWER(?)", [city]);
    }

    const validSorts = ["name", "city", "state", "employer", "occupation"];
    const sortCol = validSorts.includes(sort as string) ? (sort as string) : "name";
    const sortOrder = order === "desc" ? "desc" : "asc";

    const [{ count: total }] = await countQuery.count("* as count");

    const donors = await query
      .orderBy(`donors_raw.${sortCol}`, sortOrder)
      .limit(Number(limit))
      .offset(Number(offset));

    // Distinct filter values
    const states = await db("donors_raw")
      .distinct("state")
      .whereNotNull("state")
      .where("state", "!=", "")
      .orderBy("state")
      .limit(60);

    res.json({
      data: donors,
      total: Number(total),
      limit: Number(limit),
      offset: Number(offset),
      filters: {
        states: states.map((r: any) => r.state).filter(Boolean),
      },
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch donors" });
  }
});

// Fuzzy search donors via pg_trgm
donorRoutes.get("/search", async (req, res) => {
  try {
    const { q, limit = 20 } = req.query;

    if (!q || typeof q !== "string") {
      return res.status(400).json({ error: "Query parameter 'q' is required" });
    }

    const results = await db("donors_raw")
      .select(
        "donors_raw.*",
        db.raw("similarity(donors_raw.name, ?) as sim_score", [q])
      )
      .whereRaw("donors_raw.name % ?", [q])
      .orderBy("sim_score", "desc")
      .limit(Number(limit));

    res.json({ data: results });
  } catch (err) {
    res.status(500).json({ error: "Failed to search donors" });
  }
});

// List resolved donor entities
donorRoutes.get("/entities", async (req, res) => {
  try {
    const { limit = 50, offset = 0 } = req.query;

    const entities = await db("donor_entities")
      .orderBy("total_donated_cents", "desc")
      .limit(Number(limit))
      .offset(Number(offset));

    res.json({ data: entities });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch entities" });
  }
});

// Entity detail with raw aliases
donorRoutes.get("/entities/:id", async (req, res) => {
  try {
    const entity = await db("donor_entities")
      .where("id", req.params.id)
      .first();

    if (!entity) {
      return res.status(404).json({ error: "Entity not found" });
    }

    const aliases = await db("donors_raw")
      .where("entity_id", req.params.id)
      .select("id", "name", "address", "city", "state", "zip", "employer", "occupation");

    res.json({ data: { ...entity, aliases } });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch entity" });
  }
});
