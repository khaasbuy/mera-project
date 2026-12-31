import type { Request, Response, Router } from 'express';
import { getDb, withTransaction, writeAuditLog } from './db';
import { requireAnyPermission, requirePermission } from './auth';
import {
  bulkPayrollGenerateSchema,
  employeeAdvanceSchema,
  employeePolicySettingsSchema,
  leaveRequestActionSchema,
  leaveRequestCreateSchema,
  overtimeActionSchema,
  overtimeRecordSchema,
  salaryWorkflowActionSchema,
} from './validation';
import {
  calculateDailyAttendanceMetrics,
  getMonthDateBounds,
  isValidMonthKey,
  monthKeyToLabel,
  shiftIsoDate,
  summarizeAttendanceRecords,
  toMonthKey,
} from '../src/lib/attendanceMath';
import {
  computeBaseRates,
  computePolicySalary,
  extractGlobalPayrollSettings,
  isWeeklyHoliday,
  resolveEmployeePolicy,
} from '../src/lib/payrollPolicy';
import {
  buildEmployeeDailyLedger,
  resolveAttendanceMinutes,
  type EmployeeLedgerAdvanceRow,
  type EmployeeLedgerAttendanceRow,
  type EmployeeLedgerOvertimeRow,
  type EmployeeLedgerSalaryRow,
} from '../src/lib/employeeLedgerMath';
import type { Employee, LeaveBalanceSummary, UnifiedHistoryEvent } from '../src/types/erp';
import { sanitizeEmployeeRow } from './employeeProfileRoutes';
import { applyLoanDeductionForConfirmedSalary, getEmployeeActiveLoan } from './employeeLoanRoutes';

function parseId(raw: unknown): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function getSettingsMap(): Record<string, string> {
  const rows = getDb()
    .prepare(`SELECT setting_key, setting_value FROM company_settings`)
    .all() as Array<{ setting_key: string; setting_value: string }>;
  const map: Record<string, string> = {};
  for (const r of rows) map[r.setting_key] = r.setting_value;
  return map;
}

function hasAnyPerm(req: Request, codes: string[]): boolean {
  const u = req.authUser;
  if (!u) return false;
  if (u.role_name === 'Administrator') return true;
  return codes.some((c) => u.permissions.includes(c));
}

function getLinkedEmployeeId(req: Request): number | null {
  const u = req.authUser;
  if (!u) return null;
  const row = getDb()
    .prepare(`SELECT id FROM employees WHERE linked_user_id = ? LIMIT 1`)
    .get(u.id) as { id: number } | undefined;
  return row ? Number(row.id) : null;
}

function assertSelfOrPerm(req: Request, res: Response, empId: number, perms: string[]): boolean {
  if (hasAnyPerm(req, perms)) return true;
  const linkedId = getLinkedEmployeeId(req);
  if (linkedId && linkedId === empId) return true;
  res.status(403).json({ error: 'Permission denied: you can only access your own employee record.' });
  return false;
}

function round2(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

function enumerateDatesInclusive(startDate: string, endDate: string): string[] {
  const out: string[] = [];
  if (endDate < startDate) return out;
  let cur = startDate;
  for (let i = 0; i < 366; i++) {
    out.push(cur);
    if (cur === endDate) break;
    cur = shiftIsoDate(cur, 1);
  }
  return out;
}

function leaveCategoryPayType(category: string): 'Paid' | 'Unpaid' {
  return category === 'Unpaid' ? 'Unpaid' : 'Paid';
}

function isMonthLockedForEmployee(db: ReturnType<typeof getDb>, empId: number, monthKey: string): boolean {
  const row = db
    .prepare(`SELECT id FROM salary_payments WHERE employee_id = ? AND month_key = ? AND is_locked = 1 LIMIT 1`)
    .get(empId, monthKey);
  return Boolean(row);
}

function computeLeaveBalancesForYear(
  db: ReturnType<typeof getDb>,
  emp: Partial<Employee> & { id: number },
  year: number
): LeaveBalanceSummary {
  const globals = extractGlobalPayrollSettings(getSettingsMap());
  const policy = resolveEmployeePolicy(emp, globals);
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;

  const rows = db
    .prepare(
      `SELECT leave_category, pay_type, total_days, status
       FROM leave_requests
       WHERE employee_id = ? AND start_date BETWEEN ? AND ?`
    )
    .all(emp.id, yearStart, yearEnd) as Array<{
    leave_category: string;
    pay_type: string;
    total_days: number;
    status: string;
  }>;

  let casualUsed = 0;
  let sickUsed = 0;
  let annualUsed = 0;
  let paidTotal = 0;
  let unpaidTotal = 0;
  let halfDayTotal = 0;
  let pendingCount = 0;

  for (const r of rows) {
    if (r.status === 'Pending') {
      pendingCount += 1;
      continue;
    }
    if (r.status !== 'Approved') continue;
    const days = Number(r.total_days || 0);
    if (r.leave_category === 'Casual') casualUsed += days;
    else if (r.leave_category === 'Sick') sickUsed += days;
    else if (r.leave_category === 'Annual') annualUsed += days;
    else if (r.leave_category === 'Half-Day') halfDayTotal += days;

    if (r.pay_type === 'Unpaid') unpaidTotal += days;
    else paidTotal += days;
  }

  return {
    year,
    casual: {
      quota: policy.casualLeaveQuota,
      used: round2(casualUsed),
      remaining: Math.max(0, round2(policy.casualLeaveQuota - casualUsed)),
    },
    sick: {
      quota: policy.sickLeaveQuota,
      used: round2(sickUsed),
      remaining: Math.max(0, round2(policy.sickLeaveQuota - sickUsed)),
    },
    annual: {
      quota: policy.annualLeaveQuota,
      used: round2(annualUsed),
      remaining: Math.max(0, round2(policy.annualLeaveQuota - annualUsed)),
    },
    paid_total: round2(paidTotal),
    unpaid_total: round2(unpaidTotal),
    half_day_total: round2(halfDayTotal),
    pending_count: pendingCount,
  };
}

function getApprovedOvertimeSummary(
  db: ReturnType<typeof getDb>,
  empId: number,
  monthKey: string,
  requireApproval: boolean
) {
  const { from, to } = getMonthDateBounds(monthKey);
  const allRows = db
    .prepare(
      `SELECT ot_date, day_type, ot_hours, ot_rate, ot_amount, status
       FROM overtime_records
       WHERE employee_id = ? AND ot_date BETWEEN ? AND ?`
    )
    .all(empId, from, to) as Array<{
    ot_date: string;
    day_type: string;
    ot_hours: number;
    ot_rate: number;
    ot_amount: number;
    status: string;
  }>;

  // Track every date covered by an explicit overtime_records row (Approved, Pending, or Rejected)
  // so attendance-derived OT only fills uncovered dates (zero double-counting, zero dropped dates).
  const coveredDates = new Set(allRows.map((r) => String(r.ot_date)));
  const rows = allRows.filter((r) =>
    requireApproval ? r.status === 'Approved' : r.status !== 'Rejected'
  );

  let normalHours = 0;
  let normalAmount = 0;
  let holidayHours = 0;
  let holidayAmount = 0;

  for (const r of rows) {
    const h = Number(r.ot_hours || 0);
    const a = Number(r.ot_amount || 0);
    if (r.day_type === 'Holiday') {
      holidayHours += h;
      holidayAmount += a;
    } else {
      normalHours += h;
      normalAmount += a;
    }
  }

  return {
    normal_hours: round2(normalHours),
    normal_rate: normalHours > 0 ? round2(normalAmount / normalHours) : 0,
    normal_amount: round2(normalAmount),
    holiday_hours: round2(holidayHours),
    holiday_rate: holidayHours > 0 ? round2(holidayAmount / holidayHours) : 0,
    holiday_amount: round2(holidayAmount),
    total_hours: round2(normalHours + holidayHours),
    total_amount: round2(normalAmount + holidayAmount),
    record_count: rows.length,
    covered_dates: coveredDates,
  };
}

function getPendingLedgerTotalsByType(
  db: ReturnType<typeof getDb>,
  empId: number,
  monthKey: string
): { bonus: number; deduction: number; advance: number } {
  const rows = db
    .prepare(
      `SELECT COALESCE(entry_type, 'Advance') AS entry_type, COALESCE(SUM(amount), 0) AS total
       FROM employee_advances
       WHERE employee_id = ? AND month_key = ? AND status = 'Approved' AND deducted_in_salary_id IS NULL
       GROUP BY COALESCE(entry_type, 'Advance')`
    )
    .all(empId, monthKey) as Array<{ entry_type: string; total: number }>;
  let bonus = 0;
  let deduction = 0;
  let advance = 0;
  for (const r of rows) {
    if (r.entry_type === 'Bonus') bonus = round2(Number(r.total || 0));
    else if (r.entry_type === 'Deduction') deduction = round2(Number(r.total || 0));
    else advance = round2(Number(r.total || 0));
  }
  return { bonus, deduction, advance };
}

function buildEmployeePolicyPreview(
  db: ReturnType<typeof getDb>,
  emp: Employee,
  monthKey: string,
  opts?: { baseSalary?: number; workingDays?: number }
) {
  const globals = extractGlobalPayrollSettings(getSettingsMap());
  const policy = resolveEmployeePolicy(emp, globals);
  const { from, to } = getMonthDateBounds(monthKey);
  const effectiveBase =
    opts?.baseSalary !== undefined && Number.isFinite(opts.baseSalary) && opts.baseSalary >= 0
      ? opts.baseSalary
      : Number(emp.monthly_salary || 0);
  const workingDays =
    opts?.workingDays !== undefined && opts.workingDays >= 1 && opts.workingDays <= 31
      ? Math.round(opts.workingDays)
      : policy.workingDays;
  const effectivePolicy = { ...policy, workingDays };

  const attRows = db
    .prepare(
      `SELECT * FROM attendance_records
       WHERE employee_id = ? AND attendance_date BETWEEN ? AND ?
       ORDER BY attendance_date ASC`
    )
    .all(emp.id, from, to) as Array<Record<string, unknown>>;

  const enrichedRecords = attRows.map((rec) => {
    const metrics = calculateDailyAttendanceMetrics({
      checkIn: String(rec.check_in || ''),
      checkOut: String(rec.check_out || ''),
      schedule: effectivePolicy,
      currentStatus: String(rec.status || 'Present'),
    });
    const isManual = Number(rec.is_manual_edit || 0) === 1;
    const storedLate = Number(rec.late_minutes || 0);
    const storedOt = Number(rec.overtime_minutes || 0);
    return {
      attendance_date: String(rec.attendance_date),
      status: String(rec.status),
      leave_type: String(rec.leave_type || 'None'),
      check_in: String(rec.check_in || ''),
      check_out: String(rec.check_out || ''),
      late_minutes: isManual && storedLate !== metrics.lateMinutes ? storedLate : metrics.lateMinutes,
      early_departure_minutes: metrics.earlyDepartureMinutes,
      overtime_minutes: isManual && storedOt !== metrics.overtimeMinutes ? storedOt : metrics.overtimeMinutes,
      work_minutes: metrics.workMinutes,
      notes: String(rec.notes || ''),
    };
  });

  const summary = summarizeAttendanceRecords(enrichedRecords, monthKey);
  const lateRecords = enrichedRecords.filter((r) => r.late_minutes > 0);
  const approvedOt = getApprovedOvertimeSummary(db, emp.id, monthKey, effectivePolicy.overtimeRequireApproval);

  // Per-date OT merge: include explicit overtime_records AND attendance-derived OT
  // on any date NOT already covered by an explicit overtime_records row (Approved/Pending/Rejected).
  // Prevents both double-counting and silently dropping extra OT dates.
  const rates = computeBaseRates(emp.salary_type || globals.salaryDefaultType, effectiveBase, effectivePolicy);
  const uncoveredAttOtMins = enrichedRecords
    .filter((r) => !approvedOt.covered_dates.has(r.attendance_date))
    .reduce((sum, r) => sum + Number(r.overtime_minutes || 0), 0);
  const uncoveredAttOtHours = effectivePolicy.overtimeEnabled ? round2(uncoveredAttOtMins / 60) : 0;
  const normalOtHours = round2(approvedOt.normal_hours + uncoveredAttOtHours);
  const holidayOtHours = approvedOt.holiday_hours;
  const hasExplicitNormalOtRate =
    approvedOt.normal_hours > 0 && approvedOt.normal_rate > 0 && uncoveredAttOtHours === 0;
  const hasExplicitHolidayOtRate = approvedOt.holiday_hours > 0 && approvedOt.holiday_rate > 0;
  const normalOtRate = hasExplicitNormalOtRate ? approvedOt.normal_rate : rates.normalOtRate;
  const holidayOtRate = hasExplicitHolidayOtRate ? approvedOt.holiday_rate : rates.holidayOtRate;

  const pendingLedger = getPendingLedgerTotalsByType(db, emp.id, monthKey);
  const pendingAdvancesTotal = effectivePolicy.advanceAutoDeduct
    ? pendingLedger.advance
    : 0;
  const pendingBonusTotal = pendingLedger.bonus;
  const pendingDeductionTotal = pendingLedger.deduction;
  const totalBonusAmount = round2(effectivePolicy.defaultBonus + pendingBonusTotal);
  const totalOtherDeductionsAmount = round2(effectivePolicy.defaultOtherDeduction + pendingDeductionTotal);
  const activeLoan = getEmployeeActiveLoan(db, emp.id);
  const defaultLoanDeduction = activeLoan
    ? round2(Math.min(Number(activeLoan.monthly_installment || 0), Number(activeLoan.outstanding_balance || 0)))
    : 0;

  const calc = computePolicySalary({
    salaryType: rates.salaryType,
    baseSalary: effectiveBase,
    policy: effectivePolicy,
    presentDays: summary.presentDays,
    absentDays: summary.absentDays,
    halfDays: summary.halfDays,
    paidLeaveDays: summary.paidLeaveDays,
    unpaidLeaveDays: summary.unpaidLeaveDays,
    holidayDays: summary.holidayDays,
    totalWorkMinutes: summary.totalWorkMinutes,
    lateDays: summary.lateDays,
    lateMinutes: summary.totalLateMinutes,
    normalOtHours,
    normalOtRateOverride: hasExplicitNormalOtRate ? approvedOt.normal_rate : undefined,
    holidayOtHours,
    holidayOtRateOverride: hasExplicitHolidayOtRate ? approvedOt.holiday_rate : undefined,
    bonus: totalBonusAmount,
    otherAllowances: 0,
    advanceAmount: pendingAdvancesTotal,
    loanDeduction: defaultLoanDeduction,
    otherDeductions: totalOtherDeductionsAmount,
    manualAdjustment: 0,
    paidAmount: 0,
  });

  const { covered_dates: _coveredDates, ...publicApprovedOt } = approvedOt;
  return {
    employee_id: emp.id,
    month: monthKey,
    month_label: monthKeyToLabel(monthKey),
    salary_type: rates.salaryType,
    base_rate: effectiveBase,
    working_days: workingDays,
    standard_hours: effectivePolicy.standardHours,
    summary,
    late_records: lateRecords,
    approved_overtime: {
      ...publicApprovedOt,
      normal_rate: normalOtRate,
      holiday_rate: holidayOtRate,
    },
    active_loan: activeLoan,
    default_loan_deduction: defaultLoanDeduction,
    pending_advances_total: pendingAdvancesTotal,
    pending_bonus_total: pendingBonusTotal,
    pending_deduction_total: pendingDeductionTotal,
    total_bonus_amount: totalBonusAmount,
    total_other_deductions_amount: totalOtherDeductionsAmount,
    resolved_policy: effectivePolicy,
    calc,
  };
}

export function registerHrPayrollRoutes(router: Router): void {
  // ---------------- LINKABLE USERS FOR SELF-SERVICE ----------------
  router.get('/hr/users-linkable', requireAnyPermission(['employees.manage', 'users.manage']), (_req: Request, res: Response) => {
    const rows = getDb()
      .prepare(
        `SELECT u.id, u.username, u.full_name, u.email, r.name AS role_name
         FROM users u JOIN roles r ON r.id = u.role_id
         WHERE u.is_active = 1
         ORDER BY u.full_name ASC`
      )
      .all();
    res.json({ users: rows });
  });

  // ---------------- HR & PAYROLL DASHBOARD ----------------
  router.get('/hr/dashboard', requireAnyPermission(['dashboard.view', 'employees.manage', 'attendance.manage', 'salaries.view']), (req: Request, res: Response) => {
    const db = getDb();
    const rawDate = String(req.query.date || '').trim();
    const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : new Date().toISOString().slice(0, 10);
    const rawMonth = String(req.query.month || '').trim();
    const monthKey = isValidMonthKey(rawMonth) ? rawMonth : toMonthKey(date);
    const { from, to } = getMonthDateBounds(monthKey);

    const totalEmployees = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM employees WHERE is_active = 1`).get() as { c?: number } | undefined)?.c ?? 0
    );
    const dayRows = db
      .prepare(`SELECT status, late_minutes FROM attendance_records WHERE attendance_date = ?`)
      .all(date) as Array<{ status: string; late_minutes: number }>;

    let presentEmployees = 0;
    let absentEmployees = 0;
    let lateEmployees = 0;
    let onLeaveEmployees = 0;
    let halfDayEmployees = 0;

    for (const r of dayRows) {
      if (r.status === 'Present') presentEmployees += 1;
      else if (r.status === 'Absent') absentEmployees += 1;
      else if (r.status === 'Leave') onLeaveEmployees += 1;
      else if (r.status === 'Half Day') halfDayEmployees += 1;
      if (Number(r.late_minutes || 0) > 0) lateEmployees += 1;
    }

    const canSeeFinancials = hasAnyPerm(req, ['salaries.view', 'salaries.edit', 'salaries.approve']);
    let monthlyPayroll = 0;
    let monthlyPayrollPaid = 0;
    let totalDeductions = 0;
    let pendingSalaryApprovals = 0;

    if (canSeeFinancials) {
      const monthLabel = monthKeyToLabel(monthKey);
      const salAgg = db
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN net_salary > 0 THEN net_salary ELSE amount + remaining_salary END), 0) AS total_net,
             COALESCE(SUM(amount), 0) AS total_paid,
             COALESCE(SUM(late_deduction + leave_deduction + other_deductions + deductions + advance_amount), 0) AS total_ded,
             SUM(CASE WHEN COALESCE(approval_status, 'Draft') = 'Draft' THEN 1 ELSE 0 END) AS pending_approvals
           FROM salary_payments
           WHERE month_key = ? OR month_label = ?`
        )
        .get(monthKey, monthLabel) as {
        total_net?: number;
        total_paid?: number;
        total_ded?: number;
        pending_approvals?: number;
      } | undefined;
      monthlyPayroll = round2(Number(salAgg?.total_net || 0));
      monthlyPayrollPaid = round2(Number(salAgg?.total_paid || 0));
      totalDeductions = round2(Number(salAgg?.total_ded || 0));
      pendingSalaryApprovals = Number(salAgg?.pending_approvals || 0);
    }

    const otAgg = db
      .prepare(
        `SELECT COALESCE(SUM(ot_amount), 0) AS amt, COALESCE(SUM(ot_hours), 0) AS hrs
         FROM overtime_records
         WHERE ot_date BETWEEN ? AND ? AND status = 'Approved'`
      )
      .get(from, to) as { amt?: number; hrs?: number } | undefined;

    const pendingLeaves = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM leave_requests WHERE status = 'Pending'`).get() as { c?: number } | undefined)?.c ?? 0
    );
    const pendingOvertime = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM overtime_records WHERE status = 'Pending'`).get() as { c?: number } | undefined)?.c ?? 0
    );

    res.json({
      date,
      month: monthKey,
      total_employees: totalEmployees,
      present_employees: presentEmployees,
      absent_employees: absentEmployees,
      late_employees: lateEmployees,
      employees_on_leave: onLeaveEmployees,
      half_day_employees: halfDayEmployees,
      monthly_payroll: monthlyPayroll,
      monthly_payroll_paid: monthlyPayrollPaid,
      total_overtime_amount: canSeeFinancials ? round2(Number(otAgg?.amt || 0)) : 0,
      total_overtime_hours: round2(Number(otAgg?.hrs || 0)),
      total_deductions: totalDeductions,
      pending_salary_approvals: pendingSalaryApprovals,
      pending_leaves: pendingLeaves,
      pending_overtime: pendingOvertime,
    });
  });

  // ---------------- EMPLOYEE SELF-SERVICE (/api/me/employee) ----------------
  router.get('/me/employee', (req: Request, res: Response) => {
    const empId = getLinkedEmployeeId(req);
    if (!empId) {
      res.status(404).json({ error: 'No employee profile is linked to your user account.' });
      return;
    }
    const db = getDb();
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(empId) as unknown as Employee;
    const year = new Date().getFullYear();
    const monthKey = isValidMonthKey(String(req.query.month || '')) ? String(req.query.month) : toMonthKey();
    const { from, to } = getMonthDateBounds(monthKey);
    const attendance = db
      .prepare(`SELECT * FROM attendance_records WHERE employee_id = ? AND attendance_date BETWEEN ? AND ? ORDER BY attendance_date DESC`)
      .all(empId, from, to);
    const leaves = db
      .prepare(`SELECT * FROM leave_requests WHERE employee_id = ? ORDER BY created_at DESC LIMIT 50`)
      .all(empId);
    const overtime = db
      .prepare(`SELECT * FROM overtime_records WHERE employee_id = ? ORDER BY ot_date DESC LIMIT 50`)
      .all(empId);
    const salaries = db
      .prepare(`SELECT * FROM salary_payments WHERE employee_id = ? ORDER BY payment_date DESC, id DESC LIMIT 24`)
      .all(empId);
    const advances = db
      .prepare(`SELECT * FROM employee_advances WHERE employee_id = ? ORDER BY advance_date DESC LIMIT 24`)
      .all(empId);
    const leave_balances = computeLeaveBalancesForYear(db, emp, year);
    res.json({ employee: emp, attendance, leaves, overtime, salaries, advances, leave_balances });
  });

  // ---------------- INDIVIDUAL EMPLOYEE SETTINGS (POLICY OVERRIDES) ----------------
  router.get('/employees/:id/settings', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid employee ID' }); return; }
    if (!assertSelfOrPerm(req, res, id, ['employees.manage', 'settings.manage', 'salaries.view', 'salaries.edit'])) return;
    const db = getDb();
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id) as Employee | undefined;
    if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }
    const globals = extractGlobalPayrollSettings(getSettingsMap());
    const resolved = resolveEmployeePolicy(emp, globals);
    res.json({
      employee: sanitizeEmployeeRow(emp as unknown as Record<string, unknown>, req.authUser),
      global_defaults: globals,
      resolved_policy: resolved,
    });
  });

  router.put(
    '/employees/:id/settings',
    requireAnyPermission(['employees.manage', 'settings.manage', 'salaries.edit']),
    (req: Request, res: Response) => {
      const id = parseId(req.params.id);
      if (!id) { res.status(400).json({ error: 'Invalid employee ID' }); return; }
      const parsed = employeePolicySettingsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid employee policy settings.' });
        return;
      }
      const db = getDb();
      const existing = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
      if (!existing) { res.status(404).json({ error: 'Employee not found' }); return; }

      const d = parsed.data;
      const canEditSalary = hasAnyPerm(req, ['salaries.edit', 'salaries.approve', 'employees.manage']);
      const nextSalary = canEditSalary && d.monthly_salary !== undefined ? d.monthly_salary : Number(existing.monthly_salary || 0);
      const nextSalaryType = canEditSalary && d.salary_type ? d.salary_type : String(existing.salary_type || 'Monthly');
      const customPolicy = d.custom_policy_enabled ? 1 : 0;
      const customSchedule = d.custom_schedule_enabled ? 1 : 0;

      db.prepare(
        `UPDATE employees SET
           monthly_salary = ?,
           salary_type = ?,
           linked_user_id = ?,
           custom_schedule_enabled = ?,
           shift_start_time = ?,
           shift_end_time = ?,
           break_duration_minutes = ?,
           grace_period_minutes = ?,
           standard_working_hours = ?,
           custom_policy_enabled = ?,
           weekly_holidays = ?,
           working_days_per_month = ?,
           overtime_divisor = ?,
           late_deduction_divisor = ?,
           paid_leave_deducts_salary = ?,
           unpaid_leave_deducts_daily = ?,
           late_deduction_mode = ?,
           late_rate_per_minute = ?,
           late_rate_per_hour = ?,
           repeated_late_count = ?,
           repeated_late_penalty_days = ?,
           overtime_normal_multiplier = ?,
           overtime_holiday_multiplier = ?,
           overtime_normal_rate = ?,
           overtime_holiday_rate = ?,
           casual_leave_quota = ?,
           sick_leave_quota = ?,
           annual_leave_quota = ?,
           half_day_deduction_factor = ?,
           default_bonus = ?,
           default_other_deduction = ?
         WHERE id = ?`
      ).run(
        nextSalary,
        nextSalaryType,
        d.linked_user_id !== undefined ? d.linked_user_id : (existing.linked_user_id !== undefined && existing.linked_user_id !== null ? Number(existing.linked_user_id) : null),
        customSchedule,
        customSchedule ? d.shift_start_time : '',
        customSchedule ? d.shift_end_time : '',
        customSchedule ? d.break_duration_minutes : null,
        customSchedule ? d.grace_period_minutes : null,
        customSchedule ? d.standard_working_hours : null,
        customPolicy,
        customPolicy ? d.weekly_holidays : null,
        customPolicy ? d.working_days_per_month : null,
        customPolicy ? d.overtime_divisor : null,
        customPolicy ? d.late_deduction_divisor : null,
        customPolicy ? d.paid_leave_deducts_salary : null,
        customPolicy ? d.unpaid_leave_deducts_daily : null,
        customPolicy ? d.late_deduction_mode : null,
        customPolicy ? d.late_rate_per_minute : null,
        customPolicy ? d.late_rate_per_hour : null,
        customPolicy ? d.repeated_late_count : null,
        customPolicy ? d.repeated_late_penalty_days : null,
        customPolicy ? d.overtime_normal_multiplier : null,
        customPolicy ? d.overtime_holiday_multiplier : null,
        customPolicy ? d.overtime_normal_rate : null,
        customPolicy ? d.overtime_holiday_rate : null,
        customPolicy ? d.casual_leave_quota : null,
        customPolicy ? d.sick_leave_quota : null,
        customPolicy ? d.annual_leave_quota : null,
        customPolicy ? d.half_day_deduction_factor : null,
        customPolicy ? d.default_bonus : null,
        customPolicy ? d.default_other_deduction : null,
        id
      );

      if (req.authUser) {
        writeAuditLog(
          req.authUser,
          'UPDATE',
          'EmployeePolicy',
          String(existing.employee_code),
          `Updated individual settings for ${String(existing.full_name)} (Salary: ${Number(existing.monthly_salary)} -> ${nextSalary} ${nextSalaryType}, CustomPolicy: ${customPolicy ? 'On' : 'Inherit'}, CustomSchedule: ${customSchedule ? 'On' : 'Inherit'}${d.reason ? `, Reason: ${d.reason}` : ''})`
        );
      }

      const updated = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id) as unknown as Employee;
      const globals = extractGlobalPayrollSettings(getSettingsMap());
      res.json({
        employee: sanitizeEmployeeRow(updated as unknown as Record<string, unknown>, req.authUser),
        resolved_policy: resolveEmployeePolicy(updated, globals),
      });
    }
  );

  // ---------------- UNIFIED EMPLOYEE HISTORY (AUDIT LOG) ----------------
  router.get('/employees/:id/unified-history', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid employee ID' }); return; }
    if (!assertSelfOrPerm(req, res, id, ['employees.manage', 'attendance.manage', 'leaves.manage', 'overtime.manage', 'salaries.view'])) return;
    const db = getDb();
    const emp = db.prepare(`SELECT id, employee_code, full_name FROM employees WHERE id = ?`).get(id) as
      | { id: number; employee_code: string; full_name: string }
      | undefined;
    if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }

    const events: UnifiedHistoryEvent[] = [];

    const profileLogs = db
      .prepare(`SELECT * FROM employee_profile_logs WHERE employee_id = ? ORDER BY edited_at DESC, id DESC LIMIT 100`)
      .all(id) as Array<Record<string, unknown>>;
    for (const pl of profileLogs) {
      let changes: Array<{ label?: string; old_value?: string; new_value?: string }> = [];
      try {
        const parsed = JSON.parse(String(pl.changes_json || '[]'));
        if (Array.isArray(parsed)) changes = parsed;
      } catch {
        changes = [];
      }
      const oldSummary = changes.map((c) => `${c.label || 'Field'}: ${c.old_value ?? '—'}`).join(' · ');
      const newSummary = changes.map((c) => `${c.label || 'Field'}: ${c.new_value ?? '—'}`).join(' · ');
      events.push({
        id: `prof-${pl.id}`,
        category: 'profile',
        action: String(pl.action || 'PROFILE_UPDATE').replace(/_/g, ' '),
        title: `Profile Change (${changes.length || 1} field${changes.length === 1 ? '' : 's'})`,
        old_value: oldSummary || undefined,
        new_value: newSummary || undefined,
        admin_name: String(pl.edited_by || 'system'),
        date: String(pl.edited_at || ''),
        reason: String(pl.reason || ''),
      });
    }

    const salLogs = db
      .prepare(`SELECT * FROM salary_adjustment_logs WHERE employee_id = ? ORDER BY edited_at DESC LIMIT 80`)
      .all(id) as Array<Record<string, unknown>>;
    for (const s of salLogs) {
      events.push({
        id: `sal-${s.id}`,
        category: 'salary',
        action: String(s.action || 'UPDATE'),
        title: `Payroll ${String(s.month_label || '')}`,
        old_value: `Net ${s.previous_net_salary}, Late ${s.previous_late_deduction}, OT ${s.previous_ot_amount}`,
        new_value: `Net ${s.new_net_salary}, Late ${s.new_late_deduction}, OT ${s.new_ot_amount}`,
        admin_name: String(s.edited_by || 'system'),
        date: String(s.edited_at || ''),
        reason: String(s.reason || ''),
      });
    }

    const attLogs = db
      .prepare(`SELECT * FROM attendance_edit_logs WHERE employee_id = ? ORDER BY edited_at DESC LIMIT 80`)
      .all(id) as Array<Record<string, unknown>>;
    for (const a of attLogs) {
      events.push({
        id: `att-${a.id}`,
        category: 'attendance',
        action: 'EDIT',
        title: `Attendance ${String(a.attendance_date || '')}`,
        old_value: `${String(a.previous_status || '—')} (${String(a.previous_check_in || '—')} - ${String(a.previous_check_out || '—')})`,
        new_value: `${String(a.new_status || '—')} (${String(a.new_check_in || '—')} - ${String(a.new_check_out || '—')})`,
        admin_name: String(a.edited_by || 'system'),
        date: String(a.edited_at || ''),
        reason: String(a.reason || ''),
      });
    }

    const leaves = db
      .prepare(`SELECT * FROM leave_requests WHERE employee_id = ? ORDER BY updated_at DESC LIMIT 50`)
      .all(id) as Array<Record<string, unknown>>;
    for (const l of leaves) {
      events.push({
        id: `lv-${l.id}`,
        category: 'leave',
        action: String(l.status || 'Pending').toUpperCase(),
        title: `${String(l.leave_category)} Leave (${String(l.start_date)} to ${String(l.end_date)})`,
        old_value: `${Number(l.total_days)} day(s) · ${String(l.pay_type)}`,
        new_value: String(l.status),
        admin_name: String(l.approved_by || l.created_by || 'system'),
        date: String(l.approved_at || l.updated_at || l.created_at || ''),
        reason: String(l.rejection_reason || l.reason || ''),
      });
    }

    const ots = db
      .prepare(`SELECT * FROM overtime_records WHERE employee_id = ? ORDER BY updated_at DESC LIMIT 50`)
      .all(id) as Array<Record<string, unknown>>;
    for (const o of ots) {
      events.push({
        id: `ot-${o.id}`,
        category: 'overtime',
        action: String(o.status || 'Pending').toUpperCase(),
        title: `Overtime ${String(o.ot_date)} (${String(o.day_type)})`,
        old_value: `${Number(o.ot_hours)}h @ ${Number(o.ot_rate)}`,
        new_value: `${Number(o.ot_amount)} (${String(o.status)})`,
        admin_name: String(o.approved_by || o.created_by || 'system'),
        date: String(o.approved_at || o.updated_at || o.created_at || ''),
        reason: String(o.notes || ''),
      });
    }

    const policyAudits = db
      .prepare(
        `SELECT * FROM audit_logs
         WHERE entity_type IN ('EmployeePolicy', 'EmployeeSchedule', 'Employee', 'EmployeeAdvance')
           AND (entity_id = ? OR entity_id LIKE ?)
         ORDER BY created_at DESC LIMIT 50`
      )
      .all(emp.employee_code, `${emp.id}-%`) as Array<Record<string, unknown>>;
    for (const p of policyAudits) {
      events.push({
        id: `aud-${p.id}`,
        category: String(p.entity_type) === 'EmployeeAdvance' ? 'advance' : 'settings',
        action: String(p.action || 'UPDATE'),
        title: `${String(p.entity_type)}`,
        new_value: String(p.details || ''),
        admin_name: String(p.username || 'system'),
        date: String(p.created_at || ''),
        reason: '',
      });
    }

    const loanTxs = db
      .prepare(
        `SELECT t.*, l.loan_code
         FROM employee_loan_transactions t
         JOIN employee_loans l ON l.id = t.loan_id
         WHERE t.employee_id = ?
         ORDER BY t.tx_date DESC, t.id DESC
         LIMIT 60`
      )
      .all(id) as Array<Record<string, unknown>>;
    for (const lt of loanTxs) {
      events.push({
        id: `loan-${lt.id}`,
        category: 'loan',
        action: String(lt.tx_type || 'LOAN'),
        title: `${String(lt.tx_type)} (${String(lt.loan_code || '')})`,
        old_value: `${Number(lt.amount || 0)} · ${String(lt.payment_method || 'Cash')}`,
        new_value: `Balance: ${Number(lt.balance_after || 0)}${Number(lt.is_reversed || 0) === 1 ? ' [Reversed]' : ''}`,
        admin_name: String(lt.created_by || 'system'),
        date: String(lt.tx_date || lt.created_at || ''),
        reason: String(lt.description || lt.notes || ''),
      });
    }

    events.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    res.json({ events });
  });

  // ---------------- LEAVE MANAGEMENT ----------------
  router.get('/employees/:id/leave-balances', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid employee ID' }); return; }
    if (!assertSelfOrPerm(req, res, id, ['employees.manage', 'attendance.manage', 'leaves.manage', 'salaries.view'])) return;
    const db = getDb();
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id) as Employee | undefined;
    if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }
    const yearRaw = Number(req.query.year || new Date().getFullYear());
    const year = Number.isInteger(yearRaw) && yearRaw >= 2000 && yearRaw <= 2100 ? yearRaw : new Date().getFullYear();
    res.json({ balances: computeLeaveBalancesForYear(db, emp, year) });
  });

  router.get('/leaves', (req: Request, res: Response) => {
    const db = getDb();
    const empIdParam = parseId(req.query.employee_id);
    const statusParam = String(req.query.status || '').trim();
    const canManage = hasAnyPerm(req, ['employees.manage', 'attendance.manage', 'leaves.manage', 'salaries.view']);

    const conditions: string[] = [];
    const params: (string | number)[] = [];

    if (!canManage) {
      const linkedId = getLinkedEmployeeId(req);
      if (!linkedId) { res.status(403).json({ error: 'Permission denied.' }); return; }
      conditions.push(`lr.employee_id = ?`);
      params.push(linkedId);
    } else if (empIdParam) {
      conditions.push(`lr.employee_id = ?`);
      params.push(empIdParam);
    }

    if (statusParam && statusParam !== 'all') {
      conditions.push(`lr.status = ?`);
      params.push(statusParam);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const leaves = db
      .prepare(
        `SELECT lr.*, e.employee_code, e.full_name AS employee_name, e.designation, e.department
         FROM leave_requests lr
         JOIN employees e ON e.id = lr.employee_id
         ${where}
         ORDER BY lr.start_date DESC, lr.id DESC
         LIMIT 500`
      )
      .all(...params);
    res.json({ leaves });
  });

  router.post('/leaves', (req: Request, res: Response) => {
    const parsed = leaveRequestCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid leave request.' });
      return;
    }
    const d = parsed.data;
    const canManage = hasAnyPerm(req, ['leaves.manage', 'employees.manage', 'attendance.manage']);
    if (!canManage) {
      const linkedId = getLinkedEmployeeId(req);
      if (!linkedId || linkedId !== d.employee_id) {
        res.status(403).json({ error: 'Permission denied: you can only submit leaves for yourself.' });
        return;
      }
    }
    if (d.end_date < d.start_date) {
      res.status(400).json({ error: 'End date cannot be before start date.' });
      return;
    }

    const db = getDb();
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(d.employee_id) as Employee | undefined;
    if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }

    const dates = enumerateDatesInclusive(d.start_date, d.end_date);
    const totalDays =
      d.leave_category === 'Half-Day'
        ? 0.5
        : d.total_days !== undefined
          ? round2(d.total_days)
          : dates.length;
    const payType = leaveCategoryPayType(d.leave_category);
    const finalStatus = canManage && d.status ? d.status : 'Pending';
    const actor = req.authUser?.username || 'system';

    const created = withTransaction((tx) => {
      const info = tx
        .prepare(
          `INSERT INTO leave_requests (
             employee_id, leave_category, pay_type, start_date, end_date, total_days,
             reason, status, approved_by, approved_at, created_by
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          d.employee_id,
          d.leave_category,
          payType,
          d.start_date,
          d.end_date,
          totalDays,
          d.reason,
          finalStatus,
          finalStatus === 'Approved' ? actor : '',
          finalStatus === 'Approved' ? new Date().toISOString() : null,
          actor
        );
      const leaveId = Number(info.lastInsertRowid);

      if (finalStatus === 'Approved') {
        syncLeaveToAttendance(tx, d.employee_id, d.leave_category, payType, dates, d.reason, actor);
      }
      return tx.prepare(`SELECT * FROM leave_requests WHERE id = ?`).get(leaveId);
    });

    if (req.authUser) {
      writeAuditLog(
        req.authUser,
        'CREATE',
        'LeaveRequest',
        `${d.employee_id}-${d.start_date}`,
        `${d.leave_category} leave (${totalDays}d, ${payType}) for ${emp.full_name} [${finalStatus}]`
      );
    }
    res.status(201).json({ leave: created });
  });

  function syncLeaveToAttendance(
    tx: ReturnType<typeof getDb>,
    employeeId: number,
    leaveCategory: string,
    payType: 'Paid' | 'Unpaid',
    dates: string[],
    reason: string,
    actor: string
  ) {
    const attStatus = leaveCategory === 'Half-Day' ? 'Half Day' : 'Leave';
    const attLeaveType = leaveCategory === 'Half-Day' ? 'None' : payType;
    const upsert = tx.prepare(
      `INSERT INTO attendance_records (
         employee_id, attendance_date, status, leave_type, check_in, check_out,
         late_minutes, early_departure_minutes, overtime_minutes, work_minutes, break_minutes,
         is_manual_edit, last_edited_by, last_edited_at, edit_reason, notes, marked_by, updated_at
       ) VALUES (?, ?, ?, ?, '', '', 0, 0, 0, 0, 0, 1, ?, datetime('now'), ?, ?, ?, datetime('now'))
       ON CONFLICT(employee_id, attendance_date) DO UPDATE SET
         status = excluded.status,
         leave_type = excluded.leave_type,
         notes = excluded.notes,
         is_manual_edit = 1,
         last_edited_by = excluded.last_edited_by,
         last_edited_at = datetime('now'),
         edit_reason = excluded.edit_reason,
         updated_at = datetime('now')`
    );
    const noteText = `${leaveCategory} Leave${reason ? ` — ${reason}` : ''}`;
    for (const dt of dates) {
      upsert.run(employeeId, dt, attStatus, attLeaveType, actor, 'Approved leave sync', noteText, actor);
    }
  }

  router.put(
    '/leaves/:id/status',
    requireAnyPermission(['leaves.manage', 'employees.manage', 'attendance.manage']),
    (req: Request, res: Response) => {
      const id = parseId(req.params.id);
      if (!id) { res.status(400).json({ error: 'Invalid leave request ID' }); return; }
      const parsed = leaveRequestActionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid status action.' });
        return;
      }
      const db = getDb();
      const existing = db.prepare(`SELECT * FROM leave_requests WHERE id = ?`).get(id) as
        | {
            id: number;
            employee_id: number;
            leave_category: string;
            pay_type: 'Paid' | 'Unpaid';
            start_date: string;
            end_date: string;
            total_days: number;
            reason: string;
            status: string;
          }
        | undefined;
      if (!existing) { res.status(404).json({ error: 'Leave request not found' }); return; }

      const dates = enumerateDatesInclusive(existing.start_date, existing.end_date);
      const lockedMonth = dates.map((d) => toMonthKey(d)).find((mk) => isMonthLockedForEmployee(db, existing.employee_id, mk));
      if (lockedMonth) {
        res.status(409).json({ error: `Cannot update leave: payroll for ${monthKeyToLabel(lockedMonth)} is locked.` });
        return;
      }

      const actor = req.authUser?.username || 'system';
      withTransaction((tx) => {
        tx.prepare(
          `UPDATE leave_requests
           SET status = ?, approved_by = ?, approved_at = datetime('now'), rejection_reason = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(parsed.data.status, actor, parsed.data.rejection_reason || '', id);

        if (parsed.data.status === 'Approved') {
          syncLeaveToAttendance(tx, existing.employee_id, existing.leave_category, existing.pay_type, dates, existing.reason, actor);
        } else if (parsed.data.status === 'Rejected' && existing.status === 'Approved') {
          // Remove leave-synced attendance rows when an approved leave is reverted/rejected
          const delStmt = tx.prepare(
            `DELETE FROM attendance_records WHERE employee_id = ? AND attendance_date = ? AND edit_reason = 'Approved leave sync'`
          );
          for (const dt of dates) delStmt.run(existing.employee_id, dt);
        }
      });

      if (req.authUser) {
        writeAuditLog(
          req.authUser,
          'UPDATE',
          'LeaveRequest',
          `${existing.employee_id}-${id}`,
          `${parsed.data.status} ${existing.leave_category} leave (${existing.start_date} to ${existing.end_date})${parsed.data.rejection_reason ? ` — ${parsed.data.rejection_reason}` : ''}`
        );
      }
      res.json({ leave: db.prepare(`SELECT * FROM leave_requests WHERE id = ?`).get(id) });
    }
  );

  router.delete(
    '/leaves/:id',
    requireAnyPermission(['leaves.manage', 'employees.manage', 'attendance.manage']),
    (req: Request, res: Response) => {
      const id = parseId(req.params.id);
      if (!id) { res.status(400).json({ error: 'Invalid leave request ID' }); return; }
      const db = getDb();
      const existing = db.prepare(`SELECT * FROM leave_requests WHERE id = ?`).get(id) as
        | { id: number; employee_id: number; start_date: string; end_date: string; leave_category: string; status: string }
        | undefined;
      if (!existing) { res.status(404).json({ error: 'Leave request not found' }); return; }
      const dates = enumerateDatesInclusive(existing.start_date, existing.end_date);
      if (existing.status === 'Approved') {
        const lockedMonth = dates.map((d) => toMonthKey(d)).find((mk) => isMonthLockedForEmployee(db, existing.employee_id, mk));
        if (lockedMonth) {
          res.status(409).json({ error: `Cannot delete approved leave: payroll for ${monthKeyToLabel(lockedMonth)} is locked.` });
          return;
        }
      }
      withTransaction((tx) => {
        if (existing.status === 'Approved') {
          const delStmt = tx.prepare(
            `DELETE FROM attendance_records WHERE employee_id = ? AND attendance_date = ? AND edit_reason = 'Approved leave sync'`
          );
          for (const dt of dates) delStmt.run(existing.employee_id, dt);
        }
        tx.prepare(`DELETE FROM leave_requests WHERE id = ?`).run(id);
      });
      if (req.authUser) {
        writeAuditLog(req.authUser, 'DELETE', 'LeaveRequest', `${existing.employee_id}-${id}`, `Deleted ${existing.leave_category} leave (${existing.start_date})`);
      }
      res.json({ ok: true });
    }
  );

  // ---------------- OVERTIME MANAGEMENT ----------------
  router.get('/overtime', (req: Request, res: Response) => {
    const db = getDb();
    const empIdParam = parseId(req.query.employee_id);
    const monthParam = String(req.query.month || '').trim();
    const statusParam = String(req.query.status || '').trim();
    const canManage = hasAnyPerm(req, ['overtime.manage', 'employees.manage', 'attendance.manage', 'salaries.view']);

    const conditions: string[] = [];
    const params: (string | number)[] = [];

    if (!canManage) {
      const linkedId = getLinkedEmployeeId(req);
      if (!linkedId) { res.status(403).json({ error: 'Permission denied.' }); return; }
      conditions.push(`o.employee_id = ?`);
      params.push(linkedId);
    } else if (empIdParam) {
      conditions.push(`o.employee_id = ?`);
      params.push(empIdParam);
    }

    if (isValidMonthKey(monthParam)) {
      const { from, to } = getMonthDateBounds(monthParam);
      conditions.push(`o.ot_date BETWEEN ? AND ?`);
      params.push(from, to);
    }
    if (statusParam && statusParam !== 'all') {
      conditions.push(`o.status = ?`);
      params.push(statusParam);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const records = db
      .prepare(
        `SELECT o.*, e.employee_code, e.full_name AS employee_name, e.designation, e.department
         FROM overtime_records o
         JOIN employees e ON e.id = o.employee_id
         ${where}
         ORDER BY o.ot_date DESC, o.id DESC
         LIMIT 500`
      )
      .all(...params);
    res.json({ records });
  });

  router.post(
    '/overtime/sync',
    requireAnyPermission(['overtime.manage', 'employees.manage', 'attendance.manage']),
    (req: Request, res: Response) => {
      const monthKey = isValidMonthKey(String(req.body?.month || '')) ? String(req.body.month) : toMonthKey();
      const empIdFilter = parseId(req.body?.employee_id);
      const { from, to } = getMonthDateBounds(monthKey);
      const db = getDb();
      const globals = extractGlobalPayrollSettings(getSettingsMap());

      const emps = empIdFilter
        ? (db.prepare(`SELECT * FROM employees WHERE id = ?`).all(empIdFilter) as unknown as Employee[])
        : (db.prepare(`SELECT * FROM employees WHERE is_active = 1`).all() as unknown as Employee[]);

      let synced = 0;
      const actor = req.authUser?.username || 'system';

      withTransaction((tx) => {
        for (const emp of emps) {
          const policy = resolveEmployeePolicy(emp, globals);
          const rates = computeBaseRates(emp.salary_type || globals.salaryDefaultType, Number(emp.monthly_salary || 0), policy);
          const attRows = tx
            .prepare(
              `SELECT * FROM attendance_records
               WHERE employee_id = ? AND attendance_date BETWEEN ? AND ?`
            )
            .all(emp.id, from, to) as Array<Record<string, unknown>>;

          for (const rec of attRows) {
            const otDate = String(rec.attendance_date);
            const metrics = calculateDailyAttendanceMetrics({
              checkIn: String(rec.check_in || ''),
              checkOut: String(rec.check_out || ''),
              schedule: policy,
              currentStatus: String(rec.status || 'Present'),
            });
            const otMins =
              Number(rec.is_manual_edit || 0) === 1 && Number(rec.overtime_minutes || 0) > 0
                ? Number(rec.overtime_minutes || 0)
                : metrics.overtimeMinutes;
            if (otMins <= 0) continue;

            const isHoliday = String(rec.status) === 'Holiday' || isWeeklyHoliday(otDate, policy.weeklyHolidays);
            const dayType: 'Normal' | 'Holiday' = isHoliday ? 'Holiday' : 'Normal';
            const otHours = round2(otMins / 60);
            const otRate = isHoliday ? rates.holidayOtRate : rates.normalOtRate;
            const otAmount = round2(otHours * otRate);

            const existing = tx
              .prepare(`SELECT id, status FROM overtime_records WHERE employee_id = ? AND ot_date = ? AND source = 'Attendance'`)
              .get(emp.id, otDate) as { id: number; status: string } | undefined;

            if (!existing) {
              tx.prepare(
                `INSERT INTO overtime_records (
                   employee_id, ot_date, day_type, ot_hours, ot_rate, ot_amount, source, status, notes, created_by
                 ) VALUES (?, ?, ?, ?, ?, ?, 'Attendance', ?, ?, ?)`
              ).run(
                emp.id,
                otDate,
                dayType,
                otHours,
                otRate,
                otAmount,
                policy.overtimeRequireApproval ? 'Pending' : 'Approved',
                `Synced from attendance (${otMins} min)`,
                actor
              );
              synced += 1;
            } else if (existing.status === 'Pending') {
              tx.prepare(
                `UPDATE overtime_records
                 SET day_type = ?, ot_hours = ?, ot_rate = ?, ot_amount = ?, updated_at = datetime('now')
                 WHERE id = ?`
              ).run(dayType, otHours, otRate, otAmount, existing.id);
              synced += 1;
            }
          }
        }
      });

      if (req.authUser && synced > 0) {
        writeAuditLog(req.authUser, 'SYNC', 'OvertimeRecord', monthKey, `Synced ${synced} attendance overtime record(s) for ${monthKey}`);
      }
      res.json({ synced, month: monthKey });
    }
  );

  router.post(
    '/overtime',
    requireAnyPermission(['overtime.manage', 'employees.manage', 'attendance.manage']),
    (req: Request, res: Response) => {
      const parsed = overtimeRecordSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid overtime entry.' });
        return;
      }
      const d = parsed.data;
      const db = getDb();
      const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(d.employee_id) as Employee | undefined;
      if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }

      const globals = extractGlobalPayrollSettings(getSettingsMap());
      const policy = resolveEmployeePolicy(emp, globals);
      const rates = computeBaseRates(emp.salary_type || globals.salaryDefaultType, Number(emp.monthly_salary || 0), policy);
      const hasCustomRate = d.ot_rate !== null && d.ot_rate !== undefined && d.ot_rate >= 0;
      const otRate = hasCustomRate
        ? round2(d.ot_rate!)
        : d.day_type === 'Holiday'
          ? rates.holidayOtRate
          : rates.normalOtRate;
      const otAmount = round2(d.ot_hours * otRate);
      const status = d.status || (policy.overtimeRequireApproval ? 'Pending' : 'Approved');
      const actor = req.authUser?.username || 'system';

      try {
        const info = db
          .prepare(
            `INSERT INTO overtime_records (
               employee_id, ot_date, day_type, ot_hours, ot_rate, ot_amount, source, status, notes, approved_by, approved_at, created_by
             ) VALUES (?, ?, ?, ?, ?, ?, 'Manual', ?, ?, ?, ?, ?)`
          )
          .run(
            d.employee_id,
            d.ot_date,
            d.day_type,
            d.ot_hours,
            otRate,
            otAmount,
            status,
            d.notes,
            status === 'Approved' ? actor : '',
            status === 'Approved' ? new Date().toISOString() : null,
            actor
          );
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            'CREATE',
            'OvertimeRecord',
            `${d.employee_id}-${d.ot_date}`,
            `Added ${d.day_type} OT: ${d.ot_hours}h @ ${otRate} = ${otAmount} (${status})`
          );
        }
        res.status(201).json({ record: db.prepare(`SELECT * FROM overtime_records WHERE id = ?`).get(Number(info.lastInsertRowid)) });
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.includes('UNIQUE')) {
          res.status(409).json({ error: 'A manual overtime entry already exists for this employee on that date. Edit the existing record instead.' });
          return;
        }
        res.status(500).json({ error: 'Failed to save overtime record.' });
      }
    }
  );

  router.put(
    '/overtime/:id',
    requireAnyPermission(['overtime.manage', 'employees.manage', 'attendance.manage']),
    (req: Request, res: Response) => {
      const id = parseId(req.params.id);
      if (!id) { res.status(400).json({ error: 'Invalid overtime ID' }); return; }
      const parsed = overtimeRecordSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid overtime entry.' });
        return;
      }
      const db = getDb();
      const existing = db.prepare(`SELECT * FROM overtime_records WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
      if (!existing) { res.status(404).json({ error: 'Overtime record not found' }); return; }
      const empId = Number(existing.employee_id);
      if (isMonthLockedForEmployee(db, empId, toMonthKey(String(existing.ot_date)))) {
        res.status(409).json({ error: 'Cannot edit overtime: payroll for this month is locked.' });
        return;
      }
      const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(empId) as unknown as Employee;
      const globals = extractGlobalPayrollSettings(getSettingsMap());
      const policy = resolveEmployeePolicy(emp, globals);
      const rates = computeBaseRates(emp.salary_type || globals.salaryDefaultType, Number(emp.monthly_salary || 0), policy);
      const d = parsed.data;
      const otRate =
        d.ot_rate !== null && d.ot_rate !== undefined && d.ot_rate >= 0
          ? round2(d.ot_rate)
          : d.day_type === 'Holiday'
            ? rates.holidayOtRate
            : rates.normalOtRate;
      const otAmount = round2(d.ot_hours * otRate);

      db.prepare(
        `UPDATE overtime_records
         SET ot_date = ?, day_type = ?, ot_hours = ?, ot_rate = ?, ot_amount = ?, notes = ?, status = COALESCE(?, status), updated_at = datetime('now')
         WHERE id = ?`
      ).run(d.ot_date, d.day_type, d.ot_hours, otRate, otAmount, d.notes, d.status ?? null, id);

      if (req.authUser) {
        writeAuditLog(req.authUser, 'UPDATE', 'OvertimeRecord', `${empId}-${id}`, `Updated OT ${d.ot_date}: ${d.ot_hours}h @ ${otRate} = ${otAmount}`);
      }
      res.json({ record: db.prepare(`SELECT * FROM overtime_records WHERE id = ?`).get(id) });
    }
  );

  router.put(
    '/overtime/:id/status',
    requireAnyPermission(['overtime.manage', 'employees.manage', 'salaries.approve']),
    (req: Request, res: Response) => {
      const id = parseId(req.params.id);
      if (!id) { res.status(400).json({ error: 'Invalid overtime ID' }); return; }
      const parsed = overtimeActionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid status.' });
        return;
      }
      const db = getDb();
      const existing = db.prepare(`SELECT * FROM overtime_records WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
      if (!existing) { res.status(404).json({ error: 'Overtime record not found' }); return; }
      const empId = Number(existing.employee_id);
      if (isMonthLockedForEmployee(db, empId, toMonthKey(String(existing.ot_date)))) {
        res.status(409).json({ error: 'Cannot modify overtime status: payroll for this month is locked.' });
        return;
      }
      const actor = req.authUser?.username || 'system';
      db.prepare(
        `UPDATE overtime_records
         SET status = ?, approved_by = ?, approved_at = datetime('now'),
             notes = CASE WHEN ? != '' THEN ? ELSE notes END,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(parsed.data.status, actor, parsed.data.notes, parsed.data.notes, id);

      if (req.authUser) {
        writeAuditLog(req.authUser, 'UPDATE', 'OvertimeRecord', `${empId}-${id}`, `${parsed.data.status} OT for ${String(existing.ot_date)} (${Number(existing.ot_amount)})`);
      }
      res.json({ record: db.prepare(`SELECT * FROM overtime_records WHERE id = ?`).get(id) });
    }
  );

  router.delete(
    '/overtime/:id',
    requireAnyPermission(['overtime.manage', 'employees.manage', 'attendance.manage']),
    (req: Request, res: Response) => {
      const id = parseId(req.params.id);
      if (!id) { res.status(400).json({ error: 'Invalid overtime ID' }); return; }
      const db = getDb();
      const existing = db.prepare(`SELECT * FROM overtime_records WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
      if (!existing) { res.status(404).json({ error: 'Overtime record not found' }); return; }
      if (isMonthLockedForEmployee(db, Number(existing.employee_id), toMonthKey(String(existing.ot_date)))) {
        res.status(409).json({ error: 'Cannot delete overtime: payroll for this month is locked.' });
        return;
      }
      db.prepare(`DELETE FROM overtime_records WHERE id = ?`).run(id);
      if (req.authUser) {
        writeAuditLog(req.authUser, 'DELETE', 'OvertimeRecord', `${existing.employee_id}-${id}`, `Deleted OT ${String(existing.ot_date)}`);
      }
      res.json({ ok: true });
    }
  );

  // ---------------- ADVANCE SALARY MANAGEMENT ----------------
  router.get('/advances', (req: Request, res: Response) => {
    const db = getDb();
    const empIdParam = parseId(req.query.employee_id);
    const canManage = hasAnyPerm(req, ['salaries.view', 'salaries.edit', 'employees.manage']);
    const conditions: string[] = [];
    const params: (string | number)[] = [];
    if (!canManage) {
      const linkedId = getLinkedEmployeeId(req);
      if (!linkedId) { res.status(403).json({ error: 'Permission denied.' }); return; }
      conditions.push(`a.employee_id = ?`);
      params.push(linkedId);
    } else if (empIdParam) {
      conditions.push(`a.employee_id = ?`);
      params.push(empIdParam);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const advances = db
      .prepare(
        `SELECT a.*, e.employee_code, e.full_name AS employee_name
         FROM employee_advances a JOIN employees e ON e.id = a.employee_id
         ${where}
         ORDER BY a.advance_date DESC, a.id DESC LIMIT 300`
      )
      .all(...params);
    res.json({ advances });
  });

  router.post(
    '/advances',
    requireAnyPermission(['salaries.edit', 'salaries.approve', 'employees.manage']),
    (req: Request, res: Response) => {
      const parsed = employeeAdvanceSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid advance request.' });
        return;
      }
      const d = parsed.data;
      const db = getDb();
      const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(d.employee_id) as Employee | undefined;
      if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }
      const entryType = d.entry_type || 'Advance';
      const globals = extractGlobalPayrollSettings(getSettingsMap());
      if (entryType === 'Advance') {
        if (!globals.advanceSalaryEnabled) {
          res.status(400).json({ error: 'Advance salary is currently disabled in Employee Settings.' });
          return;
        }
        const maxAllowed =
          emp.salary_type === 'Monthly' && globals.advanceMaxPercent > 0
            ? round2((Number(emp.monthly_salary || 0) * globals.advanceMaxPercent) / 100)
            : Infinity;
        if (d.amount > maxAllowed) {
          res.status(400).json({ error: `Advance exceeds the configured limit of ${globals.advanceMaxPercent}% (${maxAllowed}).` });
          return;
        }
      }
      const monthKey = isValidMonthKey(d.month_key) ? d.month_key : toMonthKey(d.advance_date);
      const actor = req.authUser?.username || 'system';
      const info = db
        .prepare(
          `INSERT INTO employee_advances (
             employee_id, advance_date, month_key, entry_type, amount, payment_method, status, reason, approved_by, created_by
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          d.employee_id,
          d.advance_date,
          monthKey,
          entryType,
          d.amount,
          d.payment_method,
          d.status,
          d.reason,
          d.status === 'Approved' ? actor : '',
          actor
        );
      if (req.authUser) {
        writeAuditLog(
          req.authUser,
          'CREATE',
          'EmployeeAdvance',
          `${d.employee_id}-${monthKey}`,
          `Recorded ${entryType} ${d.amount} for ${emp.full_name} (${d.advance_date}${d.reason ? ` — ${d.reason}` : ''})`
        );
      }
      res.status(201).json({ advance: db.prepare(`SELECT * FROM employee_advances WHERE id = ?`).get(Number(info.lastInsertRowid)) });
    }
  );

  router.put(
    '/advances/:id',
    requireAnyPermission(['salaries.edit', 'salaries.approve', 'employees.manage']),
    (req: Request, res: Response) => {
      const id = parseId(req.params.id);
      if (!id) { res.status(400).json({ error: 'Invalid entry ID' }); return; }
      const parsed = employeeAdvanceSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid entry details.' });
        return;
      }
      const db = getDb();
      const existing = db.prepare(`SELECT * FROM employee_advances WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
      if (!existing) { res.status(404).json({ error: 'Entry not found' }); return; }
      if (existing.deducted_in_salary_id) {
        res.status(409).json({ error: 'Cannot edit an entry that has already been settled in payroll.' });
        return;
      }
      const d = parsed.data;
      const entryType = d.entry_type || String(existing.entry_type || 'Advance');
      const monthKey = isValidMonthKey(d.month_key) ? d.month_key : toMonthKey(d.advance_date);
      db.prepare(
        `UPDATE employee_advances
         SET advance_date = ?, month_key = ?, entry_type = ?, amount = ?, payment_method = ?, status = ?, reason = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(d.advance_date, monthKey, entryType, d.amount, d.payment_method, d.status, d.reason, id);
      if (req.authUser) {
        writeAuditLog(req.authUser, 'UPDATE', 'EmployeeAdvance', `${existing.employee_id}-${id}`, `Updated ${entryType} to ${d.amount} (${d.advance_date})`);
      }
      res.json({ advance: db.prepare(`SELECT * FROM employee_advances WHERE id = ?`).get(id) });
    }
  );

  router.delete(
    '/advances/:id',
    requireAnyPermission(['salaries.edit', 'salaries.approve', 'employees.manage']),
    (req: Request, res: Response) => {
      const id = parseId(req.params.id);
      if (!id) { res.status(400).json({ error: 'Invalid advance ID' }); return; }
      const db = getDb();
      const existing = db.prepare(`SELECT * FROM employee_advances WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
      if (!existing) { res.status(404).json({ error: 'Advance not found' }); return; }
      if (existing.deducted_in_salary_id) {
        res.status(409).json({ error: 'Cannot delete an advance that has already been deducted in payroll.' });
        return;
      }
      db.prepare(`DELETE FROM employee_advances WHERE id = ?`).run(id);
      if (req.authUser) {
        writeAuditLog(req.authUser, 'DELETE', 'EmployeeAdvance', `${existing.employee_id}-${id}`, `Deleted advance of ${Number(existing.amount)}`);
      }
      res.json({ ok: true });
    }
  );

  // ---------------- EMPLOYEE DAILY SALARY LEDGER (ROOZ KA HISAB) ----------------
  router.get('/employees/:id/ledger', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid employee ID' }); return; }
    if (!assertSelfOrPerm(req, res, id, ['employees.manage', 'attendance.manage', 'salaries.view', 'salaries.edit'])) return;
    const rawMonth = String(req.query.month || '').trim();
    const monthKey = isValidMonthKey(rawMonth) ? rawMonth : toMonthKey();
    const { from, to } = getMonthDateBounds(monthKey);
    const db = getDb();

    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id) as Employee | undefined;
    if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }

    const globals = extractGlobalPayrollSettings(getSettingsMap());
    const policy = resolveEmployeePolicy(emp, globals);

    const attendance = db
      .prepare(
        `SELECT id, attendance_date, status, leave_type, check_in, check_out,
                late_minutes, overtime_minutes, work_minutes, is_manual_edit, notes
         FROM attendance_records
         WHERE employee_id = ? AND attendance_date BETWEEN ? AND ?
         ORDER BY attendance_date ASC`
      )
      .all(id, from, to) as unknown as EmployeeLedgerAttendanceRow[];

    const overtimeRecords = db
      .prepare(
        `SELECT id, ot_date, day_type, ot_hours, ot_rate, ot_amount, source, status, notes
         FROM overtime_records
         WHERE employee_id = ? AND ot_date BETWEEN ? AND ?
         ORDER BY ot_date ASC, id ASC`
      )
      .all(id, from, to) as unknown as EmployeeLedgerOvertimeRow[];

    const advances = db
      .prepare(
        `SELECT id, advance_date, month_key, COALESCE(entry_type, 'Advance') AS entry_type,
                amount, payment_method, status, reason, deducted_in_salary_id
         FROM employee_advances
         WHERE employee_id = ? AND (month_key = ? OR substr(advance_date, 1, 7) = ?)
         ORDER BY advance_date ASC, id ASC`
      )
      .all(id, monthKey, monthKey) as unknown as EmployeeLedgerAdvanceRow[];

    const salaryPayments = db
      .prepare(
        `SELECT id, month_key, month_label, payment_date, amount, payment_method, status, notes
         FROM salary_payments
         WHERE employee_id = ? AND (month_key = ? OR substr(payment_date, 1, 7) = ?)
         ORDER BY payment_date ASC, id ASC`
      )
      .all(id, monthKey, monthKey) as unknown as EmployeeLedgerSalaryRow[];

    const ledger = buildEmployeeDailyLedger({
      employee: emp,
      monthKey,
      policy,
      attendance,
      overtimeRecords,
      advances,
      salaryPayments,
    });

    res.json({
      employee: sanitizeEmployeeRow(emp as unknown as Record<string, unknown>, req.authUser),
      month: monthKey,
      month_label: ledger.summary.month_label,
      policy: {
        working_days: policy.workingDays,
        standard_hours: policy.standardHours,
        office_start: policy.officeStart,
        office_end: policy.officeEnd,
        grace_minutes: policy.graceMinutes,
        late_deduction_enabled: policy.lateDeductionEnabled,
        late_deduction_mode: policy.lateDeductionMode,
        overtime_enabled: policy.overtimeEnabled,
        overtime_normal_multiplier: policy.overtimeNormalMultiplier,
        overtime_holiday_multiplier: policy.overtimeHolidayMultiplier,
        half_day_deduction_factor: policy.halfDayDeductionFactor,
      },
      summary: ledger.summary,
      entries: ledger.entries,
    });
  });

  // ---------------- DAILY HISAB SHEET (ALL EMPLOYEES FOR ONE DATE) ----------------
  router.get(
    '/hr/daily-hisab',
    requireAnyPermission(['employees.manage', 'attendance.manage', 'salaries.view', 'salaries.edit']),
    (req: Request, res: Response) => {
      const rawDate = String(req.query.date || '').trim();
      const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : new Date().toISOString().slice(0, 10);
      const monthKey = toMonthKey(date);
      const { from, to } = getMonthDateBounds(monthKey);
      const db = getDb();
      const globals = extractGlobalPayrollSettings(getSettingsMap());

      const emps = db
        .prepare(`SELECT * FROM employees WHERE is_active = 1 ORDER BY full_name ASC`)
        .all() as unknown as Employee[];

      const rows = emps.map((emp) => {
        const policy = resolveEmployeePolicy(emp, globals);
        const attendance = db
          .prepare(
            `SELECT id, attendance_date, status, leave_type, check_in, check_out,
                    late_minutes, overtime_minutes, work_minutes, is_manual_edit, notes
             FROM attendance_records
             WHERE employee_id = ? AND attendance_date BETWEEN ? AND ?`
          )
          .all(emp.id, from, to) as unknown as EmployeeLedgerAttendanceRow[];
        const overtimeRecords = db
          .prepare(
            `SELECT id, ot_date, day_type, ot_hours, ot_rate, ot_amount, source, status, notes
             FROM overtime_records
             WHERE employee_id = ? AND ot_date BETWEEN ? AND ?`
          )
          .all(emp.id, from, to) as unknown as EmployeeLedgerOvertimeRow[];
        const advances = db
          .prepare(
            `SELECT id, advance_date, month_key, COALESCE(entry_type, 'Advance') AS entry_type,
                    amount, payment_method, status, reason, deducted_in_salary_id
             FROM employee_advances
             WHERE employee_id = ? AND (month_key = ? OR substr(advance_date, 1, 7) = ?)`
          )
          .all(emp.id, monthKey, monthKey) as unknown as EmployeeLedgerAdvanceRow[];
        const salaryPayments = db
          .prepare(
            `SELECT id, month_key, month_label, payment_date, amount, payment_method, status, notes
             FROM salary_payments
             WHERE employee_id = ? AND (month_key = ? OR substr(payment_date, 1, 7) = ?)`
          )
          .all(emp.id, monthKey, monthKey) as unknown as EmployeeLedgerSalaryRow[];

        const ledger = buildEmployeeDailyLedger({
          employee: emp,
          monthKey,
          policy,
          attendance,
          overtimeRecords,
          advances,
          salaryPayments,
        });

        const dayAtt = attendance.find((a) => String(a.attendance_date).slice(0, 10) === date) || null;
        const dayResolved = dayAtt ? resolveAttendanceMinutes(dayAtt, policy) : null;
        const dayEntries = ledger.entries.filter((e) => e.date === date);
        const todayEarned = round2(
          dayEntries.filter((e) => e.entry_type === 'Attendance').reduce((s, e) => s + e.plus, 0)
        );
        const todayOt = round2(
          dayEntries.filter((e) => e.entry_type === 'Overtime').reduce((s, e) => s + e.plus, 0)
        );
        const todayLateCut = round2(
          dayEntries.filter((e) => e.entry_type === 'Late Cut').reduce((s, e) => s + e.minus, 0)
        );
        const todayBonus = round2(
          dayEntries.filter((e) => e.entry_type === 'Bonus').reduce((s, e) => s + e.plus, 0)
        );
        const todayAdvance = round2(
          dayEntries.filter((e) => e.entry_type === 'Advance').reduce((s, e) => s + e.minus, 0)
        );
        const todayDeduction = round2(
          dayEntries.filter((e) => e.entry_type === 'Deduction').reduce((s, e) => s + e.minus, 0)
        );
        const todayNet = round2(todayEarned + todayOt + todayBonus - todayLateCut - todayAdvance - todayDeduction);

        return {
          employee_id: emp.id,
          employee_code: emp.employee_code,
          full_name: emp.full_name,
          designation: emp.designation,
          department: emp.department,
          salary_type: emp.salary_type,
          monthly_salary: Number(emp.monthly_salary || 0),
          daily_rate: ledger.summary.daily_rate,
          hourly_rate: ledger.summary.hourly_rate,
          per_minute_rate: ledger.summary.per_minute_rate,
          normal_ot_rate: ledger.summary.normal_ot_rate,
          working_days: policy.workingDays,
          shift_start: policy.officeStart,
          shift_end: policy.officeEnd,
          marked: Boolean(dayAtt),
          attendance_id: dayAtt?.id ?? null,
          status: dayAtt?.status || '',
          leave_type: dayAtt?.leave_type || 'None',
          check_in: dayAtt?.check_in || '',
          check_out: dayAtt?.check_out || '',
          late_minutes: dayResolved?.lateMinutes ?? 0,
          overtime_minutes: dayResolved?.overtimeMinutes ?? 0,
          notes: dayAtt?.notes || '',
          today_earned: todayEarned,
          today_ot: todayOt,
          today_late_cut: todayLateCut,
          today_bonus: todayBonus,
          today_advance: todayAdvance,
          today_deduction: todayDeduction,
          today_net: todayNet,
          month_net_payable: ledger.summary.net_payable,
          month_earned: ledger.summary.attendance_earned,
          month_ot: ledger.summary.overtime_amount,
          month_late_cut: ledger.summary.late_deduction,
          month_advances: ledger.summary.advances_total,
          month_paid: ledger.summary.salary_paid_total,
        };
      });

      const totals = {
        employees: rows.length,
        marked: rows.filter((r) => r.marked).length,
        today_earned: round2(rows.reduce((s, r) => s + r.today_earned, 0)),
        today_ot: round2(rows.reduce((s, r) => s + r.today_ot, 0)),
        today_late_cut: round2(rows.reduce((s, r) => s + r.today_late_cut, 0)),
        today_advances: round2(rows.reduce((s, r) => s + r.today_advance, 0)),
        today_bonus: round2(rows.reduce((s, r) => s + r.today_bonus, 0)),
        today_net: round2(rows.reduce((s, r) => s + r.today_net, 0)),
        month_net_payable: round2(rows.reduce((s, r) => s + r.month_net_payable, 0)),
      };

      res.json({ date, month: monthKey, month_label: monthKeyToLabel(monthKey), rows, totals });
    }
  );

  // ---------------- POLICY-AWARE PAYROLL PREVIEW & BULK GENERATION ----------------
  router.get('/payroll/preview-employee', requirePermission('salaries.view'), (req: Request, res: Response) => {
    const empId = parseId(req.query.employee_id);
    if (!empId) { res.status(400).json({ error: 'Invalid employee ID' }); return; }
    const monthKey = isValidMonthKey(String(req.query.month || '')) ? String(req.query.month) : toMonthKey();
    const db = getDb();
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(empId) as Employee | undefined;
    if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }
    const rawBase = req.query.base_salary !== undefined && req.query.base_salary !== '' ? Number(req.query.base_salary) : undefined;
    const rawWd = req.query.working_days !== undefined && req.query.working_days !== '' ? Number(req.query.working_days) : undefined;
    const preview = buildEmployeePolicyPreview(db, emp, monthKey, { baseSalary: rawBase, workingDays: rawWd });

    res.json({
      employee_id: preview.employee_id,
      month: preview.month,
      month_label: preview.month_label,
      salary_type: preview.salary_type,
      base_rate: preview.base_rate,
      working_days: preview.working_days,
      standard_hours: preview.standard_hours,
      summary: preview.summary,
      late_records: preview.late_records,
      approved_overtime: preview.approved_overtime,
      pending_advances_total: preview.pending_advances_total,
      active_loan: preview.active_loan,
      resolved_policy: preview.resolved_policy,
      defaults: {
        dailySalary: preview.calc.rates.dailySalary,
        hourlyRate: preview.calc.rates.hourlyRate,
        salaryDivisor: preview.calc.rates.salaryDivisor,
        overtimeDivisor: preview.calc.rates.overtimeDivisor,
        lateDeductionDivisor: preview.calc.rates.lateDeductionDivisor,
        leaveDeductionDays: preview.resolved_policy.leaveDeductionDays,
        lateDeductionMode: preview.calc.lateDeductionMode,
        lateDays: preview.summary.lateDays,
        lateRatePerMinute: preview.calc.rates.perMinuteRate,
        lateRatePerHour: preview.calc.rates.hourlyRate,
        lateMinutes: preview.summary.totalLateMinutes,
        lateDeduction: preview.calc.autoLateDeduction,
        otHours: preview.calc.totalOtHours,
        otRate: preview.calc.normalOtRate,
        otAmount: preview.calc.totalOtAmount,
        normalOtHours: preview.calc.normalOtHours,
        normalOtRate: preview.calc.normalOtRate,
        normalOtAmount: preview.calc.normalOtAmount,
        holidayOtHours: preview.calc.holidayOtHours,
        holidayOtRate: preview.calc.holidayOtRate,
        holidayOtAmount: preview.calc.holidayOtAmount,
        paidLeaveDays: preview.summary.paidLeaveDays,
        unpaidLeaveDays: preview.summary.unpaidLeaveDays,
        leaveDeduction: preview.calc.autoLeaveDeduction,
        absentHalfDeduction: preview.calc.absentHalfDeduction,
        bonus: preview.total_bonus_amount,
        advanceAmount: preview.pending_advances_total,
        loanId: preview.active_loan?.id ?? null,
        loanDeduction: preview.default_loan_deduction,
        otherDeductions: preview.total_other_deductions_amount,
        netSalary: preview.calc.netSalary,
      },
      calculation: {
        salaryType: preview.salary_type,
        dailyRate: preview.calc.rates.dailySalary,
        hourlyRate: preview.calc.rates.hourlyRate,
        lateRatePerMinute: preview.calc.rates.perMinuteRate,
        effectivePaidDays: preview.summary.effectivePaidDays,
        unpaidDayUnits: preview.summary.absentDays + preview.summary.unpaidLeaveDays + preview.summary.halfDays * preview.resolved_policy.halfDayDeductionFactor,
        attendanceDeduction: round2(preview.calc.lateDeduction + preview.calc.leaveDeduction + preview.calc.absentHalfDeduction),
        earnedPayable: preview.calc.earnedBase,
        lateMinutes: preview.summary.totalLateMinutes,
        lateDeduction: preview.calc.lateDeduction,
        otHours: preview.calc.totalOtHours,
        otRate: preview.calc.normalOtRate,
        otAmount: preview.calc.totalOtAmount,
        leaveDeduction: preview.calc.leaveDeduction,
        absentHalfDeduction: preview.calc.absentHalfDeduction,
        otherAllowances: 0,
        otherDeductions: preview.total_other_deductions_amount,
        netPayable: preview.calc.netSalary,
        remainingSalary: preview.calc.remainingSalary,
        status: preview.calc.status,
      },
    });
  });

  router.post(
    '/payroll/generate-bulk',
    requireAnyPermission(['salaries.edit', 'salaries.approve']),
    (req: Request, res: Response) => {
      const parsed = bulkPayrollGenerateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid payroll generation request.' });
        return;
      }
      const { month_key, employee_ids, payment_method, auto_mark_unpaid } = parsed.data;
      const paymentDate = parsed.data.payment_date || new Date().toISOString().slice(0, 10);
      const monthLabel = monthKeyToLabel(month_key);
      const db = getDb();
      const actor = req.authUser?.username || 'system';

      const emps =
        employee_ids && employee_ids.length > 0
          ? (db
              .prepare(`SELECT * FROM employees WHERE id IN (${employee_ids.map(() => '?').join(',')})`)
              .all(...employee_ids) as unknown as Employee[])
          : (db.prepare(`SELECT * FROM employees WHERE is_active = 1`).all() as unknown as Employee[]);

      let created = 0;
      let skipped = 0;
      const skippedNames: string[] = [];

      withTransaction((tx) => {
        for (const emp of emps) {
          const exists = tx
            .prepare(`SELECT id FROM salary_payments WHERE employee_id = ? AND (month_key = ? OR month_label = ?) LIMIT 1`)
            .get(emp.id, month_key, monthLabel);
          if (exists) {
            skipped += 1;
            skippedNames.push(emp.full_name);
            continue;
          }

          const preview = buildEmployeePolicyPreview(tx, emp, month_key);
          const c = preview.calc;
          const paidAmount = auto_mark_unpaid ? 0 : c.netSalary;
          const remaining = Math.max(0, round2(c.netSalary - paidAmount));
          const payStatus = c.netSalary <= 0 || paidAmount >= c.netSalary - 0.005 ? 'Paid' : paidAmount > 0 ? 'Partially Paid' : 'Pending';

          const info = tx
            .prepare(
              `INSERT INTO salary_payments (
                 employee_id, month_label, month_key, salary_type, working_days,
                 present_days, absent_days, half_days, paid_leave_days, unpaid_leave_days, holiday_days,
                 late_days, late_minutes, late_deduction_mode, late_deduction_rate, late_deduction, late_deduction_manual,
                 ot_hours, ot_rate, ot_amount, ot_manual,
                 normal_ot_hours, normal_ot_rate, normal_ot_amount,
                 holiday_ot_hours, holiday_ot_rate, holiday_ot_amount,
                 leave_deduction, leave_deduction_manual,
                 other_allowances, other_deductions,
                 attendance_deduction, calculated_payable, manual_adjustment, adjustment_reason,
                  base_salary, advance_amount, loan_id, loan_deduction, loan_deduction_manual, deductions, bonus, net_salary, amount, remaining_salary,
                  payment_date, payment_method, status, approval_status, is_locked, policy_snapshot_json, notes, updated_at
                ) VALUES (
                  ?, ?, ?, ?, ?,
                  ?, ?, ?, ?, ?, ?,
                  ?, ?, ?, ?, ?, 0,
                  ?, ?, ?, 0,
                  ?, ?, ?,
                  ?, ?, ?,
                  ?, 0,
                  0, ?,
                  ?, ?, 0, 'Generated via monthly payroll',
                  ?, ?, ?, ?, 0, 0, ?, ?, ?, ?,
                  ?, ?, ?, 'Draft', 0, ?, '', datetime('now')
                )`
            )
            .run(
              emp.id,
              monthLabel,
              month_key,
              preview.salary_type,
              preview.working_days,
              preview.summary.presentDays,
              preview.summary.absentDays,
              preview.summary.halfDays,
              preview.summary.paidLeaveDays,
              preview.summary.unpaidLeaveDays,
              preview.summary.holidayDays,
              preview.summary.lateDays,
              preview.summary.totalLateMinutes,
              c.lateDeductionMode,
              c.lateDeductionRate,
              c.lateDeduction,
              c.totalOtHours,
              c.normalOtRate,
              c.totalOtAmount,
              c.normalOtHours,
              c.normalOtRate,
              c.normalOtAmount,
              c.holidayOtHours,
              c.holidayOtRate,
              c.holidayOtAmount,
              c.leaveDeduction,
              preview.total_other_deductions_amount,
              round2(c.lateDeduction + c.leaveDeduction + c.absentHalfDeduction),
              c.earnedBase,
              preview.base_rate,
              preview.pending_advances_total,
              preview.active_loan?.id ?? null,
              c.loanDeduction,
              preview.total_bonus_amount,
              c.netSalary,
              paidAmount,
              remaining,
              paymentDate,
              payment_method,
              payStatus,
              JSON.stringify({ ...c.policySnapshot, loan_deduction: c.loanDeduction })
            );

          const salaryId = Number(info.lastInsertRowid);
          if ((paidAmount > 0 || payStatus === 'Paid') && c.loanDeduction > 0) {
            applyLoanDeductionForConfirmedSalary(tx, {
              employeeId: emp.id,
              salaryId,
              monthLabel,
              paymentDate,
              requestedAmount: c.loanDeduction,
              loanId: preview.active_loan?.id ?? null,
              actor,
            });
          }
          if (preview.pending_advances_total > 0) {
            tx.prepare(
              `UPDATE employee_advances
               SET deducted_in_salary_id = ?, status = 'Deducted', updated_at = datetime('now')
               WHERE employee_id = ? AND month_key = ? AND COALESCE(entry_type, 'Advance') = 'Advance'
                 AND status = 'Approved' AND deducted_in_salary_id IS NULL`
            ).run(salaryId, emp.id, month_key);
          }
          if (preview.pending_bonus_total > 0 || preview.pending_deduction_total > 0) {
            tx.prepare(
              `UPDATE employee_advances
               SET deducted_in_salary_id = ?, status = 'Deducted', updated_at = datetime('now')
               WHERE employee_id = ? AND month_key = ? AND COALESCE(entry_type, 'Advance') IN ('Bonus', 'Deduction')
                 AND status = 'Approved' AND deducted_in_salary_id IS NULL`
            ).run(salaryId, emp.id, month_key);
          }

          tx.prepare(
            `INSERT INTO salary_adjustment_logs (
               salary_id, employee_id, month_label, month_key, action, changes_json,
               previous_net_salary, new_net_salary,
               previous_late_deduction, new_late_deduction,
               previous_ot_amount, new_ot_amount,
               previous_leave_deduction, new_leave_deduction,
               reason, edited_by, edited_at
             ) VALUES (?, ?, ?, ?, 'CREATE', ?, 0, ?, 0, ?, 0, ?, 0, ?, 'Monthly payroll generated', ?, datetime('now'))`
          ).run(
            salaryId,
            emp.id,
            monthLabel,
            month_key,
            JSON.stringify([{ field: 'net_salary', label: 'Net Salary', previous: 0, next: c.netSalary }]),
            c.netSalary,
            c.lateDeduction,
            c.totalOtAmount,
            c.leaveDeduction,
            actor
          );

          created += 1;
        }
      });

      if (req.authUser) {
        writeAuditLog(req.authUser, 'GENERATE', 'Payroll', month_key, `Generated ${created} salary record(s) for ${monthLabel} (skipped ${skipped} existing).`);
      }
      res.status(201).json({ created, skipped, skipped_names: skippedNames, month_label: monthLabel });
    }
  );

  // ---------------- SALARY APPROVAL, FINALIZATION, LOCK & UNLOCK ----------------
  router.post(
    '/salaries/:id/approve',
    requireAnyPermission(['salaries.approve']),
    (req: Request, res: Response) => {
      const id = parseId(req.params.id);
      if (!id) { res.status(400).json({ error: 'Invalid salary ID' }); return; }
      const parsed = salaryWorkflowActionSchema.safeParse(req.body || {});
      const reason = parsed.success ? parsed.data.reason : '';
      const db = getDb();
      const row = db.prepare(`SELECT * FROM salary_payments WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
      if (!row) { res.status(404).json({ error: 'Salary record not found' }); return; }
      if (Number(row.is_locked || 0) === 1) {
        res.status(409).json({ error: 'Salary is locked. Unlock it first to change approval status.' });
        return;
      }
      const actor = req.authUser?.username || 'system';
      db.prepare(
        `UPDATE salary_payments SET approval_status = 'Approved', approved_by = ?, approved_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`
      ).run(actor, id);
      db.prepare(
        `INSERT INTO salary_adjustment_logs (salary_id, employee_id, month_label, month_key, action, changes_json, previous_net_salary, new_net_salary, reason, edited_by, edited_at)
         VALUES (?, ?, ?, ?, 'APPROVE', ?, ?, ?, ?, ?, datetime('now'))`
      ).run(
        id,
        Number(row.employee_id),
        String(row.month_label || ''),
        String(row.month_key || ''),
        JSON.stringify([{ field: 'approval_status', label: 'Approval Status', previous: String(row.approval_status || 'Draft'), next: 'Approved' }]),
        Number(row.net_salary || 0),
        Number(row.net_salary || 0),
        reason || 'Salary approved',
        actor
      );
      if (req.authUser) writeAuditLog(req.authUser, 'APPROVE', 'SalaryPayment', String(id), `Approved salary #${id} (${String(row.month_label)})`);
      res.json({ salary: db.prepare(`SELECT * FROM salary_payments WHERE id = ?`).get(id) });
    }
  );

  router.post(
    '/salaries/:id/finalize',
    requireAnyPermission(['salaries.approve']),
    (req: Request, res: Response) => {
      const id = parseId(req.params.id);
      if (!id) { res.status(400).json({ error: 'Invalid salary ID' }); return; }
      const parsed = salaryWorkflowActionSchema.safeParse(req.body || {});
      const reason = parsed.success ? parsed.data.reason : '';
      const db = getDb();
      const row = db.prepare(`SELECT * FROM salary_payments WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
      if (!row) { res.status(404).json({ error: 'Salary record not found' }); return; }
      const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(Number(row.employee_id)) as Employee | undefined;
      const globals = extractGlobalPayrollSettings(getSettingsMap());
      const snapshotJson =
        row.policy_snapshot_json && String(row.policy_snapshot_json) !== '{}'
          ? String(row.policy_snapshot_json)
          : JSON.stringify(emp ? resolveEmployeePolicy(emp, globals) : globals);

      const actor = req.authUser?.username || 'system';
      db.prepare(
        `UPDATE salary_payments
         SET approval_status = 'Finalized', is_locked = 1,
             approved_by = CASE WHEN approved_by = '' THEN ? ELSE approved_by END,
             approved_at = COALESCE(approved_at, datetime('now')),
             finalized_by = ?, finalized_at = datetime('now'),
             locked_by = ?, locked_at = datetime('now'),
             policy_snapshot_json = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(actor, actor, actor, snapshotJson, id);
      db.prepare(
        `INSERT INTO salary_adjustment_logs (salary_id, employee_id, month_label, month_key, action, changes_json, previous_net_salary, new_net_salary, reason, edited_by, edited_at)
         VALUES (?, ?, ?, ?, 'FINALIZE', ?, ?, ?, ?, ?, datetime('now'))`
      ).run(
        id,
        Number(row.employee_id),
        String(row.month_label || ''),
        String(row.month_key || ''),
        JSON.stringify([{ field: 'approval_status', label: 'Approval Status', previous: String(row.approval_status || 'Draft'), next: 'Finalized & Locked' }]),
        Number(row.net_salary || 0),
        Number(row.net_salary || 0),
        reason || 'Salary finalized and locked (snapshot frozen)',
        actor
      );
      if (req.authUser) writeAuditLog(req.authUser, 'FINALIZE', 'SalaryPayment', String(id), `Finalized and locked salary #${id} (${String(row.month_label)})`);
      res.json({ salary: db.prepare(`SELECT * FROM salary_payments WHERE id = ?`).get(id) });
    }
  );

  router.post(
    '/salaries/:id/lock',
    requireAnyPermission(['salaries.approve']),
    (req: Request, res: Response) => {
      const id = parseId(req.params.id);
      if (!id) { res.status(400).json({ error: 'Invalid salary ID' }); return; }
      const db = getDb();
      const row = db.prepare(`SELECT * FROM salary_payments WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
      if (!row) { res.status(404).json({ error: 'Salary record not found' }); return; }
      const actor = req.authUser?.username || 'system';
      db.prepare(`UPDATE salary_payments SET is_locked = 1, locked_by = ?, locked_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`).run(actor, id);
      db.prepare(
        `INSERT INTO salary_adjustment_logs (salary_id, employee_id, month_label, month_key, action, changes_json, previous_net_salary, new_net_salary, reason, edited_by, edited_at)
         VALUES (?, ?, ?, ?, 'LOCK', ?, ?, ?, 'Salary locked', ?, datetime('now'))`
      ).run(id, Number(row.employee_id), String(row.month_label || ''), String(row.month_key || ''), JSON.stringify([{ field: 'is_locked', label: 'Lock State', previous: 'Unlocked', next: 'Locked' }]), Number(row.net_salary || 0), Number(row.net_salary || 0), actor);
      if (req.authUser) writeAuditLog(req.authUser, 'LOCK', 'SalaryPayment', String(id), `Locked salary #${id}`);
      res.json({ salary: db.prepare(`SELECT * FROM salary_payments WHERE id = ?`).get(id) });
    }
  );

  router.post(
    '/salaries/:id/unlock',
    requireAnyPermission(['salaries.approve']),
    (req: Request, res: Response) => {
      const id = parseId(req.params.id);
      if (!id) { res.status(400).json({ error: 'Invalid salary ID' }); return; }
      const parsed = salaryWorkflowActionSchema.safeParse(req.body || {});
      const reason = parsed.success ? parsed.data.reason : '';
      const db = getDb();
      const row = db.prepare(`SELECT * FROM salary_payments WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
      if (!row) { res.status(404).json({ error: 'Salary record not found' }); return; }
      const actor = req.authUser?.username || 'system';
      db.prepare(`UPDATE salary_payments SET is_locked = 0, approval_status = 'Draft', updated_at = datetime('now') WHERE id = ?`).run(id);
      db.prepare(
        `INSERT INTO salary_adjustment_logs (salary_id, employee_id, month_label, month_key, action, changes_json, previous_net_salary, new_net_salary, reason, edited_by, edited_at)
         VALUES (?, ?, ?, ?, 'UNLOCK', ?, ?, ?, ?, ?, datetime('now'))`
      ).run(id, Number(row.employee_id), String(row.month_label || ''), String(row.month_key || ''), JSON.stringify([{ field: 'is_locked', label: 'Lock State', previous: 'Locked', next: 'Unlocked' }]), Number(row.net_salary || 0), Number(row.net_salary || 0), reason || 'Unlocked by administrator', actor);
      if (req.authUser) writeAuditLog(req.authUser, 'UNLOCK', 'SalaryPayment', String(id), `Unlocked salary #${id} (${reason || 'no reason provided'})`);
      res.json({ salary: db.prepare(`SELECT * FROM salary_payments WHERE id = ?`).get(id) });
    }
  );

  router.delete(
    '/salaries/:id',
    requireAnyPermission(['salaries.edit', 'salaries.approve']),
    (req: Request, res: Response) => {
      const id = parseId(req.params.id);
      if (!id) { res.status(400).json({ error: 'Invalid salary ID' }); return; }
      const db = getDb();
      const row = db.prepare(`SELECT * FROM salary_payments WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
      if (!row) { res.status(404).json({ error: 'Salary record not found' }); return; }
      if (Number(row.is_locked || 0) === 1) {
        res.status(409).json({ error: 'Cannot delete a locked/finalized salary record. Unlock it first.' });
        return;
      }
      withTransaction((tx) => {
        tx.prepare(`UPDATE employee_advances SET deducted_in_salary_id = NULL, status = 'Approved' WHERE deducted_in_salary_id = ?`).run(id);
        tx.prepare(`DELETE FROM salary_payments WHERE id = ?`).run(id);
      });
      if (req.authUser) writeAuditLog(req.authUser, 'DELETE', 'SalaryPayment', String(id), `Deleted salary #${id} (${String(row.month_label)})`);
      res.json({ ok: true });
    }
  );
}
