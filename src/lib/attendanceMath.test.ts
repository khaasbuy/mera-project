import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateAdvancedSalary,
  calculateAttendanceSalary,
  calculateDailyAttendanceMetrics,
  DEFAULT_ATTENDANCE_SETTINGS,
  extractAttendanceSettings,
  formatMinutesDuration,
  formatTime12Hour,
  formatWorkDuration,
  from12HourParts,
  getDaysInMonth,
  getMonthCalendarGrid,
  monthKeyToLabel,
  monthLabelToKey,
  resolveEmployeeDutySchedule,
  summarizeAttendanceRecords,
  to12HourParts,
} from './attendanceMath';

test('monthKeyToLabel and monthLabelToKey round-trip correctly', () => {
  assert.equal(monthKeyToLabel('2026-12'), 'December 2026');
  assert.equal(monthLabelToKey('December 2026'), '2026-12');
  assert.equal(monthLabelToKey('Dec 2026'), '2026-12');
  assert.equal(getDaysInMonth('2024-02'), 29);
  assert.equal(getDaysInMonth('2026-02'), 28);
});

test('summarizeAttendanceRecords counts statuses, paid/unpaid leave, holidays, and time totals accurately', () => {
  const summary = summarizeAttendanceRecords(
    [
      { attendance_date: '2026-12-01', status: 'Present', check_in: '09:00', check_out: '17:00', work_minutes: 480 },
      { attendance_date: '2026-12-02', status: 'Present', check_in: '09:30', check_out: '19:00', work_minutes: 570, late_minutes: 30, overtime_minutes: 90 },
      { attendance_date: '2026-12-03', status: 'Absent' },
      { attendance_date: '2026-12-04', status: 'Half Day', check_in: '09:00', check_out: '13:00', work_minutes: 240, early_departure_minutes: 240 },
      { attendance_date: '2026-12-05', status: 'Leave', leave_type: 'Paid' },
      { attendance_date: '2026-12-06', status: 'Leave', leave_type: 'Unpaid' },
      { attendance_date: '2026-12-07', status: 'Holiday' },
      // Ignore outside month
      { attendance_date: '2026-11-30', status: 'Absent' },
    ],
    '2026-12'
  );
  assert.equal(summary.daysInMonth, 31);
  assert.equal(summary.presentDays, 2);
  assert.equal(summary.absentDays, 1);
  assert.equal(summary.halfDays, 1);
  assert.equal(summary.paidLeaveDays, 1);
  assert.equal(summary.unpaidLeaveDays, 1);
  assert.equal(summary.leaveDays, 2);
  assert.equal(summary.holidayDays, 1);
  assert.equal(summary.totalMarked, 7);
  assert.equal(summary.unmarkedDays, 24);
  assert.equal(summary.effectivePaidDays, 4.5); // 2 + 1 + 1 + 0.5
  assert.equal(summary.totalWorkMinutes, 1290);
  assert.equal(summary.totalLateMinutes, 30);
  assert.equal(summary.lateDays, 1);
  assert.equal(summary.totalOvertimeMinutes, 90);
  assert.equal(summary.overtimeDays, 1);
  assert.equal(summary.totalEarlyDepartureMinutes, 240);
  assert.equal(summary.earlyDepartureDays, 1);
});

test('calculateAttendanceSalary calculates monthly salary with deductions and manual adjustment', () => {
  const res = calculateAttendanceSalary({
    salaryType: 'Monthly',
    baseRate: 60000,
    workingDays: 30,
    presentDays: 22,
    absentDays: 2,
    halfDays: 1,
    paidLeaveDays: 1,
    unpaidLeaveDays: 1,
    holidayDays: 3,
    bonus: 5000,
    advanceAmount: 4000,
    deductions: 1000,
    manualAdjustment: -500,
    paidAmount: 40000,
  });
  assert.equal(res.dailyRate, 2000);
  assert.equal(res.unpaidDayUnits, 3.5);
  assert.equal(res.attendanceDeduction, 7000);
  assert.equal(res.earnedPayable, 53000);
  assert.equal(res.netPayable, 52500);
  assert.equal(res.remainingSalary, 12500);
  assert.equal(res.status, 'Partially Paid');
});

test('calculateAttendanceSalary calculates daily wage employee payroll accurately', () => {
  const res = calculateAttendanceSalary({
    salaryType: 'Daily',
    baseRate: 1500,
    workingDays: 30,
    presentDays: 20,
    absentDays: 4,
    halfDays: 2,
    paidLeaveDays: 1,
    unpaidLeaveDays: 1,
    holidayDays: 2,
    bonus: 2000,
    advanceAmount: 0,
    deductions: 0,
    manualAdjustment: 1000,
    paidAmount: 39000,
  });
  assert.equal(res.effectivePaidDays, 24);
  assert.equal(res.attendanceDeduction, 9000);
  assert.equal(res.earnedPayable, 36000);
  assert.equal(res.netPayable, 39000);
  assert.equal(res.remainingSalary, 0);
  assert.equal(res.status, 'Paid');
});

test('formatWorkDuration and getMonthCalendarGrid return clean values', () => {
  assert.equal(formatWorkDuration('09:00', '17:30'), '8h 30m');
  assert.equal(formatWorkDuration('09:00', '17:00'), '8h');
  assert.equal(formatWorkDuration('09:00', '17:30', 30), '8h');
  assert.equal(formatWorkDuration('09:00', ''), '—');
  assert.equal(formatWorkDuration('18:00', '09:00'), '—');

  const grid = getMonthCalendarGrid('2026-12');
  assert.ok(grid.length >= 4 && grid.length <= 6);
  const allDays = grid.flat().filter(Boolean);
  assert.equal(allDays.length, 31);
});

test('12-hour AM/PM conversion helpers round-trip cleanly', () => {
  assert.equal(formatTime12Hour('00:00'), '12:00 AM');
  assert.equal(formatTime12Hour('00:30'), '12:30 AM');
  assert.equal(formatTime12Hour('09:00'), '09:00 AM');
  assert.equal(formatTime12Hour('12:00'), '12:00 PM');
  assert.equal(formatTime12Hour('12:45'), '12:45 PM');
  assert.equal(formatTime12Hour('17:00'), '05:00 PM');
  assert.equal(formatTime12Hour('18:30'), '06:30 PM');
  assert.equal(formatTime12Hour(''), '—');
  assert.equal(formatTime12Hour('invalid'), '—');

  assert.deepEqual(to12HourParts('00:15'), { hour: '12', minute: '15', period: 'AM' });
  assert.deepEqual(to12HourParts('12:00'), { hour: '12', minute: '00', period: 'PM' });
  assert.deepEqual(to12HourParts('17:05'), { hour: '05', minute: '05', period: 'PM' });
  assert.equal(to12HourParts(''), null);

  assert.equal(from12HourParts('12', '00', 'AM'), '00:00');
  assert.equal(from12HourParts('09', '00', 'AM'), '09:00');
  assert.equal(from12HourParts('12', '30', 'PM'), '12:30');
  assert.equal(from12HourParts('05', '00', 'PM'), '17:00');
  assert.equal(from12HourParts('06', '30', 'PM'), '18:30');
  assert.equal(from12HourParts('13', '00', 'PM'), '');

  assert.equal(formatMinutesDuration(0), '—');
  assert.equal(formatMinutesDuration(45), '45m');
  assert.equal(formatMinutesDuration(120), '2h');
  assert.equal(formatMinutesDuration(510), '8h 30m');
});

test('extractAttendanceSettings and resolveEmployeeDutySchedule handle defaults and custom overrides', () => {
  const defaults = extractAttendanceSettings({
    attendance_office_start: '08:30',
    attendance_office_end: '17:30',
    attendance_break_minutes: '60',
    attendance_grace_minutes: '10',
    attendance_standard_hours: '8',
  });
  assert.deepEqual(defaults, {
    officeStart: '08:30',
    officeEnd: '17:30',
    breakMinutes: 60,
    graceMinutes: 10,
    standardHours: 8,
  });

  const fallback = resolveEmployeeDutySchedule({ custom_schedule_enabled: 0 }, defaults);
  assert.equal(fallback.isCustom, false);
  assert.equal(fallback.officeStart, '08:30');

  const custom = resolveEmployeeDutySchedule(
    {
      custom_schedule_enabled: 1,
      shift_start_time: '10:00',
      shift_end_time: '19:00',
      break_duration_minutes: 30,
      grace_period_minutes: 20,
      standard_working_hours: 8.5,
    },
    defaults
  );
  assert.equal(custom.isCustom, true);
  assert.equal(custom.officeStart, '10:00');
  assert.equal(custom.officeEnd, '19:00');
  assert.equal(custom.breakMinutes, 30);
  assert.equal(custom.graceMinutes, 20);
  assert.equal(custom.standardHours, 8.5);
});

test('calculateDailyAttendanceMetrics computes late, early departure, break, overtime, and suggested status', () => {
  // Within grace period (09:15 with 15m grace -> not late)
  const onTime = calculateDailyAttendanceMetrics({
    checkIn: '09:15',
    checkOut: '17:15',
    schedule: DEFAULT_ATTENDANCE_SETTINGS,
  });
  assert.equal(onTime.isLate, false);
  assert.equal(onTime.lateMinutes, 0);
  assert.equal(onTime.isEarlyDeparture, false);
  assert.equal(onTime.hasOvertime, false);
  assert.equal(onTime.workMinutes, 480);
  assert.equal(onTime.suggestedStatus, 'Present');

  // Past grace period (09:20 with 15m grace -> 20m late past 09:00) + overtime
  const lateAndOt = calculateDailyAttendanceMetrics({
    checkIn: '09:20',
    checkOut: '19:20',
    schedule: DEFAULT_ATTENDANCE_SETTINGS,
  });
  assert.equal(lateAndOt.isLate, true);
  assert.equal(lateAndOt.lateMinutes, 20);
  assert.equal(lateAndOt.workMinutes, 600);
  assert.equal(lateAndOt.hasOvertime, true);
  assert.equal(lateAndOt.overtimeMinutes, 120);

  // Break deduction applied only when shift > 4 hours
  const withBreak = calculateDailyAttendanceMetrics({
    checkIn: '09:00',
    checkOut: '18:00',
    schedule: { officeStart: '09:00', officeEnd: '18:00', breakMinutes: 60, graceMinutes: 15, standardHours: 8 },
  });
  assert.equal(withBreak.grossWorkMinutes, 540);
  assert.equal(withBreak.breakMinutes, 60);
  assert.equal(withBreak.workMinutes, 480);
  assert.equal(withBreak.overtimeMinutes, 0);

  // Short shift suggests Half Day and does not deduct break
  const halfDay = calculateDailyAttendanceMetrics({
    checkIn: '09:00',
    checkOut: '13:00',
    schedule: { officeStart: '09:00', officeEnd: '17:00', breakMinutes: 60, graceMinutes: 15, standardHours: 8 },
  });
  assert.equal(halfDay.breakMinutes, 0);
  assert.equal(halfDay.workMinutes, 240);
  assert.equal(halfDay.isEarlyDeparture, true);
  assert.equal(halfDay.earlyDepartureMinutes, 240);
  assert.equal(halfDay.suggestedStatus, 'Half Day');

  // Absent zeroes all time metrics
  const absent = calculateDailyAttendanceMetrics({
    checkIn: '09:30',
    checkOut: '18:00',
    schedule: DEFAULT_ATTENDANCE_SETTINGS,
    currentStatus: 'Absent',
  });
  assert.equal(absent.workMinutes, 0);
  assert.equal(absent.lateMinutes, 0);
  assert.equal(absent.overtimeMinutes, 0);
  assert.equal(absent.suggestedStatus, 'Absent');
});

test('calculateAdvancedSalary computes exact monthly formula with auto late, OT, and unpaid leave deductions', () => {
  const res = calculateAdvancedSalary({
    salaryType: 'Monthly',
    baseSalary: 60000,
    workingDays: 30,
    standardHours: 8,
    paidLeaveDays: 2,
    unpaidLeaveDays: 1,
    lateMinutes: 60,
    otHours: 4,
    otRate: 300,
    otherAllowances: 2000,
    otherDeductions: 500,
    paidAmount: 50000,
  });

  // dailySalary = 60000 / 30 = 2000
  // defaultLateRatePerMin = 2000 / (8 * 60) = 4.1667
  // autoLateDeduction = 60 * 4.1667 = 250
  // autoOtAmount = 4 * 300 = 1200
  // autoLeaveDeduction = 1 * 2000 = 2000 (paidLeaveDays = 2 triggers 0 deduction)
  // netSalary = 60000 + 1200 - 250 - 2000 - 500 + 2000 = 60450
  assert.equal(res.dailySalary, 2000);
  assert.equal(res.lateDeductionRate, 4.1667);
  assert.equal(res.autoLateDeduction, 250);
  assert.equal(res.lateDeduction, 250);
  assert.equal(res.autoOtAmount, 1200);
  assert.equal(res.otAmount, 1200);
  assert.equal(res.autoLeaveDeduction, 2000);
  assert.equal(res.leaveDeduction, 2000);
  assert.equal(res.netSalary, 60450);
  assert.equal(res.remainingSalary, 10450);
  assert.equal(res.status, 'Partially Paid');
});

test('calculateAdvancedSalary honors manual overrides for late, OT, and leave deductions', () => {
  const res = calculateAdvancedSalary({
    salaryType: 'Monthly',
    baseSalary: 45000,
    workingDays: 30,
    standardHours: 8,
    unpaidLeaveDays: 2,
    lateMinutes: 90,
    lateDeductionRate: 5,
    lateDeduction: 300,
    lateDeductionManual: true,
    otHours: 5,
    otRate: 250,
    otAmount: 1800,
    otManual: true,
    leaveDeduction: 1500,
    leaveDeductionManual: true,
    otherAllowances: 1000,
    otherDeductions: 200,
    paidAmount: 45800,
  });

  assert.equal(res.autoLateDeduction, 450);
  assert.equal(res.lateDeduction, 300);
  assert.equal(res.autoOtAmount, 1250);
  assert.equal(res.otAmount, 1800);
  assert.equal(res.autoLeaveDeduction, 3000);
  assert.equal(res.leaveDeduction, 1500);
  // net = 45000 + 1800 - 300 - 1500 - 200 + 1000 = 45800
  assert.equal(res.netSalary, 45800);
  assert.equal(res.remainingSalary, 0);
  assert.equal(res.status, 'Paid');
});

test('calculateAdvancedSalary handles daily wage employees without double-deducting unpaid leave', () => {
  const res = calculateAdvancedSalary({
    salaryType: 'Daily',
    baseSalary: 2000,
    workingDays: 26,
    standardHours: 8,
    presentDays: 20,
    absentDays: 2,
    halfDays: 1,
    paidLeaveDays: 1,
    unpaidLeaveDays: 2,
    holidayDays: 0,
    lateMinutes: 0,
    otHours: 2,
    otRate: 300,
    otherAllowances: 500,
    otherDeductions: 100,
    paidAmount: 0,
  });

  // effectivePaidDays = 20 + 1 + 0 + 0.5 = 21.5 -> earnedPayable = 43000
  // auto leave deduction is surfaced, effective leaveDeduction = 0 (not double-deducted)
  // net = 43000 + 600 + 500 - 100 = 44000
  assert.equal(res.effectivePaidDays, 21.5);
  assert.equal(res.earnedPayable, 43000);
  assert.equal(res.autoLeaveDeduction, 4000);
  assert.equal(res.leaveDeduction, 0);
  assert.equal(res.absentHalfDeduction, 0);
  assert.equal(res.netSalary, 44000);
  assert.equal(res.remainingSalary, 44000);
  assert.equal(res.status, 'Pending');
});

test('calculateAdvancedSalary treats paid leave as zero deduction and supports manual daily leave override', () => {
  const paidOnly = calculateAdvancedSalary({
    salaryType: 'Monthly',
    baseSalary: 30000,
    workingDays: 30,
    paidLeaveDays: 3,
    unpaidLeaveDays: 0,
    paidAmount: 0,
  });
  assert.equal(paidOnly.leaveDeduction, 0);
  assert.equal(paidOnly.netSalary, 30000);
  assert.equal(paidOnly.status, 'Pending');

  const dailyOverride = calculateAdvancedSalary({
    salaryType: 'Daily',
    baseSalary: 1000,
    workingDays: 30,
    presentDays: 10,
    unpaidLeaveDays: 2,
    leaveDeduction: 500,
    leaveDeductionManual: true,
    paidAmount: 0,
  });
  assert.equal(dailyOverride.earnedPayable, 10000);
  assert.equal(dailyOverride.leaveDeduction, 500);
  assert.equal(dailyOverride.netSalary, 9500);
});

