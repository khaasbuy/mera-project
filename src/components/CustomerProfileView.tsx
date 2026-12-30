import { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ArrowLeft,
  Download,
  FileSpreadsheet,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
  Printer,
  Search,
} from 'lucide-react';
import { MachineSlipA5Document } from './MachineSlipA5';
import { Dialog } from './ui/Dialog';
import { StatusText } from './ui/StatusText';
import { apiFetch } from '../lib/api';
import { formatCurrency, formatDisplayDate } from '../lib/erpMath';
import {
  downloadInvoicePDF,
  exportCustomerLedgerExcel,
  exportCustomerLedgerPDF,
  exportCustomerProfilePDF,
  exportCustomerStatementPDF,
  exportInvoiceExcel,
  exportMachineSlipPDF,
  exportPaymentReceiptPDF,
} from '../lib/exports';
import { printDocument } from '../lib/print';
import type {
  CompanySettings,
  CustomerProfileData,
  Invoice,
  InvoiceItem,
  MachineSlip,
  Payment,
} from '../types/erp';

type ProfileTab =
  | 'overview'
  | 'orders'
  | 'invoices'
  | 'payments'
  | 'ledger'
  | 'documents';

const TABS: Array<{ id: ProfileTab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'orders', label: 'Job Orders' },
  { id: 'invoices', label: 'Invoices' },
  { id: 'payments', label: 'Payments' },
  { id: 'ledger', label: 'Ledger' },
  { id: 'documents', label: 'Documents' },
];

interface CustomerProfileViewProps {
  customerId: number;
  settings: Partial<CompanySettings>;
  onBack: () => void;
  onToast: (message: string, tone?: 'success' | 'error') => void;
  onOpenOrder?: (orderId: number) => void;
  onOpenInvoice?: (invoiceId: number) => void;
}

export function CustomerProfileView({
  customerId,
  settings,
  onBack,
  onToast,
  onOpenOrder,
  onOpenInvoice,
}: CustomerProfileViewProps) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';

  const [profile, setProfile] = useState<CustomerProfileData | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<ProfileTab>('overview');
  const [search, setSearch] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [slipPreview, setSlipPreview] = useState<MachineSlip | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    apiFetch<CustomerProfileData>(`/api/customers/${customerId}/profile`)
      .then((res) => {
        if (!cancelled) setProfile(res);
      })
      .catch((err) => {
        if (!cancelled) {
          onToast(err instanceof Error ? err.message : 'Failed to load customer profile', 'error');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [customerId, onToast]);

  async function loadFullInvoiceForExport(inv: Invoice): Promise<Invoice> {
    try {
      const detail = await apiFetch<{ invoice: Invoice; items: InvoiceItem[]; payments: Payment[] }>(
        `/api/invoices/${inv.id}`
      );
      return {
        ...detail.invoice,
        items: detail.items,
        payments: detail.payments,
      };
    } catch {
      if (!profile) return inv;
      const { customer } = profile;
      return {
        ...inv,
        customer_name: inv.customer_name || customer.name,
        customer_company: inv.customer_company || customer.company_name,
        customer_mobile: inv.customer_mobile || customer.mobile,
        customer_address: inv.customer_address || customer.address,
      };
    }
  }

  const q = search.trim().toLowerCase();

  const filteredOrders = useMemo(() => {
    if (!profile) return [];
    return profile.job_orders.filter((jo) => {
      if (fromDate && jo.order_date < fromDate) return false;
      if (toDate && jo.order_date > toDate) return false;
      if (q && !`${jo.order_number} ${jo.product_name} ${jo.status}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [profile, q, fromDate, toDate]);

  const filteredInvoices = useMemo(() => {
    if (!profile) return [];
    return profile.invoices.filter((inv) => {
      if (fromDate && inv.invoice_date < fromDate) return false;
      if (toDate && inv.invoice_date > toDate) return false;
      if (q && !`${inv.invoice_number} ${inv.order_number || ''} ${inv.status}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [profile, q, fromDate, toDate]);

  const filteredPayments = useMemo(() => {
    if (!profile) return [];
    return profile.payments.filter((p) => {
      if (fromDate && p.payment_date < fromDate) return false;
      if (toDate && p.payment_date > toDate) return false;
      if (q && !`${p.receipt_number} ${p.invoice_number || ''} ${p.method} ${p.reference_no}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [profile, q, fromDate, toDate]);

  const filteredLedger = useMemo(() => {
    if (!profile) return [];
    return profile.ledger.filter((row) => {
      if (fromDate && row.date < fromDate) return false;
      if (toDate && row.date > toDate) return false;
      if (q && !`${row.ref_number} ${row.entry_type} ${row.description}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [profile, q, fromDate, toDate]);

  const filteredSlips = useMemo(() => {
    if (!profile) return [];
    return (profile.machine_slips || []).filter((s) => {
      if (fromDate && s.slip_date < fromDate) return false;
      if (toDate && s.slip_date > toDate) return false;
      if (q && !`${s.slip_number} ${s.order_number} ${s.machine_name} ${s.operator_name}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [profile, q, fromDate, toDate]);

  if (loading) {
    return (
      <div className="space-y-4 max-w-[1440px] mx-auto">
        <div className="h-24 bg-white border border-slate-200 rounded-xl animate-pulse" />
        <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="max-w-[1440px] mx-auto bg-white border border-slate-200 rounded-xl p-10 text-center">
        <p className="text-slate-600 mb-4">Customer profile could not be loaded.</p>
        <button type="button" onClick={onBack} className="px-4 py-2 bg-[#1D4ED8] text-white rounded-lg text-[13px] font-medium cursor-pointer">
          Back to Customers
        </button>
      </div>
    );
  }

  const { customer, summary, monthly_sales } = profile;

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      {/* Top Action Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <button type="button" onClick={onBack} className="inline-flex items-center gap-2 text-[13.5px] font-medium text-slate-600 hover:text-slate-900 cursor-pointer w-fit">
          <ArrowLeft className="w-4 h-4" /> Back to Customers
        </button>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => exportCustomerProfilePDF(profile, settings, 'download')}
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Download className="w-4 h-4" /> Profile PDF
          </button>
          <button
            type="button"
            onClick={() => exportCustomerStatementPDF({ ...profile, ledger: filteredLedger }, settings, 'Selected Period', 'download')}
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Download className="w-4 h-4" /> Statement PDF
          </button>
          <button
            type="button"
            onClick={() => exportCustomerLedgerExcel({ ...profile, ledger: filteredLedger }, currency)}
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer whitespace-nowrap"
          >
            <FileSpreadsheet className="w-4 h-4" /> Excel Ledger
          </button>
          <button
            type="button"
            onClick={() => printDocument({ kind: 'customer-ledger', profile: { ...profile, ledger: filteredLedger }, settings })}
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Printer className="w-4 h-4" /> Print Ledger
          </button>
          <button
            type="button"
            onClick={() => exportCustomerLedgerPDF({ ...profile, ledger: filteredLedger }, settings, false)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-semibold rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Download className="w-4 h-4" /> Ledger PDF
          </button>
        </div>
      </div>

      {/* Customer Profile Header */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-slate-500 mb-1">
              <span className="font-mono font-semibold text-[#1D4ED8]">{customer.customer_code}</span>
              <span aria-hidden="true">·</span>
              <StatusText status={customer.is_active === 1 ? 'Active' : 'Inactive'} />
            </div>
            <h2 className="text-[24px] font-bold text-[#1E293B] tracking-tight">{customer.name}</h2>
            <p className="text-[14px] text-slate-600 mt-0.5">{customer.company_name || 'Individual Account'}</p>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 mt-3 text-[13px] text-slate-600">
              <span className="inline-flex items-center gap-1.5 font-mono">
                <Phone className="w-3.5 h-3.5 text-slate-400" /> {customer.mobile}
              </span>
              {customer.whatsapp && (
                <span className="inline-flex items-center gap-1.5 font-mono">
                  <MessageCircle className="w-3.5 h-3.5 text-slate-400" /> WA: {customer.whatsapp}
                </span>
              )}
              {customer.email && (
                <span className="inline-flex items-center gap-1.5">
                  <Mail className="w-3.5 h-3.5 text-slate-400" /> {customer.email}
                </span>
              )}
              {customer.address && (
                <span className="inline-flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-slate-400" /> {customer.address}
                </span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 lg:gap-6 shrink-0 pt-4 lg:pt-0 border-t lg:border-t-0 border-slate-100">
            <div>
              <div className="text-[12px] text-slate-500">Total Sales</div>
              <div className="text-[16px] font-bold font-mono tabular-nums text-slate-900 mt-0.5">{formatCurrency(summary.total_sales, currency)}</div>
            </div>
            <div>
              <div className="text-[12px] text-slate-500">Total Received</div>
              <div className="text-[16px] font-bold font-mono tabular-nums text-emerald-700 mt-0.5">{formatCurrency(summary.total_payments, currency)}</div>
            </div>
            <div>
              <div className="text-[12px] text-slate-500">Pending Balance</div>
              <div className={`text-[16px] font-bold font-mono tabular-nums mt-0.5 ${summary.pending_balance > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
                {formatCurrency(summary.pending_balance, currency)}
              </div>
            </div>
            <div>
              <div className="text-[12px] text-slate-500">Active Orders</div>
              <div className="text-[16px] font-bold font-mono tabular-nums text-[#1D4ED8] mt-0.5">{summary.active_orders}</div>
            </div>
          </div>
        </div>
      </section>

      {/* Tabs + Search / Date Filters */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-200 pb-2">
        <div className="flex items-center gap-1 overflow-x-auto">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`px-3.5 py-2 text-[13px] font-medium rounded-t-lg transition-colors cursor-pointer whitespace-nowrap shrink-0 border-b-2 ${
                activeTab === t.id ? 'border-[#1D4ED8] text-[#1D4ED8] bg-white' : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {activeTab !== 'overview' && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter records..."
                className="pl-8 pr-2.5 py-1.5 text-[12.5px] bg-white border border-slate-200 rounded-lg w-44"
              />
            </div>
            <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="px-2 py-1.5 text-[12px] bg-white border border-slate-200 rounded-lg" />
            <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="px-2 py-1.5 text-[12px] bg-white border border-slate-200 rounded-lg" />
          </div>
        )}
      </div>

      {/* Tab Content */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {activeTab === 'overview' && (
          <div className="p-6 space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-x-8 gap-y-4 text-[13px]">
              {[
                ['Customer Code', customer.customer_code],
                ['Company Name', customer.company_name || 'Individual Account'],
                ['Email', customer.email || '—'],
                ['Mobile / WhatsApp', [customer.mobile, customer.whatsapp].filter(Boolean).join(' / ')],
                ['Opening Balance', formatCurrency(customer.opening_balance, currency)],
                ['Registration Date', formatDisplayDate(customer.registration_date, dateFormat)],
                ['Completed Orders', String(summary.completed_orders)],
                ['Total Adjustments (Dr − Cr)', formatCurrency((summary.total_debit_adjustments || 0) - (summary.total_credit_adjustments || 0), currency)],
                ['Address', customer.address || '—'],
              ].map(([label, val]) => (
                <div key={label} className="pb-2.5 border-b border-slate-100">
                  <div className="text-[11.5px] text-slate-500">{label}</div>
                  <div className="font-medium text-slate-900 mt-0.5">{val}</div>
                </div>
              ))}
            </div>
            {customer.notes && (
              <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-[13px] text-slate-700">
                <strong className="text-slate-900">Account Notes:</strong> {customer.notes}
              </div>
            )}
            <div>
              <h3 className="text-[14.5px] font-semibold text-slate-900 mb-3">Monthly Sales vs Payments</h3>
              {monthly_sales.length === 0 ? (
                <div className="py-10 text-center text-[13px] text-slate-500">No sales activity recorded yet.</div>
              ) : (
                <div className="h-[250px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={monthly_sales}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                      <XAxis dataKey="month" tick={{ fill: '#64748B', fontSize: 12 }} axisLine={false} tickLine={false} />
                      <YAxis tick={{ fill: '#64748B', fontSize: 11 }} axisLine={false} tickLine={false} />
                      <Tooltip formatter={(v) => formatCurrency(Number(v), currency)} />
                      <Legend wrapperStyle={{ fontSize: 12 }} />
                      <Bar dataKey="sales" name="Invoiced Sales" fill="#172554" radius={[4, 4, 0, 0]} maxBarSize={42} />
                      <Bar dataKey="payments" name="Payments Received" fill="#10B981" radius={[4, 4, 0, 0]} maxBarSize={42} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'orders' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                  <th className="py-2.5 px-5">JO #</th>
                  <th className="py-2.5 px-4">Product</th>
                  <th className="py-2.5 px-4">Specs</th>
                  <th className="py-2.5 px-4 text-right">Qty</th>
                  <th className="py-2.5 px-4 text-right">Total</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-5 text-right">Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-[13px]">
                {filteredOrders.length === 0 ? (
                  <tr><td colSpan={7} className="py-10 text-center text-slate-500">No job orders found.</td></tr>
                ) : (
                  filteredOrders.map((jo) => (
                    <tr key={jo.id} className="hover:bg-slate-50">
                      <td className="py-3 px-5 whitespace-nowrap">
                        <button type="button" onClick={() => onOpenOrder?.(jo.id)} className="font-mono font-semibold text-[#1D4ED8] hover:underline cursor-pointer">
                          {jo.order_number}
                        </button>
                      </td>
                      <td className="py-3 px-4 font-medium text-slate-900">{jo.product_name}</td>
                      <td className="py-3 px-4 text-[12px] text-slate-600">{[jo.paper_type, jo.gsm, jo.finishing].filter(Boolean).join(' · ') || '—'}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">{jo.quantity.toLocaleString()} {jo.unit || 'Pcs'}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-medium">{formatCurrency(jo.total_amount, currency)}</td>
                      <td className="py-3 px-4"><StatusText status={jo.status} /></td>
                      <td className="py-3 px-5 text-right font-mono text-[12px] whitespace-nowrap">{formatDisplayDate(jo.order_date, dateFormat)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {activeTab === 'invoices' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                  <th className="py-2.5 px-5">Invoice #</th>
                  <th className="py-2.5 px-4">JO Ref</th>
                  <th className="py-2.5 px-4">Date</th>
                  <th className="py-2.5 px-4 text-right">Total</th>
                  <th className="py-2.5 px-4 text-right">Paid</th>
                  <th className="py-2.5 px-4 text-right">Balance</th>
                  <th className="py-2.5 px-5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-[13px]">
                {filteredInvoices.length === 0 ? (
                  <tr><td colSpan={7} className="py-10 text-center text-slate-500">No invoices found.</td></tr>
                ) : (
                  filteredInvoices.map((inv) => (
                    <tr key={inv.id} className="hover:bg-slate-50">
                      <td className="py-3 px-5 whitespace-nowrap">
                        <button type="button" onClick={() => onOpenInvoice?.(inv.id)} className="font-mono font-semibold text-[#1D4ED8] hover:underline cursor-pointer">
                          {inv.invoice_number}
                        </button>
                      </td>
                      <td className="py-3 px-4 font-mono text-[12px] text-slate-500">{inv.order_number || 'Direct'}</td>
                      <td className="py-3 px-4 font-mono text-[12px]">{formatDisplayDate(inv.invoice_date, dateFormat)}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">{formatCurrency(inv.total_amount, currency)}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700">{formatCurrency(inv.paid_amount, currency)}</td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-medium">{formatCurrency(Math.max(0, inv.total_amount - inv.paid_amount), currency)}</td>
                      <td className="py-3 px-5"><StatusText status={inv.status} /></td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {activeTab === 'payments' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                  <th className="py-2.5 px-5">Receipt #</th>
                  <th className="py-2.5 px-4">Date</th>
                  <th className="py-2.5 px-4">Invoice</th>
                  <th className="py-2.5 px-4">Method</th>
                  <th className="py-2.5 px-4">Reference</th>
                  <th className="py-2.5 px-5 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-[13px]">
                {filteredPayments.length === 0 ? (
                  <tr><td colSpan={6} className="py-10 text-center text-slate-500">No payments found.</td></tr>
                ) : (
                  filteredPayments.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50">
                      <td className="py-3 px-5 font-mono font-medium text-[#1D4ED8]">{p.receipt_number}</td>
                      <td className="py-3 px-4 font-mono text-[12px]">{formatDisplayDate(p.payment_date, dateFormat)}</td>
                      <td className="py-3 px-4 font-mono text-[12px] text-slate-600">{p.invoice_number || 'Advance / On Account'}</td>
                      <td className="py-3 px-4">{p.method}</td>
                      <td className="py-3 px-4 font-mono text-[12px] text-slate-500">{p.reference_no || '—'}</td>
                      <td className="py-3 px-5 text-right font-mono tabular-nums font-semibold text-emerald-700">{formatCurrency(p.amount, currency)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {activeTab === 'ledger' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                  <th className="py-2.5 px-5">Date</th>
                  <th className="py-2.5 px-4">Reference</th>
                  <th className="py-2.5 px-4">Type</th>
                  <th className="py-2.5 px-4">Description</th>
                  <th className="py-2.5 px-4 text-right">Debit</th>
                  <th className="py-2.5 px-4 text-right">Credit</th>
                  <th className="py-2.5 px-5 text-right">Balance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-[13px]">
                {filteredLedger.map((row) => (
                  <tr key={row.id} className={row.is_memo ? 'bg-slate-50/50 text-slate-500' : 'hover:bg-slate-50'}>
                    <td className="py-3 px-5 font-mono text-[12px] whitespace-nowrap">{formatDisplayDate(row.date, dateFormat)}</td>
                    <td className="py-3 px-4 font-mono text-[12px] font-medium text-[#1D4ED8] whitespace-nowrap">{row.ref_number}</td>
                    <td className="py-3 px-4 whitespace-nowrap">{row.entry_type}{row.is_memo ? ' (Memo)' : ''}</td>
                    <td className="py-3 px-4">{row.description}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums">{row.debit > 0 ? formatCurrency(row.debit, currency) : '—'}</td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700">{row.credit > 0 ? formatCurrency(row.credit, currency) : '—'}</td>
                    <td className="py-3 px-5 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">{formatCurrency(row.balance, currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {activeTab === 'documents' && (
          <div className="p-5 space-y-6">
            <div>
              <h3 className="text-[14px] font-semibold text-slate-900 mb-2.5">Machine Production Slips (Production-Only Copies)</h3>
              {filteredSlips.length === 0 ? (
                <p className="text-[13px] text-slate-500">No production slips generated for this customer yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                  {filteredSlips.map((s) => (
                    <div key={s.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-[13px]">
                      <div>
                        <span className="font-mono font-semibold text-[#1D4ED8]">{s.slip_number}</span>
                        <span className="text-slate-400 mx-2">·</span>
                        <span>{s.order_number} · {s.machine_name}</span>
                        <span className="text-slate-400 mx-2">·</span>
                        <span className="font-mono text-[12px] text-slate-500">{formatDisplayDate(s.slip_date, dateFormat)}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button type="button" onClick={() => setSlipPreview(s)} className="px-2.5 py-1 text-[12px] font-medium border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer transition-colors">Preview</button>
                        <button type="button" onClick={() => printDocument({ kind: 'machine-slip', slip: s, settings })} className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-medium border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer transition-colors"><Printer className="w-3 h-3" /> Print</button>
                        <button type="button" onClick={() => exportMachineSlipPDF(s, settings, false)} className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-semibold bg-[#172554] hover:bg-[#1E3A8A] text-white rounded-md cursor-pointer transition-colors"><Download className="w-3 h-3" /> A5 PDF</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <h3 className="text-[14px] font-semibold text-slate-900 mb-2.5">Invoices</h3>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                {filteredInvoices.map((inv) => (
                  <div key={inv.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-[13px]">
                    <div>
                      <span className="font-mono font-semibold text-[#1D4ED8]">{inv.invoice_number}</span>
                      <span className="text-slate-400 mx-2">·</span>
                      <span className="font-mono text-[12px] text-slate-500">{formatDisplayDate(inv.invoice_date, dateFormat)}</span>
                      <span className="text-slate-400 mx-2">·</span>
                      <StatusText status={inv.status} />
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => printDocument({ kind: 'invoice', invoice: { ...inv, customer_name: customer.name, customer_company: customer.company_name, customer_mobile: customer.mobile, customer_address: customer.address }, settings })}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                      >
                        <Printer className="w-3 h-3" /> Print
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          void loadFullInvoiceForExport(inv)
                            .then((fullInv) => downloadInvoicePDF(fullInv, settings))
                            .then((res) => {
                              if (!res.cancelled) onToast(`Saved ${res.filename}.`, 'success');
                            })
                            .catch((err) => {
                              onToast(err instanceof Error ? err.message : 'Failed to download invoice PDF', 'error');
                            });
                        }}
                        className="px-2.5 py-1 text-[12px] border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                      >
                        Download PDF
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          void loadFullInvoiceForExport(inv)
                            .then((fullInv) => exportInvoiceExcel(fullInv, settings))
                            .then((res) => {
                              if (!res.cancelled) onToast(`Saved ${res.filename}.`, 'success');
                            })
                            .catch((err) => {
                              onToast(err instanceof Error ? err.message : 'Failed to export invoice Excel', 'error');
                            });
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                      >
                        <FileSpreadsheet className="w-3 h-3" /> Excel
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h3 className="text-[14px] font-semibold text-slate-900 mb-2.5">Payment Receipts</h3>
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                {filteredPayments.map((p) => (
                  <div key={p.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-[13px]">
                    <div>
                      <span className="font-mono font-semibold text-[#1D4ED8]">{p.receipt_number}</span>
                      <span className="text-slate-400 mx-2">·</span>
                      <span>{p.method}</span>
                      <span className="text-slate-400 mx-2">·</span>
                      <span className="font-mono text-emerald-700 font-semibold">{formatCurrency(p.amount, currency)}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => printDocument({ kind: 'payment-receipt', payment: { ...p, customer_name: customer.name, customer_company: customer.company_name, customer_mobile: customer.mobile }, settings })}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                      >
                        <Printer className="w-3 h-3" /> Print
                      </button>
                      <button
                        type="button"
                        onClick={() => exportPaymentReceiptPDF({ ...p, customer_name: customer.name, customer_company: customer.company_name, customer_mobile: customer.mobile }, settings, false)}
                        className="px-2.5 py-1 text-[12px] border border-slate-300 rounded hover:bg-slate-50 cursor-pointer"
                      >
                        Download Receipt
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Production-only A5 Machine Slip Preview */}
      <Dialog
        open={Boolean(slipPreview)}
        onClose={() => setSlipPreview(null)}
        title={slipPreview ? `Production Slip — ${slipPreview.slip_number}` : 'Production Slip'}
        description="Standard A5 press-floor copy (148 × 210 mm). Financial details are strictly excluded."
        maxWidthClass="max-w-2xl"
      >
        {slipPreview && (
          <div className="space-y-4">
            <MachineSlipA5Document slip={slipPreview} settings={settings} mode="preview" />

            <div className="no-print flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => printDocument({ kind: 'machine-slip', slip: slipPreview, settings })}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-medium border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50 cursor-pointer transition-colors"
              >
                <Printer className="w-3.5 h-3.5" /> Print Slip
              </button>
              <button
                type="button"
                onClick={() => exportMachineSlipPDF(slipPreview, settings, false)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[12.5px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer transition-colors"
              >
                <Download className="w-3.5 h-3.5" /> Download A5 PDF
              </button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
