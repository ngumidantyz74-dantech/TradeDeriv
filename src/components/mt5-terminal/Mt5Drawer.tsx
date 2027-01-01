import React from 'react';
import {
  X,
  BarChart2,
  CandlestickChart,
  Briefcase,
  History,
  Mail,
  Plus,
  LogOut,
  Check,
  ExternalLink,
  RefreshCw,
} from 'lucide-react';
import type { Mt5Account, Mt5Tab, Mt5User } from './mt5-types';
import { formatMoney, getMainAppReturnUrl } from './mt5-utils';

interface Mt5DrawerProps {
  open: boolean;
  onClose: () => void;
  user: Mt5User;
  activeAccount: Mt5Account;
  accounts: Mt5Account[];
  unreadCount: number;
  activeTab: Mt5Tab;
  onSelectTab: (tab: Mt5Tab) => void;
  onSwitchAccount: (accountRef: string) => void;
  onEnsureDemo: () => void;
  onAddAccount: () => void;
  onLogout: () => void;
  switchingRef?: string | null;
}

export const Mt5Drawer: React.FC<Mt5DrawerProps> = ({
  open,
  onClose,
  user,
  activeAccount,
  accounts,
  unreadCount,
  activeTab,
  onSelectTab,
  onSwitchAccount,
  onEnsureDemo,
  onAddAccount,
  onLogout,
  switchingRef = null,
}) => {
  if (!open) return null;

  const hasDemo = accounts.some((a) => a.isVirtual);
  const holderName = String(user.fullName || user.email || 'TRADER').toUpperCase();

  const navRows: Array<{ id: Mt5Tab; label: string; icon: React.ComponentType<any>; badge?: number }> = [
    { id: 'quotes', label: 'Quotes', icon: BarChart2 },
    { id: 'charts', label: 'Charts', icon: CandlestickChart },
    { id: 'trade', label: 'Trade', icon: Briefcase },
    { id: 'history', label: 'History', icon: History },
    { id: 'messages', label: 'Messages & Journal', icon: Mail, badge: unreadCount },
  ];

  return (
    <div className="fixed inset-0 z-50 flex">
      <div className="fixed inset-0 bg-black/65" onClick={onClose} aria-hidden="true" />
      <aside className="relative z-10 w-[300px] max-w-[85vw] h-full bg-[#131722] border-r border-[#1E242E] flex flex-col text-[#E6E9EF]">
        {/* Account Header */}
        <div className="p-4 border-b border-[#1E242E] space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-11 h-11 rounded bg-[#FF444F] text-white font-display font-black text-2xl flex items-center justify-center leading-none shrink-0">
                d
              </div>
              <div className="min-w-0">
                <p className="text-xs font-bold text-white tracking-wide truncate">{holderName}</p>
                <p className="text-[11px] text-[#9AA4B2] truncate mt-0.5">
                  {activeAccount.mt5BrokerName || 'Deriv (SVG) LLC'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1 text-[#7F8A9C] hover:text-white cursor-pointer"
              aria-label="Close menu"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="bg-[#0B0E11] border border-[#1E242E] rounded p-3 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-white tabular-nums truncate">
                {activeAccount.mt5Login || activeAccount.metat5AccountRef} — {activeAccount.mt5Server}
              </span>
              <span
                className={`text-[10px] font-bold uppercase shrink-0 ${
                  activeAccount.isVirtual ? 'text-[#10B981]' : 'text-[#F59E0B]'
                }`}
              >
                {activeAccount.isVirtual ? 'Demo' : 'Real'}
              </span>
            </div>
            <p className="text-[11px] text-[#7F8A9C]">
              {activeAccount.mt5AccessServer || 'Access Server'} · 1:{activeAccount.leverage}
            </p>
            <p className="text-base font-bold text-white tabular-nums pt-1">
              {formatMoney(activeAccount.balance)} {activeAccount.currency || 'USD'}
            </p>
          </div>
        </div>

        {/* Navigation + Own Accounts */}
        <div className="flex-1 overflow-y-auto py-2">
          <div className="px-2 pb-2 border-b border-[#1E242E] space-y-0.5">
            {navRows.map((row) => {
              const Icon = row.icon;
              const active = activeTab === row.id;
              return (
                <button
                  key={row.id}
                  type="button"
                  onClick={() => {
                    onSelectTab(row.id);
                    onClose();
                  }}
                  className={`w-full px-3 py-2.5 rounded flex items-center justify-between text-xs font-medium cursor-pointer transition-colors ${
                    active ? 'bg-[#1E2636] text-white' : 'text-[#9AA4B2] hover:bg-[#171C27] hover:text-white'
                  }`}
                >
                  <span className="flex items-center gap-3">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{row.label}</span>
                  </span>
                  {row.badge && row.badge > 0 ? (
                    <span className="text-[11px] font-bold text-[#FF444F] tabular-nums">{row.badge}</span>
                  ) : null}
                </button>
              );
            })}
          </div>

          <div className="px-4 pt-3 pb-1.5 flex items-center justify-between">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-[#6B778C]">
              Manage Accounts
            </span>
            <span className="text-[10px] text-[#6B778C] tabular-nums">{accounts.length}</span>
          </div>

          <div className="px-2 space-y-1">
            {accounts.map((acct) => {
              const isCurrent = acct.metat5AccountRef === activeAccount.metat5AccountRef;
              const isSwitching = switchingRef === acct.metat5AccountRef;
              return (
                <button
                  key={acct.metat5AccountRef}
                  type="button"
                  disabled={isSwitching || acct.status === 'closed'}
                  onClick={() => {
                    if (!isCurrent) onSwitchAccount(acct.metat5AccountRef);
                    onClose();
                  }}
                  className={`w-full px-3 py-2.5 rounded border text-left transition-colors cursor-pointer ${
                    isCurrent
                      ? 'bg-[#1A2232] border-[#2962FF]/50'
                      : 'bg-transparent border-transparent hover:bg-[#171C27]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-white truncate tabular-nums">
                      {acct.mt5Login || acct.metat5AccountRef}
                    </span>
                    <span className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`text-[10px] font-bold uppercase ${
                          acct.isVirtual ? 'text-[#10B981]' : 'text-[#F59E0B]'
                        }`}
                      >
                        {acct.isVirtual ? 'Demo' : 'Real'}
                      </span>
                      {isSwitching ? (
                        <RefreshCw className="w-3.5 h-3.5 text-[#2962FF] animate-spin" />
                      ) : isCurrent ? (
                        <Check className="w-3.5 h-3.5 text-[#2962FF]" />
                      ) : null}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 mt-0.5 text-[11px] text-[#7F8A9C]">
                    <span className="truncate">{acct.mt5Server}</span>
                    <span className="tabular-nums shrink-0">
                      {formatMoney(acct.balance)} {acct.currency}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="px-2 pt-3 space-y-1">
            {!hasDemo && (
              <button
                type="button"
                onClick={() => {
                  onEnsureDemo();
                  onClose();
                }}
                className="w-full px-3 py-2 rounded text-xs font-medium text-[#34D399] hover:bg-[#171C27] flex items-center gap-2.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Open Deriv-Demo Account
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                onAddAccount();
                onClose();
              }}
              className="w-full px-3 py-2 rounded text-xs font-medium text-[#60A5FA] hover:bg-[#171C27] flex items-center gap-2.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Login to Another Account
            </button>
          </div>
        </div>

        <div className="p-3 border-t border-[#1E242E] space-y-1.5">
          <a
            href={getMainAppReturnUrl()}
            className="w-full px-3 py-2 rounded text-xs font-medium text-[#9AA4B2] hover:text-white hover:bg-[#171C27] flex items-center justify-between"
          >
            <span>Return to TradeDeriv</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
          <button
            type="button"
            onClick={onLogout}
            className="w-full px-3 py-2 rounded text-xs font-medium text-[#F87171] hover:bg-[#EF4444]/10 flex items-center gap-2 cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            Sign Out of MT5
          </button>
        </div>
      </aside>
    </div>
  );
};
