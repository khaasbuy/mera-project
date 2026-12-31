import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Banknote,
  CalendarDays,
  CheckCircle2,
  Plus,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Wallet,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatCurrency } from '../lib/erpMath';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { Dialog } from './ui/Dialog';
import type {
  Employee,
  EmployeeLoanDashboardData,
  EmployeeLoanTransaction,
} from '../types/erp';

interface EmployeeLoanTabProps {
  employee: Employee;
  currency: string;
  canManage: boolean;
  onChanged?: () => void;
  onToast: (msg: string, tone?: 'success' | 'error') => void;
}

const PAYMENT_METHODS = ['Cash', 'Bank Transfer', 'JazzCash', 'EasyPaisa', 'Cheque'];

const todayIso = () => new Date().toISOString().slice(0, 10);

function round2(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

function getTxBadgeClass(txType: EmployeeLoanTransaction['tx_type'], isReversed: boolean): string {
  if (isReversed) return 'bg-slate-100 text-slate-500 line-through';
  switch (txType) {
    case 'Loan Issued':
      return 'bg-rose-50 text-rose-700';
    case 'Salary Deduction':
      return 'bg-blue-50 text-[#1D4ED8]';
    case 'Cash Repayment':
      return 'bg-emerald-50 text-emerald-700';
    default:
      return 'bg-amber-50 text-amber-800';
  }
}

export function EmployeeLoanTab({
  employee,
  currency,
  canManage,
  onChanged,
  onToast,
}: EmployeeLoanTabProps) {
  const [data, setData] = useState<EmployeeLoanDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  // Issue New Loan modal
  const [loanModalOpen, setLoanModalOpen] = useState(false);
  const [loanForm, setLoanForm] = useState({
    loan_amount: '',
    issue_date: todayIso(),
    monthly_installment: '',
    payment_method: 'Cash',
    reason: '',
    notes: '',
  });
  const [confirmLoanOpen, setConfirmLoanOpen] = useState(false);

  // Record Cash Repayment modal
  const [repayModalOpen, setRepayModalOpen] = useState(false);
  const [repayForm, setRepayForm] = useState({
    amount: '',
    repayment_date: todayIso(),
    payment_method: 'Cash',
    description: 'Manual cash repayment',
    notes: '',
  });
  const [confirmRepayOpen, setConfirmRepayOpen] = useState(false);

  // Adjust Monthly Installment modal
  const [adjustModalOpen, setAdjustModalOpen] = useState(false);
  const [adjustForm, setAdjustForm] = useState({
    monthly_installment: '',
    reason: '',
    notes: '',
  });

  // Reversal modal
  const [reverseTarget, setReverseTarget] = useState<EmployeeLoanTransaction | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  const [submitting, setSubmitting] = useState(false);

  const loadLoans = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (fromDate) qs.set('from', fromDate);
      if (toDate) qs.set('to', toDate);
      const query = qs.toString() ? `?${qs.toString()}` : '';
      const res = await apiFetch<EmployeeLoanDashboardData>(
        `/api/employees/${employee.id}/loans${query}`
      );
      setData(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to load loan details.';
      setError(msg);
      onToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [employee.id, fromDate, toDate, onToast]);

  useEffect(() => {
    void loadLoans();
  }, [loadLoans]);

  const activeLoan = data?.active_loan || null;
  const summary = data?.summary;
  const loans = data?.loans || [];
  const transactions = data?.transactions || [];
  const reconciliation = data?.accounting_reconciliation;

  function validateLoanForm(): string | null {
    const amt = Number(loanForm.loan_amount);
    const inst = Number(loanForm.monthly_installment);
    if (!Number.isFinite(amt) || amt <= 0) return 'Loan amount must be greater than zero.';
    if (!Number.isFinite(inst) || inst <= 0) return 'Monthly installment must be greater than zero.';
    if (inst > amt) return 'Monthly installment cannot exceed the total loan amount.';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(loanForm.issue_date)) return 'Please select a valid loan date.';
    return null;
  }

  function handleLoanFormSubmit(e: FormEvent) {
    e.preventDefault();
    const errMsg = validateLoanForm();
    if (errMsg) {
      onToast(errMsg, 'error');
      return;
    }
    setConfirmLoanOpen(true);
  }

  async function submitNewLoan() {
    setSubmitting(true);
    try {
      await apiFetch(`/api/employees/${employee.id}/loans`, {
        method: 'POST',
        body: JSON.stringify({
          loan_amount: round2(Number(loanForm.loan_amount)),
          monthly_installment: round2(Number(loanForm.monthly_installment)),
          issue_date: loanForm.issue_date,
          payment_method: loanForm.payment_method,
          reason: loanForm.reason.trim(),
          notes: loanForm.notes.trim(),
        }),
      });
      setConfirmLoanOpen(false);
      setLoanModalOpen(false);
      setLoanForm({
        loan_amount: '',
        issue_date: todayIso(),
        monthly_installment: '',
        payment_method: 'Cash',
        reason: '',
        notes: '',
      });
      onToast('Loan issued and recorded in Cashbook as Cash Out.', 'success');
      await loadLoans();
      onChanged?.();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to issue loan.', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  function validateRepayForm(): string | null {
    if (!activeLoan) return 'No active loan to repay.';
    const amt = Number(repayForm.amount);
    if (!Number.isFinite(amt) || amt <= 0) return 'Repayment amount must be greater than zero.';
    if (amt > Number(activeLoan.outstanding_balance) + 0.005) {
      return `Repayment cannot exceed remaining balance (${formatCurrency(activeLoan.outstanding_balance, currency)}).`;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(repayForm.repayment_date)) return 'Please select a valid repayment date.';
    return null;
  }

  function handleRepayFormSubmit(e: FormEvent) {
    e.preventDefault();
    const errMsg = validateRepayForm();
    if (errMsg) {
      onToast(errMsg, 'error');
      return;
    }
    setConfirmRepayOpen(true);
  }

  async function submitRepayment() {
    if (!activeLoan) return;
    setSubmitting(true);
    try {
      await apiFetch(`/api/employees/${employee.id}/loans/${activeLoan.id}/repayments`, {
        method: 'POST',
        body: JSON.stringify({
          amount: round2(Number(repayForm.amount)),
          repayment_date: repayForm.repayment_date,
          payment_method: repayForm.payment_method,
          description: repayForm.description.trim() || 'Manual cash repayment',
          notes: repayForm.notes.trim(),
        }),
      });
      setConfirmRepayOpen(false);
      setRepayModalOpen(false);
      setRepayForm({
        amount: '',
        repayment_date: todayIso(),
        payment_method: 'Cash',
        description: 'Manual cash repayment',
        notes: '',
      });
      onToast('Repayment recorded and added to Cashbook as Cash In.', 'success');
      await loadLoans();
      onChanged?.();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to record repayment.', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function submitAdjustInstallment(e: FormEvent) {
    e.preventDefault();
    if (!activeLoan) return;
    const inst = Number(adjustForm.monthly_installment);
    if (!Number.isFinite(inst) || inst <= 0) {
      onToast('Monthly installment must be greater than zero.', 'error');
      return;
    }
    if (adjustForm.reason.trim().length < 2) {
      onToast('Please enter a brief reason for adjusting the installment.', 'error');
      return;
    }
    setSubmitting(true);
    try {
      await apiFetch(`/api/employees/${employee.id}/loans/${activeLoan.id}/adjust-installment`, {
        method: 'POST',
        body: JSON.stringify({
          monthly_installment: round2(inst),
          reason: adjustForm.reason.trim(),
          notes: adjustForm.notes.trim(),
        }),
      });
      setAdjustModalOpen(false);
      onToast('Monthly installment updated.', 'success');
      await loadLoans();
      onChanged?.();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update installment.', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function submitReverseTransaction(e: FormEvent) {
    e.preventDefault();
    if (!reverseTarget) return;
    if (reverseReason.trim().length < 3) {
      onToast('Please enter a clear reversal reason (at least 3 characters).', 'error');
      return;
    }
    setSubmitting(true);
    try {
      await apiFetch(
        `/api/employees/${employee.id}/loans/${reverseTarget.loan_id}/transactions/${reverseTarget.id}/reverse`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: reverseReason.trim() }),
        }
      );
      setReverseTarget(null);
      setReverseReason('');
      onToast('Transaction reversed with an offsetting entry.', 'success');
      await loadLoans();
      onChanged?.();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to reverse transaction.', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  if (loading && !data) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-[13.5px] text-slate-500">
        Loading loan and advance records...
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="bg-white border border-rose-200 rounded-xl p-6 text-center space-y-3">
        <AlertCircle className="w-7 h-7 text-rose-600 mx-auto" />
        <div className="text-[13.5px] font-medium text-rose-800">{error}</div>
        <button
          type="button"
          onClick={() => void loadLoans()}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-[13px] font-medium text-slate-700 cursor-pointer"
        >
          <RefreshCw className="w-4 h-4" /> Retry
        </button>
      </div>
    );
  }

  const loanStatus = summary?.status || 'None';
  const progressPct = summary?.progress_percent ?? 0;

  return (
    <div className="space-y-4">
      {/* 4 Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between text-[12px] font-medium text-slate-500 mb-1.5">
            <span>Total Loan Amount</span>
            <Banknote className="w-4 h-4 text-[#1D4ED8]" />
          </div>
          <div className="text-[20px] font-bold font-mono tabular-nums text-[#172554]">
            {formatCurrency(summary?.total_loan_amount || 0, currency)}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between text-[12px] font-medium text-slate-500 mb-1.5">
            <span>Total Repaid Amount</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="text-[20px] font-bold font-mono tabular-nums text-emerald-700">
            {formatCurrency(summary?.total_repaid || 0, currency)}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between text-[12px] font-medium text-slate-500 mb-1.5">
            <span>Remaining Loan Balance</span>
            <Wallet className="w-4 h-4 text-rose-600" />
          </div>
          <div className="text-[20px] font-bold font-mono tabular-nums text-rose-700">
            {formatCurrency(summary?.remaining_balance || 0, currency)}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between text-[12px] font-medium text-slate-500 mb-1.5">
            <span>Monthly Installment</span>
            <CalendarDays className="w-4 h-4 text-[#172554]" />
          </div>
          <div className="text-[20px] font-bold font-mono tabular-nums text-[#172554]">
            {formatCurrency(summary?.monthly_installment || 0, currency)}
          </div>
        </div>
      </div>

      {/* Active Loan Overview + Actions */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h3 className="text-[16px] font-bold text-[#172554]">
                {activeLoan ? `Active Loan ${activeLoan.loan_code}` : 'Loan & Advance Overview'}
              </h3>
              <span
                className={`text-[11.5px] font-semibold px-2.5 py-0.5 rounded-full ${
                  loanStatus === 'Active'
                    ? 'bg-blue-50 text-[#1D4ED8] border border-blue-200'
                    : loanStatus === 'Completed'
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : 'bg-slate-100 text-slate-600 border border-slate-200'
                }`}
              >
                {loanStatus === 'None' ? 'No Active Loan' : loanStatus}
              </span>
            </div>
            <div className="text-[12.5px] text-slate-500 flex flex-wrap gap-x-4 gap-y-1">
              <span>
                Issue Date:{' '}
                <strong className="text-slate-700 font-mono">
                  {summary?.issue_date || '—'}
                </strong>
              </span>
              <span>
                Next Expected Installment:{' '}
                <strong className="text-slate-700 font-mono">
                  {summary?.next_expected_installment || '—'}
                </strong>
              </span>
              {activeLoan?.reason && (
                <span>
                  Reason: <strong className="text-slate-700">{activeLoan.reason}</strong>
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void loadLoans()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[12.5px] font-medium text-slate-700 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>

            {canManage && activeLoan && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setAdjustForm({
                      monthly_installment: String(activeLoan.monthly_installment),
                      reason: '',
                      notes: '',
                    });
                    setAdjustModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-[13px] font-medium text-slate-700 cursor-pointer"
                >
                  <SlidersHorizontal className="w-4 h-4" />
                  Adjust Installment
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRepayForm({
                      amount: String(
                        Math.min(activeLoan.monthly_installment, activeLoan.outstanding_balance)
                      ),
                      repayment_date: todayIso(),
                      payment_method: 'Cash',
                      description: 'Manual cash repayment',
                      notes: '',
                    });
                    setRepayModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[13px] font-semibold cursor-pointer"
                >
                  <Wallet className="w-4 h-4" />
                  Record Repayment
                </button>
              </>
            )}

            {canManage && (
              <button
                type="button"
                disabled={Boolean(activeLoan)}
                title={
                  activeLoan
                    ? 'Settle the current active loan before issuing a new loan.'
                    : 'Issue a new interest-free employee loan'
                }
                onClick={() => setLoanModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-slate-300 disabled:text-slate-600 disabled:cursor-not-allowed text-white text-[13px] font-semibold cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Add New Loan
              </button>
            )}
          </div>
        </div>

        {/* Progress Bar */}
        <div className="space-y-1.5 pt-1">
          <div className="flex items-center justify-between text-[12px]">
            <span className="font-medium text-slate-600">Repayment Progress</span>
            <span className="font-mono font-semibold text-[#172554]">{progressPct}%</span>
          </div>
          <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-300 ${
                progressPct >= 100 ? 'bg-emerald-600' : 'bg-[#1D4ED8]'
              }`}
              style={{ width: `${Math.min(100, Math.max(0, progressPct))}%` }}
            />
          </div>
          {activeLoan && (
            <div className="text-[11.5px] text-slate-500">
              Interest-free loan · Only one active loan is allowed at a time. A new loan can be issued after this balance reaches {formatCurrency(0, currency)}.
            </div>
          )}
        </div>

        {/* Accounting Reconciliation Status */}
        {reconciliation && (
          <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <div className="flex items-center gap-1.5 text-slate-600">
              {reconciliation.matches ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              )}
              <span>
                Loan Ledger Reconciliation:{' '}
                <strong className={reconciliation.matches ? 'text-emerald-700' : 'text-rose-700'}>
                  {reconciliation.matches ? 'Balanced' : 'Mismatch Detected'}
                </strong>
              </span>
            </div>
            <div className="font-mono text-slate-500">
              Loan Balance: {formatCurrency(reconciliation.loan_balance, currency)} · Receivable Account: {formatCurrency(reconciliation.receivable_ledger_balance, currency)}
            </div>
          </div>
        )}
      </div>

      {/* Loan Transaction History Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-[15px] font-semibold text-[#172554]">Loan History</h3>
            <p className="text-[12px] text-slate-500">
              Confirmed entries cannot be deleted; use Reverse to post an offsetting adjustment.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
            <label className="flex items-center gap-1.5 text-slate-600">
              <span>From</span>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-[12.5px]"
              />
            </label>
            <label className="flex items-center gap-1.5 text-slate-600">
              <span>To</span>
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-[12.5px]"
              />
            </label>
            {(fromDate || toDate) && (
              <button
                type="button"
                onClick={() => {
                  setFromDate('');
                  setToDate('');
                }}
                className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-[13px]">
            <thead className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
              <tr>
                <th className="py-2.5 px-4">Date</th>
                <th className="py-2.5 px-4">Transaction Type</th>
                <th className="py-2.5 px-4 text-right">Amount</th>
                <th className="py-2.5 px-4">Payment Method</th>
                <th className="py-2.5 px-4">Description</th>
                <th className="py-2.5 px-4 text-right">Remaining Balance</th>
                {canManage && <th className="py-2.5 px-4 text-right">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {transactions.length === 0 ? (
                <tr>
                  <td colSpan={canManage ? 7 : 6} className="py-8 text-center text-slate-500">
                    No loan transactions found.
                  </td>
                </tr>
              ) : (
                transactions.map((tx) => {
                  const isReversed = Number(tx.is_reversed || 0) === 1;
                  const canReverse =
                    canManage &&
                    !isReversed &&
                    !tx.reversal_of_tx_id &&
                    tx.tx_type !== 'Installment Adjustment';
                  return (
                    <tr key={tx.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 font-mono whitespace-nowrap">{tx.tx_date}</td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded text-[11.5px] font-medium ${getTxBadgeClass(tx.tx_type, isReversed)}`}
                        >
                          {tx.tx_type}
                        </span>
                        {isReversed && (
                          <span className="ml-1.5 text-[11px] text-slate-400">Reversed</span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold whitespace-nowrap">
                        {tx.tx_type === 'Installment Adjustment' ? (
                          <span className="text-slate-600">
                            {formatCurrency(Math.abs(tx.amount), currency)}
                          </span>
                        ) : (
                          <span
                            className={
                              tx.tx_type === 'Loan Issued' ? 'text-rose-700' : 'text-emerald-700'
                            }
                          >
                            {tx.tx_type === 'Loan Issued' ? '+' : '−'}
                            {formatCurrency(Math.abs(tx.amount), currency)}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-slate-700 whitespace-nowrap">
                        {tx.payment_method}
                      </td>
                      <td className="py-2.5 px-4 text-slate-600">
                        <div>{tx.description || '—'}</div>
                        {tx.notes && <div className="text-[11.5px] text-slate-400">{tx.notes}</div>}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-[#172554] whitespace-nowrap">
                        {formatCurrency(tx.balance_after, currency)}
                      </td>
                      {canManage && (
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          {canReverse ? (
                            <button
                              type="button"
                              onClick={() => {
                                setReverseTarget(tx);
                                setReverseReason('');
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 hover:border-rose-300 hover:bg-rose-50 text-[12px] font-medium text-slate-600 hover:text-rose-700 cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" />
                              Reverse
                            </button>
                          ) : (
                            <span className="text-[11.5px] text-slate-400">—</span>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Previous & Current Loans Summary */}
      {loans.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50">
            <h4 className="text-[13.5px] font-semibold text-[#172554]">
              All Loans ({loans.length})
            </h4>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[13px]">
              <thead className="border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                <tr>
                  <th className="py-2 px-4">Loan Code</th>
                  <th className="py-2 px-4">Issue Date</th>
                  <th className="py-2 px-4 text-right">Loan Amount</th>
                  <th className="py-2 px-4 text-right">Repaid</th>
                  <th className="py-2 px-4 text-right">Remaining</th>
                  <th className="py-2 px-4 text-right">Installment</th>
                  <th className="py-2 px-4">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loans.map((l) => (
                  <tr key={l.id} className="hover:bg-slate-50/70">
                    <td className="py-2 px-4 font-mono font-semibold text-[#172554]">{l.loan_code}</td>
                    <td className="py-2 px-4 font-mono">{l.issue_date}</td>
                    <td className="py-2 px-4 text-right font-mono tabular-nums">
                      {formatCurrency(l.loan_amount, currency)}
                    </td>
                    <td className="py-2 px-4 text-right font-mono tabular-nums text-emerald-700">
                      {formatCurrency(l.total_repaid, currency)}
                    </td>
                    <td className="py-2 px-4 text-right font-mono tabular-nums text-rose-700">
                      {formatCurrency(l.outstanding_balance, currency)}
                    </td>
                    <td className="py-2 px-4 text-right font-mono tabular-nums">
                      {formatCurrency(l.monthly_installment, currency)}
                    </td>
                    <td className="py-2 px-4">
                      <span
                        className={`text-[11.5px] font-semibold px-2 py-0.5 rounded ${
                          l.status === 'Active'
                            ? 'bg-blue-50 text-[#1D4ED8]'
                            : 'bg-emerald-50 text-emerald-700'
                        }`}
                      >
                        {l.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Modal: Add New Loan */}
      <Dialog
        open={loanModalOpen}
        onClose={() => setLoanModalOpen(false)}
        title="Add New Loan"
        description={`Issue an interest-free loan for ${employee.full_name}. This records a Cash Out entry in the shop cashbook.`}
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleLoanFormSubmit} className="space-y-4">
          <div>
            <label className="block text-[12px] font-semibold text-slate-600 mb-1">Employee</label>
            <input
              type="text"
              readOnly
              value={`${employee.full_name} (${employee.employee_code})`}
              className="w-full px-3 py-2 text-[13.5px] bg-slate-100 border border-slate-200 rounded-lg text-slate-700"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[12px] font-semibold text-slate-600 mb-1">
                Loan Amount ({currency}) *
              </label>
              <input
                type="number"
                step="0.01"
                min="1"
                required
                value={loanForm.loan_amount}
                onChange={(e) => setLoanForm({ ...loanForm, loan_amount: e.target.value })}
                placeholder="e.g. 30000"
                className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>
            <div>
              <label className="block text-[12px] font-semibold text-slate-600 mb-1">
                Monthly Installment ({currency}) *
              </label>
              <input
                type="number"
                step="0.01"
                min="1"
                required
                value={loanForm.monthly_installment}
                onChange={(e) => setLoanForm({ ...loanForm, monthly_installment: e.target.value })}
                placeholder="e.g. 5000"
                className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[12px] font-semibold text-slate-600 mb-1">
                Loan Date *
              </label>
              <input
                type="date"
                required
                value={loanForm.issue_date}
                onChange={(e) => setLoanForm({ ...loanForm, issue_date: e.target.value })}
                className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>
            <div>
              <label className="block text-[12px] font-semibold text-slate-600 mb-1">
                Payment Method
              </label>
              <select
                value={loanForm.payment_method}
                onChange={(e) => setLoanForm({ ...loanForm, payment_method: e.target.value })}
                className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#1D4ED8]"
              >
                {PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-[12px] font-semibold text-slate-600 mb-1">
              Reason / Description
            </label>
            <input
              type="text"
              maxLength={250}
              value={loanForm.reason}
              onChange={(e) => setLoanForm({ ...loanForm, reason: e.target.value })}
              placeholder="e.g. Family medical expense"
              className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
            />
          </div>

          <div>
            <label className="block text-[12px] font-semibold text-slate-600 mb-1">Notes</label>
            <textarea
              rows={2}
              maxLength={500}
              value={loanForm.notes}
              onChange={(e) => setLoanForm({ ...loanForm, notes: e.target.value })}
              placeholder="Optional internal note"
              className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
            />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setLoanModalOpen(false)}
              className="px-4 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer"
            >
              Continue &amp; Issue Loan
            </button>
          </div>
        </form>
      </Dialog>

      <ConfirmDialog
        open={confirmLoanOpen}
        onClose={() => setConfirmLoanOpen(false)}
        onConfirm={() => void submitNewLoan()}
        title="Confirm Loan Issuance"
        tone="primary"
        loading={submitting}
        confirmLabel="Issue Loan"
        message={`Issue an interest-free loan of ${formatCurrency(Number(loanForm.loan_amount || 0), currency)} to ${employee.full_name} with a monthly installment of ${formatCurrency(Number(loanForm.monthly_installment || 0), currency)}? A Cash Out entry will be recorded in the shop cashbook.`}
      />

      {/* Modal: Record Cash Repayment */}
      <Dialog
        open={repayModalOpen}
        onClose={() => setRepayModalOpen(false)}
        title="Record Loan Repayment"
        description={
          activeLoan
            ? `Remaining balance: ${formatCurrency(activeLoan.outstanding_balance, currency)}. This records a Cash In entry in the shop cashbook.`
            : undefined
        }
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleRepayFormSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[12px] font-semibold text-slate-600 mb-1">
                Repayment Amount ({currency}) *
              </label>
              <input
                type="number"
                step="0.01"
                min="1"
                max={activeLoan?.outstanding_balance || undefined}
                required
                value={repayForm.amount}
                onChange={(e) => setRepayForm({ ...repayForm, amount: e.target.value })}
                className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>
            <div>
              <label className="block text-[12px] font-semibold text-slate-600 mb-1">
                Repayment Date *
              </label>
              <input
                type="date"
                required
                value={repayForm.repayment_date}
                onChange={(e) => setRepayForm({ ...repayForm, repayment_date: e.target.value })}
                className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[12px] font-semibold text-slate-600 mb-1">
                Payment Method
              </label>
              <select
                value={repayForm.payment_method}
                onChange={(e) => setRepayForm({ ...repayForm, payment_method: e.target.value })}
                className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#1D4ED8]"
              >
                {PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[12px] font-semibold text-slate-600 mb-1">
                Description
              </label>
              <input
                type="text"
                maxLength={250}
                value={repayForm.description}
                onChange={(e) => setRepayForm({ ...repayForm, description: e.target.value })}
                className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>
          </div>

          <div>
            <label className="block text-[12px] font-semibold text-slate-600 mb-1">Notes</label>
            <textarea
              rows={2}
              maxLength={500}
              value={repayForm.notes}
              onChange={(e) => setRepayForm({ ...repayForm, notes: e.target.value })}
              className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
            />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setRepayModalOpen(false)}
              className="px-4 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-[13px] font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg cursor-pointer"
            >
              Continue &amp; Record
            </button>
          </div>
        </form>
      </Dialog>

      <ConfirmDialog
        open={confirmRepayOpen}
        onClose={() => setConfirmRepayOpen(false)}
        onConfirm={() => void submitRepayment()}
        title="Confirm Loan Repayment"
        tone="primary"
        loading={submitting}
        confirmLabel="Record Repayment"
        message={`Record a ${repayForm.payment_method} repayment of ${formatCurrency(Number(repayForm.amount || 0), currency)} for ${employee.full_name}? Remaining balance will become ${formatCurrency(Math.max(0, round2((activeLoan?.outstanding_balance || 0) - Number(repayForm.amount || 0))), currency)}.`}
      />

      {/* Modal: Adjust Monthly Installment */}
      <Dialog
        open={adjustModalOpen}
        onClose={() => setAdjustModalOpen(false)}
        title="Adjust Monthly Installment"
        description="Update the default installment amount deducted in future payroll cycles."
        maxWidthClass="max-w-md"
      >
        <form onSubmit={submitAdjustInstallment} className="space-y-4">
          <div>
            <label className="block text-[12px] font-semibold text-slate-600 mb-1">
              New Monthly Installment ({currency}) *
            </label>
            <input
              type="number"
              step="0.01"
              min="1"
              max={activeLoan?.loan_amount || undefined}
              required
              value={adjustForm.monthly_installment}
              onChange={(e) => setAdjustForm({ ...adjustForm, monthly_installment: e.target.value })}
              className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
            />
          </div>
          <div>
            <label className="block text-[12px] font-semibold text-slate-600 mb-1">
              Reason *
            </label>
            <input
              type="text"
              required
              maxLength={250}
              value={adjustForm.reason}
              onChange={(e) => setAdjustForm({ ...adjustForm, reason: e.target.value })}
              placeholder="e.g. Requested lower monthly deduction"
              className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
            />
          </div>
          <div>
            <label className="block text-[12px] font-semibold text-slate-600 mb-1">Notes</label>
            <textarea
              rows={2}
              maxLength={500}
              value={adjustForm.notes}
              onChange={(e) => setAdjustForm({ ...adjustForm, notes: e.target.value })}
              className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setAdjustModalOpen(false)}
              className="px-4 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer"
            >
              {submitting ? 'Saving...' : 'Save Installment'}
            </button>
          </div>
        </form>
      </Dialog>

      {/* Modal: Reverse Transaction */}
      <Dialog
        open={Boolean(reverseTarget)}
        onClose={() => setReverseTarget(null)}
        title="Reverse Loan Transaction"
        description="Confirmed financial transactions are preserved for audit purposes. Reversing posts an offsetting entry."
        maxWidthClass="max-w-md"
      >
        <form onSubmit={submitReverseTransaction} className="space-y-4">
          {reverseTarget && (
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-[12.5px] space-y-1">
              <div>
                <span className="text-slate-500">Type:</span>{' '}
                <strong className="text-slate-900">{reverseTarget.tx_type}</strong>
              </div>
              <div>
                <span className="text-slate-500">Amount:</span>{' '}
                <strong className="font-mono">{formatCurrency(Math.abs(reverseTarget.amount), currency)}</strong>
              </div>
              <div>
                <span className="text-slate-500">Date:</span>{' '}
                <strong className="font-mono">{reverseTarget.tx_date}</strong>
              </div>
            </div>
          )}
          <div>
            <label className="block text-[12px] font-semibold text-slate-600 mb-1">
              Reversal Reason *
            </label>
            <textarea
              rows={2}
              required
              maxLength={300}
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder="Explain why this transaction is being reversed"
              className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-rose-600"
            />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={() => setReverseTarget(null)}
              className="px-4 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-[13px] font-semibold bg-rose-700 hover:bg-rose-800 text-white rounded-lg cursor-pointer"
            >
              {submitting ? 'Reversing...' : 'Confirm Reversal'}
            </button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
