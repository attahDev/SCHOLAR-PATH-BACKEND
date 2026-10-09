import type { Db } from "../db.js";
import { AppsError } from "./common.js";

export const STATUSES = ["saved", "interested", "preparing", "ready", "applied", "interview", "accepted", "rejected", "withdrawn"] as const;

/**
 * Building the checklist that will drive readiness for this application. Only requirement kinds
 * that represent something the student can actually prepare (a document, a language test) become
 * checklist items -- eligibility criteria like min_gpa or nationality are not "to-do" items.
 */
async function buildChecklist(db: Db, userId: string, opportunityId: number) {
  const items: Array<{ requirementId: number | null; kind: string; label: string; weight: number; status: string; linkedDocumentId: number | null }> = [];
  const reqs = (await db.query(`select id, kind, value from requirements where opportunity_id=$1`, [opportunityId])).rows;

  for (const r of reqs) {
    if (r.kind === "required_document") {
      const doc = (await db.query(`select id, status from documents where user_id=$1 and type=$2`, [userId, r.value?.doc])).rows[0];
      items.push({ requirementId: r.id, kind: "document", label: `Document: ${String(r.value?.doc ?? "unspecified").replace(/_/g, " ")}`,
        weight: ["cv", "transcript", "degree_certificate", "passport"].includes(r.value?.doc) ? 3 : ["recommendation_letter"].includes(r.value?.doc) ? 2 : ["sop", "motivation_letter"].includes(r.value?.doc) ? 2 : 1,
        status: doc?.status === "uploaded" ? "met" : doc?.status === "expired" ? "missing" : "missing", linkedDocumentId: doc?.id ?? null });
    }
    if (r.kind === "ielts_min" || r.kind === "toefl_min") {
      const type = r.kind === "ielts_min" ? "ielts" : "toefl";
      const t = (await db.query(`select overall from language_tests where user_id=$1 and type=$2 and (expires_at is null or expires_at>=current_date) order by test_date desc limit 1`, [userId, type])).rows[0];
      const met = t && t.overall != null && t.overall >= (r.value?.overall ?? 0);
      items.push({ requirementId: r.id, kind: "language_test", label: `${type.toUpperCase()} ${r.value?.overall}+`, weight: 3, status: met ? "met" : t ? "in_progress" : "missing", linkedDocumentId: null });
    }
  }
  // Core documents every application needs, even if the catalog record didn't spell them out.
  for (const type of ["cv", "transcript", "degree_certificate"] as const) {
    if (items.some(i => i.label.includes(type.replace(/_/g, " ")))) continue;
    const doc = (await db.query(`select id, status from documents where user_id=$1 and type=$2`, [userId, type])).rows[0];
    items.push({ requirementId: null, kind: "document", label: `Document: ${type.replace(/_/g, " ")}`, weight: 3, status: doc?.status === "uploaded" ? "met" : "missing", linkedDocumentId: doc?.id ?? null });
  }
  return items;
}

/** Creates (or returns the existing) tracked application, seeding its checklist from the opportunity + current profile. */
export async function startApplication(db: Db, userId: string, opportunityId: number): Promise<number> {
  const existing = await db.query(`select id from applications where user_id=$1 and opportunity_id=$2`, [userId, opportunityId]);
  if (existing.rows[0]) return existing.rows[0].id;
  const appId = (await db.query(`insert into applications (user_id, opportunity_id) values ($1,$2) returning id`, [userId, opportunityId])).rows[0].id;
  for (const it of await buildChecklist(db, userId, opportunityId))
    await db.query(`insert into application_requirements (application_id, requirement_id, kind, label, weight, status, linked_document_id) values ($1,$2,$3,$4,$5,$6,$7)`,
      [appId, it.requirementId, it.kind, it.label, it.weight, it.status, it.linkedDocumentId]);
  return appId;
}

export async function setApplicationStatus(db: Db, userId: string, applicationId: number, status: string, notes?: string): Promise<void> {
  if (!STATUSES.includes(status as any)) throw new AppsError("INVALID", `Unknown status ${status}`);
  const r = await db.query(`update applications set status=$3, notes=coalesce($4,notes), updated_at=now() where id=$1 and user_id=$2 returning id`, [applicationId, userId, status, notes ?? null]);
  if (!r.rows.length) throw new AppsError("NOT_FOUND", "Application not found for this user");
}

/** Re-checks each checklist item against the student's current documents/tests. Call after an upload or a new test score. */
export async function refreshChecklist(db: Db, applicationId: number): Promise<void> {
  const app = (await db.query(`select user_id, opportunity_id from applications where id=$1`, [applicationId])).rows[0];
  if (!app) throw new AppsError("NOT_FOUND", "Application not found");
  const fresh = await buildChecklist(db, app.user_id, app.opportunity_id);
  for (const it of fresh)
    await db.query(
      `update application_requirements set status=$4, linked_document_id=$5, updated_at=now()
        where application_id=$1 and kind=$2 and label=$3`, [applicationId, it.kind, it.label, it.status, it.linkedDocumentId]);
}

export async function listApplications(db: Db, userId: string) {
  return (await db.query(
    `select a.*, o.title, o.type, d.closes_on
       from applications a join opportunities o on o.id = a.opportunity_id
       left join lateral (select closes_on from deadlines where opportunity_id = o.id and (rolling or closes_on is null or closes_on >= current_date) order by closes_on nulls last limit 1) d on true
      where a.user_id = $1 order by d.closes_on nulls last`, [userId])).rows;
}

/** Throws NOT_FOUND unless the application belongs to this user (404, not 403, so ids can't be probed). */
export async function canViewApplication(db: Db, userId: string, applicationId: number): Promise<void> {
  if (!(await db.query(`select 1 from applications where id=$1 and user_id=$2`, [applicationId, userId])).rows.length)
    throw new AppsError("NOT_FOUND", "Application not found for this user");
}
