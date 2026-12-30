/**
 * Utilities for generating safe, consistent, customer-based invoice filenames:
 *   CustomerName_Invoice_InvoiceNumber.pdf
 *   CustomerName_Invoice_InvoiceNumber.xlsx
 */

const WINDOWS_RESERVED_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

const sessionDownloadedFilenames = new Set<string>();

/**
 * Cleans an individual filename segment (customer name or invoice number):
 * - Normalizes Unicode
 * - Converts separators (`/`, `\`, `:`) and whitespace to underscores
 * - Strips all remaining invalid filename characters (`< > " | ? *` and control chars)
 * - Collapses consecutive underscores and trims leading/trailing underscores or dots
 * - Enforces a safe maximum length
 */
export function sanitizeFilenameSegment(
  raw: string | number | null | undefined,
  fallback: string,
  maxLength = 80
): string {
  const source = raw == null ? '' : String(raw).normalize('NFKC').trim();
  if (!source) return fallback;

  const cleaned = source
    // Replace path/separator characters with underscore so words remain readable
    .replace(/[/\\:]+/g, '_')
    // Remove remaining characters illegal on Windows/macOS/Linux filesystems and control chars
    .replace(/[<>"|?*\x00-\x1f]/g, '')
    // Convert whitespace sequences to single underscores
    .replace(/\s+/g, '_')
    // Collapse multiple underscores
    .replace(/_+/g, '_')
    // Strip leading/trailing dots, underscores, or whitespace
    .replace(/^[._\s]+|[._\s]+$/g, '');

  if (!cleaned) return fallback;

  const truncated =
    cleaned.length > maxLength
      ? cleaned.slice(0, maxLength).replace(/[._\s]+$/g, '')
      : cleaned;

  return truncated || fallback;
}

/**
 * Generates the extensionless base filename:
 *   CustomerName_Invoice_InvoiceNumber
 *
 * Examples:
 * - ("Muhammad Ahmed", "001")      -> "Muhammad_Ahmed_Invoice_001"
 * - ("Muhammad Ahmed", "INV-0001") -> "Muhammad_Ahmed_Invoice_INV-0001"
 */
export function buildInvoiceBaseFilename(
  customerName: string | null | undefined,
  invoiceNumber: string | number | null | undefined,
  fallbackCustomerName?: string | null
): string {
  const preferredName =
    (customerName && customerName.trim()) ||
    (fallbackCustomerName && fallbackCustomerName.trim()) ||
    'Customer';
  const safeCustomer = sanitizeFilenameSegment(preferredName, 'Customer', 80);
  const safeNumber = sanitizeFilenameSegment(invoiceNumber, '000', 50);

  let base = `${safeCustomer}_Invoice_${safeNumber}`;
  if (WINDOWS_RESERVED_NAMES.has(base.toUpperCase())) {
    base = `File_${base}`;
  }
  return base;
}

export interface InvoiceFilenameSource {
  id?: number | null;
  invoice_number?: string | number | null;
  customer_name?: string | null;
  customer_company?: string | null;
}

/**
 * Generates the full invoice filename with the requested extension (`pdf` or `xlsx`).
 */
export function buildInvoiceFilename(
  invoice: InvoiceFilenameSource,
  extension: 'pdf' | 'xlsx'
): string {
  const ext = extension.replace(/^\.+/, '').toLowerCase();
  const invNumber =
    invoice.invoice_number != null && String(invoice.invoice_number).trim() !== ''
      ? invoice.invoice_number
      : invoice.id != null
        ? String(invoice.id)
        : '000';
  const base = buildInvoiceBaseFilename(invoice.customer_name, invNumber, invoice.customer_company);
  return `${base}.${ext}`;
}

/**
 * Ensures a filename is unique within `usedNames` (case-insensitive) by appending
 * `_2`, `_3`, ... before the file extension when a collision is detected.
 * Mutates `usedNames` by recording the returned filename in lowercase.
 */
export function resolveUniqueFilename(filename: string, usedNames: Set<string>): string {
  const trimmed = filename.trim() || 'Invoice.pdf';
  if (!usedNames.has(trimmed.toLowerCase())) {
    usedNames.add(trimmed.toLowerCase());
    return trimmed;
  }

  const dotIdx = trimmed.lastIndexOf('.');
  const base = dotIdx > 0 ? trimmed.slice(0, dotIdx) : trimmed;
  const ext = dotIdx > 0 ? trimmed.slice(dotIdx) : '';

  let counter = 2;
  while (usedNames.has(`${base}_${counter}${ext}`.toLowerCase())) {
    counter += 1;
  }
  const unique = `${base}_${counter}${ext}`;
  usedNames.add(unique.toLowerCase());
  return unique;
}

/**
 * Reserves a unique invoice filename for the current browser session so repeated
 * downloads in fallback mode never silently reuse the exact same filename.
 */
export function reserveDownloadedInvoiceFilename(filename: string): string {
  return resolveUniqueFilename(filename, sessionDownloadedFilenames);
}

/**
 * Clears the session download registry (intended for unit tests).
 */
export function resetDownloadedInvoiceFilenames(): void {
  sessionDownloadedFilenames.clear();
}
