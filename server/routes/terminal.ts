import { Router, type Response } from 'express';
import { query, queryOne, execute, requireDb } from '../db.ts';
import { verifyPasswordHash, hashPasswordArgon2id } from '../password-hash.ts';
import {
  USER_SESSION_COOKIE,
  TERMINAL_SESSION_COOKIE,
  getTerminalCookieOptions,
  getUserCookieOptions,
  clearSessionCookieVariants,
  parseCookies,
  signUserToken,
  verifyJwtToken,
  type AuthRequest,
} from '../middleware/auth.ts';
import { derivFeed, isVolatilitySymbol } from '../terminal/deriv-feed.ts';
import { runScalperBotTick } from '../terminal/scalper-bot-engine.ts';
import {
  appendJournalLog,
  assertOwnedAccount,
  bulkCloseTerminalPositions,
  cancelTerminalOrder,
  closeTerminalPosition,
  createDemoTerminalAccount,
  ensureDemoTerminalAccount,
  ensureUserPreferences,
  getAccountOverview,
  modifyTerminalPosition,
  placeTerminalOrder,
  resolveActiveUserAccount,
  serializeTerminalAccount,
  syncUserTerminalAccountsFromAuthoritative,
} from '../terminal/engine.ts';

const router = Router();

interface TerminalUser {
  id: number;
  email: string;
  role: string;
  fullName: string;
}

async function resolveTerminalUser(req: AuthRequest): Promise<TerminalUser | null> {
  const header = req.headers.authorization || '';
  const cookies = parseCookies(req.headers.cookie);
  const token = header.startsWith('Bearer ')
    ? header.slice(7).trim()
    : cookies[TERMINAL_SESSION_COOKIE] || cookies[USER_SESSION_COOKIE] || '';
  if (!token) return null;
  const decoded = verifyJwtToken(token);
  if (!decoded?.id) return null;
  const dbUser = await queryOne<any>(
    `SELECT id, email, role, full_name, status, COALESCE(access_metat5, TRUE) AS access_metat5 FROM users WHERE id = $1`,
    [decoded.id]
  );
  if (!dbUser || dbUser.status !== 'active') return null;
  if (String(dbUser.role || '').toLowerCase() !== 'owner' && dbUser.access_metat5 === false) return null;
  return {
    id: Number(dbUser.id),
    email: String(dbUser.email),
    role: String(dbUser.role),
    fullName: String(dbUser.full_name || dbUser.email.split('@')[0]),
  };
}

async function requireTerminalUser(req: AuthRequest, res: Response, next: () => void): Promise<void> {
  const u = await resolveTerminalUser(req);
  if (!u) {
    res.status(401).json({ error: 'Authentication required', code: 'TERMINAL_AUTH_REQUIRED' });
    return;
  }
  req.user = { id: u.id, email: u.email, role: u.role };
  (req as any).terminalUser = u;
  next();
}

function getReqUser(req: AuthRequest): TerminalUser {
  return (req as any).terminalUser;
}

function handleErr(res: Response, err: any) {
  const status = Number(err?.status || 500);
  res.status(status >= 400 && status < 600 ? status : 500).json({
    error: err?.message || 'Terminal operation failed',
    ...(err?.code ? { code: err.code } : {}),
  });
}

// Public broker & server directory
router.get('/terminal/brokers', requireDb, async (_req, res) => {
  try {
    const brokers = await query<any>(
      `SELECT id, code, name, company, website, is_active, sort_order
       FROM terminal_brokers WHERE is_active = TRUE ORDER BY sort_order ASC, name ASC`
    );
    const servers = await query<any>(
      `SELECT s.id, s.broker_id, b.code AS broker_code, b.name AS broker_name,
              s.server_name, s.display_name, s.classification, s.region, s.margin_mode, s.is_active, s.sort_order
       FROM terminal_servers s
       LEFT JOIN terminal_brokers b ON b.id = s.broker_id
       WHERE s.is_active = TRUE
       ORDER BY s.sort_order ASC, s.server_name ASC`
    );
    res.json({ ok: true, brokers, servers });
  } catch (err) {
    handleErr(res, err);
  }
});

// Direct Login (Account Number + Server + Password OR Email + Password)
router.post('/terminal/auth/login', requireDb, async (req, res) => {
  try {
    const { accountNumber, serverName, email, password, savePassword = true } = req.body || {};
    const rawPassword = String(password || '');
    if (!rawPassword) {
      res.status(400).json({ error: 'Password is required' });
      return;
    }

    let userRow: any = null;
    let targetAccount: any = null;

    if (accountNumber && String(accountNumber).trim()) {
      const cleanAcc = String(accountNumber).trim();
      if (!/^\d{6,12}$/.test(cleanAcc)) {
        res.status(400).json({ error: 'Enter a valid numeric account number' });
        return;
      }
      const cleanSrv = String(serverName || '').trim();
      const accRow = cleanSrv
        ? await queryOne<any>(
            `SELECT * FROM terminal_accounts
             WHERE account_number = $1 AND LOWER(server_name) = LOWER($2)
             LIMIT 1`,
            [cleanAcc, cleanSrv]
          )
        : await queryOne<any>(
            `SELECT * FROM terminal_accounts WHERE account_number = $1 LIMIT 1`,
            [cleanAcc]
          );

      if (!accRow) {
        res.status(401).json({ error: 'Invalid account number or server' });
        return;
      }
      userRow = await queryOne<any>(
        `SELECT id, email, role, full_name, status, password_hash, COALESCE(access_metat5, TRUE) AS access_metat5 FROM users WHERE id = $1`,
        [accRow.user_id]
      );
      if (!userRow || userRow.status !== 'active') {
        res.status(401).json({ error: 'Account unavailable' });
        return;
      }
      if (String(userRow.role || '').toLowerCase() !== 'owner' && userRow.access_metat5 === false) {
        res.status(403).json({
          error: 'METAT5 terminal access is disabled for this account. Contact the administrator.',
          code: 'METAT5_ACCESS_DISABLED',
        });
        return;
      }

      // Verify exact main login password (Argon2id/bcrypt) first; fall back to dedicated account password_hash if explicitly set
      let valid = false;
      if (userRow.password_hash) {
        const check = await verifyPasswordHash(rawPassword, String(userRow.password_hash));
        valid = check.valid;
        if (check.valid && check.needsRehash) {
          const upgraded = await hashPasswordArgon2id(rawPassword);
          await execute('UPDATE users SET password_hash = $1 WHERE id = $2', [upgraded, userRow.id]);
        }
      }
      if (!valid && accRow.password_hash) {
        const check = await verifyPasswordHash(rawPassword, String(accRow.password_hash));
        valid = check.valid;
      }
      if (!valid) {
        res.status(401).json({ error: 'Invalid login password' });
        return;
      }
      targetAccount = accRow;
    } else if (email && String(email).trim()) {
      const cleanEmail = String(email).trim().toLowerCase();
      userRow = await queryOne<any>(
        `SELECT id, email, role, full_name, status, password_hash, COALESCE(access_metat5, TRUE) AS access_metat5 FROM users WHERE LOWER(email) = $1 LIMIT 1`,
        [cleanEmail]
      );
      if (!userRow || userRow.status !== 'active' || !userRow.password_hash) {
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }
      const check = await verifyPasswordHash(rawPassword, String(userRow.password_hash));
      if (!check.valid) {
        res.status(401).json({ error: 'Invalid email or password' });
        return;
      }
      if (String(userRow.role || '').toLowerCase() !== 'owner' && userRow.access_metat5 === false) {
        res.status(403).json({
          error: 'METAT5 terminal access is disabled for this account. Contact the administrator.',
          code: 'METAT5_ACCESS_DISABLED',
        });
        return;
      }
      if (check.needsRehash) {
        const upgraded = await hashPasswordArgon2id(rawPassword);
        await execute('UPDATE users SET password_hash = $1 WHERE id = $2', [upgraded, userRow.id]);
      }
      targetAccount = await resolveActiveUserAccount(Number(userRow.id));
    } else {
      res.status(400).json({ error: 'Enter your account number or email' });
      return;
    }

    const userId = Number(userRow.id);
    const accounts = await syncUserTerminalAccountsFromAuthoritative(userId, String(userRow.full_name || ''));
    if (!targetAccount) {
      targetAccount = accounts[0] || (await resolveActiveUserAccount(userId));
    } else {
      targetAccount = accounts.find((a: any) => Number(a.id) === Number(targetAccount.id)) || targetAccount;
    }

    const persist = savePassword !== false;
    const token = signUserToken({ id: userId, email: userRow.email, role: userRow.role }, persist ? '7d' : '12h');
    const termCookieOpts = getTerminalCookieOptions(req);
    if (!persist) {
      delete (termCookieOpts as any).maxAge;
    }
    res.cookie(TERMINAL_SESSION_COOKIE, token, termCookieOpts);
    if (persist) {
      res.cookie(USER_SESSION_COOKIE, token, getUserCookieOptions(req));
    }

    const prefs = await ensureUserPreferences(userId);

    await appendJournalLog({
      userId,
      accountId: targetAccount ? Number(targetAccount.id) : null,
      source: 'Authorization',
      message: `Authorized on ${targetAccount?.server_name || 'Deriv-Demo'} (${targetAccount?.account_number || ''})`,
    });

    res.json({
      ok: true,
      user: {
        id: userId,
        email: String(userRow.email),
        fullName: String(userRow.full_name || userRow.email.split('@')[0]),
        role: String(userRow.role),
      },
      activeAccount: targetAccount ? serializeTerminalAccount(targetAccount) : null,
      accounts: accounts.map(serializeTerminalAccount),
      preferences: prefs,
    });
  } catch (err) {
    handleErr(res, err);
  }
});

router.post('/terminal/auth/logout', (req, res) => {
  clearSessionCookieVariants(res, TERMINAL_SESSION_COOKIE, req);
  res.json({ ok: true });
});

router.get('/terminal/auth/session', requireDb, async (req: AuthRequest, res) => {
  try {
    const user = await resolveTerminalUser(req);
    if (!user) {
      res.json({ ok: true, authenticated: false, user: null, accounts: [], activeAccount: null, preferences: null });
      return;
    }

    const accounts = await syncUserTerminalAccountsFromAuthoritative(user.id, user.fullName);

    // Optional preferred account query params (?accountRef=<ref>&account=<num>&server=<srv>&mode=<real|demo>) from CFDs launch
    const prefRef = String(req.query.accountRef || '').trim().toUpperCase();
    const prefNum = String(req.query.account || '').trim();
    const prefSrv = String(req.query.server || '').trim();
    const prefMode = String(req.query.mode || '').trim().toLowerCase();
    let active = accounts[0] || null;
    if (prefRef) {
      const byRef = accounts.find((a: any) => String(a.linked_metat5_ref || '').toUpperCase() === prefRef);
      if (byRef) active = byRef;
    }
    if (active === accounts[0] && prefNum) {
      const byNum = accounts.find(
        (a: any) =>
          String(a.account_number).toLowerCase() === prefNum.toLowerCase() &&
          (!prefSrv || String(a.server_name).toLowerCase() === prefSrv.toLowerCase())
      );
      if (byNum) active = byNum;
    }
    if (
      active &&
      (prefMode === 'real' || prefMode === 'demo') &&
      (!prefRef || String(active.linked_metat5_ref || '').toUpperCase() !== prefRef) &&
      (!prefNum || String(active.account_number).toLowerCase() !== prefNum.toLowerCase())
    ) {
      const byMode = accounts.find((a: any) => String(a.classification) === prefMode);
      if (byMode) active = byMode;
    }

    const prefs = await ensureUserPreferences(user.id);
    const unreadRow = await queryOne<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM terminal_mailbox_messages
       WHERE (user_id = $1 OR user_id IS NULL) AND is_read = FALSE`,
      [user.id]
    );

    res.json({
      ok: true,
      authenticated: true,
      user,
      activeAccount: active ? serializeTerminalAccount(active) : null,
      accounts: accounts.map(serializeTerminalAccount),
      preferences: prefs,
      unreadMailbox: Number(unreadRow?.cnt || 0),
    });
  } catch (err) {
    handleErr(res, err);
  }
});

router.post('/terminal/auth/consent', requireDb, requireTerminalUser, async (req: AuthRequest, res) => {
  try {
    const user = getReqUser(req);
    await ensureUserPreferences(user.id);
    const updated = await queryOne<{ consent_accepted_at: string | Date }>(
      `UPDATE terminal_user_preferences
       SET consent_accepted_at = COALESCE(consent_accepted_at, NOW()), updated_at = NOW()
       WHERE user_id = $1
       RETURNING consent_accepted_at`,
      [user.id]
    );
    res.json({
      ok: true,
      consentAcceptedAt: updated?.consent_accepted_at
        ? new Date(updated.consent_accepted_at).toISOString()
        : new Date().toISOString(),
    });
  } catch (err) {
    handleErr(res, err);
  }
});

// Accounts
router.get('/terminal/accounts', requireDb, requireTerminalUser, async (req: AuthRequest, res) => {
  try {
    const user = getReqUser(req);
    const rows = await syncUserTerminalAccountsFromAuthoritative(user.id, user.fullName);
    res.json({ ok: true, accounts: rows.map(serializeTerminalAccount) });
  } catch (err) {
    handleErr(res, err);
  }
});

router.post('/terminal/accounts/demo/ensure', requireDb, requireTerminalUser, async (req: AuthRequest, res) => {
  try {
    const user = getReqUser(req);
    const account = await ensureDemoTerminalAccount(user.id, user.fullName);
    const rows = await query<any>(
      `SELECT * FROM terminal_accounts WHERE user_id = $1 ORDER BY (classification = 'demo') ASC, id ASC`,
      [user.id]
    );
    res.json({ ok: true, account, accounts: rows.map(serializeTerminalAccount) });
  } catch (err) {
    handleErr(res, err);
  }
});

router.post('/terminal/accounts/demo/open', requireDb, requireTerminalUser, async (req: AuthRequest, res) => {
  try {
    const user = getReqUser(req);
    const { serverName = 'Deriv-Demo', leverage = 1000, initialBalance = 10000, currency = 'USD' } = req.body || {};
    const account = await createDemoTerminalAccount(user.id, {
      holderName: user.fullName,
      serverName: String(serverName),
      leverage: Number(leverage),
      initialBalance: Number(initialBalance),
      currency: String(currency),
    });
    const rows = await query<any>(
      `SELECT * FROM terminal_accounts WHERE user_id = $1 ORDER BY (classification = 'demo') ASC, id ASC`,
      [user.id]
    );
    res.status(201).json({ ok: true, account, accounts: rows.map(serializeTerminalAccount) });
  } catch (err) {
    handleErr(res, err);
  }
});

router.post('/terminal/accounts/:id/select', requireDb, requireTerminalUser, async (req: AuthRequest, res) => {
  try {
    const user = getReqUser(req);
    const accountId = Number(req.params.id);
    const row = await assertOwnedAccount(user.id, accountId);
    const overview = await getAccountOverview(user.id, accountId);
    res.json({ ok: true, account: serializeTerminalAccount(row), overview });
  } catch (err) {
    handleErr(res, err);
  }
});

router.patch('/terminal/accounts/:id/notifications', requireDb, requireTerminalUser, async (req: AuthRequest, res) => {
  try {
    const user = getReqUser(req);
    const accountId = Number(req.params.id);
    await assertOwnedAccount(user.id, accountId);
    const enabled = Boolean(req.body?.enabled);
    const updated = await queryOne<any>(
      `UPDATE terminal_accounts SET notifications_enabled = $1, updated_at = NOW()
       WHERE id = $2 AND user_id = $3 RETURNING *`,
      [enabled, accountId, user.id]
    );
    res.json({ ok: true, account: serializeTerminalAccount(updated) });
  } catch (err) {
    handleErr(res, err);
  }
});

// Market data
router.get('/terminal/instruments', requireDb, async (req, res) => {
  try {
    const search = String(req.query.q || '').trim().toLowerCase();
    const volatilityOnly = req.query.volatilityOnly === '1' || req.query.category === 'volatility';
    let all = derivFeed.getInstruments(true);
    if (volatilityOnly) {
      all = all.filter((i) => isVolatilitySymbol(i.symbol));
    }
    const filtered = search
      ? all.filter(
          (i) =>
            i.symbol.toLowerCase().includes(search) ||
            i.description.toLowerCase().includes(search) ||
            i.category.toLowerCase().includes(search)
        )
      : all;
    res.json({ ok: true, instruments: filtered, feedStatus: derivFeed.getStatus() });
  } catch (err) {
    handleErr(res, err);
  }
});

router.get('/terminal/quotes', requireDb, async (req, res) => {
  try {
    const symsParam = String(req.query.symbols || '').trim();
    const volatilityOnly = req.query.volatilityOnly === '1' || req.query.category === 'volatility';
    let symbols = symsParam ? symsParam.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    if (volatilityOnly) {
      symbols = (symbols || derivFeed.getInstruments(true).map((i) => i.symbol)).filter(isVolatilitySymbol);
    }
    res.json({ ok: true, quotes: derivFeed.getAllQuotes(symbols), feedStatus: derivFeed.getStatus() });
  } catch (err) {
    handleErr(res, err);
  }
});

router.get('/terminal/candles', requireDb, async (req, res) => {
  try {
    const symbol = String(req.query.symbol || 'Step Index').trim();
    const timeframe = String(req.query.timeframe || 'M5').trim().toUpperCase();
    const count = Math.max(10, Math.min(500, Number(req.query.count || 200)));
    const candles = await derivFeed.getCandles(symbol, timeframe, count);
    res.json({ ok: true, symbol, timeframe, candles, quote: derivFeed.getQuote(symbol) });
  } catch (err) {
    handleErr(res, err);
  }
});

// Preferences
router.get('/terminal/preferences', requireDb, requireTerminalUser, async (req: AuthRequest, res) => {
  try {
    const user = getReqUser(req);
    const prefs = await ensureUserPreferences(user.id);
    res.json({ ok: true, preferences: prefs });
  } catch (err) {
    handleErr(res, err);
  }
});

router.put('/terminal/preferences', requireDb, requireTerminalUser, async (req: AuthRequest, res) => {
  try {
    const user = getReqUser(req);
    const current = await ensureUserPreferences(user.id);
    const watchlist = Array.isArray(req.body?.watchlist)
      ? req.body.watchlist.map((s: any) => String(s)).filter(Boolean).slice(0, 80)
      : current.watchlist;
    const defaultLotRaw = Number(req.body?.defaultLot);
    const defaultLot = Number.isFinite(defaultLotRaw) && defaultLotRaw > 0 && defaultLotRaw <= 1000 ? defaultLotRaw : current.defaultLot;
    const quoteMode = req.body?.quoteMode === 'simple' || req.body?.quoteMode === 'advanced' ? req.body.quoteMode : current.quoteMode;
    const timeframe = typeof req.body?.timeframe === 'string' && req.body.timeframe.trim() ? req.body.timeframe.trim().toUpperCase() : current.timeframe;
    const indicators = Array.isArray(req.body?.indicators) ? req.body.indicators.slice(0, 12) : current.indicators;

    const wantsConsent = Boolean(req.body?.consentAcceptedAt);

    const updated = await queryOne<any>(
      `UPDATE terminal_user_preferences
       SET watchlist_json = $1::jsonb,
           default_lot = $2,
           quote_mode = $3,
           timeframe = $4,
           indicators_json = $5::jsonb,
           consent_accepted_at = CASE WHEN $7 THEN COALESCE(consent_accepted_at, NOW()) ELSE consent_accepted_at END,
           updated_at = NOW()
       WHERE user_id = $6
       RETURNING consent_accepted_at`,
      [JSON.stringify(watchlist), defaultLot, quoteMode, timeframe, JSON.stringify(indicators), user.id, wantsConsent]
    );
    const consentAcceptedAt = updated?.consent_accepted_at
      ? new Date(updated.consent_accepted_at).toISOString()
      : current.consentAcceptedAt;
    res.json({
      ok: true,
      preferences: { ...current, watchlist, defaultLot, quoteMode, timeframe, indicators, consentAcceptedAt },
    });
  } catch (err) {
    handleErr(res, err);
  }
});

// Trading overview & operations
router.get('/terminal/overview', requireDb, requireTerminalUser, async (req: AuthRequest, res) => {
  try {
    const user = getReqUser(req);
    await syncUserTerminalAccountsFromAuthoritative(user.id, user.fullName);
    const requestedId = req.query.accountId ? Number(req.query.accountId) : null;
    const acc = await resolveActiveUserAccount(user.id, requestedId);
    const overview = await getAccountOverview(user.id, Number(acc.id));
    res.json({ ok: true, ...overview, feedStatus: derivFeed.getStatus() });
  } catch (err) {
    handleErr(res, err);
  }
});

router.post('/terminal/orders', requireDb, requireTerminalUser, async (req: AuthRequest, res) => {
  try {
    const user = getReqUser(req);
    const { accountId, symbol, side, type, volume, price, limitPrice, stopLoss, takeProfit, deviation, comment } = req.body || {};
    const targetAcc = accountId ? await assertOwnedAccount(user.id, Number(accountId)) : await resolveActiveUserAccount(user.id);
    const result = await placeTerminalOrder({
      userId: user.id,
      accountId: Number(targetAcc.id),
      symbol: String(symbol || ''),
      side: side === 'sell' ? 'sell' : 'buy',
      type: type || 'market',
      volume: Number(volume),
      price: price !== undefined && price !== null && price !== '' ? Number(price) : null,
      limitPrice: limitPrice !== undefined && limitPrice !== null && limitPrice !== '' ? Number(limitPrice) : null,
      stopLoss: stopLoss !== undefined && stopLoss !== null && stopLoss !== '' ? Number(stopLoss) : null,
      takeProfit: takeProfit !== undefined && takeProfit !== null && takeProfit !== '' ? Number(takeProfit) : null,
      deviation: deviation !== undefined ? Number(deviation) : 20,
      comment: comment ? String(comment) : '',
    });
    res.status(201).json({ ok: true, ...result });
  } catch (err) {
    handleErr(res, err);
  }
});

router.patch('/terminal/positions/:id', requireDb, requireTerminalUser, async (req: AuthRequest, res) => {
  try {
    const user = getReqUser(req);
    const posId = Number(req.params.id);
    const result = await modifyTerminalPosition({
      userId: user.id,
      positionId: posId,
      stopLoss: req.body?.stopLoss !== undefined ? (req.body.stopLoss === null || req.body.stopLoss === '' ? null : Number(req.body.stopLoss)) : undefined,
      takeProfit: req.body?.takeProfit !== undefined ? (req.body.takeProfit === null || req.body.takeProfit === '' ? null : Number(req.body.takeProfit)) : undefined,
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    handleErr(res, err);
  }
});

router.post('/terminal/positions/:id/close', requireDb, requireTerminalUser, async (req: AuthRequest, res) => {
  try {
    const user = getReqUser(req);
    const posId = Number(req.params.id);
    const vol = req.body?.volume !== undefined && Number(req.body.volume) > 0 ? Number(req.body.volume) : undefined;
    const result = await closeTerminalPosition({ userId: user.id, positionId: posId, volume: vol, reason: 'Manual Close' });
    res.json({ ok: true, ...result });
  } catch (err) {
    handleErr(res, err);
  }
});

router.post('/terminal/positions/bulk-close', requireDb, requireTerminalUser, async (req: AuthRequest, res) => {
  try {
    const user = getReqUser(req);
    const requestedId = req.body?.accountId ? Number(req.body.accountId) : null;
    const acc = await resolveActiveUserAccount(user.id, requestedId);
    const scopeRaw = String(req.body?.scope || 'all').toLowerCase();
    const scope: 'all' | 'profitable' | 'losing' =
      scopeRaw === 'profitable' ? 'profitable' : scopeRaw === 'losing' ? 'losing' : 'all';
    const result = await bulkCloseTerminalPositions({
      userId: user.id,
      accountId: Number(acc.id),
      scope,
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    handleErr(res, err);
  }
});

router.delete('/terminal/orders/:id', requireDb, requireTerminalUser, async (req: AuthRequest, res) => {
  try {
    const user = getReqUser(req);
    const orderId = Number(req.params.id);
    const result = await cancelTerminalOrder({ userId: user.id, orderId });
    res.json({ ok: true, ...result });
  } catch (err) {
    handleErr(res, err);
  }
});

// History (separate real datasets for positions, orders, deals)
router.get('/terminal/history', requireDb, requireTerminalUser, async (req: AuthRequest, res) => {
  try {
    const user = getReqUser(req);
    const requestedId = req.query.accountId ? Number(req.query.accountId) : null;
    const acc = await resolveActiveUserAccount(user.id, requestedId);
    const period = String(req.query.period || 'month').toLowerCase();
    const symbolFilter = String(req.query.symbol || '').trim();

    let cutoffIso: string | null = null;
    const now = new Date();
    if (period === 'today') {
      cutoffIso = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
    } else if (period === 'week') {
      cutoffIso = new Date(now.getTime() - 7 * 86400_000).toISOString();
    } else if (period === 'month') {
      cutoffIso = new Date(now.getTime() - 30 * 86400_000).toISOString();
    } else if (period === '3months') {
      cutoffIso = new Date(now.getTime() - 90 * 86400_000).toISOString();
    }

    const dealParams: any[] = [Number(acc.id), user.id];
    let dealWhere = 'WHERE account_id = $1 AND user_id = $2';
    if (cutoffIso) {
      dealParams.push(cutoffIso);
      dealWhere += ` AND closed_at >= $${dealParams.length}`;
    }
    if (symbolFilter && symbolFilter !== 'ALL') {
      dealParams.push(symbolFilter);
      dealWhere += ` AND symbol = $${dealParams.length}`;
    }

    const deals = await query<any>(
      `SELECT * FROM terminal_history_deals ${dealWhere} ORDER BY closed_at DESC, id DESC LIMIT 500`,
      dealParams
    );

    const ordParams: any[] = [Number(acc.id), user.id];
    let ordWhere = 'WHERE account_id = $1 AND user_id = $2';
    if (cutoffIso) {
      ordParams.push(cutoffIso);
      ordWhere += ` AND created_at >= $${ordParams.length}`;
    }
    if (symbolFilter && symbolFilter !== 'ALL') {
      ordParams.push(symbolFilter);
      ordWhere += ` AND symbol = $${ordParams.length}`;
    }
    const orders = await query<any>(
      `SELECT * FROM terminal_orders ${ordWhere} ORDER BY created_at DESC, id DESC LIMIT 500`,
      ordParams
    );

    const positions = deals.filter((d: any) => d.entry_type === 'out' || d.entry_type === 'inout');
    const summary = positions.reduce(
      (accSum: any, d: any) => {
        const profit = Number(d.profit || 0);
        const swap = Number(d.swap || 0);
        const commission = Number(d.commission || 0);
        accSum.profit += profit;
        accSum.swap += swap;
        accSum.commission += commission;
        return accSum;
      },
      { profit: 0, swap: 0, commission: 0, deposits: 0, balance: Number(acc.balance || 0) }
    );
    for (const d of deals) {
      if (d.entry_type === 'balance' || d.entry_type === 'credit') {
        summary.deposits += Number(d.profit || 0);
      }
    }

    res.json({
      ok: true,
      positions,
      orders,
      deals,
      summary: {
        profit: Number(summary.profit.toFixed(2)),
        swap: Number(summary.swap.toFixed(2)),
        commission: Number(summary.commission.toFixed(2)),
        deposits: Number(summary.deposits.toFixed(2)),
        balance: Number(summary.balance.toFixed(2)),
      },
    });
  } catch (err) {
    handleErr(res, err);
  }
});

// Utility screens
router.get('/terminal/mailbox', requireDb, requireTerminalUser, async (req: AuthRequest, res) => {
  try {
    const user = getReqUser(req);
    const rows = await query<any>(
      `SELECT id, user_id, account_id, sender, subject, body, is_read, created_at
       FROM terminal_mailbox_messages
       WHERE user_id = $1 OR user_id IS NULL
       ORDER BY created_at DESC, id DESC LIMIT 100`,
      [user.id]
    );
    res.json({ ok: true, messages: rows });
  } catch (err) {
    handleErr(res, err);
  }
});

router.post('/terminal/mailbox/:id/read', requireDb, requireTerminalUser, async (req: AuthRequest, res) => {
  try {
    const user = getReqUser(req);
    const id = Number(req.params.id);
    await execute(
      `UPDATE terminal_mailbox_messages SET is_read = TRUE WHERE id = $1 AND (user_id = $2 OR user_id IS NULL)`,
      [id, user.id]
    );
    res.json({ ok: true });
  } catch (err) {
    handleErr(res, err);
  }
});

router.delete('/terminal/mailbox/:id', requireDb, requireTerminalUser, async (req: AuthRequest, res) => {
  try {
    const user = getReqUser(req);
    const id = Number(req.params.id);
    await execute(`DELETE FROM terminal_mailbox_messages WHERE id = $1 AND user_id = $2`, [id, user.id]);
    res.json({ ok: true });
  } catch (err) {
    handleErr(res, err);
  }
});

router.get('/terminal/news', requireDb, async (_req, res) => {
  try {
    const rows = await query<any>(
      `SELECT id, title, source, category, summary, body, published_at
       FROM terminal_news WHERE is_active = TRUE ORDER BY published_at DESC LIMIT 100`
    );
    res.json({ ok: true, news: rows });
  } catch (err) {
    handleErr(res, err);
  }
});

router.get('/terminal/calendar', requireDb, async (_req, res) => {
  try {
    const rows = await query<any>(
      `SELECT id, title, currency, country, impact, forecast, previous, actual, event_time
       FROM terminal_calendar_events WHERE is_active = TRUE ORDER BY event_time ASC LIMIT 100`
    );
    res.json({ ok: true, events: rows });
  } catch (err) {
    handleErr(res, err);
  }
});

router.get('/terminal/journal', requireDb, requireTerminalUser, async (req: AuthRequest, res) => {
  try {
    const user = getReqUser(req);
    const rows = await query<any>(
      `SELECT id, level, source, message, created_at
       FROM terminal_journal_logs
       WHERE user_id = $1 OR user_id IS NULL
       ORDER BY id DESC LIMIT 200`,
      [user.id]
    );
    res.json({ ok: true, logs: rows });
  } catch (err) {
    handleErr(res, err);
  }
});

// MQL5 Algo Trading view: strictly exposes ONLY clean assigned bot status/summary.
// NEVER selects or serializes target_win_rate_pct, profit bounds, or internal config.
async function fetchCleanAccountBots(accountId: number) {
  const rows = await query<any>(
    `SELECT
       b.id,
       b.name AS bot_name,
       b.symbol,
       b.timeframe,
       b.status AS bot_status,
       COALESCE(ba.custom_lot_size, b.lot_size) AS lot_size,
       ba.is_enabled,
       ba.total_trades,
       ba.total_profit,
       ba.last_trade_at
     FROM terminal_scalper_bot_accounts ba
     INNER JOIN terminal_scalper_bots b ON b.id = ba.bot_id
     WHERE ba.account_id = $1
     ORDER BY ba.id DESC`,
    [accountId]
  );
  return rows.map((r: any) => ({
    id: Number(r.id),
    botName: String(r.bot_name),
    symbol: String(r.symbol),
    timeframe: String(r.timeframe),
    status: r.bot_status === 'active' && r.is_enabled ? 'Running' : 'Paused',
    enabled: Boolean(r.is_enabled),
    lotSize: Number(r.lot_size),
    totalTrades: Number(r.total_trades || 0),
    totalProfit: Number(r.total_profit || 0),
    lastTradeAt: r.last_trade_at || null,
  }));
}

router.get('/terminal/algo-bots', requireDb, requireTerminalUser, async (req: AuthRequest, res) => {
  try {
    const user = getReqUser(req);
    const requestedId = req.query.accountId ? Number(req.query.accountId) : null;
    const acc = await resolveActiveUserAccount(user.id, requestedId);
    const bots = await fetchCleanAccountBots(Number(acc.id));
    res.json({ ok: true, bots });
  } catch (err) {
    handleErr(res, err);
  }
});

router.post('/terminal/algo-bots/:id/toggle', requireDb, requireTerminalUser, async (req: AuthRequest, res) => {
  try {
    const user = getReqUser(req);
    const botId = Number(req.params.id);
    if (!Number.isInteger(botId) || botId <= 0) {
      res.status(400).json({ error: 'Invalid algorithm identifier' });
      return;
    }
    const requestedId = req.body?.accountId ? Number(req.body.accountId) : null;
    const acc = await resolveActiveUserAccount(user.id, requestedId);
    const accountId = Number(acc.id);
    const enable = Boolean(req.body?.enabled);

    const assignment = await queryOne<any>(
      `SELECT ba.id, ba.is_enabled, b.id AS bot_id, b.name AS bot_name, b.symbol, b.status AS bot_status
       FROM terminal_scalper_bot_accounts ba
       INNER JOIN terminal_scalper_bots b ON b.id = ba.bot_id
       WHERE ba.bot_id = $1 AND ba.account_id = $2`,
      [botId, accountId]
    );
    if (!assignment) {
      res.status(404).json({ error: 'Algorithm is not assigned to this account' });
      return;
    }

    if (enable && assignment.bot_status !== 'active') {
      res.status(409).json({ error: 'Algorithm is currently paused on this server' });
      return;
    }

    await execute(
      `UPDATE terminal_scalper_bot_accounts
       SET is_enabled = $1, updated_at = NOW()
       WHERE id = $2 AND account_id = $3`,
      [enable, Number(assignment.id), accountId]
    );

    await appendJournalLog({
      userId: user.id,
      accountId,
      source: 'Experts',
      message: `${assignment.bot_name} (${assignment.symbol}) ${enable ? 'started' : 'stopped'} on account ${acc.account_number}`,
    });

    if (enable) {
      // Trigger immediate non-blocking opening tick when started
      void runScalperBotTick({ botId, accountId, forceOpen: true }).catch(() => {});
    }

    const bots = await fetchCleanAccountBots(accountId);
    res.json({ ok: true, bots });
  } catch (err) {
    handleErr(res, err);
  }
});

export default router;
