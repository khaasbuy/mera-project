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
