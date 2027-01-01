import React, { useState } from 'react';
import { Menu, Plus, QrCode, Bell, X, LogOut, Check, Shield } from 'lucide-react';
import type { TerminalAccount } from '../types';

interface Props {
  accounts: TerminalAccount[];
  activeAccount: TerminalAccount | null;
  onOpenMenu: () => void;
  onSelectAccount: (account: TerminalAccount) => void;
  onOpenLogin: () => void;
  onToggleNotifications: (accountId: number, enabled: boolean) => void;
  onEnsureDemo: () => void;
  onLogout: () => void;
}

// Deterministic simple SVG QR matrix generator for account info display (real SVG, zero external deps)
function generateQrModules(text: string): boolean[][] {
  const size = 21;
  const grid: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));
  const drawFinder = (r: number, c: number) => {
    for (let i = 0; i < 7; i++) {
      for (let j = 0; j < 7; j++) {
        const border = i === 0 || i === 6 || j === 0 || j === 6;
        const inner = i >= 2 && i <= 4 && j >= 2 && j <= 4;
        grid[r + i][c + j] = border || inner;
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const inFinder = (r < 8 && c < 8) || (r < 8 && c >= size - 8) || (r >= size - 8 && c < 8);
      if (inFinder) continue;
      hash = Math.imul(hash ^ (r * 31 + c * 17), 16777619);
      grid[r][c] = (hash & 1) === 1;
    }
  }
  return grid;
}

export const AccountManagementScreen: React.FC<Props> = ({
  accounts,
  activeAccount,
  onOpenMenu,
  onSelectAccount,
  onOpenLogin,
  onToggleNotifications,
  onEnsureDemo,
  onLogout,
}) => {
  const [qrOpen, setQrOpen] = useState(false);
  const [notifPromptOpen, setNotifPromptOpen] = useState(false);
  const [actionAccount, setActionAccount] = useState<TerminalAccount | null>(null);
  const [propertiesAccount, setPropertiesAccount] = useState<TerminalAccount | null>(null);

  const otherAccounts = accounts.filter((a) => a.id !== activeAccount?.id);
  const qrPayload = activeAccount
    ? `deriv-mt5://account?login=${activeAccount.accountNumber}&server=${activeAccount.serverName}&broker=DerivSVG`
    : 'deriv-mt5://account';
  const qrGrid = generateQrModules(qrPayload);

  return (
    <div className="h-full bg-[#000000] text-white flex flex-col">
      <header className="h-14 bg-[#0B0D12] border-b border-[#1A1F2B] px-3 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onOpenMenu}
            className="p-2 text-slate-300 hover:text-white cursor-pointer"
            aria-label="Open menu"
          >
            <Menu className="w-5 h-5" />
          </button>
          <h1 className="text-base font-semibold tracking-tight">Accounts</h1>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onOpenLogin}
            className="p-2 text-slate-300 hover:text-white cursor-pointer"
            title="Login to another account"
          >
            <Plus className="w-5 h-5" />
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-4 py-5 space-y-6">
        {activeAccount && (
          <div className="rounded-xl bg-[#0B0D12] border border-[#1A1F2B] p-5 space-y-4">
            <div className="flex flex-col items-center text-center gap-2">
              <div className="w-14 h-14 rounded-full bg-[#FF444F] flex items-center justify-center shadow-lg shadow-[#FF444F]/20">
                <span className="text-3xl font-black italic text-white leading-none -mt-1">d</span>
              </div>
              <div className="text-base font-bold tracking-wide text-white uppercase">
                {activeAccount.holderName}
              </div>
              <div className="text-xs font-medium text-[#2196F3]">Deriv (SVG) LLC</div>
              <div className="flex items-center gap-2">
                <span className="text-sm terminal-mono text-slate-200">
                  {activeAccount.accountNumber} — {activeAccount.serverName}
                </span>
                {activeAccount.classification === 'demo' && (
                  <span className="px-2 py-0.5 rounded bg-[#26A69A]/20 text-[#26A69A] text-[10px] font-bold uppercase tracking-wider">
                    Demo
                  </span>
                )}
              </div>
              <div className="text-xs text-slate-400">
                Access Server - {activeAccount.region}, {activeAccount.marginMode}
              </div>
              <div className="text-2xl font-bold terminal-mono text-white pt-1">
                {activeAccount.balance.toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}{' '}
                <span className="text-sm font-medium text-slate-400">{activeAccount.currency}</span>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[#1A1F2B]">
              <button
                type="button"
                onClick={() => setQrOpen(true)}
                className="flex flex-col items-center gap-1.5 py-2.5 rounded-lg hover:bg-[#141925] transition-colors cursor-pointer"
              >
                <QrCode className="w-5 h-5 text-[#2196F3]" />
                <span className="text-[11px] text-slate-300">QR Code</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!activeAccount.notificationsEnabled) {
                    setNotifPromptOpen(true);
                  } else {
                    onToggleNotifications(activeAccount.id, false);
                  }
                }}
                className="flex flex-col items-center gap-1.5 py-2.5 rounded-lg hover:bg-[#141925] transition-colors cursor-pointer"
              >
                <Bell
                  className={`w-5 h-5 ${
                    activeAccount.notificationsEnabled ? 'text-[#26A69A]' : 'text-slate-500'
                  }`}
                />
                <span className="text-[11px] text-slate-300">
                  {activeAccount.notificationsEnabled ? 'Alerts On' : 'Alerts Off'}
                </span>
              </button>
              <button
                type="button"
                onClick={onLogout}
                className="flex flex-col items-center gap-1.5 py-2.5 rounded-lg hover:bg-[#141925] transition-colors cursor-pointer"
              >
                <LogOut className="w-5 h-5 text-[#EF5350]" />
                <span className="text-[11px] text-slate-300">Sign Out</span>
              </button>
            </div>
          </div>
        )}

        <div className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              All Connected Accounts
            </h2>
            <button
              type="button"
              onClick={onEnsureDemo}
              className="text-xs font-medium text-[#2196F3] hover:underline cursor-pointer"
            >
              + Ensure Demo
            </button>
          </div>
          <div className="space-y-2">
            {accounts.map((acc) => {
              const isSelected = acc.id === activeAccount?.id;
              return (
                <button
                  key={acc.id}
                  type="button"
                  onClick={() => {
                    if (isSelected) {
                      setPropertiesAccount(acc);
                    } else {
                      setActionAccount(acc);
                    }
                  }}
                  className={`w-full p-3.5 rounded-xl border text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-[#0E1624] border-[#2196F3]/60'
                      : 'bg-[#0B0D12] border-[#1A1F2B] hover:border-[#2A3347]'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-full bg-[#FF444F] flex items-center justify-center shrink-0">
                      <span className="text-lg font-black italic text-white leading-none -mt-0.5">d</span>
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-white truncate uppercase">
                          {acc.holderName}
                        </span>
                        {acc.classification === 'demo' && (
                          <span className="px-1.5 py-0.5 rounded bg-[#26A69A]/20 text-[#26A69A] text-[10px] font-bold uppercase">
                            Demo
                          </span>
                        )}
                      </div>
                      <div className="text-xs terminal-mono text-slate-400 truncate">
                        {acc.accountNumber} — {acc.serverName}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Deriv (SVG) LLC · 1:{acc.leverage} · {acc.marginMode}
                      </div>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-sm font-semibold terminal-mono text-white">
                      {acc.balance.toLocaleString(undefined, {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}{' '}
                      <span className="text-[10px] text-slate-400">{acc.currency}</span>
                    </div>
                    {isSelected && (
                      <div className="inline-flex items-center gap-1 text-[10px] text-[#2196F3] font-semibold mt-0.5">
                        <Check className="w-3 h-3" /> Active
                      </div>
                    )}
                  </div>
                </button>
              );
            })}
            {otherAccounts.length === 0 && accounts.length === 1 && (
              <p className="text-xs text-slate-500 px-1 pt-1">
                Tap + above to connect another account number on Deriv (SVG) LLC.
              </p>
            )}
          </div>
        </div>

        <div className="rounded-xl bg-[#0B0D12] border border-[#1A1F2B] p-3.5 flex items-center gap-3 text-xs text-slate-400">
          <Shield className="w-4 h-4 text-[#26A69A] shrink-0" />
          <span>Connected directly to Deriv (SVG) LLC · All account balances are strictly isolated per user.</span>
        </div>
      </div>

      {qrOpen && activeAccount && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          onClick={() => setQrOpen(false)}
        >
          <div
            className="w-full max-w-xs rounded-2xl bg-[#0B0D12] border border-[#1A1F2B] p-5 space-y-4 text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-white">Account QR Code</span>
              <button
                type="button"
                onClick={() => setQrOpen(false)}
                className="p-1 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="inline-block p-3 bg-white rounded-xl">
              <svg viewBox={`0 0 ${qrGrid.length} ${qrGrid.length}`} className="w-44 h-44" shapeRendering="crispEdges">
                {qrGrid.map((row, r) =>
                  row.map((on, c) =>
                    on ? <rect key={`${r}-${c}`} x={c} y={r} width={1} height={1} fill="#000000" /> : null
                  )
                )}
              </svg>
            </div>
            <div className="space-y-0.5">
              <div className="text-xs font-semibold text-white">{activeAccount.holderName}</div>
              <div className="text-xs terminal-mono text-slate-400">
                {activeAccount.accountNumber} — {activeAccount.serverName}
              </div>
              <div className="text-[11px] text-[#2196F3]">Deriv (SVG) LLC</div>
            </div>
          </div>
        </div>
      )}
      {/* Trade Notifications Confirmation Modal (181734) */}
      {notifPromptOpen && activeAccount && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          onClick={() => setNotifPromptOpen(false)}
        >
          <div
            className="w-full max-w-xs rounded-2xl bg-[#1A1F29] border border-[#2A3242] p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h3 className="text-[15px] font-bold text-white">Trade notifications</h3>
              <p className="text-xs text-slate-300 leading-relaxed">
                Receive instant push notifications when orders are executed, modified, or closed on account{' '}
                <span className="terminal-mono text-white">{activeAccount.accountNumber}</span>.
              </p>
            </div>
            <div className="flex items-center justify-end gap-3 pt-1">
              <button
                type="button"
                onClick={() => setNotifPromptOpen(false)}
                className="px-3 py-1.5 text-xs font-bold uppercase text-slate-400 hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  onToggleNotifications(activeAccount.id, true);
                  setNotifPromptOpen(false);
                }}
                className="px-3 py-1.5 text-xs font-bold uppercase text-[#2196F3] hover:bg-[#2196F3]/10 rounded-lg cursor-pointer"
              >
                Enable
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Inactive Account Action Sheet (181721) */}
      {actionAccount && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setActionAccount(null)}
        >
          <div
            className="w-full sm:max-w-xs rounded-t-3xl sm:rounded-2xl bg-[#1C1F26] border border-[#2A303C] px-5 pt-3 pb-6 space-y-1.5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 rounded-full bg-slate-500/70 mx-auto mb-2" />
            <div className="pb-2 border-b border-[#2A303C]">
              <div className="text-sm font-bold text-white truncate">{actionAccount.holderName}</div>
              <div className="text-xs terminal-mono text-slate-400">
                {actionAccount.accountNumber} — {actionAccount.serverName}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                const target = actionAccount;
                setActionAccount(null);
                onSelectAccount(target);
              }}
              className="w-full py-3 px-2 rounded-xl text-left text-[14px] font-medium text-[#2196F3] hover:bg-white/[0.05] cursor-pointer"
            >
              Login
            </button>
            <button
              type="button"
              onClick={() => {
                const target = actionAccount;
                setActionAccount(null);
                setPropertiesAccount(target);
              }}
              className="w-full py-3 px-2 rounded-xl text-left text-[14px] font-medium text-white hover:bg-white/[0.05] cursor-pointer"
            >
              Properties
            </button>
          </div>
        </div>
      )}

      {/* Account Properties Modal (181725) */}
      {propertiesAccount && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          onClick={() => setPropertiesAccount(null)}
        >
          <div
            className="w-full max-w-xs rounded-2xl bg-[#0B0D12] border border-[#1A1F2B] p-5 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#1A1F2B] pb-2">
              <span className="text-sm font-bold text-white">Account Properties</span>
              <button
                type="button"
                onClick={() => setPropertiesAccount(null)}
                className="p-1 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {[
              ['Login', propertiesAccount.accountNumber],
              ['Server', propertiesAccount.serverName],
              ['Company', 'Deriv (SVG) LLC'],
              ['Type', propertiesAccount.classification === 'demo' ? 'Demo' : 'Real'],
              ['Leverage', `1:${propertiesAccount.leverage}`],
              ['Margin Mode', propertiesAccount.marginMode],
              ['Currency', propertiesAccount.currency],
              ['Region', propertiesAccount.region],
            ].map(([k, v]) => (
              <div key={k} className="flex items-center justify-between text-xs border-b border-[#141821] pb-1.5 last:border-0">
                <span className="text-slate-400">{k}</span>
                <span className="terminal-mono font-semibold text-white">{v}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
