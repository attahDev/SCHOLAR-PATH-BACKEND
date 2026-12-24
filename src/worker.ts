import { connect } from "./pg.js";
import { makeSender } from "./notify/makeSender.js";
import { makeCrawlLlm, makeLlm } from "./ai/llm.js";
import { countCalls, paced } from "./ai/usage.js";
import { autoConfig } from "./sources/config.js";
import { pollLoop, nightlyLoop } from "./runner.js";
import { autoLoop } from "./sources/auto.js";

const db = connect() as any;
const sender = makeSender();
const llm = countCalls(db as any, makeLlm());
const crawl = countCalls(db as any, makeCrawlLlm(db as any));

console.log("Worker started");
pollLoop(db, 2000, { llm: paced(crawl, autoConfig.aiGapSeconds * 1000) ?? undefined });
nightlyLoop(db, sender, { llm });
autoLoop(db as any, crawl ?? null);
