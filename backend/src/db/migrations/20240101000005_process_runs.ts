import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable("process_runs", (t) => {
    t.uuid("id").primary().defaultTo(knex.raw("gen_random_uuid()"));
    t.text("process_type").notNullable(); // 'data_sync', 'resolution', etc.
    t.enu("status", ["pending", "running", "completed", "failed"]).notNullable().defaultTo("pending");
    t.timestamp("started_at").defaultTo(knex.fn.now());
    t.timestamp("completed_at");
    t.float("duration_seconds");
    t.jsonb("stats"); // process-specific stats
    t.text("error_message");
    t.timestamps(true, true);
  });

  // Migrate existing resolution_runs data into process_runs
  const exists = await knex.schema.hasTable("resolution_runs");
  if (exists) {
    await knex.raw(`
      INSERT INTO process_runs (id, process_type, status, started_at, completed_at, duration_seconds, stats, error_message, created_at, updated_at)
      SELECT id, 'resolution', status, started_at, completed_at, duration_seconds, full_stats, error_message, created_at, updated_at
      FROM resolution_runs
    `);
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("process_runs");
}
