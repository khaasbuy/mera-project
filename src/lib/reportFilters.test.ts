import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildFilterSummaryText,
  deriveAccountPaymentStatus,
  derivePaymentStatus,
  filterAndSummarizeLedger,
  formatDateRangeLabel,
  isValidIsoDate,
  matchesDateRange,
  matchesPaymentStatus,
} from './reportFilters.ts';

test('derivePaymentStatus computes Paid, Unpaid, Partially Paid, and Cancelled accurately', () => {
  assert.equal(derivePaymentStatus(10000, 10000), 'Paid');
  assert.equal(derivePaymentStatus(10000, 12000), 'Paid');
  assert.equal(derivePaymentStatus(10000, 0), 'Unpaid');
  assert.equal(derivePaymentStatus(10000, 3500), 'Partially Paid');
  assert.equal(derivePaymentStatus(10000, 0, 'Cancelled'), 'Cancelled');
  assert.equal(derivePaymentStatus(0, 0), 'Paid');
});

test('deriveAccountPaymentStatus handles suppliers and customers accurately', () => {
  assert.equal(deriveAccountPaymentStatus(0, 0, 0), 'No Activity');
  assert.equal(deriveAccountPaymentStatus(5000, 0, 5000), 'Paid');
  assert.equal(deriveAccountPaymentStatus(5000, 1000, 0), 'Unpaid');
  assert.equal(deriveAccountPaymentStatus(5000, 1000, 2500), 'Partially Paid');
  assert.equal(deriveAccountPaymentStatus(5000, 1000, 6000), 'Paid');
});

test('matchesDateRange and isValidIsoDate validate ISO dates inclusively', () => {
  assert.equal(isValidIsoDate('2026-12-30'), true);
  assert.equal(isValidIsoDate('30-12-2026'), false);
  assert.equal(isValidIsoDate(''), false);

  assert.equal(matchesDateRange('2026-12-15', '2026-12-01', '2026-12-31'), true);
  assert.equal(matchesDateRange('2026-12-01', '2026-12-01', '2026-12-31'), true);
  assert.equal(matchesDateRange('2026-12-31', '2026-12-01', '2026-12-31'), true);
  assert.equal(matchesDateRange('2026-11-30', '2026-12-01', '2026-12-31'), false);
  assert.equal(matchesDateRange('2027-01-01', '2026-12-01', '2026-12-31'), false);
  assert.equal(matchesPaymentStatus('Partially Paid', 'all'), true);
  assert.equal(matchesPaymentStatus('Partially Paid', 'Partially Paid'), true);
  assert.equal(matchesPaymentStatus('Paid', 'Unpaid'), false);
});

test('filterAndSummarizeLedger computes opening balance before fromDate, debits, credits, and closing balance', () => {
  const rows = [
    { date: '2026-11-01', entry_type: 'Opening Balance', debit: 1000, credit: 0, balance: 1000 },
    { date: '2026-11-15', entry_type: 'Invoice', debit: 5000, credit: 0, balance: 6000 },
    { date: '2026-12-05', entry_type: 'Job Order', debit: 3000, credit: 0, balance: 6000, is_memo: true },
    { date: '2026-12-10', entry_type: 'Invoice', debit: 3000, credit: 0, balance: 9000 },
    { date: '2026-12-20', entry_type: 'Payment', debit: 0, credit: 4000, balance: 5000 },
  ];

  const dec = filterAndSummarizeLedger(rows, {
    fromDate: '2026-12-01',
    toDate: '2026-12-31',
    defaultOpeningBalance: 1000,
    defaultClosingBalance: 5000,
  });
  assert.equal(dec.openingBalance, 6000);
  assert.equal(dec.totalDebit, 3000); // memo row excluded!
  assert.equal(dec.totalCredit, 4000);
  assert.equal(dec.closingBalance, 5000);
  assert.equal(dec.entries.length, 3);

  const onlyPayments = filterAndSummarizeLedger(rows, {
    fromDate: '2026-12-01',
    toDate: '2026-12-31',
    entryType: 'Payment',
    defaultOpeningBalance: 1000,
    defaultClosingBalance: 5000,
  });
  assert.equal(onlyPayments.entries.length, 1);
  assert.equal(onlyPayments.totalDebit, 0);
  assert.equal(onlyPayments.totalCredit, 4000);
  assert.equal(onlyPayments.closingBalance, 5000);
});

test('formatDateRangeLabel and buildFilterSummaryText produce readable report subtitles', () => {
  assert.equal(formatDateRangeLabel('', ''), 'All Dates');
  assert.equal(formatDateRangeLabel('2026-12-01', '2026-12-31'), '01 Dec 2026 to 31 Dec 2026');
  const subtitle = buildFilterSummaryText({
    statusLabel: 'Partially Paid',
    fromDate: '2026-12-01',
    toDate: '2026-12-31',
  });
  assert.equal(subtitle, 'Status: Partially Paid  ·  Date Range: 01 Dec 2026 to 31 Dec 2026');
});
