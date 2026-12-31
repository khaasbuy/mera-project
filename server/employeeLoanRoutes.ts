import crypto from 'node:crypto';
import type { Request, Response, Router } from 'express';
import { getDb, withTransaction, writeAuditLog, type SQLiteDatabase } from './db';
import { requireAnyPermission } from './auth';
import {
  employeeLoanAdjustSchema,
  employeeLoanCreateSchema,
  employeeLoanRepaymentSchema,
  employeeLoanReverseSchema,
} from './validation';

function round2(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

function parseId(raw: unknown): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function hasAnyPerm(req: Request, codes: string[]): boolean {
  const u = req.authUser;
  if (!u) return false;
  if (u.role_name === 'Administrator') return true;
  return codes.some((c) => u.permissions.includes(c));
}

function getLinkedEmployeeId(req: Request): number | null {
  const u = req.authUser;
  if (!u) return null;
  const row = getDb()
    .prepare(`SELECT id FROM employees WHERE linked_user_id = ? LIMIT 1`)
    .get(u.id) as { id: number } | undefined;
  return row ? Number(row.id) : null;
}

function assertSelfOrPerm(req: Request, res: Response, empId: number, perms: string[]): boolean {
  if (hasAnyPerm(req, perms)) return true;
  const linkedId = getLinkedEmployeeId(req);
  if (linkedId && linkedId === empId) return true;
  res.status(403).json({ error: 'Permission denied: you can only access your own employee record.' });
  return false;
}

function makeCode(prefix: string, dateIso: string): string {
  const yr = /^\d{4}/.test(dateIso) ? dateIso.slice(0, 4) : String(new Date().getFullYear());
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${yr}-${suffix}`;
}

function computeNextExpectedDate(issueDate: string): string {
  const dt = new Date(`${issueDate}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return issueDate;
  const next = new Date(dt.getTime());
  next.setUTCMonth(next.getUTCMonth() + 1);
  return next.toISOString().slice(0, 10);
}

export interface ActiveLoanRow {
  id: number;
  loan_code: string;
  employee_id: number;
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

export function getEmployeeActiveLoan(db: SQLiteDatabase, empId: number): ActiveLoanRow | null {
  const row = db
    .prepare(
      `SELECT * FROM employee_loans
       WHERE employee_id = ? AND status = 'Active'
       LIMIT 1`
    )
    .get(empId) as ActiveLoanRow | undefined;
  return row || null;
}

export function computeLoanReconciliation(db: SQLiteDatabase, empId: number) {
  const loanAgg = db
    .prepare(
      `SELECT COALESCE(SUM(outstanding_balance), 0) AS bal
       FROM employee_loans WHERE employee_id = ?`
    )
    .get(empId) as { bal?: number } | undefined;
  const drAgg = db
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) AS total
       FROM accounting_journal_entries
       WHERE employee_id = ? AND debit_account = 'Employee Loan Receivable'`
    )
    .get(empId) as { total?: number } | undefined;
  const crAgg = db
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) AS total
       FROM accounting_journal_entries
       WHERE employee_id = ? AND credit_account = 'Employee Loan Receivable'`
    )
    .get(empId) as { total?: number } | undefined;

  const loanBalance = round2(Number(loanAgg?.bal || 0));
  const receivableBalance = round2(Number(drAgg?.total || 0) - Number(crAgg?.total || 0));
  return {
    loan_balance: loanBalance,
    receivable_ledger_balance: receivableBalance,
    matches: Math.abs(loanBalance - receivableBalance) < 0.01,
  };
}

/**
 * Applies a Salary Deduction loan recovery ONLY when salary payment is confirmed.
 * Must be called inside an open SQLite transaction so payroll, loan balance,
 * loan transaction history, and accounting journal update atomically.
 *
 * Guarantees:
 * - Never deducts more than the loan's outstanding balance.
 * - Never creates duplicate deductions for the same (loan_id, salary_id).
 * - Automatically marks loan Completed when balance reaches 0.
 */
export function applyLoanDeductionForConfirmedSalary(
  tx: SQLiteDatabase,
  params: {
    employeeId: number;
    salaryId: number;
    monthLabel: string;
    paymentDate: string;
    requestedAmount: number;
    loanId?: number | null;
    actor: string;
  }
): { applied: boolean; alreadyDeducted: boolean; loanId: number | null; amount: number; remainingBalance: number | null } {
  const existingForSalary = tx
    .prepare(
      `SELECT id, loan_id, amount FROM employee_loan_transactions
       WHERE related_salary_id = ? AND tx_type = 'Salary Deduction' AND is_reversed = 0
       LIMIT 1`
    )
    .get(params.salaryId) as { id: number; loan_id: number; amount: number } | undefined;

  if (existingForSalary) {
    const curLoan = tx
      .prepare(`SELECT outstanding_balance FROM employee_loans WHERE id = ?`)
      .get(existingForSalary.loan_id) as { outstanding_balance: number } | undefined;
    return {
      applied: false,
      alreadyDeducted: true,
      loanId: Number(existingForSalary.loan_id),
      amount: round2(Number(existingForSalary.amount || 0)),
      remainingBalance: curLoan ? round2(Number(curLoan.outstanding_balance || 0)) : null,
    };
  }

  const reqAmt = round2(Math.max(0, Number(params.requestedAmount || 0)));
  if (reqAmt <= 0) {
    return { applied: false, alreadyDeducted: false, loanId: null, amount: 0, remainingBalance: null };
  }

  const loan = params.loanId
    ? (tx
        .prepare(`SELECT * FROM employee_loans WHERE id = ? AND employee_id = ? AND status = 'Active'`)
        .get(params.loanId, params.employeeId) as ActiveLoanRow | undefined)
    : (tx
        .prepare(`SELECT * FROM employee_loans WHERE employee_id = ? AND status = 'Active' LIMIT 1`)
        .get(params.employeeId) as ActiveLoanRow | undefined);

  if (!loan) {
    return { applied: false, alreadyDeducted: false, loanId: null, amount: 0, remainingBalance: null };
  }

  const outstanding = round2(Math.max(0, Number(loan.outstanding_balance || 0)));
  if (outstanding <= 0) {
    return { applied: false, alreadyDeducted: false, loanId: loan.id, amount: 0, remainingBalance: 0 };
  }

  const deductAmt = round2(Math.min(reqAmt, outstanding));
  const nextRepaid = round2(Number(loan.total_repaid || 0) + deductAmt);
  const rawNextBalance = round2(outstanding - deductAmt);
  const nextBalance = rawNextBalance <= 0.005 ? 0 : rawNextBalance;
  const nextStatus: 'Active' | 'Completed' = nextBalance === 0 ? 'Completed' : 'Active';

  const journalRef = makeCode('JR-LS', params.paymentDate);
  const journalInfo = tx
    .prepare(
      `INSERT INTO accounting_journal_entries (
         journal_ref, entry_date, source_type, source_id, employee_id,
         debit_account, credit_account, amount, description, created_by
       ) VALUES (?, ?, 'EmployeeLoanSalaryDeduction', ?, ?, 'Salaries Payable', 'Employee Loan Receivable', ?, ?, ?)`
    )
    .run(
      journalRef,
      params.paymentDate,
      params.salaryId,
      params.employeeId,
      deductAmt,
      `Loan installment recovered from salary (${params.monthLabel}) — ${loan.loan_code}`,
      params.actor
    );
  const journalId = Number(journalInfo.lastInsertRowid);

  tx.prepare(
    `UPDATE employee_loans
     SET total_repaid = ?, outstanding_balance = ?, status = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(nextRepaid, nextBalance, nextStatus, loan.id);

  const txRef = `LOAN-SAL-${loan.id}-${params.salaryId}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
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
    `Salary Deduction — ${params.monthLabel} (${loan.loan_code})`,
    nextStatus === 'Completed' ? 'Final installment — loan completed.' : '',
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
    remainingBalance: nextBalance,
  };
}

export function registerEmployeeLoanRoutes(router: Router): void {
  // ---------------- SHOP CASHBOOK (Loan & Cash Ledger Read) ----------------
  router.get(
    '/cashbook',
    requireAnyPermission(['reports.view', 'salaries.view', 'salaries.edit', 'expenses.manage']),
    (req: Request, res: Response) => {
      const db = getDb();
      const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || '')) ? String(req.query.from) : '2000-01-01';
      const to = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to || '')) ? String(req.query.to) : '2099-12-31';
      const empId = parseId(req.query.employee_id);

      const entries = empId
        ? db
            .prepare(
              `SELECT cb.*, e.employee_code, e.full_name AS employee_name
               FROM cashbook_entries cb
               LEFT JOIN employees e ON e.id = cb.employee_id
               WHERE cb.entry_date BETWEEN ? AND ? AND cb.employee_id = ?
               ORDER BY cb.entry_date DESC, cb.id DESC`
            )
            .all(from, to, empId)
        : db
            .prepare(
              `SELECT cb.*, e.employee_code, e.full_name AS employee_name
               FROM cashbook_entries cb
               LEFT JOIN employees e ON e.id = cb.employee_id
               WHERE cb.entry_date BETWEEN ? AND ?
               ORDER BY cb.entry_date DESC, cb.id DESC`
            )
            .all(from, to);

      let totalCashIn = 0;
      let totalCashOut = 0;
      for (const r of entries as Array<{ direction: string; amount: number }>) {
        if (r.direction === 'Cash In') totalCashIn = round2(totalCashIn + Number(r.amount || 0));
        else totalCashOut = round2(totalCashOut + Number(r.amount || 0));
      }
      const totalReceivable = Number(
        (db.prepare(`SELECT COALESCE(SUM(outstanding_balance), 0) AS s FROM employee_loans WHERE status = 'Active'`).get() as { s?: number } | undefined)?.s ?? 0
      );

      res.json({
        entries,
        summary: {
          total_cash_in: totalCashIn,
          total_cash_out: totalCashOut,
          net_cash_flow: round2(totalCashIn - totalCashOut),
          total_loan_receivable: round2(totalReceivable),
        },
      });
    }
  );

  // ---------------- EMPLOYEE LOAN DASHBOARD ----------------
  router.get('/employees/:id/loans', (req: Request, res: Response) => {
    const empId = parseId(req.params.id);
    if (!empId) { res.status(400).json({ error: 'Invalid employee ID' }); return; }
    if (!assertSelfOrPerm(req, res, empId, ['employees.manage', 'salaries.view', 'salaries.edit', 'salaries.approve'])) return;

    const db = getDb();
    const emp = db
      .prepare(`SELECT id, employee_code, full_name, monthly_salary FROM employees WHERE id = ?`)
      .get(empId) as { id: number; employee_code: string; full_name: string; monthly_salary: number } | undefined;
    if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }

    const loans = db
      .prepare(
        `SELECT l.*, e.employee_code, e.full_name AS employee_name
         FROM employee_loans l
         JOIN employees e ON e.id = l.employee_id
         WHERE l.employee_id = ?
         ORDER BY CASE WHEN l.status = 'Active' THEN 0 ELSE 1 END, l.issue_date DESC, l.id DESC`
      )
      .all(empId) as unknown as ActiveLoanRow[];

    const activeLoan = loans.find((l) => l.status === 'Active') || null;
    const latestLoan = activeLoan || loans[0] || null;

    const rawFrom = String(req.query.from || '').trim();
    const rawTo = String(req.query.to || '').trim();
    const from = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom) ? rawFrom : '';
    const to = /^\d{4}-\d{2}-\d{2}$/.test(rawTo) ? rawTo : '';

    const txWhere: string[] = ['t.employee_id = ?'];
    const txParams: Array<string | number> = [empId];
    if (from) { txWhere.push('t.tx_date >= ?'); txParams.push(from); }
    if (to) { txWhere.push('t.tx_date <= ?'); txParams.push(to); }

    const transactions = db
      .prepare(
        `SELECT t.*, l.loan_code
         FROM employee_loan_transactions t
         JOIN employee_loans l ON l.id = t.loan_id
         WHERE ${txWhere.join(' AND ')}
         ORDER BY t.tx_date DESC, t.id DESC`
      )
      .all(...txParams);

    const cashbookEntries = db
      .prepare(
        `SELECT * FROM cashbook_entries
         WHERE employee_id = ? AND reference_type LIKE 'employee_loan%'
         ORDER BY entry_date DESC, id DESC`
      )
      .all(empId);

    const journalEntries = db
      .prepare(
        `SELECT * FROM accounting_journal_entries
         WHERE employee_id = ?
         ORDER BY entry_date DESC, id DESC`
      )
      .all(empId);

    const totalLoanAmount = activeLoan
      ? round2(Number(activeLoan.loan_amount || 0))
      : latestLoan
        ? round2(Number(latestLoan.loan_amount || 0))
        : 0;
    const totalRepaid = activeLoan
      ? round2(Number(activeLoan.total_repaid || 0))
      : latestLoan
        ? round2(Number(latestLoan.total_repaid || 0))
        : 0;
    const remainingBalance = activeLoan
      ? round2(Number(activeLoan.outstanding_balance || 0))
      : 0;
    const monthlyInstallment = activeLoan
      ? round2(Math.min(Number(activeLoan.monthly_installment || 0), remainingBalance))
      : 0;
    const progressPercent =
      totalLoanAmount > 0 ? Math.min(100, Math.max(0, Math.round((totalRepaid / totalLoanAmount) * 100))) : 0;

    // Next expected installment date: based on count of non-reversed Salary Deductions after issue_date
    let nextExpected: string | null = null;
    if (activeLoan) {
      const paidInstallments = Number(
        (
          db
            .prepare(
              `SELECT COUNT(*) AS c FROM employee_loan_transactions
               WHERE loan_id = ? AND tx_type = 'Salary Deduction' AND is_reversed = 0`
            )
            .get(activeLoan.id) as { c?: number } | undefined
        )?.c ?? 0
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
        status: activeLoan ? 'Active' : loans.length > 0 ? 'Completed' : 'None',
        progress_percent: activeLoan ? progressPercent : loans.length > 0 ? 100 : 0,
        issue_date: latestLoan?.issue_date || null,
        next_expected_installment: nextExpected,
        active_loan_count: loans.filter((l) => l.status === 'Active').length,
        completed_loan_count: loans.filter((l) => l.status === 'Completed').length,
      },
      transactions,
      cashbook_entries: cashbookEntries,
      journal_entries: journalEntries,
      accounting_reconciliation: reconciliation,
    });
  });

  // ---------------- ISSUE NEW LOAN ----------------
  router.post(
    '/employees/:id/loans',
    requireAnyPermission(['employees.manage', 'salaries.edit', 'salaries.approve']),
    (req: Request, res: Response) => {
      const empId = parseId(req.params.id);
      if (!empId) { res.status(400).json({ error: 'Invalid employee ID' }); return; }
      const parsed = employeeLoanCreateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid loan details.' });
        return;
      }

      const d = parsed.data;
      const loanAmount = round2(d.loan_amount);
      const installment = round2(d.monthly_installment);
      if (installment > loanAmount) {
        res.status(400).json({ error: 'Monthly installment cannot exceed total loan amount.' });
        return;
      }

      const db = getDb();
      const emp = db
        .prepare(`SELECT id, employee_code, full_name FROM employees WHERE id = ?`)
        .get(empId) as { id: number; employee_code: string; full_name: string } | undefined;
      if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }

      const existingActive = getEmployeeActiveLoan(db, empId);
      if (existingActive) {
        res.status(409).json({
          error: `${emp.full_name} already has an active loan (${existingActive.loan_code}) with remaining balance ${existingActive.outstanding_balance}. Settle it before issuing a new loan.`,
        });
        return;
      }

      const actor = req.authUser?.username || 'system';
      const loanCode = makeCode('LN', d.issue_date);
      const cbCode = makeCode('CB', d.issue_date);
      const jrRef = makeCode('JR-LI', d.issue_date);

      try {
        const createdLoan = withTransaction((tx) => {
          const cbInfo = tx
            .prepare(
              `INSERT INTO cashbook_entries (
                 entry_code, entry_date, direction, category, amount, payment_method,
                 reference_type, employee_id, description, notes, created_by
               ) VALUES (?, ?, 'Cash Out', 'Employee Loan Issued', ?, ?, 'employee_loan_issue', ?, ?, ?, ?)`
            )
            .run(
              cbCode,
              d.issue_date,
              loanAmount,
              d.payment_method,
              empId,
              `Loan issued to ${emp.full_name} (${loanCode})${d.reason ? ` — ${d.reason}` : ''}`,
              d.notes,
              actor
            );
          const cashbookId = Number(cbInfo.lastInsertRowid);

          const loanInfo = tx
            .prepare(
              `INSERT INTO employee_loans (
                 loan_code, employee_id, loan_amount, monthly_installment,
                 total_repaid, outstanding_balance, issue_date, reason, notes,
                 payment_method, status, cashbook_entry_id, created_by
               ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 'Active', ?, ?)`
            )
            .run(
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

          const jrInfo = tx
            .prepare(
              `INSERT INTO accounting_journal_entries (
                 journal_ref, entry_date, source_type, source_id, employee_id,
                 debit_account, credit_account, amount, description, created_by
               ) VALUES (?, ?, 'EmployeeLoanIssued', ?, ?, 'Employee Loan Receivable', 'Cash', ?, ?, ?)`
            )
            .run(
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
            d.reason ? `Loan Issued — ${d.reason}` : `Loan Issued (${loanCode})`,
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
            'CREATE',
            'EmployeeLoan',
            loanCode,
            `Issued interest-free loan of ${loanAmount} (installment ${installment}/month) to ${emp.full_name} via ${d.payment_method}`
          );
        }
        res.status(201).json({ loan: createdLoan });
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.includes('idx_employee_loans_one_active') || msg.includes('UNIQUE')) {
          res.status(409).json({
            error: `${emp.full_name} already has an active loan. Settle the existing loan before issuing a new one.`,
          });
          return;
        }
        res.status(500).json({ error: 'Failed to issue employee loan.' });
      }
    }
  );

  // ---------------- RECORD MANUAL CASH REPAYMENT ----------------
  router.post(
    '/employees/:id/loans/:loanId/repayments',
    requireAnyPermission(['employees.manage', 'salaries.edit', 'salaries.approve']),
    (req: Request, res: Response) => {
      const empId = parseId(req.params.id);
      const loanId = parseId(req.params.loanId);
      if (!empId || !loanId) { res.status(400).json({ error: 'Invalid employee or loan ID' }); return; }

      const parsed = employeeLoanRepaymentSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid repayment details.' });
        return;
      }

      const d = parsed.data;
      const repayAmount = round2(d.amount);
      const db = getDb();
      const emp = db
        .prepare(`SELECT id, full_name FROM employees WHERE id = ?`)
        .get(empId) as { id: number; full_name: string } | undefined;
      if (!emp) { res.status(404).json({ error: 'Employee not found' }); return; }

      const loan = db
        .prepare(`SELECT * FROM employee_loans WHERE id = ? AND employee_id = ?`)
        .get(loanId, empId) as ActiveLoanRow | undefined;
      if (!loan) { res.status(404).json({ error: 'Loan record not found' }); return; }
      if (loan.status !== 'Active' || Number(loan.outstanding_balance || 0) <= 0) {
        res.status(409).json({ error: 'This loan is already fully repaid and completed.' });
        return;
      }
      if (repayAmount > round2(Number(loan.outstanding_balance || 0)) + 0.001) {
        res.status(400).json({
          error: `Repayment amount (${repayAmount}) cannot exceed remaining balance (${round2(loan.outstanding_balance)}).`,
        });
        return;
      }

      const actor = req.authUser?.username || 'system';
      const cbCode = makeCode('CB', d.repayment_date);
      const jrRef = makeCode('JR-LR', d.repayment_date);
      const txRef = `LOAN-CASH-${loanId}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

      try {
        const result = withTransaction((tx) => {
          const fresh = tx
            .prepare(`SELECT * FROM employee_loans WHERE id = ? AND employee_id = ?`)
            .get(loanId, empId) as unknown as ActiveLoanRow;
          const freshBal = round2(Number(fresh.outstanding_balance || 0));
          if (repayAmount > freshBal + 0.001) {
            throw new Error(`EXCEEDS_BALANCE:${freshBal}`);
          }
          const nextRepaid = round2(Number(fresh.total_repaid || 0) + repayAmount);
          const rawBal = round2(freshBal - repayAmount);
          const nextBal = rawBal <= 0.005 ? 0 : rawBal;
          const nextStatus: 'Active' | 'Completed' = nextBal === 0 ? 'Completed' : 'Active';

          const cbInfo = tx
            .prepare(
              `INSERT INTO cashbook_entries (
                 entry_code, entry_date, direction, category, amount, payment_method,
                 reference_type, reference_id, employee_id, description, notes, created_by
               ) VALUES (?, ?, 'Cash In', 'Employee Loan Repayment', ?, ?, 'employee_loan_repayment', ?, ?, ?, ?, ?)`
            )
            .run(
              cbCode,
              d.repayment_date,
              repayAmount,
              d.payment_method,
              loanId,
              empId,
              `${d.description || 'Cash repayment'} — ${emp.full_name} (${fresh.loan_code})`,
              d.notes,
              actor
            );
          const cashbookId = Number(cbInfo.lastInsertRowid);

          const jrInfo = tx
            .prepare(
              `INSERT INTO accounting_journal_entries (
                 journal_ref, entry_date, source_type, source_id, employee_id,
                 debit_account, credit_account, amount, description, created_by
               ) VALUES (?, ?, 'EmployeeLoanCashRepayment', ?, ?, 'Cash', 'Employee Loan Receivable', ?, ?, ?)`
            )
            .run(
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

          const txInfo = tx
            .prepare(
              `INSERT INTO employee_loan_transactions (
                 tx_ref, loan_id, employee_id, tx_date, tx_type, amount, payment_method,
                 description, notes, balance_after, related_cashbook_id, related_journal_id, created_by
               ) VALUES (?, ?, ?, ?, 'Cash Repayment', ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              txRef,
              loanId,
              empId,
              d.repayment_date,
              repayAmount,
              d.payment_method,
              d.description || 'Manual cash repayment',
              d.notes,
              nextBal,
              cashbookId,
              journalId,
              actor
            );

          return {
            loan: tx.prepare(`SELECT * FROM employee_loans WHERE id = ?`).get(loanId),
            transaction: tx.prepare(`SELECT * FROM employee_loan_transactions WHERE id = ?`).get(Number(txInfo.lastInsertRowid)),
          };
        });

        if (req.authUser) {
          writeAuditLog(
            req.authUser,
            'PAYMENT',
            'EmployeeLoan',
            loan.loan_code,
            `Recorded cash repayment of ${repayAmount} from ${emp.full_name} via ${d.payment_method}`
          );
        }
        res.status(201).json(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.startsWith('EXCEEDS_BALANCE:')) {
          res.status(400).json({ error: `Repayment amount exceeds remaining balance (${msg.split(':')[1]}).` });
          return;
        }
        res.status(500).json({ error: 'Failed to record loan repayment.' });
      }
    }
  );

  // ---------------- ADJUST MONTHLY INSTALLMENT ----------------
  router.post(
    '/employees/:id/loans/:loanId/adjust-installment',
    requireAnyPermission(['employees.manage', 'salaries.edit', 'salaries.approve']),
    (req: Request, res: Response) => {
      const empId = parseId(req.params.id);
      const loanId = parseId(req.params.loanId);
      if (!empId || !loanId) { res.status(400).json({ error: 'Invalid employee or loan ID' }); return; }

      const parsed = employeeLoanAdjustSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid installment adjustment.' });
        return;
      }

      const d = parsed.data;
      const newInst = round2(d.monthly_installment);
      const db = getDb();
      const loan = db
        .prepare(`SELECT * FROM employee_loans WHERE id = ? AND employee_id = ?`)
        .get(loanId, empId) as ActiveLoanRow | undefined;
      if (!loan) { res.status(404).json({ error: 'Loan record not found' }); return; }
      if (loan.status !== 'Active') {
        res.status(409).json({ error: 'Cannot adjust installment on a completed loan.' });
        return;
      }
      if (newInst > round2(Number(loan.loan_amount || 0))) {
        res.status(400).json({ error: 'Monthly installment cannot exceed the original loan amount.' });
        return;
      }

      const actor = req.authUser?.username || 'system';
      const effDate = d.effective_date || new Date().toISOString().slice(0, 10);
      const oldInst = round2(Number(loan.monthly_installment || 0));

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
          `LOAN-ADJ-${loanId}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
          loanId,
          empId,
          effDate,
          newInst,
          `Installment changed: ${oldInst} -> ${newInst} (${d.reason})`,
          d.notes,
          round2(Number(loan.outstanding_balance || 0)),
          actor
        );
        return tx.prepare(`SELECT * FROM employee_loans WHERE id = ?`).get(loanId);
      });

      if (req.authUser) {
        writeAuditLog(req.authUser, 'UPDATE', 'EmployeeLoan', loan.loan_code, `Adjusted installment ${oldInst} -> ${newInst}: ${d.reason}`);
      }
      res.json({ loan: updated });
    }
  );

  // ---------------- REVERSE CONFIRMED TRANSACTION (NO DELETE!) ----------------
  router.post(
    '/employees/:id/loans/:loanId/transactions/:txId/reverse',
    requireAnyPermission(['employees.manage', 'salaries.approve']),
    (req: Request, res: Response) => {
      const empId = parseId(req.params.id);
      const loanId = parseId(req.params.loanId);
      const txId = parseId(req.params.txId);
      if (!empId || !loanId || !txId) { res.status(400).json({ error: 'Invalid ID parameter' }); return; }

      const parsed = employeeLoanReverseSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Please provide a reversal reason.' });
        return;
      }

      const db = getDb();
      const orig = db
        .prepare(`SELECT * FROM employee_loan_transactions WHERE id = ? AND loan_id = ? AND employee_id = ?`)
        .get(txId, loanId, empId) as Record<string, unknown> | undefined;
      if (!orig) { res.status(404).json({ error: 'Loan transaction not found' }); return; }
      if (Number(orig.is_reversed || 0) === 1) {
        res.status(409).json({ error: 'This transaction has already been reversed.' });
        return;
      }
      if (orig.tx_type === 'Installment Adjustment') {
        res.status(400).json({ error: 'Installment adjustment notes cannot be reversed; record a new adjustment instead.' });
        return;
      }
      if (orig.tx_type === 'Loan Issued') {
        const activeRepays = Number(
          (
            db
              .prepare(
                `SELECT COUNT(*) AS c FROM employee_loan_transactions
                 WHERE loan_id = ? AND tx_type IN ('Salary Deduction', 'Cash Repayment') AND is_reversed = 0`
              )
              .get(loanId) as { c?: number } | undefined
          )?.c ?? 0
        );
        if (activeRepays > 0) {
          res.status(409).json({ error: 'Reverse all repayments on this loan before reversing the loan issuance.' });
          return;
        }
      }

      const loan = db.prepare(`SELECT * FROM employee_loans WHERE id = ?`).get(loanId) as unknown as ActiveLoanRow;
      if (
        (orig.tx_type === 'Cash Repayment' || orig.tx_type === 'Salary Deduction') &&
        loan.status === 'Completed'
      ) {
        const otherActive = getEmployeeActiveLoan(db, empId);
        if (otherActive && otherActive.id !== loanId) {
          res.status(409).json({
            error: `Cannot reopen this loan because employee already has another active loan (${otherActive.loan_code}).`,
          });
          return;
        }
      }

      const actor = req.authUser?.username || 'system';
      const today = new Date().toISOString().slice(0, 10);
      const amt = round2(Number(orig.amount || 0));
      const reason = parsed.data.reason;

      try {
        const result = withTransaction((tx) => {
          let revCashbookId: number | null = null;
          let revJournalId: number | null = null;
          let nextRepaid = round2(Number(loan.total_repaid || 0));
          let nextBalance = round2(Number(loan.outstanding_balance || 0));
          let nextStatus: 'Active' | 'Completed' = loan.status;

          if (orig.tx_type === 'Cash Repayment') {
            nextRepaid = Math.max(0, round2(nextRepaid - amt));
            nextBalance = round2(nextBalance + amt);
            nextStatus = 'Active';
            const cbInfo = tx
              .prepare(
                `INSERT INTO cashbook_entries (
                   entry_code, entry_date, direction, category, amount, payment_method,
                   reference_type, reference_id, employee_id, description, notes, created_by
                 ) VALUES (?, ?, 'Cash Out', 'Employee Loan Reversal', ?, ?, 'employee_loan_reversal', ?, ?, ?, ?, ?)`
              )
              .run(
                makeCode('CB', today),
                today,
                amt,
                String(orig.payment_method || 'Cash'),
                loanId,
                empId,
                `Reversal of cash repayment ${String(orig.tx_ref)} — ${reason}`,
                '',
                actor
              );
            revCashbookId = Number(cbInfo.lastInsertRowid);
            const jrInfo = tx
              .prepare(
                `INSERT INTO accounting_journal_entries (
                   journal_ref, entry_date, source_type, source_id, employee_id,
                   debit_account, credit_account, amount, description, created_by
                 ) VALUES (?, ?, 'EmployeeLoanReversal', ?, ?, 'Employee Loan Receivable', 'Cash', ?, ?, ?)`
              )
              .run(
                makeCode('JR-RV', today),
                today,
                txId,
                empId,
                amt,
                `Reversal of cash repayment ${String(orig.tx_ref)} — ${reason}`,
                actor
              );
            revJournalId = Number(jrInfo.lastInsertRowid);
          } else if (orig.tx_type === 'Salary Deduction') {
            nextRepaid = Math.max(0, round2(nextRepaid - amt));
            nextBalance = round2(nextBalance + amt);
            nextStatus = 'Active';
            const jrInfo = tx
              .prepare(
                `INSERT INTO accounting_journal_entries (
                   journal_ref, entry_date, source_type, source_id, employee_id,
                   debit_account, credit_account, amount, description, created_by
                 ) VALUES (?, ?, 'EmployeeLoanReversal', ?, ?, 'Employee Loan Receivable', 'Salaries Payable', ?, ?, ?)`
              )
              .run(
                makeCode('JR-RV', today),
                today,
                txId,
                empId,
                amt,
                `Reversal of salary deduction ${String(orig.tx_ref)} — ${reason}`,
                actor
              );
            revJournalId = Number(jrInfo.lastInsertRowid);
          } else if (orig.tx_type === 'Loan Issued') {
            nextBalance = 0;
            nextRepaid = 0;
            nextStatus = 'Completed';
            const cbInfo = tx
              .prepare(
                `INSERT INTO cashbook_entries (
                   entry_code, entry_date, direction, category, amount, payment_method,
                   reference_type, reference_id, employee_id, description, notes, created_by
                 ) VALUES (?, ?, 'Cash In', 'Employee Loan Reversal', ?, ?, 'employee_loan_reversal', ?, ?, ?, ?, ?)`
              )
              .run(
                makeCode('CB', today),
                today,
                amt,
                String(orig.payment_method || 'Cash'),
                loanId,
                empId,
                `Reversal of loan issued ${loan.loan_code} — ${reason}`,
                '',
                actor
              );
            revCashbookId = Number(cbInfo.lastInsertRowid);
            const jrInfo = tx
              .prepare(
                `INSERT INTO accounting_journal_entries (
                   journal_ref, entry_date, source_type, source_id, employee_id,
                   debit_account, credit_account, amount, description, created_by
                 ) VALUES (?, ?, 'EmployeeLoanReversal', ?, ?, 'Cash', 'Employee Loan Receivable', ?, ?, ?)`
              )
              .run(
                makeCode('JR-RV', today),
                today,
                txId,
                empId,
                amt,
                `Reversal of loan issued ${loan.loan_code} — ${reason}`,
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
            `LOAN-REV-${txId}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
            loanId,
            empId,
            today,
            -amt,
            String(orig.payment_method || 'Cash'),
            `Reversal of ${String(orig.tx_type)} (${String(orig.tx_ref)}): ${reason}`,
            '',
            nextBalance,
            revCashbookId,
            revJournalId,
            txId,
            actor
          );

          return tx.prepare(`SELECT * FROM employee_loans WHERE id = ?`).get(loanId);
        });

        if (req.authUser) {
          writeAuditLog(req.authUser, 'REVERSE', 'EmployeeLoan', loan.loan_code, `Reversed ${String(orig.tx_type)} (${amt}): ${reason}`);
        }
        res.json({ loan: result });
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.includes('idx_employee_loans_one_active')) {
          res.status(409).json({ error: 'Cannot reopen loan: employee already has another active loan.' });
          return;
        }
        res.status(500).json({ error: 'Failed to reverse loan transaction.' });
      }
    }
  );
}
