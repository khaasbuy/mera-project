// Crisp typographic status indicator paired with a static semantic marker
// Preserves semantic status colors: Paid (Green), Unpaid (Red), Pending (Orange)
const STATUS_STYLE_MAP: Record<string, { text: string; dot: string }> = {
  // Customer & general
  Active: { text: 'text-emerald-700 dark:text-emerald-400', dot: 'bg-emerald-600 dark:bg-emerald-400' },
  Inactive: { text: 'text-slate-500 dark:text-slate-400', dot: 'bg-slate-400 dark:bg-slate-500' },
  Operational: { text: 'text-emerald-700 dark:text-emerald-400', dot: 'bg-emerald-600 dark:bg-emerald-400' },
  Maintenance: { text: 'text-orange-700 dark:text-orange-400', dot: 'bg-orange-500 dark:bg-orange-400' },
  Offline: { text: 'text-rose-700 dark:text-rose-400', dot: 'bg-rose-600 dark:bg-rose-400' },

  // Job Order production statuses
  Pending: { text: 'text-orange-700 dark:text-orange-400', dot: 'bg-orange-500 dark:bg-orange-400' },
  Assigned: { text: 'text-[#1D4ED8] dark:text-blue-400', dot: 'bg-[#1D4ED8] dark:bg-blue-400' },
  'In Production': { text: 'text-blue-800 dark:text-blue-300', dot: 'bg-[#3B82F6] dark:bg-blue-300' },
  'On Hold': { text: 'text-orange-700 dark:text-orange-400', dot: 'bg-orange-600 dark:bg-orange-400' },
  Completed: { text: 'text-emerald-700 dark:text-emerald-400', dot: 'bg-emerald-600 dark:bg-emerald-400' },
  'Ready for Delivery': { text: 'text-emerald-700 dark:text-emerald-400', dot: 'bg-emerald-600 dark:bg-emerald-400' },
  Delivered: { text: 'text-[#1E293B] dark:text-slate-300', dot: 'bg-slate-500 dark:bg-slate-400' },
  Cancelled: { text: 'text-rose-700 dark:text-rose-400', dot: 'bg-rose-600 dark:bg-rose-400' },

  // Legacy aliases
  'In Pre-Press': { text: 'text-[#1D4ED8] dark:text-blue-400', dot: 'bg-[#1D4ED8] dark:bg-blue-400' },
  Printing: { text: 'text-blue-800 dark:text-blue-300', dot: 'bg-[#3B82F6] dark:bg-blue-300' },
  Finishing: { text: 'text-[#1D4ED8] dark:text-blue-400', dot: 'bg-[#3B82F6] dark:bg-blue-400' },
  Ready: { text: 'text-emerald-700 dark:text-emerald-400', dot: 'bg-emerald-600 dark:bg-emerald-400' },

  // Invoices & Payroll
  Paid: { text: 'text-emerald-700 dark:text-emerald-400', dot: 'bg-emerald-600 dark:bg-emerald-400' },
  'Partially Paid': { text: 'text-orange-700 dark:text-orange-400', dot: 'bg-orange-500 dark:bg-orange-400' },
  Partial: { text: 'text-orange-700 dark:text-orange-400', dot: 'bg-orange-500 dark:bg-orange-400' },
  Unpaid: { text: 'text-rose-700 dark:text-rose-400', dot: 'bg-rose-600 dark:bg-rose-400' },
  Void: { text: 'text-slate-500 dark:text-slate-400', dot: 'bg-slate-400 dark:bg-slate-500' },

  // Purchases
  Received: { text: 'text-emerald-700 dark:text-emerald-400', dot: 'bg-emerald-600 dark:bg-emerald-400' },
  Ordered: { text: 'text-[#1D4ED8] dark:text-blue-400', dot: 'bg-[#1D4ED8] dark:bg-blue-400' },

  // Attendance
  Present: { text: 'text-emerald-700 dark:text-emerald-400', dot: 'bg-emerald-600 dark:bg-emerald-400' },
  Absent: { text: 'text-rose-700 dark:text-rose-400', dot: 'bg-rose-600 dark:bg-rose-400' },
  'Half Day': { text: 'text-orange-700 dark:text-orange-400', dot: 'bg-orange-500 dark:bg-orange-400' },
  Leave: { text: 'text-[#1D4ED8] dark:text-blue-400', dot: 'bg-[#1D4ED8] dark:bg-blue-400' },
  'Leave (Paid)': { text: 'text-[#1D4ED8] dark:text-blue-400', dot: 'bg-[#1D4ED8] dark:bg-blue-400' },
  'Leave (Unpaid)': { text: 'text-amber-700 dark:text-amber-400', dot: 'bg-amber-500 dark:bg-amber-400' },
  Holiday: { text: 'text-slate-600 dark:text-slate-300', dot: 'bg-slate-500 dark:bg-slate-400' },
  Unmarked: { text: 'text-slate-400 dark:text-slate-500', dot: 'bg-slate-300 dark:bg-slate-600' },

  // Priority
  Urgent: { text: 'text-rose-700 dark:text-rose-400', dot: 'bg-rose-600 dark:bg-rose-400' },
  High: { text: 'text-orange-700 dark:text-orange-400', dot: 'bg-orange-500 dark:bg-orange-400' },
  Normal: { text: 'text-slate-600 dark:text-slate-400', dot: 'bg-slate-400 dark:bg-slate-500' },
};

export function StatusText({ status }: { status: string }) {
  const style = STATUS_STYLE_MAP[status] || {
    text: 'text-[#1E293B] dark:text-slate-300',
    dot: 'bg-slate-400 dark:bg-slate-500',
  };
  return (
    <span className={`inline-flex items-center gap-1.5 text-[12.5px] font-semibold whitespace-nowrap ${style.text}`}>
      <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full shrink-0 ${style.dot}`} />
      <span>{status}</span>
    </span>
  );
}
