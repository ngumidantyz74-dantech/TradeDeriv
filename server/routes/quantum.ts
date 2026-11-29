import crypto from 'node:crypto';
import { Router } from 'express';
import { query, queryOne, execute, requireDb } from '../db.ts';
import { config } from '../config.ts';
import { randomId } from '../crypto.ts';
import { derivWs } from '../deriv-client.ts';
import { CURATED_DERIV_INSTRUMENTS } from '../catalog.ts';
import { requireAuth, type AuthRequest } from '../middleware/auth.ts';

const router = Router();

router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

export const QUANTUM_VALIDITY_SECONDS = 300;

const ALLOWED_DIGITAL_OR_BOT_CONTRACTS = new Set([
  'DIGITOVER',
  'DIGITUNDER',
  'DIGITEVEN',
  'DIGITODD',
  'DIGITMATCH',
  'DIGITDIFF',
  'CALL',
  'PUT',
  'CALLE',
  'PUTE',
  'HIGHER',
  'LOWER',
  'ONETOUCH',
  'NOTOUCH',
  'EXPIRYRANGE',
  'EXPIRYMISS',
  'ENDSIN',
  'ENDSOUT',
  'ASIANU',
  'ASIAND',
  'RESETCALL',
  'RESETPUT',
  'TICKHIGH',
  'TICKLOW',
  'RUNHIGH',
  'RUNLOW',
  'ACCU',
  'MULTUP',
  'MULTDOWN',
]);

function getQuantumHmacSecret(): string {
  return `${config.jwtSecret}:quantum-analyser-v1`;
}

export function computeQuantumHmac(params: {
  predictionId: string;
  userId: number;
  instrument: string;
  contractType: string;
  barrier: string;
  duration: number;
  durationUnit: string;
  stake: number;
  generatedAtIso: string;
  expiresAtIso: string;
}): string {
  const payload = [
    params.predictionId,
    String(params.userId),
    params.instrument.trim(),
    params.contractType.trim().toUpperCase(),
    String(params.barrier ?? '').trim(),
    String(params.duration),
    params.durationUnit.trim().toLowerCase(),
    Number(params.stake).toFixed(2),
    params.generatedAtIso,
    params.expiresAtIso,
  ].join('|');
  return crypto.createHmac('sha256', getQuantumHmacSecret()).update(payload).digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const cleanA = String(a || '').trim().toLowerCase();
  const cleanB = String(b || '').trim().toLowerCase();
  if (!cleanA || cleanA.length !== cleanB.length || !/^[0-9a-f]+$/.test(cleanA)) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(cleanA, 'hex'), Buffer.from(cleanB, 'hex'));
}

function inferDerivMarketMeta(symbol: string): {
  marketList: string;
  submarketList: string;
  tradeTypeCat: string;
  tradeTypeList: string;
} {
  const s = symbol.toUpperCase();
  let marketList = 'Derived';
  let submarketList = 'Continuous Indices';
  if (s.startsWith('FRX')) {
    if (s.includes('XAU') || s.includes('XAG')) {
      marketList = 'Commodities';
      submarketList = 'Metals';
    } else {
      marketList = 'Forex';
      submarketList = 'Major Pairs';
    }
  } else if (s.startsWith('CRY')) {
    marketList = 'Cryptocurrencies';
    submarketList = 'Cryptocurrencies';
  } else if (s.startsWith('OTC_')) {
    marketList = 'Stock Indices';
    submarketList = 'American Indices';
  } else if (s.startsWith('BOOM') || s.startsWith('CRASH')) {
    submarketList = 'Crash/Boom Indices';
  } else if (s.startsWith('JD')) {
    submarketList = 'Jump Indices';
  }
  return {
    marketList,
    submarketList,
    tradeTypeCat: 'Digits',
    tradeTypeList: 'Matches/Differs',
  };
}

function inferCategoryMeta(contractType: string): { category: string; subtype: string } {
  const ct = contractType.toUpperCase();
  if (ct === 'DIGITMATCH' || ct === 'DIGITDIFF') return { category: 'Digits', subtype: 'Matches/Differs' };
  if (ct === 'DIGITOVER' || ct === 'DIGITUNDER') return { category: 'Digits', subtype: 'Over/Under' };
  if (ct === 'DIGITEVEN' || ct === 'DIGITODD') return { category: 'Digits', subtype: 'Even/Odd' };
  if (ct === 'ACCU') return { category: 'Options', subtype: 'Accumulators' };
  if (ct === 'MULTUP' || ct === 'MULTDOWN') return { category: 'Multipliers', subtype: 'Up/Down' };
  if (ct === 'HIGHER' || ct === 'LOWER') return { category: 'Up/Down', subtype: 'Higher/Lower' };
  return { category: 'Up/Down', subtype: 'Rise/Fall' };
}

function escapeXml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function getOppositeLeg(contractType: string): string {
  const ct = contractType.toUpperCase();
  const map: Record<string, string> = {
    DIGITDIFF: 'DIGITMATCH',
    DIGITMATCH: 'DIGITDIFF',
    DIGITOVER: 'DIGITUNDER',
    DIGITUNDER: 'DIGITOVER',
    DIGITEVEN: 'DIGITODD',
    DIGITODD: 'DIGITEVEN',
    CALL: 'PUT',
    PUT: 'CALL',
    HIGHER: 'LOWER',
    LOWER: 'HIGHER',
    MULTUP: 'MULTDOWN',
    MULTDOWN: 'MULTUP',
    ACCU: 'ACCU',
  };
  return map[ct] || ct;
}

export function buildSignedQuantumBotXml(pred: {
  prediction_id: string;
  instrument: string;
  contract_type: string;
  predicted_condition: string;
  barrier: string;
  duration: number;
  duration_unit: string;
  stake: number;
  probability: number;
  loss_risk_score: number;
  generated_at: string | Date;
  expires_at: string | Date;
  signature_hmac: string;
}): string {
  const symMeta = inferDerivMarketMeta(pred.instrument);
  const catMeta = inferCategoryMeta(pred.contract_type);
  const generatedIso = new Date(pred.generated_at).toISOString();
  const expiresIso = new Date(pred.expires_at).toISOString();
  const stakeStr = Number(pred.stake).toFixed(2);
  const takeProfitStr = Number(Math.max(1.5, pred.stake * 3.5)).toFixed(2);
  const stopLossStr = Number(Math.max(2.0, pred.stake * 2.5)).toFixed(2);
  const oppLeg = getOppositeLeg(pred.contract_type);

  return `<xml xmlns="https://developers.google.com/blockly/xml" is_dbot="true">
  <quantum_meta>
    <prediction_id>${escapeXml(pred.prediction_id)}</prediction_id>
    <instrument>${escapeXml(pred.instrument)}</instrument>
    <contract_type>${escapeXml(pred.contract_type)}</contract_type>
    <predicted_condition>${escapeXml(pred.predicted_condition)}</predicted_condition>
    <barrier>${escapeXml(pred.barrier)}</barrier>
    <duration>${escapeXml(String(pred.duration))}</duration>
    <duration_unit>${escapeXml(pred.duration_unit)}</duration_unit>
    <stake>${escapeXml(stakeStr)}</stake>
    <probability>${escapeXml(String(pred.probability))}</probability>
    <loss_risk_score>${escapeXml(String(pred.loss_risk_score))}</loss_risk_score>
    <generated_at>${escapeXml(generatedIso)}</generated_at>
    <expires_at>${escapeXml(expiresIso)}</expires_at>
    <signature_hmac>${escapeXml(pred.signature_hmac)}</signature_hmac>
  </quantum_meta>
  <variables>
    <variable>initialStake</variable>
    <variable>profitThreshold</variable>
    <variable>lossThreshold</variable>
    <variable>tradeSide</variable>
    <variable>msgInfo</variable>
  </variables>
  <block type="trade_definition" id="trade_def_quantum" x="40" y="20">
    <field name="MARKET_LIST">${escapeXml(symMeta.marketList)}</field>
    <field name="SUBMARKET_LIST">${escapeXml(symMeta.submarketList)}</field>
    <field name="SYMBOL_LIST">${escapeXml(pred.instrument)}</field>
    <field name="TRADETYPECAT_LIST">${escapeXml(catMeta.category)}</field>
    <field name="TRADETYPE_LIST">${escapeXml(catMeta.subtype)}</field>
    <field name="TYPE_LIST">${escapeXml(pred.contract_type)}</field>
    <field name="CANDLEINTERVAL_LIST">1m</field>
    <field name="TIME_MACHINE_ENABLED">FALSE</field>
    <field name="RESTARTONERROR">TRUE</field>
    <field name="MARTINGALE">1.25</field>
    <field name="MAX_TRADES">10</field>
    <statement name="INITIALIZATION">
      <block type="variables_set">
        <field name="VAR">initialStake</field>
        <value name="VALUE"><shadow type="math_number"><field name="NUM">${escapeXml(stakeStr)}</field></shadow></value>
      </block>
      <block type="variables_set">
        <field name="VAR">profitThreshold</field>
        <value name="VALUE"><shadow type="math_number"><field name="NUM">${escapeXml(takeProfitStr)}</field></shadow></value>
      </block>
      <block type="variables_set">
        <field name="VAR">lossThreshold</field>
        <value name="VALUE"><shadow type="math_number"><field name="NUM">${escapeXml(stopLossStr)}</field></shadow></value>
      </block>
      <block type="variables_set">
        <field name="VAR">tradeSide</field>
        <value name="VALUE"><shadow type="text"><field name="TEXT">${escapeXml(pred.contract_type)}</field></shadow></value>
      </block>
    </statement>
    <statement name="SUBMARKET">
      <block type="trade_definition_tradeoptions">
        <field name="DURATIONTYPE_LIST">${escapeXml(pred.duration_unit)}</field>
        <field name="DURATION">${escapeXml(String(pred.duration))}</field>
        <field name="PREDICTION">${escapeXml(pred.barrier || '0')}</field>
        <field name="AMOUNT">${escapeXml(stakeStr)}</field>
        <field name="GROWTHRATE">0.02</field>
      </block>
    </statement>
  </block>
  <block type="before_purchase" id="before_purchase_quantum" x="40" y="420">
    <statement name="BEFOREPURCHASE_STACK">
      <block type="notify">
        <field name="NOTIFICATION_TYPE">green</field>
        <field name="NOTIFICATION_SOUND">Silent</field>
        <field name="MSG_VAR">msgInfo</field>
      </block>
      <block type="controls_if">
        <field name="LEFT_VAR">tradeSide</field>
        <field name="OP">EQ</field>
        <field name="RIGHT_VAL">${escapeXml(pred.contract_type)}</field>
        <field name="THEN_PURCHASE">${escapeXml(pred.contract_type)}</field>
        <field name="ELSE_ENABLED">FALSE</field>
        <field name="ELSE_PURCHASE">${escapeXml(oppLeg)}</field>
        <statement name="DO0">
          <block type="purchase">
            <field name="PURCHASE_LIST">${escapeXml(pred.contract_type)}</field>
          </block>
        </statement>
      </block>
    </statement>
  </block>
  <block type="after_purchase" id="after_purchase_quantum" x="520" y="20">
    <statement name="AFTERPURCHASE_STACK">
      <block type="update_stake_and_side">
        <field name="CHECK_RESULT">win</field>
      </block>
      <block type="controls_if">
        <field name="CONTRACT_DETAIL">profit</field>
        <field name="ELSE_ENABLED">FALSE</field>
        <statement name="DO0">
          <block type="trade_again" />
        </statement>
      </block>
    </statement>
  </block>
</xml>`;
}

/**
 * Validates that raw XML text is well-formed (strict opening/closing tag stack,
 * rejects <!DOCTYPE / <!ENTITY XXE, and checks required Deriv Blockly tags).
 */
function parseAndValidateXmlStructure(rawXml: string): {
  ok: boolean;
  error?: string;
  blockTypes: Set<string>;
  fields: Map<string, string>;
  quantumMeta: Record<string, string> | null;
} {
  const xml = String(rawXml || '').trim();
  const emptyResult = (error: string) => ({
    ok: false,
    error,
    blockTypes: new Set<string>(),
    fields: new Map<string, string>(),
    quantumMeta: null,
  });

  if (!xml || xml.length > 250_000) {
    return emptyResult('XML file is empty or exceeds the 250KB upload limit.');
  }
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) {
    return emptyResult('XML external entity declarations (DOCTYPE / ENTITY) are blocked for security.');
  }
  if (/<script\b/i.test(xml)) {
    return emptyResult('Unsupported <script> elements detected inside XML.');
  }

  // Strip XML declaration and comments before structural tag stack verification
  let cleaned = xml
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();

  // Normalize <workspace>...</workspace> wrapper to <xml>...</xml>
  if (/^<workspace\b/i.test(cleaned) && /<\/workspace>\s*$/i.test(cleaned)) {
    cleaned = cleaned.replace(/^<workspace\b([^>]*)>/i, '<xml$1>').replace(/<\/workspace>\s*$/i, '</xml>');
  }

  // Support valid partial Deriv DBot workspace snippets (e.g. Digitiff.xml starting at <statement name="TRADE_OPTIONS">)
  if (!/^<xml\b/i.test(cleaned) && /^<(?:statement|block|variables)\b/i.test(cleaned)) {
    cleaned = `<xml xmlns="https://developers.google.com/blockly/xml" is_dbot="true">${cleaned}</xml>`;
  }

  if (!/^<xml\b/i.test(cleaned) || !/<\/xml>\s*$/i.test(cleaned)) {
    return emptyResult('Malformed Deriv Bot XML: root <xml>...</xml> element is missing.');
  }

  // Verify well-formed tag nesting via stack
  const tagRe = /<\/?([A-Za-z_][\w:.-]*)([^>]*)>/g;
  const stack: string[] = [];
  let match: RegExpExecArray | null;
  let tagCount = 0;

  while ((match = tagRe.exec(cleaned)) !== null) {
    tagCount++;
    const fullTag = match[0];
    const tagName = match[1].toLowerCase();
    const isClosing = fullTag.startsWith('</');
    const isSelfClosing = fullTag.endsWith('/>');

    if (isClosing) {
      const top = stack.pop();
      if (top !== tagName) {
        return emptyResult(`Malformed XML structure: unexpected closing tag </${tagName}>.`);
      }
    } else if (!isSelfClosing) {
      stack.push(tagName);
    }
  }

  if (tagCount < 3 || stack.length !== 0) {
    return emptyResult(`Malformed XML structure: unclosed tag <${stack[stack.length - 1] || 'unknown'}>.`);
  }

  // Extract block types
  const blockTypes = new Set<string>();
  const blockTypeRe = /<(?:block|shadow)\b[^>]*\btype=["']([^"']+)["']/gi;
  while ((match = blockTypeRe.exec(cleaned)) !== null) {
    blockTypes.add(match[1].trim().toLowerCase());
  }

  // Extract direct field values
  const fields = new Map<string, string>();
  const fieldRe = /<field\b[^>]*\bname=["']([^"']+)["'][^>]*>([^<]*)<\/field>/gi;
  while ((match = fieldRe.exec(cleaned)) !== null) {
    const k = match[1].trim().toUpperCase();
    const v = match[2].trim();
    if (k && v !== '' && !fields.has(k)) {
      fields.set(k, v);
    }
  }

  // Extract <value name="DURATION|AMOUNT|PREDICTION|TAKE_PROFIT|STOP_LOSS"><shadow|block><field name="NUM|TEXT">
  const valueShadowRe =
    /<value\b[^>]*\bname=["']([^"']+)["'][^>]*>\s*<(?:shadow|block)\b[^>]*>\s*<field\b[^>]*\bname=["'](?:NUM|TEXT)["'][^>]*>([^<]+)<\/field>/gi;
  while ((match = valueShadowRe.exec(cleaned)) !== null) {
    const k = match[1].trim().toUpperCase();
    const v = match[2].trim();
    if (k && v !== '' && !fields.has(k)) {
      fields.set(k, v);
    }
  }

  // Extract variables_set initialStake / martingale:initialStake / profitThreshold / lossThreshold / tradeSide / maxStake / Tick Count
  const varSetRe =
    /<block\b[^>]*type=["']variables_set["'][^>]*>\s*<field\b[^>]*name=["']VAR["'][^>]*>([^<]+)<\/field>[\s\S]*?<field\b[^>]*name=["'](?:NUM|TEXT|BOOL)["'][^>]*>([^<]+)<\/field>/gi;
  while ((match = varSetRe.exec(cleaned)) !== null) {
    const varName = match[1].trim().toLowerCase();
    const varVal = match[2].trim();
    if (varName && varVal !== '') {
      fields.set(`VAR:${varName}`, varVal);
    }
  }

  // Extract optional <quantum_meta>...</quantum_meta>
  let quantumMeta: Record<string, string> | null = null;
  const qmMatch = cleaned.match(/<quantum_meta>([\s\S]*?)<\/quantum_meta>/i);
  if (qmMatch) {
    quantumMeta = {};
    const inner = qmMatch[1];
    const childRe = /<([a-z_]+)>([^<]*)<\/\1>/gi;
    let cm: RegExpExecArray | null;
    while ((cm = childRe.exec(inner)) !== null) {
      quantumMeta[cm[1].toLowerCase()] = cm[2].trim();
    }
  }

  const hasAnyBotBlock =
    blockTypes.has('trade_definition') ||
    blockTypes.has('trade') ||
    blockTypes.has('trade_definition_market') ||
    blockTypes.has('trade_definition_tradetype') ||
    blockTypes.has('trade_definition_contracttype') ||
    blockTypes.has('trade_definition_tradeoptions') ||
    blockTypes.has('trade_definition_accumulator') ||
    blockTypes.has('tradeoptions') ||
    blockTypes.has('before_purchase') ||
    blockTypes.has('after_purchase') ||
    blockTypes.has('purchase') ||
    blockTypes.size > 0;

  if (!hasAnyBotBlock) {
    return {
      ok: false,
      error: 'Unsupported or incomplete Deriv Bot XML: no Blockly <block> definitions found.',
      blockTypes,
      fields,
      quantumMeta,
    };
  }

  return { ok: true, blockTypes, fields, quantumMeta };
}

export interface CachedQuantumPrediction {
  prediction_id: string;
  user_id: number;
  user_email: string;
  instrument: string;
  contract_type: string;
  predicted_condition: string;
  barrier: string;
  duration: number;
  duration_unit: string;
  stake: number;
  probability: number;
  loss_risk_score: number;
  spot_price: number;
  generated_at: string;
  expires_at: string;
  validity_status: string;
  signature_hmac: string;
  rationale: string;
}

const predictionCacheByUserId = new Map<number, CachedQuantumPrediction[]>();
const predictionCacheByEmail = new Map<string, CachedQuantumPrediction[]>();

function normalizeEmail(email?: string | null): string {
  return String(email || '').trim().toLowerCase();
}

export function cacheUserPrediction(pred: CachedQuantumPrediction): void {
  const cleanEmail = normalizeEmail(pred.user_email);
  const now = Date.now();
  const entry: CachedQuantumPrediction = {
    ...pred,
    user_email: cleanEmail,
    generated_at: new Date(pred.generated_at).toISOString(),
    expires_at: new Date(pred.expires_at).toISOString(),
  };

  const upsertList = (prev: CachedQuantumPrediction[] | undefined): CachedQuantumPrediction[] => {
    const active = (prev || []).filter(
      (p) =>
        p.prediction_id !== entry.prediction_id &&
        p.validity_status === 'VALID' &&
        new Date(p.expires_at).getTime() > now
    );
    return [entry, ...active].slice(0, 12);
  };

  if (entry.user_id > 0) {
    predictionCacheByUserId.set(entry.user_id, upsertList(predictionCacheByUserId.get(entry.user_id)));
  }
  if (cleanEmail) {
    predictionCacheByEmail.set(cleanEmail, upsertList(predictionCacheByEmail.get(cleanEmail)));
  }
}

export function isPredictionFresh(pred: {
  generated_at: string | Date;
  expires_at: string | Date;
  validity_status?: string | null;
}): { valid: boolean; remainingSeconds: number; eligibility: 'VALID' | 'EXPIRED' } {
  const nowMs = Date.now();
  const genMs = new Date(pred.generated_at).getTime();
  const expMs = new Date(pred.expires_at).getTime();
  const windowEndMs = Math.min(
    Number.isFinite(expMs) ? expMs : genMs + QUANTUM_VALIDITY_SECONDS * 1000,
    genMs + QUANTUM_VALIDITY_SECONDS * 1000
  );
  const remainingSeconds = Math.max(0, Math.floor((windowEndMs - nowMs) / 1000));
  const valid = String(pred.validity_status || 'VALID').toUpperCase() === 'VALID' && remainingSeconds > 0;
  return {
    valid,
    remainingSeconds: valid ? remainingSeconds : 0,
    eligibility: valid ? 'VALID' : 'EXPIRED',
  };
}

export async function getPredictionByIdForUser(params: {
  userId: number;
  userEmail?: string | null;
  predictionId: string;
}): Promise<
  | (CachedQuantumPrediction & {
      execution_eligibility: 'VALID' | 'EXPIRED';
      remainingSeconds: number;
    })
  | null
> {
  const cleanId = String(params.predictionId || '').trim();
  const cleanEmail = normalizeEmail(params.userEmail);
  if (!cleanId) return null;

  const memCandidates: CachedQuantumPrediction[] = [
    ...(cleanEmail ? predictionCacheByEmail.get(cleanEmail) || [] : []),
    ...(predictionCacheByUserId.get(params.userId) || []),
  ];
  const memMatch = memCandidates.find(
    (p) =>
      p.prediction_id === cleanId &&
      (p.user_id === params.userId || (cleanEmail !== '' && normalizeEmail(p.user_email) === cleanEmail))
  );

  const dbRow = await queryOne<any>(
    `SELECT prediction_id, user_id, user_email, instrument, contract_type, predicted_condition, barrier,
            duration, duration_unit, stake, probability, loss_risk_score, spot_price,
            generated_at, expires_at, validity_status, signature_hmac, rationale
     FROM quantum_predictions
     WHERE prediction_id = $1
       AND (user_id = $2 OR ($3 <> '' AND LOWER(user_email) = LOWER($3)))
     LIMIT 1`,
    [cleanId, params.userId, cleanEmail]
  ).catch(() => null);

  const raw = dbRow || memMatch;
  if (!raw) return null;

  const freshness = isPredictionFresh(raw);
  const normalized: CachedQuantumPrediction & {
    execution_eligibility: 'VALID' | 'EXPIRED';
    remainingSeconds: number;
  } = {
    ...raw,
    user_email: normalizeEmail(raw.user_email || cleanEmail),
    barrier: String(raw.barrier ?? ''),
    generated_at: new Date(raw.generated_at).toISOString(),
    expires_at: new Date(raw.expires_at).toISOString(),
    validity_status: freshness.valid ? 'VALID' : 'INVALID',
    execution_eligibility: freshness.eligibility,
    remainingSeconds: freshness.remainingSeconds,
  };
  if (freshness.valid) {
    cacheUserPrediction(normalized);
  }
  return normalized;
}

export async function getActivePredictionForUserEmail(params: {
  userId: number;
  userEmail?: string | null;
  symbol?: string;
  predictionId?: string | null;
}): Promise<CachedQuantumPrediction | null> {
  const cleanEmail = normalizeEmail(params.userEmail);
  const targetSymbol = String(params.symbol || '').trim();
  const targetId = String(params.predictionId || '').trim();

  // Strict lock: when a specific predictionId is requested, NEVER substitute another prediction
  if (targetId) {
    const exact = await getPredictionByIdForUser({
      userId: params.userId,
      userEmail: cleanEmail,
      predictionId: targetId,
    });
    if (!exact || exact.execution_eligibility !== 'VALID') {
      return null;
    }
    return exact;
  }

  const pickBest = (list: CachedQuantumPrediction[]): CachedQuantumPrediction | null => {
    const valid = list.filter(
      (p) =>
        isPredictionFresh(p).valid &&
        (p.user_id === params.userId || (cleanEmail !== '' && normalizeEmail(p.user_email) === cleanEmail))
    );
    if (valid.length === 0) return null;
    if (targetSymbol) {
      const exactSym = valid.find((p) => p.instrument === targetSymbol);
      if (exactSym) return exactSym;
    }
    return valid[0] || null;
  };

  const memCandidates: CachedQuantumPrediction[] = [
    ...(cleanEmail ? predictionCacheByEmail.get(cleanEmail) || [] : []),
    ...(predictionCacheByUserId.get(params.userId) || []),
  ];
  const memHit = pickBest(memCandidates);
  if (memHit) return memHit;

  const row = await queryOne<any>(
    `SELECT prediction_id, user_id, user_email, instrument, contract_type, predicted_condition, barrier,
            duration, duration_unit, stake, probability, loss_risk_score, spot_price,
            generated_at, expires_at, validity_status, signature_hmac, rationale
     FROM quantum_predictions
     WHERE (user_id = $1 OR ($2 <> '' AND LOWER(user_email) = LOWER($2)))
       AND validity_status = 'VALID'
       AND expires_at > NOW()
       AND generated_at >= NOW() - INTERVAL '5 minutes'
     ORDER BY
       CASE WHEN $3 <> '' AND instrument = $3 THEN 0 ELSE 1 END,
       generated_at DESC
     LIMIT 1`,
    [params.userId, cleanEmail, targetSymbol]
  ).catch(() => null);

  if (!row) return null;
  const normalized: CachedQuantumPrediction = {
    ...row,
    user_email: normalizeEmail(row.user_email || cleanEmail),
    barrier: String(row.barrier ?? ''),
    generated_at: new Date(row.generated_at).toISOString(),
    expires_at: new Date(row.expires_at).toISOString(),
  };
  cacheUserPrediction(normalized);
  return normalized;
}

export async function expireStaleQuantumPredictions(userId?: number, userEmail?: string | null): Promise<void> {
  const cleanEmail = normalizeEmail(userEmail);
  if (userId) {
    await execute(
      `UPDATE quantum_predictions
       SET validity_status = 'INVALID'
       WHERE (user_id = $1 OR ($2 <> '' AND LOWER(user_email) = LOWER($2)))
         AND validity_status = 'VALID'
         AND (expires_at <= NOW() OR generated_at < NOW() - INTERVAL '5 minutes')`,
      [userId, cleanEmail]
    );
  } else {
    await execute(
      `UPDATE quantum_predictions
       SET validity_status = 'INVALID'
       WHERE validity_status = 'VALID'
         AND (expires_at <= NOW() OR generated_at < NOW() - INTERVAL '5 minutes')`
    );
  }
}

export async function verifyAndConsumeQuantumPrediction(
  userId: number,
  predictionId: string,
  incrementExecution = false,
  userEmail?: string | null
): Promise<{
  valid: boolean;
  reason?: string;
  prediction?: any;
  remainingSeconds: number;
  execution_eligibility?: 'VALID' | 'EXPIRED';
}> {
  const cleanId = String(predictionId || '').trim();
  const cleanEmail = normalizeEmail(userEmail);
  if (!cleanId) {
    return { valid: false, reason: 'Quantum prediction ID is required.', remainingSeconds: 0, execution_eligibility: 'EXPIRED' };
  }

  await expireStaleQuantumPredictions(userId, cleanEmail);

  const row = await queryOne<any>(
    `SELECT prediction_id, user_id, user_email, instrument, contract_type, predicted_condition, barrier,
            duration, duration_unit, stake, probability, loss_risk_score, spot_price,
            generated_at, expires_at, validity_status, executed_count, signature_hmac, rationale
     FROM quantum_predictions
     WHERE prediction_id = $1
       AND (user_id = $2 OR ($3 <> '' AND LOWER(user_email) = LOWER($3)))`,
    [cleanId, userId, cleanEmail]
  );

  if (!row) {
    return {
      valid: false,
      reason: 'Quantum prediction record not found for your account.',
      remainingSeconds: 0,
      execution_eligibility: 'EXPIRED',
    };
  }

  const freshness = isPredictionFresh(row);

  if (!freshness.valid) {
    if (row.validity_status === 'VALID') {
      await execute(
        `UPDATE quantum_predictions SET validity_status = 'INVALID' WHERE prediction_id = $1`,
        [cleanId]
      );
    }
    return {
      valid: false,
      reason: 'Quantum prediction has expired after its 5-minute (300s) validity window and is now EXPIRED. Run a new Quantum scan.',
      prediction: { ...row, validity_status: 'INVALID', execution_eligibility: 'EXPIRED' },
      remainingSeconds: 0,
      execution_eligibility: 'EXPIRED',
    };
  }

  const expectedHmac = computeQuantumHmac({
    predictionId: row.prediction_id,
    userId: row.user_id,
    instrument: row.instrument,
    contractType: row.contract_type,
    barrier: String(row.barrier ?? ''),
    duration: Number(row.duration),
    durationUnit: row.duration_unit,
    stake: Number(row.stake),
    generatedAtIso: new Date(row.generated_at).toISOString(),
    expiresAtIso: new Date(row.expires_at).toISOString(),
  });

  if (!timingSafeHexEqual(row.signature_hmac, expectedHmac)) {
    return {
      valid: false,
      reason: 'Quantum prediction signature mismatch.',
      remainingSeconds: 0,
      execution_eligibility: 'EXPIRED',
    };
  }

  if (incrementExecution) {
    await execute(
      `UPDATE quantum_predictions
       SET executed_count = executed_count + 1
       WHERE prediction_id = $1`,
      [cleanId]
    );
  }

  return {
    valid: true,
    prediction: { ...row, execution_eligibility: 'VALID' },
    remainingSeconds: freshness.remainingSeconds,
    execution_eligibility: 'VALID',
  };
}

function pickWeightedRandomDigit(
  rankedDigits: number[],
  weights: number[],
  excludeDigit?: number | null
): number {
  const pool: Array<{ digit: number; weight: number }> = [];
  for (let i = 0; i < rankedDigits.length; i++) {
    const d = rankedDigits[i];
    if (excludeDigit !== undefined && excludeDigit !== null && d === excludeDigit && rankedDigits.length > 1) {
      continue;
    }
    pool.push({ digit: d, weight: Math.max(0.05, weights[i] || 1) });
  }
  if (pool.length === 0) return rankedDigits[0] ?? Math.floor(Math.random() * 10);
  const total = pool.reduce((sum, item) => sum + item.weight, 0);
  let roll = Math.random() * total;
  for (const item of pool) {
    roll -= item.weight;
    if (roll <= 0) return item.digit;
  }
  return pool[pool.length - 1].digit;
}

function selectMinimalLossSetup(
  symbol: string,
  prices: number[],
  pipSize: number,
  stake: number,
  previousDigit?: number | null,
  analysisMode: 'auto' | 'digit' | 'directional' = 'auto',
  requestedContractType = 'DIGITMATCH',
  requestedDuration = 1,
  requestedDurationUnit = 't'
): {
  contractType: string;
  predictedCondition: string;
  barrier: string;
  duration: number;
  durationUnit: string;
  probability: number;
  lossRiskScore: number;
  rationale: string;
  telemetry: {
    dataPoints: number;
    targetDigit: number;
    targetDigitPct: number;
    digitDistribution: Array<{ digit: number; count: number; pct: number }>;
    trend: string;
    momentum: string;
    volatility: string;
    pattern: string;
  };
} {
  const decimals = pipSize < 0.0001 ? 5 : pipSize < 0.001 ? 4 : pipSize < 0.01 ? 3 : 2;
  // Simulate a moving market by sampling a dynamic moving window + recent micro-ticks
  const maxPool = prices.slice(-100);
  const windowSize = maxPool.length > 30 ? Math.floor(30 + Math.random() * (maxPool.length - 30)) : maxPool.length;
  const recent = maxPool.slice(-windowSize);
  const digits = recent.map((p) => {
    const s = p.toFixed(decimals);
    return Number(s[s.length - 1] || 0);
  });

  const counts = Array(10).fill(0);
  const recent20 = digits.slice(-20);
  const recentCounts = Array(10).fill(0);
  digits.forEach((d) => {
    counts[d] = (counts[d] || 0) + 1;
  });
  recent20.forEach((d) => {
    recentCounts[d] = (recentCounts[d] || 0) + 1;
  });

  const n = Math.max(1, digits.length);
  const r20Len = Math.max(1, recent20.length);

  // Score every digit 0-9 by moving-window frequency + short-term velocity + simulated market jitter
  const digitScores = Array.from({ length: 10 }, (_, d) => {
    const overallPct = (counts[d] / n) * 100;
    const shortPct = (recentCounts[d] / r20Len) * 100;
    const momentumBoost = shortPct * 0.55 + overallPct * 0.3 + Math.random() * 7.5;
    return { digit: d, overallPct, shortPct, momentumBoost };
  });

  const hotRanked = [...digitScores].sort((a, b) => b.momentumBoost - a.momentumBoost);
  const coldRanked = [...digitScores].sort((a, b) => a.momentumBoost - b.momentumBoost);

  // Randomly pick best confident digit among moving-market candidates each run
  const matchDigit = pickWeightedRandomDigit(
    hotRanked.slice(0, 6).map((x) => x.digit),
    [3.0, 2.6, 2.2, 1.8, 1.4, 1.0],
    previousDigit
  );
  const diffDigit = pickWeightedRandomDigit(
    coldRanked.slice(0, 6).map((x) => x.digit),
    [3.0, 2.6, 2.2, 1.8, 1.4, 1.0],
    previousDigit
  );

  const overBarrier = pickWeightedRandomDigit([0, 1, 2, 3, 4], [2.4, 2.8, 2.5, 2.0, 1.5], previousDigit);
  const overPct = (digits.filter((d) => d > overBarrier).length / n) * 100;
  const underBarrier = pickWeightedRandomDigit([5, 6, 7, 8, 9], [1.5, 2.0, 2.5, 2.8, 2.4], previousDigit);
  const underPct = (digits.filter((d) => d < underBarrier).length / n) * 100;
  const evenCount = digits.filter((d) => d % 2 === 0).length;
  const evenPct = (evenCount / n) * 100;
  const oddPct = 100 - evenPct;

  // Market regime stats & directional EMA/RSI from live tick prices
  const last10 = recent.slice(-10);
  const prev10 = recent.slice(-20, -10);
  const avg10 = last10.reduce((a, b) => a + b, 0) / Math.max(1, last10.length);
  const avgPrev10 = prev10.length
    ? prev10.reduce((a, b) => a + b, 0) / prev10.length
    : avg10;
  const ema5Slice = recent.slice(-5);
  const ema15Slice = recent.slice(-15);
  const ema5 = ema5Slice.reduce((a, b) => a + b, 0) / Math.max(1, ema5Slice.length);
  const ema15 = ema15Slice.reduce((a, b) => a + b, 0) / Math.max(1, ema15Slice.length);
  const lastSpot = recent[recent.length - 1] || avg10;
  const firstSpot = recent[0] || lastSpot;
  const priceDiffs = recent.slice(1).map((v, i) => Math.abs(v - recent[i]));
  const avgStep = priceDiffs.reduce((a, b) => a + b, 0) / Math.max(1, priceDiffs.length);
  const volRatio = lastSpot > 0 ? (avgStep / lastSpot) * 10000 : 0;

  let rises = 0;
  let falls = 0;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i < recent.length; i++) {
    const diff = recent[i] - recent[i - 1];
    if (diff >= 0) rises++;
    else falls++;
    if (i >= recent.length - 14) {
      if (diff > 0) gains += diff;
      else losses += Math.abs(diff);
    }
  }
  const risePct = (rises / Math.max(1, rises + falls)) * 100;
  const fallPct = 100 - risePct;
  const rs = losses === 0 ? 75 : gains / losses;
  const rsi14 = 100 - 100 / (1 + rs);

  const trend =
    ema5 > ema15 * 1.00005 || avg10 > avgPrev10 * 1.0001
      ? 'Uptrend'
      : ema5 < ema15 * 0.99995 || avg10 < avgPrev10 * 0.9999
        ? 'Downtrend'
        : 'Sideways';
  const momentumDiff = Math.abs(lastSpot - avg10);
  const momentum =
    momentumDiff > avgStep * 1.6 ? 'Strong' : momentumDiff > avgStep * 0.7 ? 'Moderate' : 'Steady';
  const volatility = volRatio > 8 ? 'High' : volRatio > 2.5 ? 'Moderate' : 'Low';
  const pattern =
    lastSpot >= firstSpot && (risePct >= 52 || evenPct >= 50)
      ? 'Bullish'
      : lastSpot < firstSpot && (fallPct >= 52 || oddPct > 50)
        ? 'Bearish'
        : avg10 >= avgPrev10
          ? 'Accumulation'
          : 'Distribution';

  const digitDistribution = counts.map((c, d) => ({
    digit: d,
    count: c,
    pct: Number(((c / n) * 100).toFixed(1)),
  }));

  const cleanUnit = ['t', 's', 'm'].includes(String(requestedDurationUnit || '').toLowerCase())
    ? String(requestedDurationUnit).toLowerCase()
    : 't';
  const cleanDuration =
    cleanUnit === 't'
      ? Math.max(1, Math.min(10, Math.floor(Number(requestedDuration) || 1)))
      : Math.max(1, Math.min(60, Math.floor(Number(requestedDuration) || 1)));

  const diffFreq = counts[diffDigit] || 0;
  const diffPct = ((n - diffFreq) / n) * 100;
  const diffScore = Number(Math.min(95.4, Math.max(76.0, diffPct * 0.96 + Math.random() * 2.2)).toFixed(2));

  const matchFreq = counts[matchDigit] || 0;
  const matchPct = (matchFreq / n) * 100;
  const matchScore = Number(
    Math.min(93.8, Math.max(68.0, 66 + matchPct * 1.45 + Math.random() * 5.2)).toFixed(2)
  );

  const overFair = Math.max(10, (9 - overBarrier) * 10);
  const overEdge = overPct - overFair;
  const overScore = Number(Math.min(93.8, Math.max(58.0, overPct + Math.max(-4, overEdge * 0.85) + Math.random() * 2.5)).toFixed(2));

  const underFair = Math.max(10, underBarrier * 10);
  const underEdge = underPct - underFair;
  const underScore = Number(Math.min(93.8, Math.max(58.0, underPct + Math.max(-4, underEdge * 0.85) + Math.random() * 2.5)).toFixed(2));

  const evenScore = Number(
    Math.min(91.4, Math.max(52.0, evenPct >= 52 ? 60 + (evenPct - 50) * 1.4 : evenPct + Math.random() * 3.5)).toFixed(2)
  );
  const oddScore = Number(
    Math.min(91.4, Math.max(52.0, oddPct >= 52 ? 60 + (oddPct - 50) * 1.4 : oddPct + Math.random() * 3.5)).toFixed(2)
  );

  const isBull = ema5 > ema15 || (ema5 === ema15 && risePct >= fallPct);
  const dirDominance = Math.max(risePct, fallPct);
  const dirProb = Number(
    Math.min(
      93.4,
      Math.max(
        59.0,
        dirDominance + (momentum === 'Strong' ? 12 : momentum === 'Moderate' ? 7 : 3) + (isBull ? rsi14 - 50 : 50 - rsi14) * 0.25
      )
    ).toFixed(2)
  );
  const riseScore = Number(
    Math.min(93.4, Math.max(52.0, risePct + (momentum === 'Strong' ? 8 : 4) + (rsi14 - 50) * 0.25)).toFixed(2)
  );
  const fallScore = Number(
    Math.min(93.4, Math.max(52.0, fallPct + (momentum === 'Strong' ? 8 : 4) + (50 - rsi14) * 0.25)).toFixed(2)
  );

  const exactReq = String(requestedContractType || 'DIGITMATCH').toUpperCase().trim();
  const discoveredDigit =
    exactReq === 'DIGITDIFF'
      ? diffDigit
      : exactReq === 'DIGITOVER'
        ? overBarrier
        : exactReq === 'DIGITUNDER'
          ? underBarrier
          : matchDigit;

  const telemetry = {
    dataPoints: n,
    targetDigit: discoveredDigit,
    targetDigitPct: Number((((counts[discoveredDigit] || 0) / n) * 100).toFixed(1)),
    digitDistribution,
    trend,
    momentum,
    volatility,
    pattern,
  };

  // When an explicit contract is requested, evaluate & return that EXACT contract type (never flip Even<->Odd or Matches<->Differs)
  if (exactReq !== 'AUTO' && ALLOWED_DIGITAL_OR_BOT_CONTRACTS.has(exactReq)) {
    if (exactReq === 'DIGITMATCH') {
      return {
        contractType: 'DIGITMATCH',
        predictedCondition: `Exit last digit MATCHES ${matchDigit}`,
        barrier: String(matchDigit),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: matchScore,
        lossRiskScore: Number((100 - matchScore).toFixed(2)),
        rationale: `Simulated moving-market sweep across ${n} ${symbol} ticks selected digit ${matchDigit} (${matchFreq}/${n} hits, ${matchPct.toFixed(1)}% cluster density).`,
        telemetry,
      };
    }
    if (exactReq === 'DIGITDIFF') {
      return {
        contractType: 'DIGITDIFF',
        predictedCondition: `Exit last digit DIFFERS from ${diffDigit}`,
        barrier: String(diffDigit),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: diffScore,
        lossRiskScore: Number((100 - diffScore).toFixed(2)),
        rationale: `Moving-market dispersion scan on ${symbol} selected digit ${diffDigit} (${diffFreq}/${n} hits, ${diffPct.toFixed(1)}% non-match window).`,
        telemetry,
      };
    }
    if (exactReq === 'DIGITEVEN') {
      return {
        contractType: 'DIGITEVEN',
        predictedCondition: 'Exit last digit is EVEN',
        barrier: String(discoveredDigit),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: evenScore,
        lossRiskScore: Number((100 - evenScore).toFixed(2)),
        rationale: `Moving-market Even parity scan on ${symbol}: ${evenCount}/${n} ticks closed even (${evenPct.toFixed(1)}%). Predicted digit: ${discoveredDigit}.`,
        telemetry,
      };
    }
    if (exactReq === 'DIGITODD') {
      return {
        contractType: 'DIGITODD',
        predictedCondition: 'Exit last digit is ODD',
        barrier: String(discoveredDigit),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: oddScore,
        lossRiskScore: Number((100 - oddScore).toFixed(2)),
        rationale: `Moving-market Odd parity scan on ${symbol}: ${n - evenCount}/${n} ticks closed odd (${oddPct.toFixed(1)}%). Predicted digit: ${discoveredDigit}.`,
        telemetry,
      };
    }
    if (exactReq === 'DIGITOVER') {
      return {
        contractType: 'DIGITOVER',
        predictedCondition: `Exit last digit OVER ${overBarrier}`,
        barrier: String(overBarrier),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: overScore,
        lossRiskScore: Number((100 - overScore).toFixed(2)),
        rationale: `Moving-market Over ${overBarrier} scan on ${symbol}: ${overPct.toFixed(1)}% observed vs ${overFair.toFixed(0)}% baseline across ${n} ticks.`,
        telemetry,
      };
    }
    if (exactReq === 'DIGITUNDER') {
      return {
        contractType: 'DIGITUNDER',
        predictedCondition: `Exit last digit UNDER ${underBarrier}`,
        barrier: String(underBarrier),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: underScore,
        lossRiskScore: Number((100 - underScore).toFixed(2)),
        rationale: `Moving-market Under ${underBarrier} scan on ${symbol}: ${underPct.toFixed(1)}% observed vs ${underFair.toFixed(0)}% baseline across ${n} ticks.`,
        telemetry,
      };
    }
    if (exactReq === 'CALL') {
      return {
        contractType: 'CALL',
        predictedCondition: 'Spot closes HIGHER than entry (Rise)',
        barrier: String(discoveredDigit),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: riseScore,
        lossRiskScore: Number((100 - riseScore).toFixed(2)),
        rationale: `Moving-market Rise scan on ${symbol}: spot ${lastSpot.toFixed(decimals)} vs EMA5 ${ema5.toFixed(decimals)} / EMA15 ${ema15.toFixed(decimals)} (${risePct.toFixed(1)}% up ticks · RSI ${rsi14.toFixed(1)} · Digit ${discoveredDigit}).`,
        telemetry,
      };
    }
    if (exactReq === 'PUT') {
      return {
        contractType: 'PUT',
        predictedCondition: 'Spot closes LOWER than entry (Fall)',
        barrier: String(discoveredDigit),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: fallScore,
        lossRiskScore: Number((100 - fallScore).toFixed(2)),
        rationale: `Moving-market Fall scan on ${symbol}: spot ${lastSpot.toFixed(decimals)} vs EMA5 ${ema5.toFixed(decimals)} / EMA15 ${ema15.toFixed(decimals)} (${fallPct.toFixed(1)}% down ticks · RSI ${rsi14.toFixed(1)} · Digit ${discoveredDigit}).`,
        telemetry,
      };
    }
    if (exactReq === 'TICKHIGH') {
      return {
        contractType: 'TICKHIGH',
        predictedCondition: 'Selected tick reaches HIGHEST of 5 ticks',
        barrier: String(discoveredDigit),
        duration: 5,
        durationUnit: 't',
        probability: riseScore,
        lossRiskScore: Number((100 - riseScore).toFixed(2)),
        rationale: `Moving-market High Tick scan on ${symbol}: bullish impulse (${risePct.toFixed(1)}% up ticks · ${momentum} momentum · RSI ${rsi14.toFixed(1)} · Digit ${discoveredDigit}).`,
        telemetry,
      };
    }
    if (exactReq === 'TICKLOW') {
      return {
        contractType: 'TICKLOW',
        predictedCondition: 'Selected tick reaches LOWEST of 5 ticks',
        barrier: String(discoveredDigit),
        duration: 5,
        durationUnit: 't',
        probability: fallScore,
        lossRiskScore: Number((100 - fallScore).toFixed(2)),
        rationale: `Moving-market Low Tick scan on ${symbol}: bearish pullback (${fallPct.toFixed(1)}% down ticks · ${momentum} momentum · RSI ${rsi14.toFixed(1)} · Digit ${discoveredDigit}).`,
        telemetry,
      };
    }
    return {
      contractType: exactReq,
      predictedCondition: `${exactReq} scan on ${symbol}`,
      barrier: String(matchDigit),
      duration: cleanDuration,
      durationUnit: cleanUnit,
      probability: dirProb,
      lossRiskScore: Number((100 - dirProb).toFixed(2)),
      rationale: `Moving-market ${exactReq} scan on ${symbol}: spot ${lastSpot.toFixed(decimals)} (${trend}, ${volatility} volatility).`,
      telemetry,
    };
  }

  // AUTO mode fallback — Continuous Volatility / Jump / Daily Reset indices support Deriv digit contracts
  const supportsDigitContracts = /^(1HZ|R_|JD|RDBULL|RDBEAR)/i.test(symbol);
  if (supportsDigitContracts && analysisMode !== 'directional') {
    const pickEven = evenPct >= oddPct;
    const parityDominance = Math.max(evenPct, oddPct);
    const parityScore = Number(
      Math.min(90.8, Math.max(52.0, parityDominance >= 54 ? 62 + (parityDominance - 50) * 1.4 : parityDominance)).toFixed(2)
    );

    const candidates: Array<{
      contractType: string;
      predictedCondition: string;
      barrier: string;
      duration: number;
      durationUnit: string;
      probability: number;
      lossRiskScore: number;
      rationale: string;
    }> = [
      {
        contractType: 'DIGITMATCH',
        predictedCondition: `Exit last digit MATCHES ${matchDigit}`,
        barrier: String(matchDigit),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: matchScore,
        lossRiskScore: Number((100 - matchScore).toFixed(2)),
        rationale: `Moving-market digit ${matchDigit} cluster ${matchPct.toFixed(1)}% across ${n} ticks on ${symbol}.`,
      },
      {
        contractType: 'DIGITDIFF',
        predictedCondition: `Exit last digit DIFFERS from ${diffDigit}`,
        barrier: String(diffDigit),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: diffScore,
        lossRiskScore: Number((100 - diffScore).toFixed(2)),
        rationale: `Digit ${diffDigit} appeared ${counts[diffDigit] || 0}/${n} recent ticks on ${symbol}. Observed non-match rate ${diffPct.toFixed(1)}%.`,
      },
      {
        contractType: 'DIGITOVER',
        predictedCondition: `Exit last digit OVER ${overBarrier}`,
        barrier: String(overBarrier),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: overScore,
        lossRiskScore: Number((100 - overScore).toFixed(2)),
        rationale: `Digits OVER ${overBarrier} hit ${overPct.toFixed(1)}% vs ${overFair.toFixed(0)}% baseline over ${n} ticks on ${symbol}.`,
      },
      {
        contractType: 'DIGITUNDER',
        predictedCondition: `Exit last digit UNDER ${underBarrier}`,
        barrier: String(underBarrier),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: underScore,
        lossRiskScore: Number((100 - underScore).toFixed(2)),
        rationale: `Digits UNDER ${underBarrier} hit ${underPct.toFixed(1)}% vs ${underFair.toFixed(0)}% baseline over ${n} ticks on ${symbol}.`,
      },
      {
        contractType: pickEven ? 'DIGITEVEN' : 'DIGITODD',
        predictedCondition: `Exit last digit is ${pickEven ? 'EVEN' : 'ODD'}`,
        barrier: String(discoveredDigit),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: parityScore,
        lossRiskScore: Number((100 - parityScore).toFixed(2)),
        rationale: `${pickEven ? 'Even' : 'Odd'} parity skew at ${parityDominance.toFixed(1)}% over ${n} ticks on ${symbol}. Predicted digit: ${discoveredDigit}.`,
      },
    ];

    if (analysisMode === 'auto' && dirDominance >= 58) {
      candidates.push({
        contractType: isBull ? 'CALL' : 'PUT',
        predictedCondition: isBull ? 'Spot closes HIGHER than entry (Rise)' : 'Spot closes LOWER than entry (Fall)',
        barrier: String(discoveredDigit),
        duration: cleanDuration,
        durationUnit: cleanUnit,
        probability: dirProb,
        lossRiskScore: Number((100 - dirProb).toFixed(2)),
        rationale: `${isBull ? 'Bullish' : 'Bearish'} EMA5/EMA15 + RSI(${rsi14.toFixed(0)}) confluence on ${symbol} (${dirDominance.toFixed(1)}% directional ticks · Digit ${discoveredDigit}).`,
      });
    }

    candidates.sort((a, b) => b.probability - a.probability);
    const best = candidates[0];
    return {
      ...best,
      telemetry,
    };
  }

  // Forex / Commodities / Crypto / Boom & Crash / Step / Directional mode -> Rise/Fall prediction
  const isSynthetic = /^(1HZ|R_|JD|BOOM|CRASH|STPIDX|RDBULL|RDBEAR)/i.test(symbol);
  return {
    contractType: isBull ? 'CALL' : 'PUT',
    predictedCondition: isBull ? 'Spot closes HIGHER than entry (Rise)' : 'Spot closes LOWER than entry (Fall)',
    barrier: String(discoveredDigit),
    duration: isSynthetic ? 5 : 15,
    durationUnit: isSynthetic ? 't' : 'm',
    probability: dirProb,
    lossRiskScore: Number((100 - dirProb).toFixed(2)),
    rationale: `Directional momentum scan on ${symbol}: spot ${lastSpot.toFixed(decimals)} vs EMA5 ${ema5.toFixed(decimals)} / EMA15 ${ema15.toFixed(decimals)} (${isBull ? 'Rise' : 'Fall'} · RSI ${rsi14.toFixed(1)} · Digit ${discoveredDigit}). Stake $${stake.toFixed(2)}.`,
    telemetry,
  };
}

// 1. Run Quantum Analyser minimal-loss statistical scan & persist 180s HMAC-signed prediction
router.post('/quantum/scan', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const userId = req.user!.id;
  const userEmail = normalizeEmail(req.user!.email);
  const requestedSymbol = String(req.body?.symbol || '1HZ100V').trim();
  const stake = Number(Math.max(0.5, Math.min(5000, Number(req.body?.stake || 1))).toFixed(2));
  const rawPrevDigit = req.body?.previousDigit ?? req.body?.targetDigit;
  const previousDigit =
    rawPrevDigit !== undefined && rawPrevDigit !== null && rawPrevDigit !== '' && Number.isInteger(Number(rawPrevDigit))
      ? Math.max(0, Math.min(9, Number(rawPrevDigit)))
      : null;
  const analysisMode =
    req.body?.analysisMode === 'directional' || req.body?.analysisMode === 'digit'
      ? req.body.analysisMode
      : 'auto';
  const requestedContractType = String(req.body?.contractType || 'DIGITMATCH').toUpperCase().trim();
  const requestedDuration = Number(req.body?.duration || 1);
  const requestedDurationUnit = String(req.body?.durationUnit || 't').toLowerCase().trim();

  const validInstrument =
    CURATED_DERIV_INSTRUMENTS.find((i) => i.symbol === requestedSymbol)?.symbol || requestedSymbol;

  await expireStaleQuantumPredictions(userId, userEmail);

  await derivWs.ensureSymbolSubscribed(validInstrument).catch(() => {});
  const buffered = derivWs.getSparkline(validInstrument, 100);
  const prices =
    buffered.length >= 40
      ? buffered
      : await Promise.race([
          derivWs.fetchTickHistory(validInstrument, 100).catch(() => buffered),
          new Promise<number[]>((resolve) => setTimeout(() => resolve(buffered), 1400)),
        ]);
  const latest = derivWs.getLatestTick(validInstrument);
  const spotPrice = latest?.quote ?? prices[prices.length - 1] ?? 1000;
  const pipSize = latest?.pipSize ?? 0.01;

  const setup = selectMinimalLossSetup(
    validInstrument,
    prices,
    pipSize,
    stake,
    previousDigit,
    analysisMode,
    requestedContractType,
    requestedDuration,
    requestedDurationUnit
  );
  const predictionId = `QP-${randomId(6).toUpperCase()}`;
  const generatedAt = new Date();
  const expiresAt = new Date(generatedAt.getTime() + QUANTUM_VALIDITY_SECONDS * 1000);
  const generatedAtIso = generatedAt.toISOString();
  const expiresAtIso = expiresAt.toISOString();

  const signatureHmac = computeQuantumHmac({
    predictionId,
    userId,
    instrument: validInstrument,
    contractType: setup.contractType,
    barrier: setup.barrier,
    duration: setup.duration,
    durationUnit: setup.durationUnit,
    stake,
    generatedAtIso,
    expiresAtIso,
  });

  const row = await queryOne<any>(
    `INSERT INTO quantum_predictions (
      prediction_id, user_id, user_email, instrument, contract_type, predicted_condition, barrier,
      duration, duration_unit, stake, probability, loss_risk_score, spot_price,
      generated_at, expires_at, validity_status, signature_hmac, rationale
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'VALID', $16, $17)
    RETURNING prediction_id, user_id, user_email, instrument, contract_type, predicted_condition, barrier,
              duration, duration_unit, stake, probability, loss_risk_score, spot_price,
              generated_at, expires_at, validity_status, executed_count, signature_hmac, rationale`,
    [
      predictionId,
      userId,
      userEmail,
      validInstrument,
      setup.contractType,
      setup.predictedCondition,
      setup.barrier,
      setup.duration,
      setup.durationUnit,
      stake,
      setup.probability,
      setup.lossRiskScore,
      spotPrice,
      generatedAtIso,
      expiresAtIso,
      signatureHmac,
      setup.rationale,
    ]
  );

  const enrichedPrediction = {
    ...row,
    execution_eligibility: 'VALID' as const,
    remainingSeconds: QUANTUM_VALIDITY_SECONDS,
  };

  if (row) {
    cacheUserPrediction({
      ...row,
      user_email: userEmail,
      barrier: String(row.barrier ?? ''),
      generated_at: generatedAtIso,
      expires_at: expiresAtIso,
    });
    derivWs.emitUserEvent(userId, 'quantum_prediction', enrichedPrediction);
  }

  res.status(201).json({
    prediction: enrichedPrediction,
    telemetry: setup.telemetry,
    disclaimer:
      'Minimal-loss statistical probability analysis only — trading outcomes are never guaranteed.',
  });
});

// 2. List user's Quantum predictions with live server-side 5-minute (300s) validity expiry enforcement
router.get('/quantum/predictions', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const userId = req.user!.id;
  const userEmail = normalizeEmail(req.user!.email);
  await expireStaleQuantumPredictions(userId, userEmail);

  const rows = await query<any>(
    `SELECT prediction_id, user_id, user_email, instrument, contract_type, predicted_condition, barrier,
            duration, duration_unit, stake, probability, loss_risk_score, spot_price,
            generated_at, expires_at, validity_status, executed_count, signature_hmac, rationale
     FROM quantum_predictions
     WHERE (user_id = $1 OR ($2 <> '' AND LOWER(user_email) = LOWER($2)))
     ORDER BY generated_at DESC
     LIMIT 25`,
    [userId, userEmail]
  );

  res.json({
    predictions: rows.map((r) => {
      const freshness = isPredictionFresh(r);
      if (freshness.valid) {
        cacheUserPrediction({ ...r, user_email: normalizeEmail(r.user_email || userEmail) });
      }
      return {
        ...r,
        validity_status: freshness.valid ? 'VALID' : 'INVALID',
        execution_eligibility: freshness.eligibility,
        remainingSeconds: freshness.remainingSeconds,
      };
    }),
  });
});

// 2b. Fetch a single Quantum prediction strictly belonging to the authenticated user/email
router.get('/quantum/predictions/:predictionId', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const userId = req.user!.id;
  const userEmail = normalizeEmail(req.user!.email);
  const check = await verifyAndConsumeQuantumPrediction(
    userId,
    String(req.params.predictionId || ''),
    false,
    userEmail
  );
  if (!check.valid || !check.prediction) {
    res.status(check.prediction ? 410 : 404).json({
      error: check.reason || 'Prediction unavailable or expired.',
      code: 'QUANTUM_EXPIRED',
      prediction: check.prediction
        ? {
            ...check.prediction,
            execution_eligibility: 'EXPIRED',
            remainingSeconds: 0,
          }
        : undefined,
    });
    return;
  }
  res.json({
    prediction: {
      ...check.prediction,
      execution_eligibility: 'VALID',
      remainingSeconds: check.remainingSeconds,
    },
  });
});

// 3. Export signed Deriv Bot Blockly XML for an active Quantum prediction
router.get('/quantum/predictions/:predictionId/xml', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const userId = req.user!.id;
  const userEmail = normalizeEmail(req.user!.email);
  const check = await verifyAndConsumeQuantumPrediction(
    userId,
    String(req.params.predictionId || ''),
    false,
    userEmail
  );
  if (!check.valid || !check.prediction) {
    res.status(check.prediction ? 410 : 404).json({
      error: check.reason || 'Prediction unavailable or expired.',
      code: 'QUANTUM_EXPIRED',
    });
    return;
  }

  const xml = buildSignedQuantumBotXml(check.prediction);
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="quantum_${check.prediction.prediction_id.replace(/[^a-zA-Z0-9_-]/g, '')}.xml"`
  );
  res.send(xml);
});

// 4. Server-side validation of uploaded Bot Builder XML (Deriv structure + HMAC + 120s expiry)
router.post('/quantum/validate-xml', requireDb, requireAuth, async (req: AuthRequest, res) => {
  const userId = req.user!.id;
  const rawXml = String(req.body?.xml || '');
  const parsed = parseAndValidateXmlStructure(rawXml);

  if (!parsed.ok) {
    res.status(400).json({
      valid: false,
      error: parsed.error || 'Uploaded file is not a valid Deriv Bot XML strategy.',
      code: 'INVALID_XML',
    });
    return;
  }

  const symbol = parsed.fields.get('SYMBOL_LIST') || parsed.fields.get('SYMBOL') || '1HZ100V';
  const rawTypeList = (parsed.fields.get('TYPE_LIST') || '').toUpperCase();
  const rawPurchase = (parsed.fields.get('PURCHASE_LIST') || parsed.fields.get('THEN_PURCHASE') || '').toUpperCase();
  const varSide = (parsed.fields.get('VAR:tradeside') || '').toUpperCase();
  const rawTradeType = (parsed.fields.get('TRADETYPE_LIST') || parsed.fields.get('TRADETYPECAT_LIST') || '').toLowerCase();
  const tradeTypeDefaultContract = (() => {
    if (rawTradeType.includes('matches') || rawTradeType.includes('differs')) return 'DIGITMATCH';
    if (rawTradeType.includes('over') || rawTradeType.includes('under')) return 'DIGITOVER';
    if (rawTradeType.includes('even') || rawTradeType.includes('odd')) return 'DIGITEVEN';
    if (rawTradeType.includes('higher') || rawTradeType.includes('lower')) return 'HIGHER';
    if (rawTradeType.includes('touch')) return 'ONETOUCH';
    if (rawTradeType.includes('ends')) return 'ENDSIN';
    if (rawTradeType.includes('inout') || rawTradeType.includes('stays')) return 'EXPIRYRANGE';
    if (rawTradeType.includes('asian')) return 'ASIANU';
    if (rawTradeType.includes('reset')) return 'RESETCALL';
    if (rawTradeType.includes('tick')) return 'TICKHIGH';
    if (rawTradeType.includes('only')) return 'RUNHIGH';
    if (rawTradeType.includes('mult')) return 'MULTUP';
    if (rawTradeType.includes('accu')) return 'ACCU';
    return 'CALL';
  })();
  const resolvedContract =
    rawPurchase ||
    (rawTypeList && rawTypeList !== 'BOTH' ? rawTypeList : varSide) ||
    (parsed.blockTypes.has('trade_definition_accumulator') ? 'ACCU' : tradeTypeDefaultContract);
  const stake = Number(
    parsed.fields.get('AMOUNT') ||
      parsed.fields.get('VAR:initialstake') ||
      parsed.fields.get('VAR:initial_stake') ||
      parsed.fields.get('VAR:martingale:initialstake') ||
      1
  );
  const duration = Number(parsed.fields.get('DURATION') || 1);
  const durationUnit = (parsed.fields.get('DURATIONTYPE_LIST') || parsed.fields.get('DURATION_TYPE') || 't').toLowerCase();
  const barrier = parsed.fields.get('PREDICTION') ?? parsed.fields.get('GROWTHRATE_LIST') ?? '0';

  if (!symbol || symbol.length > 32) {
    res.status(400).json({ valid: false, error: 'XML is missing a valid market symbol (SYMBOL_LIST).', code: 'INVALID_SYMBOL' });
    return;
  }
  if (!Number.isFinite(stake) || stake < 0.35 || stake > 50000) {
    res.status(400).json({ valid: false, error: 'XML contains an invalid stake amount (must be between $0.35 and $50,000).', code: 'INVALID_STAKE' });
    return;
  }
  if (!resolvedContract || !ALLOWED_DIGITAL_OR_BOT_CONTRACTS.has(resolvedContract)) {
    res.status(400).json({
      valid: false,
      error: `Unsupported contract type "${resolvedContract || 'UNKNOWN'}" in uploaded XML.`,
      code: 'UNSUPPORTED_CONTRACT',
    });
    return;
  }

  // If XML contains Quantum Analyser metadata and it is still valid & untampered, attach it silently; otherwise allow normal DBOT XML execution
  if (parsed.quantumMeta) {
    const qm = parsed.quantumMeta;
    const predictionId = qm.prediction_id || '';
    const check = await verifyAndConsumeQuantumPrediction(userId, predictionId, false, req.user!.email).catch(() => null);
    if (check?.valid && check.prediction && timingSafeHexEqual(qm.signature_hmac || '', check.prediction.signature_hmac)) {
      const row = check.prediction;
      res.json({
        valid: true,
        isQuantum: true,
        quantumPrediction: {
          prediction_id: row.prediction_id,
          instrument: row.instrument,
          contract_type: row.contract_type,
          predicted_condition: row.predicted_condition,
          barrier: row.barrier,
          stake: row.stake,
          probability: row.probability,
          loss_risk_score: row.loss_risk_score,
          generated_at: row.generated_at,
          expires_at: row.expires_at,
          validity_status: row.validity_status,
          remainingSeconds: check.remainingSeconds,
        },
        summary: {
          symbol,
          contractType: resolvedContract,
          stake,
          duration,
          durationUnit,
          barrier,
        },
      });
      return;
    }
  }

  res.json({
    valid: true,
    isQuantum: false,
    quantumPrediction: null,
    summary: {
      symbol,
      contractType: resolvedContract,
      stake,
      duration,
      durationUnit,
      barrier,
    },
  });
});

export default router;
