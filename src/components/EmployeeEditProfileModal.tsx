import { useEffect, useRef, useState } from 'react';
import { Camera, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { EMPLOYMENT_STATUS_OPTIONS, prepareProfilePhotoDataUrl } from '../lib/employeeImage';
import { EmployeeAvatar } from './EmployeeAvatar';
import { Dialog } from './ui/Dialog';
import type { Employee, EmploymentStatus } from '../types/erp';

interface EmployeeEditProfileModalProps {
  open: boolean;
  employee: Employee;
  onClose: () => void;
  onSaved: (updated: Employee) => void;
}

export function EmployeeEditProfileModal({
  open,
  employee,
  onClose,
  onSaved,
}: EmployeeEditProfileModalProps) {
  const [form, setForm] = useState({
    employee_code: '',
    full_name: '',
    father_name: '',
    phone: '',
    email: '',
    address: '',
    cnic: '',
    date_of_birth: '',
    joining_date: '',
    designation: '',
    department: '',
    monthly_salary: '0',
    salary_type: 'Monthly' as 'Monthly' | 'Daily' | 'Hourly' | 'Contract',
    employment_status: 'Active' as EmploymentStatus,
    emergency_contact: '',
    notes: '',
    edit_reason: '',
    // Per-employee editable payroll settings
    custom_policy_enabled: false,
    working_days_per_month: '',
    overtime_divisor: '',
    late_deduction_divisor: '',
    custom_schedule_enabled: false,
    shift_start_time: '',
    shift_end_time: '',
    standard_working_hours: '',
    weekly_holidays: '',
    annual_leave_quota: '',
    paid_leave_deducts_salary: '',
    unpaid_leave_deducts_daily: '',
  });
  const [photoPreview, setPhotoPreview] = useState<string>('');
  const [photoChanged, setPhotoChanged] = useState<'none' | 'upload' | 'remove'>('none');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setForm({
      employee_code: employee.employee_code || '',
      full_name: employee.full_name || '',
      father_name: employee.father_name || '',
      phone: employee.phone || '',
      email: employee.email || '',
      address: employee.address || '',
      cnic: employee.cnic || '',
      date_of_birth: employee.date_of_birth || '',
      joining_date: employee.joining_date || '',
      designation: employee.designation || '',
      department: employee.department || 'Production',
      monthly_salary: String(employee.monthly_salary ?? 0),
      salary_type: (employee.salary_type || 'Monthly') as 'Monthly' | 'Daily' | 'Hourly' | 'Contract',
      employment_status: (employee.employment_status || (employee.is_active ? 'Active' : 'Inactive')) as EmploymentStatus,
      emergency_contact: employee.emergency_contact || '',
      notes: employee.notes || '',
      edit_reason: '',
      custom_policy_enabled: Boolean(employee.custom_policy_enabled),
      working_days_per_month: employee.working_days_per_month != null ? String(employee.working_days_per_month) : '',
      overtime_divisor: employee.overtime_divisor != null ? String(employee.overtime_divisor) : '',
      late_deduction_divisor: employee.late_deduction_divisor != null ? String(employee.late_deduction_divisor) : '',
      custom_schedule_enabled: Boolean(employee.custom_schedule_enabled),
      shift_start_time: employee.shift_start_time || '',
      shift_end_time: employee.shift_end_time || '',
      standard_working_hours: employee.standard_working_hours != null ? String(employee.standard_working_hours) : '',
      weekly_holidays: employee.weekly_holidays || '',
      annual_leave_quota: employee.annual_leave_quota != null ? String(employee.annual_leave_quota) : '',
      paid_leave_deducts_salary: employee.paid_leave_deducts_salary != null ? String(employee.paid_leave_deducts_salary) : '',
      unpaid_leave_deducts_daily: employee.unpaid_leave_deducts_daily != null ? String(employee.unpaid_leave_deducts_daily) : '',
    });
    setPhotoPreview(employee.photo_data_url || '');
    setPhotoChanged('none');
    setError('');
  }, [open, employee]);

  async function handleSelectPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    try {
      const dataUrl = await prepareProfilePhotoDataUrl(file);
      setPhotoPreview(dataUrl);
      setPhotoChanged('upload');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid profile image.');
    }
  }

  function handleRemovePhoto() {
    setPhotoPreview('');
    setPhotoChanged('remove');
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSaving(true);
    try {
      const profileRes = await apiFetch<{ employee: Employee }>(`/api/employees/${employee.id}/profile`, {
        method: 'PUT',
        body: JSON.stringify({
          ...form,
          monthly_salary: Number(form.monthly_salary || 0),
        }),
      });
      let latest = profileRes.employee;

      const optNum = (v: string) => (v.trim() === '' ? null : Number(v));
      const hasPayrollOverride =
        form.custom_policy_enabled ||
        form.custom_schedule_enabled ||
        form.working_days_per_month.trim() !== '' ||
        form.overtime_divisor.trim() !== '' ||
        form.late_deduction_divisor.trim() !== '' ||
        form.weekly_holidays.trim() !== '' ||
        form.annual_leave_quota.trim() !== '' ||
        form.paid_leave_deducts_salary !== '' ||
        form.unpaid_leave_deducts_daily !== '' ||
        Boolean(employee.custom_policy_enabled) ||
        Boolean(employee.custom_schedule_enabled);

      if (hasPayrollOverride) {
        const policyRes = await apiFetch<{ employee: Employee }>(`/api/employees/${employee.id}/settings`, {
          method: 'PUT',
          body: JSON.stringify({
            monthly_salary: Number(form.monthly_salary || 0),
            salary_type: form.salary_type,
            linked_user_id: employee.linked_user_id ?? null,
            custom_schedule_enabled: form.custom_schedule_enabled ? 1 : 0,
            shift_start_time: form.shift_start_time,
            shift_end_time: form.shift_end_time,
            break_duration_minutes: employee.break_duration_minutes ?? null,
            grace_period_minutes: employee.grace_period_minutes ?? null,
            standard_working_hours: optNum(form.standard_working_hours),
            custom_policy_enabled: form.custom_policy_enabled ? 1 : 0,
            weekly_holidays: form.weekly_holidays.trim() || null,
            working_days_per_month: optNum(form.working_days_per_month),
            overtime_divisor: optNum(form.overtime_divisor),
            late_deduction_divisor: optNum(form.late_deduction_divisor),
            paid_leave_deducts_salary: optNum(form.paid_leave_deducts_salary),
            unpaid_leave_deducts_daily: optNum(form.unpaid_leave_deducts_daily),
            late_deduction_mode: employee.late_deduction_mode ?? null,
            late_rate_per_minute: employee.late_rate_per_minute ?? null,
            late_rate_per_hour: employee.late_rate_per_hour ?? null,
            repeated_late_count: employee.repeated_late_count ?? null,
            repeated_late_penalty_days: employee.repeated_late_penalty_days ?? null,
            overtime_normal_multiplier: employee.overtime_normal_multiplier ?? null,
            overtime_holiday_multiplier: employee.overtime_holiday_multiplier ?? null,
            overtime_normal_rate: employee.overtime_normal_rate ?? null,
            overtime_holiday_rate: employee.overtime_holiday_rate ?? null,
            casual_leave_quota: employee.casual_leave_quota ?? null,
            sick_leave_quota: employee.sick_leave_quota ?? null,
            annual_leave_quota: optNum(form.annual_leave_quota),
            half_day_deduction_factor: employee.half_day_deduction_factor ?? null,
            default_bonus: employee.default_bonus ?? null,
            default_other_deduction: employee.default_other_deduction ?? null,
            reason: form.edit_reason || 'Updated payroll settings via Edit Employee',
          }),
        });
        latest = policyRes.employee;
      }

      if (photoChanged === 'upload' && photoPreview) {
        const photoRes = await apiFetch<{ employee: Employee }>(`/api/employees/${employee.id}/photo`, {
          method: 'POST',
          body: JSON.stringify({
            data_url: photoPreview,
            reason: form.edit_reason || 'Updated via Edit Profile',
          }),
        });
        latest = photoRes.employee;
      } else if (photoChanged === 'remove' && employee.has_photo) {
        const photoRes = await apiFetch<{ employee: Employee }>(`/api/employees/${employee.id}/photo`, {
          method: 'DELETE',
        });
        latest = photoRes.employee;
      }

      onSaved(latest);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save employee profile.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onClose={() => !saving && onClose()} title={`Edit Profile — ${employee.full_name}`} maxWidthClass="max-w-3xl">
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-5">
        {error && (
          <div className="rounded-md border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700 dark:border-rose-800/60 dark:bg-rose-950/30 dark:text-rose-300">
            {error}
          </div>
        )}

        {/* Photo Upload Section */}
        <div className="flex flex-wrap items-center gap-4 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 p-4">
          <EmployeeAvatar name={form.full_name || employee.full_name} photoDataUrl={photoPreview} size="xl" />
          <div className="space-y-2">
            <h4 className="text-sm font-semibold text-slate-900 dark:text-white">Profile Picture</h4>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Supports JPG, JPEG, PNG, or WEBP (max 5 MB). Shown on employee lists, profiles, salary slips, and reports.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                onChange={(e) => void handleSelectPhoto(e)}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-[#1B365D] text-white hover:bg-[#142a49] dark:bg-sky-600 dark:hover:bg-sky-500 cursor-pointer"
              >
                <Camera className="h-3.5 w-3.5" />
                {photoPreview ? 'Change Picture' : 'Upload Picture'}
              </button>
              {photoPreview && (
                <button
                  type="button"
                  onClick={handleRemovePhoto}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md border border-rose-200 text-rose-700 hover:bg-rose-50 dark:border-rose-800/60 dark:text-rose-300 dark:hover:bg-rose-950/40 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Remove
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Basic & Personal Fields */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Full Name *</label>
            <input
              type="text"
              value={form.full_name}
              onChange={(e) => setForm((f) => ({ ...f, full_name: e.target.value }))}
              required
              className="w-full rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Employee ID *</label>
            <input
              type="text"
              value={form.employee_code}
              onChange={(e) => setForm((f) => ({ ...f, employee_code: e.target.value }))}
              required
              className="w-full rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Father&apos;s Name</label>
            <input
              type="text"
              value={form.father_name}
              onChange={(e) => setForm((f) => ({ ...f, father_name: e.target.value }))}
              className="w-full rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Phone Number</label>
            <input
              type="text"
              value={form.phone}
              onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
              className="w-full rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Email Address</label>
            <input
              type="email"
              value={form.email}
              onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
              placeholder="name@company.com"
              className="w-full rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">CNIC Number</label>
            <input
              type="text"
              value={form.cnic}
              onChange={(e) => setForm((f) => ({ ...f, cnic: e.target.value }))}
              placeholder="XXXXX-XXXXXXX-X"
              className="w-full rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Date of Birth</label>
            <input
              type="date"
              value={form.date_of_birth}
              onChange={(e) => setForm((f) => ({ ...f, date_of_birth: e.target.value }))}
              className="w-full rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Joining Date *</label>
            <input
              type="date"
              value={form.joining_date}
              onChange={(e) => setForm((f) => ({ ...f, joining_date: e.target.value }))}
              required
              className="w-full rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Employment Status *</label>
            <select
              value={form.employment_status}
              onChange={(e) => setForm((f) => ({ ...f, employment_status: e.target.value as EmploymentStatus }))}
              className="w-full rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
            >
              {EMPLOYMENT_STATUS_OPTIONS.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Designation *</label>
            <input
              type="text"
              value={form.designation}
              onChange={(e) => setForm((f) => ({ ...f, designation: e.target.value }))}
              required
              className="w-full rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Department *</label>
            <input
              type="text"
              value={form.department}
              onChange={(e) => setForm((f) => ({ ...f, department: e.target.value }))}
              required
              className="w-full rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Salary Type</label>
            <select
              value={form.salary_type}
              onChange={(e) =>
                setForm((f) => ({ ...f, salary_type: e.target.value as 'Monthly' | 'Daily' | 'Hourly' | 'Contract' }))
              }
              className="w-full rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
            >
              <option value="Monthly">Monthly</option>
              <option value="Daily">Daily</option>
              <option value="Hourly">Hourly</option>
              <option value="Contract">Contract</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Basic Salary (PKR) *</label>
            <input
              type="number"
              min="0"
              step="0.01"
              value={form.monthly_salary}
              onChange={(e) => setForm((f) => ({ ...f, monthly_salary: e.target.value }))}
              required
              className="w-full rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Emergency Contact</label>
            <input
              type="text"
              value={form.emergency_contact}
              onChange={(e) => setForm((f) => ({ ...f, emergency_contact: e.target.value }))}
              placeholder="Name & phone number"
              className="w-full rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
            />
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Home Address</label>
            <input
              type="text"
              value={form.address}
              onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))}
              className="w-full rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
            />
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">Additional Notes</label>
            <textarea
              value={form.notes}
              onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
              rows={2}
              className="w-full rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
            />
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Reason for Edit (recorded in History)
            </label>
            <input
              type="text"
              value={form.edit_reason}
              onChange={(e) => setForm((f) => ({ ...f, edit_reason: e.target.value }))}
              placeholder="e.g. Updated contact info, salary revision, status change"
              className="w-full rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-white"
            />
          </div>
        </div>

        {/* Editable Per-Employee Payroll Settings */}
        <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-semibold text-[#1B365D] dark:text-sky-300">Payroll Settings (Employee-Wise)</h4>
              <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
                Leave overrides disabled/blank to inherit global defaults (Salary ÷ 30, OT ÷ 6, Late ÷ 8).
              </p>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={form.custom_policy_enabled}
                onChange={(e) => setForm((f) => ({ ...f, custom_policy_enabled: e.target.checked }))}
                className="accent-[#1D4ED8]"
              />
              Enable Custom Payroll Rules
            </label>
          </div>

          {form.custom_policy_enabled && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-1">
              <div>
                <label className="block text-[11.5px] font-semibold text-slate-700 dark:text-slate-300 mb-1">Salary Divisor (Default: 30)</label>
                <input
                  type="number" min={1} max={31} step={1} placeholder="30"
                  value={form.working_days_per_month}
                  onChange={(e) => setForm((f) => ({ ...f, working_days_per_month: e.target.value }))}
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-[11.5px] font-semibold text-slate-700 dark:text-slate-300 mb-1">Overtime Divisor (Default: 6)</label>
                <input
                  type="number" min={0} max={24} step={0.5} placeholder="6"
                  value={form.overtime_divisor}
                  onChange={(e) => setForm((f) => ({ ...f, overtime_divisor: e.target.value }))}
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-[11.5px] font-semibold text-slate-700 dark:text-slate-300 mb-1">Late Deduction Divisor (Default: 8)</label>
                <input
                  type="number" min={0.5} max={24} step={0.5} placeholder="8"
                  value={form.late_deduction_divisor}
                  onChange={(e) => setForm((f) => ({ ...f, late_deduction_divisor: e.target.value }))}
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-[11.5px] font-semibold text-slate-700 dark:text-slate-300 mb-1">Weekly Holiday</label>
                <input
                  type="text" placeholder="Sunday"
                  value={form.weekly_holidays}
                  onChange={(e) => setForm((f) => ({ ...f, weekly_holidays: e.target.value }))}
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
                />
              </div>
              <div>
                <label className="block text-[11.5px] font-semibold text-slate-700 dark:text-slate-300 mb-1">Paid Leave Allowance / Yr</label>
                <input
                  type="number" min={0} max={365} placeholder="14"
                  value={form.annual_leave_quota}
                  onChange={(e) => setForm((f) => ({ ...f, annual_leave_quota: e.target.value }))}
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-[11.5px] font-semibold text-slate-700 dark:text-slate-300 mb-1">Unpaid Leave Rule</label>
                <select
                  value={form.unpaid_leave_deducts_daily}
                  onChange={(e) => setForm((f) => ({ ...f, unpaid_leave_deducts_daily: e.target.value }))}
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
                >
                  <option value="">Inherit Global</option>
                  <option value="1">Deduct 1 Daily Salary</option>
                  <option value="0">No Deduction</option>
                </select>
              </div>
              <div>
                <label className="block text-[11.5px] font-semibold text-slate-700 dark:text-slate-300 mb-1">Paid Leave Rule</label>
                <select
                  value={form.paid_leave_deducts_salary}
                  onChange={(e) => setForm((f) => ({ ...f, paid_leave_deducts_salary: e.target.value }))}
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
                >
                  <option value="">Inherit Global</option>
                  <option value="0">No Deduction (Paid)</option>
                  <option value="1">Deduct Daily Salary</option>
                </select>
              </div>
            </div>
          )}

          <div className="pt-2 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={form.custom_schedule_enabled}
                onChange={(e) => setForm((f) => ({ ...f, custom_schedule_enabled: e.target.checked }))}
                className="accent-[#1D4ED8]"
              />
              Custom Duty Timing
            </label>
          </div>
          {form.custom_schedule_enabled && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11.5px] font-semibold text-slate-700 mb-1">Duty Start Time</label>
                <input
                  type="time"
                  value={form.shift_start_time}
                  onChange={(e) => setForm((f) => ({ ...f, shift_start_time: e.target.value }))}
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-[11.5px] font-semibold text-slate-700 mb-1">Duty End Time</label>
                <input
                  type="time"
                  value={form.shift_end_time}
                  onChange={(e) => setForm((f) => ({ ...f, shift_end_time: e.target.value }))}
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-[11.5px] font-semibold text-slate-700 mb-1">Daily Working Hours</label>
                <input
                  type="number" min={1} max={24} step={0.5} placeholder="8"
                  value={form.standard_working_hours}
                  onChange={(e) => setForm((f) => ({ ...f, standard_working_hours: e.target.value }))}
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-mono"
                />
              </div>
            </div>
          )}
        </div>

        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          Changing employment status never deletes previous attendance, leave, overtime, or salary history.
        </p>

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-700">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="px-4 py-2 text-xs font-semibold rounded-md border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 text-xs font-semibold rounded-md bg-[#1B365D] text-white hover:bg-[#142a49] dark:bg-sky-600 dark:hover:bg-sky-500 disabled:opacity-60 cursor-pointer"
          >
            {saving ? 'Saving Changes...' : 'Save Changes'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
