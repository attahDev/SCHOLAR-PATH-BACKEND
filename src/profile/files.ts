import { randomBytes } from "node:crypto";
import type { Db } from "../db.js";
import type { Store } from "../storage/s3.js";
import { ProfileError, touchProfile } from "./common.js";
import { DOCUMENT_TYPES, uploadDocument } from "./documents.js";
import { refreshChecklist } from "../apps/tracker.js";

export const MAX_BYTES = 5 * 1024 * 1024;
const EXT: Record<string, string> = { "application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg" };

const prefix = (u: string, t: string) => `docs/${u}/${t}/`;

async function refreshAll(db: Db, userId: string) {
  const apps = (await db.query(`select id from applications where user_id=$1`, [userId])).rows;
  for (const a of apps) await refreshChecklist(db, a.id).catch(() => {});
}

export function startUpload(store: Store, userId: string, type: string, contentType: string, size: number) {
  if (!DOCUMENT_TYPES.includes(type as any)) throw new ProfileError("INVALID", `Unknown document type ${type}`);
  if (!EXT[contentType]) throw new ProfileError("INVALID", "Upload a PDF, PNG or JPEG file");
  if (!Number.isInteger(size) || size <= 0 || size > MAX_BYTES) throw new ProfileError("INVALID", `Files must be under ${MAX_BYTES / 1024 / 1024} MB`);
  const key = `${prefix(userId, type)}${randomBytes(12).toString("hex")}.${EXT[contentType]}`;
  return { key, url: store.putUrl(key, contentType, size), headers: { "content-type": contentType }, expiresInSeconds: 600 };
}

export async function finishUpload(db: Db, store: Store, userId: string, type: string, key: string, expiresAt?: string) {
  if (!DOCUMENT_TYPES.includes(type as any)) throw new ProfileError("INVALID", `Unknown document type ${type}`);
  if (typeof key !== "string" || !key.startsWith(prefix(userId, type)) || key.includes("..")) throw new ProfileError("INVALID", "That file doesn't belong to this document");
  const h = await store.head(key);
  if (!h) throw new ProfileError("INVALID", "We didn't receive the file. Try uploading again.");
  if (!EXT[h.type] || h.size <= 0 || h.size > MAX_BYTES) {
    await store.remove(key).catch(() => {});
    throw new ProfileError("INVALID", "That file isn't an allowed type or size");
  }
  const old = (await db.query(`select storage_ref from documents where user_id=$1 and type=$2`, [userId, type])).rows[0]?.storage_ref as string | undefined;
  await uploadDocument(db, userId, type, key, expiresAt);
  if (old && old !== key && old.startsWith("docs/")) await store.remove(old).catch(() => {});
  await refreshAll(db, userId);
}

async function current(db: Db, userId: string, type: string) {
  const r = (await db.query(`select storage_ref from documents where user_id=$1 and type=$2 and status='uploaded'`, [userId, type])).rows[0];
  if (!r?.storage_ref || !String(r.storage_ref).startsWith("docs/")) throw new ProfileError("NOT_FOUND", "No file uploaded for this document");
  return r.storage_ref as string;
}

export async function downloadUrl(db: Db, store: Store, userId: string, type: string) {
  return { url: store.getUrl(await current(db, userId, type)), expiresInSeconds: 300 };
}

export async function removeDocument(db: Db, store: Store, userId: string, type: string) {
  const ref = await current(db, userId, type);
  await db.query(`update documents set storage_ref=null, status='missing', uploaded_at=null, expires_at=null where user_id=$1 and type=$2`, [userId, type]);
  await store.remove(ref).catch(() => {});
  await touchProfile(db, userId);
  await refreshAll(db, userId);
}
