import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export function usePagination<T>(items: T[], defaultPageSize = 20) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(defaultPageSize);

  const totalItems = items.length;
  const effectivePageSize = pageSize <= 0 ? Math.max(1, totalItems) : pageSize;
  const totalPages = Math.max(1, Math.ceil(totalItems / effectivePageSize));

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const pageItems = useMemo(() => {
    if (pageSize <= 0) return items;
    const start = (page - 1) * pageSize;
    return items.slice(start, start + pageSize);
  }, [items, page, pageSize]);

  return {
    page,
    setPage,
    pageSize,
    setPageSize: (size: number) => {
      setPageSize(size);
      setPage(1);
    },
    totalItems,
    totalPages,
    pageItems,
  };
}

interface PaginationProps {
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (size: number) => void;
  pageSizeOptions?: number[];
  itemLabel?: string;
}

export function Pagination({
  page,
  pageSize,
  totalItems,
  totalPages,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [15, 25, 50, 0],
  itemLabel = 'records',
}: PaginationProps) {
  if (totalItems === 0) return null;

  const start = pageSize <= 0 ? 1 : (page - 1) * pageSize + 1;
  const end = pageSize <= 0 ? totalItems : Math.min(totalItems, page * pageSize);

  return (
    <div className="px-4 sm:px-5 py-3 border-t border-slate-200/90 dark:border-[#223559] bg-slate-50/75 dark:bg-[#13203B] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-[12.5px] text-slate-600 dark:text-slate-400">
      <div className="flex flex-wrap items-center gap-3">
        <span className="tabular-nums">
          Showing <span className="font-semibold text-[#1E293B] dark:text-slate-100">{start}–{end}</span> of{' '}
          <span className="font-semibold text-[#1E293B] dark:text-slate-100">{totalItems}</span> {itemLabel}
        </span>
        {onPageSizeChange && totalItems > Math.min(...pageSizeOptions.filter((n) => n > 0)) && (
          <label className="inline-flex items-center gap-1.5 text-[12px]">
            <span className="text-slate-500 dark:text-slate-400">Rows:</span>
            <select
              value={pageSize}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
              aria-label="Rows per page"
              className="px-2 py-1 text-[12px] bg-white dark:bg-[#0D172B] border border-slate-200 dark:border-[#2E4673] text-[#1E293B] dark:text-slate-100 rounded-md focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8] cursor-pointer"
            >
              {pageSizeOptions.map((opt) => (
                <option key={opt} value={opt}>
                  {opt <= 0 ? 'All' : opt}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {totalPages > 1 && (
        <div className="flex items-center gap-1.5 self-end sm:self-auto">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => onPageChange(Math.max(1, page - 1))}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#0D172B] border border-slate-200 dark:border-[#2E4673] text-[#1E293B] dark:text-slate-200 hover:bg-slate-50 hover:border-slate-300 dark:hover:bg-[#1B2D4E] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer transition-colors shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
            aria-label="Previous page"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Prev</span>
          </button>
          <span className="px-2.5 py-1 font-mono text-[12px] font-medium tabular-nums text-[#1E293B] dark:text-slate-200">
            {page} / {totalPages}
          </span>
          <button
            type="button"
            disabled={page >= totalPages}
            onClick={() => onPageChange(Math.min(totalPages, page + 1))}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#0D172B] border border-slate-200 dark:border-[#2E4673] text-[#1E293B] dark:text-slate-200 hover:bg-slate-50 hover:border-slate-300 dark:hover:bg-[#1B2D4E] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer transition-colors shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
            aria-label="Next page"
          >
            <span className="hidden sm:inline">Next</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
