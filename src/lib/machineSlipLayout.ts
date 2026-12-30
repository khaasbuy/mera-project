import type { CompanySettings, MachineSlip } from '../types/erp';
import { formatDisplayDate } from './erpMath';
import { US_PRINTINGS_LOGO_ASPECT } from '../assets/usPrintingsLogoData';

/**
 * SINGLE SOURCE OF TRUTH — US Printings A5 Machine Production Slip Layout Engine.
 *
 * Strictly ISO 216 A5 portrait (148 × 210 mm = 419.53 × 595.28 pt).
 * Both the unified React component (on-screen Preview + browser Print) and
 * the jsPDF vector exporter consume the EXACT same computed page geometry
 * (`MachineSlipPageLayout[]`) so dimensions, margins, typography, wrapping,
 * table borders, logo placement, spacing, and page breaks match 1:1.
 *
 * Strictly production-only: financial fields are never included.
 */

export const A5_WIDTH_MM = 148;
export const A5_HEIGHT_MM = 210;
export const A5_WIDTH_PT = 419.53; // exact match with jsPDF format: 'a5', unit: 'pt'
export const A5_HEIGHT_PT = 595.28;

export const SLIP_COLORS = {
  navy: '#172554',
  blue: '#1D4ED8',
  text: '#0F172A',
  muted: '#475569',
  subtle: '#64748B',
  line: '#E2E8F0',
  border: '#CBD5E1',
  altRow: '#F8FAFC',
  white: '#FFFFFF',
} as const;

export const SLIP_COLORS_RGB = {
  navy: [23, 37, 84] as [number, number, number],
  blue: [29, 78, 216] as [number, number, number],
  text: [15, 23, 42] as [number, number, number],
  muted: [71, 85, 105] as [number, number, number],
  subtle: [100, 116, 139] as [number, number, number],
  line: [226, 232, 240] as [number, number, number],
  border: [203, 213, 225] as [number, number, number],
  altRow: [248, 250, 252] as [number, number, number],
  white: [255, 255, 255] as [number, number, number],
} as const;

export type SlipColorKey = keyof typeof SLIP_COLORS;
export type SlipTextAlign = 'left' | 'center' | 'right';

export const MACHINE_SLIP_A5 = {
  widthPt: A5_WIDTH_PT,
  heightPt: A5_HEIGHT_PT,
  widthMm: A5_WIDTH_MM,
  heightMm: A5_HEIGHT_MM,
  marginX: 24, // ~8.47 mm
  contentW: Number((A5_WIDTH_PT - 48).toFixed(2)), // 371.53 pt
  headerRuleY: 66,
  contentStartY: 76,
  contTop: 34,
  bottomMargin: 36,
  footerLineY: A5_HEIGHT_PT - 26, // 569.28 pt
  footerTextY: A5_HEIGHT_PT - 16, // 579.28 pt
  logo: {
    x: 24,
    y: 11,
    width: 104,
    height: 104 / US_PRINTINGS_LOGO_ASPECT,
  },
  contLogo: {
    x: 24,
    y: 7,
    width: 66,
    height: 66 / US_PRINTINGS_LOGO_ASPECT,
  },
  tableColumns: [
    { key: 'index', label: '#', width: 20, align: 'center' as SlipTextAlign },
    { key: 'product', label: 'Product & Size', width: 111.53, align: 'left' as SlipTextAlign },
    { key: 'paper', label: 'Paper / GSM / Size', width: 89, align: 'left' as SlipTextAlign },
    { key: 'finish', label: 'Colours / Finishing', width: 96, align: 'left' as SlipTextAlign },
    { key: 'qty', label: 'Quantity', width: 55, align: 'right' as SlipTextAlign },
  ] as const,
  // Note: 20 + 111.53 + 89 + 96 + 55 = 371.53 pt (exact flush fit with contentW)
  checklistItems: [
    'Proof Approved',
    'Paper / GSM Verified',
    'Colour Match OK',
    'Cutting / Finishing',
    'Packed & Counted',
  ] as const,
  signatureLabels: ['Press Operator', 'QC Supervisor', 'Dispatch Handover'] as const,
  footerNote: 'SHOP FLOOR COPY — INTERNAL USE ONLY. Financial values are excluded.',
  sectionTitle: 'Production Items & Press Specifications',
} as const;

const WIN_ANSI_SAFE_HIGH = new Set([
  0x2013, // –
  0x2014, // —
  0x2018, // ‘
  0x2019, // ’
  0x201c, // “
  0x201d, // ”
  0x2022, // •
  0x2026, // …
  0x20ac, // €
]);

/**
 * Matches jsPDF's WinAnsi Helvetica sanitization so Preview, Print, and PDF
 * render the exact same characters and never trigger UTF-16BE spacing bugs.
 */
export function sanitizeSlipText(value: unknown): string {
  const raw = String(value ?? '');
  if (!raw) return '';
  const out = raw
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/\s*[\u2192\u21D2\u279C\u27F6]\s*/g, ' to ')
    .replace(/\s*[\u2190\u27F5]\s*/g, ' <- ')
    .replace(/\s*\u2194\s*/g, ' <-> ')
    .replace(/\u2212/g, '-')
    .replace(/\u2248/g, '~')
    .replace(/\u2260/g, '!=')
    .replace(/\u2264/g, '<=')
    .replace(/\u2265/g, '>=')
    .replace(/\u00B1/g, '+/-')
    .replace(/[\u2713\u2714]/g, '[x]')
    .replace(/[\u2715\u2716\u2717]/g, 'x')
    .replace(/\u20A8/g, 'Rs ');

  let cleaned = '';
  for (let i = 0; i < out.length; i++) {
    const code = out.charCodeAt(i);
    if (
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      (code >= 0x20 && code <= 0x7e) ||
      (code >= 0xa0 && code <= 0xff) ||
      WIN_ANSI_SAFE_HIGH.has(code)
    ) {
      cleaned += out[i];
    }
  }
  return cleaned;
}

// Exact character advance unit widths matching jsPDF's built-in Helvetica & Helvetica-Bold.
const HELVETICA_NORMAL_WIDTHS: Record<string, number> = {
  '0': 0.55, '1': 0.55, '2': 0.55, '3': 0.55, '4': 0.55, '5': 0.55, '6': 0.55, '7': 0.55, '8': 0.55, '9': 0.55,
  ' ': 0.28, '!': 0.28, '"': 0.35, '#': 0.55, '$': 0.55, '%': 0.89, '&': 0.66, "'": 0.19, '(': 0.33, ')': 0.33,
  '*': 0.39, '+': 0.58, ',': 0.28, '-': 0.33, '.': 0.28, '/': 0.28, ':': 0.28, ';': 0.28, '<': 0.58, '=': 0.58,
  '>': 0.58, '?': 0.55, '@': 1.01,
  A: 0.66, B: 0.66, C: 0.72, D: 0.72, E: 0.66, F: 0.61, G: 0.78, H: 0.72, I: 0.28, J: 0.5, K: 0.66, L: 0.55,
  M: 0.83, N: 0.72, O: 0.78, P: 0.66, Q: 0.78, R: 0.72, S: 0.66, T: 0.61, U: 0.72, V: 0.66, W: 0.94, X: 0.66,
  Y: 0.66, Z: 0.61,
  '[': 0.28, '\\': 0.28, ']': 0.28, '^': 0.47, _: 0.55, '`': 0.33,
  a: 0.55, b: 0.55, c: 0.5, d: 0.55, e: 0.55, f: 0.28, g: 0.55, h: 0.55, i: 0.22, j: 0.22, k: 0.5, l: 0.22,
  m: 0.83, n: 0.55, o: 0.55, p: 0.55, q: 0.55, r: 0.33, s: 0.5, t: 0.28, u: 0.55, v: 0.5, w: 0.72, x: 0.5,
  y: 0.5, z: 0.5,
  '{': 0.33, '|': 0.26, '}': 0.33, '~': 0.58,
  '—': 1.0, '–': 0.55, '‘': 0.22, '’': 0.22, '“': 0.33, '”': 0.33, '•': 0.35, '…': 1.0, '€': 0.53, '×': 0.53, '·': 0.28,
};

const HELVETICA_BOLD_WIDTHS: Record<string, number> = {
  '0': 0.55, '1': 0.55, '2': 0.55, '3': 0.55, '4': 0.55, '5': 0.55, '6': 0.55, '7': 0.55, '8': 0.55, '9': 0.55,
  ' ': 0.28, '!': 0.33, '"': 0.47, '#': 0.55, '$': 0.55, '%': 0.89, '&': 0.72, "'": 0.24, '(': 0.33, ')': 0.33,
  '*': 0.39, '+': 0.58, ',': 0.28, '-': 0.33, '.': 0.28, '/': 0.28, ':': 0.33, ';': 0.33, '<': 0.58, '=': 0.58,
  '>': 0.58, '?': 0.61, '@': 0.97,
  A: 0.72, B: 0.72, C: 0.72, D: 0.72, E: 0.66, F: 0.61, G: 0.78, H: 0.72, I: 0.28, J: 0.55, K: 0.72, L: 0.61,
  M: 0.83, N: 0.72, O: 0.78, P: 0.66, Q: 0.78, R: 0.72, S: 0.66, T: 0.61, U: 0.72, V: 0.66, W: 0.94, X: 0.66,
  Y: 0.66, Z: 0.61,
  '[': 0.33, '\\': 0.28, ']': 0.33, '^': 0.58, _: 0.55, '`': 0.33,
  a: 0.55, b: 0.61, c: 0.55, d: 0.61, e: 0.55, f: 0.33, g: 0.61, h: 0.61, i: 0.28, j: 0.28, k: 0.55, l: 0.28,
  m: 0.89, n: 0.61, o: 0.61, p: 0.61, q: 0.61, r: 0.39, s: 0.55, t: 0.33, u: 0.61, v: 0.55, w: 0.78, x: 0.55,
  y: 0.55, z: 0.5,
  '{': 0.39, '|': 0.28, '}': 0.39, '~': 0.58,
  '—': 1.0, '–': 0.55, '‘': 0.28, '’': 0.28, '“': 0.5, '”': 0.5, '•': 0.35, '…': 1.0, '€': 0.56, '×': 0.56, '·': 0.28,
};

export type TextMeasureFn = (text: string, fontSize: number, bold: boolean) => number;

export function measureHelveticaWidth(text: string, fontSize: number, bold: boolean): number {
  const safe = sanitizeSlipText(text);
  const table = bold ? HELVETICA_BOLD_WIDTHS : HELVETICA_NORMAL_WIDTHS;
  let units = 0;
  for (let i = 0; i < safe.length; i++) {
    units += table[safe[i]] ?? 0.55;
  }
  return units * fontSize;
}

export function fitSlipFontSize(
  text: string,
  maxWidth: number,
  startSize: number,
  minSize: number,
  bold: boolean,
  measure: TextMeasureFn = measureHelveticaWidth
): number {
  const safe = sanitizeSlipText(text);
  let size = startSize;
  while (size > minSize && measure(safe, size, bold) > maxWidth) {
    size = Number((size - 0.4).toFixed(2));
  }
  return Math.max(minSize, size);
}

/**
 * Deterministic word-wrapper that breaks on newlines, spaces, and (for overlong
 * unbroken tokens such as long SKUs or codes) character boundaries so text never
 * overflows its container in Preview, Print, or PDF.
 */
export function wrapSlipText(
  text: string,
  maxWidth: number,
  fontSize: number,
  bold: boolean,
  measure: TextMeasureFn = measureHelveticaWidth
): string[] {
  const safe = sanitizeSlipText(text).replace(/\r\n?/g, '\n');
  if (!safe) return [''];
  const effectiveMax = Math.max(fontSize, maxWidth);
  const paragraphs = safe.split('\n');
  const lines: string[] = [];

  for (const rawParagraph of paragraphs) {
    const paragraph = rawParagraph.trimEnd();
    if (!paragraph) {
      lines.push('');
      continue;
    }

    const words = paragraph.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }

    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (measure(candidate, fontSize, bold) <= effectiveMax) {
        current = candidate;
        continue;
      }

      if (current) {
        lines.push(current);
        current = '';
      }

      if (measure(word, fontSize, bold) <= effectiveMax) {
        current = word;
      } else {
        // Hard-break an unbroken token so it never clips outside column borders.
        let chunk = '';
        for (let i = 0; i < word.length; i++) {
          const ch = word[i];
          if (chunk && measure(chunk + ch, fontSize, bold) > effectiveMax) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        current = chunk;
      }
    }
    if (current) {
      lines.push(current);
    }
  }

  return lines.length > 0 ? lines : [''];
}

export interface SlipTextSpan {
  text: string;
  x: number;
  y: number; // alphabetic baseline in pt
  fontSize: number;
  bold: boolean;
  color: SlipColorKey;
  align: SlipTextAlign;
}

export interface SlipInfoColumnModel {
  heading: string;
  title?: string;
  lines: Array<{
    label: string;
    value: string;
    bold?: boolean;
    color?: SlipColorKey;
  }>;
}

export interface SlipItemRowModel {
  indexLabel: string;
  productLines: Array<{ text: string; bold: boolean; color: SlipColorKey }>;
  paperLines: string[];
  finishLines: string[];
  quantityText: string;
  isEmptyPlaceholder?: boolean;
}

export interface MachineSlipModel {
  slipNumber: string;
  orderNumber: string;
  companyName: string;
  addressLine: string;
  contactLine: string;
  title: string;
  reprintNote: string;
  issuedLabel: string;
  infoColumns: [SlipInfoColumnModel, SlipInfoColumnModel, SlipInfoColumnModel];
  rows: SlipItemRowModel[];
  productionNotes: string;
  checklistItems: readonly string[];
  signatureLabels: readonly string[];
  footerNote: string;
  sectionTitle: string;
}

export interface SlipRectPrimitive {
  x: number;
  y: number;
  w: number;
  h: number;
  fill?: SlipColorKey;
  stroke?: SlipColorKey;
  strokeWidth?: number;
  radius?: number;
}

export interface SlipLinePrimitive {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: SlipColorKey;
  width: number;
}

export interface SlipTableCellLayout {
  x: number;
  y: number;
  w: number;
  h: number;
  fill: SlipColorKey;
  stroke: SlipColorKey;
  strokeWidth: number;
  align: SlipTextAlign;
  lines: SlipTextSpan[];
}

export interface SlipTableRowLayout {
  y: number;
  h: number;
  cells: SlipTableCellLayout[];
}

export interface MachineSlipPageLayout {
  pageNumber: number;
  totalPages: number;
  isContinuation: boolean;
  rects: SlipRectPrimitive[];
  lines: SlipLinePrimitive[];
  texts: SlipTextSpan[];
  logo: { x: number; y: number; width: number; height: number };
  tableRows: SlipTableRowLayout[];
}

export interface MachineSlipLayoutResult {
  model: MachineSlipModel;
  widthPt: number;
  heightPt: number;
  pages: MachineSlipPageLayout[];
}

/**
 * Pure, production-only data projection shared across Preview, Print, and PDF.
 */
export function buildMachineSlipModel(
  slip: MachineSlip,
  settings: Partial<CompanySettings>
): MachineSlipModel {
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const slipNumber = sanitizeSlipText(slip.slip_number || '—');
  const orderNumber = sanitizeSlipText(slip.order_number || '—');
  const companyName = sanitizeSlipText(settings.company_name || 'US Printings');
  const addressLine = sanitizeSlipText(
    settings.address || settings.tagline || 'Customized Printing Solutions'
  );
  const contactLine = sanitizeSlipText(
    [settings.phone ? `Tel: ${settings.phone}` : '', settings.email || '']
      .filter(Boolean)
      .join('  |  ')
  );
  const reprintCount = Number(slip.reprint_count || 0);
  const reprintNote =
    reprintCount > 0 ? `Reprint #${reprintCount}  |  Floor Copy` : 'Internal Press-Floor Copy';
  const issuedDate = formatDisplayDate(slip.slip_date, dateFormat);
  const deliveryDate = formatDisplayDate(slip.delivery_date, dateFormat);
  const rawItems = Array.isArray(slip.items) ? slip.items : [];

  const infoColumns: [SlipInfoColumnModel, SlipInfoColumnModel, SlipInfoColumnModel] = [
    {
      heading: 'Order Reference',
      title: orderNumber,
      lines: [
        { label: 'Slip #', value: slipNumber },
        { label: 'Customer', value: sanitizeSlipText(slip.customer_name || '—') },
      ],
    },
    {
      heading: 'Schedule',
      lines: [
        { label: 'Slip Date', value: sanitizeSlipText(issuedDate) },
        { label: 'Delivery', value: sanitizeSlipText(deliveryDate), bold: true, color: 'text' },
        { label: 'Copy', value: reprintCount > 0 ? `Reprint #${reprintCount}` : 'Original' },
      ],
    },
    {
      heading: 'Press Assignment',
      lines: [
        { label: 'Machine', value: sanitizeSlipText(slip.machine_name || 'Unassigned'), bold: true, color: 'text' },
        { label: 'Operator', value: sanitizeSlipText(slip.operator_name || '—') },
        { label: 'Items', value: `${rawItems.length} item(s)` },
      ],
    },
  ];

  const rows: SlipItemRowModel[] =
    rawItems.length > 0
      ? rawItems.map((it, idx) => {
          const productLines: Array<{ text: string; bold: boolean; color: SlipColorKey }> = [
            { text: sanitizeSlipText(it.product_name || '—'), bold: true, color: 'text' },
          ];
          if (it.product_size && String(it.product_size).trim()) {
            productLines.push({
              text: `Size: ${sanitizeSlipText(it.product_size)}`,
              bold: false,
              color: 'muted',
            });
          }
          if (it.special_instructions && String(it.special_instructions).trim()) {
            productLines.push({
              text: `Note: ${sanitizeSlipText(it.special_instructions)}`,
              bold: false,
              color: 'muted',
            });
          }

          const paperParts = [it.paper_type, it.gsm, it.paper_size]
            .map((v) => sanitizeSlipText(v).trim())
            .filter(Boolean);
          const finishParts = [it.printing_colours, it.printing_sides, it.finishing]
            .map((v) => sanitizeSlipText(v).trim())
            .filter(Boolean);

          const qtyNum = Number(it.quantity);
          const formattedQty = Number.isFinite(qtyNum) ? qtyNum.toLocaleString() : '0';
          const unit = sanitizeSlipText(it.unit || 'pcs').trim() || 'pcs';

          return {
            indexLabel: String(idx + 1),
            productLines,
            paperLines: paperParts.length > 0 ? paperParts : ['—'],
            finishLines: finishParts.length > 0 ? finishParts : ['—'],
            quantityText: `${formattedQty} ${unit}`,
          };
        })
      : [
          {
            indexLabel: '—',
            productLines: [
              { text: 'No production items listed for this slip.', bold: false, color: 'muted' },
            ],
            paperLines: ['—'],
            finishLines: ['—'],
            quantityText: '—',
            isEmptyPlaceholder: true,
          },
        ];

  return {
    slipNumber,
    orderNumber,
    companyName,
    addressLine,
    contactLine,
    title: 'MACHINE PRODUCTION SLIP',
    reprintNote,
    issuedLabel: `Issued: ${sanitizeSlipText(issuedDate)}`,
    infoColumns,
    rows,
    productionNotes: sanitizeSlipText(slip.production_notes || '').trim(),
    checklistItems: MACHINE_SLIP_A5.checklistItems,
    signatureLabels: MACHINE_SLIP_A5.signatureLabels,
    footerNote: MACHINE_SLIP_A5.footerNote,
    sectionTitle: MACHINE_SLIP_A5.sectionTitle,
  };
}

interface MeasuredCell {
  lines: Array<{ text: string; bold: boolean; color: SlipColorKey }>;
  align: SlipTextAlign;
  x: number;
  w: number;
}

function makeBlankPage(pageNumber: number, isContinuation: boolean): MachineSlipPageLayout {
  return {
    pageNumber,
    totalPages: 1,
    isContinuation,
    rects: [],
    lines: [],
    texts: [],
    logo: isContinuation ? { ...MACHINE_SLIP_A5.contLogo } : { ...MACHINE_SLIP_A5.logo },
    tableRows: [],
  };
}

function buildTableHeaderRow(y: number): { row: SlipTableRowLayout; height: number } {
  const fontSize = 6.6;
  const padX = 4.2;
  const padY = 4.2;
  const lineH = 8.4;
  const rowH = lineH + padY * 2;
  const cols = MACHINE_SLIP_A5.tableColumns;
  let curX = MACHINE_SLIP_A5.marginX;

  const cells: SlipTableCellLayout[] = cols.map((col) => {
    const anchorX =
      col.align === 'right'
        ? curX + col.width - padX
        : col.align === 'center'
          ? curX + col.width / 2
          : curX + padX;
    const cell: SlipTableCellLayout = {
      x: curX,
      y,
      w: col.width,
      h: rowH,
      fill: 'navy',
      stroke: 'navy',
      strokeWidth: 0.4,
      align: col.align,
      lines: [
        {
          text: col.label,
          x: anchorX,
          y: y + rowH / 2 + fontSize * 0.34,
          fontSize,
          bold: true,
          color: 'white',
          align: col.align,
        },
      ],
    };
    curX += col.width;
    return cell;
  });

  return { row: { y, h: rowH, cells }, height: rowH };
}

function measureBodyRow(
  item: SlipItemRowModel,
  measure: TextMeasureFn
): { cells: MeasuredCell[]; height: number; fontSize: number; padX: number; padY: number; lineH: number } {
  const fontSize = 6.9;
  const padX = 4.0;
  const padY = 4.0;
  const lineH = 9.0;
  const cols = MACHINE_SLIP_A5.tableColumns;

  let curX = MACHINE_SLIP_A5.marginX;
  const colPositions = cols.map((col) => {
    const pos = { x: curX, w: col.width, align: col.align };
    curX += col.width;
    return pos;
  });

  // Column 0: #
  const c0Lines = wrapSlipText(item.indexLabel, colPositions[0].w - padX * 2, fontSize, false, measure).map(
    (text) => ({ text, bold: false, color: 'text' as SlipColorKey })
  );

  // Column 1: Product & Size (+ Note)
  const c1Lines: Array<{ text: string; bold: boolean; color: SlipColorKey }> = [];
  for (const seg of item.productLines) {
    const wrapped = wrapSlipText(seg.text, colPositions[1].w - padX * 2, fontSize, seg.bold, measure);
    for (const text of wrapped) {
      c1Lines.push({ text, bold: seg.bold, color: seg.color });
    }
  }

  // Column 2: Paper / GSM / Size
  const c2Lines: Array<{ text: string; bold: boolean; color: SlipColorKey }> = [];
  for (const part of item.paperLines) {
    const wrapped = wrapSlipText(part, colPositions[2].w - padX * 2, fontSize, false, measure);
    for (const text of wrapped) {
      c2Lines.push({ text, bold: false, color: part === '—' ? 'muted' : 'text' });
    }
  }

  // Column 3: Colours / Finishing
  const c3Lines: Array<{ text: string; bold: boolean; color: SlipColorKey }> = [];
  for (const part of item.finishLines) {
    const wrapped = wrapSlipText(part, colPositions[3].w - padX * 2, fontSize, false, measure);
    for (const text of wrapped) {
      c3Lines.push({ text, bold: false, color: part === '—' ? 'muted' : 'text' });
    }
  }

  // Column 4: Quantity
  const c4Lines = wrapSlipText(item.quantityText, colPositions[4].w - padX * 2, fontSize, true, measure).map(
    (text) => ({ text, bold: !item.isEmptyPlaceholder, color: (item.isEmptyPlaceholder ? 'muted' : 'text') as SlipColorKey })
  );

  const cells: MeasuredCell[] = [
    { lines: c0Lines, ...colPositions[0] },
    { lines: c1Lines, ...colPositions[1] },
    { lines: c2Lines, ...colPositions[2] },
    { lines: c3Lines, ...colPositions[3] },
    { lines: c4Lines, ...colPositions[4] },
  ];

  const maxLines = Math.max(1, ...cells.map((c) => c.lines.length));
  const height = Number((maxLines * lineH + padY * 2).toFixed(2));
  return { cells, height, fontSize, padX, padY, lineH };
}

function buildBodyRowAt(
  measured: ReturnType<typeof measureBodyRow>,
  y: number,
  rowIndex: number
): SlipTableRowLayout {
  const fill: SlipColorKey = rowIndex % 2 === 1 ? 'altRow' : 'white';
  const { cells: mCells, height, fontSize, padX, padY, lineH } = measured;
  const firstBaselineY = y + padY + fontSize * 0.85;

  const cells: SlipTableCellLayout[] = mCells.map((mc) => {
    const anchorX =
      mc.align === 'right'
        ? mc.x + mc.w - padX
        : mc.align === 'center'
          ? mc.x + mc.w / 2
          : mc.x + padX;
    return {
      x: mc.x,
      y,
      w: mc.w,
      h: height,
      fill,
      stroke: 'line',
      strokeWidth: 0.4,
      align: mc.align,
      lines: mc.lines.map((ln, idx) => ({
        text: ln.text,
        x: anchorX,
        y: Number((firstBaselineY + idx * lineH).toFixed(2)),
        fontSize,
        bold: ln.bold,
        color: ln.color,
        align: mc.align,
      })),
    };
  });

  return { y, h: height, cells };
}

/**
 * Computes the complete, exact page-by-page A5 layout of a Machine Slip.
 * Every coordinate is in pt relative to each page's top-left corner (0, 0).
 */
export function computeMachineSlipLayout(
  slip: MachineSlip,
  settings: Partial<CompanySettings>,
  measure: TextMeasureFn = measureHelveticaWidth
): MachineSlipLayoutResult {
  const model = buildMachineSlipModel(slip, settings);
  const { widthPt: pageW, heightPt: pageH, marginX: mx, contentW, headerRuleY, contentStartY, contTop, bottomMargin } =
    MACHINE_SLIP_A5;
  const maxBodyY = pageH - bottomMargin; // 559.28 pt

  const pages: MachineSlipPageLayout[] = [];
  let page = makeBlankPage(1, false);
  pages.push(page);

  const startNewPage = (): number => {
    page = makeBlankPage(pages.length + 1, true);
    pages.push(page);
    return contTop;
  };

  const ensureSpace = (currentY: number, minSpace: number): number => {
    if (currentY + minSpace > maxBodyY && currentY > contTop + 4) {
      return startNewPage();
    }
    return currentY;
  };

  // ==================== PAGE 1 HEADER ====================
  page.rects.push({ x: 0, y: 0, w: pageW, h: headerRuleY + 2, fill: 'white' });

  const leftMaxW = 204;
  let infoY = page.logo.y + page.logo.height + 7.5;
  const compFontSize = fitSlipFontSize(model.companyName, leftMaxW, 7.1, 5.8, true, measure);
  page.texts.push({
    text: model.companyName,
    x: mx,
    y: infoY,
    fontSize: compFontSize,
    bold: true,
    color: 'text',
    align: 'left',
  });
  infoY += 8.2;

  const addrLines = wrapSlipText(model.addressLine, leftMaxW, 6.1, false, measure);
  const addrText = addrLines.length > 1 ? `${addrLines[0]}…` : addrLines[0];
  page.texts.push({
    text: addrText,
    x: mx,
    y: infoY,
    fontSize: 6.1,
    bold: false,
    color: 'muted',
    align: 'left',
  });
  infoY += 7.8;

  if (model.contactLine) {
    const contactSize = fitSlipFontSize(model.contactLine, leftMaxW, 5.9, 5.0, false, measure);
    page.texts.push({
      text: model.contactLine,
      x: mx,
      y: infoY,
      fontSize: contactSize,
      bold: false,
      color: 'muted',
      align: 'left',
    });
  }

  // Right-aligned A5 title block
  const rightMaxW = pageW - mx - (mx + leftMaxW + 10);
  const titleSize = fitSlipFontSize(model.title, rightMaxW, 10.4, 7.6, true, measure);
  page.texts.push({
    text: model.title,
    x: pageW - mx,
    y: 23,
    fontSize: titleSize,
    bold: true,
    color: 'navy',
    align: 'right',
  });

  const slipNumSize = fitSlipFontSize(model.slipNumber, rightMaxW, 8.6, 6.8, true, measure);
  page.texts.push({
    text: model.slipNumber,
    x: pageW - mx,
    y: 34.5,
    fontSize: slipNumSize,
    bold: true,
    color: 'blue',
    align: 'right',
  });

  const reprintSize = fitSlipFontSize(model.reprintNote, rightMaxW, 6.4, 5.5, false, measure);
  page.texts.push({
    text: model.reprintNote,
    x: pageW - mx,
    y: 44.5,
    fontSize: reprintSize,
    bold: false,
    color: 'muted',
    align: 'right',
  });

  const issuedSize = fitSlipFontSize(model.issuedLabel, rightMaxW, 6.3, 5.2, false, measure);
  page.texts.push({
    text: model.issuedLabel,
    x: pageW - mx,
    y: 53.5,
    fontSize: issuedSize,
    bold: false,
    color: 'subtle',
    align: 'right',
  });

  page.lines.push({ x1: mx, y1: headerRuleY, x2: pageW - mx, y2: headerRuleY, color: 'blue', width: 1.1 });

  // ==================== 3-COLUMN INFO PANEL ====================
  const weights = [1.14, 0.98, 1.04];
  const innerPadX = 8.5;
  const innerPadY = 7.5;
  const colGap = 10;
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const availW = contentW - innerPadX * 2 - colGap * (model.infoColumns.length - 1);
  const colWidths = weights.map((w) => (availW * w) / totalWeight);

  const measuredCols = model.infoColumns.map((col, idx) => {
    const maxW = colWidths[idx];
    let h = 8.5;
    let titleLines: string[] = [];
    if (col.title) {
      titleLines = wrapSlipText(col.title, maxW, 8.1, true, measure);
      h += titleLines.length * 10 + 1.5;
    }
    const wrappedLines = col.lines
      .filter((l) => l.value !== '')
      .map((l) => {
        const text = l.label ? `${l.label}: ${l.value}` : l.value;
        const rows = wrapSlipText(text, maxW, 6.7, Boolean(l.bold), measure);
        h += Math.max(1, rows.length) * 8.8;
        return { ...l, rows };
      });
    return { col, maxW, titleLines, wrappedLines, h };
  });

  const panelH = Number((Math.max(...measuredCols.map((m) => m.h)) + innerPadY * 2).toFixed(2));
  page.rects.push({
    x: mx,
    y: contentStartY,
    w: contentW,
    h: panelH,
    fill: 'altRow',
    stroke: 'border',
    strokeWidth: 0.5,
    radius: 2.5,
  });
  page.rects.push({
    x: mx,
    y: contentStartY,
    w: 2.2,
    h: panelH,
    fill: 'blue',
  });

  let curX = mx + innerPadX;
  measuredCols.forEach((m, idx) => {
    let cy = contentStartY + innerPadY + 5.5;
    page.texts.push({
      text: m.col.heading.toUpperCase(),
      x: curX,
      y: cy,
      fontSize: 5.7,
      bold: true,
      color: 'blue',
      align: 'left',
    });
    cy += 9;

    for (const tLine of m.titleLines) {
      page.texts.push({
        text: tLine,
        x: curX,
        y: cy,
        fontSize: 8.1,
        bold: true,
        color: 'text',
        align: 'left',
      });
      cy += 10;
    }
    if (m.titleLines.length > 0) cy += 1;

    for (const ln of m.wrappedLines) {
      for (const rowText of ln.rows) {
        page.texts.push({
          text: rowText,
          x: curX,
          y: cy,
          fontSize: 6.7,
          bold: Boolean(ln.bold),
          color: ln.color || 'muted',
          align: 'left',
        });
        cy += 8.8;
      }
    }

    if (idx < measuredCols.length - 1) {
      const divX = curX + m.maxW + colGap / 2;
      page.lines.push({
        x1: divX,
        y1: contentStartY + 6,
        x2: divX,
        y2: contentStartY + panelH - 6,
        color: 'line',
        width: 0.4,
      });
    }
    curX += m.maxW + colGap;
  });

  // ==================== SECTION TITLE ====================
  let y = contentStartY + panelH + 10;
  page.rects.push({ x: mx, y, w: 2.2, h: 8.5, fill: 'blue' });
  page.texts.push({
    text: model.sectionTitle,
    x: mx + 6.5,
    y: y + 7.2,
    fontSize: 7.6,
    bold: true,
    color: 'navy',
    align: 'left',
  });
  y += 12.5;

  // ==================== PRODUCTION ITEMS TABLE ====================
  const headerInit = buildTableHeaderRow(y);
  page.tableRows.push(headerInit.row);
  y += headerInit.height;

  model.rows.forEach((item, idx) => {
    const measured = measureBodyRow(item, measure);
    if (y + measured.height > maxBodyY && page.tableRows.length > 1) {
      y = startNewPage();
      const contHead = buildTableHeaderRow(y);
      page.tableRows.push(contHead.row);
      y += contHead.height;
    }

    // Handle an extraordinarily tall single row gracefully by chunking cell lines
    // across pages only if a single row exceeds the entire continuation body height.
    const maxSingleRowHeight = maxBodyY - contTop - headerInit.height;
    if (measured.height > maxSingleRowHeight) {
      const maxLinesPerChunk = Math.max(
        4,
        Math.floor((maxSingleRowHeight - measured.padY * 2) / measured.lineH)
      );
      const totalLines = Math.max(...measured.cells.map((c) => c.lines.length));
      for (let startLine = 0; startLine < totalLines; startLine += maxLinesPerChunk) {
        if (startLine > 0) {
          y = startNewPage();
          const contHead = buildTableHeaderRow(y);
          page.tableRows.push(contHead.row);
          y += contHead.height;
        }
        const chunkCells: MeasuredCell[] = measured.cells.map((c) => ({
          ...c,
          lines: c.lines.slice(startLine, startLine + maxLinesPerChunk),
        }));
        const chunkMaxLines = Math.max(1, ...chunkCells.map((c) => c.lines.length));
        const chunkHeight = Number((chunkMaxLines * measured.lineH + measured.padY * 2).toFixed(2));
        page.tableRows.push(
          buildBodyRowAt({ ...measured, cells: chunkCells, height: chunkHeight }, y, idx)
        );
        y += chunkHeight;
      }
      return;
    }

    page.tableRows.push(buildBodyRowAt(measured, y, idx));
    y += measured.height;
  });

  y += 11;

  // ==================== PRESS & PRODUCTION NOTES ====================
  if (model.productionNotes) {
    const noteLines = wrapSlipText(model.productionNotes, contentW - 16, 6.9, false, measure);
    const boxH = Math.max(28, noteLines.length * 9.5 + 18);
    y = ensureSpace(y, boxH + 8);
    page.rects.push({
      x: mx,
      y,
      w: contentW,
      h: boxH,
      fill: 'altRow',
      stroke: 'border',
      strokeWidth: 0.5,
      radius: 2.5,
    });
    page.rects.push({ x: mx, y, w: 2.2, h: boxH, fill: 'blue' });
    page.texts.push({
      text: 'PRESS & PRODUCTION NOTES',
      x: mx + 8,
      y: y + 10.5,
      fontSize: 6.2,
      bold: true,
      color: 'navy',
      align: 'left',
    });
    noteLines.forEach((nl, i) => {
      page.texts.push({
        text: nl,
        x: mx + 8,
        y: y + 20.5 + i * 9.5,
        fontSize: 6.9,
        bold: false,
        color: 'text',
        align: 'left',
      });
    });
    y += boxH + 10;
  }

  // ==================== PRESS-FLOOR QUALITY CHECKLIST ====================
  const checkBoxH = 48;
  // Keep checklist + wastage lines + signature row together on the same page whenever possible.
  y = ensureSpace(y, checkBoxH + 84);
  page.rects.push({
    x: mx,
    y,
    w: contentW,
    h: checkBoxH,
    fill: 'white',
    stroke: 'border',
    strokeWidth: 0.5,
    radius: 2.5,
  });
  page.texts.push({
    text: 'PRESS-FLOOR QUALITY CHECKLIST',
    x: mx + 8,
    y: y + 11,
    fontSize: 6.2,
    bold: true,
    color: 'navy',
    align: 'left',
  });

  const checkColW = (contentW - 16) / 3;
  model.checklistItems.forEach((label, idx) => {
    const row = Math.floor(idx / 3);
    const col = idx % 3;
    const cx = mx + 8 + col * checkColW;
    const cy = y + 18 + row * 14;
    page.rects.push({
      x: cx,
      y: cy,
      w: 7.5,
      h: 7.5,
      stroke: 'muted',
      strokeWidth: 0.6,
    });
    page.texts.push({
      text: label,
      x: cx + 11,
      y: cy + 6.2,
      fontSize: 6.6,
      bold: false,
      color: 'text',
      align: 'left',
    });
  });
  y += checkBoxH + 11;

  // ==================== WASTAGE / REMARKS WRITE-IN LINES ====================
  page.texts.push({
    text: 'Wastage / Remarks:',
    x: mx,
    y: y + 8,
    fontSize: 6.6,
    bold: true,
    color: 'muted',
    align: 'left',
  });
  page.lines.push({ x1: mx + 68, y1: y + 9.5, x2: mx + contentW, y2: y + 9.5, color: 'border', width: 0.5 });
  page.lines.push({ x1: mx, y1: y + 23.5, x2: mx + contentW, y2: y + 23.5, color: 'border', width: 0.5 });
  y += 32;

  // ==================== 3-COLUMN SIGNATURE ROW ====================
  const sigGap = 18;
  const sigW = (contentW - sigGap * 2) / 3;
  const sigY = ensureSpace(y + 4, 38);
  model.signatureLabels.forEach((label, idx) => {
    const x1 = mx + idx * (sigW + sigGap);
    const x2 = x1 + sigW;
    page.lines.push({ x1, y1: sigY + 20, x2, y2: sigY + 20, color: 'border', width: 0.55 });
    page.texts.push({
      text: label,
      x: (x1 + x2) / 2,
      y: sigY + 30,
      fontSize: 6.5,
      bold: false,
      color: 'muted',
      align: 'center',
    });
  });

  // ==================== CONTINUATION HEADERS & FOOTERS ====================
  const totalPages = pages.length;
  pages.forEach((p, idx) => {
    p.totalPages = totalPages;
    if (idx > 0) {
      p.rects.unshift({ x: 0, y: 0, w: pageW, h: 1.8, fill: 'blue' });
      p.rects.unshift({ x: 0, y: 0, w: pageW, h: 27, fill: 'white' });
      const contTitle = `Machine Production Slip  —  ${model.slipNumber}`;
      const contSize = fitSlipFontSize(contTitle, contentW - 80, 6.6, 5.6, true, measure);
      p.texts.push({
        text: contTitle,
        x: pageW - mx,
        y: 16.5,
        fontSize: contSize,
        bold: true,
        color: 'navy',
        align: 'right',
      });
      p.lines.push({ x1: mx, y1: 25.5, x2: pageW - mx, y2: 25.5, color: 'border', width: 0.45 });
    }

    p.lines.push({
      x1: mx,
      y1: MACHINE_SLIP_A5.footerLineY,
      x2: pageW - mx,
      y2: MACHINE_SLIP_A5.footerLineY,
      color: 'border',
      width: 0.5,
    });
    p.texts.push({
      text: model.footerNote,
      x: mx,
      y: MACHINE_SLIP_A5.footerTextY,
      fontSize: 5.9,
      bold: false,
      color: 'subtle',
      align: 'left',
    });
    p.texts.push({
      text: `Page ${p.pageNumber} of ${totalPages}`,
      x: pageW - mx,
      y: MACHINE_SLIP_A5.footerTextY,
      fontSize: 6.1,
      bold: true,
      color: 'muted',
      align: 'right',
    });
  });

  return {
    model,
    widthPt: pageW,
    heightPt: pageH,
    pages,
  };
}
