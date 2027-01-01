import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { ensureDatabaseSchema, queryOne, execute } from '../server/db.ts';
import {
  syncConnectedAccountBalanceToTerminal,
  placeTerminalOrder,
  closeTerminalPosition,
  terminalEvents,
} from '../server/terminal/engine.ts';
import { derivFeed } from '../server/terminal/deriv-feed.ts';
import { getEffectiveCfdBalance, getCanonicalBalances } from '../src/lib/balances.ts';
import { QUANTUM_THEMES, getContrastTextColor } from '../src/lib/quantumTheme.ts';

async function main() {
  await ensureDatabaseSchema();

  // 1. Verify Quantum theme contrast and complete token surface consistency
  for (const t of Object.values(QUANTUM_THEMES)) {
    assert.ok(t.panelInsetBg && t.controlBg && t.chartBg && t.chartText && t.overlayBg, `Missing tokens on ${t.id}`);
    const fg = getContrastTextColor(t.defaultAccent);
    assert.ok(fg === '#FFFFFF' || fg === '#0F172A', `Unexpected contrast fg on ${t.id}`);
  }
  console.log('[OK] Quantum theme palettes complete with accessible contrast text');

  // 2. Verify getEffectiveCfdBalance & getCanonicalBalances respect authoritative $0.00
  const boundZeroAcc: any = {
    id: 901,
    deriv_login_id: '14082395',
    deriv_account_id: '14082395',
    account_type: 'mt5_standard',
    platform: 'mt5',
    currency: 'USD',
    is_virtual: false,
    status: 'active',
    balance: 250.0, // stale connected_accounts value
    allocated_balance: 0, // authoritative $0.00 from metat5_accounts
    metat5_account_ref: 'MT5A_ABCDEF123456',
    balance_locked_by_admin: false,
  };
  assert.equal(getEffectiveCfdBalance(boundZeroAcc), 0, 'Bound account with allocated_balance=0 must return 0');

  const canon = getCanonicalBalances(
    {
      id: 1,
      real_wallets: { main_usd: 50, options: 10, mt5_standard: 999, mt5_gold: 0, exchange_usdt: 0 },
    } as any,
    [boundZeroAcc],
    'real',
    boundZeroAcc,
    'cfd',
    'mt5_standard'
  );
  assert.equal(canon.mt5StdBal, 0, 'Canonical mt5_standard must respect authoritative $0.00');
  assert.equal(canon.activeTradingBalance, 0, 'Active trading balance must respect authoritative $0.00');
  console.log('[OK] Authoritative $0.00 CFD balance respected without stale fallback');

  // 3. Verify live DB auto-sync across connected_accounts <-> metat5_accounts <-> terminal_accounts <-> real_wallets_json
  const suffix = crypto.randomBytes(4).toString('hex');
  const email = `turn4-sync-${suffix}@example.com`;
  const userRow = await queryOne<{ id: number }>(
    `INSERT INTO users (email, full_name, password_hash, role, status, real_wallets_json, demo_wallets_json)
     VALUES ($1, 'Turn4 Sync Tester', 'hash', 'user', 'active', $2, $3)
     RETURNING id`,
    [
      email,
      JSON.stringify({ main_usd: 100, options: 0, mt5_standard: 120.5, mt5_gold: 0, exchange_usdt: 0 }),
      JSON.stringify({ main_usd: 10000, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 }),
    ]
  );
  const userId = Number(userRow!.id);
  const m5Ref = `MT5A_${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
  const loginNum = String(10000000 + crypto.randomInt(100000, 8999999));

  try {
    const ca = await queryOne<{ id: number }>(
      `INSERT INTO connected_accounts (user_id, deriv_login_id, deriv_account_id, account_type, platform, currency, is_virtual, balance, last_known_balance, status)
       VALUES ($1, $2, $2, 'mt5_standard', 'mt5', 'USD', FALSE, 120.50, 120.50, 'active')
       RETURNING id`,
      [userId, loginNum]
    );
    const connectedAccountId = Number(ca!.id);

    await execute(
      `INSERT INTO metat5_accounts (metat5_account_ref, user_id, connected_account_id, external_login_id, account_type, wallet_bucket, currency, is_virtual, leverage, status, allocated_balance, equity)
       VALUES ($1, $2, $3, $4, 'standard', 'mt5_standard', 'USD', FALSE, 1000, 'active', 120.50, 120.50)`,
      [m5Ref, userId, connectedAccountId, loginNum]
    );

    const ta = await queryOne<{ id: number }>(
      `INSERT INTO terminal_accounts (user_id, account_number, server_name, broker_code, broker_name, holder_name, classification, region, margin_mode, currency, leverage, balance, credit, trading_enabled, status, linked_metat5_ref)
       VALUES ($1, $2, 'Deriv-Server-02', 'DerivSVG', 'Deriv (SVG) LLC', 'TURN4 TEST', 'real', 'SVG', 'Hedging', 'USD', 1000, 120.50, 0.00, TRUE, 'active', $3)
       RETURNING id`,
      [userId, loginNum, m5Ref]
    );
    const termAccountId = Number(ta!.id);

    // 3a. Simulate Admin / Live Deriv sync update on connected_accounts
    let wsBalanceEvent: any = null;
    const onBal = (ev: any) => {
      if (ev.userId === userId && ev.accountId === termAccountId) wsBalanceEvent = ev;
    };
    terminalEvents.on('balance:update', onBal);
    await execute(
      `UPDATE connected_accounts SET balance = 245.75, last_known_balance = 245.75 WHERE id = $1`,
      [connectedAccountId]
    );
    const touchedIds = await syncConnectedAccountBalanceToTerminal({
      userId,
      connectedAccountId,
      newBalance: 245.75,
      comment: 'Test sync',
    });
    terminalEvents.off('balance:update', onBal);

    assert.deepEqual(touchedIds, [termAccountId], 'Expected terminal account to be synced');
    assert.ok(wsBalanceEvent && Math.abs(wsBalanceEvent.balance - 245.75) < 0.001, 'Expected WS balance:update event');

    const m5After = await queryOne<any>('SELECT allocated_balance, equity FROM metat5_accounts WHERE metat5_account_ref = $1', [m5Ref]);
    const taAfter = await queryOne<any>('SELECT balance FROM terminal_accounts WHERE id = $1', [termAccountId]);
    assert.equal(Number(m5After.allocated_balance), 245.75);
    assert.equal(Number(m5After.equity), 245.75);
    assert.equal(Number(taAfter.balance), 245.75);
    console.log('[OK] Admin/Deriv sync propagated identically to metat5_accounts, terminal_accounts, and WS');

    // 3b. Open and close a real MT5 trade and confirm connected_accounts + metat5_accounts + real_wallets_json match
    await derivFeed.init({ connectWs: false });
    derivFeed.emitSyntheticTick('Step Index', 8200.0, 8200.1);
    const opened = await placeTerminalOrder({
      userId,
      accountId: termAccountId,
      symbol: 'Step Index',
      type: 'market',
      side: 'buy',
      volume: 0.1,
    });
    assert.ok(opened.position?.id, 'Expected opened position');

    const closed = await closeTerminalPosition({
      userId,
      positionId: opened.position.id,
      reason: 'Verify sync close',
      overrideClosePrice: Number(opened.position.openPrice) + 2.0,
    });
    const finalBal = Number(closed.overview.metrics.balance);

    const caCheck = await queryOne<any>('SELECT balance, last_known_balance FROM connected_accounts WHERE id = $1', [connectedAccountId]);
    const m5Check = await queryOne<any>('SELECT allocated_balance, equity FROM metat5_accounts WHERE metat5_account_ref = $1', [m5Ref]);
    const taCheck = await queryOne<any>('SELECT balance FROM terminal_accounts WHERE id = $1', [termAccountId]);
    const uCheck = await queryOne<any>('SELECT real_wallets_json FROM users WHERE id = $1', [userId]);
    const rw = typeof uCheck.real_wallets_json === 'string' ? JSON.parse(uCheck.real_wallets_json) : uCheck.real_wallets_json;

    assert.equal(Number(caCheck.balance), finalBal, 'connected_accounts.balance must match closed terminal balance');
    assert.equal(Number(caCheck.last_known_balance), finalBal, 'connected_accounts.last_known_balance must match');
    assert.equal(Number(m5Check.allocated_balance), finalBal, 'metat5_accounts.allocated_balance must match');
    assert.equal(Number(m5Check.equity), finalBal, 'metat5_accounts.equity must match');
    assert.equal(Number(taCheck.balance), finalBal, 'terminal_accounts.balance must match');
    assert.equal(Number(rw.mt5_standard), finalBal, 'users.real_wallets_json.mt5_standard must match');
    console.log(`[OK] Trade close synced exact balance $${finalBal.toFixed(2)} across all 4 tables`);

    // 3c. Verify syncing to exact $0.00 propagates across all linked tables
    await execute('UPDATE connected_accounts SET balance = 0, last_known_balance = 0 WHERE id = $1', [connectedAccountId]);
    await syncConnectedAccountBalanceToTerminal({
      userId,
      connectedAccountId,
      newBalance: 0,
      comment: 'Zero balance sync check',
    });
    const m5Zero = await queryOne<any>('SELECT allocated_balance, equity FROM metat5_accounts WHERE metat5_account_ref = $1', [m5Ref]);
    const taZero = await queryOne<any>('SELECT balance FROM terminal_accounts WHERE id = $1', [termAccountId]);
    assert.equal(Number(m5Zero.allocated_balance), 0);
    assert.equal(Number(m5Zero.equity), 0);
    assert.equal(Number(taZero.balance), 0);
    console.log('[OK] Exact $0.00 balance sync propagated cleanly');
    derivFeed.shutdown();
  } finally {
    await execute('DELETE FROM terminal_history_deals WHERE user_id = $1', [userId]);
    await execute('DELETE FROM terminal_positions WHERE user_id = $1', [userId]);
    await execute('DELETE FROM terminal_orders WHERE user_id = $1', [userId]);
    await execute('DELETE FROM terminal_journal_logs WHERE user_id = $1', [userId]);
    await execute('DELETE FROM terminal_accounts WHERE user_id = $1', [userId]);
    await execute('DELETE FROM metat5_accounts WHERE user_id = $1', [userId]);
    await execute('DELETE FROM connected_accounts WHERE user_id = $1', [userId]);
    await execute('DELETE FROM users WHERE id = $1', [userId]);
  }
  console.log('ALL TURN 4 SYNC CHECKS PASSED');
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
