import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildInvoicesZipFilename,
  crc32,
  createZipBytes,
  dedupeZipEntryNames,
} from './zip';

test('crc32 matches standard IEEE 802.3 test vector', () => {
  const data = new TextEncoder().encode('123456789');
  assert.equal(crc32(data), 0xcbf43926);
});

test('dedupeZipEntryNames preserves unique names and suffixes collisions', () => {
  assert.deepEqual(
    dedupeZipEntryNames(['INV-0001.pdf', 'INV-0002.pdf', 'inv-0001.pdf', 'INV-0001.pdf']),
    ['INV-0001.pdf', 'INV-0002.pdf', 'inv-0001-2.pdf', 'INV-0001-3.pdf']
  );
});

test('buildInvoicesZipFilename reflects status and date range filters', () => {
  assert.equal(
    buildInvoicesZipFilename({ status: 'all', fromDate: '', toDate: '' }),
    'US-Printings-Invoices-All-Statuses.zip'
  );
  assert.equal(
    buildInvoicesZipFilename({ status: 'Paid', fromDate: '2026-12-01', toDate: '2026-12-31' }),
    'US-Printings-Invoices-Paid-2026-12-01-to-2026-12-31.zip'
  );
  assert.equal(
    buildInvoicesZipFilename({ status: 'Partially Paid', fromDate: '2026-12-01', toDate: '' }),
    'US-Printings-Invoices-Partially-Paid-from-2026-12-01.zip'
  );
  assert.equal(
    buildInvoicesZipFilename({ status: 'Unpaid', fromDate: '', toDate: '2026-12-15' }),
    'US-Printings-Invoices-Unpaid-until-2026-12-15.zip'
  );
});

test('createZipBytes writes valid local headers, central directory, and EOCD', () => {
  const enc = new TextEncoder();
  const contentA = enc.encode('%PDF-1.4\nINV-0001');
  const contentB = enc.encode('%PDF-1.4\nINV-0002');
  const zip = createZipBytes([
    { name: 'INV-0001.pdf', data: contentA, modifiedAt: new Date(2026, 11, 29, 10, 30, 0) },
    { name: 'INV-0002.pdf', data: contentB, modifiedAt: new Date(2026, 11, 29, 10, 35, 0) },
  ]);

  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  // First local header signature
  assert.equal(view.getUint32(0, true), 0x04034b50);
  // EOCD record is the last 22 bytes
  const eocdOffset = zip.byteLength - 22;
  assert.equal(view.getUint32(eocdOffset, true), 0x06054b50);
  assert.equal(view.getUint16(eocdOffset + 8, true), 2);
  assert.equal(view.getUint16(eocdOffset + 10, true), 2);
  // Central directory starts with expected signature
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  assert.equal(view.getUint32(cdOffset, true), 0x02014b50);
  // Entry checksum matches CRC-32 of contentA
  assert.equal(view.getUint32(cdOffset + 16, true), crc32(contentA));
});
