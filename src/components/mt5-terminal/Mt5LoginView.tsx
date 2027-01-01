import React, { useMemo, useState, useEffect } from 'react';
import { Search, Server, ShieldCheck, ArrowLeft, ChevronRight, Lock, UserCheck } from 'lucide-react';
import type { Mt5Account, Mt5Broker, Mt5StreamInfo, Mt5User } from './mt5-types';
import { getMainAppReturnUrl, mt5ApiFetch, setMt5SessionToken } from './mt5-utils';

interface Mt5LoginViewProps {
  onAuthenticated: (payload: {
    user: Mt5User;
    activeAccount: Mt5Account;
    accounts: Mt5Account[];
    stream: Mt5StreamInfo;
  }) => void;
  onCancel?: () => void;
  initialNotice?: string | null;
}

export const Mt5LoginView: React.FC<Mt5LoginViewProps> = ({
  onAuthenticated,
  onCancel,
  initialNotice = null,
}) => {
  const [brokers, setBrokers] = useState<Mt5Broker[]>([]);
  const [brokerSearch, setBrokerSearch] = useState('');
  const [selectedBrokerCode, setSelectedBrokerCode] = useState<string>('deriv_svg');
  const [serverMode, setServerMode] = useState<'list' | 'custom'>('list');
  const [selectedServer, setSelectedServer] = useState<string>('Deriv-Demo');
  const [customServer, setCustomServer] = useState<string>('');
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(initialNotice);

  useEffect(() => {
    let active = true;
    mt5ApiFetch<{ ok: boolean; brokers: Mt5Broker[] }>('/api/mt5/brokers')
      .then((res) => {
        if (!active || !Array.isArray(res.brokers)) return;
        setBrokers(res.brokers);
        const firstBroker = res.brokers.find((b) => b.brokerCode === 'deriv_svg') || res.brokers[0];
        if (firstBroker) {
          setSelectedBrokerCode(firstBroker.brokerCode);
          const def = firstBroker.servers.find((s) => s.isDefault) || firstBroker.servers[0];
          if (def) setSelectedServer(def.serverCode);
        }
      })
      .catch(() => {
        if (!active) return;
        setBrokers([
          {
            brokerCode: 'deriv_svg',
            brokerName: 'Deriv (SVG) LLC',
            legalEntity: 'Deriv (SVG) LLC',
            description: 'Synthetic indices, Forex & Gold CFD liquidity',
            isActive: true,
            servers: [
              {
                serverCode: 'Deriv-Demo',
                serverName: 'Deriv-Demo',
                brokerCode: 'deriv_svg',
                accountMode: 'demo',
                region: 'SVG',
                accessServer: 'Access Server',
                isMaintenance: false,
                isDefault: true,
              },
              {
                serverCode: 'Deriv-Server-02',
                serverName: 'Deriv-Server-02',
                brokerCode: 'deriv_svg',
                accountMode: 'real',
                region: 'SVG',
                accessServer: 'Access Server',
                isMaintenance: false,
                isDefault: false,
              },
              {
                serverCode: 'DerivSVG-Server-03',
                serverName: 'DerivSVG-Server-03',
                brokerCode: 'deriv_svg',
                accountMode: 'real',
                region: 'SVG',
                accessServer: 'Access Server',
                isMaintenance: false,
                isDefault: false,
              },
            ],
          },
        ]);
      });
    return () => {
      active = false;
    };
  }, []);

  const filteredBrokers = useMemo(() => {
    const q = brokerSearch.trim().toLowerCase();
    if (!q) return brokers;
    return brokers.filter(
      (b) =>
        b.brokerName.toLowerCase().includes(q) ||
        b.legalEntity.toLowerCase().includes(q) ||
        b.servers.some((s) => s.serverCode.toLowerCase().includes(q))
    );
  }, [brokers, brokerSearch]);

  const activeBroker = useMemo(
    () => brokers.find((b) => b.brokerCode === selectedBrokerCode) || brokers[0] || null,
    [brokers, selectedBrokerCode]
  );

  const resolvedServer = serverMode === 'custom' ? customServer.trim() : selectedServer;
  const activeServerMeta = activeBroker?.servers.find((s) => s.serverCode === selectedServer) || null;
  const isDemoServer = resolvedServer.toLowerCase().includes('demo');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!login.trim()) {
      setError('Enter your MT5 login ID or registered TradeDeriv email.');
      return;
    }
    if (!resolvedServer) {
      setError('Select or enter a broker server.');
      return;
    }
    if (!password) {
      setError('Enter your trading password.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await mt5ApiFetch<{
        ok: boolean;
        sessionToken?: string;
        user: Mt5User;
        activeAccount: Mt5Account;
        accounts: Mt5Account[];
        stream: Mt5StreamInfo;
      }>('/api/mt5/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          login: login.trim(),
          server: resolvedServer,
          password,
        }),
      });
      if (res.sessionToken) setMt5SessionToken(res.sessionToken);
      setPassword('');
      onAuthenticated({
        user: res.user,
        activeAccount: res.activeAccount,
        accounts: res.accounts,
        stream: res.stream,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to connect to trading server.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0E11] text-[#E6E9EF] flex flex-col">
      <header className="h-14 px-4 border-b border-[#1E242E] bg-[#131722] flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          {onCancel ? (
            <button
              type="button"
              onClick={onCancel}
              className="p-2 -ml-2 text-[#9AA4B2] hover:text-white cursor-pointer"
              aria-label="Back to terminal"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
          ) : (
            <a
              href={getMainAppReturnUrl()}
              className="p-2 -ml-2 text-[#9AA4B2] hover:text-white"
              aria-label="Back to TradeDeriv"
            >
              <ArrowLeft className="w-5 h-5" />
            </a>
          )}
          <div className="w-8 h-8 rounded bg-[#FF444F] text-white font-display font-black text-xl flex items-center justify-center leading-none shrink-0">
            d
          </div>
          <div className="min-w-0">
            <h1 className="font-display text-sm font-bold text-white leading-tight truncate">
              Login to an existing account
            </h1>
            <p className="text-[11px] text-[#7F8A9C] truncate">MT5 Web Terminal · TradeDeriv</p>
          </div>
        </div>
        <a
          href={getMainAppReturnUrl()}
          className="text-xs font-medium text-[#60A5FA] hover:text-[#93C5FD] whitespace-nowrap shrink-0"
        >
          TradeDeriv Hub
        </a>
      </header>

      <main className="flex-1 w-full max-w-5xl mx-auto p-4 md:p-6 grid grid-cols-1 md:grid-cols-12 gap-5 items-start">
        {/* Broker Search & Directory */}
        <section className="md:col-span-5 bg-[#131722] border border-[#1E242E] rounded-lg overflow-hidden">
          <div className="p-3.5 border-b border-[#1E242E]">
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#7F8A9C] mb-2">
              Find Broker
            </label>
            <div className="relative">
              <Search className="w-4 h-4 text-[#6B778C] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={brokerSearch}
                onChange={(e) => setBrokerSearch(e.target.value)}
                placeholder="Search Deriv (SVG) LLC or server"
                className="w-full pl-9 pr-3 py-2 rounded bg-[#0B0E11] border border-[#242C38] text-xs text-white placeholder-[#596475] outline-none focus:border-[#2962FF]"
              />
            </div>
          </div>

          <div className="divide-y divide-[#1C222D] max-h-72 overflow-y-auto">
            {filteredBrokers.map((broker) => {
              const selected = broker.brokerCode === activeBroker?.brokerCode && serverMode === 'list';
              return (
                <button
                  key={broker.brokerCode}
                  type="button"
                  onClick={() => {
                    setServerMode('list');
                    setSelectedBrokerCode(broker.brokerCode);
                    const def = broker.servers.find((s) => s.isDefault) || broker.servers[0];
                    if (def) setSelectedServer(def.serverCode);
                  }}
                  className={`w-full px-3.5 py-3 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                    selected ? 'bg-[#1B2230]' : 'hover:bg-[#171C27]'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-8 h-8 rounded bg-[#FF444F] text-white font-display font-black text-lg flex items-center justify-center shrink-0">
                      d
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-white truncate">{broker.brokerName}</p>
                      <p className="text-[11px] text-[#7F8A9C] truncate">{broker.legalEntity}</p>
                    </div>
                  </div>
                  <ChevronRight className={`w-4 h-4 shrink-0 ${selected ? 'text-[#2962FF]' : 'text-[#596475]'}`} />
                </button>
              );
            })}

            <button
              type="button"
              onClick={() => setServerMode('custom')}
              className={`w-full px-3.5 py-3 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                serverMode === 'custom' ? 'bg-[#1B2230]' : 'hover:bg-[#171C27]'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-8 h-8 rounded bg-[#1E293B] border border-[#334155] text-[#94A3B8] flex items-center justify-center shrink-0">
                  <Server className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-white truncate">Custom Server</p>
                  <p className="text-[11px] text-[#7F8A9C] truncate">Specify exact MT5 server name</p>
                </div>
              </div>
              <ChevronRight
                className={`w-4 h-4 shrink-0 ${serverMode === 'custom' ? 'text-[#2962FF]' : 'text-[#596475]'}`}
              />
            </button>
          </div>
        </section>

        {/* Login Form */}
        <section className="md:col-span-7 bg-[#131722] border border-[#1E242E] rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#1E242E]">
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-white truncate">
                {serverMode === 'custom'
                  ? 'Custom Broker Server'
                  : activeBroker?.brokerName || 'Deriv (SVG) LLC'}
              </h2>
              <p className="text-[11px] text-[#7F8A9C] mt-0.5 tabular-nums">
                {resolvedServer || 'Select server'} · {isDemoServer ? 'Demo Environment' : 'Real Environment'}
              </p>
            </div>
            <span
              className={`text-[11px] font-bold uppercase tracking-wider shrink-0 ${
                isDemoServer ? 'text-[#10B981]' : 'text-[#F59E0B]'
              }`}
            >
              {isDemoServer ? 'Demo' : 'Real'}
            </span>
          </div>

          {error && (
            <div
              role="alert"
              className="px-3.5 py-2.5 rounded bg-[#EF4444]/12 border border-[#EF4444]/40 text-xs text-[#FCA5A5]"
            >
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4" autoComplete="off">
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#7F8A9C] mb-1.5">
                Server
              </label>
              {serverMode === 'custom' ? (
                <input
                  type="text"
                  value={customServer}
                  onChange={(e) => setCustomServer(e.target.value)}
                  placeholder="e.g. Deriv-Server-02"
                  className="w-full px-3 py-2.5 rounded bg-[#0B0E11] border border-[#242C38] text-sm text-white placeholder-[#596475] outline-none focus:border-[#2962FF]"
                />
              ) : (
                <select
                  value={selectedServer}
                  onChange={(e) => setSelectedServer(e.target.value)}
                  className="w-full px-3 py-2.5 rounded bg-[#0B0E11] border border-[#242C38] text-sm text-white outline-none focus:border-[#2962FF]"
                >
                  {(activeBroker?.servers || []).map((srv) => (
                    <option key={srv.serverCode} value={srv.serverCode} className="bg-[#0B0E11]">
                      {srv.serverCode} ({srv.accountMode.toUpperCase()} · {srv.region})
                      {srv.isMaintenance ? ' — Maintenance' : ''}
                    </option>
                  ))}
                </select>
              )}
              {activeServerMeta?.isMaintenance && serverMode === 'list' && (
                <p className="text-[11px] text-[#F59E0B] mt-1">
                  This server is currently flagged for scheduled maintenance.
                </p>
              )}
            </div>

            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#7F8A9C] mb-1.5">
                Login
              </label>
              <div className="relative">
                <UserCheck className="w-4 h-4 text-[#6B778C] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={login}
                  onChange={(e) => setLogin(e.target.value)}
                  placeholder="MT5 login ID or TradeDeriv email"
                  autoComplete="username"
                  className="w-full pl-9 pr-3 py-2.5 rounded bg-[#0B0E11] border border-[#242C38] text-sm text-white placeholder-[#596475] outline-none focus:border-[#2962FF] tabular-nums"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#7F8A9C] mb-1.5">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-[#6B778C] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter MT5 account password"
                  autoComplete="current-password"
                  className="w-full pl-9 pr-3 py-2.5 rounded bg-[#0B0E11] border border-[#242C38] text-sm text-white placeholder-[#596475] outline-none focus:border-[#2962FF]"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3 rounded bg-[#2962FF] hover:bg-[#1E53E5] disabled:opacity-60 text-white text-sm font-bold tracking-wide transition-colors cursor-pointer"
            >
              {submitting ? 'Connecting to server…' : 'Login'}
            </button>
          </form>

          <div className="pt-3 border-t border-[#1E242E] flex items-center gap-2 text-[11px] text-[#7F8A9C]">
            <ShieldCheck className="w-4 h-4 text-[#10B981] shrink-0" />
            <span>
              Protected by TradeDeriv shared authentication. Credentials are verified server-side using salted hashes.
            </span>
          </div>
        </section>
      </main>
    </div>
  );
};
