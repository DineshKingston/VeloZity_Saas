import { FastifyRequest, FastifyReply } from 'fastify';
import { resolveApiKey } from '../auth/apiKey.service';
import { createError } from './errorHandler';

export async function tenantMiddleware(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const authHeader = request.headers.authorization;
  const xApiKey = request.headers['x-api-key'] as string | undefined;

  let rawKey: string | undefined;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    rawKey = authHeader.replace('Bearer ', '').trim();
  } else if (xApiKey) {
    rawKey = xApiKey;
  }

  if (!rawKey) {
    throw createError('UNAUTHORIZED', 'Missing or invalid API key (use Authorization: Bearer <key> or x-api-key header)', 401);
  }

  const result = await resolveApiKey(rawKey);

  if (!result) {
    throw createError('UNAUTHORIZED', 'Invalid or expired API key', 401);
  }

  const { apiKey } = result;

  // Resolve the calling user's role from the optional X-User-Id header.
  const xUserId = request.headers['x-user-id'] as string | undefined;
  let userId: string | undefined;
  let userRole: 'OWNER' | 'MEMBER' = 'OWNER';

  if (xUserId) {
    const { prisma } = await import('../config/database');
    const user = await prisma.user.findUnique({
      where: { id: xUserId },
      select: { id: true, role: true, tenantId: true, isActive: true },
    });

    // Only accept this user if they belong to the resolved tenant and are active
    if (!user || user.tenantId !== apiKey.tenantId || !user.isActive) {
      throw createError('FORBIDDEN', 'X-User-Id does not belong to this tenant or the user is inactive', 403);
    }

    userId = user.id;
    userRole = user.role;
  }

  request.tenant = {
    id: apiKey.tenantId,
    name: apiKey.tenant.name,
    slug: apiKey.tenant.slug,
    apiKeyId: apiKey.id,
    userId,
    userRole,
  };
}

// Role-based access control middleware factory
export function requireRole(...roles: ('OWNER' | 'MEMBER')[]) {
  return async (request: FastifyRequest, _reply: FastifyReply) => {
    if (!request.tenant.userRole || !roles.includes(request.tenant.userRole)) {
      throw createError(
        'FORBIDDEN',
        `This action requires one of these roles: ${roles.join(', ')}`,
        403,
      );
    }
  };
}

/**
 * Internal API key middleware — protects /health and /metrics.
 */
export async function internalKeyMiddleware(
  request: FastifyRequest,
  _reply: FastifyReply,
): Promise<void> {
  const key = request.headers['x-internal-key'];
  if (!key || key !== process.env.INTERNAL_API_KEY) {
    throw createError('FORBIDDEN', 'Invalid internal API key', 403);
  }
}
