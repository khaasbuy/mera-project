import { useEffect, type ReactNode } from 'react';
import { X } from 'lucide-react';

interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  maxWidthClass?: string;
  children: ReactNode;
}

export function Dialog({
  open,
  onClose,
  title,
  description,
  maxWidthClass = 'max-w-xl',
  children,
}: DialogProps) {
  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-[#0F1A3C]/55 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`erp-modal-panel erp-workspace w-full ${maxWidthClass} bg-white dark:bg-[#111C33] rounded-t-2xl sm:rounded-xl border border-slate-200/90 dark:border-[#223559] shadow-[0_24px_60px_rgba(15,26,60,0.28)] overflow-hidden flex flex-col max-h-[92vh] sm:max-h-[90vh]`}
      >
        <div className="flex items-start justify-between gap-3 px-5 sm:px-6 py-4 border-b border-slate-200/90 dark:border-[#223559] bg-slate-50/80 dark:bg-[#13203B] shrink-0">
          <div className="min-w-0">
            <h2 className="text-[16px] sm:text-[17px] font-bold text-[#1E293B] dark:text-slate-100 leading-snug tracking-[-0.015em]">
              {title}
            </h2>
            {description && (
              <p className="text-[12.5px] sm:text-[13px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                {description}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="p-2 -mr-1.5 -mt-0.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/75 dark:hover:bg-[#1B2D4E] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="px-4 sm:px-6 py-4 sm:py-5 overflow-y-auto erp-scroll text-slate-800 dark:text-slate-200">{children}</div>
      </div>
    </div>
  );
}
