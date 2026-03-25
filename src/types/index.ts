import { UserRole } from '@prisma/client';

export interface TenantContext {
  id: string;
  name: string;
  slug: string;
  apiKeyId: string;
  userId?: string;
  userRole?: UserRole;
}

declare module 'fastify' {
  interface FastifyRequest {
    tenant: TenantContext;
    startTime: number;
  }
}

export {};

