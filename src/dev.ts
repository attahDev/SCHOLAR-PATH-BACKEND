import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "./migrate.js";
import { createApiServer } from "./api/server.js";
import { makeLlm } from "./ai/gemini.js";
import { register } from "./auth/service.js";
import { stageRecord, publishStaged } from "./catalog/staging.js";
import { activate } from "./catalog/lifecycle.js";
import type { Sender } from "./notify/sender.js";
import { pollLoop } from "./runner.js";

const db = new PGlite(process.env.DEV_DB ?? ".devdata") as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));

const mail: Sender = { async send(to, _ch, subject, body) { console.log(`\n--- email to ${to}: ${subject}\n${body}\n---`); } };

const ADMIN = "admin@dev.local", PASS = "dev-admin-pass-1";
if (!(await db.query(`select 1 from users limit 1`)).rows.length) {
  const id = (await register(db, ADMIN, PASS)).userId;
  await db.query(`update users set role='admin' where id=$1`, [id]);
  const rec = (type: string, title: string, level: string, field: string, name: string, iso: string, n: number, extra: object, gpa: number, closes: string) => ({
    origin: "manual", extracted: {
      type, title: `[Sample] ${title}`, degreeLevel: level, fieldSlug: field,
      university: { name, countryIso2: iso }, source: { url: `https://sample${n}.example.edu/x`, type: "university" }, ...extra,
      requirements: [{ kind: "min_gpa", operator: ">=", value: { value: gpa, scale: 4 } }],
      deadlines: [{ type: type === "program" ? "admission" : "scholarship", closesOn: closes }] },
  });
  const prog = (amount: number) => ({ program: { durationMonths: 24, tuitionAmount: amount, tuitionCurrency: "EUR", tuitionPeriod: "year" } });
  const samples = [
    rec("program", "MSc Data Science", "master", "data-science", "Sample University Berlin", "DE", 1, prog(1500), 2.5, "2027-06-01"),
    rec("program", "MSc Computer Science", "master", "computer-science", "Sample University Munich", "DE", 2, prog(0), 3.0, "2027-05-15"),
    rec("program", "MSc Artificial Intelligence", "master", "artificial-intelligence", "Sample University Amsterdam", "NL", 3, prog(14000), 3.3, "2027-04-01"),
    rec("program", "BSc Software Engineering", "bachelor", "software-engineering", "Sample College Toronto", "CA", 4, prog(22000), 3.0, "2027-03-01"),
    rec("scholarship", "Sample Full Master's Scholarship", "master", "software-engineering", "Sample Foundation", "DE", 5,
      { scholarship: { fundingType: "full", amount: 11000, currency: "EUR", amountPeriod: "year", covers: { tuition: true, living: true } } }, 3.2, "2027-03-01"),
  ];
  for (const s of samples) {
    const st = await stageRecord(db, s as any);
    const p = await publishStaged(db, st.id, id);
    await activate(db, p.opportunityId, id);
  }
  console.log(`Seeded ${samples.length} sample opportunities. Admin login: ${ADMIN} / ${PASS}`);
}

pollLoop(db, 500);

const port = Number(process.env.PORT ?? 3000);
process.env.APP_URL ??= "http://localhost:5173";
if (process.env.BETA_PREMIUM_FREE) {
  await db.query(`insert into app_flags (key, value) values ('beta_premium_free', $1::jsonb) on conflict (key) do update set value = excluded.value`, [process.env.BETA_PREMIUM_FREE === "true" ? "true" : "false"]);
}
createApiServer(db, { mail, llm: makeLlm(), inviteOnly: process.env.INVITE_ONLY === "true" }).listen(port, () => console.log(`Dev API on http://localhost:${port} (data in ${process.env.DEV_DB ?? ".devdata"})`));
