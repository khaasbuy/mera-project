import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { jsPDF } from 'jspdf';
import type { CompanySettings, MachineSlip } from '../types/erp';
import {
  A5_HEIGHT_PT,
  A5_WIDTH_PT,
  MACHINE_SLIP_A5,
  SLIP_COLORS_RGB,
  computeMachineSlipLayout,
  measureHelveticaWidth,
  wrapSlipText,
} from './machineSlipLayout';

const DEFAULT_SETTINGS: Partial<CompanySettings> = {
  company_name: 'US PRINTINGS',
  tagline: 'Customized Printing Solutions',
  address: 'Plot 14-B, Industrial Printing Market, Lahore, Pakistan',
  phone: '+92 42 3578 4410',
  email: 'info@usprintings.com.pk',
  date_format: 'DD MMM YYYY',
};

function loadRealMachineSlips(): MachineSlip[] {
  const db = new DatabaseSync('database.db', { readOnly: true });
  try {
    const rows = db
      .prepare(
        `SELECT ms.id, ms.slip_number, ms.job_order_id, ms.machine_id, ms.machine_name,
                ms.operator_name, ms.slip_date, ms.production_notes, ms.reprint_count,
                ms.created_by, ms.created_at,
                jo.order_number, jo.due_date AS delivery_date,
                c.name AS customer_name, c.company_name AS customer_company
         FROM machine_slips ms
         JOIN job_orders jo ON jo.id = ms.job_order_id
         JOIN customers c ON c.id = jo.customer_id
         ORDER BY ms.id ASC`
      )
      .all() as Array<Record<string, unknown>>;

    return rows.map((slip) => {
      const rawItems = db
        .prepare(
          `SELECT product_name, quantity, unit, custom_width, custom_height, paper_type, gsm,
                  paper_size, printing_colours, printing_sides, finishing, special_instructions
           FROM job_order_items
           WHERE job_order_id = ?
           ORDER BY id ASC`
        )
        .all(Number(slip.job_order_id)) as Array<Record<string, unknown>>;

      return {
        id: Number(slip.id),
        slip_number: String(slip.slip_number),
        job_order_id: Number(slip.job_order_id),
        order_number: String(slip.order_number),
        customer_name: String(slip.customer_name),
        customer_company: String(slip.customer_company || ''),
        machine_id: slip.machine_id ? Number(slip.machine_id) : null,
        machine_name: String(slip.machine_name || ''),
        operator_name: String(slip.operator_name || ''),
        slip_date: String(slip.slip_date),
        delivery_date: String(slip.delivery_date),
        production_notes: String(slip.production_notes || ''),
        reprint_count: Number(slip.reprint_count || 0),
        created_by: String(slip.created_by || 'system'),
        created_at: String(slip.created_at),
        items: rawItems.map((it) => {
          const w = String(it.custom_width || '').trim();
          const h = String(it.custom_height || '').trim();
          return {
            product_name: String(it.product_name),
            quantity: Number(it.quantity),
            unit: String(it.unit || 'pcs'),
            product_size: w && h ? `${w} × ${h}` : w || h || String(it.paper_size || 'Standard'),
            paper_type: String(it.paper_type || ''),
            gsm: String(it.gsm || ''),
            paper_size: String(it.paper_size || ''),
            printing_colours: String(it.printing_colours || ''),
            printing_sides: String(it.printing_sides || ''),
            finishing: String(it.finishing || ''),
            special_instructions: String(it.special_instructions || ''),
          };
        }),
      };
    });
  } finally {
    db.close();
  }
}

function makePdfMeasure(doc: jsPDF) {
  return (text: string, fontSize: number, bold: boolean): number => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(fontSize);
    return doc.getTextWidth(text);
  };
}

function assertNoOverflowOrOverlap(slip: MachineSlip, settings: Partial<CompanySettings>) {
  const layout = computeMachineSlipLayout(slip, settings);
  assert.equal(layout.widthPt, A5_WIDTH_PT);
  assert.equal(layout.heightPt, A5_HEIGHT_PT);
  assert.ok(layout.pages.length >= 1);

  for (const page of layout.pages) {
    // Table rows strictly ordered and inside printable vertical area
    let prevBottom = 0;
    for (const row of page.tableRows) {
      assert.ok(row.y >= prevBottom - 0.01, `Table row overlaps previous row on page ${page.pageNumber}`);
      assert.ok(
        row.y + row.h <= MACHINE_SLIP_A5.heightPt - MACHINE_SLIP_A5.bottomMargin + 0.05,
        `Table row overflows bottom margin on page ${page.pageNumber}`
      );
      const totalRowW = row.cells.reduce((s, c) => s + c.w, 0);
      assert.ok(
        Math.abs(totalRowW - MACHINE_SLIP_A5.contentW) < 0.05,
        `Table width ${totalRowW} must equal contentW ${MACHINE_SLIP_A5.contentW}`
      );
      for (const cell of row.cells) {
        assert.ok(cell.x >= MACHINE_SLIP_A5.marginX - 0.05);
        assert.ok(cell.x + cell.w <= MACHINE_SLIP_A5.widthPt - MACHINE_SLIP_A5.marginX + 0.05);
        for (const ln of cell.lines) {
          const w = measureHelveticaWidth(ln.text, ln.fontSize, ln.bold);
          assert.ok(w <= cell.w - 6, `Cell text "${ln.text}" width ${w.toFixed(2)} exceeds cell width ${cell.w}`);
        }
      }
      prevBottom = row.y + row.h;
    }

    // All page texts stay within A5 bounds
    for (const t of page.texts) {
      assert.ok(t.x >= MACHINE_SLIP_A5.marginX - 0.05 && t.x <= MACHINE_SLIP_A5.widthPt - MACHINE_SLIP_A5.marginX + 0.05);
      assert.ok(t.y >= 0 && t.y <= MACHINE_SLIP_A5.heightPt);
    }

    // Footer present on every page
    const footerPageText = page.texts.find((t) => t.text === `Page ${page.pageNumber} of ${page.totalPages}`);
    assert.ok(footerPageText, `Missing Page ${page.pageNumber} of ${page.totalPages} footer`);
  }

  return layout;
}

test('A5 constants and table column widths match ISO 216 A5 portrait flush', () => {
  const colSum = MACHINE_SLIP_A5.tableColumns.reduce((sum, c) => sum + c.width, 0);
  assert.equal(A5_WIDTH_PT, 419.53);
  assert.equal(A5_HEIGHT_PT, 595.28);
  assert.ok(Math.abs(colSum - MACHINE_SLIP_A5.contentW) < 0.001, `Column sum ${colSum} !== ${MACHINE_SLIP_A5.contentW}`);
});

test('all real database machine slips render identically in pure layout and jsPDF metrics', () => {
  const slips = loadRealMachineSlips();
  assert.ok(slips.length > 0, 'Expected real machine_slips records in database.db');

  for (const slip of slips) {
    const pureLayout = assertNoOverflowOrOverlap(slip, DEFAULT_SETTINGS);
    const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a5' });
    const pdfLayout = computeMachineSlipLayout(slip, DEFAULT_SETTINGS, makePdfMeasure(doc));

    assert.equal(doc.internal.pageSize.getWidth(), A5_WIDTH_PT);
    assert.equal(doc.internal.pageSize.getHeight(), A5_HEIGHT_PT);
    assert.equal(pureLayout.pages.length, pdfLayout.pages.length, `Page count mismatch on ${slip.slip_number}`);

    // Verify every single text line, position, and wrap matches 1:1
    for (let p = 0; p < pureLayout.pages.length; p++) {
      const a = pureLayout.pages[p];
      const b = pdfLayout.pages[p];
      assert.equal(a.texts.length, b.texts.length, `Text count mismatch on ${slip.slip_number} p${p + 1}`);
      assert.equal(a.tableRows.length, b.tableRows.length, `Row count mismatch on ${slip.slip_number} p${p + 1}`);
      for (let i = 0; i < a.texts.length; i++) {
        assert.equal(a.texts[i].text, b.texts[i].text);
        assert.ok(Math.abs(a.texts[i].x - b.texts[i].x) < 0.05);
        assert.ok(Math.abs(a.texts[i].y - b.texts[i].y) < 0.05);
      }
    }

    // Verify zero financial strings appear anywhere on the slip
    const allText = pureLayout.pages
      .flatMap((p) => [
        ...p.texts.map((t) => t.text),
        ...p.tableRows.flatMap((r) => r.cells.flatMap((c) => c.lines.map((l) => l.text))),
      ])
      .join('\n');
    assert.ok(!/\b(PKR|Rs\.?|subtotal|unit_rate|total_amount|balance due)\b/i.test(allText));
  }

  // Verify reprint slip explicitly displays Reprint #1
  const reprintSlip = slips.find((s) => s.reprint_count > 0);
  assert.ok(reprintSlip, 'Expected a reprint slip in database.db');
  const reprintLayout = computeMachineSlipLayout(reprintSlip, DEFAULT_SETTINGS);
  assert.equal(reprintLayout.model.reprintNote, `Reprint #${reprintSlip.reprint_count}  |  Floor Copy`);
  assert.ok(reprintLayout.pages[0].texts.some((t) => t.text.includes(`Copy: Reprint #${reprintSlip.reprint_count}`)));
});

test('handles long customer names, long descriptions, unbroken tokens, varying quantities, and missing optional fields', () => {
  const edgeSlip: MachineSlip = {
    id: 999,
    slip_number: 'MS-EDGE-9999',
    job_order_id: 999,
    order_number: 'JO-EDGE-9999',
    customer_name: 'Muhammad Abdullah Al-Mansoor International Commercial Packaging & Distribution Corporation Ltd.',
    machine_id: null,
    machine_name: '',
    operator_name: '',
    slip_date: '2026-12-30',
    delivery_date: '',
    production_notes: '',
    reprint_count: 2,
    created_by: 'test',
    created_at: '2026-12-30T00:00:00Z',
    items: [
      {
        product_name: 'Deluxe Die-Cut Packaging Sleeve With Embossed Foil Stamping & Custom Window Cutout SKU_ABCDEFGHIJKLMNOPQRSTUVWXYZ01234567890123456789',
        quantity: 125000,
        unit: 'pcs',
        product_size: '18 × 24 inches',
        paper_type: 'Bleached Ivory Board',
        gsm: '400 GSM',
        paper_size: '25 × 36 in',
        printing_colours: '4+4 CMYK + Pantone Gold Metallic',
        printing_sides: 'Double Side',
        finishing: 'Matte Lamination + Spot UV + Die-Cut + Creasing',
        special_instructions: 'Match approved wet proof before starting full production run. Check registration every 500 sheets.',
      },
      {
        product_name: 'Minimal Item With Missing Specs',
        quantity: 1,
        unit: '',
        product_size: '',
        paper_type: '',
        gsm: '',
        paper_size: '',
        printing_colours: '',
        printing_sides: '',
        finishing: '',
        special_instructions: '',
      },
      {
        product_name: 'Bulk Flyers',
        quantity: 1000000,
        unit: 'sheets',
        product_size: 'A5',
        paper_type: 'Art Paper',
        gsm: '130 GSM',
        paper_size: '20 × 30',
        printing_colours: '4+0 CMYK',
        printing_sides: 'Single Side',
        finishing: 'Cut to Size',
        special_instructions: '',
      },
    ],
  };

  const layout = assertNoOverflowOrOverlap(edgeSlip, { company_name: 'US PRINTINGS' });
  const rowTexts = layout.pages[0].tableRows.map((r) =>
    r.cells.map((c) => c.lines.map((l) => l.text).join(' '))
  );
  // Missing specs row MUST show explicit '—' rather than blank (fixes PrintRoot bug)
  assert.equal(rowTexts[2][2], '—');
  assert.equal(rowTexts[2][3], '—');
  assert.equal(rowTexts[2][4], '1 pcs');
  // Unassigned machine & missing operator fallbacks
  const p1Texts = layout.pages[0].texts.map((t) => t.text).join('\n');
  assert.ok(p1Texts.includes('Machine: Unassigned'));
  assert.ok(p1Texts.includes('Operator: —'));
  // Empty production_notes omits Press & Production Notes box
  assert.ok(!p1Texts.includes('PRESS & PRODUCTION NOTES'));
  // Quantities formatted with separators
  assert.ok(rowTexts[1][4].includes('125,000 pcs'));
  assert.ok(rowTexts[3][4].includes('1,000,000 sheets'));
});

test('empty items array renders a safe placeholder row with zero crash', () => {
  const emptySlip: MachineSlip = {
    id: 1,
    slip_number: 'MS-EMPTY-001',
    job_order_id: 1,
    order_number: 'JO-EMPTY-001',
    customer_name: '',
    machine_id: null,
    machine_name: '',
    operator_name: '',
    slip_date: '2026-12-30',
    delivery_date: '2026-12-31',
    production_notes: '',
    reprint_count: 0,
    created_by: 'test',
    created_at: '2026-12-30T00:00:00Z',
    items: [],
  };
  const layout = assertNoOverflowOrOverlap(emptySlip, DEFAULT_SETTINGS);
  assert.equal(layout.pages.length, 1);
  assert.equal(layout.pages[0].tableRows.length, 2); // header + placeholder row
  assert.ok(layout.pages[0].tableRows[1].cells[1].lines[0].text.includes('No production items'));
});

test('multi-page slip repeats table header, renders continuation header, and outputs exact A5 PDF MediaBox', () => {
  const manyItems = Array.from({ length: 18 }, (_, i) => ({
    product_name: `Catalog Booklet Section ${i + 1}`,
    quantity: (i + 1) * 500,
    unit: 'pcs',
    product_size: 'A4 Folded',
    paper_type: 'Matte Art Paper',
    gsm: '150 GSM',
    paper_size: '23 × 36 in',
    printing_colours: '4+4 CMYK',
    printing_sides: 'Double Side',
    finishing: 'Center Pin + Trim',
    special_instructions: `Verify fold alignment and ink density for batch #${i + 1}.`,
  }));

  const multiSlip: MachineSlip = {
    id: 777,
    slip_number: 'MS-MULTI-001',
    job_order_id: 777,
    order_number: 'JO-MULTI-001',
    customer_name: 'Horizon Publications',
    machine_id: 1,
    machine_name: 'Heidelberg Speedmaster XL 75',
    operator_name: 'Imran Qureshi',
    slip_date: '2026-12-30',
    delivery_date: '2027-01-05',
    production_notes: 'Keep bundles labeled sequentially by section number. Inspect colour bar on every stack.',
    reprint_count: 0,
    created_by: 'test',
    created_at: '2026-12-30T00:00:00Z',
    items: manyItems,
  };

  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a5' });
  const layout = assertNoOverflowOrOverlap(multiSlip, DEFAULT_SETTINGS);
  assert.ok(layout.pages.length >= 2, `Expected multi-page slip, got ${layout.pages.length} page(s)`);
  assert.equal(layout.pages[0].isContinuation, false);
  assert.equal(layout.pages[1].isContinuation, true);
  // Repeated table header on continuation page
  assert.equal(layout.pages[1].tableRows[0].cells[0].fill, 'navy');
  assert.equal(layout.pages[1].tableRows[0].cells[1].lines[0].text, 'Product & Size');
  // Continuation header text on page 2
  assert.ok(layout.pages[1].texts.some((t) => t.text.includes('MS-MULTI-001')));

  // Render into jsPDF using exact same drawing loop as exportMachineSlipPDF and inspect MediaBox
  layout.pages.forEach((page, pageIdx) => {
    if (pageIdx > 0) doc.addPage();
    doc.setFillColor(...SLIP_COLORS_RGB.white);
    doc.rect(0, 0, layout.widthPt, layout.heightPt, 'F');
    for (const r of page.rects) {
      const style = r.fill && r.stroke ? 'FD' : r.fill ? 'F' : r.stroke ? 'S' : '';
      if (!style) continue;
      if (r.fill) doc.setFillColor(...SLIP_COLORS_RGB[r.fill]);
      if (r.stroke) {
        doc.setDrawColor(...SLIP_COLORS_RGB[r.stroke]);
        doc.setLineWidth(r.strokeWidth || 0.5);
      }
      if (r.radius && r.radius > 0) doc.roundedRect(r.x, r.y, r.w, r.h, r.radius, r.radius, style);
      else doc.rect(r.x, r.y, r.w, r.h, style);
    }
    for (const row of page.tableRows) {
      for (const cell of row.cells) {
        doc.setFillColor(...SLIP_COLORS_RGB[cell.fill]);
        doc.setDrawColor(...SLIP_COLORS_RGB[cell.stroke]);
        doc.setLineWidth(cell.strokeWidth);
        doc.rect(cell.x, cell.y, cell.w, cell.h, 'FD');
        for (const ln of cell.lines) {
          doc.setFont('helvetica', ln.bold ? 'bold' : 'normal');
          doc.setFontSize(ln.fontSize);
          doc.setTextColor(...SLIP_COLORS_RGB[ln.color]);
          doc.text(ln.text, ln.x, ln.y, { align: ln.align });
        }
      }
    }
  });

  const pdfText = doc.output();
  const match = pdfText.match(/\/MediaBox\s*\[\s*0\s+0\s+([0-9.]+)\s+([0-9.]+)\s*\]/);
  assert.ok(match, 'Expected /MediaBox in generated PDF');
  assert.ok(Math.abs(Number(match[1]) - A5_WIDTH_PT) < 0.05);
  assert.ok(Math.abs(Number(match[2]) - A5_HEIGHT_PT) < 0.05);
  assert.equal(doc.getNumberOfPages(), layout.pages.length);
});

test('wrapSlipText breaks overlong unbroken strings cleanly', () => {
  const longToken = 'X'.repeat(80);
  const lines = wrapSlipText(longToken, 80, 6.9, false);
  assert.ok(lines.length > 2);
  for (const ln of lines) {
    assert.ok(measureHelveticaWidth(ln, 6.9, false) <= 80.1);
  }
});
