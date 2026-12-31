import { z } from 'zod';

export const JOB_ORDER_STATUS_ENUM = z.enum([
  'Pending',
  'Assigned',
  'In Production',
  'On Hold',
  'Completed',
  'Ready for Delivery',
  'Delivered',
  'Cancelled',
]);

export const INVOICE_STATUS_ENUM = z.enum([
  'Unpaid',
  'Partially Paid',
  'Paid',
  'Cancelled',
]);

export const setupAdminSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters')
    .max(40, 'Username is too long')
    .regex(/^[a-zA-Z0-9._-]+$/, 'Username may only contain letters, numbers, dots, underscores, or hyphens'),
  full_name: z.string().trim().min(2, 'Full name is required').max(80),
  email: z.string().trim().email('Enter a valid email').or(z.literal('')).default(''),
  password: z.string().min(6, 'Password must be at least 6 characters').max(128),
});

export const loginSchema = z.object({
  username: z.string().trim().min(1, 'Username is required').max(60),
  password: z.string().min(1, 'Password is required').max(128),
});

export const customerSchema = z.object({
  name: z.string().trim().min(2, 'Customer name is required').max(120),
  company_name: z.string().trim().max(160).default(''),
  mobile: z.string().trim().min(6, 'Mobile number is required').max(30),
  whatsapp: z.string().trim().max(30).default(''),
  email: z.string().trim().email('Please enter a valid email address').or(z.literal('')).default(''),
  address: z.string().trim().max(300).default(''),
  customer_type: z
    .enum(['Corporate', 'Commercial', 'Agency', 'Walk-in', 'Educational', 'Government'])
    .optional(),
  opening_balance: z.coerce.number().finite().min(-100_000_000).max(100_000_000).default(0),
  notes: z.string().trim().max(1000).default(''),
  registration_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Registration date must be YYYY-MM-DD')
    .optional(),
  is_active: z.coerce.number().int().min(0).max(1).default(1),
});

export const PREDEFINED_PRODUCTION_FIELD_NAMES = [
  'Lamination Type',
  'Binding Type',
  'Cover GSM',
  'Inside Paper GSM',
  'Cover Paper Type',
  'Paper Colour',
  'Folding Type',
  'Cutting Size',
  'Final Size',
  'Design Type',
  'Number of Pages',
  'Number of Plates',
  'Number of Colours',
  'UV Coating',
  'Spot UV',
  'Foiling',
  'Embossing',
  'Debossing',
  'Die Cutting',
  'Perforation',
  'Creasing',
  'Packaging Type',
  'Bundle Quantity',
  'Delivery Instructions',
] as const;

export const CUSTOM_FIELD_TYPES = ['text', 'number', 'dropdown', 'date', 'textarea'] as const;

export const customProductionFieldSchema = z.object({
  label: z.string().trim().min(1, 'Field name is required').max(80),
  field_type: z.enum(CUSTOM_FIELD_TYPES).default('text'),
  placeholder: z.string().trim().max(160).default(''),
  options: z.array(z.string().trim().min(1).max(120)).max(100).optional().default([]),
});

export const PREDEFINED_PRODUCT_EXTRA_FIELD_NAMES = [
  'Custom Width',
  'Custom Height',
  'Lamination Type',
  'Binding Type',
  'Cover GSM',
  'Inside Paper GSM',
  'Paper Colour',
  'Folding Type',
  'Cutting Size',
  'Final Size',
  'Number of Pages',
  'Number of Plates',
  'Number of Colours',
  'UV Coating',
  'Spot UV',
  'Foiling',
  'Embossing',
  'Debossing',
  'Die Cutting',
  'Perforation',
  'Creasing',
  'Packaging Type',
  'Bundle Quantity',
  'Special Instructions',
] as const;

export const jobOrderItemSchema = z.object({
  product_id: z.coerce.number().int().positive().nullable().optional(),
  product_category: z.string().trim().max(100).default(''),
  product_name: z.string().trim().min(2, 'Product name is required').max(160),
  quantity: z.coerce.number().int().positive('Quantity must be at least 1').max(10_000_000),
  custom_width: z.string().trim().max(30).default(''),
  custom_height: z.string().trim().max(30).default(''),
  unit: z.string().trim().max(30).default('pcs'),
  paper_type: z.string().trim().max(80).default(''),
  gsm: z.string().trim().max(40).default(''),
  paper_size: z.string().trim().max(60).default(''),
  printing_colours: z.string().trim().max(100).default(''),
  printing_sides: z.string().trim().max(60).default('Double Side'),
  machine_id: z.coerce.number().int().positive().nullable().optional(),
  finishing: z.string().trim().max(160).default(''),
  special_instructions: z.string().trim().max(600).default(''),
  extra_fields: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(80),
        value: z.string().trim().max(1000).default(''),
      })
    )
    .max(60)
    .optional()
    .default([]),
  unit_rate: z.coerce.number().finite().min(0, 'Unit rate cannot be negative').max(10_000_000),
});

export const jobOrderSchema = z.object({
  customer_id: z.coerce.number().int().positive('Please select a customer'),
  order_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: JOB_ORDER_STATUS_ENUM.default('Pending'),
  priority: z.enum(['Normal', 'Urgent', 'High']).default('Normal'),
  discount_amount: z.coerce.number().finite().min(0).max(1_000_000_000).default(0),
  advance_received: z.coerce.number().finite().min(0).max(1_000_000_000).default(0),
  advance_method: z.string().trim().max(60).optional(),
  notes: z.string().trim().max(1000).default(''),
  items: z.array(jobOrderItemSchema).min(1, 'Add at least one product item').max(50).optional(),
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
  quantity: z.coerce.number().int().positive().max(10_000_000).optional(),
  unit_price: z.coerce.number().finite().min(0).max(10_000_000).optional(),
  machine_id: z.coerce.number().int().positive().nullable().optional(),
});

export const assignMachineSchema = z.object({
  machine_id: z.coerce.number().int().positive('Please select a machine'),
  operator_name: z.string().trim().max(120).default(''),
  production_notes: z.string().trim().max(1000).default(''),
  new_status: JOB_ORDER_STATUS_ENUM.default('Assigned'),
  slip_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export const jobOrderStatusSchema = z.object({
  status: JOB_ORDER_STATUS_ENUM,
  machine_id: z.coerce.number().int().positive().nullable().optional(),
  notes: z.string().trim().max(600).default(''),
});

export const invoiceSpecFieldSchema = z.object({
  label: z.string().trim().max(120).default(''),
  value: z.string().trim().max(1000).default(''),
  source: z.enum(['job_order', 'custom']).optional().default('job_order'),
});

export const invoiceItemSchema = z.object({
  product_id: z.coerce.number().int().positive().nullable().optional(),
  product_name: z.string().trim().min(1, 'Product name is required').max(160),
  description: z.string().trim().max(4000).default(''),
  quantity: z.coerce.number().finite().positive('Quantity must be greater than zero').max(10_000_000),
  unit: z.string().trim().max(30).default('pcs'),
  unit_rate: z.coerce.number().finite().min(0).max(10_000_000),
  spec_fields: z.array(invoiceSpecFieldSchema).max(100).optional(),
});

export const invoiceSchema = z.object({
  customer_id: z.coerce.number().int().positive('Please select a customer'),
  job_order_id: z.coerce.number().int().positive().nullable().optional(),
  invoice_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  subtotal: z.coerce.number().finite().min(0).max(1_000_000_000).optional(),
  tax_amount: z.coerce.number().finite().min(0).max(1_000_000_000).default(0),
  discount_amount: z.coerce.number().finite().min(0).max(1_000_000_000).default(0),
  notes: z.string().trim().max(1000).default(''),
  items: z.array(invoiceItemSchema).min(1).max(100).optional(),
});

export const invoiceStatusSchema = z.object({
  status: INVOICE_STATUS_ENUM,
  notes: z.string().trim().max(600).default(''),
});

export const paymentSchema = z.object({
  customer_id: z.coerce.number().int().positive('Please select a customer'),
  invoice_id: z.coerce.number().int().positive().nullable().optional(),
  job_order_id: z.coerce.number().int().positive().nullable().optional(),
  payment_type: z.enum(['Advance', 'Payment']).optional(),
  payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount: z.coerce.number().finite().positive('Payment amount must be greater than zero').max(1_000_000_000),
  method: z.string().trim().min(2, 'Payment method is required').max(60),
  reference_no: z.string().trim().max(80).default(''),
  notes: z.string().trim().max(600).default(''),
});

export const ledgerAdjustmentSchema = z.object({
  customer_id: z.coerce.number().int().positive('Please select a customer'),
  adjustment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  type: z.enum(['Debit', 'Credit']),
  amount: z.coerce.number().finite().positive('Amount must be greater than zero').max(1_000_000_000),
  reason: z.string().trim().min(2, 'Please provide a reason for adjustment').max(400),
});

export const expenseSchema = z.object({
  category: z.string().trim().min(2).max(80),
  title: z.string().trim().min(2).max(160),
  vendor: z.string().trim().max(120).default(''),
  amount: z.coerce.number().finite().positive('Expense amount must be positive').max(1_000_000_000),
  payment_method: z.string().trim().max(40).default('Cash'),
  expense_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  notes: z.string().trim().max(600).default(''),
});

export const expenseCategorySchema = z.object({
  name: z.string().trim().min(2, 'Category name is required').max(80),
  description: z.string().trim().max(300).default(''),
});

export const paymentMethodSchema = z.object({
  name: z.string().trim().min(2, 'Method name is required').max(60),
});

export const EMPLOYMENT_STATUS_ENUM = z.enum(['Active', 'Inactive', 'On Leave', 'Resigned', 'Terminated']);
export const EMPLOYEE_DOC_TYPE_ENUM = z.enum(['CNIC', 'Photo', 'Appointment Letter', 'Other']);

export const employeeSchema = z.object({
  employee_code: z.string().trim().min(2, 'Employee ID must be at least 2 characters').max(40).regex(/^[A-Za-z0-9._-]+$/, 'Employee ID may only contain letters, numbers, dashes, dots, and underscores').optional(),
  full_name: z.string().trim().min(2).max(120),
  father_name: z.string().trim().max(120).optional().default(''),
  designation: z.string().trim().min(2).max(80),
  department: z.string().trim().min(2).max(80).default('Production'),
  phone: z.string().trim().max(30).default(''),
  email: z.string().trim().email('Enter a valid email address').max(120).or(z.literal('')).optional().default(''),
  cnic: z.string().trim().max(30).optional().default(''),
  date_of_birth: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format').or(z.literal('')).optional().default(''),
  address: z.string().trim().max(300).default(''),
  monthly_salary: z.coerce.number().finite().min(0).max(50_000_000),
  salary_type: z.enum(['Monthly', 'Daily', 'Hourly', 'Contract']).default('Monthly'),
  emergency_contact: z.string().trim().max(60).default(''),
  notes: z.string().trim().max(1000).default(''),
  joining_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  is_active: z.coerce.number().int().min(0).max(1).default(1),
  employment_status: EMPLOYMENT_STATUS_ENUM.optional(),
  custom_schedule_enabled: z.coerce.number().int().min(0).max(1).optional().default(0),
  shift_start_time: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use valid time format').or(z.literal('')).optional().default(''),
  shift_end_time: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use valid time format').or(z.literal('')).optional().default(''),
  break_duration_minutes: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : v),
    z.coerce.number().int().min(0).max(480).nullable()
  ).optional(),
  grace_period_minutes: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : v),
    z.coerce.number().int().min(0).max(240).nullable()
  ).optional(),
  standard_working_hours: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : v),
    z.coerce.number().finite().min(1).max(24).nullable()
  ).optional(),
  linked_user_id: z.preprocess(
    (v) => (v === '' || v === null || v === undefined || Number(v) === 0 ? null : v),
    z.coerce.number().int().positive().nullable()
  ).optional(),
  custom_policy_enabled: z.coerce.number().int().min(0).max(1).optional(),
  working_days_per_month: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : v),
    z.coerce.number().int().min(1).max(31).nullable()
  ).optional(),
  overtime_divisor: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : v),
    z.coerce.number().finite().min(0).max(24).nullable()
  ).optional(),
  late_deduction_divisor: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : v),
    z.coerce.number().finite().min(0).max(24).nullable()
  ).optional(),
  paid_leave_deducts_salary: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : v),
    z.coerce.number().int().min(0).max(1).nullable()
  ).optional(),
  unpaid_leave_deducts_daily: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : v),
    z.coerce.number().int().min(0).max(1).nullable()
  ).optional(),
  edit_reason: z.string().trim().max(300).optional().default(''),
});

export const employeeProfileUpdateSchema = z.object({
  employee_code: z.string().trim().min(2, 'Employee ID must be at least 2 characters').max(40).regex(/^[A-Za-z0-9._-]+$/, 'Employee ID may only contain letters, numbers, dashes, dots, and underscores').optional(),
  full_name: z.string().trim().min(2, 'Full name is required').max(120),
  father_name: z.string().trim().max(120).default(''),
  phone: z.string().trim().max(30).default(''),
  email: z.string().trim().email('Enter a valid email address').max(120).or(z.literal('')).default(''),
  address: z.string().trim().max(300).default(''),
  cnic: z.string().trim().max(30).default(''),
  date_of_birth: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD format').or(z.literal('')).default(''),
  joining_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Joining date must be YYYY-MM-DD'),
  designation: z.string().trim().min(2, 'Designation is required').max(80),
  department: z.string().trim().min(2, 'Department is required').max(80),
  monthly_salary: z.coerce.number().finite().min(0).max(50_000_000),
  salary_type: z.enum(['Monthly', 'Daily', 'Hourly', 'Contract']).optional(),
  employment_status: EMPLOYMENT_STATUS_ENUM.default('Active'),
  emergency_contact: z.string().trim().max(100).default(''),
  notes: z.string().trim().max(1000).default(''),
  edit_reason: z.string().trim().max(300).optional().default(''),
});

export const employeePhotoUploadSchema = z.object({
  data_url: z.string().min(20, 'Image data is required').max(8_000_000, 'Image payload is too large'),
  reason: z.string().trim().max(300).optional().default(''),
});

export const employeeDocumentUploadSchema = z.object({
  doc_type: EMPLOYEE_DOC_TYPE_ENUM,
  title: z.string().trim().min(2, 'Document title is required').max(140),
  file_name: z.string().trim().min(1, 'File name is required').max(200),
  data_url: z.string().min(20, 'Document file is required').max(15_000_000, 'Document payload is too large'),
  notes: z.string().trim().max(500).optional().default(''),
});

export const employeeDocumentUpdateSchema = z.object({
  doc_type: EMPLOYEE_DOC_TYPE_ENUM.optional(),
  title: z.string().trim().min(2, 'Document title is required').max(140).optional(),
  file_name: z.string().trim().min(1).max(200).optional(),
  data_url: z.string().min(20).max(15_000_000).optional(),
  notes: z.string().trim().max(500).optional(),
});

const optNullableNum = (min: number, max: number, isInt = false) =>
  z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : v),
    (isInt
      ? z.coerce.number().int().min(min).max(max)
      : z.coerce.number().finite().min(min).max(max)
    ).nullable()
  ).optional().default(null);

export const employeeScheduleSchema = z.object({
  custom_schedule_enabled: z.coerce.number().int().min(0).max(1).default(0),
  shift_start_time: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use valid time format').or(z.literal('')).default(''),
  shift_end_time: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use valid time format').or(z.literal('')).default(''),
  break_duration_minutes: optNullableNum(0, 480, true),
  grace_period_minutes: optNullableNum(0, 240, true),
  standard_working_hours: optNullableNum(1, 24, false),
});

export const employeePolicySettingsSchema = z.object({
  monthly_salary: z.coerce.number().finite().min(0).max(50_000_000).optional(),
  salary_type: z.enum(['Monthly', 'Daily', 'Hourly', 'Contract']).optional(),
  linked_user_id: optNullableNum(1, 1_000_000_000, true),
  custom_schedule_enabled: z.coerce.number().int().min(0).max(1).optional().default(0),
  shift_start_time: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use valid time format').or(z.literal('')).optional().default(''),
  shift_end_time: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use valid time format').or(z.literal('')).optional().default(''),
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
  late_deduction_mode: z.enum(['per_minute', 'per_hour', 'repeated_late', 'none']).nullable().optional().default(null),
  late_rate_per_minute: optNullableNum(0, 100_000, false),
  late_rate_per_hour: optNullableNum(0, 1_000_000, false),
  repeated_late_count: optNullableNum(1, 31, true),
  repeated_late_penalty_days: optNullableNum(0, 10, false),
  overtime_normal_multiplier: optNullableNum(0, 10, false),
  overtime_holiday_multiplier: optNullableNum(0, 10, false),
  overtime_normal_rate: optNullableNum(0, 1_000_000, false),
  overtime_holiday_rate: optNullableNum(0, 1_000_000, false),
  casual_leave_quota: optNullableNum(0, 365, true),
  sick_leave_quota: optNullableNum(0, 365, true),
  annual_leave_quota: optNullableNum(0, 365, true),
  half_day_deduction_factor: optNullableNum(0, 1, false),
  default_bonus: optNullableNum(0, 10_000_000, false),
  default_other_deduction: optNullableNum(0, 10_000_000, false),
  reason: z.string().trim().max(300).optional().default(''),
});

export const leaveRequestCreateSchema = z.object({
  employee_id: z.coerce.number().int().positive('Please select an employee'),
  leave_category: z.enum(['Paid', 'Unpaid', 'Casual', 'Sick', 'Annual', 'Half-Day']),
  start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Start date must be YYYY-MM-DD'),
  end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'End date must be YYYY-MM-DD'),
  total_days: z.coerce.number().finite().positive('Total days must be positive').max(365).optional(),
  reason: z.string().trim().max(500).default(''),
  status: z.enum(['Pending', 'Approved', 'Rejected']).optional(),
});

export const leaveRequestActionSchema = z.object({
  status: z.enum(['Approved', 'Rejected']),
  rejection_reason: z.string().trim().max(400).optional().default(''),
});

export const overtimeRecordSchema = z.object({
  employee_id: z.coerce.number().int().positive('Please select an employee'),
  ot_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD'),
  day_type: z.enum(['Normal', 'Holiday']).default('Normal'),
  ot_hours: z.coerce.number().finite().min(0, 'Hours cannot be negative').max(24),
  ot_rate: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : v),
    z.coerce.number().finite().min(0).max(1_000_000).nullable()
  ).optional(),
  status: z.enum(['Pending', 'Approved', 'Rejected']).optional(),
  notes: z.string().trim().max(400).default(''),
});

export const overtimeActionSchema = z.object({
  status: z.enum(['Approved', 'Rejected']),
  notes: z.string().trim().max(400).optional().default(''),
});

export const employeeAdvanceSchema = z.object({
  employee_id: z.coerce.number().int().positive('Please select an employee'),
  advance_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD'),
  month_key: z.string().trim().regex(/^\d{4}-\d{2}$/).or(z.literal('')).optional().default(''),
  entry_type: z.enum(['Advance', 'Deduction', 'Bonus']).optional().default('Advance'),
  amount: z.coerce.number().finite().positive('Amount must be positive').max(50_000_000),
  payment_method: z.string().trim().max(60).default('Cash'),
  status: z.enum(['Pending', 'Approved', 'Deducted', 'Cancelled']).optional().default('Approved'),
  reason: z.string().trim().max(400).default(''),
});

export const salaryWorkflowActionSchema = z.object({
  reason: z.string().trim().max(300).optional().default(''),
});

export const bulkPayrollGenerateSchema = z.object({
  month_key: z.string().regex(/^\d{4}-\d{2}$/, 'Month must be YYYY-MM'),
  employee_ids: z.array(z.coerce.number().int().positive()).optional(),
  payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  payment_method: z.string().trim().max(60).optional().default('Bank Transfer'),
  auto_mark_unpaid: z.boolean().optional().default(true),
});

export const supplierSchema = z.object({
  name: z.string().trim().min(2).max(120),
  company_name: z.string().trim().max(160).default(''),
  phone: z.string().trim().max(30).default(''),
  category: z.string().trim().max(80).default('Paper & Board'),
  address: z.string().trim().max(300).default(''),
  opening_balance: z.coerce.number().finite().default(0),
  notes: z.string().trim().max(600).default(''),
  is_active: z.coerce.number().int().min(0).max(1).default(1),
});

export const supplierProductSchema = z.object({
  product_id: z.coerce.number().int().positive('Please select a product'),
  supplier_sku: z.string().trim().max(60).default(''),
  default_unit: z.string().trim().max(30).default(''),
  default_unit_cost: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : v),
    z.coerce.number().finite().min(0, 'Default unit cost cannot be negative').max(100_000_000).nullable()
  ).optional().default(null),
  notes: z.string().trim().max(400).default(''),
  is_active: z.coerce.number().int().min(0).max(1).default(1),
});

export const supplierProductUpdateSchema = z.object({
  supplier_sku: z.string().trim().max(60).default(''),
  default_unit: z.string().trim().max(30).default(''),
  default_unit_cost: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : v),
    z.coerce.number().finite().min(0, 'Default unit cost cannot be negative').max(100_000_000).nullable()
  ).optional().default(null),
  notes: z.string().trim().max(400).default(''),
  is_active: z.coerce.number().int().min(0).max(1).default(1),
});

export const supplierMasterCategorySchema = z.object({
  name: z.string().trim().min(1, 'Category name is required').max(120),
  description: z.string().trim().max(400).optional().default(''),
  is_active: z.coerce.number().int().min(0).max(1).optional().default(1),
});

export const supplierMasterProductSchema = z.object({
  name: z.string().trim().min(1, 'Product name is required').max(120),
  code: z.string().trim().max(40).optional().default(''),
  category_id: z.coerce.number().int().positive().nullable().optional(),
  unit: z.string().trim().max(30).optional().default('Pcs'),
  base_rate: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? 0 : v),
    z.coerce.number().finite().min(0, 'Purchase price cannot be negative').max(100_000_000)
  ).optional().default(0),
  description: z.string().trim().max(400).optional().default(''),
  is_active: z.coerce.number().int().min(0).max(1).optional().default(1),
  supplier_id: z.coerce.number().int().positive().nullable().optional(),
  supplier_sku: z.string().trim().max(60).optional().default(''),
  assign_to_supplier: z.boolean().optional().default(false),
});

export const purchaseItemSchema = z.object({
  product_id: z.coerce.number().int().positive().nullable().optional(),
  supplier_catalog_id: z.coerce.number().int().positive().nullable().optional(),
  item_name: z.string().trim().min(1, 'Item name is required').max(200),
  quantity: z.coerce.number().finite().positive('Quantity must be greater than zero'),
  unit: z.string().trim().min(1, 'Unit is required').max(30),
  unit_cost: z.coerce.number().finite().min(0, 'Unit price cannot be negative'),
});

const purchaseCommonFields = {
  supplier_id: z.coerce.number().int().positive(),
  items: z.array(purchaseItemSchema).min(1, 'Add at least one item row').optional(),
  item_description: z.string().trim().max(200).optional(),
  quantity: z.coerce.number().finite().positive().optional(),
  unit_cost: z.coerce.number().finite().min(0).optional(),
  additional_charges: z.coerce.number().finite().min(0, 'Additional charges cannot be negative').default(0),
  discount_amount: z.coerce.number().finite().min(0, 'Discount cannot be negative').default(0),
  purchase_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: z.enum(['Received', 'Ordered', 'Pending', 'Cancelled']).default('Received'),
  notes: z.string().trim().max(600).default(''),
};

function validatePurchasePayload(
  data: {
    items?: Array<z.infer<typeof purchaseItemSchema>>;
    item_description?: string;
    quantity?: number;
    unit_cost?: number;
  },
  ctx: z.RefinementCtx
): void {
  if (data.items && data.items.length > 0) return;
  if (!data.item_description || data.item_description.trim().length < 2) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['items'],
      message: 'Provide at least one purchase item row or a valid item description.',
    });
  }
  if (data.quantity === undefined || !(data.quantity > 0)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['quantity'],
      message: 'Quantity must be greater than zero.',
    });
  }
  if (data.unit_cost === undefined || data.unit_cost < 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['unit_cost'],
      message: 'Unit price cannot be negative.',
    });
  }
}

export const purchaseSchema = z
  .object({
    ...purchaseCommonFields,
    paid_amount: z.coerce.number().finite().min(0).default(0),
    payment_method: z.string().trim().max(60).default('Bank Transfer'),
  })
  .superRefine(validatePurchasePayload);

export const purchaseUpdateSchema = z
  .object({
    ...purchaseCommonFields,
  })
  .superRefine(validatePurchasePayload);

export const supplierPaymentSchema = z.object({
  supplier_id: z.coerce.number().int().positive(),
  purchase_id: z.coerce.number().int().positive().nullable().optional(),
  payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount: z.coerce.number().finite().positive('Amount must be greater than zero'),
  method: z.string().trim().min(2).max(60).default('Bank Transfer'),
  reference_no: z.string().trim().max(80).default(''),
  notes: z.string().trim().max(400).default(''),
});

export const ATTENDANCE_STATUS_ENUM = z.enum([
  'Present',
  'Absent',
  'Half Day',
  'Leave',
  'Holiday',
]);

export const LEAVE_TYPE_ENUM = z.enum(['None', 'Paid', 'Unpaid']);

const TIME_HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

export const attendanceEntrySchema = z.object({
  employee_id: z.coerce.number().int().positive('Please select an employee'),
  attendance_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Attendance date must be YYYY-MM-DD'),
  status: ATTENDANCE_STATUS_ENUM,
  leave_type: LEAVE_TYPE_ENUM.default('None'),
  check_in: z.string().trim().regex(TIME_HHMM_REGEX, 'Use HH:MM (24-hour) format').or(z.literal('')).default(''),
  check_out: z.string().trim().regex(TIME_HHMM_REGEX, 'Use HH:MM (24-hour) format').or(z.literal('')).default(''),
  notes: z.string().trim().max(400).default(''),
  edit_reason: z.string().trim().max(300).optional().default(''),
  manual_edit: z.boolean().optional().default(false),
  override_late_minutes: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : v),
    z.coerce.number().int().min(0).max(1440).nullable()
  ).optional(),
  override_overtime_minutes: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : v),
    z.coerce.number().int().min(0).max(1440).nullable()
  ).optional(),
});

export const attendanceUpdateSchema = z.object({
  status: ATTENDANCE_STATUS_ENUM,
  leave_type: LEAVE_TYPE_ENUM.default('None'),
  check_in: z.string().trim().regex(TIME_HHMM_REGEX, 'Use HH:MM (24-hour) format').or(z.literal('')).default(''),
  check_out: z.string().trim().regex(TIME_HHMM_REGEX, 'Use HH:MM (24-hour) format').or(z.literal('')).default(''),
  notes: z.string().trim().max(400).default(''),
  edit_reason: z.string().trim().max(300).optional().default(''),
  manual_edit: z.boolean().optional().default(true),
  override_late_minutes: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : v),
    z.coerce.number().int().min(0).max(1440).nullable()
  ).optional(),
  override_overtime_minutes: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : v),
    z.coerce.number().int().min(0).max(1440).nullable()
  ).optional(),
});

export const attendanceCheckInSchema = z.object({
  employee_id: z.coerce.number().int().positive('Please select an employee'),
  attendance_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Attendance date must be YYYY-MM-DD'),
  time: z.string().trim().regex(TIME_HHMM_REGEX, 'Use HH:MM format').optional(),
  notes: z.string().trim().max(400).optional().default(''),
});

export const attendanceCheckOutSchema = z.object({
  employee_id: z.coerce.number().int().positive('Please select an employee'),
  attendance_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Attendance date must be YYYY-MM-DD'),
  time: z.string().trim().regex(TIME_HHMM_REGEX, 'Use HH:MM format').optional(),
  notes: z.string().trim().max(400).optional(),
});

export const attendanceBulkSchema = z.object({
  attendance_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Attendance date must be YYYY-MM-DD'),
  entries: z
    .array(
      z.object({
        employee_id: z.coerce.number().int().positive(),
        status: ATTENDANCE_STATUS_ENUM,
        leave_type: LEAVE_TYPE_ENUM.default('None'),
        check_in: z.string().trim().regex(TIME_HHMM_REGEX, 'Use HH:MM (24-hour) format').or(z.literal('')).default(''),
        check_out: z.string().trim().regex(TIME_HHMM_REGEX, 'Use HH:MM (24-hour) format').or(z.literal('')).default(''),
        notes: z.string().trim().max(400).default(''),
      })
    )
    .min(1, 'Provide at least one attendance entry')
    .max(500),
});

export const salaryPaymentSchema = z.object({
  employee_id: z.coerce.number().int().positive(),
  month_label: z.string().trim().min(3).max(40),
  month_key: z.string().trim().regex(/^\d{4}-\d{2}$/).or(z.literal('')).optional().default(''),
  salary_type: z.enum(['Monthly', 'Daily', 'Hourly', 'Contract']).optional(),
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
  late_minutes: z.coerce.number().finite().min(0).max(50_000).optional(),
  late_deduction_mode: z.enum(['per_minute', 'per_hour', 'repeated_late', 'none']).optional(),
  late_deduction_rate: z.coerce.number().finite().min(0).max(100_000).optional(),
  late_deduction: z.coerce.number().finite().min(0).max(10_000_000).optional(),
  late_deduction_manual: z.boolean().optional(),
  ot_hours: z.coerce.number().finite().min(0).max(1_000).optional(),
  ot_rate: z.coerce.number().finite().min(0).max(100_000).optional(),
  ot_amount: z.coerce.number().finite().min(0).max(10_000_000).optional(),
  ot_manual: z.boolean().optional(),
  normal_ot_hours: z.coerce.number().finite().min(0).max(1_000).optional(),
  normal_ot_rate: z.coerce.number().finite().min(0).max(100_000).optional(),
  normal_ot_amount: z.coerce.number().finite().min(0).max(10_000_000).optional(),
  holiday_ot_hours: z.coerce.number().finite().min(0).max(1_000).optional(),
  holiday_ot_rate: z.coerce.number().finite().min(0).max(100_000).optional(),
  holiday_ot_amount: z.coerce.number().finite().min(0).max(10_000_000).optional(),
  leave_deduction: z.coerce.number().finite().min(0).max(10_000_000).optional(),
  leave_deduction_manual: z.boolean().optional(),
  other_allowances: z.coerce.number().finite().min(0).max(10_000_000).optional().default(0),
  other_deductions: z.coerce.number().finite().min(0).max(10_000_000).optional().default(0),
  advance_amount: z.coerce.number().finite().min(0).default(0),
  loan_id: z.coerce.number().int().positive().nullable().optional(),
  loan_deduction: z.coerce.number().finite().min(0).max(10_000_000).optional().default(0),
  loan_deduction_manual: z.boolean().optional(),
  deductions: z.coerce.number().finite().min(0).default(0),
  bonus: z.coerce.number().finite().min(0).default(0),
  manual_adjustment: z.coerce.number().finite().min(-10_000_000).max(10_000_000).optional().default(0),
  adjustment_reason: z.string().trim().max(300).optional().default(''),
  recalculate_from_attendance: z.boolean().optional().default(true),
  use_advanced_formula: z.boolean().optional(),
  amount: z.coerce.number().finite().min(0),
  payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  payment_method: z.string().trim().max(60).default('Bank Transfer'),
  notes: z.string().trim().max(400).default(''),
});

export const employeeLoanCreateSchema = z.object({
  loan_amount: z.coerce.number().finite().positive('Loan amount must be greater than zero').max(50_000_000),
  monthly_installment: z.coerce.number().finite().positive('Monthly installment must be greater than zero').max(50_000_000),
  issue_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format'),
  payment_method: z.string().trim().min(1).max(60).default('Cash'),
  reason: z.string().trim().max(250).default(''),
  notes: z.string().trim().max(500).default(''),
});

export const employeeLoanRepaymentSchema = z.object({
  amount: z.coerce.number().finite().positive('Repayment amount must be greater than zero').max(50_000_000),
  repayment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format'),
  payment_method: z.string().trim().min(1).max(60).default('Cash'),
  description: z.string().trim().max(250).default('Manual cash repayment'),
  notes: z.string().trim().max(500).default(''),
});

export const employeeLoanAdjustSchema = z.object({
  monthly_installment: z.coerce.number().finite().positive('Monthly installment must be greater than zero').max(50_000_000),
  effective_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format').optional(),
  reason: z.string().trim().min(2, 'Please provide a brief reason').max(250),
  notes: z.string().trim().max(500).default(''),
});

export const employeeLoanReverseSchema = z.object({
  reason: z.string().trim().min(3, 'Please provide a reversal reason').max(300),
});

export const createUserSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3)
    .max(40)
    .regex(/^[a-zA-Z0-9._-]+$/),
  full_name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().or(z.literal('')).default(''),
  password: z.string().min(6).max(128),
  role_id: z.coerce.number().int().positive(),
  is_active: z.coerce.number().int().min(0).max(1).default(1),
});

export const updateUserSchema = z.object({
  full_name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().or(z.literal('')).default(''),
  role_id: z.coerce.number().int().positive(),
  is_active: z.coerce.number().int().min(0).max(1),
  new_password: z.string().min(6).max(128).optional().or(z.literal('')),
});

export const settingsSchema = z.record(z.string(), z.string().max(1000));

export const masterDataItemSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(120),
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
  extra_fields: z
    .array(
      z.object({
        label: z.enum(PREDEFINED_PRODUCT_EXTRA_FIELD_NAMES),
        value: z.string().trim().max(600).default(''),
      })
    )
    .max(PREDEFINED_PRODUCT_EXTRA_FIELD_NAMES.length)
    .optional(),
  gsm_value: z.coerce.number().int().positive().max(2000).optional(),
  dimensions: z.string().trim().max(60).optional(),
  is_active: z.coerce.number().int().min(0).max(1).optional(),
});

export const productPropagateUpdateSchema = z.object({
  name: z.string().trim().min(1, 'Product name is required').max(120),
  code: z.string().trim().min(1, 'Product SKU / Code is required').max(40),
  description: z.string().trim().max(400).optional().default(''),
  base_rate: z.coerce.number().finite().min(0, 'Rate cannot be negative'),
  unit: z.string().trim().min(1, 'Unit is required').max(30).optional().default('pcs'),
  category_id: z.coerce.number().int().positive().nullable().optional(),
  default_paper_type: z.string().trim().max(80).optional().default(''),
  default_gsm: z.string().trim().max(40).optional().default(''),
  default_paper_size: z.string().trim().max(60).optional().default(''),
  default_colour: z.string().trim().max(80).optional().default(''),
  default_finishing: z.string().trim().max(120).optional().default(''),
  default_printing_sides: z.string().trim().max(60).optional().default(''),
});
