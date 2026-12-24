import type { Db } from "./db.js";
import { claim, complete, fail, releaseStuck, type Queue } from "./jobs.js";
import { recomputeUser, recomputeOpportunity, catchUp } from "./decision/engine.js";
import { onDecisionsUpdated, runNightly } from "./notify/worker.js";
import { newMatchAlerts, searchAlerts } from "./notify/triggers.js";
import type { Sender } from "./notify/sender.js";
import type { Llm } from "./ai/types.js";
import { checkPage } from "./sources/watch.js";

const QUEUES: Queue[] = ["decision", "ingest", "verify", "notify", "digest", "export"];

export interface RunDeps { llm?: Llm | null }

export async function processOne(db: Db, queue: Queue, deps: RunDeps = {}): Promise<boolean> {
  const job = await claim(db, queue);
  if (!job) return false;
  try {
    if (queue === "decision" && job.type === "recompute_user") {
      await recomputeUser(db, job.payload.userId);
      await onDecisionsUpdated(db, job.payload.userId);
    } else if (queue === "decision" && job.type === "recompute_opportunity") {
      for (const userId of await recomputeOpportunity(db, job.payload.opportunityId)) await onDecisionsUpdated(db, userId);
    } else if (queue === "ingest" && job.type === "check_page") {
      await checkPage(db, job.payload.pageId, { llm: deps.llm ?? null });
    } else if (queue === "notify" && job.type === "new_match_alerts") {
      await newMatchAlerts(db, job.payload.userId);
      await searchAlerts(db, job.payload.userId);
    }
    await complete(db, job.id);
  } catch (e: any) {
    console.error(`Job ${job.id} (${queue}/${job.type}) failed:`, e?.message);
    await fail(db, job.id, e?.message ?? "Unknown error");
  }
  return true;
}

export async function pollLoop(db: Db, ms = 2000, deps: RunDeps = {}): Promise<never> {
  await releaseStuck(db).catch(e => console.error("Releasing stuck jobs failed:", e?.message));
  await catchUp(db).catch(e => console.error("Catch up failed:", e?.message));
  const lane = async (queues: Queue[]): Promise<never> => {
    for (;;) {
      let did = false;
      for (const q of queues) if (await processOne(db, q, deps).catch(() => false)) did = true;
      if (!did) await new Promise(r => setTimeout(r, ms));
    }
  };
  return Promise.race([lane(["ingest"]), lane(QUEUES.filter(q => q !== "ingest"))]);
}

export async function nightlyLoop(db: Db, sender: Sender, deps: RunDeps = {}): Promise<never> {
  for (;;) {
    const now = new Date();
    const next = new Date(now); next.setUTCHours(6, 0, 0, 0); if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
    await new Promise(r => setTimeout(r, next.getTime() - now.getTime()));
    try { console.log("Nightly run:", await runNightly(db, sender)); }
    catch (e) { console.error("Nightly run failed:", e); }
  }
}
