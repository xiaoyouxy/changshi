import type { EmailCodePurpose } from '@changshi/shared/schemas';
import { type Env, env } from '../env.js';

export interface VerificationEmailMessage {
  readonly to: string;
  readonly purpose: EmailCodePurpose;
  readonly code: string;
  readonly expiresInMinutes: number;
}

export type MailerListener = (message: VerificationEmailMessage) => void;

export interface SendMailOptions {
  readonly config?: Pick<Env, 'EMAIL_PROVIDER' | 'RESEND_API_KEY' | 'EMAIL_FROM'>;
  readonly fetchImpl?: typeof fetch;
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

  const fetchImpl = options.fetchImpl ?? fetch;
  const { subject, text } = formatEmailCopy(message);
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
