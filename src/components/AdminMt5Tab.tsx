import React, { useCallback, useEffect, useState } from 'react';
import {
  RefreshCw,
  Plus,
  Edit3,
  Trash2,
  KeyRound,
  DollarSign,
  X,
  Send,
  ShieldAlert,
  CheckCircle2,
  Ban,
} from 'lucide-react';

interface AdminMt5TabProps {
  adminFetch: <T = any>(path: string, options?: RequestInit) => Promise<T>;
  flash: (msg: string, type?: 'ok' | 'err') => void;
}

type Mt5AdminSection = 'accounts' | 'brokers' | 'instruments' | 'orders' | 'audit';

export const AdminMt5Tab: React.FC<AdminMt5TabProps> = ({ adminFetch, flash }) => {
  const [section, setSection] = useState<Mt5AdminSection>('accounts');
  const [loading, setLoading] = useState(false);

  // Accounts state
  const [accounts, setAccounts] = useState<any[]>([]);
  const [acctSearch, setAcctSearch] = useState('');
  const [acctMode, setAcctMode] = useState<'all' | 'demo' | 'real'>('all');
  const [createAcctOpen, setCreateAcctOpen] = useState(false);
  const [newAcct, setNewAcct] = useState({
    userId: '',
    isVirtual: true,
    mt5Server: 'Deriv-Demo',
    mt5BrokerName: 'Deriv (SVG) LLC',
    mt5Group: 'demo\\SVG-Demo',
    leverage: '1000',
    initialBalance: '10000',
    password: '',
  });
  const [editAcct, setEditAcct] = useState<any | null>(null);
  const [adjustAcct, setAdjustAcct] = useState<{ account: any; amount: string; reason: string } | null>(null);
  const [resetPwAcct, setResetPwAcct] = useState<{ account: any; password: string } | null>(null);

  // Brokers & Servers state
  const [brokers, setBrokers] = useState<any[]>([]);
  const [servers, setServers] = useState<any[]>([]);
  const [newBroker, setNewBroker] = useState({ code: '', name: '', legal_entity: '', region: 'SVG' });
  const [newServer, setNewServer] = useState({
    broker_id: '',
    server_name: '',
    display_name: '',
    environment: 'real',
    region: 'SVG',
    access_server: 'Access Server',
  });

  // Instruments state
  const [instruments, setInstruments] = useState<any[]>([]);
  const [instSearch, setInstSearch] = useState('');
  const [createInstOpen, setCreateInstOpen] = useState(false);
  const [newInst, setNewInst] = useState({
    symbol: '',
    display_name: '',
    category: 'Synthetic',
    digits: '2',
    contract_size: '1',
    tick_size: '0.01',
    tick_value: '0.01',
    default_spread: '0.1',
    min_volume: '0.01',
    max_volume: '100',
    max_leverage: '1000',
  });
  const [editInst, setEditInst] = useState<any | null>(null);

  // Positions / Orders / Deals state
  const [opsSubTab, setOpsSubTab] = useState<'positions' | 'orders' | 'deals'>('positions');
  const [positions, setPositions] = useState<any[]>([]);
  const [orders, setOrders] = useState<any[]>([]);
  const [deals, setDeals] = useState<any[]>([]);
  const [editPos, setEditPos] = useState<{ pos: any; sl: string; tp: string } | null>(null);

  // Audit & Notices state
  const [auditLogs, setAuditLogs] = useState<any[]>([]);
  const [auditSearch, setAuditSearch] = useState('');
  const [auditOutcome, setAuditOutcome] = useState<'all' | 'success' | 'rejected' | 'error'>('all');
  const [noticeForm, setNoticeForm] = useState({
    sender: 'Deriv (SVG) LLC',
    category: 'broker',
    priority: 'normal',
    subject: '',
    body: '',
    accountRef: '',
  });

  const loadSection = useCallback(async () => {
    setLoading(true);
    try {
      if (section === 'accounts') {
        const qs = new URLSearchParams();
        if (acctSearch.trim()) qs.set('q', acctSearch.trim());
        if (acctMode !== 'all') qs.set('mode', acctMode);
        const res = await adminFetch<{ accounts: any[] }>(`/api/admin/mt5/accounts?${qs.toString()}`);
        setAccounts(res.accounts || []);
      } else if (section === 'brokers') {
        const [bRes, sRes] = await Promise.all([
          adminFetch<{ brokers: any[] }>('/api/admin/mt5/brokers'),
          adminFetch<{ servers: any[] }>('/api/admin/mt5/servers'),
        ]);
        setBrokers(bRes.brokers || []);
        setServers(sRes.servers || []);
      } else if (section === 'instruments') {
        const qs = instSearch.trim() ? `?q=${encodeURIComponent(instSearch.trim())}` : '';
        const res = await adminFetch<{ instruments: any[] }>(`/api/admin/mt5/instruments${qs}`);
        setInstruments(res.instruments || []);
      } else if (section === 'orders') {
        const [pRes, oRes, dRes] = await Promise.all([
          adminFetch<{ positions: any[] }>('/api/admin/mt5/positions'),
          adminFetch<{ orders: any[] }>('/api/admin/mt5/orders'),
          adminFetch<{ deals: any[] }>('/api/admin/mt5/deals'),
        ]);
        setPositions(pRes.positions || []);
        setOrders(oRes.orders || []);
        setDeals(dRes.deals || []);
      } else if (section === 'audit') {
        const qs = new URLSearchParams();
        if (auditSearch.trim()) qs.set('q', auditSearch.trim());
        if (auditOutcome !== 'all') qs.set('outcome', auditOutcome);
        const res = await adminFetch<{ logs: any[] }>(`/api/admin/mt5/audit?${qs.toString()}`);
        setAuditLogs(res.logs || []);
      }
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to load MT5 admin data', 'err');
    } finally {
      setLoading(false);
    }
  }, [section, acctSearch, acctMode, instSearch, auditSearch, auditOutcome, adminFetch, flash]);

  useEffect(() => {
    void loadSection();
  }, [loadSection]);

  const fmtNum = (val: unknown, digits = 2) => {
    const n = Number(val ?? 0);
    return Number.isFinite(n) ? n.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits }) : '0.00';
  };

  const handleCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await adminFetch('/api/admin/mt5/accounts', {
        method: 'POST',
        body: JSON.stringify({
          userId: Number(newAcct.userId),
          isVirtual: newAcct.isVirtual,
          mt5Server: newAcct.mt5Server,
          mt5BrokerName: newAcct.mt5BrokerName,
          mt5Group: newAcct.mt5Group,
          leverage: Number(newAcct.leverage),
          initialBalance: Number(newAcct.initialBalance),
          password: newAcct.password || undefined,
        }),
      });
      flash('MT5 account created');
      setCreateAcctOpen(false);
      setNewAcct({ ...newAcct, userId: '', password: '' });
      await loadSection();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to create account', 'err');
    }
  };

  const handleSaveEditAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editAcct) return;
    try {
      await adminFetch(`/api/admin/mt5/accounts/${encodeURIComponent(editAcct.metat5_account_ref)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          mt5Server: editAcct.mt5_server,
          mt5BrokerName: editAcct.mt5_broker_name,
          mt5Group: editAcct.mt5_group,
          mt5Login: editAcct.mt5_login,
          leverage: Number(editAcct.leverage),
          status: editAcct.status,
          swapFree: Boolean(editAcct.swap_free),
        }),
      });
      flash(`Updated ${editAcct.metat5_account_ref}`);
      setEditAcct(null);
      await loadSection();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Update failed', 'err');
    }
  };

  const handleAdjustBalance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustAcct) return;
    try {
      await adminFetch(`/api/admin/mt5/accounts/${encodeURIComponent(adjustAcct.account.metat5_account_ref)}/adjust-balance`, {
        method: 'POST',
        body: JSON.stringify({ amount: Number(adjustAcct.amount), reason: adjustAcct.reason }),
      });
      flash('Balance adjusted and recorded in ledger');
      setAdjustAcct(null);
      await loadSection();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Balance adjustment failed', 'err');
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetPwAcct) return;
    try {
      await adminFetch(`/api/admin/mt5/accounts/${encodeURIComponent(resetPwAcct.account.metat5_account_ref)}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ password: resetPwAcct.password }),
      });
      flash('MT5 password updated (Argon2id) and active sessions revoked');
      setResetPwAcct(null);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Password reset failed', 'err');
    }
  };

  const handleCloseAccount = async (accountRef: string) => {
    try {
      await adminFetch(`/api/admin/mt5/accounts/${encodeURIComponent(accountRef)}`, { method: 'DELETE' });
      flash(`Closed ${accountRef}`);
      await loadSection();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to close account', 'err');
    }
  };

  const handleCreateBroker = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await adminFetch('/api/admin/mt5/brokers', { method: 'POST', body: JSON.stringify(newBroker) });
      flash('Broker added');
      setNewBroker({ code: '', name: '', legal_entity: '', region: 'SVG' });
      await loadSection();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to add broker', 'err');
    }
  };

  const handleToggleBroker = async (b: any) => {
    try {
      await adminFetch(`/api/admin/mt5/brokers/${b.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: !b.is_active }),
      });
      await loadSection();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Update failed', 'err');
    }
  };

  const handleCreateServer = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await adminFetch('/api/admin/mt5/servers', {
        method: 'POST',
        body: JSON.stringify({ ...newServer, broker_id: newServer.broker_id ? Number(newServer.broker_id) : null }),
      });
      flash('Server added');
      setNewServer({ ...newServer, server_name: '', display_name: '' });
      await loadSection();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to add server', 'err');
    }
  };

  const handleToggleServerFlag = async (s: any, field: 'maintenance_mode' | 'is_active') => {
    try {
      await adminFetch(`/api/admin/mt5/servers/${s.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ [field]: !s[field] }),
      });
      flash(`Updated ${s.server_name}`);
      await loadSection();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Update failed', 'err');
    }
  };

  const handleCreateInstrument = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await adminFetch('/api/admin/mt5/instruments', {
        method: 'POST',
        body: JSON.stringify({
          symbol: newInst.symbol,
          display_name: newInst.display_name,
          category: newInst.category,
          digits: Number(newInst.digits),
          contract_size: Number(newInst.contract_size),
          tick_size: Number(newInst.tick_size),
          tick_value: Number(newInst.tick_value),
          default_spread: Number(newInst.default_spread),
          min_volume: Number(newInst.min_volume),
          max_volume: Number(newInst.max_volume),
          max_leverage: Number(newInst.max_leverage),
        }),
      });
      flash('Instrument created');
      setCreateInstOpen(false);
      await loadSection();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to create instrument', 'err');
    }
  };

  const handleSaveEditInstrument = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editInst) return;
    try {
      await adminFetch(`/api/admin/mt5/instruments/${encodeURIComponent(editInst.symbol)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          display_name: editInst.display_name,
          digits: Number(editInst.digits),
          contract_size: Number(editInst.contract_size),
          tick_size: Number(editInst.tick_size),
          tick_value: Number(editInst.tick_value),
          default_spread: Number(editInst.default_spread),
          max_leverage: Number(editInst.max_leverage),
          is_tradable: Boolean(editInst.is_tradable),
        }),
      });
      flash(`Updated ${editInst.symbol}`);
      setEditInst(null);
      await loadSection();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to update instrument', 'err');
    }
  };

  const handleDeleteInstrument = async (symbol: string) => {
    try {
      const res = await adminFetch<{ softDisabled?: boolean; message?: string }>(
        `/api/admin/mt5/instruments/${encodeURIComponent(symbol)}`,
        { method: 'DELETE' }
      );
      flash(res.softDisabled ? res.message || `${symbol} disabled` : `Deleted ${symbol}`);
      await loadSection();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Delete failed', 'err');
    }
  };

  const handleForceClosePosition = async (positionUid: string) => {
    try {
      await adminFetch(`/api/admin/mt5/positions/${encodeURIComponent(positionUid)}/close`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      flash(`Force-closed position ${positionUid}`);
      await loadSection();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Force-close failed', 'err');
    }
  };

  const handleSaveEditPosition = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editPos) return;
    try {
      await adminFetch(`/api/admin/mt5/positions/${encodeURIComponent(editPos.pos.position_uid)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          sl: editPos.sl.trim() ? Number(editPos.sl) : null,
          tp: editPos.tp.trim() ? Number(editPos.tp) : null,
        }),
      });
      flash(`Updated SL/TP for ${editPos.pos.position_uid}`);
      setEditPos(null);
      await loadSection();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'SL/TP update failed', 'err');
    }
  };

  const handleCancelOrder = async (orderUid: string) => {
    try {
      await adminFetch(`/api/admin/mt5/orders/${encodeURIComponent(orderUid)}/cancel`, { method: 'POST' });
      flash(`Cancelled order ${orderUid}`);
      await loadSection();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Cancel failed', 'err');
    }
  };

  const handlePublishNotice = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await adminFetch('/api/admin/mt5/messages', {
        method: 'POST',
        body: JSON.stringify({
          ...noticeForm,
          accountRef: noticeForm.accountRef.trim() || undefined,
        }),
      });
      flash('Broker notice published to MT5 mailbox');
      setNoticeForm({ ...noticeForm, subject: '', body: '', accountRef: '' });
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to publish notice', 'err');
    }
  };

  const inputCls =
    'px-3 py-2 rounded-lg bg-[#F8FAFC] dark:bg-[#0F131A] border border-slate-200 dark:border-[#262C3A] text-xs text-slate-900 dark:text-white outline-none focus:border-[#FF444F]';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">MT5 Terminal Console</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Manage consolidated MT5 accounts, brokers, servers, contract specs, live positions, audit logs, and notices.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadSection()}
          className="px-3 py-2 rounded-lg border border-slate-200 dark:border-[#262C3A] text-xs font-semibold flex items-center gap-1.5 hover:bg-slate-100 dark:hover:bg-white/[0.06] cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 dark:border-[#262C3A] pb-3">
        {([
          ['accounts', 'Accounts'],
          ['brokers', 'Brokers & Servers'],
          ['instruments', 'Instruments & Specs'],
          ['orders', 'Positions & Orders'],
          ['audit', 'Audit & Notices'],
        ] as Array<[Mt5AdminSection, string]>).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSection(id)}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
              section === id
                ? 'bg-[#FF444F] text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-white/[0.06] dark:text-slate-300 dark:hover:bg-white/[0.12]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* 1. ACCOUNTS */}
      {section === 'accounts' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={acctSearch}
              onChange={(e) => setAcctSearch(e.target.value)}
              placeholder="Search email, login, MT5A_ ref..."
              className={`${inputCls} min-w-[220px] flex-1`}
            />
            <select
              value={acctMode}
              onChange={(e) => setAcctMode(e.target.value as any)}
              className={inputCls}
            >
              <option value="all">All Modes</option>
              <option value="real">Real</option>
              <option value="demo">Demo</option>
            </select>
            <button
              type="button"
              onClick={() => setCreateAcctOpen((v) => !v)}
              className="px-3.5 py-2 rounded-lg bg-[#FF444F] hover:bg-[#E63946] text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              New Account
            </button>
          </div>

          {createAcctOpen && (
            <form
              onSubmit={handleCreateAccount}
              className="p-4 rounded-xl bg-white dark:bg-[#161A23] border border-slate-200 dark:border-[#262C3A] grid grid-cols-1 sm:grid-cols-4 gap-3"
            >
              <input required type="number" placeholder="User ID" value={newAcct.userId} onChange={(e) => setNewAcct({ ...newAcct, userId: e.target.value })} className={inputCls} />
              <select
                value={newAcct.isVirtual ? 'demo' : 'real'}
                onChange={(e) => {
                  const isDemo = e.target.value === 'demo';
                  setNewAcct({
                    ...newAcct,
                    isVirtual: isDemo,
                    mt5Server: isDemo ? 'Deriv-Demo' : 'Deriv-Server-02',
                    mt5Group: isDemo ? 'demo\\SVG-Demo' : 'real\\SVG-Standard',
                    initialBalance: isDemo ? '10000' : '0',
                  });
                }}
                className={inputCls}
              >
                <option value="demo">Demo</option>
                <option value="real">Real</option>
              </select>
              <input placeholder="Server" value={newAcct.mt5Server} onChange={(e) => setNewAcct({ ...newAcct, mt5Server: e.target.value })} className={inputCls} />
              <input type="number" step="0.01" placeholder="Initial Balance" value={newAcct.initialBalance} onChange={(e) => setNewAcct({ ...newAcct, initialBalance: e.target.value })} className={inputCls} />
              <input type="number" placeholder="Leverage" value={newAcct.leverage} onChange={(e) => setNewAcct({ ...newAcct, leverage: e.target.value })} className={inputCls} />
              <input placeholder="Group" value={newAcct.mt5Group} onChange={(e) => setNewAcct({ ...newAcct, mt5Group: e.target.value })} className={inputCls} />
              <input type="password" placeholder="Initial Password (Argon2id)" value={newAcct.password} onChange={(e) => setNewAcct({ ...newAcct, password: e.target.value })} className={inputCls} />
              <button type="submit" className="px-3 py-2 rounded-lg bg-[#00A878] text-white text-xs font-bold cursor-pointer">
                Create Account
              </button>
            </form>
          )}

          <div className="overflow-x-auto rounded-xl bg-white dark:bg-[#161A23] border border-slate-200 dark:border-[#262C3A]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 dark:border-[#262C3A] text-[11px] uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-2.5">Login / Ref</th>
                  <th className="px-3 py-2.5">Owner</th>
                  <th className="px-3 py-2.5">Server / Mode</th>
                  <th className="px-3 py-2.5 text-right">Balance</th>
                  <th className="px-3 py-2.5 text-right">Equity</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#202635]">
                {accounts.map((a) => (
                  <tr key={a.metat5_account_ref}>
                    <td className="px-3 py-2.5 tabular-nums">
                      <p className="font-bold text-slate-900 dark:text-white">{a.mt5_login || a.external_login_id || '—'}</p>
                      <p className="text-[10px] text-slate-500">{a.metat5_account_ref}</p>
                    </td>
                    <td className="px-3 py-2.5">
                      <p className="font-medium truncate max-w-[180px]">{a.user_email || `User #${a.user_id}`}</p>
                      <p className="text-[10px] text-slate-500">UID {a.user_id}</p>
                    </td>
                    <td className="px-3 py-2.5">
                      <p className="font-medium">{a.mt5_server || '—'}</p>
                      <p className={`text-[10px] font-bold uppercase ${a.is_virtual ? 'text-emerald-500' : 'text-amber-500'}`}>
                        {a.is_virtual ? 'Demo' : 'Real'} · 1:{a.leverage}
                      </p>
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums font-semibold">{fmtNum(a.allocated_balance)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{fmtNum(a.equity)}</td>
                    <td className="px-3 py-2.5 uppercase text-[10px] font-bold">{a.status}</td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap space-x-1">
                      <button type="button" title="Edit account" onClick={() => setEditAcct({ ...a })} className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-white/10 cursor-pointer"><Edit3 className="w-3.5 h-3.5" /></button>
                      <button type="button" title="Adjust balance" onClick={() => setAdjustAcct({ account: a, amount: '', reason: 'Admin balance adjustment' })} className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-white/10 text-emerald-500 cursor-pointer"><DollarSign className="w-3.5 h-3.5" /></button>
                      <button type="button" title="Reset password" onClick={() => setResetPwAcct({ account: a, password: '' })} className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-white/10 text-sky-500 cursor-pointer"><KeyRound className="w-3.5 h-3.5" /></button>
                      <button type="button" title="Close account" onClick={() => void handleCloseAccount(a.metat5_account_ref)} className="p-1.5 rounded hover:bg-rose-500/10 text-rose-500 cursor-pointer"><Ban className="w-3.5 h-3.5" /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 2. BROKERS & SERVERS */}
      {section === 'brokers' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="p-4 rounded-xl bg-white dark:bg-[#161A23] border border-slate-200 dark:border-[#262C3A] space-y-4">
            <h3 className="text-sm font-bold">Brokers</h3>
            <form onSubmit={handleCreateBroker} className="grid grid-cols-2 gap-2">
              <input required placeholder="code (e.g. deriv_bvi)" value={newBroker.code} onChange={(e) => setNewBroker({ ...newBroker, code: e.target.value })} className={inputCls} />
              <input required placeholder="Display Name" value={newBroker.name} onChange={(e) => setNewBroker({ ...newBroker, name: e.target.value })} className={inputCls} />
              <input placeholder="Legal Entity" value={newBroker.legal_entity} onChange={(e) => setNewBroker({ ...newBroker, legal_entity: e.target.value })} className={inputCls} />
              <button type="submit" className="px-3 py-2 rounded-lg bg-[#FF444F] text-white text-xs font-bold cursor-pointer">Add Broker</button>
            </form>
            <div className="divide-y divide-slate-100 dark:divide-[#202635] text-xs">
              {brokers.map((b) => (
                <div key={b.id} className="py-2.5 flex items-center justify-between gap-2">
                  <div>
                    <p className="font-bold">{b.name}</p>
                    <p className="text-[11px] text-slate-500">{b.code} · {b.legal_entity} · {b.region}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleToggleBroker(b)}
                      className={`text-[11px] font-bold cursor-pointer ${b.is_active ? 'text-emerald-500' : 'text-slate-400'}`}
                    >
                      {b.is_active ? 'Active' : 'Disabled'}
                    </button>
                    <button
                      type="button"
                      onClick={() => adminFetch(`/api/admin/mt5/brokers/${b.id}`, { method: 'DELETE' }).then(loadSection).catch((err) => flash(err.message, 'err'))}
                      className="p-1 text-rose-500 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="p-4 rounded-xl bg-white dark:bg-[#161A23] border border-slate-200 dark:border-[#262C3A] space-y-4">
            <h3 className="text-sm font-bold">Servers</h3>
            <form onSubmit={handleCreateServer} className="grid grid-cols-2 gap-2">
              <select value={newServer.broker_id} onChange={(e) => setNewServer({ ...newServer, broker_id: e.target.value })} className={inputCls}>
                <option value="">Broker (Optional)</option>
                {brokers.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
              <input required placeholder="server_name" value={newServer.server_name} onChange={(e) => setNewServer({ ...newServer, server_name: e.target.value })} className={inputCls} />
              <select value={newServer.environment} onChange={(e) => setNewServer({ ...newServer, environment: e.target.value })} className={inputCls}>
                <option value="real">Real</option>
                <option value="demo">Demo</option>
              </select>
              <button type="submit" className="px-3 py-2 rounded-lg bg-[#FF444F] text-white text-xs font-bold cursor-pointer">Add Server</button>
            </form>
            <div className="divide-y divide-slate-100 dark:divide-[#202635] text-xs">
              {servers.map((s) => (
                <div key={s.id} className="py-2.5 flex items-center justify-between gap-2">
                  <div>
                    <p className="font-bold">{s.server_name}</p>
                    <p className="text-[11px] text-slate-500">{s.broker_name || '—'} · {s.environment.toUpperCase()} · {s.region}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleToggleServerFlag(s, 'maintenance_mode')}
                      className={`text-[10px] font-bold cursor-pointer ${s.maintenance_mode ? 'text-amber-500' : 'text-slate-400'}`}
                    >
                      {s.maintenance_mode ? 'Maint.' : 'Normal'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleServerFlag(s, 'is_active')}
                      className={`text-[10px] font-bold cursor-pointer ${s.is_active ? 'text-emerald-500' : 'text-rose-500'}`}
                    >
                      {s.is_active ? 'On' : 'Off'}
                    </button>
                    <button
                      type="button"
                      onClick={() => adminFetch(`/api/admin/mt5/servers/${s.id}`, { method: 'DELETE' }).then(loadSection).catch((err) => flash(err.message, 'err'))}
                      className="p-1 text-rose-500 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 3. INSTRUMENTS */}
      {section === 'instruments' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <input type="text" placeholder="Search symbol or category..." value={instSearch} onChange={(e) => setInstSearch(e.target.value)} className={`${inputCls} min-w-[220px] flex-1`} />
            <button type="button" onClick={() => setCreateInstOpen((v) => !v)} className="px-3.5 py-2 rounded-lg bg-[#FF444F] text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer">
              <Plus className="w-3.5 h-3.5" /> New Instrument
            </button>
          </div>
          {createInstOpen && (
            <form onSubmit={handleCreateInstrument} className="p-4 rounded-xl bg-white dark:bg-[#161A23] border border-slate-200 dark:border-[#262C3A] grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <input required placeholder="Symbol (e.g. R_100)" value={newInst.symbol} onChange={(e) => setNewInst({ ...newInst, symbol: e.target.value })} className={inputCls} />
              <input required placeholder="Display Name" value={newInst.display_name} onChange={(e) => setNewInst({ ...newInst, display_name: e.target.value })} className={inputCls} />
              <input placeholder="Category" value={newInst.category} onChange={(e) => setNewInst({ ...newInst, category: e.target.value })} className={inputCls} />
              <input type="number" placeholder="Digits" value={newInst.digits} onChange={(e) => setNewInst({ ...newInst, digits: e.target.value })} className={inputCls} />
              <input type="number" step="any" placeholder="Contract Size" value={newInst.contract_size} onChange={(e) => setNewInst({ ...newInst, contract_size: e.target.value })} className={inputCls} />
              <input type="number" step="any" placeholder="Tick Size" value={newInst.tick_size} onChange={(e) => setNewInst({ ...newInst, tick_size: e.target.value })} className={inputCls} />
              <input type="number" step="any" placeholder="Tick Value" value={newInst.tick_value} onChange={(e) => setNewInst({ ...newInst, tick_value: e.target.value })} className={inputCls} />
              <button type="submit" className="px-3 py-2 rounded-lg bg-[#00A878] text-white text-xs font-bold cursor-pointer">Save Spec</button>
            </form>
          )}
          <div className="overflow-x-auto rounded-xl bg-white dark:bg-[#161A23] border border-slate-200 dark:border-[#262C3A]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 dark:border-[#262C3A] text-[11px] uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-2.5">Symbol</th>
                  <th className="px-3 py-2.5">Category</th>
                  <th className="px-3 py-2.5 text-right">Digits</th>
                  <th className="px-3 py-2.5 text-right">Contract</th>
                  <th className="px-3 py-2.5 text-right">Tick Sz / Val</th>
                  <th className="px-3 py-2.5 text-right">Spread</th>
                  <th className="px-3 py-2.5">Tradable</th>
                  <th className="px-3 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#202635]">
                {instruments.map((inst) => (
                  <tr key={inst.symbol}>
                    <td className="px-3 py-2"><p className="font-bold">{inst.symbol}</p><p className="text-[10px] text-slate-500">{inst.display_name}</p></td>
                    <td className="px-3 py-2">{inst.category}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{inst.digits}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{inst.contract_size}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{inst.tick_size} / {inst.tick_value}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{inst.default_spread}</td>
                    <td className="px-3 py-2 font-bold text-[10px] uppercase">{inst.is_tradable ? <span className="text-emerald-500">Yes</span> : <span className="text-rose-500">No</span>}</td>
                    <td className="px-3 py-2 text-right whitespace-nowrap space-x-1">
                      <button type="button" onClick={() => setEditInst({ ...inst })} className="p-1.5 rounded hover:bg-slate-100 dark:hover:bg-white/10 cursor-pointer"><Edit3 className="w-3.5 h-3.5" /></button>
                      <button type="button" onClick={() => void handleDeleteInstrument(inst.symbol)} className="p-1.5 rounded hover:bg-rose-500/10 text-rose-500 cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 4. POSITIONS / ORDERS / DEALS */}
      {section === 'orders' && (
        <div className="space-y-4">
          <div className="flex gap-2">
            {([['positions', `Positions (${positions.length})`], ['orders', `Orders (${orders.length})`], ['deals', `Deals (${deals.length})`]] as Array<['positions' | 'orders' | 'deals', string]>).map(([id, label]) => (
              <button key={id} type="button" onClick={() => setOpsSubTab(id)} className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${opsSubTab === id ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900' : 'bg-slate-100 dark:bg-white/[0.06]'}`}>
                {label}
              </button>
            ))}
          </div>

          <div className="overflow-x-auto rounded-xl bg-white dark:bg-[#161A23] border border-slate-200 dark:border-[#262C3A]">
            {opsSubTab === 'positions' && (
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 dark:border-[#262C3A] text-[11px] uppercase text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Account / User</th>
                    <th className="px-3 py-2">Symbol / Side</th>
                    <th className="px-3 py-2 text-right">Vol</th>
                    <th className="px-3 py-2 text-right">Entry</th>
                    <th className="px-3 py-2 text-right">SL / TP</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#202635]">
                  {positions.map((p) => (
                    <tr key={p.position_uid}>
                      <td className="px-3 py-2"><p className="font-semibold">{p.metat5_account_ref}</p><p className="text-[10px] text-slate-500">{p.user_email}</p></td>
                      <td className="px-3 py-2 font-bold">{p.symbol} <span className={p.side === 'BUY' ? 'text-blue-500' : 'text-rose-500'}>{p.side}</span></td>
                      <td className="px-3 py-2 text-right tabular-nums">{p.volume}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{p.entry_price}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{p.sl || '—'} / {p.tp || '—'}</td>
                      <td className="px-3 py-2 uppercase text-[10px] font-bold">{p.status}</td>
                      <td className="px-3 py-2 text-right whitespace-nowrap space-x-1">
                        {p.status === 'open' && (
                          <>
                            <button type="button" onClick={() => setEditPos({ pos: p, sl: p.sl ? String(p.sl) : '', tp: p.tp ? String(p.tp) : '' })} className="px-2 py-1 rounded bg-slate-100 dark:bg-white/10 text-[11px] font-semibold cursor-pointer">SL/TP</button>
                            <button type="button" onClick={() => void handleForceClosePosition(p.position_uid)} className="px-2 py-1 rounded bg-rose-500/15 text-rose-500 text-[11px] font-semibold cursor-pointer">Force Close</button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {opsSubTab === 'orders' && (
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 dark:border-[#262C3A] text-[11px] uppercase text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Account</th>
                    <th className="px-3 py-2">Symbol / Type</th>
                    <th className="px-3 py-2 text-right">Vol</th>
                    <th className="px-3 py-2 text-right">Price</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#202635]">
                  {orders.map((o) => (
                    <tr key={o.order_uid}>
                      <td className="px-3 py-2"><p className="font-semibold">{o.metat5_account_ref}</p><p className="text-[10px] text-slate-500">{o.user_email}</p></td>
                      <td className="px-3 py-2 font-bold">{o.symbol} · {o.order_type}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{o.volume}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{o.fill_price || o.trigger_price || o.requested_price || 'MKT'}</td>
                      <td className="px-3 py-2 uppercase text-[10px] font-bold">{o.status}</td>
                      <td className="px-3 py-2 text-right">
                        {o.status === 'pending' && (
                          <button type="button" onClick={() => void handleCancelOrder(o.order_uid)} className="px-2 py-1 rounded bg-rose-500/15 text-rose-500 text-[11px] font-semibold cursor-pointer">Cancel</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {opsSubTab === 'deals' && (
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 dark:border-[#262C3A] text-[11px] uppercase text-slate-500">
                  <tr>
                    <th className="px-3 py-2">Account</th>
                    <th className="px-3 py-2">Symbol / Side</th>
                    <th className="px-3 py-2 text-right">Vol</th>
                    <th className="px-3 py-2 text-right">Price</th>
                    <th className="px-3 py-2 text-right">Net PnL</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#202635]">
                  {deals.map((d) => (
                    <tr key={d.deal_uid}>
                      <td className="px-3 py-2"><p className="font-semibold">{d.metat5_account_ref}</p><p className="text-[10px] text-slate-500">{d.user_email}</p></td>
                      <td className="px-3 py-2 font-bold">{d.symbol} {d.side}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{d.volume}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{d.price}</td>
                      <td className={`px-3 py-2 text-right tabular-nums font-bold ${Number(d.net_pnl) >= 0 ? 'text-emerald-500' : 'text-rose-500'}`}>{fmtNum(d.net_pnl)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* 5. AUDIT & NOTICES */}
      {section === 'audit' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-8 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <input type="text" placeholder="Search event, reason, MT5A_ ref..." value={auditSearch} onChange={(e) => setAuditSearch(e.target.value)} className={`${inputCls} flex-1 min-w-[180px]`} />
              <select value={auditOutcome} onChange={(e) => setAuditOutcome(e.target.value as any)} className={inputCls}>
                <option value="all">All Outcomes</option>
                <option value="success">Success</option>
                <option value="rejected">Rejected</option>
                <option value="error">Error</option>
              </select>
            </div>
            <div className="overflow-x-auto rounded-xl bg-white dark:bg-[#161A23] border border-slate-200 dark:border-[#262C3A] max-h-[480px] overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 dark:border-[#262C3A] text-[10px] uppercase text-slate-500 sticky top-0 bg-white dark:bg-[#161A23]">
                  <tr>
                    <th className="px-3 py-2">Time</th>
                    <th className="px-3 py-2">Event</th>
                    <th className="px-3 py-2">Outcome</th>
                    <th className="px-3 py-2">Ref / Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#202635]">
                  {auditLogs.map((l) => (
                    <tr key={l.id}>
                      <td className="px-3 py-2 tabular-nums text-[11px] whitespace-nowrap">{String(l.created_at || '').replace('T', ' ').slice(0, 19)}</td>
                      <td className="px-3 py-2 font-semibold">{l.event_type}</td>
                      <td className="px-3 py-2">
                        <span className={`inline-flex items-center gap-1 text-[10px] font-bold uppercase ${l.outcome === 'success' ? 'text-emerald-500' : 'text-rose-500'}`}>
                          {l.outcome === 'success' ? <CheckCircle2 className="w-3 h-3" /> : <ShieldAlert className="w-3 h-3" />}
                          {l.outcome}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-[11px] text-slate-500">{l.metat5_account_ref || '—'} {l.reason ? `· ${l.reason}` : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <form onSubmit={handlePublishNotice} className="lg:col-span-4 p-4 rounded-xl bg-white dark:bg-[#161A23] border border-slate-200 dark:border-[#262C3A] space-y-3 h-fit">
            <h3 className="text-sm font-bold">Publish Broker Notice</h3>
            <input placeholder="Sender" value={noticeForm.sender} onChange={(e) => setNoticeForm({ ...noticeForm, sender: e.target.value })} className={`${inputCls} w-full`} />
            <div className="grid grid-cols-2 gap-2">
              <select value={noticeForm.category} onChange={(e) => setNoticeForm({ ...noticeForm, category: e.target.value })} className={inputCls}>
                <option value="broker">Broker</option>
                <option value="trading">Trading</option>
                <option value="security">Security</option>
                <option value="system">System</option>
              </select>
              <select value={noticeForm.priority} onChange={(e) => setNoticeForm({ ...noticeForm, priority: e.target.value })} className={inputCls}>
                <option value="normal">Normal</option>
                <option value="high">High</option>
              </select>
            </div>
            <input placeholder="Target MT5A_ Ref (blank = broadcast)" value={noticeForm.accountRef} onChange={(e) => setNoticeForm({ ...noticeForm, accountRef: e.target.value })} className={`${inputCls} w-full`} />
            <input required placeholder="Subject" value={noticeForm.subject} onChange={(e) => setNoticeForm({ ...noticeForm, subject: e.target.value })} className={`${inputCls} w-full`} />
            <textarea required rows={4} placeholder="Message body..." value={noticeForm.body} onChange={(e) => setNoticeForm({ ...noticeForm, body: e.target.value })} className={`${inputCls} w-full resize-none`} />
            <button type="submit" className="w-full py-2.5 rounded-lg bg-[#FF444F] hover:bg-[#E63946] text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer">
              <Send className="w-3.5 h-3.5" /> Publish to Mailbox
            </button>
          </form>
        </div>
      )}

      {/* Modals */}
      {editAcct && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setEditAcct(null)}>
          <form onSubmit={handleSaveEditAccount} onClick={(e) => e.stopPropagation()} className="w-full max-w-md rounded-2xl bg-white dark:bg-[#161A23] border border-slate-200 dark:border-[#262C3A] p-5 space-y-3">
            <div className="flex justify-between items-center"><h3 className="font-bold text-sm">Edit {editAcct.metat5_account_ref}</h3><button type="button" onClick={() => setEditAcct(null)}><X className="w-4 h-4" /></button></div>
            <input value={editAcct.mt5_login || ''} onChange={(e) => setEditAcct({ ...editAcct, mt5_login: e.target.value })} placeholder="MT5 Login" className={`${inputCls} w-full`} />
            <input value={editAcct.mt5_server || ''} onChange={(e) => setEditAcct({ ...editAcct, mt5_server: e.target.value })} placeholder="Server" className={`${inputCls} w-full`} />
            <input value={editAcct.mt5_group || ''} onChange={(e) => setEditAcct({ ...editAcct, mt5_group: e.target.value })} placeholder="Group" className={`${inputCls} w-full`} />
            <div className="grid grid-cols-2 gap-2">
              <input type="number" value={editAcct.leverage} onChange={(e) => setEditAcct({ ...editAcct, leverage: e.target.value })} placeholder="Leverage" className={inputCls} />
              <select value={editAcct.status} onChange={(e) => setEditAcct({ ...editAcct, status: e.target.value })} className={inputCls}>
                <option value="active">Active</option>
                <option value="frozen">Frozen</option>
                <option value="suspended">Suspended</option>
                <option value="closed">Closed</option>
              </select>
            </div>
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={Boolean(editAcct.swap_free)} onChange={(e) => setEditAcct({ ...editAcct, swap_free: e.target.checked })} /> Swap-free</label>
            <button type="submit" className="w-full py-2.5 rounded-lg bg-[#FF444F] text-white text-xs font-bold cursor-pointer">Save Changes</button>
          </form>
        </div>
      )}

      {adjustAcct && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setAdjustAcct(null)}>
          <form onSubmit={handleAdjustBalance} onClick={(e) => e.stopPropagation()} className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#161A23] border border-slate-200 dark:border-[#262C3A] p-5 space-y-3">
            <div className="flex justify-between items-center"><h3 className="font-bold text-sm">Adjust Balance</h3><button type="button" onClick={() => setAdjustAcct(null)}><X className="w-4 h-4" /></button></div>
            <p className="text-xs text-slate-500">{adjustAcct.account.metat5_account_ref} · Current: {fmtNum(adjustAcct.account.allocated_balance)}</p>
            <input required type="number" step="0.01" placeholder="Delta (e.g. +500 or -100)" value={adjustAcct.amount} onChange={(e) => setAdjustAcct({ ...adjustAcct, amount: e.target.value })} className={`${inputCls} w-full`} />
            <input required placeholder="Audit reason" value={adjustAcct.reason} onChange={(e) => setAdjustAcct({ ...adjustAcct, reason: e.target.value })} className={`${inputCls} w-full`} />
            <button type="submit" className="w-full py-2.5 rounded-lg bg-[#00A878] text-white text-xs font-bold cursor-pointer">Apply Ledger Entry</button>
          </form>
        </div>
      )}

      {resetPwAcct && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setResetPwAcct(null)}>
          <form onSubmit={handleResetPassword} onClick={(e) => e.stopPropagation()} className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#161A23] border border-slate-200 dark:border-[#262C3A] p-5 space-y-3">
            <div className="flex justify-between items-center"><h3 className="font-bold text-sm">Reset MT5 Password</h3><button type="button" onClick={() => setResetPwAcct(null)}><X className="w-4 h-4" /></button></div>
            <p className="text-xs text-slate-500">Stored as salted Argon2id hash. Existing sessions are revoked.</p>
            <input required minLength={8} type="password" placeholder="New password (min 8 chars)" value={resetPwAcct.password} onChange={(e) => setResetPwAcct({ ...resetPwAcct, password: e.target.value })} className={`${inputCls} w-full`} />
            <button type="submit" className="w-full py-2.5 rounded-lg bg-sky-600 text-white text-xs font-bold cursor-pointer">Reset Password</button>
          </form>
        </div>
      )}

      {editInst && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setEditInst(null)}>
          <form onSubmit={handleSaveEditInstrument} onClick={(e) => e.stopPropagation()} className="w-full max-w-md rounded-2xl bg-white dark:bg-[#161A23] border border-slate-200 dark:border-[#262C3A] p-5 space-y-3">
            <div className="flex justify-between items-center"><h3 className="font-bold text-sm">Edit {editInst.symbol}</h3><button type="button" onClick={() => setEditInst(null)}><X className="w-4 h-4" /></button></div>
            <input value={editInst.display_name} onChange={(e) => setEditInst({ ...editInst, display_name: e.target.value })} className={`${inputCls} w-full`} />
            <div className="grid grid-cols-2 gap-2">
              <input type="number" value={editInst.digits} onChange={(e) => setEditInst({ ...editInst, digits: e.target.value })} placeholder="Digits" className={inputCls} />
              <input type="number" step="any" value={editInst.contract_size} onChange={(e) => setEditInst({ ...editInst, contract_size: e.target.value })} placeholder="Contract Size" className={inputCls} />
              <input type="number" step="any" value={editInst.tick_size} onChange={(e) => setEditInst({ ...editInst, tick_size: e.target.value })} placeholder="Tick Size" className={inputCls} />
              <input type="number" step="any" value={editInst.tick_value} onChange={(e) => setEditInst({ ...editInst, tick_value: e.target.value })} placeholder="Tick Value" className={inputCls} />
              <input type="number" step="any" value={editInst.default_spread} onChange={(e) => setEditInst({ ...editInst, default_spread: e.target.value })} placeholder="Spread" className={inputCls} />
              <input type="number" value={editInst.max_leverage} onChange={(e) => setEditInst({ ...editInst, max_leverage: e.target.value })} placeholder="Max Leverage" className={inputCls} />
            </div>
            <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={Boolean(editInst.is_tradable)} onChange={(e) => setEditInst({ ...editInst, is_tradable: e.target.checked })} /> Tradable</label>
            <button type="submit" className="w-full py-2.5 rounded-lg bg-[#FF444F] text-white text-xs font-bold cursor-pointer">Save Spec</button>
          </form>
        </div>
      )}

      {editPos && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setEditPos(null)}>
          <form onSubmit={handleSaveEditPosition} onClick={(e) => e.stopPropagation()} className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#161A23] border border-slate-200 dark:border-[#262C3A] p-5 space-y-3">
            <div className="flex justify-between items-center"><h3 className="font-bold text-sm">Modify Position SL/TP</h3><button type="button" onClick={() => setEditPos(null)}><X className="w-4 h-4" /></button></div>
            <div className="grid grid-cols-2 gap-2">
              <input type="number" step="any" placeholder="Stop Loss" value={editPos.sl} onChange={(e) => setEditPos({ ...editPos, sl: e.target.value })} className={inputCls} />
              <input type="number" step="any" placeholder="Take Profit" value={editPos.tp} onChange={(e) => setEditPos({ ...editPos, tp: e.target.value })} className={inputCls} />
            </div>
            <button type="submit" className="w-full py-2.5 rounded-lg bg-[#FF444F] text-white text-xs font-bold cursor-pointer">Update SL/TP</button>
          </form>
        </div>
      )}
    </div>
  );
};
