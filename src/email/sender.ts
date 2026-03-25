import nodemailer from 'nodemailer';
import { config } from '../config';
import { renderTemplate, EmailTemplate } from './templates';
import { prisma } from '../config/database';

let transporter: nodemailer.Transporter | null = null;

export async function getTransporter(): Promise<nodemailer.Transporter> {
  if (transporter) return transporter;

  if (!config.email.user || !config.email.pass) {
    // Auto-create Ethereal test account for development
    const testAccount = await nodemailer.createTestAccount();
    transporter = nodemailer.createTransport({
      host: 'smtp.ethereal.email',
      port: 587,
      auth: { user: testAccount.user, pass: testAccount.pass },
    });
    console.log('[Email] Using Ethereal test account:', testAccount.user);
  } else {
    transporter = nodemailer.createTransport({
      host: config.email.host,
      port: config.email.port,
      auth: { user: config.email.user, pass: config.email.pass },
    });
  }

  return transporter;
}

export interface SendEmailOptions {
  tenantId: string;
  to: string;
  template: EmailTemplate;
  data: Record<string, unknown>;
  logId: string;
}

export async function sendEmail(options: SendEmailOptions): Promise<void> {
  const { tenantId, to, template, data, logId } = options;
  const transport = await getTransporter();
  const rendered = renderTemplate(template, data);

  const info = await transport.sendMail({
    from: config.email.from,
    to,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
  });

  const previewUrl = nodemailer.getTestMessageUrl(info) || undefined;

  if (previewUrl) {
    console.log(`[Email] Preview URL: ${previewUrl}`);
  }

  await prisma.emailDeliveryLog.update({
    where: { id: logId },
    data: {
      status: 'SENT',
      sentAt: new Date(),
      previewUrl: previewUrl || null,
    },
  });
}
