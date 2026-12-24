import { connect } from "./pg.js";
import { createApiServer } from "./api/server.js";
import { makeSender } from "./notify/makeSender.js";
import { makeLlm, makeCrawlLlm } from "./ai/llm.js";
import { countCalls, paced } from "./ai/usage.js";
import { autoConfig } from "./sources/config.js";
import { makeStore } from "./storage/s3.js";
import { pollLoop, nightlyLoop } from "./runner.js";
import { autoLoop } from "./sources/auto.js";

const db = connect();
const port = Number(process.env.PORT ?? 3000);
const inviteOnly = process.env.INVITE_ONLY === "true";
if (inviteOnly && !process.env.APP_URL) {
  console.error("INVITE_ONLY is on but APP_URL is not set, so invite links would be broken");
  process.exit(1);
}
if (process.env.BETA_PREMIUM_FREE) {
  await (db as any).query(`insert into app_flags (key, value) values ('beta_premium_free', $1::jsonb) on conflict (key) do update set value = excluded.value`, [process.env.BETA_PREMIUM_FREE === "true" ? "true" : "false"]);
}
const emailReady = !!(process.env.BREVO_API_KEY && process.env.EMAIL_FROM);
const llm = countCalls(db as any, makeLlm());
const crawl = countCalls(db as any, makeCrawlLlm(db as any));
const store = makeStore();
const mail = makeSender();
const runJobs = process.env.RUN_JOBS === "true";
createApiServer(db as any, { mail, llm, store, inviteOnly, emailReady }).listen(port, () => {
  console.log(`API listening on :${port}`);
  console.log(`features: invite-only=${inviteOnly} email=${emailReady} ai=${!!llm} uploads=${!!store} billing=${!!process.env.PAYSTACK_SECRET_KEY} jobs=${runJobs}`);
  if (runJobs) {
    pollLoop(db as any, 2000, { llm: paced(crawl, autoConfig.aiGapSeconds * 1000) ?? undefined });
    nightlyLoop(db as any, mail, { llm });
    autoLoop(db as any, crawl ?? null);
  }
});
