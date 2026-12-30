import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FullPageForm } from './FullPageForm';

test('FullPageForm keeps top header clean and places Back, Cancel, and Submit exclusively in bottom action bar', () => {
  const html = renderToStaticMarkup(
    <FullPageForm
      open
      onClose={() => {}}
      title="Issue New Invoice"
      description="Create a commercial invoice from a customer job order."
      backLabel="Back to Invoices"
      cancelLabel="Cancel"
      submitLabel="Issue Invoice"
      onSubmit={(e) => e.preventDefault()}
    >
      <div>
        <label htmlFor="inv-no">Invoice Number</label>
        <input id="inv-no" type="text" defaultValue="INV-0001" />
      </div>
    </FullPageForm>
  );

  // Split at the bottom action bar marker to inspect header/body vs footer independently
  const barIdx = html.indexOf('data-testid="form-bottom-action-bar"');
  assert.ok(barIdx > 0, 'Expected bottom action bar to render');
  const beforeFooter = html.slice(0, barIdx);
  const footer = html.slice(barIdx);

  // Top header and form body contain heading + description + input, ZERO action buttons
  assert.ok(beforeFooter.includes('Issue New Invoice'));
  assert.ok(beforeFooter.includes('Create a commercial invoice from a customer job order.'));
  assert.ok(beforeFooter.includes('Invoice Number'));
  assert.ok(!beforeFooter.includes('<button'), 'Top header/form wrapper must not render duplicate buttons');

  // Bottom action bar has exact 1 Back, 1 Cancel, 1 Submit
  assert.equal((footer.match(/Back to Invoices/g) || []).length, 2); // aria-label + span text
  assert.equal((footer.match(/<button/g) || []).length, 3, 'Bottom bar must contain exactly 3 buttons');
  assert.equal((footer.match(/type="submit"/g) || []).length, 1);
  assert.ok(footer.includes('Cancel'));
  assert.ok(footer.includes('Issue Invoice'));
});

test('FullPageForm non-submit/hideFooter view (e.g. Supplier Ledger) keeps Back button in bottom bar only', () => {
  const html = renderToStaticMarkup(
    <FullPageForm
      open
      onClose={() => {}}
      title="Alpha Paper — Supplier Ledger"
      description="View supplier purchase/payment history and record supplier payments."
      backLabel="Back to Suppliers"
      hideFooter
    >
      <div>Ledger Table</div>
    </FullPageForm>
  );

  const barIdx = html.indexOf('data-testid="form-bottom-action-bar"');
  assert.ok(barIdx > 0, 'Expected bottom action bar even for hideFooter/non-submit views');
  const beforeFooter = html.slice(0, barIdx);
  const footer = html.slice(barIdx);

  assert.ok(!beforeFooter.includes('<button'), 'Top header must not contain Back button');
  assert.equal((footer.match(/<button/g) || []).length, 1, 'Non-submit bottom bar must show only Back button');
  assert.ok(footer.includes('Back to Suppliers'));
  assert.ok(!footer.includes('type="submit"'));
});
