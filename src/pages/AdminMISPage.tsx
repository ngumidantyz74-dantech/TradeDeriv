import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  LayoutDashboard,
  DollarSign,
  Users,
  Link2,
  Bot,
  Activity,
  Wallet,
  Settings,
  Megaphone,
  FileText,
  LogOut,
  ArrowLeft,
  Menu,
  X,
  Plus,
  Trash2,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Shield,
  Lock,
  Unlock,
  ExternalLink,
  Copy,
  Sliders,
  BarChart3,
  Edit3,
  Search,
  Eye,
  PauseCircle,
  PlayCircle,
  UserPlus,
  Laptop,
  KeyRound,
  ShieldCheck,
  Download,
  History,
  Ban,
  UserCheck,
  Clock,
  Paperclip,
  Mail,
  Send,
  Upload,
  Sun,
  Moon,
  EyeOff,
  ChevronRight,
  UserMinus,
  Cpu,
  CandlestickChart,
} from 'lucide-react';
import { TradeDerivLogo } from '../components/TradeDerivLogo';
import { AdminQuantumTab } from '../components/AdminQuantumTab';
import { AdminMt5Tab } from '../components/AdminMt5Tab';
import { AdminTerminalTab } from '../components/AdminTerminalTab';
import { BulkDeleteBar } from '../components/BulkDeleteBar';
import { useApp } from '../context/AppContext';
import { safeExternalHref } from '../lib/api';
import type { AdminQuantumAnalytics } from '../types';

type AdminTab =
  | 'overview'
  | 'admins'
  | 'devices'
  | 'quantum'
  | 'mt5'
  | 'commissions'
  | 'users'
  | 'accounts'
  | 'strategies'
  | 'orders'
  | 'engine'
  | 'markets'
  | 'cashier'
  | 'settings'
  | 'announcements'
  | 'logs'
  | 'security';

let currentAdminReauthToken = '';

class AdminReauthRequiredError extends Error {
  code = 'REAUTH_REQUIRED';
  constructor(msg: string) {
    super(msg);
  }
}

async function adminFetch<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'XMLHttpRequest',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (currentAdminReauthToken) headers['x-admin-reauth'] = currentAdminReauthToken;
  const resp = await fetch(path, { ...options, headers, credentials: 'include' });
  const data = await resp.json().catch(() => ({}));
  if (resp.status === 428 && data?.code === 'REAUTH_REQUIRED') {
    throw new AdminReauthRequiredError(data.error || 'Re-authentication required');
  }
  if (!resp.ok) throw new Error(data.error || `Error (${resp.status})`);
  return data as T;
}

function formatLoginTime(ts?: string | null): string {
  if (!ts) return 'Never';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return 'Never';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatBytesCompact(bytes: number): string {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(3)} GB`;
}

export const AdminMISPage: React.FC<{ onReturnToSite: () => void }> = ({ onReturnToSite }) => {
  const { theme, toggleTheme } = useApp();
  const [adminUser, setAdminUser] = useState<{
    id: number;
    email: string;
    full_name: string;
    role: string;
    admin_role_id?: number | null;
    admin_role_name?: string;
    admin_role_slug?: string;
  } | null>(null);
  const [permissions, setPermissions] = useState<string[]>([]);
  const [isSuperAdmin, setIsSuperAdmin] = useState<boolean>(false);
  const [currentDevice, setCurrentDevice] = useState<any | null>(null);
  const [assignedDeviceIds, setAssignedDeviceIds] = useState<number[]>([]);
  const [bootstrapped, setBootstrapped] = useState<boolean>(true);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [tab, setTab] = useState<AdminTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notice, setNotice] = useState<{ msg: string; type: 'ok' | 'err' } | null>(null);

  // Auth & Device Enrollment forms
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authName, setAuthName] = useState('Platform Owner');
  const [authBusy, setAuthBusy] = useState(false);
  const [enrollOpen, setEnrollOpen] = useState(false);
  const [enrollToken, setEnrollToken] = useState('');
  const [enrollLabel, setEnrollLabel] = useState('');
  const [enrollEmail, setEnrollEmail] = useState('');
  const [enrollPassword, setEnrollPassword] = useState('');
  const [enrollNeedsCreds, setEnrollNeedsCreds] = useState(false);
  const [enrollBusy, setEnrollBusy] = useState(false);
  const [browserDeviceStatus, setBrowserDeviceStatus] = useState<{ verified: boolean; device: any; reason?: string }>({
    verified: false,
    device: null,
  });

  // Overview data
  const [overview, setOverview] = useState<any>(null);
  const [cashierLogs, setCashierLogs] = useState<any[]>([]);
  const [commData, setCommData] = useState<any>(null);
  const [dateFrom, setDateFrom] = useState(() => new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10));
  const [dateTo, setDateTo] = useState(() => new Date().toISOString().slice(0, 10));

  // Commission config form
  const [derivAppId, setDerivAppId] = useState('');
  const [markupPct, setMarkupPct] = useState('2.0');
  const [affiliateLink, setAffiliateLink] = useState('https://t.deriv.link?t=FSDRTFVTSKPA');
  const [affiliateCode, setAffiliateCode] = useState('VNMH2VHBRTFN');
  const [affiliateTier, setAffiliateTier] = useState('30');
  const [ownerAdminToken, setOwnerAdminToken] = useState('');

  // Settings forms
  const [appName, setAppName] = useState('DERIV');
  const [tagline, setTagline] = useState('Precision Synthetic, CFD, Options & Crypto Exchange Terminal');
  const [heroTitle, setHeroTitle] = useState('Trade global markets on one precision platform');
  const [heroSubtitle, setHeroSubtitle] = useState('Real-time Deriv Synthetics, Forex CFDs, Options & Exchange');
  const [heroDescription, setHeroDescription] = useState(
    'Trade CFDs, Options, Deriv Bot, SmartTrader, and Crypto Spot/Futures from a unified institutional terminal.'
  );
  const [supportEmail, setSupportEmail] = useState('support@deriv.com');
  const [supportPhone, setSupportPhone] = useState('+44 20 8089 0000');
  const [kesRate, setKesRate] = useState('130');
  const [tickerText, setTickerText] = useState('');
  const [adminSlug, setAdminSlug] = useState('pf-ops-9482');
  const [defaultVirtualBalance, setDefaultVirtualBalance] = useState('10000');
  const [allowRegistration, setAllowRegistration] = useState(true);
  const [maintenanceMode, setMaintenanceMode] = useState(false);
  const [newAdminEmail, setNewAdminEmail] = useState('');
  const [newAdminPassword, setNewAdminPassword] = useState('');

  // ZuriTrade / M-Pesa Webhook Bridge settings (Super Admin only)
  const [bridgeBaseUrl, setBridgeBaseUrl] = useState('https://zuri.dqianalyser.site');
  const [bridgeMerchantName, setBridgeMerchantName] = useState('NIZOR LIMITED');
  const [bridgeAccountNumber, setBridgeAccountNumber] = useState('NIO-S001FMFI');
  const [bridgeEnabled, setBridgeEnabled] = useState(true);
  const [bridgeSecretInput, setBridgeSecretInput] = useState('');
  const [bridgeSecretSet, setBridgeSecretSet] = useState(false);
  const [bridgeEnvActive, setBridgeEnvActive] = useState(false);
  const [bridgeDbSecretSet, setBridgeDbSecretSet] = useState(false);
  const [bridgeShowSecret, setBridgeShowSecret] = useState(false);
  const [bridgeSaving, setBridgeSaving] = useState(false);
  const [bridgeTesting, setBridgeTesting] = useState(false);

  // Trading Engine Control state
  const [engineConfig, setEngineConfig] = useState({
    botWinRatePct: 76,
    analyserWinRatePct: 82,
    accuWinRatePct: 78,
    manualOptionsWinRatePct: 68,
    siteSettlementForLockedReal: true,
    liveMicroTickEnabled: true,
  });

  // Instruments & Pricing Overrides state
  const [instrumentsList, setInstrumentsList] = useState<any[]>([]);
  const [instrumentEdits, setInstrumentEdits] = useState<
    Record<string, { display_name: string; price: string; spread: string; min_stake: string; max_stake: string; is_active: boolean }>
  >({});

  // Full User & Order Edit Modals, Filters, Balance Adjust & Activity Inspection
  const [editingUser, setEditingUser] = useState<any | null>(null);
  const [editingUserActivity, setEditingUserActivity] = useState<any | null>(null);
  const [editingUserActivityLoading, setEditingUserActivityLoading] = useState(false);
  const [editingOrder, setEditingOrder] = useState<any | null>(null);
  const [userSearch, setUserSearch] = useState('');
  const [userStatusFilter, setUserStatusFilter] = useState<'all' | 'active' | 'suspended' | 'trading_frozen'>('all');
  const [userToolFilter, setUserToolFilter] = useState<'main_default' | 'all' | 'tradederiv' | 'quantum' | 'metat5'>('main_default');
  const [allToolUsers, setAllToolUsers] = useState<any[] | null>(null);
  const [busyToolToggle, setBusyToolToggle] = useState<string | null>(null);
  const [adjustTarget, setAdjustTarget] = useState<{
    user: any;
    accountMode: 'demo' | 'real';
    walletBucket: 'main_usd' | 'options' | 'mt5_standard' | 'mt5_gold' | 'exchange_usdt';
    operation: 'credit' | 'debit' | 'set';
    amount: string;
    reason: string;
  } | null>(null);
  const [activityData, setActivityData] = useState<any | null>(null);
  const [activityLoading, setActivityLoading] = useState(false);

  // Orders Oversight Filters
  const [orderUserFilter, setOrderUserFilter] = useState('');
  const [orderSymbolFilter, setOrderSymbolFilter] = useState('');
  const [orderStatusFilter, setOrderStatusFilter] = useState<'ALL' | 'OPEN' | 'CLOSED' | 'CANCELLED'>('ALL');
  const [orderModeFilter, setOrderModeFilter] = useState<'ALL' | 'real' | 'demo'>('ALL');
  const [serverTrades, setServerTrades] = useState<any[] | null>(null);

  // Permanent Bulk Delete selections across all Admin CRUD tabs
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [selUsers, setSelUsers] = useState<number[]>([]);
  const [selAccounts, setSelAccounts] = useState<number[]>([]);
  const [selStrategies, setSelStrategies] = useState<number[]>([]);
  const [selOrders, setSelOrders] = useState<number[]>([]);
  const [selCashier, setSelCashier] = useState<number[]>([]);
  const [selAnnouncements, setSelAnnouncements] = useState<string[]>([]);
  const [selAuditLogs, setSelAuditLogs] = useState<number[]>([]);
  const [selEmailLogs, setSelEmailLogs] = useState<number[]>([]);
  const [selDevices, setSelDevices] = useState<number[]>([]);

  const toggleSel = <T extends string | number>(prev: T[], id: T): T[] =>
    prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];

  const execBulkDelete = async (
    endpoint: string,
    payload: Record<string, unknown>,
    label: string,
    clearFn: () => void
  ) => {
    setBulkDeleting(true);
    try {
      const res = await adminFetch<{ deletedCount: number }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      flash(`Permanently deleted ${res.deletedCount} ${label}(s) from database.`);
      clearFn();
      await loadAllAdminData();
    } catch (err) {
      flash(err instanceof Error ? err.message : `Bulk delete ${label} failed`, 'err');
    } finally {
      setBulkDeleting(false);
    }
  };

  // Admin Team, RBAC Roles, Devices, Sessions & Ownership state
  const [adminsList, setAdminsList] = useState<any[]>([]);
  const [rolesList, setRolesList] = useState<any[]>([]);
  const [permissionsCatalog, setPermissionsCatalog] = useState<any[]>([]);
  const [devicesList, setDevicesList] = useState<any[]>([]);
  const [sessionsList, setSessionsList] = useState<any[]>([]);
  const [ownershipClients, setOwnershipClients] = useState<any[]>([]);
  const [ownershipSearch, setOwnershipSearch] = useState('');
  const [ownershipFilter, setOwnershipFilter] = useState<'all' | 'verified' | 'pending_verification'>('all');

  const [createAdminEmail, setCreateAdminEmail] = useState('');
  const [createAdminName, setCreateAdminName] = useState('');
  const [createAdminUsername, setCreateAdminUsername] = useState('');
  const [createAdminPassword, setCreateAdminPassword] = useState('');
  const [createAdminRoleId, setCreateAdminRoleId] = useState<string>('');
  const [createAdminDeviceIds, setCreateAdminDeviceIds] = useState<number[]>([]);
  const [createAdminNotes, setCreateAdminNotes] = useState('');
  const [editingAdmin, setEditingAdmin] = useState<any | null>(null);
  const [showEditAdminPw, setShowEditAdminPw] = useState(false);
  const [adminActivityModal, setAdminActivityModal] = useState<any | null>(null);
  const [wipeConfirmPhrase, setWipeConfirmPhrase] = useState('');
  const [wipeBusy, setWipeBusy] = useState(false);

  const [newRoleName, setNewRoleName] = useState('');
  const [newRoleDesc, setNewRoleDesc] = useState('');
  const [newRolePerms, setNewRolePerms] = useState<string[]>(['dashboard.view', 'users.view', 'clients.view']);
  const [rolePermDrafts, setRolePermDrafts] = useState<Record<number, string[]>>({});

  const [newDeviceName, setNewDeviceName] = useState('');
  const [newDeviceType, setNewDeviceType] = useState<'browser' | 'desktop' | 'mobile' | 'terminal'>('browser');
  const [newDevicePlatform, setNewDevicePlatform] = useState('web');
  const [newDeviceAdminId, setNewDeviceAdminId] = useState<string>('');
  const [issuedTokenBanner, setIssuedTokenBanner] = useState<{
    deviceUid: string;
    token: string;
    isReplacement?: boolean;
  } | null>(null);
  const [deviceHistoryModal, setDeviceHistoryModal] = useState<{ device: any; logs: any[] } | null>(null);
  const [deletingDevice, setDeletingDevice] = useState<any | null>(null);
  const [deviceAssignTarget, setDeviceAssignTarget] = useState<Record<number, string>>({});
  const [deviceReassignTransfer, setDeviceReassignTransfer] = useState<Record<number, boolean>>({});
  const [clientReassignAdmin, setClientReassignAdmin] = useState<Record<number, string>>({});
  const [clientReassignDevice, setClientReassignDevice] = useState<Record<number, string>>({});

  // Create forms
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserName, setNewUserName] = useState('');
  const [newUserPhone, setNewUserPhone] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newUserBal, setNewUserBal] = useState('10000');
  const [newUserSubPaid, setNewUserSubPaid] = useState('0');

  const [newStratName, setNewStratName] = useState('');
  const [newStratSymbol, setNewStratSymbol] = useState('1HZ100V');
  const [newStratType, setNewStratType] = useState('DIGITOVER');
  const [newStratDesc, setNewStratDesc] = useState('');

  const [annTitle, setAnnTitle] = useState('');
  const [annMsg, setAnnMsg] = useState('');
  const [annSeverity, setAnnSeverity] = useState<'info' | 'important' | 'warning'>('info');
  const [annSendEmail, setAnnSendEmail] = useState(true);
  const [annRecipientMode, setAnnRecipientMode] = useState<'all' | 'selected'>('all');
  const [annSelectedUserIds, setAnnSelectedUserIds] = useState<number[]>([]);
  const [annRecipientSearch, setAnnRecipientSearch] = useState('');
  const [annRecipientsList, setAnnRecipientsList] = useState<
    Array<{
      id: number;
      email: string;
      full_name?: string;
      status?: string;
      role?: string;
      deriv_client_id?: string | null;
      demo_client_id?: string | null;
      email_verified?: boolean;
    }>
  >([]);
  const [annPreviewOpen, setAnnPreviewOpen] = useState(false);
  const [annPublishing, setAnnPublishing] = useState(false);
  const [annDragOver, setAnnDragOver] = useState(false);
  const annFileInputRef = useRef<HTMLInputElement | null>(null);
  const [annAttachments, setAnnAttachments] = useState<
    Array<{ id: string; name: string; mimeType: string; sizeBytes: number; ext: string; contentBase64: string }>
  >([]);
  const [annLastResult, setAnnLastResult] = useState<{
    totalRecipients: number;
    sentCount: number;
    queuedCount: number;
    failedCount: number;
  } | null>(null);

  // Inline balance & display name edit maps
  const [userBalances, setUserBalances] = useState<Record<number, string>>({});
  const [realBalances, setRealBalances] = useState<Record<number, string>>({});
  const [userNames, setUserNames] = useState<Record<number, string>>({});
  const [userPhones, setUserPhones] = useState<Record<number, string>>({});
  const [accountBalances, setAccountBalances] = useState<Record<number, string>>({});
  const [accountNames, setAccountNames] = useState<Record<number, string>>({});
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Re-authentication modal & Security Diagnostics state
  const [reauthOpen, setReauthOpen] = useState(false);
  const [reauthPassword, setReauthPassword] = useState('');
  const [reauthBusy, setReauthBusy] = useState(false);
  const [pendingReauthAction, setPendingReauthAction] = useState<(() => Promise<void>) | null>(null);
  const [diagnostics, setDiagnostics] = useState<any>(null);
  const [diagLoading, setDiagLoading] = useState(false);
  const [bwResetting, setBwResetting] = useState(false);

  const flash = (msg: string, type: 'ok' | 'err' = 'ok') => {
    setNotice({ msg, type });
    setTimeout(() => setNotice(null), 5000);
  };

  const hasPerm = useCallback(
    (perm: string) => isSuperAdmin || permissions.includes(perm),
    [isSuperAdmin, permissions]
  );

  const refreshBrowserDeviceStatus = useCallback(async () => {
    const st = await adminFetch<{ verified: boolean; device: any; reason?: string }>('/api/admin/devices/status').catch(() => ({
      verified: false,
      device: null,
      reason: 'check_failed',
    }));
    setBrowserDeviceStatus(st);
    if (st.verified && st.device) setCurrentDevice(st.device);
  }, []);

  useEffect(() => {
    Promise.all([
      adminFetch<{ bootstrapped: boolean }>('/api/admin/bootstrap-status').catch(() => ({ bootstrapped: true })),
      fetch('/api/admin/me', { credentials: 'include' })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      adminFetch<{ verified: boolean; device: any; reason?: string }>('/api/admin/devices/status').catch(() => ({
        verified: false,
        device: null,
      })),
    ])
      .then(([statusRes, meRes, devRes]) => {
        setBootstrapped(statusRes.bootstrapped);
        setBrowserDeviceStatus(devRes);
        if (meRes?.user) {
          setAdminUser(meRes.user);
          setPermissions(Array.isArray(meRes.permissions) ? meRes.permissions : []);
          setIsSuperAdmin(Boolean(meRes.isSuperAdmin || meRes.user.role === 'owner'));
          setCurrentDevice(meRes.currentDevice || devRes?.device || null);
          setAssignedDeviceIds(Array.isArray(meRes.assignedDeviceIds) ? meRes.assignedDeviceIds : []);
        }
      })
      .finally(() => setLoadingStatus(false));
  }, []);

  const loadAllAdminData = useCallback(async () => {
    if (!adminUser) return;
    try {
      const superFlag = isSuperAdmin || adminUser.role === 'owner';
      const canDash = superFlag || permissions.includes('dashboard.view');
      const canCashier = superFlag || permissions.includes('transactions.view');
      const canDevices = superFlag || permissions.includes('devices.view');
      const canSettings = superFlag || permissions.includes('settings.manage');

      const [ov, cash, comm, adminsRes, rolesRes, devRes, sessRes, ownRes, annRecRes] = await Promise.all([
        canDash ? adminFetch('/api/admin/overview') : Promise.resolve(null),
        canCashier ? adminFetch('/api/admin/cashier-logs').catch(() => ({ transactions: [] })) : Promise.resolve({ transactions: [] }),
        superFlag
          ? adminFetch(`/api/admin/commissions?date_from=${dateFrom}&date_to=${dateTo}`).catch(() => null)
          : Promise.resolve(null),
        superFlag ? adminFetch<{ admins: any[] }>('/api/admin/admins').catch(() => ({ admins: [] })) : Promise.resolve({ admins: [] }),
        superFlag
          ? adminFetch<{ roles: any[]; permissionsCatalog: any[] }>('/api/admin/roles').catch(() => ({ roles: [], permissionsCatalog: [] }))
          : Promise.resolve({ roles: [], permissionsCatalog: [] }),
        canDevices ? adminFetch<{ devices: any[] }>('/api/admin/devices').catch(() => ({ devices: [] })) : Promise.resolve({ devices: [] }),
        superFlag ? adminFetch<{ sessions: any[] }>('/api/admin/sessions').catch(() => ({ sessions: [] })) : Promise.resolve({ sessions: [] }),
        superFlag
          ? adminFetch<{ clients: any[] }>('/api/admin/ownership/clients').catch(() => ({ clients: [] }))
          : Promise.resolve({ clients: [] }),
        canSettings
          ? adminFetch<{ recipients: any[] }>('/api/admin/announcements/recipients').catch(() => ({ recipients: [] }))
          : Promise.resolve({ recipients: [] }),
      ]);

      setOverview(ov);
      setCashierLogs(cash.transactions || []);
      setCommData(comm);
      setAdminsList(adminsRes.admins || []);
      setRolesList(rolesRes.roles || []);
      setPermissionsCatalog(rolesRes.permissionsCatalog || []);
      const rDrafts: Record<number, string[]> = {};
      for (const r of rolesRes.roles || []) {
        rDrafts[r.id] = Array.isArray(r.permissions) ? r.permissions : [];
      }
      setRolePermDrafts(rDrafts);
      if (!createAdminRoleId && Array.isArray(rolesRes.roles)) {
        const defRole = rolesRes.roles.find((r: any) => r.slug !== 'super_admin');
        if (defRole) setCreateAdminRoleId(String(defRole.id));
      }

      setDevicesList(devRes.devices || []);
      setSessionsList(sessRes.sessions || []);
      setOwnershipClients(ownRes.clients || []);
      setAnnRecipientsList(annRecRes.recipients || []);
      setServerTrades(null);

      const uMap: Record<number, string> = {};
      const rMap: Record<number, string> = {};
      const nMap: Record<number, string> = {};
      const pMap: Record<number, string> = {};
      for (const u of ov?.users || []) {
        uMap[u.id] = String(Number(u.virtual_workspace_balance ?? 0).toFixed(2));
        nMap[u.id] = String(u.full_name ?? '');
        pMap[u.id] = String(u.phone ?? '');
        let realMain = 0;
        try {
          const rw = JSON.parse(u.real_wallets_json || '{}');
          realMain = Number(rw.main_usd ?? 0);
        } catch {
          realMain = 0;
        }
        rMap[u.id] = String(realMain.toFixed(2));
      }
      setUserBalances(uMap);
      setRealBalances(rMap);
      setUserNames(nMap);
      setUserPhones(pMap);

      const aMap: Record<number, string> = {};
      const anMap: Record<number, string> = {};
      for (const a of ov?.connectedAccounts || []) {
        aMap[a.id] = String(Number(a.last_known_balance ?? a.balance ?? 0).toFixed(2));
        anMap[a.id] = String(a.account_type ?? '');
      }
      setAccountBalances(aMap);
      setAccountNames(anMap);

      setAppName(ov?.branding?.appName || 'DERIV');
      setTagline(ov?.branding?.tagline || 'Precision Synthetic, CFD, Options & Crypto Exchange Terminal');
      setHeroTitle(ov?.branding?.heroTitle || 'Trade global markets on one precision platform');
      setHeroSubtitle(ov?.branding?.heroSubtitle || 'Real-time Deriv Synthetics, Forex CFDs, Options & Exchange');
      setHeroDescription(
        ov?.branding?.heroDescription ||
          'Trade CFDs, Options, Deriv Bot, SmartTrader, and Crypto Spot/Futures from a unified institutional terminal.'
      );
      setSupportEmail(ov?.branding?.supportEmail || 'support@deriv.com');
      setSupportPhone(ov?.branding?.supportPhone || '+44 20 8089 0000');
      setKesRate(String(ov?.global?.kesRate || 130));
      setTickerText(ov?.global?.tickerText || '');
      setAdminSlug(ov?.global?.adminPrivateSlug || 'pf-ops-9482');
      setDefaultVirtualBalance(String(ov?.global?.defaultVirtualBalance ?? 10000));
      setAllowRegistration(ov?.global?.allowRegistration !== false);
      setMaintenanceMode(Boolean(ov?.global?.maintenanceMode));

      if (ov?.zuritradeBridge) {
        setBridgeBaseUrl(ov.zuritradeBridge.baseUrl || 'https://zuri.dqianalyser.site');
        setBridgeMerchantName(ov.zuritradeBridge.merchantName || 'NIZOR LIMITED');
        setBridgeAccountNumber(ov.zuritradeBridge.accountNumber || 'NIO-S001FMFI');
        setBridgeEnabled(ov.zuritradeBridge.enabled !== false);
        setBridgeSecretSet(Boolean(ov.zuritradeBridge.webhookSecretSet));
        setBridgeEnvActive(Boolean(ov.zuritradeBridge.envSecretActive));
        setBridgeDbSecretSet(Boolean(ov.zuritradeBridge.dbSecretSet));
      }

      if (ov?.tradingEngine) {
        setEngineConfig({
          botWinRatePct: Number(ov.tradingEngine.botWinRatePct ?? 76),
          analyserWinRatePct: Number(ov.tradingEngine.analyserWinRatePct ?? 82),
          accuWinRatePct: Number(ov.tradingEngine.accuWinRatePct ?? 78),
          manualOptionsWinRatePct: Number(ov.tradingEngine.manualOptionsWinRatePct ?? 68),
          siteSettlementForLockedReal: ov.tradingEngine.siteSettlementForLockedReal !== false,
          liveMicroTickEnabled: ov.tradingEngine.liveMicroTickEnabled !== false,
        });
      }

      const insts = Array.isArray(ov?.instruments) ? ov.instruments : [];
      setInstrumentsList(insts);
      const iMap: Record<
        string,
        { display_name: string; price: string; spread: string; min_stake: string; max_stake: string; is_active: boolean }
      > = {};
      for (const item of insts) {
        iMap[item.symbol] = {
          display_name: String(item.display_name || item.symbol),
          price: String(Number(item.price ?? 0)),
          spread: String(Number(item.spread ?? 0.5)),
          min_stake: String(Number(item.min_stake ?? 0.35)),
          max_stake: String(Number(item.max_stake ?? 50000)),
          is_active: item.is_active !== false,
        };
      }
      setInstrumentEdits(iMap);

      if (comm) {
        setDerivAppId(comm.config?.derivAppId || '');
        setMarkupPct(String(comm.config?.markupPercentage ?? 2.0));
        setAffiliateLink(comm.config?.affiliateLink || 'https://t.deriv.link?t=FSDRTFVTSKPA');
        setAffiliateCode(comm.config?.affiliateCode || 'VNMH2VHBRTFN');
        setAffiliateTier(String(comm.config?.affiliateTierRate ?? 30));
      }
    } catch (err) {
      if (err instanceof Error && (err.message.includes('401') || err.message.includes('DEVICE_') || err.message.includes('SESSION_'))) {
        setAdminUser(null);
      }
    }
  }, [adminUser, isSuperAdmin, permissions, dateFrom, dateTo, createAdminRoleId]);

  useEffect(() => {
    loadAllAdminData();
  }, [loadAllAdminData]);

  const handleBootstrapOrLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    try {
      const path = bootstrapped ? '/api/admin/login' : '/api/admin/bootstrap';
      const res = await adminFetch<any>(path, {
        method: 'POST',
        body: JSON.stringify({ email: authEmail, password: authPassword, full_name: authName }),
      });
      setAdminUser(res.user);
      setPermissions(Array.isArray(res.permissions) ? res.permissions : []);
      setIsSuperAdmin(Boolean(res.isSuperAdmin || res.user?.role === 'owner'));
      setCurrentDevice(res.currentDevice || null);
      setAssignedDeviceIds(Array.isArray(res.assignedDeviceIds) ? res.assignedDeviceIds : []);
      setAuthPassword('');
      setBootstrapped(true);
      flash('Signed in to Administrator Console');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Authentication failed';
      if (msg.toLowerCase().includes('enroll')) {
        setEnrollOpen(true);
      }
      flash(msg, 'err');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleEnrollDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    setEnrollBusy(true);
    try {
      const resp = await fetch('/api/admin/devices/enroll', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({
          enrollmentToken: enrollToken.trim(),
          deviceLabel: enrollLabel.trim() || undefined,
          email: enrollEmail.trim() || authEmail.trim() || undefined,
          password: enrollPassword || authPassword || undefined,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        if (data?.code === 'REENROLL_CREDENTIALS_REQUIRED') {
          setEnrollNeedsCreds(true);
        }
        throw new Error(data.error || `Enrollment failed (${resp.status})`);
      }
      setEnrollToken('');
      setEnrollPassword('');
      setEnrollNeedsCreds(false);
      setEnrollOpen(false);
      await refreshBrowserDeviceStatus();
      flash(`Device ${data.device?.device_uid || ''} cryptographically verified and bound to this browser`);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Device enrollment failed', 'err');
    } finally {
      setEnrollBusy(false);
    }
  };

  const handleSignOutOwner = async () => {
    await fetch('/api/admin/logout', {
      method: 'POST',
      credentials: 'include',
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    }).catch(() => {});
    currentAdminReauthToken = '';
    setAdminUser(null);
    setPermissions([]);
    setIsSuperAdmin(false);
    setAssignedDeviceIds([]);
    setOverview(null);
    setDiagnostics(null);
    setAdminsList([]);
    setRolesList([]);
    setDevicesList([]);
    setSessionsList([]);
    setOwnershipClients([]);
  };

  const loadDiagnostics = useCallback(async () => {
    if (!adminUser) return;
    setDiagLoading(true);
    try {
      const diag = await adminFetch('/api/admin/diagnostics');
      setDiagnostics(diag);
    } catch {
      // ignore
    } finally {
      setDiagLoading(false);
    }
  }, [adminUser]);

  useEffect(() => {
    if (tab === 'security') {
      loadDiagnostics();
    }
  }, [tab, loadDiagnostics]);

  const runWithReauth = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (err) {
      if (err instanceof AdminReauthRequiredError) {
        setPendingReauthAction(() => action);
        setReauthOpen(true);
        return;
      }
      flash(err instanceof Error ? err.message : 'Operation failed', 'err');
    }
  };

  const handleConfirmReauth = async (e: React.FormEvent) => {
    e.preventDefault();
    setReauthBusy(true);
    try {
      const res = await adminFetch<{ reauthToken: string }>('/api/admin/reauth', {
        method: 'POST',
        body: JSON.stringify({ password: reauthPassword }),
      });
      currentAdminReauthToken = res.reauthToken;
      setReauthPassword('');
      setReauthOpen(false);
      const retry = pendingReauthAction;
      setPendingReauthAction(null);
      if (retry) {
        await retry();
      }
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Re-authentication failed', 'err');
    } finally {
      setReauthBusy(false);
    }
  };

  const openUserActivity = async (userId: number) => {
    setActivityLoading(true);
    try {
      const data = await adminFetch(`/api/admin/users/${userId}/activity`);
      setActivityData(data);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to load trader activity', 'err');
    } finally {
      setActivityLoading(false);
    }
  };

  const handleDownloadExport = async (url: string, filename: string) => {
    try {
      const resp = await fetch(url, { credentials: 'include' });
      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        throw new Error(data.error || `Export failed (${resp.status})`);
      }
      const blob = await resp.blob();
      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(blobUrl);
      flash(`Downloaded ${filename}`);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Export failed', 'err');
    }
  };

  if (loadingStatus) {
    return (
      <div className="min-h-screen bg-[#F4F6F9] text-slate-900 dark:bg-[#0E1117] dark:text-slate-100 flex items-center justify-center">
        <p className="text-sm text-slate-500 dark:text-slate-400">Loading Administrator Console...</p>
      </div>
    );
  }

  if (!adminUser) {
    return (
      <div className="min-h-screen bg-[#F4F6F9] text-slate-900 dark:bg-[#0E1117] dark:text-slate-100 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-white border border-slate-200 shadow-sm dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-3xl p-7 space-y-6">
          <div className="flex items-center justify-between gap-2">
            <TradeDerivLogo variant={theme} size="sm" />
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={toggleTheme}
                aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
                title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
                className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 dark:bg-white/[0.06] dark:hover:bg-white/[0.12] dark:text-slate-300 cursor-pointer transition-colors"
              >
                {theme === 'dark' ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
              </button>
              <button
                type="button"
                onClick={onReturnToSite}
                className="text-xs text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Trader Site
              </button>
            </div>
          </div>

          <div>
            <h1 className="font-display text-xl font-bold text-slate-900 dark:text-white">
              {bootstrapped ? 'Administrator Console Sign In' : 'First-Run Owner Bootstrap'}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {bootstrapped
                ? 'Authorized platform administrators only. Blocked trial lockouts reset automatically after 5 minutes.'
                : 'Initialize the primary DERIV platform owner account.'}
            </p>
          </div>

          {notice && (
            <div
              className={`p-3 rounded-xl text-xs font-semibold border ${
                notice.type === 'err'
                  ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-[#FF444F]/15 dark:text-[#FF444F] dark:border-[#FF444F]/30'
                  : 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-[#00A878]/15 dark:text-[#00A878] dark:border-[#00A878]/30'
              }`}
            >
              {notice.msg}
            </div>
          )}

          <div className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] flex items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-2 min-w-0">
              <Laptop className={`w-3.5 h-3.5 shrink-0 ${browserDeviceStatus.verified ? 'text-[#00A878]' : 'text-amber-500 dark:text-amber-400'}`} />
              <span className="truncate text-slate-700 dark:text-slate-300">
                {browserDeviceStatus.verified && browserDeviceStatus.device
                  ? `Verified Device: ${browserDeviceStatus.device.device_uid}`
                  : 'Unregistered Device (Super Admin Bypass Only)'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setEnrollOpen((v) => !v)}
              className="text-[11px] font-bold text-[#FF444F] hover:underline shrink-0 cursor-pointer"
            >
              {enrollOpen ? 'Hide' : browserDeviceStatus.verified ? 'Re-Enroll' : 'Enroll Device'}
            </button>
          </div>

          <form onSubmit={handleBootstrapOrLogin} className="space-y-4">
            {!bootstrapped && (
              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Owner Name</label>
                <input
                  type="text"
                  required
                  value={authName}
                  onChange={(e) => setAuthName(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-sm outline-none focus:border-[#FF444F]"
                />
              </div>
            )}
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Administrator Email</label>
              <input
                type="email"
                required
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-sm outline-none focus:border-[#FF444F]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 dark:text-slate-400 mb-1">Password</label>
              <input
                type="password"
                required
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-sm outline-none focus:border-[#FF444F]"
              />
            </div>
            <button
              type="submit"
              disabled={authBusy}
              className="w-full py-3 rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white font-bold text-sm cursor-pointer transition-colors"
            >
              {authBusy ? 'Authenticating...' : bootstrapped ? 'Sign In to MIS' : 'Create Owner Account'}
            </button>
          </form>

          {bootstrapped && enrollOpen && (
            <form onSubmit={handleEnrollDevice} className="pt-4 border-t border-slate-200 dark:border-[#262C3A] space-y-3 text-xs">
              <div className="flex items-center gap-2 font-bold text-slate-800 dark:text-slate-200">
                <KeyRound className="w-4 h-4 text-[#00A878]" />
                <span>Cryptographic Device Enrollment / Replacement</span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Paste the one-time enrollment token issued by the Super Admin to bind a signed cryptographic credential to this browser.
              </p>
              <input
                type="text"
                required
                placeholder="One-time token (tdv_enr_...)"
                value={enrollToken}
                onChange={(e) => setEnrollToken(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num outline-none focus:border-[#FF444F]"
              />
              <input
                type="text"
                placeholder="Device Label (e.g. Ops Terminal Chrome)"
                value={enrollLabel}
                onChange={(e) => setEnrollLabel(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white outline-none focus:border-[#FF444F]"
              />
              {enrollNeedsCreds && (
                <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 dark:bg-amber-500/10 dark:border-amber-500/30 space-y-2">
                  <p className="text-[11px] text-amber-800 dark:text-amber-300 font-semibold">
                    Device replacement requires administrator email &amp; password verification:
                  </p>
                  <input
                    type="email"
                    required
                    placeholder="Admin Email"
                    value={enrollEmail}
                    onChange={(e) => setEnrollEmail(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                  />
                  <input
                    type="password"
                    required
                    placeholder="Admin Password"
                    value={enrollPassword}
                    onChange={(e) => setEnrollPassword(e.target.value)}
                    className="w-full px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                  />
                </div>
              )}
              <button
                type="submit"
                disabled={enrollBusy}
                className="w-full py-2.5 rounded-full bg-[#00A878] hover:bg-[#00966B] text-white font-bold cursor-pointer transition-colors"
              >
                {enrollBusy ? 'Verifying Credential...' : 'Verify & Enroll This Device'}
              </button>
            </form>
          )}
        </div>
      </div>
    );
  }

  const allNavItems: Array<{
    id: AdminTab;
    label: string;
    icon: React.ComponentType<any>;
    visible: boolean;
  }> = [
    { id: 'overview', label: 'MIS Overview', icon: LayoutDashboard, visible: hasPerm('dashboard.view') },
    { id: 'admins', label: 'Admins & RBAC', icon: ShieldCheck, visible: isSuperAdmin },
    { id: 'devices', label: 'Devices & Ownership', icon: Laptop, visible: hasPerm('devices.view') },
    { id: 'quantum', label: 'Quantum Analyser', icon: Cpu, visible: isSuperAdmin },
    { id: 'mt5', label: 'MT5 Terminal', icon: CandlestickChart, visible: isSuperAdmin || hasPerm('clients.view') || hasPerm('markets.manage') },
    { id: 'commissions', label: 'Commissions & Markup', icon: DollarSign, visible: isSuperAdmin },
    { id: 'users', label: 'Users CRUD', icon: Users, visible: hasPerm('users.view') },
    { id: 'accounts', label: 'Connected Deriv', icon: Link2, visible: hasPerm('clients.view') },
    { id: 'engine', label: 'Trading Engine Control', icon: Sliders, visible: hasPerm('engine.manage') },
    { id: 'markets', label: 'Instruments & Pricing', icon: BarChart3, visible: hasPerm('markets.manage') },
    { id: 'strategies', label: 'Bot Strategies', icon: Bot, visible: hasPerm('strategies.manage') },
    {
      id: 'orders',
      label: 'Orders Oversight',
      icon: Activity,
      visible: hasPerm('clients.view') || hasPerm('reports.view') || hasPerm('users.view'),
    },
    { id: 'cashier', label: 'Cashier Logs', icon: Wallet, visible: hasPerm('transactions.view') },
    { id: 'settings', label: 'Global Settings', icon: Settings, visible: isSuperAdmin },
    { id: 'announcements', label: 'Announcements', icon: Megaphone, visible: hasPerm('settings.manage') },
    { id: 'logs', label: 'Audit & Email Logs', icon: FileText, visible: hasPerm('audit_logs.view') },
    { id: 'security', label: 'Security & Diagnostics', icon: Shield, visible: isSuperAdmin },
  ];

  const navItems = allNavItems.filter((item) => item.visible);
  const activeTab: AdminTab = navItems.some((item) => item.id === tab)
    ? tab
    : navItems[0]?.id || 'overview';

  const kpis = overview?.kpis || {};

  return (
    <div className="min-h-screen bg-[#F4F6F9] text-slate-900 dark:bg-[#0E1117] dark:text-slate-100 flex flex-col lg:flex-row">
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-900/50 backdrop-blur-xs lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-64 bg-white border-r border-slate-200 dark:bg-[#151820] dark:border-[#262C3A] flex flex-col transform transition-transform lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="px-5 py-4 border-b border-slate-200 dark:border-[#262C3A] flex items-center justify-between">
          <TradeDerivLogo variant={theme} size="sm" />
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden p-1 text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setTab(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap ${
                  activeTab === item.id
                    ? 'bg-[#FF444F] text-white shadow-xs'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/[0.06] dark:hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-slate-200 dark:border-[#262C3A] space-y-2">
          <div className="px-2.5 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] space-y-1 text-[11px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-slate-700 dark:text-slate-300 truncate">{adminUser.email}</span>
              <span
                className={`px-2 py-0.5 rounded font-bold uppercase text-[9px] shrink-0 ${
                  isSuperAdmin
                    ? 'bg-rose-50 text-[#FF444F] dark:bg-[#FF444F]/20 dark:text-[#FF444F]'
                    : 'bg-emerald-50 text-[#00A878] dark:bg-[#00A878]/20 dark:text-[#00A878]'
                }`}
              >
                {isSuperAdmin ? 'Super Admin' : adminUser.admin_role_name || adminUser.role}
              </span>
            </div>
            {currentDevice?.device_uid && (
              <div className="flex items-center gap-1 text-[10px] font-mono-num text-[#00A878]">
                <Laptop className="w-3 h-3 shrink-0" />
                <span className="truncate">{currentDevice.device_uid}</span>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onReturnToSite}
            className="w-full py-2.5 px-3 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-700 dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:text-slate-200 text-xs font-semibold flex items-center gap-2 cursor-pointer transition-colors"
          >
            <ArrowLeft className="w-4 h-4" /> Return to Trader Site
          </button>
          <button
            type="button"
            onClick={handleSignOutOwner}
            className="w-full py-2.5 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-[#FF444F] dark:bg-[#FF444F]/10 dark:hover:bg-[#FF444F]/20 text-xs font-semibold flex items-center gap-2 cursor-pointer transition-colors"
          >
            <LogOut className="w-4 h-4" /> Sign Out Console
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        <header className="px-4 sm:px-6 py-3.5 bg-white/95 backdrop-blur-sm border-b border-slate-200 dark:bg-[#151820]/95 dark:border-[#262C3A] flex items-center justify-between gap-3 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation drawer"
              className="lg:hidden p-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:text-slate-200 cursor-pointer"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="min-w-0 flex items-center gap-2.5">
              <h1 className="font-display text-base font-bold text-slate-900 dark:text-white truncate">
                {navItems.find((n) => n.id === tab)?.label}
              </h1>
              <span className="hidden sm:inline-flex px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-slate-600 dark:bg-white/[0.06] dark:border-white/[0.08] dark:text-slate-300 text-[10px] font-semibold uppercase tracking-wide whitespace-nowrap">
                {isSuperAdmin ? 'Super Admin' : adminUser.admin_role_name || adminUser.role}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
              title={`Theme: ${theme === 'dark' ? 'Dark' : 'Light'} (click to switch)`}
              className="px-3 py-1.5 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:text-slate-200 dark:border-white/[0.08] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
            >
              {theme === 'dark' ? <Sun className="w-3.5 h-3.5 text-amber-400" /> : <Moon className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{theme === 'dark' ? 'Light' : 'Dark'}</span>
            </button>
            <button
              type="button"
              onClick={loadAllAdminData}
              className="px-3 py-1.5 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:text-slate-200 dark:border-white/[0.08] text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Refresh MIS
            </button>
          </div>
        </header>

        {/* Mobile Quick-Access MIS Tab Strip */}
        <nav className="lg:hidden px-3 py-2 bg-white border-b border-slate-200 dark:bg-[#151820] dark:border-[#262C3A] flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`px-3 py-1.5 rounded-xl text-[11px] font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors ${
                  activeTab === item.id
                    ? 'bg-[#FF444F] text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-white/[0.06] dark:text-slate-300'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {notice && (
          <div className="mx-4 sm:mx-6 mt-4">
            <div
              className={`p-3 rounded-xl text-xs font-semibold border ${
                notice.type === 'err'
                  ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-[#FF444F]/15 dark:text-[#FF444F] dark:border-[#FF444F]/30'
                  : 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-[#00A878]/15 dark:text-[#00A878] dark:border-[#00A878]/30'
              }`}
            >
              {notice.msg}
            </div>
          </div>
        )}

        <main className="p-5 sm:p-6 space-y-6">
          {/* 1. Overview */}
          {activeTab === 'overview' && (
            <div className="space-y-6">
              {!isSuperAdmin && (
                <div className="p-4 rounded-2xl bg-white border border-emerald-200 shadow-xs dark:bg-[#161A23] dark:border-[#00A878]/30 dark:shadow-none flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div>
                    <p className="font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-[#00A878]" />
                      Device-Bound Delegated Scope Active ({adminUser.admin_role_name || 'Delegated Admin'})
                    </p>
                    <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                      Statistics and client records below reflect strictly your authorized client scope
                      {currentDevice?.device_uid ? ` · Active Verified Device: ${currentDevice.device_uid}` : ''}.
                    </p>
                  </div>
                  <span className="px-2.5 py-1 rounded-full bg-emerald-50 text-[#00A878] dark:bg-[#00A878]/15 font-mono-num text-[11px] font-bold">
                    {assignedDeviceIds.length} Assigned Device{assignedDeviceIds.length === 1 ? '' : 's'}
                  </span>
                </div>
              )}

              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                {[
                  { label: isSuperAdmin ? 'Total Traders' : 'Scoped Traders', val: kpis.totalUsers ?? 0 },
                  { label: 'Real / Demo Accounts', val: `${kpis.realAccounts ?? 0} / ${kpis.demoAccounts ?? 0}` },
                  { label: 'Gross Order Volume', val: `$${Number(kpis.grossVolume || 0).toFixed(2)}` },
                  { label: 'Total Deposits / Withdrawals', val: `$${Number(kpis.totalDeposits || 0).toFixed(0)} / $${Number(kpis.totalWithdrawals || 0).toFixed(0)}` },
                  ...(isSuperAdmin
                    ? [
                        {
                          label: 'Subscription Paid / Bal Due',
                          val: `$${Number(kpis.totalSubscriptionPaidUsd || 0).toFixed(2)} / $${Number(
                            kpis.totalSubscriptionBalanceDueUsd || 0
                          ).toFixed(2)}`,
                        },
                      ]
                    : []),
                ].map((c) => (
                  <div key={c.label} className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none">
                    <p className="text-xs text-slate-500 dark:text-slate-400">{c.label}</p>
                    <p className="font-mono-num tabular-nums text-xl font-bold text-slate-900 dark:text-white mt-1">{c.val}</p>
                  </div>
                ))}
              </div>

              <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none space-y-2 text-xs">
                <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white mb-2">Deriv Cluster Diagnostics</h2>
                <p>WebSocket Status: <strong>{kpis.derivDiagnostics?.connected ? 'Connected' : 'Fallback Active'}</strong></p>
                <p>Endpoint: <span className="font-mono-num text-slate-500 dark:text-slate-400">{kpis.derivDiagnostics?.endpoint || 'wss://api.derivws.com/trading/v1/options/ws/public'}</span></p>
                <p>
                  Active Subscriptions:{' '}
                  <strong className="font-mono-num">
                    {kpis.derivDiagnostics?.subscribedSymbolsCount ??
                      (Array.isArray(kpis.derivDiagnostics?.subscribedSymbols)
                        ? kpis.derivDiagnostics.subscribedSymbols.length
                        : kpis.derivDiagnostics?.subscribedSymbols) ??
                      0}
                  </strong>
                </p>
              </div>

              {/* Quantum Analyser & DBOT Multi-User Analytics (Admin Only) */}
              {overview?.quantumAnalytics && (() => {
                const qa: AdminQuantumAnalytics = overview.quantumAnalytics;
                const modes = [
                  { key: 'demo', title: 'Demo Account Performance', badgeClass: 'bg-sky-50 text-sky-700 dark:bg-sky-500/15 dark:text-sky-400', data: qa.demo },
                  { key: 'real', title: 'Real Broker Performance', badgeClass: 'bg-rose-50 text-[#FF444F] dark:bg-[#FF444F]/15 dark:text-[#FF444F]', data: qa.real },
                ];
                return (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                          <BarChart3 className="w-4 h-4 text-[#FF444F]" />
                          Quantum Analyser &amp; DBOT Execution Analytics (Settled Outcomes Only)
                        </h2>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                          Strict Demo vs Real isolation · Win Rate = Confirmed Wins / Total Settled Trades · Independent 3-trade &amp; 4-trade reporting cycles
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2 text-[11px] font-mono-num">
                        <span className="px-2.5 py-1 rounded bg-white border border-slate-200 text-slate-700 dark:bg-white/[0.06] dark:border-white/[0.08] dark:text-slate-300">
                          Predictions: {qa.predictionsCount} (Active {qa.activePredictionsCount} · Expired {qa.expiredPredictionsCount} · Stopped {qa.stoppedPredictionsCount})
                        </span>
                        <span className="px-2.5 py-1 rounded bg-amber-50 border border-amber-200 text-amber-800 dark:bg-amber-500/10 dark:border-amber-500/20 dark:text-amber-300">
                          Expired Blocked: {qa.blockedExpiredAttemptsCount}
                        </span>
                        <span className="px-2.5 py-1 rounded bg-white border border-slate-200 text-slate-700 dark:bg-white/[0.06] dark:border-white/[0.08] dark:text-slate-300">
                          Runs: Active {qa.activeRunsCount} · Completed {qa.completedRunsCount} · Stopped {qa.stoppedRunsCount}
                        </span>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      {modes.map(({ key, title, badgeClass, data }) => (
                        <div key={key} className="p-5 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none space-y-3 text-xs">
                          <div className="flex items-center justify-between">
                            <span className="font-display text-sm font-bold text-slate-900 dark:text-white">{title}</span>
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${badgeClass}`}>
                              {key}
                            </span>
                          </div>
                          <div className="grid grid-cols-3 gap-2.5">
                            <div className="p-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]">
                              <span className="text-[10px] text-slate-500 dark:text-slate-400 block">Settled Win Rate</span>
                              <strong className="font-mono-num text-base text-[#00A878]">{data.winRate.toFixed(2)}%</strong>
                              <span className="text-[10px] text-slate-500 dark:text-slate-400 block mt-0.5">
                                {data.wins}W / {data.losses}L ({data.settledTrades} settled)
                              </span>
                            </div>
                            <div className="p-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]">
                              <span className="text-[10px] text-slate-500 dark:text-slate-400 block">Net Profit / Stake</span>
                              <strong className={`font-mono-num text-base ${data.netProfit >= 0 ? 'text-[#00A878]' : 'text-[#FF444F]'}`}>
                                {data.netProfit >= 0 ? '+' : ''}${data.netProfit.toFixed(2)}
                              </strong>
                              <span className="text-[10px] text-slate-500 dark:text-slate-400 block mt-0.5">
                                Stake ${data.totalStake.toFixed(2)} · Gross ${data.grossPayout.toFixed(2)}
                              </span>
                            </div>
                            <div className="p-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]">
                              <span className="text-[10px] text-slate-500 dark:text-slate-400 block">Pending / Failed</span>
                              <strong className="font-mono-num text-base text-slate-800 dark:text-slate-200">
                                {data.pendingTrades} / {data.failedAttempts}
                              </strong>
                              <span className="text-[10px] text-slate-500 dark:text-slate-400 block mt-0.5">ROI {data.roiPct.toFixed(2)}%</span>
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-2.5">
                            <div className="p-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]">
                              <span className="text-[10px] text-slate-500 dark:text-slate-400 block">MATCHES (DIGITMATCH)</span>
                              <span className="font-mono-num font-bold text-slate-900 dark:text-white">
                                {data.matches.winRate.toFixed(2)}% ({data.matches.wins}/{data.matches.settledTrades})
                              </span>
                              <span className="text-[10px] text-slate-500 dark:text-slate-400 block">
                                Net {data.matches.netProfit >= 0 ? '+' : ''}${data.matches.netProfit.toFixed(2)}
                              </span>
                            </div>
                            <div className="p-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]">
                              <span className="text-[10px] text-slate-500 dark:text-slate-400 block">DIFFERS (DIGITDIFF)</span>
                              <span className="font-mono-num font-bold text-slate-900 dark:text-white">
                                {data.differs.winRate.toFixed(2)}% ({data.differs.wins}/{data.differs.settledTrades})
                              </span>
                              <span className="text-[10px] text-slate-500 dark:text-slate-400 block">
                                Net {data.differs.netProfit >= 0 ? '+' : ''}${data.differs.netProfit.toFixed(2)}
                              </span>
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-2.5 pt-1 border-t border-slate-200 dark:border-[#262C3A]">
                            <div>
                              <span className="text-[10px] text-slate-500 dark:text-slate-400 block">3-Trade Cycles (Target &ge; 2/3)</span>
                              <span className="font-mono-num font-semibold">
                                {data.reportingCycles.threeTrade.targetHitCount}/{data.reportingCycles.threeTrade.completeCyclesCount} hit · Avg {data.reportingCycles.threeTrade.avgCycleWinRatePct.toFixed(1)}%
                              </span>
                              {data.reportingCycles.threeTrade.remainderTrades > 0 && (
                                <span className="text-[10px] text-slate-500 dark:text-slate-400 block">+{data.reportingCycles.threeTrade.remainderTrades} pending next cycle</span>
                              )}
                            </div>
                            <div>
                              <span className="text-[10px] text-slate-500 dark:text-slate-400 block">4-Trade Cycles (Target &ge; 3/4, Cross-Run)</span>
                              <span className="font-mono-num font-semibold">
                                {data.reportingCycles.fourTrade.targetHitCount}/{data.reportingCycles.fourTrade.completeCyclesCount} hit · Avg {data.reportingCycles.fourTrade.avgCycleWinRatePct.toFixed(1)}%
                              </span>
                              {data.reportingCycles.fourTrade.remainderTrades > 0 && (
                                <span className="text-[10px] text-slate-500 dark:text-slate-400 block">+{data.reportingCycles.fourTrade.remainderTrades} pending next cycle</span>
                              )}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>

                    {qa.perUserBreakdown.length > 0 && (
                      <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl overflow-x-auto">
                        <div className="px-4 py-3 border-b border-slate-200 dark:border-[#262C3A] flex items-center justify-between">
                          <h3 className="font-display text-xs font-bold text-slate-900 dark:text-white">Per-User Quantum &amp; DBOT Isolation Breakdown</h3>
                          <span className="text-[11px] text-slate-500 dark:text-slate-400">{qa.perUserBreakdown.length} users</span>
                        </div>
                        <table className="w-full text-xs">
                          <thead>
                            <tr className="border-b border-slate-200 dark:border-[#262C3A] bg-slate-50/80 dark:bg-[#11151D] text-slate-500 dark:text-slate-400">
                              <th className="text-left px-4 py-2.5">Trader</th>
                              <th className="text-right px-4 py-2.5">Demo Settled (W/L)</th>
                              <th className="text-right px-4 py-2.5">Demo Win % / Net</th>
                              <th className="text-right px-4 py-2.5">Real Settled (W/L)</th>
                              <th className="text-right px-4 py-2.5">Real Win % / Net</th>
                              <th className="text-right px-4 py-2.5">Preds (Exp)</th>
                              <th className="text-right px-4 py-2.5">Runs (A/C/S)</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200 dark:divide-[#262C3A]">
                            {qa.perUserBreakdown.map((u) => (
                              <tr key={u.userId} className="hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                                <td className="px-4 py-2.5">
                                  <strong className="text-slate-900 dark:text-white">{u.fullName}</strong>
                                  {u.email && <span className="block text-[10px] text-slate-500 dark:text-slate-400">{u.email}</span>}
                                </td>
                                <td className="px-4 py-2.5 text-right font-mono-num">
                                  {u.demo.settledTrades} ({u.demo.wins}/{u.demo.losses})
                                </td>
                                <td className="px-4 py-2.5 text-right font-mono-num">
                                  {u.demo.winRate.toFixed(1)}% ·{' '}
                                  <span className={u.demo.netProfit >= 0 ? 'text-[#00A878]' : 'text-[#FF444F]'}>
                                    {u.demo.netProfit >= 0 ? '+' : ''}${u.demo.netProfit.toFixed(2)}
                                  </span>
                                </td>
                                <td className="px-4 py-2.5 text-right font-mono-num">
                                  {u.real.settledTrades} ({u.real.wins}/{u.real.losses})
                                </td>
                                <td className="px-4 py-2.5 text-right font-mono-num">
                                  {u.real.winRate.toFixed(1)}% ·{' '}
                                  <span className={u.real.netProfit >= 0 ? 'text-[#00A878]' : 'text-[#FF444F]'}>
                                    {u.real.netProfit >= 0 ? '+' : ''}${u.real.netProfit.toFixed(2)}
                                  </span>
                                </td>
                                <td className="px-4 py-2.5 text-right font-mono-num">
                                  {u.predictionsCount} ({u.expiredPredictionsCount})
                                </td>
                                <td className="px-4 py-2.5 text-right font-mono-num">
                                  {u.activeRunsCount}/{u.completedRunsCount}/{u.stoppedRunsCount}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      {qa.perInstrumentBreakdown.length > 0 && (
                        <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-4 space-y-2 text-xs">
                          <h3 className="font-display text-xs font-bold text-slate-900 dark:text-white">Instrument Breakdown</h3>
                          <div className="divide-y divide-slate-200 dark:divide-[#262C3A]">
                            {qa.perInstrumentBreakdown.map((inst) => (
                              <div key={inst.symbol} className="py-2 flex items-center justify-between font-mono-num">
                                <span className="font-bold text-slate-900 dark:text-white">{inst.symbol}</span>
                                <span className="text-slate-600 dark:text-slate-300">
                                  Demo: {inst.demo.wins}/{inst.demo.settledTrades} ({inst.demo.winRate.toFixed(1)}%) · Real: {inst.real.wins}/{inst.real.settledTrades} ({inst.real.winRate.toFixed(1)}%)
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {qa.recentStakeProgressions.length > 0 && (
                        <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-4 space-y-2 text-xs">
                          <h3 className="font-display text-xs font-bold text-slate-900 dark:text-white">Recent Stake Progression Audit</h3>
                          <div className="divide-y divide-slate-200 dark:divide-[#262C3A] max-h-56 overflow-y-auto">
                            {qa.recentStakeProgressions.slice(0, 12).map((p: any) => (
                              <div key={p.id} className="py-1.5 flex items-center justify-between font-mono-num text-[11px]">
                                <span className="text-slate-600 dark:text-slate-300 truncate max-w-[200px]">
                                  {p.user_email || `User #${p.user_id}`} · {p.reason}
                                </span>
                                <span className="text-amber-700 dark:text-amber-300">
                                  ${Number(p.previous_stake).toFixed(2)} &rarr; ${Number(p.new_stake).toFixed(2)} ({p.trades_remaining} left)
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>
          )}

          {/* 1b. Super Admin: Administrator Management & Dynamic RBAC Matrix */}
          {activeTab === 'admins' && isSuperAdmin && (
            <div className="space-y-6">
              {/* Add Existing Email as Administrator (Owner Only) */}
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  await runWithReauth(async () => {
                    await adminFetch('/api/admin/admins', {
                      method: 'POST',
                      body: JSON.stringify({
                        email: createAdminEmail.trim(),
                        admin_role_id: createAdminRoleId ? Number(createAdminRoleId) : undefined,
                        deviceIds: createAdminDeviceIds,
                        notes: createAdminNotes,
                      }),
                    });
                    setCreateAdminEmail('');
                    setCreateAdminDeviceIds([]);
                    setCreateAdminNotes('');
                    await loadAllAdminData();
                    flash('Existing account promoted to delegated administrator');
                  });
                }}
                className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-5 space-y-4 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <UserPlus className="w-4 h-4 text-[#FF444F]" /> Add Existing Email as Administrator (Owner Only)
                    </h2>
                    <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                      Only the Owner can grant admin privileges to an existing registered user email, or remove admin privileges so they revert to trading only.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                      Existing Registered User Email
                    </label>
                    <input
                      type="email"
                      required
                      list="existing-trader-emails"
                      placeholder="Select or enter existing user email"
                      value={createAdminEmail}
                      onChange={(e) => setCreateAdminEmail(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white outline-none focus:border-[#FF444F]"
                    />
                    <datalist id="existing-trader-emails">
                      {(overview?.users || [])
                        .filter((u: any) => !['admin', 'owner'].includes(String(u.role || '').toLowerCase()))
                        .map((u: any) => (
                          <option key={u.id} value={u.email}>
                            {u.full_name} ({u.email})
                          </option>
                        ))}
                    </datalist>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                      Assign RBAC Role
                    </label>
                    <select
                      value={createAdminRoleId}
                      onChange={(e) => setCreateAdminRoleId(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white outline-none focus:border-[#FF444F]"
                    >
                      {rolesList
                        .filter((r: any) => r.slug !== 'super_admin')
                        .map((r: any) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                    </select>
                  </div>
                </div>

                {devicesList.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Assign Authorized Devices (optional):</p>
                    <div className="flex flex-wrap gap-2">
                      {devicesList.map((d: any) => {
                        const checked = createAdminDeviceIds.includes(d.id);
                        return (
                          <label
                            key={d.id}
                            className={`px-3 py-1.5 rounded-xl border cursor-pointer flex items-center gap-2 transition-colors ${
                              checked
                                ? 'bg-emerald-50 border-emerald-300 text-emerald-900 dark:bg-[#00A878]/15 dark:border-[#00A878]/40 dark:text-white'
                                : 'bg-[#F8FAFC] border-slate-200 text-slate-700 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-slate-300'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                setCreateAdminDeviceIds((prev) =>
                                  e.target.checked ? [...prev, d.id] : prev.filter((x) => x !== d.id)
                                )
                              }
                              className="accent-[#00A878]"
                            />
                            <span className="font-mono-num">{d.device_uid}</span>
                            <span className="text-slate-500 dark:text-slate-400">({d.device_name})</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <input
                    type="text"
                    placeholder="Operational notes (optional)"
                    value={createAdminNotes}
                    onChange={(e) => setCreateAdminNotes(e.target.value)}
                    className="flex-1 min-w-[220px] px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white outline-none focus:border-[#FF444F]"
                  />
                  <button type="submit" className="px-5 py-2.5 rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white font-bold cursor-pointer transition-colors whitespace-nowrap">
                    Add Existing Email as Admin
                  </button>
                </div>
              </form>

              {/* Administrator Directory */}
              <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl overflow-x-auto">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-[#262C3A] flex items-center justify-between text-xs">
                  <h3 className="font-display font-bold text-slate-900 dark:text-white">Administrators ({adminsList.length})</h3>
                  <span className="text-slate-500 dark:text-slate-400">Super Admin + Delegated Operators</span>
                </div>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-[#262C3A] bg-slate-50/80 dark:bg-[#11151D] text-slate-500 dark:text-slate-400">
                      <th className="text-left px-4 py-3">Administrator</th>
                      <th className="text-left px-4 py-3">RBAC Role</th>
                      <th className="text-left px-4 py-3">Status</th>
                      <th className="text-left px-4 py-3">Assigned Devices</th>
                      <th className="text-right px-4 py-3">Clients / Sessions</th>
                      <th className="text-right px-4 py-3">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-[#262C3A]">
                    {adminsList.map((adm: any) => (
                      <tr key={adm.id} className="hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                        <td className="px-4 py-3">
                          <p className="font-bold text-slate-900 dark:text-white">
                            {adm.full_name} <span className="text-slate-500 dark:text-slate-400 font-normal">@{adm.username || adm.deriv_nickname || 'admin'}</span>
                          </p>
                          <p className="text-slate-600 dark:text-slate-400">{adm.email}</p>
                          <p className="text-[10px] font-mono-num text-slate-500 dark:text-slate-400">
                            Last login: {formatLoginTime(adm.last_login_at)}
                          </p>
                        </td>
                        <td className="px-4 py-3">
                          {adm.role === 'owner' ? (
                            <span className="px-2.5 py-1 rounded-full bg-rose-50 text-[#FF444F] dark:bg-[#FF444F]/20 text-[10px] font-bold uppercase whitespace-nowrap">
                              Super Admin (System Owner)
                            </span>
                          ) : (
                            <select
                              value={adm.admin_role_id || ''}
                              onChange={async (e) => {
                                try {
                                  await adminFetch(`/api/admin/admins/${adm.id}`, {
                                    method: 'PATCH',
                                    body: JSON.stringify({ admin_role_id: Number(e.target.value) }),
                                  });
                                  await loadAllAdminData();
                                  flash(`Updated RBAC role for ${adm.email}`);
                                } catch (err) {
                                  flash(err instanceof Error ? err.message : 'Role update failed', 'err');
                                }
                              }}
                              className="px-2.5 py-1.5 rounded-lg bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-xs"
                            >
                              {rolesList
                                .filter((r: any) => r.slug !== 'super_admin')
                                .map((r: any) => (
                                  <option key={r.id} value={r.id}>
                                    {r.name}
                                  </option>
                                ))}
                            </select>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                              adm.status === 'active'
                                ? 'bg-emerald-50 text-[#00A878] dark:bg-[#00A878]/20'
                                : adm.status === 'suspended'
                                  ? 'bg-amber-50 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
                                  : 'bg-rose-50 text-[#FF444F] dark:bg-[#FF444F]/20'
                            }`}
                          >
                            {adm.status}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          {(adm.assignedDevices || []).length === 0 ? (
                            <span className="text-slate-500 dark:text-slate-400">{adm.role === 'owner' ? 'All / Unrestricted' : 'None assigned'}</span>
                          ) : (
                            <div className="flex flex-wrap gap-1">
                              {adm.assignedDevices.map((d: any) => (
                                <span
                                  key={d.device_id}
                                  className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700 dark:bg-white/[0.06] dark:border-[#262C3A] dark:text-slate-200 font-mono-num text-[10px]"
                                >
                                  {d.device_uid}
                                </span>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right font-mono-num">
                          <span className="text-slate-900 dark:text-white font-bold">{adm.managedClientCount ?? 0}</span> clients ·{' '}
                          <span className="text-[#00A878] font-bold">{adm.activeSessionCount ?? 0}</span> active
                        </td>
                        <td className="px-4 py-3 text-right space-x-1.5 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                const act = await adminFetch(`/api/admin/admins/${adm.id}/activity`);
                                setAdminActivityModal(act);
                              } catch (err) {
                                flash(err instanceof Error ? err.message : 'Failed to load activity', 'err');
                              }
                            }}
                            className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-white/[0.06] dark:hover:bg-white/[0.12] dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <History className="w-3 h-3" /> Activity
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setShowEditAdminPw(false);
                              setEditingAdmin({
                                ...adm,
                                username: adm.username || adm.deriv_nickname || '',
                                password: '',
                              });
                            }}
                            className="px-2.5 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:hover:bg-sky-500/25 dark:text-sky-300 font-semibold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <KeyRound className="w-3 h-3" /> Edit / Reset
                          </button>
                          {adm.role !== 'owner' && (
                            <>
                              <button
                                type="button"
                                onClick={async () => {
                                  const nextStatus = adm.status === 'active' ? 'suspended' : 'active';
                                  await adminFetch(`/api/admin/admins/${adm.id}`, {
                                    method: 'PATCH',
                                    body: JSON.stringify({ status: nextStatus }),
                                  });
                                  await loadAllAdminData();
                                  flash(`Administrator ${adm.email} set to ${nextStatus}`);
                                }}
                                className="px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:hover:bg-amber-500/25 dark:text-amber-300 font-semibold cursor-pointer"
                              >
                                {adm.status === 'suspended' ? 'Reactivate' : 'Suspend'}
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  const nextStatus = adm.status === 'deactivated' ? 'active' : 'deactivated';
                                  await adminFetch(`/api/admin/admins/${adm.id}`, {
                                    method: 'PATCH',
                                    body: JSON.stringify({ status: nextStatus }),
                                  });
                                  await loadAllAdminData();
                                  flash(`Administrator ${adm.email} ${nextStatus}`);
                                }}
                                className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-white/[0.06] dark:hover:bg-white/[0.12] dark:text-slate-300 cursor-pointer"
                              >
                                {adm.status === 'deactivated' ? 'Activate' : 'Deactivate'}
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  await adminFetch(`/api/admin/admins/${adm.id}/revoke-sessions`, { method: 'POST' });
                                  await loadAllAdminData();
                                  flash(`Revoked all active sessions for ${adm.email}`);
                                }}
                                className="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-[#FF444F] dark:bg-[#FF444F]/15 dark:hover:bg-[#FF444F]/25 font-semibold cursor-pointer"
                              >
                                Revoke Sessions
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  runWithReauth(async () => {
                                    await adminFetch(`/api/admin/admins/${adm.id}/demote`, { method: 'POST' });
                                    await loadAllAdminData();
                                    flash(`Removed admin privileges for ${adm.email} (reverted to standard trader account)`);
                                  })
                                }
                                title="Remove admin privileges so this user just trades"
                                className="px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:hover:bg-amber-500/30 dark:text-amber-300 font-semibold inline-flex items-center gap-1 cursor-pointer"
                              >
                                <UserMinus className="w-3 h-3" /> Remove Admin
                              </button>
                            </>
                          )}
                          {isSuperAdmin && adm.id !== adminUser?.id && (
                            <button
                              type="button"
                              onClick={() =>
                                runWithReauth(async () => {
                                  await adminFetch(`/api/admin/admins/${adm.id}`, { method: 'DELETE' });
                                  await loadAllAdminData();
                                  flash(`Deleted administrator ${adm.email} (client profiles preserved as Verified)`);
                                })
                              }
                              title="Delete account permanently"
                              className="p-1.5 rounded-lg text-[#FF444F] hover:bg-rose-50 dark:hover:bg-[#FF444F]/15 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5 inline" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Dynamic RBAC Role & Permission Manager */}
              <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-5 space-y-5 text-xs">
                <div>
                  <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white">Dynamic RBAC Roles &amp; Permission Matrix</h3>
                  <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                    Create custom roles and adjust granular permissions. Updates invalidate security caches immediately.
                  </p>
                </div>

                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    try {
                      await adminFetch('/api/admin/roles', {
                        method: 'POST',
                        body: JSON.stringify({
                          name: newRoleName,
                          description: newRoleDesc,
                          permissions: newRolePerms,
                        }),
                      });
                      setNewRoleName('');
                      setNewRoleDesc('');
                      await loadAllAdminData();
                      flash('Custom RBAC role created');
                    } catch (err) {
                      flash(err instanceof Error ? err.message : 'Failed to create role', 'err');
                    }
                  }}
                  className="p-4 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] space-y-3"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <input
                      type="text"
                      required
                      placeholder="Custom Role Name (e.g. Support Desk L2)"
                      value={newRoleName}
                      onChange={(e) => setNewRoleName(e.target.value)}
                      className="px-3 py-2 rounded-xl bg-white border border-slate-200 text-slate-900 dark:bg-[#161A23] dark:border-[#262C3A] dark:text-white"
                    />
                    <input
                      type="text"
                      placeholder="Role Description"
                      value={newRoleDesc}
                      onChange={(e) => setNewRoleDesc(e.target.value)}
                      className="px-3 py-2 rounded-xl bg-white border border-slate-200 text-slate-900 dark:bg-[#161A23] dark:border-[#262C3A] dark:text-white"
                    />
                    <button type="submit" className="px-4 py-2 rounded-full bg-[#00A878] hover:bg-[#00966B] text-white font-bold cursor-pointer">
                      Create Custom Role
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-2 pt-1">
                    {permissionsCatalog.map((p: any) => {
                      const active = newRolePerms.includes(p.key);
                      return (
                        <label
                          key={p.key}
                          className={`px-2.5 py-1 rounded-lg border cursor-pointer flex items-center gap-1.5 text-[11px] ${
                            active
                              ? 'bg-rose-50 border-rose-300 text-rose-900 dark:bg-[#FF444F]/15 dark:border-[#FF444F]/40 dark:text-white'
                              : 'bg-white border-slate-200 text-slate-600 dark:bg-[#161A23] dark:border-[#262C3A] dark:text-slate-400'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={active}
                            onChange={(e) =>
                              setNewRolePerms((prev) =>
                                e.target.checked ? [...prev, p.key] : prev.filter((k) => k !== p.key)
                              )
                            }
                            className="accent-[#FF444F]"
                          />
                          <span className="font-mono-num">{p.key}</span>
                        </label>
                      );
                    })}
                  </div>
                </form>

                <div className="space-y-3">
                  {rolesList.map((role: any) => {
                    const isSysOwner = role.slug === 'super_admin';
                    const draft = rolePermDrafts[role.id] || role.permissions || [];
                    return (
                      <div key={role.id} className="p-4 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-bold text-sm text-slate-900 dark:text-white">{role.name}</span>
                              <span className="px-2 py-0.5 rounded bg-slate-200/70 text-slate-600 dark:bg-white/5 dark:text-slate-400 font-mono-num text-[10px]">
                                {role.slug}
                              </span>
                              {role.is_system && (
                                <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300 text-[10px] font-bold">
                                  SYSTEM
                                </span>
                              )}
                              <span className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-num">
                                · {role.adminCount ?? 0} admin{role.adminCount === 1 ? '' : 's'}
                              </span>
                            </div>
                            {role.description && <p className="text-slate-500 dark:text-slate-400 mt-0.5">{role.description}</p>}
                          </div>
                          {!isSysOwner && (
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await adminFetch(`/api/admin/roles/${role.id}`, {
                                      method: 'PUT',
                                      body: JSON.stringify({ permissions: draft }),
                                    });
                                    await loadAllAdminData();
                                    flash(`Updated permissions for ${role.name} immediately`);
                                  } catch (err) {
                                    flash(err instanceof Error ? err.message : 'Save failed', 'err');
                                  }
                                }}
                                className="px-3 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-[#00A878] dark:bg-[#00A878]/20 dark:hover:bg-[#00A878]/30 font-bold cursor-pointer"
                              >
                                Save Permissions
                              </button>
                              {!role.is_system && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      await adminFetch(`/api/admin/roles/${role.id}`, { method: 'DELETE' });
                                      await loadAllAdminData();
                                      flash(`Deleted custom role ${role.name}`);
                                    } catch (err) {
                                      flash(err instanceof Error ? err.message : 'Cannot delete role', 'err');
                                    }
                                  }}
                                  className="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-[#FF444F] dark:bg-[#FF444F]/15 cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                          {permissionsCatalog.map((p: any) => {
                            const has = isSysOwner || draft.includes(p.key);
                            return (
                              <label
                                key={p.key}
                                title={p.description}
                                className={`px-2 py-1 rounded-lg border text-[11px] flex items-center gap-1.5 ${
                                  isSysOwner ? 'opacity-80 cursor-default' : 'cursor-pointer'
                                } ${
                                  has
                                    ? 'bg-emerald-50 border-emerald-300 text-emerald-900 dark:bg-[#00A878]/15 dark:border-[#00A878]/35 dark:text-slate-100'
                                    : 'bg-white border-slate-200 text-slate-500 dark:bg-[#161A23] dark:border-[#262C3A] dark:text-slate-500'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  disabled={isSysOwner}
                                  checked={has}
                                  onChange={(e) => {
                                    setRolePermDrafts((prev) => {
                                      const cur = prev[role.id] || [];
                                      const next = e.target.checked
                                        ? Array.from(new Set([...cur, p.key]))
                                        : cur.filter((k) => k !== p.key);
                                      return { ...prev, [role.id]: next };
                                    });
                                  }}
                                  className="accent-[#00A878]"
                                />
                                <span className="font-mono-num">{p.key}</span>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* 1c. Registered Devices, Cryptographic Tokens, Sessions & Client Ownership */}
          {activeTab === 'devices' && (
            <div className="space-y-6 text-xs">
              {/* Current Browser Verification Banner */}
              <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <Laptop className={`w-5 h-5 ${browserDeviceStatus.verified ? 'text-[#00A878]' : 'text-amber-500 dark:text-amber-400'}`} />
                  <div>
                    <p className="font-bold text-slate-900 dark:text-white">
                      {browserDeviceStatus.verified && browserDeviceStatus.device
                        ? `Current Browser Verified: ${browserDeviceStatus.device.device_uid} (${browserDeviceStatus.device.device_name})`
                        : 'Current Browser Has No Active Cryptographic Device Credential'}
                    </p>
                    <p className="text-slate-500 dark:text-slate-400">
                      Device credentials are HMAC-signed HttpOnly cookies validated against hashed credentials in PostgreSQL.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={refreshBrowserDeviceStatus}
                  className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:text-slate-200 font-semibold cursor-pointer"
                >
                  Re-check Browser Credential
                </button>
              </div>

              {issuedTokenBanner && (
                <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 dark:bg-[#00A878]/15 dark:border-[#00A878]/40 space-y-2">
                  <div className="flex items-center justify-between">
                    <p className="font-bold text-[#00A878] flex items-center gap-2">
                      <KeyRound className="w-4 h-4" />
                      {issuedTokenBanner.isReplacement
                        ? `Re-Enrollment Token Issued for ${issuedTokenBanner.deviceUid}`
                        : `New Device Registered (${issuedTokenBanner.deviceUid}) — One-Time Enrollment Token`}
                    </p>
                    <button
                      type="button"
                      onClick={() => setIssuedTokenBanner(null)}
                      className="text-slate-500 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="flex-1 px-3 py-2 rounded-xl bg-white border border-emerald-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num select-all">
                      {issuedTokenBanner.token}
                    </code>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(issuedTokenBanner.token);
                        flash('Enrollment token copied to clipboard');
                      }}
                      className="px-3.5 py-2 rounded-xl bg-[#00A878] hover:bg-[#00966B] text-white font-bold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" /> Copy Token
                    </button>
                  </div>
                  <p className="text-[11px] text-emerald-900 dark:text-slate-300">
                    Copy this token now (it is only hashed on the server and cannot be viewed again). Use “Enroll Device” on the target browser/device
                    {issuedTokenBanner.isReplacement
                      ? ' along with administrator email & password verification.'
                      : ' to activate its cryptographic credential.'}
                  </p>
                </div>
              )}

              {/* Super Admin Register New Device */}
              {isSuperAdmin && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    try {
                      const res = await adminFetch<{ device: any; enrollmentToken: string }>('/api/admin/devices', {
                        method: 'POST',
                        body: JSON.stringify({
                          device_name: newDeviceName,
                          device_type: newDeviceType,
                          platform: newDevicePlatform,
                          assignAdminId: newDeviceAdminId ? Number(newDeviceAdminId) : undefined,
                        }),
                      });
                      setNewDeviceName('');
                      setIssuedTokenBanner({
                        deviceUid: res.device.device_uid,
                        token: res.enrollmentToken,
                        isReplacement: false,
                      });
                      await loadAllAdminData();
                      flash(`Device ${res.device.device_uid} registered`);
                    } catch (err) {
                      flash(err instanceof Error ? err.message : 'Failed to register device', 'err');
                    }
                  }}
                  className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-5 gap-3"
                >
                  <input
                    type="text"
                    required
                    placeholder="Device Name (e.g. Desk-01 Chrome)"
                    value={newDeviceName}
                    onChange={(e) => setNewDeviceName(e.target.value)}
                    className="sm:col-span-2 px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white outline-none focus:border-[#FF444F]"
                  />
                  <select
                    value={newDeviceType}
                    onChange={(e) => setNewDeviceType(e.target.value as any)}
                    className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                  >
                    <option value="browser">Browser</option>
                    <option value="desktop">Desktop</option>
                    <option value="mobile">Mobile App</option>
                    <option value="terminal">Terminal</option>
                  </select>
                  <select
                    value={newDeviceAdminId}
                    onChange={(e) => setNewDeviceAdminId(e.target.value)}
                    className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                  >
                    <option value="">Assign Later</option>
                    {adminsList.map((a: any) => (
                      <option key={a.id} value={a.id}>
                        {a.full_name} ({a.email})
                      </option>
                    ))}
                  </select>
                  <button type="submit" className="px-4 py-2 rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white font-bold cursor-pointer">
                    + Register Device
                  </button>
                </form>
              )}

              {/* Registered Devices List */}
              <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl overflow-x-auto">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-[#262C3A] flex items-center justify-between gap-2">
                  <h3 className="font-display font-bold text-slate-900 dark:text-white">Registered Devices ({devicesList.length})</h3>
                  <span className="text-slate-500 dark:text-slate-400">Cryptographic Device Registry</span>
                </div>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-[#262C3A] bg-slate-50/80 dark:bg-[#11151D] text-slate-500 dark:text-slate-400">
                      {isSuperAdmin && (
                        <th className="w-8 px-3 py-3">
                          <input
                            type="checkbox"
                            checked={devicesList.length > 0 && selDevices.length === devicesList.length}
                            onChange={(e) => setSelDevices(e.target.checked ? devicesList.map((d: any) => d.id) : [])}
                          />
                        </th>
                      )}
                      <th className="text-left px-4 py-3">Device UID / Name</th>
                      <th className="text-left px-4 py-3">Verification</th>
                      <th className="text-left px-4 py-3">Assigned Admins</th>
                      <th className="text-right px-4 py-3">Clients / Seen</th>
                      <th className="text-right px-4 py-3">Controls</th>
                    </tr>
                  </thead>
                  {isSuperAdmin && selDevices.length > 0 && (
                    <tbody>
                      <tr>
                        <td colSpan={6} className="p-2">
                          <BulkDeleteBar
                            selectedCount={selDevices.length}
                            label="device"
                            busy={bulkDeleting}
                            onClear={() => setSelDevices([])}
                            onConfirmDelete={() =>
                              execBulkDelete('/api/admin/devices/bulk-delete', { ids: selDevices }, 'device', () =>
                                setSelDevices([])
                              )
                            }
                          />
                        </td>
                      </tr>
                    </tbody>
                  )}
                  <tbody className="divide-y divide-slate-200 dark:divide-[#262C3A]">
                    {devicesList.length === 0 ? (
                      <tr>
                        <td colSpan={isSuperAdmin ? 6 : 5} className="px-4 py-6 text-center text-slate-500 dark:text-slate-400">
                          No registered devices found.
                        </td>
                      </tr>
                    ) : (
                      devicesList.map((d: any) => {
                        const isRevokedOrInactive =
                          d.verification_status === 'revoked' || !d.is_active || Boolean(d.revoked_at);
                        const isUnverified = d.verification_status !== 'verified';
                        const canDeleteDevice = isSuperAdmin && (isRevokedOrInactive || isUnverified);
                        return (
                          <tr key={d.id} className="hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                            {isSuperAdmin && (
                              <td className="px-3 py-3">
                                <input
                                  type="checkbox"
                                  checked={selDevices.includes(d.id)}
                                  onChange={() => setSelDevices((prev) => toggleSel(prev, d.id))}
                                />
                              </td>
                            )}
                            <td className="px-4 py-3">
                              <p className="font-mono-num font-bold text-slate-900 dark:text-white">{d.device_uid}</p>
                              <p className="text-slate-700 dark:text-slate-300">{d.device_name}</p>
                              <p className="text-[10px] text-slate-500 dark:text-slate-400 uppercase">
                                {d.device_type} · {d.platform}
                              </p>
                            </td>
                            <td className="px-4 py-3">
                              <div className="flex flex-col gap-1 items-start">
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                    d.verification_status === 'verified' && d.is_active
                                      ? 'bg-emerald-50 text-[#00A878] dark:bg-[#00A878]/20'
                                      : d.verification_status === 'revoked' || !d.is_active
                                        ? 'bg-rose-50 text-[#FF444F] dark:bg-[#FF444F]/20'
                                        : 'bg-amber-50 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
                                  }`}
                                >
                                  {!d.is_active && d.verification_status !== 'revoked' ? 'inactive' : d.verification_status}
                                </span>
                                <span className="text-[10px] font-mono-num text-slate-500 dark:text-slate-400">
                                  IP: {d.last_ip || '—'}
                                </span>
                              </div>
                            </td>
                            <td className="px-4 py-3 min-w-[230px]">
                              <div className="space-y-1.5">
                                <div className="flex flex-wrap gap-1">
                                  {(d.assignedAdmins || []).length === 0 ? (
                                    <span className="text-slate-500 dark:text-slate-400">Unassigned</span>
                                  ) : (
                                    d.assignedAdmins.map((ad: any) => (
                                      <span
                                        key={ad.admin_user_id}
                                        className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700 dark:bg-white/[0.06] dark:border-[#262C3A] dark:text-slate-200 text-[10px]"
                                      >
                                        {ad.email}
                                      </span>
                                    ))
                                  )}
                                </div>
                                {isSuperAdmin && (
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <select
                                      value={deviceAssignTarget[d.id] || ''}
                                      onChange={(e) =>
                                        setDeviceAssignTarget((prev) => ({ ...prev, [d.id]: e.target.value }))
                                      }
                                      className="px-2 py-1 rounded-lg bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-[11px]"
                                    >
                                      <option value="">Select Admin...</option>
                                      {adminsList.map((a: any) => (
                                        <option key={a.id} value={a.id}>
                                          {a.email}
                                        </option>
                                      ))}
                                    </select>
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        const targetId = Number(deviceAssignTarget[d.id]);
                                        if (!targetId) return;
                                        await adminFetch(`/api/admin/devices/${d.id}/assign`, {
                                          method: 'POST',
                                          body: JSON.stringify({ adminUserId: targetId }),
                                        });
                                        await loadAllAdminData();
                                        flash(`Assigned ${d.device_uid}`);
                                      }}
                                      className="px-2 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-[#00A878] dark:bg-[#00A878]/15 dark:hover:bg-[#00A878]/25 font-semibold cursor-pointer"
                                    >
                                      Add Assign
                                    </button>
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        const targetId = Number(deviceAssignTarget[d.id]);
                                        if (!targetId) return;
                                        await adminFetch(`/api/admin/devices/${d.id}/reassign`, {
                                          method: 'POST',
                                          body: JSON.stringify({
                                            newAdminId: targetId,
                                            transferClients: deviceReassignTransfer[d.id] !== false,
                                          }),
                                        });
                                        await loadAllAdminData();
                                        flash(`Reassigned ${d.device_uid}`);
                                      }}
                                      className="px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:hover:bg-amber-500/25 dark:text-amber-300 font-semibold cursor-pointer"
                                    >
                                      Reassign
                                    </button>
                                    <label className="flex items-center gap-1 text-[10px] text-slate-500 dark:text-slate-400 cursor-pointer">
                                      <input
                                        type="checkbox"
                                        checked={deviceReassignTransfer[d.id] !== false}
                                        onChange={(e) =>
                                          setDeviceReassignTransfer((prev) => ({ ...prev, [d.id]: e.target.checked }))
                                        }
                                        className="accent-[#00A878]"
                                      />
                                      Transfer Clients
                                    </label>
                                  </div>
                                )}
                              </div>
                            </td>
                            <td className="px-4 py-3 text-right font-mono-num">
                              <p className="font-bold text-slate-900 dark:text-white">{d.connectedClientCount ?? 0} clients</p>
                              <p className="text-[10px] text-slate-500 dark:text-slate-400">{formatLoginTime(d.last_seen_at)}</p>
                            </td>
                            <td className="px-4 py-3 text-right space-x-1.5 whitespace-nowrap">
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    const hist = await adminFetch<{ logs: any[] }>(`/api/admin/devices/${d.id}/history`);
                                    setDeviceHistoryModal({ device: d, logs: hist.logs || [] });
                                  } catch (err) {
                                    flash(err instanceof Error ? err.message : 'Failed to load history', 'err');
                                  }
                                }}
                                className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-white/[0.06] dark:hover:bg-white/[0.12] dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                              >
                                <History className="w-3 h-3" /> History
                              </button>
                              {isSuperAdmin && (
                                <>
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      const tok = await adminFetch<{ enrollmentToken: string; isReplacement: boolean }>(
                                        `/api/admin/devices/${d.id}/enrollment-token`,
                                        { method: 'POST' }
                                      );
                                      setIssuedTokenBanner({
                                        deviceUid: d.device_uid,
                                        token: tok.enrollmentToken,
                                        isReplacement: tok.isReplacement,
                                      });
                                      await loadAllAdminData();
                                      flash(`Issued enrollment token for ${d.device_uid}`);
                                    }}
                                    className="px-2 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-[#00A878] dark:bg-[#00A878]/15 dark:hover:bg-[#00A878]/25 font-semibold cursor-pointer"
                                  >
                                    Token
                                  </button>
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      await adminFetch(`/api/admin/devices/${d.id}/status`, {
                                        method: 'PATCH',
                                        body: JSON.stringify({ is_active: !d.is_active }),
                                      });
                                      await loadAllAdminData();
                                      flash(`${d.device_uid} ${!d.is_active ? 'activated' : 'deactivated'}`);
                                    }}
                                    className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-white/[0.06] dark:hover:bg-white/[0.12] dark:text-slate-200 cursor-pointer"
                                  >
                                    {d.is_active ? 'Deactivate' : 'Activate'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      await adminFetch(`/api/admin/devices/${d.id}/revoke`, {
                                        method: 'POST',
                                        body: JSON.stringify({ reason: 'Super Admin device revocation' }),
                                      });
                                      await loadAllAdminData();
                                      flash(`Device ${d.device_uid} revoked & sessions terminated`);
                                    }}
                                    className="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-[#FF444F] dark:bg-[#FF444F]/15 dark:hover:bg-[#FF444F]/25 font-semibold inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <Ban className="w-3 h-3" /> Revoke
                                  </button>
                                  {canDeleteDevice && (
                                    <button
                                      type="button"
                                      onClick={() => setDeletingDevice(d)}
                                      title="Permanently delete unverified or revoked device"
                                      className="px-2 py-1 rounded-lg bg-rose-100 hover:bg-rose-200 text-rose-800 dark:bg-[#FF444F]/20 dark:hover:bg-[#FF444F]/30 dark:text-[#FF444F] font-semibold inline-flex items-center gap-1 cursor-pointer"
                                    >
                                      <Trash2 className="w-3 h-3" /> Delete
                                    </button>
                                  )}
                                </>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {/* Super Admin Client Ownership Management */}
              {isSuperAdmin && (
                <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                        <UserCheck className="w-4 h-4 text-[#00A878]" /> Client Ownership &amp; Verification Registry ({ownershipClients.length})
                      </h3>
                      <p className="text-slate-500 dark:text-slate-400">
                        Legacy or unmapped clients remain in <span className="font-mono-num text-amber-700 dark:text-amber-300">pending_verification</span> until explicitly assigned to an administrator/device.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        placeholder="Search client email/name..."
                        value={ownershipSearch}
                        onChange={(e) => setOwnershipSearch(e.target.value)}
                        className="px-3 py-1.5 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                      />
                      <select
                        value={ownershipFilter}
                        onChange={(e) => setOwnershipFilter(e.target.value as any)}
                        className="px-3 py-1.5 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                      >
                        <option value="all">All Clients</option>
                        <option value="verified">Verified Only</option>
                        <option value="pending_verification">Pending Verification</option>
                      </select>
                    </div>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-[#262C3A] bg-slate-50/80 dark:bg-[#11151D] text-slate-500 dark:text-slate-400">
                          <th className="text-left px-3 py-2.5">Client Trader</th>
                          <th className="text-left px-3 py-2.5">Ownership Status</th>
                          <th className="text-left px-3 py-2.5">Originating Device</th>
                          <th className="text-left px-3 py-2.5">Assigned Admin</th>
                          <th className="text-right px-3 py-2.5">Reassign Ownership</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-[#262C3A]">
                        {ownershipClients
                          .filter((c: any) => {
                            if (ownershipFilter !== 'all' && c.ownership_verification_status !== ownershipFilter) return false;
                            const q = ownershipSearch.trim().toLowerCase();
                            if (!q) return true;
                            return (
                              String(c.email || '').toLowerCase().includes(q) ||
                              String(c.full_name || '').toLowerCase().includes(q) ||
                              String(c.deriv_client_id || '').toLowerCase().includes(q) ||
                              String(c.demo_client_id || '').toLowerCase().includes(q)
                            );
                          })
                          .map((c: any) => (
                            <tr key={c.id} className="hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                              <td className="px-3 py-2.5">
                                <p className="font-bold text-slate-900 dark:text-white">{c.full_name}</p>
                                <p className="text-slate-500 dark:text-slate-400">{c.email}</p>
                              </td>
                              <td className="px-3 py-2.5">
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                    c.ownership_verification_status === 'verified'
                                      ? 'bg-emerald-50 text-[#00A878] dark:bg-[#00A878]/20'
                                      : 'bg-amber-50 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
                                  }`}
                                >
                                  {c.ownership_verification_status}
                                </span>
                              </td>
                              <td className="px-3 py-2.5 font-mono-num">
                                {c.originating_device_uid ? `${c.originating_device_uid} (${c.originating_device_name || ''})` : 'None'}
                              </td>
                              <td className="px-3 py-2.5">{c.assigned_admin_email || 'Unassigned'}</td>
                              <td className="px-3 py-2.5 text-right">
                                <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                                  <select
                                    value={clientReassignAdmin[c.id] ?? (c.assigned_admin_id ? String(c.assigned_admin_id) : '')}
                                    onChange={(e) =>
                                      setClientReassignAdmin((prev) => ({ ...prev, [c.id]: e.target.value }))
                                    }
                                    className="px-2 py-1 rounded-lg bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                                  >
                                    <option value="">Unassigned (Pending)</option>
                                    {adminsList.map((a: any) => (
                                      <option key={a.id} value={a.id}>
                                        {a.email}
                                      </option>
                                    ))}
                                  </select>
                                  <select
                                    value={clientReassignDevice[c.id] ?? (c.originating_device_id ? String(c.originating_device_id) : '')}
                                    onChange={(e) =>
                                      setClientReassignDevice((prev) => ({ ...prev, [c.id]: e.target.value }))
                                    }
                                    className="px-2 py-1 rounded-lg bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                                  >
                                    <option value="">Keep Device</option>
                                    {devicesList.map((d: any) => (
                                      <option key={d.id} value={d.id}>
                                        {d.device_uid}
                                      </option>
                                    ))}
                                  </select>
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      const admId = clientReassignAdmin[c.id] ?? (c.assigned_admin_id ? String(c.assigned_admin_id) : '');
                                      const devId = clientReassignDevice[c.id] ?? (c.originating_device_id ? String(c.originating_device_id) : '');
                                      await adminFetch(`/api/admin/ownership/clients/${c.id}/assign`, {
                                        method: 'POST',
                                        body: JSON.stringify({
                                          adminUserId: admId ? Number(admId) : null,
                                          deviceId: devId ? Number(devId) : null,
                                        }),
                                      });
                                      await loadAllAdminData();
                                      flash(`Updated ownership for ${c.email}`);
                                    }}
                                    className="px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-[#FF444F] dark:bg-[#FF444F]/20 dark:hover:bg-[#FF444F]/30 font-semibold cursor-pointer"
                                  >
                                    Save
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Super Admin Active Login Sessions Monitor */}
              {isSuperAdmin && (
                <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="font-display text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <Clock className="w-4 h-4 text-[#FF444F]" /> Administrator Login Sessions ({sessionsList.length})
                    </h3>
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-slate-200 dark:divide-[#262C3A]">
                    {sessionsList.map((s: any) => (
                      <div key={s.session_jti} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="font-bold text-slate-900 dark:text-white">
                            {s.admin_email} <span className="text-[10px] uppercase text-slate-500 dark:text-slate-400">({s.admin_role})</span>
                          </p>
                          <p className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400">
                            Device: {s.device_uid || 'Super Admin Bypass'} · IP: {s.ip_address || '—'} ·{' '}
                            {formatLoginTime(s.created_at)}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                              s.status === 'active' && !s.revoked_at
                                ? 'bg-emerald-50 text-[#00A878] dark:bg-[#00A878]/20'
                                : 'bg-rose-50 text-[#FF444F] dark:bg-[#FF444F]/20'
                            }`}
                          >
                            {s.revoked_at ? `revoked (${s.revoke_reason || ''})` : s.status}
                          </span>
                          {s.status === 'active' && !s.revoked_at && (
                            <button
                              type="button"
                              onClick={async () => {
                                await adminFetch(`/api/admin/sessions/${encodeURIComponent(s.session_jti)}/revoke`, {
                                  method: 'POST',
                                });
                                await loadAllAdminData();
                                flash('Session revoked');
                              }}
                              className="px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-[#FF444F] dark:bg-[#FF444F]/15 dark:hover:bg-[#FF444F]/25 font-semibold cursor-pointer"
                            >
                              Revoke
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 2. Commissions & App Markup */}
          {activeTab === 'commissions' && isSuperAdmin && commData && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none">
                  <p className="text-xs text-slate-500 dark:text-slate-400">Live Deriv App Markup (USD)</p>
                  <p className="font-mono-num tabular-nums text-2xl font-bold text-[#00A878] mt-1">
                    ${Number(commData.markupStatistics?.total_app_markup_usd || 0).toFixed(2)}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1.5 font-mono-num tabular-nums">
                    {commData.dateFrom} → {commData.dateTo} · {commData.diagnostics?.restVerified ? 'Live Deriv REST' : 'Awaiting Token'}
                  </p>
                </div>
                <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none">
                  <p className="text-xs text-slate-500 dark:text-slate-400">Deriv App Volume &amp; Activity</p>
                  <p className="font-mono-num tabular-nums text-2xl font-bold text-slate-900 dark:text-white mt-1">
                    ${Number(commData.markupStatistics?.total_volume_usd || 0).toFixed(2)}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1.5 font-mono-num tabular-nums">
                    {commData.markupStatistics?.total_transactions_count || 0} contracts · {commData.markupStatistics?.total_client_count || 0} clients
                  </p>
                  <p className="text-[10px] text-slate-500 mt-1 font-mono-num tabular-nums">
                    Local terminal volume: ${Number(commData.localDerivVolumeUsd || 0).toFixed(2)} ({commData.localDerivTradeCount || 0} trades)
                  </p>
                </div>
                <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none">
                  <p className="text-xs text-slate-500 dark:text-slate-400">Diagnostics &amp; Payout Workflow</p>
                  <div className="mt-2 space-y-1.5 text-xs text-slate-700 dark:text-slate-200">
                    <p className="flex items-center gap-1.5">
                      {commData.diagnostics?.restVerified ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-[#00A878] shrink-0" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-500 dark:text-amber-400 shrink-0" />
                      )}
                      <span>
                        {commData.diagnostics?.restVerified
                          ? 'Verified via Deriv REST (/applications/v1/markup-statistics)'
                          : commData.diagnostics?.ownerTokenConfigured
                            ? 'Token Error — Needs application_read'
                            : 'Pending Owner Token'}
                      </span>
                    </p>
                    <p className="flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#00A878] shrink-0" />
                      <span>
                        Markup: {commData.config?.markupPercentage}%
                        {commData.diagnostics?.appMarkupPctOnDeriv !== null &&
                        commData.diagnostics?.appMarkupPctOnDeriv !== undefined
                          ? ` (Deriv: ${commData.diagnostics.appMarkupPctOnDeriv}%)`
                          : ''}
                      </span>
                    </p>
                    {commData.diagnostics?.liveError && (
                      <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-1 break-words">{commData.diagnostics.liveError}</p>
                    )}
                    <p className="text-[10px] text-slate-500 dark:text-slate-400 pt-1 leading-relaxed">
                      1) Create an Owner Token with <span className="font-mono text-slate-700 dark:text-slate-300">application_read</span> scope at{' '}
                      <a
                        href="https://developers.deriv.com/"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline text-slate-800 hover:text-slate-950 dark:text-slate-200 dark:hover:text-white"
                      >
                        developers.deriv.com
                      </a>{' '}
                      to pull live markup. 2) App markup payouts settle directly into your real Deriv USD account — transfer/withdraw via{' '}
                      <a
                        href="https://app.deriv.com/cashier"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline text-slate-800 hover:text-slate-950 dark:text-slate-200 dark:hover:text-white"
                      >
                        Deriv Cashier
                      </a>
                      .
                    </p>
                  </div>
                </div>
              </div>

              {/* Stream 2: Dual-Commission Partner Referral & Crypto Exchange RevShare */}
              <div className="p-5 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="px-2.5 py-0.5 rounded-full bg-rose-50 text-[#FF444F] dark:bg-[#FF444F]/15 text-[10px] font-bold uppercase">
                      Stream 2 · Deriv Partner Program
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full bg-emerald-50 text-[#00A878] dark:bg-[#00A878]/15 text-[10px] font-bold">
                      {Number(commData.config?.affiliateTierRate ?? 30)}% RevShare (Spot, Futures, Options, CFDs)
                    </span>
                  </div>
                  <p className="text-sm font-bold text-slate-900 dark:text-white">
                    Dual-Commission Referral Attribution Active alongside App ID Markup
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    New traders who register via your Partner link earn{' '}
                    <strong className="text-slate-900 dark:text-white">{Number(commData.config?.affiliateTierRate ?? 30)}% Partner Commission</strong> on Crypto Exchange spot &amp; futures, Options, and CFDs — in addition to App ID ({derivAppId || 'configured'}) markup commissions.
                  </p>
                </div>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
                  <div className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] text-xs font-mono-num">
                    <span className="text-[10px] text-slate-500 block">Partner Code</span>
                    <strong className="text-slate-900 dark:text-white">{commData.config?.affiliateCode || affiliateCode}</strong>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(commData.config?.affiliateLink || affiliateLink);
                      flash('Partner referral link copied');
                    }}
                    className="px-3.5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 dark:border-white/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:text-slate-200 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" /> Copy Link
                  </button>
                  <a
                    href={safeExternalHref(commData.config?.affiliateLink || affiliateLink)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3.5 py-2.5 rounded-xl bg-[#FF444F] hover:bg-[#E63946] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5"
                  >
                    Open Partner Link <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
              </div>

              {Array.isArray(commData.markupStatistics?.breakdown) && commData.markupStatistics.breakdown.length > 0 && (
                <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl overflow-x-auto">
                  <div className="px-4 py-3 border-b border-slate-200 dark:border-[#262C3A] flex items-center justify-between">
                    <h3 className="font-display text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                      Deriv Application Breakdown
                    </h3>
                    <span className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400">
                      {commData.markupStatistics.breakdown.length} entries
                    </span>
                  </div>
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-[#262C3A] bg-slate-50/80 dark:bg-[#11151D] text-slate-500 dark:text-slate-400">
                        <th className="text-left px-4 py-2.5">App / Period</th>
                        <th className="text-right px-4 py-2.5">Contracts</th>
                        <th className="text-right px-4 py-2.5">Volume (USD)</th>
                        <th className="text-right px-4 py-2.5">App Markup (USD)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-[#262C3A]">
                      {commData.markupStatistics.breakdown.map((row: any, idx: number) => (
                        <tr key={idx} className="hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                          <td className="px-4 py-2.5 font-mono-num text-slate-900 dark:text-white">
                            {row.app_name || row.name || row.date || row.app_id || row.id || `Entry #${idx + 1}`}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono-num tabular-nums">
                            {Number(row.transactions_count ?? row.contract_count ?? row.trades ?? 0)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono-num tabular-nums">
                            ${Number(row.volume_usd ?? row.total_volume_usd ?? 0).toFixed(2)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono-num tabular-nums font-bold text-[#00A878]">
                            ${Number(row.app_markup_usd ?? row.markup_usd ?? row.total_app_markup_usd ?? 0).toFixed(2)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3 bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-4">
                <input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-xs"
                />
                <input
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-xs"
                />
                <button
                  type="button"
                  onClick={loadAllAdminData}
                  className="px-4 py-2 rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white text-xs font-bold cursor-pointer"
                >
                  Apply Date Filter
                </button>
              </div>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const cleanAppId = derivAppId.trim();
                  if (cleanAppId && !/^[A-Za-z0-9_-]{2,64}$/.test(cleanAppId)) {
                    flash('Deriv App ID must be 2-64 alphanumeric characters (e.g. 34ZNHHLmmHMEpuNcPbnzg), never an OAuth client secret.', 'err');
                    return;
                  }
                  try {
                    await adminFetch('/api/admin/commissions/config', {
                      method: 'PUT',
                      body: JSON.stringify({
                        derivAppId: cleanAppId,
                        markupPercentage: Number(markupPct),
                        affiliateLink,
                        affiliateCode: affiliateCode.trim(),
                        affiliateTierRate: Number(affiliateTier),
                        ownerAdminToken: ownerAdminToken || undefined,
                      }),
                    });
                    setOwnerAdminToken('');
                    await loadAllAdminData();
                    flash('Commission & Deriv App ID settings saved');
                  } catch (err) {
                    flash(err instanceof Error ? err.message : 'Save failed', 'err');
                  }
                }}
                className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-5 grid grid-cols-1 md:grid-cols-2 gap-4"
              >
                <div>
                  <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">Deriv App ID</label>
                  <input
                    type="text"
                    placeholder="e.g. 34ZNHHLmmHMEpuNcPbnzg"
                    value={derivAppId}
                    onChange={(e) => setDerivAppId(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num text-sm"
                  />
                  <p className="text-[10px] text-slate-500 mt-1">
                    Enter your App ID from developers.deriv.com (supports modern alphanumeric IDs or legacy numeric IDs; never paste an OAuth client secret).
                  </p>
                </div>
                <div>
                  <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">App Markup %</label>
                  <input
                    type="number"
                    step="0.1"
                    value={markupPct}
                    onChange={(e) => setMarkupPct(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">Partner / Affiliate Referral Link</label>
                  <input
                    type="text"
                    value={affiliateLink}
                    onChange={(e) => setAffiliateLink(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">Partner Referral Code &amp; RevShare %</label>
                  <div className="grid grid-cols-3 gap-2">
                    <input
                      type="text"
                      placeholder="VNMH2VHBRTFN"
                      value={affiliateCode}
                      onChange={(e) => setAffiliateCode(e.target.value)}
                      className="col-span-2 px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num text-sm"
                    />
                    <input
                      type="number"
                      step="1"
                      value={affiliateTier}
                      onChange={(e) => setAffiliateTier(e.target.value)}
                      className="px-3 py-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num text-sm text-center"
                    />
                  </div>
                </div>
                <div className="md:col-span-2">
                  <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
                    Owner Personal Access / OAuth Token (application_read)
                  </label>
                  <input
                    type="password"
                    placeholder={
                      commData.config?.hasOwnerToken
                        ? '•••••••• (Configured)'
                        : 'Paste Deriv Token with application_read scope'
                    }
                    value={ownerAdminToken}
                    onChange={(e) => setOwnerAdminToken(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-sm"
                  />
                </div>
                <div className="md:col-span-2">
                  <button type="submit" className="px-6 py-2.5 rounded-full bg-[#00A878] hover:bg-[#00966B] text-white text-xs font-bold cursor-pointer">
                    Save Markup &amp; Affiliate Config
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* 3. Users CRUD */}
          {activeTab === 'users' && hasPerm('users.view') &&
            (() => {
              const q = hasPerm('users.search') ? userSearch.trim().toLowerCase() : '';
              const sourceUsers =
                userToolFilter !== 'main_default' && allToolUsers
                  ? allToolUsers
                  : overview?.users || [];
              const filteredUsers = [...sourceUsers]
                .filter((u: any) => {
                  if (userStatusFilter === 'active' && u.status !== 'active') return false;
                  if (userStatusFilter === 'suspended' && u.status !== 'suspended') return false;
                  if (userStatusFilter === 'trading_frozen' && !u.trading_suspended) return false;
                  const roleL = String(u.role || '').toLowerCase();
                  if (userToolFilter === 'main_default' && String(u.user_origin || 'tradederiv') === 'quantum') return false;
                  if (userToolFilter === 'tradederiv' && roleL !== 'owner' && u.access_tradederiv === false) return false;
                  if (userToolFilter === 'quantum' && roleL !== 'owner' && u.access_quantum === false) return false;
                  if (userToolFilter === 'metat5' && roleL !== 'owner' && u.access_metat5 === false) return false;
                  if (!q) return true;
                  return (
                    String(u.email || '').toLowerCase().includes(q) ||
                    String(u.full_name || '').toLowerCase().includes(q) ||
                    String(u.deriv_client_id || '').toLowerCase().includes(q) ||
                    String(u.demo_client_id || '').toLowerCase().includes(q) ||
                    String(u.phone || '').toLowerCase().includes(q)
                  );
                })
                .sort((a: any, b: any) => {
                  const ta = new Date(a.last_login_at || a.updated_at || a.created_at || 0).getTime();
                  const tb = new Date(b.last_login_at || b.updated_at || b.created_at || 0).getTime();
                  return tb - ta;
                });

              const loadAllToolUsers = async () => {
                try {
                  const res = await adminFetch<{ users: any[] }>('/api/admin/users?origin=all&limit=200');
                  setAllToolUsers(Array.isArray(res.users) ? res.users : []);
                } catch (err) {
                  flash(err instanceof Error ? err.message : 'Failed to load tool access list', 'err');
                }
              };

              const handleToggleUserToolAccess = async (
                u: any,
                field: 'access_tradederiv' | 'access_quantum' | 'access_metat5'
              ) => {
                const key = `${u.id}-${field}`;
                setBusyToolToggle(key);
                const currentVal = u[field] !== false;
                const nextVal = !currentVal;
                try {
                  await adminFetch(`/api/admin/users/${u.id}/tool-access`, {
                    method: 'PATCH',
                    body: JSON.stringify({ [field]: nextVal }),
                  });
                  setAllToolUsers((prev) =>
                    prev ? prev.map((row) => (row.id === u.id ? { ...row, [field]: nextVal } : row)) : prev
                  );
                  await loadAllAdminData();
                  const label =
                    field === 'access_tradederiv'
                      ? 'Main TradeDeriv'
                      : field === 'access_quantum'
                        ? 'Quantum Analyser'
                        : 'METAT5';
                  flash(`${label} ${nextVal ? 'enabled' : 'disabled'} for ${u.email}`);
                } catch (err) {
                  flash(err instanceof Error ? err.message : 'Failed to update tool access', 'err');
                } finally {
                  setBusyToolToggle(null);
                }
              };

              const openAdjustModal = (u: any) =>
                setAdjustTarget({
                  user: u,
                  accountMode: 'demo',
                  walletBucket: 'main_usd',
                  operation: 'credit',
                  amount: '100',
                  reason: 'Administrative balance adjustment',
                });

              const openFullEditModal = (u: any) => {
                const parseJson = (raw: any, def: any) => {
                  try {
                    return { ...def, ...(typeof raw === 'string' ? JSON.parse(raw || '{}') : raw || {}) };
                  } catch {
                    return { ...def };
                  }
                };
                const demoMain = Number(u.virtual_workspace_balance ?? 10000);
                const parsedDemoExch = parseJson(u.exchange_balances_json, { USDT: 0, USDC: 0, BTC: 0, ETH: 0 });
                const parsedRealExch = parseJson(u.real_exchange_balances_json, { USDT: 0, USDC: 0, BTC: 0, ETH: 0 });
                const parsedDemoRaw = parseJson(u.demo_wallets_json, {
                  main_usd: demoMain,
                  options: 0,
                  mt5_standard: 0,
                  mt5_gold: 0,
                  exchange_usdt: 0,
                });
                const parsedRealRaw = parseJson(u.real_wallets_json, {
                  main_usd: 0,
                  options: 0,
                  mt5_standard: 0,
                  mt5_gold: 0,
                  exchange_usdt: 0,
                });
                const demoWalletsNorm = {
                  ...parsedDemoRaw,
                  main_usd: demoMain,
                  options: Number(parsedDemoRaw.options ?? 0),
                  mt5_standard: Number(parsedDemoRaw.mt5_standard ?? 0),
                  mt5_gold: Number(parsedDemoRaw.mt5_gold ?? 0),
                  exchange_usdt: Number(parsedDemoExch.USDT ?? parsedDemoRaw.exchange_usdt ?? 0),
                };
                const realWalletsNorm = {
                  ...parsedRealRaw,
                  main_usd: Number(parsedRealRaw.main_usd ?? 0),
                  options: Number(parsedRealRaw.options ?? 0),
                  mt5_standard: Number(parsedRealRaw.mt5_standard ?? 0),
                  mt5_gold: Number(parsedRealRaw.mt5_gold ?? 0),
                  exchange_usdt: Number(parsedRealExch.USDT ?? parsedRealRaw.exchange_usdt ?? 0),
                };
                setEditingUser({
                  ...u,
                  poi_status: String(u.poi_status || 'verified').toLowerCase(),
                  poa_status: String(u.poa_status || 'verified').toLowerCase(),
                  profile_verification_status: String(u.profile_verification_status || 'verified').toLowerCase(),
                  ownership_verification_status: String(u.ownership_verification_status || 'verified').toLowerCase(),
                  password: '',
                  origDemoMain: demoMain,
                  origRealMain: Number(realWalletsNorm.main_usd ?? 0),
                  origDemoWallets: { ...demoWalletsNorm },
                  origRealWallets: { ...realWalletsNorm },
                  origStatus: String(u.status || 'active'),
                  virtual_workspace_balance: demoMain,
                  demo_wallets: demoWalletsNorm,
                  real_wallets: realWalletsNorm,
                  exchange_balances: parsedDemoExch,
                  real_exchange_balances: parsedRealExch,
                  subscription_fee_paid: Number(u.subscription_fee_paid ?? 0),
                });
                setEditingUserActivity(null);
                setEditingUserActivityLoading(true);
                adminFetch(`/api/admin/users/${u.id}/activity`)
                  .then((act) => setEditingUserActivity(act))
                  .catch(() => setEditingUserActivity(null))
                  .finally(() => setEditingUserActivityLoading(false));
              };

              const toggleTradingFreeze = (u: any) =>
                runWithReauth(async () => {
                  await adminFetch(`/api/admin/users/${u.id}/trading-access`, {
                    method: 'PATCH',
                    body: JSON.stringify({ trading_suspended: !u.trading_suspended }),
                  });
                  await loadAllAdminData();
                  flash(
                    !u.trading_suspended
                      ? `Trading execution frozen for ${u.email}`
                      : `Trading execution restored for ${u.email}`
                  );
                });

              const parseWalletJson = (raw: any, fallbackMain = 0) => {
                const def = {
                  main_usd: fallbackMain,
                  options: 0,
                  mt5_standard: 0,
                  mt5_gold: 0,
                  exchange_usdt: 0,
                  db_locked: false,
                };
                try {
                  const parsed = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw || {};
                  return {
                    ...def,
                    ...parsed,
                    main_usd: Number(parsed.main_usd ?? fallbackMain),
                    options: Number(parsed.options ?? 0),
                    mt5_standard: Number(parsed.mt5_standard ?? 0),
                    mt5_gold: Number(parsed.mt5_gold ?? 0),
                    exchange_usdt: Number(parsed.exchange_usdt ?? 0),
                    db_locked: Boolean(parsed.db_locked),
                  };
                } catch {
                  return def;
                }
              };

              const clearUserBalanceInputs = (userId: number, mode: 'all' | 'real' | 'demo') => {
                if (mode === 'all' || mode === 'real') {
                  setRealBalances((prev) => {
                    const next = { ...prev };
                    delete next[userId];
                    return next;
                  });
                }
                if (mode === 'all' || mode === 'demo') {
                  setUserBalances((prev) => {
                    const next = { ...prev };
                    delete next[userId];
                    return next;
                  });
                }
                setAccountBalances((prev) => {
                  const next = { ...prev };
                  for (const a of (overview?.connectedAccounts || []).filter((x: any) => x.user_id === userId)) {
                    if (
                      mode === 'all' ||
                      (mode === 'real' && !a.is_virtual) ||
                      (mode === 'demo' && Boolean(a.is_virtual))
                    ) {
                      delete next[a.id];
                    }
                  }
                  return next;
                });
              };

              const handleToggleTradingModeLock = async (
                userId: number,
                mode: 'real' | 'demo',
                nextLocked: boolean,
                emailLabel: string
              ) => {
                const key = `modelock-${mode}-${userId}`;
                setBusyAction(key);
                try {
                  await adminFetch(`/api/admin/users/${userId}/trading-mode-lock`, {
                    method: 'PATCH',
                    body: JSON.stringify({ mode, locked: nextLocked }),
                  });
                  clearUserBalanceInputs(userId, mode);
                  await loadAllAdminData();
                  flash(
                    nextLocked
                      ? `${mode.toUpperCase()} DB Locked for ${emailLabel} — Mock trades & simulated market active`
                      : `${mode.toUpperCase()} unlocked & synced from live Deriv for ${emailLabel}`
                  );
                } catch (err) {
                  flash(err instanceof Error ? err.message : 'Mode toggle failed', 'err');
                } finally {
                  setBusyAction(null);
                }
              };

              const handleSyncUserDeriv = async (
                userId: number,
                mode: 'all' | 'real' | 'demo',
                emailLabel: string
              ) => {
                const key = `usync-${mode}-${userId}`;
                setBusyAction(key);
                try {
                  const res = await adminFetch<{
                    liveSynced: number;
                    accountsProcessed: number;
                    unlockedCount: number;
                    realOptionsBalance: number | null;
                    demoOptionsBalance: number | null;
                  }>(`/api/admin/users/${userId}/sync-deriv`, {
                    method: 'POST',
                    body: JSON.stringify({ mode }),
                  });
                  clearUserBalanceInputs(userId, mode);
                  await loadAllAdminData();
                  flash(
                    `Synced ${mode.toUpperCase()} for ${emailLabel} (${res.liveSynced}/${res.accountsProcessed} live Deriv, stale caches cleared)`
                  );
                } catch (err) {
                  flash(err instanceof Error ? err.message : 'Deriv sync failed', 'err');
                } finally {
                  setBusyAction(null);
                }
              };

              const handleSyncSingleConnectedAcc = async (acc: any) => {
                const key = `accsync-${acc.id}`;
                setBusyAction(key);
                try {
                  await adminFetch(`/api/admin/connected-accounts/${acc.id}/sync`, { method: 'POST' });
                  clearUserBalanceInputs(acc.user_id, acc.is_virtual ? 'demo' : 'real');
                  await loadAllAdminData();
                  flash(`Unlocked & synced ${acc.deriv_login_id || acc.deriv_account_id} from live Deriv`);
                } catch (err) {
                  flash(err instanceof Error ? err.message : 'Account sync failed', 'err');
                } finally {
                  setBusyAction(null);
                }
              };

              const handleBulkSyncDeriv = async () => {
                if (filteredUsers.length === 0) return;
                setBusyAction('bulk-sync-deriv');
                try {
                  const res = await adminFetch<{
                    usersSynced: number;
                    totalAccounts: number;
                    totalLive: number;
                    totalUnlocked: number;
                  }>('/api/admin/users/bulk-sync-deriv', {
                    method: 'POST',
                    body: JSON.stringify({
                      userIds: filteredUsers.map((u: any) => u.id),
                      mode: 'all',
                    }),
                  });
                  setRealBalances({});
                  setUserBalances({});
                  setAccountBalances({});
                  await loadAllAdminData();
                  flash(
                    `Bulk synced ${res.usersSynced} trader(s) · ${res.totalLive}/${res.totalAccounts} accounts refreshed from live Deriv`
                  );
                } catch (err) {
                  flash(err instanceof Error ? err.message : 'Bulk sync failed', 'err');
                } finally {
                  setBusyAction(null);
                }
              };

              return (
                <div className="space-y-4">
                  {hasPerm('users.create') && (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        try {
                          await adminFetch('/api/admin/users', {
                            method: 'POST',
                            body: JSON.stringify({
                              email: newUserEmail,
                              full_name: newUserName,
                              phone: newUserPhone.trim() || undefined,
                              password: newUserPassword,
                              virtual_workspace_balance: Number(newUserBal),
                              ...(isSuperAdmin
                                ? { subscription_fee_paid: Math.max(0, Number(newUserSubPaid) || 0) }
                                : {}),
                            }),
                          });
                          setNewUserEmail('');
                          setNewUserName('');
                          setNewUserPhone('');
                          setNewUserPassword('');
                          setNewUserSubPaid('0');
                          await loadAllAdminData();
                          flash('Trader user created & bound to active admin/device scope');
                        } catch (err) {
                          flash(err instanceof Error ? err.message : 'Failed', 'err');
                        }
                      }}
                      className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-4 space-y-3"
                    >
                      <div className="flex items-center justify-between">
                        <p className="text-xs font-bold text-slate-900 dark:text-white">Create Trader Account</p>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">Scoped to active admin &amp; device</span>
                      </div>
                      <div className={`grid grid-cols-1 ${isSuperAdmin ? 'sm:grid-cols-7' : 'sm:grid-cols-6'} gap-3 items-end`}>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">Trader Email</label>
                          <input
                            type="email"
                            required
                            placeholder="trader@example.com"
                            value={newUserEmail}
                            onChange={(e) => setNewUserEmail(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">Full Name</label>
                          <input
                            type="text"
                            required
                            placeholder="Full Name"
                            value={newUserName}
                            onChange={(e) => setNewUserName(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">M-Pesa / Phone</label>
                          <input
                            type="tel"
                            placeholder="07XXXXXXXX or +2547..."
                            value={newUserPhone}
                            onChange={(e) => setNewUserPhone(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">Login Password</label>
                          <input
                            type="password"
                            required
                            minLength={6}
                            placeholder="Min 6 characters"
                            value={newUserPassword}
                            onChange={(e) => setNewUserPassword(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">Initial Demo USD (Mock)</label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            placeholder="10000"
                            value={newUserBal}
                            onChange={(e) => setNewUserBal(e.target.value)}
                            className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num text-xs"
                          />
                        </div>
                        {isSuperAdmin && (
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                              Paid Sub Fee ($ / $50)
                            </label>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              placeholder="0.00"
                              value={newUserSubPaid}
                              onChange={(e) => setNewUserSubPaid(e.target.value)}
                              className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num text-xs"
                            />
                          </div>
                        )}
                        <button
                          type="submit"
                          className="w-full px-4 py-2 rounded-xl bg-[#FF444F] hover:bg-[#E63946] text-xs font-bold text-white flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          <Plus className="w-3.5 h-3.5" /> Add User
                        </button>
                      </div>
                    </form>
                  )}

                  {/* Search, Filter & Export Bar */}
                  <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-3 flex flex-wrap items-center justify-between gap-2.5 text-xs">
                    <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[220px]">
                      {hasPerm('users.search') && (
                        <div className="relative flex-1 min-w-[190px]">
                          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            placeholder="Search by trader name, email, phone, or client ID..."
                            value={userSearch}
                            onChange={(e) => setUserSearch(e.target.value)}
                            className="w-full pl-8 pr-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-xs"
                          />
                        </div>
                      )}
                      <select
                        value={userStatusFilter}
                        onChange={(e) => setUserStatusFilter(e.target.value as any)}
                        className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-xs"
                      >
                        <option value="all">All Statuses</option>
                        <option value="active">Active Only</option>
                        <option value="suspended">Suspended Only</option>
                        <option value="trading_frozen">Trading Frozen</option>
                      </select>
                      <select
                        value={userToolFilter}
                        onChange={(e) => {
                          const next = e.target.value as 'main_default' | 'all' | 'tradederiv' | 'quantum' | 'metat5';
                          setUserToolFilter(next);
                          if (next !== 'main_default' && isSuperAdmin) {
                            void loadAllToolUsers();
                          }
                        }}
                        className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-xs"
                        title="Filter users by tool access across Main TradeDeriv, Quantum Analyser, and METAT5"
                      >
                        <option value="main_default">Main TradeDeriv List (Excl. QA-Only)</option>
                        {isSuperAdmin && <option value="all">All Users (Incl. Quantum-Only)</option>}
                        <option value="tradederiv">Tool Access: Main TradeDeriv</option>
                        <option value="quantum">Tool Access: Quantum Analyser</option>
                        <option value="metat5">Tool Access: METAT5</option>
                      </select>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {hasPerm('users.edit') && (
                        <button
                          type="button"
                          disabled={busyAction === 'bulk-sync-deriv' || filteredUsers.length === 0}
                          onClick={handleBulkSyncDeriv}
                          className="px-3 py-2 rounded-xl bg-sky-50 hover:bg-sky-100 text-sky-700 border border-sky-200 dark:bg-sky-500/15 dark:hover:bg-sky-500/25 dark:text-sky-300 dark:border-sky-500/30 font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${busyAction === 'bulk-sync-deriv' ? 'animate-spin' : ''}`} />
                          {busyAction === 'bulk-sync-deriv' ? 'Bulk Syncing...' : 'Bulk Sync Live Deriv'}
                        </button>
                      )}
                      {hasPerm('users.export') && (
                        <button
                          type="button"
                          onClick={() => handleDownloadExport('/api/admin/users/export?format=csv', 'deriv-scoped-users.csv')}
                          className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 dark:border-white/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:text-slate-200 font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          <Download className="w-3.5 h-3.5" /> Export CSV
                        </button>
                      )}
                      <span className="text-slate-500 dark:text-slate-400 font-mono-num whitespace-nowrap px-1">
                        {filteredUsers.length} account{filteredUsers.length === 1 ? '' : 's'}
                      </span>
                    </div>
                  </div>

                  {/* Compact Users CRUD Directory — Names, Role Badges & Last Login (Tap to inspect & manage everything) */}
                  {hasPerm('users.delete') && (
                    <BulkDeleteBar
                      selectedCount={selUsers.length}
                      label="user"
                      busy={bulkDeleting}
                      onClear={() => setSelUsers([])}
                      onConfirmDelete={() =>
                        execBulkDelete('/api/admin/users/bulk-delete', { ids: selUsers }, 'user', () => setSelUsers([]))
                      }
                    />
                  )}
                  <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl overflow-hidden">
                    <div className="px-4 py-3 border-b border-slate-200 dark:border-[#262C3A] bg-slate-50/80 dark:bg-[#11151D] flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      <span className="inline-flex items-center gap-2.5">
                        {hasPerm('users.delete') && (
                          <input
                            type="checkbox"
                            checked={
                              filteredUsers.filter((u: any) => String(u.role || '').toLowerCase() !== 'owner').length > 0 &&
                              selUsers.length ===
                                filteredUsers.filter((u: any) => String(u.role || '').toLowerCase() !== 'owner').length
                            }
                            onChange={(e) =>
                              setSelUsers(
                                e.target.checked
                                  ? filteredUsers
                                      .filter((u: any) => String(u.role || '').toLowerCase() !== 'owner')
                                      .map((u: any) => u.id)
                                  : []
                              )
                            }
                          />
                        )}
                        Name
                      </span>
                      <span>Last Login</span>
                    </div>
                    {filteredUsers.length === 0 ? (
                      <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                        No accounts match your filter.
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-200 dark:divide-[#262C3A]">
                        {filteredUsers.map((u: any) => {
                          const roleNorm = String(u.role || 'user').toLowerCase();
                          const isAdminAcct = roleNorm === 'owner' || roleNorm === 'admin';
                          const paidSub = Number(u.subscription_fee_paid ?? 0);
                          const dueSub = Math.max(0, 50 - paidSub);
                          return (
                            <div
                              key={u.id}
                              className="flex items-center hover:bg-slate-50/80 dark:hover:bg-white/[0.03] transition-colors"
                            >
                              {hasPerm('users.delete') && roleNorm !== 'owner' && (
                                <div className="pl-4 pr-1 py-3">
                                  <input
                                    type="checkbox"
                                    checked={selUsers.includes(u.id)}
                                    onChange={() => setSelUsers((prev) => toggleSel(prev, u.id))}
                                  />
                                </div>
                              )}
                              <button
                                type="button"
                                onClick={() => openFullEditModal(u)}
                                className="flex-1 px-4 py-3.5 flex items-center justify-between gap-4 text-left cursor-pointer"
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2 min-w-0">
                                    <span className="text-sm font-semibold text-slate-900 dark:text-white truncate block">
                                      {u.full_name || 'Unnamed Trader'}
                                  </span>
                                  {isAdminAcct && (
                                    <span
                                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase shrink-0 ${
                                        roleNorm === 'owner'
                                          ? 'bg-purple-500/15 text-purple-600 dark:text-purple-300'
                                          : 'bg-sky-500/15 text-sky-600 dark:text-sky-300'
                                      }`}
                                    >
                                      {roleNorm === 'owner' ? 'Owner' : 'Admin'}
                                    </span>
                                  )}
                                </div>
                                {isSuperAdmin && !isAdminAcct && (
                                  <span className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400 block mt-0.5">
                                    Sub Paid: ${paidSub.toFixed(2)} · Bal Due:{' '}
                                    <span className={dueSub > 0 ? 'text-[#FF444F] font-semibold' : 'text-[#00A878] font-semibold'}>
                                      ${dueSub.toFixed(2)}
                                    </span>
                                  </span>
                                )}
                                {String(u.user_origin || 'tradederiv') === 'quantum' && (
                                  <span className="inline-flex mt-1 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 dark:bg-indigo-500/15 dark:text-indigo-300 dark:border-indigo-500/30 text-[9px] font-bold uppercase">
                                    Quantum-Only Origin
                                  </span>
                                )}
                              </div>
                              <span className="inline-flex items-center gap-2 shrink-0 text-xs font-mono-num text-slate-500 dark:text-slate-400">
                                <span>{formatLoginTime(u.last_login_at || u.updated_at || u.created_at)}</span>
                                <ChevronRight className="w-4 h-4 text-slate-400 dark:text-slate-500" />
                              </span>
                            </button>
                            <div className="pr-4 pl-1 flex items-center gap-1 shrink-0" title="Tool Access: Main TradeDeriv (TD), Quantum Analyser (QA), METAT5 (MT5)">
                              {([
                                { key: 'access_tradederiv' as const, label: 'TD', name: 'Main TradeDeriv' },
                                { key: 'access_quantum' as const, label: 'QA', name: 'Quantum Analyser' },
                                { key: 'access_metat5' as const, label: 'MT5', name: 'METAT5' },
                              ]).map((tool) => {
                                const isOwnerRow = roleNorm === 'owner';
                                const isOn = isOwnerRow ? true : u[tool.key] !== false;
                                const canToggle = isSuperAdmin && !isOwnerRow;
                                return (
                                  <button
                                    key={tool.key}
                                    type="button"
                                    disabled={!canToggle || busyToolToggle === `${u.id}-${tool.key}`}
                                    onClick={() => void handleToggleUserToolAccess(u, tool.key)}
                                    title={
                                      isOwnerRow
                                        ? `Owner always has ${tool.name} access`
                                        : canToggle
                                          ? `Click to ${isOn ? 'disable' : 'enable'} ${tool.name} access`
                                          : `${tool.name}: ${isOn ? 'Enabled' : 'Disabled'}`
                                    }
                                    className={`px-1.5 py-0.5 rounded border text-[9px] font-bold uppercase transition-colors ${
                                      canToggle ? 'cursor-pointer' : 'cursor-default'
                                    } disabled:opacity-70 ${
                                      isOn
                                        ? 'bg-emerald-50 text-[#00A878] border-emerald-200 hover:bg-emerald-100 dark:bg-[#00A878]/15 dark:text-[#34D399] dark:border-[#00A878]/35'
                                        : 'bg-slate-100 text-slate-400 border-slate-200 hover:bg-slate-200 line-through dark:bg-white/[0.04] dark:text-slate-500 dark:border-white/[0.08]'
                                    }`}
                                  >
                                    {tool.label}
                                  </button>
                                );
                              })}
                            </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}

          {/* 4. Connected Deriv Accounts — Sorted by Login Time, Real Alongside Demo per Login */}
          {activeTab === 'accounts' && hasPerm('clients.view') &&
            (() => {
              const allAcc = overview?.connectedAccounts || [];
              const allUsers = overview?.users || [];

              // Build per-user login groups so Real & Demo accounts sit side-by-side sorted by latest login time
              const groupMap = new Map<
                number,
                {
                  userId: number;
                  userName: string;
                  userEmail: string;
                  derivClientId: string;
                  lastLoginAt: string | null;
                  realAccounts: any[];
                  demoAccounts: any[];
                }
              >();

              for (const u of allUsers) {
                groupMap.set(u.id, {
                  userId: u.id,
                  userName: u.full_name || u.email,
                  userEmail: u.email,
                  derivClientId: u.deriv_client_id || '',
                  lastLoginAt: u.last_login_at || u.updated_at || u.created_at || null,
                  realAccounts: [],
                  demoAccounts: [],
                });
              }

              for (const a of allAcc) {
                const uid = Number(a.user_id);
                if (!groupMap.has(uid)) {
                  groupMap.set(uid, {
                    userId: uid,
                    userName: a.user_name || a.user_email || `User #${uid}`,
                    userEmail: a.user_email || '',
                    derivClientId: a.deriv_client_id || a.demo_client_id || '',
                    lastLoginAt: a.last_login_at || a.updated_at || a.created_at || null,
                    realAccounts: [],
                    demoAccounts: [],
                  });
                }
                const g = groupMap.get(uid)!;
                if (a.is_virtual) g.demoAccounts.push(a);
                else g.realAccounts.push(a);
              }

              const loginGroups = Array.from(groupMap.values())
                .filter((g) => g.realAccounts.length > 0 || g.demoAccounts.length > 0)
                .sort((a, b) => {
                  const ta = new Date(a.lastLoginAt || 0).getTime();
                  const tb = new Date(b.lastLoginAt || 0).getTime();
                  return tb - ta;
                });

              const renderAccountCard = (a: any) => (
                <div
                  key={a.id}
                  className={`p-3.5 rounded-xl bg-[#F8FAFC] dark:bg-[#0F131A] border space-y-2.5 text-xs ${
                    a.is_virtual ? 'border-[#00A878]/30' : 'border-[#FF444F]/30'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                      {hasPerm('clients.manage') && (
                        <input
                          type="checkbox"
                          checked={selAccounts.includes(a.id)}
                          onChange={() => setSelAccounts((prev) => toggleSel(prev, a.id))}
                        />
                      )}
                      <span className="font-mono-num font-bold text-slate-900 dark:text-white truncate">
                        {a.deriv_login_id || a.deriv_account_id}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                          a.is_virtual
                            ? 'bg-emerald-50 text-[#00A878] dark:bg-[#00A878]/20'
                            : 'bg-rose-50 text-[#FF444F] dark:bg-[#FF444F]/20'
                        }`}
                      >
                        {a.is_virtual ? 'DEMO' : 'REAL'}
                      </span>
                      {a.balance_locked_by_admin ? (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-50 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300 whitespace-nowrap">
                          DB Locked · Mock
                        </span>
                      ) : (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-sky-50 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300 whitespace-nowrap">
                          {a.is_virtual ? 'Live Demo Deriv' : 'Live Real Deriv'}
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400 shrink-0 uppercase">{a.status}</span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      disabled={!hasPerm('clients.manage')}
                      value={accountNames[a.id] ?? a.account_type ?? ''}
                      onChange={(e) => setAccountNames((prev) => ({ ...prev, [a.id]: e.target.value }))}
                      placeholder="Account Display Name"
                      className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-slate-900 dark:bg-[#161A23] dark:border-[#262C3A] dark:text-white text-xs disabled:opacity-70"
                    />
                    {hasPerm('clients.manage') && (
                      <button
                        type="button"
                        disabled={busyAction === `aname-${a.id}`}
                        onClick={async () => {
                          const nextType = String(accountNames[a.id] ?? a.account_type ?? '').trim();
                          if (!nextType) {
                            flash('Account display name cannot be empty', 'err');
                            return;
                          }
                          setBusyAction(`aname-${a.id}`);
                          try {
                            await adminFetch(`/api/admin/connected-accounts/${a.id}`, {
                              method: 'PATCH',
                              body: JSON.stringify({ account_type: nextType }),
                            });
                            await loadAllAdminData();
                            flash(`Account display name updated for ${a.deriv_login_id || a.deriv_account_id}`);
                          } catch (err) {
                            flash(err instanceof Error ? err.message : 'Rename failed', 'err');
                          } finally {
                            setBusyAction(null);
                          }
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 dark:border-white/[0.08] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] dark:text-white font-semibold cursor-pointer shrink-0 whitespace-nowrap"
                      >
                        {busyAction === `aname-${a.id}` ? '...' : 'Save Name'}
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      disabled={!hasPerm('clients.manage')}
                      value={accountBalances[a.id] ?? String(Number(a.last_known_balance ?? a.balance ?? 0).toFixed(2))}
                      onChange={(e) => setAccountBalances((prev) => ({ ...prev, [a.id]: e.target.value }))}
                      className="flex-1 px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-slate-900 dark:bg-[#161A23] dark:border-[#262C3A] dark:text-white font-mono-num text-right text-xs disabled:opacity-70"
                    />
                    <span className="text-slate-500 dark:text-slate-400 font-mono-num text-[11px] shrink-0">{a.currency || 'USD'}</span>
                  </div>

                  {hasPerm('clients.manage') && (
                    <div className="grid grid-cols-2 gap-1.5 pt-1">
                      <button
                        type="button"
                        disabled={busyAction === `save-${a.id}`}
                        onClick={async () => {
                          const val = Number(accountBalances[a.id] ?? a.balance);
                          if (Number.isNaN(val) || val < 0) {
                            flash('Enter a valid non-negative balance', 'err');
                            return;
                          }
                          setBusyAction(`save-${a.id}`);
                          await runWithReauth(async () => {
                            await adminFetch(`/api/admin/connected-accounts/${a.id}/balance`, {
                              method: 'PATCH',
                              body: JSON.stringify({ balance: val }),
                            });
                            await loadAllAdminData();
                            flash(
                              `Saved & DB Locked ${a.deriv_login_id || a.deriv_account_id} (${val.toFixed(2)} ${a.currency}) — Mock mode active`
                            );
                          });
                          setBusyAction(null);
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-[#00A878] dark:bg-[#00A878]/20 dark:hover:bg-[#00A878]/30 font-semibold cursor-pointer whitespace-nowrap"
                      >
                        {busyAction === `save-${a.id}` ? 'Saving...' : 'Save & Lock Mock'}
                      </button>
                      <button
                        type="button"
                        disabled={busyAction === `sync-${a.id}`}
                        onClick={async () => {
                          setBusyAction(`sync-${a.id}`);
                          try {
                            await adminFetch(`/api/admin/connected-accounts/${a.id}/sync`, { method: 'POST' });
                            if (a.is_virtual) {
                              setUserBalances((prev) => {
                                const next = { ...prev };
                                delete next[a.user_id];
                                return next;
                              });
                            } else {
                              setRealBalances((prev) => {
                                const next = { ...prev };
                                delete next[a.user_id];
                                return next;
                              });
                            }
                            setAccountBalances((prev) => {
                              const next = { ...prev };
                              delete next[a.id];
                              return next;
                            });
                            await loadAllAdminData();
                            flash(`Unlocked & synced live Deriv balance for ${a.deriv_login_id || a.deriv_account_id}`);
                          } catch (err) {
                            flash(err instanceof Error ? err.message : 'Sync failed', 'err');
                          } finally {
                            setBusyAction(null);
                          }
                        }}
                        className={`px-2.5 py-1.5 rounded-lg cursor-pointer font-semibold whitespace-nowrap ${
                          a.balance_locked_by_admin
                            ? 'bg-sky-50 hover:bg-sky-100 text-sky-700 dark:bg-sky-500/20 dark:hover:bg-sky-500/30 dark:text-sky-300'
                            : 'bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 dark:border-white/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:text-slate-200'
                        }`}
                      >
                        {busyAction === `sync-${a.id}`
                          ? 'Syncing...'
                          : a.balance_locked_by_admin
                            ? 'Unlock -> Live Deriv'
                            : 'Sync Live'}
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const nextStatus = a.status === 'frozen' ? 'active' : 'frozen';
                          await adminFetch(`/api/admin/connected-accounts/${a.id}/status`, {
                            method: 'PATCH',
                            body: JSON.stringify({ status: nextStatus }),
                          });
                          await loadAllAdminData();
                          flash(`Account ${a.deriv_login_id || a.deriv_account_id} marked ${nextStatus}`);
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:hover:bg-amber-500/25 dark:text-amber-300 font-semibold cursor-pointer whitespace-nowrap"
                      >
                        {a.status === 'frozen' ? 'Unfreeze' : 'Freeze'}
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await adminFetch(`/api/admin/connected-accounts/${a.id}/revoke`, { method: 'POST' });
                          loadAllAdminData();
                        }}
                        className="px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-[#FF444F] dark:bg-[#FF444F]/15 dark:hover:bg-[#FF444F]/25 font-semibold cursor-pointer whitespace-nowrap"
                      >
                        Revoke
                      </button>
                    </div>
                  )}
                </div>
              );

              return (
                <div className="space-y-4">
                  <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div>
                      <p className="font-bold text-slate-900 dark:text-white">Connected Logins Sorted by Latest Sign-In Time</p>
                      <p className="text-slate-500 dark:text-slate-400">Each login displays its Real accounts alongside its Demo accounts.</p>
                    </div>
                    <span className="text-slate-500 dark:text-slate-400 font-mono-num">
                      {loginGroups.length} login{loginGroups.length === 1 ? '' : 's'} · {allAcc.length} accounts
                    </span>
                  </div>
                  {hasPerm('clients.manage') && (
                    <BulkDeleteBar
                      selectedCount={selAccounts.length}
                      label="connected account"
                      busy={bulkDeleting}
                      onClear={() => setSelAccounts([])}
                      onConfirmDelete={() =>
                        execBulkDelete(
                          '/api/admin/connected-accounts/bulk-delete',
                          { ids: selAccounts },
                          'connected account',
                          () => setSelAccounts([])
                        )
                      }
                    />
                  )}

                  {loginGroups.length === 0 ? (
                    <div className="p-6 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none text-center text-xs text-slate-500 dark:text-slate-400">
                      No connected Deriv accounts yet.
                    </div>
                  ) : (
                    loginGroups.map((group) => (
                      <div
                        key={group.userId}
                        className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-4 space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-[#262C3A]">
                          <div className="min-w-0">
                            <p className="text-sm font-bold text-slate-900 dark:text-white truncate">
                              {group.userName}
                              {group.derivClientId ? (
                                <span className="ml-2 text-xs font-mono-num font-normal text-slate-500 dark:text-slate-400">
                                  ({group.derivClientId})
                                </span>
                              ) : null}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">{group.userEmail}</p>
                          </div>
                          <div className="text-right">
                            <p className="text-[11px] font-mono-num text-slate-600 dark:text-slate-300">
                              Last login: {formatLoginTime(group.lastLoginAt)}
                            </p>
                            <p className="text-[10px] font-mono-num text-slate-500">
                              {group.realAccounts.length} Real · {group.demoAccounts.length} Demo
                            </p>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                          <div className="space-y-2">
                            <h4 className="text-[11px] font-bold uppercase tracking-wider text-[#FF444F]">
                              Real Accounts ({group.realAccounts.length})
                            </h4>
                            {group.realAccounts.length === 0 ? (
                              <div className="p-3.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] text-xs text-slate-500">
                                No Real account linked for this login.
                              </div>
                            ) : (
                              group.realAccounts.map(renderAccountCard)
                            )}
                          </div>

                          <div className="space-y-2">
                            <h4 className="text-[11px] font-bold uppercase tracking-wider text-[#00A878]">
                              Demo Accounts ({group.demoAccounts.length})
                            </h4>
                            {group.demoAccounts.length === 0 ? (
                              <div className="p-3.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] text-xs text-slate-500">
                                No Demo account linked for this login.
                              </div>
                            ) : (
                              group.demoAccounts.map(renderAccountCard)
                            )}
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              );
            })()}

          {/* 5. Bot Strategies CRUD */}
          {activeTab === 'strategies' && hasPerm('strategies.manage') && (
            <div className="space-y-4">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  await adminFetch('/api/admin/strategies', {
                    method: 'POST',
                    body: JSON.stringify({
                      name: newStratName,
                      symbol: newStratSymbol,
                      contract_type: newStratType,
                      description: newStratDesc || 'MIS configured automated bot strategy',
                    }),
                  });
                  setNewStratName('');
                  setNewStratDesc('');
                  loadAllAdminData();
                  flash('Bot strategy published');
                }}
                className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-4 gap-3"
              >
                <input
                  type="text"
                  required
                  placeholder="Strategy Name"
                  value={newStratName}
                  onChange={(e) => setNewStratName(e.target.value)}
                  className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-xs"
                />
                <input
                  type="text"
                  placeholder="Symbol (1HZ100V)"
                  value={newStratSymbol}
                  onChange={(e) => setNewStratSymbol(e.target.value)}
                  className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num text-xs"
                />
                <input
                  type="text"
                  placeholder="Description"
                  value={newStratDesc}
                  onChange={(e) => setNewStratDesc(e.target.value)}
                  className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-xs"
                />
                <button type="submit" className="px-4 py-2 rounded-full bg-[#00A878] hover:bg-[#00966B] text-white text-xs font-bold cursor-pointer">
                  Publish Strategy
                </button>
              </form>

              <BulkDeleteBar
                selectedCount={selStrategies.length}
                label="strategy"
                busy={bulkDeleting}
                onClear={() => setSelStrategies([])}
                onConfirmDelete={() =>
                  execBulkDelete('/api/admin/strategies/bulk-delete', { ids: selStrategies }, 'strategy', () =>
                    setSelStrategies([])
                  )
                }
              />
              <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-[#262C3A] bg-slate-50/80 dark:bg-[#11151D] text-slate-500 dark:text-slate-400">
                      <th className="w-8 px-3 py-3">
                        <input
                          type="checkbox"
                          checked={
                            (overview?.strategies || []).length > 0 &&
                            selStrategies.length === (overview?.strategies || []).length
                          }
                          onChange={(e) =>
                            setSelStrategies(
                              e.target.checked ? (overview?.strategies || []).map((s: any) => s.id) : []
                            )
                          }
                        />
                      </th>
                      <th className="text-left px-4 py-3">Name</th>
                      <th className="text-left px-4 py-3">Symbol / Type</th>
                      <th className="text-right px-4 py-3">Win Rate</th>
                      <th className="text-right px-4 py-3">Delete</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-[#262C3A]">
                    {(overview?.strategies || []).map((s: any) => (
                      <tr key={s.id} className="hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                        <td className="px-3 py-3">
                          <input
                            type="checkbox"
                            checked={selStrategies.includes(s.id)}
                            onChange={() => setSelStrategies((prev) => toggleSel(prev, s.id))}
                          />
                        </td>
                        <td className="px-4 py-3 font-bold text-slate-900 dark:text-white">{s.name}</td>
                        <td className="px-4 py-3 font-mono-num text-slate-600 dark:text-slate-300">{s.symbol} · {s.contract_type}</td>
                        <td className="px-4 py-3 text-right font-mono-num text-[#00A878]">{s.win_rate_est}%</td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={async () => {
                              await adminFetch(`/api/admin/strategies/${s.id}`, { method: 'DELETE' });
                              loadAllAdminData();
                            }}
                            className="p-1.5 rounded-lg text-[#FF444F] hover:bg-rose-50 dark:hover:bg-[#FF444F]/10 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5 inline" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 6. Orders Oversight (Immutable Closed Audit Ledger) */}
          {activeTab === 'orders' && (hasPerm('clients.view') || hasPerm('reports.view') || hasPerm('users.view')) &&
            (() => {
              const sourceOrders = serverTrades ?? (overview?.orders || []);
              const uQ = orderUserFilter.trim().toLowerCase();
              const sQ = orderSymbolFilter.trim().toUpperCase();
              const filteredOrders = sourceOrders.filter((o: any) => {
                if (orderStatusFilter !== 'ALL' && o.status !== orderStatusFilter) return false;
                if (orderModeFilter !== 'ALL' && (o.account_mode || 'demo') !== orderModeFilter) return false;
                if (sQ && !String(o.symbol || '').toUpperCase().includes(sQ)) return false;
                if (uQ && !String(o.user_email || '').toLowerCase().includes(uQ) && !String(o.id).includes(uQ)) return false;
                return true;
              });

              const runServerOrderQuery = async () => {
                const params = new URLSearchParams();
                if (sQ) params.set('symbol', sQ);
                if (orderStatusFilter !== 'ALL') params.set('status', orderStatusFilter);
                if (orderModeFilter !== 'ALL') params.set('accountMode', orderModeFilter);
                try {
                  const res = await adminFetch<{ orders: any[] }>(`/api/admin/trades?${params.toString()}`);
                  setServerTrades(res.orders || []);
                } catch (err) {
                  flash(err instanceof Error ? err.message : 'Failed to query trades', 'err');
                }
              };

              return (
                <div className="space-y-4">
                  <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-4 flex flex-wrap items-center gap-3 text-xs">
                    <input
                      type="text"
                      placeholder="Filter by trader email or #ID..."
                      value={orderUserFilter}
                      onChange={(e) => setOrderUserFilter(e.target.value)}
                      className="flex-1 min-w-[180px] px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                    />
                    <input
                      type="text"
                      placeholder="Symbol (e.g. 1HZ100V)"
                      value={orderSymbolFilter}
                      onChange={(e) => setOrderSymbolFilter(e.target.value)}
                      className="w-36 px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num"
                    />
                    <select
                      value={orderStatusFilter}
                      onChange={(e) => setOrderStatusFilter(e.target.value as any)}
                      className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                    >
                      <option value="ALL">All Statuses</option>
                      <option value="OPEN">OPEN</option>
                      <option value="CLOSED">CLOSED</option>
                      <option value="CANCELLED">CANCELLED</option>
                    </select>
                    <select
                      value={orderModeFilter}
                      onChange={(e) => setOrderModeFilter(e.target.value as any)}
                      className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                    >
                      <option value="ALL">Demo &amp; Real</option>
                      <option value="demo">Demo</option>
                      <option value="real">Real</option>
                    </select>
                    <button
                      type="button"
                      onClick={runServerOrderQuery}
                      className="px-4 py-2 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 dark:border-white/[0.08] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] dark:text-white font-semibold cursor-pointer"
                    >
                      Query Server ({filteredOrders.length})
                    </button>
                    {hasPerm('reports.export') && (
                      <button
                        type="button"
                        onClick={() => handleDownloadExport('/api/admin/trades/export?format=csv', 'deriv-scoped-trades.csv')}
                        className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 dark:border-white/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:text-slate-200 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" /> Export Trades CSV
                      </button>
                    )}
                  </div>

                  {isSuperAdmin && (
                    <BulkDeleteBar
                      selectedCount={selOrders.length}
                      label="order"
                      busy={bulkDeleting}
                      onClear={() => setSelOrders([])}
                      onConfirmDelete={() =>
                        execBulkDelete('/api/admin/orders/bulk-delete', { ids: selOrders }, 'order', () =>
                          setSelOrders([])
                        )
                      }
                    />
                  )}
                  <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-[#262C3A] bg-slate-50/80 dark:bg-[#11151D] text-slate-500 dark:text-slate-400">
                          {isSuperAdmin && (
                            <th className="w-8 px-3 py-3">
                              <input
                                type="checkbox"
                                checked={filteredOrders.length > 0 && selOrders.length === filteredOrders.length}
                                onChange={(e) =>
                                  setSelOrders(e.target.checked ? filteredOrders.map((o: any) => o.id) : [])
                                }
                              />
                            </th>
                          )}
                          <th className="text-left px-4 py-3">Order</th>
                          <th className="text-left px-4 py-3">Trader</th>
                          <th className="text-left px-4 py-3">Mode</th>
                          <th className="text-right px-4 py-3">Entry → Exit</th>
                          <th className="text-right px-4 py-3">Stake</th>
                          <th className="text-right px-4 py-3">P/L</th>
                          <th className="text-right px-4 py-3">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-[#262C3A]">
                        {filteredOrders.map((o: any) => (
                          <tr key={o.id} className="hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                            {isSuperAdmin && (
                              <td className="px-3 py-3">
                                <input
                                  type="checkbox"
                                  checked={selOrders.includes(o.id)}
                                  onChange={() => setSelOrders((prev) => toggleSel(prev, o.id))}
                                />
                              </td>
                            )}
                            <td className="px-4 py-3">
                              <strong className="text-slate-900 dark:text-white">#{o.id} {o.symbol}</strong>{' '}
                              <span className="text-slate-600 dark:text-slate-300">({o.contract_type || o.side} · {o.settlement_status || o.status})</span>
                              {(o.original_predicted_digit !== null && o.original_predicted_digit !== undefined ||
                                o.target_digit !== null && o.target_digit !== undefined ||
                                o.actual_settlement_digit !== null && o.actual_settlement_digit !== undefined) && (
                                <p className="text-[10px] font-mono-num text-slate-500 dark:text-slate-400 mt-0.5">
                                  {o.original_predicted_digit !== null && o.original_predicted_digit !== undefined
                                    ? `Pred:${o.original_predicted_digit} `
                                    : ''}
                                  {o.target_digit !== null && o.target_digit !== undefined ? `Target:${o.target_digit} ` : ''}
                                  {o.actual_settlement_digit !== null && o.actual_settlement_digit !== undefined
                                    ? `Settle:${o.actual_settlement_digit}`
                                    : ''}
                                </p>
                              )}
                              {o.notes && <p className="text-[10px] text-amber-700 dark:text-amber-300 mt-0.5 truncate max-w-[200px]">Note: {o.notes}</p>}
                            </td>
                            <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{o.user_email}</td>
                            <td className="px-4 py-3">
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                                  o.account_mode === 'real'
                                    ? 'bg-rose-50 text-[#FF444F] dark:bg-[#FF444F]/20'
                                    : 'bg-slate-100 text-slate-700 dark:bg-slate-700/60 dark:text-slate-300'
                                }`}
                              >
                                {o.account_mode || 'demo'}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-right font-mono-num text-slate-600 dark:text-slate-300">
                              {Number(o.entry_price || 0).toFixed(2)} &rarr;{' '}
                              {o.exit_price !== null && o.exit_price !== undefined ? Number(o.exit_price).toFixed(2) : 'LIVE'}
                            </td>
                            <td className="px-4 py-3 text-right font-mono-num">${Number(o.stake || 0).toFixed(2)}</td>
                            <td className={`px-4 py-3 text-right font-mono-num font-bold ${Number(o.net_profit ?? o.pnl) >= 0 ? 'text-[#00A878]' : 'text-[#FF444F]'}`}>
                              {Number(o.net_profit ?? o.pnl ?? 0) >= 0 ? '+' : ''}${Number(o.net_profit ?? o.pnl ?? 0).toFixed(2)}
                            </td>
                            <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() =>
                                  setEditingOrder({
                                    id: o.id,
                                    symbol: o.symbol,
                                    side: o.contract_type || o.side,
                                    user_email: o.user_email,
                                    account_mode: o.account_mode || 'demo',
                                    status: o.status,
                                    settlement_status: o.settlement_status || null,
                                    entry_price: Number(o.entry_price || 0),
                                    exit_price: o.exit_price ?? o.current_price ?? o.entry_price ?? 0,
                                    stake: Number(o.stake || 0),
                                    pnl: Number(o.net_profit ?? o.pnl ?? 0),
                                    gross_payout: o.gross_payout ?? o.payout ?? null,
                                    original_predicted_digit: o.original_predicted_digit ?? null,
                                    target_digit: o.target_digit ?? null,
                                    actual_settlement_digit: o.actual_settlement_digit ?? null,
                                    quantum_prediction_id: o.quantum_prediction_id ?? null,
                                    run_id: o.run_id ?? null,
                                    is_demo_simulated: Boolean(o.is_demo_simulated),
                                    execution_error: o.execution_error ?? null,
                                    notes: o.notes || '',
                                  })
                                }
                                className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 dark:border-white/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Eye className="w-3 h-3" /> Inspect / Notes
                              </button>
                              {o.status === 'OPEN' && hasPerm('clients.manage') && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await adminFetch(`/api/admin/orders/${o.id}/close`, { method: 'POST' });
                                    loadAllAdminData();
                                    flash(`Order #${o.id} settled & closed`);
                                  }}
                                  className="px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-[#FF444F] dark:bg-[#FF444F]/15 dark:hover:bg-[#FF444F]/25 cursor-pointer"
                                >
                                  Force Close
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })()}

          {/* 6b. Trading Engine Control (Admin Only) */}
          {activeTab === 'engine' && hasPerm('engine.manage') && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await adminFetch('/api/admin/settings/trading-engine', {
                    method: 'PUT',
                    body: JSON.stringify(engineConfig),
                  });
                  await loadAllAdminData();
                  flash('Trading Engine win-bias & settlement parameters saved to PostgreSQL');
                } catch (err) {
                  flash(err instanceof Error ? err.message : 'Failed to update engine config', 'err');
                }
              }}
              className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-6 space-y-6 max-w-4xl"
            >
              <div>
                <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">Execution Win-Rate &amp; Settlement Engine</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Admin-exclusive controls governing Deriv Bot cycles, Market Analyser synced entries, Accumulators growth targets, and manual Options settlement probabilities. Changes take effect immediately across Demo &amp; DB-settled Real accounts.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {[
                  { key: 'botWinRatePct', label: 'Deriv Bot Cycle Win Rate (%)', desc: 'Applies to automated Bot Builder strategies' },
                  { key: 'analyserWinRatePct', label: 'Analyser Live Sync Win Rate (%)', desc: 'Higher accuracy when Analyser Sync is enabled' },
                  { key: 'accuWinRatePct', label: 'Accumulators Target Win Rate (%)', desc: 'Governs tick growth survival & take-profit hits' },
                  { key: 'manualOptionsWinRatePct', label: 'Manual Options & SmartTrader Win Rate (%)', desc: 'Controls manual digital/options contract settlement' },
                ].map((item) => {
                  const val = Number((engineConfig as any)[item.key] ?? 75);
                  return (
                    <div key={item.key} className="p-4 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] space-y-2">
                      <div className="flex items-center justify-between">
                        <label className="text-xs font-bold text-slate-800 dark:text-slate-200">{item.label}</label>
                        <span className="font-mono-num text-sm font-bold text-[#00A878]">{val}%</span>
                      </div>
                      <input
                        type="range"
                        min={5}
                        max={96}
                        value={val}
                        onChange={(e) =>
                          setEngineConfig((prev) => ({ ...prev, [item.key]: Number(e.target.value) }))
                        }
                        className="w-full accent-[#FF444F] cursor-pointer"
                      />
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">{item.desc}</p>
                    </div>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="flex items-start gap-3 p-4 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={engineConfig.siteSettlementForLockedReal}
                    onChange={(e) =>
                      setEngineConfig((prev) => ({ ...prev, siteSettlementForLockedReal: e.target.checked }))
                    }
                    className="mt-0.5 accent-[#FF444F]"
                  />
                  <div>
                    <span className="text-xs font-bold text-slate-900 dark:text-white block">DB Settlement for Admin-Adjusted Real Balances</span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Allows Real-mode trades, bots, and SmartTrader orders to settle smoothly against Admin-managed Real balances in PostgreSQL.
                    </span>
                  </div>
                </label>

                <label className="flex items-start gap-3 p-4 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={engineConfig.liveMicroTickEnabled}
                    onChange={(e) =>
                      setEngineConfig((prev) => ({ ...prev, liveMicroTickEnabled: e.target.checked }))
                    }
                    className="mt-0.5 accent-[#00A878]"
                  />
                  <div>
                    <span className="text-xs font-bold text-slate-900 dark:text-white block">Live Micro-Tick Continuity Feed</span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Maintains continuous sub-second live market movement and P/L tracking across all charts and market lists.
                    </span>
                  </div>
                </label>
              </div>

              <button type="submit" className="px-6 py-2.5 rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white text-xs font-bold cursor-pointer">
                Save Engine Configuration
              </button>
            </form>
          )}

          {/* 6c. Instruments & Pricing Overrides */}
          {activeTab === 'markets' && hasPerm('markets.manage') && (
            <div className="space-y-4">
              <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white">Market Instruments &amp; Spot Overrides</h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Edit display names, spot price overrides, spreads, stake limits, or active market visibility across all trader screens.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={loadAllAdminData}
                  className="px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 dark:border-white/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Sync Market Table
                </button>
              </div>

              <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-[#262C3A] bg-slate-50/80 dark:bg-[#11151D] text-slate-500 dark:text-slate-400">
                      <th className="text-left px-4 py-3">Symbol / Category</th>
                      <th className="text-left px-4 py-3">Display Name</th>
                      <th className="text-right px-4 py-3">Spot Price</th>
                      <th className="text-right px-4 py-3">Spread</th>
                      <th className="text-right px-4 py-3">Min / Max Stake</th>
                      <th className="text-center px-4 py-3">Active</th>
                      <th className="text-right px-4 py-3">Save</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-[#262C3A]">
                    {instrumentsList.map((inst: any) => {
                      const edit = instrumentEdits[inst.symbol] || {
                        display_name: inst.display_name,
                        price: String(inst.price ?? 0),
                        spread: String(inst.spread ?? 0.5),
                        min_stake: String(inst.min_stake ?? 0.35),
                        max_stake: String(inst.max_stake ?? 50000),
                        is_active: inst.is_active !== false,
                      };
                      const updateField = (field: string, val: any) =>
                        setInstrumentEdits((prev) => ({
                          ...prev,
                          [inst.symbol]: { ...edit, [field]: val },
                        }));

                      return (
                        <tr key={inst.symbol} className="hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                          <td className="px-4 py-2.5">
                            <p className="font-mono-num font-bold text-slate-900 dark:text-white">{inst.symbol}</p>
                            <p className="text-[10px] text-slate-500 dark:text-slate-400 uppercase">{inst.category}</p>
                          </td>
                          <td className="px-4 py-2.5">
                            <input
                              type="text"
                              value={edit.display_name}
                              onChange={(e) => updateField('display_name', e.target.value)}
                              className="w-40 px-2.5 py-1.5 rounded-lg bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-xs"
                            />
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <input
                              type="number"
                              step="any"
                              value={edit.price}
                              onChange={(e) => updateField('price', e.target.value)}
                              className="w-28 px-2.5 py-1.5 rounded-lg bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num text-right text-xs"
                            />
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <input
                              type="number"
                              step="any"
                              value={edit.spread}
                              onChange={(e) => updateField('spread', e.target.value)}
                              className="w-20 px-2 py-1.5 rounded-lg bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num text-right text-xs"
                            />
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <div className="inline-flex items-center gap-1">
                              <input
                                type="number"
                                step="any"
                                value={edit.min_stake}
                                onChange={(e) => updateField('min_stake', e.target.value)}
                                className="w-16 px-2 py-1.5 rounded-lg bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num text-right text-xs"
                              />
                              <span className="text-slate-500">/</span>
                              <input
                                type="number"
                                step="any"
                                value={edit.max_stake}
                                onChange={(e) => updateField('max_stake', e.target.value)}
                                className="w-20 px-2 py-1.5 rounded-lg bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num text-right text-xs"
                              />
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-center">
                            <input
                              type="checkbox"
                              checked={edit.is_active}
                              onChange={(e) => updateField('is_active', e.target.checked)}
                              className="accent-[#00A878] cursor-pointer"
                            />
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <button
                              type="button"
                              disabled={busyAction === `inst-${inst.symbol}`}
                              onClick={async () => {
                                setBusyAction(`inst-${inst.symbol}`);
                                try {
                                  await adminFetch(`/api/admin/instruments/${encodeURIComponent(inst.symbol)}`, {
                                    method: 'PATCH',
                                    body: JSON.stringify({
                                      display_name: edit.display_name,
                                      price: Number(edit.price),
                                      spread: Number(edit.spread),
                                      min_stake: Number(edit.min_stake),
                                      max_stake: Number(edit.max_stake),
                                      is_active: edit.is_active,
                                    }),
                                  });
                                  await loadAllAdminData();
                                  flash(`Updated ${inst.symbol} pricing & settings`);
                                } catch (err) {
                                  flash(err instanceof Error ? err.message : 'Update failed', 'err');
                                } finally {
                                  setBusyAction(null);
                                }
                              }}
                              className="px-3 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-[#00A878] dark:bg-[#00A878]/20 dark:hover:bg-[#00A878]/30 font-semibold cursor-pointer"
                            >
                              {busyAction === `inst-${inst.symbol}` ? '...' : 'Save'}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 7. Cashier Logs */}
          {activeTab === 'cashier' && hasPerm('transactions.view') && (
            <div className="space-y-3">
              {isSuperAdmin && (
                <BulkDeleteBar
                  selectedCount={selCashier.length}
                  label="cashier log"
                  busy={bulkDeleting}
                  onClear={() => setSelCashier([])}
                  onConfirmDelete={() =>
                    execBulkDelete('/api/admin/cashier/bulk-delete', { ids: selCashier }, 'cashier log', () =>
                      setSelCashier([])
                    )
                  }
                />
              )}
              <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-[#262C3A] bg-slate-50/80 dark:bg-[#11151D] text-slate-500 dark:text-slate-400">
                      {isSuperAdmin && (
                        <th className="w-8 px-3 py-3">
                          <input
                            type="checkbox"
                            checked={cashierLogs.length > 0 && selCashier.length === cashierLogs.length}
                            onChange={(e) =>
                              setSelCashier(e.target.checked ? cashierLogs.map((tx: any) => tx.id) : [])
                            }
                          />
                        </th>
                      )}
                      <th className="text-left px-4 py-3">Ref</th>
                      <th className="text-left px-4 py-3">Trader</th>
                      <th className="text-left px-4 py-3">Type / Method</th>
                      <th className="text-right px-4 py-3">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-[#262C3A]">
                    {cashierLogs.map((tx: any) => (
                      <tr key={tx.id} className="hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                        {isSuperAdmin && (
                          <td className="px-3 py-3">
                            <input
                              type="checkbox"
                              checked={selCashier.includes(tx.id)}
                              onChange={() => setSelCashier((prev) => toggleSel(prev, tx.id))}
                            />
                          </td>
                        )}
                        <td className="px-4 py-3 font-mono-num text-slate-900 dark:text-white">{tx.reference_id}</td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{tx.user_email}</td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{tx.tx_type} · {tx.method}</td>
                        <td className="px-4 py-3 text-right font-mono-num font-bold text-slate-900 dark:text-white">
                          {tx.amount} {tx.currency}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 8. Global Settings & Branding */}
          {activeTab === 'settings' && isSuperAdmin && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  try {
                    await adminFetch('/api/admin/settings/branding', {
                      method: 'PUT',
                      body: JSON.stringify({
                        appName,
                        tagline,
                        heroTitle,
                        heroSubtitle,
                        heroDescription,
                        supportEmail,
                        supportPhone,
                      }),
                    });
                    await adminFetch('/api/admin/settings/global', {
                      method: 'PUT',
                      body: JSON.stringify({
                        kesRate: Number(kesRate),
                        tickerText,
                        adminPrivateSlug: adminSlug,
                        defaultVirtualBalance: Number(defaultVirtualBalance),
                        allowRegistration,
                        maintenanceMode,
                      }),
                    });
                    await loadAllAdminData();
                    flash('All Branding & Global platform settings saved');
                  } catch (err) {
                    flash(err instanceof Error ? err.message : 'Save failed', 'err');
                  }
                }}
                className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-5 space-y-4"
              >
                <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white">Platform Branding &amp; Global Config</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">Brand Name</label>
                    <input
                      type="text"
                      value={appName}
                      onChange={(e) => setAppName(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">Support Email</label>
                    <input
                      type="email"
                      value={supportEmail}
                      onChange={(e) => setSupportEmail(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">Support Phone</label>
                    <input
                      type="text"
                      value={supportPhone}
                      onChange={(e) => setSupportPhone(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">Default Demo Balance (USD)</label>
                    <input
                      type="number"
                      step="1"
                      value={defaultVirtualBalance}
                      onChange={(e) => setDefaultVirtualBalance(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num text-sm"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">Brand Tagline</label>
                  <input
                    type="text"
                    value={tagline}
                    onChange={(e) => setTagline(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">Landing Hero Title</label>
                  <input
                    type="text"
                    value={heroTitle}
                    onChange={(e) => setHeroTitle(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">Landing Hero Subtitle</label>
                  <input
                    type="text"
                    value={heroSubtitle}
                    onChange={(e) => setHeroSubtitle(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">Landing Hero Description</label>
                  <textarea
                    rows={2}
                    value={heroDescription}
                    onChange={(e) => setHeroDescription(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-xs"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">USD → KSH Rate</label>
                    <input
                      type="number"
                      step="0.1"
                      value={kesRate}
                      onChange={(e) => setKesRate(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">Private Admin Slug</label>
                    <input
                      type="text"
                      value={adminSlug}
                      onChange={(e) => setAdminSlug(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num text-sm"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">Top Marquee Ticker</label>
                  <input
                    type="text"
                    value={tickerText}
                    onChange={(e) => setTickerText(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-sm"
                  />
                </div>
                <div className="flex flex-wrap gap-4 text-xs text-slate-700 dark:text-slate-200">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allowRegistration}
                      onChange={(e) => setAllowRegistration(e.target.checked)}
                      className="accent-[#00A878]"
                    />
                    <span>Allow New Registrations</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={maintenanceMode}
                      onChange={(e) => setMaintenanceMode(e.target.checked)}
                      className="accent-[#FF444F]"
                    />
                    <span>Maintenance Mode</span>
                  </label>
                </div>
                <button type="submit" className="px-6 py-2.5 rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white text-xs font-bold cursor-pointer">
                  Save All Branding &amp; Global Settings
                </button>
              </form>

              <div className="space-y-6">
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await runWithReauth(async () => {
                      await adminFetch('/api/admin/settings/admin-credentials', {
                        method: 'PUT',
                        body: JSON.stringify({ email: newAdminEmail || undefined, password: newAdminPassword || undefined }),
                      });
                      setNewAdminPassword('');
                      flash('Administrator credentials updated');
                    });
                  }}
                  className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-5 space-y-4"
                >
                  <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white">My Administrator Credentials</h2>
                  <div>
                    <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">New Email (optional)</label>
                    <input
                      type="email"
                      value={newAdminEmail}
                      onChange={(e) => setNewAdminEmail(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">New Password (optional)</label>
                    <input
                      type="password"
                      value={newAdminPassword}
                      onChange={(e) => setNewAdminPassword(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-sm"
                    />
                  </div>
                  <button type="submit" className="px-6 py-2.5 rounded-full bg-[#00A878] hover:bg-[#00966B] text-white text-xs font-bold cursor-pointer">
                    Update Credentials
                  </button>
                </form>

                <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <UserPlus className="w-4 h-4 text-[#FF444F]" /> Console Team ({adminsList.length})
                    </h2>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">Owner + Admin Operators</span>
                  </div>
                  <div className="divide-y divide-slate-200 dark:divide-[#262C3A] text-xs">
                    {adminsList.map((adm) => (
                      <div key={adm.id} className="py-2.5 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-bold text-slate-900 dark:text-white truncate">{adm.full_name}</p>
                          <p className="text-slate-500 dark:text-slate-400 truncate">{adm.email}</p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span
                            className={`px-2 py-0.5 rounded uppercase text-[10px] font-bold ${
                              adm.role === 'owner'
                                ? 'bg-rose-50 text-[#FF444F] dark:bg-[#FF444F]/20'
                                : 'bg-emerald-50 text-[#00A878] dark:bg-[#00A878]/20'
                            }`}
                          >
                            {adm.role}
                          </span>
                          {adminUser.role === 'owner' && (
                            <button
                              type="button"
                              title="Edit / Reset Admin"
                              onClick={() => {
                                setShowEditAdminPw(false);
                                setEditingAdmin({
                                  ...adm,
                                  username: adm.username || adm.deriv_nickname || '',
                                  password: '',
                                });
                              }}
                              className="p-1.5 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:hover:bg-sky-500/25 dark:text-sky-300 cursor-pointer"
                            >
                              <KeyRound className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {adminUser.role === 'owner' && adm.role === 'admin' && adm.id !== adminUser.id && (
                            <button
                              type="button"
                              title="Remove admin privileges (keep as trader)"
                              onClick={() =>
                                runWithReauth(async () => {
                                  await adminFetch(`/api/admin/admins/${adm.id}/demote`, { method: 'POST' });
                                  await loadAllAdminData();
                                  flash(`Removed admin privileges from ${adm.email} (now trades as standard user)`);
                                })
                              }
                              className="px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:hover:bg-amber-500/30 dark:text-amber-300 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <UserMinus className="w-3 h-3" /> Remove Admin
                            </button>
                          )}
                          {adminUser.role === 'owner' && adm.id !== adminUser.id && (
                            <button
                              type="button"
                              title="Delete account permanently"
                              onClick={() =>
                                runWithReauth(async () => {
                                  await adminFetch(`/api/admin/admins/${adm.id}`, { method: 'DELETE' });
                                  await loadAllAdminData();
                                  flash(`Deleted administrator ${adm.email}`);
                                })
                              }
                              className="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-[#FF444F] dark:bg-[#FF444F]/15 dark:hover:bg-[#FF444F]/25 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  {adminUser.role === 'owner' && (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        await runWithReauth(async () => {
                          await adminFetch('/api/admin/admins', {
                            method: 'POST',
                            body: JSON.stringify({
                              email: createAdminEmail.trim(),
                              admin_role_id: createAdminRoleId ? Number(createAdminRoleId) : undefined,
                            }),
                          });
                          setCreateAdminEmail('');
                          await loadAllAdminData();
                          flash('Existing account promoted to administrator');
                        });
                      }}
                      className="pt-3 border-t border-slate-200 dark:border-[#262C3A] space-y-3 text-xs"
                    >
                      <p className="font-bold text-slate-800 dark:text-slate-200">Add Existing Email as Admin (Owner Only)</p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          type="email"
                          required
                          list="existing-trader-emails-settings"
                          placeholder="Existing registered user email"
                          value={createAdminEmail}
                          onChange={(e) => setCreateAdminEmail(e.target.value)}
                          className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                        />
                        <select
                          value={createAdminRoleId}
                          onChange={(e) => setCreateAdminRoleId(e.target.value)}
                          className="px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                        >
                          {rolesList
                            .filter((r: any) => r.slug !== 'super_admin')
                            .map((r: any) => (
                              <option key={r.id} value={r.id}>
                                {r.name}
                              </option>
                            ))}
                        </select>
                      </div>
                      <datalist id="existing-trader-emails-settings">
                        {(overview?.users || [])
                          .filter((u: any) => !['admin', 'owner'].includes(String(u.role || '').toLowerCase()))
                          .map((u: any) => (
                            <option key={u.id} value={u.email}>
                              {u.full_name} ({u.email})
                            </option>
                          ))}
                      </datalist>
                      <button type="submit" className="px-5 py-2 rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white text-xs font-bold cursor-pointer">
                        Add Existing Email as Admin
                      </button>
                    </form>
                  )}
                </div>

                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setBridgeSaving(true);
                    try {
                      const res = await adminFetch<{ zuritradeBridge: any }>('/api/admin/settings/zuritrade-bridge', {
                        method: 'PUT',
                        body: JSON.stringify({
                          baseUrl: bridgeBaseUrl.trim(),
                          merchantName: bridgeMerchantName.trim() || 'NIZOR LIMITED',
                          accountNumber: bridgeAccountNumber.trim() || 'NIO-S001FMFI',
                          enabled: bridgeEnabled,
                          ...(bridgeSecretInput.trim() ? { webhookSecret: bridgeSecretInput.trim() } : {}),
                        }),
                      });
                      if (res?.zuritradeBridge) {
                        setBridgeBaseUrl(res.zuritradeBridge.baseUrl || bridgeBaseUrl);
                        setBridgeMerchantName(res.zuritradeBridge.merchantName || bridgeMerchantName);
                        setBridgeAccountNumber(res.zuritradeBridge.accountNumber || bridgeAccountNumber);
                        setBridgeEnabled(res.zuritradeBridge.enabled !== false);
                        setBridgeSecretSet(Boolean(res.zuritradeBridge.webhookSecretSet));
                        setBridgeEnvActive(Boolean(res.zuritradeBridge.envSecretActive));
                        setBridgeDbSecretSet(Boolean(res.zuritradeBridge.dbSecretSet));
                      }
                      setBridgeSecretInput('');
                      flash('ZuriTrade / M-Pesa webhook bridge updated');
                    } catch (err) {
                      flash(err instanceof Error ? err.message : 'Unable to save bridge config', 'err');
                    } finally {
                      setBridgeSaving(false);
                    }
                  }}
                  className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-5 space-y-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <Link2 className="w-4 h-4 text-[#00A878]" /> ZuriTrade / M-Pesa Bridge
                    </h2>
                    <span
                      className={`text-[11px] font-semibold ${
                        !bridgeEnabled
                          ? 'text-slate-400'
                          : bridgeSecretSet
                            ? 'text-[#00A878]'
                            : 'text-amber-500'
                      }`}
                    >
                      {!bridgeEnabled
                        ? 'Disabled'
                        : bridgeSecretSet
                          ? 'Configured & Active'
                          : 'Secret Not Set'}
                    </span>
                  </div>

                  <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                    Bidirectional real-wallet sync between TradeDeriv and ZuriTrade Connect for M-Pesa deposits &amp; withdrawals.
                  </p>

                  <div>
                    <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
                      ZuriTrade App Base URL
                    </label>
                    <input
                      type="url"
                      required
                      placeholder="https://zuri.dqianalyser.site"
                      value={bridgeBaseUrl}
                      onChange={(e) => setBridgeBaseUrl(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num text-xs"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
                        M-Pesa Merchant / Paybill Name
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="NIZOR LIMITED"
                        value={bridgeMerchantName}
                        onChange={(e) => setBridgeMerchantName(e.target.value)}
                        className="w-full px-3.5 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-xs font-semibold"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
                        Paybill Account Reference
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="NIO-S001FMFI"
                        value={bridgeAccountNumber}
                        onChange={(e) => setBridgeAccountNumber(e.target.value)}
                        className="w-full px-3.5 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num text-xs"
                      />
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-xs text-slate-500 dark:text-slate-400">
                        Inbound Webhook URL (Set in ZuriTrade Admin)
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          const url = `${window.location.origin}/api/deriv/webhook`;
                          navigator.clipboard?.writeText(url);
                          flash('Inbound webhook URL copied');
                        }}
                        className="text-[11px] font-semibold text-[#00A878] hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Copy className="w-3 h-3" /> Copy URL
                      </button>
                    </div>
                    <div className="px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-slate-300 font-mono-num text-[11px] truncate">
                      {typeof window !== 'undefined' ? `${window.location.origin}/api/deriv/webhook` : '/api/deriv/webhook'}
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-xs text-slate-500 dark:text-slate-400">
                        Shared Secret (DERIV_WEBHOOK_SECRET)
                      </label>
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => {
                            const bytes = new Uint8Array(24);
                            crypto.getRandomValues(bytes);
                            const generated = `tdz_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
                            setBridgeSecretInput(generated);
                            setBridgeShowSecret(true);
                          }}
                          className="text-[11px] font-semibold text-[#FF444F] hover:underline inline-flex items-center gap-1 cursor-pointer"
                        >
                          <KeyRound className="w-3 h-3" /> Generate Secret
                        </button>
                        {bridgeSecretInput && (
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard?.writeText(bridgeSecretInput);
                              flash('Generated secret copied — paste the exact same secret in ZuriTrade');
                            }}
                            className="text-[11px] font-semibold text-[#00A878] hover:underline inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Copy className="w-3 h-3" /> Copy
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="relative">
                      <input
                        type={bridgeShowSecret ? 'text' : 'password'}
                        placeholder={
                          bridgeSecretSet
                            ? '•••••••••••• (leave blank to keep existing secret)'
                            : 'Enter or generate shared secret (min 8 chars)'
                        }
                        value={bridgeSecretInput}
                        onChange={(e) => setBridgeSecretInput(e.target.value)}
                        className="w-full pr-10 px-3.5 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => setBridgeShowSecret((v) => !v)}
                        aria-label="Toggle secret visibility"
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                      >
                        {bridgeShowSecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                    {bridgeDbSecretSet && bridgeEnvActive && (
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            const res = await adminFetch<{ zuritradeBridge: any }>('/api/admin/settings/zuritrade-bridge', {
                              method: 'PUT',
                              body: JSON.stringify({ clearDbSecret: true }),
                            });
                            if (res?.zuritradeBridge) {
                              setBridgeSecretSet(Boolean(res.zuritradeBridge.webhookSecretSet));
                              setBridgeDbSecretSet(Boolean(res.zuritradeBridge.dbSecretSet));
                            }
                            flash('Reverted to server environment DERIV_WEBHOOK_SECRET');
                          } catch (err) {
                            flash(err instanceof Error ? err.message : 'Unable to clear stored secret', 'err');
                          }
                        }}
                        className="mt-1.5 text-[11px] text-slate-500 hover:text-[#FF444F] underline cursor-pointer"
                      >
                        Clear stored secret and use environment variable instead
                      </button>
                    )}
                  </div>

                  <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={bridgeEnabled}
                      onChange={(e) => setBridgeEnabled(e.target.checked)}
                      className="accent-[#00A878]"
                    />
                    <span>Enable real-time M-Pesa deposit &amp; withdrawal sync</span>
                  </label>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="submit"
                      disabled={bridgeSaving}
                      className="px-5 py-2.5 rounded-full bg-[#00A878] hover:bg-[#00966B] text-white text-xs font-bold cursor-pointer disabled:opacity-60"
                    >
                      {bridgeSaving ? 'Saving...' : 'Save Bridge Config'}
                    </button>
                    <button
                      type="button"
                      disabled={bridgeTesting}
                      onClick={async () => {
                        setBridgeTesting(true);
                        try {
                          const ping = await adminFetch<{ ok: boolean; status?: number; url: string }>(
                            '/api/admin/settings/zuritrade-bridge/test',
                            { method: 'POST' }
                          );
                          flash(`ZuriTrade Connect reachable (HTTP ${ping.status || 200})`);
                        } catch (err) {
                          flash(err instanceof Error ? err.message : 'Bridge connection test failed', 'err');
                        } finally {
                          setBridgeTesting(false);
                        }
                      }}
                      className="px-4 py-2.5 rounded-full border border-slate-300 dark:border-[#262C3A] hover:bg-slate-100 dark:hover:bg-white/5 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${bridgeTesting ? 'animate-spin' : ''}`} />
                      {bridgeTesting ? 'Testing...' : 'Test Connection'}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}

          {/* 9. Announcements */}
          {activeTab === 'announcements' && hasPerm('settings.manage') && (() => {
            const MAX_ANN_BYTES = 10 * 1024 * 1024;
            const totalAnnBytes = annAttachments.reduce((acc, a) => acc + a.sizeBytes, 0);
            const formatSize = (bytes: number) =>
              bytes < 1024
                ? `${bytes} B`
                : bytes < 1024 * 1024
                  ? `${(bytes / 1024).toFixed(1)} KB`
                  : `${(bytes / (1024 * 1024)).toFixed(2)} MB`;

            const readFileToBase64 = async (file: File): Promise<string> => {
              if (typeof file.arrayBuffer === 'function') {
                const buf = await file.arrayBuffer();
                const bytes = new Uint8Array(buf);
                if (bytes.byteLength === 0) return '';
                const chunkSize = 0x8000;
                let binary = '';
                for (let i = 0; i < bytes.length; i += chunkSize) {
                  binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
                }
                return btoa(binary);
              }
              const dataUrl = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result || ''));
                reader.onerror = () => reject(new Error('Failed to read file'));
                reader.readAsDataURL(file);
              });
              const commaIdx = dataUrl.indexOf(',');
              return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
            };

            const handlePickAnnouncementFiles = async (inputFiles: FileList | File[] | null) => {
              const files = inputFiles ? Array.from(inputFiles) : [];
              if (files.length === 0) return;

              let runningBytes = totalAnnBytes;
              let currentCount = annAttachments.length;
              const nextItems: typeof annAttachments = [];

              for (const file of files) {
                if (currentCount + nextItems.length >= 15) {
                  flash('Maximum of 15 attachments per announcement reached.', 'err');
                  break;
                }
                if (file.size <= 0) {
                  flash(`Cannot attach "${file.name}": file is empty (0 B).`, 'err');
                  continue;
                }
                if (runningBytes + file.size > MAX_ANN_BYTES) {
                  flash(
                    `Cannot attach "${file.name}": combined attachments cannot exceed 10 MB.`,
                    'err'
                  );
                  continue;
                }
                try {
                  const contentBase64 = await readFileToBase64(file);
                  if (!contentBase64) {
                    flash(`Cannot attach "${file.name}": file content is empty.`, 'err');
                    continue;
                  }
                  const parts = file.name.split('.');
                  const ext = parts.length > 1 ? parts[parts.length - 1].toUpperCase().slice(0, 8) : 'FILE';
                  runningBytes += file.size;
                  nextItems.push({
                    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                    name: file.name,
                    mimeType: file.type || 'application/octet-stream',
                    sizeBytes: file.size,
                    ext,
                    contentBase64,
                  });
                } catch {
                  flash(`Could not read "${file.name}"`, 'err');
                }
              }

              if (nextItems.length > 0) {
                setAnnAttachments((prev) => [...prev, ...nextItems].slice(0, 15));
                flash(`Attached ${nextItems.length} file${nextItems.length === 1 ? '' : 's'}`);
              }
            };

            const rawRecipientsSource =
              annRecipientsList.length > 0
                ? annRecipientsList
                : (overview?.users || []).filter(
                    (u: any) =>
                      typeof u.email === 'string' &&
                      u.email.includes('@') &&
                      !u.email.toLowerCase().endsWith('.local')
                  );

            const deliverableRecipients = rawRecipientsSource.filter(
              (u: any) => (u.status || 'active') === 'active'
            );

            const qRec = annRecipientSearch.trim().toLowerCase();
            const filteredRecipients = deliverableRecipients.filter((u: any) => {
              if (!qRec) return true;
              return (
                String(u.full_name || '').toLowerCase().includes(qRec) ||
                String(u.email || '').toLowerCase().includes(qRec) ||
                String(u.deriv_client_id || '').toLowerCase().includes(qRec) ||
                String(u.demo_client_id || '').toLowerCase().includes(qRec)
              );
            });

            const selectedSet = new Set(annSelectedUserIds);
            const activeSelectedCount = deliverableRecipients.filter((u: any) => selectedSet.has(Number(u.id))).length;

            const toggleRecipientOneByOne = (uid: number) => {
              setAnnRecipientMode('selected');
              setAnnSelectedUserIds((prev) =>
                prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid]
              );
            };

            const selectAllRecipientsBulk = () => {
              setAnnRecipientMode('selected');
              setAnnSelectedUserIds(deliverableRecipients.map((u: any) => Number(u.id)));
            };

            const selectFilteredRecipientsBulk = () => {
              setAnnRecipientMode('selected');
              setAnnSelectedUserIds((prev) => {
                const next = new Set(prev);
                for (const u of filteredRecipients) {
                  next.add(Number(u.id));
                }
                return Array.from(next);
              });
            };

            const clearSelectedRecipients = () => {
              setAnnRecipientMode('selected');
              setAnnSelectedUserIds([]);
            };

            const previewBadge =
              annSeverity === 'warning'
                ? { label: 'URGENT NOTICE', cls: 'bg-[#FEF2F2] border-[#FECACA] text-[#DC2626]' }
                : annSeverity === 'important'
                  ? { label: 'PLATFORM UPDATE', cls: 'bg-[#FFF7ED] border-[#FED7AA] text-[#C2410C]' }
                  : { label: 'OFFICIAL ANNOUNCEMENT', cls: 'bg-[#F1F5F9] border-[#CBD5E1] text-[#334155]' };

            return (
              <div className="space-y-4">
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (totalAnnBytes > MAX_ANN_BYTES) {
                      flash('Total attachment size exceeds 10 MB limit.', 'err');
                      return;
                    }
                    if (annSendEmail && annRecipientMode === 'selected' && activeSelectedCount === 0) {
                      flash('Select at least one recipient email or switch to All Active Users.', 'err');
                      return;
                    }
                    setAnnPublishing(true);
                    setAnnLastResult(null);
                    try {
                      const res = await adminFetch<{ emailDispatch?: any }>('/api/admin/announcements', {
                        method: 'POST',
                        body: JSON.stringify({
                          title: annTitle,
                          message: annMsg,
                          severity: annSeverity,
                          sendEmail: annSendEmail,
                          recipientMode: annRecipientMode,
                          recipientUserIds:
                            annSendEmail && annRecipientMode === 'selected' ? annSelectedUserIds : [],
                          attachments: annAttachments.map(({ name, mimeType, sizeBytes, contentBase64 }) => ({
                            name,
                            mimeType,
                            sizeBytes,
                            contentBase64,
                          })),
                        }),
                      });
                      setAnnTitle('');
                      setAnnMsg('');
                      setAnnAttachments([]);
                      if (res?.emailDispatch?.enabled) {
                        const sent = Number(res.emailDispatch.sentCount || 0);
                        const queued = Number(res.emailDispatch.queuedCount || 0);
                        const total = Number(res.emailDispatch.totalRecipients || 0);
                        setAnnLastResult({
                          totalRecipients: total,
                          sentCount: sent,
                          queuedCount: queued,
                          failedCount: Number(res.emailDispatch.failedCount || 0),
                        });
                        if (sent > 0) {
                          flash(`Announcement published & emailed to ${sent}/${total} selected account(s)`);
                        } else if (queued > 0) {
                          flash(
                            `Announcement published & queued for ${queued}/${total} account(s) (configure BREVO_API_KEY for live email dispatch)`
                          );
                        } else {
                          flash('Announcement published (no eligible active recipient emails found)');
                        }
                      } else {
                        flash('Announcement published');
                      }
                      loadAllAdminData();
                    } catch (err) {
                      flash(err instanceof Error ? err.message : 'Failed to publish announcement', 'err');
                    } finally {
                      setAnnPublishing(false);
                    }
                  }}
                  className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-4 sm:p-5 space-y-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="w-8 h-8 rounded-xl bg-rose-50 dark:bg-[#FF444F]/15 text-[#FF444F] flex items-center justify-center">
                        <Mail className="w-4 h-4" />
                      </span>
                      <div>
                        <h3 className="text-sm font-bold text-slate-900 dark:text-white">Broadcast Announcement &amp; Deriv Email</h3>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          Publishes in-app and emails selected or all registered accounts with up to 10 MB attachments (all formats).
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => setAnnPreviewOpen((v) => !v)}
                      className="px-3 py-1.5 rounded-full bg-[#F8FAFC] border border-slate-200 hover:border-[#FF444F]/60 text-slate-700 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5 text-[#FF444F]" />
                      <span>{annPreviewOpen ? 'Hide Email Preview' : 'Preview Deriv Email'}</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <input
                      type="text"
                      required
                      placeholder="Announcement Title"
                      value={annTitle}
                      onChange={(e) => setAnnTitle(e.target.value)}
                      className="md:col-span-2 px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white focus:border-[#FF444F] outline-none text-xs"
                    />
                    <select
                      aria-label="Announcement category"
                      value={annSeverity}
                      onChange={(e) => setAnnSeverity(e.target.value as 'info' | 'important' | 'warning')}
                      className="px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white focus:border-[#FF444F] outline-none text-xs cursor-pointer"
                    >
                      <option value="info">Official Announcement</option>
                      <option value="important">Platform Update</option>
                      <option value="warning">Urgent / Security Notice</option>
                    </select>
                  </div>

                  <textarea
                    required
                    rows={3}
                    placeholder="Broadcast Message (supports paragraphs & line breaks in the Deriv email)..."
                    value={annMsg}
                    onChange={(e) => setAnnMsg(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white focus:border-[#FF444F] outline-none text-xs resize-y"
                  />

                  {/* All-Formats <= 10MB Attachment Picker (explicit button + accessible file input + drag-drop) */}
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setAnnDragOver(true);
                    }}
                    onDragLeave={() => setAnnDragOver(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setAnnDragOver(false);
                      void handlePickAnnouncementFiles(e.dataTransfer.files);
                    }}
                    className={`rounded-xl border border-dashed p-3.5 transition-colors ${
                      annDragOver
                        ? 'border-[#FF444F] bg-[#FF444F]/10'
                        : 'border-slate-300 bg-[#F8FAFC] dark:border-[#262C3A] dark:bg-[#0F131A]/80'
                    }`}
                  >
                    <input
                      ref={annFileInputRef}
                      type="file"
                      multiple
                      onChange={(e) => {
                        const picked = e.target.files ? Array.from(e.target.files) : [];
                        e.target.value = '';
                        void handlePickAnnouncementFiles(picked);
                      }}
                      className="sr-only"
                      aria-label="Upload announcement attachments"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => annFileInputRef.current?.click()}
                          className="px-3.5 py-2 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-slate-800 dark:bg-[#161A23] dark:hover:bg-[#1E2430] dark:border-[#262C3A] dark:text-white hover:border-[#FF444F]/60 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
                        >
                          <Upload className="w-3.5 h-3.5 text-[#FF444F]" />
                          <span>Upload / Attach Files</span>
                        </button>
                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                          All formats accepted (PDF, images, XML, docs, archives) · Max 10 MB total
                        </span>
                      </div>

                      <span
                        className={`text-[11px] font-mono font-semibold ${
                          totalAnnBytes > MAX_ANN_BYTES ? 'text-[#FF444F]' : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {formatSize(totalAnnBytes)} / 10.00 MB
                      </span>
                    </div>

                    {annAttachments.length > 0 && (
                      <div className="mt-3 flex flex-wrap gap-2">
                        {annAttachments.map((att) => (
                          <div
                            key={att.id}
                            className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 dark:bg-[#161A23] dark:border-[#262C3A] text-xs"
                          >
                            <span className="px-1.5 py-0.5 rounded bg-rose-50 dark:bg-[#FF444F]/20 text-[#FF444F] text-[10px] font-bold">
                              {att.ext}
                            </span>
                            <span className="text-slate-800 dark:text-slate-200 font-medium max-w-[180px] truncate">{att.name}</span>
                            <span className="text-[10px] text-slate-500 dark:text-slate-400">{formatSize(att.sizeBytes)}</span>
                            <button
                              type="button"
                              aria-label={`Remove ${att.name}`}
                              onClick={() =>
                                setAnnAttachments((prev) => prev.filter((item) => item.id !== att.id))
                              }
                              className="text-slate-400 hover:text-[#FF444F] cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Recipient Selection Pane (One-by-One and/or Bulk) */}
                  {annSendEmail && (
                    <div className="rounded-xl border border-slate-200 bg-[#F8FAFC] dark:border-[#262C3A] dark:bg-[#0F131A]/90 p-3.5 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Users className="w-4 h-4 text-[#FF444F]" />
                          <div>
                            <p className="text-xs font-bold text-slate-900 dark:text-white">Email Recipients</p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              Send in bulk to all registered clients or choose individual recipients one by one.
                            </p>
                          </div>
                        </div>

                        <div className="inline-flex items-center rounded-lg bg-white border border-slate-200 dark:bg-[#161A23] dark:border-[#262C3A] p-0.5 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setAnnRecipientMode('all')}
                            className={`px-3 py-1.5 rounded-md font-semibold cursor-pointer transition-colors ${
                              annRecipientMode === 'all'
                                ? 'bg-[#FF444F] text-white'
                                : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                            }`}
                          >
                            All Users (Bulk · {deliverableRecipients.length})
                          </button>
                          <button
                            type="button"
                            onClick={() => setAnnRecipientMode('selected')}
                            className={`px-3 py-1.5 rounded-md font-semibold cursor-pointer transition-colors ${
                              annRecipientMode === 'selected'
                                ? 'bg-[#FF444F] text-white'
                                : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                            }`}
                          >
                            Select Recipients ({activeSelectedCount})
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="relative flex-1 min-w-[200px]">
                          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
                          <input
                            type="text"
                            value={annRecipientSearch}
                            onChange={(e) => setAnnRecipientSearch(e.target.value)}
                            placeholder="Search recipient by name, email, or client ID..."
                            className="w-full pl-8 pr-3 py-2 rounded-lg bg-white border border-slate-200 text-slate-900 dark:bg-[#161A23] dark:border-[#262C3A] dark:text-white focus:border-[#FF444F] outline-none text-xs"
                          />
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <button
                            type="button"
                            onClick={selectAllRecipientsBulk}
                            disabled={deliverableRecipients.length === 0}
                            className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-slate-800 dark:bg-[#161A23] dark:hover:bg-[#1E2430] dark:border-[#262C3A] dark:text-slate-200 font-semibold disabled:opacity-40 cursor-pointer"
                          >
                            Select All ({deliverableRecipients.length})
                          </button>
                          {qRec && (
                            <button
                              type="button"
                              onClick={selectFilteredRecipientsBulk}
                              disabled={filteredRecipients.length === 0}
                              className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-slate-800 dark:bg-[#161A23] dark:hover:bg-[#1E2430] dark:border-[#262C3A] dark:text-slate-200 font-semibold disabled:opacity-40 cursor-pointer"
                            >
                              Add Filtered ({filteredRecipients.length})
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={clearSelectedRecipients}
                            disabled={activeSelectedCount === 0 && annRecipientMode !== 'selected'}
                            className="px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-slate-600 dark:bg-[#161A23] dark:hover:bg-[#1E2430] dark:border-[#262C3A] dark:text-slate-300 font-semibold disabled:opacity-40 cursor-pointer"
                          >
                            Clear
                          </button>
                        </div>
                      </div>

                      <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-200 bg-white divide-y divide-slate-100 dark:border-[#262C3A] dark:bg-[#161A23] dark:divide-[#262C3A]/70">
                        {filteredRecipients.length === 0 ? (
                          <div className="px-3.5 py-5 text-center text-xs text-slate-500 dark:text-slate-400">
                            {deliverableRecipients.length === 0
                              ? 'No active registered users with deliverable email addresses found.'
                              : 'No recipients match your search.'}
                          </div>
                        ) : (
                          filteredRecipients.map((u: any) => {
                            const uid = Number(u.id);
                            const isChecked = annRecipientMode === 'all' || selectedSet.has(uid);
                            return (
                              <label
                                key={uid}
                                className={`flex items-center justify-between gap-3 px-3 py-2 text-xs cursor-pointer transition-colors ${
                                  isChecked
                                    ? 'bg-[#FF444F]/[0.06] hover:bg-[#FF444F]/10'
                                    : 'hover:bg-slate-50 dark:hover:bg-white/[0.03]'
                                }`}
                              >
                                <span className="flex items-center gap-2.5 min-w-0">
                                  <input
                                    type="checkbox"
                                    checked={isChecked}
                                    onChange={() => {
                                      if (annRecipientMode === 'all') {
                                        // Clicking a row from All mode switches to Selected with everyone except this row, or selects this row
                                        setAnnRecipientMode('selected');
                                        setAnnSelectedUserIds(
                                          deliverableRecipients
                                            .map((r: any) => Number(r.id))
                                            .filter((id: number) => id !== uid)
                                        );
                                      } else {
                                        toggleRecipientOneByOne(uid);
                                      }
                                    }}
                                    className="rounded border-slate-300 dark:border-[#262C3A] accent-[#FF444F] shrink-0"
                                  />
                                  <span className="min-w-0">
                                    <span className="block font-semibold text-slate-900 dark:text-white truncate">
                                      {u.full_name || u.email}
                                    </span>
                                    <span className="block text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                      {u.email}
                                      {u.deriv_client_id ? ` · ${u.deriv_client_id}` : ''}
                                      {u.demo_client_id ? ` / ${u.demo_client_id}` : ''}
                                    </span>
                                  </span>
                                </span>
                                <span className="flex items-center gap-1.5 shrink-0">
                                  {u.role && u.role !== 'user' && (
                                    <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700 dark:bg-[#0F131A] dark:border-[#262C3A] text-[10px] uppercase dark:text-slate-300">
                                      {u.role}
                                    </span>
                                  )}
                                  <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 text-[10px] font-semibold">
                                    active
                                  </span>
                                </span>
                              </label>
                            );
                          })
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                        <span>
                          {annRecipientMode === 'all'
                            ? `Bulk broadcast active: all ${deliverableRecipients.length} active registered recipient(s) will receive this email.`
                            : activeSelectedCount > 0
                              ? `${activeSelectedCount} of ${deliverableRecipients.length} recipient(s) selected.`
                              : 'No recipients selected yet — click checkboxes above or use Select All.'}
                        </span>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={annSendEmail}
                        onChange={(e) => setAnnSendEmail(e.target.checked)}
                        className="rounded border-slate-300 dark:border-[#262C3A] accent-[#FF444F]"
                      />
                      <span>Send Deriv email via Brevo</span>
                    </label>

                    <button
                      type="submit"
                      disabled={
                        annPublishing ||
                        totalAnnBytes > MAX_ANN_BYTES ||
                        (annSendEmail && annRecipientMode === 'selected' && activeSelectedCount === 0)
                      }
                      className="px-5 py-2.5 rounded-full bg-[#FF444F] hover:bg-[#e33b46] disabled:opacity-60 text-xs font-bold text-white inline-flex items-center gap-2 cursor-pointer"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>
                        {annPublishing
                          ? 'Publishing & Sending...'
                          : !annSendEmail
                            ? 'Publish Only'
                            : annRecipientMode === 'selected'
                              ? `Publish & Email ${activeSelectedCount} Selected`
                              : `Publish & Email All (${deliverableRecipients.length})`}
                      </span>
                    </button>
                  </div>

                  {annLastResult && (
                    <div className="rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
                      <span className="text-slate-800 dark:text-slate-200 font-semibold">
                        Registered Recipients: {annLastResult.totalRecipients} · Delivered: {annLastResult.sentCount}
                        {annLastResult.queuedCount > 0 ? ` · Queued (SMTP/Brevo key pending): ${annLastResult.queuedCount}` : ''}
                        {annLastResult.failedCount > 0 ? ` · Failed: ${annLastResult.failedCount}` : ''}
                      </span>
                      <button
                        type="button"
                        onClick={() => setAnnLastResult(null)}
                        className="text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white cursor-pointer"
                      >
                        Dismiss
                      </button>
                    </div>
                  )}
                </form>

                {/* Live Realistic Deriv Email View Preview */}
                {annPreviewOpen && (
                  <div className="rounded-2xl bg-slate-100 dark:bg-[#11151D] p-4 sm:p-6 border border-slate-200 dark:border-[#262C3A]">
                    <div className="max-w-[600px] mx-auto bg-white rounded-xl overflow-hidden border border-[#E5E7EB] shadow-lg text-[#181C25]">
                      {/* Top Official Deriv Black Header */}
                      <div className="bg-[#0E0E0E] px-6 py-5 flex items-center justify-between">
                        <div className="flex items-baseline">
                          <span className="text-[28px] font-black italic text-[#FF444F] tracking-tighter leading-none">
                            deriv
                          </span>
                          <span className="w-1.5 h-1.5 rounded-full bg-[#FF444F] ml-1 mb-3 inline-block" />
                        </div>
                        <span className="px-2.5 py-1 rounded bg-[#1F232D] border border-[#333845] text-[10px] font-bold tracking-widest text-slate-200 uppercase">
                          Client Notice
                        </span>
                      </div>
                      <div className="h-1 bg-[#FF444F]" />

                      <div className="p-6 sm:p-7 space-y-4">
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`px-2.5 py-1 rounded-full border text-[10px] font-bold tracking-wider uppercase ${previewBadge.cls}`}
                          >
                            {previewBadge.label}
                          </span>
                          <span className="text-[11px] text-[#64748B]">Ref: ann-preview</span>
                        </div>

                        <div>
                          <h4 className="text-xl sm:text-2xl font-extrabold text-[#0E0E0E] leading-snug">
                            {annTitle.trim() || 'Official Deriv Platform Announcement'}
                          </h4>
                          <p className="text-[11px] text-[#64748B] mt-1">
                            Issued {new Date().toUTCString().replace('GMT', 'UTC')}
                          </p>
                        </div>

                        <p className="text-sm font-semibold text-[#111827]">Dear Valued Trader,</p>

                        <p className="text-sm leading-relaxed text-[#333333] whitespace-pre-line">
                          {annMsg.trim() ||
                            'Your announcement message will appear here with crisp Deriv formatting for every registered client email.'}
                        </p>

                        {annAttachments.length > 0 && (
                          <div className="rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] overflow-hidden">
                            <div className="px-4 py-2.5 border-b border-[#E2E8F0] text-[11px] font-bold uppercase tracking-wider text-[#475569]">
                              Included Attachments ({annAttachments.length})
                            </div>
                            <div className="divide-y divide-[#F1F5F9]">
                              {annAttachments.map((att) => (
                                <div key={att.id} className="px-4 py-2.5 flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-2 min-w-0">
                                    <span className="px-1.5 py-0.5 rounded bg-[#0E0E0E] text-white text-[10px] font-bold">
                                      {att.ext}
                                    </span>
                                    <span className="text-xs font-semibold text-[#0F172A] truncate">
                                      {att.name}
                                    </span>
                                  </div>
                                  <span className="text-[11px] text-[#64748B] shrink-0">
                                    {formatSize(att.sizeBytes)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        <div className="pt-2">
                          <span className="inline-block px-6 py-3 rounded-md bg-[#FF444F] text-white text-sm font-bold">
                            Open Deriv Platform
                          </span>
                        </div>

                        <div className="grid grid-cols-3 rounded-lg bg-[#FAFAFA] border border-[#EAECEF] divide-x divide-[#EAECEF] text-center">
                          <div className="p-2.5">
                            <p className="text-xs font-bold text-[#0E0E0E]">Deriv Trader</p>
                            <p className="text-[10px] text-[#64748B]">Options &amp; Multipliers</p>
                          </div>
                          <div className="p-2.5">
                            <p className="text-xs font-bold text-[#0E0E0E]">Deriv Bot</p>
                            <p className="text-[10px] text-[#64748B]">Automated Strategies</p>
                          </div>
                          <div className="p-2.5">
                            <p className="text-xs font-bold text-[#0E0E0E]">Deriv MT5</p>
                            <p className="text-[10px] text-[#64748B]">CFDs &amp; Synthetics</p>
                          </div>
                        </div>
                      </div>

                      <div className="bg-[#F6F7F8] border-t border-[#E5E7EB] px-6 py-4 space-y-2">
                        <p className="text-[10px] leading-relaxed text-[#64748B]">
                          <strong className="text-[#334155]">Risk Warning:</strong> Deriv offers complex derivatives,
                          such as options and contracts for difference (&ldquo;CFDs&rdquo;). These products may not be
                          suitable for all clients, and trading them puts you at risk.
                        </p>
                        <p className="text-[10px] text-[#94A3B8]">
                          &copy; {new Date().getUTCFullYear()} Deriv. All rights reserved.
                        </p>
                      </div>
                    </div>
                  </div>
                )}

                <div className="space-y-2">
                  <BulkDeleteBar
                    selectedCount={selAnnouncements.length}
                    label="announcement"
                    busy={bulkDeleting}
                    onClear={() => setSelAnnouncements([])}
                    onConfirmDelete={() =>
                      execBulkDelete(
                        '/api/admin/announcements/bulk-delete',
                        { ids: selAnnouncements },
                        'announcement',
                        () => setSelAnnouncements([])
                      )
                    }
                  />
                  {(overview?.announcements || []).map((a: any) => (
                    <div
                      key={a.id}
                      className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none flex items-start justify-between gap-3"
                    >
                      <input
                        type="checkbox"
                        className="mt-1 shrink-0"
                        checked={selAnnouncements.includes(String(a.id))}
                        onChange={() => setSelAnnouncements((prev) => toggleSel(prev, String(a.id)))}
                      />
                      <div className="space-y-1.5 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-bold text-slate-900 dark:text-white">{a.title}</p>
                          {a.severity && (
                            <span className="px-2 py-0.5 rounded-full bg-slate-100 border border-slate-200 text-slate-700 dark:bg-[#0F131A] dark:border-[#262C3A] text-[10px] font-semibold uppercase dark:text-slate-300">
                              {a.severity}
                            </span>
                          )}
                          {a.emailDispatch?.enabled && (
                            <span
                              className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold inline-flex items-center gap-1 ${
                                Number(a.emailDispatch.sentCount || 0) > 0
                                  ? 'bg-emerald-50 border-emerald-200 text-emerald-700 dark:bg-emerald-500/15 dark:border-emerald-500/30 dark:text-emerald-300'
                                  : 'bg-amber-50 border-amber-200 text-amber-700 dark:bg-amber-500/15 dark:border-amber-500/30 dark:text-amber-300'
                              }`}
                            >
                              <Mail className="w-3 h-3" />
                              {Number(a.emailDispatch.sentCount || 0) > 0
                                ? `${a.emailDispatch.sentCount}/${a.emailDispatch.totalRecipients} emailed`
                                : `${a.emailDispatch.queuedCount || 0}/${a.emailDispatch.totalRecipients} queued`}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-600 dark:text-slate-400 whitespace-pre-line">{a.message}</p>
                        {Array.isArray(a.attachments) && a.attachments.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {a.attachments.map((att: any, idx: number) => (
                              <span
                                key={`${a.id}-att-${idx}`}
                                className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-slate-700 dark:bg-[#0F131A] dark:border-[#262C3A] text-[10px] dark:text-slate-300"
                              >
                                <Paperclip className="w-3 h-3 text-[#FF444F]" />
                                <span className="font-semibold">{att.name}</span>
                                <span className="text-slate-500">({formatSize(Number(att.sizeBytes || 0))})</span>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          await adminFetch(`/api/admin/announcements/${a.id}`, { method: 'DELETE' });
                          loadAllAdminData();
                        }}
                        className="p-2 text-[#FF444F] hover:bg-rose-50 dark:hover:bg-[#FF444F]/10 rounded-lg cursor-pointer shrink-0"
                        aria-label="Delete announcement"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}

          {/* 10. Audit & Email Logs */}
          {activeTab === 'logs' && hasPerm('audit_logs.view') && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-4 space-y-2">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white">Immutable Admin Audit Trail</h2>
                  {isSuperAdmin && (overview?.auditLogs || []).length > 0 && (
                    <label className="text-[11px] text-slate-500 inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={
                          (overview?.auditLogs || []).slice(0, 50).length > 0 &&
                          selAuditLogs.length === (overview?.auditLogs || []).slice(0, 50).length
                        }
                        onChange={(e) =>
                          setSelAuditLogs(
                            e.target.checked
                              ? (overview?.auditLogs || []).slice(0, 50).map((l: any) => l.id)
                              : []
                          )
                        }
                      />
                      Select all
                    </label>
                  )}
                </div>
                {isSuperAdmin && (
                  <BulkDeleteBar
                    selectedCount={selAuditLogs.length}
                    label="audit log"
                    busy={bulkDeleting}
                    onClear={() => setSelAuditLogs([])}
                    onConfirmDelete={() =>
                      execBulkDelete(
                        '/api/admin/logs/bulk-delete',
                        { type: 'audit', ids: selAuditLogs },
                        'audit log',
                        () => setSelAuditLogs([])
                      )
                    }
                  />
                )}
                <div className="max-h-[480px] overflow-y-auto divide-y divide-slate-200 dark:divide-[#262C3A]">
                  {(overview?.auditLogs || []).slice(0, 50).map((l: any) => (
                    <div key={l.id} className="py-2.5 text-xs flex items-start gap-2.5">
                      {isSuperAdmin && (
                        <input
                          type="checkbox"
                          className="mt-1 shrink-0"
                          checked={selAuditLogs.includes(l.id)}
                          onChange={() => setSelAuditLogs((prev) => toggleSel(prev, l.id))}
                        />
                      )}
                      <div className="flex-1 space-y-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-slate-900 dark:text-white">
                            {l.action} · {l.target_type} #{l.target_id}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                              l.action_result === 'denied'
                                ? 'bg-rose-50 text-[#FF444F] dark:bg-[#FF444F]/20'
                                : 'bg-emerald-50 text-[#00A878] dark:bg-[#00A878]/20'
                            }`}
                          >
                            {l.action_result || 'success'}
                          </span>
                        </div>
                        {(l.previous_value || l.new_value) && (
                          <p className="text-[11px] font-mono-num text-slate-600 dark:text-slate-300">
                            {l.previous_value || '—'} → {l.new_value || '—'}
                          </p>
                        )}
                        <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                          <span>{l.admin_email || `Admin #${l.admin_user_id}`} · IP {l.ip_address || '—'}</span>
                          <span>{new Date(l.created_at).toLocaleString()}</span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-4 space-y-2">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white">Email Dispatch Logs</h2>
                  {isSuperAdmin && (overview?.emailLogs || []).length > 0 && (
                    <label className="text-[11px] text-slate-500 inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={
                          (overview?.emailLogs || []).slice(0, 20).length > 0 &&
                          selEmailLogs.length === (overview?.emailLogs || []).slice(0, 20).length
                        }
                        onChange={(e) =>
                          setSelEmailLogs(
                            e.target.checked
                              ? (overview?.emailLogs || []).slice(0, 20).map((em: any) => em.id)
                              : []
                          )
                        }
                      />
                      Select all
                    </label>
                  )}
                </div>
                {isSuperAdmin && (
                  <BulkDeleteBar
                    selectedCount={selEmailLogs.length}
                    label="email log"
                    busy={bulkDeleting}
                    onClear={() => setSelEmailLogs([])}
                    onConfirmDelete={() =>
                      execBulkDelete(
                        '/api/admin/logs/bulk-delete',
                        { type: 'email', ids: selEmailLogs },
                        'email log',
                        () => setSelEmailLogs([])
                      )
                    }
                  />
                )}
                {(overview?.emailLogs || []).slice(0, 20).map((e: any) => (
                  <div key={e.id} className="py-2 border-b border-slate-200 dark:border-[#262C3A] last:border-0 text-xs flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-200 min-w-0">
                      {isSuperAdmin && (
                        <input
                          type="checkbox"
                          checked={selEmailLogs.includes(e.id)}
                          onChange={() => setSelEmailLogs((prev) => toggleSel(prev, e.id))}
                        />
                      )}
                      <span className="truncate">{e.recipient_email} · {e.template}</span>
                    </span>
                    <span className="text-[#00A878] font-semibold shrink-0">{e.status}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Quantum Analyser Control & Security */}
          {activeTab === 'quantum' && isSuperAdmin && (
            <AdminQuantumTab adminFetch={adminFetch} flash={flash} />
          )}

          {/* MT5 Terminal Full CRUD Console */}
          {activeTab === 'mt5' && (isSuperAdmin || hasPerm('clients.view') || hasPerm('markets.manage')) && (
            <div className="space-y-8">
              <AdminTerminalTab adminFetch={adminFetch} flash={flash} />
              <AdminMt5Tab adminFetch={adminFetch} flash={flash} />
            </div>
          )}

          {/* 11. Security & Diagnostics */}
          {activeTab === 'security' && isSuperAdmin && (
            <div className="space-y-6">
              <div className="flex items-center justify-between">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Real-time server health, Deriv WebSocket relay telemetry, and security audit logs (zero secrets exposed).
                </p>
                <button
                  type="button"
                  onClick={loadDiagnostics}
                  disabled={diagLoading}
                  className="px-3.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 dark:border-white/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${diagLoading ? 'animate-spin' : ''}`} /> Refresh Diagnostics
                </button>
              </div>

              {diagnostics && (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                    <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none">
                      <p className="text-xs text-slate-500 dark:text-slate-400">PostgreSQL Health</p>
                      <p className={`font-mono tabular-nums text-lg font-bold mt-1 ${diagnostics.database?.ok ? 'text-[#00A878]' : 'text-[#FF444F]'}`}>
                        {diagnostics.database?.ok ? 'ONLINE' : 'ERROR'} ({diagnostics.database?.latencyMs ?? 0}ms)
                      </p>
                    </div>
                    <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none">
                      <p className="text-xs text-slate-500 dark:text-slate-400">Deriv WS Relay</p>
                      <p className={`font-mono tabular-nums text-lg font-bold mt-1 ${diagnostics.deriv?.connected ? 'text-[#00A878]' : 'text-amber-600 dark:text-amber-400'}`}>
                        {diagnostics.deriv?.connected ? 'CONNECTED' : 'RECONNECTING'}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 font-mono">
                        Attempts: {diagnostics.deriv?.reconnectAttempts ?? 0} · Symbols:{' '}
                        {diagnostics.deriv?.subscribedSymbolsCount ??
                          (Array.isArray(diagnostics.deriv?.subscribedSymbols)
                            ? diagnostics.deriv.subscribedSymbols.length
                            : diagnostics.deriv?.subscribedSymbols) ??
                          0}
                      </p>
                    </div>
                    <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none">
                      <p className="text-xs text-slate-500 dark:text-slate-400">Server Integrations</p>
                      <p className="text-xs mt-1.5 font-mono text-slate-700 dark:text-slate-200">
                        Gemini AI: <strong className={diagnostics.environment?.geminiConfigured ? 'text-[#00A878]' : 'text-amber-600 dark:text-amber-400'}>{diagnostics.environment?.geminiConfigured ? 'Configured' : 'Missing Key'}</strong>
                      </p>
                      <p className="text-xs font-mono text-slate-700 dark:text-slate-200">
                        Brevo Mail: <strong className={diagnostics.environment?.brevoConfigured ? 'text-[#00A878]' : 'text-slate-500 dark:text-slate-400'}>{diagnostics.environment?.brevoConfigured ? 'Configured' : 'Not Set'}</strong>
                      </p>
                    </div>
                    <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none">
                      <p className="text-xs text-slate-500 dark:text-slate-400">Runtime Environment</p>
                      <p className="font-mono text-sm font-bold text-slate-900 dark:text-white mt-1">{diagnostics.environment?.nodeEnv || 'production'}</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">Deriv App ID: {diagnostics.environment?.derivAppId}</p>
                    </div>
                  </div>

                  {diagnostics.bandwidth && (() => {
                    const bw = diagnostics.bandwidth;
                    const totals = bw.totals || {};
                    const topo = bw.wsTopology || {};
                    const budget = bw.budget || { budgetGb: 5, projectedMonthlyGb: totals.projectedMonthlyGb || 0, budgetUsedPct: 0, warningLevel: 'ok' };
                    const sections = Array.isArray(bw.sectionBreakdown) ? bw.sectionBreakdown : [];
                    const topEndpoints = Array.isArray(bw.topEndpoints) ? bw.topEndpoints : [];
                    const warnColor =
                      budget.warningLevel === '95%'
                        ? 'bg-rose-500 text-rose-700 border-rose-200 dark:text-rose-300 dark:border-rose-500/40'
                        : budget.warningLevel === '85%'
                          ? 'bg-amber-500 text-amber-800 border-amber-200 dark:text-amber-300 dark:border-amber-500/40'
                          : budget.warningLevel === '70%'
                            ? 'bg-yellow-500 text-yellow-800 border-yellow-200 dark:text-yellow-300 dark:border-yellow-500/40'
                            : 'bg-[#00A878] text-[#00A878] border-emerald-200 dark:border-emerald-500/30';
                    return (
                      <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-4 sm:p-5 space-y-4">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                              <Activity className="w-4 h-4 text-[#00A878]" /> Application Outbound Bandwidth &amp; Egress
                            </h2>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                              Uptime {Math.floor((bw.uptimeSec || 0) / 3600)}h {Math.floor(((bw.uptimeSec || 0) % 3600) / 60)}m · Started{' '}
                              {bw.startedAt ? new Date(bw.startedAt).toLocaleString() : 'just now'}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={bwResetting}
                            onClick={async () => {
                              setBwResetting(true);
                              try {
                                const nextBw = await adminFetch('/api/admin/bandwidth/reset', { method: 'POST' });
                                setDiagnostics((prev: any) => (prev ? { ...prev, bandwidth: nextBw } : prev));
                                flash('Bandwidth telemetry counters reset');
                              } catch (err) {
                                flash(err instanceof Error ? err.message : 'Unable to reset bandwidth counters', 'err');
                              } finally {
                                setBwResetting(false);
                              }
                            }}
                            className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 dark:border-white/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:text-slate-200 text-xs font-semibold cursor-pointer disabled:opacity-50"
                          >
                            {bwResetting ? 'Resetting...' : 'Reset Counters'}
                          </button>
                        </div>

                        <div className={`p-3 rounded-xl border bg-slate-50 dark:bg-[#0F131A] space-y-2 ${warnColor.split(' ').slice(2).join(' ')}`}>
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <span className="font-semibold text-slate-800 dark:text-slate-200">
                              Estimated Monthly Run Rate vs {Number(budget.budgetGb || 5)} GB Budget
                            </span>
                            <span className={`font-mono font-bold ${warnColor.split(' ')[1]}`}>
                              {Number(budget.budgetUsedPct || 0).toFixed(1)}%
                              {budget.warningLevel !== 'ok' ? ` · ${budget.warningLevel} Warning` : ' · Healthy'}
                            </span>
                          </div>
                          <div className="h-2 rounded-full bg-slate-200 dark:bg-[#1E2430] overflow-hidden">
                            <div
                              className={`h-full transition-all duration-300 ${warnColor.split(' ')[0]}`}
                              style={{ width: `${Math.min(100, Math.max(2, Number(budget.budgetUsedPct || 0)))}%` }}
                            />
                          </div>
                          <p className="text-[10px] text-slate-500 dark:text-slate-400">
                            {bw.telemetryNote || 'Estimated app-level egress only; actual Render billing includes TLS/TCP overhead and CDN traffic.'}
                          </p>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 dark:bg-[#0F131A] dark:border-[#262C3A]">
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">App Wire Egress</p>
                            <p className="font-mono tabular-nums text-base font-bold text-slate-900 dark:text-white mt-0.5">
                              {formatBytesCompact(totals.totalWireBytes)}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                              Raw: {formatBytesCompact(totals.totalRawBytes)}
                            </p>
                          </div>
                          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 dark:bg-[#0F131A] dark:border-[#262C3A]">
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">Compression &amp; Cache</p>
                            <p className="font-mono tabular-nums text-base font-bold text-[#00A878] mt-0.5">
                              {Number(totals.compressionRatioPct || 0)}% ({formatBytesCompact(totals.bytesSavedByCompression)})
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                              304: {totals.http304Responses ?? 0} · Cache Hit: {Number(totals.cacheHitRatePct || 0)}%
                            </p>
                          </div>
                          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 dark:bg-[#0F131A] dark:border-[#262C3A]">
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">WebSocket Topology</p>
                            <p className="font-mono tabular-nums text-base font-bold text-slate-900 dark:text-white mt-0.5">
                              {formatBytesCompact(totals.wsBytesOut)} out / {formatBytesCompact(totals.wsBytesIn)} in
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                              Clients: {topo.activeWsClients ?? bw.activeWsClients ?? 0} · Users: {topo.uniqueUsers ?? 0} · Subs: {topo.activeSubscriptions ?? 0}
                            </p>
                          </div>
                          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 dark:bg-[#0F131A] dark:border-[#262C3A]">
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">Efficiency &amp; Run Rate</p>
                            <p className="font-mono tabular-nums text-base font-bold text-slate-900 dark:text-white mt-0.5">
                              {Number(totals.projectedMonthlyGb || 0).toFixed(3)} GB / 30d
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                              Suppressed: {topo.wsSuppressedTicks ?? 0} · Reconnects: {topo.wsReconnects ?? 0}
                            </p>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
                          <div className="rounded-xl border border-slate-200 dark:border-[#262C3A] overflow-hidden">
                            <div className="px-3.5 py-2 bg-slate-50 dark:bg-[#0F131A] border-b border-slate-200 dark:border-[#262C3A] font-semibold text-slate-800 dark:text-slate-200">
                              Egress by Subsystem
                            </div>
                            <div className="max-h-60 overflow-y-auto divide-y divide-slate-200 dark:divide-[#262C3A]">
                              {sections.length === 0 ? (
                                <p className="p-3 text-slate-500 dark:text-slate-400 text-center">No traffic recorded yet.</p>
                              ) : (
                                sections.map((s: any) => (
                                  <div key={s.section} className="px-3.5 py-2 flex items-center justify-between gap-2">
                                    <div>
                                      <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">{s.section}</span>
                                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                        {s.requests} reqs/msgs · {s.compressedCount} gzip/br · {s.notModifiedCount} 304
                                      </p>
                                    </div>
                                    <div className="text-right font-mono tabular-nums">
                                      <span className="font-bold text-slate-900 dark:text-white">{formatBytesCompact(s.wireBytes)}</span>
                                      {s.rawBytes > s.wireBytes && (
                                        <p className="text-[10px] text-[#00A878]">from {formatBytesCompact(s.rawBytes)}</p>
                                      )}
                                    </div>
                                  </div>
                                ))
                              )}
                            </div>
                          </div>

                          <div className="rounded-xl border border-slate-200 dark:border-[#262C3A] overflow-hidden">
                            <div className="px-3.5 py-2 bg-slate-50 dark:bg-[#0F131A] border-b border-slate-200 dark:border-[#262C3A] font-semibold text-slate-800 dark:text-slate-200">
                              Top HTTP Endpoints (Wire Egress)
                            </div>
                            <div className="max-h-60 overflow-y-auto divide-y divide-slate-200 dark:divide-[#262C3A]">
                              {topEndpoints.length === 0 ? (
                                <p className="p-3 text-slate-500 dark:text-slate-400 text-center">No HTTP endpoints recorded yet.</p>
                              ) : (
                                topEndpoints.map((ep: any) => (
                                  <div key={ep.path} className="px-3.5 py-2 flex items-center justify-between gap-2">
                                    <div className="min-w-0">
                                      <p className="font-mono font-semibold text-slate-800 dark:text-slate-200 truncate">{ep.path}</p>
                                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                        {ep.requests} hits · avg {formatBytesCompact(ep.avgWireBytes)}
                                      </p>
                                    </div>
                                    <span className="font-mono tabular-nums font-bold text-slate-900 dark:text-white shrink-0">
                                      {formatBytesCompact(ep.wireBytes)}
                                    </span>
                                  </div>
                                ))
                              )}
                            </div>
                          </div>
                        </div>

                        {bw.telemetryNote && (
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-[#0F131A] border border-slate-200/80 dark:border-[#262C3A] rounded-xl px-3 py-2">
                            Note: {bw.telemetryNote}
                          </p>
                        )}
                      </div>
                    );
                  })()}

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-4 space-y-2">
                      <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white mb-2">Admin Login Attempts & Rate-Limit Log</h2>
                      <div className="max-h-72 overflow-y-auto divide-y divide-slate-200 dark:divide-[#262C3A] text-xs">
                        {(diagnostics.loginAttempts || []).map((a: any) => (
                          <div key={a.id} className="py-2 flex items-center justify-between gap-2">
                            <div>
                              <span className={a.success ? 'text-[#00A878] font-bold' : 'text-[#FF444F] font-bold'}>
                                {a.success ? 'SUCCESS' : 'BLOCKED/FAIL'}
                              </span>{' '}
                              <span className="text-slate-800 dark:text-slate-200">· {a.email}</span>
                              <p className="text-[11px] text-slate-500 dark:text-slate-400">{a.reason} · IP {a.ip_address}</p>
                            </div>
                            <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                              {new Date(a.created_at).toLocaleString()}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] dark:shadow-none rounded-2xl p-4 space-y-2">
                      <h2 className="font-display text-sm font-bold text-slate-900 dark:text-white mb-2">System Error & Upstream Logs</h2>
                      <div className="max-h-72 overflow-y-auto divide-y divide-slate-200 dark:divide-[#262C3A] text-xs">
                        {(diagnostics.errorLogs || []).length === 0 ? (
                          <p className="text-slate-500 dark:text-slate-400 py-4 text-center">No system errors recorded.</p>
                        ) : (
                          (diagnostics.errorLogs || []).map((e: any) => (
                            <div key={e.id} className="py-2 flex items-center justify-between gap-2">
                              <div className="text-slate-700 dark:text-slate-200">
                                <span className="font-bold text-[#FF444F]">[{e.source}]</span> {e.message}
                              </div>
                              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
                                {new Date(e.created_at).toLocaleTimeString()}
                              </span>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  </div>
                </>
              )}

              {/* Super Admin Fresh-Start Database Reset */}
              <div className="bg-white border border-rose-200 shadow-xs dark:bg-[#161A23] dark:border-[#FF444F]/30 dark:shadow-none rounded-2xl p-5 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display text-sm font-bold text-[#FF444F] flex items-center gap-2">
                      <Trash2 className="w-4 h-4" /> Fresh Start Database Reset (Owner Only)
                    </h2>
                    <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                      Clears all users, admins, trades, bots, wallets, notifications, and logs while keeping your signed-in Owner account, instruments, and bridge config intact. Automatic deploy wipe only executes once.
                    </p>
                  </div>
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (wipeConfirmPhrase.trim() !== 'WIPE ALL DATA') {
                      flash('Type WIPE ALL DATA exactly to proceed.', 'err');
                      return;
                    }
                    runWithReauth(async () => {
                      setWipeBusy(true);
                      try {
                        await adminFetch('/api/admin/system/fresh-wipe', {
                          method: 'POST',
                          body: JSON.stringify({ confirm: wipeConfirmPhrase.trim() }),
                        });
                        setWipeConfirmPhrase('');
                        await loadAllAdminData();
                        flash('Database wiped for a clean fresh start (your Owner session preserved)');
                      } finally {
                        setWipeBusy(false);
                      }
                    });
                  }}
                  className="flex flex-wrap items-center gap-2.5"
                >
                  <input
                    type="text"
                    placeholder='Type "WIPE ALL DATA" to confirm'
                    value={wipeConfirmPhrase}
                    onChange={(e) => setWipeConfirmPhrase(e.target.value)}
                    className="flex-1 min-w-[220px] px-3.5 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num"
                  />
                  <button
                    type="submit"
                    disabled={wipeBusy || wipeConfirmPhrase.trim() !== 'WIPE ALL DATA'}
                    className="px-4 py-2 rounded-xl bg-[#FF444F] hover:bg-[#E63946] disabled:opacity-50 text-white font-bold cursor-pointer whitespace-nowrap"
                  >
                    {wipeBusy ? 'Resetting Database...' : 'Execute Fresh Start Wipe'}
                  </button>
                </form>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Full User Profile, Verifications & All-Wallets CRUD Modal */}
      {editingUser && (() => {
        const isCreatorAdmin = Boolean(
          adminUser?.id && Number(editingUser.created_by_admin_id) === Number(adminUser.id)
        );
        const canManageThisUser = isSuperAdmin || isCreatorAdmin || hasPerm('users.edit');
        const canDeleteThisUser = (isSuperAdmin || isCreatorAdmin || hasPerm('users.delete')) && editingUser.id !== adminUser?.id;

        const parseModalWallet = (raw: any, defMain = 0) => {
          const def = { main_usd: defMain, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0, db_locked: false };
          try {
            const p = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw || {};
            return { ...def, ...p, db_locked: Boolean(p.db_locked) };
          } catch {
            return def;
          }
        };

        const userAccounts = (overview?.connectedAccounts || []).filter((a: any) => a.user_id === editingUser.id);
        const realMatched = userAccounts.filter((a: any) => !a.is_virtual);
        const demoMatched = userAccounts.filter((a: any) => Boolean(a.is_virtual));

        const rwFlags = parseModalWallet(editingUser.real_wallets_json, 0);
        const dwFlags = parseModalWallet(editingUser.demo_wallets_json, Number(editingUser.virtual_workspace_balance ?? 0));
        const realIsLocked =
          Boolean(rwFlags.db_locked) ||
          (realMatched.length === 0 ? true : realMatched.every((a: any) => Boolean(a.balance_locked_by_admin)));
        const demoIsLocked =
          Boolean(dwFlags.db_locked) ||
          (demoMatched.length === 0 ? true : demoMatched.every((a: any) => Boolean(a.balance_locked_by_admin)));

        const walletBuckets = ['main_usd', 'options', 'mt5_standard', 'mt5_gold', 'exchange_usdt'] as const;
        const demoChanged = walletBuckets.some(
          (k) => Math.abs(Number(editingUser.demo_wallets?.[k] ?? 0) - Number(editingUser.origDemoWallets?.[k] ?? 0)) > 1e-6
        );
        const realChanged = walletBuckets.some(
          (k) => Math.abs(Number(editingUser.real_wallets?.[k] ?? 0) - Number(editingUser.origRealWallets?.[k] ?? 0)) > 1e-6
        );
        const walletEdited = demoChanged || realChanged;

        const reloadEditingUserActivity = async (userId: number) => {
          setEditingUserActivityLoading(true);
          try {
            const act = await adminFetch(`/api/admin/users/${userId}/activity`);
            setEditingUserActivity(act);
          } catch {
            // ignore
          } finally {
            setEditingUserActivityLoading(false);
          }
        };

        const runAccountQuickSync = async (mode: 'all' | 'real' | 'demo') => {
          setBusyAction(`modal-sync-${mode}-${editingUser.id}`);
          try {
            await adminFetch(`/api/admin/users/${editingUser.id}/sync-deriv`, {
              method: 'POST',
              body: JSON.stringify({ mode }),
            });
            await Promise.all([loadAllAdminData(), reloadEditingUserActivity(editingUser.id)]);
            const refreshed = await adminFetch(`/api/admin/users/${editingUser.id}/activity`);
            if (refreshed?.user) {
              const u = refreshed.user;
              const parseJ = (raw: any, d: any) => {
                try {
                  return { ...d, ...(typeof raw === 'string' ? JSON.parse(raw || '{}') : raw || {}) };
                } catch {
                  return d;
                }
              };
              const dw = parseJ(u.demo_wallets_json, { main_usd: Number(u.virtual_workspace_balance ?? 0), options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 });
              const rw = parseJ(u.real_wallets_json, { main_usd: 0, options: 0, mt5_standard: 0, mt5_gold: 0, exchange_usdt: 0 });
              const dex = parseJ(u.exchange_balances_json, { USDT: 0 });
              const rex = parseJ(u.real_exchange_balances_json, { USDT: 0 });
              const dNorm = { ...dw, main_usd: Number(u.virtual_workspace_balance ?? dw.main_usd ?? 0), exchange_usdt: Number(dex.USDT ?? dw.exchange_usdt ?? 0) };
              const rNorm = { ...rw, exchange_usdt: Number(rex.USDT ?? rw.exchange_usdt ?? 0) };
              setEditingUser((prev: any) =>
                prev
                  ? {
                      ...prev,
                      ...u,
                      demo_wallets: dNorm,
                      real_wallets: rNorm,
                      origDemoWallets: { ...dNorm },
                      origRealWallets: { ...rNorm },
                    }
                  : prev
              );
            }
            flash(`Synced ${mode.toUpperCase()} accounts from live Deriv for ${editingUser.email}`);
          } catch (err) {
            flash(err instanceof Error ? err.message : 'Sync failed', 'err');
          } finally {
            setBusyAction(null);
          }
        };

        return (
          <div className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="w-full max-w-4xl max-h-[92vh] overflow-y-auto bg-white border border-slate-200 shadow-xl dark:bg-[#161A23] dark:border-[#262C3A] rounded-2xl p-6 space-y-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                    {editingUser.full_name || 'Trader Account'}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    #{editingUser.id} · {editingUser.email} · Last login: {formatLoginTime(editingUser.last_login_at || editingUser.updated_at || editingUser.created_at)}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5 mt-1.5 text-[10px]">
                    {['owner', 'admin'].includes(String(editingUser.role || '').toLowerCase()) && (
                      <span
                        className={`px-2 py-0.5 rounded font-bold uppercase ${
                          String(editingUser.role || '').toLowerCase() === 'owner'
                            ? 'bg-purple-500/15 text-purple-600 dark:text-purple-300'
                            : 'bg-sky-500/15 text-sky-600 dark:text-sky-300'
                        }`}
                      >
                        {String(editingUser.role || '').toLowerCase() === 'owner' ? 'Owner' : 'Admin'}
                      </span>
                    )}
                    <span
                      className={`px-2 py-0.5 rounded font-bold uppercase ${
                        editingUser.status === 'active'
                          ? 'bg-[#00A878]/15 text-[#00A878]'
                          : 'bg-[#FF444F]/15 text-[#FF444F]'
                      }`}
                    >
                      {editingUser.status || 'active'}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded font-bold ${
                        (editingUser.profile_verification_status || 'verified') === 'verified'
                          ? 'bg-[#00A878]/15 text-[#00A878]'
                          : (editingUser.profile_verification_status === 'pending' || editingUser.profile_verification_status === 'pending_verification')
                            ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300'
                            : 'bg-[#FF444F]/15 text-[#FF444F]'
                      }`}
                    >
                      {(editingUser.profile_verification_status || 'verified') === 'verified'
                        ? 'Verified Profile'
                        : editingUser.profile_verification_status === 'pending_verification'
                          ? 'Pending Verification'
                          : String(editingUser.profile_verification_status || 'verified').replace(/^\w/, (c) => c.toUpperCase())}
                    </span>
                    {editingUser.trading_suspended && (
                      <span className="px-2 py-0.5 rounded font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300">
                        TRADING FROZEN
                      </span>
                    )}
                    {editingUser.originating_device_uid && (
                      <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 dark:bg-white/[0.06] dark:text-slate-300 font-mono-num">
                        Device: {editingUser.originating_device_uid}
                      </span>
                    )}
                    {editingUser.assigned_admin_email && (
                      <span className="text-slate-500 dark:text-slate-400">Admin: {editingUser.assigned_admin_email}</span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setEditingUser(null);
                    setEditingUserActivity(null);
                  }}
                  className="text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Quick CRUD Operations Bar */}
              {(canManageThisUser || canDeleteThisUser) && (
                <div className="flex flex-wrap items-center gap-2 p-3 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] text-xs">
                  {canManageThisUser && (
                    <>
                      <button
                        type="button"
                        disabled={busyAction === `modal-sync-all-${editingUser.id}`}
                        onClick={() => runAccountQuickSync('all')}
                        className="px-3 py-1.5 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:hover:bg-sky-500/25 dark:text-sky-300 font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${busyAction === `modal-sync-all-${editingUser.id}` ? 'animate-spin' : ''}`} />
                        Sync Live Deriv
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setAdjustTarget({
                            user: editingUser,
                            accountMode: 'real',
                            walletBucket: 'main_usd',
                            operation: 'credit',
                            amount: '100',
                            reason: 'Administrative balance adjustment',
                          })
                        }
                        className="px-3 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-[#00A878] dark:bg-[#00A878]/15 dark:hover:bg-[#00A878]/25 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Sliders className="w-3.5 h-3.5" /> Adjust Wallet +/-
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          runWithReauth(async () => {
                            const nextFrozen = !editingUser.trading_suspended;
                            await adminFetch(`/api/admin/users/${editingUser.id}/trading-access`, {
                              method: 'PATCH',
                              body: JSON.stringify({ trading_suspended: nextFrozen }),
                            });
                            setEditingUser((p: any) => (p ? { ...p, trading_suspended: nextFrozen } : p));
                            await loadAllAdminData();
                            flash(nextFrozen ? `Trading frozen for ${editingUser.email}` : `Trading restored for ${editingUser.email}`);
                          })
                        }
                        className="px-3 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:hover:bg-amber-500/25 dark:text-amber-300 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        {editingUser.trading_suspended ? <PlayCircle className="w-3.5 h-3.5" /> : <PauseCircle className="w-3.5 h-3.5" />}
                        {editingUser.trading_suspended ? 'Unfreeze Trading' : 'Freeze Trading'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          runWithReauth(async () => {
                            const nextStatus = editingUser.status === 'active' ? 'suspended' : 'active';
                            await adminFetch(`/api/admin/users/${editingUser.id}/status`, {
                              method: 'PATCH',
                              body: JSON.stringify({ status: nextStatus }),
                            });
                            setEditingUser((p: any) => (p ? { ...p, status: nextStatus, origStatus: nextStatus } : p));
                            await loadAllAdminData();
                            flash(`Account ${editingUser.email} set to ${nextStatus}`);
                          })
                        }
                        className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 dark:border-white/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:text-slate-200 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        {editingUser.status === 'active' ? <Ban className="w-3.5 h-3.5" /> : <UserCheck className="w-3.5 h-3.5" />}
                        {editingUser.status === 'active' ? 'Suspend Account' : 'Activate Account'}
                      </button>
                    </>
                  )}
                  {canDeleteThisUser && (
                    <button
                      type="button"
                      onClick={() =>
                        runWithReauth(async () => {
                          await adminFetch(`/api/admin/users/${editingUser.id}`, { method: 'DELETE' });
                          const removedEmail = editingUser.email;
                          setEditingUser(null);
                          setEditingUserActivity(null);
                          await loadAllAdminData();
                          flash(`Deleted account ${removedEmail}`);
                        })
                      }
                      className="ml-auto px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-[#FF444F] dark:bg-[#FF444F]/15 dark:hover:bg-[#FF444F]/25 font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Delete Account
                    </button>
                  )}
                </div>
              )}

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const allWalletVals = [
                    ...walletBuckets.map((k) => Number(editingUser.demo_wallets?.[k] ?? 0)),
                    ...walletBuckets.map((k) => Number(editingUser.real_wallets?.[k] ?? 0)),
                  ];
                  if (allWalletVals.some((v) => !Number.isFinite(v) || v < 0)) {
                    flash('Enter valid non-negative balances across all wallets', 'err');
                    return;
                  }
                  const hasPwReset = Boolean(editingUser.password && editingUser.password.trim().length >= 6);
                  const statusSensitive =
                    editingUser.status !== editingUser.origStatus &&
                    (editingUser.status === 'suspended' || editingUser.status === 'closed');
                  const needsReauth = walletEdited || hasPwReset || statusSensitive;

                  const performUpdate = async () => {
                    const nextDemoWalletsPayload = {
                      main_usd: Number(editingUser.demo_wallets?.main_usd ?? 0),
                      options: Number(editingUser.demo_wallets?.options ?? 0),
                      mt5_standard: Number(editingUser.demo_wallets?.mt5_standard ?? 0),
                      mt5_gold: Number(editingUser.demo_wallets?.mt5_gold ?? 0),
                      exchange_usdt: Number(editingUser.demo_wallets?.exchange_usdt ?? 0),
                    };
                    const nextRealWalletsPayload = {
                      main_usd: Number(editingUser.real_wallets?.main_usd ?? 0),
                      options: Number(editingUser.real_wallets?.options ?? 0),
                      mt5_standard: Number(editingUser.real_wallets?.mt5_standard ?? 0),
                      mt5_gold: Number(editingUser.real_wallets?.mt5_gold ?? 0),
                      exchange_usdt: Number(editingUser.real_wallets?.exchange_usdt ?? 0),
                    };
                    const payload: Record<string, any> = {
                      full_name: editingUser.full_name,
                      deriv_nickname: editingUser.deriv_nickname || '',
                      deriv_client_id: editingUser.deriv_client_id || '',
                      demo_client_id: editingUser.demo_client_id || '',
                      preferred_currency: editingUser.preferred_currency || 'USD',
                      email: editingUser.email,
                      phone: editingUser.phone ?? '',
                      country: editingUser.country || '',
                      role: editingUser.role || 'user',
                      status: editingUser.status || 'active',
                      poi_status: editingUser.poi_status || 'verified',
                      poa_status: editingUser.poa_status || 'verified',
                      profile_verification_status: editingUser.profile_verification_status || 'verified',
                      ...(isSuperAdmin
                        ? {
                            ownership_verification_status: editingUser.ownership_verification_status || 'verified',
                            subscription_fee_paid: Math.max(0, Number(editingUser.subscription_fee_paid ?? 0) || 0),
                          }
                        : {}),
                    };
                    if (hasPwReset) {
                      payload.password = editingUser.password.trim();
                    }
                    if (demoChanged) {
                      payload.virtual_workspace_balance = nextDemoWalletsPayload.main_usd;
                      payload.demo_wallets = nextDemoWalletsPayload;
                    }
                    if (realChanged) {
                      payload.real_wallets = nextRealWalletsPayload;
                    }

                    await adminFetch(`/api/admin/users/${editingUser.id}`, {
                      method: 'PATCH',
                      body: JSON.stringify(payload),
                    });
                    const updatedId = editingUser.id;
                    setEditingUser(null);
                    setEditingUserActivity(null);
                    if (realChanged) {
                      setRealBalances((prev) => {
                        const next = { ...prev };
                        delete next[updatedId];
                        return next;
                      });
                    }
                    if (demoChanged) {
                      setUserBalances((prev) => {
                        const next = { ...prev };
                        delete next[updatedId];
                        return next;
                      });
                    }
                    await loadAllAdminData();
                    flash(
                      walletEdited
                        ? 'Account details, verifications & all edited wallets updated'
                        : 'Account details & verifications updated successfully'
                    );
                  };

                  setBusyAction('edit-user-modal');
                  try {
                    if (needsReauth) {
                      await runWithReauth(performUpdate);
                    } else {
                      await performUpdate();
                    }
                  } catch (err) {
                    flash(err instanceof Error ? err.message : 'Failed to update trader account', 'err');
                  } finally {
                    setBusyAction(null);
                  }
                }}
                className="space-y-4 text-xs"
              >
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-slate-500 dark:text-slate-400 mb-1">Display Profile Name (Full Name)</label>
                    <input
                      type="text"
                      required
                      disabled={!canManageThisUser}
                      value={editingUser.full_name || ''}
                      onChange={(e) => setEditingUser((p: any) => ({ ...p, full_name: e.target.value }))}
                      className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white disabled:opacity-70"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-500 dark:text-slate-400 mb-1">Deriv Nickname / Handle</label>
                    <input
                      type="text"
                      disabled={!canManageThisUser}
                      value={editingUser.deriv_nickname || ''}
                      onChange={(e) => setEditingUser((p: any) => ({ ...p, deriv_nickname: e.target.value }))}
                      placeholder="e.g. TraderPro"
                      className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white disabled:opacity-70"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-500 dark:text-slate-400 mb-1">Email</label>
                    <input
                      type="email"
                      required
                      disabled={!canManageThisUser}
                      value={editingUser.email || ''}
                      onChange={(e) => setEditingUser((p: any) => ({ ...p, email: e.target.value }))}
                      className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white disabled:opacity-70"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-500 dark:text-slate-400 mb-1">Registered M-Pesa Phone Number</label>
                    <input
                      type="tel"
                      disabled={!canManageThisUser}
                      placeholder="07XXXXXXXX or +2547XXXXXXXX"
                      value={editingUser.phone || ''}
                      onChange={(e) => setEditingUser((p: any) => ({ ...p, phone: e.target.value }))}
                      className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num disabled:opacity-70"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-500 dark:text-slate-400 mb-1">Country</label>
                    <input
                      type="text"
                      disabled={!canManageThisUser}
                      value={editingUser.country || ''}
                      onChange={(e) => setEditingUser((p: any) => ({ ...p, country: e.target.value }))}
                      className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white disabled:opacity-70"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-500 dark:text-slate-400 mb-1">Preferred Currency</label>
                    <select
                      disabled={!canManageThisUser}
                      value={editingUser.preferred_currency || 'USD'}
                      onChange={(e) => setEditingUser((p: any) => ({ ...p, preferred_currency: e.target.value }))}
                      className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white disabled:opacity-70"
                    >
                      <option value="USD">USD (US Dollar)</option>
                      <option value="KSH">KSH (Kenyan Shilling)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-500 dark:text-slate-400 mb-1">Real Client ID (ROT...)</label>
                    <input
                      type="text"
                      disabled={!canManageThisUser}
                      value={editingUser.deriv_client_id || ''}
                      onChange={(e) =>
                        setEditingUser((p: any) => ({ ...p, deriv_client_id: e.target.value.toUpperCase() }))
                      }
                      placeholder="e.g. ROT1234567"
                      className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num disabled:opacity-70"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-500 dark:text-slate-400 mb-1">Demo Client ID (DOT...)</label>
                    <input
                      type="text"
                      disabled={!canManageThisUser}
                      value={editingUser.demo_client_id || ''}
                      onChange={(e) =>
                        setEditingUser((p: any) => ({ ...p, demo_client_id: e.target.value.toUpperCase() }))
                      }
                      placeholder="e.g. DOT1234567"
                      className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num disabled:opacity-70"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-500 dark:text-slate-400 mb-1">Account Status</label>
                    <select
                      disabled={!canManageThisUser}
                      value={editingUser.status || 'active'}
                      onChange={(e) => setEditingUser((p: any) => ({ ...p, status: e.target.value }))}
                      className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white disabled:opacity-70"
                    >
                      <option value="active">Active</option>
                      <option value="suspended">Suspended</option>
                      <option value="closed">Closed</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-500 dark:text-slate-400 mb-1">Reset Password (optional, min 6 chars)</label>
                    <input
                      type="password"
                      disabled={!canManageThisUser}
                      placeholder="Leave blank to keep unchanged"
                      value={editingUser.password || ''}
                      onChange={(e) => setEditingUser((p: any) => ({ ...p, password: e.target.value }))}
                      className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white disabled:opacity-70"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-500 dark:text-slate-400 mb-1">Profile Verification</label>
                    <select
                      disabled={!canManageThisUser}
                      value={editingUser.profile_verification_status || 'verified'}
                      onChange={(e) =>
                        setEditingUser((p: any) => ({ ...p, profile_verification_status: e.target.value }))
                      }
                      className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white disabled:opacity-70"
                    >
                      <option value="verified">Verified</option>
                      <option value="pending">Pending</option>
                      <option value="unverified">Unverified</option>
                      <option value="rejected">Rejected</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-500 dark:text-slate-400 mb-1">Proof of Identity (POI)</label>
                    <select
                      disabled={!canManageThisUser}
                      value={editingUser.poi_status || 'verified'}
                      onChange={(e) => setEditingUser((p: any) => ({ ...p, poi_status: e.target.value }))}
                      className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white disabled:opacity-70"
                    >
                      <option value="verified">Verified</option>
                      <option value="pending">Pending</option>
                      <option value="unverified">Unverified</option>
                      <option value="rejected">Rejected</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-500 dark:text-slate-400 mb-1">Proof of Address (POA)</label>
                    <select
                      disabled={!canManageThisUser}
                      value={editingUser.poa_status || 'verified'}
                      onChange={(e) => setEditingUser((p: any) => ({ ...p, poa_status: e.target.value }))}
                      className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white disabled:opacity-70"
                    >
                      <option value="verified">Verified</option>
                      <option value="pending">Pending</option>
                      <option value="unverified">Unverified</option>
                      <option value="rejected">Rejected</option>
                    </select>
                  </div>
                  {isSuperAdmin && (
                    <div>
                      <label className="block text-slate-500 dark:text-slate-400 mb-1">Ownership Scope Status</label>
                      <select
                        value={editingUser.ownership_verification_status || 'verified'}
                        onChange={(e) =>
                          setEditingUser((p: any) => ({ ...p, ownership_verification_status: e.target.value }))
                        }
                        className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                      >
                        <option value="verified">Verified</option>
                        <option value="pending_verification">Pending Verification</option>
                      </select>
                    </div>
                  )}
                </div>

                {/* Super Admin Only: Subscription Fee Payment Input & Balance Calculation */}
                {isSuperAdmin && !['owner', 'admin'].includes(String(editingUser.role || '').toLowerCase()) && (() => {
                  const monthlyUsd = 50;
                  const paidUsd = Math.max(0, Number(editingUser.subscription_fee_paid ?? 0) || 0);
                  const balanceDueUsd = Math.max(0, monthlyUsd - paidUsd);
                  const creditUsd = Math.max(0, paidUsd - monthlyUsd);
                  const rateNum = Number(kesRate) > 10 ? Number(kesRate) : 130;
                  const dueKsh = balanceDueUsd * rateNum;
                  return (
                    <div className="p-4 rounded-xl bg-[#F8FAFC] dark:bg-[#0F131A] border border-emerald-200 dark:border-[#00A878]/35 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="font-bold text-slate-900 dark:text-white">
                            Subscription Fee &amp; Balance Calculation (Super Admin Only)
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            Monthly plan: $50.00 USD (KSH {(monthlyUsd * rateNum).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}) · Payable to DAN74TECH
                          </p>
                        </div>
                        <span
                          className={`px-2.5 py-1 rounded-full text-[11px] font-mono-num font-bold ${
                            balanceDueUsd > 0
                              ? 'bg-rose-50 text-[#FF444F] dark:bg-[#FF444F]/15'
                              : 'bg-emerald-50 text-[#00A878] dark:bg-[#00A878]/15'
                          }`}
                        >
                          {balanceDueUsd > 0
                            ? `Balance Due: $${balanceDueUsd.toFixed(2)} (KSH ${dueKsh.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })})`
                            : creditUsd > 0
                              ? `Settled (+$${creditUsd.toFixed(2)} Credit)`
                              : 'Settled ($0.00 Due)'}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                        <div>
                          <label className="block text-slate-500 dark:text-slate-400 mb-1">
                            Already Paid Subscription Fees ($ USD)
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={editingUser.subscription_fee_paid ?? 0}
                            onChange={(e) =>
                              setEditingUser((p: any) => ({ ...p, subscription_fee_paid: e.target.value }))
                            }
                            className="w-full px-3 py-2 rounded-xl bg-white border border-slate-200 text-slate-900 dark:bg-[#161A23] dark:border-[#262C3A] dark:text-white font-mono-num font-bold"
                          />
                        </div>
                        <div className="p-2.5 rounded-xl bg-white dark:bg-[#161A23] border border-slate-200 dark:border-[#262C3A]">
                          <span className="block text-[10px] text-slate-500 dark:text-slate-400">Monthly Fee / Paid</span>
                          <span className="font-mono-num font-bold text-slate-900 dark:text-white">
                            ${monthlyUsd.toFixed(2)} / <span className="text-[#00A878]">${paidUsd.toFixed(2)}</span>
                          </span>
                        </div>
                        <div className="p-2.5 rounded-xl bg-white dark:bg-[#161A23] border border-slate-200 dark:border-[#262C3A]">
                          <span className="block text-[10px] text-slate-500 dark:text-slate-400">Net Outstanding Balance</span>
                          <span className={`font-mono-num font-bold ${balanceDueUsd > 0 ? 'text-[#FF444F]' : 'text-[#00A878]'}`}>
                            ${balanceDueUsd.toFixed(2)} (KSH {dueKsh.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })})
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {/* All Real Wallets One-by-One + Connected Real Accounts */}
                <div className="p-4 rounded-xl bg-[#F8FAFC] dark:bg-[#0F131A] border border-[#FF444F]/30 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <p className="font-bold text-[#FF444F]">Real Wallets (All Buckets Editable)</p>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                          !realIsLocked && realMatched.length > 0
                            ? 'bg-sky-50 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300'
                            : 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                        }`}
                      >
                        {!realIsLocked && realMatched.length > 0 ? 'Live Deriv' : 'DB Locked · Mock'}
                      </span>
                    </div>
                    {canManageThisUser && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={async () => {
                            await adminFetch(`/api/admin/users/${editingUser.id}/trading-mode-lock`, {
                              method: 'PATCH',
                              body: JSON.stringify({ mode: 'real', locked: !realIsLocked }),
                            });
                            await runAccountQuickSync('real');
                          }}
                          className="px-2 py-1 rounded-lg bg-slate-200/80 hover:bg-slate-300/80 text-slate-800 dark:bg-white/[0.08] dark:hover:bg-white/[0.14] dark:text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          {realIsLocked ? <Unlock className="w-3 h-3" /> : <Lock className="w-3 h-3" />}
                          {realIsLocked ? 'Unlock Live' : 'Lock Mock'}
                        </button>
                        <button
                          type="button"
                          disabled={busyAction === `modal-sync-real-${editingUser.id}`}
                          onClick={() => runAccountQuickSync('real')}
                          className="px-2 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:hover:bg-sky-500/25 dark:text-sky-300 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <RefreshCw className={`w-3 h-3 ${busyAction === `modal-sync-real-${editingUser.id}` ? 'animate-spin' : ''}`} />
                          Sync Real
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                    <div>
                      <label className="block text-[11px] text-[#FF444F] font-semibold mb-1">USD Wallet</label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        disabled={!canManageThisUser}
                        value={editingUser.real_wallets?.main_usd ?? 0}
                        onChange={(e) =>
                          setEditingUser((p: any) => ({
                            ...p,
                            real_wallets: { ...p.real_wallets, main_usd: e.target.value },
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#FF444F]/40 text-slate-900 dark:bg-[#161A23] dark:text-white font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-600 dark:text-slate-300 font-semibold mb-1">Options Real</label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        disabled={!canManageThisUser}
                        value={editingUser.real_wallets?.options ?? 0}
                        onChange={(e) =>
                          setEditingUser((p: any) => ({
                            ...p,
                            real_wallets: { ...p.real_wallets, options: e.target.value },
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-900 dark:bg-[#161A23] dark:border-[#262C3A] dark:text-white font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-600 dark:text-slate-300 font-semibold mb-1">CFDs Standard</label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        disabled={!canManageThisUser}
                        value={editingUser.real_wallets?.mt5_standard ?? 0}
                        onChange={(e) =>
                          setEditingUser((p: any) => ({
                            ...p,
                            real_wallets: { ...p.real_wallets, mt5_standard: e.target.value },
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-900 dark:bg-[#161A23] dark:border-[#262C3A] dark:text-white font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-600 dark:text-slate-300 font-semibold mb-1">CFDs Gold</label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        disabled={!canManageThisUser}
                        value={editingUser.real_wallets?.mt5_gold ?? 0}
                        onChange={(e) =>
                          setEditingUser((p: any) => ({
                            ...p,
                            real_wallets: { ...p.real_wallets, mt5_gold: e.target.value },
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-900 dark:bg-[#161A23] dark:border-[#262C3A] dark:text-white font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-600 dark:text-slate-300 font-semibold mb-1">Exchange USDT</label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        disabled={!canManageThisUser}
                        value={editingUser.real_wallets?.exchange_usdt ?? 0}
                        onChange={(e) =>
                          setEditingUser((p: any) => ({
                            ...p,
                            real_wallets: { ...p.real_wallets, exchange_usdt: e.target.value },
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-900 dark:bg-[#161A23] dark:border-[#262C3A] dark:text-white font-mono-num"
                      />
                    </div>
                  </div>

                  {realMatched.length > 0 && (
                    <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-white/[0.06]">
                      <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                        Connected Real Deriv / CFD Accounts ({realMatched.length})
                      </p>
                      {realMatched.map((a: any) => (
                        <div key={a.id} className="flex flex-wrap items-center gap-2">
                          <span className="px-2 py-1 rounded bg-[#FF444F]/15 text-[#FF444F] font-mono-num text-[10px] font-bold shrink-0">
                            {a.deriv_login_id || a.deriv_account_id}
                          </span>
                          <input
                            type="text"
                            disabled={!canManageThisUser}
                            value={accountNames[a.id] ?? a.account_type ?? ''}
                            onChange={(e) => setAccountNames((prev) => ({ ...prev, [a.id]: e.target.value }))}
                            className="flex-1 min-w-[120px] px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-slate-900 dark:bg-[#161A23] dark:border-[#262C3A] dark:text-white text-xs"
                          />
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            disabled={!canManageThisUser}
                            value={accountBalances[a.id] ?? String(Number(a.last_known_balance ?? a.balance ?? 0).toFixed(2))}
                            onChange={(e) => setAccountBalances((prev) => ({ ...prev, [a.id]: e.target.value }))}
                            className="w-24 px-2 py-1 rounded-lg bg-white border border-slate-200 text-slate-900 dark:bg-[#161A23] dark:border-[#262C3A] dark:text-white font-mono-num text-right text-xs"
                          />
                          {canManageThisUser && (
                            <>
                              <button
                                type="button"
                                onClick={async () => {
                                  const nextType = String(accountNames[a.id] ?? a.account_type ?? '').trim();
                                  if (!nextType) return;
                                  await adminFetch(`/api/admin/connected-accounts/${a.id}`, {
                                    method: 'PATCH',
                                    body: JSON.stringify({ account_type: nextType }),
                                  });
                                  await loadAllAdminData();
                                  flash(`Renamed ${a.deriv_login_id || a.deriv_account_id}`);
                                }}
                                className="px-2 py-1 rounded-lg bg-slate-200 hover:bg-slate-300 text-slate-800 dark:bg-white/10 dark:hover:bg-white/15 dark:text-white font-semibold cursor-pointer shrink-0"
                              >
                                Save Name
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  const val = Number(accountBalances[a.id] ?? a.last_known_balance ?? a.balance ?? 0);
                                  if (!Number.isFinite(val) || val < 0) return;
                                  await runWithReauth(async () => {
                                    await adminFetch(`/api/admin/connected-accounts/${a.id}/balance`, {
                                      method: 'PATCH',
                                      body: JSON.stringify({ balance: val }),
                                    });
                                    await loadAllAdminData();
                                    flash(`Updated ${a.deriv_login_id || a.deriv_account_id} to $${val.toFixed(2)}`);
                                  });
                                }}
                                className="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-[#FF444F] dark:bg-[#FF444F]/20 dark:hover:bg-[#FF444F]/30 font-semibold cursor-pointer shrink-0"
                              >
                                Save Bal
                              </button>
                            </>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* All Demo Wallets One-by-One + Connected Demo Accounts */}
                <div className="p-4 rounded-xl bg-[#F8FAFC] dark:bg-[#0F131A] border border-[#00A878]/30 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <p className="font-bold text-[#00A878]">Demo Wallets (All Buckets Editable)</p>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                          !demoIsLocked && demoMatched.length > 0
                            ? 'bg-sky-50 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300'
                            : 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                        }`}
                      >
                        {!demoIsLocked && demoMatched.length > 0 ? 'Live Deriv' : 'DB Locked · Mock'}
                      </span>
                    </div>
                    {canManageThisUser && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={async () => {
                            await adminFetch(`/api/admin/users/${editingUser.id}/trading-mode-lock`, {
                              method: 'PATCH',
                              body: JSON.stringify({ mode: 'demo', locked: !demoIsLocked }),
                            });
                            await runAccountQuickSync('demo');
                          }}
                          className="px-2 py-1 rounded-lg bg-slate-200/80 hover:bg-slate-300/80 text-slate-800 dark:bg-white/[0.08] dark:hover:bg-white/[0.14] dark:text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          {demoIsLocked ? <Unlock className="w-3 h-3" /> : <Lock className="w-3 h-3" />}
                          {demoIsLocked ? 'Unlock Live' : 'Lock Mock'}
                        </button>
                        <button
                          type="button"
                          disabled={busyAction === `modal-sync-demo-${editingUser.id}`}
                          onClick={() => runAccountQuickSync('demo')}
                          className="px-2 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:hover:bg-sky-500/25 dark:text-sky-300 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <RefreshCw className={`w-3 h-3 ${busyAction === `modal-sync-demo-${editingUser.id}` ? 'animate-spin' : ''}`} />
                          Sync Demo
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                    <div>
                      <label className="block text-[11px] text-[#00A878] font-semibold mb-1">USD Wallet Demo</label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        disabled={!canManageThisUser}
                        value={editingUser.demo_wallets?.main_usd ?? 0}
                        onChange={(e) =>
                          setEditingUser((p: any) => ({
                            ...p,
                            virtual_workspace_balance: e.target.value,
                            demo_wallets: { ...p.demo_wallets, main_usd: e.target.value },
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-[#00A878]/40 text-slate-900 dark:bg-[#161A23] dark:text-white font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-600 dark:text-slate-300 font-semibold mb-1">Options Demo</label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        disabled={!canManageThisUser}
                        value={editingUser.demo_wallets?.options ?? 0}
                        onChange={(e) =>
                          setEditingUser((p: any) => ({
                            ...p,
                            demo_wallets: { ...p.demo_wallets, options: e.target.value },
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-900 dark:bg-[#161A23] dark:border-[#262C3A] dark:text-white font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-600 dark:text-slate-300 font-semibold mb-1">CFDs Standard Demo</label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        disabled={!canManageThisUser}
                        value={editingUser.demo_wallets?.mt5_standard ?? 0}
                        onChange={(e) =>
                          setEditingUser((p: any) => ({
                            ...p,
                            demo_wallets: { ...p.demo_wallets, mt5_standard: e.target.value },
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-900 dark:bg-[#161A23] dark:border-[#262C3A] dark:text-white font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-600 dark:text-slate-300 font-semibold mb-1">CFDs Gold Demo</label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        disabled={!canManageThisUser}
                        value={editingUser.demo_wallets?.mt5_gold ?? 0}
                        onChange={(e) =>
                          setEditingUser((p: any) => ({
                            ...p,
                            demo_wallets: { ...p.demo_wallets, mt5_gold: e.target.value },
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-900 dark:bg-[#161A23] dark:border-[#262C3A] dark:text-white font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-slate-600 dark:text-slate-300 font-semibold mb-1">Exchange USDT Demo</label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        disabled={!canManageThisUser}
                        value={editingUser.demo_wallets?.exchange_usdt ?? 0}
                        onChange={(e) =>
                          setEditingUser((p: any) => ({
                            ...p,
                            demo_wallets: { ...p.demo_wallets, exchange_usdt: e.target.value },
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-900 dark:bg-[#161A23] dark:border-[#262C3A] dark:text-white font-mono-num"
                      />
                    </div>
                  </div>

                  {demoMatched.length > 0 && (
                    <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-white/[0.06]">
                      <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                        Connected Demo Deriv / CFD Accounts ({demoMatched.length})
                      </p>
                      {demoMatched.map((a: any) => (
                        <div key={a.id} className="flex flex-wrap items-center gap-2">
                          <span className="px-2 py-1 rounded bg-[#00A878]/15 text-[#00A878] font-mono-num text-[10px] font-bold shrink-0">
                            {a.deriv_login_id || a.deriv_account_id}
                          </span>
                          <input
                            type="text"
                            disabled={!canManageThisUser}
                            value={accountNames[a.id] ?? a.account_type ?? ''}
                            onChange={(e) => setAccountNames((prev) => ({ ...prev, [a.id]: e.target.value }))}
                            className="flex-1 min-w-[120px] px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-slate-900 dark:bg-[#161A23] dark:border-[#262C3A] dark:text-white text-xs"
                          />
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            disabled={!canManageThisUser}
                            value={accountBalances[a.id] ?? String(Number(a.last_known_balance ?? a.balance ?? 0).toFixed(2))}
                            onChange={(e) => setAccountBalances((prev) => ({ ...prev, [a.id]: e.target.value }))}
                            className="w-24 px-2 py-1 rounded-lg bg-white border border-slate-200 text-slate-900 dark:bg-[#161A23] dark:border-[#262C3A] dark:text-white font-mono-num text-right text-xs"
                          />
                          {canManageThisUser && (
                            <>
                              <button
                                type="button"
                                onClick={async () => {
                                  const nextType = String(accountNames[a.id] ?? a.account_type ?? '').trim();
                                  if (!nextType) return;
                                  await adminFetch(`/api/admin/connected-accounts/${a.id}`, {
                                    method: 'PATCH',
                                    body: JSON.stringify({ account_type: nextType }),
                                  });
                                  await loadAllAdminData();
                                  flash(`Renamed ${a.deriv_login_id || a.deriv_account_id}`);
                                }}
                                className="px-2 py-1 rounded-lg bg-slate-200 hover:bg-slate-300 text-slate-800 dark:bg-white/10 dark:hover:bg-white/15 dark:text-white font-semibold cursor-pointer shrink-0"
                              >
                                Save Name
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  const val = Number(accountBalances[a.id] ?? a.last_known_balance ?? a.balance ?? 0);
                                  if (!Number.isFinite(val) || val < 0) return;
                                  await runWithReauth(async () => {
                                    await adminFetch(`/api/admin/connected-accounts/${a.id}/balance`, {
                                      method: 'PATCH',
                                      body: JSON.stringify({ balance: val }),
                                    });
                                    await loadAllAdminData();
                                    flash(`Updated ${a.deriv_login_id || a.deriv_account_id} to $${val.toFixed(2)}`);
                                  });
                                }}
                                className="px-2 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-[#00A878] dark:bg-[#00A878]/20 dark:hover:bg-[#00A878]/30 font-semibold cursor-pointer shrink-0"
                              >
                                Save Bal
                              </button>
                            </>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className={`text-[11px] ${walletEdited ? 'text-amber-600 dark:text-amber-300' : 'text-slate-500 dark:text-slate-400'}`}>
                    {walletEdited
                      ? 'Wallet changes detected across edited buckets — saving locks modified mode into DB Mock until synced live.'
                      : 'All Real & Demo wallets (USD, Options, CFDs Standard, CFDs Gold, Exchange USDT) are individually editable.'}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingUser(null);
                        setEditingUserActivity(null);
                      }}
                      className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 dark:border-white/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:text-slate-200 font-semibold cursor-pointer"
                    >
                      Close
                    </button>
                    {canManageThisUser && (
                      <button
                        type="submit"
                        disabled={busyAction === 'edit-user-modal'}
                        className="px-5 py-2 rounded-xl bg-[#FF444F] hover:bg-[#E63946] text-white font-bold cursor-pointer whitespace-nowrap"
                      >
                        {busyAction === 'edit-user-modal'
                          ? 'Saving...'
                          : walletEdited
                            ? 'Save All Changes & Wallets'
                            : 'Save Account Changes'}
                      </button>
                    )}
                  </div>
                </div>
              </form>

              {/* Recent Orders & Cashier Ledger Activity inside Account Modal */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs pt-2 border-t border-slate-200 dark:border-[#262C3A]">
                <div className="p-3.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] space-y-2">
                  <p className="font-bold text-slate-800 dark:text-slate-200">
                    Recent Trades ({(editingUserActivity?.orders || []).length})
                  </p>
                  {editingUserActivityLoading ? (
                    <p className="text-slate-500 dark:text-slate-400">Loading trades...</p>
                  ) : (editingUserActivity?.orders || []).length === 0 ? (
                    <p className="text-slate-500 dark:text-slate-400">No trades recorded yet.</p>
                  ) : (
                    <div className="max-h-40 overflow-y-auto divide-y divide-slate-200 dark:divide-[#262C3A]">
                      {editingUserActivity.orders.map((ord: any) => (
                        <div key={ord.id} className="py-1.5 flex items-center justify-between gap-2">
                          <span className="text-slate-700 dark:text-slate-200 truncate">
                            #{ord.id} {ord.symbol} ({ord.side} · {(ord.account_mode || 'demo').toUpperCase()} · {ord.status})
                          </span>
                          <span className={`font-mono-num font-bold shrink-0 ${Number(ord.pnl) >= 0 ? 'text-[#00A878]' : 'text-[#FF444F]'}`}>
                            ${Number(ord.stake || 0).toFixed(2)} · {Number(ord.pnl) >= 0 ? '+' : ''}${Number(ord.pnl || 0).toFixed(2)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="p-3.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] space-y-2">
                  <p className="font-bold text-slate-800 dark:text-slate-200">
                    Cashier &amp; Wallet Ledger ({(editingUserActivity?.transactions || []).length})
                  </p>
                  {editingUserActivityLoading ? (
                    <p className="text-slate-500 dark:text-slate-400">Loading ledger...</p>
                  ) : (editingUserActivity?.transactions || []).length === 0 ? (
                    <p className="text-slate-500 dark:text-slate-400">No transactions recorded yet.</p>
                  ) : (
                    <div className="max-h-40 overflow-y-auto divide-y divide-slate-200 dark:divide-[#262C3A]">
                      {editingUserActivity.transactions.map((tx: any) => (
                        <div key={tx.id} className="py-1.5 flex items-center justify-between gap-2">
                          <span className="text-slate-700 dark:text-slate-200 truncate">
                            {tx.reference_id} · {tx.tx_type} ({tx.account_mode || 'demo'})
                          </span>
                          <strong className="font-mono-num text-slate-900 dark:text-white shrink-0">
                            ${Number(tx.amount || 0).toFixed(2)} {tx.currency}
                          </strong>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Immutable Order Audit Inspection & Admin Notes Modal */}
      {editingOrder && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white border border-slate-200 shadow-xl dark:bg-[#161A23] dark:border-[#262C3A] rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                  Inspect Order #{editingOrder.id} ({editingOrder.symbol})
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {editingOrder.user_email} · {editingOrder.side} · {(editingOrder.account_mode || 'demo').toUpperCase()}
                </p>
              </div>
              <button type="button" onClick={() => setEditingOrder(null)} className="text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5 p-3 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] text-xs">
              <div>
                <span className="text-[10px] text-slate-500 dark:text-slate-400 block">Status</span>
                <strong className="font-mono-num text-slate-900 dark:text-white">{editingOrder.settlement_status || editingOrder.status}</strong>
              </div>
              <div>
                <span className="text-[10px] text-slate-500 dark:text-slate-400 block">Stake / Gross Payout</span>
                <strong className="font-mono-num text-slate-900 dark:text-white">
                  ${Number(editingOrder.stake).toFixed(2)} / ${Number(editingOrder.gross_payout ?? 0).toFixed(2)}
                </strong>
              </div>
              <div>
                <span className="text-[10px] text-slate-500 dark:text-slate-400 block">Entry &rarr; Exit Price</span>
                <strong className="font-mono-num text-slate-900 dark:text-white">
                  {Number(editingOrder.entry_price).toFixed(3)} &rarr; {Number(editingOrder.exit_price).toFixed(3)}
                </strong>
              </div>
              <div>
                <span className="text-[10px] text-slate-500 dark:text-slate-400 block">Realized Net P/L</span>
                <strong className={`font-mono-num ${Number(editingOrder.pnl) >= 0 ? 'text-[#00A878]' : 'text-[#FF444F]'}`}>
                  {Number(editingOrder.pnl) >= 0 ? '+' : ''}${Number(editingOrder.pnl).toFixed(2)}
                </strong>
              </div>
              {(editingOrder.original_predicted_digit !== null && editingOrder.original_predicted_digit !== undefined ||
                editingOrder.target_digit !== null && editingOrder.target_digit !== undefined ||
                editingOrder.actual_settlement_digit !== null && editingOrder.actual_settlement_digit !== undefined) && (
                <div className="col-span-2 pt-2 border-t border-slate-200 dark:border-[#262C3A] grid grid-cols-3 gap-2">
                  <div>
                    <span className="text-[10px] text-slate-500 dark:text-slate-400 block">Predicted Digit (Admin)</span>
                    <strong className="font-mono-num text-slate-900 dark:text-white">{editingOrder.original_predicted_digit ?? '—'}</strong>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 dark:text-slate-400 block">Target Digit</span>
                    <strong className="font-mono-num text-slate-900 dark:text-white">{editingOrder.target_digit ?? '—'}</strong>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 dark:text-slate-400 block">Settlement Digit</span>
                    <strong className="font-mono-num text-slate-900 dark:text-white">{editingOrder.actual_settlement_digit ?? '—'}</strong>
                  </div>
                </div>
              )}
              {(editingOrder.quantum_prediction_id || editingOrder.run_id) && (
                <div className="col-span-2 text-[10px] font-mono-num text-slate-500 dark:text-slate-400 space-y-0.5">
                  {editingOrder.quantum_prediction_id && <p>Prediction ID: {editingOrder.quantum_prediction_id}</p>}
                  {editingOrder.run_id && <p>Run ID: {editingOrder.run_id}</p>}
                  {editingOrder.execution_error && <p className="text-[#FF444F]">Error: {editingOrder.execution_error}</p>}
                </div>
              )}
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setBusyAction('edit-order-modal');
                try {
                  await adminFetch(`/api/admin/orders/${editingOrder.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ notes: editingOrder.notes }),
                  });
                  setEditingOrder(null);
                  await loadAllAdminData();
                  flash(`Saved audit notes on Order #${editingOrder.id}`);
                } catch (err) {
                  flash(err instanceof Error ? err.message : 'Update failed', 'err');
                } finally {
                  setBusyAction(null);
                }
              }}
              className="space-y-3 text-xs"
            >
              <div>
                <label className="block text-slate-500 dark:text-slate-400 mb-1">Admin Audit Notes (Trade P/L is immutable)</label>
                <textarea
                  rows={3}
                  disabled={!hasPerm('clients.manage')}
                  value={editingOrder.notes}
                  onChange={(e) => setEditingOrder((p: any) => ({ ...p, notes: e.target.value }))}
                  placeholder="Record compliance or settlement review notes..."
                  className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white disabled:opacity-70"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setEditingOrder(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 dark:border-white/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:text-slate-200 font-semibold cursor-pointer"
                >
                  Close
                </button>
                {hasPerm('clients.manage') && (
                  <button
                    type="submit"
                    disabled={busyAction === 'edit-order-modal'}
                    className="px-5 py-2 rounded-xl bg-[#FF444F] hover:bg-[#E63946] text-white font-bold cursor-pointer"
                  >
                    {busyAction === 'edit-order-modal' ? 'Saving...' : 'Save Audit Notes'}
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Atomic Credit / Debit Balance Adjustment Modal */}
      {adjustTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white border border-slate-200 shadow-xl dark:bg-[#161A23] dark:border-[#262C3A] rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">Adjust Trader Balance</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">{adjustTarget.user.full_name} · {adjustTarget.user.email}</p>
              </div>
              <button type="button" onClick={() => setAdjustTarget(null)} className="text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setBusyAction('adjust-bal');
                await runWithReauth(async () => {
                  await adminFetch('/api/admin/balances/adjust', {
                    method: 'POST',
                    body: JSON.stringify({
                      userId: adjustTarget.user.id,
                      accountMode: adjustTarget.accountMode,
                      walletBucket: adjustTarget.walletBucket,
                      operation: adjustTarget.operation,
                      amount: Number(adjustTarget.amount),
                      reason: adjustTarget.reason,
                    }),
                  });
                  const adjustedUserId = adjustTarget.user.id;
                  setAdjustTarget(null);
                  setRealBalances((prev) => {
                    const next = { ...prev };
                    delete next[adjustedUserId];
                    return next;
                  });
                  setUserBalances((prev) => {
                    const next = { ...prev };
                    delete next[adjustedUserId];
                    return next;
                  });
                  await loadAllAdminData();
                  flash('Atomic balance adjustment committed (DB locked in Mock mode)');
                });
                setBusyAction(null);
              }}
              className="space-y-3 text-xs"
            >
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-slate-500 dark:text-slate-400 mb-1">Account Mode</label>
                  <select
                    value={adjustTarget.accountMode}
                    onChange={(e) => setAdjustTarget((p) => (p ? { ...p, accountMode: e.target.value as any } : p))}
                    className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                  >
                    <option value="demo">Demo</option>
                    <option value="real">Real</option>
                  </select>
                </div>
                <div>
                  <label className="block text-slate-500 dark:text-slate-400 mb-1">Wallet Bucket</label>
                  <select
                    value={adjustTarget.walletBucket}
                    onChange={(e) => setAdjustTarget((p) => (p ? { ...p, walletBucket: e.target.value as any } : p))}
                    className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                  >
                    <option value="main_usd">USD Wallet (USD)</option>
                    <option value="options">Options Wallet (USD)</option>
                    <option value="mt5_standard">CFDs MT5 Standard (USD)</option>
                    <option value="mt5_gold">CFDs MT5 Gold (USD)</option>
                    <option value="exchange_usdt">Exchange USDT (USDT)</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-slate-500 dark:text-slate-400 mb-1">Operation</label>
                  <select
                    value={adjustTarget.operation}
                    onChange={(e) => setAdjustTarget((p) => (p ? { ...p, operation: e.target.value as any } : p))}
                    className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                  >
                    <option value="credit">Credit (+)</option>
                    <option value="debit">Debit (-)</option>
                    <option value="set">Set Exact (=)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-slate-500 dark:text-slate-400 mb-1">Amount (USD)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={adjustTarget.amount}
                    onChange={(e) => setAdjustTarget((p) => (p ? { ...p, amount: e.target.value } : p))}
                    className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num"
                  />
                </div>
              </div>
              <div>
                <label className="block text-slate-500 dark:text-slate-400 mb-1">Ledger Reason</label>
                <input
                  type="text"
                  required
                  value={adjustTarget.reason}
                  onChange={(e) => setAdjustTarget((p) => (p ? { ...p, reason: e.target.value } : p))}
                  className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAdjustTarget(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 dark:border-white/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:text-slate-200 font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction === 'adjust-bal'}
                  className="px-5 py-2 rounded-xl bg-[#00A878] hover:bg-[#00966B] text-white font-bold cursor-pointer"
                >
                  {busyAction === 'adjust-bal' ? 'Applying...' : 'Commit Adjustment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* User Activity Inspection Modal */}
      {(activityData || activityLoading) && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-3xl max-h-[90vh] overflow-y-auto bg-white border border-slate-200 shadow-xl dark:bg-[#161A23] dark:border-[#262C3A] rounded-2xl p-6 space-y-5 text-xs">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                  {activityLoading ? 'Loading Trader Activity...' : `Trader Activity · ${activityData?.user?.full_name}`}
                </h3>
                {!activityLoading && activityData?.user && (
                  <p className="text-slate-500 dark:text-slate-400">
                    {activityData.user.email} · {activityData.user.deriv_client_id || 'No Real CID'}
                    {activityData.user.demo_client_id ? ` / ${activityData.user.demo_client_id}` : ''} · Status: {activityData.user.status}
                    {activityData.user.originating_device_uid ? ` · Device: ${activityData.user.originating_device_uid}` : ''}
                    {activityData.user.assigned_admin_email ? ` · Admin: ${activityData.user.assigned_admin_email}` : ''}
                  </p>
                )}
              </div>
              <button type="button" onClick={() => setActivityData(null)} className="text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            {activityLoading ? (
              <div className="py-12 text-center text-slate-500 dark:text-slate-400">Fetching connected accounts, trades, and ledger history...</div>
            ) : (
              activityData && (
                <div className="space-y-4">
                  <div className="p-3.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]">
                    <p className="font-bold text-slate-800 dark:text-slate-200 mb-2">Connected Accounts ({(activityData.accounts || []).length})</p>
                    {(activityData.accounts || []).length === 0 ? (
                      <p className="text-slate-500 dark:text-slate-400">No linked accounts.</p>
                    ) : (
                      <div className="space-y-1.5">
                        {activityData.accounts.map((acc: any) => (
                          <div key={acc.id} className="flex items-center justify-between">
                            <span className="font-mono-num text-slate-700 dark:text-slate-200">
                              {acc.deriv_login_id} ({acc.is_virtual ? 'DEMO' : 'REAL'} · {acc.status})
                            </span>
                            <strong className="font-mono-num text-slate-900 dark:text-white">${Number(acc.last_known_balance ?? acc.balance ?? 0).toFixed(2)} {acc.currency}</strong>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="p-3.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]">
                    <p className="font-bold text-slate-800 dark:text-slate-200 mb-2">Recent Trades ({(activityData.orders || []).length})</p>
                    {(activityData.orders || []).length === 0 ? (
                      <p className="text-slate-500 dark:text-slate-400">No orders placed yet.</p>
                    ) : (
                      <div className="max-h-48 overflow-y-auto divide-y divide-slate-200 dark:divide-[#262C3A]">
                        {activityData.orders.map((ord: any) => (
                          <div key={ord.id} className="py-1.5 flex items-center justify-between">
                            <span className="text-slate-700 dark:text-slate-200">
                              #{ord.id} {ord.symbol} ({ord.side} · {ord.status})
                            </span>
                            <span className={`font-mono-num font-bold ${Number(ord.pnl) >= 0 ? 'text-[#00A878]' : 'text-[#FF444F]'}`}>
                              ${Number(ord.stake || 0).toFixed(2)} · P/L {Number(ord.pnl) >= 0 ? '+' : ''}${Number(ord.pnl || 0).toFixed(2)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="p-3.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A]">
                    <p className="font-bold text-slate-800 dark:text-slate-200 mb-2">Cashier &amp; Adjustment Transactions ({(activityData.transactions || []).length})</p>
                    {(activityData.transactions || []).length === 0 ? (
                      <p className="text-slate-500 dark:text-slate-400">No cashier transactions recorded.</p>
                    ) : (
                      <div className="max-h-48 overflow-y-auto divide-y divide-slate-200 dark:divide-[#262C3A]">
                        {activityData.transactions.map((tx: any) => (
                          <div key={tx.id} className="py-1.5 flex items-center justify-between">
                            <span className="text-slate-700 dark:text-slate-200">
                              {tx.reference_id} · {tx.tx_type} ({tx.method})
                            </span>
                            <strong className="font-mono-num text-slate-900 dark:text-white">
                              ${Number(tx.amount || 0).toFixed(2)} {tx.currency}
                            </strong>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )
            )}
          </div>
        </div>
      )}

      {/* Edit Administrator Modal (Super Admin Only — Modify Email, Password & RBAC) */}
      {editingAdmin && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white border border-slate-200 shadow-xl dark:bg-[#161A23] dark:border-[#262C3A] rounded-2xl p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                  Edit Administrator Credentials &amp; Role
                </h3>
                <p className="text-slate-500 dark:text-slate-400">
                  #{editingAdmin.id} · {editingAdmin.email}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingAdmin(null);
                  setShowEditAdminPw(false);
                }}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const trimmedPassword = String(editingAdmin.password || '').trim();
                if (trimmedPassword.length > 0 && trimmedPassword.length < 8) {
                  flash('Reset password must be at least 8 characters.', 'err');
                  return;
                }
                setBusyAction(`edit-adm-${editingAdmin.id}`);
                await runWithReauth(async () => {
                  await adminFetch(`/api/admin/admins/${editingAdmin.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({
                      full_name: editingAdmin.full_name,
                      username: editingAdmin.username,
                      email: editingAdmin.email,
                      admin_role_id: editingAdmin.role === 'owner' ? undefined : Number(editingAdmin.admin_role_id),
                      status: editingAdmin.status,
                      notes: editingAdmin.notes || '',
                      password: trimmedPassword.length >= 8 ? trimmedPassword : undefined,
                    }),
                  });
                  setEditingAdmin(null);
                  setShowEditAdminPw(false);
                  await loadAllAdminData();
                  flash('Administrator email, password, and RBAC settings updated');
                });
                setBusyAction(null);
              }}
              className="space-y-3"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-500 dark:text-slate-400 mb-1">Full Name</label>
                  <input
                    type="text"
                    required
                    value={editingAdmin.full_name || ''}
                    onChange={(e) => setEditingAdmin((p: any) => ({ ...p, full_name: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-500 dark:text-slate-400 mb-1">Username</label>
                  <input
                    type="text"
                    required
                    value={editingAdmin.username || ''}
                    onChange={(e) => setEditingAdmin((p: any) => ({ ...p, username: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-500 dark:text-slate-400 mb-1">Login Email (Editable)</label>
                  <input
                    type="email"
                    required
                    value={editingAdmin.email || ''}
                    onChange={(e) => setEditingAdmin((p: any) => ({ ...p, email: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-500 dark:text-slate-400 mb-1">Account Status</label>
                  <select
                    disabled={editingAdmin.role === 'owner'}
                    value={editingAdmin.status || 'active'}
                    onChange={(e) => setEditingAdmin((p: any) => ({ ...p, status: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white disabled:opacity-60"
                  >
                    <option value="active">Active</option>
                    <option value="suspended">Suspended</option>
                    <option value="deactivated">Deactivated</option>
                  </select>
                </div>
                <div>
                  <label className="block text-slate-500 dark:text-slate-400 mb-1">RBAC Role</label>
                  <select
                    disabled={editingAdmin.role === 'owner'}
                    value={String(editingAdmin.admin_role_id || '')}
                    onChange={(e) => setEditingAdmin((p: any) => ({ ...p, admin_role_id: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white disabled:opacity-60"
                  >
                    {rolesList.map((r: any) => (
                      <option key={r.id} value={String(r.id)} disabled={r.slug === 'super_admin' && editingAdmin.role !== 'owner'}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-500 dark:text-slate-400 mb-1">Reset Password (optional, min 8 chars)</label>
                  <div className="relative">
                    <input
                      type={showEditAdminPw ? 'text' : 'password'}
                      placeholder="Leave blank to keep current"
                      value={editingAdmin.password || ''}
                      onChange={(e) => setEditingAdmin((p: any) => ({ ...p, password: e.target.value }))}
                      className="w-full pl-3 pr-9 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                    />
                    <button
                      type="button"
                      onClick={() => setShowEditAdminPw((prev) => !prev)}
                      aria-label={showEditAdminPw ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                    >
                      {showEditAdminPw ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Updating an administrator&apos;s password automatically revokes their existing active sessions and records an audit trail entry.
              </p>
              <div>
                <label className="block text-slate-500 dark:text-slate-400 mb-1">Scope Notes</label>
                <textarea
                  rows={2}
                  value={editingAdmin.notes || ''}
                  onChange={(e) => setEditingAdmin((p: any) => ({ ...p, notes: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setEditingAdmin(null);
                    setShowEditAdminPw(false);
                  }}
                  className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 dark:border-white/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:text-slate-200 font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyAction === `edit-adm-${editingAdmin.id}`}
                  className="px-5 py-2 rounded-xl bg-[#FF444F] hover:bg-[#E63946] text-white font-bold cursor-pointer"
                >
                  {busyAction === `edit-adm-${editingAdmin.id}` ? 'Saving...' : 'Save Administrator'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Unverified or Revoked Device Confirmation Modal */}
      {deletingDevice && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white border border-slate-200 shadow-xl dark:bg-[#161A23] dark:border-[#262C3A] rounded-2xl p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#FF444F]/15 text-[#FF444F] flex items-center justify-center shrink-0">
                  <Trash2 className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                    Delete Device Permanently
                  </h3>
                  <p className="text-slate-500 dark:text-slate-400">Super Admin verification required</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDeletingDevice(null)}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-slate-900 dark:text-white">{deletingDevice.device_name || 'Unnamed Device'}</span>
                <span className="px-2 py-0.5 rounded bg-[#FF444F]/15 text-[#FF444F] font-semibold uppercase text-[10px]">
                  {!deletingDevice.is_active ? 'Deactivated' : deletingDevice.verification_status}
                </span>
              </div>
              <p className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400">
                UID: {deletingDevice.device_uid}
              </p>
            </div>

            <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
              This permanently removes the {deletingDevice.is_active ? deletingDevice.verification_status : 'revoked / deactivated'} device record, unlinks any stale device-client references, and clears its session and activity tokens. Active verified devices cannot be deleted unless revoked first.
            </p>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setDeletingDevice(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 dark:border-white/[0.08] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] dark:text-slate-200 font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyAction === 'delete-device-modal'}
                onClick={async () => {
                  const target = deletingDevice;
                  if (!target) return;
                  setBusyAction('delete-device-modal');
                  await runWithReauth(async () => {
                    await adminFetch(`/api/admin/devices/${target.id}`, {
                      method: 'DELETE',
                    });
                    setDeletingDevice(null);
                    await loadAllAdminData();
                    flash('Device permanently deleted');
                  });
                  setBusyAction(null);
                }}
                className="px-5 py-2 rounded-xl bg-[#FF444F] hover:bg-[#E63946] text-white font-bold cursor-pointer"
              >
                {busyAction === 'delete-device-modal' ? 'Deleting...' : 'Delete Device'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Administrator Activity & Scope Inspection Modal */}
      {adminActivityModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-3xl max-h-[90vh] overflow-y-auto bg-white border border-slate-200 shadow-xl dark:bg-[#161A23] dark:border-[#262C3A] rounded-2xl p-6 space-y-5 text-xs">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                  Administrator Activity · {adminActivityModal.admin?.full_name}
                </h3>
                <p className="text-slate-500 dark:text-slate-400">
                  {adminActivityModal.admin?.email} ·{' '}
                  {adminActivityModal.admin?.role_name || adminActivityModal.admin?.role} ·{' '}
                  {adminActivityModal.admin?.status}
                </p>
              </div>
              <button type="button" onClick={() => setAdminActivityModal(null)} className="text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-3.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] space-y-2">
                <p className="font-bold text-slate-800 dark:text-slate-200">
                  Assigned Devices ({(adminActivityModal.devices || []).length})
                </p>
                {(adminActivityModal.devices || []).length === 0 ? (
                  <p className="text-slate-500 dark:text-slate-400">No devices assigned.</p>
                ) : (
                  <div className="space-y-1.5 max-h-40 overflow-y-auto">
                    {adminActivityModal.devices.map((d: any) => (
                      <div key={d.id} className="flex items-center justify-between gap-2">
                        <span className="font-mono-num text-slate-900 dark:text-white">{d.device_uid} · {d.device_name}</span>
                        <span className={d.is_active ? 'text-[#00A878]' : 'text-[#FF444F]'}>
                          {d.is_active ? d.verification_status : 'inactive'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="p-3.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] space-y-2">
                <p className="font-bold text-slate-800 dark:text-slate-200">
                  Managed Clients ({(adminActivityModal.clients || []).length})
                </p>
                {(adminActivityModal.clients || []).length === 0 ? (
                  <p className="text-slate-500 dark:text-slate-400">No clients within scope.</p>
                ) : (
                  <div className="space-y-1.5 max-h-40 overflow-y-auto">
                    {adminActivityModal.clients.map((c: any) => (
                      <div key={c.id} className="flex items-center justify-between gap-2">
                        <span className="truncate text-slate-700 dark:text-slate-200">{c.full_name} ({c.email})</span>
                        <span className="font-mono-num text-slate-500 dark:text-slate-400 shrink-0">
                          {c.deriv_client_id || `#${c.id}`}
                          {c.demo_client_id ? ` / ${c.demo_client_id}` : ''}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] space-y-2">
              <p className="font-bold text-slate-800 dark:text-slate-200">Recent Sessions ({(adminActivityModal.sessions || []).length})</p>
              <div className="max-h-36 overflow-y-auto divide-y divide-slate-200 dark:divide-[#262C3A]">
                {(adminActivityModal.sessions || []).map((s: any) => (
                  <div key={s.session_jti} className="py-1.5 flex items-center justify-between gap-2">
                    <span className="font-mono-num text-slate-700 dark:text-slate-200">
                      {s.device_uid || 'Super/No Device'} · IP {s.ip_address || '—'}
                    </span>
                    <span className={s.status === 'active' ? 'text-[#00A878] font-bold' : 'text-slate-500 dark:text-slate-400'}>
                      {s.status} · {new Date(s.created_at).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] space-y-2">
              <p className="font-bold text-slate-800 dark:text-slate-200">Admin Audit History ({(adminActivityModal.auditLogs || []).length})</p>
              <div className="max-h-44 overflow-y-auto divide-y divide-slate-200 dark:divide-[#262C3A]">
                {(adminActivityModal.auditLogs || []).map((l: any) => (
                  <div key={l.id} className="py-1.5 flex items-center justify-between gap-2">
                    <span className="text-slate-700 dark:text-slate-200">
                      <strong>{l.action}</strong> · {l.target_type} #{l.target_id}
                    </span>
                    <span className="text-slate-500 dark:text-slate-400 shrink-0">
                      {l.action_result || 'success'} · {new Date(l.created_at).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Device Access History Modal */}
      {deviceHistoryModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-2xl max-h-[85vh] overflow-y-auto bg-white border border-slate-200 shadow-xl dark:bg-[#161A23] dark:border-[#262C3A] rounded-2xl p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                  Device Activity · {deviceHistoryModal.device?.device_name}
                </h3>
                <p className="font-mono-num text-slate-500 dark:text-slate-400">
                  {deviceHistoryModal.device?.device_uid} · Status:{' '}
                  {deviceHistoryModal.device?.is_active ? deviceHistoryModal.device?.verification_status : 'inactive'}
                </p>
              </div>
              <button type="button" onClick={() => setDeviceHistoryModal(null)} className="text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3.5 rounded-xl bg-[#F8FAFC] border border-slate-200 dark:bg-[#0F131A] dark:border-[#262C3A] divide-y divide-slate-200 dark:divide-[#262C3A] max-h-96 overflow-y-auto">
              {(deviceHistoryModal.logs || []).length === 0 ? (
                <p className="text-slate-500 dark:text-slate-400 py-4 text-center">No device events recorded yet.</p>
              ) : (
                deviceHistoryModal.logs.map((ev: any) => (
                  <div key={ev.id} className="py-2 space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-900 dark:text-white">{ev.event_type}</span>
                      <span className="font-mono-num text-[11px] text-slate-500 dark:text-slate-400">
                        {new Date(ev.created_at).toLocaleString()}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {ev.admin_email || 'System'} · IP {ev.ip_address || '—'} · {ev.details_json || ''}
                    </p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Sensitive Admin Operation Re-Authentication Modal */}
      {reauthOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-white border border-slate-200 shadow-xl dark:bg-[#161A23] dark:border-[#262C3A] rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Lock className="w-4 h-4 text-[#FF444F]" /> Confirm Administrator Password
              </h3>
              <button
                type="button"
                onClick={() => {
                  setReauthOpen(false);
                  setPendingReauthAction(null);
                }}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Sensitive operations (adjusting balances, freezing trading, suspending users, or managing admin credentials &amp; devices) require password re-verification valid for 10 minutes.
            </p>
            <form onSubmit={handleConfirmReauth} className="space-y-3">
              <input
                type="password"
                required
                autoFocus
                placeholder="Current Administrator Password"
                value={reauthPassword}
                onChange={(e) => setReauthPassword(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-sm"
              />
              <button
                type="submit"
                disabled={reauthBusy}
                className="w-full py-2.5 rounded-xl bg-[#FF444F] hover:bg-[#E63946] text-white text-xs font-bold cursor-pointer"
              >
                {reauthBusy ? 'Verifying...' : 'Verify & Continue'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
