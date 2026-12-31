import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import type {
  AnalyticsReportData,
  AttendanceDailyRow,
  AttendanceMonthlyResponse,
  AttendanceMonthSummary,
  AttendanceRecord,
  CompanySettings,
  Customer,
  CustomerProfileData,
  DashboardData,
  Employee,
  Expense,
  Invoice,
  JobOrder,
  JobOrderItem,
  MachineSlip,
  Payment,
  Purchase,
  SalaryPayment,
  Supplier,
  SupplierLedgerEntry,
} from '../types/erp';
import { formatCurrency, formatDisplayDate } from './erpMath';
import { formatSpecFieldsDescription, formatSpecFieldsLines, resolveInvoiceItemSpecFields } from './invoiceFields';
import {
  buildInvoiceFilename,
  reserveDownloadedInvoiceFilename,
  resolveUniqueFilename,
} from './invoiceFilename';
import {
  formatAttendanceStatusLabel,
  formatMinutesDuration,
  formatTime12Hour,
  formatWorkDuration,
} from './attendanceMath';
import {
  US_PRINTINGS_LOGO_ASPECT,
  US_PRINTINGS_LOGO_DATA_URL,
} from '../assets/usPrintingsLogoData';
import { buildInvoicesZipFilename, createZipBlob } from './zip';
import {
  buildPaymentsReportFilename,
  calculatePaymentsTotal,
  formatPaymentDateRangeLabel,
} from './paymentReport';
import { normalizePurchaseItems } from './purchaseMath';
import {
  EMPTY_FILTER_MESSAGE,
  buildFilterSummaryText,
  deriveAccountPaymentStatus,
  derivePaymentStatus,
} from './reportFilters';
import { computeMachineSlipLayout, SLIP_COLORS_RGB } from './machineSlipLayout';
import type { LedgerEntry } from '../types/erp';

export type PdfOutputMode = 'download' | 'print' | 'preview';

export interface PdfPreviewResult {
  blobUrl: string;
  filename: string;
  title: string;
}

const LOGO_ALIAS = 'us_printings_logo';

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
 * Normalizes strings to characters supported by jsPDF's built-in Helvetica WinAnsi
 * encoding. Prevents jsPDF from switching to UTF-16BE mode (which corrupts glyphs
 * such as "->"/"−" and produces broken double-wide letter spacing).
 */
function sanitizePdfText(value: unknown): string {
  const raw = String(value ?? '');
  if (!raw) return '';
  let out = raw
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

function createPdfDoc(options: {
  orientation?: 'p' | 'portrait' | 'l' | 'landscape';
  unit?: 'pt' | 'px' | 'in' | 'mm' | 'cm' | 'ex' | 'em' | 'pc';
  format?: string | number[];
}): jsPDF {
  const doc = new jsPDF(options);
  const origText = doc.text.bind(doc);
  const origSplit = doc.splitTextToSize.bind(doc);
  const origWidth = doc.getTextWidth.bind(doc);

  doc.text = ((text: string | string[], x: number, y: number, opts?: unknown, transform?: unknown) => {
    const safe = Array.isArray(text) ? text.map((t) => sanitizePdfText(t)) : sanitizePdfText(text);
    return origText(safe, x, y, opts as never, transform as never);
  }) as typeof doc.text;

  doc.splitTextToSize = ((text: string | string[], size: number, opts?: unknown) => {
    const safe = Array.isArray(text) ? text.map((t) => sanitizePdfText(t)).join('\n') : sanitizePdfText(text);
    return origSplit(safe, size, opts as never);
  }) as typeof doc.splitTextToSize;

  doc.getTextWidth = ((text: string) => {
    return origWidth(sanitizePdfText(text));
  }) as typeof doc.getTextWidth;

  return doc;
}

function fitFontSize(
  doc: jsPDF,
  text: string,
  maxWidth: number,
  startSize: number,
  minSize: number,
  style: 'normal' | 'bold'
): number {
  doc.setFont('helvetica', style);
  let size = startSize;
  doc.setFontSize(size);
  while (size > minSize && doc.getTextWidth(text) > maxWidth) {
    size -= 0.4;
    doc.setFontSize(size);
  }
  return size;
}

// =========================================================================
// UNIFIED A4 CORPORATE PDF DESIGN SYSTEM (US PRINTINGS)
// =========================================================================

type Rgb = [number, number, number];

const PDF_COLORS = {
  navy: [23, 37, 84] as Rgb,        // #172554 — primary table headers & titles
  blue: [29, 78, 216] as Rgb,       // #1D4ED8 — US Printings primary accent
  text: [15, 23, 42] as Rgb,        // #0F172A — primary body text
  muted: [71, 85, 105] as Rgb,      // #475569 — secondary text / labels
  subtle: [100, 116, 139] as Rgb,   // #64748B — captions / footers
  line: [226, 232, 240] as Rgb,     // #E2E8F0 — table & divider borders
  border: [203, 213, 225] as Rgb,   // #CBD5E1 — panel outlines
  altRow: [248, 250, 252] as Rgb,   // #F8FAFC — zebra rows & panel tint
  totalBg: [239, 246, 255] as Rgb,  // #EFF6FF — totals highlight
  totalBorder: [191, 219, 254] as Rgb, // #BFDBFE — totals rule
  green: [21, 128, 61] as Rgb,      // #15803D — paid / received
  greenBg: [240, 253, 244] as Rgb,  // #F0FDF4 — receipt highlight
  amber: [180, 83, 9] as Rgb,       // #B45309 — pending / due
  amberBg: [255, 251, 235] as Rgb,  // #FFFBEB — due highlight
  red: [185, 28, 28] as Rgb,        // #B91C1C — deductions / discount
  white: [255, 255, 255] as Rgb,
};

const PDF_MARGIN_X = 36;
const PDF_HEADER_RULE_Y = 82;
const PDF_CONTENT_START_Y = 98;
const PDF_FOOTER_LINE_OFFSET = 34;
const PDF_FOOTER_TEXT_OFFSET = 21;
const PDF_CONTINUATION_TOP = 42;
const PDF_BOTTOM_MARGIN = 46;

function getPrintableWidth(doc: jsPDF): number {
  return doc.internal.pageSize.getWidth() - PDF_MARGIN_X * 2;
}

function getPdfMarginX(_doc?: jsPDF): number {
  return PDF_MARGIN_X;
}

function getTableMargin(_doc?: jsPDF): { top: number; left: number; right: number; bottom: number } {
  return { top: PDF_CONTINUATION_TOP, left: PDF_MARGIN_X, right: PDF_MARGIN_X, bottom: PDF_BOTTOM_MARGIN };
}

function drawOfficialLogo(doc: jsPDF, x: number, y: number, targetWidth: number): { width: number; height: number } {
  const w = targetWidth;
  const h = w / US_PRINTINGS_LOGO_ASPECT;
  doc.addImage(US_PRINTINGS_LOGO_DATA_URL, 'PNG', x, y, w, h, LOGO_ALIAS, 'FAST');
  return { width: w, height: h };
}

const docMetaRegistry = new WeakMap<jsPDF, { title: string; docNumber?: string }>();

function drawBrandHeader(
  doc: jsPDF,
  title: string,
  settings: Partial<CompanySettings>,
  docNumber?: string,
  docDate?: string,
  subtitle?: string
): void {
  const width = doc.internal.pageSize.getWidth();
  const mx = PDF_MARGIN_X;
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  docMetaRegistry.set(doc, { title: sanitizePdfText(title), docNumber: docNumber ? sanitizePdfText(docNumber) : undefined });

  // Clean white corporate letterhead background
  doc.setFillColor(...PDF_COLORS.white);
  doc.rect(0, 0, width, PDF_HEADER_RULE_Y + 4, 'F');

  // Original US PRINTINGS logo — neatly proportioned in top-left corner (exact aspect ratio)
  const logoW = width > 700 ? 148 : 136;
  const logoH = logoW / US_PRINTINGS_LOGO_ASPECT;
  const logoY = 14;
  drawOfficialLogo(doc, mx, logoY, logoW);

  // Aligned company contact details directly underneath logo
  const leftMaxW = Math.min(width > 700 ? 440 : 335, (width - mx * 2) * 0.64);
  let infoY = logoY + logoH + 10;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(...PDF_COLORS.text);
  const compName = settings.company_name || 'US Printings';
  doc.text(compName, mx, infoY, { maxWidth: leftMaxW });
  infoY += 9.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.9);
  doc.setTextColor(...PDF_COLORS.muted);
  const addrLine = settings.address || settings.tagline || 'Customized Printing Solutions';
  const contactParts = [
    settings.phone ? `Tel: ${settings.phone}` : '',
    settings.whatsapp && settings.whatsapp !== settings.phone ? `WA: ${settings.whatsapp}` : '',
    settings.email || '',
    settings.ntn_number ? `NTN: ${settings.ntn_number}` : '',
  ].filter(Boolean);
  const contactLine = contactParts.join('  |  ');

  const addrLines = doc.splitTextToSize(addrLine, leftMaxW) as string[];
  doc.text(addrLines[0] || '', mx, infoY, { maxWidth: leftMaxW });
  infoY += 9.0;
  if (contactLine) {
    fitFontSize(doc, contactLine, leftMaxW, 6.9, 5.7, 'normal');
    doc.text(contactLine, mx, infoY);
  }

  // Top-right document heading block — strictly right-aligned beneath heading
  const rightMaxW = Math.max(145, width - mx - (mx + leftMaxW + 14));
  const safeTitle = sanitizePdfText(title).toUpperCase();
  doc.setTextColor(...PDF_COLORS.navy);
  fitFontSize(doc, safeTitle, rightMaxW, 13.5, 9.2, 'bold');
  doc.text(safeTitle, width - mx, 28, { align: 'right' });

  let rightY = 41.5;
  if (docNumber) {
    const safeDocNumber = sanitizePdfText(docNumber);
    doc.setTextColor(...PDF_COLORS.blue);
    fitFontSize(doc, safeDocNumber, rightMaxW, 9.5, 7.6, 'bold');
    doc.text(safeDocNumber, width - mx, rightY, { align: 'right' });
    rightY += 12;
  }

  if (subtitle) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...PDF_COLORS.muted);
    const safeSub = sanitizePdfText(subtitle);
    fitFontSize(doc, safeSub, rightMaxW, 7.5, 6.6, 'normal');
    doc.text(safeSub, width - mx, rightY, { align: 'right' });
    rightY += 10.5;
  }

  const formattedDate = docDate
    ? sanitizePdfText(docDate)
    : formatDisplayDate(new Date().toISOString().slice(0, 10), dateFormat);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(...PDF_COLORS.subtle);
  doc.text(`Issued: ${formattedDate}`, width - mx, rightY, { align: 'right' });

  // Thin professional US Printings blue separator line flush with content margins
  doc.setDrawColor(...PDF_COLORS.blue);
  doc.setLineWidth(1.25);
  doc.line(mx, PDF_HEADER_RULE_Y, width - mx, PDF_HEADER_RULE_Y);
}

function drawFooter(doc: jsPDF, settings: Partial<CompanySettings>, note?: string): void {
  const totalPages = doc.getNumberOfPages();
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const mx = PDF_MARGIN_X;
  const meta = docMetaRegistry.get(doc);
  const parts = [
    settings.company_name || 'US Printings',
    settings.address,
    settings.phone ? `Tel: ${settings.phone}` : '',
    settings.email,
  ].filter(Boolean);
  const footerText = note ? sanitizePdfText(note) : parts.join('  |  ');

  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);

    // Subtle continuation branding bar on pages 2+ so multi-page reports stay unified
    if (i > 1) {
      doc.setFillColor(...PDF_COLORS.white);
      doc.rect(0, 0, pageWidth, 32, 'F');
      doc.setFillColor(...PDF_COLORS.blue);
      doc.rect(0, 0, pageWidth, 2, 'F');
      drawOfficialLogo(doc, mx, 9, 82);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.6);
      doc.setTextColor(...PDF_COLORS.navy);
      const contLabel = [meta?.title, meta?.docNumber].filter(Boolean).join('  —  ') || (settings.company_name || 'US Printings');
      doc.text(contLabel, pageWidth - mx, 19.5, { align: 'right', maxWidth: pageWidth - mx * 2 - 110 });
      doc.setDrawColor(...PDF_COLORS.border);
      doc.setLineWidth(0.5);
      doc.line(mx, 31, pageWidth - mx, 31);
    }

    // Consistent bottom footer rule & text
    doc.setDrawColor(...PDF_COLORS.border);
    doc.setLineWidth(0.6);
    doc.line(mx, pageHeight - PDF_FOOTER_LINE_OFFSET, pageWidth - mx, pageHeight - PDF_FOOTER_LINE_OFFSET);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.0);
    doc.setTextColor(...PDF_COLORS.subtle);
    doc.text(footerText, mx, pageHeight - PDF_FOOTER_TEXT_OFFSET, { maxWidth: pageWidth - mx * 2 - 80 });

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(...PDF_COLORS.muted);
    doc.text(`Page ${i} of ${totalPages}`, pageWidth - mx, pageHeight - PDF_FOOTER_TEXT_OFFSET, { align: 'right' });
  }
}

function drawSummaryBar(
  doc: jsPDF,
  y: number,
  leftText: string,
  rightText?: string
): number {
  const mx = PDF_MARGIN_X;
  const contentW = getPrintableWidth(doc);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.8);
  const safeRight = rightText ? sanitizePdfText(rightText) : '';
  const rightW = safeRight ? Math.min(contentW * 0.56, doc.getTextWidth(safeRight) + 14) : 0;
  const leftMaxW = Math.max(140, contentW - rightW - (safeRight ? 20 : 16));

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.6);
  const leftLines = doc.splitTextToSize(sanitizePdfText(leftText), leftMaxW) as string[];
  const rightLines = safeRight ? (doc.splitTextToSize(safeRight, rightW) as string[]) : [];
  const lines = Math.max(1, leftLines.length, rightLines.length);
  const barH = Math.max(22, lines * 10 + 10);

  doc.setFillColor(...PDF_COLORS.altRow);
  doc.setDrawColor(...PDF_COLORS.line);
  doc.setLineWidth(0.6);
  doc.roundedRect(mx, y, contentW, barH, 3, 3, 'FD');

  // Subtle left US Printings blue accent bar
  doc.setFillColor(...PDF_COLORS.blue);
  doc.rect(mx, y, 2.5, barH, 'F');

  const textY = y + (barH - (lines - 1) * 10) / 2 + 2.5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.6);
  doc.setTextColor(...PDF_COLORS.muted);
  doc.text(leftLines, mx + 9, textY);

  if (safeRight) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.setTextColor(...PDF_COLORS.navy);
    doc.text(rightLines, mx + contentW - 8, textY, { align: 'right' });
  }
  return y + barH + 10;
}

interface PdfInfoColumn {
  heading: string;
  title?: string;
  lines: Array<{ label?: string; value: string; color?: Rgb; bold?: boolean }>;
  align?: 'left' | 'right';
}

function drawInfoPanel(
  doc: jsPDF,
  y: number,
  columns: PdfInfoColumn[],
  weights?: number[]
): number {
  const mx = PDF_MARGIN_X;
  const contentW = getPrintableWidth(doc);
  const innerPadX = 12;
  const innerPadY = 10;
  const colGap = 14;
  const totalWeight = (weights && weights.length === columns.length)
    ? weights.reduce((a, b) => a + b, 0)
    : columns.length;
  const availW = contentW - innerPadX * 2 - colGap * (columns.length - 1);
  const colWidths = columns.map((_, idx) => {
    const w = weights?.[idx] ?? 1;
    return (availW * w) / totalWeight;
  });

  // Pre-measure tallest column so border hugs content neatly with zero clipping
  const measured = columns.map((col, idx) => {
    const maxW = colWidths[idx];
    let h = 10.5; // heading
    let titleLines: string[] = [];
    if (col.title) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.8);
      titleLines = doc.splitTextToSize(sanitizePdfText(col.title), maxW) as string[];
      h += titleLines.length * 12 + 2;
    }
    const wrappedLines = col.lines
      .filter((l) => l.value !== '')
      .map((l) => {
        const text = l.label ? `${l.label}: ${l.value}` : l.value;
        doc.setFont('helvetica', l.bold ? 'bold' : 'normal');
        doc.setFontSize(8.0);
        const rows = doc.splitTextToSize(sanitizePdfText(text), maxW) as string[];
        h += Math.max(1, rows.length) * 10.5;
        return { ...l, rows };
      });
    return { col, maxW, titleLines, wrappedLines, h };
  });

  const panelH = Math.max(...measured.map((m) => m.h)) + innerPadY * 2;
  doc.setFillColor(...PDF_COLORS.altRow);
  doc.setDrawColor(...PDF_COLORS.border);
  doc.setLineWidth(0.55);
  doc.roundedRect(mx, y, contentW, panelH, 3, 3, 'FD');

  doc.setFillColor(...PDF_COLORS.blue);
  doc.rect(mx, y, 2.5, panelH, 'F');

  let curX = mx + innerPadX;
  measured.forEach((m, idx) => {
    const alignRight = m.col.align === 'right';
    const anchorX = alignRight ? curX + m.maxW : curX;
    let cy = y + innerPadY + 7;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.8);
    doc.setTextColor(...PDF_COLORS.blue);
    doc.text(sanitizePdfText(m.col.heading).toUpperCase(), anchorX, cy, { align: alignRight ? 'right' : 'left' });
    cy += 11;

    if (m.titleLines.length > 0) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.8);
      doc.setTextColor(...PDF_COLORS.text);
      doc.text(m.titleLines, anchorX, cy, { align: alignRight ? 'right' : 'left' });
      cy += m.titleLines.length * 12 + 1;
    }

    for (const line of m.wrappedLines) {
      doc.setFont('helvetica', line.bold ? 'bold' : 'normal');
      doc.setFontSize(8.0);
      doc.setTextColor(...(line.color || PDF_COLORS.muted));
      doc.text(line.rows, anchorX, cy, { align: alignRight ? 'right' : 'left' });
      cy += Math.max(1, line.rows.length) * 10.5;
    }

    // Subtle vertical divider between columns
    if (idx < measured.length - 1) {
      const divX = curX + m.maxW + colGap / 2;
      doc.setDrawColor(...PDF_COLORS.line);
      doc.setLineWidth(0.45);
      doc.line(divX, y + 8, divX, y + panelH - 8);
    }

    curX += m.maxW + colGap;
  });

  return y + panelH + 12;
}

interface PdfTotalRow {
  label: string;
  value: string;
  bold?: boolean;
  highlight?: 'navy' | 'green' | 'amber';
  color?: Rgb;
  dividerBefore?: boolean;
}

function drawTotalsBox(doc: jsPDF, startY: number, rows: PdfTotalRow[], boxW = 248): number {
  const rowH = 18;
  const boxH = rows.length * rowH + 6;
  const pageW = doc.internal.pageSize.getWidth();
  const y = ensurePdfSpace(doc, startY, boxH + 12);
  const boxX = pageW - PDF_MARGIN_X - boxW;
  const rx = pageW - PDF_MARGIN_X;

  doc.setFillColor(...PDF_COLORS.white);
  doc.setDrawColor(...PDF_COLORS.border);
  doc.setLineWidth(0.6);
  doc.roundedRect(boxX, y, boxW, boxH, 3, 3, 'FD');

  let curY = y + 3;
  rows.forEach((row, idx) => {
    if (row.highlight) {
      const bg =
        row.highlight === 'green'
          ? PDF_COLORS.greenBg
          : row.highlight === 'amber'
            ? PDF_COLORS.amberBg
            : PDF_COLORS.totalBg;
      doc.setFillColor(...bg);
      doc.rect(boxX + 0.5, curY, boxW - 1, rowH, 'F');
    }
    if (row.dividerBefore || idx > 0) {
      doc.setDrawColor(...(row.dividerBefore ? PDF_COLORS.border : PDF_COLORS.line));
      doc.setLineWidth(row.dividerBefore ? 0.7 : 0.35);
      doc.line(boxX + 0.5, curY, rx - 0.5, curY);
    }

    const baselineY = curY + rowH / 2 + 2.8;
    const textColor: Rgb = row.color || (row.bold ? PDF_COLORS.navy : PDF_COLORS.muted);
    doc.setFont('helvetica', row.bold ? 'bold' : 'normal');
    doc.setFontSize(row.bold ? 9.0 : 8.3);
    doc.setTextColor(...textColor);
    doc.text(sanitizePdfText(row.label), boxX + 10, baselineY);

    const valColor: Rgb = row.color || (row.bold ? PDF_COLORS.navy : PDF_COLORS.text);
    doc.setFont('helvetica', row.bold ? 'bold' : 'normal');
    doc.setTextColor(...valColor);
    doc.text(sanitizePdfText(row.value), rx - 10, baselineY, { align: 'right' });

    curY += rowH;
  });

  return y + boxH;
}

function drawSignatureRow(doc: jsPDF, y: number, labels: string[]): number {
  const mx = PDF_MARGIN_X;
  const contentW = getPrintableWidth(doc);
  const gap = labels.length === 3 ? 28 : 56;
  const sigW = (contentW - gap * (labels.length - 1)) / labels.length;
  const startY = ensurePdfSpace(doc, y, 52);

  doc.setDrawColor(...PDF_COLORS.border);
  doc.setLineWidth(0.65);
  labels.forEach((label, idx) => {
    const x1 = mx + idx * (sigW + gap);
    const x2 = x1 + sigW;
    doc.line(x1, startY + 26, x2, startY + 26);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.6);
    doc.setTextColor(...PDF_COLORS.muted);
    doc.text(sanitizePdfText(label), (x1 + x2) / 2, startY + 38, { align: 'center' });
  });
  return startY + 46;
}

function sanitizeFilename(filename: string): string {
  return filename
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const safeName = sanitizeFilename(filename) || 'US-Printings-Report.pdf';
  const blobUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = safeName;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // Delay revocation so Windows desktop browsers (Chrome/Edge/Firefox) finish reading the blob
  window.setTimeout(() => {
    URL.revokeObjectURL(blobUrl);
  }, 5000);
}

export interface SaveFileResult {
  filename: string;
  cancelled: boolean;
  usedDialog: boolean;
}

type SaveFilePickerWindow = Window & {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
    types?: Array<{
      description?: string;
      accept: Record<string, string[]>;
    }>;
  }) => Promise<{
    name?: string;
    createWritable: () => Promise<{
      write: (data: Blob) => Promise<void>;
      close: () => Promise<void>;
    }>;
  }>;
};

/**
 * Opens the native Save As dialog pre-filled with `suggestedFilename` when supported
 * (letting the OS warn before overwriting). Falls back to a standard blob download
 * using a session-unique filename when the picker is unavailable or blocked (e.g. iframe).
 */
async function saveBlobWithDialog(
  blob: Blob,
  suggestedFilename: string,
  options: { description: string; mimeType: string; extension: string; dedupeSession?: boolean }
): Promise<SaveFileResult> {
  const cleanExt = options.extension.replace(/^\.+/, '');
  const safeName = sanitizeFilename(suggestedFilename) || `Invoice.${cleanExt}`;
  const pickerFn =
    typeof window !== 'undefined' ? (window as SaveFilePickerWindow).showSaveFilePicker : undefined;

  if (typeof pickerFn === 'function') {
    try {
      const handle = await pickerFn({
        suggestedName: safeName,
        types: [
          {
            description: options.description,
            accept: { [options.mimeType]: [`.${cleanExt}`] },
          },
        ],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return { filename: handle.name || safeName, cancelled: false, usedDialog: true };
    } catch (err) {
      const errorName = (err as { name?: string } | null)?.name;
      if (errorName === 'AbortError') {
        return { filename: safeName, cancelled: true, usedDialog: true };
      }
      // Fall through to anchor download when blocked by iframe/browser policy
    }
  }

  const finalName = options.dedupeSession ? reserveDownloadedInvoiceFilename(safeName) : safeName;
  triggerBlobDownload(blob, finalName);
  return { filename: finalName, cancelled: false, usedDialog: false };
}

function finishPdf(
  doc: jsPDF,
  filename: string,
  title: string,
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const safeName = sanitizeFilename(filename) || 'US-Printings-Report.pdf';
  if (mode === 'preview') {
    const blob = doc.output('blob');
    const blobUrl = URL.createObjectURL(blob);
    return { blobUrl, filename: safeName, title };
  }
  if (mode === 'print') {
    doc.autoPrint();
  }
  const blob = doc.output('blob');
  if (!blob || blob.size === 0) {
    throw new Error('Generated PDF is empty.');
  }
  triggerBlobDownload(blob, safeName);
  return undefined;
}

function getLastTableY(doc: jsPDF, fallback = 300): number {
  return (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? fallback;
}

const PDF_TABLE_DEFAULTS = {
  alternateRowStyles: { fillColor: PDF_COLORS.altRow },
  tableLineColor: PDF_COLORS.line,
  tableLineWidth: 0.45,
};

type AutoTableArgs = Parameters<typeof autoTable>[1];

/**
 * Renders an autoTable with unified US Printings corporate styling.
 * Critically, automatically mirrors each column's `halign` from `columnStyles`
 * onto BOTH `head` and `foot` cells so column headers and totals align perfectly
 * with their data columns in every single PDF across the entire software.
 */
function renderStyledTable(doc: jsPDF, options: AutoTableArgs): void {
  const colStyles = (options.columnStyles || {}) as Record<number, { halign?: string }>;
  const userDidParseCell = options.didParseCell;
  const userStyles = (options.styles || {}) as Record<string, unknown>;
  const baseFontSize = typeof userStyles.fontSize === 'number' ? userStyles.fontSize : 8.1;
  const basePad = userStyles.cellPadding ?? 5;

  autoTable(doc, {
    theme: 'grid',
    showHead: 'everyPage',
    showFoot: 'lastPage',
    rowPageBreak: 'avoid',
    ...PDF_TABLE_DEFAULTS,
    margin: options.margin ?? getTableMargin(doc),
    ...options,
    styles: {
      font: 'helvetica',
      fontSize: baseFontSize,
      cellPadding: basePad,
      textColor: PDF_COLORS.text,
      lineColor: PDF_COLORS.line,
      lineWidth: 0.4,
      overflow: 'linebreak',
      valign: 'middle',
      ...userStyles,
    },
    headStyles: {
      fillColor: PDF_COLORS.navy,
      textColor: PDF_COLORS.white,
      fontStyle: 'bold',
      fontSize: Math.max(6.8, baseFontSize - 0.1),
      cellPadding: typeof basePad === 'number' ? Math.max(4.5, basePad + 0.3) : basePad,
      lineColor: PDF_COLORS.navy,
      lineWidth: 0.4,
      valign: 'middle',
      ...(options.headStyles || {}),
    },
    footStyles: {
      fillColor: PDF_COLORS.totalBg,
      textColor: PDF_COLORS.navy,
      fontStyle: 'bold',
      fontSize: Math.max(6.8, baseFontSize),
      cellPadding: typeof basePad === 'number' ? Math.max(4.5, basePad) : basePad,
      lineColor: PDF_COLORS.totalBorder,
      lineWidth: 0.5,
      valign: 'middle',
      ...(options.footStyles || {}),
    },
    didParseCell: (data) => {
      if (data.section === 'head' || data.section === 'foot') {
        const align = colStyles[data.column.index]?.halign;
        if (align) {
          data.cell.styles.halign = align as 'left' | 'center' | 'right';
        }
      }
      if (userDidParseCell) {
        userDidParseCell(data);
      }
    },
  });
}

// =========================================================================
// A. CUSTOMER DOCUMENTS
// =========================================================================

export function buildCustomersPDF(
  customers: Customer[],
  settings: Partial<CompanySettings>,
  mode: PdfOutputMode = 'download',
  filters?: { typeFilter?: string; statusFilter?: string; paymentStatusFilter?: string; fromDate?: string; toDate?: string }
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  drawBrandHeader(doc, 'Customer Directory', settings, `${customers.length} Customers`);

  const totalPending = customers.reduce((sum, c) => sum + (c.pending_balance ?? c.opening_balance ?? 0), 0);
  const totalInvoiced = customers.reduce((sum, c) => sum + Number(c.total_invoiced ?? 0), 0);
  const totalPaid = customers.reduce((sum, c) => sum + Number(c.total_paid ?? 0), 0);
  const filterText = buildFilterSummaryText({
    statusLabel: filters?.paymentStatusFilter && filters.paymentStatusFilter !== 'all' ? filters.paymentStatusFilter : 'All Statuses',
    fromDate: filters?.fromDate,
    toDate: filters?.toDate,
    dateFormat,
  });

  const summaryY = drawSummaryBar(
    doc,
    PDF_CONTENT_START_Y,
    filterText,
    `Invoiced: ${formatCurrency(totalInvoiced, currency)}  |  Paid: ${formatCurrency(totalPaid, currency)}  |  Pending: ${formatCurrency(totalPending, currency)}`
  );

  if (customers.length === 0) {
    drawNoDataBox(doc, summaryY + 4, EMPTY_FILTER_MESSAGE);
  } else {
    renderStyledTable(doc, {
      startY: summaryY,
      head: [['ID', 'Customer Name', 'Company', 'Mobile', 'Email', 'Registered', 'Invoiced', 'Paid', 'Pending', 'Status']],
      body: customers.map((c) => {
        const payStatus =
          c.payment_status ||
          deriveAccountPaymentStatus(
            Number(c.total_invoiced || 0) + Number(c.total_adjustments || 0),
            Number(c.opening_balance || 0),
            Number(c.total_paid || 0)
          );
        return [
          c.customer_code,
          c.name,
          c.company_name || '—',
          c.mobile,
          c.email || '—',
          formatDisplayDate(c.registration_date, dateFormat),
          formatCurrency(c.total_invoiced ?? 0, currency),
          formatCurrency(c.total_paid ?? 0, currency),
          formatCurrency(c.pending_balance ?? c.opening_balance ?? 0, currency),
          `${c.is_active === 1 ? 'Active' : 'Inactive'} / ${payStatus}`,
        ];
      }),
      foot: [[
        '', 'Total', `${customers.length} customer(s)`, '', '', '',
        formatCurrency(totalInvoiced, currency),
        formatCurrency(totalPaid, currency),
        formatCurrency(totalPending, currency),
        '',
      ]],
      styles: { fontSize: 7.6, cellPadding: 4.5 },
      columnStyles: {
        0: { cellWidth: 52 },
        1: { cellWidth: 96 },
        2: { cellWidth: 102 },
        3: { cellWidth: 74 },
        4: { cellWidth: 50 },
        5: { cellWidth: 64 },
        6: { cellWidth: 79, halign: 'right' },
        7: { cellWidth: 79, halign: 'right' },
        8: { cellWidth: 83, halign: 'right', fontStyle: 'bold' },
        9: { cellWidth: 90, halign: 'center' },
      },
    });
  }

  drawFooter(doc, settings);
  return finishPdf(doc, `US-Printings-Customers-${new Date().toISOString().slice(0, 10)}.pdf`, 'Customer Directory Report', mode);
}

export function exportCustomersPDF(
  customers: Customer[],
  settings: Partial<CompanySettings>,
  filters?: { typeFilter?: string; statusFilter?: string; paymentStatusFilter?: string; fromDate?: string; toDate?: string }
): void {
  buildCustomersPDF(customers, settings, 'download', filters);
}

export function exportCustomersExcel(customers: Customer[], currency = 'PKR'): void {
  const rows = customers.map((c) => ({
    'Customer ID': c.customer_code,
    'Customer Name': c.name,
    'Company Name': c.company_name || '',
    'Mobile Number': c.mobile,
    'WhatsApp Number': c.whatsapp || '',
    'Email': c.email || '',
    Address: c.address || '',
    'Registration Date': c.registration_date,
    [`Opening Balance (${currency})`]: c.opening_balance,
    [`Total Invoiced (${currency})`]: c.total_invoiced ?? 0,
    [`Total Paid (${currency})`]: c.total_paid ?? 0,
    [`Pending Balance (${currency})`]: c.pending_balance ?? c.opening_balance,
    Status: c.is_active === 1 ? 'Active' : 'Inactive',
    Notes: c.notes || '',
  }));
  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [
    { wch: 13 }, { wch: 22 }, { wch: 28 }, { wch: 18 }, { wch: 18 },
    { wch: 14 }, { wch: 30 }, { wch: 15 }, { wch: 18 }, { wch: 18 },
    { wch: 18 }, { wch: 18 }, { wch: 10 }, { wch: 32 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Customers');
  XLSX.writeFile(wb, `US-Printings-Customers-${new Date().toISOString().slice(0, 10)}.xlsx`);
}

export function exportCustomerProfilePDF(
  profile: CustomerProfileData,
  settings: Partial<CompanySettings>,
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const c = profile.customer;

  drawBrandHeader(doc, 'Customer Profile', settings, c.customer_code);

  const nextY = drawReportSectionTitle(doc, 'Account Information', PDF_CONTENT_START_Y);
  renderStyledTable(doc, {
    startY: nextY,
    head: [['Profile Field', 'Details']],
    body: [
      ['Customer Code', c.customer_code],
      ['Full Name', c.name],
      ['Company Name', c.company_name || '—'],
      ['Email', c.email || '—'],
      ['Mobile Number', c.mobile],
      ['WhatsApp', c.whatsapp || '—'],
      ['Address', c.address || '—'],
      ['Registration Date', formatDisplayDate(c.registration_date, dateFormat)],
      ['Account Status', c.is_active === 1 ? 'Active' : 'Inactive'],
      ['Notes', c.notes || '—'],
    ],
    styles: { fontSize: 8.6, cellPadding: 5.8 },
    columnStyles: { 0: { fontStyle: 'bold', cellWidth: 155, textColor: PDF_COLORS.muted }, 1: { cellWidth: 368 } },
  });

  const finY = drawReportSectionTitle(doc, 'Account Financial Summary', getLastTableY(doc, 320) + 18);
  renderStyledTable(doc, {
    startY: finY,
    head: [['Financial Metric', 'Amount / Count']],
    body: [
      ['Opening Balance', formatCurrency(profile.summary.opening_balance, currency)],
      ['Total Invoiced Sales', formatCurrency(profile.summary.total_invoiced, currency)],
      ['Total Payments Received', formatCurrency(profile.summary.total_payments, currency)],
      ['Debit Adjustments', formatCurrency(profile.summary.total_debit_adjustments, currency)],
      ['Credit Adjustments', formatCurrency(profile.summary.total_credit_adjustments, currency)],
      ['Pending Balance Due', formatCurrency(profile.summary.pending_balance, currency)],
      ['Active / Completed Orders', `${profile.summary.active_orders} active  /  ${profile.summary.completed_orders} completed`],
    ],
    styles: { fontSize: 8.6, cellPadding: 5.8 },
    columnStyles: { 0: { cellWidth: 323 }, 1: { cellWidth: 200, halign: 'right', fontStyle: 'bold' } },
    didParseCell: (hookData) => {
      if (hookData.section === 'body' && hookData.row.index === 5) {
        hookData.cell.styles.fillColor = PDF_COLORS.totalBg;
        hookData.cell.styles.textColor = PDF_COLORS.navy;
        hookData.cell.styles.fontStyle = 'bold';
      }
    },
  });

  drawFooter(doc, settings);
  return finishPdf(doc, `Customer-Profile-${c.customer_code}.pdf`, `Customer Profile — ${c.name}`, mode);
}

export function exportCustomerLedgerPDF(
  profile: CustomerProfileData,
  settings: Partial<CompanySettings>,
  openPrintOrMode: boolean | PdfOutputMode = false,
  filters?: {
    entries?: LedgerEntry[];
    entryTypeFilter?: string;
    fromDate?: string;
    toDate?: string;
    openingBalance?: number;
    totalDebit?: number;
    totalCredit?: number;
    closingBalance?: number;
  }
): PdfPreviewResult | undefined {
  const mode: PdfOutputMode =
    typeof openPrintOrMode === 'boolean' ? (openPrintOrMode ? 'print' : 'download') : openPrintOrMode;
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const rows = filters?.entries ?? profile.ledger;
  const openVal = filters?.openingBalance ?? profile.summary.opening_balance;
  const totDebit = filters?.totalDebit ?? rows.filter((e) => !e.is_memo).reduce((s, e) => s + Number(e.debit || 0), 0);
  const totCredit = filters?.totalCredit ?? rows.filter((e) => !e.is_memo).reduce((s, e) => s + Number(e.credit || 0), 0);
  const closeVal = filters?.closingBalance ?? profile.summary.pending_balance;
  const filterText = buildFilterSummaryText({
    entryTypeLabel: filters?.entryTypeFilter && filters.entryTypeFilter !== 'all' ? filters.entryTypeFilter : 'All Types',
    fromDate: filters?.fromDate,
    toDate: filters?.toDate,
    dateFormat,
  });

  drawBrandHeader(doc, 'Customer Ledger', settings, profile.customer.customer_code);

  const tableStartY = drawInfoPanel(
    doc,
    PDF_CONTENT_START_Y,
    [
      {
        heading: 'Account Holder',
        title: `${profile.customer.name} (${profile.customer.customer_code})`,
        lines: [
          { value: profile.customer.company_name || 'Individual Account' },
          { label: 'Mobile', value: profile.customer.mobile || '—' },
          { value: filterText, color: PDF_COLORS.subtle },
        ],
      },
      {
        heading: 'Balance Summary',
        align: 'right',
        lines: [
          { label: 'Opening Balance', value: formatCurrency(openVal, currency), color: PDF_COLORS.text },
          { label: 'Total Debit', value: formatCurrency(totDebit, currency), color: PDF_COLORS.text },
          { label: 'Total Credit', value: formatCurrency(totCredit, currency), color: PDF_COLORS.green },
          { label: 'Closing Balance', value: formatCurrency(closeVal, currency), color: PDF_COLORS.blue, bold: true },
        ],
      },
    ],
    [1.45, 1]
  );

  if (rows.length === 0) {
    drawNoDataBox(doc, tableStartY, EMPTY_FILTER_MESSAGE);
  } else {
    renderStyledTable(doc, {
      startY: tableStartY,
      head: [['Date', 'Reference', 'Type', 'Description', 'Debit', 'Credit', 'Balance']],
      body: rows.map((e) => [
        formatDisplayDate(e.date, dateFormat),
        e.ref_number,
        `${e.entry_type}${e.is_memo ? ' (Memo)' : ''}`,
        e.description,
        e.debit > 0 ? formatCurrency(e.debit, currency) : '—',
        e.credit > 0 ? formatCurrency(e.credit, currency) : '—',
        formatCurrency(e.balance, currency),
      ]),
      foot: [[
        '', '', '', 'Totals / Closing Balance',
        formatCurrency(totDebit, currency),
        formatCurrency(totCredit, currency),
        formatCurrency(closeVal, currency),
      ]],
      styles: { fontSize: 7.6, cellPadding: 4.6 },
      columnStyles: {
        0: { cellWidth: 58 },
        1: { cellWidth: 66 },
        2: { cellWidth: 58 },
        3: { cellWidth: 125 },
        4: { cellWidth: 70, halign: 'right' },
        5: { cellWidth: 70, halign: 'right' },
        6: { cellWidth: 76, halign: 'right', fontStyle: 'bold' },
      },
    });
  }

  drawFooter(doc, settings);
  return finishPdf(doc, `Ledger-${profile.customer.customer_code}.pdf`, `Customer Ledger — ${profile.customer.customer_code}`, mode);
}

export function exportCustomerStatementPDF(
  profile: CustomerProfileData,
  settings: Partial<CompanySettings>,
  periodLabel = 'Full Account History',
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  drawBrandHeader(doc, 'Account Statement', settings, `STMT-${profile.customer.customer_code}`);

  const tableStartY = drawInfoPanel(
    doc,
    PDF_CONTENT_START_Y,
    [
      {
        heading: 'Statement For',
        title: profile.customer.name,
        lines: [
          { value: [profile.customer.company_name, profile.customer.mobile].filter(Boolean).join('  |  ') || '—' },
          { label: 'Statement Period', value: periodLabel, color: PDF_COLORS.subtle },
        ],
      },
      {
        heading: 'Account Summary',
        align: 'right',
        lines: [
          { label: 'Opening Balance', value: formatCurrency(profile.summary.opening_balance, currency), color: PDF_COLORS.text },
          { label: 'Total Billed', value: formatCurrency(profile.summary.total_invoiced, currency), color: PDF_COLORS.text },
          { label: 'Balance Due', value: formatCurrency(profile.summary.pending_balance, currency), color: PDF_COLORS.blue, bold: true },
        ],
      },
    ],
    [1.45, 1]
  );

  const stmtRows = profile.ledger.filter((e) => !e.is_memo);
  if (stmtRows.length === 0) {
    drawNoDataBox(doc, tableStartY, 'No statement transactions recorded for this period.');
  } else {
    const sumCharges = stmtRows.reduce((s, e) => s + Number(e.debit || 0), 0);
    const sumPayments = stmtRows.reduce((s, e) => s + Number(e.credit || 0), 0);
    renderStyledTable(doc, {
      startY: tableStartY,
      head: [['Date', 'Reference', 'Activity', 'Description', 'Charges', 'Payments', 'Running Due']],
      body: stmtRows.map((e) => [
        formatDisplayDate(e.date, dateFormat),
        e.ref_number,
        e.entry_type,
        e.description,
        e.debit > 0 ? formatCurrency(e.debit, currency) : '—',
        e.credit > 0 ? formatCurrency(e.credit, currency) : '—',
        formatCurrency(e.balance, currency),
      ]),
      foot: [[
        '', '', '', 'Totals / Closing Balance',
        formatCurrency(sumCharges, currency),
        formatCurrency(sumPayments, currency),
        formatCurrency(profile.summary.pending_balance, currency),
      ]],
      styles: { fontSize: 7.7, cellPadding: 4.8 },
      columnStyles: {
        0: { cellWidth: 58 },
        1: { cellWidth: 66 },
        2: { cellWidth: 58 },
        3: { cellWidth: 125 },
        4: { cellWidth: 70, halign: 'right' },
        5: { cellWidth: 70, halign: 'right' },
        6: { cellWidth: 76, halign: 'right', fontStyle: 'bold' },
      },
    });
  }

  drawFooter(doc, settings, 'Please verify this statement and contact accounts within 7 days for any discrepancy.');
  return finishPdf(doc, `Statement-${profile.customer.customer_code}.pdf`, `Account Statement — ${profile.customer.name}`, mode);
}

export function exportCustomerLedgerExcel(profile: CustomerProfileData, currency = 'PKR'): void {
  const rows = profile.ledger.map((e) => ({
    Date: e.date,
    Reference: e.ref_number,
    Type: e.entry_type,
    Description: e.description,
    [`Debit (${currency})`]: e.debit,
    [`Credit (${currency})`]: e.credit,
    [`Running Balance (${currency})`]: e.balance,
  }));
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Ledger');
  XLSX.writeFile(wb, `Ledger-${profile.customer.customer_code}.xlsx`);
}

// =========================================================================
// B. PRINTING DOCUMENTS
// =========================================================================

export function exportJobOrderPDF(
  order: JobOrder,
  items: JobOrderItem[],
  settings: Partial<CompanySettings>,
  mode: PdfOutputMode = 'download',
  hideFinancials = false
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const showMoney = !hideFinancials && !order.financials_restricted;

  drawBrandHeader(
    doc,
    'Job Order Sheet',
    settings,
    order.order_number,
    formatDisplayDate(order.order_date, dateFormat),
    `${order.status}  |  Priority: ${order.priority}`
  );

  const infoEndY = drawInfoPanel(
    doc,
    PDF_CONTENT_START_Y,
    [
      {
        heading: 'Customer',
        title: order.customer_name || 'Customer',
        lines: [
          { value: order.customer_company || '' },
          { label: 'Mobile', value: order.customer_mobile || '—' },
        ],
      },
      {
        heading: 'Schedule & Status',
        lines: [
          { label: 'Order Date', value: formatDisplayDate(order.order_date, dateFormat) },
          { label: 'Delivery Date', value: formatDisplayDate(order.due_date, dateFormat), bold: true, color: PDF_COLORS.text },
          { label: 'Status / Priority', value: `${order.status} / ${order.priority}` },
        ],
      },
      {
        heading: 'Production',
        lines: [
          { label: 'Machine', value: order.machine_name || 'Unassigned', bold: true, color: PDF_COLORS.text },
          { label: 'Operator', value: order.assigned_operator || '—' },
          { label: 'Invoice Ref', value: order.invoice_number || 'Not Invoiced' },
        ],
      },
    ],
    [1.25, 1, 1]
  );

  const lineItems: JobOrderItem[] = items.length > 0
    ? items
    : [{
        product_id: order.product_id,
        product_category: order.product_category || '',
        product_name: order.product_name,
        quantity: order.quantity,
        custom_width: order.custom_width || '',
        custom_height: order.custom_height || '',
        unit: order.unit || 'pcs',
        paper_type: order.paper_type,
        gsm: order.gsm,
        paper_size: order.paper_size,
        printing_colours: order.colour,
        printing_sides: order.printing_sides || '',
        machine_id: order.machine_id ?? null,
        finishing: order.finishing,
        special_instructions: order.notes,
        unit_rate: order.unit_price,
        line_total: order.total_amount,
      }];

  renderStyledTable(doc, {
    startY: infoEndY,
    head: showMoney
      ? [['#', 'Product & Specs', 'Paper / GSM / Size', 'Colours & Finishing', 'Qty', 'Rate', 'Line Total']]
      : [['#', 'Product & Specs', 'Paper / GSM / Size', 'Colours & Finishing', 'Qty']],
    body: lineItems.map((it, idx) => {
      const dims = it.custom_width && it.custom_height ? `${it.custom_width} x ${it.custom_height}` : '';
      const spec = [it.product_name, dims, it.special_instructions].filter(Boolean).join('\n');
      const paper = [it.paper_type, it.gsm, it.paper_size].filter(Boolean).join('\n') || '—';
      const print = [it.printing_colours, it.printing_sides, it.finishing].filter(Boolean).join('\n') || '—';
      const qty = `${Number(it.quantity).toLocaleString()} ${it.unit || 'pcs'}`;
      return showMoney
        ? [String(idx + 1), spec, paper, print, qty, formatCurrency(it.unit_rate, currency), formatCurrency(it.line_total, currency)]
        : [String(idx + 1), spec, paper, print, qty];
    }),
    styles: { fontSize: 7.9, cellPadding: 5.2, valign: 'top' },
    columnStyles: showMoney
      ? {
          0: { cellWidth: 24, halign: 'center' },
          1: { cellWidth: 132 },
          2: { cellWidth: 88 },
          3: { cellWidth: 94 },
          4: { cellWidth: 53, halign: 'right' },
          5: { cellWidth: 62, halign: 'right' },
          6: { cellWidth: 70, halign: 'right', fontStyle: 'bold' },
        }
      : {
          0: { cellWidth: 26, halign: 'center' },
          1: { cellWidth: 175 },
          2: { cellWidth: 118 },
          3: { cellWidth: 134 },
          4: { cellWidth: 70, halign: 'right', fontStyle: 'bold' },
        },
  });

  let y = getLastTableY(doc, 320) + 16;
  if (showMoney) {
    const subtotal = order.subtotal ?? order.total_amount + (order.discount_amount || 0);
    const remaining = order.remaining_balance ?? Math.max(0, order.total_amount - (order.advance_received || 0));
    const hasDiscount = (order.discount_amount || 0) > 0;
    const totalRows: PdfTotalRow[] = [
      { label: 'Subtotal', value: formatCurrency(subtotal, currency) },
    ];
    if (hasDiscount) {
      totalRows.push({ label: 'Discount', value: `- ${formatCurrency(order.discount_amount || 0, currency)}`, color: PDF_COLORS.red });
    }
    totalRows.push({
      label: 'Order Total',
      value: formatCurrency(order.total_amount, currency),
      bold: true,
      highlight: 'navy',
      dividerBefore: true,
    });
    totalRows.push({
      label: 'Advance Received',
      value: formatCurrency(order.advance_received || 0, currency),
      color: PDF_COLORS.green,
    });
    totalRows.push({
      label: 'Remaining Balance',
      value: formatCurrency(remaining, currency),
      bold: true,
      highlight: remaining > 0 ? 'amber' : 'green',
      color: remaining > 0 ? PDF_COLORS.amber : PDF_COLORS.green,
      dividerBefore: true,
    });
    y = drawTotalsBox(doc, y, totalRows, 240);
  }

  if (order.notes) {
    const contentW = getPrintableWidth(doc);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.0);
    const noteLines = doc.splitTextToSize(order.notes, contentW - 20) as string[];
    const boxH = Math.max(30, noteLines.length * 11 + 20);
    const notesStart = ensurePdfSpace(doc, y + 14, boxH + 10);
    doc.setFillColor(...PDF_COLORS.altRow);
    doc.setDrawColor(...PDF_COLORS.line);
    doc.roundedRect(PDF_MARGIN_X, notesStart, contentW, boxH, 3, 3, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(...PDF_COLORS.navy);
    doc.text('SPECIAL ORDER INSTRUCTIONS', PDF_MARGIN_X + 10, notesStart + 12);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.0);
    doc.setTextColor(...PDF_COLORS.muted);
    doc.text(noteLines, PDF_MARGIN_X + 10, notesStart + 23);
    y = notesStart + boxH;
  }

  drawSignatureRow(doc, y + 26, ['Prepared By', 'Production Manager', 'Customer Approval']);

  drawFooter(doc, settings);
  return finishPdf(doc, `Job-Order-${order.order_number}.pdf`, `Job Order — ${order.order_number}`, mode);
}

/**
 * STANDARD A5 MACHINE PRODUCTION SLIP PDF (148 x 210 mm / 419.53 x 595.28 pt).
 * Uses the shared A5 layout engine (`computeMachineSlipLayout`) so Preview,
 * native browser Print, and downloaded PDFs have identical geometry, typography,
 * margins, borders, table columns, logo placement, and page breaks.
 * Strictly production-only internal press-floor copy (no financial details).
 */
export function exportMachineSlipPDF(
  slip: MachineSlip,
  settings: Partial<CompanySettings>,
  openPrintOrMode: boolean | PdfOutputMode = false
): PdfPreviewResult | undefined {
  const mode: PdfOutputMode =
    typeof openPrintOrMode === 'boolean' ? (openPrintOrMode ? 'print' : 'download') : openPrintOrMode;
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a5' });

  const layout = computeMachineSlipLayout(slip, settings, (text, fontSize, bold) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(fontSize);
    return doc.getTextWidth(text);
  });

  layout.pages.forEach((page, pageIdx) => {
    if (pageIdx > 0) {
      doc.addPage();
    }

    // White sheet background
    doc.setFillColor(...SLIP_COLORS_RGB.white);
    doc.rect(0, 0, layout.widthPt, layout.heightPt, 'F');

    // Background rects, panels, accent bars, checkboxes
    for (const r of page.rects) {
      const style = r.fill && r.stroke ? 'FD' : r.fill ? 'F' : r.stroke ? 'S' : '';
      if (!style) continue;
      if (r.fill) {
        doc.setFillColor(...SLIP_COLORS_RGB[r.fill]);
      }
      if (r.stroke) {
        doc.setDrawColor(...SLIP_COLORS_RGB[r.stroke]);
        doc.setLineWidth(r.strokeWidth || 0.5);
      }
      if (r.radius && r.radius > 0) {
        doc.roundedRect(r.x, r.y, r.w, r.h, r.radius, r.radius, style);
      } else {
        doc.rect(r.x, r.y, r.w, r.h, style);
      }
    }

    // Official US Printings logo (same coordinates & aspect ratio as SVG preview/print)
    drawOfficialLogo(doc, page.logo.x, page.logo.y, page.logo.width);

    // Production Items Table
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

    // Rules, dividers, write-in lines, signature lines
    for (const ln of page.lines) {
      doc.setDrawColor(...SLIP_COLORS_RGB[ln.color]);
      doc.setLineWidth(ln.width);
      doc.line(ln.x1, ln.y1, ln.x2, ln.y2);
    }

    // Header, panel, section, notes, checklist, wastage, signature, and footer text
    for (const t of page.texts) {
      doc.setFont('helvetica', t.bold ? 'bold' : 'normal');
      doc.setFontSize(t.fontSize);
      doc.setTextColor(...SLIP_COLORS_RGB[t.color]);
      doc.text(t.text, t.x, t.y, { align: t.align });
    }
  });

  return finishPdf(doc, `Machine-Slip-${slip.slip_number}.pdf`, `Machine Slip — ${slip.slip_number}`, mode);
}

export function exportDeliveryDocumentPDF(
  order: JobOrder,
  items: JobOrderItem[],
  settings: Partial<CompanySettings>,
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const dateFormat = settings.date_format || 'DD MMM YYYY';

  drawBrandHeader(
    doc,
    'Delivery Challan',
    settings,
    `DC-${order.order_number}`,
    formatDisplayDate(new Date().toISOString().slice(0, 10), dateFormat),
    'Dispatch Note'
  );

  const infoEndY = drawInfoPanel(
    doc,
    PDF_CONTENT_START_Y,
    [
      {
        heading: 'Deliver To',
        title: order.customer_name || 'Customer',
        lines: [
          { value: order.customer_company || '' },
          { label: 'Phone', value: order.customer_mobile || '—' },
          { label: 'Address', value: order.customer_address || '—' },
        ],
      },
      {
        heading: 'Reference Details',
        align: 'right',
        lines: [
          { label: 'Order #', value: order.order_number, bold: true, color: PDF_COLORS.text },
          { label: 'Target Delivery', value: formatDisplayDate(order.due_date, dateFormat) },
          { label: 'Total Packages / Lines', value: `${items.length || 1} line item(s)` },
        ],
      },
    ],
    [1.4, 1]
  );

  const lineItems: JobOrderItem[] = items.length > 0
    ? items
    : [{
        product_id: order.product_id,
        product_category: order.product_category || '',
        product_name: order.product_name,
        quantity: order.quantity,
        custom_width: order.custom_width || '',
        custom_height: order.custom_height || '',
        unit: order.unit || 'pcs',
        paper_type: order.paper_type,
        gsm: order.gsm,
        paper_size: order.paper_size,
        printing_colours: order.colour,
        printing_sides: order.printing_sides || '',
        machine_id: null,
        finishing: order.finishing,
        special_instructions: '',
        unit_rate: 0,
        line_total: 0,
      }];

  renderStyledTable(doc, {
    startY: infoEndY,
    head: [['#', 'Item / Print Description', 'Paper / Finishing Specs', 'Dispatched Qty', 'Received OK']],
    body: lineItems.map((it, idx) => [
      String(idx + 1),
      it.product_name,
      [it.paper_type, it.gsm, it.paper_size, it.finishing].filter(Boolean).join('  |  ') || '—',
      `${Number(it.quantity).toLocaleString()} ${it.unit || 'pcs'}`,
      '[  ] Yes   [  ] Short',
    ]),
    styles: { fontSize: 8.3, cellPadding: 5.8 },
    columnStyles: {
      0: { cellWidth: 26, halign: 'center' },
      1: { cellWidth: 162 },
      2: { cellWidth: 165 },
      3: { cellWidth: 80, halign: 'right', fontStyle: 'bold' },
      4: { cellWidth: 90, halign: 'center' },
    },
  });

  const ackY = ensurePdfSpace(doc, getLastTableY(doc, 320) + 28, 72);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(...PDF_COLORS.muted);
  doc.text('Received the above printed goods in good condition and accurate quantity.', PDF_MARGIN_X, ackY);
  drawSignatureRow(doc, ackY + 14, ['Dispatched By (US Printings)', 'Courier / Rider Name & Sign', 'Receiver Name & Signature']);

  drawFooter(doc, settings);
  return finishPdf(doc, `Delivery-${order.order_number}.pdf`, `Delivery Document — ${order.order_number}`, mode);
}

function createInvoicePdfDoc(
  invoice: Invoice,
  settings: Partial<CompanySettings>
): jsPDF {
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';

  drawBrandHeader(
    doc,
    'Commercial Invoice',
    settings,
    invoice.invoice_number,
    formatDisplayDate(invoice.invoice_date, dateFormat)
  );

  const statusColor: Rgb =
    invoice.status === 'Paid' ? PDF_COLORS.green : invoice.status === 'Cancelled' ? PDF_COLORS.red : PDF_COLORS.blue;

  const infoEndY = drawInfoPanel(
    doc,
    PDF_CONTENT_START_Y,
    [
      {
        heading: 'Bill To',
        title: invoice.customer_name || 'Customer',
        lines: [
          { value: invoice.customer_company || '' },
          { label: 'Phone', value: invoice.customer_mobile || '' },
          { label: 'Address', value: invoice.customer_address || '' },
        ],
      },
      {
        heading: 'Invoice Details',
        align: 'right',
        lines: [
          { label: 'Invoice Date', value: formatDisplayDate(invoice.invoice_date, dateFormat), color: PDF_COLORS.text },
          { label: 'Due Date', value: formatDisplayDate(invoice.due_date, dateFormat), color: PDF_COLORS.text },
          { label: 'Job Order', value: invoice.order_number || 'Direct Invoice' },
          { label: 'Status', value: invoice.status, color: statusColor, bold: true },
        ],
      },
    ],
    [1.35, 1]
  );

  const items = invoice.items || [];
  renderStyledTable(doc, {
    startY: infoEndY,
    head: [['#', 'Product Name', 'Description / Specifications', 'Quantity', 'Rate', 'Total Amount']],
    body: items.length > 0
      ? items.map((it, idx) => {
          const specFields = resolveInvoiceItemSpecFields(it);
          const descriptionText = formatSpecFieldsLines(specFields, it.description || '—');
          return [
            String(idx + 1),
            it.product_name,
            descriptionText || '—',
            `${Number(it.quantity).toLocaleString()} ${it.unit}`,
            formatCurrency(it.unit_rate, currency),
            formatCurrency(it.line_total ?? Number(it.quantity) * Number(it.unit_rate), currency),
          ];
        })
      : [['1', invoice.notes || 'Commercial Printing Job', '—', '1', formatCurrency(invoice.subtotal, currency), formatCurrency(invoice.subtotal, currency)]],
    styles: { fontSize: 8.0, cellPadding: 5.5, valign: 'top', overflow: 'linebreak' },
    columnStyles: {
      0: { cellWidth: 22, halign: 'center' },
      1: { cellWidth: 106, fontStyle: 'bold' },
      2: { cellWidth: 185 },
      3: { cellWidth: 56, halign: 'right' },
      4: { cellWidth: 70, halign: 'right' },
      5: { cellWidth: 84, halign: 'right', fontStyle: 'bold' },
    },
  });

  const payments = invoice.payments || [];
  const advancePaid =
    invoice.advance_amount ??
    payments
      .filter((p) => (p.payment_type || 'Payment') === 'Advance')
      .reduce((s, p) => s + Number(p.amount || 0), 0);
  const additionalPaid = Math.max(0, Math.round((invoice.paid_amount - advancePaid) * 100) / 100);
  const due = Math.max(0, Math.round((invoice.total_amount - invoice.paid_amount) * 100) / 100);

  const totalRows: PdfTotalRow[] = [
    { label: 'Subtotal', value: formatCurrency(invoice.subtotal, currency) },
  ];
  if (Number(invoice.discount_amount || 0) > 0) {
    totalRows.push({
      label: 'Discount',
      value: `- ${formatCurrency(invoice.discount_amount, currency)}`,
      color: PDF_COLORS.red,
    });
  }
  if (Number(invoice.tax_amount || 0) > 0) {
    totalRows.push({
      label: 'Tax',
      value: formatCurrency(invoice.tax_amount, currency),
    });
  }
  totalRows.push({
    label: 'Grand Total',
    value: formatCurrency(invoice.total_amount, currency),
    bold: true,
    highlight: 'navy',
    dividerBefore: true,
  });
  if (advancePaid > 0) {
    totalRows.push({
      label: 'Advance Payment',
      value: formatCurrency(advancePaid, currency),
      color: PDF_COLORS.green,
    });
  }
  if (advancePaid > 0 && additionalPaid > 0) {
    totalRows.push({
      label: 'Additional Payments',
      value: formatCurrency(additionalPaid, currency),
      color: PDF_COLORS.green,
    });
  }
  totalRows.push({
    label: 'Total Received',
    value: formatCurrency(invoice.paid_amount, currency),
    bold: true,
    color: PDF_COLORS.green,
    dividerBefore: true,
  });
  totalRows.push({
    label: 'Remaining Balance',
    value: formatCurrency(due, currency),
    bold: true,
    highlight: due > 0 ? 'amber' : 'green',
    color: due > 0 ? PDF_COLORS.amber : PDF_COLORS.green,
    dividerBefore: true,
  });

  const totalsEndY = drawTotalsBox(doc, getLastTableY(doc, 300) + 16, totalRows, 252);
  let afterY = totalsEndY;

  if (invoice.notes) {
    const contentW = getPrintableWidth(doc);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.9);
    const noteLines = doc.splitTextToSize(invoice.notes, contentW - 20) as string[];
    const boxH = Math.max(28, noteLines.length * 10.5 + 18);
    const noteStart = ensurePdfSpace(doc, afterY + 14, boxH + 10);
    doc.setFillColor(...PDF_COLORS.altRow);
    doc.setDrawColor(...PDF_COLORS.line);
    doc.roundedRect(PDF_MARGIN_X, noteStart, contentW, boxH, 3, 3, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.0);
    doc.setTextColor(...PDF_COLORS.navy);
    doc.text('NOTES & TERMS', PDF_MARGIN_X + 10, noteStart + 11.5);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.9);
    doc.setTextColor(...PDF_COLORS.muted);
    doc.text(noteLines, PDF_MARGIN_X + 10, noteStart + 22);
    afterY = noteStart + boxH;
  }

  if (payments.length > 0) {
    const historyTitleY = drawReportSectionTitle(doc, 'Payment History', afterY + 18);
    renderStyledTable(doc, {
      startY: historyTitleY,
      head: [['Date', 'Receipt #', 'Type', 'Method', 'Reference', 'Amount']],
      body: payments.map((p) => [
        formatDisplayDate(p.payment_date, dateFormat),
        p.receipt_number,
        p.payment_type || 'Payment',
        p.method,
        p.reference_no || '—',
        formatCurrency(p.amount, currency),
      ]),
      styles: { fontSize: 7.9, cellPadding: 4.8 },
      columnStyles: {
        0: { cellWidth: 74 },
        1: { cellWidth: 92 },
        2: { cellWidth: 74 },
        3: { cellWidth: 88 },
        4: { cellWidth: 105 },
        5: { cellWidth: 90, halign: 'right', fontStyle: 'bold' },
      },
    });
    afterY = getLastTableY(doc, afterY + 60);
  }

  drawSignatureRow(doc, afterY + 26, ['Authorized Signature (US Printings)', 'Customer Signature']);

  drawFooter(doc, settings, settings.invoice_footer || undefined);
  return doc;
}

export function exportInvoicePDF(
  invoice: Invoice,
  settings: Partial<CompanySettings>,
  openPrintOrMode: boolean | PdfOutputMode = false
): PdfPreviewResult | undefined {
  const mode: PdfOutputMode =
    typeof openPrintOrMode === 'boolean' ? (openPrintOrMode ? 'print' : 'download') : openPrintOrMode;
  const doc = createInvoicePdfDoc(invoice, settings);
  const filename = buildInvoiceFilename(invoice, 'pdf');
  const title = `Invoice — ${invoice.invoice_number}`;
  if (mode === 'preview') {
    const blob = doc.output('blob');
    const blobUrl = URL.createObjectURL(blob);
    return { blobUrl, filename, title };
  }
  if (mode === 'print') {
    doc.autoPrint();
  }
  const blob = doc.output('blob');
  if (!blob || blob.size === 0) {
    throw new Error('Generated PDF is empty.');
  }
  void saveBlobWithDialog(blob, filename, {
    description: 'PDF Document',
    mimeType: 'application/pdf',
    extension: 'pdf',
    dedupeSession: true,
  });
  return undefined;
}

export async function downloadInvoicePDF(
  invoice: Invoice,
  settings: Partial<CompanySettings>
): Promise<SaveFileResult> {
  const doc = createInvoicePdfDoc(invoice, settings);
  const filename = buildInvoiceFilename(invoice, 'pdf');
  const blob = doc.output('blob');
  if (!blob || blob.size === 0) {
    throw new Error('Generated PDF is empty.');
  }
  return saveBlobWithDialog(blob, filename, {
    description: 'PDF Document',
    mimeType: 'application/pdf',
    extension: 'pdf',
    dedupeSession: true,
  });
}

export async function exportInvoiceExcel(
  invoice: Invoice,
  settings: Partial<CompanySettings>
): Promise<SaveFileResult> {
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const items = invoice.items || [];
  const payments = invoice.payments || [];
  const advancePaid =
    invoice.advance_amount ??
    payments
      .filter((p) => (p.payment_type || 'Payment') === 'Advance')
      .reduce((s, p) => s + Number(p.amount || 0), 0);
  const additionalPaid = Math.max(0, Math.round((invoice.paid_amount - advancePaid) * 100) / 100);
  const due = Math.max(0, Math.round((invoice.total_amount - invoice.paid_amount) * 100) / 100);

  const summaryRows: Array<{ Field: string; Value: string | number }> = [
    { Field: 'Company', Value: settings.company_name || 'US Printings' },
    { Field: 'Invoice Number', Value: invoice.invoice_number },
    { Field: 'Customer Name', Value: invoice.customer_name || 'Customer' },
    { Field: 'Customer Company', Value: invoice.customer_company || '' },
    { Field: 'Customer Mobile', Value: invoice.customer_mobile || '' },
    { Field: 'Customer Address', Value: invoice.customer_address || '' },
    { Field: 'Job Order', Value: invoice.order_number || 'Direct Invoice' },
    { Field: 'Invoice Date', Value: formatDisplayDate(invoice.invoice_date, dateFormat) },
    { Field: 'Due Date', Value: formatDisplayDate(invoice.due_date, dateFormat) },
    { Field: 'Status', Value: invoice.status },
    { Field: `Subtotal (${currency})`, Value: Number(invoice.subtotal || 0) },
    { Field: `Discount (${currency})`, Value: Number(invoice.discount_amount || 0) },
    { Field: `Tax (${currency})`, Value: Number(invoice.tax_amount || 0) },
    { Field: `Grand Total (${currency})`, Value: Number(invoice.total_amount || 0) },
    { Field: `Advance Payment (${currency})`, Value: Number(advancePaid || 0) },
    { Field: `Additional Payments (${currency})`, Value: Number(additionalPaid || 0) },
    { Field: `Total Received (${currency})`, Value: Number(invoice.paid_amount || 0) },
    { Field: `Remaining Balance (${currency})`, Value: Number(due || 0) },
  ];
  if (invoice.notes) {
    summaryRows.push({ Field: 'Notes', Value: invoice.notes });
  }

  const itemRows =
    items.length > 0
      ? items.map((it, idx) => {
          const specFields = resolveInvoiceItemSpecFields(it);
          const descriptionText = formatSpecFieldsDescription(specFields, it.description || '');
          const qty = Number(it.quantity || 0);
          const rate = Number(it.unit_rate || 0);
          return {
            '#': idx + 1,
            'Product Name': it.product_name,
            'Description / Specifications': descriptionText || '',
            Quantity: qty,
            Unit: it.unit || 'pcs',
            [`Unit Rate (${currency})`]: rate,
            [`Line Total (${currency})`]: Number(it.line_total ?? qty * rate),
          };
        })
      : [
          {
            '#': 1,
            'Product Name': invoice.notes || 'Commercial Printing Job',
            'Description / Specifications': '',
            Quantity: 1,
            Unit: 'job',
            [`Unit Rate (${currency})`]: Number(invoice.subtotal || 0),
            [`Line Total (${currency})`]: Number(invoice.subtotal || 0),
          },
        ];

  const wb = XLSX.utils.book_new();
  const summaryWs = XLSX.utils.json_to_sheet(summaryRows);
  summaryWs['!cols'] = [{ wch: 28 }, { wch: 42 }];
  XLSX.utils.book_append_sheet(wb, summaryWs, 'Invoice Summary');

  const itemsWs = XLSX.utils.json_to_sheet(itemRows);
  itemsWs['!cols'] = [{ wch: 5 }, { wch: 26 }, { wch: 44 }, { wch: 12 }, { wch: 10 }, { wch: 16 }, { wch: 18 }];
  XLSX.utils.book_append_sheet(wb, itemsWs, 'Line Items');

  if (payments.length > 0) {
    const paymentRows = payments.map((p) => ({
      Date: formatDisplayDate(p.payment_date, dateFormat),
      'Receipt #': p.receipt_number,
      Type: p.payment_type || 'Payment',
      Method: p.method,
      Reference: p.reference_no || '',
      [`Amount (${currency})`]: Number(p.amount || 0),
    }));
    const paymentsWs = XLSX.utils.json_to_sheet(paymentRows);
    paymentsWs['!cols'] = [{ wch: 15 }, { wch: 18 }, { wch: 14 }, { wch: 16 }, { wch: 20 }, { wch: 16 }];
    XLSX.utils.book_append_sheet(wb, paymentsWs, 'Payment History');
  }

  const xlsxArray = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  const blob = new Blob([xlsxArray], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const filename = buildInvoiceFilename(invoice, 'xlsx');
  return saveBlobWithDialog(blob, filename, {
    description: 'Excel Workbook',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    extension: 'xlsx',
    dedupeSession: true,
  });
}

export async function exportInvoicesBatchPDFZip(
  invoices: Invoice[],
  settings: Partial<CompanySettings>,
  filters?: { status?: string; fromDate?: string; toDate?: string }
): Promise<{ count: number; filename: string; mode: 'single' | 'zip'; cancelled: boolean }> {
  if (invoices.length === 0) {
    throw new Error('No invoices to export.');
  }
  if (invoices.length === 1) {
    const inv = invoices[0];
    const saved = await downloadInvoicePDF(inv, settings);
    return { count: 1, filename: saved.filename, mode: 'single', cancelled: saved.cancelled };
  }
  const usedEntryNames = new Set<string>();
  const entries = invoices.map((inv) => {
    const doc = createInvoicePdfDoc(inv, settings);
    const bytes = new Uint8Array(doc.output('arraybuffer'));
    const entryName = resolveUniqueFilename(buildInvoiceFilename(inv, 'pdf'), usedEntryNames);
    return { name: entryName, data: bytes };
  });
  const zipFilename = buildInvoicesZipFilename(filters);
  const zipBlob = createZipBlob(entries);
  const saved = await saveBlobWithDialog(zipBlob, zipFilename, {
    description: 'ZIP Archive',
    mimeType: 'application/zip',
    extension: 'zip',
    dedupeSession: true,
  });
  return { count: invoices.length, filename: saved.filename, mode: 'zip', cancelled: saved.cancelled };
}

// =========================================================================
// C. FINANCIAL DOCUMENTS
// =========================================================================

export function exportPaymentReceiptPDF(
  payment: Payment,
  settings: Partial<CompanySettings>,
  openPrintOrMode: boolean | PdfOutputMode = false
): PdfPreviewResult | undefined {
  const mode: PdfOutputMode =
    typeof openPrintOrMode === 'boolean' ? (openPrintOrMode ? 'print' : 'download') : openPrintOrMode;
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const contentW = getPrintableWidth(doc);

  drawBrandHeader(
    doc,
    'Payment Receipt',
    settings,
    payment.receipt_number,
    formatDisplayDate(payment.payment_date, dateFormat),
    payment.payment_type || 'Payment'
  );

  // Clean Amount Received highlight band
  const bandY = PDF_CONTENT_START_Y;
  const bandH = 48;
  doc.setFillColor(...PDF_COLORS.greenBg);
  doc.setDrawColor(134, 239, 172);
  doc.setLineWidth(0.9);
  doc.roundedRect(PDF_MARGIN_X, bandY, contentW, bandH, 3, 3, 'FD');
  doc.setFillColor(...PDF_COLORS.green);
  doc.rect(PDF_MARGIN_X, bandY, 3, bandH, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.4);
  doc.setTextColor(...PDF_COLORS.green);
  doc.text('AMOUNT RECEIVED', PDF_MARGIN_X + 12, bandY + 18);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(...PDF_COLORS.muted);
  doc.text(
    `Via ${payment.method}${payment.reference_no ? `  |  Ref: ${payment.reference_no}` : ''}`,
    PDF_MARGIN_X + 12,
    bandY + 32
  );
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.setTextColor(...PDF_COLORS.green);
  doc.text(formatCurrency(payment.amount, currency), PDF_MARGIN_X + contentW - 14, bandY + 29, { align: 'right' });

  const infoEndY = drawInfoPanel(
    doc,
    bandY + bandH + 12,
    [
      {
        heading: 'Received From',
        title: payment.customer_name || 'Customer',
        lines: [
          { value: payment.customer_company || '' },
          { label: 'Phone', value: payment.customer_mobile || '—' },
        ],
      },
      {
        heading: 'Payment Reference',
        align: 'right',
        lines: [
          { label: 'Receipt #', value: payment.receipt_number, bold: true, color: PDF_COLORS.text },
          { label: 'Payment Date', value: formatDisplayDate(payment.payment_date, dateFormat) },
          { label: 'Linked Invoice', value: payment.invoice_number || (payment.order_number ? `${payment.payment_type || 'Advance'} · ${payment.order_number}` : 'On Account') },
        ],
      },
    ],
    [1.3, 1]
  );

  renderStyledTable(doc, {
    startY: infoEndY,
    head: [['Receipt Detail', 'Value']],
    body: [
      ['Receipt Number', payment.receipt_number],
      ['Payment Date', formatDisplayDate(payment.payment_date, dateFormat)],
      ['Payment Type', payment.payment_type || 'Payment'],
      ['Linked Invoice / Order', payment.invoice_number || payment.order_number || 'General On-Account Payment'],
      ['Payment Method', payment.method],
      ['Reference / Cheque #', payment.reference_no || '—'],
      ['Amount Received', formatCurrency(payment.amount, currency)],
      ['Notes', payment.notes || '—'],
    ],
    styles: { fontSize: 8.6, cellPadding: 6 },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 185, textColor: PDF_COLORS.muted },
      1: { cellWidth: 338, halign: 'right' },
    },
    didParseCell: (hookData) => {
      if (hookData.section === 'body' && hookData.row.index === 6) {
        hookData.cell.styles.fillColor = PDF_COLORS.greenBg;
        hookData.cell.styles.textColor = PDF_COLORS.green;
        hookData.cell.styles.fontStyle = 'bold';
      }
    },
  });

  drawSignatureRow(doc, getLastTableY(doc, 380) + 46, ['Received By (US Printings)', 'Payer / Customer Signature']);

  drawFooter(doc, settings);
  return finishPdf(doc, `Receipt-${payment.receipt_number}.pdf`, `Payment Receipt — ${payment.receipt_number}`, mode);
}

export function exportPaymentsReportPDF(
  payments: Payment[],
  settings: Partial<CompanySettings>,
  filters?: { fromDate?: string; toDate?: string; methodFilter?: string },
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const total = calculatePaymentsTotal(payments);
  const filterText = buildFilterSummaryText({
    methodLabel: filters?.methodFilter && filters.methodFilter !== 'all' ? filters.methodFilter : 'All Methods',
    fromDate: filters?.fromDate,
    toDate: filters?.toDate,
    dateFormat,
  });

  drawBrandHeader(
    doc,
    'Payments Received Report',
    settings,
    `${payments.length} Receipt(s)`
  );

  const summaryY = drawSummaryBar(
    doc,
    PDF_CONTENT_START_Y,
    filterText,
    `Total Received: ${formatCurrency(total, currency)}`
  );

  if (payments.length === 0) {
    drawNoDataBox(doc, summaryY + 4, EMPTY_FILTER_MESSAGE);
  } else {
    renderStyledTable(doc, {
      startY: summaryY,
      head: [['Receipt #', 'Customer', 'Invoice / Ref', 'Payment Date', 'Method', 'Reference #', 'Amount']],
      body: payments.map((p) => [
        p.receipt_number,
        p.customer_name || '—',
        p.invoice_number || (p.order_number ? `${p.payment_type || 'Advance'} · ${p.order_number}` : 'Advance / On Account'),
        formatDisplayDate(p.payment_date, dateFormat),
        p.method,
        p.reference_no || '—',
        formatCurrency(p.amount, currency),
      ]),
      foot: [['', 'Total Received', `${payments.length} receipt(s)`, '', '', '', formatCurrency(total, currency)]],
      styles: { fontSize: 8.0, cellPadding: 5 },
      columnStyles: {
        0: { cellWidth: 92 },
        1: { cellWidth: 145 },
        2: { cellWidth: 154 },
        3: { cellWidth: 78 },
        4: { cellWidth: 90 },
        5: { cellWidth: 108 },
        6: { cellWidth: 102, halign: 'right', fontStyle: 'bold' },
      },
    });
  }

  drawFooter(doc, settings);
  return finishPdf(
    doc,
    buildPaymentsReportFilename(filters?.fromDate, filters?.toDate),
    'Payments Received Report',
    mode
  );
}

export function exportExpensesPDF(
  expenses: Expense[],
  settings: Partial<CompanySettings>,
  mode: PdfOutputMode = 'download',
  filters?: { categoryFilter?: string; methodFilter?: string; fromDate?: string; toDate?: string }
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const total = expenses.reduce((s, e) => s + Number(e.amount || 0), 0);
  const filterText = buildFilterSummaryText({
    categoryLabel: filters?.categoryFilter && filters.categoryFilter !== 'all' ? filters.categoryFilter : 'All Categories',
    methodLabel: filters?.methodFilter && filters.methodFilter !== 'all' ? filters.methodFilter : 'All Methods',
    fromDate: filters?.fromDate,
    toDate: filters?.toDate,
    dateFormat,
  });

  drawBrandHeader(doc, 'Expense Report', settings, `${expenses.length} Voucher(s)`);

  const summaryY = drawSummaryBar(
    doc,
    PDF_CONTENT_START_Y,
    filterText,
    `Total Expenses: ${formatCurrency(total, currency)}`
  );

  if (expenses.length === 0) {
    drawNoDataBox(doc, summaryY + 4, EMPTY_FILTER_MESSAGE);
  } else {
    renderStyledTable(doc, {
      startY: summaryY,
      head: [['Voucher #', 'Date', 'Category', 'Description', 'Vendor', 'Method', 'Amount']],
      body: expenses.map((e) => [
        e.expense_number,
        formatDisplayDate(e.expense_date, dateFormat),
        e.category,
        e.title,
        e.vendor || '—',
        e.payment_method,
        formatCurrency(e.amount, currency),
      ]),
      foot: [['', '', '', `${expenses.length} voucher(s)`, '', 'Total', formatCurrency(total, currency)]],
      styles: { fontSize: 8.0, cellPadding: 5 },
      columnStyles: {
        0: { cellWidth: 84 },
        1: { cellWidth: 74 },
        2: { cellWidth: 102 },
        3: { cellWidth: 205 },
        4: { cellWidth: 118 },
        5: { cellWidth: 84 },
        6: { cellWidth: 102, halign: 'right', fontStyle: 'bold' },
      },
    });
  }

  drawFooter(doc, settings);
  return finishPdf(doc, `US-Printings-Expenses-${new Date().toISOString().slice(0, 10)}.pdf`, 'Operating Expense Report', mode);
}

export function exportPurchasesReportPDF(
  purchases: Purchase[],
  settings: Partial<CompanySettings>,
  mode: PdfOutputMode = 'download',
  filters?: { statusFilter?: string; fromDate?: string; toDate?: string }
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const active = purchases.filter((p) => p.status !== 'Cancelled');
  const total = active.reduce((s, p) => s + Number(p.total_amount || 0), 0);
  const paidTotal = active.reduce((s, p) => s + Number(p.paid_amount || 0), 0);
  const pending = active.reduce((s, p) => s + Number(p.remaining_amount ?? Math.max(0, p.total_amount - (p.paid_amount || 0))), 0);
  const filterText = buildFilterSummaryText({
    statusLabel: filters?.statusFilter && filters.statusFilter !== 'all' ? filters.statusFilter : 'All Statuses',
    fromDate: filters?.fromDate,
    toDate: filters?.toDate,
    dateFormat,
  });

  drawBrandHeader(doc, 'Purchase Report', settings, `${purchases.length} Orders`);

  const summaryY = drawSummaryBar(
    doc,
    PDF_CONTENT_START_Y,
    filterText,
    `Total: ${formatCurrency(total, currency)}  |  Paid: ${formatCurrency(paidTotal, currency)}  |  Pending: ${formatCurrency(pending, currency)}`
  );

  if (purchases.length === 0) {
    drawNoDataBox(doc, summaryY + 4, EMPTY_FILTER_MESSAGE);
  } else {
    renderStyledTable(doc, {
      startY: summaryY,
      head: [['PO #', 'Date', 'Supplier', 'Items / Breakdown', 'Qty', 'Total', 'Paid', 'Remaining', 'Payment']],
      body: purchases.map((p) => {
        const items = normalizePurchaseItems(p);
        const charges = Number(p.additional_charges ?? 0);
        const discount = Number(p.discount_amount ?? 0);
        const payStatus = p.payment_status || derivePaymentStatus(p.total_amount, p.paid_amount || 0, p.status);
        const itemLines =
          items.length === 1
            ? [`${items[0].item_name} (${items[0].quantity} ${items[0].unit} x ${formatCurrency(items[0].unit_cost, currency)})`]
            : items.map(
                (it) =>
                  `- ${it.item_name}: ${it.quantity} ${it.unit} x ${formatCurrency(it.unit_cost, currency)} = ${formatCurrency(it.line_total, currency)}`
              );
        if (charges > 0) itemLines.push(`+ Charges: ${formatCurrency(charges, currency)}`);
        if (discount > 0) itemLines.push(`- Discount: ${formatCurrency(discount, currency)}`);
        return [
          p.purchase_number,
          formatDisplayDate(p.purchase_date, dateFormat),
          p.supplier_name || '—',
          itemLines.join('\n'),
          items.length > 1 ? `${items.length} items` : `${items[0].quantity} ${items[0].unit}`,
          formatCurrency(p.total_amount, currency),
          formatCurrency(p.paid_amount, currency),
          formatCurrency(p.remaining_amount, currency),
          payStatus,
        ];
      }),
      foot: [[
        '', '', '', 'Totals', `${active.length} active`,
        formatCurrency(total, currency),
        formatCurrency(paidTotal, currency),
        formatCurrency(pending, currency),
        '',
      ]],
      styles: { fontSize: 7.5, cellPadding: 4.5, valign: 'top' },
      columnStyles: {
        0: { cellWidth: 64 },
        1: { cellWidth: 62 },
        2: { cellWidth: 100 },
        3: { cellWidth: 196 },
        4: { cellWidth: 56, halign: 'right' },
        5: { cellWidth: 74, halign: 'right' },
        6: { cellWidth: 74, halign: 'right' },
        7: { cellWidth: 77, halign: 'right', fontStyle: 'bold' },
        8: { cellWidth: 66, halign: 'center' },
      },
    });
  }

  drawFooter(doc, settings);
  return finishPdf(doc, `US-Printings-Purchases-${new Date().toISOString().slice(0, 10)}.pdf`, 'Supplier Purchase Report', mode);
}

export function exportSuppliersReportPDF(
  suppliers: Supplier[],
  settings: Partial<CompanySettings>,
  filters?: { statusFilter?: string; fromDate?: string; toDate?: string },
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const totalPurchased = suppliers.reduce((s, sp) => s + Number(sp.total_purchased || 0), 0);
  const totalPaid = suppliers.reduce((s, sp) => s + Number(sp.total_paid || 0), 0);
  const totalPayable = suppliers.reduce((s, sp) => s + Number(sp.pending_payable || 0), 0);
  const filterText = buildFilterSummaryText({
    statusLabel: filters?.statusFilter && filters.statusFilter !== 'all' ? filters.statusFilter : 'All Statuses',
    fromDate: filters?.fromDate,
    toDate: filters?.toDate,
    dateFormat,
  });

  drawBrandHeader(doc, 'Suppliers Report', settings, `${suppliers.length} Supplier(s)`);
  const summaryY = drawSummaryBar(
    doc,
    PDF_CONTENT_START_Y,
    filterText,
    `Purchased: ${formatCurrency(totalPurchased, currency)}  |  Paid: ${formatCurrency(totalPaid, currency)}  |  Payable: ${formatCurrency(totalPayable, currency)}`
  );

  if (suppliers.length === 0) {
    drawNoDataBox(doc, summaryY + 4, EMPTY_FILTER_MESSAGE);
  } else {
    renderStyledTable(doc, {
      startY: summaryY,
      head: [['Code', 'Supplier / Company', 'Contact', 'Category', 'Purchased', 'Paid', 'Pending Payable', 'Status']],
      body: suppliers.map((sp) => {
        const payStatus =
          sp.payment_status ||
          deriveAccountPaymentStatus(
            Number(sp.total_purchased || 0),
            filters?.fromDate || filters?.toDate ? 0 : Number(sp.opening_balance || 0),
            Number(sp.total_paid || 0)
          );
        return [
          sp.supplier_code,
          sp.company_name || sp.name,
          [sp.name, sp.phone].filter(Boolean).join(' · '),
          sp.category || '—',
          formatCurrency(sp.total_purchased || 0, currency),
          formatCurrency(sp.total_paid || 0, currency),
          formatCurrency(sp.pending_payable || 0, currency),
          payStatus,
        ];
      }),
      foot: [[
        '', 'Total', `${suppliers.length} supplier(s)`, '',
        formatCurrency(totalPurchased, currency),
        formatCurrency(totalPaid, currency),
        formatCurrency(totalPayable, currency),
        '',
      ]],
      styles: { fontSize: 7.9, cellPadding: 4.8 },
      columnStyles: {
        0: { cellWidth: 62 },
        1: { cellWidth: 162 },
        2: { cellWidth: 138 },
        3: { cellWidth: 82 },
        4: { cellWidth: 85, halign: 'right' },
        5: { cellWidth: 85, halign: 'right' },
        6: { cellWidth: 89, halign: 'right', fontStyle: 'bold' },
        7: { cellWidth: 66, halign: 'center' },
      },
    });
  }

  drawFooter(doc, settings);
  return finishPdf(doc, `US-Printings-Suppliers-${new Date().toISOString().slice(0, 10)}.pdf`, 'Suppliers Report', mode);
}

export function exportJobOrdersReportPDF(
  orders: JobOrder[],
  settings: Partial<CompanySettings>,
  filters?: { statusFilter?: string; paymentStatusFilter?: string; fromDate?: string; toDate?: string },
  showFinancials = true,
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const activeOrders = orders.filter((o) => o.status !== 'Cancelled');
  const totalSales = activeOrders.reduce((s, o) => s + Number(o.total_amount || 0), 0);
  const totalPaid = activeOrders.reduce((s, o) => s + Number(o.total_paid || 0), 0);
  const totalRem = activeOrders.reduce(
    (s, o) => s + Math.max(0, Number(o.remaining_balance ?? Number(o.total_amount || 0) - Number(o.total_paid || 0))),
    0
  );
  const filterText = buildFilterSummaryText({
    statusLabel: showFinancials && filters?.paymentStatusFilter && filters.paymentStatusFilter !== 'all' ? filters.paymentStatusFilter : undefined,
    fromDate: filters?.fromDate,
    toDate: filters?.toDate,
    dateFormat,
  });

  drawBrandHeader(doc, showFinancials ? 'Sales & Job Orders Report' : 'Job Orders Report', settings, `${orders.length} Order(s)`);
  const summaryY = drawSummaryBar(
    doc,
    PDF_CONTENT_START_Y,
    `Order Status: ${!filters?.statusFilter || filters.statusFilter === 'all' ? 'All Statuses' : filters.statusFilter}  |  ${filterText}`,
    showFinancials
      ? `Total: ${formatCurrency(totalSales, currency)}  |  Paid: ${formatCurrency(totalPaid, currency)}  |  Remaining: ${formatCurrency(totalRem, currency)}`
      : undefined
  );

  if (orders.length === 0) {
    drawNoDataBox(doc, summaryY + 4, EMPTY_FILTER_MESSAGE);
  } else if (showFinancials) {
    renderStyledTable(doc, {
      startY: summaryY,
      head: [['Order #', 'Date', 'Customer', 'Product / Job', 'Qty', 'Total', 'Paid', 'Remaining', 'Order Status', 'Payment']],
      body: orders.map((o) => {
        const rem = Math.max(0, Number(o.remaining_balance ?? Number(o.total_amount || 0) - Number(o.total_paid || 0)));
        const payStatus = o.payment_status || derivePaymentStatus(o.total_amount, o.total_paid || 0, o.status);
        return [
          o.order_number,
          formatDisplayDate(o.order_date, dateFormat),
          o.customer_name || '—',
          o.product_name,
          Number(o.quantity || 0).toLocaleString(),
          formatCurrency(o.total_amount, currency),
          formatCurrency(o.total_paid || 0, currency),
          formatCurrency(rem, currency),
          o.status,
          payStatus,
        ];
      }),
      foot: [[
        '', '', `${activeOrders.length} active`, 'Totals', '',
        formatCurrency(totalSales, currency),
        formatCurrency(totalPaid, currency),
        formatCurrency(totalRem, currency),
        '', '',
      ]],
      styles: { fontSize: 7.5, cellPadding: 4.5 },
      columnStyles: {
        0: { cellWidth: 64 },
        1: { cellWidth: 60 },
        2: { cellWidth: 102 },
        3: { cellWidth: 136 },
        4: { cellWidth: 44, halign: 'right' },
        5: { cellWidth: 74, halign: 'right' },
        6: { cellWidth: 74, halign: 'right' },
        7: { cellWidth: 77, halign: 'right', fontStyle: 'bold' },
        8: { cellWidth: 72, halign: 'center' },
        9: { cellWidth: 66, halign: 'center' },
      },
    });
  } else {
    renderStyledTable(doc, {
      startY: summaryY,
      head: [['Order #', 'Date', 'Due Date', 'Customer', 'Product / Job', 'Qty', 'Machine', 'Status']],
      body: orders.map((o) => [
        o.order_number,
        formatDisplayDate(o.order_date, dateFormat),
        o.due_date ? formatDisplayDate(o.due_date, dateFormat) : '—',
        o.customer_name || '—',
        o.product_name,
        Number(o.quantity || 0).toLocaleString(),
        o.machine_name || 'Unassigned',
        o.status,
      ]),
      styles: { fontSize: 7.9, cellPadding: 4.8 },
      columnStyles: {
        0: { cellWidth: 76 },
        1: { cellWidth: 72 },
        2: { cellWidth: 72 },
        3: { cellWidth: 135 },
        4: { cellWidth: 168 },
        5: { cellWidth: 60, halign: 'right' },
        6: { cellWidth: 106 },
        7: { cellWidth: 80, halign: 'center' },
      },
    });
  }

  drawFooter(doc, settings);
  return finishPdf(doc, `US-Printings-Job-Orders-${new Date().toISOString().slice(0, 10)}.pdf`, 'Job Orders Report', mode);
}

export function exportSalariesReportPDF(
  salaries: SalaryPayment[],
  settings: Partial<CompanySettings>,
  filters?: { statusFilter?: string; fromDate?: string; toDate?: string },
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const totalNet = salaries.reduce((s, r) => s + Number(r.net_salary ?? (Number(r.amount || 0) + Number(r.remaining_salary || 0))), 0);
  const totalPaid = salaries.reduce((s, r) => s + Number(r.amount || 0), 0);
  const totalRem = salaries.reduce((s, r) => s + Number(r.remaining_salary || 0), 0);
  const filterText = buildFilterSummaryText({
    statusLabel: filters?.statusFilter && filters.statusFilter !== 'all' ? filters.statusFilter : 'All Statuses',
    fromDate: filters?.fromDate,
    toDate: filters?.toDate,
    dateFormat,
  });

  drawBrandHeader(doc, 'Salaries Report', settings, `${salaries.length} Record(s)`);
  const summaryY = drawSummaryBar(
    doc,
    PDF_CONTENT_START_Y,
    filterText,
    `Net: ${formatCurrency(totalNet, currency)}  |  Paid: ${formatCurrency(totalPaid, currency)}  |  Remaining: ${formatCurrency(totalRem, currency)}`
  );

  if (salaries.length === 0) {
    drawNoDataBox(doc, summaryY + 4, EMPTY_FILTER_MESSAGE);
  } else {
    renderStyledTable(doc, {
      startY: summaryY,
      head: [['Date', 'Employee', 'Month', 'Basic', 'OT / Allow.', 'Late / Leave', 'Other Ded.', 'Net', 'Paid', 'Remaining', 'Status']],
      body: salaries.map((r) => {
        const otAllow = Number(r.ot_amount || 0) + Number(r.other_allowances || 0) + Number(r.bonus || 0);
        const lateLeave = Number(r.late_deduction || 0) + Number(r.leave_deduction || 0);
        const otherDed = Number(r.other_deductions || 0) + Number(r.advance_amount || 0) + Number(r.deductions || 0);
        const net = Number(r.net_salary ?? (Number(r.amount || 0) + Number(r.remaining_salary || 0)));
        return [
          formatDisplayDate(r.payment_date, dateFormat),
          `${r.employee_name || '—'}${r.employee_code ? ` (${r.employee_code})` : ''}`,
          r.month_label,
          formatCurrency(r.base_salary || 0, currency),
          formatCurrency(otAllow, currency),
          formatCurrency(lateLeave, currency),
          formatCurrency(otherDed, currency),
          formatCurrency(net, currency),
          formatCurrency(r.amount || 0, currency),
          formatCurrency(r.remaining_salary || 0, currency),
          r.status,
        ];
      }),
      foot: [[
        '', 'Total', `${salaries.length} rec.`, '', '', '', '',
        formatCurrency(totalNet, currency),
        formatCurrency(totalPaid, currency),
        formatCurrency(totalRem, currency),
        '',
      ]],
      styles: { fontSize: 7.1, cellPadding: 4.0 },
      columnStyles: {
        0: { cellWidth: 60 },
        1: { cellWidth: 132 },
        2: { cellWidth: 64 },
        3: { cellWidth: 66, halign: 'right' },
        4: { cellWidth: 64, halign: 'right' },
        5: { cellWidth: 64, halign: 'right' },
        6: { cellWidth: 64, halign: 'right' },
        7: { cellWidth: 68, halign: 'right', fontStyle: 'bold' },
        8: { cellWidth: 68, halign: 'right', fontStyle: 'bold' },
        9: { cellWidth: 66, halign: 'right', fontStyle: 'bold' },
        10: { cellWidth: 53, halign: 'center' },
      },
    });
  }

  drawFooter(doc, settings);
  return finishPdf(doc, `US-Printings-Salaries-${new Date().toISOString().slice(0, 10)}.pdf`, 'Salaries Report', mode);
}

export function exportSupplierLedgerPDF(
  supplier: Supplier,
  ledger: SupplierLedgerEntry[],
  pendingPayable: number,
  settings: Partial<CompanySettings>,
  mode: PdfOutputMode = 'download',
  filters?: {
    entryTypeFilter?: string;
    fromDate?: string;
    toDate?: string;
    openingBalance?: number;
    totalDebit?: number;
    totalCredit?: number;
    closingBalance?: number;
  }
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const openVal = filters?.openingBalance ?? supplier.opening_balance ?? 0;
  const totDr = filters?.totalDebit ?? ledger.reduce((s, e) => s + Number(e.debit || 0), 0);
  const totCr = filters?.totalCredit ?? ledger.reduce((s, e) => s + Number(e.credit || 0), 0);
  const closeVal = filters?.closingBalance ?? pendingPayable;
  const filterText = buildFilterSummaryText({
    entryTypeLabel: filters?.entryTypeFilter && filters.entryTypeFilter !== 'all' ? filters.entryTypeFilter : 'All Types',
    fromDate: filters?.fromDate,
    toDate: filters?.toDate,
    dateFormat,
  });

  drawBrandHeader(doc, 'Supplier Ledger', settings, supplier.supplier_code);

  const tableStartY = drawInfoPanel(
    doc,
    PDF_CONTENT_START_Y,
    [
      {
        heading: 'Supplier Account',
        title: `${supplier.company_name || supplier.name} (${supplier.supplier_code})`,
        lines: [
          { value: [supplier.name, supplier.phone].filter(Boolean).join('  |  ') || '—' },
          { value: filterText, color: PDF_COLORS.subtle },
        ],
      },
      {
        heading: 'Payable Summary',
        align: 'right',
        lines: [
          { label: 'Opening Balance', value: formatCurrency(openVal, currency), color: PDF_COLORS.text },
          { label: 'Purchases (Dr)', value: formatCurrency(totDr, currency), color: PDF_COLORS.text },
          { label: 'Payments (Cr)', value: formatCurrency(totCr, currency), color: PDF_COLORS.green },
          { label: 'Closing Payable', value: formatCurrency(closeVal, currency), color: PDF_COLORS.blue, bold: true },
        ],
      },
    ],
    [1.45, 1]
  );

  if (ledger.length === 0) {
    drawNoDataBox(doc, tableStartY, EMPTY_FILTER_MESSAGE);
  } else {
    renderStyledTable(doc, {
      startY: tableStartY,
      head: [['Date', 'Reference', 'Type', 'Description', 'Purchase (Dr)', 'Paid (Cr)', 'Balance']],
      body: ledger.map((e) => [
        formatDisplayDate(e.date, dateFormat),
        e.ref_number,
        e.entry_type,
        e.description,
        e.debit > 0 ? formatCurrency(e.debit, currency) : '—',
        e.credit > 0 ? formatCurrency(e.credit, currency) : '—',
        formatCurrency(e.balance, currency),
      ]),
      foot: [[
        '', '', '', 'Totals / Closing Payable',
        formatCurrency(totDr, currency),
        formatCurrency(totCr, currency),
        formatCurrency(closeVal, currency),
      ]],
      styles: { fontSize: 7.6, cellPadding: 4.6 },
      columnStyles: {
        0: { cellWidth: 58 },
        1: { cellWidth: 66 },
        2: { cellWidth: 56 },
        3: { cellWidth: 127 },
        4: { cellWidth: 70, halign: 'right' },
        5: { cellWidth: 70, halign: 'right' },
        6: { cellWidth: 76, halign: 'right', fontStyle: 'bold' },
      },
    });
  }

  drawFooter(doc, settings);
  return finishPdf(doc, `Supplier-Ledger-${supplier.supplier_code}.pdf`, `Supplier Ledger — ${supplier.company_name || supplier.name}`, mode);
}

// =========================================================================
// D. STAFF & PAYROLL DOCUMENTS
// =========================================================================

function detectJsPdfImageFormat(dataUrl?: string): 'JPEG' | 'PNG' | 'WEBP' | null {
  if (!dataUrl || !dataUrl.startsWith('data:image/')) return null;
  if (dataUrl.startsWith('data:image/png')) return 'PNG';
  if (dataUrl.startsWith('data:image/webp')) return 'WEBP';
  if (dataUrl.startsWith('data:image/jpeg') || dataUrl.startsWith('data:image/jpg')) return 'JPEG';
  return null;
}

export function exportEmployeeProfilePDF(
  employee: Employee,
  salaries: SalaryPayment[],
  settings: Partial<CompanySettings>,
  showSalary = true,
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';

  drawBrandHeader(doc, 'Employee Profile', settings, employee.employee_code);

  let sectionStartY = PDF_CONTENT_START_Y;
  const imgFmt = detectJsPdfImageFormat(employee.photo_data_url);
  if (imgFmt && employee.photo_data_url) {
    try {
      doc.setDrawColor(203, 213, 225);
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(36, sectionStartY, 68, 68, 6, 6, 'FD');
      doc.addImage(employee.photo_data_url, imgFmt, 39, sectionStartY + 3, 62, 62, undefined, 'FAST');
      doc.setFontSize(15);
      doc.setTextColor(27, 54, 93);
      doc.text(employee.full_name, 118, sectionStartY + 22);
      doc.setFontSize(9.5);
      doc.setTextColor(71, 85, 105);
      doc.text([employee.designation, employee.department].filter(Boolean).join('  |  ') || '—', 118, sectionStartY + 39);
      doc.setFontSize(8.5);
      doc.text(
        `ID: ${employee.employee_code}   |   Status: ${employee.employment_status || (employee.is_active === 1 ? 'Active' : 'Inactive')}`,
        118,
        sectionStartY + 55
      );
      sectionStartY += 82;
    } catch {
      // ignore invalid image payload and continue PDF export cleanly
    }
  }

  const profileRows: Array<[string, string]> = [
    ['Employee ID', employee.employee_code],
    ['Full Name', employee.full_name],
    ["Father's Name", employee.pii_restricted ? 'Restricted' : employee.father_name || '—'],
    ['CNIC Number', employee.pii_restricted ? 'Restricted' : employee.cnic || '—'],
    ['Date of Birth', employee.pii_restricted ? 'Restricted' : (employee.date_of_birth ? formatDisplayDate(employee.date_of_birth, dateFormat) : '—')],
    ['Designation', employee.designation],
    ['Department', employee.department],
    ['Phone', employee.phone || '—'],
    ['Email Address', employee.pii_restricted ? 'Restricted' : employee.email || '—'],
    ['Emergency Contact', employee.pii_restricted ? 'Restricted' : employee.emergency_contact || '—'],
    ['Home Address', employee.pii_restricted ? 'Restricted' : employee.address || '—'],
    ['Joining Date', formatDisplayDate(employee.joining_date, dateFormat)],
    ['Salary Type', employee.salary_type || 'Monthly'],
    ['Employment Status', employee.employment_status || (employee.is_active === 1 ? 'Active' : 'Inactive')],
  ];
  if (showSalary) {
    profileRows.push(['Basic Salary', formatCurrency(employee.monthly_salary, currency)]);
  }
  if (employee.notes) profileRows.push(['Notes', employee.notes]);

  const infoY = drawReportSectionTitle(doc, 'Employee Information', sectionStartY);
  renderStyledTable(doc, {
    startY: infoY,
    head: [['Field', 'Information']],
    body: profileRows,
    styles: { fontSize: 8.6, cellPadding: 5.5 },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 165, textColor: PDF_COLORS.muted },
      1: { cellWidth: 358 },
    },
  });

  if (showSalary && salaries.length > 0) {
    const salTitleY = drawReportSectionTitle(doc, 'Recent Salary Payments', getLastTableY(doc, 360) + 18);
    renderStyledTable(doc, {
      startY: salTitleY,
      head: [['Month', 'Paid Date', 'Net Paid', 'Remaining', 'Status']],
      body: salaries.slice(0, 12).map((s) => [
        s.month_label,
        formatDisplayDate(s.payment_date, dateFormat),
        formatCurrency(s.amount, currency),
        formatCurrency(s.remaining_salary || 0, currency),
        s.status,
      ]),
      styles: { fontSize: 8.2, cellPadding: 5.2 },
      columnStyles: {
        0: { cellWidth: 118 },
        1: { cellWidth: 95 },
        2: { cellWidth: 115, halign: 'right', fontStyle: 'bold' },
        3: { cellWidth: 115, halign: 'right' },
        4: { cellWidth: 80, halign: 'center' },
      },
    });
  }

  drawFooter(doc, settings);
  return finishPdf(doc, `Employee-Profile-${employee.employee_code}.pdf`, `Employee Profile — ${employee.full_name}`, mode);
}

export function exportSalarySlipPDF(
  salary: SalaryPayment,
  settings: Partial<CompanySettings>,
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';

  drawBrandHeader(
    doc,
    'Employee Salary Slip',
    settings,
    salary.month_label,
    formatDisplayDate(salary.payment_date, dateFormat),
    salary.status
  );

  let slipStartY = PDF_CONTENT_START_Y;
  const slipImgFmt = detectJsPdfImageFormat(salary.employee_photo_data_url);
  if (slipImgFmt && salary.employee_photo_data_url) {
    try {
      doc.setDrawColor(203, 213, 225);
      doc.setFillColor(248, 250, 252);
      doc.roundedRect(36, slipStartY, 50, 50, 5, 5, 'FD');
      doc.addImage(salary.employee_photo_data_url, slipImgFmt, 38, slipStartY + 2, 46, 46, undefined, 'FAST');
      doc.setFontSize(12);
      doc.setTextColor(27, 54, 93);
      doc.text(`${salary.employee_name || 'Employee'}${salary.employee_code ? ` (${salary.employee_code})` : ''}`, 96, slipStartY + 20);
      doc.setFontSize(8.8);
      doc.setTextColor(71, 85, 105);
      doc.text([salary.designation, salary.department].filter(Boolean).join('  |  ') || '—', 96, slipStartY + 36);
      slipStartY += 60;
    } catch {
      // ignore invalid image payload and continue PDF export cleanly
    }
  }

  const infoEndY = drawInfoPanel(
    doc,
    slipStartY,
    [
      {
        heading: 'Employee',
        title: `${salary.employee_name || 'Employee'}${salary.employee_code ? ` (${salary.employee_code})` : ''}`,
        lines: [
          { value: [salary.designation, salary.department].filter(Boolean).join('  |  ') || '—' },
          { label: 'Salary Type', value: salary.salary_type || 'Monthly' },
        ],
      },
      {
        heading: 'Payment Info',
        align: 'right',
        lines: [
          { label: 'Salary Month', value: salary.month_label, bold: true, color: PDF_COLORS.text },
          { label: 'Working Days', value: String(salary.working_days || 26) },
          { label: 'Payment Date', value: formatDisplayDate(salary.payment_date, dateFormat) },
          { label: 'Method', value: salary.payment_method || 'Bank Transfer' },
          ...(salary.approval_status
            ? [{ label: 'Approval', value: `${salary.approval_status}${salary.is_locked ? ' (Locked)' : ''}` }]
            : []),
        ],
      },
    ],
    [1.35, 1]
  );

  const hasAttendance =
    Number(salary.present_days || 0) > 0 ||
    Number(salary.absent_days || 0) > 0 ||
    Number(salary.half_days || 0) > 0 ||
    Number(salary.paid_leave_days || 0) > 0 ||
    Number(salary.unpaid_leave_days || 0) > 0 ||
    Number(salary.holiday_days || 0) > 0 ||
    Number(salary.attendance_deduction || 0) > 0;

  let tableStartY = infoEndY;
  if (hasAttendance) {
    renderStyledTable(doc, {
      startY: tableStartY,
      head: [['Present', 'Absent', 'Half Day', 'Paid Leave', 'Unpaid Leave', 'Holiday']],
      body: [[
        String(salary.present_days || 0),
        String(salary.absent_days || 0),
        String(salary.half_days || 0),
        String(salary.paid_leave_days || 0),
        String(salary.unpaid_leave_days || 0),
        String(salary.holiday_days || 0),
      ]],
      styles: { fontSize: 8.2, cellPadding: 5, halign: 'center' },
      columnStyles: {
        0: { cellWidth: 87, halign: 'center', fontStyle: 'bold' },
        1: { cellWidth: 87, halign: 'center' },
        2: { cellWidth: 87, halign: 'center' },
        3: { cellWidth: 87, halign: 'center' },
        4: { cellWidth: 87, halign: 'center' },
        5: { cellWidth: 88, halign: 'center' },
      },
    });
    tableStartY = getLastTableY(doc, infoEndY + 42) + 14;
  }

  const attDeduction = Number(salary.attendance_deduction || 0);
  const lateMins = Number(salary.late_minutes || 0);
  const lateDed = Number(salary.late_deduction || 0);
  const otHours = Number(salary.ot_hours || 0);
  const otRate = Number(salary.ot_rate || 0);
  const otAmt = Number(salary.ot_amount || 0);
  const leaveDed = Number(salary.leave_deduction || 0);
  const otherAllow = Number(salary.other_allowances || 0);
  const otherDed = Number(salary.other_deductions || 0);
  const manualAdj = Number(salary.manual_adjustment || 0);
  const baseAmt = Number(salary.base_salary || salary.amount);
  const isDaily = salary.salary_type === 'Daily';
  const hasAdvanced =
    lateMins > 0 || lateDed > 0 || otHours > 0 || otAmt > 0 || leaveDed > 0 || otherAllow > 0 || otherDed > 0;
  const absentHalfDed = hasAdvanced ? Math.max(0, Math.round((attDeduction - lateDed - leaveDed) * 100) / 100) : attDeduction;
  const earnedBase =
    hasAttendance && Number(salary.calculated_payable || 0) > 0
      ? Number(salary.calculated_payable)
      : Math.max(0, baseAmt - (isDaily ? 0 : attDeduction));
  const netPayable =
    Number(salary.net_salary || 0) > 0 || (Number(salary.amount || 0) === 0 && Number(salary.remaining_salary || 0) === 0)
      ? Number(salary.net_salary || 0)
      : Math.max(
          0,
          (isDaily && hasAttendance ? earnedBase : baseAmt) +
            otAmt +
            otherAllow +
            Number(salary.bonus || 0) +
            manualAdj -
            lateDed -
            leaveDed -
            (isDaily ? 0 : absentHalfDed) -
            otherDed -
            Number(salary.advance_amount || 0) -
            Number(salary.loan_deduction || 0) -
            Number(salary.deductions || 0)
        );

  const parsedSnap = (() => {
    try {
      return JSON.parse(String(salary.policy_snapshot_json || '{}')) as Record<string, unknown>;
    } catch {
      return {} as Record<string, unknown>;
    }
  })();
  const salaryDivisorSnap = Number(parsedSnap.salary_divisor || salary.working_days || 30);
  const otDivisorSnap = Number(parsedSnap.overtime_divisor ?? 6);
  const lateDivisorSnap = Number(parsedSnap.late_deduction_divisor ?? 8);
  const leaveDedDaysSnap = Number(parsedSnap.leave_deduction_days ?? 1);
  const dailySalaryVal =
    Number(parsedSnap.daily_salary || 0) > 0
      ? Number(parsedSnap.daily_salary)
      : Math.round((baseAmt / Math.max(1, salaryDivisorSnap)) * 100) / 100;
  const lateHoursDisplay = Math.round((lateMins / 60) * 100) / 100;

  const slipRows: string[][] = [
    [
      salary.salary_type === 'Daily' ? '1. Daily Wage Rate' : '1. Basic Monthly Salary',
      formatCurrency(salary.base_salary || salary.amount, currency),
    ],
    [
      `2. Daily Salary (÷ ${salaryDivisorSnap})`,
      formatCurrency(dailySalaryVal, currency),
    ],
    [
      `3–7. Attendance (P: ${salary.present_days || 0}, A: ${salary.absent_days || 0}, Paid L: ${salary.paid_leave_days || 0}, Unpaid L: ${salary.unpaid_leave_days || 0}, Late Days: ${salary.late_days || 0})`,
      `Half Days: ${salary.half_days || 0}`,
    ],
  ];
  if (isDaily && hasAttendance) {
    slipRows.push(['Earned Salary (After Attendance)', formatCurrency(earnedBase, currency)]);
  }
  const normalOtHrs = Number(salary.normal_ot_hours || 0);
  const normalOtRate = Number(salary.normal_ot_rate || 0);
  const normalOtAmt = Number(salary.normal_ot_amount || 0);
  const holidayOtHrs = Number(salary.holiday_ot_hours || 0);
  const holidayOtRate = Number(salary.holiday_ot_rate || 0);
  const holidayOtAmt = Number(salary.holiday_ot_amount || 0);
  if (normalOtHrs > 0 || holidayOtHrs > 0) {
    if (normalOtHrs > 0 || normalOtAmt > 0) {
      slipRows.push([
        `10–11. Normal Overtime (${normalOtHrs} hrs${normalOtRate > 0 ? ` × ${formatCurrency(normalOtRate, currency)}/hr` : ''}, ÷ ${otDivisorSnap})`,
        `+ ${formatCurrency(normalOtAmt, currency)}`,
      ]);
    }
    if (holidayOtHrs > 0 || holidayOtAmt > 0) {
      slipRows.push([
        `Holiday Overtime (${holidayOtHrs} hrs${holidayOtRate > 0 ? ` × ${formatCurrency(holidayOtRate, currency)}/hr` : ''})`,
        `+ ${formatCurrency(holidayOtAmt, currency)}`,
      ]);
    }
  } else {
    slipRows.push([
      `10–11. Overtime (${otHours} hrs${otRate > 0 ? ` × ${formatCurrency(otRate, currency)}/hr` : ''}${otDivisorSnap > 0 ? `, ÷ ${otDivisorSnap}` : ''})${salary.ot_manual ? ' [Manual]' : ''}`,
      `+ ${formatCurrency(otAmt, currency)}`,
    ]);
  }
  slipRows.push([
    `12. Other Allowances${Number(salary.bonus || 0) > 0 ? ` (incl. Bonus ${formatCurrency(salary.bonus || 0, currency)})` : ''}`,
    `+ ${formatCurrency(otherAllow + Number(salary.bonus || 0), currency)}`,
  ]);
  if (manualAdj !== 0) {
    slipRows.push([
      `Manual Adjustment${salary.adjustment_reason ? ` (${salary.adjustment_reason})` : ''}`,
      `${manualAdj >= 0 ? '+ ' : '- '}${formatCurrency(Math.abs(manualAdj), currency)}`,
    ]);
  }
  slipRows.push([
    `8–9. Less: Late Deduction (${lateHoursDisplay} hrs / ${lateMins} min, ÷ ${lateDivisorSnap})${salary.late_deduction_manual ? ' [Manual]' : ''}`,
    `- ${formatCurrency(lateDed, currency)}`,
  ]);
  if (Number(salary.unpaid_leave_days || 0) > 0 || leaveDed > 0) {
    slipRows.push([
      `Less: Unpaid Leave Deduction (${salary.unpaid_leave_days || 0} day(s)${leaveDedDaysSnap !== 1 ? ` × ${leaveDedDaysSnap}x` : ''})${salary.leave_deduction_manual ? ' [Manual]' : ''}`,
      `- ${formatCurrency(leaveDed, currency)}`,
    ]);
  }
  if (!isDaily && absentHalfDed > 0) {
    slipRows.push([
      hasAdvanced ? 'Less: Absent / Half Day Deduction' : 'Less: Attendance Deduction (Absent / Unpaid / Half Day)',
      `- ${formatCurrency(absentHalfDed, currency)}`,
    ]);
  }
  if (Number(salary.advance_amount || 0) > 0) {
    slipRows.push(['Less: Salary Advance', `- ${formatCurrency(salary.advance_amount || 0, currency)}`]);
  }
  if (Number(salary.loan_deduction || 0) > 0) {
    slipRows.push(['Less: Loan Installment', `- ${formatCurrency(salary.loan_deduction || 0, currency)}`]);
  }
  slipRows.push([
    '13. Less: Other Deductions',
    `- ${formatCurrency(otherDed + Number(salary.deductions || 0), currency)}`,
  ]);
  slipRows.push([
    '14. Final Payable Salary (Basic + OT + Allowances − Late − Unpaid Leave − Deductions)',
    formatCurrency(netPayable, currency),
  ]);

  renderStyledTable(doc, {
    startY: tableStartY,
    head: [['Monthly Salary Statement Item', 'Amount']],
    body: slipRows,
    styles: { fontSize: 8.6, cellPadding: 6 },
    columnStyles: {
      0: { cellWidth: 343 },
      1: { cellWidth: 180, halign: 'right', fontStyle: 'bold' },
    },
  });

  const remSal = Number(salary.remaining_salary || 0);
  const totalsEndY = drawTotalsBox(
    doc,
    getLastTableY(doc, 320) + 14,
    [
      { label: 'Net Payable Salary', value: formatCurrency(netPayable, currency), bold: true, highlight: 'navy' },
      { label: 'Amount Paid', value: formatCurrency(salary.amount, currency), bold: true, highlight: 'green', color: PDF_COLORS.green, dividerBefore: true },
      {
        label: 'Remaining Salary',
        value: formatCurrency(remSal, currency),
        bold: true,
        highlight: remSal > 0 ? 'amber' : undefined,
        color: remSal > 0 ? PDF_COLORS.amber : PDF_COLORS.text,
        dividerBefore: true,
      },
    ],
    252
  );

  let afterY = totalsEndY;
  if (salary.notes) {
    const contentW = getPrintableWidth(doc);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.0);
    const noteLines = doc.splitTextToSize(`Notes: ${salary.notes}`, contentW - 20) as string[];
    const boxH = Math.max(26, noteLines.length * 10.5 + 14);
    afterY = ensurePdfSpace(doc, afterY + 14, boxH + 10);
    doc.setFillColor(...PDF_COLORS.altRow);
    doc.setDrawColor(...PDF_COLORS.line);
    doc.roundedRect(PDF_MARGIN_X, afterY, contentW, boxH, 3, 3, 'FD');
    doc.setTextColor(...PDF_COLORS.muted);
    doc.text(noteLines, PDF_MARGIN_X + 10, afterY + 14);
    afterY += boxH;
  }

  drawSignatureRow(doc, afterY + 34, ['Employee Signature', 'Authorized Signature (US Printings)']);

  drawFooter(doc, settings);
  return finishPdf(
    doc,
    `Salary-Slip-${(salary.employee_name || 'Employee').replace(/\s+/g, '-')}-${salary.month_label.replace(/\s+/g, '-')}.pdf`,
    `Salary Slip — ${salary.employee_name || 'Employee'} (${salary.month_label})`,
    mode
  );
}

export function exportSalaryStatementExcel(
  salaries: SalaryPayment[],
  filename = `US-Printings-Salary-Statement-${new Date().toISOString().slice(0, 10)}.xlsx`
): void {
  const rows = salaries.map((s) => {
    const snap = (() => {
      try {
        return JSON.parse(String(s.policy_snapshot_json || '{}')) as Record<string, unknown>;
      } catch {
        return {} as Record<string, unknown>;
      }
    })();
    const salaryDiv = Number(snap.salary_divisor || s.working_days || 30);
    const otDiv = Number(snap.overtime_divisor ?? 6);
    const lateDiv = Number(snap.late_deduction_divisor ?? 8);
    const baseSalary = Number(s.base_salary || s.amount || 0);
    const dailySalary =
      Number(snap.daily_salary || 0) > 0
        ? Number(snap.daily_salary)
        : Math.round((baseSalary / Math.max(1, salaryDiv)) * 100) / 100;
    const lateHours = Math.round(((Number(s.late_minutes || 0)) / 60) * 100) / 100;
    const otHours = Number(s.ot_hours || 0);
    const otherAllowances = Math.round((Number(s.other_allowances || 0) + Number(s.bonus || 0)) * 100) / 100;
    const otherDeductions = Math.round((Number(s.other_deductions || 0) + Number(s.deductions || 0)) * 100) / 100;
    const finalPayable = Number(s.net_salary ?? (Number(s.amount || 0) + Number(s.remaining_salary || 0)));

    return {
      'Employee Code': s.employee_code || '',
      'Employee Name': s.employee_name || '',
      Department: s.department || '',
      Month: s.month_label || s.month_key || '',
      'Salary Type': s.salary_type || 'Monthly',
      '1. Basic Monthly Salary': baseSalary,
      '2. Daily Salary': dailySalary,
      'Salary Divisor': salaryDiv,
      'OT Divisor': otDiv,
      'Late Divisor': lateDiv,
      '3. Present Days': Number(s.present_days || 0),
      '4. Absent Days': Number(s.absent_days || 0),
      'Half Days': Number(s.half_days || 0),
      '5. Paid Leave Days': Number(s.paid_leave_days || 0),
      '6. Unpaid Leave Days': Number(s.unpaid_leave_days || 0),
      '7. Late Days': Number(s.late_days || 0),
      '8. Total Late Hours': lateHours,
      '9. Total Late Deduction': Number(s.late_deduction || 0),
      '10. Total Overtime Hours': otHours,
      '11. Total Overtime Payment': Number(s.ot_amount || 0),
      '12. Other Allowances': otherAllowances,
      'Unpaid Leave Deduction': Number(s.leave_deduction || 0),
      'Advance Deducted': Number(s.advance_amount || 0),
      'Loan Deduction': Number(s.loan_deduction || 0),
      '13. Other Deductions': otherDeductions,
      '14. Final Payable Salary': finalPayable,
      'Paid Amount': Number(s.amount || 0),
      'Remaining Balance': Number(s.remaining_salary || 0),
      Status: s.status || '',
      Approval: s.approval_status || 'Draft',
      Locked: s.is_locked ? 'Yes' : 'No',
    };
  });

  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Monthly Salary Statement');
  XLSX.writeFile(wb, filename);
}

export function exportSalaryHistoryPDF(
  employee: Employee,
  salaries: SalaryPayment[],
  settings: Partial<CompanySettings>,
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const totalPaid = salaries.reduce((s, r) => s + Number(r.amount || 0), 0);

  drawBrandHeader(doc, 'Employee Salary History', settings, employee.employee_code);

  const summaryY = drawSummaryBar(
    doc,
    PDF_CONTENT_START_Y,
    `${employee.full_name}  |  ${employee.designation} (${employee.department})`,
    `Total Disbursed: ${formatCurrency(totalPaid, currency)}`
  );

  if (salaries.length === 0) {
    drawNoDataBox(doc, summaryY + 4, 'No salary payments recorded for this employee yet.');
  } else {
    const sumBase = salaries.reduce((s, r) => s + Number(r.base_salary || 0), 0);
    const sumBonus = salaries.reduce((s, r) => s + Number(r.bonus || 0), 0);
    const sumAdv = salaries.reduce((s, r) => s + Number(r.advance_amount || 0), 0);
    const sumDed = salaries.reduce((s, r) => s + Number(r.deductions || 0), 0);
    const sumRem = salaries.reduce((s, r) => s + Number(r.remaining_salary || 0), 0);
    renderStyledTable(doc, {
      startY: summaryY,
      head: [['Month', 'Paid Date', 'Base Salary', 'Bonus', 'Advance', 'Deductions', 'Paid', 'Remaining', 'Method', 'Status']],
      body: salaries.map((s) => [
        s.month_label,
        formatDisplayDate(s.payment_date, dateFormat),
        formatCurrency(s.base_salary || 0, currency),
        formatCurrency(s.bonus || 0, currency),
        formatCurrency(s.advance_amount || 0, currency),
        formatCurrency(s.deductions || 0, currency),
        formatCurrency(s.amount, currency),
        formatCurrency(s.remaining_salary || 0, currency),
        s.payment_method || '—',
        s.status,
      ]),
      foot: [[
        'Total', `${salaries.length} record(s)`,
        formatCurrency(sumBase, currency),
        formatCurrency(sumBonus, currency),
        formatCurrency(sumAdv, currency),
        formatCurrency(sumDed, currency),
        formatCurrency(totalPaid, currency),
        formatCurrency(sumRem, currency),
        '', '',
      ]],
      styles: { fontSize: 7.5, cellPadding: 4.5 },
      columnStyles: {
        0: { cellWidth: 74 },
        1: { cellWidth: 66 },
        2: { cellWidth: 78, halign: 'right' },
        3: { cellWidth: 74, halign: 'right' },
        4: { cellWidth: 74, halign: 'right' },
        5: { cellWidth: 74, halign: 'right' },
        6: { cellWidth: 80, halign: 'right', fontStyle: 'bold' },
        7: { cellWidth: 80, halign: 'right' },
        8: { cellWidth: 97 },
        9: { cellWidth: 72, halign: 'center' },
      },
    });
  }

  drawFooter(doc, settings);
  return finishPdf(doc, `Salary-History-${employee.employee_code}.pdf`, `Salary History — ${employee.full_name}`, mode);
}

// =========================================================================
// E. ANALYTICS & MANAGEMENT REPORTS
// =========================================================================

export type AnalyticsPdfKind =
  | 'overview'
  | 'customers'
  | 'products'
  | 'production'
  | 'pending'
  | 'expenses'
  | 'salaries'
  | 'suppliers'
  | 'methods';

const REPORT_META: Record<AnalyticsPdfKind, { title: string; fileSlug: string; landscape: boolean }> = {
  overview: { title: 'Overview & Profit & Loss Report', fileSlug: 'Overview-PnL', landscape: false },
  customers: { title: 'Customer Sales Report', fileSlug: 'Customer-Sales', landscape: true },
  products: { title: 'Product Sales Report', fileSlug: 'Product-Sales', landscape: false },
  production: { title: 'Machines & Jobs Report', fileSlug: 'Machines-Jobs', landscape: false },
  pending: { title: 'Pending Payments Report', fileSlug: 'Pending-Payments', landscape: true },
  expenses: { title: 'Expenses Report', fileSlug: 'Expenses', landscape: true },
  salaries: { title: 'Salaries Report', fileSlug: 'Salaries', landscape: true },
  suppliers: { title: 'Suppliers Report', fileSlug: 'Suppliers', landscape: true },
  methods: { title: 'Payment Methods Report', fileSlug: 'Payment-Methods', landscape: false },
};

function ensurePdfSpace(doc: jsPDF, currentY: number, minSpace = 90): number {
  const pageHeight = doc.internal.pageSize.getHeight();
  if (currentY + minSpace > pageHeight - PDF_BOTTOM_MARGIN - 6) {
    doc.addPage();
    return PDF_CONTINUATION_TOP + 6;
  }
  return currentY;
}

function drawReportSectionTitle(doc: jsPDF, title: string, y: number): number {
  const startY = ensurePdfSpace(doc, y + 10, 76);
  const mx = PDF_MARGIN_X;
  const contentW = getPrintableWidth(doc);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.4);
  doc.setTextColor(...PDF_COLORS.navy);
  doc.text(sanitizePdfText(title), mx, startY);
  doc.setDrawColor(...PDF_COLORS.line);
  doc.setLineWidth(0.5);
  doc.line(mx, startY + 3.5, mx + contentW, startY + 3.5);
  return startY + 10;
}

function drawNoDataBox(doc: jsPDF, y: number, detail = 'No records were found for the selected report period.'): number {
  const startY = ensurePdfSpace(doc, y, 76);
  const pageWidth = doc.internal.pageSize.getWidth();
  const mx = PDF_MARGIN_X;
  const boxW = getPrintableWidth(doc);
  const boxH = 54;
  doc.setFillColor(...PDF_COLORS.altRow);
  doc.setDrawColor(...PDF_COLORS.border);
  doc.setLineWidth(0.6);
  doc.roundedRect(mx, startY, boxW, boxH, 3, 3, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(...PDF_COLORS.navy);
  doc.text('No data available', pageWidth / 2, startY + 23, { align: 'center' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.1);
  doc.setTextColor(...PDF_COLORS.subtle);
  doc.text(sanitizePdfText(detail), pageWidth / 2, startY + 38, { align: 'center' });
  return startY + boxH + 14;
}

export function exportAnalyticsReportPDF(
  data: AnalyticsReportData,
  kind: AnalyticsPdfKind,
  settings: Partial<CompanySettings>,
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const meta = REPORT_META[kind];
  if (!meta) {
    throw new Error('Unknown report type selected.');
  }

  const currency = settings.currency || 'PKR';
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const doc = createPdfDoc({ orientation: meta.landscape ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' });
  const generatedDate = formatDisplayDate(new Date().toISOString().slice(0, 10), dateFormat);
  const fromDisplay = formatDisplayDate(data.period?.from, dateFormat);
  const toDisplay = formatDisplayDate(data.period?.to, dateFormat);
  const isCustomPeriod = data.period?.preset === 'custom';
  const headerBadge = isCustomPeriod ? 'Custom Range' : (data.period?.label || 'Report Period');
  const periodLabel = `${headerBadge}: ${fromDisplay} to ${toDisplay}`;

  const safeNum = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };

  const summary = data.summary;
  const customerSales = data.customer_sales || [];
  const productSales = data.product_sales || [];
  const machineOrders = data.machine_orders || [];
  const jobStatusBreakdown = data.job_status_breakdown || [];
  const salaryBreakdown = data.salary_breakdown || [];
  const supplierPurchases = data.supplier_purchases || [];
  const paymentMethods = data.payment_methods || [];
  const pendingInvoices = data.pending_invoices || [];
  const expenseByCategory = data.expense_by_category || [];
  const expensesList = data.expenses_list || [];
  const purchasesList = data.purchases_list || [];
  const dailySales = data.daily_sales || [];

  drawBrandHeader(doc, meta.title, settings, headerBadge, generatedDate);

  const metaLine = kind === 'pending'
    ? `Scope: All-Time Unpaid & Partially Paid Invoices (Selected View: ${periodLabel})  |  Currency: ${currency}`
    : `Period: ${periodLabel}  |  Currency: ${currency}`;
  let cursorY = drawSummaryBar(doc, PDF_CONTENT_START_Y, metaLine, `Generated: ${generatedDate}`);
  const contentW = getPrintableWidth(doc);

  if (kind === 'overview') {
    const hasOverviewData =
      safeNum(summary.invoice_count) > 0 ||
      safeNum(summary.payment_count) > 0 ||
      safeNum(summary.total_sales) !== 0 ||
      safeNum(summary.total_payments) !== 0 ||
      safeNum(summary.total_expenses) !== 0 ||
      safeNum(summary.total_purchases) !== 0 ||
      safeNum(summary.total_salaries) !== 0 ||
      safeNum(summary.outstanding_receivables) !== 0 ||
      dailySales.length > 0 ||
      jobStatusBreakdown.length > 0;

    if (!hasOverviewData) {
      drawNoDataBox(doc, cursorY);
    } else {
      cursorY = drawReportSectionTitle(doc, 'Financial Overview & Profit & Loss Statement', cursorY);
      renderStyledTable(doc, {
        startY: cursorY,
        head: [['Statement Line Item', 'Amount / Count']],
        body: [
          ['Total Invoiced Sales (Accrual Basis)', formatCurrency(safeNum(summary.total_sales), currency)],
          ['Issued Invoices Count', String(safeNum(summary.invoice_count))],
          ['Less: Supplier Purchases', `- ${formatCurrency(safeNum(summary.total_purchases), currency)}`],
          ['Less: Operating Expenses', `- ${formatCurrency(safeNum(summary.total_expenses), currency)}`],
          ['Net Profit (Accrual Basis)', formatCurrency(safeNum(summary.net_profit), currency)],
          ['Cash Received from Customers', formatCurrency(safeNum(summary.total_payments), currency)],
          ['Payment Receipts Count', String(safeNum(summary.payment_count))],
          ['Less: Supplier Payments in Period', `- ${formatCurrency(safeNum(summary.supplier_paid_in_period), currency)}`],
          ['Net Cash Flow (Cash Basis)', formatCurrency(safeNum(summary.net_cash_flow), currency)],
          ['Memo: Employee Salaries Paid in Period', formatCurrency(safeNum(summary.total_salaries), currency)],
          ['Outstanding Receivables (All-Time)', formatCurrency(safeNum(summary.outstanding_receivables), currency)],
        ],
        styles: { fontSize: 8.5, cellPadding: 5.5 },
        columnStyles: {
          0: { cellWidth: 343 },
          1: { cellWidth: 180, halign: 'right', fontStyle: 'bold' },
        },
        didParseCell: (hookData) => {
          if (hookData.section === 'body' && (hookData.row.index === 4 || hookData.row.index === 8)) {
            hookData.cell.styles.fillColor = PDF_COLORS.totalBg;
            hookData.cell.styles.textColor = PDF_COLORS.navy;
            hookData.cell.styles.fontStyle = 'bold';
          }
        },
      });
      cursorY = getLastTableY(doc, 320) + 14;

      if (data.accounting_note) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.6);
        const noteLines = doc.splitTextToSize(`Accounting Basis: ${data.accounting_note}`, contentW - 18) as string[];
        const noteH = Math.max(24, noteLines.length * 10 + 12);
        cursorY = ensurePdfSpace(doc, cursorY, noteH + 10);
        doc.setFillColor(...PDF_COLORS.altRow);
        doc.setDrawColor(...PDF_COLORS.line);
        doc.roundedRect(PDF_MARGIN_X, cursorY, contentW, noteH, 3, 3, 'FD');
        doc.setTextColor(...PDF_COLORS.muted);
        doc.text(noteLines, PDF_MARGIN_X + 9, cursorY + 12.5);
        cursorY += noteH + 14;
      }

      if (dailySales.length > 0) {
        cursorY = drawReportSectionTitle(doc, 'Sales Trend in Selected Period', cursorY);
        const trendTotal = dailySales.reduce((sum, d) => sum + safeNum(d.sales), 0);
        const isTruncatedTrend =
          dailySales.length >= 62 && Math.abs(trendTotal - safeNum(summary.total_sales)) > 0.01;
        renderStyledTable(doc, {
          startY: cursorY,
          head: [['Date', 'Invoiced Sales']],
          body: dailySales.map((d) => [formatDisplayDate(d.label, dateFormat), formatCurrency(safeNum(d.sales), currency)]),
          foot: [[isTruncatedTrend ? 'Shown Days Total (first 62 days)' : 'Total', formatCurrency(trendTotal, currency)]],
          styles: { fontSize: 8.1, cellPadding: 4.8 },
          columnStyles: {
            0: { cellWidth: 323 },
            1: { cellWidth: 200, halign: 'right' },
          },
        });
        cursorY = getLastTableY(doc, 360) + 18;
      }

      if (jobStatusBreakdown.length > 0) {
        cursorY = drawReportSectionTitle(doc, 'Job Order Status Summary', cursorY);
        const statusCount = jobStatusBreakdown.reduce((sum, s) => sum + safeNum(s.count), 0);
        const statusValue = jobStatusBreakdown.reduce((sum, s) => sum + safeNum(s.value), 0);
        renderStyledTable(doc, {
          startY: cursorY,
          head: [['Status', 'Order Count', 'Order Value']],
          body: jobStatusBreakdown.map((s) => [s.status, String(safeNum(s.count)), formatCurrency(safeNum(s.value), currency)]),
          foot: [['Total', String(statusCount), formatCurrency(statusValue, currency)]],
          styles: { fontSize: 8.2, cellPadding: 5 },
          columnStyles: {
            0: { cellWidth: 253 },
            1: { cellWidth: 110, halign: 'right' },
            2: { cellWidth: 160, halign: 'right', fontStyle: 'bold' },
          },
        });
      }
    }
  } else if (kind === 'customers') {
    if (customerSales.length === 0) {
      drawNoDataBox(doc, cursorY, 'No customer invoices were found for the selected period.');
    } else {
      const totalInvoices = customerSales.reduce((s, r) => s + safeNum(r.invoice_count), 0);
      const totalSales = customerSales.reduce((s, r) => s + safeNum(r.sales), 0);
      const totalPaid = customerSales.reduce((s, r) => s + safeNum(r.paid), 0);
      const totalUnpaid = customerSales.reduce((s, r) => s + safeNum(r.unpaid), 0);

      cursorY = drawReportSectionTitle(doc, 'Customer-wise Sales Breakdown', cursorY);
      renderStyledTable(doc, {
        startY: cursorY,
        head: [['Code', 'Customer Name', 'Company', 'Invoices', 'Total Sales', 'Paid', 'Unpaid']],
        body: customerSales.map((r) => [
          r.customer_code,
          r.name,
          r.company_name || '—',
          String(safeNum(r.invoice_count)),
          formatCurrency(safeNum(r.sales), currency),
          formatCurrency(safeNum(r.paid), currency),
          formatCurrency(safeNum(r.unpaid), currency),
        ]),
        foot: [[
          '', 'Total', `${customerSales.length} customer(s)`, String(totalInvoices),
          formatCurrency(totalSales, currency), formatCurrency(totalPaid, currency), formatCurrency(totalUnpaid, currency),
        ]],
        styles: { fontSize: 8.1, cellPadding: 5 },
        columnStyles: {
          0: { cellWidth: 66 },
          1: { cellWidth: 155 },
          2: { cellWidth: 158 },
          3: { cellWidth: 64, halign: 'right' },
          4: { cellWidth: 108, halign: 'right' },
          5: { cellWidth: 108, halign: 'right' },
          6: { cellWidth: 110, halign: 'right', fontStyle: 'bold' },
        },
      });
    }
  } else if (kind === 'products') {
    if (productSales.length === 0) {
      drawNoDataBox(doc, cursorY, 'No product sales were found for the selected period.');
    } else {
      const totalQty = productSales.reduce((s, p) => s + safeNum(p.total_qty), 0);
      const totalRevenue = productSales.reduce((s, p) => s + safeNum(p.revenue), 0);

      cursorY = drawReportSectionTitle(doc, 'Product-wise Sales Breakdown', cursorY);
      renderStyledTable(doc, {
        startY: cursorY,
        head: [['#', 'Product / Print Item', 'Invoices', 'Total Quantity', 'Revenue']],
        body: productSales.map((p, idx) => [
          String(idx + 1),
          p.product_name,
          String(safeNum(p.invoice_count)),
          safeNum(p.total_qty).toLocaleString(),
          formatCurrency(safeNum(p.revenue), currency),
        ]),
        foot: [[
          '', 'Total', `${productSales.length} product(s)`,
          totalQty.toLocaleString(), formatCurrency(totalRevenue, currency),
        ]],
        styles: { fontSize: 8.2, cellPadding: 5 },
        columnStyles: {
          0: { cellWidth: 30, halign: 'center' },
          1: { cellWidth: 225 },
          2: { cellWidth: 68, halign: 'right' },
          3: { cellWidth: 86, halign: 'right' },
          4: { cellWidth: 114, halign: 'right', fontStyle: 'bold' },
        },
      });
    }
  } else if (kind === 'production') {
    if (machineOrders.length === 0 && jobStatusBreakdown.length === 0) {
      drawNoDataBox(doc, cursorY, 'No job orders or machine activity were found for the selected period.');
    } else {
      cursorY = drawReportSectionTitle(doc, 'Machine-wise Job Orders', cursorY);
      if (machineOrders.length === 0) {
        cursorY = drawNoDataBox(doc, cursorY, 'No machine assignments found for this period.');
      } else {
        const totalOrders = machineOrders.reduce((s, m) => s + safeNum(m.order_count), 0);
        const totalActive = machineOrders.reduce((s, m) => s + safeNum(m.active_count), 0);
        const totalQty = machineOrders.reduce((s, m) => s + safeNum(m.total_qty), 0);
        renderStyledTable(doc, {
          startY: cursorY,
          head: [['Machine', 'Total Orders', 'Active Jobs', 'Total Quantity']],
          body: machineOrders.map((m) => [
            m.machine_name,
            String(safeNum(m.order_count)),
            String(safeNum(m.active_count)),
            safeNum(m.total_qty).toLocaleString(),
          ]),
          foot: [['Total', String(totalOrders), String(totalActive), totalQty.toLocaleString()]],
          styles: { fontSize: 8.5, cellPadding: 5.5 },
          columnStyles: {
            0: { cellWidth: 243 },
            1: { cellWidth: 90, halign: 'right' },
            2: { cellWidth: 90, halign: 'right' },
            3: { cellWidth: 100, halign: 'right', fontStyle: 'bold' },
          },
        });
        cursorY = getLastTableY(doc, 260) + 18;
      }

      cursorY = drawReportSectionTitle(doc, 'Job Order Status Summary', cursorY);
      if (jobStatusBreakdown.length === 0) {
        drawNoDataBox(doc, cursorY, 'No job order status records found for this period.');
      } else {
        const totalStatusCount = jobStatusBreakdown.reduce((s, st) => s + safeNum(st.count), 0);
        const totalStatusValue = jobStatusBreakdown.reduce((s, st) => s + safeNum(st.value), 0);
        renderStyledTable(doc, {
          startY: cursorY,
          head: [['Job Order Status', 'Order Count', 'Order Value']],
          body: jobStatusBreakdown.map((st) => [
            st.status,
            String(safeNum(st.count)),
            formatCurrency(safeNum(st.value), currency),
          ]),
          foot: [['Total', String(totalStatusCount), formatCurrency(totalStatusValue, currency)]],
          styles: { fontSize: 8.5, cellPadding: 5.5 },
          columnStyles: {
            0: { cellWidth: 243 },
            1: { cellWidth: 110, halign: 'right' },
            2: { cellWidth: 170, halign: 'right', fontStyle: 'bold' },
          },
        });
      }
    }
  } else if (kind === 'pending') {
    if (pendingInvoices.length === 0) {
      drawNoDataBox(doc, cursorY, 'All invoices are fully settled. No pending payments found.');
    } else {
      const totalAmount = pendingInvoices.reduce((s, i) => s + safeNum(i.total_amount), 0);
      const totalPaid = pendingInvoices.reduce((s, i) => s + safeNum(i.paid_amount), 0);
      const totalBalance = pendingInvoices.reduce((s, i) => s + safeNum(i.balance), 0);
      const uniqueCustomers = new Set(pendingInvoices.map((i) => i.customer_id || i.customer_code)).size;
      const partialCount = pendingInvoices.filter((i) => i.status === 'Partially Paid').length;

      cursorY = drawReportSectionTitle(doc, 'Pending Payments Summary', cursorY);
      renderStyledTable(doc, {
        startY: cursorY,
        head: [['Total Pending Amount', 'Pending Invoices', 'Customers Owing', 'Partially Paid Invoices']],
        body: [[
          formatCurrency(totalBalance, currency),
          String(pendingInvoices.length),
          String(uniqueCustomers),
          String(partialCount),
        ]],
        styles: { fontSize: 8.8, cellPadding: 6, halign: 'center', fontStyle: 'bold' },
        columnStyles: {
          0: { cellWidth: 193, halign: 'center' },
          1: { cellWidth: 192, halign: 'center' },
          2: { cellWidth: 192, halign: 'center' },
          3: { cellWidth: 192, halign: 'center' },
        },
      });
      cursorY = getLastTableY(doc, cursorY + 40) + 16;

      cursorY = drawReportSectionTitle(doc, 'Outstanding Invoices (Unpaid & Partially Paid)', cursorY);
      renderStyledTable(doc, {
        startY: cursorY,
        head: [['Invoice #', 'Invoice Date', 'Customer', 'Phone', 'Total', 'Paid', 'Pending', 'Status', 'Due Date']],
        body: pendingInvoices.map((inv) => [
          inv.invoice_number,
          formatDisplayDate(inv.invoice_date, dateFormat),
          `${inv.customer_name} (${inv.customer_code})`,
          inv.customer_mobile || '—',
          formatCurrency(safeNum(inv.total_amount), currency),
          formatCurrency(safeNum(inv.paid_amount), currency),
          formatCurrency(safeNum(inv.balance), currency),
          inv.is_overdue ? `${inv.status} (Overdue)` : inv.status,
          inv.due_date ? formatDisplayDate(inv.due_date, dateFormat) : '—',
        ]),
        foot: [[
          'Total', `${pendingInvoices.length} inv.`, `${uniqueCustomers} cust.`, '',
          formatCurrency(totalAmount, currency), formatCurrency(totalPaid, currency),
          formatCurrency(totalBalance, currency), '', '',
        ]],
        styles: { fontSize: 7.4, cellPadding: 4.3 },
        columnStyles: {
          0: { cellWidth: 74 },
          1: { cellWidth: 64 },
          2: { cellWidth: 140 },
          3: { cellWidth: 78 },
          4: { cellWidth: 80, halign: 'right' },
          5: { cellWidth: 80, halign: 'right' },
          6: { cellWidth: 83, halign: 'right', fontStyle: 'bold' },
          7: { cellWidth: 104, halign: 'center' },
          8: { cellWidth: 66 },
        },
      });
    }
  } else if (kind === 'expenses') {
    if (expenseByCategory.length === 0 && expensesList.length === 0) {
      drawNoDataBox(doc, cursorY, 'No operating expenses were recorded for the selected period.');
    } else {
      if (expenseByCategory.length > 0) {
        cursorY = drawReportSectionTitle(doc, 'Expenses by Category', cursorY);
        const catVouchers = expenseByCategory.reduce((s, c) => s + safeNum(c.count), 0);
        const catTotal = expenseByCategory.reduce((s, c) => s + safeNum(c.total), 0);
        renderStyledTable(doc, {
          startY: cursorY,
          head: [['Category', 'Vouchers', 'Total Amount']],
          body: expenseByCategory.map((e) => [
            e.category, String(safeNum(e.count)), formatCurrency(safeNum(e.total), currency),
          ]),
          foot: [['Total', String(catVouchers), formatCurrency(catTotal, currency)]],
          styles: { fontSize: 8.2, cellPadding: 5 },
          columnStyles: {
            0: { cellWidth: 429 },
            1: { cellWidth: 120, halign: 'right' },
            2: { cellWidth: 220, halign: 'right', fontStyle: 'bold' },
          },
        });
        cursorY = getLastTableY(doc, 220) + 18;
      }

      cursorY = drawReportSectionTitle(doc, 'Detailed Operating Expenses', cursorY);
      if (expensesList.length === 0) {
        drawNoDataBox(doc, cursorY, 'No expense vouchers found for this period.');
      } else {
        const expTotal = expensesList.reduce((s, e) => s + safeNum(e.amount), 0);
        renderStyledTable(doc, {
          startY: cursorY,
          head: [['Voucher #', 'Date', 'Category', 'Title / Description', 'Vendor', 'Method', 'Amount']],
          body: expensesList.map((e) => [
            e.expense_number,
            formatDisplayDate(e.expense_date, dateFormat),
            e.category,
            e.title,
            e.vendor || '—',
            e.payment_method,
            formatCurrency(safeNum(e.amount), currency),
          ]),
          foot: [['', '', '', `${expensesList.length} voucher(s)`, '', 'Total', formatCurrency(expTotal, currency)]],
          styles: { fontSize: 7.9, cellPadding: 4.8 },
          columnStyles: {
            0: { cellWidth: 84 },
            1: { cellWidth: 74 },
            2: { cellWidth: 104 },
            3: { cellWidth: 203 },
            4: { cellWidth: 118 },
            5: { cellWidth: 84 },
            6: { cellWidth: 102, halign: 'right', fontStyle: 'bold' },
          },
        });
      }
    }
  } else if (kind === 'salaries') {
    if (salaryBreakdown.length === 0) {
      drawNoDataBox(doc, cursorY, 'No salary disbursements were recorded for the selected period.');
    } else {
      const sumBase = salaryBreakdown.reduce((s, r) => s + safeNum(r.base_salary), 0);
      const sumBonus = salaryBreakdown.reduce((s, r) => s + safeNum(r.bonus), 0);
      const sumAdv = salaryBreakdown.reduce((s, r) => s + safeNum(r.advance_amount), 0);
      const sumDed = salaryBreakdown.reduce((s, r) => s + safeNum(r.deductions), 0);
      const sumPaid = salaryBreakdown.reduce((s, r) => s + safeNum(r.paid_amount), 0);
      const sumRem = salaryBreakdown.reduce((s, r) => s + safeNum(r.remaining_salary), 0);

      cursorY = drawReportSectionTitle(doc, 'Employee Salary Disbursement Report', cursorY);
      renderStyledTable(doc, {
        startY: cursorY,
        head: [['Code', 'Employee', 'Designation', 'Month', 'Pay Date', 'Base', 'Bonus', 'Advance', 'Deduct.', 'Paid', 'Remaining', 'Status']],
        body: salaryBreakdown.map((s) => [
          s.employee_code,
          s.full_name,
          s.designation,
          s.month_label,
          formatDisplayDate(s.payment_date, dateFormat),
          formatCurrency(safeNum(s.base_salary), currency),
          formatCurrency(safeNum(s.bonus), currency),
          formatCurrency(safeNum(s.advance_amount), currency),
          formatCurrency(safeNum(s.deductions), currency),
          formatCurrency(safeNum(s.paid_amount), currency),
          formatCurrency(safeNum(s.remaining_salary), currency),
          s.status,
        ]),
        foot: [[
          '', 'Total', `${salaryBreakdown.length} rec.`, '', '',
          formatCurrency(sumBase, currency), formatCurrency(sumBonus, currency),
          formatCurrency(sumAdv, currency), formatCurrency(sumDed, currency),
          formatCurrency(sumPaid, currency), formatCurrency(sumRem, currency), '',
        ]],
        styles: { fontSize: 6.8, cellPadding: 3.8 },
        columnStyles: {
          0: { cellWidth: 46 },
          1: { cellWidth: 84 },
          2: { cellWidth: 74 },
          3: { cellWidth: 52 },
          4: { cellWidth: 52 },
          5: { cellWidth: 66, halign: 'right' },
          6: { cellWidth: 60, halign: 'right' },
          7: { cellWidth: 60, halign: 'right' },
          8: { cellWidth: 62, halign: 'right' },
          9: { cellWidth: 68, halign: 'right', fontStyle: 'bold' },
          10: { cellWidth: 68, halign: 'right' },
          11: { cellWidth: 77, halign: 'center' },
        },
      });
    }
  } else if (kind === 'suppliers') {
    if (supplierPurchases.length === 0 && purchasesList.length === 0) {
      drawNoDataBox(doc, cursorY, 'No supplier purchases were recorded for the selected period.');
    } else {
      if (supplierPurchases.length > 0) {
        cursorY = drawReportSectionTitle(doc, 'Supplier Purchases Summary', cursorY);
        const sumCount = supplierPurchases.reduce((s, r) => s + safeNum(r.purchase_count), 0);
        const sumPurch = supplierPurchases.reduce((s, r) => s + safeNum(r.total_purchased), 0);
        const sumPaid = supplierPurchases.reduce((s, r) => s + safeNum(r.total_paid), 0);
        const sumPend = supplierPurchases.reduce((s, r) => s + safeNum(r.pending), 0);

        renderStyledTable(doc, {
          startY: cursorY,
          head: [['Code', 'Supplier', 'Orders', 'Total Purchased', 'Paid', 'Pending Payable']],
          body: supplierPurchases.map((s) => [
            s.supplier_code,
            s.company_name || s.name,
            String(safeNum(s.purchase_count)),
            formatCurrency(safeNum(s.total_purchased), currency),
            formatCurrency(safeNum(s.total_paid), currency),
            formatCurrency(safeNum(s.pending), currency),
          ]),
          foot: [[
            '', 'Total', String(sumCount),
            formatCurrency(sumPurch, currency), formatCurrency(sumPaid, currency), formatCurrency(sumPend, currency),
          ]],
          styles: { fontSize: 8.1, cellPadding: 5 },
          columnStyles: {
            0: { cellWidth: 82 },
            1: { cellWidth: 255 },
            2: { cellWidth: 76, halign: 'right' },
            3: { cellWidth: 118, halign: 'right' },
            4: { cellWidth: 118, halign: 'right' },
            5: { cellWidth: 120, halign: 'right', fontStyle: 'bold' },
          },
        });
        cursorY = getLastTableY(doc, 220) + 18;
      }

      cursorY = drawReportSectionTitle(doc, 'Purchase Order Log', cursorY);
      if (purchasesList.length === 0) {
        drawNoDataBox(doc, cursorY, 'No purchase orders found for this period.');
      } else {
        const hasCancelled = purchasesList.some((p) => p.status === 'Cancelled');
        const activePurchases = purchasesList.filter((p) => p.status !== 'Cancelled');
        const sumQty = activePurchases.reduce((s, p) => s + safeNum(p.quantity), 0);
        const sumTotal = activePurchases.reduce((s, p) => s + safeNum(p.total_amount), 0);
        const sumPaid = activePurchases.reduce((s, p) => s + safeNum(p.paid_amount), 0);
        const sumRem = activePurchases.reduce((s, p) => s + safeNum(p.remaining_amount), 0);

        renderStyledTable(doc, {
          startY: cursorY,
          head: [['PO #', 'Date', 'Supplier', 'Item', 'Qty', 'Total', 'Paid', 'Remaining', 'Status']],
          body: purchasesList.map((p) => [
            p.purchase_number,
            formatDisplayDate(p.purchase_date, dateFormat),
            p.company_name || p.supplier_name,
            p.item_description,
            safeNum(p.quantity).toLocaleString(),
            formatCurrency(safeNum(p.total_amount), currency),
            formatCurrency(safeNum(p.paid_amount), currency),
            formatCurrency(safeNum(p.remaining_amount), currency),
            p.status,
          ]),
          foot: [[
            '', '', '', hasCancelled ? 'Active Total (excl. Cancelled)' : 'Total', sumQty.toLocaleString(),
            formatCurrency(sumTotal, currency), formatCurrency(sumPaid, currency),
            formatCurrency(sumRem, currency), '',
          ]],
          styles: { fontSize: 7.5, cellPadding: 4.5 },
          columnStyles: {
            0: { cellWidth: 68 },
            1: { cellWidth: 62 },
            2: { cellWidth: 118 },
            3: { cellWidth: 160 },
            4: { cellWidth: 56, halign: 'right' },
            5: { cellWidth: 80, halign: 'right' },
            6: { cellWidth: 80, halign: 'right' },
            7: { cellWidth: 81, halign: 'right', fontStyle: 'bold' },
            8: { cellWidth: 64, halign: 'center' },
          },
        });
      }
    }
  } else if (kind === 'methods') {
    if (paymentMethods.length === 0) {
      drawNoDataBox(doc, cursorY, 'No customer payments were recorded for the selected period.');
    } else {
      const sumCount = paymentMethods.reduce((s, m) => s + safeNum(m.count), 0);
      const sumTotal = paymentMethods.reduce((s, m) => s + safeNum(m.total), 0);

      cursorY = drawReportSectionTitle(doc, 'Collections by Payment Method', cursorY);
      renderStyledTable(doc, {
        startY: cursorY,
        head: [['Payment Method', 'Receipt Count', 'Share %', 'Total Collected']],
        body: paymentMethods.map((m) => [
          m.method,
          String(safeNum(m.count)),
          sumTotal > 0 ? `${((safeNum(m.total) / sumTotal) * 100).toFixed(1)}%` : '0.0%',
          formatCurrency(safeNum(m.total), currency),
        ]),
        foot: [['Total', String(sumCount), sumTotal > 0 ? '100.0%' : '0.0%', formatCurrency(sumTotal, currency)]],
        styles: { fontSize: 8.6, cellPadding: 5.8 },
        columnStyles: {
          0: { cellWidth: 203 },
          1: { cellWidth: 92, halign: 'right' },
          2: { cellWidth: 84, halign: 'right' },
          3: { cellWidth: 144, halign: 'right', fontStyle: 'bold' },
        },
      });
    }
  }

  drawFooter(doc, settings);
  const filename = `US-Printings-${meta.fileSlug}-${data.period.from}-to-${data.period.to}.pdf`;
  return finishPdf(doc, filename, `${meta.title} (${headerBadge})`, mode);
}

export function exportAnalyticsExcel(data: AnalyticsReportData, currency = 'PKR'): void {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      { Metric: 'Period', Value: `${data.period.label} (${data.period.from} to ${data.period.to})` },
      { Metric: `Total Sales (${currency})`, Value: data.summary.total_sales },
      { Metric: `Total Payments Received (${currency})`, Value: data.summary.total_payments },
      { Metric: `Outstanding Receivables (${currency})`, Value: data.summary.outstanding_receivables },
      { Metric: `Operating Expenses (${currency})`, Value: data.summary.total_expenses },
      { Metric: `Supplier Purchases (${currency})`, Value: data.summary.total_purchases },
      { Metric: `Salaries Paid (${currency})`, Value: data.summary.total_salaries },
      { Metric: `Net Profit (${currency})`, Value: data.summary.net_profit },
      { Metric: `Net Cash Flow (${currency})`, Value: data.summary.net_cash_flow },
      { Metric: 'Accounting Note', Value: data.accounting_note },
    ]),
    'Summary'
  );
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data.customer_sales), 'Customer Sales');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data.product_sales), 'Product Sales');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data.machine_orders), 'Machine Orders');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data.job_status_breakdown), 'Job Status');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data.salary_breakdown), 'Salaries');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data.supplier_purchases), 'Supplier Purchases');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data.payment_methods), 'Payment Methods');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data.pending_invoices), 'Pending Invoices');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data.expenses_list), 'Expenses');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(data.purchases_list), 'Purchases');
  XLSX.writeFile(wb, `US-Printings-Analytics-${data.period.preset}.xlsx`);
}

export function exportPendingPaymentsExcel(
  rows: AnalyticsReportData['pending_invoices'],
  currency = 'PKR',
  dateFormat = 'DD MMM YYYY'
): void {
  const safeNum = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  const totalInvoiced = rows.reduce((s, r) => s + safeNum(r.total_amount), 0);
  const totalPaid = rows.reduce((s, r) => s + safeNum(r.paid_amount), 0);
  const totalPending = rows.reduce((s, r) => s + safeNum(r.balance), 0);
  const uniqueCustomers = new Set(rows.map((r) => r.customer_id || r.customer_code)).size;
  const partialCount = rows.filter((r) => r.status === 'Partially Paid').length;
  const overdueCount = rows.filter((r) => r.is_overdue).length;

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet([
      { Metric: `Total Pending Amount (${currency})`, Value: Math.round(totalPending * 100) / 100 },
      { Metric: 'Total Pending Invoices', Value: rows.length },
      { Metric: 'Total Customers with Pending Payments', Value: uniqueCustomers },
      { Metric: 'Total Partially Paid Invoices', Value: partialCount },
      { Metric: 'Total Overdue Invoices', Value: overdueCount },
      { Metric: `Total Invoice Amount (${currency})`, Value: Math.round(totalInvoiced * 100) / 100 },
      { Metric: `Total Paid Amount (${currency})`, Value: Math.round(totalPaid * 100) / 100 },
    ]),
    'Summary'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      rows.map((inv) => ({
        'Invoice Number': inv.invoice_number,
        'Invoice Date': formatDisplayDate(inv.invoice_date, dateFormat),
        'Customer Code': inv.customer_code,
        'Customer Name': inv.customer_name,
        'Customer Phone': inv.customer_mobile || '',
        [`Invoice Total (${currency})`]: safeNum(inv.total_amount),
        [`Paid Amount (${currency})`]: safeNum(inv.paid_amount),
        [`Pending Amount (${currency})`]: safeNum(inv.balance),
        'Payment Status': inv.is_overdue ? `${inv.status} (Overdue)` : inv.status,
        'Due Date': inv.due_date ? formatDisplayDate(inv.due_date, dateFormat) : '',
        'Days Overdue': inv.is_overdue ? inv.days_overdue || 0 : 0,
      }))
    ),
    'Pending Payments'
  );
  XLSX.writeFile(wb, `US-Printings-Pending-Payments-${new Date().toISOString().slice(0, 10)}.xlsx`);
}

export function exportBusinessSummaryPDF(dashboard: DashboardData, settings: Partial<CompanySettings>): void {
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const currency = settings.currency || 'PKR';

  drawBrandHeader(doc, 'Executive Financial Summary', settings);

  const kpiY = drawReportSectionTitle(doc, 'Key Financial Metrics', PDF_CONTENT_START_Y);
  renderStyledTable(doc, {
    startY: kpiY,
    head: [['Financial Metric', 'Amount / Value']],
    body: [
      ['Total Sales (Invoiced)', formatCurrency(dashboard.kpis.total_sales, currency)],
      ['Payments Received', formatCurrency(dashboard.kpis.payments_received, currency)],
      ['Pending Receivables', formatCurrency(dashboard.kpis.pending_receivables, currency)],
      ['Total Expenses', formatCurrency(dashboard.kpis.total_expenses, currency)],
      ['Current Month Purchases', formatCurrency(dashboard.kpis.current_month_purchases ?? 0, currency)],
      ['Current Month Profit', formatCurrency(dashboard.kpis.monthly_profit, currency)],
      ['Active Job Orders', String(dashboard.kpis.active_job_orders)],
      ['Active Customers', String(dashboard.kpis.total_customers)],
    ],
    styles: { fontSize: 8.5, cellPadding: 5.5 },
    columnStyles: {
      0: { cellWidth: 343 },
      1: { cellWidth: 180, halign: 'right', fontStyle: 'bold' },
    },
  });

  const moY = drawReportSectionTitle(doc, 'Monthly Financial Overview', getLastTableY(doc, 280) + 18);
  renderStyledTable(doc, {
    startY: moY,
    head: [['Month', 'Sales', 'Payments', 'Purchases', 'Expenses', 'Net Profit']],
    body: dashboard.monthly_overview.map((m) => [
      m.month,
      formatCurrency(m.sales, currency),
      formatCurrency(m.payments, currency),
      formatCurrency(m.purchases ?? 0, currency),
      formatCurrency(m.expenses, currency),
      formatCurrency(m.profit, currency),
    ]),
    styles: { fontSize: 8.0, cellPadding: 5.0 },
    columnStyles: {
      0: { cellWidth: 103 },
      1: { cellWidth: 84, halign: 'right' },
      2: { cellWidth: 84, halign: 'right' },
      3: { cellWidth: 84, halign: 'right' },
      4: { cellWidth: 84, halign: 'right' },
      5: { cellWidth: 84, halign: 'right', fontStyle: 'bold' },
    },
  });

  drawFooter(doc, settings);
  finishPdf(doc, `US-Printings-Financial-Summary-${new Date().toISOString().slice(0, 10)}.pdf`, 'Executive Financial Summary', 'download');
}

export function exportDailyAttendancePDF(
  date: string,
  rows: AttendanceDailyRow[],
  settings: Partial<CompanySettings>,
  filters?: { department?: string; status?: string },
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const displayDate = formatDisplayDate(date, dateFormat);
  drawBrandHeader(doc, 'Daily Attendance Report', settings, displayDate, displayDate);

  const present = rows.filter((r) => r.status === 'Present').length;
  const absent = rows.filter((r) => r.status === 'Absent').length;
  const halfDay = rows.filter((r) => r.status === 'Half Day').length;
  const leave = rows.filter((r) => r.status === 'Leave').length;
  const holiday = rows.filter((r) => r.status === 'Holiday').length;
  const unmarked = rows.filter((r) => !r.status).length;

  const filterBits = [
    filters?.department && filters.department !== 'all' ? `Dept: ${filters.department}` : '',
    filters?.status && filters.status !== 'all' ? `Status: ${filters.status}` : '',
  ].filter(Boolean);

  const summaryY = drawSummaryBar(
    doc,
    PDF_CONTENT_START_Y,
    filterBits.length ? filterBits.join('  |  ') : `Date: ${displayDate}`,
    `Total: ${rows.length}  |  P: ${present}  |  A: ${absent}  |  HD: ${halfDay}  |  L: ${leave}  |  H: ${holiday}  |  Unmarked: ${unmarked}`
  );

  renderStyledTable(doc, {
    startY: summaryY,
    head: [['Code', 'Employee Name', 'Designation', 'Department', 'Status', 'Check-In', 'Check-Out', 'Hours', 'Late / OT', 'Notes']],
    body: rows.map((r) => [
      r.employee_code,
      `${r.full_name}${Number(r.is_manual_edit) === 1 ? ' [Edited]' : ''}`,
      r.designation,
      r.department,
      r.status ? formatAttendanceStatusLabel(r.status, r.leave_type || undefined) : 'Unmarked',
      formatTime12Hour(r.check_in),
      formatTime12Hour(r.check_out),
      Number(r.work_minutes || 0) > 0 ? formatMinutesDuration(r.work_minutes) : formatWorkDuration(r.check_in, r.check_out),
      [
        Number(r.late_minutes || 0) > 0 ? `Late ${formatMinutesDuration(r.late_minutes)}` : '',
        Number(r.early_departure_minutes || 0) > 0 ? `Early ${formatMinutesDuration(r.early_departure_minutes)}` : '',
        Number(r.overtime_minutes || 0) > 0 ? `OT ${formatMinutesDuration(r.overtime_minutes)}` : '',
      ].filter(Boolean).join(' · ') || '—',
      r.notes || '—',
    ]),
    styles: { fontSize: 7.4, cellPadding: 4.3 },
    columnStyles: {
      0: { cellWidth: 50 },
      1: { cellWidth: 114 },
      2: { cellWidth: 82 },
      3: { cellWidth: 72 },
      4: { cellWidth: 66, halign: 'center' },
      5: { cellWidth: 58, halign: 'center' },
      6: { cellWidth: 58, halign: 'center' },
      7: { cellWidth: 50, halign: 'right' },
      8: { cellWidth: 103 },
      9: { cellWidth: 116 },
    },
  });

  drawFooter(doc, settings);
  return finishPdf(doc, `Attendance-Daily-${date}.pdf`, `Daily Attendance Report (${date})`, mode);
}

export function exportMonthlyAttendancePDF(
  data: AttendanceMonthlyResponse,
  settings: Partial<CompanySettings>,
  departmentFilter?: string,
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  const rangeStr = `${formatDisplayDate(data.from, dateFormat)} to ${formatDisplayDate(data.to, dateFormat)}`;
  drawBrandHeader(doc, 'Monthly Attendance Report', settings, data.month_label, undefined, rangeStr);

  const summaryY = drawSummaryBar(
    doc,
    PDF_CONTENT_START_Y,
    departmentFilter && departmentFilter !== 'all' ? `Department: ${departmentFilter}` : `Period: ${rangeStr}`,
    `Staff: ${data.employees.length}  |  P: ${data.totals.present}  |  A: ${data.totals.absent}  |  HD: ${data.totals.half_day}  |  PL: ${data.totals.paid_leave}  |  UL: ${data.totals.unpaid_leave}  |  H: ${data.totals.holiday}`
  );

  renderStyledTable(doc, {
    startY: summaryY,
    head: [['Code', 'Employee', 'Dept', 'Type', 'P', 'A', 'HD', 'PL', 'UL', 'H', 'Late', 'OT', 'Paid Days', 'Rate %']],
    body: data.employees.map((row) => [
      row.employee.employee_code,
      row.employee.full_name,
      row.employee.department,
      row.employee.salary_type || 'Monthly',
      String(row.summary.presentDays),
      String(row.summary.absentDays),
      String(row.summary.halfDays),
      String(row.summary.paidLeaveDays),
      String(row.summary.unpaidLeaveDays),
      String(row.summary.holidayDays),
      String(row.summary.lateDays || 0),
      formatMinutesDuration(row.summary.totalOvertimeMinutes),
      String(row.summary.effectivePaidDays),
      `${row.summary.attendanceRate.toFixed(1)}%`,
    ]),
    foot: [[
      '', 'TOTAL', `${data.employees.length} staff`, '',
      String(data.totals.present),
      String(data.totals.absent),
      String(data.totals.half_day),
      String(data.totals.paid_leave),
      String(data.totals.unpaid_leave),
      String(data.totals.holiday),
      String(data.totals.late_days || 0),
      formatMinutesDuration(data.totals.overtime_minutes),
      '', '',
    ]],
    styles: { fontSize: 7.4, cellPadding: 4.3 },
    columnStyles: {
      0: { cellWidth: 48 },
      1: { cellWidth: 136 },
      2: { cellWidth: 94 },
      3: { cellWidth: 54 },
      4: { cellWidth: 36, halign: 'right' },
      5: { cellWidth: 36, halign: 'right' },
      6: { cellWidth: 36, halign: 'right' },
      7: { cellWidth: 36, halign: 'right' },
      8: { cellWidth: 36, halign: 'right' },
      9: { cellWidth: 36, halign: 'right' },
      10: { cellWidth: 46, halign: 'right' },
      11: { cellWidth: 56, halign: 'right' },
      12: { cellWidth: 58, halign: 'right', fontStyle: 'bold' },
      13: { cellWidth: 61, halign: 'right', fontStyle: 'bold' },
    },
  });

  drawFooter(doc, settings);
  return finishPdf(doc, `Attendance-Monthly-${data.month}.pdf`, `Monthly Attendance Report — ${data.month_label}`, mode);
}

export function exportEmployeeAttendancePDF(
  employee: Employee,
  monthLabel: string,
  summary: AttendanceMonthSummary,
  records: AttendanceRecord[],
  settings: Partial<CompanySettings>,
  mode: PdfOutputMode = 'download'
): PdfPreviewResult | undefined {
  const doc = createPdfDoc({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const dateFormat = settings.date_format || 'DD MMM YYYY';
  drawBrandHeader(doc, 'Employee Attendance Report', settings, monthLabel, undefined, employee.employee_code);

  const infoEndY = drawInfoPanel(
    doc,
    PDF_CONTENT_START_Y,
    [
      {
        heading: 'Employee',
        title: `${employee.full_name} (${employee.employee_code})`,
        lines: [
          { value: [employee.designation, employee.department].filter(Boolean).join('  |  ') },
          { label: 'Salary Type', value: employee.salary_type || 'Monthly' },
        ],
      },
      {
        heading: 'Attendance Period',
        align: 'right',
        lines: [
          { label: 'Month', value: monthLabel, bold: true, color: PDF_COLORS.text },
          { label: 'Effective Paid Days', value: String(summary.effectivePaidDays) },
          { label: 'Attendance Rate', value: `${summary.attendanceRate.toFixed(1)}%`, bold: true, color: PDF_COLORS.blue },
        ],
      },
    ],
    [1.35, 1]
  );

  renderStyledTable(doc, {
    startY: infoEndY,
    head: [['Present', 'Absent', 'Half Day', 'Paid Leave', 'Unpaid Leave', 'Holiday', 'Paid Days', 'Rate']],
    body: [[
      String(summary.presentDays),
      String(summary.absentDays),
      String(summary.halfDays),
      String(summary.paidLeaveDays),
      String(summary.unpaidLeaveDays),
      String(summary.holidayDays),
      String(summary.effectivePaidDays),
      `${summary.attendanceRate.toFixed(1)}%`,
    ]],
    styles: { fontSize: 8.0, cellPadding: 5, halign: 'center' },
    columnStyles: {
      0: { cellWidth: 65, halign: 'center' },
      1: { cellWidth: 65, halign: 'center' },
      2: { cellWidth: 65, halign: 'center' },
      3: { cellWidth: 65, halign: 'center' },
      4: { cellWidth: 65, halign: 'center' },
      5: { cellWidth: 65, halign: 'center' },
      6: { cellWidth: 66, halign: 'center', fontStyle: 'bold' },
      7: { cellWidth: 67, halign: 'center', fontStyle: 'bold' },
    },
  });

  renderStyledTable(doc, {
    startY: getLastTableY(doc, 190) + 14,
    head: [['Date', 'Status', 'Check-In', 'Check-Out', 'Hours', 'Late / OT', 'Notes']],
    body: records.length === 0
      ? [['—', 'No attendance records found for this month', '—', '—', '—', '—', '—']]
      : records.map((r) => [
          formatDisplayDate(r.attendance_date, dateFormat),
          `${formatAttendanceStatusLabel(r.status, r.leave_type)}${Number(r.is_manual_edit) === 1 ? ' [Edited]' : ''}`,
          formatTime12Hour(r.check_in),
          formatTime12Hour(r.check_out),
          Number(r.work_minutes || 0) > 0 ? formatMinutesDuration(r.work_minutes) : formatWorkDuration(r.check_in, r.check_out),
          [
            Number(r.late_minutes || 0) > 0 ? `Late ${formatMinutesDuration(r.late_minutes)}` : '',
            Number(r.early_departure_minutes || 0) > 0 ? `Early ${formatMinutesDuration(r.early_departure_minutes)}` : '',
            Number(r.overtime_minutes || 0) > 0 ? `OT ${formatMinutesDuration(r.overtime_minutes)}` : '',
          ].filter(Boolean).join(' · ') || '—',
          r.notes || '—',
        ]),
    styles: { fontSize: 7.5, cellPadding: 4.3 },
    columnStyles: {
      0: { cellWidth: 60 },
      1: { cellWidth: 88 },
      2: { cellWidth: 58, halign: 'center' },
      3: { cellWidth: 58, halign: 'center' },
      4: { cellWidth: 50, halign: 'right' },
      5: { cellWidth: 105 },
      6: { cellWidth: 104 },
    },
  });

  drawFooter(doc, settings);
  return finishPdf(
    doc,
    `Attendance-${employee.employee_code}-${summary.monthKey}.pdf`,
    `Attendance Report — ${employee.full_name} (${monthLabel})`,
    mode
  );
}

