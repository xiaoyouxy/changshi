import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { EmailCodePurpose } from '@changshi/shared/schemas';
import nodemailer from 'nodemailer';
import { type Env, env } from '../env.js';

export interface VerificationEmailMessage {
  readonly to: string;
  readonly purpose: EmailCodePurpose;
  readonly code: string;
  readonly expiresInMinutes: number;
}

export type MailerListener = (message: VerificationEmailMessage) => void;

export interface SmtpMailPayload {
  readonly from: string;
  readonly to: string;
  readonly subject: string;
  readonly text: string;
}

export interface SmtpTransportLike {
  sendMail(payload: SmtpMailPayload): Promise<unknown>;
  close?(): void;
}

export type MailerConfig = Pick<
  Env,
  'EMAIL_PROVIDER' | 'RESEND_API_KEY' | 'EMAIL_FROM'
> &
  Partial<
    Pick<Env, 'SMTP_HOST' | 'SMTP_PORT' | 'SMTP_SECURE' | 'SMTP_USER' | 'SMTP_PASS'>
  >;

export interface SendMailOptions {
  readonly config?: MailerConfig;
  readonly fetchImpl?: typeof fetch;
  readonly smtpTransport?: SmtpTransportLike;
}

const listeners = new Set<MailerListener>();

export function registerMailerListener(listener: MailerListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function clearMailerListeners(): void {
  listeners.clear();
}

function formatEmailCopy(message: VerificationEmailMessage): {
  readonly subject: string;
  readonly text: string;
} {
  if (message.purpose === 'reset') {
    return {
      subject: '常识校本重设密码验证码',
      text: `您的重设密码验证码为 ${message.code}，${message.expiresInMinutes} 分钟内有效。如非本人操作请忽略。`,
    };
  }
  return {
    subject: '常识校本注册验证码',
    text: `您的注册验证码为 ${message.code}，${message.expiresInMinutes} 分钟内有效。如非本人操作请忽略。`,
  };
}

export async function sendVerificationEmail(
  message: VerificationEmailMessage,
  options: SendMailOptions = {},
): Promise<void> {
  const config = options.config ?? env;
  for (const listener of listeners) {
    listener(message);
  }

  if (config.EMAIL_PROVIDER === 'console') {
    console.info(
      JSON.stringify({
        event: 'auth.email_code',
        to: message.to,
        purpose: message.purpose,
        code: message.code,
        expiresInMinutes: message.expiresInMinutes,
      }),
    );
    return;
  }

  const { subject, text } = formatEmailCopy(message);

  if (config.EMAIL_PROVIDER === 'smtp') {
    const port = config.SMTP_PORT ?? 465;
    const secure = config.SMTP_SECURE ?? port === 465;
    let transport: SmtpTransportLike;
    if (options.smtpTransport) {
      transport = options.smtpTransport;
    } else {
      const configuredHost = config.SMTP_HOST ?? '';
      let connectHost = configuredHost;
      if (configuredHost.length > 0 && isIP(configuredHost) === 0) {
        try {
          const resolved = await dnsLookup(configuredHost, { family: 4 });
          connectHost = resolved.address;
        } catch {
          connectHost = configuredHost;
        }
      }
      transport = nodemailer.createTransport({
        host: connectHost,
        port,
        secure,
        ...(connectHost !== configuredHost
          ? { tls: { servername: configuredHost } }
          : {}),
        auth: {
          user: config.SMTP_USER,
          pass: config.SMTP_PASS,
        },
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
      });
    }

    try {
      await transport.sendMail({
        from: config.EMAIL_FROM,
        to: message.to,
        subject,
        text,
      });
    } finally {
      transport.close?.();
    }
    return;
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchImpl('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: config.EMAIL_FROM,
      to: [message.to],
      subject,
      text,
    }),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(
      `Resend API request failed with status ${response.status}: ${body}`,
    );
  }
}
