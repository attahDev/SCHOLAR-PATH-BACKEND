export interface Sender { send(to: string, channel: string, subject: string, body: string): Promise<void> }

export class RecordingSender implements Sender {
  sent: Array<{ to: string; channel: string; subject: string; body: string }> = [];
  async send(to: string, channel: string, subject: string, body: string): Promise<void> { this.sent.push({ to, channel, subject, body }); }
}
