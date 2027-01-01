import React, { Suspense, lazy, useState, useEffect, useCallback, useRef } from 'react';
import { ShieldCheck, Mail, X, AlertTriangle, MessageCircle } from 'lucide-react';
import { AppProvider, useApp } from './context/AppContext';
import { AppShell } from './components/AppShell';
import { DerivCircleLoader } from './components/DerivLoadingModal';
import { AndroidToastOverlay } from './components/AndroidToastOverlay';
import type { QuantumUiConfig } from './lib/quantumTheme';

const LandingHero = lazy(() => import('./components/LandingHero').then((m) => ({ default: m.LandingHero })));
const HomeHub = lazy(() => import('./pages/HomeHub').then((m) => ({ default: m.HomeHub })));
const CfdsHub = lazy(() => import('./pages/CfdsHub').then((m) => ({ default: m.CfdsHub })));
const ExchangeHub = lazy(() => import('./pages/ExchangeHub').then((m) => ({ default: m.ExchangeHub })));
const OptionsHub = lazy(() => import('./pages/OptionsHub').then((m) => ({ default: m.OptionsHub })));
const PortfolioHub = lazy(() => import('./pages/PortfolioHub').then((m) => ({ default: m.PortfolioHub })));
const ProfileHub = lazy(() => import('./pages/ProfileHub').then((m) => ({ default: m.ProfileHub })));
const MT5TradingView = lazy(() => import('./components/mt5/MT5TradingView').then((m) => ({ default: m.MT5TradingView })));
const SmartTraderPage = lazy(() => import('./pages/SmartTraderPage').then((m) => ({ default: m.SmartTraderPage })));
const BotBuilderPage = lazy(() => import('./pages/BotBuilderPage').then((m) => ({ default: m.BotBuilderPage })));
const TradingBotsPage = lazy(() => import('./pages/TradingBotsPage').then((m) => ({ default: m.TradingBotsPage })));
const AnalysisToolPage = lazy(() => import('./pages/AnalysisToolPage').then((m) => ({ default: m.AnalysisToolPage })));
const BulkTraderPage = lazy(() => import('./pages/BulkTraderPage').then((m) => ({ default: m.BulkTraderPage })));
const RiskCalculatorPage = lazy(() => import('./pages/ToolsPages').then((m) => ({ default: m.RiskCalculatorPage })));
const ReportsPage = lazy(() => import('./pages/ToolsPages').then((m) => ({ default: m.ReportsPage })));
const NotificationsPage = lazy(() => import('./pages/ToolsPages').then((m) => ({ default: m.NotificationsPage })));
const LearningHubPage = lazy(() => import('./pages/ToolsPages').then((m) => ({ default: m.LearningHubPage })));
const AdminMISPage = lazy(() => import('./pages/AdminMISPage').then((m) => ({ default: m.AdminMISPage })));
const AskAmyModal = lazy(() => import('./components/AskAmyModal').then((m) => ({ default: m.AskAmyModal })));
const MpesaMessagesModal = lazy(() =>
  import('./components/MpesaMessagesModal').then((m) => ({ default: m.MpesaMessagesModal }))
);
const Mt5TerminalApp = lazy(() =>
  import('./components/mt5-terminal/Mt5TerminalApp').then((m) => ({ default: m.Mt5TerminalApp }))
);
const TerminalApp = lazy(() =>
  import('./terminal/TerminalApp').then((m) => ({ default: m.TerminalApp }))
);

const isMt5Host = (): boolean => {
  if (typeof window === 'undefined') return false;
  if ((window as unknown as { __MT5_HOST__?: boolean }).__MT5_HOST__ === true) {
    return true;
  }
  const h = window.location.hostname.toLowerCase();
  return h.startsWith('mt5.');
};

const isEmbeddedTerminalRoute = (): boolean => {
  if (typeof window === 'undefined') return false;
  if (window.location.hostname.toLowerCase() === 'mt5.dqianalyser.site') return true;
  const p = window.location.pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
  if (p === 'terminal' || p.startsWith('terminal/')) return true;
  const qs = new URLSearchParams(window.location.search);
  return qs.get('terminal') === '1';
};

const isMt5Path = (): boolean => {
  if (isEmbeddedTerminalRoute()) return false;
  if (isMt5Host()) return true;
  if (typeof window === 'undefined') return false;
  const p = window.location.pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
  const h = window.location.hash.replace(/^#\/?|\/+$/g, '').toLowerCase();
  return p === 'mt5' || p.startsWith('mt5/') || h === 'mt5' || h.startsWith('mt5/');
};

const isIsolatedQuantumHost = (): boolean => {
  if (typeof window === 'undefined') return false;
  if ((window as unknown as { __QUANTUM_ISOLATED__?: boolean }).__QUANTUM_ISOLATED__ === true) {
    return true;
  }
  const h = window.location.hostname.toLowerCase();
  return h === 'dqianalyser.site' || h === 'www.dqianalyser.site';
};

const isQuantumAllowedBrowserPath = (): boolean => {
  const p = window.location.pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
  return p === '' || p === 'quantum' || p === 'quantum-analyser';
};

const isQuantumPath = () => {
  if (isIsolatedQuantumHost()) {
    return isQuantumAllowedBrowserPath();
  }
  const p = window.location.pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
  const h = window.location.hash.replace(/^#\/?|\/+$/g, '').toLowerCase();
  return (
    p === 'quantum-analyser' ||
    p.startsWith('quantum-analyser/') ||
    p === 'quantum' ||
    p.startsWith('quantum/') ||
    h === 'quantum-analyser' ||
    h.startsWith('quantum-analyser/') ||
    h === 'quantum' ||
    h.startsWith('quantum/')
  );
};

const StandaloneQuantumLogin: React.FC<{
  onAuthenticated: (deviceUid: string | null, billing?: any, uiConfig?: any) => void;
  initialNotice?: { msg: string; type: 'ok' | 'err' } | null;
}> = ({ onAuthenticated, initialNotice = null }) => {
  const { loginWithToken, showToast } = useApp();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<{ msg: string; type: 'ok' | 'err' } | null>(initialNotice);
  const [unverifiedPopup, setUnverifiedPopup] = useState<{
    email: string;
    message: string;
    emailSent: boolean;
    emailStatus: string;
  } | null>(null);

  useEffect(() => {
    if (initialNotice) setNotice(initialNotice);
  }, [initialNotice]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setNotice(null);
    const submittedEmail = email.trim();
    const submittedPassword = password;
    setPassword('');
    try {
      const resp = await fetch('/api/quantum/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({ email: submittedEmail, password: submittedPassword }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data?.user) {
        if (data?.code === 'EMAIL_NOT_VERIFIED') {
          setUnverifiedPopup({
            email: typeof data?.email === 'string' && data.email ? data.email : submittedEmail,
            message:
              data?.error ||
              'Email not verified. Please check your inbox for details from Quantum Analyser.',
            emailSent: Boolean(data?.emailDispatch?.sent),
            emailStatus: String(data?.emailDispatch?.status || ''),
          });
        }
        setNotice({ msg: data?.error || `Authentication failed (${resp.status})`, type: 'err' });
        return;
      }
      await loginWithToken('session');
      showToast('Signed in to DQI Analyser', 'success');
      onAuthenticated(data?.currentDevice?.device_uid || null, data?.quantumBilling || null, data?.quantumUiConfig || null);
    } catch {
      setNotice({ msg: 'Unable to reach authentication service. Try again.', type: 'err' });
    } finally {
      setSubmitting(false);
    }
  };

  const verifiedOrigin = typeof window !== 'undefined' ? window.location.host : '';

  return (
    <div className="min-h-screen bg-[#0B0E14] text-white flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-3xl bg-[#12161F] border border-[#222938] p-7 shadow-2xl space-y-5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[#0F172A] border border-[#10B981]/40 shadow-[0_0_20px_rgba(16,185,129,0.25)] flex items-center justify-center shrink-0">
              <svg viewBox="0 0 36 36" className="w-6 h-6" fill="none" aria-hidden="true">
                <circle cx="18" cy="18" r="13" stroke="#10B981" strokeWidth="2" strokeDasharray="6 4" />
                <circle cx="18" cy="18" r="7" stroke="#38BDF8" strokeWidth="1.8" />
                <circle cx="18" cy="18" r="2.5" fill="#FACC15" />
              </svg>
            </div>
            <div className="min-w-0">
              <h1 className="font-display text-xl font-bold leading-tight text-white truncate">
                DQI Analyser
              </h1>
              <p className="text-xs text-[#94A3B8]">Secure Account Sign-In</p>
            </div>
          </div>
        </div>

        <div className="px-3 py-2 rounded-xl bg-[#0D1118] border border-[#1F2636] flex items-center justify-between gap-2 text-[11px] text-[#94A3B8]">
          <span className="flex items-center gap-1.5 min-w-0">
            <ShieldCheck className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
            <span className="truncate font-mono-num">Origin: {verifiedOrigin}</span>
          </span>
          <span className="text-[10px] text-[#64748B] shrink-0">No-Cache</span>
        </div>

        {notice && (
          <div
            className={`rounded-xl border px-3.5 py-2.5 text-xs font-semibold ${
              notice.type === 'err'
                ? 'bg-[#FF444F]/15 border-[#FF444F]/40 text-[#FF6B74]'
                : 'bg-[#00A878]/15 border-[#00A878]/40 text-[#34D399]'
            }`}
          >
            {notice.msg}
          </div>
        )}

        <form onSubmit={handleSubmit} autoComplete="off" className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[#CBD5E1] mb-1.5">
              Email Address
            </label>
            <input
              type="email"
              required
              autoComplete="off"
              spellCheck={false}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@example.com"
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#0D1118] border border-[#262E3F] text-sm text-white outline-none focus:border-[#10B981]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#CBD5E1] mb-1.5">Password</label>
            <input
              type="password"
              required
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter password"
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#0D1118] border border-[#262E3F] text-sm text-white outline-none focus:border-[#10B981]"
            />
          </div>
          <p className="text-[11px] text-[#64748B]">
            Authorized access only. Repeated failed attempts lock automatically for 5 minutes.
          </p>
          <button
            type="submit"
            disabled={submitting}
            className="w-full py-3 rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white text-sm font-bold cursor-pointer disabled:opacity-60 transition-colors"
          >
            {submitting ? 'Verifying Credentials...' : 'Sign In to DQI Analyser'}
          </button>
        </form>
      </div>

      {unverifiedPopup && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="quantum-unverified-title"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setUnverifiedPopup(null)}
        >
          <div
            className="w-full max-w-md rounded-3xl bg-[#12161F] border border-[#222938] p-6 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/35 flex items-center justify-center shrink-0">
                  <Mail className="w-5 h-5 text-amber-400" />
                </div>
                <div className="min-w-0">
                  <h2
                    id="quantum-unverified-title"
                    className="font-display text-lg font-bold text-white leading-tight"
                  >
                    Email Not Verified
                  </h2>
                  <p className="text-xs text-[#94A3B8] truncate">{unverifiedPopup.email}</p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close popup"
                onClick={() => setUnverifiedPopup(null)}
                className="p-1.5 rounded-lg text-[#94A3B8] hover:text-white hover:bg-[#1E2433] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-sm text-[#CBD5E1] leading-relaxed">
              {unverifiedPopup.emailSent
                ? `We have sent an email from Quantum Analyser to ${unverifiedPopup.email} with details on how the tool helps trade Deriv with ease across Matches & Differs, Even & Odd, Rise & Fall, and Over & Under.`
                : unverifiedPopup.emailStatus === 'throttled'
                ? `An email from Quantum Analyser was recently sent to ${unverifiedPopup.email}. Please check your inbox and spam folder for details.`
                : unverifiedPopup.emailStatus === 'queued_local'
                ? `This email (${unverifiedPopup.email}) is not yet verified for Quantum Analyser. Email delivery is currently queued on the server because mail dispatch is not yet configured.`
                : unverifiedPopup.message}
            </p>

            <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3.5 flex items-start gap-2.5 text-xs text-amber-200 leading-relaxed">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <span>
                Unless a number or signal shows a confidence score of <strong>80% or higher</strong>, profits aren&apos;t always guaranteed. Always verify setups before trading Deriv.
              </span>
            </div>

            <div className="space-y-2.5">
              <a
                href={`https://wa.me/254790435584?text=${encodeURIComponent(
                  [
                    'Hello Quantum Analyser Support,',
                    '',
                    'I would like to verify my email and subscribe to the Quantum Analyser monthly plan.',
                    '',
                    `Email: ${unverifiedPopup.email}`,
                    'Plan: Quantum Analyser Monthly Access',
                    'Subscription Fee: $30 USD / month',
                    '',
                    'Please share the official payment instructions to complete my activation.',
                    '',
                    'Thank you.',
                  ].join('\n')
                )}`}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full py-2.5 rounded-full bg-[#25D366] hover:bg-[#1EBE5D] text-[#0B0E14] text-sm font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <MessageCircle className="w-4 h-4 shrink-0" />
                <span>Continue on WhatsApp ($30/month)</span>
              </a>
              <button
                type="button"
                onClick={() => setUnverifiedPopup(null)}
                className="w-full py-2.5 rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white text-sm font-bold cursor-pointer transition-colors"
              >
                Got It
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const MainRouter: React.FC = () => {
  const { user, loadingAuth, loginWithToken, activeTab, publicSettings, adminGateOpen, setAdminGateOpen } = useApp();
  const quantumHostLocked = isIsolatedQuantumHost() || Boolean(publicSettings.global?.quantumIsolated);
  const envSlug = import.meta.env.VITE_ADMIN_PRIVATE_SLUG || 'pf-ops-9482';
  const privateSlug = publicSettings.global?.adminPrivateSlug || envSlug;

  const [isAdminRoute, setIsAdminRoute] = useState<boolean>(() => {
    if (isIsolatedQuantumHost()) return false;
    const p = window.location.pathname.replace(/^\/+|\/+$/g, '');
    const h = window.location.hash.replace(/^#\/?|\/+$/g, '');
    return (
      h === 'admin_console' ||
      h.startsWith('admin_console/') ||
      p === 'admin_console' ||
      p === envSlug ||
      h === envSlug ||
      p === 'pf-ops-9482' ||
      h === 'pf-ops-9482' ||
      p === 'admin' ||
      h === 'admin'
    );
  });

  const [isQuantumRoute, setIsQuantumRoute] = useState<boolean>(() => isQuantumPath());
  const [isMt5Route, setIsMt5Route] = useState<boolean>(() => isMt5Path());

  useEffect(() => {
    const checkRoute = () => {
      if (quantumHostLocked) {
        setIsAdminRoute(false);
        setIsQuantumRoute(isQuantumAllowedBrowserPath());
        return;
      }
      const p = window.location.pathname.replace(/^\/+|\/+$/g, '');
      const h = window.location.hash.replace(/^#\/?|\/+$/g, '');
      setIsAdminRoute(
        h === 'admin_console' ||
          h.startsWith('admin_console/') ||
          p === 'admin_console' ||
          p === privateSlug ||
          h === privateSlug ||
          p === envSlug ||
          h === envSlug ||
          p === 'pf-ops-9482' ||
          h === 'pf-ops-9482' ||
          p === 'admin' ||
          h === 'admin'
      );
      setIsQuantumRoute(isQuantumPath());
      setIsMt5Route(isMt5Path());
    };
    checkRoute();
    window.addEventListener('popstate', checkRoute);
    window.addEventListener('hashchange', checkRoute);
    return () => {
      window.removeEventListener('popstate', checkRoute);
      window.removeEventListener('hashchange', checkRoute);
    };
  }, [privateSlug, envSlug, quantumHostLocked]);

  const [minSplashDone, setMinSplashDone] = useState<boolean>(false);
  const [minisiteLoading, setMinisiteLoading] = useState<boolean>(false);
  const [quantumSessionState, setQuantumSessionState] = useState<'checking' | 'ok' | 'unauth'>('checking');
  const [quantumNotice, setQuantumNotice] = useState<{ msg: string; type: 'ok' | 'err' } | null>(null);
  const [quantumBilling, setQuantumBilling] = useState<{
    monthlyUsd: number;
    paidUsd: number;
    balanceDueUsd: number;
    status: string;
    scanningFrozen: boolean;
    suspended: boolean;
  } | null>(null);
  const [quantumUiConfig, setQuantumUiConfig] = useState<Partial<QuantumUiConfig> | null>(null);
  const currentUserIdRef = useRef<number | null>(user?.id ?? null);
  currentUserIdRef.current = user?.id ?? null;

  const verifyQuantumSession = useCallback(async () => {
    try {
      const resp = await fetch('/api/quantum/auth/me', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
      });
      if (!resp.ok) {
        setQuantumSessionState('unauth');
        return;
      }
      const data = await resp.json().catch(() => null);
      if (!data?.ok || !data?.user) {
        setQuantumSessionState('unauth');
        return;
      }
      setQuantumBilling(data?.quantumBilling || null);
      setQuantumUiConfig(data?.quantumUiConfig || null);
      if (!currentUserIdRef.current || currentUserIdRef.current !== data.user.id) {
        try {
          await loginWithToken('session');
        } catch {
          // keep Quantum session active even if optional profile hydration retries
        }
      }
      setQuantumSessionState('ok');
    } catch {
      setQuantumSessionState('unauth');
    }
  }, [loginWithToken]);

  useEffect(() => {
    if (!isQuantumRoute && !quantumHostLocked) return undefined;
    setQuantumSessionState('checking');
    void verifyQuantumSession();

    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        setQuantumSessionState('checking');
        void verifyQuantumSession();
      }
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => {
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, [isQuantumRoute, quantumHostLocked, verifyQuantumSession]);

  const handleQuantumLogout = useCallback(() => {
    setQuantumSessionState('unauth');
    setQuantumNotice({ msg: 'Signed out securely. Browser session revoked.', type: 'ok' });
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setMinSplashDone(true), 650);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (activeTab === 'smart-trader' || activeTab === 'mt5-tv') {
      setMinisiteLoading(true);
      const t = setTimeout(() => setMinisiteLoading(false), 450);
      return () => clearTimeout(t);
    }
    setMinisiteLoading(false);
    return undefined;
  }, [activeTab]);

  if (!quantumHostLocked && isEmbeddedTerminalRoute()) {
    return (
      <Suspense fallback={<div className="min-h-screen w-full bg-[#000000]" />}>
        <TerminalApp />
      </Suspense>
    );
  }

  if (!quantumHostLocked && isMt5Route) {
    return (
      <Suspense fallback={<div className="min-h-screen w-full bg-[#0B0E11]" />}>
        <Mt5TerminalApp />
      </Suspense>
    );
  }

  if (!quantumHostLocked && (isAdminRoute || adminGateOpen)) {
    return (
      <Suspense fallback={<DerivCircleLoader />}>
        <AdminMISPage
          onReturnToSite={() => {
            window.history.pushState({}, '', '/');
            setIsAdminRoute(false);
            setAdminGateOpen(false);
          }}
        />
      </Suspense>
    );
  }

  if (loadingAuth || !minSplashDone) {
    if (quantumHostLocked) {
      return (
        <div className="min-h-screen w-full bg-[#0B0E14] text-white flex items-center justify-center select-none">
          <div className="flex items-center gap-3">
            <span className="w-3 h-3 rounded-full bg-[#10B981] shadow-[0_0_12px_rgba(16,185,129,0.75)] animate-pulse" />
            <span className="font-display text-xl font-bold tracking-tight text-white">
              DQI Analyser
            </span>
          </div>
        </div>
      );
    }
    return (
      <div className="fixed inset-0 z-50 min-h-dvh w-full bg-[#FF454F] text-white flex items-center justify-center m-0 p-0 select-none">
        <svg
          viewBox="0 0 235 78"
          className="w-[32.5vw] max-w-[234px] h-auto block"
          fill="#FFFFFF"
          xmlns="http://www.w3.org/2000/svg"
          role="img"
          aria-label="deriv"
        >
          {/* d */}
          <path
            fillRule="evenodd"
            d="M47.5 2.3L46.8 4.8Q46.0 7.3 43.0 24.3L42.0 25.0L35.0 25.0Q28.0 25.0 25.0 25.5Q22.0 26.0 19.5 27.0Q17.0 28.0 14.5 29.7Q12.0 31.3 9.0 34.3Q6.0 37.3 4.3 40.8Q2.5 44.3 1.8 46.8Q1.0 49.3 0.0 60.3L1.3 64.3Q2.7 68.3 5.3 71.3Q8.0 74.3 15.0 77.3L24.5 77.5Q34.0 77.7 36.0 77.2Q38.0 76.7 40.0 75.7Q42.0 74.7 44.5 72.5Q47.0 70.3 48.8 67.3Q50.5 64.3 51.3 61.8Q52.0 59.3 56.5 33.8Q61.0 8.3 62.3 0.3L60.7 0.3Q59.0 0.3 47.5 2.3ZM40.3 39.3L38.7 49.3Q37.0 59.3 36.5 60.3Q36.0 61.3 32.0 63.7L21.0 63.3L18.8 61.8Q16.7 60.3 16.0 58.8Q15.3 57.3 15.4 54.3Q15.5 51.3 16.3 48.8Q17.0 46.3 18.5 44.3Q20.0 42.3 22.0 41.2Q24.0 40.0 25.5 39.7Q27.0 39.3 40.3 39.3Z"
          />
          {/* e */}
          <path
            fillRule="evenodd"
            d="M72.0 77.3L100.0 77.8L101.0 77.3L103.0 64.0L80.0 63.8L78.5 63.1Q77.0 62.3 76.2 60.8Q75.3 59.3 75.3 57.3L76.0 56.8L111.0 56.8L112.0 55.3L113.0 49.3Q114.0 43.3 113.7 39.8Q113.3 36.3 111.7 33.3Q110.0 30.3 108.5 29.1Q107.0 27.8 105.0 26.8Q103.0 25.8 100.0 25.4Q97.0 25.0 90.5 25.2Q84.0 25.3 80.5 26.2Q77.0 27.0 74.0 29.0Q71.0 31.0 68.0 34.7Q65.0 38.3 64.0 40.8Q63.0 43.3 61.8 50.3Q60.5 57.3 60.6 61.3Q60.7 65.3 62.3 68.8Q64.0 72.3 65.5 73.6Q67.0 74.8 72.0 77.3ZM99.0 44.3L78.0 44.7L78.0 43.5Q78.0 42.3 79.0 40.8Q80.0 39.3 82.0 38.3Q84.0 37.3 88.5 37.2Q93.0 37.0 94.5 37.3Q96.0 37.7 97.2 38.5Q98.3 39.3 98.8 40.3Q99.3 41.3 99.0 44.3Z"
          />
          {/* r */}
          <path d="M125.0 29.3L116.5 76.3L117.0 77.8L130.0 77.8L131.0 77.3L137.7 38.3L139.3 37.8Q141.0 37.3 154.0 38.3L156.0 26.3L152.5 25.7Q149.0 25.0 143.0 25.2Q137.0 25.3 134.5 25.7Q132.0 26.0 129.0 27.0Q126.0 28.0 125.0 29.3Z" />
          {/* dotless i */}
          <path d="M164.0 26.0L178.0 26.0L169.1 77.6L155.0 77.6Z" />
          {/* v */}
          <path d="M184.4 25.8L198.4 25.8L204.2 59.3L220.4 25.8L234.7 25.8L207.4 77.6L193.2 77.6Z" />
        </svg>
      </div>
    );
  }

  if (quantumHostLocked && !isQuantumAllowedBrowserPath()) {
    return (
      <div className="min-h-screen bg-[#0B0E14] text-white flex items-center justify-center p-6">
        <div className="text-center space-y-2">
          <h1 className="font-display text-2xl font-bold text-white">404 — Not Found</h1>
          <p className="text-sm text-[#94A3B8]">Page not found.</p>
        </div>
      </div>
    );
  }

  if (isQuantumRoute || quantumHostLocked) {
    if (quantumSessionState === 'checking') {
      return (
        <div className="min-h-screen w-full bg-[#0B0E14] text-white flex items-center justify-center select-none">
          <div className="flex items-center gap-3">
            <span className="w-3 h-3 rounded-full bg-[#10B981] shadow-[0_0_12px_rgba(16,185,129,0.75)] animate-pulse" />
            <span className="font-display text-lg font-bold tracking-tight text-white">
              Verifying Quantum Session...
            </span>
          </div>
        </div>
      );
    }

    if (quantumSessionState !== 'ok' || !user) {
      return (
        <StandaloneQuantumLogin
          initialNotice={quantumNotice}
          onAuthenticated={(_uid, billing, uiConfig) => {
            setQuantumNotice(null);
            if (billing) setQuantumBilling(billing);
            if (uiConfig) setQuantumUiConfig(uiConfig);
            setQuantumSessionState('ok');
          }}
        />
      );
    }

    return (
      <div className="min-h-screen bg-[#0B0E14] text-white flex flex-col">
        <Suspense fallback={<DerivCircleLoader />}>
          <AnalysisToolPage
            standalone
            quantumBilling={quantumBilling}
            quantumUiConfig={quantumUiConfig}
            onQuantumLogout={() => {
              setQuantumBilling(null);
              setQuantumUiConfig(null);
              handleQuantumLogout();
            }}
          />
        </Suspense>
      </div>
    );
  }

  if (!user) {
    return (
      <Suspense fallback={<div className="min-h-screen w-full bg-[#0B0E14]" />}>
        <LandingHero />
      </Suspense>
    );
  }

  const renderTab = () => {
    switch (activeTab) {
      case 'home':
        return <HomeHub />;
      case 'cfds':
        return <CfdsHub />;
      case 'exchange':
        return <ExchangeHub />;
      case 'options':
        return <OptionsHub />;
      case 'portfolio':
        return <PortfolioHub />;
      case 'profile':
        return <ProfileHub />;
      case 'mt5-tv':
        return <MT5TradingView />;
      case 'smart-trader':
        return <SmartTraderPage />;
      case 'bot-builder':
        return <BotBuilderPage />;
      case 'trading-bots':
        return <TradingBotsPage />;
      case 'bulk-trader':
        return <BulkTraderPage />;
      case 'risk-calc':
        return <RiskCalculatorPage />;
      case 'reports':
        return <ReportsPage />;
      case 'notifications':
        return <NotificationsPage />;
      case 'learning-hub':
        return <LearningHubPage />;
      default:
        return <HomeHub />;
    }
  };

  return (
    <>
      {minisiteLoading && <DerivCircleLoader />}
      <AppShell>
        <Suspense fallback={<DerivCircleLoader />}>{renderTab()}</Suspense>
      </AppShell>
      <Suspense fallback={null}>
        <AskAmyModal />
        <MpesaMessagesModal />
      </Suspense>
    </>
  );
};

export default function App() {
  return (
    <AppProvider>
      <AndroidToastOverlay />
      <MainRouter />
    </AppProvider>
  );
}
