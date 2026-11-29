import { sendTransactionalEmail, type EmailAttachmentInput } from './email-service.ts';
import { query } from './db.ts';
import { resolvePublicOrigin } from './config.ts';
import type { Request } from 'express';

export const MAX_ANNOUNCEMENT_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB total limit

export interface ParsedAnnouncementAttachment {
  name: string;
  mimeType: string;
  sizeBytes: number;
  ext: string;
  contentBase64: string;
}

export interface AnnouncementAttachmentMeta {
  name: string;
  mimeType: string;
  sizeBytes: number;
  ext: string;
}

export function escapeEmailHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function safePlatformHttpUrl(rawUrl: string): string {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString().replace(/\/+$/, '');
    }
  } catch {
    // ignore invalid url
  }
  return 'https://app.deriv.com';
}

export function formatBytesHuman(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function sanitizeAttachmentName(rawName: unknown, idx: number): string {
  const base = String(rawName ?? `attachment-${idx + 1}`)
    .split(/[/\\]/)
    .pop() || `attachment-${idx + 1}`;
  const cleaned = base
    .replace(/\.\.+/g, '.')
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_')
    .trim()
    .slice(0, 160);
  return cleaned || `attachment-${idx + 1}.bin`;
}

export function validateAndParseAnnouncementAttachments(rawList: unknown): {
  attachments: ParsedAnnouncementAttachment[];
  meta: AnnouncementAttachmentMeta[];
  totalBytes: number;
} {
  if (rawList === undefined || rawList === null) {
    return { attachments: [], meta: [], totalBytes: 0 };
  }
  if (!Array.isArray(rawList)) {
    throw new Error('Attachments must be an array.');
  }
  if (rawList.length > 15) {
    throw new Error('Maximum of 15 attachment files per announcement broadcast.');
  }

  const parsed: ParsedAnnouncementAttachment[] = [];
  let totalBytes = 0;

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i] as Record<string, unknown>;
    if (!item || typeof item !== 'object') {
      throw new Error(`Invalid attachment item at position ${i + 1}.`);
    }

    const name = sanitizeAttachmentName(item.name, i);
    const mimeType = String(item.mimeType || 'application/octet-stream')
      .trim()
      .slice(0, 120) || 'application/octet-stream';

    let rawBase64 = String(item.contentBase64 || '').trim();
    const dataUrlMatch = rawBase64.match(/^data:[^;]*;base64,(.+)$/is);
    if (dataUrlMatch) {
      rawBase64 = dataUrlMatch[1];
    }
    rawBase64 = rawBase64.replace(/\s+/g, '');

    if (!rawBase64) {
      throw new Error(`Attachment "${name}" is empty.`);
    }
    if (!/^[A-Za-z0-9+/=]+$/.test(rawBase64)) {
      throw new Error(`Attachment "${name}" contains invalid base64 content.`);
    }

    const buf = Buffer.from(rawBase64, 'base64');
    const sizeBytes = buf.byteLength;
    if (sizeBytes <= 0) {
      throw new Error(`Attachment "${name}" is empty.`);
    }

    totalBytes += sizeBytes;
    if (totalBytes > MAX_ANNOUNCEMENT_ATTACHMENT_BYTES) {
      throw new Error('Total attachment size exceeds the 10 MB limit.');
    }

    const extParts = name.split('.');
    const ext = extParts.length > 1 ? extParts[extParts.length - 1].toUpperCase().slice(0, 8) : 'FILE';

    parsed.push({
      name,
      mimeType,
      sizeBytes,
      ext,
      contentBase64: buf.toString('base64'),
    });
  }

  return {
    attachments: parsed,
    meta: parsed.map(({ name, mimeType, sizeBytes, ext }) => ({ name, mimeType, sizeBytes, ext })),
    totalBytes,
  };
}

export function buildRealisticDerivAnnouncementEmail(params: {
  recipientName?: string;
  title: string;
  message: string;
  severity?: string;
  announcementId: string;
  issuedAtIso: string;
  platformUrl: string;
  attachments: AnnouncementAttachmentMeta[];
}): string {
  const { recipientName, title, message, severity = 'info', announcementId, issuedAtIso, platformUrl, attachments } =
    params;

  const cleanSeverity = String(severity || 'info').toLowerCase();
  const badgeConfig =
    cleanSeverity === 'warning' || cleanSeverity === 'urgent' || cleanSeverity === 'security'
      ? { label: 'URGENT NOTICE', bg: '#FEF2F2', border: '#FECACA', text: '#DC2626' }
      : cleanSeverity === 'important' || cleanSeverity === 'update'
        ? { label: 'PLATFORM UPDATE', bg: '#FFF7ED', border: '#FED7AA', text: '#C2410C' }
        : { label: 'OFFICIAL ANNOUNCEMENT', bg: '#F1F5F9', border: '#CBD5E1', text: '#334155' };

  const formattedDate = new Date(issuedAtIso).toUTCString().replace('GMT', 'UTC');
  const safePlatformUrl = safePlatformHttpUrl(platformUrl);
  const safeName = escapeEmailHtml((recipientName || '').trim() || 'Valued Trader');
  const safeTitle = escapeEmailHtml(title);
  const formattedMessageHtml = escapeEmailHtml(message).replace(/\r?\n/g, '<br />');
  const year = new Date().getUTCFullYear();

  const attachmentRowsHtml =
    attachments.length > 0
      ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:24px 0 0;background-color:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px;">
          <tr>
            <td style="padding:14px 16px 10px;border-bottom:1px solid #E2E8F0;">
              <span style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#475569;">
                Included Attachments (${attachments.length})
              </span>
            </td>
          </tr>
          ${attachments
            .map(
              (att) => `<tr>
                <td style="padding:10px 16px;border-bottom:1px solid #F1F5F9;">
                  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                    <tr>
                      <td style="vertical-align:middle;">
                        <span style="display:inline-block;padding:2px 7px;border-radius:4px;background-color:#0E0E0E;color:#FFFFFF;font-size:10px;font-weight:700;letter-spacing:0.05em;margin-right:8px;">
                          ${escapeEmailHtml(att.ext)}
                        </span>
                        <span style="font-size:13px;font-weight:600;color:#0F172A;">
                          ${escapeEmailHtml(att.name)}
                        </span>
                      </td>
                      <td align="right" style="vertical-align:middle;font-size:12px;color:#64748B;white-space:nowrap;">
                        ${escapeEmailHtml(formatBytesHuman(att.sizeBytes))}
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>`
            )
            .join('')}
        </table>`
      : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
</head>
<body style="margin:0;padding:0;background-color:#F2F3F4;font-family:-apple-system,BlinkMacSystemFont,'IBM Plex Sans','Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#181C25;-webkit-font-smoothing:antialiased;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F2F3F4;padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;background-color:#FFFFFF;border-radius:12px;overflow:hidden;border:1px solid #E5E7EB;box-shadow:0 4px 20px rgba(14,14,14,0.06);">
          <!-- Top Official Deriv Black Header -->
          <tr>
            <td style="background-color:#0E0E0E;padding:22px 28px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td style="vertical-align:middle;">
                    <span style="font-size:28px;font-weight:900;font-style:italic;color:#FF444F;letter-spacing:-0.04em;line-height:1;">deriv</span>
                    <span style="display:inline-block;width:6px;height:6px;border-radius:50%;background-color:#FF444F;margin-left:4px;vertical-align:super;"></span>
                  </td>
                  <td align="right" style="vertical-align:middle;">
                    <span style="display:inline-block;padding:4px 10px;border-radius:4px;background-color:#1F232D;border:1px solid #333845;font-size:10px;font-weight:700;letter-spacing:0.08em;color:#E2E8F0;text-transform:uppercase;">
                      Client Notice
                    </span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Signature Deriv Coral Bar -->
          <tr>
            <td style="height:4px;background-color:#FF444F;font-size:0;line-height:0;">&nbsp;</td>
          </tr>

          <!-- Main Body -->
          <tr>
            <td style="padding:30px 28px 26px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td>
                    <span style="display:inline-block;padding:4px 10px;border-radius:999px;background-color:${badgeConfig.bg};border:1px solid ${badgeConfig.border};font-size:10px;font-weight:700;letter-spacing:0.08em;color:${badgeConfig.text};text-transform:uppercase;">
                      ${badgeConfig.label}
                    </span>
                  </td>
                  <td align="right" style="font-size:11px;color:#64748B;">
                    Ref: ${escapeEmailHtml(announcementId)}
                  </td>
                </tr>
              </table>

              <h1 style="margin:16px 0 8px;font-size:23px;font-weight:800;line-height:1.28;color:#0E0E0E;letter-spacing:-0.02em;">
                ${safeTitle}
              </h1>
              <p style="margin:0 0 22px;font-size:12px;color:#64748B;">
                Issued ${escapeEmailHtml(formattedDate)}
              </p>

              <p style="margin:0 0 14px;font-size:15px;font-weight:600;color:#111827;">
                Dear ${safeName},
              </p>

              <div style="font-size:15px;line-height:1.68;color:#333333;background-color:#FFFFFF;">
                ${formattedMessageHtml}
              </div>

              ${attachmentRowsHtml}

              <!-- CTA Button -->
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:28px 0 8px;">
                <tr>
                  <td align="center" style="border-radius:6px;background-color:#FF444F;">
                    <a href="${escapeEmailHtml(safePlatformUrl)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:13px 26px;font-size:14px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:6px;">
                      Open Deriv Platform
                    </a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Deriv Product Ecosystem Bar -->
          <tr>
            <td style="padding:0 28px 24px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#FAFAFA;border:1px solid #EAECEF;border-radius:8px;">
                <tr>
                  <td width="33.3%" align="center" style="padding:12px 8px;border-right:1px solid #EAECEF;">
                    <div style="font-size:12px;font-weight:700;color:#0E0E0E;">Deriv Trader</div>
                    <div style="font-size:11px;color:#64748B;margin-top:2px;">Options &amp; Multipliers</div>
                  </td>
                  <td width="33.3%" align="center" style="padding:12px 8px;border-right:1px solid #EAECEF;">
                    <div style="font-size:12px;font-weight:700;color:#0E0E0E;">Deriv Bot</div>
                    <div style="font-size:11px;color:#64748B;margin-top:2px;">Automated Strategies</div>
                  </td>
                  <td width="33.3%" align="center" style="padding:12px 8px;">
                    <div style="font-size:12px;font-weight:700;color:#0E0E0E;">Deriv MT5</div>
                    <div style="font-size:11px;color:#64748B;margin-top:2px;">CFDs &amp; Synthetics</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Official Deriv Regulatory & Risk Disclaimer Footer -->
          <tr>
            <td style="background-color:#F6F7F8;border-top:1px solid #E5E7EB;padding:22px 28px;">
              <p style="margin:0 0 10px;font-size:11px;line-height:1.55;color:#64748B;">
                <strong style="color:#334155;">Risk Warning:</strong> Deriv offers complex derivatives, such as options and contracts for difference (&ldquo;CFDs&rdquo;). These products may not be suitable for all clients, and trading them puts you at risk. Please make sure you understand the risks involved before trading Deriv products. You may lose part or all of your initial investment.
              </p>
              <p style="margin:0 0 8px;font-size:11px;line-height:1.5;color:#64748B;">
                This official notice was sent to your registered email address on file. If you have any questions, please reach out via Live Support inside your trading dashboard.
              </p>
              <p style="margin:0;font-size:11px;color:#94A3B8;">
                &copy; ${year} Deriv. All rights reserved.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export async function broadcastAnnouncementEmailsToRegisteredUsers(params: {
  req?: Request;
  announcementId: string;
  title: string;
  message: string;
  severity: string;
  issuedAtIso: string;
  attachments: ParsedAnnouncementAttachment[];
  recipientMode?: 'all' | 'selected';
  recipientUserIds?: number[];
  scopeWhere?: string;
  scopeParams?: unknown[];
}): Promise<{
  totalRecipients: number;
  sentCount: number;
  queuedCount: number;
  failedCount: number;
}> {
  const {
    req,
    announcementId,
    title,
    message,
    severity,
    issuedAtIso,
    attachments,
    recipientMode = 'all',
    recipientUserIds = [],
    scopeWhere = '1=1',
    scopeParams = [],
  } = params;

  const cleanIds = Array.from(
    new Set(
      (Array.isArray(recipientUserIds) ? recipientUserIds : [])
        .map((id) => Number(id))
        .filter((id) => Number.isInteger(id) && id > 0)
    )
  ).slice(0, 5000);

  if (recipientMode === 'selected' && cleanIds.length === 0) {
    return { totalRecipients: 0, sentCount: 0, queuedCount: 0, failedCount: 0 };
  }

  const sqlParams: unknown[] = [...scopeParams];
  let idFilterClause = '';
  if (recipientMode === 'selected') {
    sqlParams.push(cleanIds);
    idFilterClause = `AND u.id = ANY($${sqlParams.length}::int[])`;
  }

  const rows = await query<{ email: string; full_name: string }>(
    `SELECT DISTINCT ON (LOWER(TRIM(u.email))) LOWER(TRIM(u.email)) AS email, u.full_name
     FROM users u
     WHERE (${scopeWhere})
       AND COALESCE(u.status, 'active') = 'active'
       AND u.email LIKE '%@%'
       AND u.email NOT LIKE '%.local'
       ${idFilterClause}
     ORDER BY LOWER(TRIM(u.email)), u.id ASC`,
    sqlParams
  );

  if (rows.length === 0) {
    return { totalRecipients: 0, sentCount: 0, queuedCount: 0, failedCount: 0 };
  }

  const platformUrl = resolvePublicOrigin(req);
  const brevoAttachments: EmailAttachmentInput[] = attachments.map((a) => ({
    name: a.name,
    content: a.contentBase64,
  }));
  const metaList: AnnouncementAttachmentMeta[] = attachments.map(({ name, mimeType, sizeBytes, ext }) => ({
    name,
    mimeType,
    sizeBytes,
    ext,
  }));

  let sentCount = 0;
  let queuedCount = 0;
  let failedCount = 0;

  const subject = `[Deriv] ${title}`;
  const batchSize = 8;

  for (let i = 0; i < rows.length; i += batchSize) {
    const batch = rows.slice(i, i + batchSize);
    const results = await Promise.all(
      batch.map((recipient) =>
        sendTransactionalEmail({
          to: recipient.email,
          toName: recipient.full_name || recipient.email,
          template: 'announcement_broadcast',
          subject,
          htmlContent: buildRealisticDerivAnnouncementEmail({
            recipientName: recipient.full_name,
            title,
            message,
            severity,
            announcementId,
            issuedAtIso,
            platformUrl,
            attachments: metaList,
          }),
          attachments: brevoAttachments,
        })
      )
    );

    for (const r of results) {
      if (r.delivered) sentCount += 1;
      else if (r.status === 'queued_local') queuedCount += 1;
      else failedCount += 1;
    }
  }

  return {
    totalRecipients: rows.length,
    sentCount,
    queuedCount,
    failedCount,
  };
}
