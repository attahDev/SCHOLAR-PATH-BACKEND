import { route, ok, asInt, body, rawBody, type Route } from "./routing.js";
import { AppsError } from "../apps/common.js";
import type { Db } from "../db.js";
import { computeDecision } from "../decision/engine.js";
import { profileCompleteness } from "../profile/completeness.js";
import { setPersonal, setStatus, advanceStep, isOnboardingComplete } from "../profile/onboarding.js";
import { addEducation, listEducation, updateEducation } from "../profile/education.js";
import { saveCourses, recordGpa, gpaHistory, convertGpa, calculateGpa } from "../profile/gpa.js";
import { addLanguageTest, setEnglishMedium, currentTests } from "../profile/language.js";
import { setPreferences, setFieldPreferences, setLocationPreferences } from "../profile/preferences.js";
import { documentStatus } from "../profile/documents.js";
import { ensureDefaultPrefs } from "../notify/preferences.js";
import { currentPlanCode, can } from "../entitlements.js";
import { listPlans, createCheckout, cancelSubscription, subscriptionView, processWebhook } from "../billing/paystack.js";
import { submitReport, listReports, resolveReport } from "../reports.js";
import { assertAdmin } from "../catalog/common.js";
import { stageRecord, publishStaged, rejectStaged } from "../catalog/staging.js";
import { activate, archive } from "../catalog/lifecycle.js";
import { verifyField } from "../catalog/review.js";
import { track, metrics } from "../events.js";

async function ownsEducation(db: Db, u: string, id: number) {
  if (!(await db.query(`select 1 from education_records where id=$1 and user_id=$2`, [id, u])).rows.length) throw new AppsError("NOT_FOUND", "Education record not found");
}
async function ownsGpaRecord(db: Db, u: string, id: number) {
  if (!(await db.query(`select 1 from gpa_records g join education_records e on e.id=g.education_id where g.id=$1 and e.user_id=$2`, [id, u])).rows.length)
    throw new AppsError("NOT_FOUND", "GPA record not found");
}

export const extraPublicRoutes: Route[] = [
  route("GET", "/reference", async (db) => ok(200, {
    countries: (await db.query(`select id, iso2, name, launch_origin, launch_destination from countries order by name`)).rows,
    fields: (await db.query(`select id, slug, name, parent_id, level from fields order by level, name`)).rows,
    gradingSystems: (await db.query(`select id, code, name, scale_type, scale_min, scale_max from grading_systems order by name`)).rows,
  })),
  route("GET", "/plans", async (db) => ok(200, { plans: await listPlans(db) })),
  route("POST", "/webhooks/paystack", async (db, _u, req) => {
    const raw = await rawBody(req);
    return ok(200, await processWebhook(db, raw, req.headers["x-paystack-signature"] as string | undefined));
  }),
];

export const extraRoutes = (docs: boolean): Route[] => [
  route("GET", "/me", async (db, u) => {
    const user = (await db.query(`select id, email, role from users where id=$1`, [u])).rows[0];
    return ok(200, { ...user, plan: await currentPlanCode(db, u), onboardingComplete: await isOnboardingComplete(db, u), completeness: await profileCompleteness(db, u, { documents: docs }) });
  }),
  route("GET", "/profile", async (db, u) => {
    const [profile, prefs, fields, locations] = await Promise.all([
      db.query(`select * from user_profiles where user_id=$1`, [u]),
      db.query(`select * from preferences where user_id=$1`, [u]),
      db.query(`select f.slug, f.name, pf.role from pref_fields pf join fields f on f.id=pf.field_id where pf.user_id=$1`, [u]),
      db.query(`select c.iso2, c.name, pl.role from pref_locations pl join countries c on c.id=pl.country_id where pl.user_id=$1`, [u]),
    ]);
    return ok(200, { profile: profile.rows[0] ?? null, preferences: prefs.rows[0] ?? null, fields: fields.rows, locations: locations.rows,
      education: await listEducation(db, u), languageTests: await currentTests(db, u), documents: await documentStatus(db, u) });
  }),
  route("PUT", "/profile/personal", async (db, u, req) => { await setPersonal(db, u, await body(req)); return ok(200, { updated: true }); }),
  route("PUT", "/profile/status", async (db, u, req) => { await setStatus(db, u, (await body(req)).status); return ok(200, { updated: true }); }),
  route("PUT", "/profile/step", async (db, u, req) => { const step = Number((await body(req)).step); await advanceStep(db, u, step); await track(db, u, "profile_step_completed", { step }); if (await isOnboardingComplete(db, u)) await track(db, u, "profile_complete", {}, true); return ok(200, { updated: true }); }),
  route("PUT", "/profile/preferences", async (db, u, req) => { await setPreferences(db, u, await body(req)); return ok(200, { updated: true }); }),
  route("PUT", "/profile/fields", async (db, u, req) => { const b = await body(req); await setFieldPreferences(db, u, b.slugs ?? [], b.role); return ok(200, { updated: true }); }),
  route("PUT", "/profile/locations", async (db, u, req) => { const b = await body(req); await setLocationPreferences(db, u, b.countries ?? [], b.role); return ok(200, { updated: true }); }),
  route("GET", "/profile/education", async (db, u) => ok(200, { education: await listEducation(db, u) })),
  route("POST", "/profile/education", async (db, u, req) => ok(201, { educationId: await addEducation(db, u, await body(req)) })),
  route("PUT", "/profile/education/:id", async (db, u, req, p) => {
    const id = asInt(p.id); await ownsEducation(db, u, id);
    await updateEducation(db, u, id, await body(req)); return ok(200, { updated: true });
  }),
  route("POST", "/profile/education/:id/courses", async (db, u, req, p) => {
    const id = asInt(p.id); await ownsEducation(db, u, id);
    return ok(201, await saveCourses(db, u, id, (await body(req)).courses ?? []));
  }),
  route("POST", "/profile/education/:id/gpa", async (db, u, req, p) => {
    const id = asInt(p.id); await ownsEducation(db, u, id);
    const b = await body(req);
    return ok(201, { gpaRecordId: await recordGpa(db, u, id, Number(b.value), Number(b.scale), b.source === "calculated" ? "calculated" : "entered", b.classification) });
  }),
  route("GET", "/profile/education/:id/gpa", async (db, u, _r, p) => { const id = asInt(p.id); await ownsEducation(db, u, id); return ok(200, { history: await gpaHistory(db, id) }); }),
  route("PUT", "/profile/education/:id/english-medium", async (db, u, req, p) => {
    const id = asInt(p.id); await ownsEducation(db, u, id); const b = await body(req);
    await setEnglishMedium(db, u, id, !!b.claimed, b.evidenceDocumentId); return ok(200, { updated: true });
  }),
  route("POST", "/gpa/calculate", async (_db, _u, req) => ok(200, calculateGpa((await body(req)).courses ?? []))),
  route("POST", "/gpa/:id/convert", async (db, u, req, p) => {
    if (!(await can(db, u, "FEATURE_GPA_CONVERSION"))) throw new AppsError("LIMIT_REACHED", "GPA conversion is not available on your plan");
    const id = asInt(p.id); await ownsGpaRecord(db, u, id);
    return ok(200, await convertGpa(db, id, Number((await body(req)).targetSystemId)));
  }),
  route("GET", "/profile/language", async (db, u) => ok(200, { tests: await currentTests(db, u) })),
  route("POST", "/profile/language", async (db, u, req) => ok(201, { testId: await addLanguageTest(db, u, await body(req)) })),
  route("GET", "/profile/documents", async (db, u) => ok(200, { documents: await documentStatus(db, u) })),

  route("GET", "/notification-prefs", async (db, u) => {
    await ensureDefaultPrefs(db, u);
    return ok(200, { prefs: (await db.query(`select channel, type, enabled from notification_prefs where user_id=$1`, [u])).rows });
  }),

  route("GET", "/opportunities", async (db, u, _r, _p, q) => {
    const limit = Math.min(Number(q.get("limit") ?? 20) || 20, 50), offset = Math.max(Number(q.get("offset") ?? 0) || 0, 0);
    const filters = [q.get("q"), q.get("country"), q.get("type"), q.get("level")];
    const where = `o.status='active'
          and ($1::text is null or o.title ilike '%'||$1||'%' or o.title_en ilike '%'||$1||'%' or f.name ilike '%'||$1||'%' or u.name ilike '%'||$1||'%')
          and ($2::text is null or c.iso2=$2) and ($3::text is null or o.type=$3) and ($4::text is null or o.degree_level=$4)`;
    const from = `opportunities o join countries c on c.id=o.country_id join fields f on f.id=o.field_id
         left join universities u on u.id=o.university_id left join program_details pd on pd.opportunity_id=o.id`;
    const rows = (await db.query(
      `select o.id, o.title, o.title_en, o.type, o.degree_level, o.sponsored, o.sponsor_label, o.verification_status, c.name as country, c.iso2, f.name as field,
              u.name as university, u.city, u.logo_url, pd.duration_months, pd.tuition_amount::float8 as tuition_amount, pd.tuition_currency, pd.tuition_period, pd.language_of_instruction,
              exists (select 1 from saved_opportunities s where s.user_id=$7 and s.opportunity_id=o.id) as saved
         from ${from} where ${where} order by o.title, o.id limit $5 offset $6`,
      [...filters, limit, offset, u])).rows;
    const total = (await db.query(`select count(*)::int as n from ${from} where ${where}`, filters)).rows[0].n;
    return ok(200, { results: rows, total, limit, offset });
  }),
  route("GET", "/opportunities/:id", async (db, u, _r, p) => {
    const id = asInt(p.id);
    const opp = (await db.query(
      `select o.*, c.name as country, f.name as field, s.url as source_url, s.source_type, s.tier as source_tier
         from opportunities o join countries c on c.id=o.country_id join fields f on f.id=o.field_id left join sources s on s.id=o.source_id
        where o.id=$1 and o.status in ('active','expired')`, [id])).rows[0];
    if (!opp) throw new AppsError("NOT_FOUND", "Opportunity not found");
    const deadlines = (await db.query(`select * from deadlines where opportunity_id=$1 order by closes_on nulls last`, [id])).rows;
    const university = opp.university_id ? (await db.query(`select u.name, u.city, u.website, u.admissions_url, u.logo_url, c.name as country from universities u join countries c on c.id=u.country_id where u.id=$1`, [opp.university_id])).rows[0] ?? null : null;
    const provider = opp.provider_id ? (await db.query(`select name, provider_type from providers where id=$1`, [opp.provider_id])).rows[0] ?? null : null;
    const program = (await db.query(`select duration_months, tuition_amount::float8 as tuition_amount, tuition_currency, tuition_period, language_of_instruction, delivery, study_mode, ects, application_fee::float8 as application_fee, application_fee_currency, outline from program_details where opportunity_id=$1`, [id])).rows[0] ?? null;
    const scholarship = (await db.query(`select funding_type, amount::float8 as amount, currency, amount_period, covers_tuition, covers_living, covers_accommodation, covers_travel, covers_insurance from scholarship_details where opportunity_id=$1`, [id])).rows[0] ?? null;
    const requirements = (await db.query(
      `select r.id, r.kind, r.operator, r.value, r.strictness, r.original_text, coalesce(v.status = 'verified', false) as verified
         from requirements r left join current_verification v on v.entity_type='requirement' and v.entity_id=r.id and v.field_name='value'
        where r.opportunity_id=$1 order by r.id`, [id])).rows;
    const flagged = (await db.query(
      `select entity_type, field_name from current_verification
        where status = 'needs_verification' and note ilike '%to be confirmed%'
          and ((entity_type = 'opportunity' and entity_id = $1) or (entity_type = 'deadline' and entity_id = any($2::bigint[])))`, [id, deadlines.map((d: any) => d.id)])).rows;
    const unconfirmed = { tuition: flagged.some((f: any) => f.field_name === "tuition"), funding: flagged.some((f: any) => f.field_name === "funding"), deadline: flagged.some((f: any) => f.field_name === "deadline" || f.entity_type === "deadline") };
    const decision = await computeDecision(db, u, id);
    await track(db, u, "first_decision_viewed", { id }, true);
    if (decision.eligibility === "Eligible" || decision.eligibility === "Potentially Eligible") await track(db, u, "first_useful_opportunity", { id }, true);
    const saved = (await db.query(`select 1 from saved_opportunities where user_id=$1 and opportunity_id=$2`, [u, id])).rows.length > 0;
    return ok(200, { saved, opportunity: opp, university, provider, program, scholarship, requirements, deadlines, unconfirmed, decision });
  }),
  route("POST", "/opportunities/:id/report", async (db, u, req, p) => { const b = await body(req); const reportId = await submitReport(db, u, asInt(p.id), b.kind, b.message); await track(db, u, "report_submitted", { id: asInt(p.id) }); return ok(201, { reportId }); }),

  route("GET", "/subscription", async (db, u) => ok(200, await subscriptionView(db, u))),
  route("POST", "/billing/checkout", async (db, u, req) => { const planCode = (await body(req)).planCode; const r = await createCheckout(db, u, planCode); await track(db, u, "upgrade_started", { planCode }); return ok(200, r); }),
  route("POST", "/billing/cancel", async (db, u) => { await cancelSubscription(db, u); return ok(200, { cancelled: true }); }),

  route("POST", "/admin/staging", async (db, u, req) => { await assertAdmin(db, u); const b = await body(req); return ok(201, await stageRecord(db, { origin: "manual", extracted: b.extracted ?? b })); }),
  route("GET", "/admin/staging", async (db, u) => { await assertAdmin(db, u); return ok(200, { staged: (await db.query(`select id, origin, source_url, extracted, validation_errors, status, created_at, extraction_confidence::float8 as confidence, raw_payload->'warnings' as warnings from ingestion_staging where status='pending' and not (origin = 'import' and external_ref is not null and jsonb_array_length(validation_errors) = 0) order by (origin = 'scraper'), created_at limit 100`)).rows, waitingImports: Number((await db.query(`select count(*)::int n from ingestion_staging where status='pending' and origin = 'import' and external_ref is not null and jsonb_array_length(validation_errors) = 0`)).rows[0].n) }); }),
  route("POST", "/admin/staging/:id/publish", async (db, u, _r, p) => ok(201, await publishStaged(db, asInt(p.id), u))),
  route("POST", "/admin/staging/:id/reject", async (db, u, req, p) => { await rejectStaged(db, asInt(p.id), u, (await body(req)).note ?? ""); return ok(200, { rejected: true }); }),
  route("POST", "/admin/opportunities/:id/activate", async (db, u, _r, p) => { await activate(db, asInt(p.id), u); return ok(200, { activated: true }); }),
  route("POST", "/admin/opportunities/:id/archive", async (db, u, req, p) => { await archive(db, asInt(p.id), u, (await body(req)).reason ?? ""); return ok(200, { archived: true }); }),
  route("POST", "/admin/verify", async (db, u, req) => ok(200, { status: await verifyField(db, u, await body(req)) })),
  route("GET", "/admin/metrics", async (db, u, _r, _p, q) => { await assertAdmin(db, u); return ok(200, await metrics(db, Math.min(Number(q.get("days") ?? 30) || 30, 365))); }),
  route("GET", "/admin/reports", async (db, u, _r, _p, q) => ok(200, { reports: await listReports(db, u, q.get("status") ?? undefined) })),
  route("PATCH", "/admin/reports/:id", async (db, u, req, p) => { const b = await body(req); await resolveReport(db, u, asInt(p.id), b.status, b.note); return ok(200, { updated: true }); }),
];
