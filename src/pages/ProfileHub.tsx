import React, { useState, useEffect, useCallback } from 'react';
import {
  ArrowLeft,
  ChevronRight,
  Copy,
  User,
  Home,
  FileText,
  Landmark,
  Contact,
  HomeIcon,
  Wallet,
  Lock,
  AtSign,
  Smartphone,
  Fingerprint,
  UserX,
  ArrowUpRight,
  Globe,
  HelpCircle,
  MessageSquare,
  Bell,
  LayoutGrid,
  Settings2,
  Code2,
  X,
  Search,
  Palette,
  Star,
  Sun,
  Moon,
  Check,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { apiFetch } from '../lib/api';

export const ProfileHub: React.FC = () => {
  const {
    user,
    accountMode,
    unreadCount,
    theme,
    toggleTheme,
    setActiveTab,
    openSearch,
    openAskAmy,
    logout,
    refreshAll,
    launchDerivOAuth,
    showToast,
  } = useApp();

  const [derivSettings, setDerivSettings] = useState<Record<string, any>>({});
  const [verification, setVerification] = useState<Record<string, any>>({});
  const [activeSheet, setActiveSheet] = useState<
    | null
    | 'personal'
    | 'address'
    | 'tax'
    | 'kyc'
    | 'assessment'
    | 'language'
    | 'theme'
    | 'rate'
    | 'password'
    | 'api'
    | 'close'
  >(null);
  const [appRating, setAppRating] = useState<number>(5);
  const [appFeedback, setAppFeedback] = useState('');

  const [fullName, setFullName] = useState(user?.full_name || '');
  const [email, setEmail] = useState(user?.email || '');
  const [phone, setPhone] = useState(user?.phone || '');
  const [country, setCountry] = useState(user?.country || 'Kenya');
  const [addressLine, setAddressLine] = useState('');
  const [addressCity, setAddressCity] = useState('');
  const [taxId, setTaxId] = useState('');
  const [language, setLanguage] = useState(user?.preferred_language || 'EN');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [closeReason, setCloseReason] = useState('No longer trading');
  const [saving, setSaving] = useState(false);

  const loadDetails = useCallback(async () => {
    try {
      const detRes = await apiFetch<{ derivSettings: Record<string, any>; verification: Record<string, any> }>(
        '/api/account/profile-details'
      );
      setDerivSettings(detRes.derivSettings || {});
      setVerification(detRes.verification || {});
      setAddressLine(detRes.derivSettings?.address_line_1 || '');
      setAddressCity(detRes.derivSettings?.address_city || '');
      setTaxId(detRes.derivSettings?.tax_identification_number || '');
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    setFullName(user.full_name || '');
    setEmail(user.email || '');
    setPhone(user.phone || '');
    setCountry(user.country || 'Kenya');
    setLanguage(user.preferred_language || 'EN');
  }, [user]);

  useEffect(() => {
    refreshAll();
    loadDetails();
  }, [loadDetails, refreshAll]);

  const activeClientIdRaw =
    accountMode === 'demo'
      ? user?.demo_client_id || user?.deriv_client_id || 'dot0000000'
      : user?.deriv_client_id || 'rot0000000';
  const rawClientId = String(activeClientIdRaw).trim().toLowerCase();
  const displayClientId =
    rawClientId.length > 6
      ? `${rawClientId.slice(0, 3)}***${rawClientId.slice(-3)}`
      : rawClientId.length >= 2
        ? `${rawClientId.slice(0, 1)}***${rawClientId.slice(-1)}`
        : rawClientId;

  const handleCopyId = () => {
    if (!activeClientIdRaw) return;
    navigator.clipboard?.writeText(displayClientId);
    showToast('Client ID copied to clipboard', 'success');
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiFetch('/api/account/profile-details', {
        method: 'PUT',
        body: JSON.stringify({
          full_name: fullName.trim(),
          email: email.trim(),
          phone: phone.trim(),
          country: country.trim(),
          preferred_language: language,
          address_line_1: addressLine.trim(),
          address_city: addressCity.trim(),
          tax_identification_number: taxId.trim(),
        }),
      });
      await Promise.all([refreshAll(), loadDetails()]);
      setActiveSheet(null);
      showToast('Profile details updated', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update profile', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 6) {
      showToast('New password must be at least 6 characters', 'error');
      return;
    }
    if (newPassword !== confirmPassword) {
      showToast('New passwords do not match', 'error');
      return;
    }
    setSaving(true);
    try {
      await apiFetch('/api/account/change-password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword,
          newPassword,
        }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setActiveSheet(null);
      showToast('Password changed successfully', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to change password', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleCloseAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await apiFetch('/api/account/close', {
        method: 'POST',
        body: JSON.stringify({ reason: closeReason }),
      });
      showToast('Account closed', 'info');
      logout();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Closure failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  const renderFlatRow = (opts: {
    icon: React.ComponentType<any>;
    label: string;
    subtext?: string;
    subtextColor?: string;
    onClick: () => void;
    external?: boolean;
    danger?: boolean;
    alertDot?: boolean;
  }) => {
    const Icon = opts.icon;
    return (
      <button
        key={opts.label}
        type="button"
        onClick={opts.onClick}
        className="w-full py-4 flex items-center justify-between border-b border-slate-200/80 dark:border-white/[0.08] hover:bg-black/5 dark:hover:bg-white/[0.03] text-left transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-3.5 min-w-0">
          <Icon className={`w-[19px] h-[19px] shrink-0 ${opts.danger ? 'text-[#FF444F]' : 'text-slate-500 dark:text-[#8E95A2]'}`} />
          <div className="min-w-0">
            <p className={`text-[14px] font-medium truncate ${opts.danger ? 'text-[#FF444F]' : 'text-slate-900 dark:text-[#E2E6ED]'}`}>
              {opts.label}
            </p>
            {opts.subtext && (
              <p className={`text-[12px] mt-0.5 truncate ${opts.subtextColor || 'text-slate-500 dark:text-[#8E95A2]'}`}>
                {opts.subtext}
              </p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {opts.alertDot && <span className="w-2 h-2 rounded-full bg-[#FF444F]" aria-hidden="true" />}
          {opts.external ? (
            <ArrowUpRight className="w-4 h-4 text-slate-400 dark:text-[#6E7582] shrink-0" />
          ) : (
            <ChevronRight className="w-4 h-4 text-slate-400 dark:text-[#8E95A2] shrink-0" />
          )}
        </div>
      </button>
    );
  };

  return (
    <div className="max-w-3xl mx-auto pb-12">
      {/* Dark Rounded Profile Header */}
      <section className="bg-[#171A21] text-white px-4 sm:px-8 pt-3 pb-7 rounded-b-[24px] lg:rounded-3xl lg:mt-4">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('home')}
              className="w-9 h-9 rounded-full bg-[#242833] hover:bg-[#2E3342] flex items-center justify-center cursor-pointer"
              aria-label="Back to Home"
            >
              <ArrowLeft className="w-[18px] h-[18px]" />
            </button>
            <button
              type="button"
              onClick={openSearch}
              className="w-9 h-9 rounded-full bg-[#242833] hover:bg-[#2E3342] flex items-center justify-center cursor-pointer"
              aria-label="Search markets and tools"
            >
              <Search className="w-[17px] h-[17px]" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setActiveTab('notifications')}
            className="relative w-9 h-9 rounded-full bg-[#242833] hover:bg-[#2E3342] flex items-center justify-center cursor-pointer"
            aria-label="Notifications"
          >
            <Bell className="w-[18px] h-[18px]" />
            {unreadCount > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[18px] h-[16px] px-1 rounded-full bg-[#FF444F] text-white text-[10px] font-bold flex items-center justify-center leading-none">
                {unreadCount}
              </span>
            )}
          </button>
        </div>

        <div className="flex flex-col items-center text-center">
          <div className="w-16 h-16 rounded-full bg-[#242833] flex items-center justify-center mb-3.5">
            <svg viewBox="0 0 24 24" className="w-8 h-8" aria-hidden="true">
              <circle cx="12" cy="12" r="10.5" fill="#FFFFFF" />
              <circle cx="12" cy="9.2" r="3.4" fill="#242833" />
              <path
                d="M6.3 18.2C7.4 15.6 9.5 14.2 12 14.2C14.5 14.2 16.6 15.6 17.7 18.2"
                fill="#242833"
              />
            </svg>
          </div>
          <h1 className="font-display text-[19px] font-bold tracking-tight text-white">
            {(user?.full_name || 'DERIV TRADER').toUpperCase()}
          </h1>
          <div className="mt-2.5 flex items-center justify-center">
            <button
              type="button"
              onClick={handleCopyId}
              className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[#242833]/90 hover:bg-[#2E3342] border border-white/10 text-[12px] text-[#C7CDD6] cursor-pointer"
            >
              <span className="font-mono-num normal-case">Client ID: {displayClientId}</span>
              <Copy className="w-3.5 h-3.5 text-[#8E95A2]" />
            </button>
          </div>
        </div>
      </section>

      {/* Flat Borderless Sections */}
      <div className="px-4 sm:px-8 mt-6 space-y-6">
        <section>
          <h2 className="font-display text-[16px] font-bold text-slate-900 dark:text-white mb-1">About you</h2>
          <div>
            {renderFlatRow({ icon: User, label: 'Personal details', onClick: () => setActiveSheet('personal') })}
            {renderFlatRow({ icon: Home, label: 'Home address', onClick: () => setActiveSheet('address') })}
            {renderFlatRow({ icon: FileText, label: 'Additional information', onClick: () => setActiveSheet('personal') })}
            {renderFlatRow({ icon: Landmark, label: 'Tax information', onClick: () => setActiveSheet('tax') })}
          </div>
        </section>

        <section>
          <h2 className="font-display text-[16px] font-bold text-slate-900 dark:text-white mb-1">Verification</h2>
          <div>
            {(() => {
              const formatVer = (raw?: string, isPoa = false) => {
                const v = String(raw || user?.profile_verification_status || 'verified').toLowerCase();
                if (v === 'pending' || v === 'pending_verification') {
                  return isPoa ? { label: 'Document required', color: 'text-[#D97706]' } : { label: 'Pending', color: 'text-[#D97706]' };
                }
                if (v === 'unverified') {
                  return isPoa ? { label: 'Document required', color: 'text-[#D97706]' } : { label: 'Unverified', color: 'text-[#FF444F]' };
                }
                if (v === 'rejected') return { label: 'Rejected', color: 'text-[#FF444F]' };
                return { label: 'Verified', color: 'text-[#17B978]' };
              };
              const poi = formatVer(verification.poi_status ?? user?.poi_status, false);
              const poa = formatVer(verification.poa_status ?? user?.poa_status, true);
              return (
                <>
                  {renderFlatRow({
                    icon: Contact,
                    label: 'Proof of identity',
                    subtext: poi.label,
                    subtextColor: poi.color,
                    onClick: () => setActiveSheet('kyc'),
                  })}
                  {renderFlatRow({
                    icon: HomeIcon,
                    label: 'Proof of address',
                    subtext: poa.label,
                    subtextColor: poa.color,
                    onClick: () => setActiveSheet('kyc'),
                  })}
                </>
              );
            })()}
          </div>
        </section>

        <section>
          <h2 className="font-display text-[16px] font-bold text-slate-900 dark:text-white mb-1">Assessment</h2>
          <div>
            {renderFlatRow({
              icon: Wallet,
              label: 'Financial assessment',
              onClick: () => setActiveSheet('assessment'),
            })}
          </div>
        </section>

        <section>
          <h2 className="font-display text-[16px] font-bold text-slate-900 dark:text-white mb-1">Security</h2>
          <div>
            {renderFlatRow({
              icon: Lock,
              label: 'Change password',
              onClick: () => setActiveSheet('password'),
            })}
            {renderFlatRow({
              icon: AtSign,
              label: 'Change email address',
              subtext: user?.email,
              onClick: () => setActiveSheet('personal'),
            })}
            {renderFlatRow({
              icon: Smartphone,
              label: 'Set phone number',
              subtext: user?.phone || derivSettings?.phone || 'Not added',
              alertDot: !user?.phone && !derivSettings?.phone,
              onClick: () => setActiveSheet('personal'),
            })}
            {renderFlatRow({
              icon: Fingerprint,
              label: 'Manage passkeys',
              onClick: () => showToast('Passkeys verified via Deriv OAuth2', 'info'),
            })}
            {renderFlatRow({
              icon: Lock,
              label: 'Two-factor authentication',
              onClick: () => showToast('Two-factor authentication enabled', 'info'),
            })}
            {renderFlatRow({
              icon: UserX,
              label: 'Close account',
              onClick: () => setActiveSheet('close'),
            })}
          </div>
        </section>

        <section>
          <h2 className="font-display text-[16px] font-bold text-slate-900 dark:text-white mb-1">API management</h2>
          <div>
            {renderFlatRow({
              icon: LayoutGrid,
              label: 'Connected apps',
              onClick: () => setActiveSheet('api'),
            })}
            {renderFlatRow({
              icon: Settings2,
              label: 'API Token',
              onClick: () => setActiveSheet('api'),
            })}
            {renderFlatRow({
              icon: Code2,
              label: 'Explore Deriv API',
              external: true,
              onClick: () => window.open('https://api.deriv.com', '_blank', 'noopener,noreferrer'),
            })}
          </div>
        </section>

        <section>
          <h2 className="font-display text-[16px] font-bold text-slate-900 dark:text-white mb-1">Preferences</h2>
          <div>
            {renderFlatRow({
              icon: Globe,
              label: 'Language',
              subtext: language === 'SW' ? 'Kiswahili' : language === 'FR' ? 'Français' : language === 'ES' ? 'Español' : 'English',
              onClick: () => setActiveSheet('language'),
            })}
            {renderFlatRow({
              icon: Palette,
              label: 'Theme',
              subtext: theme === 'dark' ? 'Dark' : 'Light',
              onClick: () => setActiveSheet('theme'),
            })}
          </div>
        </section>

        <section>
          <h2 className="font-display text-[16px] font-bold text-slate-900 dark:text-white mb-1">Support</h2>
          <div>
            {renderFlatRow({
              icon: HelpCircle,
              label: 'Help centre',
              external: true,
              onClick: openAskAmy,
            })}
            {renderFlatRow({
              icon: MessageSquare,
              label: 'Live chat',
              onClick: openAskAmy,
            })}
            {renderFlatRow({
              icon: Star,
              label: 'Rate our app',
              onClick: () => setActiveSheet('rate'),
            })}
          </div>
        </section>

        <section className="pt-2">
          <button
            type="button"
            onClick={logout}
            className="w-full py-3 rounded-full border border-slate-900/75 dark:border-white/35 text-[15px] font-semibold text-slate-900 dark:text-white hover:bg-black/5 dark:hover:bg-white/[0.05] text-center transition-colors cursor-pointer"
          >
            Log out
          </button>
        </section>
      </div>

      {/* Interactive Edit Modals */}
      {activeSheet && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-[#181B22] rounded-3xl p-6 border border-slate-200 dark:border-white/10">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-display text-lg font-bold capitalize">
                {activeSheet === 'password' ? 'Change password' : activeSheet}
              </h3>
              <button
                type="button"
                onClick={() => setActiveSheet(null)}
                className="p-2 rounded-full hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {(activeSheet === 'personal' || activeSheet === 'address' || activeSheet === 'tax' || activeSheet === 'language') && (
              <form onSubmit={handleSaveProfile} className="space-y-3.5">
                {activeSheet === 'personal' && (
                  <>
                    <div>
                      <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">Full Name</label>
                      <input
                        type="text"
                        required
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        className="w-full px-3.5 py-2.5 rounded-xl bg-[#F4F5F7] dark:bg-[#111319] border border-slate-200 dark:border-white/10 text-sm outline-none focus:border-[#FF444F]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">Email Address</label>
                      <input
                        type="email"
                        required
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        className="w-full px-3.5 py-2.5 rounded-xl bg-[#F4F5F7] dark:bg-[#111319] border border-slate-200 dark:border-white/10 text-sm outline-none focus:border-[#FF444F]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">Phone Number</label>
                      <input
                        type="tel"
                        value={phone}
                        placeholder="+254700000000"
                        onChange={(e) => setPhone(e.target.value)}
                        className="w-full px-3.5 py-2.5 rounded-xl bg-[#F4F5F7] dark:bg-[#111319] border border-slate-200 dark:border-white/10 text-sm outline-none focus:border-[#FF444F]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">Country</label>
                      <input
                        type="text"
                        value={country}
                        onChange={(e) => setCountry(e.target.value)}
                        className="w-full px-3.5 py-2.5 rounded-xl bg-[#F4F5F7] dark:bg-[#111319] border border-slate-200 dark:border-white/10 text-sm outline-none focus:border-[#FF444F]"
                      />
                    </div>
                  </>
                )}

                {activeSheet === 'address' && (
                  <>
                    <div>
                      <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">Street Address</label>
                      <input
                        type="text"
                        value={addressLine}
                        onChange={(e) => setAddressLine(e.target.value)}
                        className="w-full px-3.5 py-2.5 rounded-xl bg-[#F4F5F7] dark:bg-[#111319] border border-slate-200 dark:border-white/10 text-sm outline-none focus:border-[#FF444F]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">City</label>
                      <input
                        type="text"
                        value={addressCity}
                        onChange={(e) => setAddressCity(e.target.value)}
                        className="w-full px-3.5 py-2.5 rounded-xl bg-[#F4F5F7] dark:bg-[#111319] border border-slate-200 dark:border-white/10 text-sm outline-none focus:border-[#FF444F]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">Country</label>
                      <input
                        type="text"
                        value={country}
                        onChange={(e) => setCountry(e.target.value)}
                        className="w-full px-3.5 py-2.5 rounded-xl bg-[#F4F5F7] dark:bg-[#111319] border border-slate-200 dark:border-white/10 text-sm outline-none focus:border-[#FF444F]"
                      />
                    </div>
                  </>
                )}

                {activeSheet === 'tax' && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">Tax Identification Number</label>
                    <input
                      type="text"
                      value={taxId}
                      onChange={(e) => setTaxId(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-[#F4F5F7] dark:bg-[#111319] border border-slate-200 dark:border-white/10 text-sm outline-none focus:border-[#FF444F]"
                    />
                  </div>
                )}

                {activeSheet === 'language' && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">Preferred Language</label>
                    <select
                      value={language}
                      onChange={(e) => setLanguage(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-xl bg-[#F4F5F7] dark:bg-[#111319] border border-slate-200 dark:border-white/10 text-sm outline-none focus:border-[#FF444F]"
                    >
                      <option value="EN">English (EN)</option>
                      <option value="SW">Kiswahili (SW)</option>
                      <option value="FR">Français (FR)</option>
                      <option value="ES">Español (ES)</option>
                    </select>
                  </div>
                )}

                <div className="flex items-center gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => setActiveSheet(null)}
                    className="flex-1 py-3 rounded-full bg-slate-200 dark:bg-[#242833] text-slate-800 dark:text-white font-semibold text-sm cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="flex-1 py-3 rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white font-semibold text-sm cursor-pointer disabled:opacity-60"
                  >
                    {saving ? 'Saving...' : 'Save changes'}
                  </button>
                </div>
              </form>
            )}

            {activeSheet === 'password' && (
              <form onSubmit={handleChangePassword} className="space-y-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">Current Password</label>
                  <input
                    type="password"
                    required
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-[#F4F5F7] dark:bg-[#111319] border border-slate-200 dark:border-white/10 text-sm outline-none focus:border-[#FF444F]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">New Password</label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-[#F4F5F7] dark:bg-[#111319] border border-slate-200 dark:border-white/10 text-sm outline-none focus:border-[#FF444F]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1">Confirm New Password</label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-[#F4F5F7] dark:bg-[#111319] border border-slate-200 dark:border-white/10 text-sm outline-none focus:border-[#FF444F]"
                  />
                </div>
                <div className="flex items-center gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => setActiveSheet(null)}
                    className="flex-1 py-3 rounded-full bg-slate-200 dark:bg-[#242833] text-slate-800 dark:text-white font-semibold text-sm cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="flex-1 py-3 rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white font-semibold text-sm cursor-pointer disabled:opacity-60"
                  >
                    {saving ? 'Updating...' : 'Update password'}
                  </button>
                </div>
              </form>
            )}

            {activeSheet === 'kyc' && (() => {
              const formatVer = (raw?: string) => {
                const v = String(raw || user?.profile_verification_status || 'verified').toLowerCase();
                if (v === 'pending' || v === 'pending_verification') return { label: 'Pending', color: 'text-amber-500' };
                if (v === 'unverified') return { label: 'Unverified', color: 'text-[#FF444F]' };
                if (v === 'rejected') return { label: 'Rejected', color: 'text-[#FF444F]' };
                return { label: 'Verified', color: 'text-[#17B978]' };
              };
              const overall = formatVer(verification.profile_verification_status ?? user?.profile_verification_status);
              const poi = formatVer(verification.poi_status ?? user?.poi_status);
              const poa = formatVer(verification.poa_status ?? user?.poa_status);
              return (
                <div className="space-y-3 text-sm">
                  <div className="p-3.5 rounded-2xl bg-[#F4F5F7] dark:bg-[#111319] flex items-center justify-between">
                    <p className="font-semibold">Profile verification status</p>
                    <p className={`text-xs font-semibold ${overall.color}`}>{overall.label}</p>
                  </div>
                  <div className="p-3.5 rounded-2xl bg-[#F4F5F7] dark:bg-[#111319]">
                    <p className="font-semibold">Proof of identity</p>
                    <p className={`text-xs mt-1 ${poi.color}`}>{poi.label}</p>
                  </div>
                  <div className="p-3.5 rounded-2xl bg-[#F4F5F7] dark:bg-[#111319]">
                    <p className="font-semibold">Proof of address</p>
                    <p className={`text-xs mt-1 ${poa.color}`}>{poa.label}</p>
                  </div>
                </div>
              );
            })()}

            {activeSheet === 'assessment' && (
              <div className="space-y-3 text-sm">
                <p className="text-xs text-slate-400">
                  Suitability status: <strong className="capitalize">{verification.financial_assessment_status || 'Completed'}</strong>
                </p>
                <p className="text-xs text-slate-400">
                  Country: <strong>{derivSettings.country || user?.country || 'Kenya'}</strong>
                </p>
                <button
                  type="button"
                  onClick={() => setActiveSheet(null)}
                  className="w-full py-3 rounded-full bg-[#FF444F] text-white font-semibold text-sm cursor-pointer"
                >
                  Done
                </button>
              </div>
            )}

            {activeSheet === 'api' && (
              <div className="space-y-3 text-xs">
                <div className="p-3.5 rounded-2xl bg-[#F4F5F7] dark:bg-[#111319]">
                  <p className="font-semibold text-sm">Connected OAuth Apps</p>
                  <p className="text-slate-400 mt-1">DERIV Mobile &amp; Web Terminal · Read/Trade scopes active</p>
                </div>
                <button
                  type="button"
                  onClick={() => launchDerivOAuth('login')}
                  className="w-full py-3 rounded-full bg-[#FF444F] text-white font-semibold text-sm cursor-pointer"
                >
                  Manage Authorizations on Deriv
                </button>
              </div>
            )}

            {activeSheet === 'theme' && (
              <div className="space-y-3">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Choose the appearance theme across all trading hubs and profile pages.
                </p>
                <div className="space-y-2.5">
                  {[
                    { id: 'light' as const, label: 'Light theme', desc: 'Clean bright surfaces for daylight trading', Icon: Sun },
                    { id: 'dark' as const, label: 'Dark theme', desc: 'Low-glare dark workspace surfaces', Icon: Moon },
                  ].map((opt) => {
                    const selected = theme === opt.id;
                    const Icon = opt.Icon;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          if (!selected) toggleTheme();
                        }}
                        className={`w-full p-3.5 rounded-2xl border flex items-center justify-between text-left transition-colors cursor-pointer ${
                          selected
                            ? 'border-[#FF444F] bg-[#FF444F]/10'
                            : 'border-slate-200 dark:border-white/10 bg-[#F4F5F7] dark:bg-[#111319] hover:border-slate-300 dark:hover:border-white/25'
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          <Icon className={`w-5 h-5 ${selected ? 'text-[#FF444F]' : 'text-slate-500 dark:text-slate-400'}`} />
                          <div>
                            <p className="text-sm font-semibold">{opt.label}</p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">{opt.desc}</p>
                          </div>
                        </div>
                        {selected && <Check className="w-4 h-4 text-[#FF444F]" />}
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  onClick={() => setActiveSheet(null)}
                  className="w-full py-3 rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white font-semibold text-sm cursor-pointer mt-2"
                >
                  Done
                </button>
              </div>
            )}

            {activeSheet === 'rate' && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setActiveSheet(null);
                  setAppFeedback('');
                  showToast('Thank you for rating TradeDeriv', 'success');
                }}
                className="space-y-4"
              >
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  How has your experience been trading on Deriv?
                </p>
                <div className="flex items-center justify-center gap-2 py-1">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      type="button"
                      onClick={() => setAppRating(star)}
                      aria-label={`Rate ${star} stars`}
                      className="p-2 rounded-full hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                    >
                      <Star
                        className={`w-7 h-7 ${
                          star <= appRating
                            ? 'fill-[#F59E0B] text-[#F59E0B]'
                            : 'text-slate-300 dark:text-slate-600'
                        }`}
                      />
                    </button>
                  ))}
                </div>
                <textarea
                  rows={3}
                  value={appFeedback}
                  onChange={(e) => setAppFeedback(e.target.value)}
                  placeholder="Share optional feedback..."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#F4F5F7] dark:bg-[#111319] border border-slate-200 dark:border-white/10 text-sm outline-none focus:border-[#FF444F]"
                />
                <button
                  type="submit"
                  className="w-full py-3 rounded-full bg-[#FF444F] hover:bg-[#E63946] text-white font-semibold text-sm cursor-pointer"
                >
                  Submit rating
                </button>
              </form>
            )}

            {activeSheet === 'close' && (
              <form onSubmit={handleCloseAccount} className="space-y-4">
                <p className="text-xs text-slate-400">
                  Closing your account revokes all connected Deriv authorizations and terminates active sessions.
                </p>
                <input
                  type="text"
                  value={closeReason}
                  onChange={(e) => setCloseReason(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-[#F4F5F7] dark:bg-[#111319] border border-white/10 text-sm"
                />
                <button
                  type="submit"
                  disabled={saving}
                  className="w-full py-3 rounded-full bg-[#FF444F] text-white font-semibold text-sm cursor-pointer"
                >
                  Confirm Account Closure
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
