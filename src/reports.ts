import type { Db } from "./db.js";
import { assertAdmin, audit, CatalogError } from "./catalog/common.js";

export const REPORT_KINDS = ["incorrect_info", "expired", "broken_link", "incorrect_deadline", "incorrect_eligibility", "duplicate", "suspicious"] as const;
export const REPORT_STATUSES = ["open", "reviewing", "resolved", "dismissed"] as const;

export async function submitReport(db: Db, userId: string, opportunityId: number, kind: string, message?: string): Promise<number> {
  if (!REPORT_KINDS.includes(kind as any)) throw new CatalogError("INVALID", `Unknown report kind ${kind}`);
  if (!(await db.query(`select 1 from opportunities where id=$1`, [opportunityId])).rows.length) throw new CatalogError("NOT_FOUND", "Opportunity not found");
  const recent = (await db.query(`select count(*)::int c from error_reports where user_id=$1 and created_at > now() - interval '1 day'`, [userId])).rows[0].c;
  if (recent >= 20) throw new CatalogError("RATE_LIMITED", "Too many reports today");
  return (await db.query(`insert into error_reports (user_id, opportunity_id, kind, message) values ($1,$2,$3,$4) returning id`,
    [userId, opportunityId, kind, (message ?? "").slice(0, 2000) || null])).rows[0].id;
}

export async function listReports(db: Db, adminId: string, status?: string) {
  await assertAdmin(db, adminId);
  return (await db.query(
    `select r.*, o.title from error_reports r join opportunities o on o.id=r.opportunity_id
      where ($1::text is null or r.status=$1) order by r.created_at desc limit 200`, [status ?? null])).rows;
}

export async function resolveReport(db: Db, adminId: string, reportId: number, status: string, note?: string): Promise<void> {
  await assertAdmin(db, adminId);
  if (!REPORT_STATUSES.includes(status as any)) throw new CatalogError("INVALID", `Unknown status ${status}`);
  const r = await db.query(`update error_reports set status=$2, admin_note=coalesce($3, admin_note), resolved_by=$4, resolved_at=case when $2 in ('resolved','dismissed') then now() else null end where id=$1 returning id`,
    [reportId, status, note ?? null, adminId]);
  if (!r.rows.length) throw new CatalogError("NOT_FOUND", "Report not found");
  await audit(db, adminId, "error_report", reportId, { status, note });
}
