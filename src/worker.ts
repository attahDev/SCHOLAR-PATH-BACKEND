import { connect } from "./pg.js";
import { makeSender } from "./notify/makeSender.js";
import { pollLoop, nightlyLoop } from "./runner.js";

const db = connect() as any;
const sender = makeSender();

console.log("Worker started");
pollLoop(db);
nightlyLoop(db, sender);
