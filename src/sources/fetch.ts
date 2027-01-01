import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { createHash } from "node:crypto";

export class FetchError extends Error {
  constructor(public code: "BLOCKED" | "ROBOTS" | "HTTP" | "TYPE" | "BIG" | "NET", message: string, public status?: number) { super(message); }
}

interface Rule { allow: boolean; path: string }

const MAX_BYTES = 1_500_000;
const GAP_MS = Number(process.env.WATCH_GAP_MS ?? 3000);
const agent = () => process.env.BOT_USER_AGENT || "ScholarPathBot/1.0";
const lastHit = new Map<string, number>();
const robotsCache = new Map<string, { at: number; rules: Rule[] }>();

function isPrivate(ip: string): boolean {
  const l = ip.toLowerCase();
  if (l.includes(":")) return l === "::1" || l === "::" || l.startsWith("fc") || l.startsWith("fd") || l.startsWith("fe80") || (l.startsWith("::ffff:") && isPrivate(l.slice(7)));
  const [a, b] = l.split(".").map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

export async function assertPublic(u: URL): Promise<void> {
  if (!/^https?:$/.test(u.protocol)) throw new FetchError("BLOCKED", "Only http and https links are allowed");
  if (process.env.NODE_ENV === "test") return;
  const host = u.hostname.replace(/^\[|\]$/g, "");
  let ips: string[];
  try { ips = isIP(host) ? [host] : (await lookup(host, { all: true })).map(a => a.address); }
  catch { throw new FetchError("NET", `Could not look up ${host}`); }
  if (!ips.length || ips.some(isPrivate)) throw new FetchError("BLOCKED", "That address is not public");
}

export function parseRobots(text: string, ua = agent()): Rule[] {
  const name = ua.split("/")[0].toLowerCase();
  const groups: Array<{ agents: string[]; rules: Rule[] }> = [];
  let cur: { agents: string[]; rules: Rule[] } | null = null, afterAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const i = line.indexOf(":");
    if (i < 0) continue;
    const key = line.slice(0, i).trim().toLowerCase(), val = line.slice(i + 1).trim();
    if (key === "user-agent") {
      if (!cur || !afterAgent) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(val.toLowerCase());
      afterAgent = true;
    } else {
      afterAgent = false;
      if (cur && (key === "allow" || key === "disallow") && val) cur.rules.push({ allow: key === "allow", path: val });
    }
  }
  const mine = groups.filter(g => g.agents.includes(name));
  return (mine.length ? mine : groups.filter(g => g.agents.includes("*"))).flatMap(g => g.rules);
}

export function robotsAllows(rules: Rule[], path: string): boolean {
  let best: Rule | null = null, len = -1;
  for (const r of rules) {
    const re = new RegExp("^" + r.path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$"));
    if (re.test(path) && (r.path.length > len || (r.path.length === len && r.allow))) { best = r; len = r.path.length; }
  }
  return best ? best.allow : true;
}

async function wait(host: string): Promise<void> {
  const at = Math.max(Date.now(), (lastHit.get(host) ?? 0) + GAP_MS);
  lastHit.set(host, at);
  const gap = at - Date.now();
  if (gap > 0) await new Promise(r => setTimeout(r, gap));
}

async function rawGet(url: string, accept: string, onHop?: (u: URL) => Promise<void>, form?: string): Promise<{ res: Response; url: string }> {
  let cur = new URL(url);
  for (let hop = 0; hop < 5; hop++) {
    await assertPublic(cur);
    if (onHop) await onHop(cur);
    await wait(cur.host);
    let res: Response;
    try {
      res = await fetch(cur, { redirect: "manual", signal: AbortSignal.timeout(15000), headers: { "user-agent": agent(), accept, ...(form === undefined ? {} : { "content-type": "application/x-www-form-urlencoded" }) }, method: form === undefined ? "GET" : "POST", body: form });
    } catch { throw new FetchError("NET", `Could not reach ${cur.host}`); }
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      cur = new URL(res.headers.get("location")!, cur);
      continue;
    }
    return { res, url: cur.toString() };
  }
  throw new FetchError("HTTP", "Too many redirects");
}

async function rulesFor(u: URL): Promise<Rule[]> {
  const hit = robotsCache.get(u.host);
  if (hit && Date.now() - hit.at < 864e5) return hit.rules;
  const { res } = await rawGet(`${u.protocol}//${u.host}/robots.txt`, "text/plain");
  let rules: Rule[] = [];
  if (res.status >= 500) throw new FetchError("NET", `robots.txt on ${u.host} is unavailable`);
  if (res.ok) rules = parseRobots((await res.text()).slice(0, 200_000));
  robotsCache.set(u.host, { at: Date.now(), rules });
  return rules;
}

export interface Page { url: string; type: string; body: string }

export const politePost = (url: string, form: string) => politeGet(url, form);

export async function politeGet(url: string, form?: string): Promise<Page> {
  const { res, url: finalUrl } = await rawGet(url, "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.5", async u => {
    if (!robotsAllows(await rulesFor(u), u.pathname + u.search)) throw new FetchError("ROBOTS", `${u.host} asks bots not to read this page`);
  }, form);
  if (!res.ok) throw new FetchError("HTTP", `HTTP ${res.status}`, res.status);
  const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!/^(text\/(html|xml|plain)|application\/(xhtml\+xml|xml))$/.test(type)) throw new FetchError("TYPE", `Unsupported content type ${type || "unknown"}`);
  const reader = res.body!.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) { await reader.cancel(); throw new FetchError("BIG", "Page is too large"); }
    chunks.push(value);
  }
  return { url: finalUrl, type, body: Buffer.concat(chunks).toString("utf8") };
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", euro: "€", pound: "£", ndash: "-", mdash: "-", rsquo: "'", lsquo: "'" };

export function htmlToText(html: string): string {
  const ld = [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1].trim()).join("\n");
  const body = html
    .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article|table|ul|ol|br)\s*>|<br\s*\/?>/gi, "\n")
    .replace(/<\/t[dh]>/gi, " | ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/[ \t\f\v\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return ld ? `${body}\n\nStructured data:\n${ld}` : body;
}

export function pageLinks(html: string, base: string): string[] {
  const out = new Set<string>();
  for (const m of html.matchAll(/<a\s[^>]*href\s*=\s*["']([^"'#]+)[^"']*["']/gi)) {
    try {
      const u = new URL(m[1].trim(), base);
      if (/^https?:$/.test(u.protocol)) { u.hash = ""; out.add(u.toString()); }
    } catch {}
  }
  return [...out];
}

export function sitemapLinks(xml: string): { pages: string[]; sitemaps: string[] } {
  const pages: string[] = [], sitemaps: string[] = [];
  for (const m of xml.matchAll(/<(sitemap|url)>[\s\S]*?<loc>\s*([^<\s]+)\s*<\/loc>[\s\S]*?<\/\1>/gi)) (m[1].toLowerCase() === "sitemap" ? sitemaps : pages).push(m[2].replace(/&amp;/g, "&"));
  return { pages, sitemaps };
}

export const hashText = (s: string) => createHash("sha256").update(s.replace(/\s+/g, " ").trim()).digest("hex");

const BAD_LOGO = /partner|sponsor|accredit|award|ranking|badge|social|footer|banner|hero|flag/i;

export function pageLogo(html: string, base: string): string | null {
  const abs = (v: unknown) => {
    if (typeof v !== "string" || !v.trim() || /^data:/i.test(v.trim())) return null;
    try { const u = new URL(v.trim(), base); return /^https?:$/.test(u.protocol) ? u.toString() : null; } catch { return null; }
  };
  const walk = (x: any): string | null => {
    if (!x || typeof x !== "object") return null;
    if (x.logo) { const l = abs(typeof x.logo === "string" ? x.logo : x.logo.url ?? x.logo.contentUrl); if (l) return l; }
    for (const v of Object.values(x)) { const r = walk(v); if (r) return r; }
    return null;
  };
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try { const r = walk(JSON.parse(m[1])); if (r) return r; } catch {}
  }
  for (const m of html.slice(0, 40000).matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const attrs = ["class", "id", "alt", "src", "data-src"].map(a => tag.match(new RegExp(`\\b${a}\\s*=\\s*["']([^"']*)["']`, "i"))?.[1] ?? "").join(" ");
    if (/logo/i.test(attrs) && !BAD_LOGO.test(attrs)) {
      const src = tag.match(/\b(?:data-src|src)\s*=\s*["']([^"']+)["']/i)?.[1];
      const l = abs(src);
      if (l) return l;
    }
  }
  for (const rel of ["apple-touch-icon", "icon"]) {
    for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
      const tag = m[0];
      const r = tag.match(/\brel\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase() ?? "";
      if (r.split(/\s+/).includes(rel) || (rel === "icon" && r === "shortcut icon")) {
        const l = abs(tag.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1]);
        if (l && !/\.ico(\?|$)/i.test(l)) return l;
      }
    }
  }
  return null;
}
