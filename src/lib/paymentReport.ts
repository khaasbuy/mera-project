import type { Payment } from '../types/erp';
import { formatDisplayDate } from './erpMath';

export interface PaymentReportFilters {
  search?: string;
  fromDate?: string;
  toDate?: string;
  method?: string;
}

export function filterPaymentsByCriteria(
  payments: Payment[],
  filters: PaymentReportFilters
): Payment[] {
  const q = (filters.search || '').trim().toLowerCase();
  const from = (filters.fromDate || '').trim();
  const to = (filters.toDate || '').trim();
  const method = (filters.method || '').trim().toLowerCase();

  return payments.filter((p) => {
    if (from && p.payment_date < from) return false;
    if (to && p.payment_date > to) return false;
    if (method && method !== 'all' && p.method.toLowerCase() !== method) return false;
    if (!q) return true;
    return (
      p.receipt_number.toLowerCase().includes(q) ||
      (p.customer_name || '').toLowerCase().includes(q) ||
      (p.invoice_number || '').toLowerCase().includes(q) ||
      (p.order_number || '').toLowerCase().includes(q) ||
      p.method.toLowerCase().includes(q) ||
      (p.reference_no || '').toLowerCase().includes(q)
    );
  });
}

export function calculatePaymentsTotal(payments: Payment[]): number {
  const sum = payments.reduce((acc, p) => acc + (Number(p.amount) || 0), 0);
  return Math.round(sum * 100) / 100;
}

export function formatPaymentDateRangeLabel(
  fromDate?: string,
  toDate?: string,
  dateFormat = 'DD MMM YYYY'
): string {
  const from = (fromDate || '').trim();
  const to = (toDate || '').trim();
  if (from && to) {
    return `${formatDisplayDate(from, dateFormat)} to ${formatDisplayDate(to, dateFormat)}`;
  }
  if (from) {
    return `From ${formatDisplayDate(from, dateFormat)}`;
  }
  if (to) {
    return `Up to ${formatDisplayDate(to, dateFormat)}`;
  }
  return 'All Dates';
}

export function buildPaymentsReportFilename(fromDate?: string, toDate?: string): string {
  const parts = ['US-Printings-Payments-Received'];
  const from = (fromDate || '').trim();
  const to = (toDate || '').trim();
  if (from && to) {
    parts.push(`${from}-to-${to}`);
  } else if (from) {
    parts.push(`from-${from}`);
  } else if (to) {
    parts.push(`until-${to}`);
  }
  return `${parts.join('-')}.pdf`;
}
