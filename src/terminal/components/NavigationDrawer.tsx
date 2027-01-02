import React from 'react';
import {
  TrendingUp,
  Newspaper,
  Mail,
  BookOpen,
  Settings,
  Calendar,
  Users,
  Send,
  HelpCircle,
  Info,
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
    { label: 'Economic calendar', view: 'calendar', icon: Calendar },
    { label: 'Traders Community', view: 'messages', icon: Users },
    { label: 'MQL5 Algo Trading', view: 'algo', icon: Send },
    { label: 'User guide', view: 'guide', icon: HelpCircle },
    { label: 'About', view: 'about', icon: Info },
  ];

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex" onClick={onClose}>
      <aside
        className="w-[290px] max-w-[82vw] h-full bg-[#000000] border-r border-[#1A1D24] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header matching Screenshot 223029 */}
        <div className="px-5 pt-7 pb-5 border-b border-[#181B22] flex flex-col gap-3">
          <div className="flex items-start gap-3.5">
            <div className="w-[44px] h-[44px] rounded-full bg-[#FF444F] flex items-center justify-center shrink-0">
              <span className="text-[26px] font-black italic text-white leading-none -mt-0.5">d</span>
            </div>
            {activeAccount ? (
              <div className="min-w-0 flex-1 pt-0.5">
                <div className="text-[14px] font-bold text-white uppercase truncate leading-tight">
                  {activeAccount.holderName}
                </div>
                <div className="text-[12.5px] terminal-mono text-[#9BA3B0] truncate mt-0.5">
                  {activeAccount.accountNumber} - {activeAccount.serverName}
                </div>
              </div>
            ) : null}
          </div>

          <div className="pl-[58px]">
            {activeAccount ? (
              <button
                type="button"
                onClick={() => {
                  onNavigate('accounts');
                  onClose();
                }}
                className="text-[13.5px] font-medium text-[#2997FF] hover:underline cursor-pointer"
              >
                Manage accounts
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  onNavigate('login');
                  onClose();
                }}
                className="text-[13.5px] font-medium text-[#2997FF] hover:underline cursor-pointer"
              >
                Sign in to an account
              </button>
            )}
          </div>
        </div>

        {/* Navigation Links matching Screenshot 223029 exact order & badges */}
        <nav className="flex-1 overflow-y-auto py-2">
          {items.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.label}
                type="button"
                onClick={() => {
                  onNavigate(item.view);
                  onClose();
                }}
                className="w-full px-5 py-[13px] flex items-center justify-between text-[14.5px] font-medium text-white hover:bg-white/[0.05] transition-colors cursor-pointer"
              >
                <span className="flex items-center gap-5">
                  <Icon className="w-[20px] h-[20px] text-[#E5E7EB]" strokeWidth={1.8} />
                  <span>{item.label}</span>
                  {item.view === 'calendar' && (
                    <span className="px-2 py-[2px] rounded-full border border-[#2997FF] text-[#2997FF] text-[10px] font-semibold leading-none -ml-2">
                      Ads
                    </span>
                  )}
                </span>
                {item.badge && item.badge > 0 ? (
                  <span className="min-w-[20px] h-[20px] px-1.5 rounded-full bg-[#E53935] text-white text-[11px] font-bold flex items-center justify-center leading-none">
                    {item.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>
      </aside>
    </div>
  );
};
