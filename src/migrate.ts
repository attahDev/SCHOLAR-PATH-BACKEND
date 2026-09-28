import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "./db.js";

/** Applies pending .sql files in filename order. Each file runs in one transaction. */
export async function migrate(db: Db, dir: string): Promise<string[]> {
  const run = (sql: string) => (db.exec ? db.exec(sql) : db.query(sql));
  await run(`create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())`);
  const done = new Set((await db.query<{ name: string }>(`select name from schema_migrations`)).rows.map(r => r.name));
  const applied: string[] = [];
  for (const file of readdirSync(dir).filter(f => f.endsWith(".sql")).sort()) {
    if (done.has(file)) continue;
    const sql = readFileSync(join(dir, file), "utf8");
    await run("begin");
    try {
      await run(sql);
      await db.query(`insert into schema_migrations (name) values ($1)`, [file]);
      await run("commit");
      applied.push(file);
    } catch (e) {
      await run("rollback");
      throw new Error(`Migration ${file} failed: ${(e as Error).message}`);
    }
  }
  return applied;
}
