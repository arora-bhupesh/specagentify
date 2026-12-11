import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { maskEmail } from '@specagentify/shared';
import type { AppEnv } from '../config/env';

export type EmailMessage = { to: string; subject: string; text: string };

export interface EmailSender {
  readonly provider: 'console' | 'resend';
  send(message: EmailMessage): Promise<void>;
}

export const EMAIL_SENDER = Symbol('EMAIL_SENDER');

export type EmailProvider = 'console' | 'resend' | 'none';

/** `console` outside production and `none` in it, unless set. */
export function emailProvider(config: ConfigService<AppEnv, true>): EmailProvider {
  return (
    config.get('EMAIL_PROVIDER', { infer: true }) ??
    (config.get('NODE_ENV', { infer: true }) === 'production' ? 'none' : 'console')
  );
}

/** Dev: logs that an email would go out. Never logs the body (it holds the link). */
export class ConsoleEmailSender implements EmailSender {
  readonly provider = 'console' as const;
  private readonly logger = new Logger('Email');

  async send(message: EmailMessage): Promise<void> {
    this.logger.log({
      event: 'email.console',
      to: maskEmail(message.to),
      subject: message.subject,
    });
  }
}

const RESEND_URL = 'https://api.resend.com/emails';
const RESEND_TIMEOUT_MS = 10_000;

/** Resend over plain fetch: a fixed host, so not the user-facing SafeHttpClient. */
export class ResendEmailSender implements EmailSender {
  readonly provider = 'resend' as const;

  constructor(
    private readonly apiKey: string,
    private readonly from: string,
  ) {}

  async send(message: EmailMessage): Promise<void> {
    const response = await fetch(RESEND_URL, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        from: this.from,
        to: [message.to],
        subject: message.subject,
        text: message.text,
      }),
      signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
    });
    if (!response.ok) {
      // Status only: the body may echo the address or the message.
      throw new EmailDeliveryError(response.status);
    }
  }
}

export class EmailDeliveryError extends Error {
  constructor(readonly status: number) {
    super(`Email provider answered ${status}`);
    this.name = 'EmailDeliveryError';
  }
}

@Injectable()
export class EmailSenderFactory {
  constructor(
    @Inject(ConfigService) private readonly config: ConfigService<AppEnv, true>,
  ) {}

  create(): EmailSender | null {
    switch (emailProvider(this.config)) {
      case 'resend':
        return new ResendEmailSender(
          this.config.get('RESEND_API_KEY', { infer: true })!,
          this.config.get('EMAIL_FROM', { infer: true })!,
        );
      case 'console':
        return new ConsoleEmailSender();
      default:
        return null;
    }
  }
}

export const emailSenderProvider = {
  provide: EMAIL_SENDER,
  inject: [EmailSenderFactory],
  useFactory: (factory: EmailSenderFactory): EmailSender | null => factory.create(),
};
