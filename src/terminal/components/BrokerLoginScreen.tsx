import React, { useMemo, useState } from 'react';
import { ChevronLeft, Search, Lock, Eye, EyeOff, Server } from 'lucide-react';
import type { TerminalBroker, TerminalServer } from '../types';

interface Props {
  brokers: TerminalBroker[];
  servers: TerminalServer[];
  initialAccountNumber?: string;
  initialServer?: string;
  canGoBack?: boolean;
  onBack?: () => void;
  onLogin: (payload: {
    accountNumber?: string;
    serverName?: string;
    email?: string;
    password: string;
    savePassword: boolean;
  }) => Promise<void>;
}

export const BrokerLoginScreen: React.FC<Props> = ({
  brokers,
  servers,
  initialAccountNumber = '',
  initialServer = 'Deriv-Demo',
  canGoBack = false,
  onBack,
  onLogin,
}) => {
  const [step, setStep] = useState<'broker' | 'login'>(initialAccountNumber ? 'login' : 'login');
  const [brokerQuery, setBrokerQuery] = useState('');
  const [selectedBroker, setSelectedBroker] = useState<string>('DerivSVG');
  const [loginMode, setLoginMode] = useState<'account' | 'email'>('account');
  const [accountNumber, setAccountNumber] = useState(initialAccountNumber);
  const [email, setEmail] = useState('');
  const [serverName, setServerName] = useState(initialServer || 'Deriv-Demo');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [savePassword, setSavePassword] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const filteredBrokers = useMemo(() => {
    const q = brokerQuery.trim().toLowerCase();
    const list = brokers.length
      ? brokers
      : [{ id: 1, code: 'DerivSVG', name: 'Deriv (SVG) LLC', company: 'Deriv (SVG) LLC', website: 'https://mt5.dqianalyser.site' }];
    if (!q) return list;
    return list.filter(
      (b) => b.name.toLowerCase().includes(q) || b.company.toLowerCase().includes(q) || b.code.toLowerCase().includes(q)
    );
  }, [brokers, brokerQuery]);

  const activeServers = useMemo(() => {
    const list = servers.length
      ? servers
      : [
          { id: 1, broker_id: 1, server_name: 'Deriv-Demo', display_name: 'Deriv-Demo', classification: 'demo' as const, region: 'SVG', margin_mode: 'Hedging' },
          { id: 2, broker_id: 1, server_name: 'Deriv-Server-02', display_name: 'Deriv-Server-02', classification: 'real' as const, region: 'SVG', margin_mode: 'Hedging' },
          { id: 3, broker_id: 1, server_name: 'DerivSVG-Server', display_name: 'DerivSVG-Server', classification: 'real' as const, region: 'SVG', margin_mode: 'Hedging' },
          { id: 4, broker_id: 1, server_name: 'DerivSVG-Server-03', display_name: 'DerivSVG-Server-03', classification: 'real' as const, region: 'SVG', margin_mode: 'Hedging' },
        ];
    return list;
  }, [servers]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await onLogin({
        ...(loginMode === 'account' ? { accountNumber: accountNumber.trim(), serverName } : { email: email.trim() }),
        password,
        savePassword,
      });
    } catch (err: any) {
      setError(err?.message || 'Authorization failed');
    } finally {
      setSubmitting(false);
    }
  };

  if (step === 'broker') {
    return (
      <div className="min-h-screen bg-[#000000] text-white flex flex-col">
        <header className="h-14 bg-[#0B0D12] border-b border-[#1A1F2B] px-3 flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setStep('login')}
            className="p-2 text-slate-300 hover:text-white cursor-pointer"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
          <h1 className="text-base font-semibold tracking-tight">Brokers</h1>
        </header>
        <div className="p-4 space-y-4 max-w-lg w-full mx-auto">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={brokerQuery}
              onChange={(e) => setBrokerQuery(e.target.value)}
              placeholder="Find broker"
              className="w-full pl-10 pr-4 py-2.5 bg-[#0D1017] border border-[#1E2433] rounded-lg text-sm text-white placeholder:text-slate-500 outline-none focus:border-[#2196F3]"
            />
          </div>
          <div className="divide-y divide-[#161B26] border border-[#1A1F2B] rounded-xl overflow-hidden bg-[#080A0F]">
            {filteredBrokers.map((b) => (
              <button
                key={b.code}
                type="button"
                onClick={() => {
                  setSelectedBroker(b.code);
                  setStep('login');
                }}
                className="w-full px-4 py-3.5 flex items-center gap-3 text-left hover:bg-[#111622] transition-colors cursor-pointer"
              >
                <div className="w-10 h-10 rounded-full bg-[#FF444F] flex items-center justify-center shrink-0">
                  <span className="text-xl font-black italic text-white leading-none -mt-0.5">d</span>
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold text-white truncate">{b.name}</div>
                  <div className="text-xs text-slate-400 truncate">{b.company}</div>
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  const brokerLabel = brokers.find((b) => b.code === selectedBroker)?.name || 'Deriv (SVG) LLC';

  return (
    <div className="min-h-screen bg-[#000000] text-white flex flex-col">
      <header className="h-14 bg-[#0B0D12] border-b border-[#1A1F2B] px-3 flex items-center gap-3 shrink-0">
        {canGoBack && onBack && (
          <button type="button" onClick={onBack} className="p-2 text-slate-300 hover:text-white cursor-pointer">
            <ChevronLeft className="w-5 h-5" />
          </button>
        )}
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-full bg-[#FF444F] flex items-center justify-center shrink-0">
            <span className="text-base font-black italic text-white leading-none -mt-0.5">d</span>
          </div>
          <div className="min-w-0">
            <h1 className="text-sm font-bold text-white leading-tight truncate">{brokerLabel}</h1>
            <p className="text-[11px] text-slate-400 leading-tight truncate">Login to an existing account</p>
          </div>
        </div>
      </header>

      <div className="flex-1 flex items-start justify-center px-4 pt-8 pb-12">
        <div className="w-full max-w-md space-y-6">
          <button
            type="button"
            onClick={() => setStep('broker')}
            className="w-full px-4 py-3 bg-[#0B0D12] border border-[#1A1F2B] rounded-xl flex items-center justify-between text-left hover:border-[#2B3347] transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-full bg-[#FF444F] flex items-center justify-center shrink-0">
                <span className="text-lg font-black italic text-white leading-none -mt-0.5">d</span>
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-white truncate">{brokerLabel}</div>
                <div className="text-xs text-slate-400 truncate">Change broker or server</div>
              </div>
            </div>
            <Search className="w-4 h-4 text-slate-400 shrink-0" />
          </button>

          <div className="flex border-b border-[#1A1F2B]">
            <button
              type="button"
              onClick={() => setLoginMode('account')}
              className={`flex-1 py-2.5 text-xs font-semibold tracking-wide uppercase transition-colors cursor-pointer border-b-2 ${
                loginMode === 'account'
                  ? 'text-[#2196F3] border-[#2196F3]'
                  : 'text-slate-400 border-transparent hover:text-slate-200'
              }`}
            >
              Account Login
            </button>
            <button
              type="button"
              onClick={() => setLoginMode('email')}
              className={`flex-1 py-2.5 text-xs font-semibold tracking-wide uppercase transition-colors cursor-pointer border-b-2 ${
                loginMode === 'email'
                  ? 'text-[#2196F3] border-[#2196F3]'
                  : 'text-slate-400 border-transparent hover:text-slate-200'
              }`}
            >
              Email Login
            </button>
          </div>

          {error && (
            <div className="px-3.5 py-2.5 rounded-lg bg-[#EF5350]/15 border border-[#EF5350]/40 text-xs text-[#FF8A80]">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {loginMode === 'account' ? (
              <>
                <div>
                  <label className="block text-[11px] font-medium text-slate-400 uppercase tracking-wider mb-1.5">
                    Login (Account Number)
                  </label>
                  <input
                    type="text"
                    required
                    value={accountNumber}
                    onChange={(e) => setAccountNumber(e.target.value)}
                    placeholder="e.g. 40123456"
                    className="w-full px-3.5 py-3 bg-[#080A0F] border border-[#1E2433] rounded-lg text-sm terminal-mono text-white placeholder:text-slate-600 outline-none focus:border-[#2196F3]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-400 uppercase tracking-wider mb-1.5">
                    Server
                  </label>
                  <div className="relative">
                    <Server className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <select
                      value={serverName}
                      onChange={(e) => setServerName(e.target.value)}
                      className="w-full pl-10 pr-4 py-3 bg-[#080A0F] border border-[#1E2433] rounded-lg text-sm text-white outline-none focus:border-[#2196F3]"
                    >
                      {activeServers.map((s) => (
                        <option key={s.server_name} value={s.server_name} className="bg-[#0B0D12]">
                          {s.display_name || s.server_name} ({s.classification === 'demo' ? 'Demo' : 'Real'})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </>
            ) : (
              <div>
                <label className="block text-[11px] font-medium text-slate-400 uppercase tracking-wider mb-1.5">
                  Email Address
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full px-3.5 py-3 bg-[#080A0F] border border-[#1E2433] rounded-lg text-sm text-white placeholder:text-slate-600 outline-none focus:border-[#2196F3]"
                />
              </div>
            )}

            <div>
              <label className="block text-[11px] font-medium text-slate-400 uppercase tracking-wider mb-1.5">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type={showPass ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter password"
                  className="w-full pl-10 pr-10 py-3 bg-[#080A0F] border border-[#1E2433] rounded-lg text-sm text-white placeholder:text-slate-600 outline-none focus:border-[#2196F3]"
                />
                <button
                  type="button"
                  onClick={() => setShowPass((v) => !v)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                  aria-label="Toggle password visibility"
                >
                  {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer select-none pt-1">
              <input
                type="checkbox"
                checked={savePassword}
                onChange={(e) => setSavePassword(e.target.checked)}
                className="w-4 h-4 accent-[#2196F3]"
              />
              Save password
            </label>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3.5 mt-2 rounded-lg bg-[#2196F3] hover:bg-[#1E88E5] disabled:opacity-60 text-white text-sm font-bold uppercase tracking-wider transition-colors cursor-pointer"
            >
              {submitting ? 'Connecting...' : 'Login'}
            </button>
          </form>

          <p className="text-[11px] text-center text-slate-500 leading-relaxed">
            Deriv (SVG) LLC · Encrypted session authentication. Passwords are stored exclusively as salted Argon2id hashes.
          </p>
        </div>
      </div>
    </div>
  );
};
