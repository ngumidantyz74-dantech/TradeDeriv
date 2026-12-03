import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import { query } from './db.ts';

export type ClientIdKind = 'ROT' | 'DOT';

const VALID_ROT_RE = /^ROT[A-Z0-9]{5,24}$/;
const VALID_DOT_RE = /^DOT[A-Z0-9]{5,24}$/;

export function isValidPrefixedId(raw: unknown, prefix: ClientIdKind): boolean {
  const val = String(raw || '').trim().toUpperCase();
  return prefix === 'ROT' ? VALID_ROT_RE.test(val) : VALID_DOT_RE.test(val);
}

export function normalizePrefixedId(raw: unknown): string {
  return String(raw || '').trim().toUpperCase();
}

export function looksLikeUpstreamDerivId(raw: unknown): boolean {
  const val = String(raw || '').trim().toUpperCase();
  if (!val) return false;
  if (/^(ROT|DOT|TD|OWNER-|MT5-|CTRADER-)/.test(val)) return false;
  return /^(CR|CRW|MF|MLT|MX|VR|VRT|VRW|\d{4,})[A-Z0-9]*$/.test(val);
}

export function generateRandomPrefixedId(prefix: ClientIdKind, usedIds?: Set<string>): string {
  for (let attempt = 0; attempt < 64; attempt++) {
    const digits =
      attempt < 32
        ? String(crypto.randomInt(1_000_000, 10_000_000))
        : String(crypto.randomInt(10_000_000, 100_000_000)) + crypto.randomBytes(2).toString('hex').toUpperCase();
    const candidate = `${prefix}${digits}`;
    if (!usedIds || !usedIds.has(candidate)) {
      usedIds?.add(candidate);
      return candidate;
    }
  }
  const fallback = `${prefix}${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
  usedIds?.add(fallback);
  return fallback;
}

async function collectUsedIds(dbClient?: PoolClient): Promise<Set<string>> {
  const runSelect = async <T extends Record<string, any>>(sql: string): Promise<T[]> => {
    if (dbClient) {
      const res = await dbClient.query<T>(sql);
      return res.rows;
    }
    return query<T>(sql);
  };

  const used = new Set<string>();
  const userRows = await runSelect<{ deriv_client_id: string | null; demo_client_id: string | null }>(
    'SELECT deriv_client_id, demo_client_id FROM users'
  );
  for (const r of userRows) {
    const realId = normalizePrefixedId(r.deriv_client_id);
    const demoId = normalizePrefixedId(r.demo_client_id);
    if (realId) used.add(realId);
    if (demoId) used.add(demoId);
  }

  const accRows = await runSelect<{ deriv_login_id: string | null; deriv_account_id: string | null }>(
    'SELECT deriv_login_id, deriv_account_id FROM connected_accounts'
  );
  for (const a of accRows) {
    const l = normalizePrefixedId(a.deriv_login_id);
    const c = normalizePrefixedId(a.deriv_account_id);
    if (l) used.add(l);
    if (c) used.add(c);
  }
  return used;
}

export async function generateUniqueUserClientIds(dbClient?: PoolClient): Promise<{
  realClientId: string;
  demoClientId: string;
}> {
  const used = await collectUsedIds(dbClient);
  const realClientId = generateRandomPrefixedId('ROT', used);
  const demoClientId = generateRandomPrefixedId('DOT', used);
  return { realClientId, demoClientId };
}

export async function generateUniqueAccountId(isVirtual: boolean, dbClient?: PoolClient): Promise<string> {
  const used = await collectUsedIds(dbClient);
  return generateRandomPrefixedId(isVirtual ? 'DOT' : 'ROT', used);
}

/**
 * Ensures every existing user and connected_account in the database has a random, globally unique
 * Real (ROT...) or Demo (DOT...) ID without overwriting already-valid unique IDs on subsequent boots.
 */
export async function backfillAllClientAndAccountIds(dbClient: PoolClient): Promise<void> {
  const usersRes = await dbClient.query<{
    id: number;
    deriv_client_id: string | null;
    demo_client_id: string | null;
  }>('SELECT id, deriv_client_id, demo_client_id FROM users ORDER BY id ASC');

  const accRes = await dbClient.query<{
    id: number;
    user_id: number;
    deriv_login_id: string | null;
    deriv_account_id: string | null;
    external_deriv_login_id: string | null;
    is_virtual: boolean;
  }>(
    'SELECT id, user_id, deriv_login_id, deriv_account_id, external_deriv_login_id, is_virtual FROM connected_accounts ORDER BY id ASC'
  );

  const usedAll = new Set<string>();
  const keptRealClientIds = new Set<string>();
  const keptDemoClientIds = new Set<string>();
  const keptAccountIds = new Set<string>();

  for (const u of usersRes.rows) {
    const rId = normalizePrefixedId(u.deriv_client_id);
    if (isValidPrefixedId(rId, 'ROT') && !usedAll.has(rId)) {
      usedAll.add(rId);
      keptRealClientIds.add(rId);
    }
    const dId = normalizePrefixedId(u.demo_client_id);
    if (isValidPrefixedId(dId, 'DOT') && !usedAll.has(dId)) {
      usedAll.add(dId);
      keptDemoClientIds.add(dId);
    }
  }

  for (const a of accRes.rows) {
    const expectedPrefix: ClientIdKind = a.is_virtual ? 'DOT' : 'ROT';
    const lId = normalizePrefixedId(a.deriv_login_id);
    if (isValidPrefixedId(lId, expectedPrefix) && !usedAll.has(lId)) {
      usedAll.add(lId);
      keptAccountIds.add(lId);
    }
  }

  // Re-pass users and connected_accounts: preserve valid unique IDs (normalizing case),
  // replace missing/legacy/duplicate IDs with unique random ROT/DOT IDs.
  const assignedIds = new Set<string>();
  for (const u of usersRes.rows) {
    const rawReal = normalizePrefixedId(u.deriv_client_id);
    const rawDemo = normalizePrefixedId(u.demo_client_id);

    let nextReal = rawReal;
    if (!isValidPrefixedId(rawReal, 'ROT') || assignedIds.has(rawReal)) {
      nextReal = generateRandomPrefixedId('ROT', usedAll);
    }
    usedAll.add(nextReal);
    assignedIds.add(nextReal);

    let nextDemo = rawDemo;
    if (!isValidPrefixedId(rawDemo, 'DOT') || assignedIds.has(rawDemo)) {
      nextDemo = generateRandomPrefixedId('DOT', usedAll);
    }
    usedAll.add(nextDemo);
    assignedIds.add(nextDemo);

    if (nextReal !== String(u.deriv_client_id || '') || nextDemo !== String(u.demo_client_id || '')) {
      await dbClient.query(
        'UPDATE users SET deriv_client_id = $1, demo_client_id = $2, updated_at = NOW() WHERE id = $3',
        [nextReal, nextDemo, u.id]
      );
    }
  }

  for (const a of accRes.rows) {
    const expectedPrefix: ClientIdKind = a.is_virtual ? 'DOT' : 'ROT';
    const curLogin = normalizePrefixedId(a.deriv_login_id);
    const curAcc = normalizePrefixedId(a.deriv_account_id);
    const curExternal = String(a.external_deriv_login_id || '').trim();

    let nextId = curLogin;
    if (!isValidPrefixedId(curLogin, expectedPrefix) || assignedIds.has(curLogin)) {
      if (isValidPrefixedId(curAcc, expectedPrefix) && !assignedIds.has(curAcc)) {
        nextId = curAcc;
      } else {
        nextId = generateRandomPrefixedId(expectedPrefix, usedAll);
      }
    }
    usedAll.add(nextId);
    assignedIds.add(nextId);

    const nextExternal =
      curExternal ||
      (looksLikeUpstreamDerivId(a.deriv_login_id)
        ? String(a.deriv_login_id).trim()
        : looksLikeUpstreamDerivId(a.deriv_account_id)
          ? String(a.deriv_account_id).trim()
          : '');

    if (
      nextId !== String(a.deriv_login_id || '') ||
      nextId !== String(a.deriv_account_id || '') ||
      nextExternal !== curExternal
    ) {
      await dbClient.query(
        `UPDATE connected_accounts
         SET deriv_login_id = $1,
             deriv_account_id = $1,
             external_deriv_login_id = $2,
             updated_at = NOW()
         WHERE id = $3`,
        [nextId, nextExternal, a.id]
      );
    }
  }
}
