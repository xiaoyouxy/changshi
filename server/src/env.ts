import { z } from 'zod';

const DEV_DEFAULT_DATABASE_URL = 'postgres://localhost:5432/changshi_xiaoben';
const DEV_DEFAULT_SESSION_SECRET =
  'dev-session-secret-not-for-production-use-0000';
const DEV_DEFAULT_ACTIVATION_CODE_PEPPER =
  'dev-activation-code-pepper-not-for-production';

const RawEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  APP_ORIGIN: z.string().min(1).default('http://localhost:5173'),
  DATABASE_URL: z.string().optional(),
  SESSION_SECRET: z.string().optional(),
  SESSION_COOKIE_NAME: z.string().min(1).default('cs_session'),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  EMAIL_PROVIDER: z.enum(['console', 'resend', 'smtp']).default('console'),
  RESEND_API_KEY: z.string().default(''),
  EMAIL_FROM: z.string().min(1).default('常识校本 <noreply@example.com>'),
  SMTP_HOST: z.string().default(''),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(465),
  SMTP_SECURE: z.string().optional(),
  SMTP_USER: z.string().default(''),
  SMTP_PASS: z.string().default(''),
  ACTIVATION_CODE_PEPPER: z.string().optional(),
  UNLOCK_PRICE_CNY: z.coerce.number().int().min(1).default(29),
  UNLOCK_STORE_NAME: z.string().min(1).default('常识校本官方店'),
  UNLOCK_STORE_KEYWORD: z.string().min(1).default('常识校本29元永久激活码'),
  SITE_DOMAIN: z.string().min(1).default('localhost'),
});

const EnvSchema = RawEnvSchema.superRefine((data, ctx) => {
  const sessionSecret = data.SESSION_SECRET?.trim() ?? '';
  const pepper = data.ACTIVATION_CODE_PEPPER?.trim() ?? '';
  const databaseUrl = data.DATABASE_URL?.trim() ?? '';
  const resendApiKey = data.RESEND_API_KEY.trim();
  const smtpHost = data.SMTP_HOST.trim();
  const smtpUser = data.SMTP_USER.trim();
  const smtpPass = data.SMTP_PASS.trim();
  const smtpSecureRaw = data.SMTP_SECURE?.trim().toLowerCase() ?? '';

  if (
    smtpSecureRaw.length > 0 &&
    !['true', 'false', '1', '0'].includes(smtpSecureRaw)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['SMTP_SECURE'],
      message: 'SMTP_SECURE must be true or false',
    });
  }

  if (data.EMAIL_PROVIDER === 'resend' && resendApiKey.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['RESEND_API_KEY'],
      message: 'RESEND_API_KEY is required when EMAIL_PROVIDER=resend',
    });
  }

  if (data.EMAIL_PROVIDER === 'smtp') {
    if (smtpHost.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['SMTP_HOST'],
        message: 'SMTP_HOST is required when EMAIL_PROVIDER=smtp',
      });
    }
    if (smtpUser.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['SMTP_USER'],
        message: 'SMTP_USER is required when EMAIL_PROVIDER=smtp',
      });
    }
    if (smtpPass.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['SMTP_PASS'],
        message: 'SMTP_PASS is required when EMAIL_PROVIDER=smtp',
      });
    }
  }

  if (data.NODE_ENV === 'production') {
    if (databaseUrl.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['DATABASE_URL'],
        message: 'DATABASE_URL is required in production',
      });
    }
    if (
      sessionSecret.length < 32 ||
      sessionSecret.startsWith('replace-with')
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['SESSION_SECRET'],
        message:
          'SESSION_SECRET must be at least 32 characters and not a placeholder in production',
      });
    }
    if (pepper.length < 16 || pepper.startsWith('replace-with')) {
      ctx.addIssue({
        code: 'custom',
        path: ['ACTIVATION_CODE_PEPPER'],
        message:
          'ACTIVATION_CODE_PEPPER must be at least 16 characters and not a placeholder in production',
      });
    }
  }
}).transform((data) => ({
  NODE_ENV: data.NODE_ENV,
  PORT: data.PORT,
  APP_ORIGIN: data.APP_ORIGIN,
  DATABASE_URL: data.DATABASE_URL?.trim() || DEV_DEFAULT_DATABASE_URL,
  SESSION_SECRET: data.SESSION_SECRET?.trim() || DEV_DEFAULT_SESSION_SECRET,
  SESSION_COOKIE_NAME: data.SESSION_COOKIE_NAME,
  SESSION_TTL_DAYS: data.SESSION_TTL_DAYS,
  EMAIL_PROVIDER: data.EMAIL_PROVIDER,
  RESEND_API_KEY: data.RESEND_API_KEY.trim(),
  EMAIL_FROM: data.EMAIL_FROM,
  SMTP_HOST: data.SMTP_HOST.trim(),
  SMTP_PORT: data.SMTP_PORT,
  SMTP_SECURE: (() => {
    const raw = data.SMTP_SECURE?.trim().toLowerCase() ?? '';
    if (raw === 'true' || raw === '1') {
      return true;
    }
    if (raw === 'false' || raw === '0') {
      return false;
    }
    return data.SMTP_PORT === 465;
  })(),
  SMTP_USER: data.SMTP_USER.trim(),
  SMTP_PASS: data.SMTP_PASS.trim(),
  ACTIVATION_CODE_PEPPER:
    data.ACTIVATION_CODE_PEPPER?.trim() || DEV_DEFAULT_ACTIVATION_CODE_PEPPER,
  UNLOCK_PRICE_CNY: data.UNLOCK_PRICE_CNY,
  UNLOCK_STORE_NAME: data.UNLOCK_STORE_NAME,
  UNLOCK_STORE_KEYWORD: data.UNLOCK_STORE_KEYWORD,
  SITE_DOMAIN: data.SITE_DOMAIN,
}));

export type Env = z.infer<typeof EnvSchema>;

export function parseEnv(input: NodeJS.ProcessEnv = process.env): Env {
  return EnvSchema.parse(input);
}

export const env: Env = parseEnv();
