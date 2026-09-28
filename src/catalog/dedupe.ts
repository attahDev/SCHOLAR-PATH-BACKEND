import type { Db } from "../db.js";

const STOP = new Set(["msc", "ma", "meng", "mba", "master", "masters", "of", "in", "the", "and", "programme", "program", "degree", "for", "at"]);
const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/master'?s? of (science|arts|engineering)/g, "").replace(/m\.sc\.?/g, "");
export function titleTokens(title: string): string[] {
  return [...new Set(norm(title).split(/[^a-z0-9]+/).filter(t => t && !STOP.has(t)))].sort();
}
export function dedupeKey(type: string, ownerId: number, degreeLevel: string, title: string): string {
  return [type, ownerId, degreeLevel, titleTokens(title).join("-")].join(":");
}
export function jaccard(a: string[], b: string[]): number {
  const A = new Set(a), B = new Set(b); let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return A.size + B.size - inter === 0 ? 0 : inter / (A.size + B.size - inter);
}
/** Similar-looking records for an admin to review. Never merged automatically. */
export async function findPotentialDuplicates(db: Db, o: { type: string; universityId?: number | null; providerId?: number | null; degreeLevel: string; title: string }, threshold = 0.6) {
  const r = await db.query(
    `select id, title, status from opportunities
      where type = $1 and degree_level = $2 and status <> 'archived'
        and (($3::int is not null and university_id = $3) or ($4::int is not null and provider_id = $4))`,
    [o.type, o.degreeLevel, o.universityId ?? null, o.providerId ?? null]);
  const t = titleTokens(o.title);
  return r.rows.map((x: any) => ({ ...x, similarity: jaccard(t, titleTokens(x.title)) }))
    .filter(x => x.similarity >= threshold).sort((a, b) => b.similarity - a.similarity);
}
