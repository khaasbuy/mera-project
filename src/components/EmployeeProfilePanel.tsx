import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  Banknote,
  BookOpen,
  CalendarDays,
  Check,
  Clock,
  Download,
  Edit3,
  FileText,
  History,
  IdCard,
  Lock,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Settings,
  ShieldCheck,
  Trash2,
  Unlock,
  User,
  Wallet,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatTime12Hour, monthKeyToLabel, toMonthKey } from '../lib/attendanceMath';
import { formatCurrency } from '../lib/erpMath';
import { getEmploymentStatusClasses } from '../lib/employeeImage';
import { exportEmployeeProfilePDF, exportSalarySlipPDF, type PdfPreviewResult } from '../lib/exports';
import { extractGlobalPayrollSettings, resolveEmployeePolicy } from '../lib/payrollPolicy';
import { EmployeeAvatar } from './EmployeeAvatar';
import { EmployeeDocumentsTab } from './EmployeeDocumentsTab';
import { EmployeeEditProfileModal } from './EmployeeEditProfileModal';
import { EmployeeLedgerPanel } from './EmployeeLedgerPanel';
import { EmployeeLoanTab } from './EmployeeLoanTab';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { Dialog } from './ui/Dialog';
import { TimePicker12Hour } from './ui/TimePicker12Hour';
import type {
  AttendanceRecord,
  CompanySettings,
  Employee,
  EmployeeAdvance,
  LeaveBalanceSummary,
  LeaveCategory,
  LeaveRequest,
  OvertimeRecord,
  SalaryPayment,
  UnifiedHistoryEvent,
} from '../types/erp';

const getCurrentDateISO = () => new Date().toISOString().slice(0, 10);

type ProfileTab =
  | 'overview'
  | 'ledger'
  | 'personal'
  | 'attendance'
  | 'leaves'
  | 'overtime'
  | 'salary'
  | 'loans'
  | 'settings'
  | 'documents'
  | 'history';

interface LinkableUser {
  id: number;
  username: string;
  full_name: string;
  role_name: string;
}

interface EmployeeProfilePanelProps {
  employee: Employee;
  settings: CompanySettings;
  canManageEmployees?: boolean;
  canManageAttendance?: boolean;
  canManageLeaves?: boolean;
  canManageOvertime?: boolean;
  canViewSalaries?: boolean;
  canEditSalaries?: boolean;
  canApproveSalaries?: boolean;
  isSelfService?: boolean;
  onBack?: () => void;
  onEmployeeUpdated?: (updated: Employee) => void;
  onPreviewPdf?: (pdf: PdfPreviewResult) => void;
  onPrintSalarySlip?: (salary: SalaryPayment) => void;
  onToast: (message: string, tone?: 'success' | 'error') => void;
}

const WEEK_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export function EmployeeProfilePanel({
  employee,
  settings,
  canManageEmployees = false,
  canManageAttendance = false,
  canManageLeaves = false,
  canManageOvertime = false,
  canViewSalaries = false,
  canEditSalaries = false,
  canApproveSalaries = false,
  isSelfService = false,
  onBack,
  onEmployeeUpdated,
  onPreviewPdf,
  onPrintSalarySlip,
  onToast,
}: EmployeeProfilePanelProps) {
  const [activeTab, setActiveTab] = useState<ProfileTab>('overview');
  const [currentEmp, setCurrentEmp] = useState<Employee>(employee);
  const [month, setMonth] = useState<string>(toMonthKey());
  const [leaveYear, setLeaveYear] = useState<number>(new Date().getFullYear());
  const [currency] = useState(settings.currency || 'PKR');

  // Loaded data
  const [attendance, setAttendance] = useState<AttendanceRecord[]>([]);
  const [leaves, setLeaves] = useState<LeaveRequest[]>([]);
  const [leaveBalance, setLeaveBalance] = useState<LeaveBalanceSummary | null>(null);
  const [overtime, setOvertime] = useState<OvertimeRecord[]>([]);
  const [salaries, setSalaries] = useState<SalaryPayment[]>([]);
  const [advances, setAdvances] = useState<EmployeeAdvance[]>([]);
  const [historyEvents, setHistoryEvents] = useState<UnifiedHistoryEvent[]>([]);
  const [historyFilter, setHistoryFilter] = useState<string>('all');
  const [linkableUsers, setLinkableUsers] = useState<LinkableUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [docsCount, setDocsCount] = useState<number>(Number(employee.documents_count || 0));

  // Attendance modal state
  const [attModalOpen, setAttModalOpen] = useState(false);
  const [attForm, setAttForm] = useState({
    id: 0,
    attendance_date: getCurrentDateISO(),
    status: 'Present' as AttendanceRecord['status'],
    leave_type: 'None' as AttendanceRecord['leave_type'],
    check_in: '09:00',
    check_out: '17:00',
    override_late_minutes: '',
    override_overtime_minutes: '',
    edit_reason: '',
    notes: '',
  });
  const [attDeleteTarget, setAttDeleteTarget] = useState<AttendanceRecord | null>(null);

  // Leave modal state
  const [leaveModalOpen, setLeaveModalOpen] = useState(false);
  const [leaveForm, setLeaveForm] = useState({
    leave_category: 'Casual' as LeaveCategory,
    start_date: getCurrentDateISO(),
    end_date: getCurrentDateISO(),
    total_days: '1',
    reason: '',
    status: 'Pending' as 'Pending' | 'Approved',
  });
  const [leaveDeleteTarget, setLeaveDeleteTarget] = useState<LeaveRequest | null>(null);

  // Overtime modal state
  const [otModalOpen, setOtModalOpen] = useState(false);
  const [otForm, setOtForm] = useState({
    id: 0,
    ot_date: getCurrentDateISO(),
    day_type: 'Normal' as 'Normal' | 'Holiday',
    ot_hours: '2',
    ot_rate: '',
    status: 'Pending' as 'Pending' | 'Approved',
    notes: '',
  });
  const [otDeleteTarget, setOtDeleteTarget] = useState<OvertimeRecord | null>(null);
  const [syncingOt, setSyncingOt] = useState(false);

  // Advance modal state
  const [advModalOpen, setAdvModalOpen] = useState(false);
  const [advForm, setAdvForm] = useState({
    advance_date: getCurrentDateISO(),
    month_key: toMonthKey(),
    amount: '',
    payment_method: 'Cash',
    reason: '',
  });
  const [advDeleteTarget, setAdvDeleteTarget] = useState<EmployeeAdvance | null>(null);

  // Salary unlock/delete dialogs
  const [unlockTarget, setUnlockTarget] = useState<SalaryPayment | null>(null);
  const [unlockReason, setUnlockReason] = useState('');
  const [salaryDeleteTarget, setSalaryDeleteTarget] = useState<SalaryPayment | null>(null);
  const [generatingSalary, setGeneratingSalary] = useState(false);

  // Settings form state
  const [policyForm, setPolicyForm] = useState({
    monthly_salary: String(employee.monthly_salary ?? 0),
    salary_type: (employee.salary_type || 'Monthly') as Employee['salary_type'],
    linked_user_id: employee.linked_user_id ? String(employee.linked_user_id) : '',
    custom_schedule_enabled: Boolean(employee.custom_schedule_enabled),
    shift_start_time: employee.shift_start_time || '',
    shift_end_time: employee.shift_end_time || '',
    break_duration_minutes: employee.break_duration_minutes !== null && employee.break_duration_minutes !== undefined ? String(employee.break_duration_minutes) : '',
    grace_period_minutes: employee.grace_period_minutes !== null && employee.grace_period_minutes !== undefined ? String(employee.grace_period_minutes) : '',
    standard_working_hours: employee.standard_working_hours !== null && employee.standard_working_hours !== undefined ? String(employee.standard_working_hours) : '',
    custom_policy_enabled: Boolean(employee.custom_policy_enabled),
    weekly_holidays: employee.weekly_holidays || '',
    working_days_per_month: employee.working_days_per_month !== null && employee.working_days_per_month !== undefined ? String(employee.working_days_per_month) : '',
    overtime_divisor: employee.overtime_divisor !== null && employee.overtime_divisor !== undefined ? String(employee.overtime_divisor) : '',
    late_deduction_divisor: employee.late_deduction_divisor !== null && employee.late_deduction_divisor !== undefined ? String(employee.late_deduction_divisor) : '',
    paid_leave_deducts_salary: employee.paid_leave_deducts_salary !== null && employee.paid_leave_deducts_salary !== undefined ? String(employee.paid_leave_deducts_salary) : '',
    unpaid_leave_deducts_daily: employee.unpaid_leave_deducts_daily !== null && employee.unpaid_leave_deducts_daily !== undefined ? String(employee.unpaid_leave_deducts_daily) : '',
    late_deduction_mode: employee.late_deduction_mode || '',
    late_rate_per_minute: employee.late_rate_per_minute !== null && employee.late_rate_per_minute !== undefined ? String(employee.late_rate_per_minute) : '',
    late_rate_per_hour: employee.late_rate_per_hour !== null && employee.late_rate_per_hour !== undefined ? String(employee.late_rate_per_hour) : '',
    repeated_late_count: employee.repeated_late_count !== null && employee.repeated_late_count !== undefined ? String(employee.repeated_late_count) : '',
    repeated_late_penalty_days: employee.repeated_late_penalty_days !== null && employee.repeated_late_penalty_days !== undefined ? String(employee.repeated_late_penalty_days) : '',
    overtime_normal_multiplier: employee.overtime_normal_multiplier !== null && employee.overtime_normal_multiplier !== undefined ? String(employee.overtime_normal_multiplier) : '',
    overtime_holiday_multiplier: employee.overtime_holiday_multiplier !== null && employee.overtime_holiday_multiplier !== undefined ? String(employee.overtime_holiday_multiplier) : '',
    overtime_normal_rate: employee.overtime_normal_rate !== null && employee.overtime_normal_rate !== undefined ? String(employee.overtime_normal_rate) : '',
    overtime_holiday_rate: employee.overtime_holiday_rate !== null && employee.overtime_holiday_rate !== undefined ? String(employee.overtime_holiday_rate) : '',
    casual_leave_quota: employee.casual_leave_quota !== null && employee.casual_leave_quota !== undefined ? String(employee.casual_leave_quota) : '',
    sick_leave_quota: employee.sick_leave_quota !== null && employee.sick_leave_quota !== undefined ? String(employee.sick_leave_quota) : '',
    annual_leave_quota: employee.annual_leave_quota !== null && employee.annual_leave_quota !== undefined ? String(employee.annual_leave_quota) : '',
    half_day_deduction_factor: employee.half_day_deduction_factor !== null && employee.half_day_deduction_factor !== undefined ? String(employee.half_day_deduction_factor) : '',
    default_bonus: employee.default_bonus !== null && employee.default_bonus !== undefined ? String(employee.default_bonus) : '',
    default_other_deduction: employee.default_other_deduction !== null && employee.default_other_deduction !== undefined ? String(employee.default_other_deduction) : '',
  });
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [editingPolicy, setEditingPolicy] = useState(false);

  const globals = useMemo(
    () => extractGlobalPayrollSettings(settings as unknown as Record<string, string | undefined>),
    [settings]
  );
  const resolvedPolicy = useMemo(() => resolveEmployeePolicy(currentEmp, globals), [currentEmp, globals]);

  const syncPolicyFormFromEmp = useCallback((emp: Employee) => {
    setPolicyForm({
      monthly_salary: String(emp.monthly_salary ?? 0),
      salary_type: (emp.salary_type || 'Monthly') as Employee['salary_type'],
      linked_user_id: emp.linked_user_id ? String(emp.linked_user_id) : '',
      custom_schedule_enabled: Boolean(emp.custom_schedule_enabled),
      shift_start_time: emp.shift_start_time || '',
      shift_end_time: emp.shift_end_time || '',
      break_duration_minutes: emp.break_duration_minutes !== null && emp.break_duration_minutes !== undefined ? String(emp.break_duration_minutes) : '',
      grace_period_minutes: emp.grace_period_minutes !== null && emp.grace_period_minutes !== undefined ? String(emp.grace_period_minutes) : '',
      standard_working_hours: emp.standard_working_hours !== null && emp.standard_working_hours !== undefined ? String(emp.standard_working_hours) : '',
      custom_policy_enabled: Boolean(emp.custom_policy_enabled),
      weekly_holidays: emp.weekly_holidays || '',
      working_days_per_month: emp.working_days_per_month !== null && emp.working_days_per_month !== undefined ? String(emp.working_days_per_month) : '',
      overtime_divisor: emp.overtime_divisor !== null && emp.overtime_divisor !== undefined ? String(emp.overtime_divisor) : '',
      late_deduction_divisor: emp.late_deduction_divisor !== null && emp.late_deduction_divisor !== undefined ? String(emp.late_deduction_divisor) : '',
      paid_leave_deducts_salary: emp.paid_leave_deducts_salary !== null && emp.paid_leave_deducts_salary !== undefined ? String(emp.paid_leave_deducts_salary) : '',
      unpaid_leave_deducts_daily: emp.unpaid_leave_deducts_daily !== null && emp.unpaid_leave_deducts_daily !== undefined ? String(emp.unpaid_leave_deducts_daily) : '',
      late_deduction_mode: emp.late_deduction_mode || '',
      late_rate_per_minute: emp.late_rate_per_minute !== null && emp.late_rate_per_minute !== undefined ? String(emp.late_rate_per_minute) : '',
      late_rate_per_hour: emp.late_rate_per_hour !== null && emp.late_rate_per_hour !== undefined ? String(emp.late_rate_per_hour) : '',
      repeated_late_count: emp.repeated_late_count !== null && emp.repeated_late_count !== undefined ? String(emp.repeated_late_count) : '',
      repeated_late_penalty_days: emp.repeated_late_penalty_days !== null && emp.repeated_late_penalty_days !== undefined ? String(emp.repeated_late_penalty_days) : '',
      overtime_normal_multiplier: emp.overtime_normal_multiplier !== null && emp.overtime_normal_multiplier !== undefined ? String(emp.overtime_normal_multiplier) : '',
      overtime_holiday_multiplier: emp.overtime_holiday_multiplier !== null && emp.overtime_holiday_multiplier !== undefined ? String(emp.overtime_holiday_multiplier) : '',
      overtime_normal_rate: emp.overtime_normal_rate !== null && emp.overtime_normal_rate !== undefined ? String(emp.overtime_normal_rate) : '',
      overtime_holiday_rate: emp.overtime_holiday_rate !== null && emp.overtime_holiday_rate !== undefined ? String(emp.overtime_holiday_rate) : '',
      casual_leave_quota: emp.casual_leave_quota !== null && emp.casual_leave_quota !== undefined ? String(emp.casual_leave_quota) : '',
      sick_leave_quota: emp.sick_leave_quota !== null && emp.sick_leave_quota !== undefined ? String(emp.sick_leave_quota) : '',
      annual_leave_quota: emp.annual_leave_quota !== null && emp.annual_leave_quota !== undefined ? String(emp.annual_leave_quota) : '',
      half_day_deduction_factor: emp.half_day_deduction_factor !== null && emp.half_day_deduction_factor !== undefined ? String(emp.half_day_deduction_factor) : '',
      default_bonus: emp.default_bonus !== null && emp.default_bonus !== undefined ? String(emp.default_bonus) : '',
      default_other_deduction: emp.default_other_deduction !== null && emp.default_other_deduction !== undefined ? String(emp.default_other_deduction) : '',
    });
  }, []);

  useEffect(() => {
    setCurrentEmp(employee);
    setDocsCount(Number(employee.documents_count || 0));
    syncPolicyFormFromEmp(employee);
  }, [employee, syncPolicyFormFromEmp]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      if (isSelfService) {
        const res = await apiFetch<{
          employee: Employee;
          attendance: AttendanceRecord[];
          leaves: LeaveRequest[];
          overtime: OvertimeRecord[];
          salaries: SalaryPayment[];
          advances: EmployeeAdvance[];
          leave_balances: LeaveBalanceSummary;
        }>('/api/me/employee');
        setCurrentEmp(res.employee);
        setAttendance(res.attendance || []);
        setLeaves(res.leaves || []);
        setOvertime(res.overtime || []);
        setSalaries(res.salaries || []);
        setAdvances(res.advances || []);
        setLeaveBalance(res.leave_balances || null);
        return;
      }

      const [histRes, leaveRes, balRes, otRes, advRes, unifiedRes] = await Promise.all([
        apiFetch<{ employee: Employee; salaries: SalaryPayment[]; attendance: AttendanceRecord[] }>(
          `/api/employees/${employee.id}/history?month=${encodeURIComponent(month)}`
        ),
        apiFetch<{ leaves: LeaveRequest[] }>(`/api/leaves?employee_id=${employee.id}&year=${leaveYear}`),
        apiFetch<{ balances: LeaveBalanceSummary }>(`/api/employees/${employee.id}/leave-balances?year=${leaveYear}`),
        apiFetch<{ records: OvertimeRecord[] }>(`/api/overtime?employee_id=${employee.id}&month=${encodeURIComponent(month)}`),
        apiFetch<{ advances: EmployeeAdvance[] }>(`/api/advances?employee_id=${employee.id}`),
        apiFetch<{ events: UnifiedHistoryEvent[] }>(`/api/employees/${employee.id}/unified-history`),
      ]);
      if (histRes.employee) {
        setCurrentEmp(histRes.employee);
        setDocsCount(Number(histRes.employee.documents_count ?? 0));
        syncPolicyFormFromEmp(histRes.employee);
      }
      setAttendance(histRes.attendance || []);
      setSalaries(histRes.salaries || []);
      setLeaves(leaveRes.leaves || []);
      setLeaveBalance(balRes.balances || null);
      setOvertime(otRes.records || []);
      setAdvances(advRes.advances || []);
      setHistoryEvents(unifiedRes.events || []);

      if (canManageEmployees) {
        apiFetch<{ users: LinkableUser[] }>('/api/hr/users-linkable')
          .then((r) => setLinkableUsers(r.users || []))
          .catch(() => {});
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load employee profile', 'error');
    } finally {
      setLoading(false);
    }
  }, [canManageEmployees, employee.id, isSelfService, leaveYear, month, onToast, syncPolicyFormFromEmp]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const salaryRateBreakdown = useMemo(() => {
    const base = Number(currentEmp.monthly_salary || 0);
    const wd = resolvedPolicy.workingDays || 26;
    const hrs = resolvedPolicy.standardHours || 8;
    const sType = currentEmp.salary_type || 'Monthly';
    if (sType === 'Daily') {
      return { monthly: base * wd, daily: base, hourly: hrs > 0 ? base / hrs : 0 };
    }
    if (sType === 'Hourly') {
      return { monthly: base * hrs * wd, daily: base * hrs, hourly: base };
    }
    const daily = wd > 0 ? base / wd : 0;
    return { monthly: base, daily, hourly: hrs > 0 ? daily / hrs : 0 };
  }, [currentEmp.monthly_salary, currentEmp.salary_type, resolvedPolicy.standardHours, resolvedPolicy.workingDays]);

  const attSummary = useMemo(() => {
    let present = 0;
    let absent = 0;
    let half = 0;
    let leave = 0;
    let lateMins = 0;
    let lateDays = 0;
    let otMins = 0;
    for (const r of attendance) {
      if (r.status === 'Present') present += 1;
      else if (r.status === 'Absent') absent += 1;
      else if (r.status === 'Half Day') half += 1;
      else if (r.status === 'Leave') leave += 1;
      const lm = Number(r.late_minutes || 0);
      if (lm > 0) {
        lateMins += lm;
        lateDays += 1;
      }
      otMins += Number(r.overtime_minutes || 0);
    }
    return { present, absent, half, leave, lateMins, lateDays, otHours: Math.round((otMins / 60) * 100) / 100 };
  }, [attendance]);

  const otTotals = useMemo(() => {
    let normalHours = 0;
    let normalAmt = 0;
    let holidayHours = 0;
    let holidayAmt = 0;
    let approvedAmt = 0;
    let pendingCount = 0;
    for (const r of overtime) {
      if (r.day_type === 'Holiday') {
        holidayHours += Number(r.ot_hours || 0);
        holidayAmt += Number(r.ot_amount || 0);
      } else {
        normalHours += Number(r.ot_hours || 0);
        normalAmt += Number(r.ot_amount || 0);
      }
      if (r.status === 'Approved') approvedAmt += Number(r.ot_amount || 0);
      if (r.status === 'Pending') pendingCount += 1;
    }
    return { normalHours, normalAmt, holidayHours, holidayAmt, approvedAmt, pendingCount };
  }, [overtime]);

  const filteredHistory = useMemo(() => {
    if (historyFilter === 'all') return historyEvents;
    return historyEvents.filter((ev) => ev.category === historyFilter);
  }, [historyEvents, historyFilter]);

  const todayRec = useMemo(
    () => attendance.find((a) => a.attendance_date === getCurrentDateISO()),
    [attendance]
  );

  // Handlers
  async function handleSaveAttendance(e: FormEvent) {
    e.preventDefault();
    try {
      const payload = {
        employee_id: currentEmp.id,
        attendance_date: attForm.attendance_date,
        status: attForm.status,
        leave_type: attForm.status === 'Leave' ? attForm.leave_type : 'None',
        check_in: attForm.check_in,
        check_out: attForm.check_out,
        override_late_minutes: attForm.override_late_minutes !== '' ? Number(attForm.override_late_minutes) : null,
        override_overtime_minutes: attForm.override_overtime_minutes !== '' ? Number(attForm.override_overtime_minutes) : null,
        manual_edit: true,
        edit_reason: attForm.edit_reason,
        notes: attForm.notes,
      };
      if (attForm.id) {
        await apiFetch(`/api/attendance/${attForm.id}`, { method: 'PUT', body: JSON.stringify(payload) });
        onToast('Attendance updated.', 'success');
      } else {
        await apiFetch('/api/attendance', { method: 'POST', body: JSON.stringify(payload) });
        onToast('Attendance saved.', 'success');
      }
      setAttModalOpen(false);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save attendance', 'error');
    }
  }

  async function handleDeleteAttendance() {
    if (!attDeleteTarget) return;
    try {
      await apiFetch(`/api/attendance/${attDeleteTarget.id}`, { method: 'DELETE' });
      onToast('Attendance deleted.', 'success');
      setAttDeleteTarget(null);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete attendance', 'error');
    }
  }

  async function handleSubmitLeave(e: FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/api/leaves', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: currentEmp.id,
          leave_category: leaveForm.leave_category,
          start_date: leaveForm.start_date,
          end_date: leaveForm.end_date,
          total_days: Number(leaveForm.total_days) || undefined,
          reason: leaveForm.reason,
          status: canManageLeaves ? leaveForm.status : 'Pending',
        }),
      });
      onToast('Leave request submitted.', 'success');
      setLeaveModalOpen(false);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to submit leave request', 'error');
    }
  }

  async function handleLeaveStatus(id: number, status: 'Approved' | 'Rejected') {
    try {
      await apiFetch(`/api/leaves/${id}/status`, {
        method: 'PUT',
        body: JSON.stringify({ status }),
      });
      onToast(`Leave ${status.toLowerCase()}.`, 'success');
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update leave', 'error');
    }
  }

  async function handleDeleteLeave() {
    if (!leaveDeleteTarget) return;
    try {
      await apiFetch(`/api/leaves/${leaveDeleteTarget.id}`, { method: 'DELETE' });
      onToast('Leave request deleted.', 'success');
      setLeaveDeleteTarget(null);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete leave', 'error');
    }
  }

  async function handleSyncOvertime() {
    setSyncingOt(true);
    try {
      const res = await apiFetch<{ synced: number }>('/api/overtime/sync', {
        method: 'POST',
        body: JSON.stringify({ month_key: month, employee_id: currentEmp.id }),
      });
      onToast(`Synced ${res.synced} overtime record(s) from attendance.`, 'success');
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to sync overtime', 'error');
    } finally {
      setSyncingOt(false);
    }
  }

  async function handleSaveOvertime(e: FormEvent) {
    e.preventDefault();
    try {
      const payload = {
        employee_id: currentEmp.id,
        ot_date: otForm.ot_date,
        day_type: otForm.day_type,
        ot_hours: Number(otForm.ot_hours),
        ot_rate: otForm.ot_rate !== '' ? Number(otForm.ot_rate) : null,
        status: canManageOvertime ? otForm.status : 'Pending',
        notes: otForm.notes,
      };
      if (otForm.id) {
        await apiFetch(`/api/overtime/${otForm.id}`, { method: 'PUT', body: JSON.stringify(payload) });
        onToast('Overtime updated.', 'success');
      } else {
        await apiFetch('/api/overtime', { method: 'POST', body: JSON.stringify(payload) });
        onToast('Overtime added.', 'success');
      }
      setOtModalOpen(false);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save overtime', 'error');
    }
  }

  async function handleOtStatus(id: number, status: 'Approved' | 'Rejected') {
    try {
      await apiFetch(`/api/overtime/${id}/status`, {
        method: 'PUT',
        body: JSON.stringify({ status }),
      });
      onToast(`Overtime ${status.toLowerCase()}.`, 'success');
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update overtime', 'error');
    }
  }

  async function handleDeleteOvertime() {
    if (!otDeleteTarget) return;
    try {
      await apiFetch(`/api/overtime/${otDeleteTarget.id}`, { method: 'DELETE' });
      onToast('Overtime record deleted.', 'success');
      setOtDeleteTarget(null);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete overtime', 'error');
    }
  }

  async function handleSaveAdvance(e: FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/api/advances', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: currentEmp.id,
          advance_date: advForm.advance_date,
          month_key: advForm.month_key || advForm.advance_date.slice(0, 7),
          amount: Number(advForm.amount),
          payment_method: advForm.payment_method,
          status: 'Approved',
          reason: advForm.reason,
        }),
      });
      onToast('Salary advance recorded.', 'success');
      setAdvModalOpen(false);
      setAdvForm({ advance_date: getCurrentDateISO(), month_key: month, amount: '', payment_method: 'Cash', reason: '' });
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to record advance', 'error');
    }
  }

  async function handleDeleteAdvance() {
    if (!advDeleteTarget) return;
    try {
      await apiFetch(`/api/advances/${advDeleteTarget.id}`, { method: 'DELETE' });
      onToast('Advance deleted.', 'success');
      setAdvDeleteTarget(null);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete advance', 'error');
    }
  }

  async function handleGenerateSalaryForMonth() {
    setGeneratingSalary(true);
    try {
      const res = await apiFetch<{ created: number; skipped: number }>('/api/payroll/generate-bulk', {
        method: 'POST',
        body: JSON.stringify({
          month_key: month,
          employee_ids: [currentEmp.id],
          payment_date: getCurrentDateISO(),
          payment_method: 'Bank Transfer',
          auto_mark_unpaid: true,
        }),
      });
      if (res.created > 0) {
        onToast(`Salary generated for ${monthKeyToLabel(month)}.`, 'success');
      } else {
        onToast(`Salary for ${monthKeyToLabel(month)} already exists or was skipped.`, 'error');
      }
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to generate salary', 'error');
    } finally {
      setGeneratingSalary(false);
    }
  }

  async function handleSalaryAction(id: number, action: 'approve' | 'finalize' | 'lock') {
    try {
      await apiFetch(`/api/salaries/${id}/${action}`, { method: 'POST', body: JSON.stringify({}) });
      onToast(`Salary ${action === 'finalize' ? 'finalized and locked' : `${action}d`}.`, 'success');
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : `Failed to ${action} salary`, 'error');
    }
  }

  async function handleUnlockSalary(e: FormEvent) {
    e.preventDefault();
    if (!unlockTarget) return;
    try {
      await apiFetch(`/api/salaries/${unlockTarget.id}/unlock`, {
        method: 'POST',
        body: JSON.stringify({ reason: unlockReason }),
      });
      onToast('Salary unlocked.', 'success');
      setUnlockTarget(null);
      setUnlockReason('');
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to unlock salary', 'error');
    }
  }

  async function handleDeleteSalary() {
    if (!salaryDeleteTarget) return;
    try {
      await apiFetch(`/api/salaries/${salaryDeleteTarget.id}`, { method: 'DELETE' });
      onToast('Salary record deleted.', 'success');
      setSalaryDeleteTarget(null);
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete salary', 'error');
    }
  }

  async function handleSavePolicySettings(e: FormEvent) {
    e.preventDefault();
    setSavingPolicy(true);
    try {
      const optNum = (v: string) => (v.trim() === '' ? null : Number(v));
      const res = await apiFetch<{ employee: Employee }>(`/api/employees/${currentEmp.id}/settings`, {
        method: 'PUT',
        body: JSON.stringify({
          monthly_salary: Number(policyForm.monthly_salary) || 0,
          salary_type: policyForm.salary_type,
          linked_user_id: optNum(policyForm.linked_user_id),
          custom_schedule_enabled: policyForm.custom_schedule_enabled ? 1 : 0,
          shift_start_time: policyForm.shift_start_time,
          shift_end_time: policyForm.shift_end_time,
          break_duration_minutes: optNum(policyForm.break_duration_minutes),
          grace_period_minutes: optNum(policyForm.grace_period_minutes),
          standard_working_hours: optNum(policyForm.standard_working_hours),
          custom_policy_enabled: policyForm.custom_policy_enabled ? 1 : 0,
          weekly_holidays: policyForm.weekly_holidays.trim() ? policyForm.weekly_holidays.trim() : null,
          working_days_per_month: optNum(policyForm.working_days_per_month),
          overtime_divisor: optNum(policyForm.overtime_divisor),
          late_deduction_divisor: optNum(policyForm.late_deduction_divisor),
          paid_leave_deducts_salary: optNum(policyForm.paid_leave_deducts_salary),
          unpaid_leave_deducts_daily: optNum(policyForm.unpaid_leave_deducts_daily),
          late_deduction_mode: policyForm.late_deduction_mode ? policyForm.late_deduction_mode : null,
          late_rate_per_minute: optNum(policyForm.late_rate_per_minute),
          late_rate_per_hour: optNum(policyForm.late_rate_per_hour),
          repeated_late_count: optNum(policyForm.repeated_late_count),
          repeated_late_penalty_days: optNum(policyForm.repeated_late_penalty_days),
          overtime_normal_multiplier: optNum(policyForm.overtime_normal_multiplier),
          overtime_holiday_multiplier: optNum(policyForm.overtime_holiday_multiplier),
          overtime_normal_rate: optNum(policyForm.overtime_normal_rate),
          overtime_holiday_rate: optNum(policyForm.overtime_holiday_rate),
          casual_leave_quota: optNum(policyForm.casual_leave_quota),
          sick_leave_quota: optNum(policyForm.sick_leave_quota),
          annual_leave_quota: optNum(policyForm.annual_leave_quota),
          half_day_deduction_factor: optNum(policyForm.half_day_deduction_factor),
          default_bonus: optNum(policyForm.default_bonus),
          default_other_deduction: optNum(policyForm.default_other_deduction),
        }),
      });
      setCurrentEmp(res.employee);
      syncPolicyFormFromEmp(res.employee);
      onEmployeeUpdated?.(res.employee);
      setEditingPolicy(false);
      onToast('Employee settings saved successfully.', 'success');
      await loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save employee settings', 'error');
    } finally {
      setSavingPolicy(false);
    }
  }

  function handleDownloadSlip(sal: SalaryPayment) {
    const enriched: SalaryPayment = {
      ...sal,
      employee_name: sal.employee_name || currentEmp.full_name,
      employee_code: sal.employee_code || currentEmp.employee_code,
      employee_photo_data_url: sal.employee_photo_data_url || currentEmp.photo_data_url || '',
      designation: sal.designation || currentEmp.designation,
      department: sal.department || currentEmp.department,
    };
    if (onPreviewPdf) {
      const pdf = exportSalarySlipPDF(enriched, settings, 'preview');
      if (pdf) onPreviewPdf(pdf);
    } else {
      exportSalarySlipPDF(enriched, settings, 'download');
    }
  }

  function handleDownloadProfilePdf() {
    const showSal = canViewSalaries || isSelfService;
    if (onPreviewPdf) {
      const pdf = exportEmployeeProfilePDF(currentEmp, salaries, settings, showSal, 'preview');
      if (pdf) onPreviewPdf(pdf);
    } else {
      exportEmployeeProfilePDF(currentEmp, salaries, settings, showSal, 'download');
    }
  }

  const displayStatus = currentEmp.employment_status || (currentEmp.is_active === 0 ? 'Inactive' : 'Active');

  const tabs: Array<{ id: ProfileTab; label: string; icon: typeof User }> = [
    { id: 'overview', label: 'Overview', icon: User },
    { id: 'ledger', label: 'Ledger / Hisab', icon: BookOpen },
    { id: 'personal', label: 'Personal Information', icon: IdCard },
    { id: 'attendance', label: 'Attendance', icon: Clock },
    { id: 'leaves', label: 'Leaves', icon: CalendarDays },
    { id: 'overtime', label: 'Overtime', icon: RefreshCw },
    { id: 'salary', label: 'Salary', icon: Wallet },
    { id: 'loans', label: 'Loan & Advance', icon: Banknote },
    ...(!isSelfService || canManageEmployees ? [{ id: 'settings' as ProfileTab, label: 'Settings', icon: Settings }] : []),
    ...(canManageEmployees || isSelfService ? [{ id: 'documents' as ProfileTab, label: `Documents${docsCount ? ` (${docsCount})` : ''}`, icon: FileText }] : []),
    ...(!isSelfService ? [{ id: 'history' as ProfileTab, label: 'History', icon: History }] : []),
  ];

  const selectedHolidays = new Set(
    String(policyForm.weekly_holidays || '')
      .split(',')
      .map((d) => d.trim())
      .filter(Boolean)
  );
  const toggleEmpHoliday = (day: string) => {
    const next = new Set(selectedHolidays);
    if (next.has(day)) next.delete(day);
    else next.add(day);
    setPolicyForm({
      ...policyForm,
      weekly_holidays: WEEK_DAYS.filter((d) => next.has(d)).join(','),
    });
  };

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="p-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer shrink-0"
              aria-label="Back to Employees"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}
          <div className="relative shrink-0">
            <EmployeeAvatar
              name={currentEmp.full_name}
              photoDataUrl={currentEmp.photo_data_url}
              size="xl"
            />
            {canManageEmployees && (
              <button
                type="button"
                onClick={() => setEditProfileOpen(true)}
                title="Change profile picture or edit profile"
                className="absolute -bottom-1 -right-1 h-8 w-8 rounded-full bg-[#1B365D] text-white border-2 border-white flex items-center justify-center hover:bg-[#142a49] shadow-sm cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[21px] font-bold text-[#1E293B]">{currentEmp.full_name}</h2>
              <span className="font-mono text-[12px] px-2 py-0.5 rounded bg-blue-50 text-[#1D4ED8] border border-blue-200">
                {currentEmp.employee_code}
              </span>
              <span className={`text-[11.5px] font-semibold px-2.5 py-0.5 rounded border ${getEmploymentStatusClasses(displayStatus)}`}>
                {displayStatus}
              </span>
            </div>
            <p className="text-[13.5px] text-slate-600 font-medium mt-0.5">
              {[currentEmp.designation, currentEmp.department].filter(Boolean).join(' · ') || 'No department assigned'}
            </p>
            <p className="text-[12.5px] text-slate-500 mt-0.5">
              {[
                currentEmp.phone,
                currentEmp.email,
                currentEmp.joining_date ? `Joined ${currentEmp.joining_date}` : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canManageEmployees && (
            <button
              type="button"
              onClick={() => setEditProfileOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#1B365D] hover:bg-[#142a49] text-white rounded-lg text-[13px] font-semibold cursor-pointer shadow-sm"
            >
              <Edit3 className="w-3.5 h-3.5" />
              Edit Profile
            </button>
          )}
          <button
            type="button"
            onClick={handleDownloadProfilePdf}
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 rounded-lg text-[13px] font-medium text-slate-700 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Profile PDF
          </button>
          <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5">
            <span className="text-[12px] text-slate-500">Month</span>
            <input
              type="month"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
              className="bg-transparent text-[13px] font-mono text-slate-800 focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 rounded-lg text-[13px] font-medium text-slate-700 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* 9-Tab Navigation */}
      <div className="flex items-center gap-1 border-b border-slate-200 overflow-x-auto bg-white px-2 rounded-t-xl">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 text-[13px] font-medium border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                active ? 'border-[#1D4ED8] text-[#1D4ED8]' : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: OVERVIEW */}
      {activeTab === 'overview' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-[12px] text-slate-500">Monthly Equivalent</div>
              <div className="text-[18px] font-bold text-[#172554] font-mono mt-1">
                {canViewSalaries || isSelfService ? formatCurrency(salaryRateBreakdown.monthly, currency) : 'Restricted'}
              </div>
              <div className="text-[11.5px] text-slate-500 mt-1">Type: {currentEmp.salary_type || 'Monthly'}</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-[12px] text-slate-500">Daily / Hourly Rate</div>
              <div className="text-[15px] font-bold text-slate-900 font-mono mt-1">
                {canViewSalaries || isSelfService
                  ? `${formatCurrency(salaryRateBreakdown.daily, currency)} / ${formatCurrency(salaryRateBreakdown.hourly, currency)}`
                  : 'Restricted'}
              </div>
              <div className="text-[11.5px] text-slate-500 mt-1">
                {resolvedPolicy.workingDays} days/mo · {resolvedPolicy.standardHours}h/day
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-[12px] text-slate-500">Today&apos;s Status</div>
              <div className="text-[18px] font-bold text-[#1D4ED8] mt-1">{todayRec?.status || 'Not Marked'}</div>
              <div className="text-[11.5px] text-slate-500 mt-1">
                {todayRec?.check_in ? `In: ${formatTime12Hour(todayRec.check_in)}` : 'No check-in yet'}
                {todayRec?.check_out ? ` · Out: ${formatTime12Hour(todayRec.check_out)}` : ''}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-[12px] text-slate-500">Shift &amp; Weekly Off</div>
              <div className="text-[15px] font-bold text-slate-900 font-mono mt-1">
                {formatTime12Hour(resolvedPolicy.officeStart)} – {formatTime12Hour(resolvedPolicy.officeEnd)}
              </div>
              <div className="text-[11.5px] text-slate-500 mt-1">
                Off: {resolvedPolicy.weeklyHolidayList.join(', ') || 'None'} · Grace {resolvedPolicy.graceMinutes}m
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <h3 className="text-[14.5px] font-semibold text-slate-900">
                {monthKeyToLabel(month)} Summary
              </h3>
              <div className="grid grid-cols-3 gap-3 text-[13px]">
                <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200">
                  <div className="text-emerald-700 text-[11.5px]">Present</div>
                  <div className="font-mono font-bold text-[18px] text-emerald-900">{attSummary.present}</div>
                </div>
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200">
                  <div className="text-rose-700 text-[11.5px]">Absent</div>
                  <div className="font-mono font-bold text-[18px] text-rose-900">{attSummary.absent}</div>
                </div>
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-200">
                  <div className="text-amber-700 text-[11.5px]">Late Days / Min</div>
                  <div className="font-mono font-bold text-[16px] text-amber-900">
                    {attSummary.lateDays} ({attSummary.lateMins}m)
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-blue-50 border border-blue-200">
                  <div className="text-blue-700 text-[11.5px]">Half Days</div>
                  <div className="font-mono font-bold text-[18px] text-blue-900">{attSummary.half}</div>
                </div>
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                  <div className="text-slate-600 text-[11.5px]">Leaves Taken</div>
                  <div className="font-mono font-bold text-[18px] text-slate-900">{attSummary.leave}</div>
                </div>
                <div className="p-3 rounded-lg bg-indigo-50 border border-indigo-200">
                  <div className="text-indigo-700 text-[11.5px]">OT Hours</div>
                  <div className="font-mono font-bold text-[18px] text-indigo-900">{attSummary.otHours}h</div>
                </div>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <h3 className="text-[14.5px] font-semibold text-slate-900">Annual Leave Balances ({leaveYear})</h3>
              {leaveBalance ? (
                <div className="space-y-3">
                  {([
                    ['Casual Leave', leaveBalance.casual, 'bg-blue-600'],
                    ['Sick Leave', leaveBalance.sick, 'bg-emerald-600'],
                    ['Annual Leave', leaveBalance.annual, 'bg-indigo-600'],
                  ] as const).map(([label, item, barColor]) => {
                    const pct = item.quota > 0 ? Math.min(100, Math.round((item.used / item.quota) * 100)) : 0;
                    return (
                      <div key={label}>
                        <div className="flex justify-between text-[12.5px] mb-1">
                          <span className="font-medium text-slate-700">{label}</span>
                          <span className="font-mono text-slate-600">
                            {item.used} used · <strong className="text-slate-900">{item.remaining} left</strong> / {item.quota}
                          </span>
                        </div>
                        <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                          <div className={`h-full ${barColor}`} style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                  <div className="pt-2 border-t border-slate-100 flex flex-wrap gap-4 text-[12px] text-slate-600">
                    <span>Paid Total: <strong className="text-slate-900">{leaveBalance.paid_total}</strong></span>
                    <span>Unpaid Total: <strong className="text-rose-700">{leaveBalance.unpaid_total}</strong></span>
                    <span>Half-Days: <strong className="text-slate-900">{leaveBalance.half_day_total}</strong></span>
                    <span>Pending Requests: <strong className="text-amber-700">{leaveBalance.pending_count}</strong></span>
                  </div>
                </div>
              ) : (
                <p className="text-[13px] text-slate-500">No leave balance data available.</p>
              )}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap gap-2">
            {canManageAttendance && (
              <button
                type="button"
                onClick={() => {
                  setAttForm({
                    id: 0,
                    attendance_date: getCurrentDateISO(),
                    status: 'Present',
                    leave_type: 'None',
                    check_in: resolvedPolicy.officeStart,
                    check_out: resolvedPolicy.officeEnd,
                    override_late_minutes: '',
                    override_overtime_minutes: '',
                    edit_reason: '',
                    notes: '',
                  });
                  setAttModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-medium cursor-pointer"
              >
                <Plus className="w-4 h-4" /> Mark Attendance
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setLeaveForm({
                  leave_category: 'Casual',
                  start_date: getCurrentDateISO(),
                  end_date: getCurrentDateISO(),
                  total_days: '1',
                  reason: '',
                  status: canManageLeaves ? 'Approved' : 'Pending',
                });
                setLeaveModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[13px] font-medium cursor-pointer"
            >
              <CalendarDays className="w-4 h-4" /> Add Leave Request
            </button>
            {canEditSalaries && (
              <button
                type="button"
                onClick={() => void handleGenerateSalaryForMonth()}
                disabled={generatingSalary}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-[13px] font-medium cursor-pointer"
              >
                <Wallet className="w-4 h-4" /> Generate {monthKeyToLabel(month)} Salary
              </button>
            )}
          </div>
        </div>
      )}

      {/* TAB: LEDGER / HISAB */}
      {activeTab === 'ledger' && (
        <EmployeeLedgerPanel
          employee={currentEmp}
          settings={settings}
          canEdit={!isSelfService && (canEditSalaries || canManageEmployees || canManageAttendance)}
          onToast={onToast}
        />
      )}

      {/* TAB 2: PERSONAL INFORMATION */}
      {activeTab === 'personal' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3.5">
            <div>
              <h3 className="text-[15px] font-semibold text-slate-900">Personal Information</h3>
              <p className="text-[12.5px] text-slate-500">
                {currentEmp.pii_restricted
                  ? 'Sensitive personal fields are hidden based on your access permissions.'
                  : 'Complete employee identity, contact, and employment details.'}
              </p>
            </div>
            {canManageEmployees && (
              <button
                type="button"
                onClick={() => setEditProfileOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[#1B365D] hover:bg-[#142a49] text-white rounded-lg text-[12.5px] font-semibold cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5" />
                Edit Profile
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {[
              { label: 'Full Name', value: currentEmp.full_name },
              { label: 'Employee ID', value: currentEmp.employee_code, mono: true },
              { label: "Father's Name", value: currentEmp.pii_restricted ? 'Restricted' : currentEmp.father_name || '—' },
              { label: 'Phone Number', value: currentEmp.phone || '—' },
              { label: 'Email Address', value: currentEmp.pii_restricted ? 'Restricted' : currentEmp.email || '—' },
              { label: 'CNIC Number', value: currentEmp.pii_restricted ? 'Restricted' : currentEmp.cnic || '—', mono: true },
              { label: 'Date of Birth', value: currentEmp.pii_restricted ? 'Restricted' : currentEmp.date_of_birth || '—' },
              { label: 'Joining Date', value: currentEmp.joining_date || '—' },
              { label: 'Designation', value: currentEmp.designation || '—' },
              { label: 'Department', value: currentEmp.department || '—' },
              {
                label: 'Basic Salary',
                value:
                  canViewSalaries || isSelfService
                    ? `${formatCurrency(Number(currentEmp.monthly_salary || 0), currency)} (${currentEmp.salary_type || 'Monthly'})`
                    : 'Restricted',
                mono: true,
              },
              { label: 'Employment Status', value: displayStatus },
              { label: 'Emergency Contact', value: currentEmp.pii_restricted ? 'Restricted' : currentEmp.emergency_contact || '—' },
              { label: 'Home Address', value: currentEmp.pii_restricted ? 'Restricted' : currentEmp.address || '—', span: 2 },
            ].map((item) => (
              <div
                key={item.label}
                className={`rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 ${item.span === 2 ? 'sm:col-span-2' : ''}`}
              >
                <div className="text-[11.5px] font-medium text-slate-500">{item.label}</div>
                <div className={`text-[13.5px] font-semibold text-slate-900 mt-1 break-words ${item.mono ? 'font-mono' : ''}`}>
                  {item.value}
                </div>
              </div>
            ))}
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
            <div className="text-[11.5px] font-medium text-slate-500">Additional Notes</div>
            <div className="text-[13.5px] text-slate-800 mt-1 whitespace-pre-wrap">
              {currentEmp.notes || 'No additional notes recorded.'}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: ATTENDANCE */}
      {activeTab === 'attendance' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[15px] font-semibold text-slate-900">Attendance — {monthKeyToLabel(month)}</h3>
              <p className="text-[12px] text-slate-500">
                Late minutes: {attSummary.lateMins}m ({attSummary.lateDays} day(s)) · Overtime: {attSummary.otHours}h
              </p>
            </div>
            {canManageAttendance && (
              <button
                type="button"
                onClick={() => {
                  setAttForm({
                    id: 0,
                    attendance_date: getCurrentDateISO(),
                    status: 'Present',
                    leave_type: 'None',
                    check_in: resolvedPolicy.officeStart,
                    check_out: resolvedPolicy.officeEnd,
                    override_late_minutes: '',
                    override_overtime_minutes: '',
                    edit_reason: '',
                    notes: '',
                  });
                  setAttModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-medium cursor-pointer"
              >
                <Plus className="w-4 h-4" /> Add / Edit Attendance
              </button>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[13px]">
              <thead className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                <tr>
                  <th className="py-2.5 px-4">Date</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4">Check In</th>
                  <th className="py-2.5 px-4">Check Out</th>
                  <th className="py-2.5 px-4 text-right">Late (m)</th>
                  <th className="py-2.5 px-4 text-right">Early (m)</th>
                  <th className="py-2.5 px-4 text-right">OT (m)</th>
                  <th className="py-2.5 px-4">Notes / Reason</th>
                  {canManageAttendance && <th className="py-2.5 px-4 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {attendance.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-8 text-center text-slate-500">
                      No attendance records for {monthKeyToLabel(month)}.
                    </td>
                  </tr>
                ) : (
                  attendance.map((rec) => (
                    <tr key={rec.id} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4 font-mono">{rec.attendance_date}</td>
                      <td className="py-2.5 px-4 font-medium">
                        {rec.status}
                        {rec.leave_type && rec.leave_type !== 'None' ? ` (${rec.leave_type})` : ''}
                      </td>
                      <td className="py-2.5 px-4 font-mono">{rec.check_in ? formatTime12Hour(rec.check_in) : '—'}</td>
                      <td className="py-2.5 px-4 font-mono">{rec.check_out ? formatTime12Hour(rec.check_out) : '—'}</td>
                      <td className={`py-2.5 px-4 text-right font-mono ${Number(rec.late_minutes || 0) > 0 ? 'text-amber-700 font-semibold' : ''}`}>
                        {rec.late_minutes || 0}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono">{rec.early_departure_minutes || 0}</td>
                      <td className={`py-2.5 px-4 text-right font-mono ${Number(rec.overtime_minutes || 0) > 0 ? 'text-emerald-700 font-semibold' : ''}`}>
                        {rec.overtime_minutes || 0}
                      </td>
                      <td className="py-2.5 px-4 text-slate-500 max-w-[200px] truncate">{rec.edit_reason || rec.notes || '—'}</td>
                      {canManageAttendance && (
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => {
                              setAttForm({
                                id: rec.id,
                                attendance_date: rec.attendance_date,
                                status: rec.status,
                                leave_type: rec.leave_type || 'None',
                                check_in: rec.check_in || '09:00',
                                check_out: rec.check_out || '17:00',
                                override_late_minutes: String(rec.late_minutes ?? 0),
                                override_overtime_minutes: String(rec.overtime_minutes ?? 0),
                                edit_reason: '',
                                notes: rec.notes || '',
                              });
                              setAttModalOpen(true);
                            }}
                            className="p-1.5 rounded text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                            title="Edit Attendance"
                          >
                            <Edit3 className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setAttDeleteTarget(rec)}
                            className="p-1.5 rounded text-slate-400 hover:text-rose-700 hover:bg-rose-50 cursor-pointer"
                            title="Delete Attendance"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: LEAVES */}
      {activeTab === 'leaves' && (
        <div className="space-y-4">
          {leaveBalance && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="bg-white border border-slate-200 rounded-xl p-3.5">
                <div className="text-[11.5px] text-slate-500">Casual Remaining</div>
                <div className="text-[18px] font-bold font-mono text-blue-700">{leaveBalance.casual.remaining} / {leaveBalance.casual.quota}</div>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-3.5">
                <div className="text-[11.5px] text-slate-500">Sick Remaining</div>
                <div className="text-[18px] font-bold font-mono text-emerald-700">{leaveBalance.sick.remaining} / {leaveBalance.sick.quota}</div>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-3.5">
                <div className="text-[11.5px] text-slate-500">Annual Remaining</div>
                <div className="text-[18px] font-bold font-mono text-indigo-700">{leaveBalance.annual.remaining} / {leaveBalance.annual.quota}</div>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-3.5">
                <div className="text-[11.5px] text-slate-500">Unpaid / Half-Day Used</div>
                <div className="text-[18px] font-bold font-mono text-rose-700">{leaveBalance.unpaid_total} / {leaveBalance.half_day_total}</div>
              </div>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-3">
                <h3 className="text-[15px] font-semibold text-slate-900">Leave Requests</h3>
                <select
                  value={leaveYear}
                  onChange={(e) => setLeaveYear(Number(e.target.value))}
                  className="px-2.5 py-1 border border-slate-300 rounded-lg text-[12.5px] font-mono"
                >
                  {[leaveYear - 1, leaveYear, leaveYear + 1].map((y) => (
                    <option key={y} value={y}>{y}</option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                onClick={() => {
                  setLeaveForm({
                    leave_category: 'Casual',
                    start_date: getCurrentDateISO(),
                    end_date: getCurrentDateISO(),
                    total_days: '1',
                    reason: '',
                    status: canManageLeaves ? 'Approved' : 'Pending',
                  });
                  setLeaveModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-medium cursor-pointer"
              >
                <Plus className="w-4 h-4" /> Request / Add Leave
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-[13px]">
                <thead className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                  <tr>
                    <th className="py-2.5 px-4">Category</th>
                    <th className="py-2.5 px-4">Pay Type</th>
                    <th className="py-2.5 px-4">Dates</th>
                    <th className="py-2.5 px-4 text-right">Days</th>
                    <th className="py-2.5 px-4">Reason</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {leaves.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-slate-500">No leave requests in {leaveYear}.</td>
                    </tr>
                  ) : (
                    leaves.map((lv) => (
                      <tr key={lv.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4 font-medium">{lv.leave_category}</td>
                        <td className="py-2.5 px-4">
                          <span className={`text-[11.5px] font-medium px-2 py-0.5 rounded ${lv.pay_type === 'Paid' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
                            {lv.pay_type}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 font-mono text-[12.5px]">{lv.start_date} to {lv.end_date}</td>
                        <td className="py-2.5 px-4 text-right font-mono">{lv.total_days}</td>
                        <td className="py-2.5 px-4 text-slate-600 max-w-[200px] truncate">{lv.reason || '—'}</td>
                        <td className="py-2.5 px-4">
                          <span className={`text-[11.5px] font-medium px-2 py-0.5 rounded ${
                            lv.status === 'Approved' ? 'bg-emerald-50 text-emerald-700' :
                            lv.status === 'Rejected' ? 'bg-rose-50 text-rose-700' :
                            'bg-amber-50 text-amber-700'
                          }`}>{lv.status}</span>
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-1">
                          {canManageLeaves && lv.status === 'Pending' && (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleLeaveStatus(lv.id, 'Approved')}
                                className="p-1.5 rounded text-emerald-700 hover:bg-emerald-50 cursor-pointer"
                                title="Approve Leave"
                              >
                                <Check className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleLeaveStatus(lv.id, 'Rejected')}
                                className="p-1.5 rounded text-rose-700 hover:bg-rose-50 cursor-pointer"
                                title="Reject Leave"
                              >
                                <X className="w-4 h-4" />
                              </button>
                            </>
                          )}
                          {(canManageLeaves || lv.status === 'Pending') && (
                            <button
                              type="button"
                              onClick={() => setLeaveDeleteTarget(lv)}
                              className="p-1.5 rounded text-slate-400 hover:text-rose-700 hover:bg-rose-50 cursor-pointer"
                              title="Delete Leave"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: OVERTIME */}
      {activeTab === 'overtime' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-white border border-slate-200 rounded-xl p-3.5">
              <div className="text-[11.5px] text-slate-500">Normal OT Hours</div>
              <div className="text-[18px] font-bold font-mono text-slate-900">{otTotals.normalHours.toFixed(2)}h</div>
              <div className="text-[11.5px] text-slate-500 font-mono">{formatCurrency(otTotals.normalAmt, currency)}</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-3.5">
              <div className="text-[11.5px] text-slate-500">Holiday OT Hours</div>
              <div className="text-[18px] font-bold font-mono text-indigo-700">{otTotals.holidayHours.toFixed(2)}h</div>
              <div className="text-[11.5px] text-slate-500 font-mono">{formatCurrency(otTotals.holidayAmt, currency)}</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-3.5">
              <div className="text-[11.5px] text-slate-500">Approved OT Payable</div>
              <div className="text-[18px] font-bold font-mono text-emerald-700">{formatCurrency(otTotals.approvedAmt, currency)}</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-3.5">
              <div className="text-[11.5px] text-slate-500">Pending Approvals</div>
              <div className="text-[18px] font-bold font-mono text-amber-700">{otTotals.pendingCount}</div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[15px] font-semibold text-slate-900">Overtime Records — {monthKeyToLabel(month)}</h3>
              <div className="flex flex-wrap gap-2">
                {canManageOvertime && (
                  <button
                    type="button"
                    onClick={() => void handleSyncOvertime()}
                    disabled={syncingOt}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-[#1D4ED8] text-[13px] font-medium cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncingOt ? 'animate-spin' : ''}`} />
                    Sync from Attendance
                  </button>
                )}
                {canManageOvertime && (
                  <button
                    type="button"
                    onClick={() => {
                      setOtForm({ id: 0, ot_date: getCurrentDateISO(), day_type: 'Normal', ot_hours: '2', ot_rate: '', status: 'Approved', notes: '' });
                      setOtModalOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-medium cursor-pointer"
                  >
                    <Plus className="w-4 h-4" /> Add Overtime
                  </button>
                )}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-[13px]">
                <thead className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                  <tr>
                    <th className="py-2.5 px-4">Date</th>
                    <th className="py-2.5 px-4">Day Type</th>
                    <th className="py-2.5 px-4 text-right">Hours</th>
                    <th className="py-2.5 px-4 text-right">Rate/Hr</th>
                    <th className="py-2.5 px-4 text-right">Amount</th>
                    <th className="py-2.5 px-4">Source</th>
                    <th className="py-2.5 px-4">Status</th>
                    {canManageOvertime && <th className="py-2.5 px-4 text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overtime.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-slate-500">No overtime records for {monthKeyToLabel(month)}.</td>
                    </tr>
                  ) : (
                    overtime.map((rec) => (
                      <tr key={rec.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4 font-mono">{rec.ot_date}</td>
                        <td className="py-2.5 px-4">{rec.day_type}</td>
                        <td className="py-2.5 px-4 text-right font-mono">{rec.ot_hours}</td>
                        <td className="py-2.5 px-4 text-right font-mono">{formatCurrency(rec.ot_rate, currency)}</td>
                        <td className="py-2.5 px-4 text-right font-mono font-semibold">{formatCurrency(rec.ot_amount, currency)}</td>
                        <td className="py-2.5 px-4 text-slate-500">{rec.source}</td>
                        <td className="py-2.5 px-4">
                          <span className={`text-[11.5px] font-medium px-2 py-0.5 rounded ${
                            rec.status === 'Approved' ? 'bg-emerald-50 text-emerald-700' :
                            rec.status === 'Rejected' ? 'bg-rose-50 text-rose-700' :
                            'bg-amber-50 text-amber-700'
                          }`}>{rec.status}</span>
                        </td>
                        {canManageOvertime && (
                          <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-1">
                            {rec.status === 'Pending' && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => void handleOtStatus(rec.id, 'Approved')}
                                  className="p-1.5 rounded text-emerald-700 hover:bg-emerald-50 cursor-pointer"
                                  title="Approve"
                                >
                                  <Check className="w-4 h-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleOtStatus(rec.id, 'Rejected')}
                                  className="p-1.5 rounded text-rose-700 hover:bg-rose-50 cursor-pointer"
                                  title="Reject"
                                >
                                  <X className="w-4 h-4" />
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setOtForm({
                                  id: rec.id,
                                  ot_date: rec.ot_date,
                                  day_type: rec.day_type,
                                  ot_hours: String(rec.ot_hours),
                                  ot_rate: String(rec.ot_rate),
                                  status: rec.status === 'Approved' ? 'Approved' : 'Pending',
                                  notes: rec.notes || '',
                                });
                                setOtModalOpen(true);
                              }}
                              className="p-1.5 rounded text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                              title="Edit"
                            >
                              <Edit3 className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setOtDeleteTarget(rec)}
                              className="p-1.5 rounded text-slate-400 hover:text-rose-700 hover:bg-rose-50 cursor-pointer"
                              title="Delete"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: SALARY */}
      {activeTab === 'salary' && (
        <div className="space-y-4">
          {/* Advances Section */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[15px] font-semibold text-slate-900">Salary Advances</h3>
                <p className="text-[12px] text-slate-500">Approved advances auto-deduct during monthly payroll generation.</p>
              </div>
              {canEditSalaries && (
                <button
                  type="button"
                  onClick={() => {
                    setAdvForm({ advance_date: getCurrentDateISO(), month_key: month, amount: '', payment_method: 'Cash', reason: '' });
                    setAdvModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[13px] font-medium cursor-pointer"
                >
                  <Plus className="w-4 h-4" /> Record Advance
                </button>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-[13px]">
                <thead className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                  <tr>
                    <th className="py-2 px-4">Date</th>
                    <th className="py-2 px-4">Month</th>
                    <th className="py-2 px-4 text-right">Amount</th>
                    <th className="py-2 px-4">Method</th>
                    <th className="py-2 px-4">Status</th>
                    <th className="py-2 px-4">Reason</th>
                    {canEditSalaries && <th className="py-2 px-4 text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {advances.length === 0 ? (
                    <tr><td colSpan={7} className="py-5 text-center text-slate-500">No advances recorded.</td></tr>
                  ) : (
                    advances.map((a) => (
                      <tr key={a.id} className="hover:bg-slate-50">
                        <td className="py-2 px-4 font-mono">{a.advance_date}</td>
                        <td className="py-2 px-4 font-mono">{a.month_key}</td>
                        <td className="py-2 px-4 text-right font-mono font-semibold">{formatCurrency(a.amount, currency)}</td>
                        <td className="py-2 px-4">{a.payment_method}</td>
                        <td className="py-2 px-4">
                          <span className={`text-[11.5px] font-medium px-2 py-0.5 rounded ${
                            a.status === 'Deducted' ? 'bg-emerald-50 text-emerald-700' :
                            a.status === 'Approved' ? 'bg-blue-50 text-blue-700' :
                            'bg-slate-100 text-slate-600'
                          }`}>{a.status}</span>
                        </td>
                        <td className="py-2 px-4 text-slate-500">{a.reason || '—'}</td>
                        {canEditSalaries && (
                          <td className="py-2 px-4 text-right">
                            {a.status !== 'Deducted' && (
                              <button
                                type="button"
                                onClick={() => setAdvDeleteTarget(a)}
                                className="p-1.5 rounded text-slate-400 hover:text-rose-700 hover:bg-rose-50 cursor-pointer"
                                title="Delete Advance"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Monthly Payroll History */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[15px] font-semibold text-slate-900">Monthly Salary Slips &amp; History</h3>
              {canEditSalaries && (
                <button
                  type="button"
                  onClick={() => void handleGenerateSalaryForMonth()}
                  disabled={generatingSalary}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-medium cursor-pointer"
                >
                  <Plus className="w-4 h-4" /> Generate {monthKeyToLabel(month)} Payroll
                </button>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-[13px]">
                <thead className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                  <tr>
                    <th className="py-2.5 px-4">Month</th>
                    <th className="py-2.5 px-4 text-right">Basic</th>
                    <th className="py-2.5 px-4 text-right">OT</th>
                    <th className="py-2.5 px-4 text-right">Late / Leave Ded</th>
                    <th className="py-2.5 px-4 text-right">Advance</th>
                    <th className="py-2.5 px-4 text-right">Loan Ded.</th>
                    <th className="py-2.5 px-4 text-right">Net Payable</th>
                    <th className="py-2.5 px-4">Approval / Lock</th>
                    <th className="py-2.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {salaries.length === 0 ? (
                    <tr><td colSpan={9} className="py-8 text-center text-slate-500">No salary records generated yet.</td></tr>
                  ) : (
                    salaries.map((sal) => {
                      const locked = Number(sal.is_locked || 0) === 1;
                      const approval = sal.approval_status || 'Draft';
                      return (
                        <tr key={sal.id} className="hover:bg-slate-50">
                          <td className="py-2.5 px-4 font-medium">{sal.month_label}</td>
                          <td className="py-2.5 px-4 text-right font-mono">{formatCurrency(sal.base_salary || 0, currency)}</td>
                          <td className="py-2.5 px-4 text-right font-mono text-emerald-700">+{formatCurrency(sal.ot_amount || 0, currency)}</td>
                          <td className="py-2.5 px-4 text-right font-mono text-rose-700">
                            -{formatCurrency(Number(sal.late_deduction || 0) + Number(sal.leave_deduction || 0), currency)}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono">{formatCurrency(sal.advance_amount || 0, currency)}</td>
                          <td className="py-2.5 px-4 text-right font-mono text-rose-700">
                            {Number(sal.loan_deduction || 0) > 0
                              ? `-${formatCurrency(sal.loan_deduction || 0, currency)}`
                              : '—'}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono font-bold text-[#172554]">
                            {formatCurrency(sal.net_salary ?? sal.amount, currency)}
                          </td>
                          <td className="py-2.5 px-4">
                            <span className={`inline-flex items-center gap-1 text-[11.5px] font-medium px-2 py-0.5 rounded ${
                              locked ? 'bg-slate-800 text-white' :
                              approval === 'Approved' ? 'bg-emerald-50 text-emerald-700' :
                              'bg-amber-50 text-amber-700'
                            }`}>
                              {locked && <Lock className="w-3 h-3" />}
                              {approval}{locked ? ' · Locked' : ''}
                            </span>
                          </td>
                          <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-1">
                            <button
                              type="button"
                              onClick={() => handleDownloadSlip(sal)}
                              className="p-1.5 rounded text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                              title="Download / Preview PDF Slip"
                            >
                              <Download className="w-4 h-4" />
                            </button>
                            {onPrintSalarySlip && (
                              <button
                                type="button"
                                onClick={() => onPrintSalarySlip({
                                  ...sal,
                                  employee_name: sal.employee_name || currentEmp.full_name,
                                  employee_code: sal.employee_code || currentEmp.employee_code,
                                })}
                                className="p-1.5 rounded text-slate-600 hover:bg-slate-100 cursor-pointer"
                                title="Print Salary Slip"
                              >
                                <Printer className="w-4 h-4" />
                              </button>
                            )}
                            {canApproveSalaries && !locked && approval !== 'Approved' && (
                              <button
                                type="button"
                                onClick={() => void handleSalaryAction(sal.id, 'approve')}
                                className="p-1.5 rounded text-emerald-700 hover:bg-emerald-50 cursor-pointer"
                                title="Approve Salary"
                              >
                                <ShieldCheck className="w-4 h-4" />
                              </button>
                            )}
                            {canApproveSalaries && !locked && (
                              <button
                                type="button"
                                onClick={() => void handleSalaryAction(sal.id, 'finalize')}
                                className="p-1.5 rounded text-slate-700 hover:bg-slate-100 cursor-pointer"
                                title="Finalize & Lock Salary"
                              >
                                <Lock className="w-4 h-4" />
                              </button>
                            )}
                            {canApproveSalaries && locked && (
                              <button
                                type="button"
                                onClick={() => { setUnlockTarget(sal); setUnlockReason(''); }}
                                className="p-1.5 rounded text-amber-700 hover:bg-amber-50 cursor-pointer"
                                title="Unlock Salary"
                              >
                                <Unlock className="w-4 h-4" />
                              </button>
                            )}
                            {canEditSalaries && !locked && (
                              <button
                                type="button"
                                onClick={() => setSalaryDeleteTarget(sal)}
                                className="p-1.5 rounded text-slate-400 hover:text-rose-700 hover:bg-rose-50 cursor-pointer"
                                title="Delete Salary"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB: LOAN & ADVANCE */}
      {activeTab === 'loans' && (
        <EmployeeLoanTab
          employee={currentEmp}
          currency={currency}
          canManage={Boolean(canManageEmployees || canEditSalaries || canApproveSalaries)}
          onChanged={() => void loadAll()}
          onToast={onToast}
        />
      )}

      {/* TAB 6: SETTINGS */}
      {activeTab === 'settings' && (
        <form onSubmit={handleSavePolicySettings} className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
            <div>
              <h3 className="text-[15.5px] font-semibold text-slate-900">Employee Payroll Settings &amp; Policy Overrides</h3>
              <p className="text-[12.5px] text-slate-500 mt-0.5">
                Leave override fields blank to inherit global company defaults. Changes here only affect {currentEmp.full_name} and never alter locked payroll months.
              </p>
            </div>
            {canManageEmployees && (
              <button
                type="button"
                onClick={() => setEditingPolicy((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-[#1D4ED8] text-[13px] font-semibold cursor-pointer"
              >
                <Edit3 className="w-3.5 h-3.5" />
                {editingPolicy ? 'Cancel Edit' : 'Edit Payroll Settings'}
              </button>
            )}
          </div>

          {/* Live Calculated Formula Summary Card */}
          {(() => {
            const mSal = Math.max(0, Number(policyForm.monthly_salary || 0));
            const sDiv = Math.max(1, Number((policyForm.custom_policy_enabled && policyForm.working_days_per_month) || globals.workingDays || 30));
            const oDiv = Number((policyForm.custom_policy_enabled && policyForm.overtime_divisor !== '') ? policyForm.overtime_divisor : globals.overtimeDivisor);
            const lDiv = Math.max(0.5, Number((policyForm.custom_policy_enabled && policyForm.late_deduction_divisor) || globals.lateDeductionDivisor || 8));
            const dSal = mSal / sDiv;
            const otHr = oDiv > 0 ? dSal / oDiv : (dSal / Math.max(1, Number(resolvedPolicy.standardHours || 8))) * Number(resolvedPolicy.overtimeNormalMultiplier || 1);
            const lateHr = dSal / lDiv;
            return (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 p-4 rounded-xl bg-slate-50 border border-slate-200 text-[12.5px]">
                <div>
                  <div className="text-slate-500">Daily Salary</div>
                  <div className="font-mono font-bold text-[#172554] text-[15px] mt-0.5">{formatCurrency(dSal, currency)}</div>
                  <div className="text-[11px] text-slate-500">{formatCurrency(mSal, currency)} ÷ {sDiv}</div>
                </div>
                <div>
                  <div className="text-slate-500">Overtime Hourly Rate</div>
                  <div className="font-mono font-bold text-emerald-700 text-[15px] mt-0.5">{formatCurrency(otHr, currency)}/hr</div>
                  <div className="text-[11px] text-slate-500">{oDiv > 0 ? `Daily ÷ ${oDiv}` : `Multiplier (${resolvedPolicy.overtimeNormalMultiplier}×)`}</div>
                </div>
                <div>
                  <div className="text-slate-500">Late Deduction Rate</div>
                  <div className="font-mono font-bold text-rose-700 text-[15px] mt-0.5">{formatCurrency(lateHr, currency)}/hr</div>
                  <div className="text-[11px] text-slate-500">Daily ÷ {lDiv}</div>
                </div>
                <div>
                  <div className="text-slate-500">30m Late / 2h OT</div>
                  <div className="font-mono font-bold text-[#1D4ED8] text-[14px] mt-0.5">{formatCurrency(lateHr * 0.5, currency)} / {formatCurrency(otHr * 2, currency)}</div>
                  <div className="text-[11px] text-slate-500">{policyForm.custom_policy_enabled ? 'Custom Override' : 'Global Default'}</div>
                </div>
              </div>
            );
          })()}

          <fieldset disabled={!canManageEmployees || !editingPolicy} className="space-y-4 disabled:opacity-80">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Basic Salary ({currency})</label>
              <input
                type="number"
                min={0}
                value={policyForm.monthly_salary}
                onChange={(e) => setPolicyForm({ ...policyForm, monthly_salary: e.target.value })}
                disabled={!canManageEmployees || !editingPolicy}
                className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg disabled:bg-slate-50"
              />
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Salary Type</label>
              <select
                value={policyForm.salary_type}
                onChange={(e) => setPolicyForm({ ...policyForm, salary_type: e.target.value as Employee['salary_type'] })}
                disabled={!canManageEmployees}
                className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg bg-white"
              >
                <option value="Monthly">Monthly</option>
                <option value="Daily">Daily</option>
                <option value="Hourly">Hourly</option>
                <option value="Contract">Contract</option>
              </select>
            </div>
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Linked User Account (Self-Service)</label>
              <select
                value={policyForm.linked_user_id}
                onChange={(e) => setPolicyForm({ ...policyForm, linked_user_id: e.target.value })}
                disabled={!canManageEmployees}
                className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg bg-white"
              >
                <option value="">Not linked</option>
                {linkableUsers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.full_name} ({u.username} · {u.role_name})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Custom Duty Schedule */}
          <div className="pt-4 border-t border-slate-200 space-y-3">
            <label className="inline-flex items-center gap-2 text-[14px] font-semibold text-slate-900 cursor-pointer">
              <input
                type="checkbox"
                checked={policyForm.custom_schedule_enabled}
                onChange={(e) => setPolicyForm({ ...policyForm, custom_schedule_enabled: e.target.checked })}
                disabled={!canManageEmployees}
                className="w-4 h-4 accent-[#1D4ED8]"
              />
              Use Custom Duty Timing for This Employee
            </label>
            {policyForm.custom_schedule_enabled && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
                <div>
                  <label className="block text-[12px] font-medium text-slate-600 mb-1">Shift Start</label>
                  <TimePicker12Hour
                    value={policyForm.shift_start_time || globals.officeStart}
                    onChange={(val) => setPolicyForm({ ...policyForm, shift_start_time: val })}
                    ariaLabel="Employee shift start"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-slate-600 mb-1">Shift End</label>
                  <TimePicker12Hour
                    value={policyForm.shift_end_time || globals.officeEnd}
                    onChange={(val) => setPolicyForm({ ...policyForm, shift_end_time: val })}
                    ariaLabel="Employee shift end"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-slate-600 mb-1">Break (min)</label>
                  <input
                    type="number"
                    min={0}
                    placeholder={`Global (${globals.breakMinutes})`}
                    value={policyForm.break_duration_minutes}
                    onChange={(e) => setPolicyForm({ ...policyForm, break_duration_minutes: e.target.value })}
                    className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-slate-600 mb-1">Grace Period (min)</label>
                  <input
                    type="number"
                    min={0}
                    placeholder={`Global (${globals.graceMinutes})`}
                    value={policyForm.grace_period_minutes}
                    onChange={(e) => setPolicyForm({ ...policyForm, grace_period_minutes: e.target.value })}
                    className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-slate-600 mb-1">Daily Hours</label>
                  <input
                    type="number"
                    min={1}
                    max={24}
                    step={0.5}
                    placeholder={`Global (${globals.standardHours})`}
                    value={policyForm.standard_working_hours}
                    onChange={(e) => setPolicyForm({ ...policyForm, standard_working_hours: e.target.value })}
                    className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Custom Payroll Policy Overrides */}
          <div className="pt-4 border-t border-slate-200 space-y-4">
            <label className="inline-flex items-center gap-2 text-[14px] font-semibold text-slate-900 cursor-pointer">
              <input
                type="checkbox"
                checked={policyForm.custom_policy_enabled}
                onChange={(e) => setPolicyForm({ ...policyForm, custom_policy_enabled: e.target.checked })}
                disabled={!canManageEmployees}
                className="w-4 h-4 accent-[#1D4ED8]"
              />
              Enable Individual Payroll Policy Overrides
            </label>
            {policyForm.custom_policy_enabled && (
              <div className="space-y-4">
                <div>
                  <label className="block text-[12.5px] font-medium text-slate-700 mb-1.5">Weekly Holidays (blank = global)</label>
                  <div className="flex flex-wrap gap-2">
                    {WEEK_DAYS.map((d) => {
                      const active = selectedHolidays.has(d);
                      return (
                        <label key={d} className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[12.5px] cursor-pointer ${active ? 'bg-blue-50 border-[#1D4ED8] text-[#1D4ED8]' : 'border-slate-300 text-slate-600'}`}>
                          <input type="checkbox" checked={active} onChange={() => toggleEmpHoliday(d)} className="accent-[#1D4ED8]" />
                          {d}
                        </label>
                      );
                    })}
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div>
                    <label className="block text-[12px] font-medium text-slate-600 mb-1">Salary Divisor (Default: {globals.workingDays})</label>
                    <input type="number" min={1} max={31} disabled={!editingPolicy} placeholder={`Inherit (${globals.workingDays})`} value={policyForm.working_days_per_month} onChange={(e) => setPolicyForm({ ...policyForm, working_days_per_month: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg disabled:bg-slate-50" />
                  </div>
                  <div>
                    <label className="block text-[12px] font-medium text-slate-600 mb-1">Overtime Divisor (Default: {globals.overtimeDivisor})</label>
                    <input type="number" min={0} max={24} step={0.5} disabled={!editingPolicy} placeholder={`Inherit (${globals.overtimeDivisor})`} value={policyForm.overtime_divisor} onChange={(e) => setPolicyForm({ ...policyForm, overtime_divisor: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg disabled:bg-slate-50" />
                  </div>
                  <div>
                    <label className="block text-[12px] font-medium text-slate-600 mb-1">Late Deduction Divisor (Default: {globals.lateDeductionDivisor})</label>
                    <input type="number" min={0.5} max={24} step={0.5} disabled={!editingPolicy} placeholder={`Inherit (${globals.lateDeductionDivisor})`} value={policyForm.late_deduction_divisor} onChange={(e) => setPolicyForm({ ...policyForm, late_deduction_divisor: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg disabled:bg-slate-50" />
                  </div>
                  <div>
                    <label className="block text-[12px] font-medium text-slate-600 mb-1">Unpaid Leave Rule</label>
                    <select disabled={!editingPolicy} value={policyForm.unpaid_leave_deducts_daily} onChange={(e) => setPolicyForm({ ...policyForm, unpaid_leave_deducts_daily: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg bg-white disabled:bg-slate-50">
                      <option value="">Inherit Global ({globals.unpaidLeaveDeductsDaily ? 'Deduct Daily' : 'No Deduction'})</option>
                      <option value="1">Deduct 1 Daily Salary</option>
                      <option value="0">No Deduction</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[12px] font-medium text-slate-600 mb-1">Paid Leave Rule</label>
                    <select disabled={!editingPolicy} value={policyForm.paid_leave_deducts_salary} onChange={(e) => setPolicyForm({ ...policyForm, paid_leave_deducts_salary: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg bg-white disabled:bg-slate-50">
                      <option value="">Inherit Global ({globals.paidLeaveDeductsSalary ? 'Deduct' : 'No Deduction'})</option>
                      <option value="0">No Deduction (Paid)</option>
                      <option value="1">Deduct Daily Salary</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[12px] font-medium text-slate-600 mb-1">Late Deduction Mode</label>
                    <select value={policyForm.late_deduction_mode} onChange={(e) => setPolicyForm({ ...policyForm, late_deduction_mode: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg bg-white">
                      <option value="">Inherit Global ({globals.lateDeductionMode})</option>
                      <option value="per_minute">Per Minute</option>
                      <option value="per_hour">Per Hour</option>
                      <option value="repeated_late">Repeated Late</option>
                      <option value="none">None</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[12px] font-medium text-slate-600 mb-1">Late Rate / Min</label>
                    <input type="number" min={0} step={0.5} placeholder={`Inherit (${globals.lateRatePerMinute})`} value={policyForm.late_rate_per_minute} onChange={(e) => setPolicyForm({ ...policyForm, late_rate_per_minute: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
                  </div>
                  <div>
                    <label className="block text-[12px] font-medium text-slate-600 mb-1">Late Rate / Hour</label>
                    <input type="number" min={0} step={10} placeholder={`Inherit (${globals.lateRatePerHour})`} value={policyForm.late_rate_per_hour} onChange={(e) => setPolicyForm({ ...policyForm, late_rate_per_hour: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
                  </div>
                  <div>
                    <label className="block text-[12px] font-medium text-slate-600 mb-1">Repeated Late Count</label>
                    <input type="number" min={1} max={31} placeholder={`Inherit (${globals.repeatedLateCount})`} value={policyForm.repeated_late_count} onChange={(e) => setPolicyForm({ ...policyForm, repeated_late_count: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
                  </div>
                  <div>
                    <label className="block text-[12px] font-medium text-slate-600 mb-1">Penalty Days</label>
                    <input type="number" min={0} max={10} step={0.5} placeholder={`Inherit (${globals.repeatedLatePenaltyDays})`} value={policyForm.repeated_late_penalty_days} onChange={(e) => setPolicyForm({ ...policyForm, repeated_late_penalty_days: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
                  </div>
                  <div>
                    <label className="block text-[12px] font-medium text-slate-600 mb-1">Normal OT Multiplier (×)</label>
                    <input type="number" min={0} max={10} step={0.25} placeholder={`Inherit (${globals.overtimeNormalMultiplier})`} value={policyForm.overtime_normal_multiplier} onChange={(e) => setPolicyForm({ ...policyForm, overtime_normal_multiplier: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
                  </div>
                  <div>
                    <label className="block text-[12px] font-medium text-slate-600 mb-1">Holiday OT Multiplier (×)</label>
                    <input type="number" min={0} max={10} step={0.25} placeholder={`Inherit (${globals.overtimeHolidayMultiplier})`} value={policyForm.overtime_holiday_multiplier} onChange={(e) => setPolicyForm({ ...policyForm, overtime_holiday_multiplier: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
                  </div>
                  <div>
                    <label className="block text-[12px] font-medium text-slate-600 mb-1">Normal OT Flat Rate</label>
                    <input type="number" min={0} placeholder={`Inherit (${globals.overtimeNormalRateOverride})`} value={policyForm.overtime_normal_rate} onChange={(e) => setPolicyForm({ ...policyForm, overtime_normal_rate: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
                  </div>
                  <div>
                    <label className="block text-[12px] font-medium text-slate-600 mb-1">Holiday OT Flat Rate</label>
                    <input type="number" min={0} placeholder={`Inherit (${globals.overtimeHolidayRateOverride})`} value={policyForm.overtime_holiday_rate} onChange={(e) => setPolicyForm({ ...policyForm, overtime_holiday_rate: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
                  </div>
                  <div>
                    <label className="block text-[12px] font-medium text-slate-600 mb-1">Casual Leave Quota</label>
                    <input type="number" min={0} max={365} placeholder={`Inherit (${globals.casualLeaveQuota})`} value={policyForm.casual_leave_quota} onChange={(e) => setPolicyForm({ ...policyForm, casual_leave_quota: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
                  </div>
                  <div>
                    <label className="block text-[12px] font-medium text-slate-600 mb-1">Sick Leave Quota</label>
                    <input type="number" min={0} max={365} placeholder={`Inherit (${globals.sickLeaveQuota})`} value={policyForm.sick_leave_quota} onChange={(e) => setPolicyForm({ ...policyForm, sick_leave_quota: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
                  </div>
                  <div>
                    <label className="block text-[12px] font-medium text-slate-600 mb-1">Annual Leave Quota</label>
                    <input type="number" min={0} max={365} placeholder={`Inherit (${globals.annualLeaveQuota})`} value={policyForm.annual_leave_quota} onChange={(e) => setPolicyForm({ ...policyForm, annual_leave_quota: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
                  </div>
                  <div>
                    <label className="block text-[12px] font-medium text-slate-600 mb-1">Half-Day Deduction Factor</label>
                    <input type="number" min={0} max={1} step={0.1} placeholder={`Inherit (${globals.halfDayDeductionFactor})`} value={policyForm.half_day_deduction_factor} onChange={(e) => setPolicyForm({ ...policyForm, half_day_deduction_factor: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
                  </div>
                  <div>
                    <label className="block text-[12px] font-medium text-slate-600 mb-1">Default Bonus ({currency})</label>
                    <input type="number" min={0} placeholder={`Inherit (${globals.bonusDefaultAmount})`} value={policyForm.default_bonus} onChange={(e) => setPolicyForm({ ...policyForm, default_bonus: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
                  </div>
                  <div>
                    <label className="block text-[12px] font-medium text-slate-600 mb-1">Default Deduction ({currency})</label>
                    <input type="number" min={0} placeholder={`Inherit (${globals.otherDeductionDefaultAmount})`} value={policyForm.default_other_deduction} onChange={(e) => setPolicyForm({ ...policyForm, default_other_deduction: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
                  </div>
                </div>
              </div>
            )}
          </div>
          </fieldset>

          {canManageEmployees && editingPolicy && (
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
              <button
                type="button"
                onClick={() => { syncPolicyFormFromEmp(currentEmp); setEditingPolicy(false); }}
                className="px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[13px] font-medium cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingPolicy}
                className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13.5px] font-semibold cursor-pointer"
              >
                <Save className="w-4 h-4" />
                {savingPolicy ? 'Saving...' : 'Save Employee Settings'}
              </button>
            </div>
          )}
        </form>
      )}

      {/* TAB 8: DOCUMENTS */}
      {activeTab === 'documents' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="mb-4">
            <h3 className="text-[15px] font-semibold text-slate-900">Employee Documents</h3>
            <p className="text-[12.5px] text-slate-500">
              Securely manage CNIC copy, employee photo, appointment letter, and other supporting documents.
            </p>
          </div>
          <EmployeeDocumentsTab
            employeeId={currentEmp.id}
            employeeName={currentEmp.full_name}
            canManage={canManageEmployees}
            onDocumentsChange={(count) => setDocsCount(count)}
            onNotify={(type, text) => onToast(text, type)}
          />
        </div>
      )}

      {/* TAB 9: HISTORY */}
      {activeTab === 'history' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[15px] font-semibold text-slate-900">Unified Audit History</h3>
            <div className="flex flex-wrap gap-1.5">
              {['all', 'profile', 'salary', 'attendance', 'leave', 'overtime', 'advance', 'settings'].map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setHistoryFilter(cat)}
                  className={`px-2.5 py-1 rounded-lg text-[12px] font-medium capitalize cursor-pointer ${
                    historyFilter === cat ? 'bg-[#1D4ED8] text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[13px]">
              <thead className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                <tr>
                  <th className="py-2.5 px-4">Date</th>
                  <th className="py-2.5 px-4">Category</th>
                  <th className="py-2.5 px-4">Event</th>
                  <th className="py-2.5 px-4">Old Value</th>
                  <th className="py-2.5 px-4">New Value</th>
                  <th className="py-2.5 px-4">Admin</th>
                  <th className="py-2.5 px-4">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredHistory.length === 0 ? (
                  <tr><td colSpan={7} className="py-8 text-center text-slate-500">No history events found.</td></tr>
                ) : (
                  filteredHistory.map((ev) => (
                    <tr key={ev.id} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4 font-mono text-[12px] whitespace-nowrap">{ev.date?.slice(0, 16).replace('T', ' ')}</td>
                      <td className="py-2.5 px-4 capitalize font-medium">{ev.category}</td>
                      <td className="py-2.5 px-4">{ev.title}</td>
                      <td className="py-2.5 px-4 text-slate-500 text-[12px] max-w-[180px] truncate">{ev.old_value || '—'}</td>
                      <td className="py-2.5 px-4 text-slate-900 text-[12px] max-w-[180px] truncate">{ev.new_value || '—'}</td>
                      <td className="py-2.5 px-4 text-[12.5px] font-medium">{ev.admin_name}</td>
                      <td className="py-2.5 px-4 text-slate-500 text-[12.5px]">{ev.reason || '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Attendance Modal */}
      <Dialog open={attModalOpen} onClose={() => setAttModalOpen(false)} title={attForm.id ? 'Edit Attendance Record' : 'Mark Attendance'}>
        <form onSubmit={handleSaveAttendance} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Date</label>
              <input type="date" required value={attForm.attendance_date} onChange={(e) => setAttForm({ ...attForm, attendance_date: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Status</label>
              <select value={attForm.status} onChange={(e) => setAttForm({ ...attForm, status: e.target.value as AttendanceRecord['status'] })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg bg-white">
                <option value="Present">Present</option>
                <option value="Absent">Absent</option>
                <option value="Half Day">Half Day</option>
                <option value="Leave">Leave</option>
                <option value="Holiday">Holiday</option>
              </select>
            </div>
            {attForm.status === 'Leave' && (
              <div className="sm:col-span-2">
                <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Leave Type</label>
                <select value={attForm.leave_type} onChange={(e) => setAttForm({ ...attForm, leave_type: e.target.value as AttendanceRecord['leave_type'] })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg bg-white">
                  <option value="Paid">Paid</option>
                  <option value="Unpaid">Unpaid</option>
                </select>
              </div>
            )}
            {(attForm.status === 'Present' || attForm.status === 'Half Day') && (
              <>
                <div>
                  <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Check In</label>
                  <TimePicker12Hour value={attForm.check_in} onChange={(v) => setAttForm({ ...attForm, check_in: v })} ariaLabel="Check in time" />
                </div>
                <div>
                  <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Check Out</label>
                  <TimePicker12Hour value={attForm.check_out} onChange={(v) => setAttForm({ ...attForm, check_out: v })} ariaLabel="Check out time" />
                </div>
                <div>
                  <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Manual Late (min, optional)</label>
                  <input type="number" min={0} value={attForm.override_late_minutes} onChange={(e) => setAttForm({ ...attForm, override_late_minutes: e.target.value })} placeholder="Auto-calculated" className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Manual OT (min, optional)</label>
                  <input type="number" min={0} value={attForm.override_overtime_minutes} onChange={(e) => setAttForm({ ...attForm, override_overtime_minutes: e.target.value })} placeholder="Auto-calculated" className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
                </div>
              </>
            )}
          </div>
          <div>
            <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Edit Reason (for audit log)</label>
            <input type="text" value={attForm.edit_reason} onChange={(e) => setAttForm({ ...attForm, edit_reason: e.target.value })} placeholder="Optional reason" className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setAttModalOpen(false)} className="px-4 py-2 rounded-lg border border-slate-300 text-[13px] font-medium cursor-pointer">Cancel</button>
            <button type="submit" className="px-4 py-2 rounded-lg bg-[#1D4ED8] text-white text-[13px] font-semibold cursor-pointer">Save Attendance</button>
          </div>
        </form>
      </Dialog>

      {/* Leave Modal */}
      <Dialog open={leaveModalOpen} onClose={() => setLeaveModalOpen(false)} title="Submit Leave Request">
        <form onSubmit={handleSubmitLeave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Leave Category</label>
              <select
                value={leaveForm.leave_category}
                onChange={(e) => {
                  const cat = e.target.value as LeaveCategory;
                  setLeaveForm({ ...leaveForm, leave_category: cat, total_days: cat === 'Half-Day' ? '0.5' : leaveForm.total_days });
                }}
                className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg bg-white"
              >
                <option value="Casual">Casual Leave (Paid)</option>
                <option value="Sick">Sick Leave (Paid)</option>
                <option value="Annual">Annual Leave (Paid)</option>
                <option value="Paid">Paid Leave</option>
                <option value="Unpaid">Unpaid Leave</option>
                <option value="Half-Day">Half-Day Leave</option>
              </select>
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Total Days</label>
              <input type="number" step={0.5} min={0.5} required value={leaveForm.total_days} onChange={(e) => setLeaveForm({ ...leaveForm, total_days: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Start Date</label>
              <input type="date" required value={leaveForm.start_date} onChange={(e) => setLeaveForm({ ...leaveForm, start_date: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">End Date</label>
              <input type="date" required value={leaveForm.end_date} onChange={(e) => setLeaveForm({ ...leaveForm, end_date: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
          </div>
          {canManageLeaves && (
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Initial Status</label>
              <select value={leaveForm.status} onChange={(e) => setLeaveForm({ ...leaveForm, status: e.target.value as 'Pending' | 'Approved' })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg bg-white">
                <option value="Pending">Pending</option>
                <option value="Approved">Approved (syncs to attendance)</option>
              </select>
            </div>
          )}
          <div>
            <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Reason</label>
            <textarea rows={2} value={leaveForm.reason} onChange={(e) => setLeaveForm({ ...leaveForm, reason: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setLeaveModalOpen(false)} className="px-4 py-2 rounded-lg border border-slate-300 text-[13px] font-medium cursor-pointer">Cancel</button>
            <button type="submit" className="px-4 py-2 rounded-lg bg-[#1D4ED8] text-white text-[13px] font-semibold cursor-pointer">Submit Leave</button>
          </div>
        </form>
      </Dialog>

      {/* Overtime Modal */}
      <Dialog open={otModalOpen} onClose={() => setOtModalOpen(false)} title={otForm.id ? 'Edit Overtime' : 'Add Overtime Record'}>
        <form onSubmit={handleSaveOvertime} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Date</label>
              <input type="date" required value={otForm.ot_date} onChange={(e) => setOtForm({ ...otForm, ot_date: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Day Type</label>
              <select value={otForm.day_type} onChange={(e) => setOtForm({ ...otForm, day_type: e.target.value as 'Normal' | 'Holiday' })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg bg-white">
                <option value="Normal">Normal Day</option>
                <option value="Holiday">Holiday / Weekly Off</option>
              </select>
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Overtime Hours</label>
              <input type="number" step={0.25} min={0} max={24} required value={otForm.ot_hours} onChange={(e) => setOtForm({ ...otForm, ot_hours: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Rate/Hr Override (optional)</label>
              <input type="number" min={0} value={otForm.ot_rate} onChange={(e) => setOtForm({ ...otForm, ot_rate: e.target.value })} placeholder="Auto from policy" className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
            </div>
          </div>
          <div>
            <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Notes</label>
            <input type="text" value={otForm.notes} onChange={(e) => setOtForm({ ...otForm, notes: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setOtModalOpen(false)} className="px-4 py-2 rounded-lg border border-slate-300 text-[13px] font-medium cursor-pointer">Cancel</button>
            <button type="submit" className="px-4 py-2 rounded-lg bg-[#1D4ED8] text-white text-[13px] font-semibold cursor-pointer">Save Overtime</button>
          </div>
        </form>
      </Dialog>

      {/* Advance Modal */}
      <Dialog open={advModalOpen} onClose={() => setAdvModalOpen(false)} title="Record Salary Advance">
        <form onSubmit={handleSaveAdvance} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Date</label>
              <input type="date" required value={advForm.advance_date} onChange={(e) => setAdvForm({ ...advForm, advance_date: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Deduct in Month</label>
              <input type="month" required value={advForm.month_key} onChange={(e) => setAdvForm({ ...advForm, month_key: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Amount ({currency})</label>
              <input type="number" min={1} required value={advForm.amount} onChange={(e) => setAdvForm({ ...advForm, amount: e.target.value })} className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Method</label>
              <select value={advForm.payment_method} onChange={(e) => setAdvForm({ ...advForm, payment_method: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg bg-white">
                <option value="Cash">Cash</option>
                <option value="Bank Transfer">Bank Transfer</option>
                <option value="Cheque">Cheque</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Reason</label>
            <input type="text" value={advForm.reason} onChange={(e) => setAdvForm({ ...advForm, reason: e.target.value })} className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg" />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setAdvModalOpen(false)} className="px-4 py-2 rounded-lg border border-slate-300 text-[13px] font-medium cursor-pointer">Cancel</button>
            <button type="submit" className="px-4 py-2 rounded-lg bg-[#1D4ED8] text-white text-[13px] font-semibold cursor-pointer">Save Advance</button>
          </div>
        </form>
      </Dialog>

      {/* Unlock Salary Dialog */}
      <Dialog open={Boolean(unlockTarget)} onClose={() => setUnlockTarget(null)} title="Unlock Finalized Salary">
        <form onSubmit={handleUnlockSalary} className="space-y-4">
          <p className="text-[13px] text-slate-600">
            Unlocking <strong>{unlockTarget?.month_label}</strong> allows edits again. Please provide an audit reason.
          </p>
          <input
            type="text"
            required
            placeholder="Reason for unlocking payroll..."
            value={unlockReason}
            onChange={(e) => setUnlockReason(e.target.value)}
            className="w-full px-3 py-2 text-[13px] border border-slate-300 rounded-lg"
          />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setUnlockTarget(null)} className="px-4 py-2 rounded-lg border border-slate-300 text-[13px] cursor-pointer">Cancel</button>
            <button type="submit" className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[13px] font-semibold cursor-pointer">Unlock Salary</button>
          </div>
        </form>
      </Dialog>

      {/* Delete Confirmations */}
      <ConfirmDialog
        open={Boolean(attDeleteTarget)}
        onClose={() => setAttDeleteTarget(null)}
        onConfirm={() => void handleDeleteAttendance()}
        title="Delete Attendance Record?"
        message={`Remove attendance record for ${attDeleteTarget?.attendance_date || ''}?`}
        confirmLabel="Delete"
      />
      <ConfirmDialog
        open={Boolean(leaveDeleteTarget)}
        onClose={() => setLeaveDeleteTarget(null)}
        onConfirm={() => void handleDeleteLeave()}
        title="Delete Leave Request?"
        message={`Remove ${leaveDeleteTarget?.leave_category || ''} leave request?`}
        confirmLabel="Delete"
      />
      <ConfirmDialog
        open={Boolean(otDeleteTarget)}
        onClose={() => setOtDeleteTarget(null)}
        onConfirm={() => void handleDeleteOvertime()}
        title="Delete Overtime Record?"
        message={`Remove overtime entry for ${otDeleteTarget?.ot_date || ''}?`}
        confirmLabel="Delete"
      />
      <ConfirmDialog
        open={Boolean(advDeleteTarget)}
        onClose={() => setAdvDeleteTarget(null)}
        onConfirm={() => void handleDeleteAdvance()}
        title="Delete Salary Advance?"
        message={`Remove advance of ${formatCurrency(advDeleteTarget?.amount || 0, currency)}?`}
        confirmLabel="Delete"
      />
      <ConfirmDialog
        open={Boolean(salaryDeleteTarget)}
        onClose={() => setSalaryDeleteTarget(null)}
        onConfirm={() => void handleDeleteSalary()}
        title="Delete Salary Record?"
        message={`Delete salary record for ${salaryDeleteTarget?.month_label || ''}?`}
        confirmLabel="Delete"
      />
      <EmployeeEditProfileModal
        open={editProfileOpen}
        employee={currentEmp}
        onClose={() => setEditProfileOpen(false)}
        onSaved={(updated) => {
          setCurrentEmp(updated);
          syncPolicyFormFromEmp(updated);
          onEmployeeUpdated?.(updated);
          onToast('Employee profile updated successfully.', 'success');
          void loadAll();
        }}
      />
    </div>
  );
}
