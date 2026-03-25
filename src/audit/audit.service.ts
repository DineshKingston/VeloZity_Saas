import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database';

export interface AuditEntry {
  tenantId: string;
  userId?: string;
  apiKeyId?: string;
  action: string;
  resourceType: string;
  resourceId?: string;
  ipAddress?: string;
  before?: unknown;
  after?: unknown;
}

/**
 * Get the most recent chain hash for a tenant.
 * Returns '0' (genesis hash) if no prior entries exist.
 */
async function getLastChainHash(tenantId: string): Promise<string> {
  const lastEntry = await prisma.auditLog.findFirst({
    where: { tenantId },
    orderBy: { createdAt: 'desc' },
    select: { chainHash: true },
  });
  return lastEntry?.chainHash ?? '0';
}

/**
 * Deterministic JSON serialiser — sorts object keys recursively.
 * This ensures the same JSON string regardless of key insertion order,
 * which is critical since Postgres may return JSON with different key order.
 */

function deterministicStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object' || Array.isArray(value)) return JSON.stringify(value);

  const sorted = Object.keys(value as Record<string, unknown>)
    .sort()
    .reduce((acc: Record<string, unknown>, key) => {
      acc[key] = (value as Record<string, unknown>)[key];
      return acc;
    }, {});

  return (
    '{' +
    Object.keys(sorted)
      .map((k) => `${JSON.stringify(k)}:${deterministicStringify(sorted[k])}`)
      .join(',') +
    '}'
  );
}

/**
 * Build the canonical content object used for hashing.
 * Field order is fixed; all optionals are normalised to null.
 * The createdAt is always converted to ISO string.
 */
function buildCanonical(
  entry: Omit<AuditEntry, 'tenantId'> & { tenantId: string; createdAt: string | Date },
): string {
  const obj = {
    tenantId: entry.tenantId,
    userId: entry.userId ?? null,
    apiKeyId: entry.apiKeyId ?? null,
    action: entry.action,
    resourceType: entry.resourceType,
    resourceId: entry.resourceId ?? null,
    ipAddress: entry.ipAddress ?? null,
    before: entry.before !== undefined && entry.before !== null ? entry.before : null,
    after: entry.after !== undefined && entry.after !== null ? entry.after : null,
    createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : entry.createdAt.toISOString(),
  };

  return (
    `{"tenantId":${JSON.stringify(obj.tenantId)},` +
    `"userId":${JSON.stringify(obj.userId)},` +
    `"apiKeyId":${JSON.stringify(obj.apiKeyId)},` +
    `"action":${JSON.stringify(obj.action)},` +
    `"resourceType":${JSON.stringify(obj.resourceType)},` +
    `"resourceId":${JSON.stringify(obj.resourceId)},` +
    `"ipAddress":${JSON.stringify(obj.ipAddress)},` +
    `"before":${deterministicStringify(obj.before)},` +
    `"after":${deterministicStringify(obj.after)},` +
    `"createdAt":${JSON.stringify(obj.createdAt)}}`
  );
}

export function computeChainHash(
  entry: Omit<AuditEntry, 'tenantId'> & { tenantId: string; createdAt: string | Date },
  prevHash: string,
): string {
  const canonical = buildCanonical(entry);
  return createHash('sha256').update(canonical + prevHash).digest('hex');
}

// Create a tamper-evident audit log entry with chain hash.
export async function createAuditLog(entry: AuditEntry): Promise<void> {
  const createdAt = new Date();
  createdAt.setMilliseconds(0);

  const prevHash = await getLastChainHash(entry.tenantId);
  const chainHash = computeChainHash({ ...entry, createdAt }, prevHash);

  await prisma.auditLog.create({
    data: {
      tenantId: entry.tenantId,
      userId: entry.userId,
      apiKeyId: entry.apiKeyId,
      action: entry.action,
      resourceType: entry.resourceType,
      resourceId: entry.resourceId,
      ipAddress: entry.ipAddress,
      before: entry.before !== undefined ? (entry.before as Prisma.InputJsonValue) : undefined,
      after: entry.after !== undefined ? (entry.after as Prisma.InputJsonValue) : undefined,
      chainHash,
      createdAt,
    },
  });
}

export interface VerifyResult {
  intact: boolean;
  totalEntries: number;
  tamperedEntryId?: string;
  message: string;
}

export async function verifyAuditChain(tenantId: string): Promise<VerifyResult> {
  const logs = await prisma.auditLog.findMany({
    where: { tenantId },
    orderBy: { createdAt: 'asc' },
  });

  if (logs.length === 0) {
    return { intact: true, totalEntries: 0, message: 'No audit entries found — chain is empty.' };
  }

  let prevHash = '0';

  for (const log of logs) {
    const expectedHash = computeChainHash(
      {
        tenantId: log.tenantId,
        userId: log.userId ?? undefined,
        apiKeyId: log.apiKeyId ?? undefined,
        action: log.action,
        resourceType: log.resourceType,
        resourceId: log.resourceId ?? undefined,
        ipAddress: log.ipAddress ?? undefined,
        before: log.before ?? undefined,
        after: log.after ?? undefined,
        createdAt: log.createdAt,
      },
      prevHash,
    );

    if (expectedHash !== log.chainHash) {
      return {
        intact: false,
        totalEntries: logs.length,
        tamperedEntryId: log.id,
        message: `Audit chain is TAMPERED. Entry ${log.id} hash mismatch.`,
      };
    }

    prevHash = log.chainHash;
  }

  return {
    intact: true,
    totalEntries: logs.length,
    message: `Audit chain verified — all ${logs.length} entries are intact.`,
  };
}
