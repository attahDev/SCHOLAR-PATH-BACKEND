import { BrevoSender, parseFrom } from "../src/notify/brevoSender.js";
import { makeSender } from "../src/notify/makeSender.js";
import { RecordingSender } from "../src/notify/sender.js";

let bad = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) bad++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

check("a named sender line is split", same(parseFrom("ScholarPath <hello@x.com>"), { name: "ScholarPath", email: "hello@x.com" }));
check("quotes around the name are dropped", same(parseFrom('"Scholar Path" <a@b.co>'), { name: "Scholar Path", email: "a@b.co" }));
check("a bare address works", same(parseFrom("hello@x.com"), { email: "hello@x.com" }));
check("angle brackets with no name work", same(parseFrom("<hello@x.com>"), { email: "hello@x.com" }));

const real = globalThis.fetch;
let calls: Array<{ url: string; init: any }> = [];
let status = 201, text = "{}";
globalThis.fetch = (async (url: any, init: any) => { calls.push({ url: String(url), init }); return new Response(text, { status }); }) as any;

const s = new BrevoSender("key-1", "ScholarPath <hello@x.com>");
await s.send("ada@example.com", "email", "Hi there", "Body text");
const c = calls[0];
const sent = JSON.parse(c.init.body);
check("posts to the Brevo transactional endpoint", c.url === "https://api.brevo.com/v3/smtp/email" && c.init.method === "POST");
check("authenticates with the api-key header only", c.init.headers["api-key"] === "key-1" && !c.init.headers.authorization);
check("sends the sender, recipient, subject and text", same(sent, { sender: { name: "ScholarPath", email: "hello@x.com" }, to: [{ email: "ada@example.com" }], subject: "Hi there", textContent: "Body text" }), c.init.body);
check("the request can time out", c.init.signal instanceof AbortSignal);

calls = [];
await s.send("ada@example.com", "in_app", "x", "y");
check("in-app messages never reach Brevo", calls.length === 0);
check("an unknown channel is refused", await s.send("a@b.com", "whatsapp", "x", "y").then(() => false, (e: any) => /whatsapp/.test(e.message)));

status = 400; text = '{"code":"invalid_parameter","message":"sender not verified"}';
check("a Brevo error carries its status and reason", await s.send("a@b.com", "email", "x", "y").then(() => false, (e: any) => e.message.startsWith("Brevo 400") && e.message.includes("sender not verified")));
globalThis.fetch = (async () => { throw new Error("socket hang up"); }) as any;
check("a network failure is passed on", await s.send("a@b.com", "email", "x", "y").then(() => false, (e: any) => e.message === "socket hang up"));
globalThis.fetch = real;

const keep = { b: process.env.BREVO_API_KEY, r: process.env.RESEND_API_KEY, f: process.env.EMAIL_FROM };
process.env.BREVO_API_KEY = "k"; process.env.EMAIL_FROM = "ScholarPath <hello@x.com>";
check("makeSender uses Brevo when it is configured", makeSender() instanceof BrevoSender);
delete process.env.BREVO_API_KEY; process.env.RESEND_API_KEY = "old";
check("an old Resend key is ignored", makeSender() instanceof RecordingSender);
delete process.env.RESEND_API_KEY;
check("with nothing configured emails are only recorded", makeSender() instanceof RecordingSender);
process.env.BREVO_API_KEY = "k"; delete process.env.EMAIL_FROM;
check("a key without a sender address is not enough", makeSender() instanceof RecordingSender);
for (const [k, v] of [["BREVO_API_KEY", keep.b], ["RESEND_API_KEY", keep.r], ["EMAIL_FROM", keep.f]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }

console.log(`${total - bad}/${total} passed`);
process.exit(bad ? 1 : 0);
