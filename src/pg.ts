import pg from "pg";

/** Real Postgres connection for Render/Neon, satisfying the same Db interface the tests use with PGlite. */
export function connect(): pg.Pool {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("Set DATABASE_URL (use Neon's pooled connection string, the one with '-pooler' in the host)");
  return new pg.Pool({ connectionString, ssl: connectionString.includes("localhost") ? false : { rejectUnauthorized: false } });
}
