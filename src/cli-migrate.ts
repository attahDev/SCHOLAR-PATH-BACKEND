import pg from "pg";
import { fileURLToPath } from "node:url";
import { migrate } from "./migrate.js";

const url = process.env.DATABASE_URL;
if (!url) { console.error("Set DATABASE_URL"); process.exit(1); }
const client = new pg.Client({ connectionString: url });
await client.connect();
const applied = await migrate(client, fileURLToPath(new URL("../db/migrations", import.meta.url)));
console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Up to date");
await client.end();
