import { FastifyRequest, FastifyReply } from 'fastify';
import { getRedis } from '../config/redis';
import { config } from '../config';
import { prisma } from '../config/database';

export interface RateLimitResult {
  allowed: boolean;
  tier: 'global' | 'endpoint' | 'burst';
  limit: number;
  count: number;
  resetInSeconds: number;
}

async function slidingWindowCheck(
  key: string,
  limit: number,
  windowMs: number,
): Promise<{ allowed: boolean; count: number; resetInSeconds: number }> {
  const redis = getRedis();
  const now = Date.now();
  const windowStart = now - windowMs;
  const requestId = `${now}-${Math.random()}`;

  const pipeline = redis.multi();

  // Remove expired entries outside the sliding window
  pipeline.zremrangebyscore(key, 0, windowStart);

  // Add current request (tentatively)
  pipeline.zadd(key, now, requestId);

  // Count requests in the current window
  pipeline.zcard(key);

  // Get the oldest entry timestamp (to compute reset time)
  pipeline.zrange(key, 0, 0, 'WITHSCORES');

  // Set TTL so Redis cleans up automatically
  pipeline.pexpire(key, windowMs * 2);

  const results = await pipeline.exec();

  // zcard result is at index 2
  const count = (results?.[2]?.[1] as number) ?? 0;

  if (count > limit) {
    // Remove the tentative request we added — it's rejected
    await redis.zrem(key, requestId);

    // Reset time = when the oldest entry exits the window
    const oldestEntries = results?.[3]?.[1] as string[];
    const oldestTimestamp = oldestEntries?.[1] ? parseFloat(oldestEntries[1]) : now;
    const resetInMs = windowMs - (now - oldestTimestamp);
    const resetInSeconds = Math.max(1, Math.ceil(resetInMs / 1000));

    return { allowed: false, count, resetInSeconds };
  }

  const resetInSeconds = Math.ceil(windowMs / 1000);
  return { allowed: true, count, resetInSeconds };
}

const endpointLimits: Record<string, { limit: number; windowMs: number }> = {
  'POST /tenants': { limit: 5, windowMs: 60_000 },
  'POST /tenants/:id/users': { limit: 20, windowMs: 60_000 },
  'POST /tenants/:id/api-keys/rotate': { limit: 5, windowMs: 60_000 },
  'GET /audit': { limit: 60, windowMs: 60_000 },
  'GET /audit/verify': { limit: 10, windowMs: 60_000 },
  DEFAULT: { limit: 200, windowMs: 60_000 },
};

function getEndpointKey(method: string, routerPath: string): string {
  return `${method.toUpperCase()} ${routerPath}`;
}

export async function rateLimitMiddleware(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const tenant = request.tenant;
  const now = Math.floor(Date.now() / 1000);

  const endpointKey = getEndpointKey(request.method, (request.routeOptions as any).url || request.url);
  const endpointConfig = endpointLimits[endpointKey] ?? endpointLimits['DEFAULT'];

  // Identify the target (Tenant ID or IP for public routes)
  const targetId = tenant?.id || `ip:${request.ip}`;
  const apiKeyId = tenant?.apiKeyId;

  // Tier 1: Global (per tenant or per IP)
  const globalKey = `rl:global:${targetId}`;
  const globalResult = await slidingWindowCheck(
    globalKey,
    config.rateLimit.global.limit,
    config.rateLimit.global.windowMs,
  );

  reply.header('X-RateLimit-Limit', config.rateLimit.global.limit);
  reply.header('X-RateLimit-Remaining', Math.max(0, config.rateLimit.global.limit - globalResult.count));
  reply.header('X-RateLimit-Reset', now + globalResult.resetInSeconds);

  if (!globalResult.allowed) {
    if (tenant) {
      await logBreach(tenant.id, 'global', endpointKey, config.rateLimit.global.limit, globalResult.count, apiKeyId);
      await checkRateLimitWarning(tenant.id, globalResult.count, config.rateLimit.global.limit);
    }

    reply.status(429).send({
      error: {
        code: 'RATE_LIMIT_EXCEEDED',
        message: 'Global rate limit exceeded',
        details: {
          tier: 'global',
          limit: config.rateLimit.global.limit,
          count: globalResult.count,
          resetInSeconds: globalResult.resetInSeconds,
        },
      },
    });
    return;
  }

  // Tier 2: Endpoint (per tenant/IP per route)
  const epKey = `rl:endpoint:${targetId}:${endpointKey}`;
  const epResult = await slidingWindowCheck(epKey, endpointConfig.limit, endpointConfig.windowMs);

  if (!epResult.allowed) {
    if (tenant) {
      await logBreach(tenant.id, 'endpoint', endpointKey, endpointConfig.limit, epResult.count, apiKeyId);
    }

    reply.status(429).send({
      error: {
        code: 'RATE_LIMIT_EXCEEDED',
        message: 'Endpoint rate limit exceeded',
        details: {
          tier: 'endpoint',
          endpoint: endpointKey,
          limit: endpointConfig.limit,
          count: epResult.count,
          resetInSeconds: epResult.resetInSeconds,
        },
      },
    });
    return;
  }

  // Tier 3: Burst (per API key, only if authenticated)
  if (apiKeyId) {
    const burstKey = `rl:burst:${apiKeyId}`;
    const burstResult = await slidingWindowCheck(
      burstKey,
      config.rateLimit.burst.limit,
      config.rateLimit.burst.windowMs,
    );

    if (!burstResult.allowed) {
      if (tenant) {
        await logBreach(tenant.id, 'burst', endpointKey, config.rateLimit.burst.limit, burstResult.count, apiKeyId);
      }

      reply.status(429).send({
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Burst rate limit exceeded — slow down',
          details: {
            tier: 'burst',
            limit: config.rateLimit.burst.limit,
            count: burstResult.count,
            resetInSeconds: burstResult.resetInSeconds,
          },
        },
      });
      return;
    }
  }

  // ─── Metrics Tracking ───────
  try {
    const redis = getRedis();
    const metricsKey = `metrics:requests:${targetId}`;
    const pipeline = redis.multi();
    pipeline.hincrby(metricsKey, 'total', 1);
    pipeline.hincrby(metricsKey, endpointKey, 1);
    pipeline.expire(metricsKey, 32 * 24 * 60 * 60);
    await pipeline.exec();
  } catch (err) {
  }
}

async function logBreach(
  tenantId: string,
  tier: string,
  endpoint: string,
  limit: number,
  count: number,
  apiKeyId?: string,
): Promise<void> {
  try {
    await prisma.rateLimitBreach.create({
      data: { tenantId, tier, endpoint, limit, count, apiKeyId },
    });
  } catch {
    // Non-critical — don't fail the request over a log write
  }
}

/**
 * Send warning email when tenant is at 80%+ of global limit.
 * Rate: maximum 1 warning email per hour.
 */
async function checkRateLimitWarning(tenantId: string, count: number, limit: number): Promise<void> {
  const threshold = limit * 0.8;
  if (count < threshold) return;

  const redis = getRedis();
  const warningKey = `rl:warning:${tenantId}`;
  const alreadySent = await redis.get(warningKey);
  if (alreadySent) return;

  // Set flag for 1 hour
  await redis.setex(warningKey, 3600, '1');

  // Import here to avoid circular dependency
  const { addEmailJob } = await import('../email/queue/emailQueue');
  const { EmailTemplate } = await import('../email/templates');

  // Get owner email
  const owner = await prisma.user.findFirst({
    where: { tenantId, role: 'OWNER' },
  });
  if (!owner) return;

  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });

  await addEmailJob({
    tenantId,
    template: EmailTemplate.RATE_LIMIT_WARNING,
    to: owner.email,
    data: {
      ownerName: owner.name,
      tenantName: tenant?.name ?? tenantId,
      count,
      limit,
      percentage: Math.round((count / limit) * 100),
    },
  });
}
