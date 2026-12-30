import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { after, before, test } from 'node:test';
import express from 'express';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'usprintings-bulk-test-'));
const tmpDbPath = path.join(tmpDir, 'test.sqlite');
process.env.DB_PATH = tmpDbPath;
process.env.ADMIN_USERNAME = 'bulk_test_admin';
process.env.ADMIN_PASSWORD = 'BulkTestPassword!123';

let server: http.Server;
let baseUrl = '';
let authToken = '';
let dbMod: typeof import('./db');
let authMod: typeof import('./auth');

async function reqJson<T = Record<string, unknown>>(
  method: string,
  route: string,
  body?: unknown,
  token: string | null = authToken
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

before(async () => {
  dbMod = await import('./db');
  authMod = await import('./auth');
  const seedMod = await import('./seed');
  const routesMod = await import('./routes');

  const db = dbMod.getDb();
  seedMod.seedInitialData();
  authMod.syncEnvAdminAccount();

  const admin = db.prepare(`SELECT id FROM users WHERE username = 'bulk_test_admin'`).get() as { id: number };
  assert.ok(admin?.id, 'Test admin user should exist');
  authToken = authMod.createSession(admin.id);

  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use('/api', routesMod.createApiRouter());

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  try {
    dbMod.closeDb();
  } catch {
    // ignore close error
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Unauthenticated requests to bulk endpoints return 401', async () => {
  const endpoints = [
    '/api/bulk/customers/edit',
    '/api/bulk/customers/delete',
    '/api/bulk/job-orders/edit',
    '/api/bulk/invoices/edit',
    '/api/bulk/payments/edit',
    '/api/bulk/expenses/edit',
    '/api/bulk/suppliers/edit',
    '/api/bulk/employees/edit',
    '/api/bulk/attendance/edit',
    '/api/bulk/salaries/edit',
    '/api/bulk/products/edit',
  ];
  for (const ep of endpoints) {
    const res = await reqJson('POST', ep, { ids: [1], updates: { notes: 'x' } }, null);
    assert.equal(res.status, 401, `Expected 401 for unauthenticated ${ep}`);
  }
});

test('Validation rejects empty IDs, invalid IDs, and empty updates with 400', async () => {
  const r1 = await reqJson('POST', '/api/bulk/customers/edit', { ids: [], updates: { customer_type: 'Retail' } });
  assert.equal(r1.status, 400);

  const r2 = await reqJson('POST', '/api/bulk/customers/edit', { ids: [1], updates: {} });
  assert.equal(r2.status, 400);

  const r3 = await reqJson('POST', '/api/bulk/customers/delete', { ids: [-5] });
  assert.equal(r3.status, 400);
});

test('Customers: bulk edit preserves unselected fields, append/replace notes, and protects linked records on delete', async () => {
  const db = dbMod.getDb();
  const cFree = Number(
    db
      .prepare(
        `INSERT INTO customers (customer_code, name, company_name, mobile, customer_type, notes, registration_date, is_active)
         VALUES ('CUS-T1', 'Alpha Free', 'Alpha Co', '03001111111', 'Commercial', 'Existing note', '2026-01-01', 1)`
      )
      .run().lastInsertRowid
  );
  const cLinked = Number(
    db
      .prepare(
        `INSERT INTO customers (customer_code, name, company_name, mobile, customer_type, notes, registration_date, is_active)
         VALUES ('CUS-T2', 'Beta Linked', 'Beta Co', '03002222222', 'Corporate', '', '2026-01-02', 1)`
      )
      .run().lastInsertRowid
  );
  db.prepare(
    `INSERT INTO job_orders (order_number, customer_id, product_name, quantity, unit_price, subtotal, total_amount, order_date, due_date)
     VALUES ('JO-CUST-LOCK', ?, 'Flyers', 100, 10, 1000, 1000, '2026-01-10', '2026-01-20')`
  ).run(cLinked);

  const editRes = await reqJson<{ updated: number; skipped: unknown[] }>(
    'POST',
    '/api/bulk/customers/edit',
    {
      ids: [cFree, cLinked],
      updates: { customer_type: 'Agency', notes: 'VIP', notes_mode: 'append' },
    }
  );
  assert.equal(editRes.status, 200);
  assert.equal(editRes.data.updated, 2);

  const rowFree = db.prepare(`SELECT name, mobile, customer_type, notes, is_active FROM customers WHERE id = ?`).get(cFree) as Record<string, unknown>;
  assert.equal(rowFree.name, 'Alpha Free');
  assert.equal(rowFree.mobile, '03001111111');
  assert.equal(rowFree.customer_type, 'Agency');
  assert.equal(rowFree.is_active, 1);
  assert.equal(rowFree.notes, 'Existing note | VIP');

  const replaceRes = await reqJson('POST', '/api/bulk/customers/edit', {
    ids: [cFree],
    updates: { notes: 'Replaced note', notes_mode: 'replace' },
  });
  assert.equal(replaceRes.status, 200);
  const rowAfterReplace = db.prepare(`SELECT notes, customer_type FROM customers WHERE id = ?`).get(cFree) as Record<string, unknown>;
  assert.equal(rowAfterReplace.notes, 'Replaced note');
  assert.equal(rowAfterReplace.customer_type, 'Agency');

  // Linked-only delete returns 409
  const delBlocked = await reqJson<{ deleted: number; skipped: Array<{ id: number }> }>(
    'POST',
    '/api/bulk/customers/delete',
    { ids: [cLinked] }
  );
  assert.equal(delBlocked.status, 409);
  assert.equal(delBlocked.data.deleted, 0);
  assert.equal(delBlocked.data.skipped.length, 1);

  // Mixed delete deletes only free record and skips linked
  const delMixed = await reqJson<{ deleted: number; deletedIds: number[]; skipped: Array<{ id: number }> }>(
    'POST',
    '/api/bulk/customers/delete',
    { ids: [cFree, cLinked] }
  );
  assert.equal(delMixed.status, 200);
  assert.equal(delMixed.data.deleted, 1);
  assert.deepEqual(delMixed.data.deletedIds, [cFree]);
  assert.equal(delMixed.data.skipped.length, 1);
  assert.equal(delMixed.data.skipped[0].id, cLinked);
});

test('Job Orders: bulk edit logs production_history on status change and skips linked orders on delete', async () => {
  const db = dbMod.getDb();
  const custId = Number(
    db
      .prepare(
        `INSERT INTO customers (customer_code, name, mobile, registration_date)
         VALUES ('CUS-JO', 'JO Customer', '03003333333', '2026-01-01')`
      )
      .run().lastInsertRowid
  );
  const machId = Number(
    db.prepare(`INSERT INTO machines (code, name) VALUES ('MCH-T1', 'Heidelberg Speedmaster')`).run().lastInsertRowid
  );

  const joFree = Number(
    db
      .prepare(
        `INSERT INTO job_orders (order_number, customer_id, product_name, quantity, unit_price, subtotal, total_amount, status, priority, order_date, due_date)
         VALUES ('JO-T-FREE', ?, 'Cards', 500, 5, 2500, 2500, 'Pending', 'Normal', '2026-02-01', '2026-02-10')`
      )
      .run(custId).lastInsertRowid
  );
  const joLinked = Number(
    db
      .prepare(
        `INSERT INTO job_orders (order_number, customer_id, product_name, quantity, unit_price, subtotal, total_amount, status, priority, order_date, due_date)
         VALUES ('JO-T-LOCK', ?, 'Boxes', 200, 20, 4000, 4000, 'Pending', 'Normal', '2026-02-01', '2026-02-10')`
      )
      .run(custId).lastInsertRowid
  );
  db.prepare(
    `INSERT INTO machine_slips (slip_number, job_order_id, machine_id, machine_name, slip_date)
     VALUES ('MS-T1', ?, ?, 'Heidelberg Speedmaster', '2026-02-02')`
  ).run(joLinked, machId);

  const editRes = await reqJson<{ updated: number }>('POST', '/api/bulk/job-orders/edit', {
    ids: [joFree, joLinked],
    updates: { status: 'In Production', machine_id: machId, priority: 'Urgent' },
  });
  assert.equal(editRes.status, 200);
  assert.equal(editRes.data.updated, 2);

  const joRow = db.prepare(`SELECT status, machine_id, priority, product_name FROM job_orders WHERE id = ?`).get(joFree) as Record<string, unknown>;
  assert.equal(joRow.status, 'In Production');
  assert.equal(joRow.machine_id, machId);
  assert.equal(joRow.priority, 'Urgent');
  assert.equal(joRow.product_name, 'Cards');

  const hist = db.prepare(`SELECT new_status FROM production_history WHERE job_order_id = ?`).all(joFree) as Array<{ new_status: string }>;
  assert.equal(hist.length, 1);
  assert.equal(hist[0].new_status, 'In Production');

  // Unassign machine with null
  const unassign = await reqJson('POST', '/api/bulk/job-orders/edit', {
    ids: [joFree],
    updates: { machine_id: null },
  });
  assert.equal(unassign.status, 200);
  const joAfter = db.prepare(`SELECT machine_id, priority FROM job_orders WHERE id = ?`).get(joFree) as Record<string, unknown>;
  assert.equal(joAfter.machine_id, null);
  assert.equal(joAfter.priority, 'Urgent');

  const delRes = await reqJson<{ deleted: number; skipped: Array<{ id: number }> }>('POST', '/api/bulk/job-orders/delete', {
    ids: [joFree, joLinked],
  });
  assert.equal(delRes.status, 200);
  assert.equal(delRes.data.deleted, 1);
  assert.equal(delRes.data.skipped[0].id, joLinked);
});

test('Invoices & Payments: bulk edit guards paid/cancelled rules and payment bulk delete recalculates totals', async () => {
  const db = dbMod.getDb();
  const custId = Number(
    db
      .prepare(
        `INSERT INTO customers (customer_code, name, mobile, registration_date)
         VALUES ('CUS-INV', 'Invoice Customer', '03004444444', '2026-01-01')`
      )
      .run().lastInsertRowid
  );
  const joId = Number(
    db
      .prepare(
        `INSERT INTO job_orders (order_number, customer_id, product_name, quantity, unit_price, subtotal, total_amount, advance_received, remaining_balance, order_date, due_date)
         VALUES ('JO-INV-1', ?, 'Brochures', 1000, 10, 10000, 10000, 4000, 6000, '2026-03-01', '2026-03-10')`
      )
      .run(custId).lastInsertRowid
  );
  const invPaid = Number(
    db
      .prepare(
        `INSERT INTO invoices (invoice_number, customer_id, job_order_id, invoice_date, due_date, subtotal, total_amount, paid_amount, status)
         VALUES ('INV-T-PAID', ?, ?, '2026-03-01', '2026-03-15', 10000, 10000, 4000, 'Partially Paid')`
      )
      .run(custId, joId).lastInsertRowid
  );
  const invUnpaid = Number(
    db
      .prepare(
        `INSERT INTO invoices (invoice_number, customer_id, invoice_date, due_date, subtotal, total_amount, paid_amount, status)
         VALUES ('INV-T-UNPAID', ?, '2026-03-02', '2026-03-16', 5000, 5000, 0, 'Unpaid')`
      )
      .run(custId).lastInsertRowid
  );
  const payId = Number(
    db
      .prepare(
        `INSERT INTO payments (receipt_number, customer_id, invoice_id, job_order_id, payment_type, payment_date, amount, method, reference_no)
         VALUES ('REC-T1', ?, ?, ?, 'Advance', '2026-03-03', 4000, 'Cash', 'OLD-REF')`
      )
      .run(custId, invPaid, joId).lastInsertRowid
  );

  // Attempting to cancel a paid invoice skips it, while unpaid invoice is cancelled
  const cancelRes = await reqJson<{ updated: number; skipped: Array<{ id: number }> }>('POST', '/api/bulk/invoices/edit', {
    ids: [invPaid, invUnpaid],
    updates: { status: 'Cancelled' },
  });
  assert.equal(cancelRes.status, 200);
  assert.equal(cancelRes.data.updated, 1);
  assert.equal(cancelRes.data.skipped[0].id, invPaid);

  // Cannot reopen a cancelled invoice
  const reopenRes = await reqJson<{ updated: number; skipped: Array<{ id: number }> }>('POST', '/api/bulk/invoices/edit', {
    ids: [invUnpaid],
    updates: { status: 'Unpaid' },
  });
  assert.equal(reopenRes.status, 409);

  // Cannot delete paid invoice; unpaid invoice deletes cleanly
  const invDel = await reqJson<{ deleted: number; skipped: Array<{ id: number }> }>('POST', '/api/bulk/invoices/delete', {
    ids: [invPaid, invUnpaid],
  });
  assert.equal(invDel.status, 200);
  assert.equal(invDel.data.deleted, 1);
  assert.equal(invDel.data.skipped[0].id, invPaid);

  // Edit payment metadata without touching amount
  const payEdit = await reqJson<{ updated: number }>('POST', '/api/bulk/payments/edit', {
    ids: [payId],
    updates: { method: 'Bank Transfer', reference_no: 'TRX-999' },
  });
  assert.equal(payEdit.status, 200);
  const payRow = db.prepare(`SELECT amount, method, reference_no FROM payments WHERE id = ?`).get(payId) as Record<string, unknown>;
  assert.equal(payRow.amount, 4000);
  assert.equal(payRow.method, 'Bank Transfer');
  assert.equal(payRow.reference_no, 'TRX-999');

  // Deleting payment recalculates invoice paid_amount/status and job order balance
  const payDel = await reqJson<{ deleted: number }>('POST', '/api/bulk/payments/delete', {
    ids: [payId],
  });
  assert.equal(payDel.status, 200);
  assert.equal(payDel.data.deleted, 1);

  const invRecalc = db.prepare(`SELECT paid_amount, status FROM invoices WHERE id = ?`).get(invPaid) as Record<string, unknown>;
  assert.equal(invRecalc.paid_amount, 0);
  assert.equal(invRecalc.status, 'Unpaid');

  const joRecalc = db.prepare(`SELECT advance_received, remaining_balance FROM job_orders WHERE id = ?`).get(joId) as Record<string, unknown>;
  assert.equal(joRecalc.advance_received, 0);
  assert.equal(joRecalc.remaining_balance, 10000);
});

test('Expenses, Suppliers, Employees, Attendance, Salaries, and Products bulk operations', async () => {
  const db = dbMod.getDb();

  // Expenses
  const ex1 = Number(
    db.prepare(`INSERT INTO expenses (expense_number, category, title, amount, payment_method, expense_date) VALUES ('EXP-T1', 'Paper', 'Ink', 1200, 'Cash', '2026-04-01')`).run().lastInsertRowid
  );
  const ex2 = Number(
    db.prepare(`INSERT INTO expenses (expense_number, category, title, amount, payment_method, expense_date) VALUES ('EXP-T2', 'Paper', 'Plates', 2500, 'Cash', '2026-04-02')`).run().lastInsertRowid
  );
  const exEdit = await reqJson<{ updated: number }>('POST', '/api/bulk/expenses/edit', {
    ids: [ex1, ex2],
    updates: { category: 'Supplies', payment_method: 'Bank Transfer' },
  });
  assert.equal(exEdit.status, 200);
  assert.equal(exEdit.data.updated, 2);
  const exRow = db.prepare(`SELECT title, amount, category, payment_method FROM expenses WHERE id = ?`).get(ex1) as Record<string, unknown>;
  assert.equal(exRow.title, 'Ink');
  assert.equal(exRow.amount, 1200);
  assert.equal(exRow.category, 'Supplies');
  assert.equal(exRow.payment_method, 'Bank Transfer');
  const exDel = await reqJson<{ deleted: number }>('POST', '/api/bulk/expenses/delete', { ids: [ex1, ex2] });
  assert.equal(exDel.status, 200);
  assert.equal(exDel.data.deleted, 2);

  // Suppliers
  const supFree = Number(
    db.prepare(`INSERT INTO suppliers (supplier_code, name, category) VALUES ('SUP-T1', 'Free Paper Co', 'Paper & Board')`).run().lastInsertRowid
  );
  const supLinked = Number(
    db.prepare(`INSERT INTO suppliers (supplier_code, name, category) VALUES ('SUP-T2', 'Locked Ink Co', 'Inks')`).run().lastInsertRowid
  );
  db.prepare(`INSERT INTO purchases (purchase_number, supplier_id, item_description, total_amount, purchase_date) VALUES ('PO-T1', ?, 'CMYK Ink', 5000, '2026-04-03')`).run(supLinked);
  const supEdit = await reqJson<{ updated: number }>('POST', '/api/bulk/suppliers/edit', {
    ids: [supFree, supLinked],
    updates: { is_active: 0 },
  });
  assert.equal(supEdit.status, 200);
  assert.equal(supEdit.data.updated, 2);
  const supDel = await reqJson<{ deleted: number; skipped: Array<{ id: number }> }>('POST', '/api/bulk/suppliers/delete', {
    ids: [supFree, supLinked],
  });
  assert.equal(supDel.status, 200);
  assert.equal(supDel.data.deleted, 1);
  assert.equal(supDel.data.skipped[0].id, supLinked);

  // Employees
  const empFree = Number(
    db.prepare(`INSERT INTO employees (employee_code, full_name, designation, department, joining_date) VALUES ('EMP-T1', 'Free Worker', 'Helper', 'Production', '2026-01-01')`).run().lastInsertRowid
  );
  const empLinked = Number(
    db.prepare(`INSERT INTO employees (employee_code, full_name, designation, department, joining_date) VALUES ('EMP-T2', 'Paid Worker', 'Operator', 'Production', '2026-01-01')`).run().lastInsertRowid
  );
  const empEdit = await reqJson<{ updated: number }>('POST', '/api/bulk/employees/edit', {
    ids: [empFree, empLinked],
    updates: { department: 'Finishing' },
  });
  assert.equal(empEdit.status, 200);
  assert.equal(empEdit.data.updated, 2);

  // Attendance
  const attId = Number(
    db
      .prepare(
        `INSERT INTO attendance_records (employee_id, attendance_date, status, check_in, check_out, work_minutes)
         VALUES (?, '2026-04-05', 'Present', '09:30', '18:00', 510)`
      )
      .run(empLinked).lastInsertRowid
  );
  const attEdit = await reqJson<{ updated: number }>('POST', '/api/bulk/attendance/edit', {
    ids: [attId],
    updates: { status: 'Leave', leave_type: 'Paid', edit_reason: 'Approved sick leave' },
  });
  assert.equal(attEdit.status, 200);
  const attRow = db.prepare(`SELECT status, leave_type, check_in, check_out, work_minutes, late_minutes FROM attendance_records WHERE id = ?`).get(attId) as Record<string, unknown>;
  assert.equal(attRow.status, 'Leave');
  assert.equal(attRow.leave_type, 'Paid');
  assert.equal(attRow.check_in, '');
  assert.equal(attRow.work_minutes, 0);
  assert.equal(attRow.late_minutes, 0);

  const editLogs = db.prepare(`SELECT reason FROM attendance_edit_logs WHERE attendance_id = ?`).all(attId) as Array<{ reason: string }>;
  assert.equal(editLogs.length, 1);
  assert.equal(editLogs[0].reason, 'Approved sick leave');

  // Employee with attendance record cannot be deleted
  const empDel = await reqJson<{ deleted: number; skipped: Array<{ id: number }> }>('POST', '/api/bulk/employees/delete', {
    ids: [empFree, empLinked],
  });
  assert.equal(empDel.status, 200);
  assert.equal(empDel.data.deleted, 1);
  assert.equal(empDel.data.skipped[0].id, empLinked);

  const attDel = await reqJson<{ deleted: number }>('POST', '/api/bulk/attendance/delete', { ids: [attId] });
  assert.equal(attDel.status, 200);
  assert.equal(attDel.data.deleted, 1);

  // Salaries: protect paid entries, allow editing safe metadata
  const salPaid = Number(
    db.prepare(`INSERT INTO salary_payments (employee_id, month_label, month_key, amount, payment_date, payment_method, status) VALUES (?, 'April 2026', '2026-04', 25000, '2026-04-30', 'Cash', 'Paid')`).run(empLinked).lastInsertRowid
  );
  const salDraft = Number(
    db.prepare(`INSERT INTO salary_payments (employee_id, month_label, month_key, amount, payment_date, payment_method, status) VALUES (?, 'May 2026', '2026-05', 0, '2026-05-30', 'Cash', 'Pending')`).run(empLinked).lastInsertRowid
  );
  const salEdit = await reqJson<{ updated: number }>('POST', '/api/bulk/salaries/edit', {
    ids: [salPaid, salDraft],
    updates: { payment_method: 'Bank Transfer', notes: 'Batch processed' },
  });
  assert.equal(salEdit.status, 200);
  assert.equal(salEdit.data.updated, 2);
  const salPaidRow = db.prepare(`SELECT amount, payment_method, notes FROM salary_payments WHERE id = ?`).get(salPaid) as Record<string, unknown>;
  assert.equal(salPaidRow.amount, 25000);
  assert.equal(salPaidRow.payment_method, 'Bank Transfer');
  assert.equal(salPaidRow.notes, 'Batch processed');

  const salDel = await reqJson<{ deleted: number; skipped: Array<{ id: number }> }>('POST', '/api/bulk/salaries/delete', {
    ids: [salPaid, salDraft],
  });
  assert.equal(salDel.status, 200);
  assert.equal(salDel.data.deleted, 1);
  assert.equal(salDel.data.skipped[0].id, salPaid);

  // Products / Items
  const prodFree = Number(
    db.prepare(`INSERT INTO products (code, name, unit, base_rate) VALUES ('PRD-T1', 'Unused Item', 'pcs', 10)`).run().lastInsertRowid
  );
  const prodUsed = Number(
    db.prepare(`INSERT INTO products (code, name, unit, base_rate) VALUES ('PRD-T2', 'Used Item', 'pcs', 25)`).run().lastInsertRowid
  );
  const custTmp = Number(
    db.prepare(`INSERT INTO customers (customer_code, name, mobile, registration_date) VALUES ('CUS-PRD', 'Prod Cust', '03005555555', '2026-01-01')`).run().lastInsertRowid
  );
  db.prepare(
    `INSERT INTO job_orders (order_number, customer_id, product_id, product_name, quantity, unit_price, subtotal, total_amount, order_date, due_date)
     VALUES ('JO-PRD-LOCK', ?, ?, 'Used Item', 10, 25, 250, 250, '2026-04-01', '2026-04-05')`
  ).run(custTmp, prodUsed);

  const prodEdit = await reqJson<{ updated: number }>('POST', '/api/bulk/products/edit', {
    ids: [prodFree, prodUsed],
    updates: { base_rate: 30, unit: 'box' },
  });
  assert.equal(prodEdit.status, 200);
  assert.equal(prodEdit.data.updated, 2);
  const prodDel = await reqJson<{ deleted: number; skipped: Array<{ id: number }> }>('POST', '/api/bulk/products/delete', {
    ids: [prodFree, prodUsed],
  });
  assert.equal(prodDel.status, 200);
  assert.equal(prodDel.data.deleted, 1);
  assert.equal(prodDel.data.skipped[0].id, prodUsed);

  // Verify audit_logs captured bulk actions
  const bulkAudits = db
    .prepare(`SELECT COUNT(*) AS cnt FROM audit_logs WHERE action IN ('BULK_UPDATE', 'BULK_DELETE')`)
    .get() as { cnt: number };
  assert.ok(bulkAudits.cnt >= 16, `Expected >= 16 bulk audit log rows, got ${bulkAudits.cnt}`);
});
