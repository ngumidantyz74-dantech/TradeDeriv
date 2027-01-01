import React, { useState, useEffect, useCallback } from 'react';
import {
  Cpu,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Plus,
  KeyRound,
  Copy,
  Check,
  Edit3,
  Laptop,
  Activity,
  History,
  UserPlus,
  X,
  StopCircle,
  Clock,
  Sparkles,
  DollarSign,
  Mail,
  Snowflake,
  Ban,
  CheckCircle2,
  Palette,
  LayoutPanelLeft,
  Users,
} from 'lucide-react';
import { BulkDeleteBar } from './BulkDeleteBar';
import { AdminQuantumUsersPanel } from './AdminQuantumUsersPanel';
import {
  QUANTUM_THEMES,
  QUANTUM_ALIGNMENT_OPTIONS,
  QUANTUM_DENSITY_OPTIONS,
  QUANTUM_PANEL_ORDER_OPTIONS,
  QUANTUM_ACCENT_SWATCHES,
  QUANTUM_APPEARANCE_PRESETS,
  normalizeQuantumUiConfig,
  type QuantumUiConfig,
  type QuantumUiThemeId,
  type QuantumUiAlignment,
  type QuantumUiDensity,
  type QuantumUiPanelOrder,
} from '../lib/quantumTheme';

interface AdminQuantumTabProps {
  adminFetch: <T = any>(path: string, options?: RequestInit) => Promise<T>;
  flash: (msg: string, type?: 'ok' | 'err') => void;
}

type QuantumSubTab =
  | 'overview'
  | 'users'
  | 'billing'
  | 'appearance'
  | 'sessions'
  | 'predictions'
  | 'analysis'
  | 'devices'
  | 'attempts';

interface QuantumOverview {
  generatedAt?: string;
  cached?: boolean;
  kpis: {
    activeSessions: number;
    revokedSessions: number;
    verifiedDevices: number;
    pendingDevices: number;
    assignedOperators: number;
    activePredictions: number;
    totalPredictions: number;
    activeAnalysisSessions: number;
    failedLogins24h: number;
    successfulLogins24h: number;
  };
}

interface QuantumBillingSummary {
  totalAccounts: number;
  paidAccounts: number;
  unpaidAccounts: number;
  frozenAccounts: number;
  suspendedAccounts: number;
  totalPaidUsd: number;
  totalDueUsd: number;
}

interface QuantumBillingAccount {
  id: number;
  email: string;
  full_name: string;
  role: string;
  status: string;
  quantum_fee_paid: number;
  monthly_fee_usd: number;
  balance_due_usd: number;
  quantum_status: 'active' | 'frozen' | 'suspended';
  quantum_suspended: boolean;
  scanning_frozen: boolean;
  last_login_at: string | null;
}

interface QuantumSessionRow {
  id: number;
  session_jti: string;
  user_id: number;
  device_id: number | null;
  ip_address: string;
  user_agent: string;
  status: string;
  expires_at: string;
  revoked_at: string | null;
  revoke_reason: string | null;
  created_at: string;
  user_email: string;
  user_name: string;
  user_role: string;
  device_uid: string | null;
  device_name: string | null;
}

interface QuantumPredictionRow {
  prediction_id: string;
  user_id: number;
  user_email: string;
  instrument: string;
  contract_type: string;
  predicted_condition: string;
  barrier: string;
  duration: number;
  duration_unit: string;
  stake: number;
  probability: number;
  loss_risk_score: number;
  validity_status: string;
  executed_count: number;
  rationale: string;
  generated_at: string;
  expires_at: string;
}

interface AnalysisSessionRow {
  id: number;
  user_id: number;
  user_email: string;
  symbol: string;
  contract_type: string;
  status: string;
  active_prediction_id: string | null;
  started_at: string;
  stopped_at: string | null;
}

interface QuantumDeviceRow {
  id: number;
  device_uid: string;
  device_name: string;
  device_type: string;
  platform: string;
  verification_status: string;
  is_active: boolean;
  enrolled_at: string | null;
  last_seen_at: string | null;
  last_ip: string | null;
  revoked_at: string | null;
  revoked_reason: string | null;
  assignedOperators: Array<{
    user_id: number;
    email: string;
    full_name: string;
    role: string;
    source: 'quantum' | 'admin';
  }>;
}

interface SimpleUser {
  id: number;
  email: string;
  full_name: string;
  role: string;
}

interface LoginAttemptRow {
  id: number;
  email: string;
  ip_address: string;
  success: boolean;
  reason: string;
  created_at: string;
}

const CONTRACT_TYPES = [
  'DIGITMATCH',
  'DIGITDIFF',
  'DIGITOVER',
  'DIGITUNDER',
  'DIGITEVEN',
  'DIGITODD',
  'CALL',
  'PUT',
  'HIGHER',
  'LOWER',
  'ACCU',
  'MULTUP',
  'MULTDOWN',
];

function fmtDate(ts?: string | null): string {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function StatusBadge({ status }: { status: string }) {
  const s = String(status || '').toUpperCase();
  const cls =
    s === 'ACTIVE' || s === 'VERIFIED' || s === 'VALID' || s === 'SUCCESS' || s === 'PAID'
      ? 'bg-emerald-50 text-[#00A878] border-emerald-200 dark:bg-[#00A878]/15 dark:text-[#34D399] dark:border-[#00A878]/30'
      : s === 'REVOKED' || s === 'BLOCKED' || s === 'STOPPED' || s === 'SUSPENDED'
        ? 'bg-rose-50 text-[#FF444F] border-rose-200 dark:bg-[#FF444F]/15 dark:text-[#FF6B74] dark:border-[#FF444F]/30'
        : s === 'FROZEN' || s === 'PENDING_ENROLLMENT' || s === 'RE_ENROLLMENT_REQUIRED'
          ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30'
          : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-white/[0.06] dark:text-slate-300 dark:border-white/[0.1]';
  return (
    <span className={`inline-flex px-2 py-0.5 rounded-md border text-[10px] font-bold uppercase ${cls}`}>
      {status.replace(/_/g, ' ')}
    </span>
  );
}

function toggleId<T extends string | number>(list: T[], id: T): T[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

export const AdminQuantumTab: React.FC<AdminQuantumTabProps> = ({ adminFetch, flash }) => {
  const [subTab, setSubTab] = useState<QuantumSubTab>('overview');
  const [busy, setBusy] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);

  // Overview state
  const [overview, setOverview] = useState<QuantumOverview | null>(null);
  const [confirmAction, setConfirmAction] = useState<string | null>(null);

  // Billing ($20 USD) state
  const [billingSummary, setBillingSummary] = useState<QuantumBillingSummary | null>(null);
  const [billingAccounts, setBillingAccounts] = useState<QuantumBillingAccount[]>([]);
  const [billingFilter, setBillingFilter] = useState<'all' | 'unpaid' | 'paid' | 'frozen' | 'suspended'>('all');
  const [billingSearch, setBillingSearch] = useState('');
  const [paidDrafts, setPaidDrafts] = useState<Record<number, string>>({});
  const [selectedBillingIds, setSelectedBillingIds] = useState<number[]>([]);

  // Per-account Theme & Alignment state (Super Admin ONLY)
  const [appearanceAccounts, setAppearanceAccounts] = useState<Array<{
    id: number;
    email: string;
    full_name: string;
    role: string;
    status: string;
    last_login_at: string | null;
    quantumUiConfig: QuantumUiConfig;
  }>>([]);
  const [appearanceSearch, setAppearanceSearch] = useState('');
  const [appearanceDrafts, setAppearanceDrafts] = useState<Record<number, QuantumUiConfig>>({});
  const [savingAppearanceId, setSavingAppearanceId] = useState<number | null>(null);

  // Sessions state
  const [sessions, setSessions] = useState<QuantumSessionRow[]>([]);
  const [sessionFilter, setSessionFilter] = useState<'all' | 'active' | 'revoked' | 'expired'>('all');
  const [sessionSearch, setSessionSearch] = useState('');
  const [selectedSessionJtis, setSelectedSessionJtis] = useState<string[]>([]);

  // Predictions CRUD state
  const [predictions, setPredictions] = useState<QuantumPredictionRow[]>([]);
  const [predFilter, setPredFilter] = useState('ALL');
  const [predSearch, setPredSearch] = useState('');
  const [selectedPredIds, setSelectedPredIds] = useState<string[]>([]);
  const [createPredOpen, setCreatePredOpen] = useState(false);
  const [newPred, setNewPred] = useState({
    instrument: '1HZ100V',
    contractType: 'DIGITMATCH',
    barrier: '0',
    duration: 1,
    durationUnit: 't',
    stake: 1,
    probability: 80,
    validitySeconds: 180,
    rationale: 'Created by Super Admin via Quantum Monitor',
    userId: '',
  });
  const [editingPred, setEditingPred] = useState<QuantumPredictionRow | null>(null);
  const [editPredForm, setEditPredForm] = useState({
    validityStatus: 'VALID',
    barrier: '0',
    stake: 1,
    duration: 1,
    probability: 80,
    rationale: '',
  });

  // Analysis Sessions state
  const [analysisSessions, setAnalysisSessions] = useState<AnalysisSessionRow[]>([]);
  const [analysisFilter, setAnalysisFilter] = useState('ALL');
  const [selectedAnalysisIds, setSelectedAnalysisIds] = useState<number[]>([]);

  // Devices & Operators state
  const [devices, setDevices] = useState<QuantumDeviceRow[]>([]);
  const [usersList, setUsersList] = useState<SimpleUser[]>([]);
  const [selectedDeviceIds, setSelectedDeviceIds] = useState<number[]>([]);
  const [newDevName, setNewDevName] = useState('');
  const [newDevType, setNewDevType] = useState<'browser' | 'desktop' | 'mobile' | 'terminal'>('browser');
  const [newDevUserId, setNewDevUserId] = useState('');
  const [issuedToken, setIssuedToken] = useState<{ deviceUid: string; token: string } | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);
  const [assignPick, setAssignPick] = useState<Record<number, string>>({});

  // Login Attempts state
  const [attempts, setAttempts] = useState<LoginAttemptRow[]>([]);
  const [selectedAttemptIds, setSelectedAttemptIds] = useState<number[]>([]);

  const loadOverview = useCallback(async () => {
    setBusy(true);
    try {
      const data = await adminFetch<QuantumOverview>('/api/admin/quantum/overview', { cache: 'no-store' });
      setOverview(data);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to load Quantum overview', 'err');
    } finally {
      setBusy(false);
    }
  }, [adminFetch, flash]);

  const loadBilling = useCallback(async () => {
    setBusy(true);
    try {
      const qs = new URLSearchParams({
        filter: billingFilter,
        limit: '150',
        ...(billingSearch.trim() ? { search: billingSearch.trim() } : {}),
      });
      const data = await adminFetch<{
        summary: QuantumBillingSummary;
        accounts: QuantumBillingAccount[];
      }>(`/api/admin/quantum/billing?${qs.toString()}`, { cache: 'no-store' });
      setBillingSummary(data.summary || null);
      setBillingAccounts(data.accounts || []);
      const drafts: Record<number, string> = {};
      for (const a of data.accounts || []) drafts[a.id] = String(Number(a.quantum_fee_paid || 0).toFixed(2));
      setPaidDrafts(drafts);
      setSelectedBillingIds([]);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to load Quantum billing', 'err');
    } finally {
      setBusy(false);
    }
  }, [adminFetch, flash, billingFilter, billingSearch]);

  const loadSessions = useCallback(async () => {
    setBusy(true);
    try {
      const qs = new URLSearchParams({
        status: sessionFilter,
        limit: '50',
        ...(sessionSearch.trim() ? { search: sessionSearch.trim() } : {}),
      });
      const data = await adminFetch<{ sessions: QuantumSessionRow[] }>(
        `/api/admin/quantum/sessions?${qs.toString()}`,
        { cache: 'no-store' }
      );
      setSessions(data.sessions || []);
      setSelectedSessionJtis([]);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to load Quantum sessions', 'err');
    } finally {
      setBusy(false);
    }
  }, [adminFetch, flash, sessionFilter, sessionSearch]);

  const loadPredictions = useCallback(async () => {
    setBusy(true);
    try {
      const qs = new URLSearchParams({
        status: predFilter,
        limit: '60',
        ...(predSearch.trim() ? { search: predSearch.trim() } : {}),
      });
      const data = await adminFetch<{ predictions: QuantumPredictionRow[] }>(
        `/api/admin/quantum/predictions?${qs.toString()}`,
        { cache: 'no-store' }
      );
      setPredictions(data.predictions || []);
      setSelectedPredIds([]);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to load Quantum predictions', 'err');
    } finally {
      setBusy(false);
    }
  }, [adminFetch, flash, predFilter, predSearch]);

  const loadAnalysisSessions = useCallback(async () => {
    setBusy(true);
    try {
      const qs = new URLSearchParams({ status: analysisFilter, limit: '60' });
      const data = await adminFetch<{ sessions: AnalysisSessionRow[] }>(
        `/api/admin/quantum/analysis-sessions?${qs.toString()}`,
        { cache: 'no-store' }
      );
      setAnalysisSessions(data.sessions || []);
      setSelectedAnalysisIds([]);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to load analysis sessions', 'err');
    } finally {
      setBusy(false);
    }
  }, [adminFetch, flash, analysisFilter]);

  const loadDevices = useCallback(async () => {
    setBusy(true);
    try {
      const data = await adminFetch<{ devices: QuantumDeviceRow[]; users: SimpleUser[] }>(
        '/api/admin/quantum/devices',
        { cache: 'no-store' }
      );
      setDevices(data.devices || []);
      setUsersList(data.users || []);
      setSelectedDeviceIds([]);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to load Quantum devices', 'err');
    } finally {
      setBusy(false);
    }
  }, [adminFetch, flash]);

  const loadAttempts = useCallback(async () => {
    setBusy(true);
    try {
      const data = await adminFetch<{ attempts: LoginAttemptRow[] }>(
        '/api/admin/quantum/login-attempts?limit=80',
        { cache: 'no-store' }
      );
      setAttempts(data.attempts || []);
      setSelectedAttemptIds([]);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to load login attempts', 'err');
    } finally {
      setBusy(false);
    }
  }, [adminFetch, flash]);

  const loadAppearance = useCallback(async () => {
    setBusy(true);
    try {
      const qs = appearanceSearch.trim() ? `?search=${encodeURIComponent(appearanceSearch.trim())}` : '';
      const data = await adminFetch<{
        accounts: Array<{
          id: number;
          email: string;
          full_name: string;
          role: string;
          status: string;
          last_login_at: string | null;
          quantumUiConfig: QuantumUiConfig;
        }>;
      }>(`/api/admin/quantum/appearance${qs}`);
      const list = (data.accounts || []).map((acc) => ({
        ...acc,
        quantumUiConfig: normalizeQuantumUiConfig(acc.quantumUiConfig),
      }));
      setAppearanceAccounts(list);
      const nextDrafts: Record<number, QuantumUiConfig> = {};
      for (const acc of list) {
        nextDrafts[acc.id] = acc.quantumUiConfig;
      }
      setAppearanceDrafts(nextDrafts);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to load account appearances', 'err');
    } finally {
      setBusy(false);
    }
  }, [adminFetch, appearanceSearch, flash]);

  const handleSaveAppearance = async (userId: number, override?: QuantumUiConfig) => {
    const cfg = normalizeQuantumUiConfig(override || appearanceDrafts[userId]);
    setSavingAppearanceId(userId);
    try {
      const res = await adminFetch<{ ok: boolean; email: string; quantumUiConfig: QuantumUiConfig }>(
        `/api/admin/quantum/appearance/${userId}`,
        {
          method: 'PATCH',
          body: JSON.stringify(cfg),
        }
      );
      const saved = normalizeQuantumUiConfig(res.quantumUiConfig || cfg);
      setAppearanceDrafts((prev) => ({ ...prev, [userId]: saved }));
      setAppearanceAccounts((prev) =>
        prev.map((a) => (a.id === userId ? { ...a, quantumUiConfig: saved } : a))
      );
      flash(`Updated Quantum theme & layout for ${res.email || `account #${userId}`}.`);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to save theme & layout', 'err');
    } finally {
      setSavingAppearanceId(null);
    }
  };

  // Lazy-load ONLY active sub-tab (no background polling loop)
  useEffect(() => {
    setConfirmAction(null);
    if (subTab === 'overview') void loadOverview();
    else if (subTab === 'billing') void loadBilling();
    else if (subTab === 'appearance') void loadAppearance();
    else if (subTab === 'sessions') void loadSessions();
    else if (subTab === 'predictions') void loadPredictions();
    else if (subTab === 'analysis') void loadAnalysisSessions();
    else if (subTab === 'devices') void loadDevices();
    else if (subTab === 'attempts') void loadAttempts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subTab]);

  const refreshActiveSubTab = () => {
    if (subTab === 'overview') void loadOverview();
    else if (subTab === 'billing') void loadBilling();
    else if (subTab === 'appearance') void loadAppearance();
    else if (subTab === 'sessions') void loadSessions();
    else if (subTab === 'predictions') void loadPredictions();
    else if (subTab === 'analysis') void loadAnalysisSessions();
    else if (subTab === 'devices') void loadDevices();
    else if (subTab === 'attempts') void loadAttempts();
  };

  // Billing handlers ($20 USD)
  const handleUpdateBilling = async (
    userId: number,
    payload: { quantumFeePaid?: string | number; quantumStatus?: string; quantumSuspended?: boolean; sendAlert?: boolean },
    successMsg: string
  ) => {
    try {
      const res = await adminFetch<{ emailSent?: boolean }>(`/api/admin/quantum/billing/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      flash(res.emailSent ? `${successMsg} Payment email sent.` : successMsg);
      void loadBilling();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Billing update failed', 'err');
    }
  };

  const handleSendBillingAlert = async (acct: QuantumBillingAccount) => {
    try {
      const res = await adminFetch<{ sent?: boolean }>(`/api/admin/quantum/billing/${acct.id}/alert`, {
        method: 'POST',
        body: JSON.stringify({ type: acct.quantum_status === 'suspended' ? 'suspended' : 'frozen' }),
      });
      flash(res.sent ? `Payment alert emailed to ${acct.email}.` : 'Alert queued (email service unavailable).');
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Email alert failed', 'err');
    }
  };

  const handleBulkBilling = async (quantumStatus: 'active' | 'frozen' | 'suspended', sendAlerts: boolean) => {
    if (selectedBillingIds.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await adminFetch<{ updatedCount: number; emailedCount: number }>(
        '/api/admin/quantum/billing/bulk-update',
        {
          method: 'POST',
          body: JSON.stringify({ userIds: selectedBillingIds, quantumStatus, sendAlerts }),
        }
      );
      flash(
        `Updated ${res.updatedCount} account(s) to ${quantumStatus}${
          res.emailedCount > 0 ? ` and sent ${res.emailedCount} email alert(s).` : '.'
        }`
      );
      void loadBilling();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Bulk billing update failed', 'err');
    } finally {
      setBulkBusy(false);
    }
  };

  // Permanent bulk delete helper
  const runBulkDelete = async (
    endpoint: string,
    ids: Array<string | number>,
    label: string,
    reload: () => Promise<void>
  ) => {
    if (ids.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await adminFetch<{ deletedCount: number }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({ ids }),
      });
      flash(`Permanently deleted ${res.deletedCount} ${label}(s) from database.`);
      await reload();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Bulk delete failed', 'err');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleRevokeAll = async (includeGlobal: boolean) => {
    setBusy(true);
    setConfirmAction(null);
    try {
      const res = await adminFetch<{ revokedQuantumCount: number; globalEpochBumped: boolean }>(
        '/api/admin/quantum/sessions/revoke-all',
        {
          method: 'POST',
          body: JSON.stringify({ includeMainSiteAndAdmin: includeGlobal }),
        }
      );
      flash(
        includeGlobal
          ? `Global reset complete. ${res.revokedQuantumCount} Quantum session(s) revoked; all users must sign in afresh.`
          : `Revoked ${res.revokedQuantumCount} active Quantum session(s).`
      );
      void loadOverview();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to revoke sessions', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handlePrune = async () => {
    setBusy(true);
    try {
      const res = await adminFetch<{ prunedRows: number }>('/api/admin/quantum/maintenance/prune', {
        method: 'POST',
      });
      flash(`Pruned ${res.prunedRows || 0} stale operational record(s).`);
      void loadOverview();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Prune failed', 'err');
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeSession = async (jti: string) => {
    try {
      await adminFetch(`/api/admin/quantum/sessions/${encodeURIComponent(jti)}/revoke`, { method: 'POST' });
      flash('Quantum session revoked.');
      void loadSessions();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Revoke failed', 'err');
    }
  };

  const handleCreatePrediction = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await adminFetch('/api/admin/quantum/predictions', {
        method: 'POST',
        body: JSON.stringify({
          ...newPred,
          userId: newPred.userId ? Number(newPred.userId) : undefined,
          duration: Number(newPred.duration),
          stake: Number(newPred.stake),
          probability: Number(newPred.probability),
          validitySeconds: Number(newPred.validitySeconds),
        }),
      });
      flash('Quantum prediction created.');
      setCreatePredOpen(false);
      void loadPredictions();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Create prediction failed', 'err');
    }
  };

  const handleSavePredictionEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPred) return;
    try {
      await adminFetch(`/api/admin/quantum/predictions/${encodeURIComponent(editingPred.prediction_id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          validityStatus: editPredForm.validityStatus,
          barrier: editPredForm.barrier,
          stake: Number(editPredForm.stake),
          duration: Number(editPredForm.duration),
          probability: Number(editPredForm.probability),
          rationale: editPredForm.rationale,
        }),
      });
      flash(`Updated ${editingPred.prediction_id}.`);
      setEditingPred(null);
      void loadPredictions();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Update failed', 'err');
    }
  };

  const handleDeletePrediction = async (predictionId: string) => {
    setConfirmAction(null);
    try {
      await adminFetch(`/api/admin/quantum/predictions/${encodeURIComponent(predictionId)}`, {
        method: 'DELETE',
      });
      flash(`Deleted prediction ${predictionId}.`);
      void loadPredictions();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Delete failed', 'err');
    }
  };

  const handleUpdateAnalysisSession = async (id: number, status: string) => {
    try {
      await adminFetch(`/api/admin/quantum/analysis-sessions/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      flash(`Analysis session #${id} marked ${status}.`);
      void loadAnalysisSessions();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Update failed', 'err');
    }
  };

  const handleDeleteAnalysisSession = async (id: number) => {
    setConfirmAction(null);
    try {
      await adminFetch(`/api/admin/quantum/analysis-sessions/${id}`, { method: 'DELETE' });
      flash(`Analysis session #${id} deleted.`);
      void loadAnalysisSessions();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Delete failed', 'err');
    }
  };

  const handleRegisterDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDevName.trim()) return;
    try {
      const res = await adminFetch<{ device: { device_uid: string }; enrollmentToken: string }>(
        '/api/admin/quantum/devices',
        {
          method: 'POST',
          body: JSON.stringify({
            deviceName: newDevName.trim(),
            deviceType: newDevType,
            platform: 'web',
            assignUserId: newDevUserId ? Number(newDevUserId) : undefined,
          }),
        }
      );
      setIssuedToken({ deviceUid: res.device.device_uid, token: res.enrollmentToken });
      setCopiedToken(false);
      setNewDevName('');
      setNewDevUserId('');
      flash(`Registered device ${res.device.device_uid}. Copy the one-time enrollment token now.`);
      void loadDevices();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Register device failed', 'err');
    }
  };

  const handleReissueToken = async (dev: QuantumDeviceRow) => {
    try {
      const res = await adminFetch<{ enrollmentToken: string; isReplacement: boolean }>(
        `/api/admin/quantum/devices/${dev.id}/enrollment-token`,
        { method: 'POST' }
      );
      setIssuedToken({ deviceUid: dev.device_uid, token: res.enrollmentToken });
      setCopiedToken(false);
      flash(`New ${res.isReplacement ? 're-enrollment' : 'enrollment'} token issued for ${dev.device_uid}.`);
      void loadDevices();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Token issue failed', 'err');
    }
  };

  const handleAssignOperator = async (deviceId: number) => {
    const uid = assignPick[deviceId];
    if (!uid) return;
    try {
      await adminFetch(`/api/admin/quantum/devices/${deviceId}/assign`, {
        method: 'POST',
        body: JSON.stringify({ userId: Number(uid) }),
      });
      flash('Operator assigned to device.');
      setAssignPick((prev) => ({ ...prev, [deviceId]: '' }));
      void loadDevices();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Assignment failed', 'err');
    }
  };

  const handleUnassignOperator = async (deviceId: number, userId: number) => {
    try {
      await adminFetch(`/api/admin/quantum/devices/${deviceId}/assign/${userId}`, {
        method: 'DELETE',
      });
      flash('Operator removed from device.');
      void loadDevices();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Remove assignment failed', 'err');
    }
  };

  const handleRevokeDevice = async (dev: QuantumDeviceRow) => {
    setConfirmAction(null);
    try {
      await adminFetch(`/api/admin/quantum/devices/${dev.id}/revoke`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'revoked_by_super_admin_quantum' }),
      });
      flash(`Device ${dev.device_uid} revoked and active sessions terminated.`);
      void loadDevices();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Revoke device failed', 'err');
    }
  };

  const copyToken = async () => {
    if (!issuedToken) return;
    try {
      await navigator.clipboard.writeText(issuedToken.token);
      setCopiedToken(true);
      flash('Enrollment token copied to clipboard.');
    } catch {
      flash('Unable to copy automatically. Select and copy manually.', 'err');
    }
  };

  const subTabs: Array<{ id: QuantumSubTab; label: string; icon: React.ComponentType<any> }> = [
    { id: 'overview', label: 'Overview', icon: Cpu },
    { id: 'users', label: 'Users CRUD', icon: Users },
    { id: 'billing', label: 'Billing ($20)', icon: DollarSign },
    { id: 'appearance', label: 'Themes & Layout', icon: Palette },
    { id: 'sessions', label: 'Active Sessions', icon: ShieldAlert },
    { id: 'predictions', label: 'Predictions CRUD', icon: Sparkles },
    { id: 'analysis', label: 'Analysis Runs', icon: Activity },
    { id: 'devices', label: 'Devices & Operators', icon: Laptop },
    { id: 'attempts', label: 'Login Attempts', icon: History },
  ];

  const k = overview?.kpis;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Cpu className="w-4 h-4 text-[#FF444F]" />
            Quantum Analyser Control, Billing ($20) &amp; Security
          </h2>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Device-bound login monitoring, separate $20 USD billing with freeze/suspend email alerts, full CRUD, and permanent bulk delete.
          </p>
        </div>
        <button
          type="button"
          onClick={refreshActiveSubTab}
          disabled={busy}
          className="px-3.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 dark:border-white/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Sub-tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {subTabs.map((t) => {
          const Icon = t.icon;
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                active
                  ? 'bg-[#FF444F] text-white shadow-xs'
                  : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100 dark:bg-[#161A23] dark:border-[#262C3A] dark:text-slate-300 dark:hover:bg-white/[0.06]'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* 1. OVERVIEW */}
      {subTab === 'users' && (
        <AdminQuantumUsersPanel adminFetch={adminFetch} flash={flash} />
      )}

      {subTab === 'overview' && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            {[
              { label: 'Active Sessions', value: k?.activeSessions ?? '—' },
              { label: 'Revoked Sessions', value: k?.revokedSessions ?? '—' },
              { label: 'Verified Devices', value: k?.verifiedDevices ?? '—' },
              { label: 'Pending Enroll', value: k?.pendingDevices ?? '—' },
              { label: 'Assigned Operators', value: k?.assignedOperators ?? '—' },
              { label: 'Active Predictions', value: k?.activePredictions ?? '—' },
              { label: 'Total Predictions', value: k?.totalPredictions ?? '—' },
              { label: 'Active Runs', value: k?.activeAnalysisSessions ?? '—' },
              { label: 'Logins OK (24h)', value: k?.successfulLogins24h ?? '—' },
              { label: 'Logins Failed (24h)', value: k?.failedLogins24h ?? '—' },
            ].map((card) => (
              <div
                key={card.label}
                className="p-3.5 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A]"
              >
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{card.label}</p>
                <p className="text-lg font-bold font-mono-num text-slate-900 dark:text-white mt-1">{card.value}</p>
              </div>
            ))}
          </div>

          <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] space-y-3">
            <h3 className="font-display text-xs font-bold uppercase tracking-wide text-slate-700 dark:text-slate-200">
              Security &amp; Database Maintenance Actions
            </h3>
            <div className="flex flex-wrap items-center gap-2.5">
              {confirmAction === 'revoke-quantum' ? (
                <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-rose-50 border border-rose-200 dark:bg-[#FF444F]/15 dark:border-[#FF444F]/40">
                  <span className="text-xs font-semibold text-[#FF444F]">Revoke all Quantum sessions?</span>
                  <button
                    type="button"
                    onClick={() => void handleRevokeAll(false)}
                    className="px-2.5 py-1 rounded-lg bg-[#FF444F] text-white text-[11px] font-bold cursor-pointer"
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmAction(null)}
                    className="px-2 py-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmAction('revoke-quantum')}
                  className="px-3.5 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-[#FF444F] border border-rose-200 dark:bg-[#FF444F]/10 dark:border-[#FF444F]/30 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <ShieldAlert className="w-3.5 h-3.5" />
                  Revoke All Quantum Sessions
                </button>
              )}

              {confirmAction === 'revoke-global' ? (
                <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-rose-100 border border-rose-300 dark:bg-[#FF444F]/20 dark:border-[#FF444F]/50">
                  <span className="text-xs font-semibold text-rose-800 dark:text-[#FF6B74]">
                    Sign out ALL users (Quantum + Admin + Main)?
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleRevokeAll(true)}
                    className="px-2.5 py-1 rounded-lg bg-[#FF444F] text-white text-[11px] font-bold cursor-pointer"
                  >
                    Confirm Reset
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmAction(null)}
                    className="px-2 py-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmAction('revoke-global')}
                  className="px-3.5 py-2 rounded-xl bg-[#FF444F] hover:bg-[#E63946] text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <ShieldAlert className="w-3.5 h-3.5" />
                  Global Session Reset
                </button>
              )}

              <button
                type="button"
                onClick={() => void handlePrune()}
                disabled={busy}
                className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:border-white/[0.08] dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Prune Stale Data
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2. SEPARATE BILLING ($20 USD / MONTH) */}
      {subTab === 'billing' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
            {[
              { label: 'Monthly Fee', value: '$20.00' },
              { label: 'Collected USD', value: `$${Number(billingSummary?.totalPaidUsd || 0).toFixed(2)}` },
              { label: 'Balance Due USD', value: `$${Number(billingSummary?.totalDueUsd || 0).toFixed(2)}` },
              { label: 'Paid ($20+)', value: billingSummary?.paidAccounts ?? 0 },
              { label: 'Frozen Scan', value: billingSummary?.frozenAccounts ?? 0 },
              { label: 'Suspended', value: billingSummary?.suspendedAccounts ?? 0 },
            ].map((card) => (
              <div
                key={card.label}
                className="p-3.5 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A]"
              >
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{card.label}</p>
                <p className="text-base font-bold font-mono-num text-slate-900 dark:text-white mt-1">{card.value}</p>
              </div>
            ))}
          </div>

          <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={billingFilter}
                  onChange={(e) => setBillingFilter(e.target.value as any)}
                  className="px-3 py-1.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] text-xs font-semibold"
                >
                  <option value="all">All Accounts</option>
                  <option value="unpaid">Unpaid (&lt; $20)</option>
                  <option value="paid">Paid ($20+)</option>
                  <option value="frozen">Scanning Frozen</option>
                  <option value="suspended">Suspended</option>
                </select>
                <input
                  type="text"
                  placeholder="Search email or name..."
                  value={billingSearch}
                  onChange={(e) => setBillingSearch(e.target.value)}
                  className="px-3 py-1.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] text-xs min-w-[210px]"
                />
                <button
                  type="button"
                  onClick={() => void loadBilling()}
                  className="px-3 py-1.5 rounded-xl bg-[#FF444F] text-white text-xs font-bold cursor-pointer"
                >
                  Filter
                </button>
              </div>
              <span className="text-[11px] text-slate-500">
                Separate from the $50 main-site subscription. Uses DAN74TECH email reminders.
              </span>
            </div>

            {selectedBillingIds.length > 0 && (
              <div className="px-3.5 py-2 rounded-xl bg-amber-50 border border-amber-200 dark:bg-amber-500/10 dark:border-amber-500/30 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-amber-800 dark:text-amber-300">
                  {selectedBillingIds.length} account(s) selected
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => void handleBulkBilling('frozen', true)}
                    className="px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-[11px] font-bold cursor-pointer"
                  >
                    Freeze Scan + Email
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => void handleBulkBilling('suspended', true)}
                    className="px-2.5 py-1 rounded-lg bg-[#FF444F] hover:bg-[#E63946] text-white text-[11px] font-bold cursor-pointer"
                  >
                    Suspend + Email
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => void handleBulkBilling('active', false)}
                    className="px-2.5 py-1 rounded-lg bg-[#00A878] hover:bg-[#00966B] text-white text-[11px] font-bold cursor-pointer"
                  >
                    Reactivate
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedBillingIds([])}
                    className="p-1 text-slate-500 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-[#262C3A] text-slate-500">
                    <th className="py-2 pr-2 w-7">
                      <input
                        type="checkbox"
                        checked={billingAccounts.length > 0 && selectedBillingIds.length === billingAccounts.length}
                        onChange={(e) =>
                          setSelectedBillingIds(e.target.checked ? billingAccounts.map((a) => a.id) : [])
                        }
                      />
                    </th>
                    <th className="py-2 pr-3">Account</th>
                    <th className="py-2 pr-3">Paid ($ / $20)</th>
                    <th className="py-2 pr-3">Due USD</th>
                    <th className="py-2 pr-3">Quantum Status</th>
                    <th className="py-2 text-right">Actions &amp; Alerts</th>
                  </tr>
                </thead>
                <tbody>
                  {billingAccounts.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-slate-500">
                        No accounts match this filter.
                      </td>
                    </tr>
                  ) : (
                    billingAccounts.map((a) => (
                      <tr
                        key={a.id}
                        className="border-b border-slate-100 dark:border-[#262C3A]/60 last:border-0"
                      >
                        <td className="py-2.5 pr-2">
                          <input
                            type="checkbox"
                            checked={selectedBillingIds.includes(a.id)}
                            onChange={() => setSelectedBillingIds((prev) => toggleId(prev, a.id))}
                          />
                        </td>
                        <td className="py-2.5 pr-3">
                          <div className="font-semibold text-slate-900 dark:text-white">{a.email}</div>
                          <div className="text-[10px] text-slate-500">{a.full_name || 'Operator'}</div>
                        </td>
                        <td className="py-2.5 pr-3 whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <input
                              type="number"
                              min={0}
                              step="0.01"
                              value={paidDrafts[a.id] ?? String(a.quantum_fee_paid)}
                              onChange={(e) => setPaidDrafts((d) => ({ ...d, [a.id]: e.target.value }))}
                              className="w-20 px-2 py-1 rounded-lg bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] font-mono-num text-[11px]"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                void handleUpdateBilling(
                                  a.id,
                                  { quantumFeePaid: paidDrafts[a.id] ?? a.quantum_fee_paid },
                                  `Saved $${Number(paidDrafts[a.id] || 0).toFixed(2)} for ${a.email}.`
                                )
                              }
                              className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-white/[0.08] text-[10px] font-bold cursor-pointer"
                            >
                              Save
                            </button>
                          </div>
                        </td>
                        <td className="py-2.5 pr-3 font-mono-num font-bold">
                          <span className={a.balance_due_usd > 0 ? 'text-[#FF444F]' : 'text-[#00A878]'}>
                            ${Number(a.balance_due_usd).toFixed(2)}
                          </span>
                        </td>
                        <td className="py-2.5 pr-3">
                          <StatusBadge status={a.quantum_status} />
                          {a.scanning_frozen && a.quantum_status === 'active' && (
                            <span className="ml-1 text-[10px] font-bold text-amber-600">(Scan Frozen)</span>
                          )}
                        </td>
                        <td className="py-2.5 text-right whitespace-nowrap space-x-1">
                          {a.quantum_status !== 'frozen' && (
                            <button
                              type="button"
                              onClick={() =>
                                void handleUpdateBilling(
                                  a.id,
                                  { quantumStatus: 'frozen', quantumSuspended: true, sendAlert: true },
                                  `Scanning frozen for ${a.email}.`
                                )
                              }
                              className="px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Snowflake className="w-3 h-3" /> Freeze
                            </button>
                          )}
                          {a.quantum_status !== 'suspended' && (
                            <button
                              type="button"
                              onClick={() =>
                                void handleUpdateBilling(
                                  a.id,
                                  { quantumStatus: 'suspended', quantumSuspended: true, sendAlert: true },
                                  `Suspended ${a.email}.`
                                )
                              }
                              className="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-[#FF444F] border border-rose-200 text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Ban className="w-3 h-3" /> Suspend
                            </button>
                          )}
                          {(a.quantum_status !== 'active' || a.scanning_frozen) && (
                            <button
                              type="button"
                              onClick={() =>
                                void handleUpdateBilling(
                                  a.id,
                                  { quantumStatus: 'active', quantumSuspended: false },
                                  `Reactivated Quantum access for ${a.email}.`
                                )
                              }
                              className="px-2 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-[#00A878] border border-emerald-200 text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <CheckCircle2 className="w-3 h-3" /> Activate
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleSendBillingAlert(a)}
                            className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-white/[0.08] cursor-pointer"
                            title="Send payment alert email"
                          >
                            <Mail className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* 3. SESSIONS */}
      {subTab === 'sessions' && (
        <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={sessionFilter}
              onChange={(e) => setSessionFilter(e.target.value as any)}
              className="px-3 py-1.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] text-xs font-semibold"
            >
              <option value="all">All Statuses</option>
              <option value="active">Active</option>
              <option value="revoked">Revoked</option>
              <option value="expired">Expired</option>
            </select>
            <input
              type="text"
              placeholder="Search email, IP, or device UID..."
              value={sessionSearch}
              onChange={(e) => setSessionSearch(e.target.value)}
              className="px-3 py-1.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] text-xs min-w-[220px]"
            />
            <button
              type="button"
              onClick={() => void loadSessions()}
              className="px-3 py-1.5 rounded-xl bg-[#FF444F] text-white text-xs font-bold cursor-pointer"
            >
              Apply
            </button>
          </div>

          <BulkDeleteBar
            selectedCount={selectedSessionJtis.length}
            label="Quantum session"
            busy={bulkBusy}
            onClear={() => setSelectedSessionJtis([])}
            onConfirmDelete={() =>
              runBulkDelete('/api/admin/quantum/sessions/bulk-delete', selectedSessionJtis, 'Quantum session', loadSessions)
            }
          />

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#262C3A] text-slate-500 dark:text-slate-400">
                  <th className="py-2 pr-2 w-7">
                    <input
                      type="checkbox"
                      checked={sessions.length > 0 && selectedSessionJtis.length === sessions.length}
                      onChange={(e) =>
                        setSelectedSessionJtis(e.target.checked ? sessions.map((s) => s.session_jti) : [])
                      }
                    />
                  </th>
                  <th className="py-2 pr-3">Operator</th>
                  <th className="py-2 pr-3">Device</th>
                  <th className="py-2 pr-3">IP</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Expires</th>
                  <th className="py-2 pr-3">Created</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {sessions.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-6 text-center text-slate-500">
                      No Quantum sessions found.
                    </td>
                  </tr>
                ) : (
                  sessions.map((s) => {
                    const isRevoked = Boolean(s.revoked_at) || s.status === 'revoked';
                    const isExpired = !isRevoked && new Date(s.expires_at).getTime() <= Date.now();
                    return (
                      <tr
                        key={s.session_jti}
                        className="border-b border-slate-100 dark:border-[#262C3A]/60 last:border-0"
                      >
                        <td className="py-2.5 pr-2">
                          <input
                            type="checkbox"
                            checked={selectedSessionJtis.includes(s.session_jti)}
                            onChange={() => setSelectedSessionJtis((prev) => toggleId(prev, s.session_jti))}
                          />
                        </td>
                        <td className="py-2.5 pr-3">
                          <div className="font-semibold text-slate-900 dark:text-white">{s.user_email}</div>
                          <div className="text-[10px] text-slate-500">{s.user_role}</div>
                        </td>
                        <td className="py-2.5 pr-3 font-mono-num text-[11px]">
                          {s.device_uid || 'Super Admin Bypass'}
                        </td>
                        <td className="py-2.5 pr-3 font-mono-num text-[11px]">{s.ip_address}</td>
                        <td className="py-2.5 pr-3">
                          <StatusBadge status={isRevoked ? 'revoked' : isExpired ? 'expired' : 'active'} />
                          {s.revoke_reason && (
                            <div className="text-[10px] text-slate-400 mt-0.5">{s.revoke_reason}</div>
                          )}
                        </td>
                        <td className="py-2.5 pr-3 text-[11px]">{fmtDate(s.expires_at)}</td>
                        <td className="py-2.5 pr-3 text-[11px]">{fmtDate(s.created_at)}</td>
                        <td className="py-2.5 text-right">
                          {!isRevoked && !isExpired && (
                            <button
                              type="button"
                              onClick={() => void handleRevokeSession(s.session_jti)}
                              className="px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-[#FF444F] text-[11px] font-bold cursor-pointer"
                            >
                              Revoke
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 4. PREDICTIONS CRUD */}
      {subTab === 'predictions' && (
        <div className="space-y-4">
          <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={predFilter}
                onChange={(e) => setPredFilter(e.target.value)}
                className="px-3 py-1.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] text-xs font-semibold"
              >
                <option value="ALL">All Statuses</option>
                <option value="VALID">VALID</option>
                <option value="EXPIRED">EXPIRED</option>
                <option value="STOPPED">STOPPED</option>
                <option value="REPLACED">REPLACED</option>
              </select>
              <input
                type="text"
                placeholder="Search ID, symbol, email..."
                value={predSearch}
                onChange={(e) => setPredSearch(e.target.value)}
                className="px-3 py-1.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] text-xs min-w-[200px]"
              />
              <button
                type="button"
                onClick={() => void loadPredictions()}
                className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-white/[0.08] text-xs font-semibold cursor-pointer"
              >
                Search
              </button>
            </div>
            <button
              type="button"
              onClick={() => setCreatePredOpen((v) => !v)}
              className="px-3.5 py-1.5 rounded-xl bg-[#00A878] hover:bg-[#00966B] text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              {createPredOpen ? 'Close Form' : 'New Prediction'}
            </button>
          </div>

          <BulkDeleteBar
            selectedCount={selectedPredIds.length}
            label="prediction"
            busy={bulkBusy}
            onClear={() => setSelectedPredIds([])}
            onConfirmDelete={() =>
              runBulkDelete('/api/admin/quantum/predictions/bulk-delete', selectedPredIds, 'prediction', loadPredictions)
            }
          />

          {createPredOpen && (
            <form
              onSubmit={handleCreatePrediction}
              className="p-4 rounded-2xl bg-white border border-emerald-200 dark:bg-[#161A23] dark:border-[#00A878]/40 grid grid-cols-2 md:grid-cols-4 gap-3 text-xs"
            >
              <input
                type="text"
                required
                placeholder="Instrument (e.g. 1HZ100V)"
                value={newPred.instrument}
                onChange={(e) => setNewPred((p) => ({ ...p, instrument: e.target.value }))}
                className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]"
              />
              <select
                value={newPred.contractType}
                onChange={(e) => setNewPred((p) => ({ ...p, contractType: e.target.value }))}
                className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]"
              >
                {CONTRACT_TYPES.map((ct) => (
                  <option key={ct} value={ct}>
                    {ct}
                  </option>
                ))}
              </select>
              <input
                type="text"
                placeholder="Barrier / Digit"
                value={newPred.barrier}
                onChange={(e) => setNewPred((p) => ({ ...p, barrier: e.target.value }))}
                className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]"
              />
              <input
                type="number"
                min={0.35}
                step="0.01"
                placeholder="Stake USD"
                value={newPred.stake}
                onChange={(e) => setNewPred((p) => ({ ...p, stake: Number(e.target.value) }))}
                className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]"
              />
              <input
                type="number"
                min={1}
                max={1440}
                placeholder="Duration"
                value={newPred.duration}
                onChange={(e) => setNewPred((p) => ({ ...p, duration: Number(e.target.value) }))}
                className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]"
              />
              <select
                value={newPred.durationUnit}
                onChange={(e) => setNewPred((p) => ({ ...p, durationUnit: e.target.value }))}
                className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]"
              >
                <option value="t">Ticks (t)</option>
                <option value="s">Seconds (s)</option>
                <option value="m">Minutes (m)</option>
                <option value="h">Hours (h)</option>
              </select>
              <input
                type="number"
                min={1}
                max={99}
                placeholder="Probability %"
                value={newPred.probability}
                onChange={(e) => setNewPred((p) => ({ ...p, probability: Number(e.target.value) }))}
                className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]"
              />
              <input
                type="number"
                min={30}
                max={3600}
                placeholder="Validity (sec)"
                value={newPred.validitySeconds}
                onChange={(e) => setNewPred((p) => ({ ...p, validitySeconds: Number(e.target.value) }))}
                className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]"
              />
              <input
                type="text"
                placeholder="Target User ID (optional, defaults to you)"
                value={newPred.userId}
                onChange={(e) => setNewPred((p) => ({ ...p, userId: e.target.value }))}
                className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]"
              />
              <input
                type="text"
                placeholder="Rationale"
                value={newPred.rationale}
                onChange={(e) => setNewPred((p) => ({ ...p, rationale: e.target.value }))}
                className="md:col-span-2 px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]"
              />
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-[#00A878] hover:bg-[#00966B] text-white font-bold cursor-pointer"
              >
                Create Prediction
              </button>
            </form>
          )}

          {editingPred && (
            <form
              onSubmit={handleSavePredictionEdit}
              className="p-4 rounded-2xl bg-white border border-amber-200 dark:bg-[#161A23] dark:border-amber-500/40 space-y-3 text-xs"
            >
              <div className="flex items-center justify-between">
                <span className="font-bold">
                  Edit {editingPred.prediction_id} ({editingPred.instrument})
                </span>
                <button
                  type="button"
                  onClick={() => setEditingPred(null)}
                  className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                <select
                  value={editPredForm.validityStatus}
                  onChange={(e) => setEditPredForm((f) => ({ ...f, validityStatus: e.target.value }))}
                  className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]"
                >
                  <option value="VALID">VALID</option>
                  <option value="EXPIRED">EXPIRED</option>
                  <option value="STOPPED">STOPPED</option>
                  <option value="REPLACED">REPLACED</option>
                </select>
                <input
                  type="text"
                  value={editPredForm.barrier}
                  onChange={(e) => setEditPredForm((f) => ({ ...f, barrier: e.target.value }))}
                  placeholder="Barrier"
                  className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]"
                />
                <input
                  type="number"
                  step="0.01"
                  value={editPredForm.stake}
                  onChange={(e) => setEditPredForm((f) => ({ ...f, stake: Number(e.target.value) }))}
                  placeholder="Stake"
                  className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]"
                />
                <input
                  type="number"
                  value={editPredForm.duration}
                  onChange={(e) => setEditPredForm((f) => ({ ...f, duration: Number(e.target.value) }))}
                  placeholder="Duration"
                  className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]"
                />
                <input
                  type="number"
                  min={1}
                  max={99}
                  value={editPredForm.probability}
                  onChange={(e) => setEditPredForm((f) => ({ ...f, probability: Number(e.target.value) }))}
                  placeholder="Prob %"
                  className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]"
                />
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={editPredForm.rationale}
                  onChange={(e) => setEditPredForm((f) => ({ ...f, rationale: e.target.value }))}
                  placeholder="Rationale"
                  className="flex-1 px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]"
                />
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-[#FF444F] text-white font-bold cursor-pointer"
                >
                  Save Changes
                </button>
              </div>
            </form>
          )}

          <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#262C3A] text-slate-500">
                  <th className="py-2 pr-2 w-7">
                    <input
                      type="checkbox"
                      checked={predictions.length > 0 && selectedPredIds.length === predictions.length}
                      onChange={(e) =>
                        setSelectedPredIds(e.target.checked ? predictions.map((p) => p.prediction_id) : [])
                      }
                    />
                  </th>
                  <th className="py-2 pr-3">ID</th>
                  <th className="py-2 pr-3">Operator</th>
                  <th className="py-2 pr-3">Market / Contract</th>
                  <th className="py-2 pr-3">Stake / Prob</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Expires</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {predictions.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-6 text-center text-slate-500">
                      No predictions found.
                    </td>
                  </tr>
                ) : (
                  predictions.map((p) => (
                    <tr
                      key={p.prediction_id}
                      className="border-b border-slate-100 dark:border-[#262C3A]/60 last:border-0"
                    >
                      <td className="py-2.5 pr-2">
                        <input
                          type="checkbox"
                          checked={selectedPredIds.includes(p.prediction_id)}
                          onChange={() => setSelectedPredIds((prev) => toggleId(prev, p.prediction_id))}
                        />
                      </td>
                      <td className="py-2.5 pr-3 font-mono-num font-semibold">{p.prediction_id}</td>
                      <td className="py-2.5 pr-3">{p.user_email}</td>
                      <td className="py-2.5 pr-3">
                        <span className="font-semibold">{p.instrument}</span> · {p.contract_type} ({p.barrier})
                      </td>
                      <td className="py-2.5 pr-3 font-mono-num">
                        ${Number(p.stake).toFixed(2)} · {Number(p.probability).toFixed(0)}%
                      </td>
                      <td className="py-2.5 pr-3">
                        <StatusBadge status={p.validity_status} />
                      </td>
                      <td className="py-2.5 pr-3 text-[11px]">{fmtDate(p.expires_at)}</td>
                      <td className="py-2.5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingPred(p);
                            setEditPredForm({
                              validityStatus: p.validity_status,
                              barrier: String(p.barrier ?? ''),
                              stake: Number(p.stake),
                              duration: Number(p.duration),
                              probability: Number(p.probability),
                              rationale: String(p.rationale || ''),
                            });
                          }}
                          className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-white/[0.08] mr-1 cursor-pointer"
                          title="Edit"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        {confirmAction === `del-pred-${p.prediction_id}` ? (
                          <button
                            type="button"
                            onClick={() => void handleDeletePrediction(p.prediction_id)}
                            className="px-2 py-1 rounded-lg bg-[#FF444F] text-white text-[10px] font-bold cursor-pointer"
                          >
                            Confirm Delete
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmAction(`del-pred-${p.prediction_id}`)}
                            className="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-[#FF444F] cursor-pointer"
                            title="Delete"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 5. ANALYSIS RUNS */}
      {subTab === 'analysis' && (
        <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] space-y-4">
          <div className="flex items-center gap-2">
            <select
              value={analysisFilter}
              onChange={(e) => setAnalysisFilter(e.target.value)}
              className="px-3 py-1.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] text-xs font-semibold"
            >
              <option value="ALL">All Statuses</option>
              <option value="ACTIVE">ACTIVE</option>
              <option value="STOPPED">STOPPED</option>
              <option value="EXPIRED">EXPIRED</option>
              <option value="REPLACED">REPLACED</option>
            </select>
            <button
              type="button"
              onClick={() => void loadAnalysisSessions()}
              className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-white/[0.08] text-xs font-semibold cursor-pointer"
            >
              Filter
            </button>
          </div>

          <BulkDeleteBar
            selectedCount={selectedAnalysisIds.length}
            label="analysis run"
            busy={bulkBusy}
            onClear={() => setSelectedAnalysisIds([])}
            onConfirmDelete={() =>
              runBulkDelete(
                '/api/admin/quantum/analysis-sessions/bulk-delete',
                selectedAnalysisIds,
                'analysis run',
                loadAnalysisSessions
              )
            }
          />

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#262C3A] text-slate-500">
                  <th className="py-2 pr-2 w-7">
                    <input
                      type="checkbox"
                      checked={analysisSessions.length > 0 && selectedAnalysisIds.length === analysisSessions.length}
                      onChange={(e) =>
                        setSelectedAnalysisIds(e.target.checked ? analysisSessions.map((r) => r.id) : [])
                      }
                    />
                  </th>
                  <th className="py-2 pr-3">ID</th>
                  <th className="py-2 pr-3">Operator</th>
                  <th className="py-2 pr-3">Symbol / Type</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Started</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {analysisSessions.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-6 text-center text-slate-500">
                      No analysis sessions found.
                    </td>
                  </tr>
                ) : (
                  analysisSessions.map((r) => (
                    <tr key={r.id} className="border-b border-slate-100 dark:border-[#262C3A]/60 last:border-0">
                      <td className="py-2.5 pr-2">
                        <input
                          type="checkbox"
                          checked={selectedAnalysisIds.includes(r.id)}
                          onChange={() => setSelectedAnalysisIds((prev) => toggleId(prev, r.id))}
                        />
                      </td>
                      <td className="py-2.5 pr-3 font-mono-num">#{r.id}</td>
                      <td className="py-2.5 pr-3">{r.user_email}</td>
                      <td className="py-2.5 pr-3">
                        <span className="font-semibold">{r.symbol}</span> · {r.contract_type}
                      </td>
                      <td className="py-2.5 pr-3">
                        <StatusBadge status={r.status} />
                      </td>
                      <td className="py-2.5 pr-3 text-[11px]">{fmtDate(r.started_at)}</td>
                      <td className="py-2.5 text-right whitespace-nowrap space-x-1">
                        {r.status === 'ACTIVE' && (
                          <button
                            type="button"
                            onClick={() => void handleUpdateAnalysisSession(r.id, 'STOPPED')}
                            className="px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <StopCircle className="w-3 h-3" /> Stop
                          </button>
                        )}
                        {r.status !== 'EXPIRED' && (
                          <button
                            type="button"
                            onClick={() => void handleUpdateAnalysisSession(r.id, 'EXPIRED')}
                            className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-white/[0.08] text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Clock className="w-3 h-3" /> Expire
                          </button>
                        )}
                        {confirmAction === `del-run-${r.id}` ? (
                          <button
                            type="button"
                            onClick={() => void handleDeleteAnalysisSession(r.id)}
                            className="px-2 py-1 rounded-lg bg-[#FF444F] text-white text-[10px] font-bold cursor-pointer"
                          >
                            Confirm
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmAction(`del-run-${r.id}`)}
                            className="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-[#FF444F] cursor-pointer"
                            title="Delete"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 6. DEVICES & OPERATORS */}
      {subTab === 'devices' && (
        <div className="space-y-4">
          {issuedToken && (
            <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 dark:bg-[#00A878]/15 dark:border-[#00A878]/40 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-emerald-800 dark:text-[#34D399] flex items-center gap-1.5">
                  <KeyRound className="w-4 h-4" />
                  One-Time Enrollment Token for {issuedToken.deviceUid} (expires in 48h)
                </span>
                <button
                  type="button"
                  onClick={() => setIssuedToken(null)}
                  className="text-slate-500 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 px-3 py-2 rounded-xl bg-white dark:bg-[#0F131A] border border-emerald-200 dark:border-[#00A878]/30 font-mono-num text-[11px] break-all">
                  {issuedToken.token}
                </code>
                <button
                  type="button"
                  onClick={() => void copyToken()}
                  className="px-3 py-2 rounded-xl bg-[#00A878] text-white font-bold flex items-center gap-1.5 cursor-pointer shrink-0"
                >
                  {copiedToken ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedToken ? 'Copied' : 'Copy'}
                </button>
              </div>
            </div>
          )}

          <form
            onSubmit={handleRegisterDevice}
            className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] flex flex-wrap items-end gap-3 text-xs"
          >
            <div className="flex-1 min-w-[200px]">
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Device Name</label>
              <input
                type="text"
                required
                placeholder="e.g. Ops Desk Chrome"
                value={newDevName}
                onChange={(e) => setNewDevName(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">Type</label>
              <select
                value={newDevType}
                onChange={(e) => setNewDevType(e.target.value as any)}
                className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]"
              >
                <option value="browser">Browser</option>
                <option value="desktop">Desktop</option>
                <option value="mobile">Mobile</option>
                <option value="terminal">Terminal</option>
              </select>
            </div>
            <div className="min-w-[220px]">
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                Assign Operator (Optional)
              </label>
              <select
                value={newDevUserId}
                onChange={(e) => setNewDevUserId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]"
              >
                <option value="">None (assign later)</option>
                {usersList.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.email} ({u.role})
                  </option>
                ))}
              </select>
            </div>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-[#00A878] hover:bg-[#00966B] text-white font-bold flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Register &amp; Issue Token
            </button>
          </form>

          {devices.length > 0 && (
            <div className="flex items-center gap-2 px-1 text-xs">
              <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={devices.length > 0 && selectedDeviceIds.length === devices.length}
                  onChange={(e) => setSelectedDeviceIds(e.target.checked ? devices.map((d) => d.id) : [])}
                />
                Select all devices ({devices.length})
              </label>
            </div>
          )}

          <BulkDeleteBar
            selectedCount={selectedDeviceIds.length}
            label="device"
            busy={bulkBusy}
            onClear={() => setSelectedDeviceIds([])}
            onConfirmDelete={() =>
              runBulkDelete('/api/admin/quantum/devices/bulk-delete', selectedDeviceIds, 'device', loadDevices)
            }
          />

          <div className="space-y-3">
            {devices.map((d) => (
              <div
                key={d.id}
                className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] space-y-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={selectedDeviceIds.includes(d.id)}
                      onChange={() => setSelectedDeviceIds((prev) => toggleId(prev, d.id))}
                    />
                    <Laptop className="w-4 h-4 text-[#00A878] shrink-0" />
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-slate-900 dark:text-white">{d.device_name}</span>
                        <span className="font-mono-num text-[11px] text-slate-500">{d.device_uid}</span>
                        <StatusBadge status={d.verification_status} />
                      </div>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {d.device_type} · {d.platform} · Last IP: {d.last_ip || '—'} · Last seen: {fmtDate(d.last_seen_at)}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleReissueToken(d)}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-white/[0.08] font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <KeyRound className="w-3.5 h-3.5" /> Issue Token
                    </button>
                    {d.verification_status !== 'revoked' && (
                      confirmAction === `rev-dev-${d.id}` ? (
                        <button
                          type="button"
                          onClick={() => void handleRevokeDevice(d)}
                          className="px-2.5 py-1.5 rounded-lg bg-[#FF444F] text-white font-bold cursor-pointer"
                        >
                          Confirm Revoke
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmAction(`rev-dev-${d.id}`)}
                          className="px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-[#FF444F] font-bold cursor-pointer"
                        >
                          Revoke
                        </button>
                      )
                    )}
                  </div>
                </div>

                <div className="pt-2 border-t border-slate-100 dark:border-[#262C3A] flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-slate-500 mr-1">Operators:</span>
                    {d.assignedOperators.length === 0 ? (
                      <span className="text-[11px] text-slate-400 italic">None assigned</span>
                    ) : (
                      d.assignedOperators.map((op) => (
                        <span
                          key={`${d.id}-${op.user_id}`}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-white/[0.07] text-[11px]"
                        >
                          <span>{op.email}</span>
                          <span className="text-[9px] uppercase text-slate-400">({op.source})</span>
                          {op.source === 'quantum' && (
                            <button
                              type="button"
                              onClick={() => void handleUnassignOperator(d.id, op.user_id)}
                              className="text-slate-400 hover:text-[#FF444F] cursor-pointer"
                              title="Unassign Quantum operator"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          )}
                        </span>
                      ))
                    )}
                  </div>

                  {d.is_active && d.verification_status !== 'revoked' && (
                    <div className="flex items-center gap-1.5">
                      <select
                        value={assignPick[d.id] || ''}
                        onChange={(e) => setAssignPick((p) => ({ ...p, [d.id]: e.target.value }))}
                        className="px-2.5 py-1 rounded-lg bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] text-[11px]"
                      >
                        <option value="">Select user...</option>
                        {usersList.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.email}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => void handleAssignOperator(d.id)}
                        className="px-2.5 py-1 rounded-lg bg-[#00A878] text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <UserPlus className="w-3 h-3" /> Assign
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 2B. SUPER ADMIN ONLY — PER-ACCOUNT THEMES & ALIGNMENT */}
      {subTab === 'appearance' && (
        <div className="space-y-4">
          <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <LayoutPanelLeft className="w-4 h-4 text-[#FF444F]" />
                Per-Account Theme &amp; Layout Alignment (Super Admin Only)
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                Assign distinct themes, accent colors, navigation alignments, densities, and panel orders so each Quantum Analyser account looks unique.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={appearanceSearch}
                onChange={(e) => setAppearanceSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void loadAppearance();
                }}
                placeholder="Search email or name..."
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-[#262C3A] bg-slate-50 dark:bg-[#0D1118] text-xs text-slate-800 dark:text-white outline-none"
              />
              <button
                type="button"
                onClick={() => void loadAppearance()}
                disabled={busy}
                className="px-3 py-1.5 rounded-xl bg-[#0F172A] text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                Filter
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3">
            {appearanceAccounts.length === 0 ? (
              <div className="p-8 rounded-2xl bg-white border border-slate-200 dark:bg-[#161A23] dark:border-[#262C3A] text-center text-xs text-slate-500">
                No accounts found.
              </div>
            ) : (
              appearanceAccounts.map((acc) => {
                const draft = appearanceDrafts[acc.id] || acc.quantumUiConfig;
                const pal = QUANTUM_THEMES[draft.theme] || QUANTUM_THEMES.obsidian;
                const dirty =
                  draft.theme !== acc.quantumUiConfig.theme ||
                  draft.alignment !== acc.quantumUiConfig.alignment ||
                  draft.accent !== acc.quantumUiConfig.accent ||
                  draft.density !== acc.quantumUiConfig.density ||
                  draft.panelOrder !== acc.quantumUiConfig.panelOrder;
                const isSaving = savingAppearanceId === acc.id;

                return (
                  <div
                    key={acc.id}
                    className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className="w-10 h-10 rounded-xl border shrink-0 flex items-center justify-center"
                          style={{ backgroundColor: pal.pageBg, borderColor: draft.accent }}
                        >
                          <span
                            className="w-4 h-4 rounded-full"
                            style={{ backgroundColor: draft.accent }}
                          />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                              {acc.full_name || acc.email}
                            </span>
                            <StatusBadge status={acc.role} />
                          </div>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {acc.email} · ID #{acc.id}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {QUANTUM_APPEARANCE_PRESETS.map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() => {
                              setAppearanceDrafts((prev) => ({ ...prev, [acc.id]: preset.config }));
                            }}
                            className="px-2 py-1 rounded-lg border border-slate-200 dark:border-[#262C3A] text-[10px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/[0.06] cursor-pointer"
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
                      <label className="space-y-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                        <span>Theme</span>
                        <select
                          value={draft.theme}
                          onChange={(e) => {
                            const nextTheme = e.target.value as QuantumUiThemeId;
                            setAppearanceDrafts((prev) => ({
                              ...prev,
                              [acc.id]: {
                                ...draft,
                                theme: nextTheme,
                                accent: QUANTUM_THEMES[nextTheme]?.defaultAccent || draft.accent,
                              },
                            }));
                          }}
                          className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-[#262C3A] bg-slate-50 dark:bg-[#0D1118] text-xs text-slate-800 dark:text-white"
                        >
                          {Object.values(QUANTUM_THEMES).map((th) => (
                            <option key={th.id} value={th.id}>
                              {th.label}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="space-y-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                        <span>Layout Alignment</span>
                        <select
                          value={draft.alignment}
                          onChange={(e) =>
                            setAppearanceDrafts((prev) => ({
                              ...prev,
                              [acc.id]: { ...draft, alignment: e.target.value as QuantumUiAlignment },
                            }))
                          }
                          className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-[#262C3A] bg-slate-50 dark:bg-[#0D1118] text-xs text-slate-800 dark:text-white"
                        >
                          {QUANTUM_ALIGNMENT_OPTIONS.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="space-y-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                        <span>Density</span>
                        <select
                          value={draft.density}
                          onChange={(e) =>
                            setAppearanceDrafts((prev) => ({
                              ...prev,
                              [acc.id]: { ...draft, density: e.target.value as QuantumUiDensity },
                            }))
                          }
                          className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-[#262C3A] bg-slate-50 dark:bg-[#0D1118] text-xs text-slate-800 dark:text-white"
                        >
                          {QUANTUM_DENSITY_OPTIONS.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="space-y-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                        <span>Panel Order</span>
                        <select
                          value={draft.panelOrder}
                          onChange={(e) =>
                            setAppearanceDrafts((prev) => ({
                              ...prev,
                              [acc.id]: { ...draft, panelOrder: e.target.value as QuantumUiPanelOrder },
                            }))
                          }
                          className="w-full px-2.5 py-2 rounded-xl border border-slate-200 dark:border-[#262C3A] bg-slate-50 dark:bg-[#0D1118] text-xs text-slate-800 dark:text-white"
                        >
                          {QUANTUM_PANEL_ORDER_OPTIONS.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </label>

                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1 flex-wrap">
                          {QUANTUM_ACCENT_SWATCHES.map((sw) => (
                            <button
                              key={sw}
                              type="button"
                              aria-label={`Select accent ${sw}`}
                              onClick={() =>
                                setAppearanceDrafts((prev) => ({
                                  ...prev,
                                  [acc.id]: { ...draft, accent: sw },
                                }))
                              }
                              className={`w-5 h-5 rounded-full cursor-pointer border-2 ${
                                draft.accent.toUpperCase() === sw ? 'border-slate-900 dark:border-white scale-110' : 'border-transparent'
                              }`}
                              style={{ backgroundColor: sw }}
                            />
                          ))}
                        </div>

                        <button
                          type="button"
                          disabled={isSaving || !dirty}
                          onClick={() => void handleSaveAppearance(acc.id)}
                          className="px-3 py-2 rounded-xl bg-[#FF444F] hover:bg-[#E63946] text-white text-xs font-bold cursor-pointer disabled:opacity-45 shrink-0"
                        >
                          {isSaving ? 'Saving...' : 'Save'}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* 7. LOGIN ATTEMPTS */}
      {subTab === 'attempts' && (
        <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] space-y-3 overflow-x-auto">
          <BulkDeleteBar
            selectedCount={selectedAttemptIds.length}
            label="login attempt"
            busy={bulkBusy}
            onClear={() => setSelectedAttemptIds([])}
            onConfirmDelete={() =>
              runBulkDelete(
                '/api/admin/quantum/login-attempts/bulk-delete',
                selectedAttemptIds,
                'login attempt',
                loadAttempts
              )
            }
          />
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-[#262C3A] text-slate-500">
                <th className="py-2 pr-2 w-7">
                  <input
                    type="checkbox"
                    checked={attempts.length > 0 && selectedAttemptIds.length === attempts.length}
                    onChange={(e) => setSelectedAttemptIds(e.target.checked ? attempts.map((a) => a.id) : [])}
                  />
                </th>
                <th className="py-2 pr-3">Time</th>
                <th className="py-2 pr-3">Email</th>
                <th className="py-2 pr-3">IP Address</th>
                <th className="py-2 pr-3">Result</th>
                <th className="py-2">Reason</th>
              </tr>
            </thead>
            <tbody>
              {attempts.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-slate-500">
                    No Quantum login attempts logged yet.
                  </td>
                </tr>
              ) : (
                attempts.map((a) => (
                  <tr key={a.id} className="border-b border-slate-100 dark:border-[#262C3A]/60 last:border-0">
                    <td className="py-2 pr-2">
                      <input
                        type="checkbox"
                        checked={selectedAttemptIds.includes(a.id)}
                        onChange={() => setSelectedAttemptIds((prev) => toggleId(prev, a.id))}
                      />
                    </td>
                    <td className="py-2 pr-3 text-[11px] whitespace-nowrap">{fmtDate(a.created_at)}</td>
                    <td className="py-2 pr-3">{a.email}</td>
                    <td className="py-2 pr-3 font-mono-num text-[11px]">{a.ip_address}</td>
                    <td className="py-2 pr-3">
                      <StatusBadge status={a.success ? 'success' : 'blocked'} />
                    </td>
                    <td className="py-2 font-mono-num text-[11px] text-slate-600 dark:text-slate-300">
                      {a.reason || '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
