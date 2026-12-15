import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { createApiServer } from "../src/api/server.js";
import { register } from "../src/auth/service.js";
import { uploadDocument } from "../src/profile/documents.js";
import { presign, S3Store, type Store } from "../src/storage/s3.js";

let bad = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) bad++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };

const vec = presign({ method: "GET", host: "examplebucket.s3.amazonaws.com", path: "/test.txt", region: "us-east-1",
  id: "AKIAIOSFODNN7EXAMPLE", secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY", now: new Date("2013-05-24T00:00:00Z"), ttl: 86400 });
check("signature matches the AWS published example", vec.endsWith("X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404"), vec);

const real = globalThis.fetch;
const seen: Array<{ url: string; method: string }> = [];
globalThis.fetch = (async (url: any, init: any) => {
  seen.push({ url: String(url), method: init?.method });
  if (init?.method === "HEAD") return String(url).includes("/missing") ? new Response(null, { status: 404 }) : new Response(null, { status: 200, headers: { "content-length": "1234", "content-type": "application/pdf; charset=x" } });
  return new Response(null, { status: 204 });
}) as any;
const s3 = new S3Store("acct.r2.cloudflarestorage.com", "bkt", "id1", "sec1");
const pu = s3.putUrl("docs/u/cv/a.pdf", "application/pdf", 1234);
check("put url is path style and signed", pu.startsWith("https://acct.r2.cloudflarestorage.com/bkt/docs/u/cv/a.pdf?") && pu.includes("X-Amz-Signature="));
check("put url signs type and length", pu.includes("content-length") && pu.includes("content-type"));
check("head reads size and type", JSON.stringify(await s3.head("docs/u/cv/a.pdf")) === JSON.stringify({ size: 1234, type: "application/pdf" }));
check("head on a missing file is null", (await s3.head("docs/u/cv/missing.pdf")) === null);
await s3.remove("docs/u/cv/a.pdf");
check("remove sends DELETE", seen[seen.length - 1].method === "DELETE");
globalThis.fetch = real;

const objs = new Map<string, { size: number; type: string }>();
const gone: string[] = [];
const store: Store = {
  putUrl: (k, t, s) => `mem://put/${k}?t=${t}&s=${s}`, getUrl: k => `mem://get/${k}`,
  head: async k => objs.get(k) ?? null, remove: async k => { gone.push(k); objs.delete(k); },
};

const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];

const u1 = (await register(db, "a@x.com", "correct-horse-1")).userId;
await uploadDocument(db, u1, "cv", "docs/old.pdf");
await uploadDocument(db, u1, "cv", "docs/new.pdf");
check("replacing an uploaded document no longer crashes", (await q(`select storage_ref from documents where user_id=$1 and type='cv'`, [u1])).map(r => r.storage_ref).join() === "docs/new.pdf");

const srv = createApiServer(db, { store });
const off = createApiServer(db);
await new Promise<void>(r => srv.listen(0, r));
await new Promise<void>(r => off.listen(0, r));
const port = (srv.address() as any).port, port2 = (off.address() as any).port;
let token = "";
const call = async (method: string, path: string, body?: unknown, pt = port) => {
  const r = await fetch(`http://127.0.0.1:${pt}${path}`, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const login = async (e: string) => (await call("POST", "/auth/login", { email: e, password: "correct-horse-1" })).body.token;
token = await login("a@x.com");

const s1 = await call("POST", "/profile/documents/upload-url", { type: "transcript", contentType: "application/pdf", size: 5000 });
check("upload url issued", s1.status === 200 && s1.body.url.startsWith("mem://put/docs/") && s1.body.key.startsWith(`docs/${u1}/transcript/`) && s1.body.key.endsWith(".pdf"));
check("unknown type rejected", (await call("POST", "/profile/documents/upload-url", { type: "wizard", contentType: "application/pdf", size: 10 })).status === 400);
check("exe rejected", (await call("POST", "/profile/documents/upload-url", { type: "cv", contentType: "application/x-msdownload", size: 10 })).status === 400);
check("oversize rejected", (await call("POST", "/profile/documents/upload-url", { type: "cv", contentType: "application/pdf", size: 6 * 1024 * 1024 })).status === 400);
check("zero size rejected", (await call("POST", "/profile/documents/upload-url", { type: "cv", contentType: "application/pdf", size: 0 })).status === 400);

const k1 = s1.body.key;
check("confirm without a file fails", (await call("POST", "/profile/documents", { type: "transcript", storageRef: k1 })).status === 400);
objs.set(k1, { size: 5000, type: "application/pdf" });
check("confirm after upload works", (await call("POST", "/profile/documents", { type: "transcript", storageRef: k1 })).status === 201);
const docs = (await call("GET", "/profile/documents")).body.documents;
check("document shows as uploaded", docs.find((d: any) => d.type === "transcript").status === "uploaded");

check("arbitrary storage ref rejected", (await call("POST", "/profile/documents", { type: "cv", storageRef: "s3://anything" })).status === 400);
check("path tricks rejected", (await call("POST", "/profile/documents", { type: "cv", storageRef: `docs/${u1}/cv/../../x/passport/y.pdf` })).status === 400);
check("wrong type folder rejected", (await call("POST", "/profile/documents", { type: "cv", storageRef: k1 })).status === 400);

const bad1 = (await call("POST", "/profile/documents/upload-url", { type: "sop", contentType: "application/pdf", size: 100 })).body.key;
objs.set(bad1, { size: 100, type: "text/html" });
check("wrong stored type rejected and deleted", (await call("POST", "/profile/documents", { type: "sop", storageRef: bad1 })).status === 400 && gone.includes(bad1));

await register(db, "b@x.com", "correct-horse-1");
token = await login("b@x.com");
check("another user cannot confirm my file", (await call("POST", "/profile/documents", { type: "transcript", storageRef: k1 })).status === 400);
check("another user has nothing to download", (await call("GET", "/profile/documents/transcript/download-url")).status === 404);
check("another user cannot delete mine", (await call("DELETE", "/profile/documents/transcript")).status === 404);

token = await login("a@x.com");
const dl = await call("GET", "/profile/documents/transcript/download-url");
check("owner gets a download url", dl.status === 200 && dl.body.url === `mem://get/${k1}`);

const s2 = await call("POST", "/profile/documents/upload-url", { type: "transcript", contentType: "image/png", size: 900 });
objs.set(s2.body.key, { size: 900, type: "image/png" });
await call("POST", "/profile/documents", { type: "transcript", storageRef: s2.body.key });
check("replacing removes the old file", gone.includes(k1) && (await q(`select storage_ref from documents where user_id=$1 and type='transcript'`, [u1]))[0].storage_ref === s2.body.key);

check("remove works", (await call("DELETE", "/profile/documents/transcript")).status === 200);
const after = (await call("GET", "/profile/documents")).body.documents.find((d: any) => d.type === "transcript");
check("removed document is missing again", after.status === "missing" && gone.includes(s2.body.key));
check("download after remove is 404", (await call("GET", "/profile/documents/transcript/download-url")).status === 404);

check("no storage means 503", (await call("POST", "/profile/documents/upload-url", { type: "cv", contentType: "application/pdf", size: 10 }, port2)).status === 503);

srv.close(); off.close();
console.log(`${total - bad}/${total} passed`);
process.exit(bad ? 1 : 0);
