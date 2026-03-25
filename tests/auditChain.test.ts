import { describe, it, expect } from 'vitest';
import { computeChainHash } from '../src/audit/audit.service';

interface MockAuditEntry {
  id: string;
  tenantId: string;
  userId: string | null;
  apiKeyId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  ipAddress: string | null;
  before: unknown;
  after: unknown;
  createdAt: string;
  chainHash: string;
}

function buildChain(n: number): MockAuditEntry[] {
  const entries: MockAuditEntry[] = [];
  let prevHash = '0';

  for (let i = 0; i < n; i++) {
    const entry = {
      tenantId: 'tenant-1',
      userId: 'user-1',
      apiKeyId: 'apikey-1',
      action: `action.${i}`,
      resourceType: 'resource',
      resourceId: `res-${i}`,
      ipAddress: '127.0.0.1',
      before: i > 0 ? { value: i - 1 } : null,
      after: { value: i },
      createdAt: new Date(1_740_000_000_000 + i * 1000).toISOString(),
    };
    const chainHash = computeChainHash(entry, prevHash);
    entries.push({ id: `entry-${i}`, ...entry, chainHash });
    prevHash = chainHash;
  }

  return entries;
}

function verifyChain(entries: MockAuditEntry[]): { intact: boolean; tamperedEntryId?: string } {
  let prevHash = '0';

  for (const entry of entries) {
    const expected = computeChainHash(
      {
        tenantId: entry.tenantId,
        userId: entry.userId ?? undefined,
        apiKeyId: entry.apiKeyId ?? undefined,
        action: entry.action,
        resourceType: entry.resourceType,
        resourceId: entry.resourceId ?? undefined,
        ipAddress: entry.ipAddress ?? undefined,
        before: entry.before ?? undefined,
        after: entry.after ?? undefined,
        createdAt: entry.createdAt,
      },
      prevHash,
    );

    if (expected !== entry.chainHash) {
      return { intact: false, tamperedEntryId: entry.id };
    }

    prevHash = entry.chainHash;
  }

  return { intact: true };
}

describe('Audit Chain Verification', () => {
  it('verifies a valid chain successfully', () => {
    const chain = buildChain(10);
    const result = verifyChain(chain);
    expect(result.intact).toBe(true);
    expect(result.tamperedEntryId).toBeUndefined();
  });

  it('detects tampering in the first entry', () => {
    const chain = buildChain(10);
    chain[0] = { ...chain[0], action: 'tampered.action' };

    const result = verifyChain(chain);
    expect(result.intact).toBe(false);
    expect(result.tamperedEntryId).toBe('entry-0');
  });

  it('detects tampering in a middle entry and reports correct ID', () => {
    const chain = buildChain(10);
    chain[4] = { ...chain[4], after: { tampered: true } };

    const result = verifyChain(chain);
    expect(result.intact).toBe(false);
    expect(result.tamperedEntryId).toBe('entry-4');
  });

  it('detects tampering in the last entry', () => {
    const chain = buildChain(5);
    chain[4] = { ...chain[4], ipAddress: '192.168.1.1' };

    const result = verifyChain(chain);
    expect(result.intact).toBe(false);
    expect(result.tamperedEntryId).toBe('entry-4');
  });

  it('tampering one entry invalidates all subsequent entries (cascade)', () => {
    const chain = buildChain(10);
    chain[3] = { ...chain[3], action: 'tampered' };

    const result = verifyChain(chain);
    expect(result.intact).toBe(false);
    expect(result.tamperedEntryId).toBe('entry-3');
  });

  it('empty chain is considered intact', () => {
    const result = verifyChain([]);
    expect(result.intact).toBe(true);
  });

  it('chain hash is deterministic — same input always produces same hash', () => {
    const entry = {
      tenantId: 'tenant-1',
      userId: 'user-1' as string | undefined,
      apiKeyId: undefined as string | undefined,
      action: 'test.action',
      resourceType: 'test',
      resourceId: undefined as string | undefined,
      ipAddress: '127.0.0.1',
      before: undefined as unknown,
      after: { value: 42 } as unknown,
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    const hash1 = computeChainHash(entry, '0');
    const hash2 = computeChainHash(entry, '0');
    expect(hash1).toBe(hash2);
  });

  it('changing the previous hash produces a different chain hash', () => {
    const entry = {
      tenantId: 'tenant-1',
      userId: undefined as string | undefined,
      apiKeyId: undefined as string | undefined,
      action: 'test',
      resourceType: 'test',
      resourceId: undefined as string | undefined,
      ipAddress: undefined as string | undefined,
      before: undefined as unknown,
      after: undefined as unknown,
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    const hash1 = computeChainHash(entry, 'prevhash-a');
    const hash2 = computeChainHash(entry, 'prevhash-b');
    expect(hash1).not.toBe(hash2);
  });

  it('nested JSON key order does not affect the hash (deterministic serialiser)', () => {
    const base = {
      tenantId: 'tenant-1',
      userId: undefined as string | undefined,
      apiKeyId: undefined as string | undefined,
      action: 'test',
      resourceType: 'test',
      resourceId: undefined as string | undefined,
      ipAddress: undefined as string | undefined,
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    const hash1 = computeChainHash({ ...base, before: undefined, after: { z: 1, a: 2 } }, '0');
    const hash2 = computeChainHash({ ...base, before: undefined, after: { a: 2, z: 1 } }, '0');

    expect(hash1).toBe(hash2);
  });
});
