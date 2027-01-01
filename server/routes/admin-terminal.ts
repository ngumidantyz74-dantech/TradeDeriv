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
import { runScalperBotTick } from '../terminal/scalper-bot-engine.ts';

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

// ---------- Internal Scalper Bots (ADMIN ONLY - target_win_rate_pct never exposed to non-admin APIs) ----------
const VALID_BOT_TIMEFRAMES = new Set(['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1']);
const VALID_BOT_STATUS = new Set(['active', 'paused', 'stopped']);

router.get('/admin/terminal/scalper-bots', requireDb, requireAdmin, async (_req, res) => {
  try {
    const bots = await query<any>(
      `SELECT b.*,
              COALESCE((SELECT COUNT(*) FROM terminal_scalper_bot_accounts ba WHERE ba.bot_id = b.id), 0)::int AS assigned_count,
              COALESCE((SELECT COUNT(*) FROM terminal_scalper_bot_accounts ba WHERE ba.bot_id = b.id AND ba.is_enabled = TRUE), 0)::int AS active_assigned_count,
              COALESCE((SELECT SUM(ba.total_trades) FROM terminal_scalper_bot_accounts ba WHERE ba.bot_id = b.id), 0)::int AS total_trades,
              COALESCE((SELECT SUM(ba.winning_trades) FROM terminal_scalper_bot_accounts ba WHERE ba.bot_id = b.id), 0)::int AS winning_trades,
              COALESCE((SELECT SUM(ba.losing_trades) FROM terminal_scalper_bot_accounts ba WHERE ba.bot_id = b.id), 0)::int AS losing_trades,
              COALESCE((SELECT SUM(ba.total_profit) FROM terminal_scalper_bot_accounts ba WHERE ba.bot_id = b.id), 0)::numeric(18,2) AS total_profit
       FROM terminal_scalper_bots b
       ORDER BY b.id DESC`
    );
    res.json({ ok: true, bots });
  } catch (err) {
    handleErr(res, err);
  }
});

router.post('/admin/terminal/scalper-bots', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const b = req.body || {};
    const name = String(b.name || '').trim();
    const symbol = String(b.symbol || 'Volatility 75 Index').trim();
    const timeframe = VALID_BOT_TIMEFRAMES.has(String(b.timeframe || 'M1').toUpperCase())
      ? String(b.timeframe || 'M1').toUpperCase()
      : 'M1';
    const lotSize = Number(b.lot_size ?? 0.001);
    const slPoints = Math.max(0, Number(b.sl_points ?? 0));
    const tpPoints = Math.max(0, Number(b.tp_points ?? 0));
    const maxConcurrent = Math.max(1, Math.min(50, Math.round(Number(b.max_concurrent_trades ?? 1))));
    const intervalSec = Math.max(1, Math.min(86400, Math.round(Number(b.trade_interval_seconds ?? 30))));
    const targetWinRate = Number(b.target_win_rate_pct ?? 75);
    const minProfit = Math.max(0, Number(b.min_profit_usd ?? 0.5));
    const maxProfit = Math.max(minProfit, Number(b.max_profit_usd ?? 5));
    const status = VALID_BOT_STATUS.has(String(b.status)) ? String(b.status) : 'paused';

    if (!name) {
      res.status(400).json({ error: 'Bot name is required' });
      return;
    }
    if (!Number.isFinite(lotSize) || lotSize <= 0) {
      res.status(400).json({ error: 'lot_size must be greater than 0' });
      return;
    }
    if (!Number.isFinite(targetWinRate) || targetWinRate < 0 || targetWinRate > 100) {
      res.status(400).json({ error: 'target_win_rate_pct must be between 0 and 100' });
      return;
    }
    const spec = derivFeed.getInstrument(symbol);
    if (!spec) {
      res.status(400).json({ error: `Unknown instrument symbol: ${symbol}` });
      return;
    }

    const row = await queryOne<any>(
      `INSERT INTO terminal_scalper_bots (
         name, description, symbol, timeframe, lot_size, sl_points, tp_points,
         max_concurrent_trades, trade_interval_seconds, target_win_rate_pct,
         min_profit_usd, max_profit_usd, status, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       RETURNING *`,
      [
        name.slice(0, 80),
        String(b.description || '').slice(0, 300),
        spec.symbol,
        timeframe,
        lotSize,
        slPoints,
        tpPoints,
        maxConcurrent,
        intervalSec,
        targetWinRate,
        minProfit,
        maxProfit,
        status,
        adminId(req) || null,
      ]
    );
    await logAdminAction(adminId(req), 'terminal_scalper_bot_create', 'terminal_scalper_bots', String(row.id), {
      name: row.name,
      symbol: row.symbol,
      status: row.status,
    });
    res.status(201).json({ ok: true, bot: row });
  } catch (err) {
    handleErr(res, err);
  }
});

router.put('/admin/terminal/scalper-bots/:id', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const b = req.body || {};
    if (b.symbol !== undefined && !derivFeed.getInstrument(String(b.symbol).trim())) {
      res.status(400).json({ error: `Unknown instrument symbol: ${b.symbol}` });
      return;
    }
    if (b.target_win_rate_pct !== undefined) {
      const wr = Number(b.target_win_rate_pct);
      if (!Number.isFinite(wr) || wr < 0 || wr > 100) {
        res.status(400).json({ error: 'target_win_rate_pct must be between 0 and 100' });
        return;
      }
    }
    if (b.lot_size !== undefined && (!Number.isFinite(Number(b.lot_size)) || Number(b.lot_size) <= 0)) {
      res.status(400).json({ error: 'lot_size must be greater than 0' });
      return;
    }
    const tf = b.timeframe !== undefined ? String(b.timeframe).toUpperCase() : null;
    if (tf !== null && !VALID_BOT_TIMEFRAMES.has(tf)) {
      res.status(400).json({ error: 'Invalid timeframe' });
      return;
    }
    const st = b.status !== undefined ? String(b.status) : null;
    if (st !== null && !VALID_BOT_STATUS.has(st)) {
      res.status(400).json({ error: 'Invalid status' });
      return;
    }
    const row = await queryOne<any>(
      `UPDATE terminal_scalper_bots
       SET name = COALESCE($1, name),
           description = COALESCE($2, description),
           symbol = COALESCE($3, symbol),
           timeframe = COALESCE($4, timeframe),
           lot_size = COALESCE($5, lot_size),
           sl_points = COALESCE($6, sl_points),
           tp_points = COALESCE($7, tp_points),
           max_concurrent_trades = COALESCE($8, max_concurrent_trades),
           trade_interval_seconds = COALESCE($9, trade_interval_seconds),
           target_win_rate_pct = COALESCE($10, target_win_rate_pct),
           min_profit_usd = COALESCE($11, min_profit_usd),
           max_profit_usd = COALESCE($12, max_profit_usd),
           status = COALESCE($13, status),
           updated_at = NOW()
       WHERE id = $14
       RETURNING *`,
      [
        b.name !== undefined ? String(b.name).trim().slice(0, 80) : null,
        b.description !== undefined ? String(b.description).slice(0, 300) : null,
        b.symbol !== undefined ? String(b.symbol).trim() : null,
        tf,
        b.lot_size !== undefined ? Number(b.lot_size) : null,
        b.sl_points !== undefined ? Math.max(0, Number(b.sl_points)) : null,
        b.tp_points !== undefined ? Math.max(0, Number(b.tp_points)) : null,
        b.max_concurrent_trades !== undefined ? Math.max(1, Math.min(50, Math.round(Number(b.max_concurrent_trades)))) : null,
        b.trade_interval_seconds !== undefined ? Math.max(1, Math.min(86400, Math.round(Number(b.trade_interval_seconds)))) : null,
        b.target_win_rate_pct !== undefined ? Number(b.target_win_rate_pct) : null,
        b.min_profit_usd !== undefined ? Math.max(0, Number(b.min_profit_usd)) : null,
        b.max_profit_usd !== undefined ? Math.max(0, Number(b.max_profit_usd)) : null,
        st,
        id,
      ]
    );
    if (!row) {
      res.status(404).json({ error: 'Scalper bot not found' });
      return;
    }
    await logAdminAction(adminId(req), 'terminal_scalper_bot_update', 'terminal_scalper_bots', String(id), {
      name: row.name,
      status: row.status,
    });
    res.json({ ok: true, bot: row });
  } catch (err) {
    handleErr(res, err);
  }
});

router.delete('/admin/terminal/scalper-bots/:id', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    await execute('DELETE FROM terminal_scalper_bots WHERE id = $1', [id]);
    await logAdminAction(adminId(req), 'terminal_scalper_bot_delete', 'terminal_scalper_bots', String(id), {});
    res.json({ ok: true });
  } catch (err) {
    handleErr(res, err);
  }
});

router.post('/admin/terminal/scalper-bots/:id/status', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const status = String(req.body?.status || '').toLowerCase();
    if (!VALID_BOT_STATUS.has(status)) {
      res.status(400).json({ error: 'status must be active, paused, or stopped' });
      return;
    }
    const row = await queryOne<any>(
      'UPDATE terminal_scalper_bots SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
      [status, id]
    );
    if (!row) {
      res.status(404).json({ error: 'Scalper bot not found' });
      return;
    }
    await logAdminAction(adminId(req), 'terminal_scalper_bot_status', 'terminal_scalper_bots', String(id), { status });
    res.json({ ok: true, bot: row });
  } catch (err) {
    handleErr(res, err);
  }
});

router.get('/admin/terminal/scalper-bots/:id/accounts', requireDb, requireAdmin, async (req, res) => {
  try {
    const botId = Number(req.params.id);
    const rows = await query<any>(
      `SELECT ba.*, a.account_number, a.server_name, a.classification, a.balance, a.currency,
              a.holder_name, u.email AS user_email
       FROM terminal_scalper_bot_accounts ba
       INNER JOIN terminal_accounts a ON a.id = ba.account_id
       LEFT JOIN users u ON u.id = a.user_id
       WHERE ba.bot_id = $1
       ORDER BY ba.id DESC`,
      [botId]
    );
    res.json({ ok: true, accounts: rows });
  } catch (err) {
    handleErr(res, err);
  }
});

router.post('/admin/terminal/scalper-bots/:id/accounts', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const botId = Number(req.params.id);
    const accountId = Number(req.body?.account_id);
    const isEnabled = req.body?.is_enabled !== false;
    const customLot =
      req.body?.custom_lot_size !== undefined && req.body?.custom_lot_size !== null && req.body?.custom_lot_size !== ''
        ? Number(req.body.custom_lot_size)
        : null;
    const dailyTarget =
      req.body?.daily_profit_target !== undefined &&
      req.body?.daily_profit_target !== null &&
      req.body?.daily_profit_target !== ''
        ? Number(req.body.daily_profit_target)
        : null;

    if (!Number.isFinite(accountId) || accountId <= 0) {
      res.status(400).json({ error: 'Valid account_id is required' });
      return;
    }
    if (customLot !== null && (!Number.isFinite(customLot) || customLot <= 0)) {
      res.status(400).json({ error: 'custom_lot_size must be greater than 0' });
      return;
    }
    const botExists = await queryOne<any>('SELECT id FROM terminal_scalper_bots WHERE id = $1', [botId]);
    if (!botExists) {
      res.status(404).json({ error: 'Scalper bot not found' });
      return;
    }
    const accExists = await queryOne<any>(
      'SELECT id, account_number, server_name, classification FROM terminal_accounts WHERE id = $1',
      [accountId]
    );
    if (!accExists) {
      res.status(404).json({ error: 'Target trading account not found' });
      return;
    }

    const row = await queryOne<any>(
      `INSERT INTO terminal_scalper_bot_accounts (bot_id, account_id, is_enabled, custom_lot_size, daily_profit_target)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (bot_id, account_id) DO UPDATE SET
         is_enabled = EXCLUDED.is_enabled,
         custom_lot_size = EXCLUDED.custom_lot_size,
         daily_profit_target = EXCLUDED.daily_profit_target,
         updated_at = NOW()
       RETURNING *`,
      [botId, accountId, isEnabled, customLot, dailyTarget]
    );
    await logAdminAction(adminId(req), 'terminal_scalper_bot_assign', 'terminal_scalper_bot_accounts', String(row.id), {
      botId,
      accountId,
      accountNumber: accExists.account_number,
      isEnabled,
    });
    res.status(201).json({ ok: true, assignment: row });
  } catch (err) {
    handleErr(res, err);
  }
});

router.put('/admin/terminal/scalper-bots/:id/accounts/:assignmentId', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const botId = Number(req.params.id);
    const assignmentId = Number(req.params.assignmentId);
    const b = req.body || {};
    const customLot =
      b.custom_lot_size === '' || b.custom_lot_size === null
        ? null
        : b.custom_lot_size !== undefined
          ? Number(b.custom_lot_size)
          : undefined;
    const dailyTarget =
      b.daily_profit_target === '' || b.daily_profit_target === null
        ? null
        : b.daily_profit_target !== undefined
          ? Number(b.daily_profit_target)
          : undefined;
    const row = await queryOne<any>(
      `UPDATE terminal_scalper_bot_accounts
       SET is_enabled = COALESCE($1, is_enabled),
           custom_lot_size = CASE WHEN $2 THEN $3 ELSE custom_lot_size END,
           daily_profit_target = CASE WHEN $4 THEN $5 ELSE daily_profit_target END,
           updated_at = NOW()
       WHERE id = $6 AND bot_id = $7
       RETURNING *`,
      [
        b.is_enabled !== undefined ? Boolean(b.is_enabled) : null,
        customLot !== undefined,
        customLot ?? null,
        dailyTarget !== undefined,
        dailyTarget ?? null,
        assignmentId,
        botId,
      ]
    );
    if (!row) {
      res.status(404).json({ error: 'Assignment not found' });
      return;
    }
    res.json({ ok: true, assignment: row });
  } catch (err) {
    handleErr(res, err);
  }
});

router.delete('/admin/terminal/scalper-bots/:id/accounts/:assignmentId', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const botId = Number(req.params.id);
    const assignmentId = Number(req.params.assignmentId);
    await execute('DELETE FROM terminal_scalper_bot_accounts WHERE id = $1 AND bot_id = $2', [assignmentId, botId]);
    res.json({ ok: true });
  } catch (err) {
    handleErr(res, err);
  }
});

router.get('/admin/terminal/scalper-bots/:id/logs', requireDb, requireAdmin, async (req, res) => {
  try {
    const botId = Number(req.params.id);
    const logs = await query<any>(
      `SELECT l.*, a.account_number, a.server_name, a.classification
       FROM terminal_scalper_bot_logs l
       LEFT JOIN terminal_accounts a ON a.id = l.account_id
       WHERE l.bot_id = $1
       ORDER BY l.id DESC
       LIMIT 200`,
      [botId]
    );
    const summary = await queryOne<any>(
      `SELECT
         COUNT(*) FILTER (WHERE action = 'close')::int AS total_closed,
         COUNT(*) FILTER (WHERE action = 'close' AND outcome = 'win')::int AS wins,
         COUNT(*) FILTER (WHERE action = 'close' AND outcome = 'loss')::int AS losses,
         COALESCE(SUM(profit) FILTER (WHERE action = 'close'), 0)::numeric(18,2) AS total_profit
       FROM terminal_scalper_bot_logs
       WHERE bot_id = $1`,
      [botId]
    );
    res.json({ ok: true, logs, summary });
  } catch (err) {
    handleErr(res, err);
  }
});

router.post('/admin/terminal/scalper-bots/:id/run-tick', requireDb, requireAdmin, async (req: AuthRequest, res) => {
  try {
    const botId = Number(req.params.id);
    const result = await runScalperBotTick({
      botId,
      forceOpen: Boolean(req.body?.forceOpen),
      forceCloseAll: Boolean(req.body?.forceCloseAll),
    });
    await logAdminAction(adminId(req), 'terminal_scalper_bot_tick', 'terminal_scalper_bots', String(botId), { ...result });
    res.json({ ok: true, result });
  } catch (err) {
    handleErr(res, err);
  }
});

export default router;
