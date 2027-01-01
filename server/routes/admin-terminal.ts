import { Router, type Response } from 'express';
import crypto from 'node:crypto';
import { query, queryOne, execute, withTransaction, requireDb, logAdminAction } from '../db.ts';
import { requireAdmin, type AuthRequest } from '../middleware/auth.ts';
import { derivFeed } from '../terminal/deriv-feed.ts';
import {
  appendJournalLog,
  cancelTerminalOrder,
  closeTerminalPosition,
  serializeTerminalAccount,
} from '../terminal/engine.ts';

const router = Router();

function handleErr(res: Response, err: any) {
  const status = Number(err?.status || 500);
  res.status(status >= 400 && status < 600 ? status : 500).json({
    error: err?.message || 'Admin terminal operation failed',
  });
}

function adminId(req: AuthRequest): number {
  return Number(req.adminCtx?.userId || req.user?.id || 0);
}

// ---------- Brokers & Servers ----------
router.get('/admin/terminal/brokers', requireDb, requireAdmin, async (_req, res) => {
  try {
    const brokers = await query<any>('SELECT * FROM terminal_brokers ORDER BY sort_order ASC, id ASC');
    const servers = await query<any>(
      `SELECT s.*, b.name AS broker_name, b.code AS broker_code
       FROM terminal_servers s LEFT JOIN terminal_brokers b ON b.id = s.broker_id
       ORDER BY s.sort_order ASC, s.id ASC`
    );
    res.json({ ok: true, brokers, servers });
  } catch (err) {
    handleErr(res, err);
  }
});

router.post('/admin/terminal/brokers', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const { code, name, company, website = 'https://mt5.dqianalyser.site', is_active = true, sort_order = 100 } = req.body || {};
    if (!code || !name) {
      res.status(400).json({ error: 'code and name are required' });
      return;
    }
    const row = await queryOne<any>(
      `INSERT INTO terminal_brokers (code, name, company, website, is_active, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [String(code).trim(), String(name).trim(), String(company || name).trim(), String(website).trim(), Boolean(is_active), Number(sort_order)]
    );
    await logAdminAction(adminId(req), 'terminal_broker_create', 'terminal_brokers', String(row.id), { code: row.code });
    res.status(201).json({ ok: true, broker: row });
  } catch (err) {
    handleErr(res, err);
  }
});

router.put('/admin/terminal/brokers/:id', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const { code, name, company, website, is_active, sort_order } = req.body || {};
    const row = await queryOne<any>(
      `UPDATE terminal_brokers
       SET code = COALESCE($1, code), name = COALESCE($2, name), company = COALESCE($3, company),
           website = COALESCE($4, website), is_active = COALESCE($5, is_active), sort_order = COALESCE($6, sort_order), updated_at = NOW()
       WHERE id = $7 RETURNING *`,
      [code ?? null, name ?? null, company ?? null, website ?? null, is_active ?? null, sort_order ?? null, id]
    );
    if (!row) {
      res.status(404).json({ error: 'Broker not found' });
      return;
    }
    await logAdminAction(adminId(req), 'terminal_broker_update', 'terminal_brokers', String(id), { name: row.name });
    res.json({ ok: true, broker: row });
  } catch (err) {
    handleErr(res, err);
  }
});

router.delete('/admin/terminal/brokers/:id', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    await execute('DELETE FROM terminal_brokers WHERE id = $1', [id]);
    await logAdminAction(adminId(req), 'terminal_broker_delete', 'terminal_brokers', String(id), {});
    res.json({ ok: true });
  } catch (err) {
    handleErr(res, err);
  }
});

router.post('/admin/terminal/servers', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const { broker_id, server_name, display_name, classification = 'real', region = 'SVG', margin_mode = 'Hedging', is_active = true, sort_order = 100 } = req.body || {};
    if (!server_name) {
      res.status(400).json({ error: 'server_name is required' });
      return;
    }
    const row = await queryOne<any>(
      `INSERT INTO terminal_servers (broker_id, server_name, display_name, classification, region, margin_mode, is_active, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [
        broker_id ? Number(broker_id) : null,
        String(server_name).trim(),
        String(display_name || server_name).trim(),
        classification === 'demo' ? 'demo' : 'real',
        String(region).trim(),
        String(margin_mode).trim(),
        Boolean(is_active),
        Number(sort_order),
      ]
    );
    await logAdminAction(adminId(req), 'terminal_server_create', 'terminal_servers', String(row.id), { server_name: row.server_name });
    res.status(201).json({ ok: true, server: row });
  } catch (err) {
    handleErr(res, err);
  }
});

router.put('/admin/terminal/servers/:id', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const { broker_id, server_name, display_name, classification, region, margin_mode, is_active, sort_order } = req.body || {};
    const row = await queryOne<any>(
      `UPDATE terminal_servers
       SET broker_id = COALESCE($1, broker_id), server_name = COALESCE($2, server_name), display_name = COALESCE($3, display_name),
           classification = COALESCE($4, classification), region = COALESCE($5, region), margin_mode = COALESCE($6, margin_mode),
           is_active = COALESCE($7, is_active), sort_order = COALESCE($8, sort_order), updated_at = NOW()
       WHERE id = $9 RETURNING *`,
      [broker_id ?? null, server_name ?? null, display_name ?? null, classification ?? null, region ?? null, margin_mode ?? null, is_active ?? null, sort_order ?? null, id]
    );
    if (!row) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }
    await logAdminAction(adminId(req), 'terminal_server_update', 'terminal_servers', String(id), { server_name: row.server_name });
    res.json({ ok: true, server: row });
  } catch (err) {
    handleErr(res, err);
  }
});

router.delete('/admin/terminal/servers/:id', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    await execute('DELETE FROM terminal_servers WHERE id = $1', [id]);
    await logAdminAction(adminId(req), 'terminal_server_delete', 'terminal_servers', String(id), {});
    res.json({ ok: true });
  } catch (err) {
    handleErr(res, err);
  }
});

// ---------- Instruments (live WS reload on mutation) ----------
router.get('/admin/terminal/instruments', requireDb, requireAdmin, async (_req, res) => {
  try {
    const rows = await query<any>('SELECT * FROM terminal_instruments ORDER BY sort_order ASC, symbol ASC');
    res.json({ ok: true, instruments: rows });
  } catch (err) {
    handleErr(res, err);
  }
});

router.post('/admin/terminal/instruments', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const b = req.body || {};
    if (!b.symbol || !b.deriv_code) {
      res.status(400).json({ error: 'symbol and deriv_code are required' });
      return;
    }
    const row = await queryOne<any>(
      `INSERT INTO terminal_instruments (
         symbol, deriv_code, category, description, digits, contract_size, tick_size, pip_size,
         spread_points, min_volume, max_volume, volume_step, margin_rate, base_currency, quote_currency, trade_mode, is_active, sort_order
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       RETURNING *`,
      [
        String(b.symbol).trim(),
        String(b.deriv_code).trim(),
        String(b.category || 'Synthetics').trim(),
        String(b.description || b.symbol).trim(),
        Number(b.digits ?? 2),
        Number(b.contract_size ?? 1),
        Number(b.tick_size ?? 0.01),
        Number(b.pip_size ?? 0.01),
        Number(b.spread_points ?? 10),
        Number(b.min_volume ?? 0.01),
        Number(b.max_volume ?? 100),
        Number(b.volume_step ?? 0.01),
        b.margin_rate !== undefined && b.margin_rate !== null && b.margin_rate !== '' ? Number(b.margin_rate) : null,
        String(b.base_currency || 'USD').trim().toUpperCase(),
        String(b.quote_currency || 'USD').trim().toUpperCase(),
        b.trade_mode === 'close_only' || b.trade_mode === 'disabled' ? b.trade_mode : 'full',
        b.is_active !== false,
        Number(b.sort_order ?? 100),
      ]
    );
    await derivFeed.reloadInstruments();
    await logAdminAction(adminId(req), 'terminal_instrument_create', 'terminal_instruments', String(row.id), { symbol: row.symbol });
    res.status(201).json({ ok: true, instrument: row });
  } catch (err) {
    handleErr(res, err);
  }
});

router.put('/admin/terminal/instruments/:id', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const b = req.body || {};
    const row = await queryOne<any>(
      `UPDATE terminal_instruments
       SET symbol = COALESCE($1, symbol), deriv_code = COALESCE($2, deriv_code), category = COALESCE($3, category),
           description = COALESCE($4, description), digits = COALESCE($5, digits), contract_size = COALESCE($6, contract_size),
           tick_size = COALESCE($7, tick_size), pip_size = COALESCE($8, pip_size), spread_points = COALESCE($9, spread_points),
           min_volume = COALESCE($10, min_volume), max_volume = COALESCE($11, max_volume), volume_step = COALESCE($12, volume_step),
           margin_rate = $13, base_currency = COALESCE($14, base_currency), quote_currency = COALESCE($15, quote_currency),
           trade_mode = COALESCE($16, trade_mode), is_active = COALESCE($17, is_active), sort_order = COALESCE($18, sort_order), updated_at = NOW()
       WHERE id = $19 RETURNING *`,
      [
        b.symbol ?? null,
        b.deriv_code ?? null,
        b.category ?? null,
        b.description ?? null,
        b.digits ?? null,
        b.contract_size ?? null,
        b.tick_size ?? null,
        b.pip_size ?? null,
        b.spread_points ?? null,
        b.min_volume ?? null,
        b.max_volume ?? null,
        b.volume_step ?? null,
        b.margin_rate !== undefined && b.margin_rate !== null && b.margin_rate !== '' ? Number(b.margin_rate) : null,
        b.base_currency ?? null,
        b.quote_currency ?? null,
        b.trade_mode ?? null,
        b.is_active ?? null,
        b.sort_order ?? null,
        id,
      ]
    );
    if (!row) {
      res.status(404).json({ error: 'Instrument not found' });
      return;
    }
    await derivFeed.reloadInstruments();
    await logAdminAction(adminId(req), 'terminal_instrument_update', 'terminal_instruments', String(id), { symbol: row.symbol });
    res.json({ ok: true, instrument: row });
  } catch (err) {
    handleErr(res, err);
  }
});

router.delete('/admin/terminal/instruments/:id', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    await execute('DELETE FROM terminal_instruments WHERE id = $1', [id]);
    await derivFeed.reloadInstruments();
    await logAdminAction(adminId(req), 'terminal_instrument_delete', 'terminal_instruments', String(id), {});
    res.json({ ok: true });
  } catch (err) {
    handleErr(res, err);
  }
});

// ---------- Trading Accounts ----------
router.get('/admin/terminal/accounts', requireDb, requireAdmin, async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const cls = String(req.query.classification || '').trim();
    const params: any[] = [];
    const clauses: string[] = [];
    if (q) {
      params.push(`%${q}%`);
      clauses.push(`(a.account_number ILIKE $${params.length} OR a.holder_name ILIKE $${params.length} OR u.email ILIKE $${params.length})`);
    }
    if (cls === 'real' || cls === 'demo') {
      params.push(cls);
      clauses.push(`a.classification = $${params.length}`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await query<any>(
      `SELECT a.*, u.email AS user_email, u.full_name AS user_name
       FROM terminal_accounts a
       LEFT JOIN users u ON u.id = a.user_id
       ${where}
       ORDER BY a.id DESC LIMIT 200`,
      params
    );
    res.json({
      ok: true,
      accounts: rows.map((r: any) => ({ ...serializeTerminalAccount(r), userEmail: r.user_email, userName: r.user_name })),
    });
  } catch (err) {
    handleErr(res, err);
  }
});

router.post('/admin/terminal/accounts/:id/adjust', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const { balanceDelta = 0, creditDelta = 0, leverage, tradingEnabled, status, comment = 'Admin adjustment' } = req.body || {};
    const bDelta = Number(balanceDelta || 0);
    const cDelta = Number(creditDelta || 0);

    const updated = await withTransaction(async (client) => {
      const cur = await client.query('SELECT * FROM terminal_accounts WHERE id = $1 FOR UPDATE', [id]);
      if (cur.rows.length === 0) {
        const err = new Error('Account not found') as Error & { status?: number };
        err.status = 404;
        throw err;
      }
      const acc = cur.rows[0];
      const nextBal = Number((Number(acc.balance) + bDelta).toFixed(2));
      const nextCred = Number((Number(acc.credit) + cDelta).toFixed(2));
      const nextLev = leverage !== undefined && Number(leverage) > 0 ? Number(leverage) : Number(acc.leverage);
      const nextEnabled = tradingEnabled !== undefined ? Boolean(tradingEnabled) : Boolean(acc.trading_enabled);
      const nextStatus = status === 'suspended' || status === 'closed' || status === 'active' ? status : String(acc.status);

      const upd = await client.query(
        `UPDATE terminal_accounts
         SET balance = $1, credit = $2, leverage = $3, trading_enabled = $4, status = $5, updated_at = NOW()
         WHERE id = $6 RETURNING *`,
        [nextBal, nextCred, nextLev, nextEnabled, nextStatus, id]
      );

      if (Math.abs(bDelta) > 0) {
        const ticket = (Date.now() % 1_000_000_000) * 1000 + crypto.randomInt(100, 999);
        await client.query(
          `INSERT INTO terminal_history_deals (
             deal_ticket, account_id, user_id, symbol, side, entry_type, volume, open_price, close_price, profit, comment
           )
           VALUES ($1,$2,$3,'BALANCE',$4,'balance',0,0,0,$5,$6)`,
          [ticket, id, acc.user_id, bDelta >= 0 ? 'buy' : 'sell', bDelta, String(comment).slice(0, 120)]
        );
      }
      if (Math.abs(cDelta) > 0) {
        const ticket = (Date.now() % 1_000_000_000) * 1000 + crypto.randomInt(100, 999);
        await client.query(
          `INSERT INTO terminal_history_deals (
             deal_ticket, account_id, user_id, symbol, side, entry_type, volume, open_price, close_price, profit, comment
           )
           VALUES ($1,$2,$3,'CREDIT',$4,'credit',0,0,0,$5,$6)`,
          [ticket, id, acc.user_id, cDelta >= 0 ? 'buy' : 'sell', cDelta, String(comment).slice(0, 120)]
        );
      }
      return upd.rows[0];
    });

    await appendJournalLog({
      userId: Number(updated.user_id),
      accountId: id,
      source: 'Admin',
      message: `Account updated: Δbal ${bDelta.toFixed(2)}, Δcred ${cDelta.toFixed(2)}, lev 1:${updated.leverage}, status ${updated.status}`,
    });
    await logAdminAction(adminId(req), 'terminal_account_adjust', 'terminal_accounts', String(id), { bDelta, cDelta, status: updated.status });
    res.json({ ok: true, account: serializeTerminalAccount(updated) });
  } catch (err) {
    handleErr(res, err);
  }
});

router.post('/admin/terminal/accounts/:id/reset-demo', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const targetBalance = Number(req.body?.balance ?? 10000);
    const row = await queryOne<any>('SELECT * FROM terminal_accounts WHERE id = $1', [id]);
    if (!row || row.classification !== 'demo') {
      res.status(400).json({ error: 'Only demo accounts can be reset' });
      return;
    }
    await execute('DELETE FROM terminal_positions WHERE account_id = $1', [id]);
    await execute(`UPDATE terminal_orders SET status = 'cancelled', updated_at = NOW() WHERE account_id = $1 AND status = 'pending'`, [id]);
    const upd = await queryOne<any>(
      'UPDATE terminal_accounts SET balance = $1, credit = 0, updated_at = NOW() WHERE id = $2 RETURNING *',
      [targetBalance, id]
    );
    await logAdminAction(adminId(req), 'terminal_account_reset_demo', 'terminal_accounts', String(id), { targetBalance });
    res.json({ ok: true, account: serializeTerminalAccount(upd) });
  } catch (err) {
    handleErr(res, err);
  }
});

// ---------- Orders, Positions, Deals ----------
router.get('/admin/terminal/positions', requireDb, requireAdmin, async (_req, res) => {
  try {
    const rows = await query<any>(
      `SELECT p.*, a.account_number, a.server_name, u.email AS user_email
       FROM terminal_positions p
       LEFT JOIN terminal_accounts a ON a.id = p.account_id
       LEFT JOIN users u ON u.id = p.user_id
       ORDER BY p.id DESC LIMIT 300`
    );
    res.json({ ok: true, positions: rows });
  } catch (err) {
    handleErr(res, err);
  }
});

router.put('/admin/terminal/positions/:id', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const sl = req.body?.stop_loss === null || req.body?.stop_loss === '' ? null : Number(req.body?.stop_loss);
    const tp = req.body?.take_profit === null || req.body?.take_profit === '' ? null : Number(req.body?.take_profit);
    const row = await queryOne<any>(
      'UPDATE terminal_positions SET stop_loss = $1, take_profit = $2, updated_at = NOW() WHERE id = $3 RETURNING *',
      [sl, tp, id]
    );
    await logAdminAction(adminId(req), 'terminal_position_edit', 'terminal_positions', String(id), { sl, tp });
    res.json({ ok: true, position: row });
  } catch (err) {
    handleErr(res, err);
  }
});

router.post('/admin/terminal/positions/:id/force-close', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const result = await closeTerminalPosition({ userId: 0, positionId: id, reason: 'Admin Force Close', adminBypass: true });
    await logAdminAction(adminId(req), 'terminal_position_force_close', 'terminal_positions', String(id), { profit: result.realizedProfit });
    res.json({ ok: true, ...result });
  } catch (err) {
    handleErr(res, err);
  }
});

router.get('/admin/terminal/orders', requireDb, requireAdmin, async (_req, res) => {
  try {
    const rows = await query<any>(
      `SELECT o.*, a.account_number, a.server_name, u.email AS user_email
       FROM terminal_orders o
       LEFT JOIN terminal_accounts a ON a.id = o.account_id
       LEFT JOIN users u ON u.id = o.user_id
       ORDER BY o.id DESC LIMIT 300`
    );
    res.json({ ok: true, orders: rows });
  } catch (err) {
    handleErr(res, err);
  }
});

router.delete('/admin/terminal/orders/:id', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const result = await cancelTerminalOrder({ userId: 0, orderId: id, adminBypass: true });
    await logAdminAction(adminId(req), 'terminal_order_cancel', 'terminal_orders', String(id), {});
    res.json({ ok: true, ...result });
  } catch (err) {
    handleErr(res, err);
  }
});

router.get('/admin/terminal/deals', requireDb, requireAdmin, async (_req, res) => {
  try {
    const rows = await query<any>(
      `SELECT d.*, a.account_number, a.server_name, u.email AS user_email
       FROM terminal_history_deals d
       LEFT JOIN terminal_accounts a ON a.id = d.account_id
       LEFT JOIN users u ON u.id = d.user_id
       ORDER BY d.id DESC LIMIT 300`
    );
    res.json({ ok: true, deals: rows });
  } catch (err) {
    handleErr(res, err);
  }
});

// ---------- Mailbox, News, Calendar ----------
router.get('/admin/terminal/mailbox', requireDb, requireAdmin, async (_req, res) => {
  try {
    const rows = await query<any>(
      `SELECT m.*, u.email AS user_email
       FROM terminal_mailbox_messages m LEFT JOIN users u ON u.id = m.user_id
       ORDER BY m.id DESC LIMIT 200`
    );
    res.json({ ok: true, messages: rows });
  } catch (err) {
    handleErr(res, err);
  }
});

router.post('/admin/terminal/mailbox', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const { user_id, account_id, sender = 'Deriv (SVG) LLC', subject, body } = req.body || {};
    if (!subject || !body) {
      res.status(400).json({ error: 'subject and body are required' });
      return;
    }
    const row = await queryOne<any>(
      `INSERT INTO terminal_mailbox_messages (user_id, account_id, sender, subject, body)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [user_id ? Number(user_id) : null, account_id ? Number(account_id) : null, String(sender), String(subject), String(body)]
    );
    await logAdminAction(adminId(req), 'terminal_mailbox_create', 'terminal_mailbox_messages', String(row.id), { subject });
    res.status(201).json({ ok: true, message: row });
  } catch (err) {
    handleErr(res, err);
  }
});

router.delete('/admin/terminal/mailbox/:id', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    await execute('DELETE FROM terminal_mailbox_messages WHERE id = $1', [Number(req.params.id)]);
    res.json({ ok: true });
  } catch (err) {
    handleErr(res, err);
  }
});

router.get('/admin/terminal/news', requireDb, requireAdmin, async (_req, res) => {
  try {
    const rows = await query<any>('SELECT * FROM terminal_news ORDER BY published_at DESC LIMIT 200');
    res.json({ ok: true, news: rows });
  } catch (err) {
    handleErr(res, err);
  }
});

router.post('/admin/terminal/news', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const { title, source = 'Deriv (SVG) LLC', category = 'Markets', summary, body = '', is_active = true } = req.body || {};
    if (!title || !summary) {
      res.status(400).json({ error: 'title and summary are required' });
      return;
    }
    const row = await queryOne<any>(
      `INSERT INTO terminal_news (title, source, category, summary, body, is_active)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [String(title), String(source), String(category), String(summary), String(body), Boolean(is_active)]
    );
    res.status(201).json({ ok: true, item: row });
  } catch (err) {
    handleErr(res, err);
  }
});

router.put('/admin/terminal/news/:id', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const { title, source, category, summary, body, is_active } = req.body || {};
    const row = await queryOne<any>(
      `UPDATE terminal_news SET title = COALESCE($1, title), source = COALESCE($2, source),
       category = COALESCE($3, category), summary = COALESCE($4, summary), body = COALESCE($5, body),
       is_active = COALESCE($6, is_active) WHERE id = $7 RETURNING *`,
      [title ?? null, source ?? null, category ?? null, summary ?? null, body ?? null, is_active ?? null, id]
    );
    res.json({ ok: true, item: row });
  } catch (err) {
    handleErr(res, err);
  }
});

router.delete('/admin/terminal/news/:id', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    await execute('DELETE FROM terminal_news WHERE id = $1', [Number(req.params.id)]);
    res.json({ ok: true });
  } catch (err) {
    handleErr(res, err);
  }
});

router.get('/admin/terminal/calendar', requireDb, requireAdmin, async (_req, res) => {
  try {
    const rows = await query<any>('SELECT * FROM terminal_calendar_events ORDER BY event_time DESC LIMIT 200');
    res.json({ ok: true, events: rows });
  } catch (err) {
    handleErr(res, err);
  }
});

router.post('/admin/terminal/calendar', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const { title, currency = 'USD', country = 'US', impact = 'medium', forecast = '', previous = '', actual = '', event_time, is_active = true } = req.body || {};
    if (!title || !event_time) {
      res.status(400).json({ error: 'title and event_time are required' });
      return;
    }
    const row = await queryOne<any>(
      `INSERT INTO terminal_calendar_events (title, currency, country, impact, forecast, previous, actual, event_time, is_active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [
        String(title),
        String(currency).toUpperCase(),
        String(country).toUpperCase(),
        impact === 'high' || impact === 'low' ? impact : 'medium',
        String(forecast),
        String(previous),
        String(actual),
        new Date(event_time).toISOString(),
        Boolean(is_active),
      ]
    );
    res.status(201).json({ ok: true, event: row });
  } catch (err) {
    handleErr(res, err);
  }
});

router.put('/admin/terminal/calendar/:id', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const { title, currency, country, impact, forecast, previous, actual, event_time, is_active } = req.body || {};
    const row = await queryOne<any>(
      `UPDATE terminal_calendar_events
       SET title = COALESCE($1, title), currency = COALESCE($2, currency), country = COALESCE($3, country),
           impact = COALESCE($4, impact), forecast = COALESCE($5, forecast), previous = COALESCE($6, previous),
           actual = COALESCE($7, actual), event_time = COALESCE($8, event_time), is_active = COALESCE($9, is_active)
       WHERE id = $10 RETURNING *`,
      [title ?? null, currency ?? null, country ?? null, impact ?? null, forecast ?? null, previous ?? null, actual ?? null, event_time ? new Date(event_time).toISOString() : null, is_active ?? null, id]
    );
    res.json({ ok: true, event: row });
  } catch (err) {
    handleErr(res, err);
  }
});

router.delete('/admin/terminal/calendar/:id', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    await execute('DELETE FROM terminal_calendar_events WHERE id = $1', [Number(req.params.id)]);
    res.json({ ok: true });
  } catch (err) {
    handleErr(res, err);
  }
});

// ---------- Journal & Live Feed Status ----------
router.get('/admin/terminal/journal', requireDb, requireAdmin, async (_req, res) => {
  try {
    const rows = await query<any>(
      `SELECT j.*, u.email AS user_email FROM terminal_journal_logs j
       LEFT JOIN users u ON u.id = j.user_id ORDER BY j.id DESC LIMIT 300`
    );
    res.json({ ok: true, logs: rows, feedStatus: derivFeed.getStatus() });
  } catch (err) {
    handleErr(res, err);
  }
});

router.get('/admin/terminal/feed/status', requireDb, requireAdmin, async (_req, res) => {
  res.json({ ok: true, feedStatus: derivFeed.getStatus() });
});

router.post('/admin/terminal/feed/reconnect', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  derivFeed.forceReconnect();
  await logAdminAction(adminId(req), 'terminal_feed_reconnect', 'terminal_feed', 'deriv_ws', {});
  res.json({ ok: true, feedStatus: derivFeed.getStatus() });
});

export default router;
