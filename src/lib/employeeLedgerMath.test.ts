import assert from 'node:assert/strict';
import test from 'node:test';
import { buildEmployeeDailyLedger } from './employeeLedgerMath';
import { extractGlobalPayrollSettings, resolveEmployeePolicy } from './payrollPolicy';

function makePolicy(overrides: Record<string, string> = {}) {
  const globals = extractGlobalPayrollSettings({
    attendance_office_start: '09:00',
    attendance_office_end: '17:00',
    attendance_break_minutes: '0',
    attendance_grace_minutes: '0',
    attendance_standard_hours: '8',
    salary_working_days: '30',
    late_deduction_enabled: '1',
    late_deduction_mode: 'per_minute',
    overtime_enabled: '1',
    overtime_normal_multiplier: '1',
    overtime_holiday_multiplier: '2',
    overtime_require_approval: '0',
    ...overrides,
  });
  return resolveEmployeePolicy({}, globals);
}

test('30k salary / 30 days = 1,000/day with automatic late cut, OT addition, and 1,500 advance', () => {
  const policy = makePolicy();
  const res = buildEmployeeDailyLedger({
    employee: { salary_type: 'Monthly', monthly_salary: 30000 },
    monthKey: '2026-12',
    policy,
    attendance: [
      // Day 1: Present full day on time -> +1000
      {
        id: 1,
        attendance_date: '2026-12-01',
        status: 'Present',
        check_in: '09:00',
        check_out: '17:00',
      },
      // Day 2: 60 min late (10:00 - 17:00 -> 7h, 60m late) -> +1000 - 125 late cut
      {
        id: 2,
        attendance_date: '2026-12-02',
        status: 'Present',
        check_in: '10:00',
        check_out: '17:00',
      },
      // Day 3: 2 hours overtime (09:00 - 19:00 -> 10h, 120m OT) -> +1000 + 250 OT (1x @ 125/hr)
      {
        id: 3,
        attendance_date: '2026-12-03',
        status: 'Present',
        check_in: '09:00',
        check_out: '19:00',
      },
      // Day 4: Half Day -> +500
      {
        id: 4,
        attendance_date: '2026-12-04',
        status: 'Half Day',
      },
      // Day 5: Absent -> 0
      {
        id: 5,
        attendance_date: '2026-12-05',
        status: 'Absent',
      },
    ],
    overtimeRecords: [],
    advances: [
      // Employee takes 1,500 cash advance on Day 3
      {
        id: 10,
        advance_date: '2026-12-03',
        month_key: '2026-12',
        entry_type: 'Advance',
        amount: 1500,
        status: 'Approved',
        payment_method: 'Cash',
        reason: 'Urgent cash needed',
      },
    ],
    salaryPayments: [],
  });

  assert.equal(res.summary.daily_rate, 1000);
  assert.equal(res.summary.hourly_rate, 125);
  assert.equal(res.summary.attendance_earned, 3500); // 1000 + 1000 + 1000 + 500 + 0
  assert.equal(res.summary.late_minutes, 60);
  assert.equal(res.summary.late_deduction, 125);
  assert.equal(res.summary.overtime_minutes, 120);
  assert.equal(res.summary.overtime_amount, 250);
  assert.equal(res.summary.advances_total, 1500);
  assert.equal(res.summary.net_payable, 2125); // 3500 + 250 - 125 - 1500

  // Running balance on final row must exactly match net_payable
  const last = res.entries[res.entries.length - 1];
  assert.equal(last.balance, res.summary.net_payable);
});

test('overtime from attendance automatically adds even when overtime_require_approval is ON', () => {
  const policy = makePolicy({
    overtime_require_approval: '1',
    overtime_normal_multiplier: '2',
  });
  const res = buildEmployeeDailyLedger({
    employee: { salary_type: 'Monthly', monthly_salary: 30000 },
    monthKey: '2026-12',
    policy,
    attendance: [
      {
        id: 1,
        attendance_date: '2026-12-01',
        status: 'Present',
        check_in: '09:00',
        check_out: '19:00',
        overtime_minutes: 120,
      },
    ],
    overtimeRecords: [],
    advances: [],
    salaryPayments: [],
  });

  assert.equal(res.summary.overtime_minutes, 120);
  assert.equal(res.summary.overtime_amount, 500); // 2h * (125 * 2) = 500
  assert.equal(res.summary.net_payable, 1500); // 1000 + 500
});

test('manual bonus, deduction, and salary payment update running balance cleanly', () => {
  const policy = makePolicy();
  const res = buildEmployeeDailyLedger({
    employee: { salary_type: 'Monthly', monthly_salary: 30000 },
    monthKey: '2026-12',
    policy,
    attendance: [
      { id: 1, attendance_date: '2026-12-01', status: 'Present', check_in: '09:00', check_out: '17:00' },
      { id: 2, attendance_date: '2026-12-02', status: 'Present', check_in: '09:00', check_out: '17:00' },
    ],
    overtimeRecords: [],
    advances: [
      { id: 1, advance_date: '2026-12-01', month_key: '2026-12', entry_type: 'Bonus', amount: 300, status: 'Approved' },
      { id: 2, advance_date: '2026-12-02', month_key: '2026-12', entry_type: 'Deduction', amount: 100, status: 'Approved' },
    ],
    salaryPayments: [
      { id: 5, month_key: '2026-12', payment_date: '2026-12-02', amount: 1000, payment_method: 'Cash' },
    ],
  });

  assert.equal(res.summary.attendance_earned, 2000);
  assert.equal(res.summary.bonus_total, 300);
  assert.equal(res.summary.deductions_total, 100);
  assert.equal(res.summary.salary_paid_total, 1000);
  assert.equal(res.summary.net_payable, 1200);
  assert.equal(res.entries[res.entries.length - 1].balance, 1200);
});

test('manual overtime_minutes override is preserved on attendance row', () => {
  const policy = makePolicy();
  const res = buildEmployeeDailyLedger({
    employee: { salary_type: 'Monthly', monthly_salary: 30000 },
    monthKey: '2026-12',
    policy,
    attendance: [
      {
        id: 1,
        attendance_date: '2026-12-01',
        status: 'Present',
        check_in: '09:00',
        check_out: '17:00',
        overtime_minutes: 90,
        is_manual_edit: 1,
      },
    ],
    overtimeRecords: [],
    advances: [],
    salaryPayments: [],
  });

  assert.equal(res.summary.overtime_minutes, 90);
  assert.equal(res.summary.overtime_amount, 187.5); // 1.5h * 125
  assert.equal(res.summary.net_payable, 1187.5);
});
