import { FastifyInstance } from 'fastify';
import { prisma } from '../config/database';
import { tenantMiddleware, requireRole } from '../middleware/tenant';
import { rateLimitMiddleware } from '../rateLimit/rateLimiter';
import { verifyAuditChain } from '../audit/audit.service';
import { createError } from '../middleware/errorHandler';

export async function auditRoutes(app: FastifyInstance): Promise<void> {
  /**
   * GET /audit — Query audit logs with filters + cursor-based pagination
   * Filters: userId, action, resourceType, dateFrom, dateTo, cursor, limit
   */
  app.get(
    '/audit',
    { preHandler: [tenantMiddleware, rateLimitMiddleware, requireRole('OWNER')] },
    async (request, reply) => {

      const query = request.query as {
        userId?: string;
        action?: string;
        resourceType?: string;
        dateFrom?: string;
        dateTo?: string;
        cursor?: string;
        limit?: string;
      };

      const limit = Math.min(parseInt(query.limit || '20', 10), 100);
      const tenantId = request.tenant.id;

      const where: Record<string, unknown> = { tenantId };
      if (query.userId) where.userId = query.userId;
      if (query.action) where.action = query.action;
      if (query.resourceType) where.resourceType = query.resourceType;
      if (query.dateFrom || query.dateTo) {
        where.createdAt = {
          ...(query.dateFrom ? { gte: new Date(query.dateFrom) } : {}),
          ...(query.dateTo ? { lte: new Date(query.dateTo) } : {}),
        };
      }

      // Cursor-based pagination (no offset)
      if (query.cursor) {
        const cursor = await prisma.auditLog.findUnique({ where: { id: query.cursor } });
        if (cursor) {
          where.createdAt = { ...(where.createdAt as object), lt: cursor.createdAt };
        }
      }

      const logs = await prisma.auditLog.findMany({
        where: where as any,
        orderBy: { createdAt: 'desc' },
        take: limit + 1, // fetch one extra to detect if there's a next page
        select: {
          id: true,
          action: true,
          resourceType: true,
          resourceId: true,
          userId: true,
          apiKeyId: true,
          ipAddress: true,
          before: true,
          after: true,
          chainHash: true,
          createdAt: true,
        },
      });

      const hasNextPage = logs.length > limit;
      const items = hasNextPage ? logs.slice(0, limit) : logs;
      const nextCursor = hasNextPage ? items[items.length - 1].id : null;

      return reply.send({
        data: items,
        pagination: {
          limit,
          nextCursor,
          hasNextPage,
        },
      });
    },
  );

  /**
   * GET /audit/verify — Recompute chain and verify integrity
   */
  app.get(
    '/audit/verify',
    { preHandler: [tenantMiddleware, rateLimitMiddleware, requireRole('OWNER')] },
    async (request, reply) => {
      const result = await verifyAuditChain(request.tenant.id);
      return reply.send(result);
    },
  );
}
