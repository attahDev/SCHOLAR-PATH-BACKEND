import type { Db } from "../db.js";

export interface ReadinessItem { label: string; status: "met" | "in_progress" | "missing" | "not_applicable"; weight: number }
export interface Readiness { percent: number; items: ReadinessItem[]; nextActions: string[] }

const STATUS_VALUE: Record<string, number> = { met: 1, in_progress: 0.5, missing: 0, not_applicable: 1 };

function score(items: ReadinessItem[]): number {
  const applicable = items.filter(i => i.status !== "not_applicable");
  if (!applicable.length) return 0;
  const total = applicable.reduce((s, i) => s + i.weight, 0);
  const earned = applicable.reduce((s, i) => s + i.weight * STATUS_VALUE[i.status], 0);
  return Math.round((earned / total) * 100);
}

function nextActions(items: ReadinessItem[]): string[] {
  return items.filter(i => i.status !== "met" && i.status !== "not_applicable")
    .sort((a, b) => b.weight - a.weight).map(i => i.status === "in_progress" ? `Finish: ${i.label}` : `Add: ${i.label}`);
}

/** Readiness for a TRACKED application: reads the application's own checklist rows. */
export async function readinessForApplication(db: Db, applicationId: number): Promise<Readiness> {
  const rows = (await db.query(`select label, status, weight from application_requirements where application_id=$1`, [applicationId])).rows;
  const items: ReadinessItem[] = rows.map((r: any) => ({ label: r.label, status: r.status, weight: Number(r.weight) }));
  return { percent: score(items), items, nextActions: nextActions(items) };
}

/**
 * Projected readiness for an opportunity the student hasn't started tracking yet
 * (decision-logic-v2 §3.7: "Before the user tracks an opportunity, readiness is projected from the profile").
 */
export async function projectedReadiness(db: Db, userId: string, opportunityId: number): Promise<Readiness> {
  const reqs = (await db.query(`select id, kind, value from requirements where opportunity_id=$1`, [opportunityId])).rows;
  const items: ReadinessItem[] = [];
  for (const r of reqs) {
    if (r.kind === "required_document") {
      const doc = (await db.query(`select status from documents where user_id=$1 and type=$2`, [userId, r.value?.doc])).rows[0];
      items.push({ label: `Document: ${String(r.value?.doc ?? "unspecified").replace(/_/g, " ")}`, status: doc?.status === "uploaded" ? "met" : "missing",
        weight: ["cv", "transcript", "degree_certificate", "passport"].includes(r.value?.doc) ? 3 : 2 });
    }
    if (r.kind === "ielts_min" || r.kind === "toefl_min") {
      const type = r.kind === "ielts_min" ? "ielts" : "toefl";
      const t = (await db.query(`select overall from language_tests where user_id=$1 and type=$2 and (expires_at is null or expires_at>=current_date) order by test_date desc limit 1`, [userId, type])).rows[0];
      const met = t && t.overall != null && t.overall >= (r.value?.overall ?? 0);
      items.push({ label: `${type.toUpperCase()} ${r.value?.overall}+`, status: met ? "met" : t ? "in_progress" : "missing", weight: 3 });
    }
  }
  for (const type of ["cv", "transcript", "degree_certificate"] as const) {
    if (items.some(i => i.label.includes(type.replace(/_/g, " ")))) continue;
    const doc = (await db.query(`select status from documents where user_id=$1 and type=$2`, [userId, type])).rows[0];
    items.push({ label: `Document: ${type.replace(/_/g, " ")}`, status: doc?.status === "uploaded" ? "met" : "missing", weight: 3 });
  }
  return { percent: score(items), items, nextActions: nextActions(items) };
}
