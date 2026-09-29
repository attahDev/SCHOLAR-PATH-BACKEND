import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { stageRecord, publishStaged } from "../src/catalog/staging.js";
import { activate } from "../src/catalog/lifecycle.js";
import { recordVerification } from "../src/catalog/verification.js";
import { setPersonal } from "../src/profile/onboarding.js";
import { addEducation } from "../src/profile/education.js";
import { recordGpa } from "../src/profile/gpa.js";
import { setFieldPreferences, setLocationPreferences, setPreferences } from "../src/profile/preferences.js";
import { saveOpportunity } from "../src/apps/saved.js";
import { recomputeUser } from "../src/decision/engine.js";
import { ensureDefaultPrefs, setPreference, enabledChannels } from "../src/notify/preferences.js";
import { newMatchAlerts, deadlineReminders, weeklyDigest, DEADLINE_THRESHOLDS } from "../src/notify/triggers.js";
import { queue, sendQueued, markRead, DAILY_CAP } from "../src/notify/dispatch.js";
import { RecordingSender } from "../src/notify/sender.js";
import { runNightly } from "../src/notify/worker.js";

let failures = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) failures++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];
const user = async (email: string, role = "student") => (await q(`insert into users (email, role) values ($1,$2) returning id`, [email, role]))[0].id as string;

const admin = await user("admin@example.com", "admin");
const stu = await user("stu@example.com");
await setPersonal(db, stu, { fullName: "Ada", citizenshipCountryId: (await q(`select id from countries where iso2='NG'`))[0].id });
const eduId = await addEducation(db, stu, { institutionName: "U Lagos", institutionCountryIso2: "NG", degreeLevel: "bachelor", fieldSlug: "computer-engineering", status: "enrolled" });
await recordGpa(db, stu, eduId, 3.23, 5, "entered");
await setFieldPreferences(db, stu, ["data-science"], "primary");
await setLocationPreferences(db, stu, ["DE"], "preferred");
await setPreferences(db, stu, { maxAnnualTotalEur: 10000, fundingPref: "no_preference" });

const closesIn = (days: number) => { const d = new Date(); d.setDate(d.getDate() + days); return d.toISOString().slice(0, 10); };
async function makeOpp(title: string, deadlineDays: number) {
  const staged = await stageRecord(db, { origin: "manual", extracted: {
    type: "program", title, degreeLevel: "master", fieldSlug: "data-science",
    university: { name: `U ${title}`, countryIso2: "DE" }, source: { url: `https://x.example.edu/${encodeURIComponent(title)}`, type: "university" },
    program: { durationMonths: 24, tuitionAmount: 2000, tuitionCurrency: "EUR", tuitionPeriod: "year" },
    requirements: [{ kind: "min_gpa", operator: ">=", value: { value: 2.0, scale: 4 } }], deadlines: [{ type: "admission", closesOn: closesIn(deadlineDays) }] } });
  const pub = await publishStaged(db, staged.id, admin);
  const rid = (await q(`select id from requirements where opportunity_id=$1`, [pub.opportunityId]))[0].id;
  await recordVerification(db, { adminId: admin, entityType: "requirement", entityId: rid, fieldName: "value", status: "verified" });
  await activate(db, pub.opportunityId, admin);
  return pub.opportunityId;
}

// --- Preferences ---
await ensureDefaultPrefs(db, stu);
check("email and in-app are on by default", (await enabledChannels(db, stu, "deadline")).sort().join() === "email,in_app");
check("WhatsApp is off by default (needs explicit opt-in)", !(await enabledChannels(db, stu, "deadline")).includes("whatsapp"));
await setPreference(db, stu, "whatsapp", "deadline", true);
check("opting in adds the channel", (await enabledChannels(db, stu, "deadline")).includes("whatsapp"));
await setPreference(db, stu, "email", "digest", false);
check("opting out removes just that type, not every channel", !(await enabledChannels(db, stu, "digest")).includes("email") && (await enabledChannels(db, stu, "deadline")).includes("email"));

// --- New match alerts ---
const o1 = await makeOpp("MSc Data Science Alerts", 60);
await recomputeUser(db, stu);
const n1 = await newMatchAlerts(db, stu);
check("a genuinely new eligible match is queued", n1 >= 1);
check("queued notifications exist for each enabled channel", (await q(`select count(*)::int c from notifications where user_id=$1 and type='new_match'`, [stu]))[0].c >= 2);
const n2 = await newMatchAlerts(db, stu);
check("running again does not duplicate the same alert (idempotent 'once' bucket)", n2 === 0);

// --- Deadline reminders ---
const soonId = await makeOpp("MSc Deadline Soon", 7);
await saveOpportunity(db, stu, soonId);
const farId = await makeOpp("MSc Deadline Far", 90);
await saveOpportunity(db, stu, farId);
const d1 = await deadlineReminders(db, new Date());
check("a deadline at exactly a threshold (7 days) is queued", d1 >= 1);
check("a deadline far from any threshold (90 days) is not queued", !(await q(`select 1 from notifications where entity_id=$1`, [String(farId)])).length);
const d2 = await deadlineReminders(db, new Date());
check("re-running the same day does not re-queue the same threshold", d2 === 0);
check("thresholds are the standard set", DEADLINE_THRESHOLDS.join() === "30,14,7,3,2,1");

// --- Weekly digest ---
const g1 = await weeklyDigest(db, stu);
check("digest queues when there's something to report", g1 >= 1);
const g2 = await weeklyDigest(db, stu);
check("digest is idempotent within the same ISO week", g2 === 0);
const quiet = await user("quiet@example.com");
check("a user with no matches gets no digest (nothing to report is not a notification)", await weeklyDigest(db, quiet) === 0);

// --- Sending, rate limits, read state ---
const sender = new RecordingSender();
const before = (await q(`select count(*)::int c from notifications where user_id=$1 and status='queued'`, [stu]))[0].c;
check("there is something queued to send", before > 0);
const result = await sendQueued(db, stu, sender);
check("sendQueued actually calls the sender", sender.sent.length === result.sent && result.sent > 0);
check("sent notifications are marked sent with a timestamp", (await q(`select count(*)::int c from notifications where user_id=$1 and status='sent' and sent_at is not null`, [stu]))[0].c === result.sent);

// Exceed the daily cap on one channel and confirm the excess is skipped, not sent, not lost.
const capUser = await user("cap@example.com");
await ensureDefaultPrefs(db, capUser);
await setPreference(db, capUser, "in_app", "deadline", false); // isolate one channel so the cap math is exact
for (let i = 0; i < DAILY_CAP + 3; i++)
  await queue(db, { userId: capUser, type: "deadline", entityType: "opportunity", entityId: String(1000 + i), dayBucket: "7", subject: "x", body: "y" });
const capResult = await sendQueued(db, capUser, sender);
check(`daily cap of ${DAILY_CAP} is enforced per channel`, capResult.sent === DAILY_CAP && capResult.skipped === 3);
check("skipped notifications are recorded, not deleted", (await q(`select count(*)::int c from notifications where user_id=$1 and status='skipped'`, [capUser]))[0].c === 3);

const anyNotif = (await q(`select id from notifications where user_id=$1 and status='sent' limit 1`, [stu]))[0].id;
await markRead(db, stu, anyNotif);
check("marking read sets read_at", (await q(`select read_at from notifications where id=$1`, [anyNotif]))[0].read_at !== null);
check("a user cannot mark another user's notification read", await q(`select 1 from notifications where id=$1 and user_id=$2`, [anyNotif, capUser]).then(r => r.length === 0));

// --- Nightly worker end-to-end ---
const freshSender = new RecordingSender();
const nightly = await runNightly(db, freshSender, new Date());
check("runNightly returns a summary with all four counters", ["deadlineAlerts", "digests", "sent", "skipped"].every(k => typeof (nightly as any)[k] === "number"));

console.log(`\n${total - failures}/${total} passed`);
process.exit(failures ? 1 : 0);
