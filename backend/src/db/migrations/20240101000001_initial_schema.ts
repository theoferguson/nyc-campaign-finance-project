import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  // Enable extensions
  await knex.raw("CREATE EXTENSION IF NOT EXISTS pg_trgm");
  await knex.raw('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');

  // Committees
  await knex.schema.createTable("committees", (t) => {
    t.uuid("id").primary().defaultTo(knex.raw("uuid_generate_v4()"));
    t.text("name").notNullable();
    t.text("type"); // candidate, pac, party
    t.text("treasurer");
    t.text("address");
    t.date("registered_at");
    t.text("external_id");
    t.text("source"); // nys, nyc, fec
    t.timestamps(true, true);

    t.unique(["external_id", "source"]);
  });

  // Candidates
  await knex.schema.createTable("candidates", (t) => {
    t.uuid("id").primary().defaultTo(knex.raw("uuid_generate_v4()"));
    t.text("name").notNullable();
    t.text("office");
    t.text("district");
    t.text("party");
    t.integer("election_year");
    t.uuid("committee_id").references("id").inTable("committees");
    t.text("external_id");
    t.text("source");
    t.timestamps(true, true);

    t.unique(["external_id", "source"]);
  });

  // Donor entities (resolved/clustered identities)
  await knex.schema.createTable("donor_entities", (t) => {
    t.uuid("id").primary().defaultTo(knex.raw("uuid_generate_v4()"));
    t.text("canonical_name").notNullable();
    t.text("canonical_address");
    t.float("confidence");
    t.text("cluster_method"); // fuzzy, graph, ml
    t.boolean("is_organization").defaultTo(false);
    t.bigInteger("total_donated_cents").defaultTo(0);
    t.timestamps(true, true);
  });

  // Raw donor records (as-filed)
  await knex.schema.createTable("donors_raw", (t) => {
    t.uuid("id").primary().defaultTo(knex.raw("uuid_generate_v4()"));
    t.text("name").notNullable();
    t.text("address");
    t.text("city");
    t.text("state");
    t.text("zip");
    t.text("employer");
    t.text("occupation");
    t.uuid("entity_id").references("id").inTable("donor_entities");
    t.text("source");
    t.jsonb("raw_json");
    t.timestamps(true, true);
  });

  // Contributions
  await knex.schema.createTable("contributions", (t) => {
    t.uuid("id").primary().defaultTo(knex.raw("uuid_generate_v4()"));
    t.uuid("donor_raw_id")
      .notNullable()
      .references("id")
      .inTable("donors_raw");
    t.uuid("entity_id").references("id").inTable("donor_entities");
    t.uuid("committee_id").references("id").inTable("committees");
    t.uuid("candidate_id").references("id").inTable("candidates");
    t.integer("amount_cents").notNullable();
    t.date("contributed_at").notNullable();
    t.text("contribution_type"); // individual, corporate, pac, in-kind
    t.text("filing_id");
    t.text("external_id");
    t.text("source");
    t.timestamps(true, true);

    t.unique(["external_id", "source"]);
  });

  // Entity resolution edges (similarity pairs)
  await knex.schema.createTable("entity_edges", (t) => {
    t.uuid("id").primary().defaultTo(knex.raw("uuid_generate_v4()"));
    t.uuid("entity_a_id")
      .notNullable()
      .references("id")
      .inTable("donor_entities");
    t.uuid("entity_b_id")
      .notNullable()
      .references("id")
      .inTable("donor_entities");
    t.float("similarity_score").notNullable();
    t.jsonb("match_signals");
    t.text("method"); // fuzzy, graph, ml
    t.timestamps(true, true);
  });

  // Indexes for performance
  await knex.raw(
    "CREATE INDEX idx_donors_raw_name_trgm ON donors_raw USING GIN (name gin_trgm_ops)"
  );
  await knex.raw(
    "CREATE INDEX idx_contributions_date ON contributions (contributed_at)"
  );
  await knex.raw(
    "CREATE INDEX idx_contributions_candidate ON contributions (candidate_id)"
  );
  await knex.raw(
    "CREATE INDEX idx_contributions_entity ON contributions (entity_id)"
  );
  await knex.raw(
    "CREATE INDEX idx_donors_raw_entity ON donors_raw (entity_id)"
  );
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("entity_edges");
  await knex.schema.dropTableIfExists("contributions");
  await knex.schema.dropTableIfExists("donors_raw");
  await knex.schema.dropTableIfExists("donor_entities");
  await knex.schema.dropTableIfExists("candidates");
  await knex.schema.dropTableIfExists("committees");
}
