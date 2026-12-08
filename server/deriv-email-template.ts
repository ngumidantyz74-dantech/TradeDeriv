function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderAwardLaurelCell(titleLine1: string, titleLine2: string, subLabel: string): string {
  return `<td width="33.33%" align="center" valign="top" style="padding:4px 4px;">
    <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 auto;">
      <tr>
        <td valign="middle" style="font-size:18px;line-height:1;color:#6B7280;padding-right:3px;font-family:Georgia,serif;">&#x2767;</td>
        <td align="center" valign="middle" style="border-left:1px solid #4B5563;border-right:1px solid #4B5563;border-radius:10px;padding:4px 6px;">
          <div style="font-size:10.5px;font-weight:700;line-height:1.25;color:#E5E7EB;">${escapeHtml(titleLine1)}<br/>${escapeHtml(titleLine2)}</div>
          <div style="font-size:8.5px;line-height:1.25;color:#9CA3AF;margin-top:3px;">${escapeHtml(subLabel)}</div>
        </td>
        <td valign="middle" style="font-size:18px;line-height:1;color:#6B7280;padding-left:3px;font-family:Georgia,serif;">&#x2767;</td>
      </tr>
    </table>
  </td>`;
}

function renderSocialBadge(href: string, label: string, symbol: string): string {
  return `<td align="center" style="padding:0 5px;">
    <a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHtml(label)}" style="display:inline-block;width:28px;height:28px;line-height:28px;border-radius:50%;background-color:#FFFFFF;color:#111319;font-size:13px;font-weight:800;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;text-align:center;text-decoration:none;">
      ${symbol}
    </a>
  </td>`;
}

/**
 * Official Deriv dark email footer matching real Deriv emails (support links,
 * 3 award laurels, red italic deriv wordmark, 6 circular social badges,
 * 7 regulatory entity lines, and help/terms/privacy links).
 */
export function buildDerivEmailFooterHtml(opts?: { supportUrl?: string }): string {
  const supportUrl = escapeHtml(opts?.supportUrl || 'https://deriv.com/contact-us');
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#14161D;color:#9CA3AF;font-family:-apple-system,BlinkMacSystemFont,'IBM Plex Sans','Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <tr>
    <td align="center" style="padding:20px 24px 8px;">
      <p style="margin:0;font-size:12px;line-height:1.55;color:#9CA3AF;text-align:center;">
        Need help? Our support team is available 24/7 via
        <a href="${supportUrl}" target="_blank" rel="noopener noreferrer" style="color:#FF444F;text-decoration:none;">live chat</a>
        and
        <a href="https://whatsapp.com/channel/0029Va9R4eW5vKAC8S1uD72o" target="_blank" rel="noopener noreferrer" style="color:#FF444F;text-decoration:none;">WhatsApp</a>.
      </p>
    </td>
  </tr>
  <tr>
    <td align="center" style="padding:18px 14px 12px;">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
        <tr>
          ${renderAwardLaurelCell('Most Transparent', 'Broker (Global)', 'Global Forex Awards 2025')}
          ${renderAwardLaurelCell('Best Trading', 'Conditions (Global)', 'Finance Magnates 2025')}
          ${renderAwardLaurelCell('Best Trading', 'Experience (Global)', 'Ultimate Fintech 2025')}
        </tr>
      </table>
    </td>
  </tr>
  <tr>
    <td align="center" style="padding:14px 24px 14px;">
      <span style="font-size:28px;font-weight:900;font-style:italic;color:#FF444F;letter-spacing:-0.04em;line-height:1;font-family:-apple-system,BlinkMacSystemFont,'IBM Plex Sans','Segoe UI',Roboto,Helvetica,Arial,sans-serif;">deriv</span>
    </td>
  </tr>
  <tr>
    <td align="center" style="padding:0 24px 22px;">
      <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 auto;">
        <tr>
          ${renderSocialBadge('https://www.facebook.com/derivdotcom', 'Facebook', 'f')}
          ${renderSocialBadge('https://www.instagram.com/deriv_official/', 'Instagram', '&#x25CE;')}
          ${renderSocialBadge('https://x.com/derivdotcom', 'X', '&#x1D54F;')}
          ${renderSocialBadge('https://www.youtube.com/@deriv', 'YouTube', '&#x25B6;')}
          ${renderSocialBadge('https://www.linkedin.com/company/derivdotcom/', 'LinkedIn', 'in')}
          ${renderSocialBadge('https://whatsapp.com/channel/0029Va9R4eW5vKAC8S1uD72o', 'WhatsApp', '&#x2706;')}
        </tr>
      </table>
    </td>
  </tr>
  <tr>
    <td align="left" style="padding:0 24px 18px;font-size:10px;line-height:1.58;color:#8E95A2;">
      <div style="margin:0;">Deriv (BVI) Ltd is licensed and regulated by the British Virgin Islands Financial Services Commission.</div>
      <div style="margin:0;">Deriv (FX) Ltd is licensed and regulated by the Labuan Financial Services Authority.</div>
      <div style="margin:0;">Deriv (V) Ltd is licensed and regulated by the Vanuatu Financial Services Commission.</div>
      <div style="margin:0;">Deriv (Mauritius) Ltd is regulated by the Financial Services Commission, Mauritius.</div>
      <div style="margin:0;">Deriv Investments (Cayman) Limited is regulated by the Cayman Islands Monetary Authority.</div>
      <div style="margin:0;">Deriv Capital International Ltd is a company registered in Samoa.</div>
      <div style="margin:0;">Deriv (SVG) LLC is a company registered in Saint Vincent and the Grenadines.</div>
    </td>
  </tr>
  <tr>
    <td align="center" style="padding:4px 24px 26px;font-size:11px;line-height:1.4;color:#FF444F;">
      <a href="https://deriv.com/help-centre" target="_blank" rel="noopener noreferrer" style="color:#FF444F;text-decoration:none;">Help centre</a>
      <span style="color:#4B5563;padding:0 8px;">|</span>
      <a href="https://deriv.com/terms-and-conditions" target="_blank" rel="noopener noreferrer" style="color:#FF444F;text-decoration:none;">Terms and conditions</a>
      <span style="color:#4B5563;padding:0 8px;">|</span>
      <a href="https://deriv.com/regulatory" target="_blank" rel="noopener noreferrer" style="color:#FF444F;text-decoration:none;">Privacy policy</a>
    </td>
  </tr>
</table>`;
}

export function buildDerivDarkEmailHtml(params: {
  title?: string;
  bodyHtml: string;
  showTopLogo?: boolean;
}): string {
  const showTopLogo = params.showTopLogo !== false;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(params.title || 'Deriv')}</title>
</head>
<body style="margin:0;padding:0;background-color:#0B0C10;font-family:-apple-system,BlinkMacSystemFont,'IBM Plex Sans','Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#E5E7EB;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#0B0C10;padding:20px 10px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;background-color:#14161D;border-radius:10px;overflow:hidden;border:1px solid #222630;">
          ${
            showTopLogo
              ? `<tr>
                  <td align="center" style="padding:28px 24px 10px;">
                    <span style="font-size:28px;font-weight:900;font-style:italic;color:#FF444F;letter-spacing:-0.04em;line-height:1;">deriv</span>
                  </td>
                </tr>`
              : ''
          }
          <tr>
            <td style="padding:12px 26px 8px;">
              ${params.bodyHtml}
            </td>
          </tr>
          <tr>
            <td>
              ${buildDerivEmailFooterHtml()}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function formatGmtDateParts(date: Date): { dateStr: string; timeStr: string } {
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = String(date.getUTCFullYear());
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const min = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return {
    dateStr: `${dd}-${mm}-${yyyy}`,
    timeStr: `${hh}:${min}:${ss} (GMT)`,
  };
}

function formatDisplayUsdNumber(amountUsd: number): string {
  const n = Number(amountUsd || 0);
  if (!Number.isFinite(n)) return '0.00';
  return Number.isInteger(n) ? `${n}.00` : n.toFixed(2).replace(/0$/, '');
}

export function buildWithdrawSuccessfulEmailHtml(params: {
  fullName: string;
  amountUsd: number;
  currency?: string;
  completedAt?: Date;
}): string {
  const safeName = escapeHtml((params.fullName || '').trim() || 'Trader');
  const currency = escapeHtml(params.currency || 'USD');
  const amtText = `${formatDisplayUsdNumber(params.amountUsd)} ${currency}`;
  const { dateStr, timeStr } = formatGmtDateParts(params.completedAt || new Date());

  const bodyHtml = `
    <h1 style="margin:6px 0 24px;font-size:22px;font-weight:700;text-align:center;color:#FFFFFF;letter-spacing:-0.01em;">
      Withdrawal successful
    </h1>
    <p style="margin:0 0 12px;font-size:14px;color:#E5E7EB;">Hi ${safeName},</p>
    <p style="margin:0 0 20px;font-size:14px;color:#E5E7EB;line-height:1.5;">
      Your withdrawal was successful with the following details:
    </p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-collapse:collapse;margin:0 0 10px;border:1px solid #2A2E39;">
      <tr>
        <td width="38%" style="padding:12px 14px;border:1px solid #2A2E39;font-size:13px;color:#D1D5DB;text-align:center;">Amount:</td>
        <td width="62%" style="padding:12px 14px;border:1px solid #2A2E39;font-size:13px;font-weight:600;color:#FFFFFF;text-align:center;">${escapeHtml(amtText)}</td>
      </tr>
      <tr>
        <td width="38%" style="padding:12px 14px;border:1px solid #2A2E39;font-size:13px;color:#D1D5DB;text-align:center;">Date:</td>
        <td width="62%" style="padding:12px 14px;border:1px solid #2A2E39;font-size:13px;font-weight:600;color:#FFFFFF;text-align:center;">${escapeHtml(dateStr)}</td>
      </tr>
      <tr>
        <td width="38%" style="padding:12px 14px;border:1px solid #2A2E39;font-size:13px;color:#D1D5DB;text-align:center;">Time:</td>
        <td width="62%" style="padding:12px 14px;border:1px solid #2A2E39;font-size:13px;font-weight:600;color:#FFFFFF;text-align:center;">${escapeHtml(timeStr)}</td>
      </tr>
    </table>
  `;

  return buildDerivDarkEmailHtml({
    title: 'Withdrawal successful',
    bodyHtml,
  });
}

export function buildWithdrawPendingAlertEmailHtml(params: {
  fullName: string;
  accountId: string;
  payoutMethod: string;
  amountUsd: number;
  currency?: string;
  traceId: string;
  requestedAt?: Date;
}): string {
  const safeName = escapeHtml((params.fullName || '').trim() || 'Trader');
  const currency = escapeHtml(params.currency || 'USD');
  const amtText = `${Number(params.amountUsd || 0).toFixed(2)} ${currency}`;
  const { dateStr, timeStr } = formatGmtDateParts(params.requestedAt || new Date());

  const bodyHtml = `
    <h1 style="margin:6px 0 22px;font-size:21px;font-weight:700;text-align:center;color:#FFFFFF;letter-spacing:-0.01em;">
      Payout request received
    </h1>
    <p style="margin:0 0 12px;font-size:14px;color:#E5E7EB;">Hi ${safeName},</p>
    <p style="margin:0 0 18px;font-size:14px;color:#D1D5DB;line-height:1.55;">
      Your payout request has been received and is currently pending processing. Processing takes approximately 3 minutes unless cancelled beforehand.
    </p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-collapse:collapse;margin:0 0 16px;border:1px solid #2A2E39;">
      <tr>
        <td width="40%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;color:#D1D5DB;text-align:center;">Account ID:</td>
        <td width="60%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;font-weight:600;color:#FFFFFF;text-align:center;">${escapeHtml(params.accountId)}</td>
      </tr>
      <tr>
        <td width="40%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;color:#D1D5DB;text-align:center;">Payout Method:</td>
        <td width="60%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;font-weight:600;color:#FFFFFF;text-align:center;">${escapeHtml(params.payoutMethod)}</td>
      </tr>
      <tr>
        <td width="40%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;color:#D1D5DB;text-align:center;">Amount:</td>
        <td width="60%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;font-weight:600;color:#FFFFFF;text-align:center;">${escapeHtml(amtText)}</td>
      </tr>
      <tr>
        <td width="40%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;color:#D1D5DB;text-align:center;">Trace ID:</td>
        <td width="60%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;font-weight:600;color:#FFFFFF;text-align:center;">${escapeHtml(params.traceId)}</td>
      </tr>
      <tr>
        <td width="40%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;color:#D1D5DB;text-align:center;">Status:</td>
        <td width="60%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;font-weight:600;color:#FBBF24;text-align:center;">Requested (Pending)</td>
      </tr>
      <tr>
        <td width="40%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;color:#D1D5DB;text-align:center;">Requested Time:</td>
        <td width="60%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;font-weight:600;color:#FFFFFF;text-align:center;">${escapeHtml(dateStr)} ${escapeHtml(timeStr)}</td>
      </tr>
    </table>
    <p style="margin:0 0 6px;font-size:12.5px;color:#9CA3AF;line-height:1.5;">
      You can review or cancel your pending payout request from your Portfolio or Withdraw screen before it completes.
    </p>
  `;

  return buildDerivDarkEmailHtml({
    title: 'Payout Request Received',
    bodyHtml,
  });
}

export function buildWithdrawCancelledEmailHtml(params: {
  fullName: string;
  refundedUsd: number;
  currency?: string;
  traceIds: string[];
}): string {
  const safeName = escapeHtml((params.fullName || '').trim() || 'Trader');
  const currency = escapeHtml(params.currency || 'USD');
  const amtText = `${Number(params.refundedUsd || 0).toFixed(2)} ${currency}`;
  const { dateStr, timeStr } = formatGmtDateParts(new Date());

  const bodyHtml = `
    <h1 style="margin:6px 0 22px;font-size:21px;font-weight:700;text-align:center;color:#FFFFFF;letter-spacing:-0.01em;">
      Payout request cancelled
    </h1>
    <p style="margin:0 0 12px;font-size:14px;color:#E5E7EB;">Hi ${safeName},</p>
    <p style="margin:0 0 18px;font-size:14px;color:#D1D5DB;line-height:1.55;">
      Your pending payout request has been cancelled and the funds have been returned to your USD Wallet.
    </p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-collapse:collapse;margin:0 0 12px;border:1px solid #2A2E39;">
      <tr>
        <td width="40%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;color:#D1D5DB;text-align:center;">Returned Amount:</td>
        <td width="60%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;font-weight:600;color:#FFFFFF;text-align:center;">${escapeHtml(amtText)}</td>
      </tr>
      <tr>
        <td width="40%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;color:#D1D5DB;text-align:center;">Trace ID(s):</td>
        <td width="60%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;font-weight:600;color:#FFFFFF;text-align:center;">${escapeHtml(params.traceIds.join(', ') || '-')}</td>
      </tr>
      <tr>
        <td width="40%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;color:#D1D5DB;text-align:center;">Date / Time:</td>
        <td width="60%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;font-weight:600;color:#FFFFFF;text-align:center;">${escapeHtml(dateStr)} ${escapeHtml(timeStr)}</td>
      </tr>
    </table>
  `;

  return buildDerivDarkEmailHtml({
    title: 'Payout Request Cancelled',
    bodyHtml,
  });
}
