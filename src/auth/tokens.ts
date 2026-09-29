import { randomBytes, createHash } from "node:crypto";

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

/** The raw token is returned to the caller once and never stored -- only its hash lives in the DB,
 *  so a database leak alone can't be used to authenticate as anyone. */
export function newToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token) };
}
export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");
