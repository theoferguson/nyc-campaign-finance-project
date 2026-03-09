import { Router } from "express";
import db from "../db/connection.js";
import { dataSyncQueue, resolutionQueue } from "../workers/queues.js";

export const resolutionRoutes = Router();

// ---------------------------------------------------------------------------
// General status overview
// ---------------------------------------------------------------------------
resolutionRoutes.get("/status", async (_req, res) => {
  try {
    const activeRun = await db("process_runs")
      .where("process_type", "resolution")
      .whereIn("status", ["pending", "running"])
      .orderBy("started_at", "desc")
      .first();

    const lastCompleted = await db("process_runs")
      .where("process_type", "resolution")
      .where("status", "completed")
      .orderBy("completed_at", "desc")
      .first();

    const lastSync = await db("process_runs")
      .where("process_type", "data_sync")
      .where("status", "completed")
      .orderBy("completed_at", "desc")
      .first();

    const [entityCount] = await db("donor_entities").count("id as count");
    const [donorCount] = await db("donors_raw").count("id as count");
    const [linkedCount] = await db("donors_raw").whereNotNull("entity_id").count("id as count");
    const [contribCount] = await db("contributions").count("id as count");
    const [candidateCount] = await db("candidates").count("id as count");
    const [communityCount] = await db("donor_entities").whereNotNull("community_id").countDistinct("community_id as count");

    const newestDonor = await db("donors_raw").max("created_at as latest").first();
    const newestContrib = await db("contributions").max("created_at as latest").first();

    res.json({
      data: {
        active_run: activeRun || null,
        last_resolution: lastCompleted || null,
        last_sync: lastSync || null,
        newest_data: {
          donor: newestDonor?.latest || null,
          contribution: newestContrib?.latest || null,
        },
        counts: {
          total_donors: Number(donorCount.count),
          linked_donors: Number(linkedCount.count),
          total_entities: Number(entityCount.count),
          total_contributions: Number(contribCount.count),
          total_candidates: Number(candidateCount.count),
          total_communities: Number(communityCount.count),
        },
      },
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch status" });
  }
});

// ---------------------------------------------------------------------------
// Run history
// ---------------------------------------------------------------------------
resolutionRoutes.get("/runs", async (req, res) => {
  try {
    const { process_type } = req.query;
    let query = db("process_runs").orderBy("started_at", "desc").limit(50);
    if (process_type) {
      query = query.where("process_type", String(process_type));
    }
    const runs = await query;
    res.json({ data: runs });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch runs" });
  }
});

// ---------------------------------------------------------------------------
// Single run detail
// ---------------------------------------------------------------------------
resolutionRoutes.get("/runs/:id", async (req, res) => {
  try {
    const run = await db("process_runs").where("id", req.params.id).first();
    if (!run) return res.status(404).json({ error: "Run not found" });
    res.json({ data: run });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch run" });
  }
});

// ---------------------------------------------------------------------------
// Trigger resolution (enqueue via BullMQ)
// ---------------------------------------------------------------------------
resolutionRoutes.post("/run", async (_req, res) => {
  try {
    const activeRun = await db("process_runs")
      .where("process_type", "resolution")
      .whereIn("status", ["pending", "running"])
      .first();

    if (activeRun) {
      return res.status(409).json({
        error: "A resolution run is already in progress",
        run_id: activeRun.id,
      });
    }

    const [run] = await db("process_runs")
      .insert({ process_type: "resolution", status: "pending" })
      .returning("*");

    await resolutionQueue.add("resolve", { runId: run.id }, {
      jobId: run.id, // deduplicate by run ID
    });

    console.log(`[API] Resolution job enqueued: ${run.id}`);
    res.status(202).json({ data: run });
  } catch (err) {
    res.status(500).json({ error: "Failed to start resolution run" });
  }
});

// ---------------------------------------------------------------------------
// Trigger data sync (enqueue via BullMQ)
// ---------------------------------------------------------------------------
resolutionRoutes.post("/sync", async (_req, res) => {
  try {
    const activeSync = await db("process_runs")
      .where("process_type", "data_sync")
      .whereIn("status", ["pending", "running"])
      .first();

    if (activeSync) {
      return res.status(409).json({
        error: "A data sync is already in progress",
        run_id: activeSync.id,
      });
    }

    const [run] = await db("process_runs")
      .insert({ process_type: "data_sync", status: "pending" })
      .returning("*");

    await dataSyncQueue.add("sync", { runId: run.id }, {
      jobId: run.id,
    });

    console.log(`[API] Data sync job enqueued: ${run.id}`);
    res.status(202).json({ data: run });
  } catch (err) {
    res.status(500).json({ error: "Failed to start data sync" });
  }
});
