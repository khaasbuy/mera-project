import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  computePolicySalary,
  extractGlobalPayrollSettings,
  resolveEmployeePolicy,
} from '../src/lib/payrollPolicy';

export type SQLiteDatabase = DatabaseSync;

function resolveDefaultDbPath(): string {
  const envDbPath = process.env.DB_PATH?.trim();
  if (envDbPath) {
    if (envDbPath === ':memory:' || /\.(db|sqlite|sqlite3)$/i.test(envDbPath)) {
      return envDbPath === ':memory:' ? envDbPath : path.resolve(process.cwd(), envDbPath);
    }
    console.warn(`[db] Ignoring invalid DB_PATH="${envDbPath}" (expected a .db/.sqlite/.sqlite3 path). Using default database.`);
  }
  const rootDb = path.resolve(process.cwd(), 'database.db');
  if (fs.existsSync(rootDb)) {
    return rootDb;
  }
  return path.resolve(process.cwd(), 'data/usprintings.sqlite');
}

export const DB_PATH = resolveDefaultDbPath();
export const BACKUP_DIR = path.resolve(path.dirname(DB_PATH), 'backups');

let dbInstance: SQLiteDatabase | null = null;

export function getDb(): SQLiteDatabase {
  if (dbInstance) return dbInstance;

  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  fs.mkdirSync(BACKUP_DIR, { recursive: true });

  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  initializeSchema(db);
  migrateSchema(db);
  dbInstance = db;
  return db;
}

export function withTransaction<T>(fn: (db: SQLiteDatabase) => T): T {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn(db);
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

export function closeDb(): void {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore close errors
    }
    dbInstance = null;
  }
}

export function getDbFileSize(): number {
  let total = 0;
  try {
    total += fs.statSync(DB_PATH).size;
  } catch {
    // ignore missing file
  }
  try {
    total += fs.statSync(`${DB_PATH}-wal`).size;
  } catch {
    // ignore missing wal
  }
  return total;
}

export function verifyLiveDatabaseIntegrity(): { ok: boolean; status: string; checked_at: string; size_bytes: number } {
  const db = getDb();
  const row = db.prepare('PRAGMA integrity_check;').get() as { integrity_check?: string } | undefined;
  const status = String(row?.integrity_check || 'unknown');
  return {
    ok: status === 'ok',
    status,
    checked_at: new Date().toISOString(),
    size_bytes: getDbFileSize(),
  };
}

export function verifyBackupFile(filePath: string): {
  ok: boolean;
  status: string;
  size_bytes: number;
  tables: string[];
  counts: Record<string, number>;
} {
  if (!fs.existsSync(filePath)) {
    throw new Error('Backup file not found.');
  }
  const size_bytes = fs.statSync(filePath).size;
  const header = Buffer.alloc(16);
  const fd = fs.openSync(filePath, 'r');
  try {
    fs.readSync(fd, header, 0, 16, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (header.toString('utf8', 0, 15) !== 'SQLite format 3') {
    return { ok: false, status: 'Invalid SQLite file header', size_bytes, tables: [], counts: {} };
  }

  const checkDb = new DatabaseSync(filePath, { readOnly: true });
  try {
    const ic = checkDb.prepare('PRAGMA integrity_check;').get() as { integrity_check?: string } | undefined;
    const status = String(ic?.integrity_check || 'unknown');
    const tableRows = checkDb
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC`)
      .all();
    const tables = tableRows.map((r) => String(r.name));
    const required = ['users', 'customers', 'job_orders', 'invoices', 'payments', 'company_settings'];
    const missing = required.filter((t) => !tables.includes(t));
    if (status !== 'ok' || missing.length > 0) {
      return {
        ok: false,
        status: status !== 'ok' ? status : `Missing required tables: ${missing.join(', ')}`,
        size_bytes,
        tables,
        counts: {},
      };
    }
    const counts: Record<string, number> = {};
    for (const t of ['customers', 'job_orders', 'invoices', 'payments', 'expenses', 'suppliers', 'employees', 'attendance_records', 'users']) {
      if (tables.includes(t)) {
        const c = checkDb.prepare(`SELECT COUNT(*) AS cnt FROM ${t}`).get() as { cnt?: number } | undefined;
        counts[t] = Number(c?.cnt ?? 0);
      }
    }
    return { ok: true, status: 'ok', size_bytes, tables, counts };
  } finally {
    checkDb.close();
  }
}

function addColumnIfMissing(db: SQLiteDatabase, table: string, column: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  const exists = cols.some((c) => String(c.name) === column);
  if (!exists) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

function initializeSchema(db: SQLiteDatabase): void {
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

/**
 * Safely migrates existing Part 1 SQLite databases in-place without losing any records.
 */
function migrateSchema(db: SQLiteDatabase): void {
  // Machines
  addColumnIfMissing(db, 'machines', 'assigned_operator', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'machines', 'notes', `TEXT NOT NULL DEFAULT ''`);

  // Products
  addColumnIfMissing(db, 'products', 'default_paper_type', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'products', 'default_gsm', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'products', 'default_paper_size', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'products', 'default_colour', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'products', 'default_finishing', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'products', 'default_printing_sides', `TEXT NOT NULL DEFAULT ''`);

  // Job Orders
  addColumnIfMissing(db, 'job_orders', 'product_category', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'job_orders', 'printing_sides', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'job_orders', 'custom_width', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'job_orders', 'custom_height', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'job_orders', 'unit', `TEXT NOT NULL DEFAULT 'pcs'`);
  addColumnIfMissing(db, 'job_orders', 'subtotal', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'job_orders', 'discount_amount', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'job_orders', 'advance_received', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'job_orders', 'remaining_balance', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'job_orders', 'machine_id', `INTEGER`);
  addColumnIfMissing(db, 'job_orders', 'assigned_operator', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'job_order_items', 'extra_fields_json', `TEXT NOT NULL DEFAULT '[]'`);
  addColumnIfMissing(db, 'invoice_items', 'spec_fields_json', `TEXT NOT NULL DEFAULT '[]'`);
  addColumnIfMissing(db, 'products', 'extra_fields_json', `TEXT NOT NULL DEFAULT '[]'`);

  // Payments — central link to Job Orders & payment type (Advance / Payment)
  addColumnIfMissing(db, 'payments', 'job_order_id', `INTEGER REFERENCES job_orders(id) ON DELETE SET NULL`);
  addColumnIfMissing(db, 'payments', 'payment_type', `TEXT NOT NULL DEFAULT 'Payment'`);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_payments_invoice ON payments(invoice_id);
    CREATE INDEX IF NOT EXISTS idx_payments_job_order ON payments(job_order_id);
  `);

  // Customers
  addColumnIfMissing(db, 'customers', 'email', `TEXT NOT NULL DEFAULT ''`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_customers_email ON customers(email);`);

  // Suppliers & Purchases
  addColumnIfMissing(db, 'suppliers', 'notes', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'purchases', 'paid_amount', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'purchases', 'remaining_amount', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'purchases', 'subtotal', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'purchases', 'additional_charges', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'purchases', 'discount_amount', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'purchase_items', 'product_id', `INTEGER REFERENCES products(id) ON DELETE SET NULL`);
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

  // Employees & Salaries
  addColumnIfMissing(db, 'employees', 'address', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'employees', 'salary_type', `TEXT NOT NULL DEFAULT 'Monthly'`);
  addColumnIfMissing(db, 'employees', 'emergency_contact', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'employees', 'notes', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'employees', 'custom_schedule_enabled', `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'employees', 'shift_start_time', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'employees', 'shift_end_time', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'employees', 'break_duration_minutes', `INTEGER`);
  addColumnIfMissing(db, 'employees', 'grace_period_minutes', `INTEGER`);
  addColumnIfMissing(db, 'employees', 'standard_working_hours', `REAL`);

  // Attendance time management & edit history
  addColumnIfMissing(db, 'attendance_records', 'late_minutes', `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'attendance_records', 'early_departure_minutes', `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'attendance_records', 'overtime_minutes', `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'attendance_records', 'work_minutes', `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'attendance_records', 'break_minutes', `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'attendance_records', 'is_manual_edit', `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'attendance_records', 'last_edited_by', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'attendance_records', 'last_edited_at', `TEXT`);
  addColumnIfMissing(db, 'attendance_records', 'edit_reason', `TEXT NOT NULL DEFAULT ''`);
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
  addColumnIfMissing(db, 'salary_payments', 'base_salary', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'advance_amount', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'deductions', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'bonus', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'remaining_salary', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'payment_method', `TEXT NOT NULL DEFAULT 'Bank Transfer'`);
  addColumnIfMissing(db, 'salary_payments', 'month_key', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'salary_payments', 'salary_type', `TEXT NOT NULL DEFAULT 'Monthly'`);
  addColumnIfMissing(db, 'salary_payments', 'working_days', `INTEGER NOT NULL DEFAULT 30`);
  addColumnIfMissing(db, 'salary_payments', 'present_days', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'absent_days', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'half_days', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'paid_leave_days', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'unpaid_leave_days', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'holiday_days', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'attendance_deduction', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'calculated_payable', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'manual_adjustment', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'adjustment_reason', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'salary_payments', 'late_minutes', `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'late_deduction_rate', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'late_deduction', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'late_deduction_manual', `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'ot_hours', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'ot_rate', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'ot_amount', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'ot_manual', `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'leave_deduction', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'leave_deduction_manual', `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'other_allowances', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'other_deductions', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'net_salary', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'updated_at', `TEXT NOT NULL DEFAULT ''`);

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

  // Normalize legacy Part 1 status labels to Part 2 exact workflow statuses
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

  // Backfill unique index safely on salary_payments (employee_id, month_label)
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_salary_unique_emp_month
    ON salary_payments(employee_id, month_label);
  `);

  // --- Extended Employee Policy Overrides (NULL = inherit global default) ---
  addColumnIfMissing(db, 'employees', 'custom_policy_enabled', `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'employees', 'weekly_holidays', `TEXT`);
  addColumnIfMissing(db, 'employees', 'working_days_per_month', `INTEGER`);
  addColumnIfMissing(db, 'employees', 'late_deduction_mode', `TEXT`);
  addColumnIfMissing(db, 'employees', 'late_rate_per_minute', `REAL`);
  addColumnIfMissing(db, 'employees', 'late_rate_per_hour', `REAL`);
  addColumnIfMissing(db, 'employees', 'repeated_late_count', `INTEGER`);
  addColumnIfMissing(db, 'employees', 'repeated_late_penalty_days', `REAL`);
  addColumnIfMissing(db, 'employees', 'overtime_normal_multiplier', `REAL`);
  addColumnIfMissing(db, 'employees', 'overtime_holiday_multiplier', `REAL`);
  addColumnIfMissing(db, 'employees', 'overtime_normal_rate', `REAL`);
  addColumnIfMissing(db, 'employees', 'overtime_holiday_rate', `REAL`);
  addColumnIfMissing(db, 'employees', 'casual_leave_quota', `INTEGER`);
  addColumnIfMissing(db, 'employees', 'sick_leave_quota', `INTEGER`);
  addColumnIfMissing(db, 'employees', 'annual_leave_quota', `INTEGER`);
  addColumnIfMissing(db, 'employees', 'half_day_deduction_factor', `REAL`);
  addColumnIfMissing(db, 'employees', 'default_bonus', `REAL`);
  addColumnIfMissing(db, 'employees', 'default_other_deduction', `REAL`);
  addColumnIfMissing(db, 'employees', 'linked_user_id', `INTEGER`);
  addColumnIfMissing(db, 'employees', 'overtime_divisor', `REAL`);
  addColumnIfMissing(db, 'employees', 'late_deduction_divisor', `REAL`);
  addColumnIfMissing(db, 'employees', 'paid_leave_deducts_salary', `INTEGER`);
  addColumnIfMissing(db, 'employees', 'unpaid_leave_deducts_daily', `INTEGER`);

  // One-time migration to separate salary/OT/late divisor defaults (30 / 6 / 8)
  // Does NOT overwrite any individual employee policy overrides or finalized salary records.
  const divisorMig = db
    .prepare(`SELECT setting_value FROM company_settings WHERE setting_key = 'payroll_divisor_migration_v1'`)
    .get() as { setting_value?: string } | undefined;
  if (!divisorMig) {
    const insSetting = db.prepare(
      `INSERT OR IGNORE INTO company_settings (setting_key, setting_value, updated_at) VALUES (?, ?, datetime('now'))`
    );
    const updSetting = db.prepare(
      `INSERT INTO company_settings (setting_key, setting_value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')`
    );
    insSetting.run('overtime_divisor', '6');
    insSetting.run('late_deduction_divisor', '8');
    const curWd = db
      .prepare(`SELECT setting_value FROM company_settings WHERE setting_key = 'salary_working_days'`)
      .get() as { setting_value?: string } | undefined;
    if (!curWd || curWd.setting_value === '26') {
      updSetting.run('salary_working_days', '30');
    }
    const curMode = db
      .prepare(`SELECT setting_value FROM company_settings WHERE setting_key = 'late_deduction_mode'`)
      .get() as { setting_value?: string } | undefined;
    if (!curMode || curMode.setting_value === 'per_minute') {
      updSetting.run('late_deduction_mode', 'per_hour');
    }
    const curOtMult = db
      .prepare(`SELECT setting_value FROM company_settings WHERE setting_key = 'overtime_normal_multiplier'`)
      .get() as { setting_value?: string } | undefined;
    if (!curOtMult || curOtMult.setting_value === '2') {
      updSetting.run('overtime_normal_multiplier', '1');
    }
    const curHolMult = db
      .prepare(`SELECT setting_value FROM company_settings WHERE setting_key = 'overtime_holiday_multiplier'`)
      .get() as { setting_value?: string } | undefined;
    if (!curHolMult || curHolMult.setting_value === '2') {
      updSetting.run('overtime_holiday_multiplier', '1');
    }
    updSetting.run('payroll_divisor_migration_v1', '1');
  }

  // One-time v2 migration: unify default overtime_divisor to 8 (matching late_deduction_divisor = 8)
  // e.g. Rs. 52,000 ÷ 30 = 1,733.33/day -> 1,733.33 ÷ 8 = 216.67/hr for both OT & Late.
  // Does NOT overwrite individual employee overrides or finalized salary records.
  const divisorMigV2 = db
    .prepare(`SELECT setting_value FROM company_settings WHERE setting_key = 'payroll_divisor_migration_v2'`)
    .get() as { setting_value?: string } | undefined;
  if (!divisorMigV2) {
    const updSetting = db.prepare(
      `INSERT INTO company_settings (setting_key, setting_value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')`
    );
    const curOtDiv = db
      .prepare(`SELECT setting_value FROM company_settings WHERE setting_key = 'overtime_divisor'`)
      .get() as { setting_value?: string } | undefined;
    if (!curOtDiv || curOtDiv.setting_value === '6' || curOtDiv.setting_value === '') {
      updSetting.run('overtime_divisor', '8');
    }
    updSetting.run('payroll_divisor_migration_v2', '1');
  }

  // One-time v3 migration: set exact shop-approved default calculation rules:
  //   Monthly Salary Divisor = 30  (52,000 / 30 = 1,733.33)
  //   Overtime Divisor       = 6   (1,733.33 / 6 = 288.89/hr; 14h = 4,044.46)
  //   Late Deduction Divisor = 8   (1,733.33 / 8 = 216.67/hr)
  //   Leave Deduction Days   = 1   (1 full unpaid leave / absent = 1,733.33)
  // Also replaces legacy hardcoded PKR 500 OT rates and recalculates unlocked Draft payroll rows.
  // NEVER touches finalized/locked (is_locked = 1) payroll records or custom employee overrides.
  const divisorMigV3 = db
    .prepare(`SELECT setting_value FROM company_settings WHERE setting_key = 'payroll_divisor_migration_v3'`)
    .get() as { setting_value?: string } | undefined;
  if (!divisorMigV3) {
    const updSetting = db.prepare(
      `INSERT INTO company_settings (setting_key, setting_value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')`
    );
    updSetting.run('salary_working_days', '30');
    updSetting.run('overtime_divisor', '6');
    updSetting.run('late_deduction_divisor', '8');
    updSetting.run('leave_deduction_days', '1');
    updSetting.run('late_deduction_mode', 'per_hour');

    const round2Local = (n: number) => Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
    const allSettingsRows = db
      .prepare(`SELECT setting_key, setting_value FROM company_settings`)
      .all() as Array<{ setting_key: string; setting_value: string }>;
    const sMap: Record<string, string> = {};
    for (const r of allSettingsRows) sMap[r.setting_key] = r.setting_value;
    const globals = extractGlobalPayrollSettings(sMap);

    const hasOtTable = Boolean(
      db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'overtime_records'`).get()
    );
    if (hasOtTable) {
    // 1. Replace hardcoded PKR 500 OT rows (or Attendance-synced rows) in unlocked months with formula rate
    const otRows = db
      .prepare(
        `SELECT o.id, o.employee_id, o.ot_date, o.day_type, o.ot_hours, o.ot_rate, o.source
         FROM overtime_records o`
      )
      .all() as Array<{
      id: number;
      employee_id: number;
      ot_date: string;
      day_type: string;
      ot_hours: number;
      ot_rate: number;
      source: string;
    }>;
    const updOt = db.prepare(
      `UPDATE overtime_records SET ot_rate = ?, ot_amount = ?, updated_at = datetime('now') WHERE id = ?`
    );
    for (const ot of otRows) {
      const mKey = String(ot.ot_date || '').slice(0, 7);
      const locked = db
        .prepare(`SELECT id FROM salary_payments WHERE employee_id = ? AND month_key = ? AND COALESCE(is_locked, 0) = 1 LIMIT 1`)
        .get(ot.employee_id, mKey);
      if (locked) continue;
      const isHardcoded500 = Math.abs(Number(ot.ot_rate || 0) - 500) < 0.01;
      if (!isHardcoded500 && ot.source !== 'Attendance') continue;

      const empRow = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(ot.employee_id) as Record<string, unknown> | undefined;
      if (!empRow) continue;
      const policy = resolveEmployeePolicy(empRow as unknown as Parameters<typeof resolveEmployeePolicy>[0], globals);
      const previewRates = computePolicySalary({
        salaryType: String(empRow.salary_type || 'Monthly') as 'Monthly' | 'Daily' | 'Hourly' | 'Contract',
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
        paidAmount: 0,
      }).rates;
      const newRate = ot.day_type === 'Holiday' ? previewRates.holidayOtRate : previewRates.normalOtRate;
      const newAmt = round2Local(Number(ot.ot_hours || 0) * newRate);
      updOt.run(newRate, newAmt, ot.id);
    }
    }

    // 2. Recalculate unlocked Draft salary_payments rows using shared computePolicySalary
    const salCols = (
      db.prepare(`PRAGMA table_info(salary_payments)`).all() as Array<{ name: string }>
    ).map((c) => c.name);
    if (salCols.includes('is_locked') && salCols.includes('approval_status')) {
    const draftSalaries = db
      .prepare(
        `SELECT * FROM salary_payments
         WHERE COALESCE(is_locked, 0) = 0 AND COALESCE(approval_status, 'Draft') = 'Draft'`
      )
      .all() as Array<Record<string, unknown>>;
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
      const empRow = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(empId) as Record<string, unknown> | undefined;
      if (!empRow) continue;
      const policy = resolveEmployeePolicy(empRow as unknown as Parameters<typeof resolveEmployeePolicy>[0], globals);
      const baseSalary = Number(s.base_salary || empRow.monthly_salary || 0);
      const salaryType = String(s.salary_type || empRow.salary_type || 'Monthly') as 'Monthly' | 'Daily' | 'Hourly' | 'Contract';
      const normalOtHrs = Number(s.normal_ot_hours || 0) > 0 || Number(s.holiday_ot_hours || 0) > 0
        ? Number(s.normal_ot_hours || 0)
        : Number(s.ot_hours || 0);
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
        paidAmount: Number(s.amount || 0),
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

    updSetting.run('payroll_divisor_migration_v3', '1');
  }

  // --- Employee Profile Management Columns & Secure Photo/Document Storage ---
  addColumnIfMissing(db, 'employees', 'father_name', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'employees', 'email', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'employees', 'cnic', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'employees', 'date_of_birth', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'employees', 'employment_status', `TEXT NOT NULL DEFAULT 'Active'`);
  addColumnIfMissing(db, 'employees', 'photo_blob', `BLOB`);
  addColumnIfMissing(db, 'employees', 'photo_mime', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'employees', 'photo_updated_at', `TEXT`);
  db.exec(`
    UPDATE employees
    SET employment_status = 'Inactive'
    WHERE is_active = 0 AND (employment_status IS NULL OR employment_status = '' OR employment_status = 'Active');
  `);

  // --- Extended Salary Payroll Approval, Locking & Immutable Policy Snapshot ---
  addColumnIfMissing(db, 'salary_payments', 'approval_status', `TEXT NOT NULL DEFAULT 'Draft'`);
  addColumnIfMissing(db, 'salary_payments', 'is_locked', `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'approved_by', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'salary_payments', 'approved_at', `TEXT`);
  addColumnIfMissing(db, 'salary_payments', 'finalized_by', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'salary_payments', 'finalized_at', `TEXT`);
  addColumnIfMissing(db, 'salary_payments', 'locked_by', `TEXT NOT NULL DEFAULT ''`);
  addColumnIfMissing(db, 'salary_payments', 'locked_at', `TEXT`);
  addColumnIfMissing(db, 'salary_payments', 'normal_ot_hours', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'normal_ot_rate', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'normal_ot_amount', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'holiday_ot_hours', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'holiday_ot_rate', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'holiday_ot_amount', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'late_days', `INTEGER NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'late_deduction_mode', `TEXT NOT NULL DEFAULT 'per_minute'`);
  addColumnIfMissing(db, 'salary_payments', 'policy_snapshot_json', `TEXT NOT NULL DEFAULT '{}'`);

  // --- Leave Requests, Overtime Records & Advance Salary Tables ---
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

  // Seed central Units Master Data once when empty (also preserves any custom historical units on first upgrade)
  const unitsCount = Number((db.prepare(`SELECT COUNT(*) AS c FROM units`).get() as { c: number } | undefined)?.c ?? 0);
  if (unitsCount === 0) {
    const insertUnit = db.prepare(`INSERT OR IGNORE INTO units (name, description, is_active) VALUES (?, ?, 1)`);
    for (const [unitName, desc] of DEFAULT_UNITS) {
      insertUnit.run(unitName, desc);
    }
    const existingUsed = db
      .prepare(
        `SELECT DISTINCT trim(unit) AS u FROM (
           SELECT unit FROM job_orders WHERE trim(COALESCE(unit, '')) != ''
           UNION
           SELECT unit FROM job_order_items WHERE trim(COALESCE(unit, '')) != ''
           UNION
           SELECT unit FROM purchase_items WHERE trim(COALESCE(unit, '')) != ''
           UNION
           SELECT unit FROM products WHERE trim(COALESCE(unit, '')) != ''
         )`
      )
      .all() as Array<{ u: string }>;
    for (const row of existingUsed) {
      if (row.u) insertUnit.run(row.u, 'Imported from existing records');
    }
  }

  // Support Advance, Deduction, and Bonus entries in employee daily ledger
  addColumnIfMissing(db, 'employee_advances', 'entry_type', `TEXT NOT NULL DEFAULT 'Advance'`);

  // Supplier Master Tables (Settings -> Master Data -> Supplier Categories & Supplier Products)
  addColumnIfMissing(db, 'purchase_items', 'supplier_catalog_id', `INTEGER REFERENCES supplier_catalog_products(id) ON DELETE SET NULL`);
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

  const supCatCount = Number((db.prepare(`SELECT COUNT(*) AS c FROM supplier_categories`).get() as { c: number } | undefined)?.c ?? 0);
  if (supCatCount === 0) {
    const insertSupCat = db.prepare(`INSERT OR IGNORE INTO supplier_categories (name, description, is_active) VALUES (?, ?, 1)`);
    for (const [catName, desc] of DEFAULT_SUPPLIER_CATEGORIES) {
      insertSupCat.run(catName, desc);
    }
  }
  const existingSupCats = db
    .prepare(`SELECT DISTINCT trim(category) AS cat FROM suppliers WHERE trim(COALESCE(category, '')) != ''`)
    .all() as Array<{ cat: string }>;
  const ensureSupCat = db.prepare(`INSERT OR IGNORE INTO supplier_categories (name, description, is_active) VALUES (?, ?, 1)`);
  for (const row of existingSupCats) {
    if (row.cat) ensureSupCat.run(row.cat, 'Imported from existing suppliers');
  }

  // --- Employee Loan & Advance Management + Shop Cashbook + Accounting Journal ---
  addColumnIfMissing(db, 'salary_payments', 'loan_id', `INTEGER`);
  addColumnIfMissing(db, 'salary_payments', 'loan_deduction', `REAL NOT NULL DEFAULT 0`);
  addColumnIfMissing(db, 'salary_payments', 'loan_deduction_manual', `INTEGER NOT NULL DEFAULT 0`);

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

export const DEFAULT_SUPPLIER_CATEGORIES: ReadonlyArray<readonly [string, string]> = [
  ['Paper & Board', 'Art paper, bleach board, kraft, sticker, and offset stocks'],
  ['Inks & Chemicals', 'CMYK offset inks, Pantone spot inks, solvents, and washes'],
  ['Pre-Press & Plates', 'CTP plates, film, chemicals, and pre-press consumables'],
  ['Finishing Supplies', 'Lamination rolls, foils, UV varnish, binding wires, and die rules'],
  ['Packaging Materials', 'Cartons, corrugated boxes, shrink wrap, tape, and strapping'],
  ['Machine Parts & Maintenance', 'Spare rollers, blankets, blades, lubricants, and service parts'],
  ['General Supplies', 'General workshop and commercial press materials'],
];

export const DEFAULT_UNITS: ReadonlyArray<readonly [string, string]> = [
  ['Pcs', 'Individual pieces or items'],
  ['Box', 'Boxes'],
  ['Bundle', 'Bundled sheets or stacks'],
  ['Ream', 'Standard 500-sheet paper ream'],
  ['Sheet', 'Single sheets'],
  ['Kg', 'Weight in kilograms'],
  ['Meter', 'Length in meters'],
  ['Roll', 'Paper, vinyl, or film rolls'],
  ['Plate', 'Offset printing plates'],
  ['Thousand', 'Quantities per 1,000'],
  ['Impression', 'Press impressions'],
  ['Copies', 'Printed copies'],
  ['Pages', 'Book or catalogue pages'],
  ['Sets', 'Matched sets'],
  ['Books', 'Bound books or pads'],
  ['Cards', 'Visiting or invitation cards'],
  ['Invitations', 'Invitation card units'],
  ['Gram', 'Weight in grams'],
  ['Feet', 'Length in feet'],
  ['Inch', 'Length in inches'],
  ['Packets', 'Packed quantities'],
  ['Dozen', 'Sets of 12'],
  ['Pack', 'Multi-item packs'],
  ['Liter', 'Liquid volume in liters'],
  ['Bottle', 'Ink or chemical bottles'],
  ['Carton', 'Master cartons'],
];

export function writeAuditLog(
  user: { id?: number | null; username: string },
  action: string,
  entityType: string,
  entityId: string | number,
  details: string
): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO audit_logs (user_id, username, action, entity_type, entity_id, details)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(user.id ?? null, user.username, action, entityType, String(entityId), details);
}

export function createDatabaseBackup(createdBy: string, notes = ''): {
  id: number;
  filename: string;
  size_bytes: number;
  created_by: string;
  notes: string;
  created_at: string;
} {
  const db = getDb();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `usprintings-backup-${stamp}.sqlite`;
  const targetPath = path.resolve(BACKUP_DIR, filename);

  if (!targetPath.startsWith(BACKUP_DIR + path.sep)) {
    throw new Error('Invalid backup target path');
  }

  const escapedPath = targetPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escapedPath}';`);

  const stats = fs.statSync(targetPath);
  const info = db
    .prepare(
      `INSERT INTO backups (filename, size_bytes, created_by, notes) VALUES (?, ?, ?, ?)`
    )
    .run(filename, stats.size, createdBy, notes);

  const row = db.prepare(`SELECT * FROM backups WHERE id = ?`).get(Number(info.lastInsertRowid));
  return row as {
    id: number;
    filename: string;
    size_bytes: number;
    created_by: string;
    notes: string;
    created_at: string;
  };
}

export function restoreDatabaseFromBackup(
  sourceFilePath: string,
  restoredBy: string,
  sourceLabel: string
): { safetyBackupFilename: string; restoredTables: number; verificationStatus: string } {
  const verification = verifyBackupFile(sourceFilePath);
  if (!verification.ok) {
    throw new Error(`Backup verification failed: ${verification.status}`);
  }

  // Always create a safety backup of the current live database before overwriting
  const safety = createDatabaseBackup(restoredBy, `Auto safety backup before restoring ${sourceLabel}`);

  // Checkpoint WAL and close active connection cleanly before replacing the database file
  const currentDb = getDb();
  try {
    currentDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // proceed if checkpoint not required
  }
  closeDb();

  // Remove stale WAL/SHM sidecar files before swapping
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${DB_PATH}${suffix}`;
    if (fs.existsSync(sidecar)) {
      fs.unlinkSync(sidecar);
    }
  }

  // Replace live DB atomically via copy + rename
  const tmpTarget = `${DB_PATH}.restoring`;
  fs.copyFileSync(sourceFilePath, tmpTarget);
  fs.renameSync(tmpTarget, DB_PATH);

  // Reopen, run migrations, record audit entry
  const reopened = getDb();
  const ic = verifyLiveDatabaseIntegrity();
  if (!ic.ok) {
    closeDb();
    const safetyPath = path.resolve(BACKUP_DIR, safety.filename);
    if (fs.existsSync(safetyPath)) {
      for (const suffix of ['-wal', '-shm']) {
        const sidecar = `${DB_PATH}${suffix}`;
        if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
      }
      fs.copyFileSync(safetyPath, tmpTarget);
      fs.renameSync(tmpTarget, DB_PATH);
      getDb();
    }
    throw new Error(`Restored database failed integrity check (${ic.status}). Reverted automatically to ${safety.filename}.`);
  }
  reopened
    .prepare(
      `INSERT INTO audit_logs (user_id, username, action, entity_type, entity_id, details)
       VALUES (NULL, ?, 'RESTORE', 'Database', ?, ?)`
    )
    .run(restoredBy, sourceLabel, `Restored from ${sourceLabel}. Safety backup saved as ${safety.filename}`);

  return {
    safetyBackupFilename: safety.filename,
    restoredTables: verification.tables.length,
    verificationStatus: ic.status,
  };
}

export function syncDocumentSequences(dbOverride?: SQLiteDatabase): void {
  const db = dbOverride || getDb();
  const specs: Array<{ key: string; settingPrefix: string; defaultPrefix: string; table: string; column: string }> = [
    { key: 'customer', settingPrefix: 'prefix_customer', defaultPrefix: 'CUST', table: 'customers', column: 'customer_code' },
    { key: 'job_order', settingPrefix: 'prefix_job_order', defaultPrefix: 'JO', table: 'job_orders', column: 'order_number' },
    { key: 'invoice', settingPrefix: 'prefix_invoice', defaultPrefix: 'INV', table: 'invoices', column: 'invoice_number' },
    { key: 'machine_slip', settingPrefix: 'prefix_machine_slip', defaultPrefix: 'MS', table: 'machine_slips', column: 'slip_number' },
    { key: 'payment', settingPrefix: 'prefix_payment', defaultPrefix: 'REC', table: 'payments', column: 'receipt_number' },
    { key: 'expense', settingPrefix: 'prefix_expense', defaultPrefix: 'EXP', table: 'expenses', column: 'expense_number' },
    { key: 'purchase', settingPrefix: 'prefix_purchase', defaultPrefix: 'PO', table: 'purchases', column: 'purchase_number' },
    { key: 'supplier', settingPrefix: 'prefix_supplier', defaultPrefix: 'SUP', table: 'suppliers', column: 'supplier_code' },
    { key: 'employee', settingPrefix: 'prefix_employee', defaultPrefix: 'EMP', table: 'employees', column: 'employee_code' },
    { key: 'adjustment', settingPrefix: 'prefix_adjustment', defaultPrefix: 'ADJ', table: 'ledger_adjustments', column: 'adjustment_number' },
    { key: 'supplier_payment', settingPrefix: 'prefix_supplier_payment', defaultPrefix: 'SPY', table: 'supplier_payments', column: 'payment_number' },
  ];

  const getSetting = db.prepare(`SELECT setting_value FROM company_settings WHERE setting_key = ?`);
  const upsert = db.prepare(`
    INSERT INTO document_sequences (seq_key, prefix, padding, separator, include_year, last_value)
    VALUES (?, ?, 4, '-', 0, ?)
    ON CONFLICT(seq_key) DO UPDATE SET
      last_value = MAX(document_sequences.last_value, excluded.last_value)
  `);

  for (const s of specs) {
    const prefRow = getSetting.get(s.settingPrefix) as { setting_value?: string } | undefined;
    const prefix = String(prefRow?.setting_value || s.defaultPrefix).trim() || s.defaultPrefix;
    const rows = db.prepare(`SELECT ${s.column} AS code FROM ${s.table}`).all();
    let maxNum = 0;
    for (const r of rows) {
      const m = String(r.code || '').match(/(\d+)$/);
      if (m) {
        const val = parseInt(m[1], 10);
        if (Number.isFinite(val) && val > maxNum) maxNum = val;
      }
    }
    const maxIdRow = db.prepare(`SELECT COALESCE(MAX(id), 0) AS m FROM ${s.table}`).get() as { m?: number } | undefined;
    upsert.run(s.key, prefix, Math.max(maxNum, Number(maxIdRow?.m ?? 0)));
  }
}

export function allocateDocumentNumber(
  seqKey: string,
  table: string,
  column: string,
  fallbackPrefix: string,
  dbOverride?: SQLiteDatabase
): string {
  const db = dbOverride || getDb();
  let row = db.prepare(`SELECT * FROM document_sequences WHERE seq_key = ?`).get(seqKey) as
    | { seq_key: string; prefix: string; padding: number; separator: string; include_year: number; last_value: number }
    | undefined;

  if (!row) {
    syncDocumentSequences(db);
    row = db.prepare(`SELECT * FROM document_sequences WHERE seq_key = ?`).get(seqKey) as typeof row;
  }

  const prefix = row?.prefix || fallbackPrefix;
  const padding = Math.max(3, Math.min(8, Number(row?.padding ?? 4)));
  const separator = row?.separator ?? '-';
  const includeYear = Number(row?.include_year ?? 0) === 1;
  const yearPart = includeYear ? `${new Date().getFullYear()}${separator}` : '';

  let nextVal = Number(row?.last_value ?? 0) + 1;
  let candidate = `${prefix}${separator}${yearPart}${String(nextVal).padStart(padding, '0')}`;
  while (db.prepare(`SELECT 1 FROM ${table} WHERE ${column} = ?`).get(candidate)) {
    nextVal += 1;
    candidate = `${prefix}${separator}${yearPart}${String(nextVal).padStart(padding, '0')}`;
  }

  db.prepare(
    `INSERT INTO document_sequences (seq_key, prefix, padding, separator, include_year, last_value, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(seq_key) DO UPDATE SET last_value = excluded.last_value, updated_at = datetime('now')`
  ).run(seqKey, prefix, padding, separator, includeYear ? 1 : 0, nextVal);

  return candidate;
}
