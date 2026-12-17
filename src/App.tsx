import React, { Suspense, lazy, useState, useEffect } from 'react';
import { AppProvider, useApp } from './context/AppContext';
import { AppShell } from './components/AppShell';
import { DerivCircleLoader } from './components/DerivLoadingModal';
import { AndroidToastOverlay } from './components/AndroidToastOverlay';
import { apiFetch, sanitizeUiError } from './lib/api';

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

const StandaloneQuantumLogin: React.FC = () => {
  const { loginWithToken, showToast } = useApp();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setErrMsg(null);
    try {
      const res = await apiFetch<{ user?: Record<string, unknown> }>('/api/auth/login', {
        method: 'POST',
        skipAuth: true,
        body: JSON.stringify({ email: email.trim(), password }),
      });
      if (!res?.user) {
        throw new Error('Authentication failed');
      }
      await loginWithToken('session');
      showToast('Signed in to DQI Analyser', 'success');
    } catch (err) {
      setErrMsg(sanitizeUiError(err, 'Invalid email or password'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0E14] text-white flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-xl bg-[#12161F] border border-[#222938] p-7 shadow-2xl space-y-6">
        <div className="flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-[#0F172A] border border-[#10B981]/40 shadow-[0_0_20px_rgba(16,185,129,0.25)] flex items-center justify-center shrink-0">
            <svg viewBox="0 0 36 36" className="w-6 h-6" fill="none" aria-hidden="true">
              <circle cx="18" cy="18" r="13" stroke="#10B981" strokeWidth="2" strokeDasharray="6 4" />
              <circle cx="18" cy="18" r="7" stroke="#38BDF8" strokeWidth="1.8" />
              <circle cx="18" cy="18" r="2.5" fill="#FACC15" />
            </svg>
          </div>
          <div>
            <h1 className="font-display text-xl font-bold leading-tight text-white">
              DQI Analyser
            </h1>
            <p className="text-xs text-[#94A3B8]">Automated Market Scanner</p>
          </div>
        </div>

        {errMsg && (
          <div className="rounded-lg bg-[#FF444F]/15 border border-[#FF444F]/40 px-3.5 py-2.5 text-xs text-[#FF6B74] font-semibold">
            {errMsg}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[#CBD5E1] mb-1.5">Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@example.com"
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#0D1118] border border-[#262E3F] text-sm text-white outline-none focus:border-[#10B981]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#CBD5E1] mb-1.5">Password</label>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter password"
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#0D1118] border border-[#262E3F] text-sm text-white outline-none focus:border-[#10B981]"
            />
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="w-full py-3 rounded-lg bg-[#E11D48] hover:bg-[#BE123C] text-white text-sm font-bold cursor-pointer disabled:opacity-60"
          >
            {submitting ? 'Signing in...' : 'Sign in'}
          </button>
        </form>
      </div>
    </div>
  );
};

const MainRouter: React.FC = () => {
  const { user, loadingAuth, activeTab, publicSettings, adminGateOpen, setAdminGateOpen } = useApp();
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
      <div className="min-h-screen w-full bg-[#FF444F] text-white flex items-center justify-center select-none p-6">
        <svg
          viewBox="0 0 140 50"
          className="w-[136px] sm:w-[152px] h-auto"
          fill="#FFFFFF"
          xmlns="http://www.w3.org/2000/svg"
          role="img"
          aria-label="deriv"
        >
          <g transform="translate(8, 0) skewX(-12)">
            {/* d */}
            <path
              fillRule="evenodd"
              d="M27.4 5H33V44H27.4V40.6C25.3 43.1 22.2 44.4 18.6 44.4C11.4 44.4 6.5 38.9 6.5 31.1C6.5 23.3 11.4 17.8 18.6 17.8C22.2 17.8 25.3 19.1 27.4 21.6V5ZM19.6 22.9C15.1 22.9 12.2 26.2 12.2 31.1C12.2 36 15.1 39.3 19.6 39.3C24.1 39.3 27.4 36.1 27.4 31.1C27.4 26.1 24.1 22.9 19.6 22.9Z"
            />
            {/* e */}
            <path
              fillRule="evenodd"
              d="M63.6 33H44.8C45.3 37.1 48.2 39.6 52.7 39.6C55.6 39.6 57.9 38.6 59.7 36.8L63.2 40.3C60.5 43.1 56.9 44.4 52.4 44.4C44.4 44.4 39.1 39 39.1 31.1C39.1 23.2 44.4 17.8 51.9 17.8C59.4 17.8 63.9 23.1 63.9 30.8C63.9 31.6 63.8 32.3 63.6 33ZM44.9 28.6H58.4C57.9 24.9 55.4 22.6 51.8 22.6C48.2 22.6 45.5 24.9 44.9 28.6Z"
            />
            {/* r */}
            <path d="M70 18.2H75.4V22C77.1 19.2 79.9 17.8 83.4 17.8C84.7 17.8 85.8 18 86.7 18.3L85.6 23.6C84.7 23.3 83.7 23.1 82.5 23.1C78.3 23.1 75.6 25.9 75.6 30.6V44H70V18.2Z" />
            {/* dotless i */}
            <rect x="91.5" y="18.2" width="5.6" height="25.8" rx="0.3" />
            {/* v */}
            <path d="M103.2 18.2H109.2L117 37.2L124.8 18.2H130.8L119.9 44H114.1L103.2 18.2Z" />
          </g>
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
    if (!user) {
      return <StandaloneQuantumLogin />;
    }

    return (
      <div className="min-h-screen bg-[#0B0E14] text-white flex flex-col">
        <Suspense fallback={<DerivCircleLoader />}>
          <AnalysisToolPage standalone />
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
