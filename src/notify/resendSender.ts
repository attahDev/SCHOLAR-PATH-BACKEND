import type { Sender } from "./sender.js";

/** Email delivery via Resend. Env: RESEND_API_KEY, EMAIL_FROM (e.g. "ScholarPath <alerts@yourdomain.com>").
 *  in_app notifications live in the database already, so there is nothing to deliver.
 *  WhatsApp needs a Business API sender -- until one exists this throws so the notification is
 *  recorded as skipped instead of being falsely marked sent. */
export class ResendSender implements Sender {
  constructor(private apiKey: string, private from: string) {}
  async send(to: string, channel: string, subject: string, body: string): Promise<void> {
    if (channel === "in_app") return;
    if (channel !== "email") throw new Error(`No sender configured for channel "${channel}"`);
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ from: this.from, to, subject, text: body }),
    });
    if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
}
