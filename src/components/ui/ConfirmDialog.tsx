import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { Dialog } from './Dialog';

interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  description?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary' | 'warning';
  loading?: boolean;
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'primary',
  loading = false,
}: ConfirmDialogProps) {
  const Icon =
    tone === 'danger' ? AlertTriangle : tone === 'warning' ? Info : CheckCircle2;
  const iconBox =
    tone === 'danger'
      ? 'bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-400 border-rose-200 dark:border-rose-500/30'
      : tone === 'warning'
      ? 'bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-200 dark:border-amber-500/30'
      : 'bg-blue-50 dark:bg-blue-500/15 text-[#1D4ED8] dark:text-blue-400 border-blue-200 dark:border-blue-500/30';
  const confirmBtn =
    tone === 'danger'
      ? 'bg-rose-700 hover:bg-rose-800 disabled:bg-rose-400 text-white'
      : tone === 'warning'
      ? 'bg-amber-600 hover:bg-amber-700 disabled:bg-amber-400 text-white'
      : 'bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-blue-400 text-white';

  return (
    <Dialog open={open} onClose={onClose} title={title} description={description} maxWidthClass="max-w-md">
      <div className="space-y-5">
        <div className="flex items-start gap-3">
          <div className={`w-10 h-10 rounded-lg border flex items-center justify-center shrink-0 ${iconBox}`}>
            <Icon className="w-5 h-5" />
          </div>
          <p className="text-[13.5px] text-slate-700 dark:text-slate-300 leading-relaxed pt-1">{message}</p>
        </div>
        <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-[#223559]">
          <button
            type="button"
            disabled={loading}
            onClick={onClose}
            className="px-4 py-2 text-[13px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1B2D4E] rounded-lg transition-colors cursor-pointer disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={onConfirm}
            className={`px-4 py-2 text-[13px] font-semibold rounded-lg transition-colors cursor-pointer ${confirmBtn}`}
          >
            {loading ? 'Processing...' : confirmLabel}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
