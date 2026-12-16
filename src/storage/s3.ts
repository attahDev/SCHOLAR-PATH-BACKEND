import { createHmac, createHash } from "node:crypto";

export class StorageError extends Error { constructor(public code: string, message: string) { super(message); } }

export interface Store {
  putUrl(key: string, type: string, size: number): string;
  getUrl(key: string): string;
  head(key: string): Promise<{ size: number; type: string } | null>;
  remove(key: string): Promise<void>;
}

const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const hmac = (k: Buffer | string, d: string) => createHmac("sha256", k).update(d).digest();
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export interface Sig {
  method: string; host: string; path: string; region: string; id: string; secret: string;
  now: Date; ttl: number; headers?: Record<string, string>;
}

export function presign(o: Sig): string {
  const stamp = o.now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = stamp.slice(0, 8);
  const scope = `${day}/${o.region}/s3/aws4_request`;
  const hs: Record<string, string> = { host: o.host };
  for (const [k, v] of Object.entries(o.headers ?? {})) hs[k.toLowerCase()] = v.trim();
  const names = Object.keys(hs).sort();
  const q: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256", "X-Amz-Credential": `${o.id}/${scope}`, "X-Amz-Date": stamp,
    "X-Amz-Expires": String(o.ttl), "X-Amz-SignedHeaders": names.join(";"),
  };
  const cq = Object.keys(q).sort().map(k => `${enc(k)}=${enc(q[k])}`).join("&");
  const cp = o.path.split("/").map(enc).join("/");
  const canon = [o.method, cp, cq, names.map(n => `${n}:${hs[n]}\n`).join(""), names.join(";"), "UNSIGNED-PAYLOAD"].join("\n");
  const sts = ["AWS4-HMAC-SHA256", stamp, scope, sha(canon)].join("\n");
  const key = hmac(hmac(hmac(hmac("AWS4" + o.secret, day), o.region), "s3"), "aws4_request");
  const sig = createHmac("sha256", key).update(sts).digest("hex");
  return `https://${o.host}${cp}?${cq}&X-Amz-Signature=${sig}`;
}

export class S3Store implements Store {
  private host: string;
  private base: string;
  constructor(endpoint: string, private bucket: string, private id: string, private secret: string, private region = "auto") {
    const clean = endpoint.replace(/^https?:\/\//, "").replace(/\/+$/, "");
    const cut = clean.indexOf("/");
    this.host = cut < 0 ? clean : clean.slice(0, cut);
    this.base = cut < 0 ? "" : clean.slice(cut);
  }

  private url(method: string, key: string, ttl: number, headers?: Record<string, string>) {
    return presign({ method, host: this.host, path: `${this.base}/${this.bucket}/${key}`, region: this.region, id: this.id, secret: this.secret, now: new Date(), ttl, headers });
  }

  putUrl(key: string, type: string, size: number) {
    return this.url("PUT", key, 600, { "content-type": type, "content-length": String(size) });
  }

  getUrl(key: string) { return this.url("GET", key, 300); }

  async head(key: string) {
    const r = await fetch(this.url("HEAD", key, 60), { method: "HEAD" });
    if (r.status === 404) return null;
    if (!r.ok) throw new StorageError("PROVIDER_ERROR", `Storage ${r.status}`);
    return { size: Number(r.headers.get("content-length") ?? 0), type: (r.headers.get("content-type") ?? "").split(";")[0].trim() };
  }

  async remove(key: string) {
    const r = await fetch(this.url("DELETE", key, 60), { method: "DELETE" });
    if (!r.ok && r.status !== 404) throw new StorageError("PROVIDER_ERROR", `Storage ${r.status}`);
  }
}

export function makeStore(): Store | null {
  const { S3_ENDPOINT: host, S3_BUCKET: bucket, S3_KEY: id, S3_SECRET: secret, S3_REGION: region } = process.env;
  if (!host || !bucket || !id || !secret) { console.warn("S3_* not set: document upload is off"); return null; }
  return new S3Store(host, bucket, id, secret, region || undefined);
}
