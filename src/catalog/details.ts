import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import type { Db } from "../db.js";
import type { Llm } from "../ai/types.js";
import { htmlToText, politeGet } from "../sources/fetch.js";
import { AppsError } from "../apps/common.js";

const DAY = 864e5;
const KEEP = 30 * DAY;
const ROOM = 16000;
const EACH = 10;
const ALL = 40;
const OFF_TOPIC = "The page is not about this programme";
const KEY = /overview|about|programm?e|course|curricul|module|structure|learn|study|requirement|admission|eligib|entry|apply|application|document|deadline|date|fee|tuition|cost|fund|scholar|benefit|cover|award|career|outcome|language|duration/i;

export interface Section { heading: string; points: string[] }
export interface Details { status: "ready" | "unavailable" | "later"; url?: string; sections: Section[]; fetchedAt?: string }

export function pageText(html: string): string {
  const main = html
    .replace(/<(script|style|noscript|svg|template)(?![^>]*ld\+json)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(nav|footer|aside|form|button|select)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<h[1-4]\b[^>]*>/gi, "\n## ");
  return htmlToText(main);
}

export function pick(text: string, room = ROOM): string {
  if (text.length <= room) return text;
  const parts = text.split(/\n(?=## )/).map((body, at) => ({ body: body.slice(0, 5000), at }));
  const rank = (p: { body: string; at: number }) => (p.at === 0 ? 0 : KEY.test(p.body.split("\n")[0]) ? 1 : 2);
  let left = room;
  const kept = [...parts].sort((a, b) => rank(a) - rank(b) || a.at - b.at).filter(p => {
    if (left <= 0) return false;
    p.body = p.body.slice(0, left);
    left -= p.body.length;
    return true;
  });
  return kept.sort((a, b) => a.at - b.at).map(p => p.body).join("\n");
}

const SYSTEM = `You are given the text of one web page and the name of a study programme or scholarship. Reply with JSON only.
If the page is not about that programme or scholarship, reply {"relevant": false}.
Otherwise reply {"relevant": true, "sections": [{"heading": string, "points": [string]}]}.
Use these headings, and leave out any the page says nothing about: Overview, What you study, What you get, Who can apply, How to apply, Documents, Fees and funding, Careers.
Give every useful fact the page states, as short points in your own words. Keep numbers, dates, names and conditions exactly. Never copy whole sentences and never guess.`;

function clean(raw: string, text: string): Section[] {
  let j: any;
  try { j = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "").trim()); } catch { throw new Error("The AI reply was not valid JSON"); }
  if (!j?.relevant || !Array.isArray(j.sections)) return [];
  const flat = text.replace(/[\s,.]/g, "");
  const grounded = (s: string) => (s.match(/\d[\d,.]{2,}/g) ?? []).every(n => flat.includes(n.replace(/[,.]/g, "")));
  return j.sections.slice(0, 10).map((s: any) => ({
    heading: String(s?.heading ?? "").slice(0, 60),
    points: (Array.isArray(s?.points) ? s.points : []).filter((p: unknown) => typeof p === "string" && p && grounded(p)).slice(0, 20).map((p: string) => p.slice(0, 400)),
  })).filter((s: Section) => s.heading && s.points.length);
}

export async function keepText(db: Db, url: string, html: string, now = new Date()): Promise<void> {
  const text = pageText(html);
  if (text.length < 400) return;
  await db.query(`insert into crawl_texts (url, body, fetched_at) values ($1,$2,$3) on conflict (url) do update set body = $2, fetched_at = $3`, [url, gzipSync(text), now.toISOString()]);
}

const busy = new Map<number, Promise<Details>>();

export async function allow(db: Db, user: string, now = new Date()): Promise<boolean> {
  const day = now.toISOString().slice(0, 10);
  const used = (await db.query(`select coalesce(sum(n) filter (where user_id = $1), 0)::int as mine, coalesce(sum(n), 0)::int as total from detail_reads where day = $2`, [user, day])).rows[0];
  if (used.mine >= EACH || used.total >= ALL) return false;
  await db.query(`insert into detail_reads (user_id, day, n) values ($1, $2, 1) on conflict (user_id, day) do update set n = detail_reads.n + 1`, [user, day]);
  return true;
}

export async function sweep(db: Db, now = new Date()): Promise<void> {
  const old = new Date(now.getTime() - KEEP).toISOString();
  await db.query(`delete from crawl_texts where fetched_at < $1`, [old]);
  await db.query(`update page_texts set body = null where body is not null and fetched_at < $1`, [old]);
  await db.query(`delete from detail_reads where day < $1`, [old.slice(0, 10)]);
}

export function detailsFor(db: Db, llm: Llm | null, id: number, get = async (u: string) => (await politeGet(u)).body, now = new Date(), may: () => Promise<boolean> = async () => true): Promise<Details> {
  let run = busy.get(id);
  if (!run) {
    run = load(db, llm, id, get, now, may).finally(() => busy.delete(id));
    busy.set(id, run);
  }
  return run;
}

async function load(db: Db, llm: Llm | null, id: number, get: (u: string) => Promise<string>, now: Date, may: () => Promise<boolean>): Promise<Details> {
  const o = (await db.query(
    `select o.title, o.application_url, s.url as source_url, s.source_type, u.name as school from opportunities o
       left join sources s on s.id = o.source_id left join universities u on u.id = o.university_id
      where o.id = $1 and o.status in ('active','expired')`, [id])).rows[0];
  if (!o) throw new AppsError("NOT_FOUND", "Opportunity not found");
  const listed = o.source_type === "government" && o.source_url?.includes("#") ? null : o.source_url;
  const urls = [...new Set([o.application_url, listed].filter(Boolean))] as string[];
  if (!urls.length) return { status: "unavailable", sections: [] };
  const old = (await db.query(`select url, body, hash, summary, fetched_at, error from page_texts where opportunity_id = $1`, [id])).rows[0];
  const at = old ? new Date(old.fetched_at) : null;
  const saved = (): Details => ({ status: "ready", url: old.url, sections: old.summary, fetchedAt: at!.toISOString() });
  if (old?.summary && now.getTime() - at!.getTime() < KEEP) return old.summary.length ? saved() : { status: "unavailable", sections: [] };
  if (old?.error && now.getTime() - at!.getTime() < (old.error === OFF_TOPIC ? KEEP : DAY)) return { status: "unavailable", sections: [] };

  const save = (url: string, text: string | null, hash: string | null, summary: Section[] | null, error: string | null) => db.query(
    `insert into page_texts (opportunity_id, url, body, hash, summary, fetched_at, error) values ($1,$2,$3,$4,$5,$6,$7)
     on conflict (opportunity_id) do update set url=$2, body=$3, hash=$4, summary=$5, fetched_at=$6, error=$7`,
    [id, url, text === null || summary !== null ? null : gzipSync(text), hash, summary === null ? null : JSON.stringify(summary), now.toISOString(), error]);

  let failure = "No page to read";
  for (const url of urls) {
    let text: string, hash: string;
    try {
      const kept = old?.url === url && old.body && !old.summary && !old.error;
      const crawled = kept || old?.summary ? undefined : (await db.query(`select body from crawl_texts where url = $1 and fetched_at > $2`, [url, new Date(now.getTime() - KEEP).toISOString()])).rows[0];
      const body = kept ? old.body : crawled?.body;
      text = body ? gunzipSync(Buffer.from(body)).toString() : pageText(await get(url));
    } catch (e: any) { failure = String(e?.message ?? e); continue; }
    if (text.length < 400) { failure = "The page has almost no text"; continue; }
    hash = createHash("sha256").update(text).digest("hex");
    if (old?.hash === hash && old.summary?.length) { await save(url, text, hash, old.summary, null); return { status: "ready", url, sections: old.summary, fetchedAt: now.toISOString() }; }
    if (!llm || !(await may())) return { status: "later", sections: [] };
    let sections: Section[];
    try { sections = clean(await llm.gen(SYSTEM, `${o.title}${o.school ? ` at ${o.school}` : ""}\nPage address: ${url}\n\n${pick(text)}`, true, 2000), text); }
    catch { await save(url, text, hash, null, null); return { status: "later", sections: [] }; }
    await save(url, text, hash, sections, null);
    if (sections.length) return { status: "ready", url, sections, fetchedAt: now.toISOString() };
    failure = OFF_TOPIC;
  }
  if (old?.summary?.length) return saved();
  await save(urls[0], null, null, null, failure.slice(0, 200));
  return { status: "unavailable", sections: [] };
}
