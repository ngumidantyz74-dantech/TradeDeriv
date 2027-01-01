import React, { useMemo, useState, useEffect } from 'react';
import { ChevronLeft, Search, Lock, Eye, EyeOff, Server, PlusCircle } from 'lucide-react';
import type { TerminalBroker, TerminalServer } from '../types';

interface Props {
  brokers: TerminalBroker[];
  servers: TerminalServer[];
  initialAccountNumber?: string;
  initialServer?: string;
  initialMode?: string;
  lockAccount?: boolean;
  canGoBack?: boolean;
  onBack?: () => void;
  onLogin: (payload: {
    accountNumber?: string;
    serverName?: string;
    email?: string;
    password: string;
    savePassword: boolean;
  }) => Promise<void>;
  onOpenDemo?: (opts: { holderName: string; deposit: number; leverage: number }) => Promise<void>;
}

const DEFAULT_BROKERS: TerminalBroker[] = [
  { id: 1, code: 'DerivSVG', name: 'Deriv (SVG) LLC', company: 'Deriv (SVG) LLC', website: 'https://mt5.dqianalyser.site' },
  { id: 2, code: 'DerivCom', name: 'Deriv.com Limited', company: 'Deriv.com Limited', website: 'https://deriv.com' },
];

export const BrokerLoginScreen: React.FC<Props> = ({
  brokers,
  servers,
  initialAccountNumber = '',
  initialServer = 'Deriv-Demo',
  initialMode = '',
  lockAccount = false,
  canGoBack = false,
  onBack,
  onLogin,
  onOpenDemo,
}) => {
  const numericInitial = initialAccountNumber.replace(/\D+/g, '');
  const [step, setStep] = useState<'broker' | 'login' | 'demo'>(numericInitial ? 'login' : 'broker');
  const [brokerQuery, setBrokerQuery] = useState('');
  const [selectedBroker, setSelectedBroker] = useState<string>('DerivSVG');
  const [loginMode, setLoginMode] = useState<'account' | 'email'>('account');
  const [accountNumber, setAccountNumber] = useState(numericInitial);
  const [email, setEmail] = useState('');
  const [serverName, setServerName] = useState(initialServer || 'Deriv-Demo');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [savePassword, setSavePassword] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Demo onboarding fields
  const [demoHolder, setDemoHolder] = useState('');
  const [demoDeposit, setDemoDeposit] = useState(10000);
  const [demoLeverage, setDemoLeverage] = useState(1000);

  useEffect(() => {
    if (numericInitial) {
      setAccountNumber(numericInitial);
      setLoginMode('account');
      setStep('login');
    }
    if (initialServer) {
      setServerName(initialServer);
    }
  }, [numericInitial, initialServer]);

  const filteredBrokers = useMemo(() => {
    const q = brokerQuery.trim().toLowerCase();
    const list = [...(brokers.length ? brokers : [])];
    for (const def of DEFAULT_BROKERS) {
      if (!list.some((b) => b.name.toLowerCase() === def.name.toLowerCase())) {
        list.push(def);
      }
    }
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
    if (initialServer && !list.some((s) => s.server_name === initialServer)) {
      return [
        {
          id: 999,
          broker_id: 1,
          server_name: initialServer,
          display_name: initialServer,
          classification: (initialMode === 'real' ? 'real' : 'demo') as 'real' | 'demo',
          region: 'SVG',
          margin_mode: 'Hedging',
        },
        ...list,
      ];
    }
    return list;
  }, [servers, initialServer, initialMode]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (loginMode === 'account' && !/^\d{6,12}$/.test(accountNumber.trim())) {
      setError('Enter a valid numeric account number (6–12 digits).');
      return;
    }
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

  const handleCreateDemo = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!onOpenDemo) {
      setError('Sign in with your account email first to open a new demo account.');
      setStep('login');
      setLoginMode('email');
      return;
    }
    setSubmitting(true);
    try {
      await onOpenDemo({
        holderName: demoHolder.trim() || 'DERIV TRADER',
        deposit: demoDeposit,
        leverage: demoLeverage,
      });
    } catch (err: any) {
      setError(err?.message || 'Unable to open demo account');
    } finally {
      setSubmitting(false);
    }
  };

  if (step === 'broker') {
    return (
      <div className="min-h-screen bg-[#000000] text-white flex flex-col">
        <header className="h-14 bg-[#0B0D12] border-b border-[#1A1F2B] px-3 flex items-center gap-3 shrink-0">
          {(canGoBack || numericInitial) && (
            <button
              type="button"
              onClick={() => (canGoBack && onBack ? onBack() : setStep('login'))}
              className="p-2 text-slate-300 hover:text-white cursor-pointer"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
          )}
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
                key={b.code + b.name}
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
          <button
            type="button"
            onClick={() => setStep('login')}
            className="w-full py-3 rounded-lg border border-[#1E2433] text-xs font-semibold text-[#2196F3] hover:bg-[#0D1017] cursor-pointer"
          >
            Login to an existing account
          </button>
        </div>
      </div>
    );
  }

  if (step === 'demo') {
    return (
      <div className="min-h-screen bg-[#000000] text-white flex flex-col">
        <header className="h-14 bg-[#0B0D12] border-b border-[#1A1F2B] px-3 flex items-center gap-3 shrink-0">
          <button type="button" onClick={() => setStep('login')} className="p-2 text-slate-300 hover:text-white cursor-pointer">
            <ChevronLeft className="w-5 h-5" />
          </button>
          <div>
            <h1 className="text-sm font-bold text-white leading-tight">Open a demo account</h1>
            <p className="text-[11px] text-slate-400 leading-tight">Deriv (SVG) LLC · Deriv-Demo</p>
          </div>
        </header>
        <div className="flex-1 flex items-start justify-center px-4 pt-8 pb-12">
          <form onSubmit={handleCreateDemo} className="w-full max-w-md space-y-4">
            {error && (
              <div className="px-3.5 py-2.5 rounded-lg bg-[#EF5350]/15 border border-[#EF5350]/40 text-xs text-[#FF8A80]">
                {error}
              </div>
            )}
            <div>
              <label className="block text-[11px] font-medium text-slate-400 uppercase tracking-wider mb-1.5">
                Full Name
              </label>
              <input
                type="text"
                required
                value={demoHolder}
                onChange={(e) => setDemoHolder(e.target.value)}
                placeholder="Your name"
                className="w-full px-3.5 py-3 bg-[#080A0F] border border-[#1E2433] rounded-lg text-sm text-white outline-none focus:border-[#2196F3]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-400 uppercase tracking-wider mb-1.5">
                Deposit (USD)
              </label>
              <select
                value={demoDeposit}
                onChange={(e) => setDemoDeposit(Number(e.target.value))}
                className="w-full px-3.5 py-3 bg-[#080A0F] border border-[#1E2433] rounded-lg text-sm terminal-mono text-white outline-none focus:border-[#2196F3]"
              >
                {[1000, 3000, 5000, 10000, 25000, 50000, 100000].map((amt) => (
                  <option key={amt} value={amt} className="bg-[#0B0D12]">
                    {amt.toLocaleString()} USD
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-400 uppercase tracking-wider mb-1.5">
                Leverage
              </label>
              <select
                value={demoLeverage}
                onChange={(e) => setDemoLeverage(Number(e.target.value))}
                className="w-full px-3.5 py-3 bg-[#080A0F] border border-[#1E2433] rounded-lg text-sm terminal-mono text-white outline-none focus:border-[#2196F3]"
              >
                {[100, 200, 500, 1000].map((lev) => (
                  <option key={lev} value={lev} className="bg-[#0B0D12]">
                    1:{lev}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3.5 rounded-lg bg-[#26A69A] hover:bg-[#1E8E83] disabled:opacity-60 text-white text-sm font-bold uppercase tracking-wider cursor-pointer"
            >
              {submitting ? 'Creating...' : 'Open Demo Account'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const brokerLabel = brokers.find((b) => b.code === selectedBroker)?.name || 'Deriv (SVG) LLC';
  const locked = Boolean(lockAccount && numericInitial);

  return (
    <div className="min-h-screen bg-[#000000] text-white flex flex-col">
      <header className="h-14 bg-[#0B0D12] border-b border-[#1A1F2B] px-3 flex items-center gap-3 shrink-0">
        {canGoBack && onBack ? (
          <button type="button" onClick={onBack} className="p-2 text-slate-300 hover:text-white cursor-pointer">
            <ChevronLeft className="w-5 h-5" />
          </button>
        ) : !locked ? (
          <button type="button" onClick={() => setStep('broker')} className="p-2 text-slate-300 hover:text-white cursor-pointer">
            <ChevronLeft className="w-5 h-5" />
          </button>
        ) : null}
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-full bg-[#FF444F] flex items-center justify-center shrink-0">
            <span className="text-base font-black italic text-white leading-none -mt-0.5">d</span>
          </div>
          <div className="min-w-0">
            <h1 className="text-sm font-bold text-white leading-tight truncate">{brokerLabel}</h1>
            <p className="text-[11px] text-slate-400 leading-tight truncate">
              {locked ? `Authorize ${initialMode === 'real' ? 'Real' : 'Demo'} account` : 'Login to an existing account'}
            </p>
          </div>
        </div>
      </header>

      <div className="flex-1 flex items-start justify-center px-4 pt-8 pb-12">
        <div className="w-full max-w-md space-y-6">
          {!locked && (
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
          )}

          {!locked && (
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
          )}

          {error && (
            <div className="px-3.5 py-2.5 rounded-lg bg-[#EF5350]/15 border border-[#EF5350]/40 text-xs text-[#FF8A80]">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {loginMode === 'account' ? (
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-3 py-3 border-b border-[#252D3D]">
                  <label className="text-[13px] font-medium text-slate-300 shrink-0">
                    Login
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    required
                    readOnly={locked}
                    value={accountNumber}
                    onChange={(e) => setAccountNumber(e.target.value.replace(/\D+/g, ''))}
                    placeholder="40123456"
                    className={`w-full text-right bg-transparent text-[14px] terminal-mono text-white placeholder:text-slate-600 outline-none ${
                      locked ? 'opacity-85 cursor-not-allowed' : ''
                    }`}
                  />
                </div>
                <div className="flex items-center justify-between gap-3 py-3 border-b border-[#252D3D]">
                  <label className="text-[13px] font-medium text-slate-300 shrink-0 flex items-center gap-1.5">
                    <Server className="w-3.5 h-3.5 text-slate-500" />
                    Server
                  </label>
                  <select
                    value={serverName}
                    disabled={locked}
                    onChange={(e) => setServerName(e.target.value)}
                    className={`max-w-[68%] bg-transparent text-right text-[13px] text-white outline-none ${
                      locked ? 'opacity-85 cursor-not-allowed' : 'cursor-pointer'
                    }`}
                  >
                    {activeServers.map((s) => (
                      <option key={s.server_name} value={s.server_name} className="bg-[#0B0D12]">
                        {s.display_name || s.server_name} ({s.classification === 'demo' ? 'Demo' : 'Real'})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            ) : (
              <div className="py-2 border-b border-[#252D3D]">
                <label className="block text-[11px] font-medium text-slate-400 uppercase tracking-wider mb-1">
                  Email Address
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full py-1.5 bg-transparent text-sm text-white placeholder:text-slate-600 outline-none"
                />
              </div>
            )}

            <div className="flex items-center justify-between gap-3 py-3 border-b border-[#252D3D]">
              <label className="text-[13px] font-medium text-slate-300 shrink-0 flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-slate-500" />
                Password
              </label>
              <div className="flex items-center gap-2 flex-1 justify-end min-w-0">
                <input
                  type={showPass ? 'text' : 'password'}
                  required
                  autoFocus={locked}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter password"
                  className="w-full text-right bg-transparent text-[14px] text-white placeholder:text-slate-600 outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPass((v) => !v)}
                  className="text-slate-400 hover:text-white cursor-pointer shrink-0"
                  aria-label="Toggle password visibility"
                >
                  {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <label className="flex items-center justify-between py-2 text-[13px] text-slate-200 cursor-pointer select-none">
              <span>Save password</span>
              <input
                type="checkbox"
                checked={savePassword}
                onChange={(e) => setSavePassword(e.target.checked)}
                className="w-4 h-4 accent-[#2196F3]"
              />
            </label>

            <div className="text-center pt-1">
              <a
                href="/?tab=settings"
                className="text-[12px] font-medium text-[#2196F3] hover:underline"
              >
                Forgot password?
              </a>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3.5 mt-2 rounded-full bg-[#2196F3] hover:bg-[#1E88E5] disabled:opacity-60 text-white text-sm font-bold uppercase tracking-wider transition-colors cursor-pointer"
            >
              {submitting ? 'Connecting...' : 'SIGN IN'}
            </button>
          </form>

          {!locked && (
            <button
              type="button"
              onClick={() => {
                setError(null);
                setStep('demo');
              }}
              className="w-full py-2.5 rounded-full border border-[#1A1F2B] hover:border-[#26A69A]/50 text-xs font-semibold text-[#26A69A] flex items-center justify-center gap-2 cursor-pointer"
            >
              <PlusCircle className="w-4 h-4" /> Open a demo account
            </button>
          )}

          <p className="text-[11px] text-center text-slate-500 leading-relaxed">
            Deriv (SVG) LLC · Encrypted session authentication. Passwords are stored exclusively as salted Argon2id hashes.
          </p>
        </div>
      </div>
    </div>
  );
};
