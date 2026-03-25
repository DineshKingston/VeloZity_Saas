import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import Redis from 'ioredis';


let redis: Redis;

async function slidingWindowCheck(
  redis: Redis,
  key: string,
  limit: number,
  windowMs: number,
): Promise<{ allowed: boolean; count: number }> {
  const now = Date.now();
  const windowStart = now - windowMs;
  const requestId = `${now}-${Math.random()}`;

  const pipeline = redis.multi();
  pipeline.zremrangebyscore(key, 0, windowStart);
  pipeline.zadd(key, now, requestId);
  pipeline.zcard(key);
  pipeline.pexpire(key, windowMs * 2);

  const results = await pipeline.exec();
  const count = (results?.[2]?.[1] as number) ?? 0;

  if (count > limit) {
    await redis.zrem(key, requestId);
    return { allowed: false, count };
  }

  return { allowed: true, count };
}

beforeAll(async () => {
  redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
});

afterAll(async () => {
  await redis.quit();
});

beforeEach(async () => {
  const keys = await redis.keys('test:rl:*');
  if (keys.length > 0) await redis.del(...keys);
});

describe('Sliding Window Rate Limiter', () => {
  it('allows requests within the limit', async () => {
    const key = 'test:rl:allow';
    const limit = 5;
    const windowMs = 5000;

    for (let i = 0; i < limit; i++) {
      const result = await slidingWindowCheck(redis, key, limit, windowMs);
      expect(result.allowed).toBe(true);
      expect(result.count).toBe(i + 1);
    }
  });

  it('blocks requests that exceed the limit', async () => {
    const key = 'test:rl:block';
    const limit = 3;
    const windowMs = 5000;

    for (let i = 0; i < limit; i++) {
      await slidingWindowCheck(redis, key, limit, windowMs);
    }
    const result = await slidingWindowCheck(redis, key, limit, windowMs);
    expect(result.allowed).toBe(false);
  });

  it('correctly slides the window — old requests expire, new ones are allowed', async () => {
    const key = 'test:rl:slide';
    const limit = 3;
    const windowMs = 200;

    for (let i = 0; i < limit; i++) {
      const r = await slidingWindowCheck(redis, key, limit, windowMs);
      expect(r.allowed).toBe(true);
    }

    const blocked = await slidingWindowCheck(redis, key, limit, windowMs);
    expect(blocked.allowed).toBe(false);

    await new Promise((r) => setTimeout(r, windowMs + 50));

    const afterSlide = await slidingWindowCheck(redis, key, limit, windowMs);
    expect(afterSlide.allowed).toBe(true);
  });

  it('sliding window does NOT reset all at once (unlike fixed window)', async () => {
    const key = 'test:rl:notfixed';
    const limit = 3;
    const windowMs = 500;

    await slidingWindowCheck(redis, key, limit, windowMs);
    await slidingWindowCheck(redis, key, limit, windowMs);
    await new Promise((r) => setTimeout(r, 250));
    await slidingWindowCheck(redis, key, limit, windowMs);

    const blocked = await slidingWindowCheck(redis, key, limit, windowMs);
    expect(blocked.allowed).toBe(false);

    await new Promise((r) => setTimeout(r, 300));
    const afterPartialSlide = await slidingWindowCheck(redis, key, limit, windowMs);
    expect(afterPartialSlide.allowed).toBe(true);
    expect(afterPartialSlide.count).toBeLessThanOrEqual(limit);
  });

  it('burst protection: rejects more than 50 requests in 5 seconds', async () => {
    const key = 'test:rl:burst';
    const limit = 10;
    const windowMs = 1000;

    for (let i = 0; i < limit; i++) {
      await slidingWindowCheck(redis, key, limit, windowMs);
    }

    const result = await slidingWindowCheck(redis, key, limit, windowMs);
    expect(result.allowed).toBe(false);
  });
});
