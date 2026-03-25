import 'dotenv/config';
import { prisma } from '../src/config/database';
import { generateApiKey } from '../src/auth/apiKey.service';
import { createAuditLog } from '../src/audit/audit.service';
import { getRedis, connectRedis, disconnectRedis } from '../src/config/redis';
import { als } from '../src/config/als';
import nodemailer from 'nodemailer';

async function seed(): Promise<void> {
  console.log('🌱 Starting seed...');

  // ── Clear existing data ────────────────────────────────────────────────────
  console.log('🧹 Cleaning database (TRUNCATE)...');
  const tables = ['audit_logs', 'email_delivery_logs', 'rate_limit_breaches', 'api_keys', 'users', 'tenants'];
  for (const table of tables) {
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE "${table}" CASCADE;`);
  }

  // ── Create Ethereal email account ──────────────────────────────────────────
  const testAccount = await nodemailer.createTestAccount();
  console.log(`📧 Ethereal account: ${testAccount.user} / ${testAccount.pass}`);

  // ── Tenant 1: Acme Corp ───────────────────────────────────────────────────
  const { raw: acmeRawKey, hash: acmeKeyHash, prefix: acmePrefix } = await generateApiKey();
  const acmeTenant = await prisma.tenant.create({
    data: { name: 'Acme Corp', slug: 'acme-corp' },
  });

  await als.run({ tenantId: acmeTenant.id }, async () => {
    // Create Users & API Key
    const acme = await prisma.tenant.update({
      where: { id: acmeTenant.id },
      data: {
        users: {
          create: [
            { email: 'alice@acme.com', name: 'Alice Owner', role: 'OWNER' },
            { email: 'bob@acme.com', name: 'Bob Member', role: 'MEMBER' },
            { email: 'carol@acme.com', name: 'Carol Member', role: 'MEMBER' },
          ],
        },
        apiKeys: { create: { keyHash: acmeKeyHash, keyPrefix: acmePrefix } },
      },
      include: { users: true, apiKeys: true },
    });

    const acmeOwner = acme.users.find((u) => u.role === 'OWNER')!;
    const acmeMember1 = acme.users.find((u) => u.email === 'bob@acme.com')!;
    const acmeMember2 = acme.users.find((u) => u.email === 'carol@acme.com')!;
    const acmeApiKeyId = acme.apiKeys[0].id;

    // Seed audit chain
    const acmeActions = [
      { action: 'tenant.created', resourceType: 'tenant', resourceId: acme.id, after: { name: 'Acme Corp' } },
      { action: 'user.invite', resourceType: 'user', resourceId: acmeMember1.id, after: { email: 'bob@acme.com' } },
      { action: 'user.invite', resourceType: 'user', resourceId: acmeMember2.id, after: { email: 'carol@acme.com' } },
      { action: 'api_key.rotate', resourceType: 'api_key', resourceId: acmeApiKeyId, after: { keyPrefix: acmePrefix } },
    ];

    for (const entry of acmeActions) {
      await createAuditLog({
        tenantId: acme.id,
        userId: acmeOwner.id,
        apiKeyId: acmeApiKeyId,
        ipAddress: '127.0.0.1',
        ...entry,
      });
      await new Promise((r) => setTimeout(r, 10));
    }

    console.log(`✅ Acme Corp seeded. Key: ${acmeRawKey}`);
  });

  // ── Tenant 2: Globex Industries ───────────────────────────────────────────
  const { raw: globexRawKey, hash: globexKeyHash, prefix: globexPrefix } = await generateApiKey();
  const globexTenant = await prisma.tenant.create({
    data: { name: 'Globex Industries', slug: 'globex-industries' },
  });

  await als.run({ tenantId: globexTenant.id }, async () => {
    const globex = await prisma.tenant.update({
      where: { id: globexTenant.id },
      data: {
        users: {
          create: [
            { email: 'diana@globex.com', name: 'Diana Owner', role: 'OWNER' },
            { email: 'evan@globex.com', name: 'Evan Member', role: 'MEMBER' },
            { email: 'fiona@globex.com', name: 'Fiona Member', role: 'MEMBER' },
          ],
        },
        apiKeys: { create: { keyHash: globexKeyHash, keyPrefix: globexPrefix } },
      },
      include: { users: true, apiKeys: true },
    });

    const globexOwner = globex.users.find((u) => u.role === 'OWNER')!;
    const globexApiKeyId = globex.apiKeys[0].id;

    await createAuditLog({
      tenantId: globex.id,
      userId: globexOwner.id,
      apiKeyId: globexApiKeyId,
      action: 'tenant.created',
      resourceType: 'tenant',
      resourceId: globex.id,
      ipAddress: '127.0.0.1',
      after: { name: 'Globex Industries' },
    });

    console.log(`✅ Globex Industries seeded. Key: ${globexRawKey}`);
  });

  // ── Seed Rate Limit Scenarios in Redis ────────────────────────────────────
  console.log('⚡ Seeding rate limit scenarios...');
  await connectRedis();
  const redis = getRedis();
  const now = Date.now();
  const acmeGlobalKey = `rl:global:${acmeTenant.id}`;
  const pipeline = redis.multi();
  for (let i = 0; i < 950; i++) {
    pipeline.zadd(acmeGlobalKey, now - i * 10, `seed-${i}`);
  }
  await pipeline.exec();

  console.log('\n✅ Seed complete!\n');
}

seed()
  .catch((e) => {
    console.error('❌ Seed failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
    await disconnectRedis();
  });
