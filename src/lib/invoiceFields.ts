export interface InvoiceSpecField {
  label: string;
  value: string;
  source?: 'job_order' | 'custom';
}

const EXCLUDED_ITEM_KEYS = new Set([
  'id',
  'job_order_id',
  'invoice_id',
  'product_id',
  'machine_id',
  'customer_id',
  'product_name',
  'quantity',
  'unit',
  'unit_rate',
  'unit_price',
  'line_total',
  'subtotal',
  'tax_amount',
  'discount_amount',
  'total_amount',
  'advance_received',
  'paid_amount',
  'total_paid',
  'remaining_balance',
  'order_number',
  'invoice_number',
  'order_date',
  'due_date',
  'invoice_date',
  'status',
  'priority',
  'payment_status',
  'financials_restricted',
  'assigned_operator',
  'notes',
  'slip_count',
  'items',
  'payments',
  'extra_fields',
  'extra_fields_json',
  'spec_fields',
  'spec_fields_json',
  'created_at',
  'updated_at',
  'custom_width',
  'custom_height',
  'description',
]);

// Also exclude keys on the parent job_orders header that duplicate item columns or are internal/financial
const EXCLUDED_ORDER_EXTRA_KEYS = new Set([
  ...EXCLUDED_ITEM_KEYS,
  'colour', // mapped only if item has no printing_colours
]);

const ACRONYMS = new Set([
  'gsm',
  'uv',
  'cmyk',
  'rgb',
  'pvc',
  'id',
  'sku',
  'po',
  'ntn',
  'dpi',
  'ppi',
  'pdf',
  'qr',
  'led',
  'pet',
  'bopp',
  'hd',
]);

// Optional display-order hint only — NEVER used as a whitelist.
// Any unknown or future Job Order column/custom field is always imported automatically.
const PREFERRED_ORDER: Record<string, number> = {
  'product category': 10,
  dimensions: 20,
  'product size': 22,
  size: 24,
  'paper type': 30,
  gsm: 40,
  'paper size': 50,
  'material details': 55,
  'printing colours': 60,
  'printing color': 60,
  colour: 60,
  color: 60,
  'printing sides': 70,
  finishing: 80,
  machine: 90,
  'machine name': 90,
  'special instructions': 100,
};

function isExcludedKey(key: string, excludeSet: Set<string>): boolean {
  const k = key.trim().toLowerCase();
  if (!k) return true;
  if (excludeSet.has(k)) return true;
  if (k.startsWith('customer_')) return true;
  if (k.endsWith('_id') || k.endsWith('_json')) return true;
  if (k.startsWith('is_') || k.startsWith('_')) return true;
  return false;
}

export function humanizeFieldKey(key: string): string {
  const normalized = key.trim();
  if (!normalized) return '';
  if (normalized.toLowerCase() === 'machine_name') return 'Machine';
  return normalized
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((word) => {
      const lower = word.toLowerCase();
      if (ACRONYMS.has(lower)) return lower.toUpperCase();
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

function stringifyFieldValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    return String(value);
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) {
    return value
      .map((entry) => stringifyFieldValue(entry))
      .filter(Boolean)
      .join(', ');
  }
  if (typeof value === 'object') {
    // Handle nested key/value records safely without returning "[object Object]"
    const entries = Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => {
        const sv = stringifyFieldValue(v);
        return sv ? `${humanizeFieldKey(k)}: ${sv}` : '';
      })
      .filter(Boolean);
    return entries.join(', ');
  }
  return '';
}

function parseExtraFieldsArray(raw: unknown): InvoiceSpecField[] {
  let list: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      list = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const out: InvoiceSpecField[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const label = stringifyFieldValue(obj.label ?? obj.name ?? obj.key);
    const value = stringifyFieldValue(obj.value);
    if (!label || !value) continue;
    out.push({ label, value, source: 'job_order' });
  }
  return out;
}

/**
 * Safely parses stored Invoice spec_fields_json or an in-memory spec_fields array.
 * Preserves exact user-defined field names, values, order, and source tags.
 */
export function parseInvoiceSpecFields(raw: unknown): InvoiceSpecField[] {
  let list: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      list = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const out: InvoiceSpecField[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const label = String(obj.label ?? '').trim();
    const value = String(obj.value ?? '').trim();
    if (!label && !value) continue;
    const source: 'job_order' | 'custom' = obj.source === 'custom' ? 'custom' : 'job_order';
    out.push({ label, value, source });
  }
  return out;
}

/**
 * Dynamically extracts ALL non-empty specification, material, dimension, printing,
 * finishing, custom, and any future columns from a Job Order item (plus any extra
 * non-excluded fields on the parent Job Order header).
 *
 * No fixed field whitelist is used — any new field added to Job Orders in the future
 * is automatically discovered and imported into newly generated Invoices.
 */
export function extractDynamicJobOrderItemFields(
  item: Record<string, unknown>,
  order?: Record<string, unknown> | null
): InvoiceSpecField[] {
  const fields: InvoiceSpecField[] = [];
  const seenLabels = new Set<string>();

  const pushUnique = (label: string, value: string, source: 'job_order' | 'custom' = 'job_order') => {
    const cleanLabel = label.trim();
    const cleanValue = value.trim();
    if (!cleanLabel || !cleanValue) return;
    const key = cleanLabel.toLowerCase();
    if (seenLabels.has(key)) return;
    seenLabels.add(key);
    fields.push({ label: cleanLabel, value: cleanValue, source });
  };

  // 1. Combine custom_width + custom_height cleanly when present
  const rawW = stringifyFieldValue(item.custom_width ?? (order ? order.custom_width : ''));
  const rawH = stringifyFieldValue(item.custom_height ?? (order ? order.custom_height : ''));
  if (rawW && rawH) {
    pushUnique('Dimensions', `${rawW} × ${rawH}`);
  } else if (rawW) {
    pushUnique('Width', rawW);
  } else if (rawH) {
    pushUnique('Height', rawH);
  }

  // 2. Dynamically iterate EVERY key on the job order item object
  const dynamicEntries: InvoiceSpecField[] = [];
  for (const [rawKey, rawVal] of Object.entries(item)) {
    if (isExcludedKey(rawKey, EXCLUDED_ITEM_KEYS)) continue;
    const val = stringifyFieldValue(rawVal);
    if (!val) continue;
    const label = humanizeFieldKey(rawKey);
    if (!label) continue;
    dynamicEntries.push({ label, value: val, source: 'job_order' });
  }

  // Sort known labels into a natural order while preserving ALL unknown/future keys right after
  dynamicEntries.sort((a, b) => {
    const rankA = PREFERRED_ORDER[a.label.toLowerCase()] ?? 500;
    const rankB = PREFERRED_ORDER[b.label.toLowerCase()] ?? 500;
    if (rankA !== rankB) return rankA - rankB;
    return a.label.localeCompare(b.label);
  });

  for (const entry of dynamicEntries) {
    pushUnique(entry.label, entry.value, 'job_order');
  }

  // 3. Include ALL custom/extra fields attached to the item (in their saved order)
  const itemExtras =
    item.extra_fields !== undefined
      ? parseExtraFieldsArray(item.extra_fields)
      : parseExtraFieldsArray(item.extra_fields_json);
  for (const extra of itemExtras) {
    pushUnique(extra.label, extra.value, 'job_order');
  }

  // 4. Fallback/future discovery from parent job_orders record (never duplicates item values)
  if (order) {
    // Handle order-level colour only if item didn't already carry Printing Colours
    const itemHasColour = seenLabels.has('printing colours') || seenLabels.has('colour') || seenLabels.has('color');
    if (!itemHasColour) {
      const orderColour = stringifyFieldValue(order.colour);
      if (orderColour) pushUnique('Printing Colours', orderColour, 'job_order');
    }

    const orderDynamic: InvoiceSpecField[] = [];
    for (const [rawKey, rawVal] of Object.entries(order)) {
      if (isExcludedKey(rawKey, EXCLUDED_ORDER_EXTRA_KEYS)) continue;
      const val = stringifyFieldValue(rawVal);
      if (!val) continue;
      const label = humanizeFieldKey(rawKey);
      if (!label || seenLabels.has(label.toLowerCase())) continue;
      orderDynamic.push({ label, value: val, source: 'job_order' });
    }
    orderDynamic.sort((a, b) => {
      const rankA = PREFERRED_ORDER[a.label.toLowerCase()] ?? 600;
      const rankB = PREFERRED_ORDER[b.label.toLowerCase()] ?? 600;
      if (rankA !== rankB) return rankA - rankB;
      return a.label.localeCompare(b.label);
    });
    for (const entry of orderDynamic) {
      pushUnique(entry.label, entry.value, 'job_order');
    }

    const orderExtras =
      order.extra_fields !== undefined
        ? parseExtraFieldsArray(order.extra_fields)
        : parseExtraFieldsArray(order.extra_fields_json);
    for (const extra of orderExtras) {
      pushUnique(extra.label, extra.value, 'job_order');
    }
  }

  return fields;
}

/**
 * Formats structured spec fields into a compact human-readable description string
 * for backward-compatible storage in invoice_items.description, search, and plain exports.
 */
export function formatSpecFieldsDescription(fields: InvoiceSpecField[], fallbackText = ''): string {
  const valid = fields
    .map((f) => ({ label: f.label.trim(), value: f.value.trim() }))
    .filter((f) => f.label && f.value);
  if (valid.length === 0) return fallbackText.trim();
  return valid.map((f) => `${f.label}: ${f.value}`).join(' | ');
}

/**
 * Formats structured spec fields as clean multi-line "Label: Value" text
 * ideal for PDF table wrapping and print display.
 */
export function formatSpecFieldsLines(fields: InvoiceSpecField[], fallbackText = ''): string {
  const valid = fields
    .map((f) => ({ label: f.label.trim(), value: f.value.trim() }))
    .filter((f) => f.label && f.value);
  if (valid.length === 0) return fallbackText.trim();
  return valid.map((f) => `${f.label}: ${f.value}`).join('\n');
}

/**
 * Resolves the authoritative spec fields for an Invoice item.
 * Never duplicates fields and preserves legacy plain-text invoices untouched.
 */
export function resolveInvoiceItemSpecFields(item: {
  spec_fields?: InvoiceSpecField[];
  spec_fields_json?: string;
}): InvoiceSpecField[] {
  if (Array.isArray(item.spec_fields) && item.spec_fields.length > 0) {
    return item.spec_fields
      .map((f) => ({
        label: String(f.label ?? '').trim(),
        value: String(f.value ?? '').trim(),
        source: (f.source === 'custom' ? 'custom' : 'job_order') as 'job_order' | 'custom',
      }))
      .filter((f) => f.label && f.value);
  }
  if (item.spec_fields_json) {
    return parseInvoiceSpecFields(item.spec_fields_json).filter((f) => f.label && f.value);
  }
  return [];
}
