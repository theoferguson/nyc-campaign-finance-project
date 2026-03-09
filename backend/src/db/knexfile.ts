import "dotenv/config";
import type { Knex } from "knex";
import { fileURLToPath } from "url";
import path from "path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const config: Knex.Config = {
  client: "pg",
  connection: process.env.DATABASE_URL,
  pool: {
    min: 0,
    max: 10,
    acquireTimeoutMillis: 30000,
    idleTimeoutMillis: 30000,
    reapIntervalMillis: 1000,
    propagateCreateError: false,
  },
  migrations: {
    directory: path.join(__dirname, "migrations"),
    extension: "ts",
  },
  seeds: {
    directory: path.join(__dirname, "seeds"),
  },
};

export default config;
