import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable("donor_entities", (table) => {
    table.integer("community_id").nullable();
    table.index("community_id", "idx_donor_entities_community_id");
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable("donor_entities", (table) => {
    table.dropIndex("community_id", "idx_donor_entities_community_id");
    table.dropColumn("community_id");
  });
}
