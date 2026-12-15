import type { Db } from "../db.js";

const WEIGHTS: Record<string, number> = {
  personal: 10, status: 5, education: 15, gpa: 10, target_fields: 10, target_degree: 5,
  destinations: 10, budget: 10, funding: 5, language: 10, documents_core: 10,
};

export interface CompletenessResult { percent: number; missing: Array<{ key: string; label: string; gain: number }> }

export async function profileCompleteness(db: Db, userId: string, opts: { documents?: boolean } = {}): Promise<CompletenessResult> {
  const docs = opts.documents !== false;
  const p = (await db.query(`select * from user_profiles where user_id=$1`, [userId])).rows[0];
  const edu = (await db.query(`select id from education_records where user_id=$1`, [userId])).rows;
  const hasGpa = edu.length && (await db.query(`select 1 from gpa_records where education_id=any($1) and superseded_by is null limit 1`, [edu.map((e: any) => e.id)])).rows.length;
  const prefs = (await db.query(`select * from preferences where user_id=$1`, [userId])).rows[0];
  const fields = (await db.query(`select 1 from pref_fields where user_id=$1 and role='primary' limit 1`, [userId])).rows.length;
  const locs = (await db.query(`select 1 from pref_locations where user_id=$1 limit 1`, [userId])).rows.length || (prefs?.anywhere ?? false);
  const lang = (await db.query(`select 1 from language_tests where user_id=$1 limit 1`, [userId])).rows.length;
  const coreDocs = (await db.query(`select count(*)::int n from documents where user_id=$1 and type in ('cv','transcript','degree_certificate') and status='uploaded'`, [userId])).rows[0]?.n ?? 0;

  const have: Record<string, boolean> = {
    personal: !!(p?.full_name && p?.citizenship_country_id),
    status: !!p?.academic_status,
    education: edu.length > 0,
    gpa: !!hasGpa,
    target_fields: fields > 0,
    target_degree: !!prefs?.target_degree_level,
    destinations: !!locs,
    budget: prefs?.max_annual_total_eur != null || prefs?.funding_pref === "full_only",
    funding: !!prefs?.funding_pref && prefs.funding_pref !== "no_preference",
    language: lang > 0,
    documents_core: coreDocs >= 3,
  };
  const labels: Record<string, string> = {
    personal: "Add your name and citizenship", status: "Add your academic status", education: "Add an education record",
    gpa: "Add your GPA/CGPA", target_fields: "Choose a primary field", target_degree: "Choose a target degree",
    destinations: "Add target countries or select anywhere", budget: "Add your budget", funding: "Set a funding preference",
    language: "Add English proficiency", documents_core: "Upload CV, transcript and degree certificate",
  };
  const keys = Object.keys(have).filter(k => docs || k !== "documents_core");
  const total = keys.reduce((s, k) => s + WEIGHTS[k], 0);
  const earned = keys.reduce((s, k) => s + (have[k] ? WEIGHTS[k] : 0), 0);
  const missing = keys.filter(k => !have[k]).map((k) => ({ key: k, label: labels[k], gain: Math.round((WEIGHTS[k] / total) * 100) }));
  return { percent: Math.round((earned / total) * 100), missing };
}
