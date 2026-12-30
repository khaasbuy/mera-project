import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractDynamicJobOrderItemFields,
  formatSpecFieldsDescription,
  formatSpecFieldsLines,
  humanizeFieldKey,
  parseInvoiceSpecFields,
  resolveInvoiceItemSpecFields,
} from './invoiceFields.ts';

test('humanizeFieldKey formats snake_case and printing acronyms cleanly', () => {
  assert.equal(humanizeFieldKey('paper_type'), 'Paper Type');
  assert.equal(humanizeFieldKey('gsm'), 'GSM');
  assert.equal(humanizeFieldKey('spot_uv_finish'), 'Spot UV Finish');
  assert.equal(humanizeFieldKey('machine_name'), 'Machine');
  assert.equal(humanizeFieldKey('bindingStyle'), 'Binding Style');
});

test('extractDynamicJobOrderItemFields imports default, custom, and future unknown fields automatically', () => {
  const fields = extractDynamicJobOrderItemFields(
    {
      id: 99,
      job_order_id: 12,
      product_id: 5,
      product_name: 'Corporate Brochure',
      product_category: 'Brochures',
      quantity: 2000,
      unit: 'pcs',
      unit_rate: 45,
      line_total: 90000,
      custom_width: '210mm',
      custom_height: '297mm',
      paper_type: 'Art Card',
      gsm: '300 GSM',
      paper_size: '23x36 in',
      printing_colours: '4+4 CMYK',
      printing_sides: 'Double Sided',
      finishing: 'Matte Lamination',
      machine_name: 'Heidelberg XL 75',
      special_instructions: 'Match Pantone 286C',
      // Future unknown columns added later to Job Order schema
      binding_style: 'Smyth-Sewn',
      foiling_option: 'Gold Foil Front',
      extra_fields: [
        { label: 'Die Cut Code', value: 'DC-409' },
        { label: 'Packaging Note', value: 'Shrink wrap in packs of 50' },
        { label: 'Empty Ignored', value: '' },
      ],
    },
    {
      order_number: 'JO-2026-0042',
      customer_id: 1,
      customer_name: 'Test Customer',
      total_amount: 90000,
      coating_batch: 'AQ-2026-B',
      colour: '4+0', // must NOT override item's printing_colours
    }
  );

  const byLabel = new Map(fields.map((f) => [f.label, f.value]));

  // Default fields imported
  assert.equal(byLabel.get('Product Category'), 'Brochures');
  assert.equal(byLabel.get('Dimensions'), '210mm × 297mm');
  assert.equal(byLabel.get('Paper Type'), 'Art Card');
  assert.equal(byLabel.get('GSM'), '300 GSM');
  assert.equal(byLabel.get('Paper Size'), '23x36 in');
  assert.equal(byLabel.get('Printing Colours'), '4+4 CMYK');
  assert.equal(byLabel.get('Printing Sides'), 'Double Sided');
  assert.equal(byLabel.get('Finishing'), 'Matte Lamination');
  assert.equal(byLabel.get('Machine'), 'Heidelberg XL 75');
  assert.equal(byLabel.get('Special Instructions'), 'Match Pantone 286C');

  // Future unknown columns discovered dynamically on both item & parent order
  assert.equal(byLabel.get('Binding Style'), 'Smyth-Sewn');
  assert.equal(byLabel.get('Foiling Option'), 'Gold Foil Front');
  assert.equal(byLabel.get('Coating Batch'), 'AQ-2026-B');

  // Custom extra fields imported dynamically (empty values skipped)
  assert.equal(byLabel.get('Die Cut Code'), 'DC-409');
  assert.equal(byLabel.get('Packaging Note'), 'Shrink wrap in packs of 50');
  assert.equal(byLabel.has('Empty Ignored'), false);

  // Financial/internal fields excluded from description
  assert.equal(byLabel.has('Id'), false);
  assert.equal(byLabel.has('Unit Rate'), false);
  assert.equal(byLabel.has('Line Total'), false);
  assert.equal(byLabel.has('Total Amount'), false);
  assert.equal(byLabel.has('Customer Name'), false);
});

test('multi-product items stay completely isolated with zero cross-mixing', () => {
  const itemA = extractDynamicJobOrderItemFields({
    product_name: 'Flyers',
    paper_type: 'Art Paper',
    gsm: '130 GSM',
    extra_fields: [{ label: 'Fold', value: 'Tri-Fold' }],
  });
  const itemB = extractDynamicJobOrderItemFields({
    product_name: 'Box Cartons',
    paper_type: 'Bleached Card',
    gsm: '350 GSM',
    extra_fields: [{ label: 'Embossing', value: 'Braille' }],
  });

  assert.equal(itemA.some((f) => f.label === 'Embossing'), false);
  assert.equal(itemB.some((f) => f.label === 'Fold'), false);
  assert.equal(itemA.find((f) => f.label === 'GSM')?.value, '130 GSM');
  assert.equal(itemB.find((f) => f.label === 'GSM')?.value, '350 GSM');
});

test('parse/resolve preserves edits, custom fields, order, and legacy invoices without duplicating', () => {
  const stored = [
    { label: 'Custom Field', value: 'Value 1', source: 'custom' as const },
    { label: 'GSM', value: '350 GSM (Updated)', source: 'job_order' as const },
  ];
  const json = JSON.stringify(stored);
  const parsed = parseInvoiceSpecFields(json);
  assert.deepEqual(parsed, stored);
  assert.deepEqual(resolveInvoiceItemSpecFields({ spec_fields_json: json }), stored);
  assert.deepEqual(resolveInvoiceItemSpecFields({ spec_fields: stored }), stored);

  // Legacy invoice without spec_fields keeps empty array so plain description is untouched
  assert.deepEqual(resolveInvoiceItemSpecFields({}), []);

  assert.equal(
    formatSpecFieldsDescription(stored),
    'Custom Field: Value 1 | GSM: 350 GSM (Updated)'
  );
  assert.equal(
    formatSpecFieldsLines(stored),
    'Custom Field: Value 1\nGSM: 350 GSM (Updated)'
  );
});
