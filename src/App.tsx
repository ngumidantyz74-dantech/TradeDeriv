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
      const res = await apiFetch<{ token: string }>('/api/auth/login', {
        method: 'POST',
        skipAuth: true,
        body: JSON.stringify({ email: email.trim(), password }),
      });
      if (!res?.token) {
        throw new Error('Authentication failed');
      }
      await loginWithToken(res.token);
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
      <div className="min-h-screen w-full bg-[#FF444F] text-white flex items-center justify-center select-none">
        <span
          className="text-[46px] sm:text-[56px] font-bold italic tracking-[-0.03em] leading-none text-white"
          style={{ fontFamily: "'IBM Plex Sans', 'Ubuntu', sans-serif" }}
        >
          deriv
        </span>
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
