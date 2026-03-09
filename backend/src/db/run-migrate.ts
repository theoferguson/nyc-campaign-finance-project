import knex from "knex";
import config from "./knexfile.js";

const db = knex(config);

async function run() {
  console.log("Running migrations...");
  const [batch, migrations] = await db.migrate.latest();
  console.log(`Batch ${batch}: ${migrations.length} migrations applied`);
  for (const m of migrations) {
    console.log(`  ✓ ${m}`);
  }
  await db.destroy();
}

run().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
