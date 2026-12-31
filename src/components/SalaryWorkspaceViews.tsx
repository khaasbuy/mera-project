import { useEffect, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Download,
  Edit3,
  Eye,
  Lock,
  Printer,
  ShieldCheck,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { EmployeeAvatar } from './EmployeeAvatar';
import { BulkCheckbox } from './ui/BulkActionBar';
import { StatusText } from './ui/StatusText';
import { formatCurrency } from '../lib/erpMath';
import { exportSalarySlipPDF, exportSalaryStatementExcel } from '../lib/exports';
import { printDocument } from '../lib/print';
import type { CompanySettings, SalaryPayment } from '../types/erp';

export type SalaryViewMode = 'cards' | 'split' | 'sheet';

export interface ParsedSalaryBreakdown {
  baseSalary: number;
  dailySalary: number;
  salaryDivisor: number;
  otDivisor: number;
  lateDivisor: number;
  otHourlyRate: number;
  lateHourlyRate: number;
  presentDays: number;
  absentDays: number;
  halfDays: number;
  paidLeaveDays: number;
  unpaidLeaveDays: number;
  holidayDays: number;
  lateDays: number;
  lateMinutes: number;
  lateHours: number;
  lateDeduction: number;
  otHours: number;
  otAmount: number;
  leaveDeduction: number;
  absentHalfDeduction: number;
  allowancesAndBonus: number;
  advanceAmount: number;
  otherDeductions: number;
  manualAdjustment: number;
  netSalary: number;
  paidAmount: number;
  remainingAmount: number;
  isLocked: boolean;
}

export function parseSalaryBreakdown(s: SalaryPayment): ParsedSalaryBreakdown {
  let snap: Record<string, unknown> = {};
  try {
    snap = JSON.parse(String(s.policy_snapshot_json || '{}')) as Record<string, unknown>;
  } catch {
    snap = {};
  }
  const baseSalary = Number(s.base_salary || s.amount || 0);
  const salaryDivisor = Math.max(1, Number(snap.salary_divisor || s.working_days || 30));
  const otDivisor = Number(snap.overtime_divisor ?? 6);
  const lateDivisor = Math.max(0.5, Number(snap.late_deduction_divisor ?? 8));
  const dailySalary =
    Number(snap.daily_salary || 0) > 0
      ? Number(snap.daily_salary)
      : Math.round((baseSalary / salaryDivisor) * 100) / 100;
  const otHourlyRate =
    Number(snap.overtime_hourly_rate || 0) > 0
      ? Number(snap.overtime_hourly_rate)
      : otDivisor > 0
        ? Math.round((dailySalary / otDivisor) * 100) / 100
        : Number(s.ot_rate || 0);
  const lateHourlyRate =
    Number(snap.late_hourly_rate || 0) > 0
      ? Number(snap.late_hourly_rate)
      : Math.round((dailySalary / lateDivisor) * 100) / 100;

  const lateMinutes = Number(s.late_minutes || 0);
  const lateHours = Math.round((lateMinutes / 60) * 100) / 100;
  const lateDeduction = Number(s.late_deduction || 0);
  const leaveDeduction = Number(s.leave_deduction || 0);
  const attendanceDeduction = Number(s.attendance_deduction || 0);
  const absentHalfDeduction = Math.max(
    0,
    Math.round((attendanceDeduction - lateDeduction - leaveDeduction) * 100) / 100
  );
  const allowancesAndBonus =
    Math.round((Number(s.other_allowances || 0) + Number(s.bonus || 0)) * 100) / 100;
  const otherDeductions =
    Math.round((Number(s.other_deductions || 0) + Number(s.deductions || 0)) * 100) / 100;
  const advanceAmount = Number(s.advance_amount || 0);
  const paidAmount = Number(s.amount || 0);
  const remainingAmount = Number(s.remaining_salary || 0);
  const netSalary = Number(s.net_salary ?? paidAmount + remainingAmount);

  return {
    baseSalary,
    dailySalary,
    salaryDivisor,
    otDivisor,
    lateDivisor,
    otHourlyRate,
    lateHourlyRate,
    presentDays: Number(s.present_days || 0),
    absentDays: Number(s.absent_days || 0),
    halfDays: Number(s.half_days || 0),
    paidLeaveDays: Number(s.paid_leave_days || 0),
    unpaidLeaveDays: Number(s.unpaid_leave_days || 0),
    holidayDays: Number(s.holiday_days || 0),
    lateDays: Number(s.late_days || 0),
    lateMinutes,
    lateHours,
    lateDeduction,
    otHours: Number(s.ot_hours || 0),
    otAmount: Number(s.ot_amount || 0),
    leaveDeduction,
    absentHalfDeduction,
    allowancesAndBonus,
    advanceAmount,
    otherDeductions,
    manualAdjustment: Number(s.manual_adjustment || 0),
    netSalary,
    paidAmount,
    remainingAmount,
    isLocked: Number(s.is_locked || 0) === 1,
  };
}

interface ActionHandlers {
  currency: string;
  settings: Partial<CompanySettings>;
  canEditSalaries: boolean;
  canApproveSalaries: boolean;
  onOpenDetails: (s: SalaryPayment) => void;
  onEdit: (s: SalaryPayment) => void;
  onWorkflow: (id: number, action: 'approve' | 'finalize') => void;
  onRequestUnlock: (s: SalaryPayment) => void;
  onRequestDelete: (s: SalaryPayment) => void;
}

function StatementDetailContent({
  salary: s,
  currency,
  settings,
  canEditSalaries,
  canApproveSalaries,
  onOpenDetails,
  onEdit,
  onWorkflow,
  onRequestUnlock,
  onRequestDelete,
}: { salary: SalaryPayment } & ActionHandlers) {
  const b = parseSalaryBreakdown(s);
  const formulaNote =
    b.otDivisor === b.lateDivisor
      ? `Daily = Basic ÷ ${b.salaryDivisor} · Hourly (OT & Late) = Daily ÷ ${b.lateDivisor}`
      : `Daily = Basic ÷ ${b.salaryDivisor} · OT = Daily ÷ ${b.otDivisor} · Late = Daily ÷ ${b.lateDivisor}`;

  return (
    <div className="space-y-5">
      {/* Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/80">
          <div className="text-[11.5px] text-slate-500">Daily Salary</div>
          <div className="font-mono tabular-nums font-bold text-[#172554] text-[15px] mt-0.5">
            {formatCurrency(b.dailySalary, currency)}
          </div>
          <div className="text-[11px] text-slate-500">÷ {b.salaryDivisor} days</div>
        </div>
        <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/80">
          <div className="text-[11.5px] text-slate-500">Hourly Rate</div>
          <div className="font-mono tabular-nums font-bold text-[#1D4ED8] text-[15px] mt-0.5">
            {formatCurrency(b.lateHourlyRate, currency)}/hr
          </div>
          <div className="text-[11px] text-slate-500">
            {b.otDivisor === b.lateDivisor
              ? `OT & Late ÷ ${b.lateDivisor}`
              : `OT ÷ ${b.otDivisor} · Late ÷ ${b.lateDivisor}`}
          </div>
        </div>
        <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/80">
          <div className="text-[11.5px] text-slate-500">Overtime Added</div>
          <div className="font-mono tabular-nums font-bold text-emerald-700 text-[15px] mt-0.5">
            +{formatCurrency(b.otAmount, currency)}
          </div>
          <div className="text-[11px] text-slate-500 font-mono tabular-nums">{b.otHours}h</div>
        </div>
        <div className="p-3 rounded-lg bg-slate-50 border border-slate-200/80">
          <div className="text-[11.5px] text-slate-500">Final Payable</div>
          <div className="font-mono tabular-nums font-bold text-[#172554] text-[15px] mt-0.5">
            {formatCurrency(b.netSalary, currency)}
          </div>
          <div className="text-[11px] text-slate-500 font-mono tabular-nums">
            Bal: {formatCurrency(b.remainingAmount, currency)}
          </div>
        </div>
      </div>

      {/* Attendance & Leave Strip */}
      <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 py-3 border-y border-slate-200 text-center">
        <div>
          <div className="text-[11px] text-slate-500">Present</div>
          <div className="font-mono tabular-nums font-semibold text-emerald-700 text-[14px]">{b.presentDays}</div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Absent</div>
          <div className="font-mono tabular-nums font-semibold text-rose-700 text-[14px]">{b.absentDays}</div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Half Day</div>
          <div className="font-mono tabular-nums font-semibold text-orange-600 text-[14px]">{b.halfDays}</div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Paid Leave</div>
          <div className="font-mono tabular-nums font-semibold text-[#1D4ED8] text-[14px]">{b.paidLeaveDays}</div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Unpaid Leave</div>
          <div className="font-mono tabular-nums font-semibold text-amber-700 text-[14px]">{b.unpaidLeaveDays}</div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Late Days</div>
          <div className="font-mono tabular-nums font-semibold text-rose-700 text-[14px]">{b.lateDays}</div>
        </div>
      </div>

      {/* 14-Item Clean Statement */}
      <div className="divide-y divide-slate-100 text-[13px]">
        <div className="flex justify-between py-2">
          <span className="text-slate-600">Basic Monthly Salary</span>
          <span className="font-mono tabular-nums font-medium text-slate-900">{formatCurrency(b.baseSalary, currency)}</span>
        </div>
        <div className="flex justify-between py-2">
          <span className="text-slate-600">
            Overtime Payment <span className="text-slate-400 text-[11.5px]">({b.otHours}h × {formatCurrency(b.otHourlyRate, currency)}/hr)</span>
          </span>
          <span className="font-mono tabular-nums font-medium text-emerald-700">+{formatCurrency(b.otAmount, currency)}</span>
        </div>
        <div className="flex justify-between py-2">
          <span className="text-slate-600">Allowances &amp; Bonus</span>
          <span className="font-mono tabular-nums font-medium text-emerald-700">+{formatCurrency(b.allowancesAndBonus, currency)}</span>
        </div>
        <div className="flex justify-between py-2">
          <span className="text-slate-600">
            Late Deduction <span className="text-slate-400 text-[11.5px]">({b.lateHours}h / {b.lateMinutes}m)</span>
          </span>
          <span className="font-mono tabular-nums font-medium text-rose-700">−{formatCurrency(b.lateDeduction, currency)}</span>
        </div>
        <div className="flex justify-between py-2">
          <span className="text-slate-600">
            Unpaid Leave Deduction <span className="text-slate-400 text-[11.5px]">({b.unpaidLeaveDays}d unpaid · {b.paidLeaveDays}d paid)</span>
          </span>
          <span className="font-mono tabular-nums font-medium text-rose-700">−{formatCurrency(b.leaveDeduction, currency)}</span>
        </div>
        {b.absentHalfDeduction > 0 && (
          <div className="flex justify-between py-2">
            <span className="text-slate-600">
              Absent / Half-Day Deduction <span className="text-slate-400 text-[11.5px]">({b.absentDays}A · {b.halfDays}HD)</span>
            </span>
            <span className="font-mono tabular-nums font-medium text-rose-700">−{formatCurrency(b.absentHalfDeduction, currency)}</span>
          </div>
        )}
        <div className="flex justify-between py-2">
          <span className="text-slate-600">Advances Taken</span>
          <span className="font-mono tabular-nums font-medium text-rose-700">−{formatCurrency(b.advanceAmount, currency)}</span>
        </div>
        {b.otherDeductions > 0 && (
          <div className="flex justify-between py-2">
            <span className="text-slate-600">Other Deductions</span>
            <span className="font-mono tabular-nums font-medium text-rose-700">−{formatCurrency(b.otherDeductions, currency)}</span>
          </div>
        )}
        {Math.abs(b.manualAdjustment) >= 0.01 && (
          <div className="flex justify-between py-2">
            <span className="text-slate-600">Manual Adjustment</span>
            <span className={`font-mono tabular-nums font-medium ${b.manualAdjustment >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
              {b.manualAdjustment >= 0 ? '+' : '−'}{formatCurrency(Math.abs(b.manualAdjustment), currency)}
            </span>
          </div>
        )}
        <div className="flex justify-between py-3 font-bold text-[#172554] text-[14.5px] border-t border-slate-300">
          <span>Final Payable Salary</span>
          <span className="font-mono tabular-nums">{formatCurrency(b.netSalary, currency)}</span>
        </div>
        <div className="flex justify-between py-2 text-[12.5px]">
          <span className="text-slate-500">Paid: <strong className="font-mono tabular-nums text-emerald-700">{formatCurrency(b.paidAmount, currency)}</strong></span>
          <span className="text-slate-500">Remaining: <strong className="font-mono tabular-nums text-amber-700">{formatCurrency(b.remainingAmount, currency)}</strong></span>
        </div>
      </div>

      <p className="text-[11.5px] text-slate-500">{formulaNote}</p>

      {/* Actions */}
      <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-200">
        <button
          type="button"
          onClick={() => onOpenDetails(s)}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-medium border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 rounded-lg cursor-pointer whitespace-nowrap"
        >
          <Eye className="w-3.5 h-3.5" /> Full History
        </button>
        <button
          type="button"
          onClick={() => printDocument({ kind: 'salary-slip', salary: s, settings })}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-medium border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 rounded-lg cursor-pointer whitespace-nowrap"
        >
          <Printer className="w-3.5 h-3.5" /> Print
        </button>
        <button
          type="button"
          onClick={() => exportSalarySlipPDF(s, settings)}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-medium border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 rounded-lg cursor-pointer whitespace-nowrap"
        >
          <Download className="w-3.5 h-3.5" /> PDF
        </button>
        <button
          type="button"
          onClick={() => exportSalaryStatementExcel([s])}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-medium border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 rounded-lg cursor-pointer whitespace-nowrap"
        >
          <Download className="w-3.5 h-3.5" /> Excel
        </button>
        {canEditSalaries && !b.isLocked && (
          <button
            type="button"
            onClick={() => onEdit(s)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Edit3 className="w-3.5 h-3.5" /> Edit
          </button>
        )}
        {canApproveSalaries && !b.isLocked && s.approval_status !== 'Approved' && (
          <button
            type="button"
            onClick={() => onWorkflow(s.id, 'approve')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-medium border border-emerald-200 bg-white hover:bg-emerald-50 text-emerald-700 rounded-lg cursor-pointer whitespace-nowrap"
          >
            <ShieldCheck className="w-3.5 h-3.5" /> Approve
          </button>
        )}
        {canApproveSalaries && !b.isLocked && (
          <button
            type="button"
            onClick={() => onWorkflow(s.id, 'finalize')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-medium border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Lock className="w-3.5 h-3.5" /> Lock
          </button>
        )}
        {canApproveSalaries && b.isLocked && (
          <button
            type="button"
            onClick={() => onRequestUnlock(s)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-medium border border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-800 rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Unlock className="w-3.5 h-3.5" /> Unlock
          </button>
        )}
        {canEditSalaries && !b.isLocked && (
          <button
            type="button"
            onClick={() => onRequestDelete(s)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-medium text-rose-700 hover:bg-rose-50 rounded-lg cursor-pointer whitespace-nowrap ml-auto"
          >
            <Trash2 className="w-3.5 h-3.5" /> Delete
          </button>
        )}
      </div>
    </div>
  );
}

/* ==================== VIEW 1: CLEAN CARDS + SLIDE-IN QUICK DRAWER ==================== */
export function SalaryCardsView({
  items,
  selectedIds,
  onToggleSelect,
  emptyMessage,
  ...handlers
}: {
  items: SalaryPayment[];
  selectedIds: (id: number) => boolean;
  onToggleSelect: (id: number) => void;
  emptyMessage: string;
} & ActionHandlers) {
  const [drawerSalaryId, setDrawerSalaryId] = useState<number | null>(null);
  const drawerSalary = items.find((r) => r.id === drawerSalaryId) || null;

  useEffect(() => {
    if (!drawerSalaryId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawerSalaryId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerSalaryId]);

  if (items.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-[13.5px] text-slate-500">
        {emptyMessage}
      </div>
    );
  }

  return (
    <>
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {items.map((s) => {
          const b = parseSalaryBreakdown(s);
          const paidPct = b.netSalary > 0 ? Math.min(100, Math.round((b.paidAmount / b.netSalary) * 100)) : 100;
          const totalCut = b.lateDeduction + b.leaveDeduction + b.absentHalfDeduction + b.otherDeductions;
          return (
            <div
              key={s.id}
              onClick={() => setDrawerSalaryId(s.id)}
              className={`bg-white border rounded-xl p-4 transition-colors cursor-pointer flex flex-col gap-3.5 hover:border-[#1D4ED8]/60 ${
                selectedIds(s.id) ? 'border-[#1D4ED8] bg-blue-50/20' : 'border-slate-200'
              }`}
            >
              {/* Top row */}
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div onClick={(e) => e.stopPropagation()}>
                    <BulkCheckbox
                      checked={selectedIds(s.id)}
                      onChange={() => onToggleSelect(s.id)}
                      ariaLabel={`Select ${s.employee_name} ${s.month_label}`}
                    />
                  </div>
                  <EmployeeAvatar name={s.employee_name} photoDataUrl={s.employee_photo_data_url} size="sm" />
                  <div className="min-w-0">
                    <div className="font-semibold text-[#172554] text-[14.5px] truncate">{s.employee_name}</div>
                    <div className="text-[12px] text-slate-500 truncate">
                      {s.month_label} · {s.salary_type || 'Monthly'} · {b.isLocked ? 'Locked' : s.approval_status || 'Draft'}
                    </div>
                  </div>
                </div>
                <StatusText status={s.status} />
              </div>

              {/* Net Payable */}
              <div className="flex items-baseline justify-between pt-2 border-t border-slate-100">
                <span className="text-[12px] text-slate-500">Final Payable</span>
                <span className="font-mono tabular-nums text-[20px] font-bold text-[#172554]">
                  {formatCurrency(b.netSalary, handlers.currency)}
                </span>
              </div>

              {/* Compact 4-stat hairline row */}
              <div className="grid grid-cols-4 gap-2 pt-2 border-t border-slate-100 text-[11.5px]">
                <div>
                  <span className="text-slate-400 block">P / A / L</span>
                  <span className="font-mono tabular-nums font-semibold text-slate-700">
                    {b.presentDays}/{b.absentDays}/{b.paidLeaveDays + b.unpaidLeaveDays}
                  </span>
                </div>
                <div>
                  <span className="text-slate-400 block">OT (+)</span>
                  <span className="font-mono tabular-nums font-semibold text-emerald-700">
                    {b.otAmount > 0 ? `+${formatCurrency(b.otAmount, handlers.currency)}` : '—'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-400 block">Cuts (−)</span>
                  <span className="font-mono tabular-nums font-semibold text-rose-700">
                    {totalCut > 0 ? `−${formatCurrency(totalCut, handlers.currency)}` : '—'}
                  </span>
                </div>
                <div>
                  <span className="text-slate-400 block">Advance</span>
                  <span className="font-mono tabular-nums font-semibold text-amber-700">
                    {b.advanceAmount > 0 ? `−${formatCurrency(b.advanceAmount, handlers.currency)}` : '—'}
                  </span>
                </div>
              </div>

              {/* Payment progress line */}
              <div className="space-y-1">
                <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                  <div
                    className={`h-full rounded-full ${b.remainingAmount <= 0.01 ? 'bg-emerald-600' : 'bg-[#1D4ED8]'}`}
                    style={{ width: `${paidPct}%` }}
                  />
                </div>
                <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-500">
                  <span>Paid {formatCurrency(b.paidAmount, handlers.currency)}</span>
                  <span className={b.remainingAmount > 0.01 ? 'text-amber-700 font-semibold' : 'text-emerald-700'}>
                    {b.remainingAmount > 0.01 ? `Bal ${formatCurrency(b.remainingAmount, handlers.currency)}` : 'Settled'}
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Slide-in Quick Detail Drawer */}
      {drawerSalary && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-900/35"
          onClick={() => setDrawerSalaryId(null)}
        >
          <aside
            className="w-full max-w-[540px] bg-white h-full overflow-y-auto border-l border-slate-200 p-6 flex flex-col gap-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-200">
              <div className="flex items-center gap-3 min-w-0">
                <EmployeeAvatar
                  name={drawerSalary.employee_name}
                  photoDataUrl={drawerSalary.employee_photo_data_url}
                  size="md"
                />
                <div className="min-w-0">
                  <h3 className="text-[18px] font-bold text-[#172554] truncate">
                    {drawerSalary.employee_name}
                  </h3>
                  <p className="text-[12.5px] text-slate-500 truncate">
                    {drawerSalary.employee_code} · {drawerSalary.month_label} · {drawerSalary.salary_type || 'Monthly'} ·{' '}
                    {Number(drawerSalary.is_locked || 0) === 1 ? 'Locked' : drawerSalary.approval_status || 'Draft'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDrawerSalaryId(null)}
                aria-label="Close salary drawer"
                className="p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <StatementDetailContent salary={drawerSalary} {...handlers} />
          </aside>
        </div>
      )}
    </>
  );
}

/* ==================== VIEW 2: SPLIT MASTER–DETAIL WORKSPACE ==================== */
export function SalarySplitWorkspaceView({
  items,
  selectedIds,
  onToggleSelect,
  emptyMessage,
  ...handlers
}: {
  items: SalaryPayment[];
  selectedIds: (id: number) => boolean;
  onToggleSelect: (id: number) => void;
  emptyMessage: string;
} & ActionHandlers) {
  const [activeId, setActiveId] = useState<number | null>(items[0]?.id ?? null);
  const activeSalary = items.find((r) => r.id === activeId) || items[0] || null;

  useEffect(() => {
    if (items.length > 0 && !items.some((r) => r.id === activeId)) {
      setActiveId(items[0].id);
    }
  }, [items, activeId]);

  if (items.length === 0) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-[13.5px] text-slate-500">
        {emptyMessage}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[320px_1fr] gap-4 items-start">
      {/* Left Employee Rail */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden lg:sticky lg:top-4">
        <div className="px-4 py-3 border-b border-slate-200 text-[12px] font-semibold text-slate-600 flex justify-between">
          <span>Employees ({items.length})</span>
          <span>Net Payable</span>
        </div>
        <div className="divide-y divide-slate-100 max-h-[640px] overflow-y-auto">
          {items.map((s) => {
            const isActive = activeSalary?.id === s.id;
            const b = parseSalaryBreakdown(s);
            return (
              <div
                key={s.id}
                onClick={() => setActiveId(s.id)}
                className={`px-3.5 py-3 flex items-center gap-2.5 cursor-pointer transition-colors ${
                  isActive ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                }`}
              >
                <div onClick={(e) => e.stopPropagation()}>
                  <BulkCheckbox
                    checked={selectedIds(s.id)}
                    onChange={() => onToggleSelect(s.id)}
                    ariaLabel={`Select ${s.employee_name}`}
                  />
                </div>
                <EmployeeAvatar name={s.employee_name} photoDataUrl={s.employee_photo_data_url} size="xs" />
                <div className="min-w-0 flex-1">
                  <div className={`text-[13px] font-semibold truncate ${isActive ? 'text-[#1D4ED8]' : 'text-slate-900'}`}>
                    {s.employee_name}
                  </div>
                  <div className="text-[11px] text-slate-500 truncate">
                    {s.month_label} · {b.isLocked ? 'Locked' : s.approval_status || 'Draft'}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="font-mono tabular-nums text-[12.5px] font-bold text-[#172554]">
                    {formatCurrency(b.netSalary, handlers.currency)}
                  </div>
                  <div className={`text-[10.5px] font-mono tabular-nums ${b.remainingAmount > 0.01 ? 'text-amber-700' : 'text-emerald-700'}`}>
                    {b.remainingAmount > 0.01 ? `Bal ${formatCurrency(b.remainingAmount, handlers.currency)}` : 'Paid'}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Right Focused Detail Workspace */}
      {activeSalary && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200">
            <div className="flex items-center gap-3 min-w-0">
              <EmployeeAvatar
                name={activeSalary.employee_name}
                photoDataUrl={activeSalary.employee_photo_data_url}
                size="md"
              />
              <div className="min-w-0">
                <h3 className="text-[18px] font-bold text-[#172554] truncate">
                  {activeSalary.employee_name}
                </h3>
                <p className="text-[12.5px] text-slate-500 truncate">
                  {activeSalary.employee_code} · {activeSalary.designation} · {activeSalary.month_label} ·{' '}
                  {Number(activeSalary.is_locked || 0) === 1 ? 'Locked' : activeSalary.approval_status || 'Draft'}
                </p>
              </div>
            </div>
            <StatusText status={activeSalary.status} />
          </div>
          <StatementDetailContent salary={activeSalary} {...handlers} />
        </div>
      )}
    </div>
  );
}

/* ==================== VIEW 3: COMPACT EXCEL SHEET WITH EXPANDABLE ROWS ==================== */
export function SalaryCompactSheetView({
  items,
  selectedIds,
  pageAllSelected,
  pageSomeSelected,
  onTogglePage,
  onToggleSelect,
  emptyMessage,
  footer,
  ...handlers
}: {
  items: SalaryPayment[];
  selectedIds: (id: number) => boolean;
  pageAllSelected: boolean;
  pageSomeSelected: boolean;
  onTogglePage: () => void;
  onToggleSelect: (id: number) => void;
  emptyMessage: string;
  footer?: React.ReactNode;
} & ActionHandlers) {
  const [expandedId, setExpandedId] = useState<number | null>(null);

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="overflow-x-auto erp-scroll">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-[11.5px] font-semibold text-slate-600 whitespace-nowrap">
              <th className="py-2.5 pl-3 pr-1 w-9">
                <BulkCheckbox
                  checked={pageAllSelected}
                  indeterminate={pageSomeSelected}
                  onChange={onTogglePage}
                  ariaLabel="Select all salary records on this page"
                />
              </th>
              <th className="py-2.5 px-1 w-7" aria-label="Expand row" />
              <th className="py-2.5 px-2 erp-sticky-left">Employee</th>
              <th className="py-2.5 px-2">Month</th>
              <th className="py-2.5 px-2 text-center">P / A / L</th>
              <th className="py-2.5 px-2 text-right">Basic</th>
              <th className="py-2.5 px-2 text-right">OT (+)</th>
              <th className="py-2.5 px-2 text-right">Late (−)</th>
              <th className="py-2.5 px-2 text-right">Leave (−)</th>
              <th className="py-2.5 px-2 text-right">Advance</th>
              <th className="py-2.5 px-2 text-right">Final Net</th>
              <th className="py-2.5 px-2 text-right">Paid / Bal.</th>
              <th className="py-2.5 px-2">Status</th>
              <th className="py-2.5 px-2.5 text-right erp-sticky-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-[12.5px]">
            {items.length === 0 ? (
              <tr>
                <td colSpan={14} className="py-10 px-5 text-center text-slate-500">
                  {emptyMessage}
                </td>
              </tr>
            ) : (
              items.map((s) => {
                const b = parseSalaryBreakdown(s);
                const expanded = expandedId === s.id;
                return (
                  <FragmentRow
                    key={s.id}
                    salary={s}
                    breakdown={b}
                    expanded={expanded}
                    selected={selectedIds(s.id)}
                    onToggleExpand={() => setExpandedId(expanded ? null : s.id)}
                    onToggleSelect={() => onToggleSelect(s.id)}
                    {...handlers}
                  />
                );
              })
            )}
          </tbody>
        </table>
      </div>
      {footer}
    </div>
  );
}

function FragmentRow({
  salary: s,
  breakdown: b,
  expanded,
  selected,
  onToggleExpand,
  onToggleSelect,
  currency,
  settings,
  canEditSalaries,
  canApproveSalaries,
  onOpenDetails,
  onEdit,
  onWorkflow,
  onRequestUnlock,
  onRequestDelete,
}: {
  salary: SalaryPayment;
  breakdown: ParsedSalaryBreakdown;
  expanded: boolean;
  selected: boolean;
  onToggleExpand: () => void;
  onToggleSelect: () => void;
} & ActionHandlers) {
  return (
    <>
      <tr className={`hover:bg-slate-50/90 transition-colors ${selected ? 'bg-blue-50/50' : ''} ${expanded ? 'bg-slate-50/70' : ''}`}>
        <td className="py-2.5 pl-3 pr-1 w-9">
          <BulkCheckbox
            checked={selected}
            onChange={onToggleSelect}
            ariaLabel={`Select ${s.employee_name} ${s.month_label}`}
          />
        </td>
        <td className="py-2.5 px-1 w-7">
          <button
            type="button"
            onClick={onToggleExpand}
            aria-label={expanded ? `Collapse ${s.employee_name}` : `Expand ${s.employee_name}`}
            className="p-1 rounded text-slate-400 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
          >
            {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          </button>
        </td>
        <td
          onClick={onToggleExpand}
          className="py-2.5 px-2 erp-sticky-left max-w-[190px] cursor-pointer"
        >
          <div className="flex items-center gap-2 min-w-0">
            <EmployeeAvatar name={s.employee_name} photoDataUrl={s.employee_photo_data_url} size="xs" />
            <div className="min-w-0">
              <div className="font-semibold text-slate-900 truncate">{s.employee_name}</div>
              <div className="text-[10.5px] text-slate-500 truncate">{s.designation}</div>
            </div>
          </div>
        </td>
        <td className="py-2.5 px-2 whitespace-nowrap">
          <div className="font-medium text-slate-800">{s.month_label}</div>
          <div className="text-[10.5px] text-slate-500">{s.salary_type || 'Monthly'}</div>
        </td>
        <td className="py-2.5 px-2 text-center font-mono tabular-nums whitespace-nowrap text-[12px]">
          <span className="text-emerald-700 font-semibold">{b.presentDays}</span>
          <span className="text-slate-300 mx-0.5">/</span>
          <span className={b.absentDays > 0 ? 'text-rose-700 font-semibold' : 'text-slate-400'}>{b.absentDays}</span>
          <span className="text-slate-300 mx-0.5">/</span>
          <span className="text-[#1D4ED8] font-medium">{b.paidLeaveDays + b.unpaidLeaveDays}</span>
        </td>
        <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
          {formatCurrency(b.baseSalary, currency)}
        </td>
        <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
          {b.otAmount > 0 ? (
            <span className="text-emerald-700 font-semibold">+{formatCurrency(b.otAmount, currency)}</span>
          ) : (
            <span className="text-slate-300">—</span>
          )}
        </td>
        <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
          {b.lateDeduction > 0 ? (
            <span className="text-rose-700 font-semibold">−{formatCurrency(b.lateDeduction, currency)}</span>
          ) : (
            <span className="text-slate-300">—</span>
          )}
        </td>
        <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
          {b.leaveDeduction > 0 ? (
            <span className="text-rose-700 font-semibold">−{formatCurrency(b.leaveDeduction, currency)}</span>
          ) : (
            <span className="text-slate-300">—</span>
          )}
        </td>
        <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
          {b.advanceAmount > 0 ? (
            <span className="text-amber-700 font-semibold">−{formatCurrency(b.advanceAmount, currency)}</span>
          ) : (
            <span className="text-slate-300">—</span>
          )}
        </td>
        <td className="py-2.5 px-2 text-right font-mono tabular-nums font-bold text-[#172554] whitespace-nowrap">
          {formatCurrency(b.netSalary, currency)}
        </td>
        <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap text-[11.5px]">
          <div className="text-emerald-700 font-semibold">{formatCurrency(b.paidAmount, currency)}</div>
          <div className="text-amber-700">Bal: {formatCurrency(b.remainingAmount, currency)}</div>
        </td>
        <td className="py-2.5 px-2 whitespace-nowrap">
          <StatusText status={s.status} />
          <div className="text-[10.5px] text-slate-500 mt-0.5 flex items-center gap-1">
            {b.isLocked && <Lock className="w-2.5 h-2.5 text-slate-600" />}
            {s.approval_status || 'Draft'}{b.isLocked ? ' · Locked' : ''}
          </div>
        </td>
        <td className="py-2.5 px-2 text-right whitespace-nowrap erp-sticky-right">
          <div className="inline-flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => onOpenDetails(s)}
              title="View Details & History"
              className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5" />
            </button>
            {canEditSalaries && !b.isLocked && (
              <button
                type="button"
                onClick={() => onEdit(s)}
                title="Edit Salary"
                className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5" />
              </button>
            )}
            {canApproveSalaries && !b.isLocked && s.approval_status !== 'Approved' && (
              <button
                type="button"
                onClick={() => onWorkflow(s.id, 'approve')}
                title="Approve Salary"
                className="p-1.5 rounded-lg text-emerald-700 hover:bg-emerald-50 cursor-pointer"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
              </button>
            )}
            {canApproveSalaries && !b.isLocked && (
              <button
                type="button"
                onClick={() => onWorkflow(s.id, 'finalize')}
                title="Finalize & Lock"
                className="p-1.5 rounded-lg text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <Lock className="w-3.5 h-3.5" />
              </button>
            )}
            {canApproveSalaries && b.isLocked && (
              <button
                type="button"
                onClick={() => onRequestUnlock(s)}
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
              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => exportSalarySlipPDF(s, settings)}
              title="Download PDF Slip"
              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
            </button>
            {canEditSalaries && !b.isLocked && (
              <button
                type="button"
                onClick={() => onRequestDelete(s)}
                title="Delete Salary Record"
                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-700 hover:bg-rose-50 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </td>
      </tr>
      {expanded && (
        <tr className="bg-slate-50/70">
          <td colSpan={14} className="px-6 py-4 border-t border-slate-100">
            <StatementDetailContent
              salary={s}
              currency={currency}
              settings={settings}
              canEditSalaries={canEditSalaries}
              canApproveSalaries={canApproveSalaries}
              onOpenDetails={onOpenDetails}
              onEdit={onEdit}
              onWorkflow={onWorkflow}
              onRequestUnlock={onRequestUnlock}
              onRequestDelete={onRequestDelete}
            />
          </td>
        </tr>
      )}
    </>
  );
}
