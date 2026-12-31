import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Banknote,
  BookOpen,
  CalendarCheck2,
  Camera,
  Clock,
  Download,
  Edit3,
  Eye,
  FolderPlus,
  History,
  LayoutGrid,
  List,
  Lock,
  Package,
  Plus,
  Printer,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Unlock,
  UserCheck,
  Wallet,
} from 'lucide-react';
import { EmployeeAvatar } from './EmployeeAvatar';
import { EmployeeProfilePanel } from './EmployeeProfilePanel';
import {
  DailyHisabPanel,
  EmployeeLedgerPanel,
  QuickLedgerEntryModal,
} from './EmployeeLedgerPanel';
import {
  EMPLOYMENT_STATUS_OPTIONS,
  getEmploymentStatusClasses,
  prepareProfilePhotoDataUrl,
} from '../lib/employeeImage';
import type { EmploymentStatus } from '../types/erp';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { Dialog } from './ui/Dialog';
import { FullPageForm } from './ui/FullPageForm';
import { Pagination, usePagination } from './ui/Pagination';
import { SearchableSelect } from './ui/SearchableSelect';
import { StatusText } from './ui/StatusText';
import { TimePicker12Hour } from './ui/TimePicker12Hour';
import { BulkActionBar, BulkCheckbox } from './ui/BulkActionBar';
import { BulkEditModal, type BulkEditFieldConfig } from './ui/BulkEditModal';
import { BulkDeleteDialog } from './ui/BulkDeleteDialog';
import { useBulkSelection } from '../hooks/useBulkSelection';
import { exportRowsToExcel, summarizeBulkResult, type BulkActionResult } from '../lib/bulkExport';
import { apiFetch } from '../lib/api';
import {
  calculateAdvancedSalary,
  extractAttendanceSettings,
  formatAttendanceStatusLabel,
  formatMinutesDuration,
  formatTime12Hour,
  formatWorkDuration,
  monthKeyToLabel,
  monthLabelToKey,
  resolveEmployeeDutySchedule,
  toMonthKey,
} from '../lib/attendanceMath';
import { formatCurrency, formatDisplayDate } from '../lib/erpMath';
import {
  calculatePurchaseItemTotal,
  calculatePurchasePaymentSummary,
  calculatePurchaseTotals,
  normalizePurchaseItems,
} from '../lib/purchaseMath';
import {
  exportBusinessSummaryPDF,
  exportEmployeeAttendancePDF,
  exportEmployeeProfilePDF,
  exportExpensesPDF,
  exportPurchasesReportPDF,
  exportSalariesReportPDF,
  exportSalaryHistoryPDF,
  exportSalarySlipPDF,
  exportSupplierLedgerPDF,
  exportSuppliersReportPDF,
} from '../lib/exports';
import {
  EMPTY_FILTER_MESSAGE,
  PAYMENT_STATUS_FILTER_OPTIONS,
  SUPPLIER_LEDGER_TYPES,
  filterAndSummarizeLedger,
} from '../lib/reportFilters';
import { printDocument } from '../lib/print';
import type {
  AttendanceMonthSummary,
  AttendanceRecord,
  AttendanceSalaryPreview,
  CompanySettings,
  DashboardData,
  Employee,
  EmployeeLateHistoryData,
  Expense,
  ExpenseCategory,
  MasterDataRecord,
  PaymentMethodConfig,
  Purchase,
  SalaryDetailsData,
  SalaryPayment,
  Supplier,
  SupplierLedgerEntry,
  SupplierPayment,
  SupplierProduct,
} from '../types/erp';

interface CommonProps {
  settings: Partial<CompanySettings>;
  onDataChanged: () => void;
  onToast: (msg: string, tone?: 'success' | 'error') => void;
  openAddTrigger?: number;
}

/* ==================== EXPENSES VIEW ==================== */
export function ExpensesView({ settings, onDataChanged, onToast, openAddTrigger = 0 }: CommonProps) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';

  const [expenses, setExpenses] = useState<Expense[]>([]);
  const expensesPager = usePagination(expenses, 25);
  const allExpenseIds = useMemo(() => expenses.map((ex) => ex.id), [expenses]);
  const pageExpenseIds = useMemo(() => expensesPager.pageItems.map((ex) => ex.id), [expensesPager.pageItems]);
  const expSelection = useBulkSelection(allExpenseIds);
  const [bulkExpEditOpen, setBulkExpEditOpen] = useState(false);
  const [bulkExpDeleteOpen, setBulkExpDeleteOpen] = useState(false);
  const [bulkExpDeleting, setBulkExpDeleting] = useState(false);
  const [monthlySummary, setMonthlySummary] = useState<Array<{ month: string; count: number; total: number }>>([]);
  const [categories, setCategories] = useState<ExpenseCategory[]>([]);
  const [methods, setMethods] = useState<PaymentMethodConfig[]>([]);

  const expenseBulkFields = useMemo<BulkEditFieldConfig[]>(
    () => [
      {
        key: 'category',
        label: 'Category',
        type: 'select',
        options: (categories.length > 0 ? categories.map((c) => c.name) : ['Utilities', 'Rent', 'Paper & Ink', 'Maintenance', 'Transport', 'Other']).map(
          (name) => ({ value: name, label: name })
        ),
      },
      {
        key: 'payment_method',
        label: 'Payment Method',
        type: 'select',
        options: (methods.length > 0 ? methods.map((m) => m.name) : ['Cash', 'Bank Transfer', 'Cheque', 'Online']).map(
          (name) => ({ value: name, label: name })
        ),
      },
      {
        key: 'vendor',
        label: 'Vendor / Payee',
        type: 'text',
        placeholder: 'Enter vendor name',
        allowEmpty: true,
      },
      {
        key: 'expense_date',
        label: 'Expense Date',
        type: 'date',
      },
      {
        key: 'notes',
        label: 'Notes',
        type: 'textarea',
        placeholder: 'Enter note to append or replace',
        supportsAppendMode: true,
      },
    ],
    [categories, methods]
  );

  async function handleBulkEditExpenses(updates: Record<string, string | number | null>) {
    const res = await apiFetch<BulkActionResult>('/api/bulk/expenses/edit', {
      method: 'POST',
      body: JSON.stringify({ ids: expSelection.selectedIdList, updates }),
    });
    const summary = summarizeBulkResult('updated', res, 'expense voucher(s)');
    onToast(summary.message, 'success');
    expSelection.clear();
    await loadExpenses();
    onDataChanged();
  }

  async function handleBulkDeleteExpenses() {
    setBulkExpDeleting(true);
    try {
      const res = await apiFetch<BulkActionResult>('/api/bulk/expenses/delete', {
        method: 'POST',
        body: JSON.stringify({ ids: expSelection.selectedIdList }),
      });
      const summary = summarizeBulkResult('deleted', res, 'expense voucher(s)');
      onToast(summary.message, (res.deleted ?? 0) > 0 ? 'success' : 'error');
      setBulkExpDeleteOpen(false);
      expSelection.clear();
      await loadExpenses();
      onDataChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Bulk delete failed.', 'error');
    } finally {
      setBulkExpDeleting(false);
    }
  }

  function handleExportSelectedExpenses() {
    const rows = expenses
      .filter((ex) => expSelection.isSelected(ex.id))
      .map((ex) => ({
        'Voucher #': ex.expense_number,
        Category: ex.category,
        Title: ex.title,
        Vendor: ex.vendor || '',
        Method: ex.payment_method,
        Date: ex.expense_date,
        Amount: ex.amount,
        Notes: ex.notes || '',
      }));
    if (rows.length === 0) return;
    exportRowsToExcel(rows, 'Selected Expenses', 'USPrintings_Selected_Expenses');
    onToast(`Exported ${rows.length} selected expense(s) to Excel.`, 'success');
  }

  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('all');
  const [methodFilter, setMethodFilter] = useState('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [form, setForm] = useState({
    category: 'Raw Materials', title: '', vendor: '', amount: '',
    payment_method: 'Cash', expense_date: new Date().toISOString().slice(0, 10), notes: '',
  });

  const [catModalOpen, setCatModalOpen] = useState(false);
  const [newCat, setNewCat] = useState({ name: '', description: '' });
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Expense | null>(null);
  const [deleting, setDeleting] = useState(false);

  async function loadLookups() {
    const [cRes, mRes] = await Promise.all([
      apiFetch<{ categories: ExpenseCategory[] }>('/api/expense-categories'),
      apiFetch<{ methods: PaymentMethodConfig[] }>('/api/payment-methods'),
    ]);
    setCategories(cRes.categories);
    setMethods(mRes.methods.filter((m) => m.is_active !== 0));
  }

  async function loadExpenses() {
    const params = new URLSearchParams();
    if (search.trim()) params.set('search', search.trim());
    if (catFilter !== 'all') params.set('category', catFilter);
    if (methodFilter !== 'all') params.set('method', methodFilter);
    if (fromDate) params.set('from', fromDate);
    if (toDate) params.set('to', toDate);
    const res = await apiFetch<{
      expenses: Expense[];
      monthly_summary: Array<{ month: string; count: number; total: number }>;
    }>(`/api/expenses?${params.toString()}`);
    setExpenses(res.expenses);
    setMonthlySummary(res.monthly_summary || []);
  }

  useEffect(() => { void loadLookups(); }, []);
  useEffect(() => {
    const t = setTimeout(() => void loadExpenses(), 160);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, catFilter, methodFilter, fromDate, toDate]);

  useEffect(() => {
    if (openAddTrigger > 0) openAdd();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openAddTrigger]);

  function openAdd() {
    setEditing(null);
    setForm({
      category: categories[0]?.name || 'Raw Materials',
      title: '', vendor: '', amount: '',
      payment_method: methods[0]?.name || 'Cash',
      expense_date: new Date().toISOString().slice(0, 10),
      notes: '',
    });
    setOpen(true);
  }

  function openEdit(ex: Expense) {
    setEditing(ex);
    setForm({
      category: ex.category,
      title: ex.title,
      vendor: ex.vendor || '',
      amount: String(ex.amount),
      payment_method: ex.payment_method || 'Cash',
      expense_date: ex.expense_date,
      notes: ex.notes || '',
    });
    setOpen(true);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const payload = { ...form, amount: Number(form.amount) };
      if (editing) {
        await apiFetch(`/api/expenses/${editing.id}`, { method: 'PUT', body: JSON.stringify(payload) });
        onToast('Expense updated.', 'success');
      } else {
        await apiFetch('/api/expenses', { method: 'POST', body: JSON.stringify(payload) });
        onToast('Expense recorded.', 'success');
      }
      setOpen(false);
      await loadExpenses();
      onDataChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save expense', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteExpense() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await apiFetch(`/api/expenses/${deleteTarget.id}`, { method: 'DELETE' });
      onToast(`Expense ${deleteTarget.expense_number} deleted.`, 'success');
      setDeleteTarget(null);
      await loadExpenses();
      onDataChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete expense', 'error');
    } finally {
      setDeleting(false);
    }
  }

  async function handleAddCategory(e: FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/api/expense-categories', { method: 'POST', body: JSON.stringify(newCat) });
      setNewCat({ name: '', description: '' });
      setCatModalOpen(false);
      await loadLookups();
      onToast('Expense category added.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to add category', 'error');
    }
  }

  const totalFiltered = expenses.reduce((s, e) => s + Number(e.amount || 0), 0);
  const catNames = categories.length > 0 ? categories.map((c) => c.name) : ['Raw Materials', 'Utilities', 'Maintenance', 'Salaries', 'Rent', 'Delivery', 'Office Supplies'];
  const editCatOptions = form.category && !catNames.includes(form.category) ? [form.category, ...catNames] : catNames;
  const methodNames = methods.length > 0 ? methods.map((m) => m.name) : ['Cash', 'Bank Transfer', 'JazzCash', 'Easypaisa', 'Cheque', 'Online'];
  const editMethodOptions = form.payment_method && !methodNames.includes(form.payment_method) ? [form.payment_method, ...methodNames] : methodNames;

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      <div className={open || catModalOpen ? 'hidden' : 'space-y-5'}>
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-[22px] font-bold text-[#1E293B] tracking-tight">Expenses</h2>
          <p className="text-[13.5px] text-slate-500 mt-0.5">
            {expenses.length} vouchers · Filtered Total: <span className="font-mono font-semibold text-rose-700">{formatCurrency(totalFiltered, currency)}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setCatModalOpen(true)} className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer">
            <FolderPlus className="w-4 h-4" /> Categories
          </button>
          <button
            type="button"
            onClick={() => {
              if (expenses.length === 0) {
                onToast(EMPTY_FILTER_MESSAGE, 'error');
                return;
              }
              printDocument({
                kind: 'expenses',
                expenses,
                settings,
                categoryFilter: catFilter,
                methodFilter,
                fromDate,
                toDate,
              });
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer"
          >
            <Printer className="w-4 h-4" /> Print
          </button>
          <button
            type="button"
            onClick={() => {
              if (expenses.length === 0) {
                onToast(EMPTY_FILTER_MESSAGE, 'error');
                return;
              }
              exportExpensesPDF(expenses, settings, 'download', {
                categoryFilter: catFilter,
                methodFilter,
                fromDate,
                toDate,
              });
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer"
          >
            <Download className="w-4 h-4" /> PDF Report
          </button>
          <button type="button" onClick={openAdd} className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-semibold rounded-lg cursor-pointer">
            <Plus className="w-4 h-4" /> Add Expense
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 flex flex-col xl:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search voucher #, description, vendor, or category..."
            className="w-full pl-9 pr-3 py-2 text-[13.5px] bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SearchableSelect
            value={catFilter}
            onChange={setCatFilter}
            ariaLabel="Filter expenses by category"
            placeholder="All Categories"
            searchPlaceholder="Search categories..."
            clearable
            clearValue="all"
            className="w-44 shrink-0"
            options={[
              { value: 'all', label: 'All Categories' },
              ...catNames.map((c) => ({ value: c, label: c })),
            ]}
          />
          <SearchableSelect
            value={methodFilter}
            onChange={setMethodFilter}
            ariaLabel="Filter expenses by payment method"
            placeholder="All Methods"
            searchPlaceholder="Search methods..."
            clearable
            clearValue="all"
            className="w-40 shrink-0"
            options={[
              { value: 'all', label: 'All Methods' },
              ...methodNames.map((m) => ({ value: m, label: m })),
            ]}
          />
          <input type="date" aria-label="From date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="px-2.5 py-2 text-[13px] border border-slate-200 rounded-lg" />
          <input type="date" aria-label="To date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="px-2.5 py-2 text-[13px] border border-slate-200 rounded-lg" />
          {(search || catFilter !== 'all' || methodFilter !== 'all' || fromDate || toDate) && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setCatFilter('all');
                setMethodFilter('all');
                setFromDate('');
                setToDate('');
              }}
              className="px-2.5 py-2 text-[12.5px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg cursor-pointer"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Monthly Summary Strip */}
      {monthlySummary.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
          {monthlySummary.slice(0, 6).map((m) => (
            <div key={m.month} className="bg-white border border-slate-200 rounded-xl p-3.5">
              <div className="text-[11.5px] text-slate-500 font-mono">{m.month}</div>
              <div className="text-[15px] font-bold font-mono tabular-nums text-slate-900 mt-0.5">{formatCurrency(m.total, currency)}</div>
              <div className="text-[11px] text-slate-400">{m.count} voucher{m.count === 1 ? '' : 's'}</div>
            </div>
          ))}
        </div>
      )}

      <BulkActionBar
        selectedCount={expSelection.selectedCount}
        totalFilteredCount={expenses.length}
        itemLabel="expense voucher(s)"
        onSelectAllFiltered={() => expSelection.selectAll(allExpenseIds)}
        onClear={expSelection.clear}
        onBulkEdit={() => setBulkExpEditOpen(true)}
        onExportSelected={handleExportSelectedExpenses}
        onBulkDelete={() => setBulkExpDeleteOpen(true)}
      />

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto erp-scroll">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
              <th className="py-2.5 pl-4 pr-2 w-10">
                <BulkCheckbox
                  checked={expSelection.pageAllSelected(pageExpenseIds)}
                  indeterminate={expSelection.pageSomeSelected(pageExpenseIds)}
                  onChange={() => expSelection.togglePage(pageExpenseIds)}
                  ariaLabel="Select all expenses on this page"
                />
              </th>
              <th className="py-2.5 px-3 erp-sticky-left">Voucher #</th>
              <th className="py-2.5 px-4">Category</th>
              <th className="py-2.5 px-4">Description</th>
              <th className="py-2.5 px-4">Vendor</th>
              <th className="py-2.5 px-4">Method</th>
              <th className="py-2.5 px-4">Date</th>
              <th className="py-2.5 px-4 text-right">Amount</th>
              <th className="py-2.5 px-5 text-right erp-sticky-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-[13px]">
            {expenses.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-10 px-5 text-center text-slate-500">
                  {EMPTY_FILTER_MESSAGE}
                </td>
              </tr>
            ) : expensesPager.pageItems.map((ex) => (
              <tr
                key={ex.id}
                className={`hover:bg-slate-50 ${expSelection.isSelected(ex.id) ? 'bg-blue-50/60 dark:bg-blue-500/10' : ''}`}
              >
                <td className="py-3 pl-4 pr-2 w-10">
                  <BulkCheckbox
                    checked={expSelection.isSelected(ex.id)}
                    onChange={() => expSelection.toggleOne(ex.id)}
                    ariaLabel={`Select expense ${ex.expense_number}`}
                  />
                </td>
                <td className="py-3 px-3 font-mono text-[#1D4ED8] whitespace-nowrap erp-sticky-left">{ex.expense_number}</td>
                <td className="py-3 px-4 text-slate-600 whitespace-nowrap">{ex.category}</td>
                <td className="py-3 px-4 font-medium text-slate-900">{ex.title}</td>
                <td className="py-3 px-4 text-slate-600">{ex.vendor || '—'}</td>
                <td className="py-3 px-4 text-slate-600">{ex.payment_method}</td>
                <td className="py-3 px-4 font-mono text-[12px] whitespace-nowrap">{formatDisplayDate(ex.expense_date, dateFormat)}</td>
                <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-rose-700 whitespace-nowrap">{formatCurrency(ex.amount, currency)}</td>
                <td className="py-3 px-5 text-right whitespace-nowrap">
                  <div className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openEdit(ex)}
                      title="Edit expense voucher"
                      aria-label={`Edit expense ${ex.expense_number}`}
                      className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(ex)}
                      title="Delete expense voucher"
                      aria-label={`Delete expense ${ex.expense_number}`}
                      className="p-1.5 rounded-lg text-slate-500 hover:text-rose-700 hover:bg-rose-50 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
        {expenses.length > 0 && (
          <Pagination
            page={expensesPager.page}
            pageSize={expensesPager.pageSize}
            totalItems={expensesPager.totalItems}
            totalPages={expensesPager.totalPages}
            onPageChange={expensesPager.setPage}
            onPageSizeChange={expensesPager.setPageSize}
            itemLabel="expenses"
          />
        )}
      </div>

      </div>

      <FullPageForm
        open={open}
        onClose={() => setOpen(false)}
        title={editing ? `Edit Expense ${editing.expense_number}` : 'Record Expense Voucher'}
        description="Log operating costs and update expense reports automatically."
        backLabel="Back to Expenses"
        submitLabel={editing ? 'Update Expense' : 'Save Expense'}
        saving={saving}
        onSubmit={handleSave}
        maxWidthClass="max-w-3xl"
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Category</label>
              <SearchableSelect
                value={form.category}
                onChange={(val) => setForm({ ...form, category: val })}
                ariaLabel="Expense category"
                placeholder="Select category"
                searchPlaceholder="Search categories..."
                options={editCatOptions.map((c) => ({ value: c, label: c }))}
              />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Amount ({currency}) *</label>
              <input required type="number" min={0.01} step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg" />
            </div>
          </div>
          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">Title / Description *</label>
            <input required type="text" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Vendor</label>
              <input type="text" value={form.vendor} onChange={(e) => setForm({ ...form, vendor: e.target.value })} className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Method</label>
              <SearchableSelect
                value={form.payment_method}
                onChange={(val) => setForm({ ...form, payment_method: val })}
                ariaLabel="Expense payment method"
                placeholder="Select method"
                searchPlaceholder="Search methods..."
                options={editMethodOptions.map((m) => ({ value: m, label: m }))}
              />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Expense Date *</label>
              <input required type="date" value={form.expense_date} onChange={(e) => setForm({ ...form, expense_date: e.target.value })} className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg" />
            </div>
          </div>
          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">Notes</label>
            <input type="text" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg" />
          </div>
        </div>
      </FullPageForm>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void handleDeleteExpense()}
        title="Delete Expense Voucher"
        description={deleteTarget ? `${deleteTarget.expense_number} · ${deleteTarget.category}` : undefined}
        message={
          deleteTarget
            ? `Delete expense "${deleteTarget.title}" (${formatCurrency(deleteTarget.amount, currency)})? Expense totals and monthly summaries will update immediately. This action cannot be undone.`
            : ''
        }
        confirmLabel="Delete Expense"
        tone="danger"
        loading={deleting}
      />

      <FullPageForm
        open={catModalOpen}
        onClose={() => setCatModalOpen(false)}
        title="Expense Categories"
        description="View existing expense categories and add new ones."
        backLabel="Back to Expenses"
        submitLabel="Add Category"
        onSubmit={handleAddCategory}
        maxWidthClass="max-w-2xl"
      >
        <div className="space-y-4">
          <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg max-h-[260px] overflow-y-auto text-[13px]">
            {categories.map((c) => (
              <div key={c.id} className="px-3.5 py-2.5">
                <div className="font-medium text-slate-900">{c.name}</div>
                {c.description && <div className="text-[11.5px] text-slate-500">{c.description}</div>}
              </div>
            ))}
          </div>
          <div className="space-y-3 pt-3 border-t border-slate-200">
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">New Category Name *</label>
              <input required type="text" placeholder="e.g. Packaging Materials" value={newCat.name} onChange={(e) => setNewCat({ ...newCat, name: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Description (optional)</label>
              <input type="text" placeholder="Optional notes about this expense category" value={newCat.description} onChange={(e) => setNewCat({ ...newCat, description: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
          </div>
        </div>
      </FullPageForm>

      <BulkEditModal
        open={bulkExpEditOpen}
        onClose={() => setBulkExpEditOpen(false)}
        title="Bulk Edit Expenses"
        selectedCount={expSelection.selectedCount}
        itemLabel="expense voucher(s)"
        fields={expenseBulkFields}
        warningNote="Voucher numbers and amounts are never altered by bulk edits."
        onApply={handleBulkEditExpenses}
      />

      <BulkDeleteDialog
        open={bulkExpDeleteOpen}
        onClose={() => setBulkExpDeleteOpen(false)}
        onConfirm={() => void handleBulkDeleteExpenses()}
        title="Delete Selected Expenses"
        selectedCount={expSelection.selectedCount}
        itemLabel="expense voucher(s)"
        sampleLabels={expenses.filter((ex) => expSelection.isSelected(ex.id)).map((ex) => `${ex.expense_number} — ${ex.title}`)}
        protectionNote="All selected expense deletions execute atomically inside one database transaction with audit logging."
        loading={bulkExpDeleting}
      />
    </div>
  );
}

/* ==================== SUPPLIERS & PURCHASES VIEW ==================== */
export function SuppliersAndPurchasesView({
  mode,
  settings,
  onToast,
  onDataChanged,
}: {
  mode: 'suppliers' | 'purchases';
  settings: Partial<CompanySettings>;
  onToast: (m: string, t?: 'success' | 'error') => void;
  onDataChanged?: () => void;
}) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const [allSuppliers, setAllSuppliers] = useState<Supplier[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const suppliersPager = usePagination(suppliers, 25);
  const purchasesPager = usePagination(purchases, 25);
  const allSupplierIds = useMemo(() => suppliers.map((s) => s.id), [suppliers]);
  const pageSupplierIds = useMemo(() => suppliersPager.pageItems.map((s) => s.id), [suppliersPager.pageItems]);
  const supSelection = useBulkSelection(allSupplierIds);
  const [bulkSupEditOpen, setBulkSupEditOpen] = useState(false);
  const [bulkSupDeleteOpen, setBulkSupDeleteOpen] = useState(false);
  const [bulkSupDeleting, setBulkSupDeleting] = useState(false);
  const [methods, setMethods] = useState<PaymentMethodConfig[]>([]);

  const supplierBulkFields = useMemo<BulkEditFieldConfig[]>(
    () => [
      {
        key: 'category',
        label: 'Category',
        type: 'select',
        options: [
          { value: 'Paper & Board', label: 'Paper & Board' },
          { value: 'Inks & Plates', label: 'Inks & Plates' },
          { value: 'Packaging', label: 'Packaging' },
          { value: 'Binding & Finishing', label: 'Binding & Finishing' },
          { value: 'Maintenance & Spares', label: 'Maintenance & Spares' },
          { value: 'General', label: 'General' },
        ],
      },
      {
        key: 'is_active',
        label: 'Account Status',
        type: 'status-toggle',
      },
      {
        key: 'address',
        label: 'Address',
        type: 'text',
        placeholder: 'Enter supplier address',
        allowEmpty: true,
      },
      {
        key: 'notes',
        label: 'Notes',
        type: 'textarea',
        placeholder: 'Enter note to append or replace',
        supportsAppendMode: true,
      },
    ],
    []
  );

  async function handleBulkEditSuppliers(updates: Record<string, string | number | null>) {
    const res = await apiFetch<BulkActionResult>('/api/bulk/suppliers/edit', {
      method: 'POST',
      body: JSON.stringify({ ids: supSelection.selectedIdList, updates }),
    });
    const summary = summarizeBulkResult('updated', res, 'supplier(s)');
    onToast(summary.message, 'success');
    supSelection.clear();
    await loadAll();
    onDataChanged?.();
  }

  async function handleBulkDeleteSuppliers() {
    setBulkSupDeleting(true);
    try {
      const res = await apiFetch<BulkActionResult>('/api/bulk/suppliers/delete', {
        method: 'POST',
        body: JSON.stringify({ ids: supSelection.selectedIdList }),
      });
      const summary = summarizeBulkResult('deleted', res, 'supplier(s)');
      onToast(summary.message, (res.deleted ?? 0) > 0 ? 'success' : 'error');
      setBulkSupDeleteOpen(false);
      supSelection.clear();
      await loadAll();
      onDataChanged?.();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Bulk delete failed.', 'error');
    } finally {
      setBulkSupDeleting(false);
    }
  }

  function handleExportSelectedSuppliers() {
    const rows = suppliers
      .filter((s) => supSelection.isSelected(s.id))
      .map((s) => ({
        Code: s.supplier_code,
        Company: s.company_name || s.name,
        Contact: s.name,
        Category: s.category,
        Phone: s.phone || '',
        Purchased: s.total_purchased ?? 0,
        Paid: s.total_paid ?? 0,
        'Pending Payable': s.pending_payable ?? s.opening_balance,
        Status: s.is_active === 0 ? 'Inactive' : 'Active',
      }));
    if (rows.length === 0) return;
    exportRowsToExcel(rows, 'Selected Suppliers', 'USPrintings_Selected_Suppliers');
    onToast(`Exported ${rows.length} selected supplier(s) to Excel.`, 'success');
  }
  const [units, setUnits] = useState<MasterDataRecord[]>([]);
  const [supplierCategories, setSupplierCategories] = useState<MasterDataRecord[]>([]);
  const [allProducts, setAllProducts] = useState<MasterDataRecord[]>([]);
  const activeUnitNames = useMemo(
    () => units.filter((u) => u.is_active !== 0).map((u) => u.name),
    [units]
  );
  const activeSupplierCategories = useMemo(
    () => supplierCategories.filter((c) => c.is_active !== 0),
    [supplierCategories]
  );
  const activeMasterProducts = useMemo(
    () => allProducts.filter((p) => p.is_active !== 0),
    [allProducts]
  );
  const defaultUnitName = useMemo(() => {
    const pcsMatch = activeUnitNames.find((u) => u.toLowerCase() === 'pcs');
    return pcsMatch || activeUnitNames[0] || 'Pcs';
  }, [activeUnitNames]);
  const defaultSupplierCategoryName = useMemo(
    () => activeSupplierCategories[0]?.name || 'Paper & Board',
    [activeSupplierCategories]
  );

  const [supSearch, setSupSearch] = useState('');
  const [supPayStatus, setSupPayStatus] = useState('all');
  const [supFromDate, setSupFromDate] = useState('');
  const [supToDate, setSupToDate] = useState('');

  const [poSearch, setPoSearch] = useState('');
  const [poPayStatus, setPoPayStatus] = useState('all');
  const [poFromDate, setPoFromDate] = useState('');
  const [poToDate, setPoToDate] = useState('');

  const [ledgerFromDate, setLedgerFromDate] = useState('');
  const [ledgerToDate, setLedgerToDate] = useState('');
  const [ledgerTypeFilter, setLedgerTypeFilter] = useState('all');

  const [supModal, setSupModal] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null);
  const [savingSup, setSavingSup] = useState(false);
  const [deleteSupTarget, setDeleteSupTarget] = useState<Supplier | null>(null);
  const [deletingSup, setDeletingSup] = useState(false);
  const [supForm, setSupForm] = useState({
    name: '', company_name: '', phone: '', category: 'Paper & Board',
    address: '', opening_balance: '0', notes: '', is_active: 1,
  });

  const [poModal, setPoModal] = useState(false);
  const [editingPurchase, setEditingPurchase] = useState<Purchase | null>(null);
  const [viewingPurchase, setViewingPurchase] = useState<Purchase | null>(null);
  const [savingPo, setSavingPo] = useState(false);
  const [deletePoTarget, setDeletePoTarget] = useState<Purchase | null>(null);
  const [deletingPo, setDeletingPo] = useState(false);

  const createBlankPurchaseRow = (defaultUnit = defaultUnitName) => ({
    rowKey: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    product_id: null as number | null,
    supplier_catalog_id: null as number | null,
    item_name: '',
    quantity: '1',
    unit: defaultUnit,
    unit_cost: '',
  });

  const [poForm, setPoForm] = useState({
    supplier_id: '',
    items: [createBlankPurchaseRow()],
    additional_charges: '0',
    discount_amount: '0',
    paid_amount: '0',
    payment_method: 'Bank Transfer',
    purchase_date: new Date().toISOString().slice(0, 10),
    status: 'Received' as Purchase['status'],
    notes: '',
  });

  // Supplier-wise products management state
  const [supProductsOpen, setSupProductsOpen] = useState(false);
  const [supProductsTarget, setSupProductsTarget] = useState<Supplier | null>(null);
  const [supAssignedProducts, setSupAssignedProducts] = useState<SupplierProduct[]>([]);
  const [supProductsLoading, setSupProductsLoading] = useState(false);
  const [editingSp, setEditingSp] = useState<SupplierProduct | null>(null);
  const [savingSp, setSavingSp] = useState(false);
  const [deleteSpTarget, setDeleteSpTarget] = useState<SupplierProduct | null>(null);
  const [deletingSp, setDeletingSp] = useState(false);
  const [spForm, setSpForm] = useState({
    product_id: '',
    supplier_sku: '',
    default_unit: '',
    default_unit_cost: '',
    notes: '',
    is_active: 1,
  });

  // Purchase form: supplier-filtered active products
  const [poSupplierProducts, setPoSupplierProducts] = useState<SupplierProduct[]>([]);
  const [poSupplierProductsLoading, setPoSupplierProductsLoading] = useState(false);
  const [poSupplierProductsSupplierId, setPoSupplierProductsSupplierId] = useState('');

  // Shared Create / Edit Supplier Master Product modal (saves straight into Settings -> Master Data -> Supplier Products)
  const [smpOpen, setSmpOpen] = useState(false);
  const [smpSaving, setSmpSaving] = useState(false);
  const [smpEditingId, setSmpEditingId] = useState<number | null>(null);
  const [smpContext, setSmpContext] = useState<{ supplierId: number | null; rowKey?: string; source: 'supplier' | 'purchase' }>({
    supplierId: null,
    source: 'supplier',
  });
  const [smpForm, setSmpForm] = useState({
    code: '',
    name: '',
    category_id: '',
    unit: 'Pcs',
    base_rate: '',
    supplier_sku: '',
    description: '',
    is_active: '1',
  });

  // Quick Create Supplier Category modal (saves straight into Settings -> Master Data -> Supplier Categories)
  const [supCatOpen, setSupCatOpen] = useState(false);
  const [supCatSaving, setSupCatSaving] = useState(false);
  const [supCatTarget, setSupCatTarget] = useState<'supplier' | 'product'>('supplier');
  const [supCatForm, setSupCatForm] = useState({ name: '', description: '' });

  // Edit / View Purchase payment history & Add Payment dialog state
  const [editingPurchasePayments, setEditingPurchasePayments] = useState<SupplierPayment[]>([]);
  const [editingPaymentsLoading, setEditingPaymentsLoading] = useState(false);
  const [viewingPurchasePayments, setViewingPurchasePayments] = useState<SupplierPayment[]>([]);
  const [viewingPaymentsLoading, setViewingPaymentsLoading] = useState(false);
  const [addPoPayOpen, setAddPoPayOpen] = useState(false);
  const [savingPoPay, setSavingPoPay] = useState(false);
  const [poPayForm, setPoPayForm] = useState({
    amount: '',
    payment_date: new Date().toISOString().slice(0, 10),
    method: 'Bank Transfer',
    reference_no: '',
    notes: '',
  });

  const [ledgerOpen, setLedgerOpen] = useState(false);
  const [ledgerData, setLedgerData] = useState<{
    supplier: Supplier;
    purchases: Purchase[];
    payments: SupplierPayment[];
    ledger: SupplierLedgerEntry[];
    summary: { opening_balance: number; total_purchased: number; total_paid: number; pending_payable: number };
  } | null>(null);
  const [payForm, setPayForm] = useState({
    amount: '', method: 'Bank Transfer', payment_date: new Date().toISOString().slice(0, 10), reference_no: '', notes: '',
  });

  async function loadAll() {
    const supParams = new URLSearchParams();
    if (supSearch.trim()) supParams.set('search', supSearch.trim());
    if (supPayStatus !== 'all') supParams.set('payment_status', supPayStatus);
    if (supFromDate) supParams.set('from', supFromDate);
    if (supToDate) supParams.set('to', supToDate);

    const poParams = new URLSearchParams();
    if (poSearch.trim()) poParams.set('search', poSearch.trim());
    if (poPayStatus !== 'all') poParams.set('payment_status', poPayStatus);
    if (poFromDate) poParams.set('from', poFromDate);
    if (poToDate) poParams.set('to', poToDate);

    const [allSRes, sRes, pRes, mRes, uRes, catRes, prodRes] = await Promise.all([
      apiFetch<{ suppliers: Supplier[] }>('/api/suppliers'),
      apiFetch<{ suppliers: Supplier[] }>(`/api/suppliers?${supParams.toString()}`),
      apiFetch<{ purchases: Purchase[] }>(`/api/purchases?${poParams.toString()}`),
      apiFetch<{ methods: PaymentMethodConfig[] }>('/api/payment-methods'),
      apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/units'),
      apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/supplier_categories'),
      apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/supplier_products'),
    ]);
    setAllSuppliers(allSRes.suppliers);
    setSuppliers(sRes.suppliers);
    setPurchases(pRes.purchases);
    setMethods(mRes.methods.filter((m) => m.is_active !== 0));
    setUnits(uRes.items || []);
    setSupplierCategories(catRes.items || []);
    setAllProducts(prodRes.items || []);
    if (allSRes.suppliers.length > 0 && !poForm.supplier_id) {
      setPoForm((p) => ({ ...p, supplier_id: String(allSRes.suppliers[0].id) }));
    }
  }

  useEffect(() => {
    const t = setTimeout(() => void loadAll(), 150);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supSearch, supPayStatus, supFromDate, supToDate, poSearch, poPayStatus, poFromDate, poToDate]);

  function openAddSupplier() {
    setEditingSupplier(null);
    setSupForm({ name: '', company_name: '', phone: '', category: defaultSupplierCategoryName, address: '', opening_balance: '0', notes: '', is_active: 1 });
    setSupModal(true);
  }

  function openEditSupplier(s: Supplier) {
    setEditingSupplier(s);
    setSupForm({
      name: s.name,
      company_name: s.company_name || '',
      phone: s.phone || '',
      category: s.category || defaultSupplierCategoryName,
      address: s.address || '',
      opening_balance: String(s.opening_balance ?? 0),
      notes: s.notes || '',
      is_active: s.is_active !== undefined ? Number(s.is_active) : 1,
    });
    setSupModal(true);
  }

  async function loadPurchaseSupplierProducts(supplierId: string): Promise<SupplierProduct[]> {
    if (!supplierId) {
      setPoSupplierProducts([]);
      setPoSupplierProductsSupplierId('');
      return [];
    }
    setPoSupplierProductsLoading(true);
    try {
      const res = await apiFetch<{ products: SupplierProduct[] }>(
        `/api/suppliers/${supplierId}/products?active_only=1`
      );
      const list = res.products || [];
      setPoSupplierProducts(list);
      setPoSupplierProductsSupplierId(supplierId);
      return list;
    } catch {
      setPoSupplierProducts([]);
      setPoSupplierProductsSupplierId(supplierId);
      return [];
    } finally {
      setPoSupplierProductsLoading(false);
    }
  }

  async function loadPurchasePaymentsForEdit(purchaseId: number) {
    setEditingPaymentsLoading(true);
    try {
      const res = await apiFetch<{ purchase: Purchase; payments: SupplierPayment[] }>(
        `/api/purchases/${purchaseId}/payments`
      );
      setEditingPurchasePayments(res.payments || []);
      if (res.purchase) {
        setEditingPurchase((prev) =>
          prev && prev.id === purchaseId
            ? {
                ...prev,
                paid_amount: res.purchase.paid_amount,
                remaining_amount: res.purchase.remaining_amount,
                linked_payments_count: res.payments.length,
              }
            : prev
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load payment history', 'error');
    } finally {
      setEditingPaymentsLoading(false);
    }
  }

  function openViewPurchase(pu: Purchase) {
    setViewingPurchase(pu);
    setViewingPurchasePayments([]);
    setViewingPaymentsLoading(true);
    void apiFetch<{ purchase: Purchase; payments: SupplierPayment[] }>(`/api/purchases/${pu.id}/payments`)
      .then((res) => {
        setViewingPurchasePayments(res.payments || []);
        if (res.purchase) {
          setViewingPurchase((prev) => (prev && prev.id === pu.id ? { ...prev, ...res.purchase } : prev));
        }
      })
      .catch(() => {})
      .finally(() => setViewingPaymentsLoading(false));
  }

  async function openSupplierProducts(s: Supplier) {
    setSupProductsTarget(s);
    setEditingSp(null);
    setSpForm({
      product_id: '',
      supplier_sku: '',
      default_unit: '',
      default_unit_cost: '',
      notes: '',
      is_active: 1,
    });
    setSupProductsOpen(true);
    setSupProductsLoading(true);
    try {
      const [spRes, uRes, catRes, prodRes] = await Promise.all([
        apiFetch<{ products: SupplierProduct[] }>(`/api/suppliers/${s.id}/products`),
        apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/units'),
        apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/supplier_categories'),
        apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/supplier_products'),
      ]);
      setSupAssignedProducts(spRes.products || []);
      setUnits(uRes.items || []);
      setSupplierCategories(catRes.items || []);
      setAllProducts(prodRes.items || []);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load supplier products', 'error');
    } finally {
      setSupProductsLoading(false);
    }
  }

  async function refreshSupplierProducts(supplierId: number) {
    const spRes = await apiFetch<{ products: SupplierProduct[] }>(`/api/suppliers/${supplierId}/products`);
    setSupAssignedProducts(spRes.products || []);
  }

  function startEditSupplierProduct(sp: SupplierProduct) {
    setEditingSp(sp);
    setSpForm({
      product_id: String(sp.product_id),
      supplier_sku: sp.supplier_sku || '',
      default_unit: sp.default_unit || sp.effective_unit || '',
      default_unit_cost:
        sp.default_unit_cost !== null && sp.default_unit_cost !== undefined
          ? String(sp.default_unit_cost)
          : sp.effective_unit_cost !== undefined
            ? String(sp.effective_unit_cost)
            : '',
      notes: sp.notes || '',
      is_active: sp.is_active !== undefined ? Number(sp.is_active) : 1,
    });
  }

  function resetSupplierProductForm() {
    setEditingSp(null);
    setSpForm({
      product_id: '',
      supplier_sku: '',
      default_unit: '',
      default_unit_cost: '',
      notes: '',
      is_active: 1,
    });
  }

  async function handleSaveSupplierProduct() {
    if (!supProductsTarget || savingSp) return;
    if (!editingSp && !spForm.product_id) {
      onToast('Please select a supplier product or click "+ New Product".', 'error');
      return;
    }
    const parsedCost = spForm.default_unit_cost.trim() === '' ? null : Number(spForm.default_unit_cost);
    if (parsedCost !== null && (!Number.isFinite(parsedCost) || parsedCost < 0)) {
      onToast('Default purchase price must be a valid non-negative number.', 'error');
      return;
    }

    setSavingSp(true);
    try {
      if (editingSp) {
        await apiFetch(`/api/suppliers/${supProductsTarget.id}/products/${editingSp.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            supplier_sku: spForm.supplier_sku.trim(),
            default_unit: spForm.default_unit.trim(),
            default_unit_cost: parsedCost,
            notes: spForm.notes.trim(),
            is_active: Number(spForm.is_active),
          }),
        });
        onToast('Supplier product updated.', 'success');
      } else {
        await apiFetch(`/api/suppliers/${supProductsTarget.id}/products`, {
          method: 'POST',
          body: JSON.stringify({
            product_id: Number(spForm.product_id),
            supplier_sku: spForm.supplier_sku.trim(),
            default_unit: spForm.default_unit.trim(),
            default_unit_cost: parsedCost,
            notes: spForm.notes.trim(),
            is_active: 1,
          }),
        });
        onToast('Product assigned to supplier.', 'success');
      }
      resetSupplierProductForm();
      await refreshSupplierProducts(supProductsTarget.id);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save supplier product', 'error');
    } finally {
      setSavingSp(false);
    }
  }

  async function handleDeleteSupplierProduct() {
    if (!supProductsTarget || !deleteSpTarget || deletingSp) return;
    setDeletingSp(true);
    try {
      await apiFetch(`/api/suppliers/${supProductsTarget.id}/products/${deleteSpTarget.id}`, {
        method: 'DELETE',
      });
      onToast(`Removed "${deleteSpTarget.product_name}" from supplier.`, 'success');
      if (editingSp?.id === deleteSpTarget.id) resetSupplierProductForm();
      setDeleteSpTarget(null);
      await refreshSupplierProducts(supProductsTarget.id);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to remove supplier product', 'error');
    } finally {
      setDeletingSp(false);
    }
  }

  function openCreateSupplierMasterProduct(source: 'supplier' | 'purchase', supplierId: number | null, rowKey?: string) {
    setSmpEditingId(null);
    setSmpContext({ supplierId, rowKey, source });
    const supplierRecord = supplierId ? allSuppliers.find((s) => s.id === supplierId) : null;
    const matchedCat = supplierRecord?.category
      ? activeSupplierCategories.find((c) => c.name.toLowerCase() === supplierRecord.category.toLowerCase())
      : activeSupplierCategories[0];
    setSmpForm({
      code: '',
      name: '',
      category_id: matchedCat ? String(matchedCat.id) : '',
      unit: defaultUnitName,
      base_rate: '',
      supplier_sku: '',
      description: '',
      is_active: '1',
    });
    setSmpOpen(true);
  }

  function openEditSupplierMasterProduct(sp: SupplierProduct, source: 'supplier' | 'purchase', supplierId: number | null, rowKey?: string) {
    const catalogId = Number(sp.catalog_product_id || sp.product_id);
    const masterRow = allProducts.find((p) => p.id === catalogId);
    setSmpEditingId(catalogId);
    setSmpContext({ supplierId, rowKey, source });
    setSmpForm({
      code: masterRow?.code || sp.product_code || '',
      name: masterRow?.name || sp.product_name || '',
      category_id: masterRow?.category_id ? String(masterRow.category_id) : sp.category_id ? String(sp.category_id) : '',
      unit: masterRow?.unit || sp.effective_unit || sp.product_unit || defaultUnitName,
      base_rate: String(masterRow?.base_rate ?? sp.effective_unit_cost ?? sp.product_base_rate ?? 0),
      supplier_sku: sp.supplier_sku || '',
      description: masterRow?.description || sp.product_description || '',
      is_active: String(masterRow?.is_active ?? sp.product_is_active ?? 1),
    });
    setSmpOpen(true);
  }

  async function handleSaveSupplierMasterProduct(e: FormEvent) {
    e.preventDefault();
    if (smpSaving) return;
    if (!smpForm.name.trim()) {
      onToast('Product name is required.', 'error');
      return;
    }
    setSmpSaving(true);
    try {
      const payload = {
        code: smpForm.code.trim(),
        name: smpForm.name.trim(),
        category_id: smpForm.category_id ? Number(smpForm.category_id) : null,
        unit: smpForm.unit.trim() || defaultUnitName || 'Pcs',
        base_rate: smpForm.base_rate.trim() === '' ? 0 : Math.max(0, Number(smpForm.base_rate) || 0),
        description: smpForm.description.trim(),
        is_active: Number(smpForm.is_active),
        supplier_id: smpContext.supplierId ?? null,
        supplier_sku: smpForm.supplier_sku.trim(),
        assign_to_supplier: Boolean(smpContext.supplierId) && smpEditingId === null,
      };
      const res = smpEditingId
        ? await apiFetch<{ product: MasterDataRecord; supplier_product: SupplierProduct | null }>(
            `/api/supplier-master/products/${smpEditingId}`,
            { method: 'PUT', body: JSON.stringify(payload) }
          )
        : await apiFetch<{ product: MasterDataRecord; supplier_product: SupplierProduct | null }>(
            '/api/supplier-master/products',
            { method: 'POST', body: JSON.stringify(payload) }
          );

      const savedProd = res.product;
      setAllProducts((prev) => {
        const exists = prev.some((p) => p.id === savedProd.id);
        return exists ? prev.map((p) => (p.id === savedProd.id ? savedProd : p)) : [savedProd, ...prev];
      });

      if (smpContext.supplierId) {
        if (smpContext.source === 'supplier' && supProductsTarget?.id === smpContext.supplierId) {
          await refreshSupplierProducts(smpContext.supplierId);
        }
        const refreshed = await loadPurchaseSupplierProducts(String(smpContext.supplierId));
        if (smpContext.source === 'purchase') {
          const targetSp = refreshed.find((sp) => Number(sp.catalog_product_id || sp.product_id) === Number(savedProd.id)) || res.supplier_product;
          if (targetSp) {
            const autoUnit = targetSp.effective_unit || targetSp.default_unit || savedProd.unit || defaultUnitName;
            const autoCost = String(targetSp.effective_unit_cost ?? savedProd.base_rate ?? '');
            const targetKey = smpContext.rowKey;
            setPoForm((prev) => {
              const items = [...prev.items];
              const idx = targetKey
                ? items.findIndex((it) => it.rowKey === targetKey)
                : items.findIndex((it) => !it.supplier_catalog_id && !it.item_name.trim());
              if (idx >= 0) {
                items[idx] = {
                  ...items[idx],
                  product_id: null,
                  supplier_catalog_id: Number(savedProd.id),
                  item_name: savedProd.name,
                  unit: autoUnit,
                  unit_cost: autoCost,
                };
              } else if (!smpEditingId) {
                items.push({
                  ...createBlankPurchaseRow(autoUnit),
                  supplier_catalog_id: Number(savedProd.id),
                  item_name: savedProd.name,
                  unit: autoUnit,
                  unit_cost: autoCost,
                });
              }
              return { ...prev, items };
            });
          }
        }
      }

      onToast(
        smpEditingId
          ? 'Supplier product updated in Settings Master Data.'
          : 'New supplier product saved to Settings Master Data.',
        'success'
      );
      setSmpOpen(false);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save supplier product', 'error');
    } finally {
      setSmpSaving(false);
    }
  }

  function openQuickAddSupplierCategory(target: 'supplier' | 'product') {
    setSupCatTarget(target);
    setSupCatForm({ name: '', description: '' });
    setSupCatOpen(true);
  }

  async function handleSaveQuickSupplierCategory(e: FormEvent) {
    e.preventDefault();
    if (supCatSaving || !supCatForm.name.trim()) return;
    setSupCatSaving(true);
    try {
      const res = await apiFetch<{ category: MasterDataRecord }>('/api/supplier-master/categories', {
        method: 'POST',
        body: JSON.stringify({
          name: supCatForm.name.trim(),
          description: supCatForm.description.trim(),
          is_active: 1,
        }),
      });
      const created = res.category;
      setSupplierCategories((prev) =>
        [...prev, created].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
      );
      if (supCatTarget === 'supplier') {
        setSupForm((prev) => ({ ...prev, category: created.name }));
      } else {
        setSmpForm((prev) => ({ ...prev, category_id: String(created.id) }));
      }
      setSupCatOpen(false);
      onToast(`Category "${created.name}" saved to Settings Master Data.`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to create supplier category', 'error');
    } finally {
      setSupCatSaving(false);
    }
  }

  async function handlePurchaseSupplierChange(nextSupplierId: string) {
    setPoForm((prev) => ({ ...prev, supplier_id: nextSupplierId }));
    const assigned = await loadPurchaseSupplierProducts(nextSupplierId);
    const allowedIds = new Set(assigned.map((p) => Number(p.catalog_product_id || p.product_id)));
    let clearedCount = 0;
    setPoForm((prev) => {
      if (prev.supplier_id !== nextSupplierId) return prev;
      const nextItems = prev.items.map((row) => {
        const hasSelection = Boolean(row.supplier_catalog_id) || Boolean(row.item_name.trim());
        if (!hasSelection) return row;
        if (row.supplier_catalog_id && allowedIds.has(Number(row.supplier_catalog_id))) return row;
        clearedCount += 1;
        return {
          ...row,
          product_id: null,
          supplier_catalog_id: null,
          item_name: '',
          unit: defaultUnitName,
          unit_cost: '',
        };
      });
      return { ...prev, items: nextItems };
    });
    if (clearedCount > 0) {
      onToast(`Cleared ${clearedCount} item(s) not assigned to the selected supplier.`, 'success');
    }
  }

  function handleSelectPurchaseProduct(rowKey: string, productIdStr: string) {
    if (!productIdStr) {
      setPoForm((prev) => ({
        ...prev,
        items: prev.items.map((row) =>
          row.rowKey === rowKey ? { ...row, product_id: null, supplier_catalog_id: null, item_name: '', unit_cost: '' } : row
        ),
      }));
      return;
    }
    const found = poSupplierProducts.find((sp) => String(sp.catalog_product_id || sp.product_id) === productIdStr);
    if (!found) return;
    const autoUnit = found.effective_unit || found.default_unit || found.product_unit || defaultUnitName;
    const autoCost =
      found.effective_unit_cost !== undefined && found.effective_unit_cost !== null
        ? String(found.effective_unit_cost)
        : String(found.product_base_rate ?? '');
    setPoForm((prev) => ({
      ...prev,
      items: prev.items.map((row) =>
        row.rowKey === rowKey
          ? {
              ...row,
              product_id: null,
              supplier_catalog_id: Number(found.catalog_product_id || found.product_id),
              item_name: found.product_name || '',
              unit: autoUnit,
              unit_cost: autoCost,
            }
          : row
      ),
    }));
  }

  function openAddPurchase() {
    setEditingPurchase(null);
    setEditingPurchasePayments([]);
    void apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/units')
      .then((res) => setUnits(res.items || []))
      .catch(() => {});
    const defaultSup = suppliers.find((s) => s.is_active !== 0) || suppliers[0];
    const defaultSupId = defaultSup ? String(defaultSup.id) : '';
    setPoForm({
      supplier_id: defaultSupId,
      items: [createBlankPurchaseRow(defaultUnitName)],
      additional_charges: '0',
      discount_amount: '0',
      paid_amount: '0',
      payment_method: methods[0]?.name || 'Bank Transfer',
      purchase_date: new Date().toISOString().slice(0, 10),
      status: 'Received',
      notes: '',
    });
    void loadPurchaseSupplierProducts(defaultSupId);
    setPoModal(true);
  }

  function openEditPurchase(pu: Purchase) {
    setEditingPurchase(pu);
    setEditingPurchasePayments([]);
    void apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/units')
      .then((res) => setUnits(res.items || []))
      .catch(() => {});
    void loadPurchaseSupplierProducts(String(pu.supplier_id));
    void loadPurchasePaymentsForEdit(pu.id);
    const items = normalizePurchaseItems(pu);
    setPoForm({
      supplier_id: String(pu.supplier_id),
      items: items.map((it, idx) => ({
        rowKey: `${pu.id}-${it.id ?? idx}-${Math.random().toString(36).slice(2, 6)}`,
        product_id: it.product_id !== undefined && it.product_id !== null ? Number(it.product_id) : null,
        supplier_catalog_id: it.supplier_catalog_id !== undefined && it.supplier_catalog_id !== null ? Number(it.supplier_catalog_id) : null,
        item_name: it.item_name,
        quantity: String(it.quantity),
        unit: it.unit || '',
        unit_cost: String(it.unit_cost),
      })),
      additional_charges: String(pu.additional_charges ?? 0),
      discount_amount: String(pu.discount_amount ?? 0),
      paid_amount: String(pu.paid_amount ?? 0),
      payment_method: methods[0]?.name || 'Bank Transfer',
      purchase_date: pu.purchase_date,
      status: pu.status,
      notes: pu.notes || '',
    });
    setPoModal(true);
  }

  function openAddPurchasePaymentDialog() {
    if (!editingPurchase) return;
    const rem = Math.max(0, editPoRemaining);
    setPoPayForm({
      amount: rem > 0 ? String(rem) : '',
      payment_date: new Date().toISOString().slice(0, 10),
      method: methods[0]?.name || 'Bank Transfer',
      reference_no: '',
      notes: '',
    });
    setAddPoPayOpen(true);
  }

  async function handleSavePurchasePayment(e: FormEvent) {
    e.preventDefault();
    if (!editingPurchase || savingPoPay) return;
    const amt = Number(poPayForm.amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      onToast('Enter a valid payment amount greater than zero.', 'error');
      return;
    }
    const maxAllowed = Math.max(0, editPoRemaining);
    if (amt > maxAllowed + 0.0001) {
      onToast(`Payment amount cannot exceed remaining balance (${formatCurrency(maxAllowed, currency)}).`, 'error');
      return;
    }
    setSavingPoPay(true);
    try {
      await apiFetch('/api/supplier-payments', {
        method: 'POST',
        body: JSON.stringify({
          supplier_id: editingPurchase.supplier_id,
          purchase_id: editingPurchase.id,
          amount: amt,
          payment_date: poPayForm.payment_date,
          method: poPayForm.method,
          reference_no: poPayForm.reference_no.trim(),
          notes: poPayForm.notes.trim(),
        }),
      });
      onToast(`Added payment of ${formatCurrency(amt, currency)}.`, 'success');
      setAddPoPayOpen(false);
      await loadPurchasePaymentsForEdit(editingPurchase.id);
      await loadAll();
      onDataChanged?.();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to record payment', 'error');
    } finally {
      setSavingPoPay(false);
    }
  }

  function addPurchaseItemRow() {
    setPoForm((prev) => ({ ...prev, items: [...prev.items, createBlankPurchaseRow()] }));
  }

  function updatePurchaseItemRow(
    rowKey: string,
    field: 'item_name' | 'quantity' | 'unit' | 'unit_cost',
    value: string
  ) {
    setPoForm((prev) => ({
      ...prev,
      items: prev.items.map((row) => (row.rowKey === rowKey ? { ...row, [field]: value } : row)),
    }));
  }

  function removePurchaseItemRow(rowKey: string) {
    setPoForm((prev) => {
      if (prev.items.length <= 1) return prev;
      return { ...prev, items: prev.items.filter((row) => row.rowKey !== rowKey) };
    });
  }

  async function openSupplierLedger(supplierId: number) {
    try {
      const res = await apiFetch<{
        supplier: Supplier;
        purchases: Purchase[];
        payments: SupplierPayment[];
        ledger: SupplierLedgerEntry[];
        summary: { opening_balance: number; total_purchased: number; total_paid: number; pending_payable: number };
      }>(`/api/suppliers/${supplierId}/ledger`);
      setLedgerData(res);
      setPayForm({ amount: '', method: methods[0]?.name || 'Bank Transfer', payment_date: new Date().toISOString().slice(0, 10), reference_no: '', notes: '' });
      setLedgerOpen(true);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load supplier ledger', 'error');
    }
  }

  async function handleSaveSupplier(e: FormEvent) {
    e.preventDefault();
    if (savingSup) return;
    setSavingSup(true);
    try {
      const payload = {
        ...supForm,
        opening_balance: Number(supForm.opening_balance) || 0,
        is_active: Number(supForm.is_active),
      };
      if (editingSupplier) {
        await apiFetch(`/api/suppliers/${editingSupplier.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        onToast('Supplier updated.', 'success');
      } else {
        await apiFetch('/api/suppliers', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onToast('Supplier added.', 'success');
      }
      setSupModal(false);
      setEditingSupplier(null);
      setSupForm({ name: '', company_name: '', phone: '', category: 'Paper & Board', address: '', opening_balance: '0', notes: '', is_active: 1 });
      await loadAll();
      onDataChanged?.();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save supplier', 'error');
    } finally {
      setSavingSup(false);
    }
  }

  async function handleDeleteSupplier() {
    if (!deleteSupTarget || deletingSup) return;
    setDeletingSup(true);
    try {
      await apiFetch(`/api/suppliers/${deleteSupTarget.id}`, { method: 'DELETE' });
      onToast(`Supplier ${deleteSupTarget.supplier_code} deleted.`, 'success');
      setDeleteSupTarget(null);
      await loadAll();
      onDataChanged?.();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete supplier', 'error');
    } finally {
      setDeletingSup(false);
    }
  }

  async function handleSavePurchase(e: FormEvent) {
    e.preventDefault();
    if (savingPo) return;

    if (!poForm.supplier_id) {
      onToast('Please select a supplier first.', 'error');
      return;
    }

    const cleanedItems = poForm.items.map((row) => ({
      product_id: row.product_id ?? null,
      supplier_catalog_id: row.supplier_catalog_id ?? null,
      item_name: row.item_name.trim(),
      quantity: Number(row.quantity),
      unit: row.unit.trim(),
      unit_cost: Number(row.unit_cost === '' ? 0 : row.unit_cost),
    }));

    if (cleanedItems.length === 0) {
      onToast('Add at least one item row.', 'error');
      return;
    }
    const invalidRowIdx = cleanedItems.findIndex(
      (it) => !it.item_name || !Number.isFinite(it.quantity) || it.quantity <= 0 || !Number.isFinite(it.unit_cost) || it.unit_cost < 0
    );
    if (invalidRowIdx !== -1) {
      onToast(`Please select a product and enter valid quantity and unit price for row #${invalidRowIdx + 1}.`, 'error');
      return;
    }
    if (activeUnitNames.length > 0) {
      const missingUnitIdx = cleanedItems.findIndex((it) => !it.unit);
      if (missingUnitIdx !== -1) {
        onToast(`Please select a unit for row #${missingUnitIdx + 1}.`, 'error');
        return;
      }
    }

    const additionalCharges = Math.max(0, Number(poForm.additional_charges) || 0);
    const discountAmount = Math.max(0, Number(poForm.discount_amount) || 0);
    const initialPaid = Math.max(0, Number(poForm.paid_amount) || 0);
    if (!editingPurchase) {
      const checkTotals = calculatePurchaseTotals(cleanedItems, additionalCharges, discountAmount);
      if (initialPaid > checkTotals.grandTotal + 0.0001) {
        onToast(
          `Initial payment (${formatCurrency(initialPaid, currency)}) cannot exceed Grand Total (${formatCurrency(checkTotals.grandTotal, currency)}).`,
          'error'
        );
        return;
      }
    }

    setSavingPo(true);
    try {
      if (editingPurchase) {
        await apiFetch(`/api/purchases/${editingPurchase.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            supplier_id: Number(poForm.supplier_id),
            items: cleanedItems,
            additional_charges: additionalCharges,
            discount_amount: discountAmount,
            purchase_date: poForm.purchase_date,
            status: poForm.status,
            notes: poForm.notes,
          }),
        });
        onToast(`Purchase ${editingPurchase.purchase_number} updated.`, 'success');
      } else {
        await apiFetch('/api/purchases', {
          method: 'POST',
          body: JSON.stringify({
            supplier_id: Number(poForm.supplier_id),
            items: cleanedItems,
            additional_charges: additionalCharges,
            discount_amount: discountAmount,
            paid_amount: initialPaid,
            payment_method: poForm.payment_method,
            purchase_date: poForm.purchase_date,
            status: poForm.status,
            notes: poForm.notes,
          }),
        });
        onToast(
          initialPaid > 0
            ? 'Purchase recorded and initial payment saved to payment history.'
            : 'Purchase recorded and supplier ledger updated.',
          'success'
        );
      }
      setPoModal(false);
      setEditingPurchase(null);
      setPoForm((p) => ({
        ...p,
        items: [createBlankPurchaseRow()],
        additional_charges: '0',
        discount_amount: '0',
        paid_amount: '0',
        notes: '',
      }));
      await loadAll();
      onDataChanged?.();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save purchase', 'error');
    } finally {
      setSavingPo(false);
    }
  }

  async function handleDeletePurchase() {
    if (!deletePoTarget || deletingPo) return;
    setDeletingPo(true);
    try {
      await apiFetch(`/api/purchases/${deletePoTarget.id}`, { method: 'DELETE' });
      onToast(`Purchase ${deletePoTarget.purchase_number} deleted.`, 'success');
      setDeletePoTarget(null);
      await loadAll();
      onDataChanged?.();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete purchase', 'error');
    } finally {
      setDeletingPo(false);
    }
  }

  async function handleSupplierPayment(e: FormEvent) {
    e.preventDefault();
    if (!ledgerData) return;
    try {
      await apiFetch('/api/supplier-payments', {
        method: 'POST',
        body: JSON.stringify({
          supplier_id: ledgerData.supplier.id,
          amount: Number(payForm.amount),
          method: payForm.method,
          payment_date: payForm.payment_date,
          reference_no: payForm.reference_no,
          notes: payForm.notes,
        }),
      });
      onToast('Supplier payment recorded.', 'success');
      await loadAll();
      onDataChanged?.();
      await openSupplierLedger(ledgerData.supplier.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to post supplier payment', 'error');
    }
  }

  const methodNames = methods.length > 0 ? methods.map((m) => m.name) : ['Cash', 'Bank Transfer', 'JazzCash', 'Easypaisa', 'Cheque'];
  const editPoHasLinkedPayments = Boolean(
    editingPurchase && ((editingPurchase.linked_payments_count ?? 0) > 0 || (editingPurchase.paid_amount ?? 0) > 0)
  );
  const editPoTotals = calculatePurchaseTotals(
    poForm.items.map((row) => ({
      quantity: Number(row.quantity) || 0,
      unit_cost: Number(row.unit_cost) || 0,
    })),
    Number(poForm.additional_charges) || 0,
    Number(poForm.discount_amount) || 0
  );
  const editPoTotal = editPoTotals.grandTotal;
  const editPoInitialPaidInput = Math.max(0, Number(poForm.paid_amount) || 0);
  const editPoPaidFromHistory = editingPurchasePayments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
  const editPoPaid = editingPurchase
    ? editingPurchasePayments.length > 0
      ? editPoPaidFromHistory
      : Number(editingPurchase.paid_amount ?? 0)
    : editPoInitialPaidInput;
  const createPoPaymentSummary = calculatePurchasePaymentSummary(editPoTotal, editPoInitialPaidInput);
  const createPoOverpaid = !editingPurchase && editPoInitialPaidInput > editPoTotal + 0.0001;
  const editPoRemaining = poForm.status === 'Cancelled' ? 0 : Math.max(0, editPoTotal - editPoPaid);

  const deleteSupHasLinks = Boolean(
    deleteSupTarget && ((deleteSupTarget.purchases_count ?? 0) > 0 || (deleteSupTarget.payments_count ?? 0) > 0)
  );
  const deletePoHasLinks = Boolean(
    deletePoTarget && ((deletePoTarget.linked_payments_count ?? 0) > 0 || (deletePoTarget.paid_amount ?? 0) > 0)
  );

  const filteredSupplierLedger = useMemo(() => {
    if (!ledgerData) {
      return {
        entries: [] as SupplierLedgerEntry[],
        openingBalance: 0,
        totalDebit: 0,
        totalCredit: 0,
        closingBalance: 0,
      };
    }
    return filterAndSummarizeLedger(ledgerData.ledger, {
      fromDate: ledgerFromDate,
      toDate: ledgerToDate,
      entryType: ledgerTypeFilter,
      defaultOpeningBalance: ledgerData.summary.opening_balance,
      defaultClosingBalance: ledgerData.summary.pending_payable,
    });
  }, [ledgerData, ledgerFromDate, ledgerToDate, ledgerTypeFilter]);

  const supTotals = useMemo(
    () => ({
      purchased: suppliers.reduce((s, sp) => s + Number(sp.total_purchased || 0), 0),
      paid: suppliers.reduce((s, sp) => s + Number(sp.total_paid || 0), 0),
      payable: suppliers.reduce((s, sp) => s + Number(sp.pending_payable || 0), 0),
    }),
    [suppliers]
  );

  const poTotals = useMemo(() => {
    const active = purchases.filter((p) => p.status !== 'Cancelled');
    return {
      total: active.reduce((s, p) => s + Number(p.total_amount || 0), 0),
      paid: active.reduce((s, p) => s + Number(p.paid_amount || 0), 0),
      remaining: active.reduce((s, p) => s + Number(p.remaining_amount ?? Math.max(0, p.total_amount - (p.paid_amount || 0))), 0),
    };
  }, [purchases]);

  if (mode === 'suppliers') {
    return (
      <div className="space-y-5 max-w-[1440px] mx-auto">
        <div className={supModal || (ledgerOpen && Boolean(ledgerData)) || (supProductsOpen && Boolean(supProductsTarget)) ? 'hidden' : 'space-y-5'}>
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h2 className="text-[22px] font-bold text-[#1E293B] tracking-tight">Suppliers</h2>
            <p className="text-[13.5px] text-slate-500 mt-0.5">
              {suppliers.length} suppliers · Purchased: <span className="font-mono font-semibold text-slate-800">{formatCurrency(supTotals.purchased, currency)}</span> · Paid: <span className="font-mono font-semibold text-emerald-700">{formatCurrency(supTotals.paid, currency)}</span> · Payable: <span className="font-mono font-semibold text-amber-700">{formatCurrency(supTotals.payable, currency)}</span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (suppliers.length === 0) {
                  onToast(EMPTY_FILTER_MESSAGE, 'error');
                  return;
                }
                printDocument({
                  kind: 'suppliers-report',
                  suppliers,
                  settings,
                  statusFilter: supPayStatus,
                  fromDate: supFromDate,
                  toDate: supToDate,
                });
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer"
            >
              <Printer className="w-4 h-4" /> Print
            </button>
            <button
              type="button"
              onClick={() => {
                if (suppliers.length === 0) {
                  onToast(EMPTY_FILTER_MESSAGE, 'error');
                  return;
                }
                exportSuppliersReportPDF(suppliers, settings, {
                  statusFilter: supPayStatus,
                  fromDate: supFromDate,
                  toDate: supToDate,
                });
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer"
            >
              <Download className="w-4 h-4" /> PDF Report
            </button>
            <button type="button" onClick={openAddSupplier} className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1D4ED8] text-white text-[13px] font-semibold rounded-lg cursor-pointer w-fit">
              <Plus className="w-4 h-4" /> Add Supplier
            </button>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-3.5 flex flex-col xl:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={supSearch}
              onChange={(e) => setSupSearch(e.target.value)}
              placeholder="Search supplier code, company, contact, category, or phone..."
              className="w-full pl-9 pr-3 py-2 text-[13.5px] bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter suppliers by payment status"
              value={supPayStatus}
              onChange={(e) => setSupPayStatus(e.target.value)}
              className="px-3 py-2 text-[13px] bg-white border border-slate-200 rounded-lg"
            >
              {PAYMENT_STATUS_FILTER_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
            <input type="date" aria-label="From date" value={supFromDate} onChange={(e) => setSupFromDate(e.target.value)} className="px-2.5 py-2 text-[13px] border border-slate-200 rounded-lg" />
            <input type="date" aria-label="To date" value={supToDate} onChange={(e) => setSupToDate(e.target.value)} className="px-2.5 py-2 text-[13px] border border-slate-200 rounded-lg" />
            {(supSearch || supPayStatus !== 'all' || supFromDate || supToDate) && (
              <button
                type="button"
                onClick={() => {
                  setSupSearch('');
                  setSupPayStatus('all');
                  setSupFromDate('');
                  setSupToDate('');
                }}
                className="px-2.5 py-2 text-[12.5px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        <BulkActionBar
          selectedCount={supSelection.selectedCount}
          totalFilteredCount={suppliers.length}
          itemLabel="supplier account(s)"
          onSelectAllFiltered={() => supSelection.selectAll(allSupplierIds)}
          onClear={supSelection.clear}
          onBulkEdit={() => setBulkSupEditOpen(true)}
          onExportSelected={handleExportSelectedSuppliers}
          onBulkDelete={() => setBulkSupDeleteOpen(true)}
        />

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto erp-scroll">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b text-[11.5px] font-semibold">
                <th className="py-2.5 pl-4 pr-2 w-10">
                  <BulkCheckbox
                    checked={supSelection.pageAllSelected(pageSupplierIds)}
                    indeterminate={supSelection.pageSomeSelected(pageSupplierIds)}
                    onChange={() => supSelection.togglePage(pageSupplierIds)}
                    ariaLabel="Select all suppliers on this page"
                  />
                </th>
                <th className="py-2.5 px-3">Code</th>
                <th className="py-2.5 px-3 erp-sticky-left">Supplier / Company</th>
                <th className="py-2.5 px-3">Category</th>
                <th className="py-2.5 px-3">Phone</th>
                <th className="py-2.5 px-3 text-center">Products</th>
                <th className="py-2.5 px-3 text-right">Purchased</th>
                <th className="py-2.5 px-3 text-right">Paid</th>
                <th className="py-2.5 px-3 text-right">Pending Payable</th>
                <th className="py-2.5 px-4 text-right erp-sticky-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-[13px]">
              {suppliers.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-10 px-5 text-center text-slate-500">
                    {EMPTY_FILTER_MESSAGE}
                  </td>
                </tr>
              ) : suppliersPager.pageItems.map((s) => (
                <tr
                  key={s.id}
                  className={`hover:bg-blue-50/40 dark:hover:bg-[#162440] ${supSelection.isSelected(s.id) ? 'bg-blue-50/70 dark:bg-blue-500/10' : ''}`}
                >
                  <td className="py-3 pl-4 pr-2 w-10">
                    <BulkCheckbox
                      checked={supSelection.isSelected(s.id)}
                      onChange={() => supSelection.toggleOne(s.id)}
                      ariaLabel={`Select supplier ${s.company_name || s.name}`}
                    />
                  </td>
                  <td className="py-3 px-3 font-semibold tabular-nums tracking-[-0.01em] text-[#1D4ED8] whitespace-nowrap">{s.supplier_code}</td>
                  <td className="py-3 px-3 min-w-[160px] erp-sticky-left">
                    <div className="font-semibold text-[#172554] dark:text-slate-100 flex items-center gap-2">
                      <span>{s.company_name || s.name}</span>
                      {s.is_active === 0 && (
                        <span className="text-[11px] font-medium text-slate-500">(Inactive)</span>
                      )}
                    </div>
                    <div className="text-[11.5px] text-slate-500 mt-0.5">{s.name}</div>
                  </td>
                  <td className="py-3 px-4 text-slate-600 dark:text-slate-300 whitespace-nowrap">{s.category}</td>
                  <td className="py-3 px-4 tabular-nums font-medium text-[12.5px] text-slate-700 dark:text-slate-200 whitespace-nowrap">{s.phone}</td>
                  <td className="py-3 px-4 text-center whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => void openSupplierProducts(s)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-semibold tabular-nums text-[#1D4ED8] bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-md cursor-pointer"
                      title="Manage products for this supplier"
                    >
                      <Package className="w-3.5 h-3.5" />
                      <span>{s.assigned_products_count ?? 0}</span>
                    </button>
                  </td>
                  <td className="py-3 px-4 text-right tabular-nums font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">{formatCurrency(s.total_purchased ?? 0, currency)}</td>
                  <td className="py-3 px-4 text-right tabular-nums font-semibold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">{formatCurrency(s.total_paid ?? 0, currency)}</td>
                  <td className="py-3 px-4 text-right tabular-nums font-bold text-amber-700 dark:text-amber-400 whitespace-nowrap">{formatCurrency(s.pending_payable ?? s.opening_balance, currency)}</td>
                  <td className="py-3 px-5 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void openSupplierProducts(s)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-medium border border-slate-200 hover:bg-slate-100 rounded-md cursor-pointer"
                        title="Manage supplier products"
                      >
                        <Package className="w-3.5 h-3.5" /> Products
                      </button>
                      <button
                        type="button"
                        onClick={() => void openSupplierLedger(s.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-medium border border-slate-200 hover:bg-slate-100 rounded-md cursor-pointer"
                      >
                        <BookOpen className="w-3.5 h-3.5" /> Ledger
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditSupplier(s)}
                        title="Edit supplier"
                        aria-label={`Edit supplier ${s.supplier_code}`}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteSupTarget(s)}
                        title="Delete supplier"
                        aria-label={`Delete supplier ${s.supplier_code}`}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-rose-700 hover:bg-rose-50 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          {suppliers.length > 0 && (
            <Pagination
              page={suppliersPager.page}
              pageSize={suppliersPager.pageSize}
              totalItems={suppliersPager.totalItems}
              totalPages={suppliersPager.totalPages}
              onPageChange={suppliersPager.setPage}
              onPageSizeChange={suppliersPager.setPageSize}
              itemLabel="suppliers"
            />
          )}
        </div>

        </div>

        <FullPageForm
          open={supModal}
          onClose={() => { setSupModal(false); setEditingSupplier(null); }}
          title={editingSupplier ? `Edit Supplier ${editingSupplier.supplier_code}` : 'Add Supplier'}
          description="Manage supplier contact details, category, and opening payable balance."
          backLabel="Back to Suppliers"
          submitLabel={editingSupplier ? 'Update Supplier' : 'Save Supplier'}
          saving={savingSup}
          onSubmit={handleSaveSupplier}
          maxWidthClass="max-w-3xl"
        >
          <div className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Contact Name *</label>
                <input required type="text" value={supForm.name} onChange={(e) => setSupForm({ ...supForm, name: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Company Name</label>
                <input type="text" value={supForm.company_name} onChange={(e) => setSupForm({ ...supForm, company_name: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Phone</label>
                <input type="text" value={supForm.phone} onChange={(e) => setSupForm({ ...supForm, phone: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-[12.5px] font-medium text-slate-700">Category</label>
                  <button
                    type="button"
                    onClick={() => openQuickAddSupplierCategory('supplier')}
                    className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[#1D4ED8] hover:text-[#1E40AF] cursor-pointer"
                  >
                    <Plus className="w-3 h-3" /> New Category
                  </button>
                </div>
                <SearchableSelect
                  value={supForm.category}
                  onChange={(val) => setSupForm({ ...supForm, category: val })}
                  ariaLabel="Supplier category"
                  placeholder="Search supplier category..."
                  searchPlaceholder="Search categories..."
                  emptyMessage="No categories — click New Category"
                  options={[
                    ...(supForm.category && !activeSupplierCategories.some((c) => c.name === supForm.category)
                      ? [{ value: supForm.category, label: `${supForm.category} (current)` }]
                      : []),
                    ...activeSupplierCategories.map((c) => ({ value: c.name, label: c.name })),
                  ]}
                />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Opening Balance ({currency})</label>
                <input type="number" step="0.01" value={supForm.opening_balance} onChange={(e) => setSupForm({ ...supForm, opening_balance: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Address</label>
                <input type="text" value={supForm.address} onChange={(e) => setSupForm({ ...supForm, address: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
              </div>
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Notes</label>
              <input type="text" value={supForm.notes} onChange={(e) => setSupForm({ ...supForm, notes: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            {editingSupplier && (
              <div className="space-y-3 pt-1">
                <div className="flex items-center justify-between">
                  <label className="inline-flex items-center gap-2 text-[13px] text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={supForm.is_active === 1}
                      onChange={(e) => setSupForm({ ...supForm, is_active: e.target.checked ? 1 : 0 })}
                      className="rounded border-slate-300"
                    />
                    <span>Active supplier</span>
                  </label>
                  <span className="text-[11.5px] text-slate-500">Existing purchases &amp; payments remain linked.</span>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[12.5px] text-slate-700">
                    <span className="font-semibold text-slate-900">Supplier Products</span> · {editingSupplier.assigned_products_count ?? 0} active product(s) assigned
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const target = editingSupplier;
                      setSupModal(false);
                      void openSupplierProducts(target);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-semibold text-[#1D4ED8] bg-white border border-blue-200 hover:bg-blue-50 rounded-lg cursor-pointer"
                  >
                    <Package className="w-3.5 h-3.5" /> Manage Products
                  </button>
                </div>
              </div>
            )}
          </div>
        </FullPageForm>

        <ConfirmDialog
          open={Boolean(deleteSupTarget)}
          onClose={() => setDeleteSupTarget(null)}
          onConfirm={() => {
            if (deleteSupHasLinks) {
              setDeleteSupTarget(null);
              return;
            }
            void handleDeleteSupplier();
          }}
          title={deleteSupHasLinks ? 'Cannot Delete Supplier' : 'Delete Supplier'}
          description={deleteSupTarget ? `${deleteSupTarget.supplier_code} · ${deleteSupTarget.company_name || deleteSupTarget.name}` : undefined}
          message={
            deleteSupTarget
              ? deleteSupHasLinks
                ? `This supplier has ${deleteSupTarget.purchases_count ?? 0} purchase order(s) and ${deleteSupTarget.payments_count ?? 0} supplier payment(s). To protect financial history and ledger integrity, suppliers with linked transactions cannot be deleted. Use Edit to mark this supplier Inactive instead.`
                : `Delete supplier "${deleteSupTarget.company_name || deleteSupTarget.name}"? This supplier has no linked purchases or payments. This action cannot be undone.`
              : ''
          }
          confirmLabel={deleteSupHasLinks ? 'Got It' : 'Delete Supplier'}
          tone={deleteSupHasLinks ? 'warning' : 'danger'}
          loading={deletingSup}
        />

        <FullPageForm
          open={ledgerOpen && Boolean(ledgerData)}
          onClose={() => setLedgerOpen(false)}
          title={ledgerData ? `${ledgerData.supplier.company_name || ledgerData.supplier.name} — Supplier Ledger` : 'Supplier Ledger'}
          description="View supplier purchase/payment history and record supplier payments."
          backLabel="Back to Suppliers"
          hideFooter
          maxWidthClass="max-w-[1360px]"
        >
          {ledgerData && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-end gap-2 p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="min-w-[200px] flex-1">
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">Supplier</label>
                  <SearchableSelect
                    compact
                    value={String(ledgerData.supplier.id)}
                    onChange={(val) => {
                      const nextId = Number(val);
                      if (nextId && nextId !== ledgerData.supplier.id) {
                        void openSupplierLedger(nextId);
                      }
                    }}
                    ariaLabel="Select supplier ledger"
                    placeholder="Select supplier"
                    searchPlaceholder="Search supplier..."
                    options={allSuppliers.map((sp) => ({
                      value: String(sp.id),
                      label: `${sp.supplier_code} — ${sp.company_name || sp.name}`,
                    }))}
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">Type</label>
                  <select
                    aria-label="Filter supplier ledger by transaction type"
                    value={ledgerTypeFilter}
                    onChange={(e) => setLedgerTypeFilter(e.target.value)}
                    className="px-2.5 py-1.5 text-[12.5px] bg-white border border-slate-300 rounded-lg"
                  >
                    <option value="all">All Types</option>
                    {SUPPLIER_LEDGER_TYPES.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">From Date</label>
                  <input type="date" aria-label="Ledger from date" value={ledgerFromDate} onChange={(e) => setLedgerFromDate(e.target.value)} className="px-2.5 py-1.5 text-[12.5px] bg-white border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">To Date</label>
                  <input type="date" aria-label="Ledger to date" value={ledgerToDate} onChange={(e) => setLedgerToDate(e.target.value)} className="px-2.5 py-1.5 text-[12.5px] bg-white border border-slate-300 rounded-lg" />
                </div>
                {(ledgerTypeFilter !== 'all' || ledgerFromDate || ledgerToDate) && (
                  <button
                    type="button"
                    onClick={() => {
                      setLedgerTypeFilter('all');
                      setLedgerFromDate('');
                      setLedgerToDate('');
                    }}
                    className="px-2.5 py-1.5 text-[12px] font-medium text-slate-600 hover:bg-slate-200 rounded-lg cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap gap-4 text-[12.5px]">
                  <div>Opening: <span className="font-mono font-semibold">{formatCurrency(filteredSupplierLedger.openingBalance, currency)}</span></div>
                  <div>Purchases: <span className="font-mono font-semibold">{formatCurrency(filteredSupplierLedger.totalDebit, currency)}</span></div>
                  <div>Paid: <span className="font-mono font-semibold text-emerald-700">{formatCurrency(filteredSupplierLedger.totalCredit, currency)}</span></div>
                  <div>Closing: <span className="font-mono font-bold text-amber-700">{formatCurrency(filteredSupplierLedger.closingBalance, currency)}</span></div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (filteredSupplierLedger.entries.length === 0) {
                        onToast(EMPTY_FILTER_MESSAGE, 'error');
                        return;
                      }
                      printDocument({
                        kind: 'supplier-ledger',
                        supplier: ledgerData.supplier,
                        ledger: filteredSupplierLedger.entries,
                        pendingPayable: filteredSupplierLedger.closingBalance,
                        settings,
                        entryTypeFilter: ledgerTypeFilter,
                        fromDate: ledgerFromDate,
                        toDate: ledgerToDate,
                        openingBalance: filteredSupplierLedger.openingBalance,
                        totalDebit: filteredSupplierLedger.totalDebit,
                        totalCredit: filteredSupplierLedger.totalCredit,
                        closingBalance: filteredSupplierLedger.closingBalance,
                      });
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[12.5px] font-medium rounded-lg cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" /> Print
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (filteredSupplierLedger.entries.length === 0) {
                        onToast(EMPTY_FILTER_MESSAGE, 'error');
                        return;
                      }
                      exportSupplierLedgerPDF(
                        ledgerData.supplier,
                        filteredSupplierLedger.entries,
                        filteredSupplierLedger.closingBalance,
                        settings,
                        'download',
                        {
                          entryTypeFilter: ledgerTypeFilter,
                          fromDate: ledgerFromDate,
                          toDate: ledgerToDate,
                          openingBalance: filteredSupplierLedger.openingBalance,
                          totalDebit: filteredSupplierLedger.totalDebit,
                          totalCredit: filteredSupplierLedger.totalCredit,
                          closingBalance: filteredSupplierLedger.closingBalance,
                        }
                      );
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#172554] text-white text-[12.5px] font-semibold rounded-lg cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" /> Export PDF
                  </button>
                </div>
              </div>

              <form onSubmit={handleSupplierPayment} className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 grid grid-cols-1 sm:grid-cols-5 gap-2 items-end">
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">Pay Amount *</label>
                  <input required type="number" min={1} step="0.01" value={payForm.amount} onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })} className="w-full px-2.5 py-1.5 text-[12.5px] font-mono bg-white border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">Method</label>
                  <SearchableSelect
                    compact
                    value={payForm.method}
                    onChange={(val) => setPayForm({ ...payForm, method: val })}
                    ariaLabel="Supplier payment method"
                    placeholder="Select method"
                    searchPlaceholder="Search methods..."
                    options={methodNames.map((m) => ({ value: m, label: m }))}
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">Date</label>
                  <input type="date" value={payForm.payment_date} onChange={(e) => setPayForm({ ...payForm, payment_date: e.target.value })} className="w-full px-2.5 py-1.5 text-[12.5px] bg-white border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">Ref #</label>
                  <input type="text" value={payForm.reference_no} onChange={(e) => setPayForm({ ...payForm, reference_no: e.target.value })} className="w-full px-2.5 py-1.5 text-[12.5px] font-mono bg-white border border-slate-300 rounded-lg" />
                </div>
                <button type="submit" className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white text-[12.5px] font-semibold rounded-lg cursor-pointer">
                  Record Payment
                </button>
              </form>

              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <table className="w-full text-left border-collapse text-[12.5px]">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
                      <th className="py-2 px-3">Date</th>
                      <th className="py-2 px-3">Ref #</th>
                      <th className="py-2 px-3">Type</th>
                      <th className="py-2 px-3">Description</th>
                      <th className="py-2 px-3 text-right">Purchase (Dr)</th>
                      <th className="py-2 px-3 text-right">Paid (Cr)</th>
                      <th className="py-2 px-3 text-right">Balance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredSupplierLedger.entries.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-8 px-4 text-center text-slate-500">
                          {EMPTY_FILTER_MESSAGE}
                        </td>
                      </tr>
                    ) : filteredSupplierLedger.entries.map((row, idx) => (
                      <tr key={row.id || `${row.date}-${row.entry_type}-${row.ref_number}-${idx}`}>
                        <td className="py-2 px-3 font-mono whitespace-nowrap">{formatDisplayDate(row.date, dateFormat)}</td>
                        <td className="py-2 px-3 font-mono text-[#1D4ED8]">{row.ref_number}</td>
                        <td className="py-2 px-3">{row.entry_type}</td>
                        <td className="py-2 px-3">{row.description}</td>
                        <td className="py-2 px-3 text-right font-mono whitespace-nowrap">{row.debit > 0 ? formatCurrency(row.debit, currency) : '—'}</td>
                        <td className="py-2 px-3 text-right font-mono text-emerald-700 whitespace-nowrap">{row.credit > 0 ? formatCurrency(row.credit, currency) : '—'}</td>
                        <td className="py-2 px-3 text-right font-mono font-semibold whitespace-nowrap">{formatCurrency(row.balance, currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </FullPageForm>

        {/* Supplier-wise Products Full-Page View */}
        <FullPageForm
          open={supProductsOpen && Boolean(supProductsTarget)}
          onClose={() => {
            setSupProductsOpen(false);
            setSupProductsTarget(null);
            resetSupplierProductForm();
          }}
          title={supProductsTarget ? `${supProductsTarget.company_name || supProductsTarget.name} — Supplier Products` : 'Supplier Products'}
          description="Assign products from Settings → Supplier Products for this supplier. Any new or edited product saves directly into Settings Master Data."
          backLabel="Back to Suppliers"
          hideFooter
          maxWidthClass="max-w-[1280px]"
        >
          {supProductsTarget && (() => {
            const assignedProductIds = new Set(supAssignedProducts.map((sp) => Number(sp.catalog_product_id || sp.product_id)));
            const availableProducts = activeMasterProducts.filter((p) => !assignedProductIds.has(Number(p.id)));
            const unitOptions = activeUnitNames.map((u) => ({ value: u, label: u }));
            const editUnitValue = spForm.default_unit;
            const resolvedUnitOptions =
              editUnitValue && !activeUnitNames.includes(editUnitValue)
                ? [{ value: editUnitValue, label: `${editUnitValue} (current)` }, ...unitOptions]
                : unitOptions;

            return (
              <div className="space-y-4">
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[13px]">
                  <div>
                    <span className="font-mono font-semibold text-[#1D4ED8]">{supProductsTarget.supplier_code}</span>
                    <span className="mx-2 text-slate-300">|</span>
                    <span className="font-semibold text-slate-900">{supProductsTarget.company_name || supProductsTarget.name}</span>
                    <span className="mx-2 text-slate-300">|</span>
                    <span className="text-slate-600">{supAssignedProducts.filter((p) => p.is_active === 1).length} active product(s) assigned</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => openCreateSupplierMasterProduct('supplier', supProductsTarget.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> New Supplier Product
                  </button>
                </div>

                {/* Add / Edit Supplier Product Card */}
                <div className="p-4 rounded-xl bg-white border border-slate-200 space-y-3">
                  <div className="text-[13px] font-semibold text-slate-800">
                    {editingSp ? `Edit Assignment — ${editingSp.product_name}` : 'Assign Product from Settings → Supplier Products'}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
                    <div className="lg:col-span-4">
                      <label className="block text-[12px] font-medium text-slate-700 mb-1">Product *</label>
                      {editingSp ? (
                        <div className="w-full px-3 py-2 text-[13px] bg-slate-100 border border-slate-200 rounded-lg text-slate-800 font-medium">
                          {editingSp.product_name}
                        </div>
                      ) : (
                        <SearchableSelect
                          value={spForm.product_id}
                          onChange={(val) => {
                            const prod = activeMasterProducts.find((p) => String(p.id) === val);
                            setSpForm((prev) => ({
                              ...prev,
                              product_id: val,
                              default_unit: prod?.unit ? String(prod.unit) : prev.default_unit || defaultUnitName,
                              default_unit_cost:
                                prod && prod.base_rate !== undefined && prod.base_rate !== null
                                  ? String(prod.base_rate)
                                  : prev.default_unit_cost,
                            }));
                          }}
                          ariaLabel="Select supplier product to assign"
                          placeholder={availableProducts.length === 0 ? 'Click "+ New Supplier Product" above' : 'Search Supplier Products...'}
                          searchPlaceholder="Search product name..."
                          emptyMessage="No unassigned products — click New Supplier Product"
                          options={availableProducts.map((p) => ({
                            value: String(p.id),
                            label: p.name,
                            sublabel: [p.category_name, p.unit ? `Unit: ${p.unit}` : '', p.base_rate !== undefined ? formatCurrency(Number(p.base_rate), currency) : ''].filter(Boolean).join(' · ') || undefined,
                          }))}
                        />
                      )}
                    </div>
                    <div className="lg:col-span-2">
                      <label className="block text-[12px] font-medium text-slate-700 mb-1">Supplier SKU</label>
                      <input
                        type="text"
                        value={spForm.supplier_sku}
                        onChange={(e) => setSpForm({ ...spForm, supplier_sku: e.target.value })}
                        placeholder="Optional code"
                        className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div className="lg:col-span-2">
                      <label className="block text-[12px] font-medium text-slate-700 mb-1">Default Unit</label>
                      <SearchableSelect
                        value={spForm.default_unit}
                        onChange={(val) => setSpForm({ ...spForm, default_unit: val })}
                        ariaLabel="Default unit for supplier product"
                        placeholder={resolvedUnitOptions.length === 0 ? 'Add units in Settings' : 'Select unit'}
                        searchPlaceholder="Search units..."
                        emptyMessage="No units found — add units in Settings"
                        options={resolvedUnitOptions}
                      />
                    </div>
                    <div className="lg:col-span-2">
                      <label className="block text-[12px] font-medium text-slate-700 mb-1">Purchase Price ({currency})</label>
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={spForm.default_unit_cost}
                        onChange={(e) => setSpForm({ ...spForm, default_unit_cost: e.target.value })}
                        placeholder="0.00"
                        className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div className="lg:col-span-2 flex items-center gap-2">
                      <button
                        type="button"
                        disabled={savingSp || (!editingSp && !spForm.product_id)}
                        onClick={() => void handleSaveSupplierProduct()}
                        className="flex-1 px-3 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 text-white text-[13px] font-semibold rounded-lg cursor-pointer"
                      >
                        {savingSp ? 'Saving...' : editingSp ? 'Update' : 'Assign'}
                      </button>
                      {editingSp && (
                        <button
                          type="button"
                          onClick={resetSupplierProductForm}
                          className="px-2.5 py-2 border border-slate-300 hover:bg-slate-50 text-slate-700 text-[12.5px] font-medium rounded-lg cursor-pointer"
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-center">
                    <div className="sm:col-span-9">
                      <input
                        type="text"
                        value={spForm.notes}
                        onChange={(e) => setSpForm({ ...spForm, notes: e.target.value })}
                        placeholder="Optional notes (e.g. packaging specs, lead time, minimum order)..."
                        className="w-full px-3 py-1.5 text-[12.5px] border border-slate-200 rounded-lg"
                      />
                    </div>
                    {editingSp && (
                      <div className="sm:col-span-3 flex sm:justify-end">
                        <label className="inline-flex items-center gap-2 text-[12.5px] text-slate-700 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={spForm.is_active === 1}
                            onChange={(e) => setSpForm({ ...spForm, is_active: e.target.checked ? 1 : 0 })}
                            className="rounded border-slate-300"
                          />
                          <span>Active for purchases</span>
                        </label>
                      </div>
                    )}
                  </div>
                </div>

                {/* Assigned Products Table */}
                <div className="border border-slate-200 rounded-xl overflow-hidden overflow-x-auto bg-white">
                  <table className="w-full text-left border-collapse text-[13px]">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                        <th className="py-2.5 px-4">Product Name</th>
                        <th className="py-2.5 px-4">Category</th>
                        <th className="py-2.5 px-4">Supplier SKU</th>
                        <th className="py-2.5 px-4">Unit</th>
                        <th className="py-2.5 px-4 text-right">Purchase Price</th>
                        <th className="py-2.5 px-4">Status</th>
                        <th className="py-2.5 px-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {supProductsLoading ? (
                        <tr>
                          <td colSpan={7} className="py-8 px-4 text-center text-slate-500">Loading assigned products...</td>
                        </tr>
                      ) : supAssignedProducts.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-10 px-4 text-center text-slate-500">
                            No products assigned to this supplier yet. Use the form above to assign products from Product Master.
                          </td>
                        </tr>
                      ) : (
                        supAssignedProducts.map((sp) => (
                          <tr key={sp.id} className="hover:bg-slate-50">
                            <td className="py-2.5 px-4">
                              <div className="font-medium text-slate-900">{sp.product_name}</div>
                              {sp.notes && <div className="text-[11.5px] text-slate-500 truncate max-w-[260px]">{sp.notes}</div>}
                            </td>
                            <td className="py-2.5 px-4 text-slate-600">{sp.category_name || '—'}</td>
                            <td className="py-2.5 px-4 font-mono text-[12px] text-slate-700">{sp.supplier_sku || '—'}</td>
                            <td className="py-2.5 px-4 text-slate-700">{sp.effective_unit || sp.default_unit || sp.product_unit || '—'}</td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums font-medium">
                              {formatCurrency(Number(sp.effective_unit_cost ?? sp.product_base_rate ?? 0), currency)}
                            </td>
                            <td className="py-2.5 px-4">
                              <StatusText status={sp.is_active === 1 ? 'Active' : 'Inactive'} />
                            </td>
                            <td className="py-2.5 px-4 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => openEditSupplierMasterProduct(sp, 'supplier', supProductsTarget.id)}
                                  title="Edit product in Settings Master Data"
                                  aria-label={`Edit master product ${sp.product_name}`}
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-amber-700 hover:bg-amber-50 cursor-pointer"
                                >
                                  <Package className="w-4 h-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => startEditSupplierProduct(sp)}
                                  title="Edit supplier SKU & price"
                                  aria-label={`Edit ${sp.product_name}`}
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                                >
                                  <Edit3 className="w-4 h-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setDeleteSpTarget(sp)}
                                  title="Remove from supplier"
                                  aria-label={`Remove ${sp.product_name}`}
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-rose-700 hover:bg-rose-50 cursor-pointer"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}
        </FullPageForm>

        <ConfirmDialog
          open={Boolean(deleteSpTarget)}
          onClose={() => setDeleteSpTarget(null)}
          onConfirm={() => void handleDeleteSupplierProduct()}
          title="Remove Product from Supplier"
          description={deleteSpTarget ? deleteSpTarget.product_name : undefined}
          message={
            deleteSpTarget
              ? `Remove "${deleteSpTarget.product_name}" from ${supProductsTarget?.company_name || supProductsTarget?.name}? The product remains in Settings → Supplier Products and existing purchase history is preserved.`
              : ''
          }
          confirmLabel="Remove"
          tone="danger"
          loading={deletingSp}
        />

        <Dialog
          open={smpOpen}
          onClose={() => !smpSaving && setSmpOpen(false)}
          title={smpEditingId ? 'Edit Supplier Product' : 'New Supplier Product'}
          description="Saves directly into Settings → Master Data Tables → Supplier Products."
        >
          <form onSubmit={handleSaveSupplierMasterProduct} className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Product Name *</label>
                <input
                  required
                  type="text"
                  value={smpForm.name}
                  onChange={(e) => setSmpForm({ ...smpForm, name: e.target.value })}
                  placeholder="e.g. Art Card 300 GSM"
                  className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Code</label>
                <input
                  type="text"
                  value={smpForm.code}
                  onChange={(e) => setSmpForm({ ...smpForm, code: e.target.value })}
                  placeholder="Auto (e.g. SPR-001)"
                  className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-[12.5px] font-medium text-slate-700">Supplier Category</label>
                  <button
                    type="button"
                    onClick={() => openQuickAddSupplierCategory('product')}
                    className="inline-flex items-center gap-0.5 text-[11.5px] font-semibold text-[#1D4ED8] cursor-pointer"
                  >
                    <Plus className="w-3 h-3" /> New
                  </button>
                </div>
                <SearchableSelect
                  value={smpForm.category_id}
                  onChange={(val) => setSmpForm({ ...smpForm, category_id: val })}
                  ariaLabel="Supplier product category"
                  placeholder="Select category"
                  searchPlaceholder="Search categories..."
                  clearable
                  options={activeSupplierCategories.map((c) => ({ value: String(c.id), label: c.name }))}
                />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Default Unit *</label>
                <SearchableSelect
                  value={smpForm.unit}
                  onChange={(val) => setSmpForm({ ...smpForm, unit: val })}
                  ariaLabel="Supplier product default unit"
                  placeholder="Select unit"
                  searchPlaceholder="Search units..."
                  options={[
                    ...(smpForm.unit && !activeUnitNames.includes(smpForm.unit)
                      ? [{ value: smpForm.unit, label: `${smpForm.unit} (current)` }]
                      : []),
                    ...activeUnitNames.map((u) => ({ value: u, label: u })),
                  ]}
                />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Default Purchase Price ({currency})</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={smpForm.base_rate}
                  onChange={(e) => setSmpForm({ ...smpForm, base_rate: e.target.value })}
                  placeholder="0.00"
                  className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Supplier SKU</label>
                <input
                  type="text"
                  value={smpForm.supplier_sku}
                  onChange={(e) => setSmpForm({ ...smpForm, supplier_sku: e.target.value })}
                  placeholder="Optional code"
                  className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg"
                />
              </div>
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Description / Notes</label>
              <input
                type="text"
                value={smpForm.description}
                onChange={(e) => setSmpForm({ ...smpForm, description: e.target.value })}
                placeholder="Optional specs or packing details"
                className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setSmpOpen(false)}
                className="px-3.5 py-2 text-[13px] font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={smpSaving}
                className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg disabled:opacity-50 cursor-pointer"
              >
                {smpSaving ? 'Saving...' : smpEditingId ? 'Update Product' : 'Save & Assign'}
              </button>
            </div>
          </form>
        </Dialog>

        <Dialog
          open={supCatOpen}
          onClose={() => !supCatSaving && setSupCatOpen(false)}
          title="New Supplier Category"
          description="Saves directly into Settings → Master Data Tables → Supplier Categories."
        >
          <form onSubmit={handleSaveQuickSupplierCategory} className="space-y-3.5">
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Category Name *</label>
              <input
                required
                type="text"
                value={supCatForm.name}
                onChange={(e) => setSupCatForm({ ...supCatForm, name: e.target.value })}
                placeholder="e.g. Paper & Board"
                className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Description</label>
              <input
                type="text"
                value={supCatForm.description}
                onChange={(e) => setSupCatForm({ ...supCatForm, description: e.target.value })}
                placeholder="Optional note"
                className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setSupCatOpen(false)}
                className="px-3.5 py-2 text-[13px] font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={supCatSaving}
                className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg disabled:opacity-50 cursor-pointer"
              >
                {supCatSaving ? 'Saving...' : 'Save Category'}
              </button>
            </div>
          </form>
        </Dialog>
      </div>
    );
  }

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      <div className={poModal ? 'hidden' : 'space-y-5'}>
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-[22px] font-bold text-[#1E293B] tracking-tight">Purchases</h2>
          <p className="text-[13.5px] text-slate-500 mt-0.5">
            {purchases.length} orders · Total: <span className="font-mono font-semibold text-slate-800">{formatCurrency(poTotals.total, currency)}</span> · Paid: <span className="font-mono font-semibold text-emerald-700">{formatCurrency(poTotals.paid, currency)}</span> · Remaining: <span className="font-mono font-semibold text-amber-700">{formatCurrency(poTotals.remaining, currency)}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              if (purchases.length === 0) {
                onToast(EMPTY_FILTER_MESSAGE, 'error');
                return;
              }
              printDocument({
                kind: 'purchases',
                purchases,
                settings,
                statusFilter: poPayStatus,
                fromDate: poFromDate,
                toDate: poToDate,
              });
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer"
          >
            <Printer className="w-4 h-4" /> Print
          </button>
          <button
            type="button"
            onClick={() => {
              if (purchases.length === 0) {
                onToast(EMPTY_FILTER_MESSAGE, 'error');
                return;
              }
              exportPurchasesReportPDF(purchases, settings, 'download', {
                statusFilter: poPayStatus,
                fromDate: poFromDate,
                toDate: poToDate,
              });
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer"
          >
            <Download className="w-4 h-4" /> PDF Report
          </button>
          <button type="button" onClick={openAddPurchase} className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1D4ED8] text-white text-[13px] font-semibold rounded-lg cursor-pointer w-fit">
            <Plus className="w-4 h-4" /> Record Purchase
          </button>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-3.5 flex flex-col xl:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={poSearch}
            onChange={(e) => setPoSearch(e.target.value)}
            placeholder="Search PO #, supplier, or item name..."
            className="w-full pl-9 pr-3 py-2 text-[13.5px] bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter purchases by payment status"
            value={poPayStatus}
            onChange={(e) => setPoPayStatus(e.target.value)}
            className="px-3 py-2 text-[13px] bg-white border border-slate-200 rounded-lg"
          >
            {PAYMENT_STATUS_FILTER_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
          <input type="date" aria-label="From date" value={poFromDate} onChange={(e) => setPoFromDate(e.target.value)} className="px-2.5 py-2 text-[13px] border border-slate-200 rounded-lg" />
          <input type="date" aria-label="To date" value={poToDate} onChange={(e) => setPoToDate(e.target.value)} className="px-2.5 py-2 text-[13px] border border-slate-200 rounded-lg" />
          {(poSearch || poPayStatus !== 'all' || poFromDate || poToDate) && (
            <button
              type="button"
              onClick={() => {
                setPoSearch('');
                setPoPayStatus('all');
                setPoFromDate('');
                setPoToDate('');
              }}
              className="px-2.5 py-2 text-[12.5px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg cursor-pointer"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto erp-scroll">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
              <th className="py-2.5 px-3 erp-sticky-left">PO #</th>
              <th className="py-2.5 px-3">Supplier</th>
              <th className="py-2.5 px-3">Material</th>
              <th className="py-2.5 px-3 text-right">Qty × Rate</th>
              <th className="py-2.5 px-3 text-right">Total</th>
              <th className="py-2.5 px-3 text-right">Paid / Bal.</th>
              <th className="py-2.5 px-3">Date</th>
              <th className="py-2.5 px-3">Status</th>
              <th className="py-2.5 px-4 text-right erp-sticky-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-[13px]">
            {purchases.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-10 px-5 text-center text-slate-500">
                  {EMPTY_FILTER_MESSAGE}
                </td>
              </tr>
            ) : purchasesPager.pageItems.map((pu) => {
              const puItems = normalizePurchaseItems(pu);
              const isMulti = puItems.length > 1;
              return (
                <tr key={pu.id} className="hover:bg-slate-50">
                  <td className="py-3 px-3 font-mono text-[#1D4ED8] whitespace-nowrap erp-sticky-left">{pu.purchase_number}</td>
                  <td className="py-3 px-4 font-medium text-slate-900">{pu.supplier_name}</td>
                  <td className="py-3 px-4 text-slate-700">
                    <div className="font-medium text-slate-800">{pu.item_description}</div>
                    {isMulti && (
                      <div className="text-[11.5px] text-slate-500 mt-0.5">{puItems.length} items in this purchase</div>
                    )}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap text-[12.5px]">
                    {isMulti
                      ? `${puItems.length} items`
                      : `${puItems[0].quantity} ${puItems[0].unit} × ${formatCurrency(puItems[0].unit_cost, currency)}`}
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap font-medium">{formatCurrency(pu.total_amount, currency)}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap text-[12px]">
                    <div className="text-emerald-700">{formatCurrency(pu.paid_amount ?? 0, currency)}</div>
                    <div className="text-amber-700">Bal: {formatCurrency(pu.remaining_amount ?? Math.max(0, pu.total_amount - (pu.paid_amount ?? 0)), currency)}</div>
                  </td>
                  <td className="py-3 px-4 font-mono text-[12px] whitespace-nowrap">{formatDisplayDate(pu.purchase_date, dateFormat)}</td>
                  <td className="py-3 px-4"><StatusText status={pu.status} /></td>
                  <td className="py-3 px-5 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openViewPurchase(pu)}
                        title="View purchase details"
                        aria-label={`View purchase ${pu.purchase_number}`}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditPurchase(pu)}
                        title="Edit purchase order"
                        aria-label={`Edit purchase ${pu.purchase_number}`}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeletePoTarget(pu)}
                        title="Delete purchase order"
                        aria-label={`Delete purchase ${pu.purchase_number}`}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-rose-700 hover:bg-rose-50 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
        {purchases.length > 0 && (
          <Pagination
            page={purchasesPager.page}
            pageSize={purchasesPager.pageSize}
            totalItems={purchasesPager.totalItems}
            totalPages={purchasesPager.totalPages}
            onPageChange={purchasesPager.setPage}
            onPageSizeChange={purchasesPager.setPageSize}
            itemLabel="purchases"
          />
        )}
      </div>

      <Dialog
        open={Boolean(viewingPurchase)}
        onClose={() => setViewingPurchase(null)}
        title={viewingPurchase ? `Purchase Details — ${viewingPurchase.purchase_number}` : 'Purchase Details'}
        maxWidthClass="max-w-3xl"
      >
        {viewingPurchase && (() => {
          const items = normalizePurchaseItems(viewingPurchase);
          const subtotal = Number(
            viewingPurchase.subtotal && viewingPurchase.subtotal > 0
              ? viewingPurchase.subtotal
              : items.reduce((s, it) => s + it.line_total, 0)
          );
          const charges = Number(viewingPurchase.additional_charges ?? 0);
          const discount = Number(viewingPurchase.discount_amount ?? 0);
          const paid = Number(viewingPurchase.paid_amount ?? 0);
          const remaining = Number(
            viewingPurchase.remaining_amount ?? Math.max(0, viewingPurchase.total_amount - paid)
          );
          return (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-[12.5px]">
                <div>
                  <div className="text-slate-500">Supplier</div>
                  <div className="font-semibold text-slate-900 mt-0.5">{viewingPurchase.supplier_name || '—'}</div>
                </div>
                <div>
                  <div className="text-slate-500">Purchase Date</div>
                  <div className="font-mono font-medium text-slate-900 mt-0.5">{formatDisplayDate(viewingPurchase.purchase_date, dateFormat)}</div>
                </div>
                <div>
                  <div className="text-slate-500">Status</div>
                  <div className="mt-0.5"><StatusText status={viewingPurchase.status} /></div>
                </div>
                <div>
                  <div className="text-slate-500">Items</div>
                  <div className="font-mono font-medium text-slate-900 mt-0.5">{items.length} item(s)</div>
                </div>
              </div>

              <div className="border border-slate-200 rounded-xl overflow-hidden overflow-x-auto">
                <table className="w-full text-left border-collapse text-[13px]">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                      <th className="py-2 px-3 w-10">#</th>
                      <th className="py-2 px-3">Item / Product</th>
                      <th className="py-2 px-3 text-right">Qty</th>
                      <th className="py-2 px-3">Unit</th>
                      <th className="py-2 px-3 text-right">Unit Price</th>
                      <th className="py-2 px-3 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {items.map((it, idx) => (
                      <tr key={it.id ?? idx}>
                        <td className="py-2.5 px-3 text-slate-400 font-mono text-[12px]">{idx + 1}</td>
                        <td className="py-2.5 px-3 font-medium text-slate-900">{it.item_name}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">{it.quantity}</td>
                        <td className="py-2.5 px-3 text-slate-600">{it.unit}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">{formatCurrency(it.unit_cost, currency)}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium text-slate-900 whitespace-nowrap">{formatCurrency(it.line_total, currency)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                <div className="text-[12.5px] text-slate-600 max-w-sm">
                  {viewingPurchase.notes ? (
                    <>
                      <div className="font-semibold text-slate-700 mb-0.5">Notes</div>
                      <p>{viewingPurchase.notes}</p>
                    </>
                  ) : null}
                </div>
                <div className="w-full sm:w-72 bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-1.5 text-[13px]">
                  <div className="flex justify-between">
                    <span className="text-slate-600">Subtotal</span>
                    <span className="font-mono tabular-nums">{formatCurrency(subtotal, currency)}</span>
                  </div>
                  {charges > 0 && (
                    <div className="flex justify-between">
                      <span className="text-slate-600">Additional Charges</span>
                      <span className="font-mono tabular-nums">+{formatCurrency(charges, currency)}</span>
                    </div>
                  )}
                  {discount > 0 && (
                    <div className="flex justify-between">
                      <span className="text-slate-600">Discount</span>
                      <span className="font-mono tabular-nums text-emerald-700">−{formatCurrency(discount, currency)}</span>
                    </div>
                  )}
                  <div className="flex justify-between pt-1.5 border-t border-slate-200 font-bold text-[#1E293B]">
                    <span>Grand Total</span>
                    <span className="font-mono tabular-nums text-[#1D4ED8]">{formatCurrency(viewingPurchase.total_amount, currency)}</span>
                  </div>
                  <div className="flex justify-between text-[12px] pt-1">
                    <span className="text-emerald-700">Paid</span>
                    <span className="font-mono tabular-nums text-emerald-700">{formatCurrency(paid, currency)}</span>
                  </div>
                  <div className="flex justify-between text-[12px]">
                    <span className="text-amber-700">Remaining</span>
                    <span className="font-mono tabular-nums text-amber-700 font-semibold">{formatCurrency(remaining, currency)}</span>
                  </div>
                </div>
              </div>

              {/* Payment History in View Details */}
              <div className="space-y-2">
                <div className="text-[12.5px] font-semibold text-slate-800 flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5 text-slate-500" />
                  Payment History ({viewingPurchasePayments.length})
                </div>
                <div className="border border-slate-200 rounded-xl overflow-hidden overflow-x-auto">
                  <table className="w-full text-left border-collapse text-[12.5px]">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
                        <th className="py-2 px-3">Date</th>
                        <th className="py-2 px-3">Payment #</th>
                        <th className="py-2 px-3">Method</th>
                        <th className="py-2 px-3">Reference</th>
                        <th className="py-2 px-3">Notes</th>
                        <th className="py-2 px-3 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {viewingPaymentsLoading ? (
                        <tr>
                          <td colSpan={6} className="py-4 px-3 text-center text-slate-500">Loading payment history...</td>
                        </tr>
                      ) : viewingPurchasePayments.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-4 px-3 text-center text-slate-500">
                            {paid > 0 ? 'Initial paid amount recorded before payment history tracking.' : 'No payments recorded for this purchase yet.'}
                          </td>
                        </tr>
                      ) : (
                        viewingPurchasePayments.map((pay) => (
                          <tr key={pay.id}>
                            <td className="py-2 px-3 font-mono whitespace-nowrap">{formatDisplayDate(pay.payment_date, dateFormat)}</td>
                            <td className="py-2 px-3 font-mono text-[#1D4ED8] whitespace-nowrap">{pay.payment_number}</td>
                            <td className="py-2 px-3">{pay.method}</td>
                            <td className="py-2 px-3 font-mono text-slate-600">{pay.reference_no || '—'}</td>
                            <td className="py-2 px-3 text-slate-600">{pay.notes || '—'}</td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-emerald-700 whitespace-nowrap">
                              {formatCurrency(pay.amount, currency)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => {
                    const target = viewingPurchase;
                    setViewingPurchase(null);
                    openEditPurchase(target);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 rounded-lg cursor-pointer"
                >
                  <Edit3 className="w-3.5 h-3.5" /> Edit Purchase
                </button>
                <button
                  type="button"
                  onClick={() => setViewingPurchase(null)}
                  className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          );
        })()}
      </Dialog>

      </div>

      <FullPageForm
        open={poModal}
        onClose={() => { setPoModal(false); setEditingPurchase(null); }}
        title={editingPurchase ? `Edit Purchase ${editingPurchase.purchase_number}` : 'Record Material Purchase'}
        description="Record multi-item supplier purchases, charges, discounts, and payments."
        backLabel="Back to Purchases"
        submitLabel={editingPurchase ? 'Update Purchase' : 'Save Purchase'}
        saving={savingPo}
        onSubmit={handleSavePurchase}
        maxWidthClass="max-w-[1280px]"
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-1">
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Supplier *</label>
              <SearchableSelect
                required
                disabled={editPoHasLinkedPayments}
                value={poForm.supplier_id}
                onChange={(val) => void handlePurchaseSupplierChange(val)}
                ariaLabel="Supplier"
                placeholder={suppliers.length === 0 ? 'No suppliers yet' : 'Select supplier'}
                searchPlaceholder="Search supplier name, code, phone..."
                emptyMessage="No suppliers found"
                options={suppliers.map((s) => ({
                  value: String(s.id),
                  label: `${s.supplier_code} — ${s.company_name || s.name}`,
                  sublabel: [s.name && s.company_name ? s.name : '', s.phone].filter(Boolean).join(' · ') || undefined,
                  keywords: `${s.supplier_code} ${s.company_name || ''} ${s.name || ''} ${s.phone || ''}`,
                }))}
              />
              {suppliers.length === 0 && (
                <p className="text-[11.5px] text-amber-700 mt-1">Add a supplier first in the <strong>Suppliers</strong> tab.</p>
              )}
              {editPoHasLinkedPayments && (
                <p className="text-[11.5px] text-slate-500 mt-1">Supplier is locked because payment record(s) are linked to this purchase order.</p>
              )}
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Date *</label>
              <input required type="date" value={poForm.purchase_date} onChange={(e) => setPoForm({ ...poForm, purchase_date: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Status</label>
              <SearchableSelect
                value={poForm.status}
                onChange={(val) => setPoForm({ ...poForm, status: val as Purchase['status'] })}
                ariaLabel="Purchase status"
                placeholder="Select status"
                searchPlaceholder="Search status..."
                options={[
                  { value: 'Received', label: 'Received' },
                  { value: 'Ordered', label: 'Ordered' },
                  { value: 'Pending', label: 'Pending' },
                  ...(editingPurchase && !editPoHasLinkedPayments
                    ? [{ value: 'Cancelled', label: 'Cancelled' }]
                    : []),
                ]}
              />
            </div>
          </div>

          {poForm.supplier_id &&
            !poSupplierProductsLoading &&
            poSupplierProductsSupplierId === poForm.supplier_id &&
            poSupplierProducts.length === 0 && (
              <div className="px-3.5 py-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-[12.5px] flex flex-wrap items-center justify-between gap-2">
                <span>
                  No supplier products assigned yet. Click <strong>+ New Product</strong> to add one directly into Settings → Supplier Products.
                </span>
                <button
                  type="button"
                  onClick={() => openCreateSupplierMasterProduct('purchase', Number(poForm.supplier_id))}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> New Product
                </button>
              </div>
            )}

          <div className="border border-slate-200 rounded-xl overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 bg-slate-50 border-b border-slate-200">
              <div className="text-[12.5px] font-semibold text-slate-800">
                Purchase Items <span className="text-slate-500 font-normal">({poForm.items.length})</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!poForm.supplier_id}
                  onClick={() => openCreateSupplierMasterProduct('purchase', Number(poForm.supplier_id))}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-lg cursor-pointer"
                >
                  <Package className="w-3.5 h-3.5" /> New Product
                </button>
                <button
                  type="button"
                  onClick={addPurchaseItemRow}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-semibold text-[#1D4ED8] bg-white border border-blue-200 hover:bg-blue-50 rounded-lg cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Item
                </button>
              </div>
            </div>
            <div className="hidden md:grid md:grid-cols-[minmax(0,1fr)_96px_132px_124px_120px_40px] gap-2 items-center px-3 py-2 border-b border-slate-200 bg-white text-[11.5px] font-semibold text-slate-600">
              <div>Product / Item *</div>
              <div>Quantity *</div>
              <div>Unit *</div>
              <div>Purchase Price *</div>
              <div className="text-right">Total Price</div>
              <div />
            </div>
            <div className="divide-y divide-slate-100 bg-white">
              {poForm.items.map((row, idx) => {
                const lineTotal = calculatePurchaseItemTotal(
                  Number(row.quantity) || 0,
                  Number(row.unit_cost) || 0
                );
                const supplierProductOptions = poSupplierProducts.map((sp) => ({
                  value: String(sp.catalog_product_id || sp.product_id),
                  label: sp.product_name || `Product #${sp.catalog_product_id || sp.product_id}`,
                  sublabel: [
                    sp.supplier_sku ? `SKU: ${sp.supplier_sku}` : '',
                    sp.effective_unit ? `Unit: ${sp.effective_unit}` : '',
                    sp.effective_unit_cost !== undefined ? formatCurrency(Number(sp.effective_unit_cost), currency) : '',
                  ]
                    .filter(Boolean)
                    .join(' · ') || undefined,
                  keywords: `${sp.product_name || ''} ${sp.supplier_sku || ''} ${sp.category_name || ''}`,
                }));
                const matchedSp = row.supplier_catalog_id !== null
                  ? poSupplierProducts.find((sp) => Number(sp.catalog_product_id || sp.product_id) === Number(row.supplier_catalog_id))
                  : undefined;
                const matchesActiveSupplierProduct = Boolean(matchedSp);
                const legacyValue = !matchesActiveSupplierProduct && row.item_name
                  ? `legacy:${row.item_name}`
                  : '';
                const productSelectOptions = legacyValue
                  ? [
                      {
                        value: legacyValue,
                        label: `${row.item_name} (Existing item)`,
                        sublabel: 'Preserved from existing purchase',
                      },
                      ...supplierProductOptions,
                    ]
                  : supplierProductOptions;

                const unitOptions = activeUnitNames.map((u) => ({ value: u, label: u }));
                const resolvedUnitOptions =
                  row.unit && !activeUnitNames.includes(row.unit)
                    ? [{ value: row.unit, label: `${row.unit} (current)` }, ...unitOptions]
                    : unitOptions;

                return (
                  <div
                    key={row.rowKey}
                    className="grid grid-cols-2 md:grid-cols-[minmax(0,1fr)_96px_132px_124px_120px_40px] gap-2 items-center px-3 py-2.5"
                  >
                    <div className="col-span-2 md:col-span-1">
                      <label className="md:hidden block text-[11px] font-medium text-slate-500 mb-1">
                        Product #{idx + 1} *
                      </label>
                      <div className="flex items-center gap-1.5">
                        <div className="flex-1 min-w-0">
                          <SearchableSelect
                            compact
                            disabled={!poForm.supplier_id}
                            value={matchesActiveSupplierProduct && row.supplier_catalog_id ? String(row.supplier_catalog_id) : legacyValue}
                            onChange={(val) => {
                              if (val.startsWith('legacy:')) return;
                              handleSelectPurchaseProduct(row.rowKey, val);
                            }}
                            ariaLabel={`Product row ${idx + 1}`}
                            placeholder={
                              !poForm.supplier_id
                                ? 'Select supplier first'
                                : poSupplierProductsLoading
                                  ? 'Loading supplier products...'
                                  : poSupplierProducts.length === 0
                                    ? 'Click New Product to add'
                                    : 'Search supplier product...'
                            }
                            searchPlaceholder="Search product name or SKU..."
                            emptyMessage="No assigned products — click New Product"
                            options={productSelectOptions}
                          />
                        </div>
                        {matchedSp && (
                          <button
                            type="button"
                            onClick={() => openEditSupplierMasterProduct(matchedSp, 'purchase', Number(poForm.supplier_id), row.rowKey)}
                            title="Edit product in Settings Master Data"
                            aria-label={`Edit product row ${idx + 1}`}
                            className="shrink-0 p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    <div>
                      <label className="md:hidden block text-[11px] font-medium text-slate-500 mb-1">Quantity *</label>
                      <input
                        required
                        type="number"
                        min={0.01}
                        step="any"
                        aria-label={`Quantity row ${idx + 1}`}
                        value={row.quantity}
                        onChange={(e) => updatePurchaseItemRow(row.rowKey, 'quantity', e.target.value)}
                        className="w-full px-2.5 py-1.5 text-[13px] font-mono border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="md:hidden block text-[11px] font-medium text-slate-500 mb-1">Unit *</label>
                      <SearchableSelect
                        compact
                        value={row.unit}
                        onChange={(val) => updatePurchaseItemRow(row.rowKey, 'unit', val)}
                        ariaLabel={`Unit row ${idx + 1}`}
                        placeholder={resolvedUnitOptions.length === 0 ? 'Add units in Settings' : 'Select unit'}
                        searchPlaceholder="Search units..."
                        emptyMessage="No units found — add in Settings"
                        options={resolvedUnitOptions}
                      />
                    </div>
                    <div>
                      <label className="md:hidden block text-[11px] font-medium text-slate-500 mb-1">Purchase Price *</label>
                      <input
                        required
                        type="number"
                        min={0}
                        step="0.01"
                        aria-label={`Purchase price row ${idx + 1}`}
                        value={row.unit_cost}
                        onChange={(e) => updatePurchaseItemRow(row.rowKey, 'unit_cost', e.target.value)}
                        placeholder="0.00"
                        className="w-full px-2.5 py-1.5 text-[13px] font-mono border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div className="flex flex-col md:items-end justify-center">
                      <span className="md:hidden text-[11px] font-medium text-slate-500 mb-1">Total Price</span>
                      <div className="font-mono tabular-nums text-[13px] font-semibold text-slate-800 whitespace-nowrap py-1.5 md:py-0">
                        {formatCurrency(lineTotal, currency)}
                      </div>
                    </div>
                    <div className="col-span-2 md:col-span-1 flex justify-end md:justify-center">
                      <button
                        type="button"
                        onClick={() => removePurchaseItemRow(row.rowKey)}
                        disabled={poForm.items.length <= 1}
                        title={poForm.items.length <= 1 ? 'At least one item is required' : 'Remove item row'}
                        aria-label={`Remove item row ${idx + 1}`}
                        className="inline-flex items-center gap-1 p-1.5 rounded-lg text-[12px] text-slate-400 hover:text-rose-700 hover:bg-rose-50 disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-slate-400 cursor-pointer disabled:cursor-not-allowed"
                      >
                        <Trash2 className="w-4 h-4" />
                        <span className="md:hidden">Remove</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            <div className="lg:col-span-7 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Additional Charges ({currency})</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={poForm.additional_charges}
                    onChange={(e) => setPoForm({ ...poForm, additional_charges: e.target.value })}
                    className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Discount ({currency})</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={poForm.discount_amount}
                    onChange={(e) => setPoForm({ ...poForm, discount_amount: e.target.value })}
                    className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                {editingPurchase ? (
                  <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Total Paid</label>
                      <div className="w-full px-3 py-2 text-[13px] font-mono bg-slate-100 border border-slate-200 rounded-lg text-emerald-700 font-semibold">
                        {formatCurrency(editPoPaid, currency)}
                      </div>
                    </div>
                    <div>
                      <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Remaining Balance</label>
                      <div className="w-full px-3 py-2 text-[13px] font-mono bg-slate-100 border border-slate-200 rounded-lg text-amber-700 font-semibold">
                        {formatCurrency(editPoRemaining, currency)}
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
                    <div>
                      <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Initial Payment ({currency})</label>
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={poForm.paid_amount}
                        onChange={(e) => setPoForm({ ...poForm, paid_amount: e.target.value })}
                        className={`w-full px-3 py-2 text-[13px] font-mono border rounded-lg ${
                          createPoOverpaid ? 'border-rose-400 bg-rose-50/40' : 'border-slate-300'
                        }`}
                      />
                      {createPoOverpaid ? (
                        <p className="text-[11.5px] text-rose-700 mt-1">
                          Initial payment cannot exceed Grand Total ({formatCurrency(editPoTotal, currency)}).
                        </p>
                      ) : (
                        <p className="text-[11.5px] text-slate-500 mt-1">
                          Saved automatically as the first payment record when greater than 0.
                        </p>
                      )}
                    </div>
                    <div>
                      <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Payment Method</label>
                      <SearchableSelect
                        value={poForm.payment_method}
                        onChange={(val) => setPoForm({ ...poForm, payment_method: val })}
                        ariaLabel="Purchase payment method"
                        placeholder="Select method"
                        searchPlaceholder="Search methods..."
                        options={methodNames.map((m) => ({ value: m, label: m }))}
                      />
                    </div>
                  </>
                )}
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Notes</label>
                <input type="text" value={poForm.notes} onChange={(e) => setPoForm({ ...poForm, notes: e.target.value })} placeholder="Optional delivery, bill #, or reference notes" className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
              </div>
            </div>

            <div className="lg:col-span-5 bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2 text-[13px]">
              <div className="flex justify-between">
                <span className="text-slate-600">Subtotal</span>
                <span className="font-mono tabular-nums font-medium">{formatCurrency(editPoTotals.subtotal, currency)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Additional Charges</span>
                <span className="font-mono tabular-nums">{formatCurrency(editPoTotals.additionalCharges, currency)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Discount</span>
                <span className="font-mono tabular-nums text-emerald-700">
                  {editPoTotals.discountAmount > 0 ? '−' : ''}{formatCurrency(editPoTotals.discountAmount, currency)}
                </span>
              </div>
              <div className="flex justify-between pt-2 border-t border-slate-200 text-[14.5px] font-bold text-[#1E293B]">
                <span>Grand Total</span>
                <span className="font-mono tabular-nums text-[#1D4ED8]">{formatCurrency(editPoTotal, currency)}</span>
              </div>
              <div className="flex justify-between text-[12.5px] pt-1">
                <span className="text-emerald-700">Total Paid</span>
                <span className="font-mono tabular-nums font-semibold text-emerald-700">
                  {formatCurrency(editingPurchase ? editPoPaid : createPoPaymentSummary.totalPaid, currency)}
                </span>
              </div>
              <div className="flex justify-between text-[12.5px]">
                <span className="text-amber-700">Remaining Balance</span>
                <span className="font-mono tabular-nums font-semibold text-amber-700">
                  {formatCurrency(editingPurchase ? editPoRemaining : createPoPaymentSummary.remainingBalance, currency)}
                </span>
              </div>
            </div>
          </div>

          {/* Payment History & Add Payment section inside Edit Purchase */}
          {editingPurchase && (
            <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 bg-slate-50 border-b border-slate-200">
                <div className="flex items-center gap-2 text-[13px] font-semibold text-slate-800">
                  <History className="w-4 h-4 text-slate-500" />
                  <span>Payment History ({editingPurchasePayments.length})</span>
                </div>
                {editingPurchase.status !== 'Cancelled' && editPoRemaining > 0.0001 ? (
                  <button
                    type="button"
                    onClick={openAddPurchasePaymentDialog}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-semibold bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg cursor-pointer"
                  >
                    <Wallet className="w-3.5 h-3.5" /> Add Payment
                  </button>
                ) : editingPurchase.status !== 'Cancelled' ? (
                  <span className="text-[12px] font-semibold text-emerald-700">Fully Paid</span>
                ) : null}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-[12.5px]">
                  <thead>
                    <tr className="bg-white border-b border-slate-200 font-semibold text-slate-600">
                      <th className="py-2 px-4">Date</th>
                      <th className="py-2 px-4">Payment #</th>
                      <th className="py-2 px-4">Method</th>
                      <th className="py-2 px-4">Reference</th>
                      <th className="py-2 px-4">Notes</th>
                      <th className="py-2 px-4 text-right">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {editingPaymentsLoading ? (
                      <tr>
                        <td colSpan={6} className="py-6 px-4 text-center text-slate-500">Loading payment history...</td>
                      </tr>
                    ) : editingPurchasePayments.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-6 px-4 text-center text-slate-500">
                          {Number(editingPurchase.paid_amount ?? 0) > 0
                            ? 'An initial paid amount was recorded before separate payment history tracking. New payments added here will appear below.'
                            : 'No payments recorded for this purchase yet. Click "Add Payment" to record a payment.'}
                        </td>
                      </tr>
                    ) : (
                      editingPurchasePayments.map((pay) => (
                        <tr key={pay.id} className="hover:bg-slate-50">
                          <td className="py-2.5 px-4 font-mono whitespace-nowrap">{formatDisplayDate(pay.payment_date, dateFormat)}</td>
                          <td className="py-2.5 px-4 font-mono text-[#1D4ED8] whitespace-nowrap">{pay.payment_number}</td>
                          <td className="py-2.5 px-4">{pay.method}</td>
                          <td className="py-2.5 px-4 font-mono text-slate-600">{pay.reference_no || '—'}</td>
                          <td className="py-2.5 px-4 text-slate-600">{pay.notes || '—'}</td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-emerald-700 whitespace-nowrap">
                            {formatCurrency(pay.amount, currency)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </FullPageForm>

      {/* Add Payment Dialog (separate from Edit Purchase form to avoid nested forms) */}
      <Dialog
        open={addPoPayOpen && Boolean(editingPurchase)}
        onClose={() => setAddPoPayOpen(false)}
        title={editingPurchase ? `Add Payment — ${editingPurchase.purchase_number}` : 'Add Payment'}
        description={editingPurchase?.supplier_name || undefined}
        maxWidthClass="max-w-lg"
      >
        {editingPurchase && (
          <form onSubmit={handleSavePurchasePayment} className="space-y-4">
            <div className="grid grid-cols-3 gap-2 p-3 rounded-xl bg-slate-50 border border-slate-200 text-[12px]">
              <div>
                <div className="text-slate-500">Grand Total</div>
                <div className="font-mono font-semibold text-slate-900 mt-0.5">{formatCurrency(editPoTotal, currency)}</div>
              </div>
              <div>
                <div className="text-slate-500">Total Paid</div>
                <div className="font-mono font-semibold text-emerald-700 mt-0.5">{formatCurrency(editPoPaid, currency)}</div>
              </div>
              <div>
                <div className="text-slate-500">Remaining</div>
                <div className="font-mono font-bold text-amber-700 mt-0.5">{formatCurrency(editPoRemaining, currency)}</div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Payment Amount ({currency}) *</label>
                <input
                  required
                  type="number"
                  min={0.01}
                  max={editPoRemaining > 0 ? editPoRemaining : undefined}
                  step="0.01"
                  value={poPayForm.amount}
                  onChange={(e) => setPoPayForm({ ...poPayForm, amount: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Payment Date *</label>
                <input
                  required
                  type="date"
                  value={poPayForm.payment_date}
                  onChange={(e) => setPoPayForm({ ...poPayForm, payment_date: e.target.value })}
                  className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Payment Method *</label>
                <SearchableSelect
                  value={poPayForm.method}
                  onChange={(val) => setPoPayForm({ ...poPayForm, method: val })}
                  ariaLabel="Add purchase payment method"
                  placeholder="Select method"
                  searchPlaceholder="Search methods..."
                  options={methodNames.map((m) => ({ value: m, label: m }))}
                />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Reference #</label>
                <input
                  type="text"
                  value={poPayForm.reference_no}
                  onChange={(e) => setPoPayForm({ ...poPayForm, reference_no: e.target.value })}
                  placeholder="Optional receipt / txn #"
                  className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Notes</label>
              <input
                type="text"
                value={poPayForm.notes}
                onChange={(e) => setPoPayForm({ ...poPayForm, notes: e.target.value })}
                placeholder="Optional payment notes"
                className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setAddPoPayOpen(false)}
                className="px-4 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingPoPay}
                className="px-4 py-2 text-[13px] font-semibold bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white rounded-lg cursor-pointer"
              >
                {savingPoPay ? 'Saving...' : 'Save Payment'}
              </button>
            </div>
          </form>
        )}
      </Dialog>

      <ConfirmDialog
        open={Boolean(deletePoTarget)}
        onClose={() => setDeletePoTarget(null)}
        onConfirm={() => {
          if (deletePoHasLinks) {
            setDeletePoTarget(null);
            return;
          }
          void handleDeletePurchase();
        }}
        title={deletePoHasLinks ? 'Cannot Delete Purchase' : 'Delete Purchase Order'}
        description={deletePoTarget ? `${deletePoTarget.purchase_number} · ${deletePoTarget.supplier_name || ''}` : undefined}
        message={
          deletePoTarget
            ? deletePoHasLinks
              ? `Purchase ${deletePoTarget.purchase_number} has ${deletePoTarget.linked_payments_count ?? 0} linked supplier payment(s) totaling ${formatCurrency(deletePoTarget.paid_amount ?? 0, currency)}. Linked payment history must be preserved to keep supplier balances accurate.`
              : `Delete purchase order "${deletePoTarget.item_description}" (${formatCurrency(deletePoTarget.total_amount, currency)})? The supplier's pending balance will recalculate immediately. This action cannot be undone.`
            : ''
        }
        confirmLabel={deletePoHasLinks ? 'Got It' : 'Delete Purchase'}
        tone={deletePoHasLinks ? 'warning' : 'danger'}
        loading={deletingPo}
      />

      <BulkEditModal
        open={bulkSupEditOpen}
        onClose={() => setBulkSupEditOpen(false)}
        title="Bulk Edit Supplier Accounts"
        selectedCount={supSelection.selectedCount}
        itemLabel="supplier account(s)"
        fields={supplierBulkFields}
        onApply={handleBulkEditSuppliers}
      />

      <BulkDeleteDialog
        open={bulkSupDeleteOpen}
        onClose={() => setBulkSupDeleteOpen(false)}
        onConfirm={() => void handleBulkDeleteSuppliers()}
        title="Delete Selected Suppliers"
        selectedCount={supSelection.selectedCount}
        itemLabel="supplier account(s)"
        sampleLabels={suppliers.filter((s) => supSelection.isSelected(s.id)).map((s) => `${s.supplier_code} — ${s.company_name || s.name}`)}
        protectionNote="Suppliers with linked purchase orders or supplier payments are automatically protected and skipped."
        loading={bulkSupDeleting}
      />

      <Dialog
        open={smpOpen}
        onClose={() => !smpSaving && setSmpOpen(false)}
        title={smpEditingId ? 'Edit Supplier Product' : 'New Supplier Product'}
        description="Saves directly into Settings → Master Data Tables → Supplier Products."
      >
        <form onSubmit={handleSaveSupplierMasterProduct} className="space-y-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Product Name *</label>
              <input
                required
                type="text"
                value={smpForm.name}
                onChange={(e) => setSmpForm({ ...smpForm, name: e.target.value })}
                placeholder="e.g. Art Card 300 GSM"
                className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Code</label>
              <input
                type="text"
                value={smpForm.code}
                onChange={(e) => setSmpForm({ ...smpForm, code: e.target.value })}
                placeholder="Auto (e.g. SPR-001)"
                className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-[12.5px] font-medium text-slate-700">Supplier Category</label>
                <button
                  type="button"
                  onClick={() => openQuickAddSupplierCategory('product')}
                  className="inline-flex items-center gap-0.5 text-[11.5px] font-semibold text-[#1D4ED8] cursor-pointer"
                >
                  <Plus className="w-3 h-3" /> New
                </button>
              </div>
              <SearchableSelect
                value={smpForm.category_id}
                onChange={(val) => setSmpForm({ ...smpForm, category_id: val })}
                ariaLabel="Supplier product category"
                placeholder="Select category"
                searchPlaceholder="Search categories..."
                clearable
                options={activeSupplierCategories.map((c) => ({ value: String(c.id), label: c.name }))}
              />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Default Unit *</label>
              <SearchableSelect
                value={smpForm.unit}
                onChange={(val) => setSmpForm({ ...smpForm, unit: val })}
                ariaLabel="Supplier product default unit"
                placeholder="Select unit"
                searchPlaceholder="Search units..."
                options={[
                  ...(smpForm.unit && !activeUnitNames.includes(smpForm.unit)
                    ? [{ value: smpForm.unit, label: `${smpForm.unit} (current)` }]
                    : []),
                  ...activeUnitNames.map((u) => ({ value: u, label: u })),
                ]}
              />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Default Purchase Price ({currency})</label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={smpForm.base_rate}
                onChange={(e) => setSmpForm({ ...smpForm, base_rate: e.target.value })}
                placeholder="0.00"
                className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Supplier SKU</label>
              <input
                type="text"
                value={smpForm.supplier_sku}
                onChange={(e) => setSmpForm({ ...smpForm, supplier_sku: e.target.value })}
                placeholder="Optional code"
                className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg"
              />
            </div>
          </div>
          <div>
            <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Description / Notes</label>
            <input
              type="text"
              value={smpForm.description}
              onChange={(e) => setSmpForm({ ...smpForm, description: e.target.value })}
              placeholder="Optional specs or packing details"
              className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setSmpOpen(false)}
              className="px-3.5 py-2 text-[13px] font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={smpSaving}
              className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg disabled:opacity-50 cursor-pointer"
            >
              {smpSaving ? 'Saving...' : smpEditingId ? 'Update Product' : 'Save & Assign'}
            </button>
          </div>
        </form>
      </Dialog>

      <Dialog
        open={supCatOpen}
        onClose={() => !supCatSaving && setSupCatOpen(false)}
        title="New Supplier Category"
        description="Saves directly into Settings → Master Data Tables → Supplier Categories."
      >
        <form onSubmit={handleSaveQuickSupplierCategory} className="space-y-3.5">
          <div>
            <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Category Name *</label>
            <input
              required
              type="text"
              value={supCatForm.name}
              onChange={(e) => setSupCatForm({ ...supCatForm, name: e.target.value })}
              placeholder="e.g. Paper & Board"
              className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Description</label>
            <input
              type="text"
              value={supCatForm.description}
              onChange={(e) => setSupCatForm({ ...supCatForm, description: e.target.value })}
              placeholder="Optional note"
              className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setSupCatOpen(false)}
              className="px-3.5 py-2 text-[13px] font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={supCatSaving}
              className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg disabled:opacity-50 cursor-pointer"
            >
              {supCatSaving ? 'Saving...' : 'Save Category'}
            </button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}

/* ==================== EMPLOYEES & SALARIES VIEW ==================== */
export function EmployeesView({
  mode,
  settings,
  onToast,
  openAddTrigger = 0,
  canViewSalaries = true,
  canManageAttendance = false,
  canManageEmployees = true,
  canManageLeaves = true,
  canManageOvertime = true,
  canEditSalaries = true,
  canApproveSalaries = true,
}: {
  mode: 'employees' | 'salaries';
  settings: Partial<CompanySettings>;
  onToast: (m: string, t?: 'success' | 'error') => void;
  openAddTrigger?: number;
  canViewSalaries?: boolean;
  canManageAttendance?: boolean;
  canManageEmployees?: boolean;
  canManageLeaves?: boolean;
  canManageOvertime?: boolean;
  canEditSalaries?: boolean;
  canApproveSalaries?: boolean;
}) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const defaultSchedule = useMemo(
    () => extractAttendanceSettings(settings as Record<string, string | undefined>),
    [settings]
  );
  const canOpenHistory = canViewSalaries || canManageAttendance;
  const [profileEmp, setProfileEmp] = useState<Employee | null>(null);
  const [bulkPayrollOpen, setBulkPayrollOpen] = useState(false);
  const [bulkPayrollMonth, setBulkPayrollMonth] = useState(toMonthKey());
  const [bulkPayrollDate, setBulkPayrollDate] = useState(new Date().toISOString().slice(0, 10));
  const [bulkPayrollMethod, setBulkPayrollMethod] = useState('Bank Transfer');
  const [bulkPayrollEmpIds, setBulkPayrollEmpIds] = useState<number[]>([]);
  const [generatingBulkPayroll, setGeneratingBulkPayroll] = useState(false);
  const [unlockSalTarget, setUnlockSalTarget] = useState<SalaryPayment | null>(null);
  const [unlockSalReason, setUnlockSalReason] = useState('');
  const [salDeleteTarget, setSalDeleteTarget] = useState<SalaryPayment | null>(null);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [salaries, setSalaries] = useState<SalaryPayment[]>([]);
  const salariesPager = usePagination(salaries, 25);
  const [methods, setMethods] = useState<PaymentMethodConfig[]>([]);
  const [search, setSearch] = useState('');
  const [empDeptFilter, setEmpDeptFilter] = useState('all');
  const [empStatusFilter, setEmpStatusFilter] = useState('all');
  const [empSalaryTypeFilter, setEmpSalaryTypeFilter] = useState('all');
  const [empViewMode, setEmpViewMode] = useState<'table' | 'cards'>('table');
  const [empSubTab, setEmpSubTab] = useState<'list' | 'daily-hisab' | 'ledger'>('list');
  const [ledgerEmp, setLedgerEmp] = useState<Employee | null>(null);
  const [quickCashEmp, setQuickCashEmp] = useState<Employee | null>(null);
  const [salSearch, setSalSearch] = useState('');
  const [salPayStatus, setSalPayStatus] = useState('all');
  const [salFromDate, setSalFromDate] = useState('');
  const [salToDate, setSalToDate] = useState('');

  const [empOpen, setEmpOpen] = useState(false);
  const [editingEmp, setEditingEmp] = useState<Employee | null>(null);
  const empPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const [empPhotoPreview, setEmpPhotoPreview] = useState('');
  const [empPhotoAction, setEmpPhotoAction] = useState<'none' | 'upload' | 'remove'>('none');
  const [form, setForm] = useState({
    employee_code: '',
    full_name: '',
    father_name: '',
    designation: '',
    department: 'Production',
    phone: '',
    email: '',
    cnic: '',
    date_of_birth: '',
    address: '',
    monthly_salary: '50000',
    salary_type: 'Monthly' as 'Monthly' | 'Daily' | 'Hourly' | 'Contract',
    emergency_contact: '',
    notes: '',
    joining_date: new Date().toISOString().slice(0, 10),
    is_active: 1,
    employment_status: 'Active' as EmploymentStatus,
    custom_schedule_enabled: false,
    shift_start_time: defaultSchedule.officeStart,
    shift_end_time: defaultSchedule.officeEnd,
    break_duration_minutes: String(defaultSchedule.breakMinutes),
    grace_period_minutes: String(defaultSchedule.graceMinutes),
    standard_working_hours: String(defaultSchedule.standardHours),
  });

  const currentMonthKey = toMonthKey();
  const [histOpen, setHistOpen] = useState(false);
  const [histTab, setHistTab] = useState<'attendance' | 'payroll'>('attendance');
  const [histMonth, setHistMonth] = useState(currentMonthKey);
  const [histLoading, setHistLoading] = useState(false);
  const [histData, setHistData] = useState<{
    employee: Employee;
    salaries: SalaryPayment[];
    attendance_month?: string;
    attendance_summary?: AttendanceMonthSummary;
    attendance_records?: AttendanceRecord[];
  } | null>(null);

  const currentMonthLabel = monthKeyToLabel(currentMonthKey);
  const [salOpen, setSalOpen] = useState(false);
  const [editingSal, setEditingSal] = useState<SalaryPayment | null>(null);
  const [salPreview, setSalPreview] = useState<AttendanceSalaryPreview | null>(null);
  const [loadingSalPreview, setLoadingSalPreview] = useState(false);
  const [salAutoSyncKey, setSalAutoSyncKey] = useState('');
  const [salPaidLinked, setSalPaidLinked] = useState(true);
  const [salEditRows, setSalEditRows] = useState<Record<string, boolean>>({});
  const [salShowAllEdit, setSalShowAllEdit] = useState(false);
  const [savingSal, setSavingSal] = useState(false);
  const [salDetailsOpen, setSalDetailsOpen] = useState(false);
  const [salDetailsLoading, setSalDetailsLoading] = useState(false);
  const [salDetailsData, setSalDetailsData] = useState<SalaryDetailsData | null>(null);
  const [salDetailsTab, setSalDetailsTab] = useState<'breakdown' | 'late' | 'history'>('breakdown');
  const [lateHistOpen, setLateHistOpen] = useState(false);
  const [lateHistLoading, setLateHistLoading] = useState(false);
  const [lateHistData, setLateHistData] = useState<EmployeeLateHistoryData | null>(null);
  const [salForm, setSalForm] = useState({
    employee_id: '',
    month_key: currentMonthKey,
    month_label: currentMonthLabel,
    salary_type: 'Monthly' as 'Monthly' | 'Daily' | 'Hourly' | 'Contract',
    working_days: '26',
    base_salary: '50000',
    present_days: '0',
    absent_days: '0',
    half_days: '0',
    paid_leave_days: '0',
    unpaid_leave_days: '0',
    holiday_days: '0',
    late_minutes: '0',
    late_days: '0',
    late_deduction_mode: 'per_minute',
    late_deduction_rate: '',
    late_deduction: '0',
    late_deduction_manual: false,
    ot_hours: '0',
    ot_rate: '',
    ot_amount: '0',
    ot_manual: false,
    normal_ot_hours: '0',
    normal_ot_rate: '0',
    normal_ot_amount: '0',
    holiday_ot_hours: '0',
    holiday_ot_rate: '0',
    holiday_ot_amount: '0',
    leave_deduction: '0',
    leave_deduction_manual: false,
    other_allowances: '0',
    other_deductions: '0',
    advance_amount: '0',
    deductions: '0',
    bonus: '0',
    manual_adjustment: '0',
    adjustment_reason: '',
    amount: '50000',
    payment_date: new Date().toISOString().slice(0, 10),
    payment_method: 'Bank Transfer',
    notes: '',
  });

  function applyPreviewToSalForm(res: AttendanceSalaryPreview, keepManualOverrides = false, syncPaidAmount = true) {
    const d = res.defaults;
    const policyWd = Number((res.resolved_policy as { workingDays?: number } | undefined)?.workingDays || res.working_days || 26);
    setSalForm((prev) => {
      const nextLateManual = keepManualOverrides ? prev.late_deduction_manual : false;
      const nextOtManual = keepManualOverrides ? prev.ot_manual : false;
      const nextLeaveManual = keepManualOverrides ? prev.leave_deduction_manual : false;
      const nextNet = Number(d?.netSalary ?? res.calculation.netPayable ?? prev.base_salary);
      return {
        ...prev,
        salary_type: (res.salary_type || prev.salary_type) as 'Monthly' | 'Daily' | 'Hourly' | 'Contract',
        working_days: String(policyWd),
        present_days: String(res.summary.presentDays ?? 0),
        absent_days: String(res.summary.absentDays ?? 0),
        half_days: String(res.summary.halfDays ?? 0),
        paid_leave_days: String(res.summary.paidLeaveDays ?? 0),
        unpaid_leave_days: String(res.summary.unpaidLeaveDays ?? 0),
        holiday_days: String(res.summary.holidayDays ?? 0),
        late_minutes: String(d?.lateMinutes ?? res.summary.totalLateMinutes ?? 0),
        late_days: String(d?.lateDays ?? res.summary.lateDays ?? 0),
        late_deduction_mode: String(d?.lateDeductionMode || 'per_minute'),
        late_deduction_rate:
          keepManualOverrides && prev.late_deduction_manual
            ? prev.late_deduction_rate
            : String(d?.lateRatePerMinute ?? res.calculation.lateRatePerMinute ?? 0),
        late_deduction:
          keepManualOverrides && prev.late_deduction_manual
            ? prev.late_deduction
            : String(d?.lateDeduction ?? res.calculation.lateDeduction ?? 0),
        late_deduction_manual: nextLateManual,
        ot_hours: String(d?.otHours ?? Math.round(((res.summary.totalOvertimeMinutes || 0) / 60) * 100) / 100),
        ot_rate:
          keepManualOverrides && prev.ot_manual
            ? prev.ot_rate
            : String(d?.otRate ?? res.calculation.otRate ?? res.calculation.hourlyRate ?? 0),
        ot_amount:
          keepManualOverrides && prev.ot_manual
            ? prev.ot_amount
            : String(d?.otAmount ?? res.calculation.otAmount ?? 0),
        ot_manual: nextOtManual,
        normal_ot_hours: String(d?.normalOtHours ?? d?.otHours ?? 0),
        normal_ot_rate: String(d?.normalOtRate ?? d?.otRate ?? 0),
        normal_ot_amount: String(d?.normalOtAmount ?? d?.otAmount ?? 0),
        holiday_ot_hours: String(d?.holidayOtHours ?? 0),
        holiday_ot_rate: String(d?.holidayOtRate ?? 0),
        holiday_ot_amount: String(d?.holidayOtAmount ?? 0),
        leave_deduction:
          keepManualOverrides && prev.leave_deduction_manual
            ? prev.leave_deduction
            : String(d?.leaveDeduction ?? res.calculation.leaveDeduction ?? 0),
        leave_deduction_manual: nextLeaveManual,
        bonus: keepManualOverrides ? prev.bonus : String(d?.bonus ?? 0),
        advance_amount: keepManualOverrides ? prev.advance_amount : String(d?.advanceAmount ?? 0),
        other_deductions: keepManualOverrides ? prev.other_deductions : String(d?.otherDeductions ?? 0),
        amount: syncPaidAmount ? String(nextNet) : prev.amount,
      };
    });
    if (syncPaidAmount) setSalPaidLinked(true);
  }

  async function loadSalaries() {
    if (!canViewSalaries) return;
    const params = new URLSearchParams();
    if (salSearch.trim()) params.set('search', salSearch.trim());
    if (salPayStatus !== 'all') params.set('payment_status', salPayStatus);
    if (salFromDate) params.set('from', salFromDate);
    if (salToDate) params.set('to', salToDate);
    const sRes = await apiFetch<{ salaries: SalaryPayment[] }>(`/api/salaries?${params.toString()}`);
    setSalaries(sRes.salaries);
  }

  async function load() {
    const [eRes, mRes] = await Promise.all([
      apiFetch<{ employees: Employee[] }>('/api/employees'),
      apiFetch<{ methods: PaymentMethodConfig[] }>('/api/payment-methods'),
    ]);
    setEmployees(eRes.employees);
    setMethods(mRes.methods.filter((m) => m.is_active !== 0));
    if (eRes.employees.length > 0 && !salForm.employee_id) {
      const first = eRes.employees[0];
      setSalForm((p) => ({
        ...p,
        employee_id: String(first.id),
        salary_type: (first.salary_type || 'Monthly') as 'Monthly' | 'Daily' | 'Hourly' | 'Contract',
        base_salary: String(first.monthly_salary),
        amount: String(first.monthly_salary),
      }));
    }
    await loadSalaries();
  }

  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [canViewSalaries]);
  useEffect(() => {
    if (!canViewSalaries) return;
    const t = setTimeout(() => void loadSalaries(), 150);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [salSearch, salPayStatus, salFromDate, salToDate]);
  useEffect(() => { if (openAddTrigger > 0 && mode === 'employees') openAddEmp(); }, [openAddTrigger, mode]);

  // Automatically pull saved Settings + Attendance + Approved Leaves/OT/Advances whenever Employee or Month changes
  useEffect(() => {
    if (!salOpen || !canViewSalaries || !salForm.employee_id || !salForm.month_key) {
      return;
    }
    let cancelled = false;
    const baseNum = Math.max(0, Number(salForm.base_salary) || 0);
    const syncKey = `${salForm.employee_id}:${salForm.month_key}`;
    setLoadingSalPreview(true);
    const t = setTimeout(() => {
      const params = new URLSearchParams({
        employee_id: salForm.employee_id,
        month: salForm.month_key,
        base_salary: String(baseNum),
      });
      if (salAutoSyncKey === syncKey && Number(salForm.working_days) >= 1) {
        params.set('working_days', String(Math.min(31, Math.floor(Number(salForm.working_days)))));
      }
      apiFetch<AttendanceSalaryPreview>(`/api/payroll/preview-employee?${params.toString()}`)
        .then((res) => {
          if (cancelled) return;
          setSalPreview(res);
          if (!editingSal && salAutoSyncKey !== syncKey) {
            setSalAutoSyncKey(syncKey);
            applyPreviewToSalForm(res, false, true);
          }
        })
        .catch(() => {
          if (!cancelled) setSalPreview(null);
        })
        .finally(() => {
          if (!cancelled) setLoadingSalPreview(false);
        });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [salOpen, canViewSalaries, salForm.employee_id, salForm.month_key, editingSal, salAutoSyncKey]);

  const empDepartments = useMemo(() => {
    const set = new Set<string>();
    for (const e of employees) {
      if (e.department?.trim()) set.add(e.department.trim());
    }
    return Array.from(set).sort();
  }, [employees]);

  const filteredEmployees = useMemo(() => {
    const q = search.trim().toLowerCase();
    return employees.filter((e) => {
      const empStatus = e.employment_status || (e.is_active === 1 ? 'Active' : 'Inactive');
      if (empDeptFilter !== 'all' && (e.department || '').trim() !== empDeptFilter) return false;
      if (empStatusFilter !== 'all' && empStatus !== empStatusFilter) return false;
      if (empSalaryTypeFilter !== 'all' && (e.salary_type || 'Monthly') !== empSalaryTypeFilter) return false;
      if (!q) return true;
      return (
        e.full_name.toLowerCase().includes(q) ||
        e.employee_code.toLowerCase().includes(q) ||
        e.designation.toLowerCase().includes(q) ||
        e.department.toLowerCase().includes(q) ||
        (e.phone || '').toLowerCase().includes(q) ||
        (e.email || '').toLowerCase().includes(q) ||
        (e.cnic || '').toLowerCase().includes(q)
      );
    });
  }, [employees, search, empDeptFilter, empStatusFilter, empSalaryTypeFilter]);

  const employeesPager = usePagination(filteredEmployees, 12);
  const allEmployeeIds = useMemo(() => filteredEmployees.map((e) => e.id), [filteredEmployees]);
  const pageEmployeeIds = useMemo(() => employeesPager.pageItems.map((e) => e.id), [employeesPager.pageItems]);
  const empSelection = useBulkSelection(allEmployeeIds);
  const [bulkEmpEditOpen, setBulkEmpEditOpen] = useState(false);
  const [bulkEmpDeleteOpen, setBulkEmpDeleteOpen] = useState(false);
  const [bulkEmpDeleting, setBulkEmpDeleting] = useState(false);

  const allSalaryIds = useMemo(() => salaries.map((s) => s.id), [salaries]);
  const pageSalaryIds = useMemo(() => salariesPager.pageItems.map((s) => s.id), [salariesPager.pageItems]);
  const salSelection = useBulkSelection(allSalaryIds);
  const [bulkSalEditOpen, setBulkSalEditOpen] = useState(false);
  const [bulkSalDeleteOpen, setBulkSalDeleteOpen] = useState(false);
  const [bulkSalDeleting, setBulkSalDeleting] = useState(false);

  const employeeBulkFields = useMemo<BulkEditFieldConfig[]>(
    () => [
      {
        key: 'department',
        label: 'Department',
        type: 'text',
        placeholder: 'e.g. Production, Design, Accounts',
      },
      {
        key: 'designation',
        label: 'Designation',
        type: 'text',
        placeholder: 'e.g. Press Operator, Helper',
      },
      {
        key: 'salary_type',
        label: 'Salary Type',
        type: 'select',
        options: [
          { value: 'Monthly', label: 'Monthly' },
          { value: 'Daily', label: 'Daily' },
          { value: 'Contract', label: 'Contract' },
        ],
      },
      {
        key: 'is_active',
        label: 'Employment Status',
        type: 'status-toggle',
      },
      {
        key: 'notes',
        label: 'Notes',
        type: 'textarea',
        placeholder: 'Enter note to append or replace',
        supportsAppendMode: true,
      },
    ],
    []
  );

  const salaryBulkFields = useMemo<BulkEditFieldConfig[]>(
    () => [
      {
        key: 'payment_method',
        label: 'Payment Method',
        type: 'select',
        options: (methods.length > 0 ? methods.map((m) => m.name) : ['Bank Transfer', 'Cash', 'Cheque', 'Online']).map(
          (name) => ({ value: name, label: name })
        ),
      },
      {
        key: 'payment_date',
        label: 'Payment Date',
        type: 'date',
      },
      {
        key: 'notes',
        label: 'Payroll Notes',
        type: 'textarea',
        placeholder: 'Enter note to append or replace',
        supportsAppendMode: true,
      },
    ],
    [methods]
  );

  async function handleBulkEditEmployees(updates: Record<string, string | number | null>) {
    const res = await apiFetch<BulkActionResult>('/api/bulk/employees/edit', {
      method: 'POST',
      body: JSON.stringify({ ids: empSelection.selectedIdList, updates }),
    });
    const summary = summarizeBulkResult('updated', res, 'employee(s)');
    onToast(summary.message, 'success');
    empSelection.clear();
    await load();
  }

  async function handleBulkDeleteEmployees() {
    setBulkEmpDeleting(true);
    try {
      const res = await apiFetch<BulkActionResult>('/api/bulk/employees/delete', {
        method: 'POST',
        body: JSON.stringify({ ids: empSelection.selectedIdList }),
      });
      const summary = summarizeBulkResult('deleted', res, 'employee(s)');
      onToast(summary.message, (res.deleted ?? 0) > 0 ? 'success' : 'error');
      setBulkEmpDeleteOpen(false);
      empSelection.clear();
      await load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Bulk delete failed.', 'error');
    } finally {
      setBulkEmpDeleting(false);
    }
  }

  function handleExportSelectedEmployees() {
    const rows = filteredEmployees
      .filter((e) => empSelection.isSelected(e.id))
      .map((e) => ({
        Code: e.employee_code,
        Name: e.full_name,
        Designation: e.designation,
        Department: e.department,
        Phone: e.phone || '',
        'Salary Type': e.salary_type,
        Salary: e.monthly_salary,
        'Joining Date': e.joining_date,
        Status: e.is_active === 1 ? 'Active' : 'Inactive',
      }));
    if (rows.length === 0) return;
    exportRowsToExcel(rows, 'Selected Employees', 'USPrintings_Selected_Employees');
    onToast(`Exported ${rows.length} selected employee(s) to Excel.`, 'success');
  }

  async function handleBulkEditSalaries(updates: Record<string, string | number | null>) {
    const res = await apiFetch<BulkActionResult>('/api/bulk/salaries/edit', {
      method: 'POST',
      body: JSON.stringify({ ids: salSelection.selectedIdList, updates }),
    });
    const summary = summarizeBulkResult('updated', res, 'salary record(s)');
    onToast(summary.message, 'success');
    salSelection.clear();
    await loadSalaries();
  }

  async function handleBulkDeleteSalaries() {
    setBulkSalDeleting(true);
    try {
      const res = await apiFetch<BulkActionResult>('/api/bulk/salaries/delete', {
        method: 'POST',
        body: JSON.stringify({ ids: salSelection.selectedIdList }),
      });
      const summary = summarizeBulkResult('deleted', res, 'salary record(s)');
      onToast(summary.message, (res.deleted ?? 0) > 0 ? 'success' : 'error');
      setBulkSalDeleteOpen(false);
      salSelection.clear();
      await loadSalaries();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Bulk delete failed.', 'error');
    } finally {
      setBulkSalDeleting(false);
    }
  }

  function handleExportSelectedSalaries() {
    const rows = salaries
      .filter((s) => salSelection.isSelected(s.id))
      .map((s) => ({
        Employee: s.employee_name || '',
        Designation: s.designation || '',
        Month: s.month_label,
        Type: s.salary_type || 'Monthly',
        'Basic Salary': s.base_salary,
        'Late (min)': s.late_minutes ?? 0,
        'Late Deduction': s.late_deduction ?? 0,
        'OT Hours': s.ot_hours ?? 0,
        'OT Rate': s.ot_rate ?? 0,
        'OT Amount': s.ot_amount ?? 0,
        'Paid Leave': s.paid_leave_days ?? 0,
        'Unpaid Leave': s.unpaid_leave_days ?? 0,
        'Leave Deduction': s.leave_deduction ?? 0,
        'Other Allowances': s.other_allowances ?? 0,
        'Other Deductions': s.other_deductions ?? 0,
        Bonus: s.bonus ?? 0,
        Advance: s.advance_amount ?? 0,
        'Net Salary': s.net_salary ?? (Number(s.amount || 0) + Number(s.remaining_salary || 0)),
        Paid: s.amount,
        Remaining: s.remaining_salary ?? 0,
        Method: s.payment_method,
        Status: s.status || 'Paid',
        'Payment Date': s.payment_date,
      }));
    if (rows.length === 0) return;
    exportRowsToExcel(rows, 'Selected Salaries', 'USPrintings_Selected_Salaries');
    onToast(`Exported ${rows.length} selected salary record(s) to Excel.`, 'success');
  }

  function openAddEmp() {
    setEditingEmp(null);
    setEmpPhotoPreview('');
    setEmpPhotoAction('none');
    setForm({
      employee_code: '',
      full_name: '',
      father_name: '',
      designation: '',
      department: 'Production',
      phone: '',
      email: '',
      cnic: '',
      date_of_birth: '',
      address: '',
      monthly_salary: '50000',
      salary_type: 'Monthly',
      emergency_contact: '',
      notes: '',
      joining_date: new Date().toISOString().slice(0, 10),
      is_active: 1,
      employment_status: 'Active',
      custom_schedule_enabled: false,
      shift_start_time: defaultSchedule.officeStart,
      shift_end_time: defaultSchedule.officeEnd,
      break_duration_minutes: String(defaultSchedule.breakMinutes),
      grace_period_minutes: String(defaultSchedule.graceMinutes),
      standard_working_hours: String(defaultSchedule.standardHours),
    });
    setEmpOpen(true);
  }

  function openEditEmp(emp: Employee) {
    setEditingEmp(emp);
    setEmpPhotoPreview(emp.photo_data_url || '');
    setEmpPhotoAction('none');
    const resolved = resolveEmployeeDutySchedule(emp, defaultSchedule);
    const empStatus = (emp.employment_status || (emp.is_active === 1 ? 'Active' : 'Inactive')) as EmploymentStatus;
    setForm({
      employee_code: emp.employee_code || '',
      full_name: emp.full_name,
      father_name: emp.father_name || '',
      designation: emp.designation,
      department: emp.department,
      phone: emp.phone || '',
      email: emp.email || '',
      cnic: emp.cnic || '',
      date_of_birth: emp.date_of_birth || '',
      address: emp.address || '',
      monthly_salary: String(emp.monthly_salary),
      salary_type: emp.salary_type || 'Monthly',
      emergency_contact: emp.emergency_contact || '',
      notes: emp.notes || '',
      joining_date: emp.joining_date,
      is_active: emp.is_active,
      employment_status: empStatus,
      custom_schedule_enabled: resolved.isCustom,
      shift_start_time: resolved.officeStart,
      shift_end_time: resolved.officeEnd,
      break_duration_minutes: String(resolved.breakMinutes),
      grace_period_minutes: String(resolved.graceMinutes),
      standard_working_hours: String(resolved.standardHours),
    });
    setEmpOpen(true);
  }

  async function handleEmpPhotoSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await prepareProfilePhotoDataUrl(file);
      setEmpPhotoPreview(dataUrl);
      setEmpPhotoAction('upload');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Invalid profile image', 'error');
    }
  }

  async function handleSaveEmp(e: FormEvent) {
    e.preventDefault();
    try {
      const syncedActive = form.employment_status === 'Active' || form.employment_status === 'On Leave' ? 1 : 0;
      const payload: Record<string, unknown> = {
        ...form,
        employee_code: form.employee_code.trim() || undefined,
        is_active: syncedActive,
        employment_status: form.employment_status,
        monthly_salary: Number(form.monthly_salary),
        custom_schedule_enabled: form.custom_schedule_enabled,
        shift_start_time: form.custom_schedule_enabled ? form.shift_start_time : '',
        shift_end_time: form.custom_schedule_enabled ? form.shift_end_time : '',
        break_duration_minutes: form.custom_schedule_enabled ? Math.max(0, Number(form.break_duration_minutes) || 0) : null,
        grace_period_minutes: form.custom_schedule_enabled ? Math.max(0, Number(form.grace_period_minutes) || 0) : null,
        standard_working_hours: form.custom_schedule_enabled ? Math.max(1, Number(form.standard_working_hours) || 8) : null,
      };
      let savedId = editingEmp?.id || 0;
      if (editingEmp) {
        const res = await apiFetch<{ employee: Employee }>(`/api/employees/${editingEmp.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        savedId = res.employee.id;
        onToast('Employee updated.', 'success');
      } else {
        const res = await apiFetch<{ employee: Employee }>('/api/employees', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        savedId = res.employee.id;
        onToast('Employee added.', 'success');
      }

      if (savedId && empPhotoAction === 'upload' && empPhotoPreview) {
        await apiFetch(`/api/employees/${savedId}/photo`, {
          method: 'POST',
          body: JSON.stringify({ data_url: empPhotoPreview, reason: editingEmp ? 'Photo updated' : 'Initial photo upload' }),
        });
      } else if (savedId && empPhotoAction === 'remove' && editingEmp?.has_photo) {
        await apiFetch(`/api/employees/${savedId}/photo`, { method: 'DELETE' });
      }

      setEmpOpen(false);
      await load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save employee', 'error');
    }
  }

  async function fetchEmployeeHistory(empId: number, monthKey: string) {
    setHistLoading(true);
    try {
      const res = await apiFetch<{
        employee: Employee;
        salaries: SalaryPayment[];
        attendance_month?: string;
        attendance_summary?: AttendanceMonthSummary;
        attendance_records?: AttendanceRecord[];
      }>(`/api/employees/${empId}/history?month=${encodeURIComponent(monthKey)}`);
      setHistData(res);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load employee history', 'error');
    } finally {
      setHistLoading(false);
    }
  }

  async function openHistory(emp: Employee) {
    if (!canOpenHistory) {
      onToast('History requires attendance or payroll permission.', 'error');
      return;
    }
    setHistTab('attendance');
    setHistMonth(currentMonthKey);
    setHistOpen(true);
    await fetchEmployeeHistory(emp.id, currentMonthKey);
  }

  async function openSalaryDetails(s: SalaryPayment) {
    setSalDetailsTab('breakdown');
    setSalDetailsOpen(true);
    setSalDetailsLoading(true);
    try {
      const res = await apiFetch<SalaryDetailsData>(`/api/salaries/${s.id}/details`);
      setSalDetailsData(res);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load salary details', 'error');
      setSalDetailsOpen(false);
    } finally {
      setSalDetailsLoading(false);
    }
  }

  async function openEmployeeLateHistory(empId: number) {
    setLateHistOpen(true);
    setLateHistLoading(true);
    try {
      const res = await apiFetch<EmployeeLateHistoryData>(`/api/employees/${empId}/late-history`);
      setLateHistData(res);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to load late deduction history', 'error');
      setLateHistOpen(false);
    } finally {
      setLateHistLoading(false);
    }
  }

  async function handleSyncFromAttendance() {
    if (!salForm.employee_id || !salForm.month_key) return;
    const baseNum = Math.max(0, Number(salForm.base_salary) || 0);
    setLoadingSalPreview(true);
    try {
      const params = new URLSearchParams({
        employee_id: salForm.employee_id,
        month: salForm.month_key,
        base_salary: String(baseNum),
      });
      const res = await apiFetch<AttendanceSalaryPreview>(`/api/payroll/preview-employee?${params.toString()}`);
      setSalPreview(res);
      applyPreviewToSalForm(res, false, true);
      setSalEditRows({});
      setSalAutoSyncKey(`${salForm.employee_id}:${salForm.month_key}`);
      onToast('Auto-calculated from saved Settings & Attendance.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to sync from settings and attendance', 'error');
    } finally {
      setLoadingSalPreview(false);
    }
  }

  function openNewSalary() {
    setEditingSal(null);
    const emp = employees.find((e) => e.is_active !== 0) || employees[0];
    setSalPreview(null);
    setSalAutoSyncKey('');
    setSalPaidLinked(true);
    setSalEditRows({});
    setSalShowAllEdit(false);
    setSalForm({
      employee_id: emp ? String(emp.id) : '',
      month_key: currentMonthKey,
      month_label: currentMonthLabel,
      salary_type: (emp?.salary_type || 'Monthly') as 'Monthly' | 'Daily' | 'Hourly' | 'Contract',
      working_days: '26',
      base_salary: String(emp?.monthly_salary || 0),
      present_days: '0',
      absent_days: '0',
      half_days: '0',
      paid_leave_days: '0',
      unpaid_leave_days: '0',
      holiday_days: '0',
      late_minutes: '0',
      late_days: '0',
      late_deduction_mode: 'per_minute',
      late_deduction_rate: '',
      late_deduction: '0',
      late_deduction_manual: false,
      ot_hours: '0',
      ot_rate: '',
      ot_amount: '0',
      ot_manual: false,
      normal_ot_hours: '0',
      normal_ot_rate: '0',
      normal_ot_amount: '0',
      holiday_ot_hours: '0',
      holiday_ot_rate: '0',
      holiday_ot_amount: '0',
      leave_deduction: '0',
      leave_deduction_manual: false,
      other_allowances: '0',
      other_deductions: '0',
      advance_amount: '0',
      deductions: '0',
      bonus: '0',
      manual_adjustment: '0',
      adjustment_reason: '',
      amount: String(emp?.monthly_salary || 0),
      payment_date: new Date().toISOString().slice(0, 10),
      payment_method: methodNames[0] || 'Bank Transfer',
      notes: '',
    });
    setSalOpen(true);
  }

  function openEditSalary(s: SalaryPayment) {
    setEditingSal(s);
    const mk = s.month_key || monthLabelToKey(s.month_label) || currentMonthKey;
    setSalPreview(null);
    setSalAutoSyncKey(`${s.employee_id}:${mk}`);
    setSalPaidLinked(false);
    setSalEditRows({});
    setSalShowAllEdit(true);
    setSalForm({
      employee_id: String(s.employee_id),
      month_key: mk,
      month_label: s.month_label || monthKeyToLabel(mk),
      salary_type: (s.salary_type || 'Monthly') as 'Monthly' | 'Daily' | 'Hourly' | 'Contract',
      working_days: String(s.working_days || 26),
      base_salary: String(s.base_salary || s.amount || 0),
      present_days: String(s.present_days || 0),
      absent_days: String(s.absent_days || 0),
      half_days: String(s.half_days || 0),
      paid_leave_days: String(s.paid_leave_days || 0),
      unpaid_leave_days: String(s.unpaid_leave_days || 0),
      holiday_days: String(s.holiday_days || 0),
      late_minutes: String(s.late_minutes || 0),
      late_days: String(s.late_days || 0),
      late_deduction_mode: String(s.late_deduction_mode || 'per_minute'),
      late_deduction_rate: s.late_deduction_rate !== undefined && s.late_deduction_rate > 0 ? String(s.late_deduction_rate) : '',
      late_deduction: String(s.late_deduction || 0),
      late_deduction_manual: Number(s.late_deduction_manual || 0) === 1,
      ot_hours: String(s.ot_hours || 0),
      ot_rate: s.ot_rate !== undefined && s.ot_rate > 0 ? String(s.ot_rate) : '',
      ot_amount: String(s.ot_amount || 0),
      ot_manual: Number(s.ot_manual || 0) === 1,
      normal_ot_hours: String(s.normal_ot_hours || s.ot_hours || 0),
      normal_ot_rate: String(s.normal_ot_rate || s.ot_rate || 0),
      normal_ot_amount: String(s.normal_ot_amount || s.ot_amount || 0),
      holiday_ot_hours: String(s.holiday_ot_hours || 0),
      holiday_ot_rate: String(s.holiday_ot_rate || 0),
      holiday_ot_amount: String(s.holiday_ot_amount || 0),
      leave_deduction: String(s.leave_deduction || 0),
      leave_deduction_manual: Number(s.leave_deduction_manual || 0) === 1,
      other_allowances: String(s.other_allowances || 0),
      other_deductions: String(s.other_deductions || 0),
      advance_amount: String(s.advance_amount || 0),
      deductions: String(s.deductions || 0),
      bonus: String(s.bonus || 0),
      manual_adjustment: String(s.manual_adjustment || 0),
      adjustment_reason: s.adjustment_reason || '',
      amount: String(s.amount || 0),
      payment_date: s.payment_date || new Date().toISOString().slice(0, 10),
      payment_method: s.payment_method || methodNames[0] || 'Bank Transfer',
      notes: s.notes || '',
    });
    setSalOpen(true);
  }

  const salaryCalc = useMemo(() => {
    const selectedEmp = employees.find((e) => String(e.id) === salForm.employee_id);
    const empSchedule = resolveEmployeeDutySchedule(selectedEmp, defaultSchedule);
    const parseOptNum = (raw: string): number | undefined => {
      const trimmed = raw.trim();
      if (!trimmed) return undefined;
      const n = Number(trimmed);
      return Number.isFinite(n) && n >= 0 ? n : undefined;
    };
    // Preserve exact saved-policy late & OT values unless user switches back to manual override
    const hasPolicyLate =
      !salForm.late_deduction_manual &&
      Boolean(salPreview?.defaults) &&
      salForm.late_deduction_mode !== 'per_minute';
    const hasPolicyOt =
      !salForm.ot_manual &&
      Boolean(salPreview?.defaults) &&
      Number(salForm.holiday_ot_amount || 0) > 0;

    return calculateAdvancedSalary({
      salaryType: salForm.salary_type,
      baseSalary: Number(salForm.base_salary) || 0,
      workingDays: Number(salForm.working_days) || 26,
      standardHours: salPreview?.standard_hours || empSchedule.standardHours,
      presentDays: Number(salForm.present_days) || 0,
      absentDays: Number(salForm.absent_days) || 0,
      halfDays: Number(salForm.half_days) || 0,
      paidLeaveDays: Number(salForm.paid_leave_days) || 0,
      unpaidLeaveDays: Number(salForm.unpaid_leave_days) || 0,
      holidayDays: Number(salForm.holiday_days) || 0,
      lateMinutes: Number(salForm.late_minutes) || 0,
      lateDeductionRate: parseOptNum(salForm.late_deduction_rate),
      lateDeduction: Number(salForm.late_deduction) || 0,
      lateDeductionManual: salForm.late_deduction_manual || hasPolicyLate,
      otHours: Number(salForm.ot_hours) || 0,
      otRate: parseOptNum(salForm.ot_rate),
      otAmount: Number(salForm.ot_amount) || 0,
      otManual: salForm.ot_manual || hasPolicyOt,
      leaveDeduction: Number(salForm.leave_deduction) || 0,
      leaveDeductionManual: salForm.leave_deduction_manual,
      otherAllowances: Number(salForm.other_allowances) || 0,
      otherDeductions: Number(salForm.other_deductions) || 0,
      bonus: Number(salForm.bonus) || 0,
      advanceAmount: Number(salForm.advance_amount) || 0,
      deductions: Number(salForm.deductions) || 0,
      manualAdjustment: Number(salForm.manual_adjustment) || 0,
      paidAmount: salPaidLinked ? 0 : Number(salForm.amount) || 0,
    });
  }, [salForm, salPreview, employees, defaultSchedule, salPaidLinked]);

  // Keep Paid Amount synced with Net Payable while linked (default on new salary)
  const effectivePaidAmount = salPaidLinked ? salaryCalc.netSalary : Number(salForm.amount) || 0;
  const effectiveRemaining = Math.max(0, Math.round((salaryCalc.netSalary - effectivePaidAmount) * 100) / 100);
  const effectiveSalStatus =
    salaryCalc.netSalary <= 0 || effectivePaidAmount >= salaryCalc.netSalary
      ? 'Paid'
      : effectivePaidAmount > 0
      ? 'Partially Paid'
      : 'Pending';

  async function handleSaveSalary(e: FormEvent) {
    e.preventDefault();
    setSavingSal(true);
    try {
      const policyLateOverride =
        !salForm.late_deduction_manual && salForm.late_deduction_mode !== 'per_minute';
      const policyOtOverride =
        !salForm.ot_manual && Number(salForm.holiday_ot_amount || 0) > 0;
      const payload = {
        employee_id: Number(salForm.employee_id),
        month_key: salForm.month_key,
        month_label: salForm.month_label.trim() || monthKeyToLabel(salForm.month_key),
        salary_type: salForm.salary_type,
        working_days: Math.max(1, Math.min(31, Math.floor(Number(salForm.working_days) || 26))),
        base_salary: Number(salForm.base_salary) || 0,
        present_days: Number(salForm.present_days) || 0,
        absent_days: Number(salForm.absent_days) || 0,
        half_days: Number(salForm.half_days) || 0,
        paid_leave_days: Number(salForm.paid_leave_days) || 0,
        unpaid_leave_days: Number(salForm.unpaid_leave_days) || 0,
        holiday_days: Number(salForm.holiday_days) || 0,
        late_minutes: Math.max(0, Math.round(Number(salForm.late_minutes) || 0)),
        late_days: Math.max(0, Math.round(Number(salForm.late_days) || 0)),
        late_deduction_mode: salForm.late_deduction_mode || 'per_minute',
        late_deduction_rate: salForm.late_deduction_rate.trim() !== '' ? Number(salForm.late_deduction_rate) : salaryCalc.lateDeductionRate,
        late_deduction: salForm.late_deduction_manual || policyLateOverride ? Number(salForm.late_deduction) || 0 : salaryCalc.autoLateDeduction,
        late_deduction_manual: salForm.late_deduction_manual || policyLateOverride,
        ot_hours: Math.max(0, Number(salForm.ot_hours) || 0),
        ot_rate: salForm.ot_rate.trim() !== '' ? Number(salForm.ot_rate) : salaryCalc.otRate,
        ot_amount: salForm.ot_manual || policyOtOverride ? Number(salForm.ot_amount) || 0 : salaryCalc.autoOtAmount,
        ot_manual: salForm.ot_manual || policyOtOverride,
        normal_ot_hours: Number(salForm.normal_ot_hours) || Number(salForm.ot_hours) || 0,
        normal_ot_rate: Number(salForm.normal_ot_rate) || salaryCalc.otRate,
        normal_ot_amount: Number(salForm.normal_ot_amount) || salaryCalc.otAmount,
        holiday_ot_hours: Number(salForm.holiday_ot_hours) || 0,
        holiday_ot_rate: Number(salForm.holiday_ot_rate) || 0,
        holiday_ot_amount: Number(salForm.holiday_ot_amount) || 0,
        leave_deduction: salForm.leave_deduction_manual ? Number(salForm.leave_deduction) || 0 : salaryCalc.autoLeaveDeduction,
        leave_deduction_manual: salForm.leave_deduction_manual,
        other_allowances: Number(salForm.other_allowances) || 0,
        other_deductions: Number(salForm.other_deductions) || 0,
        advance_amount: Number(salForm.advance_amount) || 0,
        deductions: Number(salForm.deductions) || 0,
        bonus: Number(salForm.bonus) || 0,
        manual_adjustment: Number(salForm.manual_adjustment) || 0,
        adjustment_reason: salForm.adjustment_reason.trim(),
        recalculate_from_attendance: false,
        use_advanced_formula: true,
        amount: effectivePaidAmount,
        payment_date: salForm.payment_date,
        payment_method: salForm.payment_method,
        notes: salForm.notes.trim(),
      };
      if (editingSal) {
        await apiFetch(`/api/salaries/${editingSal.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        onToast('Salary updated and adjustment history recorded.', 'success');
      } else {
        await apiFetch('/api/salaries', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onToast('Salary generated and saved.', 'success');
      }
      setSalOpen(false);
      setEditingSal(null);
      await load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save salary', 'error');
    } finally {
      setSavingSal(false);
    }
  }

  const methodNames = methods.length > 0 ? methods.map((m) => m.name) : ['Bank Transfer', 'Cash', 'JazzCash', 'Easypaisa', 'Cheque'];

  const lateHistoryDialog = (
    <Dialog
      open={lateHistOpen}
      onClose={() => setLateHistOpen(false)}
      title={lateHistData ? `Late Coming Deduction History — ${lateHistData.employee.full_name}` : 'Late Coming Deduction History'}
      description={lateHistData ? `${lateHistData.employee.employee_code} · ${lateHistData.employee.designation}` : undefined}
      maxWidthClass="max-w-3xl"
    >
      {lateHistLoading ? (
        <div className="py-10 text-center text-[13px] text-slate-500">Loading late coming history...</div>
      ) : lateHistData ? (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-3 text-center">
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200">
              <div className="text-[11px] font-medium text-amber-800">Total Late Days</div>
              <div className="font-mono text-[18px] font-bold text-amber-900 mt-0.5">{lateHistData.totals.total_late_days}</div>
            </div>
            <div className="p-3 rounded-xl bg-orange-50 border border-orange-200">
              <div className="text-[11px] font-medium text-orange-800">Total Late Minutes</div>
              <div className="font-mono text-[18px] font-bold text-orange-900 mt-0.5">{lateHistData.totals.total_late_minutes} min</div>
            </div>
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200">
              <div className="text-[11px] font-medium text-rose-800">Total Late Deducted</div>
              <div className="font-mono text-[18px] font-bold text-rose-900 mt-0.5">{formatCurrency(lateHistData.totals.total_late_deduction, currency)}</div>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-[12.5px] font-semibold text-slate-800">Monthly Salary Late Deductions ({lateHistData.salary_late_history.length})</div>
            <div className="border border-slate-200 rounded-xl overflow-hidden overflow-x-auto max-h-[220px] overflow-y-auto">
              <table className="w-full text-left border-collapse text-[12.5px]">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold sticky top-0">
                  <tr>
                    <th className="py-2 px-3">Month</th>
                    <th className="py-2 px-3 text-right">Late Mins</th>
                    <th className="py-2 px-3 text-right">Rate / Min</th>
                    <th className="py-2 px-3 text-right">Deduction</th>
                    <th className="py-2 px-3">Mode</th>
                    <th className="py-2 px-3">Payment Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {lateHistData.salary_late_history.length === 0 ? (
                    <tr><td colSpan={6} className="py-5 px-3 text-center text-slate-500">No late deductions recorded on salary slips yet.</td></tr>
                  ) : (
                    lateHistData.salary_late_history.map((row) => (
                      <tr key={row.salary_id} className="hover:bg-slate-50">
                        <td className="py-2 px-3 font-medium text-slate-900 whitespace-nowrap">{row.month_label}</td>
                        <td className="py-2 px-3 text-right font-mono">{row.late_minutes} min</td>
                        <td className="py-2 px-3 text-right font-mono text-slate-600">{Number(row.late_deduction_rate || 0).toFixed(2)}</td>
                        <td className="py-2 px-3 text-right font-mono font-semibold text-rose-700">−{formatCurrency(row.late_deduction, currency)}</td>
                        <td className="py-2 px-3">
                          <span className={`text-[11px] font-semibold ${row.late_deduction_manual ? 'text-amber-700' : 'text-slate-600'}`}>
                            {row.late_deduction_manual ? 'Manual Override' : 'Auto'}
                          </span>
                        </td>
                        <td className="py-2 px-3 font-mono text-slate-600 whitespace-nowrap">{formatDisplayDate(row.payment_date, dateFormat)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-[12.5px] font-semibold text-slate-800">Daily Late Attendance Log ({lateHistData.late_records.length})</div>
            <div className="border border-slate-200 rounded-xl overflow-hidden overflow-x-auto max-h-[240px] overflow-y-auto">
              <table className="w-full text-left border-collapse text-[12.5px]">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold sticky top-0">
                  <tr>
                    <th className="py-2 px-3">Date</th>
                    <th className="py-2 px-3">Check-In</th>
                    <th className="py-2 px-3">Check-Out</th>
                    <th className="py-2 px-3 text-right">Late Minutes</th>
                    <th className="py-2 px-3">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {lateHistData.late_records.length === 0 ? (
                    <tr><td colSpan={5} className="py-5 px-3 text-center text-slate-500">No late arrivals recorded in attendance.</td></tr>
                  ) : (
                    lateHistData.late_records.map((rec, idx) => (
                      <tr key={rec.id ?? idx} className="hover:bg-slate-50">
                        <td className="py-2 px-3 font-mono whitespace-nowrap">{formatDisplayDate(rec.attendance_date, dateFormat)}</td>
                        <td className="py-2 px-3 font-mono whitespace-nowrap text-amber-800 font-medium">{formatTime12Hour(rec.check_in)}</td>
                        <td className="py-2 px-3 font-mono whitespace-nowrap text-slate-600">{formatTime12Hour(rec.check_out)}</td>
                        <td className="py-2 px-3 text-right font-mono font-semibold text-rose-700">{rec.late_minutes} min</td>
                        <td className="py-2 px-3 text-slate-600">{rec.notes || '—'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="flex justify-end pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setLateHistOpen(false)}
              className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      ) : null}
    </Dialog>
  );

  async function handleGenerateBulkPayroll(e: FormEvent) {
    e.preventDefault();
    setGeneratingBulkPayroll(true);
    try {
      const res = await apiFetch<{ created: number; skipped: number }>('/api/payroll/generate-bulk', {
        method: 'POST',
        body: JSON.stringify({
          month_key: bulkPayrollMonth,
          employee_ids: bulkPayrollEmpIds.length > 0 ? bulkPayrollEmpIds : undefined,
          payment_date: bulkPayrollDate,
          payment_method: bulkPayrollMethod,
          auto_mark_unpaid: true,
        }),
      });
      onToast(`Generated ${res.created} draft salary record(s) (${res.skipped} skipped).`, 'success');
      setBulkPayrollOpen(false);
      await loadSalaries();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to generate monthly payroll', 'error');
    } finally {
      setGeneratingBulkPayroll(false);
    }
  }

  async function handleSalaryWorkflow(id: number, action: 'approve' | 'finalize' | 'lock') {
    try {
      await apiFetch(`/api/salaries/${id}/${action}`, { method: 'POST', body: JSON.stringify({}) });
      onToast(action === 'finalize' ? 'Salary finalized & locked.' : `Salary ${action}d.`, 'success');
      await loadSalaries();
    } catch (err) {
      onToast(err instanceof Error ? err.message : `Failed to ${action} salary`, 'error');
    }
  }

  async function handleUnlockSalaryRecord(e: FormEvent) {
    e.preventDefault();
    if (!unlockSalTarget) return;
    try {
      await apiFetch(`/api/salaries/${unlockSalTarget.id}/unlock`, {
        method: 'POST',
        body: JSON.stringify({ reason: unlockSalReason }),
      });
      onToast('Salary unlocked.', 'success');
      setUnlockSalTarget(null);
      setUnlockSalReason('');
      await loadSalaries();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to unlock salary', 'error');
    }
  }

  async function handleDeleteSalaryRecord() {
    if (!salDeleteTarget) return;
    try {
      await apiFetch(`/api/salaries/${salDeleteTarget.id}`, { method: 'DELETE' });
      onToast('Salary record deleted.', 'success');
      setSalDeleteTarget(null);
      await loadSalaries();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete salary', 'error');
    }
  }

  if (mode === 'employees' && profileEmp) {
    return (
      <EmployeeProfilePanel
        employee={profileEmp}
        settings={settings as CompanySettings}
        canManageEmployees={canManageEmployees}
        canManageAttendance={canManageAttendance}
        canManageLeaves={canManageLeaves}
        canManageOvertime={canManageOvertime}
        canViewSalaries={canViewSalaries}
        canEditSalaries={canEditSalaries}
        canApproveSalaries={canApproveSalaries}
        onBack={() => {
          setProfileEmp(null);
          void load();
        }}
        onEmployeeUpdated={(updated) => {
          setProfileEmp(updated);
          setEmployees((prev) => prev.map((e) => (e.id === updated.id ? updated : e)));
        }}
        onPrintSalarySlip={(sal) => printDocument({ kind: 'salary-slip', salary: sal, settings })}
        onToast={onToast}
      />
    );
  }

  if (mode === 'salaries') {
    if (!canViewSalaries) {
      return (
        <div className="max-w-[1440px] mx-auto bg-white border border-slate-200 rounded-xl p-10 text-center">
          <Wallet className="w-8 h-8 text-slate-400 mx-auto mb-2" />
          <h2 className="text-[18px] font-semibold text-slate-900">Restricted Payroll Access</h2>
          <p className="text-[13.5px] text-slate-500 mt-1">Only authorized Administrators and Accountants can access Salary Management.</p>
        </div>
      );
    }
    const salNetTotal = salaries.reduce((sum, r) => sum + Number(r.net_salary ?? (Number(r.amount || 0) + Number(r.remaining_salary || 0))), 0);
    const salPaidTotal = salaries.reduce((sum, r) => sum + Number(r.amount || 0), 0);
    const salRemTotal = salaries.reduce((sum, r) => sum + Number(r.remaining_salary || 0), 0);
    const salLateTotal = salaries.reduce((sum, r) => sum + Number(r.late_deduction || 0), 0);
    const salOtTotal = salaries.reduce((sum, r) => sum + Number(r.ot_amount || 0), 0);
    const salLeaveDedTotal = salaries.reduce((sum, r) => sum + Number(r.leave_deduction || 0), 0);
    return (
      <div className="space-y-5 max-w-[1440px] mx-auto">
        <div className={salOpen ? 'hidden' : 'space-y-5'}>
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h2 className="text-[22px] font-bold text-[#1E293B] tracking-tight">Salary Management</h2>
            <p className="text-[13.5px] text-slate-500 mt-0.5">
              {salaries.length} records · OT: <span className="font-mono font-semibold text-[#1D4ED8]">{formatCurrency(salOtTotal, currency)}</span> · Late/Leave Ded: <span className="font-mono font-semibold text-rose-700">{formatCurrency(salLateTotal + salLeaveDedTotal, currency)}</span> · Net: <span className="font-mono font-semibold text-slate-900">{formatCurrency(salNetTotal, currency)}</span> · Paid: <span className="font-mono font-semibold text-emerald-700">{formatCurrency(salPaidTotal, currency)}</span> · Remaining: <span className="font-mono font-semibold text-amber-700">{formatCurrency(salRemTotal, currency)}</span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (salaries.length === 0) {
                  onToast(EMPTY_FILTER_MESSAGE, 'error');
                  return;
                }
                printDocument({
                  kind: 'salaries-report',
                  salaries,
                  settings,
                  statusFilter: salPayStatus,
                  fromDate: salFromDate,
                  toDate: salToDate,
                });
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer"
            >
              <Printer className="w-4 h-4" /> Print
            </button>
            <button
              type="button"
              onClick={() => {
                if (salaries.length === 0) {
                  onToast(EMPTY_FILTER_MESSAGE, 'error');
                  return;
                }
                exportSalariesReportPDF(salaries, settings, {
                  statusFilter: salPayStatus,
                  fromDate: salFromDate,
                  toDate: salToDate,
                });
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer"
            >
              <Download className="w-4 h-4" /> PDF Report
            </button>
            {canEditSalaries && (
              <button
                type="button"
                onClick={() => {
                  setBulkPayrollEmpIds(employees.filter((e) => e.is_active !== 0).map((e) => e.id));
                  setBulkPayrollOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 border border-blue-200 bg-blue-50 hover:bg-blue-100 text-[#1D4ED8] text-[13px] font-semibold rounded-lg cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" /> Monthly Payroll
              </button>
            )}
            {canEditSalaries && (
              <button type="button" onClick={openNewSalary} className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-semibold rounded-lg cursor-pointer w-fit">
                <Plus className="w-4 h-4" /> Generate Salary
              </button>
            )}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-3.5 flex flex-col xl:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={salSearch}
              onChange={(e) => setSalSearch(e.target.value)}
              placeholder="Search employee name, code, designation, or month..."
              className="w-full pl-9 pr-3 py-2 text-[13.5px] bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter salaries by payment status"
              value={salPayStatus}
              onChange={(e) => setSalPayStatus(e.target.value)}
              className="px-3 py-2 text-[13px] bg-white border border-slate-200 rounded-lg"
            >
              {PAYMENT_STATUS_FILTER_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
            <input type="date" aria-label="From date" value={salFromDate} onChange={(e) => setSalFromDate(e.target.value)} className="px-2.5 py-2 text-[13px] border border-slate-200 rounded-lg" />
            <input type="date" aria-label="To date" value={salToDate} onChange={(e) => setSalToDate(e.target.value)} className="px-2.5 py-2 text-[13px] border border-slate-200 rounded-lg" />
            {(salSearch || salPayStatus !== 'all' || salFromDate || salToDate) && (
              <button
                type="button"
                onClick={() => {
                  setSalSearch('');
                  setSalPayStatus('all');
                  setSalFromDate('');
                  setSalToDate('');
                }}
                className="px-2.5 py-2 text-[12.5px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        <BulkActionBar
          selectedCount={salSelection.selectedCount}
          totalFilteredCount={salaries.length}
          itemLabel="salary record(s)"
          onSelectAllFiltered={() => salSelection.selectAll(allSalaryIds)}
          onClear={salSelection.clear}
          onBulkEdit={() => setBulkSalEditOpen(true)}
          onExportSelected={handleExportSelectedSalaries}
          onBulkDelete={() => setBulkSalDeleteOpen(true)}
        />

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto erp-scroll">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11.5px] font-semibold text-slate-600">
                <th className="py-2 pl-3 pr-1 w-9">
                  <BulkCheckbox
                    checked={salSelection.pageAllSelected(pageSalaryIds)}
                    indeterminate={salSelection.pageSomeSelected(pageSalaryIds)}
                    onChange={() => salSelection.togglePage(pageSalaryIds)}
                    ariaLabel="Select all salary records on this page"
                  />
                </th>
                <th className="py-2 px-2 erp-sticky-left">Employee</th>
                <th className="py-2 px-2">Month / Type</th>
                <th className="py-2 px-2 text-right">Basic</th>
                <th className="py-2 px-2 text-right">OT</th>
                <th className="py-2 px-2 text-right">Late Ded.</th>
                <th className="py-2 px-2 text-right">Leave Ded.</th>
                <th className="py-2 px-2 text-right">Other (+/−)</th>
                <th className="py-2 px-2 text-right">Net Salary</th>
                <th className="py-2 px-2 text-right">Paid / Bal.</th>
                <th className="py-2 px-2">Status</th>
                <th className="py-2 px-2.5 text-right erp-sticky-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-[12.5px]">
              {salaries.length === 0 ? (
                <tr>
                  <td colSpan={12} className="py-10 px-5 text-center text-slate-500">
                    {EMPTY_FILTER_MESSAGE}
                  </td>
                </tr>
              ) : salariesPager.pageItems.map((s) => {
                const netSal = Number(s.net_salary ?? (Number(s.amount || 0) + Number(s.remaining_salary || 0)));
                const otherNet =
                  Number(s.other_allowances || 0) +
                  Number(s.bonus || 0) +
                  Number(s.manual_adjustment || 0) -
                  Number(s.other_deductions || 0) -
                  Number(s.deductions || 0) -
                  Number(s.advance_amount || 0);
                return (
                <tr
                  key={s.id}
                  className={`hover:bg-slate-50 ${salSelection.isSelected(s.id) ? 'bg-blue-50/60 dark:bg-blue-500/10' : ''}`}
                >
                  <td className="py-3 pl-4 pr-2 w-10">
                    <BulkCheckbox
                      checked={salSelection.isSelected(s.id)}
                      onChange={() => salSelection.toggleOne(s.id)}
                      ariaLabel={`Select salary record ${s.employee_name} ${s.month_label}`}
                    />
                  </td>
                  <td className="py-2.5 px-2 erp-sticky-left max-w-[190px]">
                    <div className="flex items-center gap-2 min-w-0">
                      <EmployeeAvatar name={s.employee_name} photoDataUrl={s.employee_photo_data_url} size="xs" />
                      <div className="min-w-0">
                        <div className="font-medium text-slate-900 truncate">{s.employee_name}</div>
                        <div className="text-[10.5px] text-slate-500 truncate">{s.designation}</div>
                      </div>
                    </div>
                  </td>
                  <td className="py-3 px-3 whitespace-nowrap">
                    <div className="font-medium text-slate-800">{s.month_label}</div>
                    <div className="text-[11px] text-[#1D4ED8] font-medium">{s.salary_type || 'Monthly'}</div>
                  </td>
                  <td className="py-3 px-3 text-right font-mono whitespace-nowrap">{formatCurrency(s.base_salary || s.amount, currency)}</td>
                  <td className="py-3 px-3 text-right font-mono whitespace-nowrap">
                    {Number(s.ot_amount || 0) > 0 || Number(s.ot_hours || 0) > 0 ? (
                      <div>
                        <div className="text-emerald-700 font-semibold">+{formatCurrency(s.ot_amount || 0, currency)}</div>
                        <div className="text-[10.5px] text-slate-500">
                          {Number(s.ot_hours || 0)}h{s.ot_manual ? ' (Man.)' : ''}
                        </div>
                      </div>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="py-3 px-3 text-right font-mono whitespace-nowrap">
                    {Number(s.late_deduction || 0) > 0 || Number(s.late_minutes || 0) > 0 ? (
                      <div>
                        <div className="text-rose-700 font-semibold">−{formatCurrency(s.late_deduction || 0, currency)}</div>
                        <div className="text-[10.5px] text-slate-500">
                          {Number(s.late_minutes || 0)}m{s.late_deduction_manual ? ' (Man.)' : ''}
                        </div>
                      </div>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="py-3 px-3 text-right font-mono whitespace-nowrap">
                    {Number(s.leave_deduction || 0) > 0 || Number(s.unpaid_leave_days || 0) > 0 || Number(s.paid_leave_days || 0) > 0 ? (
                      <div>
                        <div className={Number(s.leave_deduction || 0) > 0 ? 'text-rose-700 font-semibold' : 'text-slate-500'}>
                          {Number(s.leave_deduction || 0) > 0 ? `−${formatCurrency(s.leave_deduction || 0, currency)}` : 'PKR 0'}
                        </div>
                        <div className="text-[10.5px] text-slate-500">
                          {Number(s.paid_leave_days || 0)}P / {Number(s.unpaid_leave_days || 0)}U
                        </div>
                      </div>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className={`py-3 px-3 text-right font-mono whitespace-nowrap font-medium ${otherNet > 0 ? 'text-emerald-700' : otherNet < 0 ? 'text-rose-700' : 'text-slate-400'}`}>
                    {Math.abs(otherNet) < 0.01 ? '—' : `${otherNet > 0 ? '+' : '−'}${formatCurrency(Math.abs(otherNet), currency)}`}
                  </td>
                  <td className="py-3 px-3 text-right font-mono font-bold text-[#172554] whitespace-nowrap">
                    {formatCurrency(netSal, currency)}
                  </td>
                  <td className="py-3 px-3 text-right font-mono whitespace-nowrap text-[12px]">
                    <div className="text-emerald-700 font-semibold">{formatCurrency(s.amount, currency)}</div>
                    <div className="text-amber-700">Bal: {formatCurrency(s.remaining_salary || 0, currency)}</div>
                  </td>
                  <td className="py-3 px-3">
                    <div className="space-y-1">
                      <StatusText status={s.status} />
                      <div className={`inline-flex items-center gap-1 text-[10.5px] font-medium px-1.5 py-0.5 rounded ${
                        Number(s.is_locked || 0) === 1
                          ? 'bg-slate-800 text-white'
                          : s.approval_status === 'Approved'
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-amber-50 text-amber-700'
                      }`}>
                        {Number(s.is_locked || 0) === 1 && <Lock className="w-2.5 h-2.5" />}
                        {s.approval_status || 'Draft'}{Number(s.is_locked || 0) === 1 ? ' · Locked' : ''}
                      </div>
                    </div>
                  </td>
                  <td className="py-2.5 px-2 text-right whitespace-nowrap erp-sticky-right">
                    <div className="inline-flex items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => void openSalaryDetails(s)}
                        title="View Salary Details, Late & Adjustment History"
                        aria-label={`View details for ${s.employee_name}`}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                      {canEditSalaries && Number(s.is_locked || 0) !== 1 && (
                        <button
                          type="button"
                          onClick={() => openEditSalary(s)}
                          title="Edit Salary & Manual Override"
                          aria-label={`Edit salary for ${s.employee_name}`}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {canApproveSalaries && Number(s.is_locked || 0) !== 1 && s.approval_status !== 'Approved' && (
                        <button
                          type="button"
                          onClick={() => void handleSalaryWorkflow(s.id, 'approve')}
                          title="Approve Salary"
                          className="p-1.5 rounded-lg text-emerald-700 hover:bg-emerald-50 cursor-pointer"
                        >
                          <ShieldCheck className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {canApproveSalaries && Number(s.is_locked || 0) !== 1 && (
                        <button
                          type="button"
                          onClick={() => void handleSalaryWorkflow(s.id, 'finalize')}
                          title="Finalize & Lock Salary"
                          className="p-1.5 rounded-lg text-slate-700 hover:bg-slate-100 cursor-pointer"
                        >
                          <Lock className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {canApproveSalaries && Number(s.is_locked || 0) === 1 && (
                        <button
                          type="button"
                          onClick={() => { setUnlockSalTarget(s); setUnlockSalReason(''); }}
                          title="Unlock Salary"
                          className="p-1.5 rounded-lg text-amber-700 hover:bg-amber-50 cursor-pointer"
                        >
                          <Unlock className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => printDocument({ kind: 'salary-slip', salary: s, settings })}
                        title="Print Salary Slip"
                        aria-label={`Print slip for ${s.employee_name}`}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                      >
                        <Printer className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => exportSalarySlipPDF(s, settings)}
                        title="Download Salary Slip PDF"
                        aria-label={`Download PDF slip for ${s.employee_name}`}
                        className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                      {canEditSalaries && Number(s.is_locked || 0) !== 1 && (
                        <button
                          type="button"
                          onClick={() => setSalDeleteTarget(s)}
                          title="Delete Salary Record"
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-700 hover:bg-rose-50 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );})}
            </tbody>
          </table>
          </div>
          {salaries.length > 0 && (
            <Pagination
              page={salariesPager.page}
              pageSize={salariesPager.pageSize}
              totalItems={salariesPager.totalItems}
              totalPages={salariesPager.totalPages}
              onPageChange={salariesPager.setPage}
              onPageSizeChange={salariesPager.setPageSize}
              itemLabel="salary records"
            />
          )}
        </div>

        {/* Salary Details & Adjustment History Dialog */}
        <Dialog
          open={salDetailsOpen}
          onClose={() => setSalDetailsOpen(false)}
          title={salDetailsData ? `Salary Details — ${salDetailsData.salary.employee_name} (${salDetailsData.salary.month_label})` : 'Salary Details'}
          description={salDetailsData ? `${salDetailsData.employee.employee_code} · ${salDetailsData.employee.designation} · ${salDetailsData.salary.salary_type || 'Monthly'}` : undefined}
          maxWidthClass="max-w-4xl"
        >
          {salDetailsLoading ? (
            <div className="py-10 text-center text-[13px] text-slate-500">Loading salary details and history...</div>
          ) : salDetailsData ? (() => {
            const s = salDetailsData.salary;
            const netSal = Number(s.net_salary ?? (Number(s.amount || 0) + Number(s.remaining_salary || 0)));
            const paidLeave = Number(s.paid_leave_days || 0);
            const unpaidLeave = Number(s.unpaid_leave_days || 0);
            const totalLeave = paidLeave + unpaidLeave;
            const absentHalf = Math.max(0, Math.round((Number(s.attendance_deduction || 0) - Number(s.late_deduction || 0) - Number(s.leave_deduction || 0)) * 100) / 100);
            return (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg border border-slate-200">
                    {([
                      ['breakdown', 'Salary Breakdown'],
                      ['late', `Late History (${salDetailsData.late_records.length})`],
                      ['history', `Adjustment History (${salDetailsData.adjustment_logs.length})`],
                    ] as const).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setSalDetailsTab(key)}
                        className={`px-3 py-1.5 text-[12.5px] font-semibold rounded-md cursor-pointer ${
                          salDetailsTab === key ? 'bg-white text-[#1D4ED8] shadow-xs' : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => void openEmployeeLateHistory(s.employee_id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 hover:bg-amber-100 rounded-lg cursor-pointer"
                  >
                    <Clock className="w-3.5 h-3.5" /> All-Months Late History
                  </button>
                </div>

                {salDetailsTab === 'breakdown' && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[12.5px]">
                      <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                        <div className="text-slate-500">Basic Salary</div>
                        <div className="font-mono font-bold text-slate-900 text-[15px] mt-0.5">{formatCurrency(s.base_salary || 0, currency)}</div>
                        <div className="text-[11px] text-slate-500 mt-0.5">Working Days: {s.working_days || 30}</div>
                      </div>
                      <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
                        <div className="text-emerald-800">Overtime (OT) Payment</div>
                        <div className="font-mono font-bold text-emerald-900 text-[15px] mt-0.5">+{formatCurrency(s.ot_amount || 0, currency)}</div>
                        <div className="text-[11px] text-emerald-700 mt-0.5">
                          {Number(s.ot_hours || 0)}h × {formatCurrency(s.ot_rate || 0, currency)}/hr{s.ot_manual ? ' · Manual' : ''}
                        </div>
                      </div>
                      <div className="p-3 rounded-xl bg-rose-50 border border-rose-200">
                        <div className="text-rose-800">Late Coming Deduction</div>
                        <div className="font-mono font-bold text-rose-900 text-[15px] mt-0.5">−{formatCurrency(s.late_deduction || 0, currency)}</div>
                        <div className="text-[11px] text-rose-700 mt-0.5">
                          {Number(s.late_minutes || 0)} min{s.late_deduction_manual ? ' · Manual' : ''}
                        </div>
                      </div>
                      <div className="p-3 rounded-xl bg-amber-50 border border-amber-200">
                        <div className="text-amber-800">Leave / Chutti Deduction</div>
                        <div className="font-mono font-bold text-amber-900 text-[15px] mt-0.5">−{formatCurrency(s.leave_deduction || 0, currency)}</div>
                        <div className="text-[11px] text-amber-700 mt-0.5">
                          {totalLeave} total ({paidLeave} Paid / {unpaidLeave} Unpaid){s.leave_deduction_manual ? ' · Manual' : ''}
                        </div>
                      </div>
                    </div>

                    <div className="border border-slate-200 rounded-xl overflow-hidden">
                      <table className="w-full text-left border-collapse text-[13px]">
                        <thead className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                          <tr>
                            <th className="py-2 px-4">Component</th>
                            <th className="py-2 px-4">Details</th>
                            <th className="py-2 px-4 text-right">Amount</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          <tr>
                            <td className="py-2 px-4 font-medium text-slate-900">Basic Salary</td>
                            <td className="py-2 px-4 text-slate-500">{s.salary_type || 'Monthly'} · {s.working_days || 30} working days</td>
                            <td className="py-2 px-4 text-right font-mono font-semibold">{formatCurrency(s.base_salary || 0, currency)}</td>
                          </tr>
                          <tr>
                            <td className="py-2 px-4 font-medium text-emerald-800">+ Overtime Payment</td>
                            <td className="py-2 px-4 text-slate-500">{Number(s.ot_hours || 0)} hrs × {formatCurrency(s.ot_rate || 0, currency)}/hr {s.ot_manual ? '(Manual Override)' : '(Auto)'}</td>
                            <td className="py-2 px-4 text-right font-mono text-emerald-700">+{formatCurrency(s.ot_amount || 0, currency)}</td>
                          </tr>
                          <tr>
                            <td className="py-2 px-4 font-medium text-emerald-800">+ Other Allowances</td>
                            <td className="py-2 px-4 text-slate-500">Additional allowances{Number(s.bonus || 0) > 0 ? ` · Bonus: ${formatCurrency(s.bonus, currency)}` : ''}</td>
                            <td className="py-2 px-4 text-right font-mono text-emerald-700">+{formatCurrency(Number(s.other_allowances || 0) + Number(s.bonus || 0), currency)}</td>
                          </tr>
                          <tr>
                            <td className="py-2 px-4 font-medium text-rose-800">− Late Coming Deduction</td>
                            <td className="py-2 px-4 text-slate-500">{Number(s.late_minutes || 0)} late min {s.late_deduction_manual ? '(Manual Override)' : `(Rate: ${Number(s.late_deduction_rate || 0).toFixed(2)}/min)`}</td>
                            <td className="py-2 px-4 text-right font-mono text-rose-700">−{formatCurrency(s.late_deduction || 0, currency)}</td>
                          </tr>
                          <tr>
                            <td className="py-2 px-4 font-medium text-rose-800">− Unpaid Leave Deduction</td>
                            <td className="py-2 px-4 text-slate-500">{paidLeave} Paid Leave (no ded.) · {unpaidLeave} Unpaid Leave {s.leave_deduction_manual ? '(Manual Override)' : '(Auto)'}</td>
                            <td className="py-2 px-4 text-right font-mono text-rose-700">−{formatCurrency(s.leave_deduction || 0, currency)}</td>
                          </tr>
                          {absentHalf > 0 && (
                            <tr>
                              <td className="py-2 px-4 font-medium text-rose-800">− Absent / Half Day Deduction</td>
                              <td className="py-2 px-4 text-slate-500">{Number(s.absent_days || 0)} Absent · {Number(s.half_days || 0)} Half Day</td>
                              <td className="py-2 px-4 text-right font-mono text-rose-700">−{formatCurrency(absentHalf, currency)}</td>
                            </tr>
                          )}
                          <tr>
                            <td className="py-2 px-4 font-medium text-rose-800">− Other Deductions &amp; Advance</td>
                            <td className="py-2 px-4 text-slate-500">
                              Other: {formatCurrency(Number(s.other_deductions || 0) + Number(s.deductions || 0), currency)} · Advance: {formatCurrency(Number(s.advance_amount || 0), currency)}
                            </td>
                            <td className="py-2 px-4 text-right font-mono text-rose-700">
                              −{formatCurrency(Number(s.other_deductions || 0) + Number(s.deductions || 0) + Number(s.advance_amount || 0), currency)}
                            </td>
                          </tr>
                          {Number(s.manual_adjustment || 0) !== 0 && (
                            <tr>
                              <td className="py-2 px-4 font-medium text-slate-800">Manual Adjustment</td>
                              <td className="py-2 px-4 text-slate-500">{s.adjustment_reason || '—'}</td>
                              <td className={`py-2 px-4 text-right font-mono font-semibold ${Number(s.manual_adjustment) > 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                                {Number(s.manual_adjustment) > 0 ? '+' : '−'}{formatCurrency(Math.abs(Number(s.manual_adjustment)), currency)}
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200 flex items-center justify-between">
                        <span className="text-[12.5px] font-semibold text-[#172554]">Net Payable Salary</span>
                        <span className="font-mono text-[16px] font-bold text-[#1D4ED8]">{formatCurrency(netSal, currency)}</span>
                      </div>
                      <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-between">
                        <span className="text-[12.5px] font-semibold text-emerald-800">Paid Amount</span>
                        <span className="font-mono text-[16px] font-bold text-emerald-800">{formatCurrency(s.amount || 0, currency)}</span>
                      </div>
                      <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-between">
                        <span className="text-[12.5px] font-semibold text-amber-800">Remaining Salary</span>
                        <span className="font-mono text-[16px] font-bold text-amber-800">{formatCurrency(s.remaining_salary || 0, currency)}</span>
                      </div>
                    </div>

                    {s.notes && (
                      <div className="text-[12.5px] text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2">
                        <span className="font-semibold text-slate-700">Notes: </span>{s.notes}
                      </div>
                    )}
                  </div>
                )}

                {salDetailsTab === 'late' && (
                  <div className="space-y-3">
                    <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
                      <div>
                        <span className="font-semibold text-amber-900">Salary Late Deduction ({s.month_label}): </span>
                        <span className="font-mono text-rose-700 font-bold">−{formatCurrency(s.late_deduction || 0, currency)}</span>
                        <span className="text-amber-800 ml-2">({Number(s.late_minutes || 0)} min · {s.late_deduction_manual ? 'Manual Override' : 'Auto Calculated'})</span>
                      </div>
                    </div>
                    <div className="border border-slate-200 rounded-xl overflow-hidden overflow-x-auto max-h-[300px] overflow-y-auto">
                      <table className="w-full text-left border-collapse text-[12.5px]">
                        <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold sticky top-0">
                          <tr>
                            <th className="py-2 px-3">Date</th>
                            <th className="py-2 px-3">Check-In</th>
                            <th className="py-2 px-3">Check-Out</th>
                            <th className="py-2 px-3 text-right">Late Minutes</th>
                            <th className="py-2 px-3">Notes</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {salDetailsData.late_records.length === 0 ? (
                            <tr><td colSpan={5} className="py-6 text-center text-slate-500">No late arrival days recorded in attendance for {s.month_label}.</td></tr>
                          ) : (
                            salDetailsData.late_records.map((rec, idx) => (
                              <tr key={rec.id ?? idx} className="hover:bg-slate-50">
                                <td className="py-2 px-3 font-mono whitespace-nowrap">{formatDisplayDate(rec.attendance_date, dateFormat)}</td>
                                <td className="py-2 px-3 font-mono text-amber-800 font-medium whitespace-nowrap">{formatTime12Hour(rec.check_in)}</td>
                                <td className="py-2 px-3 font-mono text-slate-600 whitespace-nowrap">{formatTime12Hour(rec.check_out)}</td>
                                <td className="py-2 px-3 text-right font-mono font-semibold text-rose-700">{rec.late_minutes} min</td>
                                <td className="py-2 px-3 text-slate-600">{rec.notes || '—'}</td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {salDetailsTab === 'history' && (
                  <div className="space-y-2 max-h-[360px] overflow-y-auto">
                    {salDetailsData.adjustment_logs.length === 0 ? (
                      <div className="py-8 text-center text-[13px] text-slate-500 border border-slate-200 rounded-xl">
                        No adjustment history logged for this salary record yet.
                      </div>
                    ) : (
                      salDetailsData.adjustment_logs.map((log) => (
                        <div key={log.id} className="p-3.5 rounded-xl border border-slate-200 bg-white space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                            <div className="flex items-center gap-2">
                              <span className={`px-2 py-0.5 rounded font-semibold text-[11px] ${
                                log.action === 'CREATE'
                                  ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                  : log.action.includes('OVERRIDE')
                                    ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                    : 'bg-blue-50 text-[#1D4ED8] border border-blue-200'
                              }`}>
                                {log.action}
                              </span>
                              <span className="font-semibold text-slate-800">{log.edited_by}</span>
                            </div>
                            <span className="font-mono text-slate-500">{log.edited_at}</span>
                          </div>
                          {log.reason && (
                            <div className="text-[12.5px] text-slate-700">
                              <span className="font-medium text-slate-500">Reason: </span>{log.reason}
                            </div>
                          )}
                          {log.changes && log.changes.length > 0 && (
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1 border-t border-slate-100 text-[12px]">
                              {log.changes.map((ch, idx) => (
                                <div key={`${ch.field}-${idx}`} className="flex items-center justify-between gap-2 px-2.5 py-1 rounded bg-slate-50">
                                  <span className="text-slate-600">{ch.label}</span>
                                  <span className="font-mono text-[11.5px]">
                                    <span className="text-slate-400">{String(ch.previous)}</span>
                                    <span className="mx-1 text-slate-400">→</span>
                                    <span className="font-semibold text-slate-900">{String(ch.next)}</span>
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                )}

                <div className="flex flex-wrap justify-end gap-2 pt-3 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => {
                      const target = salDetailsData.salary;
                      setSalDetailsOpen(false);
                      openEditSalary(target);
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 rounded-lg cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" /> Edit Salary
                  </button>
                  <button
                    type="button"
                    onClick={() => printDocument({ kind: 'salary-slip', salary: salDetailsData.salary, settings })}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 rounded-lg cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" /> Print Slip
                  </button>
                  <button
                    type="button"
                    onClick={() => exportSalarySlipPDF(salDetailsData.salary, settings)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 rounded-lg cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" /> PDF Slip
                  </button>
                  <button
                    type="button"
                    onClick={() => setSalDetailsOpen(false)}
                    className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>
            );
          })() : null}
        </Dialog>

        {lateHistoryDialog}
        </div>

        <FullPageForm
          open={salOpen}
          onClose={() => { setSalOpen(false); setEditingSal(null); }}
          title={editingSal ? `Edit Salary — ${editingSal.employee_name || ''} (${editingSal.month_label})` : 'Record Salary'}
          description="Deductions and additions are applied automatically from your saved Settings and Attendance. Click Edit on any line to change it."
          backLabel="Back to Salaries"
          submitLabel={editingSal ? 'Save Changes' : 'Save Salary'}
          saving={savingSal}
          onSubmit={handleSaveSalary}
          maxWidthClass="max-w-3xl"
        >
          {(() => {
            const selectedEmp = employees.find((x) => String(x.id) === salForm.employee_id);
            const lateModeLabel =
              salForm.late_deduction_mode === 'per_hour'
                ? 'Per Hour'
                : salForm.late_deduction_mode === 'repeated_late'
                ? 'Repeated Late'
                : salForm.late_deduction_mode === 'none'
                ? 'Disabled'
                : 'Per Minute';
            const totalAdditions = salaryCalc.otAmount + salaryCalc.bonus + salaryCalc.otherAllowances + (salaryCalc.manualAdjustment > 0 ? salaryCalc.manualAdjustment : 0);
            const totalDeductions =
              salaryCalc.lateDeduction +
              salaryCalc.leaveDeduction +
              salaryCalc.absentHalfDeduction +
              salaryCalc.advanceAmount +
              salaryCalc.otherDeductions +
              salaryCalc.deductions +
              (salaryCalc.manualAdjustment < 0 ? Math.abs(salaryCalc.manualAdjustment) : 0);
            const isRowOpen = (key: string) => salShowAllEdit || Boolean(salEditRows[key]);
            const toggleRow = (key: string) => setSalEditRows((prev) => ({ ...prev, [key]: !prev[key] }));
            const policyObj = salPreview?.resolved_policy as { isCustomPolicy?: boolean } | undefined;

            return (
              <div className="space-y-4">
                {/* Step 1: Select Employee & Month */}
                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                    <div className="sm:col-span-6">
                      <label className="block text-[12.5px] font-semibold text-slate-700 mb-1">Employee *</label>
                      <SearchableSelect
                        required
                        disabled={Boolean(editingSal)}
                        value={salForm.employee_id}
                        onChange={(id) => {
                          const emp = employees.find((x) => String(x.id) === id);
                          setSalAutoSyncKey('');
                          setSalEditRows({});
                          setSalPaidLinked(true);
                          setSalForm({
                            ...salForm,
                            employee_id: id,
                            salary_type: (emp?.salary_type || 'Monthly') as 'Monthly' | 'Daily' | 'Hourly' | 'Contract',
                            base_salary: String(emp?.monthly_salary || 0),
                            late_deduction_manual: false,
                            ot_manual: false,
                            leave_deduction_manual: false,
                            late_deduction_rate: '',
                            ot_rate: '',
                            bonus: '0',
                            other_allowances: '0',
                            other_deductions: '0',
                            advance_amount: '0',
                            manual_adjustment: '0',
                            amount: String(emp?.monthly_salary || 0),
                          });
                        }}
                        ariaLabel="Employee"
                        placeholder={employees.length === 0 ? 'No employees yet' : 'Select employee'}
                        searchPlaceholder="Search name, ID, phone..."
                        emptyMessage="No employees found"
                        options={employees.map((e) => ({
                          value: String(e.id),
                          label: `${e.employee_code} — ${e.full_name}`,
                          sublabel: [e.designation, e.salary_type || 'Monthly'].filter(Boolean).join(' · ') || undefined,
                          keywords: `${e.employee_code} ${e.full_name} ${e.designation || ''} ${e.phone || ''}`,
                        }))}
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block text-[12.5px] font-semibold text-slate-700 mb-1">Month *</label>
                      <input
                        required
                        type="month"
                        disabled={Boolean(editingSal)}
                        value={salForm.month_key}
                        onChange={(e) => {
                          const mk = e.target.value;
                          if (!mk) return;
                          setSalAutoSyncKey('');
                          setSalEditRows({});
                          setSalPaidLinked(true);
                          setSalForm({ ...salForm, month_key: mk, month_label: monthKeyToLabel(mk) });
                        }}
                        className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg disabled:bg-slate-100 disabled:text-slate-600"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block text-[12.5px] font-semibold text-slate-700 mb-1">
                        {salForm.salary_type === 'Daily' ? 'Daily Rate' : salForm.salary_type === 'Hourly' ? 'Hourly Rate' : 'Basic Salary'} ({currency})
                      </label>
                      <input
                        required
                        type="number"
                        min={0}
                        step="0.01"
                        value={salForm.base_salary}
                        onChange={(e) => setSalForm({ ...salForm, base_salary: e.target.value })}
                        className="w-full px-3 py-2 text-[13px] font-mono font-semibold border border-slate-300 rounded-lg"
                      />
                    </div>
                  </div>

                  {/* Auto-Applied Settings & Attendance Strip */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-slate-100">
                    <div className="flex flex-wrap items-center gap-2 text-[12px]">
                      {selectedEmp && (
                        <EmployeeAvatar name={selectedEmp.full_name} photoDataUrl={selectedEmp.photo_data_url} size="xs" />
                      )}
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold">
                        <CalendarCheck2 className="w-3.5 h-3.5" />
                        {loadingSalPreview ? 'Calculating...' : 'Auto from Settings & Attendance'}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-medium">
                        {policyObj?.isCustomPolicy ? 'Individual Rules' : 'Company Defaults'}
                      </span>
                      <span className="text-slate-500">
                        {salForm.working_days}d · Late: {lateModeLabel}
                      </span>
                      {salPreview && (
                        <span className="text-slate-600 font-mono text-[11.5px]">
                          P:{salPreview.summary.presentDays} · A:{salPreview.summary.absentDays} · H:{salPreview.summary.halfDays} · Late:{salPreview.summary.totalLateMinutes || 0}m · OT:{salForm.ot_hours}h
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={!salForm.employee_id || loadingSalPreview}
                      onClick={() => void handleSyncFromAttendance()}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] font-semibold bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 rounded-lg cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${loadingSalPreview ? 'animate-spin' : ''}`} />
                      Re-sync Auto
                    </button>
                  </div>
                </div>

                {/* Step 2: Clean Auto-Calculated Salary Receipt */}
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-[14px] font-bold text-[#1E293B]">Salary Breakdown</h3>
                      <p className="text-[11.5px] text-slate-500">
                        Review the automatic figures below. Click Edit next to any line if you want to adjust it.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSalShowAllEdit((v) => !v)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-semibold rounded-lg border border-blue-200 bg-blue-50 text-[#1D4ED8] hover:bg-blue-100 cursor-pointer shrink-0"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      {salShowAllEdit ? 'Done Editing' : 'Edit All'}
                    </button>
                  </div>

                  <div className="divide-y divide-slate-100 text-[13px]">
                    {/* Basic Salary */}
                    <div className="px-4 py-3 flex items-center justify-between bg-slate-50/40">
                      <div>
                        <div className="font-semibold text-slate-900">
                          {salForm.salary_type === 'Daily' ? 'Earned Wages' : 'Basic Salary'}
                        </div>
                        <div className="text-[11.5px] text-slate-500">
                          Daily {formatCurrency(salaryCalc.dailySalary, currency)} · Hourly {formatCurrency(salaryCalc.hourlyRate, currency)}
                        </div>
                      </div>
                      <div className="font-mono font-bold text-[14.5px] text-slate-900">
                        {formatCurrency(salForm.salary_type === 'Daily' ? salaryCalc.earnedPayable : Number(salForm.base_salary) || 0, currency)}
                      </div>
                    </div>

                    {/* ADDITIONS */}
                    <div className="px-4 py-2 bg-emerald-50/50 text-[11px] font-bold uppercase tracking-wider text-emerald-800 flex items-center justify-between">
                      <span>Additions (+)</span>
                      <span className="font-mono">+{formatCurrency(totalAdditions, currency)}</span>
                    </div>

                    {/* Overtime Row */}
                    <div className="px-4 py-2.5 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-medium text-slate-800 flex items-center gap-1.5">
                            Overtime (OT)
                            {salForm.ot_manual && <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">Edited</span>}
                          </div>
                          <div className="text-[11.5px] text-slate-500">
                            {Number(salForm.holiday_ot_hours || 0) > 0
                              ? `Normal ${salForm.normal_ot_hours}h + Holiday ${salForm.holiday_ot_hours}h`
                              : `${salForm.ot_hours || 0} hr(s) · Auto from approved OT / attendance`}
                          </div>
                        </div>
                        <div className="flex items-center gap-2.5 shrink-0">
                          <span className="font-mono font-semibold text-emerald-700">+{formatCurrency(salaryCalc.otAmount, currency)}</span>
                          <button type="button" onClick={() => toggleRow('ot')} className="p-1.5 rounded-lg text-slate-400 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer" title="Edit Overtime">
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      {isRowOpen('ot') && (
                        <div className="grid grid-cols-3 gap-2 pt-1.5 pl-2 border-l-2 border-emerald-200">
                          <div>
                            <label className="block text-[11px] text-slate-500 mb-0.5">OT Hours</label>
                            <input type="number" min={0} step="0.25" value={salForm.ot_hours} onChange={(e) => setSalForm({ ...salForm, ot_hours: e.target.value, ot_manual: false })} className="w-full px-2.5 py-1.5 text-[12.5px] font-mono border border-slate-300 rounded-lg" />
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-500 mb-0.5">Rate / Hr</label>
                            <input type="number" min={0} step="0.01" value={salForm.ot_rate} onChange={(e) => setSalForm({ ...salForm, ot_rate: e.target.value, ot_manual: false })} className="w-full px-2.5 py-1.5 text-[12.5px] font-mono border border-slate-300 rounded-lg" />
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-500 mb-0.5">Final OT Amount</label>
                            <input type="number" min={0} step="0.01" value={salForm.ot_manual ? salForm.ot_amount : String(salaryCalc.otAmount)} onChange={(e) => setSalForm({ ...salForm, ot_manual: true, ot_amount: e.target.value })} className="w-full px-2.5 py-1.5 text-[12.5px] font-mono font-semibold border border-emerald-300 rounded-lg" />
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Bonus Row */}
                    <div className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-medium text-slate-800">Bonus</div>
                        <div className="text-[11.5px] text-slate-500">
                          {Number(salPreview?.defaults?.bonus || 0) > 0 ? `Default from Settings: ${formatCurrency(Number(salPreview?.defaults?.bonus || 0), currency)}` : 'Optional bonus'}
                        </div>
                      </div>
                      <div className="flex items-center gap-2.5">
                        {isRowOpen('bonus') ? (
                          <input type="number" min={0} step="0.01" value={salForm.bonus} onChange={(e) => setSalForm({ ...salForm, bonus: e.target.value })} className="w-32 px-2.5 py-1.5 text-[13px] font-mono text-right border border-emerald-300 rounded-lg" />
                        ) : (
                          <span className="font-mono font-semibold text-emerald-700">+{formatCurrency(salaryCalc.bonus, currency)}</span>
                        )}
                        <button type="button" onClick={() => toggleRow('bonus')} className="p-1.5 rounded-lg text-slate-400 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer" title="Edit Bonus">
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Other Allowances Row */}
                    <div className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-medium text-slate-800">Other Allowances</div>
                        <div className="text-[11.5px] text-slate-500">Conveyance, food, or special allowance</div>
                      </div>
                      <div className="flex items-center gap-2.5">
                        {isRowOpen('allow') ? (
                          <input type="number" min={0} step="0.01" value={salForm.other_allowances} onChange={(e) => setSalForm({ ...salForm, other_allowances: e.target.value })} className="w-32 px-2.5 py-1.5 text-[13px] font-mono text-right border border-emerald-300 rounded-lg" />
                        ) : (
                          <span className="font-mono font-semibold text-emerald-700">+{formatCurrency(salaryCalc.otherAllowances, currency)}</span>
                        )}
                        <button type="button" onClick={() => toggleRow('allow')} className="p-1.5 rounded-lg text-slate-400 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer" title="Edit Allowances">
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* DEDUCTIONS */}
                    <div className="px-4 py-2 bg-rose-50/50 text-[11px] font-bold uppercase tracking-wider text-rose-800 flex items-center justify-between">
                      <span>Deductions (−)</span>
                      <span className="font-mono">−{formatCurrency(totalDeductions, currency)}</span>
                    </div>

                    {/* Late Coming Row */}
                    <div className="px-4 py-2.5 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-medium text-slate-800 flex items-center gap-1.5">
                            Late Coming Deduction
                            {salForm.late_deduction_manual && <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">Edited</span>}
                          </div>
                          <div className="text-[11.5px] text-slate-500">
                            {salForm.late_minutes || 0} min ({salForm.late_days || 0} day(s)) · Rule: {lateModeLabel}
                          </div>
                        </div>
                        <div className="flex items-center gap-2.5 shrink-0">
                          <span className="font-mono font-semibold text-rose-700">−{formatCurrency(salaryCalc.lateDeduction, currency)}</span>
                          <button type="button" onClick={() => toggleRow('late')} className="p-1.5 rounded-lg text-slate-400 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer" title="Edit Late Deduction">
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      {isRowOpen('late') && (
                        <div className="grid grid-cols-3 gap-2 pt-1.5 pl-2 border-l-2 border-rose-200">
                          <div>
                            <label className="block text-[11px] text-slate-500 mb-0.5">Late Minutes</label>
                            <input type="number" min={0} step={1} value={salForm.late_minutes} onChange={(e) => setSalForm({ ...salForm, late_minutes: e.target.value, late_deduction_manual: false })} className="w-full px-2.5 py-1.5 text-[12.5px] font-mono border border-slate-300 rounded-lg" />
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-500 mb-0.5">Rate / Min</label>
                            <input type="number" min={0} step="0.01" value={salForm.late_deduction_rate} onChange={(e) => setSalForm({ ...salForm, late_deduction_rate: e.target.value, late_deduction_manual: false })} className="w-full px-2.5 py-1.5 text-[12.5px] font-mono border border-slate-300 rounded-lg" />
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-500 mb-0.5">Final Deduction</label>
                            <input type="number" min={0} step="0.01" value={salForm.late_deduction_manual ? salForm.late_deduction : String(salaryCalc.lateDeduction)} onChange={(e) => setSalForm({ ...salForm, late_deduction_manual: true, late_deduction: e.target.value })} className="w-full px-2.5 py-1.5 text-[12.5px] font-mono font-semibold border border-rose-300 rounded-lg" />
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Unpaid Leave Row */}
                    <div className="px-4 py-2.5 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-medium text-slate-800 flex items-center gap-1.5">
                            Unpaid Leave Deduction
                            {salForm.leave_deduction_manual && <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">Edited</span>}
                          </div>
                          <div className="text-[11.5px] text-slate-500">
                            {salForm.unpaid_leave_days || 0} unpaid · {salForm.paid_leave_days || 0} paid (0 deduction)
                          </div>
                        </div>
                        <div className="flex items-center gap-2.5 shrink-0">
                          <span className="font-mono font-semibold text-rose-700">−{formatCurrency(salaryCalc.leaveDeduction, currency)}</span>
                          <button type="button" onClick={() => toggleRow('leave')} className="p-1.5 rounded-lg text-slate-400 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer" title="Edit Leave Deduction">
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      {isRowOpen('leave') && (
                        <div className="grid grid-cols-3 gap-2 pt-1.5 pl-2 border-l-2 border-rose-200">
                          <div>
                            <label className="block text-[11px] text-slate-500 mb-0.5">Paid Leave Days</label>
                            <input type="number" min={0} max={31} step="0.5" value={salForm.paid_leave_days} onChange={(e) => setSalForm({ ...salForm, paid_leave_days: e.target.value })} className="w-full px-2.5 py-1.5 text-[12.5px] font-mono border border-slate-300 rounded-lg" />
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-500 mb-0.5">Unpaid Leave Days</label>
                            <input type="number" min={0} max={31} step="0.5" value={salForm.unpaid_leave_days} onChange={(e) => setSalForm({ ...salForm, unpaid_leave_days: e.target.value, leave_deduction_manual: false })} className="w-full px-2.5 py-1.5 text-[12.5px] font-mono border border-slate-300 rounded-lg" />
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-500 mb-0.5">Final Deduction</label>
                            <input type="number" min={0} step="0.01" value={salForm.leave_deduction_manual ? salForm.leave_deduction : String(salaryCalc.leaveDeduction)} onChange={(e) => setSalForm({ ...salForm, leave_deduction_manual: true, leave_deduction: e.target.value })} className="w-full px-2.5 py-1.5 text-[12.5px] font-mono font-semibold border border-rose-300 rounded-lg" />
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Absent / Half-Day Row (shown when > 0 or editing all) */}
                    {(salaryCalc.absentHalfDeduction > 0 || Number(salForm.absent_days) > 0 || Number(salForm.half_days) > 0 || salShowAllEdit) && (
                      <div className="px-4 py-2.5 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <div className="font-medium text-slate-800">Absent / Half-Day Deduction</div>
                            <div className="text-[11.5px] text-slate-500">
                              {salForm.absent_days || 0} absent · {salForm.half_days || 0} half day(s)
                            </div>
                          </div>
                          <div className="flex items-center gap-2.5">
                            <span className="font-mono font-semibold text-rose-700">−{formatCurrency(salaryCalc.absentHalfDeduction, currency)}</span>
                            <button type="button" onClick={() => toggleRow('absent')} className="p-1.5 rounded-lg text-slate-400 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer" title="Edit Absent / Half Days">
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                        {isRowOpen('absent') && (
                          <div className="grid grid-cols-2 gap-2 pt-1.5 pl-2 border-l-2 border-rose-200">
                            <div>
                              <label className="block text-[11px] text-slate-500 mb-0.5">Absent Days</label>
                              <input type="number" min={0} max={31} step="0.5" value={salForm.absent_days} onChange={(e) => setSalForm({ ...salForm, absent_days: e.target.value })} className="w-full px-2.5 py-1.5 text-[12.5px] font-mono border border-slate-300 rounded-lg" />
                            </div>
                            <div>
                              <label className="block text-[11px] text-slate-500 mb-0.5">Half Days</label>
                              <input type="number" min={0} max={31} step="0.5" value={salForm.half_days} onChange={(e) => setSalForm({ ...salForm, half_days: e.target.value })} className="w-full px-2.5 py-1.5 text-[12.5px] font-mono border border-slate-300 rounded-lg" />
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Advance Salary Row */}
                    <div className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-medium text-slate-800">Advance Salary</div>
                        <div className="text-[11.5px] text-slate-500">
                          {Number(salPreview?.pending_advances_total || 0) > 0
                            ? `Auto-pulled pending advance (${formatCurrency(Number(salPreview?.pending_advances_total || 0), currency)})`
                            : 'Salary advance to deduct this month'}
                        </div>
                      </div>
                      <div className="flex items-center gap-2.5">
                        {isRowOpen('advance') ? (
                          <input type="number" min={0} step="0.01" value={salForm.advance_amount} onChange={(e) => setSalForm({ ...salForm, advance_amount: e.target.value })} className="w-32 px-2.5 py-1.5 text-[13px] font-mono text-right border border-rose-300 rounded-lg" />
                        ) : (
                          <span className="font-mono font-semibold text-rose-700">−{formatCurrency(salaryCalc.advanceAmount, currency)}</span>
                        )}
                        <button type="button" onClick={() => toggleRow('advance')} className="p-1.5 rounded-lg text-slate-400 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer" title="Edit Advance">
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Other Deductions Row */}
                    <div className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-medium text-slate-800">Other Deductions</div>
                        <div className="text-[11.5px] text-slate-500">
                          {Number(salPreview?.defaults?.otherDeductions || 0) > 0
                            ? `Default from Settings: ${formatCurrency(Number(salPreview?.defaults?.otherDeductions || 0), currency)}`
                            : 'Any other authorized deduction'}
                        </div>
                      </div>
                      <div className="flex items-center gap-2.5">
                        {isRowOpen('otherDed') ? (
                          <input type="number" min={0} step="0.01" value={salForm.other_deductions} onChange={(e) => setSalForm({ ...salForm, other_deductions: e.target.value })} className="w-32 px-2.5 py-1.5 text-[13px] font-mono text-right border border-rose-300 rounded-lg" />
                        ) : (
                          <span className="font-mono font-semibold text-rose-700">−{formatCurrency(salaryCalc.otherDeductions, currency)}</span>
                        )}
                        <button type="button" onClick={() => toggleRow('otherDed')} className="p-1.5 rounded-lg text-slate-400 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer" title="Edit Other Deductions">
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Optional Manual Adjustment Row */}
                    {isRowOpen('adj') || Number(salForm.manual_adjustment || 0) !== 0 ? (
                      <div className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 bg-slate-50/60">
                        <div>
                          <div className="font-medium text-slate-800">Manual Adjustment (+/−)</div>
                          <div className="text-[11.5px] text-slate-500">Use negative (−) to deduct, positive (+) to add</div>
                        </div>
                        <div className="flex items-center gap-2.5">
                          <input type="number" step="0.01" value={salForm.manual_adjustment} onChange={(e) => setSalForm({ ...salForm, manual_adjustment: e.target.value })} className="w-32 px-2.5 py-1.5 text-[13px] font-mono text-right border border-slate-300 rounded-lg" />
                          <button type="button" onClick={() => toggleRow('adj')} className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer" title="Toggle">
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ) : null}

                    {/* NET PAYABLE BAR */}
                    <div className="px-4 py-3.5 bg-[#1B365D] text-white flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-[11.5px] uppercase tracking-wider text-blue-200 font-semibold">Net Payable Salary</div>
                        <div className="text-[12px] text-blue-100/90 mt-0.5">
                          Additions +{formatCurrency(totalAdditions, currency)} · Deductions −{formatCurrency(totalDeductions, currency)}
                        </div>
                      </div>
                      <div className="text-[22px] font-bold font-mono">{formatCurrency(salaryCalc.netSalary, currency)}</div>
                    </div>
                  </div>
                </div>

                {/* Step 3: Payment Details */}
                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="block text-[12.5px] font-semibold text-slate-700">Paid Amount ({currency}) *</label>
                        {!salPaidLinked && (
                          <button
                            type="button"
                            onClick={() => {
                              setSalPaidLinked(true);
                              setSalForm({ ...salForm, amount: String(salaryCalc.netSalary) });
                            }}
                            className="text-[11px] font-semibold text-[#1D4ED8] hover:underline cursor-pointer"
                          >
                            Use Full Net
                          </button>
                        )}
                      </div>
                      <input
                        required
                        type="number"
                        min={0}
                        step="0.01"
                        value={salPaidLinked ? String(salaryCalc.netSalary) : salForm.amount}
                        onChange={(e) => {
                          setSalPaidLinked(false);
                          setSalForm({ ...salForm, amount: e.target.value });
                        }}
                        className="w-full px-3 py-2 text-[13.5px] font-mono font-semibold border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-[12.5px] font-semibold text-slate-700 mb-1">Payment Method</label>
                      <SearchableSelect
                        value={salForm.payment_method}
                        onChange={(val) => setSalForm({ ...salForm, payment_method: val })}
                        ariaLabel="Salary payment method"
                        placeholder="Select method"
                        searchPlaceholder="Search methods..."
                        options={methodNames.map((m) => ({ value: m, label: m }))}
                      />
                    </div>
                    <div>
                      <label className="block text-[12.5px] font-semibold text-slate-700 mb-1">Payment Date *</label>
                      <input required type="date" value={salForm.payment_date} onChange={(e) => setSalForm({ ...salForm, payment_date: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-[12.5px]">
                    <div className="flex items-center gap-3 font-mono">
                      <span className="text-emerald-700">Paid: <strong>{formatCurrency(effectivePaidAmount, currency)}</strong></span>
                      <span className="text-amber-700">Remaining: <strong>{formatCurrency(effectiveRemaining, currency)}</strong></span>
                      <StatusText status={effectiveSalStatus} />
                    </div>
                    {!isRowOpen('adj') && Number(salForm.manual_adjustment || 0) === 0 && (
                      <button
                        type="button"
                        onClick={() => toggleRow('adj')}
                        className="text-[12px] font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                      >
                        + Add Manual Adjustment
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <input
                      type="text"
                      value={salForm.adjustment_reason}
                      onChange={(e) => setSalForm({ ...salForm, adjustment_reason: e.target.value })}
                      placeholder="Edit reason (optional — logged in history)"
                      className="w-full px-3 py-2 text-[12.5px] border border-slate-200 rounded-lg bg-slate-50 focus:bg-white"
                    />
                    <input
                      type="text"
                      value={salForm.notes}
                      onChange={(e) => setSalForm({ ...salForm, notes: e.target.value })}
                      placeholder="Notes (optional)"
                      className="w-full px-3 py-2 text-[12.5px] border border-slate-200 rounded-lg bg-slate-50 focus:bg-white"
                    />
                  </div>
                </div>
              </div>
            );
          })()}
        </FullPageForm>

        <Dialog open={bulkPayrollOpen} onClose={() => setBulkPayrollOpen(false)} title="Generate Monthly Payroll">
          <form onSubmit={handleGenerateBulkPayroll} className="space-y-4">
            <p className="text-[13px] text-slate-600">
              Calculates basic salary, approved normal &amp; holiday overtime, late deductions, unpaid/half-day leave deductions, bonuses, and approved advances using each employee&apos;s active policy. Existing records for the selected month are safely skipped.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[12px] font-medium text-slate-700 mb-1">Payroll Month</label>
                <input
                  type="month"
                  required
                  value={bulkPayrollMonth}
                  onChange={(e) => setBulkPayrollMonth(e.target.value)}
                  className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium text-slate-700 mb-1">Payment Date</label>
                <input
                  type="date"
                  required
                  value={bulkPayrollDate}
                  onChange={(e) => setBulkPayrollDate(e.target.value)}
                  className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium text-slate-700 mb-1">Payment Method</label>
                <select
                  value={bulkPayrollMethod}
                  onChange={(e) => setBulkPayrollMethod(e.target.value)}
                  className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg bg-white"
                >
                  <option value="Bank Transfer">Bank Transfer</option>
                  <option value="Cash">Cash</option>
                  <option value="Cheque">Cheque</option>
                </select>
              </div>
            </div>
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[12.5px] font-medium text-slate-700">
                  Employees ({bulkPayrollEmpIds.length} selected)
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setBulkPayrollEmpIds(
                      bulkPayrollEmpIds.length > 0 ? [] : employees.filter((e) => e.is_active !== 0).map((e) => e.id)
                    )
                  }
                  className="text-[12px] text-[#1D4ED8] font-medium cursor-pointer"
                >
                  {bulkPayrollEmpIds.length > 0 ? 'Clear all' : 'Select all active'}
                </button>
              </div>
              <div className="max-h-48 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                {employees.filter((e) => e.is_active !== 0).map((emp) => {
                  const checked = bulkPayrollEmpIds.includes(emp.id);
                  return (
                    <label key={emp.id} className="flex items-center gap-2.5 px-3 py-2 text-[13px] cursor-pointer hover:bg-slate-50">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setBulkPayrollEmpIds((prev) =>
                            checked ? prev.filter((id) => id !== emp.id) : [...prev, emp.id]
                          )
                        }
                        className="accent-[#1D4ED8]"
                      />
                      <span className="font-medium text-slate-800">{emp.full_name}</span>
                      <span className="text-[11.5px] text-slate-500 font-mono">({emp.employee_code} · {emp.salary_type})</span>
                    </label>
                  );
                })}
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setBulkPayrollOpen(false)} className="px-4 py-2 rounded-lg border border-slate-300 text-[13px] cursor-pointer">
                Cancel
              </button>
              <button
                type="submit"
                disabled={generatingBulkPayroll}
                className="px-4 py-2 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-semibold cursor-pointer"
              >
                {generatingBulkPayroll ? 'Generating...' : 'Generate Draft Payroll'}
              </button>
            </div>
          </form>
        </Dialog>

        <Dialog open={Boolean(unlockSalTarget)} onClose={() => setUnlockSalTarget(null)} title="Unlock Finalized Salary">
          <form onSubmit={handleUnlockSalaryRecord} className="space-y-4">
            <p className="text-[13px] text-slate-600">
              Provide a reason to unlock <strong>{unlockSalTarget?.employee_name} ({unlockSalTarget?.month_label})</strong>. This action is logged in the audit trail.
            </p>
            <input
              type="text"
              required
              placeholder="Reason for unlocking..."
              value={unlockSalReason}
              onChange={(e) => setUnlockSalReason(e.target.value)}
              className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setUnlockSalTarget(null)} className="px-4 py-2 rounded-lg border border-slate-300 text-[13px] cursor-pointer">Cancel</button>
              <button type="submit" className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[13px] font-semibold cursor-pointer">Unlock Salary</button>
            </div>
          </form>
        </Dialog>

        <ConfirmDialog
          open={Boolean(salDeleteTarget)}
          onClose={() => setSalDeleteTarget(null)}
          onConfirm={() => void handleDeleteSalaryRecord()}
          title="Delete Salary Record?"
          message={`Delete salary record for ${salDeleteTarget?.employee_name || ''} (${salDeleteTarget?.month_label || ''})?`}
          confirmLabel="Delete"
        />
      </div>
    );
  }

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      <div className={empOpen ? 'hidden' : 'space-y-5'}>
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-[22px] font-bold text-[#1E293B] tracking-tight">Employees</h2>
          <p className="text-[13.5px] text-slate-500 mt-0.5">{employees.length} press operators, designers &amp; office staff</p>
        </div>
        <button type="button" onClick={openAddEmp} className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#1D4ED8] text-white text-[13px] font-semibold rounded-lg cursor-pointer w-fit">
          <Plus className="w-4 h-4" /> Add Employee
        </button>
      </div>

      {/* Easy Employee Tabs: All Employees | Aaj ka Hisab | Employee Ledger */}
      <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 border border-slate-200 rounded-xl">
        <button
          type="button"
          onClick={() => setEmpSubTab('list')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-[13px] font-semibold cursor-pointer transition-colors ${
            empSubTab === 'list' ? 'bg-white text-[#172554] shadow-sm' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <UserCheck className="w-4 h-4" /> All Employees
        </button>
        <button
          type="button"
          onClick={() => setEmpSubTab('daily-hisab')}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-[13px] font-semibold cursor-pointer transition-colors ${
            empSubTab === 'daily-hisab' ? 'bg-white text-[#1D4ED8] shadow-sm' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <CalendarCheck2 className="w-4 h-4" /> Aaj ka Hisab (Daily)
        </button>
        <button
          type="button"
          onClick={() => {
            if (!ledgerEmp && employees.length > 0) setLedgerEmp(employees[0]);
            setEmpSubTab('ledger');
          }}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-[13px] font-semibold cursor-pointer transition-colors ${
            empSubTab === 'ledger' ? 'bg-white text-[#1D4ED8] shadow-sm' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <BookOpen className="w-4 h-4" /> Employee Ledger
        </button>
      </div>

      {empSubTab === 'daily-hisab' && (
        <DailyHisabPanel
          settings={settings}
          methods={methods}
          canEdit={canEditSalaries || canManageEmployees || canManageAttendance}
          onOpenEmployeeLedger={(empId) => {
            const found = employees.find((e) => e.id === empId);
            if (found) setLedgerEmp(found);
            setEmpSubTab('ledger');
          }}
          onToast={onToast}
        />
      )}

      {empSubTab === 'ledger' && (
        <EmployeeLedgerPanel
          employee={ledgerEmp || employees[0] || null}
          employees={employees}
          onSelectEmployee={(emp) => setLedgerEmp(emp)}
          settings={settings}
          methods={methods}
          canEdit={canEditSalaries || canManageEmployees || canManageAttendance}
          onToast={onToast}
        />
      )}

      <div className={empSubTab === 'list' ? 'space-y-5' : 'hidden'}>
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 flex flex-col xl:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by ID, name, designation, department, phone, email, or CNIC..."
            className="w-full pl-9 pr-3 py-2 text-[13.5px] bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter by department"
            value={empDeptFilter}
            onChange={(e) => setEmpDeptFilter(e.target.value)}
            className="px-3 py-2 text-[13px] bg-white border border-slate-200 rounded-lg"
          >
            <option value="all">All Departments</option>
            {empDepartments.map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
          <select
            aria-label="Filter by status"
            value={empStatusFilter}
            onChange={(e) => setEmpStatusFilter(e.target.value)}
            className="px-3 py-2 text-[13px] bg-white border border-slate-200 rounded-lg"
          >
            <option value="all">All Statuses</option>
            {EMPLOYMENT_STATUS_OPTIONS.map((st) => (
              <option key={st} value={st}>{st}</option>
            ))}
          </select>
          <select
            aria-label="Filter by salary type"
            value={empSalaryTypeFilter}
            onChange={(e) => setEmpSalaryTypeFilter(e.target.value)}
            className="px-3 py-2 text-[13px] bg-white border border-slate-200 rounded-lg"
          >
            <option value="all">All Salary Types</option>
            <option value="Monthly">Monthly</option>
            <option value="Daily">Daily</option>
            <option value="Hourly">Hourly</option>
            <option value="Contract">Contract</option>
          </select>
          {(search || empDeptFilter !== 'all' || empStatusFilter !== 'all' || empSalaryTypeFilter !== 'all') && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setEmpDeptFilter('all');
                setEmpStatusFilter('all');
                setEmpSalaryTypeFilter('all');
              }}
              className="px-2.5 py-2 text-[12.5px] font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg cursor-pointer"
            >
              Clear
            </button>
          )}
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
            <button
              type="button"
              onClick={() => setEmpViewMode('table')}
              aria-label="Table view"
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-[12px] font-semibold cursor-pointer ${
                empViewMode === 'table' ? 'bg-white text-[#1B365D] shadow-sm' : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <List className="w-3.5 h-3.5" />
              Table
            </button>
            <button
              type="button"
              onClick={() => setEmpViewMode('cards')}
              aria-label="Card view"
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-[12px] font-semibold cursor-pointer ${
                empViewMode === 'cards' ? 'bg-white text-[#1B365D] shadow-sm' : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              Cards
            </button>
          </div>
        </div>
      </div>

      <BulkActionBar
        selectedCount={empSelection.selectedCount}
        totalFilteredCount={filteredEmployees.length}
        itemLabel="employee(s)"
        onSelectAllFiltered={() => empSelection.selectAll(allEmployeeIds)}
        onClear={empSelection.clear}
        onBulkEdit={() => setBulkEmpEditOpen(true)}
        onExportSelected={handleExportSelectedEmployees}
        onBulkDelete={() => setBulkEmpDeleteOpen(true)}
      />

      {empViewMode === 'table' ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden overflow-x-auto erp-scroll">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                <th className="py-2.5 pl-4 pr-2 w-10">
                  <BulkCheckbox
                    checked={empSelection.pageAllSelected(pageEmployeeIds)}
                    indeterminate={empSelection.pageSomeSelected(pageEmployeeIds)}
                    onChange={() => empSelection.togglePage(pageEmployeeIds)}
                    ariaLabel="Select all employees on this page"
                  />
                </th>
                <th className="py-2.5 px-3 erp-sticky-left">Employee</th>
                <th className="py-2.5 px-3">ID</th>
                <th className="py-2.5 px-3">Designation</th>
                <th className="py-2.5 px-3">Department</th>
                <th className="py-2.5 px-3">Phone</th>
                <th className="py-2.5 px-3 text-right">Salary ({currency})</th>
                <th className="py-2.5 px-3">Status</th>
                <th className="py-2.5 px-4 text-right erp-sticky-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-[13px]">
              {filteredEmployees.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 px-5 text-center text-slate-500">
                    No employees found matching your search or filters.
                  </td>
                </tr>
              ) : employeesPager.pageItems.map((emp) => {
                const empStatus = emp.employment_status || (emp.is_active === 1 ? 'Active' : 'Inactive');
                return (
                <tr
                  key={emp.id}
                  className={`hover:bg-slate-50 ${empSelection.isSelected(emp.id) ? 'bg-blue-50/60 dark:bg-blue-500/10' : ''}`}
                >
                  <td className="py-3 pl-4 pr-2 w-10">
                    <BulkCheckbox
                      checked={empSelection.isSelected(emp.id)}
                      onChange={() => empSelection.toggleOne(emp.id)}
                      ariaLabel={`Select employee ${emp.full_name}`}
                    />
                  </td>
                  <td className="py-2.5 px-3 erp-sticky-left">
                    <button
                      type="button"
                      onClick={() => setProfileEmp(emp)}
                      className="flex items-center gap-2.5 text-left group cursor-pointer"
                    >
                      <EmployeeAvatar name={emp.full_name} photoDataUrl={emp.photo_data_url} size="sm" />
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 group-hover:text-[#1D4ED8] truncate">{emp.full_name}</div>
                        {emp.email && <div className="text-[11px] text-slate-500 truncate">{emp.email}</div>}
                      </div>
                    </button>
                  </td>
                  <td className="py-3 px-3 font-mono text-[12px] text-[#1D4ED8] whitespace-nowrap">{emp.employee_code}</td>
                  <td className="py-3 px-4 text-slate-700">{emp.designation}</td>
                  <td className="py-3 px-4 text-slate-600">{emp.department}</td>
                  <td className="py-3 px-4 font-mono text-[12px] whitespace-nowrap">{emp.phone || '—'}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums font-medium whitespace-nowrap">
                    {emp.salary_restricted ? (
                      <span className="text-slate-400 font-sans text-[12px]">Restricted</span>
                    ) : (
                      <>
                        {formatCurrency(emp.monthly_salary, currency)}
                        <span className="ml-1 text-[11px] font-sans text-slate-500">
                          /{emp.salary_type === 'Daily' ? 'day' : emp.salary_type === 'Hourly' ? 'hr' : emp.salary_type === 'Contract' ? 'contract' : 'mo'}
                        </span>
                      </>
                    )}
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap">
                    <span className={`inline-block text-[11.5px] font-semibold px-2.5 py-0.5 rounded border ${getEmploymentStatusClasses(empStatus)}`}>
                      {empStatus}
                    </span>
                  </td>
                  <td className="py-3 px-5 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setLedgerEmp(emp);
                          setEmpSubTab('ledger');
                        }}
                        title="Open Daily Salary Ledger (Hisab)"
                        aria-label={`Open ledger for ${emp.full_name}`}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[12px] font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 cursor-pointer"
                      >
                        <BookOpen className="w-3.5 h-3.5" />
                        <span className="hidden lg:inline">Ledger</span>
                      </button>
                      {(canEditSalaries || canManageEmployees) && (
                        <button
                          type="button"
                          onClick={() => setQuickCashEmp(emp)}
                          title="Give Cash Advance / Bonus / Katoti"
                          aria-label={`Give advance to ${emp.full_name}`}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[12px] font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 cursor-pointer"
                        >
                          <Banknote className="w-3.5 h-3.5" />
                          <span className="hidden lg:inline">Cash</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setProfileEmp(emp)}
                        title="View Full Employee Profile"
                        aria-label={`View profile for ${emp.full_name}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[12px] font-semibold text-[#1D4ED8] bg-blue-50 hover:bg-blue-100 cursor-pointer"
                      >
                        <UserCheck className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Profile</span>
                      </button>
                      {canViewSalaries && (
                        <button type="button" onClick={() => void openEmployeeLateHistory(emp.id)} title="Late Deduction History" aria-label={`Late deduction history for ${emp.full_name}`} className="p-1.5 rounded-lg text-slate-500 hover:text-amber-700 hover:bg-amber-50 cursor-pointer">
                          <Clock className="w-4 h-4" />
                        </button>
                      )}
                      {canOpenHistory && (
                        <button type="button" onClick={() => void openHistory(emp)} title="Quick Attendance Summary" aria-label={`Profile and attendance history for ${emp.full_name}`} className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer">
                          <History className="w-4 h-4" />
                        </button>
                      )}
                      <button type="button" onClick={() => openEditEmp(emp)} title="Edit Employee" aria-label={`Edit employee ${emp.full_name}`} className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer">
                        <Edit3 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {filteredEmployees.length === 0 ? (
            <div className="col-span-full bg-white border border-slate-200 rounded-xl py-12 px-5 text-center text-slate-500">
              No employees found matching your search or filters.
            </div>
          ) : employeesPager.pageItems.map((emp) => {
            const empStatus = emp.employment_status || (emp.is_active === 1 ? 'Active' : 'Inactive');
            return (
              <div
                key={emp.id}
                className={`bg-white border rounded-xl p-4 flex flex-col justify-between gap-3 transition hover:shadow-sm ${
                  empSelection.isSelected(emp.id) ? 'border-[#1D4ED8] ring-1 ring-[#1D4ED8]/30' : 'border-slate-200'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2 mb-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <EmployeeAvatar name={emp.full_name} photoDataUrl={emp.photo_data_url} size="lg" />
                      <div className="min-w-0">
                        <h3 className="text-[14.5px] font-bold text-slate-900 truncate">{emp.full_name}</h3>
                        <p className="font-mono text-[11.5px] text-[#1D4ED8]">{emp.employee_code}</p>
                      </div>
                    </div>
                    <BulkCheckbox
                      checked={empSelection.isSelected(emp.id)}
                      onChange={() => empSelection.toggleOne(emp.id)}
                      ariaLabel={`Select employee ${emp.full_name}`}
                    />
                  </div>
                  <div className="space-y-1.5 text-[12.5px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500">Designation</span>
                      <span className="font-medium text-slate-800 truncate">{emp.designation}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500">Department</span>
                      <span className="text-slate-700 truncate">{emp.department}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500">Phone</span>
                      <span className="font-mono text-[12px] text-slate-700">{emp.phone || '—'}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500">Salary</span>
                      <span className="font-mono font-semibold text-slate-900">
                        {emp.salary_restricted ? 'Restricted' : formatCurrency(emp.monthly_salary, currency)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <span className="text-slate-500">Status</span>
                      <span className={`inline-block text-[11px] font-semibold px-2 py-0.5 rounded border ${getEmploymentStatusClasses(empStatus)}`}>
                        {empStatus}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 pt-2.5 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => {
                      setLedgerEmp(emp);
                      setEmpSubTab('ledger');
                    }}
                    className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg text-[12px] font-semibold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 cursor-pointer"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    Ledger
                  </button>
                  {(canEditSalaries || canManageEmployees) && (
                    <button
                      type="button"
                      onClick={() => setQuickCashEmp(emp)}
                      className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg text-[12px] font-semibold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 cursor-pointer"
                    >
                      <Banknote className="w-3.5 h-3.5" />
                      Cash
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setProfileEmp(emp)}
                    className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg text-[12px] font-semibold text-white bg-[#1B365D] hover:bg-[#142a49] cursor-pointer"
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    Profile
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditEmp(emp)}
                    className="p-1.5 rounded-lg text-slate-600 border border-slate-200 hover:bg-slate-50 cursor-pointer"
                    title="Edit"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {filteredEmployees.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <Pagination
            page={employeesPager.page}
            totalPages={employeesPager.totalPages}
            pageSize={employeesPager.pageSize}
            totalItems={employeesPager.totalItems}
            onPageChange={employeesPager.setPage}
            onPageSizeChange={employeesPager.setPageSize}
            pageSizeOptions={[12, 24, 48]}
          />
        </div>
      )}

      </div>
      </div>

      {quickCashEmp && (
        <QuickLedgerEntryModal
          open={Boolean(quickCashEmp)}
          onClose={() => setQuickCashEmp(null)}
          employeeId={quickCashEmp.id}
          employeeName={quickCashEmp.full_name}
          initialType="Advance"
          methods={methods}
          currency={currency}
          onSaved={() => {
            void load();
          }}
          onToast={onToast}
        />
      )}

      <FullPageForm
        open={empOpen}
        onClose={() => setEmpOpen(false)}
        title={editingEmp ? `Edit ${editingEmp.full_name}` : 'Add Employee'}
        description="Manage employee profile picture, personal details, salary terms, and employment status."
        backLabel="Back to Employees"
        submitLabel={editingEmp ? 'Save Changes' : 'Save Employee'}
        onSubmit={handleSaveEmp}
        maxWidthClass="max-w-3xl"
      >
        <div className="space-y-4">
          {/* Photo Picker */}
          <div className="flex flex-wrap items-center gap-4 p-3.5 rounded-xl border border-slate-200 bg-slate-50/70">
            <EmployeeAvatar name={form.full_name || editingEmp?.full_name || 'EM'} photoDataUrl={empPhotoPreview} size="xl" />
            <div className="space-y-1.5">
              <div className="text-[13px] font-semibold text-slate-900">Profile Picture</div>
              <p className="text-[12px] text-slate-500">JPG, JPEG, PNG, or WEBP (max 5 MB).</p>
              <div className="flex items-center gap-2">
                <input
                  ref={empPhotoInputRef}
                  type="file"
                  accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                  onChange={(e) => void handleEmpPhotoSelect(e)}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => empPhotoInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-semibold rounded-lg bg-[#1B365D] text-white hover:bg-[#142a49] cursor-pointer"
                >
                  <Camera className="w-3.5 h-3.5" />
                  {empPhotoPreview ? 'Change Picture' : 'Upload Picture'}
                </button>
                {empPhotoPreview && (
                  <button
                    type="button"
                    onClick={() => {
                      setEmpPhotoPreview('');
                      setEmpPhotoAction('remove');
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] font-semibold rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Remove
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Full Name *</label>
              <input required type="text" value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">
                Employee ID {editingEmp ? '*' : '(optional — auto if blank)'}
              </label>
              <input
                type="text"
                required={Boolean(editingEmp)}
                value={form.employee_code}
                onChange={(e) => setForm({ ...form, employee_code: e.target.value })}
                placeholder="EMP-001"
                className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Father&apos;s Name</label>
              <input type="text" value={form.father_name} onChange={(e) => setForm({ ...form, father_name: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">CNIC Number</label>
              <input type="text" value={form.cnic} onChange={(e) => setForm({ ...form, cnic: e.target.value })} placeholder="XXXXX-XXXXXXX-X" className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Designation *</label>
              <input required type="text" value={form.designation} onChange={(e) => setForm({ ...form, designation: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Department</label>
              <input type="text" value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Phone</label>
              <input type="text" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Email Address</label>
              <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="name@company.com" className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Date of Birth</label>
              <input type="date" value={form.date_of_birth} onChange={(e) => setForm({ ...form, date_of_birth: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Emergency Contact</label>
              <input type="text" value={form.emergency_contact} onChange={(e) => setForm({ ...form, emergency_contact: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Salary ({currency}) *</label>
              <input required type="number" min={0} value={form.monthly_salary} onChange={(e) => setForm({ ...form, monthly_salary: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Salary Type</label>
              <SearchableSelect
                value={form.salary_type}
                onChange={(val) => setForm({ ...form, salary_type: val as 'Monthly' | 'Daily' | 'Hourly' | 'Contract' })}
                ariaLabel="Salary type"
                placeholder="Select salary type"
                searchPlaceholder="Search salary type..."
                options={[
                  { value: 'Monthly', label: 'Monthly' },
                  { value: 'Daily', label: 'Daily' },
                  { value: 'Hourly', label: 'Hourly' },
                  { value: 'Contract', label: 'Contract' },
                ]}
              />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Joining Date</label>
              <input type="date" value={form.joining_date} onChange={(e) => setForm({ ...form, joining_date: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Employment Status</label>
              <SearchableSelect
                value={form.employment_status}
                onChange={(val) =>
                  setForm({
                    ...form,
                    employment_status: val as EmploymentStatus,
                    is_active: val === 'Active' || val === 'On Leave' ? 1 : 0,
                  })
                }
                ariaLabel="Employment status"
                placeholder="Select status"
                searchPlaceholder="Search status..."
                options={EMPLOYMENT_STATUS_OPTIONS.map((st) => ({ value: st, label: st }))}
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Home Address</label>
              <input type="text" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Additional Notes</label>
              <input type="text" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>

            {/* Optional Custom Duty Schedule */}
            <div className="col-span-2 pt-3 mt-1 border-t border-slate-200 space-y-3">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.custom_schedule_enabled}
                  onChange={(e) => setForm({ ...form, custom_schedule_enabled: e.target.checked })}
                  className="mt-0.5 w-4 h-4 accent-[#1D4ED8]"
                />
                <div className="text-[12.5px]">
                  <span className="font-semibold text-slate-900 block">Override Duty Timings for this Employee</span>
                  <span className="text-slate-500">
                    Leave unchecked to use company defaults ({formatTime12Hour(defaultSchedule.officeStart)} – {formatTime12Hour(defaultSchedule.officeEnd)}, {defaultSchedule.graceMinutes}m grace, {defaultSchedule.standardHours}h).
                  </span>
                </div>
              </label>

              {form.custom_schedule_enabled && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded-lg bg-slate-50 border border-slate-200">
                  <div>
                    <label className="block text-[12px] font-medium text-slate-700 mb-1">Shift Start Time (AM/PM)</label>
                    <TimePicker12Hour
                      value={form.shift_start_time}
                      onChange={(val) => setForm({ ...form, shift_start_time: val || defaultSchedule.officeStart })}
                      ariaLabel="Employee custom start time"
                      defaultHour="09"
                      defaultMinute="00"
                      defaultPeriod="AM"
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] font-medium text-slate-700 mb-1">Shift End Time (AM/PM)</label>
                    <TimePicker12Hour
                      value={form.shift_end_time}
                      onChange={(val) => setForm({ ...form, shift_end_time: val || defaultSchedule.officeEnd })}
                      ariaLabel="Employee custom end time"
                      defaultHour="05"
                      defaultMinute="00"
                      defaultPeriod="PM"
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-2 sm:col-span-2">
                    <div>
                      <label className="block text-[12px] font-medium text-slate-700 mb-1">Break (min)</label>
                      <input type="number" min={0} max={480} value={form.break_duration_minutes} onChange={(e) => setForm({ ...form, break_duration_minutes: e.target.value })} className="w-full px-2.5 py-1.5 text-[13px] font-mono border border-slate-300 rounded-lg bg-white" />
                    </div>
                    <div>
                      <label className="block text-[12px] font-medium text-slate-700 mb-1">Grace (min)</label>
                      <input type="number" min={0} max={240} value={form.grace_period_minutes} onChange={(e) => setForm({ ...form, grace_period_minutes: e.target.value })} className="w-full px-2.5 py-1.5 text-[13px] font-mono border border-slate-300 rounded-lg bg-white" />
                    </div>
                    <div>
                      <label className="block text-[12px] font-medium text-slate-700 mb-1">Std Hours</label>
                      <input type="number" min={1} max={24} step={0.5} value={form.standard_working_hours} onChange={(e) => setForm({ ...form, standard_working_hours: e.target.value })} className="w-full px-2.5 py-1.5 text-[13px] font-mono border border-slate-300 rounded-lg bg-white" />
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </FullPageForm>

      <Dialog open={histOpen && Boolean(histData)} onClose={() => setHistOpen(false)} title={histData ? `${histData.employee.full_name} — Attendance & Profile History` : 'History'} maxWidthClass="max-w-3xl">
        {histData && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-[12.5px] p-3 rounded-lg bg-slate-50 border border-slate-200">
              <div><span className="text-slate-500 block">Designation</span><strong>{histData.employee.designation}</strong></div>
              <div><span className="text-slate-500 block">Department</span><strong>{histData.employee.department}</strong></div>
              <div><span className="text-slate-500 block">Joined</span><strong className="font-mono">{formatDisplayDate(histData.employee.joining_date, dateFormat)}</strong></div>
              <div>
                <span className="text-slate-500 block">Duty Schedule</span>
                {(() => {
                  const s = resolveEmployeeDutySchedule(histData.employee, defaultSchedule);
                  return (
                    <strong className="font-mono text-[11.5px] text-[#172554]">
                      {formatTime12Hour(s.officeStart)}–{formatTime12Hour(s.officeEnd)}
                      {s.isCustom && <span className="ml-1 text-[10px] font-sans text-[#1D4ED8]">(Custom)</span>}
                    </strong>
                  );
                })()}
              </div>
              <div>
                <span className="text-slate-500 block">{histData.employee.salary_type === 'Daily' ? 'Daily Wage' : 'Base Salary'}</span>
                <strong className="font-mono">{canViewSalaries ? formatCurrency(histData.employee.monthly_salary, currency) : 'Restricted'}</strong>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg border border-slate-200">
                <button
                  type="button"
                  onClick={() => setHistTab('attendance')}
                  className={`px-3 py-1.5 text-[12.5px] font-semibold rounded-md cursor-pointer ${
                    histTab === 'attendance' ? 'bg-white text-[#1D4ED8] shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Attendance History
                </button>
                {canViewSalaries && (
                  <button
                    type="button"
                    onClick={() => setHistTab('payroll')}
                    className={`px-3 py-1.5 text-[12.5px] font-semibold rounded-md cursor-pointer ${
                      histTab === 'payroll' ? 'bg-white text-[#1D4ED8] shadow-xs' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Payroll History ({histData.salaries.length})
                  </button>
                )}
              </div>

              {histTab === 'attendance' && (
                <div className="flex items-center gap-2">
                  <input
                    type="month"
                    aria-label="History month"
                    value={histMonth}
                    onChange={(e) => {
                      const next = e.target.value;
                      if (!next) return;
                      setHistMonth(next);
                      void fetchEmployeeHistory(histData.employee.id, next);
                    }}
                    className="px-2.5 py-1.5 text-[12.5px] border border-slate-300 rounded-lg"
                  />
                </div>
              )}
            </div>

            {histTab === 'attendance' && (
              <div className="space-y-3">
                {histLoading ? (
                  <div className="py-8 text-center text-[13px] text-slate-500">Loading monthly attendance...</div>
                ) : (
                  <>
                    {histData.attendance_summary && (
                      <div className="space-y-2">
                        <div className="grid grid-cols-3 sm:grid-cols-7 gap-2 text-center text-[12px]">
                          <div className="p-2 rounded-lg border border-emerald-200 bg-emerald-50">
                            <div className="text-[10.5px] text-emerald-700">Present</div>
                            <div className="font-mono font-bold text-emerald-800">{histData.attendance_summary.presentDays}</div>
                          </div>
                          <div className="p-2 rounded-lg border border-rose-200 bg-rose-50">
                            <div className="text-[10.5px] text-rose-700">Absent</div>
                            <div className="font-mono font-bold text-rose-800">{histData.attendance_summary.absentDays}</div>
                          </div>
                          <div className="p-2 rounded-lg border border-orange-200 bg-orange-50">
                            <div className="text-[10.5px] text-orange-700">Half Day</div>
                            <div className="font-mono font-bold text-orange-800">{histData.attendance_summary.halfDays}</div>
                          </div>
                          <div className="p-2 rounded-lg border border-blue-200 bg-blue-50">
                            <div className="text-[10.5px] text-[#1D4ED8]">Paid Leave</div>
                            <div className="font-mono font-bold text-[#172554]">{histData.attendance_summary.paidLeaveDays}</div>
                          </div>
                          <div className="p-2 rounded-lg border border-amber-200 bg-amber-50">
                            <div className="text-[10.5px] text-amber-800">Unpaid</div>
                            <div className="font-mono font-bold text-amber-900">{histData.attendance_summary.unpaidLeaveDays}</div>
                          </div>
                          <div className="p-2 rounded-lg border border-slate-200 bg-slate-50">
                            <div className="text-[10.5px] text-slate-600">Holiday</div>
                            <div className="font-mono font-bold text-slate-800">{histData.attendance_summary.holidayDays}</div>
                          </div>
                          <div className="p-2 rounded-lg border border-blue-200 bg-white">
                            <div className="text-[10.5px] text-slate-500">Rate</div>
                            <div className="font-mono font-bold text-[#172554]">{histData.attendance_summary.attendanceRate.toFixed(1)}%</div>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-slate-600 px-1">
                          <span>Total Work Hours: <strong className="font-mono text-[#172554]">{formatMinutesDuration(histData.attendance_summary.totalWorkMinutes)}</strong></span>
                          <span>Late Days: <strong className="font-mono text-amber-700">{histData.attendance_summary.lateDays || 0}</strong></span>
                          <span>Overtime: <strong className="font-mono text-[#1D4ED8]">{formatMinutesDuration(histData.attendance_summary.totalOvertimeMinutes)}</strong></span>
                        </div>
                      </div>
                    )}
                    <div className="max-h-[280px] overflow-y-auto border border-slate-200 rounded-lg">
                      <table className="w-full text-left border-collapse text-[12.5px]">
                        <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[11.5px] font-semibold text-slate-600">
                          <tr>
                            <th className="py-2 px-3">Date</th>
                            <th className="py-2 px-3">Status</th>
                            <th className="py-2 px-3">Check-In</th>
                            <th className="py-2 px-3">Check-Out</th>
                            <th className="py-2 px-3">Hours</th>
                            <th className="py-2 px-3">Late / OT</th>
                            <th className="py-2 px-3">Notes</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {!histData.attendance_records || histData.attendance_records.length === 0 ? (
                            <tr>
                              <td colSpan={7} className="py-6 text-center text-slate-500">
                                No attendance records found for {monthKeyToLabel(histMonth)}.
                              </td>
                            </tr>
                          ) : (
                            histData.attendance_records.map((rec) => (
                              <tr key={rec.id} className="hover:bg-slate-50">
                                <td className="py-2 px-3 font-mono whitespace-nowrap">{formatDisplayDate(rec.attendance_date, dateFormat)}</td>
                                <td className="py-2 px-3 whitespace-nowrap">
                                  <StatusText status={formatAttendanceStatusLabel(rec.status, rec.leave_type)} />
                                  {Number(rec.is_manual_edit) === 1 && (
                                    <span className="ml-1 px-1 py-0.5 text-[9.5px] font-semibold rounded bg-amber-50 text-amber-800 border border-amber-200">Edited</span>
                                  )}
                                </td>
                                <td className="py-2 px-3 font-mono whitespace-nowrap">{formatTime12Hour(rec.check_in)}</td>
                                <td className="py-2 px-3 font-mono whitespace-nowrap">{formatTime12Hour(rec.check_out)}</td>
                                <td className="py-2 px-3 font-mono whitespace-nowrap">
                                  {Number(rec.work_minutes || 0) > 0 ? formatMinutesDuration(rec.work_minutes) : formatWorkDuration(rec.check_in, rec.check_out)}
                                </td>
                                <td className="py-2 px-3 text-[11px] whitespace-nowrap">
                                  {Number(rec.late_minutes || 0) > 0 && <span className="text-amber-700 font-semibold mr-1.5">Late {formatMinutesDuration(rec.late_minutes)}</span>}
                                  {Number(rec.overtime_minutes || 0) > 0 && <span className="text-[#1D4ED8] font-semibold">OT {formatMinutesDuration(rec.overtime_minutes)}</span>}
                                  {!(Number(rec.late_minutes || 0) > 0 || Number(rec.overtime_minutes || 0) > 0) && '—'}
                                </td>
                                <td className="py-2 px-3 text-slate-600">{rec.notes || '—'}</td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </div>
            )}

            {histTab === 'payroll' && canViewSalaries && (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg text-[13px] max-h-[300px] overflow-y-auto">
                {histData.salaries.length === 0 ? (
                  <div className="py-6 text-center text-slate-500">No salary payments recorded yet.</div>
                ) : (
                  histData.salaries.map((s) => (
                    <div key={s.id} className="px-4 py-2.5 flex items-center justify-between gap-2">
                      <div>
                        <div className="font-medium text-slate-900">{s.month_label}</div>
                        <div className="text-[11.5px] text-slate-500">
                          {formatDisplayDate(s.payment_date, dateFormat)} · {s.payment_method}
                          {Number(s.attendance_deduction || 0) > 0 && (
                            <span className="ml-1.5 text-rose-700 font-mono">
                              (Att. Ded: −{formatCurrency(s.attendance_deduction || 0, currency)})
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-3">
                        <StatusText status={s.status} />
                        <span className="font-mono font-semibold">{formatCurrency(s.amount, currency)}</span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2 pt-3 border-t border-slate-200">
              {histTab === 'attendance' && histData.attendance_summary && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      printDocument({
                        kind: 'attendance-employee-report',
                        employee: histData.employee,
                        monthLabel: monthKeyToLabel(histMonth),
                        summary: histData.attendance_summary!,
                        records: histData.attendance_records || [],
                        settings,
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-medium border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 rounded-lg cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" /> Print Attendance
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      exportEmployeeAttendancePDF(
                        histData.employee,
                        monthKeyToLabel(histMonth),
                        histData.attendance_summary!,
                        histData.attendance_records || [],
                        settings
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" /> Attendance PDF
                  </button>
                </>
              )}
              {histTab === 'payroll' && (
                <>
                  <button
                    type="button"
                    onClick={() => exportEmployeeProfilePDF(histData.employee, histData.salaries, settings, canViewSalaries, 'download')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-medium border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 rounded-lg cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" /> Employee Profile PDF
                  </button>
                  {canViewSalaries && (
                    <button
                      type="button"
                      onClick={() => exportSalaryHistoryPDF(histData.employee, histData.salaries, settings, 'download')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" /> Salary History PDF
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </Dialog>

      <BulkEditModal
        open={bulkEmpEditOpen}
        onClose={() => setBulkEmpEditOpen(false)}
        title="Bulk Edit Employees"
        selectedCount={empSelection.selectedCount}
        itemLabel="employee(s)"
        fields={employeeBulkFields}
        onApply={handleBulkEditEmployees}
      />

      <BulkDeleteDialog
        open={bulkEmpDeleteOpen}
        onClose={() => setBulkEmpDeleteOpen(false)}
        onConfirm={() => void handleBulkDeleteEmployees()}
        title="Delete Selected Employees"
        selectedCount={empSelection.selectedCount}
        itemLabel="employee(s)"
        sampleLabels={filteredEmployees.filter((e) => empSelection.isSelected(e.id)).map((e) => `${e.employee_code} — ${e.full_name}`)}
        protectionNote="Employees with linked salary or attendance history are automatically protected and skipped. Mark them Inactive instead."
        loading={bulkEmpDeleting}
      />

      <BulkEditModal
        open={bulkSalEditOpen}
        onClose={() => setBulkSalEditOpen(false)}
        title="Bulk Edit Salary Records"
        selectedCount={salSelection.selectedCount}
        itemLabel="salary record(s)"
        fields={salaryBulkFields}
        warningNote="Salary amounts, attendance deductions, bonuses, and net payable calculations are never altered by bulk edits."
        onApply={handleBulkEditSalaries}
      />

      <BulkDeleteDialog
        open={bulkSalDeleteOpen}
        onClose={() => setBulkSalDeleteOpen(false)}
        onConfirm={() => void handleBulkDeleteSalaries()}
        title="Delete Selected Salary Records"
        selectedCount={salSelection.selectedCount}
        itemLabel="salary record(s)"
        sampleLabels={salaries.filter((s) => salSelection.isSelected(s.id)).map((s) => `${s.employee_name || ''} (${s.month_label})`)}
        protectionNote="Paid or disbursed salary records are strictly protected and automatically skipped."
        loading={bulkSalDeleting}
      />

      {lateHistoryDialog}
    </div>
  );
}

/* ==================== REPORTS VIEW ==================== */
export function ReportsView({ dashboard, settings }: { dashboard: DashboardData | null; settings: Partial<CompanySettings> }) {
  const currency = settings.currency || 'PKR';

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-[22px] font-bold text-[#1E293B] tracking-tight">Reports &amp; Exports</h2>
          <p className="text-[13.5px] text-slate-500 mt-0.5">Executive financial summaries generated from live SQLite records (Part 3 expands advanced analytics)</p>
        </div>
        {dashboard && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => printDocument({ kind: 'business-summary', dashboard, settings })}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer whitespace-nowrap w-fit"
            >
              <Printer className="w-4 h-4" /> Print Summary
            </button>
            <button
              type="button"
              onClick={() => exportBusinessSummaryPDF(dashboard, settings)}
              className="inline-flex items-center gap-2 px-4 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-semibold rounded-lg cursor-pointer whitespace-nowrap w-fit"
            >
              <Download className="w-4 h-4" /> Export Executive PDF
            </button>
          </div>
        )}
      </div>

      {dashboard && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                <th className="py-2.5 px-5">Month</th>
                <th className="py-2.5 px-4 text-right">Invoiced Sales</th>
                <th className="py-2.5 px-4 text-right">Payments Received</th>
                <th className="py-2.5 px-4 text-right">Purchases</th>
                <th className="py-2.5 px-4 text-right">Expenses</th>
                <th className="py-2.5 px-5 text-right">Net Profit</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-[13.5px]">
              {dashboard.monthly_overview.map((m) => (
                <tr key={m.month} className="hover:bg-slate-50">
                  <td className="py-3 px-5 font-medium text-slate-900">{m.month}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">{formatCurrency(m.sales, currency)}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700 whitespace-nowrap">{formatCurrency(m.payments, currency)}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-amber-700 whitespace-nowrap">{formatCurrency(m.purchases ?? 0, currency)}</td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-rose-700 whitespace-nowrap">{formatCurrency(m.expenses, currency)}</td>
                  <td className={`py-3 px-5 text-right font-mono tabular-nums font-semibold ${m.profit >= 0 ? 'text-slate-900' : 'text-rose-700'}`}>
                    {formatCurrency(m.profit, currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
