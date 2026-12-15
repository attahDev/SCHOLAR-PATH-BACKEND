import type { IncomingMessage } from "node:http";

export function limiter(max: number, ms: number) {
  const hits = new Map<string, number[]>();
  return (key: string, now = Date.now()): boolean => {
    const a = (hits.get(key) ?? []).filter(t => now - t < ms);
    if (a.length >= max) { hits.set(key, a); return false; }
    a.push(now);
    hits.set(key, a);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some(t => now - t < ms)) hits.delete(k);
    return true;
  };
}

export const clientIp = (req: IncomingMessage): string =>
  String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() || req.socket.remoteAddress || "unknown";
