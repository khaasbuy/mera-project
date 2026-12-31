import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Download,
  Lock,
  Printer,
  RefreshCw,
  Save,
  User,
} from 'lucide-react';
import { EmployeeAvatar } from './EmployeeAvatar';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { apiFetch } from '../lib/api';
import { monthKeyToLabel, toMonthKey } from '../lib/attendanceMath';
import { formatCurrency } from '../lib/erpMath';
import { exportSalarySlipPDF } from '../lib/exports';
import { printDocument } from '../lib/print';
import type {
  AttendanceSalaryPreview,
  CompanySettings,
  Employee,
  SalaryPayment,
} from '../types/erp';

interface EasyMonthlyPayrollProps {
  employees: Employee[];
  salaries: SalaryPayment[];
  settings: Partial<CompanySettings>;
  currency: string;
  canEditSalaries: boolean;
  onSaved: () => Promise<void> | void;
  onToast: (msg: string, tone?: 'success' | 'error') => void;
}

const PAYMENT_METHODS = ['Cash', 'Bank Transfer', 'JazzCash', 'EasyPaisa', 'Cheque'];

function round2(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

export function EasyMonthlyPayroll({
  employees,
  salaries,
  settings,
  currency,
  canEditSalaries,
  onSaved,
  onToast,
}: EasyMonthlyPayrollProps) {
  const activeEmployees = useMemo(
    () => employees.filter((e) => e.is_active !== 0),
    [employees]
  );

  const [selectedEmpId, setSelectedEmpId] = useState<string>(() => {
    const first = activeEmployees[0] ?? employees[0];
    return first ? String(first.id) : '';
  });
  const [monthKey, setMonthKey] = useState<string>(() => {
    // Default to current month, or latest existing salary month if none in current month
    const nowKey = toMonthKey();
    if (salaries.some((s) => s.month_key === nowKey)) return nowKey;
    const latest = salaries.find((s) => s.month_key && /^\d{4}-\d{2}$/.test(s.month_key));
    return latest?.month_key || nowKey;
  });

  const [preview, setPreview] = useState<AttendanceSalaryPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [payStatus, setPayStatus] = useState<'Pending' | 'Paid'>('Pending');
  const [paymentMethod, setPaymentMethod] = useState('Cash');
  const [paymentDate, setPaymentDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [loanOverride, setLoanOverride] = useState<string>('');
  const [loanManual, setLoanManual] = useState(false);
  const [confirmPaidStatus, setConfirmPaidStatus] = useState<'Paid' | null>(null);

  useEffect(() => {
    if (!selectedEmpId && (activeEmployees[0] || employees[0])) {
      setSelectedEmpId(String((activeEmployees[0] ?? employees[0]).id));
    }
  }, [activeEmployees, employees, selectedEmpId]);

  const selectedEmployee = useMemo(
    () => employees.find((e) => String(e.id) === selectedEmpId) || null,
    [employees, selectedEmpId]
  );

  const existingRecord = useMemo(
    () =>
      salaries.find(
        (s) =>
          String(s.employee_id) === selectedEmpId &&
          (s.month_key === monthKey || s.month_label === monthKeyToLabel(monthKey))
      ) || null,
    [salaries, selectedEmpId, monthKey]
  );

  const isLocked = Number(existingRecord?.is_locked || 0) === 1;

  const loadPreview = useCallback(async () => {
    if (!selectedEmpId || !/^\d{4}-\d{2}$/.test(monthKey)) {
      setPreview(null);
      return;
    }
    setLoading(true);
    try {
      const data = await apiFetch<AttendanceSalaryPreview>(
        `/api/payroll/preview-employee?employee_id=${encodeURIComponent(selectedEmpId)}&month=${encodeURIComponent(monthKey)}`
      );
      setPreview(data);
    } catch (err) {
      setPreview(null);
      onToast(err instanceof Error ? err.message : 'Failed to load payroll preview.', 'error');
    } finally {
      setLoading(false);
    }
  }, [selectedEmpId, monthKey, onToast]);

  useEffect(() => {
    void loadPreview();
  }, [loadPreview]);

  useEffect(() => {
    if (existingRecord) {
      setPayStatus(existingRecord.status === 'Paid' ? 'Paid' : 'Pending');
      setPaymentMethod(existingRecord.payment_method || 'Cash');
      setPaymentDate(existingRecord.payment_date || new Date().toISOString().slice(0, 10));
      if (Number(existingRecord.loan_deduction_manual || 0) === 1 || Number(existingRecord.loan_deduction || 0) > 0) {
        setLoanOverride(String(existingRecord.loan_deduction ?? 0));
        setLoanManual(Number(existingRecord.loan_deduction_manual || 0) === 1);
      } else {
        setLoanOverride('');
        setLoanManual(false);
      }
    } else {
      setPayStatus('Pending');
      setPaymentMethod('Cash');
      setPaymentDate(new Date().toISOString().slice(0, 10));
      setLoanOverride('');
      setLoanManual(false);
    }
  }, [existingRecord]);

  // Unified display model: locked records strictly read their immutable snapshot;
  // Draft/new records use live formula preview (and existing settled advances when Draft already deducted them).
  const display = useMemo(() => {
    if (existingRecord && isLocked) {
      let snap: Record<string, unknown> = {};
      try {
        snap = JSON.parse(String(existingRecord.policy_snapshot_json || '{}')) as Record<string, unknown>;
      } catch {
        snap = {};
      }
      const monthlySalary = Number(existingRecord.base_salary || selectedEmployee?.monthly_salary || 0);
      const salaryDivisor = Math.max(1, Number(snap.salary_divisor || existingRecord.working_days || 30));
      const otDivisor = Number(snap.overtime_divisor ?? 6);
      const lateDivisor = Math.max(0.5, Number(snap.late_deduction_divisor ?? 8));
      const leaveDaysFactor = Number(snap.leave_deduction_days ?? 1);
      const dailySalary =
        Number(snap.daily_salary || 0) > 0
          ? Number(snap.daily_salary)
          : round2(monthlySalary / salaryDivisor);
      const otRate = Number(existingRecord.ot_rate || snap.overtime_hourly_rate || 0);
      const lateHourlyRate = Number(snap.late_hourly_rate || round2(dailySalary / lateDivisor));
      const lateMinutes = Number(existingRecord.late_minutes || 0);
      const lateDeduction = Number(existingRecord.late_deduction || 0);
      const leaveDeduction = Number(existingRecord.leave_deduction || 0);
      const absentHalfDeduction = Math.max(
        0,
        round2(Number(existingRecord.attendance_deduction || 0) - lateDeduction - leaveDeduction)
      );
      const otHours = Number(existingRecord.ot_hours || 0);
      const otAmount = Number(existingRecord.ot_amount || 0);
      const bonusAndAllowances = round2(
        Number(existingRecord.bonus || 0) + Number(existingRecord.other_allowances || 0)
      );
      const advanceAmount = Number(existingRecord.advance_amount || 0);
      const loanDeduction = Number(existingRecord.loan_deduction || 0);
      const loanId = existingRecord.loan_id ?? null;
      const otherDeductions = round2(
        Number(existingRecord.other_deductions || 0) + Number(existingRecord.deductions || 0)
      );
      const netSalary = Number(
        existingRecord.net_salary ??
          Number(existingRecord.amount || 0) + Number(existingRecord.remaining_salary || 0)
      );
      return {
        monthlySalary,
        salaryDivisor,
        otDivisor,
        lateDivisor,
        leaveDaysFactor,
        dailySalary,
        presentDays: Number(existingRecord.present_days || 0),
        absentDays: Number(existingRecord.absent_days || 0),
        halfDays: Number(existingRecord.half_days || 0),
        paidLeaveDays: Number(existingRecord.paid_leave_days || 0),
        unpaidLeaveDays: Number(existingRecord.unpaid_leave_days || 0),
        holidayDays: Number(existingRecord.holiday_days || 0),
        lateDays: Number(existingRecord.late_days || 0),
        lateMinutes,
        lateHours: round2(lateMinutes / 60),
        lateHourlyRate,
        lateDeduction,
        otHours,
        otRate,
        otAmount,
        leaveDeduction,
        absentHalfDeduction,
        bonusAndAllowances,
        advanceAmount,
        loanId,
        loanDeduction,
        loanBalanceRemaining: null as number | null,
        otherDeductions,
        netSalary,
        paidAmount: Number(existingRecord.amount || 0),
        remainingAmount: Number(existingRecord.remaining_salary || 0),
      };
    }

    if (!preview || !preview.defaults) return null;
    const d = preview.defaults;
    const s = preview.summary;
    const monthlySalary = Number(preview.base_rate || selectedEmployee?.monthly_salary || 0);
    const salaryDivisor = Math.max(1, Number(d.salaryDivisor || preview.working_days || 30));
    const otDivisor = Number(d.overtimeDivisor ?? 6);
    const lateDivisor = Math.max(0.5, Number(d.lateDeductionDivisor ?? 8));
    const leaveDaysFactor = Number(d.leaveDeductionDays ?? 1);
    const dailySalary = Number(d.dailySalary || round2(monthlySalary / salaryDivisor));
    const lateMinutes = Number(d.lateMinutes || 0);
    const lateHours = round2(lateMinutes / 60);
    const lateHourlyRate = Number(d.lateRatePerHour || d.hourlyRate || round2(dailySalary / lateDivisor));
    const lateDeduction = Number(d.lateDeduction || 0);
    const otHours = Number(d.otHours || 0);
    const otRate = Number(d.otRate || 0);
    const otAmount = Number(d.otAmount || 0);
    const leaveDeduction = Number(d.leaveDeduction || 0);
    const absentHalfDeduction = Number(d.absentHalfDeduction || 0);
    const previewAdvance = Number(d.advanceAmount ?? preview.pending_advances_total ?? 0);
    // Avoid losing already-settled advances linked to an existing Draft salary row
    const advanceAmount =
      existingRecord && Number(existingRecord.advance_amount || 0) > previewAdvance
        ? Number(existingRecord.advance_amount || 0)
        : previewAdvance;
    const bonusAndAllowances = round2(
      Math.max(Number(d.bonus || 0), Number(existingRecord?.bonus || 0)) +
        Number(existingRecord?.other_allowances || 0)
    );
    const otherDeductions = round2(
      Math.max(Number(d.otherDeductions || 0), Number(existingRecord?.other_deductions || 0)) +
        Number(existingRecord?.deductions || 0)
    );
    const activeLoan = preview.active_loan || null;
    const defaultLoanDed = Number(
      d.loanDeduction ??
        (activeLoan ? Math.min(activeLoan.monthly_installment, activeLoan.outstanding_balance) : 0)
    );
    const maxLoanCap = activeLoan ? Number(activeLoan.outstanding_balance || 0) : 0;
    const rawLoanInput = loanOverride !== '' ? Number(loanOverride) : defaultLoanDed;
    const loanDeduction = activeLoan
      ? Math.max(0, round2(Math.min(Number.isFinite(rawLoanInput) ? rawLoanInput : defaultLoanDed, maxLoanCap)))
      : 0;
    const loanId = activeLoan?.id ?? d.loanId ?? null;
    const netSalary = Math.max(
      0,
      round2(
        monthlySalary +
          otAmount +
          bonusAndAllowances -
          lateDeduction -
          leaveDeduction -
          absentHalfDeduction -
          advanceAmount -
          loanDeduction -
          otherDeductions
      )
    );
    const paidAmount = payStatus === 'Paid' ? netSalary : 0;
    const remainingAmount = Math.max(0, round2(netSalary - paidAmount));

    return {
      monthlySalary,
      salaryDivisor,
      otDivisor,
      lateDivisor,
      leaveDaysFactor,
      dailySalary,
      presentDays: s.presentDays,
      absentDays: s.absentDays,
      halfDays: s.halfDays,
      paidLeaveDays: s.paidLeaveDays,
      unpaidLeaveDays: s.unpaidLeaveDays,
      holidayDays: s.holidayDays,
      lateDays: s.lateDays,
      lateMinutes,
      lateHours,
      lateHourlyRate,
      lateDeduction,
      otHours,
      otRate,
      otAmount,
      leaveDeduction,
      absentHalfDeduction,
      bonusAndAllowances,
      advanceAmount,
      loanId,
      loanDeduction,
      loanBalanceRemaining: activeLoan ? Number(activeLoan.outstanding_balance || 0) : null,
      otherDeductions,
      netSalary,
      paidAmount,
      remainingAmount,
    };
  }, [existingRecord, isLocked, preview, selectedEmployee, payStatus, loanOverride]);

  function buildSlipRecord(): SalaryPayment | null {
    if (!selectedEmployee || !display) return null;
    if (existingRecord && isLocked) return existingRecord;
    const monthLabel = monthKeyToLabel(monthKey);
    return {
      id: existingRecord?.id || 0,
      employee_id: selectedEmployee.id,
      employee_code: selectedEmployee.employee_code,
      employee_name: selectedEmployee.full_name,
      designation: selectedEmployee.designation,
      department: selectedEmployee.department,
      month_label: monthLabel,
      month_key: monthKey,
      payment_date: paymentDate,
      salary_type: selectedEmployee.salary_type || 'Monthly',
      base_salary: display.monthlySalary,
      working_days: display.salaryDivisor,
      present_days: display.presentDays,
      absent_days: display.absentDays,
      half_days: display.halfDays,
      paid_leave_days: display.paidLeaveDays,
      unpaid_leave_days: display.unpaidLeaveDays,
      holiday_days: display.holidayDays,
      late_days: display.lateDays,
      late_minutes: display.lateMinutes,
      late_deduction_rate: display.lateHourlyRate,
      late_deduction: display.lateDeduction,
      late_deduction_manual: 0,
      ot_hours: display.otHours,
      ot_rate: display.otRate,
      ot_amount: display.otAmount,
      normal_ot_hours: display.otHours,
      normal_ot_rate: display.otRate,
      normal_ot_amount: display.otAmount,
      holiday_ot_hours: 0,
      holiday_ot_rate: 0,
      holiday_ot_amount: 0,
      ot_manual: 0,
      leave_deduction: display.leaveDeduction,
      leave_deduction_manual: 0,
      other_allowances: 0,
      other_deductions: display.otherDeductions,
      attendance_deduction: round2(
        display.lateDeduction + display.leaveDeduction + display.absentHalfDeduction
      ),
      calculated_payable: display.monthlySalary,
      manual_adjustment: 0,
      adjustment_reason: '',
      bonus: display.bonusAndAllowances,
      advance_amount: display.advanceAmount,
      loan_id: display.loanId,
      loan_deduction: display.loanDeduction,
      loan_deduction_manual: loanManual ? 1 : 0,
      deductions: 0,
      net_salary: display.netSalary,
      amount: payStatus === 'Paid' ? display.netSalary : 0,
      remaining_salary: payStatus === 'Paid' ? 0 : display.netSalary,
      status: payStatus,
      payment_method: paymentMethod,
      approval_status: existingRecord?.approval_status || 'Draft',
      is_locked: existingRecord?.is_locked || 0,
      policy_snapshot_json: JSON.stringify({
        salary_divisor: display.salaryDivisor,
        overtime_divisor: display.otDivisor,
        late_deduction_divisor: display.lateDivisor,
        leave_deduction_days: display.leaveDaysFactor,
        daily_salary: display.dailySalary,
        overtime_hourly_rate: display.otRate,
        late_hourly_rate: display.lateHourlyRate,
      }),
      notes: '',
      created_at: existingRecord?.created_at || new Date().toISOString(),
    };
  }

  async function handleSave(overrideStatus?: 'Paid' | 'Pending') {
    if (!selectedEmployee || !display || isLocked) return;
    const nextStatus = overrideStatus ?? payStatus;
    const paidAmount = nextStatus === 'Paid' ? display.netSalary : 0;
    const payload = {
      employee_id: selectedEmployee.id,
      month_key: monthKey,
      month_label: monthKeyToLabel(monthKey),
      payment_date: paymentDate,
      salary_type: selectedEmployee.salary_type || 'Monthly',
      base_salary: display.monthlySalary,
      working_days: display.salaryDivisor,
      overtime_divisor: display.otDivisor,
      late_deduction_divisor: display.lateDivisor,
      use_advanced_formula: true,
      recalculate_from_attendance: false,
      present_days: display.presentDays,
      absent_days: display.absentDays,
      half_days: display.halfDays,
      paid_leave_days: display.paidLeaveDays,
      unpaid_leave_days: display.unpaidLeaveDays,
      holiday_days: display.holidayDays,
      late_minutes: display.lateMinutes,
      late_deduction_rate: display.lateHourlyRate,
      late_deduction: display.lateDeduction,
      late_deduction_manual: false,
      ot_hours: display.otHours,
      ot_rate: display.otRate,
      ot_amount: display.otAmount,
      ot_manual: false,
      leave_deduction: display.leaveDeduction,
      leave_deduction_manual: false,
      bonus: display.bonusAndAllowances,
      other_allowances: 0,
      advance_amount: display.advanceAmount,
      loan_id: display.loanId,
      loan_deduction: display.loanDeduction,
      loan_deduction_manual: loanManual,
      other_deductions: display.otherDeductions,
      deductions: 0,
      manual_adjustment: 0,
      amount: paidAmount,
      payment_method: paymentMethod,
      notes: existingRecord?.notes || `Monthly payroll (${nextStatus})`,
    };

    setSaving(true);
    try {
      if (existingRecord) {
        await apiFetch(`/api/salaries/${existingRecord.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        onToast(
          `Updated ${selectedEmployee.full_name} payroll for ${monthKeyToLabel(monthKey)} (${nextStatus}).`,
          'success'
        );
      } else {
        await apiFetch('/api/salaries', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onToast(
          `Saved ${selectedEmployee.full_name} payroll for ${monthKeyToLabel(monthKey)} (${nextStatus}).`,
          'success'
        );
      }
      setPayStatus(nextStatus);
      setConfirmPaidStatus(null);
      await onSaved();
      await loadPreview();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save payroll.', 'error');
    } finally {
      setSaving(false);
    }
  }

  function requestSave(overrideStatus?: 'Paid' | 'Pending') {
    const nextStatus = overrideStatus ?? payStatus;
    if (nextStatus === 'Paid' && display && display.loanDeduction > 0) {
      setConfirmPaidStatus('Paid');
      return;
    }
    void handleSave(nextStatus);
  }

  function handlePrintSlip() {
    const rec = buildSlipRecord();
    if (!rec) return;
    printDocument({ kind: 'salary-slip', salary: rec, settings });
  }

  function handleDownloadPdf() {
    const rec = buildSlipRecord();
    if (!rec) return;
    exportSalarySlipPDF(rec, settings);
  }

  return (
    <div className="space-y-4">
      {/* Selector Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
        <div className="md:col-span-5">
          <label className="block text-[12px] font-semibold text-slate-600 mb-1.5">
            Select Employee
          </label>
          <select
            aria-label="Select employee for monthly payroll"
            value={selectedEmpId}
            onChange={(e) => setSelectedEmpId(e.target.value)}
            className="w-full px-3 py-2.5 text-[13.5px] font-medium bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
          >
            {employees.length === 0 && <option value="">No employees available</option>}
            {employees.map((e) => (
              <option key={e.id} value={String(e.id)}>
                {e.full_name} ({e.employee_code}) — {formatCurrency(e.monthly_salary, currency)}
                {e.is_active === 0 ? ' [Inactive]' : ''}
              </option>
            ))}
          </select>
        </div>

        <div className="md:col-span-3">
          <label className="block text-[12px] font-semibold text-slate-600 mb-1.5">
            Salary Month
          </label>
          <input
            type="month"
            aria-label="Select salary month"
            value={monthKey}
            onChange={(e) => setMonthKey(e.target.value)}
            className="w-full px-3 py-2.5 text-[13.5px] font-mono bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
          />
        </div>

        <div className="md:col-span-4 flex flex-wrap items-center justify-between md:justify-end gap-2">
          <div className="text-[12.5px]">
            {existingRecord ? (
              isLocked ? (
                <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700">
                  <Lock className="w-4 h-4 text-slate-500" />
                  Finalized &amp; Locked
                </span>
              ) : existingRecord.status === 'Paid' ? (
                <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700">
                  <CheckCircle2 className="w-4 h-4" />
                  Saved · Paid
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 font-semibold text-amber-700">
                  <Clock className="w-4 h-4" />
                  Saved Draft · Pending
                </span>
              )
            ) : (
              <span className="text-slate-500 font-medium">Not saved yet</span>
            )}
          </div>
          <button
            type="button"
            onClick={() => void loadPreview()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[12.5px] font-medium rounded-lg cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {!selectedEmployee ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-slate-500 text-[13.5px]">
          <User className="w-8 h-8 text-slate-300 mx-auto mb-2" />
          Add an employee first to prepare monthly payroll.
        </div>
      ) : loading && !display ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-slate-500 text-[13.5px]">
          Calculating salary from attendance records...
        </div>
      ) : display ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Left 8 Cols: Clean Summary + Exact Calculation Table */}
          <div className="lg:col-span-8 space-y-4">
            {/* Employee Header + Compact Attendance Strip */}
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <EmployeeAvatar
                    name={selectedEmployee.full_name}
                    photoDataUrl={selectedEmployee.photo_data_url}
                    size="md"
                  />
                  <div className="min-w-0">
                    <h3 className="text-[16px] font-bold text-[#172554] truncate">
                      {selectedEmployee.full_name}
                    </h3>
                    <p className="text-[12.5px] text-slate-500 truncate">
                      {selectedEmployee.employee_code} · {selectedEmployee.designation} · {monthKeyToLabel(monthKey)}
                    </p>
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold">
                    Final Net Salary
                  </div>
                  <div className="text-[22px] font-bold font-mono tabular-nums text-[#172554]">
                    {formatCurrency(display.netSalary, currency)}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-4 sm:grid-cols-8 gap-2 pt-3 border-t border-slate-100 text-center">
                <div>
                  <div className="text-[11px] text-slate-500">Present</div>
                  <div className="text-[15px] font-bold font-mono tabular-nums text-emerald-700">{display.presentDays}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Absent</div>
                  <div className="text-[15px] font-bold font-mono tabular-nums text-rose-700">{display.absentDays}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Half Day</div>
                  <div className="text-[15px] font-bold font-mono tabular-nums text-amber-700">{display.halfDays}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Paid L</div>
                  <div className="text-[15px] font-bold font-mono tabular-nums text-blue-700">{display.paidLeaveDays}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Unpaid L</div>
                  <div className="text-[15px] font-bold font-mono tabular-nums text-rose-700">{display.unpaidLeaveDays}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Holiday</div>
                  <div className="text-[15px] font-bold font-mono tabular-nums text-slate-600">{display.holidayDays}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Late Hrs</div>
                  <div className="text-[15px] font-bold font-mono tabular-nums text-amber-700">{display.lateHours}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">OT Hrs</div>
                  <div className="text-[15px] font-bold font-mono tabular-nums text-emerald-700">{display.otHours}</div>
                </div>
              </div>
            </div>

            {/* Exact Simple Breakdown Table */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
                <h4 className="text-[13.5px] font-semibold text-[#172554]">
                  Monthly Salary Breakdown
                </h4>
                <span className="text-[11.5px] text-slate-500 font-mono">
                  ÷ {display.salaryDivisor} · OT ÷ {display.otDivisor} · Late ÷ {display.lateDivisor} · Leave {display.leaveDaysFactor}×
                </span>
              </div>
              <table className="w-full text-[13.5px]">
                <thead>
                  <tr className="border-b border-slate-200 text-[11.5px] uppercase tracking-wider text-slate-500">
                    <th className="text-left font-semibold px-4 py-2.5">Description</th>
                    <th className="text-left font-semibold px-3 py-2.5 hidden sm:table-cell">Calculation</th>
                    <th className="text-right font-semibold px-4 py-2.5">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  <tr>
                    <td className="px-4 py-3 font-medium text-slate-900">Monthly Salary</td>
                    <td className="px-3 py-3 text-[12px] text-slate-500 hidden sm:table-cell">Base salary</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                      {formatCurrency(display.monthlySalary, currency)}
                    </td>
                  </tr>
                  <tr className="bg-slate-50/50">
                    <td className="px-4 py-2.5 text-slate-700">Daily Salary</td>
                    <td className="px-3 py-2.5 text-[12px] text-slate-500 font-mono hidden sm:table-cell">
                      Monthly ÷ {display.salaryDivisor}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-700">
                      {formatCurrency(display.dailySalary, currency)}
                    </td>
                  </tr>
                  <tr>
                    <td className="px-4 py-3 font-medium text-emerald-800">Overtime</td>
                    <td className="px-3 py-3 text-[12px] text-slate-500 font-mono hidden sm:table-cell">
                      {display.otHours} hrs × {formatCurrency(display.otRate, currency)}/hr (÷ {display.otDivisor})
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-emerald-700">
                      +{formatCurrency(display.otAmount, currency)}
                    </td>
                  </tr>
                  {display.bonusAndAllowances > 0 && (
                    <tr>
                      <td className="px-4 py-3 font-medium text-emerald-800">Bonus / Allowances</td>
                      <td className="px-3 py-3 text-[12px] text-slate-500 hidden sm:table-cell">Extra additions</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-emerald-700">
                        +{formatCurrency(display.bonusAndAllowances, currency)}
                      </td>
                    </tr>
                  )}
                  <tr>
                    <td className="px-4 py-3 font-medium text-rose-800">Late Deduction</td>
                    <td className="px-3 py-3 text-[12px] text-slate-500 font-mono hidden sm:table-cell">
                      {display.lateHours} hrs ({display.lateMinutes}m) × {formatCurrency(display.lateHourlyRate, currency)}/hr (÷ {display.lateDivisor})
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-rose-700">
                      −{formatCurrency(display.lateDeduction, currency)}
                    </td>
                  </tr>
                  <tr>
                    <td className="px-4 py-3 font-medium text-rose-800">Leave Deduction</td>
                    <td className="px-3 py-3 text-[12px] text-slate-500 font-mono hidden sm:table-cell">
                      {display.unpaidLeaveDays} unpaid day(s) × {display.leaveDaysFactor}× {formatCurrency(display.dailySalary, currency)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-rose-700">
                      −{formatCurrency(display.leaveDeduction, currency)}
                    </td>
                  </tr>
                  {display.absentHalfDeduction > 0 && (
                    <tr>
                      <td className="px-4 py-3 font-medium text-rose-800">Absent / Half-Day Deduction</td>
                      <td className="px-3 py-3 text-[12px] text-slate-500 font-mono hidden sm:table-cell">
                        {display.absentDays} absent, {display.halfDays} half day(s)
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-rose-700">
                        −{formatCurrency(display.absentHalfDeduction, currency)}
                      </td>
                    </tr>
                  )}
                  <tr>
                    <td className="px-4 py-3 font-medium text-rose-800">Salary Advance</td>
                    <td className="px-3 py-3 text-[12px] text-slate-500 hidden sm:table-cell">Daily / monthly advance</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-rose-700">
                      −{formatCurrency(display.advanceAmount, currency)}
                    </td>
                  </tr>
                  {(display.loanBalanceRemaining !== null || display.loanDeduction > 0) && (
                    <tr className="bg-blue-50/30">
                      <td className="px-4 py-3 font-medium text-[#172554]">
                        Loan Installment
                        {preview?.active_loan && (
                          <span className="ml-1.5 text-[11px] font-mono text-slate-500">
                            ({preview.active_loan.loan_code})
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-[12px] text-slate-600 hidden sm:table-cell">
                        {isLocked ? (
                          'Locked payroll deduction'
                        ) : (
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono">
                              Bal: {formatCurrency(display.loanBalanceRemaining || 0, currency)}
                            </span>
                            {canEditSalaries && (
                              <>
                                <input
                                  type="number"
                                  step="0.01"
                                  min="0"
                                  max={display.loanBalanceRemaining ?? undefined}
                                  aria-label="Loan installment override"
                                  value={loanOverride !== '' ? loanOverride : String(display.loanDeduction)}
                                  onChange={(e) => {
                                    setLoanOverride(e.target.value);
                                    setLoanManual(true);
                                  }}
                                  className="w-24 px-2 py-1 text-[12px] font-mono border border-slate-300 rounded bg-white"
                                />
                                <button
                                  type="button"
                                  onClick={() => {
                                    setLoanOverride('0');
                                    setLoanManual(true);
                                  }}
                                  className="px-2 py-0.5 text-[11px] font-medium rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-600 cursor-pointer"
                                >
                                  Skip
                                </button>
                                {loanManual && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setLoanOverride('');
                                      setLoanManual(false);
                                    }}
                                    className="px-2 py-0.5 text-[11px] font-medium rounded border border-blue-200 bg-blue-50 text-[#1D4ED8] cursor-pointer"
                                  >
                                    Reset
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-rose-700">
                        −{formatCurrency(display.loanDeduction, currency)}
                      </td>
                    </tr>
                  )}
                  {display.otherDeductions > 0 && (
                    <tr>
                      <td className="px-4 py-3 font-medium text-rose-800">Other Deductions</td>
                      <td className="px-3 py-3 text-[12px] text-slate-500 hidden sm:table-cell">Manual / approved cuts</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-rose-700">
                        −{formatCurrency(display.otherDeductions, currency)}
                      </td>
                    </tr>
                  )}
                  <tr className="bg-blue-50/70 border-t-2 border-[#1D4ED8]/20">
                    <td className="px-4 py-3.5 text-[14.5px] font-bold text-[#172554]">Final Net Salary</td>
                    <td className="px-3 py-3.5 text-[12px] text-slate-600 hidden sm:table-cell">Auto calculated</td>
                    <td className="px-4 py-3.5 text-right font-mono tabular-nums text-[17px] font-bold text-[#172554]">
                      {formatCurrency(display.netSalary, currency)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* Right 4 Cols: Payment Status & Print/PDF Controls */}
          <div className="lg:col-span-4 space-y-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-4">
              <h4 className="text-[14px] font-semibold text-[#172554]">Payment &amp; Slip</h4>

              {isLocked ? (
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-[12.5px] text-slate-600">
                  This payroll month is finalized and locked. Its saved numbers are protected from future rule changes.
                </div>
              ) : (
                <>
                  <div>
                    <label className="block text-[12px] font-medium text-slate-600 mb-1.5">
                      Salary Status
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setPayStatus('Pending')}
                        className={`px-3 py-2 text-[13px] font-semibold rounded-lg border cursor-pointer transition-colors ${
                          payStatus === 'Pending'
                            ? 'bg-amber-50 border-amber-400 text-amber-800'
                            : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        Pending
                      </button>
                      <button
                        type="button"
                        onClick={() => setPayStatus('Paid')}
                        className={`px-3 py-2 text-[13px] font-semibold rounded-lg border cursor-pointer transition-colors ${
                          payStatus === 'Paid'
                            ? 'bg-emerald-50 border-emerald-500 text-emerald-800'
                            : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        Paid
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-3">
                    <div>
                      <label className="block text-[12px] font-medium text-slate-600 mb-1">
                        Payment Method
                      </label>
                      <select
                        value={paymentMethod}
                        onChange={(e) => setPaymentMethod(e.target.value)}
                        className="w-full px-3 py-2 text-[13px] bg-white border border-slate-300 rounded-lg"
                      >
                        {PAYMENT_METHODS.map((m) => (
                          <option key={m} value={m}>{m}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[12px] font-medium text-slate-600 mb-1">
                        Payment Date
                      </label>
                      <input
                        type="date"
                        value={paymentDate}
                        onChange={(e) => setPaymentDate(e.target.value)}
                        className="w-full px-3 py-2 text-[13px] bg-white border border-slate-300 rounded-lg"
                      />
                    </div>
                  </div>

                  {canEditSalaries && (
                    <div className="space-y-2 pt-1">
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => requestSave()}
                        className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 text-white text-[13.5px] font-semibold rounded-lg cursor-pointer"
                      >
                        <Save className="w-4 h-4" />
                        {saving
                          ? 'Saving...'
                          : existingRecord
                            ? `Update Payroll (${payStatus})`
                            : `Save Payroll (${payStatus})`}
                      </button>

                      {existingRecord && payStatus === 'Pending' && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => requestSave('Paid')}
                          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-[13px] font-semibold rounded-lg cursor-pointer"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                          Mark Paid ({formatCurrency(display.netSalary, currency)})
                        </button>
                      )}
                    </div>
                  )}
                </>
              )}

              <div className="pt-3 border-t border-slate-100 space-y-2">
                <button
                  type="button"
                  onClick={handlePrintSlip}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer"
                >
                  <Printer className="w-4 h-4" />
                  Print Salary Slip
                </button>
                <button
                  type="button"
                  onClick={handleDownloadPdf}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-[13px] font-medium rounded-lg cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  Download PDF Slip
                </button>
              </div>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-[12px] text-slate-600 space-y-1">
              <div className="font-semibold text-[#172554]">Automatic Rules Active</div>
              <div>Daily: Monthly ÷ {display.salaryDivisor} = {formatCurrency(display.dailySalary, currency)}</div>
              <div>Overtime: Daily ÷ {display.otDivisor} = {formatCurrency(display.otRate, currency)}/hr</div>
              <div>Late Cut: Daily ÷ {display.lateDivisor} = {formatCurrency(display.lateHourlyRate, currency)}/hr</div>
              <div>Unpaid Leave: {display.leaveDaysFactor} × Daily = {formatCurrency(round2(display.dailySalary * display.leaveDaysFactor), currency)}</div>
            </div>
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={confirmPaidStatus === 'Paid'}
        onClose={() => setConfirmPaidStatus(null)}
        onConfirm={() => void handleSave('Paid')}
        title="Confirm Paid Salary & Loan Deduction"
        tone="primary"
        loading={saving}
        confirmLabel="Confirm & Mark Paid"
        message={
          selectedEmployee && display
            ? `Confirm paying ${formatCurrency(display.netSalary, currency)} to ${selectedEmployee.full_name} for ${monthKeyToLabel(monthKey)}? This will deduct ${formatCurrency(display.loanDeduction, currency)} from their active loan balance (remaining after deduction: ${formatCurrency(Math.max(0, round2((display.loanBalanceRemaining || 0) - display.loanDeduction)), currency)}).`
            : ''
        }
      />
    </div>
  );
}
