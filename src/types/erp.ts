export type NavModuleId =
  | 'dashboard'
  | 'customers'
  | 'customer-profile'
  | 'job-orders'
  | 'invoices'
  | 'payments'
  | 'customer-ledger'
  | 'products'
  | 'machines'
  | 'expenses'
  | 'purchases'
  | 'suppliers'
  | 'employees'
  | 'attendance'
  | 'salaries'
  | 'reports'
  | 'settings'
  | 'backups'
  | 'users';

export type JobOrderStatus =
  | 'Pending'
  | 'Assigned'
  | 'In Production'
  | 'On Hold'
  | 'Completed'
  | 'Ready for Delivery'
  | 'Delivered'
  | 'Cancelled';

export type InvoiceStatus = 'Unpaid' | 'Partially Paid' | 'Paid' | 'Cancelled';

export interface Role {
  id: number;
  name: string;
  description: string;
  is_system: number;
  permissions: string[];
}

export interface AuthUser {
  id: number;
  username: string;
  full_name: string;
  email: string;
  role_id: number;
  role_name: string;
  permissions: string[];
  is_active: number;
  last_login_at: string | null;
  created_at: string;
}

export interface Customer {
  id: number;
  customer_code: string;
  name: string;
  company_name: string;
  mobile: string;
  whatsapp: string;
  email?: string;
  address: string;
  customer_type: 'Corporate' | 'Commercial' | 'Agency' | 'Walk-in' | 'Educational' | 'Government';
  opening_balance: number;
  notes: string;
  registration_date: string;
  is_active: number;
  created_at: string;
  updated_at: string;
  total_invoiced?: number;
  total_paid?: number;
  total_adjustments?: number;
  pending_balance?: number;
  job_order_count?: number;
  payment_status?: string;
}

export interface ProductionExtraField {
  label: string;
  value: string;
}

export type CustomProductionFieldType = 'text' | 'number' | 'dropdown' | 'date' | 'textarea';

export interface CustomProductionField {
  id: number;
  label: string;
  field_type: CustomProductionFieldType;
  placeholder: string;
  options: string[];
  created_at?: string;
  updated_at?: string;
}

export interface JobOrderItem {
  id?: number;
  job_order_id?: number;
  product_id: number | null;
  product_category: string;
  product_name: string;
  quantity: number;
  custom_width: string;
  custom_height: string;
  unit: string;
  paper_type: string;
  gsm: string;
  paper_size: string;
  printing_colours: string;
  printing_sides: string;
  machine_id: number | null;
  machine_name?: string;
  finishing: string;
  special_instructions: string;
  extra_fields?: ProductionExtraField[];
  unit_rate: number;
  line_total: number;
}

export interface JobOrder {
  id: number;
  order_number: string;
  customer_id: number;
  customer_name?: string;
  customer_company?: string;
  customer_mobile?: string;
  customer_address?: string;
  product_id: number | null;
  product_category?: string;
  product_name: string;
  paper_type: string;
  gsm: string;
  paper_size: string;
  colour: string;
  printing_sides?: string;
  custom_width?: string;
  custom_height?: string;
  unit?: string;
  finishing: string;
  quantity: number;
  unit_price: number;
  subtotal?: number;
  discount_amount?: number;
  total_amount: number;
  advance_received?: number;
  total_paid?: number;
  remaining_balance?: number;
  machine_id?: number | null;
  machine_name?: string;
  assigned_operator?: string;
  status: JobOrderStatus;
  priority: 'Normal' | 'Urgent' | 'High';
  order_date: string;
  due_date: string;
  notes: string;
  created_at: string;
  updated_at?: string;
  items?: JobOrderItem[];
  payments?: Payment[];
  slip_count?: number;
  invoice_id?: number | null;
  invoice_number?: string | null;
  financials_restricted?: boolean;
  payment_status?: string;
}

/**
 * Strictly production-only machine slip payload.
 * Never contains pricing, unit rates, totals, balances, profit, or payments.
 */
export interface MachineSlip {
  id: number;
  slip_number: string;
  job_order_id: number;
  order_number: string;
  customer_name: string;
  customer_company?: string;
  machine_id: number | null;
  machine_name: string;
  operator_name: string;
  slip_date: string;
  delivery_date: string;
  production_notes: string;
  reprint_count: number;
  created_by: string;
  created_at: string;
  items: Array<{
    product_name: string;
    quantity: number;
    unit: string;
    product_size: string;
    paper_type: string;
    gsm: string;
    paper_size: string;
    printing_colours: string;
    printing_sides: string;
    finishing: string;
    special_instructions: string;
  }>;
}

export interface ProductionHistoryEntry {
  id: number;
  job_order_id: number;
  previous_status: string;
  new_status: string;
  machine_id: number | null;
  machine_name: string;
  changed_by: string;
  notes: string;
  created_at: string;
}

export interface InvoiceSpecField {
  label: string;
  value: string;
  source?: 'job_order' | 'custom';
}

export interface InvoiceItem {
  id?: number;
  invoice_id?: number;
  product_id: number | null;
  product_name: string;
  description: string;
  quantity: number;
  unit: string;
  unit_rate: number;
  line_total: number;
  spec_fields?: InvoiceSpecField[];
  spec_fields_json?: string;
}

export interface Invoice {
  id: number;
  invoice_number: string;
  customer_id: number;
  customer_name?: string;
  customer_company?: string;
  customer_mobile?: string;
  customer_address?: string;
  job_order_id: number | null;
  order_number?: string;
  invoice_date: string;
  due_date: string;
  subtotal: number;
  tax_amount: number;
  discount_amount: number;
  total_amount: number;
  advance_amount?: number;
  payment_count?: number;
  paid_amount: number;
  status: InvoiceStatus;
  notes: string;
  created_at: string;
  items?: InvoiceItem[];
  payments?: Payment[];
  product_summary?: string;
}

export interface Payment {
  id: number;
  receipt_number: string;
  customer_id: number;
  customer_name?: string;
  customer_company?: string;
  customer_mobile?: string;
  invoice_id: number | null;
  invoice_number?: string;
  job_order_id?: number | null;
  order_number?: string;
  payment_type?: 'Advance' | 'Payment' | string;
  payment_date: string;
  amount: number;
  method: string;
  reference_no: string;
  notes: string;
  created_at: string;
}

export interface LedgerAdjustment {
  id: number;
  adjustment_number: string;
  customer_id: number;
  adjustment_date: string;
  type: 'Debit' | 'Credit';
  amount: number;
  reason: string;
  created_by: string;
  created_at: string;
}

export interface Expense {
  id: number;
  expense_number: string;
  category: string;
  title: string;
  vendor: string;
  amount: number;
  payment_method: string;
  expense_date: string;
  notes: string;
  created_at: string;
}

export interface ExpenseCategory {
  id: number;
  name: string;
  description: string;
  is_active: number;
}

export interface PaymentMethodConfig {
  id: number;
  name: string;
  is_active: number;
}

export interface Supplier {
  id: number;
  supplier_code: string;
  name: string;
  company_name: string;
  phone: string;
  category: string;
  address: string;
  opening_balance: number;
  notes?: string;
  is_active: number;
  created_at: string;
  total_purchased?: number;
  total_paid?: number;
  pending_payable?: number;
  purchases_count?: number;
  payments_count?: number;
  assigned_products_count?: number;
  payment_status?: string;
}

export interface SupplierProduct {
  id: number;
  supplier_id: number;
  product_id: number;
  catalog_product_id?: number;
  product_code?: string;
  product_name: string;
  category_id?: number | null;
  category_name?: string;
  product_unit?: string;
  product_base_rate?: number;
  product_description?: string;
  product_is_active?: number;
  supplier_sku: string;
  default_unit: string;
  default_unit_cost: number | null;
  effective_unit?: string;
  effective_unit_cost?: number;
  notes: string;
  is_active: number;
  created_at?: string;
  updated_at?: string;
}

export interface PurchaseItem {
  id?: number;
  purchase_id?: number;
  product_id?: number | null;
  supplier_catalog_id?: number | null;
  item_name: string;
  quantity: number;
  unit: string;
  unit_cost: number;
  line_total: number;
}

export interface Purchase {
  id: number;
  purchase_number: string;
  supplier_id: number;
  supplier_name?: string;
  item_description: string;
  quantity: number;
  unit_cost: number;
  subtotal?: number;
  additional_charges?: number;
  discount_amount?: number;
  total_amount: number;
  paid_amount: number;
  remaining_amount: number;
  purchase_date: string;
  status: 'Received' | 'Ordered' | 'Pending' | 'Cancelled';
  notes: string;
  linked_payments_count?: number;
  items?: PurchaseItem[];
  payments?: SupplierPayment[];
  payment_status?: string;
}

export interface SupplierPayment {
  id: number;
  payment_number: string;
  supplier_id: number;
  purchase_id: number | null;
  purchase_number?: string;
  payment_date: string;
  amount: number;
  method: string;
  reference_no: string;
  notes: string;
}

export interface SupplierLedgerEntry {
  id: string;
  date: string;
  ref_number: string;
  entry_type: 'Opening Balance' | 'Purchase' | 'Payment';
  description: string;
  debit: number;
  credit: number;
  balance: number;
}

export type EmploymentStatus = 'Active' | 'Inactive' | 'On Leave' | 'Resigned' | 'Terminated';
export type EmployeeDocType = 'CNIC' | 'Photo' | 'Appointment Letter' | 'Other';

export interface EmployeeDocument {
  id: number;
  employee_id: number;
  doc_type: EmployeeDocType;
  title: string;
  file_name: string;
  mime_type: string;
  file_size: number;
  notes: string;
  uploaded_by: string;
  created_at: string;
  updated_at: string;
}

export interface Employee {
  id: number;
  employee_code: string;
  full_name: string;
  father_name?: string;
  designation: string;
  department: string;
  phone: string;
  email?: string;
  cnic?: string;
  date_of_birth?: string;
  address?: string;
  monthly_salary: number;
  salary_type?: 'Monthly' | 'Daily' | 'Hourly' | 'Contract';
  emergency_contact?: string;
  notes?: string;
  joining_date: string;
  is_active: number;
  employment_status?: EmploymentStatus;
  photo_data_url?: string;
  has_photo?: boolean;
  photo_updated_at?: string | null;
  documents_count?: number;
  pii_restricted?: boolean;
  custom_schedule_enabled?: number;
  shift_start_time?: string;
  shift_end_time?: string;
  break_duration_minutes?: number | null;
  grace_period_minutes?: number | null;
  standard_working_hours?: number | null;
  // Individual policy overrides (null = inherit global setting)
  custom_policy_enabled?: number;
  weekly_holidays?: string | null;
  working_days_per_month?: number | null;
  overtime_divisor?: number | null;
  late_deduction_divisor?: number | null;
  paid_leave_deducts_salary?: number | null;
  unpaid_leave_deducts_daily?: number | null;
  late_deduction_mode?: 'per_minute' | 'per_hour' | 'repeated_late' | 'none' | null;
  late_rate_per_minute?: number | null;
  late_rate_per_hour?: number | null;
  repeated_late_count?: number | null;
  repeated_late_penalty_days?: number | null;
  overtime_normal_multiplier?: number | null;
  overtime_holiday_multiplier?: number | null;
  overtime_normal_rate?: number | null;
  overtime_holiday_rate?: number | null;
  casual_leave_quota?: number | null;
  sick_leave_quota?: number | null;
  annual_leave_quota?: number | null;
  half_day_deduction_factor?: number | null;
  default_bonus?: number | null;
  default_other_deduction?: number | null;
  linked_user_id?: number | null;
  salary_restricted?: boolean;
}

export type LeaveCategory = 'Paid' | 'Unpaid' | 'Casual' | 'Sick' | 'Annual' | 'Half-Day';
export type LateDeductionMode = 'per_minute' | 'per_hour' | 'repeated_late' | 'none';
export type SalaryApprovalStatus = 'Draft' | 'Approved' | 'Finalized';

export interface LeaveRequest {
  id: number;
  employee_id: number;
  employee_code?: string;
  employee_name?: string;
  designation?: string;
  department?: string;
  leave_category: LeaveCategory;
  pay_type: 'Paid' | 'Unpaid';
  start_date: string;
  end_date: string;
  total_days: number;
  reason: string;
  status: 'Pending' | 'Approved' | 'Rejected';
  approved_by: string;
  approved_at: string | null;
  rejection_reason: string;
  created_by: string;
  created_at: string;
  updated_at?: string;
}

export interface LeaveBalanceSummary {
  year: number;
  casual: { quota: number; used: number; remaining: number };
  sick: { quota: number; used: number; remaining: number };
  annual: { quota: number; used: number; remaining: number };
  paid_total: number;
  unpaid_total: number;
  half_day_total: number;
  pending_count: number;
}

export interface OvertimeRecord {
  id: number;
  employee_id: number;
  employee_code?: string;
  employee_name?: string;
  designation?: string;
  department?: string;
  ot_date: string;
  day_type: 'Normal' | 'Holiday';
  ot_hours: number;
  ot_rate: number;
  ot_amount: number;
  source: 'Attendance' | 'Manual';
  status: 'Pending' | 'Approved' | 'Rejected';
  notes: string;
  approved_by: string;
  approved_at: string | null;
  created_by: string;
  created_at: string;
  updated_at?: string;
}

export interface EmployeeAdvance {
  id: number;
  employee_id: number;
  employee_code?: string;
  employee_name?: string;
  advance_date: string;
  month_key: string;
  entry_type?: 'Advance' | 'Deduction' | 'Bonus';
  amount: number;
  deducted_in_salary_id: number | null;
  payment_method: string;
  status: 'Pending' | 'Approved' | 'Deducted' | 'Cancelled';
  reason: string;
  approved_by: string;
  created_by: string;
  created_at: string;
}

export interface HrDashboardSummary {
  date: string;
  month: string;
  total_employees: number;
  present_employees: number;
  absent_employees: number;
  late_employees: number;
  employees_on_leave: number;
  half_day_employees: number;
  monthly_payroll: number;
  monthly_payroll_paid: number;
  total_overtime_amount: number;
  total_overtime_hours: number;
  total_deductions: number;
  pending_salary_approvals: number;
  pending_leaves: number;
  pending_overtime: number;
}

export interface UnifiedHistoryEvent {
  id: string;
  category: 'profile' | 'salary' | 'attendance' | 'leave' | 'overtime' | 'advance' | 'loan' | 'settings';
  action: string;
  title: string;
  old_value?: string;
  new_value?: string;
  admin_name: string;
  date: string;
  reason: string;
}

export interface AttendanceEditLog {
  id: number;
  attendance_id: number | null;
  employee_id: number;
  attendance_date: string;
  previous_status: string;
  new_status: string;
  previous_check_in: string;
  new_check_in: string;
  previous_check_out: string;
  new_check_out: string;
  reason: string;
  edited_by: string;
  edited_at: string;
}

export interface AttendanceRecord {
  id: number;
  employee_id: number;
  attendance_date: string;
  status: 'Present' | 'Absent' | 'Half Day' | 'Leave' | 'Holiday';
  leave_type: 'None' | 'Paid' | 'Unpaid';
  check_in: string;
  check_out: string;
  late_minutes?: number;
  early_departure_minutes?: number;
  overtime_minutes?: number;
  work_minutes?: number;
  break_minutes?: number;
  is_manual_edit?: number;
  last_edited_by?: string;
  last_edited_at?: string | null;
  edit_reason?: string;
  notes: string;
  marked_by?: string;
  updated_at?: string;
}

export interface AttendanceDailyRow {
  employee_id: number;
  employee_code: string;
  full_name: string;
  designation: string;
  department: string;
  phone: string;
  salary_type?: 'Monthly' | 'Daily' | 'Contract';
  is_active: number;
  custom_schedule_enabled?: number;
  shift_start_time?: string | null;
  shift_end_time?: string | null;
  break_duration_minutes?: number | null;
  grace_period_minutes?: number | null;
  standard_working_hours?: number | null;
  attendance_id: number | null;
  attendance_date: string | null;
  status: 'Present' | 'Absent' | 'Half Day' | 'Leave' | 'Holiday' | null;
  leave_type: 'None' | 'Paid' | 'Unpaid' | null;
  check_in: string | null;
  check_out: string | null;
  late_minutes?: number | null;
  early_departure_minutes?: number | null;
  overtime_minutes?: number | null;
  work_minutes?: number | null;
  break_minutes?: number | null;
  is_manual_edit?: number | null;
  last_edited_by?: string | null;
  last_edited_at?: string | null;
  edit_reason?: string | null;
  notes: string | null;
  marked_by?: string | null;
  updated_at?: string | null;
}

export interface AttendanceDashboardSummary {
  date: string;
  total_employees: number;
  present: number;
  absent: number;
  on_leave: number;
  paid_leave: number;
  unpaid_leave: number;
  half_day: number;
  holiday: number;
  marked_total: number;
  unmarked: number;
  late_count?: number;
  overtime_count?: number;
  checked_in_now?: number;
  manual_edit_count?: number;
}

export interface AttendanceMonthSummary {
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
  totalWorkMinutes?: number;
  totalOvertimeMinutes?: number;
  totalLateMinutes?: number;
  totalEarlyDepartureMinutes?: number;
  lateDays?: number;
  earlyDepartureDays?: number;
  overtimeDays?: number;
}

export interface AttendanceMonthlyEmployee {
  employee: {
    id: number;
    employee_code: string;
    full_name: string;
    designation: string;
    department: string;
    salary_type?: 'Monthly' | 'Daily' | 'Contract';
    is_active: number;
    custom_schedule_enabled?: number;
    shift_start_time?: string | null;
    shift_end_time?: string | null;
    break_duration_minutes?: number | null;
    grace_period_minutes?: number | null;
    standard_working_hours?: number | null;
  };
  summary: AttendanceMonthSummary;
  records_by_date: Record<string, AttendanceRecord>;
}

export interface AttendanceMonthlyResponse {
  month: string;
  month_label: string;
  from: string;
  to: string;
  days_in_month: number;
  employees: AttendanceMonthlyEmployee[];
  totals: {
    present: number;
    absent: number;
    half_day: number;
    paid_leave: number;
    unpaid_leave: number;
    holiday: number;
    late_days?: number;
    overtime_minutes?: number;
    work_minutes?: number;
  };
}

export interface LateAttendanceRecord {
  id?: number;
  attendance_date: string;
  status: string;
  check_in: string;
  check_out?: string;
  late_minutes: number;
  overtime_minutes?: number;
  notes?: string;
  month_key?: string;
}

export interface SalaryAdjustmentChange {
  field: string;
  label: string;
  previous: string | number;
  next: string | number;
}

export interface SalaryAdjustmentLog {
  id: number;
  salary_id: number;
  employee_id: number;
  month_label: string;
  month_key: string;
  action: 'CREATE' | 'UPDATE' | 'LATE_OVERRIDE' | 'OT_OVERRIDE' | 'LEAVE_OVERRIDE' | string;
  changes_json: string;
  changes?: SalaryAdjustmentChange[];
  previous_net_salary: number;
  new_net_salary: number;
  previous_late_deduction: number;
  new_late_deduction: number;
  previous_ot_amount: number;
  new_ot_amount: number;
  previous_leave_deduction: number;
  new_leave_deduction: number;
  reason: string;
  edited_by: string;
  edited_at: string;
}

export interface AttendanceSalaryPreview {
  employee_id: number;
  month: string;
  month_label: string;
  salary_type: 'Monthly' | 'Daily' | 'Hourly' | 'Contract';
  base_rate: number;
  working_days: number;
  standard_hours?: number;
  summary: AttendanceMonthSummary;
  late_records?: LateAttendanceRecord[];
  approved_overtime?: {
    normal_hours: number;
    normal_rate: number;
    normal_amount: number;
    holiday_hours: number;
    holiday_rate: number;
    holiday_amount: number;
    total_hours: number;
    total_amount: number;
    record_count: number;
  };
  pending_advances_total?: number;
  resolved_policy?: Record<string, unknown>;
  defaults?: {
    dailySalary: number;
    hourlyRate: number;
    salaryDivisor?: number;
    overtimeDivisor?: number;
    lateDeductionDivisor?: number;
    leaveDeductionDays?: number;
    lateDeductionMode?: LateDeductionMode;
    lateDays?: number;
    lateRatePerMinute: number;
    lateRatePerHour?: number;
    lateMinutes: number;
    lateDeduction: number;
    otHours: number;
    otRate: number;
    otAmount: number;
    normalOtHours?: number;
    normalOtRate?: number;
    normalOtAmount?: number;
    holidayOtHours?: number;
    holidayOtRate?: number;
    holidayOtAmount?: number;
    paidLeaveDays: number;
    unpaidLeaveDays: number;
    leaveDeduction: number;
    absentHalfDeduction: number;
    bonus?: number;
    advanceAmount?: number;
    loanId?: number | null;
    loanDeduction?: number;
    otherDeductions?: number;
    netSalary: number;
  };
  active_loan?: EmployeeLoan | null;
  calculation: {
    salaryType: 'Monthly' | 'Daily' | 'Hourly' | 'Contract';
    dailyRate: number;
    hourlyRate?: number;
    lateRatePerMinute?: number;
    effectivePaidDays: number;
    unpaidDayUnits: number;
    attendanceDeduction: number;
    earnedPayable: number;
    lateMinutes?: number;
    lateDeduction?: number;
    otHours?: number;
    otRate?: number;
    otAmount?: number;
    leaveDeduction?: number;
    absentHalfDeduction?: number;
    otherAllowances?: number;
    otherDeductions?: number;
    netPayable: number;
    remainingSalary: number;
    status: 'Paid' | 'Partially Paid' | 'Pending';
  };
}

export interface SalaryPayment {
  id: number;
  employee_id: number;
  employee_code?: string;
  employee_name?: string;
  employee_photo_data_url?: string;
  designation?: string;
  department?: string;
  month_label: string;
  month_key?: string;
  salary_type?: 'Monthly' | 'Daily' | 'Hourly' | 'Contract';
  working_days?: number;
  present_days?: number;
  absent_days?: number;
  half_days?: number;
  paid_leave_days?: number;
  unpaid_leave_days?: number;
  holiday_days?: number;
  late_days?: number;
  late_minutes?: number;
  late_deduction_mode?: LateDeductionMode | string;
  late_deduction_rate?: number;
  late_deduction?: number;
  late_deduction_manual?: number;
  ot_hours?: number;
  ot_rate?: number;
  ot_amount?: number;
  ot_manual?: number;
  normal_ot_hours?: number;
  normal_ot_rate?: number;
  normal_ot_amount?: number;
  holiday_ot_hours?: number;
  holiday_ot_rate?: number;
  holiday_ot_amount?: number;
  leave_deduction?: number;
  leave_deduction_manual?: number;
  other_allowances?: number;
  other_deductions?: number;
  attendance_deduction?: number;
  calculated_payable?: number;
  manual_adjustment?: number;
  adjustment_reason?: string;
  base_salary: number;
  advance_amount: number;
  loan_id?: number | null;
  loan_deduction?: number;
  loan_deduction_manual?: number;
  deductions: number;
  bonus: number;
  net_salary?: number;
  amount: number;
  remaining_salary: number;
  payment_date: string;
  payment_method: string;
  status: 'Paid' | 'Partially Paid' | 'Pending';
  payment_status?: 'Paid' | 'Partially Paid' | 'Pending' | 'Unpaid';
  approval_status?: SalaryApprovalStatus;
  is_locked?: number;
  approved_by?: string;
  approved_at?: string | null;
  finalized_by?: string;
  finalized_at?: string | null;
  locked_by?: string;
  locked_at?: string | null;
  policy_snapshot_json?: string;
  notes: string;
  created_at?: string;
  updated_at?: string;
}

export type LoanTransactionType =
  | 'Loan Issued'
  | 'Salary Deduction'
  | 'Cash Repayment'
  | 'Installment Adjustment';

export interface EmployeeLoan {
  id: number;
  loan_code: string;
  employee_id: number;
  employee_code?: string;
  employee_name?: string;
  loan_amount: number;
  monthly_installment: number;
  total_repaid: number;
  outstanding_balance: number;
  issue_date: string;
  reason: string;
  notes: string;
  payment_method: string;
  status: 'Active' | 'Completed';
  cashbook_entry_id: number | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface EmployeeLoanTransaction {
  id: number;
  tx_ref: string;
  loan_id: number;
  loan_code?: string;
  employee_id: number;
  tx_date: string;
  tx_type: LoanTransactionType;
  amount: number;
  payment_method: string;
  description: string;
  notes: string;
  balance_after: number;
  related_salary_id: number | null;
  related_cashbook_id: number | null;
  related_journal_id: number | null;
  reversal_of_tx_id: number | null;
  is_reversed: number;
  created_by: string;
  created_at: string;
}

export interface CashbookEntry {
  id: number;
  entry_ref: string;
  entry_date: string;
  direction: 'Cash In' | 'Cash Out';
  category: string;
  amount: number;
  payment_method: string;
  reference_type: string;
  reference_id: number | null;
  employee_id: number | null;
  description: string;
  notes: string;
  is_reversed: number;
  reversal_of_id: number | null;
  created_by: string;
  created_at: string;
}

export interface AccountingJournalEntry {
  id: number;
  journal_ref: string;
  entry_date: string;
  source_type: string;
  source_id: number | null;
  employee_id: number | null;
  debit_account: string;
  credit_account: string;
  amount: number;
  description: string;
  is_reversed: number;
  reversal_of_id: number | null;
  created_by: string;
  created_at: string;
}

export interface EmployeeLoanDashboardData {
  employee: { id: number; employee_code: string; full_name: string; monthly_salary: number };
  active_loan: EmployeeLoan | null;
  loans: EmployeeLoan[];
  summary: {
    total_loan_amount: number;
    total_repaid: number;
    remaining_balance: number;
    monthly_installment: number;
    status: 'Active' | 'Completed' | 'None';
    progress_percent: number;
    issue_date: string | null;
    next_expected_installment: string | null;
    active_loan_count: number;
    completed_loan_count: number;
  };
  transactions: EmployeeLoanTransaction[];
  cashbook_entries: CashbookEntry[];
  journal_entries: AccountingJournalEntry[];
  accounting_reconciliation: {
    loan_balance: number;
    receivable_ledger_balance: number;
    matches: boolean;
  };
}

export interface SalaryDetailsData {
  salary: SalaryPayment;
  employee: Employee;
  adjustment_logs: SalaryAdjustmentLog[];
  late_records: LateAttendanceRecord[];
  attendance_summary: AttendanceMonthSummary;
}

export interface EmployeeLateHistoryData {
  employee: Employee;
  late_records: LateAttendanceRecord[];
  salary_late_history: Array<{
    salary_id: number;
    month_label: string;
    month_key: string;
    late_minutes: number;
    late_deduction_rate: number;
    late_deduction: number;
    late_deduction_manual: number;
    payment_date: string;
    updated_at?: string;
  }>;
  totals: {
    total_late_days: number;
    total_late_minutes: number;
    total_late_deduction: number;
  };
}

export interface LedgerEntry {
  id: string;
  date: string;
  ref_number: string;
  entry_type:
    | 'Opening Balance'
    | 'Job Order'
    | 'Invoice'
    | 'Payment'
    | 'Debit Adjustment'
    | 'Credit Adjustment';
  description: string;
  debit: number;
  credit: number;
  balance: number;
  is_memo?: boolean;
}

export interface CustomerProfileData {
  customer: Customer;
  summary: {
    opening_balance: number;
    total_sales: number;
    total_invoiced: number;
    total_payments: number;
    total_debit_adjustments: number;
    total_credit_adjustments: number;
    pending_balance: number;
    active_orders: number;
    completed_orders: number;
  };
  job_orders: JobOrder[];
  invoices: Invoice[];
  payments: Payment[];
  machine_slips: MachineSlip[];
  adjustments: LedgerAdjustment[];
  ledger: LedgerEntry[];
  monthly_sales: Array<{ month: string; sales: number; payments: number }>;
}

export interface CompanySettings {
  company_name: string;
  tagline: string;
  logo_url: string;
  address: string;
  phone: string;
  whatsapp: string;
  email: string;
  ntn_number: string;
  invoice_footer: string;
  currency: string;
  date_format: string;
  prefix_customer: string;
  prefix_job_order: string;
  prefix_invoice: string;
  prefix_payment: string;
  prefix_expense: string;
  prefix_purchase: string;
  prefix_machine_slip?: string;
  prefix_adjustment?: string;
  prefix_supplier_payment?: string;
  theme: 'light' | 'slate';
  default_printer: string;
  db_mode: string;
  lan_server_port: string;
  attendance_office_start?: string;
  attendance_office_end?: string;
  attendance_break_minutes?: string;
  attendance_grace_minutes?: string;
  attendance_standard_hours?: string;
  // Extended Employee & Payroll Global Settings
  salary_default_type?: string;
  salary_working_days?: string;
  overtime_divisor?: string;
  late_deduction_divisor?: string;
  leave_deduction_days?: string;
  attendance_weekly_holidays?: string;
  late_deduction_enabled?: string;
  late_deduction_mode?: string;
  late_rate_per_minute?: string;
  late_rate_per_hour?: string;
  repeated_late_count?: string;
  repeated_late_penalty_days?: string;
  overtime_enabled?: string;
  overtime_normal_multiplier?: string;
  overtime_holiday_multiplier?: string;
  overtime_normal_rate_override?: string;
  overtime_holiday_rate_override?: string;
  overtime_require_approval?: string;
  leave_casual_annual_quota?: string;
  leave_sick_annual_quota?: string;
  leave_annual_quota?: string;
  leave_paid_deducts_salary?: string;
  leave_unpaid_deducts_daily?: string;
  half_day_deduction_factor?: string;
  half_day_hours_threshold?: string;
  bonus_default_enabled?: string;
  bonus_default_amount?: string;
  bonus_default_label?: string;
  advance_salary_enabled?: string;
  advance_max_percent?: string;
  advance_auto_deduct?: string;
  other_deduction_default_label?: string;
  other_deduction_default_amount?: string;
  salary_require_approval?: string;
}

export type MasterDataKey =
  | 'machine_categories'
  | 'machines'
  | 'product_categories'
  | 'products'
  | 'supplier_categories'
  | 'supplier_products'
  | 'paper_types'
  | 'gsm_options'
  | 'paper_sizes'
  | 'printing_colours'
  | 'finishing_options'
  | 'units';

export interface MasterDataRecord {
  id: number;
  name: string;
  code?: string;
  description?: string;
  category_id?: number | null;
  category_name?: string;
  model?: string;
  capacity?: string;
  status?: string;
  assigned_operator?: string;
  notes?: string;
  active_orders_count?: number;
  total_orders_count?: number;
  usage_count?: number;
  base_rate?: number;
  unit?: string;
  default_paper_type?: string;
  default_gsm?: string;
  default_paper_size?: string;
  default_colour?: string;
  default_finishing?: string;
  default_printing_sides?: string;
  extra_fields?: Array<{ label: string; value: string }>;
  gsm_value?: number;
  dimensions?: string;
  is_active: number;
  created_at: string;
}

export interface GlobalSearchResult {
  type: 'customer' | 'product' | 'job_order' | 'invoice' | 'machine_slip' | 'payment';
  id: number;
  ref: string;
  title: string;
  subtitle: string;
  meta: string;
  customer_id?: number;
  job_order_id?: number;
}

export interface DashboardData {
  financials_restricted?: boolean;
  kpis: {
    total_sales: number;
    payments_received: number;
    pending_receivables: number;
    total_expenses: number;
    active_job_orders: number;
    total_customers: number;
    monthly_profit: number;
    current_month_sales: number;
    current_month_expenses: number;
    current_month_purchases?: number;
  };
  monthly_overview: Array<{
    month: string;
    sales: number;
    expenses: number;
    purchases?: number;
    payments: number;
    profit: number;
  }>;
  job_status_breakdown: Array<{
    status: string;
    count: number;
    amount: number;
  }>;
  recent_orders: JobOrder[];
  notifications: Array<{
    id: string;
    title: string;
    detail: string;
    severity: 'info' | 'warning' | 'urgent';
    date: string;
  }>;
}

export interface AuditLog {
  id: number;
  user_id: number | null;
  username: string;
  action: string;
  entity_type: string;
  entity_id: string;
  details: string;
  created_at: string;
}

export interface BackupRecord {
  id: number;
  filename: string;
  size_bytes: number;
  created_by: string;
  notes: string;
  created_at: string;
}

export interface SystemHealth {
  ok: boolean;
  db_engine: string;
  db_path: string;
  db_connected: boolean;
  db_size_bytes: number;
  app_version: string;
  table_counts: Record<string, number>;
  timestamp: string;
}

export interface PermissionDef {
  id: number;
  code: string;
  module: string;
  label: string;
}

export interface DocumentSequence {
  seq_key: string;
  label?: string;
  prefix: string;
  last_value: number;
  padding: number;
  separator: '-' | '/' | '';
  include_year: number;
  updated_at?: string;
}

export interface IntegrityCheckResult {
  ok: boolean;
  status: string;
  checked_at: string;
  size_bytes: number;
}

export interface BackupVerificationResult {
  ok: boolean;
  status: string;
  size_bytes: number;
  tables: string[];
  counts: Record<string, number>;
}

export interface AutoBackupConfig {
  enabled: boolean;
  interval_hours: number;
  last_run: string;
}

export interface LanInfo {
  app_version: string;
  port: number;
  hostname: string;
  platform: string;
  lan_urls: string[];
  local_url: string;
  db_path: string;
  db_size_bytes: number;
  integrity: IntegrityCheckResult;
}

export interface AnalyticsReportData {
  period: { preset: string; label: string; from: string; to: string };
  accounting_note: string;
  summary: {
    total_sales: number;
    invoice_count: number;
    total_payments: number;
    payment_count: number;
    outstanding_receivables: number;
    total_expenses: number;
    total_purchases: number;
    supplier_paid_in_period: number;
    total_salaries: number;
    net_profit: number;
    net_cash_flow: number;
  };
  customer_sales: Array<{
    id: number;
    customer_code: string;
    name: string;
    company_name: string;
    invoice_count: number;
    sales: number;
    paid: number;
    unpaid: number;
  }>;
  product_sales: Array<{
    product_name: string;
    total_qty: number;
    invoice_count: number;
    revenue: number;
  }>;
  machine_orders: Array<{
    machine_name: string;
    order_count: number;
    total_qty: number;
    active_count: number;
  }>;
  job_status_breakdown: Array<{
    status: string;
    count: number;
    value: number;
  }>;
  salary_breakdown: Array<{
    employee_code: string;
    full_name: string;
    designation: string;
    month_label: string;
    base_salary: number;
    bonus: number;
    advance_amount: number;
    deductions: number;
    paid_amount: number;
    remaining_salary: number;
    payment_date: string;
    status: string;
  }>;
  supplier_purchases: Array<{
    supplier_code: string;
    company_name: string;
    name: string;
    purchase_count: number;
    total_purchased: number;
    total_paid: number;
    pending: number;
  }>;
  payment_methods: Array<{
    method: string;
    count: number;
    total: number;
  }>;
  pending_invoices: Array<{
    id: number;
    customer_id: number;
    invoice_number: string;
    invoice_date: string;
    due_date: string;
    total_amount: number;
    paid_amount: number;
    balance: number;
    status: 'Unpaid' | 'Partially Paid';
    payment_count?: number;
    is_overdue?: boolean;
    days_overdue?: number;
    customer_code: string;
    customer_name: string;
    customer_company?: string;
    customer_mobile: string;
  }>;
  expense_by_category: Array<{
    category: string;
    count: number;
    total: number;
  }>;
  expenses_list: Array<{
    expense_number: string;
    expense_date: string;
    category: string;
    title: string;
    vendor: string;
    payment_method: string;
    amount: number;
  }>;
  purchases_list: Array<{
    purchase_number: string;
    purchase_date: string;
    company_name: string;
    supplier_name: string;
    item_description: string;
    quantity: number;
    unit_cost: number;
    total_amount: number;
    paid_amount: number;
    remaining_amount: number;
    status: string;
  }>;
  daily_sales: Array<{
    label: string;
    sales: number;
  }>;
}

