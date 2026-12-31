import type { Employee, LateDeductionMode } from '../types/erp';
import {
  DEFAULT_ATTENDANCE_SETTINGS,
  extractAttendanceSettings,
  resolveEmployeeDutySchedule,
  type AttendanceSettingsConfig,
  type ResolvedDutySchedule,
} from './attendanceMath';

export interface GlobalPayrollSettings extends AttendanceSettingsConfig {
  salaryDefaultType: 'Monthly' | 'Daily' | 'Hourly' | 'Contract';
  workingDays: number;
  weeklyHolidays: string; // e.g. 'Sunday' or 'Saturday,Sunday'
  lateDeductionEnabled: boolean;
  lateDeductionMode: LateDeductionMode;
  lateRatePerMinute: number; // 0 = auto from salary
  lateRatePerHour: number; // 0 = auto from salary
  repeatedLateCount: number; // e.g. 3
  repeatedLatePenaltyDays: number; // e.g. 0.5
  overtimeEnabled: boolean;
  overtimeNormalMultiplier: number; // Pakistan labour law default: 2.0
  overtimeHolidayMultiplier: number; // Pakistan labour law default: 2.0
  overtimeNormalRateOverride: number; // 0 = auto multiplier * hourlyRate
  overtimeHolidayRateOverride: number; // 0 = auto multiplier * hourlyRate
  overtimeRequireApproval: boolean;
  casualLeaveQuota: number;
  sickLeaveQuota: number;
  annualLeaveQuota: number;
  paidLeaveDeductsSalary: boolean;
  unpaidLeaveDeductsDaily: boolean;
  halfDayDeductionFactor: number; // 0.5 default
  halfDayHoursThreshold: number; // 0.6 default
  bonusDefaultEnabled: boolean;
  bonusDefaultAmount: number;
  bonusDefaultLabel: string;
  advanceSalaryEnabled: boolean;
  advanceMaxPercent: number;
  advanceAutoDeduct: boolean;
  otherDeductionDefaultLabel: string;
  otherDeductionDefaultAmount: number;
  salaryRequireApproval: boolean;
}

export interface ResolvedEmployeePolicy extends ResolvedDutySchedule {
  isPolicyCustom: boolean;
  weeklyHolidays: string;
  weeklyHolidayList: string[];
  workingDays: number;
  lateDeductionEnabled: boolean;
  lateDeductionMode: LateDeductionMode;
  lateRatePerMinute: number;
  lateRatePerHour: number;
  repeatedLateCount: number;
  repeatedLatePenaltyDays: number;
  overtimeEnabled: boolean;
  overtimeNormalMultiplier: number;
  overtimeHolidayMultiplier: number;
  overtimeNormalRateOverride: number;
  overtimeHolidayRateOverride: number;
  overtimeRequireApproval: boolean;
  casualLeaveQuota: number;
  sickLeaveQuota: number;
  annualLeaveQuota: number;
  paidLeaveDeductsSalary: boolean;
  unpaidLeaveDeductsDaily: boolean;
  halfDayDeductionFactor: number;
  halfDayHoursThreshold: number;
  defaultBonus: number;
  defaultOtherDeduction: number;
  advanceSalaryEnabled: boolean;
  advanceMaxPercent: number;
  advanceAutoDeduct: boolean;
  salaryRequireApproval: boolean;
}

export const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

function round2(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

function round4(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 10000) / 10000;
}

function toBool(v: unknown, fallback: boolean): boolean {
  if (v === undefined || v === null || v === '') return fallback;
  return String(v) === '1' || String(v).toLowerCase() === 'true';
}

function toNum(v: unknown, fallback: number, min: number, max: number): number {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function toLateMode(v: unknown, fallback: LateDeductionMode): LateDeductionMode {
  if (v === 'per_minute' || v === 'per_hour' || v === 'repeated_late' || v === 'none') return v;
  return fallback;
}

export function extractGlobalPayrollSettings(
  settings?: Record<string, string | undefined> | null
): GlobalPayrollSettings {
  const att = extractAttendanceSettings(settings);
  const rawType = String(settings?.salary_default_type || 'Monthly');
  const salaryDefaultType: GlobalPayrollSettings['salaryDefaultType'] =
    rawType === 'Daily' || rawType === 'Hourly' || rawType === 'Contract' ? rawType : 'Monthly';

  const rawHolidays = String(settings?.attendance_weekly_holidays ?? 'Sunday').trim();

  return {
    ...att,
    salaryDefaultType,
    workingDays: Math.round(toNum(settings?.salary_working_days, 26, 1, 31)),
    weeklyHolidays: rawHolidays,
    lateDeductionEnabled: toBool(settings?.late_deduction_enabled, true),
    lateDeductionMode: toLateMode(settings?.late_deduction_mode, 'per_minute'),
    lateRatePerMinute: round4(toNum(settings?.late_rate_per_minute, 0, 0, 100_000)),
    lateRatePerHour: round2(toNum(settings?.late_rate_per_hour, 0, 0, 1_000_000)),
    repeatedLateCount: Math.round(toNum(settings?.repeated_late_count, 3, 1, 31)),
    repeatedLatePenaltyDays: round2(toNum(settings?.repeated_late_penalty_days, 0.5, 0, 10)),
    overtimeEnabled: toBool(settings?.overtime_enabled, true),
    overtimeNormalMultiplier: round2(toNum(settings?.overtime_normal_multiplier, 2, 0, 10)),
    overtimeHolidayMultiplier: round2(toNum(settings?.overtime_holiday_multiplier, 2, 0, 10)),
    overtimeNormalRateOverride: round2(toNum(settings?.overtime_normal_rate_override, 0, 0, 1_000_000)),
    overtimeHolidayRateOverride: round2(toNum(settings?.overtime_holiday_rate_override, 0, 0, 1_000_000)),
    overtimeRequireApproval: toBool(settings?.overtime_require_approval, false),
    casualLeaveQuota: Math.round(toNum(settings?.leave_casual_annual_quota, 10, 0, 365)),
    sickLeaveQuota: Math.round(toNum(settings?.leave_sick_annual_quota, 8, 0, 365)),
    annualLeaveQuota: Math.round(toNum(settings?.leave_annual_quota, 14, 0, 365)),
    paidLeaveDeductsSalary: toBool(settings?.leave_paid_deducts_salary, false),
    unpaidLeaveDeductsDaily: toBool(settings?.leave_unpaid_deducts_daily, true),
    halfDayDeductionFactor: round2(toNum(settings?.half_day_deduction_factor, 0.5, 0, 1)),
    halfDayHoursThreshold: round2(toNum(settings?.half_day_hours_threshold, 0.6, 0.1, 0.95)),
    bonusDefaultEnabled: toBool(settings?.bonus_default_enabled, true),
    bonusDefaultAmount: round2(toNum(settings?.bonus_default_amount, 0, 0, 10_000_000)),
    bonusDefaultLabel: String(settings?.bonus_default_label || 'Performance Bonus').trim(),
    advanceSalaryEnabled: toBool(settings?.advance_salary_enabled, true),
    advanceMaxPercent: round2(toNum(settings?.advance_max_percent, 50, 0, 100)),
    advanceAutoDeduct: toBool(settings?.advance_auto_deduct, true),
    otherDeductionDefaultLabel: String(settings?.other_deduction_default_label || 'Other Authorized Deduction').trim(),
    otherDeductionDefaultAmount: round2(toNum(settings?.other_deduction_default_amount, 0, 0, 10_000_000)),
    salaryRequireApproval: toBool(settings?.salary_require_approval, true),
  };
}

export function parseWeeklyHolidays(csv: string | null | undefined): string[] {
  if (!csv) return [];
  const validSet = new Set<string>(WEEKDAY_NAMES.map((d) => d.toLowerCase()));
  return csv
    .split(',')
    .map((s) => s.trim())
    .filter((s) => validSet.has(s.toLowerCase()))
    .map((s) => WEEKDAY_NAMES.find((d) => d.toLowerCase() === s.toLowerCase()) || s);
}

export function isWeeklyHoliday(isoDate: string, weeklyHolidaysCsv: string | null | undefined): boolean {
  const list = parseWeeklyHolidays(weeklyHolidaysCsv);
  if (list.length === 0) return false;
  const dt = new Date(`${String(isoDate).slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return false;
  const name = WEEKDAY_NAMES[dt.getUTCDay()];
  return list.includes(name);
}

export function resolveEmployeePolicy(
  employee: Partial<Employee> | null | undefined,
  globalSettings: GlobalPayrollSettings = extractGlobalPayrollSettings({})
): ResolvedEmployeePolicy {
  const baseSchedule = resolveEmployeeDutySchedule(employee, {
    officeStart: globalSettings.officeStart || DEFAULT_ATTENDANCE_SETTINGS.officeStart,
    officeEnd: globalSettings.officeEnd || DEFAULT_ATTENDANCE_SETTINGS.officeEnd,
    breakMinutes: globalSettings.breakMinutes,
    graceMinutes: globalSettings.graceMinutes,
    standardHours: globalSettings.standardHours,
  });

  const customPolicy = Number(employee?.custom_policy_enabled) === 1;
  const hasVal = (v: unknown): boolean => v !== null && v !== undefined && v !== '';

  const weeklyHolidays =
    customPolicy && hasVal(employee?.weekly_holidays)
      ? String(employee!.weekly_holidays)
      : globalSettings.weeklyHolidays;

  const workingDays =
    customPolicy && hasVal(employee?.working_days_per_month)
      ? Math.round(toNum(employee!.working_days_per_month, globalSettings.workingDays, 1, 31))
      : globalSettings.workingDays;

  const lateDeductionMode =
    customPolicy && hasVal(employee?.late_deduction_mode)
      ? toLateMode(employee!.late_deduction_mode, globalSettings.lateDeductionMode)
      : globalSettings.lateDeductionMode;

  const lateRatePerMinute =
    customPolicy && hasVal(employee?.late_rate_per_minute)
      ? round4(toNum(employee!.late_rate_per_minute, globalSettings.lateRatePerMinute, 0, 100_000))
      : globalSettings.lateRatePerMinute;

  const lateRatePerHour =
    customPolicy && hasVal(employee?.late_rate_per_hour)
      ? round2(toNum(employee!.late_rate_per_hour, globalSettings.lateRatePerHour, 0, 1_000_000))
      : globalSettings.lateRatePerHour;

  const repeatedLateCount =
    customPolicy && hasVal(employee?.repeated_late_count)
      ? Math.round(toNum(employee!.repeated_late_count, globalSettings.repeatedLateCount, 1, 31))
      : globalSettings.repeatedLateCount;

  const repeatedLatePenaltyDays =
    customPolicy && hasVal(employee?.repeated_late_penalty_days)
      ? round2(toNum(employee!.repeated_late_penalty_days, globalSettings.repeatedLatePenaltyDays, 0, 10))
      : globalSettings.repeatedLatePenaltyDays;

  const overtimeNormalMultiplier =
    customPolicy && hasVal(employee?.overtime_normal_multiplier)
      ? round2(toNum(employee!.overtime_normal_multiplier, globalSettings.overtimeNormalMultiplier, 0, 10))
      : globalSettings.overtimeNormalMultiplier;

  const overtimeHolidayMultiplier =
    customPolicy && hasVal(employee?.overtime_holiday_multiplier)
      ? round2(toNum(employee!.overtime_holiday_multiplier, globalSettings.overtimeHolidayMultiplier, 0, 10))
      : globalSettings.overtimeHolidayMultiplier;

  const overtimeNormalRateOverride =
    customPolicy && hasVal(employee?.overtime_normal_rate)
      ? round2(toNum(employee!.overtime_normal_rate, globalSettings.overtimeNormalRateOverride, 0, 1_000_000))
      : globalSettings.overtimeNormalRateOverride;

  const overtimeHolidayRateOverride =
    customPolicy && hasVal(employee?.overtime_holiday_rate)
      ? round2(toNum(employee!.overtime_holiday_rate, globalSettings.overtimeHolidayRateOverride, 0, 1_000_000))
      : globalSettings.overtimeHolidayRateOverride;

  const casualLeaveQuota =
    customPolicy && hasVal(employee?.casual_leave_quota)
      ? Math.round(toNum(employee!.casual_leave_quota, globalSettings.casualLeaveQuota, 0, 365))
      : globalSettings.casualLeaveQuota;

  const sickLeaveQuota =
    customPolicy && hasVal(employee?.sick_leave_quota)
      ? Math.round(toNum(employee!.sick_leave_quota, globalSettings.sickLeaveQuota, 0, 365))
      : globalSettings.sickLeaveQuota;

  const annualLeaveQuota =
    customPolicy && hasVal(employee?.annual_leave_quota)
      ? Math.round(toNum(employee!.annual_leave_quota, globalSettings.annualLeaveQuota, 0, 365))
      : globalSettings.annualLeaveQuota;

  const halfDayDeductionFactor =
    customPolicy && hasVal(employee?.half_day_deduction_factor)
      ? round2(toNum(employee!.half_day_deduction_factor, globalSettings.halfDayDeductionFactor, 0, 1))
      : globalSettings.halfDayDeductionFactor;

  const defaultBonus =
    customPolicy && hasVal(employee?.default_bonus)
      ? round2(toNum(employee!.default_bonus, globalSettings.bonusDefaultAmount, 0, 10_000_000))
      : globalSettings.bonusDefaultEnabled
        ? globalSettings.bonusDefaultAmount
        : 0;

  const defaultOtherDeduction =
    customPolicy && hasVal(employee?.default_other_deduction)
      ? round2(toNum(employee!.default_other_deduction, globalSettings.otherDeductionDefaultAmount, 0, 10_000_000))
      : globalSettings.otherDeductionDefaultAmount;

  return {
    ...baseSchedule,
    isPolicyCustom: customPolicy,
    weeklyHolidays,
    weeklyHolidayList: parseWeeklyHolidays(weeklyHolidays),
    workingDays,
    lateDeductionEnabled: globalSettings.lateDeductionEnabled,
    lateDeductionMode,
    lateRatePerMinute,
    lateRatePerHour,
    repeatedLateCount,
    repeatedLatePenaltyDays,
    overtimeEnabled: globalSettings.overtimeEnabled,
    overtimeNormalMultiplier,
    overtimeHolidayMultiplier,
    overtimeNormalRateOverride,
    overtimeHolidayRateOverride,
    overtimeRequireApproval: globalSettings.overtimeRequireApproval,
    casualLeaveQuota,
    sickLeaveQuota,
    annualLeaveQuota,
    paidLeaveDeductsSalary: globalSettings.paidLeaveDeductsSalary,
    unpaidLeaveDeductsDaily: globalSettings.unpaidLeaveDeductsDaily,
    halfDayDeductionFactor,
    halfDayHoursThreshold: globalSettings.halfDayHoursThreshold,
    defaultBonus,
    defaultOtherDeduction,
    advanceSalaryEnabled: globalSettings.advanceSalaryEnabled,
    advanceMaxPercent: globalSettings.advanceMaxPercent,
    advanceAutoDeduct: globalSettings.advanceAutoDeduct,
    salaryRequireApproval: globalSettings.salaryRequireApproval,
  };
}

export interface ComputedBaseRates {
  salaryType: 'Monthly' | 'Daily' | 'Hourly' | 'Contract';
  dailySalary: number;
  hourlyRate: number;
  perMinuteRate: number;
  normalOtRate: number;
  holidayOtRate: number;
}

export function computeBaseRates(
  salaryTypeInput: string | undefined,
  baseRate: number,
  policy: Pick<
    ResolvedEmployeePolicy,
    | 'workingDays'
    | 'standardHours'
    | 'overtimeNormalMultiplier'
    | 'overtimeHolidayMultiplier'
    | 'overtimeNormalRateOverride'
    | 'overtimeHolidayRateOverride'
  >
): ComputedBaseRates {
  const salaryType: ComputedBaseRates['salaryType'] =
    salaryTypeInput === 'Daily' || salaryTypeInput === 'Hourly' || salaryTypeInput === 'Contract'
      ? salaryTypeInput
      : 'Monthly';
  const cleanRate = Math.max(0, Number(baseRate) || 0);
  const wd = Math.max(1, Math.min(31, Math.round(policy.workingDays || 26)));
  const sh = Math.max(1, Math.min(24, Number(policy.standardHours) || 8));

  let dailySalary = 0;
  let hourlyRate = 0;

  if (salaryType === 'Hourly') {
    hourlyRate = round2(cleanRate);
    dailySalary = round2(hourlyRate * sh);
  } else if (salaryType === 'Daily') {
    dailySalary = round2(cleanRate);
    hourlyRate = round2(dailySalary / sh);
  } else {
    dailySalary = round2(cleanRate / wd);
    hourlyRate = round2(dailySalary / sh);
  }

  const perMinuteRate = round4(hourlyRate / 60);
  const normalOtRate =
    policy.overtimeNormalRateOverride > 0
      ? round2(policy.overtimeNormalRateOverride)
      : round2(hourlyRate * policy.overtimeNormalMultiplier);
  const holidayOtRate =
    policy.overtimeHolidayRateOverride > 0
      ? round2(policy.overtimeHolidayRateOverride)
      : round2(hourlyRate * policy.overtimeHolidayMultiplier);

  return {
    salaryType,
    dailySalary,
    hourlyRate,
    perMinuteRate,
    normalOtRate,
    holidayOtRate,
  };
}

export function computeLateDeductionByPolicy(params: {
  lateMinutes: number;
  lateDays: number;
  dailySalary: number;
  hourlyRate: number;
  policy: Pick<
    ResolvedEmployeePolicy,
    | 'lateDeductionEnabled'
    | 'lateDeductionMode'
    | 'lateRatePerMinute'
    | 'lateRatePerHour'
    | 'repeatedLateCount'
    | 'repeatedLatePenaltyDays'
  >;
}): { mode: LateDeductionMode; effectiveRatePerMinute: number; effectiveRatePerHour: number; deduction: number } {
  const { policy } = params;
  const lateMinutes = Math.max(0, Math.round(Number(params.lateMinutes) || 0));
  const lateDays = Math.max(0, Math.round(Number(params.lateDays) || 0));
  const effectiveRatePerHour =
    policy.lateRatePerHour > 0 ? round2(policy.lateRatePerHour) : round2(params.hourlyRate);
  const effectiveRatePerMinute =
    policy.lateRatePerMinute > 0 ? round4(policy.lateRatePerMinute) : round4(params.hourlyRate / 60);

  if (!policy.lateDeductionEnabled || policy.lateDeductionMode === 'none') {
    return { mode: 'none', effectiveRatePerMinute, effectiveRatePerHour, deduction: 0 };
  }

  if (policy.lateDeductionMode === 'per_hour') {
    const deduction = round2((lateMinutes / 60) * effectiveRatePerHour);
    return { mode: 'per_hour', effectiveRatePerMinute, effectiveRatePerHour, deduction };
  }

  if (policy.lateDeductionMode === 'repeated_late') {
    const threshold = Math.max(1, Math.round(policy.repeatedLateCount || 3));
    const penaltyCount = Math.floor(lateDays / threshold);
    const deduction = round2(penaltyCount * policy.repeatedLatePenaltyDays * params.dailySalary);
    return { mode: 'repeated_late', effectiveRatePerMinute, effectiveRatePerHour, deduction };
  }

  const deduction = round2(lateMinutes * effectiveRatePerMinute);
  return { mode: 'per_minute', effectiveRatePerMinute, effectiveRatePerHour, deduction };
}

export interface PolicySalaryInput {
  salaryType: 'Monthly' | 'Daily' | 'Hourly' | 'Contract';
  baseSalary: number;
  policy: ResolvedEmployeePolicy;
  presentDays: number;
  absentDays: number;
  halfDays: number;
  paidLeaveDays: number;
  unpaidLeaveDays: number;
  holidayDays: number;
  totalWorkMinutes?: number;
  lateDays: number;
  lateMinutes: number;
  lateDeductionOverride?: number | null;
  normalOtHours: number;
  normalOtRateOverride?: number | null;
  holidayOtHours: number;
  holidayOtRateOverride?: number | null;
  otAmountOverride?: number | null;
  leaveDeductionOverride?: number | null;
  bonus: number;
  otherAllowances: number;
  advanceAmount: number;
  otherDeductions: number;
  legacyDeductions?: number;
  manualAdjustment: number;
  paidAmount: number;
}

export interface PolicySalaryResult {
  rates: ComputedBaseRates;
  earnedBase: number;
  lateDeductionMode: LateDeductionMode;
  lateDeductionRate: number;
  autoLateDeduction: number;
  lateDeduction: number;
  normalOtHours: number;
  normalOtRate: number;
  normalOtAmount: number;
  holidayOtHours: number;
  holidayOtRate: number;
  holidayOtAmount: number;
  totalOtHours: number;
  totalOtAmount: number;
  autoLeaveDeduction: number;
  leaveDeduction: number;
  absentHalfDeduction: number;
  totalDeductions: number;
  netSalary: number;
  remainingSalary: number;
  status: 'Paid' | 'Partially Paid' | 'Pending';
  policySnapshot: Record<string, unknown>;
}

/**
 * Computes complete policy-driven salary:
 * Net Salary = Basic/Earned + Overtime + Bonuses + Other Allowances
 *            - Unpaid Leave Deduction - Absent/Half-Day Deduction
 *            - Late Deduction - Advance Salary - Other Deductions (+ Manual Adjustment)
 */
export function computePolicySalary(input: PolicySalaryInput): PolicySalaryResult {
  const { policy } = input;
  const rates = computeBaseRates(input.salaryType, input.baseSalary, policy);
  const sh = Math.max(1, Number(policy.standardHours) || 8);

  const presentDays = Math.max(0, Number(input.presentDays) || 0);
  const absentDays = Math.max(0, Number(input.absentDays) || 0);
  const halfDays = Math.max(0, Number(input.halfDays) || 0);
  const paidLeaveDays = Math.max(0, Number(input.paidLeaveDays) || 0);
  const unpaidLeaveDays = Math.max(0, Number(input.unpaidLeaveDays) || 0);
  const holidayDays = Math.max(0, Number(input.holidayDays) || 0);
  const halfFactor = Math.max(0, Math.min(1, Number(policy.halfDayDeductionFactor ?? 0.5)));

  // Effective base earned before late/OT/bonuses/advances
  let earnedBase = Math.max(0, Number(input.baseSalary) || 0);
  let absentHalfDeduction = 0;
  let autoLeaveDeduction = 0;

  if (rates.salaryType === 'Hourly') {
    const regularWorkHours = Math.max(0, (Number(input.totalWorkMinutes) || 0) / 60);
    const paidLeaveHours = (paidLeaveDays + holidayDays) * sh;
    earnedBase = round2((regularWorkHours + paidLeaveHours) * rates.hourlyRate);
    absentHalfDeduction = 0;
    autoLeaveDeduction = 0;
  } else if (rates.salaryType === 'Daily') {
    const effectivePaidDays = presentDays + paidLeaveDays + holidayDays + halfDays * (1 - halfFactor);
    earnedBase = round2(effectivePaidDays * rates.dailySalary);
    absentHalfDeduction = 0;
    autoLeaveDeduction = 0;
  } else {
    // Monthly / Contract
    absentHalfDeduction = round2((absentDays + halfDays * halfFactor) * rates.dailySalary);
    autoLeaveDeduction = policy.unpaidLeaveDeductsDaily
      ? round2(unpaidLeaveDays * rates.dailySalary)
      : 0;
  }

  const leaveDeduction =
    input.leaveDeductionOverride !== null && input.leaveDeductionOverride !== undefined
      ? Math.max(0, round2(input.leaveDeductionOverride))
      : autoLeaveDeduction;

  const lateInfo = computeLateDeductionByPolicy({
    lateMinutes: input.lateMinutes,
    lateDays: input.lateDays,
    dailySalary: rates.dailySalary,
    hourlyRate: rates.hourlyRate,
    policy,
  });
  const lateDeduction =
    input.lateDeductionOverride !== null && input.lateDeductionOverride !== undefined
      ? Math.max(0, round2(input.lateDeductionOverride))
      : lateInfo.deduction;

  const normalOtHours = Math.max(0, round2(input.normalOtHours));
  const holidayOtHours = Math.max(0, round2(input.holidayOtHours));
  const normalOtRate =
    input.normalOtRateOverride !== null && input.normalOtRateOverride !== undefined && input.normalOtRateOverride >= 0
      ? round2(input.normalOtRateOverride)
      : rates.normalOtRate;
  const holidayOtRate =
    input.holidayOtRateOverride !== null && input.holidayOtRateOverride !== undefined && input.holidayOtRateOverride >= 0
      ? round2(input.holidayOtRateOverride)
      : rates.holidayOtRate;

  const normalOtAmount = policy.overtimeEnabled ? round2(normalOtHours * normalOtRate) : 0;
  const holidayOtAmount = policy.overtimeEnabled ? round2(holidayOtHours * holidayOtRate) : 0;
  const totalOtHours = round2(normalOtHours + holidayOtHours);
  const totalOtAmount =
    input.otAmountOverride !== null && input.otAmountOverride !== undefined
      ? Math.max(0, round2(input.otAmountOverride))
      : round2(normalOtAmount + holidayOtAmount);

  const bonus = Math.max(0, round2(input.bonus));
  const otherAllowances = Math.max(0, round2(input.otherAllowances));
  const advanceAmount = Math.max(0, round2(input.advanceAmount));
  const otherDeductions = Math.max(0, round2(input.otherDeductions));
  const legacyDeductions = Math.max(0, round2(input.legacyDeductions || 0));
  const manualAdjustment = Number.isFinite(input.manualAdjustment) ? round2(input.manualAdjustment) : 0;
  const paidAmount = Math.max(0, round2(input.paidAmount));

  const totalDeductions = round2(
    absentHalfDeduction + leaveDeduction + lateDeduction + advanceAmount + otherDeductions + legacyDeductions
  );

  const netSalary = Math.max(
    0,
    round2(earnedBase + totalOtAmount + bonus + otherAllowances + manualAdjustment - totalDeductions)
  );

  const remainingSalary = Math.max(0, round2(netSalary - paidAmount));
  let status: 'Paid' | 'Partially Paid' | 'Pending' = 'Pending';
  if (netSalary <= 0 || paidAmount >= netSalary - 0.005) {
    status = 'Paid';
  } else if (paidAmount > 0) {
    status = 'Partially Paid';
  }

  const policySnapshot: Record<string, unknown> = {
    captured_at: new Date().toISOString(),
    salary_type: rates.salaryType,
    working_days: policy.workingDays,
    standard_hours: policy.standardHours,
    office_start: policy.officeStart,
    office_end: policy.officeEnd,
    grace_minutes: policy.graceMinutes,
    weekly_holidays: policy.weeklyHolidays,
    late_deduction_mode: lateInfo.mode,
    late_rate_per_minute: lateInfo.effectiveRatePerMinute,
    late_rate_per_hour: lateInfo.effectiveRatePerHour,
    repeated_late_count: policy.repeatedLateCount,
    repeated_late_penalty_days: policy.repeatedLatePenaltyDays,
    overtime_normal_multiplier: policy.overtimeNormalMultiplier,
    overtime_holiday_multiplier: policy.overtimeHolidayMultiplier,
    normal_ot_rate: normalOtRate,
    holiday_ot_rate: holidayOtRate,
    half_day_deduction_factor: halfFactor,
    daily_salary: rates.dailySalary,
    hourly_rate: rates.hourlyRate,
    is_custom_policy: policy.isPolicyCustom,
  };

  return {
    rates,
    earnedBase,
    lateDeductionMode: lateInfo.mode,
    lateDeductionRate: lateInfo.mode === 'per_hour' ? lateInfo.effectiveRatePerHour : lateInfo.effectiveRatePerMinute,
    autoLateDeduction: lateInfo.deduction,
    lateDeduction,
    normalOtHours,
    normalOtRate,
    normalOtAmount,
    holidayOtHours,
    holidayOtRate,
    holidayOtAmount,
    totalOtHours,
    totalOtAmount,
    autoLeaveDeduction,
    leaveDeduction,
    absentHalfDeduction,
    totalDeductions,
    netSalary,
    remainingSalary,
    status,
    policySnapshot,
  };
}
