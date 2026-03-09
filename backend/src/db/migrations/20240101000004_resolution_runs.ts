import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable("resolution_runs", (t) => {
    t.uuid("id").primary().defaultTo(knex.raw("gen_random_uuid()"));
    t.enu("status", ["pending", "running", "completed", "failed"]).notNullable().defaultTo("pending");
    t.timestamp("started_at").defaultTo(knex.fn.now());
    t.timestamp("completed_at");
    t.integer("duration_seconds");
    t.integer("total_donors");
    t.integer("clusters_found");
    t.integer("donors_clustered");
    t.integer("singletons");
    t.integer("communities_detected");
    t.integer("temporal_bursts");
    t.jsonb("full_stats");
    t.text("error_message");
    t.timestamps(true, true);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("resolution_runs");
}
