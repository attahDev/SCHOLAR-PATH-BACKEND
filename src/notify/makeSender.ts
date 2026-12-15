import { RecordingSender, type Sender } from "./sender.js";
import { BrevoSender } from "./brevoSender.js";

export function makeSender(): Sender {
  if (process.env.BREVO_API_KEY && process.env.EMAIL_FROM) return new BrevoSender(process.env.BREVO_API_KEY, process.env.EMAIL_FROM);
  console.warn("BREVO_API_KEY/EMAIL_FROM not set: emails are NOT being delivered");
  return new RecordingSender();
}
