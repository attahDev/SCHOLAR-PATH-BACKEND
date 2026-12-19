import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { createApiServer } from "../src/api/server.js";
import { register } from "../src/auth/service.js";
import { stageRecord, publishStaged } from "../src/catalog/staging.js";
import { activate } from "../src/catalog/lifecycle.js";
import { Gemini } from "../src/ai/gemini.js";
import { AiError, type Llm } from "../src/ai/types.js";
import { Groq } from "../src/ai/groq.js";
import { aiProvider } from "../src/ai/llm.js";

let bad = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) bad++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];

const adm = (await register(db, "adm@x.com", "correct-horse-9")).userId;
await q(`update users set role='admin' where id=$1`, [adm]);
const st = await stageRecord(db, { origin: "manual", extracted: {
  type: "program", title: "MSc Advisor Test", degreeLevel: "master", fieldSlug: "data-science",
  university: { name: "Adv Uni", countryIso2: "DE" }, source: { url: "https://adv.example.edu/msc", type: "university" },
  program: { durationMonths: 24, tuitionAmount: 2000, tuitionCurrency: "EUR", tuitionPeriod: "year" },
  requirements: [{ kind: "min_gpa", operator: ">=", value: { value: 2.0, scale: 4 } }], deadlines: [{ type: "admission", closesOn: "2027-06-01" }] } });
const pub = await publishStaged(db, st.id, adm); await activate(db, pub.opportunityId, adm);
const oid = pub.opportunityId;

const log: Array<{ sys: string; text: string; json: boolean }> = [];
let reply = "It looks like a good match on the data given.";
let boom = false;
const llm: Llm = { async gen(sys, text, json = false) { log.push({ sys, text, json }); if (boom) throw new AiError("PROVIDER_ERROR", "down"); return reply; } };

const srv = createApiServer(db, { llm });
const off = createApiServer(db);
await new Promise<void>(r => srv.listen(0, r));
await new Promise<void>(r => off.listen(0, r));
const port = (srv.address() as any).port, port2 = (off.address() as any).port;
let token = "";
const call = async (method: string, path: string, body?: unknown, pt = port) => {
  const r = await fetch(`http://127.0.0.1:${pt}${path}`, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};

await call("POST", "/auth/register", { email: "secret.person@x.com", password: "correct-horse-1", consent: true });
token = (await call("POST", "/auth/login", { email: "secret.person@x.com", password: "correct-horse-1", consent: true })).body.token;

const a1 = await call("POST", "/advisor/ask", { opportunityId: oid, question: "Is my GPA enough?" });
check("ask returns the answer", a1.status === 200 && a1.body.answer === reply);
check("prompt has the opportunity", log[0].text.includes("MSc Advisor Test") && log[0].text.includes("eligibility"));
check("prompt has the question as data", log[0].text.includes("Is my GPA enough?") && log[0].text.includes("<<<"));
check("prompt never carries the email", !log[0].text.includes("secret.person"));
check("rules forbid odds and invented facts", /Never give odds/.test(log[0].sys) && /Never invent/.test(log[0].sys));

check("short question rejected", (await call("POST", "/advisor/ask", { opportunityId: oid, question: "?" })).status === 400);
check("long question rejected", (await call("POST", "/advisor/ask", { opportunityId: oid, question: "x".repeat(501) })).status === 400);
check("missing opportunity is 404", (await call("POST", "/advisor/ask", { opportunityId: 999999, question: "Anything?" })).status === 404);
check("no token is 401", (await fetch(`http://127.0.0.1:${port}/advisor/ask`, { method: "POST", body: "{}" })).status === 401);

const before = log.length;
boom = true;
const f = await call("POST", "/advisor/ask", { opportunityId: oid, question: "Will this fail?" });
check("provider failure is 502", f.status === 502);
boom = false;
const left = (await call("POST", "/advisor/ask", { opportunityId: oid, question: "Still works?" })).status;
check("a failed call does not use up a question", left === 200);

for (let i = 0; i < 3; i++) await call("POST", "/advisor/ask", { opportunityId: oid, question: "Another one?" });
const over = await call("POST", "/advisor/ask", { opportunityId: oid, question: "One too many?" });
check("free plan stops at 5 a day", over.status === 402 && over.body.code === "LIMIT_REACHED", JSON.stringify(over));
const used = log.length;
await call("POST", "/advisor/ask", { opportunityId: oid, question: "Blocked?" });
check("blocked call never reaches the model", log.length === used);
check("paywall tracked", (await q(`select count(*)::int c from events where name='paywall_shown'`))[0].c >= 1);

await q(`delete from usage_counters`);
reply = "```json\n" + JSON.stringify({ fields: ["data-science", "not-a-field"], countries: ["DE", "ZZ"], degreeLevel: "master", maxTuitionEur: 3000, maxAnnualTotalEur: -5, funding: "bogus", anywhere: "yes" }) + "\n```";
const p1 = await call("POST", "/advisor/parse", { text: "I want a masters in data science in Germany under 3000 euro" });
const s = p1.body?.suggestion;
check("parse keeps valid fields and countries only", p1.status === 200 && s.fields.join() === "data-science" && s.countries.join() === "DE", JSON.stringify(p1.body));
check("parse cleans bad values", s.degreeLevel === "master" && s.maxTuitionEur === 3000 && s.maxAnnualTotalEur === null && s.funding === null && s.anywhere === null);
check("parse asks for json", log[log.length - 1].json === true);
check("parse saves nothing", (await q(`select count(*)::int c from preferences`))[0].c === 0);
reply = "not json at all";
check("unreadable reply is 502", (await call("POST", "/advisor/parse", { text: "masters in data science" })).status === 502);
check("short text rejected", (await call("POST", "/advisor/parse", { text: "hi" })).status === 400);

const o = await call("POST", "/advisor/ask", { opportunityId: oid, question: "Is this on?" }, port2);
check("no key means 503", o.status === 503);

let seen: any = {};
const real = globalThis.fetch;
globalThis.fetch = (async (url: any, init: any) => { seen = { url: String(url), init }; return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "hidden", thought: true }, { text: "Hello " }, { text: "there" }] } }] }), { status: 200 }); }) as any;
const g = new Gemini("k123", "gemini-test");
const out = await g.gen("sys", "hi", true);
const sent = JSON.parse(seen.init.body);
globalThis.fetch = real;
check("gemini url has the model", seen.url.includes("/models/gemini-test:generateContent"));
check("gemini key goes in a header", seen.init.headers["x-goog-api-key"] === "k123" && !seen.url.includes("k123"));
check("gemini body has no sampling settings", !("temperature" in sent.generationConfig) && !("topP" in sent.generationConfig) && !("topK" in sent.generationConfig));
check("gemini json mode set", sent.generationConfig.responseMimeType === "application/json");
check("gemini thought parts dropped", out === "Hello there");
globalThis.fetch = (async () => new Response("nope", { status: 500 })) as any;
check("gemini http error becomes AiError", await g.gen("s", "t").then(() => false, (e: any) => e instanceof AiError && e.code === "PROVIDER_ERROR"));
globalThis.fetch = real;

// Groq
globalThis.fetch = (async (url: any, init: any) => { seen = { url: String(url), init }; return new Response(JSON.stringify({ choices: [{ message: { content: " {\"ok\":true} " } }] }), { status: 200 }); }) as any;
const gq = new Groq("gk-1", "openai/gpt-oss-20b");
const gout = await gq.gen("sys", "hi", true, 500);
const gsent = JSON.parse(seen.init.body);
check("groq posts to the chat completions endpoint", seen.url === "https://api.groq.com/openai/v1/chat/completions");
check("groq key goes in a bearer header, not the url", seen.init.headers.authorization === "Bearer gk-1" && !seen.url.includes("gk-1"));
check("groq sends the system and user messages", gsent.messages[0].role === "system" && gsent.messages[0].content === "sys" && gsent.messages[1].content === "hi" && gsent.model === "openai/gpt-oss-20b");
check("groq json mode and token limit set", gsent.response_format.type === "json_object" && gsent.max_completion_tokens === 500);
check("groq keeps gpt-oss thinking short", gsent.reasoning_effort === "low");
check("groq reply is trimmed", gout === '{"ok":true}');
await new Groq("k", "other/model").gen("s", "t");
check("reasoning effort is only sent to gpt-oss models", !("reasoning_effort" in JSON.parse(seen.init.body)) && !("response_format" in JSON.parse(seen.init.body)));
globalThis.fetch = (async () => new Response("slow down", { status: 429 })) as any;
check("groq http error becomes AiError", await gq.gen("s", "t").then(() => false, (e: any) => e instanceof AiError && e.code === "PROVIDER_ERROR" && /429/.test(e.message)));
globalThis.fetch = (async () => new Response(JSON.stringify({ choices: [{ message: { content: "" } }] }), { status: 200 })) as any;
check("groq empty reply becomes AiError", await gq.gen("s", "t").then(() => false, (e: any) => e instanceof AiError));
globalThis.fetch = real;
const keep = { g: process.env.GROQ_API_KEY, m: process.env.GEMINI_API_KEY };
delete process.env.GROQ_API_KEY; delete process.env.GEMINI_API_KEY;
check("no keys means no provider", aiProvider() === null);
process.env.GEMINI_API_KEY = "x"; check("a Gemini key alone still works", aiProvider() === "gemini");
process.env.GROQ_API_KEY = "y"; check("Groq wins when both are set", aiProvider() === "groq");
if (keep.g === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = keep.g;
if (keep.m === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = keep.m;


srv.close(); off.close();
console.log(`${total - bad}/${total} passed`);
process.exit(bad ? 1 : 0);
