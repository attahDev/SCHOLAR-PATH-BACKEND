import type { Db } from "./db.js";

export type Queue = "decision" | "ingest" | "verify" | "notify" | "digest" | "export";

export async function enqueue(db: Db, queue: Queue, type: string, payload: object = {}, runAt = new Date()): Promise<number> {
  const r = await db.query(`insert into jobs (queue, type, payload, run_at) values ($1,$2,$3,$4) returning id`, [queue, type, JSON.stringify(payload), runAt]);
  return r.rows[0].id;
}

export async function claim(db: Db, queue: Queue) {
  const r = await db.query(
    `update jobs set status = 'running', locked_at = now(), attempts = attempts + 1
      where id = (select id from jobs where queue = $1 and status = 'queued' and run_at <= now()
                  order by (type = 'recompute_user') desc,
                    exists (select 1 from watch_pages w where jobs.type = 'check_page' and w.id = (jobs.payload->>'pageId')::int and w.kind = 'programme') desc,
                    run_at for update skip locked limit 1)
      returning id, type, payload, attempts, max_attempts`, [queue]);
  return r.rows[0] ?? null;
}

export async function complete(db: Db, id: number) { await db.query(`update jobs set status = 'done' where id = $1`, [id]); }

export async function fail(db: Db, id: number, error: string) {
  await db.query(
    `update jobs set last_error = $2,
       status = case when attempts >= max_attempts then 'failed' else 'queued' end,
       run_at = now() + (power(2, attempts) * interval '1 minute')
     where id = $1`, [id, error]);
}

export async function queueOpportunity(db: Db, opportunityId: number): Promise<void> {
  const queued = await db.query(`select 1 from jobs where queue='decision' and type='recompute_opportunity' and status='queued' and payload->>'opportunityId'=$1 limit 1`, [String(opportunityId)]);
  if (!queued.rows.length) await enqueue(db, "decision", "recompute_opportunity", { opportunityId });
}

export async function queueUser(db: Db, userId: string): Promise<void> {
  const queued = await db.query(`select 1 from jobs where queue='decision' and type='recompute_user' and status='queued' and payload->>'userId'=$1 limit 1`, [userId]);
  if (!queued.rows.length) await enqueue(db, "decision", "recompute_user", { userId });
}

export async function releaseStuck(db: Db): Promise<void> {
  await db.query(`update jobs set status = 'queued' where status = 'running' and locked_at < now() - interval '2 minutes'`);
}
