import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { als } from './als';

const globalForPrisma = globalThis as unknown as { prisma: PrismaClient };

function createPrismaClient() {
  const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL }) as any;
  const client = new PrismaClient({
    adapter,
    log: process.env.NODE_ENV === 'development' ? ['error', 'warn'] : ['error'],
  });

  return client.$extends({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          // Skip scoping for the Tenant model itself (it has no tenantId)
          if (model === 'Tenant') {
            return query(args);
          }

          const context = als.getStore();
          if (context?.tenantId) {
            // Inject tenantId filter
            const tenantId = context.tenantId;
            const newArgs: any = { ...(args || {}) };

            if (['findUnique', 'findUniqueOrThrow', 'findMany', 'findFirst', 'findFirstOrThrow', 'update', 'updateMany', 'delete', 'deleteMany', 'upsert', 'count', 'aggregate', 'groupBy'].includes(operation)) {
              newArgs.where = { ...(newArgs.where || {}), tenantId };
            }

            if (operation === 'create' || operation === 'createMany') {
              if (operation === 'create') {
                newArgs.data = { ...(newArgs.data || {}), tenantId };
              } else {
                newArgs.data = (newArgs.data || []).map((d: any) => ({ ...d, tenantId }));
              }
            }

            if (operation === 'upsert') {
              newArgs.create = { ...(newArgs.create || {}), tenantId };
              newArgs.update = { ...(newArgs.update || {}), tenantId };
            }

            return query(newArgs);
          }

          if (process.env.NODE_ENV !== 'test') {
            throw new Error(`CRITICAL: Attempted to access tenant-aware model '${model}' without a tenant context.`);
          }

          return query(args);
        },
      },
    },
  });
}


// Export the extended Prisma type
export type ExtendedPrismaClient = ReturnType<typeof createPrismaClient>;
export const prisma = (globalForPrisma.prisma as unknown as ExtendedPrismaClient) ?? createPrismaClient();

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma as any;


export async function connectDatabase(): Promise<void> {
  await prisma.$connect();
}

export async function disconnectDatabase(): Promise<void> {
  await prisma.$disconnect();
}
