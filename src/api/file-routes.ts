import { route, ok, body, type Route } from "./routing.js";
import { StorageError, type Store } from "../storage/s3.js";
import { startUpload, finishUpload, downloadUrl, removeDocument } from "../profile/files.js";

const need = (s: Store | null): Store => {
  if (!s) throw new StorageError("NOT_CONFIGURED", "File upload isn't set up yet");
  return s;
};

export const fileRoutes = (store: Store | null): Route[] => [
  route("POST", "/profile/documents/upload-url", async (_db, u, req) => { const b = await body(req); return ok(200, startUpload(need(store), u, b.type, b.contentType, Number(b.size))); }),
  route("POST", "/profile/documents", async (db, u, req) => { const b = await body(req); await finishUpload(db, need(store), u, b.type, b.storageRef, b.expiresAt); return ok(201, { uploaded: true }); }),
  route("GET", "/profile/documents/:type/download-url", async (db, u, _r, p) => ok(200, await downloadUrl(db, need(store), u, p.type))),
  route("DELETE", "/profile/documents/:type", async (db, u, _r, p) => { await removeDocument(db, need(store), u, p.type); return ok(200, { removed: true }); }),
];
