import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Banknote,
  BookOpen,
  CalendarDays,
  Check,
  Clock,
  Edit3,
  Plus,
  Minus,
  RefreshCw,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatCurrency, formatDisplayDate } from '../lib/erpMath';
import { toMonthKey, shiftIsoDate } from '../lib/attendanceMath';
import type { CompanySettings, Employee, PaymentMethodConfig } from '../types/erp';
import type { EmployeeLedgerEntry, EmployeeLedgerSummary } from '../lib/employeeLedgerMath';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { Dialog } from './ui/Dialog';
import { SearchableSelect } from './ui/SearchableSelect';

interface LedgerApiResponse {
  employee: Employee;
  month: string;
  month_label: string;
  policy: {
    working_days: number;
    standard_hours: number;
    office_start: string;
    office_end: string;
    grace_minutes: number;
    late_deduction_enabled: boolean;
    late_deduction_mode: string;
    overtime_enabled: boolean;
    overtime_normal_multiplier: number;
    overtime_holiday_multiplier: number;
    half_day_deduction_factor: number;
  };
  summary: EmployeeLedgerSummary;
  entries: EmployeeLedgerEntry[];
}

export interface DailyHisabRow {
  employee_id: number;
  employee_code: string;
  full_name: string;
  designation: string;
  department: string;
  salary_type: string;
  monthly_salary: number;
  daily_rate: number;
  hourly_rate: number;
  per_minute_rate: number;
  normal_ot_rate: number;
  working_days: number;
  shift_start: string;
  shift_end: string;
  marked: boolean;
  attendance_id: number | null;
  status: string;
  leave_type: string;
  check_in: string;
  check_out: string;
  late_minutes: number;
  overtime_minutes: number;
  notes: string;
  today_earned: number;
  today_ot: number;
  today_late_cut: number;
  today_bonus: number;
  today_advance: number;
  today_deduction: number;
  today_net: number;
  month_net_payable: number;
  month_earned: number;
  month_ot: number;
  month_late_cut: number;
  month_advances: number;
  month_paid: number;
}

interface DailyHisabApiResponse {
  date: string;
  month: string;
  month_label: string;
  rows: DailyHisabRow[];
  totals: {
    employees: number;
    marked: number;
    today_earned: number;
    today_ot: number;
    today_late_cut: number;
    today_advances: number;
    today_bonus: number;
    today_net: number;
    month_net_payable: number;
  };
}

function getTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function shiftMonthKey(mk: string, delta: number): string {
  const [y, m] = mk.split('-').map(Number);
  const d = new Date(y, (m || 1) - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function entryBadgeClass(type: EmployeeLedgerEntry['entry_type']): string {
  switch (type) {
    case 'Attendance':
      return 'bg-slate-100 text-slate-700 border-slate-200';
    case 'Overtime':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'Bonus':
      return 'bg-teal-50 text-teal-700 border-teal-200';
    case 'Late Cut':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'Advance':
      return 'bg-rose-50 text-rose-700 border-rose-200';
    case 'Deduction':
      return 'bg-orange-50 text-orange-800 border-orange-200';
    case 'Salary Paid':
      return 'bg-blue-50 text-[#1D4ED8] border-blue-200';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200';
  }
}

const QUICK_AMOUNTS = [500, 1000, 1500, 2000, 5000];

/* ==================== QUICK ADVANCE / BONUS / DEDUCTION MODAL ==================== */
export function QuickLedgerEntryModal({
  open,
  onClose,
  employeeId,
  employeeName,
  initialType = 'Advance',
  initialDate,
  editingEntry,
  methods = [],
  currency = 'PKR',
  onSaved,
  onToast,
}: {
  open: boolean;
  onClose: () => void;
  employeeId: number;
  employeeName: string;
  initialType?: 'Advance' | 'Deduction' | 'Bonus';
  initialDate?: string;
  editingEntry?: {
    id: number;
    entry_type: 'Advance' | 'Deduction' | 'Bonus';
    advance_date: string;
    amount: number;
    payment_method: string;
    reason: string;
  } | null;
  methods?: PaymentMethodConfig[];
  currency?: string;
  onSaved: () => void;
  onToast: (m: string, t?: 'success' | 'error') => void;
}) {
  const [entryType, setEntryType] = useState<'Advance' | 'Deduction' | 'Bonus'>(initialType);
  const [date, setDate] = useState(initialDate || getTodayIso());
  const [amount, setAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('Cash');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (editingEntry) {
      setEntryType(editingEntry.entry_type);
      setDate(editingEntry.advance_date);
      setAmount(String(editingEntry.amount));
      setPaymentMethod(editingEntry.payment_method || 'Cash');
      setReason(editingEntry.reason || '');
    } else {
      setEntryType(initialType);
      setDate(initialDate || getTodayIso());
      setAmount('');
      setPaymentMethod('Cash');
      setReason('');
    }
  }, [open, editingEntry, initialType, initialDate]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const numAmt = Number(amount);
    if (!Number.isFinite(numAmt) || numAmt <= 0) {
      onToast('Please enter a valid positive amount.', 'error');
      return;
    }
    setSaving(true);
    try {
      const payload = {
        employee_id: employeeId,
        entry_type: entryType,
        advance_date: date,
        month_key: toMonthKey(date),
        amount: numAmt,
        payment_method: paymentMethod,
        status: 'Approved',
        reason: reason.trim(),
      };
      if (editingEntry) {
        await apiFetch(`/api/advances/${editingEntry.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        onToast(`${entryType} updated.`, 'success');
      } else {
        await apiFetch('/api/advances', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onToast(
          entryType === 'Advance'
            ? `Advance of ${formatCurrency(numAmt, currency)} recorded & deducted from salary.`
            : `${entryType} of ${formatCurrency(numAmt, currency)} added to ledger.`,
          'success'
        );
      }
      onSaved();
      onClose();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save entry', 'error');
    } finally {
      setSaving(false);
    }
  }

  const methodOptions =
    methods.length > 0
      ? methods.filter((m) => m.is_active !== 0).map((m) => m.name)
      : ['Cash', 'Bank Transfer', 'JazzCash', 'Easypaisa'];

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`${editingEntry ? 'Edit' : 'Record'} ${entryType} — ${employeeName}`}
      maxWidthClass="max-w-md"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="grid grid-cols-3 gap-2">
          {(['Advance', 'Bonus', 'Deduction'] as const).map((t) => {
            const active = entryType === t;
            const cls =
              t === 'Bonus'
                ? active
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                : t === 'Advance'
                  ? active
                    ? 'bg-rose-600 text-white border-rose-600'
                    : 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
                  : active
                    ? 'bg-amber-600 text-white border-amber-600'
                    : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100';
            return (
              <button
                key={t}
                type="button"
                onClick={() => setEntryType(t)}
                className={`py-2 px-2 rounded-lg text-[12.5px] font-semibold border cursor-pointer transition-colors ${cls}`}
              >
                {t === 'Advance' ? 'Advance (−)' : t === 'Bonus' ? 'Bonus (+)' : 'Katoti (−)'}
              </button>
            );
          })}
        </div>

        <div className="text-[12px] text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
          {entryType === 'Advance'
            ? 'Cash / Peshgi given today — automatically deducted from salary balance.'
            : entryType === 'Bonus'
              ? 'Extra reward or addition — automatically added to salary balance.'
              : 'Manual deduction / fine — automatically deducted from salary balance.'}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Date</label>
            <input
              type="date"
              required
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Amount ({currency}) *</label>
            <input
              type="number"
              required
              min={1}
              step="0.01"
              autoFocus
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="1500"
              className="w-full px-3 py-2 text-[14px] font-mono font-semibold border border-slate-300 rounded-lg"
            />
          </div>
        </div>

        {!editingEntry && (
          <div className="flex flex-wrap gap-1.5">
            {QUICK_AMOUNTS.map((amt) => (
              <button
                key={amt}
                type="button"
                onClick={() => setAmount(String(amt))}
                className="px-2.5 py-1 text-[11.5px] font-mono font-semibold rounded-md border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:text-[#1D4ED8] hover:border-blue-200 cursor-pointer"
              >
                {amt.toLocaleString()}
              </button>
            ))}
          </div>
        )}

        <div>
          <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Payment Method</label>
          <select
            value={paymentMethod}
            onChange={(e) => setPaymentMethod(e.target.value)}
            className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg bg-white"
          >
            {methodOptions.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Reason / Note</label>
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={
              entryType === 'Advance'
                ? 'e.g. Aaj 1500 cash liya, salary se cut'
                : entryType === 'Bonus'
                  ? 'e.g. Extra work reward'
                  : 'e.g. Material damage / fine'
            }
            className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg"
          />
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-[13px] font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className={`px-4 py-2 text-[13px] font-semibold text-white rounded-lg cursor-pointer ${
              entryType === 'Bonus'
                ? 'bg-emerald-600 hover:bg-emerald-700'
                : entryType === 'Advance'
                  ? 'bg-rose-600 hover:bg-rose-700'
                  : 'bg-amber-600 hover:bg-amber-700'
            } disabled:opacity-60`}
          >
            {saving ? 'Saving...' : editingEntry ? 'Save Changes' : `Save ${entryType}`}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/* ==================== SINGLE EMPLOYEE LEDGER PANEL ==================== */
export function EmployeeLedgerPanel({
  employee,
  employees = [],
  onSelectEmployee,
  settings,
  methods = [],
  canEdit = true,
  onToast,
}: {
  employee: Employee | null;
  employees?: Employee[];
  onSelectEmployee?: (emp: Employee) => void;
  settings: Partial<CompanySettings>;
  methods?: PaymentMethodConfig[];
  canEdit?: boolean;
  onToast: (m: string, t?: 'success' | 'error') => void;
}) {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const [month, setMonth] = useState(toMonthKey());
  const [data, setData] = useState<LedgerApiResponse | null>(null);
  const [loading, setLoading] = useState(false);

  // Quick Advance/Bonus/Deduction modal
  const [entryModal, setEntryModal] = useState<{
    open: boolean;
    type: 'Advance' | 'Deduction' | 'Bonus';
    editing: null | {
      id: number;
      entry_type: 'Advance' | 'Deduction' | 'Bonus';
      advance_date: string;
      amount: number;
      payment_method: string;
      reason: string;
    };
  }>({ open: false, type: 'Advance', editing: null });

  const [deleteTarget, setDeleteTarget] = useState<EmployeeLedgerEntry | null>(null);

  // Quick Attendance modal (with LIVE Late Cut & OT Addition preview!)
  const [attModalOpen, setAttModalOpen] = useState(false);
  const [attForm, setAttForm] = useState({
    attendance_date: getTodayIso(),
    status: 'Present' as 'Present' | 'Absent' | 'Half Day' | 'Leave' | 'Holiday',
    leave_type: 'None' as 'None' | 'Paid' | 'Unpaid',
    check_in: '',
    check_out: '',
    late_minutes: '0',
    ot_hours: '0',
    notes: '',
  });
  const [savingAtt, setSavingAtt] = useState(false);

  const loadLedger = useCallback(async () => {
    if (!employee) {
      setData(null);
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch<LedgerApiResponse>(
        `/api/employees/${employee.id}/ledger?month=${encodeURIComponent(month)}`
      );
      setData(res);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load employee ledger', 'error');
    } finally {
      setLoading(false);
    }
  }, [employee, month, onToast]);

  useEffect(() => {
    void loadLedger();
  }, [loadLedger]);

  function openNewAttendance(dateStr?: string) {
    const p = data?.policy;
    setAttForm({
      attendance_date: dateStr || getTodayIso(),
      status: 'Present',
      leave_type: 'None',
      check_in: p?.office_start || '09:00',
      check_out: p?.office_end || '17:00',
      late_minutes: '0',
      ot_hours: '0',
      notes: '',
    });
    setAttModalOpen(true);
  }

  function openEditAttendance(entry: EmployeeLedgerEntry) {
    const m = entry.meta || {};
    const otMins = Number(m.overtime_minutes || 0);
    setAttForm({
      attendance_date: entry.date,
      status: (String(m.status || 'Present') as typeof attForm.status),
      leave_type: (String(m.leave_type || 'None') as typeof attForm.leave_type),
      check_in: String(m.check_in || ''),
      check_out: String(m.check_out || ''),
      late_minutes: String(Number(m.late_minutes || 0)),
      ot_hours: otMins > 0 ? String(Math.round((otMins / 60) * 100) / 100) : '0',
      notes: String(m.notes || ''),
    });
    setAttModalOpen(true);
  }

  const attLivePreview = useMemo(() => {
    if (!data?.summary) return { earned: 0, lateCut: 0, otAdd: 0, net: 0 };
    const s = data.summary;
    const hf = data.policy.half_day_deduction_factor ?? 0.5;
    let earned = 0;
    if (attForm.status === 'Present' || attForm.status === 'Holiday') earned = s.daily_rate;
    else if (attForm.status === 'Leave' && attForm.leave_type === 'Paid') earned = s.daily_rate;
    else if (attForm.status === 'Half Day') earned = Math.round(s.daily_rate * (1 - hf) * 100) / 100;
    const lateMins = Math.max(0, Math.round(Number(attForm.late_minutes) || 0));
    const otHrs = Math.max(0, Number(attForm.ot_hours) || 0);
    const lateCut = data.policy.late_deduction_enabled
      ? Math.round(lateMins * s.per_minute_rate * 100) / 100
      : 0;
    const otAdd = data.policy.overtime_enabled
      ? Math.round(otHrs * s.normal_ot_rate * 100) / 100
      : 0;
    return {
      earned,
      lateCut,
      otAdd,
      net: Math.round((earned + otAdd - lateCut) * 100) / 100,
    };
  }, [data, attForm]);

  async function handleSaveAttendance(e: FormEvent) {
    e.preventDefault();
    if (!employee) return;
    setSavingAtt(true);
    try {
      const otMinutes = Math.max(0, Math.round((Number(attForm.ot_hours) || 0) * 60));
      const lateMinutes = Math.max(0, Math.round(Number(attForm.late_minutes) || 0));
      await apiFetch('/api/attendance', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: employee.id,
          attendance_date: attForm.attendance_date,
          status: attForm.status,
          leave_type: attForm.status === 'Leave' ? attForm.leave_type : 'None',
          check_in: attForm.check_in,
          check_out: attForm.check_out,
          override_late_minutes: lateMinutes,
          override_overtime_minutes: otMinutes,
          manual_edit: true,
          edit_reason: 'Daily Hisab entry',
          notes: attForm.notes.trim(),
        }),
      });
      onToast('Attendance saved — Daily Hisab updated automatically.', 'success');
      setAttModalOpen(false);
      await loadLedger();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save attendance', 'error');
    } finally {
      setSavingAtt(false);
    }
  }

  async function handleDeleteEntry() {
    if (!deleteTarget?.source_id) return;
    try {
      await apiFetch(`/api/advances/${deleteTarget.source_id}`, { method: 'DELETE' });
      onToast(`${deleteTarget.entry_type} deleted.`, 'success');
      setDeleteTarget(null);
      await loadLedger();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete entry', 'error');
    }
  }

  const s = data?.summary;

  return (
    <div className="space-y-4">
      {/* Top Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          {onSelectEmployee && employees.length > 0 && (
            <div className="min-w-[230px]">
              <SearchableSelect
                value={employee ? String(employee.id) : ''}
                onChange={(val) => {
                  const found = employees.find((x) => String(x.id) === val);
                  if (found) onSelectEmployee(found);
                }}
                ariaLabel="Select employee for ledger"
                placeholder="Select employee..."
                searchPlaceholder="Search employee..."
                options={employees.map((e) => ({
                  value: String(e.id),
                  label: `${e.full_name} (${e.employee_code})`,
                }))}
              />
            </div>
          )}

          <div className="inline-flex items-center gap-1 border border-slate-200 rounded-lg bg-slate-50 p-0.5">
            <button
              type="button"
              onClick={() => setMonth((m) => shiftMonthKey(m, -1))}
              className="p-1.5 rounded hover:bg-white text-slate-600 cursor-pointer"
              title="Previous Month"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <input
              type="month"
              value={month}
              onChange={(e) => e.target.value && setMonth(e.target.value)}
              className="px-2 py-1 text-[13px] font-semibold bg-transparent focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setMonth((m) => shiftMonthKey(m, 1))}
              className="p-1.5 rounded hover:bg-white text-slate-600 cursor-pointer"
              title="Next Month"
            >
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => void loadLedger()}
            className="p-2 border border-slate-200 rounded-lg text-slate-600 hover:bg-slate-50 cursor-pointer"
            title="Refresh Ledger"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {canEdit && employee && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => openNewAttendance()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer"
            >
              <Clock className="w-4 h-4" /> Mark Attendance
            </button>
            <button
              type="button"
              onClick={() => setEntryModal({ open: true, type: 'Advance', editing: null })}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-semibold bg-rose-600 hover:bg-rose-700 text-white rounded-lg cursor-pointer"
            >
              <Banknote className="w-4 h-4" /> Give Advance
            </button>
            <button
              type="button"
              onClick={() => setEntryModal({ open: true, type: 'Bonus', editing: null })}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-semibold border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 rounded-lg cursor-pointer"
            >
              <Plus className="w-4 h-4" /> Bonus / Katoti
            </button>
          </div>
        )}
      </div>

      {!employee ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-slate-500">
          <BookOpen className="w-8 h-8 text-slate-400 mx-auto mb-2" />
          <p className="text-[14px] font-medium text-slate-700">Select an employee to view their Daily Salary Hisab &amp; Ledger</p>
        </div>
      ) : loading && !data ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-slate-500 text-[13.5px]">
          Loading ledger...
        </div>
      ) : s ? (
        <>
          {/* Rate Strip */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 flex flex-wrap items-center gap-x-5 gap-y-1 text-[12.5px] text-slate-700">
            <span>
              Salary: <strong className="font-mono text-[#172554]">{formatCurrency(s.base_salary, currency)}</strong>{' '}
              <span className="text-slate-500">/ {s.salary_type === 'Monthly' ? `${s.working_days} days` : s.salary_type}</span>
            </span>
            <span>
              Daily Rate: <strong className="font-mono text-[#1D4ED8]">{formatCurrency(s.daily_rate, currency)}/day</strong>
            </span>
            <span>
              Late Cut: <strong className="font-mono text-amber-700">{formatCurrency(s.per_minute_rate, currency)}/min</strong>
            </span>
            <span>
              OT Rate: <strong className="font-mono text-emerald-700">{formatCurrency(s.normal_ot_rate, currency)}/hr</strong>
              <span className="text-slate-500"> ({data?.policy.overtime_normal_multiplier}×)</span>
            </span>
          </div>

          {/* Summary Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="bg-white border border-slate-200 rounded-xl p-3.5">
              <div className="text-[11.5px] font-medium text-slate-500">Earned (Days)</div>
              <div className="text-[17px] font-mono font-bold text-slate-900 mt-0.5">
                +{formatCurrency(s.attendance_earned, currency)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {s.present_days}P · {s.half_days}H · {s.absent_days}A
              </div>
            </div>
            <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-3.5">
              <div className="text-[11.5px] font-medium text-emerald-800">Overtime (+)</div>
              <div className="text-[17px] font-mono font-bold text-emerald-700 mt-0.5">
                +{formatCurrency(s.overtime_amount, currency)}
              </div>
              <div className="text-[11px] text-emerald-700/80 mt-0.5">
                {s.overtime_hours} hr ({s.overtime_minutes} min)
              </div>
            </div>
            <div className="bg-teal-50/70 border border-teal-200 rounded-xl p-3.5">
              <div className="text-[11.5px] font-medium text-teal-800">Bonus (+)</div>
              <div className="text-[17px] font-mono font-bold text-teal-700 mt-0.5">
                +{formatCurrency(s.bonus_total, currency)}
              </div>
              <div className="text-[11px] text-teal-700/80 mt-0.5">Extra additions</div>
            </div>
            <div className="bg-amber-50/80 border border-amber-200 rounded-xl p-3.5">
              <div className="text-[11.5px] font-medium text-amber-800">Late &amp; Katoti (−)</div>
              <div className="text-[17px] font-mono font-bold text-amber-800 mt-0.5">
                −{formatCurrency(s.late_deduction + s.deductions_total, currency)}
              </div>
              <div className="text-[11px] text-amber-700 mt-0.5">
                Late {s.late_minutes}m · Cut {formatCurrency(s.deductions_total, currency)}
              </div>
            </div>
            <div className="bg-rose-50/80 border border-rose-200 rounded-xl p-3.5">
              <div className="text-[11.5px] font-medium text-rose-800">Advances (−)</div>
              <div className="text-[17px] font-mono font-bold text-rose-700 mt-0.5">
                −{formatCurrency(s.advances_total, currency)}
              </div>
              <div className="text-[11px] text-rose-700/80 mt-0.5">
                Paid: {formatCurrency(s.salary_paid_total, currency)}
              </div>
            </div>
            <div
              className={`rounded-xl p-3.5 border ${
                s.net_payable >= 0
                  ? 'bg-[#172554] border-[#172554] text-white'
                  : 'bg-rose-700 border-rose-700 text-white'
              }`}
            >
              <div className="text-[11.5px] font-medium text-white/80">
                {s.net_payable >= 0 ? 'Baqi (Payable)' : 'Advance Overpaid'}
              </div>
              <div className="text-[18px] font-mono font-bold mt-0.5">
                {formatCurrency(s.net_payable, currency)}
              </div>
              <div className="text-[11px] text-white/75 mt-0.5">{s.month_label}</div>
            </div>
          </div>

          {/* Chronological Running Balance Ledger */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-[14.5px] font-bold text-slate-900">
                  {employee.full_name} — Rozana Hisab Ledger ({s.month_label})
                </h3>
                <p className="text-[12px] text-slate-500">
                  Har din ki hazri, late deduction, overtime, advance aur salary payment ka seedha running hisab.
                </p>
              </div>
              <span className="text-[12px] font-mono text-slate-500">{data.entries.length} entries</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-[13px]">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11.5px] font-semibold text-slate-600">
                    <th className="py-2.5 px-4 whitespace-nowrap">Date</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Type</th>
                    <th className="py-2.5 px-3">Details</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">Plus (+)</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap">Minus (−)</th>
                    <th className="py-2.5 px-4 text-right whitespace-nowrap">Baqi (Balance)</th>
                    {canEdit && <th className="py-2.5 px-3 text-right whitespace-nowrap">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.entries.length === 0 ? (
                    <tr>
                      <td colSpan={canEdit ? 7 : 6} className="py-10 px-4 text-center text-slate-500">
                        Is mahine koi entry nahi hai. Upar se <strong>Mark Attendance</strong> ya <strong>Give Advance</strong> click karein.
                      </td>
                    </tr>
                  ) : (
                    data.entries.map((entry) => (
                      <tr key={entry.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4 font-mono text-[12px] whitespace-nowrap text-slate-700">
                          {formatDisplayDate(entry.date, dateFormat)}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className={`inline-block text-[11px] font-semibold px-2 py-0.5 rounded border ${entryBadgeClass(entry.entry_type)}`}>
                            {entry.entry_type}
                          </span>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-slate-900">{entry.title}</div>
                          {entry.details && <div className="text-[11.5px] text-slate-500">{entry.details}</div>}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono whitespace-nowrap">
                          {entry.plus > 0 ? (
                            <span className="text-emerald-700 font-semibold">+{formatCurrency(entry.plus, currency)}</span>
                          ) : (
                            <span className="text-slate-300">—</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono whitespace-nowrap">
                          {entry.minus > 0 ? (
                            <span className="text-rose-700 font-semibold">−{formatCurrency(entry.minus, currency)}</span>
                          ) : (
                            <span className="text-slate-300">—</span>
                          )}
                        </td>
                        <td
                          className={`py-2.5 px-4 text-right font-mono font-bold whitespace-nowrap ${
                            entry.balance >= 0 ? 'text-[#172554]' : 'text-rose-700'
                          }`}
                        >
                          {formatCurrency(entry.balance, currency)}
                        </td>
                        {canEdit && (
                          <td className="py-2.5 px-3 text-right whitespace-nowrap">
                            {entry.meta?.kind === 'attendance' && (
                              <button
                                type="button"
                                onClick={() => openEditAttendance(entry)}
                                title="Edit Attendance / Late / Overtime"
                                className="p-1.5 rounded text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {entry.meta?.kind === 'advance_entry' && entry.editable && (
                              <div className="inline-flex items-center gap-0.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setEntryModal({
                                      open: true,
                                      type: (String(entry.meta?.entry_type || 'Advance') as 'Advance' | 'Deduction' | 'Bonus'),
                                      editing: {
                                        id: Number(entry.source_id),
                                        entry_type: (String(entry.meta?.entry_type || 'Advance') as 'Advance' | 'Deduction' | 'Bonus'),
                                        advance_date: String(entry.meta?.advance_date || entry.date),
                                        amount: Number(entry.meta?.amount || 0),
                                        payment_method: String(entry.meta?.payment_method || 'Cash'),
                                        reason: String(entry.meta?.reason || ''),
                                      },
                                    })
                                  }
                                  title="Edit Entry"
                                  className="p-1.5 rounded text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setDeleteTarget(entry)}
                                  title="Delete Entry"
                                  className="p-1.5 rounded text-slate-500 hover:text-rose-700 hover:bg-rose-50 cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            )}
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
                {data.entries.length > 0 && (
                  <tfoot>
                    <tr className="bg-slate-50 border-t-2 border-slate-200 font-bold text-[13px]">
                      <td colSpan={3} className="py-3 px-4 text-slate-800">
                        Total ({s.month_label})
                      </td>
                      <td className="py-3 px-3 text-right font-mono text-emerald-700 whitespace-nowrap">
                        +{formatCurrency(s.total_plus, currency)}
                      </td>
                      <td className="py-3 px-3 text-right font-mono text-rose-700 whitespace-nowrap">
                        −{formatCurrency(s.total_minus, currency)}
                      </td>
                      <td className={`py-3 px-4 text-right font-mono whitespace-nowrap ${s.net_payable >= 0 ? 'text-[#172554]' : 'text-rose-700'}`}>
                        {formatCurrency(s.net_payable, currency)}
                      </td>
                      {canEdit && <td />}
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>
        </>
      ) : null}

      {/* Quick Advance / Bonus / Katoti Modal */}
      {employee && (
        <QuickLedgerEntryModal
          open={entryModal.open}
          onClose={() => setEntryModal((prev) => ({ ...prev, open: false, editing: null }))}
          employeeId={employee.id}
          employeeName={employee.full_name}
          initialType={entryModal.type}
          editingEntry={entryModal.editing}
          methods={methods}
          currency={currency}
          onSaved={() => void loadLedger()}
          onToast={onToast}
        />
      )}

      {/* Quick Mark Attendance Modal with LIVE Late & OT money preview */}
      {employee && (
        <Dialog
          open={attModalOpen}
          onClose={() => setAttModalOpen(false)}
          title={`Mark Attendance — ${employee.full_name}`}
          maxWidthClass="max-w-md"
        >
          <form onSubmit={handleSaveAttendance} className="space-y-3.5">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Date</label>
                <input
                  type="date"
                  required
                  value={attForm.attendance_date}
                  onChange={(e) => setAttForm({ ...attForm, attendance_date: e.target.value })}
                  className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Status</label>
                <select
                  value={attForm.status}
                  onChange={(e) => setAttForm({ ...attForm, status: e.target.value as typeof attForm.status })}
                  className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg bg-white"
                >
                  <option value="Present">Present (Full Day)</option>
                  <option value="Half Day">Half Day</option>
                  <option value="Absent">Absent (0)</option>
                  <option value="Leave">Leave</option>
                  <option value="Holiday">Holiday</option>
                </select>
              </div>
            </div>

            {attForm.status === 'Leave' && (
              <div>
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Leave Type</label>
                <select
                  value={attForm.leave_type}
                  onChange={(e) => setAttForm({ ...attForm, leave_type: e.target.value as typeof attForm.leave_type })}
                  className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg bg-white"
                >
                  <option value="Paid">Paid Leave</option>
                  <option value="Unpaid">Unpaid Leave</option>
                </select>
              </div>
            )}

            {(attForm.status === 'Present' || attForm.status === 'Half Day') && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Check In</label>
                    <input
                      type="time"
                      value={attForm.check_in}
                      onChange={(e) => setAttForm({ ...attForm, check_in: e.target.value })}
                      className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Check Out</label>
                    <input
                      type="time"
                      value={attForm.check_out}
                      onChange={(e) => setAttForm({ ...attForm, check_out: e.target.value })}
                      className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[12.5px] font-medium text-amber-800 mb-1">Late (Minutes)</label>
                    <input
                      type="number"
                      min={0}
                      value={attForm.late_minutes}
                      onChange={(e) => setAttForm({ ...attForm, late_minutes: e.target.value })}
                      className="w-full px-3 py-2 text-[13px] font-mono border border-amber-300 rounded-lg"
                    />
                    <div className="text-[11px] font-mono text-amber-700 mt-0.5">
                      Auto cut: −{formatCurrency(attLivePreview.lateCut, currency)}
                    </div>
                  </div>
                  <div>
                    <label className="block text-[12.5px] font-medium text-emerald-800 mb-1">Overtime (Hours)</label>
                    <input
                      type="number"
                      min={0}
                      step="0.25"
                      value={attForm.ot_hours}
                      onChange={(e) => setAttForm({ ...attForm, ot_hours: e.target.value })}
                      className="w-full px-3 py-2 text-[13px] font-mono border border-emerald-300 rounded-lg"
                    />
                    <div className="text-[11px] font-mono text-emerald-700 mt-0.5">
                      Auto add: +{formatCurrency(attLivePreview.otAdd, currency)}
                    </div>
                  </div>
                </div>
              </>
            )}

            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Note</label>
              <input
                type="text"
                value={attForm.notes}
                onChange={(e) => setAttForm({ ...attForm, notes: e.target.value })}
                placeholder="Optional note..."
                className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg"
              />
            </div>

            <div className="bg-blue-50 border border-blue-200 rounded-lg px-3.5 py-2.5 flex items-center justify-between text-[13px]">
              <span className="font-medium text-[#172554]">Aaj ka Net Hisab:</span>
              <strong className="font-mono text-[15px] text-[#1D4ED8]">
                {formatCurrency(attLivePreview.net, currency)}
              </strong>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setAttModalOpen(false)}
                className="px-4 py-2 text-[13px] font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingAtt}
                className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer disabled:opacity-60"
              >
                {savingAtt ? 'Saving...' : 'Save Attendance'}
              </button>
            </div>
          </form>
        </Dialog>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Delete ${deleteTarget?.entry_type || 'Entry'}?`}
        message={`Are you sure you want to delete this ${deleteTarget?.entry_type} entry of ${formatCurrency(deleteTarget ? deleteTarget.plus || deleteTarget.minus : 0, currency)}?`}
        confirmLabel="Delete"
        onConfirm={() => void handleDeleteEntry()}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}

/* ==================== DAILY HISAB SHEET (ALL EMPLOYEES, 1 DATE) ==================== */
export function DailyHisabPanel({
  settings,
  methods = [],
  canEdit = true,
  onOpenEmployeeLedger,
  onToast,
}: {
  settings: Partial<CompanySettings>;
  methods?: PaymentMethodConfig[];
  canEdit?: boolean;
  onOpenEmployeeLedger: (employeeId: number) => void;
  onToast: (m: string, t?: 'success' | 'error') => void;
}) {
  const currency = settings.currency || 'PKR';
  const [date, setDate] = useState(getTodayIso());
  const [data, setData] = useState<DailyHisabApiResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [savingId, setSavingId] = useState<number | null>(null);
  const [drafts, setDrafts] = useState<
    Record<number, { status: string; late_minutes: string; ot_hours: string }>
  >({});
  const [advTarget, setAdvTarget] = useState<{ id: number; name: string; type: 'Advance' | 'Bonus' | 'Deduction' } | null>(null);

  const loadHisab = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<DailyHisabApiResponse>(
        `/api/hr/daily-hisab?date=${encodeURIComponent(date)}`
      );
      setData(res);
      const next: Record<number, { status: string; late_minutes: string; ot_hours: string }> = {};
      for (const r of res.rows) {
        next[r.employee_id] = {
          status: r.status || 'Present',
          late_minutes: String(r.late_minutes || 0),
          ot_hours: r.overtime_minutes > 0 ? String(Math.round((r.overtime_minutes / 60) * 100) / 100) : '0',
        };
      }
      setDrafts(next);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load Daily Hisab', 'error');
    } finally {
      setLoading(false);
    }
  }, [date, onToast]);

  useEffect(() => {
    void loadHisab();
  }, [loadHisab]);

  async function saveRow(row: DailyHisabRow, overrideStatus?: string) {
    const d = drafts[row.employee_id] || { status: row.status || 'Present', late_minutes: '0', ot_hours: '0' };
    const status = overrideStatus || d.status || 'Present';
    const lateMins = status === 'Absent' || status === 'Leave' ? 0 : Math.max(0, Math.round(Number(d.late_minutes) || 0));
    const otMins = status === 'Absent' || status === 'Leave' ? 0 : Math.max(0, Math.round((Number(d.ot_hours) || 0) * 60));
    setSavingId(row.employee_id);
    try {
      await apiFetch('/api/attendance', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: row.employee_id,
          attendance_date: date,
          status,
          leave_type: status === 'Leave' ? 'Paid' : 'None',
          check_in: row.check_in || (status === 'Present' || status === 'Half Day' ? row.shift_start : ''),
          check_out: row.check_out || (status === 'Present' || status === 'Half Day' ? row.shift_end : ''),
          override_late_minutes: lateMins,
          override_overtime_minutes: otMins,
          manual_edit: true,
          edit_reason: 'Daily Hisab quick save',
          notes: row.notes || '',
        }),
      });
      onToast(`${row.full_name} saved.`, 'success');
      await loadHisab();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save row', 'error');
    } finally {
      setSavingId(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="inline-flex items-center gap-1 border border-slate-200 rounded-lg bg-slate-50 p-0.5">
            <button
              type="button"
              onClick={() => setDate((d) => shiftIsoDate(d, -1))}
              className="p-1.5 rounded hover:bg-white text-slate-600 cursor-pointer"
              title="Previous Day"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <input
              type="date"
              value={date}
              onChange={(e) => e.target.value && setDate(e.target.value)}
              className="px-2 py-1 text-[13px] font-semibold bg-transparent focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setDate((d) => shiftIsoDate(d, 1))}
              className="p-1.5 rounded hover:bg-white text-slate-600 cursor-pointer"
              title="Next Day"
            >
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
          <button
            type="button"
            onClick={() => setDate(getTodayIso())}
            className="px-2.5 py-1.5 text-[12px] font-semibold border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
          >
            Today
          </button>
          <button
            type="button"
            onClick={() => void loadHisab()}
            className="p-2 border border-slate-200 rounded-lg text-slate-600 hover:bg-slate-50 cursor-pointer"
            title="Refresh"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {data && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px]">
            <span className="text-slate-600">
              Marked: <strong className="font-mono text-slate-900">{data.totals.marked}/{data.totals.employees}</strong>
            </span>
            <span className="text-emerald-700">
              OT (+): <strong className="font-mono">+{formatCurrency(data.totals.today_ot, currency)}</strong>
            </span>
            <span className="text-amber-800">
              Late (−): <strong className="font-mono">−{formatCurrency(data.totals.today_late_cut, currency)}</strong>
            </span>
            <span className="text-rose-700">
              Cash Adv (−): <strong className="font-mono">−{formatCurrency(data.totals.today_advances, currency)}</strong>
            </span>
            <span className="text-[#172554]">
              Month Baqi: <strong className="font-mono">{formatCurrency(data.totals.month_net_payable, currency)}</strong>
            </span>
          </div>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden overflow-x-auto">
        <table className="w-full text-left border-collapse text-[13px]">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-[11.5px] font-semibold text-slate-600">
              <th className="py-2.5 px-4">Employee</th>
              <th className="py-2.5 px-2.5 text-center">Status</th>
              <th className="py-2.5 px-2.5 text-center">Late (min)</th>
              <th className="py-2.5 px-2.5 text-center">OT (hrs)</th>
              <th className="py-2.5 px-3 text-right">Today Net</th>
              <th className="py-2.5 px-3 text-right">Month Baqi</th>
              <th className="py-2.5 px-4 text-right">Quick Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {!data || data.rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-10 text-center text-slate-500">
                  {loading ? 'Loading daily hisab...' : 'No active employees found.'}
                </td>
              </tr>
            ) : (
              data.rows.map((row) => {
                const d = drafts[row.employee_id] || {
                  status: row.status || 'Present',
                  late_minutes: '0',
                  ot_hours: '0',
                };
                const lateMinNum = Math.max(0, Number(d.late_minutes) || 0);
                const otHrsNum = Math.max(0, Number(d.ot_hours) || 0);
                const previewLate = Math.round(lateMinNum * row.per_minute_rate * 100) / 100;
                const previewOt = Math.round(otHrsNum * row.normal_ot_rate * 100) / 100;
                return (
                  <tr key={row.employee_id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4">
                      <div className="font-semibold text-slate-900">{row.full_name}</div>
                      <div className="text-[11px] text-slate-500 font-mono">
                        {formatCurrency(row.daily_rate, currency)}/day · {row.designation}
                      </div>
                    </td>
                    <td className="py-2.5 px-2.5">
                      <div className="inline-flex items-center gap-1">
                        {(['Present', 'Half Day', 'Absent', 'Leave'] as const).map((st) => {
                          const short = st === 'Present' ? 'P' : st === 'Half Day' ? 'H' : st === 'Absent' ? 'A' : 'L';
                          const active = d.status === st && row.marked;
                          const selected = d.status === st;
                          const cls =
                            st === 'Present'
                              ? selected
                                ? 'bg-emerald-600 text-white border-emerald-600'
                                : 'bg-white text-emerald-700 border-emerald-200 hover:bg-emerald-50'
                              : st === 'Half Day'
                                ? selected
                                  ? 'bg-amber-500 text-white border-amber-500'
                                  : 'bg-white text-amber-700 border-amber-200 hover:bg-amber-50'
                                : st === 'Absent'
                                  ? selected
                                    ? 'bg-rose-600 text-white border-rose-600'
                                    : 'bg-white text-rose-700 border-rose-200 hover:bg-rose-50'
                                  : selected
                                    ? 'bg-blue-600 text-white border-blue-600'
                                    : 'bg-white text-blue-700 border-blue-200 hover:bg-blue-50';
                          return (
                            <button
                              key={st}
                              type="button"
                              disabled={!canEdit || savingId === row.employee_id}
                              onClick={() => {
                                setDrafts((prev) => ({
                                  ...prev,
                                  [row.employee_id]: { ...d, status: st },
                                }));
                                if (canEdit) void saveRow(row, st);
                              }}
                              title={`${st}${active ? ' (Saved)' : ''}`}
                              className={`w-7 h-7 rounded-md border text-[11.5px] font-bold cursor-pointer ${cls} ${!row.marked && selected ? 'opacity-60' : ''}`}
                            >
                              {short}
                            </button>
                          );
                        })}
                      </div>
                    </td>
                    <td className="py-2.5 px-2.5 text-center">
                      <input
                        type="number"
                        min={0}
                        disabled={!canEdit}
                        value={d.late_minutes}
                        onChange={(e) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [row.employee_id]: { ...d, late_minutes: e.target.value },
                          }))
                        }
                        className="w-16 px-2 py-1 text-[12.5px] font-mono text-center border border-amber-200 rounded-md bg-white"
                      />
                      {previewLate > 0 && (
                        <div className="text-[10.5px] font-mono text-amber-700 mt-0.5">
                          −{formatCurrency(previewLate, currency)}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-2.5 text-center">
                      <input
                        type="number"
                        min={0}
                        step="0.25"
                        disabled={!canEdit}
                        value={d.ot_hours}
                        onChange={(e) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [row.employee_id]: { ...d, ot_hours: e.target.value },
                          }))
                        }
                        className="w-16 px-2 py-1 text-[12.5px] font-mono text-center border border-emerald-200 rounded-md bg-white"
                      />
                      {previewOt > 0 && (
                        <div className="text-[10.5px] font-mono text-emerald-700 mt-0.5">
                          +{formatCurrency(previewOt, currency)}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <div className={`font-mono font-bold ${row.today_net >= 0 ? 'text-slate-900' : 'text-rose-700'}`}>
                        {formatCurrency(row.today_net, currency)}
                      </div>
                      {row.today_advance > 0 && (
                        <div className="text-[10.5px] font-mono text-rose-700">
                          Adv −{formatCurrency(row.today_advance, currency)}
                        </div>
                      )}
                      {row.today_bonus > 0 && (
                        <div className="text-[10.5px] font-mono text-emerald-700">
                          Bonus +{formatCurrency(row.today_bonus, currency)}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <div className={`font-mono font-bold ${row.month_net_payable >= 0 ? 'text-[#172554]' : 'text-rose-700'}`}>
                        {formatCurrency(row.month_net_payable, currency)}
                      </div>
                      <div className="text-[10.5px] text-slate-500">
                        Paid: {formatCurrency(row.month_paid, currency)}
                      </div>
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        {canEdit && (
                          <>
                            <button
                              type="button"
                              disabled={savingId === row.employee_id}
                              onClick={() => void saveRow(row)}
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11.5px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-md cursor-pointer disabled:opacity-60"
                              title="Save Status, Late & Overtime"
                            >
                              <Check className="w-3.5 h-3.5" /> Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setAdvTarget({ id: row.employee_id, name: row.full_name, type: 'Advance' })}
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11.5px] font-semibold bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-md cursor-pointer"
                              title="Give Cash Advance (Peshgi)"
                            >
                              <Minus className="w-3 h-3" /> Cash
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => onOpenEmployeeLedger(row.employee_id)}
                          className="inline-flex items-center gap-1 px-2 py-1 text-[11.5px] font-semibold bg-slate-100 hover:bg-blue-50 hover:text-[#1D4ED8] text-slate-700 rounded-md cursor-pointer"
                          title="Open Full Ledger"
                        >
                          <BookOpen className="w-3.5 h-3.5" /> Ledger
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {advTarget && (
        <QuickLedgerEntryModal
          open={Boolean(advTarget)}
          onClose={() => setAdvTarget(null)}
          employeeId={advTarget.id}
          employeeName={advTarget.name}
          initialType={advTarget.type}
          initialDate={date}
          methods={methods}
          currency={currency}
          onSaved={() => void loadHisab()}
          onToast={onToast}
        />
      )}
    </div>
  );
}
