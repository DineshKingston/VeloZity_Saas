import { FastifyReply, FastifyRequest } from 'fastify';

export interface AppError extends Error {
  statusCode?: number;
  code?: string;
  details?: unknown;
}

export function createError(code: string, message: string, statusCode = 400, details?: unknown): AppError {
  const err = new Error(message) as AppError;
  err.code = code;
  err.statusCode = statusCode;
  err.details = details;
  return err;
}

export function errorHandler(
  error: AppError,
  request: FastifyRequest,
  reply: FastifyReply,
): void {
  const statusCode = error.statusCode || 500;
  const code = error.code || 'INTERNAL_SERVER_ERROR';

  if (statusCode >= 500) {
    request.log.error({ err: error }, 'Unhandled server error');
  }

  reply.status(statusCode).send({
    error: {
      code,
      message: error.message || 'An unexpected error occurred',
      details: error.details || null,
    },
  });
}
