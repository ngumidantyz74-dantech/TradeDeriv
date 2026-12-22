import React, { useState } from 'react';
import { Trash2, X } from 'lucide-react';

interface BulkDeleteBarProps {
  selectedCount: number;
  label?: string;
  busy?: boolean;
  onConfirmDelete: () => void | Promise<void>;
  onClear: () => void;
}

export const BulkDeleteBar: React.FC<BulkDeleteBarProps> = ({
  selectedCount,
  label = 'record',
  busy = false,
  onConfirmDelete,
  onClear,
}) => {
  const [confirming, setConfirming] = useState(false);

  if (selectedCount <= 0) return null;

  const noun = `${selectedCount} ${label}${selectedCount === 1 ? '' : 's'}`;

  return (
    <div className="px-3.5 py-2 rounded-xl bg-rose-50 border border-rose-200 dark:bg-[#FF444F]/15 dark:border-[#FF444F]/40 flex flex-wrap items-center justify-between gap-2 text-xs">
      <div className="flex items-center gap-2 font-semibold text-rose-800 dark:text-[#FF6B74]">
        <span>{noun} selected for permanent database deletion</span>
      </div>
      <div className="flex items-center gap-2">
        {confirming ? (
          <>
            <span className="text-[11px] font-bold text-[#FF444F]">Cannot be undone. Delete now?</span>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                await onConfirmDelete();
                setConfirming(false);
              }}
              className="px-3 py-1 rounded-lg bg-[#FF444F] hover:bg-[#E63946] text-white font-bold cursor-pointer disabled:opacity-60"
            >
              {busy ? 'Deleting...' : `Confirm Delete (${selectedCount})`}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirming(false)}
              className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#0F131A] border border-slate-200 dark:border-[#262C3A] text-slate-600 dark:text-slate-300 font-semibold cursor-pointer"
            >
              Cancel
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => setConfirming(true)}
            className="px-3 py-1 rounded-lg bg-[#FF444F] hover:bg-[#E63946] text-white font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Bulk Delete ({selectedCount})
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            setConfirming(false);
            onClear();
          }}
          className="p-1 text-slate-500 hover:text-slate-700 dark:text-slate-300 cursor-pointer"
          title="Clear selection"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
