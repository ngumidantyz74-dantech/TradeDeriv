import crypto from 'node:crypto';
import { Router } from 'express';
import {
  ensureDatabaseSchema,
  execute,
  logAdminAction,
  query,
  queryOne,
  withTransaction,
} from '../db.ts';
import { requireAdmin, type AuthRequest } from '../middleware/auth.ts';
import { hashPasswordArgon2id } from '../password-hash.ts';
import { generateUid } from '../metat5/crypto.ts';
import {
  cancelBrokerOrder,
  closeBrokerPosition,
  modifyBrokerPosition,
} from '../metat5/broker-engine.ts';
import { invalidateBrokerInstrumentCache } from '../metat5/instruments.ts';
import { invalidateMetaT5AccountCaches } from '../metat5/service.ts';

const router = Router();

function clientIp(req: AuthRequest): string {
  return String(req.headers['x-forwarded-for'] || req.ip || 'unknown').split(',')[0].trim();
}

function sendAdminErr(res: any, err: unknown) {
  const status = Number((err as any)?.status || 500);
  const message = err instanceof Error ? err.message : 'Admin MT5 operation failed.';
  if (status >= 500) {
    console.error('[Admin MT5 API Error]:', message);
  }
  res.status(status >= 400 && status < 600 ? status : 500).json({ ok: false, error: message });
}

// ---------------------------------------------------------------------------
// 1. MT5 Accounts CRUD (with ledger-audited balance adjust & Argon2id reset)
// ---------------------------------------------------------------------------

router.get('/admin/mt5/accounts', requireAdmin, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSchema();
    const search = String(req.query.q || '').trim().toLowerCase();
    const mode = String(req.query.mode || 'all').toLowerCase();
    const status = String(req.query.status || 'all').toLowerCase();
    const server = String(req.query.server || '').trim();

    const conds: string[] = [];
    const vals: unknown[] = [];

    if (mode === 'demo') conds.push('a.is_virtual = TRUE');
    if (mode === 'real') conds.push('a.is_virtual = FALSE');
    if (status !== 'all') {
      vals.push(status);
      conds.push(`a.status = $${vals.length}`);
    }
    if (server) {
      vals.push(server);
      conds.push(`LOWER(COALESCE(a.mt5_server, '')) = LOWER($${vals.length})`);
    }
    if (search) {
      vals.push(`%${search}%`);
      const p = `$${vals.length}`;
      conds.push(`(LOWER(u.email) LIKE ${p} OR LOWER(COALESCE(u.full_name,'')) LIKE ${p} OR LOWER(a.metat5_account_ref) LIKE ${p} OR LOWER(COALESCE(a.mt5_login,'')) LIKE ${p})`);
    }

    const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
    const rows = await query<any>(
      `SELECT a.id, a.metat5_account_ref, a.user_id, a.external_login_id,
              a.mt5_login, a.mt5_server, a.mt5_broker_name, a.mt5_group, a.mt5_access_server,
              a.account_type, a.wallet_bucket, a.currency, a.is_virtual, a.leverage, a.status,
              a.swap_free, a.allocated_balance, a.reserved_margin, a.unrealized_pnl, a.equity,
              a.created_at, a.updated_at,
              (a.mt5_password_hash IS NOT NULL) AS has_mt5_password,
              u.email AS user_email, u.full_name AS user_name
       FROM metat5_accounts a
       LEFT JOIN users u ON u.id = a.user_id
       ${where}
       ORDER BY a.id DESC
       LIMIT 300`,
      vals
    );
    res.json({ ok: true, accounts: rows });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

router.post('/admin/mt5/accounts', requireAdmin, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSchema();
    const body = req.body || {};
    const userId = Number(body.userId);
    if (!Number.isSafeInteger(userId) || userId <= 0) {
      res.status(400).json({ ok: false, error: 'Valid userId is required.' });
      return;
    }
    const user = await queryOne<{ id: number; email: string }>('SELECT id, email FROM users WHERE id = $1', [userId]);
    if (!user) {
      res.status(404).json({ ok: false, error: 'User not found.' });
      return;
    }

    const isVirtual = Boolean(body.isVirtual);
    const serverName = String(body.mt5Server || (isVirtual ? 'Deriv-Demo' : 'Deriv-Server-02')).trim();
    const brokerName = String(body.mt5BrokerName || 'Deriv (SVG) LLC').trim();
    const groupName = String(body.mt5Group || (isVirtual ? 'demo\\SVG-Demo' : 'real\\SVG-Standard')).trim();
    const leverage = Math.min(2000, Math.max(1, Math.trunc(Number(body.leverage) || 1000)));
    const initialBalance = Math.max(0, Number(body.initialBalance ?? (isVirtual ? 10000 : 0)));
    const login = String(body.mt5Login || `${isVirtual ? '40' : '30'}${100000 + Math.floor(Math.random() * 899999)}`).trim();
    const accountRef = `MT5A_${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
    const rawPassword = typeof body.password === 'string' && body.password.trim() ? body.password : '';
    const passwordHash = rawPassword ? await hashPasswordArgon2id(rawPassword) : null;

    const created = await withTransaction(async (client) => {
      const ins = await client.query<any>(
        `INSERT INTO metat5_accounts
           (metat5_account_ref, user_id, external_login_id, mt5_login, mt5_server, mt5_broker_name,
            mt5_group, mt5_password_hash, mt5_access_server, account_type, wallet_bucket, currency,
            is_virtual, leverage, status, allocated_balance, equity)
         VALUES ($1,$2,$3,$3,$4,$5,$6,$7,$8,$9,$10,'USD',$11,$12,'active',$13,$13)
         RETURNING id, metat5_account_ref, user_id, mt5_login, mt5_server, mt5_broker_name, mt5_group,
                   is_virtual, leverage, status, allocated_balance, equity, created_at`,
        [
          accountRef,
          userId,
          login,
          serverName,
          brokerName,
          groupName,
          passwordHash,
          String(body.mt5AccessServer || 'Access Server').trim(),
          String(body.accountType || 'CFDs | Standard').trim(),
          String(body.walletBucket || 'mt5_standard').trim(),
          isVirtual,
          leverage,
          Number(initialBalance.toFixed(2)),
        ]
      );
      if (initialBalance > 0) {
        await client.query(
          `INSERT INTO metat5_ledger_entries
             (entry_uid, metat5_account_id, metat5_account_ref, user_id, entry_type, direction,
              amount, signed_amount, balance_before, balance_after, currency, source_bucket,
              reference_id, actor_type, actor_id, metadata_json)
           VALUES ($1,$2,$3,$4,'allocation','credit',$5,$5,0,$5,'USD','admin_adjustment',$6,'admin',$7,$8::jsonb)`,
          [
            generateUid('m5led'),
            ins.rows[0].id,
            accountRef,
            userId,
            Number(initialBalance.toFixed(2)),
            `adm_init_${crypto.randomBytes(6).toString('hex')}`,
            String(req.user!.id),
            JSON.stringify({ reason: 'Admin initial account provisioning' }),
          ]
        );
      }
      return ins.rows[0];
    });

    await logAdminAction(
      req.user!.id,
      'mt5_account_created',
      'metat5_accounts',
      accountRef,
      { userId, serverName, isVirtual, leverage, initialBalance },
      { ipAddress: clientIp(req), actionResult: 'success' }
    );
    invalidateMetaT5AccountCaches({ accountRef, userId });
    res.status(201).json({ ok: true, account: created });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

router.patch('/admin/mt5/accounts/:accountRef', requireAdmin, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSchema();
    const accountRef = req.params.accountRef.toUpperCase();
    const existing = await queryOne<any>('SELECT * FROM metat5_accounts WHERE metat5_account_ref = $1', [accountRef]);
    if (!existing) {
      res.status(404).json({ ok: false, error: 'MT5 account not found.' });
      return;
    }
    const body = req.body || {};
    const status = body.status ? String(body.status).toLowerCase() : existing.status;
    if (!['active', 'frozen', 'suspended', 'closed'].includes(status)) {
      res.status(400).json({ ok: false, error: 'Invalid account status.' });
      return;
    }
    const leverage = body.leverage !== undefined ? Math.min(2000, Math.max(1, Math.trunc(Number(body.leverage)))) : existing.leverage;
    const updated = await queryOne<any>(
      `UPDATE metat5_accounts
       SET mt5_server = COALESCE($1, mt5_server),
           mt5_broker_name = COALESCE($2, mt5_broker_name),
           mt5_group = COALESCE($3, mt5_group),
           mt5_access_server = COALESCE($4, mt5_access_server),
           mt5_login = COALESCE($5, mt5_login),
           leverage = $6,
           status = $7,
           swap_free = COALESCE($8, swap_free),
           updated_at = NOW()
       WHERE metat5_account_ref = $9
       RETURNING id, metat5_account_ref, user_id, mt5_login, mt5_server, mt5_broker_name, mt5_group,
                 mt5_access_server, is_virtual, leverage, status, swap_free, allocated_balance, equity, updated_at`,
      [
        body.mt5Server ?? null,
        body.mt5BrokerName ?? null,
        body.mt5Group ?? null,
        body.mt5AccessServer ?? null,
        body.mt5Login ?? null,
        leverage,
        status,
        typeof body.swapFree === 'boolean' ? body.swapFree : null,
        accountRef,
      ]
    );

    await logAdminAction(
      req.user!.id,
      'mt5_account_updated',
      'metat5_accounts',
      accountRef,
      { status, leverage, mt5Server: updated.mt5_server, mt5Group: updated.mt5_group },
      { ipAddress: clientIp(req), actionResult: 'success' }
    );
    invalidateMetaT5AccountCaches({ accountRef, userId: Number(existing.user_id) });
    res.json({ ok: true, account: updated });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

router.post('/admin/mt5/accounts/:accountRef/adjust-balance', requireAdmin, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSchema();
    const accountRef = req.params.accountRef.toUpperCase();
    const delta = Number(req.body?.amount);
    const reason = String(req.body?.reason || 'Admin balance adjustment').trim().slice(0, 200);
    if (!Number.isFinite(delta) || delta === 0) {
      res.status(400).json({ ok: false, error: 'Non-zero numeric amount required.' });
      return;
    }

    const updated = await withTransaction(async (client) => {
      const aRes = await client.query<any>(
        'SELECT * FROM metat5_accounts WHERE metat5_account_ref = $1 FOR UPDATE',
        [accountRef]
      );
      const acct = aRes.rows[0];
      if (!acct) {
        const e = new Error('MT5 account not found.') as Error & { status?: number };
        e.status = 404;
        throw e;
      }
      const before = Number(acct.allocated_balance || 0);
      const after = Number((before + delta).toFixed(2));
      if (after < 0) {
        const e = new Error('Adjustment would result in negative balance.') as Error & { status?: number };
        e.status = 400;
        throw e;
      }
      const nextEquity = Number((after + Number(acct.unrealized_pnl || 0)).toFixed(2));
      await client.query(
        'UPDATE metat5_accounts SET allocated_balance = $1, equity = $2, updated_at = NOW() WHERE id = $3',
        [after, nextEquity, acct.id]
      );
      const entryType = delta > 0 ? 'allocation' : 'withdrawal';
      const direction = delta > 0 ? 'credit' : 'debit';
      await client.query(
        `INSERT INTO metat5_ledger_entries
           (entry_uid, metat5_account_id, metat5_account_ref, user_id, entry_type, direction,
            amount, signed_amount, balance_before, balance_after, currency, source_bucket,
            reference_id, actor_type, actor_id, metadata_json)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'admin_adjustment',$12,'admin',$13,$14::jsonb)`,
        [
          generateUid('m5led'),
          acct.id,
          accountRef,
          acct.user_id,
          entryType,
          direction,
          Number(Math.abs(delta).toFixed(2)),
          Number(delta.toFixed(2)),
          before,
          after,
          acct.currency || 'USD',
          `adm_adj_${crypto.randomBytes(6).toString('hex')}`,
          String(req.user!.id),
          JSON.stringify({ reason }),
        ]
      );
      return { accountRef, userId: Number(acct.user_id), balanceBefore: before, balanceAfter: after, equity: nextEquity };
    });

    await logAdminAction(
      req.user!.id,
      'mt5_balance_adjusted',
      'metat5_accounts',
      accountRef,
      { delta, reason, balanceBefore: updated.balanceBefore, balanceAfter: updated.balanceAfter },
      { ipAddress: clientIp(req), actionResult: 'success' }
    );
    invalidateMetaT5AccountCaches({ accountRef, userId: updated.userId });
    res.json({ ok: true, ...updated });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

router.post('/admin/mt5/accounts/:accountRef/reset-password', requireAdmin, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSchema();
    const accountRef = req.params.accountRef.toUpperCase();
    const newPassword = String(req.body?.password || '');
    if (newPassword.length < 8) {
      res.status(400).json({ ok: false, error: 'Password must be at least 8 characters.' });
      return;
    }
    const passwordHash = await hashPasswordArgon2id(newPassword);
    const row = await queryOne<{ user_id: number }>(
      `UPDATE metat5_accounts SET mt5_password_hash = $1, updated_at = NOW()
       WHERE metat5_account_ref = $2 RETURNING user_id`,
      [passwordHash, accountRef]
    );
    if (!row) {
      res.status(404).json({ ok: false, error: 'MT5 account not found.' });
      return;
    }
    // Revoke existing terminal sessions for this account after password reset
    await execute(
      `UPDATE mt5_terminal_sessions SET revoked_at = NOW() WHERE metat5_account_ref = $1 AND revoked_at IS NULL`,
      [accountRef]
    );
    await logAdminAction(
      req.user!.id,
      'mt5_password_reset',
      'metat5_accounts',
      accountRef,
      { revokedActiveSessions: true },
      { ipAddress: clientIp(req), actionResult: 'success' }
    );
    res.json({ ok: true, accountRef, message: 'MT5 password updated securely (Argon2id).' });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

router.delete('/admin/mt5/accounts/:accountRef', requireAdmin, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSchema();
    const accountRef = req.params.accountRef.toUpperCase();
    // Safe revoke/close preserves immutable ledger foreign keys
    const row = await queryOne<{ user_id: number }>(
      `UPDATE metat5_accounts SET status = 'closed', updated_at = NOW()
       WHERE metat5_account_ref = $1 RETURNING user_id`,
      [accountRef]
    );
    if (!row) {
      res.status(404).json({ ok: false, error: 'MT5 account not found.' });
      return;
    }
    await execute(
      `UPDATE mt5_terminal_sessions SET revoked_at = NOW() WHERE metat5_account_ref = $1 AND revoked_at IS NULL`,
      [accountRef]
    );
    await logAdminAction(
      req.user!.id,
      'mt5_account_closed',
      'metat5_accounts',
      accountRef,
      {},
      { ipAddress: clientIp(req), actionResult: 'success' }
    );
    invalidateMetaT5AccountCaches({ accountRef, userId: Number(row.user_id) });
    res.json({ ok: true, accountRef, status: 'closed' });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

// ---------------------------------------------------------------------------
// 2. Brokers & Servers CRUD
// ---------------------------------------------------------------------------

router.get('/admin/mt5/brokers', requireAdmin, async (_req: AuthRequest, res) => {
  try {
    await ensureDatabaseSchema();
    const brokers = await query<any>('SELECT * FROM mt5_brokers ORDER BY sort_order ASC, name ASC');
    res.json({ ok: true, brokers });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

router.post('/admin/mt5/brokers', requireAdmin, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSchema();
    const b = req.body || {};
    const code = String(b.code || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
    const name = String(b.name || '').trim();
    if (!code || !name) {
      res.status(400).json({ ok: false, error: 'Broker code and name are required.' });
      return;
    }
    const row = await queryOne<any>(
      `INSERT INTO mt5_brokers (code, name, legal_entity, region, website, support_email, is_active, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING *`,
      [
        code,
        name,
        String(b.legal_entity || name).trim(),
        String(b.region || 'SVG').trim(),
        String(b.website || '').trim(),
        String(b.support_email || '').trim(),
        b.is_active !== false,
        Number(b.sort_order ?? 100),
      ]
    );
    await logAdminAction(req.user!.id, 'mt5_broker_created', 'mt5_brokers', String(row.id), { code, name }, { ipAddress: clientIp(req), actionResult: 'success' });
    res.status(201).json({ ok: true, broker: row });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

router.patch('/admin/mt5/brokers/:id', requireAdmin, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSchema();
    const id = Number(req.params.id);
    const b = req.body || {};
    const row = await queryOne<any>(
      `UPDATE mt5_brokers
       SET name = COALESCE($1, name),
           legal_entity = COALESCE($2, legal_entity),
           region = COALESCE($3, region),
           website = COALESCE($4, website),
           support_email = COALESCE($5, support_email),
           is_active = COALESCE($6, is_active),
           sort_order = COALESCE($7, sort_order),
           updated_at = NOW()
       WHERE id = $8 RETURNING *`,
      [
        b.name ?? null,
        b.legal_entity ?? null,
        b.region ?? null,
        b.website ?? null,
        b.support_email ?? null,
        typeof b.is_active === 'boolean' ? b.is_active : null,
        b.sort_order !== undefined ? Number(b.sort_order) : null,
        id,
      ]
    );
    if (!row) {
      res.status(404).json({ ok: false, error: 'Broker not found.' });
      return;
    }
    await logAdminAction(req.user!.id, 'mt5_broker_updated', 'mt5_brokers', String(id), { name: row.name }, { ipAddress: clientIp(req), actionResult: 'success' });
    res.json({ ok: true, broker: row });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

router.delete('/admin/mt5/brokers/:id', requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    await execute('DELETE FROM mt5_brokers WHERE id = $1', [id]);
    await logAdminAction(req.user!.id, 'mt5_broker_deleted', 'mt5_brokers', String(id), {}, { ipAddress: clientIp(req), actionResult: 'success' });
    res.json({ ok: true });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

router.get('/admin/mt5/servers', requireAdmin, async (_req: AuthRequest, res) => {
  try {
    await ensureDatabaseSchema();
    const servers = await query<any>(
      `SELECT s.*, b.name AS broker_name
       FROM mt5_servers s
       LEFT JOIN mt5_brokers b ON b.id = s.broker_id
       ORDER BY s.sort_order ASC, s.server_name ASC`
    );
    res.json({ ok: true, servers });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

router.post('/admin/mt5/servers', requireAdmin, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSchema();
    const s = req.body || {};
    const serverName = String(s.server_name || '').trim();
    const env = String(s.environment || 'real').toLowerCase();
    if (!serverName || !['demo', 'real'].includes(env)) {
      res.status(400).json({ ok: false, error: 'server_name and environment (demo|real) required.' });
      return;
    }
    const row = await queryOne<any>(
      `INSERT INTO mt5_servers
         (broker_id, server_name, display_name, environment, region, access_server, default_group, maintenance_mode, is_active, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING *`,
      [
        s.broker_id ? Number(s.broker_id) : null,
        serverName,
        String(s.display_name || serverName).trim(),
        env,
        String(s.region || 'SVG').trim(),
        String(s.access_server || 'Access Server').trim(),
        String(s.default_group || (env === 'demo' ? 'demo\\SVG-Demo' : 'real\\SVG-Standard')).trim(),
        Boolean(s.maintenance_mode),
        s.is_active !== false,
        Number(s.sort_order ?? 100),
      ]
    );
    await logAdminAction(req.user!.id, 'mt5_server_created', 'mt5_servers', String(row.id), { serverName, env }, { ipAddress: clientIp(req), actionResult: 'success' });
    res.status(201).json({ ok: true, server: row });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

router.patch('/admin/mt5/servers/:id', requireAdmin, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSchema();
    const id = Number(req.params.id);
    const s = req.body || {};
    const row = await queryOne<any>(
      `UPDATE mt5_servers
       SET broker_id = COALESCE($1, broker_id),
           display_name = COALESCE($2, display_name),
           environment = COALESCE($3, environment),
           region = COALESCE($4, region),
           access_server = COALESCE($5, access_server),
           default_group = COALESCE($6, default_group),
           maintenance_mode = COALESCE($7, maintenance_mode),
           is_active = COALESCE($8, is_active),
           updated_at = NOW()
       WHERE id = $9 RETURNING *`,
      [
        s.broker_id !== undefined ? Number(s.broker_id) || null : null,
        s.display_name ?? null,
        s.environment && ['demo', 'real'].includes(s.environment) ? s.environment : null,
        s.region ?? null,
        s.access_server ?? null,
        s.default_group ?? null,
        typeof s.maintenance_mode === 'boolean' ? s.maintenance_mode : null,
        typeof s.is_active === 'boolean' ? s.is_active : null,
        id,
      ]
    );
    if (!row) {
      res.status(404).json({ ok: false, error: 'Server not found.' });
      return;
    }
    await logAdminAction(req.user!.id, 'mt5_server_updated', 'mt5_servers', String(id), { maintenance_mode: row.maintenance_mode, is_active: row.is_active }, { ipAddress: clientIp(req), actionResult: 'success' });
    res.json({ ok: true, server: row });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

router.delete('/admin/mt5/servers/:id', requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    await execute('DELETE FROM mt5_servers WHERE id = $1', [id]);
    await logAdminAction(req.user!.id, 'mt5_server_deleted', 'mt5_servers', String(id), {}, { ipAddress: clientIp(req), actionResult: 'success' });
    res.json({ ok: true });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

// ---------------------------------------------------------------------------
// 3. Instruments & Contract Specs CRUD
// ---------------------------------------------------------------------------

router.get('/admin/mt5/instruments', requireAdmin, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSchema();
    const q = String(req.query.q || '').trim().toLowerCase();
    const rows = q
      ? await query<any>(
          `SELECT * FROM metat5_instruments
           WHERE LOWER(symbol) LIKE $1 OR LOWER(display_name) LIKE $1 OR LOWER(category) LIKE $1
           ORDER BY category ASC, symbol ASC`,
          [`%${q}%`]
        )
      : await query<any>('SELECT * FROM metat5_instruments ORDER BY category ASC, symbol ASC');
    res.json({ ok: true, instruments: rows });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

router.post('/admin/mt5/instruments', requireAdmin, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSchema();
    const d = req.body || {};
    const symbol = String(d.symbol || '').trim();
    const displayName = String(d.display_name || symbol).trim();
    if (!symbol) {
      res.status(400).json({ ok: false, error: 'Symbol is required.' });
      return;
    }
    const digits = Math.min(8, Math.max(0, Math.trunc(Number(d.digits ?? 2))));
    const pipSize = Math.max(1e-8, Number(d.pip_size ?? Math.pow(10, -digits)));
    const tickSize = Math.max(1e-8, Number(d.tick_size ?? pipSize));
    const contractSize = Math.max(0.0001, Number(d.contract_size ?? 1));
    const tickValue = Math.max(1e-8, Number(d.tick_value ?? contractSize * tickSize));
    const spread = Math.max(0, Number(d.default_spread ?? 0));
    const row = await queryOne<any>(
      `INSERT INTO metat5_instruments (
         symbol, display_name, category, market, submarket, base_currency, quote_currency,
         digits, pip_size, tick_size, tick_value, contract_size, default_spread, spread_points,
         min_volume, max_volume, volume_step, max_leverage, margin_rate, commission_per_lot,
         swap_long, swap_short, slippage_max_points, stops_level_points, execution_policy, is_tradable
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)
       RETURNING *`,
      [
        symbol,
        displayName,
        String(d.category || 'Synthetic'),
        String(d.market || 'synthetic_index'),
        String(d.submarket || ''),
        String(d.base_currency || symbol),
        String(d.quote_currency || 'USD'),
        digits,
        pipSize,
        tickSize,
        tickValue,
        contractSize,
        spread,
        pipSize > 0 ? Number((spread / pipSize).toFixed(2)) : 0,
        Math.max(0.0001, Number(d.min_volume ?? 0.01)),
        Math.max(0.01, Number(d.max_volume ?? 100)),
        Math.max(0.0001, Number(d.volume_step ?? 0.01)),
        Math.max(1, Math.trunc(Number(d.max_leverage ?? 1000))),
        Number((1 / Math.max(1, Number(d.max_leverage ?? 1000))).toFixed(6)),
        Math.max(0, Number(d.commission_per_lot ?? 0)),
        Number(d.swap_long ?? 0),
        Number(d.swap_short ?? 0),
        Math.max(0, Number(d.slippage_max_points ?? 50)),
        Math.max(0, Number(d.stops_level_points ?? 5)),
        d.execution_policy === 'instant' ? 'instant' : 'market',
        d.is_tradable !== false,
      ]
    );
    invalidateBrokerInstrumentCache();
    await logAdminAction(req.user!.id, 'mt5_instrument_created', 'metat5_instruments', symbol, { contractSize, digits }, { ipAddress: clientIp(req), actionResult: 'success' });
    res.status(201).json({ ok: true, instrument: row });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

router.patch('/admin/mt5/instruments/:symbol', requireAdmin, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSchema();
    const symbol = req.params.symbol;
    const d = req.body || {};
    const existing = await queryOne<any>('SELECT * FROM metat5_instruments WHERE symbol = $1', [symbol]);
    if (!existing) {
      res.status(404).json({ ok: false, error: 'Instrument not found.' });
      return;
    }
    const maxLev = d.max_leverage !== undefined ? Math.max(1, Math.trunc(Number(d.max_leverage))) : Number(existing.max_leverage);
    const spread = d.default_spread !== undefined ? Math.max(0, Number(d.default_spread)) : Number(existing.default_spread);
    const pipSize = d.pip_size !== undefined ? Math.max(1e-8, Number(d.pip_size)) : Number(existing.pip_size);
    const row = await queryOne<any>(
      `UPDATE metat5_instruments
       SET display_name = COALESCE($1, display_name),
           digits = COALESCE($2, digits),
           pip_size = $3,
           tick_size = COALESCE($4, tick_size),
           tick_value = COALESCE($5, tick_value),
           contract_size = COALESCE($6, contract_size),
           default_spread = $7,
           spread_points = $8,
           min_volume = COALESCE($9, min_volume),
           max_volume = COALESCE($10, max_volume),
           volume_step = COALESCE($11, volume_step),
           max_leverage = $12,
           margin_rate = $13,
           commission_per_lot = COALESCE($14, commission_per_lot),
           swap_long = COALESCE($15, swap_long),
           swap_short = COALESCE($16, swap_short),
           stops_level_points = COALESCE($17, stops_level_points),
           is_tradable = COALESCE($18, is_tradable),
           updated_at = NOW()
       WHERE symbol = $19 RETURNING *`,
      [
        d.display_name ?? null,
        d.digits !== undefined ? Math.min(8, Math.max(0, Math.trunc(Number(d.digits)))) : null,
        pipSize,
        d.tick_size !== undefined ? Number(d.tick_size) : null,
        d.tick_value !== undefined ? Number(d.tick_value) : null,
        d.contract_size !== undefined ? Number(d.contract_size) : null,
        spread,
        pipSize > 0 ? Number((spread / pipSize).toFixed(2)) : 0,
        d.min_volume !== undefined ? Number(d.min_volume) : null,
        d.max_volume !== undefined ? Number(d.max_volume) : null,
        d.volume_step !== undefined ? Number(d.volume_step) : null,
        maxLev,
        Number((1 / maxLev).toFixed(6)),
        d.commission_per_lot !== undefined ? Number(d.commission_per_lot) : null,
        d.swap_long !== undefined ? Number(d.swap_long) : null,
        d.swap_short !== undefined ? Number(d.swap_short) : null,
        d.stops_level_points !== undefined ? Number(d.stops_level_points) : null,
        typeof d.is_tradable === 'boolean' ? d.is_tradable : null,
        symbol,
      ]
    );
    invalidateBrokerInstrumentCache();
    await logAdminAction(req.user!.id, 'mt5_instrument_updated', 'metat5_instruments', symbol, { is_tradable: row.is_tradable, spread }, { ipAddress: clientIp(req), actionResult: 'success' });
    res.json({ ok: true, instrument: row });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

router.delete('/admin/mt5/instruments/:symbol', requireAdmin, async (req: AuthRequest, res) => {
  try {
    const symbol = req.params.symbol;
    const refs = await queryOne<{ cnt: string }>(
      `SELECT (SELECT COUNT(*) FROM metat5_positions WHERE symbol = $1) + (SELECT COUNT(*) FROM metat5_orders WHERE symbol = $1) AS cnt`,
      [symbol]
    );
    if (Number(refs?.cnt || 0) > 0) {
      await execute('UPDATE metat5_instruments SET is_tradable = FALSE, updated_at = NOW() WHERE symbol = $1', [symbol]);
      invalidateBrokerInstrumentCache();
      res.json({ ok: true, softDisabled: true, message: 'Instrument has historical orders/positions and was disabled instead of deleted.' });
      return;
    }
    await execute('DELETE FROM metat5_instruments WHERE symbol = $1', [symbol]);
    invalidateBrokerInstrumentCache();
    await logAdminAction(req.user!.id, 'mt5_instrument_deleted', 'metat5_instruments', symbol, {}, { ipAddress: clientIp(req), actionResult: 'success' });
    res.json({ ok: true });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

// ---------------------------------------------------------------------------
// 4. Positions, Orders & Deals Oversight (with Force-Close & SL/TP Edit)
// ---------------------------------------------------------------------------

router.get('/admin/mt5/positions', requireAdmin, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSchema();
    const status = String(req.query.status || 'all').toLowerCase();
    const rows =
      status === 'open' || status === 'closed'
        ? await query<any>(
            `SELECT p.*, u.email AS user_email
             FROM metat5_positions p LEFT JOIN users u ON u.id = p.user_id
             WHERE p.status = $1 ORDER BY p.id DESC LIMIT 300`,
            [status]
          )
        : await query<any>(
            `SELECT p.*, u.email AS user_email
             FROM metat5_positions p LEFT JOIN users u ON u.id = p.user_id
             ORDER BY p.id DESC LIMIT 300`
          );
    res.json({ ok: true, positions: rows });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

router.patch('/admin/mt5/positions/:positionUid', requireAdmin, async (req: AuthRequest, res) => {
  try {
    const pos = await queryOne<{ metat5_account_ref: string }>(
      'SELECT metat5_account_ref FROM metat5_positions WHERE position_uid = $1',
      [req.params.positionUid]
    );
    if (!pos) {
      res.status(404).json({ ok: false, error: 'Position not found.' });
      return;
    }
    const out = await modifyBrokerPosition({
      accountRef: pos.metat5_account_ref,
      positionUid: req.params.positionUid,
      sl: req.body?.sl,
      tp: req.body?.tp,
      actorType: 'admin',
      actorId: String(req.user!.id),
    });
    await logAdminAction(req.user!.id, 'mt5_position_modified', 'metat5_positions', req.params.positionUid, { sl: req.body?.sl, tp: req.body?.tp }, { ipAddress: clientIp(req), actionResult: 'success' });
    res.json({ ok: true, ...out });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

router.post('/admin/mt5/positions/:positionUid/close', requireAdmin, async (req: AuthRequest, res) => {
  try {
    const pos = await queryOne<{ metat5_account_ref: string }>(
      'SELECT metat5_account_ref FROM metat5_positions WHERE position_uid = $1',
      [req.params.positionUid]
    );
    if (!pos) {
      res.status(404).json({ ok: false, error: 'Position not found.' });
      return;
    }
    const out = await closeBrokerPosition({
      accountRef: pos.metat5_account_ref,
      positionUid: req.params.positionUid,
      volume: req.body?.volume,
      idempotencyKey: `adm_close_${crypto.randomBytes(8).toString('hex')}`,
      actorType: 'admin',
      actorId: String(req.user!.id),
      ipAddress: clientIp(req),
    });
    await logAdminAction(req.user!.id, 'mt5_position_force_closed', 'metat5_positions', req.params.positionUid, { accountRef: pos.metat5_account_ref }, { ipAddress: clientIp(req), actionResult: 'success' });
    res.status(out.status).json(out.body);
  } catch (err) {
    sendAdminErr(res, err);
  }
});

router.get('/admin/mt5/orders', requireAdmin, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSchema();
    const status = String(req.query.status || 'all').toLowerCase();
    const rows =
      status !== 'all'
        ? await query<any>(
            `SELECT o.*, u.email AS user_email FROM metat5_orders o LEFT JOIN users u ON u.id = o.user_id
             WHERE o.status = $1 ORDER BY o.id DESC LIMIT 300`,
            [status]
          )
        : await query<any>(
            `SELECT o.*, u.email AS user_email FROM metat5_orders o LEFT JOIN users u ON u.id = o.user_id
             ORDER BY o.id DESC LIMIT 300`
          );
    res.json({ ok: true, orders: rows });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

router.post('/admin/mt5/orders/:orderUid/cancel', requireAdmin, async (req: AuthRequest, res) => {
  try {
    const ord = await queryOne<{ metat5_account_ref: string }>(
      'SELECT metat5_account_ref FROM metat5_orders WHERE order_uid = $1',
      [req.params.orderUid]
    );
    if (!ord) {
      res.status(404).json({ ok: false, error: 'Order not found.' });
      return;
    }
    const out = await cancelBrokerOrder({
      accountRef: ord.metat5_account_ref,
      orderUid: req.params.orderUid,
      actorType: 'admin',
      actorId: String(req.user!.id),
    });
    await logAdminAction(req.user!.id, 'mt5_order_cancelled', 'metat5_orders', req.params.orderUid, { accountRef: ord.metat5_account_ref }, { ipAddress: clientIp(req), actionResult: 'success' });
    res.json({ ok: true, ...out });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

router.get('/admin/mt5/deals', requireAdmin, async (_req: AuthRequest, res) => {
  try {
    await ensureDatabaseSchema();
    const rows = await query<any>(
      `SELECT d.*, u.email AS user_email
       FROM metat5_deals d LEFT JOIN users u ON u.id = d.user_id
       ORDER BY d.id DESC LIMIT 300`
    );
    res.json({ ok: true, deals: rows });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

// ---------------------------------------------------------------------------
// 5. Audit & Auth Diagnostics + Broker Notice Publisher
// ---------------------------------------------------------------------------

router.get('/admin/mt5/audit', requireAdmin, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSchema();
    const q = String(req.query.q || '').trim().toLowerCase();
    const outcome = String(req.query.outcome || 'all').toLowerCase();
    const conds: string[] = [];
    const vals: unknown[] = [];

    if (outcome !== 'all') {
      vals.push(outcome);
      conds.push(`outcome = $${vals.length}`);
    }
    if (q) {
      vals.push(`%${q}%`);
      const p = `$${vals.length}`;
      conds.push(`(LOWER(event_type) LIKE ${p} OR LOWER(reason) LIKE ${p} OR LOWER(COALESCE(metat5_account_ref,'')) LIKE ${p})`);
    }
    const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
    const logs = await query<any>(
      `SELECT id, event_uid, event_type, actor_type, actor_id, user_id, metat5_account_ref,
              ip_address, outcome, reason, details_json, created_at
       FROM metat5_audit_logs
       ${where}
       ORDER BY id DESC LIMIT 300`,
      vals
    );
    res.json({ ok: true, logs });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

router.post('/admin/mt5/messages', requireAdmin, async (req: AuthRequest, res) => {
  try {
    await ensureDatabaseSchema();
    const b = req.body || {};
    const subject = String(b.subject || '').trim();
    const body = String(b.body || '').trim();
    if (!subject || !body) {
      res.status(400).json({ ok: false, error: 'Subject and body are required.' });
      return;
    }
    const row = await queryOne<any>(
      `INSERT INTO mt5_terminal_messages (message_uid, user_id, metat5_account_ref, sender, category, subject, body, priority)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING *`,
      [
        generateUid('m5msg'),
        b.userId ? Number(b.userId) : null,
        b.accountRef ? String(b.accountRef).toUpperCase() : null,
        String(b.sender || 'Deriv (SVG) LLC').trim(),
        ['broker', 'account', 'system', 'security', 'trading'].includes(b.category) ? b.category : 'broker',
        subject.slice(0, 140),
        body.slice(0, 2000),
        b.priority === 'high' ? 'high' : 'normal',
      ]
    );
    await logAdminAction(req.user!.id, 'mt5_notice_published', 'mt5_terminal_messages', String(row.id), { subject }, { ipAddress: clientIp(req), actionResult: 'success' });
    res.status(201).json({ ok: true, message: row });
  } catch (err) {
    sendAdminErr(res, err);
  }
});

export default router;
