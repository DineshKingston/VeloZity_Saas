import { FastifyInstance } from 'fastify';
import { prisma } from '../config/database';
import { getRedis, pingRedis } from '../config/redis';
import { internalKeyMiddleware } from '../middleware/tenant';
import { getEmailQueue } from '../email/queue/emailQueue';

interface ResponseEntry {
  ts: number;
  ms: number;
}

const RESPONSE_TIME_WINDOW_MS = 60_000;
const responseTimeLog: ResponseEntry[] = [];

export function recordResponseTime(ms: number): void {
  const now = Date.now();
  responseTimeLog.push({ ts: now, ms });

  const cutoff = now - RESPONSE_TIME_WINDOW_MS;
  while (responseTimeLog.length > 0 && responseTimeLog[0].ts < cutoff) {
    responseTimeLog.shift();
  }
}

function getAvgResponseTime(): number {
  if (responseTimeLog.length === 0) return 0;
  const sum = responseTimeLog.reduce((acc, e) => acc + e.ms, 0);
  return Math.round(sum / responseTimeLog.length);
}

export async function healthRoutes(app: FastifyInstance): Promise<void> {
  /**
   * GET /health — System health check
   * Protected by internal API key (x-internal-key header)
   */
  app.get('/health', { preHandler: [internalKeyMiddleware] }, async (_request, reply) => {
    // DB check
    let dbOk = false;
    try {
      await prisma.$queryRaw`SELECT 1`;
      dbOk = true;
    } catch {}

    // Redis check
    const redisOk = await pingRedis();

    // Queue depth
    let queueDepth = { pending: 0, failed: 0 };
    try {
      const queue = getEmailQueue();
      const [waiting, failed] = await Promise.all([
        queue.getWaitingCount(),
        queue.getFailedCount(),
      ]);
      queueDepth = { pending: waiting, failed };
    } catch {}

    const healthy = dbOk && redisOk;

    return reply.status(healthy ? 200 : 503).send({
      status: healthy ? 'healthy' : 'degraded',
      timestamp: new Date().toISOString(),
      services: {
        api: 'up',
        database: dbOk ? 'up' : 'down',
        redis: redisOk ? 'up' : 'down',
      },
      queue: queueDepth,
      avgResponseTimeMs: getAvgResponseTime(),
    });
  });

  /**
   * GET /metrics — Per-tenant usage stats for the current billing period
   * Protected by internal API key (x-internal-key header)
   */
  app.get('/metrics', { preHandler: [internalKeyMiddleware] }, async (_request, reply) => {
    const periodStart = new Date();
    periodStart.setDate(1); // Start of current month
    periodStart.setHours(0, 0, 0, 0);

    const tenants = await prisma.tenant.findMany({
      select: { id: true, name: true, slug: true },
    });

    const metrics = await Promise.all(
      tenants.map(async (tenant) => {
        let breaches: Array<{ endpoint?: string | null }> = [];
        let emailLogs: Array<{ status: string }> = [];

        try {
          [breaches, emailLogs] = await Promise.all([
            prisma.rateLimitBreach.findMany({
              where: { tenantId: tenant.id, createdAt: { gte: periodStart } },
              select: { endpoint: true },
            }),
            prisma.emailDeliveryLog.findMany({
              where: { tenantId: tenant.id, createdAt: { gte: periodStart } },
              select: { status: true },
            }),
          ]);
        } catch (error) {
          console.error(`Error fetching metrics for tenant ${tenant.id}:`, error);
        }

        // Group breaches by endpoint
        const byEndpoint: Record<string, number> = {};
        for (const breach of breaches) {
          const ep = breach.endpoint ?? 'unknown';
          byEndpoint[ep] = (byEndpoint[ep] ?? 0) + 1;
        }

        const totalSent = emailLogs.filter((e) => e.status === 'SENT').length;
        const emailSuccessRate =
          emailLogs.length > 0 ? Math.round((totalSent / emailLogs.length) * 100) : 100;

        // Fetch request metrics from Redis
        const redis = getRedis();
        const metricsKey = `metrics:requests:${tenant.id}`;
        const redisMetrics = await redis.hgetall(metricsKey);

        const totalRequests = parseInt(redisMetrics.total || '0', 10);
        const requestsByEndpoint = { ...redisMetrics };
        delete (requestsByEndpoint as any).total;

        return {
          tenantId: tenant.id,
          tenantName: tenant.name,
          slug: tenant.slug,
          billingPeriodStart: periodStart.toISOString(),
          totalRequests,
          requestsByEndpoint,
          rateLimitBreaches: breaches.length,
          breachesByEndpoint: byEndpoint,
          email: {
            total: emailLogs.length,
            sent: totalSent,
            successRate: emailSuccessRate,
          },
        };

      }),
    );

    return reply.send({ metrics, generatedAt: new Date().toISOString() });
  });
}
