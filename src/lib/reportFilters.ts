import { formatDisplayDate } from './erpMath';

export const EMPTY_FILTER_MESSAGE = 'No records found for the selected filters.';

export type PaymentStatusFilter = 'all' | 'Paid' | 'Unpaid' | 'Partially Paid';

export const PAYMENT_STATUS_FILTER_OPTIONS: ReadonlyArray<{ value: PaymentStatusFilter; label: string }> = [
  { value: 'all', label: 'All Statuses' },
  { value: 'Paid', label: 'Paid' },
  { value: 'Unpaid', label: 'Unpaid' },
  { value: 'Partially Paid', label: 'Partially Paid' },
];

export const CUSTOMER_LEDGER_TYPES: ReadonlyArray<string> = [
  'Opening Balance',
  'Job Order',
  'Invoice',
  'Payment',
  'Debit Adjustment',
  'Credit Adjustment',
];

export const SUPPLIER_LEDGER_TYPES: ReadonlyArray<string> = [
  'Opening Balance',
  'Purchase',
  'Payment',
];

export function isValidIsoDate(value?: string | null): boolean {
  if (!value) return false;
  return /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
}

export function roundAmount(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
}

export function derivePaymentStatus(
  totalAmount: number,
  paidAmount: number,
  recordStatus?: string
): 'Paid' | 'Unpaid' | 'Partially Paid' | 'Cancelled' {
  if (recordStatus === 'Cancelled' || recordStatus === 'Void') return 'Cancelled';
  const total = Math.max(0, Number(totalAmount) || 0);
  const paid = Math.max(0, Number(paidAmount) || 0);
  if (total <= 0.009) return 'Paid';
  if (paid >= total - 0.009) return 'Paid';
  if (paid <= 0.009) return 'Unpaid';
  return 'Partially Paid';
}

export function deriveAccountPaymentStatus(
  totalActivity: number,
  openingBalance: number,
  totalPaid: number
): 'Paid' | 'Unpaid' | 'Partially Paid' | 'No Activity' {
  const activity = Math.max(0, Number(totalActivity) || 0);
  const opening = Number(openingBalance) || 0;
  const paid = Math.max(0, Number(totalPaid) || 0);
  const pending = roundAmount(opening + activity - paid);

  if (pending <= 0.009) {
    if (activity > 0.009 || Math.abs(opening) > 0.009 || paid > 0.009) return 'Paid';
    return 'No Activity';
  }
  if (paid > 0.009) return 'Partially Paid';
  return 'Unpaid';
}

export function matchesDateRange(dateStr?: string | null, fromDate?: string, toDate?: string): boolean {
  const d = (dateStr || '').trim().slice(0, 10);
  const from = (fromDate || '').trim();
  const to = (toDate || '').trim();
  if (from && (!d || d < from)) return false;
  if (to && (!d || d > to)) return false;
  return true;
}

export function matchesPaymentStatus(
  actualStatus: string,
  filter?: string
): boolean {
  const f = (filter || 'all').trim();
  if (!f || f.toLowerCase() === 'all') return true;
  return actualStatus.toLowerCase() === f.toLowerCase();
}

export interface GenericLedgerRow {
  date: string;
  entry_type: string;
  debit: number;
  credit: number;
  balance: number;
  is_memo?: boolean;
}

export interface FilteredLedgerResult<T extends GenericLedgerRow> {
  entries: T[];
  openingBalance: number;
  totalDebit: number;
  totalCredit: number;
  closingBalance: number;
}

export function filterAndSummarizeLedger<T extends GenericLedgerRow>(
  allEntries: T[],
  options: {
    fromDate?: string;
    toDate?: string;
    entryType?: string;
    defaultOpeningBalance?: number;
    defaultClosingBalance?: number;
  }
): FilteredLedgerResult<T> {
  const from = (options.fromDate || '').trim();
  const to = (options.toDate || '').trim();
  const entryType = (options.entryType || 'all').trim();
  const hasTypeFilter = Boolean(entryType && entryType.toLowerCase() !== 'all');

  let openingBalance = roundAmount(options.defaultOpeningBalance ?? 0);

  if (from && allEntries.length > 0) {
    let beforeBalance = openingBalance;
    for (const row of allEntries) {
      if ((row.date || '').slice(0, 10) < from) {
        beforeBalance = roundAmount(Number(row.balance ?? beforeBalance));
      } else {
        break;
      }
    }
    openingBalance = beforeBalance;
  }

  const dateEntries = allEntries.filter((row) => matchesDateRange(row.date, from, to));
  const entries = dateEntries.filter((row) => {
    if (hasTypeFilter && row.entry_type.toLowerCase() !== entryType.toLowerCase()) return false;
    return true;
  });

  const nonMemoEntries = entries.filter((e) => !e.is_memo);
  const totalDebit = roundAmount(nonMemoEntries.reduce((sum, r) => sum + (Number(r.debit) || 0), 0));
  const totalCredit = roundAmount(nonMemoEntries.reduce((sum, r) => sum + (Number(r.credit) || 0), 0));

  let closingBalance = roundAmount(options.defaultClosingBalance ?? openingBalance);
  if (dateEntries.length > 0) {
    closingBalance = roundAmount(Number(dateEntries[dateEntries.length - 1].balance ?? closingBalance));
  } else if (from) {
    closingBalance = openingBalance;
  }

  return {
    entries,
    openingBalance,
    totalDebit,
    totalCredit,
    closingBalance,
  };
}

export function formatDateRangeLabel(
  fromDate?: string,
  toDate?: string,
  dateFormat = 'DD MMM YYYY'
): string {
  const from = (fromDate || '').trim();
  const to = (toDate || '').trim();
  if (from && to) return `${formatDisplayDate(from, dateFormat)} to ${formatDisplayDate(to, dateFormat)}`;
  if (from) return `From ${formatDisplayDate(from, dateFormat)}`;
  if (to) return `Up to ${formatDisplayDate(to, dateFormat)}`;
  return 'All Dates';
}

export function buildFilterSummaryText(filters: {
  statusLabel?: string;
  categoryLabel?: string;
  methodLabel?: string;
  entryTypeLabel?: string;
  fromDate?: string;
  toDate?: string;
  dateFormat?: string;
}): string {
  const parts: string[] = [];
  if (filters.statusLabel) parts.push(`Status: ${filters.statusLabel}`);
  if (filters.categoryLabel) parts.push(`Category: ${filters.categoryLabel}`);
  if (filters.methodLabel) parts.push(`Method: ${filters.methodLabel}`);
  if (filters.entryTypeLabel) parts.push(`Type: ${filters.entryTypeLabel}`);
  parts.push(`Date Range: ${formatDateRangeLabel(filters.fromDate, filters.toDate, filters.dateFormat)}`);
  return parts.join('  ·  ');
}
