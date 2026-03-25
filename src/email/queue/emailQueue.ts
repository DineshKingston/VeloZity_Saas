import { Queue, Worker, Job } from 'bullmq';
import { getRedis } from '../../config/redis';
import { EmailTemplate } from '../templates';
import { sendEmail } from '../sender';
import { prisma } from '../../config/database';

export interface EmailJobData {
  tenantId: string;
  template: EmailTemplate;
  to: string;
  data: Record<string, unknown>;
  logId?: string;
}

const QUEUE_NAME = 'email';
const DEAD_LETTER_QUEUE = 'email-dead-letter';

let emailQueue: Queue<EmailJobData> | null = null;
let deadLetterQueue: Queue<EmailJobData> | null = null;
let emailWorker: Worker<EmailJobData> | null = null;

export function getEmailQueue(): Queue<EmailJobData> {
  if (!emailQueue) {
    emailQueue = new Queue(QUEUE_NAME, {
      connection: getRedis() as any,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: 100,
        removeOnFail: 50,
      },
    });
  }
  return emailQueue;
}

function getDeadLetterQueue(): Queue<EmailJobData> {
  if (!deadLetterQueue) {
    deadLetterQueue = new Queue(DEAD_LETTER_QUEUE, {
      connection: getRedis() as any,
    });
  }
  return deadLetterQueue;
}

export async function addEmailJob(options: Omit<EmailJobData, 'logId'>): Promise<void> {
  const log = await prisma.emailDeliveryLog.create({
    data: {
      tenantId: options.tenantId,
      recipient: options.to,
      templateName: options.template,
      subject: `[pending] ${options.template}`,
      status: 'PENDING',
    },
  });

  const queue = getEmailQueue();
  await queue.add('send-email', { ...options, logId: log.id });
}

export function startEmailWorker(): void {
  emailWorker = new Worker<EmailJobData>(
    QUEUE_NAME,
    async (job: Job<EmailJobData>) => {
      const { tenantId, to, template, data, logId } = job.data;

      await prisma.emailDeliveryLog.update({
        where: { id: logId },
        data: { attemptCount: job.attemptsMade + 1 },
      });

      await sendEmail({ tenantId, to, template, data, logId: logId! });
    },
    {
      connection: getRedis() as any,
      concurrency: 5,
    },
  );

  emailWorker.on('failed', async (job, err) => {
    if (!job) return;
    const { logId } = job.data;
    const isLastAttempt = job.attemptsMade >= (job.opts.attempts ?? 3);

    if (isLastAttempt) {
      // Move to dead letter queue
      await getDeadLetterQueue().add('dead-letter', job.data);

      if (logId) {
        await prisma.emailDeliveryLog.update({
          where: { id: logId },
          data: {
            status: 'DEAD_LETTERED',
            error: err.message,
          },
        });
      }
      console.error(`[EmailWorker] Job ${job.id} permanently failed → dead letter queue`);
    } else {
      if (logId) {
        await prisma.emailDeliveryLog.update({
          where: { id: logId },
          data: { status: 'FAILED', error: err.message },
        });
      }
    }
  });

  emailWorker.on('completed', (job) => {
    console.log(`[EmailWorker] Job ${job.id} completed`);
  });

  console.log('[EmailWorker] Started');
}

export { QUEUE_NAME, DEAD_LETTER_QUEUE };
