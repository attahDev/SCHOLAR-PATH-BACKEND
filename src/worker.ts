// Entry point for the Render BACKGROUND WORKER service: `node dist/worker.js` (or `tsx src/worker.ts`).
// Separate process from the API so a slow recompute never blocks a request.
import { connect } from "./pg.js";
import { claim, complete, fail, type Queue } from "./jobs.js";
import { recomputeUser } from "./decision/engine.js";
import { onDecisionsUpdated, runNightly } from "./notify/worker.js";
import { newMatchAlerts } from "./notify/triggers.js";
import { RecordingSender, type Sender } from "./notify/sender.js";
import { ResendSender } from "./notify/resendSender.js";

const db = connect() as any;
const sender: Sender = process.env.RESEND_API_KEY && process.env.EMAIL_FROM
  ? new ResendSender(process.env.RESEND_API_KEY, process.env.EMAIL_FROM)
  : (console.warn("RESEND_API_KEY/EMAIL_FROM not set: notifications are NOT being delivered"), new RecordingSender());

const QUEUES: Queue[] = ["decision", "ingest", "verify", "notify", "digest", "export"];
const POLL_MS = 2000;

async function processOne(queue: Queue): Promise<boolean> {
  const job = await claim(db, queue);
  if (!job) return false;
  try {
    if (queue === "decision" && job.type === "recompute_user") {
      await recomputeUser(db, job.payload.userId);
      await onDecisionsUpdated(db, job.payload.userId);
    } else if (queue === "notify" && job.type === "new_match_alerts") {
      await newMatchAlerts(db, job.payload.userId);
    }
    // "ingest" and "verify" job types are placeholders for future automated scraping/re-verification.
    await complete(db, job.id);
  } catch (e: any) {
    console.error(`Job ${job.id} (${queue}/${job.type}) failed:`, e?.message);
    await fail(db, job.id, e?.message ?? "Unknown error");
  }
  return true;
}

async function pollLoop() {
  for (;;) {
    let didWork = false;
    for (const q of QUEUES) if (await processOne(q)) didWork = true;
    if (!didWork) await new Promise(r => setTimeout(r, POLL_MS));
  }
}

/** Runs deadline reminders + weekly digests + the send step once every 24h. Render Cron can also
 *  call a dedicated script instead of relying on this in-process timer -- either is fine. */
async function nightlyLoop() {
  for (;;) {
    const now = new Date();
    const next = new Date(now); next.setUTCHours(6, 0, 0, 0); if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
    await new Promise(r => setTimeout(r, next.getTime() - now.getTime()));
    try { console.log("Nightly run:", await runNightly(db, sender)); }
    catch (e) { console.error("Nightly run failed:", e); }
  }
}

console.log("Worker started");
pollLoop();
nightlyLoop();
