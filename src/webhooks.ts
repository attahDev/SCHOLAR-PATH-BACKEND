import type { Db } from "./db.js";

/**
 * Stores a billing event exactly once. Returns true if it is new and should be processed,
 * false if we have already seen it. Signature verification happens before this call.
 */
export async function recordWebhookEvent(db: Db, provider: string, eventId: string, type: string, payload: object): Promise<boolean> {
  const r = await db.query(
    `insert into webhook_events (provider, provider_event_id, type, payload) values ($1,$2,$3,$4)
     on conflict (provider, provider_event_id) do nothing returning id`, [provider, eventId, type, JSON.stringify(payload)]);
  return r.rows.length > 0;
}
