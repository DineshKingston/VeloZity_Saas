export enum EmailTemplate {
  USER_INVITED = 'user_invited',
  API_KEY_ROTATED = 'api_key_rotated',
  RATE_LIMIT_WARNING = 'rate_limit_warning',
}

export interface EmailTemplateData {
  subject: string;
  html: string;
  text: string;
}

type TemplateRenderer = (data: Record<string, unknown>) => EmailTemplateData;

const templates: Record<EmailTemplate, TemplateRenderer> = {
  [EmailTemplate.USER_INVITED]: (data) => ({
    subject: `You've been invited to ${data.tenantName}`,
    html: `
      <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e1e1e1; border-radius: 8px; overflow: hidden;">
        <div style="background: #1a1a1a; padding: 20px; color: #ffffff; text-align: center;">
          <h1 style="margin: 0; font-size: 24px;">Welcome to ${data.tenantName}</h1>
        </div>
        <div style="padding: 30px; line-height: 1.6; color: #333333;">
          <p>Hi <strong>${data.userName}</strong>,</p>
          <p>You have been invited to join <strong>${data.tenantName}</strong> as a <strong>${data.role}</strong>.</p>
          <p>Your access has been granted. Please contact your team owner for API key details to start using the platform.</p>
          <div style="margin-top: 30px; padding-top: 20px; border-top: 1px solid #eeeeee; font-size: 12px; color: #888888;">
            <p>This is an automated message. Please do not reply to this email.</p>
            <p>&copy; ${new Date().getFullYear()} Velozity SaaS Team</p>
          </div>
        </div>
      </div>
    `,
    text: `Welcome to ${data.tenantName}! Hi ${data.userName}, you have been invited as ${data.role}.`,
  }),

  [EmailTemplate.API_KEY_ROTATED]: (data) => ({
    subject: `Security Notice: API Key Rotated for ${data.tenantName}`,
    html: `
      <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e1e1e1; border-radius: 8px; overflow: hidden;">
        <div style="background: #f39c12; padding: 20px; color: #ffffff; text-align: center;">
          <h1 style="margin: 0; font-size: 24px;">Security Notice</h1>
        </div>
        <div style="padding: 30px; line-height: 1.6; color: #333333;">
          <p>Hi <strong>${data.ownerName}</strong>,</p>
          <p>Your API key for <strong>${data.tenantName}</strong> has been rotated for security purposes.</p>
          <p style="background: #fffcf0; border-left: 4px solid #f39c12; padding: 10px;">
            <strong>Your old key will remain valid for 15 minutes</strong> to allow a graceful transition for your active integrations.
          </p>
          <p>Please update your systems with the new API key as soon as possible.</p>
          <p style="font-size: 12px; color: #888888;">Rotated at: ${data.rotatedAt}</p>
        </div>
      </div>
    `,
    text: `API Key Rotated for ${data.tenantName}. Your old key is valid for 15 more minutes.`,
  }),

  [EmailTemplate.RATE_LIMIT_WARNING]: (data) => ({
    subject: `⚠️ Rate Limit Warning — ${data.tenantName} at ${data.percentage}%`,
    html: `
      <div style="font-family: sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e1e1e1; border-radius: 8px; overflow: hidden;">
        <div style="background: #e74c3c; padding: 20px; color: #ffffff; text-align: center;">
          <h1 style="margin: 0; font-size: 24px;">Usage Warning</h1>
        </div>
        <div style="padding: 30px; line-height: 1.6; color: #333333;">
          <p>Hi <strong>${data.ownerName}</strong>,</p>
          <p>Your tenant <strong>${data.tenantName}</strong> has reached <strong>${data.percentage}%</strong> of your global rate limit.</p>
          <div style="background: #fdf2f2; padding: 15px; border-radius: 4px; margin: 20px 0;">
            <p style="margin: 5px 0;">Current: <strong>${data.count}</strong> req/min</p>
            <p style="margin: 5px 0;">Limit: <strong>${data.limit}</strong> req/min</p>
          </div>
          <p>To avoid service interruptions, please consider spreading your requests or upgrading your plan.</p>
        </div>
      </div>
    `,
    text: `Rate Limit Warning: ${data.tenantName} is at ${data.percentage}% capacity.`,
  }),
};

export function renderTemplate(name: EmailTemplate, data: Record<string, unknown>): EmailTemplateData {
  const renderer = templates[name];
  if (!renderer) throw new Error(`Unknown email template: ${name}`);
  return renderer(data);
}
