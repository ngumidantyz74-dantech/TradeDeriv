import { config } from './config.ts';
import { execute, pool } from './db.ts';
import { EMAIL_RE, stripHeaderControlChars } from './validation.ts';

export interface EmailAttachmentInput {
  name: string;
  content: string; // base64 encoded file bytes
}

export async function sendTransactionalEmail(params: {
  to: string;
  toName?: string;
  template:
    | 'welcome_verification'
    | 'connection_status'
    | 'password_reset'
    | 'system_alert'
    | 'daily_pnl_summary'
    | 'announcement_broadcast'
    | 'suspended_payment_demand'
    | 'frozen_trade_reminder'
    | 'quantum_suspended_payment_demand'
    | 'quantum_frozen_scan_reminder'
    | 'unregistered_join_invite';
  subject: string;
  htmlContent: string;
  senderName?: string;
  attachments?: EmailAttachmentInput[];
}): Promise<{ delivered: boolean; status: 'sent' | 'queued_local' | 'failed' | 'error'; messageId?: string; errorMessage?: string }> {
  const { to, toName, template, subject, htmlContent, senderName, attachments } = params;
  const cleanTo = String(to || '').trim().toLowerCase();
  if (!EMAIL_RE.test(cleanTo)) {
    return { delivered: false, status: 'error', errorMessage: 'Invalid recipient email address' };
  }
  const cleanSubject = stripHeaderControlChars(subject, 240);
  const cleanToName = stripHeaderControlChars(toName || cleanTo, 120);
  const cleanSenderName = stripHeaderControlChars(senderName || config.brevoSenderName, 120) || config.brevoSenderName;
  const cleanAttachments = Array.isArray(attachments)
    ? attachments.filter((a) => a && typeof a.name === 'string' && typeof a.content === 'string' && a.content.length > 0)
    : [];

  if (!config.brevoApiKey) {
    if (pool) {
      await execute(
        'INSERT INTO email_logs (recipient_email, template, subject, status, provider_response) VALUES ($1, $2, $3, $4, $5)',
        [
          cleanTo,
          template,
          cleanSubject,
          'queued_local',
          `BREVO_API_KEY not configured; logged locally${cleanAttachments.length ? ` (${cleanAttachments.length} attachment(s))` : ''}`,
        ]
      );
    }
    return { delivered: false, status: 'queued_local', errorMessage: 'BREVO_API_KEY is not configured on the server' };
  }

  try {
    const payload: Record<string, unknown> = {
      sender: { name: cleanSenderName, email: config.brevoSenderEmail },
      to: [{ email: cleanTo, name: cleanToName || cleanTo }],
      subject: cleanSubject,
      htmlContent,
    };
    if (cleanAttachments.length > 0) {
      payload.attachment = cleanAttachments.map((a) => ({
        name: a.name,
        content: a.content,
      }));
    }

    const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-key': config.brevoApiKey,
      },
      body: JSON.stringify(payload),
    });

    const bodyText = await resp.text();
    let messageId: string | undefined;
    try {
      const parsed = JSON.parse(bodyText || '{}');
      if (parsed?.messageId) messageId = String(parsed.messageId);
    } catch {
      // ignore non-json response
    }

    if (pool) {
      await execute(
        'INSERT INTO email_logs (recipient_email, template, subject, status, provider_response) VALUES ($1, $2, $3, $4, $5)',
        [to, template, subject, resp.ok ? 'sent' : 'failed', bodyText.slice(0, 500)]
      );
    }

    return {
      delivered: resp.ok,
      status: resp.ok ? 'sent' : 'failed',
      messageId,
      errorMessage: resp.ok ? undefined : bodyText.slice(0, 200),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Brevo network error';
    if (pool) {
      await execute(
        'INSERT INTO email_logs (recipient_email, template, subject, status, provider_response) VALUES ($1, $2, $3, $4, $5)',
        [to, template, subject, 'error', msg]
      );
    }
    return { delivered: false, status: 'error', errorMessage: msg };
  }
}
