import type { Db } from "../db.js";
import type { Llm } from "./types.js";

const today = () => new Date().toISOString().slice(0, 10);

export async function usageToday(db: Db): Promise<number> {
  const v = (await db.query(`select value from app_flags where key = 'ai_usage'`)).rows[0]?.value;
  return v?.day === today() ? Number(v.n) || 0 : 0;
}

// Calls still allowed today: the daily cap, minus calls made, minus programme pages already waiting to be read.
export async function aiLeft(db: Db, cap: number): Promise<number> {
  if (cap <= 0) return Number.MAX_SAFE_INTEGER; // 0 means no daily limit
  const waiting = Number((await db.query(
    `select count(*)::int n from jobs j join watch_pages w on w.id = (j.payload->>'pageId')::int
      where j.queue = 'ingest' and j.type = 'check_page' and j.status in ('queued','running') and w.kind = 'programme'`)).rows[0].n);
  return Math.max(0, cap - (await usageToday(db)) - waiting);
}

export function countCalls(db: Db, llm: Llm | null): Llm | null {
  if (!llm) return null;
  return {
    async gen(sys, text, json, max) {
      const d = today();
      await db.query(
        `insert into app_flags (key, value) values ('ai_usage', jsonb_build_object('day', $1::text, 'n', 1))
         on conflict (key) do update set value = case when app_flags.value->>'day' = $1::text
           then jsonb_build_object('day', $1::text, 'n', (app_flags.value->>'n')::int + 1) else jsonb_build_object('day', $1::text, 'n', 1) end`, [d]).catch(() => {});
      return llm.gen(sys, text, json, max);
    },
  };
}
