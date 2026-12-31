import { useEffect, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  CheckCircle2,
  ClipboardPlus,
  FilePlus2,
  Info,
  ReceiptText,
  ShoppingCart,
  TrendingUp,
  Truck,
  UserPlus,
  Users,
  Wallet,
} from 'lucide-react';
import { StatusText } from './ui/StatusText';
import { apiFetch } from '../lib/api';
import { formatCurrency, formatDisplayDate } from '../lib/erpMath';
import type { UiThemeMode } from '../lib/uiTheme';
import type {
  CompanySettings,
  DashboardData,
  HrDashboardSummary,
  Invoice,
  NavModuleId,
  Payment,
  Purchase,
  Supplier,
} from '../types/erp';

const STATUS_CHART_COLORS: Record<string, string> = {
  Delivered: '#1E293B',
  'In Production': '#172554',
  Assigned: '#1D4ED8',
  'On Hold': '#EA580C',
  Completed: '#10B981',
  'Ready for Delivery': '#16A34A',
  Pending: '#F59E0B',
  Cancelled: '#DC2626',
};

interface DashboardViewProps {
  data: DashboardData | null;
  loading: boolean;
  settings: Partial<CompanySettings>;
  theme?: 'light' | 'dark';
  uiMode?: UiThemeMode;
  onNavigate: (module: NavModuleId) => void;
  onQuickAction: (
    action:
      | 'add-customer'
      | 'new-order'
      | 'new-invoice'
      | 'record-payment'
      | 'add-expense'
      | 'add-employee'
  ) => void;
}

interface SupplementaryData {
  totalPurchases: number | null;
  totalPayables: number | null;
  openPurchasesCount: number;
  recentInvoices: Invoice[];
  recentPayments: Payment[];
}

export function DashboardView({
  data,
  loading,
  settings,
  theme = 'light',
  uiMode = 'executive',
  onNavigate,
  onQuickAction,
}: DashboardViewProps) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const isDark = theme === 'dark';
  const isCompact = uiMode === 'compact';

  const [supp, setSupp] = useState<SupplementaryData>({
    totalPurchases: null,
    totalPayables: null,
    openPurchasesCount: 0,
    recentInvoices: [],
    recentPayments: [],
  });
  const [hrDash, setHrDash] = useState<HrDashboardSummary | null>(null);

  const restricted = Boolean(data?.financials_restricted);

  useEffect(() => {
    if (!data || restricted) {
      setSupp({
        totalPurchases: null,
        totalPayables: null,
        openPurchasesCount: 0,
        recentInvoices: [],
        recentPayments: [],
      });
      return;
    }

    let active = true;
    Promise.allSettled([
      apiFetch<{ invoices: Invoice[] }>('/api/invoices'),
      apiFetch<{ payments: Payment[] }>('/api/payments'),
      apiFetch<{ purchases: Purchase[] }>('/api/purchases'),
      apiFetch<{ suppliers: Supplier[] }>('/api/suppliers'),
    ]).then(([invRes, payRes, purRes, supRes]) => {
      if (!active) return;

      const invoices =
        invRes.status === 'fulfilled' && Array.isArray(invRes.value.invoices)
          ? invRes.value.invoices
          : [];
      const payments =
        payRes.status === 'fulfilled' && Array.isArray(payRes.value.payments)
          ? payRes.value.payments
          : [];

      let totalPurchases: number | null = null;
      let openPurchasesCount = 0;
      if (purRes.status === 'fulfilled' && Array.isArray(purRes.value.purchases)) {
        const valid = purRes.value.purchases.filter((p) => p.status !== 'Cancelled');
        totalPurchases = valid.reduce((sum, p) => sum + Number(p.total_amount || 0), 0);
        openPurchasesCount = valid.filter(
          (p) => p.status === 'Ordered' || p.status === 'Pending'
        ).length;
      }

      let totalPayables: number | null = null;
      if (supRes.status === 'fulfilled' && Array.isArray(supRes.value.suppliers)) {
        totalPayables = supRes.value.suppliers.reduce(
          (sum, s) => sum + Math.max(0, Number(s.pending_payable || 0)),
          0
        );
      }

      setSupp({
        totalPurchases,
        totalPayables,
        openPurchasesCount,
        recentInvoices: invoices.slice(0, 6),
        recentPayments: payments.slice(0, 6),
      });
    });

    return () => {
      active = false;
    };
  }, [data, restricted]);

  useEffect(() => {
    let active = true;
    apiFetch<HrDashboardSummary>('/api/hr/dashboard')
      .then((res) => {
        if (active) setHrDash(res);
      })
      .catch(() => {
        if (active) setHrDash(null);
      });
    return () => {
      active = false;
    };
  }, [data]);

  const gridColor = isDark ? '#1E3257' : '#EEF2F6';
  const tickColor = isDark ? '#94A3B8' : '#64748B';
  const tooltipStyle = {
    borderRadius: 10,
    border: `1px solid ${isDark ? '#2E4673' : '#E2E8F0'}`,
    backgroundColor: isDark ? '#111C33' : '#FFFFFF',
    color: isDark ? '#F1F5F9' : '#1E293B',
    fontSize: 12,
    boxShadow: isDark
      ? '0 10px 24px rgba(0, 0, 0, 0.45)'
      : '0 8px 20px rgba(15, 23, 42, 0.08)',
  };

  if (loading && !data) {
    return (
      <div className="space-y-5 max-w-[1480px] mx-auto">
        <div className="h-[68px] bg-white dark:bg-[#111C33] border border-slate-200 dark:border-[#223559] rounded-xl animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5 sm:gap-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div
              key={i}
              className="h-[118px] bg-white dark:bg-[#111C33] border border-slate-200 dark:border-[#223559] rounded-xl animate-pulse"
            />
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="h-[300px] bg-white dark:bg-[#111C33] border border-slate-200 dark:border-[#223559] rounded-xl animate-pulse" />
          <div className="h-[300px] bg-white dark:bg-[#111C33] border border-slate-200 dark:border-[#223559] rounded-xl animate-pulse" />
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="max-w-[1480px] mx-auto bg-white dark:bg-[#111C33] border border-slate-200 dark:border-[#223559] rounded-xl p-10 text-center text-slate-600 dark:text-slate-300">
        Unable to load dashboard metrics. Please refresh.
      </div>
    );
  }

  const { kpis, monthly_overview, job_status_breakdown, recent_orders, notifications } = data;
  const totalOrdersCount = job_status_breakdown.reduce((sum, s) => sum + s.count, 0);

  const kpiCards = [
    {
      label: 'Total Sales',
      value: restricted ? 'Restricted' : formatCurrency(kpis.total_sales, currency),
      hint: restricted
        ? 'Financial permission required'
        : `This month ${formatCurrency(kpis.current_month_sales, currency, true)}`,
      icon: TrendingUp,
      accent: restricted ? 'text-slate-400' : 'text-[#1D4ED8] dark:text-blue-400',
      iconBg: restricted
        ? 'bg-slate-100 text-slate-400'
        : 'bg-blue-50 text-[#1D4ED8] dark:bg-blue-500/15 dark:text-blue-400',
      onClick: () => (restricted ? onNavigate('job-orders') : onNavigate('invoices')),
    },
    {
      label: 'Payments Received',
      value: restricted ? 'Restricted' : formatCurrency(kpis.payments_received, currency),
      hint: restricted
        ? 'Financial permission required'
        : kpis.total_sales > 0
          ? `${Math.min(100, Math.round((kpis.payments_received / kpis.total_sales) * 100))}% collection ratio`
          : 'No invoices yet',
      icon: Wallet,
      accent: restricted ? 'text-slate-400' : 'text-emerald-700 dark:text-emerald-400',
      iconBg: restricted
        ? 'bg-slate-100 text-slate-400'
        : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400',
      onClick: () => (restricted ? onNavigate('job-orders') : onNavigate('payments')),
    },
    {
      label: 'Receivables',
      value: restricted ? 'Restricted' : formatCurrency(kpis.pending_receivables, currency),
      hint: restricted ? 'Financial permission required' : 'Open customer balances',
      icon: ReceiptText,
      accent: restricted
        ? 'text-slate-400'
        : kpis.pending_receivables > 0
          ? 'text-amber-700 dark:text-amber-400'
          : 'text-emerald-700 dark:text-emerald-400',
      iconBg: restricted
        ? 'bg-slate-100 text-slate-400'
        : kpis.pending_receivables > 0
          ? 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400'
          : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400',
      onClick: () => (restricted ? onNavigate('job-orders') : onNavigate('customer-ledger')),
    },
    {
      label: 'Total Purchases',
      value: restricted
        ? 'Restricted'
        : supp.totalPurchases === null
          ? '—'
          : formatCurrency(supp.totalPurchases, currency),
      hint: restricted
        ? 'Financial permission required'
        : supp.openPurchasesCount > 0
          ? `${supp.openPurchasesCount} pending / ordered`
          : 'Non-cancelled purchase orders',
      icon: ShoppingCart,
      accent: restricted ? 'text-slate-400' : 'text-[#172554] dark:text-blue-300',
      iconBg: restricted
        ? 'bg-slate-100 text-slate-400'
        : 'bg-blue-50 text-[#172554] dark:bg-blue-500/15 dark:text-blue-300',
      onClick: () => (restricted ? onNavigate('job-orders') : onNavigate('purchases')),
    },
    {
      label: 'Payables',
      value: restricted
        ? 'Restricted'
        : supp.totalPayables === null
          ? '—'
          : formatCurrency(supp.totalPayables, currency),
      hint: restricted ? 'Financial permission required' : 'Pending supplier balances',
      icon: Truck,
      accent: restricted
        ? 'text-slate-400'
        : (supp.totalPayables ?? 0) > 0
          ? 'text-rose-700 dark:text-rose-400'
          : 'text-emerald-700 dark:text-emerald-400',
      iconBg: restricted
        ? 'bg-slate-100 text-slate-400'
        : (supp.totalPayables ?? 0) > 0
          ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-400'
          : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400',
      onClick: () => (restricted ? onNavigate('job-orders') : onNavigate('suppliers')),
    },
    {
      label: 'Total Expenses',
      value: restricted ? 'Restricted' : formatCurrency(kpis.total_expenses, currency),
      hint: restricted
        ? 'Financial permission required'
        : `This month ${formatCurrency(kpis.current_month_expenses, currency, true)}`,
      icon: FilePlus2,
      accent: restricted ? 'text-slate-400' : 'text-rose-700 dark:text-rose-400',
      iconBg: restricted
        ? 'bg-slate-100 text-slate-400'
        : 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-400',
      onClick: () => (restricted ? onNavigate('job-orders') : onNavigate('expenses')),
    },
    {
      label: 'Monthly Profit',
      value: restricted ? 'Restricted' : formatCurrency(kpis.monthly_profit, currency),
      hint: restricted
        ? 'Hidden for your role'
        : 'Sales − Purchases − Expenses',
      icon: BarChart3,
      accent: restricted
        ? 'text-slate-400'
        : kpis.monthly_profit >= 0
          ? 'text-emerald-700 dark:text-emerald-400'
          : 'text-rose-700 dark:text-rose-400',
      iconBg: restricted
        ? 'bg-slate-100 text-slate-400'
        : kpis.monthly_profit >= 0
          ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400'
          : 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-400',
      onClick: () => (restricted ? onNavigate('job-orders') : onNavigate('reports')),
    },
    {
      label: 'Active Job Orders',
      value: `${kpis.active_job_orders} active`,
      hint: `${kpis.total_customers} customers · ${totalOrdersCount} total jobs`,
      icon: ClipboardPlus,
      accent: 'text-[#1D4ED8] dark:text-blue-400',
      iconBg: 'bg-blue-50 text-[#1D4ED8] dark:bg-blue-500/15 dark:text-blue-400',
      onClick: () => onNavigate('job-orders'),
    },
  ];

  const quickActions: Array<{
    label: string;
    icon: typeof UserPlus;
    variant: 'primary' | 'teal' | 'default';
    onClick: () => void;
  }> = [
    { label: 'New Job Order', icon: ClipboardPlus, variant: 'primary', onClick: () => onQuickAction('new-order') },
    { label: 'New Invoice', icon: ReceiptText, variant: 'teal', onClick: () => onQuickAction('new-invoice') },
    { label: 'Record Payment', icon: Wallet, variant: 'default', onClick: () => onQuickAction('record-payment') },
    { label: 'Add Customer', icon: UserPlus, variant: 'default', onClick: () => onQuickAction('add-customer') },
    { label: 'Add Expense', icon: FilePlus2, variant: 'default', onClick: () => onQuickAction('add-expense') },
    { label: 'Add Employee', icon: Users, variant: 'default', onClick: () => onQuickAction('add-employee') },
    { label: 'View Reports', icon: BarChart3, variant: 'default', onClick: () => onNavigate('reports') },
  ];

  const execSummaryMetrics = [
    {
      label: 'Total Sales',
      value: restricted ? 'Restricted' : formatCurrency(kpis.total_sales, currency),
      sub: restricted
        ? 'Permission required'
        : `This month ${formatCurrency(kpis.current_month_sales, currency, true)}`,
      onClick: () => (restricted ? onNavigate('job-orders') : onNavigate('invoices')),
    },
    {
      label: 'Collected',
      value: restricted ? 'Restricted' : formatCurrency(kpis.payments_received, currency),
      sub: restricted
        ? 'Permission required'
        : kpis.total_sales > 0
          ? `${Math.min(100, Math.round((kpis.payments_received / kpis.total_sales) * 100))}% collection ratio`
          : 'No invoices yet',
      onClick: () => (restricted ? onNavigate('job-orders') : onNavigate('payments')),
    },
    {
      label: 'Receivables',
      value: restricted ? 'Restricted' : formatCurrency(kpis.pending_receivables, currency),
      sub: restricted ? 'Permission required' : 'Open customer balance',
      onClick: () => (restricted ? onNavigate('job-orders') : onNavigate('customer-ledger')),
    },
    {
      label: 'Monthly Profit',
      value: restricted ? 'Restricted' : formatCurrency(kpis.monthly_profit, currency),
      sub: restricted
        ? 'Hidden for your role'
        : kpis.monthly_profit >= 0
          ? 'Sales − Purchases − Expenses'
          : 'Net monthly deficit',
      onClick: () => (restricted ? onNavigate('job-orders') : onNavigate('reports')),
    },
  ];

  const compactTickerCards = [
    {
      label: 'Active Job Orders',
      value: `${kpis.active_job_orders}`,
      hint: `${kpis.total_customers} customers · ${totalOrdersCount} total`,
      icon: ClipboardPlus,
      accent: 'text-[#1D4ED8] dark:text-blue-400',
      iconBg: 'bg-blue-50 text-[#1D4ED8] dark:bg-blue-500/15 dark:text-blue-400',
      onClick: () => onNavigate('job-orders'),
    },
    {
      label: 'Total Purchases',
      value: restricted
        ? 'Restricted'
        : supp.totalPurchases === null
          ? '—'
          : formatCurrency(supp.totalPurchases, currency),
      hint: restricted
        ? 'Permission required'
        : supp.openPurchasesCount > 0
          ? `${supp.openPurchasesCount} pending POs`
          : 'Purchase orders total',
      icon: ShoppingCart,
      accent: 'text-[#172554] dark:text-blue-300',
      iconBg: 'bg-blue-50 text-[#172554] dark:bg-blue-500/15 dark:text-blue-300',
      onClick: () => (restricted ? onNavigate('job-orders') : onNavigate('purchases')),
    },
    {
      label: 'Supplier Payables',
      value: restricted
        ? 'Restricted'
        : supp.totalPayables === null
          ? '—'
          : formatCurrency(supp.totalPayables, currency),
      hint: restricted ? 'Permission required' : 'Pending supplier balance',
      icon: Truck,
      accent:
        restricted
          ? 'text-slate-400'
          : (supp.totalPayables ?? 0) > 0
            ? 'text-rose-700 dark:text-rose-400'
            : 'text-emerald-700 dark:text-emerald-400',
      iconBg:
        restricted
          ? 'bg-slate-100 text-slate-400'
          : (supp.totalPayables ?? 0) > 0
            ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-400'
            : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400',
      onClick: () => (restricted ? onNavigate('job-orders') : onNavigate('suppliers')),
    },
    {
      label: 'Total Expenses',
      value: restricted ? 'Restricted' : formatCurrency(kpis.total_expenses, currency),
      hint: restricted
        ? 'Permission required'
        : `Month ${formatCurrency(kpis.current_month_expenses, currency, true)}`,
      icon: FilePlus2,
      accent: restricted ? 'text-slate-400' : 'text-rose-700 dark:text-rose-400',
      iconBg: restricted
        ? 'bg-slate-100 text-slate-400'
        : 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-400',
      onClick: () => (restricted ? onNavigate('job-orders') : onNavigate('expenses')),
    },
    {
      label: 'Team Attendance',
      value: hrDash ? `${hrDash.present_employees}/${hrDash.total_employees}` : '—',
      hint: hrDash
        ? `${hrDash.late_employees} late · ${hrDash.absent_employees} absent`
        : 'Today attendance summary',
      icon: Users,
      accent: 'text-emerald-700 dark:text-emerald-400',
      iconBg: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400',
      onClick: () => onNavigate('attendance'),
    },
  ];

  // Keep reference to kpiCards cleanly unused-free (summary & ticker supersede it)
  void kpiCards;

  return (
    <div className={`${isCompact ? 'space-y-3.5' : 'space-y-5'} max-w-[1560px] mx-auto`}>
      {/* Combined Master Hero: Dark Navy Executive Summary Banner (Light Studio) + Quick Actions */}
      <section
        className={`rounded-2xl overflow-hidden shadow-[0_6px_22px_rgba(15,26,60,0.12)] ${
          uiMode === 'compact' ? 'bg-[#0F1A3C]' : 'bg-[#172554]'
        } text-white`}
      >
        <div className={`${isCompact ? 'px-4 py-3.5' : 'px-5 sm:px-6 pt-5 pb-4'}`}>
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className={`${isCompact ? 'text-[18px]' : 'text-[21px] sm:text-[23px]'} font-bold text-white tracking-[-0.02em] leading-tight`}>
                Executive Summary
              </h2>
              <p className="text-[12.5px] text-blue-200/85 mt-0.5">
                {settings.company_name || 'US PRINTINGS'} · Live commercial ledger, production floor, payroll &amp; cash flow ({currency})
              </p>
            </div>
            <div className="flex items-center gap-2 overflow-x-auto pb-0.5 sm:flex-wrap erp-scroll shrink-0">
              {quickActions.slice(0, 4).map((qa) => {
                const Icon = qa.icon;
                const btnClass =
                  qa.variant === 'primary'
                    ? 'bg-[#1D4ED8] hover:bg-[#3B82F6] text-white shadow-sm'
                    : 'bg-white/10 hover:bg-white/18 text-white border border-white/15';
                return (
                  <button
                    key={qa.label}
                    type="button"
                    onClick={qa.onClick}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-semibold rounded-lg transition-all duration-150 cursor-pointer whitespace-nowrap shrink-0 ${btnClass}`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    {qa.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div
            className={`grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-5 ${
              isCompact ? 'mt-3 pt-3' : 'mt-4 pt-4'
            } border-t border-white/12`}
          >
            {execSummaryMetrics.map((m) => (
              <button
                key={m.label}
                type="button"
                onClick={m.onClick}
                className="text-left group cursor-pointer rounded-lg px-2 py-1 -mx-2 hover:bg-white/[0.06] transition-colors"
              >
                <div className="text-[11.5px] font-medium text-blue-200/80 whitespace-nowrap">
                  {m.label}
                </div>
                <div
                  className={`${
                    isCompact ? 'text-[19px] sm:text-[21px]' : 'text-[22px] sm:text-[26px]'
                  } font-bold text-white tabular-nums tracking-[-0.02em] leading-tight mt-0.5 whitespace-nowrap truncate`}
                >
                  {m.value}
                </div>
                <div className="text-[11px] text-blue-200/65 mt-0.5 truncate">
                  {m.sub}
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* Secondary Quick Actions Strip */}
        <div className="px-4 sm:px-6 py-2 bg-[#111D44] border-t border-white/10 flex items-center gap-2 overflow-x-auto erp-scroll">
          <span className="text-[11px] font-medium text-blue-200/70 whitespace-nowrap shrink-0 mr-1">
            More actions
          </span>
          {quickActions.slice(4).map((qa) => {
            const Icon = qa.icon;
            return (
              <button
                key={qa.label}
                type="button"
                onClick={qa.onClick}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11.5px] font-medium rounded-md text-blue-100/90 hover:text-white hover:bg-white/10 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Icon className="w-3.5 h-3.5 shrink-0 text-blue-300" />
                {qa.label}
              </button>
            );
          })}
        </div>
      </section>

      {/* 5-Card Tight Operational KPI Ticker Strip (Compact Command) */}
      <section
        aria-label="Operational metrics"
        className={`grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 ${isCompact ? 'gap-2.5' : 'gap-3.5'}`}
      >
        {compactTickerCards.map((card) => {
          const Icon = card.icon;
          return (
            <button
              key={card.label}
              type="button"
              onClick={card.onClick}
              className={`text-left bg-white dark:bg-[#111C33] border border-slate-200/90 dark:border-[#223559] hover:border-[#1D4ED8]/45 dark:hover:border-blue-400/50 rounded-xl ${
                isCompact ? 'p-3' : 'p-4'
              } transition-all duration-150 cursor-pointer group flex flex-col justify-between shadow-[0_1px_2px_rgba(23,37,84,0.03)] hover:shadow-[0_6px_16px_rgba(23,37,84,0.07)]`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11.5px] font-semibold text-slate-500 dark:text-slate-400 group-hover:text-[#172554] dark:group-hover:text-slate-200 truncate">
                  {card.label}
                </span>
                <span className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${card.iconBg}`}>
                  <Icon className="w-3.5 h-3.5" />
                </span>
              </div>
              <div
                className={`${
                  isCompact ? 'text-[18px] mt-1.5' : 'text-[21px] mt-2.5'
                } font-bold tracking-[-0.02em] tabular-nums leading-none whitespace-nowrap truncate ${card.accent}`}
              >
                {card.value}
              </div>
              <div className="text-[11.5px] text-slate-500 dark:text-slate-400 mt-2 pt-1.5 border-t border-slate-100 dark:border-[#1C2E52] flex items-center justify-between gap-2">
                <span className="truncate">{card.hint}</span>
                <ArrowRight className="w-3 h-3 text-slate-300 dark:text-slate-600 group-hover:text-[#1D4ED8] group-hover:translate-x-0.5 transition-all shrink-0" />
              </div>
            </button>
          );
        })}
      </section>

      {/* Primary Charts Row */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {restricted ? (
          <div className="bg-white dark:bg-[#111C33] border border-slate-200/90 dark:border-[#223559] rounded-xl p-8 flex items-center justify-center text-center">
            <div>
              <p className="text-[14px] font-semibold text-slate-800 dark:text-slate-100">
                Financial charts restricted
              </p>
              <p className="text-[12.5px] text-slate-500 dark:text-slate-400 mt-1">
                Sales, profit, expense, and collection analytics require billing or reporting permissions.
              </p>
            </div>
          </div>
        ) : (
          <>
            {/* Sales, Expenses & Profit Combined Chart */}
            <div className="bg-white dark:bg-[#111C33] border border-slate-200/90 dark:border-[#223559] rounded-xl p-5 shadow-[0_1px_3px_rgba(23,37,84,0.03)]">
              <div className="mb-4 flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                    Sales, Purchases, Expenses &amp; Profit
                  </h3>
                  <p className="text-[12.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                    6-month performance comparing invoiced sales, supplier purchases, expenses, and net profit
                  </p>
                </div>
              </div>
              <div className="h-[240px] sm:h-[260px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={monthly_overview} margin={{ top: 6, right: 8, left: -8, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke={gridColor} vertical={false} />
                    <XAxis
                      dataKey="month"
                      tick={{ fill: tickColor, fontSize: 11.5 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      tick={{ fill: tickColor, fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                      tickFormatter={(v) => {
                        const n = Number(v);
                        return n === 0 ? '0' : Math.abs(n) >= 1000 ? `${Math.round(n / 1000)}k` : `${Math.round(n)}`;
                      }}
                    />
                    <Tooltip
                      cursor={{ fill: isDark ? 'rgba(59, 130, 246, 0.08)' : 'rgba(29, 78, 216, 0.05)' }}
                      formatter={(value) => formatCurrency(Number(value), currency)}
                      contentStyle={tooltipStyle}
                    />
                    <Legend wrapperStyle={{ fontSize: 12, color: tickColor }} />
                    <Bar dataKey="sales" name="Sales" fill="#1D4ED8" radius={[4, 4, 0, 0]} maxBarSize={24} />
                    <Bar dataKey="purchases" name="Purchases" fill="#F59E0B" radius={[4, 4, 0, 0]} maxBarSize={24} />
                    <Bar dataKey="expenses" name="Expenses" fill={isDark ? '#64748B' : '#1E293B'} radius={[4, 4, 0, 0]} maxBarSize={24} />
                    <Line
                      type="monotone"
                      dataKey="profit"
                      name="Net Profit"
                      stroke="#10B981"
                      strokeWidth={2.6}
                      dot={{ r: 3.5, fill: '#10B981', stroke: '#FFFFFF', strokeWidth: 1.5 }}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Payment Collection vs Sales Area Chart */}
            <div className="bg-white dark:bg-[#111C33] border border-slate-200/90 dark:border-[#223559] rounded-xl p-5 shadow-[0_1px_3px_rgba(23,37,84,0.03)]">
              <div className="mb-4">
                <h3 className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                  Cash Collection vs Sales
                </h3>
                <p className="text-[12.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Monthly payments received tracked against invoiced commercial sales
                </p>
              </div>
              <div className="h-[240px] sm:h-[260px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={monthly_overview} margin={{ top: 6, right: 10, left: -8, bottom: 0 }}>
                    <defs>
                      <linearGradient id="dashSalesGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor={isDark ? '#60A5FA' : '#172554'} stopOpacity={isDark ? 0.35 : 0.22} />
                        <stop offset="95%" stopColor={isDark ? '#60A5FA' : '#172554'} stopOpacity={0} />
                      </linearGradient>
                      <linearGradient id="dashPayGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#10B981" stopOpacity={isDark ? 0.35 : 0.24} />
                        <stop offset="95%" stopColor="#10B981" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke={gridColor} vertical={false} />
                    <XAxis
                      dataKey="month"
                      tick={{ fill: tickColor, fontSize: 11.5 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      tick={{ fill: tickColor, fontSize: 11 }}
                      axisLine={false}
                      tickLine={false}
                      domain={[0, (max: number) => (max > 0 ? Math.ceil(max * 1.1) : 1000)]}
                      tickFormatter={(v) => {
                        const n = Number(v);
                        return n === 0 ? '0' : n >= 1000 ? `${Math.round(n / 1000)}k` : `${Math.round(n)}`;
                      }}
                    />
                    <Tooltip
                      formatter={(value) => formatCurrency(Number(value), currency)}
                      contentStyle={tooltipStyle}
                    />
                    <Legend wrapperStyle={{ fontSize: 12, color: tickColor }} />
                    <Area
                      type="monotone"
                      dataKey="sales"
                      name="Invoiced Sales"
                      stroke={isDark ? '#60A5FA' : '#172554'}
                      strokeWidth={2.2}
                      fill="url(#dashSalesGrad)"
                    />
                    <Area
                      type="monotone"
                      dataKey="payments"
                      name="Payments Collected"
                      stroke="#10B981"
                      strokeWidth={2.2}
                      fill="url(#dashPayGrad)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>
          </>
        )}

        {/* Job Order Status Donut */}
        <div className="bg-white dark:bg-[#111C33] border border-slate-200/90 dark:border-[#223559] rounded-xl p-5 shadow-[0_1px_3px_rgba(23,37,84,0.03)]">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div>
              <h3 className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                Job Order Pipeline
              </h3>
              <p className="text-[12.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                Current distribution across {totalOrdersCount} printing order{totalOrdersCount === 1 ? '' : 's'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('job-orders')}
              className="text-[12.5px] font-semibold text-[#1D4ED8] dark:text-blue-400 hover:underline cursor-pointer shrink-0"
            >
              Manage
            </button>
          </div>
          {job_status_breakdown.length === 0 ? (
            <div className="h-[220px] flex flex-col items-center justify-center text-center space-y-2">
              <div className="w-10 h-10 rounded-full bg-slate-100 dark:bg-[#1B2D4E] text-slate-400 flex items-center justify-center">
                <ClipboardPlus className="w-5 h-5" />
              </div>
              <p className="text-[13px] text-slate-500 dark:text-slate-400">
                No job orders recorded yet.
              </p>
              <button
                type="button"
                onClick={() => onQuickAction('new-order')}
                className="text-[12.5px] font-semibold text-[#1D4ED8] dark:text-blue-400 hover:underline cursor-pointer"
              >
                Create your first job order
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
              <div className="relative h-[220px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={job_status_breakdown}
                      dataKey="count"
                      nameKey="status"
                      cx="50%"
                      cy="50%"
                      innerRadius={56}
                      outerRadius={84}
                      paddingAngle={2}
                      strokeWidth={0}
                    >
                      {job_status_breakdown.map((entry) => (
                        <Cell
                          key={entry.status}
                          fill={STATUS_CHART_COLORS[entry.status] || '#64748B'}
                        />
                      ))}
                    </Pie>
                    <Tooltip
                      formatter={(val, _name, item) => [
                        restricted
                          ? `${val} orders`
                          : `${val} orders (${formatCurrency(Number(item?.payload?.amount || 0), currency)})`,
                        String(item?.payload?.status || ''),
                      ]}
                      contentStyle={tooltipStyle}
                    />
                  </PieChart>
                </ResponsiveContainer>
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                  <span className="font-mono text-[22px] font-bold leading-none text-[#1E293B] dark:text-slate-100 tabular-nums">
                    {totalOrdersCount}
                  </span>
                  <span className="text-[11px] font-semibold uppercase tracking-[0.05em] text-slate-500 dark:text-slate-400 mt-1">
                    {totalOrdersCount === 1 ? 'Order' : 'Orders'}
                  </span>
                </div>
              </div>
              <div className="space-y-2">
                {job_status_breakdown.map((entry) => {
                  const pct = totalOrdersCount > 0 ? Math.round((entry.count / totalOrdersCount) * 100) : 0;
                  return (
                    <div key={entry.status} className="flex items-center justify-between gap-2 text-[12.5px]">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          aria-hidden="true"
                          className="w-2.5 h-2.5 rounded-sm shrink-0"
                          style={{ backgroundColor: STATUS_CHART_COLORS[entry.status] || '#64748B' }}
                        />
                        <span className="text-slate-700 dark:text-slate-200 truncate font-medium">
                          {entry.status}
                        </span>
                      </div>
                      <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300 shrink-0">
                        {entry.count} ({pct}%)
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Operational Alerts (Real Database Signals Only) */}
        <div className="bg-white dark:bg-[#111C33] border border-slate-200/90 dark:border-[#223559] rounded-xl p-5 flex flex-col shadow-[0_1px_3px_rgba(23,37,84,0.03)]">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div>
              <h3 className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                Operational Alerts
              </h3>
              <p className="text-[12.5px] text-slate-500 dark:text-slate-400 mt-0.5">
                Live production, maintenance, and billing action items
              </p>
            </div>
            <span className="font-mono text-[12px] font-semibold text-slate-500 dark:text-slate-400">
              {notifications.length} active
            </span>
          </div>

          <div className="flex-1 divide-y divide-slate-100 dark:divide-[#1C2E52]">
            {notifications.length === 0 ? (
              <div className="h-[190px] flex flex-col items-center justify-center text-center gap-2">
                <CheckCircle2 className="w-8 h-8 text-emerald-600 dark:text-emerald-400" />
                <p className="text-[13.5px] font-medium text-slate-800 dark:text-slate-100">
                  All clear right now
                </p>
                <p className="text-[12.5px] text-slate-500 dark:text-slate-400 max-w-xs">
                  No urgent orders, open invoice alerts, or machine maintenance flags reported.
                </p>
              </div>
            ) : (
              notifications.map((n) => {
                const Icon =
                  n.severity === 'urgent'
                    ? AlertTriangle
                    : n.severity === 'warning'
                      ? ReceiptText
                      : Info;
                const toneClass =
                  n.severity === 'urgent'
                    ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-400'
                    : n.severity === 'warning'
                      ? 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400'
                      : 'bg-blue-50 text-[#1D4ED8] dark:bg-blue-500/15 dark:text-blue-400';
                return (
                  <div key={n.id} className="py-2.5 flex items-start gap-3">
                    <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${toneClass}`}>
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13px] font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {n.title}
                        </span>
                        <span className="text-[11px] font-mono text-slate-400 shrink-0">
                          {n.date}
                        </span>
                      </div>
                      <p className="text-[12.5px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                        {n.detail}
                      </p>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {!restricted && supp.openPurchasesCount > 0 && (
            <button
              type="button"
              onClick={() => onNavigate('purchases')}
              className="mt-3 pt-3 border-t border-slate-100 dark:border-[#1C2E52] flex items-center justify-between text-[12.5px] font-semibold text-[#1D4ED8] dark:text-blue-400 hover:underline cursor-pointer"
            >
              <span>{supp.openPurchasesCount} pending/ordered purchase order{supp.openPurchasesCount === 1 ? '' : 's'}</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </section>

      {/* Recent Job Orders Table */}
      <section className="bg-white dark:bg-[#111C33] border border-slate-200/90 dark:border-[#223559] rounded-xl overflow-hidden shadow-[0_1px_2px_rgba(23,37,84,0.03)]">
        <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-slate-200 dark:border-[#223559] flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
              Recent Job Orders
            </h3>
            <p className="text-[12.5px] text-slate-500 dark:text-slate-400 truncate">
              Latest printing job orders from the production floor
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('job-orders')}
            className="inline-flex items-center gap-1 text-[13px] font-semibold text-[#1D4ED8] dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap shrink-0"
          >
            <span>View all</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left border-collapse">
            <thead>
              <tr className="bg-slate-50/90 dark:bg-[#13203B] border-b border-slate-200 dark:border-[#223559] text-[12px] font-semibold text-slate-600 dark:text-slate-300">
                <th className="py-2.5 px-4 sm:px-5 whitespace-nowrap">Job Order #</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Customer</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Product</th>
                <th className="py-2.5 px-4 text-right whitespace-nowrap">Amount</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Status</th>
                <th className="py-2.5 px-4 sm:px-5 text-right whitespace-nowrap">Date</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-[#1C2E52] text-[13.5px]">
              {recent_orders.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 px-4 text-center">
                    <div className="space-y-2">
                      <p className="text-[13.5px] text-slate-500 dark:text-slate-400">
                        No job orders found yet. Start by adding a customer or creating a job order.
                      </p>
                      <button
                        type="button"
                        onClick={() => onQuickAction('new-order')}
                        className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-semibold rounded-lg cursor-pointer transition-colors"
                      >
                        <ClipboardPlus className="w-4 h-4" />
                        New Job Order
                      </button>
                    </div>
                  </td>
                </tr>
              ) : (
                recent_orders.map((order) => (
                  <tr
                    key={order.id}
                    tabIndex={0}
                    role="button"
                    onClick={() => onNavigate('job-orders')}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onNavigate('job-orders');
                      }
                    }}
                    className="hover:bg-slate-50/80 dark:hover:bg-[#162440] transition-colors cursor-pointer focus:outline-none focus:bg-blue-50/60 dark:focus:bg-[#162440]"
                  >
                    <td className="py-3 px-4 sm:px-5 font-mono text-[13px] font-semibold text-[#1D4ED8] dark:text-blue-400 whitespace-nowrap">
                      {order.order_number}
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {order.customer_name}
                      </div>
                      {order.customer_company && (
                        <div className="text-[12px] text-slate-500 dark:text-slate-400 truncate max-w-[220px]">
                          {order.customer_company}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-slate-700 dark:text-slate-300 max-w-[260px] truncate">
                      {order.product_name}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {restricted ? (
                        <span className="text-slate-400 text-[12px]">Restricted</span>
                      ) : (
                        formatCurrency(order.total_amount, currency)
                      )}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <StatusText status={order.status} />
                    </td>
                    <td className="py-3 px-4 sm:px-5 text-right text-slate-600 dark:text-slate-400 font-mono text-[12.5px] whitespace-nowrap">
                      {formatDisplayDate(order.order_date, dateFormat)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Recent Invoices & Recent Transactions (Real Database Records) */}
      {!restricted && (
        <section className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {/* Recent Invoices */}
          <div className="bg-white dark:bg-[#111C33] border border-slate-200/90 dark:border-[#223559] rounded-xl overflow-hidden shadow-[0_1px_2px_rgba(23,37,84,0.03)]">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-[#223559] flex items-center justify-between gap-3">
              <div>
                <h3 className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                  Recent Invoices
                </h3>
                <p className="text-[12.5px] text-slate-500 dark:text-slate-400">
                  Latest billing documents issued to customers
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('invoices')}
                className="inline-flex items-center gap-1 text-[13px] font-semibold text-[#1D4ED8] dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
              >
                <span>View all</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[460px] text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50/90 dark:bg-[#13203B] border-b border-slate-200 dark:border-[#223559] text-[12px] font-semibold text-slate-600 dark:text-slate-300">
                    <th className="py-2.5 px-4 sm:px-5 whitespace-nowrap">Invoice #</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">Customer</th>
                    <th className="py-2.5 px-4 text-right whitespace-nowrap">Total</th>
                    <th className="py-2.5 px-4 sm:px-5 whitespace-nowrap">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#1C2E52] text-[13px]">
                  {supp.recentInvoices.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-8 px-4 text-center text-slate-500 dark:text-slate-400">
                        No invoices recorded yet.
                      </td>
                    </tr>
                  ) : (
                    supp.recentInvoices.map((inv) => (
                      <tr
                        key={inv.id}
                        tabIndex={0}
                        role="button"
                        onClick={() => onNavigate('invoices')}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onNavigate('invoices');
                          }
                        }}
                        className="hover:bg-slate-50/80 dark:hover:bg-[#162440] transition-colors cursor-pointer focus:outline-none focus:bg-blue-50/60 dark:focus:bg-[#162440]"
                      >
                        <td className="py-2.5 px-4 sm:px-5 font-mono font-semibold text-[#1D4ED8] dark:text-blue-400 whitespace-nowrap">
                          {inv.invoice_number}
                        </td>
                        <td className="py-2.5 px-4">
                          <div className="font-medium text-slate-900 dark:text-slate-100 truncate max-w-[180px]">
                            {inv.customer_name}
                          </div>
                          <div className="text-[11.5px] font-mono text-slate-500 dark:text-slate-400">
                            {formatDisplayDate(inv.invoice_date, dateFormat)}
                          </div>
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          {formatCurrency(inv.total_amount, currency)}
                        </td>
                        <td className="py-2.5 px-4 sm:px-5 whitespace-nowrap">
                          <StatusText status={inv.status} />
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Recent Transactions (Payments Received) */}
          <div className="bg-white dark:bg-[#111C33] border border-slate-200/90 dark:border-[#223559] rounded-xl overflow-hidden shadow-[0_1px_2px_rgba(23,37,84,0.03)]">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-[#223559] flex items-center justify-between gap-3">
              <div>
                <h3 className="text-[15px] font-semibold text-slate-900 dark:text-slate-100">
                  Recent Transactions
                </h3>
                <p className="text-[12.5px] text-slate-500 dark:text-slate-400">
                  Latest cash, bank, and online customer receipts
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('payments')}
                className="inline-flex items-center gap-1 text-[13px] font-semibold text-[#1D4ED8] dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
              >
                <span>View all</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[460px] text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50/90 dark:bg-[#13203B] border-b border-slate-200 dark:border-[#223559] text-[12px] font-semibold text-slate-600 dark:text-slate-300">
                    <th className="py-2.5 px-4 sm:px-5 whitespace-nowrap">Receipt #</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">Customer</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">Method</th>
                    <th className="py-2.5 px-4 sm:px-5 text-right whitespace-nowrap">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#1C2E52] text-[13px]">
                  {supp.recentPayments.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-8 px-4 text-center text-slate-500 dark:text-slate-400">
                        No payment receipts recorded yet.
                      </td>
                    </tr>
                  ) : (
                    supp.recentPayments.map((pay) => (
                      <tr
                        key={pay.id}
                        tabIndex={0}
                        role="button"
                        onClick={() => onNavigate('payments')}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onNavigate('payments');
                          }
                        }}
                        className="hover:bg-slate-50/80 dark:hover:bg-[#162440] transition-colors cursor-pointer focus:outline-none focus:bg-blue-50/60 dark:focus:bg-[#162440]"
                      >
                        <td className="py-2.5 px-4 sm:px-5 font-mono font-semibold text-[#1D4ED8] dark:text-blue-400 whitespace-nowrap">
                          {pay.receipt_number}
                        </td>
                        <td className="py-2.5 px-4">
                          <div className="font-medium text-slate-900 dark:text-slate-100 truncate max-w-[180px]">
                            {pay.customer_name}
                          </div>
                          <div className="text-[11.5px] font-mono text-slate-500 dark:text-slate-400">
                            {formatDisplayDate(pay.payment_date, dateFormat)}
                          </div>
                        </td>
                        <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {pay.method}
                        </td>
                        <td className="py-2.5 px-4 sm:px-5 text-right font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                          {formatCurrency(pay.amount, currency)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {hrDash && (
        <section className="bg-white dark:bg-[#111C33] border border-slate-200 dark:border-[#223559] rounded-xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-[15.5px] font-bold text-[#1E293B] dark:text-slate-100 flex items-center gap-2">
                <Users className="w-4 h-4 text-[#1D4ED8]" />
                HR, Attendance &amp; Payroll Overview
              </h3>
              <p className="text-[12.5px] text-slate-500 dark:text-slate-400">
                Live attendance snapshot ({hrDash.date}) and {hrDash.month} payroll totals
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => onNavigate('attendance')}
                className="text-[12.5px] font-medium px-3 py-1.5 rounded-lg border border-slate-200 dark:border-[#2E4673] hover:bg-slate-50 dark:hover:bg-[#162440] text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                Open Attendance
              </button>
              <button
                type="button"
                onClick={() => onNavigate('salaries')}
                className="text-[12.5px] font-medium px-3 py-1.5 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white cursor-pointer"
              >
                Open Payroll
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-[#0D172B] border border-slate-200/80 dark:border-[#223559]">
              <div className="text-[11.5px] text-slate-500 dark:text-slate-400">Total Employees</div>
              <div className="text-[18px] font-bold font-mono text-slate-900 dark:text-white mt-0.5">{hrDash.total_employees}</div>
            </div>
            <div className="p-3 rounded-lg bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-900/60">
              <div className="text-[11.5px] text-emerald-700 dark:text-emerald-400">Present Today</div>
              <div className="text-[18px] font-bold font-mono text-emerald-900 dark:text-emerald-300 mt-0.5">{hrDash.present_employees}</div>
            </div>
            <div className="p-3 rounded-lg bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200/80 dark:border-rose-900/60">
              <div className="text-[11.5px] text-rose-700 dark:text-rose-400">Absent Today</div>
              <div className="text-[18px] font-bold font-mono text-rose-900 dark:text-rose-300 mt-0.5">{hrDash.absent_employees}</div>
            </div>
            <div className="p-3 rounded-lg bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900/60">
              <div className="text-[11.5px] text-amber-700 dark:text-amber-400">Late Today</div>
              <div className="text-[18px] font-bold font-mono text-amber-900 dark:text-amber-300 mt-0.5">{hrDash.late_employees}</div>
            </div>
            <div className="p-3 rounded-lg bg-blue-50/70 dark:bg-blue-950/30 border border-blue-200/80 dark:border-blue-900/60">
              <div className="text-[11.5px] text-blue-700 dark:text-blue-400">On Leave Today</div>
              <div className="text-[18px] font-bold font-mono text-blue-900 dark:text-blue-300 mt-0.5">{hrDash.employees_on_leave}</div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-[#0D172B] border border-slate-200/80 dark:border-[#223559]">
              <div className="text-[11.5px] text-slate-500 dark:text-slate-400">Monthly Payroll</div>
              <div className="text-[16px] font-bold font-mono text-[#172554] dark:text-blue-300 mt-0.5">
                {formatCurrency(hrDash.monthly_payroll, currency)}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-900/60">
              <div className="text-[11.5px] text-indigo-700 dark:text-indigo-400">Total Overtime</div>
              <div className="text-[16px] font-bold font-mono text-indigo-900 dark:text-indigo-300 mt-0.5">
                {formatCurrency(hrDash.total_overtime_amount, currency)}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200/80 dark:border-rose-900/60">
              <div className="text-[11.5px] text-rose-700 dark:text-rose-400">Total Deductions</div>
              <div className="text-[16px] font-bold font-mono text-rose-900 dark:text-rose-300 mt-0.5">
                {formatCurrency(hrDash.total_deductions, currency)}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900/60">
              <div className="text-[11.5px] text-amber-700 dark:text-amber-400">Pending Salary Approvals</div>
              <div className="text-[18px] font-bold font-mono text-amber-900 dark:text-amber-300 mt-0.5">
                {hrDash.pending_salary_approvals}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-[#0D172B] border border-slate-200/80 dark:border-[#223559]">
              <div className="text-[11.5px] text-slate-500 dark:text-slate-400">Pending Leaves / OT</div>
              <div className="text-[18px] font-bold font-mono text-slate-900 dark:text-white mt-0.5">
                {hrDash.pending_leaves} / {hrDash.pending_overtime}
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
