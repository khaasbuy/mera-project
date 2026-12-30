import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildInvoiceBaseFilename,
  buildInvoiceFilename,
  reserveDownloadedInvoiceFilename,
  resetDownloadedInvoiceFilenames,
  resolveUniqueFilename,
  sanitizeFilenameSegment,
} from './invoiceFilename';

test('buildInvoiceFilename matches CustomerName_Invoice_InvoiceNumber format', () => {
  assert.equal(
    buildInvoiceFilename({ customer_name: 'Muhammad Ahmed', invoice_number: '001' }, 'pdf'),
    'Muhammad_Ahmed_Invoice_001.pdf'
  );
  assert.equal(
    buildInvoiceFilename({ customer_name: 'Muhammad Ahmed', invoice_number: '001' }, 'xlsx'),
    'Muhammad_Ahmed_Invoice_001.xlsx'
  );
  assert.equal(
    buildInvoiceFilename({ customer_name: 'Tariq Mahmood', invoice_number: 'INV-0042' }, 'pdf'),
    'Tariq_Mahmood_Invoice_INV-0042.pdf'
  );
});

test('sanitizeFilenameSegment strips invalid filename characters and collapses separators', () => {
  assert.equal(
    sanitizeFilenameSegment('Ali / Raza: Print*Co? <1>"2"|3\\4', 'Customer'),
    'Ali_Raza_PrintCo_123_4'
  );
  assert.equal(
    sanitizeFilenameSegment('  ..Muhammad   Ahmed..  ', 'Customer'),
    'Muhammad_Ahmed'
  );
  assert.equal(
    sanitizeFilenameSegment('   <>:"|?*   ', 'Customer'),
    'Customer'
  );
  assert.equal(
    sanitizeFilenameSegment('Line1\nLine2\tCo', 'Customer'),
    'Line1Line2Co'
  );
});

test('buildInvoiceBaseFilename falls back to company name then Customer', () => {
  assert.equal(
    buildInvoiceBaseFilename('', 'INV-0010', 'Prime Press'),
    'Prime_Press_Invoice_INV-0010'
  );
  assert.equal(
    buildInvoiceBaseFilename(null, 'INV-0010', ''),
    'Customer_Invoice_INV-0010'
  );
});

test('resolveUniqueFilename prevents duplicate filenames case-insensitively', () => {
  const used = new Set<string>();
  assert.equal(resolveUniqueFilename('Muhammad_Ahmed_Invoice_001.pdf', used), 'Muhammad_Ahmed_Invoice_001.pdf');
  assert.equal(resolveUniqueFilename('muhammad_ahmed_invoice_001.pdf', used), 'muhammad_ahmed_invoice_001_2.pdf');
  assert.equal(resolveUniqueFilename('Muhammad_Ahmed_Invoice_001.pdf', used), 'Muhammad_Ahmed_Invoice_001_3.pdf');
  assert.equal(resolveUniqueFilename('Muhammad_Ahmed_Invoice_001.xlsx', used), 'Muhammad_Ahmed_Invoice_001.xlsx');
});

test('reserveDownloadedInvoiceFilename avoids overwriting repeated downloads in a session', () => {
  resetDownloadedInvoiceFilenames();
  assert.equal(
    reserveDownloadedInvoiceFilename('Muhammad_Ahmed_Invoice_001.pdf'),
    'Muhammad_Ahmed_Invoice_001.pdf'
  );
  assert.equal(
    reserveDownloadedInvoiceFilename('Muhammad_Ahmed_Invoice_001.pdf'),
    'Muhammad_Ahmed_Invoice_001_2.pdf'
  );
  assert.equal(
    reserveDownloadedInvoiceFilename('Muhammad_Ahmed_Invoice_001.xlsx'),
    'Muhammad_Ahmed_Invoice_001.xlsx'
  );
  resetDownloadedInvoiceFilenames();
});
