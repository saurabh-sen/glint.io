import { randomUUID } from "node:crypto";
import type { DevEmail } from "@glint/shared";

export type OutgoingEmail = { to: string; template: string; subject: string; text: string; links: string[] };

/** Transactional email. Placeholder: console + in-memory outbox. Later: Resend / Brevo. */
export interface Mailer {
  send(email: OutgoingEmail): Promise<void>;
  /** Only placeholder mailers keep an outbox (served at GET /api/dev/outbox). */
  outbox?(): DevEmail[];
}

export class ConsoleMailer implements Mailer {
  private sent: DevEmail[] = [];
  constructor(
    private readonly log = true,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async send(email: OutgoingEmail) {
    const entry: DevEmail = {
      id: randomUUID(),
      to: email.to,
      template: email.template,
      subject: email.subject,
      links: email.links,
      createdAt: this.now().toISOString(),
    };
    this.sent.push(entry);
    if (this.sent.length > 500) this.sent.shift();
    if (this.log) console.log(`[mail] to=${email.to} template=${email.template} subject="${email.subject}"\n${email.text}\n`);
  }

  /** Newest first. */
  outbox() {
    return [...this.sent].reverse();
  }
}
