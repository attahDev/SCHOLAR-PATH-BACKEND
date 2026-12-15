import type { Sender } from "./sender.js";

export function parseFrom(v: string): { name?: string; email: string } {
  const m = v.match(/^\s*(.*?)\s*<\s*([^>]+?)\s*>\s*$/);
  if (!m) return { email: v.trim() };
  const name = m[1].replace(/^"|"$/g, "").trim();
  return name ? { name, email: m[2] } : { email: m[2] };
}

export class BrevoSender implements Sender {
  private from: { name?: string; email: string };

  constructor(private apiKey: string, from: string) { this.from = parseFrom(from); }

  async send(to: string, channel: string, subject: string, body: string): Promise<void> {
    if (channel === "in_app") return;
    if (channel !== "email") throw new Error(`No sender configured for channel "${channel}"`);
    const res = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": this.apiKey, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ sender: this.from, to: [{ email: to }], subject, textContent: body }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`Brevo ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
}
