import { AlertTriangle, ShieldCheck } from 'lucide-react';
import { Dialog } from './Dialog';

export interface BulkDeleteDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  selectedCount: number;
  itemLabel: string;
  sampleLabels?: string[];
  protectionNote: string;
  loading?: boolean;
}

export function BulkDeleteDialog({
  open,
  onClose,
  onConfirm,
  title,
  selectedCount,
  itemLabel,
  sampleLabels = [],
  protectionNote,
  loading = false,
}: BulkDeleteDialogProps) {
  const shown = sampleLabels.slice(0, 6);
  const remaining = Math.max(0, selectedCount - shown.length);

  return (
    <Dialog
      open={open}
      onClose={loading ? () => {} : onClose}
      title={title}
      description="Please confirm before deleting selected records."
      maxWidthClass="max-w-md"
    >
      <div className="space-y-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-lg border bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-400 border-rose-200 dark:border-rose-500/30 flex items-center justify-center shrink-0">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div className="space-y-1.5 text-[13.5px] text-slate-700 dark:text-slate-300 leading-relaxed">
            <p>
              You are about to delete{' '}
              <span className="font-bold text-[#1E293B] dark:text-white tabular-nums">
                {selectedCount}
              </span>{' '}
              selected {itemLabel}. Eligible deletions cannot be undone.
            </p>
          </div>
        </div>

        {shown.length > 0 && (
          <div className="rounded-lg border border-slate-200 dark:border-[#223559] bg-slate-50 dark:bg-[#13203B] px-3.5 py-2.5">
            <div className="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-slate-500 dark:text-slate-400 mb-1.5">
              Selected Records
            </div>
            <ul className="space-y-1 text-[12.5px] text-[#1E293B] dark:text-slate-200">
              {shown.map((lbl, idx) => (
                <li key={`${lbl}-${idx}`} className="truncate font-mono text-[12px]">
                  • {lbl}
                </li>
              ))}
              {remaining > 0 && (
                <li className="text-[12px] text-slate-500 dark:text-slate-400 italic">
                  + {remaining} more selected record{remaining === 1 ? '' : 's'}
                </li>
              )}
            </ul>
          </div>
        )}

        <div className="flex items-start gap-2 px-3 py-2.5 rounded-lg bg-blue-50 dark:bg-blue-500/15 border border-blue-200/80 dark:border-blue-500/30 text-[12.5px] text-[#1E3A8A] dark:text-blue-200">
          <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-[#1D4ED8] dark:text-blue-400" />
          <span>{protectionNote}</span>
        </div>

        <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-[#223559]">
          <button
            type="button"
            disabled={loading}
            onClick={onClose}
            className="px-4 py-2 text-[13px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1B2D4E] rounded-lg transition-colors cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={onConfirm}
            className="px-4 py-2 text-[13px] font-semibold bg-rose-700 hover:bg-rose-800 disabled:bg-rose-400 text-white rounded-lg transition-colors cursor-pointer"
          >
            {loading ? 'Deleting...' : `Delete Selected (${selectedCount})`}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
