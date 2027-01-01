import React from 'react';
import {
  TrendingUp,
  Newspaper,
  Mail,
  BookOpen,
  Settings,
  Calendar,
  Award,
  Info,
  HelpCircle,
  MessageSquare,
  Send,
  X,
} from 'lucide-react';
import type { TerminalAccount, TerminalView } from '../types';

interface Props {
  open: boolean;
  activeAccount: TerminalAccount | null;
  unreadMailbox: number;
  onClose: () => void;
  onNavigate: (view: TerminalView) => void;
}

export const NavigationDrawer: React.FC<Props> = ({
  open,
  activeAccount,
  unreadMailbox,
  onClose,
  onNavigate,
}) => {
  if (!open) return null;

  const items: Array<{ label: string; view: TerminalView; icon: React.ComponentType<any>; badge?: number }> = [
    { label: 'Trade', view: 'trade', icon: TrendingUp },
    { label: 'News', view: 'news', icon: Newspaper },
    { label: 'Mailbox', view: 'mailbox', icon: Mail, badge: unreadMailbox },
    { label: 'Journal', view: 'journal', icon: BookOpen },
    { label: 'Settings', view: 'settings', icon: Settings },
    { label: 'Economic Calendar', view: 'calendar', icon: Calendar },
    { label: 'Messages', view: 'messages', icon: MessageSquare },
    { label: 'MQL5 Algo Trading', view: 'algo', icon: Send },
    { label: 'Certificates', view: 'certificates', icon: Award },
    { label: 'User Guide', view: 'guide', icon: HelpCircle },
    { label: 'About', view: 'about', icon: Info },
  ];

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex" onClick={onClose}>
      <aside
        className="w-[275px] max-w-[82vw] h-full bg-[#0B0D12] border-r border-[#1A1F2B] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header with active account */}
        <div className="relative overflow-hidden p-4 border-b border-[#1A1F2B] space-y-3">
          {activeAccount?.classification === 'demo' && (
            <div className="pointer-events-none absolute top-[14px] -right-[28px] w-[100px] rotate-45 bg-[#29B31E] text-white text-[10px] font-bold tracking-wide text-center py-0.5 shadow">
              Demo
            </div>
          )}
          <div className="flex items-start justify-between">
            <div className="w-11 h-11 rounded-full bg-[#FF444F] flex items-center justify-center">
              <span className="text-2xl font-black italic text-white leading-none -mt-0.5">d</span>
            </div>
            <button type="button" onClick={onClose} className="p-1 text-slate-400 hover:text-white cursor-pointer relative z-10">
              <X className="w-4 h-4" />
            </button>
          </div>
          {activeAccount ? (
            <div className="space-y-0.5">
              <div className="text-sm font-bold text-white uppercase truncate">{activeAccount.holderName}</div>
              <div className="text-xs terminal-mono text-slate-400 truncate">
                {activeAccount.accountNumber} — {activeAccount.serverName}
              </div>
              <div className="text-[11px] text-[#2196F3] font-medium">Deriv (SVG) LLC</div>
              <button
                type="button"
                onClick={() => {
                  onNavigate('accounts');
                  onClose();
                }}
                className="text-xs font-semibold text-[#2196F3] hover:underline pt-1 cursor-pointer"
              >
                Manage accounts
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                onNavigate('login');
                onClose();
              }}
              className="text-xs font-semibold text-[#2196F3] hover:underline cursor-pointer"
            >
              Sign in to an account
            </button>
          )}
        </div>

        {/* Navigation Links */}
        <nav className="flex-1 overflow-y-auto py-2">
          {items.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.view}
                type="button"
                onClick={() => {
                  onNavigate(item.view);
                  onClose();
                }}
                className="w-full px-4 py-3 flex items-center justify-between text-sm text-slate-200 hover:bg-[#141925] transition-colors cursor-pointer"
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="w-4 h-4 text-slate-400" />
                  <span>{item.label}</span>
                  {item.view === 'calendar' && (
                    <span className="px-1.5 py-0.5 rounded-full border border-[#2196F3]/80 text-[#2196F3] text-[9px] font-bold leading-none">
                      Ads
                    </span>
                  )}
                </span>
                {item.badge && item.badge > 0 ? (
                  <span className="px-1.5 py-0.5 rounded-full bg-[#EF5350] text-white text-[10px] font-bold">
                    {item.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-[#1A1F2B] text-[10px] text-slate-500 text-center">
          Deriv (SVG) LLC · Terminal v5.0
        </div>
      </aside>
    </div>
  );
};
