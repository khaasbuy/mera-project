import test from 'node:test';
import assert from 'node:assert/strict';
import type { Payment } from '../types/erp';
import {
  buildPaymentsReportFilename,
  calculatePaymentsTotal,
  filterPaymentsByCriteria,
  formatPaymentDateRangeLabel,
} from './paymentReport';

const samplePayments: Payment[] = [
  {
    id: 1,
    receipt_number: 'RCP-0001',
    customer_id: 10,
    customer_name: 'Alpha Traders',
    invoice_id: 101,
    invoice_number: 'INV-0101',
    payment_date: '2026-12-05',
    amount: 15000.5,
    method: 'Bank Transfer',
    reference_no: 'TRX-1001',
    notes: '',
    created_at: '2026-12-05T10:00:00Z',
  },
  {
    id: 2,
    receipt_number: 'RCP-0002',
    customer_id: 11,
    customer_name: 'Bright Media',
    invoice_id: 102,
    invoice_number: 'INV-0102',
    payment_date: '2026-12-15',
    amount: 25000.25,
    method: 'Cash',
    reference_no: '',
    notes: '',
    created_at: '2026-12-15T11:00:00Z',
  },
  {
    id: 3,
    receipt_number: 'RCP-0003',
    customer_id: 12,
    customer_name: 'Crescent Foods',
    invoice_id: null,
    invoice_number: undefined,
    order_number: 'JO-0044',
    payment_type: 'Advance',
    payment_date: '2026-12-28',
    amount: 10000,
    method: 'JazzCash',
    reference_no: 'JC-9921',
    notes: '',
    created_at: '2026-12-28T12:00:00Z',
  },
];

test('filterPaymentsByCriteria filters inclusively by fromDate and toDate', () => {
  const result = filterPaymentsByCriteria(samplePayments, {
    fromDate: '2026-12-05',
    toDate: '2026-12-15',
  });
  assert.deepEqual(result.map((p) => p.receipt_number), ['RCP-0001', 'RCP-0002']);
});

test('filterPaymentsByCriteria combines date range and search query', () => {
  const result = filterPaymentsByCriteria(samplePayments, {
    fromDate: '2026-12-01',
    toDate: '2026-12-31',
    search: 'JC-9921',
  });
  assert.deepEqual(result.map((p) => p.receipt_number), ['RCP-0003']);
});

test('filterPaymentsByCriteria returns empty list when no records match date range', () => {
  const result = filterPaymentsByCriteria(samplePayments, {
    fromDate: '2025-01-01',
    toDate: '2025-01-31',
  });
  assert.equal(result.length, 0);
});

test('calculatePaymentsTotal sums amounts accurately to two decimals', () => {
  assert.equal(calculatePaymentsTotal(samplePayments), 50000.75);
  assert.equal(calculatePaymentsTotal([]), 0);
});

test('formatPaymentDateRangeLabel handles all range variants', () => {
  assert.equal(formatPaymentDateRangeLabel('', '', 'DD MMM YYYY'), 'All Dates');
  assert.equal(
    formatPaymentDateRangeLabel('2026-12-01', '2026-12-31', 'DD MMM YYYY'),
    '01 Dec 2026 to 31 Dec 2026'
  );
  assert.equal(formatPaymentDateRangeLabel('2026-12-01', '', 'DD MMM YYYY'), 'From 01 Dec 2026');
  assert.equal(formatPaymentDateRangeLabel('', '2026-12-31', 'DD MMM YYYY'), 'Up to 31 Dec 2026');
});

test('buildPaymentsReportFilename builds descriptive sanitized PDF filename', () => {
  assert.equal(
    buildPaymentsReportFilename('', ''),
    'US-Printings-Payments-Received.pdf'
  );
  assert.equal(
    buildPaymentsReportFilename('2026-12-01', '2026-12-31'),
    'US-Printings-Payments-Received-2026-12-01-to-2026-12-31.pdf'
  );
});
