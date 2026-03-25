import 'dotenv/config';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import { config } from './config';
import { connectDatabase } from './config/database';
import { connectRedis } from './config/redis';
import { errorHandler } from './middleware/errorHandler';
import { tenantRoutes } from './routes/tenant.routes';
import { auditRoutes } from './routes/audit.routes';
import { healthRoutes, recordResponseTime } from './routes/health.routes';
import { startEmailWorker } from './email/queue/emailQueue';
import { als } from './config/als';

const app = Fastify({

  logger: {
    level: config.nodeEnv === 'production' ? 'warn' : 'info',
  },
});

// ─── Plugins ─────────────────────────────────────────────────────────────────
app.register(cors, { origin: true });
app.register(helmet, { contentSecurityPolicy: false });

// ─── Response time tracking ──────────────────────────────────────────────────
app.addHook('onRequest', (request, _reply, done) => {
  request.startTime = Date.now();
  done();
});

app.addHook('onResponse', (request, _reply, done) => {
  const ms = Date.now() - (request.startTime || Date.now());
  recordResponseTime(ms);
  done();
});

// ─── Error Handler ───────────────────────────────────────────────────────────
app.setErrorHandler(errorHandler);

app.addHook('preHandler', (request, _reply, done) => {
  if (request.tenant) {
    als.run({ tenantId: request.tenant.id }, () => {
      done();
    });
  } else {
    done();
  }
});

// ─── Routes ──────────────────────────────────────────────────────────────────

app.register(tenantRoutes);
app.register(auditRoutes);
app.register(healthRoutes);

// ─── Root ────────────────────────────────────────────────────────────────────
app.get('/', async () => ({
  name: 'Velozity SaaS API',
  version: '1.0.0',
  status: 'running',
}));

// ─── Bootstrap ───────────────────────────────────────────────────────────────
async function bootstrap(): Promise<void> {
  try {
    await connectDatabase();
    app.log.info('Database connected');

    await connectRedis();
    app.log.info('Redis connected');

    startEmailWorker();

    await app.listen({ port: config.port, host: '0.0.0.0' });
    app.log.info(`Server running on port ${config.port}`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

// ─── Graceful shutdown ───────────────────────────────────────────────────────
const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM'];
for (const signal of signals) {
  process.on(signal, async () => {
    app.log.info(`Received ${signal} — shutting down gracefully`);
    await app.close();
    process.exit(0);
  });
}

bootstrap();

export { app };
