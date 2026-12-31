import type { Purchase, PurchaseItem } from '../types/erp';

export const PURCHASE_UNIT_SUGGESTIONS = [
  'pcs',
  'ream',
  'box',
  'pack',
  'kg',
  'roll',
  'liter',
  'sheet',
  'set',
  'bundle',
  'bottle',
  'carton',
] as const;

export interface PurchaseItemInput {
  product_id?: number | null;
  supplier_catalog_id?: number | null;
  item_name: string;
  quantity: number;
  unit?: string;
  unit_cost: number;
}

export interface PurchaseTotals {
  subtotal: number;
  additionalCharges: number;
  discountAmount: number;
  grandTotal: number;
  totalQuantity: number;
}

export function roundMoney(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
}

export function calculatePurchaseItemTotal(quantity: number, unitCost: number): number {
  const safeQty = Number.isFinite(Number(quantity)) ? Math.max(0, Number(quantity)) : 0;
  const safeCost = Number.isFinite(Number(unitCost)) ? Math.max(0, Number(unitCost)) : 0;
  return roundMoney(safeQty * safeCost);
}

export function normalizePurchaseItemInputs(items: PurchaseItemInput[]): PurchaseItem[] {
  return items.map((item) => {
    const quantity = Number.isFinite(Number(item.quantity)) ? Math.max(0, Number(item.quantity)) : 0;
    const unit_cost = Number.isFinite(Number(item.unit_cost)) ? Math.max(0, Number(item.unit_cost)) : 0;
    const unit = String(item.unit || '').trim() || 'pcs';
    const normalized: PurchaseItem = {
      item_name: String(item.item_name || '').trim(),
      quantity,
      unit,
      unit_cost,
      line_total: calculatePurchaseItemTotal(quantity, unit_cost),
    };
    if (item.product_id !== undefined && item.product_id !== null) {
      normalized.product_id = Number(item.product_id);
    }
    if (item.supplier_catalog_id !== undefined && item.supplier_catalog_id !== null) {
      normalized.supplier_catalog_id = Number(item.supplier_catalog_id);
    }
    return normalized;
  });
}

export function calculatePurchasePaymentSummary(
  grandTotal: number,
  initialPayment = 0,
  additionalPayments: Array<{ amount: number }> = []
): {
  grandTotal: number;
  initialPaid: number;
  additionalPaid: number;
  totalPaid: number;
  remainingBalance: number;
} {
  const safeGrand = Number.isFinite(Number(grandTotal)) ? roundMoney(Math.max(0, Number(grandTotal))) : 0;
  const safeInitial = Number.isFinite(Number(initialPayment)) ? roundMoney(Math.max(0, Number(initialPayment))) : 0;
  const additionalPaid = roundMoney(
    additionalPayments.reduce((sum, p) => {
      const amt = Number(p.amount);
      return sum + (Number.isFinite(amt) && amt > 0 ? amt : 0);
    }, 0)
  );
  const totalPaid = roundMoney(safeInitial + additionalPaid);
  const remainingBalance = Math.max(0, roundMoney(safeGrand - totalPaid));
  return {
    grandTotal: safeGrand,
    initialPaid: safeInitial,
    additionalPaid,
    totalPaid,
    remainingBalance,
  };
}

export function calculatePurchaseTotals(
  items: Array<{ quantity: number; unit_cost: number }>,
  additionalCharges = 0,
  discountAmount = 0
): PurchaseTotals {
  const subtotal = roundMoney(
    items.reduce((sum, item) => sum + calculatePurchaseItemTotal(item.quantity, item.unit_cost), 0)
  );
  const totalQuantity = roundMoney(
    items.reduce((sum, item) => {
      const q = Number(item.quantity);
      return sum + (Number.isFinite(q) && q > 0 ? q : 0);
    }, 0)
  );
  const safeCharges = Number.isFinite(Number(additionalCharges))
    ? roundMoney(Math.max(0, Number(additionalCharges)))
    : 0;
  const safeDiscount = Number.isFinite(Number(discountAmount))
    ? roundMoney(Math.max(0, Number(discountAmount)))
    : 0;
  const grandTotal = Math.max(0, roundMoney(subtotal + safeCharges - safeDiscount));

  return {
    subtotal,
    additionalCharges: safeCharges,
    discountAmount: safeDiscount,
    grandTotal,
    totalQuantity,
  };
}

export function summarizePurchaseItems(
  items: Array<{ item_name: string }>,
  maxLength = 190
): string {
  const names = items.map((i) => String(i.item_name || '').trim()).filter(Boolean);
  if (names.length === 0) return 'Purchase Items';
  const joined = names.join(', ');
  if (joined.length <= maxLength) return joined;

  const shown: string[] = [];
  for (let i = 0; i < names.length; i += 1) {
    const remaining = names.length - (shown.length + 1);
    const suffix = remaining > 0 ? ` (+${remaining} more)` : '';
    const candidate = [...shown, names[i]].join(', ') + suffix;
    if (shown.length > 0 && candidate.length > maxLength) {
      return `${shown.join(', ')} (+${names.length - shown.length} more)`;
    }
    shown.push(names[i]);
  }
  return joined.slice(0, maxLength).trim();
}

export function normalizePurchaseItems(
  purchase: Pick<Purchase, 'item_description' | 'quantity' | 'unit_cost' | 'total_amount' | 'subtotal' | 'items'>
): PurchaseItem[] {
  if (Array.isArray(purchase.items) && purchase.items.length > 0) {
    return purchase.items.map((item) => {
      const quantity = Number(item.quantity ?? 0);
      const unit_cost = Number(item.unit_cost ?? 0);
      const hasLineTotal = item.line_total !== undefined && Number.isFinite(Number(item.line_total));
      return {
        ...item,
        item_name: String(item.item_name || '').trim() || purchase.item_description,
        quantity,
        unit: String(item.unit || '').trim() || 'pcs',
        unit_cost,
        line_total: hasLineTotal ? roundMoney(Number(item.line_total)) : calculatePurchaseItemTotal(quantity, unit_cost),
      };
    });
  }

  const quantity = Number(purchase.quantity ?? 1);
  const unit_cost = Number(purchase.unit_cost ?? 0);
  const computedTotal = calculatePurchaseItemTotal(quantity, unit_cost);
  const fallbackTotal =
    computedTotal > 0
      ? computedTotal
      : roundMoney(Number(purchase.subtotal && purchase.subtotal > 0 ? purchase.subtotal : purchase.total_amount ?? 0));

  return [
    {
      item_name: String(purchase.item_description || '').trim() || 'Purchase Item',
      quantity,
      unit: 'pcs',
      unit_cost,
      line_total: fallbackTotal,
    },
  ];
}
