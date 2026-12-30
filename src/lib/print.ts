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
  LedgerEntry,
  MachineSlip,
  Payment,
  Purchase,
  SalaryPayment,
  Supplier,
  SupplierLedgerEntry,
} from '../types/erp';

export type AnalyticsPrintTab =
  | 'overview'
  | 'customers'
  | 'products'
  | 'production'
  | 'pending'
  | 'expenses'
  | 'salaries'
  | 'suppliers'
  | 'methods';

export type PrintableDocument =
  | {
      kind: 'job-order';
      order: JobOrder;
      items: JobOrderItem[];
      settings: Partial<CompanySettings>;
    }
  | {
      kind: 'job-orders-report';
      orders: JobOrder[];
      settings: Partial<CompanySettings>;
      statusFilter?: string;
      paymentStatusFilter?: string;
      fromDate?: string;
      toDate?: string;
      showFinancials?: boolean;
    }
  | {
      kind: 'delivery-doc';
      order: JobOrder;
      items: JobOrderItem[];
      settings: Partial<CompanySettings>;
    }
  | {
      kind: 'machine-slip';
      slip: MachineSlip;
      settings: Partial<CompanySettings>;
    }
  | {
      kind: 'customers-report';
      customers: Customer[];
      settings: Partial<CompanySettings>;
      typeFilter?: string;
      statusFilter?: string;
      paymentStatusFilter?: string;
      fromDate?: string;
      toDate?: string;
    }
  | {
      kind: 'invoice';
      invoice: Invoice;
      settings: Partial<CompanySettings>;
    }
  | {
      kind: 'invoices-report';
      invoices: Invoice[];
      settings: Partial<CompanySettings>;
      statusFilter?: string;
      fromDate?: string;
      toDate?: string;
    }
  | {
      kind: 'payment-receipt';
      payment: Payment;
      settings: Partial<CompanySettings>;
    }
  | {
      kind: 'payments-report';
      payments: Payment[];
      settings: Partial<CompanySettings>;
      fromDate?: string;
      toDate?: string;
      methodFilter?: string;
    }
  | {
      kind: 'customer-ledger';
      profile: CustomerProfileData;
      settings: Partial<CompanySettings>;
      entries?: LedgerEntry[];
      entryTypeFilter?: string;
      fromDate?: string;
      toDate?: string;
      openingBalance?: number;
      totalDebit?: number;
      totalCredit?: number;
      closingBalance?: number;
    }
  | {
      kind: 'expenses';
      expenses: Expense[];
      settings: Partial<CompanySettings>;
      categoryFilter?: string;
      methodFilter?: string;
      fromDate?: string;
      toDate?: string;
    }
  | {
      kind: 'purchases';
      purchases: Purchase[];
      settings: Partial<CompanySettings>;
      statusFilter?: string;
      fromDate?: string;
      toDate?: string;
    }
  | {
      kind: 'suppliers-report';
      suppliers: Supplier[];
      settings: Partial<CompanySettings>;
      statusFilter?: string;
      fromDate?: string;
      toDate?: string;
    }
  | {
      kind: 'supplier-ledger';
      supplier: Supplier;
      ledger: SupplierLedgerEntry[];
      pendingPayable: number;
      settings: Partial<CompanySettings>;
      entryTypeFilter?: string;
      fromDate?: string;
      toDate?: string;
      openingBalance?: number;
      totalDebit?: number;
      totalCredit?: number;
      closingBalance?: number;
    }
  | {
      kind: 'salaries-report';
      salaries: SalaryPayment[];
      settings: Partial<CompanySettings>;
      statusFilter?: string;
      fromDate?: string;
      toDate?: string;
    }
  | {
      kind: 'salary-slip';
      salary: SalaryPayment;
      settings: Partial<CompanySettings>;
    }
  | {
      kind: 'attendance-daily-report';
      date: string;
      rows: AttendanceDailyRow[];
      settings: Partial<CompanySettings>;
      departmentFilter?: string;
      statusFilter?: string;
    }
  | {
      kind: 'attendance-monthly-report';
      data: AttendanceMonthlyResponse;
      settings: Partial<CompanySettings>;
      departmentFilter?: string;
    }
  | {
      kind: 'attendance-employee-report';
      employee: Employee;
      monthLabel: string;
      summary: AttendanceMonthSummary;
      records: AttendanceRecord[];
      settings: Partial<CompanySettings>;
    }
  | {
      kind: 'analytics-report';
      data: AnalyticsReportData;
      tab: AnalyticsPrintTab;
      settings: Partial<CompanySettings>;
    }
  | {
      kind: 'business-summary';
      dashboard: DashboardData;
      settings: Partial<CompanySettings>;
    };

type PrintListener = (doc: PrintableDocument | null) => void;

let activeDoc: PrintableDocument | null = null;
const listeners = new Set<PrintListener>();

function emit() {
  for (const listener of listeners) {
    listener(activeDoc);
  }
}

export function getActivePrintDocument(): PrintableDocument | null {
  return activeDoc;
}

export function subscribePrintDocument(listener: PrintListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Queues a clean, formatted business document into the dedicated `#erp-print-root`
 * container and opens the native browser/OS print dialog via `window.print()`.
 * Never downloads a PDF file and never hardcodes a printer name or paper size.
 */
export function printDocument(doc: PrintableDocument): void {
  activeDoc = doc;
  emit();
}

export function clearPrintDocument(): void {
  activeDoc = null;
  if (typeof document !== 'undefined') {
    document.documentElement.removeAttribute('data-printing');
    document.documentElement.removeAttribute('data-print-kind');
  }
  emit();
}
