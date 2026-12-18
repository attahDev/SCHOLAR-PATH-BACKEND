import { readFileSync } from "node:fs";
import { addPages, queueDue, checkPage } from "../src/sources/watch.js";
import { makeLlm } from "../src/ai/gemini.js";

const [cmd, ...args] = process.argv.slice(2);
const usage = `Usage:
  npx tsx scripts/watch.ts add <url> [--kind programme|index|sitemap] [--school "Name"] [--country DE] [--filter /masters/]
  npx tsx scripts/watch.ts add-file pages.json
  npx tsx scripts/watch.ts run [count]
  npx tsx scripts/watch.ts list`;
if (!cmd) { console.error(usage); process.exit(1); }

let db: any;
if (process.env.DEV_DB) {
  const { PGlite } = await import("@electric-sql/pglite");
  db = new PGlite(process.env.DEV_DB);
  const { migrate } = await import("../src/migrate.js");
  await migrate(db, new URL("../db/migrations", import.meta.url).pathname);
} else {
  const { connect } = await import("../src/pg.js");
  db = connect();
}

const flag = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const admin = async () => {
  const r = (await db.query(`select id from users where role = 'admin' and deleted_at is null order by created_at limit 1`)).rows[0];
  if (!r) { console.error("No admin user yet. Run scripts/create-admin.ts first."); process.exit(1); }
  return r.id as string;
};

if (cmd === "add" || cmd === "add-file") {
  const pages = cmd === "add"
    ? [{ url: args[0], kind: flag("kind"), school: flag("school"), countryIso2: flag("country"), pathFilter: flag("filter") }]
    : JSON.parse(readFileSync(args[0], "utf8"));
  for (const r of await addPages(db, await admin(), pages)) console.log(`${r.id ? "added  " : "skipped"}  ${r.url}${r.error ? "  " + r.error : ""}`);
} else if (cmd === "run") {
  const llm = makeLlm();
  const n = await queueDue(db, new Date(), Number(args[0] ?? 20));
  const ids = (await db.query(`select payload->>'pageId' id from jobs where queue = 'ingest' and type = 'check_page' and status = 'queued' order by id limit $1`, [n])).rows;
  for (const j of ids) {
    const out = await checkPage(db, Number(j.id), { llm }).catch((e: any) => `error: ${e.message}`);
    await db.query(`update jobs set status = 'done' where queue = 'ingest' and type = 'check_page' and payload->>'pageId' = $1`, [j.id]);
    const w = (await db.query(`select url from watch_pages where id = $1`, [j.id])).rows[0];
    console.log(`${String(out).padEnd(10)} ${w?.url}`);
  }
  console.log(`\n${ids.length} pages checked. Review new ones under Admin, and open changes at GET /admin/changes.`);
} else if (cmd === "list") {
  for (const w of (await db.query(`select id, status, kind, url, last_error from watch_pages order by id`)).rows) console.log(`${w.id}\t${w.status}\t${w.kind}\t${w.url}${w.last_error ? "\t" + w.last_error : ""}`);
} else { console.error(usage); process.exit(1); }
process.exit(0);
