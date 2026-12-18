process.env.NODE_ENV = "test";
process.env.WATCH_GAP_MS = "0";
import { createServer } from "node:http";
const { politeGet, FetchError } = await import("../src/sources/fetch.js");

let bad = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) bad++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const hits: string[] = [];
let agentSeen = "";

const srv = createServer((req, res) => {
  hits.push(req.url!);
  agentSeen = String(req.headers["user-agent"]);
  const send = (code: number, type: string, body: string, extra: Record<string, string> = {}) => { res.writeHead(code, { "content-type": type, ...extra }); res.end(body); };
  if (req.url === "/robots.txt") return send(200, "text/plain", "User-Agent: *\nDisallow: /secret\n");
  if (req.url === "/ok") return send(200, "text/html; charset=utf-8", "<h1>Hello</h1>");
  if (req.url === "/secret") return send(200, "text/html", "no");
  if (req.url === "/old") return send(301, "text/html", "", { location: "/ok" });
  if (req.url === "/to-secret") return send(302, "text/html", "", { location: "/secret" });
  if (req.url === "/loop") return send(302, "text/html", "", { location: "/loop" });
  if (req.url === "/gone") return send(404, "text/html", "missing");
  if (req.url === "/boom") return send(500, "text/html", "error");
  if (req.url === "/file.pdf") return send(200, "application/pdf", "%PDF");
  if (req.url === "/big") return send(200, "text/html", "x".repeat(2_000_000));
  send(404, "text/plain", "");
});
await new Promise<void>(r => srv.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(srv.address() as any).port}`;
const code = async (p: string) => { try { await politeGet(base + p); return "ok"; } catch (e: any) { return e instanceof FetchError ? e.code + (e.status ? ":" + e.status : "") : "other:" + e.message; } };

const p = await politeGet(base + "/ok");
check("a normal page is fetched", p.body === "<h1>Hello</h1>" && p.type === "text/html");
check("robots.txt is read before the page", hits.indexOf("/robots.txt") >= 0 && hits.indexOf("/robots.txt") < hits.indexOf("/ok"));
check("the bot says who it is", agentSeen.startsWith("ScholarPathBot"));
const n = hits.filter(h => h === "/robots.txt").length;
await politeGet(base + "/ok");
check("robots.txt is cached per site", hits.filter(h => h === "/robots.txt").length === n);
check("a disallowed page is never requested", await code("/secret") === "ROBOTS" && !hits.includes("/secret"));
check("a redirect is followed", (await politeGet(base + "/old")).body === "<h1>Hello</h1>");
check("a redirect into a disallowed path is refused", await code("/to-secret") === "ROBOTS" && !hits.includes("/secret"));
check("a redirect loop stops", await code("/loop") === "HTTP");
check("404 is reported with its status", await code("/gone") === "HTTP:404");
check("a server error is reported", await code("/boom") === "HTTP:500");
check("a pdf is refused", await code("/file.pdf") === "TYPE");
check("a huge page is refused", await code("/big") === "BIG");

srv.close();
console.log(`${total - bad}/${total} passed`);
process.exit(bad ? 1 : 0);
