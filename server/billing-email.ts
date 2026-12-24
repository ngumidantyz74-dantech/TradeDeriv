import { sendTransactionalEmail } from './email-service.ts';
import { escapeEmailHtml } from './announcement-email.ts';
import { buildDerivDarkEmailHtml, buildDerivEmailFooterHtml } from './deriv-email-template.ts';
import { getSetting } from './db.ts';
import { EMAIL_RE } from './validation.ts';

export const MONTHLY_SUBSCRIPTION_FEE_USD = 50;
const DEFAULT_KES_RATE = 130;

// Short anti-flood window for rapid/automated trade retries while frozen
const frozenEmailCooldownByUser = new Map<string, number>();
const FROZEN_REMINDER_COOLDOWN_MS = 25 * 1000;

export interface BillingUserTarget {
  id?: number;
  email?: string | null;
  full_name?: string | null;
  subscription_fee_paid?: number | string | null;
}

function formatUsd(amount: number): string {
  return `$${Number(amount || 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} USD`;
}

function formatKsh(amountUsd: number, kesRate: number): string {
  const ksh = Number(amountUsd || 0) * kesRate;
  return `KSH ${ksh.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

async function resolveKesRate(): Promise<number> {
  try {
    const globalCfg = await getSetting<{ kesRate?: number }>('global', {});
    const parsed = Number(globalCfg?.kesRate);
    return Number.isFinite(parsed) && parsed > 10 ? parsed : DEFAULT_KES_RATE;
  } catch {
    return DEFAULT_KES_RATE;
  }
}

export function computeSubscriptionBalances(paidRaw: unknown, kesRate = DEFAULT_KES_RATE) {
  const monthlyUsd = MONTHLY_SUBSCRIPTION_FEE_USD;
  const paidNum = Number(paidRaw ?? 0);
  const paidUsd = Number.isFinite(paidNum) && paidNum >= 0 ? Number(paidNum.toFixed(2)) : 0;
  const balanceDueUsd = Math.max(0, Number((monthlyUsd - paidUsd).toFixed(2)));
  const overpaidCreditUsd = Math.max(0, Number((paidUsd - monthlyUsd).toFixed(2)));
  const effectiveDueUsd = balanceDueUsd > 0 ? balanceDueUsd : monthlyUsd;
  return {
    monthlyUsd,
    paidUsd,
    balanceDueUsd,
    overpaidCreditUsd,
    effectiveDueUsd,
    monthlyKsh: Number((monthlyUsd * kesRate).toFixed(2)),
    paidKsh: Number((paidUsd * kesRate).toFixed(2)),
    balanceDueKsh: Number((balanceDueUsd * kesRate).toFixed(2)),
    effectiveDueKsh: Number((effectiveDueUsd * kesRate).toFixed(2)),
    kesRate,
  };
}

function buildDerivBillingEmailHtml(params: {
  recipientName: string;
  badgeText: string;
  headline: string;
  introText: string;
  actionWarning: string;
  monthlyUsd: number;
  paidUsd: number;
  balanceDueUsd: number;
  kesRate: number;
}): string {
  const safeName = escapeEmailHtml(params.recipientName || 'Valued Trader');
  const safeBadge = escapeEmailHtml(params.badgeText);
  const safeHeadline = escapeEmailHtml(params.headline);
  const safeIntro = escapeEmailHtml(params.introText);
  const safeWarning = escapeEmailHtml(params.actionWarning);
  const issuedStr = new Date().toUTCString().replace('GMT', 'UTC');
  const year = new Date().getUTCFullYear();

  const monthlyUsdStr = formatUsd(params.monthlyUsd);
  const monthlyKshStr = formatKsh(params.monthlyUsd, params.kesRate);
  const paidUsdStr = formatUsd(params.paidUsd);
  const dueUsdStr = formatUsd(params.balanceDueUsd > 0 ? params.balanceDueUsd : params.monthlyUsd);
  const dueKshStr = formatKsh(params.balanceDueUsd > 0 ? params.balanceDueUsd : params.monthlyUsd, params.kesRate);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeHeadline}</title>
</head>
<body style="margin:0;padding:0;background-color:#F2F3F4;font-family:-apple-system,BlinkMacSystemFont,'IBM Plex Sans','Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#181C25;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F2F3F4;padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;background-color:#FFFFFF;border-radius:12px;overflow:hidden;border:1px solid #E5E7EB;box-shadow:0 4px 20px rgba(14,14,14,0.06);">
          <tr>
            <td style="background-color:#0E0E0E;padding:22px 28px;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td style="vertical-align:middle;">
                    <span style="font-size:28px;font-weight:900;font-style:italic;color:#FF444F;letter-spacing:-0.04em;line-height:1;">deriv</span>
                  </td>
                  <td align="right" style="vertical-align:middle;">
                    <span style="display:inline-block;padding:4px 10px;border-radius:4px;background-color:#1F232D;border:1px solid #333845;font-size:10px;font-weight:700;letter-spacing:0.08em;color:#E2E8F0;text-transform:uppercase;">
                      Account Billing Notice
                    </span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="height:4px;background-color:#FF444F;font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:30px 28px 26px;">
              <span style="display:inline-block;padding:4px 10px;border-radius:999px;background-color:#FEF2F2;border:1px solid #FECACA;font-size:10px;font-weight:700;letter-spacing:0.08em;color:#DC2626;text-transform:uppercase;">
                ${safeBadge}
              </span>

              <h1 style="margin:16px 0 8px;font-size:22px;font-weight:800;line-height:1.28;color:#0E0E0E;letter-spacing:-0.02em;">
                ${safeHeadline}
              </h1>
              <p style="margin:0 0 20px;font-size:12px;color:#64748B;">
                Issued ${escapeEmailHtml(issuedStr)}
              </p>

              <p style="margin:0 0 12px;font-size:15px;font-weight:600;color:#111827;">
                Dear ${safeName},
              </p>
              <p style="margin:0 0 18px;font-size:14px;line-height:1.65;color:#333333;">
                ${safeIntro}
              </p>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 20px;background-color:#FFF7ED;border:1px solid #FED7AA;border-radius:8px;">
                <tr>
                  <td style="padding:14px 16px;font-size:13px;line-height:1.6;color:#9A3412;font-weight:600;">
                    ${safeWarning}
                  </td>
                </tr>
              </table>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 20px;background-color:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px;">
                <tr>
                  <td style="padding:14px 16px;border-bottom:1px solid #E2E8F0;font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#475569;">
                    Subscription Balance Statement
                  </td>
                </tr>
                <tr>
                  <td style="padding:12px 16px;border-bottom:1px solid #F1F5F9;font-size:13px;color:#334155;">
                    <strong>Monthly Subscription Fee:</strong>
                    <span style="float:right;font-weight:700;color:#0F172A;">${escapeEmailHtml(monthlyUsdStr)} (${escapeEmailHtml(monthlyKshStr)})</span>
                  </td>
                </tr>
                <tr>
                  <td style="padding:12px 16px;border-bottom:1px solid #F1F5F9;font-size:13px;color:#334155;">
                    <strong>Already Paid:</strong>
                    <span style="float:right;font-weight:700;color:#059669;">${escapeEmailHtml(paidUsdStr)}</span>
                  </td>
                </tr>
                <tr>
                  <td style="padding:12px 16px;font-size:14px;color:#0F172A;">
                    <strong>Balance Payable:</strong>
                    <span style="float:right;font-weight:800;color:#DC2626;">${escapeEmailHtml(dueUsdStr)} (${escapeEmailHtml(dueKshStr)})</span>
                  </td>
                </tr>
              </table>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 8px;background-color:#0F172A;border-radius:8px;color:#FFFFFF;">
                <tr>
                  <td style="padding:16px 18px;">
                    <p style="margin:0 0 10px;font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#FF444F;">
                      Official Payment Instructions — DAN74TECH
                    </p>
                    <p style="margin:0 0 8px;font-size:14px;line-height:1.55;color:#F8FAFC;">
                      <strong>Option 1 (M-Pesa Direct):</strong> Send <strong>${escapeEmailHtml(dueKshStr)}</strong> (${escapeEmailHtml(dueUsdStr)}) to <strong>DAN74TECH — 0790435584</strong>.
                    </p>
                    <p style="margin:0;font-size:14px;line-height:1.55;color:#F8FAFC;">
                      <strong>Option 2 (Co-operative Bank Paybill):</strong> Paybill <strong>400200</strong> &middot; Account Number: <strong>01102089462001</strong> (<strong>COOP ACC. 01102089462001</strong>).
                    </p>
                  </td>
                </tr>
              </table>

              <p style="margin:18px 0 0;font-size:12px;line-height:1.6;color:#64748B;">
                Exchange reference: 1 USD = ${escapeEmailHtml(String(params.kesRate))} KSH. Once your payment to DAN74TECH is confirmed by administration, your account access and balance will be updated immediately.
              </p>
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

export async function sendSuspendedPaymentDemandEmail(user: BillingUserTarget): Promise<void> {
  const to = String(user?.email || '').trim().toLowerCase();
  if (!to || !to.includes('@')) return;

  const kesRate = await resolveKesRate();
  const billing = computeSubscriptionBalances(user?.subscription_fee_paid, kesRate);
  const dueUsdStr = formatUsd(billing.effectiveDueUsd);
  const dueKshStr = formatKsh(billing.effectiveDueUsd, kesRate);

  const subject = `Account Suspended: Payment Required (${formatUsd(billing.monthlyUsd)} Monthly / ${formatKsh(billing.monthlyUsd, kesRate)}) — DAN74TECH`;
  const htmlContent = buildDerivBillingEmailHtml({
    recipientName: String(user?.full_name || to.split('@')[0] || 'Trader'),
    badgeText: 'ACCOUNT SUSPENDED · PAYMENT REQUIRED',
    headline: 'Your Trading Account Has Been Suspended',
    introText: `A sign-in attempt was detected on your suspended trading account (${to}). Access remains blocked until your monthly subscription fee of 50 USD (${formatKsh(billing.monthlyUsd, kesRate)}) is settled in full.`,
    actionWarning: `Immediate Action Required: Please pay ${dueUsdStr} (${dueKshStr}) to DAN74TECH via 0790435584 OR COOP ACC. 01102089462001 (Paybill 400200) to reactivate your account.`,
    monthlyUsd: billing.monthlyUsd,
    paidUsd: billing.paidUsd,
    balanceDueUsd: billing.balanceDueUsd,
    kesRate,
  });

  await sendTransactionalEmail({
    to,
    toName: String(user?.full_name || to),
    template: 'suspended_payment_demand',
    subject,
    htmlContent,
  }).catch(() => {});
}

export async function sendFrozenTradeReminderEmail(
  user: BillingUserTarget,
  context?: { symbol?: string; source?: string }
): Promise<void> {
  const to = String(user?.email || '').trim().toLowerCase();
  if (!to || !to.includes('@')) return;

  const throttleKey = `${user?.id || to}`;
  const now = Date.now();
  const prevSent = frozenEmailCooldownByUser.get(throttleKey) || 0;
  if (now - prevSent < FROZEN_REMINDER_COOLDOWN_MS) {
    return;
  }
  frozenEmailCooldownByUser.set(throttleKey, now);

  const kesRate = await resolveKesRate();
  const billing = computeSubscriptionBalances(user?.subscription_fee_paid, kesRate);
  const dueUsdStr = formatUsd(billing.effectiveDueUsd);
  const dueKshStr = formatKsh(billing.effectiveDueUsd, kesRate);
  const tradeRef = context?.symbol ? ` on ${context.symbol}` : '';

  const subject = `Trading Frozen: Unpaid Balance Reminder (${dueUsdStr} / ${dueKshStr}) — DAN74TECH`;
  const htmlContent = buildDerivBillingEmailHtml({
    recipientName: String(user?.full_name || to.split('@')[0] || 'Trader'),
    badgeText: 'TRADING FROZEN · UNPAID BALANCE REMINDER',
    headline: 'Action Required: Clear Your Unpaid Balance to Resume Trading',
    introText: `You attempted to place a trade${tradeRef}, but trading execution on your account (${to}) is currently frozen due to an unpaid subscription balance owed to DAN74TECH.`,
    actionWarning: `Reminder: Outstanding balance of ${dueUsdStr} (${dueKshStr}) for the 50 USD Monthly fee must be paid to DAN74TECH 0790435584 OR COOP ACC. 01102089462001 via Paybill 400200 before trades can execute.`,
    monthlyUsd: billing.monthlyUsd,
    paidUsd: billing.paidUsd,
    balanceDueUsd: billing.balanceDueUsd,
    kesRate,
  });

  await sendTransactionalEmail({
    to,
    toName: String(user?.full_name || to),
    template: 'frozen_trade_reminder',
    subject,
    htmlContent,
  }).catch(() => {});
}

// =========================================================================
// SEPARATE QUANTUM ANALYSER BILLING ($20 USD / MONTH)
// Reuses exact same DAN74TECH billing template, KES conversion & email_logs
// =========================================================================

export const QUANTUM_MONTHLY_FEE_USD = 20;
const quantumFrozenEmailCooldownByUser = new Map<string, number>();

export interface QuantumBillingUserTarget {
  id?: number;
  email?: string | null;
  full_name?: string | null;
  quantum_fee_paid?: number | string | null;
  quantum_status?: string | null;
  quantum_suspended?: boolean | null;
}

export function computeQuantumSubscriptionBalances(paidRaw: unknown, kesRate = DEFAULT_KES_RATE) {
  const monthlyUsd = QUANTUM_MONTHLY_FEE_USD;
  const paidNum = Number(paidRaw ?? 0);
  const paidUsd = Number.isFinite(paidNum) && paidNum >= 0 ? Number(paidNum.toFixed(2)) : 0;
  const balanceDueUsd = Math.max(0, Number((monthlyUsd - paidUsd).toFixed(2)));
  const overpaidCreditUsd = Math.max(0, Number((paidUsd - monthlyUsd).toFixed(2)));
  const effectiveDueUsd = balanceDueUsd > 0 ? balanceDueUsd : monthlyUsd;
  return {
    monthlyUsd,
    paidUsd,
    balanceDueUsd,
    overpaidCreditUsd,
    effectiveDueUsd,
    monthlyKsh: Number((monthlyUsd * kesRate).toFixed(2)),
    paidKsh: Number((paidUsd * kesRate).toFixed(2)),
    balanceDueKsh: Number((balanceDueUsd * kesRate).toFixed(2)),
    effectiveDueKsh: Number((effectiveDueUsd * kesRate).toFixed(2)),
    kesRate,
  };
}

export async function sendQuantumSuspendedPaymentEmail(
  user: QuantumBillingUserTarget,
  options?: { bypassCooldown?: boolean }
): Promise<boolean> {
  const to = String(user?.email || '').trim().toLowerCase();
  if (!to || !to.includes('@')) return false;

  if (!options?.bypassCooldown) {
    const throttleKey = `q_susp_${user?.id || to}`;
    const now = Date.now();
    const prevSent = quantumFrozenEmailCooldownByUser.get(throttleKey) || 0;
    if (now - prevSent < FROZEN_REMINDER_COOLDOWN_MS) return false;
    quantumFrozenEmailCooldownByUser.set(throttleKey, now);
  }

  const kesRate = await resolveKesRate();
  const billing = computeQuantumSubscriptionBalances(user?.quantum_fee_paid, kesRate);
  const dueUsdStr = formatUsd(billing.effectiveDueUsd);
  const dueKshStr = formatKsh(billing.effectiveDueUsd, kesRate);

  const subject = `Quantum Analyser Suspended: Payment Required (${formatUsd(billing.monthlyUsd)} Monthly / ${formatKsh(billing.monthlyUsd, kesRate)}) — DAN74TECH`;
  const htmlContent = buildDerivBillingEmailHtml({
    recipientName: String(user?.full_name || to.split('@')[0] || 'Operator'),
    badgeText: 'QUANTUM ANALYSER SUSPENDED · PAYMENT REQUIRED',
    headline: 'Your Quantum Analyser Access Has Been Suspended',
    introText: `Access to the Quantum Analyser (DQI Scanner) for account (${to}) is currently suspended until your separate monthly Quantum Analyser subscription fee of 20 USD (${formatKsh(billing.monthlyUsd, kesRate)}) is settled in full.`,
    actionWarning: `Immediate Action Required: Please pay ${dueUsdStr} (${dueKshStr}) for Quantum Analyser to DAN74TECH via 0790435584 OR COOP ACC. 01102089462001 (Paybill 400200) to reactivate scanning and sign-in.`,
    monthlyUsd: billing.monthlyUsd,
    paidUsd: billing.paidUsd,
    balanceDueUsd: billing.balanceDueUsd,
    kesRate,
  });

  await sendTransactionalEmail({
    to,
    toName: String(user?.full_name || to),
    template: 'quantum_suspended_payment_demand',
    subject,
    htmlContent,
  }).catch(() => {});
  return true;
}

export async function sendQuantumFrozenScanReminderEmail(
  user: QuantumBillingUserTarget,
  context?: { symbol?: string; bypassCooldown?: boolean }
): Promise<boolean> {
  const to = String(user?.email || '').trim().toLowerCase();
  if (!to || !to.includes('@')) return false;

  if (!context?.bypassCooldown) {
    const throttleKey = `q_frz_${user?.id || to}`;
    const now = Date.now();
    const prevSent = quantumFrozenEmailCooldownByUser.get(throttleKey) || 0;
    if (now - prevSent < FROZEN_REMINDER_COOLDOWN_MS) return false;
    quantumFrozenEmailCooldownByUser.set(throttleKey, now);
  }

  const kesRate = await resolveKesRate();
  const billing = computeQuantumSubscriptionBalances(user?.quantum_fee_paid, kesRate);
  const dueUsdStr = formatUsd(billing.effectiveDueUsd);
  const dueKshStr = formatKsh(billing.effectiveDueUsd, kesRate);
  const scanRef = context?.symbol ? ` on ${context.symbol}` : '';

  const subject = `Quantum Scanning Frozen: Unpaid Balance Reminder (${dueUsdStr} / ${dueKshStr}) — DAN74TECH`;
  const htmlContent = buildDerivBillingEmailHtml({
    recipientName: String(user?.full_name || to.split('@')[0] || 'Operator'),
    badgeText: 'QUANTUM SCANNING FROZEN · PAYMENT REMINDER',
    headline: 'Action Required: Clear Your $20 Quantum Analyser Balance',
    introText: `A Quantum Analyser scan${scanRef} was blocked because scanning on your account (${to}) is currently frozen due to an unpaid Quantum Analyser subscription balance owed to DAN74TECH.`,
    actionWarning: `Reminder: Outstanding balance of ${dueUsdStr} (${dueKshStr}) for the separate 20 USD Monthly Quantum Analyser fee must be paid to DAN74TECH 0790435584 OR COOP ACC. 01102089462001 via Paybill 400200 before scanning can resume.`,
    monthlyUsd: billing.monthlyUsd,
    paidUsd: billing.paidUsd,
    balanceDueUsd: billing.balanceDueUsd,
    kesRate,
  });

  await sendTransactionalEmail({
    to,
    toName: String(user?.full_name || to),
    template: 'quantum_frozen_scan_reminder',
    subject,
    htmlContent,
  }).catch(() => {});
  return true;
}

const DAN74TECH_WHATSAPP_INTL = '254790435584';
const DAN74TECH_WHATSAPP_LOCAL = '0790435584';
const DAN74TECH_JOIN_MESSAGE = 'hi Dan74tech I would like to join either quantum analyser or TradeDeriv';
export const DAN74TECH_JOIN_WHATSAPP_URL = `https://wa.me/${DAN74TECH_WHATSAPP_INTL}?text=${encodeURIComponent(DAN74TECH_JOIN_MESSAGE)}`;

// Anti-abuse throttles for unauthenticated unknown-email login attempts
const unregisteredInviteByEmail = new Map<string, number>();
const unregisteredInviteByIp = new Map<string, { count: number; windowStart: number }>();
const UNREGISTERED_EMAIL_COOLDOWN_MS = 10 * 60 * 1000;
const UNREGISTERED_IP_WINDOW_MS = 10 * 60 * 1000;
const UNREGISTERED_IP_MAX_PER_WINDOW = 5;

function pruneUnregisteredThrottleMaps(now: number): void {
  if (unregisteredInviteByEmail.size > 1000) {
    for (const [k, ts] of unregisteredInviteByEmail) {
      if (now - ts >= UNREGISTERED_EMAIL_COOLDOWN_MS) unregisteredInviteByEmail.delete(k);
    }
  }
  if (unregisteredInviteByIp.size > 1000) {
    for (const [k, v] of unregisteredInviteByIp) {
      if (now - v.windowStart >= UNREGISTERED_IP_WINDOW_MS) unregisteredInviteByIp.delete(k);
    }
  }
}

export async function sendUnregisteredJoinEmail(params: {
  email: string;
  attemptedSurface: 'TradeDeriv' | 'Quantum Analyser';
  ipAddress?: string;
}): Promise<boolean> {
  const to = String(params.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(to)) return false;

  const now = Date.now();
  pruneUnregisteredThrottleMaps(now);

  const prevEmailTs = unregisteredInviteByEmail.get(to) || 0;
  if (now - prevEmailTs < UNREGISTERED_EMAIL_COOLDOWN_MS) return false;

  const ipKey = String(params.ipAddress || '').trim();
  if (ipKey && ipKey !== 'unknown') {
    const ipEntry = unregisteredInviteByIp.get(ipKey);
    if (ipEntry && now - ipEntry.windowStart < UNREGISTERED_IP_WINDOW_MS) {
      if (ipEntry.count >= UNREGISTERED_IP_MAX_PER_WINDOW) return false;
      ipEntry.count += 1;
    } else {
      unregisteredInviteByIp.set(ipKey, { count: 1, windowStart: now });
    }
  }

  unregisteredInviteByEmail.set(to, now);

  const safeEmail = escapeEmailHtml(to);
  const safeSurface = escapeEmailHtml(params.attemptedSurface);
  const safeWaUrl = escapeEmailHtml(DAN74TECH_JOIN_WHATSAPP_URL);
  const safeMsg = escapeEmailHtml(DAN74TECH_JOIN_MESSAGE);

  const bodyHtml = `
    <h1 style="margin:6px 0 22px;font-size:22px;font-weight:700;text-align:center;color:#FFFFFF;letter-spacing:-0.01em;">
      Account not registered
    </h1>
    <p style="margin:0 0 12px;font-size:14px;color:#E5E7EB;">Hi Trader,</p>
    <p style="margin:0 0 18px;font-size:14px;color:#D1D5DB;line-height:1.55;">
      We noticed a sign-in attempt on <strong>${safeSurface}</strong> using <strong style="color:#FFFFFF;">${safeEmail}</strong>, which is not yet registered or approved on our platform.
    </p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-collapse:collapse;margin:0 0 22px;border:1px solid #2A2E39;">
      <tr>
        <td width="40%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;color:#D1D5DB;text-align:center;">Email:</td>
        <td width="60%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;font-weight:600;color:#FFFFFF;text-align:center;">${safeEmail}</td>
      </tr>
      <tr>
        <td width="40%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;color:#D1D5DB;text-align:center;">Platform:</td>
        <td width="60%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;font-weight:600;color:#FFFFFF;text-align:center;">${safeSurface}</td>
      </tr>
      <tr>
        <td width="40%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;color:#D1D5DB;text-align:center;">Status:</td>
        <td width="60%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;font-weight:600;color:#FBBF24;text-align:center;">Unregistered / Not Approved</td>
      </tr>
      <tr>
        <td width="40%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;color:#D1D5DB;text-align:center;">WhatsApp Contact:</td>
        <td width="60%" style="padding:11px 14px;border:1px solid #2A2E39;font-size:13px;font-weight:600;color:#FFFFFF;text-align:center;">DAN74TECH (${DAN74TECH_WHATSAPP_LOCAL})</td>
      </tr>
    </table>
    <p style="margin:0 0 18px;font-size:14px;color:#D1D5DB;line-height:1.55;">
      To join either <strong>Quantum Analyser</strong> or <strong>TradeDeriv</strong>, tap the WhatsApp button below to message DAN74TECH directly with a pre-filled request:
    </p>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 18px;">
      <tr>
        <td align="center">
          <a href="${safeWaUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:13px 26px;background-color:#25D366;color:#0B0C10;font-size:14px;font-weight:800;text-decoration:none;border-radius:6px;">
            Message DAN74TECH on WhatsApp (${DAN74TECH_WHATSAPP_LOCAL})
          </a>
        </td>
      </tr>
    </table>
    <p style="margin:0 0 10px;font-size:12px;color:#9CA3AF;line-height:1.5;text-align:center;">
      Pre-filled message: &ldquo;${safeMsg}&rdquo;
    </p>
    <p style="margin:0 0 6px;font-size:11.5px;color:#9CA3AF;line-height:1.5;text-align:center;word-break:break-all;">
      Or open this link: <a href="${safeWaUrl}" target="_blank" rel="noopener noreferrer" style="color:#FF444F;text-decoration:none;">${safeWaUrl}</a>
    </p>
  `;

  const subject = `Account Not Registered — Join Quantum Analyser or TradeDeriv via DAN74TECH`;
  const htmlContent = buildDerivDarkEmailHtml({
    title: 'Join Quantum Analyser or TradeDeriv',
    bodyHtml,
  });

  await sendTransactionalEmail({
    to,
    toName: to.split('@')[0] || 'Trader',
    template: 'unregistered_join_invite',
    subject,
    htmlContent,
  }).catch(() => {});
  return true;
}


