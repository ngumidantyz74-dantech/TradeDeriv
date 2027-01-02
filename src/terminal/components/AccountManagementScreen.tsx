import React, { useState } from 'react';
import { Menu, Plus, QrCode, Bell, X, LogOut, MoreVertical, Info, BadgeCheck } from 'lucide-react';
import type { TerminalAccount } from '../types';

function formatSpaceAmount(val: number): string {
  const fixed = Number(val || 0).toFixed(2);
  const [intPart, fracPart] = fixed.split('.');
  const spaced = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${spaced}.${fracPart}`;
}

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
  const [menuOpen, setMenuOpen] = useState(false);

  const otherAccounts = accounts.filter((a) => a.id !== activeAccount?.id);
  const qrPayload = activeAccount
    ? `deriv-mt5://account?login=${activeAccount.accountNumber}&server=${activeAccount.serverName}&broker=DerivSVG`
    : 'deriv-mt5://account';
  const qrGrid = generateQrModules(qrPayload);

  return (
    <div className="h-full bg-[#000000] text-white flex flex-col">
      <header className="h-14 bg-[#000000] px-2 flex items-center justify-between shrink-0 relative">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenMenu}
            className="p-2 text-white hover:text-slate-200 cursor-pointer"
            aria-label="Open menu"
          >
            <Menu className="w-5 h-5" />
          </button>
          <h1 className="text-[19px] font-semibold tracking-tight text-white">Accounts</h1>
        </div>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => {
              if (activeAccount) setPropertiesAccount(activeAccount);
            }}
            className="p-2 text-white hover:text-slate-200 cursor-pointer"
            title="Account certificates"
          >
            <BadgeCheck className="w-5 h-5" strokeWidth={1.8} />
          </button>
          <button
            type="button"
            onClick={onOpenLogin}
            className="p-2 text-white hover:text-slate-200 cursor-pointer"
            title="Login to another account"
          >
            <Plus className="w-6 h-6" strokeWidth={1.8} />
          </button>
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            className="p-2 text-white hover:text-slate-200 cursor-pointer"
            title="More options"
            aria-label="More account options"
          >
            <MoreVertical className="w-5 h-5" />
          </button>
        </div>

        {menuOpen && (
          <div className="absolute right-2 top-12 z-40 w-48 rounded-xl bg-[#1C1C1E] border border-[#2C2C30] shadow-2xl overflow-hidden py-1">
            {activeAccount && (
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setQrOpen(true);
                }}
                className="w-full px-4 py-2.5 text-left text-[13px] text-white hover:bg-white/[0.06] flex items-center gap-2.5 cursor-pointer"
              >
                <QrCode className="w-4 h-4 text-[#2997FF]" /> QR Code
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onEnsureDemo();
              }}
              className="w-full px-4 py-2.5 text-left text-[13px] text-white hover:bg-white/[0.06] flex items-center gap-2.5 cursor-pointer"
            >
              <Plus className="w-4 h-4 text-[#29C27B]" /> Ensure Demo
            </button>
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onLogout();
              }}
              className="w-full px-4 py-2.5 text-left text-[13px] text-[#F24957] hover:bg-white/[0.06] flex items-center gap-2.5 cursor-pointer"
            >
              <LogOut className="w-4 h-4" /> Sign Out
            </button>
          </div>
        )}
      </header>

      <div className="flex-1 overflow-y-auto px-3 py-2 space-y-2.5">
        {activeAccount && (
          <div className="relative rounded-2xl bg-[#1C1E22] px-5 pt-5 pb-4">
            <div className="flex flex-col items-center text-center gap-1.5">
              <div className="w-[52px] h-[52px] rounded-full bg-[#FF444F] flex items-center justify-center mb-1">
                <span className="text-[30px] font-black italic text-white leading-none -mt-1">d</span>
              </div>
              <div className="text-[15px] font-bold tracking-wide text-white uppercase">
                {activeAccount.holderName}
              </div>
              <div className="text-[12px] font-medium text-[#2997FF]">Deriv (SVG) LLC</div>
              <div className="flex items-center gap-1.5 mt-1">
                <span className="text-[12.5px] terminal-mono text-[#9BA3B0]">
                  {activeAccount.accountNumber} — {activeAccount.serverName}
                </span>
                <button
                  type="button"
                  onClick={() => setPropertiesAccount(activeAccount)}
                  className="text-[#9BA3B0] hover:text-white cursor-pointer"
                  aria-label="Account properties"
                >
                  <Info className="w-4 h-4" strokeWidth={1.6} />
                </button>
              </div>
              <div className="text-[12.5px] text-[#9BA3B0]">
                Access Server - {activeAccount.region || 'Singapore'}, {activeAccount.marginMode === 'Hedging' ? 'Hedge' : activeAccount.marginMode}
              </div>
              <div className="text-[22px] font-semibold terminal-mono text-white pt-1.5">
                {formatSpaceAmount(activeAccount.balance)}{' '}
                <span className="text-[13px] font-normal text-[#9BA3B0]">{activeAccount.currency}</span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setQrOpen(true)}
              aria-label="Account QR Code"
              className="absolute bottom-3.5 left-4 p-1.5 text-white/85 hover:text-[#2997FF] cursor-pointer"
            >
              <QrCode className="w-5 h-5" strokeWidth={1.8} />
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
              aria-label="Toggle alerts"
              className="absolute bottom-3.5 right-4 p-1.5 text-white hover:text-[#2997FF] cursor-pointer"
            >
              <Bell
                className={`w-5 h-5 ${activeAccount.notificationsEnabled ? 'text-white' : 'text-[#9BA3B0]'}`}
                strokeWidth={1.8}
              />
            </button>
          </div>
        )}

        <div className="space-y-2.5">
          {otherAccounts.map((acc) => {
            const isDemo = acc.classification === 'demo';
            return (
              <div
                key={acc.id}
                onClick={() => setActionAccount(acc)}
                className="relative rounded-xl bg-[#1C1C1E] px-4 py-3.5 flex items-center justify-between gap-3 cursor-pointer hover:bg-[#242427] transition-colors"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="w-[46px] h-[46px] rounded-full bg-[#FF444F] flex items-center justify-center shrink-0">
                    <span className="text-[26px] font-black italic text-white leading-none -mt-0.5">d</span>
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-[14px] font-bold text-white truncate uppercase">
                      {acc.holderName}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-[12px] terminal-mono text-[#9BA3B0] truncate">
                        {acc.accountNumber} — {acc.serverName}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPropertiesAccount(acc);
                        }}
                        className="text-[#9BA3B0] hover:text-white cursor-pointer shrink-0"
                        aria-label="Account properties"
                      >
                        <Info className="w-3.5 h-3.5" strokeWidth={1.6} />
                      </button>
                    </div>
                    <div className="text-[12px] terminal-mono text-[#9BA3B0]">
                      {formatSpaceAmount(acc.balance)} {acc.currency}, {acc.marginMode}
                    </div>
                  </div>
                </div>

                {isDemo && (
                  <span className="absolute top-2.5 right-3 px-2.5 py-0.5 rounded-full bg-[#103824] text-[#29C27B] text-[10px] font-semibold">
                    Demo
                  </span>
                )}

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setQrOpen(true);
                  }}
                  className="self-end p-1 text-white/80 hover:text-white cursor-pointer shrink-0"
                  aria-label="Account QR Code"
                >
                  <QrCode className="w-4 h-4" />
                </button>
              </div>
            );
          })}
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
