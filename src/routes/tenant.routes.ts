import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../config/database';
import { generateApiKey } from '../auth/apiKey.service';
import { tenantMiddleware, requireRole } from '../middleware/tenant';
import { rateLimitMiddleware } from '../rateLimit/rateLimiter';
import { createAuditLog } from '../audit/audit.service';
import { addEmailJob } from '../email/queue/emailQueue';
import { EmailTemplate } from '../email/templates';
import { createError } from '../middleware/errorHandler';

const CreateTenantSchema = z.object({
  name: z.string().min(2).max(100),
  slug: z.string().min(2).max(50).regex(/^[a-z0-9-]+$/),
  ownerEmail: z.string().email(),
  ownerName: z.string().min(2).max(100),
});

const InviteUserSchema = z.object({
  email: z.string().email(),
  name: z.string().min(2).max(100),
  role: z.enum(['OWNER', 'MEMBER']).default('MEMBER'),
});

export async function tenantRoutes(app: FastifyInstance): Promise<void> {
  /**
   * POST /tenants — Create a new tenant with an owner
   * Does NOT require auth (public onboarding endpoint)
   */
  app.post('/tenants', { preHandler: [rateLimitMiddleware] }, async (request, reply) => {
    const body = CreateTenantSchema.safeParse(request.body);
    if (!body.success) {
      throw createError('VALIDATION_ERROR', 'Invalid request body', 400, body.error.flatten());
    }

    const { name, slug, ownerEmail, ownerName } = body.data;

    const existing = await prisma.tenant.findUnique({ where: { slug } });
    if (existing) {
      throw createError('CONFLICT', `Slug "${slug}" is already taken`, 409);
    }

    const { raw: rawKey, hash: keyHash, prefix } = await generateApiKey();

    const tenant = await prisma.tenant.create({
      data: {
        name,
        slug,
        users: {
          create: { email: ownerEmail, name: ownerName, role: 'OWNER' },
        },
        apiKeys: {
          create: { keyHash, keyPrefix: prefix },
        },
      },
      include: {
        users: true,
        apiKeys: { select: { id: true, keyPrefix: true, createdAt: true } },
      },
    });

    // Audit log (genesis — no previous hash)
    await createAuditLog({
      tenantId: tenant.id,
      userId: tenant.users[0].id,
      action: 'tenant.created',
      resourceType: 'tenant',
      resourceId: tenant.id,
      ipAddress: request.ip,
      after: { name, slug, ownerEmail },
    });

    return reply.status(201).send({
      tenant: {
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
        createdAt: tenant.createdAt,
      },
      owner: tenant.users[0],
      apiKey: {
        raw: rawKey, // Shown ONLY ONCE
        prefix,
        message: 'Save this API key — it will never be shown again.',
      },
    });
  });

  /**
   * POST /tenants/:id/users — Invite a user to the tenant
   * Requires: auth, OWNER role
   */
  app.post(
    '/tenants/:id/users',
    { preHandler: [tenantMiddleware, requireRole('OWNER'), rateLimitMiddleware] },
    async (request, reply) => {
      const { id: tenantId } = request.params as { id: string };

      if (request.tenant.id !== tenantId) {
        throw createError('FORBIDDEN', 'You can only manage users in your own tenant', 403);
      }

      const body = InviteUserSchema.safeParse(request.body);
      if (!body.success) {
        throw createError('VALIDATION_ERROR', 'Invalid request body', 400, body.error.flatten());
      }

      const { email, name, role } = body.data;

      // ONLY ONE OWNER per tenant (enforced)
      if (role === 'OWNER') {
        const existingOwner = await prisma.user.findFirst({
          where: { tenantId, role: 'OWNER' },
        });
        if (existingOwner) {
          throw createError('CONFLICT', 'A tenant can only have one OWNER', 409);
        }
      }

      const existing = await prisma.user.findUnique({
        where: { tenantId_email: { tenantId, email } },
      });
      if (existing) {
        throw createError('CONFLICT', `User with email ${email} already exists in this tenant`, 409);
      }

      const user = await prisma.user.create({
        data: { tenantId, email, name, role },
      });

      const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });

      await createAuditLog({
        tenantId,
        userId: request.tenant.userId,
        apiKeyId: request.tenant.apiKeyId,
        ipAddress: request.ip,
        action: 'user.invite',
        resourceType: 'user',
        resourceId: user.id,
        after: { email, name, role },
      });

      // Queue invitation email
      await addEmailJob({
        tenantId,
        template: EmailTemplate.USER_INVITED,
        to: email,
        data: { userName: name, tenantName: tenant?.name ?? tenantId, role },
      });

      return reply.status(201).send({ user });
    },
  );

  /**
   * GET /tenants/:id/users — List users (OWNER + MEMBER can read)
   */
  app.get(
    '/tenants/:id/users',
    { preHandler: [tenantMiddleware, rateLimitMiddleware] },
    async (request, reply) => {
      const { id: tenantId } = request.params as { id: string };

      if (request.tenant.id !== tenantId) {
        throw createError('FORBIDDEN', 'Access denied', 403);
      }

      const users = await prisma.user.findMany({
        where: { tenantId },
        select: { id: true, email: true, name: true, role: true, isActive: true, createdAt: true },
      });

      return reply.send({ users });
    },
  );

  /**
   * POST /tenants/:id/api-keys/rotate — Rotate API key (OWNER only)
   * Old key stays valid for 15 minutes.
   */
  app.post(
    '/tenants/:id/api-keys/rotate',
    { preHandler: [tenantMiddleware, requireRole('OWNER'), rateLimitMiddleware] },
    async (request, reply) => {
      const { id: tenantId } = request.params as { id: string };

      if (request.tenant.id !== tenantId) {
        throw createError('FORBIDDEN', 'Access denied', 403);
      }

      const apiKey = await prisma.apiKey.findFirst({
        where: { tenantId, isActive: true },
      });

      if (!apiKey) {
        throw createError('NOT_FOUND', 'No active API key found', 404);
      }

      const { raw: rawKey, hash: newKeyHash, prefix } = await generateApiKey();
      const graceExpiry = new Date(Date.now() + 15 * 60 * 1000);

      const updated = await prisma.apiKey.update({
        where: { id: apiKey.id },
        data: {
          keyHash: newKeyHash,
          keyPrefix: prefix,
          previousKeyHash: apiKey.keyHash,
          previousKeyExpiresAt: graceExpiry,
        },
      });

      const owner = await prisma.user.findFirst({
        where: { tenantId, role: 'OWNER' },
      });
      const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });

      await createAuditLog({
        tenantId,
        userId: request.tenant.userId,
        apiKeyId: request.tenant.apiKeyId,
        ipAddress: request.ip,
        action: 'api_key.rotate',
        resourceType: 'api_key',
        resourceId: apiKey.id,
        before: { keyPrefix: apiKey.keyPrefix },
        after: { keyPrefix: prefix, previousKeyExpiresAt: graceExpiry.toISOString() },
      });

      // Queue rotation notification email
      if (owner) {
        await addEmailJob({
          tenantId,
          template: EmailTemplate.API_KEY_ROTATED,
          to: owner.email,
          data: {
            ownerName: owner.name,
            tenantName: tenant?.name ?? tenantId,
            rotatedAt: new Date().toISOString(),
          },
        });
      }

      return reply.send({
        apiKey: {
          raw: rawKey, // Shown ONLY ONCE
          prefix,
          previousKeyExpiresAt: graceExpiry.toISOString(),
          message: 'Save this API key — it will never be shown again. Old key expires in 15 minutes.',
        },
      });
    },
  );
}
