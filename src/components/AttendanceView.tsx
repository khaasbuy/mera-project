import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Calendar,
  CalendarCheck2,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Edit3,
  FileBarChart2,
  History,
  LayoutGrid,
  LogIn,
  LogOut,
  Printer,
  Save,
  Search,
  Table2,
  Trash2,
} from 'lucide-react';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { Dialog } from './ui/Dialog';
import { Pagination, usePagination } from './ui/Pagination';
import { SearchableSelect } from './ui/SearchableSelect';
import { StatusText } from './ui/StatusText';
import { TimePicker12Hour } from './ui/TimePicker12Hour';
import { BulkActionBar, BulkCheckbox } from './ui/BulkActionBar';
import { BulkEditModal, type BulkEditFieldConfig } from './ui/BulkEditModal';
import { BulkDeleteDialog } from './ui/BulkDeleteDialog';
import { useBulkSelection } from '../hooks/useBulkSelection';
import { exportRowsToExcel, summarizeBulkResult, type BulkActionResult } from '../lib/bulkExport';
import { apiFetch } from '../lib/api';
import {
  attendanceShortCode,
  calculateDailyAttendanceMetrics,
  extractAttendanceSettings,
  formatAttendanceStatusLabel,
  formatMinutesDuration,
  formatTime12Hour,
  formatWorkDuration,
  getCurrentTimeHHMM,
  getMonthCalendarGrid,
  monthKeyToLabel,
  resolveEmployeeDutySchedule,
  shiftIsoDate,
  shiftMonthKey,
  toMonthKey,
  type AttendanceStatus,
  type EmployeeScheduleLike,
  type LeaveType,
} from '../lib/attendanceMath';
import { formatDisplayDate } from '../lib/erpMath';
import {
  exportDailyAttendancePDF,
  exportEmployeeAttendancePDF,
  exportMonthlyAttendancePDF,
} from '../lib/exports';
import { printDocument } from '../lib/print';
import type {
  AttendanceDailyRow,
  AttendanceDashboardSummary,
  AttendanceEditLog,
  AttendanceMonthlyResponse,
  AttendanceMonthSummary,
  AttendanceRecord,
  CompanySettings,
  Employee,
} from '../types/erp';

type AttendanceTab = 'daily' | 'calendar' | 'reports';
type ReportSubTab = 'daily' | 'monthly' | 'employee';

interface DailyDraft {
  status: AttendanceStatus;
  leave_type: LeaveType;
  check_in: string;
  check_out: string;
  notes: string;
  dirty: boolean;
}

const STATUS_OPTIONS: AttendanceStatus[] = ['Present', 'Absent', 'Half Day', 'Leave', 'Holiday'];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function cellBadgeClasses(status: string, leaveType?: string): string {
  switch (status) {
    case 'Present':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800/60';
    case 'Absent':
      return 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800/60';
    case 'Half Day':
      return 'bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-950/50 dark:text-orange-300 dark:border-orange-800/60';
    case 'Leave':
      return leaveType === 'Unpaid'
        ? 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800/60'
        : 'bg-blue-50 text-[#1D4ED8] border-blue-200 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-800/60';
    case 'Holiday':
      return 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';
    default:
      return 'bg-white text-slate-300 border-dashed border-slate-200 dark:bg-slate-900 dark:text-slate-600 dark:border-slate-700';
  }
}

export function AttendanceView({
  settings,
  onToast,
  canManageAttendance = true,
}: {
  settings: Partial<CompanySettings>;
  onToast: (m: string, t?: 'success' | 'error') => void;
  canManageAttendance?: boolean;
}) {
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const defaultSchedule = useMemo(
    () => extractAttendanceSettings(settings as Record<string, string | undefined>),
    [settings]
  );
  const todayIso = useMemo(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }, []);
  const currentMonthKey = useMemo(() => toMonthKey(todayIso), [todayIso]);

  const [activeTab, setActiveTab] = useState<AttendanceTab>('daily');
  const [selectedDate, setSelectedDate] = useState<string>(todayIso);
  const [selectedMonth, setSelectedMonth] = useState<string>(currentMonthKey);

  // Filters
  const [search, setSearch] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [dailyViewMode, setDailyViewMode] = useState<'sheet' | 'cards'>(() => {
    try {
      const saved = localStorage.getItem('usprintings_att_view_mode');
      return saved === 'cards' ? 'cards' : 'sheet';
    } catch {
      return 'sheet';
    }
  });
  const handleChangeDailyViewMode = (m: 'sheet' | 'cards') => {
    setDailyViewMode(m);
    try {
      localStorage.setItem('usprintings_att_view_mode', m);
    } catch {
      // ignore storage errors
    }
  };
  const jumpToEmployeeCalendar = (empId: number) => {
    setSelectedMonth(toMonthKey(selectedDate));
    setCalendarEmployeeId(String(empId));
    setActiveTab('calendar');
  };

  // Data
  const [dashboard, setDashboard] = useState<AttendanceDashboardSummary>({
    date: todayIso,
    total_employees: 0,
    present: 0,
    absent: 0,
    on_leave: 0,
    paid_leave: 0,
    unpaid_leave: 0,
    half_day: 0,
    holiday: 0,
    marked_total: 0,
    unmarked: 0,
    late_count: 0,
    overtime_count: 0,
    checked_in_now: 0,
    manual_edit_count: 0,
  });
  const [dailyRows, setDailyRows] = useState<AttendanceDailyRow[]>([]);
  const [allEmployees, setAllEmployees] = useState<Employee[]>([]);
  const [drafts, setDrafts] = useState<Record<number, DailyDraft>>({});
  const [monthlyData, setMonthlyData] = useState<AttendanceMonthlyResponse | null>(null);
  const [calendarEmployeeId, setCalendarEmployeeId] = useState<string>('all');

  // Reports state
  const [reportSubTab, setReportSubTab] = useState<ReportSubTab>('daily');
  const [reportEmployeeId, setReportEmployeeId] = useState<string>('');
  const [reportEmpData, setReportEmpData] = useState<{
    employee: Employee;
    month: string;
    month_label: string;
    summary: AttendanceMonthSummary;
    records: AttendanceRecord[];
  } | null>(null);

  // Loading & saving flags
  const [loadingDaily, setLoadingDaily] = useState(false);
  const [loadingMonthly, setLoadingMonthly] = useState(false);
  const [loadingEmpReport, setLoadingEmpReport] = useState(false);
  const [savingBatch, setSavingBatch] = useState(false);
  const [savingRowId, setSavingRowId] = useState<number | null>(null);
  const [clockingRowId, setClockingRowId] = useState<number | null>(null);

  // Edit modal (used from Daily Manual Edit button & Monthly Calendar cell click)
  const [editModal, setEditModal] = useState<{
    open: boolean;
    attendanceId: number | null;
    employeeId: number;
    employeeName: string;
    employeeCode: string;
    employeeSchedule: EmployeeScheduleLike;
    date: string;
    status: AttendanceStatus;
    leave_type: LeaveType;
    check_in: string;
    check_out: string;
    notes: string;
    edit_reason: string;
    override_late_minutes: string;
    override_overtime_minutes: string;
    is_manual_edit?: number | null;
    last_edited_by?: string | null;
    last_edited_at?: string | null;
  } | null>(null);
  const [editLogs, setEditLogs] = useState<AttendanceEditLog[]>([]);
  const [loadingEditLogs, setLoadingEditLogs] = useState(false);
  const [savingModal, setSavingModal] = useState(false);

  // Delete confirm
  const [deleteTarget, setDeleteTarget] = useState<{
    id: number;
    employeeName: string;
    date: string;
  } | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadEmployees = useCallback(async () => {
    try {
      const res = await apiFetch<{ employees: Employee[] }>('/api/employees');
      setAllEmployees(res.employees);
      setReportEmployeeId((prev) => prev || (res.employees[0] ? String(res.employees[0].id) : ''));
    } catch {
      // handled silently if restricted
    }
  }, []);

  const loadDailyData = useCallback(async () => {
    setLoadingDaily(true);
    try {
      const params = new URLSearchParams({ date: selectedDate });
      if (search.trim()) params.set('search', search.trim());
      if (departmentFilter !== 'all') params.set('department', departmentFilter);
      if (statusFilter !== 'all') params.set('status', statusFilter);

      const [dashRes, listRes] = await Promise.all([
        apiFetch<AttendanceDashboardSummary>(`/api/attendance/dashboard?date=${encodeURIComponent(selectedDate)}`),
        apiFetch<{ date: string; records: AttendanceDailyRow[]; departments?: string[] }>(`/api/attendance?${params.toString()}`),
      ]);
      const rows = Array.isArray(listRes.records) ? listRes.records : [];
      setDashboard(dashRes);
      setDailyRows(rows);
      setDrafts((prev) => {
        const next: Record<number, DailyDraft> = {};
        for (const r of rows) {
          next[r.employee_id] = prev[r.employee_id]?.dirty
            ? prev[r.employee_id]
            : {
                status: (r.status || 'Present') as AttendanceStatus,
                leave_type: (r.leave_type || 'None') as LeaveType,
                check_in: r.check_in || '',
                check_out: r.check_out || '',
                notes: r.notes || '',
                dirty: false,
              };
        }
        return next;
      });
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load daily attendance', 'error');
    } finally {
      setLoadingDaily(false);
    }
  }, [selectedDate, search, departmentFilter, statusFilter, onToast]);

  const loadMonthlyData = useCallback(async () => {
    setLoadingMonthly(true);
    try {
      const params = new URLSearchParams({ month: selectedMonth });
      if (search.trim()) params.set('search', search.trim());
      if (departmentFilter !== 'all') params.set('department', departmentFilter);
      const res = await apiFetch<AttendanceMonthlyResponse>(`/api/attendance/monthly?${params.toString()}`);
      setMonthlyData(res);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load monthly attendance', 'error');
    } finally {
      setLoadingMonthly(false);
    }
  }, [selectedMonth, search, departmentFilter, onToast]);

  const loadEmployeeReport = useCallback(async () => {
    if (!reportEmployeeId) {
      setReportEmpData(null);
      return;
    }
    setLoadingEmpReport(true);
    try {
      const res = await apiFetch<{
        employee: Employee;
        month: string;
        month_label: string;
        summary: AttendanceMonthSummary;
        records: AttendanceRecord[];
      }>(`/api/attendance/employee/${reportEmployeeId}?month=${encodeURIComponent(selectedMonth)}`);
      setReportEmpData(res);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load employee attendance report', 'error');
    } finally {
      setLoadingEmpReport(false);
    }
  }, [reportEmployeeId, selectedMonth, onToast]);

  useEffect(() => {
    void loadEmployees();
  }, [loadEmployees]);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadDailyData();
    }, 120);
    return () => clearTimeout(t);
  }, [loadDailyData]);

  useEffect(() => {
    if (activeTab === 'calendar' || (activeTab === 'reports' && reportSubTab === 'monthly')) {
      const t = setTimeout(() => {
        void loadMonthlyData();
      }, 120);
      return () => clearTimeout(t);
    }
  }, [activeTab, reportSubTab, loadMonthlyData]);

  useEffect(() => {
    if (activeTab === 'reports' && reportSubTab === 'employee') {
      void loadEmployeeReport();
    }
  }, [activeTab, reportSubTab, loadEmployeeReport]);

  // Clear dirty drafts when switching date
  const handleDateChange = (nextDate: string) => {
    setDrafts({});
    setSelectedDate(nextDate);
  };

  const departments = useMemo(() => {
    const set = new Set<string>();
    allEmployees.forEach((e) => {
      if (e.department?.trim()) set.add(e.department.trim());
    });
    dailyRows.forEach((r) => {
      if (r.department?.trim()) set.add(r.department.trim());
    });
    return Array.from(set).sort();
  }, [allEmployees, dailyRows]);

  const dailyPager = usePagination(dailyRows, 25);
  const savedDailyIds = useMemo(
    () => dailyRows.map((r) => r.attendance_id).filter((id): id is number => typeof id === 'number' && id > 0),
    [dailyRows]
  );
  const pageSavedDailyIds = useMemo(
    () => dailyPager.pageItems.map((r) => r.attendance_id).filter((id): id is number => typeof id === 'number' && id > 0),
    [dailyPager.pageItems]
  );
  const attSelection = useBulkSelection(savedDailyIds);
  const [bulkAttEditOpen, setBulkAttEditOpen] = useState(false);
  const [bulkAttDeleteOpen, setBulkAttDeleteOpen] = useState(false);
  const [bulkAttDeleting, setBulkAttDeleting] = useState(false);

  const attendanceBulkFields = useMemo<BulkEditFieldConfig[]>(
    () => [
      {
        key: 'status',
        label: 'Attendance Status',
        type: 'select',
        options: [
          { value: 'Present', label: 'Present' },
          { value: 'Absent', label: 'Absent' },
          { value: 'Half Day', label: 'Half Day' },
          { value: 'Leave', label: 'Leave' },
          { value: 'Holiday', label: 'Holiday' },
        ],
        sensitive: true,
        helperText: 'Work hours and late/overtime metrics are recalculated automatically and logged.',
      },
      {
        key: 'leave_type',
        label: 'Leave Type (when status is Leave)',
        type: 'select',
        options: [
          { value: 'Paid', label: 'Paid Leave' },
          { value: 'Unpaid', label: 'Unpaid Leave' },
          { value: 'None', label: 'None' },
        ],
      },
      {
        key: 'notes',
        label: 'Notes',
        type: 'textarea',
        placeholder: 'Optional remark to append or replace',
        supportsAppendMode: true,
      },
      {
        key: 'edit_reason',
        label: 'Reason for Bulk Edit',
        type: 'text',
        placeholder: 'e.g. Verified shift correction',
        allowEmpty: true,
      },
    ],
    []
  );

  async function handleBulkEditAttendance(updates: Record<string, string | number | null>) {
    const res = await apiFetch<BulkActionResult>('/api/bulk/attendance/edit', {
      method: 'POST',
      body: JSON.stringify({ ids: attSelection.selectedIdList, updates }),
    });
    const summary = summarizeBulkResult('updated', res, 'attendance record(s)');
    onToast(summary.message, 'success');
    attSelection.clear();
    await loadDailyData();
  }

  async function handleBulkDeleteAttendance() {
    setBulkAttDeleting(true);
    try {
      const res = await apiFetch<BulkActionResult>('/api/bulk/attendance/delete', {
        method: 'POST',
        body: JSON.stringify({ ids: attSelection.selectedIdList }),
      });
      const summary = summarizeBulkResult('deleted', res, 'attendance record(s)');
      onToast(summary.message, (res.deleted ?? 0) > 0 ? 'success' : 'error');
      setBulkAttDeleteOpen(false);
      attSelection.clear();
      await loadDailyData();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Bulk delete failed.', 'error');
    } finally {
      setBulkAttDeleting(false);
    }
  }

  function handleExportSelectedAttendance() {
    const rows = dailyRows
      .filter((r) => typeof r.attendance_id === 'number' && attSelection.isSelected(r.attendance_id))
      .map((r) => ({
        Date: selectedDate,
        'Employee Code': r.employee_code,
        Employee: r.full_name,
        Department: r.department,
        Status: r.status || 'Unmarked',
        'Leave Type': r.leave_type || 'None',
        'Check-In': r.check_in || '',
        'Check-Out': r.check_out || '',
        Notes: r.notes || '',
      }));
    if (rows.length === 0) return;
    exportRowsToExcel(rows, 'Selected Attendance', `USPrintings_Attendance_${selectedDate}`);
    onToast(`Exported ${rows.length} selected attendance record(s) to Excel.`, 'success');
  }

  const dirtyRows = useMemo(
    () => dailyRows.filter((r) => drafts[r.employee_id]?.dirty),
    [dailyRows, drafts]
  );

  function updateDraft(empId: number, patch: Partial<DailyDraft>) {
    setDrafts((prev) => {
      const cur = prev[empId] || {
        status: 'Present' as AttendanceStatus,
        leave_type: 'None' as LeaveType,
        check_in: '',
        check_out: '',
        notes: '',
        dirty: false,
      };
      const nextStatus = patch.status ?? cur.status;
      let nextLeaveType = patch.leave_type ?? cur.leave_type;
      if (nextStatus === 'Leave' && nextLeaveType === 'None') {
        nextLeaveType = 'Paid';
      } else if (nextStatus !== 'Leave') {
        nextLeaveType = 'None';
      }
      return {
        ...prev,
        [empId]: {
          ...cur,
          ...patch,
          status: nextStatus,
          leave_type: nextLeaveType,
          dirty: true,
        },
      };
    });
  }

  function applyBulkPreset(preset: 'Present' | 'Holiday') {
    if (!canManageAttendance || dailyRows.length === 0) return;
    setDrafts((prev) => {
      const next = { ...prev };
      for (const r of dailyRows) {
        const cur = next[r.employee_id];
        const sched = resolveEmployeeDutySchedule(r, defaultSchedule);
        next[r.employee_id] = {
          status: preset,
          leave_type: 'None',
          check_in: preset === 'Present' ? cur?.check_in || r.check_in || sched.officeStart : '',
          check_out: preset === 'Present' ? cur?.check_out || r.check_out || sched.officeEnd : '',
          notes: cur?.notes || '',
          dirty: true,
        };
      }
      return next;
    });
    onToast(`Marked ${dailyRows.length} employee(s) as ${preset} in draft. Click "Save All" to apply.`, 'success');
  }

  async function handleOneClickCheckIn(row: AttendanceDailyRow) {
    if (!canManageAttendance) return;
    const nowTime = getCurrentTimeHHMM();
    setClockingRowId(row.employee_id);
    try {
      const res = await apiFetch<{ record: AttendanceRecord }>('/api/attendance/check-in', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: row.employee_id,
          attendance_date: selectedDate,
          time: nowTime,
        }),
      });
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[row.employee_id];
        return next;
      });
      const lateMins = Number(res.record?.late_minutes || 0);
      const lateNote = lateMins > 0 ? ` (${formatMinutesDuration(lateMins)} late)` : ' (On time)';
      onToast(`${row.full_name} checked in at ${formatTime12Hour(nowTime)}${lateNote}.`, 'success');
      await loadDailyData();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Check-in failed', 'error');
    } finally {
      setClockingRowId(null);
    }
  }

  async function handleOneClickCheckOut(row: AttendanceDailyRow) {
    if (!canManageAttendance) return;
    const nowTime = getCurrentTimeHHMM();
    setClockingRowId(row.employee_id);
    try {
      const res = await apiFetch<{ record: AttendanceRecord }>('/api/attendance/check-out', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: row.employee_id,
          attendance_date: selectedDate,
          time: nowTime,
        }),
      });
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[row.employee_id];
        return next;
      });
      const workMins = Number(res.record?.work_minutes || 0);
      const otMins = Number(res.record?.overtime_minutes || 0);
      const extra = [
        workMins > 0 ? `${formatMinutesDuration(workMins)} worked` : '',
        otMins > 0 ? `${formatMinutesDuration(otMins)} OT` : '',
      ].filter(Boolean).join(' · ');
      onToast(`${row.full_name} checked out at ${formatTime12Hour(nowTime)}${extra ? ` (${extra})` : ''}.`, 'success');
      await loadDailyData();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Check-out failed', 'error');
    } finally {
      setClockingRowId(null);
    }
  }

  async function loadEditLogsFor(employeeId: number, date: string) {
    setLoadingEditLogs(true);
    try {
      const res = await apiFetch<{ logs: AttendanceEditLog[] }>(
        `/api/attendance/edit-logs?employee_id=${encodeURIComponent(String(employeeId))}&date=${encodeURIComponent(date)}`
      );
      setEditLogs(Array.isArray(res.logs) ? res.logs : []);
    } catch {
      setEditLogs([]);
    } finally {
      setLoadingEditLogs(false);
    }
  }

  async function saveSingleRow(row: AttendanceDailyRow) {
    if (!canManageAttendance) return;
    const d = drafts[row.employee_id];
    if (!d) return;
    setSavingRowId(row.employee_id);
    try {
      await apiFetch('/api/attendance', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: row.employee_id,
          attendance_date: selectedDate,
          status: d.status,
          leave_type: d.status === 'Leave' ? (d.leave_type === 'Unpaid' ? 'Unpaid' : 'Paid') : 'None',
          check_in: d.status === 'Present' || d.status === 'Half Day' ? d.check_in : '',
          check_out: d.status === 'Present' || d.status === 'Half Day' ? d.check_out : '',
          notes: d.notes.trim(),
        }),
      });
      setDrafts((prev) => ({
        ...prev,
        [row.employee_id]: { ...d, dirty: false },
      }));
      onToast(`Saved attendance for ${row.full_name}.`, 'success');
      await loadDailyData();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save attendance', 'error');
    } finally {
      setSavingRowId(null);
    }
  }

  async function saveAllDirty() {
    if (!canManageAttendance || dirtyRows.length === 0) return;
    setSavingBatch(true);
    try {
      const entries = dirtyRows.map((row) => {
        const d = drafts[row.employee_id];
        return {
          employee_id: row.employee_id,
          status: d.status,
          leave_type: d.status === 'Leave' ? (d.leave_type === 'Unpaid' ? 'Unpaid' : 'Paid') : 'None',
          check_in: d.status === 'Present' || d.status === 'Half Day' ? d.check_in : '',
          check_out: d.status === 'Present' || d.status === 'Half Day' ? d.check_out : '',
          notes: d.notes.trim(),
        };
      });
      await apiFetch('/api/attendance/bulk', {
        method: 'POST',
        body: JSON.stringify({
          attendance_date: selectedDate,
          entries,
        }),
      });
      setDrafts({});
      onToast(`Saved attendance for ${entries.length} employee(s).`, 'success');
      await loadDailyData();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save attendance batch', 'error');
    } finally {
      setSavingBatch(false);
    }
  }

  function openEditFromDaily(row: AttendanceDailyRow) {
    const d = drafts[row.employee_id];
    const status = (d?.dirty ? d.status : row.status || 'Present') as AttendanceStatus;
    const leave_type = (
      status === 'Leave'
        ? (d?.dirty ? d.leave_type : row.leave_type || 'Paid') === 'Unpaid'
          ? 'Unpaid'
          : 'Paid'
        : 'None'
    ) as LeaveType;
    setEditModal({
      open: true,
      attendanceId: row.attendance_id,
      employeeId: row.employee_id,
      employeeName: row.full_name,
      employeeCode: row.employee_code,
      employeeSchedule: {
        custom_schedule_enabled: row.custom_schedule_enabled,
        shift_start_time: row.shift_start_time,
        shift_end_time: row.shift_end_time,
        break_duration_minutes: row.break_duration_minutes,
        grace_period_minutes: row.grace_period_minutes,
        standard_working_hours: row.standard_working_hours,
      },
      date: selectedDate,
      status,
      leave_type,
      check_in: (d?.dirty ? d.check_in : row.check_in) || '',
      check_out: (d?.dirty ? d.check_out : row.check_out) || '',
      notes: (d?.dirty ? d.notes : row.notes) || '',
      edit_reason: '',
      override_late_minutes: row.late_minutes !== null && row.late_minutes !== undefined ? String(row.late_minutes) : '',
      override_overtime_minutes: row.overtime_minutes !== null && row.overtime_minutes !== undefined ? String(row.overtime_minutes) : '',
      is_manual_edit: row.is_manual_edit,
      last_edited_by: row.last_edited_by,
      last_edited_at: row.last_edited_at,
    });
    void loadEditLogsFor(row.employee_id, selectedDate);
  }

  function openEditFromCalendar(
    emp: AttendanceMonthlyResponse['employees'][number]['employee'],
    date: string,
    existing?: AttendanceRecord
  ) {
    if (!canManageAttendance) return;
    const sched = resolveEmployeeDutySchedule(emp, defaultSchedule);
    setEditModal({
      open: true,
      attendanceId: existing?.id ?? null,
      employeeId: emp.id,
      employeeName: emp.full_name,
      employeeCode: emp.employee_code,
      employeeSchedule: emp,
      date,
      status: (existing?.status || 'Present') as AttendanceStatus,
      leave_type: (existing?.status === 'Leave' ? existing.leave_type || 'Paid' : 'None') as LeaveType,
      check_in: existing?.check_in || (existing ? '' : sched.officeStart),
      check_out: existing?.check_out || (existing ? '' : sched.officeEnd),
      notes: existing?.notes || '',
      edit_reason: '',
      override_late_minutes: existing?.late_minutes !== null && existing?.late_minutes !== undefined ? String(existing.late_minutes) : '',
      override_overtime_minutes: existing?.overtime_minutes !== null && existing?.overtime_minutes !== undefined ? String(existing.overtime_minutes) : '',
      is_manual_edit: existing?.is_manual_edit,
      last_edited_by: existing?.last_edited_by,
      last_edited_at: existing?.last_edited_at,
    });
    void loadEditLogsFor(emp.id, date);
  }

  async function handleSaveModal(e: FormEvent) {
    e.preventDefault();
    if (!editModal) return;
    setSavingModal(true);
    try {
      const payload = {
        status: editModal.status,
        leave_type: editModal.status === 'Leave' ? (editModal.leave_type === 'Unpaid' ? 'Unpaid' : 'Paid') : 'None',
        check_in: editModal.status === 'Present' || editModal.status === 'Half Day' ? editModal.check_in : '',
        check_out: editModal.status === 'Present' || editModal.status === 'Half Day' ? editModal.check_out : '',
        notes: editModal.notes.trim(),
        edit_reason: editModal.edit_reason.trim(),
        override_late_minutes:
          editModal.override_late_minutes.trim() !== '' ? Number(editModal.override_late_minutes) : null,
        override_overtime_minutes:
          editModal.override_overtime_minutes.trim() !== '' ? Number(editModal.override_overtime_minutes) : null,
        manual_edit: true,
      };
      if (editModal.attendanceId) {
        await apiFetch(`/api/attendance/${editModal.attendanceId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/api/attendance', {
          method: 'POST',
          body: JSON.stringify({
            employee_id: editModal.employeeId,
            attendance_date: editModal.date,
            ...payload,
          }),
        });
      }
      setEditModal(null);
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[editModal.employeeId];
        return next;
      });
      onToast(`Attendance updated for ${editModal.employeeName}.`, 'success');
      await Promise.all([
        loadDailyData(),
        activeTab === 'calendar' || (activeTab === 'reports' && reportSubTab === 'monthly')
          ? loadMonthlyData()
          : Promise.resolve(),
        activeTab === 'reports' && reportSubTab === 'employee'
          ? loadEmployeeReport()
          : Promise.resolve(),
      ]);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update attendance', 'error');
    } finally {
      setSavingModal(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiFetch(`/api/attendance/${deleteTarget.id}`, { method: 'DELETE' });
      setDeleteTarget(null);
      setEditModal(null);
      setDrafts({});
      onToast('Attendance entry cleared.', 'success');
      await Promise.all([
        loadDailyData(),
        activeTab === 'calendar' || (activeTab === 'reports' && reportSubTab === 'monthly')
          ? loadMonthlyData()
          : Promise.resolve(),
      ]);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete attendance record', 'error');
    } finally {
      setDeleting(false);
    }
  }

  const calendarWeeks = useMemo(() => getMonthCalendarGrid(selectedMonth), [selectedMonth]);
  const selectedCalendarEmployee = useMemo(() => {
    if (!monthlyData || calendarEmployeeId === 'all') return null;
    return monthlyData.employees.find((x) => String(x.employee.id) === calendarEmployeeId) || null;
  }, [monthlyData, calendarEmployeeId]);

  const monthDayNumbers = useMemo(() => {
    const count = monthlyData?.days_in_month || 30;
    return Array.from({ length: count }, (_, i) => i + 1);
  }, [monthlyData]);

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h2 className="text-[22px] font-bold text-[#1E293B] dark:text-white tracking-tight flex items-center gap-2.5">
            <CalendarCheck2 className="w-6 h-6 text-[#1D4ED8] dark:text-[#3B82F6]" />
            Attendance Management
          </h2>
          <p className="text-[13.5px] text-slate-500 dark:text-slate-400 mt-0.5">
            Daily marking, monthly calendar, check-in/out logs, and automated payroll sync.
          </p>
        </div>

        {/* Module Tabs */}
        <div className="inline-flex items-center p-1 bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl w-fit">
          {(
            [
              { id: 'daily', label: 'Daily Attendance', icon: CalendarCheck2 },
              { id: 'calendar', label: 'Monthly Calendar', icon: CalendarDays },
              { id: 'reports', label: 'Reports', icon: FileBarChart2 },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-semibold rounded-lg transition-all cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-[#1D4ED8] text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:text-[#1E293B] dark:hover:text-white hover:bg-white/70 dark:hover:bg-slate-700/60'
                }`}
              >
                <Icon className="w-4 h-4" />
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Minimal Attendance KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
        <div className="bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 rounded-xl p-4">
          <div className="text-[12px] text-slate-500 dark:text-slate-400">Total Staff</div>
          <div className="text-[24px] font-bold font-mono tabular-nums text-[#172554] dark:text-white mt-0.5">
            {dashboard.total_employees}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            {dashboard.unmarked} unmarked · {dashboard.holiday} holiday
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 rounded-xl p-4">
          <div className="text-[12px] text-slate-500 dark:text-slate-400">Present Today</div>
          <div className="text-[24px] font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400 mt-0.5">
            {dashboard.present}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            {dashboard.checked_in_now ? `${dashboard.checked_in_now} active` : formatDisplayDate(dashboard.date, dateFormat)}
            {Number(dashboard.late_count || 0) > 0 ? ` · ${dashboard.late_count} late` : ''}
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 rounded-xl p-4">
          <div className="text-[12px] text-slate-500 dark:text-slate-400">Absent Today</div>
          <div className="text-[24px] font-bold font-mono tabular-nums text-rose-700 dark:text-rose-400 mt-0.5">
            {dashboard.absent}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Daily salary deduction</div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 rounded-xl p-4">
          <div className="text-[12px] text-slate-500 dark:text-slate-400">On Leave</div>
          <div className="text-[24px] font-bold font-mono tabular-nums text-[#1D4ED8] dark:text-[#3B82F6] mt-0.5">
            {dashboard.on_leave}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            {dashboard.paid_leave} paid · {dashboard.unpaid_leave} unpaid
          </div>
        </div>

        <div className="col-span-2 lg:col-span-1 bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 rounded-xl p-4">
          <div className="text-[12px] text-slate-500 dark:text-slate-400">Half Day / OT</div>
          <div className="text-[24px] font-bold font-mono tabular-nums text-orange-600 dark:text-orange-400 mt-0.5">
            {dashboard.half_day}
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            {Number(dashboard.overtime_count || 0) > 0
              ? `${dashboard.overtime_count} with OT`
              : '0.5 day paid credit'}
            {Number(dashboard.manual_edit_count || 0) > 0 ? ` · ${dashboard.manual_edit_count} edited` : ''}
          </div>
        </div>
      </div>

      {/* ==================== TAB 1: DAILY ATTENDANCE ==================== */}
      {activeTab === 'daily' && (
        <div className="space-y-4">
          {/* Toolbar */}
          <div className="bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 rounded-xl p-3.5 flex flex-col gap-3">
            <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
              {/* Date Picker */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleDateChange(shiftIsoDate(selectedDate, -1))}
                  aria-label="Previous day"
                  className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <div className="relative flex items-center">
                  <Calendar className="w-4 h-4 text-[#1D4ED8] absolute left-3 pointer-events-none" />
                  <input
                    type="date"
                    aria-label="Attendance date"
                    value={selectedDate}
                    onChange={(e) => e.target.value && handleDateChange(e.target.value)}
                    className="pl-9 pr-3 py-2 text-[13px] font-medium bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-[#1E293B] dark:text-white focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => handleDateChange(shiftIsoDate(selectedDate, 1))}
                  aria-label="Next day"
                  className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
                {selectedDate !== todayIso && (
                  <button
                    type="button"
                    onClick={() => handleDateChange(todayIso)}
                    className="px-2.5 py-2 text-[12.5px] font-medium text-[#1D4ED8] bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 rounded-lg cursor-pointer"
                  >
                    Today
                  </button>
                )}
              </div>

              {/* Bulk Actions */}
              {canManageAttendance && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => applyBulkPreset('Present')}
                    disabled={dailyRows.length === 0}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-medium border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 rounded-lg cursor-pointer disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" /> Mark All Present
                  </button>
                  <button
                    type="button"
                    onClick={() => applyBulkPreset('Holiday')}
                    disabled={dailyRows.length === 0}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-medium border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 rounded-lg cursor-pointer disabled:opacity-50"
                  >
                    <Calendar className="w-3.5 h-3.5" /> Mark Holiday
                  </button>
                  <button
                    type="button"
                    onClick={() => void saveAllDirty()}
                    disabled={dirtyRows.length === 0 || savingBatch}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer disabled:opacity-45 shadow-xs"
                  >
                    <Save className="w-4 h-4" />
                    {savingBatch ? 'Saving...' : dirtyRows.length > 0 ? `Save All (${dirtyRows.length})` : 'Save Changes'}
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-col md:flex-row gap-2.5">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search employee name, code, or designation..."
                  className="w-full pl-9 pr-3 py-2 text-[13px] bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:bg-white dark:focus:bg-slate-900 focus:border-[#1D4ED8] text-[#1E293B] dark:text-white"
                />
              </div>
              <select
                aria-label="Filter by department"
                value={departmentFilter}
                onChange={(e) => setDepartmentFilter(e.target.value)}
                className="px-3 py-2 text-[13px] bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-[#1E293B] dark:text-white"
              >
                <option value="all">All Departments</option>
                {departments.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
              <select
                aria-label="Filter by attendance status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="px-3 py-2 text-[13px] bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-[#1E293B] dark:text-white"
              >
                <option value="all">All Statuses</option>
                <option value="Unmarked">Unmarked</option>
                <option value="Late">Late Arrival</option>
                <option value="Overtime">Overtime</option>
                {STATUS_OPTIONS.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
              {(search || departmentFilter !== 'all' || statusFilter !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setDepartmentFilter('all');
                    setStatusFilter('all');
                  }}
                  className="px-3 py-2 text-[12.5px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg cursor-pointer"
                >
                  Clear
                </button>
              )}
              <div className="inline-flex items-center p-1 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg ml-auto md:ml-0" role="group" aria-label="Attendance view layout">
                {([
                  { id: 'cards', label: 'Cards', icon: LayoutGrid },
                  { id: 'sheet', label: 'Sheet', icon: Table2 },
                ] as const).map((opt) => {
                  const Icon = opt.icon;
                  const active = dailyViewMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handleChangeDailyViewMode(opt.id)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                        active ? 'bg-white dark:bg-slate-900 text-[#172554] dark:text-white shadow-xs' : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800 text-[12px] text-slate-600 dark:text-slate-400">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="inline-flex items-center gap-1.5 font-medium text-[#172554] dark:text-slate-200">
                  <Clock className="w-3.5 h-3.5 text-[#1D4ED8]" />
                  Default Duty: <span className="font-mono">{formatTime12Hour(defaultSchedule.officeStart)} – {formatTime12Hour(defaultSchedule.officeEnd)}</span>
                </span>
                <span>Grace: <strong className="font-mono">{defaultSchedule.graceMinutes}m</strong></span>
                <span>Break: <strong className="font-mono">{defaultSchedule.breakMinutes}m</strong></span>
                <span>Standard: <strong className="font-mono">{defaultSchedule.standardHours}h</strong></span>
              </div>
              <span className="text-[11.5px] text-slate-500">
                Use one-click Check In / Check Out or click the edit icon to adjust times manually.
              </span>
            </div>
          </div>

          <BulkActionBar
            selectedCount={attSelection.selectedCount}
            totalFilteredCount={savedDailyIds.length}
            itemLabel="saved attendance record(s)"
            canEdit={canManageAttendance}
            canDelete={canManageAttendance}
            onSelectAllFiltered={() => attSelection.selectAll(savedDailyIds)}
            onClear={attSelection.clear}
            onBulkEdit={() => setBulkAttEditOpen(true)}
            onExportSelected={handleExportSelectedAttendance}
            onBulkDelete={() => setBulkAttDeleteOpen(true)}
          />

          {/* Daily Attendance Cards View (Quick Tap) */}
          {dailyViewMode === 'cards' ? (
            <div className="space-y-4">
              {loadingDaily ? (
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center text-slate-500">
                  Loading attendance records...
                </div>
              ) : dailyRows.length === 0 ? (
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center text-slate-500">
                  {allEmployees.length === 0
                    ? 'No employees added yet. Add employees from the Employees module to begin marking attendance.'
                    : 'No employees match the current search or filters.'}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
                  {dailyPager.pageItems.map((row) => {
                    const draft = drafts[row.employee_id] || {
                      status: (row.status || 'Present') as AttendanceStatus,
                      leave_type: (row.leave_type || 'None') as LeaveType,
                      check_in: row.check_in || '',
                      check_out: row.check_out || '',
                      notes: row.notes || '',
                      dirty: false,
                    };
                    const sched = resolveEmployeeDutySchedule(row, defaultSchedule);
                    const effectiveStatus = draft.dirty ? draft.status : (row.status || 'Present');
                    const effectiveLeave = draft.dirty ? draft.leave_type : ((row.leave_type || 'None') as LeaveType);
                    const showTimes = effectiveStatus === 'Present' || effectiveStatus === 'Half Day';
                    const activeCheckIn = draft.dirty ? draft.check_in : (row.check_in || '');
                    const activeCheckOut = draft.dirty ? draft.check_out : (row.check_out || '');
                    const liveMetrics = showTimes
                      ? calculateDailyAttendanceMetrics({
                          checkIn: activeCheckIn,
                          checkOut: activeCheckOut,
                          schedule: sched,
                          currentStatus: effectiveStatus,
                        })
                      : null;
                    const isClocking = clockingRowId === row.employee_id;
                    return (
                      <div
                        key={row.employee_id}
                        className={`bg-white dark:bg-slate-900 border rounded-xl p-4 flex flex-col gap-3 ${
                          draft.dirty
                            ? 'border-[#1D4ED8]'
                            : 'border-[#E2E8F0] dark:border-slate-800'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-semibold text-[#172554] dark:text-white text-[14.5px] truncate">{row.full_name}</div>
                            <div className="text-[11.5px] text-slate-500 truncate">
                              {row.employee_code} · {row.department || 'General'} · {formatTime12Hour(sched.officeStart)}–{formatTime12Hour(sched.officeEnd)}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => jumpToEmployeeCalendar(row.employee_id)}
                            title="Open monthly calendar"
                            className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer shrink-0"
                          >
                            <CalendarDays className="w-4 h-4" />
                          </button>
                        </div>

                        {canManageAttendance && (
                          <div className="grid grid-cols-5 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11.5px] font-semibold">
                            {([
                              { k: 'P', st: 'Present' as AttendanceStatus, lt: 'None' as LeaveType, title: 'Present' },
                              { k: 'A', st: 'Absent' as AttendanceStatus, lt: 'None' as LeaveType, title: 'Absent' },
                              { k: 'HD', st: 'Half Day' as AttendanceStatus, lt: 'None' as LeaveType, title: 'Half Day' },
                              { k: 'PL', st: 'Leave' as AttendanceStatus, lt: 'Paid' as LeaveType, title: 'Paid Leave' },
                              { k: 'UL', st: 'Leave' as AttendanceStatus, lt: 'Unpaid' as LeaveType, title: 'Unpaid Leave' },
                            ]).map((btn) => {
                              const active = effectiveStatus === btn.st && (btn.st !== 'Leave' || effectiveLeave === btn.lt);
                              return (
                                <button
                                  key={btn.k}
                                  type="button"
                                  title={btn.title}
                                  onClick={() =>
                                    updateDraft(row.employee_id, {
                                      status: btn.st,
                                      leave_type: btn.lt,
                                      check_in: btn.st === 'Present' || btn.st === 'Half Day' ? (draft.check_in || row.check_in || sched.officeStart) : '',
                                      check_out: btn.st === 'Present' || btn.st === 'Half Day' ? (draft.check_out || row.check_out || sched.officeEnd) : '',
                                    })
                                  }
                                  className={`py-1.5 rounded-md cursor-pointer transition-colors ${
                                    active
                                      ? btn.k === 'A'
                                        ? 'bg-rose-600 text-white'
                                        : btn.k === 'HD'
                                          ? 'bg-orange-500 text-white'
                                          : btn.k === 'UL'
                                            ? 'bg-amber-600 text-white'
                                            : btn.k === 'PL'
                                              ? 'bg-[#1D4ED8] text-white'
                                              : 'bg-emerald-600 text-white'
                                      : 'text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-700'
                                  }`}
                                >
                                  {btn.k}
                                </button>
                              );
                            })}
                          </div>
                        )}

                        <div className="flex items-center justify-between text-[12px] pt-1 border-t border-slate-100 dark:border-slate-800">
                          <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                            {showTimes && (activeCheckIn || activeCheckOut)
                              ? `${formatTime12Hour(activeCheckIn)} – ${formatTime12Hour(activeCheckOut)}`
                              : formatAttendanceStatusLabel(effectiveStatus, effectiveLeave)}
                          </span>
                          <span className="font-mono tabular-nums text-[11px] text-slate-500">
                            {liveMetrics ? (
                              <>
                                {liveMetrics.workMinutes > 0 ? formatMinutesDuration(liveMetrics.workMinutes) : '—'}
                                {liveMetrics.lateMinutes > 0 ? ` · Late ${liveMetrics.lateMinutes}m` : ''}
                                {liveMetrics.overtimeMinutes > 0 ? ` · OT ${formatMinutesDuration(liveMetrics.overtimeMinutes)}` : ''}
                              </>
                            ) : (
                              row.status ? 'Saved' : 'Not marked'
                            )}
                          </span>
                        </div>

                        {canManageAttendance && (
                          <div className="flex items-center gap-1.5 pt-1">
                            {showTimes && (
                              <>
                                <button
                                  type="button"
                                  disabled={isClocking}
                                  onClick={() => void handleOneClickCheckIn(row)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11.5px] font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 text-slate-700 dark:text-slate-200 cursor-pointer disabled:opacity-50"
                                >
                                  <LogIn className="w-3 h-3" /> In
                                </button>
                                <button
                                  type="button"
                                  disabled={isClocking}
                                  onClick={() => void handleOneClickCheckOut(row)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11.5px] font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 text-slate-700 dark:text-slate-200 cursor-pointer disabled:opacity-50"
                                >
                                  <LogOut className="w-3 h-3" /> Out
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => openEditFromDaily(row)}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer ml-auto"
                              title="Edit time & notes"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void saveSingleRow(row)}
                              disabled={savingRowId === row.employee_id}
                              className={`inline-flex items-center gap-1 px-3 py-1.5 text-[12px] font-semibold rounded-lg cursor-pointer ${
                                draft.dirty
                                  ? 'bg-[#1D4ED8] hover:bg-[#1E40AF] text-white'
                                  : 'border border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
                              }`}
                            >
                              <Check className="w-3.5 h-3.5" />
                              {savingRowId === row.employee_id ? '...' : 'Save'}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              {dailyRows.length > 0 && (
                <Pagination
                  page={dailyPager.page}
                  pageSize={dailyPager.pageSize}
                  totalItems={dailyPager.totalItems}
                  totalPages={dailyPager.totalPages}
                  onPageChange={dailyPager.setPage}
                  onPageSizeChange={dailyPager.setPageSize}
                  itemLabel="employees"
                />
              )}
            </div>
          ) : (
          /* Daily Attendance Table */
          <div className="bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 rounded-xl overflow-hidden shadow-xs">
            <div className="overflow-x-auto erp-scroll">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-[11.5px] font-semibold text-slate-600 dark:text-slate-300">
                  <th className="py-2.5 pl-3 pr-1.5 w-9">
                    <BulkCheckbox
                      checked={attSelection.pageAllSelected(pageSavedDailyIds)}
                      indeterminate={attSelection.pageSomeSelected(pageSavedDailyIds)}
                      onChange={() => attSelection.togglePage(pageSavedDailyIds)}
                      ariaLabel="Select all saved attendance records on this page"
                    />
                  </th>
                  <th className="py-2.5 px-2.5 erp-sticky-left">Employee</th>
                  <th className="py-2.5 px-2">Department</th>
                  <th className="py-2.5 px-2">Saved Status</th>
                  <th className="py-2.5 px-2 min-w-[140px]">Mark Status</th>
                  <th className="py-2.5 px-2 min-w-[118px]">Check-In</th>
                  <th className="py-2.5 px-2 min-w-[118px]">Check-Out</th>
                  <th className="py-2.5 px-2 text-center min-w-[96px]">Hours / Metrics</th>
                  <th className="py-2.5 px-2 min-w-[115px]">Notes</th>
                  <th className="py-2.5 px-3 text-right erp-sticky-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-[13px]">
                {loadingDaily ? (
                  <tr>
                    <td colSpan={10} className="py-12 px-5 text-center text-slate-500 dark:text-slate-400">
                      Loading attendance records...
                    </td>
                  </tr>
                ) : dailyRows.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="py-12 px-5 text-center text-slate-500 dark:text-slate-400">
                      {allEmployees.length === 0
                        ? 'No employees added yet. Add employees from the Employees module to begin marking attendance.'
                        : 'No employees match the current search or filters.'}
                    </td>
                  </tr>
                ) : (
                  dailyPager.pageItems.map((row) => {
                    const draft = drafts[row.employee_id] || {
                      status: (row.status || 'Present') as AttendanceStatus,
                      leave_type: (row.leave_type || 'None') as LeaveType,
                      check_in: row.check_in || '',
                      check_out: row.check_out || '',
                      notes: row.notes || '',
                      dirty: false,
                    };
                    const sched = resolveEmployeeDutySchedule(row, defaultSchedule);
                    const effectiveStatus = draft.dirty ? draft.status : (row.status || 'Present');
                    const showTimes = effectiveStatus === 'Present' || effectiveStatus === 'Half Day';
                    const isClocking = clockingRowId === row.employee_id;
                    const activeCheckIn = draft.dirty ? draft.check_in : (row.check_in || '');
                    const activeCheckOut = draft.dirty ? draft.check_out : (row.check_out || '');
                    const liveMetrics = showTimes
                      ? calculateDailyAttendanceMetrics({
                          checkIn: activeCheckIn,
                          checkOut: activeCheckOut,
                          schedule: sched,
                          currentStatus: effectiveStatus,
                        })
                      : null;
                    const savedLabel = row.status
                      ? formatAttendanceStatusLabel(row.status, row.leave_type || undefined)
                      : 'Unmarked';
                    const workDisplay = liveMetrics && liveMetrics.workMinutes > 0
                      ? formatMinutesDuration(liveMetrics.workMinutes)
                      : '—';

                    return (
                      <tr
                        key={row.employee_id}
                        className={`transition-colors ${
                          typeof row.attendance_id === 'number' && attSelection.isSelected(row.attendance_id)
                            ? 'bg-blue-50/70 dark:bg-blue-500/15'
                            : draft.dirty
                              ? 'bg-blue-50/50 dark:bg-blue-950/25'
                              : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <td className="py-2.5 pl-4 pr-2 w-10">
                          {typeof row.attendance_id === 'number' && row.attendance_id > 0 ? (
                            <BulkCheckbox
                              checked={attSelection.isSelected(row.attendance_id)}
                              onChange={() => attSelection.toggleOne(row.attendance_id!)}
                              ariaLabel={`Select attendance for ${row.full_name}`}
                            />
                          ) : (
                            <input
                              type="checkbox"
                              disabled
                              title="Save this attendance entry first to include it in bulk edits"
                              aria-label={`${row.full_name} attendance not saved yet`}
                              className="w-4 h-4 rounded border-slate-200 dark:border-slate-700 opacity-35 cursor-not-allowed align-middle"
                            />
                          )}
                        </td>
                        <td className="py-2.5 px-2.5 whitespace-nowrap erp-sticky-left">
                          <div className="font-semibold text-[#1E293B] dark:text-white flex items-center gap-1.5">
                            {row.full_name}
                            {Number(row.is_manual_edit) === 1 && (
                              <span
                                title={`Manually edited${row.last_edited_by ? ` by ${row.last_edited_by}` : ''}${row.edit_reason ? `: ${row.edit_reason}` : ''}`}
                                className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800"
                              >
                                Edited
                              </span>
                            )}
                          </div>
                          <div className="text-[11.5px] text-slate-500 dark:text-slate-400 font-mono">
                            {row.employee_code} · <span className="font-sans">{row.designation}</span>
                          </div>
                          {sched.isCustom && (
                            <div className="text-[10.5px] text-[#1D4ED8] font-mono mt-0.5">
                              Custom: {formatTime12Hour(sched.officeStart)}–{formatTime12Hour(sched.officeEnd)}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {row.department}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <StatusText status={savedLabel} />
                        </td>
                        <td className="py-2.5 px-3">
                          {canManageAttendance ? (
                            <div className="flex items-center gap-1.5">
                              <select
                                aria-label={`Attendance status for ${row.full_name}`}
                                value={draft.status}
                                onChange={(e) =>
                                  updateDraft(row.employee_id, {
                                    status: e.target.value as AttendanceStatus,
                                  })
                                }
                                className="px-2 py-1.5 text-[12.5px] bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-lg text-[#1E293B] dark:text-white focus:outline-none focus:border-[#1D4ED8]"
                              >
                                {STATUS_OPTIONS.map((opt) => (
                                  <option key={opt} value={opt}>{opt}</option>
                                ))}
                              </select>
                              {draft.status === 'Leave' && (
                                <select
                                  aria-label={`Leave type for ${row.full_name}`}
                                  value={draft.leave_type === 'Unpaid' ? 'Unpaid' : 'Paid'}
                                  onChange={(e) =>
                                    updateDraft(row.employee_id, {
                                      leave_type: e.target.value as LeaveType,
                                    })
                                  }
                                  className="px-2 py-1.5 text-[12px] bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-lg text-[#1E293B] dark:text-white focus:outline-none focus:border-[#1D4ED8]"
                                >
                                  <option value="Paid">Paid</option>
                                  <option value="Unpaid">Unpaid</option>
                                </select>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-500 text-[12px]">View only</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          {!showTimes ? (
                            <span className="text-slate-400 text-[12px]">—</span>
                          ) : activeCheckIn ? (
                            <div className="space-y-0.5">
                              <div className="font-mono text-[12.5px] font-semibold text-[#172554] dark:text-white">
                                {formatTime12Hour(activeCheckIn)}
                              </div>
                              {liveMetrics?.isLate ? (
                                <div className="text-[10.5px] font-semibold text-amber-700 dark:text-amber-400">
                                  Late {formatMinutesDuration(liveMetrics.lateMinutes)}
                                </div>
                              ) : (
                                <div className="text-[10.5px] font-medium text-emerald-700 dark:text-emerald-400">
                                  On time
                                </div>
                              )}
                            </div>
                          ) : canManageAttendance ? (
                            <button
                              type="button"
                              disabled={isClocking}
                              onClick={() => void handleOneClickCheckIn(row)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg cursor-pointer shadow-xs disabled:opacity-50 transition-colors"
                            >
                              <LogIn className="w-3.5 h-3.5" />
                              {isClocking ? '...' : 'Check In'}
                            </button>
                          ) : (
                            <span className="text-slate-400 text-[12px]">—</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          {!showTimes ? (
                            <span className="text-slate-400 text-[12px]">—</span>
                          ) : activeCheckOut ? (
                            <div className="space-y-0.5">
                              <div className="font-mono text-[12.5px] font-semibold text-[#172554] dark:text-white">
                                {formatTime12Hour(activeCheckOut)}
                              </div>
                              {liveMetrics?.isEarlyDeparture && (
                                <div className="text-[10.5px] font-semibold text-orange-700 dark:text-orange-400">
                                  Early {formatMinutesDuration(liveMetrics.earlyDepartureMinutes)}
                                </div>
                              )}
                              {liveMetrics?.hasOvertime && (
                                <div className="text-[10.5px] font-semibold text-[#1D4ED8] dark:text-blue-400">
                                  OT +{formatMinutesDuration(liveMetrics.overtimeMinutes)}
                                </div>
                              )}
                            </div>
                          ) : activeCheckIn && canManageAttendance ? (
                            <button
                              type="button"
                              disabled={isClocking}
                              onClick={() => void handleOneClickCheckOut(row)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer shadow-xs disabled:opacity-50 transition-colors"
                            >
                              <LogOut className="w-3.5 h-3.5" />
                              {isClocking ? '...' : 'Check Out'}
                            </button>
                          ) : (
                            <span className="text-slate-400 text-[12px]">
                              {activeCheckIn ? 'Active' : '—'}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-center whitespace-nowrap">
                          {workDisplay !== '—' ? (
                            <div className="inline-flex flex-col items-center">
                              <span className="inline-flex items-center gap-1 font-mono text-[12.5px] font-semibold text-[#172554] dark:text-white">
                                <Clock className="w-3 h-3 text-[#3B82F6]" />
                                {workDisplay}
                              </span>
                              {liveMetrics && liveMetrics.breakMinutes > 0 && (
                                <span className="text-[10px] text-slate-400">−{liveMetrics.breakMinutes}m break</span>
                              )}
                            </div>
                          ) : activeCheckIn && !activeCheckOut ? (
                            <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">In progress</span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          {canManageAttendance ? (
                            <input
                              type="text"
                              aria-label={`Notes for ${row.full_name}`}
                              placeholder="Optional note..."
                              value={draft.notes}
                              onChange={(e) => updateDraft(row.employee_id, { notes: e.target.value })}
                              className="w-full px-2.5 py-1 text-[12.5px] bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-lg text-[#1E293B] dark:text-white focus:outline-none focus:border-[#1D4ED8]"
                            />
                          ) : (
                            <span className="text-[12px] text-slate-500">{row.notes || '—'}</span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          {canManageAttendance && (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => void saveSingleRow(row)}
                                disabled={savingRowId === row.employee_id}
                                title="Save row attendance"
                                aria-label={`Save attendance for ${row.full_name}`}
                                className={`inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-semibold rounded-lg cursor-pointer transition-colors ${
                                  draft.dirty
                                    ? 'bg-[#1D4ED8] hover:bg-[#1E40AF] text-white'
                                    : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-blue-50 hover:text-[#1D4ED8]'
                                }`}
                              >
                                <Check className="w-3.5 h-3.5" />
                                {savingRowId === row.employee_id ? '...' : 'Save'}
                              </button>
                              <button
                                type="button"
                                onClick={() => jumpToEmployeeCalendar(row.employee_id)}
                                title="Open monthly calendar"
                                aria-label={`Calendar for ${row.full_name}`}
                                className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                <CalendarDays className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditFromDaily(row)}
                                title="Manual edit attendance"
                                aria-label={`Edit attendance for ${row.full_name}`}
                                className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                <Edit3 className="w-4 h-4" />
                              </button>
                              {row.attendance_id && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDeleteTarget({
                                      id: row.attendance_id!,
                                      employeeName: row.full_name,
                                      date: selectedDate,
                                    })
                                  }
                                  title="Clear attendance entry"
                                  aria-label={`Clear attendance for ${row.full_name}`}
                                  className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
            </div>
            {dailyRows.length > 0 && (
              <Pagination
                page={dailyPager.page}
                pageSize={dailyPager.pageSize}
                totalItems={dailyPager.totalItems}
                totalPages={dailyPager.totalPages}
                onPageChange={dailyPager.setPage}
                onPageSizeChange={dailyPager.setPageSize}
                itemLabel="employees"
              />
            )}
          </div>
          )}
        </div>
      )}

      {/* ==================== TAB 2: MONTHLY CALENDAR ==================== */}
      {activeTab === 'calendar' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 rounded-xl p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedMonth(shiftMonthKey(selectedMonth, -1))}
                aria-label="Previous month"
                className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <input
                type="month"
                aria-label="Attendance month"
                value={selectedMonth}
                onChange={(e) => e.target.value && setSelectedMonth(e.target.value)}
                className="px-3 py-2 text-[13px] font-medium bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-[#1E293B] dark:text-white"
              />
              <button
                type="button"
                onClick={() => setSelectedMonth(shiftMonthKey(selectedMonth, 1))}
                aria-label="Next month"
                className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
              <select
                aria-label="Calendar view scope"
                value={calendarEmployeeId}
                onChange={(e) => setCalendarEmployeeId(e.target.value)}
                className="px-3 py-2 text-[13px] bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-[#1E293B] dark:text-white"
              >
                <option value="all">All Staff Matrix View</option>
                {(monthlyData?.employees || []).map((row) => (
                  <option key={row.employee.id} value={String(row.employee.id)}>
                    {row.employee.employee_code} — {row.employee.full_name}
                  </option>
                ))}
              </select>
              <select
                aria-label="Filter calendar by department"
                value={departmentFilter}
                onChange={(e) => setDepartmentFilter(e.target.value)}
                className="px-3 py-2 text-[13px] bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-[#1E293B] dark:text-white"
              >
                <option value="all">All Departments</option>
                {departments.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </div>

            {/* Legend */}
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold">
              <span className="px-2 py-0.5 rounded border bg-emerald-50 text-emerald-700 border-emerald-200">P = Present</span>
              <span className="px-2 py-0.5 rounded border bg-rose-50 text-rose-700 border-rose-200">A = Absent</span>
              <span className="px-2 py-0.5 rounded border bg-orange-50 text-orange-700 border-orange-200">HD = Half Day</span>
              <span className="px-2 py-0.5 rounded border bg-blue-50 text-[#1D4ED8] border-blue-200">PL = Paid Leave</span>
              <span className="px-2 py-0.5 rounded border bg-amber-50 text-amber-800 border-amber-200">UL = Unpaid</span>
              <span className="px-2 py-0.5 rounded border bg-slate-100 text-slate-600 border-slate-200">H = Holiday</span>
            </div>
          </div>

          {loadingMonthly ? (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-12 text-center text-slate-500">
              Loading monthly calendar...
            </div>
          ) : !monthlyData || monthlyData.employees.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-12 text-center text-slate-500">
              No employees found for {monthKeyToLabel(selectedMonth)}.
            </div>
          ) : selectedCalendarEmployee ? (
            /* Single-Employee 7-Column Calendar View */
            <div className="bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 rounded-xl p-5 shadow-xs space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
                <div>
                  <h3 className="text-[17px] font-bold text-[#172554] dark:text-white">
                    {selectedCalendarEmployee.employee.full_name}
                    <span className="ml-2 font-mono text-[13px] font-medium text-[#1D4ED8]">
                      {selectedCalendarEmployee.employee.employee_code}
                    </span>
                  </h3>
                  <p className="text-[12.5px] text-slate-500 dark:text-slate-400">
                    {selectedCalendarEmployee.employee.designation} · {selectedCalendarEmployee.employee.department} · {monthlyData.month_label}
                    {(() => {
                      const empSched = resolveEmployeeDutySchedule(selectedCalendarEmployee.employee, defaultSchedule);
                      return (
                        <span className="ml-2 font-mono text-[11.5px] text-[#1D4ED8]">
                          ({empSched.isCustom ? 'Custom' : 'Default'}: {formatTime12Hour(empSched.officeStart)}–{formatTime12Hour(empSched.officeEnd)})
                        </span>
                      );
                    })()}
                  </p>
                </div>
                <div className="flex flex-wrap gap-3 text-[12.5px] font-mono">
                  <span className="text-emerald-700 dark:text-emerald-400">P: <strong>{selectedCalendarEmployee.summary.presentDays}</strong></span>
                  <span className="text-rose-700 dark:text-rose-400">A: <strong>{selectedCalendarEmployee.summary.absentDays}</strong></span>
                  <span className="text-orange-600 dark:text-orange-400">HD: <strong>{selectedCalendarEmployee.summary.halfDays}</strong></span>
                  <span className="text-[#1D4ED8] dark:text-blue-400">PL: <strong>{selectedCalendarEmployee.summary.paidLeaveDays}</strong></span>
                  <span className="text-amber-700 dark:text-amber-400">UL: <strong>{selectedCalendarEmployee.summary.unpaidLeaveDays}</strong></span>
                  <span className="text-slate-600 dark:text-slate-300">H: <strong>{selectedCalendarEmployee.summary.holidayDays}</strong></span>
                  <span className="text-amber-700 dark:text-amber-400">Late: <strong>{selectedCalendarEmployee.summary.lateDays || 0}</strong></span>
                  <span className="text-[#1D4ED8] dark:text-blue-400">OT: <strong>{formatMinutesDuration(selectedCalendarEmployee.summary.totalOvertimeMinutes)}</strong></span>
                  <span className="text-[#172554] dark:text-white font-semibold">
                    Rate: {selectedCalendarEmployee.summary.attendanceRate.toFixed(1)}%
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-7 gap-2">
                {WEEKDAYS.map((wd) => (
                  <div key={wd} className="text-center text-[11.5px] font-semibold text-slate-500 dark:text-slate-400 pb-1">
                    {wd}
                  </div>
                ))}
                {calendarWeeks.flat().map((cell, idx) => {
                  if (!cell) {
                    return <div key={`pad-${idx}`} className="h-20 rounded-lg bg-slate-50/50 dark:bg-slate-800/30" />;
                  }
                  const rec = selectedCalendarEmployee.records_by_date[cell.date];
                  const code = rec ? attendanceShortCode(rec.status, rec.leave_type) : '';
                  return (
                    <button
                      key={cell.date}
                      type="button"
                      onClick={() => openEditFromCalendar(selectedCalendarEmployee.employee, cell.date, rec)}
                      disabled={!canManageAttendance}
                      className={`h-20 p-2 rounded-xl border text-left flex flex-col justify-between transition-all ${
                        canManageAttendance ? 'hover:border-[#1D4ED8] hover:shadow-xs cursor-pointer' : 'cursor-default'
                      } ${
                        rec
                          ? cellBadgeClasses(rec.status, rec.leave_type)
                          : cell.isWeekend
                          ? 'bg-slate-50 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700 text-slate-400'
                          : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      <div className="flex items-center justify-between w-full">
                        <span className="text-[12px] font-mono font-semibold">{cell.day}</span>
                        {code && <span className="text-[11px] font-bold">{code}</span>}
                      </div>
                      <div className="text-[10.5px] truncate leading-tight">
                        {rec ? (
                          <>
                            <div className="font-semibold truncate">{formatAttendanceStatusLabel(rec.status, rec.leave_type)}</div>
                            {(rec.check_in || rec.check_out) && (
                              <div className="font-mono text-[9.5px] opacity-85 truncate">
                                {formatTime12Hour(rec.check_in)}–{formatTime12Hour(rec.check_out)}
                              </div>
                            )}
                            {(Number(rec.late_minutes || 0) > 0 || Number(rec.overtime_minutes || 0) > 0) && (
                              <div className="text-[9.5px] font-semibold truncate">
                                {Number(rec.late_minutes || 0) > 0 ? `Late ${rec.late_minutes}m` : ''}
                                {Number(rec.late_minutes || 0) > 0 && Number(rec.overtime_minutes || 0) > 0 ? ' · ' : ''}
                                {Number(rec.overtime_minutes || 0) > 0 ? `OT ${formatMinutesDuration(rec.overtime_minutes)}` : ''}
                              </div>
                            )}
                          </>
                        ) : (
                          <span className="opacity-60">{cell.isWeekend ? 'Sunday' : 'Unmarked'}</span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
              {canManageAttendance && (
                <p className="text-[12px] text-slate-500 dark:text-slate-400">
                  Click any day cell to mark or edit attendance for {selectedCalendarEmployee.employee.full_name}.
                </p>
              )}
            </div>
          ) : (
            /* All-Staff Matrix Calendar Grid */
            <div className="bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 rounded-xl overflow-hidden overflow-x-auto erp-scroll shadow-xs">
              <table className="w-full text-left border-collapse text-[12px] erp-matrix-table">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-semibold">
                    <th className="py-2.5 px-3 sticky left-0 bg-slate-50 dark:bg-slate-800 z-10 min-w-[175px] border-r border-slate-200 dark:border-slate-700">
                      Employee
                    </th>
                    {monthDayNumbers.map((d) => (
                      <th key={d} className="py-2 px-1 text-center font-mono min-w-[30px] text-[11px]">
                        {d}
                      </th>
                    ))}
                    <th className="py-2.5 px-2 text-center border-l border-slate-200 dark:border-slate-700 text-emerald-700">P</th>
                    <th className="py-2.5 px-2 text-center text-rose-700">A</th>
                    <th className="py-2.5 px-2 text-center text-orange-600">HD</th>
                    <th className="py-2.5 px-2 text-center text-[#1D4ED8]">PL</th>
                    <th className="py-2.5 px-2 text-center text-amber-700">UL</th>
                    <th className="py-2.5 px-3 text-right">Rate</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {monthlyData.employees.map((row) => (
                    <tr key={row.employee.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                      <td className="py-2 px-3 sticky left-0 bg-white dark:bg-slate-900 z-10 border-r border-slate-200 dark:border-slate-700 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setCalendarEmployeeId(String(row.employee.id))}
                          className="text-left hover:text-[#1D4ED8] cursor-pointer"
                        >
                          <div className="font-semibold text-[#1E293B] dark:text-white">{row.employee.full_name}</div>
                          <div className="text-[10.5px] font-mono text-slate-500">{row.employee.employee_code}</div>
                        </button>
                      </td>
                      {monthDayNumbers.map((day) => {
                        const iso = `${selectedMonth}-${String(day).padStart(2, '0')}`;
                        const rec = row.records_by_date[iso];
                        const code = rec ? attendanceShortCode(rec.status, rec.leave_type) : '·';
                        return (
                          <td key={iso} className="p-0.5 text-center">
                            <button
                              type="button"
                              onClick={() => openEditFromCalendar(row.employee, iso, rec)}
                              disabled={!canManageAttendance}
                              title={`${row.employee.full_name} — ${iso}: ${rec ? formatAttendanceStatusLabel(rec.status, rec.leave_type) : 'Unmarked'}`}
                              className={`w-7 h-7 rounded-md border text-[10px] font-bold transition-transform ${
                                canManageAttendance ? 'hover:scale-105 cursor-pointer' : 'cursor-default'
                              } ${rec ? cellBadgeClasses(rec.status, rec.leave_type) : 'border-transparent text-slate-300 dark:text-slate-700 hover:border-blue-300'}`}
                            >
                              {code}
                            </button>
                          </td>
                        );
                      })}
                      <td className="py-2 px-2 text-center font-mono font-semibold text-emerald-700 border-l border-slate-200 dark:border-slate-700">
                        {row.summary.presentDays}
                      </td>
                      <td className="py-2 px-2 text-center font-mono font-semibold text-rose-700">
                        {row.summary.absentDays}
                      </td>
                      <td className="py-2 px-2 text-center font-mono font-semibold text-orange-600">
                        {row.summary.halfDays}
                      </td>
                      <td className="py-2 px-2 text-center font-mono font-semibold text-[#1D4ED8]">
                        {row.summary.paidLeaveDays}
                      </td>
                      <td className="py-2 px-2 text-center font-mono font-semibold text-amber-700">
                        {row.summary.unpaidLeaveDays}
                      </td>
                      <td className="py-2 px-3 text-right font-mono font-bold text-[#172554] dark:text-white whitespace-nowrap">
                        {row.summary.attendanceRate.toFixed(0)}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 3: REPORTS ==================== */}
      {activeTab === 'reports' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 rounded-xl p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="inline-flex items-center p-1 bg-slate-100 dark:bg-slate-800 rounded-lg border border-slate-200 dark:border-slate-700 w-fit">
              {(
                [
                  { id: 'daily', label: 'Daily Report' },
                  { id: 'monthly', label: 'Monthly Report' },
                  { id: 'employee', label: 'Individual Employee' },
                ] as const
              ).map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setReportSubTab(r.id)}
                  className={`px-3 py-1.5 text-[12.5px] font-semibold rounded-md cursor-pointer transition-colors ${
                    reportSubTab === r.id
                      ? 'bg-white dark:bg-slate-900 text-[#1D4ED8] shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {reportSubTab === 'daily' && (
                <>
                  <input
                    type="date"
                    aria-label="Daily report date"
                    value={selectedDate}
                    onChange={(e) => e.target.value && handleDateChange(e.target.value)}
                    className="px-3 py-1.5 text-[13px] bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg"
                  />
                  <select
                    aria-label="Report department filter"
                    value={departmentFilter}
                    onChange={(e) => setDepartmentFilter(e.target.value)}
                    className="px-3 py-1.5 text-[13px] bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg"
                  >
                    <option value="all">All Departments</option>
                    {departments.map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                  <button
                    type="button"
                    onClick={() =>
                      printDocument({
                        kind: 'attendance-daily-report',
                        date: selectedDate,
                        rows: dailyRows,
                        settings,
                        departmentFilter,
                        statusFilter,
                      })
                    }
                    disabled={dailyRows.length === 0}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-medium border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-slate-50 rounded-lg cursor-pointer disabled:opacity-50"
                  >
                    <Printer className="w-4 h-4" /> Print
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      exportDailyAttendancePDF(selectedDate, dailyRows, settings, {
                        department: departmentFilter,
                        status: statusFilter,
                      })
                    }
                    disabled={dailyRows.length === 0}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer disabled:opacity-50"
                  >
                    <Download className="w-4 h-4" /> Export PDF
                  </button>
                </>
              )}

              {reportSubTab === 'monthly' && (
                <>
                  <input
                    type="month"
                    aria-label="Monthly report month"
                    value={selectedMonth}
                    onChange={(e) => e.target.value && setSelectedMonth(e.target.value)}
                    className="px-3 py-1.5 text-[13px] bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg"
                  />
                  <select
                    aria-label="Monthly report department"
                    value={departmentFilter}
                    onChange={(e) => setDepartmentFilter(e.target.value)}
                    className="px-3 py-1.5 text-[13px] bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg"
                  >
                    <option value="all">All Departments</option>
                    {departments.map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                  <button
                    type="button"
                    onClick={() =>
                      monthlyData &&
                      printDocument({
                        kind: 'attendance-monthly-report',
                        data: monthlyData,
                        settings,
                        departmentFilter,
                      })
                    }
                    disabled={!monthlyData || monthlyData.employees.length === 0}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-medium border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-slate-50 rounded-lg cursor-pointer disabled:opacity-50"
                  >
                    <Printer className="w-4 h-4" /> Print
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      monthlyData && exportMonthlyAttendancePDF(monthlyData, settings, departmentFilter)
                    }
                    disabled={!monthlyData || monthlyData.employees.length === 0}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer disabled:opacity-50"
                  >
                    <Download className="w-4 h-4" /> Export PDF
                  </button>
                </>
              )}

              {reportSubTab === 'employee' && (
                <>
                  <div className="min-w-[220px]">
                    <SearchableSelect
                      compact
                      value={reportEmployeeId}
                      onChange={setReportEmployeeId}
                      ariaLabel="Select employee for report"
                      placeholder="Select employee"
                      searchPlaceholder="Search employee..."
                      options={allEmployees.map((e) => ({
                        value: String(e.id),
                        label: `${e.employee_code} — ${e.full_name}`,
                        sublabel: e.department,
                        keywords: `${e.employee_code} ${e.full_name} ${e.department}`,
                      }))}
                    />
                  </div>
                  <input
                    type="month"
                    aria-label="Employee report month"
                    value={selectedMonth}
                    onChange={(e) => e.target.value && setSelectedMonth(e.target.value)}
                    className="px-3 py-1.5 text-[13px] bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      reportEmpData &&
                      printDocument({
                        kind: 'attendance-employee-report',
                        employee: reportEmpData.employee,
                        monthLabel: reportEmpData.month_label,
                        summary: reportEmpData.summary,
                        records: reportEmpData.records,
                        settings,
                      })
                    }
                    disabled={!reportEmpData}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-medium border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-slate-50 rounded-lg cursor-pointer disabled:opacity-50"
                  >
                    <Printer className="w-4 h-4" /> Print
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      reportEmpData &&
                      exportEmployeeAttendancePDF(
                        reportEmpData.employee,
                        reportEmpData.month_label,
                        reportEmpData.summary,
                        reportEmpData.records,
                        settings
                      )
                    }
                    disabled={!reportEmpData}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer disabled:opacity-50"
                  >
                    <Download className="w-4 h-4" /> Export PDF
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Report Content */}
          {reportSubTab === 'daily' && (
            <div className="bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 rounded-xl overflow-hidden overflow-x-auto shadow-xs">
              <table className="w-full text-left border-collapse text-[13px]">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-[12px] font-semibold text-slate-600 dark:text-slate-300">
                    <th className="py-2.5 px-4">Code</th>
                    <th className="py-2.5 px-4">Employee</th>
                    <th className="py-2.5 px-4">Department</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4">Check-In</th>
                    <th className="py-2.5 px-4">Check-Out</th>
                    <th className="py-2.5 px-4">Hours</th>
                    <th className="py-2.5 px-4">Late / OT</th>
                    <th className="py-2.5 px-4">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {dailyRows.length === 0 ? (
                    <tr><td colSpan={9} className="py-10 text-center text-slate-500">No employees found for this date.</td></tr>
                  ) : dailyRows.map((r) => (
                    <tr key={r.employee_id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-4 font-mono text-[#1D4ED8]">{r.employee_code}</td>
                      <td className="py-2.5 px-4 font-medium text-[#1E293B] dark:text-white">
                        {r.full_name}
                        {Number(r.is_manual_edit) === 1 && (
                          <span className="ml-1.5 px-1.5 py-0.5 text-[10px] font-semibold rounded bg-amber-50 text-amber-800 border border-amber-200">Edited</span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300">{r.department}</td>
                      <td className="py-2.5 px-4">
                        <StatusText status={r.status ? formatAttendanceStatusLabel(r.status, r.leave_type || undefined) : 'Unmarked'} />
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[12px] whitespace-nowrap">{formatTime12Hour(r.check_in)}</td>
                      <td className="py-2.5 px-4 font-mono text-[12px] whitespace-nowrap">{formatTime12Hour(r.check_out)}</td>
                      <td className="py-2.5 px-4 font-mono text-[12px] whitespace-nowrap">
                        {Number(r.work_minutes || 0) > 0
                          ? formatMinutesDuration(r.work_minutes)
                          : formatWorkDuration(r.check_in, r.check_out)}
                      </td>
                      <td className="py-2.5 px-4 text-[11.5px] whitespace-nowrap">
                        {Number(r.late_minutes || 0) > 0 && (
                          <span className="text-amber-700 font-semibold mr-2">Late {formatMinutesDuration(r.late_minutes)}</span>
                        )}
                        {Number(r.overtime_minutes || 0) > 0 && (
                          <span className="text-[#1D4ED8] font-semibold">OT {formatMinutesDuration(r.overtime_minutes)}</span>
                        )}
                        {Number(r.early_departure_minutes || 0) > 0 && (
                          <span className="text-orange-700 font-semibold ml-1">Early {formatMinutesDuration(r.early_departure_minutes)}</span>
                        )}
                        {!(Number(r.late_minutes || 0) > 0 || Number(r.overtime_minutes || 0) > 0 || Number(r.early_departure_minutes || 0) > 0) && '—'}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400">{r.notes || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {reportSubTab === 'monthly' && (
            <div className="bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 rounded-xl overflow-hidden overflow-x-auto shadow-xs">
              <table className="w-full text-left border-collapse text-[13px]">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-[12px] font-semibold text-slate-600 dark:text-slate-300">
                    <th className="py-2.5 px-4">Code</th>
                    <th className="py-2.5 px-4">Employee</th>
                    <th className="py-2.5 px-3">Department</th>
                    <th className="py-2.5 px-3">Salary Type</th>
                    <th className="py-2.5 px-3 text-right">Present</th>
                    <th className="py-2.5 px-3 text-right">Absent</th>
                    <th className="py-2.5 px-3 text-right">Half Day</th>
                    <th className="py-2.5 px-3 text-right">Paid Leave</th>
                    <th className="py-2.5 px-3 text-right">Unpaid</th>
                    <th className="py-2.5 px-3 text-right">Holiday</th>
                    <th className="py-2.5 px-3 text-right">Late</th>
                    <th className="py-2.5 px-3 text-right">OT</th>
                    <th className="py-2.5 px-3 text-right">Paid Days</th>
                    <th className="py-2.5 px-4 text-right">Rate %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {loadingMonthly ? (
                    <tr><td colSpan={14} className="py-10 text-center text-slate-500">Loading monthly report...</td></tr>
                  ) : !monthlyData || monthlyData.employees.length === 0 ? (
                    <tr><td colSpan={14} className="py-10 text-center text-slate-500">No employees found for {monthKeyToLabel(selectedMonth)}.</td></tr>
                  ) : monthlyData.employees.map((row) => (
                    <tr key={row.employee.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-4 font-mono text-[#1D4ED8]">{row.employee.employee_code}</td>
                      <td className="py-2.5 px-4 font-medium text-[#1E293B] dark:text-white">{row.employee.full_name}</td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">{row.employee.department}</td>
                      <td className="py-2.5 px-3 text-slate-600 dark:text-slate-300">{row.employee.salary_type || 'Monthly'}</td>
                      <td className="py-2.5 px-3 text-right font-mono text-emerald-700 font-semibold">{row.summary.presentDays}</td>
                      <td className="py-2.5 px-3 text-right font-mono text-rose-700 font-semibold">{row.summary.absentDays}</td>
                      <td className="py-2.5 px-3 text-right font-mono text-orange-600 font-semibold">{row.summary.halfDays}</td>
                      <td className="py-2.5 px-3 text-right font-mono text-[#1D4ED8]">{row.summary.paidLeaveDays}</td>
                      <td className="py-2.5 px-3 text-right font-mono text-amber-700">{row.summary.unpaidLeaveDays}</td>
                      <td className="py-2.5 px-3 text-right font-mono text-slate-600">{row.summary.holidayDays}</td>
                      <td className="py-2.5 px-3 text-right font-mono text-amber-700">{row.summary.lateDays || 0}</td>
                      <td className="py-2.5 px-3 text-right font-mono text-[#1D4ED8] whitespace-nowrap">{formatMinutesDuration(row.summary.totalOvertimeMinutes)}</td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold text-[#172554] dark:text-white">{row.summary.effectivePaidDays}</td>
                      <td className="py-2.5 px-4 text-right font-mono font-bold">{row.summary.attendanceRate.toFixed(1)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {reportSubTab === 'employee' && (
            <div className="space-y-4">
              {loadingEmpReport ? (
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center text-slate-500">
                  Loading employee report...
                </div>
              ) : !reportEmpData ? (
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center text-slate-500">
                  Select an employee above to view their monthly attendance report.
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-10 gap-2.5">
                    {[
                      { label: 'Present', value: reportEmpData.summary.presentDays, cls: 'text-emerald-700' },
                      { label: 'Absent', value: reportEmpData.summary.absentDays, cls: 'text-rose-700' },
                      { label: 'Half Day', value: reportEmpData.summary.halfDays, cls: 'text-orange-600' },
                      { label: 'Paid Leave', value: reportEmpData.summary.paidLeaveDays, cls: 'text-[#1D4ED8]' },
                      { label: 'Unpaid', value: reportEmpData.summary.unpaidLeaveDays, cls: 'text-amber-700' },
                      { label: 'Holiday', value: reportEmpData.summary.holidayDays, cls: 'text-slate-600' },
                      { label: 'Total Hrs', value: formatMinutesDuration(reportEmpData.summary.totalWorkMinutes), cls: 'text-[#172554] dark:text-white' },
                      { label: 'Late Days', value: reportEmpData.summary.lateDays || 0, cls: 'text-amber-700' },
                      { label: 'Overtime', value: formatMinutesDuration(reportEmpData.summary.totalOvertimeMinutes), cls: 'text-[#1D4ED8]' },
                      { label: 'Rate', value: `${reportEmpData.summary.attendanceRate.toFixed(1)}%`, cls: 'text-[#172554] dark:text-white' },
                    ].map((card) => (
                      <div key={card.label} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-2.5 text-center">
                        <div className="text-[10.5px] font-medium text-slate-500">{card.label}</div>
                        <div className={`text-[17px] font-bold font-mono mt-0.5 ${card.cls}`}>{card.value}</div>
                      </div>
                    ))}
                  </div>
                  <div className="bg-white dark:bg-slate-900 border border-[#E2E8F0] dark:border-slate-800 rounded-xl overflow-hidden overflow-x-auto shadow-xs">
                    <table className="w-full text-left border-collapse text-[13px]">
                      <thead>
                        <tr className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 text-[12px] font-semibold text-slate-600 dark:text-slate-300">
                          <th className="py-2.5 px-4">Date</th>
                          <th className="py-2.5 px-4">Status</th>
                          <th className="py-2.5 px-4">Check-In</th>
                          <th className="py-2.5 px-4">Check-Out</th>
                          <th className="py-2.5 px-4">Hours</th>
                          <th className="py-2.5 px-4">Late / OT</th>
                          <th className="py-2.5 px-4">Notes</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {reportEmpData.records.length === 0 ? (
                          <tr><td colSpan={7} className="py-10 text-center text-slate-500">No attendance entries found for {reportEmpData.month_label}.</td></tr>
                        ) : reportEmpData.records.map((rec) => (
                          <tr key={rec.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                            <td className="py-2.5 px-4 font-mono whitespace-nowrap">{formatDisplayDate(rec.attendance_date, dateFormat)}</td>
                            <td className="py-2.5 px-4 whitespace-nowrap">
                              <StatusText status={formatAttendanceStatusLabel(rec.status, rec.leave_type)} />
                              {Number(rec.is_manual_edit) === 1 && (
                                <span className="ml-1.5 px-1.5 py-0.5 text-[10px] font-semibold rounded bg-amber-50 text-amber-800 border border-amber-200">Edited</span>
                              )}
                            </td>
                            <td className="py-2.5 px-4 font-mono text-[12px] whitespace-nowrap">{formatTime12Hour(rec.check_in)}</td>
                            <td className="py-2.5 px-4 font-mono text-[12px] whitespace-nowrap">{formatTime12Hour(rec.check_out)}</td>
                            <td className="py-2.5 px-4 font-mono text-[12px] whitespace-nowrap">
                              {Number(rec.work_minutes || 0) > 0
                                ? formatMinutesDuration(rec.work_minutes)
                                : formatWorkDuration(rec.check_in, rec.check_out)}
                            </td>
                            <td className="py-2.5 px-4 text-[11.5px] whitespace-nowrap">
                              {Number(rec.late_minutes || 0) > 0 && (
                                <span className="text-amber-700 font-semibold mr-2">Late {formatMinutesDuration(rec.late_minutes)}</span>
                              )}
                              {Number(rec.overtime_minutes || 0) > 0 && (
                                <span className="text-[#1D4ED8] font-semibold">OT {formatMinutesDuration(rec.overtime_minutes)}</span>
                              )}
                              {Number(rec.early_departure_minutes || 0) > 0 && (
                                <span className="text-orange-700 font-semibold ml-1">Early {formatMinutesDuration(rec.early_departure_minutes)}</span>
                              )}
                              {!(Number(rec.late_minutes || 0) > 0 || Number(rec.overtime_minutes || 0) > 0 || Number(rec.early_departure_minutes || 0) > 0) && '—'}
                            </td>
                            <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400">{rec.notes || '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* Manual Edit / Calendar Day Dialog */}
      <Dialog
        open={Boolean(editModal?.open)}
        onClose={() => setEditModal(null)}
        title={editModal ? `Manual Attendance Edit — ${editModal.employeeName}` : 'Edit Attendance'}
        maxWidthClass="max-w-xl"
      >
        {editModal && (() => {
          const modalSched = resolveEmployeeDutySchedule(editModal.employeeSchedule, defaultSchedule);
          const modalShowTimes = editModal.status === 'Present' || editModal.status === 'Half Day';
          const modalMetrics = modalShowTimes
            ? calculateDailyAttendanceMetrics({
                checkIn: editModal.check_in,
                checkOut: editModal.check_out,
                schedule: modalSched,
                currentStatus: editModal.status,
              })
            : null;
          return (
            <form onSubmit={handleSaveModal} className="space-y-4">
              <div className="p-3 rounded-lg bg-blue-50/70 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 text-[12.5px] space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <span className="font-semibold text-[#172554] dark:text-white">{editModal.employeeName}</span>
                    <span className="ml-2 font-mono text-[#1D4ED8]">{editModal.employeeCode}</span>
                  </div>
                  <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">
                    {formatDisplayDate(editModal.date, dateFormat)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-slate-600 dark:text-slate-400">
                  <span>
                    Duty Schedule ({modalSched.isCustom ? 'Custom' : 'Default'}):{' '}
                    <strong className="font-mono text-[#172554] dark:text-slate-200">
                      {formatTime12Hour(modalSched.officeStart)} – {formatTime12Hour(modalSched.officeEnd)}
                    </strong>
                  </span>
                  <span>
                    Grace {modalSched.graceMinutes}m · Break {modalSched.breakMinutes}m · Std {modalSched.standardHours}h
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className={editModal.status === 'Leave' ? '' : 'sm:col-span-2'}>
                  <label className="block text-[12.5px] font-medium text-slate-700 dark:text-slate-300 mb-1">Status *</label>
                  <select
                    value={editModal.status}
                    onChange={(e) => {
                      const nextStatus = e.target.value as AttendanceStatus;
                      setEditModal({
                        ...editModal,
                        status: nextStatus,
                        leave_type: nextStatus === 'Leave' ? (editModal.leave_type === 'Unpaid' ? 'Unpaid' : 'Paid') : 'None',
                      });
                    }}
                    className="w-full px-3 py-2 text-[13px] bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-lg"
                  >
                    {STATUS_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>{opt}</option>
                    ))}
                  </select>
                </div>
                {editModal.status === 'Leave' && (
                  <div>
                    <label className="block text-[12.5px] font-medium text-slate-700 dark:text-slate-300 mb-1">Leave Type</label>
                    <select
                      value={editModal.leave_type === 'Unpaid' ? 'Unpaid' : 'Paid'}
                      onChange={(e) => setEditModal({ ...editModal, leave_type: e.target.value as LeaveType })}
                      className="w-full px-3 py-2 text-[13px] bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-lg"
                    >
                      <option value="Paid">Paid Leave</option>
                      <option value="Unpaid">Unpaid Leave</option>
                    </select>
                  </div>
                )}

                {modalShowTimes && (
                  <>
                    <div>
                      <label className="block text-[12.5px] font-medium text-slate-700 dark:text-slate-300 mb-1">Check-In Time (AM/PM)</label>
                      <TimePicker12Hour
                        value={editModal.check_in}
                        onChange={(val) => setEditModal({ ...editModal, check_in: val })}
                        allowClear
                        ariaLabel="Manual check-in time"
                        defaultHour="09"
                        defaultMinute="00"
                        defaultPeriod="AM"
                      />
                    </div>
                    <div>
                      <label className="block text-[12.5px] font-medium text-slate-700 dark:text-slate-300 mb-1">Check-Out Time (AM/PM)</label>
                      <TimePicker12Hour
                        value={editModal.check_out}
                        onChange={(val) => setEditModal({ ...editModal, check_out: val })}
                        allowClear
                        ariaLabel="Manual check-out time"
                        defaultHour="05"
                        defaultMinute="00"
                        defaultPeriod="PM"
                      />
                    </div>

                    {/* Live Recalculated Metrics Preview */}
                    {modalMetrics && (editModal.check_in || editModal.check_out) && (
                      <div className="sm:col-span-2 p-3 rounded-lg bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-2">
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[12px]">
                          <div>
                            <span className="text-slate-500 block text-[10.5px]">Net Working Hrs</span>
                            <span className="font-mono font-bold text-[#172554] dark:text-white">
                              {modalMetrics.workMinutes > 0 ? formatMinutesDuration(modalMetrics.workMinutes) : '—'}
                            </span>
                            {modalMetrics.breakMinutes > 0 && (
                              <span className="block text-[10px] text-slate-400">−{modalMetrics.breakMinutes}m break</span>
                            )}
                          </div>
                          <div>
                            <span className="text-slate-500 block text-[10.5px]">Late Arrival</span>
                            <span className={`font-mono font-bold ${modalMetrics.isLate ? 'text-amber-700' : 'text-emerald-700'}`}>
                              {modalMetrics.isLate ? formatMinutesDuration(modalMetrics.lateMinutes) : 'On Time'}
                            </span>
                          </div>
                          <div>
                            <span className="text-slate-500 block text-[10.5px]">Early Leave</span>
                            <span className={`font-mono font-bold ${modalMetrics.isEarlyDeparture ? 'text-orange-700' : 'text-slate-600'}`}>
                              {modalMetrics.isEarlyDeparture ? formatMinutesDuration(modalMetrics.earlyDepartureMinutes) : 'None'}
                            </span>
                          </div>
                          <div>
                            <span className="text-slate-500 block text-[10.5px]">Overtime</span>
                            <span className={`font-mono font-bold ${modalMetrics.hasOvertime ? 'text-[#1D4ED8]' : 'text-slate-600'}`}>
                              {modalMetrics.hasOvertime ? `+${formatMinutesDuration(modalMetrics.overtimeMinutes)}` : 'None'}
                            </span>
                          </div>
                        </div>
                        {editModal.check_in && editModal.check_out && modalMetrics.suggestedStatus !== editModal.status && (
                          <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-700 text-[11.5px]">
                            <span className="text-slate-600 dark:text-slate-300">
                              Suggested status based on hours worked: <strong>{modalMetrics.suggestedStatus}</strong>
                            </span>
                            <button
                              type="button"
                              onClick={() => setEditModal({ ...editModal, status: modalMetrics.suggestedStatus })}
                              className="px-2 py-0.5 text-[11px] font-semibold text-[#1D4ED8] bg-blue-50 border border-blue-200 rounded hover:bg-blue-100 cursor-pointer"
                            >
                              Apply {modalMetrics.suggestedStatus}
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}

                <div>
                  <label className="block text-[12.5px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Manual Late Override (min)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={editModal.override_late_minutes}
                    onChange={(e) => setEditModal({ ...editModal, override_late_minutes: e.target.value })}
                    placeholder="Blank = auto-calculate"
                    className="w-full px-3 py-2 text-[13px] font-mono bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[12.5px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Manual OT Override (min)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={editModal.override_overtime_minutes}
                    onChange={(e) => setEditModal({ ...editModal, override_overtime_minutes: e.target.value })}
                    placeholder="Blank = auto-calculate"
                    className="w-full px-3 py-2 text-[13px] font-mono bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-lg"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-[12.5px] font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Reason for Manual Edit
                  </label>
                  <input
                    type="text"
                    value={editModal.edit_reason}
                    onChange={(e) => setEditModal({ ...editModal, edit_reason: e.target.value })}
                    placeholder="e.g., Forgot to check out, client site visit, approved overtime"
                    className="w-full px-3 py-2 text-[13px] bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-lg"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-[12.5px] font-medium text-slate-700 dark:text-slate-300 mb-1">Notes</label>
                  <input
                    type="text"
                    value={editModal.notes}
                    onChange={(e) => setEditModal({ ...editModal, notes: e.target.value })}
                    placeholder="Optional remark (e.g., late arrival, medical leave, press overtime)"
                    className="w-full px-3 py-2 text-[13px] bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-lg"
                  />
                </div>
              </div>

              {/* Manual Edit History Log */}
              <div className="pt-2 border-t border-slate-200 dark:border-slate-700">
                <div className="flex items-center gap-1.5 text-[12px] font-semibold text-slate-700 dark:text-slate-300 mb-2">
                  <History className="w-3.5 h-3.5 text-[#1D4ED8]" />
                  Manual Edit History
                </div>
                {loadingEditLogs ? (
                  <div className="text-[12px] text-slate-500">Loading edit history...</div>
                ) : editLogs.length === 0 ? (
                  <div className="text-[12px] text-slate-400">No manual edits logged for this day yet.</div>
                ) : (
                  <div className="max-h-36 overflow-y-auto space-y-1.5 pr-1">
                    {editLogs.map((log) => (
                      <div
                        key={log.id}
                        className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-[11.5px] space-y-0.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-800 dark:text-slate-100">{log.edited_by || 'Admin'}</span>
                          <span className="font-mono text-[10.5px] text-slate-500">
                            {log.edited_at ? new Date(log.edited_at.includes('T') ? log.edited_at : `${log.edited_at.replace(' ', 'T')}Z`).toLocaleString() : ''}
                          </span>
                        </div>
                        <div className="text-slate-600 dark:text-slate-300 font-mono text-[11px]">
                          In: {formatTime12Hour(log.previous_check_in)} → <strong>{formatTime12Hour(log.new_check_in)}</strong>
                          {' · '}
                          Out: {formatTime12Hour(log.previous_check_out)} → <strong>{formatTime12Hour(log.new_check_out)}</strong>
                          {log.previous_status !== log.new_status && (
                            <span className="font-sans"> · {log.previous_status || 'Unmarked'} → <strong>{log.new_status}</strong></span>
                          )}
                        </div>
                        {log.reason && (
                          <div className="text-slate-500 dark:text-slate-400">Reason: {log.reason}</div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 pt-3 border-t border-slate-200 dark:border-slate-700">
                <div>
                  {editModal.attendanceId && (
                    <button
                      type="button"
                      onClick={() =>
                        setDeleteTarget({
                          id: editModal.attendanceId!,
                          employeeName: editModal.employeeName,
                          date: editModal.date,
                        })
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-medium text-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-lg cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Clear Entry
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditModal(null)}
                    className="px-3.5 py-2 text-[13px] font-medium border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-slate-50 rounded-lg cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingModal}
                    className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer disabled:opacity-60"
                  >
                    {savingModal ? 'Saving...' : 'Save Manual Edit'}
                  </button>
                </div>
              </div>
            </form>
          );
        })()}
      </Dialog>

      {/* Delete Confirm */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmDelete()}
        title="Clear Attendance Entry"
        description={deleteTarget ? `${deleteTarget.employeeName} · ${formatDisplayDate(deleteTarget.date, dateFormat)}` : undefined}
        message={
          deleteTarget
            ? `Remove the marked attendance entry for ${deleteTarget.employeeName} on ${formatDisplayDate(deleteTarget.date, dateFormat)}? The day will return to Unmarked.`
            : ''
        }
        confirmLabel="Clear Entry"
        tone="danger"
        loading={deleting}
      />

      <BulkEditModal
        open={bulkAttEditOpen}
        onClose={() => setBulkAttEditOpen(false)}
        title="Bulk Edit Attendance Records"
        selectedCount={attSelection.selectedCount}
        itemLabel="saved attendance record(s)"
        fields={attendanceBulkFields}
        onApply={handleBulkEditAttendance}
      />

      <BulkDeleteDialog
        open={bulkAttDeleteOpen}
        onClose={() => setBulkAttDeleteOpen(false)}
        onConfirm={() => void handleBulkDeleteAttendance()}
        title="Delete Selected Attendance Entries"
        selectedCount={attSelection.selectedCount}
        itemLabel="saved attendance record(s)"
        sampleLabels={dailyRows
          .filter((r) => typeof r.attendance_id === 'number' && attSelection.isSelected(r.attendance_id))
          .map((r) => `${r.full_name} (${selectedDate})`)}
        protectionNote="Only saved attendance entries for this date will be removed, returning those days to Unmarked."
        loading={bulkAttDeleting}
      />
    </div>
  );
}
