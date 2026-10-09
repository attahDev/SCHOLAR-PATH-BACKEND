import type { IncomingMessage } from "node:http";
import type { Db } from "../db.js";
import { AppsError } from "../apps/common.js";

export type Handler = (db: Db, userId: string, req: IncomingMessage, params: Record<string, string>, query: URLSearchParams) => Promise<{ status: number; body: unknown }>;
export interface Route { method: string; pattern: RegExp; keys: string[]; handler: Handler }

export function route(method: string, path: string, handler: Handler): Route {
  const keys: string[] = [];
  const pattern = new RegExp("^" + path.replace(/:([a-zA-Z]+)/g, (_, k) => { keys.push(k); return "([^/]+)"; }) + "$");
  return { method, pattern, keys, handler };
}

export const ok = (status: number, body: unknown) => ({ status, body });
export const asInt = (s: string) => { const n = Number(s); if (!Number.isInteger(n)) throw new AppsError("INVALID", `Expected an integer, got "${s}"`); return n; };

const MAX_BODY = 1_000_000;   // 1 MB: JSON API only, uploads go to object storage
export async function rawBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new AppsError("INVALID", "Request body too large");
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}
export async function body(req: IncomingMessage): Promise<any> {
  const raw = await rawBody(req);
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw new AppsError("INVALID", "Malformed JSON body"); }
}
