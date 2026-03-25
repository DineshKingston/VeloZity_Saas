import 'dotenv/config';

function requireEnv(key: string): string {
  const val = process.env[key];
  if (!val) throw new Error(`Missing required environment variable: ${key}`);
  return val;
}

export const config = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT || '3000', 10),
  databaseUrl: requireEnv('DATABASE_URL'),
  redisUrl: requireEnv('REDIS_URL'),
  internalApiKey: requireEnv('INTERNAL_API_KEY'),
  argon2Secret: process.env.ARGON2_SECRET || 'default-secret',
  email: {
    host: process.env.SMTP_HOST || 'smtp.ethereal.email',
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.EMAIL_FROM || 'Velozity SaaS <noreply@velozity.io>',
  },
  rateLimit: {
    global: { limit: 1000, windowMs: 60 * 1000 },
    burst: { limit: 50, windowMs: 5 * 1000 },
  },
  apiKeyRotationGracePeriodMs: 15 * 60 * 1000,
} as const;
