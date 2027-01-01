import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, CheckCheck } from 'lucide-react';
import type { Mt5JournalLog, Mt5Message } from './mt5-types';
import { mt5ApiFetch } from './mt5-utils';

interface Mt5MessagesViewProps {
  accountRef: string;
  onUnreadChange: (count: number) => void;
}

export const Mt5MessagesView: React.FC<Mt5MessagesViewProps> = ({ accountRef, onUnreadChange }) => {
  const [subTab, setSubTab] = useState<'mailbox' | 'journal'>('mailbox');
  const [messages, setMessages] = useState<Mt5Message[]>([]);
  const [journal, setJournal] = useState<Mt5JournalLog[]>([]);
  const [selectedMsg, setSelectedMsg] = useState<Mt5Message | null>(null);
  const [loading, setLoading] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [mRes, jRes] = await Promise.all([
        mt5ApiFetch<{ ok: boolean; unreadCount: number; messages: Mt5Message[] }>('/api/mt5/messages'),
        mt5ApiFetch<{ ok: boolean; logs: Mt5JournalLog[] }>('/api/mt5/journal'),
      ]);
      setMessages(mRes.messages || []);
      onUnreadChange(Number(mRes.unreadCount || 0));
      setJournal(jRes.logs || []);
    } catch {
      // keep existing state
    } finally {
      setLoading(false);
    }
  }, [accountRef, onUnreadChange]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleOpenMessage = async (msg: Mt5Message) => {
    setSelectedMsg(msg);
    if (!msg.is_read) {
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, is_read: true } : m)));
      onUnreadChange(Math.max(0, messages.filter((m) => !m.is_read && m.id !== msg.id).length));
      await mt5ApiFetch(`/api/mt5/messages/${msg.id}/read`, { method: 'POST' }).catch(() => {});
    }
  };

  const fmtTime = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toISOString().replace('T', ' ').slice(0, 19);
  };

  return (
    <div className="flex flex-col h-full bg-[#0B0E11] text-[#E6E9EF]">
      <div className="px-3 border-b border-[#1E242E] bg-[#131722] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setSubTab('mailbox')}
            className={`px-3 py-2.5 text-xs font-bold border-b-2 cursor-pointer ${
              subTab === 'mailbox' ? 'border-[#2962FF] text-white' : 'border-transparent text-[#7F8A9C]'
            }`}
          >
            Mailbox ({messages.filter((m) => !m.is_read).length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('journal')}
            className={`px-3 py-2.5 text-xs font-bold border-b-2 cursor-pointer ${
              subTab === 'journal' ? 'border-[#2962FF] text-white' : 'border-transparent text-[#7F8A9C]'
            }`}
          >
            Journal ({journal.length})
          </button>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          className="p-1.5 text-[#9AA4B2] hover:text-white cursor-pointer"
          aria-label="Refresh mailbox and journal"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {subTab === 'mailbox' ? (
        <div className="flex-1 overflow-y-auto grid grid-cols-1 md:grid-cols-12">
          <div className="md:col-span-5 divide-y divide-[#171C24] border-b md:border-b-0 md:border-r border-[#1E242E]">
            {messages.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#6B778C]">No broker messages yet.</div>
            ) : (
              messages.map((msg) => {
                const active = selectedMsg?.id === msg.id;
                return (
                  <button
                    key={msg.id}
                    type="button"
                    onClick={() => void handleOpenMessage(msg)}
                    className={`w-full px-4 py-3 text-left transition-colors cursor-pointer ${
                      active ? 'bg-[#1A2232]' : 'hover:bg-[#131822]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px] text-[#7F8A9C]">
                      <span className="truncate font-semibold">{msg.sender}</span>
                      <span className="tabular-nums shrink-0">{fmtTime(msg.created_at).slice(5, 16)}</span>
                    </div>
                    <p
                      className={`text-xs mt-1 truncate ${
                        msg.is_read ? 'text-[#CBD5E1] font-medium' : 'text-white font-bold'
                      }`}
                    >
                      {!msg.is_read && <span className="inline-block w-1.5 h-1.5 rounded-full bg-[#2962FF] mr-1.5 align-middle" />}
                      {msg.subject}
                    </p>
                  </button>
                );
              })
            )}
          </div>
          <div className="md:col-span-7 p-4">
            {selectedMsg ? (
              <article className="space-y-3">
                <div className="border-b border-[#1E242E] pb-3">
                  <div className="flex items-center justify-between gap-2 text-[11px] text-[#7F8A9C]">
                    <span>{selectedMsg.sender} · {selectedMsg.category}</span>
                    <span className="flex items-center gap-1 text-[#10B981]">
                      <CheckCheck className="w-3.5 h-3.5" /> Read
                    </span>
                  </div>
                  <h3 className="text-sm font-bold text-white mt-1">{selectedMsg.subject}</h3>
                  <p className="text-[11px] text-[#6B778C] tabular-nums mt-0.5">{fmtTime(selectedMsg.created_at)}</p>
                </div>
                <p className="text-xs text-[#CBD5E1] whitespace-pre-wrap leading-relaxed">{selectedMsg.body}</p>
              </article>
            ) : (
              <div className="h-full min-h-40 flex items-center justify-center text-xs text-[#6B778C]">
                Select a notice to read its details.
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto divide-y divide-[#171C24] font-mono text-[11px]">
          {journal.length === 0 ? (
            <div className="p-8 text-center font-sans text-xs text-[#6B778C]">No diagnostic journal entries yet.</div>
          ) : (
            journal.map((entry) => (
              <div key={entry.id} className="px-3 py-2 flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-3">
                <span className="text-[#6B778C] tabular-nums shrink-0">{fmtTime(entry.created_at)}</span>
                <span
                  className={`uppercase font-bold shrink-0 w-12 ${
                    entry.level === 'error'
                      ? 'text-[#EF4444]'
                      : entry.level === 'warn'
                        ? 'text-[#F59E0B]'
                        : 'text-[#10B981]'
                  }`}
                >
                  {entry.level}
                </span>
                <span className="text-[#60A5FA] shrink-0 w-16 truncate">{entry.source}</span>
                <span className="text-[#E6E9EF] break-words flex-1">{entry.message}</span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
};
