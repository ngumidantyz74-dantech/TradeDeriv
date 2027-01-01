import React, { useState, useEffect, useCallback } from 'react';
import {
  Users,
  UserPlus,
  Search,
  Edit3,
  Trash2,
  X,
  Snowflake,
  CheckCircle2,
  Ban,
  RefreshCw,
} from 'lucide-react';
import { BulkDeleteBar } from './BulkDeleteBar';

interface AdminQuantumUsersPanelProps {
  adminFetch: <T = any>(path: string, options?: RequestInit) => Promise<T>;
  flash: (msg: string, type?: 'ok' | 'err') => void;
}

export interface QuantumUserRow {
  id: number;
  email: string;
  full_name: string;
  phone: string;
  role: string;
  status: string;
  email_verified: boolean;
  access_tradederiv: boolean;
  access_quantum: boolean;
  access_metat5: boolean;
  user_origin: string;
  quantum_fee_paid: number;
  monthly_fee_usd: number;
  balance_due_usd: number;
  quantum_status: 'active' | 'frozen' | 'suspended';
  quantum_suspended: boolean;
  last_login_at: string | null;
  created_at: string | null;
}

interface QuantumUsersSummary {
  quantumOnlyCount: number;
  withQuantumAccessCount: number;
  withTradeDerivAccessCount: number;
  withMetat5AccessCount: number;
}

interface UserModalState {
  mode: 'create' | 'edit';
  userId?: number;
  isOwner?: boolean;
  full_name: string;
  email: string;
  phone: string;
  password: string;
  status: 'active' | 'suspended' | 'deactivated';
  quantum_status: 'active' | 'frozen' | 'suspended';
  quantum_fee_paid: string;
  access_tradederiv: boolean;
  access_quantum: boolean;
  access_metat5: boolean;
  user_origin: 'quantum' | 'tradederiv' | 'metat5';
}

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

function ToolToggleChip({
  label,
  title,
  active,
  disabled,
  onClick,
}: {
  label: string;
  title: string;
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={`px-2 py-0.5 rounded-md border text-[10px] font-bold uppercase transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
        active
          ? 'bg-emerald-50 text-[#00A878] border-emerald-200 hover:bg-emerald-100 dark:bg-[#00A878]/15 dark:text-[#34D399] dark:border-[#00A878]/35'
          : 'bg-slate-100 text-slate-400 border-slate-200 hover:bg-slate-200 line-through dark:bg-white/[0.04] dark:text-slate-500 dark:border-white/[0.08]'
      }`}
    >
      {label}
    </button>
  );
}

export const AdminQuantumUsersPanel: React.FC<AdminQuantumUsersPanelProps> = ({
  adminFetch,
  flash,
}) => {
  const [scope, setScope] = useState<'quantum_only' | 'all_quantum' | 'all_users'>('quantum_only');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'frozen' | 'suspended'>('all');
  const [search, setSearch] = useState('');
  const [users, setUsers] = useState<QuantumUserRow[]>([]);
  const [summary, setSummary] = useState<QuantumUsersSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [togglingKey, setTogglingKey] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [modal, setModal] = useState<UserModalState | null>(null);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      qs.set('scope', scope);
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (search.trim()) qs.set('q', search.trim());
      const res = await adminFetch<{ users: QuantumUserRow[]; summary: QuantumUsersSummary }>(
        `/api/admin/quantum/users?${qs.toString()}`
      );
      setUsers(Array.isArray(res.users) ? res.users : []);
      setSummary(res.summary || null);
      setSelectedIds([]);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to load Quantum users', 'err');
    } finally {
      setLoading(false);
    }
  }, [adminFetch, flash, scope, statusFilter, search]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const openCreateModal = () => {
    setModal({
      mode: 'create',
      full_name: '',
      email: '',
      phone: '',
      password: '',
      status: 'active',
      quantum_status: 'active',
      quantum_fee_paid: '0',
      access_tradederiv: false,
      access_quantum: true,
      access_metat5: false,
      user_origin: 'quantum',
    });
  };

  const openEditModal = (u: QuantumUserRow) => {
    const originNorm =
      u.user_origin === 'quantum' || u.user_origin === 'metat5' ? u.user_origin : 'tradederiv';
    const statusNorm =
      u.status === 'suspended' || u.status === 'deactivated' ? u.status : 'active';
    const qStatusNorm =
      u.quantum_status === 'frozen' || u.quantum_status === 'suspended' ? u.quantum_status : 'active';
    setModal({
      mode: 'edit',
      userId: u.id,
      isOwner: String(u.role || '').toLowerCase() === 'owner',
      full_name: u.full_name || '',
      email: u.email || '',
      phone: u.phone || '',
      password: '',
      status: statusNorm,
      quantum_status: qStatusNorm,
      quantum_fee_paid: String(u.quantum_fee_paid ?? 0),
      access_tradederiv: Boolean(u.access_tradederiv),
      access_quantum: Boolean(u.access_quantum),
      access_metat5: Boolean(u.access_metat5),
      user_origin: originNorm,
    });
  };

  const handleSaveModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modal) return;
    setSaving(true);
    try {
      if (modal.mode === 'create') {
        await adminFetch('/api/admin/quantum/users', {
          method: 'POST',
          body: JSON.stringify({
            full_name: modal.full_name.trim(),
            email: modal.email.trim(),
            phone: modal.phone.trim() || undefined,
            password: modal.password,
            quantum_status: modal.quantum_status,
            quantum_fee_paid: Number(modal.quantum_fee_paid || 0),
            access_tradederiv: modal.access_tradederiv,
            access_quantum: modal.access_quantum,
            access_metat5: modal.access_metat5,
          }),
        });
        flash(`Created Quantum user ${modal.email.trim()}`);
      } else if (modal.userId) {
        const payload: Record<string, any> = {
          full_name: modal.full_name.trim(),
          email: modal.email.trim(),
          phone: modal.phone.trim(),
          status: modal.status,
          quantum_status: modal.quantum_status,
          quantum_fee_paid: Number(modal.quantum_fee_paid || 0),
          access_tradederiv: modal.access_tradederiv,
          access_quantum: modal.access_quantum,
          access_metat5: modal.access_metat5,
          user_origin: modal.user_origin,
        };
        if (modal.password.trim()) payload.password = modal.password.trim();
        await adminFetch(`/api/admin/quantum/users/${modal.userId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        flash(`Updated ${modal.email.trim()}`);
      }
      setModal(null);
      await loadUsers();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to save user', 'err');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleTool = async (
    u: QuantumUserRow,
    field: 'access_tradederiv' | 'access_quantum' | 'access_metat5'
  ) => {
    const key = `${u.id}-${field}`;
    setTogglingKey(key);
    const nextVal = !u[field];
    try {
      await adminFetch(`/api/admin/quantum/users/${u.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ [field]: nextVal }),
      });
      setUsers((prev) => prev.map((row) => (row.id === u.id ? { ...row, [field]: nextVal } : row)));
      const label =
        field === 'access_tradederiv'
          ? 'Main TradeDeriv'
          : field === 'access_quantum'
            ? 'Quantum Analyser'
            : 'METAT5';
      flash(`${label} ${nextVal ? 'enabled' : 'disabled'} for ${u.email}`);
      void loadUsers();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to update access', 'err');
    } finally {
      setTogglingKey(null);
    }
  };

  const handleQuickQuantumStatus = async (
    u: QuantumUserRow,
    nextStatus: 'active' | 'frozen' | 'suspended'
  ) => {
    setTogglingKey(`${u.id}-qs`);
    try {
      await adminFetch(`/api/admin/quantum/users/${u.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ quantum_status: nextStatus }),
      });
      flash(`Quantum status set to ${nextStatus} for ${u.email}`);
      await loadUsers();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to update Quantum status', 'err');
    } finally {
      setTogglingKey(null);
    }
  };

  const handleDeleteUser = async (u: QuantumUserRow) => {
    try {
      await adminFetch(`/api/admin/quantum/users/${u.id}`, { method: 'DELETE' });
      flash(`Deleted ${u.email}`);
      setConfirmDeleteId(null);
      await loadUsers();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Failed to delete user', 'err');
    }
  };

  const handleBulkDelete = async () => {
    if (selectedIds.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await adminFetch<{ deletedCount: number }>('/api/admin/quantum/users/bulk-delete', {
        method: 'POST',
        body: JSON.stringify({ ids: selectedIds }),
      });
      flash(`Deleted ${res.deletedCount} Quantum user(s).`);
      setSelectedIds([]);
      await loadUsers();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Bulk delete failed', 'err');
    } finally {
      setBulkBusy(false);
    }
  };

  const selectableIds = users
    .filter((u) => String(u.role || '').toLowerCase() !== 'owner')
    .map((u) => u.id);

  return (
    <div className="space-y-4">
      {/* KPI summary */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {[
          { label: 'Quantum-Only Users', value: summary?.quantumOnlyCount ?? '—' },
          { label: 'Quantum Access Enabled', value: summary?.withQuantumAccessCount ?? '—' },
          { label: 'TradeDeriv Access Enabled', value: summary?.withTradeDerivAccessCount ?? '—' },
          { label: 'METAT5 Access Enabled', value: summary?.withMetat5AccessCount ?? '—' },
        ].map((c) => (
          <div
            key={c.label}
            className="p-3.5 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A]"
          >
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{c.label}</p>
            <p className="text-lg font-bold font-mono-num text-slate-900 dark:text-white mt-0.5">{c.value}</p>
          </div>
        ))}
      </div>

      {/* Controls */}
      <div className="p-3.5 rounded-2xl bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
          <div className="inline-flex rounded-xl border border-slate-200 dark:border-[#262C3A] p-0.5 bg-slate-50 dark:bg-[#0F131A]">
            {[
              { id: 'quantum_only' as const, label: 'Quantum-Only' },
              { id: 'all_quantum' as const, label: 'With QA Access' },
              { id: 'all_users' as const, label: 'All 3 Tools' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setScope(tab.id)}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                  scope === tab.id
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-[#1C2230] dark:text-white'
                    : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative flex-1 min-w-[180px]">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search name, email, or phone..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-8 pr-3 py-1.5 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-xs"
            />
          </div>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as any)}
            className="px-2.5 py-1.5 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white text-xs"
          >
            <option value="all">All Statuses</option>
            <option value="active">Active</option>
            <option value="frozen">Frozen</option>
            <option value="suspended">Suspended</option>
          </select>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadUsers()}
            disabled={loading}
            className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 dark:border-white/[0.08] dark:bg-white/[0.06] dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="px-3.5 py-1.5 rounded-xl bg-[#FF444F] hover:bg-[#E63946] text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <UserPlus className="w-3.5 h-3.5" />
            Add Quantum User
          </button>
        </div>
      </div>

      <BulkDeleteBar
        selectedCount={selectedIds.length}
        label="user"
        busy={bulkBusy}
        onClear={() => setSelectedIds([])}
        onConfirmDelete={handleBulkDelete}
      />

      {/* Directory table */}
      <div className="bg-white border border-slate-200 shadow-xs dark:bg-[#161A23] dark:border-[#262C3A] rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-[#262C3A] bg-slate-50/80 dark:bg-[#11151D] text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                <th className="py-2.5 pl-4 pr-2 w-8">
                  <input
                    type="checkbox"
                    checked={selectableIds.length > 0 && selectedIds.length === selectableIds.length}
                    onChange={(e) => setSelectedIds(e.target.checked ? selectableIds : [])}
                  />
                </th>
                <th className="py-2.5 px-3">User</th>
                <th className="py-2.5 px-3">Origin</th>
                <th className="py-2.5 px-3">Tool Access (click to toggle)</th>
                <th className="py-2.5 px-3">Quantum Fee / Status</th>
                <th className="py-2.5 px-3">Last Login</th>
                <th className="py-2.5 pl-3 pr-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-[#262C3A]">
              {users.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                    {loading ? (
                      'Loading users...'
                    ) : scope === 'quantum_only' ? (
                      <div className="space-y-1.5">
                        <Users className="w-5 h-5 mx-auto text-slate-400" />
                        <p>No Quantum-only users yet. Click &ldquo;Add Quantum User&rdquo; to create one separately from the main TradeDeriv list.</p>
                      </div>
                    ) : (
                      'No accounts match your filter.'
                    )}
                  </td>
                </tr>
              ) : (
                users.map((u) => {
                  const isOwner = String(u.role || '').toLowerCase() === 'owner';
                  return (
                    <tr key={u.id} className="hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                      <td className="py-3 pl-4 pr-2">
                        {!isOwner && (
                          <input
                            type="checkbox"
                            checked={selectedIds.includes(u.id)}
                            onChange={() =>
                              setSelectedIds((prev) =>
                                prev.includes(u.id) ? prev.filter((x) => x !== u.id) : [...prev, u.id]
                              )
                            }
                          />
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <p className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                          <span>{u.full_name || 'Unnamed User'}</span>
                          {isOwner && (
                            <span className="px-1.5 py-0.5 rounded bg-purple-500/15 text-purple-600 dark:text-purple-300 text-[9px] font-bold uppercase">
                              Owner
                            </span>
                          )}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">{u.email}</p>
                        {u.phone && (
                          <p className="text-[10px] font-mono-num text-slate-400">{u.phone}</p>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-md border text-[10px] font-bold uppercase ${
                            u.user_origin === 'quantum'
                              ? 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-500/15 dark:text-indigo-300 dark:border-indigo-500/30'
                              : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-white/[0.06] dark:text-slate-300 dark:border-white/[0.1]'
                          }`}
                        >
                          {u.user_origin === 'quantum' ? 'Quantum' : 'Main TD'}
                        </span>
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-1.5">
                          <ToolToggleChip
                            label="TD"
                            title="Toggle Main TradeDeriv access"
                            active={Boolean(u.access_tradederiv)}
                            disabled={isOwner || togglingKey === `${u.id}-access_tradederiv`}
                            onClick={() => void handleToggleTool(u, 'access_tradederiv')}
                          />
                          <ToolToggleChip
                            label="QA"
                            title="Toggle Quantum Analyser access"
                            active={Boolean(u.access_quantum)}
                            disabled={isOwner || togglingKey === `${u.id}-access_quantum`}
                            onClick={() => void handleToggleTool(u, 'access_quantum')}
                          />
                          <ToolToggleChip
                            label="MT5"
                            title="Toggle METAT5 terminal access"
                            active={Boolean(u.access_metat5)}
                            disabled={isOwner || togglingKey === `${u.id}-access_metat5`}
                            onClick={() => void handleToggleTool(u, 'access_metat5')}
                          />
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-2">
                          <span
                            className={`inline-flex px-2 py-0.5 rounded-md border text-[10px] font-bold uppercase ${
                              u.quantum_status === 'active' && !u.quantum_suspended
                                ? 'bg-emerald-50 text-[#00A878] border-emerald-200 dark:bg-[#00A878]/15 dark:text-[#34D399] dark:border-[#00A878]/30'
                                : u.quantum_status === 'suspended'
                                  ? 'bg-rose-50 text-[#FF444F] border-rose-200 dark:bg-[#FF444F]/15 dark:text-[#FF6B74] dark:border-[#FF444F]/30'
                                  : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30'
                            }`}
                          >
                            {u.quantum_suspended && u.quantum_status === 'active'
                              ? 'frozen'
                              : u.quantum_status}
                          </span>
                          <span className="font-mono-num text-[11px] text-slate-600 dark:text-slate-300">
                            ${Number(u.quantum_fee_paid || 0).toFixed(0)}/${Number(u.monthly_fee_usd || 20).toFixed(0)}
                          </span>
                        </div>
                      </td>
                      <td className="py-3 px-3 font-mono-num text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {fmtDate(u.last_login_at)}
                      </td>
                      <td className="py-3 pl-3 pr-4">
                        <div className="flex items-center justify-end gap-1.5">
                          {!isOwner && u.quantum_status !== 'active' && (
                            <button
                              type="button"
                              title="Restore Active Quantum Access"
                              disabled={togglingKey === `${u.id}-qs`}
                              onClick={() => void handleQuickQuantumStatus(u, 'active')}
                              className="p-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-[#00A878] cursor-pointer dark:bg-[#00A878]/15 dark:text-[#34D399]"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {!isOwner && u.quantum_status === 'active' && (
                            <>
                              <button
                                type="button"
                                title="Freeze Quantum Scanning"
                                disabled={togglingKey === `${u.id}-qs`}
                                onClick={() => void handleQuickQuantumStatus(u, 'frozen')}
                                className="p-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-700 cursor-pointer dark:bg-amber-500/15 dark:text-amber-300"
                              >
                                <Snowflake className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                title="Suspend Quantum Login"
                                disabled={togglingKey === `${u.id}-qs`}
                                onClick={() => void handleQuickQuantumStatus(u, 'suspended')}
                                className="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-[#FF444F] cursor-pointer dark:bg-[#FF444F]/15 dark:text-[#FF6B74]"
                              >
                                <Ban className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            title="Edit User & Tool Access"
                            onClick={() => openEditModal(u)}
                            className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 cursor-pointer dark:bg-white/[0.06] dark:text-slate-200"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          {!isOwner && (
                            confirmDeleteId === u.id ? (
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteUser(u)}
                                  className="px-2 py-1 rounded-lg bg-[#FF444F] text-white text-[10px] font-bold cursor-pointer"
                                >
                                  Confirm
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="p-1 rounded-lg bg-slate-100 text-slate-600 cursor-pointer dark:bg-white/[0.08] dark:text-slate-300"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                title="Delete User"
                                onClick={() => setConfirmDeleteId(u.id)}
                                className="p-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-[#FF444F] cursor-pointer dark:bg-[#FF444F]/15 dark:text-[#FF6B74]"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create / Edit Modal */}
      {modal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 shadow-2xl dark:bg-[#161A23] dark:border-[#262C3A] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#262C3A] flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                {modal.mode === 'create' ? 'Add Quantum Analyser User' : 'Edit User & Tool Access'}
              </h3>
              <button
                type="button"
                onClick={() => setModal(null)}
                className="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-white/[0.08] cursor-pointer text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveModal} className="p-5 space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Full Name
                  </label>
                  <input
                    type="text"
                    required
                    value={modal.full_name}
                    onChange={(e) => setModal({ ...modal, full_name: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Email Address
                  </label>
                  <input
                    type="email"
                    required
                    value={modal.email}
                    onChange={(e) => setModal({ ...modal, email: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Phone (optional)
                  </label>
                  <input
                    type="tel"
                    placeholder="07XXXXXXXX"
                    value={modal.phone}
                    onChange={(e) => setModal({ ...modal, phone: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    {modal.mode === 'create' ? 'Login Password' : 'Reset Password (optional)'}
                  </label>
                  <input
                    type="password"
                    required={modal.mode === 'create'}
                    minLength={6}
                    placeholder={modal.mode === 'create' ? 'Min 6 characters' : 'Leave blank to keep'}
                    value={modal.password}
                    onChange={(e) => setModal({ ...modal, password: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Quantum Billing Status
                  </label>
                  <select
                    disabled={modal.isOwner}
                    value={modal.quantum_status}
                    onChange={(e) => setModal({ ...modal, quantum_status: e.target.value as any })}
                    className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white disabled:opacity-50"
                  >
                    <option value="active">Active</option>
                    <option value="frozen">Frozen (No Scan)</option>
                    <option value="suspended">Suspended (Blocked)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                    Paid Quantum Fee ($ / $20)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={modal.quantum_fee_paid}
                    onChange={(e) => setModal({ ...modal, quantum_fee_paid: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white font-mono-num"
                  />
                </div>
              </div>

              {modal.mode === 'edit' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                      Account Status
                    </label>
                    <select
                      disabled={modal.isOwner}
                      value={modal.status}
                      onChange={(e) => setModal({ ...modal, status: e.target.value as any })}
                      className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white disabled:opacity-50"
                    >
                      <option value="active">Active</option>
                      <option value="suspended">Suspended</option>
                      <option value="deactivated">Deactivated</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                      Directory Placement
                    </label>
                    <select
                      disabled={modal.isOwner}
                      value={modal.user_origin}
                      onChange={(e) => setModal({ ...modal, user_origin: e.target.value as any })}
                      className="w-full px-3 py-2 rounded-xl bg-[#F8FAFC] border border-slate-200 text-slate-900 dark:bg-[#0F131A] dark:border-[#262C3A] dark:text-white disabled:opacity-50"
                    >
                      <option value="quantum">Quantum Analyser Only (Separate)</option>
                      <option value="tradederiv">Main TradeDeriv Directory</option>
                    </select>
                  </div>
                </div>
              )}

              <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#0F131A] border border-slate-200 dark:border-[#262C3A] space-y-2">
                <p className="text-[11px] font-bold text-slate-700 dark:text-slate-200">
                  Tool Access Permissions
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {[
                    { key: 'access_tradederiv' as const, label: 'Main TradeDeriv' },
                    { key: 'access_quantum' as const, label: 'Quantum Analyser' },
                    { key: 'access_metat5' as const, label: 'METAT5 Terminal' },
                  ].map((item) => (
                    <label
                      key={item.key}
                      className="flex items-center gap-2 p-2 rounded-lg border border-slate-200 dark:border-[#262C3A] bg-white dark:bg-[#161A23] cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        disabled={modal.isOwner}
                        checked={modal[item.key]}
                        onChange={(e) => setModal({ ...modal, [item.key]: e.target.checked })}
                      />
                      <span className="text-[11px] font-semibold text-slate-800 dark:text-slate-200">
                        {item.label}
                      </span>
                    </label>
                  ))}
                </div>
                {modal.mode === 'create' && (
                  <p className="text-[10px] text-slate-500 dark:text-slate-400">
                    New users created here are kept separate from the main TradeDeriv Users CRUD directory.
                  </p>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModal(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-white/[0.06] dark:text-slate-200 font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 rounded-xl bg-[#FF444F] hover:bg-[#E63946] text-white font-bold cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'Saving...' : modal.mode === 'create' ? 'Create Quantum User' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
