import type { Db } from "../db.js";

export interface Weights { academic: number; course: number; geographic: number; financial: number; funding: number; language: number }
export interface Thresholds { fit_high: number; fit_medium: number; indicative_gpa_margin: number; deadline_urgency_days: number }

export async function activeConfig(db: Db): Promise<{ weights: Weights; thresholds: Thresholds; version: number }> {
  const w = (await db.query(`select value, version from matching_config where key='weights' and active`)).rows[0];
  const t = (await db.query(`select value from matching_config where key='thresholds' and active`)).rows[0];
  if (!w || !t) throw new Error("No active matching_config found. Run the platform seed migration.");
  return { weights: w.value, thresholds: t.value, version: w.version };
}
