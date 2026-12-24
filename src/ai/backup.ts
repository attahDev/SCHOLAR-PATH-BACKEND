import type { Db } from "../db.js";
import { AiError, type Llm } from "./types.js";
import { Gemini } from "./gemini.js";

export const BACKUP_MODEL = "gemini-3.1-flash-lite";
const IN = 0.3 / 1e6;
const OUT = 2.5 / 1e6;
const KEY = "gemini_spend";

const cost = (input: number, output: number) => input * IN + output * OUT;
const usd = (v: string | undefined, fallback: number) => (v === undefined || v === "" ? fallback : Number(v) || 0);
const day = () => new Date().toISOString().slice(0, 10);
const today = `case when value->>'day' = $2::text then (value->>'today')::float8 else 0 end`;

async function add(db: Db, amount: number, total: number, daily: number): Promise<boolean> {
  await db.query(`insert into app_flags (key, value) values ($1, '{"total":0,"today":0,"day":""}'::jsonb) on conflict (key) do nothing`, [KEY]);
  const r = await db.query(
    `update app_flags set value = jsonb_build_object('total', (value->>'total')::float8 + $3::float8, 'today', ${today} + $3::float8, 'day', $2::text)
      where key = $1 and (value->>'total')::float8 + $3::float8 <= $4::float8 and ${today} + $3::float8 <= $5::float8 returning key`,
    [KEY, day(), amount, total, daily]);
  return r.rows.length > 0;
}

export function withBackup(db: Db, main: Llm | null): Llm | null {
  const key = process.env.GEMINI_API_KEY;
  const total = usd(process.env.GEMINI_BUDGET_USD, 2);
  const daily = usd(process.env.GEMINI_DAILY_USD, total);
  if (!key || total <= 0 || daily <= 0) return main;

  const backup = async (sys: string, text: string, json?: boolean, max = 2048) => {
    const held = cost(Math.ceil((sys.length + text.length) / 2), max);
    if (!(await add(db, held, total, daily))) throw new AiError("DAILY_LIMIT", "Gemini spending limit reached");
    const gemini = new Gemini(key, BACKUP_MODEL, async (input, output) => { await add(db, cost(input, output) - held, Infinity, Infinity); });
    return gemini.gen(sys, text, json, max);
  };

  return {
    async gen(sys, text, json, max) {
      if (main) {
        try { return await main.gen(sys, text, json, max); }
        catch (e) { if (!(e instanceof AiError && e.code === "DAILY_LIMIT")) throw e; }
      }
      return backup(sys, text, json, max);
    },
  };
}
