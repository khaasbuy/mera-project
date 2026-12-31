import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { OfficialLogo } from './BrandMark';
import { EmployeeAvatar } from './EmployeeAvatar';
import { MachineSlipA5Document } from './MachineSlipA5';
import { formatCurrency, formatDisplayDate } from '../lib/erpMath';
import { resolveInvoiceItemSpecFields } from '../lib/invoiceFields';
import { calculatePaymentsTotal, formatPaymentDateRangeLabel } from '../lib/paymentReport';
import { normalizePurchaseItems } from '../lib/purchaseMath';
import {
  EMPTY_FILTER_MESSAGE,
  deriveAccountPaymentStatus,
  derivePaymentStatus,
  formatDateRangeLabel,
} from '../lib/reportFilters';
import {
  clearPrintDocument,
  subscribePrintDocument,
  type AnalyticsPrintTab,
  type PrintableDocument,
} from '../lib/print';
import { buildInvoiceBaseFilename } from '../lib/invoiceFilename';
import {
  formatAttendanceStatusLabel,
  formatMinutesDuration,
  formatTime12Hour,
  formatWorkDuration,
} from '../lib/attendanceMath';
import type {
  AnalyticsReportData,
  AttendanceDailyRow,
  AttendanceMonthlyResponse,
  AttendanceMonthSummary,
  AttendanceRecord,
  CompanySettings,
  Customer,
  CustomerProfileData,
  DashboardData,
  Employee,
  Expense,
  Invoice,
  JobOrder,
  JobOrderItem,
  LedgerEntry,
  MachineSlip,
  Payment,
  Purchase,
  SalaryPayment,
  Supplier,
  SupplierLedgerEntry,
} from '../types/erp';

const REPORT_LABELS: Record<AnalyticsPrintTab, string> = {
  overview: 'Overview & P&L Report',
  customers: 'Customer Sales Report',
  products: 'Product Sales Report',
  production: 'Machines & Jobs Report',
  pending: 'Pending Payments Report',
  expenses: 'Expenses Report',
  salaries: 'Salaries Report',
  suppliers: 'Suppliers & Purchases Report',
  methods: 'Payment Methods Report',
};

function PrintHeader({
  title,
  settings,
  docRef,
  docDate,
  subtitle,
}: {
  title: string;
  settings: Partial<CompanySettings>;
  docRef?: string;
  docDate?: string;
  subtitle?: string;
}) {
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const contactLine1 = settings.address || settings.tagline || 'Customized Printing Solutions';
  const contactLine2 = [
    settings.phone ? `Tel: ${settings.phone}` : '',
    settings.whatsapp && settings.whatsapp !== settings.phone ? `WA: ${settings.whatsapp}` : '',
    settings.email || '',
    settings.ntn_number ? `NTN: ${settings.ntn_number}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const companyName = settings.company_name || 'US Printings';
  return (
    <header className="flex items-start justify-between gap-6 pb-3 mb-4 border-b border-[#1D4ED8]">
      <div className="min-w-0">
        <OfficialLogo className="h-9 w-auto mb-1" />
        <p className="text-[10.5px] font-bold text-[#172554] leading-tight">{companyName}</p>
        <p className="text-[9.5px] text-slate-600 leading-snug mt-0.5">{contactLine1}</p>
        {contactLine2 && <p className="text-[9px] text-slate-500 leading-snug mt-0.5">{contactLine2}</p>}
      </div>
      <div className="text-right shrink-0">
        <h1 className="text-[15.5px] font-bold tracking-tight text-[#172554] uppercase leading-tight">{title}</h1>
        {docRef && <p className="text-[10.5px] font-mono font-bold text-[#1D4ED8] mt-1">{docRef}</p>}
        {subtitle && <p className="text-[9.5px] text-slate-600 mt-0.5">{subtitle}</p>}
        <p className="text-[9px] text-slate-500 mt-0.5">
          {docDate ? `Issued: ${formatDisplayDate(docDate, dateFormat)}` : `Issued: ${formatDisplayDate(new Date().toISOString().slice(0, 10), dateFormat)}`}
        </p>
      </div>
    </header>
  );
}

function PrintFooter({ settings }: { settings: Partial<CompanySettings> }) {
  const footerText =
    settings.invoice_footer ||
    [
      settings.company_name || 'US Printings',
      settings.phone ? `Tel: ${settings.phone}` : '',
      settings.email || '',
    ]
      .filter(Boolean)
      .join('  ·  ') + '  —  Computer-generated document.';
  return (
    <footer className="mt-6 pt-2 border-t border-slate-300 text-[9px] text-slate-500 flex items-center justify-between gap-4">
      <span className="truncate">{footerText}</span>
      <span className="font-semibold text-slate-600 shrink-0">{settings.company_name || 'US Printings'}</span>
    </footer>
  );
}

function InfoGrid({ items }: { items: Array<{ label: string; value: string; mono?: boolean }> }) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4 p-3 rounded-sm bg-[#F8FAFC] border border-slate-200 border-l-[3px] border-l-[#1D4ED8]">
      {items.map((it) => (
        <div key={it.label} className="min-w-0">
          <div className="text-[8.5px] uppercase tracking-wider font-bold text-[#1D4ED8]">{it.label}</div>
          <div className={`text-[10.5px] font-semibold text-slate-900 mt-0.5 break-words ${it.mono ? 'font-mono tabular-nums' : ''}`}>
            {it.value || '—'}
          </div>
        </div>
      ))}
    </div>
  );
}

function SimpleTable({
  headers,
  rows,
  alignRight = [],
  emptyText = 'No records available.',
  footerRow,
}: {
  headers: string[];
  rows: Array<Array<ReactNode>>;
  alignRight?: number[];
  emptyText?: string;
  footerRow?: Array<ReactNode>;
}) {
  return (
    <table className="print-table w-full text-left border-collapse border border-slate-200 text-[10px]">
      <thead>
        <tr className="bg-[#172554] text-white">
          {headers.map((h, i) => (
            <th
              key={h}
              className={`py-2 px-2.5 font-bold border border-[#172554] whitespace-nowrap text-[9.5px] tracking-wide ${
                alignRight.includes(i) ? 'text-right' : 'text-left'
              }`}
            >
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 ? (
          <tr>
            <td colSpan={headers.length} className="py-6 px-3 text-center text-slate-500 border border-slate-200">
              {emptyText}
            </td>
          </tr>
        ) : (
          rows.map((row, ri) => (
            <tr key={ri} className={ri % 2 === 1 ? 'bg-[#F8FAFC]' : 'bg-white'}>
              {row.map((cell, ci) => (
                <td
                  key={ci}
                  className={`py-1.5 px-2.5 border border-slate-200 align-top ${
                    alignRight.includes(ci) ? 'text-right font-mono tabular-nums whitespace-nowrap' : ''
                  }`}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))
        )}
      </tbody>
      {footerRow && rows.length > 0 && (
        <tfoot>
          <tr className="bg-[#EFF6FF] font-bold text-[#172554]">
            {footerRow.map((cell, ci) => (
              <td
                key={ci}
                className={`py-2 px-2.5 border border-[#BFDBFE] ${
                  alignRight.includes(ci) ? 'text-right font-mono tabular-nums whitespace-nowrap' : ''
                }`}
              >
                {cell}
              </td>
            ))}
          </tr>
        </tfoot>
      )}
    </table>
  );
}

function MachineSlipPrintView({ slip, settings }: { slip: MachineSlip; settings: Partial<CompanySettings> }) {
  return <MachineSlipA5Document slip={slip} settings={settings} mode="print" />;
}

function JobOrderPrintView({ order, items, settings }: { order: JobOrder; items: JobOrderItem[]; settings: Partial<CompanySettings> }) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const subtotal = Number(order.subtotal ?? items.reduce((s, it) => s + Number(it.line_total || it.quantity * it.unit_rate), 0));
  const discount = Number(order.discount_amount ?? 0);
  const total = Number(order.total_amount ?? subtotal - discount);
  const advance = Number(order.advance_received ?? 0);
  const paid = Number(order.total_paid ?? advance);
  const remaining = Math.max(0, Number(order.remaining_balance ?? total - paid));

  return (
    <div className="print-standard-page">
      <PrintHeader title="Job Order" settings={settings} docRef={order.order_number} docDate={order.order_date} subtitle={`Status: ${order.status} · Priority: ${order.priority}`} />
      <InfoGrid
        items={[
          { label: 'Customer', value: order.customer_company ? `${order.customer_company} (${order.customer_name || ''})` : order.customer_name || '—' },
          { label: 'Mobile', value: order.customer_mobile || '—', mono: true },
          { label: 'Order Date', value: formatDisplayDate(order.order_date, dateFormat), mono: true },
          { label: 'Due Date', value: formatDisplayDate(order.due_date, dateFormat), mono: true },
          { label: 'Assigned Machine', value: order.machine_name || 'Unassigned' },
          { label: 'Operator', value: order.assigned_operator || '—' },
          { label: 'Linked Invoice', value: order.invoice_number || 'Not Invoiced', mono: true },
          { label: 'Address', value: order.customer_address || '—' },
        ]}
      />
      <SimpleTable
        headers={['#', 'Product & Specifications', 'Qty', 'Unit Rate', 'Amount']}
        alignRight={[2, 3, 4]}
        rows={items.map((it, idx) => {
          const specs = [
            it.custom_width || it.custom_height ? `Size: ${it.custom_width || '?'}×${it.custom_height || '?'}` : '',
            it.paper_type,
            it.gsm,
            it.paper_size,
            it.printing_colours,
            it.printing_sides,
            it.finishing,
          ].filter(Boolean).join(' · ');
          return [
            String(idx + 1),
            <div>
              <div className="font-semibold text-slate-900">{it.product_name}</div>
              {specs && <div className="text-[9.5px] text-slate-600 mt-0.5">{specs}</div>}
              {it.special_instructions && <div className="text-[9.5px] italic text-slate-700 mt-0.5">Note: {it.special_instructions}</div>}
            </div>,
            `${Number(it.quantity).toLocaleString()} ${it.unit || 'pcs'}`,
            order.financials_restricted ? '—' : formatCurrency(it.unit_rate, currency),
            order.financials_restricted ? '—' : formatCurrency(it.line_total ?? it.quantity * it.unit_rate, currency),
          ];
        })}
      />
      {!order.financials_restricted && (
        <div className="flex justify-end mt-4">
          <div className="w-[260px] border border-slate-300 rounded-md overflow-hidden text-[11px]">
            <div className="flex justify-between px-3 py-1.5 border-b border-slate-200"><span className="text-slate-600">Subtotal</span><span className="font-mono">{formatCurrency(subtotal, currency)}</span></div>
            {discount > 0 && <div className="flex justify-between px-3 py-1.5 border-b border-slate-200"><span className="text-slate-600">Discount</span><span className="font-mono">-{formatCurrency(discount, currency)}</span></div>}
            <div className="flex justify-between px-3 py-1.5 border-b border-slate-300 bg-slate-100 font-bold"><span>Order Total</span><span className="font-mono text-[#1D4ED8]">{formatCurrency(total, currency)}</span></div>
            <div className="flex justify-between px-3 py-1.5 border-b border-slate-200"><span className="text-slate-600">Paid / Advance</span><span className="font-mono text-emerald-700">{formatCurrency(paid, currency)}</span></div>
            <div className="flex justify-between px-3 py-1.5 font-bold bg-amber-50"><span>Remaining Balance</span><span className="font-mono text-amber-800">{formatCurrency(remaining, currency)}</span></div>
          </div>
        </div>
      )}
      {order.notes && (
        <div className="mt-4 p-2.5 rounded border border-slate-200 bg-slate-50 text-[10.5px]">
          <span className="font-semibold text-slate-800">Notes: </span>{order.notes}
        </div>
      )}
      <div className="grid grid-cols-3 gap-8 mt-10 text-center text-[10px] text-slate-600">
        <div className="border-t border-slate-400 pt-1">Prepared By</div>
        <div className="border-t border-slate-400 pt-1">Production Manager</div>
        <div className="border-t border-slate-400 pt-1">Customer Approval</div>
      </div>
      <PrintFooter settings={settings} />
    </div>
  );
}

function DeliveryDocPrintView({ order, items, settings }: { order: JobOrder; items: JobOrderItem[]; settings: Partial<CompanySettings> }) {
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  return (
    <div className="print-standard-page">
      <PrintHeader title="Delivery Challan" settings={settings} docRef={order.order_number} docDate={new Date().toISOString().slice(0, 10)} subtitle={`Due Date: ${formatDisplayDate(order.due_date, dateFormat)}`} />
      <InfoGrid
        items={[
          { label: 'Deliver To', value: order.customer_company ? `${order.customer_company} (${order.customer_name || ''})` : order.customer_name || '—' },
          { label: 'Contact', value: order.customer_mobile || '—', mono: true },
          { label: 'Address', value: order.customer_address || '—' },
          { label: 'Order Ref', value: order.order_number, mono: true },
        ]}
      />
      <SimpleTable
        headers={['#', 'Item / Print Description', 'Paper / Finishing Specs', 'Dispatched Qty', 'Received OK']}
        alignRight={[3]}
        rows={items.map((it, idx) => [
          String(idx + 1),
          <span className="font-semibold">{it.product_name}</span>,
          [it.paper_type, it.gsm, it.paper_size, it.printing_colours, it.finishing].filter(Boolean).join(' · ') || '—',
          `${Number(it.quantity).toLocaleString()} ${it.unit || 'pcs'}`,
          '[  ] Yes',
        ])}
      />
      {order.notes && (
        <div className="mt-4 p-2.5 rounded border border-slate-200 bg-slate-50 text-[10.5px]">
          <span className="font-semibold">Delivery Notes: </span>{order.notes}
        </div>
      )}
      <div className="grid grid-cols-2 gap-16 mt-14 text-center text-[10.5px] text-slate-700">
        <div className="border-t border-slate-500 pt-1">Dispatched By (US Printings)</div>
        <div className="border-t border-slate-500 pt-1">Received By (Name, Sign &amp; Stamp)</div>
      </div>
      <PrintFooter settings={settings} />
    </div>
  );
}

function InvoicePrintView({ invoice, settings }: { invoice: Invoice; settings: Partial<CompanySettings> }) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const items = invoice.items || [];
  const payments = invoice.payments || [];
  const advancePaid =
    invoice.advance_amount ??
    payments
      .filter((p) => (p.payment_type || 'Payment') === 'Advance')
      .reduce((s, p) => s + Number(p.amount || 0), 0);
  const additionalPaid = Math.max(0, Math.round((invoice.paid_amount - advancePaid) * 100) / 100);
  const balance = Math.max(0, Math.round((invoice.total_amount - invoice.paid_amount) * 100) / 100);

  return (
    <div className="print-standard-page">
      <PrintHeader title="Commercial Invoice" settings={settings} docRef={invoice.invoice_number} docDate={invoice.invoice_date} subtitle={`Status: ${invoice.status}`} />
      <InfoGrid
        items={[
          { label: 'Bill To', value: invoice.customer_company ? `${invoice.customer_company} (${invoice.customer_name || ''})` : invoice.customer_name || '—' },
          { label: 'Phone', value: invoice.customer_mobile || '—', mono: true },
          { label: 'Invoice Date', value: formatDisplayDate(invoice.invoice_date, dateFormat), mono: true },
          { label: 'Due Date', value: formatDisplayDate(invoice.due_date, dateFormat), mono: true },
          { label: 'Job Order Ref', value: invoice.order_number || 'Direct Invoice', mono: true },
          { label: 'Address', value: invoice.customer_address || '—' },
        ]}
      />
      <SimpleTable
        headers={['#', 'Item / Description', 'Qty', 'Rate', 'Line Total']}
        alignRight={[2, 3, 4]}
        rows={items.map((it, idx) => {
          const specFields = resolveInvoiceItemSpecFields(it);
          return [
            String(idx + 1),
            <div>
              <div className="font-semibold text-slate-900">{it.product_name}</div>
              {specFields.length > 0 ? (
                <div className="mt-1 space-y-0.5 text-[9.2px] leading-snug text-slate-600">
                  {specFields.map((f, fIdx) => (
                    <div key={fIdx}>
                      <span className="font-semibold text-slate-700">{f.label}:</span> {f.value}
                    </div>
                  ))}
                </div>
              ) : (
                it.description && <div className="text-[9.5px] text-slate-600">{it.description}</div>
              )}
            </div>,
            `${Number(it.quantity).toLocaleString()} ${it.unit || 'pcs'}`,
            formatCurrency(it.unit_rate, currency),
            formatCurrency(it.line_total ?? it.quantity * it.unit_rate, currency),
          ];
        })}
      />
      <div className="flex justify-end mt-4">
        <div className="w-[270px] border border-slate-200 rounded-sm overflow-hidden text-[10.5px]">
          <div className="flex justify-between px-3 py-1.5 border-b border-slate-200"><span className="text-slate-600">Subtotal</span><span className="font-mono tabular-nums">{formatCurrency(invoice.subtotal, currency)}</span></div>
          {invoice.discount_amount > 0 && <div className="flex justify-between px-3 py-1.5 border-b border-slate-200"><span className="text-slate-600">Discount</span><span className="font-mono tabular-nums text-rose-700">- {formatCurrency(invoice.discount_amount, currency)}</span></div>}
          {invoice.tax_amount > 0 && <div className="flex justify-between px-3 py-1.5 border-b border-slate-200"><span className="text-slate-600">Tax</span><span className="font-mono tabular-nums">{formatCurrency(invoice.tax_amount, currency)}</span></div>}
          <div className="flex justify-between px-3 py-1.5 border-b border-[#BFDBFE] bg-[#EFF6FF] font-bold text-[#172554]"><span>Grand Total</span><span className="font-mono tabular-nums">{formatCurrency(invoice.total_amount, currency)}</span></div>
          {advancePaid > 0 && (
            <div className="flex justify-between px-3 py-1.5 border-b border-slate-200"><span className="text-slate-600">Advance Payment</span><span className="font-mono tabular-nums text-emerald-700">{formatCurrency(advancePaid, currency)}</span></div>
          )}
          {advancePaid > 0 && additionalPaid > 0 && (
            <div className="flex justify-between px-3 py-1.5 border-b border-slate-200"><span className="text-slate-600">Additional Payments</span><span className="font-mono tabular-nums text-emerald-700">{formatCurrency(additionalPaid, currency)}</span></div>
          )}
          <div className="flex justify-between px-3 py-1.5 border-b border-slate-200 font-semibold"><span className="text-slate-700">Total Received</span><span className="font-mono tabular-nums text-emerald-700">{formatCurrency(invoice.paid_amount, currency)}</span></div>
          <div className={`flex justify-between px-3 py-1.5 font-bold ${balance > 0 ? 'bg-[#FFFBEB] text-[#B45309]' : 'bg-[#F0FDF4] text-[#15803D]'}`}><span>Remaining Balance</span><span className="font-mono tabular-nums">{formatCurrency(balance, currency)}</span></div>
        </div>
      </div>
      {payments.length > 0 && (
        <div className="mt-5">
          <h3 className="text-[11px] font-bold uppercase tracking-wider text-slate-700 mb-1.5">Payment History</h3>
          <SimpleTable
            headers={['Receipt #', 'Date', 'Type', 'Method', 'Reference', 'Amount']}
            alignRight={[5]}
            rows={payments.map((p) => [
              p.receipt_number,
              formatDisplayDate(p.payment_date, dateFormat),
              p.payment_type || 'Payment',
              p.method,
              p.reference_no || '—',
              formatCurrency(p.amount, currency),
            ])}
          />
        </div>
      )}
      {invoice.notes && (
        <div className="mt-4 p-2.5 rounded border border-slate-200 bg-slate-50 text-[10.5px]">
          <span className="font-semibold">Notes: </span>{invoice.notes}
        </div>
      )}
      <div className="grid grid-cols-2 gap-16 mt-12 text-center text-[10px] text-slate-600">
        <div className="border-t border-slate-400 pt-1">Authorized Signature</div>
        <div className="border-t border-slate-400 pt-1">Customer Signature</div>
      </div>
      <PrintFooter settings={settings} />
    </div>
  );
}

function PaymentReceiptPrintView({ payment, settings }: { payment: Payment; settings: Partial<CompanySettings> }) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  return (
    <div className="print-standard-page">
      <PrintHeader title="Payment Receipt" settings={settings} docRef={payment.receipt_number} docDate={payment.payment_date} subtitle={payment.payment_type || 'Payment'} />
      <div className="mb-4 p-4 rounded-lg border-2 border-emerald-600 bg-emerald-50 flex items-center justify-between gap-4">
        <div>
          <div className="text-[10.5px] uppercase tracking-wider font-semibold text-emerald-800">Amount Received</div>
          <div className="text-[11px] text-emerald-700 mt-0.5">Via {payment.method}{payment.reference_no ? ` · Ref: ${payment.reference_no}` : ''}</div>
        </div>
        <div className="text-[24px] font-bold font-mono tabular-nums text-emerald-800">
          {formatCurrency(payment.amount, currency)}
        </div>
      </div>
      <InfoGrid
        items={[
          { label: 'Received From', value: payment.customer_company ? `${payment.customer_company} (${payment.customer_name || ''})` : payment.customer_name || '—' },
          { label: 'Phone', value: payment.customer_mobile || '—', mono: true },
          { label: 'Payment Date', value: formatDisplayDate(payment.payment_date, dateFormat), mono: true },
          { label: 'Linked Invoice', value: payment.invoice_number || (payment.order_number ? `${payment.payment_type || 'Advance'} · ${payment.order_number}` : 'Advance / On Account'), mono: true },
          { label: 'Method', value: payment.method },
          { label: 'Reference #', value: payment.reference_no || '—', mono: true },
        ]}
      />
      {payment.notes && (
        <div className="p-3 rounded border border-slate-200 bg-slate-50 text-[11px] mb-4">
          <span className="font-semibold">Notes: </span>{payment.notes}
        </div>
      )}
      <div className="grid grid-cols-2 gap-16 mt-14 text-center text-[10.5px] text-slate-700">
        <div className="border-t border-slate-500 pt-1">Received By (US Printings)</div>
        <div className="border-t border-slate-500 pt-1">Payer / Customer Signature</div>
      </div>
      <PrintFooter settings={settings} />
    </div>
  );
}

function CustomersReportPrintView({
  customers,
  settings,
  typeFilter,
  statusFilter,
  paymentStatusFilter,
  fromDate,
  toDate,
}: {
  customers: Customer[];
  settings: Partial<CompanySettings>;
  typeFilter?: string;
  statusFilter?: string;
  paymentStatusFilter?: string;
  fromDate?: string;
  toDate?: string;
}) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const totalInvoiced = customers.reduce((s, c) => s + Number(c.total_invoiced || 0), 0);
  const totalPaid = customers.reduce((s, c) => s + Number(c.total_paid || 0), 0);
  const totalPending = customers.reduce((s, c) => s + Number(c.pending_balance ?? c.opening_balance ?? 0), 0);
  const rangeLabel = formatDateRangeLabel(fromDate, toDate, dateFormat);
  return (
    <div className="print-standard-page print-landscape">
      <PrintHeader title="Customers Report" settings={settings} subtitle={`${customers.length} Customer(s)`} />
      <InfoGrid
        items={[
          { label: 'Account Status', value: !statusFilter || statusFilter === 'all' ? 'All' : statusFilter },
          { label: 'Payment Status', value: !paymentStatusFilter || paymentStatusFilter === 'all' ? 'All Statuses' : paymentStatusFilter },
          { label: 'Date Range', value: rangeLabel },
          { label: 'Total Invoiced', value: formatCurrency(totalInvoiced, currency), mono: true },
          { label: 'Total Paid', value: formatCurrency(totalPaid, currency), mono: true },
          { label: 'Total Pending', value: formatCurrency(totalPending, currency), mono: true },
        ]}
      />
      <SimpleTable
        headers={['Code', 'Customer', 'Company', 'Mobile', 'Email', 'Registered', 'Invoiced', 'Paid', 'Pending', 'Status']}
        alignRight={[6, 7, 8]}
        emptyText={EMPTY_FILTER_MESSAGE}
        rows={customers.map((c) => {
          const payStatus =
            c.payment_status ||
            deriveAccountPaymentStatus(
              Number(c.total_invoiced || 0) + Number(c.total_adjustments || 0),
              Number(c.opening_balance || 0),
              Number(c.total_paid || 0)
            );
          return [
            c.customer_code,
            c.name,
            c.company_name || '—',
            c.mobile || '—',
            c.email || '—',
            formatDisplayDate(c.registration_date, dateFormat),
            formatCurrency(c.total_invoiced || 0, currency),
            formatCurrency(c.total_paid || 0, currency),
            formatCurrency(c.pending_balance ?? c.opening_balance ?? 0, currency),
            `${c.is_active === 1 ? 'Active' : 'Inactive'} · ${payStatus}`,
          ];
        })}
        footerRow={[
          'Total',
          `${customers.length} customer(s)`,
          '', '', '', '',
          formatCurrency(totalInvoiced, currency),
          formatCurrency(totalPaid, currency),
          formatCurrency(totalPending, currency),
          '',
        ]}
      />
      <PrintFooter settings={settings} />
    </div>
  );
}

function JobOrdersReportPrintView({
  orders,
  settings,
  statusFilter,
  paymentStatusFilter,
  fromDate,
  toDate,
  showFinancials = true,
}: {
  orders: JobOrder[];
  settings: Partial<CompanySettings>;
  statusFilter?: string;
  paymentStatusFilter?: string;
  fromDate?: string;
  toDate?: string;
  showFinancials?: boolean;
}) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const rangeLabel = formatDateRangeLabel(fromDate, toDate, dateFormat);
  const activeOrders = orders.filter((o) => o.status !== 'Cancelled');
  const totalSales = activeOrders.reduce((s, o) => s + Number(o.total_amount || 0), 0);
  const totalPaid = activeOrders.reduce((s, o) => s + Number(o.total_paid || 0), 0);
  const totalRem = activeOrders.reduce(
    (s, o) => s + Math.max(0, Number(o.remaining_balance ?? Number(o.total_amount || 0) - Number(o.total_paid || 0))),
    0
  );

  const infoItems = [
    { label: 'Order Status', value: !statusFilter || statusFilter === 'all' ? 'All Statuses' : statusFilter },
    ...(showFinancials
      ? [{ label: 'Payment Status', value: !paymentStatusFilter || paymentStatusFilter === 'all' ? 'All Statuses' : paymentStatusFilter }]
      : []),
    { label: 'Date Range', value: rangeLabel },
    { label: 'Total Orders', value: String(orders.length), mono: true },
    ...(showFinancials
      ? [
          { label: 'Total Value', value: formatCurrency(totalSales, currency), mono: true },
          { label: 'Total Received', value: formatCurrency(totalPaid, currency), mono: true },
          { label: 'Total Remaining', value: formatCurrency(totalRem, currency), mono: true },
        ]
      : []),
  ];

  return (
    <div className="print-standard-page print-landscape">
      <PrintHeader
        title={showFinancials ? 'Sales & Job Orders Report' : 'Job Orders Report'}
        settings={settings}
        subtitle={`${orders.length} Order(s)`}
      />
      <InfoGrid items={infoItems} />
      {showFinancials ? (
        <SimpleTable
          headers={['Order #', 'Date', 'Customer', 'Product / Job', 'Qty', 'Total', 'Paid', 'Remaining', 'Order Status', 'Payment']}
          alignRight={[4, 5, 6, 7]}
          emptyText={EMPTY_FILTER_MESSAGE}
          rows={orders.map((o) => {
            const rem = Math.max(0, Number(o.remaining_balance ?? Number(o.total_amount || 0) - Number(o.total_paid || 0)));
            const payStatus = o.payment_status || derivePaymentStatus(o.total_amount, o.total_paid || 0, o.status);
            return [
              o.order_number,
              formatDisplayDate(o.order_date, dateFormat),
              o.customer_name || '—',
              o.product_name,
              String(o.quantity || 0),
              formatCurrency(o.total_amount, currency),
              formatCurrency(o.total_paid || 0, currency),
              formatCurrency(rem, currency),
              o.status,
              payStatus,
            ];
          })}
          footerRow={[
            'Total',
            '',
            `${activeOrders.length} active`,
            '',
            '',
            formatCurrency(totalSales, currency),
            formatCurrency(totalPaid, currency),
            formatCurrency(totalRem, currency),
            '',
            '',
          ]}
        />
      ) : (
        <SimpleTable
          headers={['Order #', 'Date', 'Due Date', 'Customer', 'Product / Job', 'Qty', 'Machine', 'Status']}
          alignRight={[5]}
          emptyText={EMPTY_FILTER_MESSAGE}
          rows={orders.map((o) => [
            o.order_number,
            formatDisplayDate(o.order_date, dateFormat),
            o.due_date ? formatDisplayDate(o.due_date, dateFormat) : '—',
            o.customer_name || '—',
            o.product_name,
            String(o.quantity || 0),
            o.machine_name || 'Unassigned',
            o.status,
          ])}
        />
      )}
      <PrintFooter settings={settings} />
    </div>
  );
}

function CustomerLedgerPrintView({
  profile,
  settings,
  entries,
  entryTypeFilter,
  fromDate,
  toDate,
  openingBalance,
  totalDebit,
  totalCredit,
  closingBalance,
}: {
  profile: CustomerProfileData;
  settings: Partial<CompanySettings>;
  entries?: LedgerEntry[];
  entryTypeFilter?: string;
  fromDate?: string;
  toDate?: string;
  openingBalance?: number;
  totalDebit?: number;
  totalCredit?: number;
  closingBalance?: number;
}) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const rows = entries ?? profile.ledger;
  const openVal = openingBalance ?? profile.summary.opening_balance;
  const drVal = totalDebit ?? rows.filter((e) => !e.is_memo).reduce((s, r) => s + Number(r.debit || 0), 0);
  const crVal = totalCredit ?? rows.filter((e) => !e.is_memo).reduce((s, r) => s + Number(r.credit || 0), 0);
  const closeVal = closingBalance ?? profile.summary.pending_balance;
  const rangeLabel = formatDateRangeLabel(fromDate, toDate, dateFormat);
  const typeLabel = !entryTypeFilter || entryTypeFilter === 'all' ? 'All Types' : entryTypeFilter;
  return (
    <div className="print-standard-page">
      <PrintHeader
        title="Customer Account Ledger"
        settings={settings}
        docRef={profile.customer.customer_code}
        subtitle={profile.customer.company_name || profile.customer.name}
      />
      <InfoGrid
        items={[
          { label: 'Customer', value: profile.customer.name },
          { label: 'Company', value: profile.customer.company_name || '—' },
          { label: 'Mobile', value: profile.customer.mobile || '—', mono: true },
          { label: 'Date Range', value: rangeLabel },
          { label: 'Transaction Type', value: typeLabel },
          { label: 'Opening Balance', value: formatCurrency(openVal, currency), mono: true },
          { label: 'Total Debit', value: formatCurrency(drVal, currency), mono: true },
          { label: 'Total Credit', value: formatCurrency(crVal, currency), mono: true },
          { label: 'Closing Balance', value: formatCurrency(closeVal, currency), mono: true },
        ]}
      />
      <SimpleTable
        headers={['Date', 'Ref #', 'Type', 'Description', 'Debit', 'Credit', 'Balance']}
        alignRight={[4, 5, 6]}
        emptyText={EMPTY_FILTER_MESSAGE}
        rows={rows.map((row) => [
          formatDisplayDate(row.date, dateFormat),
          row.ref_number,
          `${row.entry_type}${row.is_memo ? ' (Memo)' : ''}`,
          row.description,
          row.debit > 0 ? formatCurrency(row.debit, currency) : '—',
          row.credit > 0 ? formatCurrency(row.credit, currency) : '—',
          formatCurrency(row.balance, currency),
        ])}
        footerRow={[
          'Totals',
          '',
          '',
          `${rows.length} entry(s)`,
          formatCurrency(drVal, currency),
          formatCurrency(crVal, currency),
          formatCurrency(closeVal, currency),
        ]}
      />
      <PrintFooter settings={settings} />
    </div>
  );
}

function InvoicesReportPrintView({
  invoices,
  settings,
  statusFilter,
  fromDate,
  toDate,
}: {
  invoices: Invoice[];
  settings: Partial<CompanySettings>;
  statusFilter?: string;
  fromDate?: string;
  toDate?: string;
}) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const statusLabel = !statusFilter || statusFilter === 'all' ? 'All Statuses' : statusFilter;
  const rangeLabel = formatPaymentDateRangeLabel(fromDate, toDate, dateFormat);
  const totalGrand = Math.round(invoices.reduce((s, inv) => s + Number(inv.total_amount || 0), 0) * 100) / 100;
  const totalReceived = Math.round(invoices.reduce((s, inv) => s + Number(inv.paid_amount || 0), 0) * 100) / 100;
  const totalRemaining = Math.round(invoices.reduce((s, inv) => s + Math.max(0, Number(inv.total_amount || 0) - Number(inv.paid_amount || 0)), 0) * 100) / 100;

  return (
    <div className="print-standard-page">
      <PrintHeader title="Invoices Report" settings={settings} subtitle={`${invoices.length} Invoice(s)`} />
      <InfoGrid
        items={[
          { label: 'Payment Status', value: statusLabel },
          { label: 'Date Range', value: rangeLabel },
          { label: 'Total Grand Total', value: formatCurrency(totalGrand, currency), mono: true },
          { label: 'Total Received', value: formatCurrency(totalReceived, currency), mono: true },
          { label: 'Total Remaining', value: formatCurrency(totalRemaining, currency), mono: true },
        ]}
      />
      <SimpleTable
        headers={['Invoice #', 'Customer', 'JO Ref / Items', 'Date', 'Grand Total', 'Received', 'Remaining', 'Status']}
        alignRight={[4, 5, 6]}
        emptyText={EMPTY_FILTER_MESSAGE}
        rows={invoices.map((inv) => {
          const refItems = [inv.order_number, inv.product_summary || 'Commercial Printing'].filter(Boolean).join(' · ');
          const remaining = Math.max(0, Number(inv.total_amount || 0) - Number(inv.paid_amount || 0));
          return [
            inv.invoice_number,
            inv.customer_name || '—',
            refItems,
            formatDisplayDate(inv.invoice_date, dateFormat),
            formatCurrency(inv.total_amount, currency),
            formatCurrency(inv.paid_amount, currency),
            formatCurrency(remaining, currency),
            inv.status,
          ];
        })}
        footerRow={[
          'Total',
          `${invoices.length} invoice(s)`,
          '',
          '',
          formatCurrency(totalGrand, currency),
          formatCurrency(totalReceived, currency),
          formatCurrency(totalRemaining, currency),
          '',
        ]}
      />
      <PrintFooter settings={settings} />
    </div>
  );
}

function PaymentsReportPrintView({
  payments,
  settings,
  fromDate,
  toDate,
  methodFilter,
}: {
  payments: Payment[];
  settings: Partial<CompanySettings>;
  fromDate?: string;
  toDate?: string;
  methodFilter?: string;
}) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const total = calculatePaymentsTotal(payments);
  const rangeLabel = formatPaymentDateRangeLabel(fromDate, toDate, dateFormat);
  const methodLabel = !methodFilter || methodFilter === 'all' ? 'All Methods' : methodFilter;
  return (
    <div className="print-standard-page print-landscape">
      <PrintHeader title="Payments Received Report" settings={settings} subtitle={`${payments.length} Receipt(s)`} />
      <InfoGrid
        items={[
          { label: 'Payment Method', value: methodLabel },
          { label: 'Date Range', value: rangeLabel },
          { label: 'Total Receipts', value: String(payments.length), mono: true },
          { label: 'Total Received', value: formatCurrency(total, currency), mono: true },
        ]}
      />
      <SimpleTable
        headers={['Receipt #', 'Customer', 'Invoice / Ref', 'Payment Date', 'Method', 'Reference #', 'Amount']}
        alignRight={[6]}
        emptyText={EMPTY_FILTER_MESSAGE}
        rows={payments.map((p) => [
          p.receipt_number,
          p.customer_name || '—',
          p.invoice_number || (p.order_number ? `${p.payment_type || 'Advance'} · ${p.order_number}` : 'Advance / On Account'),
          formatDisplayDate(p.payment_date, dateFormat),
          p.method,
          p.reference_no || '—',
          formatCurrency(p.amount, currency),
        ])}
        footerRow={['Total Received', '', `${payments.length} receipt(s)`, '', '', '', formatCurrency(total, currency)]}
      />
      <PrintFooter settings={settings} />
    </div>
  );
}

function ExpensesPrintView({
  expenses,
  settings,
  categoryFilter,
  methodFilter,
  fromDate,
  toDate,
}: {
  expenses: Expense[];
  settings: Partial<CompanySettings>;
  categoryFilter?: string;
  methodFilter?: string;
  fromDate?: string;
  toDate?: string;
}) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const total = expenses.reduce((s, e) => s + Number(e.amount || 0), 0);
  const rangeLabel = formatDateRangeLabel(fromDate, toDate, dateFormat);
  const categoryLabel = !categoryFilter || categoryFilter === 'all' ? 'All Categories' : categoryFilter;
  const methodLabel = !methodFilter || methodFilter === 'all' ? 'All Methods' : methodFilter;
  return (
    <div className="print-standard-page print-landscape">
      <PrintHeader title="Expenses Report" settings={settings} subtitle={`${expenses.length} Voucher(s)`} />
      <InfoGrid
        items={[
          { label: 'Category', value: categoryLabel },
          { label: 'Payment Method', value: methodLabel },
          { label: 'Date Range', value: rangeLabel },
          { label: 'Total Vouchers', value: String(expenses.length), mono: true },
          { label: 'Total Expenses', value: formatCurrency(total, currency), mono: true },
        ]}
      />
      <SimpleTable
        headers={['Voucher #', 'Date', 'Category', 'Description', 'Vendor', 'Method', 'Amount']}
        alignRight={[6]}
        emptyText={EMPTY_FILTER_MESSAGE}
        rows={expenses.map((ex) => [
          ex.expense_number,
          formatDisplayDate(ex.expense_date, dateFormat),
          ex.category,
          ex.title,
          ex.vendor || '—',
          ex.payment_method,
          formatCurrency(ex.amount, currency),
        ])}
        footerRow={['Total', '', '', `${expenses.length} voucher(s)`, '', '', formatCurrency(total, currency)]}
      />
      <PrintFooter settings={settings} />
    </div>
  );
}

function PurchasesPrintView({
  purchases,
  settings,
  statusFilter,
  fromDate,
  toDate,
}: {
  purchases: Purchase[];
  settings: Partial<CompanySettings>;
  statusFilter?: string;
  fromDate?: string;
  toDate?: string;
}) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const active = purchases.filter((p) => p.status !== 'Cancelled');
  const totalAmt = active.reduce((s, p) => s + Number(p.total_amount || 0), 0);
  const totalPaid = active.reduce((s, p) => s + Number(p.paid_amount || 0), 0);
  const totalRem = active.reduce((s, p) => s + Number(p.remaining_amount ?? Math.max(0, p.total_amount - (p.paid_amount || 0))), 0);
  const rangeLabel = formatDateRangeLabel(fromDate, toDate, dateFormat);
  const statusLabel = !statusFilter || statusFilter === 'all' ? 'All Statuses' : statusFilter;
  return (
    <div className="print-standard-page print-landscape">
      <PrintHeader title="Purchases Report" settings={settings} subtitle={`${purchases.length} Purchase Order(s)`} />
      <InfoGrid
        items={[
          { label: 'Payment Status', value: statusLabel },
          { label: 'Date Range', value: rangeLabel },
          { label: 'Purchase Orders', value: String(purchases.length), mono: true },
          { label: 'Total Purchased', value: formatCurrency(totalAmt, currency), mono: true },
          { label: 'Total Paid', value: formatCurrency(totalPaid, currency), mono: true },
          { label: 'Total Remaining', value: formatCurrency(totalRem, currency), mono: true },
        ]}
      />
      <SimpleTable
        headers={['PO #', 'Date', 'Supplier', 'Items / Breakdown', 'Qty', 'Total', 'Paid', 'Remaining', 'Payment']}
        alignRight={[4, 5, 6, 7]}
        emptyText={EMPTY_FILTER_MESSAGE}
        rows={purchases.map((pu) => {
          const items = normalizePurchaseItems(pu);
          const charges = Number(pu.additional_charges ?? 0);
          const discount = Number(pu.discount_amount ?? 0);
          const payStatus = pu.payment_status || derivePaymentStatus(pu.total_amount, pu.paid_amount || 0, pu.status);
          const breakdownNode =
            items.length === 1 && charges === 0 && discount === 0 ? (
              <div>
                <div className="font-medium text-slate-900">{items[0].item_name}</div>
                <div className="text-[9.5px] text-slate-500 font-mono">
                  {items[0].quantity} {items[0].unit} × {formatCurrency(items[0].unit_cost, currency)}
                </div>
              </div>
            ) : (
              <div className="space-y-0.5">
                {items.map((it, idx) => (
                  <div key={idx} className="flex items-baseline justify-between gap-2 text-[9.5px]">
                    <span className="text-slate-800">
                      {it.item_name} ({it.quantity} {it.unit} × {formatCurrency(it.unit_cost, currency)})
                    </span>
                    <span className="font-mono text-slate-700 shrink-0">{formatCurrency(it.line_total, currency)}</span>
                  </div>
                ))}
                {charges > 0 && (
                  <div className="text-[9px] text-slate-600">+ Charges: {formatCurrency(charges, currency)}</div>
                )}
                {discount > 0 && (
                  <div className="text-[9px] text-emerald-700">− Discount: {formatCurrency(discount, currency)}</div>
                )}
              </div>
            );
          return [
            pu.purchase_number,
            formatDisplayDate(pu.purchase_date, dateFormat),
            pu.supplier_name || '—',
            breakdownNode,
            items.length > 1 ? `${items.length} items` : `${items[0].quantity} ${items[0].unit}`,
            formatCurrency(pu.total_amount, currency),
            formatCurrency(pu.paid_amount || 0, currency),
            formatCurrency(pu.remaining_amount ?? Math.max(0, pu.total_amount - (pu.paid_amount || 0)), currency),
            payStatus,
          ];
        })}
        footerRow={['Total', '', '', `${active.length} active PO(s)`, '', formatCurrency(totalAmt, currency), formatCurrency(totalPaid, currency), formatCurrency(totalRem, currency), '']}
      />
      <PrintFooter settings={settings} />
    </div>
  );
}

function SuppliersReportPrintView({
  suppliers,
  settings,
  statusFilter,
  fromDate,
  toDate,
}: {
  suppliers: Supplier[];
  settings: Partial<CompanySettings>;
  statusFilter?: string;
  fromDate?: string;
  toDate?: string;
}) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const totalPurchased = suppliers.reduce((s, sp) => s + Number(sp.total_purchased || 0), 0);
  const totalPaid = suppliers.reduce((s, sp) => s + Number(sp.total_paid || 0), 0);
  const totalPayable = suppliers.reduce((s, sp) => s + Number(sp.pending_payable || 0), 0);
  const rangeLabel = formatDateRangeLabel(fromDate, toDate, dateFormat);
  const statusLabel = !statusFilter || statusFilter === 'all' ? 'All Statuses' : statusFilter;
  return (
    <div className="print-standard-page print-landscape">
      <PrintHeader title="Suppliers Report" settings={settings} subtitle={`${suppliers.length} Supplier(s)`} />
      <InfoGrid
        items={[
          { label: 'Payment Status', value: statusLabel },
          { label: 'Date Range', value: rangeLabel },
          { label: 'Total Purchased', value: formatCurrency(totalPurchased, currency), mono: true },
          { label: 'Total Paid', value: formatCurrency(totalPaid, currency), mono: true },
          { label: 'Pending Payable', value: formatCurrency(totalPayable, currency), mono: true },
        ]}
      />
      <SimpleTable
        headers={['Code', 'Supplier / Company', 'Contact', 'Category', 'Purchased', 'Paid', 'Pending Payable', 'Status']}
        alignRight={[4, 5, 6]}
        emptyText={EMPTY_FILTER_MESSAGE}
        rows={suppliers.map((sp) => {
          const payStatus =
            sp.payment_status ||
            deriveAccountPaymentStatus(
              Number(sp.total_purchased || 0),
              fromDate || toDate ? 0 : Number(sp.opening_balance || 0),
              Number(sp.total_paid || 0)
            );
          return [
            sp.supplier_code,
            sp.company_name || sp.name,
            [sp.name, sp.phone].filter(Boolean).join(' · '),
            sp.category || '—',
            formatCurrency(sp.total_purchased || 0, currency),
            formatCurrency(sp.total_paid || 0, currency),
            formatCurrency(sp.pending_payable || 0, currency),
            payStatus,
          ];
        })}
        footerRow={[
          'Total',
          `${suppliers.length} supplier(s)`,
          '',
          '',
          formatCurrency(totalPurchased, currency),
          formatCurrency(totalPaid, currency),
          formatCurrency(totalPayable, currency),
          '',
        ]}
      />
      <PrintFooter settings={settings} />
    </div>
  );
}

function SupplierLedgerPrintView({
  supplier,
  ledger,
  pendingPayable,
  settings,
  entryTypeFilter,
  fromDate,
  toDate,
  openingBalance,
  totalDebit,
  totalCredit,
  closingBalance,
}: {
  supplier: Supplier;
  ledger: SupplierLedgerEntry[];
  pendingPayable: number;
  settings: Partial<CompanySettings>;
  entryTypeFilter?: string;
  fromDate?: string;
  toDate?: string;
  openingBalance?: number;
  totalDebit?: number;
  totalCredit?: number;
  closingBalance?: number;
}) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const totalDr = totalDebit ?? ledger.reduce((s, r) => s + Number(r.debit || 0), 0);
  const totalCr = totalCredit ?? ledger.reduce((s, r) => s + Number(r.credit || 0), 0);
  const openVal = openingBalance ?? supplier.opening_balance ?? 0;
  const closeVal = closingBalance ?? pendingPayable;
  const rangeLabel = formatDateRangeLabel(fromDate, toDate, dateFormat);
  const typeLabel = !entryTypeFilter || entryTypeFilter === 'all' ? 'All Types' : entryTypeFilter;
  return (
    <div className="print-standard-page">
      <PrintHeader title="Supplier Ledger" settings={settings} docRef={supplier.supplier_code} subtitle={supplier.company_name || supplier.name} />
      <InfoGrid
        items={[
          { label: 'Supplier', value: supplier.company_name || supplier.name },
          { label: 'Contact', value: supplier.name },
          { label: 'Phone', value: supplier.phone || '—', mono: true },
          { label: 'Date Range', value: rangeLabel },
          { label: 'Transaction Type', value: typeLabel },
          { label: 'Opening Balance', value: formatCurrency(openVal, currency), mono: true },
          { label: 'Purchases (Dr)', value: formatCurrency(totalDr, currency), mono: true },
          { label: 'Payments (Cr)', value: formatCurrency(totalCr, currency), mono: true },
          { label: 'Closing Balance', value: formatCurrency(closeVal, currency), mono: true },
        ]}
      />
      <SimpleTable
        headers={['Date', 'Ref #', 'Type', 'Description', 'Purchase (Dr)', 'Paid (Cr)', 'Balance']}
        alignRight={[4, 5, 6]}
        emptyText={EMPTY_FILTER_MESSAGE}
        rows={ledger.map((row) => [
          formatDisplayDate(row.date, dateFormat),
          row.ref_number,
          row.entry_type,
          row.description,
          row.debit > 0 ? formatCurrency(row.debit, currency) : '—',
          row.credit > 0 ? formatCurrency(row.credit, currency) : '—',
          formatCurrency(row.balance, currency),
        ])}
        footerRow={['Totals', '', '', `${ledger.length} entry(s)`, formatCurrency(totalDr, currency), formatCurrency(totalCr, currency), formatCurrency(closeVal, currency)]}
      />
      <PrintFooter settings={settings} />
    </div>
  );
}

function SalariesReportPrintView({
  salaries,
  settings,
  statusFilter,
  fromDate,
  toDate,
}: {
  salaries: SalaryPayment[];
  settings: Partial<CompanySettings>;
  statusFilter?: string;
  fromDate?: string;
  toDate?: string;
}) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const totalNet = salaries.reduce((s, r) => s + Number(r.net_salary ?? (Number(r.amount || 0) + Number(r.remaining_salary || 0))), 0);
  const totalPaid = salaries.reduce((s, r) => s + Number(r.amount || 0), 0);
  const totalRem = salaries.reduce((s, r) => s + Number(r.remaining_salary || 0), 0);
  const rangeLabel = formatDateRangeLabel(fromDate, toDate, dateFormat);
  const statusLabel = !statusFilter || statusFilter === 'all' ? 'All Statuses' : statusFilter;
  return (
    <div className="print-standard-page print-landscape">
      <PrintHeader title="Salaries Report" settings={settings} subtitle={`${salaries.length} Record(s)`} />
      <InfoGrid
        items={[
          { label: 'Payment Status', value: statusLabel },
          { label: 'Date Range', value: rangeLabel },
          { label: 'Total Net', value: formatCurrency(totalNet, currency), mono: true },
          { label: 'Total Paid', value: formatCurrency(totalPaid, currency), mono: true },
          { label: 'Total Remaining', value: formatCurrency(totalRem, currency), mono: true },
        ]}
      />
      <SimpleTable
        headers={['Date', 'Employee', 'Month', 'Basic', 'OT / Allow.', 'Late / Leave', 'Other Ded.', 'Net', 'Paid', 'Remaining', 'Status']}
        alignRight={[3, 4, 5, 6, 7, 8, 9]}
        emptyText={EMPTY_FILTER_MESSAGE}
        rows={salaries.map((r) => {
          const otAllow = Number(r.ot_amount || 0) + Number(r.other_allowances || 0) + Number(r.bonus || 0);
          const lateLeave = Number(r.late_deduction || 0) + Number(r.leave_deduction || 0);
          const otherDed = Number(r.other_deductions || 0) + Number(r.advance_amount || 0) + Number(r.deductions || 0);
          const net = Number(r.net_salary ?? (Number(r.amount || 0) + Number(r.remaining_salary || 0)));
          return [
            formatDisplayDate(r.payment_date, dateFormat),
            `${r.employee_name || '—'}${r.employee_code ? ` (${r.employee_code})` : ''}`,
            r.month_label,
            formatCurrency(r.base_salary || 0, currency),
            formatCurrency(otAllow, currency),
            formatCurrency(lateLeave, currency),
            formatCurrency(otherDed, currency),
            formatCurrency(net, currency),
            formatCurrency(r.amount || 0, currency),
            formatCurrency(r.remaining_salary || 0, currency),
            r.status,
          ];
        })}
        footerRow={[
          'Total',
          `${salaries.length} record(s)`,
          '', '', '', '', '',
          formatCurrency(totalNet, currency),
          formatCurrency(totalPaid, currency),
          formatCurrency(totalRem, currency),
          '',
        ]}
      />
      <PrintFooter settings={settings} />
    </div>
  );
}

function SalarySlipPrintView({ salary, settings }: { salary: SalaryPayment; settings: Partial<CompanySettings> }) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const attDed = Number(salary.attendance_deduction || 0);
  const lateMins = Number(salary.late_minutes || 0);
  const lateDed = Number(salary.late_deduction || 0);
  const otHours = Number(salary.ot_hours || 0);
  const otRate = Number(salary.ot_rate || 0);
  const otAmt = Number(salary.ot_amount || 0);
  const leaveDed = Number(salary.leave_deduction || 0);
  const otherAllow = Number(salary.other_allowances || 0);
  const otherDed = Number(salary.other_deductions || 0);
  const manualAdj = Number(salary.manual_adjustment || 0);
  const hasAdvanced =
    lateMins > 0 || lateDed > 0 || otHours > 0 || otAmt > 0 || leaveDed > 0 || otherAllow > 0 || otherDed > 0;
  const hasAttendance =
    Number(salary.present_days || 0) +
      Number(salary.absent_days || 0) +
      Number(salary.half_days || 0) +
      Number(salary.paid_leave_days || 0) +
      Number(salary.unpaid_leave_days || 0) +
      Number(salary.holiday_days || 0) >
      0 || attDed > 0;
  const baseAmt = Number(salary.base_salary || salary.amount);
  const isDaily = salary.salary_type === 'Daily';
  const absentHalfDed = hasAdvanced ? Math.max(0, Math.round((attDed - lateDed - leaveDed) * 100) / 100) : attDed;
  const earnedBase =
    hasAttendance && Number(salary.calculated_payable || 0) > 0
      ? Number(salary.calculated_payable)
      : Math.max(0, baseAmt - (isDaily ? 0 : attDed));
  const grossEarnings =
    (isDaily && hasAttendance ? earnedBase : baseAmt) +
    otAmt +
    otherAllow +
    Number(salary.bonus || 0) +
    (manualAdj > 0 ? manualAdj : 0);
  const totalDed =
    lateDed +
    leaveDed +
    (isDaily ? 0 : absentHalfDed) +
    otherDed +
    Number(salary.advance_amount || 0) +
    Number(salary.loan_deduction || 0) +
    Number(salary.deductions || 0) +
    (manualAdj < 0 ? Math.abs(manualAdj) : 0);
  const netPayable =
    Number(salary.net_salary || 0) > 0 || (Number(salary.amount || 0) === 0 && Number(salary.remaining_salary || 0) === 0)
      ? Number(salary.net_salary || 0)
      : Math.max(0, grossEarnings - totalDed);

  const tableRows: string[][] = [
    [
      isDaily ? 'Earned Wages (Attendance-based)' : 'Basic Monthly Salary',
      formatCurrency(isDaily && hasAttendance ? earnedBase : baseAmt, currency),
      '—',
    ],
  ];
  if (otHours > 0 || otAmt > 0) {
    tableRows.push([
      `Overtime (${otHours} hrs${otRate > 0 ? ` × ${formatCurrency(otRate, currency)}/hr` : ''})${salary.ot_manual ? ' [Manual]' : ''}`,
      formatCurrency(otAmt, currency),
      '—',
    ]);
  }
  if (otherAllow > 0) {
    tableRows.push(['Other Allowances', formatCurrency(otherAllow, currency), '—']);
  }
  if (Number(salary.bonus || 0) > 0) {
    tableRows.push(['Bonus', formatCurrency(salary.bonus || 0, currency), '—']);
  }
  if (manualAdj > 0) {
    tableRows.push([
      `Manual Adjustment (+)${salary.adjustment_reason ? ` — ${salary.adjustment_reason}` : ''}`,
      formatCurrency(manualAdj, currency),
      '—',
    ]);
  } else if (manualAdj < 0) {
    tableRows.push([
      `Manual Adjustment (−)${salary.adjustment_reason ? ` — ${salary.adjustment_reason}` : ''}`,
      '—',
      formatCurrency(Math.abs(manualAdj), currency),
    ]);
  }
  if (lateMins > 0 || lateDed > 0) {
    tableRows.push([
      `Late Coming Deduction (${lateMins} min)${salary.late_deduction_manual ? ' [Manual]' : ''}`,
      '—',
      formatCurrency(lateDed, currency),
    ]);
  }
  if (Number(salary.unpaid_leave_days || 0) > 0 || leaveDed > 0) {
    tableRows.push([
      `Unpaid Leave Deduction (${salary.unpaid_leave_days || 0} day(s))${salary.leave_deduction_manual ? ' [Manual]' : ''}`,
      '—',
      formatCurrency(leaveDed, currency),
    ]);
  }
  if (hasAttendance && !isDaily && absentHalfDed > 0) {
    tableRows.push([
      hasAdvanced ? 'Absent / Half Day Deduction' : 'Attendance Deduction (Absent / Unpaid / Half)',
      '—',
      formatCurrency(absentHalfDed, currency),
    ]);
  }
  if (Number(salary.advance_amount || 0) > 0) {
    tableRows.push(['Advance Adjusted', '—', formatCurrency(salary.advance_amount || 0, currency)]);
  }
  if (Number(salary.loan_deduction || 0) > 0) {
    tableRows.push(['Loan Installment', '—', formatCurrency(salary.loan_deduction || 0, currency)]);
  }
  if (otherDed > 0 || Number(salary.deductions || 0) > 0) {
    tableRows.push(['Other Deductions', '—', formatCurrency(otherDed + Number(salary.deductions || 0), currency)]);
  }

  return (
    <div className="print-standard-page">
      <PrintHeader title="Salary Slip" settings={settings} docRef={salary.month_label} docDate={salary.payment_date} subtitle={salary.status} />
      <div className="flex items-center gap-3 mb-2.5">
        <EmployeeAvatar name={salary.employee_name} photoDataUrl={salary.employee_photo_data_url} size="lg" />
        <div className="min-w-0">
          <div className="text-[14px] font-bold text-[#172554]">{salary.employee_name || '—'}</div>
          <div className="text-[11px] text-slate-600">
            {[salary.employee_code, salary.designation, salary.department].filter(Boolean).join(' · ') || '—'}
          </div>
        </div>
      </div>
      <InfoGrid
        items={[
          { label: 'Employee', value: salary.employee_name || '—' },
          { label: 'Code', value: salary.employee_code || '—', mono: true },
          { label: 'Designation', value: salary.designation || '—' },
          { label: 'Salary Type', value: salary.salary_type || 'Monthly' },
          { label: 'Payment Method', value: salary.payment_method || '—' },
        ]}
      />
      {(hasAttendance || lateMins > 0 || otHours > 0) && (
        <div className="mb-3 p-2.5 rounded border border-blue-200 bg-blue-50/60 text-[10.5px] text-[#172554]">
          <div className="font-bold uppercase tracking-wider text-[9.5px] text-[#1D4ED8] mb-1">Attendance &amp; Time Summary</div>
          <div className="grid grid-cols-4 sm:grid-cols-8 gap-2 font-mono">
            <div><span className="text-slate-600 font-sans">Present:</span> <strong>{salary.present_days || 0}</strong></div>
            <div><span className="text-slate-600 font-sans">Absent:</span> <strong>{salary.absent_days || 0}</strong></div>
            <div><span className="text-slate-600 font-sans">Half Day:</span> <strong>{salary.half_days || 0}</strong></div>
            <div><span className="text-slate-600 font-sans">Paid Leave:</span> <strong>{salary.paid_leave_days || 0}</strong></div>
            <div><span className="text-slate-600 font-sans">Unpaid:</span> <strong>{salary.unpaid_leave_days || 0}</strong></div>
            <div><span className="text-slate-600 font-sans">Holiday:</span> <strong>{salary.holiday_days || 0}</strong></div>
            <div><span className="text-slate-600 font-sans">Late:</span> <strong>{lateMins}m</strong></div>
            <div><span className="text-slate-600 font-sans">OT:</span> <strong>{otHours}h</strong></div>
          </div>
          {isDaily && attDed > 0 && (
            <div className="mt-1 text-[10px] text-slate-600">
              Daily Rate: <span className="font-mono font-semibold">{formatCurrency(baseAmt, currency)}</span> · Unearned Absent/Unpaid Value: <span className="font-mono font-semibold text-rose-700">{formatCurrency(attDed, currency)}</span>
            </div>
          )}
        </div>
      )}
      <SimpleTable
        headers={['Description', 'Earnings', 'Deductions']}
        alignRight={[1, 2]}
        rows={tableRows}
        footerRow={['Totals', formatCurrency(grossEarnings, currency), formatCurrency(totalDed, currency)]}
      />
      <div className="flex justify-end mt-4">
        <div className="w-[270px] border border-slate-300 rounded-md overflow-hidden text-[11px]">
          <div className="flex justify-between px-3 py-1.5 border-b border-slate-200 bg-blue-50 font-semibold"><span>Net Payable</span><span className="font-mono text-[#172554]">{formatCurrency(netPayable, currency)}</span></div>
          <div className="flex justify-between px-3 py-1.5 border-b border-slate-200 bg-emerald-50 font-bold"><span>Net Paid</span><span className="font-mono text-emerald-800">{formatCurrency(salary.amount, currency)}</span></div>
          <div className="flex justify-between px-3 py-1.5 font-semibold bg-amber-50"><span>Remaining Payable</span><span className="font-mono text-amber-800">{formatCurrency(salary.remaining_salary || 0, currency)}</span></div>
        </div>
      </div>
      {salary.notes && (
        <div className="mt-4 p-2.5 rounded border border-slate-200 bg-slate-50 text-[10.5px]">
          <span className="font-semibold">Notes: </span>{salary.notes}
        </div>
      )}
      <div className="grid grid-cols-2 gap-16 mt-14 text-center text-[10.5px] text-slate-700">
        <div className="border-t border-slate-500 pt-1">Authorized Signature</div>
        <div className="border-t border-slate-500 pt-1">Employee Signature ({formatDisplayDate(salary.payment_date, dateFormat)})</div>
      </div>
      <PrintFooter settings={settings} />
    </div>
  );
}

function AttendanceDailyReportPrintView({
  date,
  rows,
  settings,
  departmentFilter,
  statusFilter,
}: {
  date: string;
  rows: AttendanceDailyRow[];
  settings: Partial<CompanySettings>;
  departmentFilter?: string;
  statusFilter?: string;
}) {
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const present = rows.filter((r) => r.status === 'Present').length;
  const absent = rows.filter((r) => r.status === 'Absent').length;
  const halfDay = rows.filter((r) => r.status === 'Half Day').length;
  const leave = rows.filter((r) => r.status === 'Leave').length;
  const holiday = rows.filter((r) => r.status === 'Holiday').length;
  const unmarked = rows.filter((r) => !r.status).length;
  const subtitleBits = [
    departmentFilter && departmentFilter !== 'all' ? `Dept: ${departmentFilter}` : '',
    statusFilter && statusFilter !== 'all' ? `Status: ${statusFilter}` : '',
  ].filter(Boolean);

  return (
    <div className="print-standard-page print-landscape">
      <PrintHeader
        title="Daily Attendance Report"
        settings={settings}
        docRef={formatDisplayDate(date, dateFormat)}
        docDate={date}
        subtitle={subtitleBits.length ? subtitleBits.join(' · ') : `${rows.length} Employee(s)`}
      />
      <InfoGrid
        items={[
          { label: 'Total Staff', value: String(rows.length), mono: true },
          { label: 'Present', value: String(present), mono: true },
          { label: 'Absent', value: String(absent), mono: true },
          { label: 'Half Day', value: String(halfDay), mono: true },
          { label: 'On Leave', value: String(leave), mono: true },
          { label: 'Holiday / Unmarked', value: `${holiday} / ${unmarked}`, mono: true },
        ]}
      />
      <SimpleTable
        headers={['Code', 'Employee', 'Designation', 'Department', 'Status', 'Check-In', 'Check-Out', 'Hours', 'Late / OT', 'Notes']}
        emptyText="No attendance records match the selected filters."
        rows={rows.map((r) => [
          r.employee_code,
          `${r.full_name}${Number(r.is_manual_edit) === 1 ? ' [Edited]' : ''}`,
          r.designation,
          r.department,
          r.status ? formatAttendanceStatusLabel(r.status, r.leave_type || undefined) : 'Unmarked',
          formatTime12Hour(r.check_in),
          formatTime12Hour(r.check_out),
          Number(r.work_minutes || 0) > 0 ? formatMinutesDuration(r.work_minutes) : formatWorkDuration(r.check_in, r.check_out),
          [
            Number(r.late_minutes || 0) > 0 ? `Late ${formatMinutesDuration(r.late_minutes)}` : '',
            Number(r.early_departure_minutes || 0) > 0 ? `Early ${formatMinutesDuration(r.early_departure_minutes)}` : '',
            Number(r.overtime_minutes || 0) > 0 ? `OT ${formatMinutesDuration(r.overtime_minutes)}` : '',
          ].filter(Boolean).join(' · ') || '—',
          r.notes || '—',
        ])}
      />
      <PrintFooter settings={settings} />
    </div>
  );
}

function AttendanceMonthlyReportPrintView({
  data,
  settings,
  departmentFilter,
}: {
  data: AttendanceMonthlyResponse;
  settings: Partial<CompanySettings>;
  departmentFilter?: string;
}) {
  return (
    <div className="print-standard-page print-landscape">
      <PrintHeader
        title="Monthly Attendance Report"
        settings={settings}
        docRef={data.month_label}
        subtitle={`${data.from} to ${data.to}${departmentFilter && departmentFilter !== 'all' ? ` · Dept: ${departmentFilter}` : ''}`}
      />
      <InfoGrid
        items={[
          { label: 'Employees', value: String(data.employees.length), mono: true },
          { label: 'Present', value: String(data.totals.present), mono: true },
          { label: 'Absent', value: String(data.totals.absent), mono: true },
          { label: 'Half Day', value: String(data.totals.half_day), mono: true },
          { label: 'Paid / Unpaid Leave', value: `${data.totals.paid_leave} / ${data.totals.unpaid_leave}`, mono: true },
          { label: 'Holidays', value: String(data.totals.holiday), mono: true },
        ]}
      />
      <SimpleTable
        headers={['Code', 'Employee', 'Dept', 'Type', 'P', 'A', 'HD', 'PL', 'UL', 'H', 'Late', 'OT', 'Paid Days', 'Rate %']}
        alignRight={[4, 5, 6, 7, 8, 9, 10, 11, 12, 13]}
        emptyText="No employees found for this month."
        rows={data.employees.map((row) => [
          row.employee.employee_code,
          row.employee.full_name,
          row.employee.department,
          row.employee.salary_type || 'Monthly',
          String(row.summary.presentDays),
          String(row.summary.absentDays),
          String(row.summary.halfDays),
          String(row.summary.paidLeaveDays),
          String(row.summary.unpaidLeaveDays),
          String(row.summary.holidayDays),
          String(row.summary.lateDays || 0),
          formatMinutesDuration(row.summary.totalOvertimeMinutes),
          String(row.summary.effectivePaidDays),
          `${row.summary.attendanceRate.toFixed(1)}%`,
        ])}
        footerRow={[
          'Total',
          `${data.employees.length} staff`,
          '',
          '',
          String(data.totals.present),
          String(data.totals.absent),
          String(data.totals.half_day),
          String(data.totals.paid_leave),
          String(data.totals.unpaid_leave),
          String(data.totals.holiday),
          String(data.totals.late_days || 0),
          formatMinutesDuration(data.totals.overtime_minutes),
          '',
          '',
        ]}
      />
      <PrintFooter settings={settings} />
    </div>
  );
}

function AttendanceEmployeeReportPrintView({
  employee,
  monthLabel,
  summary,
  records,
  settings,
}: {
  employee: Employee;
  monthLabel: string;
  summary: AttendanceMonthSummary;
  records: AttendanceRecord[];
  settings: Partial<CompanySettings>;
}) {
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  return (
    <div className="print-standard-page">
      <PrintHeader
        title="Employee Attendance Report"
        settings={settings}
        docRef={employee.employee_code}
        subtitle={`${employee.full_name} · ${monthLabel}`}
      />
      <InfoGrid
        items={[
          { label: 'Employee', value: `${employee.full_name} (${employee.employee_code})` },
          { label: 'Designation', value: employee.designation },
          { label: 'Department', value: employee.department },
          { label: 'Salary Type', value: employee.salary_type || 'Monthly' },
          { label: 'Present / Absent', value: `${summary.presentDays} / ${summary.absentDays}`, mono: true },
          { label: 'Half Day / Holiday', value: `${summary.halfDays} / ${summary.holidayDays}`, mono: true },
          { label: 'Paid / Unpaid Leave', value: `${summary.paidLeaveDays} / ${summary.unpaidLeaveDays}`, mono: true },
          { label: 'Paid Days / Rate', value: `${summary.effectivePaidDays} (${summary.attendanceRate.toFixed(1)}%)`, mono: true },
        ]}
      />
      <SimpleTable
        headers={['Date', 'Status', 'Check-In', 'Check-Out', 'Hours', 'Late / OT', 'Notes']}
        emptyText="No attendance records recorded for this month."
        rows={records.map((r) => [
          formatDisplayDate(r.attendance_date, dateFormat),
          `${formatAttendanceStatusLabel(r.status, r.leave_type)}${Number(r.is_manual_edit) === 1 ? ' [Edited]' : ''}`,
          formatTime12Hour(r.check_in),
          formatTime12Hour(r.check_out),
          Number(r.work_minutes || 0) > 0 ? formatMinutesDuration(r.work_minutes) : formatWorkDuration(r.check_in, r.check_out),
          [
            Number(r.late_minutes || 0) > 0 ? `Late ${formatMinutesDuration(r.late_minutes)}` : '',
            Number(r.early_departure_minutes || 0) > 0 ? `Early ${formatMinutesDuration(r.early_departure_minutes)}` : '',
            Number(r.overtime_minutes || 0) > 0 ? `OT ${formatMinutesDuration(r.overtime_minutes)}` : '',
          ].filter(Boolean).join(' · ') || '—',
          r.notes || '—',
        ])}
      />
      <PrintFooter settings={settings} />
    </div>
  );
}

function AnalyticsReportPrintView({ data, tab, settings }: { data: AnalyticsReportData; tab: AnalyticsPrintTab; settings: Partial<CompanySettings> }) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const s = data.summary;

  return (
    <div className={`print-standard-page${['customers', 'pending', 'expenses', 'salaries', 'suppliers'].includes(tab) ? ' print-landscape' : ''}`}>
      <PrintHeader
        title={REPORT_LABELS[tab]}
        settings={settings}
        subtitle={`Period: ${data.period.label} (${data.period.from} to ${data.period.to})`}
      />
      <p className="text-[10px] text-slate-600 mb-3 p-2.5 rounded bg-slate-50 border border-slate-200">{data.accounting_note}</p>

      {tab === 'overview' && (
        <>
          <InfoGrid
            items={[
              { label: 'Invoiced Sales', value: formatCurrency(s.total_sales, currency), mono: true },
              { label: 'Payments Received', value: formatCurrency(s.total_payments, currency), mono: true },
              { label: 'Receivables', value: formatCurrency(s.outstanding_receivables, currency), mono: true },
              { label: 'Operating Expenses', value: formatCurrency(s.total_expenses, currency), mono: true },
              { label: 'Supplier Purchases', value: formatCurrency(s.total_purchases, currency), mono: true },
              { label: 'Salaries Paid', value: formatCurrency(s.total_salaries, currency), mono: true },
              { label: 'Net Profit (Accrual)', value: formatCurrency(s.net_profit, currency), mono: true },
              { label: 'Net Cash Flow', value: formatCurrency(s.net_cash_flow, currency), mono: true },
            ]}
          />
          <SimpleTable
            headers={['Metric', 'Count / Basis', 'Amount']}
            alignRight={[2]}
            rows={[
              ['Total Invoiced Sales', `${s.invoice_count} issued invoice(s)`, formatCurrency(s.total_sales, currency)],
              ['Cash Payments Received', `${s.payment_count} receipt(s)`, formatCurrency(s.total_payments, currency)],
              ['Operating Expenses', 'Period expenses', formatCurrency(s.total_expenses, currency)],
              ['Supplier Purchases', 'Non-cancelled POs', formatCurrency(s.total_purchases, currency)],
              ['Supplier Payments Made', 'Cash paid in period', formatCurrency(s.supplier_paid_in_period, currency)],
              ['Employee Salaries Paid', 'Disbursed in period', formatCurrency(s.total_salaries, currency)],
              ['Net Profit (Accrual)', 'Sales − Purchases − Expenses', formatCurrency(s.net_profit, currency)],
              ['Net Cash Flow', 'Cash In − Expenses − Supplier Paid', formatCurrency(s.net_cash_flow, currency)],
            ]}
          />
        </>
      )}

      {tab === 'customers' && (
        <SimpleTable
          headers={['Code', 'Customer', 'Company', 'Invoices', 'Total Sales', 'Paid', 'Unpaid']}
          alignRight={[3, 4, 5, 6]}
          emptyText="No customer sales in this period."
          rows={data.customer_sales.map((r) => [
            r.customer_code, r.name, r.company_name || '—', String(r.invoice_count),
            formatCurrency(r.sales, currency), formatCurrency(r.paid, currency), formatCurrency(r.unpaid, currency),
          ])}
          footerRow={[
            'Total', '', '',
            String(data.customer_sales.reduce((a, r) => a + r.invoice_count, 0)),
            formatCurrency(data.customer_sales.reduce((a, r) => a + r.sales, 0), currency),
            formatCurrency(data.customer_sales.reduce((a, r) => a + r.paid, 0), currency),
            formatCurrency(data.customer_sales.reduce((a, r) => a + r.unpaid, 0), currency),
          ]}
        />
      )}

      {tab === 'products' && (
        <SimpleTable
          headers={['Product / Print Item', 'Invoices', 'Total Quantity', 'Revenue']}
          alignRight={[1, 2, 3]}
          emptyText="No product sales in this period."
          rows={data.product_sales.map((p) => [
            p.product_name, String(p.invoice_count), Number(p.total_qty).toLocaleString(), formatCurrency(p.revenue, currency),
          ])}
          footerRow={[
            'Total',
            String(data.product_sales.reduce((a, p) => a + p.invoice_count, 0)),
            data.product_sales.reduce((a, p) => a + Number(p.total_qty), 0).toLocaleString(),
            formatCurrency(data.product_sales.reduce((a, p) => a + p.revenue, 0), currency),
          ]}
        />
      )}

      {tab === 'production' && (
        <div className="space-y-4">
          <div>
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-slate-700 mb-1.5">Machine-wise Job Orders</h3>
            <SimpleTable
              headers={['Machine', 'Total Orders', 'Active Jobs', 'Total Qty']}
              alignRight={[1, 2, 3]}
              emptyText="No machine orders in this period."
              rows={data.machine_orders.map((m) => [
                m.machine_name, String(m.order_count), String(m.active_count), Number(m.total_qty).toLocaleString(),
              ])}
            />
          </div>
          <div>
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-slate-700 mb-1.5">Job Order Status Summary</h3>
            <SimpleTable
              headers={['Status', 'Order Count', 'Order Value']}
              alignRight={[1, 2]}
              emptyText="No job orders in this period."
              rows={data.job_status_breakdown.map((j) => [
                j.status, String(j.count), formatCurrency(j.value, currency),
              ])}
            />
          </div>
        </div>
      )}

      {tab === 'pending' && (
        <SimpleTable
          headers={['Invoice #', 'Invoice Date', 'Customer', 'Phone', 'Total', 'Paid', 'Pending', 'Status', 'Due Date']}
          alignRight={[4, 5, 6]}
          emptyText="All invoices are fully settled."
          rows={data.pending_invoices.map((inv) => [
            inv.invoice_number,
            formatDisplayDate(inv.invoice_date, dateFormat),
            `${inv.customer_name} (${inv.customer_code})`,
            inv.customer_mobile || '—',
            formatCurrency(inv.total_amount, currency),
            formatCurrency(inv.paid_amount, currency),
            formatCurrency(inv.balance, currency),
            inv.is_overdue ? `${inv.status} (Overdue)` : inv.status,
            inv.due_date ? formatDisplayDate(inv.due_date, dateFormat) : '—',
          ])}
          footerRow={[
            'Total',
            `${data.pending_invoices.length} invoice(s)`,
            `${new Set(data.pending_invoices.map((i) => i.customer_id || i.customer_code)).size} customer(s)`,
            '',
            formatCurrency(data.pending_invoices.reduce((a, i) => a + i.total_amount, 0), currency),
            formatCurrency(data.pending_invoices.reduce((a, i) => a + i.paid_amount, 0), currency),
            formatCurrency(data.pending_invoices.reduce((a, i) => a + i.balance, 0), currency),
            '',
            '',
          ]}
        />
      )}

      {tab === 'expenses' && (
        <div className="space-y-4">
          <SimpleTable
            headers={['Category', 'Vouchers', 'Total Amount']}
            alignRight={[1, 2]}
            emptyText="No expenses in this period."
            rows={data.expense_by_category.map((e) => [e.category, String(e.count), formatCurrency(e.total, currency)])}
            footerRow={['Total', String(data.expense_by_category.reduce((a, e) => a + e.count, 0)), formatCurrency(s.total_expenses, currency)]}
          />
          <SimpleTable
            headers={['Voucher #', 'Date', 'Category', 'Title', 'Vendor', 'Method', 'Amount']}
            alignRight={[6]}
            emptyText="No expense vouchers in this period."
            rows={data.expenses_list.map((e) => [
              e.expense_number, formatDisplayDate(e.expense_date, dateFormat), e.category,
              e.title, e.vendor || '—', e.payment_method, formatCurrency(e.amount, currency),
            ])}
          />
        </div>
      )}

      {tab === 'salaries' && (
        <SimpleTable
          headers={['Code', 'Employee', 'Month', 'Base', 'Bonus', 'Advance', 'Deductions', 'Paid', 'Remaining', 'Status']}
          alignRight={[3, 4, 5, 6, 7, 8]}
          emptyText="No salary disbursements in this period."
          rows={data.salary_breakdown.map((x) => [
            x.employee_code, x.full_name, x.month_label,
            formatCurrency(x.base_salary, currency), formatCurrency(x.bonus, currency),
            formatCurrency(x.advance_amount, currency), formatCurrency(x.deductions, currency),
            formatCurrency(x.paid_amount, currency), formatCurrency(x.remaining_salary, currency), x.status,
          ])}
          footerRow={[
            'Total', '', '', '', '', '', '',
            formatCurrency(data.salary_breakdown.reduce((a, x) => a + x.paid_amount, 0), currency),
            formatCurrency(data.salary_breakdown.reduce((a, x) => a + x.remaining_salary, 0), currency),
            '',
          ]}
        />
      )}

      {tab === 'suppliers' && (
        <div className="space-y-4">
          <SimpleTable
            headers={['Code', 'Supplier', 'Orders', 'Purchased', 'Paid', 'Pending Payable']}
            alignRight={[2, 3, 4, 5]}
            emptyText="No supplier purchases in this period."
            rows={data.supplier_purchases.map((x) => [
              x.supplier_code, x.company_name || x.name, String(x.purchase_count),
              formatCurrency(x.total_purchased, currency), formatCurrency(x.total_paid, currency),
              formatCurrency(x.pending, currency),
            ])}
          />
          <SimpleTable
            headers={['PO #', 'Date', 'Supplier', 'Item', 'Qty', 'Total', 'Paid', 'Remaining', 'Status']}
            alignRight={[4, 5, 6, 7]}
            emptyText="No purchase orders in this period."
            rows={data.purchases_list.map((p) => [
              p.purchase_number, formatDisplayDate(p.purchase_date, dateFormat),
              p.company_name || p.supplier_name, p.item_description, String(p.quantity),
              formatCurrency(p.total_amount, currency), formatCurrency(p.paid_amount, currency),
              formatCurrency(p.remaining_amount, currency), p.status,
            ])}
          />
        </div>
      )}

      {tab === 'methods' && (
        <SimpleTable
          headers={['Payment Method', 'Receipt Count', 'Total Collected']}
          alignRight={[1, 2]}
          emptyText="No payments collected in this period."
          rows={data.payment_methods.map((m) => [m.method, String(m.count), formatCurrency(m.total, currency)])}
          footerRow={[
            'Total',
            String(data.payment_methods.reduce((a, m) => a + m.count, 0)),
            formatCurrency(data.payment_methods.reduce((a, m) => a + m.total, 0), currency),
          ]}
        />
      )}

      <PrintFooter settings={settings} />
    </div>
  );
}

function BusinessSummaryPrintView({ dashboard, settings }: { dashboard: DashboardData; settings: Partial<CompanySettings> }) {
  const currency = settings.currency || 'PKR';
  const k = dashboard.kpis;
  return (
    <div className="print-standard-page">
      <PrintHeader title="Executive Business Summary" settings={settings} />
      <InfoGrid
        items={[
          { label: 'Total Sales', value: formatCurrency(k.total_sales, currency), mono: true },
          { label: 'Payments Received', value: formatCurrency(k.payments_received, currency), mono: true },
          { label: 'Pending Receivables', value: formatCurrency(k.pending_receivables, currency), mono: true },
          { label: 'Total Expenses', value: formatCurrency(k.total_expenses, currency), mono: true },
          { label: 'Current Month Sales', value: formatCurrency(k.current_month_sales, currency), mono: true },
          { label: 'Current Month Purchases', value: formatCurrency(k.current_month_purchases ?? 0, currency), mono: true },
          { label: 'Current Month Expenses', value: formatCurrency(k.current_month_expenses, currency), mono: true },
          { label: 'Monthly Profit', value: formatCurrency(k.monthly_profit, currency), mono: true },
          { label: 'Active Job Orders', value: String(k.active_job_orders), mono: true },
        ]}
      />
      <SimpleTable
        headers={['Month', 'Sales', 'Payments', 'Purchases', 'Expenses', 'Profit']}
        alignRight={[1, 2, 3, 4, 5]}
        rows={dashboard.monthly_overview.map((m) => [
          m.month,
          formatCurrency(m.sales, currency),
          formatCurrency(m.payments, currency),
          formatCurrency(m.purchases ?? 0, currency),
          formatCurrency(m.expenses, currency),
          formatCurrency(m.profit, currency),
        ])}
      />
      <PrintFooter settings={settings} />
    </div>
  );
}

export function PrintRoot() {
  const [doc, setDoc] = useState<PrintableDocument | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => subscribePrintDocument(setDoc), []);

  useEffect(() => {
    if (!doc) return;
    let cancelled = false;
    const originalTitle = document.title;
    if (doc.kind === 'invoice') {
      document.title = buildInvoiceBaseFilename(
        doc.invoice.customer_name,
        doc.invoice.invoice_number,
        doc.invoice.customer_company
      );
    } else if (doc.kind === 'machine-slip') {
      document.title = `Machine-Slip-${doc.slip.slip_number}`;
    }
    document.documentElement.setAttribute('data-printing', 'true');
    if (doc.kind === 'machine-slip') {
      document.documentElement.setAttribute('data-print-kind', 'machine-slip');
    } else {
      document.documentElement.removeAttribute('data-print-kind');
    }

    const restoreTitle = () => {
      document.title = originalTitle;
    };

    const handleAfterPrint = () => {
      restoreTitle();
      clearPrintDocument();
    };
    window.addEventListener('afterprint', handleAfterPrint);

    const runPrint = async () => {
      // Wait for React portal paint and any embedded images (logo) to decode
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      const imgs = Array.from(rootRef.current?.querySelectorAll('img') || []);
      await Promise.all(
        imgs.map((img) =>
          img.complete
            ? Promise.resolve()
            : new Promise<void>((resolve) => {
                img.addEventListener('load', () => resolve(), { once: true });
                img.addEventListener('error', () => resolve(), { once: true });
              })
        )
      );
      if (cancelled) return;
      window.print();
    };

    void runPrint();

    return () => {
      cancelled = true;
      restoreTitle();
      window.removeEventListener('afterprint', handleAfterPrint);
    };
  }, [doc]);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div id="erp-print-root" ref={rootRef} aria-hidden="true">
      {doc?.kind === 'machine-slip' && <MachineSlipPrintView slip={doc.slip} settings={doc.settings} />}
      {doc?.kind === 'job-order' && <JobOrderPrintView order={doc.order} items={doc.items} settings={doc.settings} />}
      {doc?.kind === 'job-orders-report' && (
        <JobOrdersReportPrintView
          orders={doc.orders}
          settings={doc.settings}
          statusFilter={doc.statusFilter}
          paymentStatusFilter={doc.paymentStatusFilter}
          fromDate={doc.fromDate}
          toDate={doc.toDate}
          showFinancials={doc.showFinancials}
        />
      )}
      {doc?.kind === 'delivery-doc' && <DeliveryDocPrintView order={doc.order} items={doc.items} settings={doc.settings} />}
      {doc?.kind === 'customers-report' && (
        <CustomersReportPrintView
          customers={doc.customers}
          settings={doc.settings}
          typeFilter={doc.typeFilter}
          statusFilter={doc.statusFilter}
          paymentStatusFilter={doc.paymentStatusFilter}
          fromDate={doc.fromDate}
          toDate={doc.toDate}
        />
      )}
      {doc?.kind === 'invoice' && <InvoicePrintView invoice={doc.invoice} settings={doc.settings} />}
      {doc?.kind === 'invoices-report' && (
        <InvoicesReportPrintView
          invoices={doc.invoices}
          settings={doc.settings}
          statusFilter={doc.statusFilter}
          fromDate={doc.fromDate}
          toDate={doc.toDate}
        />
      )}
      {doc?.kind === 'payment-receipt' && <PaymentReceiptPrintView payment={doc.payment} settings={doc.settings} />}
      {doc?.kind === 'payments-report' && (
        <PaymentsReportPrintView
          payments={doc.payments}
          settings={doc.settings}
          fromDate={doc.fromDate}
          toDate={doc.toDate}
          methodFilter={doc.methodFilter}
        />
      )}
      {doc?.kind === 'customer-ledger' && (
        <CustomerLedgerPrintView
          profile={doc.profile}
          settings={doc.settings}
          entries={doc.entries}
          entryTypeFilter={doc.entryTypeFilter}
          fromDate={doc.fromDate}
          toDate={doc.toDate}
          openingBalance={doc.openingBalance}
          totalDebit={doc.totalDebit}
          totalCredit={doc.totalCredit}
          closingBalance={doc.closingBalance}
        />
      )}
      {doc?.kind === 'expenses' && (
        <ExpensesPrintView
          expenses={doc.expenses}
          settings={doc.settings}
          categoryFilter={doc.categoryFilter}
          methodFilter={doc.methodFilter}
          fromDate={doc.fromDate}
          toDate={doc.toDate}
        />
      )}
      {doc?.kind === 'purchases' && (
        <PurchasesPrintView
          purchases={doc.purchases}
          settings={doc.settings}
          statusFilter={doc.statusFilter}
          fromDate={doc.fromDate}
          toDate={doc.toDate}
        />
      )}
      {doc?.kind === 'suppliers-report' && (
        <SuppliersReportPrintView
          suppliers={doc.suppliers}
          settings={doc.settings}
          statusFilter={doc.statusFilter}
          fromDate={doc.fromDate}
          toDate={doc.toDate}
        />
      )}
      {doc?.kind === 'supplier-ledger' && (
        <SupplierLedgerPrintView
          supplier={doc.supplier}
          ledger={doc.ledger}
          pendingPayable={doc.pendingPayable}
          settings={doc.settings}
          entryTypeFilter={doc.entryTypeFilter}
          fromDate={doc.fromDate}
          toDate={doc.toDate}
          openingBalance={doc.openingBalance}
          totalDebit={doc.totalDebit}
          totalCredit={doc.totalCredit}
          closingBalance={doc.closingBalance}
        />
      )}
      {doc?.kind === 'salaries-report' && (
        <SalariesReportPrintView
          salaries={doc.salaries}
          settings={doc.settings}
          statusFilter={doc.statusFilter}
          fromDate={doc.fromDate}
          toDate={doc.toDate}
        />
      )}
      {doc?.kind === 'salary-slip' && <SalarySlipPrintView salary={doc.salary} settings={doc.settings} />}
      {doc?.kind === 'attendance-daily-report' && (
        <AttendanceDailyReportPrintView
          date={doc.date}
          rows={doc.rows}
          settings={doc.settings}
          departmentFilter={doc.departmentFilter}
          statusFilter={doc.statusFilter}
        />
      )}
      {doc?.kind === 'attendance-monthly-report' && (
        <AttendanceMonthlyReportPrintView
          data={doc.data}
          settings={doc.settings}
          departmentFilter={doc.departmentFilter}
        />
      )}
      {doc?.kind === 'attendance-employee-report' && (
        <AttendanceEmployeeReportPrintView
          employee={doc.employee}
          monthLabel={doc.monthLabel}
          summary={doc.summary}
          records={doc.records}
          settings={doc.settings}
        />
      )}
      {doc?.kind === 'analytics-report' && <AnalyticsReportPrintView data={doc.data} tab={doc.tab} settings={doc.settings} />}
      {doc?.kind === 'business-summary' && <BusinessSummaryPrintView dashboard={doc.dashboard} settings={doc.settings} />}
    </div>,
    document.body
  );
}
