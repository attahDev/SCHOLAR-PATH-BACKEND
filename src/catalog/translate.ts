import type { Db } from "../db.js";
import type { Llm } from "../ai/types.js";

const ENGLISH = ["AU", "US", "GB", "IE", "NZ", "CA"];
const SYS = `You translate university course titles into English. You get a JSON array of titles. Reply with JSON {"titles": [...]} holding one English title for each, in the same order and the same number. Keep names of people, places and brands as they are. If a title is already in English, repeat it unchanged. Do not add or explain anything.`;

export async function translateTitles(db: Db, llm: Llm, calls: number, size = 40): Promise<number> {
  let done = 0;
  for (let i = 0; i < calls; i++) {
    const titles: string[] = (await db.query(
      `select o.title from opportunities o join countries c on c.id = o.country_id
        where o.status = 'active' and o.title_en is null and not (c.iso2 = any($1::text[]))
        group by o.title order by min(o.id) limit $2`, [ENGLISH, size])).rows.map((r: any) => r.title);
    if (!titles.length) break;
    const raw = await llm.gen(SYS, JSON.stringify(titles), true, 3000);
    const out = JSON.parse(raw.replace(/^```(json)?|```$/g, "").trim()).titles;
    if (!Array.isArray(out) || out.length !== titles.length) throw new Error("The translation reply did not match the titles sent");
    for (let k = 0; k < titles.length; k++) {
      const en = typeof out[k] === "string" && out[k].trim() ? out[k].trim().slice(0, 300) : titles[k];
      await db.query(`update opportunities set title_en = $2 where title = $1 and title_en is null`, [titles[k], en]);
      done++;
    }
  }
  return done;
}
