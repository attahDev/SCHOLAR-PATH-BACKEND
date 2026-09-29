import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
const scrypt = promisify(scryptCb) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;

const KEYLEN = 64;
export const MIN_PASSWORD_LENGTH = 8;

/** Format: scrypt$<saltHex>$<hashHex> -- self-describing so the algorithm can change later without breaking old hashes. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, KEYLEN);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, saltHex, hashHex] = stored.split("$");
  if (alg !== "scrypt" || !saltHex || !hashHex) return false;
  const salt = Buffer.from(saltHex, "hex"), expected = Buffer.from(hashHex, "hex");
  const actual = await scrypt(password, salt, expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function passwordErrors(password: string): string[] {
  const e: string[] = [];
  if (password.length < MIN_PASSWORD_LENGTH) e.push(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) e.push("Password must contain both letters and numbers");
  return e;
}
