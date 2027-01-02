import React, { useMemo, useState, useEffect } from 'react';
import { ChevronLeft, Search, Eye, EyeOff, QrCode } from 'lucide-react';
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
        <header className="h-14 bg-[#000000] px-2 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            {(canGoBack || numericInitial) && (
              <button
                type="button"
                onClick={() => (canGoBack && onBack ? onBack() : setStep('login'))}
                className="p-2 text-white hover:text-slate-200 cursor-pointer"
              >
                <ChevronLeft className="w-6 h-6" />
              </button>
            )}
            <h1 className="text-[19px] font-semibold tracking-tight text-white">Brokers</h1>
          </div>
          <button
            type="button"
            onClick={() => setStep('login')}
            className="p-2 text-white/90 hover:text-white cursor-pointer"
            title="Login with account"
            aria-label="QR login"
          >
            <QrCode className="w-5 h-5" strokeWidth={1.8} />
          </button>
        </header>
        <div className="flex-1 flex flex-col px-4 pt-2 pb-6 max-w-lg w-full mx-auto">
          <div className="relative mb-4">
            <Search className="w-4 h-4 text-[#8E95A2] absolute left-4 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={brokerQuery}
              onChange={(e) => setBrokerQuery(e.target.value)}
              placeholder="Find broker"
              className="w-full pl-11 pr-4 py-2.5 bg-[#1C1E22] border border-[#2C313C] rounded-full text-[14px] text-white placeholder:text-[#8E95A2] outline-none focus:border-[#2997FF]"
            />
          </div>

          {filteredBrokers.length > 0 ? (
            <div className="divide-y divide-[#1A1D24] border border-[#1E222B] rounded-2xl overflow-hidden bg-[#121419]">
              {filteredBrokers.map((b) => (
                <button
                  key={b.code + b.name}
                  type="button"
                  onClick={() => {
                    setSelectedBroker(b.code);
                    setStep('login');
                  }}
                  className="w-full px-4 py-3.5 flex items-center gap-3 text-left hover:bg-[#1B1F27] transition-colors cursor-pointer"
                >
                  <div className="w-10 h-10 rounded-full bg-[#FF444F] flex items-center justify-center shrink-0">
                    <span className="text-xl font-black italic text-white leading-none -mt-0.5">d</span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[14px] font-semibold text-white truncate">{b.name}</div>
                    <div className="text-[12px] text-[#9BA3B0] truncate">{b.company}</div>
                  </div>
                </button>
              ))}
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-center px-6 py-12 gap-3">
              <div className="w-14 h-14 rounded-2xl bg-[#14171D] flex items-center justify-center text-[#5A6270]">
                <Search className="w-7 h-7" />
              </div>
              <p className="text-[13px] text-[#9BA3B0] leading-relaxed">
                No brokers matched &ldquo;{brokerQuery.trim()}&rdquo;. Check the spelling or proceed directly to sign in.
              </p>
            </div>
          )}

          <div className="mt-auto pt-6 space-y-2.5">
            <button
              type="button"
              onClick={() => setStep('login')}
              className="w-full h-[44px] rounded-full border border-[#2979FF] text-[13px] font-bold uppercase tracking-wide text-[#2997FF] hover:bg-[#2979FF]/10 cursor-pointer"
            >
              {filteredBrokers.length === 0 ? "CAN'T FIND YOUR BROKER?" : 'Login to an existing account'}
            </button>
          </div>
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
  const brokerCompany = brokers.find((b) => b.code === selectedBroker)?.company || 'Deriv.com Limited';
  const locked = Boolean(lockAccount && numericInitial);

  return (
    <div className="min-h-screen bg-[#000000] text-white flex flex-col">
      <header className="h-14 bg-[#000000] px-2 flex items-center gap-2 shrink-0">
        {canGoBack && onBack ? (
          <button type="button" onClick={onBack} className="p-2 text-white hover:text-slate-200 cursor-pointer">
            <ChevronLeft className="w-6 h-6" />
          </button>
        ) : !locked ? (
          <button type="button" onClick={() => setStep('broker')} className="p-2 text-white hover:text-slate-200 cursor-pointer">
            <ChevronLeft className="w-6 h-6" />
          </button>
        ) : (
          <a href="/?tab=cfds" className="p-2 text-white hover:text-slate-200 cursor-pointer" aria-label="Back to TradeDeriv">
            <ChevronLeft className="w-6 h-6" />
          </a>
        )}
        <h1 className="text-[18px] font-semibold tracking-tight text-white">Login to an account</h1>
      </header>

      <form onSubmit={handleSubmit} className="flex-1 flex flex-col px-4 pt-2 pb-5">
        <div className="w-full max-w-md mx-auto flex-1 flex flex-col">
          {/* Broker / Server Header Row */}
          <button
            type="button"
            disabled={locked}
            onClick={() => !locked && setStep('broker')}
            className="w-full pb-3 pt-1 flex items-center gap-3.5 text-left border-b border-[#30323A] cursor-pointer disabled:cursor-default"
          >
            <div className="w-[42px] h-[42px] rounded-full bg-[#FF444F] flex items-center justify-center shrink-0">
              <span className="text-[24px] font-black italic text-white leading-none -mt-0.5">d</span>
            </div>
            <div className="min-w-0">
              <div className="text-[16px] font-semibold text-white truncate leading-tight">
                {serverName || brokerLabel}
              </div>
              <div className="text-[13px] text-[#B0B3B8] truncate leading-tight mt-0.5">
                {brokerCompany}
              </div>
            </div>
          </button>

          {!locked && (
            <div className="flex border-b border-[#1E2026] mt-2">
              <button
                type="button"
                onClick={() => setLoginMode('account')}
                className={`flex-1 py-2 text-[11px] font-semibold uppercase tracking-wide cursor-pointer border-b-2 ${
                  loginMode === 'account'
                    ? 'text-[#2997FF] border-[#2997FF]'
                    : 'text-[#8E95A2] border-transparent'
                }`}
              >
                Account
              </button>
              <button
                type="button"
                onClick={() => setLoginMode('email')}
                className={`flex-1 py-2 text-[11px] font-semibold uppercase tracking-wide cursor-pointer border-b-2 ${
                  loginMode === 'email'
                    ? 'text-[#2997FF] border-[#2997FF]'
                    : 'text-[#8E95A2] border-transparent'
                }`}
              >
                Email
              </button>
            </div>
          )}

          {error && (
            <div className="mt-3 px-3.5 py-2.5 rounded-lg bg-[#EF5350]/15 border border-[#EF5350]/40 text-xs text-[#FF8A80]">
              {error}
            </div>
          )}

          <div className="mt-1">
            {loginMode === 'account' ? (
              <div className="flex items-center justify-between gap-3 py-3.5 border-b border-[#30323A]">
                <label className="text-[14px] text-[#9BA3B0] shrink-0">Login</label>
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  readOnly={locked}
                  value={accountNumber}
                  onChange={(e) => setAccountNumber(e.target.value.replace(/\D+/g, ''))}
                  placeholder="32488968"
                  className={`w-full text-right bg-transparent text-[15px] terminal-mono text-white placeholder:text-[#555963] outline-none ${
                    locked ? 'cursor-default' : ''
                  }`}
                />
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3 py-3.5 border-b border-[#30323A]">
                <label className="text-[14px] text-[#9BA3B0] shrink-0">Email</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full text-right bg-transparent text-[15px] text-white placeholder:text-[#555963] outline-none"
                />
              </div>
            )}

            {!locked && loginMode === 'account' && (
              <div className="flex items-center justify-between gap-3 py-3.5 border-b border-[#30323A]">
                <label className="text-[14px] text-[#9BA3B0] shrink-0">Server</label>
                <select
                  value={serverName}
                  onChange={(e) => setServerName(e.target.value)}
                  className="max-w-[70%] bg-transparent text-right text-[14px] text-white outline-none cursor-pointer"
                >
                  {activeServers.map((s) => (
                    <option key={s.server_name} value={s.server_name} className="bg-[#0B0D12]">
                      {s.display_name || s.server_name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="flex items-center justify-between gap-3 py-3.5 border-b border-[#30323A]">
              <label className="text-[14px] text-[#9BA3B0] shrink-0">Password</label>
              <div className="flex items-center gap-2 flex-1 justify-end min-w-0">
                <input
                  type={showPass ? 'text' : 'password'}
                  required
                  autoFocus={locked}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder=""
                  className="w-full text-right bg-transparent text-[15px] text-white outline-none"
                />
                {password.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowPass((v) => !v)}
                    className="text-[#9BA3B0] hover:text-white cursor-pointer shrink-0"
                    aria-label="Toggle password visibility"
                  >
                    {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                )}
              </div>
            </div>

            <label className="flex items-center justify-between py-4 text-[14px] text-[#9BA3B0] cursor-pointer select-none">
              <span>Save password</span>
              <input
                type="checkbox"
                checked={savePassword}
                onChange={(e) => setSavePassword(e.target.checked)}
                className="w-[18px] h-[18px] accent-[#2997FF] rounded-sm"
              />
            </label>

            <div className="text-center pt-2">
              <a
                href="/?tab=settings"
                className="text-[13px] font-medium text-[#2997FF] hover:underline"
              >
                Forgot password?
              </a>
            </div>
          </div>

          <div className="mt-auto pt-8 space-y-3">
            <button
              type="submit"
              disabled={submitting}
              className="w-full h-[46px] rounded-full bg-[#2979FF] hover:bg-[#3B86FF] disabled:opacity-60 text-white text-[14px] font-bold uppercase tracking-wide transition-colors cursor-pointer"
            >
              {submitting ? 'SIGNING IN...' : 'SIGN IN'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
