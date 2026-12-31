// server.ts
import dotenv from "dotenv";
import fs3 from "node:fs";
import path4 from "node:path";
import express from "express";

// server/db.ts
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

// src/lib/attendanceMath.ts
var MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December"
];
function round2(val) {
  return Math.round((Number.isFinite(val) ? val : 0) * 100) / 100;
}
function toMonthKey(input) {
  if (!input) {
    const now = /* @__PURE__ */ new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  }
  if (typeof input === "string") {
    const match = input.trim().match(/^(\d{4})-(\d{2})/);
    if (match) return `${match[1]}-${match[2]}`;
    return toMonthKey(new Date(input));
  }
  return `${input.getFullYear()}-${String(input.getMonth() + 1).padStart(2, "0")}`;
}
function isValidMonthKey(monthKey) {
  const m = String(monthKey || "").trim().match(/^(\d{4})-(\d{2})$/);
  if (!m) return false;
  const month = Number(m[2]);
  return month >= 1 && month <= 12;
}
function monthKeyToLabel(monthKey) {
  if (!isValidMonthKey(monthKey)) return monthKey;
  const [yStr, mStr] = monthKey.split("-");
  const idx = parseInt(mStr, 10) - 1;
  return `${MONTH_NAMES[idx]} ${yStr}`;
}
function monthLabelToKey(label) {
  const raw = String(label || "").trim();
  if (isValidMonthKey(raw)) return raw;
  const parts = raw.split(/\s+/);
  if (parts.length === 2) {
    const mIdx = MONTH_NAMES.findIndex((n) => n.toLowerCase().startsWith(parts[0].toLowerCase().slice(0, 3)));
    const yr = parseInt(parts[1], 10);
    if (mIdx >= 0 && yr >= 2e3 && yr <= 2100) {
      return `${yr}-${String(mIdx + 1).padStart(2, "0")}`;
    }
  }
  return "";
}
function getDaysInMonth(monthKey) {
  if (!isValidMonthKey(monthKey)) return 30;
  const [y, m] = monthKey.split("-").map(Number);
  return new Date(y, m, 0).getDate();
}
function getMonthDateBounds(monthKey) {
  const key = isValidMonthKey(monthKey) ? monthKey : toMonthKey();
  const daysInMonth = getDaysInMonth(key);
  return {
    from: `${key}-01`,
    to: `${key}-${String(daysInMonth).padStart(2, "0")}`,
    daysInMonth
  };
}
function shiftIsoDate(isoDate, deltaDays) {
  const d = /* @__PURE__ */ new Date(`${isoDate.slice(0, 10)}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}
function summarizeAttendanceRecords(records, monthKey) {
  const key = isValidMonthKey(monthKey) ? monthKey : toMonthKey();
  const daysInMonth = getDaysInMonth(key);
  const byDate = /* @__PURE__ */ new Map();
  for (const r of records) {
    const d = String(r.attendance_date || "").slice(0, 10);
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
      case "Present":
        presentDays += 1;
        break;
      case "Absent":
        absentDays += 1;
        break;
      case "Half Day":
        halfDays += 1;
        break;
      case "Leave":
        if (r.leave_type === "Unpaid") unpaidLeaveDays += 1;
        else paidLeaveDays += 1;
        break;
      case "Holiday":
        holidayDays += 1;
        break;
      default:
        break;
    }
    const workM = Math.max(0, Number(r.work_minutes) || 0);
    if (workM > 0) {
      totalWorkMinutes += workM;
    } else if ((r.status === "Present" || r.status === "Half Day") && r.check_in && r.check_out) {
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
  const attendanceRate = workingMarked > 0 ? round2((presentDays + paidLeaveDays + halfDays * 0.5) / workingMarked * 100) : 0;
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
    overtimeDays
  };
}
function calculateAttendanceSalary(input) {
  const normalizedType = input.salaryType === "Daily" ? "Daily" : input.salaryType === "Contract" ? "Contract" : "Monthly";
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
  if (normalizedType === "Daily") {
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
  let status = "Pending";
  if (netPayable <= 0 || paidAmount >= netPayable - 5e-3) {
    status = "Paid";
  } else if (paidAmount > 0) {
    status = "Partially Paid";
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
    status
  };
}
var DEFAULT_ATTENDANCE_SETTINGS = {
  officeStart: "09:00",
  officeEnd: "17:00",
  breakMinutes: 0,
  graceMinutes: 15,
  standardHours: 8
};
function parseTimeToMinutes(timeStr) {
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
function isValidTimeHHMM(value) {
  return parseTimeToMinutes(value) !== null;
}
function getCurrentTimeHHMM(now = /* @__PURE__ */ new Date()) {
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
}
function extractAttendanceSettings(settings) {
  const rawStart = String(settings?.attendance_office_start || "").trim();
  const rawEnd = String(settings?.attendance_office_end || "").trim();
  const rawBreak = Number(settings?.attendance_break_minutes);
  const rawGrace = Number(settings?.attendance_grace_minutes);
  const rawStd = Number(settings?.attendance_standard_hours);
  return {
    officeStart: isValidTimeHHMM(rawStart) ? rawStart : DEFAULT_ATTENDANCE_SETTINGS.officeStart,
    officeEnd: isValidTimeHHMM(rawEnd) ? rawEnd : DEFAULT_ATTENDANCE_SETTINGS.officeEnd,
    breakMinutes: Number.isFinite(rawBreak) && rawBreak >= 0 && rawBreak <= 480 ? Math.round(rawBreak) : DEFAULT_ATTENDANCE_SETTINGS.breakMinutes,
    graceMinutes: Number.isFinite(rawGrace) && rawGrace >= 0 && rawGrace <= 240 ? Math.round(rawGrace) : DEFAULT_ATTENDANCE_SETTINGS.graceMinutes,
    standardHours: Number.isFinite(rawStd) && rawStd >= 1 && rawStd <= 24 ? round2(rawStd) : DEFAULT_ATTENDANCE_SETTINGS.standardHours
  };
}
function resolveEmployeeDutySchedule(employee, defaults = DEFAULT_ATTENDANCE_SETTINGS) {
  const customEnabled = Number(employee?.custom_schedule_enabled) === 1 || employee?.custom_schedule_enabled === true;
  if (!customEnabled) {
    return { ...defaults, isCustom: false };
  }
  const officeStart = employee?.shift_start_time && isValidTimeHHMM(employee.shift_start_time) ? employee.shift_start_time : defaults.officeStart;
  const officeEnd = employee?.shift_end_time && isValidTimeHHMM(employee.shift_end_time) ? employee.shift_end_time : defaults.officeEnd;
  const breakMinutes = employee?.break_duration_minutes !== null && employee?.break_duration_minutes !== void 0 && Number.isFinite(Number(employee.break_duration_minutes)) && Number(employee.break_duration_minutes) >= 0 ? Math.round(Number(employee.break_duration_minutes)) : defaults.breakMinutes;
  const graceMinutes = employee?.grace_period_minutes !== null && employee?.grace_period_minutes !== void 0 && Number.isFinite(Number(employee.grace_period_minutes)) && Number(employee.grace_period_minutes) >= 0 ? Math.round(Number(employee.grace_period_minutes)) : defaults.graceMinutes;
  const standardHours = employee?.standard_working_hours !== null && employee?.standard_working_hours !== void 0 && Number.isFinite(Number(employee.standard_working_hours)) && Number(employee.standard_working_hours) >= 1 ? round2(Number(employee.standard_working_hours)) : defaults.standardHours;
  return {
    officeStart,
    officeEnd,
    breakMinutes,
    graceMinutes,
    standardHours,
    isCustom: true
  };
}
function calculateDailyAttendanceMetrics(params) {
  const { schedule } = params;
  const status = params.currentStatus || "Present";
  const startMins = parseTimeToMinutes(schedule.officeStart) ?? 540;
  const endMins = parseTimeToMinutes(schedule.officeEnd) ?? 1020;
  const graceMins = Math.max(0, Math.round(Number(schedule.graceMinutes) || 0));
  const configuredBreak = Math.max(0, Math.round(Number(schedule.breakMinutes) || 0));
  const standardMins = Math.max(60, Math.round((Number(schedule.standardHours) || 8) * 60));
  if (status === "Absent" || status === "Leave" || status === "Holiday") {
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
      suggestedStatus: status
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
  let suggestedStatus = "Present";
  if (inMins !== null && outMins !== null && outMins > inMins) {
    suggestedStatus = workMinutes < Math.round(standardMins * 0.6) ? "Half Day" : "Present";
  } else if (status === "Half Day") {
    suggestedStatus = "Half Day";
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
    suggestedStatus
  };
}

// src/lib/payrollPolicy.ts
var WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday"
];
function round22(n) {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}
function round4(n) {
  return Math.round((Number.isFinite(n) ? n : 0) * 1e4) / 1e4;
}
function toBool(v, fallback) {
  if (v === void 0 || v === null || v === "") return fallback;
  return String(v) === "1" || String(v).toLowerCase() === "true";
}
function toNum(v, fallback, min, max) {
  if (v === void 0 || v === null || v === "") return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
function toLateMode(v, fallback) {
  if (v === "per_minute" || v === "per_hour" || v === "repeated_late" || v === "none") return v;
  return fallback;
}
function extractGlobalPayrollSettings(settings) {
  const att = extractAttendanceSettings(settings);
  const rawType = String(settings?.salary_default_type || "Monthly");
  const salaryDefaultType = rawType === "Daily" || rawType === "Hourly" || rawType === "Contract" ? rawType : "Monthly";
  const rawHolidays = String(settings?.attendance_weekly_holidays ?? "Sunday").trim();
  const hasExplicitOtDivisor = settings?.overtime_divisor !== void 0 && settings?.overtime_divisor !== "";
  const hasExplicitLegacyMult = settings?.overtime_normal_multiplier !== void 0 && settings?.overtime_normal_multiplier !== "";
  const overtimeDivisor = hasExplicitOtDivisor ? round22(toNum(settings?.overtime_divisor, 6, 0, 24)) : hasExplicitLegacyMult ? 0 : 6;
  const lateDeductionDivisor = round22(toNum(settings?.late_deduction_divisor, 8, 0, 24));
  const leaveDeductionDays = round22(toNum(settings?.leave_deduction_days, 1, 0, 5));
  return {
    ...att,
    salaryDefaultType,
    workingDays: Math.round(toNum(settings?.salary_working_days, 30, 1, 31)),
    overtimeDivisor,
    lateDeductionDivisor,
    leaveDeductionDays,
    weeklyHolidays: rawHolidays,
    lateDeductionEnabled: toBool(settings?.late_deduction_enabled, true),
    lateDeductionMode: toLateMode(settings?.late_deduction_mode, "per_hour"),
    lateRatePerMinute: round4(toNum(settings?.late_rate_per_minute, 0, 0, 1e5)),
    lateRatePerHour: round22(toNum(settings?.late_rate_per_hour, 0, 0, 1e6)),
    repeatedLateCount: Math.round(toNum(settings?.repeated_late_count, 3, 1, 31)),
    repeatedLatePenaltyDays: round22(toNum(settings?.repeated_late_penalty_days, 0.5, 0, 10)),
    overtimeEnabled: toBool(settings?.overtime_enabled, true),
    overtimeNormalMultiplier: round22(toNum(settings?.overtime_normal_multiplier, 1, 0, 10)),
    overtimeHolidayMultiplier: round22(toNum(settings?.overtime_holiday_multiplier, 1, 0, 10)),
    overtimeNormalRateOverride: round22(toNum(settings?.overtime_normal_rate_override, 0, 0, 1e6)),
    overtimeHolidayRateOverride: round22(toNum(settings?.overtime_holiday_rate_override, 0, 0, 1e6)),
    overtimeRequireApproval: toBool(settings?.overtime_require_approval, false),
    casualLeaveQuota: Math.round(toNum(settings?.leave_casual_annual_quota, 10, 0, 365)),
    sickLeaveQuota: Math.round(toNum(settings?.leave_sick_annual_quota, 8, 0, 365)),
    annualLeaveQuota: Math.round(toNum(settings?.leave_annual_quota, 14, 0, 365)),
    paidLeaveDeductsSalary: toBool(settings?.leave_paid_deducts_salary, false),
    unpaidLeaveDeductsDaily: toBool(settings?.leave_unpaid_deducts_daily, true),
    halfDayDeductionFactor: round22(toNum(settings?.half_day_deduction_factor, 0.5, 0, 1)),
    halfDayHoursThreshold: round22(toNum(settings?.half_day_hours_threshold, 0.6, 0.1, 0.95)),
    bonusDefaultEnabled: toBool(settings?.bonus_default_enabled, true),
    bonusDefaultAmount: round22(toNum(settings?.bonus_default_amount, 0, 0, 1e7)),
    bonusDefaultLabel: String(settings?.bonus_default_label || "Performance Bonus").trim(),
    advanceSalaryEnabled: toBool(settings?.advance_salary_enabled, true),
    advanceMaxPercent: round22(toNum(settings?.advance_max_percent, 50, 0, 100)),
    advanceAutoDeduct: toBool(settings?.advance_auto_deduct, true),
    otherDeductionDefaultLabel: String(settings?.other_deduction_default_label || "Other Authorized Deduction").trim(),
    otherDeductionDefaultAmount: round22(toNum(settings?.other_deduction_default_amount, 0, 0, 1e7)),
    salaryRequireApproval: toBool(settings?.salary_require_approval, true)
  };
}
function parseWeeklyHolidays(csv) {
  if (!csv) return [];
  const validSet = new Set(WEEKDAY_NAMES.map((d) => d.toLowerCase()));
  return csv.split(",").map((s) => s.trim()).filter((s) => validSet.has(s.toLowerCase())).map((s) => WEEKDAY_NAMES.find((d) => d.toLowerCase() === s.toLowerCase()) || s);
}
function isWeeklyHoliday(isoDate, weeklyHolidaysCsv) {
  const list = parseWeeklyHolidays(weeklyHolidaysCsv);
  if (list.length === 0) return false;
  const dt = /* @__PURE__ */ new Date(`${String(isoDate).slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return false;
  const name = WEEKDAY_NAMES[dt.getUTCDay()];
  return list.includes(name);
}
function resolveEmployeePolicy(employee, globalSettings = extractGlobalPayrollSettings({})) {
  const baseSchedule = resolveEmployeeDutySchedule(employee, {
    officeStart: globalSettings.officeStart || DEFAULT_ATTENDANCE_SETTINGS.officeStart,
    officeEnd: globalSettings.officeEnd || DEFAULT_ATTENDANCE_SETTINGS.officeEnd,
    breakMinutes: globalSettings.breakMinutes,
    graceMinutes: globalSettings.graceMinutes,
    standardHours: globalSettings.standardHours
  });
  const customPolicy = Number(employee?.custom_policy_enabled) === 1;
  const hasVal = (v) => v !== null && v !== void 0 && v !== "";
  const weeklyHolidays = customPolicy && hasVal(employee?.weekly_holidays) ? String(employee.weekly_holidays) : globalSettings.weeklyHolidays;
  const workingDays = customPolicy && hasVal(employee?.working_days_per_month) ? Math.round(toNum(employee.working_days_per_month, globalSettings.workingDays, 1, 31)) : globalSettings.workingDays;
  const overtimeDivisor = customPolicy && hasVal(employee?.overtime_divisor) ? round22(toNum(employee.overtime_divisor, globalSettings.overtimeDivisor, 0, 24)) : customPolicy && hasVal(employee?.overtime_normal_multiplier) ? 0 : globalSettings.overtimeDivisor;
  const lateDeductionDivisor = customPolicy && hasVal(employee?.late_deduction_divisor) ? round22(toNum(employee.late_deduction_divisor, globalSettings.lateDeductionDivisor, 0, 24)) : globalSettings.lateDeductionDivisor;
  const paidLeaveDeductsSalary = customPolicy && hasVal(employee?.paid_leave_deducts_salary) ? toBool(employee.paid_leave_deducts_salary, globalSettings.paidLeaveDeductsSalary) : globalSettings.paidLeaveDeductsSalary;
  const unpaidLeaveDeductsDaily = customPolicy && hasVal(employee?.unpaid_leave_deducts_daily) ? toBool(employee.unpaid_leave_deducts_daily, globalSettings.unpaidLeaveDeductsDaily) : globalSettings.unpaidLeaveDeductsDaily;
  const lateDeductionMode = customPolicy && hasVal(employee?.late_deduction_mode) ? toLateMode(employee.late_deduction_mode, globalSettings.lateDeductionMode) : globalSettings.lateDeductionMode;
  const lateRatePerMinute = customPolicy && hasVal(employee?.late_rate_per_minute) ? round4(toNum(employee.late_rate_per_minute, globalSettings.lateRatePerMinute, 0, 1e5)) : globalSettings.lateRatePerMinute;
  const lateRatePerHour = customPolicy && hasVal(employee?.late_rate_per_hour) ? round22(toNum(employee.late_rate_per_hour, globalSettings.lateRatePerHour, 0, 1e6)) : globalSettings.lateRatePerHour;
  const repeatedLateCount = customPolicy && hasVal(employee?.repeated_late_count) ? Math.round(toNum(employee.repeated_late_count, globalSettings.repeatedLateCount, 1, 31)) : globalSettings.repeatedLateCount;
  const repeatedLatePenaltyDays = customPolicy && hasVal(employee?.repeated_late_penalty_days) ? round22(toNum(employee.repeated_late_penalty_days, globalSettings.repeatedLatePenaltyDays, 0, 10)) : globalSettings.repeatedLatePenaltyDays;
  const overtimeNormalMultiplier = customPolicy && hasVal(employee?.overtime_normal_multiplier) ? round22(toNum(employee.overtime_normal_multiplier, globalSettings.overtimeNormalMultiplier, 0, 10)) : globalSettings.overtimeNormalMultiplier;
  const overtimeHolidayMultiplier = customPolicy && hasVal(employee?.overtime_holiday_multiplier) ? round22(toNum(employee.overtime_holiday_multiplier, globalSettings.overtimeHolidayMultiplier, 0, 10)) : globalSettings.overtimeHolidayMultiplier;
  const overtimeNormalRateOverride = customPolicy && hasVal(employee?.overtime_normal_rate) ? round22(toNum(employee.overtime_normal_rate, globalSettings.overtimeNormalRateOverride, 0, 1e6)) : globalSettings.overtimeNormalRateOverride;
  const overtimeHolidayRateOverride = customPolicy && hasVal(employee?.overtime_holiday_rate) ? round22(toNum(employee.overtime_holiday_rate, globalSettings.overtimeHolidayRateOverride, 0, 1e6)) : globalSettings.overtimeHolidayRateOverride;
  const casualLeaveQuota = customPolicy && hasVal(employee?.casual_leave_quota) ? Math.round(toNum(employee.casual_leave_quota, globalSettings.casualLeaveQuota, 0, 365)) : globalSettings.casualLeaveQuota;
  const sickLeaveQuota = customPolicy && hasVal(employee?.sick_leave_quota) ? Math.round(toNum(employee.sick_leave_quota, globalSettings.sickLeaveQuota, 0, 365)) : globalSettings.sickLeaveQuota;
  const annualLeaveQuota = customPolicy && hasVal(employee?.annual_leave_quota) ? Math.round(toNum(employee.annual_leave_quota, globalSettings.annualLeaveQuota, 0, 365)) : globalSettings.annualLeaveQuota;
  const halfDayDeductionFactor = customPolicy && hasVal(employee?.half_day_deduction_factor) ? round22(toNum(employee.half_day_deduction_factor, globalSettings.halfDayDeductionFactor, 0, 1)) : globalSettings.halfDayDeductionFactor;
  const defaultBonus = customPolicy && hasVal(employee?.default_bonus) ? round22(toNum(employee.default_bonus, globalSettings.bonusDefaultAmount, 0, 1e7)) : globalSettings.bonusDefaultEnabled ? globalSettings.bonusDefaultAmount : 0;
  const defaultOtherDeduction = customPolicy && hasVal(employee?.default_other_deduction) ? round22(toNum(employee.default_other_deduction, globalSettings.otherDeductionDefaultAmount, 0, 1e7)) : globalSettings.otherDeductionDefaultAmount;
  return {
    ...baseSchedule,
    isPolicyCustom: customPolicy,
    weeklyHolidays,
    weeklyHolidayList: parseWeeklyHolidays(weeklyHolidays),
    workingDays,
    overtimeDivisor,
    lateDeductionDivisor,
    leaveDeductionDays: globalSettings.leaveDeductionDays,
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
    paidLeaveDeductsSalary,
    unpaidLeaveDeductsDaily,
    halfDayDeductionFactor,
    halfDayHoursThreshold: globalSettings.halfDayHoursThreshold,
    defaultBonus,
    defaultOtherDeduction,
    advanceSalaryEnabled: globalSettings.advanceSalaryEnabled,
    advanceMaxPercent: globalSettings.advanceMaxPercent,
    advanceAutoDeduct: globalSettings.advanceAutoDeduct,
    salaryRequireApproval: globalSettings.salaryRequireApproval
  };
}
function computeBaseRates(salaryTypeInput, baseRate, policy) {
  const salaryType = salaryTypeInput === "Daily" || salaryTypeInput === "Hourly" || salaryTypeInput === "Contract" ? salaryTypeInput : "Monthly";
  const cleanRate = Math.max(0, Number(baseRate) || 0);
  const wd = Math.max(1, Math.min(31, Math.round(policy.workingDays || 30)));
  const sh = Math.max(1, Math.min(24, Number(policy.standardHours) || 8));
  const otDiv = policy.overtimeDivisor !== void 0 && Number.isFinite(Number(policy.overtimeDivisor)) ? Math.max(0, Math.min(24, Number(policy.overtimeDivisor))) : 0;
  const lateDiv = policy.lateDeductionDivisor !== void 0 && Number.isFinite(Number(policy.lateDeductionDivisor)) && Number(policy.lateDeductionDivisor) > 0 ? Math.max(0.5, Math.min(24, Number(policy.lateDeductionDivisor))) : sh;
  let exactDailySalary = 0;
  let exactWorkHourlyRate = 0;
  if (salaryType === "Hourly") {
    exactWorkHourlyRate = cleanRate;
    exactDailySalary = exactWorkHourlyRate * sh;
  } else if (salaryType === "Daily") {
    exactDailySalary = cleanRate;
    exactWorkHourlyRate = exactDailySalary / sh;
  } else {
    exactDailySalary = cleanRate / wd;
    exactWorkHourlyRate = exactDailySalary / sh;
  }
  const exactLateHourlyRate = salaryType === "Hourly" ? exactWorkHourlyRate : exactDailySalary / lateDiv;
  const exactNormalOtRate = policy.overtimeNormalRateOverride > 0 ? policy.overtimeNormalRateOverride : otDiv > 0 ? exactDailySalary / otDiv : exactWorkHourlyRate * policy.overtimeNormalMultiplier;
  const exactHolidayOtRate = policy.overtimeHolidayRateOverride > 0 ? policy.overtimeHolidayRateOverride : otDiv > 0 ? exactDailySalary / otDiv * Math.max(1, policy.overtimeHolidayMultiplier || 1) : exactWorkHourlyRate * policy.overtimeHolidayMultiplier;
  const dailySalary = round22(exactDailySalary);
  const hourlyRate = round22(exactLateHourlyRate);
  const perMinuteRate = round4(exactLateHourlyRate / 60);
  const normalOtRate = round22(exactNormalOtRate);
  const holidayOtRate = round22(exactHolidayOtRate);
  return {
    salaryType,
    salaryDivisor: wd,
    overtimeDivisor: otDiv,
    lateDeductionDivisor: lateDiv,
    dailySalary,
    exactDailySalary,
    hourlyRate,
    exactHourlyRate: exactLateHourlyRate,
    perMinuteRate,
    normalOtRate,
    exactNormalOtRate,
    holidayOtRate,
    exactHolidayOtRate
  };
}
function computeLateDeductionByPolicy(params) {
  const { policy } = params;
  const lateMinutes = Math.max(0, Math.round(Number(params.lateMinutes) || 0));
  const lateDays = Math.max(0, Math.round(Number(params.lateDays) || 0));
  const rawHourly = policy.lateRatePerHour > 0 ? policy.lateRatePerHour : params.exactHourlyRate && params.exactHourlyRate > 0 ? params.exactHourlyRate : params.hourlyRate;
  const effectiveRatePerHour = round22(rawHourly);
  const effectiveRatePerMinute = policy.lateRatePerMinute > 0 ? round4(policy.lateRatePerMinute) : round4(rawHourly / 60);
  if (!policy.lateDeductionEnabled || policy.lateDeductionMode === "none") {
    return { mode: "none", effectiveRatePerMinute, effectiveRatePerHour, deduction: 0 };
  }
  if (policy.lateDeductionMode === "per_hour") {
    const deduction2 = round22(lateMinutes / 60 * rawHourly);
    return { mode: "per_hour", effectiveRatePerMinute, effectiveRatePerHour, deduction: deduction2 };
  }
  if (policy.lateDeductionMode === "repeated_late") {
    const threshold = Math.max(1, Math.round(policy.repeatedLateCount || 3));
    const penaltyCount = Math.floor(lateDays / threshold);
    const deduction2 = round22(penaltyCount * policy.repeatedLatePenaltyDays * params.dailySalary);
    return { mode: "repeated_late", effectiveRatePerMinute, effectiveRatePerHour, deduction: deduction2 };
  }
  const deduction = policy.lateRatePerMinute > 0 ? round22(lateMinutes * policy.lateRatePerMinute) : round22(lateMinutes / 60 * rawHourly);
  return { mode: "per_minute", effectiveRatePerMinute, effectiveRatePerHour, deduction };
}
function computePolicySalary(input) {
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
  let earnedBase = Math.max(0, Number(input.baseSalary) || 0);
  let absentHalfDeduction = 0;
  let autoLeaveDeduction = 0;
  const leaveDayFactor = Math.max(0, Number(policy.leaveDeductionDays ?? 1));
  if (rates.salaryType === "Hourly") {
    const regularWorkHours = Math.max(0, (Number(input.totalWorkMinutes) || 0) / 60);
    const paidLeaveHours = (paidLeaveDays + holidayDays) * sh;
    earnedBase = round22((regularWorkHours + paidLeaveHours) * rates.hourlyRate);
    absentHalfDeduction = 0;
    autoLeaveDeduction = 0;
  } else if (rates.salaryType === "Daily") {
    const effectivePaidDays = presentDays + paidLeaveDays + holidayDays + halfDays * (1 - halfFactor);
    earnedBase = round22(effectivePaidDays * rates.dailySalary);
    absentHalfDeduction = 0;
    autoLeaveDeduction = 0;
  } else {
    absentHalfDeduction = round22((absentDays + halfDays * halfFactor) * leaveDayFactor * rates.dailySalary);
    const paidLeaveDed = policy.paidLeaveDeductsSalary ? paidLeaveDays * leaveDayFactor * rates.dailySalary : 0;
    const unpaidLeaveDed = policy.unpaidLeaveDeductsDaily ? unpaidLeaveDays * leaveDayFactor * rates.dailySalary : 0;
    autoLeaveDeduction = round22(paidLeaveDed + unpaidLeaveDed);
  }
  const leaveDeduction = input.leaveDeductionOverride !== null && input.leaveDeductionOverride !== void 0 ? Math.max(0, round22(input.leaveDeductionOverride)) : autoLeaveDeduction;
  const lateInfo = computeLateDeductionByPolicy({
    lateMinutes: input.lateMinutes,
    lateDays: input.lateDays,
    dailySalary: rates.dailySalary,
    hourlyRate: rates.hourlyRate,
    policy
  });
  const lateDeduction = input.lateDeductionOverride !== null && input.lateDeductionOverride !== void 0 ? Math.max(0, round22(input.lateDeductionOverride)) : lateInfo.deduction;
  const normalOtHours = Math.max(0, round22(input.normalOtHours));
  const holidayOtHours = Math.max(0, round22(input.holidayOtHours));
  const hasNormalRateOverride = input.normalOtRateOverride !== null && input.normalOtRateOverride !== void 0 && input.normalOtRateOverride > 0;
  const hasHolidayRateOverride = input.holidayOtRateOverride !== null && input.holidayOtRateOverride !== void 0 && input.holidayOtRateOverride > 0;
  const normalOtRate = hasNormalRateOverride ? round22(input.normalOtRateOverride) : rates.normalOtRate;
  const holidayOtRate = hasHolidayRateOverride ? round22(input.holidayOtRateOverride) : rates.holidayOtRate;
  const normalOtAmount = policy.overtimeEnabled ? round22(normalOtHours * normalOtRate) : 0;
  const holidayOtAmount = policy.overtimeEnabled ? round22(holidayOtHours * holidayOtRate) : 0;
  const totalOtHours = round22(normalOtHours + holidayOtHours);
  const totalOtAmount = input.otAmountOverride !== null && input.otAmountOverride !== void 0 ? Math.max(0, round22(input.otAmountOverride)) : round22(normalOtAmount + holidayOtAmount);
  const bonus = Math.max(0, round22(input.bonus));
  const otherAllowances = Math.max(0, round22(input.otherAllowances));
  const advanceAmount = Math.max(0, round22(input.advanceAmount));
  const loanDeduction = Math.max(0, round22(input.loanDeduction || 0));
  const otherDeductions = Math.max(0, round22(input.otherDeductions));
  const legacyDeductions = Math.max(0, round22(input.legacyDeductions || 0));
  const manualAdjustment = Number.isFinite(input.manualAdjustment) ? round22(input.manualAdjustment) : 0;
  const paidAmount = Math.max(0, round22(input.paidAmount));
  const totalDeductions = round22(
    absentHalfDeduction + leaveDeduction + lateDeduction + advanceAmount + loanDeduction + otherDeductions + legacyDeductions
  );
  const netSalary = Math.max(
    0,
    round22(earnedBase + totalOtAmount + bonus + otherAllowances + manualAdjustment - totalDeductions)
  );
  const remainingSalary = Math.max(0, round22(netSalary - paidAmount));
  let status = "Pending";
  if (netSalary <= 0 || paidAmount >= netSalary - 5e-3) {
    status = "Paid";
  } else if (paidAmount > 0) {
    status = "Partially Paid";
  }
  const policySnapshot = {
    captured_at: (/* @__PURE__ */ new Date()).toISOString(),
    salary_type: rates.salaryType,
    working_days: policy.workingDays,
    salary_divisor: rates.salaryDivisor,
    overtime_divisor: rates.overtimeDivisor,
    late_deduction_divisor: rates.lateDeductionDivisor,
    leave_deduction_days: leaveDayFactor,
    standard_hours: policy.standardHours,
    office_start: policy.officeStart,
    office_end: policy.officeEnd,
    grace_minutes: policy.graceMinutes,
    weekly_holidays: policy.weeklyHolidays,
    late_deduction_mode: lateInfo.mode,
    late_rate_per_minute: lateInfo.effectiveRatePerMinute,
    late_rate_per_hour: lateInfo.effectiveRatePerHour,
    late_hourly_rate: lateInfo.effectiveRatePerHour,
    repeated_late_count: policy.repeatedLateCount,
    repeated_late_penalty_days: policy.repeatedLatePenaltyDays,
    overtime_normal_multiplier: policy.overtimeNormalMultiplier,
    overtime_holiday_multiplier: policy.overtimeHolidayMultiplier,
    overtime_hourly_rate: normalOtRate,
    normal_ot_rate: normalOtRate,
    holiday_ot_rate: holidayOtRate,
    paid_leave_deducts_salary: policy.paidLeaveDeductsSalary,
    unpaid_leave_deducts_daily: policy.unpaidLeaveDeductsDaily,
    half_day_deduction_factor: halfFactor,
    daily_salary: rates.dailySalary,
    hourly_rate: rates.hourlyRate,
    is_custom_policy: policy.isPolicyCustom
  };
  return {
    rates,
    earnedBase,
    lateDeductionMode: lateInfo.mode,
    lateDeductionRate: lateInfo.mode === "per_hour" ? lateInfo.effectiveRatePerHour : lateInfo.effectiveRatePerMinute,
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
    loanDeduction,
    totalDeductions,
    netSalary,
    remainingSalary,
    status,
    policySnapshot
  };
}

// server/db.ts
function resolveDefaultDbPath() {
  const envDbPath = process.env.DB_PATH?.trim();
  if (envDbPath) {
    if (envDbPath === ":memory:" || /\.(db|sqlite|sqlite3)$/i.test(envDbPath)) {
      return envDbPath === ":memory:" ? envDbPath : path.resolve(process.cwd(), envDbPath);
    }
    console.warn(`[db] Ignoring invalid DB_PATH="${envDbPath}" (expected a .db/.sqlite/.sqlite3 path). Using default database.`);
  }
  const rootDb = path.resolve(process.cwd(), "database.db");
  if (fs.existsSync(rootDb)) {
    return rootDb;
  }
  return path.resolve(process.cwd(), "data/usprintings.sqlite");
}
var DB_PATH = resolveDefaultDbPath();
var BACKUP_DIR = path.resolve(path.dirname(DB_PATH), "backups");
var dbInstance = null;
function getDb() {
  if (dbInstance) return dbInstance;
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const db = new DatabaseSync(DB_PATH);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  initializeSchema(db);
  migrateSchema(db);
  dbInstance = db;
  return db;
}
function withTransaction(fn) {
  const db = getDb();
  db.exec("BEGIN IMMEDIATE;");
  try {
    const result = fn(db);
    db.exec("COMMIT;");
    return result;
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
}
function closeDb() {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
    }
    dbInstance = null;
  }
}
function getDbFileSize() {
  let total = 0;
  try {
    total += fs.statSync(DB_PATH).size;
  } catch {
  }
  try {
    total += fs.statSync(`${DB_PATH}-wal`).size;
  } catch {
  }
  return total;
}
function verifyLiveDatabaseIntegrity() {
  const db = getDb();
  const row = db.prepare("PRAGMA integrity_check;").get();
  const status = String(row?.integrity_check || "unknown");
  return {
    ok: status === "ok",
    status,
    checked_at: (/* @__PURE__ */ new Date()).toISOString(),
    size_bytes: getDbFileSize()
  };
}
function verifyBackupFile(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error("Backup file not found.");
  }
  const size_bytes = fs.statSync(filePath).size;
  const header = Buffer.alloc(16);
  const fd = fs.openSync(filePath, "r");
  try {
    fs.readSync(fd, header, 0, 16, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (header.toString("utf8", 0, 15) !== "SQLite format 3") {
    return { ok: false, status: "Invalid SQLite file header", size_bytes, tables: [], counts: {} };
  }
  const checkDb = new DatabaseSync(filePath, { readOnly: true });
  try {
    const ic = checkDb.prepare("PRAGMA integrity_check;").get();
    const status = String(ic?.integrity_check || "unknown");
    const tableRows = checkDb.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC`).all();
    const tables = tableRows.map((r) => String(r.name));
    const required = ["users", "customers", "job_orders", "invoices", "payments", "company_settings"];
    const missing = required.filter((t) => !tables.includes(t));
    if (status !== "ok" || missing.length > 0) {
      return {
        ok: false,
        status: status !== "ok" ? status : `Missing required tables: ${missing.join(", ")}`,
        size_bytes,
        tables,
        counts: {}
      };
    }
    const counts = {};
    for (const t of ["customers", "job_orders", "invoices", "payments", "expenses", "suppliers", "employees", "attendance_records", "users"]) {
      if (tables.includes(t)) {
        const c = checkDb.prepare(`SELECT COUNT(*) AS cnt FROM ${t}`).get();
        counts[t] = Number(c?.cnt ?? 0);
      }
    }
    return { ok: true, status: "ok", size_bytes, tables, counts };
  } finally {
    checkDb.close();
  }
}
function addColumnIfMissing(db, table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  const exists = cols.some((c) => String(c.name) === column);
  if (!exists) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}
function initializeSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS roles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      is_system INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS permissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      module TEXT NOT NULL,
      label TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS role_permissions (
      role_id INTEGER NOT NULL,
      permission_id INTEGER NOT NULL,
      PRIMARY KEY (role_id, permission_id),
      FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
      FOREIGN KEY (permission_id) REFERENCES permissions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      role_id INTEGER NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      last_login_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (role_id) REFERENCES roles(id)
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS company_settings (
      setting_key TEXT PRIMARY KEY,
      setting_value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      company_name TEXT NOT NULL DEFAULT '',
      mobile TEXT NOT NULL,
      whatsapp TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      customer_type TEXT NOT NULL DEFAULT 'Commercial',
      opening_balance REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      registration_date TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(name);
    CREATE INDEX IF NOT EXISTS idx_customers_company ON customers(company_name);
    CREATE INDEX IF NOT EXISTS idx_customers_mobile ON customers(mobile);
    CREATE INDEX IF NOT EXISTS idx_customers_active ON customers(is_active);

    CREATE TABLE IF NOT EXISTS machine_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS machines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category_id INTEGER,
      model TEXT NOT NULL DEFAULT '',
      capacity TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Operational',
      assigned_operator TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (category_id) REFERENCES machine_categories(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS product_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      category_id INTEGER,
      unit TEXT NOT NULL DEFAULT 'pcs',
      base_rate REAL NOT NULL DEFAULT 0,
      default_paper_type TEXT NOT NULL DEFAULT '',
      default_gsm TEXT NOT NULL DEFAULT '',
      default_paper_size TEXT NOT NULL DEFAULT '',
      default_colour TEXT NOT NULL DEFAULT '',
      default_finishing TEXT NOT NULL DEFAULT '',
      default_printing_sides TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      extra_fields_json TEXT NOT NULL DEFAULT '[]',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (category_id) REFERENCES product_categories(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS paper_types (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS gsm_options (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      gsm_value INTEGER NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS paper_sizes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      dimensions TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS printing_colours (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS finishing_options (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      base_rate REAL NOT NULL DEFAULT 0,
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS units (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS expense_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS payment_methods (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS job_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_number TEXT NOT NULL UNIQUE,
      customer_id INTEGER NOT NULL,
      product_id INTEGER,
      product_category TEXT NOT NULL DEFAULT '',
      product_name TEXT NOT NULL,
      paper_type TEXT NOT NULL DEFAULT '',
      gsm TEXT NOT NULL DEFAULT '',
      paper_size TEXT NOT NULL DEFAULT '',
      colour TEXT NOT NULL DEFAULT '',
      printing_sides TEXT NOT NULL DEFAULT '',
      custom_width TEXT NOT NULL DEFAULT '',
      custom_height TEXT NOT NULL DEFAULT '',
      unit TEXT NOT NULL DEFAULT 'pcs',
      finishing TEXT NOT NULL DEFAULT '',
      quantity INTEGER NOT NULL DEFAULT 1,
      unit_price REAL NOT NULL DEFAULT 0,
      subtotal REAL NOT NULL DEFAULT 0,
      discount_amount REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      advance_received REAL NOT NULL DEFAULT 0,
      remaining_balance REAL NOT NULL DEFAULT 0,
      machine_id INTEGER,
      assigned_operator TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Pending',
      priority TEXT NOT NULL DEFAULT 'Normal',
      order_date TEXT NOT NULL,
      due_date TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL,
      FOREIGN KEY (machine_id) REFERENCES machines(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_job_orders_customer ON job_orders(customer_id);
    CREATE INDEX IF NOT EXISTS idx_job_orders_status ON job_orders(status);
    CREATE INDEX IF NOT EXISTS idx_job_orders_date ON job_orders(order_date);

    CREATE TABLE IF NOT EXISTS job_order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_order_id INTEGER NOT NULL,
      product_id INTEGER,
      product_category TEXT NOT NULL DEFAULT '',
      product_name TEXT NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1,
      custom_width TEXT NOT NULL DEFAULT '',
      custom_height TEXT NOT NULL DEFAULT '',
      unit TEXT NOT NULL DEFAULT 'pcs',
      paper_type TEXT NOT NULL DEFAULT '',
      gsm TEXT NOT NULL DEFAULT '',
      paper_size TEXT NOT NULL DEFAULT '',
      printing_colours TEXT NOT NULL DEFAULT '',
      printing_sides TEXT NOT NULL DEFAULT '',
      machine_id INTEGER,
      machine_name TEXT NOT NULL DEFAULT '',
      finishing TEXT NOT NULL DEFAULT '',
      special_instructions TEXT NOT NULL DEFAULT '',
      unit_rate REAL NOT NULL DEFAULT 0,
      line_total REAL NOT NULL DEFAULT 0,
      extra_fields_json TEXT NOT NULL DEFAULT '[]',
      FOREIGN KEY (job_order_id) REFERENCES job_orders(id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL,
      FOREIGN KEY (machine_id) REFERENCES machines(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_job_order_items_order ON job_order_items(job_order_id);

    CREATE TABLE IF NOT EXISTS machine_slips (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slip_number TEXT NOT NULL UNIQUE,
      job_order_id INTEGER NOT NULL,
      machine_id INTEGER,
      machine_name TEXT NOT NULL DEFAULT '',
      operator_name TEXT NOT NULL DEFAULT '',
      slip_date TEXT NOT NULL,
      production_notes TEXT NOT NULL DEFAULT '',
      reprint_count INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (job_order_id) REFERENCES job_orders(id) ON DELETE RESTRICT,
      FOREIGN KEY (machine_id) REFERENCES machines(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_machine_slips_order ON machine_slips(job_order_id);

    CREATE TABLE IF NOT EXISTS production_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_order_id INTEGER NOT NULL,
      previous_status TEXT NOT NULL DEFAULT '',
      new_status TEXT NOT NULL,
      machine_id INTEGER,
      machine_name TEXT NOT NULL DEFAULT '',
      changed_by TEXT NOT NULL DEFAULT 'system',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (job_order_id) REFERENCES job_orders(id) ON DELETE CASCADE,
      FOREIGN KEY (machine_id) REFERENCES machines(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_production_history_order ON production_history(job_order_id);

    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_number TEXT NOT NULL UNIQUE,
      customer_id INTEGER NOT NULL,
      job_order_id INTEGER,
      invoice_date TEXT NOT NULL,
      due_date TEXT NOT NULL,
      subtotal REAL NOT NULL DEFAULT 0,
      tax_amount REAL NOT NULL DEFAULT 0,
      discount_amount REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      paid_amount REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Unpaid',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
      FOREIGN KEY (job_order_id) REFERENCES job_orders(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_invoices_customer ON invoices(customer_id);
    CREATE INDEX IF NOT EXISTS idx_invoices_date ON invoices(invoice_date);
    CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices(status);

    CREATE TABLE IF NOT EXISTS invoice_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL,
      product_id INTEGER,
      product_name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      quantity REAL NOT NULL DEFAULT 1,
      unit TEXT NOT NULL DEFAULT 'pcs',
      unit_rate REAL NOT NULL DEFAULT 0,
      line_total REAL NOT NULL DEFAULT 0,
      spec_fields_json TEXT NOT NULL DEFAULT '[]',
      FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON invoice_items(invoice_id);

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_number TEXT NOT NULL UNIQUE,
      customer_id INTEGER NOT NULL,
      invoice_id INTEGER,
      job_order_id INTEGER,
      payment_type TEXT NOT NULL DEFAULT 'Payment',
      payment_date TEXT NOT NULL,
      amount REAL NOT NULL,
      method TEXT NOT NULL DEFAULT 'Bank Transfer',
      reference_no TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
      FOREIGN KEY (invoice_id) REFERENCES invoices(id) ON DELETE SET NULL,
      FOREIGN KEY (job_order_id) REFERENCES job_orders(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_payments_customer ON payments(customer_id);
    CREATE INDEX IF NOT EXISTS idx_payments_date ON payments(payment_date);
    CREATE INDEX IF NOT EXISTS idx_payments_invoice ON payments(invoice_id);

    CREATE TABLE IF NOT EXISTS ledger_adjustments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      adjustment_number TEXT NOT NULL UNIQUE,
      customer_id INTEGER NOT NULL,
      adjustment_date TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('Debit', 'Credit')),
      amount REAL NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT
    );

    CREATE INDEX IF NOT EXISTS idx_ledger_adj_customer ON ledger_adjustments(customer_id);

    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      expense_number TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      vendor TEXT NOT NULL DEFAULT '',
      amount REAL NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'Cash',
      expense_date TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(expense_date);
    CREATE INDEX IF NOT EXISTS idx_expenses_category ON expenses(category);

    CREATE TABLE IF NOT EXISTS suppliers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      supplier_code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      company_name TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT 'Paper & Board',
      address TEXT NOT NULL DEFAULT '',
      opening_balance REAL NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS purchases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      purchase_number TEXT NOT NULL UNIQUE,
      supplier_id INTEGER NOT NULL,
      item_description TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 1,
      unit_cost REAL NOT NULL DEFAULT 0,
      subtotal REAL NOT NULL DEFAULT 0,
      additional_charges REAL NOT NULL DEFAULT 0,
      discount_amount REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      paid_amount REAL NOT NULL DEFAULT 0,
      remaining_amount REAL NOT NULL DEFAULT 0,
      purchase_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Received',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS supplier_products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      supplier_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      supplier_sku TEXT NOT NULL DEFAULT '',
      default_unit TEXT NOT NULL DEFAULT '',
      default_unit_cost REAL,
      notes TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(supplier_id, product_id),
      FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_supplier_products_supplier ON supplier_products(supplier_id);
    CREATE INDEX IF NOT EXISTS idx_supplier_products_product ON supplier_products(product_id);

    CREATE TABLE IF NOT EXISTS purchase_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      purchase_id INTEGER NOT NULL,
      product_id INTEGER,
      item_name TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 1,
      unit TEXT NOT NULL DEFAULT 'pcs',
      unit_cost REAL NOT NULL DEFAULT 0,
      line_total REAL NOT NULL DEFAULT 0,
      FOREIGN KEY (purchase_id) REFERENCES purchases(id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS supplier_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      payment_number TEXT NOT NULL UNIQUE,
      supplier_id INTEGER NOT NULL,
      purchase_id INTEGER,
      payment_date TEXT NOT NULL,
      amount REAL NOT NULL,
      method TEXT NOT NULL DEFAULT 'Bank Transfer',
      reference_no TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE RESTRICT,
      FOREIGN KEY (purchase_id) REFERENCES purchases(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS employees (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_code TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      designation TEXT NOT NULL,
      department TEXT NOT NULL DEFAULT 'Production',
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      monthly_salary REAL NOT NULL DEFAULT 0,
      salary_type TEXT NOT NULL DEFAULT 'Monthly',
      emergency_contact TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      joining_date TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      custom_schedule_enabled INTEGER NOT NULL DEFAULT 0,
      shift_start_time TEXT NOT NULL DEFAULT '',
      shift_end_time TEXT NOT NULL DEFAULT '',
      break_duration_minutes INTEGER,
      grace_period_minutes INTEGER,
      standard_working_hours REAL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS salary_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      month_label TEXT NOT NULL,
      month_key TEXT NOT NULL DEFAULT '',
      salary_type TEXT NOT NULL DEFAULT 'Monthly',
      working_days INTEGER NOT NULL DEFAULT 30,
      present_days REAL NOT NULL DEFAULT 0,
      absent_days REAL NOT NULL DEFAULT 0,
      half_days REAL NOT NULL DEFAULT 0,
      paid_leave_days REAL NOT NULL DEFAULT 0,
      unpaid_leave_days REAL NOT NULL DEFAULT 0,
      holiday_days REAL NOT NULL DEFAULT 0,
      late_minutes INTEGER NOT NULL DEFAULT 0,
      late_deduction_rate REAL NOT NULL DEFAULT 0,
      late_deduction REAL NOT NULL DEFAULT 0,
      late_deduction_manual INTEGER NOT NULL DEFAULT 0,
      ot_hours REAL NOT NULL DEFAULT 0,
      ot_rate REAL NOT NULL DEFAULT 0,
      ot_amount REAL NOT NULL DEFAULT 0,
      ot_manual INTEGER NOT NULL DEFAULT 0,
      leave_deduction REAL NOT NULL DEFAULT 0,
      leave_deduction_manual INTEGER NOT NULL DEFAULT 0,
      other_allowances REAL NOT NULL DEFAULT 0,
      other_deductions REAL NOT NULL DEFAULT 0,
      attendance_deduction REAL NOT NULL DEFAULT 0,
      calculated_payable REAL NOT NULL DEFAULT 0,
      manual_adjustment REAL NOT NULL DEFAULT 0,
      adjustment_reason TEXT NOT NULL DEFAULT '',
      base_salary REAL NOT NULL DEFAULT 0,
      advance_amount REAL NOT NULL DEFAULT 0,
      deductions REAL NOT NULL DEFAULT 0,
      bonus REAL NOT NULL DEFAULT 0,
      net_salary REAL NOT NULL DEFAULT 0,
      amount REAL NOT NULL,
      remaining_salary REAL NOT NULL DEFAULT 0,
      payment_date TEXT NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'Bank Transfer',
      status TEXT NOT NULL DEFAULT 'Paid',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS salary_adjustment_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      salary_id INTEGER NOT NULL,
      employee_id INTEGER NOT NULL,
      month_label TEXT NOT NULL,
      month_key TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL DEFAULT 'UPDATE',
      changes_json TEXT NOT NULL DEFAULT '[]',
      previous_net_salary REAL NOT NULL DEFAULT 0,
      new_net_salary REAL NOT NULL DEFAULT 0,
      previous_late_deduction REAL NOT NULL DEFAULT 0,
      new_late_deduction REAL NOT NULL DEFAULT 0,
      previous_ot_amount REAL NOT NULL DEFAULT 0,
      new_ot_amount REAL NOT NULL DEFAULT 0,
      previous_leave_deduction REAL NOT NULL DEFAULT 0,
      new_leave_deduction REAL NOT NULL DEFAULT 0,
      reason TEXT NOT NULL DEFAULT '',
      edited_by TEXT NOT NULL DEFAULT 'system',
      edited_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (salary_id) REFERENCES salary_payments(id) ON DELETE CASCADE,
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_salary_adj_logs_salary ON salary_adjustment_logs(salary_id);
    CREATE INDEX IF NOT EXISTS idx_salary_adj_logs_emp ON salary_adjustment_logs(employee_id);

    CREATE TABLE IF NOT EXISTS attendance_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      attendance_date TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('Present', 'Absent', 'Half Day', 'Leave', 'Holiday')),
      leave_type TEXT NOT NULL DEFAULT 'None' CHECK(leave_type IN ('None', 'Paid', 'Unpaid')),
      check_in TEXT NOT NULL DEFAULT '',
      check_out TEXT NOT NULL DEFAULT '',
      late_minutes INTEGER NOT NULL DEFAULT 0,
      early_departure_minutes INTEGER NOT NULL DEFAULT 0,
      overtime_minutes INTEGER NOT NULL DEFAULT 0,
      work_minutes INTEGER NOT NULL DEFAULT 0,
      break_minutes INTEGER NOT NULL DEFAULT 0,
      is_manual_edit INTEGER NOT NULL DEFAULT 0,
      last_edited_by TEXT NOT NULL DEFAULT '',
      last_edited_at TEXT,
      edit_reason TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      marked_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(employee_id, attendance_date),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE RESTRICT
    );

    CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance_records(attendance_date);
    CREATE INDEX IF NOT EXISTS idx_attendance_emp ON attendance_records(employee_id);
    CREATE INDEX IF NOT EXISTS idx_attendance_status ON attendance_records(status);

    CREATE TABLE IF NOT EXISTS attendance_edit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      attendance_id INTEGER,
      employee_id INTEGER NOT NULL,
      attendance_date TEXT NOT NULL,
      previous_status TEXT NOT NULL DEFAULT '',
      new_status TEXT NOT NULL DEFAULT '',
      previous_check_in TEXT NOT NULL DEFAULT '',
      new_check_in TEXT NOT NULL DEFAULT '',
      previous_check_out TEXT NOT NULL DEFAULT '',
      new_check_out TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL DEFAULT '',
      edited_by TEXT NOT NULL DEFAULT 'system',
      edited_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_attendance_edit_logs_emp_date ON attendance_edit_logs(employee_id, attendance_date);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      username TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL DEFAULT '',
      details TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at);

    CREATE TABLE IF NOT EXISTS backups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT NOT NULL UNIQUE,
      size_bytes INTEGER NOT NULL,
      created_by TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS document_sequences (
      seq_key TEXT PRIMARY KEY,
      prefix TEXT NOT NULL,
      padding INTEGER NOT NULL DEFAULT 4,
      separator TEXT NOT NULL DEFAULT '-',
      include_year INTEGER NOT NULL DEFAULT 0,
      last_value INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS custom_production_fields (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      label TEXT NOT NULL UNIQUE COLLATE NOCASE,
      field_type TEXT NOT NULL DEFAULT 'text',
      placeholder TEXT NOT NULL DEFAULT '',
      options_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_job_orders_order_no ON job_orders(order_number);
    CREATE INDEX IF NOT EXISTS idx_invoices_invoice_no ON invoices(invoice_number);
    CREATE INDEX IF NOT EXISTS idx_payments_receipt_no ON payments(receipt_number);
    CREATE INDEX IF NOT EXISTS idx_machine_slips_slip_no ON machine_slips(slip_number);
    CREATE INDEX IF NOT EXISTS idx_purchases_supplier ON purchases(supplier_id);
    CREATE INDEX IF NOT EXISTS idx_purchases_date ON purchases(purchase_date);
    CREATE INDEX IF NOT EXISTS idx_purchase_items_purchase ON purchase_items(purchase_id);
    CREATE INDEX IF NOT EXISTS idx_salary_payments_emp ON salary_payments(employee_id);
    CREATE INDEX IF NOT EXISTS idx_salary_payments_date ON salary_payments(payment_date);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON audit_logs(entity_type, entity_id);
  `);
}
function migrateSchema(db) {
  addColumnIfMissing(db, "machines", "assigned_operator", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "machines", "notes", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "products", "default_paper_type", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "products", "default_gsm", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "products", "default_paper_size", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "products", "default_colour", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "products", "default_finishing", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "products", "default_printing_sides", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "job_orders", "product_category", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "job_orders", "printing_sides", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "job_orders", "custom_width", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "job_orders", "custom_height", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "job_orders", "unit", `TEXT NOT NULL DEFAULT 'pcs'`);
  addColumnIfMissing(db, "job_orders", "subtotal", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "job_orders", "discount_amount", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "job_orders", "advance_received", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "job_orders", "remaining_balance", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "job_orders", "machine_id", `INTEGER`);
  addColumnIfMissing(db, "job_orders", "assigned_operator", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "job_order_items", "extra_fields_json", `TEXT NOT NULL DEFAULT '[]'`);
  addColumnIfMissing(db, "invoice_items", "spec_fields_json", `TEXT NOT NULL DEFAULT '[]'`);
  addColumnIfMissing(db, "products", "extra_fields_json", `TEXT NOT NULL DEFAULT '[]'`);
  addColumnIfMissing(db, "payments", "job_order_id", `INTEGER REFERENCES job_orders(id) ON DELETE SET NULL`);
  addColumnIfMissing(db, "payments", "payment_type", `TEXT NOT NULL DEFAULT 'Payment'`);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_payments_invoice ON payments(invoice_id);
    CREATE INDEX IF NOT EXISTS idx_payments_job_order ON payments(job_order_id);
  `);
  addColumnIfMissing(db, "customers", "email", `TEXT NOT NULL DEFAULT ''`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_customers_email ON customers(email);`);
  addColumnIfMissing(db, "suppliers", "notes", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "purchases", "paid_amount", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "purchases", "remaining_amount", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "purchases", "subtotal", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "purchases", "additional_charges", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "purchases", "discount_amount", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "purchase_items", "product_id", `INTEGER REFERENCES products(id) ON DELETE SET NULL`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS supplier_products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      supplier_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      supplier_sku TEXT NOT NULL DEFAULT '',
      default_unit TEXT NOT NULL DEFAULT '',
      default_unit_cost REAL,
      notes TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(supplier_id, product_id),
      FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_supplier_products_supplier ON supplier_products(supplier_id);
    CREATE INDEX IF NOT EXISTS idx_supplier_products_product ON supplier_products(product_id);
  `);
  addColumnIfMissing(db, "employees", "address", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "employees", "salary_type", `TEXT NOT NULL DEFAULT 'Monthly'`);
  addColumnIfMissing(db, "employees", "emergency_contact", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "employees", "notes", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "employees", "custom_schedule_enabled", `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "employees", "shift_start_time", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "employees", "shift_end_time", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "employees", "break_duration_minutes", `INTEGER`);
  addColumnIfMissing(db, "employees", "grace_period_minutes", `INTEGER`);
  addColumnIfMissing(db, "employees", "standard_working_hours", `REAL`);
  addColumnIfMissing(db, "attendance_records", "late_minutes", `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "attendance_records", "early_departure_minutes", `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "attendance_records", "overtime_minutes", `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "attendance_records", "work_minutes", `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "attendance_records", "break_minutes", `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "attendance_records", "is_manual_edit", `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "attendance_records", "last_edited_by", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "attendance_records", "last_edited_at", `TEXT`);
  addColumnIfMissing(db, "attendance_records", "edit_reason", `TEXT NOT NULL DEFAULT ''`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS attendance_edit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      attendance_id INTEGER,
      employee_id INTEGER NOT NULL,
      attendance_date TEXT NOT NULL,
      previous_status TEXT NOT NULL DEFAULT '',
      new_status TEXT NOT NULL DEFAULT '',
      previous_check_in TEXT NOT NULL DEFAULT '',
      new_check_in TEXT NOT NULL DEFAULT '',
      previous_check_out TEXT NOT NULL DEFAULT '',
      new_check_out TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL DEFAULT '',
      edited_by TEXT NOT NULL DEFAULT 'system',
      edited_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_attendance_edit_logs_emp_date ON attendance_edit_logs(employee_id, attendance_date);
  `);
  addColumnIfMissing(db, "salary_payments", "base_salary", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "advance_amount", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "deductions", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "bonus", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "remaining_salary", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "payment_method", `TEXT NOT NULL DEFAULT 'Bank Transfer'`);
  addColumnIfMissing(db, "salary_payments", "month_key", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "salary_payments", "salary_type", `TEXT NOT NULL DEFAULT 'Monthly'`);
  addColumnIfMissing(db, "salary_payments", "working_days", `INTEGER NOT NULL DEFAULT 30`);
  addColumnIfMissing(db, "salary_payments", "present_days", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "absent_days", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "half_days", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "paid_leave_days", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "unpaid_leave_days", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "holiday_days", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "attendance_deduction", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "calculated_payable", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "manual_adjustment", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "adjustment_reason", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "salary_payments", "late_minutes", `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "late_deduction_rate", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "late_deduction", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "late_deduction_manual", `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "ot_hours", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "ot_rate", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "ot_amount", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "ot_manual", `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "leave_deduction", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "leave_deduction_manual", `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "other_allowances", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "other_deductions", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "net_salary", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "updated_at", `TEXT NOT NULL DEFAULT ''`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS salary_adjustment_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      salary_id INTEGER NOT NULL,
      employee_id INTEGER NOT NULL,
      month_label TEXT NOT NULL,
      month_key TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL DEFAULT 'UPDATE',
      changes_json TEXT NOT NULL DEFAULT '[]',
      previous_net_salary REAL NOT NULL DEFAULT 0,
      new_net_salary REAL NOT NULL DEFAULT 0,
      previous_late_deduction REAL NOT NULL DEFAULT 0,
      new_late_deduction REAL NOT NULL DEFAULT 0,
      previous_ot_amount REAL NOT NULL DEFAULT 0,
      new_ot_amount REAL NOT NULL DEFAULT 0,
      previous_leave_deduction REAL NOT NULL DEFAULT 0,
      new_leave_deduction REAL NOT NULL DEFAULT 0,
      reason TEXT NOT NULL DEFAULT '',
      edited_by TEXT NOT NULL DEFAULT 'system',
      edited_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (salary_id) REFERENCES salary_payments(id) ON DELETE CASCADE,
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_salary_adj_logs_salary ON salary_adjustment_logs(salary_id);
    CREATE INDEX IF NOT EXISTS idx_salary_adj_logs_emp ON salary_adjustment_logs(employee_id);
  `);
  db.exec(`
    UPDATE job_orders SET status = 'Assigned' WHERE status = 'In Pre-Press';
    UPDATE job_orders SET status = 'In Production' WHERE status IN ('Printing', 'Finishing');
    UPDATE job_orders SET status = 'Ready for Delivery' WHERE status = 'Ready';
    UPDATE invoices SET status = 'Partially Paid' WHERE status = 'Partial';
    UPDATE invoices SET status = 'Cancelled' WHERE status = 'Void';
    UPDATE job_orders SET subtotal = total_amount WHERE subtotal = 0 AND total_amount > 0;
    UPDATE job_orders SET remaining_balance = total_amount - advance_received WHERE remaining_balance = 0 AND total_amount > advance_received;
    UPDATE purchases SET subtotal = total_amount WHERE subtotal = 0 AND total_amount > 0;
    UPDATE purchases SET remaining_amount = total_amount - paid_amount WHERE remaining_amount = 0 AND total_amount > paid_amount;
    UPDATE salary_payments SET base_salary = amount WHERE base_salary = 0 AND amount > 0;
    UPDATE salary_payments SET net_salary = amount + remaining_salary WHERE net_salary = 0 AND (amount > 0 OR remaining_salary > 0);
    UPDATE salary_payments SET updated_at = created_at WHERE (updated_at IS NULL OR updated_at = '');
  `);
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_salary_unique_emp_month
    ON salary_payments(employee_id, month_label);
  `);
  addColumnIfMissing(db, "employees", "custom_policy_enabled", `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "employees", "weekly_holidays", `TEXT`);
  addColumnIfMissing(db, "employees", "working_days_per_month", `INTEGER`);
  addColumnIfMissing(db, "employees", "late_deduction_mode", `TEXT`);
  addColumnIfMissing(db, "employees", "late_rate_per_minute", `REAL`);
  addColumnIfMissing(db, "employees", "late_rate_per_hour", `REAL`);
  addColumnIfMissing(db, "employees", "repeated_late_count", `INTEGER`);
  addColumnIfMissing(db, "employees", "repeated_late_penalty_days", `REAL`);
  addColumnIfMissing(db, "employees", "overtime_normal_multiplier", `REAL`);
  addColumnIfMissing(db, "employees", "overtime_holiday_multiplier", `REAL`);
  addColumnIfMissing(db, "employees", "overtime_normal_rate", `REAL`);
  addColumnIfMissing(db, "employees", "overtime_holiday_rate", `REAL`);
  addColumnIfMissing(db, "employees", "casual_leave_quota", `INTEGER`);
  addColumnIfMissing(db, "employees", "sick_leave_quota", `INTEGER`);
  addColumnIfMissing(db, "employees", "annual_leave_quota", `INTEGER`);
  addColumnIfMissing(db, "employees", "half_day_deduction_factor", `REAL`);
  addColumnIfMissing(db, "employees", "default_bonus", `REAL`);
  addColumnIfMissing(db, "employees", "default_other_deduction", `REAL`);
  addColumnIfMissing(db, "employees", "linked_user_id", `INTEGER`);
  addColumnIfMissing(db, "employees", "overtime_divisor", `REAL`);
  addColumnIfMissing(db, "employees", "late_deduction_divisor", `REAL`);
  addColumnIfMissing(db, "employees", "paid_leave_deducts_salary", `INTEGER`);
  addColumnIfMissing(db, "employees", "unpaid_leave_deducts_daily", `INTEGER`);
  const divisorMig = db.prepare(`SELECT setting_value FROM company_settings WHERE setting_key = 'payroll_divisor_migration_v1'`).get();
  if (!divisorMig) {
    const insSetting = db.prepare(
      `INSERT OR IGNORE INTO company_settings (setting_key, setting_value, updated_at) VALUES (?, ?, datetime('now'))`
    );
    const updSetting = db.prepare(
      `INSERT INTO company_settings (setting_key, setting_value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')`
    );
    insSetting.run("overtime_divisor", "6");
    insSetting.run("late_deduction_divisor", "8");
    const curWd = db.prepare(`SELECT setting_value FROM company_settings WHERE setting_key = 'salary_working_days'`).get();
    if (!curWd || curWd.setting_value === "26") {
      updSetting.run("salary_working_days", "30");
    }
    const curMode = db.prepare(`SELECT setting_value FROM company_settings WHERE setting_key = 'late_deduction_mode'`).get();
    if (!curMode || curMode.setting_value === "per_minute") {
      updSetting.run("late_deduction_mode", "per_hour");
    }
    const curOtMult = db.prepare(`SELECT setting_value FROM company_settings WHERE setting_key = 'overtime_normal_multiplier'`).get();
    if (!curOtMult || curOtMult.setting_value === "2") {
      updSetting.run("overtime_normal_multiplier", "1");
    }
    const curHolMult = db.prepare(`SELECT setting_value FROM company_settings WHERE setting_key = 'overtime_holiday_multiplier'`).get();
    if (!curHolMult || curHolMult.setting_value === "2") {
      updSetting.run("overtime_holiday_multiplier", "1");
    }
    updSetting.run("payroll_divisor_migration_v1", "1");
  }
  const divisorMigV2 = db.prepare(`SELECT setting_value FROM company_settings WHERE setting_key = 'payroll_divisor_migration_v2'`).get();
  if (!divisorMigV2) {
    const updSetting = db.prepare(
      `INSERT INTO company_settings (setting_key, setting_value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')`
    );
    const curOtDiv = db.prepare(`SELECT setting_value FROM company_settings WHERE setting_key = 'overtime_divisor'`).get();
    if (!curOtDiv || curOtDiv.setting_value === "6" || curOtDiv.setting_value === "") {
      updSetting.run("overtime_divisor", "8");
    }
    updSetting.run("payroll_divisor_migration_v2", "1");
  }
  const divisorMigV3 = db.prepare(`SELECT setting_value FROM company_settings WHERE setting_key = 'payroll_divisor_migration_v3'`).get();
  if (!divisorMigV3) {
    const updSetting = db.prepare(
      `INSERT INTO company_settings (setting_key, setting_value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')`
    );
    updSetting.run("salary_working_days", "30");
    updSetting.run("overtime_divisor", "6");
    updSetting.run("late_deduction_divisor", "8");
    updSetting.run("leave_deduction_days", "1");
    updSetting.run("late_deduction_mode", "per_hour");
    const round2Local = (n) => Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
    const allSettingsRows = db.prepare(`SELECT setting_key, setting_value FROM company_settings`).all();
    const sMap = {};
    for (const r of allSettingsRows) sMap[r.setting_key] = r.setting_value;
    const globals = extractGlobalPayrollSettings(sMap);
    const hasOtTable = Boolean(
      db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'overtime_records'`).get()
    );
    if (hasOtTable) {
      const otRows = db.prepare(
        `SELECT o.id, o.employee_id, o.ot_date, o.day_type, o.ot_hours, o.ot_rate, o.source
         FROM overtime_records o`
      ).all();
      const updOt = db.prepare(
        `UPDATE overtime_records SET ot_rate = ?, ot_amount = ?, updated_at = datetime('now') WHERE id = ?`
      );
      for (const ot of otRows) {
        const mKey = String(ot.ot_date || "").slice(0, 7);
        const locked = db.prepare(`SELECT id FROM salary_payments WHERE employee_id = ? AND month_key = ? AND COALESCE(is_locked, 0) = 1 LIMIT 1`).get(ot.employee_id, mKey);
        if (locked) continue;
        const isHardcoded500 = Math.abs(Number(ot.ot_rate || 0) - 500) < 0.01;
        if (!isHardcoded500 && ot.source !== "Attendance") continue;
        const empRow = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(ot.employee_id);
        if (!empRow) continue;
        const policy = resolveEmployeePolicy(empRow, globals);
        const previewRates = computePolicySalary({
          salaryType: String(empRow.salary_type || "Monthly"),
          baseSalary: Number(empRow.monthly_salary || 0),
          policy,
          presentDays: 0,
          absentDays: 0,
          halfDays: 0,
          paidLeaveDays: 0,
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
          paidAmount: 0
        }).rates;
        const newRate = ot.day_type === "Holiday" ? previewRates.holidayOtRate : previewRates.normalOtRate;
        const newAmt = round2Local(Number(ot.ot_hours || 0) * newRate);
        updOt.run(newRate, newAmt, ot.id);
      }
    }
    const salCols = db.prepare(`PRAGMA table_info(salary_payments)`).all().map((c) => c.name);
    if (salCols.includes("is_locked") && salCols.includes("approval_status")) {
      const draftSalaries = db.prepare(
        `SELECT * FROM salary_payments
         WHERE COALESCE(is_locked, 0) = 0 AND COALESCE(approval_status, 'Draft') = 'Draft'`
      ).all();
      const updSal = db.prepare(
        `UPDATE salary_payments SET
         working_days = ?,
         late_deduction_rate = ?,
         late_deduction = ?,
         late_deduction_mode = ?,
         ot_rate = ?,
         ot_amount = ?,
         normal_ot_rate = ?,
         normal_ot_amount = ?,
         holiday_ot_rate = ?,
         holiday_ot_amount = ?,
         leave_deduction = ?,
         attendance_deduction = ?,
         calculated_payable = ?,
         net_salary = ?,
         remaining_salary = ?,
         status = ?,
         policy_snapshot_json = ?,
         updated_at = datetime('now')
       WHERE id = ?`
      );
      for (const s of draftSalaries) {
        const empId = Number(s.employee_id || 0);
        const empRow = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(empId);
        if (!empRow) continue;
        const policy = resolveEmployeePolicy(empRow, globals);
        const baseSalary = Number(s.base_salary || empRow.monthly_salary || 0);
        const salaryType = String(s.salary_type || empRow.salary_type || "Monthly");
        const normalOtHrs = Number(s.normal_ot_hours || 0) > 0 || Number(s.holiday_ot_hours || 0) > 0 ? Number(s.normal_ot_hours || 0) : Number(s.ot_hours || 0);
        const holidayOtHrs = Number(s.holiday_ot_hours || 0);
        const calc = computePolicySalary({
          salaryType,
          baseSalary,
          policy,
          presentDays: Number(s.present_days || 0),
          absentDays: Number(s.absent_days || 0),
          halfDays: Number(s.half_days || 0),
          paidLeaveDays: Number(s.paid_leave_days || 0),
          unpaidLeaveDays: Number(s.unpaid_leave_days || 0),
          holidayDays: Number(s.holiday_days || 0),
          lateDays: Number(s.late_days || 0),
          lateMinutes: Number(s.late_minutes || 0),
          lateDeductionOverride: Number(s.late_deduction_manual || 0) === 1 ? Number(s.late_deduction || 0) : null,
          normalOtHours: normalOtHrs,
          holidayOtHours: holidayOtHrs,
          otAmountOverride: Number(s.ot_manual || 0) === 1 ? Number(s.ot_amount || 0) : null,
          leaveDeductionOverride: Number(s.leave_deduction_manual || 0) === 1 ? Number(s.leave_deduction || 0) : null,
          bonus: Number(s.bonus || 0),
          otherAllowances: Number(s.other_allowances || 0),
          advanceAmount: Number(s.advance_amount || 0),
          otherDeductions: Number(s.other_deductions || 0),
          legacyDeductions: Number(s.deductions || 0),
          manualAdjustment: Number(s.manual_adjustment || 0),
          paidAmount: Number(s.amount || 0)
        });
        const attDedTotal = round2Local(calc.lateDeduction + calc.leaveDeduction + calc.absentHalfDeduction);
        updSal.run(
          policy.workingDays,
          calc.lateDeductionRate,
          calc.lateDeduction,
          calc.lateDeductionMode,
          calc.normalOtRate,
          calc.totalOtAmount,
          calc.normalOtRate,
          calc.normalOtAmount,
          calc.holidayOtRate,
          calc.holidayOtAmount,
          calc.leaveDeduction,
          attDedTotal,
          calc.earnedBase,
          calc.netSalary,
          calc.remainingSalary,
          calc.status,
          JSON.stringify(calc.policySnapshot),
          Number(s.id)
        );
      }
    }
    updSetting.run("payroll_divisor_migration_v3", "1");
  }
  addColumnIfMissing(db, "employees", "father_name", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "employees", "email", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "employees", "cnic", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "employees", "date_of_birth", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "employees", "employment_status", `TEXT NOT NULL DEFAULT 'Active'`);
  addColumnIfMissing(db, "employees", "photo_blob", `BLOB`);
  addColumnIfMissing(db, "employees", "photo_mime", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "employees", "photo_updated_at", `TEXT`);
  db.exec(`
    UPDATE employees
    SET employment_status = 'Inactive'
    WHERE is_active = 0 AND (employment_status IS NULL OR employment_status = '' OR employment_status = 'Active');
  `);
  addColumnIfMissing(db, "salary_payments", "approval_status", `TEXT NOT NULL DEFAULT 'Draft'`);
  addColumnIfMissing(db, "salary_payments", "is_locked", `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "approved_by", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "salary_payments", "approved_at", `TEXT`);
  addColumnIfMissing(db, "salary_payments", "finalized_by", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "salary_payments", "finalized_at", `TEXT`);
  addColumnIfMissing(db, "salary_payments", "locked_by", `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, "salary_payments", "locked_at", `TEXT`);
  addColumnIfMissing(db, "salary_payments", "normal_ot_hours", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "normal_ot_rate", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "normal_ot_amount", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "holiday_ot_hours", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "holiday_ot_rate", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "holiday_ot_amount", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "late_days", `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "late_deduction_mode", `TEXT NOT NULL DEFAULT 'per_minute'`);
  addColumnIfMissing(db, "salary_payments", "policy_snapshot_json", `TEXT NOT NULL DEFAULT '{}'`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS leave_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      leave_category TEXT NOT NULL CHECK(leave_category IN ('Paid', 'Unpaid', 'Casual', 'Sick', 'Annual', 'Half-Day')),
      pay_type TEXT NOT NULL CHECK(pay_type IN ('Paid', 'Unpaid')),
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      total_days REAL NOT NULL DEFAULT 1,
      reason TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'Pending' CHECK(status IN ('Pending', 'Approved', 'Rejected')),
      approved_by TEXT NOT NULL DEFAULT '',
      approved_at TEXT,
      rejection_reason TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_leave_requests_emp ON leave_requests(employee_id);
    CREATE INDEX IF NOT EXISTS idx_leave_requests_status ON leave_requests(status);
    CREATE INDEX IF NOT EXISTS idx_leave_requests_dates ON leave_requests(start_date, end_date);

    CREATE TABLE IF NOT EXISTS overtime_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      ot_date TEXT NOT NULL,
      day_type TEXT NOT NULL DEFAULT 'Normal' CHECK(day_type IN ('Normal', 'Holiday')),
      ot_hours REAL NOT NULL DEFAULT 0,
      ot_rate REAL NOT NULL DEFAULT 0,
      ot_amount REAL NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'Manual' CHECK(source IN ('Attendance', 'Manual')),
      status TEXT NOT NULL DEFAULT 'Pending' CHECK(status IN ('Pending', 'Approved', 'Rejected')),
      notes TEXT NOT NULL DEFAULT '',
      approved_by TEXT NOT NULL DEFAULT '',
      approved_at TEXT,
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(employee_id, ot_date, source),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_overtime_records_emp ON overtime_records(employee_id);
    CREATE INDEX IF NOT EXISTS idx_overtime_records_date ON overtime_records(ot_date);
    CREATE INDEX IF NOT EXISTS idx_overtime_records_status ON overtime_records(status);

    CREATE TABLE IF NOT EXISTS employee_advances (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      advance_date TEXT NOT NULL,
      month_key TEXT NOT NULL DEFAULT '',
      amount REAL NOT NULL,
      deducted_in_salary_id INTEGER,
      payment_method TEXT NOT NULL DEFAULT 'Cash',
      status TEXT NOT NULL DEFAULT 'Approved' CHECK(status IN ('Pending', 'Approved', 'Deducted', 'Cancelled')),
      reason TEXT NOT NULL DEFAULT '',
      approved_by TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE,
      FOREIGN KEY (deducted_in_salary_id) REFERENCES salary_payments(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS idx_employee_advances_emp ON employee_advances(employee_id);
    CREATE INDEX IF NOT EXISTS idx_employee_advances_month ON employee_advances(month_key);
    CREATE INDEX IF NOT EXISTS idx_employees_linked_user ON employees(linked_user_id);

    CREATE TABLE IF NOT EXISTS employee_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      doc_type TEXT NOT NULL CHECK(doc_type IN ('CNIC', 'Photo', 'Appointment Letter', 'Other')),
      title TEXT NOT NULL,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_size INTEGER NOT NULL DEFAULT 0,
      file_blob BLOB NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      uploaded_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_employee_documents_emp ON employee_documents(employee_id);
    CREATE INDEX IF NOT EXISTS idx_employee_documents_type ON employee_documents(doc_type);

    CREATE TABLE IF NOT EXISTS employee_profile_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      action TEXT NOT NULL,
      changes_json TEXT NOT NULL DEFAULT '[]',
      reason TEXT NOT NULL DEFAULT '',
      edited_by TEXT NOT NULL DEFAULT 'system',
      edited_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_employee_profile_logs_emp ON employee_profile_logs(employee_id);
  `);
  const unitsCount = Number(db.prepare(`SELECT COUNT(*) AS c FROM units`).get()?.c ?? 0);
  if (unitsCount === 0) {
    const insertUnit = db.prepare(`INSERT OR IGNORE INTO units (name, description, is_active) VALUES (?, ?, 1)`);
    for (const [unitName, desc] of DEFAULT_UNITS) {
      insertUnit.run(unitName, desc);
    }
    const existingUsed = db.prepare(
      `SELECT DISTINCT trim(unit) AS u FROM (
           SELECT unit FROM job_orders WHERE trim(COALESCE(unit, '')) != ''
           UNION
           SELECT unit FROM job_order_items WHERE trim(COALESCE(unit, '')) != ''
           UNION
           SELECT unit FROM purchase_items WHERE trim(COALESCE(unit, '')) != ''
           UNION
           SELECT unit FROM products WHERE trim(COALESCE(unit, '')) != ''
         )`
    ).all();
    for (const row of existingUsed) {
      if (row.u) insertUnit.run(row.u, "Imported from existing records");
    }
  }
  addColumnIfMissing(db, "employee_advances", "entry_type", `TEXT NOT NULL DEFAULT 'Advance'`);
  addColumnIfMissing(db, "purchase_items", "supplier_catalog_id", `INTEGER REFERENCES supplier_catalog_products(id) ON DELETE SET NULL`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS supplier_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS supplier_catalog_products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL UNIQUE,
      category_id INTEGER,
      unit TEXT NOT NULL DEFAULT 'Pcs',
      base_rate REAL NOT NULL DEFAULT 0,
      description TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (category_id) REFERENCES supplier_categories(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS supplier_catalog_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      supplier_id INTEGER NOT NULL,
      catalog_product_id INTEGER NOT NULL,
      supplier_sku TEXT NOT NULL DEFAULT '',
      default_unit TEXT NOT NULL DEFAULT '',
      default_unit_cost REAL,
      notes TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(supplier_id, catalog_product_id),
      FOREIGN KEY (supplier_id) REFERENCES suppliers(id) ON DELETE CASCADE,
      FOREIGN KEY (catalog_product_id) REFERENCES supplier_catalog_products(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_supplier_catalog_links_supplier ON supplier_catalog_links(supplier_id);
    CREATE INDEX IF NOT EXISTS idx_supplier_catalog_links_product ON supplier_catalog_links(catalog_product_id);
    CREATE INDEX IF NOT EXISTS idx_supplier_catalog_products_cat ON supplier_catalog_products(category_id);
  `);
  const supCatCount = Number(db.prepare(`SELECT COUNT(*) AS c FROM supplier_categories`).get()?.c ?? 0);
  if (supCatCount === 0) {
    const insertSupCat = db.prepare(`INSERT OR IGNORE INTO supplier_categories (name, description, is_active) VALUES (?, ?, 1)`);
    for (const [catName, desc] of DEFAULT_SUPPLIER_CATEGORIES) {
      insertSupCat.run(catName, desc);
    }
  }
  const existingSupCats = db.prepare(`SELECT DISTINCT trim(category) AS cat FROM suppliers WHERE trim(COALESCE(category, '')) != ''`).all();
  const ensureSupCat = db.prepare(`INSERT OR IGNORE INTO supplier_categories (name, description, is_active) VALUES (?, ?, 1)`);
  for (const row of existingSupCats) {
    if (row.cat) ensureSupCat.run(row.cat, "Imported from existing suppliers");
  }
  addColumnIfMissing(db, "salary_payments", "loan_id", `INTEGER`);
  addColumnIfMissing(db, "salary_payments", "loan_deduction", `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, "salary_payments", "loan_deduction_manual", `INTEGER NOT NULL DEFAULT 0`);
  db.exec(`
    CREATE TABLE IF NOT EXISTS cashbook_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_code TEXT NOT NULL UNIQUE,
      entry_date TEXT NOT NULL,
      direction TEXT NOT NULL CHECK(direction IN ('Cash In', 'Cash Out')),
      category TEXT NOT NULL,
      amount REAL NOT NULL CHECK(amount > 0),
      payment_method TEXT NOT NULL DEFAULT 'Cash',
      reference_type TEXT NOT NULL DEFAULT '',
      reference_id INTEGER,
      employee_id INTEGER,
      description TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE RESTRICT
    );
    CREATE INDEX IF NOT EXISTS idx_cashbook_date ON cashbook_entries(entry_date);
    CREATE INDEX IF NOT EXISTS idx_cashbook_emp ON cashbook_entries(employee_id);
    CREATE INDEX IF NOT EXISTS idx_cashbook_ref ON cashbook_entries(reference_type, reference_id);

    CREATE TABLE IF NOT EXISTS accounting_journal_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      journal_ref TEXT NOT NULL UNIQUE,
      entry_date TEXT NOT NULL,
      source_type TEXT NOT NULL CHECK(source_type IN (
        'EmployeeLoanIssued',
        'EmployeeLoanCashRepayment',
        'EmployeeLoanSalaryDeduction',
        'EmployeeLoanReversal'
      )),
      source_id INTEGER NOT NULL,
      employee_id INTEGER,
      debit_account TEXT NOT NULL,
      credit_account TEXT NOT NULL,
      amount REAL NOT NULL CHECK(amount > 0),
      description TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE RESTRICT
    );
    CREATE INDEX IF NOT EXISTS idx_journal_date ON accounting_journal_entries(entry_date);
    CREATE INDEX IF NOT EXISTS idx_journal_emp ON accounting_journal_entries(employee_id);

    CREATE TABLE IF NOT EXISTS employee_loans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      loan_code TEXT NOT NULL UNIQUE,
      employee_id INTEGER NOT NULL,
      loan_amount REAL NOT NULL CHECK(loan_amount > 0),
      monthly_installment REAL NOT NULL CHECK(monthly_installment > 0 AND monthly_installment <= loan_amount),
      total_repaid REAL NOT NULL DEFAULT 0 CHECK(total_repaid >= 0),
      outstanding_balance REAL NOT NULL CHECK(outstanding_balance >= 0),
      issue_date TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      payment_method TEXT NOT NULL DEFAULT 'Cash',
      status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active', 'Completed')),
      cashbook_entry_id INTEGER,
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE RESTRICT,
      FOREIGN KEY (cashbook_entry_id) REFERENCES cashbook_entries(id) ON DELETE RESTRICT
    );
    -- Enforce at DB level: at most ONE active loan per employee at any time.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_employee_loans_one_active
      ON employee_loans(employee_id) WHERE status = 'Active';
    CREATE INDEX IF NOT EXISTS idx_employee_loans_emp ON employee_loans(employee_id);
    CREATE INDEX IF NOT EXISTS idx_employee_loans_status ON employee_loans(status);

    CREATE TABLE IF NOT EXISTS employee_loan_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tx_ref TEXT NOT NULL UNIQUE,
      loan_id INTEGER NOT NULL,
      employee_id INTEGER NOT NULL,
      tx_date TEXT NOT NULL,
      tx_type TEXT NOT NULL CHECK(tx_type IN (
        'Loan Issued',
        'Salary Deduction',
        'Cash Repayment',
        'Installment Adjustment'
      )),
      amount REAL NOT NULL,
      payment_method TEXT NOT NULL DEFAULT 'Cash',
      description TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      balance_after REAL NOT NULL CHECK(balance_after >= 0),
      related_salary_id INTEGER,
      related_cashbook_id INTEGER,
      related_journal_id INTEGER,
      reversal_of_tx_id INTEGER,
      is_reversed INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (loan_id) REFERENCES employee_loans(id) ON DELETE RESTRICT,
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE RESTRICT,
      FOREIGN KEY (related_salary_id) REFERENCES salary_payments(id) ON DELETE RESTRICT,
      FOREIGN KEY (related_cashbook_id) REFERENCES cashbook_entries(id) ON DELETE RESTRICT,
      FOREIGN KEY (related_journal_id) REFERENCES accounting_journal_entries(id) ON DELETE RESTRICT,
      FOREIGN KEY (reversal_of_tx_id) REFERENCES employee_loan_transactions(id) ON DELETE RESTRICT
    );
    -- Enforce at DB level: no duplicate non-reversed Salary Deduction for the same loan + payroll.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_loan_tx_unique_salary
      ON employee_loan_transactions(loan_id, related_salary_id)
      WHERE tx_type = 'Salary Deduction' AND related_salary_id IS NOT NULL AND is_reversed = 0;
    CREATE INDEX IF NOT EXISTS idx_loan_tx_loan ON employee_loan_transactions(loan_id);
    CREATE INDEX IF NOT EXISTS idx_loan_tx_emp ON employee_loan_transactions(employee_id);
    CREATE INDEX IF NOT EXISTS idx_loan_tx_date ON employee_loan_transactions(tx_date);
  `);
}
var DEFAULT_SUPPLIER_CATEGORIES = [
  ["Paper & Board", "Art paper, bleach board, kraft, sticker, and offset stocks"],
  ["Inks & Chemicals", "CMYK offset inks, Pantone spot inks, solvents, and washes"],
  ["Pre-Press & Plates", "CTP plates, film, chemicals, and pre-press consumables"],
  ["Finishing Supplies", "Lamination rolls, foils, UV varnish, binding wires, and die rules"],
  ["Packaging Materials", "Cartons, corrugated boxes, shrink wrap, tape, and strapping"],
  ["Machine Parts & Maintenance", "Spare rollers, blankets, blades, lubricants, and service parts"],
  ["General Supplies", "General workshop and commercial press materials"]
];
var DEFAULT_UNITS = [
  ["Pcs", "Individual pieces or items"],
  ["Box", "Boxes"],
  ["Bundle", "Bundled sheets or stacks"],
  ["Ream", "Standard 500-sheet paper ream"],
  ["Sheet", "Single sheets"],
  ["Kg", "Weight in kilograms"],
  ["Meter", "Length in meters"],
  ["Roll", "Paper, vinyl, or film rolls"],
  ["Plate", "Offset printing plates"],
  ["Thousand", "Quantities per 1,000"],
  ["Impression", "Press impressions"],
  ["Copies", "Printed copies"],
  ["Pages", "Book or catalogue pages"],
  ["Sets", "Matched sets"],
  ["Books", "Bound books or pads"],
  ["Cards", "Visiting or invitation cards"],
  ["Invitations", "Invitation card units"],
  ["Gram", "Weight in grams"],
  ["Feet", "Length in feet"],
  ["Inch", "Length in inches"],
  ["Packets", "Packed quantities"],
  ["Dozen", "Sets of 12"],
  ["Pack", "Multi-item packs"],
  ["Liter", "Liquid volume in liters"],
  ["Bottle", "Ink or chemical bottles"],
  ["Carton", "Master cartons"]
];
function writeAuditLog(user, action, entityType, entityId, details) {
  const db = getDb();
  db.prepare(
    `INSERT INTO audit_logs (user_id, username, action, entity_type, entity_id, details)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(user.id ?? null, user.username, action, entityType, String(entityId), details);
}
function createDatabaseBackup(createdBy, notes = "") {
  const db = getDb();
  const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
  const filename = `usprintings-backup-${stamp}.sqlite`;
  const targetPath = path.resolve(BACKUP_DIR, filename);
  if (!targetPath.startsWith(BACKUP_DIR + path.sep)) {
    throw new Error("Invalid backup target path");
  }
  const escapedPath = targetPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escapedPath}';`);
  const stats = fs.statSync(targetPath);
  const info = db.prepare(
    `INSERT INTO backups (filename, size_bytes, created_by, notes) VALUES (?, ?, ?, ?)`
  ).run(filename, stats.size, createdBy, notes);
  const row = db.prepare(`SELECT * FROM backups WHERE id = ?`).get(Number(info.lastInsertRowid));
  return row;
}
function restoreDatabaseFromBackup(sourceFilePath, restoredBy, sourceLabel) {
  const verification = verifyBackupFile(sourceFilePath);
  if (!verification.ok) {
    throw new Error(`Backup verification failed: ${verification.status}`);
  }
  const safety = createDatabaseBackup(restoredBy, `Auto safety backup before restoring ${sourceLabel}`);
  const currentDb = getDb();
  try {
    currentDb.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  } catch {
  }
  closeDb();
  for (const suffix of ["-wal", "-shm"]) {
    const sidecar = `${DB_PATH}${suffix}`;
    if (fs.existsSync(sidecar)) {
      fs.unlinkSync(sidecar);
    }
  }
  const tmpTarget = `${DB_PATH}.restoring`;
  fs.copyFileSync(sourceFilePath, tmpTarget);
  fs.renameSync(tmpTarget, DB_PATH);
  const reopened = getDb();
  const ic = verifyLiveDatabaseIntegrity();
  if (!ic.ok) {
    closeDb();
    const safetyPath = path.resolve(BACKUP_DIR, safety.filename);
    if (fs.existsSync(safetyPath)) {
      for (const suffix of ["-wal", "-shm"]) {
        const sidecar = `${DB_PATH}${suffix}`;
        if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
      }
      fs.copyFileSync(safetyPath, tmpTarget);
      fs.renameSync(tmpTarget, DB_PATH);
      getDb();
    }
    throw new Error(`Restored database failed integrity check (${ic.status}). Reverted automatically to ${safety.filename}.`);
  }
  reopened.prepare(
    `INSERT INTO audit_logs (user_id, username, action, entity_type, entity_id, details)
       VALUES (NULL, ?, 'RESTORE', 'Database', ?, ?)`
  ).run(restoredBy, sourceLabel, `Restored from ${sourceLabel}. Safety backup saved as ${safety.filename}`);
  return {
    safetyBackupFilename: safety.filename,
    restoredTables: verification.tables.length,
    verificationStatus: ic.status
  };
}
function syncDocumentSequences(dbOverride) {
  const db = dbOverride || getDb();
  const specs = [
    { key: "customer", settingPrefix: "prefix_customer", defaultPrefix: "CUST", table: "customers", column: "customer_code" },
    { key: "job_order", settingPrefix: "prefix_job_order", defaultPrefix: "JO", table: "job_orders", column: "order_number" },
    { key: "invoice", settingPrefix: "prefix_invoice", defaultPrefix: "INV", table: "invoices", column: "invoice_number" },
    { key: "machine_slip", settingPrefix: "prefix_machine_slip", defaultPrefix: "MS", table: "machine_slips", column: "slip_number" },
    { key: "payment", settingPrefix: "prefix_payment", defaultPrefix: "REC", table: "payments", column: "receipt_number" },
    { key: "expense", settingPrefix: "prefix_expense", defaultPrefix: "EXP", table: "expenses", column: "expense_number" },
    { key: "purchase", settingPrefix: "prefix_purchase", defaultPrefix: "PO", table: "purchases", column: "purchase_number" },
    { key: "supplier", settingPrefix: "prefix_supplier", defaultPrefix: "SUP", table: "suppliers", column: "supplier_code" },
    { key: "employee", settingPrefix: "prefix_employee", defaultPrefix: "EMP", table: "employees", column: "employee_code" },
    { key: "adjustment", settingPrefix: "prefix_adjustment", defaultPrefix: "ADJ", table: "ledger_adjustments", column: "adjustment_number" },
    { key: "supplier_payment", settingPrefix: "prefix_supplier_payment", defaultPrefix: "SPY", table: "supplier_payments", column: "payment_number" }
  ];
  const getSetting = db.prepare(`SELECT setting_value FROM company_settings WHERE setting_key = ?`);
  const upsert = db.prepare(`
    INSERT INTO document_sequences (seq_key, prefix, padding, separator, include_year, last_value)
    VALUES (?, ?, 4, '-', 0, ?)
    ON CONFLICT(seq_key) DO UPDATE SET
      last_value = MAX(document_sequences.last_value, excluded.last_value)
  `);
  for (const s of specs) {
    const prefRow = getSetting.get(s.settingPrefix);
    const prefix = String(prefRow?.setting_value || s.defaultPrefix).trim() || s.defaultPrefix;
    const rows = db.prepare(`SELECT ${s.column} AS code FROM ${s.table}`).all();
    let maxNum = 0;
    for (const r of rows) {
      const m = String(r.code || "").match(/(\d+)$/);
      if (m) {
        const val = parseInt(m[1], 10);
        if (Number.isFinite(val) && val > maxNum) maxNum = val;
      }
    }
    const maxIdRow = db.prepare(`SELECT COALESCE(MAX(id), 0) AS m FROM ${s.table}`).get();
    upsert.run(s.key, prefix, Math.max(maxNum, Number(maxIdRow?.m ?? 0)));
  }
}
function allocateDocumentNumber(seqKey, table, column, fallbackPrefix, dbOverride) {
  const db = dbOverride || getDb();
  let row = db.prepare(`SELECT * FROM document_sequences WHERE seq_key = ?`).get(seqKey);
  if (!row) {
    syncDocumentSequences(db);
    row = db.prepare(`SELECT * FROM document_sequences WHERE seq_key = ?`).get(seqKey);
  }
  const prefix = row?.prefix || fallbackPrefix;
  const padding = Math.max(3, Math.min(8, Number(row?.padding ?? 4)));
  const separator = row?.separator ?? "-";
  const includeYear = Number(row?.include_year ?? 0) === 1;
  const yearPart = includeYear ? `${(/* @__PURE__ */ new Date()).getFullYear()}${separator}` : "";
  let nextVal = Number(row?.last_value ?? 0) + 1;
  let candidate = `${prefix}${separator}${yearPart}${String(nextVal).padStart(padding, "0")}`;
  while (db.prepare(`SELECT 1 FROM ${table} WHERE ${column} = ?`).get(candidate)) {
    nextVal += 1;
    candidate = `${prefix}${separator}${yearPart}${String(nextVal).padStart(padding, "0")}`;
  }
  db.prepare(
    `INSERT INTO document_sequences (seq_key, prefix, padding, separator, include_year, last_value, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(seq_key) DO UPDATE SET last_value = excluded.last_value, updated_at = datetime('now')`
  ).run(seqKey, prefix, padding, separator, includeYear ? 1 : 0, nextVal);
  return candidate;
}

// server/seed.ts
var DEFAULT_PERMISSIONS = [
  { code: "dashboard.view", module: "Dashboard", label: "View business dashboard & KPIs" },
  { code: "customers.view", module: "Customers", label: "View customers and profiles" },
  { code: "customers.manage", module: "Customers", label: "Add, edit, export & archive customers" },
  { code: "customers.delete", module: "Customers", label: "Delete unlinked customers" },
  { code: "orders.manage", module: "Job Orders", label: "Create and update job orders & slips" },
  { code: "invoices.manage", module: "Invoices", label: "Create and manage invoices" },
  { code: "payments.manage", module: "Payments", label: "Record customer payments & adjustments" },
  { code: "expenses.manage", module: "Expenses", label: "Record expenses, suppliers & purchases" },
  { code: "employees.manage", module: "HR & Payroll", label: "Manage employees and HR records" },
  { code: "attendance.manage", module: "HR & Payroll", label: "Mark, edit, and report employee attendance" },
  { code: "leaves.manage", module: "HR & Payroll", label: "Manage, approve, and reject employee leaves" },
  { code: "overtime.manage", module: "HR & Payroll", label: "Manage, approve, and edit employee overtime" },
  { code: "salaries.view", module: "HR & Payroll", label: "View & process employee salaries" },
  { code: "salaries.edit", module: "HR & Payroll", label: "Edit employee salaries, deductions, and adjustments" },
  { code: "salaries.approve", module: "HR & Payroll", label: "Approve, finalize, lock, and unlock monthly payroll" },
  { code: "reports.view", module: "Reports", label: "View and export financial reports" },
  { code: "settings.manage", module: "Settings", label: "Configure company settings & master data" },
  { code: "backups.manage", module: "Backup & Restore", label: "Create and download database backups" },
  { code: "users.manage", module: "Users & Permissions", label: "Manage user accounts and roles" }
];
var DEFAULT_SETTINGS = {
  company_name: "US PRINTINGS",
  tagline: "Customized Printing Solutions",
  logo_url: "",
  address: "Plot 14-B, Industrial Printing Market, Lahore, Pakistan",
  phone: "+92 42 3578 4410",
  whatsapp: "+92 300 845 2190",
  email: "info@usprintings.com.pk",
  ntn_number: "4182904-6",
  invoice_footer: "Thank you for choosing US Printings. Goods once printed to approved proof cannot be returned.",
  currency: "PKR",
  date_format: "DD MMM YYYY",
  prefix_customer: "CUST",
  prefix_job_order: "JO",
  prefix_invoice: "INV",
  prefix_payment: "REC",
  prefix_expense: "EXP",
  prefix_purchase: "PO",
  prefix_machine_slip: "MS",
  prefix_adjustment: "ADJ",
  prefix_supplier_payment: "SPY",
  theme: "light",
  default_printer: "HP LaserJet Pro M404dn (Office)",
  db_mode: "SQLite Central Service (LAN-Ready)",
  lan_server_port: "3000",
  auto_backup_enabled: "0",
  auto_backup_interval_hours: "24",
  auto_backup_last_run: "",
  attendance_office_start: "09:00",
  attendance_office_end: "17:00",
  attendance_break_minutes: "0",
  attendance_grace_minutes: "15",
  attendance_standard_hours: "8",
  // Extended Employee & Payroll Global Defaults
  salary_default_type: "Monthly",
  salary_working_days: "30",
  overtime_divisor: "6",
  late_deduction_divisor: "8",
  leave_deduction_days: "1",
  attendance_weekly_holidays: "Sunday",
  late_deduction_enabled: "1",
  late_deduction_mode: "per_hour",
  late_rate_per_minute: "0",
  late_rate_per_hour: "0",
  repeated_late_count: "3",
  repeated_late_penalty_days: "0.5",
  overtime_enabled: "1",
  overtime_normal_multiplier: "1",
  overtime_holiday_multiplier: "1",
  overtime_normal_rate_override: "0",
  overtime_holiday_rate_override: "0",
  overtime_require_approval: "0",
  leave_casual_annual_quota: "10",
  leave_sick_annual_quota: "8",
  leave_annual_quota: "14",
  leave_paid_deducts_salary: "0",
  leave_unpaid_deducts_daily: "1",
  half_day_deduction_factor: "0.5",
  half_day_hours_threshold: "0.6",
  bonus_default_enabled: "1",
  bonus_default_amount: "0",
  bonus_default_label: "Performance Bonus",
  advance_salary_enabled: "1",
  advance_max_percent: "50",
  advance_auto_deduct: "1",
  other_deduction_default_label: "Other Authorized Deduction",
  other_deduction_default_amount: "0",
  salary_require_approval: "1"
};
var DEFAULT_EXPENSE_CATEGORIES = [
  ["Raw Materials", "Paper, board, inks, plates, and lamination rolls"],
  ["Utilities", "Electricity, gas, water, and generator fuel"],
  ["Maintenance", "Press servicing, rollers, blankets, and spare parts"],
  ["Salaries", "Staff wages, payroll, and bonuses"],
  ["Rent", "Press floor lease and storage warehouse rent"],
  ["Delivery", "Local cargo, rider dispatch, and freight charges"],
  ["Office & Admin", "Stationery, software, and internet bills"]
];
var DEFAULT_PAYMENT_METHODS = ["Cash", "Bank Transfer", "JazzCash", "Easypaisa", "Cheque", "Online"];
function seedInitialData() {
  const db = getDb();
  withTransaction((tx) => {
    const insertPerm = tx.prepare(
      `INSERT OR IGNORE INTO permissions (code, module, label) VALUES (?, ?, ?)`
    );
    for (const p of DEFAULT_PERMISSIONS) {
      insertPerm.run(p.code, p.module, p.label);
    }
    const insertRole = tx.prepare(
      `INSERT OR IGNORE INTO roles (name, description, is_system) VALUES (?, ?, ?)`
    );
    insertRole.run("Administrator", "Full system access across all ERP modules, settings, backups, and user controls.", 1);
    insertRole.run("Manager", "Supervises operations, customers, job orders, invoices, expenses, staff, and reports.", 1);
    insertRole.run("Accountant", "Manages invoices, payments, customer ledgers, expenses, purchases, salaries, and reports.", 1);
    insertRole.run("Sales & Front Desk", "Manages customers, job orders, invoices, and customer payment intake.", 1);
    insertRole.run("Machine Operator", "Views assigned production jobs, machines, and shop-floor slips without financial data.", 1);
    insertRole.run("Production Operator", "Views job orders, machines, paper specs, machine slips, and updates production stages.", 1);
    insertRole.run("Employee", "Limited self-service access to dashboard and own operational tasks.", 1);
    const allPerms = tx.prepare(`SELECT id, code FROM permissions`).all();
    const permByCode = /* @__PURE__ */ new Map();
    for (const p of allPerms) permByCode.set(String(p.code), Number(p.id));
    const grant = tx.prepare(
      `INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)`
    );
    const getRoleId = (name) => {
      const row = tx.prepare(`SELECT id FROM roles WHERE name = ?`).get(name);
      return Number(row?.id);
    };
    const adminId = getRoleId("Administrator");
    for (const pid of permByCode.values()) grant.run(adminId, pid);
    const managerId = getRoleId("Manager");
    for (const code of ["dashboard.view", "customers.view", "customers.manage", "orders.manage", "invoices.manage", "payments.manage", "expenses.manage", "employees.manage", "attendance.manage", "leaves.manage", "overtime.manage", "reports.view"]) {
      const pid = permByCode.get(code);
      if (pid) grant.run(managerId, pid);
    }
    const accountantId = getRoleId("Accountant");
    for (const code of ["dashboard.view", "customers.view", "invoices.manage", "payments.manage", "expenses.manage", "employees.manage", "attendance.manage", "leaves.manage", "overtime.manage", "salaries.view", "salaries.edit", "reports.view"]) {
      const pid = permByCode.get(code);
      if (pid) grant.run(accountantId, pid);
    }
    const salesId = getRoleId("Sales & Front Desk");
    for (const code of ["dashboard.view", "customers.view", "customers.manage", "orders.manage", "invoices.manage", "payments.manage"]) {
      const pid = permByCode.get(code);
      if (pid) grant.run(salesId, pid);
    }
    const machineOpId = getRoleId("Machine Operator");
    for (const code of ["dashboard.view", "orders.manage"]) {
      const pid = permByCode.get(code);
      if (pid) grant.run(machineOpId, pid);
    }
    const prodId = getRoleId("Production Operator");
    for (const code of ["dashboard.view", "customers.view", "orders.manage"]) {
      const pid = permByCode.get(code);
      if (pid) grant.run(prodId, pid);
    }
    const empId = getRoleId("Employee");
    for (const code of ["dashboard.view"]) {
      const pid = permByCode.get(code);
      if (pid) grant.run(empId, pid);
    }
    const insertSetting = tx.prepare(
      `INSERT OR IGNORE INTO company_settings (setting_key, setting_value) VALUES (?, ?)`
    );
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
      insertSetting.run(k, v);
    }
    syncDocumentSequences(tx);
    const insertExpCat = tx.prepare(
      `INSERT OR IGNORE INTO expense_categories (name, description) VALUES (?, ?)`
    );
    for (const [name, desc] of DEFAULT_EXPENSE_CATEGORIES) {
      insertExpCat.run(name, desc);
    }
    const insertPayMethod = tx.prepare(
      `INSERT OR IGNORE INTO payment_methods (name) VALUES (?)`
    );
    for (const method of DEFAULT_PAYMENT_METHODS) {
      insertPayMethod.run(method);
    }
    const ensureCount = (table) => Number(tx.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get()?.c ?? 0);
    if (ensureCount("machine_categories") === 0) {
      const mCatStmt = tx.prepare(`INSERT INTO machine_categories (name, description) VALUES (?, ?)`);
      mCatStmt.run("Offset Printing", "Sheet-fed multi-colour commercial offset presses");
      mCatStmt.run("Digital Printing", "Short-run laser and variable data presses");
      mCatStmt.run("Finishing & Binding", "Cutting, lamination, die-cutting, and binding equipment");
      mCatStmt.run("Wide Format", "Flex, vinyl, and banner solvent/UV printers");
    }
    if (ensureCount("product_categories") === 0) {
      const pCatStmt = tx.prepare(`INSERT INTO product_categories (name, description) VALUES (?, ?)`);
      pCatStmt.run("Commercial Print", "Brochures, flyers, catalogues, and letterheads");
      pCatStmt.run("Packaging & Boxes", "Folding cartons, mono cartons, and rigid boxes");
      pCatStmt.run("Corporate Stationery", "Business cards, envelopes, folders, and diaries");
      pCatStmt.run("Books & Publishing", "Annual reports, magazines, calendars, and notebooks");
      pCatStmt.run("Labels & Stickers", "Die-cut product labels, vinyl decals, and barcodes");
    }
    if (ensureCount("paper_types") === 0) {
      const paperStmt = tx.prepare(`INSERT INTO paper_types (name, description) VALUES (?, ?)`);
      for (const [name, desc] of [
        ["Art Paper (Gloss/Matte)", "Coated smooth stock for brochures and catalogues"],
        ["Art Card", "Heavy coated card for covers, folders, and cards"],
        ["Bleach Board (FBB)", "Food & pharma grade folding box board"],
        ["Offset Paper (Woodfree)", "Uncoated bright white writing/letterhead paper"],
        ["Kraft Board", "Natural brown eco-friendly packaging board"],
        ["Sticker Paper (Mirror Coat)", "Adhesive-backed label stock"]
      ]) paperStmt.run(name, desc);
    }
    if (ensureCount("gsm_options") === 0) {
      const gsmStmt = tx.prepare(`INSERT INTO gsm_options (name, gsm_value, description) VALUES (?, ?, ?)`);
      for (const [name, val, desc] of [
        ["80 GSM", 80, "Standard letterhead and inner text pages"],
        ["100 GSM", 100, "Premium stationery and invoice books"],
        ["128 GSM", 128, "Flyers, leaflets, and light brochures"],
        ["150 GSM", 150, "High-grade brochures and magazine spreads"],
        ["250 GSM", 250, "Light box covers and catalogue jackets"],
        ["300 GSM", 300, "Heavy cartons, invitations, and table tents"],
        ["350 GSM", 350, "Premium business cards and presentation folders"]
      ]) gsmStmt.run(name, val, desc);
    }
    if (ensureCount("paper_sizes") === 0) {
      const sizeStmt = tx.prepare(`INSERT INTO paper_sizes (name, dimensions, description) VALUES (?, ?, ?)`);
      for (const [name, dim, desc] of [
        ["A4", "210 \xD7 297 mm", "Standard letterhead and flyer size"],
        ["A3", "297 \xD7 420 mm", "Posters and spread proofs"],
        ["A5", "148 \xD7 210 mm", "Handbills, booklets, and pads"],
        ["20 \xD7 30 in", "508 \xD7 762 mm", "Standard commercial offset sheet"],
        ["23 \xD7 36 in", "584 \xD7 914 mm", "Large press packaging sheet"],
        ["25 \xD7 36 in", "635 \xD7 914 mm", "Extended box & catalogue sheet"]
      ]) sizeStmt.run(name, dim, desc);
    }
    if (ensureCount("printing_colours") === 0) {
      const colStmt = tx.prepare(`INSERT INTO printing_colours (name, description) VALUES (?, ?)`);
      for (const [name, desc] of [
        ["4+4 CMYK (Double Side)", "Full process colour front and back"],
        ["4+0 CMYK (Single Side)", "Full process colour one side only"],
        ["4+4 CMYK + Pantone Spot", "Process colour plus brand spot ink"],
        ["2+0 Two Colour", "Cost-effective corporate stationery run"],
        ["1+1 Black & White", "Single black ink double-sided run"]
      ]) colStmt.run(name, desc);
    }
    if (ensureCount("finishing_options") === 0) {
      const finStmt = tx.prepare(`INSERT INTO finishing_options (name, base_rate, description) VALUES (?, ?, ?)`);
      for (const [name, rate, desc] of [
        ["Matte Lamination", 4.5, "Velvet non-reflective protective film"],
        ["Gloss Lamination", 4, "High-shine moisture-resistant coating"],
        ["Spot UV + Matte", 8, "Raised glossy highlights over matte stock"],
        ["Die-Cutting & Creasing", 3.5, "Custom contour cutting and fold scoring"],
        ["Gold / Silver Foil Stamping", 11, "Metallic hot foil brand accents"],
        ["Perfect Binding", 22, "Glued spine book and catalogue finishing"],
        ["Saddle Stitching", 6.5, "Center-stapled booklet binding"]
      ]) finStmt.run(name, rate, desc);
    }
  });
}

// server/auth.ts
import crypto from "node:crypto";
var SESSION_DURATION_HOURS = 24;
function hashPassword(password, existingSalt) {
  const salt = existingSalt || crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return { hash: derived, salt };
}
function verifyPassword(password, storedHash, salt) {
  const derived = crypto.scryptSync(password, salt, 64);
  const stored = Buffer.from(storedHash, "hex");
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}
function hashSessionToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}
function createSession(userId) {
  const db = getDb();
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_DURATION_HOURS * 60 * 60 * 1e3).toISOString();
  db.prepare(`DELETE FROM sessions WHERE expires_at <= ?`).run((/* @__PURE__ */ new Date()).toISOString());
  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)`
  ).run(tokenHash, userId, expiresAt);
  return rawToken;
}
function revokeSession(tokenHash) {
  const db = getDb();
  db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(tokenHash);
}
function revokeUserSessions(userId) {
  const db = getDb();
  db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(userId);
}
function loadUserWithPermissions(userId) {
  const db = getDb();
  const userRow = db.prepare(
    `SELECT u.id, u.username, u.full_name, u.email, u.role_id, r.name AS role_name,
              u.is_active, u.last_login_at, u.created_at
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ?`
  ).get(userId);
  if (!userRow) return null;
  const permRows = db.prepare(
    `SELECT p.code
       FROM role_permissions rp
       JOIN permissions p ON p.id = rp.permission_id
       WHERE rp.role_id = ?
       ORDER BY p.code ASC`
  ).all(Number(userRow.role_id));
  return {
    id: Number(userRow.id),
    username: String(userRow.username),
    full_name: String(userRow.full_name),
    email: String(userRow.email),
    role_id: Number(userRow.role_id),
    role_name: String(userRow.role_name),
    permissions: permRows.map((p) => String(p.code)),
    is_active: Number(userRow.is_active),
    last_login_at: userRow.last_login_at ? String(userRow.last_login_at) : null,
    created_at: String(userRow.created_at)
  };
}
function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    res.status(401).json({ error: "Authentication required" });
    return;
  }
  const rawToken = match[1].trim();
  const tokenHash = hashSessionToken(rawToken);
  const db = getDb();
  const session = db.prepare(`SELECT user_id, expires_at FROM sessions WHERE token_hash = ?`).get(tokenHash);
  if (!session || String(session.expires_at) <= (/* @__PURE__ */ new Date()).toISOString()) {
    if (session) {
      db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(tokenHash);
    }
    res.status(401).json({ error: "Session expired. Please sign in again." });
    return;
  }
  const user = loadUserWithPermissions(Number(session.user_id));
  if (!user || user.is_active !== 1) {
    res.status(403).json({ error: "Account is disabled or unavailable" });
    return;
  }
  req.authUser = user;
  req.sessionTokenHash = tokenHash;
  next();
}
function requirePermission(permissionCode) {
  return (req, res, next) => {
    const user = req.authUser;
    if (!user) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (user.role_name === "Administrator" || user.permissions.includes(permissionCode)) {
      next();
      return;
    }
    res.status(403).json({ error: `Permission denied: requires ${permissionCode}` });
  };
}
function requireAnyPermission(permissionCodes) {
  return (req, res, next) => {
    const user = req.authUser;
    if (!user) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    if (user.role_name === "Administrator" || permissionCodes.some((code) => user.permissions.includes(code))) {
      next();
      return;
    }
    res.status(403).json({ error: `Permission denied: requires one of ${permissionCodes.join(", ")}` });
  };
}
function syncEnvAdminAccount() {
  const envPassword = process.env.ADMIN_PASSWORD?.trim();
  if (!envPassword) return;
  const envUsername = (process.env.ADMIN_USERNAME?.trim() || "admin").toLowerCase();
  const db = getDb();
  const adminRole = db.prepare(`SELECT id FROM roles WHERE name = 'Administrator'`).get();
  if (!adminRole) return;
  const { hash, salt } = hashPassword(envPassword);
  const existing = db.prepare(`SELECT id FROM users WHERE lower(username) = ?`).get(envUsername);
  if (existing) {
    db.prepare(
      `UPDATE users SET password_hash = ?, password_salt = ?, role_id = ?, is_active = 1, updated_at = datetime('now') WHERE id = ?`
    ).run(hash, salt, Number(adminRole.id), Number(existing.id));
  } else {
    db.prepare(
      `INSERT INTO users (username, full_name, email, password_hash, password_salt, role_id, is_active)
       VALUES (?, ?, ?, ?, ?, ?, 1)`
    ).run(envUsername, "System Administrator", "", hash, salt, Number(adminRole.id));
  }
}

// server/routes.ts
import fs2 from "node:fs";
import os from "node:os";
import path3 from "node:path";
import { Router } from "express";
import { z as z3 } from "zod";

// server/demoData.ts
import crypto2 from "node:crypto";

// src/lib/erpMath.ts
function calculatePendingBalance(openingBalance, totalInvoiced, totalPaid, debitAdjustments = 0, creditAdjustments = 0) {
  const result = (Number(openingBalance) || 0) + (Number(totalInvoiced) || 0) + (Number(debitAdjustments) || 0) - (Number(creditAdjustments) || 0) - (Number(totalPaid) || 0);
  return Math.round(result * 100) / 100;
}
function calculateProfit(sales, expenses, purchases = 0) {
  return Math.round(((Number(sales) || 0) - (Number(purchases) || 0) - (Number(expenses) || 0)) * 100) / 100;
}
function deriveInvoiceStatus(totalAmount, paidAmount, cancelled = false) {
  if (cancelled) return "Cancelled";
  const total = Number(totalAmount) || 0;
  const paid = Number(paidAmount) || 0;
  if (total <= 0) return "Paid";
  if (paid >= total - 5e-3) return "Paid";
  if (paid > 0) return "Partially Paid";
  return "Unpaid";
}
function calculateSalaryTotals(input) {
  const base = Math.max(0, Number(input.baseSalary) || 0);
  const bonus = Math.max(0, Number(input.bonus) || 0);
  const advance = Math.max(0, Number(input.advanceAmount) || 0);
  const deductions = Math.max(0, Number(input.deductions) || 0);
  const paid = Math.max(0, Number(input.paidAmount) || 0);
  const netPayable = Math.max(0, Math.round((base + bonus - advance - deductions) * 100) / 100);
  const remainingSalary = Math.max(0, Math.round((netPayable - paid) * 100) / 100);
  let status = "Pending";
  if (netPayable <= 0 || paid >= netPayable - 5e-3) {
    status = "Paid";
  } else if (paid > 0) {
    status = "Partially Paid";
  }
  return { netPayable, remainingSalary, status };
}
function buildCustomerLedger(openingBalance, registrationDate, invoices, payments, adjustments = [], jobOrders = []) {
  const rawEvents = [];
  rawEvents.push({
    id: "opening",
    date: registrationDate || "2026-01-01",
    sortOrder: 0,
    ref_number: "OPEN-BAL",
    entry_type: "Opening Balance",
    description: "Brought forward opening account balance",
    debit: openingBalance > 0 ? openingBalance : 0,
    credit: openingBalance < 0 ? Math.abs(openingBalance) : 0
  });
  for (const jo of jobOrders) {
    if (jo.status === "Cancelled") continue;
    rawEvents.push({
      id: `jo-${jo.id}`,
      date: jo.order_date,
      sortOrder: 1,
      ref_number: jo.order_number,
      entry_type: "Job Order",
      description: `Order booked (memo): ${jo.product_name} \xB7 ${jo.status} (Est. ${jo.total_amount.toLocaleString()})`,
      debit: 0,
      credit: 0,
      is_memo: true
    });
  }
  for (const inv of invoices) {
    if (inv.status === "Cancelled" || inv.status === "Void") continue;
    rawEvents.push({
      id: `inv-${inv.id}`,
      date: inv.invoice_date,
      sortOrder: 2,
      ref_number: inv.invoice_number,
      entry_type: "Invoice",
      description: inv.notes?.trim() ? `Sales invoice \u2014 ${inv.notes.trim()}` : "Sales invoice issued",
      debit: Number(inv.total_amount) || 0,
      credit: 0
    });
  }
  for (const adj of adjustments) {
    const amt = Math.max(0, Number(adj.amount) || 0);
    rawEvents.push({
      id: `adj-${adj.id}`,
      date: adj.adjustment_date,
      sortOrder: 3,
      ref_number: adj.adjustment_number,
      entry_type: adj.type === "Debit" ? "Debit Adjustment" : "Credit Adjustment",
      description: adj.reason?.trim() || `${adj.type} adjustment posted`,
      debit: adj.type === "Debit" ? amt : 0,
      credit: adj.type === "Credit" ? amt : 0
    });
  }
  for (const pay of payments) {
    rawEvents.push({
      id: `pay-${pay.id}`,
      date: pay.payment_date,
      sortOrder: 4,
      ref_number: pay.receipt_number,
      entry_type: "Payment",
      description: `Payment via ${pay.method}${pay.reference_no ? ` (${pay.reference_no})` : ""}`,
      debit: 0,
      credit: Number(pay.amount) || 0
    });
  }
  rawEvents.sort((a, b) => {
    const d = a.date.localeCompare(b.date);
    if (d !== 0) return d;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.ref_number.localeCompare(b.ref_number);
  });
  let running = 0;
  return rawEvents.map((ev) => {
    running = Math.round((running + ev.debit - ev.credit) * 100) / 100;
    return {
      id: ev.id,
      date: ev.date,
      ref_number: ev.ref_number,
      entry_type: ev.entry_type,
      description: ev.description,
      debit: ev.debit,
      credit: ev.credit,
      balance: running,
      is_memo: ev.is_memo
    };
  });
}
function buildSupplierLedger(openingBalance, createdDate, purchases, payments) {
  const events = [];
  events.push({
    id: "sup-open",
    date: createdDate.slice(0, 10) || "2026-01-01",
    sortOrder: 0,
    ref_number: "OPEN-BAL",
    entry_type: "Opening Balance",
    description: "Brought forward payable balance",
    debit: openingBalance > 0 ? openingBalance : 0,
    credit: openingBalance < 0 ? Math.abs(openingBalance) : 0
  });
  for (const pu of purchases) {
    if (pu.status === "Cancelled") continue;
    events.push({
      id: `pu-${pu.id}`,
      date: pu.purchase_date,
      sortOrder: 1,
      ref_number: pu.purchase_number,
      entry_type: "Purchase",
      description: pu.item_description,
      debit: Number(pu.total_amount) || 0,
      credit: 0
    });
  }
  for (const pay of payments) {
    events.push({
      id: `spay-${pay.id}`,
      date: pay.payment_date,
      sortOrder: 2,
      ref_number: pay.payment_number,
      entry_type: "Payment",
      description: `Paid via ${pay.method}${pay.reference_no ? ` (${pay.reference_no})` : ""}`,
      debit: 0,
      credit: Number(pay.amount) || 0
    });
  }
  events.sort((a, b) => {
    const d = a.date.localeCompare(b.date);
    if (d !== 0) return d;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.ref_number.localeCompare(b.ref_number);
  });
  let running = 0;
  return events.map((ev) => {
    running = Math.round((running + ev.debit - ev.credit) * 100) / 100;
    return {
      id: ev.id,
      date: ev.date,
      ref_number: ev.ref_number,
      entry_type: ev.entry_type,
      description: ev.description,
      debit: ev.debit,
      credit: ev.credit,
      balance: running
    };
  });
}
function calculateJobOrderTotal(quantity, unitPrice) {
  const q = Math.max(0, Number(quantity) || 0);
  const p = Math.max(0, Number(unitPrice) || 0);
  return Math.round(q * p * 100) / 100;
}
function calculateOrderFinancials(items, discountAmount, advanceReceived) {
  const subtotal = Math.round(
    items.reduce((sum, it) => sum + calculateJobOrderTotal(it.quantity, it.unit_rate), 0) * 100
  ) / 100;
  const discount = Math.max(0, Math.min(subtotal, Number(discountAmount) || 0));
  const total = Math.max(0, Math.round((subtotal - discount) * 100) / 100);
  const advance = Math.max(0, Number(advanceReceived) || 0);
  const remaining = Math.round((total - advance) * 100) / 100;
  return { subtotal, discount, total, advance, remaining };
}
function canSafelyDeleteCustomer(linkedCounts) {
  const total = linkedCounts.jobOrders + linkedCounts.invoices + linkedCounts.payments;
  if (total === 0) {
    return { allowed: true, reason: "" };
  }
  const parts = [];
  if (linkedCounts.jobOrders > 0) parts.push(`${linkedCounts.jobOrders} job order(s)`);
  if (linkedCounts.invoices > 0) parts.push(`${linkedCounts.invoices} invoice(s)`);
  if (linkedCounts.payments > 0) parts.push(`${linkedCounts.payments} payment(s)`);
  return {
    allowed: false,
    reason: `Cannot delete customer with linked ${parts.join(", ")}. Mark the customer as Inactive instead to preserve accounting history.`
  };
}

// server/demoData.ts
var DEMO_TRACKED_TABLES = [
  "payments",
  "machine_slips",
  "production_history",
  "invoice_items",
  "invoices",
  "job_order_items",
  "job_orders",
  "supplier_payments",
  "purchases",
  "expenses",
  "salary_payments",
  "employees",
  "suppliers",
  "customers",
  "products",
  "machines"
];
function isoDateDaysAgo(daysAgo) {
  const d = /* @__PURE__ */ new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - daysAgo);
  return d.toISOString().slice(0, 10);
}
function monthLabelDaysAgo(daysAgo) {
  const d = /* @__PURE__ */ new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - daysAgo);
  return d.toLocaleString("en-US", { month: "long", year: "numeric" });
}
function ensureDemoTrackingTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS demo_records (
      table_name TEXT NOT NULL,
      row_id INTEGER NOT NULL,
      batch_id TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (table_name, row_id)
    );
    CREATE INDEX IF NOT EXISTS idx_demo_records_table ON demo_records(table_name);
  `);
}
function tableExists(db, name) {
  const row = db.prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name);
  return Boolean(row);
}
function getDemoDataStatus(db = getDb()) {
  ensureDemoTrackingTable(db);
  const counts = {};
  let total = 0;
  for (const tbl of DEMO_TRACKED_TABLES) {
    if (!tableExists(db, tbl)) {
      counts[tbl] = 0;
      continue;
    }
    const row = db.prepare(
      `SELECT COUNT(*) AS c
         FROM demo_records dr
         JOIN ${tbl} t ON t.id = dr.row_id
         WHERE dr.table_name = ?`
    ).get(tbl);
    const c = Number(row?.c ?? 0);
    counts[tbl] = c;
    total += c;
  }
  return {
    loaded: total > 0,
    total_records: total,
    counts
  };
}
function seedDemoData(actorUsername = "system") {
  const db = getDb();
  ensureDemoTrackingTable(db);
  const current = getDemoDataStatus(db);
  if (current.loaded) {
    return { already_loaded: true, batch_id: null, status: current };
  }
  const batchId = `DEMO-${crypto2.randomBytes(4).toString("hex").toUpperCase()}`;
  withTransaction((tx) => {
    ensureDemoTrackingTable(tx);
    const trackStmt = tx.prepare(
      `INSERT OR REPLACE INTO demo_records (table_name, row_id, batch_id) VALUES (?, ?, ?)`
    );
    const track = (table, id) => {
      trackStmt.run(table, id, batchId);
    };
    const getCatId = (table, name) => {
      const r = tx.prepare(`SELECT id FROM ${table} WHERE lower(name) = lower(?) LIMIT 1`).get(name);
      return r ? Number(r.id) : null;
    };
    const machineDefs = [
      { code: "MCH-DEMO-01", name: "Heidelberg Speedmaster XL 75 [DEMO]", cat: "Offset Printing", model: "XL 75-4P", cap: "15,000 sheets/hr", status: "Running", op: "Imran Qureshi" },
      { code: "MCH-DEMO-02", name: "Konica Minolta AccurioPress C4080 [DEMO]", cat: "Digital Printing", model: "C4080", cap: "81 ppm SRA3", status: "Operational", op: "Bilal Ahmed" },
      { code: "MCH-DEMO-03", name: "Polar 115 Guillotine Cutter [DEMO]", cat: "Finishing & Binding", model: "N 115 PLUS", cap: "115 cm width", status: "Operational", op: "Naveed Akhtar" },
      { code: "MCH-DEMO-04", name: "Auto Thermal Laminator 390 [DEMO]", cat: "Finishing & Binding", model: "YDFM-390", cap: "1,200 sheets/hr", status: "Running", op: "Waqas Raza" },
      { code: "MCH-DEMO-05", name: "Heidelberg Die-Cutting Press [DEMO]", cat: "Finishing & Binding", model: "SBB 57x82", cap: "3,500 sheets/hr", status: "Maintenance", op: "Kamran Siddiqui" }
    ];
    const machineIds = [];
    const insMachine = tx.prepare(`
      INSERT INTO machines (code, name, category_id, model, capacity, status, assigned_operator, notes, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    for (const m of machineDefs) {
      const info = insMachine.run(
        m.code,
        m.name,
        getCatId("machine_categories", m.cat),
        m.model,
        m.cap,
        m.status,
        m.op,
        "DEMO test machine record"
      );
      const id = Number(info.lastInsertRowid);
      machineIds.push(id);
      track("machines", id);
    }
    const productDefs = [
      { code: "PRD-DEMO-01", name: "Visiting Cards [DEMO]", cat: "Corporate Stationery", unit: "pcs", rate: 4.5, paper: "Art Card", gsm: "300 GSM", size: "3.5x2 in", color: "4+4 CMYK", finish: "Matte Lamination", sides: "Double Side" },
      { code: "PRD-DEMO-02", name: "Letterheads [DEMO]", cat: "Corporate Stationery", unit: "pcs", rate: 12, paper: "Offset Paper", gsm: "100 GSM", size: "A4", color: "4+0 CMYK", finish: "Cutting", sides: "Single Side" },
      { code: "PRD-DEMO-03", name: "Envelopes [DEMO]", cat: "Corporate Stationery", unit: "pcs", rate: 18, paper: "Offset Paper", gsm: "120 GSM", size: "DL / 9x4 in", color: "4+0 CMYK", finish: "Die-Cut & Pasting", sides: "Single Side" },
      { code: "PRD-DEMO-04", name: "Brochures [DEMO]", cat: "Commercial Print", unit: "pcs", rate: 32, paper: "Art Paper", gsm: "170 GSM", size: "A4 Tri-Fold", color: "4+4 CMYK", finish: "Creasing & Folding", sides: "Double Side" },
      { code: "PRD-DEMO-05", name: "Flyers [DEMO]", cat: "Commercial Print", unit: "pcs", rate: 8, paper: "Art Paper", gsm: "128 GSM", size: "A5", color: "4+4 CMYK", finish: "Trimming", sides: "Double Side" },
      { code: "PRD-DEMO-06", name: "Stickers [DEMO]", cat: "Labels & Stickers", unit: "pcs", rate: 6.5, paper: "Sticker Paper", gsm: "115 GSM", size: "3x3 in", color: "4+0 CMYK", finish: "Kiss-Cut", sides: "Single Side" },
      { code: "PRD-DEMO-07", name: "Paper Bags [DEMO]", cat: "Packaging & Boxes", unit: "pcs", rate: 65, paper: "Kraft Board", gsm: "250 GSM", size: "10x12x4 in", color: "2+0 Spot", finish: "Rope Handle & Eyelet", sides: "Single Side" },
      { code: "PRD-DEMO-08", name: "Packaging Boxes [DEMO]", cat: "Packaging & Boxes", unit: "pcs", rate: 48, paper: "Box Board", gsm: "350 GSM", size: "6x4x2 in", color: "4+0 CMYK", finish: "Die-Cut & Spot UV", sides: "Single Side" },
      { code: "PRD-DEMO-09", name: "Product Catalogues [DEMO]", cat: "Books & Publishing", unit: "pcs", rate: 145, paper: "Matt Paper", gsm: "150 GSM", size: "A4 (16 Pages)", color: "4+4 CMYK", finish: "Saddle Stitch", sides: "Double Side" },
      { code: "PRD-DEMO-10", name: "Restaurant Menu Cards [DEMO]", cat: "Commercial Print", unit: "pcs", rate: 85, paper: "Art Card", gsm: "350 GSM", size: "A4 Folded", color: "4+4 CMYK", finish: "Gloss Lamination", sides: "Double Side" }
    ];
    const productIds = [];
    const insProduct = tx.prepare(`
      INSERT INTO products (
        code, name, category_id, unit, base_rate, default_paper_type, default_gsm,
        default_paper_size, default_colour, default_finishing, default_printing_sides, description, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    for (const p of productDefs) {
      const info = insProduct.run(
        p.code,
        p.name,
        getCatId("product_categories", p.cat),
        p.unit,
        p.rate,
        p.paper,
        p.gsm,
        p.size,
        p.color,
        p.finish,
        p.sides,
        "DEMO printing product preset"
      );
      const id = Number(info.lastInsertRowid);
      productIds.push(id);
      track("products", id);
    }
    const customerDefs = [
      { code: "CUST-DEMO-01", name: "Tariq Mahmood [DEMO]", company: "Crescent Textiles Ltd", mobile: "0300-4112201", addr: "Gulberg III, Lahore", type: "Corporate", opening: 12e3 },
      { code: "CUST-DEMO-02", name: "Ayesha Siddiqui [DEMO]", company: "MedCore Pharma", mobile: "0301-5223302", addr: "Clifton Block 5, Karachi", type: "Corporate", opening: 0 },
      { code: "CUST-DEMO-03", name: "Usman Farooq [DEMO]", company: "Artisan Bakehouse", mobile: "0321-6334403", addr: "F-7 Markaz, Islamabad", type: "Commercial", opening: 5e3 },
      { code: "CUST-DEMO-04", name: "Sana Khalid [DEMO]", company: "Vertex Marketing Agency", mobile: "0333-7445504", addr: "DHA Phase 5, Lahore", type: "Agency", opening: 0 },
      { code: "CUST-DEMO-05", name: "Hamza Sheikh [DEMO]", company: "Royal Sweets & Bakers", mobile: "0302-8556605", addr: "Model Town, Multan", type: "Commercial", opening: 0 },
      { code: "CUST-DEMO-06", name: "Hina Rashid [DEMO]", company: "Noor Cosmetics", mobile: "0312-9667706", addr: "PECHS Block 2, Karachi", type: "Commercial", opening: 8e3 },
      { code: "CUST-DEMO-07", name: "Faisal Nadeem [DEMO]", company: "Horizon Academy", mobile: "0345-1778807", addr: "Saddar, Rawalpindi", type: "Corporate", opening: 0 },
      { code: "CUST-DEMO-08", name: "Zainab Tariq [DEMO]", company: "Olive Tree Bistro", mobile: "0304-2889908", addr: "MM Alam Road, Lahore", type: "Commercial", opening: 0 },
      { code: "CUST-DEMO-09", name: "Salman Javed [DEMO]", company: "Nova Electronics", mobile: "0322-3990009", addr: "Hall Road, Lahore", type: "Commercial", opening: 0 },
      { code: "CUST-DEMO-10", name: "Maham Riaz [DEMO]", company: "Bloom Floral Studio", mobile: "0331-4001110", addr: "F-10, Islamabad", type: "Walk-in", opening: 0 },
      { code: "CUST-DEMO-11", name: "Adnan Qaiser [DEMO]", company: "Summit Real Estate", mobile: "0305-5112211", addr: "Bahria Town, Rawalpindi", type: "Corporate", opening: 0 },
      { code: "CUST-DEMO-12", name: "Rabia Iqbal [DEMO]", company: "Pulse Fitness Club", mobile: "0313-6223312", addr: "Johar Town, Lahore", type: "Commercial", opening: 0 },
      { code: "CUST-DEMO-13", name: "Junaid Anwar [DEMO]", company: "Metro Auto Parts", mobile: "0344-7334413", addr: "Korangi Industrial, Karachi", type: "Commercial", opening: 0 },
      { code: "CUST-DEMO-14", name: "Nadia Hassan [DEMO]", company: "Pearl Dental Clinic", mobile: "0306-8445514", addr: "G-9, Islamabad", type: "Commercial", opening: 0 },
      { code: "CUST-DEMO-15", name: "Omair Zubair [DEMO]", company: "Spark Events & PR", mobile: "0323-9556615", addr: "Zamzama, Karachi", type: "Agency", opening: 0 }
    ];
    const customerIds = [];
    const insCustomer = tx.prepare(`
      INSERT INTO customers (
        customer_code, name, company_name, mobile, whatsapp, address,
        customer_type, opening_balance, notes, registration_date, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    customerDefs.forEach((c, idx) => {
      const info = insCustomer.run(
        c.code,
        c.name,
        c.company,
        c.mobile,
        c.mobile,
        c.addr,
        c.type,
        c.opening,
        "DEMO customer record for testing only",
        isoDateDaysAgo(160 - idx * 6)
      );
      const id = Number(info.lastInsertRowid);
      customerIds.push(id);
      track("customers", id);
    });
    const supplierDefs = [
      { code: "SUP-DEMO-01", name: "Aslam Pervez [DEMO]", company: "Pak Paper Mills Supply", phone: "0300-1122001", cat: "Paper & Board", addr: "Urdu Bazar, Lahore", opening: 15e3 },
      { code: "SUP-DEMO-02", name: "Shoaib Malik [DEMO]", company: "ColorJet Inks Co.", phone: "0321-2233002", cat: "Inks & Chemicals", addr: "Brandreth Road, Lahore", opening: 0 },
      { code: "SUP-DEMO-03", name: "Rizwan Gill [DEMO]", company: "CTP Plate Works", phone: "0333-3344003", cat: "Pre-Press & Plates", addr: "Royal Park, Lahore", opening: 0 },
      { code: "SUP-DEMO-04", name: "Farhan Butt [DEMO]", company: "Prime Lamination Films", phone: "0301-4455004", cat: "Finishing Supplies", addr: "Shah Alam, Lahore", opening: 6e3 },
      { code: "SUP-DEMO-05", name: "Tahir Hussain [DEMO]", company: "National Kraft Board", phone: "0312-5566005", cat: "Paper & Board", addr: "SITE Area, Karachi", opening: 0 },
      { code: "SUP-DEMO-06", name: "Kashif Mehmood [DEMO]", company: "Eagle Die & Moulds", phone: "0345-6677006", cat: "Finishing Supplies", addr: "Kot Lakhpat, Lahore", opening: 0 },
      { code: "SUP-DEMO-07", name: "Arif Saeed [DEMO]", company: "Glaze UV Varnish Traders", phone: "0302-7788007", cat: "Inks & Chemicals", addr: "Paper Market, Karachi", opening: 0 },
      { code: "SUP-DEMO-08", name: "Zahid Latif [DEMO]", company: "QuickBox Packaging Stock", phone: "0322-8899008", cat: "Packaging Materials", addr: "I-9 Industrial, Islamabad", opening: 0 }
    ];
    const supplierIds = [];
    const insSupplier = tx.prepare(`
      INSERT INTO suppliers (supplier_code, name, company_name, phone, category, address, opening_balance, notes, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    for (const s of supplierDefs) {
      const info = insSupplier.run(
        s.code,
        s.name,
        s.company,
        s.phone,
        s.cat,
        s.addr,
        s.opening,
        "DEMO supplier record for testing only"
      );
      const id = Number(info.lastInsertRowid);
      supplierIds.push(id);
      track("suppliers", id);
    }
    const empDefs = [
      { code: "EMP-DEMO-01", name: "Imran Qureshi [DEMO]", desig: "Offset Press Operator", dept: "Production", phone: "0300-7001001", salary: 75e3, joined: 650 },
      { code: "EMP-DEMO-02", name: "Bilal Ahmed [DEMO]", desig: "Digital Press Operator", dept: "Production", phone: "0301-7001002", salary: 55e3, joined: 520 },
      { code: "EMP-DEMO-03", name: "Sajid Hussain [DEMO]", desig: "Senior Graphic Designer", dept: "Pre-Press", phone: "0321-7001003", salary: 85e3, joined: 700 },
      { code: "EMP-DEMO-04", name: "Naveed Akhtar [DEMO]", desig: "Cutting Machine Operator", dept: "Finishing", phone: "0333-7001004", salary: 42e3, joined: 410 },
      { code: "EMP-DEMO-05", name: "Waqas Raza [DEMO]", desig: "Lamination Operator", dept: "Finishing", phone: "0302-7001005", salary: 38e3, joined: 340 },
      { code: "EMP-DEMO-06", name: "Kamran Siddiqui [DEMO]", desig: "Die-Cutting Specialist", dept: "Finishing", phone: "0312-7001006", salary: 48e3, joined: 480 },
      { code: "EMP-DEMO-07", name: "Amina Noor [DEMO]", desig: "Accounts Officer", dept: "Finance", phone: "0345-7001007", salary: 65e3, joined: 300 },
      { code: "EMP-DEMO-08", name: "Hamad Ali [DEMO]", desig: "Sales Executive", dept: "Sales", phone: "0304-7001008", salary: 6e4, joined: 260 },
      { code: "EMP-DEMO-09", name: "Rashid Khan [DEMO]", desig: "Quality Inspector", dept: "Quality Control", phone: "0322-7001009", salary: 5e4, joined: 290 },
      { code: "EMP-DEMO-10", name: "Irfan Butt [DEMO]", desig: "Dispatch & Delivery Rider", dept: "Logistics", phone: "0331-7001010", salary: 32e3, joined: 180 }
    ];
    const employeeIds = [];
    const insEmp = tx.prepare(`
      INSERT INTO employees (
        employee_code, full_name, designation, department, phone, address,
        monthly_salary, salary_type, emergency_contact, notes, joining_date, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Monthly', '', ?, ?, 1)
    `);
    for (const e of empDefs) {
      const info = insEmp.run(
        e.code,
        e.name,
        e.desig,
        e.dept,
        e.phone,
        "Lahore (DEMO)",
        e.salary,
        "DEMO employee record",
        isoDateDaysAgo(e.joined)
      );
      const id = Number(info.lastInsertRowid);
      employeeIds.push(id);
      track("employees", id);
    }
    const salarySpecs = [
      { empIdx: 0, daysAgo: 35, bonus: 5e3, adv: 1e4, ded: 0, paid: 7e4, method: "Bank Transfer" },
      { empIdx: 1, daysAgo: 35, bonus: 2e3, adv: 0, ded: 1e3, paid: 56e3, method: "Bank Transfer" },
      { empIdx: 2, daysAgo: 34, bonus: 0, adv: 15e3, ded: 0, paid: 7e4, method: "Bank Transfer" },
      { empIdx: 3, daysAgo: 33, bonus: 1500, adv: 5e3, ded: 0, paid: 38500, method: "Cash" },
      { empIdx: 4, daysAgo: 32, bonus: 0, adv: 0, ded: 0, paid: 38e3, method: "Cash" },
      { empIdx: 5, daysAgo: 31, bonus: 3e3, adv: 0, ded: 500, paid: 50500, method: "Bank Transfer" },
      { empIdx: 6, daysAgo: 5, bonus: 0, adv: 0, ded: 0, paid: 65e3, method: "Bank Transfer" },
      { empIdx: 7, daysAgo: 4, bonus: 8e3, adv: 0, ded: 0, paid: 4e4, method: "Bank Transfer" },
      // Partially Paid
      { empIdx: 8, daysAgo: 3, bonus: 0, adv: 1e4, ded: 0, paid: 2e4, method: "JazzCash" },
      // Partially Paid
      { empIdx: 9, daysAgo: 2, bonus: 1e3, adv: 0, ded: 0, paid: 0, method: "Cash" },
      // Pending
      { empIdx: 0, daysAgo: 2, bonus: 0, adv: 5e3, ded: 0, paid: 0, method: "Bank Transfer" },
      // Pending
      { empIdx: 1, daysAgo: 2, bonus: 0, adv: 0, ded: 0, paid: 3e4, method: "Easypaisa" },
      // Partially Paid
      { empIdx: 2, daysAgo: 1, bonus: 5e3, adv: 0, ded: 0, paid: 0, method: "Bank Transfer" },
      // Pending
      { empIdx: 3, daysAgo: 1, bonus: 0, adv: 0, ded: 0, paid: 42e3, method: "Cash" }
    ];
    const insSalary = tx.prepare(`
      INSERT INTO salary_payments (
        employee_id, month_label, base_salary, advance_amount, deductions, bonus,
        amount, remaining_salary, payment_date, payment_method, status, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const s of salarySpecs) {
      const emp = empDefs[s.empIdx];
      const calc = calculateSalaryTotals({
        baseSalary: emp.salary,
        bonus: s.bonus,
        advanceAmount: s.adv,
        deductions: s.ded,
        paidAmount: s.paid
      });
      const info = insSalary.run(
        employeeIds[s.empIdx],
        monthLabelDaysAgo(s.daysAgo),
        emp.salary,
        s.adv,
        s.ded,
        s.bonus,
        s.paid,
        calc.remainingSalary,
        isoDateDaysAgo(s.daysAgo),
        s.method,
        calc.status,
        "[DEMO] Sample salary record"
      );
      track("salary_payments", Number(info.lastInsertRowid));
    }
    const expenseDefs = [
      { no: "EXP-DEMO-001", cat: "Utilities", title: "Three-Phase Electricity Bill [DEMO]", vendor: "LESCO", amt: 48500, method: "Bank Transfer", days: 118 },
      { no: "EXP-DEMO-002", cat: "Rent", title: "Press Floor Monthly Lease [DEMO]", vendor: "Gulberg Properties", amt: 95e3, method: "Cheque", days: 110 },
      { no: "EXP-DEMO-003", cat: "Maintenance", title: "Heidelberg Blanket Replacement [DEMO]", vendor: "PressCare Tech", amt: 22400, method: "Cash", days: 98 },
      { no: "EXP-DEMO-004", cat: "Raw Materials", title: "Urgent Art Card Reams [DEMO]", vendor: "Local Paper Mart", amt: 18600, method: "Cash", days: 85 },
      { no: "EXP-DEMO-005", cat: "Utilities", title: "Diesel Generator Fuel [DEMO]", vendor: "PSO Station", amt: 14500, method: "Cash", days: 74 },
      { no: "EXP-DEMO-006", cat: "Office", title: "Internet & Telephone Fiber [DEMO]", vendor: "Nayatel", amt: 8500, method: "Online", days: 65 },
      { no: "EXP-DEMO-007", cat: "Transport", title: "Client Delivery Fuel & Toll [DEMO]", vendor: "Logistics Expense", amt: 6800, method: "JazzCash", days: 52 },
      { no: "EXP-DEMO-008", cat: "Maintenance", title: "Guillotine Blade Sharpening [DEMO]", vendor: "SharpEdge Tools", amt: 7200, method: "Cash", days: 44 },
      { no: "EXP-DEMO-009", cat: "Utilities", title: "Electricity Bill [DEMO]", vendor: "LESCO", amt: 51200, method: "Bank Transfer", days: 34 },
      { no: "EXP-DEMO-010", cat: "Rent", title: "Press Floor Monthly Lease [DEMO]", vendor: "Gulberg Properties", amt: 95e3, method: "Bank Transfer", days: 29 },
      { no: "EXP-DEMO-011", cat: "Office", title: "Staff Tea & Hospitality [DEMO]", vendor: "Cash Petty Box", amt: 5400, method: "Cash", days: 21 },
      { no: "EXP-DEMO-012", cat: "Raw Materials", title: "Binding Glue & Stitching Wire [DEMO]", vendor: "Royal Park Traders", amt: 11200, method: "Easypaisa", days: 14 },
      { no: "EXP-DEMO-013", cat: "Transport", title: "Carton Dispatch Van Rental [DEMO]", vendor: "City Cargo", amt: 9600, method: "Cash", days: 8 },
      { no: "EXP-DEMO-014", cat: "Maintenance", title: "Roller Wash Chemical & Rags [DEMO]", vendor: "ColorJet Inks", amt: 6300, method: "Cash", days: 3 },
      { no: "EXP-DEMO-015", cat: "Utilities", title: "Backup Generator Service [DEMO]", vendor: "PowerFix", amt: 13800, method: "Bank Transfer", days: 1 }
    ];
    const insExpense = tx.prepare(`
      INSERT INTO expenses (expense_number, category, title, vendor, amount, payment_method, expense_date, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const ex of expenseDefs) {
      const info = insExpense.run(
        ex.no,
        ex.cat,
        ex.title,
        ex.vendor,
        ex.amt,
        ex.method,
        isoDateDaysAgo(ex.days),
        "[DEMO] Sample operating expense"
      );
      track("expenses", Number(info.lastInsertRowid));
    }
    const purchaseDefs = [
      { no: "PO-DEMO-001", supIdx: 0, item: "Art Card 300 GSM (23x36) [DEMO]", qty: 20, cost: 6800, paidFrac: 1, days: 120, method: "Bank Transfer" },
      { no: "PO-DEMO-002", supIdx: 1, item: "CMYK Offset Ink Set (4kg tins) [DEMO]", qty: 12, cost: 3200, paidFrac: 1, days: 102, method: "Cheque" },
      { no: "PO-DEMO-003", supIdx: 2, item: "Thermal CTP Plates 745x605 [DEMO]", qty: 50, cost: 950, paidFrac: 0.6, days: 84, method: "Bank Transfer" },
      { no: "PO-DEMO-004", supIdx: 3, item: "Matte Thermal Lamination Rolls [DEMO]", qty: 8, cost: 5400, paidFrac: 0.5, days: 68, method: "Cash" },
      { no: "PO-DEMO-005", supIdx: 4, item: "Kraft Paper Board 250 GSM [DEMO]", qty: 15, cost: 7200, paidFrac: 0.4, days: 55, method: "Bank Transfer" },
      { no: "PO-DEMO-006", supIdx: 0, item: "Offset Paper 100 GSM Reams [DEMO]", qty: 30, cost: 2800, paidFrac: 0, days: 40, method: "Bank Transfer" },
      { no: "PO-DEMO-007", supIdx: 5, item: "Custom Die-Cutting Steel Rules [DEMO]", qty: 4, cost: 11500, paidFrac: 1, days: 28, method: "JazzCash" },
      { no: "PO-DEMO-008", supIdx: 6, item: "Spot UV Coating Varnish (20L) [DEMO]", qty: 3, cost: 14e3, paidFrac: 0.5, days: 18, method: "Bank Transfer" },
      { no: "PO-DEMO-009", supIdx: 7, item: "Corrugated Outer Shipping Cartons [DEMO]", qty: 200, cost: 185, paidFrac: 0, days: 9, method: "Cash" },
      { no: "PO-DEMO-010", supIdx: 1, item: "Pantone Spot Inks & Fountain Sol. [DEMO]", qty: 6, cost: 4600, paidFrac: 0.5, days: 2, method: "Easypaisa" }
    ];
    const insPurchase = tx.prepare(`
      INSERT INTO purchases (
        purchase_number, supplier_id, item_description, quantity, unit_cost,
        total_amount, paid_amount, remaining_amount, purchase_date, status, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insSupPay = tx.prepare(`
      INSERT INTO supplier_payments (payment_number, supplier_id, purchase_id, payment_date, amount, method, reference_no, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    let spyCounter = 1;
    for (const po of purchaseDefs) {
      const total = Math.round(po.qty * po.cost * 100) / 100;
      const paid = Math.round(total * po.paidFrac * 100) / 100;
      const rem = Math.max(0, Math.round((total - paid) * 100) / 100);
      const status = paid >= total - 0.01 ? "Paid" : paid > 0 ? "Partially Paid" : "Pending";
      const supId = supplierIds[po.supIdx];
      const info = insPurchase.run(
        po.no,
        supId,
        po.item,
        po.qty,
        po.cost,
        total,
        paid,
        rem,
        isoDateDaysAgo(po.days),
        status,
        "[DEMO] Sample purchase order"
      );
      const poId = Number(info.lastInsertRowid);
      track("purchases", poId);
      if (paid > 0) {
        const payNo = `SPY-DEMO-${String(spyCounter++).padStart(3, "0")}`;
        const spInfo = insSupPay.run(
          payNo,
          supId,
          poId,
          isoDateDaysAgo(Math.max(0, po.days - 2)),
          paid,
          po.method,
          `REF-${payNo}`,
          `[DEMO] Supplier payment for ${po.no}`
        );
        track("supplier_payments", Number(spInfo.lastInsertRowid));
      }
    }
    const joSpecs = [
      // 1..20 will also be invoiced (mix of Paid, Partially Paid, Unpaid)
      { cIdx: 0, mIdx: 0, status: "Delivered", priority: "Normal", daysAgo: 135, dueOffset: 7, discount: 1e3, advance: 1e4, lines: [{ pIdx: 0, qty: 2e3, rate: 4.5 }, { pIdx: 1, qty: 1e3, rate: 12 }, { pIdx: 2, qty: 500, rate: 18 }] },
      { cIdx: 1, mIdx: 0, status: "Delivered", priority: "Urgent", daysAgo: 122, dueOffset: 5, discount: 0, advance: 15e3, lines: [{ pIdx: 3, qty: 1e3, rate: 30 }, { pIdx: 4, qty: 2e3, rate: 7.5 }] },
      { cIdx: 2, mIdx: 4, status: "Delivered", priority: "Normal", daysAgo: 112, dueOffset: 8, discount: 500, advance: 8e3, lines: [{ pIdx: 7, qty: 500, rate: 48 }, { pIdx: 6, qty: 200, rate: 65 }] },
      { cIdx: 3, mIdx: 1, status: "Delivered", priority: "High", daysAgo: 99, dueOffset: 6, discount: 0, advance: 5e3, lines: [{ pIdx: 5, qty: 3e3, rate: 6 }] },
      { cIdx: 4, mIdx: 4, status: "Completed", priority: "Normal", daysAgo: 88, dueOffset: 7, discount: 1500, advance: 12e3, lines: [{ pIdx: 7, qty: 1e3, rate: 45 }] },
      { cIdx: 5, mIdx: 0, status: "Delivered", priority: "Normal", daysAgo: 78, dueOffset: 6, discount: 0, advance: 0, lines: [{ pIdx: 5, qty: 4e3, rate: 6.5 }, { pIdx: 6, qty: 150, rate: 60 }] },
      { cIdx: 6, mIdx: 0, status: "Delivered", priority: "High", daysAgo: 69, dueOffset: 10, discount: 2e3, advance: 2e4, lines: [{ pIdx: 8, qty: 300, rate: 140 }, { pIdx: 3, qty: 500, rate: 32 }] },
      { cIdx: 7, mIdx: 1, status: "Completed", priority: "Normal", daysAgo: 60, dueOffset: 5, discount: 0, advance: 5e3, lines: [{ pIdx: 9, qty: 200, rate: 85 }], slip: true },
      { cIdx: 8, mIdx: 0, status: "Ready for Delivery", priority: "Normal", daysAgo: 51, dueOffset: 7, discount: 500, advance: 1e4, lines: [{ pIdx: 0, qty: 3e3, rate: 4.5 }, { pIdx: 4, qty: 1500, rate: 8 }], slip: true },
      { cIdx: 9, mIdx: 1, status: "Completed", priority: "Normal", daysAgo: 43, dueOffset: 4, discount: 0, advance: 3e3, lines: [{ pIdx: 5, qty: 1500, rate: 6.5 }, { pIdx: 6, qty: 100, rate: 65 }] },
      { cIdx: 10, mIdx: 0, status: "In Production", priority: "Urgent", daysAgo: 35, dueOffset: 9, discount: 1e3, advance: 15e3, lines: [{ pIdx: 3, qty: 800, rate: 34 }, { pIdx: 1, qty: 1e3, rate: 12 }], slip: true },
      { cIdx: 11, mIdx: 1, status: "In Production", priority: "Normal", daysAgo: 28, dueOffset: 6, discount: 0, advance: 4e3, lines: [{ pIdx: 4, qty: 2500, rate: 7.5 }], slip: true },
      { cIdx: 12, mIdx: 4, status: "Assigned", priority: "Normal", daysAgo: 22, dueOffset: 10, discount: 0, advance: 1e4, lines: [{ pIdx: 7, qty: 600, rate: 50 }], slip: true },
      { cIdx: 13, mIdx: 1, status: "Assigned", priority: "Normal", daysAgo: 17, dueOffset: 6, discount: 0, advance: 0, lines: [{ pIdx: 0, qty: 1e3, rate: 5 }, { pIdx: 2, qty: 500, rate: 19 }], slip: true },
      { cIdx: 14, mIdx: 0, status: "In Production", priority: "High", daysAgo: 13, dueOffset: 8, discount: 800, advance: 12e3, lines: [{ pIdx: 4, qty: 3e3, rate: 8 }, { pIdx: 5, qty: 1e3, rate: 6.5 }], slip: true },
      { cIdx: 0, mIdx: 3, status: "Ready for Delivery", priority: "Normal", daysAgo: 10, dueOffset: 5, discount: 0, advance: 0, lines: [{ pIdx: 1, qty: 1500, rate: 12 }] },
      { cIdx: 1, mIdx: 0, status: "In Production", priority: "High", daysAgo: 8, dueOffset: 7, discount: 500, advance: 8e3, lines: [{ pIdx: 8, qty: 150, rate: 150 }] },
      { cIdx: 2, mIdx: 4, status: "On Hold", priority: "Normal", daysAgo: 6, dueOffset: 12, discount: 0, advance: 0, lines: [{ pIdx: 6, qty: 400, rate: 62 }] },
      { cIdx: 3, mIdx: 1, status: "Assigned", priority: "Normal", daysAgo: 4, dueOffset: 6, discount: 0, advance: 5e3, lines: [{ pIdx: 0, qty: 2e3, rate: 4.5 }, { pIdx: 3, qty: 300, rate: 35 }], slip: true },
      { cIdx: 4, mIdx: 2, status: "Pending", priority: "Normal", daysAgo: 2, dueOffset: 9, discount: 0, advance: 0, lines: [{ pIdx: 7, qty: 350, rate: 52 }] },
      // 21..25 remain UNINVOICED so "Create Invoice from Job Order" can be tested!
      { cIdx: 5, mIdx: 1, status: "Pending", priority: "Normal", daysAgo: 5, dueOffset: 7, discount: 0, advance: 3e3, lines: [{ pIdx: 5, qty: 2e3, rate: 6.5 }] },
      { cIdx: 6, mIdx: 0, status: "Assigned", priority: "High", daysAgo: 3, dueOffset: 10, discount: 500, advance: 1e4, lines: [{ pIdx: 3, qty: 500, rate: 32 }, { pIdx: 2, qty: 500, rate: 18 }] },
      { cIdx: 7, mIdx: 1, status: "In Production", priority: "Normal", daysAgo: 2, dueOffset: 6, discount: 0, advance: 0, lines: [{ pIdx: 9, qty: 120, rate: 90 }] },
      { cIdx: 8, mIdx: 3, status: "Pending", priority: "Normal", daysAgo: 1, dueOffset: 8, discount: 0, advance: 2500, lines: [{ pIdx: 0, qty: 1500, rate: 4.5 }] },
      { cIdx: 9, mIdx: 4, status: "Pending", priority: "Low", daysAgo: 0, dueOffset: 10, discount: 0, advance: 0, lines: [{ pIdx: 6, qty: 250, rate: 64 }] }
    ];
    const methods = ["Bank Transfer", "Cash", "JazzCash", "Easypaisa", "Cheque", "Online"];
    const insJO = tx.prepare(`
      INSERT INTO job_orders (
        order_number, customer_id, product_id, product_category, product_name,
        paper_type, gsm, paper_size, colour, printing_sides, custom_width, custom_height,
        unit, finishing, quantity, unit_price, subtotal, discount_amount, total_amount,
        advance_received, remaining_balance, machine_id, assigned_operator, status, priority,
        order_date, due_date, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insJOItem = tx.prepare(`
      INSERT INTO job_order_items (
        job_order_id, product_id, product_category, product_name, quantity, custom_width, custom_height,
        unit, paper_type, gsm, paper_size, printing_colours, printing_sides, machine_id, machine_name,
        finishing, special_instructions, unit_rate, line_total
      ) VALUES (?, ?, ?, ?, ?, '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insHist = tx.prepare(`
      INSERT INTO production_history (job_order_id, previous_status, new_status, machine_id, machine_name, changed_by, notes)
      VALUES (?, '', ?, ?, ?, ?, ?)
    `);
    const insSlip = tx.prepare(`
      INSERT INTO machine_slips (slip_number, job_order_id, machine_id, machine_name, operator_name, slip_date, production_notes, reprint_count, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insInv = tx.prepare(`
      INSERT INTO invoices (
        invoice_number, customer_id, job_order_id, invoice_date, due_date,
        subtotal, tax_amount, discount_amount, total_amount, paid_amount, status, notes
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'Unpaid', ?)
    `);
    const insInvItem = tx.prepare(`
      INSERT INTO invoice_items (invoice_id, product_id, product_name, description, quantity, unit, unit_rate, line_total)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insPay = tx.prepare(`
      INSERT INTO payments (receipt_number, customer_id, invoice_id, job_order_id, payment_type, payment_date, amount, method, reference_no, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const jobOrderRecords = [];
    let slipCounter = 1;
    let recCounter = 1;
    joSpecs.forEach((spec, idx) => {
      const orderNo = `JO-DEMO-${String(idx + 1).padStart(3, "0")}`;
      const customerId = customerIds[spec.cIdx];
      const machineId = machineIds[spec.mIdx];
      const machine = machineDefs[spec.mIdx];
      const orderDate = isoDateDaysAgo(spec.daysAgo);
      const dueDate = isoDateDaysAgo(Math.max(-14, spec.daysAgo - spec.dueOffset));
      const builtLines = spec.lines.map((ln) => {
        const prod = productDefs[ln.pIdx];
        const rate = ln.rate ?? prod.rate;
        const lineTotal = calculateJobOrderTotal(ln.qty, rate);
        return {
          productId: productIds[ln.pIdx],
          cat: prod.cat,
          name: prod.name,
          paper: prod.paper,
          gsm: prod.gsm,
          size: prod.size,
          color: prod.color,
          sides: prod.sides,
          finish: prod.finish,
          unit: prod.unit,
          qty: ln.qty,
          rate,
          lineTotal,
          desc: [prod.paper, prod.gsm, prod.size, prod.finish].filter(Boolean).join(" \xB7 ")
        };
      });
      const subtotal = Math.round(builtLines.reduce((s, l) => s + l.lineTotal, 0) * 100) / 100;
      const discount = Math.min(spec.discount, subtotal);
      const total = Math.max(0, Math.round((subtotal - discount) * 100) / 100);
      const advance = Math.min(spec.advance, total);
      const remaining = Math.max(0, Math.round((total - advance) * 100) / 100);
      const first = builtLines[0];
      const summaryProduct = builtLines.length > 1 ? `${first.name} (+${builtLines.length - 1} more)` : first.name;
      const totalQty = builtLines.reduce((s, l) => s + l.qty, 0);
      const joInfo = insJO.run(
        orderNo,
        customerId,
        first.productId,
        first.cat,
        summaryProduct,
        first.paper,
        first.gsm,
        first.size,
        first.color,
        first.sides,
        first.unit,
        first.finish,
        totalQty,
        first.rate,
        subtotal,
        discount,
        total,
        advance,
        remaining,
        machineId,
        machine.op,
        spec.status,
        spec.priority,
        orderDate,
        dueDate,
        `[DEMO] Sample printing job order (${spec.lines.length} item${spec.lines.length > 1 ? "s" : ""})`
      );
      const joId = Number(joInfo.lastInsertRowid);
      track("job_orders", joId);
      for (const l of builtLines) {
        const itemInfo = insJOItem.run(
          joId,
          l.productId,
          l.cat,
          l.name,
          l.qty,
          l.unit,
          l.paper,
          l.gsm,
          l.size,
          l.color,
          l.sides,
          machineId,
          machine.name,
          l.finish,
          "DEMO press check: verify colour proof before bulk run",
          l.rate,
          l.lineTotal
        );
        track("job_order_items", Number(itemInfo.lastInsertRowid));
      }
      const histInfo = insHist.run(joId, spec.status, machineId, machine.name, actorUsername, `[DEMO] Initial status: ${spec.status}`);
      track("production_history", Number(histInfo.lastInsertRowid));
      if (spec.slip) {
        const slipNo = `MS-DEMO-${String(slipCounter++).padStart(3, "0")}`;
        const slipInfo = insSlip.run(
          slipNo,
          joId,
          machineId,
          machine.name,
          machine.op,
          orderDate,
          `[DEMO] Shop floor copy for ${orderNo} \u2014 verify GSM & trimming`,
          slipCounter === 3 ? 1 : 0,
          actorUsername
        );
        track("machine_slips", Number(slipInfo.lastInsertRowid));
      }
      jobOrderRecords.push({
        id: joId,
        orderNumber: orderNo,
        customerId,
        subtotal,
        discount,
        total,
        advance,
        orderDate,
        dueDate,
        lines: builtLines.map((l) => ({
          productId: l.productId,
          name: l.name,
          desc: l.desc,
          qty: l.qty,
          unit: l.unit,
          rate: l.rate,
          lineTotal: l.lineTotal
        }))
      });
    });
    const addPayment = (opts) => {
      const recNo = `REC-DEMO-${String(recCounter++).padStart(3, "0")}`;
      const info = insPay.run(
        recNo,
        opts.customerId,
        opts.invoiceId,
        opts.jobOrderId,
        opts.type,
        opts.date,
        Math.round(opts.amount * 100) / 100,
        opts.method,
        `TX-${recNo}`,
        opts.notes
      );
      track("payments", Number(info.lastInsertRowid));
    };
    const paidJoIndices = /* @__PURE__ */ new Set([0, 1, 2, 3, 4, 5, 6]);
    const partialJoIndices = /* @__PURE__ */ new Set([7, 8, 9, 10, 11, 12, 13, 14]);
    for (let i = 0; i < 20; i++) {
      const jo = jobOrderRecords[i];
      const invNo = `INV-DEMO-${String(i + 1).padStart(3, "0")}`;
      const tax = i % 4 === 0 ? Math.round((jo.subtotal - jo.discount) * 0.05 * 100) / 100 : 0;
      const total = Math.max(0, Math.round((jo.subtotal + tax - jo.discount) * 100) / 100);
      const invDate = isoDateDaysAgo(Math.max(0, joSpecs[i].daysAgo - 1));
      const dueDate = isoDateDaysAgo(Math.max(-21, joSpecs[i].daysAgo - joSpecs[i].dueOffset - 5));
      const invInfo = insInv.run(
        invNo,
        jo.customerId,
        jo.id,
        invDate,
        dueDate,
        jo.subtotal,
        tax,
        jo.discount,
        total,
        `[DEMO] Sample invoice billed from ${jo.orderNumber}`
      );
      const invId = Number(invInfo.lastInsertRowid);
      track("invoices", invId);
      for (const l of jo.lines) {
        const itInfo = insInvItem.run(invId, l.productId, l.name, l.desc, l.qty, l.unit, l.rate, l.lineTotal);
        track("invoice_items", Number(itInfo.lastInsertRowid));
      }
      if (tax > 0) {
        tx.prepare(`UPDATE job_orders SET total_amount = ? WHERE id = ?`).run(total, jo.id);
      }
      let totalPaid = 0;
      let actualAdvance = 0;
      if (paidJoIndices.has(i)) {
        if (jo.advance > 0) {
          addPayment({
            customerId: jo.customerId,
            invoiceId: invId,
            jobOrderId: jo.id,
            type: "Advance",
            date: jo.orderDate,
            amount: jo.advance,
            method: methods[i % methods.length],
            notes: `[DEMO] Advance received for ${jo.orderNumber} / ${invNo}`
          });
          totalPaid += jo.advance;
          actualAdvance = jo.advance;
        }
        const remainder = Math.round((total - totalPaid) * 100) / 100;
        if (remainder > 0) {
          addPayment({
            customerId: jo.customerId,
            invoiceId: invId,
            jobOrderId: jo.id,
            type: "Payment",
            date: isoDateDaysAgo(Math.max(0, joSpecs[i].daysAgo - 4)),
            amount: remainder,
            method: methods[(i + 1) % methods.length],
            notes: `[DEMO] Final settlement for ${invNo}`
          });
          totalPaid += remainder;
        }
      } else if (partialJoIndices.has(i)) {
        const targetAdvance = jo.advance > 0 && jo.advance < total ? jo.advance : 0;
        if (targetAdvance > 0) {
          addPayment({
            customerId: jo.customerId,
            invoiceId: invId,
            jobOrderId: jo.id,
            type: "Advance",
            date: jo.orderDate,
            amount: targetAdvance,
            method: methods[i % methods.length],
            notes: `[DEMO] Advance payment for ${jo.orderNumber} / ${invNo}`
          });
          totalPaid += targetAdvance;
          actualAdvance = targetAdvance;
        } else {
          const partial = Math.round(total * 0.45);
          addPayment({
            customerId: jo.customerId,
            invoiceId: invId,
            jobOrderId: jo.id,
            type: "Payment",
            date: isoDateDaysAgo(Math.max(0, joSpecs[i].daysAgo - 2)),
            amount: partial,
            method: methods[(i + 2) % methods.length],
            notes: `[DEMO] Partial payment for ${invNo}`
          });
          totalPaid += partial;
        }
      } else {
        actualAdvance = 0;
      }
      totalPaid = Math.round(totalPaid * 100) / 100;
      const status = deriveInvoiceStatus(total, totalPaid);
      const joRem = Math.max(0, Math.round((total - totalPaid) * 100) / 100);
      tx.prepare(`UPDATE invoices SET paid_amount = ?, status = ? WHERE id = ?`).run(totalPaid, status, invId);
      tx.prepare(`UPDATE job_orders SET advance_received = ?, remaining_balance = ? WHERE id = ?`).run(actualAdvance, joRem, jo.id);
    }
    for (let i = 20; i < jobOrderRecords.length; i++) {
      const jo = jobOrderRecords[i];
      if (jo.advance > 0) {
        addPayment({
          customerId: jo.customerId,
          invoiceId: null,
          jobOrderId: jo.id,
          type: "Advance",
          date: jo.orderDate,
          amount: jo.advance,
          method: methods[i % methods.length],
          notes: `[DEMO] Advance on uninvoiced job ${jo.orderNumber}`
        });
      }
    }
    const directSpecs = [
      { cIdx: 10, daysAgo: 45, discount: 0, tax: 0, payMode: "paid", lines: [{ pIdx: 0, qty: 1e3, rate: 5 }, { pIdx: 2, qty: 500, rate: 18 }] },
      { cIdx: 11, daysAgo: 20, discount: 500, tax: 0, payMode: "partial", lines: [{ pIdx: 4, qty: 2e3, rate: 8 }, { pIdx: 5, qty: 1e3, rate: 7 }] },
      { cIdx: 12, daysAgo: 12, discount: 0, tax: 1e3, payMode: "unpaid", lines: [{ pIdx: 7, qty: 400, rate: 50 }] },
      { cIdx: 13, daysAgo: 7, discount: 0, tax: 0, payMode: "unpaid", lines: [{ pIdx: 1, qty: 500, rate: 13 }, { pIdx: 0, qty: 500, rate: 5 }] },
      { cIdx: 14, daysAgo: 1, discount: 250, tax: 0, payMode: "unpaid", lines: [{ pIdx: 3, qty: 400, rate: 33 }] }
    ];
    directSpecs.forEach((ds, j) => {
      const num = 21 + j;
      const invNo = `INV-DEMO-${String(num).padStart(3, "0")}`;
      const customerId = customerIds[ds.cIdx];
      const invDate = isoDateDaysAgo(ds.daysAgo);
      const dueDate = isoDateDaysAgo(Math.max(-20, ds.daysAgo - 14));
      const built = ds.lines.map((ln) => {
        const prod = productDefs[ln.pIdx];
        const rate = ln.rate ?? prod.rate;
        return {
          productId: productIds[ln.pIdx],
          name: prod.name,
          desc: [prod.paper, prod.gsm, prod.finish].filter(Boolean).join(" \xB7 "),
          qty: ln.qty,
          unit: prod.unit,
          rate,
          lineTotal: calculateJobOrderTotal(ln.qty, rate)
        };
      });
      const subtotal = Math.round(built.reduce((s, l) => s + l.lineTotal, 0) * 100) / 100;
      const total = Math.max(0, Math.round((subtotal + ds.tax - ds.discount) * 100) / 100);
      const invInfo = insInv.run(
        invNo,
        customerId,
        null,
        invDate,
        dueDate,
        subtotal,
        ds.tax,
        ds.discount,
        total,
        "[DEMO] Direct sample invoice (no linked Job Order)"
      );
      const invId = Number(invInfo.lastInsertRowid);
      track("invoices", invId);
      for (const l of built) {
        const itInfo = insInvItem.run(invId, l.productId, l.name, l.desc, l.qty, l.unit, l.rate, l.lineTotal);
        track("invoice_items", Number(itInfo.lastInsertRowid));
      }
      let paid = 0;
      if (ds.payMode === "paid") {
        paid = total;
        addPayment({
          customerId,
          invoiceId: invId,
          jobOrderId: null,
          type: "Payment",
          date: isoDateDaysAgo(Math.max(0, ds.daysAgo - 3)),
          amount: paid,
          method: methods[j % methods.length],
          notes: `[DEMO] Full payment for direct invoice ${invNo}`
        });
      } else if (ds.payMode === "partial") {
        paid = Math.round(total * 0.4);
        addPayment({
          customerId,
          invoiceId: invId,
          jobOrderId: null,
          type: "Payment",
          date: isoDateDaysAgo(Math.max(0, ds.daysAgo - 2)),
          amount: paid,
          method: "JazzCash",
          notes: `[DEMO] Partial payment for direct invoice ${invNo}`
        });
      }
      tx.prepare(`UPDATE invoices SET paid_amount = ?, status = ? WHERE id = ?`).run(
        paid,
        deriveInvoiceStatus(total, paid),
        invId
      );
    });
    tx.prepare(
      `INSERT INTO audit_logs (user_id, username, action, entity_type, entity_id, details)
       VALUES (NULL, ?, 'CREATE', 'DemoData', ?, ?)`
    ).run(
      actorUsername,
      batchId,
      "Loaded complete [DEMO] dataset (15 customers, 25 jobs, 25 invoices, 15 expenses, 10 purchases, 8 suppliers, 10 employees, 14 salaries, 5 machines, 10 products)"
    );
  });
  return {
    already_loaded: false,
    batch_id: batchId,
    status: getDemoDataStatus(db)
  };
}
function removeDemoData(actorUsername = "system") {
  const db = getDb();
  ensureDemoTrackingTable(db);
  const removedCounts = {};
  const skippedTables = {};
  let removedTotal = 0;
  let skippedCount = 0;
  withTransaction((tx) => {
    for (const tbl of DEMO_TRACKED_TABLES) {
      if (!tableExists(tx, tbl)) continue;
      const rows = tx.prepare(`SELECT row_id FROM demo_records WHERE table_name = ?`).all(tbl);
      let removed = 0;
      let skipped = 0;
      const delRow = tx.prepare(`DELETE FROM ${tbl} WHERE id = ?`);
      const delTrack = tx.prepare(`DELETE FROM demo_records WHERE table_name = ? AND row_id = ?`);
      for (const r of rows) {
        const id = Number(r.row_id);
        const stillExists = tx.prepare(`SELECT 1 AS ok FROM ${tbl} WHERE id = ?`).get(id);
        if (!stillExists) {
          delTrack.run(tbl, id);
          continue;
        }
        try {
          delRow.run(id);
          delTrack.run(tbl, id);
          removed++;
        } catch (err) {
          const msg = err instanceof Error ? err.message : "";
          if (msg.includes("FOREIGN KEY")) {
            skipped++;
            continue;
          }
          throw err;
        }
      }
      if (removed > 0) removedCounts[tbl] = removed;
      if (skipped > 0) skippedTables[tbl] = skipped;
      removedTotal += removed;
      skippedCount += skipped;
    }
    tx.prepare(
      `INSERT INTO audit_logs (user_id, username, action, entity_type, entity_id, details)
       VALUES (NULL, ?, 'DELETE', 'DemoData', 'REMOVE', ?)`
    ).run(
      actorUsername,
      `Removed ${removedTotal} demo record(s)${skippedCount > 0 ? `, safely skipped ${skippedCount} record(s) linked to real data` : ""}`
    );
  });
  return {
    removed_total: removedTotal,
    removed_counts: removedCounts,
    skipped_count: skippedCount,
    skipped_tables: skippedTables,
    status: getDemoDataStatus(db)
  };
}

// server/bulkRoutes.ts
import { z as z2 } from "zod";

// server/validation.ts
import { z } from "zod";
var JOB_ORDER_STATUS_ENUM = z.enum([
  "Pending",
  "Assigned",
  "In Production",
  "On Hold",
  "Completed",
  "Ready for Delivery",
  "Delivered",
  "Cancelled"
]);
var INVOICE_STATUS_ENUM = z.enum([
  "Unpaid",
  "Partially Paid",
  "Paid",
  "Cancelled"
]);
var setupAdminSchema = z.object({
  username: z.string().trim().min(3, "Username must be at least 3 characters").max(40, "Username is too long").regex(/^[a-zA-Z0-9._-]+$/, "Username may only contain letters, numbers, dots, underscores, or hyphens"),
  full_name: z.string().trim().min(2, "Full name is required").max(80),
  email: z.string().trim().email("Enter a valid email").or(z.literal("")).default(""),
  password: z.string().min(6, "Password must be at least 6 characters").max(128)
});
var loginSchema = z.object({
  username: z.string().trim().min(1, "Username is required").max(60),
  password: z.string().min(1, "Password is required").max(128)
});
var customerSchema = z.object({
  name: z.string().trim().min(2, "Customer name is required").max(120),
  company_name: z.string().trim().max(160).default(""),
  mobile: z.string().trim().min(6, "Mobile number is required").max(30),
  whatsapp: z.string().trim().max(30).default(""),
  email: z.string().trim().email("Please enter a valid email address").or(z.literal("")).default(""),
  address: z.string().trim().max(300).default(""),
  customer_type: z.enum(["Corporate", "Commercial", "Agency", "Walk-in", "Educational", "Government"]).optional(),
  opening_balance: z.coerce.number().finite().min(-1e8).max(1e8).default(0),
  notes: z.string().trim().max(1e3).default(""),
  registration_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Registration date must be YYYY-MM-DD").optional(),
  is_active: z.coerce.number().int().min(0).max(1).default(1)
});
var PREDEFINED_PRODUCTION_FIELD_NAMES = [
  "Lamination Type",
  "Binding Type",
  "Cover GSM",
  "Inside Paper GSM",
  "Cover Paper Type",
  "Paper Colour",
  "Folding Type",
  "Cutting Size",
  "Final Size",
  "Design Type",
  "Number of Pages",
  "Number of Plates",
  "Number of Colours",
  "UV Coating",
  "Spot UV",
  "Foiling",
  "Embossing",
  "Debossing",
  "Die Cutting",
  "Perforation",
  "Creasing",
  "Packaging Type",
  "Bundle Quantity",
  "Delivery Instructions"
];
var CUSTOM_FIELD_TYPES = ["text", "number", "dropdown", "date", "textarea"];
var customProductionFieldSchema = z.object({
  label: z.string().trim().min(1, "Field name is required").max(80),
  field_type: z.enum(CUSTOM_FIELD_TYPES).default("text"),
  placeholder: z.string().trim().max(160).default(""),
  options: z.array(z.string().trim().min(1).max(120)).max(100).optional().default([])
});
var PREDEFINED_PRODUCT_EXTRA_FIELD_NAMES = [
  "Custom Width",
  "Custom Height",
  "Lamination Type",
  "Binding Type",
  "Cover GSM",
  "Inside Paper GSM",
  "Paper Colour",
  "Folding Type",
  "Cutting Size",
  "Final Size",
  "Number of Pages",
  "Number of Plates",
  "Number of Colours",
  "UV Coating",
  "Spot UV",
  "Foiling",
  "Embossing",
  "Debossing",
  "Die Cutting",
  "Perforation",
  "Creasing",
  "Packaging Type",
  "Bundle Quantity",
  "Special Instructions"
];
var jobOrderItemSchema = z.object({
  product_id: z.coerce.number().int().positive().nullable().optional(),
  product_category: z.string().trim().max(100).default(""),
  product_name: z.string().trim().min(2, "Product name is required").max(160),
  quantity: z.coerce.number().int().positive("Quantity must be at least 1").max(1e7),
  custom_width: z.string().trim().max(30).default(""),
  custom_height: z.string().trim().max(30).default(""),
  unit: z.string().trim().max(30).default("pcs"),
  paper_type: z.string().trim().max(80).default(""),
  gsm: z.string().trim().max(40).default(""),
  paper_size: z.string().trim().max(60).default(""),
  printing_colours: z.string().trim().max(100).default(""),
  printing_sides: z.string().trim().max(60).default("Double Side"),
  machine_id: z.coerce.number().int().positive().nullable().optional(),
  finishing: z.string().trim().max(160).default(""),
  special_instructions: z.string().trim().max(600).default(""),
  extra_fields: z.array(
    z.object({
      label: z.string().trim().min(1).max(80),
      value: z.string().trim().max(1e3).default("")
    })
  ).max(60).optional().default([]),
  unit_rate: z.coerce.number().finite().min(0, "Unit rate cannot be negative").max(1e7)
});
var jobOrderSchema = z.object({
  customer_id: z.coerce.number().int().positive("Please select a customer"),
  order_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: JOB_ORDER_STATUS_ENUM.default("Pending"),
  priority: z.enum(["Normal", "Urgent", "High"]).default("Normal"),
  discount_amount: z.coerce.number().finite().min(0).max(1e9).default(0),
  advance_received: z.coerce.number().finite().min(0).max(1e9).default(0),
  advance_method: z.string().trim().max(60).optional(),
  notes: z.string().trim().max(1e3).default(""),
  items: z.array(jobOrderItemSchema).min(1, "Add at least one product item").max(50).optional(),
  // Optional flat fields for backwards compatibility
  product_id: z.coerce.number().int().positive().nullable().optional(),
  product_category: z.string().trim().max(100).optional(),
  product_name: z.string().trim().max(160).optional(),
  paper_type: z.string().trim().max(80).optional(),
  gsm: z.string().trim().max(40).optional(),
  paper_size: z.string().trim().max(60).optional(),
  colour: z.string().trim().max(100).optional(),
  printing_sides: z.string().trim().max(60).optional(),
  custom_width: z.string().trim().max(30).optional(),
  custom_height: z.string().trim().max(30).optional(),
  unit: z.string().trim().max(30).optional(),
  finishing: z.string().trim().max(160).optional(),
  quantity: z.coerce.number().int().positive().max(1e7).optional(),
  unit_price: z.coerce.number().finite().min(0).max(1e7).optional(),
  machine_id: z.coerce.number().int().positive().nullable().optional()
});
var assignMachineSchema = z.object({
  machine_id: z.coerce.number().int().positive("Please select a machine"),
  operator_name: z.string().trim().max(120).default(""),
  production_notes: z.string().trim().max(1e3).default(""),
  new_status: JOB_ORDER_STATUS_ENUM.default("Assigned"),
  slip_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
});
var jobOrderStatusSchema = z.object({
  status: JOB_ORDER_STATUS_ENUM,
  machine_id: z.coerce.number().int().positive().nullable().optional(),
  notes: z.string().trim().max(600).default("")
});
var invoiceSpecFieldSchema = z.object({
  label: z.string().trim().max(120).default(""),
  value: z.string().trim().max(1e3).default(""),
  source: z.enum(["job_order", "custom"]).optional().default("job_order")
});
var invoiceItemSchema = z.object({
  product_id: z.coerce.number().int().positive().nullable().optional(),
  product_name: z.string().trim().min(1, "Product name is required").max(160),
  description: z.string().trim().max(4e3).default(""),
  quantity: z.coerce.number().finite().positive("Quantity must be greater than zero").max(1e7),
  unit: z.string().trim().max(30).default("pcs"),
  unit_rate: z.coerce.number().finite().min(0).max(1e7),
  spec_fields: z.array(invoiceSpecFieldSchema).max(100).optional()
});
var invoiceSchema = z.object({
  customer_id: z.coerce.number().int().positive("Please select a customer"),
  job_order_id: z.coerce.number().int().positive().nullable().optional(),
  invoice_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  subtotal: z.coerce.number().finite().min(0).max(1e9).optional(),
  tax_amount: z.coerce.number().finite().min(0).max(1e9).default(0),
  discount_amount: z.coerce.number().finite().min(0).max(1e9).default(0),
  notes: z.string().trim().max(1e3).default(""),
  items: z.array(invoiceItemSchema).min(1).max(100).optional()
});
var invoiceStatusSchema = z.object({
  status: INVOICE_STATUS_ENUM,
  notes: z.string().trim().max(600).default("")
});
var paymentSchema = z.object({
  customer_id: z.coerce.number().int().positive("Please select a customer"),
  invoice_id: z.coerce.number().int().positive().nullable().optional(),
  job_order_id: z.coerce.number().int().positive().nullable().optional(),
  payment_type: z.enum(["Advance", "Payment"]).optional(),
  payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount: z.coerce.number().finite().positive("Payment amount must be greater than zero").max(1e9),
  method: z.string().trim().min(2, "Payment method is required").max(60),
  reference_no: z.string().trim().max(80).default(""),
  notes: z.string().trim().max(600).default("")
});
var ledgerAdjustmentSchema = z.object({
  customer_id: z.coerce.number().int().positive("Please select a customer"),
  adjustment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  type: z.enum(["Debit", "Credit"]),
  amount: z.coerce.number().finite().positive("Amount must be greater than zero").max(1e9),
  reason: z.string().trim().min(2, "Please provide a reason for adjustment").max(400)
});
var expenseSchema = z.object({
  category: z.string().trim().min(2).max(80),
  title: z.string().trim().min(2).max(160),
  vendor: z.string().trim().max(120).default(""),
  amount: z.coerce.number().finite().positive("Expense amount must be positive").max(1e9),
  payment_method: z.string().trim().max(40).default("Cash"),
  expense_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  notes: z.string().trim().max(600).default("")
});
var expenseCategorySchema = z.object({
  name: z.string().trim().min(2, "Category name is required").max(80),
  description: z.string().trim().max(300).default("")
});
var paymentMethodSchema = z.object({
  name: z.string().trim().min(2, "Method name is required").max(60)
});
var EMPLOYMENT_STATUS_ENUM = z.enum(["Active", "Inactive", "On Leave", "Resigned", "Terminated"]);
var EMPLOYEE_DOC_TYPE_ENUM = z.enum(["CNIC", "Photo", "Appointment Letter", "Other"]);
var employeeSchema = z.object({
  employee_code: z.string().trim().min(2, "Employee ID must be at least 2 characters").max(40).regex(/^[A-Za-z0-9._-]+$/, "Employee ID may only contain letters, numbers, dashes, dots, and underscores").optional(),
  full_name: z.string().trim().min(2).max(120),
  father_name: z.string().trim().max(120).optional().default(""),
  designation: z.string().trim().min(2).max(80),
  department: z.string().trim().min(2).max(80).default("Production"),
  phone: z.string().trim().max(30).default(""),
  email: z.string().trim().email("Enter a valid email address").max(120).or(z.literal("")).optional().default(""),
  cnic: z.string().trim().max(30).optional().default(""),
  date_of_birth: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format").or(z.literal("")).optional().default(""),
  address: z.string().trim().max(300).default(""),
  monthly_salary: z.coerce.number().finite().min(0).max(5e7),
  salary_type: z.enum(["Monthly", "Daily", "Hourly", "Contract"]).default("Monthly"),
  emergency_contact: z.string().trim().max(60).default(""),
  notes: z.string().trim().max(1e3).default(""),
  joining_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  is_active: z.coerce.number().int().min(0).max(1).default(1),
  employment_status: EMPLOYMENT_STATUS_ENUM.optional(),
  custom_schedule_enabled: z.coerce.number().int().min(0).max(1).optional().default(0),
  shift_start_time: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use valid time format").or(z.literal("")).optional().default(""),
  shift_end_time: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use valid time format").or(z.literal("")).optional().default(""),
  break_duration_minutes: z.preprocess(
    (v) => v === "" || v === null || v === void 0 ? null : v,
    z.coerce.number().int().min(0).max(480).nullable()
  ).optional(),
  grace_period_minutes: z.preprocess(
    (v) => v === "" || v === null || v === void 0 ? null : v,
    z.coerce.number().int().min(0).max(240).nullable()
  ).optional(),
  standard_working_hours: z.preprocess(
    (v) => v === "" || v === null || v === void 0 ? null : v,
    z.coerce.number().finite().min(1).max(24).nullable()
  ).optional(),
  linked_user_id: z.preprocess(
    (v) => v === "" || v === null || v === void 0 || Number(v) === 0 ? null : v,
    z.coerce.number().int().positive().nullable()
  ).optional(),
  custom_policy_enabled: z.coerce.number().int().min(0).max(1).optional(),
  working_days_per_month: z.preprocess(
    (v) => v === "" || v === null || v === void 0 ? null : v,
    z.coerce.number().int().min(1).max(31).nullable()
  ).optional(),
  overtime_divisor: z.preprocess(
    (v) => v === "" || v === null || v === void 0 ? null : v,
    z.coerce.number().finite().min(0).max(24).nullable()
  ).optional(),
  late_deduction_divisor: z.preprocess(
    (v) => v === "" || v === null || v === void 0 ? null : v,
    z.coerce.number().finite().min(0).max(24).nullable()
  ).optional(),
  paid_leave_deducts_salary: z.preprocess(
    (v) => v === "" || v === null || v === void 0 ? null : v,
    z.coerce.number().int().min(0).max(1).nullable()
  ).optional(),
  unpaid_leave_deducts_daily: z.preprocess(
    (v) => v === "" || v === null || v === void 0 ? null : v,
    z.coerce.number().int().min(0).max(1).nullable()
  ).optional(),
  edit_reason: z.string().trim().max(300).optional().default("")
});
var employeeProfileUpdateSchema = z.object({
  employee_code: z.string().trim().min(2, "Employee ID must be at least 2 characters").max(40).regex(/^[A-Za-z0-9._-]+$/, "Employee ID may only contain letters, numbers, dashes, dots, and underscores").optional(),
  full_name: z.string().trim().min(2, "Full name is required").max(120),
  father_name: z.string().trim().max(120).default(""),
  phone: z.string().trim().max(30).default(""),
  email: z.string().trim().email("Enter a valid email address").max(120).or(z.literal("")).default(""),
  address: z.string().trim().max(300).default(""),
  cnic: z.string().trim().max(30).default(""),
  date_of_birth: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD format").or(z.literal("")).default(""),
  joining_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Joining date must be YYYY-MM-DD"),
  designation: z.string().trim().min(2, "Designation is required").max(80),
  department: z.string().trim().min(2, "Department is required").max(80),
  monthly_salary: z.coerce.number().finite().min(0).max(5e7),
  salary_type: z.enum(["Monthly", "Daily", "Hourly", "Contract"]).optional(),
  employment_status: EMPLOYMENT_STATUS_ENUM.default("Active"),
  emergency_contact: z.string().trim().max(100).default(""),
  notes: z.string().trim().max(1e3).default(""),
  edit_reason: z.string().trim().max(300).optional().default("")
});
var employeePhotoUploadSchema = z.object({
  data_url: z.string().min(20, "Image data is required").max(8e6, "Image payload is too large"),
  reason: z.string().trim().max(300).optional().default("")
});
var employeeDocumentUploadSchema = z.object({
  doc_type: EMPLOYEE_DOC_TYPE_ENUM,
  title: z.string().trim().min(2, "Document title is required").max(140),
  file_name: z.string().trim().min(1, "File name is required").max(200),
  data_url: z.string().min(20, "Document file is required").max(15e6, "Document payload is too large"),
  notes: z.string().trim().max(500).optional().default("")
});
var employeeDocumentUpdateSchema = z.object({
  doc_type: EMPLOYEE_DOC_TYPE_ENUM.optional(),
  title: z.string().trim().min(2, "Document title is required").max(140).optional(),
  file_name: z.string().trim().min(1).max(200).optional(),
  data_url: z.string().min(20).max(15e6).optional(),
  notes: z.string().trim().max(500).optional()
});
var optNullableNum = (min, max, isInt = false) => z.preprocess(
  (v) => v === "" || v === null || v === void 0 ? null : v,
  (isInt ? z.coerce.number().int().min(min).max(max) : z.coerce.number().finite().min(min).max(max)).nullable()
).optional().default(null);
var employeeScheduleSchema = z.object({
  custom_schedule_enabled: z.coerce.number().int().min(0).max(1).default(0),
  shift_start_time: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use valid time format").or(z.literal("")).default(""),
  shift_end_time: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use valid time format").or(z.literal("")).default(""),
  break_duration_minutes: optNullableNum(0, 480, true),
  grace_period_minutes: optNullableNum(0, 240, true),
  standard_working_hours: optNullableNum(1, 24, false)
});
var employeePolicySettingsSchema = z.object({
  monthly_salary: z.coerce.number().finite().min(0).max(5e7).optional(),
  salary_type: z.enum(["Monthly", "Daily", "Hourly", "Contract"]).optional(),
  linked_user_id: optNullableNum(1, 1e9, true),
  custom_schedule_enabled: z.coerce.number().int().min(0).max(1).optional().default(0),
  shift_start_time: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use valid time format").or(z.literal("")).optional().default(""),
  shift_end_time: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use valid time format").or(z.literal("")).optional().default(""),
  break_duration_minutes: optNullableNum(0, 480, true),
  grace_period_minutes: optNullableNum(0, 240, true),
  standard_working_hours: optNullableNum(1, 24, false),
  custom_policy_enabled: z.coerce.number().int().min(0).max(1).optional().default(0),
  weekly_holidays: z.string().trim().max(100).nullable().optional().default(null),
  working_days_per_month: optNullableNum(1, 31, true),
  overtime_divisor: optNullableNum(0, 24, false),
  late_deduction_divisor: optNullableNum(0, 24, false),
  paid_leave_deducts_salary: optNullableNum(0, 1, true),
  unpaid_leave_deducts_daily: optNullableNum(0, 1, true),
  late_deduction_mode: z.enum(["per_minute", "per_hour", "repeated_late", "none"]).nullable().optional().default(null),
  late_rate_per_minute: optNullableNum(0, 1e5, false),
  late_rate_per_hour: optNullableNum(0, 1e6, false),
  repeated_late_count: optNullableNum(1, 31, true),
  repeated_late_penalty_days: optNullableNum(0, 10, false),
  overtime_normal_multiplier: optNullableNum(0, 10, false),
  overtime_holiday_multiplier: optNullableNum(0, 10, false),
  overtime_normal_rate: optNullableNum(0, 1e6, false),
  overtime_holiday_rate: optNullableNum(0, 1e6, false),
  casual_leave_quota: optNullableNum(0, 365, true),
  sick_leave_quota: optNullableNum(0, 365, true),
  annual_leave_quota: optNullableNum(0, 365, true),
  half_day_deduction_factor: optNullableNum(0, 1, false),
  default_bonus: optNullableNum(0, 1e7, false),
  default_other_deduction: optNullableNum(0, 1e7, false),
  reason: z.string().trim().max(300).optional().default("")
});
var leaveRequestCreateSchema = z.object({
  employee_id: z.coerce.number().int().positive("Please select an employee"),
  leave_category: z.enum(["Paid", "Unpaid", "Casual", "Sick", "Annual", "Half-Day"]),
  start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Start date must be YYYY-MM-DD"),
  end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "End date must be YYYY-MM-DD"),
  total_days: z.coerce.number().finite().positive("Total days must be positive").max(365).optional(),
  reason: z.string().trim().max(500).default(""),
  status: z.enum(["Pending", "Approved", "Rejected"]).optional()
});
var leaveRequestActionSchema = z.object({
  status: z.enum(["Approved", "Rejected"]),
  rejection_reason: z.string().trim().max(400).optional().default("")
});
var overtimeRecordSchema = z.object({
  employee_id: z.coerce.number().int().positive("Please select an employee"),
  ot_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD"),
  day_type: z.enum(["Normal", "Holiday"]).default("Normal"),
  ot_hours: z.coerce.number().finite().min(0, "Hours cannot be negative").max(24),
  ot_rate: z.preprocess(
    (v) => v === "" || v === null || v === void 0 ? null : v,
    z.coerce.number().finite().min(0).max(1e6).nullable()
  ).optional(),
  status: z.enum(["Pending", "Approved", "Rejected"]).optional(),
  notes: z.string().trim().max(400).default("")
});
var overtimeActionSchema = z.object({
  status: z.enum(["Approved", "Rejected"]),
  notes: z.string().trim().max(400).optional().default("")
});
var employeeAdvanceSchema = z.object({
  employee_id: z.coerce.number().int().positive("Please select an employee"),
  advance_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD"),
  month_key: z.string().trim().regex(/^\d{4}-\d{2}$/).or(z.literal("")).optional().default(""),
  entry_type: z.enum(["Advance", "Deduction", "Bonus"]).optional().default("Advance"),
  amount: z.coerce.number().finite().positive("Amount must be positive").max(5e7),
  payment_method: z.string().trim().max(60).default("Cash"),
  status: z.enum(["Pending", "Approved", "Deducted", "Cancelled"]).optional().default("Approved"),
  reason: z.string().trim().max(400).default("")
});
var salaryWorkflowActionSchema = z.object({
  reason: z.string().trim().max(300).optional().default("")
});
var bulkPayrollGenerateSchema = z.object({
  month_key: z.string().regex(/^\d{4}-\d{2}$/, "Month must be YYYY-MM"),
  employee_ids: z.array(z.coerce.number().int().positive()).optional(),
  payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  payment_method: z.string().trim().max(60).optional().default("Bank Transfer"),
  auto_mark_unpaid: z.boolean().optional().default(true)
});
var supplierSchema = z.object({
  name: z.string().trim().min(2).max(120),
  company_name: z.string().trim().max(160).default(""),
  phone: z.string().trim().max(30).default(""),
  category: z.string().trim().max(80).default("Paper & Board"),
  address: z.string().trim().max(300).default(""),
  opening_balance: z.coerce.number().finite().default(0),
  notes: z.string().trim().max(600).default(""),
  is_active: z.coerce.number().int().min(0).max(1).default(1)
});
var supplierProductSchema = z.object({
  product_id: z.coerce.number().int().positive("Please select a product"),
  supplier_sku: z.string().trim().max(60).default(""),
  default_unit: z.string().trim().max(30).default(""),
  default_unit_cost: z.preprocess(
    (v) => v === "" || v === null || v === void 0 ? null : v,
    z.coerce.number().finite().min(0, "Default unit cost cannot be negative").max(1e8).nullable()
  ).optional().default(null),
  notes: z.string().trim().max(400).default(""),
  is_active: z.coerce.number().int().min(0).max(1).default(1)
});
var supplierProductUpdateSchema = z.object({
  supplier_sku: z.string().trim().max(60).default(""),
  default_unit: z.string().trim().max(30).default(""),
  default_unit_cost: z.preprocess(
    (v) => v === "" || v === null || v === void 0 ? null : v,
    z.coerce.number().finite().min(0, "Default unit cost cannot be negative").max(1e8).nullable()
  ).optional().default(null),
  notes: z.string().trim().max(400).default(""),
  is_active: z.coerce.number().int().min(0).max(1).default(1)
});
var supplierMasterCategorySchema = z.object({
  name: z.string().trim().min(1, "Category name is required").max(120),
  description: z.string().trim().max(400).optional().default(""),
  is_active: z.coerce.number().int().min(0).max(1).optional().default(1)
});
var supplierMasterProductSchema = z.object({
  name: z.string().trim().min(1, "Product name is required").max(120),
  code: z.string().trim().max(40).optional().default(""),
  category_id: z.coerce.number().int().positive().nullable().optional(),
  unit: z.string().trim().max(30).optional().default("Pcs"),
  base_rate: z.preprocess(
    (v) => v === "" || v === null || v === void 0 ? 0 : v,
    z.coerce.number().finite().min(0, "Purchase price cannot be negative").max(1e8)
  ).optional().default(0),
  description: z.string().trim().max(400).optional().default(""),
  is_active: z.coerce.number().int().min(0).max(1).optional().default(1),
  supplier_id: z.coerce.number().int().positive().nullable().optional(),
  supplier_sku: z.string().trim().max(60).optional().default(""),
  assign_to_supplier: z.boolean().optional().default(false)
});
var purchaseItemSchema = z.object({
  product_id: z.coerce.number().int().positive().nullable().optional(),
  supplier_catalog_id: z.coerce.number().int().positive().nullable().optional(),
  item_name: z.string().trim().min(1, "Item name is required").max(200),
  quantity: z.coerce.number().finite().positive("Quantity must be greater than zero"),
  unit: z.string().trim().min(1, "Unit is required").max(30),
  unit_cost: z.coerce.number().finite().min(0, "Unit price cannot be negative")
});
var purchaseCommonFields = {
  supplier_id: z.coerce.number().int().positive(),
  items: z.array(purchaseItemSchema).min(1, "Add at least one item row").optional(),
  item_description: z.string().trim().max(200).optional(),
  quantity: z.coerce.number().finite().positive().optional(),
  unit_cost: z.coerce.number().finite().min(0).optional(),
  additional_charges: z.coerce.number().finite().min(0, "Additional charges cannot be negative").default(0),
  discount_amount: z.coerce.number().finite().min(0, "Discount cannot be negative").default(0),
  purchase_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: z.enum(["Received", "Ordered", "Pending", "Cancelled"]).default("Received"),
  notes: z.string().trim().max(600).default("")
};
function validatePurchasePayload(data, ctx) {
  if (data.items && data.items.length > 0) return;
  if (!data.item_description || data.item_description.trim().length < 2) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["items"],
      message: "Provide at least one purchase item row or a valid item description."
    });
  }
  if (data.quantity === void 0 || !(data.quantity > 0)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["quantity"],
      message: "Quantity must be greater than zero."
    });
  }
  if (data.unit_cost === void 0 || data.unit_cost < 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["unit_cost"],
      message: "Unit price cannot be negative."
    });
  }
}
var purchaseSchema = z.object({
  ...purchaseCommonFields,
  paid_amount: z.coerce.number().finite().min(0).default(0),
  payment_method: z.string().trim().max(60).default("Bank Transfer")
}).superRefine(validatePurchasePayload);
var purchaseUpdateSchema = z.object({
  ...purchaseCommonFields
}).superRefine(validatePurchasePayload);
var supplierPaymentSchema = z.object({
  supplier_id: z.coerce.number().int().positive(),
  purchase_id: z.coerce.number().int().positive().nullable().optional(),
  payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount: z.coerce.number().finite().positive("Amount must be greater than zero"),
  method: z.string().trim().min(2).max(60).default("Bank Transfer"),
  reference_no: z.string().trim().max(80).default(""),
  notes: z.string().trim().max(400).default("")
});
var ATTENDANCE_STATUS_ENUM = z.enum([
  "Present",
  "Absent",
  "Half Day",
  "Leave",
  "Holiday"
]);
var LEAVE_TYPE_ENUM = z.enum(["None", "Paid", "Unpaid"]);
var TIME_HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
var attendanceEntrySchema = z.object({
  employee_id: z.coerce.number().int().positive("Please select an employee"),
  attendance_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Attendance date must be YYYY-MM-DD"),
  status: ATTENDANCE_STATUS_ENUM,
  leave_type: LEAVE_TYPE_ENUM.default("None"),
  check_in: z.string().trim().regex(TIME_HHMM_REGEX, "Use HH:MM (24-hour) format").or(z.literal("")).default(""),
  check_out: z.string().trim().regex(TIME_HHMM_REGEX, "Use HH:MM (24-hour) format").or(z.literal("")).default(""),
  notes: z.string().trim().max(400).default(""),
  edit_reason: z.string().trim().max(300).optional().default(""),
  manual_edit: z.boolean().optional().default(false),
  override_late_minutes: z.preprocess(
    (v) => v === "" || v === null || v === void 0 ? null : v,
    z.coerce.number().int().min(0).max(1440).nullable()
  ).optional(),
  override_overtime_minutes: z.preprocess(
    (v) => v === "" || v === null || v === void 0 ? null : v,
    z.coerce.number().int().min(0).max(1440).nullable()
  ).optional()
});
var attendanceUpdateSchema = z.object({
  status: ATTENDANCE_STATUS_ENUM,
  leave_type: LEAVE_TYPE_ENUM.default("None"),
  check_in: z.string().trim().regex(TIME_HHMM_REGEX, "Use HH:MM (24-hour) format").or(z.literal("")).default(""),
  check_out: z.string().trim().regex(TIME_HHMM_REGEX, "Use HH:MM (24-hour) format").or(z.literal("")).default(""),
  notes: z.string().trim().max(400).default(""),
  edit_reason: z.string().trim().max(300).optional().default(""),
  manual_edit: z.boolean().optional().default(true),
  override_late_minutes: z.preprocess(
    (v) => v === "" || v === null || v === void 0 ? null : v,
    z.coerce.number().int().min(0).max(1440).nullable()
  ).optional(),
  override_overtime_minutes: z.preprocess(
    (v) => v === "" || v === null || v === void 0 ? null : v,
    z.coerce.number().int().min(0).max(1440).nullable()
  ).optional()
});
var attendanceCheckInSchema = z.object({
  employee_id: z.coerce.number().int().positive("Please select an employee"),
  attendance_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Attendance date must be YYYY-MM-DD"),
  time: z.string().trim().regex(TIME_HHMM_REGEX, "Use HH:MM format").optional(),
  notes: z.string().trim().max(400).optional().default("")
});
var attendanceCheckOutSchema = z.object({
  employee_id: z.coerce.number().int().positive("Please select an employee"),
  attendance_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Attendance date must be YYYY-MM-DD"),
  time: z.string().trim().regex(TIME_HHMM_REGEX, "Use HH:MM format").optional(),
  notes: z.string().trim().max(400).optional()
});
var attendanceBulkSchema = z.object({
  attendance_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Attendance date must be YYYY-MM-DD"),
  entries: z.array(
    z.object({
      employee_id: z.coerce.number().int().positive(),
      status: ATTENDANCE_STATUS_ENUM,
      leave_type: LEAVE_TYPE_ENUM.default("None"),
      check_in: z.string().trim().regex(TIME_HHMM_REGEX, "Use HH:MM (24-hour) format").or(z.literal("")).default(""),
      check_out: z.string().trim().regex(TIME_HHMM_REGEX, "Use HH:MM (24-hour) format").or(z.literal("")).default(""),
      notes: z.string().trim().max(400).default("")
    })
  ).min(1, "Provide at least one attendance entry").max(500)
});
var salaryPaymentSchema = z.object({
  employee_id: z.coerce.number().int().positive(),
  month_label: z.string().trim().min(3).max(40),
  month_key: z.string().trim().regex(/^\d{4}-\d{2}$/).or(z.literal("")).optional().default(""),
  salary_type: z.enum(["Monthly", "Daily", "Hourly", "Contract"]).optional(),
  working_days: z.coerce.number().int().min(1).max(31).optional(),
  overtime_divisor: z.coerce.number().finite().min(0).max(24).optional(),
  late_deduction_divisor: z.coerce.number().finite().min(0).max(24).optional(),
  base_salary: z.coerce.number().finite().min(0),
  present_days: z.coerce.number().finite().min(0).max(31).optional(),
  absent_days: z.coerce.number().finite().min(0).max(31).optional(),
  half_days: z.coerce.number().finite().min(0).max(31).optional(),
  paid_leave_days: z.coerce.number().finite().min(0).max(31).optional(),
  unpaid_leave_days: z.coerce.number().finite().min(0).max(31).optional(),
  holiday_days: z.coerce.number().finite().min(0).max(31).optional(),
  late_days: z.coerce.number().int().min(0).max(31).optional(),
  late_minutes: z.coerce.number().finite().min(0).max(5e4).optional(),
  late_deduction_mode: z.enum(["per_minute", "per_hour", "repeated_late", "none"]).optional(),
  late_deduction_rate: z.coerce.number().finite().min(0).max(1e5).optional(),
  late_deduction: z.coerce.number().finite().min(0).max(1e7).optional(),
  late_deduction_manual: z.boolean().optional(),
  ot_hours: z.coerce.number().finite().min(0).max(1e3).optional(),
  ot_rate: z.coerce.number().finite().min(0).max(1e5).optional(),
  ot_amount: z.coerce.number().finite().min(0).max(1e7).optional(),
  ot_manual: z.boolean().optional(),
  normal_ot_hours: z.coerce.number().finite().min(0).max(1e3).optional(),
  normal_ot_rate: z.coerce.number().finite().min(0).max(1e5).optional(),
  normal_ot_amount: z.coerce.number().finite().min(0).max(1e7).optional(),
  holiday_ot_hours: z.coerce.number().finite().min(0).max(1e3).optional(),
  holiday_ot_rate: z.coerce.number().finite().min(0).max(1e5).optional(),
  holiday_ot_amount: z.coerce.number().finite().min(0).max(1e7).optional(),
  leave_deduction: z.coerce.number().finite().min(0).max(1e7).optional(),
  leave_deduction_manual: z.boolean().optional(),
  other_allowances: z.coerce.number().finite().min(0).max(1e7).optional().default(0),
  other_deductions: z.coerce.number().finite().min(0).max(1e7).optional().default(0),
  advance_amount: z.coerce.number().finite().min(0).default(0),
  loan_id: z.coerce.number().int().positive().nullable().optional(),
  loan_deduction: z.coerce.number().finite().min(0).max(1e7).optional().default(0),
  loan_deduction_manual: z.boolean().optional(),
  deductions: z.coerce.number().finite().min(0).default(0),
  bonus: z.coerce.number().finite().min(0).default(0),
  manual_adjustment: z.coerce.number().finite().min(-1e7).max(1e7).optional().default(0),
  adjustment_reason: z.string().trim().max(300).optional().default(""),
  recalculate_from_attendance: z.boolean().optional().default(true),
  use_advanced_formula: z.boolean().optional(),
  amount: z.coerce.number().finite().min(0),
  payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  payment_method: z.string().trim().max(60).default("Bank Transfer"),
  notes: z.string().trim().max(400).default("")
});
var employeeLoanCreateSchema = z.object({
  loan_amount: z.coerce.number().finite().positive("Loan amount must be greater than zero").max(5e7),
  monthly_installment: z.coerce.number().finite().positive("Monthly installment must be greater than zero").max(5e7),
  issue_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD date format"),
  payment_method: z.string().trim().min(1).max(60).default("Cash"),
  reason: z.string().trim().max(250).default(""),
  notes: z.string().trim().max(500).default("")
});
var employeeLoanRepaymentSchema = z.object({
  amount: z.coerce.number().finite().positive("Repayment amount must be greater than zero").max(5e7),
  repayment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD date format"),
  payment_method: z.string().trim().min(1).max(60).default("Cash"),
  description: z.string().trim().max(250).default("Manual cash repayment"),
  notes: z.string().trim().max(500).default("")
});
var employeeLoanAdjustSchema = z.object({
  monthly_installment: z.coerce.number().finite().positive("Monthly installment must be greater than zero").max(5e7),
  effective_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD date format").optional(),
  reason: z.string().trim().min(2, "Please provide a brief reason").max(250),
  notes: z.string().trim().max(500).default("")
});
var employeeLoanReverseSchema = z.object({
  reason: z.string().trim().min(3, "Please provide a reversal reason").max(300)
});
var createUserSchema = z.object({
  username: z.string().trim().min(3).max(40).regex(/^[a-zA-Z0-9._-]+$/),
  full_name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().or(z.literal("")).default(""),
  password: z.string().min(6).max(128),
  role_id: z.coerce.number().int().positive(),
  is_active: z.coerce.number().int().min(0).max(1).default(1)
});
var updateUserSchema = z.object({
  full_name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().or(z.literal("")).default(""),
  role_id: z.coerce.number().int().positive(),
  is_active: z.coerce.number().int().min(0).max(1),
  new_password: z.string().min(6).max(128).optional().or(z.literal(""))
});
var settingsSchema = z.record(z.string(), z.string().max(1e3));
var masterDataItemSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  code: z.string().trim().max(40).optional(),
  description: z.string().trim().max(400).optional(),
  category_id: z.coerce.number().int().positive().nullable().optional(),
  model: z.string().trim().max(80).optional(),
  capacity: z.string().trim().max(80).optional(),
  status: z.string().trim().max(40).optional(),
  assigned_operator: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(500).optional(),
  base_rate: z.coerce.number().finite().min(0).optional(),
  unit: z.string().trim().max(30).optional(),
  default_paper_type: z.string().trim().max(80).optional(),
  default_gsm: z.string().trim().max(40).optional(),
  default_paper_size: z.string().trim().max(60).optional(),
  default_colour: z.string().trim().max(80).optional(),
  default_finishing: z.string().trim().max(120).optional(),
  default_printing_sides: z.string().trim().max(60).optional(),
  extra_fields: z.array(
    z.object({
      label: z.enum(PREDEFINED_PRODUCT_EXTRA_FIELD_NAMES),
      value: z.string().trim().max(600).default("")
    })
  ).max(PREDEFINED_PRODUCT_EXTRA_FIELD_NAMES.length).optional(),
  gsm_value: z.coerce.number().int().positive().max(2e3).optional(),
  dimensions: z.string().trim().max(60).optional(),
  is_active: z.coerce.number().int().min(0).max(1).optional()
});
var productPropagateUpdateSchema = z.object({
  name: z.string().trim().min(1, "Product name is required").max(120),
  code: z.string().trim().min(1, "Product SKU / Code is required").max(40),
  description: z.string().trim().max(400).optional().default(""),
  base_rate: z.coerce.number().finite().min(0, "Rate cannot be negative"),
  unit: z.string().trim().min(1, "Unit is required").max(30).optional().default("pcs"),
  category_id: z.coerce.number().int().positive().nullable().optional(),
  default_paper_type: z.string().trim().max(80).optional().default(""),
  default_gsm: z.string().trim().max(40).optional().default(""),
  default_paper_size: z.string().trim().max(60).optional().default(""),
  default_colour: z.string().trim().max(80).optional().default(""),
  default_finishing: z.string().trim().max(120).optional().default(""),
  default_printing_sides: z.string().trim().max(60).optional().default("")
});

// server/bulkRoutes.ts
var idsSchema = z2.array(z2.coerce.number().int().positive()).min(1, "Select at least one record.").max(500, "You can process up to 500 records at a time.").transform((arr) => Array.from(new Set(arr)));
var ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
var notesModeSchema = z2.enum(["replace", "append"]).default("replace");
var bulkDeleteSchema = z2.object({
  ids: idsSchema
});
var customersBulkEditSchema = z2.object({
  ids: idsSchema,
  updates: z2.object({
    customer_type: z2.enum(["Corporate", "Commercial", "Agency", "Walk-in", "Educational", "Government"]).optional(),
    email: z2.string().trim().email("Please enter a valid email address").or(z2.literal("")).optional(),
    is_active: z2.coerce.number().int().min(0).max(1).optional(),
    address: z2.string().trim().max(300).optional(),
    notes: z2.string().trim().max(1e3).optional(),
    notes_mode: notesModeSchema.optional()
  }).refine(
    (u) => u.customer_type !== void 0 || u.email !== void 0 || u.is_active !== void 0 || u.address !== void 0 || u.notes !== void 0,
    { message: "Select at least one field to update." }
  )
});
var jobOrdersBulkEditSchema = z2.object({
  ids: idsSchema,
  updates: z2.object({
    status: JOB_ORDER_STATUS_ENUM.optional(),
    priority: z2.enum(["Normal", "Urgent", "High"]).optional(),
    machine_id: z2.coerce.number().int().positive().nullable().optional(),
    assigned_operator: z2.string().trim().max(120).optional(),
    due_date: z2.string().regex(ISO_DATE_RE, "Due date must be YYYY-MM-DD").optional(),
    notes: z2.string().trim().max(1e3).optional(),
    notes_mode: notesModeSchema.optional()
  }).refine(
    (u) => u.status !== void 0 || u.priority !== void 0 || u.machine_id !== void 0 || u.assigned_operator !== void 0 || u.due_date !== void 0 || u.notes !== void 0,
    { message: "Select at least one field to update." }
  )
});
var invoicesBulkEditSchema = z2.object({
  ids: idsSchema,
  updates: z2.object({
    status: INVOICE_STATUS_ENUM.optional(),
    due_date: z2.string().regex(ISO_DATE_RE, "Due date must be YYYY-MM-DD").optional(),
    notes: z2.string().trim().max(1e3).optional(),
    notes_mode: notesModeSchema.optional()
  }).refine(
    (u) => u.status !== void 0 || u.due_date !== void 0 || u.notes !== void 0,
    { message: "Select at least one field to update." }
  )
});
var paymentsBulkEditSchema = z2.object({
  ids: idsSchema,
  updates: z2.object({
    method: z2.string().trim().min(2).max(60).optional(),
    payment_date: z2.string().regex(ISO_DATE_RE, "Payment date must be YYYY-MM-DD").optional(),
    reference_no: z2.string().trim().max(80).optional(),
    notes: z2.string().trim().max(600).optional(),
    notes_mode: notesModeSchema.optional()
  }).refine(
    (u) => u.method !== void 0 || u.payment_date !== void 0 || u.reference_no !== void 0 || u.notes !== void 0,
    { message: "Select at least one field to update." }
  )
});
var expensesBulkEditSchema = z2.object({
  ids: idsSchema,
  updates: z2.object({
    category: z2.string().trim().min(2).max(80).optional(),
    payment_method: z2.string().trim().min(2).max(40).optional(),
    vendor: z2.string().trim().max(120).optional(),
    expense_date: z2.string().regex(ISO_DATE_RE, "Expense date must be YYYY-MM-DD").optional(),
    notes: z2.string().trim().max(600).optional(),
    notes_mode: notesModeSchema.optional()
  }).refine(
    (u) => u.category !== void 0 || u.payment_method !== void 0 || u.vendor !== void 0 || u.expense_date !== void 0 || u.notes !== void 0,
    { message: "Select at least one field to update." }
  )
});
var suppliersBulkEditSchema = z2.object({
  ids: idsSchema,
  updates: z2.object({
    category: z2.string().trim().min(2).max(80).optional(),
    is_active: z2.coerce.number().int().min(0).max(1).optional(),
    address: z2.string().trim().max(300).optional(),
    notes: z2.string().trim().max(600).optional(),
    notes_mode: notesModeSchema.optional()
  }).refine(
    (u) => u.category !== void 0 || u.is_active !== void 0 || u.address !== void 0 || u.notes !== void 0,
    { message: "Select at least one field to update." }
  )
});
var employeesBulkEditSchema = z2.object({
  ids: idsSchema,
  updates: z2.object({
    department: z2.string().trim().min(2).max(80).optional(),
    designation: z2.string().trim().min(2).max(80).optional(),
    salary_type: z2.enum(["Monthly", "Daily", "Contract"]).optional(),
    is_active: z2.coerce.number().int().min(0).max(1).optional(),
    notes: z2.string().trim().max(600).optional(),
    notes_mode: notesModeSchema.optional()
  }).refine(
    (u) => u.department !== void 0 || u.designation !== void 0 || u.salary_type !== void 0 || u.is_active !== void 0 || u.notes !== void 0,
    { message: "Select at least one field to update." }
  )
});
var attendanceBulkEditSchema = z2.object({
  ids: idsSchema,
  updates: z2.object({
    status: ATTENDANCE_STATUS_ENUM.optional(),
    leave_type: LEAVE_TYPE_ENUM.optional(),
    notes: z2.string().trim().max(400).optional(),
    notes_mode: notesModeSchema.optional(),
    edit_reason: z2.string().trim().max(300).optional()
  }).refine(
    (u) => u.status !== void 0 || u.leave_type !== void 0 || u.notes !== void 0,
    { message: "Select at least one field to update." }
  )
});
var salariesBulkEditSchema = z2.object({
  ids: idsSchema,
  updates: z2.object({
    payment_method: z2.string().trim().min(2).max(60).optional(),
    payment_date: z2.string().regex(ISO_DATE_RE, "Payment date must be YYYY-MM-DD").optional(),
    notes: z2.string().trim().max(400).optional(),
    notes_mode: notesModeSchema.optional()
  }).refine(
    (u) => u.payment_method !== void 0 || u.payment_date !== void 0 || u.notes !== void 0,
    { message: "Select at least one field to update." }
  )
});
var productsBulkEditSchema = z2.object({
  ids: idsSchema,
  updates: z2.object({
    category_id: z2.coerce.number().int().positive().nullable().optional(),
    unit: z2.string().trim().min(1).max(30).optional(),
    base_rate: z2.coerce.number().finite().min(0).max(1e8).optional(),
    default_paper_type: z2.string().trim().max(80).optional(),
    default_gsm: z2.string().trim().max(40).optional(),
    default_paper_size: z2.string().trim().max(60).optional(),
    default_colour: z2.string().trim().max(80).optional(),
    default_finishing: z2.string().trim().max(120).optional(),
    default_printing_sides: z2.string().trim().max(60).optional(),
    is_active: z2.coerce.number().int().min(0).max(1).optional()
  }).refine(
    (u) => u.category_id !== void 0 || u.unit !== void 0 || u.base_rate !== void 0 || u.default_paper_type !== void 0 || u.default_gsm !== void 0 || u.default_paper_size !== void 0 || u.default_colour !== void 0 || u.default_finishing !== void 0 || u.default_printing_sides !== void 0 || u.is_active !== void 0,
    { message: "Select at least one field to update." }
  )
});
function zodErr(res, err) {
  const first = err.issues[0];
  res.status(400).json({ error: first ? `${first.message}` : "Invalid request payload." });
}
function mergeNotes(existing, next, mode, maxLen = 1e3) {
  if (mode === "append") {
    const trimmed = next.trim();
    if (!trimmed) return existing;
    const base = (existing || "").trim();
    const combined = base ? `${base} | ${trimmed}` : trimmed;
    return combined.slice(0, maxLen);
  }
  return next.slice(0, maxLen);
}
function formatSummary(updates) {
  const parts = [];
  for (const [k, v] of Object.entries(updates)) {
    if (k === "notes_mode" || k === "edit_reason" || v === void 0) continue;
    parts.push(`${k}=${v === null ? "none" : String(v)}`);
  }
  return parts.join(", ");
}
function getSettingsMap() {
  const rows = getDb().prepare(`SELECT setting_key, setting_value FROM company_settings`).all();
  const map = {};
  for (const r of rows) {
    map[String(r.setting_key)] = String(r.setting_value);
  }
  return map;
}
function recomputeInvoiceAndJobOrderBulk(tx, invoiceId, jobOrderId) {
  let effectiveInvoiceId = invoiceId;
  let effectiveJobOrderId = jobOrderId;
  if (effectiveInvoiceId && !effectiveJobOrderId) {
    const invRow = tx.prepare(`SELECT job_order_id FROM invoices WHERE id = ?`).get(effectiveInvoiceId);
    if (invRow?.job_order_id) effectiveJobOrderId = Number(invRow.job_order_id);
  }
  if (!effectiveInvoiceId && effectiveJobOrderId) {
    const invRow = tx.prepare(`SELECT id FROM invoices WHERE job_order_id = ? AND status != 'Cancelled' ORDER BY id DESC LIMIT 1`).get(effectiveJobOrderId);
    if (invRow?.id) effectiveInvoiceId = Number(invRow.id);
  }
  if (effectiveInvoiceId) {
    const inv = tx.prepare(`SELECT id, total_amount, status, job_order_id FROM invoices WHERE id = ?`).get(effectiveInvoiceId);
    if (inv) {
      const linkedJo = inv.job_order_id ? Number(inv.job_order_id) : null;
      const sumRow = linkedJo ? tx.prepare(
        `SELECT COALESCE(SUM(amount), 0) AS s FROM payments
               WHERE invoice_id = ? OR (job_order_id = ? AND invoice_id IS NULL)`
      ).get(effectiveInvoiceId, linkedJo) : tx.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE invoice_id = ?`).get(effectiveInvoiceId);
      const totalPaid = Math.round(Number(sumRow?.s ?? 0) * 100) / 100;
      const nextStatus = inv.status === "Cancelled" ? "Cancelled" : deriveInvoiceStatus(Number(inv.total_amount), totalPaid);
      tx.prepare(`UPDATE invoices SET paid_amount = ?, status = ?, updated_at = datetime('now') WHERE id = ?`).run(
        totalPaid,
        nextStatus,
        effectiveInvoiceId
      );
    }
  }
  if (effectiveJobOrderId) {
    const jo = tx.prepare(`SELECT id, total_amount FROM job_orders WHERE id = ?`).get(effectiveJobOrderId);
    if (jo) {
      const invIds = tx.prepare(`SELECT id FROM invoices WHERE job_order_id = ?`).all(effectiveJobOrderId);
      let paidRow;
      if (invIds.length > 0) {
        const ph = invIds.map(() => "?").join(",");
        paidRow = tx.prepare(
          `SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE job_order_id = ? OR invoice_id IN (${ph})`
        ).get(effectiveJobOrderId, ...invIds.map((r) => Number(r.id)));
      } else {
        paidRow = tx.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE job_order_id = ?`).get(effectiveJobOrderId);
      }
      const totalPaid = Math.round(Number(paidRow?.s ?? 0) * 100) / 100;
      const remaining = Math.max(0, Math.round((Number(jo.total_amount) - totalPaid) * 100) / 100);
      tx.prepare(`UPDATE job_orders SET remaining_balance = ?, updated_at = datetime('now') WHERE id = ?`).run(
        remaining,
        effectiveJobOrderId
      );
    }
  }
}
function registerBulkRoutes(router) {
  router.post("/bulk/customers/edit", requirePermission("customers.manage"), (req, res) => {
    const parsed = customersBulkEditSchema.safeParse(req.body);
    if (!parsed.success) {
      zodErr(res, parsed.error);
      return;
    }
    const { ids, updates } = parsed.data;
    try {
      const result = withTransaction((tx) => {
        const ph = ids.map(() => "?").join(",");
        const rows = tx.prepare(`SELECT id, customer_code, name, notes FROM customers WHERE id IN (${ph})`).all(...ids);
        if (rows.length === 0) {
          return { updated: 0, skipped: ids.map((id) => ({ id, label: `#${id}`, reason: "Customer not found" })) };
        }
        const updatedCodes = [];
        const foundIds = /* @__PURE__ */ new Set();
        for (const row of rows) {
          foundIds.add(Number(row.id));
          const sets = [];
          const params = [];
          if (updates.customer_type !== void 0) {
            sets.push("customer_type = ?");
            params.push(updates.customer_type);
          }
          if (updates.email !== void 0) {
            sets.push("email = ?");
            params.push(updates.email);
          }
          if (updates.is_active !== void 0) {
            sets.push("is_active = ?");
            params.push(updates.is_active);
          }
          if (updates.address !== void 0) {
            sets.push("address = ?");
            params.push(updates.address);
          }
          if (updates.notes !== void 0) {
            sets.push("notes = ?");
            params.push(mergeNotes(row.notes || "", updates.notes, updates.notes_mode, 1e3));
          }
          sets.push("updated_at = datetime('now')");
          params.push(row.id);
          tx.prepare(`UPDATE customers SET ${sets.join(", ")} WHERE id = ?`).run(...params);
          updatedCodes.push(row.customer_code);
        }
        const skipped = ids.filter((id) => !foundIds.has(id)).map((id) => ({ id, label: `#${id}`, reason: "Customer not found" }));
        if (req.authUser && updatedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            "BULK_UPDATE",
            "Customer",
            `${updatedCodes.length} records`,
            `Updated ${updatedCodes.slice(0, 15).join(", ")}${updatedCodes.length > 15 ? "\u2026" : ""} [${formatSummary(updates)}]`
          );
        }
        return { updated: updatedCodes.length, skipped };
      });
      res.json(result);
    } catch {
      res.status(500).json({ error: "Failed to bulk update customers." });
    }
  });
  router.post("/bulk/customers/delete", requirePermission("customers.delete"), (req, res) => {
    const parsed = bulkDeleteSchema.safeParse(req.body);
    if (!parsed.success) {
      zodErr(res, parsed.error);
      return;
    }
    const { ids } = parsed.data;
    try {
      const result = withTransaction((tx) => {
        const deletedCodes = [];
        const deletedIds = [];
        const skipped = [];
        for (const id of ids) {
          const existing = tx.prepare(`SELECT id, customer_code, name FROM customers WHERE id = ?`).get(id);
          if (!existing) {
            skipped.push({ id, label: `#${id}`, reason: "Customer not found" });
            continue;
          }
          const jobOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE customer_id = ?`).get(id)?.c ?? 0);
          const invoices = Number(tx.prepare(`SELECT COUNT(*) AS c FROM invoices WHERE customer_id = ?`).get(id)?.c ?? 0);
          const payments = Number(tx.prepare(`SELECT COUNT(*) AS c FROM payments WHERE customer_id = ?`).get(id)?.c ?? 0);
          const adjustments = Number(tx.prepare(`SELECT COUNT(*) AS c FROM ledger_adjustments WHERE customer_id = ?`).get(id)?.c ?? 0);
          const check = canSafelyDeleteCustomer({ jobOrders, invoices, payments });
          if (!check.allowed || adjustments > 0) {
            skipped.push({
              id,
              label: `${existing.customer_code} \u2014 ${existing.name}`,
              reason: !check.allowed ? check.reason : "Has recorded ledger adjustments. Mark Inactive instead."
            });
            continue;
          }
          tx.prepare(`DELETE FROM customers WHERE id = ?`).run(id);
          deletedCodes.push(existing.customer_code);
          deletedIds.push(id);
        }
        if (req.authUser && deletedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            "BULK_DELETE",
            "Customer",
            `${deletedCodes.length} records`,
            `Deleted unlinked customers: ${deletedCodes.slice(0, 15).join(", ")}${deletedCodes.length > 15 ? "\u2026" : ""}${skipped.length ? ` (skipped ${skipped.length} linked)` : ""}`
          );
        }
        return { deleted: deletedIds.length, deletedIds, skipped };
      });
      if (result.deleted === 0 && result.skipped.length > 0) {
        res.status(409).json({
          error: "No selected customers could be deleted because they have linked financial or order records.",
          ...result
        });
        return;
      }
      res.json(result);
    } catch {
      res.status(500).json({ error: "Failed to bulk delete customers." });
    }
  });
  router.post("/bulk/job-orders/edit", requirePermission("orders.manage"), (req, res) => {
    const parsed = jobOrdersBulkEditSchema.safeParse(req.body);
    if (!parsed.success) {
      zodErr(res, parsed.error);
      return;
    }
    const { ids, updates } = parsed.data;
    try {
      const result = withTransaction((tx) => {
        let machineName = "";
        if (updates.machine_id !== void 0 && updates.machine_id !== null) {
          const m = tx.prepare(`SELECT id, name FROM machines WHERE id = ?`).get(updates.machine_id);
          if (!m) throw new Error("MACHINE_NOT_FOUND");
          machineName = m.name;
        }
        const ph = ids.map(() => "?").join(",");
        const rows = tx.prepare(`SELECT id, order_number, status, machine_id, notes FROM job_orders WHERE id IN (${ph})`).all(...ids);
        const updatedCodes = [];
        const foundIds = /* @__PURE__ */ new Set();
        for (const row of rows) {
          foundIds.add(Number(row.id));
          const sets = [];
          const params = [];
          if (updates.status !== void 0) {
            sets.push("status = ?");
            params.push(updates.status);
          }
          if (updates.priority !== void 0) {
            sets.push("priority = ?");
            params.push(updates.priority);
          }
          if (updates.machine_id !== void 0) {
            sets.push("machine_id = ?");
            params.push(updates.machine_id);
          }
          if (updates.assigned_operator !== void 0) {
            sets.push("assigned_operator = ?");
            params.push(updates.assigned_operator);
          }
          if (updates.due_date !== void 0) {
            sets.push("due_date = ?");
            params.push(updates.due_date);
          }
          if (updates.notes !== void 0) {
            sets.push("notes = ?");
            params.push(mergeNotes(row.notes || "", updates.notes, updates.notes_mode, 1e3));
          }
          sets.push("updated_at = datetime('now')");
          params.push(row.id);
          tx.prepare(`UPDATE job_orders SET ${sets.join(", ")} WHERE id = ?`).run(...params);
          if (updates.status !== void 0 && updates.status !== row.status) {
            const effMachineId = updates.machine_id !== void 0 ? updates.machine_id : row.machine_id;
            let effMachineName = machineName;
            if (!effMachineName && effMachineId) {
              const mRow = tx.prepare(`SELECT name FROM machines WHERE id = ?`).get(effMachineId);
              effMachineName = mRow?.name || "";
            }
            tx.prepare(
              `INSERT INTO production_history (job_order_id, previous_status, new_status, machine_id, machine_name, changed_by, notes)
               VALUES (?, ?, ?, ?, ?, ?, ?)`
            ).run(
              row.id,
              row.status,
              updates.status,
              effMachineId ?? null,
              effMachineName,
              req.authUser?.username || "system",
              `Bulk updated status to ${updates.status}`
            );
          }
          updatedCodes.push(row.order_number);
        }
        const skipped = ids.filter((id) => !foundIds.has(id)).map((id) => ({ id, label: `#${id}`, reason: "Job order not found" }));
        if (req.authUser && updatedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            "BULK_UPDATE",
            "JobOrder",
            `${updatedCodes.length} records`,
            `Updated ${updatedCodes.slice(0, 15).join(", ")}${updatedCodes.length > 15 ? "\u2026" : ""} [${formatSummary(updates)}]`
          );
        }
        return { updated: updatedCodes.length, skipped };
      });
      res.json(result);
    } catch (err) {
      if (err instanceof Error && err.message === "MACHINE_NOT_FOUND") {
        res.status(404).json({ error: "Selected machine does not exist." });
        return;
      }
      res.status(500).json({ error: "Failed to bulk update job orders." });
    }
  });
  router.post("/bulk/job-orders/delete", requirePermission("orders.manage"), (req, res) => {
    const parsed = bulkDeleteSchema.safeParse(req.body);
    if (!parsed.success) {
      zodErr(res, parsed.error);
      return;
    }
    const { ids } = parsed.data;
    try {
      const result = withTransaction((tx) => {
        const deletedCodes = [];
        const deletedIds = [];
        const skipped = [];
        for (const id of ids) {
          const existing = tx.prepare(`SELECT id, order_number FROM job_orders WHERE id = ?`).get(id);
          if (!existing) {
            skipped.push({ id, label: `#${id}`, reason: "Job order not found" });
            continue;
          }
          const invCount = Number(tx.prepare(`SELECT COUNT(*) AS c FROM invoices WHERE job_order_id = ?`).get(id)?.c ?? 0);
          const payCount = Number(tx.prepare(`SELECT COUNT(*) AS c FROM payments WHERE job_order_id = ?`).get(id)?.c ?? 0);
          const slipCount = Number(tx.prepare(`SELECT COUNT(*) AS c FROM machine_slips WHERE job_order_id = ?`).get(id)?.c ?? 0);
          if (invCount > 0 || payCount > 0 || slipCount > 0) {
            const reasons = [];
            if (invCount > 0) reasons.push(`${invCount} invoice(s)`);
            if (payCount > 0) reasons.push(`${payCount} payment(s)`);
            if (slipCount > 0) reasons.push(`${slipCount} machine slip(s)`);
            skipped.push({
              id,
              label: existing.order_number,
              reason: `Protected: linked to ${reasons.join(", ")}.`
            });
            continue;
          }
          tx.prepare(`DELETE FROM job_orders WHERE id = ?`).run(id);
          deletedCodes.push(existing.order_number);
          deletedIds.push(id);
        }
        if (req.authUser && deletedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            "BULK_DELETE",
            "JobOrder",
            `${deletedCodes.length} records`,
            `Deleted unlinked job orders: ${deletedCodes.slice(0, 15).join(", ")}${deletedCodes.length > 15 ? "\u2026" : ""}${skipped.length ? ` (skipped ${skipped.length} protected)` : ""}`
          );
        }
        return { deleted: deletedIds.length, deletedIds, skipped };
      });
      if (result.deleted === 0 && result.skipped.length > 0) {
        res.status(409).json({
          error: "No selected job orders could be deleted because they have linked invoices, payments, or machine slips.",
          ...result
        });
        return;
      }
      res.json(result);
    } catch {
      res.status(500).json({ error: "Failed to bulk delete job orders." });
    }
  });
  router.post("/bulk/invoices/edit", requirePermission("invoices.manage"), (req, res) => {
    const parsed = invoicesBulkEditSchema.safeParse(req.body);
    if (!parsed.success) {
      zodErr(res, parsed.error);
      return;
    }
    const { ids, updates } = parsed.data;
    try {
      const result = withTransaction((tx) => {
        const ph = ids.map(() => "?").join(",");
        const rows = tx.prepare(`SELECT id, invoice_number, paid_amount, status, notes, job_order_id FROM invoices WHERE id IN (${ph})`).all(...ids);
        const updatedCodes = [];
        const skipped = [];
        const foundIds = /* @__PURE__ */ new Set();
        for (const row of rows) {
          foundIds.add(Number(row.id));
          if (updates.status === "Cancelled") {
            const linkedPay = Number(
              tx.prepare(
                row.job_order_id ? `SELECT COUNT(*) AS c FROM payments WHERE invoice_id = ? OR (job_order_id = ? AND invoice_id IS NULL)` : `SELECT COUNT(*) AS c FROM payments WHERE invoice_id = ?`
              ).get(...row.job_order_id ? [row.id, row.job_order_id] : [row.id])?.c ?? 0
            );
            if (Number(row.paid_amount) > 0 || linkedPay > 0) {
              skipped.push({
                id: row.id,
                label: row.invoice_number,
                reason: "Cannot cancel an invoice with recorded payments."
              });
              continue;
            }
          }
          if (updates.status !== void 0 && updates.status !== "Cancelled" && row.status === "Cancelled") {
            skipped.push({
              id: row.id,
              label: row.invoice_number,
              reason: "Cancelled invoices cannot be reopened in bulk."
            });
            continue;
          }
          const sets = [];
          const params = [];
          if (updates.status !== void 0) {
            sets.push("status = ?");
            params.push(updates.status);
          }
          if (updates.due_date !== void 0) {
            sets.push("due_date = ?");
            params.push(updates.due_date);
          }
          if (updates.notes !== void 0) {
            sets.push("notes = ?");
            params.push(mergeNotes(row.notes || "", updates.notes, updates.notes_mode, 1e3));
          }
          sets.push("updated_at = datetime('now')");
          params.push(row.id);
          tx.prepare(`UPDATE invoices SET ${sets.join(", ")} WHERE id = ?`).run(...params);
          updatedCodes.push(row.invoice_number);
        }
        for (const id of ids) {
          if (!foundIds.has(id)) skipped.push({ id, label: `#${id}`, reason: "Invoice not found" });
        }
        if (req.authUser && updatedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            "BULK_UPDATE",
            "Invoice",
            `${updatedCodes.length} records`,
            `Updated ${updatedCodes.slice(0, 15).join(", ")}${updatedCodes.length > 15 ? "\u2026" : ""} [${formatSummary(updates)}]${skipped.length ? ` (skipped ${skipped.length})` : ""}`
          );
        }
        return { updated: updatedCodes.length, skipped };
      });
      if (result.updated === 0 && result.skipped.length > 0) {
        res.status(409).json({
          error: "No selected invoices could be updated due to payment or status protections.",
          ...result
        });
        return;
      }
      res.json(result);
    } catch {
      res.status(500).json({ error: "Failed to bulk update invoices." });
    }
  });
  router.post("/bulk/invoices/delete", requirePermission("invoices.manage"), (req, res) => {
    const parsed = bulkDeleteSchema.safeParse(req.body);
    if (!parsed.success) {
      zodErr(res, parsed.error);
      return;
    }
    const { ids } = parsed.data;
    try {
      const result = withTransaction((tx) => {
        const deletedCodes = [];
        const deletedIds = [];
        const skipped = [];
        for (const id of ids) {
          const existing = tx.prepare(`SELECT id, invoice_number, job_order_id, paid_amount, total_amount FROM invoices WHERE id = ?`).get(id);
          if (!existing) {
            skipped.push({ id, label: `#${id}`, reason: "Invoice not found" });
            continue;
          }
          const linkedJoId = existing.job_order_id ? Number(existing.job_order_id) : null;
          const payRow = linkedJoId ? tx.prepare(
            `SELECT COUNT(*) AS c, COALESCE(SUM(amount), 0) AS total FROM payments
                   WHERE invoice_id = ? OR (job_order_id = ? AND invoice_id IS NULL)`
          ).get(id, linkedJoId) : tx.prepare(`SELECT COUNT(*) AS c, COALESCE(SUM(amount), 0) AS total FROM payments WHERE invoice_id = ?`).get(id);
          const paymentCount = Number(payRow?.c ?? 0);
          const paidTotal = Math.max(Number(payRow?.total ?? 0), Number(existing.paid_amount ?? 0));
          if (paymentCount > 0 || paidTotal > 0) {
            skipped.push({
              id,
              label: existing.invoice_number,
              reason: `Protected: has ${paymentCount} linked payment(s) totaling ${Math.round(paidTotal * 100) / 100}.`
            });
            continue;
          }
          tx.prepare(`DELETE FROM invoices WHERE id = ?`).run(id);
          if (linkedJoId) {
            recomputeInvoiceAndJobOrderBulk(tx, null, linkedJoId);
          }
          deletedCodes.push(existing.invoice_number);
          deletedIds.push(id);
        }
        if (req.authUser && deletedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            "BULK_DELETE",
            "Invoice",
            `${deletedCodes.length} records`,
            `Deleted unpaid invoices: ${deletedCodes.slice(0, 15).join(", ")}${deletedCodes.length > 15 ? "\u2026" : ""}${skipped.length ? ` (skipped ${skipped.length} paid)` : ""}`
          );
        }
        return { deleted: deletedIds.length, deletedIds, skipped };
      });
      if (result.deleted === 0 && result.skipped.length > 0) {
        res.status(409).json({
          error: "No selected invoices could be deleted because they have recorded payments.",
          ...result
        });
        return;
      }
      res.json(result);
    } catch {
      res.status(500).json({ error: "Failed to bulk delete invoices." });
    }
  });
  router.post("/bulk/payments/edit", requirePermission("payments.manage"), (req, res) => {
    const parsed = paymentsBulkEditSchema.safeParse(req.body);
    if (!parsed.success) {
      zodErr(res, parsed.error);
      return;
    }
    const { ids, updates } = parsed.data;
    try {
      const result = withTransaction((tx) => {
        const ph = ids.map(() => "?").join(",");
        const rows = tx.prepare(`SELECT id, receipt_number, notes FROM payments WHERE id IN (${ph})`).all(...ids);
        const updatedCodes = [];
        const foundIds = /* @__PURE__ */ new Set();
        for (const row of rows) {
          foundIds.add(Number(row.id));
          const sets = [];
          const params = [];
          if (updates.method !== void 0) {
            sets.push("method = ?");
            params.push(updates.method);
          }
          if (updates.payment_date !== void 0) {
            sets.push("payment_date = ?");
            params.push(updates.payment_date);
          }
          if (updates.reference_no !== void 0) {
            sets.push("reference_no = ?");
            params.push(updates.reference_no);
          }
          if (updates.notes !== void 0) {
            sets.push("notes = ?");
            params.push(mergeNotes(row.notes || "", updates.notes, updates.notes_mode, 600));
          }
          params.push(row.id);
          tx.prepare(`UPDATE payments SET ${sets.join(", ")} WHERE id = ?`).run(...params);
          updatedCodes.push(row.receipt_number);
        }
        const skipped = ids.filter((id) => !foundIds.has(id)).map((id) => ({ id, label: `#${id}`, reason: "Payment not found" }));
        if (req.authUser && updatedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            "BULK_UPDATE",
            "Payment",
            `${updatedCodes.length} records`,
            `Updated ${updatedCodes.slice(0, 15).join(", ")}${updatedCodes.length > 15 ? "\u2026" : ""} [${formatSummary(updates)}]`
          );
        }
        return { updated: updatedCodes.length, skipped };
      });
      res.json(result);
    } catch {
      res.status(500).json({ error: "Failed to bulk update payments." });
    }
  });
  router.post("/bulk/payments/delete", requirePermission("payments.manage"), (req, res) => {
    const parsed = bulkDeleteSchema.safeParse(req.body);
    if (!parsed.success) {
      zodErr(res, parsed.error);
      return;
    }
    const { ids } = parsed.data;
    try {
      const result = withTransaction((tx) => {
        const deletedCodes = [];
        const deletedIds = [];
        const skipped = [];
        for (const id of ids) {
          const existing = tx.prepare(`SELECT id, receipt_number, invoice_id, job_order_id, payment_type, amount FROM payments WHERE id = ?`).get(id);
          if (!existing) {
            skipped.push({ id, label: `#${id}`, reason: "Payment not found" });
            continue;
          }
          const invId = existing.invoice_id ? Number(existing.invoice_id) : null;
          const joId = existing.job_order_id ? Number(existing.job_order_id) : null;
          tx.prepare(`DELETE FROM payments WHERE id = ?`).run(id);
          recomputeInvoiceAndJobOrderBulk(tx, invId, joId);
          if (joId && existing.payment_type === "Advance") {
            const advRow = tx.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE job_order_id = ? AND payment_type = 'Advance'`).get(joId);
            const advSum = Math.round(Number(advRow?.s ?? 0) * 100) / 100;
            tx.prepare(`UPDATE job_orders SET advance_received = ?, updated_at = datetime('now') WHERE id = ?`).run(advSum, joId);
          }
          deletedCodes.push(existing.receipt_number);
          deletedIds.push(id);
        }
        if (req.authUser && deletedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            "BULK_DELETE",
            "Payment",
            `${deletedCodes.length} records`,
            `Deleted payment receipts and recalculated balances: ${deletedCodes.slice(0, 15).join(", ")}${deletedCodes.length > 15 ? "\u2026" : ""}`
          );
        }
        return { deleted: deletedIds.length, deletedIds, skipped };
      });
      res.json(result);
    } catch {
      res.status(500).json({ error: "Failed to bulk delete payments." });
    }
  });
  router.post("/bulk/expenses/edit", requirePermission("expenses.manage"), (req, res) => {
    const parsed = expensesBulkEditSchema.safeParse(req.body);
    if (!parsed.success) {
      zodErr(res, parsed.error);
      return;
    }
    const { ids, updates } = parsed.data;
    try {
      const result = withTransaction((tx) => {
        const ph = ids.map(() => "?").join(",");
        const rows = tx.prepare(`SELECT id, expense_number, notes FROM expenses WHERE id IN (${ph})`).all(...ids);
        const updatedCodes = [];
        const foundIds = /* @__PURE__ */ new Set();
        for (const row of rows) {
          foundIds.add(Number(row.id));
          const sets = [];
          const params = [];
          if (updates.category !== void 0) {
            sets.push("category = ?");
            params.push(updates.category);
          }
          if (updates.payment_method !== void 0) {
            sets.push("payment_method = ?");
            params.push(updates.payment_method);
          }
          if (updates.vendor !== void 0) {
            sets.push("vendor = ?");
            params.push(updates.vendor);
          }
          if (updates.expense_date !== void 0) {
            sets.push("expense_date = ?");
            params.push(updates.expense_date);
          }
          if (updates.notes !== void 0) {
            sets.push("notes = ?");
            params.push(mergeNotes(row.notes || "", updates.notes, updates.notes_mode, 600));
          }
          params.push(row.id);
          tx.prepare(`UPDATE expenses SET ${sets.join(", ")} WHERE id = ?`).run(...params);
          updatedCodes.push(row.expense_number);
        }
        const skipped = ids.filter((id) => !foundIds.has(id)).map((id) => ({ id, label: `#${id}`, reason: "Expense not found" }));
        if (req.authUser && updatedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            "BULK_UPDATE",
            "Expense",
            `${updatedCodes.length} records`,
            `Updated ${updatedCodes.slice(0, 15).join(", ")}${updatedCodes.length > 15 ? "\u2026" : ""} [${formatSummary(updates)}]`
          );
        }
        return { updated: updatedCodes.length, skipped };
      });
      res.json(result);
    } catch {
      res.status(500).json({ error: "Failed to bulk update expenses." });
    }
  });
  router.post("/bulk/expenses/delete", requirePermission("expenses.manage"), (req, res) => {
    const parsed = bulkDeleteSchema.safeParse(req.body);
    if (!parsed.success) {
      zodErr(res, parsed.error);
      return;
    }
    const { ids } = parsed.data;
    try {
      const result = withTransaction((tx) => {
        const deletedCodes = [];
        const deletedIds = [];
        const skipped = [];
        for (const id of ids) {
          const existing = tx.prepare(`SELECT id, expense_number FROM expenses WHERE id = ?`).get(id);
          if (!existing) {
            skipped.push({ id, label: `#${id}`, reason: "Expense not found" });
            continue;
          }
          tx.prepare(`DELETE FROM expenses WHERE id = ?`).run(id);
          deletedCodes.push(existing.expense_number);
          deletedIds.push(id);
        }
        if (req.authUser && deletedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            "BULK_DELETE",
            "Expense",
            `${deletedCodes.length} records`,
            `Deleted expenses: ${deletedCodes.slice(0, 15).join(", ")}${deletedCodes.length > 15 ? "\u2026" : ""}`
          );
        }
        return { deleted: deletedIds.length, deletedIds, skipped };
      });
      res.json(result);
    } catch {
      res.status(500).json({ error: "Failed to bulk delete expenses." });
    }
  });
  router.post("/bulk/suppliers/edit", requirePermission("expenses.manage"), (req, res) => {
    const parsed = suppliersBulkEditSchema.safeParse(req.body);
    if (!parsed.success) {
      zodErr(res, parsed.error);
      return;
    }
    const { ids, updates } = parsed.data;
    try {
      const result = withTransaction((tx) => {
        const ph = ids.map(() => "?").join(",");
        const rows = tx.prepare(`SELECT id, supplier_code, notes FROM suppliers WHERE id IN (${ph})`).all(...ids);
        const updatedCodes = [];
        const foundIds = /* @__PURE__ */ new Set();
        for (const row of rows) {
          foundIds.add(Number(row.id));
          const sets = [];
          const params = [];
          if (updates.category !== void 0) {
            sets.push("category = ?");
            params.push(updates.category);
          }
          if (updates.is_active !== void 0) {
            sets.push("is_active = ?");
            params.push(updates.is_active);
          }
          if (updates.address !== void 0) {
            sets.push("address = ?");
            params.push(updates.address);
          }
          if (updates.notes !== void 0) {
            sets.push("notes = ?");
            params.push(mergeNotes(row.notes || "", updates.notes, updates.notes_mode, 600));
          }
          params.push(row.id);
          tx.prepare(`UPDATE suppliers SET ${sets.join(", ")} WHERE id = ?`).run(...params);
          updatedCodes.push(row.supplier_code);
        }
        const skipped = ids.filter((id) => !foundIds.has(id)).map((id) => ({ id, label: `#${id}`, reason: "Supplier not found" }));
        if (req.authUser && updatedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            "BULK_UPDATE",
            "Supplier",
            `${updatedCodes.length} records`,
            `Updated ${updatedCodes.slice(0, 15).join(", ")}${updatedCodes.length > 15 ? "\u2026" : ""} [${formatSummary(updates)}]`
          );
        }
        return { updated: updatedCodes.length, skipped };
      });
      res.json(result);
    } catch {
      res.status(500).json({ error: "Failed to bulk update suppliers." });
    }
  });
  router.post("/bulk/suppliers/delete", requirePermission("expenses.manage"), (req, res) => {
    const parsed = bulkDeleteSchema.safeParse(req.body);
    if (!parsed.success) {
      zodErr(res, parsed.error);
      return;
    }
    const { ids } = parsed.data;
    try {
      const result = withTransaction((tx) => {
        const deletedCodes = [];
        const deletedIds = [];
        const skipped = [];
        for (const id of ids) {
          const existing = tx.prepare(`SELECT id, supplier_code, name, company_name FROM suppliers WHERE id = ?`).get(id);
          if (!existing) {
            skipped.push({ id, label: `#${id}`, reason: "Supplier not found" });
            continue;
          }
          const purCount = Number(tx.prepare(`SELECT COUNT(*) AS c FROM purchases WHERE supplier_id = ?`).get(id)?.c ?? 0);
          const payCount = Number(tx.prepare(`SELECT COUNT(*) AS c FROM supplier_payments WHERE supplier_id = ?`).get(id)?.c ?? 0);
          if (purCount > 0 || payCount > 0) {
            skipped.push({
              id,
              label: `${existing.supplier_code} \u2014 ${existing.company_name || existing.name}`,
              reason: `Protected: ${purCount} purchase(s) and ${payCount} payment(s).`
            });
            continue;
          }
          tx.prepare(`DELETE FROM suppliers WHERE id = ?`).run(id);
          deletedCodes.push(existing.supplier_code);
          deletedIds.push(id);
        }
        if (req.authUser && deletedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            "BULK_DELETE",
            "Supplier",
            `${deletedCodes.length} records`,
            `Deleted unlinked suppliers: ${deletedCodes.slice(0, 15).join(", ")}${deletedCodes.length > 15 ? "\u2026" : ""}`
          );
        }
        return { deleted: deletedIds.length, deletedIds, skipped };
      });
      if (result.deleted === 0 && result.skipped.length > 0) {
        res.status(409).json({
          error: "No selected suppliers could be deleted because they have linked purchase or payment records.",
          ...result
        });
        return;
      }
      res.json(result);
    } catch {
      res.status(500).json({ error: "Failed to bulk delete suppliers." });
    }
  });
  router.post("/bulk/employees/edit", requirePermission("employees.manage"), (req, res) => {
    const parsed = employeesBulkEditSchema.safeParse(req.body);
    if (!parsed.success) {
      zodErr(res, parsed.error);
      return;
    }
    const { ids, updates } = parsed.data;
    try {
      const result = withTransaction((tx) => {
        const ph = ids.map(() => "?").join(",");
        const rows = tx.prepare(`SELECT id, employee_code, notes FROM employees WHERE id IN (${ph})`).all(...ids);
        const updatedCodes = [];
        const foundIds = /* @__PURE__ */ new Set();
        for (const row of rows) {
          foundIds.add(Number(row.id));
          const sets = [];
          const params = [];
          if (updates.department !== void 0) {
            sets.push("department = ?");
            params.push(updates.department);
          }
          if (updates.designation !== void 0) {
            sets.push("designation = ?");
            params.push(updates.designation);
          }
          if (updates.salary_type !== void 0) {
            sets.push("salary_type = ?");
            params.push(updates.salary_type);
          }
          if (updates.is_active !== void 0) {
            sets.push("is_active = ?");
            params.push(updates.is_active);
          }
          if (updates.notes !== void 0) {
            sets.push("notes = ?");
            params.push(mergeNotes(row.notes || "", updates.notes, updates.notes_mode, 600));
          }
          params.push(row.id);
          tx.prepare(`UPDATE employees SET ${sets.join(", ")} WHERE id = ?`).run(...params);
          updatedCodes.push(row.employee_code);
        }
        const skipped = ids.filter((id) => !foundIds.has(id)).map((id) => ({ id, label: `#${id}`, reason: "Employee not found" }));
        if (req.authUser && updatedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            "BULK_UPDATE",
            "Employee",
            `${updatedCodes.length} records`,
            `Updated ${updatedCodes.slice(0, 15).join(", ")}${updatedCodes.length > 15 ? "\u2026" : ""} [${formatSummary(updates)}]`
          );
        }
        return { updated: updatedCodes.length, skipped };
      });
      res.json(result);
    } catch {
      res.status(500).json({ error: "Failed to bulk update employees." });
    }
  });
  router.post("/bulk/employees/delete", requirePermission("employees.manage"), (req, res) => {
    const parsed = bulkDeleteSchema.safeParse(req.body);
    if (!parsed.success) {
      zodErr(res, parsed.error);
      return;
    }
    const { ids } = parsed.data;
    try {
      const result = withTransaction((tx) => {
        const deletedCodes = [];
        const deletedIds = [];
        const skipped = [];
        for (const id of ids) {
          const existing = tx.prepare(`SELECT id, employee_code, full_name FROM employees WHERE id = ?`).get(id);
          if (!existing) {
            skipped.push({ id, label: `#${id}`, reason: "Employee not found" });
            continue;
          }
          const salCount = Number(tx.prepare(`SELECT COUNT(*) AS c FROM salary_payments WHERE employee_id = ?`).get(id)?.c ?? 0);
          const attCount = Number(tx.prepare(`SELECT COUNT(*) AS c FROM attendance_records WHERE employee_id = ?`).get(id)?.c ?? 0);
          if (salCount > 0 || attCount > 0) {
            skipped.push({
              id,
              label: `${existing.employee_code} \u2014 ${existing.full_name}`,
              reason: `Protected: ${salCount} salary record(s), ${attCount} attendance record(s). Mark Inactive instead.`
            });
            continue;
          }
          tx.prepare(`DELETE FROM employees WHERE id = ?`).run(id);
          deletedCodes.push(existing.employee_code);
          deletedIds.push(id);
        }
        if (req.authUser && deletedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            "BULK_DELETE",
            "Employee",
            `${deletedCodes.length} records`,
            `Deleted unlinked employees: ${deletedCodes.slice(0, 15).join(", ")}${deletedCodes.length > 15 ? "\u2026" : ""}`
          );
        }
        return { deleted: deletedIds.length, deletedIds, skipped };
      });
      if (result.deleted === 0 && result.skipped.length > 0) {
        res.status(409).json({
          error: "No selected employees could be deleted because they have linked salary or attendance records.",
          ...result
        });
        return;
      }
      res.json(result);
    } catch {
      res.status(500).json({ error: "Failed to bulk delete employees." });
    }
  });
  router.post(
    "/bulk/attendance/edit",
    requireAnyPermission(["attendance.manage", "employees.manage"]),
    (req, res) => {
      const parsed = attendanceBulkEditSchema.safeParse(req.body);
      if (!parsed.success) {
        zodErr(res, parsed.error);
        return;
      }
      const { ids, updates } = parsed.data;
      try {
        const attendanceDefaults = extractAttendanceSettings(getSettingsMap());
        const result = withTransaction((tx) => {
          const ph = ids.map(() => "?").join(",");
          const rows = tx.prepare(
            `SELECT ar.*, e.custom_schedule_enabled, e.shift_start_time, e.shift_end_time,
                      e.break_duration_minutes, e.grace_period_minutes, e.standard_working_hours
               FROM attendance_records ar
               JOIN employees e ON e.id = ar.employee_id
               WHERE ar.id IN (${ph})`
          ).all(...ids);
          const updatedIds = [];
          const foundIds = /* @__PURE__ */ new Set();
          const editor = req.authUser?.username || "system";
          const reason = updates.edit_reason || "Bulk attendance update";
          for (const row of rows) {
            const id = Number(row.id);
            foundIds.add(id);
            const prevStatus = String(row.status);
            const nextStatus = updates.status ?? prevStatus;
            const nextLeaveType = nextStatus === "Leave" ? updates.leave_type && updates.leave_type !== "None" ? updates.leave_type : String(row.leave_type || "Paid") !== "None" ? String(row.leave_type) : "Paid" : "None";
            const prevCheckIn = String(row.check_in || "");
            const prevCheckOut = String(row.check_out || "");
            const keepTimes = nextStatus === "Present" || nextStatus === "Half Day";
            const nextCheckIn = keepTimes && isValidTimeHHMM(prevCheckIn) ? prevCheckIn : "";
            const nextCheckOut = keepTimes && isValidTimeHHMM(prevCheckOut) ? prevCheckOut : "";
            const nextNotes = updates.notes !== void 0 ? mergeNotes(String(row.notes || ""), updates.notes, updates.notes_mode, 400) : String(row.notes || "");
            const schedule = resolveEmployeeDutySchedule(row, attendanceDefaults);
            const metrics = calculateDailyAttendanceMetrics({
              currentStatus: nextStatus,
              checkIn: nextCheckIn,
              checkOut: nextCheckOut,
              schedule
            });
            tx.prepare(
              `UPDATE attendance_records
               SET status = ?, leave_type = ?, check_in = ?, check_out = ?,
                   late_minutes = ?, early_departure_minutes = ?, overtime_minutes = ?,
                   work_minutes = ?, break_minutes = ?,
                   is_manual_edit = 1, last_edited_by = ?, last_edited_at = datetime('now'),
                   edit_reason = ?, notes = ?, updated_at = datetime('now')
               WHERE id = ?`
            ).run(
              nextStatus,
              nextLeaveType,
              nextCheckIn,
              nextCheckOut,
              metrics.lateMinutes,
              metrics.earlyDepartureMinutes,
              metrics.overtimeMinutes,
              metrics.workMinutes,
              metrics.breakMinutes,
              editor,
              reason,
              nextNotes,
              id
            );
            tx.prepare(
              `INSERT INTO attendance_edit_logs (
                 attendance_id, employee_id, attendance_date,
                 previous_status, new_status, previous_check_in, new_check_in,
                 previous_check_out, new_check_out, reason, edited_by
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(
              id,
              Number(row.employee_id),
              String(row.attendance_date),
              prevStatus,
              nextStatus,
              prevCheckIn,
              nextCheckIn,
              prevCheckOut,
              nextCheckOut,
              reason,
              editor
            );
            updatedIds.push(id);
          }
          const skipped = ids.filter((id) => !foundIds.has(id)).map((id) => ({ id, label: `#${id}`, reason: "Attendance record not found" }));
          if (req.authUser && updatedIds.length > 0) {
            writeAuditLog(
              req.authUser,
              "BULK_UPDATE",
              "Attendance",
              `${updatedIds.length} records`,
              `Bulk updated attendance records [${formatSummary(updates)}]`
            );
          }
          return { updated: updatedIds.length, skipped };
        });
        res.json(result);
      } catch {
        res.status(500).json({ error: "Failed to bulk update attendance records." });
      }
    }
  );
  router.post(
    "/bulk/attendance/delete",
    requireAnyPermission(["attendance.manage", "employees.manage"]),
    (req, res) => {
      const parsed = bulkDeleteSchema.safeParse(req.body);
      if (!parsed.success) {
        zodErr(res, parsed.error);
        return;
      }
      const { ids } = parsed.data;
      try {
        const result = withTransaction((tx) => {
          const deletedIds = [];
          const skipped = [];
          for (const id of ids) {
            const existing = tx.prepare(`SELECT id, employee_id, attendance_date FROM attendance_records WHERE id = ?`).get(id);
            if (!existing) {
              skipped.push({ id, label: `#${id}`, reason: "Attendance record not found" });
              continue;
            }
            tx.prepare(`DELETE FROM attendance_records WHERE id = ?`).run(id);
            deletedIds.push(id);
          }
          if (req.authUser && deletedIds.length > 0) {
            writeAuditLog(
              req.authUser,
              "BULK_DELETE",
              "Attendance",
              `${deletedIds.length} records`,
              `Deleted ${deletedIds.length} attendance record(s)`
            );
          }
          return { deleted: deletedIds.length, deletedIds, skipped };
        });
        res.json(result);
      } catch {
        res.status(500).json({ error: "Failed to bulk delete attendance records." });
      }
    }
  );
  router.post("/bulk/salaries/edit", requirePermission("salaries.edit"), (req, res) => {
    const parsed = salariesBulkEditSchema.safeParse(req.body);
    if (!parsed.success) {
      zodErr(res, parsed.error);
      return;
    }
    const { ids, updates } = parsed.data;
    try {
      const result = withTransaction((tx) => {
        const ph = ids.map(() => "?").join(",");
        const rows = tx.prepare(`SELECT id, notes, month_label, COALESCE(is_locked, 0) AS is_locked FROM salary_payments WHERE id IN (${ph})`).all(...ids);
        const updatedIds = [];
        const skipped = [];
        const foundIds = /* @__PURE__ */ new Set();
        for (const row of rows) {
          foundIds.add(Number(row.id));
          if (Number(row.is_locked || 0) === 1) {
            skipped.push({
              id: row.id,
              label: `${row.month_label || `#${row.id}`}`,
              reason: "Locked payroll record cannot be edited. Unlock it first."
            });
            continue;
          }
          const sets = [];
          const params = [];
          if (updates.payment_method !== void 0) {
            sets.push("payment_method = ?");
            params.push(updates.payment_method);
          }
          if (updates.payment_date !== void 0) {
            sets.push("payment_date = ?");
            params.push(updates.payment_date);
          }
          if (updates.notes !== void 0) {
            sets.push("notes = ?");
            params.push(mergeNotes(row.notes || "", updates.notes, updates.notes_mode, 400));
          }
          params.push(row.id);
          tx.prepare(`UPDATE salary_payments SET ${sets.join(", ")} WHERE id = ?`).run(...params);
          updatedIds.push(row.id);
        }
        for (const id of ids) {
          if (!foundIds.has(id)) {
            skipped.push({ id, label: `#${id}`, reason: "Salary record not found" });
          }
        }
        if (req.authUser && updatedIds.length > 0) {
          writeAuditLog(
            req.authUser,
            "BULK_UPDATE",
            "SalaryPayment",
            `${updatedIds.length} records`,
            `Bulk updated salary records [${formatSummary(updates)}]`
          );
        }
        return { updated: updatedIds.length, skipped };
      });
      res.json(result);
    } catch {
      res.status(500).json({ error: "Failed to bulk update salary records." });
    }
  });
  router.post("/bulk/salaries/delete", requirePermission("salaries.edit"), (req, res) => {
    const parsed = bulkDeleteSchema.safeParse(req.body);
    if (!parsed.success) {
      zodErr(res, parsed.error);
      return;
    }
    const { ids } = parsed.data;
    try {
      const result = withTransaction((tx) => {
        const deletedIds = [];
        const skipped = [];
        for (const id of ids) {
          const existing = tx.prepare(
            `SELECT sp.id, sp.month_label, sp.amount, sp.status, COALESCE(sp.is_locked, 0) AS is_locked, e.full_name
               FROM salary_payments sp JOIN employees e ON e.id = sp.employee_id
               WHERE sp.id = ?`
          ).get(id);
          if (!existing) {
            skipped.push({ id, label: `#${id}`, reason: "Salary record not found" });
            continue;
          }
          if (Number(existing.is_locked || 0) === 1) {
            skipped.push({
              id,
              label: `${existing.full_name} (${existing.month_label})`,
              reason: "Locked payroll record cannot be deleted. Unlock it first."
            });
            continue;
          }
          if (Number(existing.amount || 0) > 0 || existing.status === "Paid") {
            skipped.push({
              id,
              label: `${existing.full_name} (${existing.month_label})`,
              reason: `Protected: disbursed salary record (${existing.amount}). Paid payroll records cannot be bulk deleted.`
            });
            continue;
          }
          tx.prepare(`DELETE FROM salary_payments WHERE id = ?`).run(id);
          deletedIds.push(id);
        }
        if (req.authUser && deletedIds.length > 0) {
          writeAuditLog(
            req.authUser,
            "BULK_DELETE",
            "SalaryPayment",
            `${deletedIds.length} records`,
            `Deleted ${deletedIds.length} unpaid salary record(s)`
          );
        }
        return { deleted: deletedIds.length, deletedIds, skipped };
      });
      if (result.deleted === 0 && result.skipped.length > 0) {
        res.status(409).json({
          error: "No selected salary records could be deleted because paid payroll entries are protected.",
          ...result
        });
        return;
      }
      res.json(result);
    } catch {
      res.status(500).json({ error: "Failed to bulk delete salary records." });
    }
  });
  router.post("/bulk/products/edit", requirePermission("settings.manage"), (req, res) => {
    const parsed = productsBulkEditSchema.safeParse(req.body);
    if (!parsed.success) {
      zodErr(res, parsed.error);
      return;
    }
    const { ids, updates } = parsed.data;
    try {
      const result = withTransaction((tx) => {
        if (updates.category_id !== void 0 && updates.category_id !== null) {
          const cat = tx.prepare(`SELECT id FROM product_categories WHERE id = ?`).get(updates.category_id);
          if (!cat) throw new Error("CATEGORY_NOT_FOUND");
        }
        const ph = ids.map(() => "?").join(",");
        const rows = tx.prepare(`SELECT id, code FROM products WHERE id IN (${ph})`).all(...ids);
        const updatedCodes = [];
        const foundIds = /* @__PURE__ */ new Set();
        for (const row of rows) {
          foundIds.add(Number(row.id));
          const sets = [];
          const params = [];
          if (updates.category_id !== void 0) {
            sets.push("category_id = ?");
            params.push(updates.category_id);
          }
          if (updates.unit !== void 0) {
            sets.push("unit = ?");
            params.push(updates.unit);
          }
          if (updates.base_rate !== void 0) {
            sets.push("base_rate = ?");
            params.push(updates.base_rate);
          }
          if (updates.default_paper_type !== void 0) {
            sets.push("default_paper_type = ?");
            params.push(updates.default_paper_type);
          }
          if (updates.default_gsm !== void 0) {
            sets.push("default_gsm = ?");
            params.push(updates.default_gsm);
          }
          if (updates.default_paper_size !== void 0) {
            sets.push("default_paper_size = ?");
            params.push(updates.default_paper_size);
          }
          if (updates.default_colour !== void 0) {
            sets.push("default_colour = ?");
            params.push(updates.default_colour);
          }
          if (updates.default_finishing !== void 0) {
            sets.push("default_finishing = ?");
            params.push(updates.default_finishing);
          }
          if (updates.default_printing_sides !== void 0) {
            sets.push("default_printing_sides = ?");
            params.push(updates.default_printing_sides);
          }
          if (updates.is_active !== void 0) {
            sets.push("is_active = ?");
            params.push(updates.is_active);
          }
          params.push(row.id);
          tx.prepare(`UPDATE products SET ${sets.join(", ")} WHERE id = ?`).run(...params);
          updatedCodes.push(row.code);
        }
        const skipped = ids.filter((id) => !foundIds.has(id)).map((id) => ({ id, label: `#${id}`, reason: "Product not found" }));
        if (req.authUser && updatedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            "BULK_UPDATE",
            "Product",
            `${updatedCodes.length} records`,
            `Updated ${updatedCodes.slice(0, 15).join(", ")}${updatedCodes.length > 15 ? "\u2026" : ""} [${formatSummary(updates)}]`
          );
        }
        return { updated: updatedCodes.length, skipped };
      });
      res.json(result);
    } catch (err) {
      if (err instanceof Error && err.message === "CATEGORY_NOT_FOUND") {
        res.status(404).json({ error: "Selected product category does not exist." });
        return;
      }
      res.status(500).json({ error: "Failed to bulk update products." });
    }
  });
  router.post("/bulk/products/delete", requirePermission("settings.manage"), (req, res) => {
    const parsed = bulkDeleteSchema.safeParse(req.body);
    if (!parsed.success) {
      zodErr(res, parsed.error);
      return;
    }
    const { ids } = parsed.data;
    try {
      const result = withTransaction((tx) => {
        const deletedCodes = [];
        const deletedIds = [];
        const skipped = [];
        for (const id of ids) {
          const existing = tx.prepare(`SELECT id, code, name FROM products WHERE id = ?`).get(id);
          if (!existing) {
            skipped.push({ id, label: `#${id}`, reason: "Product not found" });
            continue;
          }
          const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE product_id = ?`).get(id)?.c ?? 0);
          const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE product_id = ?`).get(id)?.c ?? 0);
          const linkedInvItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM invoice_items WHERE product_id = ?`).get(id)?.c ?? 0);
          if (linkedOrders > 0 || linkedItems > 0 || linkedInvItems > 0) {
            skipped.push({
              id,
              label: `${existing.code} \u2014 ${existing.name}`,
              reason: `Protected: used in ${linkedOrders} order(s), ${linkedItems} order item(s), ${linkedInvItems} invoice item(s).`
            });
            continue;
          }
          tx.prepare(`DELETE FROM products WHERE id = ?`).run(id);
          deletedCodes.push(existing.code);
          deletedIds.push(id);
        }
        if (req.authUser && deletedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            "BULK_DELETE",
            "Product",
            `${deletedCodes.length} records`,
            `Deleted unused products: ${deletedCodes.slice(0, 15).join(", ")}${deletedCodes.length > 15 ? "\u2026" : ""}`
          );
        }
        return { deleted: deletedIds.length, deletedIds, skipped };
      });
      if (result.deleted === 0 && result.skipped.length > 0) {
        res.status(409).json({
          error: "No selected products could be deleted because they are used in existing job orders or invoices.",
          ...result
        });
        return;
      }
      res.json(result);
    } catch {
      res.status(500).json({ error: "Failed to bulk delete products." });
    }
  });
}

// src/lib/employeeLedgerMath.ts
function round23(n) {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}
var ENTRY_ORDER = {
  Attendance: 1,
  Overtime: 2,
  "Late Cut": 3,
  Bonus: 4,
  Advance: 5,
  Deduction: 6,
  "Salary Paid": 7
};
function resolveAttendanceMinutes(rec, policy) {
  const metrics = calculateDailyAttendanceMetrics({
    checkIn: String(rec.check_in || ""),
    checkOut: String(rec.check_out || ""),
    schedule: policy,
    currentStatus: String(rec.status || "Present")
  });
  const isManual = Number(rec.is_manual_edit || 0) === 1;
  const storedLate = Math.max(0, Math.round(Number(rec.late_minutes || 0)));
  const storedOt = Math.max(0, Math.round(Number(rec.overtime_minutes || 0)));
  const storedWork = Math.max(0, Math.round(Number(rec.work_minutes || 0)));
  const lateMinutes = isManual ? storedLate : storedLate > 0 && metrics.lateMinutes === 0 ? storedLate : metrics.lateMinutes;
  const overtimeMinutes = isManual ? storedOt : storedOt > 0 && metrics.overtimeMinutes === 0 ? storedOt : metrics.overtimeMinutes;
  const workMinutes = metrics.workMinutes > 0 ? metrics.workMinutes : storedWork;
  return {
    lateMinutes,
    overtimeMinutes,
    workMinutes,
    earlyDepartureMinutes: metrics.earlyDepartureMinutes
  };
}
function buildEmployeeDailyLedger(params) {
  const { employee, monthKey, policy } = params;
  const { from, to } = getMonthDateBounds(monthKey);
  const baseSalary = Math.max(0, Number(employee.monthly_salary || 0));
  const rates = computeBaseRates(employee.salary_type || "Monthly", baseSalary, policy);
  const halfFactor = Math.max(0, Math.min(1, Number(policy.halfDayDeductionFactor ?? 0.5)));
  const otByDate = /* @__PURE__ */ new Map();
  const rejectedDates = /* @__PURE__ */ new Set();
  for (const ot of params.overtimeRecords || []) {
    const dt = String(ot.ot_date || "").slice(0, 10);
    if (dt < from || dt > to) continue;
    if (ot.status === "Rejected") {
      rejectedDates.add(dt);
      continue;
    }
    const list = otByDate.get(dt) || [];
    list.push(ot);
    otByDate.set(dt, list);
  }
  const events = [];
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
  const attDatesProcessed = /* @__PURE__ */ new Set();
  const sortedAtt = [...params.attendance || []].filter((a) => {
    const dt = String(a.attendance_date || "").slice(0, 10);
    return dt >= from && dt <= to;
  }).sort((a, b) => a.attendance_date.localeCompare(b.attendance_date));
  for (const rec of sortedAtt) {
    const dt = String(rec.attendance_date).slice(0, 10);
    attDatesProcessed.add(dt);
    const status = String(rec.status || "Present");
    const leaveType = String(rec.leave_type || "None");
    const resolved = resolveAttendanceMinutes(rec, policy);
    let dayUnits = 0;
    let dayEarned = 0;
    let statusLabel = status;
    if (rates.salaryType === "Hourly") {
      if (status === "Present" || status === "Half Day") {
        const hrs = round23(resolved.workMinutes / 60);
        dayEarned = round23(hrs * rates.hourlyRate);
        dayUnits = status === "Half Day" ? 0.5 : 1;
        if (status === "Present") presentDays += 1;
        else halfDays += 1;
        statusLabel = `${status} (${hrs}h \xD7 ${round23(rates.hourlyRate)})`;
      } else if (status === "Holiday") {
        holidayDays += 1;
        dayUnits = 1;
        dayEarned = round23(policy.standardHours * rates.hourlyRate);
      } else if (status === "Leave" && leaveType === "Paid") {
        paidLeaveDays += 1;
        dayUnits = 1;
        dayEarned = round23(policy.standardHours * rates.hourlyRate);
        statusLabel = "Paid Leave";
      } else if (status === "Leave") {
        unpaidLeaveDays += 1;
        statusLabel = "Unpaid Leave";
      } else {
        absentDays += 1;
      }
    } else {
      if (status === "Present") {
        presentDays += 1;
        dayUnits = 1;
        dayEarned = rates.dailySalary;
      } else if (status === "Half Day") {
        halfDays += 1;
        dayUnits = round23(1 - halfFactor);
        dayEarned = round23(rates.dailySalary * dayUnits);
      } else if (status === "Holiday") {
        holidayDays += 1;
        dayUnits = 1;
        dayEarned = rates.dailySalary;
      } else if (status === "Leave" && leaveType === "Paid") {
        paidLeaveDays += 1;
        dayUnits = policy.paidLeaveDeductsSalary ? 0 : 1;
        dayEarned = policy.paidLeaveDeductsSalary ? 0 : rates.dailySalary;
        statusLabel = "Paid Leave";
      } else if (status === "Leave") {
        unpaidLeaveDays += 1;
        dayUnits = policy.unpaidLeaveDeductsDaily ? 0 : 1;
        dayEarned = policy.unpaidLeaveDeductsDaily ? 0 : rates.dailySalary;
        statusLabel = "Unpaid Leave";
      } else {
        absentDays += 1;
        dayUnits = 0;
        dayEarned = 0;
      }
    }
    paidDayUnits = round23(paidDayUnits + dayUnits);
    attendanceEarned = round23(attendanceEarned + dayEarned);
    const timeNote = rec.check_in || rec.check_out ? `${rec.check_in || "\u2014"} to ${rec.check_out || "\u2014"}` : "";
    const detailsParts = [statusLabel, timeNote, rec.notes || ""].filter(Boolean);
    events.push({
      id: `att-${rec.id ?? dt}`,
      source_id: rec.id,
      date: dt,
      entry_type: "Attendance",
      title: `Daily Duty \u2014 ${statusLabel}`,
      details: detailsParts.join(" \xB7 "),
      plus: dayEarned,
      minus: 0,
      editable: true,
      meta: {
        kind: "attendance",
        status,
        leave_type: leaveType,
        check_in: rec.check_in || "",
        check_out: rec.check_out || "",
        late_minutes: resolved.lateMinutes,
        overtime_minutes: resolved.overtimeMinutes,
        work_minutes: resolved.workMinutes,
        notes: rec.notes || ""
      }
    });
    if (resolved.lateMinutes > 0) {
      lateDays += 1;
      totalLateMinutes += resolved.lateMinutes;
      if (policy.lateDeductionEnabled && policy.lateDeductionMode !== "none") {
        if (policy.lateDeductionMode === "repeated_late") {
          const threshold = Math.max(1, Math.round(policy.repeatedLateCount || 3));
          const triggered = lateDays % threshold === 0;
          const cut = triggered ? round23(policy.repeatedLatePenaltyDays * rates.dailySalary) : 0;
          if (cut > 0) totalLateDeduction = round23(totalLateDeduction + cut);
          events.push({
            id: `late-${rec.id ?? dt}`,
            source_id: rec.id,
            date: dt,
            entry_type: "Late Cut",
            title: `Late ${resolved.lateMinutes} min${triggered ? ` (${threshold}th late penalty)` : ""}`,
            details: triggered ? `${policy.repeatedLatePenaltyDays} day penalty @ ${round23(rates.dailySalary)}/day` : `Late #${lateDays} (penalty every ${threshold} late days)`,
            plus: 0,
            minus: cut,
            editable: false,
            meta: { kind: "late", late_minutes: resolved.lateMinutes }
          });
        } else {
          const lateCalc = computeLateDeductionByPolicy({
            lateMinutes: resolved.lateMinutes,
            lateDays: 1,
            dailySalary: rates.dailySalary,
            hourlyRate: rates.hourlyRate,
            policy
          });
          if (lateCalc.deduction > 0) {
            totalLateDeduction = round23(totalLateDeduction + lateCalc.deduction);
            const rateLabel = lateCalc.mode === "per_hour" ? `${round23(lateCalc.effectiveRatePerHour)}/hr` : `${round23(lateCalc.effectiveRatePerMinute)}/min`;
            events.push({
              id: `late-${rec.id ?? dt}`,
              source_id: rec.id,
              date: dt,
              entry_type: "Late Cut",
              title: `Late Deduction (${resolved.lateMinutes} min)`,
              details: `Auto cut: ${resolved.lateMinutes}m \xD7 ${rateLabel}`,
              plus: 0,
              minus: lateCalc.deduction,
              editable: false,
              meta: { kind: "late", late_minutes: resolved.lateMinutes }
            });
          }
        }
      }
    }
    const explicitOts = otByDate.get(dt) || [];
    if (explicitOts.length > 0 && policy.overtimeEnabled) {
      for (const ot of explicitOts) {
        const hrs = Math.max(0, round23(Number(ot.ot_hours || 0)));
        const mins = Math.round(hrs * 60);
        const isHoliday = ot.day_type === "Holiday";
        const rate = Number(ot.ot_rate || 0) > 0 ? round23(Number(ot.ot_rate)) : isHoliday ? rates.holidayOtRate : rates.normalOtRate;
        const amt = Number(ot.ot_amount || 0) > 0 ? round23(Number(ot.ot_amount)) : round23(hrs * rate);
        if (amt > 0 || hrs > 0) {
          totalOtMinutes += mins;
          totalOtAmount = round23(totalOtAmount + amt);
          events.push({
            id: `ot-${ot.id}`,
            source_id: ot.id,
            date: dt,
            entry_type: "Overtime",
            title: `Overtime (${hrs} hr${isHoliday ? " \xB7 Holiday" : ""})`,
            details: `${hrs}h \xD7 ${round23(rate)}/hr${ot.notes ? ` \xB7 ${ot.notes}` : ""}`,
            plus: amt,
            minus: 0,
            editable: false,
            meta: { kind: "overtime", status: ot.status, ot_hours: hrs, ot_rate: rate }
          });
        }
      }
    } else if (resolved.overtimeMinutes > 0 && policy.overtimeEnabled && !rejectedDates.has(dt)) {
      const hrs = round23(resolved.overtimeMinutes / 60);
      const isHoliday = status === "Holiday" || isWeeklyHoliday(dt, policy.weeklyHolidays);
      const otRate = isHoliday ? rates.holidayOtRate : rates.normalOtRate;
      const otAmt = round23(hrs * otRate);
      if (otAmt > 0) {
        totalOtMinutes += resolved.overtimeMinutes;
        totalOtAmount = round23(totalOtAmount + otAmt);
        events.push({
          id: `att-ot-${rec.id ?? dt}`,
          source_id: rec.id,
          date: dt,
          entry_type: "Overtime",
          title: `Overtime (${hrs} hr \xB7 ${resolved.overtimeMinutes} min)`,
          details: `Auto added: ${hrs}h \xD7 ${round23(otRate)}/hr${isHoliday ? " (Holiday rate)" : ""}`,
          plus: otAmt,
          minus: 0,
          editable: false,
          meta: { kind: "attendance_overtime", overtime_minutes: resolved.overtimeMinutes, ot_rate: otRate }
        });
      }
    }
  }
  for (const [dt, list] of otByDate.entries()) {
    if (attDatesProcessed.has(dt) || !policy.overtimeEnabled) continue;
    for (const ot of list) {
      const hrs = Math.max(0, round23(Number(ot.ot_hours || 0)));
      const mins = Math.round(hrs * 60);
      const isHoliday = ot.day_type === "Holiday";
      const rate = Number(ot.ot_rate || 0) > 0 ? round23(Number(ot.ot_rate)) : isHoliday ? rates.holidayOtRate : rates.normalOtRate;
      const amt = Number(ot.ot_amount || 0) > 0 ? round23(Number(ot.ot_amount)) : round23(hrs * rate);
      if (amt > 0 || hrs > 0) {
        totalOtMinutes += mins;
        totalOtAmount = round23(totalOtAmount + amt);
        events.push({
          id: `ot-${ot.id}`,
          source_id: ot.id,
          date: dt,
          entry_type: "Overtime",
          title: `Overtime (${hrs} hr${isHoliday ? " \xB7 Holiday" : ""})`,
          details: `${hrs}h \xD7 ${round23(rate)}/hr${ot.notes ? ` \xB7 ${ot.notes}` : ""}`,
          plus: amt,
          minus: 0,
          editable: false,
          meta: { kind: "overtime", status: ot.status, ot_hours: hrs, ot_rate: rate }
        });
      }
    }
  }
  let bonusTotal = 0;
  let advancesTotal = 0;
  let deductionsTotal = 0;
  for (const adv of params.advances || []) {
    if (adv.status === "Cancelled") continue;
    const advDate = String(adv.advance_date || "").slice(0, 10);
    const advMonth = adv.month_key && /^\d{4}-\d{2}$/.test(adv.month_key) ? adv.month_key : advDate.slice(0, 7);
    if (advMonth !== monthKey) continue;
    const amt = Math.max(0, round23(Number(adv.amount || 0)));
    if (amt <= 0) continue;
    const kind = adv.entry_type === "Bonus" ? "Bonus" : adv.entry_type === "Deduction" ? "Deduction" : "Advance";
    if (kind === "Bonus") {
      bonusTotal = round23(bonusTotal + amt);
      events.push({
        id: `adv-${adv.id}`,
        source_id: adv.id,
        date: advDate,
        entry_type: "Bonus",
        title: "Bonus / Extra Addition",
        details: [adv.reason || "Bonus added", adv.payment_method || ""].filter(Boolean).join(" \xB7 "),
        plus: amt,
        minus: 0,
        editable: !adv.deducted_in_salary_id,
        meta: {
          kind: "advance_entry",
          entry_type: "Bonus",
          amount: amt,
          payment_method: adv.payment_method || "Cash",
          reason: adv.reason || "",
          status: adv.status,
          advance_date: advDate
        }
      });
    } else if (kind === "Deduction") {
      deductionsTotal = round23(deductionsTotal + amt);
      events.push({
        id: `adv-${adv.id}`,
        source_id: adv.id,
        date: advDate,
        entry_type: "Deduction",
        title: "Deduction / Katoti",
        details: [adv.reason || "Deduction", adv.payment_method || ""].filter(Boolean).join(" \xB7 "),
        plus: 0,
        minus: amt,
        editable: !adv.deducted_in_salary_id,
        meta: {
          kind: "advance_entry",
          entry_type: "Deduction",
          amount: amt,
          payment_method: adv.payment_method || "Cash",
          reason: adv.reason || "",
          status: adv.status,
          advance_date: advDate
        }
      });
    } else {
      advancesTotal = round23(advancesTotal + amt);
      events.push({
        id: `adv-${adv.id}`,
        source_id: adv.id,
        date: advDate,
        entry_type: "Advance",
        title: "Cash Advance (Peshgi)",
        details: [adv.reason || "Salary advance taken", adv.payment_method || "Cash"].filter(Boolean).join(" \xB7 "),
        plus: 0,
        minus: amt,
        editable: !adv.deducted_in_salary_id,
        meta: {
          kind: "advance_entry",
          entry_type: "Advance",
          amount: amt,
          payment_method: adv.payment_method || "Cash",
          reason: adv.reason || "",
          status: adv.status,
          advance_date: advDate
        }
      });
    }
  }
  let salaryPaidTotal = 0;
  for (const sal of params.salaryPayments || []) {
    const salMonth = sal.month_key && /^\d{4}-\d{2}$/.test(sal.month_key) ? sal.month_key : String(sal.payment_date || "").slice(0, 7);
    if (salMonth !== monthKey) continue;
    const paid = Math.max(0, round23(Number(sal.amount || 0)));
    if (paid <= 0) continue;
    salaryPaidTotal = round23(salaryPaidTotal + paid);
    events.push({
      id: `sal-${sal.id}`,
      source_id: sal.id,
      date: String(sal.payment_date || `${monthKey}-01`).slice(0, 10),
      entry_type: "Salary Paid",
      title: `Salary Payment (${sal.month_label || monthKeyToLabel(monthKey)})`,
      details: [sal.payment_method || "Cash", sal.notes || ""].filter(Boolean).join(" \xB7 "),
      plus: 0,
      minus: paid,
      editable: false,
      meta: { kind: "salary_payment", salary_id: sal.id, status: sal.status }
    });
  }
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
  const entries = events.map((ev) => {
    totalPlus = round23(totalPlus + ev.plus);
    totalMinus = round23(totalMinus + ev.minus);
    running = round23(running + ev.plus - ev.minus);
    return {
      ...ev,
      balance: running
    };
  });
  const netEarned = round23(attendanceEarned + totalOtAmount + bonusTotal - totalLateDeduction - deductionsTotal);
  const netPayable = round23(totalPlus - totalMinus);
  return {
    summary: {
      month: monthKey,
      month_label: monthKeyToLabel(monthKey),
      salary_type: rates.salaryType,
      base_salary: round23(baseSalary),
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
      overtime_hours: round23(totalOtMinutes / 60),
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
      net_payable: netPayable
    },
    entries
  };
}

// server/employeeProfileRoutes.ts
import path2 from "node:path";
var PHOTO_ALLOWED_MIMES = /* @__PURE__ */ new Set(["image/jpeg", "image/png", "image/webp"]);
var DOC_ALLOWED_MIMES = /* @__PURE__ */ new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);
var MAX_PHOTO_BYTES = 5 * 1024 * 1024;
var MAX_DOC_BYTES = 10 * 1024 * 1024;
var ALLOWED_EMPLOYMENT_STATUSES = [
  "Active",
  "Inactive",
  "On Leave",
  "Resigned",
  "Terminated"
];
function statusToIsActive(status, fallback = 1) {
  if (!status) return fallback ? 1 : 0;
  if (status === "Active" || status === "On Leave") return 1;
  if (status === "Inactive" || status === "Resigned" || status === "Terminated") return 0;
  return fallback ? 1 : 0;
}
function normalizeEmploymentStatus(status, isActive) {
  const s = String(status || "").trim();
  if (ALLOWED_EMPLOYMENT_STATUSES.includes(s)) return s;
  return Number(isActive) === 0 ? "Inactive" : "Active";
}
function sanitizeDisplayFileName(raw, fallback = "document") {
  const base = path2.basename(String(raw || fallback).trim());
  const cleaned = base.replace(/[\r\n\t"';\\/:*?<>|]/g, "_").replace(/\s+/g, " ").trim();
  return (cleaned || fallback).slice(0, 180);
}
function detectMagicMime(bytes) {
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) {
    return "image/jpeg";
  }
  if (bytes.length >= 8 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71 && bytes[4] === 13 && bytes[5] === 10 && bytes[6] === 26 && bytes[7] === 10) {
    return "image/png";
  }
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") {
    return "image/webp";
  }
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString("ascii") === "%PDF-") {
    return "application/pdf";
  }
  return null;
}
function parseAndVerifyDataUrl(dataUrl, allowedMimes, maxBytes) {
  const raw = String(dataUrl || "").trim();
  const match = /^data:([a-zA-Z0-9.+/-]+);base64,([A-Za-z0-9+/=\r\n]+)$/.exec(raw);
  if (!match) {
    return { ok: false, error: "Invalid file encoding. Please upload a valid file." };
  }
  let declaredMime = match[1].toLowerCase();
  if (declaredMime === "image/jpg") declaredMime = "image/jpeg";
  if (!allowedMimes.has(declaredMime)) {
    return {
      ok: false,
      error: allowedMimes.has("application/pdf") ? "Only JPG, JPEG, PNG, WEBP, and PDF files are allowed." : "Only JPG, JPEG, PNG, and WEBP images are allowed."
    };
  }
  const base64Body = match[2].replace(/\s+/g, "");
  if (!base64Body) {
    return { ok: false, error: "Uploaded file is empty." };
  }
  const approxBytes = Math.floor(base64Body.length * 3 / 4);
  if (approxBytes > maxBytes + 1024) {
    const mb = Math.round(maxBytes / (1024 * 1024));
    return { ok: false, error: `File exceeds the maximum allowed size of ${mb} MB.` };
  }
  const buffer = Buffer.from(base64Body, "base64");
  if (buffer.length === 0) {
    return { ok: false, error: "Uploaded file is empty or corrupted." };
  }
  if (buffer.length > maxBytes) {
    const mb = Math.round(maxBytes / (1024 * 1024));
    return { ok: false, error: `File exceeds the maximum allowed size of ${mb} MB.` };
  }
  const detectedMime = detectMagicMime(buffer);
  if (!detectedMime || !allowedMimes.has(detectedMime)) {
    return { ok: false, error: "File content does not match an allowed image or PDF format." };
  }
  return { ok: true, mime: detectedMime, buffer, size: buffer.length };
}
function blobToDataUrl(blob, mime) {
  const cleanMime = String(mime || "").toLowerCase();
  if (!blob || !PHOTO_ALLOWED_MIMES.has(cleanMime)) return "";
  if (Buffer.isBuffer(blob)) {
    return blob.length > 0 ? `data:${cleanMime};base64,${blob.toString("base64")}` : "";
  }
  if (blob instanceof Uint8Array) {
    return blob.byteLength > 0 ? `data:${cleanMime};base64,${Buffer.from(blob).toString("base64")}` : "";
  }
  return "";
}
function canManageEmployees(user) {
  if (!user) return false;
  return user.role_name === "Administrator" || user.permissions.includes("employees.manage");
}
function canViewSalaryForUser(user, linkedUserId) {
  if (!user) return false;
  if (user.role_name === "Administrator") return true;
  if (user.permissions.includes("employees.manage") || user.permissions.includes("salaries.view")) return true;
  return Number(linkedUserId || 0) === Number(user.id || -1);
}
function canViewPiiForUser(user, linkedUserId) {
  if (!user) return false;
  if (canManageEmployees(user)) return true;
  return Number(linkedUserId || 0) === Number(user.id || -1);
}
function sanitizeEmployeeRow(raw, user, documentsCount) {
  const copy = { ...raw };
  const photoDataUrl = blobToDataUrl(copy.photo_blob, copy.photo_mime);
  delete copy.photo_blob;
  copy.photo_data_url = photoDataUrl;
  copy.has_photo = Boolean(photoDataUrl);
  copy.employment_status = normalizeEmploymentStatus(copy.employment_status, copy.is_active);
  if (documentsCount !== void 0) {
    copy.documents_count = documentsCount;
  }
  const allowSalary = canViewSalaryForUser(user, copy.linked_user_id);
  const allowPii = canViewPiiForUser(user, copy.linked_user_id);
  if (!allowSalary) {
    copy.monthly_salary = 0;
    copy.salary_restricted = true;
  } else {
    copy.salary_restricted = false;
  }
  if (!allowPii) {
    copy.father_name = "";
    copy.email = "";
    copy.cnic = "";
    copy.date_of_birth = "";
    copy.address = "";
    copy.emergency_contact = "";
    copy.pii_restricted = true;
  } else {
    copy.pii_restricted = false;
  }
  return copy;
}
var TRACKED_PROFILE_FIELDS = [
  ["employee_code", "Employee ID"],
  ["full_name", "Full Name"],
  ["father_name", "Father's Name"],
  ["phone", "Phone Number"],
  ["email", "Email Address"],
  ["cnic", "CNIC Number"],
  ["date_of_birth", "Date of Birth"],
  ["address", "Home Address"],
  ["joining_date", "Joining Date"],
  ["designation", "Designation"],
  ["department", "Department"],
  ["monthly_salary", "Basic Salary"],
  ["salary_type", "Salary Type"],
  ["employment_status", "Employment Status"],
  ["emergency_contact", "Emergency Contact"],
  ["notes", "Notes"]
];
function diffProfileFields(prev, next) {
  const diffs = [];
  for (const [key, label] of TRACKED_PROFILE_FIELDS) {
    const oldVal = prev[key] === null || prev[key] === void 0 ? "" : String(prev[key]);
    const newVal = next[key] === null || next[key] === void 0 ? "" : String(next[key]);
    if (key === "monthly_salary") {
      if (Math.abs((Number(prev[key]) || 0) - (Number(next[key]) || 0)) > 1e-3) {
        diffs.push({ field: key, label, old_value: oldVal || "0", new_value: newVal || "0" });
      }
      continue;
    }
    if (oldVal.trim() !== newVal.trim()) {
      diffs.push({ field: key, label, old_value: oldVal || "\u2014", new_value: newVal || "\u2014" });
    }
  }
  return diffs;
}
function writeEmployeeProfileLog(employeeId, action, changes, reason, editedBy) {
  getDb().prepare(
    `INSERT INTO employee_profile_logs (employee_id, action, changes_json, reason, edited_by)
       VALUES (?, ?, ?, ?, ?)`
  ).run(employeeId, action, JSON.stringify(changes), reason || "", editedBy || "system");
}
function parseId(raw) {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}
function canViewEmployeeProfile(req, emp) {
  const u = req.authUser;
  if (!u) return false;
  if (u.role_name === "Administrator" || u.permissions.includes("employees.manage") || u.permissions.includes("attendance.manage") || u.permissions.includes("salaries.view") || u.permissions.includes("leaves.manage") || u.permissions.includes("overtime.manage")) {
    return true;
  }
  return Number(emp.linked_user_id || 0) === Number(u.id || -1);
}
function registerEmployeeProfileRoutes(router) {
  router.get("/employees/:id/profile", (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid employee ID" });
      return;
    }
    const db = getDb();
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id);
    if (!emp) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    if (!canViewEmployeeProfile(req, emp)) {
      res.status(403).json({ error: "You do not have permission to view this employee profile." });
      return;
    }
    const allowDocs = canViewPiiForUser(req.authUser, emp.linked_user_id);
    const docsCount = allowDocs ? Number(
      db.prepare(`SELECT COUNT(*) AS c FROM employee_documents WHERE employee_id = ?`).get(id)?.c ?? 0
    ) : 0;
    res.json({
      employee: sanitizeEmployeeRow(emp, req.authUser, docsCount),
      can_view_documents: allowDocs
    });
  });
  router.put("/employees/:id/profile", requirePermission("employees.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid employee ID" });
      return;
    }
    const parsed = employeeProfileUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || "Invalid employee profile details.",
        issues: parsed.error.issues
      });
      return;
    }
    const db = getDb();
    const existing = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id);
    if (!existing) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    const data = parsed.data;
    const nextCode = data.employee_code ? data.employee_code.trim() : String(existing.employee_code || "");
    if (nextCode.toLowerCase() !== String(existing.employee_code || "").toLowerCase()) {
      const codeDup = db.prepare(`SELECT id FROM employees WHERE id != ? AND lower(trim(employee_code)) = lower(trim(?)) LIMIT 1`).get(id, nextCode);
      if (codeDup) {
        res.status(409).json({ error: `Employee ID "${nextCode}" is already assigned to another employee.` });
        return;
      }
    }
    const cleanPhone = data.phone.trim();
    if (cleanPhone) {
      const dup = db.prepare(
        `SELECT employee_code FROM employees
           WHERE id != ? AND lower(trim(full_name)) = lower(trim(?)) AND trim(phone) = ? LIMIT 1`
      ).get(id, data.full_name, cleanPhone);
      if (dup) {
        res.status(409).json({
          error: `Another employee with the same name and phone already exists (${String(dup.employee_code || "")}).`
        });
        return;
      }
    }
    const nextStatus = data.employment_status;
    const nextIsActive = statusToIsActive(nextStatus, Number(existing.is_active ?? 1));
    const nextSalaryType = data.salary_type ?? String(existing.salary_type || "Monthly");
    const prevComparable = {
      ...existing,
      employment_status: normalizeEmploymentStatus(existing.employment_status, existing.is_active)
    };
    const nextComparable = {
      employee_code: nextCode,
      full_name: data.full_name,
      father_name: data.father_name,
      phone: data.phone,
      email: data.email,
      cnic: data.cnic,
      date_of_birth: data.date_of_birth,
      address: data.address,
      joining_date: data.joining_date,
      designation: data.designation,
      department: data.department,
      monthly_salary: data.monthly_salary,
      salary_type: nextSalaryType,
      employment_status: nextStatus,
      emergency_contact: data.emergency_contact,
      notes: data.notes
    };
    db.prepare(
      `UPDATE employees
       SET employee_code = ?,
           full_name = ?,
           father_name = ?,
           phone = ?,
           email = ?,
           cnic = ?,
           date_of_birth = ?,
           address = ?,
           joining_date = ?,
           designation = ?,
           department = ?,
           monthly_salary = ?,
           salary_type = ?,
           employment_status = ?,
           is_active = ?,
           emergency_contact = ?,
           notes = ?
       WHERE id = ?`
    ).run(
      nextCode,
      data.full_name,
      data.father_name,
      data.phone,
      data.email,
      data.cnic,
      data.date_of_birth,
      data.address,
      data.joining_date,
      data.designation,
      data.department,
      data.monthly_salary,
      nextSalaryType,
      nextStatus,
      nextIsActive,
      data.emergency_contact,
      data.notes,
      id
    );
    const diffs = diffProfileFields(prevComparable, nextComparable);
    const adminName = req.authUser?.username || "system";
    if (diffs.length > 0) {
      writeEmployeeProfileLog(id, "PROFILE_UPDATE", diffs, data.edit_reason || "Profile updated", adminName);
      if (req.authUser) {
        const changedLabels = diffs.map((d) => d.label).join(", ");
        writeAuditLog(
          req.authUser,
          "UPDATE",
          "Employee",
          nextCode,
          `Updated profile for ${data.full_name} (${changedLabels})`
        );
      }
    }
    const updated = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id);
    const docsCount = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM employee_documents WHERE employee_id = ?`).get(id)?.c ?? 0
    );
    res.json({ employee: sanitizeEmployeeRow(updated, req.authUser, docsCount), changes: diffs });
  });
  router.post("/employees/:id/photo", requirePermission("employees.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid employee ID" });
      return;
    }
    const parsed = employeePhotoUploadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid photo upload." });
      return;
    }
    const verified = parseAndVerifyDataUrl(parsed.data.data_url, PHOTO_ALLOWED_MIMES, MAX_PHOTO_BYTES);
    if (!verified.ok) {
      res.status(400).json({ error: verified.error });
      return;
    }
    const db = getDb();
    const existing = db.prepare(`SELECT id, employee_code, full_name, photo_mime FROM employees WHERE id = ?`).get(id);
    if (!existing) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    const hadPhoto = Boolean(existing.photo_mime);
    db.prepare(
      `UPDATE employees
       SET photo_blob = ?, photo_mime = ?, photo_updated_at = datetime('now')
       WHERE id = ?`
    ).run(verified.buffer, verified.mime, id);
    const adminName = req.authUser?.username || "system";
    writeEmployeeProfileLog(
      id,
      hadPhoto ? "PHOTO_REPLACE" : "PHOTO_UPLOAD",
      [{ field: "photo", label: "Profile Picture", old_value: hadPhoto ? "Previous photo" : "None", new_value: `Uploaded (${verified.mime}, ${Math.round(verified.size / 1024)} KB)` }],
      parsed.data.reason || (hadPhoto ? "Profile picture changed" : "Profile picture uploaded"),
      adminName
    );
    if (req.authUser) {
      writeAuditLog(
        req.authUser,
        "UPDATE",
        "Employee",
        existing.employee_code,
        `${hadPhoto ? "Replaced" : "Uploaded"} profile picture for ${existing.full_name}`
      );
    }
    const updated = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id);
    res.json({ employee: sanitizeEmployeeRow(updated, req.authUser) });
  });
  router.delete("/employees/:id/photo", requirePermission("employees.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid employee ID" });
      return;
    }
    const db = getDb();
    const existing = db.prepare(`SELECT id, employee_code, full_name, photo_mime FROM employees WHERE id = ?`).get(id);
    if (!existing) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    db.prepare(`UPDATE employees SET photo_blob = NULL, photo_mime = '', photo_updated_at = datetime('now') WHERE id = ?`).run(id);
    const adminName = req.authUser?.username || "system";
    writeEmployeeProfileLog(
      id,
      "PHOTO_REMOVE",
      [{ field: "photo", label: "Profile Picture", old_value: existing.photo_mime || "Photo", new_value: "Removed" }],
      "Profile picture removed",
      adminName
    );
    if (req.authUser) {
      writeAuditLog(req.authUser, "UPDATE", "Employee", existing.employee_code, `Removed profile picture for ${existing.full_name}`);
    }
    const updated = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id);
    res.json({ employee: sanitizeEmployeeRow(updated, req.authUser) });
  });
  router.get("/employees/:id/photo", (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid employee ID" });
      return;
    }
    const db = getDb();
    const row = db.prepare(`SELECT id, linked_user_id, photo_blob, photo_mime FROM employees WHERE id = ?`).get(id);
    if (!row) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    if (!canViewEmployeeProfile(req, row)) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    const mime = String(row.photo_mime || "").toLowerCase();
    if (!row.photo_blob || !PHOTO_ALLOWED_MIMES.has(mime)) {
      res.status(404).json({ error: "No profile picture uploaded" });
      return;
    }
    const buf = Buffer.isBuffer(row.photo_blob) ? row.photo_blob : Buffer.from(row.photo_blob);
    res.setHeader("Content-Type", mime);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, max-age=300");
    res.send(buf);
  });
  router.get("/employees/:id/documents", (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid employee ID" });
      return;
    }
    const db = getDb();
    const emp = db.prepare(`SELECT id, linked_user_id FROM employees WHERE id = ?`).get(id);
    if (!emp) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    if (!canViewPiiForUser(req.authUser, emp.linked_user_id)) {
      res.status(403).json({ error: "You do not have permission to access employee documents." });
      return;
    }
    const docs = db.prepare(
      `SELECT id, employee_id, doc_type, title, file_name, mime_type, file_size, notes, uploaded_by, created_at, updated_at
         FROM employee_documents
         WHERE employee_id = ?
         ORDER BY created_at DESC, id DESC`
    ).all(id);
    res.json({ documents: docs });
  });
  router.post("/employees/:id/documents", requirePermission("employees.manage"), (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid employee ID" });
      return;
    }
    const parsed = employeeDocumentUploadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid document details." });
      return;
    }
    const verified = parseAndVerifyDataUrl(parsed.data.data_url, DOC_ALLOWED_MIMES, MAX_DOC_BYTES);
    if (!verified.ok) {
      res.status(400).json({ error: verified.error });
      return;
    }
    const db = getDb();
    const emp = db.prepare(`SELECT id, employee_code, full_name FROM employees WHERE id = ?`).get(id);
    if (!emp) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    const safeFileName = sanitizeDisplayFileName(parsed.data.file_name, `${parsed.data.doc_type.toLowerCase().replace(/\s+/g, "_")}`);
    const adminName = req.authUser?.username || "system";
    const info = db.prepare(
      `INSERT INTO employee_documents (employee_id, doc_type, title, file_name, mime_type, file_size, file_blob, notes, uploaded_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      parsed.data.doc_type,
      parsed.data.title,
      safeFileName,
      verified.mime,
      verified.size,
      verified.buffer,
      parsed.data.notes || "",
      adminName
    );
    const docId = Number(info.lastInsertRowid);
    writeEmployeeProfileLog(
      id,
      "DOCUMENT_UPLOAD",
      [{ field: "document", label: parsed.data.doc_type, old_value: "\u2014", new_value: `${parsed.data.title} (${safeFileName})` }],
      parsed.data.notes || "Document uploaded",
      adminName
    );
    if (req.authUser) {
      writeAuditLog(
        req.authUser,
        "CREATE",
        "EmployeeDocument",
        `${emp.employee_code}-DOC-${docId}`,
        `Uploaded ${parsed.data.doc_type} "${parsed.data.title}" for ${emp.full_name}`
      );
    }
    const created = db.prepare(
      `SELECT id, employee_id, doc_type, title, file_name, mime_type, file_size, notes, uploaded_by, created_at, updated_at
         FROM employee_documents WHERE id = ?`
    ).get(docId);
    res.status(201).json({ document: created });
  });
  router.put("/employees/:id/documents/:docId", requirePermission("employees.manage"), (req, res) => {
    const id = parseId(req.params.id);
    const docId = parseId(req.params.docId);
    if (!id || !docId) {
      res.status(400).json({ error: "Invalid ID" });
      return;
    }
    const parsed = employeeDocumentUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid document update." });
      return;
    }
    const db = getDb();
    const emp = db.prepare(`SELECT id, employee_code, full_name FROM employees WHERE id = ?`).get(id);
    if (!emp) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    const existing = db.prepare(
      `SELECT id, employee_id, doc_type, title, file_name, mime_type, file_size, notes
         FROM employee_documents WHERE id = ? AND employee_id = ?`
    ).get(docId, id);
    if (!existing) {
      res.status(404).json({ error: "Document not found" });
      return;
    }
    const nextType = parsed.data.doc_type ?? existing.doc_type;
    const nextTitle = parsed.data.title ?? existing.title;
    const nextNotes = parsed.data.notes !== void 0 ? parsed.data.notes : existing.notes;
    const adminName = req.authUser?.username || "system";
    if (parsed.data.data_url) {
      const verified = parseAndVerifyDataUrl(parsed.data.data_url, DOC_ALLOWED_MIMES, MAX_DOC_BYTES);
      if (!verified.ok) {
        res.status(400).json({ error: verified.error });
        return;
      }
      const nextFileName = sanitizeDisplayFileName(parsed.data.file_name || existing.file_name, "document");
      db.prepare(
        `UPDATE employee_documents
         SET doc_type = ?, title = ?, file_name = ?, mime_type = ?, file_size = ?, file_blob = ?, notes = ?, uploaded_by = ?, updated_at = datetime('now')
         WHERE id = ? AND employee_id = ?`
      ).run(nextType, nextTitle, nextFileName, verified.mime, verified.size, verified.buffer, nextNotes, adminName, docId, id);
      writeEmployeeProfileLog(
        id,
        "DOCUMENT_REPLACE",
        [{ field: "document", label: nextType, old_value: `${existing.title} (${existing.file_name})`, new_value: `${nextTitle} (${nextFileName})` }],
        nextNotes || "Document replaced",
        adminName
      );
    } else {
      db.prepare(
        `UPDATE employee_documents
         SET doc_type = ?, title = ?, notes = ?, updated_at = datetime('now')
         WHERE id = ? AND employee_id = ?`
      ).run(nextType, nextTitle, nextNotes, docId, id);
      writeEmployeeProfileLog(
        id,
        "DOCUMENT_UPDATE",
        [{ field: "document", label: nextType, old_value: existing.title, new_value: nextTitle }],
        nextNotes || "Document details updated",
        adminName
      );
    }
    if (req.authUser) {
      writeAuditLog(
        req.authUser,
        "UPDATE",
        "EmployeeDocument",
        `${emp.employee_code}-DOC-${docId}`,
        `Updated ${nextType} "${nextTitle}" for ${emp.full_name}`
      );
    }
    const updated = db.prepare(
      `SELECT id, employee_id, doc_type, title, file_name, mime_type, file_size, notes, uploaded_by, created_at, updated_at
         FROM employee_documents WHERE id = ?`
    ).get(docId);
    res.json({ document: updated });
  });
  router.get("/employees/:id/documents/:docId/file", (req, res) => {
    const id = parseId(req.params.id);
    const docId = parseId(req.params.docId);
    if (!id || !docId) {
      res.status(400).json({ error: "Invalid ID" });
      return;
    }
    const db = getDb();
    const emp = db.prepare(`SELECT id, linked_user_id FROM employees WHERE id = ?`).get(id);
    if (!emp) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    if (!canViewPiiForUser(req.authUser, emp.linked_user_id)) {
      res.status(403).json({ error: "You do not have permission to access this document." });
      return;
    }
    const doc = db.prepare(`SELECT file_name, mime_type, file_blob FROM employee_documents WHERE id = ? AND employee_id = ?`).get(docId, id);
    if (!doc || !doc.file_blob) {
      res.status(404).json({ error: "Document not found" });
      return;
    }
    const mime = String(doc.mime_type || "").toLowerCase();
    const safeMime = DOC_ALLOWED_MIMES.has(mime) ? mime : "application/octet-stream";
    const isDownload = req.query.download === "1" || req.query.download === "true";
    const safeName = sanitizeDisplayFileName(doc.file_name, "document");
    const buf = Buffer.isBuffer(doc.file_blob) ? doc.file_blob : Buffer.from(doc.file_blob);
    res.setHeader("Content-Type", safeMime);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Disposition", `${isDownload ? "attachment" : "inline"}; filename="${safeName}"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.send(buf);
  });
  router.delete("/employees/:id/documents/:docId", requirePermission("employees.manage"), (req, res) => {
    const id = parseId(req.params.id);
    const docId = parseId(req.params.docId);
    if (!id || !docId) {
      res.status(400).json({ error: "Invalid ID" });
      return;
    }
    const db = getDb();
    const emp = db.prepare(`SELECT id, employee_code, full_name FROM employees WHERE id = ?`).get(id);
    if (!emp) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    const existing = db.prepare(`SELECT id, doc_type, title, file_name FROM employee_documents WHERE id = ? AND employee_id = ?`).get(docId, id);
    if (!existing) {
      res.status(404).json({ error: "Document not found" });
      return;
    }
    db.prepare(`DELETE FROM employee_documents WHERE id = ? AND employee_id = ?`).run(docId, id);
    const adminName = req.authUser?.username || "system";
    writeEmployeeProfileLog(
      id,
      "DOCUMENT_DELETE",
      [{ field: "document", label: existing.doc_type, old_value: `${existing.title} (${existing.file_name})`, new_value: "Deleted" }],
      "Document removed",
      adminName
    );
    if (req.authUser) {
      writeAuditLog(
        req.authUser,
        "DELETE",
        "EmployeeDocument",
        `${emp.employee_code}-DOC-${docId}`,
        `Deleted ${existing.doc_type} "${existing.title}" for ${emp.full_name}`
      );
    }
    res.json({ ok: true });
  });
}

// server/employeeLoanRoutes.ts
import crypto3 from "node:crypto";
function round24(n) {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}
function parseId2(raw) {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}
function hasAnyPerm(req, codes) {
  const u = req.authUser;
  if (!u) return false;
  if (u.role_name === "Administrator") return true;
  return codes.some((c) => u.permissions.includes(c));
}
function getLinkedEmployeeId(req) {
  const u = req.authUser;
  if (!u) return null;
  const row = getDb().prepare(`SELECT id FROM employees WHERE linked_user_id = ? LIMIT 1`).get(u.id);
  return row ? Number(row.id) : null;
}
function assertSelfOrPerm(req, res, empId, perms) {
  if (hasAnyPerm(req, perms)) return true;
  const linkedId = getLinkedEmployeeId(req);
  if (linkedId && linkedId === empId) return true;
  res.status(403).json({ error: "Permission denied: you can only access your own employee record." });
  return false;
}
function makeCode(prefix, dateIso) {
  const yr = /^\d{4}/.test(dateIso) ? dateIso.slice(0, 4) : String((/* @__PURE__ */ new Date()).getFullYear());
  const suffix = crypto3.randomBytes(3).toString("hex").toUpperCase();
  return `${prefix}-${yr}-${suffix}`;
}
function computeNextExpectedDate(issueDate) {
  const dt = /* @__PURE__ */ new Date(`${issueDate}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return issueDate;
  const next = new Date(dt.getTime());
  next.setUTCMonth(next.getUTCMonth() + 1);
  return next.toISOString().slice(0, 10);
}
function getEmployeeActiveLoan(db, empId) {
  const row = db.prepare(
    `SELECT * FROM employee_loans
       WHERE employee_id = ? AND status = 'Active'
       LIMIT 1`
  ).get(empId);
  return row || null;
}
function computeLoanReconciliation(db, empId) {
  const loanAgg = db.prepare(
    `SELECT COALESCE(SUM(outstanding_balance), 0) AS bal
       FROM employee_loans WHERE employee_id = ?`
  ).get(empId);
  const drAgg = db.prepare(
    `SELECT COALESCE(SUM(amount), 0) AS total
       FROM accounting_journal_entries
       WHERE employee_id = ? AND debit_account = 'Employee Loan Receivable'`
  ).get(empId);
  const crAgg = db.prepare(
    `SELECT COALESCE(SUM(amount), 0) AS total
       FROM accounting_journal_entries
       WHERE employee_id = ? AND credit_account = 'Employee Loan Receivable'`
  ).get(empId);
  const loanBalance = round24(Number(loanAgg?.bal || 0));
  const receivableBalance = round24(Number(drAgg?.total || 0) - Number(crAgg?.total || 0));
  return {
    loan_balance: loanBalance,
    receivable_ledger_balance: receivableBalance,
    matches: Math.abs(loanBalance - receivableBalance) < 0.01
  };
}
function applyLoanDeductionForConfirmedSalary(tx, params) {
  const existingForSalary = tx.prepare(
    `SELECT id, loan_id, amount FROM employee_loan_transactions
       WHERE related_salary_id = ? AND tx_type = 'Salary Deduction' AND is_reversed = 0
       LIMIT 1`
  ).get(params.salaryId);
  if (existingForSalary) {
    const curLoan = tx.prepare(`SELECT outstanding_balance FROM employee_loans WHERE id = ?`).get(existingForSalary.loan_id);
    return {
      applied: false,
      alreadyDeducted: true,
      loanId: Number(existingForSalary.loan_id),
      amount: round24(Number(existingForSalary.amount || 0)),
      remainingBalance: curLoan ? round24(Number(curLoan.outstanding_balance || 0)) : null
    };
  }
  const reqAmt = round24(Math.max(0, Number(params.requestedAmount || 0)));
  if (reqAmt <= 0) {
    return { applied: false, alreadyDeducted: false, loanId: null, amount: 0, remainingBalance: null };
  }
  const loan = params.loanId ? tx.prepare(`SELECT * FROM employee_loans WHERE id = ? AND employee_id = ? AND status = 'Active'`).get(params.loanId, params.employeeId) : tx.prepare(`SELECT * FROM employee_loans WHERE employee_id = ? AND status = 'Active' LIMIT 1`).get(params.employeeId);
  if (!loan) {
    return { applied: false, alreadyDeducted: false, loanId: null, amount: 0, remainingBalance: null };
  }
  const outstanding = round24(Math.max(0, Number(loan.outstanding_balance || 0)));
  if (outstanding <= 0) {
    return { applied: false, alreadyDeducted: false, loanId: loan.id, amount: 0, remainingBalance: 0 };
  }
  const deductAmt = round24(Math.min(reqAmt, outstanding));
  const nextRepaid = round24(Number(loan.total_repaid || 0) + deductAmt);
  const rawNextBalance = round24(outstanding - deductAmt);
  const nextBalance = rawNextBalance <= 5e-3 ? 0 : rawNextBalance;
  const nextStatus = nextBalance === 0 ? "Completed" : "Active";
  const journalRef = makeCode("JR-LS", params.paymentDate);
  const journalInfo = tx.prepare(
    `INSERT INTO accounting_journal_entries (
         journal_ref, entry_date, source_type, source_id, employee_id,
         debit_account, credit_account, amount, description, created_by
       ) VALUES (?, ?, 'EmployeeLoanSalaryDeduction', ?, ?, 'Salaries Payable', 'Employee Loan Receivable', ?, ?, ?)`
  ).run(
    journalRef,
    params.paymentDate,
    params.salaryId,
    params.employeeId,
    deductAmt,
    `Loan installment recovered from salary (${params.monthLabel}) \u2014 ${loan.loan_code}`,
    params.actor
  );
  const journalId = Number(journalInfo.lastInsertRowid);
  tx.prepare(
    `UPDATE employee_loans
     SET total_repaid = ?, outstanding_balance = ?, status = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(nextRepaid, nextBalance, nextStatus, loan.id);
  const txRef = `LOAN-SAL-${loan.id}-${params.salaryId}-${crypto3.randomBytes(2).toString("hex").toUpperCase()}`;
  tx.prepare(
    `INSERT INTO employee_loan_transactions (
       tx_ref, loan_id, employee_id, tx_date, tx_type, amount, payment_method,
       description, notes, balance_after, related_salary_id, related_journal_id, created_by
     ) VALUES (?, ?, ?, ?, 'Salary Deduction', ?, 'Salary Deduction', ?, ?, ?, ?, ?, ?)`
  ).run(
    txRef,
    loan.id,
    params.employeeId,
    params.paymentDate,
    deductAmt,
    `Salary Deduction \u2014 ${params.monthLabel} (${loan.loan_code})`,
    nextStatus === "Completed" ? "Final installment \u2014 loan completed." : "",
    nextBalance,
    params.salaryId,
    journalId,
    params.actor
  );
  tx.prepare(
    `UPDATE salary_payments SET loan_id = ?, loan_deduction = ? WHERE id = ?`
  ).run(loan.id, deductAmt, params.salaryId);
  return {
    applied: true,
    alreadyDeducted: false,
    loanId: loan.id,
    amount: deductAmt,
    remainingBalance: nextBalance
  };
}
function registerEmployeeLoanRoutes(router) {
  router.get(
    "/cashbook",
    requireAnyPermission(["reports.view", "salaries.view", "salaries.edit", "expenses.manage"]),
    (req, res) => {
      const db = getDb();
      const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || "")) ? String(req.query.from) : "2000-01-01";
      const to = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to || "")) ? String(req.query.to) : "2099-12-31";
      const empId = parseId2(req.query.employee_id);
      const entries = empId ? db.prepare(
        `SELECT cb.*, e.employee_code, e.full_name AS employee_name
               FROM cashbook_entries cb
               LEFT JOIN employees e ON e.id = cb.employee_id
               WHERE cb.entry_date BETWEEN ? AND ? AND cb.employee_id = ?
               ORDER BY cb.entry_date DESC, cb.id DESC`
      ).all(from, to, empId) : db.prepare(
        `SELECT cb.*, e.employee_code, e.full_name AS employee_name
               FROM cashbook_entries cb
               LEFT JOIN employees e ON e.id = cb.employee_id
               WHERE cb.entry_date BETWEEN ? AND ?
               ORDER BY cb.entry_date DESC, cb.id DESC`
      ).all(from, to);
      let totalCashIn = 0;
      let totalCashOut = 0;
      for (const r of entries) {
        if (r.direction === "Cash In") totalCashIn = round24(totalCashIn + Number(r.amount || 0));
        else totalCashOut = round24(totalCashOut + Number(r.amount || 0));
      }
      const totalReceivable = Number(
        db.prepare(`SELECT COALESCE(SUM(outstanding_balance), 0) AS s FROM employee_loans WHERE status = 'Active'`).get()?.s ?? 0
      );
      res.json({
        entries,
        summary: {
          total_cash_in: totalCashIn,
          total_cash_out: totalCashOut,
          net_cash_flow: round24(totalCashIn - totalCashOut),
          total_loan_receivable: round24(totalReceivable)
        }
      });
    }
  );
  router.get("/employees/:id/loans", (req, res) => {
    const empId = parseId2(req.params.id);
    if (!empId) {
      res.status(400).json({ error: "Invalid employee ID" });
      return;
    }
    if (!assertSelfOrPerm(req, res, empId, ["employees.manage", "salaries.view", "salaries.edit", "salaries.approve"])) return;
    const db = getDb();
    const emp = db.prepare(`SELECT id, employee_code, full_name, monthly_salary FROM employees WHERE id = ?`).get(empId);
    if (!emp) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    const loans = db.prepare(
      `SELECT l.*, e.employee_code, e.full_name AS employee_name
         FROM employee_loans l
         JOIN employees e ON e.id = l.employee_id
         WHERE l.employee_id = ?
         ORDER BY CASE WHEN l.status = 'Active' THEN 0 ELSE 1 END, l.issue_date DESC, l.id DESC`
    ).all(empId);
    const activeLoan = loans.find((l) => l.status === "Active") || null;
    const latestLoan = activeLoan || loans[0] || null;
    const rawFrom = String(req.query.from || "").trim();
    const rawTo = String(req.query.to || "").trim();
    const from = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom) ? rawFrom : "";
    const to = /^\d{4}-\d{2}-\d{2}$/.test(rawTo) ? rawTo : "";
    const txWhere = ["t.employee_id = ?"];
    const txParams = [empId];
    if (from) {
      txWhere.push("t.tx_date >= ?");
      txParams.push(from);
    }
    if (to) {
      txWhere.push("t.tx_date <= ?");
      txParams.push(to);
    }
    const transactions = db.prepare(
      `SELECT t.*, l.loan_code
         FROM employee_loan_transactions t
         JOIN employee_loans l ON l.id = t.loan_id
         WHERE ${txWhere.join(" AND ")}
         ORDER BY t.tx_date DESC, t.id DESC`
    ).all(...txParams);
    const cashbookEntries = db.prepare(
      `SELECT * FROM cashbook_entries
         WHERE employee_id = ? AND reference_type LIKE 'employee_loan%'
         ORDER BY entry_date DESC, id DESC`
    ).all(empId);
    const journalEntries = db.prepare(
      `SELECT * FROM accounting_journal_entries
         WHERE employee_id = ?
         ORDER BY entry_date DESC, id DESC`
    ).all(empId);
    const totalLoanAmount = activeLoan ? round24(Number(activeLoan.loan_amount || 0)) : latestLoan ? round24(Number(latestLoan.loan_amount || 0)) : 0;
    const totalRepaid = activeLoan ? round24(Number(activeLoan.total_repaid || 0)) : latestLoan ? round24(Number(latestLoan.total_repaid || 0)) : 0;
    const remainingBalance = activeLoan ? round24(Number(activeLoan.outstanding_balance || 0)) : 0;
    const monthlyInstallment = activeLoan ? round24(Math.min(Number(activeLoan.monthly_installment || 0), remainingBalance)) : 0;
    const progressPercent = totalLoanAmount > 0 ? Math.min(100, Math.max(0, Math.round(totalRepaid / totalLoanAmount * 100))) : 0;
    let nextExpected = null;
    if (activeLoan) {
      const paidInstallments = Number(
        db.prepare(
          `SELECT COUNT(*) AS c FROM employee_loan_transactions
               WHERE loan_id = ? AND tx_type = 'Salary Deduction' AND is_reversed = 0`
        ).get(activeLoan.id)?.c ?? 0
      );
      let cursor = activeLoan.issue_date;
      for (let i = 0; i <= paidInstallments; i++) {
        cursor = computeNextExpectedDate(cursor);
      }
      nextExpected = cursor;
    }
    const reconciliation = computeLoanReconciliation(db, empId);
    res.json({
      employee: emp,
      active_loan: activeLoan,
      loans,
      summary: {
        total_loan_amount: totalLoanAmount,
        total_repaid: totalRepaid,
        remaining_balance: remainingBalance,
        monthly_installment: monthlyInstallment,
        status: activeLoan ? "Active" : loans.length > 0 ? "Completed" : "None",
        progress_percent: activeLoan ? progressPercent : loans.length > 0 ? 100 : 0,
        issue_date: latestLoan?.issue_date || null,
        next_expected_installment: nextExpected,
        active_loan_count: loans.filter((l) => l.status === "Active").length,
        completed_loan_count: loans.filter((l) => l.status === "Completed").length
      },
      transactions,
      cashbook_entries: cashbookEntries,
      journal_entries: journalEntries,
      accounting_reconciliation: reconciliation
    });
  });
  router.post(
    "/employees/:id/loans",
    requireAnyPermission(["employees.manage", "salaries.edit", "salaries.approve"]),
    (req, res) => {
      const empId = parseId2(req.params.id);
      if (!empId) {
        res.status(400).json({ error: "Invalid employee ID" });
        return;
      }
      const parsed = employeeLoanCreateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid loan details." });
        return;
      }
      const d = parsed.data;
      const loanAmount = round24(d.loan_amount);
      const installment = round24(d.monthly_installment);
      if (installment > loanAmount) {
        res.status(400).json({ error: "Monthly installment cannot exceed total loan amount." });
        return;
      }
      const db = getDb();
      const emp = db.prepare(`SELECT id, employee_code, full_name FROM employees WHERE id = ?`).get(empId);
      if (!emp) {
        res.status(404).json({ error: "Employee not found" });
        return;
      }
      const existingActive = getEmployeeActiveLoan(db, empId);
      if (existingActive) {
        res.status(409).json({
          error: `${emp.full_name} already has an active loan (${existingActive.loan_code}) with remaining balance ${existingActive.outstanding_balance}. Settle it before issuing a new loan.`
        });
        return;
      }
      const actor = req.authUser?.username || "system";
      const loanCode = makeCode("LN", d.issue_date);
      const cbCode = makeCode("CB", d.issue_date);
      const jrRef = makeCode("JR-LI", d.issue_date);
      try {
        const createdLoan = withTransaction((tx) => {
          const cbInfo = tx.prepare(
            `INSERT INTO cashbook_entries (
                 entry_code, entry_date, direction, category, amount, payment_method,
                 reference_type, employee_id, description, notes, created_by
               ) VALUES (?, ?, 'Cash Out', 'Employee Loan Issued', ?, ?, 'employee_loan_issue', ?, ?, ?, ?)`
          ).run(
            cbCode,
            d.issue_date,
            loanAmount,
            d.payment_method,
            empId,
            `Loan issued to ${emp.full_name} (${loanCode})${d.reason ? ` \u2014 ${d.reason}` : ""}`,
            d.notes,
            actor
          );
          const cashbookId = Number(cbInfo.lastInsertRowid);
          const loanInfo = tx.prepare(
            `INSERT INTO employee_loans (
                 loan_code, employee_id, loan_amount, monthly_installment,
                 total_repaid, outstanding_balance, issue_date, reason, notes,
                 payment_method, status, cashbook_entry_id, created_by
               ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 'Active', ?, ?)`
          ).run(
            loanCode,
            empId,
            loanAmount,
            installment,
            loanAmount,
            d.issue_date,
            d.reason,
            d.notes,
            d.payment_method,
            cashbookId,
            actor
          );
          const loanId = Number(loanInfo.lastInsertRowid);
          tx.prepare(`UPDATE cashbook_entries SET reference_id = ? WHERE id = ?`).run(loanId, cashbookId);
          const jrInfo = tx.prepare(
            `INSERT INTO accounting_journal_entries (
                 journal_ref, entry_date, source_type, source_id, employee_id,
                 debit_account, credit_account, amount, description, created_by
               ) VALUES (?, ?, 'EmployeeLoanIssued', ?, ?, 'Employee Loan Receivable', 'Cash', ?, ?, ?)`
          ).run(
            jrRef,
            d.issue_date,
            loanId,
            empId,
            loanAmount,
            `Interest-free loan issued to ${emp.full_name} (${loanCode})`,
            actor
          );
          const journalId = Number(jrInfo.lastInsertRowid);
          tx.prepare(
            `INSERT INTO employee_loan_transactions (
               tx_ref, loan_id, employee_id, tx_date, tx_type, amount, payment_method,
               description, notes, balance_after, related_cashbook_id, related_journal_id, created_by
             ) VALUES (?, ?, ?, ?, 'Loan Issued', ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            `LOAN-ISSUE-${loanId}`,
            loanId,
            empId,
            d.issue_date,
            loanAmount,
            d.payment_method,
            d.reason ? `Loan Issued \u2014 ${d.reason}` : `Loan Issued (${loanCode})`,
            d.notes,
            loanAmount,
            cashbookId,
            journalId,
            actor
          );
          return tx.prepare(`SELECT * FROM employee_loans WHERE id = ?`).get(loanId);
        });
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            "CREATE",
            "EmployeeLoan",
            loanCode,
            `Issued interest-free loan of ${loanAmount} (installment ${installment}/month) to ${emp.full_name} via ${d.payment_method}`
          );
        }
        res.status(201).json({ loan: createdLoan });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "";
        if (msg.includes("idx_employee_loans_one_active") || msg.includes("UNIQUE")) {
          res.status(409).json({
            error: `${emp.full_name} already has an active loan. Settle the existing loan before issuing a new one.`
          });
          return;
        }
        res.status(500).json({ error: "Failed to issue employee loan." });
      }
    }
  );
  router.post(
    "/employees/:id/loans/:loanId/repayments",
    requireAnyPermission(["employees.manage", "salaries.edit", "salaries.approve"]),
    (req, res) => {
      const empId = parseId2(req.params.id);
      const loanId = parseId2(req.params.loanId);
      if (!empId || !loanId) {
        res.status(400).json({ error: "Invalid employee or loan ID" });
        return;
      }
      const parsed = employeeLoanRepaymentSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid repayment details." });
        return;
      }
      const d = parsed.data;
      const repayAmount = round24(d.amount);
      const db = getDb();
      const emp = db.prepare(`SELECT id, full_name FROM employees WHERE id = ?`).get(empId);
      if (!emp) {
        res.status(404).json({ error: "Employee not found" });
        return;
      }
      const loan = db.prepare(`SELECT * FROM employee_loans WHERE id = ? AND employee_id = ?`).get(loanId, empId);
      if (!loan) {
        res.status(404).json({ error: "Loan record not found" });
        return;
      }
      if (loan.status !== "Active" || Number(loan.outstanding_balance || 0) <= 0) {
        res.status(409).json({ error: "This loan is already fully repaid and completed." });
        return;
      }
      if (repayAmount > round24(Number(loan.outstanding_balance || 0)) + 1e-3) {
        res.status(400).json({
          error: `Repayment amount (${repayAmount}) cannot exceed remaining balance (${round24(loan.outstanding_balance)}).`
        });
        return;
      }
      const actor = req.authUser?.username || "system";
      const cbCode = makeCode("CB", d.repayment_date);
      const jrRef = makeCode("JR-LR", d.repayment_date);
      const txRef = `LOAN-CASH-${loanId}-${crypto3.randomBytes(4).toString("hex").toUpperCase()}`;
      try {
        const result = withTransaction((tx) => {
          const fresh = tx.prepare(`SELECT * FROM employee_loans WHERE id = ? AND employee_id = ?`).get(loanId, empId);
          const freshBal = round24(Number(fresh.outstanding_balance || 0));
          if (repayAmount > freshBal + 1e-3) {
            throw new Error(`EXCEEDS_BALANCE:${freshBal}`);
          }
          const nextRepaid = round24(Number(fresh.total_repaid || 0) + repayAmount);
          const rawBal = round24(freshBal - repayAmount);
          const nextBal = rawBal <= 5e-3 ? 0 : rawBal;
          const nextStatus = nextBal === 0 ? "Completed" : "Active";
          const cbInfo = tx.prepare(
            `INSERT INTO cashbook_entries (
                 entry_code, entry_date, direction, category, amount, payment_method,
                 reference_type, reference_id, employee_id, description, notes, created_by
               ) VALUES (?, ?, 'Cash In', 'Employee Loan Repayment', ?, ?, 'employee_loan_repayment', ?, ?, ?, ?, ?)`
          ).run(
            cbCode,
            d.repayment_date,
            repayAmount,
            d.payment_method,
            loanId,
            empId,
            `${d.description || "Cash repayment"} \u2014 ${emp.full_name} (${fresh.loan_code})`,
            d.notes,
            actor
          );
          const cashbookId = Number(cbInfo.lastInsertRowid);
          const jrInfo = tx.prepare(
            `INSERT INTO accounting_journal_entries (
                 journal_ref, entry_date, source_type, source_id, employee_id,
                 debit_account, credit_account, amount, description, created_by
               ) VALUES (?, ?, 'EmployeeLoanCashRepayment', ?, ?, 'Cash', 'Employee Loan Receivable', ?, ?, ?)`
          ).run(
            jrRef,
            d.repayment_date,
            loanId,
            empId,
            repayAmount,
            `Cash loan repayment from ${emp.full_name} (${fresh.loan_code})`,
            actor
          );
          const journalId = Number(jrInfo.lastInsertRowid);
          tx.prepare(
            `UPDATE employee_loans
             SET total_repaid = ?, outstanding_balance = ?, status = ?, updated_at = datetime('now')
             WHERE id = ?`
          ).run(nextRepaid, nextBal, nextStatus, loanId);
          const txInfo = tx.prepare(
            `INSERT INTO employee_loan_transactions (
                 tx_ref, loan_id, employee_id, tx_date, tx_type, amount, payment_method,
                 description, notes, balance_after, related_cashbook_id, related_journal_id, created_by
               ) VALUES (?, ?, ?, ?, 'Cash Repayment', ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            txRef,
            loanId,
            empId,
            d.repayment_date,
            repayAmount,
            d.payment_method,
            d.description || "Manual cash repayment",
            d.notes,
            nextBal,
            cashbookId,
            journalId,
            actor
          );
          return {
            loan: tx.prepare(`SELECT * FROM employee_loans WHERE id = ?`).get(loanId),
            transaction: tx.prepare(`SELECT * FROM employee_loan_transactions WHERE id = ?`).get(Number(txInfo.lastInsertRowid))
          };
        });
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            "PAYMENT",
            "EmployeeLoan",
            loan.loan_code,
            `Recorded cash repayment of ${repayAmount} from ${emp.full_name} via ${d.payment_method}`
          );
        }
        res.status(201).json(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "";
        if (msg.startsWith("EXCEEDS_BALANCE:")) {
          res.status(400).json({ error: `Repayment amount exceeds remaining balance (${msg.split(":")[1]}).` });
          return;
        }
        res.status(500).json({ error: "Failed to record loan repayment." });
      }
    }
  );
  router.post(
    "/employees/:id/loans/:loanId/adjust-installment",
    requireAnyPermission(["employees.manage", "salaries.edit", "salaries.approve"]),
    (req, res) => {
      const empId = parseId2(req.params.id);
      const loanId = parseId2(req.params.loanId);
      if (!empId || !loanId) {
        res.status(400).json({ error: "Invalid employee or loan ID" });
        return;
      }
      const parsed = employeeLoanAdjustSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid installment adjustment." });
        return;
      }
      const d = parsed.data;
      const newInst = round24(d.monthly_installment);
      const db = getDb();
      const loan = db.prepare(`SELECT * FROM employee_loans WHERE id = ? AND employee_id = ?`).get(loanId, empId);
      if (!loan) {
        res.status(404).json({ error: "Loan record not found" });
        return;
      }
      if (loan.status !== "Active") {
        res.status(409).json({ error: "Cannot adjust installment on a completed loan." });
        return;
      }
      if (newInst > round24(Number(loan.loan_amount || 0))) {
        res.status(400).json({ error: "Monthly installment cannot exceed the original loan amount." });
        return;
      }
      const actor = req.authUser?.username || "system";
      const effDate = d.effective_date || (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
      const oldInst = round24(Number(loan.monthly_installment || 0));
      const updated = withTransaction((tx) => {
        tx.prepare(
          `UPDATE employee_loans SET monthly_installment = ?, updated_at = datetime('now') WHERE id = ?`
        ).run(newInst, loanId);
        tx.prepare(
          `INSERT INTO employee_loan_transactions (
             tx_ref, loan_id, employee_id, tx_date, tx_type, amount, payment_method,
             description, notes, balance_after, created_by
           ) VALUES (?, ?, ?, ?, 'Installment Adjustment', ?, 'N/A', ?, ?, ?, ?)`
        ).run(
          `LOAN-ADJ-${loanId}-${crypto3.randomBytes(4).toString("hex").toUpperCase()}`,
          loanId,
          empId,
          effDate,
          newInst,
          `Installment changed: ${oldInst} -> ${newInst} (${d.reason})`,
          d.notes,
          round24(Number(loan.outstanding_balance || 0)),
          actor
        );
        return tx.prepare(`SELECT * FROM employee_loans WHERE id = ?`).get(loanId);
      });
      if (req.authUser) {
        writeAuditLog(req.authUser, "UPDATE", "EmployeeLoan", loan.loan_code, `Adjusted installment ${oldInst} -> ${newInst}: ${d.reason}`);
      }
      res.json({ loan: updated });
    }
  );
  router.post(
    "/employees/:id/loans/:loanId/transactions/:txId/reverse",
    requireAnyPermission(["employees.manage", "salaries.approve"]),
    (req, res) => {
      const empId = parseId2(req.params.id);
      const loanId = parseId2(req.params.loanId);
      const txId = parseId2(req.params.txId);
      if (!empId || !loanId || !txId) {
        res.status(400).json({ error: "Invalid ID parameter" });
        return;
      }
      const parsed = employeeLoanReverseSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || "Please provide a reversal reason." });
        return;
      }
      const db = getDb();
      const orig = db.prepare(`SELECT * FROM employee_loan_transactions WHERE id = ? AND loan_id = ? AND employee_id = ?`).get(txId, loanId, empId);
      if (!orig) {
        res.status(404).json({ error: "Loan transaction not found" });
        return;
      }
      if (Number(orig.is_reversed || 0) === 1) {
        res.status(409).json({ error: "This transaction has already been reversed." });
        return;
      }
      if (orig.tx_type === "Installment Adjustment") {
        res.status(400).json({ error: "Installment adjustment notes cannot be reversed; record a new adjustment instead." });
        return;
      }
      if (orig.tx_type === "Loan Issued") {
        const activeRepays = Number(
          db.prepare(
            `SELECT COUNT(*) AS c FROM employee_loan_transactions
                 WHERE loan_id = ? AND tx_type IN ('Salary Deduction', 'Cash Repayment') AND is_reversed = 0`
          ).get(loanId)?.c ?? 0
        );
        if (activeRepays > 0) {
          res.status(409).json({ error: "Reverse all repayments on this loan before reversing the loan issuance." });
          return;
        }
      }
      const loan = db.prepare(`SELECT * FROM employee_loans WHERE id = ?`).get(loanId);
      if ((orig.tx_type === "Cash Repayment" || orig.tx_type === "Salary Deduction") && loan.status === "Completed") {
        const otherActive = getEmployeeActiveLoan(db, empId);
        if (otherActive && otherActive.id !== loanId) {
          res.status(409).json({
            error: `Cannot reopen this loan because employee already has another active loan (${otherActive.loan_code}).`
          });
          return;
        }
      }
      const actor = req.authUser?.username || "system";
      const today = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
      const amt = round24(Number(orig.amount || 0));
      const reason = parsed.data.reason;
      try {
        const result = withTransaction((tx) => {
          let revCashbookId = null;
          let revJournalId = null;
          let nextRepaid = round24(Number(loan.total_repaid || 0));
          let nextBalance = round24(Number(loan.outstanding_balance || 0));
          let nextStatus = loan.status;
          if (orig.tx_type === "Cash Repayment") {
            nextRepaid = Math.max(0, round24(nextRepaid - amt));
            nextBalance = round24(nextBalance + amt);
            nextStatus = "Active";
            const cbInfo = tx.prepare(
              `INSERT INTO cashbook_entries (
                   entry_code, entry_date, direction, category, amount, payment_method,
                   reference_type, reference_id, employee_id, description, notes, created_by
                 ) VALUES (?, ?, 'Cash Out', 'Employee Loan Reversal', ?, ?, 'employee_loan_reversal', ?, ?, ?, ?, ?)`
            ).run(
              makeCode("CB", today),
              today,
              amt,
              String(orig.payment_method || "Cash"),
              loanId,
              empId,
              `Reversal of cash repayment ${String(orig.tx_ref)} \u2014 ${reason}`,
              "",
              actor
            );
            revCashbookId = Number(cbInfo.lastInsertRowid);
            const jrInfo = tx.prepare(
              `INSERT INTO accounting_journal_entries (
                   journal_ref, entry_date, source_type, source_id, employee_id,
                   debit_account, credit_account, amount, description, created_by
                 ) VALUES (?, ?, 'EmployeeLoanReversal', ?, ?, 'Employee Loan Receivable', 'Cash', ?, ?, ?)`
            ).run(
              makeCode("JR-RV", today),
              today,
              txId,
              empId,
              amt,
              `Reversal of cash repayment ${String(orig.tx_ref)} \u2014 ${reason}`,
              actor
            );
            revJournalId = Number(jrInfo.lastInsertRowid);
          } else if (orig.tx_type === "Salary Deduction") {
            nextRepaid = Math.max(0, round24(nextRepaid - amt));
            nextBalance = round24(nextBalance + amt);
            nextStatus = "Active";
            const jrInfo = tx.prepare(
              `INSERT INTO accounting_journal_entries (
                   journal_ref, entry_date, source_type, source_id, employee_id,
                   debit_account, credit_account, amount, description, created_by
                 ) VALUES (?, ?, 'EmployeeLoanReversal', ?, ?, 'Employee Loan Receivable', 'Salaries Payable', ?, ?, ?)`
            ).run(
              makeCode("JR-RV", today),
              today,
              txId,
              empId,
              amt,
              `Reversal of salary deduction ${String(orig.tx_ref)} \u2014 ${reason}`,
              actor
            );
            revJournalId = Number(jrInfo.lastInsertRowid);
          } else if (orig.tx_type === "Loan Issued") {
            nextBalance = 0;
            nextRepaid = 0;
            nextStatus = "Completed";
            const cbInfo = tx.prepare(
              `INSERT INTO cashbook_entries (
                   entry_code, entry_date, direction, category, amount, payment_method,
                   reference_type, reference_id, employee_id, description, notes, created_by
                 ) VALUES (?, ?, 'Cash In', 'Employee Loan Reversal', ?, ?, 'employee_loan_reversal', ?, ?, ?, ?, ?)`
            ).run(
              makeCode("CB", today),
              today,
              amt,
              String(orig.payment_method || "Cash"),
              loanId,
              empId,
              `Reversal of loan issued ${loan.loan_code} \u2014 ${reason}`,
              "",
              actor
            );
            revCashbookId = Number(cbInfo.lastInsertRowid);
            const jrInfo = tx.prepare(
              `INSERT INTO accounting_journal_entries (
                   journal_ref, entry_date, source_type, source_id, employee_id,
                   debit_account, credit_account, amount, description, created_by
                 ) VALUES (?, ?, 'EmployeeLoanReversal', ?, ?, 'Cash', 'Employee Loan Receivable', ?, ?, ?)`
            ).run(
              makeCode("JR-RV", today),
              today,
              txId,
              empId,
              amt,
              `Reversal of loan issued ${loan.loan_code} \u2014 ${reason}`,
              actor
            );
            revJournalId = Number(jrInfo.lastInsertRowid);
          }
          tx.prepare(`UPDATE employee_loan_transactions SET is_reversed = 1 WHERE id = ?`).run(txId);
          tx.prepare(
            `UPDATE employee_loans
             SET total_repaid = ?, outstanding_balance = ?, status = ?, updated_at = datetime('now')
             WHERE id = ?`
          ).run(nextRepaid, nextBalance, nextStatus, loanId);
          tx.prepare(
            `INSERT INTO employee_loan_transactions (
               tx_ref, loan_id, employee_id, tx_date, tx_type, amount, payment_method,
               description, notes, balance_after, related_cashbook_id, related_journal_id,
               reversal_of_tx_id, is_reversed, created_by
             ) VALUES (?, ?, ?, ?, 'Installment Adjustment', ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
          ).run(
            `LOAN-REV-${txId}-${crypto3.randomBytes(2).toString("hex").toUpperCase()}`,
            loanId,
            empId,
            today,
            -amt,
            String(orig.payment_method || "Cash"),
            `Reversal of ${String(orig.tx_type)} (${String(orig.tx_ref)}): ${reason}`,
            "",
            nextBalance,
            revCashbookId,
            revJournalId,
            txId,
            actor
          );
          return tx.prepare(`SELECT * FROM employee_loans WHERE id = ?`).get(loanId);
        });
        if (req.authUser) {
          writeAuditLog(req.authUser, "REVERSE", "EmployeeLoan", loan.loan_code, `Reversed ${String(orig.tx_type)} (${amt}): ${reason}`);
        }
        res.json({ loan: result });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "";
        if (msg.includes("idx_employee_loans_one_active")) {
          res.status(409).json({ error: "Cannot reopen loan: employee already has another active loan." });
          return;
        }
        res.status(500).json({ error: "Failed to reverse loan transaction." });
      }
    }
  );
}

// server/hrPayrollRoutes.ts
function parseId3(raw) {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}
function getSettingsMap2() {
  const rows = getDb().prepare(`SELECT setting_key, setting_value FROM company_settings`).all();
  const map = {};
  for (const r of rows) map[r.setting_key] = r.setting_value;
  return map;
}
function hasAnyPerm2(req, codes) {
  const u = req.authUser;
  if (!u) return false;
  if (u.role_name === "Administrator") return true;
  return codes.some((c) => u.permissions.includes(c));
}
function getLinkedEmployeeId2(req) {
  const u = req.authUser;
  if (!u) return null;
  const row = getDb().prepare(`SELECT id FROM employees WHERE linked_user_id = ? LIMIT 1`).get(u.id);
  return row ? Number(row.id) : null;
}
function assertSelfOrPerm2(req, res, empId, perms) {
  if (hasAnyPerm2(req, perms)) return true;
  const linkedId = getLinkedEmployeeId2(req);
  if (linkedId && linkedId === empId) return true;
  res.status(403).json({ error: "Permission denied: you can only access your own employee record." });
  return false;
}
function round25(n) {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}
function enumerateDatesInclusive(startDate, endDate) {
  const out = [];
  if (endDate < startDate) return out;
  let cur = startDate;
  for (let i = 0; i < 366; i++) {
    out.push(cur);
    if (cur === endDate) break;
    cur = shiftIsoDate(cur, 1);
  }
  return out;
}
function leaveCategoryPayType(category) {
  return category === "Unpaid" ? "Unpaid" : "Paid";
}
function isMonthLockedForEmployee(db, empId, monthKey) {
  const row = db.prepare(`SELECT id FROM salary_payments WHERE employee_id = ? AND month_key = ? AND is_locked = 1 LIMIT 1`).get(empId, monthKey);
  return Boolean(row);
}
function computeLeaveBalancesForYear(db, emp, year) {
  const globals = extractGlobalPayrollSettings(getSettingsMap2());
  const policy = resolveEmployeePolicy(emp, globals);
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const rows = db.prepare(
    `SELECT leave_category, pay_type, total_days, status
       FROM leave_requests
       WHERE employee_id = ? AND start_date BETWEEN ? AND ?`
  ).all(emp.id, yearStart, yearEnd);
  let casualUsed = 0;
  let sickUsed = 0;
  let annualUsed = 0;
  let paidTotal = 0;
  let unpaidTotal = 0;
  let halfDayTotal = 0;
  let pendingCount = 0;
  for (const r of rows) {
    if (r.status === "Pending") {
      pendingCount += 1;
      continue;
    }
    if (r.status !== "Approved") continue;
    const days = Number(r.total_days || 0);
    if (r.leave_category === "Casual") casualUsed += days;
    else if (r.leave_category === "Sick") sickUsed += days;
    else if (r.leave_category === "Annual") annualUsed += days;
    else if (r.leave_category === "Half-Day") halfDayTotal += days;
    if (r.pay_type === "Unpaid") unpaidTotal += days;
    else paidTotal += days;
  }
  return {
    year,
    casual: {
      quota: policy.casualLeaveQuota,
      used: round25(casualUsed),
      remaining: Math.max(0, round25(policy.casualLeaveQuota - casualUsed))
    },
    sick: {
      quota: policy.sickLeaveQuota,
      used: round25(sickUsed),
      remaining: Math.max(0, round25(policy.sickLeaveQuota - sickUsed))
    },
    annual: {
      quota: policy.annualLeaveQuota,
      used: round25(annualUsed),
      remaining: Math.max(0, round25(policy.annualLeaveQuota - annualUsed))
    },
    paid_total: round25(paidTotal),
    unpaid_total: round25(unpaidTotal),
    half_day_total: round25(halfDayTotal),
    pending_count: pendingCount
  };
}
function getApprovedOvertimeSummary(db, empId, monthKey, requireApproval) {
  const { from, to } = getMonthDateBounds(monthKey);
  const allRows = db.prepare(
    `SELECT ot_date, day_type, ot_hours, ot_rate, ot_amount, status
       FROM overtime_records
       WHERE employee_id = ? AND ot_date BETWEEN ? AND ?`
  ).all(empId, from, to);
  const coveredDates = new Set(allRows.map((r) => String(r.ot_date)));
  const rows = allRows.filter(
    (r) => requireApproval ? r.status === "Approved" : r.status !== "Rejected"
  );
  let normalHours = 0;
  let normalAmount = 0;
  let holidayHours = 0;
  let holidayAmount = 0;
  for (const r of rows) {
    const h = Number(r.ot_hours || 0);
    const a = Number(r.ot_amount || 0);
    if (r.day_type === "Holiday") {
      holidayHours += h;
      holidayAmount += a;
    } else {
      normalHours += h;
      normalAmount += a;
    }
  }
  return {
    normal_hours: round25(normalHours),
    normal_rate: normalHours > 0 ? round25(normalAmount / normalHours) : 0,
    normal_amount: round25(normalAmount),
    holiday_hours: round25(holidayHours),
    holiday_rate: holidayHours > 0 ? round25(holidayAmount / holidayHours) : 0,
    holiday_amount: round25(holidayAmount),
    total_hours: round25(normalHours + holidayHours),
    total_amount: round25(normalAmount + holidayAmount),
    record_count: rows.length,
    covered_dates: coveredDates
  };
}
function getPendingLedgerTotalsByType(db, empId, monthKey) {
  const rows = db.prepare(
    `SELECT COALESCE(entry_type, 'Advance') AS entry_type, COALESCE(SUM(amount), 0) AS total
       FROM employee_advances
       WHERE employee_id = ? AND month_key = ? AND status = 'Approved' AND deducted_in_salary_id IS NULL
       GROUP BY COALESCE(entry_type, 'Advance')`
  ).all(empId, monthKey);
  let bonus = 0;
  let deduction = 0;
  let advance = 0;
  for (const r of rows) {
    if (r.entry_type === "Bonus") bonus = round25(Number(r.total || 0));
    else if (r.entry_type === "Deduction") deduction = round25(Number(r.total || 0));
    else advance = round25(Number(r.total || 0));
  }
  return { bonus, deduction, advance };
}
function buildEmployeePolicyPreview(db, emp, monthKey, opts) {
  const globals = extractGlobalPayrollSettings(getSettingsMap2());
  const policy = resolveEmployeePolicy(emp, globals);
  const { from, to } = getMonthDateBounds(monthKey);
  const effectiveBase = opts?.baseSalary !== void 0 && Number.isFinite(opts.baseSalary) && opts.baseSalary >= 0 ? opts.baseSalary : Number(emp.monthly_salary || 0);
  const workingDays = opts?.workingDays !== void 0 && opts.workingDays >= 1 && opts.workingDays <= 31 ? Math.round(opts.workingDays) : policy.workingDays;
  const effectivePolicy = { ...policy, workingDays };
  const attRows = db.prepare(
    `SELECT * FROM attendance_records
       WHERE employee_id = ? AND attendance_date BETWEEN ? AND ?
       ORDER BY attendance_date ASC`
  ).all(emp.id, from, to);
  const enrichedRecords = attRows.map((rec) => {
    const metrics = calculateDailyAttendanceMetrics({
      checkIn: String(rec.check_in || ""),
      checkOut: String(rec.check_out || ""),
      schedule: effectivePolicy,
      currentStatus: String(rec.status || "Present")
    });
    const isManual = Number(rec.is_manual_edit || 0) === 1;
    const storedLate = Number(rec.late_minutes || 0);
    const storedOt = Number(rec.overtime_minutes || 0);
    return {
      attendance_date: String(rec.attendance_date),
      status: String(rec.status),
      leave_type: String(rec.leave_type || "None"),
      check_in: String(rec.check_in || ""),
      check_out: String(rec.check_out || ""),
      late_minutes: isManual && storedLate !== metrics.lateMinutes ? storedLate : metrics.lateMinutes,
      early_departure_minutes: metrics.earlyDepartureMinutes,
      overtime_minutes: isManual && storedOt !== metrics.overtimeMinutes ? storedOt : metrics.overtimeMinutes,
      work_minutes: metrics.workMinutes,
      notes: String(rec.notes || "")
    };
  });
  const summary = summarizeAttendanceRecords(enrichedRecords, monthKey);
  const lateRecords = enrichedRecords.filter((r) => r.late_minutes > 0);
  const approvedOt = getApprovedOvertimeSummary(db, emp.id, monthKey, effectivePolicy.overtimeRequireApproval);
  const rates = computeBaseRates(emp.salary_type || globals.salaryDefaultType, effectiveBase, effectivePolicy);
  const uncoveredAttOtMins = enrichedRecords.filter((r) => !approvedOt.covered_dates.has(r.attendance_date)).reduce((sum, r) => sum + Number(r.overtime_minutes || 0), 0);
  const uncoveredAttOtHours = effectivePolicy.overtimeEnabled ? round25(uncoveredAttOtMins / 60) : 0;
  const normalOtHours = round25(approvedOt.normal_hours + uncoveredAttOtHours);
  const holidayOtHours = approvedOt.holiday_hours;
  const hasExplicitNormalOtRate = approvedOt.normal_hours > 0 && approvedOt.normal_rate > 0 && uncoveredAttOtHours === 0;
  const hasExplicitHolidayOtRate = approvedOt.holiday_hours > 0 && approvedOt.holiday_rate > 0;
  const normalOtRate = hasExplicitNormalOtRate ? approvedOt.normal_rate : rates.normalOtRate;
  const holidayOtRate = hasExplicitHolidayOtRate ? approvedOt.holiday_rate : rates.holidayOtRate;
  const pendingLedger = getPendingLedgerTotalsByType(db, emp.id, monthKey);
  const pendingAdvancesTotal = effectivePolicy.advanceAutoDeduct ? pendingLedger.advance : 0;
  const pendingBonusTotal = pendingLedger.bonus;
  const pendingDeductionTotal = pendingLedger.deduction;
  const totalBonusAmount = round25(effectivePolicy.defaultBonus + pendingBonusTotal);
  const totalOtherDeductionsAmount = round25(effectivePolicy.defaultOtherDeduction + pendingDeductionTotal);
  const activeLoan = getEmployeeActiveLoan(db, emp.id);
  const defaultLoanDeduction = activeLoan ? round25(Math.min(Number(activeLoan.monthly_installment || 0), Number(activeLoan.outstanding_balance || 0))) : 0;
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
    normalOtRateOverride: hasExplicitNormalOtRate ? approvedOt.normal_rate : void 0,
    holidayOtHours,
    holidayOtRateOverride: hasExplicitHolidayOtRate ? approvedOt.holiday_rate : void 0,
    bonus: totalBonusAmount,
    otherAllowances: 0,
    advanceAmount: pendingAdvancesTotal,
    loanDeduction: defaultLoanDeduction,
    otherDeductions: totalOtherDeductionsAmount,
    manualAdjustment: 0,
    paidAmount: 0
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
      holiday_rate: holidayOtRate
    },
    active_loan: activeLoan,
    default_loan_deduction: defaultLoanDeduction,
    pending_advances_total: pendingAdvancesTotal,
    pending_bonus_total: pendingBonusTotal,
    pending_deduction_total: pendingDeductionTotal,
    total_bonus_amount: totalBonusAmount,
    total_other_deductions_amount: totalOtherDeductionsAmount,
    resolved_policy: effectivePolicy,
    calc
  };
}
function registerHrPayrollRoutes(router) {
  router.get("/hr/users-linkable", requireAnyPermission(["employees.manage", "users.manage"]), (_req, res) => {
    const rows = getDb().prepare(
      `SELECT u.id, u.username, u.full_name, u.email, r.name AS role_name
         FROM users u JOIN roles r ON r.id = u.role_id
         WHERE u.is_active = 1
         ORDER BY u.full_name ASC`
    ).all();
    res.json({ users: rows });
  });
  router.get("/hr/dashboard", requireAnyPermission(["dashboard.view", "employees.manage", "attendance.manage", "salaries.view"]), (req, res) => {
    const db = getDb();
    const rawDate = String(req.query.date || "").trim();
    const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
    const rawMonth = String(req.query.month || "").trim();
    const monthKey = isValidMonthKey(rawMonth) ? rawMonth : toMonthKey(date);
    const { from, to } = getMonthDateBounds(monthKey);
    const totalEmployees = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM employees WHERE is_active = 1`).get()?.c ?? 0
    );
    const dayRows = db.prepare(`SELECT status, late_minutes FROM attendance_records WHERE attendance_date = ?`).all(date);
    let presentEmployees = 0;
    let absentEmployees = 0;
    let lateEmployees = 0;
    let onLeaveEmployees = 0;
    let halfDayEmployees = 0;
    for (const r of dayRows) {
      if (r.status === "Present") presentEmployees += 1;
      else if (r.status === "Absent") absentEmployees += 1;
      else if (r.status === "Leave") onLeaveEmployees += 1;
      else if (r.status === "Half Day") halfDayEmployees += 1;
      if (Number(r.late_minutes || 0) > 0) lateEmployees += 1;
    }
    const canSeeFinancials = hasAnyPerm2(req, ["salaries.view", "salaries.edit", "salaries.approve"]);
    let monthlyPayroll = 0;
    let monthlyPayrollPaid = 0;
    let totalDeductions = 0;
    let pendingSalaryApprovals = 0;
    if (canSeeFinancials) {
      const monthLabel = monthKeyToLabel(monthKey);
      const salAgg = db.prepare(
        `SELECT
             COALESCE(SUM(CASE WHEN net_salary > 0 THEN net_salary ELSE amount + remaining_salary END), 0) AS total_net,
             COALESCE(SUM(amount), 0) AS total_paid,
             COALESCE(SUM(late_deduction + leave_deduction + other_deductions + deductions + advance_amount), 0) AS total_ded,
             SUM(CASE WHEN COALESCE(approval_status, 'Draft') = 'Draft' THEN 1 ELSE 0 END) AS pending_approvals
           FROM salary_payments
           WHERE month_key = ? OR month_label = ?`
      ).get(monthKey, monthLabel);
      monthlyPayroll = round25(Number(salAgg?.total_net || 0));
      monthlyPayrollPaid = round25(Number(salAgg?.total_paid || 0));
      totalDeductions = round25(Number(salAgg?.total_ded || 0));
      pendingSalaryApprovals = Number(salAgg?.pending_approvals || 0);
    }
    const otAgg = db.prepare(
      `SELECT COALESCE(SUM(ot_amount), 0) AS amt, COALESCE(SUM(ot_hours), 0) AS hrs
         FROM overtime_records
         WHERE ot_date BETWEEN ? AND ? AND status = 'Approved'`
    ).get(from, to);
    const pendingLeaves = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM leave_requests WHERE status = 'Pending'`).get()?.c ?? 0
    );
    const pendingOvertime = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM overtime_records WHERE status = 'Pending'`).get()?.c ?? 0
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
      total_overtime_amount: canSeeFinancials ? round25(Number(otAgg?.amt || 0)) : 0,
      total_overtime_hours: round25(Number(otAgg?.hrs || 0)),
      total_deductions: totalDeductions,
      pending_salary_approvals: pendingSalaryApprovals,
      pending_leaves: pendingLeaves,
      pending_overtime: pendingOvertime
    });
  });
  router.get("/me/employee", (req, res) => {
    const empId = getLinkedEmployeeId2(req);
    if (!empId) {
      res.status(404).json({ error: "No employee profile is linked to your user account." });
      return;
    }
    const db = getDb();
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(empId);
    const year = (/* @__PURE__ */ new Date()).getFullYear();
    const monthKey = isValidMonthKey(String(req.query.month || "")) ? String(req.query.month) : toMonthKey();
    const { from, to } = getMonthDateBounds(monthKey);
    const attendance = db.prepare(`SELECT * FROM attendance_records WHERE employee_id = ? AND attendance_date BETWEEN ? AND ? ORDER BY attendance_date DESC`).all(empId, from, to);
    const leaves = db.prepare(`SELECT * FROM leave_requests WHERE employee_id = ? ORDER BY created_at DESC LIMIT 50`).all(empId);
    const overtime = db.prepare(`SELECT * FROM overtime_records WHERE employee_id = ? ORDER BY ot_date DESC LIMIT 50`).all(empId);
    const salaries = db.prepare(`SELECT * FROM salary_payments WHERE employee_id = ? ORDER BY payment_date DESC, id DESC LIMIT 24`).all(empId);
    const advances = db.prepare(`SELECT * FROM employee_advances WHERE employee_id = ? ORDER BY advance_date DESC LIMIT 24`).all(empId);
    const leave_balances = computeLeaveBalancesForYear(db, emp, year);
    res.json({ employee: emp, attendance, leaves, overtime, salaries, advances, leave_balances });
  });
  router.get("/employees/:id/settings", (req, res) => {
    const id = parseId3(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid employee ID" });
      return;
    }
    if (!assertSelfOrPerm2(req, res, id, ["employees.manage", "settings.manage", "salaries.view", "salaries.edit"])) return;
    const db = getDb();
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id);
    if (!emp) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    const globals = extractGlobalPayrollSettings(getSettingsMap2());
    const resolved = resolveEmployeePolicy(emp, globals);
    res.json({
      employee: sanitizeEmployeeRow(emp, req.authUser),
      global_defaults: globals,
      resolved_policy: resolved
    });
  });
  router.put(
    "/employees/:id/settings",
    requireAnyPermission(["employees.manage", "settings.manage", "salaries.edit"]),
    (req, res) => {
      const id = parseId3(req.params.id);
      if (!id) {
        res.status(400).json({ error: "Invalid employee ID" });
        return;
      }
      const parsed = employeePolicySettingsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid employee policy settings." });
        return;
      }
      const db = getDb();
      const existing = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id);
      if (!existing) {
        res.status(404).json({ error: "Employee not found" });
        return;
      }
      const d = parsed.data;
      const canEditSalary = hasAnyPerm2(req, ["salaries.edit", "salaries.approve", "employees.manage"]);
      const nextSalary = canEditSalary && d.monthly_salary !== void 0 ? d.monthly_salary : Number(existing.monthly_salary || 0);
      const nextSalaryType = canEditSalary && d.salary_type ? d.salary_type : String(existing.salary_type || "Monthly");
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
        d.linked_user_id !== void 0 ? d.linked_user_id : existing.linked_user_id !== void 0 && existing.linked_user_id !== null ? Number(existing.linked_user_id) : null,
        customSchedule,
        customSchedule ? d.shift_start_time : "",
        customSchedule ? d.shift_end_time : "",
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
          "UPDATE",
          "EmployeePolicy",
          String(existing.employee_code),
          `Updated individual settings for ${String(existing.full_name)} (Salary: ${Number(existing.monthly_salary)} -> ${nextSalary} ${nextSalaryType}, CustomPolicy: ${customPolicy ? "On" : "Inherit"}, CustomSchedule: ${customSchedule ? "On" : "Inherit"}${d.reason ? `, Reason: ${d.reason}` : ""})`
        );
      }
      const updated = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id);
      const globals = extractGlobalPayrollSettings(getSettingsMap2());
      res.json({
        employee: sanitizeEmployeeRow(updated, req.authUser),
        resolved_policy: resolveEmployeePolicy(updated, globals)
      });
    }
  );
  router.get("/employees/:id/unified-history", (req, res) => {
    const id = parseId3(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid employee ID" });
      return;
    }
    if (!assertSelfOrPerm2(req, res, id, ["employees.manage", "attendance.manage", "leaves.manage", "overtime.manage", "salaries.view"])) return;
    const db = getDb();
    const emp = db.prepare(`SELECT id, employee_code, full_name FROM employees WHERE id = ?`).get(id);
    if (!emp) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    const events = [];
    const profileLogs = db.prepare(`SELECT * FROM employee_profile_logs WHERE employee_id = ? ORDER BY edited_at DESC, id DESC LIMIT 100`).all(id);
    for (const pl of profileLogs) {
      let changes = [];
      try {
        const parsed = JSON.parse(String(pl.changes_json || "[]"));
        if (Array.isArray(parsed)) changes = parsed;
      } catch {
        changes = [];
      }
      const oldSummary = changes.map((c) => `${c.label || "Field"}: ${c.old_value ?? "\u2014"}`).join(" \xB7 ");
      const newSummary = changes.map((c) => `${c.label || "Field"}: ${c.new_value ?? "\u2014"}`).join(" \xB7 ");
      events.push({
        id: `prof-${pl.id}`,
        category: "profile",
        action: String(pl.action || "PROFILE_UPDATE").replace(/_/g, " "),
        title: `Profile Change (${changes.length || 1} field${changes.length === 1 ? "" : "s"})`,
        old_value: oldSummary || void 0,
        new_value: newSummary || void 0,
        admin_name: String(pl.edited_by || "system"),
        date: String(pl.edited_at || ""),
        reason: String(pl.reason || "")
      });
    }
    const salLogs = db.prepare(`SELECT * FROM salary_adjustment_logs WHERE employee_id = ? ORDER BY edited_at DESC LIMIT 80`).all(id);
    for (const s of salLogs) {
      events.push({
        id: `sal-${s.id}`,
        category: "salary",
        action: String(s.action || "UPDATE"),
        title: `Payroll ${String(s.month_label || "")}`,
        old_value: `Net ${s.previous_net_salary}, Late ${s.previous_late_deduction}, OT ${s.previous_ot_amount}`,
        new_value: `Net ${s.new_net_salary}, Late ${s.new_late_deduction}, OT ${s.new_ot_amount}`,
        admin_name: String(s.edited_by || "system"),
        date: String(s.edited_at || ""),
        reason: String(s.reason || "")
      });
    }
    const attLogs = db.prepare(`SELECT * FROM attendance_edit_logs WHERE employee_id = ? ORDER BY edited_at DESC LIMIT 80`).all(id);
    for (const a of attLogs) {
      events.push({
        id: `att-${a.id}`,
        category: "attendance",
        action: "EDIT",
        title: `Attendance ${String(a.attendance_date || "")}`,
        old_value: `${String(a.previous_status || "\u2014")} (${String(a.previous_check_in || "\u2014")} - ${String(a.previous_check_out || "\u2014")})`,
        new_value: `${String(a.new_status || "\u2014")} (${String(a.new_check_in || "\u2014")} - ${String(a.new_check_out || "\u2014")})`,
        admin_name: String(a.edited_by || "system"),
        date: String(a.edited_at || ""),
        reason: String(a.reason || "")
      });
    }
    const leaves = db.prepare(`SELECT * FROM leave_requests WHERE employee_id = ? ORDER BY updated_at DESC LIMIT 50`).all(id);
    for (const l of leaves) {
      events.push({
        id: `lv-${l.id}`,
        category: "leave",
        action: String(l.status || "Pending").toUpperCase(),
        title: `${String(l.leave_category)} Leave (${String(l.start_date)} to ${String(l.end_date)})`,
        old_value: `${Number(l.total_days)} day(s) \xB7 ${String(l.pay_type)}`,
        new_value: String(l.status),
        admin_name: String(l.approved_by || l.created_by || "system"),
        date: String(l.approved_at || l.updated_at || l.created_at || ""),
        reason: String(l.rejection_reason || l.reason || "")
      });
    }
    const ots = db.prepare(`SELECT * FROM overtime_records WHERE employee_id = ? ORDER BY updated_at DESC LIMIT 50`).all(id);
    for (const o of ots) {
      events.push({
        id: `ot-${o.id}`,
        category: "overtime",
        action: String(o.status || "Pending").toUpperCase(),
        title: `Overtime ${String(o.ot_date)} (${String(o.day_type)})`,
        old_value: `${Number(o.ot_hours)}h @ ${Number(o.ot_rate)}`,
        new_value: `${Number(o.ot_amount)} (${String(o.status)})`,
        admin_name: String(o.approved_by || o.created_by || "system"),
        date: String(o.approved_at || o.updated_at || o.created_at || ""),
        reason: String(o.notes || "")
      });
    }
    const policyAudits = db.prepare(
      `SELECT * FROM audit_logs
         WHERE entity_type IN ('EmployeePolicy', 'EmployeeSchedule', 'Employee', 'EmployeeAdvance')
           AND (entity_id = ? OR entity_id LIKE ?)
         ORDER BY created_at DESC LIMIT 50`
    ).all(emp.employee_code, `${emp.id}-%`);
    for (const p of policyAudits) {
      events.push({
        id: `aud-${p.id}`,
        category: String(p.entity_type) === "EmployeeAdvance" ? "advance" : "settings",
        action: String(p.action || "UPDATE"),
        title: `${String(p.entity_type)}`,
        new_value: String(p.details || ""),
        admin_name: String(p.username || "system"),
        date: String(p.created_at || ""),
        reason: ""
      });
    }
    const loanTxs = db.prepare(
      `SELECT t.*, l.loan_code
         FROM employee_loan_transactions t
         JOIN employee_loans l ON l.id = t.loan_id
         WHERE t.employee_id = ?
         ORDER BY t.tx_date DESC, t.id DESC
         LIMIT 60`
    ).all(id);
    for (const lt of loanTxs) {
      events.push({
        id: `loan-${lt.id}`,
        category: "loan",
        action: String(lt.tx_type || "LOAN"),
        title: `${String(lt.tx_type)} (${String(lt.loan_code || "")})`,
        old_value: `${Number(lt.amount || 0)} \xB7 ${String(lt.payment_method || "Cash")}`,
        new_value: `Balance: ${Number(lt.balance_after || 0)}${Number(lt.is_reversed || 0) === 1 ? " [Reversed]" : ""}`,
        admin_name: String(lt.created_by || "system"),
        date: String(lt.tx_date || lt.created_at || ""),
        reason: String(lt.description || lt.notes || "")
      });
    }
    events.sort((a, b) => (b.date || "").localeCompare(a.date || ""));
    res.json({ events });
  });
  router.get("/employees/:id/leave-balances", (req, res) => {
    const id = parseId3(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid employee ID" });
      return;
    }
    if (!assertSelfOrPerm2(req, res, id, ["employees.manage", "attendance.manage", "leaves.manage", "salaries.view"])) return;
    const db = getDb();
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id);
    if (!emp) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    const yearRaw = Number(req.query.year || (/* @__PURE__ */ new Date()).getFullYear());
    const year = Number.isInteger(yearRaw) && yearRaw >= 2e3 && yearRaw <= 2100 ? yearRaw : (/* @__PURE__ */ new Date()).getFullYear();
    res.json({ balances: computeLeaveBalancesForYear(db, emp, year) });
  });
  router.get("/leaves", (req, res) => {
    const db = getDb();
    const empIdParam = parseId3(req.query.employee_id);
    const statusParam = String(req.query.status || "").trim();
    const canManage = hasAnyPerm2(req, ["employees.manage", "attendance.manage", "leaves.manage", "salaries.view"]);
    const conditions = [];
    const params = [];
    if (!canManage) {
      const linkedId = getLinkedEmployeeId2(req);
      if (!linkedId) {
        res.status(403).json({ error: "Permission denied." });
        return;
      }
      conditions.push(`lr.employee_id = ?`);
      params.push(linkedId);
    } else if (empIdParam) {
      conditions.push(`lr.employee_id = ?`);
      params.push(empIdParam);
    }
    if (statusParam && statusParam !== "all") {
      conditions.push(`lr.status = ?`);
      params.push(statusParam);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const leaves = db.prepare(
      `SELECT lr.*, e.employee_code, e.full_name AS employee_name, e.designation, e.department
         FROM leave_requests lr
         JOIN employees e ON e.id = lr.employee_id
         ${where}
         ORDER BY lr.start_date DESC, lr.id DESC
         LIMIT 500`
    ).all(...params);
    res.json({ leaves });
  });
  router.post("/leaves", (req, res) => {
    const parsed = leaveRequestCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid leave request." });
      return;
    }
    const d = parsed.data;
    const canManage = hasAnyPerm2(req, ["leaves.manage", "employees.manage", "attendance.manage"]);
    if (!canManage) {
      const linkedId = getLinkedEmployeeId2(req);
      if (!linkedId || linkedId !== d.employee_id) {
        res.status(403).json({ error: "Permission denied: you can only submit leaves for yourself." });
        return;
      }
    }
    if (d.end_date < d.start_date) {
      res.status(400).json({ error: "End date cannot be before start date." });
      return;
    }
    const db = getDb();
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(d.employee_id);
    if (!emp) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    const dates = enumerateDatesInclusive(d.start_date, d.end_date);
    const totalDays = d.leave_category === "Half-Day" ? 0.5 : d.total_days !== void 0 ? round25(d.total_days) : dates.length;
    const payType = leaveCategoryPayType(d.leave_category);
    const finalStatus = canManage && d.status ? d.status : "Pending";
    const actor = req.authUser?.username || "system";
    const created = withTransaction((tx) => {
      const info = tx.prepare(
        `INSERT INTO leave_requests (
             employee_id, leave_category, pay_type, start_date, end_date, total_days,
             reason, status, approved_by, approved_at, created_by
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        d.employee_id,
        d.leave_category,
        payType,
        d.start_date,
        d.end_date,
        totalDays,
        d.reason,
        finalStatus,
        finalStatus === "Approved" ? actor : "",
        finalStatus === "Approved" ? (/* @__PURE__ */ new Date()).toISOString() : null,
        actor
      );
      const leaveId = Number(info.lastInsertRowid);
      if (finalStatus === "Approved") {
        syncLeaveToAttendance(tx, d.employee_id, d.leave_category, payType, dates, d.reason, actor);
      }
      return tx.prepare(`SELECT * FROM leave_requests WHERE id = ?`).get(leaveId);
    });
    if (req.authUser) {
      writeAuditLog(
        req.authUser,
        "CREATE",
        "LeaveRequest",
        `${d.employee_id}-${d.start_date}`,
        `${d.leave_category} leave (${totalDays}d, ${payType}) for ${emp.full_name} [${finalStatus}]`
      );
    }
    res.status(201).json({ leave: created });
  });
  function syncLeaveToAttendance(tx, employeeId, leaveCategory, payType, dates, reason, actor) {
    const attStatus = leaveCategory === "Half-Day" ? "Half Day" : "Leave";
    const attLeaveType = leaveCategory === "Half-Day" ? "None" : payType;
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
    const noteText = `${leaveCategory} Leave${reason ? ` \u2014 ${reason}` : ""}`;
    for (const dt of dates) {
      upsert.run(employeeId, dt, attStatus, attLeaveType, actor, "Approved leave sync", noteText, actor);
    }
  }
  router.put(
    "/leaves/:id/status",
    requireAnyPermission(["leaves.manage", "employees.manage", "attendance.manage"]),
    (req, res) => {
      const id = parseId3(req.params.id);
      if (!id) {
        res.status(400).json({ error: "Invalid leave request ID" });
        return;
      }
      const parsed = leaveRequestActionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid status action." });
        return;
      }
      const db = getDb();
      const existing = db.prepare(`SELECT * FROM leave_requests WHERE id = ?`).get(id);
      if (!existing) {
        res.status(404).json({ error: "Leave request not found" });
        return;
      }
      const dates = enumerateDatesInclusive(existing.start_date, existing.end_date);
      const lockedMonth = dates.map((d) => toMonthKey(d)).find((mk) => isMonthLockedForEmployee(db, existing.employee_id, mk));
      if (lockedMonth) {
        res.status(409).json({ error: `Cannot update leave: payroll for ${monthKeyToLabel(lockedMonth)} is locked.` });
        return;
      }
      const actor = req.authUser?.username || "system";
      withTransaction((tx) => {
        tx.prepare(
          `UPDATE leave_requests
           SET status = ?, approved_by = ?, approved_at = datetime('now'), rejection_reason = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(parsed.data.status, actor, parsed.data.rejection_reason || "", id);
        if (parsed.data.status === "Approved") {
          syncLeaveToAttendance(tx, existing.employee_id, existing.leave_category, existing.pay_type, dates, existing.reason, actor);
        } else if (parsed.data.status === "Rejected" && existing.status === "Approved") {
          const delStmt = tx.prepare(
            `DELETE FROM attendance_records WHERE employee_id = ? AND attendance_date = ? AND edit_reason = 'Approved leave sync'`
          );
          for (const dt of dates) delStmt.run(existing.employee_id, dt);
        }
      });
      if (req.authUser) {
        writeAuditLog(
          req.authUser,
          "UPDATE",
          "LeaveRequest",
          `${existing.employee_id}-${id}`,
          `${parsed.data.status} ${existing.leave_category} leave (${existing.start_date} to ${existing.end_date})${parsed.data.rejection_reason ? ` \u2014 ${parsed.data.rejection_reason}` : ""}`
        );
      }
      res.json({ leave: db.prepare(`SELECT * FROM leave_requests WHERE id = ?`).get(id) });
    }
  );
  router.delete(
    "/leaves/:id",
    requireAnyPermission(["leaves.manage", "employees.manage", "attendance.manage"]),
    (req, res) => {
      const id = parseId3(req.params.id);
      if (!id) {
        res.status(400).json({ error: "Invalid leave request ID" });
        return;
      }
      const db = getDb();
      const existing = db.prepare(`SELECT * FROM leave_requests WHERE id = ?`).get(id);
      if (!existing) {
        res.status(404).json({ error: "Leave request not found" });
        return;
      }
      const dates = enumerateDatesInclusive(existing.start_date, existing.end_date);
      if (existing.status === "Approved") {
        const lockedMonth = dates.map((d) => toMonthKey(d)).find((mk) => isMonthLockedForEmployee(db, existing.employee_id, mk));
        if (lockedMonth) {
          res.status(409).json({ error: `Cannot delete approved leave: payroll for ${monthKeyToLabel(lockedMonth)} is locked.` });
          return;
        }
      }
      withTransaction((tx) => {
        if (existing.status === "Approved") {
          const delStmt = tx.prepare(
            `DELETE FROM attendance_records WHERE employee_id = ? AND attendance_date = ? AND edit_reason = 'Approved leave sync'`
          );
          for (const dt of dates) delStmt.run(existing.employee_id, dt);
        }
        tx.prepare(`DELETE FROM leave_requests WHERE id = ?`).run(id);
      });
      if (req.authUser) {
        writeAuditLog(req.authUser, "DELETE", "LeaveRequest", `${existing.employee_id}-${id}`, `Deleted ${existing.leave_category} leave (${existing.start_date})`);
      }
      res.json({ ok: true });
    }
  );
  router.get("/overtime", (req, res) => {
    const db = getDb();
    const empIdParam = parseId3(req.query.employee_id);
    const monthParam = String(req.query.month || "").trim();
    const statusParam = String(req.query.status || "").trim();
    const canManage = hasAnyPerm2(req, ["overtime.manage", "employees.manage", "attendance.manage", "salaries.view"]);
    const conditions = [];
    const params = [];
    if (!canManage) {
      const linkedId = getLinkedEmployeeId2(req);
      if (!linkedId) {
        res.status(403).json({ error: "Permission denied." });
        return;
      }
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
    if (statusParam && statusParam !== "all") {
      conditions.push(`o.status = ?`);
      params.push(statusParam);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const records = db.prepare(
      `SELECT o.*, e.employee_code, e.full_name AS employee_name, e.designation, e.department
         FROM overtime_records o
         JOIN employees e ON e.id = o.employee_id
         ${where}
         ORDER BY o.ot_date DESC, o.id DESC
         LIMIT 500`
    ).all(...params);
    res.json({ records });
  });
  router.post(
    "/overtime/sync",
    requireAnyPermission(["overtime.manage", "employees.manage", "attendance.manage"]),
    (req, res) => {
      const monthKey = isValidMonthKey(String(req.body?.month || "")) ? String(req.body.month) : toMonthKey();
      const empIdFilter = parseId3(req.body?.employee_id);
      const { from, to } = getMonthDateBounds(monthKey);
      const db = getDb();
      const globals = extractGlobalPayrollSettings(getSettingsMap2());
      const emps = empIdFilter ? db.prepare(`SELECT * FROM employees WHERE id = ?`).all(empIdFilter) : db.prepare(`SELECT * FROM employees WHERE is_active = 1`).all();
      let synced = 0;
      const actor = req.authUser?.username || "system";
      withTransaction((tx) => {
        for (const emp of emps) {
          const policy = resolveEmployeePolicy(emp, globals);
          const rates = computeBaseRates(emp.salary_type || globals.salaryDefaultType, Number(emp.monthly_salary || 0), policy);
          const attRows = tx.prepare(
            `SELECT * FROM attendance_records
               WHERE employee_id = ? AND attendance_date BETWEEN ? AND ?`
          ).all(emp.id, from, to);
          for (const rec of attRows) {
            const otDate = String(rec.attendance_date);
            const metrics = calculateDailyAttendanceMetrics({
              checkIn: String(rec.check_in || ""),
              checkOut: String(rec.check_out || ""),
              schedule: policy,
              currentStatus: String(rec.status || "Present")
            });
            const otMins = Number(rec.is_manual_edit || 0) === 1 && Number(rec.overtime_minutes || 0) > 0 ? Number(rec.overtime_minutes || 0) : metrics.overtimeMinutes;
            if (otMins <= 0) continue;
            const isHoliday = String(rec.status) === "Holiday" || isWeeklyHoliday(otDate, policy.weeklyHolidays);
            const dayType = isHoliday ? "Holiday" : "Normal";
            const otHours = round25(otMins / 60);
            const otRate = isHoliday ? rates.holidayOtRate : rates.normalOtRate;
            const otAmount = round25(otHours * otRate);
            const existing = tx.prepare(`SELECT id, status FROM overtime_records WHERE employee_id = ? AND ot_date = ? AND source = 'Attendance'`).get(emp.id, otDate);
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
                policy.overtimeRequireApproval ? "Pending" : "Approved",
                `Synced from attendance (${otMins} min)`,
                actor
              );
              synced += 1;
            } else if (existing.status === "Pending") {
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
        writeAuditLog(req.authUser, "SYNC", "OvertimeRecord", monthKey, `Synced ${synced} attendance overtime record(s) for ${monthKey}`);
      }
      res.json({ synced, month: monthKey });
    }
  );
  router.post(
    "/overtime",
    requireAnyPermission(["overtime.manage", "employees.manage", "attendance.manage"]),
    (req, res) => {
      const parsed = overtimeRecordSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid overtime entry." });
        return;
      }
      const d = parsed.data;
      const db = getDb();
      const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(d.employee_id);
      if (!emp) {
        res.status(404).json({ error: "Employee not found" });
        return;
      }
      const globals = extractGlobalPayrollSettings(getSettingsMap2());
      const policy = resolveEmployeePolicy(emp, globals);
      const rates = computeBaseRates(emp.salary_type || globals.salaryDefaultType, Number(emp.monthly_salary || 0), policy);
      const hasCustomRate = d.ot_rate !== null && d.ot_rate !== void 0 && d.ot_rate >= 0;
      const otRate = hasCustomRate ? round25(d.ot_rate) : d.day_type === "Holiday" ? rates.holidayOtRate : rates.normalOtRate;
      const otAmount = round25(d.ot_hours * otRate);
      const status = d.status || (policy.overtimeRequireApproval ? "Pending" : "Approved");
      const actor = req.authUser?.username || "system";
      try {
        const info = db.prepare(
          `INSERT INTO overtime_records (
               employee_id, ot_date, day_type, ot_hours, ot_rate, ot_amount, source, status, notes, approved_by, approved_at, created_by
             ) VALUES (?, ?, ?, ?, ?, ?, 'Manual', ?, ?, ?, ?, ?)`
        ).run(
          d.employee_id,
          d.ot_date,
          d.day_type,
          d.ot_hours,
          otRate,
          otAmount,
          status,
          d.notes,
          status === "Approved" ? actor : "",
          status === "Approved" ? (/* @__PURE__ */ new Date()).toISOString() : null,
          actor
        );
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            "CREATE",
            "OvertimeRecord",
            `${d.employee_id}-${d.ot_date}`,
            `Added ${d.day_type} OT: ${d.ot_hours}h @ ${otRate} = ${otAmount} (${status})`
          );
        }
        res.status(201).json({ record: db.prepare(`SELECT * FROM overtime_records WHERE id = ?`).get(Number(info.lastInsertRowid)) });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "";
        if (msg.includes("UNIQUE")) {
          res.status(409).json({ error: "A manual overtime entry already exists for this employee on that date. Edit the existing record instead." });
          return;
        }
        res.status(500).json({ error: "Failed to save overtime record." });
      }
    }
  );
  router.put(
    "/overtime/:id",
    requireAnyPermission(["overtime.manage", "employees.manage", "attendance.manage"]),
    (req, res) => {
      const id = parseId3(req.params.id);
      if (!id) {
        res.status(400).json({ error: "Invalid overtime ID" });
        return;
      }
      const parsed = overtimeRecordSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid overtime entry." });
        return;
      }
      const db = getDb();
      const existing = db.prepare(`SELECT * FROM overtime_records WHERE id = ?`).get(id);
      if (!existing) {
        res.status(404).json({ error: "Overtime record not found" });
        return;
      }
      const empId = Number(existing.employee_id);
      if (isMonthLockedForEmployee(db, empId, toMonthKey(String(existing.ot_date)))) {
        res.status(409).json({ error: "Cannot edit overtime: payroll for this month is locked." });
        return;
      }
      const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(empId);
      const globals = extractGlobalPayrollSettings(getSettingsMap2());
      const policy = resolveEmployeePolicy(emp, globals);
      const rates = computeBaseRates(emp.salary_type || globals.salaryDefaultType, Number(emp.monthly_salary || 0), policy);
      const d = parsed.data;
      const otRate = d.ot_rate !== null && d.ot_rate !== void 0 && d.ot_rate >= 0 ? round25(d.ot_rate) : d.day_type === "Holiday" ? rates.holidayOtRate : rates.normalOtRate;
      const otAmount = round25(d.ot_hours * otRate);
      db.prepare(
        `UPDATE overtime_records
         SET ot_date = ?, day_type = ?, ot_hours = ?, ot_rate = ?, ot_amount = ?, notes = ?, status = COALESCE(?, status), updated_at = datetime('now')
         WHERE id = ?`
      ).run(d.ot_date, d.day_type, d.ot_hours, otRate, otAmount, d.notes, d.status ?? null, id);
      if (req.authUser) {
        writeAuditLog(req.authUser, "UPDATE", "OvertimeRecord", `${empId}-${id}`, `Updated OT ${d.ot_date}: ${d.ot_hours}h @ ${otRate} = ${otAmount}`);
      }
      res.json({ record: db.prepare(`SELECT * FROM overtime_records WHERE id = ?`).get(id) });
    }
  );
  router.put(
    "/overtime/:id/status",
    requireAnyPermission(["overtime.manage", "employees.manage", "salaries.approve"]),
    (req, res) => {
      const id = parseId3(req.params.id);
      if (!id) {
        res.status(400).json({ error: "Invalid overtime ID" });
        return;
      }
      const parsed = overtimeActionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid status." });
        return;
      }
      const db = getDb();
      const existing = db.prepare(`SELECT * FROM overtime_records WHERE id = ?`).get(id);
      if (!existing) {
        res.status(404).json({ error: "Overtime record not found" });
        return;
      }
      const empId = Number(existing.employee_id);
      if (isMonthLockedForEmployee(db, empId, toMonthKey(String(existing.ot_date)))) {
        res.status(409).json({ error: "Cannot modify overtime status: payroll for this month is locked." });
        return;
      }
      const actor = req.authUser?.username || "system";
      db.prepare(
        `UPDATE overtime_records
         SET status = ?, approved_by = ?, approved_at = datetime('now'),
             notes = CASE WHEN ? != '' THEN ? ELSE notes END,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(parsed.data.status, actor, parsed.data.notes, parsed.data.notes, id);
      if (req.authUser) {
        writeAuditLog(req.authUser, "UPDATE", "OvertimeRecord", `${empId}-${id}`, `${parsed.data.status} OT for ${String(existing.ot_date)} (${Number(existing.ot_amount)})`);
      }
      res.json({ record: db.prepare(`SELECT * FROM overtime_records WHERE id = ?`).get(id) });
    }
  );
  router.delete(
    "/overtime/:id",
    requireAnyPermission(["overtime.manage", "employees.manage", "attendance.manage"]),
    (req, res) => {
      const id = parseId3(req.params.id);
      if (!id) {
        res.status(400).json({ error: "Invalid overtime ID" });
        return;
      }
      const db = getDb();
      const existing = db.prepare(`SELECT * FROM overtime_records WHERE id = ?`).get(id);
      if (!existing) {
        res.status(404).json({ error: "Overtime record not found" });
        return;
      }
      if (isMonthLockedForEmployee(db, Number(existing.employee_id), toMonthKey(String(existing.ot_date)))) {
        res.status(409).json({ error: "Cannot delete overtime: payroll for this month is locked." });
        return;
      }
      db.prepare(`DELETE FROM overtime_records WHERE id = ?`).run(id);
      if (req.authUser) {
        writeAuditLog(req.authUser, "DELETE", "OvertimeRecord", `${existing.employee_id}-${id}`, `Deleted OT ${String(existing.ot_date)}`);
      }
      res.json({ ok: true });
    }
  );
  router.get("/advances", (req, res) => {
    const db = getDb();
    const empIdParam = parseId3(req.query.employee_id);
    const canManage = hasAnyPerm2(req, ["salaries.view", "salaries.edit", "employees.manage"]);
    const conditions = [];
    const params = [];
    if (!canManage) {
      const linkedId = getLinkedEmployeeId2(req);
      if (!linkedId) {
        res.status(403).json({ error: "Permission denied." });
        return;
      }
      conditions.push(`a.employee_id = ?`);
      params.push(linkedId);
    } else if (empIdParam) {
      conditions.push(`a.employee_id = ?`);
      params.push(empIdParam);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const advances = db.prepare(
      `SELECT a.*, e.employee_code, e.full_name AS employee_name
         FROM employee_advances a JOIN employees e ON e.id = a.employee_id
         ${where}
         ORDER BY a.advance_date DESC, a.id DESC LIMIT 300`
    ).all(...params);
    res.json({ advances });
  });
  router.post(
    "/advances",
    requireAnyPermission(["salaries.edit", "salaries.approve", "employees.manage"]),
    (req, res) => {
      const parsed = employeeAdvanceSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid advance request." });
        return;
      }
      const d = parsed.data;
      const db = getDb();
      const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(d.employee_id);
      if (!emp) {
        res.status(404).json({ error: "Employee not found" });
        return;
      }
      const entryType = d.entry_type || "Advance";
      const globals = extractGlobalPayrollSettings(getSettingsMap2());
      if (entryType === "Advance") {
        if (!globals.advanceSalaryEnabled) {
          res.status(400).json({ error: "Advance salary is currently disabled in Employee Settings." });
          return;
        }
        const maxAllowed = emp.salary_type === "Monthly" && globals.advanceMaxPercent > 0 ? round25(Number(emp.monthly_salary || 0) * globals.advanceMaxPercent / 100) : Infinity;
        if (d.amount > maxAllowed) {
          res.status(400).json({ error: `Advance exceeds the configured limit of ${globals.advanceMaxPercent}% (${maxAllowed}).` });
          return;
        }
      }
      const monthKey = isValidMonthKey(d.month_key) ? d.month_key : toMonthKey(d.advance_date);
      const actor = req.authUser?.username || "system";
      const info = db.prepare(
        `INSERT INTO employee_advances (
             employee_id, advance_date, month_key, entry_type, amount, payment_method, status, reason, approved_by, created_by
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        d.employee_id,
        d.advance_date,
        monthKey,
        entryType,
        d.amount,
        d.payment_method,
        d.status,
        d.reason,
        d.status === "Approved" ? actor : "",
        actor
      );
      if (req.authUser) {
        writeAuditLog(
          req.authUser,
          "CREATE",
          "EmployeeAdvance",
          `${d.employee_id}-${monthKey}`,
          `Recorded ${entryType} ${d.amount} for ${emp.full_name} (${d.advance_date}${d.reason ? ` \u2014 ${d.reason}` : ""})`
        );
      }
      res.status(201).json({ advance: db.prepare(`SELECT * FROM employee_advances WHERE id = ?`).get(Number(info.lastInsertRowid)) });
    }
  );
  router.put(
    "/advances/:id",
    requireAnyPermission(["salaries.edit", "salaries.approve", "employees.manage"]),
    (req, res) => {
      const id = parseId3(req.params.id);
      if (!id) {
        res.status(400).json({ error: "Invalid entry ID" });
        return;
      }
      const parsed = employeeAdvanceSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid entry details." });
        return;
      }
      const db = getDb();
      const existing = db.prepare(`SELECT * FROM employee_advances WHERE id = ?`).get(id);
      if (!existing) {
        res.status(404).json({ error: "Entry not found" });
        return;
      }
      if (existing.deducted_in_salary_id) {
        res.status(409).json({ error: "Cannot edit an entry that has already been settled in payroll." });
        return;
      }
      const d = parsed.data;
      const entryType = d.entry_type || String(existing.entry_type || "Advance");
      const monthKey = isValidMonthKey(d.month_key) ? d.month_key : toMonthKey(d.advance_date);
      db.prepare(
        `UPDATE employee_advances
         SET advance_date = ?, month_key = ?, entry_type = ?, amount = ?, payment_method = ?, status = ?, reason = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(d.advance_date, monthKey, entryType, d.amount, d.payment_method, d.status, d.reason, id);
      if (req.authUser) {
        writeAuditLog(req.authUser, "UPDATE", "EmployeeAdvance", `${existing.employee_id}-${id}`, `Updated ${entryType} to ${d.amount} (${d.advance_date})`);
      }
      res.json({ advance: db.prepare(`SELECT * FROM employee_advances WHERE id = ?`).get(id) });
    }
  );
  router.delete(
    "/advances/:id",
    requireAnyPermission(["salaries.edit", "salaries.approve", "employees.manage"]),
    (req, res) => {
      const id = parseId3(req.params.id);
      if (!id) {
        res.status(400).json({ error: "Invalid advance ID" });
        return;
      }
      const db = getDb();
      const existing = db.prepare(`SELECT * FROM employee_advances WHERE id = ?`).get(id);
      if (!existing) {
        res.status(404).json({ error: "Advance not found" });
        return;
      }
      if (existing.deducted_in_salary_id) {
        res.status(409).json({ error: "Cannot delete an advance that has already been deducted in payroll." });
        return;
      }
      db.prepare(`DELETE FROM employee_advances WHERE id = ?`).run(id);
      if (req.authUser) {
        writeAuditLog(req.authUser, "DELETE", "EmployeeAdvance", `${existing.employee_id}-${id}`, `Deleted advance of ${Number(existing.amount)}`);
      }
      res.json({ ok: true });
    }
  );
  router.get("/employees/:id/ledger", (req, res) => {
    const id = parseId3(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid employee ID" });
      return;
    }
    if (!assertSelfOrPerm2(req, res, id, ["employees.manage", "attendance.manage", "salaries.view", "salaries.edit"])) return;
    const rawMonth = String(req.query.month || "").trim();
    const monthKey = isValidMonthKey(rawMonth) ? rawMonth : toMonthKey();
    const { from, to } = getMonthDateBounds(monthKey);
    const db = getDb();
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id);
    if (!emp) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    const globals = extractGlobalPayrollSettings(getSettingsMap2());
    const policy = resolveEmployeePolicy(emp, globals);
    const attendance = db.prepare(
      `SELECT id, attendance_date, status, leave_type, check_in, check_out,
                late_minutes, overtime_minutes, work_minutes, is_manual_edit, notes
         FROM attendance_records
         WHERE employee_id = ? AND attendance_date BETWEEN ? AND ?
         ORDER BY attendance_date ASC`
    ).all(id, from, to);
    const overtimeRecords = db.prepare(
      `SELECT id, ot_date, day_type, ot_hours, ot_rate, ot_amount, source, status, notes
         FROM overtime_records
         WHERE employee_id = ? AND ot_date BETWEEN ? AND ?
         ORDER BY ot_date ASC, id ASC`
    ).all(id, from, to);
    const advances = db.prepare(
      `SELECT id, advance_date, month_key, COALESCE(entry_type, 'Advance') AS entry_type,
                amount, payment_method, status, reason, deducted_in_salary_id
         FROM employee_advances
         WHERE employee_id = ? AND (month_key = ? OR substr(advance_date, 1, 7) = ?)
         ORDER BY advance_date ASC, id ASC`
    ).all(id, monthKey, monthKey);
    const salaryPayments = db.prepare(
      `SELECT id, month_key, month_label, payment_date, amount, payment_method, status, notes
         FROM salary_payments
         WHERE employee_id = ? AND (month_key = ? OR substr(payment_date, 1, 7) = ?)
         ORDER BY payment_date ASC, id ASC`
    ).all(id, monthKey, monthKey);
    const ledger = buildEmployeeDailyLedger({
      employee: emp,
      monthKey,
      policy,
      attendance,
      overtimeRecords,
      advances,
      salaryPayments
    });
    res.json({
      employee: sanitizeEmployeeRow(emp, req.authUser),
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
        half_day_deduction_factor: policy.halfDayDeductionFactor
      },
      summary: ledger.summary,
      entries: ledger.entries
    });
  });
  router.get(
    "/hr/daily-hisab",
    requireAnyPermission(["employees.manage", "attendance.manage", "salaries.view", "salaries.edit"]),
    (req, res) => {
      const rawDate = String(req.query.date || "").trim();
      const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
      const monthKey = toMonthKey(date);
      const { from, to } = getMonthDateBounds(monthKey);
      const db = getDb();
      const globals = extractGlobalPayrollSettings(getSettingsMap2());
      const emps = db.prepare(`SELECT * FROM employees WHERE is_active = 1 ORDER BY full_name ASC`).all();
      const rows = emps.map((emp) => {
        const policy = resolveEmployeePolicy(emp, globals);
        const attendance = db.prepare(
          `SELECT id, attendance_date, status, leave_type, check_in, check_out,
                    late_minutes, overtime_minutes, work_minutes, is_manual_edit, notes
             FROM attendance_records
             WHERE employee_id = ? AND attendance_date BETWEEN ? AND ?`
        ).all(emp.id, from, to);
        const overtimeRecords = db.prepare(
          `SELECT id, ot_date, day_type, ot_hours, ot_rate, ot_amount, source, status, notes
             FROM overtime_records
             WHERE employee_id = ? AND ot_date BETWEEN ? AND ?`
        ).all(emp.id, from, to);
        const advances = db.prepare(
          `SELECT id, advance_date, month_key, COALESCE(entry_type, 'Advance') AS entry_type,
                    amount, payment_method, status, reason, deducted_in_salary_id
             FROM employee_advances
             WHERE employee_id = ? AND (month_key = ? OR substr(advance_date, 1, 7) = ?)`
        ).all(emp.id, monthKey, monthKey);
        const salaryPayments = db.prepare(
          `SELECT id, month_key, month_label, payment_date, amount, payment_method, status, notes
             FROM salary_payments
             WHERE employee_id = ? AND (month_key = ? OR substr(payment_date, 1, 7) = ?)`
        ).all(emp.id, monthKey, monthKey);
        const ledger = buildEmployeeDailyLedger({
          employee: emp,
          monthKey,
          policy,
          attendance,
          overtimeRecords,
          advances,
          salaryPayments
        });
        const dayAtt = attendance.find((a) => String(a.attendance_date).slice(0, 10) === date) || null;
        const dayResolved = dayAtt ? resolveAttendanceMinutes(dayAtt, policy) : null;
        const dayEntries = ledger.entries.filter((e) => e.date === date);
        const todayEarned = round25(
          dayEntries.filter((e) => e.entry_type === "Attendance").reduce((s, e) => s + e.plus, 0)
        );
        const todayOt = round25(
          dayEntries.filter((e) => e.entry_type === "Overtime").reduce((s, e) => s + e.plus, 0)
        );
        const todayLateCut = round25(
          dayEntries.filter((e) => e.entry_type === "Late Cut").reduce((s, e) => s + e.minus, 0)
        );
        const todayBonus = round25(
          dayEntries.filter((e) => e.entry_type === "Bonus").reduce((s, e) => s + e.plus, 0)
        );
        const todayAdvance = round25(
          dayEntries.filter((e) => e.entry_type === "Advance").reduce((s, e) => s + e.minus, 0)
        );
        const todayDeduction = round25(
          dayEntries.filter((e) => e.entry_type === "Deduction").reduce((s, e) => s + e.minus, 0)
        );
        const todayNet = round25(todayEarned + todayOt + todayBonus - todayLateCut - todayAdvance - todayDeduction);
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
          status: dayAtt?.status || "",
          leave_type: dayAtt?.leave_type || "None",
          check_in: dayAtt?.check_in || "",
          check_out: dayAtt?.check_out || "",
          late_minutes: dayResolved?.lateMinutes ?? 0,
          overtime_minutes: dayResolved?.overtimeMinutes ?? 0,
          notes: dayAtt?.notes || "",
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
          month_paid: ledger.summary.salary_paid_total
        };
      });
      const totals = {
        employees: rows.length,
        marked: rows.filter((r) => r.marked).length,
        today_earned: round25(rows.reduce((s, r) => s + r.today_earned, 0)),
        today_ot: round25(rows.reduce((s, r) => s + r.today_ot, 0)),
        today_late_cut: round25(rows.reduce((s, r) => s + r.today_late_cut, 0)),
        today_advances: round25(rows.reduce((s, r) => s + r.today_advance, 0)),
        today_bonus: round25(rows.reduce((s, r) => s + r.today_bonus, 0)),
        today_net: round25(rows.reduce((s, r) => s + r.today_net, 0)),
        month_net_payable: round25(rows.reduce((s, r) => s + r.month_net_payable, 0))
      };
      res.json({ date, month: monthKey, month_label: monthKeyToLabel(monthKey), rows, totals });
    }
  );
  router.get("/payroll/preview-employee", requirePermission("salaries.view"), (req, res) => {
    const empId = parseId3(req.query.employee_id);
    if (!empId) {
      res.status(400).json({ error: "Invalid employee ID" });
      return;
    }
    const monthKey = isValidMonthKey(String(req.query.month || "")) ? String(req.query.month) : toMonthKey();
    const db = getDb();
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(empId);
    if (!emp) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    const rawBase = req.query.base_salary !== void 0 && req.query.base_salary !== "" ? Number(req.query.base_salary) : void 0;
    const rawWd = req.query.working_days !== void 0 && req.query.working_days !== "" ? Number(req.query.working_days) : void 0;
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
        netSalary: preview.calc.netSalary
      },
      calculation: {
        salaryType: preview.salary_type,
        dailyRate: preview.calc.rates.dailySalary,
        hourlyRate: preview.calc.rates.hourlyRate,
        lateRatePerMinute: preview.calc.rates.perMinuteRate,
        effectivePaidDays: preview.summary.effectivePaidDays,
        unpaidDayUnits: preview.summary.absentDays + preview.summary.unpaidLeaveDays + preview.summary.halfDays * preview.resolved_policy.halfDayDeductionFactor,
        attendanceDeduction: round25(preview.calc.lateDeduction + preview.calc.leaveDeduction + preview.calc.absentHalfDeduction),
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
        status: preview.calc.status
      }
    });
  });
  router.post(
    "/payroll/generate-bulk",
    requireAnyPermission(["salaries.edit", "salaries.approve"]),
    (req, res) => {
      const parsed = bulkPayrollGenerateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid payroll generation request." });
        return;
      }
      const { month_key, employee_ids, payment_method, auto_mark_unpaid } = parsed.data;
      const paymentDate = parsed.data.payment_date || (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
      const monthLabel = monthKeyToLabel(month_key);
      const db = getDb();
      const actor = req.authUser?.username || "system";
      const emps = employee_ids && employee_ids.length > 0 ? db.prepare(`SELECT * FROM employees WHERE id IN (${employee_ids.map(() => "?").join(",")})`).all(...employee_ids) : db.prepare(`SELECT * FROM employees WHERE is_active = 1`).all();
      let created = 0;
      let skipped = 0;
      const skippedNames = [];
      withTransaction((tx) => {
        for (const emp of emps) {
          const exists = tx.prepare(`SELECT id FROM salary_payments WHERE employee_id = ? AND (month_key = ? OR month_label = ?) LIMIT 1`).get(emp.id, month_key, monthLabel);
          if (exists) {
            skipped += 1;
            skippedNames.push(emp.full_name);
            continue;
          }
          const preview = buildEmployeePolicyPreview(tx, emp, month_key);
          const c = preview.calc;
          const paidAmount = auto_mark_unpaid ? 0 : c.netSalary;
          const remaining = Math.max(0, round25(c.netSalary - paidAmount));
          const payStatus = c.netSalary <= 0 || paidAmount >= c.netSalary - 5e-3 ? "Paid" : paidAmount > 0 ? "Partially Paid" : "Pending";
          const info = tx.prepare(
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
          ).run(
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
            round25(c.lateDeduction + c.leaveDeduction + c.absentHalfDeduction),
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
          if ((paidAmount > 0 || payStatus === "Paid") && c.loanDeduction > 0) {
            applyLoanDeductionForConfirmedSalary(tx, {
              employeeId: emp.id,
              salaryId,
              monthLabel,
              paymentDate,
              requestedAmount: c.loanDeduction,
              loanId: preview.active_loan?.id ?? null,
              actor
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
            JSON.stringify([{ field: "net_salary", label: "Net Salary", previous: 0, next: c.netSalary }]),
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
        writeAuditLog(req.authUser, "GENERATE", "Payroll", month_key, `Generated ${created} salary record(s) for ${monthLabel} (skipped ${skipped} existing).`);
      }
      res.status(201).json({ created, skipped, skipped_names: skippedNames, month_label: monthLabel });
    }
  );
  router.post(
    "/salaries/:id/approve",
    requireAnyPermission(["salaries.approve"]),
    (req, res) => {
      const id = parseId3(req.params.id);
      if (!id) {
        res.status(400).json({ error: "Invalid salary ID" });
        return;
      }
      const parsed = salaryWorkflowActionSchema.safeParse(req.body || {});
      const reason = parsed.success ? parsed.data.reason : "";
      const db = getDb();
      const row = db.prepare(`SELECT * FROM salary_payments WHERE id = ?`).get(id);
      if (!row) {
        res.status(404).json({ error: "Salary record not found" });
        return;
      }
      if (Number(row.is_locked || 0) === 1) {
        res.status(409).json({ error: "Salary is locked. Unlock it first to change approval status." });
        return;
      }
      const actor = req.authUser?.username || "system";
      db.prepare(
        `UPDATE salary_payments SET approval_status = 'Approved', approved_by = ?, approved_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`
      ).run(actor, id);
      db.prepare(
        `INSERT INTO salary_adjustment_logs (salary_id, employee_id, month_label, month_key, action, changes_json, previous_net_salary, new_net_salary, reason, edited_by, edited_at)
         VALUES (?, ?, ?, ?, 'APPROVE', ?, ?, ?, ?, ?, datetime('now'))`
      ).run(
        id,
        Number(row.employee_id),
        String(row.month_label || ""),
        String(row.month_key || ""),
        JSON.stringify([{ field: "approval_status", label: "Approval Status", previous: String(row.approval_status || "Draft"), next: "Approved" }]),
        Number(row.net_salary || 0),
        Number(row.net_salary || 0),
        reason || "Salary approved",
        actor
      );
      if (req.authUser) writeAuditLog(req.authUser, "APPROVE", "SalaryPayment", String(id), `Approved salary #${id} (${String(row.month_label)})`);
      res.json({ salary: db.prepare(`SELECT * FROM salary_payments WHERE id = ?`).get(id) });
    }
  );
  router.post(
    "/salaries/:id/finalize",
    requireAnyPermission(["salaries.approve"]),
    (req, res) => {
      const id = parseId3(req.params.id);
      if (!id) {
        res.status(400).json({ error: "Invalid salary ID" });
        return;
      }
      const parsed = salaryWorkflowActionSchema.safeParse(req.body || {});
      const reason = parsed.success ? parsed.data.reason : "";
      const db = getDb();
      const row = db.prepare(`SELECT * FROM salary_payments WHERE id = ?`).get(id);
      if (!row) {
        res.status(404).json({ error: "Salary record not found" });
        return;
      }
      const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(Number(row.employee_id));
      const globals = extractGlobalPayrollSettings(getSettingsMap2());
      const snapshotJson = row.policy_snapshot_json && String(row.policy_snapshot_json) !== "{}" ? String(row.policy_snapshot_json) : JSON.stringify(emp ? resolveEmployeePolicy(emp, globals) : globals);
      const actor = req.authUser?.username || "system";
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
        String(row.month_label || ""),
        String(row.month_key || ""),
        JSON.stringify([{ field: "approval_status", label: "Approval Status", previous: String(row.approval_status || "Draft"), next: "Finalized & Locked" }]),
        Number(row.net_salary || 0),
        Number(row.net_salary || 0),
        reason || "Salary finalized and locked (snapshot frozen)",
        actor
      );
      if (req.authUser) writeAuditLog(req.authUser, "FINALIZE", "SalaryPayment", String(id), `Finalized and locked salary #${id} (${String(row.month_label)})`);
      res.json({ salary: db.prepare(`SELECT * FROM salary_payments WHERE id = ?`).get(id) });
    }
  );
  router.post(
    "/salaries/:id/lock",
    requireAnyPermission(["salaries.approve"]),
    (req, res) => {
      const id = parseId3(req.params.id);
      if (!id) {
        res.status(400).json({ error: "Invalid salary ID" });
        return;
      }
      const db = getDb();
      const row = db.prepare(`SELECT * FROM salary_payments WHERE id = ?`).get(id);
      if (!row) {
        res.status(404).json({ error: "Salary record not found" });
        return;
      }
      const actor = req.authUser?.username || "system";
      db.prepare(`UPDATE salary_payments SET is_locked = 1, locked_by = ?, locked_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`).run(actor, id);
      db.prepare(
        `INSERT INTO salary_adjustment_logs (salary_id, employee_id, month_label, month_key, action, changes_json, previous_net_salary, new_net_salary, reason, edited_by, edited_at)
         VALUES (?, ?, ?, ?, 'LOCK', ?, ?, ?, 'Salary locked', ?, datetime('now'))`
      ).run(id, Number(row.employee_id), String(row.month_label || ""), String(row.month_key || ""), JSON.stringify([{ field: "is_locked", label: "Lock State", previous: "Unlocked", next: "Locked" }]), Number(row.net_salary || 0), Number(row.net_salary || 0), actor);
      if (req.authUser) writeAuditLog(req.authUser, "LOCK", "SalaryPayment", String(id), `Locked salary #${id}`);
      res.json({ salary: db.prepare(`SELECT * FROM salary_payments WHERE id = ?`).get(id) });
    }
  );
  router.post(
    "/salaries/:id/unlock",
    requireAnyPermission(["salaries.approve"]),
    (req, res) => {
      const id = parseId3(req.params.id);
      if (!id) {
        res.status(400).json({ error: "Invalid salary ID" });
        return;
      }
      const parsed = salaryWorkflowActionSchema.safeParse(req.body || {});
      const reason = parsed.success ? parsed.data.reason : "";
      const db = getDb();
      const row = db.prepare(`SELECT * FROM salary_payments WHERE id = ?`).get(id);
      if (!row) {
        res.status(404).json({ error: "Salary record not found" });
        return;
      }
      const actor = req.authUser?.username || "system";
      db.prepare(`UPDATE salary_payments SET is_locked = 0, approval_status = 'Draft', updated_at = datetime('now') WHERE id = ?`).run(id);
      db.prepare(
        `INSERT INTO salary_adjustment_logs (salary_id, employee_id, month_label, month_key, action, changes_json, previous_net_salary, new_net_salary, reason, edited_by, edited_at)
         VALUES (?, ?, ?, ?, 'UNLOCK', ?, ?, ?, ?, ?, datetime('now'))`
      ).run(id, Number(row.employee_id), String(row.month_label || ""), String(row.month_key || ""), JSON.stringify([{ field: "is_locked", label: "Lock State", previous: "Locked", next: "Unlocked" }]), Number(row.net_salary || 0), Number(row.net_salary || 0), reason || "Unlocked by administrator", actor);
      if (req.authUser) writeAuditLog(req.authUser, "UNLOCK", "SalaryPayment", String(id), `Unlocked salary #${id} (${reason || "no reason provided"})`);
      res.json({ salary: db.prepare(`SELECT * FROM salary_payments WHERE id = ?`).get(id) });
    }
  );
  router.delete(
    "/salaries/:id",
    requireAnyPermission(["salaries.edit", "salaries.approve"]),
    (req, res) => {
      const id = parseId3(req.params.id);
      if (!id) {
        res.status(400).json({ error: "Invalid salary ID" });
        return;
      }
      const db = getDb();
      const row = db.prepare(`SELECT * FROM salary_payments WHERE id = ?`).get(id);
      if (!row) {
        res.status(404).json({ error: "Salary record not found" });
        return;
      }
      if (Number(row.is_locked || 0) === 1) {
        res.status(409).json({ error: "Cannot delete a locked/finalized salary record. Unlock it first." });
        return;
      }
      withTransaction((tx) => {
        tx.prepare(`UPDATE employee_advances SET deducted_in_salary_id = NULL, status = 'Approved' WHERE deducted_in_salary_id = ?`).run(id);
        tx.prepare(`DELETE FROM salary_payments WHERE id = ?`).run(id);
      });
      if (req.authUser) writeAuditLog(req.authUser, "DELETE", "SalaryPayment", String(id), `Deleted salary #${id} (${String(row.month_label)})`);
      res.json({ ok: true });
    }
  );
}

// src/lib/purchaseMath.ts
function roundMoney(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
}
function calculatePurchaseItemTotal(quantity, unitCost) {
  const safeQty = Number.isFinite(Number(quantity)) ? Math.max(0, Number(quantity)) : 0;
  const safeCost = Number.isFinite(Number(unitCost)) ? Math.max(0, Number(unitCost)) : 0;
  return roundMoney(safeQty * safeCost);
}
function normalizePurchaseItemInputs(items) {
  return items.map((item) => {
    const quantity = Number.isFinite(Number(item.quantity)) ? Math.max(0, Number(item.quantity)) : 0;
    const unit_cost = Number.isFinite(Number(item.unit_cost)) ? Math.max(0, Number(item.unit_cost)) : 0;
    const unit = String(item.unit || "").trim() || "pcs";
    const normalized = {
      item_name: String(item.item_name || "").trim(),
      quantity,
      unit,
      unit_cost,
      line_total: calculatePurchaseItemTotal(quantity, unit_cost)
    };
    if (item.product_id !== void 0 && item.product_id !== null) {
      normalized.product_id = Number(item.product_id);
    }
    if (item.supplier_catalog_id !== void 0 && item.supplier_catalog_id !== null) {
      normalized.supplier_catalog_id = Number(item.supplier_catalog_id);
    }
    return normalized;
  });
}
function calculatePurchaseTotals(items, additionalCharges = 0, discountAmount = 0) {
  const subtotal = roundMoney(
    items.reduce((sum, item) => sum + calculatePurchaseItemTotal(item.quantity, item.unit_cost), 0)
  );
  const totalQuantity = roundMoney(
    items.reduce((sum, item) => {
      const q = Number(item.quantity);
      return sum + (Number.isFinite(q) && q > 0 ? q : 0);
    }, 0)
  );
  const safeCharges = Number.isFinite(Number(additionalCharges)) ? roundMoney(Math.max(0, Number(additionalCharges))) : 0;
  const safeDiscount = Number.isFinite(Number(discountAmount)) ? roundMoney(Math.max(0, Number(discountAmount))) : 0;
  const grandTotal = Math.max(0, roundMoney(subtotal + safeCharges - safeDiscount));
  return {
    subtotal,
    additionalCharges: safeCharges,
    discountAmount: safeDiscount,
    grandTotal,
    totalQuantity
  };
}
function summarizePurchaseItems(items, maxLength = 190) {
  const names = items.map((i) => String(i.item_name || "").trim()).filter(Boolean);
  if (names.length === 0) return "Purchase Items";
  const joined = names.join(", ");
  if (joined.length <= maxLength) return joined;
  const shown = [];
  for (let i = 0; i < names.length; i += 1) {
    const remaining = names.length - (shown.length + 1);
    const suffix = remaining > 0 ? ` (+${remaining} more)` : "";
    const candidate = [...shown, names[i]].join(", ") + suffix;
    if (shown.length > 0 && candidate.length > maxLength) {
      return `${shown.join(", ")} (+${names.length - shown.length} more)`;
    }
    shown.push(names[i]);
  }
  return joined.slice(0, maxLength).trim();
}
function normalizePurchaseItems(purchase) {
  if (Array.isArray(purchase.items) && purchase.items.length > 0) {
    return purchase.items.map((item) => {
      const quantity2 = Number(item.quantity ?? 0);
      const unit_cost2 = Number(item.unit_cost ?? 0);
      const hasLineTotal = item.line_total !== void 0 && Number.isFinite(Number(item.line_total));
      return {
        ...item,
        item_name: String(item.item_name || "").trim() || purchase.item_description,
        quantity: quantity2,
        unit: String(item.unit || "").trim() || "pcs",
        unit_cost: unit_cost2,
        line_total: hasLineTotal ? roundMoney(Number(item.line_total)) : calculatePurchaseItemTotal(quantity2, unit_cost2)
      };
    });
  }
  const quantity = Number(purchase.quantity ?? 1);
  const unit_cost = Number(purchase.unit_cost ?? 0);
  const computedTotal = calculatePurchaseItemTotal(quantity, unit_cost);
  const fallbackTotal = computedTotal > 0 ? computedTotal : roundMoney(Number(purchase.subtotal && purchase.subtotal > 0 ? purchase.subtotal : purchase.total_amount ?? 0));
  return [
    {
      item_name: String(purchase.item_description || "").trim() || "Purchase Item",
      quantity,
      unit: "pcs",
      unit_cost,
      line_total: fallbackTotal
    }
  ];
}

// src/lib/reportFilters.ts
function isValidIsoDate(value) {
  if (!value) return false;
  return /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
}
function roundAmount(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
}
function derivePaymentStatus(totalAmount, paidAmount, recordStatus) {
  if (recordStatus === "Cancelled" || recordStatus === "Void") return "Cancelled";
  const total = Math.max(0, Number(totalAmount) || 0);
  const paid = Math.max(0, Number(paidAmount) || 0);
  if (total <= 9e-3) return "Paid";
  if (paid >= total - 9e-3) return "Paid";
  if (paid <= 9e-3) return "Unpaid";
  return "Partially Paid";
}
function deriveAccountPaymentStatus(totalActivity, openingBalance, totalPaid) {
  const activity = Math.max(0, Number(totalActivity) || 0);
  const opening = Number(openingBalance) || 0;
  const paid = Math.max(0, Number(totalPaid) || 0);
  const pending = roundAmount(opening + activity - paid);
  if (pending <= 9e-3) {
    if (activity > 9e-3 || Math.abs(opening) > 9e-3 || paid > 9e-3) return "Paid";
    return "No Activity";
  }
  if (paid > 9e-3) return "Partially Paid";
  return "Unpaid";
}
function matchesPaymentStatus(actualStatus, filter) {
  const f = (filter || "all").trim();
  if (!f || f.toLowerCase() === "all") return true;
  return actualStatus.toLowerCase() === f.toLowerCase();
}

// src/lib/invoiceFields.ts
var EXCLUDED_ITEM_KEYS = /* @__PURE__ */ new Set([
  "id",
  "job_order_id",
  "invoice_id",
  "product_id",
  "machine_id",
  "customer_id",
  "product_name",
  "quantity",
  "unit",
  "unit_rate",
  "unit_price",
  "line_total",
  "subtotal",
  "tax_amount",
  "discount_amount",
  "total_amount",
  "advance_received",
  "paid_amount",
  "total_paid",
  "remaining_balance",
  "order_number",
  "invoice_number",
  "order_date",
  "due_date",
  "invoice_date",
  "status",
  "priority",
  "payment_status",
  "financials_restricted",
  "assigned_operator",
  "notes",
  "slip_count",
  "items",
  "payments",
  "extra_fields",
  "extra_fields_json",
  "spec_fields",
  "spec_fields_json",
  "created_at",
  "updated_at",
  "custom_width",
  "custom_height",
  "description"
]);
var EXCLUDED_ORDER_EXTRA_KEYS = /* @__PURE__ */ new Set([
  ...EXCLUDED_ITEM_KEYS,
  "colour"
  // mapped only if item has no printing_colours
]);
var ACRONYMS = /* @__PURE__ */ new Set([
  "gsm",
  "uv",
  "cmyk",
  "rgb",
  "pvc",
  "id",
  "sku",
  "po",
  "ntn",
  "dpi",
  "ppi",
  "pdf",
  "qr",
  "led",
  "pet",
  "bopp",
  "hd"
]);
var PREFERRED_ORDER = {
  "product category": 10,
  dimensions: 20,
  "product size": 22,
  size: 24,
  "paper type": 30,
  gsm: 40,
  "paper size": 50,
  "material details": 55,
  "printing colours": 60,
  "printing color": 60,
  colour: 60,
  color: 60,
  "printing sides": 70,
  finishing: 80,
  machine: 90,
  "machine name": 90,
  "special instructions": 100
};
function isExcludedKey(key, excludeSet) {
  const k = key.trim().toLowerCase();
  if (!k) return true;
  if (excludeSet.has(k)) return true;
  if (k.startsWith("customer_")) return true;
  if (k.endsWith("_id") || k.endsWith("_json")) return true;
  if (k.startsWith("is_") || k.startsWith("_")) return true;
  return false;
}
function humanizeFieldKey(key) {
  const normalized = key.trim();
  if (!normalized) return "";
  if (normalized.toLowerCase() === "machine_name") return "Machine";
  return normalized.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[_\s-]+/).filter(Boolean).map((word) => {
    const lower = word.toLowerCase();
    if (ACRONYMS.has(lower)) return lower.toUpperCase();
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  }).join(" ");
}
function stringifyFieldValue(value) {
  if (value === null || value === void 0) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "";
    return String(value);
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) {
    return value.map((entry) => stringifyFieldValue(entry)).filter(Boolean).join(", ");
  }
  if (typeof value === "object") {
    const entries = Object.entries(value).map(([k, v]) => {
      const sv = stringifyFieldValue(v);
      return sv ? `${humanizeFieldKey(k)}: ${sv}` : "";
    }).filter(Boolean);
    return entries.join(", ");
  }
  return "";
}
function parseExtraFieldsArray(raw) {
  let list = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      list = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry;
    const label = stringifyFieldValue(obj.label ?? obj.name ?? obj.key);
    const value = stringifyFieldValue(obj.value);
    if (!label || !value) continue;
    out.push({ label, value, source: "job_order" });
  }
  return out;
}
function parseInvoiceSpecFields(raw) {
  let list = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      list = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry;
    const label = String(obj.label ?? "").trim();
    const value = String(obj.value ?? "").trim();
    if (!label && !value) continue;
    const source = obj.source === "custom" ? "custom" : "job_order";
    out.push({ label, value, source });
  }
  return out;
}
function extractDynamicJobOrderItemFields(item, order) {
  const fields = [];
  const seenLabels = /* @__PURE__ */ new Set();
  const pushUnique = (label, value, source = "job_order") => {
    const cleanLabel = label.trim();
    const cleanValue = value.trim();
    if (!cleanLabel || !cleanValue) return;
    const key = cleanLabel.toLowerCase();
    if (seenLabels.has(key)) return;
    seenLabels.add(key);
    fields.push({ label: cleanLabel, value: cleanValue, source });
  };
  const rawW = stringifyFieldValue(item.custom_width ?? (order ? order.custom_width : ""));
  const rawH = stringifyFieldValue(item.custom_height ?? (order ? order.custom_height : ""));
  if (rawW && rawH) {
    pushUnique("Dimensions", `${rawW} \xD7 ${rawH}`);
  } else if (rawW) {
    pushUnique("Width", rawW);
  } else if (rawH) {
    pushUnique("Height", rawH);
  }
  const dynamicEntries = [];
  for (const [rawKey, rawVal] of Object.entries(item)) {
    if (isExcludedKey(rawKey, EXCLUDED_ITEM_KEYS)) continue;
    const val = stringifyFieldValue(rawVal);
    if (!val) continue;
    const label = humanizeFieldKey(rawKey);
    if (!label) continue;
    dynamicEntries.push({ label, value: val, source: "job_order" });
  }
  dynamicEntries.sort((a, b) => {
    const rankA = PREFERRED_ORDER[a.label.toLowerCase()] ?? 500;
    const rankB = PREFERRED_ORDER[b.label.toLowerCase()] ?? 500;
    if (rankA !== rankB) return rankA - rankB;
    return a.label.localeCompare(b.label);
  });
  for (const entry of dynamicEntries) {
    pushUnique(entry.label, entry.value, "job_order");
  }
  const itemExtras = item.extra_fields !== void 0 ? parseExtraFieldsArray(item.extra_fields) : parseExtraFieldsArray(item.extra_fields_json);
  for (const extra of itemExtras) {
    pushUnique(extra.label, extra.value, "job_order");
  }
  if (order) {
    const itemHasColour = seenLabels.has("printing colours") || seenLabels.has("colour") || seenLabels.has("color");
    if (!itemHasColour) {
      const orderColour = stringifyFieldValue(order.colour);
      if (orderColour) pushUnique("Printing Colours", orderColour, "job_order");
    }
    const orderDynamic = [];
    for (const [rawKey, rawVal] of Object.entries(order)) {
      if (isExcludedKey(rawKey, EXCLUDED_ORDER_EXTRA_KEYS)) continue;
      const val = stringifyFieldValue(rawVal);
      if (!val) continue;
      const label = humanizeFieldKey(rawKey);
      if (!label || seenLabels.has(label.toLowerCase())) continue;
      orderDynamic.push({ label, value: val, source: "job_order" });
    }
    orderDynamic.sort((a, b) => {
      const rankA = PREFERRED_ORDER[a.label.toLowerCase()] ?? 600;
      const rankB = PREFERRED_ORDER[b.label.toLowerCase()] ?? 600;
      if (rankA !== rankB) return rankA - rankB;
      return a.label.localeCompare(b.label);
    });
    for (const entry of orderDynamic) {
      pushUnique(entry.label, entry.value, "job_order");
    }
    const orderExtras = order.extra_fields !== void 0 ? parseExtraFieldsArray(order.extra_fields) : parseExtraFieldsArray(order.extra_fields_json);
    for (const extra of orderExtras) {
      pushUnique(extra.label, extra.value, "job_order");
    }
  }
  return fields;
}
function formatSpecFieldsDescription(fields, fallbackText = "") {
  const valid = fields.map((f) => ({ label: f.label.trim(), value: f.value.trim() })).filter((f) => f.label && f.value);
  if (valid.length === 0) return fallbackText.trim();
  return valid.map((f) => `${f.label}: ${f.value}`).join(" | ");
}

// server/routes.ts
var APP_VERSION = "3.0.0";
function getLanUrls(port) {
  const nets = os.networkInterfaces();
  const urls = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === "IPv4" && !net.internal) {
        urls.push(`http://${net.address}:${port}`);
      }
    }
  }
  return urls;
}
function canViewFinancials(user) {
  if (!user) return false;
  if (user.role_name === "Administrator") return true;
  return user.permissions.includes("invoices.manage") || user.permissions.includes("payments.manage") || user.permissions.includes("reports.view") || user.permissions.includes("expenses.manage");
}
function maskJobOrderFinancials(order) {
  return {
    ...order,
    unit_price: 0,
    subtotal: 0,
    discount_amount: 0,
    total_amount: 0,
    advance_received: 0,
    total_paid: 0,
    remaining_balance: 0,
    financials_restricted: true
  };
}
function getSettingsMap3() {
  const db = getDb();
  const rows = db.prepare(`SELECT setting_key, setting_value FROM company_settings`).all();
  const map = {};
  for (const r of rows) {
    map[String(r.setting_key)] = String(r.setting_value);
  }
  return map;
}
var SEQ_KEY_BY_TABLE = {
  customers: "customer",
  job_orders: "job_order",
  invoices: "invoice",
  payments: "payment",
  expenses: "expense",
  purchases: "purchase",
  suppliers: "supplier",
  employees: "employee",
  machine_slips: "machine_slip",
  ledger_adjustments: "adjustment",
  supplier_payments: "supplier_payment"
};
function nextSequenceForTable(table, column, prefix, _pad = 4, dbOverride) {
  const seqKey = SEQ_KEY_BY_TABLE[table] || table;
  return allocateDocumentNumber(seqKey, table, column, prefix, dbOverride);
}
function nextSupplierProductCode(dbOverride) {
  const db = dbOverride ?? getDb();
  const rows = db.prepare(`SELECT code FROM supplier_catalog_products WHERE code LIKE 'SPR-%'`).all();
  let maxNum = 0;
  for (const r of rows) {
    const m = /^SPR-(\d+)$/i.exec(String(r.code || "").trim());
    if (m) {
      const n = parseInt(m[1], 10);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  const fallback = Number(db.prepare(`SELECT COALESCE(MAX(id), 0) AS m FROM supplier_catalog_products`).get()?.m ?? 0);
  const next = Math.max(maxNum, fallback) + 1;
  return `SPR-${String(next).padStart(3, "0")}`;
}
function handleZodError(res, error) {
  const first = error.issues[0];
  res.status(400).json({
    error: first?.message || "Invalid request data",
    issues: error.issues
  });
}
function parseId4(raw) {
  const str = Array.isArray(raw) ? raw[0] : raw;
  const n = Number(str);
  return Number.isInteger(n) && n > 0 ? n : null;
}
function getMonthLabel(ym) {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const [, m] = ym.split("-");
  const idx = Math.max(0, Math.min(11, parseInt(m, 10) - 1));
  return `${months[idx]} ${ym.slice(2, 4)}`;
}
function buildProductionSlipPayload(db, slipId) {
  const slip = db.prepare(
    `SELECT ms.id, ms.slip_number, ms.job_order_id, ms.machine_id, ms.machine_name,
              ms.operator_name, ms.slip_date, ms.production_notes, ms.reprint_count,
              ms.created_by, ms.created_at,
              jo.order_number, jo.due_date AS delivery_date,
              c.name AS customer_name, c.company_name AS customer_company
       FROM machine_slips ms
       JOIN job_orders jo ON jo.id = ms.job_order_id
       JOIN customers c ON c.id = jo.customer_id
       WHERE ms.id = ?`
  ).get(slipId);
  if (!slip) return null;
  const rawItems = db.prepare(
    `SELECT product_name, quantity, unit, custom_width, custom_height, paper_type, gsm,
              paper_size, printing_colours, printing_sides, finishing, special_instructions
       FROM job_order_items
       WHERE job_order_id = ?
       ORDER BY id ASC`
  ).all(Number(slip.job_order_id));
  const items = rawItems.map((it) => {
    const w = String(it.custom_width || "").trim();
    const h = String(it.custom_height || "").trim();
    const productSize = w && h ? `${w} \xD7 ${h}` : w || h || String(it.paper_size || "Standard");
    return {
      product_name: String(it.product_name),
      quantity: Number(it.quantity),
      unit: String(it.unit || "pcs"),
      product_size: productSize,
      paper_type: String(it.paper_type || ""),
      gsm: String(it.gsm || ""),
      paper_size: String(it.paper_size || ""),
      printing_colours: String(it.printing_colours || ""),
      printing_sides: String(it.printing_sides || ""),
      finishing: String(it.finishing || ""),
      special_instructions: String(it.special_instructions || "")
    };
  });
  return {
    id: Number(slip.id),
    slip_number: String(slip.slip_number),
    job_order_id: Number(slip.job_order_id),
    order_number: String(slip.order_number),
    customer_name: String(slip.customer_name),
    customer_company: String(slip.customer_company || ""),
    machine_id: slip.machine_id ? Number(slip.machine_id) : null,
    machine_name: String(slip.machine_name || ""),
    operator_name: String(slip.operator_name || ""),
    slip_date: String(slip.slip_date),
    delivery_date: String(slip.delivery_date),
    production_notes: String(slip.production_notes || ""),
    reprint_count: Number(slip.reprint_count || 0),
    created_by: String(slip.created_by || "system"),
    created_at: String(slip.created_at),
    items
  };
}
function getCustomerBalanceTotals(db, customerId) {
  const whereCust = customerId ? `WHERE id = ?` : "";
  const whereFk = customerId ? `WHERE customer_id = ?` : "";
  const whereInv = customerId ? `WHERE customer_id = ? AND status NOT IN ('Cancelled', 'Void')` : `WHERE status NOT IN ('Cancelled', 'Void')`;
  const args = customerId ? [customerId] : [];
  const opening = Number(db.prepare(`SELECT COALESCE(SUM(opening_balance), 0) AS s FROM customers ${whereCust}`).get(...args)?.s ?? 0);
  const invoiced = Number(db.prepare(`SELECT COALESCE(SUM(total_amount), 0) AS s FROM invoices ${whereInv}`).get(...args)?.s ?? 0);
  const paid = Number(db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments ${whereFk}`).get(...args)?.s ?? 0);
  const debitAdj = Number(
    db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM ledger_adjustments ${whereFk ? whereFk + " AND type = 'Debit'" : "WHERE type = 'Debit'"}`).get(...args)?.s ?? 0
  );
  const creditAdj = Number(
    db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM ledger_adjustments ${whereFk ? whereFk + " AND type = 'Credit'" : "WHERE type = 'Credit'"}`).get(...args)?.s ?? 0
  );
  return {
    opening,
    invoiced,
    paid,
    debitAdj,
    creditAdj,
    pending: calculatePendingBalance(opening, invoiced, paid, debitAdj, creditAdj)
  };
}
function getActiveInvoiceIdForJobOrder(tx, jobOrderId) {
  const row = tx.prepare(`SELECT id FROM invoices WHERE job_order_id = ? AND status != 'Cancelled' ORDER BY id DESC LIMIT 1`).get(jobOrderId);
  return row ? Number(row.id) : null;
}
function recomputeInvoiceAndJobOrder(tx, invoiceId, jobOrderId) {
  let effectiveJoId = jobOrderId ? Number(jobOrderId) : null;
  if (invoiceId) {
    const inv = tx.prepare(`SELECT id, job_order_id, total_amount, status FROM invoices WHERE id = ?`).get(Number(invoiceId));
    if (inv) {
      if (!effectiveJoId && inv.job_order_id) {
        effectiveJoId = Number(inv.job_order_id);
      }
      const paidRow = effectiveJoId ? tx.prepare(
        `SELECT COALESCE(SUM(amount), 0) AS s FROM payments
               WHERE invoice_id = ? OR (job_order_id = ? AND invoice_id IS NULL)`
      ).get(Number(inv.id), effectiveJoId) : tx.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE invoice_id = ?`).get(Number(inv.id));
      const totalPaid = Math.round(Number(paidRow?.s ?? 0) * 100) / 100;
      const nextStatus = String(inv.status) === "Cancelled" ? "Cancelled" : deriveInvoiceStatus(Number(inv.total_amount ?? 0), totalPaid);
      tx.prepare(
        `UPDATE invoices SET paid_amount = ?, status = ?, updated_at = datetime('now') WHERE id = ?`
      ).run(totalPaid, nextStatus, Number(inv.id));
    }
  }
  if (effectiveJoId) {
    const jo = tx.prepare(`SELECT id, total_amount FROM job_orders WHERE id = ?`).get(effectiveJoId);
    if (jo) {
      const paidRow = tx.prepare(
        `SELECT COALESCE(SUM(amount), 0) AS s FROM payments
           WHERE job_order_id = ?
              OR (invoice_id IS NOT NULL AND invoice_id IN (
                    SELECT id FROM invoices WHERE job_order_id = ? AND status != 'Cancelled'
                  ))`
      ).get(effectiveJoId, effectiveJoId);
      const totalPaid = Math.round(Number(paidRow?.s ?? 0) * 100) / 100;
      const remaining = Math.max(0, Math.round((Number(jo.total_amount ?? 0) - totalPaid) * 100) / 100);
      tx.prepare(`UPDATE job_orders SET remaining_balance = ?, updated_at = datetime('now') WHERE id = ?`).run(
        remaining,
        effectiveJoId
      );
    }
  }
}
function syncJobOrderAdvancePayment(tx, opts) {
  const advance = Math.max(0, Math.round(opts.desiredAdvance * 100) / 100);
  if (opts.onlyIfNoPaymentsExist) {
    const existingCount = Number(
      tx.prepare(`SELECT COUNT(*) AS c FROM payments WHERE job_order_id = ?`).get(opts.jobOrderId)?.c ?? 0
    );
    if (existingCount > 0) return;
  }
  const existingAdv = tx.prepare(`SELECT id, invoice_id, amount, customer_id, payment_date FROM payments WHERE job_order_id = ? AND payment_type = 'Advance' ORDER BY id ASC LIMIT 1`).get(opts.jobOrderId);
  const linkedInvId = opts.invoiceId !== void 0 ? opts.invoiceId : getActiveInvoiceIdForJobOrder(tx, opts.jobOrderId);
  if (advance > 0) {
    if (existingAdv) {
      const nextInvId = existingAdv.invoice_id ? Number(existingAdv.invoice_id) : linkedInvId;
      tx.prepare(
        `UPDATE payments
         SET customer_id = ?, invoice_id = ?, amount = ?, payment_date = ?
         WHERE id = ?`
      ).run(opts.customerId, nextInvId, advance, opts.paymentDate, Number(existingAdv.id));
    } else {
      const settings = getSettingsMap3();
      const receiptNumber = nextSequenceForTable("payments", "receipt_number", settings.prefix_payment || "REC", 4, tx);
      tx.prepare(
        `INSERT INTO payments (receipt_number, customer_id, invoice_id, job_order_id, payment_type, payment_date, amount, method, reference_no, notes)
         VALUES (?, ?, ?, ?, 'Advance', ?, ?, ?, '', ?)`
      ).run(
        receiptNumber,
        opts.customerId,
        linkedInvId,
        opts.jobOrderId,
        opts.paymentDate,
        advance,
        opts.method || "Cash",
        `Advance payment for ${opts.orderNumber}`
      );
    }
  } else if (existingAdv) {
    tx.prepare(`DELETE FROM payments WHERE id = ?`).run(Number(existingAdv.id));
  }
}
function linkJobOrderPaymentsToInvoice(tx, jobOrderId, invoiceId) {
  tx.prepare(`UPDATE payments SET invoice_id = ? WHERE job_order_id = ? AND invoice_id IS NULL`).run(
    invoiceId,
    jobOrderId
  );
}
var MASTER_KEYS = /* @__PURE__ */ new Set([
  "machine_categories",
  "machines",
  "product_categories",
  "products",
  "supplier_categories",
  "supplier_products",
  "paper_types",
  "gsm_options",
  "paper_sizes",
  "printing_colours",
  "finishing_options",
  "units"
]);
function createApiRouter() {
  const router = Router();
  router.get("/health", (_req, res) => {
    try {
      const db = getDb();
      db.prepare("SELECT 1 AS ok").get();
      res.json({
        ok: true,
        db_engine: "SQLite 3 (WAL Mode)",
        db_connected: true,
        app_version: APP_VERSION,
        uptime_seconds: Math.floor(process.uptime()),
        timestamp: (/* @__PURE__ */ new Date()).toISOString()
      });
    } catch {
      res.status(500).json({ ok: false, db_connected: false, error: "Database unavailable" });
    }
  });
  router.get("/auth/status", (_req, res) => {
    const db = getDb();
    const count = Number(db.prepare(`SELECT COUNT(*) AS c FROM users`).get()?.c ?? 0);
    const settings = getSettingsMap3();
    const envAdminConfigured = Boolean(process.env.ADMIN_PASSWORD?.trim());
    res.json({
      setupRequired: count === 0 && !envAdminConfigured,
      hasUsers: count > 0,
      companyName: settings.company_name || "US PRINTINGS",
      tagline: settings.tagline || "Customized Printing Solutions",
      currency: settings.currency || "PKR"
    });
  });
  router.post("/auth/setup", (req, res) => {
    const parsed = setupAdminSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    if (process.env.ADMIN_PASSWORD?.trim()) {
      res.status(403).json({
        error: "An administrator account is already configured via environment secrets (ADMIN_USERNAME / ADMIN_PASSWORD). Please switch to Sign In."
      });
      return;
    }
    try {
      const created = withTransaction((tx) => {
        const count = Number(tx.prepare(`SELECT COUNT(*) AS c FROM users`).get()?.c ?? 0);
        if (count > 0) throw new Error("ALREADY_INITIALIZED");
        const roleRow = tx.prepare(`SELECT id FROM roles WHERE name = 'Administrator'`).get();
        if (!roleRow) throw new Error("MISSING_ROLE");
        const { hash, salt } = hashPassword(parsed.data.password);
        const info = tx.prepare(
          `INSERT INTO users (username, full_name, email, password_hash, password_salt, role_id, is_active, last_login_at)
             VALUES (?, ?, ?, ?, ?, ?, 1, datetime('now'))`
        ).run(parsed.data.username.toLowerCase(), parsed.data.full_name, parsed.data.email, hash, salt, Number(roleRow.id));
        return Number(info.lastInsertRowid);
      });
      const token = createSession(created);
      const user = loadUserWithPermissions(created);
      writeAuditLog({ id: created, username: user?.username || parsed.data.username }, "SETUP_ADMIN", "User", created, "Initial administrator account claimed.");
      res.status(201).json({ token, user });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "ALREADY_INITIALIZED") {
        res.status(403).json({ error: "Administrator account has already been configured. Please sign in." });
        return;
      }
      res.status(500).json({ error: "Failed to initialize administrator account." });
    }
  });
  const loginAttempts = /* @__PURE__ */ new Map();
  const LOGIN_WINDOW_MS = 15 * 60 * 1e3;
  const LOGIN_MAX_ATTEMPTS = 15;
  router.post("/auth/login", (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const attemptKey = `${req.ip || "local"}:${parsed.data.username.toLowerCase()}`;
    const nowMs = Date.now();
    const attempt = loginAttempts.get(attemptKey);
    if (attempt && attempt.resetAt > nowMs && attempt.count >= LOGIN_MAX_ATTEMPTS) {
      const waitMin = Math.max(1, Math.ceil((attempt.resetAt - nowMs) / 6e4));
      res.status(429).json({ error: `Too many failed sign-in attempts. Please wait ${waitMin} minute(s) and try again.` });
      return;
    }
    const db = getDb();
    const row = db.prepare(`SELECT id, username, password_hash, password_salt, is_active FROM users WHERE lower(username) = ?`).get(parsed.data.username.toLowerCase());
    if (!row || !verifyPassword(parsed.data.password, String(row.password_hash), String(row.password_salt))) {
      const nextCount = attempt && attempt.resetAt > nowMs ? attempt.count + 1 : 1;
      loginAttempts.set(attemptKey, { count: nextCount, resetAt: nowMs + LOGIN_WINDOW_MS });
      if (loginAttempts.size > 500) {
        for (const [k, v] of loginAttempts) {
          if (v.resetAt <= nowMs) loginAttempts.delete(k);
        }
      }
      res.status(401).json({ error: "Invalid username or password." });
      return;
    }
    if (Number(row.is_active) !== 1) {
      res.status(403).json({ error: "This user account is deactivated. Contact an administrator." });
      return;
    }
    loginAttempts.delete(attemptKey);
    const userId = Number(row.id);
    db.prepare(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`).run(userId);
    const token = createSession(userId);
    const user = loadUserWithPermissions(userId);
    writeAuditLog({ id: userId, username: String(row.username) }, "LOGIN", "Auth", userId, "User signed into US Printings ERP.");
    res.json({ token, user });
  });
  router.post("/auth/logout", requireAuth, (req, res) => {
    if (req.sessionTokenHash) revokeSession(req.sessionTokenHash);
    if (req.authUser) writeAuditLog(req.authUser, "LOGOUT", "Auth", req.authUser.id, "User signed out.");
    res.json({ ok: true });
  });
  router.get("/auth/me", requireAuth, (req, res) => {
    res.json({ user: req.authUser });
  });
  router.use(requireAuth);
  router.get("/search", (req, res) => {
    const q = String(req.query.q || "").trim().toLowerCase();
    if (!q || q.length < 2) {
      res.json({ results: [] });
      return;
    }
    const db = getDb();
    const like = `%${q}%`;
    const results = [];
    for (const c of db.prepare(
      `SELECT id, customer_code, name, company_name, mobile FROM customers
         WHERE lower(name) LIKE ? OR lower(company_name) LIKE ? OR lower(mobile) LIKE ? OR lower(customer_code) LIKE ?
         LIMIT 5`
    ).all(like, like, like, like)) {
      results.push({
        type: "customer",
        id: Number(c.id),
        ref: String(c.customer_code),
        title: String(c.name),
        subtitle: String(c.company_name || "Individual Account"),
        meta: String(c.mobile),
        customer_id: Number(c.id)
      });
    }
    for (const jo of db.prepare(
      `SELECT jo.id, jo.order_number, jo.product_name, jo.status, jo.customer_id, c.name AS customer_name
         FROM job_orders jo
         JOIN customers c ON c.id = jo.customer_id
         LEFT JOIN job_order_items joi ON joi.job_order_id = jo.id
         WHERE lower(jo.order_number) LIKE ? OR lower(jo.product_name) LIKE ? OR lower(c.name) LIKE ? OR lower(COALESCE(joi.product_name, '')) LIKE ?
         GROUP BY jo.id
         LIMIT 6`
    ).all(like, like, like, like)) {
      results.push({
        type: "job_order",
        id: Number(jo.id),
        ref: String(jo.order_number),
        title: String(jo.product_name),
        subtitle: String(jo.customer_name),
        meta: String(jo.status),
        customer_id: Number(jo.customer_id),
        job_order_id: Number(jo.id)
      });
    }
    const allowFinancials = canViewFinancials(req.authUser);
    if (allowFinancials) {
      for (const inv of db.prepare(
        `SELECT i.id, i.invoice_number, i.status, i.total_amount, i.customer_id, c.name AS customer_name
           FROM invoices i
           JOIN customers c ON c.id = i.customer_id
           LEFT JOIN invoice_items ii ON ii.invoice_id = i.id
           WHERE lower(i.invoice_number) LIKE ? OR lower(c.name) LIKE ? OR lower(COALESCE(ii.product_name, '')) LIKE ?
           GROUP BY i.id
           LIMIT 5`
      ).all(like, like, like)) {
        results.push({
          type: "invoice",
          id: Number(inv.id),
          ref: String(inv.invoice_number),
          title: `Invoice \u2014 ${String(inv.customer_name)}`,
          subtitle: `Total ${Number(inv.total_amount).toLocaleString()}`,
          meta: String(inv.status),
          customer_id: Number(inv.customer_id)
        });
      }
    }
    for (const ms of db.prepare(
      `SELECT ms.id, ms.slip_number, ms.machine_name, ms.job_order_id, jo.order_number, c.name AS customer_name
         FROM machine_slips ms
         JOIN job_orders jo ON jo.id = ms.job_order_id
         JOIN customers c ON c.id = jo.customer_id
         WHERE lower(ms.slip_number) LIKE ? OR lower(ms.machine_name) LIKE ? OR lower(jo.order_number) LIKE ?
         LIMIT 5`
    ).all(like, like, like)) {
      results.push({
        type: "machine_slip",
        id: Number(ms.id),
        ref: String(ms.slip_number),
        title: `Machine Slip \xB7 ${String(ms.order_number)}`,
        subtitle: `${String(ms.customer_name)}`,
        meta: String(ms.machine_name),
        job_order_id: Number(ms.job_order_id)
      });
    }
    if (allowFinancials) {
      for (const pay of db.prepare(
        `SELECT p.id, p.receipt_number, p.amount, p.method, p.customer_id, c.name AS customer_name
           FROM payments p JOIN customers c ON c.id = p.customer_id
           WHERE lower(p.receipt_number) LIKE ? OR lower(p.reference_no) LIKE ? OR lower(c.name) LIKE ?
           LIMIT 5`
      ).all(like, like, like)) {
        results.push({
          type: "payment",
          id: Number(pay.id),
          ref: String(pay.receipt_number),
          title: `Receipt \u2014 ${String(pay.customer_name)}`,
          subtitle: `${String(pay.method)}`,
          meta: Number(pay.amount).toLocaleString(),
          customer_id: Number(pay.customer_id)
        });
      }
    }
    for (const prd of db.prepare(
      `SELECT p.id, p.code, p.name, pc.name AS category_name, p.unit
         FROM products p LEFT JOIN product_categories pc ON pc.id = p.category_id
         WHERE lower(p.name) LIKE ? OR lower(p.code) LIKE ?
         LIMIT 5`
    ).all(like, like)) {
      results.push({
        type: "product",
        id: Number(prd.id),
        ref: String(prd.code),
        title: String(prd.name),
        subtitle: String(prd.category_name || "Uncategorized"),
        meta: String(prd.unit || "pcs")
      });
    }
    res.json({ results });
  });
  router.get("/system/info", requireAnyPermission(["settings.manage", "backups.manage"]), (_req, res) => {
    const db = getDb();
    const tables = [
      "customers",
      "job_orders",
      "job_order_items",
      "machine_slips",
      "invoices",
      "payments",
      "expenses",
      "suppliers",
      "purchases",
      "employees",
      "machines",
      "products",
      "users",
      "audit_logs"
    ];
    const table_counts = {};
    for (const t of tables) {
      table_counts[t] = Number(db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get()?.c ?? 0);
    }
    res.json({
      ok: true,
      db_engine: "SQLite 3 (WAL Mode)",
      db_path: DB_PATH,
      db_connected: true,
      db_size_bytes: getDbFileSize(),
      app_version: APP_VERSION,
      table_counts,
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  });
  router.get("/dashboard", (req, res) => {
    const allowFinancials = canViewFinancials(req.authUser);
    const db = getDb();
    const balanceTotals = getCustomerBalanceTotals(db);
    const totalSales = balanceTotals.invoiced;
    const paymentsReceived = balanceTotals.paid;
    const pendingReceivables = balanceTotals.pending;
    const totalExpenses = Number(
      db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM expenses`).get()?.s ?? 0
    );
    const activeJobOrders = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE status NOT IN ('Delivered', 'Cancelled')`).get()?.c ?? 0
    );
    const totalCustomers = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM customers WHERE is_active = 1`).get()?.c ?? 0
    );
    const latestMonthRow = db.prepare(
      `SELECT MAX(ym) AS max_ym FROM (
           SELECT substr(invoice_date, 1, 7) AS ym FROM invoices
           UNION
           SELECT substr(expense_date, 1, 7) AS ym FROM expenses
           UNION
           SELECT substr(purchase_date, 1, 7) AS ym FROM purchases WHERE status != 'Cancelled'
           UNION
           SELECT substr(payment_date, 1, 7) AS ym FROM payments
         )`
    ).get();
    const anchorYm = String(latestMonthRow?.max_ym || (/* @__PURE__ */ new Date()).toISOString().slice(0, 7));
    const [ay, am] = anchorYm.split("-").map((n) => parseInt(n, 10));
    const monthsList = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(Date.UTC(ay, am - 1 - i, 1));
      monthsList.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
    }
    const salesByMonth = /* @__PURE__ */ new Map();
    for (const r of db.prepare(`SELECT substr(invoice_date, 1, 7) AS ym, SUM(total_amount) AS total FROM invoices WHERE status NOT IN ('Cancelled', 'Void') GROUP BY ym`).all()) salesByMonth.set(String(r.ym), Number(r.total ?? 0));
    const expByMonth = /* @__PURE__ */ new Map();
    for (const r of db.prepare(`SELECT substr(expense_date, 1, 7) AS ym, SUM(amount) AS total FROM expenses GROUP BY ym`).all()) {
      expByMonth.set(String(r.ym), Number(r.total ?? 0));
    }
    const purchasesByMonth = /* @__PURE__ */ new Map();
    for (const r of db.prepare(`SELECT substr(purchase_date, 1, 7) AS ym, SUM(total_amount) AS total FROM purchases WHERE status != 'Cancelled' GROUP BY ym`).all()) {
      purchasesByMonth.set(String(r.ym), Number(r.total ?? 0));
    }
    const payByMonth = /* @__PURE__ */ new Map();
    for (const r of db.prepare(`SELECT substr(payment_date, 1, 7) AS ym, SUM(amount) AS total FROM payments GROUP BY ym`).all()) {
      payByMonth.set(String(r.ym), Number(r.total ?? 0));
    }
    const monthly_overview = monthsList.map((ym) => {
      const sales = salesByMonth.get(ym) ?? 0;
      const expenses = expByMonth.get(ym) ?? 0;
      const purchases = purchasesByMonth.get(ym) ?? 0;
      const payments = payByMonth.get(ym) ?? 0;
      return { month: getMonthLabel(ym), sales, expenses, purchases, payments, profit: calculateProfit(sales, expenses, purchases) };
    });
    const currentMonthSales = salesByMonth.get(anchorYm) ?? 0;
    const currentMonthExpenses = expByMonth.get(anchorYm) ?? 0;
    const currentMonthPurchases = purchasesByMonth.get(anchorYm) ?? 0;
    const monthlyProfit = calculateProfit(currentMonthSales, currentMonthExpenses, currentMonthPurchases);
    const job_status_breakdown = db.prepare(`SELECT status, COUNT(*) AS count, COALESCE(SUM(total_amount), 0) AS amount FROM job_orders GROUP BY status ORDER BY count DESC`).all().map((r) => ({ status: String(r.status), count: Number(r.count), amount: Number(r.amount) }));
    const recent_orders = db.prepare(
      `SELECT jo.*, c.name AS customer_name, c.company_name AS customer_company, m.name AS machine_name
         FROM job_orders jo
         JOIN customers c ON c.id = jo.customer_id
         LEFT JOIN machines m ON m.id = jo.machine_id
         ORDER BY jo.order_date DESC, jo.id DESC
         LIMIT 8`
    ).all();
    const notifications = [];
    for (const u of db.prepare(`SELECT order_number, product_name, due_date, status FROM job_orders WHERE priority = 'Urgent' AND status NOT IN ('Delivered', 'Cancelled') ORDER BY due_date ASC LIMIT 3`).all()) {
      notifications.push({
        id: `urg-${u.order_number}`,
        title: `Urgent Order ${u.order_number}`,
        detail: `${u.product_name} \xB7 ${u.status} \xB7 Due ${u.due_date}`,
        severity: "urgent",
        date: String(u.due_date)
      });
    }
    const unpaidCount = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM invoices WHERE status IN ('Unpaid', 'Partially Paid')`).get()?.c ?? 0
    );
    if (allowFinancials && unpaidCount > 0) {
      notifications.push({
        id: "unpaid-invoices",
        title: `${unpaidCount} Open Invoice${unpaidCount > 1 ? "s" : ""}`,
        detail: `Outstanding receivables across customer ledgers.`,
        severity: "warning",
        date: (/* @__PURE__ */ new Date()).toISOString().slice(0, 10)
      });
    }
    for (const m of db.prepare(`SELECT code, name FROM machines WHERE status = 'Maintenance' LIMIT 2`).all()) {
      notifications.push({
        id: `maint-${m.code}`,
        title: "Machine Maintenance",
        detail: `${m.name} (${m.code}) is marked under maintenance.`,
        severity: "info",
        date: (/* @__PURE__ */ new Date()).toISOString().slice(0, 10)
      });
    }
    res.json({
      financials_restricted: !allowFinancials,
      kpis: {
        total_sales: allowFinancials ? totalSales : 0,
        payments_received: allowFinancials ? paymentsReceived : 0,
        pending_receivables: allowFinancials ? pendingReceivables : 0,
        total_expenses: allowFinancials ? totalExpenses : 0,
        active_job_orders: activeJobOrders,
        total_customers: totalCustomers,
        monthly_profit: allowFinancials ? monthlyProfit : 0,
        current_month_sales: allowFinancials ? currentMonthSales : 0,
        current_month_expenses: allowFinancials ? currentMonthExpenses : 0,
        current_month_purchases: allowFinancials ? currentMonthPurchases : 0
      },
      monthly_overview: allowFinancials ? monthly_overview : monthly_overview.map((m) => ({ ...m, sales: 0, expenses: 0, purchases: 0, payments: 0, profit: 0 })),
      job_status_breakdown: allowFinancials ? job_status_breakdown : job_status_breakdown.map((s) => ({ ...s, amount: 0 })),
      recent_orders: allowFinancials ? recent_orders : recent_orders.map((o) => maskJobOrderFinancials(o)),
      notifications
    });
  });
  router.get("/customers", requirePermission("customers.view"), (req, res) => {
    const db = getDb();
    const search = String(req.query.search || "").trim().toLowerCase();
    const typeFilter = String(req.query.type || "all").trim();
    const statusFilter = String(req.query.status || "all").trim();
    const paymentStatusFilter = String(req.query.payment_status || "all").trim();
    const fromDate = String(req.query.from || "").trim();
    const toDate = String(req.query.to || "").trim();
    const conditions = [];
    const params = [];
    if (search) {
      const like = `%${search}%`;
      conditions.push(`(lower(c.name) LIKE ? OR lower(c.company_name) LIKE ? OR lower(c.mobile) LIKE ? OR lower(c.whatsapp) LIKE ? OR lower(c.email) LIKE ? OR lower(c.customer_code) LIKE ?)`);
      params.push(like, like, like, like, like, like);
    }
    if (typeFilter && typeFilter !== "all") {
      conditions.push(`c.customer_type = ?`);
      params.push(typeFilter);
    }
    if (statusFilter === "active") conditions.push(`c.is_active = 1`);
    else if (statusFilter === "inactive") conditions.push(`c.is_active = 0`);
    if (isValidIsoDate(fromDate)) {
      conditions.push(`c.registration_date >= ?`);
      params.push(fromDate);
    }
    if (isValidIsoDate(toDate)) {
      conditions.push(`c.registration_date <= ?`);
      params.push(toDate);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = db.prepare(
      `SELECT c.*,
                COALESCE((SELECT SUM(i.total_amount) FROM invoices i WHERE i.customer_id = c.id AND i.status NOT IN ('Cancelled', 'Void')), 0) AS total_invoiced,
                COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.customer_id = c.id), 0) AS total_paid,
                COALESCE((SELECT SUM(a.amount) FROM ledger_adjustments a WHERE a.customer_id = c.id AND a.type = 'Debit'), 0) AS total_debit_adj,
                COALESCE((SELECT SUM(a.amount) FROM ledger_adjustments a WHERE a.customer_id = c.id AND a.type = 'Credit'), 0) AS total_credit_adj,
                COALESCE((SELECT COUNT(*) FROM job_orders jo WHERE jo.customer_id = c.id), 0) AS job_order_count
         FROM customers c
         ${where}
         ORDER BY c.id DESC`
    ).all(...params);
    const customers = rows.map((r) => {
      const totalInvoiced = Number(r.total_invoiced ?? 0);
      const totalPaid = Number(r.total_paid ?? 0);
      const debitAdj = Number(r.total_debit_adj ?? 0);
      const creditAdj = Number(r.total_credit_adj ?? 0);
      const pendingBalance = calculatePendingBalance(
        Number(r.opening_balance ?? 0),
        totalInvoiced,
        totalPaid,
        debitAdj,
        creditAdj
      );
      const paymentStatus = deriveAccountPaymentStatus(
        totalInvoiced + debitAdj - creditAdj,
        Number(r.opening_balance ?? 0),
        totalPaid
      );
      return {
        ...r,
        total_invoiced: totalInvoiced,
        total_paid: totalPaid,
        job_order_count: Number(r.job_order_count ?? 0),
        pending_balance: pendingBalance,
        payment_status: paymentStatus
      };
    }).filter((c) => matchesPaymentStatus(c.payment_status, paymentStatusFilter));
    res.json({ customers });
  });
  router.get("/customers/:id/profile", requirePermission("customers.view"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid customer ID" });
      return;
    }
    const db = getDb();
    const customer = db.prepare(`SELECT * FROM customers WHERE id = ?`).get(id);
    if (!customer) {
      res.status(404).json({ error: "Customer not found" });
      return;
    }
    const job_orders = db.prepare(
      `SELECT jo.*, m.name AS machine_name,
                (SELECT COUNT(*) FROM machine_slips ms WHERE ms.job_order_id = jo.id) AS slip_count,
                (SELECT i.id FROM invoices i WHERE i.job_order_id = jo.id AND i.status != 'Cancelled' LIMIT 1) AS invoice_id,
                (SELECT i.invoice_number FROM invoices i WHERE i.job_order_id = jo.id AND i.status != 'Cancelled' LIMIT 1) AS invoice_number
         FROM job_orders jo
         LEFT JOIN machines m ON m.id = jo.machine_id
         WHERE jo.customer_id = ?
         ORDER BY jo.order_date DESC, jo.id DESC`
    ).all(id);
    const invoices = db.prepare(
      `SELECT i.*, jo.order_number,
                (SELECT GROUP_CONCAT(ii.product_name, ', ') FROM invoice_items ii WHERE ii.invoice_id = i.id) AS product_summary
         FROM invoices i
         LEFT JOIN job_orders jo ON jo.id = i.job_order_id
         WHERE i.customer_id = ?
         ORDER BY i.invoice_date DESC, i.id DESC`
    ).all(id);
    const payments = db.prepare(
      `SELECT p.*, i.invoice_number
         FROM payments p
         LEFT JOIN invoices i ON i.id = p.invoice_id
         WHERE p.customer_id = ?
         ORDER BY p.payment_date DESC, p.id DESC`
    ).all(id);
    const adjustments = db.prepare(`SELECT * FROM ledger_adjustments WHERE customer_id = ? ORDER BY adjustment_date DESC, id DESC`).all(id);
    const slipIds = db.prepare(
      `SELECT ms.id FROM machine_slips ms
         JOIN job_orders jo ON jo.id = ms.job_order_id
         WHERE jo.customer_id = ?
         ORDER BY ms.slip_date DESC, ms.id DESC`
    ).all(id);
    const machine_slips = slipIds.map((s) => buildProductionSlipPayload(db, Number(s.id))).filter((s) => s !== null);
    const totals = getCustomerBalanceTotals(db, id);
    const totalSales = job_orders.filter((j) => String(j.status) !== "Cancelled").reduce((acc, j) => acc + Number(j.total_amount ?? 0), 0);
    const activeOrders = job_orders.filter((j) => !["Delivered", "Cancelled"].includes(String(j.status))).length;
    const completedOrders = job_orders.filter((j) => ["Completed", "Delivered"].includes(String(j.status))).length;
    const ledger = buildCustomerLedger(
      totals.opening,
      String(customer.registration_date),
      invoices.map((i) => ({
        id: Number(i.id),
        invoice_number: String(i.invoice_number),
        invoice_date: String(i.invoice_date),
        total_amount: Number(i.total_amount),
        status: String(i.status),
        notes: String(i.notes || "")
      })),
      payments.map((p) => ({
        id: Number(p.id),
        receipt_number: String(p.receipt_number),
        payment_date: String(p.payment_date),
        amount: Number(p.amount),
        method: String(p.method),
        reference_no: String(p.reference_no || "")
      })),
      adjustments.map((a) => ({
        id: Number(a.id),
        adjustment_number: String(a.adjustment_number),
        adjustment_date: String(a.adjustment_date),
        type: String(a.type),
        amount: Number(a.amount),
        reason: String(a.reason || "")
      })),
      job_orders.map((jo) => ({
        id: Number(jo.id),
        order_number: String(jo.order_number),
        order_date: String(jo.order_date),
        product_name: String(jo.product_name),
        total_amount: Number(jo.total_amount),
        status: String(jo.status)
      }))
    );
    const monthlyMap = /* @__PURE__ */ new Map();
    for (const inv of invoices) {
      if (String(inv.status) === "Cancelled") continue;
      const ym = String(inv.invoice_date).slice(0, 7);
      const cur = monthlyMap.get(ym) || { sales: 0, payments: 0 };
      cur.sales += Number(inv.total_amount ?? 0);
      monthlyMap.set(ym, cur);
    }
    for (const pay of payments) {
      const ym = String(pay.payment_date).slice(0, 7);
      const cur = monthlyMap.get(ym) || { sales: 0, payments: 0 };
      cur.payments += Number(pay.amount ?? 0);
      monthlyMap.set(ym, cur);
    }
    const monthly_sales = Array.from(monthlyMap.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([ym, vals]) => ({ month: getMonthLabel(ym), sales: vals.sales, payments: vals.payments }));
    res.json({
      customer: {
        ...customer,
        total_invoiced: totals.invoiced,
        total_paid: totals.paid,
        pending_balance: totals.pending,
        job_order_count: job_orders.length
      },
      summary: {
        opening_balance: totals.opening,
        total_sales: totalSales,
        total_invoiced: totals.invoiced,
        total_payments: totals.paid,
        total_debit_adjustments: totals.debitAdj,
        total_credit_adjustments: totals.creditAdj,
        pending_balance: totals.pending,
        active_orders: activeOrders,
        completed_orders: completedOrders
      },
      job_orders,
      invoices,
      payments,
      machine_slips,
      adjustments,
      ledger,
      monthly_sales
    });
  });
  router.post("/customers/:id/adjustments", requirePermission("payments.manage"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid customer ID" });
      return;
    }
    const parsed = ledgerAdjustmentSchema.safeParse({ ...req.body, customer_id: id });
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const created = withTransaction((tx) => {
        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(id);
        if (!cust) throw new Error("NOT_FOUND");
        const settings = getSettingsMap3();
        const adjNo = nextSequenceForTable("ledger_adjustments", "adjustment_number", settings.prefix_adjustment || "ADJ", 4, tx);
        const info = tx.prepare(
          `INSERT INTO ledger_adjustments (adjustment_number, customer_id, adjustment_date, type, amount, reason, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(adjNo, id, parsed.data.adjustment_date, parsed.data.type, parsed.data.amount, parsed.data.reason, req.authUser?.username || "system");
        return { id: Number(info.lastInsertRowid), adjNo, name: String(cust.name) };
      });
      if (req.authUser) {
        writeAuditLog(req.authUser, "ADJUSTMENT", "Customer", created.adjNo, `${parsed.data.type} adjustment of ${parsed.data.amount} for ${created.name}: ${parsed.data.reason}`);
      }
      res.status(201).json({ adjustment: getDb().prepare(`SELECT * FROM ledger_adjustments WHERE id = ?`).get(created.id) });
    } catch (err) {
      if (err instanceof Error && err.message === "NOT_FOUND") {
        res.status(404).json({ error: "Customer not found" });
        return;
      }
      res.status(500).json({ error: "Failed to post ledger adjustment" });
    }
  });
  router.post("/customers", requirePermission("customers.manage"), (req, res) => {
    const parsed = customerSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const settings = getSettingsMap3();
    const regDate = parsed.data.registration_date || (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
    const { created, code } = withTransaction((tx) => {
      const nextCode = nextSequenceForTable("customers", "customer_code", settings.prefix_customer || "CUST", 4, tx);
      const info = tx.prepare(
        `INSERT INTO customers (
             customer_code, name, company_name, mobile, whatsapp, email, address,
             customer_type, opening_balance, notes, registration_date, is_active
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        nextCode,
        parsed.data.name,
        parsed.data.company_name,
        parsed.data.mobile,
        parsed.data.whatsapp || parsed.data.mobile,
        parsed.data.email || "",
        parsed.data.address,
        parsed.data.customer_type || "Commercial",
        parsed.data.opening_balance,
        parsed.data.notes,
        regDate,
        parsed.data.is_active
      );
      return {
        code: nextCode,
        created: tx.prepare(`SELECT * FROM customers WHERE id = ?`).get(Number(info.lastInsertRowid))
      };
    });
    if (req.authUser) writeAuditLog(req.authUser, "CREATE", "Customer", code, `Added customer ${parsed.data.name}`);
    res.status(201).json({ customer: created });
  });
  router.put("/customers/:id", requirePermission("customers.manage"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid customer ID" });
      return;
    }
    const parsed = customerSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const existing = db.prepare(`SELECT * FROM customers WHERE id = ?`).get(id);
    if (!existing) {
      res.status(404).json({ error: "Customer not found" });
      return;
    }
    const nextCustomerType = parsed.data.customer_type !== void 0 ? parsed.data.customer_type : String(existing.customer_type || "Commercial");
    const nextEmail = parsed.data.email !== void 0 ? parsed.data.email : String(existing.email || "");
    db.prepare(
      `UPDATE customers
       SET name = ?, company_name = ?, mobile = ?, whatsapp = ?, email = ?, address = ?,
           customer_type = ?, opening_balance = ?, notes = ?, registration_date = ?,
           is_active = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      parsed.data.name,
      parsed.data.company_name,
      parsed.data.mobile,
      parsed.data.whatsapp,
      nextEmail,
      parsed.data.address,
      nextCustomerType,
      parsed.data.opening_balance,
      parsed.data.notes,
      parsed.data.registration_date || String(existing.registration_date),
      parsed.data.is_active,
      id
    );
    if (req.authUser) writeAuditLog(req.authUser, "UPDATE", "Customer", String(existing.customer_code), `Updated customer ${parsed.data.name}`);
    res.json({ customer: db.prepare(`SELECT * FROM customers WHERE id = ?`).get(id) });
  });
  router.delete("/customers/:id", requirePermission("customers.delete"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid customer ID" });
      return;
    }
    const db = getDb();
    const existing = db.prepare(`SELECT * FROM customers WHERE id = ?`).get(id);
    if (!existing) {
      res.status(404).json({ error: "Customer not found" });
      return;
    }
    const jobOrders = Number(db.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE customer_id = ?`).get(id)?.c ?? 0);
    const invoices = Number(db.prepare(`SELECT COUNT(*) AS c FROM invoices WHERE customer_id = ?`).get(id)?.c ?? 0);
    const payments = Number(db.prepare(`SELECT COUNT(*) AS c FROM payments WHERE customer_id = ?`).get(id)?.c ?? 0);
    const adjustments = Number(db.prepare(`SELECT COUNT(*) AS c FROM ledger_adjustments WHERE customer_id = ?`).get(id)?.c ?? 0);
    const check = canSafelyDeleteCustomer({ jobOrders, invoices, payments });
    if (!check.allowed || adjustments > 0) {
      res.status(409).json({
        error: !check.allowed ? check.reason : "Cannot delete customer with recorded ledger adjustments. Deactivate the account instead.",
        linked: { jobOrders, invoices, payments, adjustments }
      });
      return;
    }
    db.prepare(`DELETE FROM customers WHERE id = ?`).run(id);
    if (req.authUser) writeAuditLog(req.authUser, "DELETE", "Customer", String(existing.customer_code), `Deleted customer ${existing.name}`);
    res.json({ ok: true });
  });
  const RESERVED_PREDEFINED_PRODUCTION_LABELS = /* @__PURE__ */ new Set([
    ...PREDEFINED_PRODUCTION_FIELD_NAMES.map((s) => s.toLowerCase()),
    "custom width",
    "custom height",
    "paper type",
    "paper gsm",
    "paper size",
    "printing colours",
    "printing sides",
    "machine",
    "finishing",
    "special instructions"
  ]);
  function mapCustomProductionFieldRow(row) {
    let options = [];
    try {
      const parsed = JSON.parse(String(row.options_json || "[]"));
      if (Array.isArray(parsed)) {
        options = parsed.map((o) => String(o)).filter((o) => o.trim().length > 0);
      }
    } catch {
      options = [];
    }
    return {
      id: Number(row.id),
      label: String(row.label),
      field_type: String(row.field_type || "text"),
      placeholder: String(row.placeholder || ""),
      options,
      created_at: String(row.created_at || ""),
      updated_at: String(row.updated_at || "")
    };
  }
  router.get("/production-fields", (_req, res) => {
    const db = getDb();
    const rows = db.prepare(`SELECT * FROM custom_production_fields ORDER BY label COLLATE NOCASE ASC`).all();
    res.json({ fields: rows.map(mapCustomProductionFieldRow) });
  });
  router.post(
    "/production-fields",
    requireAnyPermission(["orders.manage", "settings.manage"]),
    (req, res) => {
      const parsed = customProductionFieldSchema.safeParse(req.body);
      if (!parsed.success) {
        handleZodError(res, parsed.error);
        return;
      }
      const d = parsed.data;
      if (RESERVED_PREDEFINED_PRODUCTION_LABELS.has(d.label.toLowerCase())) {
        res.status(409).json({ error: "A predefined field with this name already exists." });
        return;
      }
      const seenOpts = /* @__PURE__ */ new Set();
      const cleanOptions = d.field_type === "dropdown" ? (d.options || []).filter((o) => {
        const key = o.toLowerCase();
        if (seenOpts.has(key)) return false;
        seenOpts.add(key);
        return true;
      }) : [];
      if (d.field_type === "dropdown" && cleanOptions.length === 0) {
        res.status(400).json({ error: "Please add at least one option for a Dropdown field." });
        return;
      }
      const db = getDb();
      try {
        const info = db.prepare(
          `INSERT INTO custom_production_fields (label, field_type, placeholder, options_json)
             VALUES (?, ?, ?, ?)`
        ).run(d.label, d.field_type, d.placeholder || "", JSON.stringify(cleanOptions));
        const row = db.prepare(`SELECT * FROM custom_production_fields WHERE id = ?`).get(Number(info.lastInsertRowid));
        if (req.authUser) {
          writeAuditLog(req.authUser, "CREATE", "custom_production_field", String(info.lastInsertRowid), `Created custom field "${d.label}" (${d.field_type})`);
        }
        res.status(201).json({ field: mapCustomProductionFieldRow(row) });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "";
        if (msg.includes("UNIQUE")) {
          res.status(409).json({ error: "A custom field with this name already exists." });
          return;
        }
        res.status(500).json({ error: "Failed to create custom field." });
      }
    }
  );
  router.put(
    "/production-fields/:id",
    requireAnyPermission(["orders.manage", "settings.manage"]),
    (req, res) => {
      const id = parseId4(req.params.id);
      if (!id) {
        res.status(400).json({ error: "Invalid field ID." });
        return;
      }
      const parsed = customProductionFieldSchema.safeParse(req.body);
      if (!parsed.success) {
        handleZodError(res, parsed.error);
        return;
      }
      const d = parsed.data;
      if (RESERVED_PREDEFINED_PRODUCTION_LABELS.has(d.label.toLowerCase())) {
        res.status(409).json({ error: "A predefined field with this name already exists." });
        return;
      }
      const seenOpts = /* @__PURE__ */ new Set();
      const cleanOptions = d.field_type === "dropdown" ? (d.options || []).filter((o) => {
        const key = o.toLowerCase();
        if (seenOpts.has(key)) return false;
        seenOpts.add(key);
        return true;
      }) : [];
      if (d.field_type === "dropdown" && cleanOptions.length === 0) {
        res.status(400).json({ error: "Please add at least one option for a Dropdown field." });
        return;
      }
      const db = getDb();
      const existing = db.prepare(`SELECT * FROM custom_production_fields WHERE id = ?`).get(id);
      if (!existing) {
        res.status(404).json({ error: "Custom field not found." });
        return;
      }
      try {
        db.prepare(
          `UPDATE custom_production_fields
           SET label = ?, field_type = ?, placeholder = ?, options_json = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(d.label, d.field_type, d.placeholder || "", JSON.stringify(cleanOptions), id);
        const row = db.prepare(`SELECT * FROM custom_production_fields WHERE id = ?`).get(id);
        if (req.authUser) {
          writeAuditLog(req.authUser, "UPDATE", "custom_production_field", String(id), `Updated custom field "${d.label}" (${d.field_type})`);
        }
        res.json({ field: mapCustomProductionFieldRow(row) });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "";
        if (msg.includes("UNIQUE")) {
          res.status(409).json({ error: "A custom field with this name already exists." });
          return;
        }
        res.status(500).json({ error: "Failed to update custom field." });
      }
    }
  );
  router.delete(
    "/production-fields/:id",
    requireAnyPermission(["orders.manage", "settings.manage"]),
    (req, res) => {
      const id = parseId4(req.params.id);
      if (!id) {
        res.status(400).json({ error: "Invalid field ID." });
        return;
      }
      const db = getDb();
      const existing = db.prepare(`SELECT id, label FROM custom_production_fields WHERE id = ?`).get(id);
      if (!existing) {
        res.status(404).json({ error: "Custom field not found." });
        return;
      }
      db.prepare(`DELETE FROM custom_production_fields WHERE id = ?`).run(id);
      if (req.authUser) {
        writeAuditLog(req.authUser, "DELETE", "custom_production_field", String(id), `Removed custom field "${existing.label}" from library (saved job order values preserved)`);
      }
      res.json({ ok: true });
    }
  );
  router.get("/job-orders", (req, res) => {
    const db = getDb();
    const search = String(req.query.search || "").trim().toLowerCase();
    const status = String(req.query.status || "all").trim();
    const machineId = String(req.query.machine_id || "").trim();
    const paymentStatusFilter = String(req.query.payment_status || "all").trim();
    const fromDate = String(req.query.from || "").trim();
    const toDate = String(req.query.to || "").trim();
    const conditions = [];
    const params = [];
    if (search) {
      const like = `%${search}%`;
      conditions.push(`(lower(jo.order_number) LIKE ? OR lower(jo.product_name) LIKE ? OR lower(c.name) LIKE ? OR lower(c.company_name) LIKE ? OR EXISTS (SELECT 1 FROM job_order_items joi WHERE joi.job_order_id = jo.id AND lower(joi.product_name) LIKE ?))`);
      params.push(like, like, like, like, like);
    }
    if (status && status !== "all") {
      conditions.push(`jo.status = ?`);
      params.push(status);
    }
    if (machineId && Number.isInteger(Number(machineId))) {
      conditions.push(`jo.machine_id = ?`);
      params.push(Number(machineId));
    }
    if (isValidIsoDate(fromDate)) {
      conditions.push(`jo.order_date >= ?`);
      params.push(fromDate);
    }
    if (isValidIsoDate(toDate)) {
      conditions.push(`jo.order_date <= ?`);
      params.push(toDate);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = db.prepare(
      `SELECT jo.*, c.name AS customer_name, c.company_name AS customer_company, c.mobile AS customer_mobile,
                m.name AS machine_name,
                (SELECT COUNT(*) FROM machine_slips ms WHERE ms.job_order_id = jo.id) AS slip_count,
                (SELECT i.id FROM invoices i WHERE i.job_order_id = jo.id AND i.status != 'Cancelled' LIMIT 1) AS invoice_id,
                (SELECT i.invoice_number FROM invoices i WHERE i.job_order_id = jo.id AND i.status != 'Cancelled' LIMIT 1) AS invoice_number,
                COALESCE((SELECT SUM(p.amount) FROM payments p
                          WHERE p.job_order_id = jo.id
                             OR (p.invoice_id IS NOT NULL AND p.invoice_id IN (
                                   SELECT i2.id FROM invoices i2 WHERE i2.job_order_id = jo.id AND i2.status != 'Cancelled'
                                 ))), jo.advance_received) AS total_paid
         FROM job_orders jo
         JOIN customers c ON c.id = jo.customer_id
         LEFT JOIN machines m ON m.id = jo.machine_id
         ${where}
         ORDER BY jo.order_date DESC, jo.id DESC`
    ).all(...params);
    const allowFinance = canViewFinancials(req.authUser);
    const enriched = rows.map((r) => {
      const totalPaid = roundMoney(Number(r.total_paid ?? 0));
      const paymentStatus = derivePaymentStatus(
        Number(r.total_amount ?? 0),
        totalPaid,
        String(r.status ?? "")
      );
      return {
        ...r,
        total_paid: totalPaid,
        payment_status: paymentStatus
      };
    }).filter((r) => !allowFinance || matchesPaymentStatus(r.payment_status, paymentStatusFilter));
    res.json({
      job_orders: allowFinance ? enriched : enriched.map((r) => maskJobOrderFinancials(r))
    });
  });
  router.get("/job-orders/:id", (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid job order ID" });
      return;
    }
    const db = getDb();
    const order = db.prepare(
      `SELECT jo.*, c.name AS customer_name, c.company_name AS customer_company, c.mobile AS customer_mobile, c.address AS customer_address,
                m.name AS machine_name,
                (SELECT i.id FROM invoices i WHERE i.job_order_id = jo.id AND i.status != 'Cancelled' LIMIT 1) AS invoice_id,
                (SELECT i.invoice_number FROM invoices i WHERE i.job_order_id = jo.id AND i.status != 'Cancelled' LIMIT 1) AS invoice_number,
                COALESCE((SELECT SUM(p.amount) FROM payments p
                          WHERE p.job_order_id = jo.id
                             OR (p.invoice_id IS NOT NULL AND p.invoice_id IN (
                                   SELECT i2.id FROM invoices i2 WHERE i2.job_order_id = jo.id AND i2.status != 'Cancelled'
                                 ))), jo.advance_received) AS total_paid
         FROM job_orders jo
         JOIN customers c ON c.id = jo.customer_id
         LEFT JOIN machines m ON m.id = jo.machine_id
         WHERE jo.id = ?`
    ).get(id);
    if (!order) {
      res.status(404).json({ error: "Job order not found" });
      return;
    }
    const rawItems = db.prepare(`SELECT * FROM job_order_items WHERE job_order_id = ? ORDER BY id ASC`).all(id);
    const items = rawItems.map((it) => {
      let extra_fields = [];
      try {
        const parsed = JSON.parse(String(it.extra_fields_json || "[]"));
        if (Array.isArray(parsed)) {
          extra_fields = parsed.filter((x) => Boolean(x && typeof x.label === "string")).map((x) => ({ label: String(x.label), value: String(x.value ?? "") }));
        }
      } catch {
        extra_fields = [];
      }
      return { ...it, extra_fields };
    });
    const history = db.prepare(`SELECT * FROM production_history WHERE job_order_id = ? ORDER BY id DESC`).all(id);
    const slipIds = db.prepare(`SELECT id FROM machine_slips WHERE job_order_id = ? ORDER BY id DESC`).all(id);
    const slips = slipIds.map((s) => buildProductionSlipPayload(db, Number(s.id))).filter((s) => s !== null);
    const allowFinance = canViewFinancials(req.authUser);
    const payments = allowFinance ? db.prepare(
      `SELECT p.*, i.invoice_number, jo.order_number
             FROM payments p
             LEFT JOIN invoices i ON i.id = p.invoice_id
             LEFT JOIN job_orders jo ON jo.id = p.job_order_id
             WHERE p.job_order_id = ?
                OR (p.invoice_id IS NOT NULL AND p.invoice_id IN (
                      SELECT i2.id FROM invoices i2 WHERE i2.job_order_id = ? AND i2.status != 'Cancelled'
                    ))
             ORDER BY p.payment_date ASC, p.id ASC`
    ).all(id, id) : [];
    const safeItems = allowFinance ? items : items.map((it) => ({ ...it, unit_rate: 0, line_total: 0 }));
    const safeOrder = allowFinance ? {
      ...order,
      total_paid: Math.round(Number(order.total_paid ?? 0) * 100) / 100,
      items: safeItems,
      payments
    } : { ...maskJobOrderFinancials(order), items: safeItems };
    res.json({ job_order: safeOrder, items: safeItems, history, slips, payments });
  });
  router.post("/job-orders", requirePermission("orders.manage"), (req, res) => {
    const parsed = jobOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const data = parsed.data;
    const itemsInput = data.items && data.items.length > 0 ? data.items : data.product_name ? [{
      product_id: data.product_id ?? null,
      product_category: data.product_category || "",
      product_name: data.product_name,
      quantity: data.quantity || 1,
      custom_width: data.custom_width || "",
      custom_height: data.custom_height || "",
      unit: data.unit || "pcs",
      paper_type: data.paper_type || "",
      gsm: data.gsm || "",
      paper_size: data.paper_size || "",
      printing_colours: data.colour || "",
      printing_sides: data.printing_sides || "Double Side",
      machine_id: data.machine_id ?? null,
      finishing: data.finishing || "",
      special_instructions: data.notes || "",
      extra_fields: [],
      unit_rate: data.unit_price || 0
    }] : [];
    if (itemsInput.length === 0) {
      res.status(400).json({ error: "Please add at least one product item to this job order." });
      return;
    }
    try {
      const createdId = withTransaction((tx) => {
        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(data.customer_id);
        if (!cust) throw new Error("CUSTOMER_NOT_FOUND");
        const settings = getSettingsMap3();
        const orderNumber = nextSequenceForTable("job_orders", "order_number", settings.prefix_job_order || "JO", 4, tx);
        const fin = calculateOrderFinancials(itemsInput, data.discount_amount, data.advance_received);
        const first = itemsInput[0];
        const summaryProduct = itemsInput.length > 1 ? `${first.product_name} (+${itemsInput.length - 1} more)` : first.product_name;
        const totalQty = itemsInput.reduce((s, it) => s + it.quantity, 0);
        let machineName = "";
        if (first.machine_id) {
          const m = tx.prepare(`SELECT name FROM machines WHERE id = ?`).get(first.machine_id);
          machineName = m ? String(m.name) : "";
        }
        const info = tx.prepare(
          `INSERT INTO job_orders (
               order_number, customer_id, product_id, product_category, product_name,
               paper_type, gsm, paper_size, colour, printing_sides, custom_width, custom_height,
               unit, finishing, quantity, unit_price, subtotal, discount_amount, total_amount,
               advance_received, remaining_balance, machine_id, status, priority, order_date, due_date, notes
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          orderNumber,
          data.customer_id,
          first.product_id ?? null,
          first.product_category,
          summaryProduct,
          first.paper_type,
          first.gsm,
          first.paper_size,
          first.printing_colours,
          first.printing_sides,
          first.custom_width,
          first.custom_height,
          first.unit,
          first.finishing,
          totalQty,
          first.unit_rate,
          fin.subtotal,
          fin.discount,
          fin.total,
          fin.advance,
          fin.remaining,
          first.machine_id ?? null,
          data.status,
          data.priority,
          data.order_date,
          data.due_date,
          data.notes
        );
        const jobOrderId = Number(info.lastInsertRowid);
        const insItem = tx.prepare(`
          INSERT INTO job_order_items (
            job_order_id, product_id, product_category, product_name, quantity, custom_width, custom_height,
            unit, paper_type, gsm, paper_size, printing_colours, printing_sides, machine_id, machine_name,
            finishing, special_instructions, unit_rate, line_total, extra_fields_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const it of itemsInput) {
          let mName = "";
          if (it.machine_id) {
            const m = tx.prepare(`SELECT name FROM machines WHERE id = ?`).get(it.machine_id);
            mName = m ? String(m.name) : "";
          }
          const seenLabels = /* @__PURE__ */ new Set();
          const dedupedExtra = (it.extra_fields || []).filter((f) => {
            if (seenLabels.has(f.label)) return false;
            seenLabels.add(f.label);
            return true;
          });
          insItem.run(
            jobOrderId,
            it.product_id ?? null,
            it.product_category,
            it.product_name,
            it.quantity,
            it.custom_width,
            it.custom_height,
            it.unit,
            it.paper_type,
            it.gsm,
            it.paper_size,
            it.printing_colours,
            it.printing_sides,
            it.machine_id ?? null,
            mName,
            it.finishing,
            it.special_instructions,
            it.unit_rate,
            calculateJobOrderTotal(it.quantity, it.unit_rate),
            JSON.stringify(dedupedExtra)
          );
        }
        if (fin.advance > 0) {
          syncJobOrderAdvancePayment(tx, {
            jobOrderId,
            orderNumber,
            customerId: data.customer_id,
            desiredAdvance: fin.advance,
            paymentDate: data.order_date,
            method: data.advance_method || "Cash",
            invoiceId: null
          });
          recomputeInvoiceAndJobOrder(tx, null, jobOrderId);
        }
        tx.prepare(
          `INSERT INTO production_history (job_order_id, previous_status, new_status, machine_id, machine_name, changed_by, notes)
           VALUES (?, '', ?, ?, ?, ?, ?)`
        ).run(jobOrderId, data.status, first.machine_id ?? null, machineName, req.authUser?.username || "system", "Job order created");
        if (req.authUser) {
          writeAuditLog(req.authUser, "CREATE", "JobOrder", orderNumber, `Created order for ${cust.name} (${itemsInput.length} item(s), total ${fin.total})`);
        }
        return jobOrderId;
      });
      const created = getDb().prepare(
        `SELECT jo.*, c.name AS customer_name, c.company_name AS customer_company, m.name AS machine_name
           FROM job_orders jo JOIN customers c ON c.id = jo.customer_id LEFT JOIN machines m ON m.id = jo.machine_id WHERE jo.id = ?`
      ).get(createdId);
      res.status(201).json({ job_order: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "CUSTOMER_NOT_FOUND") {
        res.status(404).json({ error: "Selected customer does not exist" });
        return;
      }
      if (msg.includes("FOREIGN KEY")) {
        res.status(400).json({ error: "One or more referenced products or machines do not exist." });
        return;
      }
      res.status(500).json({ error: "Failed to create job order" });
    }
  });
  router.put("/job-orders/:id", requirePermission("orders.manage"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid order ID" });
      return;
    }
    const parsed = jobOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const data = parsed.data;
    if (!data.items || data.items.length === 0) {
      res.status(400).json({ error: "Provide at least one product item." });
      return;
    }
    try {
      withTransaction((tx) => {
        const existing = tx.prepare(`SELECT order_number, status FROM job_orders WHERE id = ?`).get(id);
        if (!existing) throw new Error("NOT_FOUND");
        const cust = tx.prepare(`SELECT id FROM customers WHERE id = ?`).get(data.customer_id);
        if (!cust) throw new Error("CUSTOMER_NOT_FOUND");
        const fin = calculateOrderFinancials(data.items, data.discount_amount, data.advance_received);
        const first = data.items[0];
        const summaryProduct = data.items.length > 1 ? `${first.product_name} (+${data.items.length - 1} more)` : first.product_name;
        const totalQty = data.items.reduce((s, it) => s + it.quantity, 0);
        tx.prepare(
          `UPDATE job_orders
           SET customer_id = ?, product_id = ?, product_category = ?, product_name = ?,
               paper_type = ?, gsm = ?, paper_size = ?, colour = ?, printing_sides = ?,
               custom_width = ?, custom_height = ?, unit = ?, finishing = ?, quantity = ?,
               unit_price = ?, subtotal = ?, discount_amount = ?, total_amount = ?,
               advance_received = ?, remaining_balance = ?, machine_id = ?, status = ?,
               priority = ?, order_date = ?, due_date = ?, notes = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(
          data.customer_id,
          first.product_id ?? null,
          first.product_category,
          summaryProduct,
          first.paper_type,
          first.gsm,
          first.paper_size,
          first.printing_colours,
          first.printing_sides,
          first.custom_width,
          first.custom_height,
          first.unit,
          first.finishing,
          totalQty,
          first.unit_rate,
          fin.subtotal,
          fin.discount,
          fin.total,
          fin.advance,
          fin.remaining,
          first.machine_id ?? null,
          data.status,
          data.priority,
          data.order_date,
          data.due_date,
          data.notes,
          id
        );
        tx.prepare(`DELETE FROM job_order_items WHERE job_order_id = ?`).run(id);
        const insItem = tx.prepare(`
          INSERT INTO job_order_items (
            job_order_id, product_id, product_category, product_name, quantity, custom_width, custom_height,
            unit, paper_type, gsm, paper_size, printing_colours, printing_sides, machine_id, machine_name,
            finishing, special_instructions, unit_rate, line_total, extra_fields_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const it of data.items) {
          let mName = "";
          if (it.machine_id) {
            const m = tx.prepare(`SELECT name FROM machines WHERE id = ?`).get(it.machine_id);
            mName = m ? String(m.name) : "";
          }
          const seenLabels = /* @__PURE__ */ new Set();
          const dedupedExtra = (it.extra_fields || []).filter((f) => {
            if (seenLabels.has(f.label)) return false;
            seenLabels.add(f.label);
            return true;
          });
          insItem.run(
            id,
            it.product_id ?? null,
            it.product_category,
            it.product_name,
            it.quantity,
            it.custom_width,
            it.custom_height,
            it.unit,
            it.paper_type,
            it.gsm,
            it.paper_size,
            it.printing_colours,
            it.printing_sides,
            it.machine_id ?? null,
            mName,
            it.finishing,
            it.special_instructions,
            it.unit_rate,
            calculateJobOrderTotal(it.quantity, it.unit_rate),
            JSON.stringify(dedupedExtra)
          );
        }
        const activeInvId = getActiveInvoiceIdForJobOrder(tx, id);
        syncJobOrderAdvancePayment(tx, {
          jobOrderId: id,
          orderNumber: String(existing.order_number),
          customerId: data.customer_id,
          desiredAdvance: fin.advance,
          paymentDate: data.order_date,
          method: data.advance_method || "Cash",
          invoiceId: activeInvId
        });
        recomputeInvoiceAndJobOrder(tx, activeInvId, id);
        if (String(existing.status) !== data.status) {
          tx.prepare(
            `INSERT INTO production_history (job_order_id, previous_status, new_status, changed_by, notes)
             VALUES (?, ?, ?, ?, ?)`
          ).run(id, String(existing.status), data.status, req.authUser?.username || "system", "Order updated");
        }
        if (req.authUser) writeAuditLog(req.authUser, "UPDATE", "JobOrder", String(existing.order_number), `Updated job order details (${data.items.length} item(s))`);
      });
      res.json({ ok: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "NOT_FOUND") {
        res.status(404).json({ error: "Job order not found" });
        return;
      }
      if (msg === "CUSTOMER_NOT_FOUND") {
        res.status(404).json({ error: "Selected customer does not exist" });
        return;
      }
      if (msg.includes("FOREIGN KEY")) {
        res.status(400).json({ error: "One or more referenced products or machines do not exist." });
        return;
      }
      res.status(500).json({ error: "Failed to update job order" });
    }
  });
  router.patch("/job-orders/:id/status", requirePermission("orders.manage"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid order ID" });
      return;
    }
    const parsed = jobOrderStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      withTransaction((tx) => {
        const existing = tx.prepare(`SELECT order_number, status, machine_id FROM job_orders WHERE id = ?`).get(id);
        if (!existing) throw new Error("NOT_FOUND");
        const machineId = parsed.data.machine_id ?? (existing.machine_id ? Number(existing.machine_id) : null);
        let machineName = "";
        if (machineId) {
          const m = tx.prepare(`SELECT name FROM machines WHERE id = ?`).get(machineId);
          machineName = m ? String(m.name) : "";
        }
        tx.prepare(`UPDATE job_orders SET status = ?, machine_id = COALESCE(?, machine_id), updated_at = datetime('now') WHERE id = ?`).run(
          parsed.data.status,
          parsed.data.machine_id ?? null,
          id
        );
        tx.prepare(
          `INSERT INTO production_history (job_order_id, previous_status, new_status, machine_id, machine_name, changed_by, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id,
          String(existing.status),
          parsed.data.status,
          machineId,
          machineName,
          req.authUser?.username || "system",
          parsed.data.notes || `Status changed to ${parsed.data.status}`
        );
        if (req.authUser) {
          writeAuditLog(req.authUser, "STATUS", "JobOrder", String(existing.order_number), `${existing.status} \u2192 ${parsed.data.status}`);
        }
      });
      res.json({ ok: true });
    } catch (err) {
      if (err instanceof Error && err.message === "NOT_FOUND") {
        res.status(404).json({ error: "Job order not found" });
        return;
      }
      res.status(500).json({ error: "Failed to update status" });
    }
  });
  router.post("/job-orders/:id/assign-machine", requirePermission("orders.manage"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid order ID" });
      return;
    }
    const parsed = assignMachineSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const slipId = withTransaction((tx) => {
        const order = tx.prepare(`SELECT id, order_number, status FROM job_orders WHERE id = ?`).get(id);
        if (!order) throw new Error("ORDER_NOT_FOUND");
        const machine = tx.prepare(`SELECT id, name, assigned_operator FROM machines WHERE id = ?`).get(parsed.data.machine_id);
        if (!machine) throw new Error("MACHINE_NOT_FOUND");
        const operatorName = parsed.data.operator_name || String(machine.assigned_operator || "");
        const slipDate = parsed.data.slip_date || (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
        const settings = getSettingsMap3();
        const slipNumber = nextSequenceForTable("machine_slips", "slip_number", settings.prefix_machine_slip || "MS", 4, tx);
        tx.prepare(
          `UPDATE job_orders SET machine_id = ?, assigned_operator = ?, status = ?, updated_at = datetime('now') WHERE id = ?`
        ).run(Number(machine.id), operatorName, parsed.data.new_status, id);
        tx.prepare(
          `UPDATE job_order_items SET machine_id = ?, machine_name = ? WHERE job_order_id = ?`
        ).run(Number(machine.id), String(machine.name), id);
        const info = tx.prepare(
          `INSERT INTO machine_slips (slip_number, job_order_id, machine_id, machine_name, operator_name, slip_date, production_notes, reprint_count, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
        ).run(
          slipNumber,
          id,
          Number(machine.id),
          String(machine.name),
          operatorName,
          slipDate,
          parsed.data.production_notes,
          req.authUser?.username || "system"
        );
        tx.prepare(
          `INSERT INTO production_history (job_order_id, previous_status, new_status, machine_id, machine_name, changed_by, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id,
          String(order.status),
          parsed.data.new_status,
          Number(machine.id),
          String(machine.name),
          req.authUser?.username || "system",
          `Issued slip ${slipNumber} to ${machine.name}${operatorName ? ` (Operator: ${operatorName})` : ""}`
        );
        if (req.authUser) {
          writeAuditLog(req.authUser, "MACHINE_SLIP", "JobOrder", String(order.order_number), `Assigned to ${machine.name} and generated slip ${slipNumber}`);
        }
        return Number(info.lastInsertRowid);
      });
      const slip = buildProductionSlipPayload(getDb(), slipId);
      res.status(201).json({ slip });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "ORDER_NOT_FOUND") {
        res.status(404).json({ error: "Job order not found" });
        return;
      }
      if (msg === "MACHINE_NOT_FOUND") {
        res.status(404).json({ error: "Selected machine not found" });
        return;
      }
      res.status(500).json({ error: "Failed to assign machine" });
    }
  });
  router.post("/job-orders/:id/create-invoice", requirePermission("invoices.manage"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid job order ID" });
      return;
    }
    const overrideSchema = z3.object({
      invoice_date: z3.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      due_date: z3.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      discount_amount: z3.coerce.number().finite().min(0).optional(),
      tax_amount: z3.coerce.number().finite().min(0).optional(),
      notes: z3.string().trim().max(1e3).optional(),
      items: z3.array(
        z3.object({
          product_id: z3.coerce.number().int().positive().nullable().optional(),
          product_name: z3.string().trim().min(1),
          description: z3.string().trim().max(4e3).default(""),
          quantity: z3.coerce.number().finite().positive(),
          unit: z3.string().trim().default("pcs"),
          unit_rate: z3.coerce.number().finite().min(0),
          spec_fields: z3.array(
            z3.object({
              label: z3.string().trim().max(120).default(""),
              value: z3.string().trim().max(1e3).default(""),
              source: z3.enum(["job_order", "custom"]).optional().default("job_order")
            })
          ).max(100).optional()
        })
      ).optional()
    });
    const parsed = overrideSchema.safeParse(req.body || {});
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const invoiceId = withTransaction((tx) => {
        const order = tx.prepare(`SELECT * FROM job_orders WHERE id = ?`).get(id);
        if (!order) throw new Error("ORDER_NOT_FOUND");
        const dup = tx.prepare(`SELECT invoice_number FROM invoices WHERE job_order_id = ? AND status != 'Cancelled'`).get(id);
        if (dup) throw new Error(`DUPLICATE:${String(dup.invoice_number)}`);
        const orderItems = tx.prepare(`SELECT * FROM job_order_items WHERE job_order_id = ? ORDER BY id ASC`).all(id);
        const items = parsed.data.items && parsed.data.items.length > 0 ? parsed.data.items.map((it, idx) => {
          const cleanFields = it.spec_fields !== void 0 ? it.spec_fields.map((f) => ({
            label: String(f.label ?? "").trim(),
            value: String(f.value ?? "").trim(),
            source: f.source === "custom" ? "custom" : "job_order"
          })).filter((f) => f.label && f.value) : orderItems[idx] ? extractDynamicJobOrderItemFields(orderItems[idx], order) : [];
          const nextDescription = it.spec_fields !== void 0 ? formatSpecFieldsDescription(cleanFields, it.description) : it.description || formatSpecFieldsDescription(cleanFields);
          return {
            product_id: it.product_id ?? null,
            product_name: it.product_name,
            description: nextDescription,
            quantity: it.quantity,
            unit: it.unit || "pcs",
            unit_rate: it.unit_rate,
            spec_fields_json: JSON.stringify(cleanFields)
          };
        }) : orderItems.map((it) => {
          const extracted = extractDynamicJobOrderItemFields(it, order);
          return {
            product_id: it.product_id ? Number(it.product_id) : null,
            product_name: String(it.product_name),
            description: formatSpecFieldsDescription(extracted),
            quantity: Number(it.quantity),
            unit: String(it.unit || "pcs"),
            unit_rate: Number(it.unit_rate),
            spec_fields_json: JSON.stringify(extracted)
          };
        });
        const subtotal = items.reduce((s, it) => s + calculateJobOrderTotal(it.quantity, it.unit_rate), 0);
        const discount = parsed.data.discount_amount ?? Number(order.discount_amount || 0);
        const tax = parsed.data.tax_amount ?? 0;
        const total = Math.max(0, Math.round((subtotal + tax - discount) * 100) / 100);
        const invDate = parsed.data.invoice_date || (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
        const dueDate = parsed.data.due_date || new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
        const settings = getSettingsMap3();
        const invoiceNumber = nextSequenceForTable("invoices", "invoice_number", settings.prefix_invoice || "INV", 4, tx);
        const info = tx.prepare(
          `INSERT INTO invoices (
               invoice_number, customer_id, job_order_id, invoice_date, due_date,
               subtotal, tax_amount, discount_amount, total_amount, paid_amount, status, notes
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
        ).run(
          invoiceNumber,
          Number(order.customer_id),
          id,
          invDate,
          dueDate,
          subtotal,
          tax,
          discount,
          total,
          deriveInvoiceStatus(total, 0),
          parsed.data.notes ?? `Billed from ${String(order.order_number)}`
        );
        const newInvId = Number(info.lastInsertRowid);
        const insItem = tx.prepare(`
          INSERT INTO invoice_items (invoice_id, product_id, product_name, description, quantity, unit, unit_rate, line_total, spec_fields_json)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const it of items) {
          insItem.run(
            newInvId,
            it.product_id ?? null,
            it.product_name,
            it.description,
            it.quantity,
            it.unit,
            it.unit_rate,
            calculateJobOrderTotal(it.quantity, it.unit_rate),
            it.spec_fields_json
          );
        }
        const legacyAdvance = Number(order.advance_received || 0);
        if (legacyAdvance > 0) {
          syncJobOrderAdvancePayment(tx, {
            jobOrderId: id,
            orderNumber: String(order.order_number),
            customerId: Number(order.customer_id),
            desiredAdvance: legacyAdvance,
            paymentDate: String(order.order_date || invDate),
            method: "Cash",
            invoiceId: newInvId,
            onlyIfNoPaymentsExist: true
          });
        }
        linkJobOrderPaymentsToInvoice(tx, id, newInvId);
        recomputeInvoiceAndJobOrder(tx, newInvId, id);
        if (req.authUser) {
          writeAuditLog(req.authUser, "CREATE", "Invoice", invoiceNumber, `Generated from ${String(order.order_number)} for ${total}`);
        }
        return newInvId;
      });
      const db = getDb();
      const inv = db.prepare(
        `SELECT i.*, c.name AS customer_name, c.company_name AS customer_company, jo.order_number,
                  COALESCE((SELECT SUM(p.amount) FROM payments p
                            WHERE p.payment_type = 'Advance'
                              AND (p.invoice_id = i.id OR (i.job_order_id IS NOT NULL AND p.job_order_id = i.job_order_id))), 0) AS advance_amount
           FROM invoices i JOIN customers c ON c.id = i.customer_id LEFT JOIN job_orders jo ON jo.id = i.job_order_id WHERE i.id = ?`
      ).get(invoiceId);
      const rawCreatedItems = db.prepare(`SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC`).all(invoiceId);
      const createdItems = rawCreatedItems.map((it) => ({
        ...it,
        spec_fields: parseInvoiceSpecFields(it.spec_fields_json)
      }));
      const payments = db.prepare(
        `SELECT p.*, i.invoice_number, jo.order_number
           FROM payments p
           LEFT JOIN invoices i ON i.id = p.invoice_id
           LEFT JOIN job_orders jo ON jo.id = p.job_order_id
           WHERE p.invoice_id = ?
           ORDER BY p.payment_date ASC, p.id ASC`
      ).all(invoiceId);
      res.status(201).json({ invoice: { ...inv, items: createdItems, payments }, items: createdItems, payments });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "ORDER_NOT_FOUND") {
        res.status(404).json({ error: "Job order not found" });
        return;
      }
      if (msg.startsWith("DUPLICATE:")) {
        res.status(409).json({ error: `Invoice ${msg.split(":")[1]} already exists for this job order. Duplicate invoicing is prevented.` });
        return;
      }
      res.status(500).json({ error: "Failed to create invoice from job order" });
    }
  });
  router.get("/machine-slips/:id", (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid slip ID" });
      return;
    }
    const slip = buildProductionSlipPayload(getDb(), id);
    if (!slip) {
      res.status(404).json({ error: "Machine slip not found" });
      return;
    }
    res.json({ slip });
  });
  router.post("/machine-slips/:id/reprint", requirePermission("orders.manage"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid slip ID" });
      return;
    }
    const db = getDb();
    const row = db.prepare(`SELECT slip_number FROM machine_slips WHERE id = ?`).get(id);
    if (!row) {
      res.status(404).json({ error: "Machine slip not found" });
      return;
    }
    db.prepare(`UPDATE machine_slips SET reprint_count = reprint_count + 1 WHERE id = ?`).run(id);
    if (req.authUser) {
      writeAuditLog(req.authUser, "REPRINT", "MachineSlip", String(row.slip_number), "Reprinted machine production slip");
    }
    res.json({ slip: buildProductionSlipPayload(db, id) });
  });
  router.get("/machines/:id/orders", (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid machine ID" });
      return;
    }
    const orders = getDb().prepare(
      `SELECT jo.id, jo.order_number, jo.product_name, jo.quantity, jo.unit, jo.status, jo.priority, jo.order_date, jo.due_date, jo.assigned_operator,
                c.name AS customer_name
         FROM job_orders jo
         JOIN customers c ON c.id = jo.customer_id
         WHERE jo.machine_id = ?
         ORDER BY jo.due_date ASC, jo.id DESC`
    ).all(id);
    res.json({ orders });
  });
  router.get("/invoices", requireAnyPermission(["invoices.manage", "payments.manage", "reports.view"]), (req, res) => {
    const db = getDb();
    const search = String(req.query.search || "").trim().toLowerCase();
    const status = String(req.query.status || "all").trim();
    const from = String(req.query.from || "").trim();
    const to = String(req.query.to || "").trim();
    const conditions = [];
    const params = [];
    if (search) {
      const like = `%${search}%`;
      conditions.push(`(lower(i.invoice_number) LIKE ? OR lower(c.name) LIKE ? OR lower(COALESCE(jo.order_number, '')) LIKE ? OR EXISTS (SELECT 1 FROM invoice_items ii WHERE ii.invoice_id = i.id AND lower(ii.product_name) LIKE ?))`);
      params.push(like, like, like, like);
    }
    if (status && status !== "all") {
      conditions.push(`i.status = ?`);
      params.push(status);
    }
    if (from) {
      conditions.push(`i.invoice_date >= ?`);
      params.push(from);
    }
    if (to) {
      conditions.push(`i.invoice_date <= ?`);
      params.push(to);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = db.prepare(
      `SELECT i.*, c.name AS customer_name, c.company_name AS customer_company, c.mobile AS customer_mobile,
                jo.order_number,
                (SELECT GROUP_CONCAT(ii.product_name, ', ') FROM invoice_items ii WHERE ii.invoice_id = i.id) AS product_summary,
                COALESCE((SELECT SUM(p.amount) FROM payments p
                          WHERE p.payment_type = 'Advance'
                            AND (p.invoice_id = i.id OR (i.job_order_id IS NOT NULL AND p.job_order_id = i.job_order_id AND p.invoice_id IS NULL))), 0) AS advance_amount,
                (SELECT COUNT(*) FROM payments p
                  WHERE p.invoice_id = i.id OR (i.job_order_id IS NOT NULL AND p.job_order_id = i.job_order_id AND p.invoice_id IS NULL)) AS payment_count
         FROM invoices i
         JOIN customers c ON c.id = i.customer_id
         LEFT JOIN job_orders jo ON jo.id = i.job_order_id
         ${where}
         ORDER BY i.invoice_date DESC, i.id DESC`
    ).all(...params);
    res.json({ invoices: rows });
  });
  router.get("/invoices/:id", requireAnyPermission(["invoices.manage", "payments.manage", "reports.view"]), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid invoice ID" });
      return;
    }
    const db = getDb();
    const invoice = db.prepare(
      `SELECT i.*, c.name AS customer_name, c.company_name AS customer_company, c.mobile AS customer_mobile, c.address AS customer_address,
                jo.order_number
         FROM invoices i
         JOIN customers c ON c.id = i.customer_id
         LEFT JOIN job_orders jo ON jo.id = i.job_order_id
         WHERE i.id = ?`
    ).get(id);
    if (!invoice) {
      res.status(404).json({ error: "Invoice not found" });
      return;
    }
    const rawItems = db.prepare(`SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC`).all(id);
    const items = rawItems.map((it) => ({
      ...it,
      spec_fields: parseInvoiceSpecFields(it.spec_fields_json)
    }));
    const linkedJobOrderId = invoice.job_order_id ? Number(invoice.job_order_id) : null;
    const payments = linkedJobOrderId ? db.prepare(
      `SELECT p.*, i.invoice_number, jo.order_number
             FROM payments p
             LEFT JOIN invoices i ON i.id = p.invoice_id
             LEFT JOIN job_orders jo ON jo.id = p.job_order_id
             WHERE p.invoice_id = ? OR (p.job_order_id = ? AND p.invoice_id IS NULL)
             ORDER BY p.payment_date ASC, p.id ASC`
    ).all(id, linkedJobOrderId) : db.prepare(
      `SELECT p.*, i.invoice_number, jo.order_number
             FROM payments p
             LEFT JOIN invoices i ON i.id = p.invoice_id
             LEFT JOIN job_orders jo ON jo.id = p.job_order_id
             WHERE p.invoice_id = ?
             ORDER BY p.payment_date ASC, p.id ASC`
    ).all(id);
    const advanceAmount = Math.round(
      payments.filter((p) => String(p.payment_type || "Payment") === "Advance").reduce((s, p) => s + Number(p.amount || 0), 0) * 100
    ) / 100;
    const computedPaid = Math.round(payments.reduce((s, p) => s + Number(p.amount || 0), 0) * 100) / 100;
    const paidAmount = payments.length > 0 ? computedPaid : Number(invoice.paid_amount ?? 0);
    res.json({
      invoice: {
        ...invoice,
        paid_amount: paidAmount,
        advance_amount: advanceAmount,
        items,
        payments
      },
      items,
      payments
    });
  });
  router.post("/invoices", requirePermission("invoices.manage"), (req, res) => {
    const parsed = invoiceSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const createdId = withTransaction((tx) => {
        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(parsed.data.customer_id);
        if (!cust) throw new Error("CUSTOMER_NOT_FOUND");
        if (parsed.data.job_order_id) {
          const jo = tx.prepare(`SELECT id FROM job_orders WHERE id = ?`).get(parsed.data.job_order_id);
          if (!jo) throw new Error("JOB_ORDER_NOT_FOUND");
          const dup = tx.prepare(`SELECT invoice_number FROM invoices WHERE job_order_id = ? AND status != 'Cancelled'`).get(parsed.data.job_order_id);
          if (dup) throw new Error(`DUPLICATE:${String(dup.invoice_number)}`);
        }
        const items = parsed.data.items || [];
        const subtotal = items.length > 0 ? items.reduce((s, it) => s + calculateJobOrderTotal(it.quantity, it.unit_rate), 0) : Number(parsed.data.subtotal || 0);
        if (items.length === 0 && subtotal <= 0) {
          throw new Error("EMPTY_INVOICE");
        }
        const total = Math.max(0, Math.round((subtotal + parsed.data.tax_amount - parsed.data.discount_amount) * 100) / 100);
        const settings = getSettingsMap3();
        const invoiceNumber = nextSequenceForTable("invoices", "invoice_number", settings.prefix_invoice || "INV", 4, tx);
        const info = tx.prepare(
          `INSERT INTO invoices (
               invoice_number, customer_id, job_order_id, invoice_date, due_date,
               subtotal, tax_amount, discount_amount, total_amount, paid_amount, status, notes
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
        ).run(
          invoiceNumber,
          parsed.data.customer_id,
          parsed.data.job_order_id ?? null,
          parsed.data.invoice_date,
          parsed.data.due_date,
          subtotal,
          parsed.data.tax_amount,
          parsed.data.discount_amount,
          total,
          deriveInvoiceStatus(total, 0),
          parsed.data.notes
        );
        const newId = Number(info.lastInsertRowid);
        if (items.length > 0) {
          const linkedOrder = parsed.data.job_order_id ? tx.prepare(`SELECT * FROM job_orders WHERE id = ?`).get(parsed.data.job_order_id) : void 0;
          const linkedOrderItems = parsed.data.job_order_id ? tx.prepare(`SELECT * FROM job_order_items WHERE job_order_id = ? ORDER BY id ASC`).all(parsed.data.job_order_id) : [];
          const insItem = tx.prepare(`
            INSERT INTO invoice_items (invoice_id, product_id, product_name, description, quantity, unit, unit_rate, line_total, spec_fields_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          items.forEach((it, idx) => {
            const cleanFields = it.spec_fields !== void 0 ? it.spec_fields.map((f) => ({
              label: String(f.label ?? "").trim(),
              value: String(f.value ?? "").trim(),
              source: f.source === "custom" ? "custom" : "job_order"
            })).filter((f) => f.label && f.value) : linkedOrderItems[idx] ? extractDynamicJobOrderItemFields(linkedOrderItems[idx], linkedOrder) : [];
            const nextDesc = it.spec_fields !== void 0 ? formatSpecFieldsDescription(cleanFields, it.description) : it.description || formatSpecFieldsDescription(cleanFields);
            insItem.run(
              newId,
              it.product_id ?? null,
              it.product_name,
              nextDesc,
              it.quantity,
              it.unit,
              it.unit_rate,
              calculateJobOrderTotal(it.quantity, it.unit_rate),
              JSON.stringify(cleanFields)
            );
          });
        } else {
          tx.prepare(`
            INSERT INTO invoice_items (invoice_id, product_id, product_name, description, quantity, unit, unit_rate, line_total, spec_fields_json)
            VALUES (?, NULL, ?, ?, 1, 'job', ?, ?, '[]')
          `).run(newId, parsed.data.notes || "Commercial Printing Services", "", subtotal, subtotal);
        }
        if (parsed.data.job_order_id) {
          const jo = tx.prepare(`SELECT id, order_number, customer_id, order_date, advance_received FROM job_orders WHERE id = ?`).get(parsed.data.job_order_id);
          if (jo && Number(jo.advance_received || 0) > 0) {
            syncJobOrderAdvancePayment(tx, {
              jobOrderId: Number(jo.id),
              orderNumber: String(jo.order_number),
              customerId: Number(jo.customer_id),
              desiredAdvance: Number(jo.advance_received),
              paymentDate: String(jo.order_date || parsed.data.invoice_date),
              method: "Cash",
              invoiceId: newId,
              onlyIfNoPaymentsExist: true
            });
          }
          linkJobOrderPaymentsToInvoice(tx, parsed.data.job_order_id, newId);
          recomputeInvoiceAndJobOrder(tx, newId, parsed.data.job_order_id);
        }
        if (req.authUser) writeAuditLog(req.authUser, "CREATE", "Invoice", invoiceNumber, `Issued invoice to ${cust.name} for ${total}`);
        return newId;
      });
      const created = getDb().prepare(
        `SELECT i.*, c.name AS customer_name, c.company_name AS customer_company, jo.order_number,
                  COALESCE((SELECT SUM(p.amount) FROM payments p
                            WHERE p.payment_type = 'Advance'
                              AND (p.invoice_id = i.id OR (i.job_order_id IS NOT NULL AND p.job_order_id = i.job_order_id))), 0) AS advance_amount
           FROM invoices i JOIN customers c ON c.id = i.customer_id LEFT JOIN job_orders jo ON jo.id = i.job_order_id WHERE i.id = ?`
      ).get(createdId);
      res.status(201).json({ invoice: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "CUSTOMER_NOT_FOUND") {
        res.status(404).json({ error: "Customer not found" });
        return;
      }
      if (msg === "JOB_ORDER_NOT_FOUND") {
        res.status(404).json({ error: "Linked job order not found" });
        return;
      }
      if (msg === "EMPTY_INVOICE") {
        res.status(400).json({ error: "Add at least one invoice line item or a positive subtotal." });
        return;
      }
      if (msg.startsWith("DUPLICATE:")) {
        res.status(409).json({ error: `Invoice ${msg.split(":")[1]} already exists for this job order.` });
        return;
      }
      if (msg.includes("FOREIGN KEY")) {
        res.status(400).json({ error: "Referenced product or customer does not exist." });
        return;
      }
      res.status(500).json({ error: "Failed to issue invoice" });
    }
  });
  router.patch("/invoices/:id/status", requirePermission("invoices.manage"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid invoice ID" });
      return;
    }
    const parsed = invoiceStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const inv = db.prepare(`SELECT invoice_number, paid_amount FROM invoices WHERE id = ?`).get(id);
    if (!inv) {
      res.status(404).json({ error: "Invoice not found" });
      return;
    }
    if (parsed.data.status === "Cancelled" && Number(inv.paid_amount) > 0) {
      res.status(409).json({ error: "Cannot cancel an invoice that already has recorded payments. Record a Credit Adjustment in Customer Ledger instead." });
      return;
    }
    db.prepare(`UPDATE invoices SET status = ?, notes = CASE WHEN ? != '' THEN notes || ' | ' || ? ELSE notes END, updated_at = datetime('now') WHERE id = ?`).run(
      parsed.data.status,
      parsed.data.notes,
      parsed.data.notes,
      id
    );
    if (req.authUser) writeAuditLog(req.authUser, "STATUS", "Invoice", String(inv.invoice_number), `Invoice marked ${parsed.data.status}`);
    res.json({ ok: true });
  });
  router.put("/invoices/:id", requirePermission("invoices.manage"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid invoice ID" });
      return;
    }
    const parsed = invoiceSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    if (parsed.data.due_date < parsed.data.invoice_date) {
      res.status(400).json({ error: "Due date cannot be earlier than invoice date." });
      return;
    }
    try {
      const updated = withTransaction((tx) => {
        const existing = tx.prepare(`SELECT * FROM invoices WHERE id = ?`).get(id);
        if (!existing) throw new Error("INVOICE_NOT_FOUND");
        if (String(existing.status) === "Cancelled") throw new Error("INVOICE_CANCELLED");
        const oldCustomerId = Number(existing.customer_id);
        const linkedJobOrderId = existing.job_order_id ? Number(existing.job_order_id) : null;
        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(parsed.data.customer_id);
        if (!cust) throw new Error("CUSTOMER_NOT_FOUND");
        const items = parsed.data.items || [];
        const subtotal = items.length > 0 ? Math.round(items.reduce((s, it) => s + calculateJobOrderTotal(it.quantity, it.unit_rate), 0) * 100) / 100 : Math.round(Number(parsed.data.subtotal || 0) * 100) / 100;
        if (items.length === 0 && subtotal <= 0) {
          throw new Error("EMPTY_INVOICE");
        }
        const taxAmount = Math.round(Number(parsed.data.tax_amount || 0) * 100) / 100;
        const discountAmount = Math.round(Number(parsed.data.discount_amount || 0) * 100) / 100;
        const total = Math.max(0, Math.round((subtotal + taxAmount - discountAmount) * 100) / 100);
        const linkedPayments = linkedJobOrderId ? tx.prepare(
          `SELECT id, customer_id, amount, payment_type
                 FROM payments
                 WHERE invoice_id = ? OR (job_order_id = ? AND invoice_id IS NULL)`
        ).all(id, linkedJobOrderId) : tx.prepare(
          `SELECT id, customer_id, amount, payment_type
                 FROM payments
                 WHERE invoice_id = ?`
        ).all(id);
        const paymentsSum = Math.round(linkedPayments.reduce((s, p) => s + Number(p.amount || 0), 0) * 100) / 100;
        const existingPaid = linkedPayments.length > 0 ? paymentsSum : Math.round(Number(existing.paid_amount || 0) * 100) / 100;
        if (total + 9e-3 < existingPaid) {
          throw new Error(`TOTAL_BELOW_PAID:${existingPaid}:${total}`);
        }
        tx.prepare(
          `UPDATE invoices
           SET customer_id = ?, invoice_date = ?, due_date = ?, subtotal = ?, tax_amount = ?,
               discount_amount = ?, total_amount = ?, notes = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(
          parsed.data.customer_id,
          parsed.data.invoice_date,
          parsed.data.due_date,
          subtotal,
          taxAmount,
          discountAmount,
          total,
          parsed.data.notes,
          id
        );
        const prevItems = tx.prepare(`SELECT product_name, description, spec_fields_json FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC`).all(id);
        tx.prepare(`DELETE FROM invoice_items WHERE invoice_id = ?`).run(id);
        if (items.length > 0) {
          const insItem = tx.prepare(`
            INSERT INTO invoice_items (invoice_id, product_id, product_name, description, quantity, unit, unit_rate, line_total, spec_fields_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          for (let idx = 0; idx < items.length; idx += 1) {
            const it = items[idx];
            const prevMatch = prevItems[idx];
            const preservePrevSpecs = it.spec_fields === void 0 && prevMatch && String(prevMatch.product_name) === it.product_name && String(prevMatch.description || "") === String(it.description || "");
            const cleanFields = it.spec_fields !== void 0 ? it.spec_fields.map((f) => ({
              label: String(f.label ?? "").trim(),
              value: String(f.value ?? "").trim(),
              source: f.source === "custom" ? "custom" : "job_order"
            })).filter((f) => f.label && f.value) : [];
            const nextDesc = it.spec_fields !== void 0 ? formatSpecFieldsDescription(cleanFields, it.description) : it.description;
            const nextSpecJson = preservePrevSpecs ? String(prevMatch.spec_fields_json || "[]") : JSON.stringify(cleanFields);
            insItem.run(
              id,
              it.product_id ?? null,
              it.product_name,
              nextDesc,
              it.quantity,
              it.unit || "pcs",
              it.unit_rate,
              calculateJobOrderTotal(it.quantity, it.unit_rate),
              nextSpecJson
            );
          }
        } else {
          tx.prepare(`
            INSERT INTO invoice_items (invoice_id, product_id, product_name, description, quantity, unit, unit_rate, line_total, spec_fields_json)
            VALUES (?, NULL, ?, ?, 1, 'job', ?, ?, '[]')
          `).run(id, parsed.data.notes || "Commercial Printing Services", "", subtotal, subtotal);
        }
        if (parsed.data.customer_id !== oldCustomerId && linkedPayments.length > 0) {
          const updPayCust = tx.prepare(`UPDATE payments SET customer_id = ? WHERE id = ?`);
          for (const p of linkedPayments) {
            updPayCust.run(parsed.data.customer_id, Number(p.id));
          }
        }
        if (linkedJobOrderId) {
          linkJobOrderPaymentsToInvoice(tx, linkedJobOrderId, id);
        }
        if (linkedPayments.length > 0) {
          recomputeInvoiceAndJobOrder(tx, id, linkedJobOrderId);
        } else {
          const nextStatus = deriveInvoiceStatus(total, existingPaid);
          tx.prepare(
            `UPDATE invoices SET paid_amount = ?, status = ?, updated_at = datetime('now') WHERE id = ?`
          ).run(existingPaid, nextStatus, id);
          if (linkedJobOrderId) {
            recomputeInvoiceAndJobOrder(tx, null, linkedJobOrderId);
          }
        }
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            "UPDATE",
            "Invoice",
            String(existing.invoice_number),
            `Updated invoice (${cust.name}): total ${existing.total_amount} \u2192 ${total}, ${items.length || 1} item(s)`
          );
        }
        const refreshed = tx.prepare(
          `SELECT i.*, c.name AS customer_name, c.company_name AS customer_company,
                    c.mobile AS customer_mobile, c.address AS customer_address,
                    jo.order_number,
                    COALESCE((SELECT SUM(p.amount) FROM payments p
                              WHERE p.payment_type = 'Advance'
                                AND (p.invoice_id = i.id OR (i.job_order_id IS NOT NULL AND p.job_order_id = i.job_order_id AND p.invoice_id IS NULL))), 0) AS advance_amount,
                    (SELECT COUNT(*) FROM payments p
                      WHERE p.invoice_id = i.id OR (i.job_order_id IS NOT NULL AND p.job_order_id = i.job_order_id AND p.invoice_id IS NULL)) AS payment_count
             FROM invoices i
             JOIN customers c ON c.id = i.customer_id
             LEFT JOIN job_orders jo ON jo.id = i.job_order_id
             WHERE i.id = ?`
        ).get(id);
        const rawRefreshedItems = tx.prepare(`SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC`).all(id);
        const refreshedItems = rawRefreshedItems.map((it) => ({
          ...it,
          spec_fields: parseInvoiceSpecFields(it.spec_fields_json)
        }));
        const refreshedPayments = linkedJobOrderId ? tx.prepare(
          `SELECT p.*, i.invoice_number, jo.order_number
                 FROM payments p
                 LEFT JOIN invoices i ON i.id = p.invoice_id
                 LEFT JOIN job_orders jo ON jo.id = p.job_order_id
                 WHERE p.invoice_id = ? OR (p.job_order_id = ? AND p.invoice_id IS NULL)
                 ORDER BY p.payment_date ASC, p.id ASC`
        ).all(id, linkedJobOrderId) : tx.prepare(
          `SELECT p.*, i.invoice_number, jo.order_number
                 FROM payments p
                 LEFT JOIN invoices i ON i.id = p.invoice_id
                 LEFT JOIN job_orders jo ON jo.id = p.job_order_id
                 WHERE p.invoice_id = ?
                 ORDER BY p.payment_date ASC, p.id ASC`
        ).all(id);
        return { invoice: { ...refreshed, items: refreshedItems, payments: refreshedPayments }, items: refreshedItems, payments: refreshedPayments };
      });
      res.json(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "INVOICE_NOT_FOUND") {
        res.status(404).json({ error: "Invoice not found" });
        return;
      }
      if (msg === "INVOICE_CANCELLED") {
        res.status(409).json({ error: "Cancelled invoices cannot be edited. Create a new invoice instead." });
        return;
      }
      if (msg === "CUSTOMER_NOT_FOUND") {
        res.status(404).json({ error: "Selected customer does not exist." });
        return;
      }
      if (msg === "EMPTY_INVOICE") {
        res.status(400).json({ error: "Add at least one invoice line item or a positive subtotal." });
        return;
      }
      if (msg.startsWith("TOTAL_BELOW_PAID:")) {
        const [, paidStr, totalStr] = msg.split(":");
        res.status(409).json({
          error: `Invoice total (${totalStr}) cannot be less than already received payments (${paidStr}). Preserve or adjust linked payment records first.`
        });
        return;
      }
      if (msg.includes("FOREIGN KEY")) {
        res.status(400).json({ error: "Referenced product or customer does not exist." });
        return;
      }
      res.status(500).json({ error: "Failed to update invoice" });
    }
  });
  router.delete("/invoices/:id", requirePermission("invoices.manage"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid invoice ID" });
      return;
    }
    try {
      const result = withTransaction((tx) => {
        const existing = tx.prepare(`SELECT id, invoice_number, job_order_id, paid_amount, total_amount, status FROM invoices WHERE id = ?`).get(id);
        if (!existing) throw new Error("INVOICE_NOT_FOUND");
        const linkedJoId = existing.job_order_id ? Number(existing.job_order_id) : null;
        const payRow = linkedJoId ? tx.prepare(
          `SELECT COUNT(*) AS c, COALESCE(SUM(amount), 0) AS total
                 FROM payments
                 WHERE invoice_id = ? OR (job_order_id = ? AND invoice_id IS NULL)`
        ).get(id, linkedJoId) : tx.prepare(`SELECT COUNT(*) AS c, COALESCE(SUM(amount), 0) AS total FROM payments WHERE invoice_id = ?`).get(id);
        const paymentCount = Number(payRow?.c ?? 0);
        const paidTotal = Math.max(Number(payRow?.total ?? 0), Number(existing.paid_amount ?? 0));
        if (paymentCount > 0 || paidTotal > 0) {
          throw new Error(`HAS_PAYMENTS:${paymentCount}:${Math.round(paidTotal * 100) / 100}`);
        }
        tx.prepare(`DELETE FROM invoices WHERE id = ?`).run(id);
        if (linkedJoId) {
          recomputeInvoiceAndJobOrder(tx, null, linkedJoId);
        }
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            "DELETE",
            "Invoice",
            String(existing.invoice_number),
            `Deleted unpaid invoice (total ${existing.total_amount})${linkedJoId ? "; linked Job Order preserved" : ""}`
          );
        }
        return {
          deleted: true,
          invoice_number: String(existing.invoice_number),
          unlinked_job_order_id: linkedJoId
        };
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "INVOICE_NOT_FOUND") {
        res.status(404).json({ error: "Invoice not found" });
        return;
      }
      if (msg.startsWith("HAS_PAYMENTS:")) {
        const [, countStr, amountStr] = msg.split(":");
        const cnt = Number(countStr) || 0;
        const label = cnt > 0 ? `${cnt} linked payment receipt(s) totaling ${amountStr}` : `recorded paid amount of ${amountStr}`;
        res.status(409).json({
          error: `Cannot safely delete this invoice because it has ${label}. Advance and received payments must be preserved. Adjust or remove the linked payments first if this invoice needs to be deleted.`,
          code: "INVOICE_HAS_PAYMENTS",
          payment_count: cnt,
          paid_amount: Number(amountStr) || 0
        });
        return;
      }
      res.status(500).json({ error: "Failed to delete invoice" });
    }
  });
  router.get("/payment-methods", (_req, res) => {
    const methods = getDb().prepare(`SELECT * FROM payment_methods WHERE is_active = 1 ORDER BY id ASC`).all();
    res.json({ methods });
  });
  router.post("/payment-methods", requirePermission("settings.manage"), (req, res) => {
    const parsed = paymentMethodSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const info = getDb().prepare(`INSERT INTO payment_methods (name, is_active) VALUES (?, 1)`).run(parsed.data.name);
      res.status(201).json({ method: getDb().prepare(`SELECT * FROM payment_methods WHERE id = ?`).get(Number(info.lastInsertRowid)) });
    } catch {
      res.status(409).json({ error: "Payment method already exists." });
    }
  });
  router.get("/payments", requireAnyPermission(["payments.manage", "invoices.manage", "reports.view"]), (req, res) => {
    const db = getDb();
    const search = String(req.query.search || "").trim().toLowerCase();
    const from = String(req.query.from || "").trim();
    const to = String(req.query.to || "").trim();
    const method = String(req.query.method || "all").trim();
    const conditions = [];
    const params = [];
    if (search) {
      const like = `%${search}%`;
      conditions.push(`(lower(p.receipt_number) LIKE ? OR lower(c.name) LIKE ? OR lower(p.reference_no) LIKE ? OR lower(COALESCE(i.invoice_number, '')) LIKE ? OR lower(COALESCE(jo.order_number, '')) LIKE ? OR lower(p.method) LIKE ?)`);
      params.push(like, like, like, like, like, like);
    }
    if (isValidIsoDate(from)) {
      conditions.push(`p.payment_date >= ?`);
      params.push(from);
    }
    if (isValidIsoDate(to)) {
      conditions.push(`p.payment_date <= ?`);
      params.push(to);
    }
    if (method && method.toLowerCase() !== "all") {
      conditions.push(`lower(p.method) = lower(?)`);
      params.push(method);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = db.prepare(
      `SELECT p.*, c.name AS customer_name, c.company_name AS customer_company, c.mobile AS customer_mobile,
                i.invoice_number, jo.order_number
         FROM payments p
         JOIN customers c ON c.id = p.customer_id
         LEFT JOIN invoices i ON i.id = p.invoice_id
         LEFT JOIN job_orders jo ON jo.id = p.job_order_id
         ${where}
         ORDER BY p.payment_date DESC, p.id DESC`
    ).all(...params);
    res.json({ payments: rows });
  });
  router.post("/payments", requirePermission("payments.manage"), (req, res) => {
    const parsed = paymentSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const created = withTransaction((tx) => {
        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(parsed.data.customer_id);
        if (!cust) throw new Error("CUSTOMER_NOT_FOUND");
        let effectiveInvoiceId = parsed.data.invoice_id ? Number(parsed.data.invoice_id) : null;
        let effectiveJobOrderId = parsed.data.job_order_id ? Number(parsed.data.job_order_id) : null;
        if (effectiveInvoiceId) {
          const linkedInvoice = tx.prepare(`SELECT id, job_order_id, total_amount, paid_amount, status FROM invoices WHERE id = ? AND customer_id = ?`).get(effectiveInvoiceId, parsed.data.customer_id);
          if (!linkedInvoice) throw new Error("INVOICE_NOT_FOUND");
          if (String(linkedInvoice.status) === "Cancelled") throw new Error("INVOICE_CANCELLED");
          if (!effectiveJobOrderId && linkedInvoice.job_order_id) {
            effectiveJobOrderId = Number(linkedInvoice.job_order_id);
          }
        }
        if (effectiveJobOrderId) {
          const linkedJo = tx.prepare(`SELECT id, order_number FROM job_orders WHERE id = ? AND customer_id = ?`).get(effectiveJobOrderId, parsed.data.customer_id);
          if (!linkedJo) throw new Error("JOB_ORDER_NOT_FOUND");
          if (!effectiveInvoiceId) {
            effectiveInvoiceId = getActiveInvoiceIdForJobOrder(tx, effectiveJobOrderId);
          }
        }
        const paymentType = parsed.data.payment_type || (effectiveJobOrderId && !effectiveInvoiceId ? "Advance" : "Payment");
        const settings = getSettingsMap3();
        const receiptNumber = nextSequenceForTable("payments", "receipt_number", settings.prefix_payment || "REC", 4, tx);
        const info = tx.prepare(
          `INSERT INTO payments (receipt_number, customer_id, invoice_id, job_order_id, payment_type, payment_date, amount, method, reference_no, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          receiptNumber,
          parsed.data.customer_id,
          effectiveInvoiceId,
          effectiveJobOrderId,
          paymentType,
          parsed.data.payment_date,
          parsed.data.amount,
          parsed.data.method,
          parsed.data.reference_no,
          parsed.data.notes
        );
        recomputeInvoiceAndJobOrder(tx, effectiveInvoiceId, effectiveJobOrderId);
        if (req.authUser) {
          writeAuditLog(req.authUser, "CREATE", "Payment", receiptNumber, `Recorded ${parsed.data.method} ${paymentType.toLowerCase()} of ${parsed.data.amount} from ${cust.name}`);
        }
        return tx.prepare(
          `SELECT p.*, c.name AS customer_name, c.company_name AS customer_company, c.mobile AS customer_mobile,
                    i.invoice_number, jo.order_number
             FROM payments p
             JOIN customers c ON c.id = p.customer_id
             LEFT JOIN invoices i ON i.id = p.invoice_id
             LEFT JOIN job_orders jo ON jo.id = p.job_order_id
             WHERE p.id = ?`
        ).get(Number(info.lastInsertRowid));
      });
      res.status(201).json({ payment: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "CUSTOMER_NOT_FOUND") {
        res.status(404).json({ error: "Selected customer does not exist" });
        return;
      }
      if (msg === "INVOICE_NOT_FOUND") {
        res.status(404).json({ error: "Selected invoice does not belong to this customer" });
        return;
      }
      if (msg === "JOB_ORDER_NOT_FOUND") {
        res.status(404).json({ error: "Selected job order does not belong to this customer" });
        return;
      }
      if (msg === "INVOICE_CANCELLED") {
        res.status(409).json({ error: "Cannot record payment against a cancelled invoice" });
        return;
      }
      res.status(500).json({ error: "Failed to record payment" });
    }
  });
  router.put("/payments/:id", requirePermission("payments.manage"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid payment ID" });
      return;
    }
    const parsed = paymentSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const updated = withTransaction((tx) => {
        const existing = tx.prepare(`SELECT id, receipt_number, customer_id, invoice_id, job_order_id, payment_type, amount FROM payments WHERE id = ?`).get(id);
        if (!existing) throw new Error("PAYMENT_NOT_FOUND");
        const oldCustomerId = Number(existing.customer_id);
        const oldInvoiceId = existing.invoice_id ? Number(existing.invoice_id) : null;
        const oldJobOrderId = existing.job_order_id ? Number(existing.job_order_id) : null;
        const oldPaymentType = String(existing.payment_type || "Payment");
        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(parsed.data.customer_id);
        if (!cust) throw new Error("CUSTOMER_NOT_FOUND");
        let effectiveInvoiceId = parsed.data.invoice_id !== void 0 ? parsed.data.invoice_id ? Number(parsed.data.invoice_id) : null : parsed.data.customer_id === oldCustomerId ? oldInvoiceId : null;
        let effectiveJobOrderId;
        if (parsed.data.job_order_id !== void 0) {
          effectiveJobOrderId = parsed.data.job_order_id ? Number(parsed.data.job_order_id) : null;
        } else if (parsed.data.invoice_id !== void 0 && effectiveInvoiceId !== oldInvoiceId) {
          effectiveJobOrderId = null;
        } else if (parsed.data.customer_id !== oldCustomerId) {
          effectiveJobOrderId = null;
        } else {
          effectiveJobOrderId = oldJobOrderId;
        }
        if (effectiveInvoiceId) {
          const linkedInvoice = tx.prepare(`SELECT id, job_order_id, status FROM invoices WHERE id = ? AND customer_id = ?`).get(effectiveInvoiceId, parsed.data.customer_id);
          if (!linkedInvoice) throw new Error("INVOICE_NOT_FOUND");
          if (String(linkedInvoice.status) === "Cancelled") throw new Error("INVOICE_CANCELLED");
          if (!effectiveJobOrderId && linkedInvoice.job_order_id) {
            effectiveJobOrderId = Number(linkedInvoice.job_order_id);
          }
        }
        if (effectiveJobOrderId) {
          const linkedJo = tx.prepare(`SELECT id FROM job_orders WHERE id = ? AND customer_id = ?`).get(effectiveJobOrderId, parsed.data.customer_id);
          if (!linkedJo) throw new Error("JOB_ORDER_NOT_FOUND");
          if (!effectiveInvoiceId) {
            effectiveInvoiceId = getActiveInvoiceIdForJobOrder(tx, effectiveJobOrderId);
          }
        }
        const nextPaymentType = parsed.data.payment_type || (effectiveJobOrderId && !effectiveInvoiceId ? "Advance" : oldPaymentType);
        tx.prepare(
          `UPDATE payments
           SET customer_id = ?, invoice_id = ?, job_order_id = ?, payment_type = ?, payment_date = ?,
               amount = ?, method = ?, reference_no = ?, notes = ?
           WHERE id = ?`
        ).run(
          parsed.data.customer_id,
          effectiveInvoiceId,
          effectiveJobOrderId,
          nextPaymentType,
          parsed.data.payment_date,
          parsed.data.amount,
          parsed.data.method,
          parsed.data.reference_no,
          parsed.data.notes,
          id
        );
        if (oldInvoiceId !== effectiveInvoiceId || oldJobOrderId !== effectiveJobOrderId) {
          recomputeInvoiceAndJobOrder(tx, oldInvoiceId, oldJobOrderId);
        }
        recomputeInvoiceAndJobOrder(tx, effectiveInvoiceId, effectiveJobOrderId);
        const syncJobAdvance = (joId) => {
          const advRow = tx.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE job_order_id = ? AND payment_type = 'Advance'`).get(joId);
          const advSum = Math.round(Number(advRow?.s ?? 0) * 100) / 100;
          tx.prepare(`UPDATE job_orders SET advance_received = ?, updated_at = datetime('now') WHERE id = ?`).run(advSum, joId);
        };
        if (oldJobOrderId && (oldPaymentType === "Advance" || nextPaymentType === "Advance")) {
          syncJobAdvance(oldJobOrderId);
        }
        if (effectiveJobOrderId && effectiveJobOrderId !== oldJobOrderId && nextPaymentType === "Advance") {
          syncJobAdvance(effectiveJobOrderId);
        }
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            "UPDATE",
            "Payment",
            String(existing.receipt_number),
            `Updated ${parsed.data.method} ${nextPaymentType.toLowerCase()} from ${existing.amount} to ${parsed.data.amount} (${cust.name})`
          );
        }
        return tx.prepare(
          `SELECT p.*, c.name AS customer_name, c.company_name AS customer_company, c.mobile AS customer_mobile,
                    i.invoice_number, jo.order_number
             FROM payments p
             JOIN customers c ON c.id = p.customer_id
             LEFT JOIN invoices i ON i.id = p.invoice_id
             LEFT JOIN job_orders jo ON jo.id = p.job_order_id
             WHERE p.id = ?`
        ).get(id);
      });
      res.json({ payment: updated });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "PAYMENT_NOT_FOUND") {
        res.status(404).json({ error: "Payment record not found" });
        return;
      }
      if (msg === "CUSTOMER_NOT_FOUND") {
        res.status(404).json({ error: "Selected customer does not exist" });
        return;
      }
      if (msg === "INVOICE_NOT_FOUND") {
        res.status(404).json({ error: "Selected invoice does not belong to this customer" });
        return;
      }
      if (msg === "JOB_ORDER_NOT_FOUND") {
        res.status(404).json({ error: "Selected job order does not belong to this customer" });
        return;
      }
      if (msg === "INVOICE_CANCELLED") {
        res.status(409).json({ error: "Cannot link payment to a cancelled invoice" });
        return;
      }
      res.status(500).json({ error: "Failed to update payment" });
    }
  });
  router.delete("/payments/:id", requirePermission("payments.manage"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid payment ID" });
      return;
    }
    try {
      withTransaction((tx) => {
        const existing = tx.prepare(`SELECT id, receipt_number, customer_id, invoice_id, job_order_id, payment_type, amount, method FROM payments WHERE id = ?`).get(id);
        if (!existing) throw new Error("PAYMENT_NOT_FOUND");
        const invId = existing.invoice_id ? Number(existing.invoice_id) : null;
        const joId = existing.job_order_id ? Number(existing.job_order_id) : null;
        tx.prepare(`DELETE FROM payments WHERE id = ?`).run(id);
        recomputeInvoiceAndJobOrder(tx, invId, joId);
        if (joId && String(existing.payment_type || "") === "Advance") {
          const advRow = tx.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE job_order_id = ? AND payment_type = 'Advance'`).get(joId);
          const advSum = Math.round(Number(advRow?.s ?? 0) * 100) / 100;
          tx.prepare(`UPDATE job_orders SET advance_received = ?, updated_at = datetime('now') WHERE id = ?`).run(advSum, joId);
        }
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            "DELETE",
            "Payment",
            String(existing.receipt_number),
            `Deleted ${existing.method} ${String(existing.payment_type || "Payment").toLowerCase()} of ${existing.amount}`
          );
        }
      });
      res.json({ deleted: true });
    } catch (err) {
      if (err instanceof Error && err.message === "PAYMENT_NOT_FOUND") {
        res.status(404).json({ error: "Payment record not found" });
        return;
      }
      res.status(500).json({ error: "Failed to delete payment" });
    }
  });
  router.get("/expense-categories", (_req, res) => {
    res.json({ categories: getDb().prepare(`SELECT * FROM expense_categories WHERE is_active = 1 ORDER BY name ASC`).all() });
  });
  router.post("/expense-categories", requirePermission("expenses.manage"), (req, res) => {
    const parsed = expenseCategorySchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const info = getDb().prepare(`INSERT INTO expense_categories (name, description) VALUES (?, ?)`).run(parsed.data.name, parsed.data.description);
      res.status(201).json({ category: getDb().prepare(`SELECT * FROM expense_categories WHERE id = ?`).get(Number(info.lastInsertRowid)) });
    } catch {
      res.status(409).json({ error: "Expense category already exists." });
    }
  });
  router.get("/expenses", requireAnyPermission(["expenses.manage", "reports.view"]), (req, res) => {
    const db = getDb();
    const search = String(req.query.search || "").trim().toLowerCase();
    const category = String(req.query.category || "all").trim();
    const from = String(req.query.from || "").trim();
    const to = String(req.query.to || "").trim();
    const method = String(req.query.method || "all").trim();
    const conditions = [];
    const params = [];
    if (search) {
      const like = `%${search}%`;
      conditions.push(`(lower(expense_number) LIKE ? OR lower(title) LIKE ? OR lower(vendor) LIKE ? OR lower(category) LIKE ?)`);
      params.push(like, like, like, like);
    }
    if (category && category !== "all") {
      conditions.push(`category = ?`);
      params.push(category);
    }
    if (method && method.toLowerCase() !== "all") {
      conditions.push(`lower(payment_method) = lower(?)`);
      params.push(method);
    }
    if (isValidIsoDate(from)) {
      conditions.push(`expense_date >= ?`);
      params.push(from);
    }
    if (isValidIsoDate(to)) {
      conditions.push(`expense_date <= ?`);
      params.push(to);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const expenses = db.prepare(`SELECT * FROM expenses ${where} ORDER BY expense_date DESC, id DESC`).all(...params);
    const monthly_summary = db.prepare(`SELECT substr(expense_date, 1, 7) AS month, COUNT(*) AS count, SUM(amount) AS total FROM expenses GROUP BY month ORDER BY month DESC LIMIT 12`).all();
    res.json({ expenses, monthly_summary });
  });
  router.post("/expenses", requirePermission("expenses.manage"), (req, res) => {
    const parsed = expenseSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const expense = withTransaction((tx) => {
        const settings = getSettingsMap3();
        const expNo = nextSequenceForTable("expenses", "expense_number", settings.prefix_expense || "EXP", 4, tx);
        const info = tx.prepare(
          `INSERT INTO expenses (expense_number, category, title, vendor, amount, payment_method, expense_date, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(expNo, parsed.data.category, parsed.data.title, parsed.data.vendor, parsed.data.amount, parsed.data.payment_method, parsed.data.expense_date, parsed.data.notes);
        if (req.authUser) writeAuditLog(req.authUser, "CREATE", "Expense", expNo, `Recorded expense: ${parsed.data.title} (${parsed.data.amount})`);
        return tx.prepare(`SELECT * FROM expenses WHERE id = ?`).get(Number(info.lastInsertRowid));
      });
      res.status(201).json({ expense });
    } catch {
      res.status(500).json({ error: "Failed to create expense." });
    }
  });
  router.put("/expenses/:id", requirePermission("expenses.manage"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid expense ID" });
      return;
    }
    const parsed = expenseSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const existing = db.prepare(`SELECT expense_number FROM expenses WHERE id = ?`).get(id);
    if (!existing) {
      res.status(404).json({ error: "Expense not found" });
      return;
    }
    db.prepare(
      `UPDATE expenses SET category = ?, title = ?, vendor = ?, amount = ?, payment_method = ?, expense_date = ?, notes = ? WHERE id = ?`
    ).run(parsed.data.category, parsed.data.title, parsed.data.vendor, parsed.data.amount, parsed.data.payment_method, parsed.data.expense_date, parsed.data.notes, id);
    if (req.authUser) writeAuditLog(req.authUser, "UPDATE", "Expense", String(existing.expense_number), `Updated expense: ${parsed.data.title}`);
    res.json({ expense: db.prepare(`SELECT * FROM expenses WHERE id = ?`).get(id) });
  });
  router.delete("/expenses/:id", requirePermission("expenses.manage"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid expense ID" });
      return;
    }
    try {
      withTransaction((tx) => {
        const existing = tx.prepare(`SELECT expense_number, title, amount FROM expenses WHERE id = ?`).get(id);
        if (!existing) throw new Error("EXPENSE_NOT_FOUND");
        tx.prepare(`DELETE FROM expenses WHERE id = ?`).run(id);
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            "DELETE",
            "Expense",
            String(existing.expense_number),
            `Deleted expense: ${existing.title} (${existing.amount})`
          );
        }
      });
      res.json({ deleted: true });
    } catch (err) {
      if (err instanceof Error && err.message === "EXPENSE_NOT_FOUND") {
        res.status(404).json({ error: "Expense not found" });
        return;
      }
      res.status(500).json({ error: "Failed to delete expense" });
    }
  });
  router.get("/suppliers", requireAnyPermission(["expenses.manage", "reports.view"]), (req, res) => {
    const search = String(req.query.search || "").trim().toLowerCase();
    const paymentStatusFilter = String(req.query.payment_status || "all").trim();
    const fromDate = String(req.query.from || "").trim();
    const toDate = String(req.query.to || "").trim();
    const puConds = [`pu.supplier_id = s.id`, `pu.status != 'Cancelled'`];
    const spConds = [`sp.supplier_id = s.id`];
    const puParams = [];
    const spParams = [];
    if (isValidIsoDate(fromDate)) {
      puConds.push(`pu.purchase_date >= ?`);
      puParams.push(fromDate);
      spConds.push(`sp.payment_date >= ?`);
      spParams.push(fromDate);
    }
    if (isValidIsoDate(toDate)) {
      puConds.push(`pu.purchase_date <= ?`);
      puParams.push(toDate);
      spConds.push(`sp.payment_date <= ?`);
      spParams.push(toDate);
    }
    const supConds = [];
    const supParams = [];
    if (search) {
      const like = `%${search}%`;
      supConds.push(`(lower(s.supplier_code) LIKE ? OR lower(s.name) LIKE ? OR lower(s.company_name) LIKE ? OR lower(s.phone) LIKE ? OR lower(s.category) LIKE ?)`);
      supParams.push(like, like, like, like, like);
    }
    const whereSup = supConds.length > 0 ? `WHERE ${supConds.join(" AND ")}` : "";
    const hasDateFilter = isValidIsoDate(fromDate) || isValidIsoDate(toDate);
    const rows = getDb().prepare(
      `SELECT s.*,
                COALESCE((SELECT SUM(pu.total_amount) FROM purchases pu WHERE ${puConds.join(" AND ")}), 0) AS total_purchased,
                COALESCE((SELECT SUM(sp.amount) FROM supplier_payments sp WHERE ${spConds.join(" AND ")}), 0) AS total_paid,
                (SELECT COUNT(*) FROM purchases pu WHERE ${puConds.join(" AND ")}) AS purchases_count,
                (SELECT COUNT(*) FROM supplier_payments sp WHERE ${spConds.join(" AND ")}) AS payments_count,
                (SELECT COUNT(*) FROM supplier_catalog_links sp_p WHERE sp_p.supplier_id = s.id AND sp_p.is_active = 1) AS assigned_products_count
         FROM suppliers s
         ${whereSup}
         ORDER BY s.id DESC`
    ).all(...puParams, ...spParams, ...puParams, ...spParams, ...supParams).map((s) => {
      const totalPurchased = Number(s.total_purchased ?? 0);
      const totalPaid = Number(s.total_paid ?? 0);
      const opening = hasDateFilter ? 0 : Number(s.opening_balance ?? 0);
      const pendingPayable = calculatePendingBalance(opening, totalPurchased, totalPaid);
      const paymentStatus = deriveAccountPaymentStatus(totalPurchased, opening, totalPaid);
      return {
        ...s,
        total_purchased: totalPurchased,
        total_paid: totalPaid,
        purchases_count: Number(s.purchases_count ?? 0),
        payments_count: Number(s.payments_count ?? 0),
        assigned_products_count: Number(s.assigned_products_count ?? 0),
        pending_payable: pendingPayable,
        payment_status: paymentStatus
      };
    }).filter((s) => {
      if (hasDateFilter && s.purchases_count === 0 && s.payments_count === 0) return false;
      return matchesPaymentStatus(s.payment_status, paymentStatusFilter);
    });
    res.json({ suppliers: rows });
  });
  router.post("/suppliers", requirePermission("expenses.manage"), (req, res) => {
    const parsed = supplierSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const supplier = withTransaction((tx) => {
        const code = nextSequenceForTable("suppliers", "supplier_code", "SUP", 3, tx);
        const info = tx.prepare(
          `INSERT INTO suppliers (supplier_code, name, company_name, phone, category, address, opening_balance, notes, is_active)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(code, parsed.data.name, parsed.data.company_name, parsed.data.phone, parsed.data.category, parsed.data.address, parsed.data.opening_balance, parsed.data.notes, parsed.data.is_active);
        if (req.authUser) writeAuditLog(req.authUser, "CREATE", "Supplier", code, `Added supplier ${parsed.data.company_name || parsed.data.name}`);
        return tx.prepare(`SELECT * FROM suppliers WHERE id = ?`).get(Number(info.lastInsertRowid));
      });
      res.status(201).json({ supplier });
    } catch {
      res.status(500).json({ error: "Failed to create supplier." });
    }
  });
  router.put("/suppliers/:id", requirePermission("expenses.manage"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid supplier ID" });
      return;
    }
    const parsed = supplierSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const supplier = withTransaction((tx) => {
        const existing = tx.prepare(`SELECT id, supplier_code FROM suppliers WHERE id = ?`).get(id);
        if (!existing) throw new Error("SUPPLIER_NOT_FOUND");
        tx.prepare(
          `UPDATE suppliers
           SET name = ?, company_name = ?, phone = ?, category = ?, address = ?, opening_balance = ?, notes = ?, is_active = ?
           WHERE id = ?`
        ).run(
          parsed.data.name,
          parsed.data.company_name,
          parsed.data.phone,
          parsed.data.category,
          parsed.data.address,
          parsed.data.opening_balance,
          parsed.data.notes,
          parsed.data.is_active,
          id
        );
        if (req.authUser) {
          writeAuditLog(req.authUser, "UPDATE", "Supplier", String(existing.supplier_code), `Updated supplier ${parsed.data.company_name || parsed.data.name}`);
        }
        const row = tx.prepare(
          `SELECT s.*,
                    COALESCE((SELECT SUM(pu.total_amount) FROM purchases pu WHERE pu.supplier_id = s.id AND pu.status != 'Cancelled'), 0) AS total_purchased,
                    COALESCE((SELECT SUM(sp.amount) FROM supplier_payments sp WHERE sp.supplier_id = s.id), 0) AS total_paid,
                    (SELECT COUNT(*) FROM purchases pu WHERE pu.supplier_id = s.id) AS purchases_count,
                    (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.supplier_id = s.id) AS payments_count,
                    (SELECT COUNT(*) FROM supplier_catalog_links sp_p WHERE sp_p.supplier_id = s.id AND sp_p.is_active = 1) AS assigned_products_count
             FROM suppliers s WHERE s.id = ?`
        ).get(id);
        return row ? {
          ...row,
          total_purchased: Number(row.total_purchased ?? 0),
          total_paid: Number(row.total_paid ?? 0),
          purchases_count: Number(row.purchases_count ?? 0),
          payments_count: Number(row.payments_count ?? 0),
          assigned_products_count: Number(row.assigned_products_count ?? 0),
          pending_payable: calculatePendingBalance(Number(row.opening_balance ?? 0), Number(row.total_purchased ?? 0), Number(row.total_paid ?? 0))
        } : null;
      });
      res.json({ supplier });
    } catch (err) {
      if (err instanceof Error && err.message === "SUPPLIER_NOT_FOUND") {
        res.status(404).json({ error: "Supplier not found" });
        return;
      }
      res.status(500).json({ error: "Failed to update supplier." });
    }
  });
  router.delete("/suppliers/:id", requirePermission("expenses.manage"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid supplier ID" });
      return;
    }
    try {
      withTransaction((tx) => {
        const existing = tx.prepare(`SELECT id, supplier_code, name, company_name FROM suppliers WHERE id = ?`).get(id);
        if (!existing) throw new Error("SUPPLIER_NOT_FOUND");
        const purchasesCount = Number(
          tx.prepare(`SELECT COUNT(*) AS c FROM purchases WHERE supplier_id = ?`).get(id)?.c ?? 0
        );
        const paymentsCount = Number(
          tx.prepare(`SELECT COUNT(*) AS c FROM supplier_payments WHERE supplier_id = ?`).get(id)?.c ?? 0
        );
        if (purchasesCount > 0 || paymentsCount > 0) {
          throw new Error(`SUPPLIER_HAS_TRANSACTIONS:${purchasesCount}:${paymentsCount}`);
        }
        tx.prepare(`DELETE FROM suppliers WHERE id = ?`).run(id);
        if (req.authUser) {
          writeAuditLog(req.authUser, "DELETE", "Supplier", String(existing.supplier_code), `Deleted supplier ${existing.company_name || existing.name}`);
        }
      });
      res.json({ deleted: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "SUPPLIER_NOT_FOUND") {
        res.status(404).json({ error: "Supplier not found" });
        return;
      }
      if (msg.startsWith("SUPPLIER_HAS_TRANSACTIONS:")) {
        const [, puCount, pyCount] = msg.split(":");
        res.status(409).json({
          error: `Cannot delete this supplier because it has ${puCount} purchase order(s) and ${pyCount} supplier payment(s). Preserve financial history by marking the supplier Inactive instead.`
        });
        return;
      }
      res.status(500).json({ error: "Failed to delete supplier." });
    }
  });
  router.post("/supplier-master/categories", requirePermission("expenses.manage"), (req, res) => {
    const parsed = supplierMasterCategorySchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    try {
      const info = db.prepare(`INSERT INTO supplier_categories (name, description, is_active) VALUES (?, ?, ?)`).run(parsed.data.name.trim(), parsed.data.description || "", parsed.data.is_active ?? 1);
      const created = db.prepare(`SELECT * FROM supplier_categories WHERE id = ?`).get(Number(info.lastInsertRowid));
      if (req.authUser) writeAuditLog(req.authUser, "CREATE", "supplier_categories", String(info.lastInsertRowid), `Added supplier category ${parsed.data.name}`);
      res.status(201).json({ category: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("UNIQUE")) {
        res.status(409).json({ error: "A supplier category with this name already exists." });
        return;
      }
      res.status(500).json({ error: "Failed to create supplier category." });
    }
  });
  router.post("/supplier-master/products", requirePermission("expenses.manage"), (req, res) => {
    const parsed = supplierMasterProductSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const d = parsed.data;
    try {
      const result = withTransaction((tx) => {
        const nextCode = d.code.trim() ? d.code.trim() : nextSupplierProductCode(tx);
        const info = tx.prepare(
          `INSERT INTO supplier_catalog_products (code, name, category_id, unit, base_rate, description, is_active)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(nextCode, d.name.trim(), d.category_id ?? null, d.unit.trim() || "Pcs", d.base_rate ?? 0, d.description || "", d.is_active ?? 1);
        const newId = Number(info.lastInsertRowid);
        let assignment = null;
        if (d.assign_to_supplier && d.supplier_id) {
          const sup = tx.prepare(`SELECT id FROM suppliers WHERE id = ?`).get(d.supplier_id);
          if (!sup) throw new Error("SUPPLIER_NOT_FOUND");
          const linkInfo = tx.prepare(
            `INSERT INTO supplier_catalog_links (supplier_id, catalog_product_id, supplier_sku, default_unit, default_unit_cost, notes, is_active)
               VALUES (?, ?, ?, ?, ?, ?, 1)
               ON CONFLICT(supplier_id, catalog_product_id) DO UPDATE SET
                 supplier_sku = excluded.supplier_sku,
                 default_unit = excluded.default_unit,
                 default_unit_cost = excluded.default_unit_cost,
                 is_active = 1,
                 updated_at = datetime('now')`
          ).run(d.supplier_id, newId, d.supplier_sku || "", d.unit.trim() || "Pcs", d.base_rate ?? 0, d.description || "");
          const linkRow = tx.prepare(
            `SELECT sp.*,
                      sp.catalog_product_id AS product_id,
                      p.code AS product_code,
                      p.name AS product_name,
                      p.category_id,
                      sc.name AS category_name,
                      p.unit AS product_unit,
                      p.base_rate AS product_base_rate,
                      p.description AS product_description,
                      p.is_active AS product_is_active,
                      COALESCE(NULLIF(sp.default_unit, ''), p.unit) AS effective_unit,
                      COALESCE(sp.default_unit_cost, p.base_rate) AS effective_unit_cost
               FROM supplier_catalog_links sp
               JOIN supplier_catalog_products p ON p.id = sp.catalog_product_id
               LEFT JOIN supplier_categories sc ON sc.id = p.category_id
               WHERE sp.supplier_id = ? AND sp.catalog_product_id = ?`
          ).get(d.supplier_id, newId);
          if (linkRow) assignment = linkRow;
          void linkInfo;
        }
        const product = tx.prepare(
          `SELECT p.*, sc.name AS category_name
             FROM supplier_catalog_products p
             LEFT JOIN supplier_categories sc ON sc.id = p.category_id
             WHERE p.id = ?`
        ).get(newId);
        if (req.authUser) writeAuditLog(req.authUser, "CREATE", "supplier_products", String(newId), `Added supplier product ${d.name}`);
        return { product, supplier_product: assignment };
      });
      res.status(201).json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "SUPPLIER_NOT_FOUND") {
        res.status(404).json({ error: "Supplier not found" });
        return;
      }
      if (msg.includes("UNIQUE")) {
        res.status(409).json({ error: "A supplier product with this name or code already exists." });
        return;
      }
      res.status(500).json({ error: "Failed to create supplier product." });
    }
  });
  router.put("/supplier-master/products/:id", requirePermission("expenses.manage"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid supplier product ID" });
      return;
    }
    const parsed = supplierMasterProductSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const d = parsed.data;
    try {
      const result = withTransaction((tx) => {
        const existing = tx.prepare(`SELECT * FROM supplier_catalog_products WHERE id = ?`).get(id);
        if (!existing) throw new Error("PRODUCT_NOT_FOUND");
        const oldName = String(existing.name ?? "").trim();
        const newName = d.name.trim();
        const nextCode = d.code.trim() ? d.code.trim() : String(existing.code ?? "");
        const nextCatId = d.category_id !== void 0 ? d.category_id : existing.category_id ?? null;
        const nextUnit = d.unit.trim() || String(existing.unit ?? "Pcs");
        const nextRate = d.base_rate ?? Number(existing.base_rate ?? 0);
        const nextDesc = d.description !== void 0 ? d.description : String(existing.description ?? "");
        const nextActive = d.is_active ?? Number(existing.is_active ?? 1);
        tx.prepare(
          `UPDATE supplier_catalog_products
           SET code = ?, name = ?, category_id = ?, unit = ?, base_rate = ?, description = ?, is_active = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(nextCode, newName, nextCatId, nextUnit, nextRate, nextDesc, nextActive, id);
        if (oldName && oldName !== newName) {
          tx.prepare(`UPDATE purchase_items SET item_name = ? WHERE supplier_catalog_id = ?`).run(newName, id);
        }
        let assignment = null;
        if (d.supplier_id) {
          const existingLink = tx.prepare(`SELECT id FROM supplier_catalog_links WHERE supplier_id = ? AND catalog_product_id = ?`).get(d.supplier_id, id);
          if (existingLink) {
            tx.prepare(
              `UPDATE supplier_catalog_links
               SET supplier_sku = COALESCE(NULLIF(?, ''), supplier_sku),
                   default_unit = ?,
                   default_unit_cost = ?,
                   updated_at = datetime('now')
               WHERE supplier_id = ? AND catalog_product_id = ?`
            ).run(d.supplier_sku || "", nextUnit, nextRate, d.supplier_id, id);
            const linkRow = tx.prepare(
              `SELECT sp.*,
                        sp.catalog_product_id AS product_id,
                        p.code AS product_code,
                        p.name AS product_name,
                        p.category_id,
                        sc.name AS category_name,
                        p.unit AS product_unit,
                        p.base_rate AS product_base_rate,
                        p.description AS product_description,
                        p.is_active AS product_is_active,
                        COALESCE(NULLIF(sp.default_unit, ''), p.unit) AS effective_unit,
                        COALESCE(sp.default_unit_cost, p.base_rate) AS effective_unit_cost
                 FROM supplier_catalog_links sp
                 JOIN supplier_catalog_products p ON p.id = sp.catalog_product_id
                 LEFT JOIN supplier_categories sc ON sc.id = p.category_id
                 WHERE sp.supplier_id = ? AND sp.catalog_product_id = ?`
            ).get(d.supplier_id, id);
            if (linkRow) assignment = linkRow;
          }
        }
        const product = tx.prepare(
          `SELECT p.*, sc.name AS category_name
             FROM supplier_catalog_products p
             LEFT JOIN supplier_categories sc ON sc.id = p.category_id
             WHERE p.id = ?`
        ).get(id);
        if (req.authUser) writeAuditLog(req.authUser, "UPDATE", "supplier_products", String(id), `Updated supplier product ${newName}`);
        return { product, supplier_product: assignment };
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "PRODUCT_NOT_FOUND") {
        res.status(404).json({ error: "Supplier product not found in Master Data." });
        return;
      }
      if (msg.includes("UNIQUE")) {
        res.status(409).json({ error: "Another supplier product already uses this name or code." });
        return;
      }
      res.status(500).json({ error: "Failed to update supplier product." });
    }
  });
  router.get("/suppliers/:id/products", requireAnyPermission(["expenses.manage", "reports.view"]), (req, res) => {
    const supplierId = parseId4(req.params.id);
    if (!supplierId) {
      res.status(400).json({ error: "Invalid supplier ID" });
      return;
    }
    const activeOnly = String(req.query.active_only || "") === "1";
    const db = getDb();
    const supplier = db.prepare(`SELECT id, supplier_code, name, company_name FROM suppliers WHERE id = ?`).get(supplierId);
    if (!supplier) {
      res.status(404).json({ error: "Supplier not found" });
      return;
    }
    const activeCond = activeOnly ? `AND sp.is_active = 1 AND p.is_active = 1` : "";
    const rows = db.prepare(
      `SELECT sp.*,
                sp.catalog_product_id AS product_id,
                p.code AS product_code,
                p.name AS product_name,
                p.category_id,
                sc.name AS category_name,
                p.unit AS product_unit,
                p.base_rate AS product_base_rate,
                p.description AS product_description,
                p.is_active AS product_is_active,
                COALESCE(NULLIF(sp.default_unit, ''), p.unit) AS effective_unit,
                COALESCE(sp.default_unit_cost, p.base_rate) AS effective_unit_cost
         FROM supplier_catalog_links sp
         JOIN supplier_catalog_products p ON p.id = sp.catalog_product_id
         LEFT JOIN supplier_categories sc ON sc.id = p.category_id
         WHERE sp.supplier_id = ? ${activeCond}
         ORDER BY p.name ASC, sp.id ASC`
    ).all(supplierId).map((r) => ({
      ...r,
      id: Number(r.id),
      supplier_id: Number(r.supplier_id),
      product_id: Number(r.catalog_product_id),
      catalog_product_id: Number(r.catalog_product_id),
      category_id: r.category_id === null || r.category_id === void 0 ? null : Number(r.category_id),
      default_unit_cost: r.default_unit_cost === null || r.default_unit_cost === void 0 ? null : Number(r.default_unit_cost),
      product_base_rate: Number(r.product_base_rate ?? 0),
      effective_unit_cost: Number(r.effective_unit_cost ?? 0),
      product_is_active: Number(r.product_is_active ?? 1),
      is_active: Number(r.is_active ?? 1)
    }));
    res.json({ supplier, products: rows });
  });
  router.post("/suppliers/:id/products", requirePermission("expenses.manage"), (req, res) => {
    const supplierId = parseId4(req.params.id);
    if (!supplierId) {
      res.status(400).json({ error: "Invalid supplier ID" });
      return;
    }
    const parsed = supplierProductSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const created = withTransaction((tx) => {
        const supplier = tx.prepare(`SELECT id, supplier_code, name, company_name FROM suppliers WHERE id = ?`).get(supplierId);
        if (!supplier) throw new Error("SUPPLIER_NOT_FOUND");
        const product = tx.prepare(`SELECT id, name, unit, base_rate FROM supplier_catalog_products WHERE id = ?`).get(parsed.data.product_id);
        if (!product) throw new Error("PRODUCT_NOT_FOUND");
        const dup = tx.prepare(`SELECT id FROM supplier_catalog_links WHERE supplier_id = ? AND catalog_product_id = ?`).get(supplierId, parsed.data.product_id);
        if (dup) throw new Error("DUPLICATE_ASSIGNMENT");
        const info = tx.prepare(
          `INSERT INTO supplier_catalog_links (supplier_id, catalog_product_id, supplier_sku, default_unit, default_unit_cost, notes, is_active)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          supplierId,
          parsed.data.product_id,
          parsed.data.supplier_sku,
          parsed.data.default_unit,
          parsed.data.default_unit_cost ?? null,
          parsed.data.notes,
          parsed.data.is_active
        );
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            "CREATE",
            "SupplierProduct",
            String(supplier.supplier_code),
            `Assigned supplier product "${String(product.name)}" to supplier ${String(supplier.company_name || supplier.name)}`
          );
        }
        const row = tx.prepare(
          `SELECT sp.*,
                    sp.catalog_product_id AS product_id,
                    p.code AS product_code,
                    p.name AS product_name,
                    p.category_id,
                    sc.name AS category_name,
                    p.unit AS product_unit,
                    p.base_rate AS product_base_rate,
                    p.description AS product_description,
                    p.is_active AS product_is_active,
                    COALESCE(NULLIF(sp.default_unit, ''), p.unit) AS effective_unit,
                    COALESCE(sp.default_unit_cost, p.base_rate) AS effective_unit_cost
             FROM supplier_catalog_links sp
             JOIN supplier_catalog_products p ON p.id = sp.catalog_product_id
             LEFT JOIN supplier_categories sc ON sc.id = p.category_id
             WHERE sp.id = ?`
        ).get(Number(info.lastInsertRowid));
        return row;
      });
      res.status(201).json({ supplier_product: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "SUPPLIER_NOT_FOUND") {
        res.status(404).json({ error: "Supplier not found" });
        return;
      }
      if (msg === "PRODUCT_NOT_FOUND") {
        res.status(404).json({ error: "Supplier product not found in Settings Master Data" });
        return;
      }
      if (msg === "DUPLICATE_ASSIGNMENT") {
        res.status(409).json({ error: "This product is already assigned to this supplier." });
        return;
      }
      res.status(500).json({ error: "Failed to assign product to supplier." });
    }
  });
  router.put("/suppliers/:id/products/:spId", requirePermission("expenses.manage"), (req, res) => {
    const supplierId = parseId4(req.params.id);
    const spId = parseId4(req.params.spId);
    if (!supplierId || !spId) {
      res.status(400).json({ error: "Invalid supplier or assignment ID" });
      return;
    }
    const parsed = supplierProductUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const updated = withTransaction((tx) => {
        const existing = tx.prepare(
          `SELECT sp.*, s.supplier_code, s.name AS supplier_name, s.company_name, p.name AS product_name
             FROM supplier_catalog_links sp
             JOIN suppliers s ON s.id = sp.supplier_id
             JOIN supplier_catalog_products p ON p.id = sp.catalog_product_id
             WHERE sp.id = ? AND sp.supplier_id = ?`
        ).get(spId, supplierId);
        if (!existing) throw new Error("ASSIGNMENT_NOT_FOUND");
        const nextSku = parsed.data.supplier_sku !== void 0 ? parsed.data.supplier_sku : String(existing.supplier_sku ?? "");
        const nextUnit = parsed.data.default_unit !== void 0 ? parsed.data.default_unit : String(existing.default_unit ?? "");
        const nextCost = parsed.data.default_unit_cost !== void 0 ? parsed.data.default_unit_cost : existing.default_unit_cost === null || existing.default_unit_cost === void 0 ? null : Number(existing.default_unit_cost);
        const nextNotes = parsed.data.notes !== void 0 ? parsed.data.notes : String(existing.notes ?? "");
        const nextActive = parsed.data.is_active !== void 0 ? parsed.data.is_active : Number(existing.is_active ?? 1);
        tx.prepare(
          `UPDATE supplier_catalog_links
           SET supplier_sku = ?, default_unit = ?, default_unit_cost = ?, notes = ?, is_active = ?, updated_at = datetime('now')
           WHERE id = ? AND supplier_id = ?`
        ).run(nextSku, nextUnit, nextCost, nextNotes, nextActive, spId, supplierId);
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            "UPDATE",
            "SupplierProduct",
            String(existing.supplier_code),
            `Updated product "${String(existing.product_name)}" for supplier ${String(existing.company_name || existing.supplier_name)}`
          );
        }
        return tx.prepare(
          `SELECT sp.*,
                    sp.catalog_product_id AS product_id,
                    p.code AS product_code,
                    p.name AS product_name,
                    p.category_id,
                    sc.name AS category_name,
                    p.unit AS product_unit,
                    p.base_rate AS product_base_rate,
                    p.description AS product_description,
                    p.is_active AS product_is_active,
                    COALESCE(NULLIF(sp.default_unit, ''), p.unit) AS effective_unit,
                    COALESCE(sp.default_unit_cost, p.base_rate) AS effective_unit_cost
             FROM supplier_catalog_links sp
             JOIN supplier_catalog_products p ON p.id = sp.catalog_product_id
             LEFT JOIN supplier_categories sc ON sc.id = p.category_id
             WHERE sp.id = ?`
        ).get(spId);
      });
      res.json({ supplier_product: updated });
    } catch (err) {
      if (err instanceof Error && err.message === "ASSIGNMENT_NOT_FOUND") {
        res.status(404).json({ error: "Supplier product assignment not found" });
        return;
      }
      res.status(500).json({ error: "Failed to update supplier product." });
    }
  });
  router.delete("/suppliers/:id/products/:spId", requirePermission("expenses.manage"), (req, res) => {
    const supplierId = parseId4(req.params.id);
    const spId = parseId4(req.params.spId);
    if (!supplierId || !spId) {
      res.status(400).json({ error: "Invalid supplier or assignment ID" });
      return;
    }
    try {
      withTransaction((tx) => {
        const existing = tx.prepare(
          `SELECT sp.id, s.supplier_code, s.name AS supplier_name, s.company_name, p.name AS product_name
             FROM supplier_catalog_links sp
             JOIN suppliers s ON s.id = sp.supplier_id
             JOIN supplier_catalog_products p ON p.id = sp.catalog_product_id
             WHERE sp.id = ? AND sp.supplier_id = ?`
        ).get(spId, supplierId);
        if (!existing) throw new Error("ASSIGNMENT_NOT_FOUND");
        tx.prepare(`DELETE FROM supplier_catalog_links WHERE id = ? AND supplier_id = ?`).run(spId, supplierId);
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            "DELETE",
            "SupplierProduct",
            String(existing.supplier_code),
            `Removed product "${String(existing.product_name)}" from supplier ${String(existing.company_name || existing.supplier_name)}`
          );
        }
      });
      res.json({ deleted: true });
    } catch (err) {
      if (err instanceof Error && err.message === "ASSIGNMENT_NOT_FOUND") {
        res.status(404).json({ error: "Supplier product assignment not found" });
        return;
      }
      res.status(500).json({ error: "Failed to remove supplier product." });
    }
  });
  function attachPurchaseItems(db, purchases) {
    if (purchases.length === 0) return [];
    const ids = purchases.map((p) => Number(p.id)).filter((n) => Number.isFinite(n) && n > 0);
    const itemsByPurchase = /* @__PURE__ */ new Map();
    if (ids.length > 0) {
      const placeholders = ids.map(() => "?").join(", ");
      const itemRows = db.prepare(
        `SELECT id, purchase_id, product_id, supplier_catalog_id, item_name, quantity, unit, unit_cost, line_total
           FROM purchase_items
           WHERE purchase_id IN (${placeholders})
           ORDER BY id ASC`
      ).all(...ids);
      for (const row of itemRows) {
        const pid = Number(row.purchase_id);
        const list = itemsByPurchase.get(pid) ?? [];
        list.push({
          id: Number(row.id),
          purchase_id: pid,
          product_id: row.product_id === null || row.product_id === void 0 ? null : Number(row.product_id),
          supplier_catalog_id: row.supplier_catalog_id === null || row.supplier_catalog_id === void 0 ? null : Number(row.supplier_catalog_id),
          item_name: String(row.item_name),
          quantity: Number(row.quantity),
          unit: String(row.unit || ""),
          unit_cost: Number(row.unit_cost),
          line_total: Number(row.line_total)
        });
        itemsByPurchase.set(pid, list);
      }
    }
    return purchases.map((pu) => {
      const id = Number(pu.id);
      const rawItems = itemsByPurchase.get(id) ?? [];
      const subtotalRaw = Number(pu.subtotal ?? 0);
      const totalAmount = Number(pu.total_amount ?? 0);
      const additionalCharges = Number(pu.additional_charges ?? 0);
      const discountAmount = Number(pu.discount_amount ?? 0);
      const normalizedItems = normalizePurchaseItems({
        item_description: String(pu.item_description ?? ""),
        quantity: Number(pu.quantity ?? 1),
        unit_cost: Number(pu.unit_cost ?? 0),
        subtotal: subtotalRaw > 0 ? subtotalRaw : totalAmount,
        total_amount: totalAmount,
        items: rawItems.map((it) => ({
          id: Number(it.id),
          purchase_id: Number(it.purchase_id),
          product_id: it.product_id === null || it.product_id === void 0 ? null : Number(it.product_id),
          supplier_catalog_id: it.supplier_catalog_id === null || it.supplier_catalog_id === void 0 ? null : Number(it.supplier_catalog_id),
          item_name: String(it.item_name),
          quantity: Number(it.quantity),
          unit: String(it.unit),
          unit_cost: Number(it.unit_cost),
          line_total: Number(it.line_total)
        }))
      });
      return {
        ...pu,
        subtotal: subtotalRaw > 0 ? roundMoney(subtotalRaw) : roundMoney(totalAmount),
        additional_charges: roundMoney(additionalCharges),
        discount_amount: roundMoney(discountAmount),
        linked_payments_count: Number(pu.linked_payments_count ?? 0),
        items: normalizedItems
      };
    });
  }
  function resolvePurchaseWriteData(data) {
    const rawInputs = data.items && data.items.length > 0 ? data.items : [
      {
        product_id: null,
        item_name: String(data.item_description ?? "").trim(),
        quantity: Number(data.quantity ?? 1),
        unit: "",
        unit_cost: Number(data.unit_cost ?? 0)
      }
    ];
    const normalizedItems = normalizePurchaseItemInputs(rawInputs);
    const totals = calculatePurchaseTotals(
      normalizedItems,
      data.additional_charges,
      data.discount_amount
    );
    const summaryDescription = normalizedItems.length === 1 ? normalizedItems[0].item_name : summarizePurchaseItems(normalizedItems, 190);
    const headerQty = normalizedItems.length === 1 ? normalizedItems[0].quantity : totals.totalQuantity;
    const headerUnitCost = normalizedItems.length === 1 ? normalizedItems[0].unit_cost : 0;
    return {
      items: normalizedItems,
      subtotal: totals.subtotal,
      additionalCharges: totals.additionalCharges,
      discountAmount: totals.discountAmount,
      grandTotal: totals.grandTotal,
      summaryDescription,
      headerQty,
      headerUnitCost
    };
  }
  router.get("/suppliers/:id/ledger", requireAnyPermission(["expenses.manage", "reports.view"]), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid supplier ID" });
      return;
    }
    const db = getDb();
    const supplier = db.prepare(`SELECT * FROM suppliers WHERE id = ?`).get(id);
    if (!supplier) {
      res.status(404).json({ error: "Supplier not found" });
      return;
    }
    const rawPurchases = db.prepare(`SELECT * FROM purchases WHERE supplier_id = ? ORDER BY purchase_date DESC, id DESC`).all(id);
    const purchases = attachPurchaseItems(db, rawPurchases);
    const payments = db.prepare(
      `SELECT sp.*, pu.purchase_number
         FROM supplier_payments sp LEFT JOIN purchases pu ON pu.id = sp.purchase_id
         WHERE sp.supplier_id = ? ORDER BY sp.payment_date DESC, sp.id DESC`
    ).all(id);
    const ledger = buildSupplierLedger(
      Number(supplier.opening_balance ?? 0),
      String(supplier.created_at),
      purchases.map((p) => ({
        id: Number(p.id),
        purchase_number: String(p.purchase_number),
        purchase_date: String(p.purchase_date),
        item_description: String(p.item_description),
        total_amount: Number(p.total_amount),
        status: String(p.status)
      })),
      payments.map((p) => ({
        id: Number(p.id),
        payment_number: String(p.payment_number),
        payment_date: String(p.payment_date),
        amount: Number(p.amount),
        method: String(p.method),
        reference_no: String(p.reference_no || "")
      }))
    );
    const totalPurchased = purchases.filter((p) => String(p.status) !== "Cancelled").reduce((s, p) => s + Number(p.total_amount ?? 0), 0);
    const totalPaid = payments.reduce((s, p) => s + Number(p.amount ?? 0), 0);
    res.json({
      supplier,
      purchases,
      payments,
      ledger,
      summary: {
        opening_balance: Number(supplier.opening_balance ?? 0),
        total_purchased: totalPurchased,
        total_paid: totalPaid,
        pending_payable: calculatePendingBalance(Number(supplier.opening_balance ?? 0), totalPurchased, totalPaid)
      }
    });
  });
  router.get("/purchases", requireAnyPermission(["expenses.manage", "reports.view"]), (req, res) => {
    const db = getDb();
    const search = String(req.query.search || "").trim().toLowerCase();
    const paymentStatusFilter = String(req.query.payment_status || "all").trim();
    const fromDate = String(req.query.from || "").trim();
    const toDate = String(req.query.to || "").trim();
    const conditions = [];
    const params = [];
    if (search) {
      const like = `%${search}%`;
      conditions.push(`(lower(pu.purchase_number) LIKE ? OR lower(pu.item_description) LIKE ? OR lower(s.name) LIKE ? OR lower(s.company_name) LIKE ? OR EXISTS (SELECT 1 FROM purchase_items pi WHERE pi.purchase_id = pu.id AND lower(pi.item_name) LIKE ?))`);
      params.push(like, like, like, like, like);
    }
    if (isValidIsoDate(fromDate)) {
      conditions.push(`pu.purchase_date >= ?`);
      params.push(fromDate);
    }
    if (isValidIsoDate(toDate)) {
      conditions.push(`pu.purchase_date <= ?`);
      params.push(toDate);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rawRows = db.prepare(
      `SELECT pu.*, COALESCE(NULLIF(s.company_name, ''), s.name) AS supplier_name,
                (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.purchase_id = pu.id) AS linked_payments_count
         FROM purchases pu JOIN suppliers s ON s.id = pu.supplier_id
         ${where}
         ORDER BY pu.purchase_date DESC, pu.id DESC`
    ).all(...params);
    const attached = attachPurchaseItems(db, rawRows).map((pu) => ({
      ...pu,
      payment_status: derivePaymentStatus(
        Number(pu.total_amount ?? 0),
        Number(pu.paid_amount ?? 0),
        String(pu.status ?? "")
      )
    })).filter((pu) => matchesPaymentStatus(pu.payment_status, paymentStatusFilter));
    res.json({ purchases: attached });
  });
  router.get("/purchases/:id/payments", requireAnyPermission(["expenses.manage", "reports.view"]), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid purchase ID" });
      return;
    }
    const db = getDb();
    const row = db.prepare(
      `SELECT pu.*, COALESCE(NULLIF(s.company_name, ''), s.name) AS supplier_name,
                (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.purchase_id = pu.id) AS linked_payments_count
         FROM purchases pu JOIN suppliers s ON s.id = pu.supplier_id WHERE pu.id = ?`
    ).get(id);
    if (!row) {
      res.status(404).json({ error: "Purchase order not found" });
      return;
    }
    const payments = db.prepare(
      `SELECT sp.*, pu.purchase_number
         FROM supplier_payments sp
         LEFT JOIN purchases pu ON pu.id = sp.purchase_id
         WHERE sp.purchase_id = ?
         ORDER BY sp.payment_date ASC, sp.id ASC`
    ).all(id).map((p) => ({
      ...p,
      id: Number(p.id),
      supplier_id: Number(p.supplier_id),
      purchase_id: p.purchase_id === null || p.purchase_id === void 0 ? null : Number(p.purchase_id),
      amount: roundMoney(Number(p.amount ?? 0))
    }));
    const [purchase] = attachPurchaseItems(db, [row]);
    res.json({ purchase, payments });
  });
  router.post("/purchases", requirePermission("expenses.manage"), (req, res) => {
    const parsed = purchaseSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const puId = withTransaction((tx) => {
        const sup = tx.prepare(`SELECT id, name, company_name FROM suppliers WHERE id = ?`).get(parsed.data.supplier_id);
        if (!sup) throw new Error("SUPPLIER_NOT_FOUND");
        const settings = getSettingsMap3();
        const poNo = nextSequenceForTable("purchases", "purchase_number", settings.prefix_purchase || "PO", 4, tx);
        const resolved = resolvePurchaseWriteData(parsed.data);
        for (const item of resolved.items) {
          if (item.supplier_catalog_id) {
            const assigned = tx.prepare(
              `SELECT sp.id, p.name FROM supplier_catalog_links sp
                 JOIN supplier_catalog_products p ON p.id = sp.catalog_product_id
                 WHERE sp.supplier_id = ? AND sp.catalog_product_id = ? AND sp.is_active = 1`
            ).get(parsed.data.supplier_id, item.supplier_catalog_id);
            if (!assigned) {
              throw new Error(`PRODUCT_NOT_ASSIGNED:${item.item_name}`);
            }
          }
        }
        const total = resolved.grandTotal;
        const paid = Math.max(0, roundMoney(parsed.data.paid_amount));
        if (paid > total + 1e-4) {
          throw new Error(`PAID_EXCEEDS_TOTAL:${paid}:${total}`);
        }
        const remaining = Math.max(0, roundMoney(total - paid));
        const info = tx.prepare(
          `INSERT INTO purchases (
               purchase_number, supplier_id, item_description, quantity, unit_cost,
               subtotal, additional_charges, discount_amount,
               total_amount, paid_amount, remaining_amount, purchase_date, status, notes
             )
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          poNo,
          parsed.data.supplier_id,
          resolved.summaryDescription,
          resolved.headerQty,
          resolved.headerUnitCost,
          resolved.subtotal,
          resolved.additionalCharges,
          resolved.discountAmount,
          total,
          paid,
          remaining,
          parsed.data.purchase_date,
          parsed.data.status,
          parsed.data.notes
        );
        const newPuId = Number(info.lastInsertRowid);
        const insertItem = tx.prepare(
          `INSERT INTO purchase_items (purchase_id, product_id, supplier_catalog_id, item_name, quantity, unit, unit_cost, line_total)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const item of resolved.items) {
          insertItem.run(newPuId, item.product_id ?? null, item.supplier_catalog_id ?? null, item.item_name, item.quantity, item.unit, item.unit_cost, item.line_total);
        }
        if (paid > 0) {
          const spyNo = nextSequenceForTable("supplier_payments", "payment_number", settings.prefix_supplier_payment || "SPY", 4, tx);
          tx.prepare(
            `INSERT INTO supplier_payments (payment_number, supplier_id, purchase_id, payment_date, amount, method, reference_no, notes)
             VALUES (?, ?, ?, ?, ?, ?, '', ?)`
          ).run(spyNo, parsed.data.supplier_id, newPuId, parsed.data.purchase_date, paid, parsed.data.payment_method, `Initial payment for ${poNo}`);
        }
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            "CREATE",
            "Purchase",
            poNo,
            `Purchased ${resolved.summaryDescription} (${resolved.items.length} item(s), total ${total}, initial paid ${paid})`
          );
        }
        return newPuId;
      });
      const db = getDb();
      const row = db.prepare(
        `SELECT pu.*, COALESCE(NULLIF(s.company_name, ''), s.name) AS supplier_name,
                  (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.purchase_id = pu.id) AS linked_payments_count
           FROM purchases pu JOIN suppliers s ON s.id = pu.supplier_id WHERE pu.id = ?`
      ).get(puId);
      const [purchase] = row ? attachPurchaseItems(db, [row]) : [void 0];
      const payments = db.prepare(`SELECT * FROM supplier_payments WHERE purchase_id = ? ORDER BY payment_date ASC, id ASC`).all(puId);
      res.status(201).json({ purchase: purchase ? { ...purchase, payments } : void 0 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "SUPPLIER_NOT_FOUND") {
        res.status(404).json({ error: "Supplier not found" });
        return;
      }
      if (msg.startsWith("PAID_EXCEEDS_TOTAL:")) {
        const [, paidVal, totalVal] = msg.split(":");
        res.status(400).json({ error: `Initial payment (${paidVal}) cannot exceed purchase grand total (${totalVal}).` });
        return;
      }
      if (msg.startsWith("PRODUCT_NOT_ASSIGNED:")) {
        const itemName = msg.slice("PRODUCT_NOT_ASSIGNED:".length);
        res.status(400).json({ error: `Product "${itemName}" is not assigned to the selected supplier. Assign it under Suppliers > Products first.` });
        return;
      }
      res.status(500).json({ error: "Failed to create purchase" });
    }
  });
  router.put("/purchases/:id", requirePermission("expenses.manage"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid purchase ID" });
      return;
    }
    const parsed = purchaseUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const updated = withTransaction((tx) => {
        const existing = tx.prepare(`SELECT id, purchase_number, supplier_id, total_amount, paid_amount, status FROM purchases WHERE id = ?`).get(id);
        if (!existing) throw new Error("PURCHASE_NOT_FOUND");
        const sup = tx.prepare(`SELECT id, name, company_name FROM suppliers WHERE id = ?`).get(parsed.data.supplier_id);
        if (!sup) throw new Error("SUPPLIER_NOT_FOUND");
        const payStats = tx.prepare(`SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total_paid FROM supplier_payments WHERE purchase_id = ?`).get(id);
        const linkedCount = Number(payStats?.cnt ?? 0);
        const linkedPaid = roundMoney(Number(payStats?.total_paid ?? 0));
        const effectivePaid = linkedCount > 0 ? linkedPaid : roundMoney(Number(existing.paid_amount ?? 0));
        if (linkedCount > 0 && parsed.data.supplier_id !== Number(existing.supplier_id)) {
          throw new Error("SUPPLIER_CHANGE_BLOCKED");
        }
        if (parsed.data.status === "Cancelled" && effectivePaid > 0) {
          throw new Error("CANCEL_WITH_PAYMENTS");
        }
        const resolved = resolvePurchaseWriteData(parsed.data);
        const existingCatalogIds = new Set(
          tx.prepare(`SELECT supplier_catalog_id FROM purchase_items WHERE purchase_id = ? AND supplier_catalog_id IS NOT NULL`).all(id).map((r) => Number(r.supplier_catalog_id))
        );
        const supplierChanged = parsed.data.supplier_id !== Number(existing.supplier_id);
        for (const item of resolved.items) {
          if (item.supplier_catalog_id) {
            if (!supplierChanged && existingCatalogIds.has(item.supplier_catalog_id)) continue;
            const assigned = tx.prepare(
              `SELECT sp.id FROM supplier_catalog_links sp
                 WHERE sp.supplier_id = ? AND sp.catalog_product_id = ? AND sp.is_active = 1`
            ).get(parsed.data.supplier_id, item.supplier_catalog_id);
            if (!assigned) {
              throw new Error(`PRODUCT_NOT_ASSIGNED:${item.item_name}`);
            }
          }
        }
        const total = resolved.grandTotal;
        if (parsed.data.status !== "Cancelled" && total < effectivePaid) {
          throw new Error(`TOTAL_BELOW_PAID:${effectivePaid}`);
        }
        const remaining = parsed.data.status === "Cancelled" ? 0 : Math.max(0, roundMoney(total - effectivePaid));
        tx.prepare(
          `UPDATE purchases
           SET supplier_id = ?, item_description = ?, quantity = ?, unit_cost = ?,
               subtotal = ?, additional_charges = ?, discount_amount = ?,
               total_amount = ?, paid_amount = ?, remaining_amount = ?,
               purchase_date = ?, status = ?, notes = ?
           WHERE id = ?`
        ).run(
          parsed.data.supplier_id,
          resolved.summaryDescription,
          resolved.headerQty,
          resolved.headerUnitCost,
          resolved.subtotal,
          resolved.additionalCharges,
          resolved.discountAmount,
          total,
          effectivePaid,
          remaining,
          parsed.data.purchase_date,
          parsed.data.status,
          parsed.data.notes,
          id
        );
        tx.prepare(`DELETE FROM purchase_items WHERE purchase_id = ?`).run(id);
        const insertItem = tx.prepare(
          `INSERT INTO purchase_items (purchase_id, product_id, supplier_catalog_id, item_name, quantity, unit, unit_cost, line_total)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const item of resolved.items) {
          insertItem.run(id, item.product_id ?? null, item.supplier_catalog_id ?? null, item.item_name, item.quantity, item.unit, item.unit_cost, item.line_total);
        }
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            "UPDATE",
            "Purchase",
            String(existing.purchase_number),
            `Updated purchase ${resolved.summaryDescription} (${resolved.items.length} item(s), ${existing.total_amount} -> ${total})`
          );
        }
        const row = tx.prepare(
          `SELECT pu.*, COALESCE(NULLIF(s.company_name, ''), s.name) AS supplier_name,
                    (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.purchase_id = pu.id) AS linked_payments_count
             FROM purchases pu JOIN suppliers s ON s.id = pu.supplier_id WHERE pu.id = ?`
        ).get(id);
        return row ? attachPurchaseItems(tx, [row])[0] : void 0;
      });
      res.json({ purchase: updated });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "PURCHASE_NOT_FOUND") {
        res.status(404).json({ error: "Purchase order not found" });
        return;
      }
      if (msg === "SUPPLIER_NOT_FOUND") {
        res.status(404).json({ error: "Supplier not found" });
        return;
      }
      if (msg === "SUPPLIER_CHANGE_BLOCKED") {
        res.status(409).json({ error: "Cannot change the supplier for this purchase because it already has linked supplier payment(s)." });
        return;
      }
      if (msg === "CANCEL_WITH_PAYMENTS") {
        res.status(409).json({ error: "Cannot cancel a purchase order that already has linked supplier payments." });
        return;
      }
      if (msg.startsWith("TOTAL_BELOW_PAID:")) {
        const paidVal = msg.split(":")[1];
        res.status(409).json({ error: `Purchase total cannot be less than the already paid amount (${paidVal}).` });
        return;
      }
      if (msg.startsWith("PRODUCT_NOT_ASSIGNED:")) {
        const itemName = msg.slice("PRODUCT_NOT_ASSIGNED:".length);
        res.status(400).json({ error: `Product "${itemName}" is not assigned to the selected supplier. Assign it under Suppliers > Products first.` });
        return;
      }
      res.status(500).json({ error: "Failed to update purchase" });
    }
  });
  router.delete("/purchases/:id", requirePermission("expenses.manage"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid purchase ID" });
      return;
    }
    try {
      withTransaction((tx) => {
        const existing = tx.prepare(`SELECT id, purchase_number, item_description, total_amount, paid_amount FROM purchases WHERE id = ?`).get(id);
        if (!existing) throw new Error("PURCHASE_NOT_FOUND");
        const linkedCount = Number(
          tx.prepare(`SELECT COUNT(*) AS c FROM supplier_payments WHERE purchase_id = ?`).get(id)?.c ?? 0
        );
        if (linkedCount > 0) {
          throw new Error(`PURCHASE_HAS_PAYMENTS:${String(existing.purchase_number)}:${linkedCount}`);
        }
        if (Number(existing.paid_amount ?? 0) > 0) {
          throw new Error(`PURCHASE_HAS_PAID_AMOUNT:${String(existing.purchase_number)}:${existing.paid_amount}`);
        }
        tx.prepare(`DELETE FROM purchases WHERE id = ?`).run(id);
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            "DELETE",
            "Purchase",
            String(existing.purchase_number),
            `Deleted purchase ${existing.item_description} (${existing.total_amount})`
          );
        }
      });
      res.json({ deleted: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "PURCHASE_NOT_FOUND") {
        res.status(404).json({ error: "Purchase order not found" });
        return;
      }
      if (msg.startsWith("PURCHASE_HAS_PAYMENTS:")) {
        const [, poNo, cnt] = msg.split(":");
        res.status(409).json({
          error: `Cannot delete purchase ${poNo} because it has ${cnt} linked supplier payment(s). Preserve payment history to keep supplier balances accurate.`
        });
        return;
      }
      if (msg.startsWith("PURCHASE_HAS_PAID_AMOUNT:")) {
        const [, poNo, amt] = msg.split(":");
        res.status(409).json({
          error: `Cannot delete purchase ${poNo} because it records a paid amount of ${amt}.`
        });
        return;
      }
      res.status(500).json({ error: "Failed to delete purchase" });
    }
  });
  router.post("/supplier-payments", requirePermission("expenses.manage"), (req, res) => {
    const parsed = supplierPaymentSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const result = withTransaction((tx) => {
        const sup = tx.prepare(`SELECT id, name FROM suppliers WHERE id = ?`).get(parsed.data.supplier_id);
        if (!sup) throw new Error("SUPPLIER_NOT_FOUND");
        let linkedPurchase;
        let linkedCountBefore = 0;
        if (parsed.data.purchase_id) {
          linkedPurchase = tx.prepare(`SELECT id, total_amount, paid_amount, status FROM purchases WHERE id = ? AND supplier_id = ?`).get(parsed.data.purchase_id, parsed.data.supplier_id);
          if (!linkedPurchase) throw new Error("PURCHASE_NOT_FOUND");
          if (String(linkedPurchase.status) === "Cancelled") throw new Error("PURCHASE_CANCELLED");
          linkedCountBefore = Number(
            tx.prepare(`SELECT COUNT(*) AS cnt FROM supplier_payments WHERE purchase_id = ?`).get(linkedPurchase.id)?.cnt ?? 0
          );
          const prevPaid = linkedCountBefore === 0 ? roundMoney(Number(linkedPurchase.paid_amount ?? 0)) : roundMoney(Number(tx.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM supplier_payments WHERE purchase_id = ?`).get(linkedPurchase.id)?.s ?? 0));
          const projectedPaid = roundMoney(prevPaid + parsed.data.amount);
          const grandTotal = roundMoney(Number(linkedPurchase.total_amount ?? 0));
          if (projectedPaid > grandTotal + 1e-4) {
            throw new Error(`PAYMENT_EXCEEDS_REMAINING:${roundMoney(Math.max(0, grandTotal - prevPaid))}`);
          }
        }
        const settings = getSettingsMap3();
        const spyNo = nextSequenceForTable("supplier_payments", "payment_number", settings.prefix_supplier_payment || "SPY", 4, tx);
        const info = tx.prepare(
          `INSERT INTO supplier_payments (payment_number, supplier_id, purchase_id, payment_date, amount, method, reference_no, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(spyNo, parsed.data.supplier_id, parsed.data.purchase_id ?? null, parsed.data.payment_date, parsed.data.amount, parsed.data.method, parsed.data.reference_no, parsed.data.notes);
        let updatedPurchase;
        if (linkedPurchase) {
          const newPaid = linkedCountBefore === 0 && roundMoney(Number(linkedPurchase.paid_amount ?? 0)) > 0 ? roundMoney(Number(linkedPurchase.paid_amount) + parsed.data.amount) : roundMoney(
            Number(
              tx.prepare(`SELECT COALESCE(SUM(amount), 0) AS total_paid FROM supplier_payments WHERE purchase_id = ?`).get(Number(linkedPurchase.id))?.total_paid ?? 0
            )
          );
          const newRem = Math.max(0, roundMoney(Number(linkedPurchase.total_amount) - newPaid));
          tx.prepare(`UPDATE purchases SET paid_amount = ?, remaining_amount = ? WHERE id = ?`).run(newPaid, newRem, Number(linkedPurchase.id));
          const pRow = tx.prepare(
            `SELECT pu.*, COALESCE(NULLIF(s.company_name, ''), s.name) AS supplier_name,
                      (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.purchase_id = pu.id) AS linked_payments_count
               FROM purchases pu JOIN suppliers s ON s.id = pu.supplier_id WHERE pu.id = ?`
          ).get(Number(linkedPurchase.id));
          if (pRow) {
            updatedPurchase = attachPurchaseItems(tx, [pRow])[0];
          }
        }
        if (req.authUser) writeAuditLog(req.authUser, "CREATE", "SupplierPayment", spyNo, `Paid ${parsed.data.amount} to ${sup.name}`);
        const payment = tx.prepare(`SELECT * FROM supplier_payments WHERE id = ?`).get(Number(info.lastInsertRowid));
        return { payment, purchase: updatedPurchase };
      });
      res.status(201).json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg === "SUPPLIER_NOT_FOUND") {
        res.status(404).json({ error: "Supplier not found" });
        return;
      }
      if (msg === "PURCHASE_NOT_FOUND") {
        res.status(404).json({ error: "Selected purchase order does not belong to this supplier" });
        return;
      }
      if (msg === "PURCHASE_CANCELLED") {
        res.status(409).json({ error: "Cannot record payment against a cancelled purchase order" });
        return;
      }
      if (msg.startsWith("PAYMENT_EXCEEDS_REMAINING:")) {
        const remaining = msg.split(":")[1];
        res.status(400).json({ error: `Payment amount exceeds remaining balance (${remaining}).` });
        return;
      }
      res.status(500).json({ error: "Failed to record supplier payment" });
    }
  });
  router.get("/employees", (req, res) => {
    const perms = req.authUser?.permissions || [];
    const canSeeAllEmployees = req.authUser?.role_name === "Administrator" || perms.includes("employees.manage") || perms.includes("attendance.manage") || perms.includes("salaries.view") || perms.includes("leaves.manage") || perms.includes("overtime.manage");
    const db = getDb();
    const rawRows = canSeeAllEmployees ? db.prepare(
      `SELECT e.*, (SELECT COUNT(*) FROM employee_documents d WHERE d.employee_id = e.id) AS documents_count
             FROM employees e
             ORDER BY e.id DESC`
    ).all() : db.prepare(
      `SELECT e.*, (SELECT COUNT(*) FROM employee_documents d WHERE d.employee_id = e.id) AS documents_count
             FROM employees e
             WHERE e.linked_user_id = ?
             ORDER BY e.id DESC`
    ).all(req.authUser?.id ?? -1);
    const rows = rawRows.map((emp) => sanitizeEmployeeRow(emp, req.authUser, Number(emp.documents_count || 0)));
    res.json({ employees: rows });
  });
  router.get("/employees/:id/history", requireAnyPermission(["salaries.view", "employees.manage", "attendance.manage"]), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid employee ID" });
      return;
    }
    const db = getDb();
    const employee = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id);
    if (!employee) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    const perms = req.authUser?.permissions || [];
    const canSeeSalary = req.authUser?.role_name === "Administrator" || perms.includes("salaries.view");
    const salaries = canSeeSalary ? db.prepare(`SELECT * FROM salary_payments WHERE employee_id = ? ORDER BY payment_date DESC, id DESC`).all(id) : [];
    const reqMonth = String(req.query.month || "").trim();
    const monthKey = isValidMonthKey(reqMonth) ? reqMonth : toMonthKey();
    const { from, to } = getMonthDateBounds(monthKey);
    const employeeSchedule = getEmployeeDutySchedule(employee);
    const attendanceRecords = db.prepare(
      `SELECT * FROM attendance_records
         WHERE employee_id = ? AND attendance_date BETWEEN ? AND ?
         ORDER BY attendance_date DESC`
    ).all(id, from, to).map((rec) => {
      const metrics = calculateDailyAttendanceMetrics({
        checkIn: rec.check_in,
        checkOut: rec.check_out,
        schedule: employeeSchedule,
        currentStatus: rec.status
      });
      return {
        ...rec,
        late_minutes: metrics.lateMinutes,
        early_departure_minutes: metrics.earlyDepartureMinutes,
        overtime_minutes: metrics.overtimeMinutes,
        work_minutes: metrics.workMinutes,
        break_minutes: metrics.breakMinutes
      };
    });
    const attendanceSummary = summarizeAttendanceRecords(attendanceRecords, monthKey);
    const docsCount = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM employee_documents WHERE employee_id = ?`).get(id)?.c ?? 0
    );
    const safeEmployee = sanitizeEmployeeRow(employee, req.authUser, docsCount);
    res.json({
      employee: safeEmployee,
      schedule: employeeSchedule,
      salaries,
      attendance_month: monthKey,
      attendance_summary: attendanceSummary,
      attendance_records: attendanceRecords
    });
  });
  router.post("/employees", requirePermission("employees.manage"), (req, res) => {
    const parsed = employeeSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const employee = withTransaction((tx) => {
        const cleanPhone = parsed.data.phone.trim();
        const dup = cleanPhone ? tx.prepare(
          `SELECT id, employee_code, full_name FROM employees
                 WHERE lower(trim(full_name)) = lower(trim(?)) AND trim(phone) = ? LIMIT 1`
        ).get(parsed.data.full_name, cleanPhone) : tx.prepare(
          `SELECT id, employee_code, full_name FROM employees
                 WHERE lower(trim(full_name)) = lower(trim(?)) AND lower(trim(designation)) = lower(trim(?)) AND joining_date = ? LIMIT 1`
        ).get(parsed.data.full_name, parsed.data.designation, parsed.data.joining_date);
        if (dup) {
          throw new Error(`DUPLICATE_EMPLOYEE:${String(dup.employee_code)}`);
        }
        const requestedCode = parsed.data.employee_code ? parsed.data.employee_code.trim() : "";
        if (requestedCode) {
          const codeDup = tx.prepare(`SELECT id FROM employees WHERE lower(trim(employee_code)) = lower(trim(?)) LIMIT 1`).get(requestedCode);
          if (codeDup) {
            throw new Error(`DUPLICATE_CODE:${requestedCode}`);
          }
        }
        const code = requestedCode || nextSequenceForTable("employees", "employee_code", "EMP", 3, tx);
        const empStatus = parsed.data.employment_status ?? (parsed.data.is_active ? "Active" : "Inactive");
        const syncedActive = statusToIsActive(empStatus, parsed.data.is_active);
        const hasInitPolicy = parsed.data.custom_policy_enabled === 1 || parsed.data.working_days_per_month != null || parsed.data.overtime_divisor != null || parsed.data.late_deduction_divisor != null || parsed.data.paid_leave_deducts_salary != null || parsed.data.unpaid_leave_deducts_daily != null;
        const initCustomPolicy = hasInitPolicy ? 1 : 0;
        const info = tx.prepare(
          `INSERT INTO employees (
               employee_code, full_name, father_name, designation, department, phone, email, cnic, date_of_birth, address,
               monthly_salary, salary_type, emergency_contact, notes, joining_date, is_active, employment_status,
               custom_schedule_enabled, shift_start_time, shift_end_time,
               break_duration_minutes, grace_period_minutes, standard_working_hours,
               custom_policy_enabled, working_days_per_month, overtime_divisor, late_deduction_divisor,
               paid_leave_deducts_salary, unpaid_leave_deducts_daily
             )
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          code,
          parsed.data.full_name,
          parsed.data.father_name ?? "",
          parsed.data.designation,
          parsed.data.department,
          parsed.data.phone,
          parsed.data.email ?? "",
          parsed.data.cnic ?? "",
          parsed.data.date_of_birth ?? "",
          parsed.data.address,
          parsed.data.monthly_salary,
          parsed.data.salary_type,
          parsed.data.emergency_contact,
          parsed.data.notes,
          parsed.data.joining_date,
          syncedActive,
          empStatus,
          parsed.data.custom_schedule_enabled ?? 0,
          parsed.data.shift_start_time ?? "",
          parsed.data.shift_end_time ?? "",
          parsed.data.break_duration_minutes ?? null,
          parsed.data.grace_period_minutes ?? null,
          parsed.data.standard_working_hours ?? null,
          initCustomPolicy,
          initCustomPolicy ? parsed.data.working_days_per_month ?? null : null,
          initCustomPolicy ? parsed.data.overtime_divisor ?? null : null,
          initCustomPolicy ? parsed.data.late_deduction_divisor ?? null : null,
          initCustomPolicy ? parsed.data.paid_leave_deducts_salary ?? null : null,
          initCustomPolicy ? parsed.data.unpaid_leave_deducts_daily ?? null : null
        );
        const newId = Number(info.lastInsertRowid);
        const adminName = req.authUser?.username || "system";
        tx.prepare(
          `INSERT INTO employee_profile_logs (employee_id, action, changes_json, reason, edited_by)
           VALUES (?, 'PROFILE_CREATE', ?, 'Employee created', ?)`
        ).run(
          newId,
          JSON.stringify([
            { field: "full_name", label: "Full Name", old_value: "\u2014", new_value: parsed.data.full_name },
            { field: "designation", label: "Designation", old_value: "\u2014", new_value: parsed.data.designation },
            { field: "employment_status", label: "Employment Status", old_value: "\u2014", new_value: empStatus }
          ]),
          adminName
        );
        if (req.authUser) writeAuditLog(req.authUser, "CREATE", "Employee", code, `Added employee ${parsed.data.full_name}`);
        return tx.prepare(`SELECT * FROM employees WHERE id = ?`).get(newId);
      });
      res.status(201).json({ employee: sanitizeEmployeeRow(employee, req.authUser, 0) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.startsWith("DUPLICATE_CODE:")) {
        const dupCode = msg.split(":")[1] || "";
        res.status(409).json({ error: `Employee ID "${dupCode}" is already in use.` });
        return;
      }
      if (msg.startsWith("DUPLICATE_EMPLOYEE:")) {
        const dupCode = msg.split(":")[1] || "";
        res.status(409).json({ error: `An employee with the same details already exists (${dupCode}). Duplicate employee records are blocked.` });
        return;
      }
      res.status(500).json({ error: "Failed to create employee." });
    }
  });
  router.put("/employees/:id", requirePermission("employees.manage"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid employee ID" });
      return;
    }
    const parsed = employeeSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const existing = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id);
    if (!existing) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    const nextCode = parsed.data.employee_code ? parsed.data.employee_code.trim() : String(existing.employee_code || "");
    if (nextCode.toLowerCase() !== String(existing.employee_code || "").toLowerCase()) {
      const codeDup = db.prepare(`SELECT id FROM employees WHERE id != ? AND lower(trim(employee_code)) = lower(trim(?)) LIMIT 1`).get(id, nextCode);
      if (codeDup) {
        res.status(409).json({ error: `Employee ID "${nextCode}" is already assigned to another employee.` });
        return;
      }
    }
    const cleanPhone = parsed.data.phone.trim();
    if (cleanPhone) {
      const dup = db.prepare(
        `SELECT employee_code FROM employees
           WHERE id != ? AND lower(trim(full_name)) = lower(trim(?)) AND trim(phone) = ? LIMIT 1`
      ).get(id, parsed.data.full_name, cleanPhone);
      if (dup) {
        res.status(409).json({ error: `Another employee with the same name and phone already exists (${String(dup.employee_code)}).` });
        return;
      }
    }
    const hasSchedulePayload = "custom_schedule_enabled" in (req.body || {}) || "shift_start_time" in (req.body || {}) || "shift_end_time" in (req.body || {});
    const prevStatus = normalizeEmploymentStatus(existing.employment_status, existing.is_active);
    const nextStatus = parsed.data.employment_status ? parsed.data.employment_status : parsed.data.is_active === 0 && (prevStatus === "Active" || prevStatus === "On Leave") ? "Inactive" : parsed.data.is_active === 1 && prevStatus !== "Active" && prevStatus !== "On Leave" ? "Active" : prevStatus;
    const syncedActive = statusToIsActive(nextStatus, parsed.data.is_active);
    const nextFatherName = "father_name" in (req.body || {}) ? parsed.data.father_name ?? "" : String(existing.father_name ?? "");
    const nextEmail = "email" in (req.body || {}) ? parsed.data.email ?? "" : String(existing.email ?? "");
    const nextCnic = "cnic" in (req.body || {}) ? parsed.data.cnic ?? "" : String(existing.cnic ?? "");
    const nextDob = "date_of_birth" in (req.body || {}) ? parsed.data.date_of_birth ?? "" : String(existing.date_of_birth ?? "");
    db.prepare(
      `UPDATE employees
       SET employee_code = ?, full_name = ?, father_name = ?, designation = ?, department = ?, phone = ?,
           email = ?, cnic = ?, date_of_birth = ?, address = ?,
           monthly_salary = ?, salary_type = ?, emergency_contact = ?, notes = ?,
           joining_date = ?, is_active = ?, employment_status = ?,
           custom_schedule_enabled = ?, shift_start_time = ?, shift_end_time = ?,
           break_duration_minutes = ?, grace_period_minutes = ?, standard_working_hours = ?
       WHERE id = ?`
    ).run(
      nextCode,
      parsed.data.full_name,
      nextFatherName,
      parsed.data.designation,
      parsed.data.department,
      parsed.data.phone,
      nextEmail,
      nextCnic,
      nextDob,
      parsed.data.address,
      parsed.data.monthly_salary,
      parsed.data.salary_type,
      parsed.data.emergency_contact,
      parsed.data.notes,
      parsed.data.joining_date,
      syncedActive,
      nextStatus,
      hasSchedulePayload ? parsed.data.custom_schedule_enabled ? 1 : 0 : Number(existing.custom_schedule_enabled ?? 0),
      hasSchedulePayload ? parsed.data.shift_start_time ?? "" : String(existing.shift_start_time ?? ""),
      hasSchedulePayload ? parsed.data.shift_end_time ?? "" : String(existing.shift_end_time ?? ""),
      hasSchedulePayload ? parsed.data.break_duration_minutes ?? null : existing.break_duration_minutes !== null && existing.break_duration_minutes !== void 0 ? Number(existing.break_duration_minutes) : null,
      hasSchedulePayload ? parsed.data.grace_period_minutes ?? null : existing.grace_period_minutes !== null && existing.grace_period_minutes !== void 0 ? Number(existing.grace_period_minutes) : null,
      hasSchedulePayload ? parsed.data.standard_working_hours ?? null : existing.standard_working_hours !== null && existing.standard_working_hours !== void 0 ? Number(existing.standard_working_hours) : null,
      id
    );
    const diffs = diffProfileFields(
      { ...existing, employment_status: prevStatus },
      {
        employee_code: nextCode,
        full_name: parsed.data.full_name,
        father_name: nextFatherName,
        phone: parsed.data.phone,
        email: nextEmail,
        cnic: nextCnic,
        date_of_birth: nextDob,
        address: parsed.data.address,
        joining_date: parsed.data.joining_date,
        designation: parsed.data.designation,
        department: parsed.data.department,
        monthly_salary: parsed.data.monthly_salary,
        salary_type: parsed.data.salary_type,
        employment_status: nextStatus,
        emergency_contact: parsed.data.emergency_contact,
        notes: parsed.data.notes
      }
    );
    if (diffs.length > 0) {
      writeEmployeeProfileLog(id, "PROFILE_UPDATE", diffs, parsed.data.edit_reason || "Employee updated", req.authUser?.username || "system");
    }
    if (req.authUser) writeAuditLog(req.authUser, "UPDATE", "Employee", nextCode, `Updated employee ${parsed.data.full_name}`);
    const updatedEmp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id);
    const docsCount = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM employee_documents WHERE employee_id = ?`).get(id)?.c ?? 0
    );
    res.json({ employee: sanitizeEmployeeRow(updatedEmp, req.authUser, docsCount) });
  });
  router.put("/employees/:id/schedule", requireAnyPermission(["settings.manage", "employees.manage", "attendance.manage"]), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid employee ID" });
      return;
    }
    const parsed = employeeScheduleSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const existing = db.prepare(`SELECT id, employee_code, full_name FROM employees WHERE id = ?`).get(id);
    if (!existing) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    db.prepare(
      `UPDATE employees
       SET custom_schedule_enabled = ?,
           shift_start_time = ?,
           shift_end_time = ?,
           break_duration_minutes = ?,
           grace_period_minutes = ?,
           standard_working_hours = ?
       WHERE id = ?`
    ).run(
      parsed.data.custom_schedule_enabled,
      parsed.data.custom_schedule_enabled ? parsed.data.shift_start_time : "",
      parsed.data.custom_schedule_enabled ? parsed.data.shift_end_time : "",
      parsed.data.custom_schedule_enabled ? parsed.data.break_duration_minutes : null,
      parsed.data.custom_schedule_enabled ? parsed.data.grace_period_minutes : null,
      parsed.data.custom_schedule_enabled ? parsed.data.standard_working_hours : null,
      id
    );
    if (req.authUser) {
      writeAuditLog(
        req.authUser,
        "UPDATE",
        "EmployeeSchedule",
        existing.employee_code,
        parsed.data.custom_schedule_enabled ? `Set custom duty schedule for ${existing.full_name} (${parsed.data.shift_start_time || "default"} - ${parsed.data.shift_end_time || "default"})` : `Reset ${existing.full_name} to default company duty schedule`
      );
    }
    const updatedEmp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id);
    res.json({ employee: sanitizeEmployeeRow(updatedEmp, req.authUser) });
  });
  const ATTENDANCE_ACCESS = ["attendance.manage", "employees.manage", "salaries.view"];
  function normalizeLeaveType(status, leaveType) {
    if (status !== "Leave") return "None";
    return leaveType === "Unpaid" ? "Unpaid" : "Paid";
  }
  function getEmployeeDutySchedule(emp) {
    const defaults = extractAttendanceSettings(getSettingsMap3());
    return resolveEmployeeDutySchedule(emp, defaults);
  }
  function computeStoredMetrics(emp, status, checkIn, checkOut) {
    const schedule = getEmployeeDutySchedule(emp);
    return calculateDailyAttendanceMetrics({
      checkIn,
      checkOut,
      schedule,
      currentStatus: status
    });
  }
  function insertAttendanceEditLog(db, entry) {
    db.prepare(
      `INSERT INTO attendance_edit_logs (
         attendance_id, employee_id, attendance_date,
         previous_status, new_status,
         previous_check_in, new_check_in,
         previous_check_out, new_check_out,
         reason, edited_by, edited_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
    ).run(
      entry.attendance_id,
      entry.employee_id,
      entry.attendance_date,
      entry.previous_status,
      entry.new_status,
      entry.previous_check_in,
      entry.new_check_in,
      entry.previous_check_out,
      entry.new_check_out,
      entry.reason,
      entry.edited_by
    );
  }
  router.get("/attendance/dashboard", requireAnyPermission(ATTENDANCE_ACCESS), (req, res) => {
    const rawDate = String(req.query.date || "").trim();
    const targetDate = isValidIsoDate(rawDate) ? rawDate : (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
    const db = getDb();
    const activeEmpCount = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM employees WHERE is_active = 1`).get()?.c ?? 0
    );
    const grouped = db.prepare(
      `SELECT ar.status, ar.leave_type, COUNT(*) AS cnt
         FROM attendance_records ar
         JOIN employees e ON e.id = ar.employee_id
         WHERE ar.attendance_date = ? AND e.is_active = 1
         GROUP BY ar.status, ar.leave_type`
    ).all(targetDate);
    let present = 0;
    let absent = 0;
    let halfDay = 0;
    let onLeave = 0;
    let paidLeave = 0;
    let unpaidLeave = 0;
    let holiday = 0;
    for (const row of grouped) {
      const c = Number(row.cnt || 0);
      if (row.status === "Present") present += c;
      else if (row.status === "Absent") absent += c;
      else if (row.status === "Half Day") halfDay += c;
      else if (row.status === "Leave") {
        onLeave += c;
        if (row.leave_type === "Unpaid") unpaidLeave += c;
        else paidLeave += c;
      } else if (row.status === "Holiday") holiday += c;
    }
    const timingAgg = db.prepare(
      `SELECT
           SUM(CASE WHEN ar.late_minutes > 0 THEN 1 ELSE 0 END) AS late_count,
           SUM(CASE WHEN ar.overtime_minutes > 0 THEN 1 ELSE 0 END) AS overtime_count,
           SUM(CASE WHEN trim(COALESCE(ar.check_in, '')) != '' AND trim(COALESCE(ar.check_out, '')) = '' AND ar.status IN ('Present', 'Half Day') THEN 1 ELSE 0 END) AS checked_in_now,
           SUM(CASE WHEN ar.is_manual_edit = 1 THEN 1 ELSE 0 END) AS manual_edit_count
         FROM attendance_records ar
         JOIN employees e ON e.id = ar.employee_id
         WHERE ar.attendance_date = ? AND e.is_active = 1`
    ).get(targetDate);
    const markedTotal = present + absent + halfDay + onLeave + holiday;
    res.json({
      date: targetDate,
      total_employees: activeEmpCount,
      present,
      absent,
      on_leave: onLeave,
      paid_leave: paidLeave,
      unpaid_leave: unpaidLeave,
      half_day: halfDay,
      holiday,
      marked_total: markedTotal,
      unmarked: Math.max(0, activeEmpCount - markedTotal),
      late_count: Number(timingAgg?.late_count || 0),
      overtime_count: Number(timingAgg?.overtime_count || 0),
      checked_in_now: Number(timingAgg?.checked_in_now || 0),
      manual_edit_count: Number(timingAgg?.manual_edit_count || 0)
    });
  });
  router.get("/attendance", requireAnyPermission(ATTENDANCE_ACCESS), (req, res) => {
    const rawDate = String(req.query.date || "").trim();
    const targetDate = isValidIsoDate(rawDate) ? rawDate : (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
    const search = String(req.query.search || "").trim().toLowerCase();
    const department = String(req.query.department || "").trim();
    const statusFilter = String(req.query.status || "all").trim();
    const includeInactive = String(req.query.include_inactive || "0") === "1";
    const db = getDb();
    const conditions = [];
    const params = [targetDate];
    if (!includeInactive) {
      conditions.push(`(e.is_active = 1 OR ar.id IS NOT NULL)`);
    }
    if (search) {
      const like = `%${search}%`;
      conditions.push(`(lower(e.full_name) LIKE ? OR lower(e.employee_code) LIKE ? OR lower(e.designation) LIKE ? OR lower(e.department) LIKE ? OR lower(e.phone) LIKE ?)`);
      params.push(like, like, like, like, like);
    }
    if (department && department !== "all") {
      conditions.push(`lower(e.department) = lower(?)`);
      params.push(department);
    }
    if (statusFilter && statusFilter !== "all") {
      if (statusFilter === "Unmarked") {
        conditions.push(`ar.id IS NULL`);
      } else if (statusFilter === "Late") {
        conditions.push(`ar.late_minutes > 0`);
      } else if (statusFilter === "Overtime") {
        conditions.push(`ar.overtime_minutes > 0`);
      } else {
        conditions.push(`ar.status = ?`);
        params.push(statusFilter);
      }
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const attendanceDefaults = extractAttendanceSettings(getSettingsMap3());
    const rawRows = db.prepare(
      `SELECT
           e.id AS employee_id,
           e.employee_code,
           e.full_name,
           e.designation,
           e.department,
           e.phone,
           e.salary_type,
           e.is_active,
           e.custom_schedule_enabled,
           e.shift_start_time,
           e.shift_end_time,
           e.break_duration_minutes,
           e.grace_period_minutes,
           e.standard_working_hours,
           ar.id AS attendance_id,
           ar.attendance_date,
           ar.status,
           ar.leave_type,
           ar.check_in,
           ar.check_out,
           ar.late_minutes,
           ar.early_departure_minutes,
           ar.overtime_minutes,
           ar.work_minutes,
           ar.break_minutes,
           ar.is_manual_edit,
           ar.last_edited_by,
           ar.last_edited_at,
           ar.edit_reason,
           ar.notes,
           ar.marked_by,
           ar.updated_at
         FROM employees e
         LEFT JOIN attendance_records ar
           ON ar.employee_id = e.id AND ar.attendance_date = ?
         ${where}
         ORDER BY e.is_active DESC, e.employee_code ASC, e.full_name ASC`
    ).all(...params);
    const rows = rawRows.map((r) => {
      if (!r.attendance_id) return r;
      const schedule = resolveEmployeeDutySchedule(r, attendanceDefaults);
      const metrics = calculateDailyAttendanceMetrics({
        checkIn: String(r.check_in || ""),
        checkOut: String(r.check_out || ""),
        schedule,
        currentStatus: String(r.status || "Present")
      });
      return {
        ...r,
        late_minutes: metrics.lateMinutes,
        early_departure_minutes: metrics.earlyDepartureMinutes,
        overtime_minutes: metrics.overtimeMinutes,
        work_minutes: metrics.workMinutes,
        break_minutes: metrics.breakMinutes
      };
    });
    const departments = db.prepare(`SELECT DISTINCT department FROM employees WHERE trim(department) != '' ORDER BY department ASC`).all().map((d) => d.department);
    res.json({ date: targetDate, records: rows, departments, attendance_settings: attendanceDefaults });
  });
  router.post("/attendance/check-in", requireAnyPermission(["attendance.manage", "employees.manage"]), (req, res) => {
    const parsed = attendanceCheckInSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(parsed.data.employee_id);
    if (!emp) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    const checkInTime = parsed.data.time || getCurrentTimeHHMM();
    const actor = req.authUser?.username || "system";
    const existing = db.prepare(`SELECT * FROM attendance_records WHERE employee_id = ? AND attendance_date = ?`).get(parsed.data.employee_id, parsed.data.attendance_date);
    if (existing?.check_in) {
      res.status(409).json({ error: `${emp.full_name} is already checked in on ${parsed.data.attendance_date}. Use Manual Edit to change the time.` });
      return;
    }
    const nextCheckOut = existing?.check_out || "";
    const metrics = computeStoredMetrics(emp, "Present", checkInTime, nextCheckOut);
    const nextNotes = parsed.data.notes || existing?.notes || "";
    db.prepare(
      `INSERT INTO attendance_records (
         employee_id, attendance_date, status, leave_type, check_in, check_out,
         late_minutes, early_departure_minutes, overtime_minutes, work_minutes, break_minutes,
         notes, marked_by, updated_at
       ) VALUES (?, ?, 'Present', 'None', ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(employee_id, attendance_date) DO UPDATE SET
         status = 'Present',
         leave_type = 'None',
         check_in = excluded.check_in,
         check_out = excluded.check_out,
         late_minutes = excluded.late_minutes,
         early_departure_minutes = excluded.early_departure_minutes,
         overtime_minutes = excluded.overtime_minutes,
         work_minutes = excluded.work_minutes,
         break_minutes = excluded.break_minutes,
         notes = excluded.notes,
         marked_by = excluded.marked_by,
         updated_at = datetime('now')`
    ).run(
      parsed.data.employee_id,
      parsed.data.attendance_date,
      checkInTime,
      nextCheckOut,
      metrics.lateMinutes,
      metrics.earlyDepartureMinutes,
      metrics.overtimeMinutes,
      metrics.workMinutes,
      metrics.breakMinutes,
      nextNotes,
      actor
    );
    const saved = db.prepare(`SELECT * FROM attendance_records WHERE employee_id = ? AND attendance_date = ?`).get(parsed.data.employee_id, parsed.data.attendance_date);
    if (req.authUser) {
      writeAuditLog(
        req.authUser,
        "CHECK_IN",
        "Attendance",
        `${emp.employee_code}-${parsed.data.attendance_date}`,
        `Checked in ${emp.full_name} at ${checkInTime}${metrics.lateMinutes > 0 ? ` (Late ${metrics.lateMinutes}m)` : ""}`
      );
    }
    res.json({ record: saved, metrics });
  });
  router.post("/attendance/check-out", requireAnyPermission(["attendance.manage", "employees.manage"]), (req, res) => {
    const parsed = attendanceCheckOutSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(parsed.data.employee_id);
    if (!emp) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    const existing = db.prepare(`SELECT * FROM attendance_records WHERE employee_id = ? AND attendance_date = ?`).get(parsed.data.employee_id, parsed.data.attendance_date);
    if (!existing || !existing.check_in) {
      res.status(400).json({ error: `${emp.full_name} must check in before checking out.` });
      return;
    }
    const checkOutTime = parsed.data.time || getCurrentTimeHHMM();
    const [inH, inM] = existing.check_in.split(":").map(Number);
    const [outH, outM] = checkOutTime.split(":").map(Number);
    if (outH * 60 + outM <= inH * 60 + inM) {
      res.status(400).json({ error: "Check-out time must be later than check-in time. Use Manual Edit to adjust times." });
      return;
    }
    const metrics = computeStoredMetrics(emp, existing.status || "Present", existing.check_in, checkOutTime);
    const nextStatus = metrics.suggestedStatus;
    const nextNotes = parsed.data.notes !== void 0 ? parsed.data.notes : existing.notes || "";
    const actor = req.authUser?.username || "system";
    db.prepare(
      `UPDATE attendance_records
       SET status = ?,
           check_out = ?,
           late_minutes = ?,
           early_departure_minutes = ?,
           overtime_minutes = ?,
           work_minutes = ?,
           break_minutes = ?,
           notes = ?,
           marked_by = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      nextStatus,
      checkOutTime,
      metrics.lateMinutes,
      metrics.earlyDepartureMinutes,
      metrics.overtimeMinutes,
      metrics.workMinutes,
      metrics.breakMinutes,
      nextNotes,
      actor,
      existing.id
    );
    const updated = db.prepare(`SELECT * FROM attendance_records WHERE id = ?`).get(existing.id);
    if (req.authUser) {
      writeAuditLog(
        req.authUser,
        "CHECK_OUT",
        "Attendance",
        `${emp.employee_code}-${parsed.data.attendance_date}`,
        `Checked out ${emp.full_name} at ${checkOutTime} (Worked ${metrics.workMinutes}m${metrics.overtimeMinutes > 0 ? `, OT ${metrics.overtimeMinutes}m` : ""})`
      );
    }
    res.json({ record: updated, metrics });
  });
  router.get("/attendance/edit-logs", requireAnyPermission(ATTENDANCE_ACCESS), (req, res) => {
    const db = getDb();
    const empId = req.query.employee_id ? parseId4(String(req.query.employee_id)) : null;
    const targetDate = String(req.query.date || "").trim();
    const attendanceId = req.query.attendance_id ? parseId4(String(req.query.attendance_id)) : null;
    const conditions = [];
    const params = [];
    if (attendanceId) {
      conditions.push(`l.attendance_id = ?`);
      params.push(attendanceId);
    }
    if (empId) {
      conditions.push(`l.employee_id = ?`);
      params.push(empId);
    }
    if (isValidIsoDate(targetDate)) {
      conditions.push(`l.attendance_date = ?`);
      params.push(targetDate);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const logs = db.prepare(
      `SELECT l.*, e.full_name AS employee_name, e.employee_code
         FROM attendance_edit_logs l
         LEFT JOIN employees e ON e.id = l.employee_id
         ${where}
         ORDER BY l.edited_at DESC, l.id DESC
         LIMIT 100`
    ).all(...params);
    res.json({ logs });
  });
  router.post("/attendance", requireAnyPermission(["attendance.manage", "employees.manage"]), (req, res) => {
    const parsed = attendanceEntrySchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(parsed.data.employee_id);
    if (!emp) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    const leaveType = normalizeLeaveType(parsed.data.status, parsed.data.leave_type);
    const checkIn = parsed.data.status === "Absent" || parsed.data.status === "Leave" || parsed.data.status === "Holiday" ? "" : parsed.data.check_in;
    const checkOut = parsed.data.status === "Absent" || parsed.data.status === "Leave" || parsed.data.status === "Holiday" ? "" : parsed.data.check_out;
    const actor = req.authUser?.username || "system";
    const existing = db.prepare(`SELECT * FROM attendance_records WHERE employee_id = ? AND attendance_date = ?`).get(parsed.data.employee_id, parsed.data.attendance_date);
    const monthKeyForLock = parsed.data.attendance_date.slice(0, 7);
    const lockedSalary = db.prepare(`SELECT id FROM salary_payments WHERE employee_id = ? AND month_key = ? AND COALESCE(is_locked, 0) = 1 LIMIT 1`).get(parsed.data.employee_id, monthKeyForLock);
    if (lockedSalary) {
      res.status(409).json({ error: `Cannot modify attendance for ${monthKeyForLock} because payroll for this employee is locked. Unlock the salary record first.` });
      return;
    }
    const baseMetrics = computeStoredMetrics(emp, parsed.data.status, checkIn, checkOut);
    const metrics = {
      ...baseMetrics,
      lateMinutes: parsed.data.override_late_minutes !== void 0 && parsed.data.override_late_minutes !== null ? Math.max(0, Math.round(parsed.data.override_late_minutes)) : baseMetrics.lateMinutes,
      overtimeMinutes: parsed.data.override_overtime_minutes !== void 0 && parsed.data.override_overtime_minutes !== null ? Math.max(0, Math.round(parsed.data.override_overtime_minutes)) : baseMetrics.overtimeMinutes
    };
    const isManualEdit = Boolean(parsed.data.manual_edit) || parsed.data.override_late_minutes !== void 0 || parsed.data.override_overtime_minutes !== void 0 || Boolean(
      existing && (existing.check_in !== checkIn || existing.check_out !== checkOut || existing.status !== parsed.data.status)
    );
    const editReason = parsed.data.edit_reason || "";
    db.prepare(
      `INSERT INTO attendance_records (
         employee_id, attendance_date, status, leave_type, check_in, check_out,
         late_minutes, early_departure_minutes, overtime_minutes, work_minutes, break_minutes,
         is_manual_edit, last_edited_by, last_edited_at, edit_reason,
         notes, marked_by, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(employee_id, attendance_date) DO UPDATE SET
         status = excluded.status,
         leave_type = excluded.leave_type,
         check_in = excluded.check_in,
         check_out = excluded.check_out,
         late_minutes = excluded.late_minutes,
         early_departure_minutes = excluded.early_departure_minutes,
         overtime_minutes = excluded.overtime_minutes,
         work_minutes = excluded.work_minutes,
         break_minutes = excluded.break_minutes,
         is_manual_edit = CASE WHEN excluded.is_manual_edit = 1 THEN 1 ELSE attendance_records.is_manual_edit END,
         last_edited_by = CASE WHEN excluded.is_manual_edit = 1 THEN excluded.last_edited_by ELSE attendance_records.last_edited_by END,
         last_edited_at = CASE WHEN excluded.is_manual_edit = 1 THEN excluded.last_edited_at ELSE attendance_records.last_edited_at END,
         edit_reason = CASE WHEN excluded.is_manual_edit = 1 AND excluded.edit_reason != '' THEN excluded.edit_reason ELSE attendance_records.edit_reason END,
         notes = excluded.notes,
         marked_by = excluded.marked_by,
         updated_at = datetime('now')`
    ).run(
      parsed.data.employee_id,
      parsed.data.attendance_date,
      parsed.data.status,
      leaveType,
      checkIn,
      checkOut,
      metrics.lateMinutes,
      metrics.earlyDepartureMinutes,
      metrics.overtimeMinutes,
      metrics.workMinutes,
      metrics.breakMinutes,
      isManualEdit ? 1 : 0,
      isManualEdit ? actor : "",
      isManualEdit ? (/* @__PURE__ */ new Date()).toISOString() : null,
      editReason,
      parsed.data.notes,
      actor
    );
    const saved = db.prepare(`SELECT * FROM attendance_records WHERE employee_id = ? AND attendance_date = ?`).get(parsed.data.employee_id, parsed.data.attendance_date);
    if (isManualEdit) {
      insertAttendanceEditLog(db, {
        attendance_id: saved.id,
        employee_id: parsed.data.employee_id,
        attendance_date: parsed.data.attendance_date,
        previous_status: existing?.status || "",
        new_status: parsed.data.status,
        previous_check_in: existing?.check_in || "",
        new_check_in: checkIn,
        previous_check_out: existing?.check_out || "",
        new_check_out: checkOut,
        reason: editReason || parsed.data.notes || "Manual attendance entry/edit",
        edited_by: actor
      });
    }
    if (req.authUser) {
      writeAuditLog(
        req.authUser,
        isManualEdit ? "MANUAL_EDIT" : "UPSERT",
        "Attendance",
        `${String(emp.employee_code)}-${parsed.data.attendance_date}`,
        `Marked ${String(emp.full_name)} as ${parsed.data.status}${leaveType !== "None" ? ` (${leaveType})` : ""} on ${parsed.data.attendance_date}${editReason ? ` \u2014 Reason: ${editReason}` : ""}`
      );
    }
    let draftPayrollRecalculated = false;
    const draftSal = db.prepare(
      `SELECT * FROM salary_payments
         WHERE employee_id = ? AND month_key = ? AND COALESCE(is_locked, 0) = 0 AND COALESCE(approval_status, 'Draft') = 'Draft'
         LIMIT 1`
    ).get(parsed.data.employee_id, monthKeyForLock);
    if (draftSal) {
      try {
        const empFull = emp;
        const comp = resolveSalaryComputation(
          db,
          {
            employee_id: parsed.data.employee_id,
            month_label: String(draftSal.month_label || ""),
            month_key: monthKeyForLock,
            salary_type: draftSal.salary_type || void 0,
            working_days: Number(draftSal.working_days || 30) || void 0,
            base_salary: Number(draftSal.base_salary || empFull.monthly_salary || 0),
            late_deduction: Number(draftSal.late_deduction_manual || 0) === 1 ? Number(draftSal.late_deduction || 0) : void 0,
            late_deduction_manual: Number(draftSal.late_deduction_manual || 0) === 1,
            ot_amount: Number(draftSal.ot_manual || 0) === 1 ? Number(draftSal.ot_amount || 0) : void 0,
            ot_manual: Number(draftSal.ot_manual || 0) === 1,
            leave_deduction: Number(draftSal.leave_deduction_manual || 0) === 1 ? Number(draftSal.leave_deduction || 0) : void 0,
            leave_deduction_manual: Number(draftSal.leave_deduction_manual || 0) === 1,
            other_allowances: Number(draftSal.other_allowances || 0),
            other_deductions: Number(draftSal.other_deductions || 0),
            advance_amount: Number(draftSal.advance_amount || 0),
            deductions: Number(draftSal.deductions || 0),
            bonus: Number(draftSal.bonus || 0),
            manual_adjustment: Number(draftSal.manual_adjustment || 0),
            adjustment_reason: String(draftSal.adjustment_reason || ""),
            recalculate_from_attendance: true,
            use_advanced_formula: true,
            amount: Number(draftSal.amount || 0),
            payment_date: String(draftSal.payment_date || (/* @__PURE__ */ new Date()).toISOString().slice(0, 10)),
            payment_method: String(draftSal.payment_method || "Bank Transfer"),
            notes: String(draftSal.notes || "")
          },
          empFull
        );
        db.prepare(
          `UPDATE salary_payments
           SET present_days = ?, absent_days = ?, half_days = ?, paid_leave_days = ?, unpaid_leave_days = ?, holiday_days = ?,
               late_minutes = ?, late_deduction_rate = ?, late_deduction = ?,
               ot_hours = ?, ot_rate = ?, ot_amount = ?,
               leave_deduction = ?, attendance_deduction = ?, calculated_payable = ?,
               net_salary = ?, remaining_salary = ?, status = ?, policy_snapshot_json = ?, updated_at = datetime('now')
           WHERE id = ? AND COALESCE(is_locked, 0) = 0`
        ).run(
          comp.presentDays,
          comp.absentDays,
          comp.halfDays,
          comp.paidLeaveDays,
          comp.unpaidLeaveDays,
          comp.holidayDays,
          comp.lateMinutes,
          comp.lateDeductionRate,
          comp.lateDeduction,
          comp.otHours,
          comp.otRate,
          comp.otAmount,
          comp.leaveDeduction,
          comp.attendanceDeduction,
          comp.calculatedPayable,
          comp.netSalary,
          comp.remainingSalary,
          comp.status,
          comp.policySnapshotJson || String(draftSal.policy_snapshot_json || "{}"),
          Number(draftSal.id)
        );
        draftPayrollRecalculated = true;
      } catch {
      }
    }
    res.status(200).json({ record: saved, metrics, draft_payroll_recalculated: draftPayrollRecalculated });
  });
  router.post("/attendance/bulk", requireAnyPermission(["attendance.manage", "employees.manage"]), (req, res) => {
    const parsed = attendanceBulkSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const actor = req.authUser?.username || "system";
    const attendanceDefaults = extractAttendanceSettings(getSettingsMap3());
    try {
      const savedCount = withTransaction((tx) => {
        const getEmp = tx.prepare(`SELECT * FROM employees WHERE id = ?`);
        const upsert = tx.prepare(
          `INSERT INTO attendance_records (
             employee_id, attendance_date, status, leave_type, check_in, check_out,
             late_minutes, early_departure_minutes, overtime_minutes, work_minutes, break_minutes,
             notes, marked_by, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
           ON CONFLICT(employee_id, attendance_date) DO UPDATE SET
             status = excluded.status,
             leave_type = excluded.leave_type,
             check_in = excluded.check_in,
             check_out = excluded.check_out,
             late_minutes = excluded.late_minutes,
             early_departure_minutes = excluded.early_departure_minutes,
             overtime_minutes = excluded.overtime_minutes,
             work_minutes = excluded.work_minutes,
             break_minutes = excluded.break_minutes,
             notes = excluded.notes,
             marked_by = excluded.marked_by,
             updated_at = datetime('now')`
        );
        const bulkMonthKey = parsed.data.attendance_date.slice(0, 7);
        const lockedCheck = tx.prepare(
          `SELECT id FROM salary_payments WHERE employee_id = ? AND month_key = ? AND COALESCE(is_locked, 0) = 1 LIMIT 1`
        );
        let count = 0;
        const skippedLockedIds = [];
        const touchedEmps = [];
        for (const entry of parsed.data.entries) {
          const emp = getEmp.get(entry.employee_id);
          if (!emp) continue;
          if (lockedCheck.get(entry.employee_id, bulkMonthKey)) {
            skippedLockedIds.push(entry.employee_id);
            continue;
          }
          const leaveType = normalizeLeaveType(entry.status, entry.leave_type);
          const clearTimes = entry.status === "Absent" || entry.status === "Leave" || entry.status === "Holiday";
          const ci = clearTimes ? "" : entry.check_in;
          const co = clearTimes ? "" : entry.check_out;
          const schedule = resolveEmployeeDutySchedule(emp, attendanceDefaults);
          const metrics = calculateDailyAttendanceMetrics({
            checkIn: ci,
            checkOut: co,
            schedule,
            currentStatus: entry.status
          });
          upsert.run(
            entry.employee_id,
            parsed.data.attendance_date,
            entry.status,
            leaveType,
            ci,
            co,
            metrics.lateMinutes,
            metrics.earlyDepartureMinutes,
            metrics.overtimeMinutes,
            metrics.workMinutes,
            metrics.breakMinutes,
            entry.notes,
            actor
          );
          touchedEmps.push(emp);
          count += 1;
        }
        const getDraft = tx.prepare(
          `SELECT * FROM salary_payments
           WHERE employee_id = ? AND month_key = ? AND COALESCE(is_locked, 0) = 0 AND COALESCE(approval_status, 'Draft') = 'Draft'
           LIMIT 1`
        );
        for (const emp of touchedEmps) {
          const draftSal = getDraft.get(emp.id, bulkMonthKey);
          if (!draftSal) continue;
          try {
            const comp = resolveSalaryComputation(
              tx,
              {
                employee_id: emp.id,
                month_label: String(draftSal.month_label || ""),
                month_key: bulkMonthKey,
                salary_type: draftSal.salary_type || void 0,
                working_days: Number(draftSal.working_days || 30) || void 0,
                base_salary: Number(draftSal.base_salary || emp.monthly_salary || 0),
                late_deduction: Number(draftSal.late_deduction_manual || 0) === 1 ? Number(draftSal.late_deduction || 0) : void 0,
                late_deduction_manual: Number(draftSal.late_deduction_manual || 0) === 1,
                ot_amount: Number(draftSal.ot_manual || 0) === 1 ? Number(draftSal.ot_amount || 0) : void 0,
                ot_manual: Number(draftSal.ot_manual || 0) === 1,
                leave_deduction: Number(draftSal.leave_deduction_manual || 0) === 1 ? Number(draftSal.leave_deduction || 0) : void 0,
                leave_deduction_manual: Number(draftSal.leave_deduction_manual || 0) === 1,
                other_allowances: Number(draftSal.other_allowances || 0),
                other_deductions: Number(draftSal.other_deductions || 0),
                advance_amount: Number(draftSal.advance_amount || 0),
                deductions: Number(draftSal.deductions || 0),
                bonus: Number(draftSal.bonus || 0),
                manual_adjustment: Number(draftSal.manual_adjustment || 0),
                adjustment_reason: String(draftSal.adjustment_reason || ""),
                recalculate_from_attendance: true,
                use_advanced_formula: true,
                amount: Number(draftSal.amount || 0),
                payment_date: String(draftSal.payment_date || (/* @__PURE__ */ new Date()).toISOString().slice(0, 10)),
                payment_method: String(draftSal.payment_method || "Bank Transfer"),
                notes: String(draftSal.notes || "")
              },
              emp
            );
            tx.prepare(
              `UPDATE salary_payments
               SET present_days = ?, absent_days = ?, half_days = ?, paid_leave_days = ?, unpaid_leave_days = ?, holiday_days = ?,
                   late_minutes = ?, late_deduction_rate = ?, late_deduction = ?,
                   ot_hours = ?, ot_rate = ?, ot_amount = ?,
                   leave_deduction = ?, attendance_deduction = ?, calculated_payable = ?,
                   net_salary = ?, remaining_salary = ?, status = ?, policy_snapshot_json = ?, updated_at = datetime('now')
               WHERE id = ? AND COALESCE(is_locked, 0) = 0`
            ).run(
              comp.presentDays,
              comp.absentDays,
              comp.halfDays,
              comp.paidLeaveDays,
              comp.unpaidLeaveDays,
              comp.holidayDays,
              comp.lateMinutes,
              comp.lateDeductionRate,
              comp.lateDeduction,
              comp.otHours,
              comp.otRate,
              comp.otAmount,
              comp.leaveDeduction,
              comp.attendanceDeduction,
              comp.calculatedPayable,
              comp.netSalary,
              comp.remainingSalary,
              comp.status,
              comp.policySnapshotJson || String(draftSal.policy_snapshot_json || "{}"),
              Number(draftSal.id)
            );
          } catch {
          }
        }
        if (req.authUser) {
          writeAuditLog(req.authUser, "BULK_UPSERT", "Attendance", parsed.data.attendance_date, `Saved attendance for ${count} employee(s) on ${parsed.data.attendance_date}${skippedLockedIds.length ? ` (skipped ${skippedLockedIds.length} locked)` : ""}`);
        }
        return { count, skippedLocked: skippedLockedIds.length };
      });
      res.json({ saved: savedCount.count, skipped_locked: savedCount.skippedLocked, date: parsed.data.attendance_date });
    } catch {
      res.status(500).json({ error: "Failed to save bulk attendance records." });
    }
  });
  router.put("/attendance/:id", requireAnyPermission(["attendance.manage", "employees.manage"]), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid attendance ID" });
      return;
    }
    const parsed = attendanceUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const existing = db.prepare(`SELECT * FROM attendance_records WHERE id = ?`).get(id);
    if (!existing) {
      res.status(404).json({ error: "Attendance record not found" });
      return;
    }
    const monthKeyForLock = existing.attendance_date.slice(0, 7);
    const lockedSalary = db.prepare(`SELECT id FROM salary_payments WHERE employee_id = ? AND month_key = ? AND COALESCE(is_locked, 0) = 1 LIMIT 1`).get(existing.employee_id, monthKeyForLock);
    if (lockedSalary) {
      res.status(409).json({ error: `Cannot modify attendance for ${monthKeyForLock} because payroll for this employee is locked. Unlock the salary record first.` });
      return;
    }
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(existing.employee_id);
    const leaveType = normalizeLeaveType(parsed.data.status, parsed.data.leave_type);
    const clearTimes = parsed.data.status === "Absent" || parsed.data.status === "Leave" || parsed.data.status === "Holiday";
    const nextCheckIn = clearTimes ? "" : parsed.data.check_in;
    const nextCheckOut = clearTimes ? "" : parsed.data.check_out;
    const baseMetrics = computeStoredMetrics(emp, parsed.data.status, nextCheckIn, nextCheckOut);
    const metrics = {
      ...baseMetrics,
      lateMinutes: parsed.data.override_late_minutes !== void 0 && parsed.data.override_late_minutes !== null ? Math.max(0, Math.round(parsed.data.override_late_minutes)) : baseMetrics.lateMinutes,
      overtimeMinutes: parsed.data.override_overtime_minutes !== void 0 && parsed.data.override_overtime_minutes !== null ? Math.max(0, Math.round(parsed.data.override_overtime_minutes)) : baseMetrics.overtimeMinutes
    };
    const actor = req.authUser?.username || "system";
    const editReason = parsed.data.edit_reason || "";
    const changed = existing.status !== parsed.data.status || existing.check_in !== nextCheckIn || existing.check_out !== nextCheckOut || parsed.data.override_late_minutes !== void 0 || parsed.data.override_overtime_minutes !== void 0;
    const isManualEdit = Boolean(parsed.data.manual_edit) || changed;
    db.prepare(
      `UPDATE attendance_records
       SET status = ?,
           leave_type = ?,
           check_in = ?,
           check_out = ?,
           late_minutes = ?,
           early_departure_minutes = ?,
           overtime_minutes = ?,
           work_minutes = ?,
           break_minutes = ?,
           is_manual_edit = CASE WHEN ? = 1 THEN 1 ELSE is_manual_edit END,
           last_edited_by = CASE WHEN ? = 1 THEN ? ELSE last_edited_by END,
           last_edited_at = CASE WHEN ? = 1 THEN ? ELSE last_edited_at END,
           edit_reason = CASE WHEN ? = 1 AND ? != '' THEN ? ELSE edit_reason END,
           notes = ?,
           marked_by = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      parsed.data.status,
      leaveType,
      nextCheckIn,
      nextCheckOut,
      metrics.lateMinutes,
      metrics.earlyDepartureMinutes,
      metrics.overtimeMinutes,
      metrics.workMinutes,
      metrics.breakMinutes,
      isManualEdit ? 1 : 0,
      isManualEdit ? 1 : 0,
      actor,
      isManualEdit ? 1 : 0,
      (/* @__PURE__ */ new Date()).toISOString(),
      isManualEdit ? 1 : 0,
      editReason,
      editReason,
      parsed.data.notes,
      actor,
      id
    );
    if (changed || editReason) {
      insertAttendanceEditLog(db, {
        attendance_id: id,
        employee_id: existing.employee_id,
        attendance_date: existing.attendance_date,
        previous_status: existing.status || "",
        new_status: parsed.data.status,
        previous_check_in: existing.check_in || "",
        new_check_in: nextCheckIn,
        previous_check_out: existing.check_out || "",
        new_check_out: nextCheckOut,
        reason: editReason || parsed.data.notes || "Manual attendance edit",
        edited_by: actor
      });
    }
    let draftPayrollRecalculated = false;
    const draftSal = db.prepare(
      `SELECT * FROM salary_payments
         WHERE employee_id = ? AND month_key = ? AND COALESCE(is_locked, 0) = 0 AND COALESCE(approval_status, 'Draft') = 'Draft'
         LIMIT 1`
    ).get(existing.employee_id, monthKeyForLock);
    if (draftSal && emp) {
      try {
        const empFull = emp;
        const comp = resolveSalaryComputation(
          db,
          {
            employee_id: existing.employee_id,
            month_label: String(draftSal.month_label || ""),
            month_key: monthKeyForLock,
            salary_type: draftSal.salary_type || void 0,
            working_days: Number(draftSal.working_days || 30) || void 0,
            base_salary: Number(draftSal.base_salary || empFull.monthly_salary || 0),
            late_deduction: Number(draftSal.late_deduction_manual || 0) === 1 ? Number(draftSal.late_deduction || 0) : void 0,
            late_deduction_manual: Number(draftSal.late_deduction_manual || 0) === 1,
            ot_amount: Number(draftSal.ot_manual || 0) === 1 ? Number(draftSal.ot_amount || 0) : void 0,
            ot_manual: Number(draftSal.ot_manual || 0) === 1,
            leave_deduction: Number(draftSal.leave_deduction_manual || 0) === 1 ? Number(draftSal.leave_deduction || 0) : void 0,
            leave_deduction_manual: Number(draftSal.leave_deduction_manual || 0) === 1,
            other_allowances: Number(draftSal.other_allowances || 0),
            other_deductions: Number(draftSal.other_deductions || 0),
            advance_amount: Number(draftSal.advance_amount || 0),
            deductions: Number(draftSal.deductions || 0),
            bonus: Number(draftSal.bonus || 0),
            manual_adjustment: Number(draftSal.manual_adjustment || 0),
            adjustment_reason: String(draftSal.adjustment_reason || ""),
            recalculate_from_attendance: true,
            use_advanced_formula: true,
            amount: Number(draftSal.amount || 0),
            payment_date: String(draftSal.payment_date || (/* @__PURE__ */ new Date()).toISOString().slice(0, 10)),
            payment_method: String(draftSal.payment_method || "Bank Transfer"),
            notes: String(draftSal.notes || "")
          },
          empFull
        );
        db.prepare(
          `UPDATE salary_payments
           SET present_days = ?, absent_days = ?, half_days = ?, paid_leave_days = ?, unpaid_leave_days = ?, holiday_days = ?,
               late_minutes = ?, late_deduction_rate = ?, late_deduction = ?,
               ot_hours = ?, ot_rate = ?, ot_amount = ?,
               leave_deduction = ?, attendance_deduction = ?, calculated_payable = ?,
               net_salary = ?, remaining_salary = ?, status = ?, policy_snapshot_json = ?, updated_at = datetime('now')
           WHERE id = ? AND COALESCE(is_locked, 0) = 0`
        ).run(
          comp.presentDays,
          comp.absentDays,
          comp.halfDays,
          comp.paidLeaveDays,
          comp.unpaidLeaveDays,
          comp.holidayDays,
          comp.lateMinutes,
          comp.lateDeductionRate,
          comp.lateDeduction,
          comp.otHours,
          comp.otRate,
          comp.otAmount,
          comp.leaveDeduction,
          comp.attendanceDeduction,
          comp.calculatedPayable,
          comp.netSalary,
          comp.remainingSalary,
          comp.status,
          comp.policySnapshotJson || String(draftSal.policy_snapshot_json || "{}"),
          Number(draftSal.id)
        );
        draftPayrollRecalculated = true;
      } catch {
      }
    }
    const updated = db.prepare(`SELECT * FROM attendance_records WHERE id = ?`).get(id);
    if (req.authUser) {
      writeAuditLog(
        req.authUser,
        "MANUAL_EDIT",
        "Attendance",
        String(id),
        `Updated attendance (${existing.attendance_date}) to ${parsed.data.status}${leaveType !== "None" ? ` (${leaveType})` : ""}${nextCheckIn ? ` In:${nextCheckIn}` : ""}${nextCheckOut ? ` Out:${nextCheckOut}` : ""}${editReason ? ` \u2014 ${editReason}` : ""}${draftPayrollRecalculated ? " [Draft payroll recalculated]" : ""}`
      );
    }
    res.json({ record: updated, metrics, draft_payroll_recalculated: draftPayrollRecalculated });
  });
  router.delete("/attendance/:id", requireAnyPermission(["attendance.manage", "employees.manage"]), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid attendance ID" });
      return;
    }
    const db = getDb();
    const existing = db.prepare(`SELECT id, employee_id, attendance_date FROM attendance_records WHERE id = ?`).get(id);
    if (!existing) {
      res.status(404).json({ error: "Attendance record not found" });
      return;
    }
    const monthKeyForLock = existing.attendance_date.slice(0, 7);
    const lockedSalary = db.prepare(`SELECT id FROM salary_payments WHERE employee_id = ? AND month_key = ? AND COALESCE(is_locked, 0) = 1 LIMIT 1`).get(existing.employee_id, monthKeyForLock);
    if (lockedSalary) {
      res.status(409).json({ error: `Cannot delete attendance for ${monthKeyForLock} because payroll for this employee is locked. Unlock the salary record first.` });
      return;
    }
    db.prepare(`DELETE FROM attendance_records WHERE id = ?`).run(id);
    if (req.authUser) {
      writeAuditLog(req.authUser, "DELETE", "Attendance", String(id), `Deleted attendance entry for employee #${existing.employee_id} on ${existing.attendance_date}`);
    }
    res.json({ deleted: true });
  });
  router.get("/attendance/monthly", requireAnyPermission(ATTENDANCE_ACCESS), (req, res) => {
    const rawMonth = String(req.query.month || "").trim();
    const monthKey = isValidMonthKey(rawMonth) ? rawMonth : toMonthKey();
    const search = String(req.query.search || "").trim().toLowerCase();
    const department = String(req.query.department || "").trim();
    const { from, to, daysInMonth } = getMonthDateBounds(monthKey);
    const db = getDb();
    const attendanceDefaults = extractAttendanceSettings(getSettingsMap3());
    const empConditions = [`(e.is_active = 1 OR EXISTS (SELECT 1 FROM attendance_records ar2 WHERE ar2.employee_id = e.id AND ar2.attendance_date BETWEEN ? AND ?))`];
    const empParams = [from, to];
    if (search) {
      const like = `%${search}%`;
      empConditions.push(`(lower(e.full_name) LIKE ? OR lower(e.employee_code) LIKE ? OR lower(e.designation) LIKE ? OR lower(e.department) LIKE ?)`);
      empParams.push(like, like, like, like);
    }
    if (department && department !== "all") {
      empConditions.push(`lower(e.department) = lower(?)`);
      empParams.push(department);
    }
    const employees = db.prepare(
      `SELECT e.id, e.employee_code, e.full_name, e.designation, e.department, e.salary_type, e.is_active,
                e.custom_schedule_enabled, e.shift_start_time, e.shift_end_time,
                e.break_duration_minutes, e.grace_period_minutes, e.standard_working_hours
         FROM employees e
         WHERE ${empConditions.join(" AND ")}
         ORDER BY e.is_active DESC, e.employee_code ASC, e.full_name ASC`
    ).all(...empParams);
    const allRecords = db.prepare(
      `SELECT * FROM attendance_records
         WHERE attendance_date BETWEEN ? AND ?
         ORDER BY attendance_date ASC`
    ).all(from, to);
    const byEmp = /* @__PURE__ */ new Map();
    for (const r of allRecords) {
      const list = byEmp.get(r.employee_id) || [];
      list.push(r);
      byEmp.set(r.employee_id, list);
    }
    const matrix = employees.map((emp) => {
      const schedule = resolveEmployeeDutySchedule(emp, attendanceDefaults);
      const empRecs = (byEmp.get(emp.id) || []).map((rec) => {
        const metrics = calculateDailyAttendanceMetrics({
          checkIn: rec.check_in,
          checkOut: rec.check_out,
          schedule,
          currentStatus: rec.status
        });
        return {
          ...rec,
          late_minutes: metrics.lateMinutes,
          early_departure_minutes: metrics.earlyDepartureMinutes,
          overtime_minutes: metrics.overtimeMinutes,
          work_minutes: metrics.workMinutes,
          break_minutes: metrics.breakMinutes
        };
      });
      const recordsByDate = {};
      for (const rec of empRecs) recordsByDate[rec.attendance_date] = rec;
      const summary = summarizeAttendanceRecords(empRecs, monthKey);
      return {
        employee: emp,
        summary,
        records_by_date: recordsByDate
      };
    });
    const totals = matrix.reduce(
      (acc, row) => {
        acc.present += row.summary.presentDays;
        acc.absent += row.summary.absentDays;
        acc.half_day += row.summary.halfDays;
        acc.paid_leave += row.summary.paidLeaveDays;
        acc.unpaid_leave += row.summary.unpaidLeaveDays;
        acc.holiday += row.summary.holidayDays;
        acc.late_days += row.summary.lateDays;
        acc.overtime_minutes += row.summary.totalOvertimeMinutes;
        acc.work_minutes += row.summary.totalWorkMinutes;
        return acc;
      },
      { present: 0, absent: 0, half_day: 0, paid_leave: 0, unpaid_leave: 0, holiday: 0, late_days: 0, overtime_minutes: 0, work_minutes: 0 }
    );
    res.json({
      month: monthKey,
      month_label: monthKeyToLabel(monthKey),
      from,
      to,
      days_in_month: daysInMonth,
      employees: matrix,
      totals
    });
  });
  router.get("/attendance/employee/:id", requireAnyPermission(ATTENDANCE_ACCESS), (req, res) => {
    const empId = parseId4(req.params.id);
    if (!empId) {
      res.status(400).json({ error: "Invalid employee ID" });
      return;
    }
    const rawMonth = String(req.query.month || "").trim();
    const monthKey = isValidMonthKey(rawMonth) ? rawMonth : toMonthKey();
    const { from, to } = getMonthDateBounds(monthKey);
    const db = getDb();
    const perms = req.authUser?.permissions || [];
    const canSeeSalary = req.authUser?.role_name === "Administrator" || perms.includes("salaries.view");
    const employee = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(empId);
    if (!employee) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    const schedule = getEmployeeDutySchedule(employee);
    const rawRecords = db.prepare(
      `SELECT * FROM attendance_records
         WHERE employee_id = ? AND attendance_date BETWEEN ? AND ?
         ORDER BY attendance_date ASC`
    ).all(empId, from, to);
    const records = rawRecords.map((rec) => {
      const metrics = calculateDailyAttendanceMetrics({
        checkIn: rec.check_in,
        checkOut: rec.check_out,
        schedule,
        currentStatus: rec.status
      });
      const isManual = Number(rec.is_manual_edit || 0) === 1;
      const storedLate = Math.max(0, Number(rec.late_minutes || 0));
      const storedOt = Math.max(0, Number(rec.overtime_minutes || 0));
      return {
        ...rec,
        late_minutes: isManual ? storedLate : storedLate > 0 && metrics.lateMinutes === 0 ? storedLate : metrics.lateMinutes,
        early_departure_minutes: metrics.earlyDepartureMinutes,
        overtime_minutes: isManual ? storedOt : storedOt > 0 && metrics.overtimeMinutes === 0 ? storedOt : metrics.overtimeMinutes,
        work_minutes: metrics.workMinutes > 0 ? metrics.workMinutes : Math.max(0, Number(rec.work_minutes || 0)),
        break_minutes: metrics.breakMinutes
      };
    });
    const summary = summarizeAttendanceRecords(records, monthKey);
    res.json({
      employee: canSeeSalary ? employee : { ...employee, monthly_salary: 0, salary_restricted: true },
      schedule,
      month: monthKey,
      month_label: monthKeyToLabel(monthKey),
      from,
      to,
      summary,
      records
    });
  });
  function getEmployeeMonthlyAttendanceWithMetrics(db, empId, monthKey, schedule) {
    const { from, to } = getMonthDateBounds(monthKey);
    const records = db.prepare(
      `SELECT id, attendance_date, status, leave_type, check_in, check_out,
                  late_minutes, early_departure_minutes, overtime_minutes, work_minutes, notes
           FROM attendance_records
           WHERE employee_id = ? AND attendance_date BETWEEN ? AND ?
           ORDER BY attendance_date ASC`
    ).all(empId, from, to).map((rec) => {
      const metrics = calculateDailyAttendanceMetrics({
        checkIn: rec.check_in,
        checkOut: rec.check_out,
        schedule,
        currentStatus: rec.status
      });
      const resolvedLate = metrics.lateMinutes > 0 ? metrics.lateMinutes : Math.max(0, Number(rec.late_minutes || 0));
      const resolvedOt = metrics.overtimeMinutes > 0 ? metrics.overtimeMinutes : Math.max(0, Number(rec.overtime_minutes || 0));
      return {
        ...rec,
        late_minutes: resolvedLate,
        early_departure_minutes: metrics.earlyDepartureMinutes,
        overtime_minutes: resolvedOt,
        work_minutes: metrics.workMinutes > 0 ? metrics.workMinutes : Math.max(0, Number(rec.work_minutes || 0))
      };
    });
    const summary = summarizeAttendanceRecords(records, monthKey);
    const lateRecords = records.filter((r) => Number(r.late_minutes || 0) > 0).map((r) => ({
      id: r.id,
      attendance_date: r.attendance_date,
      status: r.status,
      check_in: r.check_in,
      check_out: r.check_out,
      late_minutes: r.late_minutes,
      overtime_minutes: r.overtime_minutes,
      notes: r.notes || "",
      month_key: monthKey
    }));
    return { records, summary, lateRecords };
  }
  router.get("/attendance/salary-preview", requirePermission("salaries.view"), (req, res) => {
    const empId = parseId4(String(req.query.employee_id || ""));
    if (!empId) {
      res.status(400).json({ error: "Invalid employee ID" });
      return;
    }
    const rawMonth = String(req.query.month || "").trim();
    const monthKey = isValidMonthKey(rawMonth) ? rawMonth : monthLabelToKey(rawMonth) || toMonthKey();
    const { daysInMonth } = getMonthDateBounds(monthKey);
    const rawWorkingDays = Number(req.query.working_days || 0);
    const workingDays = Number.isFinite(rawWorkingDays) && rawWorkingDays >= 1 && rawWorkingDays <= 31 ? Math.floor(rawWorkingDays) : daysInMonth;
    const db = getDb();
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(empId);
    if (!emp) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    const rawBase = req.query.base_salary !== void 0 ? Number(req.query.base_salary) : NaN;
    const effectiveBase = Number.isFinite(rawBase) && rawBase >= 0 ? rawBase : Number(emp.monthly_salary || 0);
    const rawOtRate = req.query.ot_rate !== void 0 && req.query.ot_rate !== "" ? Number(req.query.ot_rate) : void 0;
    const rawLateRate = req.query.late_rate_per_min !== void 0 && req.query.late_rate_per_min !== "" ? Number(req.query.late_rate_per_min) : void 0;
    const settingsRows = db.prepare(`SELECT setting_key, setting_value FROM company_settings`).all();
    const sMap = {};
    for (const r of settingsRows) sMap[r.setting_key] = r.setting_value;
    const globals = extractGlobalPayrollSettings(sMap);
    const basePolicy = resolveEmployeePolicy(
      emp,
      globals
    );
    const effectivePolicy = {
      ...basePolicy,
      workingDays: Number.isFinite(rawWorkingDays) && rawWorkingDays >= 1 && rawWorkingDays <= 31 ? Math.floor(rawWorkingDays) : basePolicy.workingDays,
      lateRatePerMinute: Number.isFinite(rawLateRate) && Number(rawLateRate) >= 0 ? Number(rawLateRate) : basePolicy.lateRatePerMinute
    };
    const { summary, lateRecords } = getEmployeeMonthlyAttendanceWithMetrics(db, empId, monthKey, effectivePolicy);
    const otHours = Math.round((summary.totalOvertimeMinutes || 0) / 60 * 100) / 100;
    const calc = computePolicySalary({
      salaryType: emp.salary_type || globals.salaryDefaultType || "Monthly",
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
      lateMinutes: summary.totalLateMinutes || 0,
      normalOtHours: otHours,
      normalOtRateOverride: Number.isFinite(rawOtRate) && Number(rawOtRate) > 0 ? Number(rawOtRate) : null,
      holidayOtHours: 0,
      bonus: 0,
      otherAllowances: 0,
      advanceAmount: 0,
      otherDeductions: 0,
      manualAdjustment: 0,
      paidAmount: 0
    });
    const attDedTotal = Math.round((calc.lateDeduction + calc.leaveDeduction + calc.absentHalfDeduction) * 100) / 100;
    const unpaidDayUnits = Math.round((summary.absentDays + summary.unpaidLeaveDays + summary.halfDays * effectivePolicy.halfDayDeductionFactor) * 100) / 100;
    res.json({
      employee_id: emp.id,
      month: monthKey,
      month_label: monthKeyToLabel(monthKey),
      salary_type: calc.rates.salaryType,
      base_rate: effectiveBase,
      working_days: effectivePolicy.workingDays,
      standard_hours: effectivePolicy.standardHours,
      summary,
      late_records: lateRecords,
      defaults: {
        dailySalary: calc.rates.dailySalary,
        hourlyRate: calc.rates.hourlyRate,
        salaryDivisor: calc.rates.salaryDivisor,
        overtimeDivisor: calc.rates.overtimeDivisor,
        lateDeductionDivisor: calc.rates.lateDeductionDivisor,
        leaveDeductionDays: effectivePolicy.leaveDeductionDays,
        lateRatePerMinute: calc.rates.perMinuteRate,
        lateMinutes: summary.totalLateMinutes || 0,
        lateDeduction: calc.autoLateDeduction,
        otHours: calc.totalOtHours,
        otRate: calc.normalOtRate,
        otAmount: calc.totalOtAmount,
        paidLeaveDays: summary.paidLeaveDays,
        unpaidLeaveDays: summary.unpaidLeaveDays,
        leaveDeduction: calc.autoLeaveDeduction,
        absentHalfDeduction: calc.absentHalfDeduction,
        netSalary: calc.netSalary
      },
      calculation: {
        salaryType: calc.rates.salaryType,
        dailyRate: calc.rates.dailySalary,
        hourlyRate: calc.rates.hourlyRate,
        lateRatePerMinute: calc.rates.perMinuteRate,
        effectivePaidDays: summary.effectivePaidDays,
        unpaidDayUnits,
        attendanceDeduction: attDedTotal,
        earnedPayable: calc.earnedBase,
        lateMinutes: summary.totalLateMinutes || 0,
        lateDeduction: calc.lateDeduction,
        otHours: calc.totalOtHours,
        otRate: calc.normalOtRate,
        otAmount: calc.totalOtAmount,
        leaveDeduction: calc.leaveDeduction,
        absentHalfDeduction: calc.absentHalfDeduction,
        otherAllowances: 0,
        otherDeductions: 0,
        netPayable: calc.netSalary,
        remainingSalary: calc.remainingSalary,
        status: calc.status
      }
    });
  });
  router.get("/salaries", requirePermission("salaries.view"), (req, res) => {
    const search = String(req.query.search || "").trim().toLowerCase();
    const paymentStatusFilter = String(req.query.payment_status || req.query.status || "all").trim();
    const fromDate = String(req.query.from || "").trim();
    const toDate = String(req.query.to || "").trim();
    const conditions = [];
    const params = [];
    if (search) {
      const like = `%${search}%`;
      conditions.push(`(lower(e.full_name) LIKE ? OR lower(e.employee_code) LIKE ? OR lower(sp.month_label) LIKE ? OR lower(e.designation) LIKE ?)`);
      params.push(like, like, like, like);
    }
    if (isValidIsoDate(fromDate)) {
      conditions.push(`sp.payment_date >= ?`);
      params.push(fromDate);
    }
    if (isValidIsoDate(toDate)) {
      conditions.push(`sp.payment_date <= ?`);
      params.push(toDate);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = getDb().prepare(
      `SELECT sp.*, e.employee_code, e.full_name AS employee_name, e.designation, e.department,
                e.photo_blob, e.photo_mime,
                COALESCE(NULLIF(sp.salary_type, ''), e.salary_type, 'Monthly') AS salary_type
         FROM salary_payments sp
         JOIN employees e ON e.id = sp.employee_id
         ${where}
         ORDER BY sp.payment_date DESC, sp.id DESC`
    ).all(...params).map((s) => {
      const paid = Number(s.amount || 0);
      const remaining = Number(s.remaining_salary || 0);
      const netSalary = Number(s.net_salary || 0) > 0 || paid === 0 && remaining === 0 ? Number(s.net_salary || 0) : Math.round((paid + remaining) * 100) / 100;
      const copy = { ...s };
      const employeePhotoDataUrl = blobToDataUrl(copy.photo_blob, copy.photo_mime);
      delete copy.photo_blob;
      delete copy.photo_mime;
      return {
        ...copy,
        employee_photo_data_url: employeePhotoDataUrl,
        net_salary: netSalary,
        payment_status: derivePaymentStatus(netSalary, paid)
      };
    }).filter((s) => matchesPaymentStatus(s.payment_status, paymentStatusFilter));
    res.json({ salaries: rows });
  });
  function parseSalaryAdjustmentLog(row) {
    let changes = [];
    try {
      const parsed = JSON.parse(String(row.changes_json || "[]"));
      if (Array.isArray(parsed)) changes = parsed;
    } catch {
      changes = [];
    }
    return { ...row, changes };
  }
  function buildSalaryDiff(prev, next) {
    const tracked = [
      ["base_salary", "Basic Salary", "num"],
      ["working_days", "Working Days", "num"],
      ["late_minutes", "Late Minutes", "num"],
      ["late_deduction_rate", "Late Rate / min", "num"],
      ["late_deduction", "Late Deduction", "num"],
      ["ot_hours", "OT Hours", "num"],
      ["ot_rate", "OT Rate / hr", "num"],
      ["ot_amount", "OT Amount", "num"],
      ["paid_leave_days", "Paid Leave Days", "num"],
      ["unpaid_leave_days", "Unpaid Leave Days", "num"],
      ["leave_deduction", "Leave Deduction", "num"],
      ["absent_days", "Absent Days", "num"],
      ["half_days", "Half Days", "num"],
      ["other_allowances", "Other Allowances", "num"],
      ["other_deductions", "Other Deductions", "num"],
      ["bonus", "Bonus", "num"],
      ["advance_amount", "Advance Adjusted", "num"],
      ["deductions", "Legacy Deductions", "num"],
      ["manual_adjustment", "Manual Adjustment", "num"],
      ["net_salary", "Net Payable Salary", "num"],
      ["amount", "Paid Amount", "num"],
      ["remaining_salary", "Remaining Salary", "num"],
      ["payment_method", "Payment Method", "str"],
      ["payment_date", "Payment Date", "str"],
      ["status", "Status", "str"]
    ];
    const diffs = [];
    for (const [key, label, kind] of tracked) {
      if (kind === "num") {
        const a = Math.round((Number(prev[key] ?? 0) || 0) * 1e4) / 1e4;
        const b = Math.round((Number(next[key] ?? 0) || 0) * 1e4) / 1e4;
        if (Math.abs(a - b) > 1e-4) {
          diffs.push({ field: key, label, previous: a, next: b });
        }
      } else {
        const a = String(prev[key] ?? "");
        const b = String(next[key] ?? "");
        if (a !== b) {
          diffs.push({ field: key, label, previous: a || "\u2014", next: b || "\u2014" });
        }
      }
    }
    return diffs;
  }
  router.get("/salaries/:id/details", requirePermission("salaries.view"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid salary record ID" });
      return;
    }
    const db = getDb();
    const salary = db.prepare(
      `SELECT sp.*, e.employee_code, e.full_name AS employee_name, e.designation, e.department,
                COALESCE(NULLIF(sp.salary_type, ''), e.salary_type, 'Monthly') AS salary_type
         FROM salary_payments sp
         JOIN employees e ON e.id = sp.employee_id
         WHERE sp.id = ?`
    ).get(id);
    if (!salary) {
      res.status(404).json({ error: "Salary record not found" });
      return;
    }
    const employee = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(Number(salary.employee_id));
    const schedule = getEmployeeDutySchedule(employee ?? null);
    const monthKey = isValidMonthKey(String(salary.month_key || "")) ? String(salary.month_key) : monthLabelToKey(String(salary.month_label || ""));
    const { summary, lateRecords } = monthKey ? getEmployeeMonthlyAttendanceWithMetrics(db, Number(salary.employee_id), monthKey, schedule) : {
      summary: summarizeAttendanceRecords([], toMonthKey()),
      lateRecords: []
    };
    const logs = db.prepare(
      `SELECT * FROM salary_adjustment_logs
           WHERE salary_id = ?
           ORDER BY edited_at DESC, id DESC`
    ).all(id).map(parseSalaryAdjustmentLog);
    const paid = Number(salary.amount || 0);
    const remaining = Number(salary.remaining_salary || 0);
    const netSalary = Number(salary.net_salary || 0) > 0 || paid === 0 && remaining === 0 ? Number(salary.net_salary || 0) : Math.round((paid + remaining) * 100) / 100;
    const safeEmployee = employee ? sanitizeEmployeeRow(employee, req.authUser) : void 0;
    const empPhotoDataUrl = safeEmployee ? String(safeEmployee.photo_data_url || "") : "";
    res.json({
      salary: {
        ...salary,
        employee_photo_data_url: empPhotoDataUrl,
        net_salary: netSalary,
        payment_status: derivePaymentStatus(netSalary, paid)
      },
      employee: safeEmployee,
      adjustment_logs: logs,
      late_records: lateRecords,
      attendance_summary: summary
    });
  });
  router.get("/employees/:id/late-history", requirePermission("salaries.view"), (req, res) => {
    const empId = parseId4(req.params.id);
    if (!empId) {
      res.status(400).json({ error: "Invalid employee ID" });
      return;
    }
    const db = getDb();
    const employee = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(empId);
    if (!employee) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    const schedule = getEmployeeDutySchedule(employee);
    const allAttendance = db.prepare(
      `SELECT id, attendance_date, status, check_in, check_out, late_minutes, overtime_minutes, notes
         FROM attendance_records
         WHERE employee_id = ?
         ORDER BY attendance_date DESC`
    ).all(empId);
    const lateRecords = allAttendance.map((rec) => {
      const metrics = calculateDailyAttendanceMetrics({
        checkIn: rec.check_in,
        checkOut: rec.check_out,
        schedule,
        currentStatus: rec.status
      });
      const lateMins = metrics.lateMinutes > 0 ? metrics.lateMinutes : Math.max(0, Number(rec.late_minutes || 0));
      return {
        id: rec.id,
        attendance_date: rec.attendance_date,
        status: rec.status,
        check_in: rec.check_in,
        check_out: rec.check_out,
        late_minutes: lateMins,
        overtime_minutes: metrics.overtimeMinutes,
        notes: rec.notes || "",
        month_key: rec.attendance_date.slice(0, 7)
      };
    }).filter((r) => r.late_minutes > 0);
    const salaryLateHistory = db.prepare(
      `SELECT id AS salary_id, month_label, month_key, late_minutes, late_deduction_rate,
                late_deduction, late_deduction_manual, payment_date, updated_at
         FROM salary_payments
         WHERE employee_id = ? AND (late_minutes > 0 OR late_deduction > 0 OR late_deduction_manual = 1)
         ORDER BY COALESCE(NULLIF(month_key, ''), payment_date) DESC, id DESC`
    ).all(empId);
    const totalLateMinutes = lateRecords.reduce((s, r) => s + Number(r.late_minutes || 0), 0);
    const totalLateDeduction = Math.round(salaryLateHistory.reduce((s, r) => s + Number(r.late_deduction || 0), 0) * 100) / 100;
    res.json({
      employee,
      late_records: lateRecords,
      salary_late_history: salaryLateHistory,
      totals: {
        total_late_days: lateRecords.length,
        total_late_minutes: totalLateMinutes,
        total_late_deduction: totalLateDeduction
      }
    });
  });
  function resolveSalaryComputation(db, data, emp) {
    const resolvedMonthKey = isValidMonthKey(data.month_key || "") ? String(data.month_key) : monthLabelToKey(data.month_label);
    const salaryType = data.salary_type || emp.salary_type || "Monthly";
    const defaultWorkingDays = resolvedMonthKey ? getDaysInMonth(resolvedMonthKey) : 30;
    const workingDays = data.working_days || defaultWorkingDays;
    const schedule = getEmployeeDutySchedule(emp);
    const hasAdvancedFields = data.use_advanced_formula === true || data.late_minutes !== void 0 || data.late_deduction !== void 0 || data.late_deduction_rate !== void 0 || data.late_deduction_manual !== void 0 || data.ot_hours !== void 0 || data.ot_rate !== void 0 || data.ot_amount !== void 0 || data.ot_manual !== void 0 || data.leave_deduction !== void 0 || data.leave_deduction_manual !== void 0 || (data.other_allowances ?? 0) > 0 || (data.other_deductions ?? 0) > 0 || (data.loan_deduction ?? 0) > 0 || data.paid_leave_days !== void 0 || data.unpaid_leave_days !== void 0;
    let presentDays = 0;
    let absentDays = 0;
    let halfDays = 0;
    let paidLeaveDays = 0;
    let unpaidLeaveDays = 0;
    let holidayDays = 0;
    let attendanceLateMinutes = 0;
    let attendanceOtHours = 0;
    let hasAttendanceRecords = false;
    if (resolvedMonthKey && data.recalculate_from_attendance !== false) {
      const { records, summary } = getEmployeeMonthlyAttendanceWithMetrics(db, emp.id, resolvedMonthKey, schedule);
      hasAttendanceRecords = records.length > 0;
      presentDays = summary.presentDays;
      absentDays = summary.absentDays;
      halfDays = summary.halfDays;
      paidLeaveDays = summary.paidLeaveDays;
      unpaidLeaveDays = summary.unpaidLeaveDays;
      holidayDays = summary.holidayDays;
      attendanceLateMinutes = summary.totalLateMinutes || 0;
      attendanceOtHours = Math.round((summary.totalOvertimeMinutes || 0) / 60 * 100) / 100;
    }
    if (hasAdvancedFields) {
      const resolvedPresent = data.present_days !== void 0 ? data.present_days : presentDays;
      const resolvedAbsent = data.absent_days !== void 0 ? data.absent_days : absentDays;
      const resolvedHalf = data.half_days !== void 0 ? data.half_days : halfDays;
      const resolvedPaidLeave = data.paid_leave_days !== void 0 ? data.paid_leave_days : paidLeaveDays;
      const resolvedUnpaidLeave = data.unpaid_leave_days !== void 0 ? data.unpaid_leave_days : unpaidLeaveDays;
      const resolvedHoliday = data.holiday_days !== void 0 ? data.holiday_days : holidayDays;
      const resolvedLateMins = data.late_minutes !== void 0 ? data.late_minutes : attendanceLateMinutes;
      const resolvedOtHours = data.ot_hours !== void 0 ? data.ot_hours : attendanceOtHours;
      const settingsRows = db.prepare(`SELECT setting_key, setting_value FROM company_settings`).all();
      const sMap = {};
      for (const r of settingsRows) sMap[r.setting_key] = r.setting_value;
      const globals = extractGlobalPayrollSettings(sMap);
      const basePolicy = resolveEmployeePolicy(
        emp,
        globals
      );
      const effectivePolicy = {
        ...basePolicy,
        workingDays: data.working_days ?? basePolicy.workingDays,
        overtimeDivisor: data.overtime_divisor ?? basePolicy.overtimeDivisor,
        lateDeductionDivisor: data.late_deduction_divisor ?? basePolicy.lateDeductionDivisor,
        lateDeductionMode: data.late_deduction_mode || basePolicy.lateDeductionMode
      };
      const resolvedLateDays = Math.max(0, Number(data.late_days ?? (resolvedLateMins > 0 ? 1 : 0)));
      const requestedLoanDed = Math.max(0, Number(data.loan_deduction || 0));
      const activeLoanForEmp = requestedLoanDed > 0 ? getEmployeeActiveLoan(db, emp.id) : null;
      const effectiveLoanId = data.loan_id !== void 0 && data.loan_id !== null ? data.loan_id : activeLoanForEmp?.id ?? null;
      const cappedLoanDed = activeLoanForEmp && (!data.loan_id || Number(data.loan_id) === Number(activeLoanForEmp.id)) ? Math.round(Math.min(requestedLoanDed, Number(activeLoanForEmp.outstanding_balance || 0)) * 100) / 100 : requestedLoanDed;
      const policyCalc = computePolicySalary({
        salaryType,
        baseSalary: data.base_salary,
        policy: effectivePolicy,
        presentDays: resolvedPresent,
        absentDays: resolvedAbsent,
        halfDays: resolvedHalf,
        paidLeaveDays: resolvedPaidLeave,
        unpaidLeaveDays: resolvedUnpaidLeave,
        holidayDays: resolvedHoliday,
        lateDays: resolvedLateDays,
        lateMinutes: resolvedLateMins,
        lateDeductionOverride: data.late_deduction_manual ? data.late_deduction ?? 0 : null,
        normalOtHours: resolvedOtHours,
        normalOtRateOverride: data.ot_rate !== void 0 && data.ot_rate > 0 ? data.ot_rate : null,
        holidayOtHours: 0,
        otAmountOverride: data.ot_manual ? data.ot_amount ?? 0 : null,
        leaveDeductionOverride: data.leave_deduction_manual ? data.leave_deduction ?? 0 : null,
        bonus: data.bonus || 0,
        otherAllowances: data.other_allowances || 0,
        advanceAmount: data.advance_amount || 0,
        loanDeduction: cappedLoanDed,
        otherDeductions: data.other_deductions || 0,
        legacyDeductions: data.deductions || 0,
        manualAdjustment: data.manual_adjustment || 0,
        paidAmount: data.amount || 0
      });
      const attendanceDeduction = Math.round((policyCalc.lateDeduction + policyCalc.leaveDeduction + policyCalc.absentHalfDeduction) * 100) / 100;
      const policySnapshotJson = JSON.stringify({
        ...policyCalc.policySnapshot,
        loan_deduction: policyCalc.loanDeduction
      });
      return {
        monthKey: resolvedMonthKey,
        salaryType: policyCalc.rates.salaryType,
        workingDays: effectivePolicy.workingDays,
        presentDays: resolvedPresent,
        absentDays: resolvedAbsent,
        halfDays: resolvedHalf,
        paidLeaveDays: resolvedPaidLeave,
        unpaidLeaveDays: resolvedUnpaidLeave,
        holidayDays: resolvedHoliday,
        lateMinutes: resolvedLateMins,
        lateDeductionRate: policyCalc.lateDeductionRate,
        lateDeduction: policyCalc.lateDeduction,
        lateDeductionManual: data.late_deduction_manual ? 1 : 0,
        otHours: policyCalc.totalOtHours,
        otRate: policyCalc.normalOtRate,
        otAmount: policyCalc.totalOtAmount,
        otManual: data.ot_manual ? 1 : 0,
        leaveDeduction: policyCalc.leaveDeduction,
        leaveDeductionManual: data.leave_deduction_manual ? 1 : 0,
        otherAllowances: Math.max(0, data.other_allowances || 0),
        otherDeductions: Math.max(0, data.other_deductions || 0),
        loanId: effectiveLoanId,
        loanDeduction: policyCalc.loanDeduction,
        loanDeductionManual: data.loan_deduction_manual ? 1 : 0,
        attendanceDeduction,
        calculatedPayable: policyCalc.earnedBase,
        manualAdjustment: data.manual_adjustment || 0,
        netSalary: policyCalc.netSalary,
        remainingSalary: policyCalc.remainingSalary,
        status: policyCalc.status,
        policySnapshotJson
      };
    }
    const useAttendanceCalc = Boolean(resolvedMonthKey) && data.recalculate_from_attendance !== false && (salaryType === "Daily" || presentDays > 0 || absentDays > 0 || halfDays > 0 || paidLeaveDays > 0 || unpaidLeaveDays > 0 || holidayDays > 0);
    if (useAttendanceCalc) {
      const attCalc = calculateAttendanceSalary({
        salaryType,
        baseRate: data.base_salary,
        workingDays,
        presentDays,
        absentDays,
        halfDays,
        paidLeaveDays,
        unpaidLeaveDays,
        holidayDays,
        bonus: data.bonus,
        advanceAmount: data.advance_amount,
        deductions: data.deductions,
        manualAdjustment: data.manual_adjustment || 0,
        paidAmount: data.amount
      });
      return {
        monthKey: resolvedMonthKey,
        salaryType: attCalc.salaryType,
        workingDays,
        presentDays,
        absentDays,
        halfDays,
        paidLeaveDays,
        unpaidLeaveDays,
        holidayDays,
        lateMinutes: 0,
        lateDeductionRate: 0,
        lateDeduction: 0,
        lateDeductionManual: 0,
        otHours: 0,
        otRate: 0,
        otAmount: 0,
        otManual: 0,
        leaveDeduction: 0,
        leaveDeductionManual: 0,
        otherAllowances: 0,
        otherDeductions: 0,
        loanId: null,
        loanDeduction: 0,
        loanDeductionManual: 0,
        attendanceDeduction: attCalc.attendanceDeduction,
        calculatedPayable: attCalc.earnedPayable,
        manualAdjustment: data.manual_adjustment || 0,
        netSalary: attCalc.netPayable,
        remainingSalary: attCalc.remainingSalary,
        status: attCalc.status,
        policySnapshotJson: JSON.stringify({
          captured_at: (/* @__PURE__ */ new Date()).toISOString(),
          salary_type: attCalc.salaryType,
          working_days: workingDays,
          salary_divisor: workingDays,
          daily_salary: attCalc.dailyRate
        })
      };
    }
    const legacy = calculateSalaryTotals({
      baseSalary: data.base_salary + (data.manual_adjustment || 0),
      bonus: data.bonus,
      advanceAmount: data.advance_amount,
      deductions: data.deductions,
      paidAmount: data.amount
    });
    return {
      monthKey: resolvedMonthKey,
      salaryType,
      workingDays,
      presentDays,
      absentDays,
      halfDays,
      paidLeaveDays,
      unpaidLeaveDays,
      holidayDays,
      lateMinutes: 0,
      lateDeductionRate: 0,
      lateDeduction: 0,
      lateDeductionManual: 0,
      otHours: 0,
      otRate: 0,
      otAmount: 0,
      otManual: 0,
      leaveDeduction: 0,
      leaveDeductionManual: 0,
      otherAllowances: 0,
      otherDeductions: 0,
      loanId: null,
      loanDeduction: 0,
      loanDeductionManual: 0,
      attendanceDeduction: 0,
      calculatedPayable: data.base_salary,
      manualAdjustment: data.manual_adjustment || 0,
      netSalary: legacy.netPayable,
      remainingSalary: legacy.remainingSalary,
      status: legacy.status,
      policySnapshotJson: JSON.stringify({
        captured_at: (/* @__PURE__ */ new Date()).toISOString(),
        salary_type: salaryType,
        working_days: workingDays,
        salary_divisor: workingDays
      })
    };
  }
  router.post("/salaries", requireAnyPermission(["salaries.edit", "salaries.approve"]), (req, res) => {
    const parsed = salaryPaymentSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(parsed.data.employee_id);
    if (!emp) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    const comp = resolveSalaryComputation(db, parsed.data, emp);
    const monthLabel = parsed.data.month_label || (comp.monthKey ? monthKeyToLabel(comp.monthKey) : "");
    const editor = req.authUser?.username || "system";
    const lateDaysVal = parsed.data.late_days ?? 0;
    const lateModeVal = parsed.data.late_deduction_mode || "per_minute";
    const normalOtHoursVal = parsed.data.normal_ot_hours ?? comp.otHours;
    const normalOtRateVal = parsed.data.normal_ot_rate ?? comp.otRate;
    const normalOtAmountVal = parsed.data.normal_ot_amount ?? comp.otAmount;
    const holidayOtHoursVal = parsed.data.holiday_ot_hours ?? 0;
    const holidayOtRateVal = parsed.data.holiday_ot_rate ?? 0;
    const holidayOtAmountVal = parsed.data.holiday_ot_amount ?? 0;
    try {
      let createdId = 0;
      db.exec("BEGIN");
      try {
        const info = db.prepare(
          `INSERT INTO salary_payments (
              employee_id, month_label, month_key, salary_type, working_days,
              present_days, absent_days, half_days, paid_leave_days, unpaid_leave_days, holiday_days,
              late_minutes, late_days, late_deduction_mode, late_deduction_rate, late_deduction, late_deduction_manual,
              ot_hours, ot_rate, ot_amount, ot_manual,
              normal_ot_hours, normal_ot_rate, normal_ot_amount,
              holiday_ot_hours, holiday_ot_rate, holiday_ot_amount,
              leave_deduction, leave_deduction_manual,
              other_allowances, other_deductions,
              attendance_deduction, calculated_payable, manual_adjustment, adjustment_reason,
              base_salary, advance_amount, loan_id, loan_deduction, loan_deduction_manual, deductions, bonus, net_salary, amount, remaining_salary,
              payment_date, payment_method, status, approval_status, policy_snapshot_json, notes, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft', ?, ?, datetime('now'))`
        ).run(
          parsed.data.employee_id,
          monthLabel,
          comp.monthKey,
          comp.salaryType,
          comp.workingDays,
          comp.presentDays,
          comp.absentDays,
          comp.halfDays,
          comp.paidLeaveDays,
          comp.unpaidLeaveDays,
          comp.holidayDays,
          comp.lateMinutes,
          lateDaysVal,
          lateModeVal,
          comp.lateDeductionRate,
          comp.lateDeduction,
          comp.lateDeductionManual,
          comp.otHours,
          comp.otRate,
          comp.otAmount,
          comp.otManual,
          normalOtHoursVal,
          normalOtRateVal,
          normalOtAmountVal,
          holidayOtHoursVal,
          holidayOtRateVal,
          holidayOtAmountVal,
          comp.leaveDeduction,
          comp.leaveDeductionManual,
          comp.otherAllowances,
          comp.otherDeductions,
          comp.attendanceDeduction,
          comp.calculatedPayable,
          comp.manualAdjustment,
          parsed.data.adjustment_reason || "",
          parsed.data.base_salary,
          parsed.data.advance_amount,
          comp.loanId,
          comp.loanDeduction,
          comp.loanDeductionManual,
          parsed.data.deductions,
          parsed.data.bonus,
          comp.netSalary,
          parsed.data.amount,
          comp.remainingSalary,
          parsed.data.payment_date,
          parsed.data.payment_method,
          comp.status,
          comp.policySnapshotJson || "{}",
          parsed.data.notes
        );
        createdId = Number(info.lastInsertRowid);
        if ((comp.status === "Paid" || parsed.data.amount > 0) && comp.loanDeduction > 0) {
          const loanResult = applyLoanDeductionForConfirmedSalary(db, {
            employeeId: parsed.data.employee_id,
            salaryId: createdId,
            monthLabel,
            paymentDate: parsed.data.payment_date,
            requestedAmount: comp.loanDeduction,
            loanId: comp.loanId,
            actor: editor
          });
          if (loanResult.applied && loanResult.loanId && loanResult.amount !== comp.loanDeduction) {
            db.prepare(`UPDATE salary_payments SET loan_id = ?, loan_deduction = ? WHERE id = ?`).run(
              loanResult.loanId,
              loanResult.amount,
              createdId
            );
          } else if (loanResult.applied && loanResult.loanId && !comp.loanId) {
            db.prepare(`UPDATE salary_payments SET loan_id = ? WHERE id = ?`).run(loanResult.loanId, createdId);
          }
        }
        const initialChanges = [
          { field: "base_salary", label: "Basic Salary", previous: 0, next: parsed.data.base_salary },
          ...comp.otAmount > 0 ? [{ field: "ot_amount", label: "OT Amount", previous: 0, next: comp.otAmount }] : [],
          ...comp.lateDeduction > 0 ? [{ field: "late_deduction", label: "Late Deduction", previous: 0, next: comp.lateDeduction }] : [],
          ...comp.leaveDeduction > 0 ? [{ field: "leave_deduction", label: "Leave Deduction", previous: 0, next: comp.leaveDeduction }] : [],
          ...comp.loanDeduction > 0 ? [{ field: "loan_deduction", label: "Loan Installment", previous: 0, next: comp.loanDeduction }] : [],
          ...comp.otherAllowances > 0 ? [{ field: "other_allowances", label: "Other Allowances", previous: 0, next: comp.otherAllowances }] : [],
          ...comp.otherDeductions > 0 ? [{ field: "other_deductions", label: "Other Deductions", previous: 0, next: comp.otherDeductions }] : [],
          { field: "net_salary", label: "Net Payable Salary", previous: 0, next: comp.netSalary },
          { field: "amount", label: "Paid Amount", previous: 0, next: parsed.data.amount }
        ];
        db.prepare(
          `INSERT INTO salary_adjustment_logs (
            salary_id, employee_id, month_label, month_key, action, changes_json,
            previous_net_salary, new_net_salary,
            previous_late_deduction, new_late_deduction,
            previous_ot_amount, new_ot_amount,
            previous_leave_deduction, new_leave_deduction,
            reason, edited_by, edited_at
          ) VALUES (?, ?, ?, ?, 'CREATE', ?, 0, ?, 0, ?, 0, ?, 0, ?, ?, ?, datetime('now'))`
        ).run(
          createdId,
          parsed.data.employee_id,
          monthLabel,
          comp.monthKey,
          JSON.stringify(initialChanges),
          comp.netSalary,
          comp.lateDeduction,
          comp.otAmount,
          comp.leaveDeduction,
          parsed.data.adjustment_reason || "Initial salary generated",
          editor
        );
        db.exec("COMMIT");
      } catch (innerErr) {
        db.exec("ROLLBACK");
        throw innerErr;
      }
      const created = db.prepare(
        `SELECT sp.*, e.employee_code, e.full_name AS employee_name, e.designation, e.department
           FROM salary_payments sp JOIN employees e ON e.id = sp.employee_id WHERE sp.id = ?`
      ).get(createdId);
      if (req.authUser) {
        writeAuditLog(
          req.authUser,
          "CREATE",
          "SalaryPayment",
          `${parsed.data.employee_id}-${monthLabel}`,
          `Processed ${comp.salaryType} salary for ${emp.full_name} \u2014 ${monthLabel} (Net: ${comp.netSalary}, Paid: ${parsed.data.amount}, Late: ${comp.lateDeduction}, OT: ${comp.otAmount}, LeaveDed: ${comp.leaveDeduction})`
        );
      }
      res.status(201).json({
        salary: {
          ...created,
          payment_status: derivePaymentStatus(comp.netSalary, parsed.data.amount)
        }
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("UNIQUE")) {
        res.status(409).json({ error: `A salary entry already exists for this employee in ${monthLabel}. Duplicate monthly salary entries are blocked.` });
        return;
      }
      res.status(500).json({ error: "Failed to save salary entry." });
    }
  });
  router.put("/salaries/:id", requireAnyPermission(["salaries.edit", "salaries.approve"]), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid salary record ID" });
      return;
    }
    const parsed = salaryPaymentSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const existing = db.prepare(`SELECT * FROM salary_payments WHERE id = ?`).get(id);
    if (!existing) {
      res.status(404).json({ error: "Salary record not found" });
      return;
    }
    if (Number(existing.is_locked || 0) === 1) {
      res.status(409).json({ error: "This salary record is finalized and locked. Unlock it first before making changes." });
      return;
    }
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(parsed.data.employee_id);
    if (!emp) {
      res.status(404).json({ error: "Employee not found" });
      return;
    }
    const comp = resolveSalaryComputation(db, parsed.data, emp);
    const monthLabel = parsed.data.month_label || (comp.monthKey ? monthKeyToLabel(comp.monthKey) : String(existing.month_label || ""));
    const editor = req.authUser?.username || "system";
    const nextSnapshot = {
      base_salary: parsed.data.base_salary,
      working_days: comp.workingDays,
      late_minutes: comp.lateMinutes,
      late_deduction_rate: comp.lateDeductionRate,
      late_deduction: comp.lateDeduction,
      ot_hours: comp.otHours,
      ot_rate: comp.otRate,
      ot_amount: comp.otAmount,
      paid_leave_days: comp.paidLeaveDays,
      unpaid_leave_days: comp.unpaidLeaveDays,
      leave_deduction: comp.leaveDeduction,
      absent_days: comp.absentDays,
      half_days: comp.halfDays,
      other_allowances: comp.otherAllowances,
      other_deductions: comp.otherDeductions,
      bonus: parsed.data.bonus,
      advance_amount: parsed.data.advance_amount,
      loan_deduction: comp.loanDeduction,
      deductions: parsed.data.deductions,
      manual_adjustment: comp.manualAdjustment,
      net_salary: comp.netSalary,
      amount: parsed.data.amount,
      remaining_salary: comp.remainingSalary,
      payment_method: parsed.data.payment_method,
      payment_date: parsed.data.payment_date,
      status: comp.status
    };
    const prevNet = Number(existing.net_salary || 0) > 0 ? Number(existing.net_salary || 0) : Math.round((Number(existing.amount || 0) + Number(existing.remaining_salary || 0)) * 100) / 100;
    const prevWithNet = { ...existing, net_salary: prevNet };
    const diffs = buildSalaryDiff(prevWithNet, nextSnapshot);
    let logAction = "UPDATE";
    if (comp.lateDeductionManual && Number(existing.late_deduction || 0) !== comp.lateDeduction) {
      logAction = "LATE_OVERRIDE";
    } else if (comp.otManual && Number(existing.ot_amount || 0) !== comp.otAmount) {
      logAction = "OT_OVERRIDE";
    } else if (comp.leaveDeductionManual && Number(existing.leave_deduction || 0) !== comp.leaveDeduction) {
      logAction = "LEAVE_OVERRIDE";
    }
    try {
      db.exec("BEGIN");
      try {
        db.prepare(
          `UPDATE salary_payments
           SET employee_id = ?, month_label = ?, month_key = ?, salary_type = ?, working_days = ?,
               present_days = ?, absent_days = ?, half_days = ?, paid_leave_days = ?, unpaid_leave_days = ?, holiday_days = ?,
               late_minutes = ?, late_deduction_rate = ?, late_deduction = ?, late_deduction_manual = ?,
               ot_hours = ?, ot_rate = ?, ot_amount = ?, ot_manual = ?,
               leave_deduction = ?, leave_deduction_manual = ?,
               other_allowances = ?, other_deductions = ?,
               attendance_deduction = ?, calculated_payable = ?, manual_adjustment = ?, adjustment_reason = ?,
               base_salary = ?, advance_amount = ?, loan_id = ?, loan_deduction = ?, loan_deduction_manual = ?, deductions = ?, bonus = ?, net_salary = ?, amount = ?, remaining_salary = ?,
               payment_date = ?, payment_method = ?, status = ?, policy_snapshot_json = ?, notes = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(
          parsed.data.employee_id,
          monthLabel,
          comp.monthKey,
          comp.salaryType,
          comp.workingDays,
          comp.presentDays,
          comp.absentDays,
          comp.halfDays,
          comp.paidLeaveDays,
          comp.unpaidLeaveDays,
          comp.holidayDays,
          comp.lateMinutes,
          comp.lateDeductionRate,
          comp.lateDeduction,
          comp.lateDeductionManual,
          comp.otHours,
          comp.otRate,
          comp.otAmount,
          comp.otManual,
          comp.leaveDeduction,
          comp.leaveDeductionManual,
          comp.otherAllowances,
          comp.otherDeductions,
          comp.attendanceDeduction,
          comp.calculatedPayable,
          comp.manualAdjustment,
          parsed.data.adjustment_reason || "",
          parsed.data.base_salary,
          parsed.data.advance_amount,
          comp.loanId,
          comp.loanDeduction,
          comp.loanDeductionManual,
          parsed.data.deductions,
          parsed.data.bonus,
          comp.netSalary,
          parsed.data.amount,
          comp.remainingSalary,
          parsed.data.payment_date,
          parsed.data.payment_method,
          comp.status,
          comp.policySnapshotJson || "{}",
          parsed.data.notes,
          id
        );
        if ((comp.status === "Paid" || parsed.data.amount > 0) && comp.loanDeduction > 0) {
          const loanResult = applyLoanDeductionForConfirmedSalary(db, {
            employeeId: parsed.data.employee_id,
            salaryId: id,
            monthLabel,
            paymentDate: parsed.data.payment_date,
            requestedAmount: comp.loanDeduction,
            loanId: comp.loanId,
            actor: editor
          });
          if (loanResult.applied && loanResult.loanId && loanResult.amount !== comp.loanDeduction) {
            db.prepare(`UPDATE salary_payments SET loan_id = ?, loan_deduction = ? WHERE id = ?`).run(
              loanResult.loanId,
              loanResult.amount,
              id
            );
          } else if (loanResult.applied && loanResult.loanId && !comp.loanId) {
            db.prepare(`UPDATE salary_payments SET loan_id = ? WHERE id = ?`).run(loanResult.loanId, id);
          }
        }
        if (diffs.length > 0 || (parsed.data.adjustment_reason || "").trim()) {
          db.prepare(
            `INSERT INTO salary_adjustment_logs (
              salary_id, employee_id, month_label, month_key, action, changes_json,
              previous_net_salary, new_net_salary,
              previous_late_deduction, new_late_deduction,
              previous_ot_amount, new_ot_amount,
              previous_leave_deduction, new_leave_deduction,
              reason, edited_by, edited_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
          ).run(
            id,
            parsed.data.employee_id,
            monthLabel,
            comp.monthKey,
            logAction,
            JSON.stringify(diffs),
            prevNet,
            comp.netSalary,
            Number(existing.late_deduction || 0),
            comp.lateDeduction,
            Number(existing.ot_amount || 0),
            comp.otAmount,
            Number(existing.leave_deduction || 0),
            comp.leaveDeduction,
            parsed.data.adjustment_reason || "Salary record updated",
            editor
          );
        }
        db.exec("COMMIT");
      } catch (innerErr) {
        db.exec("ROLLBACK");
        throw innerErr;
      }
      const updated = db.prepare(
        `SELECT sp.*, e.employee_code, e.full_name AS employee_name, e.designation, e.department
           FROM salary_payments sp JOIN employees e ON e.id = sp.employee_id WHERE sp.id = ?`
      ).get(id);
      if (req.authUser) {
        writeAuditLog(
          req.authUser,
          "UPDATE",
          "SalaryPayment",
          String(id),
          `Adjusted salary #${id} for ${emp.full_name} (${monthLabel}) \u2014 Net: ${prevNet} -> ${comp.netSalary}, Paid: ${parsed.data.amount}, Late: ${comp.lateDeduction}, OT: ${comp.otAmount}, LeaveDed: ${comp.leaveDeduction} (${parsed.data.adjustment_reason || "n/a"})`
        );
      }
      res.json({
        salary: {
          ...updated,
          payment_status: derivePaymentStatus(comp.netSalary, parsed.data.amount)
        }
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("UNIQUE")) {
        res.status(409).json({ error: `A salary entry already exists for this employee in ${monthLabel}.` });
        return;
      }
      res.status(500).json({ error: "Failed to update salary record." });
    }
  });
  router.get("/settings", (_req, res) => {
    res.json({ settings: getSettingsMap3() });
  });
  router.put("/settings", requirePermission("settings.manage"), (req, res) => {
    const parsed = settingsSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const allowedKeys = /* @__PURE__ */ new Set([
      "company_name",
      "tagline",
      "logo_url",
      "address",
      "phone",
      "whatsapp",
      "email",
      "ntn_number",
      "invoice_footer",
      "currency",
      "date_format",
      "prefix_customer",
      "prefix_job_order",
      "prefix_invoice",
      "prefix_payment",
      "prefix_expense",
      "prefix_purchase",
      "prefix_machine_slip",
      "prefix_adjustment",
      "prefix_supplier_payment",
      "theme",
      "default_printer",
      "db_mode",
      "lan_server_port",
      "attendance_office_start",
      "attendance_office_end",
      "attendance_break_minutes",
      "attendance_grace_minutes",
      "attendance_standard_hours",
      // Extended Employee & Payroll Global Defaults
      "salary_default_type",
      "salary_working_days",
      "overtime_divisor",
      "late_deduction_divisor",
      "leave_deduction_days",
      "attendance_weekly_holidays",
      "late_deduction_enabled",
      "late_deduction_mode",
      "late_rate_per_minute",
      "late_rate_per_hour",
      "repeated_late_count",
      "repeated_late_penalty_days",
      "overtime_enabled",
      "overtime_normal_multiplier",
      "overtime_holiday_multiplier",
      "overtime_normal_rate_override",
      "overtime_holiday_rate_override",
      "overtime_require_approval",
      "leave_casual_annual_quota",
      "leave_sick_annual_quota",
      "leave_annual_quota",
      "leave_paid_deducts_salary",
      "leave_unpaid_deducts_daily",
      "half_day_deduction_factor",
      "half_day_hours_threshold",
      "bonus_default_enabled",
      "bonus_default_amount",
      "bonus_default_label",
      "advance_salary_enabled",
      "advance_max_percent",
      "advance_auto_deduct",
      "other_deduction_default_label",
      "other_deduction_default_amount",
      "salary_require_approval"
    ]);
    const officeStartVal = parsed.data.attendance_office_start;
    const officeEndVal = parsed.data.attendance_office_end;
    if (officeStartVal !== void 0 && !isValidTimeHHMM(officeStartVal)) {
      res.status(400).json({ error: "Office Start Time must be a valid time." });
      return;
    }
    if (officeEndVal !== void 0 && !isValidTimeHHMM(officeEndVal)) {
      res.status(400).json({ error: "Office End Time must be a valid time." });
      return;
    }
    const numericRanges = [
      ["attendance_break_minutes", 0, 480, "Break Duration"],
      ["attendance_grace_minutes", 0, 240, "Grace Period"],
      ["attendance_standard_hours", 1, 24, "Standard Working Hours"],
      ["salary_working_days", 1, 31, "Salary Divisor (Monthly Working Days)"],
      ["overtime_divisor", 0, 24, "Overtime Divisor"],
      ["late_deduction_divisor", 0.5, 24, "Late Deduction Divisor"],
      ["leave_deduction_days", 0, 5, "Leave Deduction Days"],
      ["late_rate_per_minute", 0, 1e5, "Late Rate per Minute"],
      ["late_rate_per_hour", 0, 5e5, "Late Rate per Hour"],
      ["repeated_late_count", 1, 31, "Repeated Late Threshold"],
      ["repeated_late_penalty_days", 0, 10, "Repeated Late Penalty Days"],
      ["overtime_normal_multiplier", 0, 10, "Normal Overtime Multiplier"],
      ["overtime_holiday_multiplier", 0, 10, "Holiday Overtime Multiplier"],
      ["overtime_normal_rate_override", 0, 5e5, "Normal OT Rate Override"],
      ["overtime_holiday_rate_override", 0, 5e5, "Holiday OT Rate Override"],
      ["leave_casual_annual_quota", 0, 365, "Casual Leave Quota"],
      ["leave_sick_annual_quota", 0, 365, "Sick Leave Quota"],
      ["leave_annual_quota", 0, 365, "Annual Leave Quota"],
      ["half_day_deduction_factor", 0, 1, "Half-Day Deduction Factor"],
      ["half_day_hours_threshold", 0.1, 1, "Half-Day Hours Threshold"],
      ["bonus_default_amount", 0, 1e7, "Default Bonus Amount"],
      ["advance_max_percent", 0, 100, "Max Advance Salary %"],
      ["other_deduction_default_amount", 0, 1e7, "Default Other Deduction"]
    ];
    for (const [key, min, max, label] of numericRanges) {
      const raw = parsed.data[key];
      if (raw !== void 0 && raw !== "") {
        const n = Number(raw);
        if (!Number.isFinite(n) || n < min || n > max) {
          res.status(400).json({ error: `${label} must be between ${min} and ${max}.` });
          return;
        }
      }
    }
    if (parsed.data.salary_default_type !== void 0 && !["Monthly", "Daily", "Hourly", "Contract"].includes(parsed.data.salary_default_type)) {
      res.status(400).json({ error: "Default Salary Type must be Monthly, Daily, Hourly, or Contract." });
      return;
    }
    if (parsed.data.late_deduction_mode !== void 0 && !["per_minute", "per_hour", "repeated_late", "none"].includes(parsed.data.late_deduction_mode)) {
      res.status(400).json({ error: "Late Deduction Mode must be per_minute, per_hour, repeated_late, or none." });
      return;
    }
    withTransaction((tx) => {
      const stmt = tx.prepare(
        `INSERT INTO company_settings (setting_key, setting_value, updated_at)
         VALUES (?, ?, datetime('now'))
         ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')`
      );
      for (const [k, v] of Object.entries(parsed.data)) {
        if (!allowedKeys.has(k)) continue;
        if (k === "logo_url" && v && !/^(https?:\/\/|\/|data:image\/(png|jpeg|webp);base64,)/i.test(v)) continue;
        stmt.run(k, v);
      }
    });
    if (req.authUser) writeAuditLog(req.authUser, "UPDATE", "Settings", "company_settings", "Updated company & attendance configuration.");
    res.json({ settings: getSettingsMap3() });
  });
  router.get("/master-data/:key", (req, res) => {
    const key = String(req.params.key || "");
    if (!MASTER_KEYS.has(key)) {
      res.status(400).json({ error: "Unknown master data type" });
      return;
    }
    const db = getDb();
    let items = [];
    switch (key) {
      case "machines":
        items = db.prepare(
          `SELECT m.*, mc.name AS category_name,
                    (SELECT COUNT(*) FROM job_orders jo WHERE jo.machine_id = m.id AND jo.status NOT IN ('Delivered', 'Cancelled')) AS active_orders_count,
                    (SELECT COUNT(*) FROM job_orders jo WHERE jo.machine_id = m.id) AS total_orders_count
             FROM machines m LEFT JOIN machine_categories mc ON mc.id = m.category_id ORDER BY m.id DESC`
        ).all();
        break;
      case "products": {
        const rawProducts = db.prepare(
          `SELECT p.*, pc.name AS category_name FROM products p LEFT JOIN product_categories pc ON pc.id = p.category_id ORDER BY p.id DESC`
        ).all();
        items = rawProducts.map((p) => {
          let extra_fields = [];
          try {
            const parsed = JSON.parse(String(p.extra_fields_json || "[]"));
            if (Array.isArray(parsed)) {
              extra_fields = parsed.filter((x) => Boolean(x && typeof x.label === "string")).map((x) => ({ label: String(x.label), value: String(x.value ?? "") }));
            }
          } catch {
            extra_fields = [];
          }
          return { ...p, extra_fields };
        });
        break;
      }
      case "machine_categories":
        items = db.prepare(`SELECT * FROM machine_categories ORDER BY name ASC`).all();
        break;
      case "product_categories":
        items = db.prepare(`SELECT * FROM product_categories ORDER BY name ASC`).all();
        break;
      case "paper_types":
        items = db.prepare(`SELECT * FROM paper_types ORDER BY name ASC`).all();
        break;
      case "gsm_options":
        items = db.prepare(`SELECT * FROM gsm_options ORDER BY gsm_value ASC`).all();
        break;
      case "paper_sizes":
        items = db.prepare(`SELECT * FROM paper_sizes ORDER BY name ASC`).all();
        break;
      case "printing_colours":
        items = db.prepare(`SELECT * FROM printing_colours ORDER BY name ASC`).all();
        break;
      case "finishing_options":
        items = db.prepare(`SELECT * FROM finishing_options ORDER BY name ASC`).all();
        break;
      case "supplier_categories":
        items = db.prepare(
          `SELECT sc.*,
                    (
                      (SELECT COUNT(*) FROM suppliers s WHERE lower(trim(s.category)) = lower(trim(sc.name))) +
                      (SELECT COUNT(*) FROM supplier_catalog_products p WHERE p.category_id = sc.id)
                    ) AS usage_count
             FROM supplier_categories sc
             ORDER BY lower(sc.name) ASC`
        ).all();
        break;
      case "supplier_products":
        items = db.prepare(
          `SELECT p.*, sc.name AS category_name,
                    (
                      (SELECT COUNT(*) FROM supplier_catalog_links l WHERE l.catalog_product_id = p.id) +
                      (SELECT COUNT(*) FROM purchase_items pi WHERE pi.supplier_catalog_id = p.id)
                    ) AS usage_count
             FROM supplier_catalog_products p
             LEFT JOIN supplier_categories sc ON sc.id = p.category_id
             ORDER BY p.id DESC`
        ).all();
        break;
      case "units":
        items = db.prepare(
          `SELECT u.*,
                    (
                      (SELECT COUNT(*) FROM job_orders jo WHERE lower(trim(jo.unit)) = lower(trim(u.name))) +
                      (SELECT COUNT(*) FROM job_order_items joi WHERE lower(trim(joi.unit)) = lower(trim(u.name))) +
                      (SELECT COUNT(*) FROM purchase_items pi WHERE lower(trim(pi.unit)) = lower(trim(u.name))) +
                      (SELECT COUNT(*) FROM products pr WHERE lower(trim(pr.unit)) = lower(trim(u.name))) +
                      (SELECT COUNT(*) FROM supplier_catalog_products sp WHERE lower(trim(sp.unit)) = lower(trim(u.name))) +
                      (SELECT COUNT(*) FROM invoice_items ii WHERE lower(trim(ii.unit)) = lower(trim(u.name)))
                    ) AS usage_count
             FROM units u
             ORDER BY lower(u.name) ASC`
        ).all();
        break;
    }
    res.json({ items });
  });
  router.post("/master-data/:key", requirePermission("settings.manage"), (req, res) => {
    const key = String(req.params.key || "");
    if (!MASTER_KEYS.has(key)) {
      res.status(400).json({ error: "Unknown master data type" });
      return;
    }
    const parsed = masterDataItemSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const d = parsed.data;
    const db = getDb();
    try {
      let info;
      switch (key) {
        case "machines":
          info = db.prepare(`INSERT INTO machines (code, name, category_id, model, capacity, status, assigned_operator, notes, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(d.code || `MCH-${Date.now().toString().slice(-4)}`, d.name, d.category_id ?? null, d.model || "", d.capacity || "", d.status || "Operational", d.assigned_operator || "", d.notes || "", d.is_active ?? 1);
          break;
        case "products":
          info = db.prepare(`INSERT INTO products (code, name, category_id, unit, base_rate, default_paper_type, default_gsm, default_paper_size, default_colour, default_finishing, default_printing_sides, description, extra_fields_json, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(d.code || `PRD-${Date.now().toString().slice(-4)}`, d.name, d.category_id ?? null, d.unit || "pcs", d.base_rate ?? 0, d.default_paper_type || "", d.default_gsm || "", d.default_paper_size || "", d.default_colour || "", d.default_finishing || "", d.default_printing_sides || "", d.description || "", JSON.stringify(d.extra_fields || []), d.is_active ?? 1);
          break;
        case "machine_categories":
          info = db.prepare(`INSERT INTO machine_categories (name, description, is_active) VALUES (?, ?, ?)`).run(d.name, d.description || "", d.is_active ?? 1);
          break;
        case "product_categories":
          info = db.prepare(`INSERT INTO product_categories (name, description, is_active) VALUES (?, ?, ?)`).run(d.name, d.description || "", d.is_active ?? 1);
          break;
        case "paper_types":
          info = db.prepare(`INSERT INTO paper_types (name, description, is_active) VALUES (?, ?, ?)`).run(d.name, d.description || "", d.is_active ?? 1);
          break;
        case "gsm_options":
          info = db.prepare(`INSERT INTO gsm_options (name, gsm_value, description, is_active) VALUES (?, ?, ?, ?)`).run(d.name, d.gsm_value ?? (parseInt(d.name, 10) || 100), d.description || "", d.is_active ?? 1);
          break;
        case "paper_sizes":
          info = db.prepare(`INSERT INTO paper_sizes (name, dimensions, description, is_active) VALUES (?, ?, ?, ?)`).run(d.name, d.dimensions || "", d.description || "", d.is_active ?? 1);
          break;
        case "printing_colours":
          info = db.prepare(`INSERT INTO printing_colours (name, description, is_active) VALUES (?, ?, ?)`).run(d.name, d.description || "", d.is_active ?? 1);
          break;
        case "finishing_options":
          info = db.prepare(`INSERT INTO finishing_options (name, base_rate, description, is_active) VALUES (?, ?, ?, ?)`).run(d.name, d.base_rate ?? 0, d.description || "", d.is_active ?? 1);
          break;
        case "supplier_categories":
          info = db.prepare(`INSERT INTO supplier_categories (name, description, is_active) VALUES (?, ?, ?)`).run(d.name.trim(), d.description || "", d.is_active ?? 1);
          break;
        case "supplier_products": {
          const nextCode = d.code?.trim() ? d.code.trim() : nextSupplierProductCode();
          info = db.prepare(`INSERT INTO supplier_catalog_products (code, name, category_id, unit, base_rate, description, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(nextCode, d.name.trim(), d.category_id ?? null, d.unit?.trim() || "Pcs", d.base_rate ?? 0, d.description || "", d.is_active ?? 1);
          break;
        }
        case "units":
          if (d.name.trim().length > 30) {
            res.status(400).json({ error: "Unit name must be 30 characters or fewer." });
            return;
          }
          info = db.prepare(`INSERT INTO units (name, description, is_active) VALUES (?, ?, ?)`).run(d.name.trim(), d.description || "", d.is_active ?? 1);
          break;
      }
      if (req.authUser) writeAuditLog(req.authUser, "CREATE", key, String(info.lastInsertRowid), `Added ${d.name}`);
      res.status(201).json({ id: Number(info.lastInsertRowid) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("UNIQUE")) {
        res.status(409).json({ error: "An entry with this name or code already exists." });
        return;
      }
      res.status(500).json({ error: "Failed to save master data entry." });
    }
  });
  router.put("/master-data/:key/:id", requirePermission("settings.manage"), (req, res) => {
    const key = String(req.params.key || "");
    const id = parseId4(req.params.id);
    if (!MASTER_KEYS.has(key) || !id) {
      res.status(400).json({ error: "Invalid master data update request" });
      return;
    }
    const parsed = masterDataItemSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const d = parsed.data;
    try {
      const result = withTransaction((tx) => {
        const selectMap = {
          machine_categories: "SELECT * FROM machine_categories WHERE id = ?",
          machines: "SELECT * FROM machines WHERE id = ?",
          product_categories: "SELECT * FROM product_categories WHERE id = ?",
          products: "SELECT * FROM products WHERE id = ?",
          supplier_categories: "SELECT * FROM supplier_categories WHERE id = ?",
          supplier_products: "SELECT * FROM supplier_catalog_products WHERE id = ?",
          paper_types: "SELECT * FROM paper_types WHERE id = ?",
          gsm_options: "SELECT * FROM gsm_options WHERE id = ?",
          paper_sizes: "SELECT * FROM paper_sizes WHERE id = ?",
          printing_colours: "SELECT * FROM printing_colours WHERE id = ?",
          finishing_options: "SELECT * FROM finishing_options WHERE id = ?",
          units: "SELECT * FROM units WHERE id = ?"
        };
        const existing = tx.prepare(selectMap[key]).get(id);
        if (!existing) {
          return { status: 404, error: "Record not found." };
        }
        const oldName = String(existing.name ?? "").trim();
        const newName = d.name.trim();
        const isActive = d.is_active ?? Number(existing.is_active ?? 1);
        const nameChanged = oldName.length > 0 && oldName !== newName;
        switch (key) {
          case "machines": {
            const nextCode = d.code !== void 0 && d.code.trim() !== "" ? d.code.trim() : String(existing.code ?? "");
            const nextCategoryId = d.category_id !== void 0 ? d.category_id : existing.category_id ?? null;
            const nextModel = d.model !== void 0 ? d.model : String(existing.model ?? "");
            const nextCapacity = d.capacity !== void 0 ? d.capacity : String(existing.capacity ?? "");
            const nextStatus = d.status !== void 0 && d.status.trim() !== "" ? d.status : String(existing.status ?? "Operational");
            const nextOperator = d.assigned_operator !== void 0 ? d.assigned_operator : String(existing.assigned_operator ?? "");
            const nextNotes = d.notes !== void 0 ? d.notes : String(existing.notes ?? "");
            tx.prepare(
              `UPDATE machines
               SET code = ?, name = ?, category_id = ?, model = ?, capacity = ?, status = ?, assigned_operator = ?, notes = ?, is_active = ?
               WHERE id = ?`
            ).run(nextCode, newName, nextCategoryId, nextModel, nextCapacity, nextStatus, nextOperator, nextNotes, isActive, id);
            if (nameChanged) {
              tx.prepare(`UPDATE job_order_items SET machine_name = ? WHERE machine_id = ?`).run(newName, id);
              tx.prepare(`UPDATE machine_slips SET machine_name = ? WHERE machine_id = ?`).run(newName, id);
              tx.prepare(`UPDATE production_history SET machine_name = ? WHERE machine_id = ?`).run(newName, id);
            }
            break;
          }
          case "products": {
            const nextCode = d.code !== void 0 && d.code.trim() !== "" ? d.code.trim() : String(existing.code ?? "");
            const nextCategoryId = d.category_id !== void 0 ? d.category_id : existing.category_id ?? null;
            const nextUnit = d.unit !== void 0 && d.unit.trim() !== "" ? d.unit.trim() : String(existing.unit ?? "pcs");
            const nextRate = d.base_rate !== void 0 ? d.base_rate : Number(existing.base_rate ?? 0);
            const nextPaperType = d.default_paper_type !== void 0 ? d.default_paper_type : String(existing.default_paper_type ?? "");
            const nextGsm = d.default_gsm !== void 0 ? d.default_gsm : String(existing.default_gsm ?? "");
            const nextPaperSize = d.default_paper_size !== void 0 ? d.default_paper_size : String(existing.default_paper_size ?? "");
            const nextColour = d.default_colour !== void 0 ? d.default_colour : String(existing.default_colour ?? "");
            const nextFinishing = d.default_finishing !== void 0 ? d.default_finishing : String(existing.default_finishing ?? "");
            const nextSides = d.default_printing_sides !== void 0 ? d.default_printing_sides : String(existing.default_printing_sides ?? "");
            const nextDesc = d.description !== void 0 ? d.description : String(existing.description ?? "");
            const nextExtraJson = d.extra_fields !== void 0 ? JSON.stringify(d.extra_fields) : String(existing.extra_fields_json ?? "[]");
            tx.prepare(
              `UPDATE products
               SET code = ?, name = ?, category_id = ?, unit = ?, base_rate = ?,
                   default_paper_type = ?, default_gsm = ?, default_paper_size = ?,
                   default_colour = ?, default_finishing = ?, default_printing_sides = ?,
                   description = ?, extra_fields_json = ?, is_active = ?
               WHERE id = ?`
            ).run(
              nextCode,
              newName,
              nextCategoryId,
              nextUnit,
              nextRate,
              nextPaperType,
              nextGsm,
              nextPaperSize,
              nextColour,
              nextFinishing,
              nextSides,
              nextDesc,
              nextExtraJson,
              isActive,
              id
            );
            break;
          }
          case "machine_categories":
            tx.prepare(`UPDATE machine_categories SET name = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName,
              d.description !== void 0 ? d.description : String(existing.description ?? ""),
              isActive,
              id
            );
            break;
          case "product_categories":
            tx.prepare(`UPDATE product_categories SET name = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName,
              d.description !== void 0 ? d.description : String(existing.description ?? ""),
              isActive,
              id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE job_orders SET product_category = ? WHERE lower(trim(product_category)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET product_category = ? WHERE lower(trim(product_category)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case "paper_types":
            tx.prepare(`UPDATE paper_types SET name = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName,
              d.description !== void 0 ? d.description : String(existing.description ?? ""),
              isActive,
              id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE products SET default_paper_type = ? WHERE lower(trim(default_paper_type)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_orders SET paper_type = ? WHERE lower(trim(paper_type)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET paper_type = ? WHERE lower(trim(paper_type)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case "gsm_options":
            tx.prepare(`UPDATE gsm_options SET name = ?, gsm_value = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName,
              d.gsm_value ?? Number(existing.gsm_value ?? 100),
              d.description !== void 0 ? d.description : String(existing.description ?? ""),
              isActive,
              id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE products SET default_gsm = ? WHERE lower(trim(default_gsm)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_orders SET gsm = ? WHERE lower(trim(gsm)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET gsm = ? WHERE lower(trim(gsm)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case "paper_sizes":
            tx.prepare(`UPDATE paper_sizes SET name = ?, dimensions = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName,
              d.dimensions !== void 0 ? d.dimensions : String(existing.dimensions ?? ""),
              d.description !== void 0 ? d.description : String(existing.description ?? ""),
              isActive,
              id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE products SET default_paper_size = ? WHERE lower(trim(default_paper_size)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_orders SET paper_size = ? WHERE lower(trim(paper_size)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET paper_size = ? WHERE lower(trim(paper_size)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case "printing_colours":
            tx.prepare(`UPDATE printing_colours SET name = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName,
              d.description !== void 0 ? d.description : String(existing.description ?? ""),
              isActive,
              id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE products SET default_colour = ? WHERE lower(trim(default_colour)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_orders SET colour = ? WHERE lower(trim(colour)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET printing_colours = ? WHERE lower(trim(printing_colours)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case "finishing_options":
            tx.prepare(`UPDATE finishing_options SET name = ?, base_rate = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName,
              d.base_rate ?? Number(existing.base_rate ?? 0),
              d.description !== void 0 ? d.description : String(existing.description ?? ""),
              isActive,
              id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE products SET default_finishing = ? WHERE lower(trim(default_finishing)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_orders SET finishing = ? WHERE lower(trim(finishing)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET finishing = ? WHERE lower(trim(finishing)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case "supplier_categories":
            tx.prepare(`UPDATE supplier_categories SET name = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName,
              d.description !== void 0 ? d.description : String(existing.description ?? ""),
              isActive,
              id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE suppliers SET category = ? WHERE lower(trim(category)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case "supplier_products": {
            const nextCode = d.code !== void 0 && d.code.trim() !== "" ? d.code.trim() : String(existing.code ?? "");
            const nextCatId = d.category_id !== void 0 ? d.category_id : existing.category_id ?? null;
            const nextUnit = d.unit !== void 0 && d.unit.trim() !== "" ? d.unit.trim() : String(existing.unit ?? "Pcs");
            const nextRate = d.base_rate !== void 0 ? d.base_rate : Number(existing.base_rate ?? 0);
            const nextDesc = d.description !== void 0 ? d.description : String(existing.description ?? "");
            tx.prepare(
              `UPDATE supplier_catalog_products
               SET code = ?, name = ?, category_id = ?, unit = ?, base_rate = ?, description = ?, is_active = ?, updated_at = datetime('now')
               WHERE id = ?`
            ).run(nextCode, newName, nextCatId, nextUnit, nextRate, nextDesc, isActive, id);
            if (nameChanged) {
              tx.prepare(`UPDATE purchase_items SET item_name = ? WHERE supplier_catalog_id = ?`).run(newName, id);
            }
            break;
          }
          case "units":
            if (newName.length > 30) {
              return { status: 400, error: "Unit name must be 30 characters or fewer." };
            }
            tx.prepare(`UPDATE units SET name = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName,
              d.description !== void 0 ? d.description : String(existing.description ?? ""),
              isActive,
              id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE job_orders SET unit = ? WHERE lower(trim(unit)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET unit = ? WHERE lower(trim(unit)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE purchase_items SET unit = ? WHERE lower(trim(unit)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE products SET unit = ? WHERE lower(trim(unit)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE supplier_catalog_products SET unit = ? WHERE lower(trim(unit)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE invoice_items SET unit = ? WHERE lower(trim(unit)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
        }
        return { status: 200 };
      });
      if (result.error) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      if (req.authUser) writeAuditLog(req.authUser, "UPDATE", key, id, `Updated ${d.name}`);
      res.json({ ok: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("UNIQUE")) {
        res.status(409).json({ error: "Another record already uses that name or code." });
        return;
      }
      res.status(500).json({ error: "Failed to update entry." });
    }
  });
  router.get("/products/:id", (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid product ID." });
      return;
    }
    const db = getDb();
    const row = db.prepare(
      `SELECT p.*, pc.name AS category_name
         FROM products p
         LEFT JOIN product_categories pc ON pc.id = p.category_id
         WHERE p.id = ?`
    ).get(id);
    if (!row) {
      res.status(404).json({ error: "Product not found." });
      return;
    }
    let extra_fields = [];
    try {
      const parsed = JSON.parse(String(row.extra_fields_json || "[]"));
      if (Array.isArray(parsed)) {
        extra_fields = parsed.filter((x) => Boolean(x && typeof x.label === "string")).map((x) => ({ label: String(x.label), value: String(x.value ?? "") }));
      }
    } catch {
      extra_fields = [];
    }
    res.json({ product: { ...row, extra_fields } });
  });
  router.get(
    "/products/:id/invoice-usage",
    requireAnyPermission(["invoices.manage", "settings.manage"]),
    (req, res) => {
      const id = parseId4(req.params.id);
      if (!id) {
        res.status(400).json({ error: "Invalid product ID." });
        return;
      }
      const db = getDb();
      const product = db.prepare(`SELECT id, name, code FROM products WHERE id = ?`).get(id);
      if (!product) {
        res.status(404).json({ error: "Product not found." });
        return;
      }
      const stats = db.prepare(
        `SELECT COUNT(DISTINCT ii.invoice_id) AS invoice_count, COUNT(ii.id) AS item_count
           FROM invoice_items ii
           JOIN invoices i ON i.id = ii.invoice_id
           WHERE ii.product_id = ? AND i.status != 'Cancelled'`
      ).get(id);
      res.json({
        product_id: id,
        invoice_count: Number(stats?.invoice_count ?? 0),
        item_count: Number(stats?.item_count ?? 0)
      });
    }
  );
  router.put(
    "/products/:id/propagate",
    requireAnyPermission(["invoices.manage", "settings.manage"]),
    (req, res) => {
      const id = parseId4(req.params.id);
      if (!id) {
        res.status(400).json({ error: "Invalid product ID." });
        return;
      }
      const parsed = productPropagateUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        handleZodError(res, parsed.error);
        return;
      }
      const d = parsed.data;
      try {
        const result = withTransaction((tx) => {
          const existing = tx.prepare(`SELECT * FROM products WHERE id = ?`).get(id);
          if (!existing) {
            throw new Error("PRODUCT_NOT_FOUND");
          }
          const nextCategoryId = d.category_id !== void 0 ? d.category_id : existing.category_id ?? null;
          if (nextCategoryId !== null) {
            const catExists = tx.prepare(`SELECT id FROM product_categories WHERE id = ?`).get(nextCategoryId);
            if (!catExists) {
              throw new Error("INVALID_CATEGORY");
            }
          }
          const nextUnit = d.unit.trim() || String(existing.unit ?? "pcs");
          const nextRate = Math.round(Number(d.base_rate) * 100) / 100;
          tx.prepare(
            `UPDATE products
             SET code = ?, name = ?, category_id = ?, unit = ?, base_rate = ?,
                 default_paper_type = ?, default_gsm = ?, default_paper_size = ?,
                 default_colour = ?, default_finishing = ?, default_printing_sides = ?,
                 description = ?
             WHERE id = ?`
          ).run(
            d.code,
            d.name,
            nextCategoryId,
            nextUnit,
            nextRate,
            d.default_paper_type,
            d.default_gsm,
            d.default_paper_size,
            d.default_colour,
            d.default_finishing,
            d.default_printing_sides,
            d.description,
            id
          );
          const affectedItems = tx.prepare(
            `SELECT ii.id, ii.invoice_id, ii.quantity
               FROM invoice_items ii
               JOIN invoices i ON i.id = ii.invoice_id
               WHERE ii.product_id = ? AND i.status != 'Cancelled'`
          ).all(id);
          const updateItemStmt = tx.prepare(
            `UPDATE invoice_items
             SET product_name = ?,
                 description = CASE WHEN COALESCE(spec_fields_json, '[]') = '[]' THEN ? ELSE description END,
                 unit = ?, unit_rate = ?, line_total = ?
             WHERE id = ?`
          );
          const affectedInvoiceIds = /* @__PURE__ */ new Set();
          for (const item of affectedItems) {
            const lineTotal = calculateJobOrderTotal(Number(item.quantity) || 0, nextRate);
            updateItemStmt.run(d.name, d.description, nextUnit, nextRate, lineTotal, Number(item.id));
            affectedInvoiceIds.add(Number(item.invoice_id));
          }
          const getInvStmt = tx.prepare(
            `SELECT id, job_order_id, tax_amount, discount_amount, paid_amount, status FROM invoices WHERE id = ?`
          );
          const getSubtotalStmt = tx.prepare(
            `SELECT COALESCE(SUM(line_total), 0) AS subtotal FROM invoice_items WHERE invoice_id = ?`
          );
          const getPayCountStmt = tx.prepare(
            `SELECT COUNT(*) AS cnt FROM payments
             WHERE invoice_id = ? OR (? IS NOT NULL AND job_order_id = ? AND invoice_id IS NULL)`
          );
          const updateInvTotalsStmt = tx.prepare(
            `UPDATE invoices SET subtotal = ?, total_amount = ?, updated_at = datetime('now') WHERE id = ?`
          );
          const updateInvStatusStmt = tx.prepare(
            `UPDATE invoices SET status = ?, updated_at = datetime('now') WHERE id = ?`
          );
          for (const invoiceId of affectedInvoiceIds) {
            const inv = getInvStmt.get(invoiceId);
            if (!inv || inv.status === "Cancelled") continue;
            const subRow = getSubtotalStmt.get(invoiceId);
            const nextSubtotal = Math.round(Number(subRow?.subtotal ?? 0) * 100) / 100;
            const nextTotal = Math.max(
              0,
              Math.round((nextSubtotal + Number(inv.tax_amount ?? 0) - Number(inv.discount_amount ?? 0)) * 100) / 100
            );
            updateInvTotalsStmt.run(nextSubtotal, nextTotal, invoiceId);
            const joId = inv.job_order_id ? Number(inv.job_order_id) : null;
            const payRow = getPayCountStmt.get(invoiceId, joId, joId);
            if (Number(payRow?.cnt ?? 0) > 0) {
              recomputeInvoiceAndJobOrder(tx, invoiceId, joId);
            } else {
              const nextStatus = deriveInvoiceStatus(nextTotal, Number(inv.paid_amount ?? 0));
              updateInvStatusStmt.run(nextStatus, invoiceId);
            }
          }
          const refreshedProduct = tx.prepare(
            `SELECT p.*, pc.name AS category_name
               FROM products p
               LEFT JOIN product_categories pc ON pc.id = p.category_id
               WHERE p.id = ?`
          ).get(id);
          if (req.authUser) {
            writeAuditLog(
              req.authUser,
              "UPDATE",
              "Product",
              id,
              `Updated ${d.code} (${d.name}) rate ${existing.base_rate} \u2192 ${nextRate} and propagated to ${affectedInvoiceIds.size} invoice(s) (${affectedItems.length} item(s))`
            );
          }
          return {
            product: refreshedProduct,
            updated_invoices_count: affectedInvoiceIds.size,
            updated_items_count: affectedItems.length
          };
        });
        res.json(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "";
        if (msg === "PRODUCT_NOT_FOUND") {
          res.status(404).json({ error: "Product not found." });
          return;
        }
        if (msg === "INVALID_CATEGORY") {
          res.status(400).json({ error: "Selected product category does not exist." });
          return;
        }
        if (msg.includes("UNIQUE")) {
          res.status(409).json({ error: "Another product already uses that SKU / code." });
          return;
        }
        res.status(500).json({ error: "Failed to update product and previous invoices." });
      }
    }
  );
  router.delete("/master-data/:key/:id", requirePermission("settings.manage"), (req, res) => {
    const key = String(req.params.key || "");
    const id = parseId4(req.params.id);
    if (!MASTER_KEYS.has(key) || !id) {
      res.status(400).json({ error: "Invalid master data delete request" });
      return;
    }
    try {
      const result = withTransaction((tx) => {
        const selectMap = {
          machine_categories: "SELECT * FROM machine_categories WHERE id = ?",
          machines: "SELECT * FROM machines WHERE id = ?",
          product_categories: "SELECT * FROM product_categories WHERE id = ?",
          products: "SELECT * FROM products WHERE id = ?",
          supplier_categories: "SELECT * FROM supplier_categories WHERE id = ?",
          supplier_products: "SELECT * FROM supplier_catalog_products WHERE id = ?",
          paper_types: "SELECT * FROM paper_types WHERE id = ?",
          gsm_options: "SELECT * FROM gsm_options WHERE id = ?",
          paper_sizes: "SELECT * FROM paper_sizes WHERE id = ?",
          printing_colours: "SELECT * FROM printing_colours WHERE id = ?",
          finishing_options: "SELECT * FROM finishing_options WHERE id = ?",
          units: "SELECT * FROM units WHERE id = ?"
        };
        const existing = tx.prepare(selectMap[key]).get(id);
        if (!existing) {
          return { status: 404, error: "Record not found." };
        }
        const name = String(existing.name ?? "").trim();
        const reasons = [];
        switch (key) {
          case "machine_categories": {
            const linkedMachines = Number(tx.prepare(`SELECT COUNT(*) AS c FROM machines WHERE category_id = ?`).get(id)?.c ?? 0);
            if (linkedMachines > 0) reasons.push(`${linkedMachines} machine(s)`);
            break;
          }
          case "machines": {
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE machine_id = ?`).get(id)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE machine_id = ?`).get(id)?.c ?? 0);
            const linkedSlips = Number(tx.prepare(`SELECT COUNT(*) AS c FROM machine_slips WHERE machine_id = ?`).get(id)?.c ?? 0);
            const linkedHistory = Number(tx.prepare(`SELECT COUNT(*) AS c FROM production_history WHERE machine_id = ?`).get(id)?.c ?? 0);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            if (linkedSlips > 0) reasons.push(`${linkedSlips} machine slip(s)`);
            if (linkedHistory > 0) reasons.push(`${linkedHistory} production history record(s)`);
            break;
          }
          case "product_categories": {
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE category_id = ?`).get(id)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(product_category)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(product_category)) = lower(trim(?))`).get(name)?.c ?? 0);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            break;
          }
          case "products": {
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE product_id = ?`).get(id)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE product_id = ?`).get(id)?.c ?? 0);
            const linkedInvItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM invoice_items WHERE product_id = ?`).get(id)?.c ?? 0);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            if (linkedInvItems > 0) reasons.push(`${linkedInvItems} invoice item(s)`);
            break;
          }
          case "paper_types": {
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE lower(trim(default_paper_type)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(paper_type)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(paper_type)) = lower(trim(?))`).get(name)?.c ?? 0);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            break;
          }
          case "gsm_options": {
            const gsmVal = String(existing.gsm_value ?? "").trim();
            const candidates = Array.from(new Set([name.toLowerCase(), gsmVal.toLowerCase(), `${gsmVal}gsm`.toLowerCase(), `${gsmVal} gsm`.toLowerCase()].filter(Boolean)));
            const ph = candidates.map(() => "?").join(",");
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE lower(trim(default_gsm)) IN (${ph})`).get(...candidates)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(gsm)) IN (${ph})`).get(...candidates)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(gsm)) IN (${ph})`).get(...candidates)?.c ?? 0);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            break;
          }
          case "paper_sizes": {
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE lower(trim(default_paper_size)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(paper_size)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(paper_size)) = lower(trim(?))`).get(name)?.c ?? 0);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            break;
          }
          case "printing_colours": {
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE lower(trim(default_colour)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(colour)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(printing_colours)) = lower(trim(?))`).get(name)?.c ?? 0);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            break;
          }
          case "finishing_options": {
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE lower(trim(default_finishing)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(finishing)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(finishing)) = lower(trim(?))`).get(name)?.c ?? 0);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            break;
          }
          case "supplier_categories": {
            const linkedSuppliers = Number(tx.prepare(`SELECT COUNT(*) AS c FROM suppliers WHERE lower(trim(category)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedSupProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM supplier_catalog_products WHERE category_id = ?`).get(id)?.c ?? 0);
            if (linkedSuppliers > 0) reasons.push(`${linkedSuppliers} supplier(s)`);
            if (linkedSupProducts > 0) reasons.push(`${linkedSupProducts} supplier product(s)`);
            break;
          }
          case "supplier_products": {
            const linkedSuppliers = Number(tx.prepare(`SELECT COUNT(*) AS c FROM supplier_catalog_links WHERE catalog_product_id = ?`).get(id)?.c ?? 0);
            const linkedPurchases = Number(tx.prepare(`SELECT COUNT(*) AS c FROM purchase_items WHERE supplier_catalog_id = ?`).get(id)?.c ?? 0);
            if (linkedSuppliers > 0) reasons.push(`${linkedSuppliers} supplier assignment(s)`);
            if (linkedPurchases > 0) reasons.push(`${linkedPurchases} purchase item(s)`);
            break;
          }
          case "units": {
            const linkedPurchases = Number(tx.prepare(`SELECT COUNT(*) AS c FROM purchase_items WHERE lower(trim(unit)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(unit)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedOrderItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(unit)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE lower(trim(unit)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedSupProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM supplier_catalog_products WHERE lower(trim(unit)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedInvItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM invoice_items WHERE lower(trim(unit)) = lower(trim(?))`).get(name)?.c ?? 0);
            if (linkedPurchases > 0) reasons.push(`${linkedPurchases} purchase item(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedOrderItems > 0) reasons.push(`${linkedOrderItems} job order item(s)`);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedSupProducts > 0) reasons.push(`${linkedSupProducts} supplier product(s)`);
            if (linkedInvItems > 0) reasons.push(`${linkedInvItems} invoice item(s)`);
            break;
          }
        }
        if (reasons.length > 0) {
          return {
            status: 409,
            error: `Cannot delete "${name}" because it is currently used by ${reasons.join(", ")}. Reassign or mark it as Inactive instead.`
          };
        }
        const stmtMap = {
          machine_categories: "DELETE FROM machine_categories WHERE id = ?",
          machines: "DELETE FROM machines WHERE id = ?",
          product_categories: "DELETE FROM product_categories WHERE id = ?",
          products: "DELETE FROM products WHERE id = ?",
          supplier_categories: "DELETE FROM supplier_categories WHERE id = ?",
          supplier_products: "DELETE FROM supplier_catalog_products WHERE id = ?",
          paper_types: "DELETE FROM paper_types WHERE id = ?",
          gsm_options: "DELETE FROM gsm_options WHERE id = ?",
          paper_sizes: "DELETE FROM paper_sizes WHERE id = ?",
          printing_colours: "DELETE FROM printing_colours WHERE id = ?",
          finishing_options: "DELETE FROM finishing_options WHERE id = ?",
          units: "DELETE FROM units WHERE id = ?"
        };
        const info = tx.prepare(stmtMap[key]).run(id);
        if (info.changes === 0) {
          return { status: 404, error: "Record not found." };
        }
        return { status: 200, label: name };
      });
      if (result.error) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      if (req.authUser) writeAuditLog(req.authUser, "DELETE", key, id, `Removed ${result.label || `entry #${id}`}`);
      res.json({ ok: true });
    } catch {
      res.status(409).json({ error: "This item is referenced by existing records and cannot be deleted." });
    }
  });
  router.get("/roles", requirePermission("users.manage"), (_req, res) => {
    const db = getDb();
    const roles = db.prepare(`SELECT id, name, description, is_system FROM roles ORDER BY id ASC`).all();
    const permissions = db.prepare(`SELECT id, code, module, label FROM permissions ORDER BY module ASC, code ASC`).all();
    const links = db.prepare(`SELECT role_id, permission_id FROM role_permissions`).all();
    const permCodeById = /* @__PURE__ */ new Map();
    for (const p of permissions) permCodeById.set(Number(p.id), String(p.code));
    const permsByRole = /* @__PURE__ */ new Map();
    for (const l of links) {
      const rid = Number(l.role_id);
      const code = permCodeById.get(Number(l.permission_id));
      if (!code) continue;
      const arr = permsByRole.get(rid) || [];
      arr.push(code);
      permsByRole.set(rid, arr);
    }
    res.json({
      roles: roles.map((r) => ({ ...r, permissions: permsByRole.get(Number(r.id)) || [] })),
      permissions
    });
  });
  router.get("/users", requirePermission("users.manage"), (_req, res) => {
    const rows = getDb().prepare(
      `SELECT u.id, u.username, u.full_name, u.email, u.role_id, r.name AS role_name,
                u.is_active, u.last_login_at, u.created_at
         FROM users u JOIN roles r ON r.id = u.role_id ORDER BY u.id ASC`
    ).all();
    res.json({ users: rows });
  });
  router.post("/users", requirePermission("users.manage"), (req, res) => {
    const parsed = createUserSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const roleExists = db.prepare(`SELECT id FROM roles WHERE id = ?`).get(parsed.data.role_id);
    if (!roleExists) {
      res.status(400).json({ error: "Selected role does not exist." });
      return;
    }
    const { hash, salt } = hashPassword(parsed.data.password);
    try {
      const info = db.prepare(
        `INSERT INTO users (username, full_name, email, password_hash, password_salt, role_id, is_active)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(parsed.data.username.toLowerCase(), parsed.data.full_name, parsed.data.email, hash, salt, parsed.data.role_id, parsed.data.is_active);
      const user = loadUserWithPermissions(Number(info.lastInsertRowid));
      if (req.authUser) writeAuditLog(req.authUser, "CREATE", "User", parsed.data.username, `Created user account ${parsed.data.full_name}`);
      res.status(201).json({ user });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("UNIQUE")) {
        res.status(409).json({ error: "Username already exists." });
        return;
      }
      res.status(500).json({ error: "Failed to create user." });
    }
  });
  router.put("/users/:id", requirePermission("users.manage"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid user ID" });
      return;
    }
    const parsed = updateUserSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const existing = db.prepare(
      `SELECT u.id, u.username, u.role_id, u.is_active, r.name AS role_name
         FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`
    ).get(id);
    if (!existing) {
      res.status(404).json({ error: "User not found" });
      return;
    }
    const targetRole = db.prepare(`SELECT id, name FROM roles WHERE id = ?`).get(parsed.data.role_id);
    if (!targetRole) {
      res.status(400).json({ error: "Selected role does not exist." });
      return;
    }
    if (req.authUser && id === req.authUser.id && parsed.data.is_active === 0) {
      res.status(409).json({ error: "You cannot deactivate your own active account." });
      return;
    }
    if (existing.role_name === "Administrator" && existing.is_active === 1 && (parsed.data.is_active === 0 || targetRole.name !== "Administrator")) {
      const adminCount = Number(
        db.prepare(
          `SELECT COUNT(*) AS c FROM users u JOIN roles r ON r.id = u.role_id
             WHERE r.name = 'Administrator' AND u.is_active = 1`
        ).get()?.c ?? 0
      );
      if (adminCount <= 1) {
        res.status(409).json({ error: "Cannot deactivate or demote the last active Administrator account." });
        return;
      }
    }
    if (parsed.data.new_password) {
      const { hash, salt } = hashPassword(parsed.data.new_password);
      db.prepare(`UPDATE users SET full_name = ?, email = ?, role_id = ?, is_active = ?, password_hash = ?, password_salt = ?, updated_at = datetime('now') WHERE id = ?`).run(
        parsed.data.full_name,
        parsed.data.email,
        parsed.data.role_id,
        parsed.data.is_active,
        hash,
        salt,
        id
      );
      revokeUserSessions(id);
    } else {
      db.prepare(`UPDATE users SET full_name = ?, email = ?, role_id = ?, is_active = ?, updated_at = datetime('now') WHERE id = ?`).run(
        parsed.data.full_name,
        parsed.data.email,
        parsed.data.role_id,
        parsed.data.is_active,
        id
      );
      if (parsed.data.is_active === 0) {
        revokeUserSessions(id);
      }
    }
    const user = loadUserWithPermissions(id);
    if (req.authUser) writeAuditLog(req.authUser, "UPDATE", "User", String(existing.username), `Updated user account ${parsed.data.full_name}`);
    res.json({ user });
  });
  router.delete("/users/:id", requirePermission("users.manage"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid user ID" });
      return;
    }
    if (req.authUser && id === req.authUser.id) {
      res.status(409).json({ error: "You cannot delete your own logged-in account." });
      return;
    }
    const result = withTransaction((tx) => {
      const existing = tx.prepare(
        `SELECT u.id, u.username, u.full_name, u.is_active, r.name AS role_name
           FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`
      ).get(id);
      if (!existing) {
        return { status: 404, error: "User not found." };
      }
      if (existing.role_name === "Administrator") {
        const totalAdminCount = Number(
          tx.prepare(
            `SELECT COUNT(*) AS c FROM users u JOIN roles r ON r.id = u.role_id
               WHERE r.name = 'Administrator'`
          ).get()?.c ?? 0
        );
        if (totalAdminCount <= 1) {
          return { status: 409, error: "Cannot delete the last remaining Administrator account." };
        }
        if (existing.is_active === 1) {
          const activeAdminCount = Number(
            tx.prepare(
              `SELECT COUNT(*) AS c FROM users u JOIN roles r ON r.id = u.role_id
                 WHERE r.name = 'Administrator' AND u.is_active = 1`
            ).get()?.c ?? 0
          );
          if (activeAdminCount <= 1) {
            return { status: 409, error: "Cannot delete the last active Administrator account." };
          }
        }
      }
      tx.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(id);
      tx.prepare(`DELETE FROM users WHERE id = ?`).run(id);
      return {
        status: 200,
        deleted: { id: existing.id, username: existing.username, full_name: existing.full_name }
      };
    });
    if (result.error || !result.deleted) {
      res.status(result.status).json({ error: result.error || "Failed to delete user." });
      return;
    }
    if (req.authUser) {
      writeAuditLog(
        req.authUser,
        "DELETE",
        "User",
        result.deleted.username,
        `Deleted user account ${result.deleted.full_name}`
      );
    }
    res.json({ ok: true, deletedId: result.deleted.id });
  });
  router.post("/roles", requirePermission("users.manage"), (req, res) => {
    const schema = z3.object({
      name: z3.string().trim().min(2).max(60),
      description: z3.string().trim().max(300).default(""),
      permissions: z3.array(z3.string()).default([])
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    try {
      const created = withTransaction((tx) => {
        const info = tx.prepare(`INSERT INTO roles (name, description, is_system) VALUES (?, ?, 0)`).run(parsed.data.name, parsed.data.description);
        const roleId = Number(info.lastInsertRowid);
        const permStmt = tx.prepare(`SELECT id FROM permissions WHERE code = ?`);
        const linkStmt = tx.prepare(`INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)`);
        for (const code of parsed.data.permissions) {
          const p = permStmt.get(code);
          if (p?.id) linkStmt.run(roleId, Number(p.id));
        }
        return roleId;
      });
      if (req.authUser) writeAuditLog(req.authUser, "CREATE", "Role", parsed.data.name, `Created custom role with ${parsed.data.permissions.length} permissions`);
      res.status(201).json({ id: created, name: parsed.data.name });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("UNIQUE")) {
        res.status(409).json({ error: "A role with this name already exists." });
        return;
      }
      res.status(500).json({ error: "Failed to create custom role." });
    }
  });
  router.put("/roles/:id", requirePermission("users.manage"), (req, res) => {
    const id = parseId4(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid role ID" });
      return;
    }
    const schema = z3.object({
      description: z3.string().trim().max(300).optional(),
      permissions: z3.array(z3.string())
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const role = db.prepare(`SELECT id, name FROM roles WHERE id = ?`).get(id);
    if (!role) {
      res.status(404).json({ error: "Role not found" });
      return;
    }
    if (role.name === "Administrator") {
      res.status(400).json({ error: "Administrator role permissions cannot be restricted." });
      return;
    }
    withTransaction((tx) => {
      if (typeof parsed.data.description === "string") {
        tx.prepare(`UPDATE roles SET description = ? WHERE id = ?`).run(parsed.data.description, id);
      }
      tx.prepare(`DELETE FROM role_permissions WHERE role_id = ?`).run(id);
      const permStmt = tx.prepare(`SELECT id FROM permissions WHERE code = ?`);
      const linkStmt = tx.prepare(`INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)`);
      for (const code of parsed.data.permissions) {
        const p = permStmt.get(code);
        if (p?.id) linkStmt.run(id, Number(p.id));
      }
    });
    if (req.authUser) writeAuditLog(req.authUser, "UPDATE", "Role", role.name, `Updated role permissions (${parsed.data.permissions.length} assigned)`);
    res.json({ ok: true });
  });
  router.get("/sequences", requirePermission("settings.manage"), (_req, res) => {
    const db = getDb();
    syncDocumentSequences(db);
    const sequences = db.prepare(`SELECT * FROM document_sequences ORDER BY seq_key ASC`).all();
    res.json({ sequences });
  });
  router.put("/sequences/:key", requirePermission("settings.manage"), (req, res) => {
    const seqKey = String(req.params.key || "").trim();
    const schema = z3.object({
      prefix: z3.string().trim().min(1).max(12).regex(/^[A-Za-z0-9]+$/, "Prefix must be letters or numbers only"),
      padding: z3.coerce.number().int().min(3).max(8),
      separator: z3.enum(["-", "/", ""]),
      include_year: z3.coerce.number().int().min(0).max(1)
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }
    const db = getDb();
    const existing = db.prepare(`SELECT seq_key FROM document_sequences WHERE seq_key = ?`).get(seqKey);
    if (!existing) {
      res.status(404).json({ error: "Sequence key not found" });
      return;
    }
    db.prepare(
      `UPDATE document_sequences
       SET prefix = ?, padding = ?, separator = ?, include_year = ?, updated_at = datetime('now')
       WHERE seq_key = ?`
    ).run(parsed.data.prefix.toUpperCase(), parsed.data.padding, parsed.data.separator, parsed.data.include_year, seqKey);
    const settingKeyMap = {
      customer: "prefix_customer",
      job_order: "prefix_job_order",
      invoice: "prefix_invoice",
      machine_slip: "prefix_machine_slip",
      payment: "prefix_payment",
      expense: "prefix_expense",
      purchase: "prefix_purchase",
      adjustment: "prefix_adjustment",
      supplier_payment: "prefix_supplier_payment",
      employee: "prefix_employee"
    };
    if (settingKeyMap[seqKey]) {
      db.prepare(
        `INSERT INTO company_settings (setting_key, setting_value, updated_at) VALUES (?, ?, datetime('now'))
         ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')`
      ).run(settingKeyMap[seqKey], parsed.data.prefix.toUpperCase());
    }
    if (req.authUser) writeAuditLog(req.authUser, "UPDATE", "Sequence", seqKey, `Updated numbering format: ${parsed.data.prefix.toUpperCase()}${parsed.data.separator}${parsed.data.include_year ? "YYYY" + parsed.data.separator : ""}${"0".repeat(parsed.data.padding)}`);
    res.json({ sequence: db.prepare(`SELECT * FROM document_sequences WHERE seq_key = ?`).get(seqKey) });
  });
  router.get("/system/lan-info", requirePermission("settings.manage"), (_req, res) => {
    const port = Number(process.env.PORT || 3e3);
    res.json({
      app_version: APP_VERSION,
      port,
      hostname: os.hostname(),
      platform: os.platform(),
      lan_urls: getLanUrls(port),
      local_url: `http://localhost:${port}`,
      db_path: DB_PATH,
      db_size_bytes: getDbFileSize(),
      integrity: verifyLiveDatabaseIntegrity()
    });
  });
  router.get("/reports/analytics", requirePermission("reports.view"), (req, res) => {
    const db = getDb();
    const preset = String(req.query.preset || "this_month");
    const now = /* @__PURE__ */ new Date();
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    let from = "";
    let to = iso(now);
    let periodLabel = "This Month";
    if (preset === "today") {
      from = iso(now);
      to = iso(now);
      periodLabel = "Today";
    } else if (preset === "yesterday") {
      const y = new Date(now.getTime() - 864e5);
      from = iso(y);
      to = iso(y);
      periodLabel = "Yesterday";
    } else if (preset === "this_week") {
      const dow = now.getDay();
      const diff = dow === 0 ? 6 : dow - 1;
      const start = new Date(now.getTime() - diff * 864e5);
      from = iso(start);
      to = iso(now);
      periodLabel = "This Week";
    } else if (preset === "this_month") {
      from = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
      to = iso(now);
      periodLabel = "This Month";
    } else if (preset === "last_month") {
      const firstLast = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const endLast = new Date(now.getFullYear(), now.getMonth(), 0);
      from = iso(firstLast);
      to = iso(endLast);
      periodLabel = "Last Month";
    } else if (preset === "this_year") {
      from = `${now.getFullYear()}-01-01`;
      to = iso(now);
      periodLabel = "This Year";
    } else if (preset === "custom") {
      const qf = String(req.query.from || "");
      const qt = String(req.query.to || "");
      if (/^\d{4}-\d{2}-\d{2}$/.test(qf)) from = qf;
      if (/^\d{4}-\d{2}-\d{2}$/.test(qt)) to = qt;
      periodLabel = from && to ? `${from} to ${to}` : "All Time";
    } else {
      from = "2000-01-01";
      to = "2099-12-31";
      periodLabel = "All Time";
    }
    const df = from || "2000-01-01";
    const dt = to || "2099-12-31";
    const totalSales = Number(
      db.prepare(`SELECT COALESCE(SUM(total_amount), 0) AS s FROM invoices WHERE status NOT IN ('Cancelled','Void') AND invoice_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );
    const invoiceCount = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM invoices WHERE status NOT IN ('Cancelled','Void') AND invoice_date BETWEEN ? AND ?`).get(df, dt)?.c ?? 0
    );
    const totalPayments = Number(
      db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE payment_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );
    const paymentCount = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM payments WHERE payment_date BETWEEN ? AND ?`).get(df, dt)?.c ?? 0
    );
    const recvTotals = getCustomerBalanceTotals(db);
    const totalExpenses = Number(
      db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM expenses WHERE expense_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );
    const totalPurchases = Number(
      db.prepare(`SELECT COALESCE(SUM(total_amount), 0) AS s FROM purchases WHERE status != 'Cancelled' AND purchase_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );
    const supplierPaidInPeriod = Number(
      db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM supplier_payments WHERE payment_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );
    const totalSalaries = Number(
      db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM salary_payments WHERE payment_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );
    const totalLoanIssuedCashOut = Number(
      db.prepare(
        `SELECT COALESCE(SUM(CASE WHEN direction = 'Cash Out' THEN amount ELSE -amount END), 0) AS s
         FROM cashbook_entries
         WHERE reference_type LIKE 'employee_loan%' AND category = 'Employee Loan Issued' AND entry_date BETWEEN ? AND ?`
      ).get(df, dt)?.s ?? 0
    );
    const totalLoanRepaidCashIn = Number(
      db.prepare(
        `SELECT COALESCE(SUM(CASE WHEN direction = 'Cash In' THEN amount ELSE -amount END), 0) AS s
         FROM cashbook_entries
         WHERE reference_type LIKE 'employee_loan%' AND category = 'Employee Loan Repayment' AND entry_date BETWEEN ? AND ?`
      ).get(df, dt)?.s ?? 0
    );
    const totalLoanReceivable = Number(
      db.prepare(`SELECT COALESCE(SUM(outstanding_balance), 0) AS s FROM employee_loans WHERE status = 'Active'`).get()?.s ?? 0
    );
    const totalLoanDeductions = Number(
      db.prepare(`SELECT COALESCE(SUM(loan_deduction), 0) AS s FROM salary_payments WHERE payment_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );
    const netProfit = totalSales - totalPurchases - totalExpenses;
    const netCashFlow = totalPayments + totalLoanRepaidCashIn - totalExpenses - supplierPaidInPeriod - totalLoanIssuedCashOut;
    const customerSales = db.prepare(`
      SELECT c.id, c.customer_code, c.name, c.company_name,
             COUNT(DISTINCT i.id) AS invoice_count,
             COALESCE(SUM(i.total_amount), 0) AS sales,
             COALESCE(SUM(i.paid_amount), 0) AS paid,
             COALESCE(SUM(i.total_amount - i.paid_amount), 0) AS unpaid
      FROM customers c
      JOIN invoices i ON i.customer_id = c.id
      WHERE i.status NOT IN ('Cancelled','Void') AND i.invoice_date BETWEEN ? AND ?
      GROUP BY c.id
      ORDER BY sales DESC
    `).all(df, dt);
    const productSales = db.prepare(`
      SELECT ii.product_name,
             COALESCE(SUM(ii.quantity), 0) AS total_qty,
             COUNT(DISTINCT ii.invoice_id) AS invoice_count,
             COALESCE(SUM(ii.line_total), 0) AS revenue
      FROM invoice_items ii
      JOIN invoices i ON i.id = ii.invoice_id
      WHERE i.status NOT IN ('Cancelled','Void') AND i.invoice_date BETWEEN ? AND ?
      GROUP BY ii.product_name
      ORDER BY revenue DESC
      LIMIT 25
    `).all(df, dt);
    const machineOrders = db.prepare(`
      SELECT COALESCE(m.name, 'Unassigned') AS machine_name,
             COUNT(jo.id) AS order_count,
             COALESCE(SUM(jo.quantity), 0) AS total_qty,
             COALESCE(SUM(CASE WHEN jo.status IN ('Pending','Assigned','In Production','On Hold') THEN 1 ELSE 0 END), 0) AS active_count
      FROM job_orders jo
      LEFT JOIN machines m ON m.id = jo.machine_id
      WHERE jo.order_date BETWEEN ? AND ?
      GROUP BY COALESCE(m.name, 'Unassigned')
      ORDER BY order_count DESC
    `).all(df, dt);
    const jobStatusBreakdown = db.prepare(`
      SELECT status, COUNT(*) AS count, COALESCE(SUM(total_amount), 0) AS value
      FROM job_orders
      WHERE order_date BETWEEN ? AND ?
      GROUP BY status
      ORDER BY count DESC
    `).all(df, dt);
    const salaryBreakdown = db.prepare(`
      SELECT e.employee_code, e.full_name, e.designation, sp.month_label,
             sp.base_salary, sp.bonus, sp.advance_amount, sp.loan_deduction, sp.deductions,
             sp.amount AS paid_amount, sp.remaining_salary, sp.payment_date, sp.status
      FROM salary_payments sp
      JOIN employees e ON e.id = sp.employee_id
      WHERE sp.payment_date BETWEEN ? AND ?
      ORDER BY sp.payment_date DESC
    `).all(df, dt);
    const supplierPurchases = db.prepare(`
      SELECT s.supplier_code, s.company_name, s.name,
             COUNT(p.id) AS purchase_count,
             COALESCE(SUM(p.total_amount), 0) AS total_purchased,
             COALESCE(SUM(p.paid_amount), 0) AS total_paid,
             COALESCE(SUM(p.remaining_amount), 0) AS pending
      FROM suppliers s
      JOIN purchases p ON p.supplier_id = s.id
      WHERE p.status != 'Cancelled' AND p.purchase_date BETWEEN ? AND ?
      GROUP BY s.id
      ORDER BY total_purchased DESC
    `).all(df, dt);
    const paymentMethods = db.prepare(`
      SELECT method, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total
      FROM payments
      WHERE payment_date BETWEEN ? AND ?
      GROUP BY method
      ORDER BY total DESC
    `).all(df, dt);
    const todayIso = iso(now);
    const todayMs = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
    const rawPendingInvoices = db.prepare(`
      WITH inv_payments AS (
        SELECT
          i.id AS invoice_id,
          COUNT(p.id) AS payment_count,
          COALESCE(SUM(p.amount), 0) AS payments_sum
        FROM invoices i
        LEFT JOIN payments p
          ON p.invoice_id = i.id
             OR (i.job_order_id IS NOT NULL AND p.job_order_id = i.job_order_id AND p.invoice_id IS NULL)
        WHERE i.status NOT IN ('Cancelled', 'Void')
        GROUP BY i.id
      )
      SELECT
        i.id,
        i.customer_id,
        i.invoice_number,
        i.invoice_date,
        i.due_date,
        i.total_amount,
        ip.payment_count,
        CASE
          WHEN ip.payment_count > 0 THEN ROUND(ip.payments_sum, 2)
          ELSE ROUND(COALESCE(i.paid_amount, 0), 2)
        END AS paid_amount,
        c.customer_code,
        c.name AS customer_name,
        c.company_name AS customer_company,
        c.mobile AS customer_mobile
      FROM invoices i
      JOIN inv_payments ip ON ip.invoice_id = i.id
      JOIN customers c ON c.id = i.customer_id
      WHERE i.status NOT IN ('Cancelled', 'Void')
      ORDER BY CASE WHEN i.due_date IS NULL OR i.due_date = '' THEN 1 ELSE 0 END ASC,
               i.due_date ASC,
               i.invoice_date ASC,
               i.id ASC
    `).all();
    const pendingInvoices = rawPendingInvoices.map((row) => {
      const totalAmount = Math.round(Number(row.total_amount ?? 0) * 100) / 100;
      const paidAmount = Math.round(Math.max(0, Number(row.paid_amount ?? 0)) * 100) / 100;
      const balance = Math.round((totalAmount - paidAmount) * 100) / 100;
      const dueDate = String(row.due_date || "");
      const isOverdue = Boolean(/^\d{4}-\d{2}-\d{2}$/.test(dueDate) && dueDate < todayIso && balance > 9e-3);
      let daysOverdue = 0;
      if (isOverdue) {
        const [y, m, d] = dueDate.split("-").map(Number);
        daysOverdue = Math.max(1, Math.round((todayMs - Date.UTC(y, m - 1, d)) / 864e5));
      }
      return {
        id: Number(row.id),
        customer_id: Number(row.customer_id),
        invoice_number: String(row.invoice_number),
        invoice_date: String(row.invoice_date || ""),
        due_date: dueDate,
        total_amount: totalAmount,
        paid_amount: paidAmount,
        balance,
        status: paidAmount <= 9e-3 ? "Unpaid" : "Partially Paid",
        payment_count: Number(row.payment_count ?? 0),
        is_overdue: isOverdue,
        days_overdue: daysOverdue,
        customer_code: String(row.customer_code || ""),
        customer_name: String(row.customer_name || ""),
        customer_company: String(row.customer_company || ""),
        customer_mobile: String(row.customer_mobile || "")
      };
    }).filter((row) => row.balance > 9e-3);
    const expenseByCategory = db.prepare(`
      SELECT category, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total
      FROM expenses
      WHERE expense_date BETWEEN ? AND ?
      GROUP BY category
      ORDER BY total DESC
    `).all(df, dt);
    const expensesList = db.prepare(`
      SELECT expense_number, expense_date, category, title, vendor, payment_method, amount
      FROM expenses
      WHERE expense_date BETWEEN ? AND ?
      ORDER BY expense_date DESC
    `).all(df, dt);
    const purchasesList = db.prepare(`
      SELECT p.purchase_number, p.purchase_date, s.company_name, s.name AS supplier_name,
             p.item_description, p.quantity, p.unit_cost, p.total_amount, p.paid_amount, p.remaining_amount, p.status
      FROM purchases p
      JOIN suppliers s ON s.id = p.supplier_id
      WHERE p.purchase_date BETWEEN ? AND ?
      ORDER BY p.purchase_date DESC
    `).all(df, dt);
    const dailySales = db.prepare(`
      SELECT invoice_date AS label, COALESCE(SUM(total_amount), 0) AS sales
      FROM invoices
      WHERE status NOT IN ('Cancelled','Void') AND invoice_date BETWEEN ? AND ?
      GROUP BY invoice_date
      ORDER BY invoice_date ASC
      LIMIT 62
    `).all(df, dt);
    res.json({
      period: { preset, label: periodLabel, from: df, to: dt },
      accounting_note: "Sales are recognized on an accrual basis from issued non-cancelled invoices (unpaid invoices are NOT counted as cash received). Net Profit = Invoiced Sales \u2212 Supplier Purchases \u2212 Operating Expenses. Salaries paid are shown separately and tracked within operating expenses where booked; Net Cash Flow = Cash Received \u2212 Operating Expenses \u2212 Supplier Payments.",
      summary: {
        total_sales: totalSales,
        invoice_count: invoiceCount,
        total_payments: totalPayments,
        payment_count: paymentCount,
        outstanding_receivables: recvTotals.pending,
        total_expenses: totalExpenses,
        total_purchases: totalPurchases,
        supplier_paid_in_period: supplierPaidInPeriod,
        total_salaries: totalSalaries,
        total_loan_issued_cash_out: Math.round(totalLoanIssuedCashOut * 100) / 100,
        total_loan_repaid_cash_in: Math.round(totalLoanRepaidCashIn * 100) / 100,
        total_loan_receivable: Math.round(totalLoanReceivable * 100) / 100,
        total_loan_deductions: Math.round(totalLoanDeductions * 100) / 100,
        net_profit: netProfit,
        net_cash_flow: netCashFlow
      },
      customer_sales: customerSales,
      product_sales: productSales,
      machine_orders: machineOrders,
      job_status_breakdown: jobStatusBreakdown,
      salary_breakdown: salaryBreakdown,
      supplier_purchases: supplierPurchases,
      payment_methods: paymentMethods,
      pending_invoices: pendingInvoices,
      expense_by_category: expenseByCategory,
      expenses_list: expensesList,
      purchases_list: purchasesList,
      daily_sales: dailySales
    });
  });
  router.get("/audit-logs", requirePermission("users.manage"), (req, res) => {
    const q = String(req.query.q || "").trim().toLowerCase();
    const db = getDb();
    if (q) {
      const like = `%${q}%`;
      const logs = db.prepare(
        `SELECT * FROM audit_logs
           WHERE lower(username) LIKE ? OR lower(action) LIKE ? OR lower(entity_type) LIKE ? OR lower(details) LIKE ?
           ORDER BY id DESC LIMIT 200`
      ).all(like, like, like, like);
      res.json({ logs });
      return;
    }
    res.json({ logs: db.prepare(`SELECT * FROM audit_logs ORDER BY id DESC LIMIT 200`).all() });
  });
  router.get("/backups", requirePermission("backups.manage"), (_req, res) => {
    const backups = getDb().prepare(`SELECT * FROM backups ORDER BY id DESC`).all();
    const settings = getSettingsMap3();
    res.json({
      backups,
      db_size_bytes: getDbFileSize(),
      db_path: DB_PATH,
      backup_dir: BACKUP_DIR,
      integrity: verifyLiveDatabaseIntegrity(),
      auto_backup: {
        enabled: settings.auto_backup_enabled === "1",
        interval_hours: Number(settings.auto_backup_interval_hours || 24),
        last_run: settings.auto_backup_last_run || ""
      }
    });
  });
  router.get("/backups/integrity", requirePermission("backups.manage"), (_req, res) => {
    res.json({ integrity: verifyLiveDatabaseIntegrity() });
  });
  router.put("/backups/auto-config", requirePermission("backups.manage"), (req, res) => {
    const enabled = Boolean(req.body?.enabled);
    const rawInterval = Number(req.body?.interval_hours);
    const intervalHours = Number.isFinite(rawInterval) ? Math.max(1, Math.min(168, Math.round(rawInterval))) : 24;
    const db = getDb();
    const upsert = db.prepare(
      `INSERT INTO company_settings (setting_key, setting_value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')`
    );
    upsert.run("auto_backup_enabled", enabled ? "1" : "0");
    upsert.run("auto_backup_interval_hours", String(intervalHours));
    if (req.authUser) writeAuditLog(req.authUser, "UPDATE", "BackupConfig", "auto_backup", `Auto-backup ${enabled ? "enabled" : "disabled"} (every ${intervalHours}h)`);
    res.json({ enabled, interval_hours: intervalHours });
  });
  router.post("/backups", requirePermission("backups.manage"), (req, res) => {
    const notes = typeof req.body?.notes === "string" ? req.body.notes.trim().slice(0, 200) : "";
    try {
      const backup = createDatabaseBackup(req.authUser?.username || "system", notes);
      if (req.authUser) writeAuditLog(req.authUser, "BACKUP", "Database", backup.filename, `Created SQLite backup (${backup.size_bytes} bytes)`);
      res.status(201).json({ backup });
    } catch {
      res.status(500).json({ error: "Failed to create database backup snapshot." });
    }
  });
  router.post("/backups/:filename/verify", requirePermission("backups.manage"), (req, res) => {
    const filename = path3.basename(String(req.params.filename || ""));
    if (!/^usprintings-backup-[A-Za-z0-9_.-]+\.sqlite$/.test(filename)) {
      res.status(400).json({ error: "Invalid backup filename" });
      return;
    }
    const targetPath = path3.resolve(BACKUP_DIR, filename);
    if (!targetPath.startsWith(BACKUP_DIR + path3.sep) || !fs2.existsSync(targetPath)) {
      res.status(404).json({ error: "Backup file not found" });
      return;
    }
    try {
      const verification = verifyBackupFile(targetPath);
      res.json({ filename, verification });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Verification failed" });
    }
  });
  router.post("/backups/restore", requirePermission("backups.manage"), (req, res) => {
    const filename = path3.basename(String(req.body?.filename || ""));
    if (!/^usprintings-backup-[A-Za-z0-9_.-]+\.sqlite$/.test(filename)) {
      res.status(400).json({ error: "Invalid backup filename" });
      return;
    }
    const targetPath = path3.resolve(BACKUP_DIR, filename);
    if (!targetPath.startsWith(BACKUP_DIR + path3.sep) || !fs2.existsSync(targetPath)) {
      res.status(404).json({ error: "Backup file not found" });
      return;
    }
    try {
      const result = restoreDatabaseFromBackup(targetPath, req.authUser?.username || "admin", filename);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Restore failed" });
    }
  });
  router.post("/backups/upload", requirePermission("backups.manage"), (req, res) => {
    const base64 = typeof req.body?.content_base64 === "string" ? req.body.content_base64 : "";
    const restoreNow = Boolean(req.body?.restore_now);
    if (!base64) {
      res.status(400).json({ error: "Backup file content is required." });
      return;
    }
    const buf = Buffer.from(base64, "base64");
    if (buf.length < 1024 || buf.length > 18 * 1024 * 1024) {
      res.status(400).json({ error: "Backup file size must be between 1 KB and 18 MB (JSON upload limit is 25 MB)." });
      return;
    }
    const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
    const filename = `usprintings-backup-uploaded-${stamp}.sqlite`;
    const targetPath = path3.resolve(BACKUP_DIR, filename);
    if (!targetPath.startsWith(BACKUP_DIR + path3.sep)) {
      res.status(400).json({ error: "Invalid backup destination path." });
      return;
    }
    let committed = false;
    try {
      fs2.writeFileSync(targetPath, buf);
      const verification = verifyBackupFile(targetPath);
      if (!verification.ok) {
        fs2.unlinkSync(targetPath);
        res.status(400).json({ error: `Uploaded file failed SQLite integrity check: ${verification.status}` });
        return;
      }
      const db = getDb();
      db.prepare(`INSERT INTO backups (filename, size_bytes, created_by, notes) VALUES (?, ?, ?, ?)`).run(
        filename,
        buf.length,
        req.authUser?.username || "admin",
        "Uploaded external backup"
      );
      committed = true;
      if (req.authUser) {
        writeAuditLog(req.authUser, "UPLOAD", "Database", filename, `Uploaded backup (${buf.length} bytes)${restoreNow ? " and restored" : ""}`);
      }
      if (restoreNow) {
        const result = restoreDatabaseFromBackup(targetPath, req.authUser?.username || "admin", filename);
        res.status(201).json({ filename, verification, restored: true, ...result });
        return;
      }
      res.status(201).json({ filename, verification, restored: false });
    } catch (err) {
      if (!committed && fs2.existsSync(targetPath)) {
        try {
          fs2.unlinkSync(targetPath);
        } catch {
        }
      }
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to process uploaded backup." });
    }
  });
  router.get("/backups/:filename/download", requirePermission("backups.manage"), (req, res) => {
    const filename = path3.basename(String(req.params.filename || ""));
    if (!/^usprintings-backup-[A-Za-z0-9_.-]+\.sqlite$/.test(filename)) {
      res.status(400).json({ error: "Invalid backup filename" });
      return;
    }
    const targetPath = path3.resolve(BACKUP_DIR, filename);
    if (!targetPath.startsWith(BACKUP_DIR + path3.sep) || !fs2.existsSync(targetPath)) {
      res.status(404).json({ error: "Backup file not found" });
      return;
    }
    res.download(targetPath, filename);
  });
  router.get("/demo-data/status", requirePermission("backups.manage"), (_req, res) => {
    try {
      res.json(getDemoDataStatus());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Unable to read demo data status" });
    }
  });
  router.post("/demo-data/load", requirePermission("backups.manage"), (req, res) => {
    try {
      const result = seedDemoData(req.authUser?.username || "system");
      res.status(result.already_loaded ? 200 : 201).json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Unable to load demo data" });
    }
  });
  router.delete("/demo-data", requirePermission("backups.manage"), (req, res) => {
    try {
      const result = removeDemoData(req.authUser?.username || "system");
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Unable to remove demo data" });
    }
  });
  registerBulkRoutes(router);
  registerHrPayrollRoutes(router);
  registerEmployeeLoanRoutes(router);
  registerEmployeeProfileRoutes(router);
  return router;
}

// server.ts
dotenv.config();
var PORT = Number(process.env.PORT || 3e3);
var HOST = process.env.HOST || "0.0.0.0";
var isProduction = process.env.NODE_ENV === "production" || process.env.ELECTRON_DESKTOP === "1";
getDb();
seedInitialData();
syncEnvAdminAccount();
function checkScheduledAutoBackup() {
  try {
    const db = getDb();
    const rows = db.prepare(
      "SELECT setting_key, setting_value FROM company_settings WHERE setting_key IN ('auto_backup_enabled', 'auto_backup_interval_hours', 'auto_backup_last_run')"
    ).all();
    const cfg = {};
    for (const r of rows) cfg[r.setting_key] = r.setting_value;
    if (cfg.auto_backup_enabled !== "1") return;
    const parsedInterval = Number(cfg.auto_backup_interval_hours || "24");
    const intervalHours = Number.isFinite(parsedInterval) ? Math.max(1, Math.min(168, Math.round(parsedInterval))) : 24;
    const lastRunMs = cfg.auto_backup_last_run ? Date.parse(cfg.auto_backup_last_run) : 0;
    const elapsedMs = Date.now() - (Number.isFinite(lastRunMs) ? lastRunMs : 0);
    if (elapsedMs < intervalHours * 3600 * 1e3) return;
    const backup = createDatabaseBackup("auto-scheduler", "Scheduled automatic backup");
    const now = (/* @__PURE__ */ new Date()).toISOString();
    db.prepare(
      `INSERT INTO company_settings (setting_key, setting_value, updated_at) VALUES ('auto_backup_last_run', ?, ?)
       ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = excluded.updated_at`
    ).run(now, now);
    console.log(`[auto-backup] Created scheduled snapshot: ${backup.filename}`);
  } catch (err) {
    console.error("[auto-backup] Scheduled backup check failed:", err);
  }
}
var app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(express.json({ limit: "25mb" }));
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});
app.use("/api", createApiRouter());
app.use("/api", (_req, res) => {
  res.status(404).json({ error: "API endpoint not found." });
});
app.use((err, req, res, next) => {
  if (!req.path.startsWith("/api")) {
    next(err);
    return;
  }
  const e = err;
  if (e?.type === "entity.too.large" || e?.status === 413) {
    res.status(413).json({ error: "Request payload is too large (maximum 25 MB JSON body)." });
    return;
  }
  if (e?.type === "entity.parse.failed" || err instanceof SyntaxError && e?.status === 400) {
    res.status(400).json({ error: "Invalid JSON in request body." });
    return;
  }
  next(err);
});
async function startServer() {
  if (!isProduction) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const envStaticDir = process.env.STATIC_DIR?.trim();
    const candidateDist = envStaticDir ? path4.resolve(envStaticDir) : "";
    const distDir = candidateDist && fs3.existsSync(path4.join(candidateDist, "index.html")) ? candidateDist : path4.resolve(process.cwd(), "dist");
    if (envStaticDir && distDir !== candidateDist) {
      console.warn(`[server] Ignoring missing/incomplete STATIC_DIR="${envStaticDir}". Using ${distDir}.`);
    }
    if (fs3.existsSync(path4.join(distDir, "index.html"))) {
      app.use(express.static(distDir));
      app.get("*", (_req, res) => {
        res.sendFile(path4.join(distDir, "index.html"));
      });
    } else {
      console.error(`[server] Missing production frontend build (index.html) at: ${distDir}`);
    }
  }
  let shuttingDown = false;
  let backupTimer = null;
  let initialBackupTimer = null;
  const server = app.listen(PORT, HOST, () => {
    const addr = server.address();
    const actualPort = typeof addr === "object" && addr ? addr.port : PORT;
    console.log(`US Printings ERP server running at http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${actualPort}`);
    backupTimer = setInterval(checkScheduledAutoBackup, 15 * 60 * 1e3);
    backupTimer.unref();
    initialBackupTimer = setTimeout(checkScheduledAutoBackup, 2e4);
    initialBackupTimer.unref();
  });
  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      console.error(`[server] Port ${PORT} is already in use on ${HOST}. Close the conflicting process or set a different PORT.`);
    } else if (err.code === "EACCES") {
      console.error(`[server] Permission denied while binding to ${HOST}:${PORT}.`);
    } else {
      console.error("[server] HTTP server failed to start:", err);
    }
    closeDb();
    process.exit(1);
  });
  const gracefulShutdown = (reason) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] Shutting down cleanly (${reason})...`);
    if (backupTimer) clearInterval(backupTimer);
    if (initialBackupTimer) clearTimeout(initialBackupTimer);
    const finalizeDb = () => {
      try {
        const db = getDb();
        db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      } catch (err) {
        console.error("[server] WAL checkpoint warning during shutdown:", err);
      }
      closeDb();
      console.log("[server] SQLite closed cleanly.");
      process.exit(0);
    };
    const forceTimer = setTimeout(finalizeDb, 4e3);
    forceTimer.unref();
    server.close(() => {
      clearTimeout(forceTimer);
      finalizeDb();
    });
  };
  process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
  process.on("SIGINT", () => gracefulShutdown("SIGINT"));
  process.on("message", (msg) => {
    if (msg === "shutdown") gracefulShutdown("IPC shutdown");
  });
  if (process.env.ELECTRON_DESKTOP === "1" && process.stdin) {
    process.stdin.setEncoding("utf8");
    let buf = "";
    process.stdin.on("data", (chunk) => {
      buf += String(chunk);
      if (buf.includes("SHUTDOWN")) {
        gracefulShutdown("desktop stdin SHUTDOWN");
      }
    });
    process.stdin.on("end", () => gracefulShutdown("desktop stdin EOF"));
    process.stdin.resume();
  }
}
startServer().catch((err) => {
  console.error("Failed to start US Printings ERP server:", err);
  process.exit(1);
});
