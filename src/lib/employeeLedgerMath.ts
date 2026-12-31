import type { Employee } from '../types/erp';
import {
  calculateDailyAttendanceMetrics,
  getMonthDateBounds,
  monthKeyToLabel,
} from './attendanceMath';
import {
  computeBaseRates,
  computeLateDeductionByPolicy,
  isWeeklyHoliday,
  type ResolvedEmployeePolicy,
} from './payrollPolicy';

export type LedgerEntryType =
  | 'Attendance'
  | 'Overtime'
  | 'Late Cut'
  | 'Advance'
  | 'Deduction'
  | 'Bonus'
  | 'Salary Paid';

export interface EmployeeLedgerAttendanceRow {
  id?: number;
  attendance_date: string;
  status: string;
  leave_type?: string;
  check_in?: string;
  check_out?: string;
  late_minutes?: number;
  overtime_minutes?: number;
  work_minutes?: number;
  is_manual_edit?: number;
  notes?: string;
}

export interface EmployeeLedgerOvertimeRow {
  id: number;
  ot_date: string;
  day_type: 'Normal' | 'Holiday' | string;
  ot_hours: number;
  ot_rate: number;
  ot_amount: number;
  source?: string;
  status: string;
  notes?: string;
}

export interface EmployeeLedgerAdvanceRow {
  id: number;
  advance_date: string;
  month_key?: string;
  entry_type?: 'Advance' | 'Deduction' | 'Bonus' | string;
  amount: number;
  payment_method?: string;
  status: string;
  reason?: string;
  deducted_in_salary_id?: number | null;
}

export interface EmployeeLedgerSalaryRow {
  id: number;
  month_key?: string;
  month_label?: string;
  payment_date: string;
  amount: number;
  payment_method?: string;
  status?: string;
  notes?: string;
}

export interface EmployeeLedgerEntry {
  id: string;
  source_id?: number;
  date: string;
  entry_type: LedgerEntryType;
  title: string;
  details: string;
  plus: number;
  minus: number;
  balance: number;
  editable?: boolean;
  meta?: Record<string, unknown>;
}

export interface EmployeeLedgerSummary {
  month: string;
  month_label: string;
  salary_type: 'Monthly' | 'Daily' | 'Hourly' | 'Contract';
  base_salary: number;
  working_days: number;
  standard_hours: number;
  daily_rate: number;
  hourly_rate: number;
  per_minute_rate: number;
  normal_ot_rate: number;
  holiday_ot_rate: number;
  present_days: number;
  half_days: number;
  absent_days: number;
  paid_leave_days: number;
  unpaid_leave_days: number;
  holiday_days: number;
  paid_day_units: number;
  attendance_earned: number;
  overtime_minutes: number;
  overtime_hours: number;
  overtime_amount: number;
  late_days: number;
  late_minutes: number;
  late_deduction: number;
  bonus_total: number;
  advances_total: number;
  deductions_total: number;
  salary_paid_total: number;
  total_plus: number;
  total_minus: number;
  net_earned: number;
  net_payable: number;
}

export interface EmployeeLedgerResult {
  summary: EmployeeLedgerSummary;
  entries: EmployeeLedgerEntry[];
}

function round2(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

const ENTRY_ORDER: Record<LedgerEntryType, number> = {
  Attendance: 1,
  Overtime: 2,
  'Late Cut': 3,
  Bonus: 4,
  Advance: 5,
  Deduction: 6,
  'Salary Paid': 7,
};

/**
 * Resolves effective late & overtime minutes for a single attendance record,
 * preserving manual overrides when present.
 */
export function resolveAttendanceMinutes(
  rec: EmployeeLedgerAttendanceRow,
  policy: ResolvedEmployeePolicy
): {
  lateMinutes: number;
  overtimeMinutes: number;
  workMinutes: number;
  earlyDepartureMinutes: number;
} {
  const metrics = calculateDailyAttendanceMetrics({
    checkIn: String(rec.check_in || ''),
    checkOut: String(rec.check_out || ''),
    schedule: policy,
    currentStatus: String(rec.status || 'Present'),
  });
  const isManual = Number(rec.is_manual_edit || 0) === 1;
  const storedLate = Math.max(0, Math.round(Number(rec.late_minutes || 0)));
  const storedOt = Math.max(0, Math.round(Number(rec.overtime_minutes || 0)));
  const storedWork = Math.max(0, Math.round(Number(rec.work_minutes || 0)));

  const lateMinutes = isManual
    ? storedLate
    : storedLate > 0 && metrics.lateMinutes === 0
      ? storedLate
      : metrics.lateMinutes;

  const overtimeMinutes = isManual
    ? storedOt
    : storedOt > 0 && metrics.overtimeMinutes === 0
      ? storedOt
      : metrics.overtimeMinutes;

  const workMinutes = metrics.workMinutes > 0 ? metrics.workMinutes : storedWork;

  return {
    lateMinutes,
    overtimeMinutes,
    workMinutes,
    earlyDepartureMinutes: metrics.earlyDepartureMinutes,
  };
}

/**
 * Builds a crystal-clear daily running-balance salary ledger for an employee in a given month.
 *
 * Rules:
 * - Daily Rate = Monthly Salary ÷ workingDays (or Daily Rate / Hourly Rate × standardHours).
 * - Attendance Earned (+): Present/Paid Leave/Holiday = 1 day, Half Day = (1 - halfDayDeductionFactor) day, Absent/Unpaid = 0.
 * - Overtime (+): Uses non-rejected overtime_records for that date, OR automatically uses attendance overtime_minutes × OT rate!
 * - Late Cut (-): Automatically deducts from late_minutes per Settings policy (per_minute / per_hour / repeated_late).
 * - Cash Advance (-), Manual Deduction (-), Bonus (+): From employee_advances table (entry_type).
 * - Salary Paid (-): From salary_payments.amount for this month.
 * - Running Balance (Baqi) at every row = previous balance + plus - minus.
 */
export function buildEmployeeDailyLedger(params: {
  employee: Pick<Employee, 'salary_type' | 'monthly_salary'>;
  monthKey: string;
  policy: ResolvedEmployeePolicy;
  attendance: EmployeeLedgerAttendanceRow[];
  overtimeRecords: EmployeeLedgerOvertimeRow[];
  advances: EmployeeLedgerAdvanceRow[];
  salaryPayments: EmployeeLedgerSalaryRow[];
}): EmployeeLedgerResult {
  const { employee, monthKey, policy } = params;
  const { from, to } = getMonthDateBounds(monthKey);
  const baseSalary = Math.max(0, Number(employee.monthly_salary || 0));
  const rates = computeBaseRates(employee.salary_type || 'Monthly', baseSalary, policy);
  const halfFactor = Math.max(0, Math.min(1, Number(policy.halfDayDeductionFactor ?? 0.5)));

  const otByDate = new Map<string, EmployeeLedgerOvertimeRow[]>();
  const rejectedDates = new Set<string>();
  for (const ot of params.overtimeRecords || []) {
    const dt = String(ot.ot_date || '').slice(0, 10);
    if (dt < from || dt > to) continue;
    if (ot.status === 'Rejected') {
      rejectedDates.add(dt);
      continue;
    }
    const list = otByDate.get(dt) || [];
    list.push(ot);
    otByDate.set(dt, list);
  }

  type RawEvent = Omit<EmployeeLedgerEntry, 'balance'>;
  const events: RawEvent[] = [];

  let presentDays = 0;
  let halfDays = 0;
  let absentDays = 0;
  let paidLeaveDays = 0;
  let unpaidLeaveDays = 0;
  let holidayDays = 0;
  let paidDayUnits = 0;
  let attendanceEarned = 0;

  let totalLateMinutes = 0;
  let lateDays = 0;
  let totalLateDeduction = 0;
  let totalOtMinutes = 0;
  let totalOtAmount = 0;

  const attDatesProcessed = new Set<string>();
  const sortedAtt = [...(params.attendance || [])]
    .filter((a) => {
      const dt = String(a.attendance_date || '').slice(0, 10);
      return dt >= from && dt <= to;
    })
    .sort((a, b) => a.attendance_date.localeCompare(b.attendance_date));

  for (const rec of sortedAtt) {
    const dt = String(rec.attendance_date).slice(0, 10);
    attDatesProcessed.add(dt);
    const status = String(rec.status || 'Present');
    const leaveType = String(rec.leave_type || 'None');
    const resolved = resolveAttendanceMinutes(rec, policy);

    // 1. Attendance daily earned
    let dayUnits = 0;
    let dayEarned = 0;
    let statusLabel = status;

    if (rates.salaryType === 'Hourly') {
      if (status === 'Present' || status === 'Half Day') {
        const hrs = round2(resolved.workMinutes / 60);
        dayEarned = round2(hrs * rates.hourlyRate);
        dayUnits = status === 'Half Day' ? 0.5 : 1;
        if (status === 'Present') presentDays += 1;
        else halfDays += 1;
        statusLabel = `${status} (${hrs}h × ${round2(rates.hourlyRate)})`;
      } else if (status === 'Holiday') {
        holidayDays += 1;
        dayUnits = 1;
        dayEarned = round2(policy.standardHours * rates.hourlyRate);
      } else if (status === 'Leave' && leaveType === 'Paid') {
        paidLeaveDays += 1;
        dayUnits = 1;
        dayEarned = round2(policy.standardHours * rates.hourlyRate);
        statusLabel = 'Paid Leave';
      } else if (status === 'Leave') {
        unpaidLeaveDays += 1;
        statusLabel = 'Unpaid Leave';
      } else {
        absentDays += 1;
      }
    } else {
      if (status === 'Present') {
        presentDays += 1;
        dayUnits = 1;
        dayEarned = rates.dailySalary;
      } else if (status === 'Half Day') {
        halfDays += 1;
        dayUnits = round2(1 - halfFactor);
        dayEarned = round2(rates.dailySalary * dayUnits);
      } else if (status === 'Holiday') {
        holidayDays += 1;
        dayUnits = 1;
        dayEarned = rates.dailySalary;
      } else if (status === 'Leave' && leaveType === 'Paid') {
        paidLeaveDays += 1;
        dayUnits = policy.paidLeaveDeductsSalary ? 0 : 1;
        dayEarned = policy.paidLeaveDeductsSalary ? 0 : rates.dailySalary;
        statusLabel = 'Paid Leave';
      } else if (status === 'Leave') {
        unpaidLeaveDays += 1;
        dayUnits = policy.unpaidLeaveDeductsDaily ? 0 : 1;
        dayEarned = policy.unpaidLeaveDeductsDaily ? 0 : rates.dailySalary;
        statusLabel = 'Unpaid Leave';
      } else {
        absentDays += 1;
        dayUnits = 0;
        dayEarned = 0;
      }
    }

    paidDayUnits = round2(paidDayUnits + dayUnits);
    attendanceEarned = round2(attendanceEarned + dayEarned);

    const timeNote =
      rec.check_in || rec.check_out
        ? `${rec.check_in || '—'} to ${rec.check_out || '—'}`
        : '';
    const detailsParts = [statusLabel, timeNote, rec.notes || ''].filter(Boolean);

    events.push({
      id: `att-${rec.id ?? dt}`,
      source_id: rec.id,
      date: dt,
      entry_type: 'Attendance',
      title: `Daily Duty — ${statusLabel}`,
      details: detailsParts.join(' · '),
      plus: dayEarned,
      minus: 0,
      editable: true,
      meta: {
        kind: 'attendance',
        status,
        leave_type: leaveType,
        check_in: rec.check_in || '',
        check_out: rec.check_out || '',
        late_minutes: resolved.lateMinutes,
        overtime_minutes: resolved.overtimeMinutes,
        work_minutes: resolved.workMinutes,
        notes: rec.notes || '',
      },
    });

    // 2. Late deduction (automatic!)
    if (resolved.lateMinutes > 0) {
      lateDays += 1;
      totalLateMinutes += resolved.lateMinutes;

      if (policy.lateDeductionEnabled && policy.lateDeductionMode !== 'none') {
        if (policy.lateDeductionMode === 'repeated_late') {
          // Record the late day in the ledger; repeated penalty triggers on multiples of repeatedLateCount
          const threshold = Math.max(1, Math.round(policy.repeatedLateCount || 3));
          const triggered = lateDays % threshold === 0;
          const cut = triggered ? round2(policy.repeatedLatePenaltyDays * rates.dailySalary) : 0;
          if (cut > 0) totalLateDeduction = round2(totalLateDeduction + cut);
          events.push({
            id: `late-${rec.id ?? dt}`,
            source_id: rec.id,
            date: dt,
            entry_type: 'Late Cut',
            title: `Late ${resolved.lateMinutes} min${triggered ? ` (${threshold}th late penalty)` : ''}`,
            details: triggered
              ? `${policy.repeatedLatePenaltyDays} day penalty @ ${round2(rates.dailySalary)}/day`
              : `Late #${lateDays} (penalty every ${threshold} late days)`,
            plus: 0,
            minus: cut,
            editable: false,
            meta: { kind: 'late', late_minutes: resolved.lateMinutes },
          });
        } else {
          const lateCalc = computeLateDeductionByPolicy({
            lateMinutes: resolved.lateMinutes,
            lateDays: 1,
            dailySalary: rates.dailySalary,
            hourlyRate: rates.hourlyRate,
            policy,
          });
          if (lateCalc.deduction > 0) {
            totalLateDeduction = round2(totalLateDeduction + lateCalc.deduction);
            const rateLabel =
              lateCalc.mode === 'per_hour'
                ? `${round2(lateCalc.effectiveRatePerHour)}/hr`
                : `${round2(lateCalc.effectiveRatePerMinute)}/min`;
            events.push({
              id: `late-${rec.id ?? dt}`,
              source_id: rec.id,
              date: dt,
              entry_type: 'Late Cut',
              title: `Late Deduction (${resolved.lateMinutes} min)`,
              details: `Auto cut: ${resolved.lateMinutes}m × ${rateLabel}`,
              plus: 0,
              minus: lateCalc.deduction,
              editable: false,
              meta: { kind: 'late', late_minutes: resolved.lateMinutes },
            });
          }
        }
      }
    }

    // 3. Overtime (automatic from overtime_records OR attendance overtime_minutes!)
    const explicitOts = otByDate.get(dt) || [];
    if (explicitOts.length > 0 && policy.overtimeEnabled) {
      for (const ot of explicitOts) {
        const hrs = Math.max(0, round2(Number(ot.ot_hours || 0)));
        const mins = Math.round(hrs * 60);
        const isHoliday = ot.day_type === 'Holiday';
        const rate = Number(ot.ot_rate || 0) > 0
          ? round2(Number(ot.ot_rate))
          : isHoliday
            ? rates.holidayOtRate
            : rates.normalOtRate;
        const amt = Number(ot.ot_amount || 0) > 0 ? round2(Number(ot.ot_amount)) : round2(hrs * rate);
        if (amt > 0 || hrs > 0) {
          totalOtMinutes += mins;
          totalOtAmount = round2(totalOtAmount + amt);
          events.push({
            id: `ot-${ot.id}`,
            source_id: ot.id,
            date: dt,
            entry_type: 'Overtime',
            title: `Overtime (${hrs} hr${isHoliday ? ' · Holiday' : ''})`,
            details: `${hrs}h × ${round2(rate)}/hr${ot.notes ? ` · ${ot.notes}` : ''}`,
            plus: amt,
            minus: 0,
            editable: false,
            meta: { kind: 'overtime', status: ot.status, ot_hours: hrs, ot_rate: rate },
          });
        }
      }
    } else if (
      resolved.overtimeMinutes > 0 &&
      policy.overtimeEnabled &&
      !rejectedDates.has(dt)
    ) {
      const hrs = round2(resolved.overtimeMinutes / 60);
      const isHoliday = status === 'Holiday' || isWeeklyHoliday(dt, policy.weeklyHolidays);
      const otRate = isHoliday ? rates.holidayOtRate : rates.normalOtRate;
      const otAmt = round2((resolved.overtimeMinutes / 60) * otRate);
      if (otAmt > 0) {
        totalOtMinutes += resolved.overtimeMinutes;
        totalOtAmount = round2(totalOtAmount + otAmt);
        events.push({
          id: `att-ot-${rec.id ?? dt}`,
          source_id: rec.id,
          date: dt,
          entry_type: 'Overtime',
          title: `Overtime (${hrs} hr · ${resolved.overtimeMinutes} min)`,
          details: `Auto added: ${hrs}h × ${round2(otRate)}/hr${isHoliday ? ' (Holiday rate)' : ''}`,
          plus: otAmt,
          minus: 0,
          editable: false,
          meta: { kind: 'attendance_overtime', overtime_minutes: resolved.overtimeMinutes, ot_rate: otRate },
        });
      }
    }
  }

  // Include standalone overtime_records on dates without an attendance row
  for (const [dt, list] of otByDate.entries()) {
    if (attDatesProcessed.has(dt) || !policy.overtimeEnabled) continue;
    for (const ot of list) {
      const hrs = Math.max(0, round2(Number(ot.ot_hours || 0)));
      const mins = Math.round(hrs * 60);
      const isHoliday = ot.day_type === 'Holiday';
      const rate = Number(ot.ot_rate || 0) > 0
        ? round2(Number(ot.ot_rate))
        : isHoliday
          ? rates.holidayOtRate
          : rates.normalOtRate;
      const amt = Number(ot.ot_amount || 0) > 0 ? round2(Number(ot.ot_amount)) : round2(hrs * rate);
      if (amt > 0 || hrs > 0) {
        totalOtMinutes += mins;
        totalOtAmount = round2(totalOtAmount + amt);
        events.push({
          id: `ot-${ot.id}`,
          source_id: ot.id,
          date: dt,
          entry_type: 'Overtime',
          title: `Overtime (${hrs} hr${isHoliday ? ' · Holiday' : ''})`,
          details: `${hrs}h × ${round2(rate)}/hr${ot.notes ? ` · ${ot.notes}` : ''}`,
          plus: amt,
          minus: 0,
          editable: false,
          meta: { kind: 'overtime', status: ot.status, ot_hours: hrs, ot_rate: rate },
        });
      }
    }
  }

  // 4. Cash Advances, Deductions & Bonuses from employee_advances
  let bonusTotal = 0;
  let advancesTotal = 0;
  let deductionsTotal = 0;

  for (const adv of params.advances || []) {
    if (adv.status === 'Cancelled') continue;
    const advDate = String(adv.advance_date || '').slice(0, 10);
    const advMonth = adv.month_key && /^\d{4}-\d{2}$/.test(adv.month_key) ? adv.month_key : advDate.slice(0, 7);
    if (advMonth !== monthKey) continue;
    const amt = Math.max(0, round2(Number(adv.amount || 0)));
    if (amt <= 0) continue;

    const kind =
      adv.entry_type === 'Bonus'
        ? 'Bonus'
        : adv.entry_type === 'Deduction'
          ? 'Deduction'
          : 'Advance';

    if (kind === 'Bonus') {
      bonusTotal = round2(bonusTotal + amt);
      events.push({
        id: `adv-${adv.id}`,
        source_id: adv.id,
        date: advDate,
        entry_type: 'Bonus',
        title: 'Bonus / Extra Addition',
        details: [adv.reason || 'Bonus added', adv.payment_method || ''].filter(Boolean).join(' · '),
        plus: amt,
        minus: 0,
        editable: !adv.deducted_in_salary_id,
        meta: {
          kind: 'advance_entry',
          entry_type: 'Bonus',
          amount: amt,
          payment_method: adv.payment_method || 'Cash',
          reason: adv.reason || '',
          status: adv.status,
          advance_date: advDate,
        },
      });
    } else if (kind === 'Deduction') {
      deductionsTotal = round2(deductionsTotal + amt);
      events.push({
        id: `adv-${adv.id}`,
        source_id: adv.id,
        date: advDate,
        entry_type: 'Deduction',
        title: 'Deduction / Katoti',
        details: [adv.reason || 'Deduction', adv.payment_method || ''].filter(Boolean).join(' · '),
        plus: 0,
        minus: amt,
        editable: !adv.deducted_in_salary_id,
        meta: {
          kind: 'advance_entry',
          entry_type: 'Deduction',
          amount: amt,
          payment_method: adv.payment_method || 'Cash',
          reason: adv.reason || '',
          status: adv.status,
          advance_date: advDate,
        },
      });
    } else {
      advancesTotal = round2(advancesTotal + amt);
      events.push({
        id: `adv-${adv.id}`,
        source_id: adv.id,
        date: advDate,
        entry_type: 'Advance',
        title: 'Cash Advance (Peshgi)',
        details: [adv.reason || 'Salary advance taken', adv.payment_method || 'Cash'].filter(Boolean).join(' · '),
        plus: 0,
        minus: amt,
        editable: !adv.deducted_in_salary_id,
        meta: {
          kind: 'advance_entry',
          entry_type: 'Advance',
          amount: amt,
          payment_method: adv.payment_method || 'Cash',
          reason: adv.reason || '',
          status: adv.status,
          advance_date: advDate,
        },
      });
    }
  }

  // 5. Actual Salary Payments made for this month
  let salaryPaidTotal = 0;
  for (const sal of params.salaryPayments || []) {
    const salMonth =
      sal.month_key && /^\d{4}-\d{2}$/.test(sal.month_key)
        ? sal.month_key
        : String(sal.payment_date || '').slice(0, 7);
    if (salMonth !== monthKey) continue;
    const paid = Math.max(0, round2(Number(sal.amount || 0)));
    if (paid <= 0) continue;

    salaryPaidTotal = round2(salaryPaidTotal + paid);
    events.push({
      id: `sal-${sal.id}`,
      source_id: sal.id,
      date: String(sal.payment_date || `${monthKey}-01`).slice(0, 10),
      entry_type: 'Salary Paid',
      title: `Salary Payment (${sal.month_label || monthKeyToLabel(monthKey)})`,
      details: [sal.payment_method || 'Cash', sal.notes || ''].filter(Boolean).join(' · '),
      plus: 0,
      minus: paid,
      editable: false,
      meta: { kind: 'salary_payment', salary_id: sal.id, status: sal.status },
    });
  }

  // Sort chronologically & deterministically by entry type order within same day
  events.sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    const oa = ENTRY_ORDER[a.entry_type] ?? 99;
    const ob = ENTRY_ORDER[b.entry_type] ?? 99;
    if (oa !== ob) return oa - ob;
    return a.id.localeCompare(b.id);
  });

  let running = 0;
  let totalPlus = 0;
  let totalMinus = 0;

  const entries: EmployeeLedgerEntry[] = events.map((ev) => {
    totalPlus = round2(totalPlus + ev.plus);
    totalMinus = round2(totalMinus + ev.minus);
    running = round2(running + ev.plus - ev.minus);
    return {
      ...ev,
      balance: running,
    };
  });

  const netEarned = round2(attendanceEarned + totalOtAmount + bonusTotal - totalLateDeduction - deductionsTotal);
  const netPayable = round2(totalPlus - totalMinus);

  return {
    summary: {
      month: monthKey,
      month_label: monthKeyToLabel(monthKey),
      salary_type: rates.salaryType,
      base_salary: round2(baseSalary),
      working_days: policy.workingDays,
      standard_hours: policy.standardHours,
      daily_rate: rates.dailySalary,
      hourly_rate: rates.hourlyRate,
      per_minute_rate: rates.perMinuteRate,
      normal_ot_rate: rates.normalOtRate,
      holiday_ot_rate: rates.holidayOtRate,
      present_days: presentDays,
      half_days: halfDays,
      absent_days: absentDays,
      paid_leave_days: paidLeaveDays,
      unpaid_leave_days: unpaidLeaveDays,
      holiday_days: holidayDays,
      paid_day_units: paidDayUnits,
      attendance_earned: attendanceEarned,
      overtime_minutes: totalOtMinutes,
      overtime_hours: round2(totalOtMinutes / 60),
      overtime_amount: totalOtAmount,
      late_days: lateDays,
      late_minutes: totalLateMinutes,
      late_deduction: totalLateDeduction,
      bonus_total: bonusTotal,
      advances_total: advancesTotal,
      deductions_total: deductionsTotal,
      salary_paid_total: salaryPaidTotal,
      total_plus: totalPlus,
      total_minus: totalMinus,
      net_earned: netEarned,
      net_payable: netPayable,
    },
    entries,
  };
}
