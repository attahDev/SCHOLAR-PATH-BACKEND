import type { Db } from "../db.js";
import type { Llm } from "./types.js";
import { AiError } from "./types.js";

const today = () => new Date().toISOString().slice(0, 10);

export async function usageToday(db: Db): Promise<number> {
  const v = (await db.query(`select value from app_flags where key = 'ai_usage'`)).rows[0]?.value;
  return v?.day === today() ? Number(v.n) || 0 : 0;
}

// Calls still allowed today: the daily cap, minus calls made, minus programme pages already waiting to be read.
export async function aiLeft(db: Db, cap: number): Promise<number> {
  const hit = (await db.query(`select value from app_flags where key = 'ai_daily_limit'`)).rows[0]?.value;
  if (hit?.day === today()) return 0; // the provider said the day's allowance is used up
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
      try {
        return await llm.gen(sys, text, json, max);
      } catch (e) {
        if (e instanceof AiError && e.code === "DAILY_LIMIT")
          await db.query(`insert into app_flags (key, value) values ('ai_daily_limit', jsonb_build_object('day', $1::text)) on conflict (key) do update set value = jsonb_build_object('day', $1::text)`, [d]).catch(() => {});
        throw e;
      }
    },
  };
}

// Keeps a minimum gap between calls, for providers with a tokens-per-minute limit. Used for the crawler only, so chat is never slowed.
export function paced(llm: Llm | null, gapMs: number): Llm | null {
  if (!llm || gapMs <= 0) return llm;
  let next = 0;
  return {
    async gen(sys, text, json, max) {
      const wait = next - Date.now();
      next = Math.max(next, Date.now()) + gapMs;
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      return llm.gen(sys, text, json, max);
    },
  };
}
