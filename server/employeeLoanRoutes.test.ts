import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express, { type Request, type Response, type NextFunction } from 'express';
import http from 'node:http';

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'us-erp-loan-test-'));
const TMP_DB = path.join(TMP_DIR, 'test-loans.sqlite');
process.env.DB_PATH = TMP_DB;

const { getDb, withTransaction } = await import('./db');
const {
  applyLoanDeductionForConfirmedSalary,
  computeLoanReconciliation,
  getEmployeeActiveLoan,
  registerEmployeeLoanRoutes,
} = await import('./employeeLoanRoutes');
const { computePolicySalary, resolveEmployeePolicy, extractGlobalPayrollSettings } = await import(
  '../src/lib/payrollPolicy'
);

const db = getDb();

const adminUser = {
  id: 1,
  username: 'admin-test',
  full_name: 'Admin Test',
  email: 'admin@test.local',
  role_id: 1,
  role_name: 'Administrator',
  is_active: 1,
  last_login_at: null,
  created_at: '',
  permissions: ['employees.manage', 'salaries.view', 'salaries.edit', 'salaries.approve', 'reports.view'],
};

const app = express();
app.use(express.json());
app.use((req: Request, _res: Response, next: NextFunction) => {
  (req as Request & { authUser?: typeof adminUser }).authUser = adminUser;
  next();
});
const router = express.Router();
registerEmployeeLoanRoutes(router);
app.use('/api', router);

const server = http.createServer(app);
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const addr = server.address();
const baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

async function apiJson<T = Record<string, unknown>>(
  method: string,
  urlPath: string,
  body?: unknown
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

after(() => {
  server.close();
  try {
    db.close();
  } catch {
    // ignore
  }
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

describe('Employee Loan & Advance Management — 12-Step Verification Scenario', () => {
  let empId = 0;
  let loanId = 0;
  let salaryId1 = 0;
  let cashRepayTxId = 0;

  it('runs the complete 12-step lifecycle atomically with cashbook & journal reconciliation', async () => {
    // Step 1: Create employee with PKR 50,000 monthly salary
    const empInsert = db
      .prepare(
        `INSERT INTO employees (employee_code, full_name, designation, joining_date, monthly_salary, salary_type, is_active, employment_status)
         VALUES ('EMP-TEST-50K', 'Tariq Mahmood', 'Machine Operator', '2026-01-01', 50000, 'Monthly', 1, 'Active')`
      )
      .run();
    empId = Number(empInsert.lastInsertRowid);
    assert.ok(empId > 0);

    // Step 2: Issue PKR 30,000 loan with PKR 5,000 monthly installment
    const issueRes = await apiJson<{ loan: { id: number; status: string; outstanding_balance: number; monthly_installment: number } }>(
      'POST',
      `/api/employees/${empId}/loans`,
      {
        loan_amount: 30000,
        monthly_installment: 5000,
        issue_date: '2026-12-01',
        payment_method: 'Cash',
        reason: 'Medical emergency',
        notes: 'Interest-free test loan',
      }
    );
    assert.equal(issueRes.status, 201);
    loanId = issueRes.data.loan.id;
    assert.equal(issueRes.data.loan.status, 'Active');
    assert.equal(issueRes.data.loan.outstanding_balance, 30000);
    assert.equal(issueRes.data.loan.monthly_installment, 5000);

    // Step 3: Verify cashbook Cash Out 30,000 & journal DR Employee Loan Receivable / CR Cash
    const cashOut = db
      .prepare(`SELECT direction, category, amount FROM cashbook_entries WHERE employee_id = ?`)
      .get(empId) as { direction: string; category: string; amount: number };
    assert.equal(cashOut.direction, 'Cash Out');
    assert.equal(cashOut.category, 'Employee Loan Issued');
    assert.equal(cashOut.amount, 30000);

    const issueJournal = db
      .prepare(`SELECT debit_account, credit_account, amount FROM accounting_journal_entries WHERE employee_id = ?`)
      .get(empId) as { debit_account: string; credit_account: string; amount: number };
    assert.equal(issueJournal.debit_account, 'Employee Loan Receivable');
    assert.equal(issueJournal.credit_account, 'Cash');
    assert.equal(issueJournal.amount, 30000);

    // Step 4: Preview salary calculation (must NOT deduct loan balance)
    const globals = extractGlobalPayrollSettings({});
    const empRow = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(empId) as Record<string, unknown>;
    const policy = resolveEmployeePolicy(empRow as unknown as Parameters<typeof resolveEmployeePolicy>[0], globals);
    const previewCalc = computePolicySalary({
      salaryType: 'Monthly',
      baseSalary: 50000,
      policy,
      presentDays: 30,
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
      loanDeduction: 5000,
      otherDeductions: 0,
      manualAdjustment: 0,
      paidAmount: 0,
    });
    assert.equal(previewCalc.loanDeduction, 5000);
    assert.equal(previewCalc.netSalary, 45000);
    assert.equal(getEmployeeActiveLoan(db, empId)?.outstanding_balance, 30000);

    // Step 4b: Saving a Pending salary MUST NOT deduct loan balance
    const pendingSal = db
      .prepare(
        `INSERT INTO salary_payments (
          employee_id, month_label, month_key, salary_type, working_days,
          base_salary, advance_amount, loan_id, loan_deduction, net_salary, amount, remaining_salary,
          payment_date, payment_method, status
        ) VALUES (?, 'December 2026', '2026-12', 'Monthly', 30, 50000, 0, ?, 5000, 45000, 0, 45000, '2026-12-31', 'Cash', 'Pending')`
      )
      .run(empId, loanId);
    salaryId1 = Number(pendingSal.lastInsertRowid);
    assert.equal(getEmployeeActiveLoan(db, empId)?.outstanding_balance, 30000);

    // Step 5 & 6: Confirm salary payment (Paid, Net 45,000) -> loan balance becomes 25,000
    withTransaction((tx) => {
      tx.prepare(`UPDATE salary_payments SET status = 'Paid', amount = 45000, remaining_salary = 0 WHERE id = ?`).run(
        salaryId1
      );
      const ded = applyLoanDeductionForConfirmedSalary(tx, {
        employeeId: empId,
        salaryId: salaryId1,
        monthLabel: 'December 2026',
        paymentDate: '2026-12-31',
        requestedAmount: 5000,
        loanId,
        actor: 'admin-test',
      });
      assert.equal(ded.applied, true);
      assert.equal(ded.alreadyDeducted, false);
      assert.equal(ded.amount, 5000);
      assert.equal(ded.remainingBalance, 25000);
    });
    assert.equal(getEmployeeActiveLoan(db, empId)?.outstanding_balance, 25000);

    const salJournal = db
      .prepare(
        `SELECT debit_account, credit_account, amount FROM accounting_journal_entries
         WHERE employee_id = ? AND source_type = 'EmployeeLoanSalaryDeduction'`
      )
      .get(empId) as { debit_account: string; credit_account: string; amount: number };
    assert.equal(salJournal.debit_account, 'Salaries Payable');
    assert.equal(salJournal.credit_account, 'Employee Loan Receivable');
    assert.equal(salJournal.amount, 5000);

    // Step 7, 8, 9: Manual cash repayment of PKR 5,000 -> balance 20,000 & Cashbook Cash In 5,000
    const repayRes = await apiJson<{ loan: { outstanding_balance: number; total_repaid: number }; transaction: { id: number } }>(
      'POST',
      `/api/employees/${empId}/loans/${loanId}/repayments`,
      {
        amount: 5000,
        repayment_date: '2026-12-15',
        payment_method: 'Cash',
        description: 'Partial cash repayment',
      }
    );
    assert.equal(repayRes.status, 201);
    assert.equal(repayRes.data.loan.outstanding_balance, 20000);
    assert.equal(repayRes.data.loan.total_repaid, 10000);
    cashRepayTxId = repayRes.data.transaction.id;

    const cashIn = db
      .prepare(`SELECT direction, category, amount FROM cashbook_entries WHERE employee_id = ? AND direction = 'Cash In'`)
      .get(empId) as { direction: string; category: string; amount: number };
    assert.equal(cashIn.direction, 'Cash In');
    assert.equal(cashIn.category, 'Employee Loan Repayment');
    assert.equal(cashIn.amount, 5000);

    // Step 10: Re-running salary deduction for the SAME payroll must NOT create a duplicate deduction
    withTransaction((tx) => {
      const retry = applyLoanDeductionForConfirmedSalary(tx, {
        employeeId: empId,
        salaryId: salaryId1,
        monthLabel: 'December 2026',
        paymentDate: '2026-12-31',
        requestedAmount: 5000,
        loanId,
        actor: 'admin-test',
      });
      assert.equal(retry.applied, false);
      assert.equal(retry.alreadyDeducted, true);
      assert.equal(retry.remainingBalance, 20000);
    });
    assert.equal(getEmployeeActiveLoan(db, empId)?.outstanding_balance, 20000);

    // Check DB-level partial unique index also blocks duplicate Salary Deduction directly
    assert.throws(() => {
      db.prepare(
        `INSERT INTO employee_loan_transactions (
          tx_ref, loan_id, employee_id, tx_date, tx_type, amount, balance_after, related_salary_id
        ) VALUES ('DUP-TX-TEST', ?, ?, '2026-12-31', 'Salary Deduction', 5000, 15000, ?)`
      ).run(loanId, empId, salaryId1);
    }, /UNIQUE/);

    // Step 11: Issuing a 2nd loan while 1st loan is Active MUST be blocked
    const dupLoanRes = await apiJson<{ error: string }>('POST', `/api/employees/${empId}/loans`, {
      loan_amount: 10000,
      monthly_installment: 2000,
      issue_date: '2026-12-20',
      payment_method: 'Cash',
    });
    assert.equal(dupLoanRes.status, 409);

    // Over-repayment (> 20,000) MUST be blocked
    const overRepayRes = await apiJson<{ error: string }>(
      'POST',
      `/api/employees/${empId}/loans/${loanId}/repayments`,
      { amount: 25000, repayment_date: '2026-12-20', payment_method: 'Cash' }
    );
    assert.equal(overRepayRes.status, 400);

    // Reversal check: reverse the 5,000 cash repayment -> balance goes back to 25,000 & reconciliation stays balanced
    const revRes = await apiJson<{ loan: { outstanding_balance: number } }>(
      'POST',
      `/api/employees/${empId}/loans/${loanId}/transactions/${cashRepayTxId}/reverse`,
      { reason: 'Entered on wrong employee account' }
    );
    assert.equal(revRes.status, 200);
    assert.equal(revRes.data.loan.outstanding_balance, 25000);
    assert.equal(computeLoanReconciliation(db, empId).matches, true);

    // Step 12: Fully repay remaining 25,000 -> loan becomes Completed -> new loan is now allowed
    const finalRepay = await apiJson<{ loan: { status: string; outstanding_balance: number } }>(
      'POST',
      `/api/employees/${empId}/loans/${loanId}/repayments`,
      { amount: 25000, repayment_date: '2026-12-28', payment_method: 'Bank Transfer', description: 'Final settlement' }
    );
    assert.equal(finalRepay.status, 201);
    assert.equal(finalRepay.data.loan.status, 'Completed');
    assert.equal(finalRepay.data.loan.outstanding_balance, 0);
    assert.equal(getEmployeeActiveLoan(db, empId), null);
    assert.equal(computeLoanReconciliation(db, empId).matches, true);

    // Confirm a new loan can now be issued after settlement
    const secondLoanRes = await apiJson<{ loan: { id: number; status: string; outstanding_balance: number } }>(
      'POST',
      `/api/employees/${empId}/loans`,
      {
        loan_amount: 12000,
        monthly_installment: 3000,
        issue_date: '2026-12-29',
        payment_method: 'Cash',
        reason: 'Second loan after settlement',
      }
    );
    assert.equal(secondLoanRes.status, 201);
    assert.equal(secondLoanRes.data.loan.status, 'Active');
    assert.equal(secondLoanRes.data.loan.outstanding_balance, 12000);
    assert.equal(computeLoanReconciliation(db, empId).matches, true);
    assert.equal(computeLoanReconciliation(db, empId).loan_balance, 12000);
    assert.equal(computeLoanReconciliation(db, empId).receivable_ledger_balance, 12000);

    // Verify GET dashboard summary matches DB state
    const dashRes = await apiJson<{
      summary: { remaining_balance: number; status: string; completed_loan_count: number; active_loan_count: number };
      accounting_reconciliation: { matches: boolean };
    }>('GET', `/api/employees/${empId}/loans`);
    assert.equal(dashRes.status, 200);
    assert.equal(dashRes.data.summary.status, 'Active');
    assert.equal(dashRes.data.summary.remaining_balance, 12000);
    assert.equal(dashRes.data.summary.active_loan_count, 1);
    assert.equal(dashRes.data.summary.completed_loan_count, 1);
    assert.equal(dashRes.data.accounting_reconciliation.matches, true);
  });

  it('rejects zero/negative loan amounts and installments exceeding loan amount', async () => {
    const zeroLoan = await apiJson('POST', `/api/employees/${empId}/loans`, {
      loan_amount: 0,
      monthly_installment: 1000,
      issue_date: '2026-12-01',
    });
    assert.equal(zeroLoan.status, 400);

    const negLoan = await apiJson('POST', `/api/employees/${empId}/loans`, {
      loan_amount: -5000,
      monthly_installment: 1000,
      issue_date: '2026-12-01',
    });
    assert.equal(negLoan.status, 400);

    // New clean employee to test installment > loan_amount
    const emp2 = Number(
      db
        .prepare(`INSERT INTO employees (employee_code, full_name, designation, joining_date, monthly_salary) VALUES ('EMP-T2', 'Test Two', 'Helper', '2026-01-01', 40000)`)
        .run().lastInsertRowid
    );
    const badInst = await apiJson('POST', `/api/employees/${emp2}/loans`, {
      loan_amount: 5000,
      monthly_installment: 6000,
      issue_date: '2026-12-01',
    });
    assert.equal(badInst.status, 400);
  });
});
