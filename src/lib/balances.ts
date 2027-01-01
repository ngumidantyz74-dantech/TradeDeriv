import type { ConnectedAccount, ExchangePair, OrderRecord, TickData, UserProfile } from '../types';

export function computeLiveOrderMetrics(
  order: OrderRecord,
  ticks: Record<string, TickData>
): { currentPrice: number; pnl: number; isLive: boolean } {
  const entry = Number(order.entry_price || 0);
  const storedCur = Number(order.current_price || entry || 0);
  const storedPnl = Number(order.pnl || 0);
  const symTick = ticks[order.symbol];
  const ct = String(order.contract_type || '').toUpperCase();
  const isMult = ['MULTUP', 'MULTDOWN', 'BUY', 'SELL'].includes(ct);

  if (order.status === 'OPEN') {
    if (ct === 'ACCU') {
      const growthRate = Math.min(0.05, Math.max(0.01, Number(order.barrier || 0.02)));
      const elapsedTicks = Math.max(1, Math.floor((Date.now() - new Date(order.opened_at).getTime()) / 1500));
      const accrued = Number((Number(order.stake || 0) * (Math.pow(1 + growthRate, Math.min(45, elapsedTicks)) - 1)).toFixed(2));
      return {
        currentPrice: symTick && Number.isFinite(symTick.quote) ? symTick.quote : storedCur,
        pnl: Math.max(storedPnl, accrued),
        isLive: Boolean(symTick),
      };
    }

    if (symTick && Number.isFinite(symTick.quote) && symTick.quote > 0 && entry > 0) {
      if (isMult) {
        const isUp = ct === 'MULTUP' || String(order.side || '').toUpperCase() === 'BUY';
        const pctDiff = (symTick.quote - entry) / entry;
        const directional = isUp ? pctDiff : -pctDiff;
        const stake = Number(order.stake || 0);
        const mult = Number(order.multiplier || 100);
        const livePnl = Number(Math.max(-stake, directional * stake * mult).toFixed(2));
        return {
          currentPrice: symTick.quote,
          pnl: livePnl,
          isLive: symTick.source === 'deriv_ws' || symTick.source === 'live_pulse',
        };
      }
      return {
        currentPrice: symTick.quote,
        pnl: storedPnl,
        isLive: symTick.source === 'deriv_ws' || symTick.source === 'live_pulse',
      };
    }
  }

  return {
    currentPrice: storedCur,
    pnl: storedPnl,
    isLive: false,
  };
}

export type TradingScope = 'options' | 'cfd';
export type CfdBucket = 'mt5_standard' | 'mt5_gold';

export function isCfdConnectedAccount(
  acc?: { platform?: string | null; account_type?: string | null } | null
): boolean {
  if (!acc) return false;
  const p = String(acc.platform || '').toLowerCase();
  const t = String(acc.account_type || '').toLowerCase();
  return (
    p.includes('mt5') ||
    p.includes('cfd') ||
    p === 'ctrader' ||
    t.includes('cfd') ||
    t.includes('standard') ||
    t.includes('gold') ||
    t.includes('swap') ||
    t.includes('zero') ||
    t.includes('fin') ||
    t.includes('ctrader')
  );
}

export function getCfdAccountBucket(
  acc?: { platform?: string | null; account_type?: string | null } | null
): CfdBucket {
  if (!acc) return 'mt5_standard';
  const p = String(acc.platform || '').toLowerCase();
  const t = String(acc.account_type || '').toLowerCase();
  if (
    p.includes('gold') ||
    p.includes('swap') ||
    p === 'ctrader' ||
    t.includes('gold') ||
    t.includes('swap') ||
    t.includes('ctrader')
  ) {
    return 'mt5_gold';
  }
  return 'mt5_standard';
}

export function getEffectiveCfdBalance(
  acc?: {
    balance?: number | null;
    metat5_account_ref?: string | null;
    allocated_balance?: number | null;
    equity?: number | null;
    balance_locked_by_admin?: boolean;
  } | null
): number {
  if (!acc) return 0;
  const raw = Number(acc.balance ?? 0);
  const hasBinding = Boolean(acc.metat5_account_ref && /^MT5A_[A-F0-9]{12,32}$/i.test(String(acc.metat5_account_ref).trim()));
  const allocated =
    acc.allocated_balance !== null && acc.allocated_balance !== undefined && Number.isFinite(Number(acc.allocated_balance))
      ? Number(acc.allocated_balance)
      : null;
  if (hasBinding && allocated !== null) {
    return allocated;
  }
  return raw;
}

export interface CanonicalBalances {
  mainUsdBal: number;
  optionsBal: number;
  mt5StdBal: number;
  mt5GoldBal: number;
  cfdsTotalBal: number;
  exchangeUsdt: number;
  totalPortfolioUsd: number;
  activeTradingBalance: number;
}

export function isTradingModeDbLocked(
  user: UserProfile | null,
  accounts: ConnectedAccount[],
  accountMode: 'real' | 'demo',
  activeConnectedAccount?: ConnectedAccount | null
): boolean {
  const modeWalletLocked =
    accountMode === 'real'
      ? Boolean(user?.real_wallets?.db_locked)
      : Boolean(user?.demo_wallets?.db_locked);
  if (modeWalletLocked) return true;
  if (
    activeConnectedAccount &&
    (accountMode === 'demo' ? Boolean(activeConnectedAccount.is_virtual) : !activeConnectedAccount.is_virtual) &&
    activeConnectedAccount.balance_locked_by_admin
  ) {
    return true;
  }
  const modeAccounts = accounts.filter(
    (a) => a.status === 'active' && (accountMode === 'demo' ? Boolean(a.is_virtual) : !a.is_virtual)
  );
  return modeAccounts.length > 0 && modeAccounts.every((a) => Boolean(a.balance_locked_by_admin));
}

export function getCanonicalBalances(
  user: UserProfile | null,
  accounts: ConnectedAccount[],
  accountMode: 'real' | 'demo',
  activeConnectedAccount: ConnectedAccount | null,
  tradingScope: TradingScope = 'options',
  activeCfdBucket: CfdBucket = 'mt5_standard',
  exchangePairs?: ExchangePair[]
): CanonicalBalances {
  const isModeAccount = (a: ConnectedAccount) =>
    a.status === 'active' && (accountMode === 'demo' ? Boolean(a.is_virtual) : !a.is_virtual);

  const modeAccounts = accounts.filter(isModeAccount);
  const optAccs = modeAccounts.filter((a) => !isCfdConnectedAccount(a));
  const cfdModeAccounts = modeAccounts.filter((a) => isCfdConnectedAccount(a));
  const stdAccs = cfdModeAccounts.filter((a) => getCfdAccountBucket(a) === 'mt5_standard');
  const goldAccs = cfdModeAccounts.filter((a) => getCfdAccountBucket(a) === 'mt5_gold');
  const modeLocked = isTradingModeDbLocked(user, accounts, accountMode, activeConnectedAccount);

  // Main USD Wallet: strictly separate from Options/CFDs/Exchange; Admin edits ONLY this wallet
  const mainUsdBal =
    accountMode === 'real'
      ? Number(user?.real_wallets?.main_usd ?? 0)
      : Number(user?.virtual_workspace_balance ?? user?.demo_wallets?.main_usd ?? 10000);

  // Options & Bot Trading Account: completely independent from Main USD Wallet (moves only via Transfer or trade settlement)
  const walletOpts =
    accountMode === 'real'
      ? Number(user?.real_wallets?.options ?? 0)
      : Number(user?.demo_wallets?.options ?? 0);
  const optSum = Number(optAccs.reduce((sum, a) => sum + Number(a.balance ?? 0), 0).toFixed(2));
  const optLocked = optAccs.some((a) => a.balance_locked_by_admin);
  const optionsBal =
    modeLocked || optLocked || optAccs.length === 0
      ? walletOpts
      : optSum === 0 && walletOpts > 0
        ? walletOpts
        : optSum;

  const hasAuthoritativeBinding = (a: ConnectedAccount) =>
    Boolean(
      a.metat5_account_ref &&
        /^MT5A_[A-F0-9]{12,32}$/i.test(String(a.metat5_account_ref).trim()) &&
        a.allocated_balance !== null &&
        a.allocated_balance !== undefined &&
        Number.isFinite(Number(a.allocated_balance))
    );

  const walletStd =
    accountMode === 'real'
      ? Number(user?.real_wallets?.mt5_standard ?? 0)
      : Number(user?.demo_wallets?.mt5_standard ?? 0);
  const stdSum = Number(stdAccs.reduce((sum, a) => sum + getEffectiveCfdBalance(a), 0).toFixed(2));
  const stdLocked = stdAccs.some((a) => a.balance_locked_by_admin);
  const stdHasAuth = stdAccs.some(hasAuthoritativeBinding);
  const mt5StdBal =
    stdAccs.length > 0
      ? stdSum === 0 && !stdLocked && !stdHasAuth && walletStd > 0
        ? walletStd
        : stdSum
      : walletStd;

  const walletGold =
    accountMode === 'real'
      ? Number(user?.real_wallets?.mt5_gold ?? 0)
      : Number(user?.demo_wallets?.mt5_gold ?? 0);
  const goldSum = Number(goldAccs.reduce((sum, a) => sum + getEffectiveCfdBalance(a), 0).toFixed(2));
  const goldLocked = goldAccs.some((a) => a.balance_locked_by_admin);
  const goldHasAuth = goldAccs.some(hasAuthoritativeBinding);
  const mt5GoldBal =
    goldAccs.length > 0
      ? goldSum === 0 && !goldLocked && !goldHasAuth && walletGold > 0
        ? walletGold
        : goldSum
      : walletGold;

  const cfdsTotalBal = Number((mt5StdBal + mt5GoldBal).toFixed(2));

  const rawSpot =
    accountMode === 'real'
      ? user?.real_exchange_balances
      : user?.exchange_balances;
  const fallbackUsdt =
    accountMode === 'real'
      ? Number(user?.real_wallets?.exchange_usdt ?? 0)
      : Number(user?.demo_wallets?.exchange_usdt ?? 0);
  const spotBalances: Record<string, number> = {
    USDT: Number(rawSpot?.USDT ?? fallbackUsdt),
    USDC: Number(rawSpot?.USDC ?? 0),
    BTC: Number(rawSpot?.BTC ?? 0),
    ETH: Number(rawSpot?.ETH ?? 0),
    ...(rawSpot || {}),
  };

  const findPairPrice = (pairName: string): number =>
    Number(exchangePairs?.find((p) => p.pair === pairName)?.price || 0);
  const btcUsdt = findPairPrice('BTC/USDT') || 91450;
  const ethUsdt = findPairPrice('ETH/USDT') || 3180;

  let exchangeUsdtRaw = 0;
  for (const [coin, rawAmt] of Object.entries(spotBalances)) {
    const qty = Number(rawAmt || 0);
    if (qty <= 0) continue;
    if (coin === 'USDT' || coin === 'USDC') {
      exchangeUsdtRaw += qty;
    } else {
      const directUsdt = findPairPrice(`${coin}/USDT`);
      if (directUsdt > 0) {
        exchangeUsdtRaw += qty * directUsdt;
      } else {
        const viaBtc = findPairPrice(`${coin}/BTC`);
        const viaEth = findPairPrice(`${coin}/ETH`);
        if (viaBtc > 0) exchangeUsdtRaw += qty * viaBtc * btcUsdt;
        else if (viaEth > 0) exchangeUsdtRaw += qty * viaEth * ethUsdt;
        else if (coin === 'BTC') exchangeUsdtRaw += qty * btcUsdt;
        else if (coin === 'ETH') exchangeUsdtRaw += qty * ethUsdt;
      }
    }
  }
  const exchangeUsdt = Number(exchangeUsdtRaw.toFixed(2));

  const totalPortfolioUsd = Number((mainUsdBal + optionsBal + cfdsTotalBal + exchangeUsdt).toFixed(2));

  let activeTradingBalance: number;
  if (tradingScope === 'cfd') {
    const activeIsModeCfd =
      activeConnectedAccount &&
      activeConnectedAccount.status === 'active' &&
      (accountMode === 'demo' ? Boolean(activeConnectedAccount.is_virtual) : !activeConnectedAccount.is_virtual) &&
      isCfdConnectedAccount(activeConnectedAccount);

    if (activeIsModeCfd && activeConnectedAccount) {
      const bucket = getCfdAccountBucket(activeConnectedAccount);
      const bucketWallet = bucket === 'mt5_gold' ? walletGold : walletStd;
      const bucketAccSum = bucket === 'mt5_gold' ? goldSum : stdSum;
      const accBal = getEffectiveCfdBalance(activeConnectedAccount);
      activeTradingBalance =
        bucketAccSum === 0 &&
        !activeConnectedAccount.balance_locked_by_admin &&
        !hasAuthoritativeBinding(activeConnectedAccount) &&
        bucketWallet > 0
          ? bucketWallet
          : accBal;
    } else {
      activeTradingBalance = activeCfdBucket === 'mt5_gold' ? mt5GoldBal : mt5StdBal;
    }
  } else {
    activeTradingBalance =
      activeConnectedAccount &&
      (accountMode === 'demo' ? Boolean(activeConnectedAccount.is_virtual) : !activeConnectedAccount.is_virtual) &&
      !isCfdConnectedAccount(activeConnectedAccount) &&
      !activeConnectedAccount.balance_locked_by_admin
        ? Number(activeConnectedAccount.balance ?? optionsBal)
        : optionsBal;
  }

  return {
    mainUsdBal,
    optionsBal,
    mt5StdBal,
    mt5GoldBal,
    cfdsTotalBal,
    exchangeUsdt,
    totalPortfolioUsd,
    activeTradingBalance,
  };
}
