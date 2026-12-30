import { CheckSquare, Download, Pencil, Trash2, X } from 'lucide-react';

export interface BulkActionBarProps {
  selectedCount: number;
  totalFilteredCount: number;
  itemLabel: string;
  canEdit?: boolean;
  canDelete?: boolean;
  onSelectAllFiltered?: () => void;
  onClear: () => void;
  onBulkEdit?: () => void;
  onBulkDelete?: () => void;
  onExportSelected?: () => void;
  exportLabel?: string;
  extraActions?: React.ReactNode;
}

export function BulkActionBar({
  selectedCount,
  totalFilteredCount,
  itemLabel,
  canEdit = true,
  canDelete = true,
  onSelectAllFiltered,
  onClear,
  onBulkEdit,
  onBulkDelete,
  onExportSelected,
  exportLabel = 'Export Selected',
  extraActions,
}: BulkActionBarProps) {
  if (selectedCount === 0) return null;

  const canExpandToAll = onSelectAllFiltered && selectedCount < totalFilteredCount;

  return (
    <div
      role="region"
      aria-label="Bulk actions"
      className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2.5 px-4 py-2.5 bg-[#172554] dark:bg-[#0F1A3C] text-white rounded-xl border border-[#1E3A8A] shadow-[0_8px_24px_rgba(15,26,60,0.22)]"
    >
      <div className="flex flex-wrap items-center gap-2.5 min-w-0">
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#1D4ED8] text-white text-[12.5px] font-semibold font-mono tabular-nums">
          <CheckSquare className="w-3.5 h-3.5" />
          {selectedCount} selected
        </span>
        <span className="text-[12.5px] text-blue-100 hidden sm:inline">
          {itemLabel}
        </span>
        {canExpandToAll && (
          <button
            type="button"
            onClick={onSelectAllFiltered}
            className="text-[12.5px] font-semibold text-[#93C5FD] hover:text-white underline underline-offset-2 cursor-pointer transition-colors"
          >
            Select all {totalFilteredCount}
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {extraActions}
        {canEdit && onBulkEdit && (
          <button
            type="button"
            onClick={onBulkEdit}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-semibold rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white transition-colors cursor-pointer"
          >
            <Pencil className="w-3.5 h-3.5" />
            Bulk Edit
          </button>
        )}
        {onExportSelected && (
          <button
            type="button"
            onClick={onExportSelected}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-semibold rounded-lg bg-white/10 hover:bg-white/20 text-white border border-white/15 transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            {exportLabel}
          </button>
        )}
        {canDelete && onBulkDelete && (
          <button
            type="button"
            onClick={onBulkDelete}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-semibold rounded-lg bg-rose-600 hover:bg-rose-700 text-white transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Delete
          </button>
        )}
        <button
          type="button"
          onClick={onClear}
          aria-label="Deselect all"
          title="Deselect all"
          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12.5px] font-medium rounded-lg text-blue-100 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Clear</span>
        </button>
      </div>
    </div>
  );
}

export function BulkCheckbox({
  checked,
  indeterminate = false,
  onChange,
  ariaLabel,
}: {
  checked: boolean;
  indeterminate?: boolean;
  onChange: () => void;
  ariaLabel: string;
}) {
  return (
    <input
      type="checkbox"
      checked={checked}
      ref={(el) => {
        if (el) el.indeterminate = indeterminate;
      }}
      onChange={onChange}
      onClick={(e) => e.stopPropagation()}
      aria-label={ariaLabel}
      className="w-4 h-4 rounded border-slate-300 dark:border-[#2E4673] text-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/30 cursor-pointer accent-[#1D4ED8] align-middle"
    />
  );
}
