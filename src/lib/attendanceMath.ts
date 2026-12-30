export type AttendanceStatus = 'Present' | 'Absent' | 'Half Day' | 'Leave' | 'Holiday';
export type LeaveType = 'None' | 'Paid' | 'Unpaid';

export interface AttendanceSummaryInput {
  attendance_date: string;
  status: AttendanceStatus | string;
  leave_type?: LeaveType | string;
  check_in?: string | null;
  check_out?: string | null;
  late_minutes?: number | null;
  early_departure_minutes?: number | null;
  overtime_minutes?: number | null;
  work_minutes?: number | null;
}

export interface AttendanceSettingsConfig {
  officeStart: string; // HH:MM 24h, e.g. '09:00'
  officeEnd: string;   // HH:MM 24h, e.g. '17:00'
  breakMinutes: number;
  graceMinutes: number;
  standardHours: number;
}

export interface EmployeeScheduleLike {
  custom_schedule_enabled?: number | boolean | null;
  shift_start_time?: string | null;
  shift_end_time?: string | null;
  break_duration_minutes?: number | null;
  grace_period_minutes?: number | null;
  standard_working_hours?: number | null;
}

export interface ResolvedDutySchedule extends AttendanceSettingsConfig {
  isCustom: boolean;
}

export interface DailyAttendanceMetrics {
  grossWorkMinutes: number;
  breakMinutes: number;
  workMinutes: number;
  lateMinutes: number;
  earlyDepartureMinutes: number;
  overtimeMinutes: number;
  isLate: boolean;
  isEarlyDeparture: boolean;
  hasOvertime: boolean;
  suggestedStatus: AttendanceStatus;
}

export interface Time12HourParts {
  hour: string;   // '01'..'12'
  minute: string; // '00'..'59'
  period: 'AM' | 'PM';
}

export interface AttendanceSummary {
  monthKey: string;
  daysInMonth: number;
  totalMarked: number;
  unmarkedDays: number;
  presentDays: number;
  absentDays: number;
  halfDays: number;
  leaveDays: number;
  paidLeaveDays: number;
  unpaidLeaveDays: number;
  holidayDays: number;
  effectivePaidDays: number;
  attendanceRate: number;
  totalWorkMinutes: number;
  totalOvertimeMinutes: number;
  totalLateMinutes: number;
  totalEarlyDepartureMinutes: number;
  lateDays: number;
  earlyDepartureDays: number;
  overtimeDays: number;
}

export interface AttendanceSalaryInput {
  salaryType: 'Monthly' | 'Daily' | 'Contract' | string;
  baseRate: number;
  workingDays: number;
  presentDays: number;
  absentDays: number;
  halfDays: number;
  paidLeaveDays: number;
  unpaidLeaveDays: number;
  holidayDays: number;
  bonus: number;
  advanceAmount: number;
  deductions: number;
  manualAdjustment: number;
  paidAmount: number;
}

export interface AttendanceSalaryResult {
  salaryType: 'Monthly' | 'Daily' | 'Contract';
  dailyRate: number;
  effectivePaidDays: number;
  unpaidDayUnits: number;
  attendanceDeduction: number;
  earnedPayable: number;
  netPayable: number;
  remainingSalary: number;
  status: 'Paid' | 'Partially Paid' | 'Pending';
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function round2(val: number): number {
  return Math.round((Number.isFinite(val) ? val : 0) * 100) / 100;
}

/**
 * Returns YYYY-MM for a YYYY-MM-DD date string or Date object.
 */
export function toMonthKey(input?: string | Date): string {
  if (!input) {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  }
  if (typeof input === 'string') {
    const match = input.trim().match(/^(\d{4})-(\d{2})/);
    if (match) return `${match[1]}-${match[2]}`;
    return toMonthKey(new Date(input));
  }
  return `${input.getFullYear()}-${String(input.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * Validates YYYY-MM month key format.
 */
export function isValidMonthKey(monthKey: string): boolean {
  const m = String(monthKey || '').trim().match(/^(\d{4})-(\d{2})$/);
  if (!m) return false;
  const month = Number(m[2]);
  return month >= 1 && month <= 12;
}

/**
 * Converts YYYY-MM to readable label like "December 2026".
 */
export function monthKeyToLabel(monthKey: string): string {
  if (!isValidMonthKey(monthKey)) return monthKey;
  const [yStr, mStr] = monthKey.split('-');
  const idx = parseInt(mStr, 10) - 1;
  return `${MONTH_NAMES[idx]} ${yStr}`;
}

/**
 * Converts "December 2026" or "2026-12" into YYYY-MM, or '' if unparseable.
 */
export function monthLabelToKey(label: string): string {
  const raw = String(label || '').trim();
  if (isValidMonthKey(raw)) return raw;
  const parts = raw.split(/\s+/);
  if (parts.length === 2) {
    const mIdx = MONTH_NAMES.findIndex((n) => n.toLowerCase().startsWith(parts[0].toLowerCase().slice(0, 3)));
    const yr = parseInt(parts[1], 10);
    if (mIdx >= 0 && yr >= 2000 && yr <= 2100) {
      return `${yr}-${String(mIdx + 1).padStart(2, '0')}`;
    }
  }
  return '';
}

/**
 * Returns number of calendar days in the given YYYY-MM month.
 */
export function getDaysInMonth(monthKey: string): number {
  if (!isValidMonthKey(monthKey)) return 30;
  const [y, m] = monthKey.split('-').map(Number);
  return new Date(y, m, 0).getDate();
}

/**
 * Returns inclusive ISO start/end dates and daysInMonth for a YYYY-MM month.
 */
export function getMonthDateBounds(monthKey: string): { from: string; to: string; daysInMonth: number } {
  const key = isValidMonthKey(monthKey) ? monthKey : toMonthKey();
  const daysInMonth = getDaysInMonth(key);
  return {
    from: `${key}-01`,
    to: `${key}-${String(daysInMonth).padStart(2, '0')}`,
    daysInMonth,
  };
}

/**
 * Shifts a YYYY-MM key by delta months (e.g. -1 or +1).
 */
export function shiftMonthKey(monthKey: string, delta: number): string {
  const key = isValidMonthKey(monthKey) ? monthKey : toMonthKey();
  const [y, m] = key.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * Shifts a YYYY-MM-DD date string by delta days safely in UTC-noon.
 */
export function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const d = new Date(`${isoDate.slice(0, 10)}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

/**
 * Builds a Monday-first 7-column calendar matrix for rendering a monthly calendar grid.
 * Each cell is either null (leading/trailing padding) or { date: 'YYYY-MM-DD', day: 1..31, weekday: 0..6 }.
 */
export function getMonthCalendarGrid(
  monthKey: string
): Array<Array<{ date: string; day: number; isWeekend: boolean } | null>> {
  const key = isValidMonthKey(monthKey) ? monthKey : toMonthKey();
  const [year, month] = key.split('-').map(Number);
  const daysInMonth = getDaysInMonth(key);
  const firstDayJs = new Date(year, month - 1, 1).getDay(); // 0=Sun..6=Sat
  const offset = (firstDayJs + 6) % 7; // Monday=0..Sunday=6

  const cells: Array<{ date: string; day: number; isWeekend: boolean } | null> = [];
  for (let i = 0; i < offset; i++) cells.push(null);
  for (let day = 1; day <= daysInMonth; day++) {
    const jsDay = new Date(year, month - 1, day).getDay();
    cells.push({
      date: `${key}-${String(day).padStart(2, '0')}`,
      day,
      isWeekend: jsDay === 0, // Sunday standard weekend in Pakistan printing industry
    });
  }
  while (cells.length % 7 !== 0) cells.push(null);

  const weeks: Array<Array<{ date: string; day: number; isWeekend: boolean } | null>> = [];
  for (let i = 0; i < cells.length; i += 7) {
    weeks.push(cells.slice(i, i + 7));
  }
  return weeks;
}

/**
 * Summarizes an employee's attendance records for a specific month.
 * Deduplicates by attendance_date using the last entry if duplicates are passed.
 */
export function summarizeAttendanceRecords(
  records: AttendanceSummaryInput[],
  monthKey: string
): AttendanceSummary {
  const key = isValidMonthKey(monthKey) ? monthKey : toMonthKey();
  const daysInMonth = getDaysInMonth(key);
  const byDate = new Map<string, AttendanceSummaryInput>();

  for (const r of records) {
    const d = String(r.attendance_date || '').slice(0, 10);
    if (!d.startsWith(`${key}-`)) continue;
    byDate.set(d, r);
  }

  let presentDays = 0;
  let absentDays = 0;
  let halfDays = 0;
  let paidLeaveDays = 0;
  let unpaidLeaveDays = 0;
  let holidayDays = 0;
  let totalWorkMinutes = 0;
  let totalOvertimeMinutes = 0;
  let totalLateMinutes = 0;
  let totalEarlyDepartureMinutes = 0;
  let lateDays = 0;
  let earlyDepartureDays = 0;
  let overtimeDays = 0;

  for (const r of byDate.values()) {
    switch (r.status) {
      case 'Present':
        presentDays += 1;
        break;
      case 'Absent':
        absentDays += 1;
        break;
      case 'Half Day':
        halfDays += 1;
        break;
      case 'Leave':
        if (r.leave_type === 'Unpaid') unpaidLeaveDays += 1;
        else paidLeaveDays += 1;
        break;
      case 'Holiday':
        holidayDays += 1;
        break;
      default:
        break;
    }

    const workM = Math.max(0, Number(r.work_minutes) || 0);
    if (workM > 0) {
      totalWorkMinutes += workM;
    } else if ((r.status === 'Present' || r.status === 'Half Day') && r.check_in && r.check_out) {
      const m1 = parseTimeToMinutes(r.check_in);
      const m2 = parseTimeToMinutes(r.check_out);
      if (m1 !== null && m2 !== null && m2 > m1) {
        totalWorkMinutes += m2 - m1;
      }
    }

    const lateM = Math.max(0, Number(r.late_minutes) || 0);
    if (lateM > 0) {
      totalLateMinutes += lateM;
      lateDays += 1;
    }
    const earlyM = Math.max(0, Number(r.early_departure_minutes) || 0);
    if (earlyM > 0) {
      totalEarlyDepartureMinutes += earlyM;
      earlyDepartureDays += 1;
    }
    const otM = Math.max(0, Number(r.overtime_minutes) || 0);
    if (otM > 0) {
      totalOvertimeMinutes += otM;
      overtimeDays += 1;
    }
  }

  const leaveDays = paidLeaveDays + unpaidLeaveDays;
  const totalMarked = byDate.size;
  const unmarkedDays = Math.max(0, daysInMonth - totalMarked);
  const effectivePaidDays = round2(presentDays + paidLeaveDays + holidayDays + halfDays * 0.5);
  const workingMarked = presentDays + absentDays + halfDays + leaveDays;
  const attendanceRate =
    workingMarked > 0
      ? round2(((presentDays + paidLeaveDays + halfDays * 0.5) / workingMarked) * 100)
      : 0;

  return {
    monthKey: key,
    daysInMonth,
    totalMarked,
    unmarkedDays,
    presentDays,
    absentDays,
    halfDays,
    leaveDays,
    paidLeaveDays,
    unpaidLeaveDays,
    holidayDays,
    effectivePaidDays,
    attendanceRate,
    totalWorkMinutes,
    totalOvertimeMinutes,
    totalLateMinutes,
    totalEarlyDepartureMinutes,
    lateDays,
    earlyDepartureDays,
    overtimeDays,
  };
}

/**
 * Calculates attendance-integrated payroll for Monthly, Daily Wage, and Contract employees.
 * - Monthly / Contract: dailyRate = baseRate / workingDays; deducts Absent + Unpaid Leave + 0.5 * Half Day.
 *   Paid Leave and Holiday do not trigger deductions.
 * - Daily: dailyRate = baseRate; earnedPayable = (Present + Paid Leave + Holiday + 0.5 * Half Day) * dailyRate.
 *   Absent + Unpaid Leave + 0.5 * Half Day are surfaced separately as attendanceDeduction (unearned wage value).
 * - Authorized manualAdjustment can be positive (extra allowance) or negative (adjustment reduction).
 */
export function calculateAttendanceSalary(input: AttendanceSalaryInput): AttendanceSalaryResult {
  const normalizedType: 'Monthly' | 'Daily' | 'Contract' =
    input.salaryType === 'Daily' ? 'Daily' : input.salaryType === 'Contract' ? 'Contract' : 'Monthly';

  const baseRate = Math.max(0, Number(input.baseRate) || 0);
  const workingDays = Math.max(1, Math.min(31, Math.floor(Number(input.workingDays) || 30)));
  const presentDays = Math.max(0, Number(input.presentDays) || 0);
  const absentDays = Math.max(0, Number(input.absentDays) || 0);
  const halfDays = Math.max(0, Number(input.halfDays) || 0);
  const paidLeaveDays = Math.max(0, Number(input.paidLeaveDays) || 0);
  const unpaidLeaveDays = Math.max(0, Number(input.unpaidLeaveDays) || 0);
  const holidayDays = Math.max(0, Number(input.holidayDays) || 0);
  const bonus = Math.max(0, Number(input.bonus) || 0);
  const advanceAmount = Math.max(0, Number(input.advanceAmount) || 0);
  const deductions = Math.max(0, Number(input.deductions) || 0);
  const manualAdjustment = Number.isFinite(Number(input.manualAdjustment)) ? Number(input.manualAdjustment) : 0;
  const paidAmount = Math.max(0, Number(input.paidAmount) || 0);

  const effectivePaidDays = round2(presentDays + paidLeaveDays + holidayDays + halfDays * 0.5);
  const unpaidDayUnits = round2(absentDays + unpaidLeaveDays + halfDays * 0.5);

  let dailyRate = 0;
  let attendanceDeduction = 0;
  let earnedPayable = 0;

  if (normalizedType === 'Daily') {
    dailyRate = round2(baseRate);
    attendanceDeduction = round2(unpaidDayUnits * dailyRate);
    earnedPayable = round2(effectivePaidDays * dailyRate);
  } else {
    dailyRate = round2(baseRate / workingDays);
    attendanceDeduction = Math.min(baseRate, round2(unpaidDayUnits * (baseRate / workingDays)));
    earnedPayable = Math.max(0, round2(baseRate - attendanceDeduction));
  }

  const netPayable = Math.max(
    0,
    round2(earnedPayable + bonus + manualAdjustment - advanceAmount - deductions)
  );
  const remainingSalary = Math.max(0, round2(netPayable - paidAmount));

  let status: 'Paid' | 'Partially Paid' | 'Pending' = 'Pending';
  if (netPayable <= 0 || paidAmount >= netPayable - 0.005) {
    status = 'Paid';
  } else if (paidAmount > 0) {
    status = 'Partially Paid';
  }

  return {
    salaryType: normalizedType,
    dailyRate,
    effectivePaidDays,
    unpaidDayUnits,
    attendanceDeduction,
    earnedPayable,
    netPayable,
    remainingSalary,
    status,
  };
}

export const DEFAULT_ATTENDANCE_SETTINGS: AttendanceSettingsConfig = {
  officeStart: '09:00',
  officeEnd: '17:00',
  breakMinutes: 0,
  graceMinutes: 15,
  standardHours: 8,
};

/**
 * Parses an HH:MM (24h) string into total minutes since midnight, or null if invalid.
 */
export function parseTimeToMinutes(timeStr: string | null | undefined): number | null {
  if (!timeStr) return null;
  const m = String(timeStr).trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return null;
  }
  return hh * 60 + mm;
}

/**
 * Validates HH:MM (24h) format.
 */
export function isValidTimeHHMM(value: string | null | undefined): boolean {
  return parseTimeToMinutes(value) !== null;
}

/**
 * Returns the current system local time as HH:MM (24h) for consistent DB storage.
 */
export function getCurrentTimeHHMM(now: Date = new Date()): string {
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

/**
 * Converts a 24-hour HH:MM string to 12-hour AM/PM display format (e.g. "09:00 AM", "05:00 PM").
 */
export function formatTime12Hour(timeStr: string | null | undefined): string {
  const mins = parseTimeToMinutes(timeStr);
  if (mins === null) return '—';
  const hh24 = Math.floor(mins / 60);
  const mm = mins % 60;
  const period = hh24 >= 12 ? 'PM' : 'AM';
  const hh12 = hh24 % 12 === 0 ? 12 : hh24 % 12;
  return `${String(hh12).padStart(2, '0')}:${String(mm).padStart(2, '0')} ${period}`;
}

/**
 * Converts a 24-hour HH:MM string into selectable 12-hour parts.
 */
export function to12HourParts(timeStr: string | null | undefined): Time12HourParts | null {
  const mins = parseTimeToMinutes(timeStr);
  if (mins === null) return null;
  const hh24 = Math.floor(mins / 60);
  const mm = mins % 60;
  const period: 'AM' | 'PM' = hh24 >= 12 ? 'PM' : 'AM';
  const hh12 = hh24 % 12 === 0 ? 12 : hh24 % 12;
  return {
    hour: String(hh12).padStart(2, '0'),
    minute: String(mm).padStart(2, '0'),
    period,
  };
}

/**
 * Converts 12-hour AM/PM parts back into consistent 24-hour HH:MM database format.
 */
export function from12HourParts(hour: string | number, minute: string | number, period: 'AM' | 'PM'): string {
  const hRaw = Number(hour);
  const mRaw = Number(minute);
  if (!Number.isInteger(hRaw) || hRaw < 1 || hRaw > 12 || !Number.isInteger(mRaw) || mRaw < 0 || mRaw > 59) {
    return '';
  }
  let hh24 = hRaw % 12;
  if (period === 'PM') hh24 += 12;
  return `${String(hh24).padStart(2, '0')}:${String(mRaw).padStart(2, '0')}`;
}

/**
 * Formats a duration in minutes into a readable label, e.g., "8h 30m", "8h", "45m".
 */
export function formatMinutesDuration(totalMinutes: number | null | undefined): string {
  const mins = Math.max(0, Math.round(Number(totalMinutes) || 0));
  if (mins <= 0) return '—';
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  if (hrs === 0) return `${rem}m`;
  if (rem === 0) return `${hrs}h`;
  return `${hrs}h ${rem}m`;
}

/**
 * Extracts global attendance settings from company_settings map with safe defaults.
 */
export function extractAttendanceSettings(
  settings?: {
    attendance_office_start?: string;
    attendance_office_end?: string;
    attendance_break_minutes?: string;
    attendance_grace_minutes?: string;
    attendance_standard_hours?: string;
  } | Record<string, string | undefined> | null
): AttendanceSettingsConfig {
  const rawStart = String(settings?.attendance_office_start || '').trim();
  const rawEnd = String(settings?.attendance_office_end || '').trim();
  const rawBreak = Number(settings?.attendance_break_minutes);
  const rawGrace = Number(settings?.attendance_grace_minutes);
  const rawStd = Number(settings?.attendance_standard_hours);

  return {
    officeStart: isValidTimeHHMM(rawStart) ? rawStart : DEFAULT_ATTENDANCE_SETTINGS.officeStart,
    officeEnd: isValidTimeHHMM(rawEnd) ? rawEnd : DEFAULT_ATTENDANCE_SETTINGS.officeEnd,
    breakMinutes: Number.isFinite(rawBreak) && rawBreak >= 0 && rawBreak <= 480 ? Math.round(rawBreak) : DEFAULT_ATTENDANCE_SETTINGS.breakMinutes,
    graceMinutes: Number.isFinite(rawGrace) && rawGrace >= 0 && rawGrace <= 240 ? Math.round(rawGrace) : DEFAULT_ATTENDANCE_SETTINGS.graceMinutes,
    standardHours: Number.isFinite(rawStd) && rawStd >= 1 && rawStd <= 24 ? round2(rawStd) : DEFAULT_ATTENDANCE_SETTINGS.standardHours,
  };
}

/**
 * Resolves the active duty schedule for a given employee, falling back to company defaults.
 */
export function resolveEmployeeDutySchedule(
  employee?: EmployeeScheduleLike | null,
  defaults: AttendanceSettingsConfig = DEFAULT_ATTENDANCE_SETTINGS
): ResolvedDutySchedule {
  const customEnabled = Number(employee?.custom_schedule_enabled) === 1 || employee?.custom_schedule_enabled === true;
  if (!customEnabled) {
    return { ...defaults, isCustom: false };
  }

  const officeStart =
    employee?.shift_start_time && isValidTimeHHMM(employee.shift_start_time)
      ? employee.shift_start_time
      : defaults.officeStart;
  const officeEnd =
    employee?.shift_end_time && isValidTimeHHMM(employee.shift_end_time)
      ? employee.shift_end_time
      : defaults.officeEnd;
  const breakMinutes =
    employee?.break_duration_minutes !== null &&
    employee?.break_duration_minutes !== undefined &&
    Number.isFinite(Number(employee.break_duration_minutes)) &&
    Number(employee.break_duration_minutes) >= 0
      ? Math.round(Number(employee.break_duration_minutes))
      : defaults.breakMinutes;
  const graceMinutes =
    employee?.grace_period_minutes !== null &&
    employee?.grace_period_minutes !== undefined &&
    Number.isFinite(Number(employee.grace_period_minutes)) &&
    Number(employee.grace_period_minutes) >= 0
      ? Math.round(Number(employee.grace_period_minutes))
      : defaults.graceMinutes;
  const standardHours =
    employee?.standard_working_hours !== null &&
    employee?.standard_working_hours !== undefined &&
    Number.isFinite(Number(employee.standard_working_hours)) &&
    Number(employee.standard_working_hours) >= 1
      ? round2(Number(employee.standard_working_hours))
      : defaults.standardHours;

  return {
    officeStart,
    officeEnd,
    breakMinutes,
    graceMinutes,
    standardHours,
    isCustom: true,
  };
}

/**
 * Computes late arrival, early departure, break deduction, net working hours, overtime,
 * and suggested daily status by comparing actual Check-In / Check-Out against the duty schedule.
 */
export function calculateDailyAttendanceMetrics(params: {
  checkIn?: string | null;
  checkOut?: string | null;
  schedule: AttendanceSettingsConfig;
  currentStatus?: AttendanceStatus | string | null;
}): DailyAttendanceMetrics {
  const { schedule } = params;
  const status = params.currentStatus || 'Present';
  const startMins = parseTimeToMinutes(schedule.officeStart) ?? 540;
  const endMins = parseTimeToMinutes(schedule.officeEnd) ?? 1020;
  const graceMins = Math.max(0, Math.round(Number(schedule.graceMinutes) || 0));
  const configuredBreak = Math.max(0, Math.round(Number(schedule.breakMinutes) || 0));
  const standardMins = Math.max(60, Math.round((Number(schedule.standardHours) || 8) * 60));

  if (status === 'Absent' || status === 'Leave' || status === 'Holiday') {
    return {
      grossWorkMinutes: 0,
      breakMinutes: 0,
      workMinutes: 0,
      lateMinutes: 0,
      earlyDepartureMinutes: 0,
      overtimeMinutes: 0,
      isLate: false,
      isEarlyDeparture: false,
      hasOvertime: false,
      suggestedStatus: status as AttendanceStatus,
    };
  }

  const inMins = parseTimeToMinutes(params.checkIn);
  const outMins = parseTimeToMinutes(params.checkOut);

  let lateMinutes = 0;
  if (inMins !== null) {
    const rawLate = inMins - startMins;
    lateMinutes = rawLate > graceMins ? rawLate : 0;
  }

  let grossWorkMinutes = 0;
  let breakMinutes = 0;
  let workMinutes = 0;
  let earlyDepartureMinutes = 0;
  let overtimeMinutes = 0;

  if (inMins !== null && outMins !== null && outMins > inMins) {
    grossWorkMinutes = outMins - inMins;
    // Deduct configured break only when the worked span exceeds 4 hours (and exceeds the break itself)
    breakMinutes = configuredBreak > 0 && grossWorkMinutes > Math.max(240, configuredBreak) ? configuredBreak : 0;
    workMinutes = Math.max(0, grossWorkMinutes - breakMinutes);

    if (outMins < endMins) {
      earlyDepartureMinutes = endMins - outMins;
    }

    if (workMinutes > standardMins) {
      overtimeMinutes = workMinutes - standardMins;
    }
  } else if (outMins !== null && inMins === null && outMins < endMins) {
    earlyDepartureMinutes = endMins - outMins;
  }

  let suggestedStatus: AttendanceStatus = 'Present';
  if (inMins !== null && outMins !== null && outMins > inMins) {
    suggestedStatus = workMinutes < Math.round(standardMins * 0.6) ? 'Half Day' : 'Present';
  } else if (status === 'Half Day') {
    suggestedStatus = 'Half Day';
  }

  return {
    grossWorkMinutes,
    breakMinutes,
    workMinutes,
    lateMinutes,
    earlyDepartureMinutes,
    overtimeMinutes,
    isLate: lateMinutes > 0,
    isEarlyDeparture: earlyDepartureMinutes > 0,
    hasOvertime: overtimeMinutes > 0,
    suggestedStatus,
  };
}

/**
 * Formats duration between two HH:MM (24h) time strings, e.g., "8h 30m".
 * Optionally subtracts breakMinutes when the shift exceeds 4 hours.
 */
export function formatWorkDuration(
  checkIn: string | null | undefined,
  checkOut: string | null | undefined,
  breakMinutes = 0
): string {
  const start = parseTimeToMinutes(checkIn);
  const end = parseTimeToMinutes(checkOut);
  if (start === null || end === null || end <= start) return '—';
  const gross = end - start;
  const appliedBreak = breakMinutes > 0 && gross > Math.max(240, breakMinutes) ? breakMinutes : 0;
  return formatMinutesDuration(Math.max(0, gross - appliedBreak));
}

/**
 * Short single-letter badge label for calendar cells.
 */
export function attendanceShortCode(status: string, leaveType?: string): string {
  switch (status) {
    case 'Present':
      return 'P';
    case 'Absent':
      return 'A';
    case 'Half Day':
      return 'HD';
    case 'Leave':
      return leaveType === 'Unpaid' ? 'UL' : 'PL';
    case 'Holiday':
      return 'H';
    default:
      return '—';
  }
}

/**
 * Returns formatted status label including leave type (e.g. "Leave (Paid)").
 */
export function formatAttendanceStatusLabel(status: string, leaveType?: string): string {
  if (status === 'Leave') {
    return leaveType === 'Unpaid' ? 'Leave (Unpaid)' : 'Leave (Paid)';
  }
  return status;
}

export interface AdvancedSalaryInput {
  salaryType?: 'Monthly' | 'Daily' | 'Contract' | string;
  baseSalary: number;
  workingDays: number;
  standardHours?: number;
  presentDays?: number;
  absentDays?: number;
  halfDays?: number;
  paidLeaveDays?: number;
  unpaidLeaveDays?: number;
  holidayDays?: number;
  hasAttendanceSync?: boolean;
  lateMinutes?: number;
  lateDeductionRate?: number;
  lateDeduction?: number;
  lateDeductionManual?: boolean;
  otHours?: number;
  otRate?: number;
  otAmount?: number;
  otManual?: boolean;
  leaveDeduction?: number;
  leaveDeductionManual?: boolean;
  otherAllowances?: number;
  otherDeductions?: number;
  bonus?: number;
  advanceAmount?: number;
  deductions?: number;
  manualAdjustment?: number;
  paidAmount?: number;
}

export interface AdvancedSalaryResult {
  salaryType: 'Monthly' | 'Daily' | 'Contract';
  workingDays: number;
  standardHours: number;
  dailySalary: number;
  hourlyRate: number;
  lateMinutes: number;
  lateDeductionRate: number;
  autoLateDeduction: number;
  lateDeduction: number;
  lateDeductionManual: boolean;
  otHours: number;
  otRate: number;
  autoOtAmount: number;
  otAmount: number;
  otManual: boolean;
  paidLeaveDays: number;
  unpaidLeaveDays: number;
  autoLeaveDeduction: number;
  leaveDeduction: number;
  leaveDeductionManual: boolean;
  absentDays: number;
  halfDays: number;
  absentHalfDeduction: number;
  effectivePaidDays: number;
  unpaidDayUnits: number;
  attendanceDeduction: number;
  earnedPayable: number;
  otherAllowances: number;
  otherDeductions: number;
  bonus: number;
  advanceAmount: number;
  deductions: number;
  manualAdjustment: number;
  netSalary: number;
  paidAmount: number;
  remainingSalary: number;
  status: 'Paid' | 'Partially Paid' | 'Pending';
}

function round4(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 10000) / 10000;
}

/**
 * Advanced salary calculation engine supporting:
 * - Late coming deduction (auto by late minutes × rate, or manual override)
 * - Overtime payment (auto OT hours × OT rate, or manual override)
 * - Paid leave (no deduction) & Unpaid leave deduction (unpaid days × daily salary, or manual override)
 * - Other allowances, other deductions, advance, bonus, manual adjustment
 *
 * Core formula (Monthly/Contract with no absent/half-day/legacy fields):
 * Basic Salary + Overtime Amount - Late Deduction - Unpaid Leave Deduction - Other Deductions + Other Allowances = Net Payable Salary
 */
export function calculateAdvancedSalary(input: AdvancedSalaryInput): AdvancedSalaryResult {
  const rawType = input.salaryType;
  const salaryType: 'Monthly' | 'Daily' | 'Contract' =
    rawType === 'Daily' ? 'Daily' : rawType === 'Contract' ? 'Contract' : 'Monthly';
  const baseSalary = Math.max(0, Number(input.baseSalary) || 0);
  const workingDays = Math.max(1, Math.min(31, Math.floor(Number(input.workingDays) || 30)));
  const standardHours = Math.max(1, Math.min(24, Number(input.standardHours) || DEFAULT_ATTENDANCE_SETTINGS.standardHours));

  const presentDays = Math.max(0, Number(input.presentDays) || 0);
  const absentDays = Math.max(0, Number(input.absentDays) || 0);
  const halfDays = Math.max(0, Number(input.halfDays) || 0);
  const paidLeaveDays = Math.max(0, Number(input.paidLeaveDays) || 0);
  const unpaidLeaveDays = Math.max(0, Number(input.unpaidLeaveDays) || 0);
  const holidayDays = Math.max(0, Number(input.holidayDays) || 0);

  const dailySalary = salaryType === 'Daily' ? round2(baseSalary) : round2(baseSalary / workingDays);
  const hourlyRate = standardHours > 0 ? round2(dailySalary / standardHours) : 0;
  const defaultLateRatePerMin = standardHours > 0 ? round4(dailySalary / (standardHours * 60)) : 0;

  // Late coming deduction
  const lateMinutes = Math.max(0, Math.round(Number(input.lateMinutes) || 0));
  const lateDeductionRate =
    input.lateDeductionRate !== undefined && Number.isFinite(Number(input.lateDeductionRate)) && Number(input.lateDeductionRate) >= 0
      ? round4(Number(input.lateDeductionRate))
      : defaultLateRatePerMin;
  const lateDeductionManual = Boolean(input.lateDeductionManual);
  const autoLateDeduction = round2(lateMinutes * lateDeductionRate);
  const lateDeduction = lateDeductionManual
    ? Math.max(0, round2(Number(input.lateDeduction) || 0))
    : autoLateDeduction;

  // Overtime (OT) payment
  const otHours = Math.max(0, round2(Number(input.otHours) || 0));
  const otRate =
    input.otRate !== undefined && Number.isFinite(Number(input.otRate)) && Number(input.otRate) >= 0
      ? round2(Number(input.otRate))
      : hourlyRate;
  const otManual = Boolean(input.otManual);
  const autoOtAmount = round2(otHours * otRate);
  const otAmount = otManual
    ? Math.max(0, round2(Number(input.otAmount) || 0))
    : autoOtAmount;

  // Leave / Chutti deduction (Paid leave = 0 deduction; Unpaid leave = unpaid days × daily salary)
  const leaveDeductionManual = Boolean(input.leaveDeductionManual);
  const autoLeaveDeduction = round2(unpaidLeaveDays * dailySalary);
  const leaveDeduction = leaveDeductionManual
    ? Math.max(0, round2(Number(input.leaveDeduction) || 0))
    : autoLeaveDeduction;

  // Absent / Half-day accounting
  const effectivePaidDays = round2(presentDays + paidLeaveDays + holidayDays + halfDays * 0.5);
  const unpaidDayUnits = round2(absentDays + unpaidLeaveDays + halfDays * 0.5);

  const hasAttendanceActivity =
    Boolean(input.hasAttendanceSync) ||
    presentDays > 0 ||
    absentDays > 0 ||
    halfDays > 0 ||
    paidLeaveDays > 0 ||
    unpaidLeaveDays > 0 ||
    holidayDays > 0;

  let earnedPayable = baseSalary;
  let absentHalfDeduction = 0;

  if (salaryType === 'Daily' && hasAttendanceActivity) {
    earnedPayable = round2(effectivePaidDays * dailySalary);
    // Daily wages already exclude absent/unpaid days from earnedPayable; only apply leaveDeduction if admin explicitly overrides it
    absentHalfDeduction = 0;
  } else {
    absentHalfDeduction = round2((absentDays + halfDays * 0.5) * dailySalary);
    earnedPayable = Math.max(0, round2(baseSalary - absentHalfDeduction - leaveDeduction - lateDeduction));
  }

  const effectiveLeaveDed = salaryType === 'Daily' && hasAttendanceActivity && !leaveDeductionManual ? 0 : leaveDeduction;
  const attendanceDeduction = round2(lateDeduction + effectiveLeaveDed + absentHalfDeduction);

  const otherAllowances = Math.max(0, round2(Number(input.otherAllowances) || 0));
  const otherDeductions = Math.max(0, round2(Number(input.otherDeductions) || 0));
  const bonus = Math.max(0, round2(Number(input.bonus) || 0));
  const advanceAmount = Math.max(0, round2(Number(input.advanceAmount) || 0));
  const deductions = Math.max(0, round2(Number(input.deductions) || 0));
  const manualAdjustment = Number.isFinite(Number(input.manualAdjustment)) ? round2(Number(input.manualAdjustment)) : 0;
  const paidAmount = Math.max(0, round2(Number(input.paidAmount) || 0));

  const baseComponent = salaryType === 'Daily' && hasAttendanceActivity ? earnedPayable : baseSalary;
  const netSalary = Math.max(
    0,
    round2(
      baseComponent +
        otAmount +
        otherAllowances +
        bonus +
        manualAdjustment -
        lateDeduction -
        effectiveLeaveDed -
        absentHalfDeduction -
        otherDeductions -
        deductions -
        advanceAmount
    )
  );

  const remainingSalary = Math.max(0, round2(netSalary - paidAmount));
  let status: 'Paid' | 'Partially Paid' | 'Pending' = 'Pending';
  if (netSalary <= 0 || paidAmount >= netSalary - 0.005) {
    status = 'Paid';
  } else if (paidAmount > 0) {
    status = 'Partially Paid';
  }

  return {
    salaryType,
    workingDays,
    standardHours,
    dailySalary,
    hourlyRate,
    lateMinutes,
    lateDeductionRate,
    autoLateDeduction,
    lateDeduction,
    lateDeductionManual,
    otHours,
    otRate,
    autoOtAmount,
    otAmount,
    otManual,
    paidLeaveDays,
    unpaidLeaveDays,
    autoLeaveDeduction,
    leaveDeduction: effectiveLeaveDed,
    leaveDeductionManual,
    absentDays,
    halfDays,
    absentHalfDeduction,
    effectivePaidDays,
    unpaidDayUnits,
    attendanceDeduction,
    earnedPayable: salaryType === 'Daily' && hasAttendanceActivity ? earnedPayable : Math.max(0, round2(baseSalary - attendanceDeduction)),
    otherAllowances,
    otherDeductions,
    bonus,
    advanceAmount,
    deductions,
    manualAdjustment,
    netSalary,
    paidAmount,
    remainingSalary,
    status,
  };
}

