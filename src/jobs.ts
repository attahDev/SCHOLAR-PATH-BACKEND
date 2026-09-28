import type { Db } from "./db.js";

export type Queue = "decision" | "ingest" | "verify" | "notify" | "digest" | "export";

export async function enqueue(db: Db, queue: Queue, type: string, payload: object = {}, runAt = new Date()): Promise<number> {
  const r = await db.query(`insert into jobs (queue, type, payload, run_at) values ($1,$2,$3,$4) returning id`, [queue, type, JSON.stringify(payload), runAt]);
  return r.rows[0].id;
}

/** Claim one ready job. `for update skip locked` lets many workers run without double-processing. */
export async function claim(db: Db, queue: Queue) {
  const r = await db.query(
    `update jobs set status = 'running', locked_at = now(), attempts = attempts + 1
      where id = (select id from jobs where queue = $1 and status = 'queued' and run_at <= now()
                  order by run_at for update skip locked limit 1)
      returning id, type, payload, attempts, max_attempts`, [queue]);
  return r.rows[0] ?? null;
}

export async function complete(db: Db, id: number) { await db.query(`update jobs set status = 'done' where id = $1`, [id]); }

/** Retry with exponential backoff until max_attempts, then mark failed. */
export async function fail(db: Db, id: number, error: string) {
  await db.query(
    `update jobs set last_error = $2,
       status = case when attempts >= max_attempts then 'failed' else 'queued' end,
       run_at = now() + (power(2, attempts) * interval '1 minute')
     where id = $1`, [id, error]);
}
