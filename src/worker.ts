import { connect } from "./pg.js";
import { makeSender } from "./notify/makeSender.js";
import { makeLlm } from "./ai/gemini.js";
import { countCalls } from "./ai/usage.js";
import { pollLoop, nightlyLoop } from "./runner.js";
import { autoLoop } from "./sources/auto.js";

const db = connect() as any;
const sender = makeSender();
const llm = countCalls(db as any, makeLlm());

console.log("Worker started");
pollLoop(db, 2000, { llm });
nightlyLoop(db, sender, { llm });
autoLoop(db as any, llm ?? null);
