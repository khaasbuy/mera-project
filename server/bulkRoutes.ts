import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getDb, withTransaction, writeAuditLog } from './db';
import { requireAnyPermission, requirePermission } from './auth';
import {
  ATTENDANCE_STATUS_ENUM,
  INVOICE_STATUS_ENUM,
  JOB_ORDER_STATUS_ENUM,
  LEAVE_TYPE_ENUM,
} from './validation';
import {
  calculateDailyAttendanceMetrics,
  extractAttendanceSettings,
  isValidTimeHHMM,
  resolveEmployeeDutySchedule,
  type EmployeeScheduleLike,
} from '../src/lib/attendanceMath';
import { canSafelyDeleteCustomer, deriveInvoiceStatus } from '../src/lib/erpMath';

const idsSchema = z
  .array(z.coerce.number().int().positive())
  .min(1, 'Select at least one record.')
  .max(500, 'You can process up to 500 records at a time.')
  .transform((arr) => Array.from(new Set(arr)));

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const notesModeSchema = z.enum(['replace', 'append']).default('replace');

const bulkDeleteSchema = z.object({
  ids: idsSchema,
});

const customersBulkEditSchema = z.object({
  ids: idsSchema,
  updates: z
    .object({
      customer_type: z
        .enum(['Corporate', 'Commercial', 'Agency', 'Walk-in', 'Educational', 'Government'])
        .optional(),
      email: z.string().trim().email('Please enter a valid email address').or(z.literal('')).optional(),
      is_active: z.coerce.number().int().min(0).max(1).optional(),
      address: z.string().trim().max(300).optional(),
      notes: z.string().trim().max(1000).optional(),
      notes_mode: notesModeSchema.optional(),
    })
    .refine(
      (u) =>
        u.customer_type !== undefined ||
        u.email !== undefined ||
        u.is_active !== undefined ||
        u.address !== undefined ||
        u.notes !== undefined,
      { message: 'Select at least one field to update.' }
    ),
});

const jobOrdersBulkEditSchema = z.object({
  ids: idsSchema,
  updates: z
    .object({
      status: JOB_ORDER_STATUS_ENUM.optional(),
      priority: z.enum(['Normal', 'Urgent', 'High']).optional(),
      machine_id: z.coerce.number().int().positive().nullable().optional(),
      assigned_operator: z.string().trim().max(120).optional(),
      due_date: z.string().regex(ISO_DATE_RE, 'Due date must be YYYY-MM-DD').optional(),
      notes: z.string().trim().max(1000).optional(),
      notes_mode: notesModeSchema.optional(),
    })
    .refine(
      (u) =>
        u.status !== undefined ||
        u.priority !== undefined ||
        u.machine_id !== undefined ||
        u.assigned_operator !== undefined ||
        u.due_date !== undefined ||
        u.notes !== undefined,
      { message: 'Select at least one field to update.' }
    ),
});

const invoicesBulkEditSchema = z.object({
  ids: idsSchema,
  updates: z
    .object({
      status: INVOICE_STATUS_ENUM.optional(),
      due_date: z.string().regex(ISO_DATE_RE, 'Due date must be YYYY-MM-DD').optional(),
      notes: z.string().trim().max(1000).optional(),
      notes_mode: notesModeSchema.optional(),
    })
    .refine(
      (u) => u.status !== undefined || u.due_date !== undefined || u.notes !== undefined,
      { message: 'Select at least one field to update.' }
    ),
});

const paymentsBulkEditSchema = z.object({
  ids: idsSchema,
  updates: z
    .object({
      method: z.string().trim().min(2).max(60).optional(),
      payment_date: z.string().regex(ISO_DATE_RE, 'Payment date must be YYYY-MM-DD').optional(),
      reference_no: z.string().trim().max(80).optional(),
      notes: z.string().trim().max(600).optional(),
      notes_mode: notesModeSchema.optional(),
    })
    .refine(
      (u) =>
        u.method !== undefined ||
        u.payment_date !== undefined ||
        u.reference_no !== undefined ||
        u.notes !== undefined,
      { message: 'Select at least one field to update.' }
    ),
});

const expensesBulkEditSchema = z.object({
  ids: idsSchema,
  updates: z
    .object({
      category: z.string().trim().min(2).max(80).optional(),
      payment_method: z.string().trim().min(2).max(40).optional(),
      vendor: z.string().trim().max(120).optional(),
      expense_date: z.string().regex(ISO_DATE_RE, 'Expense date must be YYYY-MM-DD').optional(),
      notes: z.string().trim().max(600).optional(),
      notes_mode: notesModeSchema.optional(),
    })
    .refine(
      (u) =>
        u.category !== undefined ||
        u.payment_method !== undefined ||
        u.vendor !== undefined ||
        u.expense_date !== undefined ||
        u.notes !== undefined,
      { message: 'Select at least one field to update.' }
    ),
});

const suppliersBulkEditSchema = z.object({
  ids: idsSchema,
  updates: z
    .object({
      category: z.string().trim().min(2).max(80).optional(),
      is_active: z.coerce.number().int().min(0).max(1).optional(),
      address: z.string().trim().max(300).optional(),
      notes: z.string().trim().max(600).optional(),
      notes_mode: notesModeSchema.optional(),
    })
    .refine(
      (u) =>
        u.category !== undefined ||
        u.is_active !== undefined ||
        u.address !== undefined ||
        u.notes !== undefined,
      { message: 'Select at least one field to update.' }
    ),
});

const employeesBulkEditSchema = z.object({
  ids: idsSchema,
  updates: z
    .object({
      department: z.string().trim().min(2).max(80).optional(),
      designation: z.string().trim().min(2).max(80).optional(),
      salary_type: z.enum(['Monthly', 'Daily', 'Contract']).optional(),
      is_active: z.coerce.number().int().min(0).max(1).optional(),
      notes: z.string().trim().max(600).optional(),
      notes_mode: notesModeSchema.optional(),
    })
    .refine(
      (u) =>
        u.department !== undefined ||
        u.designation !== undefined ||
        u.salary_type !== undefined ||
        u.is_active !== undefined ||
        u.notes !== undefined,
      { message: 'Select at least one field to update.' }
    ),
});

const attendanceBulkEditSchema = z.object({
  ids: idsSchema,
  updates: z
    .object({
      status: ATTENDANCE_STATUS_ENUM.optional(),
      leave_type: LEAVE_TYPE_ENUM.optional(),
      notes: z.string().trim().max(400).optional(),
      notes_mode: notesModeSchema.optional(),
      edit_reason: z.string().trim().max(300).optional(),
    })
    .refine(
      (u) => u.status !== undefined || u.leave_type !== undefined || u.notes !== undefined,
      { message: 'Select at least one field to update.' }
    ),
});

const salariesBulkEditSchema = z.object({
  ids: idsSchema,
  updates: z
    .object({
      payment_method: z.string().trim().min(2).max(60).optional(),
      payment_date: z.string().regex(ISO_DATE_RE, 'Payment date must be YYYY-MM-DD').optional(),
      notes: z.string().trim().max(400).optional(),
      notes_mode: notesModeSchema.optional(),
    })
    .refine(
      (u) =>
        u.payment_method !== undefined || u.payment_date !== undefined || u.notes !== undefined,
      { message: 'Select at least one field to update.' }
    ),
});

const productsBulkEditSchema = z.object({
  ids: idsSchema,
  updates: z
    .object({
      category_id: z.coerce.number().int().positive().nullable().optional(),
      unit: z.string().trim().min(1).max(30).optional(),
      base_rate: z.coerce.number().finite().min(0).max(100_000_000).optional(),
      default_paper_type: z.string().trim().max(80).optional(),
      default_gsm: z.string().trim().max(40).optional(),
      default_paper_size: z.string().trim().max(60).optional(),
      default_colour: z.string().trim().max(80).optional(),
      default_finishing: z.string().trim().max(120).optional(),
      default_printing_sides: z.string().trim().max(60).optional(),
      is_active: z.coerce.number().int().min(0).max(1).optional(),
    })
    .refine(
      (u) =>
        u.category_id !== undefined ||
        u.unit !== undefined ||
        u.base_rate !== undefined ||
        u.default_paper_type !== undefined ||
        u.default_gsm !== undefined ||
        u.default_paper_size !== undefined ||
        u.default_colour !== undefined ||
        u.default_finishing !== undefined ||
        u.default_printing_sides !== undefined ||
        u.is_active !== undefined,
      { message: 'Select at least one field to update.' }
    ),
});

interface SkippedItem {
  id: number;
  label: string;
  reason: string;
}

function zodErr(res: Response, err: z.ZodError): void {
  const first = err.issues[0];
  res.status(400).json({ error: first ? `${first.message}` : 'Invalid request payload.' });
}

function mergeNotes(existing: string, next: string, mode: 'replace' | 'append' | undefined, maxLen = 1000): string {
  if (mode === 'append') {
    const trimmed = next.trim();
    if (!trimmed) return existing;
    const base = (existing || '').trim();
    const combined = base ? `${base} | ${trimmed}` : trimmed;
    return combined.slice(0, maxLen);
  }
  return next.slice(0, maxLen);
}

function formatSummary(updates: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(updates)) {
    if (k === 'notes_mode' || k === 'edit_reason' || v === undefined) continue;
    parts.push(`${k}=${v === null ? 'none' : String(v)}`);
  }
  return parts.join(', ');
}

function getSettingsMap(): Record<string, string> {
  const rows = getDb().prepare(`SELECT setting_key, setting_value FROM company_settings`).all() as Array<{
    setting_key: string;
    setting_value: string;
  }>;
  const map: Record<string, string> = {};
  for (const r of rows) {
    map[String(r.setting_key)] = String(r.setting_value);
  }
  return map;
}

function recomputeInvoiceAndJobOrderBulk(
  tx: ReturnType<typeof getDb>,
  invoiceId: number | null,
  jobOrderId: number | null
): void {
  let effectiveInvoiceId = invoiceId;
  let effectiveJobOrderId = jobOrderId;

  if (effectiveInvoiceId && !effectiveJobOrderId) {
    const invRow = tx.prepare(`SELECT job_order_id FROM invoices WHERE id = ?`).get(effectiveInvoiceId) as
      | { job_order_id: number | null }
      | undefined;
    if (invRow?.job_order_id) effectiveJobOrderId = Number(invRow.job_order_id);
  }
  if (!effectiveInvoiceId && effectiveJobOrderId) {
    const invRow = tx
      .prepare(`SELECT id FROM invoices WHERE job_order_id = ? AND status != 'Cancelled' ORDER BY id DESC LIMIT 1`)
      .get(effectiveJobOrderId) as { id: number } | undefined;
    if (invRow?.id) effectiveInvoiceId = Number(invRow.id);
  }

  if (effectiveInvoiceId) {
    const inv = tx
      .prepare(`SELECT id, total_amount, status, job_order_id FROM invoices WHERE id = ?`)
      .get(effectiveInvoiceId) as { id: number; total_amount: number; status: string; job_order_id: number | null } | undefined;
    if (inv) {
      const linkedJo = inv.job_order_id ? Number(inv.job_order_id) : null;
      const sumRow = linkedJo
        ? (tx
            .prepare(
              `SELECT COALESCE(SUM(amount), 0) AS s FROM payments
               WHERE invoice_id = ? OR (job_order_id = ? AND invoice_id IS NULL)`
            )
            .get(effectiveInvoiceId, linkedJo) as { s: number } | undefined)
        : (tx.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE invoice_id = ?`).get(effectiveInvoiceId) as
            | { s: number }
            | undefined);
      const totalPaid = Math.round(Number(sumRow?.s ?? 0) * 100) / 100;
      const nextStatus = inv.status === 'Cancelled' ? 'Cancelled' : deriveInvoiceStatus(Number(inv.total_amount), totalPaid);
      tx.prepare(`UPDATE invoices SET paid_amount = ?, status = ?, updated_at = datetime('now') WHERE id = ?`).run(
        totalPaid,
        nextStatus,
        effectiveInvoiceId
      );
    }
  }

  if (effectiveJobOrderId) {
    const jo = tx
      .prepare(`SELECT id, total_amount FROM job_orders WHERE id = ?`)
      .get(effectiveJobOrderId) as { id: number; total_amount: number } | undefined;
    if (jo) {
      const invIds = tx
        .prepare(`SELECT id FROM invoices WHERE job_order_id = ?`)
        .all(effectiveJobOrderId) as Array<{ id: number }>;
      let paidRow: { s: number } | undefined;
      if (invIds.length > 0) {
        const ph = invIds.map(() => '?').join(',');
        paidRow = tx
          .prepare(
            `SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE job_order_id = ? OR invoice_id IN (${ph})`
          )
          .get(effectiveJobOrderId, ...invIds.map((r) => Number(r.id))) as { s: number } | undefined;
      } else {
        paidRow = tx
          .prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE job_order_id = ?`)
          .get(effectiveJobOrderId) as { s: number } | undefined;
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

export function registerBulkRoutes(router: Router): void {
  // ---------------- CUSTOMERS ----------------
  router.post('/bulk/customers/edit', requirePermission('customers.manage'), (req: Request, res: Response) => {
    const parsed = customersBulkEditSchema.safeParse(req.body);
    if (!parsed.success) { zodErr(res, parsed.error); return; }
    const { ids, updates } = parsed.data;

    try {
      const result = withTransaction((tx) => {
        const ph = ids.map(() => '?').join(',');
        const rows = tx
          .prepare(`SELECT id, customer_code, name, notes FROM customers WHERE id IN (${ph})`)
          .all(...ids) as Array<{ id: number; customer_code: string; name: string; notes: string }>;

        if (rows.length === 0) {
          return { updated: 0, skipped: ids.map((id) => ({ id, label: `#${id}`, reason: 'Customer not found' })) };
        }

        const updatedCodes: string[] = [];
        const foundIds = new Set<number>();

        for (const row of rows) {
          foundIds.add(Number(row.id));
          const sets: string[] = [];
          const params: Array<string | number | null> = [];

          if (updates.customer_type !== undefined) {
            sets.push('customer_type = ?');
            params.push(updates.customer_type);
          }
          if (updates.email !== undefined) {
            sets.push('email = ?');
            params.push(updates.email);
          }
          if (updates.is_active !== undefined) {
            sets.push('is_active = ?');
            params.push(updates.is_active);
          }
          if (updates.address !== undefined) {
            sets.push('address = ?');
            params.push(updates.address);
          }
          if (updates.notes !== undefined) {
            sets.push('notes = ?');
            params.push(mergeNotes(row.notes || '', updates.notes, updates.notes_mode, 1000));
          }
          sets.push("updated_at = datetime('now')");
          params.push(row.id);

          tx.prepare(`UPDATE customers SET ${sets.join(', ')} WHERE id = ?`).run(...params);
          updatedCodes.push(row.customer_code);
        }

        const skipped: SkippedItem[] = ids
          .filter((id) => !foundIds.has(id))
          .map((id) => ({ id, label: `#${id}`, reason: 'Customer not found' }));

        if (req.authUser && updatedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            'BULK_UPDATE',
            'Customer',
            `${updatedCodes.length} records`,
            `Updated ${updatedCodes.slice(0, 15).join(', ')}${updatedCodes.length > 15 ? '…' : ''} [${formatSummary(updates)}]`
          );
        }
        return { updated: updatedCodes.length, skipped };
      });

      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to bulk update customers.' });
    }
  });

  router.post('/bulk/customers/delete', requirePermission('customers.delete'), (req: Request, res: Response) => {
    const parsed = bulkDeleteSchema.safeParse(req.body);
    if (!parsed.success) { zodErr(res, parsed.error); return; }
    const { ids } = parsed.data;

    try {
      const result = withTransaction((tx) => {
        const deletedCodes: string[] = [];
        const deletedIds: number[] = [];
        const skipped: SkippedItem[] = [];

        for (const id of ids) {
          const existing = tx
            .prepare(`SELECT id, customer_code, name FROM customers WHERE id = ?`)
            .get(id) as { id: number; customer_code: string; name: string } | undefined;
          if (!existing) {
            skipped.push({ id, label: `#${id}`, reason: 'Customer not found' });
            continue;
          }

          const jobOrders = Number((tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE customer_id = ?`).get(id) as { c: number })?.c ?? 0);
          const invoices = Number((tx.prepare(`SELECT COUNT(*) AS c FROM invoices WHERE customer_id = ?`).get(id) as { c: number })?.c ?? 0);
          const payments = Number((tx.prepare(`SELECT COUNT(*) AS c FROM payments WHERE customer_id = ?`).get(id) as { c: number })?.c ?? 0);
          const adjustments = Number((tx.prepare(`SELECT COUNT(*) AS c FROM ledger_adjustments WHERE customer_id = ?`).get(id) as { c: number })?.c ?? 0);

          const check = canSafelyDeleteCustomer({ jobOrders, invoices, payments });
          if (!check.allowed || adjustments > 0) {
            skipped.push({
              id,
              label: `${existing.customer_code} — ${existing.name}`,
              reason: !check.allowed
                ? check.reason
                : 'Has recorded ledger adjustments. Mark Inactive instead.',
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
            'BULK_DELETE',
            'Customer',
            `${deletedCodes.length} records`,
            `Deleted unlinked customers: ${deletedCodes.slice(0, 15).join(', ')}${deletedCodes.length > 15 ? '…' : ''}${skipped.length ? ` (skipped ${skipped.length} linked)` : ''}`
          );
        }

        return { deleted: deletedIds.length, deletedIds, skipped };
      });

      if (result.deleted === 0 && result.skipped.length > 0) {
        res.status(409).json({
          error: 'No selected customers could be deleted because they have linked financial or order records.',
          ...result,
        });
        return;
      }
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to bulk delete customers.' });
    }
  });

  // ---------------- JOB ORDERS ----------------
  router.post('/bulk/job-orders/edit', requirePermission('orders.manage'), (req: Request, res: Response) => {
    const parsed = jobOrdersBulkEditSchema.safeParse(req.body);
    if (!parsed.success) { zodErr(res, parsed.error); return; }
    const { ids, updates } = parsed.data;

    try {
      const result = withTransaction((tx) => {
        let machineName = '';
        if (updates.machine_id !== undefined && updates.machine_id !== null) {
          const m = tx.prepare(`SELECT id, name FROM machines WHERE id = ?`).get(updates.machine_id) as
            | { id: number; name: string }
            | undefined;
          if (!m) throw new Error('MACHINE_NOT_FOUND');
          machineName = m.name;
        }

        const ph = ids.map(() => '?').join(',');
        const rows = tx
          .prepare(`SELECT id, order_number, status, machine_id, notes FROM job_orders WHERE id IN (${ph})`)
          .all(...ids) as Array<{ id: number; order_number: string; status: string; machine_id: number | null; notes: string }>;

        const updatedCodes: string[] = [];
        const foundIds = new Set<number>();

        for (const row of rows) {
          foundIds.add(Number(row.id));
          const sets: string[] = [];
          const params: Array<string | number | null> = [];

          if (updates.status !== undefined) {
            sets.push('status = ?');
            params.push(updates.status);
          }
          if (updates.priority !== undefined) {
            sets.push('priority = ?');
            params.push(updates.priority);
          }
          if (updates.machine_id !== undefined) {
            sets.push('machine_id = ?');
            params.push(updates.machine_id);
          }
          if (updates.assigned_operator !== undefined) {
            sets.push('assigned_operator = ?');
            params.push(updates.assigned_operator);
          }
          if (updates.due_date !== undefined) {
            sets.push('due_date = ?');
            params.push(updates.due_date);
          }
          if (updates.notes !== undefined) {
            sets.push('notes = ?');
            params.push(mergeNotes(row.notes || '', updates.notes, updates.notes_mode, 1000));
          }
          sets.push("updated_at = datetime('now')");
          params.push(row.id);

          tx.prepare(`UPDATE job_orders SET ${sets.join(', ')} WHERE id = ?`).run(...params);

          if (updates.status !== undefined && updates.status !== row.status) {
            const effMachineId = updates.machine_id !== undefined ? updates.machine_id : row.machine_id;
            let effMachineName = machineName;
            if (!effMachineName && effMachineId) {
              const mRow = tx.prepare(`SELECT name FROM machines WHERE id = ?`).get(effMachineId) as
                | { name: string }
                | undefined;
              effMachineName = mRow?.name || '';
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
              req.authUser?.username || 'system',
              `Bulk updated status to ${updates.status}`
            );
          }
          updatedCodes.push(row.order_number);
        }

        const skipped: SkippedItem[] = ids
          .filter((id) => !foundIds.has(id))
          .map((id) => ({ id, label: `#${id}`, reason: 'Job order not found' }));

        if (req.authUser && updatedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            'BULK_UPDATE',
            'JobOrder',
            `${updatedCodes.length} records`,
            `Updated ${updatedCodes.slice(0, 15).join(', ')}${updatedCodes.length > 15 ? '…' : ''} [${formatSummary(updates)}]`
          );
        }

        return { updated: updatedCodes.length, skipped };
      });

      res.json(result);
    } catch (err) {
      if (err instanceof Error && err.message === 'MACHINE_NOT_FOUND') {
        res.status(404).json({ error: 'Selected machine does not exist.' });
        return;
      }
      res.status(500).json({ error: 'Failed to bulk update job orders.' });
    }
  });

  router.post('/bulk/job-orders/delete', requirePermission('orders.manage'), (req: Request, res: Response) => {
    const parsed = bulkDeleteSchema.safeParse(req.body);
    if (!parsed.success) { zodErr(res, parsed.error); return; }
    const { ids } = parsed.data;

    try {
      const result = withTransaction((tx) => {
        const deletedCodes: string[] = [];
        const deletedIds: number[] = [];
        const skipped: SkippedItem[] = [];

        for (const id of ids) {
          const existing = tx
            .prepare(`SELECT id, order_number FROM job_orders WHERE id = ?`)
            .get(id) as { id: number; order_number: string } | undefined;
          if (!existing) {
            skipped.push({ id, label: `#${id}`, reason: 'Job order not found' });
            continue;
          }

          const invCount = Number((tx.prepare(`SELECT COUNT(*) AS c FROM invoices WHERE job_order_id = ?`).get(id) as { c: number })?.c ?? 0);
          const payCount = Number((tx.prepare(`SELECT COUNT(*) AS c FROM payments WHERE job_order_id = ?`).get(id) as { c: number })?.c ?? 0);
          const slipCount = Number((tx.prepare(`SELECT COUNT(*) AS c FROM machine_slips WHERE job_order_id = ?`).get(id) as { c: number })?.c ?? 0);

          if (invCount > 0 || payCount > 0 || slipCount > 0) {
            const reasons: string[] = [];
            if (invCount > 0) reasons.push(`${invCount} invoice(s)`);
            if (payCount > 0) reasons.push(`${payCount} payment(s)`);
            if (slipCount > 0) reasons.push(`${slipCount} machine slip(s)`);
            skipped.push({
              id,
              label: existing.order_number,
              reason: `Protected: linked to ${reasons.join(', ')}.`,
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
            'BULK_DELETE',
            'JobOrder',
            `${deletedCodes.length} records`,
            `Deleted unlinked job orders: ${deletedCodes.slice(0, 15).join(', ')}${deletedCodes.length > 15 ? '…' : ''}${skipped.length ? ` (skipped ${skipped.length} protected)` : ''}`
          );
        }
        return { deleted: deletedIds.length, deletedIds, skipped };
      });

      if (result.deleted === 0 && result.skipped.length > 0) {
        res.status(409).json({
          error: 'No selected job orders could be deleted because they have linked invoices, payments, or machine slips.',
          ...result,
        });
        return;
      }
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to bulk delete job orders.' });
    }
  });

  // ---------------- INVOICES ----------------
  router.post('/bulk/invoices/edit', requirePermission('invoices.manage'), (req: Request, res: Response) => {
    const parsed = invoicesBulkEditSchema.safeParse(req.body);
    if (!parsed.success) { zodErr(res, parsed.error); return; }
    const { ids, updates } = parsed.data;

    try {
      const result = withTransaction((tx) => {
        const ph = ids.map(() => '?').join(',');
        const rows = tx
          .prepare(`SELECT id, invoice_number, paid_amount, status, notes, job_order_id FROM invoices WHERE id IN (${ph})`)
          .all(...ids) as Array<{
          id: number;
          invoice_number: string;
          paid_amount: number;
          status: string;
          notes: string;
          job_order_id: number | null;
        }>;

        const updatedCodes: string[] = [];
        const skipped: SkippedItem[] = [];
        const foundIds = new Set<number>();

        for (const row of rows) {
          foundIds.add(Number(row.id));

          if (updates.status === 'Cancelled') {
            const linkedPay = Number(
              (tx
                .prepare(
                  row.job_order_id
                    ? `SELECT COUNT(*) AS c FROM payments WHERE invoice_id = ? OR (job_order_id = ? AND invoice_id IS NULL)`
                    : `SELECT COUNT(*) AS c FROM payments WHERE invoice_id = ?`
                )
                .get(...(row.job_order_id ? [row.id, row.job_order_id] : [row.id])) as { c: number })?.c ?? 0
            );
            if (Number(row.paid_amount) > 0 || linkedPay > 0) {
              skipped.push({
                id: row.id,
                label: row.invoice_number,
                reason: 'Cannot cancel an invoice with recorded payments.',
              });
              continue;
            }
          }

          if (updates.status !== undefined && updates.status !== 'Cancelled' && row.status === 'Cancelled') {
            skipped.push({
              id: row.id,
              label: row.invoice_number,
              reason: 'Cancelled invoices cannot be reopened in bulk.',
            });
            continue;
          }

          const sets: string[] = [];
          const params: Array<string | number | null> = [];

          if (updates.status !== undefined) {
            sets.push('status = ?');
            params.push(updates.status);
          }
          if (updates.due_date !== undefined) {
            sets.push('due_date = ?');
            params.push(updates.due_date);
          }
          if (updates.notes !== undefined) {
            sets.push('notes = ?');
            params.push(mergeNotes(row.notes || '', updates.notes, updates.notes_mode, 1000));
          }
          sets.push("updated_at = datetime('now')");
          params.push(row.id);

          tx.prepare(`UPDATE invoices SET ${sets.join(', ')} WHERE id = ?`).run(...params);
          updatedCodes.push(row.invoice_number);
        }

        for (const id of ids) {
          if (!foundIds.has(id)) skipped.push({ id, label: `#${id}`, reason: 'Invoice not found' });
        }

        if (req.authUser && updatedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            'BULK_UPDATE',
            'Invoice',
            `${updatedCodes.length} records`,
            `Updated ${updatedCodes.slice(0, 15).join(', ')}${updatedCodes.length > 15 ? '…' : ''} [${formatSummary(updates)}]${skipped.length ? ` (skipped ${skipped.length})` : ''}`
          );
        }

        return { updated: updatedCodes.length, skipped };
      });

      if (result.updated === 0 && result.skipped.length > 0) {
        res.status(409).json({
          error: 'No selected invoices could be updated due to payment or status protections.',
          ...result,
        });
        return;
      }
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to bulk update invoices.' });
    }
  });

  router.post('/bulk/invoices/delete', requirePermission('invoices.manage'), (req: Request, res: Response) => {
    const parsed = bulkDeleteSchema.safeParse(req.body);
    if (!parsed.success) { zodErr(res, parsed.error); return; }
    const { ids } = parsed.data;

    try {
      const result = withTransaction((tx) => {
        const deletedCodes: string[] = [];
        const deletedIds: number[] = [];
        const skipped: SkippedItem[] = [];

        for (const id of ids) {
          const existing = tx
            .prepare(`SELECT id, invoice_number, job_order_id, paid_amount, total_amount FROM invoices WHERE id = ?`)
            .get(id) as { id: number; invoice_number: string; job_order_id: number | null; paid_amount: number; total_amount: number } | undefined;
          if (!existing) {
            skipped.push({ id, label: `#${id}`, reason: 'Invoice not found' });
            continue;
          }

          const linkedJoId = existing.job_order_id ? Number(existing.job_order_id) : null;
          const payRow = (linkedJoId
            ? tx
                .prepare(
                  `SELECT COUNT(*) AS c, COALESCE(SUM(amount), 0) AS total FROM payments
                   WHERE invoice_id = ? OR (job_order_id = ? AND invoice_id IS NULL)`
                )
                .get(id, linkedJoId)
            : tx
                .prepare(`SELECT COUNT(*) AS c, COALESCE(SUM(amount), 0) AS total FROM payments WHERE invoice_id = ?`)
                .get(id)) as { c: number; total: number } | undefined;

          const paymentCount = Number(payRow?.c ?? 0);
          const paidTotal = Math.max(Number(payRow?.total ?? 0), Number(existing.paid_amount ?? 0));
          if (paymentCount > 0 || paidTotal > 0) {
            skipped.push({
              id,
              label: existing.invoice_number,
              reason: `Protected: has ${paymentCount} linked payment(s) totaling ${Math.round(paidTotal * 100) / 100}.`,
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
            'BULK_DELETE',
            'Invoice',
            `${deletedCodes.length} records`,
            `Deleted unpaid invoices: ${deletedCodes.slice(0, 15).join(', ')}${deletedCodes.length > 15 ? '…' : ''}${skipped.length ? ` (skipped ${skipped.length} paid)` : ''}`
          );
        }
        return { deleted: deletedIds.length, deletedIds, skipped };
      });

      if (result.deleted === 0 && result.skipped.length > 0) {
        res.status(409).json({
          error: 'No selected invoices could be deleted because they have recorded payments.',
          ...result,
        });
        return;
      }
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to bulk delete invoices.' });
    }
  });

  // ---------------- PAYMENTS (CUSTOMER ACCOUNTS) ----------------
  router.post('/bulk/payments/edit', requirePermission('payments.manage'), (req: Request, res: Response) => {
    const parsed = paymentsBulkEditSchema.safeParse(req.body);
    if (!parsed.success) { zodErr(res, parsed.error); return; }
    const { ids, updates } = parsed.data;

    try {
      const result = withTransaction((tx) => {
        const ph = ids.map(() => '?').join(',');
        const rows = tx
          .prepare(`SELECT id, receipt_number, notes FROM payments WHERE id IN (${ph})`)
          .all(...ids) as Array<{ id: number; receipt_number: string; notes: string }>;

        const updatedCodes: string[] = [];
        const foundIds = new Set<number>();

        for (const row of rows) {
          foundIds.add(Number(row.id));
          const sets: string[] = [];
          const params: Array<string | number | null> = [];
          if (updates.method !== undefined) {
            sets.push('method = ?');
            params.push(updates.method);
          }
          if (updates.payment_date !== undefined) {
            sets.push('payment_date = ?');
            params.push(updates.payment_date);
          }
          if (updates.reference_no !== undefined) {
            sets.push('reference_no = ?');
            params.push(updates.reference_no);
          }
          if (updates.notes !== undefined) {
            sets.push('notes = ?');
            params.push(mergeNotes(row.notes || '', updates.notes, updates.notes_mode, 600));
          }
          params.push(row.id);
          tx.prepare(`UPDATE payments SET ${sets.join(', ')} WHERE id = ?`).run(...params);
          updatedCodes.push(row.receipt_number);
        }

        const skipped: SkippedItem[] = ids
          .filter((id) => !foundIds.has(id))
          .map((id) => ({ id, label: `#${id}`, reason: 'Payment not found' }));

        if (req.authUser && updatedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            'BULK_UPDATE',
            'Payment',
            `${updatedCodes.length} records`,
            `Updated ${updatedCodes.slice(0, 15).join(', ')}${updatedCodes.length > 15 ? '…' : ''} [${formatSummary(updates)}]`
          );
        }
        return { updated: updatedCodes.length, skipped };
      });
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to bulk update payments.' });
    }
  });

  router.post('/bulk/payments/delete', requirePermission('payments.manage'), (req: Request, res: Response) => {
    const parsed = bulkDeleteSchema.safeParse(req.body);
    if (!parsed.success) { zodErr(res, parsed.error); return; }
    const { ids } = parsed.data;

    try {
      const result = withTransaction((tx) => {
        const deletedCodes: string[] = [];
        const deletedIds: number[] = [];
        const skipped: SkippedItem[] = [];

        for (const id of ids) {
          const existing = tx
            .prepare(`SELECT id, receipt_number, invoice_id, job_order_id, payment_type, amount FROM payments WHERE id = ?`)
            .get(id) as
            | { id: number; receipt_number: string; invoice_id: number | null; job_order_id: number | null; payment_type: string; amount: number }
            | undefined;
          if (!existing) {
            skipped.push({ id, label: `#${id}`, reason: 'Payment not found' });
            continue;
          }
          const invId = existing.invoice_id ? Number(existing.invoice_id) : null;
          const joId = existing.job_order_id ? Number(existing.job_order_id) : null;
          tx.prepare(`DELETE FROM payments WHERE id = ?`).run(id);
          recomputeInvoiceAndJobOrderBulk(tx, invId, joId);
          if (joId && existing.payment_type === 'Advance') {
            const advRow = tx
              .prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE job_order_id = ? AND payment_type = 'Advance'`)
              .get(joId) as { s: number } | undefined;
            const advSum = Math.round(Number(advRow?.s ?? 0) * 100) / 100;
            tx.prepare(`UPDATE job_orders SET advance_received = ?, updated_at = datetime('now') WHERE id = ?`).run(advSum, joId);
          }
          deletedCodes.push(existing.receipt_number);
          deletedIds.push(id);
        }

        if (req.authUser && deletedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            'BULK_DELETE',
            'Payment',
            `${deletedCodes.length} records`,
            `Deleted payment receipts and recalculated balances: ${deletedCodes.slice(0, 15).join(', ')}${deletedCodes.length > 15 ? '…' : ''}`
          );
        }
        return { deleted: deletedIds.length, deletedIds, skipped };
      });
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to bulk delete payments.' });
    }
  });

  // ---------------- EXPENSES ----------------
  router.post('/bulk/expenses/edit', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const parsed = expensesBulkEditSchema.safeParse(req.body);
    if (!parsed.success) { zodErr(res, parsed.error); return; }
    const { ids, updates } = parsed.data;

    try {
      const result = withTransaction((tx) => {
        const ph = ids.map(() => '?').join(',');
        const rows = tx
          .prepare(`SELECT id, expense_number, notes FROM expenses WHERE id IN (${ph})`)
          .all(...ids) as Array<{ id: number; expense_number: string; notes: string }>;

        const updatedCodes: string[] = [];
        const foundIds = new Set<number>();
        for (const row of rows) {
          foundIds.add(Number(row.id));
          const sets: string[] = [];
          const params: Array<string | number | null> = [];
          if (updates.category !== undefined) {
            sets.push('category = ?');
            params.push(updates.category);
          }
          if (updates.payment_method !== undefined) {
            sets.push('payment_method = ?');
            params.push(updates.payment_method);
          }
          if (updates.vendor !== undefined) {
            sets.push('vendor = ?');
            params.push(updates.vendor);
          }
          if (updates.expense_date !== undefined) {
            sets.push('expense_date = ?');
            params.push(updates.expense_date);
          }
          if (updates.notes !== undefined) {
            sets.push('notes = ?');
            params.push(mergeNotes(row.notes || '', updates.notes, updates.notes_mode, 600));
          }
          params.push(row.id);
          tx.prepare(`UPDATE expenses SET ${sets.join(', ')} WHERE id = ?`).run(...params);
          updatedCodes.push(row.expense_number);
        }

        const skipped: SkippedItem[] = ids
          .filter((id) => !foundIds.has(id))
          .map((id) => ({ id, label: `#${id}`, reason: 'Expense not found' }));

        if (req.authUser && updatedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            'BULK_UPDATE',
            'Expense',
            `${updatedCodes.length} records`,
            `Updated ${updatedCodes.slice(0, 15).join(', ')}${updatedCodes.length > 15 ? '…' : ''} [${formatSummary(updates)}]`
          );
        }
        return { updated: updatedCodes.length, skipped };
      });
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to bulk update expenses.' });
    }
  });

  router.post('/bulk/expenses/delete', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const parsed = bulkDeleteSchema.safeParse(req.body);
    if (!parsed.success) { zodErr(res, parsed.error); return; }
    const { ids } = parsed.data;

    try {
      const result = withTransaction((tx) => {
        const deletedCodes: string[] = [];
        const deletedIds: number[] = [];
        const skipped: SkippedItem[] = [];
        for (const id of ids) {
          const existing = tx
            .prepare(`SELECT id, expense_number FROM expenses WHERE id = ?`)
            .get(id) as { id: number; expense_number: string } | undefined;
          if (!existing) {
            skipped.push({ id, label: `#${id}`, reason: 'Expense not found' });
            continue;
          }
          tx.prepare(`DELETE FROM expenses WHERE id = ?`).run(id);
          deletedCodes.push(existing.expense_number);
          deletedIds.push(id);
        }
        if (req.authUser && deletedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            'BULK_DELETE',
            'Expense',
            `${deletedCodes.length} records`,
            `Deleted expenses: ${deletedCodes.slice(0, 15).join(', ')}${deletedCodes.length > 15 ? '…' : ''}`
          );
        }
        return { deleted: deletedIds.length, deletedIds, skipped };
      });
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to bulk delete expenses.' });
    }
  });

  // ---------------- SUPPLIERS (SUPPLIER ACCOUNTS) ----------------
  router.post('/bulk/suppliers/edit', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const parsed = suppliersBulkEditSchema.safeParse(req.body);
    if (!parsed.success) { zodErr(res, parsed.error); return; }
    const { ids, updates } = parsed.data;

    try {
      const result = withTransaction((tx) => {
        const ph = ids.map(() => '?').join(',');
        const rows = tx
          .prepare(`SELECT id, supplier_code, notes FROM suppliers WHERE id IN (${ph})`)
          .all(...ids) as Array<{ id: number; supplier_code: string; notes: string }>;

        const updatedCodes: string[] = [];
        const foundIds = new Set<number>();
        for (const row of rows) {
          foundIds.add(Number(row.id));
          const sets: string[] = [];
          const params: Array<string | number | null> = [];
          if (updates.category !== undefined) {
            sets.push('category = ?');
            params.push(updates.category);
          }
          if (updates.is_active !== undefined) {
            sets.push('is_active = ?');
            params.push(updates.is_active);
          }
          if (updates.address !== undefined) {
            sets.push('address = ?');
            params.push(updates.address);
          }
          if (updates.notes !== undefined) {
            sets.push('notes = ?');
            params.push(mergeNotes(row.notes || '', updates.notes, updates.notes_mode, 600));
          }
          params.push(row.id);
          tx.prepare(`UPDATE suppliers SET ${sets.join(', ')} WHERE id = ?`).run(...params);
          updatedCodes.push(row.supplier_code);
        }
        const skipped: SkippedItem[] = ids
          .filter((id) => !foundIds.has(id))
          .map((id) => ({ id, label: `#${id}`, reason: 'Supplier not found' }));
        if (req.authUser && updatedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            'BULK_UPDATE',
            'Supplier',
            `${updatedCodes.length} records`,
            `Updated ${updatedCodes.slice(0, 15).join(', ')}${updatedCodes.length > 15 ? '…' : ''} [${formatSummary(updates)}]`
          );
        }
        return { updated: updatedCodes.length, skipped };
      });
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to bulk update suppliers.' });
    }
  });

  router.post('/bulk/suppliers/delete', requirePermission('expenses.manage'), (req: Request, res: Response) => {
    const parsed = bulkDeleteSchema.safeParse(req.body);
    if (!parsed.success) { zodErr(res, parsed.error); return; }
    const { ids } = parsed.data;

    try {
      const result = withTransaction((tx) => {
        const deletedCodes: string[] = [];
        const deletedIds: number[] = [];
        const skipped: SkippedItem[] = [];
        for (const id of ids) {
          const existing = tx
            .prepare(`SELECT id, supplier_code, name, company_name FROM suppliers WHERE id = ?`)
            .get(id) as { id: number; supplier_code: string; name: string; company_name: string } | undefined;
          if (!existing) {
            skipped.push({ id, label: `#${id}`, reason: 'Supplier not found' });
            continue;
          }
          const purCount = Number((tx.prepare(`SELECT COUNT(*) AS c FROM purchases WHERE supplier_id = ?`).get(id) as { c: number })?.c ?? 0);
          const payCount = Number((tx.prepare(`SELECT COUNT(*) AS c FROM supplier_payments WHERE supplier_id = ?`).get(id) as { c: number })?.c ?? 0);
          if (purCount > 0 || payCount > 0) {
            skipped.push({
              id,
              label: `${existing.supplier_code} — ${existing.company_name || existing.name}`,
              reason: `Protected: ${purCount} purchase(s) and ${payCount} payment(s).`,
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
            'BULK_DELETE',
            'Supplier',
            `${deletedCodes.length} records`,
            `Deleted unlinked suppliers: ${deletedCodes.slice(0, 15).join(', ')}${deletedCodes.length > 15 ? '…' : ''}`
          );
        }
        return { deleted: deletedIds.length, deletedIds, skipped };
      });
      if (result.deleted === 0 && result.skipped.length > 0) {
        res.status(409).json({
          error: 'No selected suppliers could be deleted because they have linked purchase or payment records.',
          ...result,
        });
        return;
      }
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to bulk delete suppliers.' });
    }
  });

  // ---------------- EMPLOYEES ----------------
  router.post('/bulk/employees/edit', requirePermission('employees.manage'), (req: Request, res: Response) => {
    const parsed = employeesBulkEditSchema.safeParse(req.body);
    if (!parsed.success) { zodErr(res, parsed.error); return; }
    const { ids, updates } = parsed.data;

    try {
      const result = withTransaction((tx) => {
        const ph = ids.map(() => '?').join(',');
        const rows = tx
          .prepare(`SELECT id, employee_code, notes FROM employees WHERE id IN (${ph})`)
          .all(...ids) as Array<{ id: number; employee_code: string; notes: string }>;

        const updatedCodes: string[] = [];
        const foundIds = new Set<number>();
        for (const row of rows) {
          foundIds.add(Number(row.id));
          const sets: string[] = [];
          const params: Array<string | number | null> = [];
          if (updates.department !== undefined) {
            sets.push('department = ?');
            params.push(updates.department);
          }
          if (updates.designation !== undefined) {
            sets.push('designation = ?');
            params.push(updates.designation);
          }
          if (updates.salary_type !== undefined) {
            sets.push('salary_type = ?');
            params.push(updates.salary_type);
          }
          if (updates.is_active !== undefined) {
            sets.push('is_active = ?');
            params.push(updates.is_active);
          }
          if (updates.notes !== undefined) {
            sets.push('notes = ?');
            params.push(mergeNotes(row.notes || '', updates.notes, updates.notes_mode, 600));
          }
          params.push(row.id);
          tx.prepare(`UPDATE employees SET ${sets.join(', ')} WHERE id = ?`).run(...params);
          updatedCodes.push(row.employee_code);
        }
        const skipped: SkippedItem[] = ids
          .filter((id) => !foundIds.has(id))
          .map((id) => ({ id, label: `#${id}`, reason: 'Employee not found' }));

        if (req.authUser && updatedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            'BULK_UPDATE',
            'Employee',
            `${updatedCodes.length} records`,
            `Updated ${updatedCodes.slice(0, 15).join(', ')}${updatedCodes.length > 15 ? '…' : ''} [${formatSummary(updates)}]`
          );
        }
        return { updated: updatedCodes.length, skipped };
      });
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to bulk update employees.' });
    }
  });

  router.post('/bulk/employees/delete', requirePermission('employees.manage'), (req: Request, res: Response) => {
    const parsed = bulkDeleteSchema.safeParse(req.body);
    if (!parsed.success) { zodErr(res, parsed.error); return; }
    const { ids } = parsed.data;

    try {
      const result = withTransaction((tx) => {
        const deletedCodes: string[] = [];
        const deletedIds: number[] = [];
        const skipped: SkippedItem[] = [];
        for (const id of ids) {
          const existing = tx
            .prepare(`SELECT id, employee_code, full_name FROM employees WHERE id = ?`)
            .get(id) as { id: number; employee_code: string; full_name: string } | undefined;
          if (!existing) {
            skipped.push({ id, label: `#${id}`, reason: 'Employee not found' });
            continue;
          }
          const salCount = Number((tx.prepare(`SELECT COUNT(*) AS c FROM salary_payments WHERE employee_id = ?`).get(id) as { c: number })?.c ?? 0);
          const attCount = Number((tx.prepare(`SELECT COUNT(*) AS c FROM attendance_records WHERE employee_id = ?`).get(id) as { c: number })?.c ?? 0);
          if (salCount > 0 || attCount > 0) {
            skipped.push({
              id,
              label: `${existing.employee_code} — ${existing.full_name}`,
              reason: `Protected: ${salCount} salary record(s), ${attCount} attendance record(s). Mark Inactive instead.`,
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
            'BULK_DELETE',
            'Employee',
            `${deletedCodes.length} records`,
            `Deleted unlinked employees: ${deletedCodes.slice(0, 15).join(', ')}${deletedCodes.length > 15 ? '…' : ''}`
          );
        }
        return { deleted: deletedIds.length, deletedIds, skipped };
      });
      if (result.deleted === 0 && result.skipped.length > 0) {
        res.status(409).json({
          error: 'No selected employees could be deleted because they have linked salary or attendance records.',
          ...result,
        });
        return;
      }
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to bulk delete employees.' });
    }
  });

  // ---------------- ATTENDANCE ----------------
  router.post(
    '/bulk/attendance/edit',
    requireAnyPermission(['attendance.manage', 'employees.manage']),
    (req: Request, res: Response) => {
      const parsed = attendanceBulkEditSchema.safeParse(req.body);
      if (!parsed.success) { zodErr(res, parsed.error); return; }
      const { ids, updates } = parsed.data;

      try {
        const attendanceDefaults = extractAttendanceSettings(getSettingsMap());
        const result = withTransaction((tx) => {
          const ph = ids.map(() => '?').join(',');
          const rows = tx
            .prepare(
              `SELECT ar.*, e.custom_schedule_enabled, e.shift_start_time, e.shift_end_time,
                      e.break_duration_minutes, e.grace_period_minutes, e.standard_working_hours
               FROM attendance_records ar
               JOIN employees e ON e.id = ar.employee_id
               WHERE ar.id IN (${ph})`
            )
            .all(...ids) as Array<Record<string, unknown>>;

          const updatedIds: number[] = [];
          const foundIds = new Set<number>();
          const editor = req.authUser?.username || 'system';
          const reason = updates.edit_reason || 'Bulk attendance update';

          for (const row of rows) {
            const id = Number(row.id);
            foundIds.add(id);

            const prevStatus = String(row.status);
            const nextStatus = (updates.status ?? prevStatus) as 'Present' | 'Absent' | 'Half Day' | 'Leave' | 'Holiday';
            const nextLeaveType =
              nextStatus === 'Leave'
                ? (updates.leave_type && updates.leave_type !== 'None'
                    ? updates.leave_type
                    : String(row.leave_type || 'Paid') !== 'None'
                      ? (String(row.leave_type) as 'Paid' | 'Unpaid')
                      : 'Paid')
                : 'None';

            const prevCheckIn = String(row.check_in || '');
            const prevCheckOut = String(row.check_out || '');
            const keepTimes = nextStatus === 'Present' || nextStatus === 'Half Day';
            const nextCheckIn = keepTimes && isValidTimeHHMM(prevCheckIn) ? prevCheckIn : '';
            const nextCheckOut = keepTimes && isValidTimeHHMM(prevCheckOut) ? prevCheckOut : '';
            const nextNotes =
              updates.notes !== undefined
                ? mergeNotes(String(row.notes || ''), updates.notes, updates.notes_mode, 400)
                : String(row.notes || '');

            const schedule = resolveEmployeeDutySchedule(row as unknown as EmployeeScheduleLike, attendanceDefaults);
            const metrics = calculateDailyAttendanceMetrics({
              currentStatus: nextStatus,
              checkIn: nextCheckIn,
              checkOut: nextCheckOut,
              schedule,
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

          const skipped: SkippedItem[] = ids
            .filter((id) => !foundIds.has(id))
            .map((id) => ({ id, label: `#${id}`, reason: 'Attendance record not found' }));

          if (req.authUser && updatedIds.length > 0) {
            writeAuditLog(
              req.authUser,
              'BULK_UPDATE',
              'Attendance',
              `${updatedIds.length} records`,
              `Bulk updated attendance records [${formatSummary(updates)}]`
            );
          }
          return { updated: updatedIds.length, skipped };
        });
        res.json(result);
      } catch {
        res.status(500).json({ error: 'Failed to bulk update attendance records.' });
      }
    }
  );

  router.post(
    '/bulk/attendance/delete',
    requireAnyPermission(['attendance.manage', 'employees.manage']),
    (req: Request, res: Response) => {
      const parsed = bulkDeleteSchema.safeParse(req.body);
      if (!parsed.success) { zodErr(res, parsed.error); return; }
      const { ids } = parsed.data;

      try {
        const result = withTransaction((tx) => {
          const deletedIds: number[] = [];
          const skipped: SkippedItem[] = [];
          for (const id of ids) {
            const existing = tx
              .prepare(`SELECT id, employee_id, attendance_date FROM attendance_records WHERE id = ?`)
              .get(id) as { id: number; employee_id: number; attendance_date: string } | undefined;
            if (!existing) {
              skipped.push({ id, label: `#${id}`, reason: 'Attendance record not found' });
              continue;
            }
            tx.prepare(`DELETE FROM attendance_records WHERE id = ?`).run(id);
            deletedIds.push(id);
          }
          if (req.authUser && deletedIds.length > 0) {
            writeAuditLog(
              req.authUser,
              'BULK_DELETE',
              'Attendance',
              `${deletedIds.length} records`,
              `Deleted ${deletedIds.length} attendance record(s)`
            );
          }
          return { deleted: deletedIds.length, deletedIds, skipped };
        });
        res.json(result);
      } catch {
        res.status(500).json({ error: 'Failed to bulk delete attendance records.' });
      }
    }
  );

  // ---------------- SALARIES ----------------
  router.post('/bulk/salaries/edit', requirePermission('salaries.edit'), (req: Request, res: Response) => {
    const parsed = salariesBulkEditSchema.safeParse(req.body);
    if (!parsed.success) { zodErr(res, parsed.error); return; }
    const { ids, updates } = parsed.data;

    try {
      const result = withTransaction((tx) => {
        const ph = ids.map(() => '?').join(',');
        const rows = tx
          .prepare(`SELECT id, notes, month_label, COALESCE(is_locked, 0) AS is_locked FROM salary_payments WHERE id IN (${ph})`)
          .all(...ids) as Array<{ id: number; notes: string; month_label: string; is_locked: number }>;

        const updatedIds: number[] = [];
        const skipped: SkippedItem[] = [];
        const foundIds = new Set<number>();
        for (const row of rows) {
          foundIds.add(Number(row.id));
          if (Number(row.is_locked || 0) === 1) {
            skipped.push({
              id: row.id,
              label: `${row.month_label || `#${row.id}`}`,
              reason: 'Locked payroll record cannot be edited. Unlock it first.',
            });
            continue;
          }
          const sets: string[] = [];
          const params: Array<string | number | null> = [];
          if (updates.payment_method !== undefined) {
            sets.push('payment_method = ?');
            params.push(updates.payment_method);
          }
          if (updates.payment_date !== undefined) {
            sets.push('payment_date = ?');
            params.push(updates.payment_date);
          }
          if (updates.notes !== undefined) {
            sets.push('notes = ?');
            params.push(mergeNotes(row.notes || '', updates.notes, updates.notes_mode, 400));
          }
          params.push(row.id);
          tx.prepare(`UPDATE salary_payments SET ${sets.join(', ')} WHERE id = ?`).run(...params);
          updatedIds.push(row.id);
        }
        for (const id of ids) {
          if (!foundIds.has(id)) {
            skipped.push({ id, label: `#${id}`, reason: 'Salary record not found' });
          }
        }

        if (req.authUser && updatedIds.length > 0) {
          writeAuditLog(
            req.authUser,
            'BULK_UPDATE',
            'SalaryPayment',
            `${updatedIds.length} records`,
            `Bulk updated salary records [${formatSummary(updates)}]`
          );
        }
        return { updated: updatedIds.length, skipped };
      });
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to bulk update salary records.' });
    }
  });

  router.post('/bulk/salaries/delete', requirePermission('salaries.edit'), (req: Request, res: Response) => {
    const parsed = bulkDeleteSchema.safeParse(req.body);
    if (!parsed.success) { zodErr(res, parsed.error); return; }
    const { ids } = parsed.data;

    try {
      const result = withTransaction((tx) => {
        const deletedIds: number[] = [];
        const skipped: SkippedItem[] = [];
        for (const id of ids) {
          const existing = tx
            .prepare(
              `SELECT sp.id, sp.month_label, sp.amount, sp.status, COALESCE(sp.is_locked, 0) AS is_locked, e.full_name
               FROM salary_payments sp JOIN employees e ON e.id = sp.employee_id
               WHERE sp.id = ?`
            )
            .get(id) as { id: number; month_label: string; amount: number; status: string; is_locked: number; full_name: string } | undefined;
          if (!existing) {
            skipped.push({ id, label: `#${id}`, reason: 'Salary record not found' });
            continue;
          }
          if (Number(existing.is_locked || 0) === 1) {
            skipped.push({
              id,
              label: `${existing.full_name} (${existing.month_label})`,
              reason: 'Locked payroll record cannot be deleted. Unlock it first.',
            });
            continue;
          }
          if (Number(existing.amount || 0) > 0 || existing.status === 'Paid') {
            skipped.push({
              id,
              label: `${existing.full_name} (${existing.month_label})`,
              reason: `Protected: disbursed salary record (${existing.amount}). Paid payroll records cannot be bulk deleted.`,
            });
            continue;
          }
          tx.prepare(`DELETE FROM salary_payments WHERE id = ?`).run(id);
          deletedIds.push(id);
        }
        if (req.authUser && deletedIds.length > 0) {
          writeAuditLog(
            req.authUser,
            'BULK_DELETE',
            'SalaryPayment',
            `${deletedIds.length} records`,
            `Deleted ${deletedIds.length} unpaid salary record(s)`
          );
        }
        return { deleted: deletedIds.length, deletedIds, skipped };
      });
      if (result.deleted === 0 && result.skipped.length > 0) {
        res.status(409).json({
          error: 'No selected salary records could be deleted because paid payroll entries are protected.',
          ...result,
        });
        return;
      }
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to bulk delete salary records.' });
    }
  });

  // ---------------- ITEMS (PRODUCTS) ----------------
  router.post('/bulk/products/edit', requirePermission('settings.manage'), (req: Request, res: Response) => {
    const parsed = productsBulkEditSchema.safeParse(req.body);
    if (!parsed.success) { zodErr(res, parsed.error); return; }
    const { ids, updates } = parsed.data;

    try {
      const result = withTransaction((tx) => {
        if (updates.category_id !== undefined && updates.category_id !== null) {
          const cat = tx.prepare(`SELECT id FROM product_categories WHERE id = ?`).get(updates.category_id);
          if (!cat) throw new Error('CATEGORY_NOT_FOUND');
        }

        const ph = ids.map(() => '?').join(',');
        const rows = tx
          .prepare(`SELECT id, code FROM products WHERE id IN (${ph})`)
          .all(...ids) as Array<{ id: number; code: string }>;

        const updatedCodes: string[] = [];
        const foundIds = new Set<number>();

        for (const row of rows) {
          foundIds.add(Number(row.id));
          const sets: string[] = [];
          const params: Array<string | number | null> = [];
          if (updates.category_id !== undefined) {
            sets.push('category_id = ?');
            params.push(updates.category_id);
          }
          if (updates.unit !== undefined) {
            sets.push('unit = ?');
            params.push(updates.unit);
          }
          if (updates.base_rate !== undefined) {
            sets.push('base_rate = ?');
            params.push(updates.base_rate);
          }
          if (updates.default_paper_type !== undefined) {
            sets.push('default_paper_type = ?');
            params.push(updates.default_paper_type);
          }
          if (updates.default_gsm !== undefined) {
            sets.push('default_gsm = ?');
            params.push(updates.default_gsm);
          }
          if (updates.default_paper_size !== undefined) {
            sets.push('default_paper_size = ?');
            params.push(updates.default_paper_size);
          }
          if (updates.default_colour !== undefined) {
            sets.push('default_colour = ?');
            params.push(updates.default_colour);
          }
          if (updates.default_finishing !== undefined) {
            sets.push('default_finishing = ?');
            params.push(updates.default_finishing);
          }
          if (updates.default_printing_sides !== undefined) {
            sets.push('default_printing_sides = ?');
            params.push(updates.default_printing_sides);
          }
          if (updates.is_active !== undefined) {
            sets.push('is_active = ?');
            params.push(updates.is_active);
          }
          params.push(row.id);
          tx.prepare(`UPDATE products SET ${sets.join(', ')} WHERE id = ?`).run(...params);
          updatedCodes.push(row.code);
        }

        const skipped: SkippedItem[] = ids
          .filter((id) => !foundIds.has(id))
          .map((id) => ({ id, label: `#${id}`, reason: 'Product not found' }));

        if (req.authUser && updatedCodes.length > 0) {
          writeAuditLog(
            req.authUser,
            'BULK_UPDATE',
            'Product',
            `${updatedCodes.length} records`,
            `Updated ${updatedCodes.slice(0, 15).join(', ')}${updatedCodes.length > 15 ? '…' : ''} [${formatSummary(updates)}]`
          );
        }
        return { updated: updatedCodes.length, skipped };
      });
      res.json(result);
    } catch (err) {
      if (err instanceof Error && err.message === 'CATEGORY_NOT_FOUND') {
        res.status(404).json({ error: 'Selected product category does not exist.' });
        return;
      }
      res.status(500).json({ error: 'Failed to bulk update products.' });
    }
  });

  router.post('/bulk/products/delete', requirePermission('settings.manage'), (req: Request, res: Response) => {
    const parsed = bulkDeleteSchema.safeParse(req.body);
    if (!parsed.success) { zodErr(res, parsed.error); return; }
    const { ids } = parsed.data;

    try {
      const result = withTransaction((tx) => {
        const deletedCodes: string[] = [];
        const deletedIds: number[] = [];
        const skipped: SkippedItem[] = [];

        for (const id of ids) {
          const existing = tx
            .prepare(`SELECT id, code, name FROM products WHERE id = ?`)
            .get(id) as { id: number; code: string; name: string } | undefined;
          if (!existing) {
            skipped.push({ id, label: `#${id}`, reason: 'Product not found' });
            continue;
          }
          const linkedOrders = Number((tx.prepare(`SELECT COUNT(*) AS c FROM job_orders WHERE product_id = ?`).get(id) as { c: number })?.c ?? 0);
          const linkedItems = Number((tx.prepare(`SELECT COUNT(*) AS c FROM job_order_items WHERE product_id = ?`).get(id) as { c: number })?.c ?? 0);
          const linkedInvItems = Number((tx.prepare(`SELECT COUNT(*) AS c FROM invoice_items WHERE product_id = ?`).get(id) as { c: number })?.c ?? 0);

          if (linkedOrders > 0 || linkedItems > 0 || linkedInvItems > 0) {
            skipped.push({
              id,
              label: `${existing.code} — ${existing.name}`,
              reason: `Protected: used in ${linkedOrders} order(s), ${linkedItems} order item(s), ${linkedInvItems} invoice item(s).`,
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
            'BULK_DELETE',
            'Product',
            `${deletedCodes.length} records`,
            `Deleted unused products: ${deletedCodes.slice(0, 15).join(', ')}${deletedCodes.length > 15 ? '…' : ''}`
          );
        }
        return { deleted: deletedIds.length, deletedIds, skipped };
      });
      if (result.deleted === 0 && result.skipped.length > 0) {
        res.status(409).json({
          error: 'No selected products could be deleted because they are used in existing job orders or invoices.',
          ...result,
        });
        return;
      }
      res.json(result);
    } catch {
      res.status(500).json({ error: 'Failed to bulk delete products.' });
    }
  });
}
