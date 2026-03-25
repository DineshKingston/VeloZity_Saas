import * as argon2 from 'argon2';
import { nanoid } from 'nanoid';
import { prisma } from '../config/database';
import { config } from '../config';

const ARGON2_OPTIONS: argon2.Options & { raw?: false } = {
  type: argon2.argon2id,
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 4,
  secret: Buffer.from(config.argon2Secret),
};

// Generate a new API key (raw) and return its hash and prefix.
export async function generateApiKey(): Promise<{ raw: string; hash: string; prefix: string }> {
  const raw = `vk_${nanoid(40)}`;
  const hash = await argon2.hash(raw, ARGON2_OPTIONS);
  const prefix = raw.substring(0, 8);
  return { raw, hash, prefix };
}

// Verify a raw API key against a stored hash.
export async function verifyApiKey(raw: string, hash: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, raw, { secret: Buffer.from(config.argon2Secret) });
  } catch {
    return false;
  }
}

// Resolve tenant from a raw API key. Checks current key first, then previous key (if within grace period).
export async function resolveApiKey(rawKey: string) {
  const apiKeys = await prisma.apiKey.findMany({
    where: { isActive: true },
    include: { tenant: true },
  });

  for (const apiKey of apiKeys) {
    // Check current key
    const currentMatch = await verifyApiKey(rawKey, apiKey.keyHash);
    if (currentMatch) {
      return { apiKey, isRotated: false };
    }

    // Check previous key (rotation grace period)
    if (
      apiKey.previousKeyHash &&
      apiKey.previousKeyExpiresAt &&
      apiKey.previousKeyExpiresAt > new Date()
    ) {
      const prevMatch = await verifyApiKey(rawKey, apiKey.previousKeyHash);
      if (prevMatch) {
        return { apiKey, isRotated: true };
      }
    }
  }

  return null;
}
