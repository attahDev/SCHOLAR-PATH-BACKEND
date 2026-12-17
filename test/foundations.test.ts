import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { can, consume, usage, planForSubscription, periodStart } from "../src/entitlements.js";
import { enqueue, claim, fail, complete } from "../src/jobs.js";
import { recordWebhookEvent } from "../src/webhooks.js";

let failures = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) failures++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };

const db = new PGlite();
const dir = fileURLToPath(new URL("../db/migrations", import.meta.url));
const applied = await migrate(db as any, dir);
check("migrations apply cleanly", applied.length === 25, JSON.stringify(applied));
check("migrations are idempotent", (await migrate(db as any, dir)).length === 0);

const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];

check("all 27 EU member states are launch destinations", (await q(`select count(*)::int n from countries where launch_destination and eu_member`))[0].n === 27);
check("every continent has destinations", (await q(`select count(distinct region_id)::int n from countries where launch_destination`))[0].n >= 7);
check("European and original destinations are still on", (await q(`select count(*)::int n from countries where iso2 in ('DE','NL','SE','FI','RO','GB','NO','CH','IS','US','CA','AU') and launch_destination`))[0].n === 12);
check("US and Canada are North America, Australia is Oceania", (await q(`select count(*)::int n from countries c join regions r on r.id=c.region_id where (c.iso2 in ('US','CA') and r.code='north-america') or (c.iso2='AU' and r.code='oceania')`))[0].n === 3);
check("Nigeria and non-EU countries are not EU members", (await q(`select count(*)::int n from countries where eu_member and iso2 in ('NG','GB','NO','CH')`))[0].n === 0);
check("all 54 African countries are present", (await q(`select count(*)::int n from countries c join regions r on r.id=c.region_id where r.code='africa'`))[0].n === 54);
check("country codes are unique and complete", (await q(`select count(distinct iso2)::int n from countries`))[0].n === 207);
check("Nigeria is the launch origin", (await q(`select name from countries where launch_origin`))[0]?.name === "Nigeria");
check("no immigration URLs or living costs invented", (await q(`select count(*)::int n from countries where official_immigration_url is not null or avg_living_cost_eur is not null`))[0].n === 0);
const rel = async (a: string, b: string) => (await q(
  `select fr.weight::float w from field_relations fr join fields x on x.id=fr.field_a join fields y on y.id=fr.field_b
   where (x.slug=$1 and y.slug=$2) or (x.slug=$2 and y.slug=$1)`, [a, b]))[0]?.w;
check("AI relates strongly to CS", (await rel("artificial-intelligence", "computer-science")) >= 0.85);
check("computer engineering relates to AI", (await rel("computer-engineering", "artificial-intelligence")) >= 0.7);
check("CS and agriculture are unrelated", (await rel("computer-science", "agriculture")) === undefined);
check("relations are stored once per pair", (await q(`select count(*)::int n from field_relations a join field_relations b on a.field_a=b.field_b and a.field_b=b.field_a`))[0].n === 0);
check("Germany scale is lower-is-better", (await q(`select higher_is_better h from grading_systems where code='de-1-5'`))[0].h === false);
check("Nigeria 4-point bands left unknown, not invented", (await q(`select classification_bands b from grading_systems where code='ng-4'`))[0].b === null);
check("no conversion rule claims to be official", (await q(`select count(*)::int n from conversion_rules where method='official'`))[0].n === 0);
check("active config: exactly one per key", (await q(`select count(*)::int n from matching_config where active`))[0].n === 2);
const w = (await q(`select value from matching_config where key='weights' and active`))[0].value;
check("default weights sum to 100", Object.values(w as Record<string, number>).reduce((s, x) => s + x, 0) === 100);

const mkUser = async (email: string) => (await q(`insert into users (email) values ($1) returning id`, [email]))[0].id as string;
const planId = async (code: string) => (await q(`select id from plans where code=$1`, [code]))[0].id as number;
const sub = async (uid: string, plan: string, status: string, end: string | null, extra = "") =>
  q(`insert into subscriptions (user_id, plan_id, status, current_period_end) values ($1,$2,$3,$4)`, [uid, await planId(plan), status, end]);

const free = await mkUser("free@example.com");
check("duplicate email (case-insensitive) rejected", await db.query(`insert into users (email) values ('FREE@example.com')`).then(() => false, () => true));
check("free user can use GPA calculator", await can(db as any, free, "FEATURE_GPA_CALCULATOR"));
check("free user cannot use advanced matching", !(await can(db as any, free, "FEATURE_ADVANCED_MATCHING")));
check("free user cannot use WhatsApp alerts", !(await can(db as any, free, "FEATURE_WHATSAPP_ALERTS")));

const future = new Date(Date.now() + 10 * 864e5).toISOString(), past = new Date(Date.now() - 30 * 864e5).toISOString();
const prem = await mkUser("prem@example.com"); await sub(prem, "premium_monthly", "active", future);
check("active premium gets advanced matching", await can(db as any, prem, "FEATURE_ADVANCED_MATCHING"));
check("premium excludes the future AI assistant", !(await can(db as any, prem, "FEATURE_AI_APPLICATION_ASSISTANT")));
const exp = await mkUser("exp@example.com"); await sub(exp, "premium_monthly", "expired", past);
check("expired subscription falls back to Free", !(await can(db as any, exp, "FEATURE_ADVANCED_MATCHING")));
const canc = await mkUser("canc@example.com"); await sub(canc, "premium_monthly", "cancelled", future);
check("cancelled keeps access until period end", await can(db as any, canc, "FEATURE_ADVANCED_MATCHING"));

const now = new Date("2026-09-30T12:00:00Z");
const pd = { plan_code: "premium_monthly", status: "past_due" as const, current_period_end: new Date("2026-09-28T00:00:00Z"), cancel_at_period_end: false };
check("past due keeps access inside grace window", planForSubscription(pd, now) === "premium_monthly");
check("past due drops to Free after grace", planForSubscription(pd, new Date("2026-10-10T00:00:00Z")) === "free");
check("paused is Free", planForSubscription({ ...pd, status: "paused" }, now) === "free");

check("week starts on Monday (UTC)", periodStart("week", new Date("2026-09-30T12:00:00Z")) === "2026-09-28");
let allowed = 0; for (let i = 0; i < 7; i++) if (await consume(db as any, free, "recommendations", 1, now)) allowed++;
check("free user gets exactly 5 recommendations a week", allowed === 5, `allowed ${allowed}`);
const u = await usage(db as any, free, "recommendations", now);
check("usage reports 0 remaining", u.remaining === 0 && u.used === 5 && u.limit === 5);
check("limit resets next week", await consume(db as any, free, "recommendations", 1, new Date("2026-10-06T09:00:00Z")));
check("premium is unlimited", (await usage(db as any, prem, "recommendations")).limit === null && await consume(db as any, prem, "recommendations", 100));
const big = await mkUser("big@example.com");
check("oversized single spend refused", !(await consume(db as any, big, "recommendations", 6, now)));

await q(`update app_flags set value='true' where key='beta_premium_free'`);
check("beta flag grants Premium to Free users", await can(db as any, free, "FEATURE_ADVANCED_MATCHING"));
await q(`update app_flags set value='false' where key='beta_premium_free'`);
check("beta flag off restores Free", !(await can(db as any, free, "FEATURE_ADVANCED_MATCHING")));

check("first webhook event is new", await recordWebhookEvent(db as any, "stripe", "evt_1", "invoice.paid", { a: 1 }));
check("replayed webhook event is ignored", !(await recordWebhookEvent(db as any, "stripe", "evt_1", "invoice.paid", { a: 1 })));

const id = await enqueue(db as any, "decision", "recompute_user", { userId: free });
const c1 = await claim(db as any, "decision");
check("job is claimed once", c1?.id === id && (await claim(db as any, "decision")) === null);
await fail(db as any, id, "boom");
check("failed job is rescheduled with backoff, not lost", (await q(`select status, run_at > now() as later from jobs where id=$1`, [id]))[0].status === "queued" && (await q(`select run_at > now() as later from jobs where id=$1`, [id]))[0].later);
await q(`update jobs set run_at = now() where id = $1`, [id]);
const c2 = await claim(db as any, "decision"); await complete(db as any, c2.id);
check("job completes on retry", (await q(`select status from jobs where id=$1`, [id]))[0].status === "done");

console.log(`\n${total - failures}/${total} passed`);
process.exit(failures ? 1 : 0);
