import "dotenv/config";
import { Worker, Job } from "bullmq";
import db from "../db/connection.js";
import { redisConnection } from "./queues.js";

const RESOLUTION_SERVICE_URL = process.env.RESOLUTION_SERVICE_URL || "http://localhost:8000";
const RESOLUTION_API_TOKEN = process.env.RESOLUTION_API_TOKEN || "";

// Node's built-in fetch uses undici with a 300s headersTimeout by default.
// Our resolution pipeline can take 10+ minutes, so we need a custom dispatcher.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { Agent: UndiciAgent } = require("undici") as { Agent: new (opts: any) => any };
const RESOLUTION_TIMEOUT = 3 * 60 * 60 * 1000; // 3 hours

const longTimeoutDispatcher = new UndiciAgent({
  headersTimeout: RESOLUTION_TIMEOUT,
  bodyTimeout: RESOLUTION_TIMEOUT,
  connectTimeout: 30_000,
});

const connection = redisConnection;

// Long-running jobs need extended lock duration to avoid stalling.
// BullMQ default is 30s — our jobs can take 30+ minutes with large datasets.
const LOCK_DURATION = RESOLUTION_TIMEOUT;
const LOCK_RENEW_INTERVAL = 30_000;   // renew lock every 30s

function log(level: string, msg: string, meta?: Record<string, unknown>) {
  const ts = new Date().toISOString();
  const metaStr = meta ? " " + JSON.stringify(meta) : "";
  console.log(`${ts} [Worker] [${level}] ${msg}${metaStr}`);
}

/** Periodically extend the job lock to prevent stall detection during long operations. */
function startLockKeepAlive(job: Job): ReturnType<typeof setInterval> {
  return setInterval(async () => {
    try {
      await job.extendLock(job.token!, LOCK_DURATION);
    } catch {
      // Lock extension can fail if job is already completed/removed — ignore
    }
  }, LOCK_RENEW_INTERVAL);
}

// ---------------------------------------------------------------------------
// Data Sync Worker
// ---------------------------------------------------------------------------

const dataSyncWorker = new Worker(
  "data-sync",
  async (job: Job) => {
    const { runId } = job.data;
    const start = Date.now();
    const keepAlive = startLockKeepAlive(job);

    log("INFO", `Data sync started`, { jobId: job.id, runId, attempt: job.attemptsMade + 1 });

    await db("process_runs").where("id", runId).update({
      status: "running",
      started_at: db.fn.now(),
      error_message: null,
      updated_at: db.fn.now(),
    });

    try {
      const [beforeDonors] = await db("donors_raw").count("id as count");
      const [beforeContribs] = await db("contributions").count("id as count");
      log("INFO", `Pre-sync counts`, {
        donors: Number(beforeDonors.count),
        contributions: Number(beforeContribs.count),
      });

      await job.updateProgress(5);

      const { scrapeNycCfb } = await import("../scrapers/nyc-cfb.js");
      await scrapeNycCfb((pct: number) => {
        job.updateProgress(Math.round(5 + pct * 0.9));
        log("INFO", `Data sync progress: ${Math.round(pct * 100)}%`, { runId });
      });

      await job.updateProgress(95);

      const [afterDonors] = await db("donors_raw").count("id as count");
      const [afterContribs] = await db("contributions").count("id as count");

      const durationSeconds = (Date.now() - start) / 1000;
      const stats = {
        donors_before: Number(beforeDonors.count),
        donors_after: Number(afterDonors.count),
        donors_added: Number(afterDonors.count) - Number(beforeDonors.count),
        contributions_before: Number(beforeContribs.count),
        contributions_after: Number(afterContribs.count),
        contributions_added: Number(afterContribs.count) - Number(beforeContribs.count),
        duration_s: Math.round(durationSeconds * 10) / 10,
      };

      await db("process_runs").where("id", runId).update({
        status: "completed",
        completed_at: db.fn.now(),
        duration_seconds: durationSeconds,
        stats: JSON.stringify(stats),
        updated_at: db.fn.now(),
      });

      await job.updateProgress(100);
      log("INFO", `Data sync completed`, { runId, ...stats });
      return stats;
    } catch (err: any) {
      const durationSeconds = (Date.now() - start) / 1000;
      log("ERROR", `Data sync failed`, {
        runId,
        error: err.message,
        attempt: job.attemptsMade + 1,
        stack: err.stack,
      });

      await db("process_runs").where("id", runId).update({
        status: "failed",
        completed_at: db.fn.now(),
        duration_seconds: durationSeconds,
        error_message: err.message || "Unknown error",
        updated_at: db.fn.now(),
      });

      throw err;
    } finally {
      clearInterval(keepAlive);
    }
  },
  {
    connection,
    concurrency: 1,
    lockDuration: LOCK_DURATION,
  }
);

// ---------------------------------------------------------------------------
// Resolution Worker
// ---------------------------------------------------------------------------

const resolutionWorker = new Worker(
  "resolution",
  async (job: Job) => {
    const { runId } = job.data;
    const start = Date.now();
    const keepAlive = startLockKeepAlive(job);

    log("INFO", `Resolution started`, { jobId: job.id, runId, attempt: job.attemptsMade + 1 });

    await db("process_runs").where("id", runId).update({
      status: "running",
      started_at: db.fn.now(),
      error_message: null,
      updated_at: db.fn.now(),
    });

    try {
      await job.updateProgress(5);
      log("INFO", `Calling resolution service at ${RESOLUTION_SERVICE_URL}/resolve`, { runId });

      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (RESOLUTION_API_TOKEN) {
        headers["Authorization"] = `Bearer ${RESOLUTION_API_TOKEN}`;
      }

      const response = await fetch(`${RESOLUTION_SERVICE_URL}/resolve`, {
        method: "POST",
        headers,
        signal: AbortSignal.timeout(RESOLUTION_TIMEOUT),
        // @ts-expect-error -- undici dispatcher option available in Node but not in global fetch types
        dispatcher: longTimeoutDispatcher,
      });

      if (!response.ok) {
        const text = await response.text();
        throw new Error(`Resolution service returned ${response.status}: ${text}`);
      }

      await job.updateProgress(90);

      const result = await response.json();
      const stats = result.stats || {};
      const durationSeconds = stats.total_time_s || (Date.now() - start) / 1000;

      await db("process_runs").where("id", runId).update({
        status: "completed",
        completed_at: db.fn.now(),
        duration_seconds: durationSeconds,
        stats: JSON.stringify(stats),
        updated_at: db.fn.now(),
      });

      await job.updateProgress(100);
      log("INFO", `Resolution completed`, { runId, ...stats });
      return stats;
    } catch (err: any) {
      const durationSeconds = (Date.now() - start) / 1000;
      log("ERROR", `Resolution failed`, {
        runId,
        error: err.message,
        attempt: job.attemptsMade + 1,
        stack: err.stack,
      });

      await db("process_runs").where("id", runId).update({
        status: "failed",
        completed_at: db.fn.now(),
        duration_seconds: durationSeconds,
        error_message: err.message || "Unknown error",
        updated_at: db.fn.now(),
      });

      throw err;
    } finally {
      clearInterval(keepAlive);
    }
  },
  {
    connection,
    concurrency: 1,
    lockDuration: LOCK_DURATION,
  }
);

// ---------------------------------------------------------------------------
// Worker lifecycle
// ---------------------------------------------------------------------------

function setupWorkerEvents(worker: Worker, name: string) {
  worker.on("completed", (job) => {
    log("INFO", `${name} job completed`, { jobId: job?.id });
  });

  worker.on("failed", (job, err) => {
    log("ERROR", `${name} job failed`, {
      jobId: job?.id,
      error: err.message,
      attemptsMade: job?.attemptsMade,
      willRetry: (job?.attemptsMade ?? 0) < (job?.opts?.attempts ?? 0),
    });
  });

  worker.on("error", (err) => {
    log("ERROR", `${name} worker error`, { error: err.message });
  });
}

setupWorkerEvents(dataSyncWorker, "data-sync");
setupWorkerEvents(resolutionWorker, "resolution");

log("INFO", "Workers started — listening for jobs on queues: data-sync, resolution");

// Graceful shutdown
async function shutdown(signal: string) {
  log("INFO", `Received ${signal}, shutting down workers...`);
  await Promise.all([
    dataSyncWorker.close(),
    resolutionWorker.close(),
  ]);
  await db.destroy();
  log("INFO", "Workers shut down cleanly");
  process.exit(0);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

// Mark any stale "running" process_runs as failed on startup
// (from previous worker crashes)
async function cleanupStaleRuns() {
  const stale = await db("process_runs")
    .whereIn("status", ["running", "pending"])
    .update({
      status: "failed",
      completed_at: db.fn.now(),
      error_message: "Worker process restarted — job interrupted",
      updated_at: db.fn.now(),
    });

  if (stale > 0) {
    log("WARN", `Cleaned up ${stale} stale process run(s) from previous crash`);
  }
}

cleanupStaleRuns().catch((err) => {
  log("ERROR", `Failed to cleanup stale runs`, { error: err.message });
});
