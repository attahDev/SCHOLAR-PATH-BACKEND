/** Pluggable delivery. Real providers (SES/Sendgrid, WhatsApp Business API) implement this later. */
export interface Sender { send(to: string, channel: string, subject: string, body: string): Promise<void> }

/** Default sender for tests/dev: records what would have been sent instead of calling a real provider. */
export class RecordingSender implements Sender {
  sent: Array<{ to: string; channel: string; subject: string; body: string }> = [];
  async send(to: string, channel: string, subject: string, body: string): Promise<void> { this.sent.push({ to, channel, subject, body }); }
}
