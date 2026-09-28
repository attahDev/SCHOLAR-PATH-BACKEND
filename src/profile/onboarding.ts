import type { Db } from "../db.js";
import { assertOwner, touchProfile, ProfileError } from "./common.js";

/**
 * Ordered onboarding sections. Fields listed per step are what that step collects;
 * the UI should never show all of them on one screen (per the MVP requirement).
 */
export const STEPS = [
  { id: 0, key: "personal", fields: ["fullName", "citizenshipCountryId", "residenceCountryId", "city", "whatsappNumber"] },
  { id: 1, key: "status", fields: ["academicStatus"] },          // drives which later fields are asked
  { id: 2, key: "education", fields: ["educationRecords"] },
  { id: 3, key: "gpa", fields: ["gpaRecords"] },
  { id: 4, key: "target_fields", fields: ["primaryFields", "relatedFields"] },
  { id: 5, key: "target_degree", fields: ["targetDegreeLevel"] },
  { id: 6, key: "destinations", fields: ["countries", "anywhere"] },
  { id: 7, key: "budget", fields: ["maxAnnualTotalEur", "maxTuitionEur"] },
  { id: 8, key: "funding", fields: ["fundingPref"] },
  { id: 9, key: "language", fields: ["languageTests", "englishMedium"] },
] as const;

export const STATUSES = ["high_school", "undergraduate", "final_year_undergraduate", "recent_graduate", "graduate",
  "masters_student", "phd_student", "working_professional", "researcher", "other"] as const;

/** A status that has not yet graduated should not be asked for a graduation date it doesn't have. */
export function fieldsToSkipForStatus(status: string): string[] {
  return ["undergraduate", "final_year_undergraduate", "high_school"].includes(status) ? ["endYear"] : [];
}

export async function setPersonal(db: Db, userId: string, p: { fullName?: string; citizenshipCountryId?: number; residenceCountryId?: number; city?: string; whatsappNumber?: string }): Promise<void> {
  await assertOwner(db, userId);
  await db.query(
    `insert into user_profiles (user_id, full_name, citizenship_country_id, residence_country_id, city, whatsapp_number)
     values ($1,$2,$3,$4,$5,$6)
     on conflict (user_id) do update set full_name = coalesce($2, user_profiles.full_name),
       citizenship_country_id = coalesce($3, user_profiles.citizenship_country_id),
       residence_country_id = coalesce($4, user_profiles.residence_country_id),
       city = coalesce($5, user_profiles.city), whatsapp_number = coalesce($6, user_profiles.whatsapp_number)`,
    [userId, p.fullName ?? null, p.citizenshipCountryId ?? null, p.residenceCountryId ?? null, p.city ?? null, p.whatsappNumber ?? null]);
  await touchProfile(db, userId);
}

export async function setStatus(db: Db, userId: string, status: string): Promise<void> {
  if (!STATUSES.includes(status as any)) throw new ProfileError("INVALID", `Unknown status ${status}`);
  await assertOwner(db, userId);
  await db.query(
    `insert into user_profiles (user_id, academic_status) values ($1,$2)
     on conflict (user_id) do update set academic_status = $2`, [userId, status]);
  await touchProfile(db, userId);
}

export async function advanceStep(db: Db, userId: string, toStep: number): Promise<void> {
  if (toStep < 0 || toStep > STEPS.length) throw new ProfileError("INVALID", "Step out of range");
  await db.query(
    `insert into user_profiles (user_id, onboarding_step) values ($1,$2)
     on conflict (user_id) do update set onboarding_step = greatest(user_profiles.onboarding_step, $2)`, [userId, toStep]);
}

export async function isOnboardingComplete(db: Db, userId: string): Promise<boolean> {
  const r = await db.query(`select onboarding_step from user_profiles where user_id = $1`, [userId]);
  return (r.rows[0]?.onboarding_step ?? 0) >= STEPS.length;
}
