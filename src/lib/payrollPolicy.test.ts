import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeLateDeductionByPolicy,
  computePolicySalary,
  extractGlobalPayrollSettings,
  isWeeklyHoliday,
  resolveEmployeePolicy,
} from './payrollPolicy.ts';

test('global defaults and per-employee policy overrides stay isolated', () => {
  const globals = extractGlobalPayrollSettings({
    salary_working_days: '26',
    attendance_weekly_holidays: 'Sunday',
    late_deduction_mode: 'per_minute',
    overtime_normal_multiplier: '2',
    overtime_holiday_multiplier: '2',
    leave_casual_annual_quota: '10',
  });

  const empDefault = resolveEmployeePolicy({ custom_policy_enabled: 0 }, globals);
  const empCustom = resolveEmployeePolicy(
    {
      custom_policy_enabled: 1,
      working_days_per_month: 30,
      late_deduction_mode: 'repeated_late',
      repeated_late_count: 3,
      repeated_late_penalty_days: 0.5,
      overtime_normal_multiplier: 1.5,
      overtime_holiday_multiplier: 2.5,
      casual_leave_quota: 15,
    },
    globals
  );

  assert.equal(empDefault.workingDays, 26);
  assert.equal(empDefault.lateDeductionMode, 'per_minute');
  assert.equal(empDefault.overtimeNormalMultiplier, 2);
  assert.equal(empDefault.casualLeaveQuota, 10);

  assert.equal(empCustom.workingDays, 30);
  assert.equal(empCustom.lateDeductionMode, 'repeated_late');
  assert.equal(empCustom.overtimeNormalMultiplier, 1.5);
  assert.equal(empCustom.overtimeHolidayMultiplier, 2.5);
  assert.equal(empCustom.casualLeaveQuota, 15);
  // Global remained untouched
  assert.equal(empDefault.overtimeNormalMultiplier, 2);
});

test('weekly holiday detection handles comma-separated days', () => {
  assert.equal(isWeeklyHoliday('2026-12-27', 'Sunday'), true); // Sunday
  assert.equal(isWeeklyHoliday('2026-12-28', 'Sunday'), false); // Monday
  assert.equal(isWeeklyHoliday('2026-12-25', 'Friday,Sunday'), true); // Friday
});

test('late deduction supports per_minute, per_hour, repeated_late, and none', () => {
  const dailySalary = 2000;
  const hourlyRate = 250;

  const perMin = computeLateDeductionByPolicy({
    lateMinutes: 60,
    lateDays: 2,
    dailySalary,
    hourlyRate,
    policy: {
      lateDeductionEnabled: true,
      lateDeductionMode: 'per_minute',
      lateRatePerMinute: 0,
      lateRatePerHour: 0,
      repeatedLateCount: 3,
      repeatedLatePenaltyDays: 0.5,
    },
  });
  assert.ok(Math.abs(perMin.deduction - 250) < 0.5);

  const perHour = computeLateDeductionByPolicy({
    lateMinutes: 90,
    lateDays: 2,
    dailySalary,
    hourlyRate,
    policy: {
      lateDeductionEnabled: true,
      lateDeductionMode: 'per_hour',
      lateRatePerMinute: 0,
      lateRatePerHour: 300,
      repeatedLateCount: 3,
      repeatedLatePenaltyDays: 0.5,
    },
  });
  assert.equal(perHour.deduction, 450);

  const repeated = computeLateDeductionByPolicy({
    lateMinutes: 45,
    lateDays: 6,
    dailySalary,
    hourlyRate,
    policy: {
      lateDeductionEnabled: true,
      lateDeductionMode: 'repeated_late',
      lateRatePerMinute: 0,
      lateRatePerHour: 0,
      repeatedLateCount: 3,
      repeatedLatePenaltyDays: 0.5,
    },
  });
  // 6 / 3 = 2 penalties × 0.5 day × 2000 = 2000
  assert.equal(repeated.deduction, 2000);

  const none = computeLateDeductionByPolicy({
    lateMinutes: 120,
    lateDays: 5,
    dailySalary,
    hourlyRate,
    policy: {
      lateDeductionEnabled: true,
      lateDeductionMode: 'none',
      lateRatePerMinute: 0,
      lateRatePerHour: 0,
      repeatedLateCount: 3,
      repeatedLatePenaltyDays: 0.5,
    },
  });
  assert.equal(none.deduction, 0);
});

test('monthly salary calculation: paid leave 0 ded, unpaid leave daily ded, 2x OT', () => {
  const globals = extractGlobalPayrollSettings({
    salary_working_days: '26',
    attendance_standard_hours: '8',
    overtime_normal_multiplier: '2',
    overtime_holiday_multiplier: '2',
    late_deduction_mode: 'per_minute',
  });
  const policy = resolveEmployeePolicy({}, globals);

  const result = computePolicySalary({
    salaryType: 'Monthly',
    baseSalary: 52000, // 2000/day, 250/hr
    policy,
    presentDays: 22,
    absentDays: 0,
    halfDays: 1, // 0.5 * 2000 = 1000 ded
    paidLeaveDays: 2, // 0 ded
    unpaidLeaveDays: 1, // 2000 ded
    holidayDays: 0,
    lateDays: 1,
    lateMinutes: 30, // ~125 ded
    normalOtHours: 4, // 4 * 500 = 2000
    holidayOtHours: 2, // 2 * 500 = 1000
    bonus: 1500,
    otherAllowances: 500,
    advanceAmount: 3000,
    otherDeductions: 200,
    manualAdjustment: 0,
    paidAmount: 0,
  });

  assert.equal(result.rates.dailySalary, 2000);
  assert.equal(result.rates.hourlyRate, 250);
  assert.equal(result.normalOtAmount, 2000);
  assert.equal(result.holidayOtAmount, 1000);
  assert.equal(result.totalOtAmount, 3000);
  assert.equal(result.autoLeaveDeduction, 2000);
  assert.equal(result.absentHalfDeduction, 1000);
  // 52000 + 3000 + 1500 + 500 - 2000 - 1000 - 125.01 - 3000 - 200
  assert.ok(Math.abs(result.netSalary - 50675) < 1);
  assert.equal(result.status, 'Pending');
  assert.equal(result.policySnapshot.working_days, 26);
});

test('hourly salary calculation pays hours worked plus paid leave hours', () => {
  const globals = extractGlobalPayrollSettings({
    attendance_standard_hours: '8',
    overtime_normal_multiplier: '2',
  });
  const policy = resolveEmployeePolicy({}, globals);
  const res = computePolicySalary({
    salaryType: 'Hourly',
    baseSalary: 300, // 300 PKR / hr
    policy,
    presentDays: 20,
    absentDays: 0,
    halfDays: 0,
    paidLeaveDays: 1, // 8 hrs * 300 = 2400
    unpaidLeaveDays: 0,
    holidayDays: 0,
    totalWorkMinutes: 160 * 60, // 160 hrs * 300 = 48000
    lateDays: 0,
    lateMinutes: 0,
    normalOtHours: 2, // 2 * 600 = 1200
    holidayOtHours: 0,
    bonus: 0,
    otherAllowances: 0,
    advanceAmount: 0,
    otherDeductions: 0,
    manualAdjustment: 0,
    paidAmount: 51600,
  });

  assert.equal(res.earnedBase, 50400);
  assert.equal(res.totalOtAmount, 1200);
  assert.equal(res.netSalary, 51600);
  assert.equal(res.status, 'Paid');
});

test('default divisors (30 / 6 / 8 / 1x leave) match exact PKR 52,000 specification', () => {
  const globals = extractGlobalPayrollSettings({});
  assert.equal(globals.workingDays, 30);
  assert.equal(globals.overtimeDivisor, 6);
  assert.equal(globals.lateDeductionDivisor, 8);
  assert.equal(globals.leaveDeductionDays, 1);
  assert.equal(globals.lateDeductionMode, 'per_hour');

  const policy = resolveEmployeePolicy({}, globals);
  const result = computePolicySalary({
    salaryType: 'Monthly',
    baseSalary: 52000,
    policy,
    presentDays: 28,
    absentDays: 0,
    halfDays: 0,
    paidLeaveDays: 1,
    unpaidLeaveDays: 1, // 1 * 1,733.33 = 1,733.33
    holidayDays: 0,
    lateDays: 1,
    lateMinutes: 60, // 1h * 216.67 = 216.67
    normalOtHours: 14, // 14h * 288.89 = 4,044.46
    holidayOtHours: 0,
    bonus: 0,
    otherAllowances: 0,
    advanceAmount: 0,
    otherDeductions: 0,
    manualAdjustment: 0,
    paidAmount: 0,
  });

  assert.equal(result.rates.dailySalary, 1733.33);
  assert.equal(result.rates.normalOtRate, 288.89);
  assert.equal(result.rates.hourlyRate, 216.67);
  assert.equal(result.normalOtAmount, 4044.46);
  assert.equal(result.autoLateDeduction, 216.67);
  assert.equal(result.autoLeaveDeduction, 1733.33);
  // 52,000 + 4,044.46 - 216.67 - 1,733.33 = 54,094.46
  assert.equal(result.netSalary, 54094.46);
  assert.equal(result.policySnapshot.salary_divisor, 30);
  assert.equal(result.policySnapshot.overtime_divisor, 6);
  assert.equal(result.policySnapshot.late_deduction_divisor, 8);
  assert.equal(result.policySnapshot.leave_deduction_days, 1);
});

test('Muhammad Usman Dec 2026 payroll (52k, 14h OT, 160m late, 2 unpaid L, 2 half days, 14k advance)', () => {
  const globals = extractGlobalPayrollSettings({
    salary_working_days: '30',
    overtime_divisor: '6',
    late_deduction_divisor: '8',
    leave_deduction_days: '1',
    late_deduction_mode: 'per_hour',
  });
  const policy = resolveEmployeePolicy({}, globals);
  const result = computePolicySalary({
    salaryType: 'Monthly',
    baseSalary: 52000,
    policy,
    presentDays: 21,
    absentDays: 0,
    halfDays: 2, // 2 * 0.5 * 1,733.33 = 1,733.33
    paidLeaveDays: 2, // 0 deduction
    unpaidLeaveDays: 2, // 2 * 1,733.33 = 3,466.66
    holidayDays: 4, // 0 deduction
    lateDays: 5,
    lateMinutes: 160, // (160/60) * 216.67 = 577.79
    normalOtHours: 14, // 14 * 288.89 = 4,044.46
    holidayOtHours: 0,
    bonus: 0,
    otherAllowances: 0,
    advanceAmount: 14000,
    otherDeductions: 0,
    manualAdjustment: 0,
    paidAmount: 0,
  });

  assert.equal(result.rates.dailySalary, 1733.33);
  assert.equal(result.normalOtRate, 288.89);
  assert.equal(result.normalOtAmount, 4044.46);
  assert.equal(result.lateDeduction, 577.79);
  assert.equal(result.leaveDeduction, 3466.66);
  assert.equal(result.absentHalfDeduction, 1733.33);
  // 52,000 + 4,044.46 - 577.79 - 3,466.66 - 1,733.33 - 14,000 = 36,266.68
  assert.equal(result.netSalary, 36266.68);
});

test('explicit separate divisors (30 / 6 / 8) match displayed-rate Rs. 30,000 math', () => {
  const globals = extractGlobalPayrollSettings({
    salary_working_days: '30',
    overtime_divisor: '6',
    late_deduction_divisor: '8',
  });
  const policy = resolveEmployeePolicy({}, globals);
  const result = computePolicySalary({
    salaryType: 'Monthly',
    baseSalary: 30000,
    policy,
    presentDays: 28,
    absentDays: 0,
    halfDays: 0,
    paidLeaveDays: 1,
    unpaidLeaveDays: 1,
    holidayDays: 0,
    lateDays: 1,
    lateMinutes: 30, // 0.5h * 125 = Rs. 62.50
    normalOtHours: 2, // 2 * 166.67 (displayed rate) = Rs. 333.34
    holidayOtHours: 0,
    bonus: 0,
    otherAllowances: 0,
    advanceAmount: 0,
    otherDeductions: 0,
    manualAdjustment: 0,
    paidAmount: 0,
  });

  assert.equal(result.rates.dailySalary, 1000);
  assert.equal(result.rates.normalOtRate, 166.67);
  assert.equal(result.rates.hourlyRate, 125);
  assert.equal(result.autoLateDeduction, 62.5);
  assert.equal(result.normalOtAmount, 333.34);
  assert.equal(result.autoLeaveDeduction, 1000);
  assert.equal(result.netSalary, 29270.84);
  assert.equal(result.policySnapshot.salary_divisor, 30);
  assert.equal(result.policySnapshot.overtime_divisor, 6);
  assert.equal(result.policySnapshot.late_deduction_divisor, 8);
});

test('changing divisors & leave deduction multiplier in settings updates calculations dynamically', () => {
  const globals = extractGlobalPayrollSettings({
    salary_working_days: '26',
    overtime_divisor: '5',
    late_deduction_divisor: '10',
    leave_deduction_days: '1.5',
  });
  const empDefault = resolveEmployeePolicy({ custom_policy_enabled: 0 }, globals);
  const res = computePolicySalary({
    salaryType: 'Monthly',
    baseSalary: 26000, // 1,000/day
    policy: empDefault,
    presentDays: 25,
    absentDays: 0,
    halfDays: 0,
    paidLeaveDays: 0,
    unpaidLeaveDays: 1, // 1 * 1.5 * 1,000 = 1,500
    holidayDays: 0,
    lateDays: 1,
    lateMinutes: 60, // 1h * (1,000/10) = 100
    normalOtHours: 2, // 2h * (1,000/5) = 400
    holidayOtHours: 0,
    bonus: 0,
    otherAllowances: 0,
    advanceAmount: 0,
    otherDeductions: 0,
    manualAdjustment: 0,
    paidAmount: 0,
  });

  assert.equal(res.rates.dailySalary, 1000);
  assert.equal(res.rates.normalOtRate, 200);
  assert.equal(res.rates.hourlyRate, 100);
  assert.equal(res.normalOtAmount, 400);
  assert.equal(res.autoLateDeduction, 100);
  assert.equal(res.autoLeaveDeduction, 1500);
  assert.equal(res.netSalary, 24800);
});

test('half-day unpaid leave deducts 50% and per-employee divisor overrides stay isolated from globals', () => {
  const globals = extractGlobalPayrollSettings({
    salary_working_days: '30',
    overtime_divisor: '6',
    late_deduction_divisor: '8',
  });
  const empCustom = resolveEmployeePolicy(
    {
      custom_policy_enabled: 1,
      working_days_per_month: 26,
      overtime_divisor: 5,
      late_deduction_divisor: 10,
      paid_leave_deducts_salary: 0,
      unpaid_leave_deducts_daily: 1,
    },
    globals
  );
  const empDefault = resolveEmployeePolicy({ custom_policy_enabled: 0 }, globals);

  assert.equal(empDefault.workingDays, 30);
  assert.equal(empDefault.overtimeDivisor, 6);
  assert.equal(empDefault.lateDeductionDivisor, 8);
  assert.equal(empCustom.workingDays, 26);
  assert.equal(empCustom.overtimeDivisor, 5);
  assert.equal(empCustom.lateDeductionDivisor, 10);

  const halfRes = computePolicySalary({
    salaryType: 'Monthly',
    baseSalary: 30000,
    policy: empDefault,
    presentDays: 29,
    absentDays: 0,
    halfDays: 1, // 50% of 1000 = 500
    paidLeaveDays: 2, // 0
    unpaidLeaveDays: 0,
    holidayDays: 0,
    lateDays: 0,
    lateMinutes: 0,
    normalOtHours: 0,
    holidayOtHours: 0,
    bonus: 0,
    otherAllowances: 0,
    advanceAmount: 0,
    otherDeductions: 0,
    manualAdjustment: 0,
    paidAmount: 0,
  });
  assert.equal(halfRes.absentHalfDeduction, 500);
  assert.equal(halfRes.autoLeaveDeduction, 0);
  assert.equal(halfRes.netSalary, 29500);
});
