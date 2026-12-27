import React, { Suspense, lazy, useState, useEffect, useCallback, useRef } from 'react';
import { Laptop, KeyRound, ShieldCheck, Lock } from 'lucide-react';
import { AppProvider, useApp } from './context/AppContext';
import { AppShell } from './components/AppShell';
import { DerivCircleLoader } from './components/DerivLoadingModal';
import { AndroidToastOverlay } from './components/AndroidToastOverlay';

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

interface QuantumDeviceStatus {
  verified: boolean;
  device: {
    id: number;
    device_uid: string;
    device_name: string;
    device_type: string;
    platform: string;
    verification_status: string;
  } | null;
  authorizedOrigin?: string | null;
}

const StandaloneQuantumLogin: React.FC<{
  onAuthenticated: (deviceUid: string | null, billing?: any) => void;
  initialNotice?: { msg: string; type: 'ok' | 'err' } | null;
}> = ({ onAuthenticated, initialNotice = null }) => {
  const { loginWithToken, showToast } = useApp();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<{ msg: string; type: 'ok' | 'err' } | null>(initialNotice);

  const [deviceStatus, setDeviceStatus] = useState<QuantumDeviceStatus>({
    verified: false,
    device: null,
    authorizedOrigin: null,
  });
  const [enrollOpen, setEnrollOpen] = useState(false);
  const [enrollToken, setEnrollToken] = useState('');
  const [enrollLabel, setEnrollLabel] = useState('');
  const [enrollNeedsCreds, setEnrollNeedsCreds] = useState(false);
  const [enrollEmail, setEnrollEmail] = useState('');
  const [enrollPassword, setEnrollPassword] = useState('');
  const [enrollBusy, setEnrollBusy] = useState(false);

  const refreshDeviceStatus = useCallback(async () => {
    try {
      const resp = await fetch('/api/quantum/devices/status', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
      });
      if (!resp.ok) return;
      const data = (await resp.json().catch(() => null)) as QuantumDeviceStatus | null;
      if (data) {
        setDeviceStatus({
          verified: Boolean(data.verified),
          device: data.device || null,
          authorizedOrigin: data.authorizedOrigin || null,
        });
      }
    } catch {
      // keep default unverified state silently
    }
  }, []);

  useEffect(() => {
    refreshDeviceStatus();
  }, [refreshDeviceStatus]);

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
        if (data?.code === 'DEVICE_UNAUTHORIZED' || data?.code === 'DEVICE_REVOKED') {
          setEnrollOpen(true);
        }
        setNotice({ msg: data?.error || `Authentication failed (${resp.status})`, type: 'err' });
        return;
      }
      await loginWithToken('session');
      showToast('Signed in to DQI Analyser', 'success');
      onAuthenticated(data?.currentDevice?.device_uid || null, data?.quantumBilling || null);
    } catch {
      setNotice({ msg: 'Unable to reach authentication service. Try again.', type: 'err' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleEnrollDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    setEnrollBusy(true);
    setNotice(null);
    try {
      const payload: Record<string, string> = {
        enrollmentToken: enrollToken.trim(),
        deviceLabel: enrollLabel.trim(),
        platform: typeof navigator !== 'undefined' ? navigator.platform || 'web' : 'web',
      };
      if (enrollNeedsCreds || (enrollEmail.trim() && enrollPassword)) {
        payload.email = enrollEmail.trim();
        payload.password = enrollPassword;
      }
      const resp = await fetch('/api/quantum/devices/enroll', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify(payload),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        if (data?.code === 'REENROLL_CREDENTIALS_REQUIRED') {
          setEnrollNeedsCreds(true);
        }
        setNotice({ msg: data?.error || `Enrollment failed (${resp.status})`, type: 'err' });
        return;
      }
      setEnrollToken('');
      setEnrollLabel('');
      setEnrollEmail('');
      setEnrollPassword('');
      setEnrollNeedsCreds(false);
      setEnrollOpen(false);
      await refreshDeviceStatus();
      setNotice({
        msg: `Device ${data?.device?.device_uid || ''} cryptographically enrolled. You may now sign in.`,
        type: 'ok',
      });
    } catch {
      setNotice({ msg: 'Unable to complete device enrollment. Try again.', type: 'err' });
    } finally {
      setEnrollBusy(false);
    }
  };

  const verifiedOrigin =
    deviceStatus.authorizedOrigin || (typeof window !== 'undefined' ? window.location.host : '');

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
              <p className="text-xs text-[#94A3B8]">Device-Bound Security Gateway</p>
            </div>
          </div>
          <span
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[10px] font-bold shrink-0 ${
              deviceStatus.verified
                ? 'bg-[#00A878]/15 border-[#00A878]/30 text-[#34D399]'
                : 'bg-amber-500/15 border-amber-500/30 text-amber-300'
            }`}
          >
            <Lock className="w-3 h-3" /> {deviceStatus.verified ? 'Verified' : 'Unverified'}
          </span>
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

        <div className="px-3 py-2.5 rounded-xl bg-[#0D1118] border border-[#262E3F] flex items-center justify-between gap-2 text-[11px]">
          <div className="flex items-center gap-2 min-w-0">
            <Laptop
              className={`w-3.5 h-3.5 shrink-0 ${
                deviceStatus.verified ? 'text-[#00A878]' : 'text-amber-400'
              }`}
            />
            <span className="truncate text-[#CBD5E1] font-semibold">
              {deviceStatus.verified ? 'Verified' : 'Unverified'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setEnrollOpen((v) => !v)}
            className="text-[11px] font-bold text-[#FF444F] hover:underline shrink-0 cursor-pointer"
          >
            {enrollOpen ? 'Hide' : deviceStatus.verified ? 'Re-Enroll' : 'Enroll Device'}
          </button>
        </div>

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

        {enrollOpen && (
          <form
            onSubmit={handleEnrollDevice}
            autoComplete="off"
            className="pt-4 border-t border-[#222938] space-y-3 text-xs"
          >
            <div className="flex items-center gap-2 font-bold text-[#E2E8F0]">
              <KeyRound className="w-4 h-4 text-[#00A878]" />
              <span>Device Verification / Enrollment</span>
            </div>
            <p className="text-[11px] text-[#94A3B8]">
              Enter your one-time enrollment token to verify and bind this browser.
            </p>
            <input
              type="text"
              required
              autoComplete="off"
              spellCheck={false}
              placeholder="One-time token (tdv_enr_...)"
              value={enrollToken}
              onChange={(e) => setEnrollToken(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-[#0D1118] border border-[#262E3F] text-white font-mono-num outline-none focus:border-[#10B981]"
            />
            <input
              type="text"
              autoComplete="off"
              placeholder="Device Label (e.g. Quantum Ops Chrome)"
              value={enrollLabel}
              onChange={(e) => setEnrollLabel(e.target.value)}
              className="w-full px-3 py-2 rounded-xl bg-[#0D1118] border border-[#262E3F] text-white outline-none focus:border-[#10B981]"
            />
            {enrollNeedsCreds && (
              <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 space-y-2">
                <p className="text-[11px] text-amber-300 font-semibold">
                  Device replacement requires account email &amp; password verification:
                </p>
                <input
                  type="email"
                  required
                  autoComplete="off"
                  placeholder="Account Email"
                  value={enrollEmail}
                  onChange={(e) => setEnrollEmail(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-lg bg-[#0D1118] border border-[#262E3F] text-white"
                />
                <input
                  type="password"
                  required
                  autoComplete="new-password"
                  placeholder="Account Password"
                  value={enrollPassword}
                  onChange={(e) => setEnrollPassword(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-lg bg-[#0D1118] border border-[#262E3F] text-white"
                />
              </div>
            )}
            <button
              type="submit"
              disabled={enrollBusy}
              className="w-full py-2.5 rounded-full bg-[#00A878] hover:bg-[#00966B] text-white font-bold cursor-pointer disabled:opacity-60 transition-colors"
            >
              {enrollBusy ? 'Verifying Credential...' : 'Verify & Enroll This Device'}
            </button>
          </form>
        )}
      </div>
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
          onAuthenticated={(_uid, billing) => {
            setQuantumNotice(null);
            if (billing) setQuantumBilling(billing);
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
            onQuantumLogout={() => {
              setQuantumBilling(null);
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
