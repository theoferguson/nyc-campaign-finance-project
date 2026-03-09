import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.raw(
    "CREATE UNIQUE INDEX idx_donors_raw_name_addr_source ON donors_raw (name, COALESCE(address, ''), source)"
  );
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw("DROP INDEX IF EXISTS idx_donors_raw_name_addr_source");
}
