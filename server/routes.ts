import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  BACKUP_DIR,
  DB_PATH,
  allocateDocumentNumber,
  createDatabaseBackup,
  getDb,
  getDbFileSize,
  restoreDatabaseFromBackup,
  syncDocumentSequences,
  verifyBackupFile,
  verifyLiveDatabaseIntegrity,
  withTransaction,
  writeAuditLog,
} from './db';
import { getDemoDataStatus, removeDemoData, seedDemoData } from './demoData';
import { registerBulkRoutes } from './bulkRoutes';
import { registerHrPayrollRoutes } from './hrPayrollRoutes';
import {
  applyLoanDeductionForConfirmedSalary,
  getEmployeeActiveLoan,
  registerEmployeeLoanRoutes,
} from './employeeLoanRoutes';
import {
  blobToDataUrl,
  diffProfileFields,
  normalizeEmploymentStatus,
  registerEmployeeProfileRoutes,
  sanitizeEmployeeRow,
  statusToIsActive,
  writeEmployeeProfileLog,
} from './employeeProfileRoutes';
import {
  createSession,
  hashPassword,
  loadUserWithPermissions,
  requireAnyPermission,
  requireAuth,
  requirePermission,
  revokeSession,
  revokeUserSessions,
  verifyPassword,
} from './auth';
import {
  assignMachineSchema,
  attendanceBulkSchema,
  attendanceCheckInSchema,
  attendanceCheckOutSchema,
  attendanceEntrySchema,
  attendanceUpdateSchema,
  createUserSchema,
  customerSchema,
  customProductionFieldSchema,
  employeeScheduleSchema,
  employeeSchema,
  expenseCategorySchema,
  expenseSchema,
  invoiceSchema,
  invoiceStatusSchema,
  jobOrderSchema,
  PREDEFINED_PRODUCTION_FIELD_NAMES,
  jobOrderStatusSchema,
  ledgerAdjustmentSchema,
  loginSchema,
  masterDataItemSchema,
  paymentMethodSchema,
  paymentSchema,
  productPropagateUpdateSchema,
  purchaseSchema,
  purchaseUpdateSchema,
  salaryPaymentSchema,
  settingsSchema,
  setupAdminSchema,
  supplierMasterCategorySchema,
  supplierMasterProductSchema,
  supplierPaymentSchema,
  supplierProductSchema,
  supplierProductUpdateSchema,
  supplierSchema,
  updateUserSchema,
} from './validation';
import {
  calculateAdvancedSalary,
  calculateAttendanceSalary,
  calculateDailyAttendanceMetrics,
  extractAttendanceSettings,
  getCurrentTimeHHMM,
  getDaysInMonth,
  getMonthDateBounds,
  isValidMonthKey,
  isValidTimeHHMM,
  monthKeyToLabel,
  monthLabelToKey,
  resolveEmployeeDutySchedule,
  summarizeAttendanceRecords,
  toMonthKey,
  type EmployeeScheduleLike,
} from '../src/lib/attendanceMath';
import {
  computePolicySalary,
  extractGlobalPayrollSettings,
  resolveEmployeePolicy,
} from '../src/lib/payrollPolicy';
import {
  buildCustomerLedger,
  buildSupplierLedger,
  calculateJobOrderTotal,
  calculateOrderFinancials,
  calculatePendingBalance,
  calculateProfit,
  calculateSalaryTotals,
  canSafelyDeleteCustomer,
  deriveInvoiceStatus,
  generateDocumentCode,
} from '../src/lib/erpMath';
import {
  calculatePurchaseTotals,
  normalizePurchaseItemInputs,
  normalizePurchaseItems,
  roundMoney,
  summarizePurchaseItems,
} from '../src/lib/purchaseMath';
import {
  deriveAccountPaymentStatus,
  derivePaymentStatus,
  isValidIsoDate,
  matchesPaymentStatus,
} from '../src/lib/reportFilters';
import {
  extractDynamicJobOrderItemFields,
  formatSpecFieldsDescription,
  parseInvoiceSpecFields,
  type InvoiceSpecField,
} from '../src/lib/invoiceFields';

const APP_VERSION = '3.0.0';

function getLanUrls(port: number): string[] {
  const nets = os.networkInterfaces();
  const urls: string[] = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        urls.push(`http://${net.address}:${port}`);
      }
    }
  }
  return urls;
}

function canViewFinancials(user?: Express.Request['authUser']): boolean {
  if (!user) return false;
  if (user.role_name === 'Administrator') return true;
  return (
    user.permissions.includes('invoices.manage') ||
    user.permissions.includes('payments.manage') ||
    user.permissions.includes('reports.view') ||
    user.permissions.includes('expenses.manage')
  );
}

function maskJobOrderFinancials<T extends Record<string, unknown>>(order: T): T {
  return {
    ...order,
    unit_price: 0,
    subtotal: 0,
    discount_amount: 0,
    total_amount: 0,
    advance_received: 0,
    total_paid: 0,
    remaining_balance: 0,
    financials_restricted: true,
  };
}

function getSettingsMap(): Record<string, string> {
  const db = getDb();
  const rows = db.prepare(`SELECT setting_key, setting_value FROM company_settings`).all();
  const map: Record<string, string> = {};
  for (const r of rows) {
    map[String(r.setting_key)] = String(r.setting_value);
  }
  return map;
}

type SequenceTable =
  | 'customers'
  | 'job_orders'
  | 'invoices'
  | 'payments'
  | 'expenses'
  | 'purchases'
  | 'suppliers'
  | 'employees'
  | 'machine_slips'
  | 'ledger_adjustments'
  | 'supplier_payments';

const SEQ_KEY_BY_TABLE: Record<SequenceTable, string> = {
  customers: 'customer',
  job_orders: 'job_order',
  invoices: 'invoice',
  payments: 'payment',
  expenses: 'expense',
  purchases: 'purchase',
  suppliers: 'supplier',
  employees: 'employee',
  machine_slips: 'machine_slip',
  ledger_adjustments: 'adjustment',
  supplier_payments: 'supplier_payment',
};

function nextSequenceForTable(
  table: SequenceTable,
  column: string,
  prefix: string,
  _pad = 4,
  dbOverride?: ReturnType<typeof getDb>
): string {
  const seqKey = SEQ_KEY_BY_TABLE[table] || table;
  return allocateDocumentNumber(seqKey, table, column, prefix, dbOverride);
}

function nextSupplierProductCode(dbOverride?: ReturnType<typeof getDb>): string {
  const db = dbOverride ?? getDb();
  const rows = db.prepare(`SELECT code FROM supplier_catalog_products WHERE code LIKE 'SPR-%'`).all() as Array<{ code: string }>;
  let maxNum = 0;
  for (const r of rows) {
    const m = /^SPR-(\d+)$/i.exec(String(r.code || '').trim());
    if (m) {
      const n = parseInt(m[1], 10);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  const fallback = Number(db.prepare(`SELECT COALESCE(MAX(id), 0) AS m FROM supplier_catalog_products`).get()?.m ?? 0);
  const next = Math.max(maxNum, fallback) + 1;
  return `SPR-${String(next).padStart(3, '0')}`;
}

function handleZodError(res: Response, error: z.ZodError): void {
  const first = error.issues[0];
  res.status(400).json({
    error: first?.message || 'Invalid request data',
    issues: error.issues,
  });
}

function parseId(raw: string | string[] | undefined): number | null {
  const str = Array.isArray(raw) ? raw[0] : raw;
  const n = Number(str);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function getMonthLabel(ym: string): string {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const [, m] = ym.split('-');
  const idx = Math.max(0, Math.min(11, parseInt(m, 10) - 1));
  return `${months[idx]} ${ym.slice(2, 4)}`;
}

/**
 * Strictly projects production-only fields for a machine slip (ZERO financial fields).
 */
function buildProductionSlipPayload(db: ReturnType<typeof getDb>, slipId: number) {
  const slip = db
    .prepare(
      `SELECT ms.id, ms.slip_number, ms.job_order_id, ms.machine_id, ms.machine_name,
              ms.operator_name, ms.slip_date, ms.production_notes, ms.reprint_count,
              ms.created_by, ms.created_at,
              jo.order_number, jo.due_date AS delivery_date,
              c.name AS customer_name, c.company_name AS customer_company
       FROM machine_slips ms
       JOIN job_orders jo ON jo.id = ms.job_order_id
       JOIN customers c ON c.id = jo.customer_id
       WHERE ms.id = ?`
    )
    .get(slipId);

  if (!slip) return null;

  const rawItems = db
    .prepare(
      `SELECT product_name, quantity, unit, custom_width, custom_height, paper_type, gsm,
              paper_size, printing_colours, printing_sides, finishing, special_instructions
       FROM job_order_items
       WHERE job_order_id = ?
       ORDER BY id ASC`
    )
    .all(Number(slip.job_order_id));

  const items = rawItems.map((it) => {
    const w = String(it.custom_width || '').trim();
    const h = String(it.custom_height || '').trim();
    const productSize = w && h ? `${w} × ${h}` : w || h || String(it.paper_size || 'Standard');
    return {
      product_name: String(it.product_name),
      quantity: Number(it.quantity),
      unit: String(it.unit || 'pcs'),
      product_size: productSize,
      paper_type: String(it.paper_type || ''),
      gsm: String(it.gsm || ''),
      paper_size: String(it.paper_size || ''),
      printing_colours: String(it.printing_colours || ''),
      printing_sides: String(it.printing_sides || ''),
      finishing: String(it.finishing || ''),
      special_instructions: String(it.special_instructions || ''),
    };
  });

  return {
    id: Number(slip.id),
    slip_number: String(slip.slip_number),
    job_order_id: Number(slip.job_order_id),
    order_number: String(slip.order_number),
    customer_name: String(slip.customer_name),
    customer_company: String(slip.customer_company || ''),
    machine_id: slip.machine_id ? Number(slip.machine_id) : null,
    machine_name: String(slip.machine_name || ''),
    operator_name: String(slip.operator_name || ''),
    slip_date: String(slip.slip_date),
    delivery_date: String(slip.delivery_date),
    production_notes: String(slip.production_notes || ''),
    reprint_count: Number(slip.reprint_count || 0),
    created_by: String(slip.created_by || 'system'),
    created_at: String(slip.created_at),
    items,
  };
}

/**
 * Single authoritative customer balance computation helper (used across Dashboard, Customers, Profile, Ledger).
 */
function getCustomerBalanceTotals(db: ReturnType<typeof getDb>, customerId?: number) {
  const whereCust = customerId ? `WHERE id = ?` : '';
  const whereFk = customerId ? `WHERE customer_id = ?` : '';
  const whereInv = customerId
    ? `WHERE customer_id = ? AND status NOT IN ('Cancelled', 'Void')`
    : `WHERE status NOT IN ('Cancelled', 'Void')`;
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
    pending: calculatePendingBalance(opening, invoiced, paid, debitAdj, creditAdj),
  };
}

/**
 * Returns the active (non-cancelled) invoice ID for a given job order, if one exists.
 */
function getActiveInvoiceIdForJobOrder(tx: ReturnType<typeof getDb>, jobOrderId: number): number | null {
  const row = tx
    .prepare(`SELECT id FROM invoices WHERE job_order_id = ? AND status != 'Cancelled' ORDER BY id DESC LIMIT 1`)
    .get(jobOrderId);
  return row ? Number(row.id) : null;
}

/**
 * Recomputes authoritative Invoice paid_amount/status and Job Order remaining_balance
 * strictly from the central `payments` table (single source of truth, zero duplication).
 */
function recomputeInvoiceAndJobOrder(
  tx: ReturnType<typeof getDb>,
  invoiceId: number | null | undefined,
  jobOrderId: number | null | undefined
): void {
  let effectiveJoId = jobOrderId ? Number(jobOrderId) : null;

  if (invoiceId) {
    const inv = tx
      .prepare(`SELECT id, job_order_id, total_amount, status FROM invoices WHERE id = ?`)
      .get(Number(invoiceId));
    if (inv) {
      if (!effectiveJoId && inv.job_order_id) {
        effectiveJoId = Number(inv.job_order_id);
      }
      const paidRow = effectiveJoId
        ? tx
            .prepare(
              `SELECT COALESCE(SUM(amount), 0) AS s FROM payments
               WHERE invoice_id = ? OR (job_order_id = ? AND invoice_id IS NULL)`
            )
            .get(Number(inv.id), effectiveJoId)
        : tx
            .prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE invoice_id = ?`)
            .get(Number(inv.id));
      const totalPaid = Math.round(Number(paidRow?.s ?? 0) * 100) / 100;
      const nextStatus =
        String(inv.status) === 'Cancelled'
          ? 'Cancelled'
          : deriveInvoiceStatus(Number(inv.total_amount ?? 0), totalPaid);
      tx.prepare(
        `UPDATE invoices SET paid_amount = ?, status = ?, updated_at = datetime('now') WHERE id = ?`
      ).run(totalPaid, nextStatus, Number(inv.id));
    }
  }

  if (effectiveJoId) {
    const jo = tx.prepare(`SELECT id, total_amount FROM job_orders WHERE id = ?`).get(effectiveJoId);
    if (jo) {
      const paidRow = tx
        .prepare(
          `SELECT COALESCE(SUM(amount), 0) AS s FROM payments
           WHERE job_order_id = ?
              OR (invoice_id IS NOT NULL AND invoice_id IN (
                    SELECT id FROM invoices WHERE job_order_id = ? AND status != 'Cancelled'
                  ))`
        )
        .get(effectiveJoId, effectiveJoId);
      const totalPaid = Math.round(Number(paidRow?.s ?? 0) * 100) / 100;
      const remaining = Math.max(0, Math.round((Number(jo.total_amount ?? 0) - totalPaid) * 100) / 100);
      tx.prepare(`UPDATE job_orders SET remaining_balance = ?, updated_at = datetime('now') WHERE id = ?`).run(
        remaining,
        effectiveJoId
      );
    }
  }
}

/**
 * Keeps exactly ONE central Advance payment row in `payments` synchronized with a Job Order's
 * `advance_received` field. Never duplicates records and never touches additional `Payment` rows.
 */
function syncJobOrderAdvancePayment(
  tx: ReturnType<typeof getDb>,
  opts: {
    jobOrderId: number;
    orderNumber: string;
    customerId: number;
    desiredAdvance: number;
    paymentDate: string;
    method?: string;
    invoiceId?: number | null;
    onlyIfNoPaymentsExist?: boolean;
  }
): void {
  const advance = Math.max(0, Math.round(opts.desiredAdvance * 100) / 100);
  if (opts.onlyIfNoPaymentsExist) {
    const existingCount = Number(
      tx.prepare(`SELECT COUNT(*) AS c FROM payments WHERE job_order_id = ?`).get(opts.jobOrderId)?.c ?? 0
    );
    if (existingCount > 0) return;
  }

  const existingAdv = tx
    .prepare(`SELECT id, invoice_id, amount, customer_id, payment_date FROM payments WHERE job_order_id = ? AND payment_type = 'Advance' ORDER BY id ASC LIMIT 1`)
    .get(opts.jobOrderId);
  const linkedInvId = opts.invoiceId !== undefined ? opts.invoiceId : getActiveInvoiceIdForJobOrder(tx, opts.jobOrderId);

  if (advance > 0) {
    if (existingAdv) {
      const nextInvId = existingAdv.invoice_id ? Number(existingAdv.invoice_id) : linkedInvId;
      tx.prepare(
        `UPDATE payments
         SET customer_id = ?, invoice_id = ?, amount = ?, payment_date = ?
         WHERE id = ?`
      ).run(opts.customerId, nextInvId, advance, opts.paymentDate, Number(existingAdv.id));
    } else {
      const settings = getSettingsMap();
      const receiptNumber = nextSequenceForTable('payments', 'receipt_number', settings.prefix_payment || 'REC', 4, tx);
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
        opts.method || 'Cash',
        `Advance payment for ${opts.orderNumber}`
      );
    }
  } else if (existingAdv) {
    tx.prepare(`DELETE FROM payments WHERE id = ?`).run(Number(existingAdv.id));
  }
}

/**
 * Links any unattached Job Order payments (e.g. Advance paid before invoicing) to the newly created invoice.
 */
function linkJobOrderPaymentsToInvoice(
  tx: ReturnType<typeof getDb>,
  jobOrderId: number,
  invoiceId: number
): void {
  tx.prepare(`UPDATE payments SET invoice_id = ? WHERE job_order_id = ? AND invoice_id IS NULL`).run(
    invoiceId,
    jobOrderId
  );
}

type MasterKey =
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

const MASTER_KEYS = new Set<string>([
  'machine_categories',
  'machines',
  'product_categories',
  'products',
  'supplier_categories',
  'supplier_products',
  'paper_types',
  'gsm_options',
  'paper_sizes',
  'printing_colours',
  'finishing_options',
  'units',
]);

export function createApiRouter(): Router {
  const router = Router();

  // ---------------- HEALTH (public summary) ----------------
  router.get('/health', (_req: Request, res: Response) => {
    try {
      const db = getDb();
      db.prepare('SELECT 1 AS ok').get();
      res.json({
        ok: true,
        db_engine: 'SQLite 3 (WAL Mode)',
        db_connected: true,
        app_version: APP_VERSION,
        uptime_seconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.status(500).json({ ok: false, db_connected: false, error: 'Database unavailable' });
    }
  });

  // ---------------- AUTH ROUTES ----------------
  router.get('/auth/status', (_req: Request, res: Response) => {
    const db = getDb();
    const count = Number(db.prepare(`SELECT COUNT(*) AS c FROM users`).get()?.c ?? 0);
    const settings = getSettingsMap();
    const envAdminConfigured = Boolean(process.env.ADMIN_PASSWORD?.trim());
    res.json({
      setupRequired: count === 0 && !envAdminConfigured,
      hasUsers: count > 0,
      companyName: settings.company_name || 'US PRINTINGS',
      tagline: settings.tagline || 'Customized Printing Solutions',
      currency: settings.currency || 'PKR',
    });
  });

  router.post('/auth/setup', (req: Request, res: Response) => {
    const parsed = setupAdminSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }

    if (process.env.ADMIN_PASSWORD?.trim()) {
      res.status(403).json({
        error: 'An administrator account is already configured via environment secrets (ADMIN_USERNAME / ADMIN_PASSWORD). Please switch to Sign In.',
      });
      return;
    }

    try {
      const created = withTransaction((tx) => {
        const count = Number(tx.prepare(`SELECT COUNT(*) AS c FROM users`).get()?.c ?? 0);
        if (count > 0) throw new Error('ALREADY_INITIALIZED');
        const roleRow = tx.prepare(`SELECT id FROM roles WHERE name = 'Administrator'`).get();
        if (!roleRow) throw new Error('MISSING_ROLE');
        const { hash, salt } = hashPassword(parsed.data.password);
        const info = tx
          .prepare(
            `INSERT INTO users (username, full_name, email, password_hash, password_salt, role_id, is_active, last_login_at)
             VALUES (?, ?, ?, ?, ?, ?, 1, datetime('now'))`
          )
          .run(parsed.data.username.toLowerCase(), parsed.data.full_name, parsed.data.email, hash, salt, Number(roleRow.id));
        return Number(info.lastInsertRowid);
      });

      const token = createSession(created);
      const user = loadUserWithPermissions(created);
      writeAuditLog({ id: created, username: user?.username || parsed.data.username }, 'SETUP_ADMIN', 'User', created, 'Initial administrator account claimed.');
      res.status(201).json({ token, user });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'ALREADY_INITIALIZED') {
        res.status(403).json({ error: 'Administrator account has already been configured. Please sign in.' });
        return;
      }
      res.status(500).json({ error: 'Failed to initialize administrator account.' });
    }
  });

  const loginAttempts = new Map<string, { count: number; resetAt: number }>();
  const LOGIN_WINDOW_MS = 15 * 60 * 1000;
  const LOGIN_MAX_ATTEMPTS = 15;

  router.post('/auth/login', (req: Request, res: Response) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      handleZodError(res, parsed.error);
      return;
    }

    const attemptKey = `${req.ip || 'local'}:${parsed.data.username.toLowerCase()}`;
    const nowMs = Date.now();
    const attempt = loginAttempts.get(attemptKey);
    if (attempt && attempt.resetAt > nowMs && attempt.count >= LOGIN_MAX_ATTEMPTS) {
      const waitMin = Math.max(1, Math.ceil((attempt.resetAt - nowMs) / 60000));
      res.status(429).json({ error: `Too many failed sign-in attempts. Please wait ${waitMin} minute(s) and try again.` });
      return;
    }

    const db = getDb();
    const row = db
      .prepare(`SELECT id, username, password_hash, password_salt, is_active FROM users WHERE lower(username) = ?`)
      .get(parsed.data.username.toLowerCase());

    if (!row || !verifyPassword(parsed.data.password, String(row.password_hash), String(row.password_salt))) {
      const nextCount = attempt && attempt.resetAt > nowMs ? attempt.count + 1 : 1;
      loginAttempts.set(attemptKey, { count: nextCount, resetAt: nowMs + LOGIN_WINDOW_MS });
      if (loginAttempts.size > 500) {
        for (const [k, v] of loginAttempts) {
          if (v.resetAt <= nowMs) loginAttempts.delete(k);
        }
      }
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }

    if (Number(row.is_active) !== 1) {
      res.status(403).json({ error: 'This user account is deactivated. Contact an administrator.' });
      return;
    }

    loginAttempts.delete(attemptKey);
    const userId = Number(row.id);
    db.prepare(`UPDATE users SET last_login_at = datetime('now') WHERE id = ?`).run(userId);
    const token = createSession(userId);
    const user = loadUserWithPermissions(userId);
    writeAuditLog({ id: userId, username: String(row.username) }, 'LOGIN', 'Auth', userId, 'User signed into US Printings ERP.');
    res.json({ token, user });
  });

  router.post('/auth/logout', requireAuth, (req: Request, res: Response) => {
    if (req.sessionTokenHash) revokeSession(req.sessionTokenHash);
    if (req.authUser) writeAuditLog(req.authUser, 'LOGOUT', 'Auth', req.authUser.id, 'User signed out.');
    res.json({ ok: true });
  });

  router.get('/auth/me', requireAuth, (req: Request, res: Response) => {
    res.json({ user: req.authUser });
  });

  // Protect all subsequent API endpoints
  router.use(requireAuth);

  // ---------------- GLOBAL SEARCH ----------------
  router.get('/search', (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    if (!q || q.length < 2) {
      res.json({ results: [] });
      return;
    }
    const db = getDb();
    const like = `%${q}%`;
    const results: Array<{
      type: 'customer' | 'product' | 'job_order' | 'invoice' | 'machine_slip' | 'payment';
      id: number;
      ref: string;
      title: string;
      subtitle: string;
      meta: string;
      customer_id?: number;
      job_order_id?: number;
    }> = [];

    for (const c of db
      .prepare(
        `SELECT id, customer_code, name, company_name, mobile FROM customers
         WHERE lower(name) LIKE ? OR lower(company_name) LIKE ? OR lower(mobile) LIKE ? OR lower(customer_code) LIKE ?
         LIMIT 5`
      )
      .all(like, like, like, like)) {
      results.push({
        type: 'customer',
        id: Number(c.id),
        ref: String(c.customer_code),
        title: String(c.name),
        subtitle: String(c.company_name || 'Individual Account'),
        meta: String(c.mobile),
        customer_id: Number(c.id),
      });
    }

    for (const jo of db
      .prepare(
        `SELECT jo.id, jo.order_number, jo.product_name, jo.status, jo.customer_id, c.name AS customer_name
         FROM job_orders jo
         JOIN customers c ON c.id = jo.customer_id
         LEFT JOIN job_order_items joi ON joi.job_order_id = jo.id
         WHERE lower(jo.order_number) LIKE ? OR lower(jo.product_name) LIKE ? OR lower(c.name) LIKE ? OR lower(COALESCE(joi.product_name, '')) LIKE ?
         GROUP BY jo.id
         LIMIT 6`
      )
      .all(like, like, like, like)) {
      results.push({
        type: 'job_order',
        id: Number(jo.id),
        ref: String(jo.order_number),
        title: String(jo.product_name),
        subtitle: String(jo.customer_name),
        meta: String(jo.status),
        customer_id: Number(jo.customer_id),
        job_order_id: Number(jo.id),
      });
    }

    const allowFinancials = canViewFinancials(req.authUser);

    if (allowFinancials) {
      for (const inv of db
        .prepare(
          `SELECT i.id, i.invoice_number, i.status, i.total_amount, i.customer_id, c.name AS customer_name
           FROM invoices i
           JOIN customers c ON c.id = i.customer_id
           LEFT JOIN invoice_items ii ON ii.invoice_id = i.id
           WHERE lower(i.invoice_number) LIKE ? OR lower(c.name) LIKE ? OR lower(COALESCE(ii.product_name, '')) LIKE ?
           GROUP BY i.id
           LIMIT 5`
        )
        .all(like, like, like)) {
        results.push({
          type: 'invoice',
          id: Number(inv.id),
          ref: String(inv.invoice_number),
          title: `Invoice — ${String(inv.customer_name)}`,
          subtitle: `Total ${Number(inv.total_amount).toLocaleString()}`,
          meta: String(inv.status),
          customer_id: Number(inv.customer_id),
        });
      }
    }

    for (const ms of db
      .prepare(
        `SELECT ms.id, ms.slip_number, ms.machine_name, ms.job_order_id, jo.order_number, c.name AS customer_name
         FROM machine_slips ms
         JOIN job_orders jo ON jo.id = ms.job_order_id
         JOIN customers c ON c.id = jo.customer_id
         WHERE lower(ms.slip_number) LIKE ? OR lower(ms.machine_name) LIKE ? OR lower(jo.order_number) LIKE ?
         LIMIT 5`
      )
      .all(like, like, like)) {
      results.push({
        type: 'machine_slip',
        id: Number(ms.id),
        ref: String(ms.slip_number),
        title: `Machine Slip · ${String(ms.order_number)}`,
        subtitle: `${String(ms.customer_name)}`,
        meta: String(ms.machine_name),
        job_order_id: Number(ms.job_order_id),
      });
    }

    if (allowFinancials) {
      for (const pay of db
        .prepare(
          `SELECT p.id, p.receipt_number, p.amount, p.method, p.customer_id, c.name AS customer_name
           FROM payments p JOIN customers c ON c.id = p.customer_id
           WHERE lower(p.receipt_number) LIKE ? OR lower(p.reference_no) LIKE ? OR lower(c.name) LIKE ?
           LIMIT 5`
        )
        .all(like, like, like)) {
        results.push({
          type: 'payment',
          id: Number(pay.id),
          ref: String(pay.receipt_number),
          title: `Receipt — ${String(pay.customer_name)}`,
          subtitle: `${String(pay.method)}`,
          meta: Number(pay.amount).toLocaleString(),
          customer_id: Number(pay.customer_id),
        });
      }
    }

    for (const prd of db
      .prepare(
        `SELECT p.id, p.code, p.name, pc.name AS category_name, p.unit
         FROM products p LEFT JOIN product_categories pc ON pc.id = p.category_id
         WHERE lower(p.name) LIKE ? OR lower(p.code) LIKE ?
         LIMIT 5`
      )
      .all(like, like)) {
      results.push({
        type: 'product',
        id: Number(prd.id),
        ref: String(prd.code),
        title: String(prd.name),
        subtitle: String(prd.category_name || 'Uncategorized'),
        meta: String(prd.unit || 'pcs'),
      });
    }

    res.json({ results });
  });

  // ---------------- SYSTEM INFO ----------------
  router.get('/system/info', requireAnyPermission(['settings.manage', 'backups.manage']), (_req: Request, res: Response) => {
    const db = getDb();
    const tables = [
      'customers', 'job_orders', 'job_order_items', 'machine_slips', 'invoices',
      'payments', 'expenses', 'suppliers', 'purchases', 'employees', 'machines',
      'products', 'users', 'audit_logs',
    ];
    const table_counts: Record<string, number> = {};
    for (const t of tables) {
      table_counts[t] = Number(db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get()?.c ?? 0);
    }
    res.json({
      ok: true,
      db_engine: 'SQLite 3 (WAL Mode)',
      db_path: DB_PATH,
      db_connected: true,
      db_size_bytes: getDbFileSize(),
      app_version: APP_VERSION,
      table_counts,
      timestamp: new Date().toISOString(),
    });
  });

  // ---------------- DASHBOARD ----------------
  router.get('/dashboard', (req: Request, res: Response) => {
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

    const latestMonthRow = db
      .prepare(
        `SELECT MAX(ym) AS max_ym FROM (
           SELECT substr(invoice_date, 1, 7) AS ym FROM invoices
           UNION
           SELECT substr(expense_date, 1, 7) AS ym FROM expenses
           UNION
           SELECT substr(purchase_date, 1, 7) AS ym FROM purchases WHERE status != 'Cancelled'
           UNION
           SELECT substr(payment_date, 1, 7) AS ym FROM payments
         )`
      )
      .get();

    const anchorYm = String(latestMonthRow?.max_ym || new Date().toISOString().slice(0, 7));
    const [ay, am] = anchorYm.split('-').map((n) => parseInt(n, 10));
    const monthsList: string[] = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(Date.UTC(ay, am - 1 - i, 1));
      monthsList.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
    }

    const salesByMonth = new Map<string, number>();
    for (const r of db
      .prepare(`SELECT substr(invoice_date, 1, 7) AS ym, SUM(total_amount) AS total FROM invoices WHERE status NOT IN ('Cancelled', 'Void') GROUP BY ym`)
      .all()) salesByMonth.set(String(r.ym), Number(r.total ?? 0));

    const expByMonth = new Map<string, number>();
    for (const r of db.prepare(`SELECT substr(expense_date, 1, 7) AS ym, SUM(amount) AS total FROM expenses GROUP BY ym`).all()) {
      expByMonth.set(String(r.ym), Number(r.total ?? 0));
    }

    const purchasesByMonth = new Map<string, number>();
    for (const r of db
      .prepare(`SELECT substr(purchase_date, 1, 7) AS ym, SUM(total_amount) AS total FROM purchases WHERE status != 'Cancelled' GROUP BY ym`)
      .all()) {
      purchasesByMonth.set(String(r.ym), Number(r.total ?? 0));
    }

    const payByMonth = new Map<string, number>();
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

    const job_status_breakdown = db
      .prepare(`SELECT status, COUNT(*) AS count, COALESCE(SUM(total_amount), 0) AS amount FROM job_orders GROUP BY status ORDER BY count DESC`)
      .all()
      .map((r) => ({ status: String(r.status), count: Number(r.count), amount: Number(r.amount) }));

    const recent_orders = db
      .prepare(
        `SELECT jo.*, c.name AS customer_name, c.company_name AS customer_company, m.name AS machine_name
         FROM job_orders jo
         JOIN customers c ON c.id = jo.customer_id
         LEFT JOIN machines m ON m.id = jo.machine_id
         ORDER BY jo.order_date DESC, jo.id DESC
         LIMIT 8`
      )
      .all();

    const notifications: Array<{ id: string; title: string; detail: string; severity: 'info' | 'warning' | 'urgent'; date: string }> = [];
    for (const u of db
      .prepare(`SELECT order_number, product_name, due_date, status FROM job_orders WHERE priority = 'Urgent' AND status NOT IN ('Delivered', 'Cancelled') ORDER BY due_date ASC LIMIT 3`)
      .all()) {
      notifications.push({
        id: `urg-${u.order_number}`,
        title: `Urgent Order ${u.order_number}`,
        detail: `${u.product_name} · ${u.status} · Due ${u.due_date}`,
        severity: 'urgent',
        date: String(u.due_date),
      });
    }

    const unpaidCount = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM invoices WHERE status IN ('Unpaid', 'Partially Paid')`).get()?.c ?? 0
    );
    if (allowFinancials && unpaidCount > 0) {
      notifications.push({
        id: 'unpaid-invoices',
        title: `${unpaidCount} Open Invoice${unpaidCount > 1 ? 's' : ''}`,
        detail: `Outstanding receivables across customer ledgers.`,
        severity: 'warning',
        date: new Date().toISOString().slice(0, 10),
      });
    }

    for (const m of db.prepare(`SELECT code, name FROM machines WHERE status = 'Maintenance' LIMIT 2`).all()) {
      notifications.push({
        id: `maint-${m.code}`,
        title: 'Machine Maintenance',
        detail: `${m.name} (${m.code}) is marked under maintenance.`,
        severity: 'info',
        date: new Date().toISOString().slice(0, 10),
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
        current_month_purchases: allowFinancials ? currentMonthPurchases : 0,
      },
      monthly_overview: allowFinancials
        ? monthly_overview
        : monthly_overview.map((m) => ({ ...m, sales: 0, expenses: 0, purchases: 0, payments: 0, profit: 0 })),
      job_status_breakdown: allowFinancials
        ? job_status_breakdown
        : job_status_breakdown.map((s) => ({ ...s, amount: 0 })),
      recent_orders: allowFinancials
        ? recent_orders
        : recent_orders.map((o) => maskJobOrderFinancials(o as Record<string, unknown>)),
      notifications,
    });
  });

  // ---------------- CUSTOMERS ----------------
  router.get('/customers', requirePermission('customers.view'), (req: Request, res: Response) => {
    const db = getDb();
    const search = String(req.query.search || '').trim().toLowerCase();
    const typeFilter = String(req.query.type || 'all').trim();
    const statusFilter = String(req.query.status || 'all').trim();
    const paymentStatusFilter = String(req.query.payment_status || 'all').trim();
    const fromDate = String(req.query.from || '').trim();
    const toDate = String(req.query.to || '').trim();

    const conditions: string[] = [];
    const params: string[] = [];

    if (search) {
      const like = `%${search}%`;
      conditions.push(`(lower(c.name) LIKE ? OR lower(c.company_name) LIKE ? OR lower(c.mobile) LIKE ? OR lower(c.whatsapp) LIKE ? OR lower(c.email) LIKE ? OR lower(c.customer_code) LIKE ?)`);
      params.push(like, like, like, like, like, like);
    }
    if (typeFilter && typeFilter !== 'all') {
      conditions.push(`c.customer_type = ?`);
      params.push(typeFilter);
    }
    if (statusFilter === 'active') conditions.push(`c.is_active = 1`);
    else if (statusFilter === 'inactive') conditions.push(`c.is_active = 0`);
    if (isValidIsoDate(fromDate)) {
      conditions.push(`c.registration_date >= ?`);
      params.push(fromDate);
    }
    if (isValidIsoDate(toDate)) {
      conditions.push(`c.registration_date <= ?`);
      params.push(toDate);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = db
      .prepare(
        `SELECT c.*,
                COALESCE((SELECT SUM(i.total_amount) FROM invoices i WHERE i.customer_id = c.id AND i.status NOT IN ('Cancelled', 'Void')), 0) AS total_invoiced,
                COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.customer_id = c.id), 0) AS total_paid,
                COALESCE((SELECT SUM(a.amount) FROM ledger_adjustments a WHERE a.customer_id = c.id AND a.type = 'Debit'), 0) AS total_debit_adj,
                COALESCE((SELECT SUM(a.amount) FROM ledger_adjustments a WHERE a.customer_id = c.id AND a.type = 'Credit'), 0) AS total_credit_adj,
                COALESCE((SELECT COUNT(*) FROM job_orders jo WHERE jo.customer_id = c.id), 0) AS job_order_count
         FROM customers c
         ${where}
         ORDER BY c.id DESC`
      )
      .all(...params);

    const customers = rows
      .map((r) => {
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
          payment_status: paymentStatus,
        };
      })
      .filter((c) => matchesPaymentStatus(c.payment_status, paymentStatusFilter));

    res.json({ customers });
  });

  router.get('/customers/:id/profile', requirePermission('customers.view'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid customer ID' }); return; }

    const db = getDb();
    const customer = db.prepare(`SELECT * FROM customers WHERE id = ?`).get(id);
    if (!customer) { res.status(404).json({ error: 'Customer not found' }); return; }

    const job_orders = db
      .prepare(
        `SELECT jo.*, m.name AS machine_name,
                (SELECT COUNT(*) FROM machine_slips ms WHERE ms.job_order_id = jo.id) AS slip_count,
                (SELECT i.id FROM invoices i WHERE i.job_order_id = jo.id AND i.status != 'Cancelled' LIMIT 1) AS invoice_id,
                (SELECT i.invoice_number FROM invoices i WHERE i.job_order_id = jo.id AND i.status != 'Cancelled' LIMIT 1) AS invoice_number
         FROM job_orders jo
         LEFT JOIN machines m ON m.id = jo.machine_id
         WHERE jo.customer_id = ?
         ORDER BY jo.order_date DESC, jo.id DESC`
      )
      .all(id);

    const invoices = db
      .prepare(
        `SELECT i.*, jo.order_number,
                (SELECT GROUP_CONCAT(ii.product_name, ', ') FROM invoice_items ii WHERE ii.invoice_id = i.id) AS product_summary
         FROM invoices i
         LEFT JOIN job_orders jo ON jo.id = i.job_order_id
         WHERE i.customer_id = ?
         ORDER BY i.invoice_date DESC, i.id DESC`
      )
      .all(id);

    const payments = db
      .prepare(
        `SELECT p.*, i.invoice_number
         FROM payments p
         LEFT JOIN invoices i ON i.id = p.invoice_id
         WHERE p.customer_id = ?
         ORDER BY p.payment_date DESC, p.id DESC`
      )
      .all(id);

    const adjustments = db
      .prepare(`SELECT * FROM ledger_adjustments WHERE customer_id = ? ORDER BY adjustment_date DESC, id DESC`)
      .all(id);

    const slipIds = db
      .prepare(
        `SELECT ms.id FROM machine_slips ms
         JOIN job_orders jo ON jo.id = ms.job_order_id
         WHERE jo.customer_id = ?
         ORDER BY ms.slip_date DESC, ms.id DESC`
      )
      .all(id);
    const machine_slips = slipIds
      .map((s) => buildProductionSlipPayload(db, Number(s.id)))
      .filter((s): s is NonNullable<typeof s> => s !== null);

    const totals = getCustomerBalanceTotals(db, id);
    const totalSales = job_orders
      .filter((j) => String(j.status) !== 'Cancelled')
      .reduce((acc, j) => acc + Number(j.total_amount ?? 0), 0);
    const activeOrders = job_orders.filter((j) => !['Delivered', 'Cancelled'].includes(String(j.status))).length;
    const completedOrders = job_orders.filter((j) => ['Completed', 'Delivered'].includes(String(j.status))).length;

    const ledger = buildCustomerLedger(
      totals.opening,
      String(customer.registration_date),
      invoices.map((i) => ({
        id: Number(i.id),
        invoice_number: String(i.invoice_number),
        invoice_date: String(i.invoice_date),
        total_amount: Number(i.total_amount),
        status: String(i.status),
        notes: String(i.notes || ''),
      })),
      payments.map((p) => ({
        id: Number(p.id),
        receipt_number: String(p.receipt_number),
        payment_date: String(p.payment_date),
        amount: Number(p.amount),
        method: String(p.method),
        reference_no: String(p.reference_no || ''),
      })),
      adjustments.map((a) => ({
        id: Number(a.id),
        adjustment_number: String(a.adjustment_number),
        adjustment_date: String(a.adjustment_date),
        type: String(a.type) as 'Debit' | 'Credit',
        amount: Number(a.amount),
        reason: String(a.reason || ''),
      })),
      job_orders.map((jo) => ({
        id: Number(jo.id),
        order_number: String(jo.order_number),
        order_date: String(jo.order_date),
        product_name: String(jo.product_name),
        total_amount: Number(jo.total_amount),
        status: String(jo.status),
      }))
    );

    const monthlyMap = new Map<string, { sales: number; payments: number }>();
    for (const inv of invoices) {
      if (String(inv.status) === 'Cancelled') continue;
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
    const monthly_sales = Array.from(monthlyMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([ym, vals]) => ({ month: getMonthLabel(ym), sales: vals.sales, payments: vals.payments }));

    res.json({
      customer: {
        ...customer,
        total_invoiced: totals.invoiced,
        total_paid: totals.paid,
        pending_balance: totals.pending,
        job_order_count: job_orders.length,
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
        completed_orders: completedOrders,
      },
      job_orders,
      invoices,
      payments,
      machine_slips,
      adjustments,
      ledger,
      monthly_sales,
    });
  });

  router.post('/customers/:id/adjustments', requirePermission('payments.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid customer ID' }); return; }
    const parsed = ledgerAdjustmentSchema.safeParse({ ...req.body, customer_id: id });
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    try {
      const created = withTransaction((tx) => {
        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(id);
        if (!cust) throw new Error('NOT_FOUND');
        const settings = getSettingsMap();
        const adjNo = nextSequenceForTable('ledger_adjustments', 'adjustment_number', settings.prefix_adjustment || 'ADJ', 4, tx);
        const info = tx
          .prepare(
            `INSERT INTO ledger_adjustments (adjustment_number, customer_id, adjustment_date, type, amount, reason, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(adjNo, id, parsed.data.adjustment_date, parsed.data.type, parsed.data.amount, parsed.data.reason, req.authUser?.username || 'system');
        return { id: Number(info.lastInsertRowid), adjNo, name: String(cust.name) };
      });
      if (req.authUser) {
        writeAuditLog(req.authUser, 'ADJUSTMENT', 'Customer', created.adjNo, `${parsed.data.type} adjustment of ${parsed.data.amount} for ${created.name}: ${parsed.data.reason}`);
      }
      res.status(201).json({ adjustment: getDb().prepare(`SELECT * FROM ledger_adjustments WHERE id = ?`).get(created.id) });
    } catch (err) {
      if (err instanceof Error && err.message === 'NOT_FOUND') {
        res.status(404).json({ error: 'Customer not found' });
        return;
      }
      res.status(500).json({ error: 'Failed to post ledger adjustment' });
    }
  });

  router.post('/customers', requirePermission('customers.manage'), (req: Request, res: Response) => {
    const parsed = customerSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    const settings = getSettingsMap();
    const regDate = parsed.data.registration_date || new Date().toISOString().slice(0, 10);
    const { created, code } = withTransaction((tx) => {
      const nextCode = nextSequenceForTable('customers', 'customer_code', settings.prefix_customer || 'CUST', 4, tx);
      const info = tx
        .prepare(
          `INSERT INTO customers (
             customer_code, name, company_name, mobile, whatsapp, email, address,
             customer_type, opening_balance, notes, registration_date, is_active
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          nextCode, parsed.data.name, parsed.data.company_name, parsed.data.mobile,
          parsed.data.whatsapp || parsed.data.mobile, parsed.data.email || '', parsed.data.address,
          parsed.data.customer_type || 'Commercial',
          parsed.data.opening_balance, parsed.data.notes, regDate, parsed.data.is_active
        );
      return {
        code: nextCode,
        created: tx.prepare(`SELECT * FROM customers WHERE id = ?`).get(Number(info.lastInsertRowid)),
      };
    });

    if (req.authUser) writeAuditLog(req.authUser, 'CREATE', 'Customer', code, `Added customer ${parsed.data.name}`);
    res.status(201).json({ customer: created });
  });

  router.put('/customers/:id', requirePermission('customers.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid customer ID' }); return; }
    const parsed = customerSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    const db = getDb();
    const existing = db.prepare(`SELECT * FROM customers WHERE id = ?`).get(id);
    if (!existing) { res.status(404).json({ error: 'Customer not found' }); return; }

    const nextCustomerType = parsed.data.customer_type !== undefined
      ? parsed.data.customer_type
      : String(existing.customer_type || 'Commercial');
    const nextEmail = parsed.data.email !== undefined
      ? parsed.data.email
      : String(existing.email || '');

    db.prepare(
      `UPDATE customers
       SET name = ?, company_name = ?, mobile = ?, whatsapp = ?, email = ?, address = ?,
           customer_type = ?, opening_balance = ?, notes = ?, registration_date = ?,
           is_active = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      parsed.data.name, parsed.data.company_name, parsed.data.mobile, parsed.data.whatsapp,
      nextEmail, parsed.data.address, nextCustomerType, parsed.data.opening_balance, parsed.data.notes,
      parsed.data.registration_date || String(existing.registration_date), parsed.data.is_active, id
    );

    if (req.authUser) writeAuditLog(req.authUser, 'UPDATE', 'Customer', String(existing.customer_code), `Updated customer ${parsed.data.name}`);
    res.json({ customer: db.prepare(`SELECT * FROM customers WHERE id = ?`).get(id) });
  });

  router.delete('/customers/:id', requirePermission('customers.delete'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid customer ID' }); return; }

    const db = getDb();
    const existing = db.prepare(`SELECT * FROM customers WHERE id = ?`).get(id);
    if (!existing) { res.status(404).json({ error: 'Customer not found' }); return; }

    const jobOrders = Number(db.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE customer_id = ?`).get(id)?.c ?? 0);
    const invoices = Number(db.prepare(`SELECT COUNT(*) AS c FROM invoices WHERE customer_id = ?`).get(id)?.c ?? 0);
    const payments = Number(db.prepare(`SELECT COUNT(*) AS c FROM payments WHERE customer_id = ?`).get(id)?.c ?? 0);
    const adjustments = Number(db.prepare(`SELECT COUNT(*) AS c FROM ledger_adjustments WHERE customer_id = ?`).get(id)?.c ?? 0);

    const check = canSafelyDeleteCustomer({ jobOrders, invoices, payments });
    if (!check.allowed || adjustments > 0) {
      res.status(409).json({
        error: !check.allowed
          ? check.reason
          : 'Cannot delete customer with recorded ledger adjustments. Deactivate the account instead.',
        linked: { jobOrders, invoices, payments, adjustments },
      });
      return;
    }

    db.prepare(`DELETE FROM customers WHERE id = ?`).run(id);
    if (req.authUser) writeAuditLog(req.authUser, 'DELETE', 'Customer', String(existing.customer_code), `Deleted customer ${existing.name}`);
    res.json({ ok: true });
  });

  // ---------------- CUSTOM PRODUCTION FIELDS LIBRARY ----------------
  const RESERVED_PREDEFINED_PRODUCTION_LABELS = new Set<string>([
    ...PREDEFINED_PRODUCTION_FIELD_NAMES.map((s) => s.toLowerCase()),
    'custom width',
    'custom height',
    'paper type',
    'paper gsm',
    'paper size',
    'printing colours',
    'printing sides',
    'machine',
    'finishing',
    'special instructions',
  ]);

  function mapCustomProductionFieldRow(row: Record<string, unknown>) {
    let options: string[] = [];
    try {
      const parsed = JSON.parse(String(row.options_json || '[]'));
      if (Array.isArray(parsed)) {
        options = parsed.map((o) => String(o)).filter((o) => o.trim().length > 0);
      }
    } catch {
      options = [];
    }
    return {
      id: Number(row.id),
      label: String(row.label),
      field_type: String(row.field_type || 'text'),
      placeholder: String(row.placeholder || ''),
      options,
      created_at: String(row.created_at || ''),
      updated_at: String(row.updated_at || ''),
    };
  }

  router.get('/production-fields', (_req: Request, res: Response) => {
    const db = getDb();
    const rows = db
      .prepare(`SELECT * FROM custom_production_fields ORDER BY label COLLATE NOCASE ASC`)
      .all() as Array<Record<string, unknown>>;
    res.json({ fields: rows.map(mapCustomProductionFieldRow) });
  });

  router.post(
    '/production-fields',
    requireAnyPermission(['orders.manage', 'settings.manage']),
    (req: Request, res: Response) => {
      const parsed = customProductionFieldSchema.safeParse(req.body);
      if (!parsed.success) { handleZodError(res, parsed.error); return; }
      const d = parsed.data;
      if (RESERVED_PREDEFINED_PRODUCTION_LABELS.has(d.label.toLowerCase())) {
        res.status(409).json({ error: 'A predefined field with this name already exists.' });
        return;
      }
      const seenOpts = new Set<string>();
      const cleanOptions =
        d.field_type === 'dropdown'
          ? (d.options || []).filter((o) => {
              const key = o.toLowerCase();
              if (seenOpts.has(key)) return false;
              seenOpts.add(key);
              return true;
            })
          : [];
      if (d.field_type === 'dropdown' && cleanOptions.length === 0) {
        res.status(400).json({ error: 'Please add at least one option for a Dropdown field.' });
        return;
      }
      const db = getDb();
      try {
        const info = db
          .prepare(
            `INSERT INTO custom_production_fields (label, field_type, placeholder, options_json)
             VALUES (?, ?, ?, ?)`
          )
          .run(d.label, d.field_type, d.placeholder || '', JSON.stringify(cleanOptions));
        const row = db
          .prepare(`SELECT * FROM custom_production_fields WHERE id = ?`)
          .get(Number(info.lastInsertRowid)) as Record<string, unknown>;
        if (req.authUser) {
          writeAuditLog(req.authUser, 'CREATE', 'custom_production_field', String(info.lastInsertRowid), `Created custom field "${d.label}" (${d.field_type})`);
        }
        res.status(201).json({ field: mapCustomProductionFieldRow(row) });
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.includes('UNIQUE')) {
          res.status(409).json({ error: 'A custom field with this name already exists.' });
          return;
        }
        res.status(500).json({ error: 'Failed to create custom field.' });
      }
    }
  );

  router.put(
    '/production-fields/:id',
    requireAnyPermission(['orders.manage', 'settings.manage']),
    (req: Request, res: Response) => {
      const id = parseId(req.params.id);
      if (!id) { res.status(400).json({ error: 'Invalid field ID.' }); return; }
      const parsed = customProductionFieldSchema.safeParse(req.body);
      if (!parsed.success) { handleZodError(res, parsed.error); return; }
      const d = parsed.data;
      if (RESERVED_PREDEFINED_PRODUCTION_LABELS.has(d.label.toLowerCase())) {
        res.status(409).json({ error: 'A predefined field with this name already exists.' });
        return;
      }
      const seenOpts = new Set<string>();
      const cleanOptions =
        d.field_type === 'dropdown'
          ? (d.options || []).filter((o) => {
              const key = o.toLowerCase();
              if (seenOpts.has(key)) return false;
              seenOpts.add(key);
              return true;
            })
          : [];
      if (d.field_type === 'dropdown' && cleanOptions.length === 0) {
        res.status(400).json({ error: 'Please add at least one option for a Dropdown field.' });
        return;
      }
      const db = getDb();
      const existing = db.prepare(`SELECT * FROM custom_production_fields WHERE id = ?`).get(id);
      if (!existing) { res.status(404).json({ error: 'Custom field not found.' }); return; }
      try {
        db.prepare(
          `UPDATE custom_production_fields
           SET label = ?, field_type = ?, placeholder = ?, options_json = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(d.label, d.field_type, d.placeholder || '', JSON.stringify(cleanOptions), id);
        const row = db
          .prepare(`SELECT * FROM custom_production_fields WHERE id = ?`)
          .get(id) as Record<string, unknown>;
        if (req.authUser) {
          writeAuditLog(req.authUser, 'UPDATE', 'custom_production_field', String(id), `Updated custom field "${d.label}" (${d.field_type})`);
        }
        res.json({ field: mapCustomProductionFieldRow(row) });
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.includes('UNIQUE')) {
          res.status(409).json({ error: 'A custom field with this name already exists.' });
          return;
        }
        res.status(500).json({ error: 'Failed to update custom field.' });
      }
    }
  );

  router.delete(
    '/production-fields/:id',
    requireAnyPermission(['orders.manage', 'settings.manage']),
    (req: Request, res: Response) => {
      const id = parseId(req.params.id);
      if (!id) { res.status(400).json({ error: 'Invalid field ID.' }); return; }
      const db = getDb();
      const existing = db
        .prepare(`SELECT id, label FROM custom_production_fields WHERE id = ?`)
        .get(id) as { id: number; label: string } | undefined;
      if (!existing) { res.status(404).json({ error: 'Custom field not found.' }); return; }
      db.prepare(`DELETE FROM custom_production_fields WHERE id = ?`).run(id);
      if (req.authUser) {
        writeAuditLog(req.authUser, 'DELETE', 'custom_production_field', String(id), `Removed custom field "${existing.label}" from library (saved job order values preserved)`);
      }
      res.json({ ok: true });
    }
  );

  // ---------------- JOB ORDERS ----------------
  router.get('/job-orders', (req: Request, res: Response) => {
    const db = getDb();
    const search = String(req.query.search || '').trim().toLowerCase();
    const status = String(req.query.status || 'all').trim();
    const machineId = String(req.query.machine_id || '').trim();
    const paymentStatusFilter = String(req.query.payment_status || 'all').trim();
    const fromDate = String(req.query.from || '').trim();
    const toDate = String(req.query.to || '').trim();

    const conditions: string[] = [];
    const params: Array<string | number> = [];

    if (search) {
      const like = `%${search}%`;
      conditions.push(`(lower(jo.order_number) LIKE ? OR lower(jo.product_name) LIKE ? OR lower(c.name) LIKE ? OR lower(c.company_name) LIKE ? OR EXISTS (SELECT 1 FROM job_order_items joi WHERE joi.job_order_id = jo.id AND lower(joi.product_name) LIKE ?))`);
      params.push(like, like, like, like, like);
    }
    if (status && status !== 'all') {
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

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = db
      .prepare(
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
      )
      .all(...params);

    const allowFinance = canViewFinancials(req.authUser);
    const enriched = rows
      .map((r) => {
        const totalPaid = roundMoney(Number(r.total_paid ?? 0));
        const paymentStatus = derivePaymentStatus(
          Number(r.total_amount ?? 0),
          totalPaid,
          String(r.status ?? '')
        );
        return {
          ...r,
          total_paid: totalPaid,
          payment_status: paymentStatus,
        };
      })
      .filter((r) => !allowFinance || matchesPaymentStatus(r.payment_status, paymentStatusFilter));

    res.json({
      job_orders: allowFinance
        ? enriched
        : enriched.map((r) => maskJobOrderFinancials(r as Record<string, unknown>)),
    });
  });

  router.get('/job-orders/:id', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid job order ID' }); return; }

    const db = getDb();
    const order = db
      .prepare(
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
      )
      .get(id);

    if (!order) { res.status(404).json({ error: 'Job order not found' }); return; }

    const rawItems = db
      .prepare(`SELECT * FROM job_order_items WHERE job_order_id = ? ORDER BY id ASC`)
      .all(id);
    const items = rawItems.map((it) => {
      let extra_fields: Array<{ label: string; value: string }> = [];
      try {
        const parsed = JSON.parse(String(it.extra_fields_json || '[]'));
        if (Array.isArray(parsed)) {
          extra_fields = parsed
            .filter((x): x is { label: string; value: string } => Boolean(x && typeof x.label === 'string'))
            .map((x) => ({ label: String(x.label), value: String(x.value ?? '') }));
        }
      } catch {
        extra_fields = [];
      }
      return { ...it, extra_fields };
    });
    const history = db
      .prepare(`SELECT * FROM production_history WHERE job_order_id = ? ORDER BY id DESC`)
      .all(id);
    const slipIds = db
      .prepare(`SELECT id FROM machine_slips WHERE job_order_id = ? ORDER BY id DESC`)
      .all(id);
    const slips = slipIds
      .map((s) => buildProductionSlipPayload(db, Number(s.id)))
      .filter((s): s is NonNullable<typeof s> => s !== null);

    const allowFinance = canViewFinancials(req.authUser);
    const payments = allowFinance
      ? db
          .prepare(
            `SELECT p.*, i.invoice_number, jo.order_number
             FROM payments p
             LEFT JOIN invoices i ON i.id = p.invoice_id
             LEFT JOIN job_orders jo ON jo.id = p.job_order_id
             WHERE p.job_order_id = ?
                OR (p.invoice_id IS NOT NULL AND p.invoice_id IN (
                      SELECT i2.id FROM invoices i2 WHERE i2.job_order_id = ? AND i2.status != 'Cancelled'
                    ))
             ORDER BY p.payment_date ASC, p.id ASC`
          )
          .all(id, id)
      : [];
    const safeItems = allowFinance
      ? items
      : items.map((it) => ({ ...(it as Record<string, unknown>), unit_rate: 0, line_total: 0 }));
    const safeOrder = allowFinance
      ? {
          ...order,
          total_paid: Math.round(Number(order.total_paid ?? 0) * 100) / 100,
          items: safeItems,
          payments,
        }
      : { ...maskJobOrderFinancials(order as Record<string, unknown>), items: safeItems };

    res.json({ job_order: safeOrder, items: safeItems, history, slips, payments });
  });

  router.post('/job-orders', requirePermission('orders.manage'), (req: Request, res: Response) => {
    const parsed = jobOrderSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    const data = parsed.data;
    const itemsInput =
      data.items && data.items.length > 0
        ? data.items
        : data.product_name
        ? [{
            product_id: data.product_id ?? null,
            product_category: data.product_category || '',
            product_name: data.product_name,
            quantity: data.quantity || 1,
            custom_width: data.custom_width || '',
            custom_height: data.custom_height || '',
            unit: data.unit || 'pcs',
            paper_type: data.paper_type || '',
            gsm: data.gsm || '',
            paper_size: data.paper_size || '',
            printing_colours: data.colour || '',
            printing_sides: data.printing_sides || 'Double Side',
            machine_id: data.machine_id ?? null,
            finishing: data.finishing || '',
            special_instructions: data.notes || '',
            extra_fields: [] as Array<{ label: string; value: string }>,
            unit_rate: data.unit_price || 0,
          }]
        : [];

    if (itemsInput.length === 0) {
      res.status(400).json({ error: 'Please add at least one product item to this job order.' });
      return;
    }

    try {
      const createdId = withTransaction((tx) => {
        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(data.customer_id);
        if (!cust) throw new Error('CUSTOMER_NOT_FOUND');

        const settings = getSettingsMap();
        const orderNumber = nextSequenceForTable('job_orders', 'order_number', settings.prefix_job_order || 'JO', 4, tx);
        const fin = calculateOrderFinancials(itemsInput, data.discount_amount, data.advance_received);
        const first = itemsInput[0];
        const summaryProduct =
          itemsInput.length > 1
            ? `${first.product_name} (+${itemsInput.length - 1} more)`
            : first.product_name;
        const totalQty = itemsInput.reduce((s, it) => s + it.quantity, 0);

        let machineName = '';
        if (first.machine_id) {
          const m = tx.prepare(`SELECT name FROM machines WHERE id = ?`).get(first.machine_id);
          machineName = m ? String(m.name) : '';
        }

        const info = tx
          .prepare(
            `INSERT INTO job_orders (
               order_number, customer_id, product_id, product_category, product_name,
               paper_type, gsm, paper_size, colour, printing_sides, custom_width, custom_height,
               unit, finishing, quantity, unit_price, subtotal, discount_amount, total_amount,
               advance_received, remaining_balance, machine_id, status, priority, order_date, due_date, notes
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            orderNumber, data.customer_id, first.product_id ?? null, first.product_category,
            summaryProduct, first.paper_type, first.gsm, first.paper_size, first.printing_colours,
            first.printing_sides, first.custom_width, first.custom_height, first.unit, first.finishing,
            totalQty, first.unit_rate, fin.subtotal, fin.discount, fin.total, fin.advance, fin.remaining,
            first.machine_id ?? null, data.status, data.priority, data.order_date, data.due_date, data.notes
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
          let mName = '';
          if (it.machine_id) {
            const m = tx.prepare(`SELECT name FROM machines WHERE id = ?`).get(it.machine_id);
            mName = m ? String(m.name) : '';
          }
          const seenLabels = new Set<string>();
          const dedupedExtra = (it.extra_fields || []).filter((f) => {
            if (seenLabels.has(f.label)) return false;
            seenLabels.add(f.label);
            return true;
          });
          insItem.run(
            jobOrderId, it.product_id ?? null, it.product_category, it.product_name,
            it.quantity, it.custom_width, it.custom_height, it.unit, it.paper_type,
            it.gsm, it.paper_size, it.printing_colours, it.printing_sides,
            it.machine_id ?? null, mName, it.finishing, it.special_instructions,
            it.unit_rate, calculateJobOrderTotal(it.quantity, it.unit_rate),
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
            method: data.advance_method || 'Cash',
            invoiceId: null,
          });
          recomputeInvoiceAndJobOrder(tx, null, jobOrderId);
        }

        tx.prepare(
          `INSERT INTO production_history (job_order_id, previous_status, new_status, machine_id, machine_name, changed_by, notes)
           VALUES (?, '', ?, ?, ?, ?, ?)`
        ).run(jobOrderId, data.status, first.machine_id ?? null, machineName, req.authUser?.username || 'system', 'Job order created');

        if (req.authUser) {
          writeAuditLog(req.authUser, 'CREATE', 'JobOrder', orderNumber, `Created order for ${cust.name} (${itemsInput.length} item(s), total ${fin.total})`);
        }
        return jobOrderId;
      });

      const created = getDb()
        .prepare(
          `SELECT jo.*, c.name AS customer_name, c.company_name AS customer_company, m.name AS machine_name
           FROM job_orders jo JOIN customers c ON c.id = jo.customer_id LEFT JOIN machines m ON m.id = jo.machine_id WHERE jo.id = ?`
        )
        .get(createdId);
      res.status(201).json({ job_order: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'CUSTOMER_NOT_FOUND') {
        res.status(404).json({ error: 'Selected customer does not exist' });
        return;
      }
      if (msg.includes('FOREIGN KEY')) {
        res.status(400).json({ error: 'One or more referenced products or machines do not exist.' });
        return;
      }
      res.status(500).json({ error: 'Failed to create job order' });
    }
  });

  router.put('/job-orders/:id', requirePermission('orders.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid order ID' }); return; }
    const parsed = jobOrderSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    const data = parsed.data;
    if (!data.items || data.items.length === 0) {
      res.status(400).json({ error: 'Provide at least one product item.' });
      return;
    }

    try {
      withTransaction((tx) => {
        const existing = tx.prepare(`SELECT order_number, status FROM job_orders WHERE id = ?`).get(id);
        if (!existing) throw new Error('NOT_FOUND');
        const cust = tx.prepare(`SELECT id FROM customers WHERE id = ?`).get(data.customer_id);
        if (!cust) throw new Error('CUSTOMER_NOT_FOUND');

        const fin = calculateOrderFinancials(data.items!, data.discount_amount, data.advance_received);
        const first = data.items![0];
        const summaryProduct =
          data.items!.length > 1
            ? `${first.product_name} (+${data.items!.length - 1} more)`
            : first.product_name;
        const totalQty = data.items!.reduce((s, it) => s + it.quantity, 0);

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
          data.customer_id, first.product_id ?? null, first.product_category, summaryProduct,
          first.paper_type, first.gsm, first.paper_size, first.printing_colours, first.printing_sides,
          first.custom_width, first.custom_height, first.unit, first.finishing, totalQty,
          first.unit_rate, fin.subtotal, fin.discount, fin.total, fin.advance, fin.remaining,
          first.machine_id ?? null, data.status, data.priority, data.order_date, data.due_date, data.notes, id
        );

        tx.prepare(`DELETE FROM job_order_items WHERE job_order_id = ?`).run(id);
        const insItem = tx.prepare(`
          INSERT INTO job_order_items (
            job_order_id, product_id, product_category, product_name, quantity, custom_width, custom_height,
            unit, paper_type, gsm, paper_size, printing_colours, printing_sides, machine_id, machine_name,
            finishing, special_instructions, unit_rate, line_total, extra_fields_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const it of data.items!) {
          let mName = '';
          if (it.machine_id) {
            const m = tx.prepare(`SELECT name FROM machines WHERE id = ?`).get(it.machine_id);
            mName = m ? String(m.name) : '';
          }
          const seenLabels = new Set<string>();
          const dedupedExtra = (it.extra_fields || []).filter((f) => {
            if (seenLabels.has(f.label)) return false;
            seenLabels.add(f.label);
            return true;
          });
          insItem.run(
            id, it.product_id ?? null, it.product_category, it.product_name,
            it.quantity, it.custom_width, it.custom_height, it.unit, it.paper_type,
            it.gsm, it.paper_size, it.printing_colours, it.printing_sides,
            it.machine_id ?? null, mName, it.finishing, it.special_instructions,
            it.unit_rate, calculateJobOrderTotal(it.quantity, it.unit_rate),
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
          method: data.advance_method || 'Cash',
          invoiceId: activeInvId,
        });
        recomputeInvoiceAndJobOrder(tx, activeInvId, id);

        if (String(existing.status) !== data.status) {
          tx.prepare(
            `INSERT INTO production_history (job_order_id, previous_status, new_status, changed_by, notes)
             VALUES (?, ?, ?, ?, ?)`
          ).run(id, String(existing.status), data.status, req.authUser?.username || 'system', 'Order updated');
        }
        if (req.authUser) writeAuditLog(req.authUser, 'UPDATE', 'JobOrder', String(existing.order_number), `Updated job order details (${data.items!.length} item(s))`);
      });
      res.json({ ok: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'NOT_FOUND') {
        res.status(404).json({ error: 'Job order not found' });
        return;
      }
      if (msg === 'CUSTOMER_NOT_FOUND') {
        res.status(404).json({ error: 'Selected customer does not exist' });
        return;
      }
      if (msg.includes('FOREIGN KEY')) {
        res.status(400).json({ error: 'One or more referenced products or machines do not exist.' });
        return;
      }
      res.status(500).json({ error: 'Failed to update job order' });
    }
  });

  router.patch('/job-orders/:id/status', requirePermission('orders.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid order ID' }); return; }
    const parsed = jobOrderStatusSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    try {
      withTransaction((tx) => {
        const existing = tx.prepare(`SELECT order_number, status, machine_id FROM job_orders WHERE id = ?`).get(id);
        if (!existing) throw new Error('NOT_FOUND');

        const machineId = parsed.data.machine_id ?? (existing.machine_id ? Number(existing.machine_id) : null);
        let machineName = '';
        if (machineId) {
          const m = tx.prepare(`SELECT name FROM machines WHERE id = ?`).get(machineId);
          machineName = m ? String(m.name) : '';
        }

        tx.prepare(`UPDATE job_orders SET status = ?, machine_id = COALESCE(?, machine_id), updated_at = datetime('now') WHERE id = ?`).run(
          parsed.data.status, parsed.data.machine_id ?? null, id
        );
        tx.prepare(
          `INSERT INTO production_history (job_order_id, previous_status, new_status, machine_id, machine_name, changed_by, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id, String(existing.status), parsed.data.status, machineId, machineName,
          req.authUser?.username || 'system', parsed.data.notes || `Status changed to ${parsed.data.status}`
        );

        if (req.authUser) {
          writeAuditLog(req.authUser, 'STATUS', 'JobOrder', String(existing.order_number), `${existing.status} → ${parsed.data.status}`);
        }
      });
      res.json({ ok: true });
    } catch (err) {
      if (err instanceof Error && err.message === 'NOT_FOUND') {
        res.status(404).json({ error: 'Job order not found' });
        return;
      }
      res.status(500).json({ error: 'Failed to update status' });
    }
  });

  // Send to Machine → create Machine Slip (production-only) + assign machine + update status + history
  router.post('/job-orders/:id/assign-machine', requirePermission('orders.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid order ID' }); return; }
    const parsed = assignMachineSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    try {
      const slipId = withTransaction((tx) => {
        const order = tx.prepare(`SELECT id, order_number, status FROM job_orders WHERE id = ?`).get(id);
        if (!order) throw new Error('ORDER_NOT_FOUND');
        const machine = tx.prepare(`SELECT id, name, assigned_operator FROM machines WHERE id = ?`).get(parsed.data.machine_id);
        if (!machine) throw new Error('MACHINE_NOT_FOUND');

        const operatorName = parsed.data.operator_name || String(machine.assigned_operator || '');
        const slipDate = parsed.data.slip_date || new Date().toISOString().slice(0, 10);
        const settings = getSettingsMap();
        const slipNumber = nextSequenceForTable('machine_slips', 'slip_number', settings.prefix_machine_slip || 'MS', 4, tx);

        tx.prepare(
          `UPDATE job_orders SET machine_id = ?, assigned_operator = ?, status = ?, updated_at = datetime('now') WHERE id = ?`
        ).run(Number(machine.id), operatorName, parsed.data.new_status, id);

        tx.prepare(
          `UPDATE job_order_items SET machine_id = ?, machine_name = ? WHERE job_order_id = ?`
        ).run(Number(machine.id), String(machine.name), id);

        const info = tx
          .prepare(
            `INSERT INTO machine_slips (slip_number, job_order_id, machine_id, machine_name, operator_name, slip_date, production_notes, reprint_count, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
          )
          .run(
            slipNumber, id, Number(machine.id), String(machine.name), operatorName,
            slipDate, parsed.data.production_notes, req.authUser?.username || 'system'
          );

        tx.prepare(
          `INSERT INTO production_history (job_order_id, previous_status, new_status, machine_id, machine_name, changed_by, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id, String(order.status), parsed.data.new_status, Number(machine.id), String(machine.name),
          req.authUser?.username || 'system',
          `Issued slip ${slipNumber} to ${machine.name}${operatorName ? ` (Operator: ${operatorName})` : ''}`
        );

        if (req.authUser) {
          writeAuditLog(req.authUser, 'MACHINE_SLIP', 'JobOrder', String(order.order_number), `Assigned to ${machine.name} and generated slip ${slipNumber}`);
        }
        return Number(info.lastInsertRowid);
      });

      const slip = buildProductionSlipPayload(getDb(), slipId);
      res.status(201).json({ slip });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'ORDER_NOT_FOUND') { res.status(404).json({ error: 'Job order not found' }); return; }
      if (msg === 'MACHINE_NOT_FOUND') { res.status(404).json({ error: 'Selected machine not found' }); return; }
      res.status(500).json({ error: 'Failed to assign machine' });
    }
  });

  // Create Invoice directly from Job Order (with duplicate guard)
  router.post('/job-orders/:id/create-invoice', requirePermission('invoices.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid job order ID' }); return; }

    const overrideSchema = z.object({
      invoice_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      discount_amount: z.coerce.number().finite().min(0).optional(),
      tax_amount: z.coerce.number().finite().min(0).optional(),
      notes: z.string().trim().max(1000).optional(),
      items: z
        .array(
          z.object({
            product_id: z.coerce.number().int().positive().nullable().optional(),
            product_name: z.string().trim().min(1),
            description: z.string().trim().max(4000).default(''),
            quantity: z.coerce.number().finite().positive(),
            unit: z.string().trim().default('pcs'),
            unit_rate: z.coerce.number().finite().min(0),
            spec_fields: z
              .array(
                z.object({
                  label: z.string().trim().max(120).default(''),
                  value: z.string().trim().max(1000).default(''),
                  source: z.enum(['job_order', 'custom']).optional().default('job_order'),
                })
              )
              .max(100)
              .optional(),
          })
        )
        .optional(),
    });
    const parsed = overrideSchema.safeParse(req.body || {});
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    try {
      const invoiceId = withTransaction((tx) => {
        const order = tx.prepare(`SELECT * FROM job_orders WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
        if (!order) throw new Error('ORDER_NOT_FOUND');

        const dup = tx
          .prepare(`SELECT invoice_number FROM invoices WHERE job_order_id = ? AND status != 'Cancelled'`)
          .get(id);
        if (dup) throw new Error(`DUPLICATE:${String(dup.invoice_number)}`);

        const orderItems = tx.prepare(`SELECT * FROM job_order_items WHERE job_order_id = ? ORDER BY id ASC`).all(id) as Array<Record<string, unknown>>;
        const items =
          parsed.data.items && parsed.data.items.length > 0
            ? parsed.data.items.map((it, idx) => {
                const cleanFields: InvoiceSpecField[] =
                  it.spec_fields !== undefined
                    ? it.spec_fields
                        .map((f) => ({
                          label: String(f.label ?? '').trim(),
                          value: String(f.value ?? '').trim(),
                          source: (f.source === 'custom' ? 'custom' : 'job_order') as 'job_order' | 'custom',
                        }))
                        .filter((f) => f.label && f.value)
                    : orderItems[idx]
                      ? extractDynamicJobOrderItemFields(orderItems[idx], order)
                      : [];
                const nextDescription =
                  it.spec_fields !== undefined
                    ? formatSpecFieldsDescription(cleanFields, it.description)
                    : it.description || formatSpecFieldsDescription(cleanFields);
                return {
                  product_id: it.product_id ?? null,
                  product_name: it.product_name,
                  description: nextDescription,
                  quantity: it.quantity,
                  unit: it.unit || 'pcs',
                  unit_rate: it.unit_rate,
                  spec_fields_json: JSON.stringify(cleanFields),
                };
              })
            : orderItems.map((it) => {
                const extracted = extractDynamicJobOrderItemFields(it, order);
                return {
                  product_id: it.product_id ? Number(it.product_id) : null,
                  product_name: String(it.product_name),
                  description: formatSpecFieldsDescription(extracted),
                  quantity: Number(it.quantity),
                  unit: String(it.unit || 'pcs'),
                  unit_rate: Number(it.unit_rate),
                  spec_fields_json: JSON.stringify(extracted),
                };
              });

        const subtotal = items.reduce((s, it) => s + calculateJobOrderTotal(it.quantity, it.unit_rate), 0);
        const discount = parsed.data.discount_amount ?? Number(order.discount_amount || 0);
        const tax = parsed.data.tax_amount ?? 0;
        const total = Math.max(0, Math.round((subtotal + tax - discount) * 100) / 100);
        const invDate = parsed.data.invoice_date || new Date().toISOString().slice(0, 10);
        const dueDate = parsed.data.due_date || new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
        const settings = getSettingsMap();
        const invoiceNumber = nextSequenceForTable('invoices', 'invoice_number', settings.prefix_invoice || 'INV', 4, tx);

        const info = tx
          .prepare(
            `INSERT INTO invoices (
               invoice_number, customer_id, job_order_id, invoice_date, due_date,
               subtotal, tax_amount, discount_amount, total_amount, paid_amount, status, notes
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
          )
          .run(
            invoiceNumber, Number(order.customer_id), id, invDate, dueDate,
            subtotal, tax, discount, total, deriveInvoiceStatus(total, 0),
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

        // Backfill legacy advance payment rows (created before central sync) without duplicating existing records
        const legacyAdvance = Number(order.advance_received || 0);
        if (legacyAdvance > 0) {
          syncJobOrderAdvancePayment(tx, {
            jobOrderId: id,
            orderNumber: String(order.order_number),
            customerId: Number(order.customer_id),
            desiredAdvance: legacyAdvance,
            paymentDate: String(order.order_date || invDate),
            method: 'Cash',
            invoiceId: newInvId,
            onlyIfNoPaymentsExist: true,
          });
        }
        linkJobOrderPaymentsToInvoice(tx, id, newInvId);
        recomputeInvoiceAndJobOrder(tx, newInvId, id);

        if (req.authUser) {
          writeAuditLog(req.authUser, 'CREATE', 'Invoice', invoiceNumber, `Generated from ${String(order.order_number)} for ${total}`);
        }
        return newInvId;
      });

      const db = getDb();
      const inv = db
        .prepare(
          `SELECT i.*, c.name AS customer_name, c.company_name AS customer_company, jo.order_number,
                  COALESCE((SELECT SUM(p.amount) FROM payments p
                            WHERE p.payment_type = 'Advance'
                              AND (p.invoice_id = i.id OR (i.job_order_id IS NOT NULL AND p.job_order_id = i.job_order_id))), 0) AS advance_amount
           FROM invoices i JOIN customers c ON c.id = i.customer_id LEFT JOIN job_orders jo ON jo.id = i.job_order_id WHERE i.id = ?`
        )
        .get(invoiceId);
      const rawCreatedItems = db.prepare(`SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC`).all(invoiceId) as Array<Record<string, unknown>>;
      const createdItems = rawCreatedItems.map((it) => ({
        ...it,
        spec_fields: parseInvoiceSpecFields(it.spec_fields_json),
      }));
      const payments = db
        .prepare(
          `SELECT p.*, i.invoice_number, jo.order_number
           FROM payments p
           LEFT JOIN invoices i ON i.id = p.invoice_id
           LEFT JOIN job_orders jo ON jo.id = p.job_order_id
           WHERE p.invoice_id = ?
           ORDER BY p.payment_date ASC, p.id ASC`
        )
        .all(invoiceId);
      res.status(201).json({ invoice: { ...inv, items: createdItems, payments }, items: createdItems, payments });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'ORDER_NOT_FOUND') { res.status(404).json({ error: 'Job order not found' }); return; }
      if (msg.startsWith('DUPLICATE:')) {
        res.status(409).json({ error: `Invoice ${msg.split(':')[1]} already exists for this job order. Duplicate invoicing is prevented.` });
        return;
      }
      res.status(500).json({ error: 'Failed to create invoice from job order' });
    }
  });

  // ---------------- MACHINE SLIPS (STRICTLY NO FINANCIAL FIELDS) ----------------
  router.get('/machine-slips/:id', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid slip ID' }); return; }
    const slip = buildProductionSlipPayload(getDb(), id);
    if (!slip) { res.status(404).json({ error: 'Machine slip not found' }); return; }
    res.json({ slip });
  });

  router.post('/machine-slips/:id/reprint', requirePermission('orders.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid slip ID' }); return; }
    const db = getDb();
    const row = db.prepare(`SELECT slip_number FROM machine_slips WHERE id = ?`).get(id);
    if (!row) { res.status(404).json({ error: 'Machine slip not found' }); return; }
    db.prepare(`UPDATE machine_slips SET reprint_count = reprint_count + 1 WHERE id = ?`).run(id);
    if (req.authUser) {
      writeAuditLog(req.authUser, 'REPRINT', 'MachineSlip', String(row.slip_number), 'Reprinted machine production slip');
    }
    res.json({ slip: buildProductionSlipPayload(db, id) });
  });

  router.get('/machines/:id/orders', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid machine ID' }); return; }
    const orders = getDb()
      .prepare(
        `SELECT jo.id, jo.order_number, jo.product_name, jo.quantity, jo.unit, jo.status, jo.priority, jo.order_date, jo.due_date, jo.assigned_operator,
                c.name AS customer_name
         FROM job_orders jo
         JOIN customers c ON c.id = jo.customer_id
         WHERE jo.machine_id = ?
         ORDER BY jo.due_date ASC, jo.id DESC`
      )
      .all(id);
    res.json({ orders });
  });

  // ---------------- INVOICES ----------------
  router.get('/invoices', requireAnyPermission(['invoices.manage', 'payments.manage', 'reports.view']), (req: Request, res: Response) => {
    const db = getDb();
    const search = String(req.query.search || '').trim().toLowerCase();
    const status = String(req.query.status || 'all').trim();
    const from = String(req.query.from || '').trim();
    const to = String(req.query.to || '').trim();

    const conditions: string[] = [];
    const params: string[] = [];

    if (search) {
      const like = `%${search}%`;
      conditions.push(`(lower(i.invoice_number) LIKE ? OR lower(c.name) LIKE ? OR lower(COALESCE(jo.order_number, '')) LIKE ? OR EXISTS (SELECT 1 FROM invoice_items ii WHERE ii.invoice_id = i.id AND lower(ii.product_name) LIKE ?))`);
      params.push(like, like, like, like);
    }
    if (status && status !== 'all') {
      conditions.push(`i.status = ?`);
      params.push(status);
    }
    if (from) { conditions.push(`i.invoice_date >= ?`); params.push(from); }
    if (to) { conditions.push(`i.invoice_date <= ?`); params.push(to); }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = db
      .prepare(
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
      )
      .all(...params);
    res.json({ invoices: rows });
  });

  router.get('/invoices/:id', requireAnyPermission(['invoices.manage', 'payments.manage', 'reports.view']), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid invoice ID' }); return; }
    const db = getDb();
    const invoice = db
      .prepare(
        `SELECT i.*, c.name AS customer_name, c.company_name AS customer_company, c.mobile AS customer_mobile, c.address AS customer_address,
                jo.order_number
         FROM invoices i
         JOIN customers c ON c.id = i.customer_id
         LEFT JOIN job_orders jo ON jo.id = i.job_order_id
         WHERE i.id = ?`
      )
      .get(id);
    if (!invoice) { res.status(404).json({ error: 'Invoice not found' }); return; }
    const rawItems = db.prepare(`SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC`).all(id) as Array<Record<string, unknown>>;
    const items = rawItems.map((it) => ({
      ...it,
      spec_fields: parseInvoiceSpecFields(it.spec_fields_json),
    }));
    const linkedJobOrderId = invoice.job_order_id ? Number(invoice.job_order_id) : null;
    const payments = linkedJobOrderId
      ? db
          .prepare(
            `SELECT p.*, i.invoice_number, jo.order_number
             FROM payments p
             LEFT JOIN invoices i ON i.id = p.invoice_id
             LEFT JOIN job_orders jo ON jo.id = p.job_order_id
             WHERE p.invoice_id = ? OR (p.job_order_id = ? AND p.invoice_id IS NULL)
             ORDER BY p.payment_date ASC, p.id ASC`
          )
          .all(id, linkedJobOrderId)
      : db
          .prepare(
            `SELECT p.*, i.invoice_number, jo.order_number
             FROM payments p
             LEFT JOIN invoices i ON i.id = p.invoice_id
             LEFT JOIN job_orders jo ON jo.id = p.job_order_id
             WHERE p.invoice_id = ?
             ORDER BY p.payment_date ASC, p.id ASC`
          )
          .all(id);
    const advanceAmount = Math.round(
      payments
        .filter((p) => String(p.payment_type || 'Payment') === 'Advance')
        .reduce((s, p) => s + Number(p.amount || 0), 0) * 100
    ) / 100;
    const computedPaid = Math.round(payments.reduce((s, p) => s + Number(p.amount || 0), 0) * 100) / 100;
    const paidAmount = payments.length > 0 ? computedPaid : Number(invoice.paid_amount ?? 0);
    res.json({
      invoice: {
        ...invoice,
        paid_amount: paidAmount,
        advance_amount: advanceAmount,
        items,
        payments,
      },
      items,
      payments,
    });
  });

  router.post('/invoices', requirePermission('invoices.manage'), (req: Request, res: Response) => {
    const parsed = invoiceSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    try {
      const createdId = withTransaction((tx) => {
        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(parsed.data.customer_id);
        if (!cust) throw new Error('CUSTOMER_NOT_FOUND');

        if (parsed.data.job_order_id) {
          const jo = tx.prepare(`SELECT id FROM job_orders WHERE id = ?`).get(parsed.data.job_order_id);
          if (!jo) throw new Error('JOB_ORDER_NOT_FOUND');
          const dup = tx
            .prepare(`SELECT invoice_number FROM invoices WHERE job_order_id = ? AND status != 'Cancelled'`)
            .get(parsed.data.job_order_id);
          if (dup) throw new Error(`DUPLICATE:${String(dup.invoice_number)}`);
        }

        const items = parsed.data.items || [];
        const subtotal =
          items.length > 0
            ? items.reduce((s, it) => s + calculateJobOrderTotal(it.quantity, it.unit_rate), 0)
            : Number(parsed.data.subtotal || 0);
        if (items.length === 0 && subtotal <= 0) {
          throw new Error('EMPTY_INVOICE');
        }
        const total = Math.max(0, Math.round((subtotal + parsed.data.tax_amount - parsed.data.discount_amount) * 100) / 100);
        const settings = getSettingsMap();
        const invoiceNumber = nextSequenceForTable('invoices', 'invoice_number', settings.prefix_invoice || 'INV', 4, tx);

        const info = tx
          .prepare(
            `INSERT INTO invoices (
               invoice_number, customer_id, job_order_id, invoice_date, due_date,
               subtotal, tax_amount, discount_amount, total_amount, paid_amount, status, notes
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
          )
          .run(
            invoiceNumber, parsed.data.customer_id, parsed.data.job_order_id ?? null,
            parsed.data.invoice_date, parsed.data.due_date, subtotal, parsed.data.tax_amount,
            parsed.data.discount_amount, total, deriveInvoiceStatus(total, 0), parsed.data.notes
          );

        const newId = Number(info.lastInsertRowid);
        if (items.length > 0) {
          const linkedOrder = parsed.data.job_order_id
            ? (tx.prepare(`SELECT * FROM job_orders WHERE id = ?`).get(parsed.data.job_order_id) as Record<string, unknown> | undefined)
            : undefined;
          const linkedOrderItems = parsed.data.job_order_id
            ? (tx.prepare(`SELECT * FROM job_order_items WHERE job_order_id = ? ORDER BY id ASC`).all(parsed.data.job_order_id) as Array<Record<string, unknown>>)
            : [];
          const insItem = tx.prepare(`
            INSERT INTO invoice_items (invoice_id, product_id, product_name, description, quantity, unit, unit_rate, line_total, spec_fields_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          items.forEach((it, idx) => {
            const cleanFields: InvoiceSpecField[] =
              it.spec_fields !== undefined
                ? it.spec_fields
                    .map((f) => ({
                      label: String(f.label ?? '').trim(),
                      value: String(f.value ?? '').trim(),
                      source: (f.source === 'custom' ? 'custom' : 'job_order') as 'job_order' | 'custom',
                    }))
                    .filter((f) => f.label && f.value)
                : linkedOrderItems[idx]
                  ? extractDynamicJobOrderItemFields(linkedOrderItems[idx], linkedOrder)
                  : [];
            const nextDesc =
              it.spec_fields !== undefined
                ? formatSpecFieldsDescription(cleanFields, it.description)
                : it.description || formatSpecFieldsDescription(cleanFields);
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
          `).run(newId, parsed.data.notes || 'Commercial Printing Services', '', subtotal, subtotal);
        }

        if (parsed.data.job_order_id) {
          const jo = tx
            .prepare(`SELECT id, order_number, customer_id, order_date, advance_received FROM job_orders WHERE id = ?`)
            .get(parsed.data.job_order_id);
          if (jo && Number(jo.advance_received || 0) > 0) {
            syncJobOrderAdvancePayment(tx, {
              jobOrderId: Number(jo.id),
              orderNumber: String(jo.order_number),
              customerId: Number(jo.customer_id),
              desiredAdvance: Number(jo.advance_received),
              paymentDate: String(jo.order_date || parsed.data.invoice_date),
              method: 'Cash',
              invoiceId: newId,
              onlyIfNoPaymentsExist: true,
            });
          }
          linkJobOrderPaymentsToInvoice(tx, parsed.data.job_order_id, newId);
          recomputeInvoiceAndJobOrder(tx, newId, parsed.data.job_order_id);
        }

        if (req.authUser) writeAuditLog(req.authUser, 'CREATE', 'Invoice', invoiceNumber, `Issued invoice to ${cust.name} for ${total}`);
        return newId;
      });

      const created = getDb()
        .prepare(
          `SELECT i.*, c.name AS customer_name, c.company_name AS customer_company, jo.order_number,
                  COALESCE((SELECT SUM(p.amount) FROM payments p
                            WHERE p.payment_type = 'Advance'
                              AND (p.invoice_id = i.id OR (i.job_order_id IS NOT NULL AND p.job_order_id = i.job_order_id))), 0) AS advance_amount
           FROM invoices i JOIN customers c ON c.id = i.customer_id LEFT JOIN job_orders jo ON jo.id = i.job_order_id WHERE i.id = ?`
        )
        .get(createdId);
      res.status(201).json({ invoice: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'CUSTOMER_NOT_FOUND') { res.status(404).json({ error: 'Customer not found' }); return; }
      if (msg === 'JOB_ORDER_NOT_FOUND') { res.status(404).json({ error: 'Linked job order not found' }); return; }
      if (msg === 'EMPTY_INVOICE') { res.status(400).json({ error: 'Add at least one invoice line item or a positive subtotal.' }); return; }
      if (msg.startsWith('DUPLICATE:')) {
        res.status(409).json({ error: `Invoice ${msg.split(':')[1]} already exists for this job order.` });
        return;
      }
      if (msg.includes('FOREIGN KEY')) { res.status(400).json({ error: 'Referenced product or customer does not exist.' }); return; }
      res.status(500).json({ error: 'Failed to issue invoice' });
    }
  });

  router.patch('/invoices/:id/status', requirePermission('invoices.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid invoice ID' }); return; }
    const parsed = invoiceStatusSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    const db = getDb();
    const inv = db.prepare(`SELECT invoice_number, paid_amount FROM invoices WHERE id = ?`).get(id);
    if (!inv) { res.status(404).json({ error: 'Invoice not found' }); return; }
    if (parsed.data.status === 'Cancelled' && Number(inv.paid_amount) > 0) {
      res.status(409).json({ error: 'Cannot cancel an invoice that already has recorded payments. Record a Credit Adjustment in Customer Ledger instead.' });
      return;
    }

    db.prepare(`UPDATE invoices SET status = ?, notes = CASE WHEN ? != '' THEN notes || ' | ' || ? ELSE notes END, updated_at = datetime('now') WHERE id = ?`).run(
      parsed.data.status, parsed.data.notes, parsed.data.notes, id
    );
    if (req.authUser) writeAuditLog(req.authUser, 'STATUS', 'Invoice', String(inv.invoice_number), `Invoice marked ${parsed.data.status}`);
    res.json({ ok: true });
  });

  router.put('/invoices/:id', requirePermission('invoices.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid invoice ID' }); return; }
    const parsed = invoiceSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    if (parsed.data.due_date < parsed.data.invoice_date) {
      res.status(400).json({ error: 'Due date cannot be earlier than invoice date.' });
      return;
    }

    try {
      const updated = withTransaction((tx) => {
        const existing = tx.prepare(`SELECT * FROM invoices WHERE id = ?`).get(id);
        if (!existing) throw new Error('INVOICE_NOT_FOUND');
        if (String(existing.status) === 'Cancelled') throw new Error('INVOICE_CANCELLED');

        const oldCustomerId = Number(existing.customer_id);
        const linkedJobOrderId = existing.job_order_id ? Number(existing.job_order_id) : null;
        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(parsed.data.customer_id);
        if (!cust) throw new Error('CUSTOMER_NOT_FOUND');

        const items = parsed.data.items || [];
        const subtotal =
          items.length > 0
            ? Math.round(items.reduce((s, it) => s + calculateJobOrderTotal(it.quantity, it.unit_rate), 0) * 100) / 100
            : Math.round(Number(parsed.data.subtotal || 0) * 100) / 100;
        if (items.length === 0 && subtotal <= 0) {
          throw new Error('EMPTY_INVOICE');
        }

        const taxAmount = Math.round(Number(parsed.data.tax_amount || 0) * 100) / 100;
        const discountAmount = Math.round(Number(parsed.data.discount_amount || 0) * 100) / 100;
        const total = Math.max(0, Math.round((subtotal + taxAmount - discountAmount) * 100) / 100);

        const linkedPayments = linkedJobOrderId
          ? tx
              .prepare(
                `SELECT id, customer_id, amount, payment_type
                 FROM payments
                 WHERE invoice_id = ? OR (job_order_id = ? AND invoice_id IS NULL)`
              )
              .all(id, linkedJobOrderId)
          : tx
              .prepare(
                `SELECT id, customer_id, amount, payment_type
                 FROM payments
                 WHERE invoice_id = ?`
              )
              .all(id);

        const paymentsSum = Math.round(linkedPayments.reduce((s, p) => s + Number(p.amount || 0), 0) * 100) / 100;
        const existingPaid = linkedPayments.length > 0 ? paymentsSum : Math.round(Number(existing.paid_amount || 0) * 100) / 100;

        if (total + 0.009 < existingPaid) {
          throw new Error(`TOTAL_BELOW_PAID:${existingPaid}:${total}`);
        }

        // Preserve invoice_number and job_order_id relationship; update editable fields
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

        // Replace invoice line items atomically (saved independently from the original Job Order)
        const prevItems = tx
          .prepare(`SELECT product_name, description, spec_fields_json FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC`)
          .all(id) as Array<{ product_name: string; description: string; spec_fields_json: string }>;

        tx.prepare(`DELETE FROM invoice_items WHERE invoice_id = ?`).run(id);
        if (items.length > 0) {
          const insItem = tx.prepare(`
            INSERT INTO invoice_items (invoice_id, product_id, product_name, description, quantity, unit, unit_rate, line_total, spec_fields_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          for (let idx = 0; idx < items.length; idx += 1) {
            const it = items[idx];
            const prevMatch = prevItems[idx];
            const preservePrevSpecs =
              it.spec_fields === undefined &&
              prevMatch &&
              String(prevMatch.product_name) === it.product_name &&
              String(prevMatch.description || '') === String(it.description || '');
            const cleanFields: InvoiceSpecField[] =
              it.spec_fields !== undefined
                ? it.spec_fields
                    .map((f) => ({
                      label: String(f.label ?? '').trim(),
                      value: String(f.value ?? '').trim(),
                      source: (f.source === 'custom' ? 'custom' : 'job_order') as 'job_order' | 'custom',
                    }))
                    .filter((f) => f.label && f.value)
                : [];
            const nextDesc =
              it.spec_fields !== undefined
                ? formatSpecFieldsDescription(cleanFields, it.description)
                : it.description;
            const nextSpecJson = preservePrevSpecs ? String(prevMatch.spec_fields_json || '[]') : JSON.stringify(cleanFields);
            insItem.run(
              id,
              it.product_id ?? null,
              it.product_name,
              nextDesc,
              it.quantity,
              it.unit || 'pcs',
              it.unit_rate,
              calculateJobOrderTotal(it.quantity, it.unit_rate),
              nextSpecJson
            );
          }
        } else {
          tx.prepare(`
            INSERT INTO invoice_items (invoice_id, product_id, product_name, description, quantity, unit, unit_rate, line_total, spec_fields_json)
            VALUES (?, NULL, ?, ?, 1, 'job', ?, ?, '[]')
          `).run(id, parsed.data.notes || 'Commercial Printing Services', '', subtotal, subtotal);
        }

        // Keep linked payment customer_id synchronized if customer changed (prevents split ledger entries)
        if (parsed.data.customer_id !== oldCustomerId && linkedPayments.length > 0) {
          const updPayCust = tx.prepare(`UPDATE payments SET customer_id = ? WHERE id = ?`);
          for (const p of linkedPayments) {
            updPayCust.run(parsed.data.customer_id, Number(p.id));
          }
        }

        // Preserve original Job Order product names, specifications, items, and descriptions intact.
        // Only link any unlinked advance payments to keep balances accurate.
        if (linkedJobOrderId) {
          linkJobOrderPaymentsToInvoice(tx, linkedJobOrderId, id);
        }

        if (linkedPayments.length > 0) {
          recomputeInvoiceAndJobOrder(tx, id, linkedJobOrderId);
        } else {
          // Preserve legacy paid_amount if no rows exist in central payments table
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
            'UPDATE',
            'Invoice',
            String(existing.invoice_number),
            `Updated invoice (${cust.name}): total ${existing.total_amount} → ${total}, ${items.length || 1} item(s)`
          );
        }

        const refreshed = tx
          .prepare(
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
          )
          .get(id);
        const rawRefreshedItems = tx.prepare(`SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC`).all(id) as Array<Record<string, unknown>>;
        const refreshedItems = rawRefreshedItems.map((it) => ({
          ...it,
          spec_fields: parseInvoiceSpecFields(it.spec_fields_json),
        }));
        const refreshedPayments = linkedJobOrderId
          ? tx
              .prepare(
                `SELECT p.*, i.invoice_number, jo.order_number
                 FROM payments p
                 LEFT JOIN invoices i ON i.id = p.invoice_id
                 LEFT JOIN job_orders jo ON jo.id = p.job_order_id
                 WHERE p.invoice_id = ? OR (p.job_order_id = ? AND p.invoice_id IS NULL)
                 ORDER BY p.payment_date ASC, p.id ASC`
              )
              .all(id, linkedJobOrderId)
          : tx
              .prepare(
                `SELECT p.*, i.invoice_number, jo.order_number
                 FROM payments p
                 LEFT JOIN invoices i ON i.id = p.invoice_id
                 LEFT JOIN job_orders jo ON jo.id = p.job_order_id
                 WHERE p.invoice_id = ?
                 ORDER BY p.payment_date ASC, p.id ASC`
              )
              .all(id);

        return { invoice: { ...refreshed, items: refreshedItems, payments: refreshedPayments }, items: refreshedItems, payments: refreshedPayments };
      });

      res.json(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'INVOICE_NOT_FOUND') { res.status(404).json({ error: 'Invoice not found' }); return; }
      if (msg === 'INVOICE_CANCELLED') { res.status(409).json({ error: 'Cancelled invoices cannot be edited. Create a new invoice instead.' }); return; }
      if (msg === 'CUSTOMER_NOT_FOUND') { res.status(404).json({ error: 'Selected customer does not exist.' }); return; }
      if (msg === 'EMPTY_INVOICE') { res.status(400).json({ error: 'Add at least one invoice line item or a positive subtotal.' }); return; }
      if (msg.startsWith('TOTAL_BELOW_PAID:')) {
        const [, paidStr, totalStr] = msg.split(':');
        res.status(409).json({
          error: `Invoice total (${totalStr}) cannot be less than already received payments (${paidStr}). Preserve or adjust linked payment records first.`,
        });
        return;
      }
      if (msg.includes('FOREIGN KEY')) { res.status(400).json({ error: 'Referenced product or customer does not exist.' }); return; }
      res.status(500).json({ error: 'Failed to update invoice' });
    }
  });

  router.delete('/invoices/:id', requirePermission('invoices.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid invoice ID' }); return; }

    try {
      const result = withTransaction((tx) => {
        const existing = tx
          .prepare(`SELECT id, invoice_number, job_order_id, paid_amount, total_amount, status FROM invoices WHERE id = ?`)
          .get(id);
        if (!existing) throw new Error('INVOICE_NOT_FOUND');

        const linkedJoId = existing.job_order_id ? Number(existing.job_order_id) : null;
        const payRow = linkedJoId
          ? tx
              .prepare(
                `SELECT COUNT(*) AS c, COALESCE(SUM(amount), 0) AS total
                 FROM payments
                 WHERE invoice_id = ? OR (job_order_id = ? AND invoice_id IS NULL)`
              )
              .get(id, linkedJoId)
          : tx
              .prepare(`SELECT COUNT(*) AS c, COALESCE(SUM(amount), 0) AS total FROM payments WHERE invoice_id = ?`)
              .get(id);

        const paymentCount = Number(payRow?.c ?? 0);
        const paidTotal = Math.max(Number(payRow?.total ?? 0), Number(existing.paid_amount ?? 0));
        if (paymentCount > 0 || paidTotal > 0) {
          throw new Error(`HAS_PAYMENTS:${paymentCount}:${Math.round(paidTotal * 100) / 100}`);
        }

        // Delete invoice and cascade invoice_items ONLY. Job Orders and payment history remain intact.
        tx.prepare(`DELETE FROM invoices WHERE id = ?`).run(id);

        if (linkedJoId) {
          recomputeInvoiceAndJobOrder(tx, null, linkedJoId);
        }

        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            'DELETE',
            'Invoice',
            String(existing.invoice_number),
            `Deleted unpaid invoice (total ${existing.total_amount})${linkedJoId ? '; linked Job Order preserved' : ''}`
          );
        }

        return {
          deleted: true,
          invoice_number: String(existing.invoice_number),
          unlinked_job_order_id: linkedJoId,
        };
      });

      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'INVOICE_NOT_FOUND') { res.status(404).json({ error: 'Invoice not found' }); return; }
      if (msg.startsWith('HAS_PAYMENTS:')) {
        const [, countStr, amountStr] = msg.split(':');
        const cnt = Number(countStr) || 0;
        const label = cnt > 0 ? `${cnt} linked payment receipt(s) totaling ${amountStr}` : `recorded paid amount of ${amountStr}`;
        res.status(409).json({
          error: `Cannot safely delete this invoice because it has ${label}. Advance and received payments must be preserved. Adjust or remove the linked payments first if this invoice needs to be deleted.`,
          code: 'INVOICE_HAS_PAYMENTS',
          payment_count: cnt,
          paid_amount: Number(amountStr) || 0,
        });
        return;
      }
      res.status(500).json({ error: 'Failed to delete invoice' });
    }
  });

  // ---------------- PAYMENT METHODS (configurable) ----------------
  router.get('/payment-methods', (_req: Request, res: Response) => {
    const methods = getDb().prepare(`SELECT * FROM payment_methods WHERE is_active = 1 ORDER BY id ASC`).all();
    res.json({ methods });
  });

  router.post('/payment-methods', requirePermission('settings.manage'), (req: Request, res: Response) => {
    const parsed = paymentMethodSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    try {
      const info = getDb().prepare(`INSERT INTO payment_methods (name, is_active) VALUES (?, 1)`).run(parsed.data.name);
      res.status(201).json({ method: getDb().prepare(`SELECT * FROM payment_methods WHERE id = ?`).get(Number(info.lastInsertRowid)) });
    } catch {
      res.status(409).json({ error: 'Payment method already exists.' });
    }
  });

  // ---------------- PAYMENTS ----------------
  router.get('/payments', requireAnyPermission(['payments.manage', 'invoices.manage', 'reports.view']), (req: Request, res: Response) => {
    const db = getDb();
    const search = String(req.query.search || '').trim().toLowerCase();
    const from = String(req.query.from || '').trim();
    const to = String(req.query.to || '').trim();
    const method = String(req.query.method || 'all').trim();
    const conditions: string[] = [];
    const params: string[] = [];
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
    if (method && method.toLowerCase() !== 'all') {
      conditions.push(`lower(p.method) = lower(?)`);
      params.push(method);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = db
      .prepare(
        `SELECT p.*, c.name AS customer_name, c.company_name AS customer_company, c.mobile AS customer_mobile,
                i.invoice_number, jo.order_number
         FROM payments p
         JOIN customers c ON c.id = p.customer_id
         LEFT JOIN invoices i ON i.id = p.invoice_id
         LEFT JOIN job_orders jo ON jo.id = p.job_order_id
         ${where}
         ORDER BY p.payment_date DESC, p.id DESC`
      )
      .all(...params);
    res.json({ payments: rows });
  });

  router.post('/payments', requirePermission('payments.manage'), (req: Request, res: Response) => {
    const parsed = paymentSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    try {
      const created = withTransaction((tx) => {
        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(parsed.data.customer_id);
        if (!cust) throw new Error('CUSTOMER_NOT_FOUND');

        let effectiveInvoiceId: number | null = parsed.data.invoice_id ? Number(parsed.data.invoice_id) : null;
        let effectiveJobOrderId: number | null = parsed.data.job_order_id ? Number(parsed.data.job_order_id) : null;

        if (effectiveInvoiceId) {
          const linkedInvoice = tx
            .prepare(`SELECT id, job_order_id, total_amount, paid_amount, status FROM invoices WHERE id = ? AND customer_id = ?`)
            .get(effectiveInvoiceId, parsed.data.customer_id);
          if (!linkedInvoice) throw new Error('INVOICE_NOT_FOUND');
          if (String(linkedInvoice.status) === 'Cancelled') throw new Error('INVOICE_CANCELLED');
          if (!effectiveJobOrderId && linkedInvoice.job_order_id) {
            effectiveJobOrderId = Number(linkedInvoice.job_order_id);
          }
        }

        if (effectiveJobOrderId) {
          const linkedJo = tx
            .prepare(`SELECT id, order_number FROM job_orders WHERE id = ? AND customer_id = ?`)
            .get(effectiveJobOrderId, parsed.data.customer_id);
          if (!linkedJo) throw new Error('JOB_ORDER_NOT_FOUND');
          if (!effectiveInvoiceId) {
            effectiveInvoiceId = getActiveInvoiceIdForJobOrder(tx, effectiveJobOrderId);
          }
        }

        const paymentType = parsed.data.payment_type || (effectiveJobOrderId && !effectiveInvoiceId ? 'Advance' : 'Payment');
        const settings = getSettingsMap();
        const receiptNumber = nextSequenceForTable('payments', 'receipt_number', settings.prefix_payment || 'REC', 4, tx);

        const info = tx
          .prepare(
            `INSERT INTO payments (receipt_number, customer_id, invoice_id, job_order_id, payment_type, payment_date, amount, method, reference_no, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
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
          writeAuditLog(req.authUser, 'CREATE', 'Payment', receiptNumber, `Recorded ${parsed.data.method} ${paymentType.toLowerCase()} of ${parsed.data.amount} from ${cust.name}`);
        }

        return tx
          .prepare(
            `SELECT p.*, c.name AS customer_name, c.company_name AS customer_company, c.mobile AS customer_mobile,
                    i.invoice_number, jo.order_number
             FROM payments p
             JOIN customers c ON c.id = p.customer_id
             LEFT JOIN invoices i ON i.id = p.invoice_id
             LEFT JOIN job_orders jo ON jo.id = p.job_order_id
             WHERE p.id = ?`
          )
          .get(Number(info.lastInsertRowid));
      });
      res.status(201).json({ payment: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'CUSTOMER_NOT_FOUND') { res.status(404).json({ error: 'Selected customer does not exist' }); return; }
      if (msg === 'INVOICE_NOT_FOUND') { res.status(404).json({ error: 'Selected invoice does not belong to this customer' }); return; }
      if (msg === 'JOB_ORDER_NOT_FOUND') { res.status(404).json({ error: 'Selected job order does not belong to this customer' }); return; }
      if (msg === 'INVOICE_CANCELLED') { res.status(409).json({ error: 'Cannot record payment against a cancelled invoice' }); return; }
      res.status(500).json({ error: 'Failed to record payment' });
    }
  });

  router.put('/payments/:id', requirePermission('payments.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid payment ID' }); return; }
    const parsed = paymentSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    try {
      const updated = withTransaction((tx) => {
        const existing = tx
          .prepare(`SELECT id, receipt_number, customer_id, invoice_id, job_order_id, payment_type, amount FROM payments WHERE id = ?`)
          .get(id);
        if (!existing) throw new Error('PAYMENT_NOT_FOUND');

        const oldCustomerId = Number(existing.customer_id);
        const oldInvoiceId = existing.invoice_id ? Number(existing.invoice_id) : null;
        const oldJobOrderId = existing.job_order_id ? Number(existing.job_order_id) : null;
        const oldPaymentType = String(existing.payment_type || 'Payment');

        const cust = tx.prepare(`SELECT id, name FROM customers WHERE id = ?`).get(parsed.data.customer_id);
        if (!cust) throw new Error('CUSTOMER_NOT_FOUND');

        let effectiveInvoiceId: number | null =
          parsed.data.invoice_id !== undefined
            ? (parsed.data.invoice_id ? Number(parsed.data.invoice_id) : null)
            : (parsed.data.customer_id === oldCustomerId ? oldInvoiceId : null);

        let effectiveJobOrderId: number | null;
        if (parsed.data.job_order_id !== undefined) {
          effectiveJobOrderId = parsed.data.job_order_id ? Number(parsed.data.job_order_id) : null;
        } else if (parsed.data.invoice_id !== undefined && effectiveInvoiceId !== oldInvoiceId) {
          effectiveJobOrderId = null;
        } else if (parsed.data.customer_id !== oldCustomerId) {
          effectiveJobOrderId = null;
        } else {
          effectiveJobOrderId = oldJobOrderId;
        }

        if (effectiveInvoiceId) {
          const linkedInvoice = tx
            .prepare(`SELECT id, job_order_id, status FROM invoices WHERE id = ? AND customer_id = ?`)
            .get(effectiveInvoiceId, parsed.data.customer_id);
          if (!linkedInvoice) throw new Error('INVOICE_NOT_FOUND');
          if (String(linkedInvoice.status) === 'Cancelled') throw new Error('INVOICE_CANCELLED');
          if (!effectiveJobOrderId && linkedInvoice.job_order_id) {
            effectiveJobOrderId = Number(linkedInvoice.job_order_id);
          }
        }

        if (effectiveJobOrderId) {
          const linkedJo = tx
            .prepare(`SELECT id FROM job_orders WHERE id = ? AND customer_id = ?`)
            .get(effectiveJobOrderId, parsed.data.customer_id);
          if (!linkedJo) throw new Error('JOB_ORDER_NOT_FOUND');
          if (!effectiveInvoiceId) {
            effectiveInvoiceId = getActiveInvoiceIdForJobOrder(tx, effectiveJobOrderId);
          }
        }

        const nextPaymentType =
          parsed.data.payment_type ||
          (effectiveJobOrderId && !effectiveInvoiceId ? 'Advance' : oldPaymentType);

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

        // Recompute old links first (if changed), then new links so every affected balance stays exact
        if (oldInvoiceId !== effectiveInvoiceId || oldJobOrderId !== effectiveJobOrderId) {
          recomputeInvoiceAndJobOrder(tx, oldInvoiceId, oldJobOrderId);
        }
        recomputeInvoiceAndJobOrder(tx, effectiveInvoiceId, effectiveJobOrderId);

        const syncJobAdvance = (joId: number) => {
          const advRow = tx
            .prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE job_order_id = ? AND payment_type = 'Advance'`)
            .get(joId);
          const advSum = Math.round(Number(advRow?.s ?? 0) * 100) / 100;
          tx.prepare(`UPDATE job_orders SET advance_received = ?, updated_at = datetime('now') WHERE id = ?`).run(advSum, joId);
        };
        if (oldJobOrderId && (oldPaymentType === 'Advance' || nextPaymentType === 'Advance')) {
          syncJobAdvance(oldJobOrderId);
        }
        if (effectiveJobOrderId && effectiveJobOrderId !== oldJobOrderId && nextPaymentType === 'Advance') {
          syncJobAdvance(effectiveJobOrderId);
        }

        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            'UPDATE',
            'Payment',
            String(existing.receipt_number),
            `Updated ${parsed.data.method} ${nextPaymentType.toLowerCase()} from ${existing.amount} to ${parsed.data.amount} (${cust.name})`
          );
        }

        return tx
          .prepare(
            `SELECT p.*, c.name AS customer_name, c.company_name AS customer_company, c.mobile AS customer_mobile,
                    i.invoice_number, jo.order_number
             FROM payments p
             JOIN customers c ON c.id = p.customer_id
             LEFT JOIN invoices i ON i.id = p.invoice_id
             LEFT JOIN job_orders jo ON jo.id = p.job_order_id
             WHERE p.id = ?`
          )
          .get(id);
      });
      res.json({ payment: updated });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'PAYMENT_NOT_FOUND') { res.status(404).json({ error: 'Payment record not found' }); return; }
      if (msg === 'CUSTOMER_NOT_FOUND') { res.status(404).json({ error: 'Selected customer does not exist' }); return; }
      if (msg === 'INVOICE_NOT_FOUND') { res.status(404).json({ error: 'Selected invoice does not belong to this customer' }); return; }
      if (msg === 'JOB_ORDER_NOT_FOUND') { res.status(404).json({ error: 'Selected job order does not belong to this customer' }); return; }
      if (msg === 'INVOICE_CANCELLED') { res.status(409).json({ error: 'Cannot link payment to a cancelled invoice' }); return; }
      res.status(500).json({ error: 'Failed to update payment' });
    }
  });

  router.delete('/payments/:id', requirePermission('payments.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid payment ID' }); return; }

    try {
      withTransaction((tx) => {
        const existing = tx
          .prepare(`SELECT id, receipt_number, customer_id, invoice_id, job_order_id, payment_type, amount, method FROM payments WHERE id = ?`)
          .get(id);
        if (!existing) throw new Error('PAYMENT_NOT_FOUND');

        const invId = existing.invoice_id ? Number(existing.invoice_id) : null;
        const joId = existing.job_order_id ? Number(existing.job_order_id) : null;

        tx.prepare(`DELETE FROM payments WHERE id = ?`).run(id);
        recomputeInvoiceAndJobOrder(tx, invId, joId);

        if (joId && String(existing.payment_type || '') === 'Advance') {
          const advRow = tx
            .prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE job_order_id = ? AND payment_type = 'Advance'`)
            .get(joId);
          const advSum = Math.round(Number(advRow?.s ?? 0) * 100) / 100;
          tx.prepare(`UPDATE job_orders SET advance_received = ?, updated_at = datetime('now') WHERE id = ?`).run(advSum, joId);
        }

        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            'DELETE',
            'Payment',
            String(existing.receipt_number),
            `Deleted ${existing.method} ${String(existing.payment_type || 'Payment').toLowerCase()} of ${existing.amount}`
          );
        }
      });
      res.json({ deleted: true });
    } catch (err) {
      if (err instanceof Error && err.message === 'PAYMENT_NOT_FOUND') {
        res.status(404).json({ error: 'Payment record not found' });
        return;
      }
      res.status(500).json({ error: 'Failed to delete payment' });
    }
  });

  // ---------------- EXPENSES & CATEGORIES ----------------
  router.get('/expense-categories', (_req: Request, res: Response) => {
    res.json({ categories: getDb().prepare(`SELECT * FROM expense_categories WHERE is_active = 1 ORDER BY name ASC`).all() });
  });

  router.post('/expense-categories', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const parsed = expenseCategorySchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    try {
      const info = getDb().prepare(`INSERT INTO expense_categories (name, description) VALUES (?, ?)`).run(parsed.data.name, parsed.data.description);
      res.status(201).json({ category: getDb().prepare(`SELECT * FROM expense_categories WHERE id = ?`).get(Number(info.lastInsertRowid)) });
    } catch {
      res.status(409).json({ error: 'Expense category already exists.' });
    }
  });

  router.get('/expenses', requireAnyPermission(['expenses.manage', 'reports.view']), (req: Request, res: Response) => {
    const db = getDb();
    const search = String(req.query.search || '').trim().toLowerCase();
    const category = String(req.query.category || 'all').trim();
    const from = String(req.query.from || '').trim();
    const to = String(req.query.to || '').trim();
    const method = String(req.query.method || 'all').trim();

    const conditions: string[] = [];
    const params: string[] = [];
    if (search) {
      const like = `%${search}%`;
      conditions.push(`(lower(expense_number) LIKE ? OR lower(title) LIKE ? OR lower(vendor) LIKE ? OR lower(category) LIKE ?)`);
      params.push(like, like, like, like);
    }
    if (category && category !== 'all') { conditions.push(`category = ?`); params.push(category); }
    if (method && method.toLowerCase() !== 'all') { conditions.push(`lower(payment_method) = lower(?)`); params.push(method); }
    if (isValidIsoDate(from)) { conditions.push(`expense_date >= ?`); params.push(from); }
    if (isValidIsoDate(to)) { conditions.push(`expense_date <= ?`); params.push(to); }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const expenses = db.prepare(`SELECT * FROM expenses ${where} ORDER BY expense_date DESC, id DESC`).all(...params);
    const monthly_summary = db
      .prepare(`SELECT substr(expense_date, 1, 7) AS month, COUNT(*) AS count, SUM(amount) AS total FROM expenses GROUP BY month ORDER BY month DESC LIMIT 12`)
      .all();
    res.json({ expenses, monthly_summary });
  });

  router.post('/expenses', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const parsed = expenseSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    try {
      const expense = withTransaction((tx) => {
        const settings = getSettingsMap();
        const expNo = nextSequenceForTable('expenses', 'expense_number', settings.prefix_expense || 'EXP', 4, tx);
        const info = tx
          .prepare(
            `INSERT INTO expenses (expense_number, category, title, vendor, amount, payment_method, expense_date, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(expNo, parsed.data.category, parsed.data.title, parsed.data.vendor, parsed.data.amount, parsed.data.payment_method, parsed.data.expense_date, parsed.data.notes);
        if (req.authUser) writeAuditLog(req.authUser, 'CREATE', 'Expense', expNo, `Recorded expense: ${parsed.data.title} (${parsed.data.amount})`);
        return tx.prepare(`SELECT * FROM expenses WHERE id = ?`).get(Number(info.lastInsertRowid));
      });
      res.status(201).json({ expense });
    } catch {
      res.status(500).json({ error: 'Failed to create expense.' });
    }
  });

  router.put('/expenses/:id', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid expense ID' }); return; }
    const parsed = expenseSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const db = getDb();
    const existing = db.prepare(`SELECT expense_number FROM expenses WHERE id = ?`).get(id);
    if (!existing) { res.status(404).json({ error: 'Expense not found' }); return; }
    db.prepare(
      `UPDATE expenses SET category = ?, title = ?, vendor = ?, amount = ?, payment_method = ?, expense_date = ?, notes = ? WHERE id = ?`
    ).run(parsed.data.category, parsed.data.title, parsed.data.vendor, parsed.data.amount, parsed.data.payment_method, parsed.data.expense_date, parsed.data.notes, id);
    if (req.authUser) writeAuditLog(req.authUser, 'UPDATE', 'Expense', String(existing.expense_number), `Updated expense: ${parsed.data.title}`);
    res.json({ expense: db.prepare(`SELECT * FROM expenses WHERE id = ?`).get(id) });
  });

  router.delete('/expenses/:id', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid expense ID' }); return; }
    try {
      withTransaction((tx) => {
        const existing = tx.prepare(`SELECT expense_number, title, amount FROM expenses WHERE id = ?`).get(id);
        if (!existing) throw new Error('EXPENSE_NOT_FOUND');
        tx.prepare(`DELETE FROM expenses WHERE id = ?`).run(id);
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            'DELETE',
            'Expense',
            String(existing.expense_number),
            `Deleted expense: ${existing.title} (${existing.amount})`
          );
        }
      });
      res.json({ deleted: true });
    } catch (err) {
      if (err instanceof Error && err.message === 'EXPENSE_NOT_FOUND') {
        res.status(404).json({ error: 'Expense not found' });
        return;
      }
      res.status(500).json({ error: 'Failed to delete expense' });
    }
  });

  // ---------------- SUPPLIERS, PURCHASES & LEDGER ----------------
  router.get('/suppliers', requireAnyPermission(['expenses.manage', 'reports.view']), (req: Request, res: Response) => {
    const search = String(req.query.search || '').trim().toLowerCase();
    const paymentStatusFilter = String(req.query.payment_status || 'all').trim();
    const fromDate = String(req.query.from || '').trim();
    const toDate = String(req.query.to || '').trim();

    const puConds: string[] = [`pu.supplier_id = s.id`, `pu.status != 'Cancelled'`];
    const spConds: string[] = [`sp.supplier_id = s.id`];
    const puParams: string[] = [];
    const spParams: string[] = [];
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

    const supConds: string[] = [];
    const supParams: string[] = [];
    if (search) {
      const like = `%${search}%`;
      supConds.push(`(lower(s.supplier_code) LIKE ? OR lower(s.name) LIKE ? OR lower(s.company_name) LIKE ? OR lower(s.phone) LIKE ? OR lower(s.category) LIKE ?)`);
      supParams.push(like, like, like, like, like);
    }
    const whereSup = supConds.length > 0 ? `WHERE ${supConds.join(' AND ')}` : '';
    const hasDateFilter = isValidIsoDate(fromDate) || isValidIsoDate(toDate);

    const rows = getDb()
      .prepare(
        `SELECT s.*,
                COALESCE((SELECT SUM(pu.total_amount) FROM purchases pu WHERE ${puConds.join(' AND ')}), 0) AS total_purchased,
                COALESCE((SELECT SUM(sp.amount) FROM supplier_payments sp WHERE ${spConds.join(' AND ')}), 0) AS total_paid,
                (SELECT COUNT(*) FROM purchases pu WHERE ${puConds.join(' AND ')}) AS purchases_count,
                (SELECT COUNT(*) FROM supplier_payments sp WHERE ${spConds.join(' AND ')}) AS payments_count,
                (SELECT COUNT(*) FROM supplier_catalog_links sp_p WHERE sp_p.supplier_id = s.id AND sp_p.is_active = 1) AS assigned_products_count
         FROM suppliers s
         ${whereSup}
         ORDER BY s.id DESC`
      )
      .all(...puParams, ...spParams, ...puParams, ...spParams, ...supParams)
      .map((s) => {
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
          payment_status: paymentStatus,
        };
      })
      .filter((s) => {
        if (hasDateFilter && s.purchases_count === 0 && s.payments_count === 0) return false;
        return matchesPaymentStatus(s.payment_status, paymentStatusFilter);
      });
    res.json({ suppliers: rows });
  });

  router.post('/suppliers', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const parsed = supplierSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    try {
      const supplier = withTransaction((tx) => {
        const code = nextSequenceForTable('suppliers', 'supplier_code', 'SUP', 3, tx);
        const info = tx
          .prepare(
            `INSERT INTO suppliers (supplier_code, name, company_name, phone, category, address, opening_balance, notes, is_active)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(code, parsed.data.name, parsed.data.company_name, parsed.data.phone, parsed.data.category, parsed.data.address, parsed.data.opening_balance, parsed.data.notes, parsed.data.is_active);
        if (req.authUser) writeAuditLog(req.authUser, 'CREATE', 'Supplier', code, `Added supplier ${parsed.data.company_name || parsed.data.name}`);
        return tx.prepare(`SELECT * FROM suppliers WHERE id = ?`).get(Number(info.lastInsertRowid));
      });
      res.status(201).json({ supplier });
    } catch {
      res.status(500).json({ error: 'Failed to create supplier.' });
    }
  });

  router.put('/suppliers/:id', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid supplier ID' }); return; }
    const parsed = supplierSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    try {
      const supplier = withTransaction((tx) => {
        const existing = tx.prepare(`SELECT id, supplier_code FROM suppliers WHERE id = ?`).get(id);
        if (!existing) throw new Error('SUPPLIER_NOT_FOUND');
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
          writeAuditLog(req.authUser, 'UPDATE', 'Supplier', String(existing.supplier_code), `Updated supplier ${parsed.data.company_name || parsed.data.name}`);
        }
        const row = tx
          .prepare(
            `SELECT s.*,
                    COALESCE((SELECT SUM(pu.total_amount) FROM purchases pu WHERE pu.supplier_id = s.id AND pu.status != 'Cancelled'), 0) AS total_purchased,
                    COALESCE((SELECT SUM(sp.amount) FROM supplier_payments sp WHERE sp.supplier_id = s.id), 0) AS total_paid,
                    (SELECT COUNT(*) FROM purchases pu WHERE pu.supplier_id = s.id) AS purchases_count,
                    (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.supplier_id = s.id) AS payments_count,
                    (SELECT COUNT(*) FROM supplier_catalog_links sp_p WHERE sp_p.supplier_id = s.id AND sp_p.is_active = 1) AS assigned_products_count
             FROM suppliers s WHERE s.id = ?`
          )
          .get(id);
        return row
          ? {
              ...row,
              total_purchased: Number(row.total_purchased ?? 0),
              total_paid: Number(row.total_paid ?? 0),
              purchases_count: Number(row.purchases_count ?? 0),
              payments_count: Number(row.payments_count ?? 0),
              assigned_products_count: Number(row.assigned_products_count ?? 0),
              pending_payable: calculatePendingBalance(Number(row.opening_balance ?? 0), Number(row.total_purchased ?? 0), Number(row.total_paid ?? 0)),
            }
          : null;
      });
      res.json({ supplier });
    } catch (err) {
      if (err instanceof Error && err.message === 'SUPPLIER_NOT_FOUND') {
        res.status(404).json({ error: 'Supplier not found' });
        return;
      }
      res.status(500).json({ error: 'Failed to update supplier.' });
    }
  });

  router.delete('/suppliers/:id', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid supplier ID' }); return; }
    try {
      withTransaction((tx) => {
        const existing = tx.prepare(`SELECT id, supplier_code, name, company_name FROM suppliers WHERE id = ?`).get(id);
        if (!existing) throw new Error('SUPPLIER_NOT_FOUND');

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
          writeAuditLog(req.authUser, 'DELETE', 'Supplier', String(existing.supplier_code), `Deleted supplier ${existing.company_name || existing.name}`);
        }
      });
      res.json({ deleted: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'SUPPLIER_NOT_FOUND') {
        res.status(404).json({ error: 'Supplier not found' });
        return;
      }
      if (msg.startsWith('SUPPLIER_HAS_TRANSACTIONS:')) {
        const [, puCount, pyCount] = msg.split(':');
        res.status(409).json({
          error: `Cannot delete this supplier because it has ${puCount} purchase order(s) and ${pyCount} supplier payment(s). Preserve financial history by marking the supplier Inactive instead.`,
        });
        return;
      }
      res.status(500).json({ error: 'Failed to delete supplier.' });
    }
  });

  // ---------------- SUPPLIER MASTER QUICK CREATE / EDIT (SAVES TO SETTINGS MASTER TABLES) ----------------
  router.post('/supplier-master/categories', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const parsed = supplierMasterCategorySchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const db = getDb();
    try {
      const info = db
        .prepare(`INSERT INTO supplier_categories (name, description, is_active) VALUES (?, ?, ?)`)
        .run(parsed.data.name.trim(), parsed.data.description || '', parsed.data.is_active ?? 1);
      const created = db.prepare(`SELECT * FROM supplier_categories WHERE id = ?`).get(Number(info.lastInsertRowid));
      if (req.authUser) writeAuditLog(req.authUser, 'CREATE', 'supplier_categories', String(info.lastInsertRowid), `Added supplier category ${parsed.data.name}`);
      res.status(201).json({ category: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE')) { res.status(409).json({ error: 'A supplier category with this name already exists.' }); return; }
      res.status(500).json({ error: 'Failed to create supplier category.' });
    }
  });

  router.post('/supplier-master/products', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const parsed = supplierMasterProductSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const d = parsed.data;
    try {
      const result = withTransaction((tx) => {
        const nextCode = d.code.trim()
          ? d.code.trim()
          : nextSupplierProductCode(tx);
        const info = tx
          .prepare(
            `INSERT INTO supplier_catalog_products (code, name, category_id, unit, base_rate, description, is_active)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(nextCode, d.name.trim(), d.category_id ?? null, d.unit.trim() || 'Pcs', d.base_rate ?? 0, d.description || '', d.is_active ?? 1);
        const newId = Number(info.lastInsertRowid);

        let assignment: Record<string, unknown> | null = null;
        if (d.assign_to_supplier && d.supplier_id) {
          const sup = tx.prepare(`SELECT id FROM suppliers WHERE id = ?`).get(d.supplier_id);
          if (!sup) throw new Error('SUPPLIER_NOT_FOUND');
          const linkInfo = tx
            .prepare(
              `INSERT INTO supplier_catalog_links (supplier_id, catalog_product_id, supplier_sku, default_unit, default_unit_cost, notes, is_active)
               VALUES (?, ?, ?, ?, ?, ?, 1)
               ON CONFLICT(supplier_id, catalog_product_id) DO UPDATE SET
                 supplier_sku = excluded.supplier_sku,
                 default_unit = excluded.default_unit,
                 default_unit_cost = excluded.default_unit_cost,
                 is_active = 1,
                 updated_at = datetime('now')`
            )
            .run(d.supplier_id, newId, d.supplier_sku || '', d.unit.trim() || 'Pcs', d.base_rate ?? 0, d.description || '');
          const linkRow = tx
            .prepare(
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
            )
            .get(d.supplier_id, newId) as Record<string, unknown> | undefined;
          if (linkRow) assignment = linkRow;
          void linkInfo;
        }

        const product = tx
          .prepare(
            `SELECT p.*, sc.name AS category_name
             FROM supplier_catalog_products p
             LEFT JOIN supplier_categories sc ON sc.id = p.category_id
             WHERE p.id = ?`
          )
          .get(newId) as Record<string, unknown>;

        if (req.authUser) writeAuditLog(req.authUser, 'CREATE', 'supplier_products', String(newId), `Added supplier product ${d.name}`);
        return { product, supplier_product: assignment };
      });
      res.status(201).json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'SUPPLIER_NOT_FOUND') { res.status(404).json({ error: 'Supplier not found' }); return; }
      if (msg.includes('UNIQUE')) { res.status(409).json({ error: 'A supplier product with this name or code already exists.' }); return; }
      res.status(500).json({ error: 'Failed to create supplier product.' });
    }
  });

  router.put('/supplier-master/products/:id', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid supplier product ID' }); return; }
    const parsed = supplierMasterProductSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const d = parsed.data;
    try {
      const result = withTransaction((tx) => {
        const existing = tx.prepare(`SELECT * FROM supplier_catalog_products WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
        if (!existing) throw new Error('PRODUCT_NOT_FOUND');

        const oldName = String(existing.name ?? '').trim();
        const newName = d.name.trim();
        const nextCode = d.code.trim() ? d.code.trim() : String(existing.code ?? '');
        const nextCatId = d.category_id !== undefined ? d.category_id : (existing.category_id as number | null ?? null);
        const nextUnit = d.unit.trim() || String(existing.unit ?? 'Pcs');
        const nextRate = d.base_rate ?? Number(existing.base_rate ?? 0);
        const nextDesc = d.description !== undefined ? d.description : String(existing.description ?? '');
        const nextActive = d.is_active ?? Number(existing.is_active ?? 1);

        tx.prepare(
          `UPDATE supplier_catalog_products
           SET code = ?, name = ?, category_id = ?, unit = ?, base_rate = ?, description = ?, is_active = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(nextCode, newName, nextCatId, nextUnit, nextRate, nextDesc, nextActive, id);

        if (oldName && oldName !== newName) {
          tx.prepare(`UPDATE purchase_items SET item_name = ? WHERE supplier_catalog_id = ?`).run(newName, id);
        }

        let assignment: Record<string, unknown> | null = null;
        if (d.supplier_id) {
          const existingLink = tx
            .prepare(`SELECT id FROM supplier_catalog_links WHERE supplier_id = ? AND catalog_product_id = ?`)
            .get(d.supplier_id, id);
          if (existingLink) {
            tx.prepare(
              `UPDATE supplier_catalog_links
               SET supplier_sku = COALESCE(NULLIF(?, ''), supplier_sku),
                   default_unit = ?,
                   default_unit_cost = ?,
                   updated_at = datetime('now')
               WHERE supplier_id = ? AND catalog_product_id = ?`
            ).run(d.supplier_sku || '', nextUnit, nextRate, d.supplier_id, id);
            const linkRow = tx
              .prepare(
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
              )
              .get(d.supplier_id, id) as Record<string, unknown> | undefined;
            if (linkRow) assignment = linkRow;
          }
        }

        const product = tx
          .prepare(
            `SELECT p.*, sc.name AS category_name
             FROM supplier_catalog_products p
             LEFT JOIN supplier_categories sc ON sc.id = p.category_id
             WHERE p.id = ?`
          )
          .get(id) as Record<string, unknown>;

        if (req.authUser) writeAuditLog(req.authUser, 'UPDATE', 'supplier_products', String(id), `Updated supplier product ${newName}`);
        return { product, supplier_product: assignment };
      });
      res.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'PRODUCT_NOT_FOUND') { res.status(404).json({ error: 'Supplier product not found in Master Data.' }); return; }
      if (msg.includes('UNIQUE')) { res.status(409).json({ error: 'Another supplier product already uses this name or code.' }); return; }
      res.status(500).json({ error: 'Failed to update supplier product.' });
    }
  });

  // ---------------- SUPPLIER-WISE PRODUCTS (BACKED BY SETTINGS -> SUPPLIER PRODUCTS) ----------------
  router.get('/suppliers/:id/products', requireAnyPermission(['expenses.manage', 'reports.view']), (req: Request, res: Response) => {
    const supplierId = parseId(req.params.id);
    if (!supplierId) { res.status(400).json({ error: 'Invalid supplier ID' }); return; }
    const activeOnly = String(req.query.active_only || '') === '1';

    const db = getDb();
    const supplier = db.prepare(`SELECT id, supplier_code, name, company_name FROM suppliers WHERE id = ?`).get(supplierId);
    if (!supplier) { res.status(404).json({ error: 'Supplier not found' }); return; }

    const activeCond = activeOnly ? `AND sp.is_active = 1 AND p.is_active = 1` : '';
    const rows = db
      .prepare(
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
      )
      .all(supplierId)
      .map((r) => ({
        ...r,
        id: Number(r.id),
        supplier_id: Number(r.supplier_id),
        product_id: Number(r.catalog_product_id),
        catalog_product_id: Number(r.catalog_product_id),
        category_id: r.category_id === null || r.category_id === undefined ? null : Number(r.category_id),
        default_unit_cost: r.default_unit_cost === null || r.default_unit_cost === undefined ? null : Number(r.default_unit_cost),
        product_base_rate: Number(r.product_base_rate ?? 0),
        effective_unit_cost: Number(r.effective_unit_cost ?? 0),
        product_is_active: Number(r.product_is_active ?? 1),
        is_active: Number(r.is_active ?? 1),
      }));

    res.json({ supplier, products: rows });
  });

  router.post('/suppliers/:id/products', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const supplierId = parseId(req.params.id);
    if (!supplierId) { res.status(400).json({ error: 'Invalid supplier ID' }); return; }
    const parsed = supplierProductSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    try {
      const created = withTransaction((tx) => {
        const supplier = tx.prepare(`SELECT id, supplier_code, name, company_name FROM suppliers WHERE id = ?`).get(supplierId);
        if (!supplier) throw new Error('SUPPLIER_NOT_FOUND');

        const product = tx.prepare(`SELECT id, name, unit, base_rate FROM supplier_catalog_products WHERE id = ?`).get(parsed.data.product_id);
        if (!product) throw new Error('PRODUCT_NOT_FOUND');

        const dup = tx
          .prepare(`SELECT id FROM supplier_catalog_links WHERE supplier_id = ? AND catalog_product_id = ?`)
          .get(supplierId, parsed.data.product_id);
        if (dup) throw new Error('DUPLICATE_ASSIGNMENT');

        const info = tx
          .prepare(
            `INSERT INTO supplier_catalog_links (supplier_id, catalog_product_id, supplier_sku, default_unit, default_unit_cost, notes, is_active)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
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
            'CREATE',
            'SupplierProduct',
            String(supplier.supplier_code),
            `Assigned supplier product "${String(product.name)}" to supplier ${String(supplier.company_name || supplier.name)}`
          );
        }

        const row = tx
          .prepare(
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
          )
          .get(Number(info.lastInsertRowid));
        return row;
      });
      res.status(201).json({ supplier_product: created });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'SUPPLIER_NOT_FOUND') { res.status(404).json({ error: 'Supplier not found' }); return; }
      if (msg === 'PRODUCT_NOT_FOUND') { res.status(404).json({ error: 'Supplier product not found in Settings Master Data' }); return; }
      if (msg === 'DUPLICATE_ASSIGNMENT') { res.status(409).json({ error: 'This product is already assigned to this supplier.' }); return; }
      res.status(500).json({ error: 'Failed to assign product to supplier.' });
    }
  });

  router.put('/suppliers/:id/products/:spId', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const supplierId = parseId(req.params.id);
    const spId = parseId(req.params.spId);
    if (!supplierId || !spId) { res.status(400).json({ error: 'Invalid supplier or assignment ID' }); return; }
    const parsed = supplierProductUpdateSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    try {
      const updated = withTransaction((tx) => {
        const existing = tx
          .prepare(
            `SELECT sp.*, s.supplier_code, s.name AS supplier_name, s.company_name, p.name AS product_name
             FROM supplier_catalog_links sp
             JOIN suppliers s ON s.id = sp.supplier_id
             JOIN supplier_catalog_products p ON p.id = sp.catalog_product_id
             WHERE sp.id = ? AND sp.supplier_id = ?`
          )
          .get(spId, supplierId);
        if (!existing) throw new Error('ASSIGNMENT_NOT_FOUND');

        const nextSku = parsed.data.supplier_sku !== undefined ? parsed.data.supplier_sku : String(existing.supplier_sku ?? '');
        const nextUnit = parsed.data.default_unit !== undefined ? parsed.data.default_unit : String(existing.default_unit ?? '');
        const nextCost = parsed.data.default_unit_cost !== undefined
          ? parsed.data.default_unit_cost
          : (existing.default_unit_cost === null || existing.default_unit_cost === undefined ? null : Number(existing.default_unit_cost));
        const nextNotes = parsed.data.notes !== undefined ? parsed.data.notes : String(existing.notes ?? '');
        const nextActive = parsed.data.is_active !== undefined ? parsed.data.is_active : Number(existing.is_active ?? 1);

        tx.prepare(
          `UPDATE supplier_catalog_links
           SET supplier_sku = ?, default_unit = ?, default_unit_cost = ?, notes = ?, is_active = ?, updated_at = datetime('now')
           WHERE id = ? AND supplier_id = ?`
        ).run(nextSku, nextUnit, nextCost, nextNotes, nextActive, spId, supplierId);

        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            'UPDATE',
            'SupplierProduct',
            String(existing.supplier_code),
            `Updated product "${String(existing.product_name)}" for supplier ${String(existing.company_name || existing.supplier_name)}`
          );
        }

        return tx
          .prepare(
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
          )
          .get(spId);
      });
      res.json({ supplier_product: updated });
    } catch (err) {
      if (err instanceof Error && err.message === 'ASSIGNMENT_NOT_FOUND') {
        res.status(404).json({ error: 'Supplier product assignment not found' });
        return;
      }
      res.status(500).json({ error: 'Failed to update supplier product.' });
    }
  });

  router.delete('/suppliers/:id/products/:spId', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const supplierId = parseId(req.params.id);
    const spId = parseId(req.params.spId);
    if (!supplierId || !spId) { res.status(400).json({ error: 'Invalid supplier or assignment ID' }); return; }

    try {
      withTransaction((tx) => {
        const existing = tx
          .prepare(
            `SELECT sp.id, s.supplier_code, s.name AS supplier_name, s.company_name, p.name AS product_name
             FROM supplier_catalog_links sp
             JOIN suppliers s ON s.id = sp.supplier_id
             JOIN supplier_catalog_products p ON p.id = sp.catalog_product_id
             WHERE sp.id = ? AND sp.supplier_id = ?`
          )
          .get(spId, supplierId);
        if (!existing) throw new Error('ASSIGNMENT_NOT_FOUND');

        tx.prepare(`DELETE FROM supplier_catalog_links WHERE id = ? AND supplier_id = ?`).run(spId, supplierId);
        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            'DELETE',
            'SupplierProduct',
            String(existing.supplier_code),
            `Removed product "${String(existing.product_name)}" from supplier ${String(existing.company_name || existing.supplier_name)}`
          );
        }
      });
      res.json({ deleted: true });
    } catch (err) {
      if (err instanceof Error && err.message === 'ASSIGNMENT_NOT_FOUND') {
        res.status(404).json({ error: 'Supplier product assignment not found' });
        return;
      }
      res.status(500).json({ error: 'Failed to remove supplier product.' });
    }
  });

  function attachPurchaseItems(
    db: ReturnType<typeof getDb>,
    purchases: Array<Record<string, unknown>>
  ): Array<Record<string, unknown>> {
    if (purchases.length === 0) return [];
    const ids = purchases.map((p) => Number(p.id)).filter((n) => Number.isFinite(n) && n > 0);
    const itemsByPurchase = new Map<number, Array<Record<string, unknown>>>();

    if (ids.length > 0) {
      const placeholders = ids.map(() => '?').join(', ');
      const itemRows = db
        .prepare(
          `SELECT id, purchase_id, product_id, supplier_catalog_id, item_name, quantity, unit, unit_cost, line_total
           FROM purchase_items
           WHERE purchase_id IN (${placeholders})
           ORDER BY id ASC`
        )
        .all(...ids);

      for (const row of itemRows) {
        const pid = Number(row.purchase_id);
        const list = itemsByPurchase.get(pid) ?? [];
        list.push({
          id: Number(row.id),
          purchase_id: pid,
          product_id: row.product_id === null || row.product_id === undefined ? null : Number(row.product_id),
          supplier_catalog_id: row.supplier_catalog_id === null || row.supplier_catalog_id === undefined ? null : Number(row.supplier_catalog_id),
          item_name: String(row.item_name),
          quantity: Number(row.quantity),
          unit: String(row.unit || ''),
          unit_cost: Number(row.unit_cost),
          line_total: Number(row.line_total),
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
        item_description: String(pu.item_description ?? ''),
        quantity: Number(pu.quantity ?? 1),
        unit_cost: Number(pu.unit_cost ?? 0),
        subtotal: subtotalRaw > 0 ? subtotalRaw : totalAmount,
        total_amount: totalAmount,
        items: rawItems.map((it) => ({
          id: Number(it.id),
          purchase_id: Number(it.purchase_id),
          product_id: it.product_id === null || it.product_id === undefined ? null : Number(it.product_id),
          supplier_catalog_id: it.supplier_catalog_id === null || it.supplier_catalog_id === undefined ? null : Number(it.supplier_catalog_id),
          item_name: String(it.item_name),
          quantity: Number(it.quantity),
          unit: String(it.unit),
          unit_cost: Number(it.unit_cost),
          line_total: Number(it.line_total),
        })),
      });

      return {
        ...pu,
        subtotal: subtotalRaw > 0 ? roundMoney(subtotalRaw) : roundMoney(totalAmount),
        additional_charges: roundMoney(additionalCharges),
        discount_amount: roundMoney(discountAmount),
        linked_payments_count: Number(pu.linked_payments_count ?? 0),
        items: normalizedItems,
      };
    });
  }

  function resolvePurchaseWriteData(data: {
    items?: Array<{ product_id?: number | null; supplier_catalog_id?: number | null; item_name: string; quantity: number; unit: string; unit_cost: number }>;
    item_description?: string;
    quantity?: number;
    unit_cost?: number;
    additional_charges: number;
    discount_amount: number;
  }) {
    const rawInputs =
      data.items && data.items.length > 0
        ? data.items
        : [
            {
              product_id: null,
              item_name: String(data.item_description ?? '').trim(),
              quantity: Number(data.quantity ?? 1),
              unit: '',
              unit_cost: Number(data.unit_cost ?? 0),
            },
          ];

    const normalizedItems = normalizePurchaseItemInputs(rawInputs);
    const totals = calculatePurchaseTotals(
      normalizedItems,
      data.additional_charges,
      data.discount_amount
    );
    const summaryDescription =
      normalizedItems.length === 1
        ? normalizedItems[0].item_name
        : summarizePurchaseItems(normalizedItems, 190);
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
      headerUnitCost,
    };
  }

  router.get('/suppliers/:id/ledger', requireAnyPermission(['expenses.manage', 'reports.view']), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid supplier ID' }); return; }
    const db = getDb();
    const supplier = db.prepare(`SELECT * FROM suppliers WHERE id = ?`).get(id);
    if (!supplier) { res.status(404).json({ error: 'Supplier not found' }); return; }
    const rawPurchases = db.prepare(`SELECT * FROM purchases WHERE supplier_id = ? ORDER BY purchase_date DESC, id DESC`).all(id);
    const purchases = attachPurchaseItems(db, rawPurchases);
    const payments = db
      .prepare(
        `SELECT sp.*, pu.purchase_number
         FROM supplier_payments sp LEFT JOIN purchases pu ON pu.id = sp.purchase_id
         WHERE sp.supplier_id = ? ORDER BY sp.payment_date DESC, sp.id DESC`
      )
      .all(id);

    const ledger = buildSupplierLedger(
      Number(supplier.opening_balance ?? 0),
      String(supplier.created_at),
      purchases.map((p) => ({
        id: Number(p.id), purchase_number: String(p.purchase_number), purchase_date: String(p.purchase_date),
        item_description: String(p.item_description), total_amount: Number(p.total_amount), status: String(p.status),
      })),
      payments.map((p) => ({
        id: Number(p.id), payment_number: String(p.payment_number), payment_date: String(p.payment_date),
        amount: Number(p.amount), method: String(p.method), reference_no: String(p.reference_no || ''),
      }))
    );

    const totalPurchased = purchases.filter((p) => String(p.status) !== 'Cancelled').reduce((s, p) => s + Number(p.total_amount ?? 0), 0);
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
        pending_payable: calculatePendingBalance(Number(supplier.opening_balance ?? 0), totalPurchased, totalPaid),
      },
    });
  });

  router.get('/purchases', requireAnyPermission(['expenses.manage', 'reports.view']), (req: Request, res: Response) => {
    const db = getDb();
    const search = String(req.query.search || '').trim().toLowerCase();
    const paymentStatusFilter = String(req.query.payment_status || 'all').trim();
    const fromDate = String(req.query.from || '').trim();
    const toDate = String(req.query.to || '').trim();

    const conditions: string[] = [];
    const params: string[] = [];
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
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rawRows = db
      .prepare(
        `SELECT pu.*, COALESCE(NULLIF(s.company_name, ''), s.name) AS supplier_name,
                (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.purchase_id = pu.id) AS linked_payments_count
         FROM purchases pu JOIN suppliers s ON s.id = pu.supplier_id
         ${where}
         ORDER BY pu.purchase_date DESC, pu.id DESC`
      )
      .all(...params);
    const attached = attachPurchaseItems(db, rawRows)
      .map((pu) => ({
        ...pu,
        payment_status: derivePaymentStatus(
          Number(pu.total_amount ?? 0),
          Number(pu.paid_amount ?? 0),
          String(pu.status ?? '')
        ),
      }))
      .filter((pu) => matchesPaymentStatus(pu.payment_status, paymentStatusFilter));
    res.json({ purchases: attached });
  });

  router.get('/purchases/:id/payments', requireAnyPermission(['expenses.manage', 'reports.view']), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid purchase ID' }); return; }
    const db = getDb();
    const row = db
      .prepare(
        `SELECT pu.*, COALESCE(NULLIF(s.company_name, ''), s.name) AS supplier_name,
                (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.purchase_id = pu.id) AS linked_payments_count
         FROM purchases pu JOIN suppliers s ON s.id = pu.supplier_id WHERE pu.id = ?`
      )
      .get(id);
    if (!row) { res.status(404).json({ error: 'Purchase order not found' }); return; }

    const payments = db
      .prepare(
        `SELECT sp.*, pu.purchase_number
         FROM supplier_payments sp
         LEFT JOIN purchases pu ON pu.id = sp.purchase_id
         WHERE sp.purchase_id = ?
         ORDER BY sp.payment_date ASC, sp.id ASC`
      )
      .all(id)
      .map((p) => ({
        ...p,
        id: Number(p.id),
        supplier_id: Number(p.supplier_id),
        purchase_id: p.purchase_id === null || p.purchase_id === undefined ? null : Number(p.purchase_id),
        amount: roundMoney(Number(p.amount ?? 0)),
      }));

    const [purchase] = attachPurchaseItems(db, [row]);
    res.json({ purchase, payments });
  });

  router.post('/purchases', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const parsed = purchaseSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    try {
      const puId = withTransaction((tx) => {
        const sup = tx.prepare(`SELECT id, name, company_name FROM suppliers WHERE id = ?`).get(parsed.data.supplier_id);
        if (!sup) throw new Error('SUPPLIER_NOT_FOUND');

        const settings = getSettingsMap();
        const poNo = nextSequenceForTable('purchases', 'purchase_number', settings.prefix_purchase || 'PO', 4, tx);
        const resolved = resolvePurchaseWriteData(parsed.data);

        for (const item of resolved.items) {
          if (item.supplier_catalog_id) {
            const assigned = tx
              .prepare(
                `SELECT sp.id, p.name FROM supplier_catalog_links sp
                 JOIN supplier_catalog_products p ON p.id = sp.catalog_product_id
                 WHERE sp.supplier_id = ? AND sp.catalog_product_id = ? AND sp.is_active = 1`
              )
              .get(parsed.data.supplier_id, item.supplier_catalog_id);
            if (!assigned) {
              throw new Error(`PRODUCT_NOT_ASSIGNED:${item.item_name}`);
            }
          }
        }

        const total = resolved.grandTotal;
        const paid = Math.max(0, roundMoney(parsed.data.paid_amount));
        if (paid > total + 0.0001) {
          throw new Error(`PAID_EXCEEDS_TOTAL:${paid}:${total}`);
        }
        const remaining = Math.max(0, roundMoney(total - paid));

        const info = tx
          .prepare(
            `INSERT INTO purchases (
               purchase_number, supplier_id, item_description, quantity, unit_cost,
               subtotal, additional_charges, discount_amount,
               total_amount, paid_amount, remaining_amount, purchase_date, status, notes
             )
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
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
          const spyNo = nextSequenceForTable('supplier_payments', 'payment_number', settings.prefix_supplier_payment || 'SPY', 4, tx);
          tx.prepare(
            `INSERT INTO supplier_payments (payment_number, supplier_id, purchase_id, payment_date, amount, method, reference_no, notes)
             VALUES (?, ?, ?, ?, ?, ?, '', ?)`
          ).run(spyNo, parsed.data.supplier_id, newPuId, parsed.data.purchase_date, paid, parsed.data.payment_method, `Initial payment for ${poNo}`);
        }

        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            'CREATE',
            'Purchase',
            poNo,
            `Purchased ${resolved.summaryDescription} (${resolved.items.length} item(s), total ${total}, initial paid ${paid})`
          );
        }
        return newPuId;
      });
      const db = getDb();
      const row = db
        .prepare(
          `SELECT pu.*, COALESCE(NULLIF(s.company_name, ''), s.name) AS supplier_name,
                  (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.purchase_id = pu.id) AS linked_payments_count
           FROM purchases pu JOIN suppliers s ON s.id = pu.supplier_id WHERE pu.id = ?`
        )
        .get(puId);
      const [purchase] = row ? attachPurchaseItems(db, [row]) : [undefined];
      const payments = db
        .prepare(`SELECT * FROM supplier_payments WHERE purchase_id = ? ORDER BY payment_date ASC, id ASC`)
        .all(puId);
      res.status(201).json({ purchase: purchase ? { ...purchase, payments } : undefined });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'SUPPLIER_NOT_FOUND') {
        res.status(404).json({ error: 'Supplier not found' });
        return;
      }
      if (msg.startsWith('PAID_EXCEEDS_TOTAL:')) {
        const [, paidVal, totalVal] = msg.split(':');
        res.status(400).json({ error: `Initial payment (${paidVal}) cannot exceed purchase grand total (${totalVal}).` });
        return;
      }
      if (msg.startsWith('PRODUCT_NOT_ASSIGNED:')) {
        const itemName = msg.slice('PRODUCT_NOT_ASSIGNED:'.length);
        res.status(400).json({ error: `Product "${itemName}" is not assigned to the selected supplier. Assign it under Suppliers > Products first.` });
        return;
      }
      res.status(500).json({ error: 'Failed to create purchase' });
    }
  });

  router.put('/purchases/:id', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid purchase ID' }); return; }
    const parsed = purchaseUpdateSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    try {
      const updated = withTransaction((tx) => {
        const existing = tx
          .prepare(`SELECT id, purchase_number, supplier_id, total_amount, paid_amount, status FROM purchases WHERE id = ?`)
          .get(id);
        if (!existing) throw new Error('PURCHASE_NOT_FOUND');

        const sup = tx.prepare(`SELECT id, name, company_name FROM suppliers WHERE id = ?`).get(parsed.data.supplier_id);
        if (!sup) throw new Error('SUPPLIER_NOT_FOUND');

        const payStats = tx
          .prepare(`SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total_paid FROM supplier_payments WHERE purchase_id = ?`)
          .get(id);
        const linkedCount = Number(payStats?.cnt ?? 0);
        const linkedPaid = roundMoney(Number(payStats?.total_paid ?? 0));
        const effectivePaid = linkedCount > 0 ? linkedPaid : roundMoney(Number(existing.paid_amount ?? 0));

        if (linkedCount > 0 && parsed.data.supplier_id !== Number(existing.supplier_id)) {
          throw new Error('SUPPLIER_CHANGE_BLOCKED');
        }
        if (parsed.data.status === 'Cancelled' && effectivePaid > 0) {
          throw new Error('CANCEL_WITH_PAYMENTS');
        }

        const resolved = resolvePurchaseWriteData(parsed.data);

        const existingCatalogIds = new Set<number>(
          tx
            .prepare(`SELECT supplier_catalog_id FROM purchase_items WHERE purchase_id = ? AND supplier_catalog_id IS NOT NULL`)
            .all(id)
            .map((r) => Number(r.supplier_catalog_id))
        );
        const supplierChanged = parsed.data.supplier_id !== Number(existing.supplier_id);
        for (const item of resolved.items) {
          if (item.supplier_catalog_id) {
            if (!supplierChanged && existingCatalogIds.has(item.supplier_catalog_id)) continue;
            const assigned = tx
              .prepare(
                `SELECT sp.id FROM supplier_catalog_links sp
                 WHERE sp.supplier_id = ? AND sp.catalog_product_id = ? AND sp.is_active = 1`
              )
              .get(parsed.data.supplier_id, item.supplier_catalog_id);
            if (!assigned) {
              throw new Error(`PRODUCT_NOT_ASSIGNED:${item.item_name}`);
            }
          }
        }

        const total = resolved.grandTotal;
        if (parsed.data.status !== 'Cancelled' && total < effectivePaid) {
          throw new Error(`TOTAL_BELOW_PAID:${effectivePaid}`);
        }

        const remaining =
          parsed.data.status === 'Cancelled'
            ? 0
            : Math.max(0, roundMoney(total - effectivePaid));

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
            'UPDATE',
            'Purchase',
            String(existing.purchase_number),
            `Updated purchase ${resolved.summaryDescription} (${resolved.items.length} item(s), ${existing.total_amount} -> ${total})`
          );
        }

        const row = tx
          .prepare(
            `SELECT pu.*, COALESCE(NULLIF(s.company_name, ''), s.name) AS supplier_name,
                    (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.purchase_id = pu.id) AS linked_payments_count
             FROM purchases pu JOIN suppliers s ON s.id = pu.supplier_id WHERE pu.id = ?`
          )
          .get(id);
        return row ? attachPurchaseItems(tx, [row])[0] : undefined;
      });
      res.json({ purchase: updated });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'PURCHASE_NOT_FOUND') { res.status(404).json({ error: 'Purchase order not found' }); return; }
      if (msg === 'SUPPLIER_NOT_FOUND') { res.status(404).json({ error: 'Supplier not found' }); return; }
      if (msg === 'SUPPLIER_CHANGE_BLOCKED') {
        res.status(409).json({ error: 'Cannot change the supplier for this purchase because it already has linked supplier payment(s).' });
        return;
      }
      if (msg === 'CANCEL_WITH_PAYMENTS') {
        res.status(409).json({ error: 'Cannot cancel a purchase order that already has linked supplier payments.' });
        return;
      }
      if (msg.startsWith('TOTAL_BELOW_PAID:')) {
        const paidVal = msg.split(':')[1];
        res.status(409).json({ error: `Purchase total cannot be less than the already paid amount (${paidVal}).` });
        return;
      }
      if (msg.startsWith('PRODUCT_NOT_ASSIGNED:')) {
        const itemName = msg.slice('PRODUCT_NOT_ASSIGNED:'.length);
        res.status(400).json({ error: `Product "${itemName}" is not assigned to the selected supplier. Assign it under Suppliers > Products first.` });
        return;
      }
      res.status(500).json({ error: 'Failed to update purchase' });
    }
  });

  router.delete('/purchases/:id', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid purchase ID' }); return; }

    try {
      withTransaction((tx) => {
        const existing = tx
          .prepare(`SELECT id, purchase_number, item_description, total_amount, paid_amount FROM purchases WHERE id = ?`)
          .get(id);
        if (!existing) throw new Error('PURCHASE_NOT_FOUND');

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
            'DELETE',
            'Purchase',
            String(existing.purchase_number),
            `Deleted purchase ${existing.item_description} (${existing.total_amount})`
          );
        }
      });
      res.json({ deleted: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'PURCHASE_NOT_FOUND') { res.status(404).json({ error: 'Purchase order not found' }); return; }
      if (msg.startsWith('PURCHASE_HAS_PAYMENTS:')) {
        const [, poNo, cnt] = msg.split(':');
        res.status(409).json({
          error: `Cannot delete purchase ${poNo} because it has ${cnt} linked supplier payment(s). Preserve payment history to keep supplier balances accurate.`,
        });
        return;
      }
      if (msg.startsWith('PURCHASE_HAS_PAID_AMOUNT:')) {
        const [, poNo, amt] = msg.split(':');
        res.status(409).json({
          error: `Cannot delete purchase ${poNo} because it records a paid amount of ${amt}.`,
        });
        return;
      }
      res.status(500).json({ error: 'Failed to delete purchase' });
    }
  });

  router.post('/supplier-payments', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const parsed = supplierPaymentSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    try {
      const result = withTransaction((tx) => {
        const sup = tx.prepare(`SELECT id, name FROM suppliers WHERE id = ?`).get(parsed.data.supplier_id);
        if (!sup) throw new Error('SUPPLIER_NOT_FOUND');

        let linkedPurchase: { id: number; total_amount: number; paid_amount: number; status: string } | undefined;
        let linkedCountBefore = 0;
        if (parsed.data.purchase_id) {
          linkedPurchase = tx
            .prepare(`SELECT id, total_amount, paid_amount, status FROM purchases WHERE id = ? AND supplier_id = ?`)
            .get(parsed.data.purchase_id, parsed.data.supplier_id) as typeof linkedPurchase;
          if (!linkedPurchase) throw new Error('PURCHASE_NOT_FOUND');
          if (String(linkedPurchase.status) === 'Cancelled') throw new Error('PURCHASE_CANCELLED');

          linkedCountBefore = Number(
            tx.prepare(`SELECT COUNT(*) AS cnt FROM supplier_payments WHERE purchase_id = ?`).get(linkedPurchase.id)?.cnt ?? 0
          );
          const prevPaid = linkedCountBefore === 0
            ? roundMoney(Number(linkedPurchase.paid_amount ?? 0))
            : roundMoney(Number(tx.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM supplier_payments WHERE purchase_id = ?`).get(linkedPurchase.id)?.s ?? 0));
          const projectedPaid = roundMoney(prevPaid + parsed.data.amount);
          const grandTotal = roundMoney(Number(linkedPurchase.total_amount ?? 0));
          if (projectedPaid > grandTotal + 0.0001) {
            throw new Error(`PAYMENT_EXCEEDS_REMAINING:${roundMoney(Math.max(0, grandTotal - prevPaid))}`);
          }
        }

        const settings = getSettingsMap();
        const spyNo = nextSequenceForTable('supplier_payments', 'payment_number', settings.prefix_supplier_payment || 'SPY', 4, tx);

        const info = tx
          .prepare(
            `INSERT INTO supplier_payments (payment_number, supplier_id, purchase_id, payment_date, amount, method, reference_no, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(spyNo, parsed.data.supplier_id, parsed.data.purchase_id ?? null, parsed.data.payment_date, parsed.data.amount, parsed.data.method, parsed.data.reference_no, parsed.data.notes);

        let updatedPurchase: Record<string, unknown> | undefined;
        if (linkedPurchase) {
          const newPaid =
            linkedCountBefore === 0 && roundMoney(Number(linkedPurchase.paid_amount ?? 0)) > 0
              ? roundMoney(Number(linkedPurchase.paid_amount) + parsed.data.amount)
              : roundMoney(
                  Number(
                    tx.prepare(`SELECT COALESCE(SUM(amount), 0) AS total_paid FROM supplier_payments WHERE purchase_id = ?`).get(Number(linkedPurchase.id))?.total_paid ?? 0
                  )
                );
          const newRem = Math.max(0, roundMoney(Number(linkedPurchase.total_amount) - newPaid));
          tx.prepare(`UPDATE purchases SET paid_amount = ?, remaining_amount = ? WHERE id = ?`).run(newPaid, newRem, Number(linkedPurchase.id));

          const pRow = tx
            .prepare(
              `SELECT pu.*, COALESCE(NULLIF(s.company_name, ''), s.name) AS supplier_name,
                      (SELECT COUNT(*) FROM supplier_payments sp WHERE sp.purchase_id = pu.id) AS linked_payments_count
               FROM purchases pu JOIN suppliers s ON s.id = pu.supplier_id WHERE pu.id = ?`
            )
            .get(Number(linkedPurchase.id));
          if (pRow) {
            updatedPurchase = attachPurchaseItems(tx, [pRow])[0];
          }
        }
        if (req.authUser) writeAuditLog(req.authUser, 'CREATE', 'SupplierPayment', spyNo, `Paid ${parsed.data.amount} to ${sup.name}`);
        const payment = tx.prepare(`SELECT * FROM supplier_payments WHERE id = ?`).get(Number(info.lastInsertRowid));
        return { payment, purchase: updatedPurchase };
      });
      res.status(201).json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg === 'SUPPLIER_NOT_FOUND') { res.status(404).json({ error: 'Supplier not found' }); return; }
      if (msg === 'PURCHASE_NOT_FOUND') { res.status(404).json({ error: 'Selected purchase order does not belong to this supplier' }); return; }
      if (msg === 'PURCHASE_CANCELLED') { res.status(409).json({ error: 'Cannot record payment against a cancelled purchase order' }); return; }
      if (msg.startsWith('PAYMENT_EXCEEDS_REMAINING:')) {
        const remaining = msg.split(':')[1];
        res.status(400).json({ error: `Payment amount exceeds remaining balance (${remaining}).` });
        return;
      }
      res.status(500).json({ error: 'Failed to record supplier payment' });
    }
  });

  // ---------------- EMPLOYEES & SALARIES (RBAC-PROTECTED) ----------------
  router.get('/employees', (req: Request, res: Response) => {
    const perms = req.authUser?.permissions || [];
    const canSeeAllEmployees =
      req.authUser?.role_name === 'Administrator' ||
      perms.includes('employees.manage') ||
      perms.includes('attendance.manage') ||
      perms.includes('salaries.view') ||
      perms.includes('leaves.manage') ||
      perms.includes('overtime.manage');
    const db = getDb();
    const rawRows = canSeeAllEmployees
      ? (db
          .prepare(
            `SELECT e.*, (SELECT COUNT(*) FROM employee_documents d WHERE d.employee_id = e.id) AS documents_count
             FROM employees e
             ORDER BY e.id DESC`
          )
          .all() as Array<Record<string, unknown>>)
      : (db
          .prepare(
            `SELECT e.*, (SELECT COUNT(*) FROM employee_documents d WHERE d.employee_id = e.id) AS documents_count
             FROM employees e
             WHERE e.linked_user_id = ?
             ORDER BY e.id DESC`
          )
          .all(req.authUser?.id ?? -1) as Array<Record<string, unknown>>);
    const rows = rawRows.map((emp) => sanitizeEmployeeRow(emp, req.authUser, Number(emp.documents_count || 0)));
    res.json({ employees: rows });
  });

  router.get('/employees/:id/history', requireAnyPermission(['salaries.view', 'employees.manage', 'attendance.manage']), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid employee ID' }); return; }
    const db = getDb();
    const employee = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id);
    if (!employee) { res.status(404).json({ error: 'Employee not found' }); return; }

    const perms = req.authUser?.permissions || [];
    const canSeeSalary =
      req.authUser?.role_name === 'Administrator' ||
      perms.includes('salaries.view');

    const salaries = canSeeSalary
      ? db
          .prepare(`SELECT * FROM salary_payments WHERE employee_id = ? ORDER BY payment_date DESC, id DESC`)
          .all(id)
      : [];

    const reqMonth = String(req.query.month || '').trim();
    const monthKey = isValidMonthKey(reqMonth) ? reqMonth : toMonthKey();
    const { from, to } = getMonthDateBounds(monthKey);
    const employeeSchedule = getEmployeeDutySchedule(employee as EmployeeScheduleLike);
    const attendanceRecords = (db
      .prepare(
        `SELECT * FROM attendance_records
         WHERE employee_id = ? AND attendance_date BETWEEN ? AND ?
         ORDER BY attendance_date DESC`
      )
      .all(id, from, to) as Array<{
        id: number;
        employee_id: number;
        attendance_date: string;
        status: string;
        leave_type: string;
        check_in: string;
        check_out: string;
        late_minutes: number;
        early_departure_minutes: number;
        overtime_minutes: number;
        work_minutes: number;
        break_minutes: number;
        is_manual_edit: number;
        notes: string;
        marked_by: string;
      }>).map((rec) => {
        const metrics = calculateDailyAttendanceMetrics({
          checkIn: rec.check_in,
          checkOut: rec.check_out,
          schedule: employeeSchedule,
          currentStatus: rec.status,
        });
        return {
          ...rec,
          late_minutes: metrics.lateMinutes,
          early_departure_minutes: metrics.earlyDepartureMinutes,
          overtime_minutes: metrics.overtimeMinutes,
          work_minutes: metrics.workMinutes,
          break_minutes: metrics.breakMinutes,
        };
      });
    const attendanceSummary = summarizeAttendanceRecords(attendanceRecords, monthKey);
    const docsCount = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM employee_documents WHERE employee_id = ?`).get(id) as { c: number } | undefined)?.c ?? 0
    );
    const safeEmployee = sanitizeEmployeeRow(employee as Record<string, unknown>, req.authUser, docsCount);

    res.json({
      employee: safeEmployee,
      schedule: employeeSchedule,
      salaries,
      attendance_month: monthKey,
      attendance_summary: attendanceSummary,
      attendance_records: attendanceRecords,
    });
  });

  router.post('/employees', requirePermission('employees.manage'), (req: Request, res: Response) => {
    const parsed = employeeSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    try {
      const employee = withTransaction((tx) => {
        const cleanPhone = parsed.data.phone.trim();
        const dup = cleanPhone
          ? tx
              .prepare(
                `SELECT id, employee_code, full_name FROM employees
                 WHERE lower(trim(full_name)) = lower(trim(?)) AND trim(phone) = ? LIMIT 1`
              )
              .get(parsed.data.full_name, cleanPhone)
          : tx
              .prepare(
                `SELECT id, employee_code, full_name FROM employees
                 WHERE lower(trim(full_name)) = lower(trim(?)) AND lower(trim(designation)) = lower(trim(?)) AND joining_date = ? LIMIT 1`
              )
              .get(parsed.data.full_name, parsed.data.designation, parsed.data.joining_date);
        if (dup) {
          throw new Error(`DUPLICATE_EMPLOYEE:${String(dup.employee_code)}`);
        }

        const requestedCode = parsed.data.employee_code ? parsed.data.employee_code.trim() : '';
        if (requestedCode) {
          const codeDup = tx
            .prepare(`SELECT id FROM employees WHERE lower(trim(employee_code)) = lower(trim(?)) LIMIT 1`)
            .get(requestedCode);
          if (codeDup) {
            throw new Error(`DUPLICATE_CODE:${requestedCode}`);
          }
        }
        const code = requestedCode || nextSequenceForTable('employees', 'employee_code', 'EMP', 3, tx);
        const empStatus = parsed.data.employment_status ?? (parsed.data.is_active ? 'Active' : 'Inactive');
        const syncedActive = statusToIsActive(empStatus, parsed.data.is_active);

        const hasInitPolicy =
          parsed.data.custom_policy_enabled === 1 ||
          parsed.data.working_days_per_month != null ||
          parsed.data.overtime_divisor != null ||
          parsed.data.late_deduction_divisor != null ||
          parsed.data.paid_leave_deducts_salary != null ||
          parsed.data.unpaid_leave_deducts_daily != null;
        const initCustomPolicy = hasInitPolicy ? 1 : 0;

        const info = tx
          .prepare(
            `INSERT INTO employees (
               employee_code, full_name, father_name, designation, department, phone, email, cnic, date_of_birth, address,
               monthly_salary, salary_type, emergency_contact, notes, joining_date, is_active, employment_status,
               custom_schedule_enabled, shift_start_time, shift_end_time,
               break_duration_minutes, grace_period_minutes, standard_working_hours,
               custom_policy_enabled, working_days_per_month, overtime_divisor, late_deduction_divisor,
               paid_leave_deducts_salary, unpaid_leave_deducts_daily
             )
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            code, parsed.data.full_name, parsed.data.father_name ?? '', parsed.data.designation, parsed.data.department,
            parsed.data.phone, parsed.data.email ?? '', parsed.data.cnic ?? '', parsed.data.date_of_birth ?? '', parsed.data.address,
            parsed.data.monthly_salary, parsed.data.salary_type,
            parsed.data.emergency_contact, parsed.data.notes, parsed.data.joining_date, syncedActive, empStatus,
            parsed.data.custom_schedule_enabled ?? 0,
            parsed.data.shift_start_time ?? '',
            parsed.data.shift_end_time ?? '',
            parsed.data.break_duration_minutes ?? null,
            parsed.data.grace_period_minutes ?? null,
            parsed.data.standard_working_hours ?? null,
            initCustomPolicy,
            initCustomPolicy ? (parsed.data.working_days_per_month ?? null) : null,
            initCustomPolicy ? (parsed.data.overtime_divisor ?? null) : null,
            initCustomPolicy ? (parsed.data.late_deduction_divisor ?? null) : null,
            initCustomPolicy ? (parsed.data.paid_leave_deducts_salary ?? null) : null,
            initCustomPolicy ? (parsed.data.unpaid_leave_deducts_daily ?? null) : null
          );
        const newId = Number(info.lastInsertRowid);
        const adminName = req.authUser?.username || 'system';
        tx.prepare(
          `INSERT INTO employee_profile_logs (employee_id, action, changes_json, reason, edited_by)
           VALUES (?, 'PROFILE_CREATE', ?, 'Employee created', ?)`
        ).run(
          newId,
          JSON.stringify([
            { field: 'full_name', label: 'Full Name', old_value: '—', new_value: parsed.data.full_name },
            { field: 'designation', label: 'Designation', old_value: '—', new_value: parsed.data.designation },
            { field: 'employment_status', label: 'Employment Status', old_value: '—', new_value: empStatus },
          ]),
          adminName
        );
        if (req.authUser) writeAuditLog(req.authUser, 'CREATE', 'Employee', code, `Added employee ${parsed.data.full_name}`);
        return tx.prepare(`SELECT * FROM employees WHERE id = ?`).get(newId) as Record<string, unknown>;
      });
      res.status(201).json({ employee: sanitizeEmployeeRow(employee, req.authUser, 0) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.startsWith('DUPLICATE_CODE:')) {
        const dupCode = msg.split(':')[1] || '';
        res.status(409).json({ error: `Employee ID "${dupCode}" is already in use.` });
        return;
      }
      if (msg.startsWith('DUPLICATE_EMPLOYEE:')) {
        const dupCode = msg.split(':')[1] || '';
        res.status(409).json({ error: `An employee with the same details already exists (${dupCode}). Duplicate employee records are blocked.` });
        return;
      }
      res.status(500).json({ error: 'Failed to create employee.' });
    }
  });

  router.put('/employees/:id', requirePermission('employees.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid employee ID' }); return; }
    const parsed = employeeSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const db = getDb();
    const existing = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    if (!existing) { res.status(404).json({ error: 'Employee not found' }); return; }
    const nextCode = parsed.data.employee_code ? parsed.data.employee_code.trim() : String(existing.employee_code || '');
    if (nextCode.toLowerCase() !== String(existing.employee_code || '').toLowerCase()) {
      const codeDup = db
        .prepare(`SELECT id FROM employees WHERE id != ? AND lower(trim(employee_code)) = lower(trim(?)) LIMIT 1`)
        .get(id, nextCode);
      if (codeDup) {
        res.status(409).json({ error: `Employee ID "${nextCode}" is already assigned to another employee.` });
        return;
      }
    }
    const cleanPhone = parsed.data.phone.trim();
    if (cleanPhone) {
      const dup = db
        .prepare(
          `SELECT employee_code FROM employees
           WHERE id != ? AND lower(trim(full_name)) = lower(trim(?)) AND trim(phone) = ? LIMIT 1`
        )
        .get(id, parsed.data.full_name, cleanPhone);
      if (dup) {
        res.status(409).json({ error: `Another employee with the same name and phone already exists (${String(dup.employee_code)}).` });
        return;
      }
    }
    const hasSchedulePayload =
      'custom_schedule_enabled' in (req.body || {}) ||
      'shift_start_time' in (req.body || {}) ||
      'shift_end_time' in (req.body || {});
    const prevStatus = normalizeEmploymentStatus(existing.employment_status, existing.is_active);
    const nextStatus = parsed.data.employment_status
      ? parsed.data.employment_status
      : parsed.data.is_active === 0 && (prevStatus === 'Active' || prevStatus === 'On Leave')
      ? 'Inactive'
      : parsed.data.is_active === 1 && prevStatus !== 'Active' && prevStatus !== 'On Leave'
      ? 'Active'
      : prevStatus;
    const syncedActive = statusToIsActive(nextStatus, parsed.data.is_active);
    const nextFatherName = 'father_name' in (req.body || {}) ? (parsed.data.father_name ?? '') : String(existing.father_name ?? '');
    const nextEmail = 'email' in (req.body || {}) ? (parsed.data.email ?? '') : String(existing.email ?? '');
    const nextCnic = 'cnic' in (req.body || {}) ? (parsed.data.cnic ?? '') : String(existing.cnic ?? '');
    const nextDob = 'date_of_birth' in (req.body || {}) ? (parsed.data.date_of_birth ?? '') : String(existing.date_of_birth ?? '');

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
      nextCode, parsed.data.full_name, nextFatherName, parsed.data.designation, parsed.data.department, parsed.data.phone,
      nextEmail, nextCnic, nextDob, parsed.data.address,
      parsed.data.monthly_salary, parsed.data.salary_type, parsed.data.emergency_contact,
      parsed.data.notes, parsed.data.joining_date, syncedActive, nextStatus,
      hasSchedulePayload ? (parsed.data.custom_schedule_enabled ? 1 : 0) : Number(existing.custom_schedule_enabled ?? 0),
      hasSchedulePayload ? (parsed.data.shift_start_time ?? '') : String(existing.shift_start_time ?? ''),
      hasSchedulePayload ? (parsed.data.shift_end_time ?? '') : String(existing.shift_end_time ?? ''),
      hasSchedulePayload
        ? (parsed.data.break_duration_minutes ?? null)
        : (existing.break_duration_minutes !== null && existing.break_duration_minutes !== undefined ? Number(existing.break_duration_minutes) : null),
      hasSchedulePayload
        ? (parsed.data.grace_period_minutes ?? null)
        : (existing.grace_period_minutes !== null && existing.grace_period_minutes !== undefined ? Number(existing.grace_period_minutes) : null),
      hasSchedulePayload
        ? (parsed.data.standard_working_hours ?? null)
        : (existing.standard_working_hours !== null && existing.standard_working_hours !== undefined ? Number(existing.standard_working_hours) : null),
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
        notes: parsed.data.notes,
      }
    );
    if (diffs.length > 0) {
      writeEmployeeProfileLog(id, 'PROFILE_UPDATE', diffs, parsed.data.edit_reason || 'Employee updated', req.authUser?.username || 'system');
    }
    if (req.authUser) writeAuditLog(req.authUser, 'UPDATE', 'Employee', nextCode, `Updated employee ${parsed.data.full_name}`);
    const updatedEmp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id) as Record<string, unknown>;
    const docsCount = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM employee_documents WHERE employee_id = ?`).get(id) as { c: number } | undefined)?.c ?? 0
    );
    res.json({ employee: sanitizeEmployeeRow(updatedEmp, req.authUser, docsCount) });
  });

  router.put('/employees/:id/schedule', requireAnyPermission(['settings.manage', 'employees.manage', 'attendance.manage']), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid employee ID' }); return; }
    const parsed = employeeScheduleSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const db = getDb();
    const existing = db.prepare(`SELECT id, employee_code, full_name FROM employees WHERE id = ?`).get(id) as
      | { id: number; employee_code: string; full_name: string }
      | undefined;
    if (!existing) { res.status(404).json({ error: 'Employee not found' }); return; }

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
      parsed.data.custom_schedule_enabled ? parsed.data.shift_start_time : '',
      parsed.data.custom_schedule_enabled ? parsed.data.shift_end_time : '',
      parsed.data.custom_schedule_enabled ? parsed.data.break_duration_minutes : null,
      parsed.data.custom_schedule_enabled ? parsed.data.grace_period_minutes : null,
      parsed.data.custom_schedule_enabled ? parsed.data.standard_working_hours : null,
      id
    );
    if (req.authUser) {
      writeAuditLog(
        req.authUser,
        'UPDATE',
        'EmployeeSchedule',
        existing.employee_code,
        parsed.data.custom_schedule_enabled
          ? `Set custom duty schedule for ${existing.full_name} (${parsed.data.shift_start_time || 'default'} - ${parsed.data.shift_end_time || 'default'})`
          : `Reset ${existing.full_name} to default company duty schedule`
      );
    }
    const updatedEmp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(id) as Record<string, unknown>;
    res.json({ employee: sanitizeEmployeeRow(updatedEmp, req.authUser) });
  });

  // ---------------- ATTENDANCE MANAGEMENT ----------------
  const ATTENDANCE_ACCESS = ['attendance.manage', 'employees.manage', 'salaries.view'];

  function normalizeLeaveType(status: string, leaveType?: string): 'None' | 'Paid' | 'Unpaid' {
    if (status !== 'Leave') return 'None';
    return leaveType === 'Unpaid' ? 'Unpaid' : 'Paid';
  }

  function getEmployeeDutySchedule(emp: EmployeeScheduleLike | null | undefined) {
    const defaults = extractAttendanceSettings(getSettingsMap());
    return resolveEmployeeDutySchedule(emp, defaults);
  }

  function computeStoredMetrics(
    emp: EmployeeScheduleLike | null | undefined,
    status: string,
    checkIn: string,
    checkOut: string
  ) {
    const schedule = getEmployeeDutySchedule(emp);
    return calculateDailyAttendanceMetrics({
      checkIn,
      checkOut,
      schedule,
      currentStatus: status,
    });
  }

  function insertAttendanceEditLog(
    db: ReturnType<typeof getDb>,
    entry: {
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
    }
  ): void {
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

  router.get('/attendance/dashboard', requireAnyPermission(ATTENDANCE_ACCESS), (req: Request, res: Response) => {
    const rawDate = String(req.query.date || '').trim();
    const targetDate = isValidIsoDate(rawDate) ? rawDate : new Date().toISOString().slice(0, 10);
    const db = getDb();

    const activeEmpCount = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM employees WHERE is_active = 1`).get() as { c?: number } | undefined)?.c ?? 0
    );
    const grouped = db
      .prepare(
        `SELECT ar.status, ar.leave_type, COUNT(*) AS cnt
         FROM attendance_records ar
         JOIN employees e ON e.id = ar.employee_id
         WHERE ar.attendance_date = ? AND e.is_active = 1
         GROUP BY ar.status, ar.leave_type`
      )
      .all(targetDate) as Array<{ status: string; leave_type: string; cnt: number }>;

    let present = 0;
    let absent = 0;
    let halfDay = 0;
    let onLeave = 0;
    let paidLeave = 0;
    let unpaidLeave = 0;
    let holiday = 0;

    for (const row of grouped) {
      const c = Number(row.cnt || 0);
      if (row.status === 'Present') present += c;
      else if (row.status === 'Absent') absent += c;
      else if (row.status === 'Half Day') halfDay += c;
      else if (row.status === 'Leave') {
        onLeave += c;
        if (row.leave_type === 'Unpaid') unpaidLeave += c;
        else paidLeave += c;
      } else if (row.status === 'Holiday') holiday += c;
    }

    const timingAgg = db
      .prepare(
        `SELECT
           SUM(CASE WHEN ar.late_minutes > 0 THEN 1 ELSE 0 END) AS late_count,
           SUM(CASE WHEN ar.overtime_minutes > 0 THEN 1 ELSE 0 END) AS overtime_count,
           SUM(CASE WHEN trim(COALESCE(ar.check_in, '')) != '' AND trim(COALESCE(ar.check_out, '')) = '' AND ar.status IN ('Present', 'Half Day') THEN 1 ELSE 0 END) AS checked_in_now,
           SUM(CASE WHEN ar.is_manual_edit = 1 THEN 1 ELSE 0 END) AS manual_edit_count
         FROM attendance_records ar
         JOIN employees e ON e.id = ar.employee_id
         WHERE ar.attendance_date = ? AND e.is_active = 1`
      )
      .get(targetDate) as
      | { late_count?: number; overtime_count?: number; checked_in_now?: number; manual_edit_count?: number }
      | undefined;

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
      manual_edit_count: Number(timingAgg?.manual_edit_count || 0),
    });
  });

  router.get('/attendance', requireAnyPermission(ATTENDANCE_ACCESS), (req: Request, res: Response) => {
    const rawDate = String(req.query.date || '').trim();
    const targetDate = isValidIsoDate(rawDate) ? rawDate : new Date().toISOString().slice(0, 10);
    const search = String(req.query.search || '').trim().toLowerCase();
    const department = String(req.query.department || '').trim();
    const statusFilter = String(req.query.status || 'all').trim();
    const includeInactive = String(req.query.include_inactive || '0') === '1';

    const db = getDb();
    const conditions: string[] = [];
    const params: Array<string | number> = [targetDate];
    if (!includeInactive) {
      conditions.push(`(e.is_active = 1 OR ar.id IS NOT NULL)`);
    }
    if (search) {
      const like = `%${search}%`;
      conditions.push(`(lower(e.full_name) LIKE ? OR lower(e.employee_code) LIKE ? OR lower(e.designation) LIKE ? OR lower(e.department) LIKE ? OR lower(e.phone) LIKE ?)`);
      params.push(like, like, like, like, like);
    }
    if (department && department !== 'all') {
      conditions.push(`lower(e.department) = lower(?)`);
      params.push(department);
    }
    if (statusFilter && statusFilter !== 'all') {
      if (statusFilter === 'Unmarked') {
        conditions.push(`ar.id IS NULL`);
      } else if (statusFilter === 'Late') {
        conditions.push(`ar.late_minutes > 0`);
      } else if (statusFilter === 'Overtime') {
        conditions.push(`ar.overtime_minutes > 0`);
      } else {
        conditions.push(`ar.status = ?`);
        params.push(statusFilter);
      }
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const attendanceDefaults = extractAttendanceSettings(getSettingsMap());
    const rawRows = db
      .prepare(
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
      )
      .all(...params) as Array<Record<string, unknown>>;

    // Ensure legacy records always display accurate live metrics against the active duty schedule
    const rows = rawRows.map((r) => {
      if (!r.attendance_id) return r;
      const schedule = resolveEmployeeDutySchedule(r as unknown as EmployeeScheduleLike, attendanceDefaults);
      const metrics = calculateDailyAttendanceMetrics({
        checkIn: String(r.check_in || ''),
        checkOut: String(r.check_out || ''),
        schedule,
        currentStatus: String(r.status || 'Present'),
      });
      return {
        ...r,
        late_minutes: metrics.lateMinutes,
        early_departure_minutes: metrics.earlyDepartureMinutes,
        overtime_minutes: metrics.overtimeMinutes,
        work_minutes: metrics.workMinutes,
        break_minutes: metrics.breakMinutes,
      };
    });

    const departments = (
      db.prepare(`SELECT DISTINCT department FROM employees WHERE trim(department) != '' ORDER BY department ASC`).all() as Array<{ department: string }>
    ).map((d) => d.department);

    res.json({ date: targetDate, records: rows, departments, attendance_settings: attendanceDefaults });
  });

  router.post('/attendance/check-in', requireAnyPermission(['attendance.manage', 'employees.manage']), (req: Request, res: Response) => {
    const parsed = attendanceCheckInSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const db = getDb();
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(parsed.data.employee_id) as
      | (EmployeeScheduleLike & { id: number; employee_code: string; full_name: string })
      | undefined;
    if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }

    const checkInTime = parsed.data.time || getCurrentTimeHHMM();
    const actor = req.authUser?.username || 'system';
    const existing = db
      .prepare(`SELECT * FROM attendance_records WHERE employee_id = ? AND attendance_date = ?`)
      .get(parsed.data.employee_id, parsed.data.attendance_date) as
      | { id: number; check_in: string; check_out: string; status: string; notes: string }
      | undefined;

    if (existing?.check_in) {
      res.status(409).json({ error: `${emp.full_name} is already checked in on ${parsed.data.attendance_date}. Use Manual Edit to change the time.` });
      return;
    }

    const nextCheckOut = existing?.check_out || '';
    const metrics = computeStoredMetrics(emp, 'Present', checkInTime, nextCheckOut);
    const nextNotes = parsed.data.notes || existing?.notes || '';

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

    const saved = db
      .prepare(`SELECT * FROM attendance_records WHERE employee_id = ? AND attendance_date = ?`)
      .get(parsed.data.employee_id, parsed.data.attendance_date);
    if (req.authUser) {
      writeAuditLog(
        req.authUser,
        'CHECK_IN',
        'Attendance',
        `${emp.employee_code}-${parsed.data.attendance_date}`,
        `Checked in ${emp.full_name} at ${checkInTime}${metrics.lateMinutes > 0 ? ` (Late ${metrics.lateMinutes}m)` : ''}`
      );
    }
    res.json({ record: saved, metrics });
  });

  router.post('/attendance/check-out', requireAnyPermission(['attendance.manage', 'employees.manage']), (req: Request, res: Response) => {
    const parsed = attendanceCheckOutSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const db = getDb();
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(parsed.data.employee_id) as
      | (EmployeeScheduleLike & { id: number; employee_code: string; full_name: string })
      | undefined;
    if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }

    const existing = db
      .prepare(`SELECT * FROM attendance_records WHERE employee_id = ? AND attendance_date = ?`)
      .get(parsed.data.employee_id, parsed.data.attendance_date) as
      | { id: number; check_in: string; check_out: string; status: string; notes: string }
      | undefined;
    if (!existing || !existing.check_in) {
      res.status(400).json({ error: `${emp.full_name} must check in before checking out.` });
      return;
    }

    const checkOutTime = parsed.data.time || getCurrentTimeHHMM();
    const [inH, inM] = existing.check_in.split(':').map(Number);
    const [outH, outM] = checkOutTime.split(':').map(Number);
    if (outH * 60 + outM <= inH * 60 + inM) {
      res.status(400).json({ error: 'Check-out time must be later than check-in time. Use Manual Edit to adjust times.' });
      return;
    }

    const metrics = computeStoredMetrics(emp, existing.status || 'Present', existing.check_in, checkOutTime);
    const nextStatus = metrics.suggestedStatus;
    const nextNotes = parsed.data.notes !== undefined ? parsed.data.notes : existing.notes || '';
    const actor = req.authUser?.username || 'system';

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
        'CHECK_OUT',
        'Attendance',
        `${emp.employee_code}-${parsed.data.attendance_date}`,
        `Checked out ${emp.full_name} at ${checkOutTime} (Worked ${metrics.workMinutes}m${metrics.overtimeMinutes > 0 ? `, OT ${metrics.overtimeMinutes}m` : ''})`
      );
    }
    res.json({ record: updated, metrics });
  });

  router.get('/attendance/edit-logs', requireAnyPermission(ATTENDANCE_ACCESS), (req: Request, res: Response) => {
    const db = getDb();
    const empId = req.query.employee_id ? parseId(String(req.query.employee_id)) : null;
    const targetDate = String(req.query.date || '').trim();
    const attendanceId = req.query.attendance_id ? parseId(String(req.query.attendance_id)) : null;

    const conditions: string[] = [];
    const params: Array<string | number> = [];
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
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const logs = db
      .prepare(
        `SELECT l.*, e.full_name AS employee_name, e.employee_code
         FROM attendance_edit_logs l
         LEFT JOIN employees e ON e.id = l.employee_id
         ${where}
         ORDER BY l.edited_at DESC, l.id DESC
         LIMIT 100`
      )
      .all(...params);
    res.json({ logs });
  });

  router.post('/attendance', requireAnyPermission(['attendance.manage', 'employees.manage']), (req: Request, res: Response) => {
    const parsed = attendanceEntrySchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const db = getDb();
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(parsed.data.employee_id) as
      | (EmployeeScheduleLike & { id: number; employee_code: string; full_name: string })
      | undefined;
    if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }

    const leaveType = normalizeLeaveType(parsed.data.status, parsed.data.leave_type);
    const checkIn = parsed.data.status === 'Absent' || parsed.data.status === 'Leave' || parsed.data.status === 'Holiday' ? '' : parsed.data.check_in;
    const checkOut = parsed.data.status === 'Absent' || parsed.data.status === 'Leave' || parsed.data.status === 'Holiday' ? '' : parsed.data.check_out;
    const actor = req.authUser?.username || 'system';
    const existing = db
      .prepare(`SELECT * FROM attendance_records WHERE employee_id = ? AND attendance_date = ?`)
      .get(parsed.data.employee_id, parsed.data.attendance_date) as
      | { id: number; status: string; check_in: string; check_out: string; is_manual_edit: number }
      | undefined;

    const monthKeyForLock = parsed.data.attendance_date.slice(0, 7);
    const lockedSalary = db
      .prepare(`SELECT id FROM salary_payments WHERE employee_id = ? AND month_key = ? AND COALESCE(is_locked, 0) = 1 LIMIT 1`)
      .get(parsed.data.employee_id, monthKeyForLock) as { id: number } | undefined;
    if (lockedSalary) {
      res.status(409).json({ error: `Cannot modify attendance for ${monthKeyForLock} because payroll for this employee is locked. Unlock the salary record first.` });
      return;
    }

    const baseMetrics = computeStoredMetrics(emp, parsed.data.status, checkIn, checkOut);
    const metrics = {
      ...baseMetrics,
      lateMinutes:
        parsed.data.override_late_minutes !== undefined && parsed.data.override_late_minutes !== null
          ? Math.max(0, Math.round(parsed.data.override_late_minutes))
          : baseMetrics.lateMinutes,
      overtimeMinutes:
        parsed.data.override_overtime_minutes !== undefined && parsed.data.override_overtime_minutes !== null
          ? Math.max(0, Math.round(parsed.data.override_overtime_minutes))
          : baseMetrics.overtimeMinutes,
    };
    const isManualEdit =
      Boolean(parsed.data.manual_edit) ||
      parsed.data.override_late_minutes !== undefined ||
      parsed.data.override_overtime_minutes !== undefined ||
      Boolean(
        existing &&
          (existing.check_in !== checkIn || existing.check_out !== checkOut || existing.status !== parsed.data.status)
      );
    const editReason = parsed.data.edit_reason || '';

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
      isManualEdit ? actor : '',
      isManualEdit ? new Date().toISOString() : null,
      editReason,
      parsed.data.notes,
      actor
    );

    const saved = db
      .prepare(`SELECT * FROM attendance_records WHERE employee_id = ? AND attendance_date = ?`)
      .get(parsed.data.employee_id, parsed.data.attendance_date) as { id: number };

    if (isManualEdit) {
      insertAttendanceEditLog(db, {
        attendance_id: saved.id,
        employee_id: parsed.data.employee_id,
        attendance_date: parsed.data.attendance_date,
        previous_status: existing?.status || '',
        new_status: parsed.data.status,
        previous_check_in: existing?.check_in || '',
        new_check_in: checkIn,
        previous_check_out: existing?.check_out || '',
        new_check_out: checkOut,
        reason: editReason || parsed.data.notes || 'Manual attendance entry/edit',
        edited_by: actor,
      });
    }

    if (req.authUser) {
      writeAuditLog(
        req.authUser,
        isManualEdit ? 'MANUAL_EDIT' : 'UPSERT',
        'Attendance',
        `${String(emp.employee_code)}-${parsed.data.attendance_date}`,
        `Marked ${String(emp.full_name)} as ${parsed.data.status}${leaveType !== 'None' ? ` (${leaveType})` : ''} on ${parsed.data.attendance_date}${editReason ? ` — Reason: ${editReason}` : ''}`
      );
    }
    // Recalculate unlocked Draft salary record (if any) so payroll stays in sync
    let draftPayrollRecalculated = false;
    const draftSal = db
      .prepare(
        `SELECT * FROM salary_payments
         WHERE employee_id = ? AND month_key = ? AND COALESCE(is_locked, 0) = 0 AND COALESCE(approval_status, 'Draft') = 'Draft'
         LIMIT 1`
      )
      .get(parsed.data.employee_id, monthKeyForLock) as Record<string, unknown> | undefined;
    if (draftSal) {
      try {
        const empFull = emp as unknown as EmployeeScheduleLike & { id: number; salary_type: string; monthly_salary: number };
        const comp = resolveSalaryComputation(
          db,
          {
            employee_id: parsed.data.employee_id,
            month_label: String(draftSal.month_label || ''),
            month_key: monthKeyForLock,
            salary_type: (draftSal.salary_type as 'Monthly' | 'Daily' | 'Hourly' | 'Contract') || undefined,
            working_days: Number(draftSal.working_days || 30) || undefined,
            base_salary: Number(draftSal.base_salary || empFull.monthly_salary || 0),
            late_deduction: Number(draftSal.late_deduction_manual || 0) === 1 ? Number(draftSal.late_deduction || 0) : undefined,
            late_deduction_manual: Number(draftSal.late_deduction_manual || 0) === 1,
            ot_amount: Number(draftSal.ot_manual || 0) === 1 ? Number(draftSal.ot_amount || 0) : undefined,
            ot_manual: Number(draftSal.ot_manual || 0) === 1,
            leave_deduction: Number(draftSal.leave_deduction_manual || 0) === 1 ? Number(draftSal.leave_deduction || 0) : undefined,
            leave_deduction_manual: Number(draftSal.leave_deduction_manual || 0) === 1,
            other_allowances: Number(draftSal.other_allowances || 0),
            other_deductions: Number(draftSal.other_deductions || 0),
            advance_amount: Number(draftSal.advance_amount || 0),
            deductions: Number(draftSal.deductions || 0),
            bonus: Number(draftSal.bonus || 0),
            manual_adjustment: Number(draftSal.manual_adjustment || 0),
            adjustment_reason: String(draftSal.adjustment_reason || ''),
            recalculate_from_attendance: true,
            use_advanced_formula: true,
            amount: Number(draftSal.amount || 0),
            payment_date: String(draftSal.payment_date || new Date().toISOString().slice(0, 10)),
            payment_method: String(draftSal.payment_method || 'Bank Transfer'),
            notes: String(draftSal.notes || ''),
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
          comp.presentDays, comp.absentDays, comp.halfDays, comp.paidLeaveDays, comp.unpaidLeaveDays, comp.holidayDays,
          comp.lateMinutes, comp.lateDeductionRate, comp.lateDeduction,
          comp.otHours, comp.otRate, comp.otAmount,
          comp.leaveDeduction, comp.attendanceDeduction, comp.calculatedPayable,
          comp.netSalary, comp.remainingSalary, comp.status,
          comp.policySnapshotJson || String(draftSal.policy_snapshot_json || '{}'),
          Number(draftSal.id)
        );
        draftPayrollRecalculated = true;
      } catch {
        // Non-fatal
      }
    }

    res.status(200).json({ record: saved, metrics, draft_payroll_recalculated: draftPayrollRecalculated });
  });

  router.post('/attendance/bulk', requireAnyPermission(['attendance.manage', 'employees.manage']), (req: Request, res: Response) => {
    const parsed = attendanceBulkSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const actor = req.authUser?.username || 'system';
    const attendanceDefaults = extractAttendanceSettings(getSettingsMap());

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
        const skippedLockedIds: number[] = [];
        const touchedEmps: Array<EmployeeScheduleLike & { id: number; salary_type: string; monthly_salary: number }> = [];
        for (const entry of parsed.data.entries) {
          const emp = getEmp.get(entry.employee_id) as (EmployeeScheduleLike & { id: number; salary_type: string; monthly_salary: number }) | undefined;
          if (!emp) continue;
          if (lockedCheck.get(entry.employee_id, bulkMonthKey)) {
            skippedLockedIds.push(entry.employee_id);
            continue;
          }
          const leaveType = normalizeLeaveType(entry.status, entry.leave_type);
          const clearTimes = entry.status === 'Absent' || entry.status === 'Leave' || entry.status === 'Holiday';
          const ci = clearTimes ? '' : entry.check_in;
          const co = clearTimes ? '' : entry.check_out;
          const schedule = resolveEmployeeDutySchedule(emp, attendanceDefaults);
          const metrics = calculateDailyAttendanceMetrics({
            checkIn: ci,
            checkOut: co,
            schedule,
            currentStatus: entry.status,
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
        // Recalculate unlocked Draft salary records for touched employees
        const getDraft = tx.prepare(
          `SELECT * FROM salary_payments
           WHERE employee_id = ? AND month_key = ? AND COALESCE(is_locked, 0) = 0 AND COALESCE(approval_status, 'Draft') = 'Draft'
           LIMIT 1`
        );
        for (const emp of touchedEmps) {
          const draftSal = getDraft.get(emp.id, bulkMonthKey) as Record<string, unknown> | undefined;
          if (!draftSal) continue;
          try {
            const comp = resolveSalaryComputation(
              tx,
              {
                employee_id: emp.id,
                month_label: String(draftSal.month_label || ''),
                month_key: bulkMonthKey,
                salary_type: (draftSal.salary_type as 'Monthly' | 'Daily' | 'Hourly' | 'Contract') || undefined,
                working_days: Number(draftSal.working_days || 30) || undefined,
                base_salary: Number(draftSal.base_salary || emp.monthly_salary || 0),
                late_deduction: Number(draftSal.late_deduction_manual || 0) === 1 ? Number(draftSal.late_deduction || 0) : undefined,
                late_deduction_manual: Number(draftSal.late_deduction_manual || 0) === 1,
                ot_amount: Number(draftSal.ot_manual || 0) === 1 ? Number(draftSal.ot_amount || 0) : undefined,
                ot_manual: Number(draftSal.ot_manual || 0) === 1,
                leave_deduction: Number(draftSal.leave_deduction_manual || 0) === 1 ? Number(draftSal.leave_deduction || 0) : undefined,
                leave_deduction_manual: Number(draftSal.leave_deduction_manual || 0) === 1,
                other_allowances: Number(draftSal.other_allowances || 0),
                other_deductions: Number(draftSal.other_deductions || 0),
                advance_amount: Number(draftSal.advance_amount || 0),
                deductions: Number(draftSal.deductions || 0),
                bonus: Number(draftSal.bonus || 0),
                manual_adjustment: Number(draftSal.manual_adjustment || 0),
                adjustment_reason: String(draftSal.adjustment_reason || ''),
                recalculate_from_attendance: true,
                use_advanced_formula: true,
                amount: Number(draftSal.amount || 0),
                payment_date: String(draftSal.payment_date || new Date().toISOString().slice(0, 10)),
                payment_method: String(draftSal.payment_method || 'Bank Transfer'),
                notes: String(draftSal.notes || ''),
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
              comp.presentDays, comp.absentDays, comp.halfDays, comp.paidLeaveDays, comp.unpaidLeaveDays, comp.holidayDays,
              comp.lateMinutes, comp.lateDeductionRate, comp.lateDeduction,
              comp.otHours, comp.otRate, comp.otAmount,
              comp.leaveDeduction, comp.attendanceDeduction, comp.calculatedPayable,
              comp.netSalary, comp.remainingSalary, comp.status,
              comp.policySnapshotJson || String(draftSal.policy_snapshot_json || '{}'),
              Number(draftSal.id)
            );
          } catch {
            // Non-fatal
          }
        }
        if (req.authUser) {
          writeAuditLog(req.authUser, 'BULK_UPSERT', 'Attendance', parsed.data.attendance_date, `Saved attendance for ${count} employee(s) on ${parsed.data.attendance_date}${skippedLockedIds.length ? ` (skipped ${skippedLockedIds.length} locked)` : ''}`);
        }
        return { count, skippedLocked: skippedLockedIds.length };
      });
      res.json({ saved: savedCount.count, skipped_locked: savedCount.skippedLocked, date: parsed.data.attendance_date });
    } catch {
      res.status(500).json({ error: 'Failed to save bulk attendance records.' });
    }
  });

  router.put('/attendance/:id', requireAnyPermission(['attendance.manage', 'employees.manage']), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid attendance ID' }); return; }
    const parsed = attendanceUpdateSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const db = getDb();
    const existing = db.prepare(`SELECT * FROM attendance_records WHERE id = ?`).get(id) as
      | { id: number; employee_id: number; attendance_date: string; status: string; check_in: string; check_out: string }
      | undefined;
    if (!existing) { res.status(404).json({ error: 'Attendance record not found' }); return; }

    const monthKeyForLock = existing.attendance_date.slice(0, 7);
    const lockedSalary = db
      .prepare(`SELECT id FROM salary_payments WHERE employee_id = ? AND month_key = ? AND COALESCE(is_locked, 0) = 1 LIMIT 1`)
      .get(existing.employee_id, monthKeyForLock) as { id: number } | undefined;
    if (lockedSalary) {
      res.status(409).json({ error: `Cannot modify attendance for ${monthKeyForLock} because payroll for this employee is locked. Unlock the salary record first.` });
      return;
    }

    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(existing.employee_id) as EmployeeScheduleLike | undefined;
    const leaveType = normalizeLeaveType(parsed.data.status, parsed.data.leave_type);
    const clearTimes = parsed.data.status === 'Absent' || parsed.data.status === 'Leave' || parsed.data.status === 'Holiday';
    const nextCheckIn = clearTimes ? '' : parsed.data.check_in;
    const nextCheckOut = clearTimes ? '' : parsed.data.check_out;
    const baseMetrics = computeStoredMetrics(emp, parsed.data.status, nextCheckIn, nextCheckOut);
    const metrics = {
      ...baseMetrics,
      lateMinutes:
        parsed.data.override_late_minutes !== undefined && parsed.data.override_late_minutes !== null
          ? Math.max(0, Math.round(parsed.data.override_late_minutes))
          : baseMetrics.lateMinutes,
      overtimeMinutes:
        parsed.data.override_overtime_minutes !== undefined && parsed.data.override_overtime_minutes !== null
          ? Math.max(0, Math.round(parsed.data.override_overtime_minutes))
          : baseMetrics.overtimeMinutes,
    };
    const actor = req.authUser?.username || 'system';
    const editReason = parsed.data.edit_reason || '';
    const changed =
      existing.status !== parsed.data.status ||
      existing.check_in !== nextCheckIn ||
      existing.check_out !== nextCheckOut ||
      parsed.data.override_late_minutes !== undefined ||
      parsed.data.override_overtime_minutes !== undefined;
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
      new Date().toISOString(),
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
        previous_status: existing.status || '',
        new_status: parsed.data.status,
        previous_check_in: existing.check_in || '',
        new_check_in: nextCheckIn,
        previous_check_out: existing.check_out || '',
        new_check_out: nextCheckOut,
        reason: editReason || parsed.data.notes || 'Manual attendance edit',
        edited_by: actor,
      });
    }

    // Recalculate unlocked Draft salary record (if any) so payroll stays in sync without duplicates
    let draftPayrollRecalculated = false;
    const draftSal = db
      .prepare(
        `SELECT * FROM salary_payments
         WHERE employee_id = ? AND month_key = ? AND COALESCE(is_locked, 0) = 0 AND COALESCE(approval_status, 'Draft') = 'Draft'
         LIMIT 1`
      )
      .get(existing.employee_id, monthKeyForLock) as Record<string, unknown> | undefined;
    if (draftSal && emp) {
      try {
        const empFull = emp as unknown as EmployeeScheduleLike & { id: number; salary_type: string; monthly_salary: number };
        const comp = resolveSalaryComputation(
          db,
          {
            employee_id: existing.employee_id,
            month_label: String(draftSal.month_label || ''),
            month_key: monthKeyForLock,
            salary_type: (draftSal.salary_type as 'Monthly' | 'Daily' | 'Hourly' | 'Contract') || undefined,
            working_days: Number(draftSal.working_days || 30) || undefined,
            base_salary: Number(draftSal.base_salary || empFull.monthly_salary || 0),
            late_deduction: Number(draftSal.late_deduction_manual || 0) === 1 ? Number(draftSal.late_deduction || 0) : undefined,
            late_deduction_manual: Number(draftSal.late_deduction_manual || 0) === 1,
            ot_amount: Number(draftSal.ot_manual || 0) === 1 ? Number(draftSal.ot_amount || 0) : undefined,
            ot_manual: Number(draftSal.ot_manual || 0) === 1,
            leave_deduction: Number(draftSal.leave_deduction_manual || 0) === 1 ? Number(draftSal.leave_deduction || 0) : undefined,
            leave_deduction_manual: Number(draftSal.leave_deduction_manual || 0) === 1,
            other_allowances: Number(draftSal.other_allowances || 0),
            other_deductions: Number(draftSal.other_deductions || 0),
            advance_amount: Number(draftSal.advance_amount || 0),
            deductions: Number(draftSal.deductions || 0),
            bonus: Number(draftSal.bonus || 0),
            manual_adjustment: Number(draftSal.manual_adjustment || 0),
            adjustment_reason: String(draftSal.adjustment_reason || ''),
            recalculate_from_attendance: true,
            use_advanced_formula: true,
            amount: Number(draftSal.amount || 0),
            payment_date: String(draftSal.payment_date || new Date().toISOString().slice(0, 10)),
            payment_method: String(draftSal.payment_method || 'Bank Transfer'),
            notes: String(draftSal.notes || ''),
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
          comp.policySnapshotJson || String(draftSal.policy_snapshot_json || '{}'),
          Number(draftSal.id)
        );
        draftPayrollRecalculated = true;
      } catch {
        // Non-fatal: keep attendance edit successful even if draft recompute cannot run
      }
    }

    const updated = db.prepare(`SELECT * FROM attendance_records WHERE id = ?`).get(id);
    if (req.authUser) {
      writeAuditLog(
        req.authUser,
        'MANUAL_EDIT',
        'Attendance',
        String(id),
        `Updated attendance (${existing.attendance_date}) to ${parsed.data.status}${leaveType !== 'None' ? ` (${leaveType})` : ''}${nextCheckIn ? ` In:${nextCheckIn}` : ''}${nextCheckOut ? ` Out:${nextCheckOut}` : ''}${editReason ? ` — ${editReason}` : ''}${draftPayrollRecalculated ? ' [Draft payroll recalculated]' : ''}`
      );
    }
    res.json({ record: updated, metrics, draft_payroll_recalculated: draftPayrollRecalculated });
  });

  router.delete('/attendance/:id', requireAnyPermission(['attendance.manage', 'employees.manage']), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid attendance ID' }); return; }
    const db = getDb();
    const existing = db.prepare(`SELECT id, employee_id, attendance_date FROM attendance_records WHERE id = ?`).get(id) as
      | { id: number; employee_id: number; attendance_date: string }
      | undefined;
    if (!existing) { res.status(404).json({ error: 'Attendance record not found' }); return; }
    const monthKeyForLock = existing.attendance_date.slice(0, 7);
    const lockedSalary = db
      .prepare(`SELECT id FROM salary_payments WHERE employee_id = ? AND month_key = ? AND COALESCE(is_locked, 0) = 1 LIMIT 1`)
      .get(existing.employee_id, monthKeyForLock) as { id: number } | undefined;
    if (lockedSalary) {
      res.status(409).json({ error: `Cannot delete attendance for ${monthKeyForLock} because payroll for this employee is locked. Unlock the salary record first.` });
      return;
    }
    db.prepare(`DELETE FROM attendance_records WHERE id = ?`).run(id);
    if (req.authUser) {
      writeAuditLog(req.authUser, 'DELETE', 'Attendance', String(id), `Deleted attendance entry for employee #${existing.employee_id} on ${existing.attendance_date}`);
    }
    res.json({ deleted: true });
  });

  router.get('/attendance/monthly', requireAnyPermission(ATTENDANCE_ACCESS), (req: Request, res: Response) => {
    const rawMonth = String(req.query.month || '').trim();
    const monthKey = isValidMonthKey(rawMonth) ? rawMonth : toMonthKey();
    const search = String(req.query.search || '').trim().toLowerCase();
    const department = String(req.query.department || '').trim();
    const { from, to, daysInMonth } = getMonthDateBounds(monthKey);
    const db = getDb();
    const attendanceDefaults = extractAttendanceSettings(getSettingsMap());

    const empConditions: string[] = [`(e.is_active = 1 OR EXISTS (SELECT 1 FROM attendance_records ar2 WHERE ar2.employee_id = e.id AND ar2.attendance_date BETWEEN ? AND ?))`];
    const empParams: string[] = [from, to];
    if (search) {
      const like = `%${search}%`;
      empConditions.push(`(lower(e.full_name) LIKE ? OR lower(e.employee_code) LIKE ? OR lower(e.designation) LIKE ? OR lower(e.department) LIKE ?)`);
      empParams.push(like, like, like, like);
    }
    if (department && department !== 'all') {
      empConditions.push(`lower(e.department) = lower(?)`);
      empParams.push(department);
    }

    const employees = db
      .prepare(
        `SELECT e.id, e.employee_code, e.full_name, e.designation, e.department, e.salary_type, e.is_active,
                e.custom_schedule_enabled, e.shift_start_time, e.shift_end_time,
                e.break_duration_minutes, e.grace_period_minutes, e.standard_working_hours
         FROM employees e
         WHERE ${empConditions.join(' AND ')}
         ORDER BY e.is_active DESC, e.employee_code ASC, e.full_name ASC`
      )
      .all(...empParams) as unknown as Array<
        EmployeeScheduleLike & {
          id: number;
          employee_code: string;
          full_name: string;
          designation: string;
          department: string;
          salary_type: string;
          is_active: number;
        }
      >;

    const allRecords = db
      .prepare(
        `SELECT * FROM attendance_records
         WHERE attendance_date BETWEEN ? AND ?
         ORDER BY attendance_date ASC`
      )
      .all(from, to) as Array<{
        id: number;
        employee_id: number;
        attendance_date: string;
        status: string;
        leave_type: string;
        check_in: string;
        check_out: string;
        late_minutes: number;
        early_departure_minutes: number;
        overtime_minutes: number;
        work_minutes: number;
        break_minutes: number;
        is_manual_edit: number;
        notes: string;
        marked_by: string;
      }>;

    const byEmp = new Map<number, typeof allRecords>();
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
          currentStatus: rec.status,
        });
        return {
          ...rec,
          late_minutes: metrics.lateMinutes,
          early_departure_minutes: metrics.earlyDepartureMinutes,
          overtime_minutes: metrics.overtimeMinutes,
          work_minutes: metrics.workMinutes,
          break_minutes: metrics.breakMinutes,
        };
      });
      const recordsByDate: Record<string, (typeof empRecs)[number]> = {};
      for (const rec of empRecs) recordsByDate[rec.attendance_date] = rec;
      const summary = summarizeAttendanceRecords(empRecs, monthKey);
      return {
        employee: emp,
        summary,
        records_by_date: recordsByDate,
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
      totals,
    });
  });

  router.get('/attendance/employee/:id', requireAnyPermission(ATTENDANCE_ACCESS), (req: Request, res: Response) => {
    const empId = parseId(req.params.id);
    if (!empId) { res.status(400).json({ error: 'Invalid employee ID' }); return; }
    const rawMonth = String(req.query.month || '').trim();
    const monthKey = isValidMonthKey(rawMonth) ? rawMonth : toMonthKey();
    const { from, to } = getMonthDateBounds(monthKey);
    const db = getDb();

    const perms = req.authUser?.permissions || [];
    const canSeeSalary =
      req.authUser?.role_name === 'Administrator' || perms.includes('salaries.view');

    const employee = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(empId) as (EmployeeScheduleLike & Record<string, unknown>) | undefined;
    if (!employee) { res.status(404).json({ error: 'Employee not found' }); return; }

    const schedule = getEmployeeDutySchedule(employee);
    const rawRecords = db
      .prepare(
        `SELECT * FROM attendance_records
         WHERE employee_id = ? AND attendance_date BETWEEN ? AND ?
         ORDER BY attendance_date ASC`
      )
      .all(empId, from, to) as Array<{
        id: number;
        employee_id: number;
        attendance_date: string;
        status: string;
        leave_type: string;
        check_in: string;
        check_out: string;
        late_minutes: number;
        early_departure_minutes: number;
        overtime_minutes: number;
        work_minutes: number;
        break_minutes: number;
        is_manual_edit: number;
        last_edited_by: string;
        last_edited_at: string | null;
        edit_reason: string;
        notes: string;
        marked_by: string;
      }>;

    const records = rawRecords.map((rec) => {
      const metrics = calculateDailyAttendanceMetrics({
        checkIn: rec.check_in,
        checkOut: rec.check_out,
        schedule,
        currentStatus: rec.status,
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
        break_minutes: metrics.breakMinutes,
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
      records,
    });
  });

  function getEmployeeMonthlyAttendanceWithMetrics(
    db: ReturnType<typeof getDb>,
    empId: number,
    monthKey: string,
    schedule: ReturnType<typeof getEmployeeDutySchedule>
  ) {
    const { from, to } = getMonthDateBounds(monthKey);
    const records = (
      db
        .prepare(
          `SELECT id, attendance_date, status, leave_type, check_in, check_out,
                  late_minutes, early_departure_minutes, overtime_minutes, work_minutes, notes
           FROM attendance_records
           WHERE employee_id = ? AND attendance_date BETWEEN ? AND ?
           ORDER BY attendance_date ASC`
        )
        .all(empId, from, to) as Array<{
          id: number;
          attendance_date: string;
          status: string;
          leave_type: string;
          check_in: string;
          check_out: string;
          late_minutes: number;
          early_departure_minutes: number;
          overtime_minutes: number;
          work_minutes: number;
          notes: string;
        }>
    ).map((rec) => {
      const metrics = calculateDailyAttendanceMetrics({
        checkIn: rec.check_in,
        checkOut: rec.check_out,
        schedule,
        currentStatus: rec.status,
      });
      const resolvedLate = metrics.lateMinutes > 0 ? metrics.lateMinutes : Math.max(0, Number(rec.late_minutes || 0));
      const resolvedOt = metrics.overtimeMinutes > 0 ? metrics.overtimeMinutes : Math.max(0, Number(rec.overtime_minutes || 0));
      return {
        ...rec,
        late_minutes: resolvedLate,
        early_departure_minutes: metrics.earlyDepartureMinutes,
        overtime_minutes: resolvedOt,
        work_minutes: metrics.workMinutes > 0 ? metrics.workMinutes : Math.max(0, Number(rec.work_minutes || 0)),
      };
    });
    const summary = summarizeAttendanceRecords(records, monthKey);
    const lateRecords = records
      .filter((r) => Number(r.late_minutes || 0) > 0)
      .map((r) => ({
        id: r.id,
        attendance_date: r.attendance_date,
        status: r.status,
        check_in: r.check_in,
        check_out: r.check_out,
        late_minutes: r.late_minutes,
        overtime_minutes: r.overtime_minutes,
        notes: r.notes || '',
        month_key: monthKey,
      }));
    return { records, summary, lateRecords };
  }

  router.get('/attendance/salary-preview', requirePermission('salaries.view'), (req: Request, res: Response) => {
    const empId = parseId(String(req.query.employee_id || ''));
    if (!empId) { res.status(400).json({ error: 'Invalid employee ID' }); return; }
    const rawMonth = String(req.query.month || '').trim();
    const monthKey = isValidMonthKey(rawMonth) ? rawMonth : monthLabelToKey(rawMonth) || toMonthKey();
    const { daysInMonth } = getMonthDateBounds(monthKey);
    const rawWorkingDays = Number(req.query.working_days || 0);
    const workingDays = Number.isFinite(rawWorkingDays) && rawWorkingDays >= 1 && rawWorkingDays <= 31 ? Math.floor(rawWorkingDays) : daysInMonth;

    const db = getDb();
    const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(empId) as
      | (EmployeeScheduleLike & { id: number; employee_code: string; full_name: string; salary_type: string; monthly_salary: number })
      | undefined;
    if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }

    const rawBase = req.query.base_salary !== undefined ? Number(req.query.base_salary) : NaN;
    const effectiveBase = Number.isFinite(rawBase) && rawBase >= 0 ? rawBase : Number(emp.monthly_salary || 0);
    const rawOtRate = req.query.ot_rate !== undefined && req.query.ot_rate !== '' ? Number(req.query.ot_rate) : undefined;
    const rawLateRate = req.query.late_rate_per_min !== undefined && req.query.late_rate_per_min !== '' ? Number(req.query.late_rate_per_min) : undefined;

    const settingsRows = db
      .prepare(`SELECT setting_key, setting_value FROM company_settings`)
      .all() as Array<{ setting_key: string; setting_value: string }>;
    const sMap: Record<string, string> = {};
    for (const r of settingsRows) sMap[r.setting_key] = r.setting_value;
    const globals = extractGlobalPayrollSettings(sMap);
    const basePolicy = resolveEmployeePolicy(
      emp as unknown as Parameters<typeof resolveEmployeePolicy>[0],
      globals
    );
    const effectivePolicy = {
      ...basePolicy,
      workingDays: Number.isFinite(rawWorkingDays) && rawWorkingDays >= 1 && rawWorkingDays <= 31 ? Math.floor(rawWorkingDays) : basePolicy.workingDays,
      lateRatePerMinute: Number.isFinite(rawLateRate) && Number(rawLateRate) >= 0 ? Number(rawLateRate) : basePolicy.lateRatePerMinute,
    };

    const { summary, lateRecords } = getEmployeeMonthlyAttendanceWithMetrics(db, empId, monthKey, effectivePolicy);
    const otHours = Math.round(((summary.totalOvertimeMinutes || 0) / 60) * 100) / 100;
    const calc = computePolicySalary({
      salaryType: (emp.salary_type || globals.salaryDefaultType || 'Monthly') as 'Monthly' | 'Daily' | 'Hourly' | 'Contract',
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
      paidAmount: 0,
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
        netSalary: calc.netSalary,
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
        status: calc.status,
      },
    });
  });

  // ---------------- SALARIES ----------------
  router.get('/salaries', requirePermission('salaries.view'), (req: Request, res: Response) => {
    const search = String(req.query.search || '').trim().toLowerCase();
    const paymentStatusFilter = String(req.query.payment_status || req.query.status || 'all').trim();
    const fromDate = String(req.query.from || '').trim();
    const toDate = String(req.query.to || '').trim();

    const conditions: string[] = [];
    const params: string[] = [];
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
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = getDb()
      .prepare(
        `SELECT sp.*, e.employee_code, e.full_name AS employee_name, e.designation, e.department,
                e.photo_blob, e.photo_mime,
                COALESCE(NULLIF(sp.salary_type, ''), e.salary_type, 'Monthly') AS salary_type
         FROM salary_payments sp
         JOIN employees e ON e.id = sp.employee_id
         ${where}
         ORDER BY sp.payment_date DESC, sp.id DESC`
      )
      .all(...params)
      .map((s) => {
        const paid = Number(s.amount || 0);
        const remaining = Number(s.remaining_salary || 0);
        const netSalary = Number(s.net_salary || 0) > 0 || (paid === 0 && remaining === 0)
          ? Number(s.net_salary || 0)
          : Math.round((paid + remaining) * 100) / 100;
        const copy = { ...(s as Record<string, unknown>) };
        const employeePhotoDataUrl = blobToDataUrl(copy.photo_blob, copy.photo_mime);
        delete copy.photo_blob;
        delete copy.photo_mime;
        return {
          ...copy,
          employee_photo_data_url: employeePhotoDataUrl,
          net_salary: netSalary,
          payment_status: derivePaymentStatus(netSalary, paid),
        };
      })
      .filter((s) => matchesPaymentStatus(s.payment_status, paymentStatusFilter));
    res.json({ salaries: rows });
  });

  function parseSalaryAdjustmentLog(row: Record<string, unknown>) {
    let changes: Array<{ field: string; label: string; previous: string | number; next: string | number }> = [];
    try {
      const parsed = JSON.parse(String(row.changes_json || '[]'));
      if (Array.isArray(parsed)) changes = parsed;
    } catch {
      changes = [];
    }
    return { ...row, changes };
  }

  function buildSalaryDiff(
    prev: Record<string, unknown>,
    next: Record<string, unknown>
  ): Array<{ field: string; label: string; previous: string | number; next: string | number }> {
    const tracked: Array<[string, string, 'num' | 'str']> = [
      ['base_salary', 'Basic Salary', 'num'],
      ['working_days', 'Working Days', 'num'],
      ['late_minutes', 'Late Minutes', 'num'],
      ['late_deduction_rate', 'Late Rate / min', 'num'],
      ['late_deduction', 'Late Deduction', 'num'],
      ['ot_hours', 'OT Hours', 'num'],
      ['ot_rate', 'OT Rate / hr', 'num'],
      ['ot_amount', 'OT Amount', 'num'],
      ['paid_leave_days', 'Paid Leave Days', 'num'],
      ['unpaid_leave_days', 'Unpaid Leave Days', 'num'],
      ['leave_deduction', 'Leave Deduction', 'num'],
      ['absent_days', 'Absent Days', 'num'],
      ['half_days', 'Half Days', 'num'],
      ['other_allowances', 'Other Allowances', 'num'],
      ['other_deductions', 'Other Deductions', 'num'],
      ['bonus', 'Bonus', 'num'],
      ['advance_amount', 'Advance Adjusted', 'num'],
      ['deductions', 'Legacy Deductions', 'num'],
      ['manual_adjustment', 'Manual Adjustment', 'num'],
      ['net_salary', 'Net Payable Salary', 'num'],
      ['amount', 'Paid Amount', 'num'],
      ['remaining_salary', 'Remaining Salary', 'num'],
      ['payment_method', 'Payment Method', 'str'],
      ['payment_date', 'Payment Date', 'str'],
      ['status', 'Status', 'str'],
    ];
    const diffs: Array<{ field: string; label: string; previous: string | number; next: string | number }> = [];
    for (const [key, label, kind] of tracked) {
      if (kind === 'num') {
        const a = Math.round((Number(prev[key] ?? 0) || 0) * 10000) / 10000;
        const b = Math.round((Number(next[key] ?? 0) || 0) * 10000) / 10000;
        if (Math.abs(a - b) > 0.0001) {
          diffs.push({ field: key, label, previous: a, next: b });
        }
      } else {
        const a = String(prev[key] ?? '');
        const b = String(next[key] ?? '');
        if (a !== b) {
          diffs.push({ field: key, label, previous: a || '—', next: b || '—' });
        }
      }
    }
    return diffs;
  }

  router.get('/salaries/:id/details', requirePermission('salaries.view'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid salary record ID' }); return; }
    const db = getDb();
    const salary = db
      .prepare(
        `SELECT sp.*, e.employee_code, e.full_name AS employee_name, e.designation, e.department,
                COALESCE(NULLIF(sp.salary_type, ''), e.salary_type, 'Monthly') AS salary_type
         FROM salary_payments sp
         JOIN employees e ON e.id = sp.employee_id
         WHERE sp.id = ?`
      )
      .get(id) as Record<string, unknown> | undefined;
    if (!salary) { res.status(404).json({ error: 'Salary record not found' }); return; }

    const employee = db
      .prepare(`SELECT * FROM employees WHERE id = ?`)
      .get(Number(salary.employee_id)) as unknown as (EmployeeScheduleLike & { id: number }) | undefined;
    const schedule = getEmployeeDutySchedule(employee ?? null);
    const monthKey = isValidMonthKey(String(salary.month_key || ''))
      ? String(salary.month_key)
      : monthLabelToKey(String(salary.month_label || ''));

    const { summary, lateRecords } = monthKey
      ? getEmployeeMonthlyAttendanceWithMetrics(db, Number(salary.employee_id), monthKey, schedule)
      : {
          summary: summarizeAttendanceRecords([], toMonthKey()),
          lateRecords: [],
        };

    const logs = (
      db
        .prepare(
          `SELECT * FROM salary_adjustment_logs
           WHERE salary_id = ?
           ORDER BY edited_at DESC, id DESC`
        )
        .all(id) as Array<Record<string, unknown>>
    ).map(parseSalaryAdjustmentLog);

    const paid = Number(salary.amount || 0);
    const remaining = Number(salary.remaining_salary || 0);
    const netSalary =
      Number(salary.net_salary || 0) > 0 || (paid === 0 && remaining === 0)
        ? Number(salary.net_salary || 0)
        : Math.round((paid + remaining) * 100) / 100;

    const safeEmployee = employee ? sanitizeEmployeeRow(employee as unknown as Record<string, unknown>, req.authUser) : undefined;
    const empPhotoDataUrl = safeEmployee ? String(safeEmployee.photo_data_url || '') : '';
    res.json({
      salary: {
        ...salary,
        employee_photo_data_url: empPhotoDataUrl,
        net_salary: netSalary,
        payment_status: derivePaymentStatus(netSalary, paid),
      },
      employee: safeEmployee,
      adjustment_logs: logs,
      late_records: lateRecords,
      attendance_summary: summary,
    });
  });

  router.get('/employees/:id/late-history', requirePermission('salaries.view'), (req: Request, res: Response) => {
    const empId = parseId(req.params.id);
    if (!empId) { res.status(400).json({ error: 'Invalid employee ID' }); return; }
    const db = getDb();
    const employee = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(empId) as
      | (EmployeeScheduleLike & { id: number; full_name: string })
      | undefined;
    if (!employee) { res.status(404).json({ error: 'Employee not found' }); return; }

    const schedule = getEmployeeDutySchedule(employee);
    const allAttendance = db
      .prepare(
        `SELECT id, attendance_date, status, check_in, check_out, late_minutes, overtime_minutes, notes
         FROM attendance_records
         WHERE employee_id = ?
         ORDER BY attendance_date DESC`
      )
      .all(empId) as Array<{
        id: number;
        attendance_date: string;
        status: string;
        check_in: string;
        check_out: string;
        late_minutes: number;
        overtime_minutes: number;
        notes: string;
      }>;

    const lateRecords = allAttendance
      .map((rec) => {
        const metrics = calculateDailyAttendanceMetrics({
          checkIn: rec.check_in,
          checkOut: rec.check_out,
          schedule,
          currentStatus: rec.status,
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
          notes: rec.notes || '',
          month_key: rec.attendance_date.slice(0, 7),
        };
      })
      .filter((r) => r.late_minutes > 0);

    const salaryLateHistory = db
      .prepare(
        `SELECT id AS salary_id, month_label, month_key, late_minutes, late_deduction_rate,
                late_deduction, late_deduction_manual, payment_date, updated_at
         FROM salary_payments
         WHERE employee_id = ? AND (late_minutes > 0 OR late_deduction > 0 OR late_deduction_manual = 1)
         ORDER BY COALESCE(NULLIF(month_key, ''), payment_date) DESC, id DESC`
      )
      .all(empId) as Array<{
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

    const totalLateMinutes = lateRecords.reduce((s, r) => s + Number(r.late_minutes || 0), 0);
    const totalLateDeduction = Math.round(salaryLateHistory.reduce((s, r) => s + Number(r.late_deduction || 0), 0) * 100) / 100;

    res.json({
      employee,
      late_records: lateRecords,
      salary_late_history: salaryLateHistory,
      totals: {
        total_late_days: lateRecords.length,
        total_late_minutes: totalLateMinutes,
        total_late_deduction: totalLateDeduction,
      },
    });
  });

  function resolveSalaryComputation(
    db: ReturnType<typeof getDb>,
    data: Omit<z.infer<typeof salaryPaymentSchema>, 'loan_deduction'> & { loan_deduction?: number },
    emp: EmployeeScheduleLike & { id: number; salary_type: string; monthly_salary: number }
  ) {
    const resolvedMonthKey = isValidMonthKey(data.month_key || '')
      ? String(data.month_key)
      : monthLabelToKey(data.month_label);
    const salaryType = data.salary_type || emp.salary_type || 'Monthly';
    const defaultWorkingDays = resolvedMonthKey ? getDaysInMonth(resolvedMonthKey) : 30;
    const workingDays = data.working_days || defaultWorkingDays;
    const schedule = getEmployeeDutySchedule(emp);

    const hasAdvancedFields =
      data.use_advanced_formula === true ||
      data.late_minutes !== undefined ||
      data.late_deduction !== undefined ||
      data.late_deduction_rate !== undefined ||
      data.late_deduction_manual !== undefined ||
      data.ot_hours !== undefined ||
      data.ot_rate !== undefined ||
      data.ot_amount !== undefined ||
      data.ot_manual !== undefined ||
      data.leave_deduction !== undefined ||
      data.leave_deduction_manual !== undefined ||
      (data.other_allowances ?? 0) > 0 ||
      (data.other_deductions ?? 0) > 0 ||
      (data.loan_deduction ?? 0) > 0 ||
      data.paid_leave_days !== undefined ||
      data.unpaid_leave_days !== undefined;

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
      attendanceOtHours = Math.round(((summary.totalOvertimeMinutes || 0) / 60) * 100) / 100;
    }

    if (hasAdvancedFields) {
      const resolvedPresent = data.present_days !== undefined ? data.present_days : presentDays;
      const resolvedAbsent = data.absent_days !== undefined ? data.absent_days : absentDays;
      const resolvedHalf = data.half_days !== undefined ? data.half_days : halfDays;
      const resolvedPaidLeave = data.paid_leave_days !== undefined ? data.paid_leave_days : paidLeaveDays;
      const resolvedUnpaidLeave = data.unpaid_leave_days !== undefined ? data.unpaid_leave_days : unpaidLeaveDays;
      const resolvedHoliday = data.holiday_days !== undefined ? data.holiday_days : holidayDays;
      const resolvedLateMins = data.late_minutes !== undefined ? data.late_minutes : attendanceLateMinutes;
      const resolvedOtHours = data.ot_hours !== undefined ? data.ot_hours : attendanceOtHours;

      const settingsRows = db
        .prepare(`SELECT setting_key, setting_value FROM company_settings`)
        .all() as Array<{ setting_key: string; setting_value: string }>;
      const sMap: Record<string, string> = {};
      for (const r of settingsRows) sMap[r.setting_key] = r.setting_value;
      const globals = extractGlobalPayrollSettings(sMap);
      const basePolicy = resolveEmployeePolicy(
        emp as unknown as Parameters<typeof resolveEmployeePolicy>[0],
        globals
      );
      const effectivePolicy = {
        ...basePolicy,
        workingDays: data.working_days ?? basePolicy.workingDays,
        overtimeDivisor: data.overtime_divisor ?? basePolicy.overtimeDivisor,
        lateDeductionDivisor: data.late_deduction_divisor ?? basePolicy.lateDeductionDivisor,
        lateDeductionMode: (data.late_deduction_mode as typeof basePolicy.lateDeductionMode) || basePolicy.lateDeductionMode,
      };
      const resolvedLateDays = Math.max(0, Number((data as { late_days?: number }).late_days ?? (resolvedLateMins > 0 ? 1 : 0)));
      const requestedLoanDed = Math.max(0, Number(data.loan_deduction || 0));
      const activeLoanForEmp = requestedLoanDed > 0 ? getEmployeeActiveLoan(db, emp.id) : null;
      const effectiveLoanId =
        data.loan_id !== undefined && data.loan_id !== null ? data.loan_id : activeLoanForEmp?.id ?? null;
      const cappedLoanDed =
        activeLoanForEmp && (!data.loan_id || Number(data.loan_id) === Number(activeLoanForEmp.id))
          ? Math.round(Math.min(requestedLoanDed, Number(activeLoanForEmp.outstanding_balance || 0)) * 100) / 100
          : requestedLoanDed;

      const policyCalc = computePolicySalary({
        salaryType: salaryType as 'Monthly' | 'Daily' | 'Hourly' | 'Contract',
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
        lateDeductionOverride: data.late_deduction_manual ? (data.late_deduction ?? 0) : null,
        normalOtHours: resolvedOtHours,
        normalOtRateOverride: data.ot_rate !== undefined && data.ot_rate > 0 ? data.ot_rate : null,
        holidayOtHours: 0,
        otAmountOverride: data.ot_manual ? (data.ot_amount ?? 0) : null,
        leaveDeductionOverride: data.leave_deduction_manual ? (data.leave_deduction ?? 0) : null,
        bonus: data.bonus || 0,
        otherAllowances: data.other_allowances || 0,
        advanceAmount: data.advance_amount || 0,
        loanDeduction: cappedLoanDed,
        otherDeductions: data.other_deductions || 0,
        legacyDeductions: data.deductions || 0,
        manualAdjustment: data.manual_adjustment || 0,
        paidAmount: data.amount || 0,
      });

      const attendanceDeduction =
        Math.round((policyCalc.lateDeduction + policyCalc.leaveDeduction + policyCalc.absentHalfDeduction) * 100) / 100;
      const policySnapshotJson = JSON.stringify({
        ...policyCalc.policySnapshot,
        loan_deduction: policyCalc.loanDeduction,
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
        policySnapshotJson,
      };
    }

    const useAttendanceCalc =
      Boolean(resolvedMonthKey) &&
      data.recalculate_from_attendance !== false &&
      (salaryType === 'Daily' ||
        presentDays > 0 ||
        absentDays > 0 ||
        halfDays > 0 ||
        paidLeaveDays > 0 ||
        unpaidLeaveDays > 0 ||
        holidayDays > 0);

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
        paidAmount: data.amount,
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
        loanId: null as number | null,
        loanDeduction: 0,
        loanDeductionManual: 0,
        attendanceDeduction: attCalc.attendanceDeduction,
        calculatedPayable: attCalc.earnedPayable,
        manualAdjustment: data.manual_adjustment || 0,
        netSalary: attCalc.netPayable,
        remainingSalary: attCalc.remainingSalary,
        status: attCalc.status,
        policySnapshotJson: JSON.stringify({
          captured_at: new Date().toISOString(),
          salary_type: attCalc.salaryType,
          working_days: workingDays,
          salary_divisor: workingDays,
          daily_salary: attCalc.dailyRate,
        }),
      };
    }

    const legacy = calculateSalaryTotals({
      baseSalary: data.base_salary + (data.manual_adjustment || 0),
      bonus: data.bonus,
      advanceAmount: data.advance_amount,
      deductions: data.deductions,
      paidAmount: data.amount,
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
      loanId: null as number | null,
      loanDeduction: 0,
      loanDeductionManual: 0,
      attendanceDeduction: 0,
      calculatedPayable: data.base_salary,
      manualAdjustment: data.manual_adjustment || 0,
      netSalary: legacy.netPayable,
      remainingSalary: legacy.remainingSalary,
      status: legacy.status,
      policySnapshotJson: JSON.stringify({
        captured_at: new Date().toISOString(),
        salary_type: salaryType,
        working_days: workingDays,
        salary_divisor: workingDays,
      }),
    };
  }

  router.post('/salaries', requireAnyPermission(['salaries.edit', 'salaries.approve']), (req: Request, res: Response) => {
    const parsed = salaryPaymentSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const db = getDb();
    const emp = db
      .prepare(`SELECT * FROM employees WHERE id = ?`)
      .get(parsed.data.employee_id) as (EmployeeScheduleLike & { id: number; full_name: string; salary_type: string; monthly_salary: number }) | undefined;
    if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }

    const comp = resolveSalaryComputation(db, parsed.data, emp);
    const monthLabel = parsed.data.month_label || (comp.monthKey ? monthKeyToLabel(comp.monthKey) : '');
    const editor = req.authUser?.username || 'system';
    const lateDaysVal = parsed.data.late_days ?? 0;
    const lateModeVal = parsed.data.late_deduction_mode || 'per_minute';
    const normalOtHoursVal = parsed.data.normal_ot_hours ?? comp.otHours;
    const normalOtRateVal = parsed.data.normal_ot_rate ?? comp.otRate;
    const normalOtAmountVal = parsed.data.normal_ot_amount ?? comp.otAmount;
    const holidayOtHoursVal = parsed.data.holiday_ot_hours ?? 0;
    const holidayOtRateVal = parsed.data.holiday_ot_rate ?? 0;
    const holidayOtAmountVal = parsed.data.holiday_ot_amount ?? 0;

    try {
      let createdId = 0;
      db.exec('BEGIN');
      try {
        const info = db
          .prepare(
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
          )
          .run(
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
            parsed.data.adjustment_reason || '',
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
            comp.policySnapshotJson || '{}',
            parsed.data.notes
          );
        createdId = Number(info.lastInsertRowid);

        // Apply loan deduction atomically ONLY when salary payment is confirmed (Paid or amount > 0)
        if ((comp.status === 'Paid' || parsed.data.amount > 0) && comp.loanDeduction > 0) {
          const loanResult = applyLoanDeductionForConfirmedSalary(db, {
            employeeId: parsed.data.employee_id,
            salaryId: createdId,
            monthLabel,
            paymentDate: parsed.data.payment_date,
            requestedAmount: comp.loanDeduction,
            loanId: comp.loanId,
            actor: editor,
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
          { field: 'base_salary', label: 'Basic Salary', previous: 0, next: parsed.data.base_salary },
          ...(comp.otAmount > 0 ? [{ field: 'ot_amount', label: 'OT Amount', previous: 0, next: comp.otAmount }] : []),
          ...(comp.lateDeduction > 0 ? [{ field: 'late_deduction', label: 'Late Deduction', previous: 0, next: comp.lateDeduction }] : []),
          ...(comp.leaveDeduction > 0 ? [{ field: 'leave_deduction', label: 'Leave Deduction', previous: 0, next: comp.leaveDeduction }] : []),
          ...(comp.loanDeduction > 0 ? [{ field: 'loan_deduction', label: 'Loan Installment', previous: 0, next: comp.loanDeduction }] : []),
          ...(comp.otherAllowances > 0 ? [{ field: 'other_allowances', label: 'Other Allowances', previous: 0, next: comp.otherAllowances }] : []),
          ...(comp.otherDeductions > 0 ? [{ field: 'other_deductions', label: 'Other Deductions', previous: 0, next: comp.otherDeductions }] : []),
          { field: 'net_salary', label: 'Net Payable Salary', previous: 0, next: comp.netSalary },
          { field: 'amount', label: 'Paid Amount', previous: 0, next: parsed.data.amount },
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
          parsed.data.adjustment_reason || 'Initial salary generated',
          editor
        );

        db.exec('COMMIT');
      } catch (innerErr) {
        db.exec('ROLLBACK');
        throw innerErr;
      }

      const created = db
        .prepare(
          `SELECT sp.*, e.employee_code, e.full_name AS employee_name, e.designation, e.department
           FROM salary_payments sp JOIN employees e ON e.id = sp.employee_id WHERE sp.id = ?`
        )
        .get(createdId) as Record<string, unknown>;
      if (req.authUser) {
        writeAuditLog(
          req.authUser,
          'CREATE',
          'SalaryPayment',
          `${parsed.data.employee_id}-${monthLabel}`,
          `Processed ${comp.salaryType} salary for ${emp.full_name} — ${monthLabel} (Net: ${comp.netSalary}, Paid: ${parsed.data.amount}, Late: ${comp.lateDeduction}, OT: ${comp.otAmount}, LeaveDed: ${comp.leaveDeduction})`
        );
      }
      res.status(201).json({
        salary: {
          ...created,
          payment_status: derivePaymentStatus(comp.netSalary, parsed.data.amount),
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE')) {
        res.status(409).json({ error: `A salary entry already exists for this employee in ${monthLabel}. Duplicate monthly salary entries are blocked.` });
        return;
      }
      res.status(500).json({ error: 'Failed to save salary entry.' });
    }
  });

  router.put('/salaries/:id', requireAnyPermission(['salaries.edit', 'salaries.approve']), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid salary record ID' }); return; }
    const parsed = salaryPaymentSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const db = getDb();
    const existing = db.prepare(`SELECT * FROM salary_payments WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!existing) { res.status(404).json({ error: 'Salary record not found' }); return; }
    if (Number(existing.is_locked || 0) === 1) {
      res.status(409).json({ error: 'This salary record is finalized and locked. Unlock it first before making changes.' });
      return;
    }

    const emp = db
      .prepare(`SELECT * FROM employees WHERE id = ?`)
      .get(parsed.data.employee_id) as (EmployeeScheduleLike & { id: number; full_name: string; salary_type: string; monthly_salary: number }) | undefined;
    if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }

    const comp = resolveSalaryComputation(db, parsed.data, emp);
    const monthLabel = parsed.data.month_label || (comp.monthKey ? monthKeyToLabel(comp.monthKey) : String(existing.month_label || ''));
    const editor = req.authUser?.username || 'system';

    const nextSnapshot: Record<string, unknown> = {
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
      status: comp.status,
    };
    const prevNet =
      Number(existing.net_salary || 0) > 0
        ? Number(existing.net_salary || 0)
        : Math.round((Number(existing.amount || 0) + Number(existing.remaining_salary || 0)) * 100) / 100;
    const prevWithNet = { ...existing, net_salary: prevNet };
    const diffs = buildSalaryDiff(prevWithNet, nextSnapshot);

    let logAction = 'UPDATE';
    if (comp.lateDeductionManual && Number(existing.late_deduction || 0) !== comp.lateDeduction) {
      logAction = 'LATE_OVERRIDE';
    } else if (comp.otManual && Number(existing.ot_amount || 0) !== comp.otAmount) {
      logAction = 'OT_OVERRIDE';
    } else if (comp.leaveDeductionManual && Number(existing.leave_deduction || 0) !== comp.leaveDeduction) {
      logAction = 'LEAVE_OVERRIDE';
    }

    try {
      db.exec('BEGIN');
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
          parsed.data.adjustment_reason || '',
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
          comp.policySnapshotJson || '{}',
          parsed.data.notes,
          id
        );

        // Apply loan deduction atomically ONLY when salary payment is confirmed (Paid or amount > 0)
        // Unique partial index + idempotency check prevents duplicate deductions on repeated saves.
        if ((comp.status === 'Paid' || parsed.data.amount > 0) && comp.loanDeduction > 0) {
          const loanResult = applyLoanDeductionForConfirmedSalary(db, {
            employeeId: parsed.data.employee_id,
            salaryId: id,
            monthLabel,
            paymentDate: parsed.data.payment_date,
            requestedAmount: comp.loanDeduction,
            loanId: comp.loanId,
            actor: editor,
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

        if (diffs.length > 0 || (parsed.data.adjustment_reason || '').trim()) {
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
            parsed.data.adjustment_reason || 'Salary record updated',
            editor
          );
        }

        db.exec('COMMIT');
      } catch (innerErr) {
        db.exec('ROLLBACK');
        throw innerErr;
      }

      const updated = db
        .prepare(
          `SELECT sp.*, e.employee_code, e.full_name AS employee_name, e.designation, e.department
           FROM salary_payments sp JOIN employees e ON e.id = sp.employee_id WHERE sp.id = ?`
        )
        .get(id) as Record<string, unknown>;
      if (req.authUser) {
        writeAuditLog(
          req.authUser,
          'UPDATE',
          'SalaryPayment',
          String(id),
          `Adjusted salary #${id} for ${emp.full_name} (${monthLabel}) — Net: ${prevNet} -> ${comp.netSalary}, Paid: ${parsed.data.amount}, Late: ${comp.lateDeduction}, OT: ${comp.otAmount}, LeaveDed: ${comp.leaveDeduction} (${parsed.data.adjustment_reason || 'n/a'})`
        );
      }
      res.json({
        salary: {
          ...updated,
          payment_status: derivePaymentStatus(comp.netSalary, parsed.data.amount),
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE')) {
        res.status(409).json({ error: `A salary entry already exists for this employee in ${monthLabel}.` });
        return;
      }
      res.status(500).json({ error: 'Failed to update salary record.' });
    }
  });

  // ---------------- SETTINGS ----------------
  router.get('/settings', (_req: Request, res: Response) => {
    res.json({ settings: getSettingsMap() });
  });

  router.put('/settings', requirePermission('settings.manage'), (req: Request, res: Response) => {
    const parsed = settingsSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }

    const allowedKeys = new Set([
      'company_name', 'tagline', 'logo_url', 'address', 'phone', 'whatsapp', 'email',
      'ntn_number', 'invoice_footer', 'currency', 'date_format', 'prefix_customer',
      'prefix_job_order', 'prefix_invoice', 'prefix_payment', 'prefix_expense',
      'prefix_purchase', 'prefix_machine_slip', 'prefix_adjustment', 'prefix_supplier_payment',
      'theme', 'default_printer', 'db_mode', 'lan_server_port',
      'attendance_office_start', 'attendance_office_end', 'attendance_break_minutes',
      'attendance_grace_minutes', 'attendance_standard_hours',
      // Extended Employee & Payroll Global Defaults
      'salary_default_type', 'salary_working_days', 'overtime_divisor', 'late_deduction_divisor', 'leave_deduction_days', 'attendance_weekly_holidays',
      'late_deduction_enabled', 'late_deduction_mode', 'late_rate_per_minute',
      'late_rate_per_hour', 'repeated_late_count', 'repeated_late_penalty_days',
      'overtime_enabled', 'overtime_normal_multiplier', 'overtime_holiday_multiplier',
      'overtime_normal_rate_override', 'overtime_holiday_rate_override', 'overtime_require_approval',
      'leave_casual_annual_quota', 'leave_sick_annual_quota', 'leave_annual_quota',
      'leave_paid_deducts_salary', 'leave_unpaid_deducts_daily',
      'half_day_deduction_factor', 'half_day_hours_threshold',
      'bonus_default_enabled', 'bonus_default_amount', 'bonus_default_label',
      'advance_salary_enabled', 'advance_max_percent', 'advance_auto_deduct',
      'other_deduction_default_label', 'other_deduction_default_amount',
      'salary_require_approval',
    ]);

    // Validate attendance & payroll settings when provided
    const officeStartVal = parsed.data.attendance_office_start;
    const officeEndVal = parsed.data.attendance_office_end;
    if (officeStartVal !== undefined && !isValidTimeHHMM(officeStartVal)) {
      res.status(400).json({ error: 'Office Start Time must be a valid time.' });
      return;
    }
    if (officeEndVal !== undefined && !isValidTimeHHMM(officeEndVal)) {
      res.status(400).json({ error: 'Office End Time must be a valid time.' });
      return;
    }
    const numericRanges: Array<[string, number, number, string]> = [
      ['attendance_break_minutes', 0, 480, 'Break Duration'],
      ['attendance_grace_minutes', 0, 240, 'Grace Period'],
      ['attendance_standard_hours', 1, 24, 'Standard Working Hours'],
      ['salary_working_days', 1, 31, 'Salary Divisor (Monthly Working Days)'],
      ['overtime_divisor', 0, 24, 'Overtime Divisor'],
      ['late_deduction_divisor', 0.5, 24, 'Late Deduction Divisor'],
      ['leave_deduction_days', 0, 5, 'Leave Deduction Days'],
      ['late_rate_per_minute', 0, 100000, 'Late Rate per Minute'],
      ['late_rate_per_hour', 0, 500000, 'Late Rate per Hour'],
      ['repeated_late_count', 1, 31, 'Repeated Late Threshold'],
      ['repeated_late_penalty_days', 0, 10, 'Repeated Late Penalty Days'],
      ['overtime_normal_multiplier', 0, 10, 'Normal Overtime Multiplier'],
      ['overtime_holiday_multiplier', 0, 10, 'Holiday Overtime Multiplier'],
      ['overtime_normal_rate_override', 0, 500000, 'Normal OT Rate Override'],
      ['overtime_holiday_rate_override', 0, 500000, 'Holiday OT Rate Override'],
      ['leave_casual_annual_quota', 0, 365, 'Casual Leave Quota'],
      ['leave_sick_annual_quota', 0, 365, 'Sick Leave Quota'],
      ['leave_annual_quota', 0, 365, 'Annual Leave Quota'],
      ['half_day_deduction_factor', 0, 1, 'Half-Day Deduction Factor'],
      ['half_day_hours_threshold', 0.1, 1, 'Half-Day Hours Threshold'],
      ['bonus_default_amount', 0, 10000000, 'Default Bonus Amount'],
      ['advance_max_percent', 0, 100, 'Max Advance Salary %'],
      ['other_deduction_default_amount', 0, 10000000, 'Default Other Deduction'],
    ];
    for (const [key, min, max, label] of numericRanges) {
      const raw = (parsed.data as Record<string, string | undefined>)[key];
      if (raw !== undefined && raw !== '') {
        const n = Number(raw);
        if (!Number.isFinite(n) || n < min || n > max) {
          res.status(400).json({ error: `${label} must be between ${min} and ${max}.` });
          return;
        }
      }
    }
    if (
      parsed.data.salary_default_type !== undefined &&
      !['Monthly', 'Daily', 'Hourly', 'Contract'].includes(parsed.data.salary_default_type)
    ) {
      res.status(400).json({ error: 'Default Salary Type must be Monthly, Daily, Hourly, or Contract.' });
      return;
    }
    if (
      parsed.data.late_deduction_mode !== undefined &&
      !['per_minute', 'per_hour', 'repeated_late', 'none'].includes(parsed.data.late_deduction_mode)
    ) {
      res.status(400).json({ error: 'Late Deduction Mode must be per_minute, per_hour, repeated_late, or none.' });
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
        if (k === 'logo_url' && v && !/^(https?:\/\/|\/|data:image\/(png|jpeg|webp);base64,)/i.test(v)) continue;
        stmt.run(k, v);
      }
    });

    if (req.authUser) writeAuditLog(req.authUser, 'UPDATE', 'Settings', 'company_settings', 'Updated company & attendance configuration.');
    res.json({ settings: getSettingsMap() });
  });

  // ---------------- MASTER DATA (9 CONFIGURABLE TABLES) ----------------
  router.get('/master-data/:key', (req: Request, res: Response) => {
    const key = String(req.params.key || '');
    if (!MASTER_KEYS.has(key)) { res.status(400).json({ error: 'Unknown master data type' }); return; }
    const db = getDb();
    let items: Array<Record<string, unknown>> = [];
    switch (key as MasterKey) {
      case 'machines':
        items = db
          .prepare(
            `SELECT m.*, mc.name AS category_name,
                    (SELECT COUNT(*) FROM job_orders jo WHERE jo.machine_id = m.id AND jo.status NOT IN ('Delivered', 'Cancelled')) AS active_orders_count,
                    (SELECT COUNT(*) FROM job_orders jo WHERE jo.machine_id = m.id) AS total_orders_count
             FROM machines m LEFT JOIN machine_categories mc ON mc.id = m.category_id ORDER BY m.id DESC`
          )
          .all();
        break;
      case 'products': {
        const rawProducts = db
          .prepare(
            `SELECT p.*, pc.name AS category_name FROM products p LEFT JOIN product_categories pc ON pc.id = p.category_id ORDER BY p.id DESC`
          )
          .all() as Array<Record<string, unknown>>;
        items = rawProducts.map((p) => {
          let extra_fields: Array<{ label: string; value: string }> = [];
          try {
            const parsed = JSON.parse(String(p.extra_fields_json || '[]'));
            if (Array.isArray(parsed)) {
              extra_fields = parsed
                .filter((x): x is { label: string; value: string } => Boolean(x && typeof x.label === 'string'))
                .map((x) => ({ label: String(x.label), value: String(x.value ?? '') }));
            }
          } catch {
            extra_fields = [];
          }
          return { ...p, extra_fields };
        });
        break;
      }
      case 'machine_categories':
        items = db.prepare(`SELECT * FROM machine_categories ORDER BY name ASC`).all();
        break;
      case 'product_categories':
        items = db.prepare(`SELECT * FROM product_categories ORDER BY name ASC`).all();
        break;
      case 'paper_types':
        items = db.prepare(`SELECT * FROM paper_types ORDER BY name ASC`).all();
        break;
      case 'gsm_options':
        items = db.prepare(`SELECT * FROM gsm_options ORDER BY gsm_value ASC`).all();
        break;
      case 'paper_sizes':
        items = db.prepare(`SELECT * FROM paper_sizes ORDER BY name ASC`).all();
        break;
      case 'printing_colours':
        items = db.prepare(`SELECT * FROM printing_colours ORDER BY name ASC`).all();
        break;
      case 'finishing_options':
        items = db.prepare(`SELECT * FROM finishing_options ORDER BY name ASC`).all();
        break;
      case 'supplier_categories':
        items = db
          .prepare(
            `SELECT sc.*,
                    (
                      (SELECT COUNT(*) FROM suppliers s WHERE lower(trim(s.category)) = lower(trim(sc.name))) +
                      (SELECT COUNT(*) FROM supplier_catalog_products p WHERE p.category_id = sc.id)
                    ) AS usage_count
             FROM supplier_categories sc
             ORDER BY lower(sc.name) ASC`
          )
          .all();
        break;
      case 'supplier_products':
        items = db
          .prepare(
            `SELECT p.*, sc.name AS category_name,
                    (
                      (SELECT COUNT(*) FROM supplier_catalog_links l WHERE l.catalog_product_id = p.id) +
                      (SELECT COUNT(*) FROM purchase_items pi WHERE pi.supplier_catalog_id = p.id)
                    ) AS usage_count
             FROM supplier_catalog_products p
             LEFT JOIN supplier_categories sc ON sc.id = p.category_id
             ORDER BY p.id DESC`
          )
          .all();
        break;
      case 'units':
        items = db
          .prepare(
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
          )
          .all();
        break;
    }
    res.json({ items });
  });

  router.post('/master-data/:key', requirePermission('settings.manage'), (req: Request, res: Response) => {
    const key = String(req.params.key || '');
    if (!MASTER_KEYS.has(key)) { res.status(400).json({ error: 'Unknown master data type' }); return; }
    const parsed = masterDataItemSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const d = parsed.data;
    const db = getDb();

    try {
      let info: { lastInsertRowid: number | bigint };
      switch (key as MasterKey) {
        case 'machines':
          info = db
            .prepare(`INSERT INTO machines (code, name, category_id, model, capacity, status, assigned_operator, notes, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(d.code || `MCH-${Date.now().toString().slice(-4)}`, d.name, d.category_id ?? null, d.model || '', d.capacity || '', d.status || 'Operational', d.assigned_operator || '', d.notes || '', d.is_active ?? 1);
          break;
        case 'products':
          info = db
            .prepare(`INSERT INTO products (code, name, category_id, unit, base_rate, default_paper_type, default_gsm, default_paper_size, default_colour, default_finishing, default_printing_sides, description, extra_fields_json, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(d.code || `PRD-${Date.now().toString().slice(-4)}`, d.name, d.category_id ?? null, d.unit || 'pcs', d.base_rate ?? 0, d.default_paper_type || '', d.default_gsm || '', d.default_paper_size || '', d.default_colour || '', d.default_finishing || '', d.default_printing_sides || '', d.description || '', JSON.stringify(d.extra_fields || []), d.is_active ?? 1);
          break;
        case 'machine_categories':
          info = db.prepare(`INSERT INTO machine_categories (name, description, is_active) VALUES (?, ?, ?)`).run(d.name, d.description || '', d.is_active ?? 1);
          break;
        case 'product_categories':
          info = db.prepare(`INSERT INTO product_categories (name, description, is_active) VALUES (?, ?, ?)`).run(d.name, d.description || '', d.is_active ?? 1);
          break;
        case 'paper_types':
          info = db.prepare(`INSERT INTO paper_types (name, description, is_active) VALUES (?, ?, ?)`).run(d.name, d.description || '', d.is_active ?? 1);
          break;
        case 'gsm_options':
          info = db.prepare(`INSERT INTO gsm_options (name, gsm_value, description, is_active) VALUES (?, ?, ?, ?)`).run(d.name, d.gsm_value ?? (parseInt(d.name, 10) || 100), d.description || '', d.is_active ?? 1);
          break;
        case 'paper_sizes':
          info = db.prepare(`INSERT INTO paper_sizes (name, dimensions, description, is_active) VALUES (?, ?, ?, ?)`).run(d.name, d.dimensions || '', d.description || '', d.is_active ?? 1);
          break;
        case 'printing_colours':
          info = db.prepare(`INSERT INTO printing_colours (name, description, is_active) VALUES (?, ?, ?)`).run(d.name, d.description || '', d.is_active ?? 1);
          break;
        case 'finishing_options':
          info = db.prepare(`INSERT INTO finishing_options (name, base_rate, description, is_active) VALUES (?, ?, ?, ?)`).run(d.name, d.base_rate ?? 0, d.description || '', d.is_active ?? 1);
          break;
        case 'supplier_categories':
          info = db
            .prepare(`INSERT INTO supplier_categories (name, description, is_active) VALUES (?, ?, ?)`)
            .run(d.name.trim(), d.description || '', d.is_active ?? 1);
          break;
        case 'supplier_products': {
          const nextCode = d.code?.trim()
            ? d.code.trim()
            : nextSupplierProductCode();
          info = db
            .prepare(`INSERT INTO supplier_catalog_products (code, name, category_id, unit, base_rate, description, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)`)
            .run(nextCode, d.name.trim(), d.category_id ?? null, d.unit?.trim() || 'Pcs', d.base_rate ?? 0, d.description || '', d.is_active ?? 1);
          break;
        }
        case 'units':
          if (d.name.trim().length > 30) {
            res.status(400).json({ error: 'Unit name must be 30 characters or fewer.' });
            return;
          }
          info = db.prepare(`INSERT INTO units (name, description, is_active) VALUES (?, ?, ?)`).run(d.name.trim(), d.description || '', d.is_active ?? 1);
          break;
      }

      if (req.authUser) writeAuditLog(req.authUser, 'CREATE', key, String(info.lastInsertRowid), `Added ${d.name}`);
      res.status(201).json({ id: Number(info.lastInsertRowid) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE')) { res.status(409).json({ error: 'An entry with this name or code already exists.' }); return; }
      res.status(500).json({ error: 'Failed to save master data entry.' });
    }
  });

  router.put('/master-data/:key/:id', requirePermission('settings.manage'), (req: Request, res: Response) => {
    const key = String(req.params.key || '');
    const id = parseId(req.params.id);
    if (!MASTER_KEYS.has(key) || !id) { res.status(400).json({ error: 'Invalid master data update request' }); return; }
    const parsed = masterDataItemSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const d = parsed.data;

    try {
      const result = withTransaction((tx): { status: number; error?: string } => {
        const selectMap: Record<MasterKey, string> = {
          machine_categories: 'SELECT * FROM machine_categories WHERE id = ?',
          machines: 'SELECT * FROM machines WHERE id = ?',
          product_categories: 'SELECT * FROM product_categories WHERE id = ?',
          products: 'SELECT * FROM products WHERE id = ?',
          supplier_categories: 'SELECT * FROM supplier_categories WHERE id = ?',
          supplier_products: 'SELECT * FROM supplier_catalog_products WHERE id = ?',
          paper_types: 'SELECT * FROM paper_types WHERE id = ?',
          gsm_options: 'SELECT * FROM gsm_options WHERE id = ?',
          paper_sizes: 'SELECT * FROM paper_sizes WHERE id = ?',
          printing_colours: 'SELECT * FROM printing_colours WHERE id = ?',
          finishing_options: 'SELECT * FROM finishing_options WHERE id = ?',
          units: 'SELECT * FROM units WHERE id = ?',
        };
        const existing = tx.prepare(selectMap[key as MasterKey]).get(id) as Record<string, unknown> | undefined;
        if (!existing) {
          return { status: 404, error: 'Record not found.' };
        }
        const oldName = String(existing.name ?? '').trim();
        const newName = d.name.trim();
        const isActive = d.is_active ?? Number(existing.is_active ?? 1);
        const nameChanged = oldName.length > 0 && oldName !== newName;

        switch (key as MasterKey) {
          case 'machines': {
            const nextCode = d.code !== undefined && d.code.trim() !== '' ? d.code.trim() : String(existing.code ?? '');
            const nextCategoryId = d.category_id !== undefined ? d.category_id : (existing.category_id as number | null ?? null);
            const nextModel = d.model !== undefined ? d.model : String(existing.model ?? '');
            const nextCapacity = d.capacity !== undefined ? d.capacity : String(existing.capacity ?? '');
            const nextStatus = d.status !== undefined && d.status.trim() !== '' ? d.status : String(existing.status ?? 'Operational');
            const nextOperator = d.assigned_operator !== undefined ? d.assigned_operator : String(existing.assigned_operator ?? '');
            const nextNotes = d.notes !== undefined ? d.notes : String(existing.notes ?? '');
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
          case 'products': {
            const nextCode = d.code !== undefined && d.code.trim() !== '' ? d.code.trim() : String(existing.code ?? '');
            const nextCategoryId = d.category_id !== undefined ? d.category_id : (existing.category_id as number | null ?? null);
            const nextUnit = d.unit !== undefined && d.unit.trim() !== '' ? d.unit.trim() : String(existing.unit ?? 'pcs');
            const nextRate = d.base_rate !== undefined ? d.base_rate : Number(existing.base_rate ?? 0);
            const nextPaperType = d.default_paper_type !== undefined ? d.default_paper_type : String(existing.default_paper_type ?? '');
            const nextGsm = d.default_gsm !== undefined ? d.default_gsm : String(existing.default_gsm ?? '');
            const nextPaperSize = d.default_paper_size !== undefined ? d.default_paper_size : String(existing.default_paper_size ?? '');
            const nextColour = d.default_colour !== undefined ? d.default_colour : String(existing.default_colour ?? '');
            const nextFinishing = d.default_finishing !== undefined ? d.default_finishing : String(existing.default_finishing ?? '');
            const nextSides = d.default_printing_sides !== undefined ? d.default_printing_sides : String(existing.default_printing_sides ?? '');
            const nextDesc = d.description !== undefined ? d.description : String(existing.description ?? '');
            const nextExtraJson = d.extra_fields !== undefined ? JSON.stringify(d.extra_fields) : String(existing.extra_fields_json ?? '[]');
            tx.prepare(
              `UPDATE products
               SET code = ?, name = ?, category_id = ?, unit = ?, base_rate = ?,
                   default_paper_type = ?, default_gsm = ?, default_paper_size = ?,
                   default_colour = ?, default_finishing = ?, default_printing_sides = ?,
                   description = ?, extra_fields_json = ?, is_active = ?
               WHERE id = ?`
            ).run(
              nextCode, newName, nextCategoryId, nextUnit, nextRate,
              nextPaperType, nextGsm, nextPaperSize,
              nextColour, nextFinishing, nextSides,
              nextDesc, nextExtraJson, isActive, id
            );
            break;
          }
          case 'machine_categories':
            tx.prepare(`UPDATE machine_categories SET name = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName, d.description !== undefined ? d.description : String(existing.description ?? ''), isActive, id
            );
            break;
          case 'product_categories':
            tx.prepare(`UPDATE product_categories SET name = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName, d.description !== undefined ? d.description : String(existing.description ?? ''), isActive, id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE job_orders SET product_category = ? WHERE lower(trim(product_category)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET product_category = ? WHERE lower(trim(product_category)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case 'paper_types':
            tx.prepare(`UPDATE paper_types SET name = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName, d.description !== undefined ? d.description : String(existing.description ?? ''), isActive, id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE products SET default_paper_type = ? WHERE lower(trim(default_paper_type)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_orders SET paper_type = ? WHERE lower(trim(paper_type)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET paper_type = ? WHERE lower(trim(paper_type)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case 'gsm_options':
            tx.prepare(`UPDATE gsm_options SET name = ?, gsm_value = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName,
              d.gsm_value ?? Number(existing.gsm_value ?? 100),
              d.description !== undefined ? d.description : String(existing.description ?? ''),
              isActive,
              id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE products SET default_gsm = ? WHERE lower(trim(default_gsm)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_orders SET gsm = ? WHERE lower(trim(gsm)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET gsm = ? WHERE lower(trim(gsm)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case 'paper_sizes':
            tx.prepare(`UPDATE paper_sizes SET name = ?, dimensions = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName,
              d.dimensions !== undefined ? d.dimensions : String(existing.dimensions ?? ''),
              d.description !== undefined ? d.description : String(existing.description ?? ''),
              isActive,
              id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE products SET default_paper_size = ? WHERE lower(trim(default_paper_size)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_orders SET paper_size = ? WHERE lower(trim(paper_size)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET paper_size = ? WHERE lower(trim(paper_size)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case 'printing_colours':
            tx.prepare(`UPDATE printing_colours SET name = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName, d.description !== undefined ? d.description : String(existing.description ?? ''), isActive, id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE products SET default_colour = ? WHERE lower(trim(default_colour)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_orders SET colour = ? WHERE lower(trim(colour)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET printing_colours = ? WHERE lower(trim(printing_colours)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case 'finishing_options':
            tx.prepare(`UPDATE finishing_options SET name = ?, base_rate = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName,
              d.base_rate ?? Number(existing.base_rate ?? 0),
              d.description !== undefined ? d.description : String(existing.description ?? ''),
              isActive,
              id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE products SET default_finishing = ? WHERE lower(trim(default_finishing)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_orders SET finishing = ? WHERE lower(trim(finishing)) = lower(trim(?))`).run(newName, oldName);
              tx.prepare(`UPDATE job_order_items SET finishing = ? WHERE lower(trim(finishing)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case 'supplier_categories':
            tx.prepare(`UPDATE supplier_categories SET name = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName, d.description !== undefined ? d.description : String(existing.description ?? ''), isActive, id
            );
            if (nameChanged) {
              tx.prepare(`UPDATE suppliers SET category = ? WHERE lower(trim(category)) = lower(trim(?))`).run(newName, oldName);
            }
            break;
          case 'supplier_products': {
            const nextCode = d.code !== undefined && d.code.trim() !== '' ? d.code.trim() : String(existing.code ?? '');
            const nextCatId = d.category_id !== undefined ? d.category_id : (existing.category_id as number | null ?? null);
            const nextUnit = d.unit !== undefined && d.unit.trim() !== '' ? d.unit.trim() : String(existing.unit ?? 'Pcs');
            const nextRate = d.base_rate !== undefined ? d.base_rate : Number(existing.base_rate ?? 0);
            const nextDesc = d.description !== undefined ? d.description : String(existing.description ?? '');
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
          case 'units':
            if (newName.length > 30) {
              return { status: 400, error: 'Unit name must be 30 characters or fewer.' };
            }
            tx.prepare(`UPDATE units SET name = ?, description = ?, is_active = ? WHERE id = ?`).run(
              newName,
              d.description !== undefined ? d.description : String(existing.description ?? ''),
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
      if (req.authUser) writeAuditLog(req.authUser, 'UPDATE', key, id, `Updated ${d.name}`);
      res.json({ ok: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE')) { res.status(409).json({ error: 'Another record already uses that name or code.' }); return; }
      res.status(500).json({ error: 'Failed to update entry.' });
    }
  });

  // Fetch a single product and its saved dynamic specifications by ID
  router.get('/products/:id', (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid product ID.' }); return; }
    const db = getDb();
    const row = db
      .prepare(
        `SELECT p.*, pc.name AS category_name
         FROM products p
         LEFT JOIN product_categories pc ON pc.id = p.category_id
         WHERE p.id = ?`
      )
      .get(id) as Record<string, unknown> | undefined;
    if (!row) { res.status(404).json({ error: 'Product not found.' }); return; }

    let extra_fields: Array<{ label: string; value: string }> = [];
    try {
      const parsed = JSON.parse(String(row.extra_fields_json || '[]'));
      if (Array.isArray(parsed)) {
        extra_fields = parsed
          .filter((x): x is { label: string; value: string } => Boolean(x && typeof x.label === 'string'))
          .map((x) => ({ label: String(x.label), value: String(x.value ?? '') }));
      }
    } catch {
      extra_fields = [];
    }

    res.json({ product: { ...row, extra_fields } });
  });

  // Check how many non-cancelled invoices reference a catalog product
  router.get(
    '/products/:id/invoice-usage',
    requireAnyPermission(['invoices.manage', 'settings.manage']),
    (req: Request, res: Response) => {
      const id = parseId(req.params.id);
      if (!id) { res.status(400).json({ error: 'Invalid product ID.' }); return; }
      const db = getDb();
      const product = db.prepare(`SELECT id, name, code FROM products WHERE id = ?`).get(id);
      if (!product) { res.status(404).json({ error: 'Product not found.' }); return; }

      const stats = db
        .prepare(
          `SELECT COUNT(DISTINCT ii.invoice_id) AS invoice_count, COUNT(ii.id) AS item_count
           FROM invoice_items ii
           JOIN invoices i ON i.id = ii.invoice_id
           WHERE ii.product_id = ? AND i.status != 'Cancelled'`
        )
        .get(id) as { invoice_count?: number; item_count?: number } | undefined;

      res.json({
        product_id: id,
        invoice_count: Number(stats?.invoice_count ?? 0),
        item_count: Number(stats?.item_count ?? 0),
      });
    }
  );

  // Update an existing catalog product and propagate changes to all non-cancelled previous invoices containing it
  router.put(
    '/products/:id/propagate',
    requireAnyPermission(['invoices.manage', 'settings.manage']),
    (req: Request, res: Response) => {
      const id = parseId(req.params.id);
      if (!id) { res.status(400).json({ error: 'Invalid product ID.' }); return; }

      const parsed = productPropagateUpdateSchema.safeParse(req.body);
      if (!parsed.success) { handleZodError(res, parsed.error); return; }
      const d = parsed.data;

      try {
        const result = withTransaction((tx) => {
          const existing = tx.prepare(`SELECT * FROM products WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
          if (!existing) {
            throw new Error('PRODUCT_NOT_FOUND');
          }

          const nextCategoryId =
            d.category_id !== undefined ? d.category_id : ((existing.category_id as number | null) ?? null);
          if (nextCategoryId !== null) {
            const catExists = tx.prepare(`SELECT id FROM product_categories WHERE id = ?`).get(nextCategoryId);
            if (!catExists) {
              throw new Error('INVALID_CATEGORY');
            }
          }

          const nextUnit = d.unit.trim() || String(existing.unit ?? 'pcs');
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

          // Fetch all line items for this product across non-cancelled invoices
          const affectedItems = tx
            .prepare(
              `SELECT ii.id, ii.invoice_id, ii.quantity
               FROM invoice_items ii
               JOIN invoices i ON i.id = ii.invoice_id
               WHERE ii.product_id = ? AND i.status != 'Cancelled'`
            )
            .all(id) as Array<{ id: number; invoice_id: number; quantity: number }>;

          const updateItemStmt = tx.prepare(
            `UPDATE invoice_items
             SET product_name = ?,
                 description = CASE WHEN COALESCE(spec_fields_json, '[]') = '[]' THEN ? ELSE description END,
                 unit = ?, unit_rate = ?, line_total = ?
             WHERE id = ?`
          );

          const affectedInvoiceIds = new Set<number>();
          for (const item of affectedItems) {
            const lineTotal = calculateJobOrderTotal(Number(item.quantity) || 0, nextRate);
            updateItemStmt.run(d.name, d.description, nextUnit, nextRate, lineTotal, Number(item.id));
            affectedInvoiceIds.add(Number(item.invoice_id));
          }

          // Recalculate totals, paid_amount, status, and linked job order balances for every affected invoice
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
            const inv = getInvStmt.get(invoiceId) as
              | {
                  id: number;
                  job_order_id: number | null;
                  tax_amount: number;
                  discount_amount: number;
                  paid_amount: number;
                  status: string;
                }
              | undefined;
            if (!inv || inv.status === 'Cancelled') continue;

            const subRow = getSubtotalStmt.get(invoiceId) as { subtotal?: number } | undefined;
            const nextSubtotal = Math.round(Number(subRow?.subtotal ?? 0) * 100) / 100;
            const nextTotal = Math.max(
              0,
              Math.round((nextSubtotal + Number(inv.tax_amount ?? 0) - Number(inv.discount_amount ?? 0)) * 100) / 100
            );
            updateInvTotalsStmt.run(nextSubtotal, nextTotal, invoiceId);

            const joId = inv.job_order_id ? Number(inv.job_order_id) : null;
            const payRow = getPayCountStmt.get(invoiceId, joId, joId) as { cnt?: number } | undefined;
            if (Number(payRow?.cnt ?? 0) > 0) {
              recomputeInvoiceAndJobOrder(tx, invoiceId, joId);
            } else {
              const nextStatus = deriveInvoiceStatus(nextTotal, Number(inv.paid_amount ?? 0));
              updateInvStatusStmt.run(nextStatus, invoiceId);
            }
          }

          const refreshedProduct = tx
            .prepare(
              `SELECT p.*, pc.name AS category_name
               FROM products p
               LEFT JOIN product_categories pc ON pc.id = p.category_id
               WHERE p.id = ?`
            )
            .get(id);

          if (req.authUser) {
            writeAuditLog(
              req.authUser,
              'UPDATE',
              'Product',
              id,
              `Updated ${d.code} (${d.name}) rate ${existing.base_rate} → ${nextRate} and propagated to ${affectedInvoiceIds.size} invoice(s) (${affectedItems.length} item(s))`
            );
          }

          return {
            product: refreshedProduct,
            updated_invoices_count: affectedInvoiceIds.size,
            updated_items_count: affectedItems.length,
          };
        });

        res.json(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg === 'PRODUCT_NOT_FOUND') { res.status(404).json({ error: 'Product not found.' }); return; }
        if (msg === 'INVALID_CATEGORY') { res.status(400).json({ error: 'Selected product category does not exist.' }); return; }
        if (msg.includes('UNIQUE')) { res.status(409).json({ error: 'Another product already uses that SKU / code.' }); return; }
        res.status(500).json({ error: 'Failed to update product and previous invoices.' });
      }
    }
  );

  router.delete('/master-data/:key/:id', requirePermission('settings.manage'), (req: Request, res: Response) => {
    const key = String(req.params.key || '');
    const id = parseId(req.params.id);
    if (!MASTER_KEYS.has(key) || !id) { res.status(400).json({ error: 'Invalid master data delete request' }); return; }

    try {
      const result = withTransaction((tx): { status: number; error?: string; label?: string } => {
        const selectMap: Record<MasterKey, string> = {
          machine_categories: 'SELECT * FROM machine_categories WHERE id = ?',
          machines: 'SELECT * FROM machines WHERE id = ?',
          product_categories: 'SELECT * FROM product_categories WHERE id = ?',
          products: 'SELECT * FROM products WHERE id = ?',
          supplier_categories: 'SELECT * FROM supplier_categories WHERE id = ?',
          supplier_products: 'SELECT * FROM supplier_catalog_products WHERE id = ?',
          paper_types: 'SELECT * FROM paper_types WHERE id = ?',
          gsm_options: 'SELECT * FROM gsm_options WHERE id = ?',
          paper_sizes: 'SELECT * FROM paper_sizes WHERE id = ?',
          printing_colours: 'SELECT * FROM printing_colours WHERE id = ?',
          finishing_options: 'SELECT * FROM finishing_options WHERE id = ?',
          units: 'SELECT * FROM units WHERE id = ?',
        };
        const existing = tx.prepare(selectMap[key as MasterKey]).get(id) as Record<string, unknown> | undefined;
        if (!existing) {
          return { status: 404, error: 'Record not found.' };
        }
        const name = String(existing.name ?? '').trim();

        const reasons: string[] = [];
        switch (key as MasterKey) {
          case 'machine_categories': {
            const linkedMachines = Number(tx.prepare(`SELECT COUNT(*) AS c FROM machines WHERE category_id = ?`).get(id)?.c ?? 0);
            if (linkedMachines > 0) reasons.push(`${linkedMachines} machine(s)`);
            break;
          }
          case 'machines': {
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
          case 'product_categories': {
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE category_id = ?`).get(id)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(product_category)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(product_category)) = lower(trim(?))`).get(name)?.c ?? 0);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            break;
          }
          case 'products': {
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE product_id = ?`).get(id)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE product_id = ?`).get(id)?.c ?? 0);
            const linkedInvItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM invoice_items WHERE product_id = ?`).get(id)?.c ?? 0);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            if (linkedInvItems > 0) reasons.push(`${linkedInvItems} invoice item(s)`);
            break;
          }
          case 'paper_types': {
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE lower(trim(default_paper_type)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(paper_type)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(paper_type)) = lower(trim(?))`).get(name)?.c ?? 0);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            break;
          }
          case 'gsm_options': {
            const gsmVal = String(existing.gsm_value ?? '').trim();
            const candidates = Array.from(new Set([name.toLowerCase(), gsmVal.toLowerCase(), `${gsmVal}gsm`.toLowerCase(), `${gsmVal} gsm`.toLowerCase()].filter(Boolean)));
            const ph = candidates.map(() => '?').join(',');
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE lower(trim(default_gsm)) IN (${ph})`).get(...candidates)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(gsm)) IN (${ph})`).get(...candidates)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(gsm)) IN (${ph})`).get(...candidates)?.c ?? 0);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            break;
          }
          case 'paper_sizes': {
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE lower(trim(default_paper_size)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(paper_size)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(paper_size)) = lower(trim(?))`).get(name)?.c ?? 0);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            break;
          }
          case 'printing_colours': {
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE lower(trim(default_colour)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(colour)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(printing_colours)) = lower(trim(?))`).get(name)?.c ?? 0);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            break;
          }
          case 'finishing_options': {
            const linkedProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM products WHERE lower(trim(default_finishing)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedOrders = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE lower(trim(finishing)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedItems = Number(tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE lower(trim(finishing)) = lower(trim(?))`).get(name)?.c ?? 0);
            if (linkedProducts > 0) reasons.push(`${linkedProducts} product(s)`);
            if (linkedOrders > 0) reasons.push(`${linkedOrders} job order(s)`);
            if (linkedItems > 0) reasons.push(`${linkedItems} job order item(s)`);
            break;
          }
          case 'supplier_categories': {
            const linkedSuppliers = Number(tx.prepare(`SELECT COUNT(*) AS c FROM suppliers WHERE lower(trim(category)) = lower(trim(?))`).get(name)?.c ?? 0);
            const linkedSupProducts = Number(tx.prepare(`SELECT COUNT(*) AS c FROM supplier_catalog_products WHERE category_id = ?`).get(id)?.c ?? 0);
            if (linkedSuppliers > 0) reasons.push(`${linkedSuppliers} supplier(s)`);
            if (linkedSupProducts > 0) reasons.push(`${linkedSupProducts} supplier product(s)`);
            break;
          }
          case 'supplier_products': {
            const linkedSuppliers = Number(tx.prepare(`SELECT COUNT(*) AS c FROM supplier_catalog_links WHERE catalog_product_id = ?`).get(id)?.c ?? 0);
            const linkedPurchases = Number(tx.prepare(`SELECT COUNT(*) AS c FROM purchase_items WHERE supplier_catalog_id = ?`).get(id)?.c ?? 0);
            if (linkedSuppliers > 0) reasons.push(`${linkedSuppliers} supplier assignment(s)`);
            if (linkedPurchases > 0) reasons.push(`${linkedPurchases} purchase item(s)`);
            break;
          }
          case 'units': {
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
            error: `Cannot delete "${name}" because it is currently used by ${reasons.join(', ')}. Reassign or mark it as Inactive instead.`,
          };
        }

        const stmtMap: Record<MasterKey, string> = {
          machine_categories: 'DELETE FROM machine_categories WHERE id = ?',
          machines: 'DELETE FROM machines WHERE id = ?',
          product_categories: 'DELETE FROM product_categories WHERE id = ?',
          products: 'DELETE FROM products WHERE id = ?',
          supplier_categories: 'DELETE FROM supplier_categories WHERE id = ?',
          supplier_products: 'DELETE FROM supplier_catalog_products WHERE id = ?',
          paper_types: 'DELETE FROM paper_types WHERE id = ?',
          gsm_options: 'DELETE FROM gsm_options WHERE id = ?',
          paper_sizes: 'DELETE FROM paper_sizes WHERE id = ?',
          printing_colours: 'DELETE FROM printing_colours WHERE id = ?',
          finishing_options: 'DELETE FROM finishing_options WHERE id = ?',
          units: 'DELETE FROM units WHERE id = ?',
        };
        const info = tx.prepare(stmtMap[key as MasterKey]).run(id);
        if (info.changes === 0) {
          return { status: 404, error: 'Record not found.' };
        }
        return { status: 200, label: name };
      });

      if (result.error) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      if (req.authUser) writeAuditLog(req.authUser, 'DELETE', key, id, `Removed ${result.label || `entry #${id}`}`);
      res.json({ ok: true });
    } catch {
      res.status(409).json({ error: 'This item is referenced by existing records and cannot be deleted.' });
    }
  });

  // ---------------- USERS, ROLES & PERMISSIONS ----------------
  router.get('/roles', requirePermission('users.manage'), (_req: Request, res: Response) => {
    const db = getDb();
    const roles = db.prepare(`SELECT id, name, description, is_system FROM roles ORDER BY id ASC`).all();
    const permissions = db.prepare(`SELECT id, code, module, label FROM permissions ORDER BY module ASC, code ASC`).all();
    const links = db.prepare(`SELECT role_id, permission_id FROM role_permissions`).all();

    const permCodeById = new Map<number, string>();
    for (const p of permissions) permCodeById.set(Number(p.id), String(p.code));

    const permsByRole = new Map<number, string[]>();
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
      permissions,
    });
  });

  router.get('/users', requirePermission('users.manage'), (_req: Request, res: Response) => {
    const rows = getDb()
      .prepare(
        `SELECT u.id, u.username, u.full_name, u.email, u.role_id, r.name AS role_name,
                u.is_active, u.last_login_at, u.created_at
         FROM users u JOIN roles r ON r.id = u.role_id ORDER BY u.id ASC`
      )
      .all();
    res.json({ users: rows });
  });

  router.post('/users', requirePermission('users.manage'), (req: Request, res: Response) => {
    const parsed = createUserSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const db = getDb();
    const roleExists = db.prepare(`SELECT id FROM roles WHERE id = ?`).get(parsed.data.role_id);
    if (!roleExists) { res.status(400).json({ error: 'Selected role does not exist.' }); return; }
    const { hash, salt } = hashPassword(parsed.data.password);
    try {
      const info = db
        .prepare(
          `INSERT INTO users (username, full_name, email, password_hash, password_salt, role_id, is_active)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(parsed.data.username.toLowerCase(), parsed.data.full_name, parsed.data.email, hash, salt, parsed.data.role_id, parsed.data.is_active);
      const user = loadUserWithPermissions(Number(info.lastInsertRowid));
      if (req.authUser) writeAuditLog(req.authUser, 'CREATE', 'User', parsed.data.username, `Created user account ${parsed.data.full_name}`);
      res.status(201).json({ user });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE')) { res.status(409).json({ error: 'Username already exists.' }); return; }
      res.status(500).json({ error: 'Failed to create user.' });
    }
  });

  router.put('/users/:id', requirePermission('users.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid user ID' }); return; }
    const parsed = updateUserSchema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const db = getDb();
    const existing = db
      .prepare(
        `SELECT u.id, u.username, u.role_id, u.is_active, r.name AS role_name
         FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`
      )
      .get(id) as { id: number; username: string; role_id: number; is_active: number; role_name: string } | undefined;
    if (!existing) { res.status(404).json({ error: 'User not found' }); return; }

    const targetRole = db.prepare(`SELECT id, name FROM roles WHERE id = ?`).get(parsed.data.role_id) as { id: number; name: string } | undefined;
    if (!targetRole) { res.status(400).json({ error: 'Selected role does not exist.' }); return; }

    if (req.authUser && id === req.authUser.id && parsed.data.is_active === 0) {
      res.status(409).json({ error: 'You cannot deactivate your own active account.' });
      return;
    }

    if (existing.role_name === 'Administrator' && existing.is_active === 1 && (parsed.data.is_active === 0 || targetRole.name !== 'Administrator')) {
      const adminCount = Number(
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM users u JOIN roles r ON r.id = u.role_id
             WHERE r.name = 'Administrator' AND u.is_active = 1`
          )
          .get()?.c ?? 0
      );
      if (adminCount <= 1) {
        res.status(409).json({ error: 'Cannot deactivate or demote the last active Administrator account.' });
        return;
      }
    }

    if (parsed.data.new_password) {
      const { hash, salt } = hashPassword(parsed.data.new_password);
      db.prepare(`UPDATE users SET full_name = ?, email = ?, role_id = ?, is_active = ?, password_hash = ?, password_salt = ?, updated_at = datetime('now') WHERE id = ?`).run(
        parsed.data.full_name, parsed.data.email, parsed.data.role_id, parsed.data.is_active, hash, salt, id
      );
      revokeUserSessions(id);
    } else {
      db.prepare(`UPDATE users SET full_name = ?, email = ?, role_id = ?, is_active = ?, updated_at = datetime('now') WHERE id = ?`).run(
        parsed.data.full_name, parsed.data.email, parsed.data.role_id, parsed.data.is_active, id
      );
      if (parsed.data.is_active === 0) {
        revokeUserSessions(id);
      }
    }
    const user = loadUserWithPermissions(id);
    if (req.authUser) writeAuditLog(req.authUser, 'UPDATE', 'User', String(existing.username), `Updated user account ${parsed.data.full_name}`);
    res.json({ user });
  });

  router.delete('/users/:id', requirePermission('users.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid user ID' }); return; }

    if (req.authUser && id === req.authUser.id) {
      res.status(409).json({ error: 'You cannot delete your own logged-in account.' });
      return;
    }

    const result = withTransaction((tx): { status: number; error?: string; deleted?: { id: number; username: string; full_name: string } } => {
      const existing = tx
        .prepare(
          `SELECT u.id, u.username, u.full_name, u.is_active, r.name AS role_name
           FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`
        )
        .get(id) as { id: number; username: string; full_name: string; is_active: number; role_name: string } | undefined;
      if (!existing) {
        return { status: 404, error: 'User not found.' };
      }

      if (existing.role_name === 'Administrator') {
        const totalAdminCount = Number(
          tx
            .prepare(
              `SELECT COUNT(*) AS c FROM users u JOIN roles r ON r.id = u.role_id
               WHERE r.name = 'Administrator'`
            )
            .get()?.c ?? 0
        );
        if (totalAdminCount <= 1) {
          return { status: 409, error: 'Cannot delete the last remaining Administrator account.' };
        }
        if (existing.is_active === 1) {
          const activeAdminCount = Number(
            tx
              .prepare(
                `SELECT COUNT(*) AS c FROM users u JOIN roles r ON r.id = u.role_id
                 WHERE r.name = 'Administrator' AND u.is_active = 1`
              )
              .get()?.c ?? 0
          );
          if (activeAdminCount <= 1) {
            return { status: 409, error: 'Cannot delete the last active Administrator account.' };
          }
        }
      }

      tx.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(id);
      tx.prepare(`DELETE FROM users WHERE id = ?`).run(id);
      return {
        status: 200,
        deleted: { id: existing.id, username: existing.username, full_name: existing.full_name },
      };
    });

    if (result.error || !result.deleted) {
      res.status(result.status).json({ error: result.error || 'Failed to delete user.' });
      return;
    }

    if (req.authUser) {
      writeAuditLog(
        req.authUser,
        'DELETE',
        'User',
        result.deleted.username,
        `Deleted user account ${result.deleted.full_name}`
      );
    }
    res.json({ ok: true, deletedId: result.deleted.id });
  });

  router.post('/roles', requirePermission('users.manage'), (req: Request, res: Response) => {
    const schema = z.object({
      name: z.string().trim().min(2).max(60),
      description: z.string().trim().max(300).default(''),
      permissions: z.array(z.string()).default([]),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    try {
      const created = withTransaction((tx) => {
        const info = tx
          .prepare(`INSERT INTO roles (name, description, is_system) VALUES (?, ?, 0)`)
          .run(parsed.data.name, parsed.data.description);
        const roleId = Number(info.lastInsertRowid);
        const permStmt = tx.prepare(`SELECT id FROM permissions WHERE code = ?`);
        const linkStmt = tx.prepare(`INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)`);
        for (const code of parsed.data.permissions) {
          const p = permStmt.get(code) as { id?: number } | undefined;
          if (p?.id) linkStmt.run(roleId, Number(p.id));
        }
        return roleId;
      });
      if (req.authUser) writeAuditLog(req.authUser, 'CREATE', 'Role', parsed.data.name, `Created custom role with ${parsed.data.permissions.length} permissions`);
      res.status(201).json({ id: created, name: parsed.data.name });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE')) { res.status(409).json({ error: 'A role with this name already exists.' }); return; }
      res.status(500).json({ error: 'Failed to create custom role.' });
    }
  });

  router.put('/roles/:id', requirePermission('users.manage'), (req: Request, res: Response) => {
    const id = parseId(req.params.id);
    if (!id) { res.status(400).json({ error: 'Invalid role ID' }); return; }
    const schema = z.object({
      description: z.string().trim().max(300).optional(),
      permissions: z.array(z.string()),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const db = getDb();
    const role = db.prepare(`SELECT id, name FROM roles WHERE id = ?`).get(id) as { id: number; name: string } | undefined;
    if (!role) { res.status(404).json({ error: 'Role not found' }); return; }
    if (role.name === 'Administrator') {
      res.status(400).json({ error: 'Administrator role permissions cannot be restricted.' });
      return;
    }
    withTransaction((tx) => {
      if (typeof parsed.data.description === 'string') {
        tx.prepare(`UPDATE roles SET description = ? WHERE id = ?`).run(parsed.data.description, id);
      }
      tx.prepare(`DELETE FROM role_permissions WHERE role_id = ?`).run(id);
      const permStmt = tx.prepare(`SELECT id FROM permissions WHERE code = ?`);
      const linkStmt = tx.prepare(`INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)`);
      for (const code of parsed.data.permissions) {
        const p = permStmt.get(code) as { id?: number } | undefined;
        if (p?.id) linkStmt.run(id, Number(p.id));
      }
    });
    if (req.authUser) writeAuditLog(req.authUser, 'UPDATE', 'Role', role.name, `Updated role permissions (${parsed.data.permissions.length} assigned)`);
    res.json({ ok: true });
  });

  // ---------------- DOCUMENT SEQUENCES & LAN DIAGNOSTICS ----------------
  router.get('/sequences', requirePermission('settings.manage'), (_req: Request, res: Response) => {
    const db = getDb();
    syncDocumentSequences(db);
    const sequences = db.prepare(`SELECT * FROM document_sequences ORDER BY seq_key ASC`).all();
    res.json({ sequences });
  });

  router.put('/sequences/:key', requirePermission('settings.manage'), (req: Request, res: Response) => {
    const seqKey = String(req.params.key || '').trim();
    const schema = z.object({
      prefix: z.string().trim().min(1).max(12).regex(/^[A-Za-z0-9]+$/, 'Prefix must be letters or numbers only'),
      padding: z.coerce.number().int().min(3).max(8),
      separator: z.enum(['-', '/', '']),
      include_year: z.coerce.number().int().min(0).max(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) { handleZodError(res, parsed.error); return; }
    const db = getDb();
    const existing = db.prepare(`SELECT seq_key FROM document_sequences WHERE seq_key = ?`).get(seqKey);
    if (!existing) { res.status(404).json({ error: 'Sequence key not found' }); return; }

    db.prepare(
      `UPDATE document_sequences
       SET prefix = ?, padding = ?, separator = ?, include_year = ?, updated_at = datetime('now')
       WHERE seq_key = ?`
    ).run(parsed.data.prefix.toUpperCase(), parsed.data.padding, parsed.data.separator, parsed.data.include_year, seqKey);

    const settingKeyMap: Record<string, string> = {
      customer: 'prefix_customer',
      job_order: 'prefix_job_order',
      invoice: 'prefix_invoice',
      machine_slip: 'prefix_machine_slip',
      payment: 'prefix_payment',
      expense: 'prefix_expense',
      purchase: 'prefix_purchase',
      adjustment: 'prefix_adjustment',
      supplier_payment: 'prefix_supplier_payment',
      employee: 'prefix_employee',
    };
    if (settingKeyMap[seqKey]) {
      db.prepare(
        `INSERT INTO company_settings (setting_key, setting_value, updated_at) VALUES (?, ?, datetime('now'))
         ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')`
      ).run(settingKeyMap[seqKey], parsed.data.prefix.toUpperCase());
    }
    if (req.authUser) writeAuditLog(req.authUser, 'UPDATE', 'Sequence', seqKey, `Updated numbering format: ${parsed.data.prefix.toUpperCase()}${parsed.data.separator}${parsed.data.include_year ? 'YYYY' + parsed.data.separator : ''}${'0'.repeat(parsed.data.padding)}`);
    res.json({ sequence: db.prepare(`SELECT * FROM document_sequences WHERE seq_key = ?`).get(seqKey) });
  });

  router.get('/system/lan-info', requirePermission('settings.manage'), (_req: Request, res: Response) => {
    const port = Number(process.env.PORT || 3000);
    res.json({
      app_version: APP_VERSION,
      port,
      hostname: os.hostname(),
      platform: os.platform(),
      lan_urls: getLanUrls(port),
      local_url: `http://localhost:${port}`,
      db_path: DB_PATH,
      db_size_bytes: getDbFileSize(),
      integrity: verifyLiveDatabaseIntegrity(),
    });
  });

  // ---------------- ADVANCED ANALYTICS & REPORTS (12 Reports) ----------------
  router.get('/reports/analytics', requirePermission('reports.view'), (req: Request, res: Response) => {
    const db = getDb();
    const preset = String(req.query.preset || 'this_month');
    const now = new Date();
    const iso = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

    let from = '';
    let to = iso(now);
    let periodLabel = 'This Month';

    if (preset === 'today') {
      from = iso(now);
      to = iso(now);
      periodLabel = 'Today';
    } else if (preset === 'yesterday') {
      const y = new Date(now.getTime() - 86400000);
      from = iso(y);
      to = iso(y);
      periodLabel = 'Yesterday';
    } else if (preset === 'this_week') {
      const dow = now.getDay();
      const diff = dow === 0 ? 6 : dow - 1;
      const start = new Date(now.getTime() - diff * 86400000);
      from = iso(start);
      to = iso(now);
      periodLabel = 'This Week';
    } else if (preset === 'this_month') {
      from = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
      to = iso(now);
      periodLabel = 'This Month';
    } else if (preset === 'last_month') {
      const firstLast = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const endLast = new Date(now.getFullYear(), now.getMonth(), 0);
      from = iso(firstLast);
      to = iso(endLast);
      periodLabel = 'Last Month';
    } else if (preset === 'this_year') {
      from = `${now.getFullYear()}-01-01`;
      to = iso(now);
      periodLabel = 'This Year';
    } else if (preset === 'custom') {
      const qf = String(req.query.from || '');
      const qt = String(req.query.to || '');
      if (/^\d{4}-\d{2}-\d{2}$/.test(qf)) from = qf;
      if (/^\d{4}-\d{2}-\d{2}$/.test(qt)) to = qt;
      periodLabel = from && to ? `${from} to ${to}` : 'All Time';
    } else {
      from = '2000-01-01';
      to = '2099-12-31';
      periodLabel = 'All Time';
    }

    const df = from || '2000-01-01';
    const dt = to || '2099-12-31';

    // 1. Total Sales (invoiced, accrual basis — excludes Cancelled)
    const totalSales = Number(
      db.prepare(`SELECT COALESCE(SUM(total_amount), 0) AS s FROM invoices WHERE status NOT IN ('Cancelled','Void') AND invoice_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );
    const invoiceCount = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM invoices WHERE status NOT IN ('Cancelled','Void') AND invoice_date BETWEEN ? AND ?`).get(df, dt)?.c ?? 0
    );

    // 2. Total Payments Received (cash basis — unpaid invoices never counted)
    const totalPayments = Number(
      db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE payment_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );
    const paymentCount = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM payments WHERE payment_date BETWEEN ? AND ?`).get(df, dt)?.c ?? 0
    );

    // 3. Outstanding Receivables (authoritative global net receivables)
    const recvTotals = getCustomerBalanceTotals(db);

    // 4. Total Operating Expenses
    const totalExpenses = Number(
      db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM expenses WHERE expense_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );

    // 11. Supplier Purchases (non-cancelled purchases in period)
    const totalPurchases = Number(
      db.prepare(`SELECT COALESCE(SUM(total_amount), 0) AS s FROM purchases WHERE status != 'Cancelled' AND purchase_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );
    const supplierPaidInPeriod = Number(
      db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM supplier_payments WHERE payment_date BETWEEN ? AND ?`).get(df, dt)?.s ?? 0
    );

    // 10. Employee Salaries & Loans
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

    // 5. Net Profit (Accrual: Sales - Purchases - Operating Expenses; Cash Flow disclosed separately!)
    const netProfit = totalSales - totalPurchases - totalExpenses;
    const netCashFlow =
      totalPayments + totalLoanRepaidCashIn - totalExpenses - supplierPaidInPeriod - totalLoanIssuedCashOut;

    // 6. Customer-wise Sales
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

    // 7. Product-wise Sales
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

    // 8. Machine-wise Orders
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

    // 9. Job Order Status distribution
    const jobStatusBreakdown = db.prepare(`
      SELECT status, COUNT(*) AS count, COALESCE(SUM(total_amount), 0) AS value
      FROM job_orders
      WHERE order_date BETWEEN ? AND ?
      GROUP BY status
      ORDER BY count DESC
    `).all(df, dt);

    // 10. Employee Salary breakdown
    const salaryBreakdown = db.prepare(`
      SELECT e.employee_code, e.full_name, e.designation, sp.month_label,
             sp.base_salary, sp.bonus, sp.advance_amount, sp.loan_deduction, sp.deductions,
             sp.amount AS paid_amount, sp.remaining_salary, sp.payment_date, sp.status
      FROM salary_payments sp
      JOIN employees e ON e.id = sp.employee_id
      WHERE sp.payment_date BETWEEN ? AND ?
      ORDER BY sp.payment_date DESC
    `).all(df, dt);

    // 11. Supplier Purchases breakdown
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

    // 12. Payment Methods breakdown
    const paymentMethods = db.prepare(`
      SELECT method, COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total
      FROM payments
      WHERE payment_date BETWEEN ? AND ?
      GROUP BY method
      ORDER BY total DESC
    `).all(df, dt);

    // Pending Payments (Authoritative calculation from central payments table; zero double-counting)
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
    `).all() as Array<{
      id: number;
      customer_id: number;
      invoice_number: string;
      invoice_date: string;
      due_date: string;
      total_amount: number;
      payment_count: number;
      paid_amount: number;
      customer_code: string;
      customer_name: string;
      customer_company: string;
      customer_mobile: string;
    }>;

    const pendingInvoices = rawPendingInvoices
      .map((row) => {
        const totalAmount = Math.round(Number(row.total_amount ?? 0) * 100) / 100;
        const paidAmount = Math.round(Math.max(0, Number(row.paid_amount ?? 0)) * 100) / 100;
        const balance = Math.round((totalAmount - paidAmount) * 100) / 100;
        const dueDate = String(row.due_date || '');
        const isOverdue = Boolean(/^\d{4}-\d{2}-\d{2}$/.test(dueDate) && dueDate < todayIso && balance > 0.009);
        let daysOverdue = 0;
        if (isOverdue) {
          const [y, m, d] = dueDate.split('-').map(Number);
          daysOverdue = Math.max(1, Math.round((todayMs - Date.UTC(y, m - 1, d)) / 86400000));
        }
        return {
          id: Number(row.id),
          customer_id: Number(row.customer_id),
          invoice_number: String(row.invoice_number),
          invoice_date: String(row.invoice_date || ''),
          due_date: dueDate,
          total_amount: totalAmount,
          paid_amount: paidAmount,
          balance,
          status: paidAmount <= 0.009 ? ('Unpaid' as const) : ('Partially Paid' as const),
          payment_count: Number(row.payment_count ?? 0),
          is_overdue: isOverdue,
          days_overdue: daysOverdue,
          customer_code: String(row.customer_code || ''),
          customer_name: String(row.customer_name || ''),
          customer_company: String(row.customer_company || ''),
          customer_mobile: String(row.customer_mobile || ''),
        };
      })
      .filter((row) => row.balance > 0.009);

    // Expenses by category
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

    // Trend series (daily for short periods, monthly otherwise)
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
      accounting_note:
        'Sales are recognized on an accrual basis from issued non-cancelled invoices (unpaid invoices are NOT counted as cash received). Net Profit = Invoiced Sales − Supplier Purchases − Operating Expenses. Salaries paid are shown separately and tracked within operating expenses where booked; Net Cash Flow = Cash Received − Operating Expenses − Supplier Payments.',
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
        net_cash_flow: netCashFlow,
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
      daily_sales: dailySales,
    });
  });

  // ---------------- AUDIT LOGS (admin/users.manage protected) ----------------
  router.get('/audit-logs', requirePermission('users.manage'), (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const db = getDb();
    if (q) {
      const like = `%${q}%`;
      const logs = db
        .prepare(
          `SELECT * FROM audit_logs
           WHERE lower(username) LIKE ? OR lower(action) LIKE ? OR lower(entity_type) LIKE ? OR lower(details) LIKE ?
           ORDER BY id DESC LIMIT 200`
        )
        .all(like, like, like, like);
      res.json({ logs });
      return;
    }
    res.json({ logs: db.prepare(`SELECT * FROM audit_logs ORDER BY id DESC LIMIT 200`).all() });
  });

  // ---------------- BACKUPS & RESTORE ----------------
  router.get('/backups', requirePermission('backups.manage'), (_req: Request, res: Response) => {
    const backups = getDb().prepare(`SELECT * FROM backups ORDER BY id DESC`).all();
    const settings = getSettingsMap();
    res.json({
      backups,
      db_size_bytes: getDbFileSize(),
      db_path: DB_PATH,
      backup_dir: BACKUP_DIR,
      integrity: verifyLiveDatabaseIntegrity(),
      auto_backup: {
        enabled: settings.auto_backup_enabled === '1',
        interval_hours: Number(settings.auto_backup_interval_hours || 24),
        last_run: settings.auto_backup_last_run || '',
      },
    });
  });

  router.get('/backups/integrity', requirePermission('backups.manage'), (_req: Request, res: Response) => {
    res.json({ integrity: verifyLiveDatabaseIntegrity() });
  });

  router.put('/backups/auto-config', requirePermission('backups.manage'), (req: Request, res: Response) => {
    const enabled = Boolean(req.body?.enabled);
    const rawInterval = Number(req.body?.interval_hours);
    const intervalHours = Number.isFinite(rawInterval) ? Math.max(1, Math.min(168, Math.round(rawInterval))) : 24;
    const db = getDb();
    const upsert = db.prepare(
      `INSERT INTO company_settings (setting_key, setting_value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = datetime('now')`
    );
    upsert.run('auto_backup_enabled', enabled ? '1' : '0');
    upsert.run('auto_backup_interval_hours', String(intervalHours));
    if (req.authUser) writeAuditLog(req.authUser, 'UPDATE', 'BackupConfig', 'auto_backup', `Auto-backup ${enabled ? 'enabled' : 'disabled'} (every ${intervalHours}h)`);
    res.json({ enabled, interval_hours: intervalHours });
  });

  router.post('/backups', requirePermission('backups.manage'), (req: Request, res: Response) => {
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim().slice(0, 200) : '';
    try {
      const backup = createDatabaseBackup(req.authUser?.username || 'system', notes);
      if (req.authUser) writeAuditLog(req.authUser, 'BACKUP', 'Database', backup.filename, `Created SQLite backup (${backup.size_bytes} bytes)`);
      res.status(201).json({ backup });
    } catch {
      res.status(500).json({ error: 'Failed to create database backup snapshot.' });
    }
  });

  router.post('/backups/:filename/verify', requirePermission('backups.manage'), (req: Request, res: Response) => {
    const filename = path.basename(String(req.params.filename || ''));
    if (!/^usprintings-backup-[A-Za-z0-9_.-]+\.sqlite$/.test(filename)) {
      res.status(400).json({ error: 'Invalid backup filename' });
      return;
    }
    const targetPath = path.resolve(BACKUP_DIR, filename);
    if (!targetPath.startsWith(BACKUP_DIR + path.sep) || !fs.existsSync(targetPath)) {
      res.status(404).json({ error: 'Backup file not found' });
      return;
    }
    try {
      const verification = verifyBackupFile(targetPath);
      res.json({ filename, verification });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Verification failed' });
    }
  });

  router.post('/backups/restore', requirePermission('backups.manage'), (req: Request, res: Response) => {
    const filename = path.basename(String(req.body?.filename || ''));
    if (!/^usprintings-backup-[A-Za-z0-9_.-]+\.sqlite$/.test(filename)) {
      res.status(400).json({ error: 'Invalid backup filename' });
      return;
    }
    const targetPath = path.resolve(BACKUP_DIR, filename);
    if (!targetPath.startsWith(BACKUP_DIR + path.sep) || !fs.existsSync(targetPath)) {
      res.status(404).json({ error: 'Backup file not found' });
      return;
    }
    try {
      const result = restoreDatabaseFromBackup(targetPath, req.authUser?.username || 'admin', filename);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Restore failed' });
    }
  });

  router.post('/backups/upload', requirePermission('backups.manage'), (req: Request, res: Response) => {
    const base64 = typeof req.body?.content_base64 === 'string' ? req.body.content_base64 : '';
    const restoreNow = Boolean(req.body?.restore_now);
    if (!base64) { res.status(400).json({ error: 'Backup file content is required.' }); return; }
    const buf = Buffer.from(base64, 'base64');
    if (buf.length < 1024 || buf.length > 18 * 1024 * 1024) {
      res.status(400).json({ error: 'Backup file size must be between 1 KB and 18 MB (JSON upload limit is 25 MB).' });
      return;
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `usprintings-backup-uploaded-${stamp}.sqlite`;
    const targetPath = path.resolve(BACKUP_DIR, filename);
    if (!targetPath.startsWith(BACKUP_DIR + path.sep)) {
      res.status(400).json({ error: 'Invalid backup destination path.' });
      return;
    }
    let committed = false;
    try {
      fs.writeFileSync(targetPath, buf);
      const verification = verifyBackupFile(targetPath);
      if (!verification.ok) {
        fs.unlinkSync(targetPath);
        res.status(400).json({ error: `Uploaded file failed SQLite integrity check: ${verification.status}` });
        return;
      }
      const db = getDb();
      db.prepare(`INSERT INTO backups (filename, size_bytes, created_by, notes) VALUES (?, ?, ?, ?)`).run(
        filename, buf.length, req.authUser?.username || 'admin', 'Uploaded external backup'
      );
      committed = true;
      if (req.authUser) {
        writeAuditLog(req.authUser, 'UPLOAD', 'Database', filename, `Uploaded backup (${buf.length} bytes)${restoreNow ? ' and restored' : ''}`);
      }
      if (restoreNow) {
        const result = restoreDatabaseFromBackup(targetPath, req.authUser?.username || 'admin', filename);
        res.status(201).json({ filename, verification, restored: true, ...result });
        return;
      }
      res.status(201).json({ filename, verification, restored: false });
    } catch (err) {
      if (!committed && fs.existsSync(targetPath)) {
        try { fs.unlinkSync(targetPath); } catch { /* ignore cleanup error */ }
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to process uploaded backup.' });
    }
  });

  router.get('/backups/:filename/download', requirePermission('backups.manage'), (req: Request, res: Response) => {
    const filename = path.basename(String(req.params.filename || ''));
    if (!/^usprintings-backup-[A-Za-z0-9_.-]+\.sqlite$/.test(filename)) { res.status(400).json({ error: 'Invalid backup filename' }); return; }
    const targetPath = path.resolve(BACKUP_DIR, filename);
    if (!targetPath.startsWith(BACKUP_DIR + path.sep) || !fs.existsSync(targetPath)) { res.status(404).json({ error: 'Backup file not found' }); return; }
    res.download(targetPath, filename);
  });

  router.get('/demo-data/status', requirePermission('backups.manage'), (_req: Request, res: Response) => {
    try {
      res.json(getDemoDataStatus());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to read demo data status' });
    }
  });

  router.post('/demo-data/load', requirePermission('backups.manage'), (req: Request, res: Response) => {
    try {
      const result = seedDemoData(req.authUser?.username || 'system');
      res.status(result.already_loaded ? 200 : 201).json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to load demo data' });
    }
  });

  router.delete('/demo-data', requirePermission('backups.manage'), (req: Request, res: Response) => {
    try {
      const result = removeDemoData(req.authUser?.username || 'system');
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Unable to remove demo data' });
    }
  });

  registerBulkRoutes(router);
  registerHrPayrollRoutes(router);
  registerEmployeeLoanRoutes(router);
  registerEmployeeProfileRoutes(router);

  return router;
}
