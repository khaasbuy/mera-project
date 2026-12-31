import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, CheckCircle2, Clock, Copy, Edit3, Network, Plus, RotateCcw, Save, Trash2, Users } from 'lucide-react';
import { OfficialLogo } from './BrandMark';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { Dialog } from './ui/Dialog';
import { FullPageForm } from './ui/FullPageForm';
import { SearchableSelect } from './ui/SearchableSelect';
import { StatusText } from './ui/StatusText';
import { TimePicker12Hour } from './ui/TimePicker12Hour';
import { apiFetch } from '../lib/api';
import {
  extractAttendanceSettings,
  formatMinutesDuration,
  formatTime12Hour,
  parseTimeToMinutes,
  resolveEmployeeDutySchedule,
  type AttendanceSettingsConfig,
} from '../lib/attendanceMath';
import { formatCurrency } from '../lib/erpMath';
import { UI_THEME_OPTIONS, type UiThemeMode } from '../lib/uiTheme';
import type { CompanySettings, DocumentSequence, Employee, LanInfo, MasterDataKey, MasterDataRecord, PaymentMethodConfig, SystemHealth } from '../types/erp';

const MASTER_TABS: Array<{ key: MasterDataKey; label: string; singular: string; hint: string }> = [
  { key: 'machine_categories', label: 'Machine Categories', singular: 'Machine Category', hint: 'Press & finishing machine classifications' },
  { key: 'machines', label: 'Machines', singular: 'Machine', hint: 'Offset presses, digital printers, cutters, and laminators' },
  { key: 'product_categories', label: 'Product Categories', singular: 'Product Category', hint: 'Commercial print product groupings' },
  { key: 'products', label: 'Products', singular: 'Product', hint: 'Standard print SKUs with default base rates' },
  { key: 'supplier_categories', label: 'Supplier Categories', singular: 'Supplier Category', hint: 'Categories shared with Suppliers & Supplier Products' },
  { key: 'supplier_products', label: 'Supplier Products', singular: 'Supplier Product', hint: 'Raw materials & products purchased from suppliers (shared with Suppliers & Purchases)' },
  { key: 'paper_types', label: 'Paper Types', singular: 'Paper Type', hint: 'Art paper, bleach board, kraft, offset, and sticker stocks' },
  { key: 'gsm_options', label: 'GSM Options', singular: 'GSM Option', hint: 'Configurable paper weight options' },
  { key: 'paper_sizes', label: 'Paper Sizes', singular: 'Paper Size', hint: 'Sheet sizes and standard print dimensions' },
  { key: 'printing_colours', label: 'Printing Colours', singular: 'Printing Colour', hint: 'CMYK, Pantone spot, and ink configurations' },
  { key: 'finishing_options', label: 'Finishing Options', singular: 'Finishing Option', hint: 'Lamination, UV, die-cutting, foil, and binding' },
  { key: 'units', label: 'Units', singular: 'Unit', hint: 'Central measurement units shared across Purchases and Job Orders' },
];

interface SettingsViewProps {
  settings: CompanySettings;
  uiMode?: UiThemeMode;
  onChangeUiMode?: (mode: UiThemeMode) => void;
  initialTab?: 'company' | 'documents' | 'attendance' | 'database' | 'master-data';
  initialMasterKey?: MasterDataKey;
  onSettingsSaved: (updated: CompanySettings) => void;
  onToast: (message: string, tone?: 'success' | 'error') => void;
}

export function SettingsView({
  settings,
  uiMode = 'executive',
  onChangeUiMode,
  initialTab = 'company',
  initialMasterKey = 'machine_categories',
  onSettingsSaved,
  onToast,
}: SettingsViewProps) {
  const [section, setSection] = useState<'company' | 'documents' | 'attendance' | 'database' | 'master-data'>(initialTab);
  const [form, setForm] = useState<CompanySettings>(settings);
  const [saving, setSaving] = useState(false);
  const [sysInfo, setSysInfo] = useState<SystemHealth | null>(null);

  const [masterKey, setMasterKey] = useState<MasterDataKey>(initialMasterKey);
  const [masterItems, setMasterItems] = useState<MasterDataRecord[]>([]);
  const [machineCats, setMachineCats] = useState<MasterDataRecord[]>([]);
  const [productCats, setProductCats] = useState<MasterDataRecord[]>([]);
  const [supplierCats, setSupplierCats] = useState<MasterDataRecord[]>([]);
  const [unitsList, setUnitsList] = useState<MasterDataRecord[]>([]);
  const [loadingMaster, setLoadingMaster] = useState(false);

  const [addOpen, setAddOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<MasterDataRecord | null>(null);
  const [itemForm, setItemForm] = useState({
    name: '',
    code: '',
    description: '',
    category_id: '',
    model: '',
    capacity: '',
    status: 'Operational',
    assigned_operator: '',
    notes: '',
    unit: 'pcs',
    base_rate: '0',
    default_paper_type: '',
    default_gsm: '',
    default_paper_size: '',
    default_colour: '',
    default_finishing: '',
    default_printing_sides: 'Double Side',
    gsm_value: '128',
    dimensions: '',
    is_active: '1',
  });
  const [itemError, setItemError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<MasterDataRecord | null>(null);
  const [deletingItem, setDeletingItem] = useState(false);
  const [deleteWarning, setDeleteWarning] = useState<{ title: string; message: string; item?: MasterDataRecord } | null>(null);
  const [deactivatingItem, setDeactivatingItem] = useState(false);

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  useEffect(() => {
    setSection(initialTab);
  }, [initialTab]);

  useEffect(() => {
    setMasterKey(initialMasterKey);
  }, [initialMasterKey]);

  useEffect(() => {
    if (section === 'database') {
      apiFetch<SystemHealth>('/api/system/info').then(setSysInfo).catch(() => {});
    }
  }, [section]);

  async function loadMaster(key: MasterDataKey) {
    setLoadingMaster(true);
    try {
      const res = await apiFetch<{ items: MasterDataRecord[] }>(`/api/master-data/${key}`);
      setMasterItems(res.items);
      if (key === 'machines') {
        const cats = await apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/machine_categories');
        setMachineCats(cats.items);
      }
      if (key === 'products') {
        const [cats, uRes] = await Promise.all([
          apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/product_categories'),
          apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/units'),
        ]);
        setProductCats(cats.items);
        setUnitsList(uRes.items);
      }
      if (key === 'supplier_products') {
        const [cats, uRes] = await Promise.all([
          apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/supplier_categories'),
          apiFetch<{ items: MasterDataRecord[] }>('/api/master-data/units'),
        ]);
        setSupplierCats(cats.items);
        setUnitsList(uRes.items);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load master data', 'error');
    } finally {
      setLoadingMaster(false);
    }
  }

  useEffect(() => {
    if (section === 'master-data') {
      void loadMaster(masterKey);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, masterKey]);

  async function handleSaveSettings(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiFetch<{ settings: CompanySettings }>('/api/settings', {
        method: 'PUT',
        body: JSON.stringify(form),
      });
      onSettingsSaved(res.settings);
      onToast('Settings saved successfully.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save settings', 'error');
    } finally {
      setSaving(false);
    }
  }

  function resetItemForm() {
    setItemForm({
      name: '',
      code: '',
      description: '',
      category_id: '',
      model: '',
      capacity: '',
      status: 'Operational',
      assigned_operator: '',
      notes: '',
      unit: 'Pcs',
      base_rate: '0',
      default_paper_type: '',
      default_gsm: '',
      default_paper_size: '',
      default_colour: '',
      default_finishing: '',
      default_printing_sides: 'Double Side',
      gsm_value: '128',
      dimensions: '',
      is_active: '1',
    });
  }

  function openAddMasterItem() {
    setEditingItem(null);
    setItemError('');
    resetItemForm();
    setAddOpen(true);
  }

  function openEditMasterItem(it: MasterDataRecord) {
    setEditingItem(it);
    setItemError('');
    setItemForm({
      name: it.name || '',
      code: it.code || '',
      description: it.description || '',
      category_id: it.category_id ? String(it.category_id) : '',
      model: it.model || '',
      capacity: it.capacity || '',
      status: it.status || 'Operational',
      assigned_operator: it.assigned_operator || '',
      notes: it.notes || '',
      unit: it.unit || 'pcs',
      base_rate: String(it.base_rate ?? 0),
      default_paper_type: it.default_paper_type || '',
      default_gsm: it.default_gsm || '',
      default_paper_size: it.default_paper_size || '',
      default_colour: it.default_colour || '',
      default_finishing: it.default_finishing || '',
      default_printing_sides: it.default_printing_sides || 'Double Side',
      gsm_value: String(it.gsm_value ?? 128),
      dimensions: it.dimensions || '',
      is_active: String(it.is_active ?? 1),
    });
    setAddOpen(true);
  }

  async function handleSaveMasterItem(e: FormEvent) {
    e.preventDefault();
    setItemError('');
    try {
      const payload: Record<string, unknown> = {
        name: itemForm.name.trim(),
        description: itemForm.description.trim(),
        is_active: Number(itemForm.is_active),
      };
      if (masterKey === 'machines') {
        payload.code = itemForm.code.trim();
        payload.category_id = itemForm.category_id ? Number(itemForm.category_id) : null;
        payload.model = itemForm.model.trim();
        payload.capacity = itemForm.capacity.trim();
        payload.status = itemForm.status;
        payload.assigned_operator = itemForm.assigned_operator.trim();
        payload.notes = itemForm.notes.trim();
      } else if (masterKey === 'products') {
        payload.code = itemForm.code.trim();
        payload.category_id = itemForm.category_id ? Number(itemForm.category_id) : null;
        payload.unit = itemForm.unit.trim() || 'pcs';
        payload.base_rate = Number(itemForm.base_rate) || 0;
        payload.default_paper_type = itemForm.default_paper_type.trim();
        payload.default_gsm = itemForm.default_gsm.trim();
        payload.default_paper_size = itemForm.default_paper_size.trim();
        payload.default_colour = itemForm.default_colour.trim();
        payload.default_finishing = itemForm.default_finishing.trim();
        payload.default_printing_sides = itemForm.default_printing_sides.trim();
      } else if (masterKey === 'supplier_products') {
        payload.code = itemForm.code.trim();
        payload.category_id = itemForm.category_id ? Number(itemForm.category_id) : null;
        payload.unit = itemForm.unit.trim() || 'Pcs';
        payload.base_rate = Number(itemForm.base_rate) || 0;
      } else if (masterKey === 'gsm_options') {
        payload.gsm_value = Number(itemForm.gsm_value) || 100;
      } else if (masterKey === 'paper_sizes') {
        payload.dimensions = itemForm.dimensions.trim();
      } else if (masterKey === 'finishing_options') {
        payload.base_rate = Number(itemForm.base_rate) || 0;
      }

      if (editingItem) {
        await apiFetch(`/api/master-data/${masterKey}/${editingItem.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        onToast(`${activeMeta.singular} updated.`, 'success');
      } else {
        await apiFetch(`/api/master-data/${masterKey}`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onToast('Master data entry added.', 'success');
      }
      setAddOpen(false);
      setEditingItem(null);
      resetItemForm();
      await loadMaster(masterKey);
    } catch (err) {
      setItemError(err instanceof Error ? err.message : 'Unable to save entry.');
    }
  }

  async function handleConfirmDeleteMasterItem() {
    if (!deleteTarget) return;
    setDeletingItem(true);
    try {
      await apiFetch(`/api/master-data/${masterKey}/${deleteTarget.id}`, { method: 'DELETE' });
      onToast(`${activeMeta.singular} "${deleteTarget.name}" removed.`, 'success');
      setDeleteTarget(null);
      await loadMaster(masterKey);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Cannot delete entry because it is referenced by existing records.';
      const target = deleteTarget;
      setDeleteTarget(null);
      setDeleteWarning({
        title: `Cannot Delete ${activeMeta.singular}`,
        message: msg,
        item: masterKey === 'units' && target.is_active !== 0 ? target : undefined,
      });
    } finally {
      setDeletingItem(false);
    }
  }

  async function handleDeactivateWarnedItem() {
    if (!deleteWarning?.item) return;
    setDeactivatingItem(true);
    try {
      const target = deleteWarning.item;
      await apiFetch(`/api/master-data/${masterKey}/${target.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: target.name,
          description: target.description || '',
          is_active: 0,
        }),
      });
      onToast(`${activeMeta.singular} "${target.name}" marked as Inactive.`, 'success');
      setDeleteWarning(null);
      await loadMaster(masterKey);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to deactivate entry.', 'error');
    } finally {
      setDeactivatingItem(false);
    }
  }

  const activeMeta = MASTER_TABS.find((t) => t.key === masterKey)!;

  return (
    <div className="space-y-5 max-w-[1440px] mx-auto">
      <div className={addOpen ? 'hidden' : 'space-y-5'}>
      <div>
        <h2 className="text-[22px] font-bold text-[#1E293B] tracking-tight">Settings &amp; Master Data</h2>
        <p className="text-[13.5px] text-slate-500 mt-0.5">
          Configure company branding, document prefixes, currency, printing press parameters, and database preferences.
        </p>
      </div>

      {/* Primary Section Tabs */}
      <div className="flex items-center gap-1 border-b border-slate-200 overflow-x-auto">
        {([
          { id: 'company', label: 'Company & Branding' },
          { id: 'documents', label: 'Currency & Prefixes' },
          { id: 'attendance', label: 'Employee & Payroll Settings' },
          { id: 'master-data', label: 'Master Data Tables' },
          { id: 'database', label: 'Database & Printer' },
        ] as const).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSection(tab.id)}
            className={`px-4 py-2.5 text-[13.5px] font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
              section === tab.id
                ? 'border-[#1D4ED8] text-[#1D4ED8] bg-white'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Company & Documents & Attendance & Database Settings Forms */}
      {(section === 'company' || section === 'documents' || section === 'attendance' || section === 'database') && (
        <form onSubmit={handleSaveSettings} className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          {section === 'company' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Company Name</label>
                <input
                  type="text"
                  value={form.company_name || ''}
                  onChange={(e) => setForm({ ...form, company_name: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Tagline</label>
                <input
                  type="text"
                  value={form.tagline || ''}
                  onChange={(e) => setForm({ ...form, tagline: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Phone Number</label>
                <input
                  type="text"
                  value={form.phone || ''}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">WhatsApp Number</label>
                <input
                  type="text"
                  value={form.whatsapp || ''}
                  onChange={(e) => setForm({ ...form, whatsapp: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Business Email</label>
                <input
                  type="email"
                  value={form.email || ''}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">NTN / Tax Registration</label>
                <input
                  type="text"
                  value={form.ntn_number || ''}
                  onChange={(e) => setForm({ ...form, ntn_number: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Press Address</label>
                <input
                  type="text"
                  value={form.address || ''}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <div className="md:col-span-2 p-4 rounded-xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-[13px] font-semibold text-slate-900">Official Company Logo (Active)</div>
                  <p className="text-[12px] text-slate-500 leading-relaxed max-w-xl">
                    Embedded locally as a transparent high-resolution PNG inside the application and every generated PDF (Invoices, Job Orders, Machine Slips, Ledgers, and Reports). Works offline without internet access.
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg px-4 py-3 shrink-0 self-start sm:self-center">
                  <OfficialLogo className="h-10 w-auto" />
                </div>
              </div>
              <div className="md:col-span-2">
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Logo URL Override (optional)</label>
                <input
                  type="text"
                  value={form.logo_url || ''}
                  onChange={(e) => setForm({ ...form, logo_url: e.target.value })}
                  placeholder="Leave blank to keep the official US PRINTINGS logo active everywhere"
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Invoice Footer Terms</label>
                <textarea
                  rows={2}
                  value={form.invoice_footer || ''}
                  onChange={(e) => setForm({ ...form, invoice_footer: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
            </div>
          )}

          {section === 'documents' && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Currency Code</label>
                <SearchableSelect
                  value={form.currency || 'PKR'}
                  onChange={(val) => setForm({ ...form, currency: val })}
                  ariaLabel="Currency code"
                  placeholder="Select currency"
                  searchPlaceholder="Search currency..."
                  options={[
                    { value: 'PKR', label: 'PKR (Pakistani Rupee)' },
                    { value: 'USD', label: 'USD (US Dollar)' },
                    { value: 'AED', label: 'AED (UAE Dirham)' },
                    { value: 'GBP', label: 'GBP (British Pound)' },
                    { value: 'SAR', label: 'SAR (Saudi Riyal)' },
                  ]}
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Date Format</label>
                <SearchableSelect
                  value={form.date_format || 'DD MMM YYYY'}
                  onChange={(val) => setForm({ ...form, date_format: val })}
                  ariaLabel="Date format"
                  placeholder="Select date format"
                  searchPlaceholder="Search date format..."
                  options={[
                    { value: 'DD MMM YYYY', label: 'DD MMM YYYY (e.g. 25 Dec 2026)' },
                    { value: 'DD-MM-YYYY', label: 'DD-MM-YYYY (e.g. 25-12-2026)' },
                    { value: 'YYYY-MM-DD', label: 'YYYY-MM-DD (e.g. 2026-12-25)' },
                    { value: 'MM/DD/YYYY', label: 'MM/DD/YYYY (e.g. 12/25/2026)' },
                  ]}
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Application Theme</label>
                <SearchableSelect
                  value={form.theme || 'light'}
                  onChange={(val) => setForm({ ...form, theme: val as 'light' | 'slate' })}
                  ariaLabel="Application theme"
                  placeholder="Select theme"
                  searchPlaceholder="Search theme..."
                  options={[
                    { value: 'light', label: 'US Printings Navy & Crisp White' },
                    { value: 'slate', label: 'Executive Light Slate' },
                  ]}
                />
              </div>

              {onChangeUiMode && (
                <div className="md:col-span-3 pt-2">
                  <label className="block text-[13px] font-semibold text-[#172554] dark:text-slate-100 mb-2">
                    Master Interface Mode (3-in-1 Theme Switcher)
                  </label>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    {UI_THEME_OPTIONS.map((opt) => {
                      const active = uiMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            onChangeUiMode(opt.id);
                            onToast(`Switched theme to ${opt.label}.`, 'success');
                          }}
                          className={`text-left p-3.5 rounded-xl border transition-all cursor-pointer ${
                            active
                              ? 'bg-[#EFF6FF] border-[#1D4ED8] ring-1 ring-[#1D4ED8] dark:bg-blue-500/15 dark:border-blue-400'
                              : 'bg-white border-slate-200 hover:border-[#1D4ED8]/40 dark:bg-[#111C33] dark:border-[#223559]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 mb-1.5">
                            <span className="text-[13.5px] font-bold text-[#172554] dark:text-slate-100">
                              {opt.label}
                            </span>
                            <span
                              className={`text-[11px] font-semibold ${
                                active ? 'text-[#1D4ED8] dark:text-blue-400' : 'text-slate-400'
                              }`}
                            >
                              {active ? 'Active' : 'Select'}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 mb-2" aria-hidden="true">
                            <span
                              className={`h-3 w-7 rounded-sm border ${
                                opt.id === 'light'
                                  ? 'bg-white border-slate-300'
                                  : opt.id === 'compact'
                                    ? 'bg-[#0F1A3C] border-[#0F1A3C]'
                                    : 'bg-[#172554] border-[#172554]'
                              }`}
                            />
                            <span className="h-3 w-7 rounded-sm bg-[#1D4ED8]" />
                            <span className="h-3 flex-1 rounded-sm bg-[#F8FAFC] border border-slate-200" />
                          </div>
                          <p className="text-[12px] text-slate-600 dark:text-slate-400 leading-snug">
                            {opt.description}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {([
                ['prefix_customer', 'Customer ID Prefix'],
                ['prefix_job_order', 'Job Order Prefix'],
                ['prefix_invoice', 'Invoice Prefix'],
                ['prefix_payment', 'Payment Receipt Prefix'],
                ['prefix_expense', 'Expense Prefix'],
                ['prefix_purchase', 'Purchase Order Prefix'],
                ['prefix_machine_slip', 'Machine Slip Prefix'],
                ['prefix_adjustment', 'Ledger Adjustment Prefix'],
                ['prefix_supplier_payment', 'Supplier Payment Prefix'],
              ] as const).map(([key, label]) => (
                <div key={key}>
                  <label className="block text-[13px] font-medium text-slate-700 mb-1">{label}</label>
                  <input
                    type="text"
                    value={form[key] || ''}
                    onChange={(e) => setForm({ ...form, [key]: e.target.value.toUpperCase() })}
                    className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>
              ))}

              <div className="md:col-span-3 pt-4 border-t border-slate-200">
                <NumberingFormatsManager onToast={onToast} />
              </div>

              <div className="md:col-span-3 pt-4 border-t border-slate-200">
                <PaymentMethodsManager onToast={onToast} />
              </div>
            </div>
          )}

          {section === 'database' && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[13px] font-medium text-slate-700 mb-1">Default Receipt / Report Printer</label>
                  <input
                    type="text"
                    value={form.default_printer || ''}
                    onChange={(e) => setForm({ ...form, default_printer: e.target.value })}
                    className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-slate-700 mb-1">Central Database Service Port</label>
                  <input
                    type="text"
                    value={form.lan_server_port || '3000'}
                    onChange={(e) => setForm({ ...form, lan_server_port: e.target.value })}
                    className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-3 text-[13px]">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200">
                  <div>
                    <div className="font-semibold text-slate-900">About US PRINTINGS ERP</div>
                    <p className="text-[12px] text-slate-500 mt-0.5">
                      Commercial printing press management system with offline-embedded branding and LAN-ready central SQLite database.
                    </p>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-lg px-3 py-2 shrink-0 self-start sm:self-center">
                    <OfficialLogo className="h-8 w-auto" />
                  </div>
                </div>
                <div className="font-semibold text-slate-900">LAN-Ready Central Database Architecture</div>
                <p className="text-slate-600 leading-relaxed">
                  All client workstations connect through this central HTTP/REST API service rather than opening the SQLite file directly over SMB/network shares. Write-ahead logging (WAL) and foreign key constraints are enforced on every transaction.
                </p>
                {sysInfo && (
                  <div className="pt-2 grid grid-cols-2 sm:grid-cols-4 gap-3 text-[12px]">
                    <div>
                      <span className="text-slate-500 block">Engine</span>
                      <span className="font-mono font-medium text-slate-900">{sysInfo.db_engine}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">File Size</span>
                      <span className="font-mono font-medium text-slate-900">{(sysInfo.db_size_bytes / 1024).toFixed(1)} KB</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Version</span>
                      <span className="font-mono font-medium text-slate-900">v{sysInfo.app_version}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Customers / Orders</span>
                      <span className="font-mono font-medium text-slate-900">
                        {sysInfo.table_counts.customers ?? 0} / {sysInfo.table_counts.job_orders ?? 0}
                      </span>
                    </div>
                  </div>
                )}
              </div>

              <LanHostPanel onToast={onToast} />
            </div>
          )}

          {section === 'attendance' && (() => {
            const attCfg = extractAttendanceSettings(form);
            const startMins = parseTimeToMinutes(attCfg.officeStart) ?? 540;
            const endMins = parseTimeToMinutes(attCfg.officeEnd) ?? 1020;
            const grossSpan = endMins > startMins ? endMins - startMins : 0;
            const netExpected = grossSpan > 0 ? Math.max(0, grossSpan - (grossSpan > Math.max(240, attCfg.breakMinutes) ? attCfg.breakMinutes : 0)) : 0;
            const lateCutoffMins = (startMins + attCfg.graceMinutes) % 1440;
            const lateCutoffHHMM = `${String(Math.floor(lateCutoffMins / 60)).padStart(2, '0')}:${String(lateCutoffMins % 60).padStart(2, '0')}`;
            const weekDays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
            const selectedHolidays = new Set(
              String(form.attendance_weekly_holidays || 'Sunday')
                .split(',')
                .map((d) => d.trim())
                .filter(Boolean)
            );
            const toggleHoliday = (day: string) => {
              const next = new Set(selectedHolidays);
              if (next.has(day)) next.delete(day);
              else next.add(day);
              setForm({
                ...form,
                attendance_weekly_holidays: weekDays.filter((d) => next.has(d)).join(','),
              });
            };
            const lateMode = form.late_deduction_mode || 'per_minute';
            const currency = form.currency || 'PKR';

            return (
              <div className="space-y-6">
                {/* 1. Office Timing & Weekly Holidays */}
                <div className="space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2.5 border-b border-slate-200">
                    <div>
                      <h3 className="text-[15.5px] font-semibold text-slate-900 flex items-center gap-2">
                        <Clock className="w-4 h-4 text-[#1D4ED8]" />
                        Office Timing, Working Hours &amp; Weekly Holidays
                      </h3>
                      <p className="text-[12.5px] text-slate-500 mt-0.5">
                        Global defaults for all employees. Individual settings in each Employee Profile override these without affecting others.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1.5">Office Start Time</label>
                      <TimePicker12Hour
                        value={form.attendance_office_start || '09:00'}
                        onChange={(val) => setForm({ ...form, attendance_office_start: val || '09:00' })}
                        ariaLabel="Office start time"
                        defaultHour="09"
                        defaultMinute="00"
                        defaultPeriod="AM"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1.5">Office End Time</label>
                      <TimePicker12Hour
                        value={form.attendance_office_end || '17:00'}
                        onChange={(val) => setForm({ ...form, attendance_office_end: val || '17:00' })}
                        ariaLabel="Office end time"
                        defaultHour="05"
                        defaultMinute="00"
                        defaultPeriod="PM"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1.5">Break Duration (minutes)</label>
                      <input
                        type="number"
                        min={0}
                        max={480}
                        step={5}
                        value={form.attendance_break_minutes ?? '0'}
                        onChange={(e) => setForm({ ...form, attendance_break_minutes: e.target.value })}
                        className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1.5">Late Grace Period (minutes)</label>
                      <input
                        type="number"
                        min={0}
                        max={240}
                        step={1}
                        value={form.attendance_grace_minutes ?? '15'}
                        onChange={(e) => setForm({ ...form, attendance_grace_minutes: e.target.value })}
                        className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1.5">Daily Working Hours</label>
                      <input
                        type="number"
                        min={1}
                        max={24}
                        step={0.5}
                        value={form.attendance_standard_hours ?? '8'}
                        onChange={(e) => setForm({ ...form, attendance_standard_hours: e.target.value })}
                        className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                      />
                    </div>
                  </div>

                  {/* Salary, Overtime, Late & Leave Calculation Rules */}
                  <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h4 className="text-[13.5px] font-semibold text-[#172554]">Salary Calculation Rules (Editable Defaults)</h4>
                        <p className="text-[12px] text-slate-500">
                          Defaults: Monthly ÷ 30 = Daily Salary · Daily ÷ 6 = OT Rate/hr · Daily ÷ 8 = Late Rate/hr · 1 Day = Unpaid Leave Deduction. Changing values here automatically updates all future calculations without overwriting individually customized employees.
                        </p>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                      <div>
                        <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Monthly Salary Divisor</label>
                        <input
                          type="number"
                          min={1}
                          max={31}
                          step={1}
                          value={form.salary_working_days ?? '30'}
                          onChange={(e) => setForm({ ...form, salary_working_days: e.target.value })}
                          className="w-full px-3 py-2 text-[13.5px] font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                        />
                        <p className="text-[11px] text-slate-500 mt-1">Daily = Monthly ÷ {Number(form.salary_working_days || 30)} (default: 30)</p>
                      </div>
                      <div>
                        <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Overtime Divisor</label>
                        <input
                          type="number"
                          min={0}
                          max={24}
                          step={0.5}
                          value={form.overtime_divisor ?? '6'}
                          onChange={(e) => setForm({ ...form, overtime_divisor: e.target.value })}
                          className="w-full px-3 py-2 text-[13.5px] font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                        />
                        <p className="text-[11px] text-slate-500 mt-1">OT / hr = Daily ÷ {Number(form.overtime_divisor ?? 6)} (default: 6)</p>
                      </div>
                      <div>
                        <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Late Deduction Divisor</label>
                        <input
                          type="number"
                          min={0.5}
                          max={24}
                          step={0.5}
                          value={form.late_deduction_divisor ?? '8'}
                          onChange={(e) => setForm({ ...form, late_deduction_divisor: e.target.value })}
                          className="w-full px-3 py-2 text-[13.5px] font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                        />
                        <p className="text-[11px] text-slate-500 mt-1">Late / hr = Daily ÷ {Number(form.late_deduction_divisor || 8)} (default: 8)</p>
                      </div>
                      <div>
                        <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Leave Deduction (Days)</label>
                        <input
                          type="number"
                          min={0}
                          max={5}
                          step={0.5}
                          value={form.leave_deduction_days ?? '1'}
                          onChange={(e) => setForm({ ...form, leave_deduction_days: e.target.value })}
                          className="w-full px-3 py-2 text-[13.5px] font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
                        />
                        <p className="text-[11px] text-slate-500 mt-1">Unpaid leave = {Number(form.leave_deduction_days ?? 1)} × Daily (default: 1)</p>
                      </div>
                    </div>
                    {(() => {
                      const sDiv = Math.max(1, Number(form.salary_working_days || 30) || 30);
                      const oDiv = form.overtime_divisor !== undefined && form.overtime_divisor !== '' ? Number(form.overtime_divisor) : 6;
                      const lDiv = Math.max(0.5, Number(form.late_deduction_divisor || 8) || 8);
                      const leaveFactor = Math.max(0, Number(form.leave_deduction_days ?? 1));
                      const dailyEx = Math.round((52000 / sDiv) * 100) / 100;
                      const otHrEx = Math.round((oDiv > 0 ? (52000 / sDiv) / oDiv : ((52000 / sDiv) / Math.max(1, Number(form.attendance_standard_hours || 8))) * Number(form.overtime_normal_multiplier || 1)) * 100) / 100;
                      const lateHrEx = Math.round(((52000 / sDiv) / lDiv) * 100) / 100;
                      const ot14Ex = Math.round(otHrEx * 14 * 100) / 100;
                      const leaveEx = Math.round(dailyEx * leaveFactor * 100) / 100;
                      return (
                        <div className="pt-2.5 border-t border-slate-200 grid grid-cols-2 sm:grid-cols-5 gap-3 text-[12px]">
                          <div>
                            <span className="text-slate-500 block">Daily ({currency} 52,000 ÷ {sDiv})</span>
                            <span className="font-mono tabular-nums font-bold text-[#172554]">{currency} {dailyEx.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                          </div>
                          <div>
                            <span className="text-slate-500 block">OT Rate / hr (÷ {oDiv})</span>
                            <span className="font-mono tabular-nums font-bold text-emerald-700">{currency} {otHrEx.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                          </div>
                          <div>
                            <span className="text-slate-500 block">14h OT Total</span>
                            <span className="font-mono tabular-nums font-bold text-emerald-700">{currency} {ot14Ex.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                          </div>
                          <div>
                            <span className="text-slate-500 block">Late Rate / hr (÷ {lDiv})</span>
                            <span className="font-mono tabular-nums font-bold text-rose-700">{currency} {lateHrEx.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                          </div>
                          <div>
                            <span className="text-slate-500 block">1 Unpaid Leave ({leaveFactor}×)</span>
                            <span className="font-mono tabular-nums font-bold text-rose-700">{currency} {leaveEx.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                          </div>
                        </div>
                      );
                    })()}
                  </div>

                  <div>
                    <label className="block text-[13px] font-medium text-slate-700 mb-2">Weekly Holidays</label>
                    <div className="flex flex-wrap gap-2">
                      {weekDays.map((day) => {
                        const checked = selectedHolidays.has(day);
                        return (
                          <label
                            key={day}
                            className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-[13px] cursor-pointer select-none transition-colors ${
                              checked
                                ? 'bg-blue-50 border-[#1D4ED8] text-[#1D4ED8] font-medium'
                                : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-50'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleHoliday(day)}
                              className="accent-[#1D4ED8]"
                            />
                            {day}
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  <div className="p-4 rounded-xl bg-blue-50/70 border border-blue-200 grid grid-cols-2 sm:grid-cols-4 gap-3 text-[12.5px]">
                    <div>
                      <span className="text-slate-600 block">Default Shift</span>
                      <span className="font-mono font-bold text-[#172554]">
                        {formatTime12Hour(attCfg.officeStart)} – {formatTime12Hour(attCfg.officeEnd)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-600 block">Late Marked After</span>
                      <span className="font-mono font-bold text-amber-700">
                        {formatTime12Hour(lateCutoffHHMM)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-600 block">Shift Span / Net</span>
                      <span className="font-mono font-bold text-[#1D4ED8]">
                        {grossSpan > 0 ? `${formatMinutesDuration(grossSpan)} / ${formatMinutesDuration(netExpected)}` : 'Invalid range'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-600 block">Overtime Starts After</span>
                      <span className="font-mono font-bold text-emerald-700">
                        {attCfg.standardHours}h worked
                      </span>
                    </div>
                  </div>
                </div>

                {/* 2. Salary Calculation Defaults */}
                <div className="pt-4 border-t border-slate-200 space-y-4">
                  <div>
                    <h3 className="text-[15px] font-semibold text-slate-900">Salary Defaults &amp; Approval Workflow</h3>
                    <p className="text-[12.5px] text-slate-500 mt-0.5">
                      Configure default pay structure (Monthly, Daily, Hourly, or Contract) and approval requirements before finalizing payroll.
                    </p>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1.5">Default Salary Type</label>
                      <select
                        value={form.salary_default_type || 'Monthly'}
                        onChange={(e) => setForm({ ...form, salary_default_type: e.target.value as CompanySettings['salary_default_type'] })}
                        className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#1D4ED8]"
                      >
                        <option value="Monthly">Monthly Salary</option>
                        <option value="Daily">Daily Wage</option>
                        <option value="Hourly">Hourly Rate</option>
                        <option value="Contract">Contract / Fixed</option>
                      </select>
                    </div>
                    <div className="md:col-span-2 flex items-end pb-1.5">
                      <label className="inline-flex items-center gap-2.5 text-[13.5px] text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={(form.salary_require_approval ?? '1') === '1'}
                          onChange={(e) => setForm({ ...form, salary_require_approval: e.target.checked ? '1' : '0' })}
                          className="w-4 h-4 accent-[#1D4ED8]"
                        />
                        Require explicit admin approval before finalizing &amp; locking monthly payroll
                      </label>
                    </div>
                  </div>
                </div>

                {/* 3. Late Arrival Deduction Rules */}
                <div className="pt-4 border-t border-slate-200 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <h3 className="text-[15px] font-semibold text-slate-900">Late Arrival &amp; Deduction Rules</h3>
                      <p className="text-[12.5px] text-slate-500 mt-0.5">
                        Auto late hourly rate uses Daily Salary ÷ Late Deduction Divisor (default: 8). You may also override with fixed rates below.
                      </p>
                    </div>
                    <label className="inline-flex items-center gap-2 text-[13px] font-medium text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={(form.late_deduction_enabled ?? '1') === '1'}
                        onChange={(e) => setForm({ ...form, late_deduction_enabled: e.target.checked ? '1' : '0' })}
                        className="w-4 h-4 accent-[#1D4ED8]"
                      />
                      Enable Late Deductions
                    </label>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1.5">Deduction Rule Mode</label>
                      <select
                        value={lateMode}
                        onChange={(e) => setForm({ ...form, late_deduction_mode: e.target.value as CompanySettings['late_deduction_mode'] })}
                        className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#1D4ED8]"
                      >
                        <option value="per_hour">Per Hour (pro-rated by minutes)</option>
                        <option value="per_minute">Per Minute</option>
                        <option value="repeated_late">Repeated Late Penalty</option>
                        <option value="none">No Late Deduction</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1.5">Rate per Minute ({currency})</label>
                      <input
                        type="number"
                        min={0}
                        step={0.5}
                        value={form.late_rate_per_minute ?? '0'}
                        onChange={(e) => setForm({ ...form, late_rate_per_minute: e.target.value })}
                        className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
                      />
                      <p className="text-[11px] text-slate-500 mt-1">0 = auto from Daily ÷ Late Divisor ÷ 60</p>
                    </div>
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1.5">Rate per Hour ({currency})</label>
                      <input
                        type="number"
                        min={0}
                        step={10}
                        value={form.late_rate_per_hour ?? '0'}
                        onChange={(e) => setForm({ ...form, late_rate_per_hour: e.target.value })}
                        className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
                      />
                      <p className="text-[11px] text-slate-500 mt-1">0 = auto from Daily ÷ Late Divisor</p>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[12px] font-medium text-slate-700 mb-1.5">Every N Lates</label>
                        <input
                          type="number"
                          min={1}
                          max={31}
                          value={form.repeated_late_count ?? '3'}
                          onChange={(e) => setForm({ ...form, repeated_late_count: e.target.value })}
                          className="w-full px-2.5 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-[12px] font-medium text-slate-700 mb-1.5">Penalty (Days)</label>
                        <input
                          type="number"
                          min={0}
                          max={10}
                          step={0.5}
                          value={form.repeated_late_penalty_days ?? '0.5'}
                          onChange={(e) => setForm({ ...form, repeated_late_penalty_days: e.target.value })}
                          className="w-full px-2.5 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* 4. Overtime Rates */}
                <div className="pt-4 border-t border-slate-200 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <h3 className="text-[15px] font-semibold text-slate-900">Overtime Rates &amp; Approval Policy</h3>
                      <p className="text-[12.5px] text-slate-500 mt-0.5">
                        Default Overtime Hourly Rate = Daily Salary ÷ Overtime Divisor (default: 6). Set Overtime Divisor to 0 to use legacy multiplier mode instead.
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-4">
                      <label className="inline-flex items-center gap-2 text-[13px] font-medium text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={(form.overtime_enabled ?? '1') === '1'}
                          onChange={(e) => setForm({ ...form, overtime_enabled: e.target.checked ? '1' : '0' })}
                          className="w-4 h-4 accent-[#1D4ED8]"
                        />
                        Enable Overtime
                      </label>
                      <label className="inline-flex items-center gap-2 text-[13px] font-medium text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={(form.overtime_require_approval ?? '0') === '1'}
                          onChange={(e) => setForm({ ...form, overtime_require_approval: e.target.checked ? '1' : '0' })}
                          className="w-4 h-4 accent-[#1D4ED8]"
                        />
                        Require Approval
                      </label>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1.5">Normal Day Multiplier (×)</label>
                      <input
                        type="number"
                        min={0}
                        max={10}
                        step={0.25}
                        value={form.overtime_normal_multiplier ?? '1'}
                        onChange={(e) => setForm({ ...form, overtime_normal_multiplier: e.target.value })}
                        className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1.5">Holiday Multiplier (×)</label>
                      <input
                        type="number"
                        min={0}
                        max={10}
                        step={0.25}
                        value={form.overtime_holiday_multiplier ?? '1'}
                        onChange={(e) => setForm({ ...form, overtime_holiday_multiplier: e.target.value })}
                        className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1.5">Normal OT Flat Rate ({currency}/hr)</label>
                      <input
                        type="number"
                        min={0}
                        step={10}
                        value={form.overtime_normal_rate_override ?? '0'}
                        onChange={(e) => setForm({ ...form, overtime_normal_rate_override: e.target.value })}
                        className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
                      />
                      <p className="text-[11px] text-slate-500 mt-1">0 = use OT Divisor / multiplier</p>
                    </div>
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1.5">Holiday OT Flat Rate ({currency}/hr)</label>
                      <input
                        type="number"
                        min={0}
                        step={10}
                        value={form.overtime_holiday_rate_override ?? '0'}
                        onChange={(e) => setForm({ ...form, overtime_holiday_rate_override: e.target.value })}
                        className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
                      />
                      <p className="text-[11px] text-slate-500 mt-1">0 = use OT Divisor / multiplier</p>
                    </div>
                  </div>
                </div>

                {/* 5. Leave & Half-Day Policies */}
                <div className="pt-4 border-t border-slate-200 space-y-4">
                  <div>
                    <h3 className="text-[15px] font-semibold text-slate-900">Leave Quotas &amp; Half-Day Policies</h3>
                    <p className="text-[12.5px] text-slate-500 mt-0.5">
                      Annual leave allowances and automatic deduction behavior for Paid, Unpaid, and Half-Day leaves.
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1.5">Casual Leave / Year</label>
                      <input
                        type="number"
                        min={0}
                        max={365}
                        value={form.leave_casual_annual_quota ?? '10'}
                        onChange={(e) => setForm({ ...form, leave_casual_annual_quota: e.target.value })}
                        className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1.5">Sick Leave / Year</label>
                      <input
                        type="number"
                        min={0}
                        max={365}
                        value={form.leave_sick_annual_quota ?? '8'}
                        onChange={(e) => setForm({ ...form, leave_sick_annual_quota: e.target.value })}
                        className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1.5">Annual Leave / Year</label>
                      <input
                        type="number"
                        min={0}
                        max={365}
                        value={form.leave_annual_quota ?? '14'}
                        onChange={(e) => setForm({ ...form, leave_annual_quota: e.target.value })}
                        className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1.5">Half-Day Deduction</label>
                      <input
                        type="number"
                        min={0}
                        max={1}
                        step={0.1}
                        value={form.half_day_deduction_factor ?? '0.5'}
                        onChange={(e) => setForm({ ...form, half_day_deduction_factor: e.target.value })}
                        className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
                      />
                      <p className="text-[11px] text-slate-500 mt-1">0.5 = half daily salary</p>
                    </div>
                    <div>
                      <label className="block text-[13px] font-medium text-slate-700 mb-1.5">Half-Day Threshold</label>
                      <input
                        type="number"
                        min={0.1}
                        max={1}
                        step={0.05}
                        value={form.half_day_hours_threshold ?? '0.6'}
                        onChange={(e) => setForm({ ...form, half_day_hours_threshold: e.target.value })}
                        className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
                      />
                      <p className="text-[11px] text-slate-500 mt-1">Fraction of shift hours</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-6 text-[13px] text-slate-700">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={(form.leave_paid_deducts_salary ?? '0') === '1'}
                        onChange={(e) => setForm({ ...form, leave_paid_deducts_salary: e.target.checked ? '1' : '0' })}
                        className="w-4 h-4 accent-[#1D4ED8]"
                      />
                      Paid leave deducts salary (unchecked = 0 deduction)
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={(form.leave_unpaid_deducts_daily ?? '1') === '1'}
                        onChange={(e) => setForm({ ...form, leave_unpaid_deducts_daily: e.target.checked ? '1' : '0' })}
                        className="w-4 h-4 accent-[#1D4ED8]"
                      />
                      Unpaid leave deducts applicable daily salary
                    </label>
                  </div>
                </div>

                {/* 6. Bonuses, Advances & Other Deductions */}
                <div className="pt-4 border-t border-slate-200 space-y-4">
                  <div>
                    <h3 className="text-[15px] font-semibold text-slate-900">Bonuses, Salary Advances &amp; Other Deductions</h3>
                    <p className="text-[12.5px] text-slate-500 mt-0.5">
                      Default monthly bonuses, advance salary caps, and recurring authorized deductions.
                    </p>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    <div className="p-3.5 rounded-lg border border-slate-200 bg-slate-50/70 space-y-3">
                      <label className="inline-flex items-center gap-2 text-[13px] font-semibold text-slate-800 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={(form.bonus_default_enabled ?? '1') === '1'}
                          onChange={(e) => setForm({ ...form, bonus_default_enabled: e.target.checked ? '1' : '0' })}
                          className="w-4 h-4 accent-[#1D4ED8]"
                        />
                        Bonus Settings
                      </label>
                      <div>
                        <label className="block text-[12px] text-slate-600 mb-1">Default Bonus Label</label>
                        <input
                          type="text"
                          value={form.bonus_default_label ?? 'Performance Bonus'}
                          onChange={(e) => setForm({ ...form, bonus_default_label: e.target.value })}
                          className="w-full px-2.5 py-1.5 text-[13px] bg-white border border-slate-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-[12px] text-slate-600 mb-1">Default Monthly Amount ({currency})</label>
                        <input
                          type="number"
                          min={0}
                          value={form.bonus_default_amount ?? '0'}
                          onChange={(e) => setForm({ ...form, bonus_default_amount: e.target.value })}
                          className="w-full px-2.5 py-1.5 text-[13px] font-mono bg-white border border-slate-300 rounded-lg"
                        />
                      </div>
                    </div>

                    <div className="p-3.5 rounded-lg border border-slate-200 bg-slate-50/70 space-y-3">
                      <label className="inline-flex items-center gap-2 text-[13px] font-semibold text-slate-800 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={(form.advance_salary_enabled ?? '1') === '1'}
                          onChange={(e) => setForm({ ...form, advance_salary_enabled: e.target.checked ? '1' : '0' })}
                          className="w-4 h-4 accent-[#1D4ED8]"
                        />
                        Advance Salary Settings
                      </label>
                      <div>
                        <label className="block text-[12px] text-slate-600 mb-1">Max Advance (% of Basic Salary)</label>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          value={form.advance_max_percent ?? '50'}
                          onChange={(e) => setForm({ ...form, advance_max_percent: e.target.value })}
                          className="w-full px-2.5 py-1.5 text-[13px] font-mono bg-white border border-slate-300 rounded-lg"
                        />
                      </div>
                      <label className="inline-flex items-center gap-2 text-[12.5px] text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={(form.advance_auto_deduct ?? '1') === '1'}
                          onChange={(e) => setForm({ ...form, advance_auto_deduct: e.target.checked ? '1' : '0' })}
                          className="w-4 h-4 accent-[#1D4ED8]"
                        />
                        Auto-deduct pending advances in payroll
                      </label>
                    </div>

                    <div className="p-3.5 rounded-lg border border-slate-200 bg-slate-50/70 space-y-3">
                      <div className="text-[13px] font-semibold text-slate-800">Other Authorized Deduction</div>
                      <div>
                        <label className="block text-[12px] text-slate-600 mb-1">Default Deduction Label</label>
                        <input
                          type="text"
                          value={form.other_deduction_default_label ?? 'Other Authorized Deduction'}
                          onChange={(e) => setForm({ ...form, other_deduction_default_label: e.target.value })}
                          className="w-full px-2.5 py-1.5 text-[13px] bg-white border border-slate-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-[12px] text-slate-600 mb-1">Default Monthly Amount ({currency})</label>
                        <input
                          type="number"
                          min={0}
                          value={form.other_deduction_default_amount ?? '0'}
                          onChange={(e) => setForm({ ...form, other_deduction_default_amount: e.target.value })}
                          className="w-full px-2.5 py-1.5 text-[13px] font-mono bg-white border border-slate-300 rounded-lg"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}

          <div className="flex justify-end pt-3 border-t border-slate-200">
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 px-5 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-blue-400 text-white text-[13.5px] font-semibold rounded-lg cursor-pointer"
            >
              <Save className="w-4 h-4" />
              {saving ? 'Saving...' : 'Save Settings'}
            </button>
          </div>
        </form>
      )}

      {/* Individual Employee Duty Schedules (kept outside main settings form) */}
      {section === 'attendance' && (
        <EmployeeSchedulesManager
          defaults={extractAttendanceSettings(form)}
          onToast={onToast}
        />
      )}

      {/* Master Data Manager (9 Configurable Tables) */}
      {section === 'master-data' && (
        <div className="grid grid-cols-1 lg:grid-cols-[240px_1fr] gap-4 items-start">
          {/* Mobile compact selector */}
          <div className="lg:hidden">
            <label htmlFor="master-data-select" className="block text-[12px] font-medium text-slate-600 mb-1">
              Master Data Table
            </label>
            <SearchableSelect
              id="master-data-select"
              value={masterKey}
              onChange={(val) => setMasterKey(val as MasterDataKey)}
              ariaLabel="Master Data Table"
              placeholder="Select master data table"
              searchPlaceholder="Search tables..."
              options={MASTER_TABS.map((t) => ({ value: t.key, label: t.label }))}
            />
          </div>

          {/* Desktop left navigation rail */}
          <div className="hidden lg:block bg-white border border-slate-200 rounded-xl p-2 space-y-0.5">
            {MASTER_TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setMasterKey(t.key)}
                className={`w-full text-left px-3 py-2 rounded-lg text-[13px] font-medium transition-colors cursor-pointer ${
                  masterKey === t.key
                    ? 'bg-[#EFF6FF] text-[#1D4ED8]'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-[15px] font-semibold text-slate-900">{activeMeta.label}</h3>
                <p className="text-[12.5px] text-slate-500">{activeMeta.hint}</p>
              </div>
              <button
                type="button"
                onClick={openAddMasterItem}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-semibold rounded-lg cursor-pointer w-fit whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                Add {activeMeta.singular}
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
                    {(masterKey === 'machines' || masterKey === 'products' || masterKey === 'supplier_products') && (
                      <th className="py-2.5 px-4">Code</th>
                    )}
                    <th className="py-2.5 px-5">{masterKey === 'units' ? 'Unit Name' : 'Name'}</th>
                    {(masterKey === 'machines' || masterKey === 'products' || masterKey === 'supplier_products') && (
                      <th className="py-2.5 px-4">Category</th>
                    )}
                    {masterKey === 'supplier_products' && (
                      <th className="py-2.5 px-4">Unit</th>
                    )}
                    {masterKey === 'machines' && (
                      <>
                        <th className="py-2.5 px-4">Model / Capacity</th>
                        <th className="py-2.5 px-4">Status</th>
                      </>
                    )}
                    {(masterKey === 'units' || masterKey === 'supplier_categories' || masterKey === 'supplier_products') && (
                      <th className="py-2.5 px-4">Status</th>
                    )}
                    {(masterKey === 'products' || masterKey === 'supplier_products' || masterKey === 'finishing_options') && (
                      <th className="py-2.5 px-4 text-right">{masterKey === 'supplier_products' ? 'Default Price' : 'Base Rate'}</th>
                    )}
                    {masterKey === 'gsm_options' && <th className="py-2.5 px-4">GSM Value</th>}
                    {masterKey === 'paper_sizes' && <th className="py-2.5 px-4">Dimensions</th>}
                    {masterKey !== 'machines' && (
                      <th className={`py-2.5 px-4 ${masterKey === 'units' ? 'hidden sm:table-cell' : ''}`}>Notes</th>
                    )}
                    <th className="py-2.5 px-5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-[13.5px]">
                  {loadingMaster ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-500">Loading...</td>
                    </tr>
                  ) : masterItems.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-500">
                        No records configured yet.
                      </td>
                    </tr>
                  ) : (
                    masterItems.map((it) => (
                      <tr key={it.id} className="hover:bg-slate-50">
                        {(masterKey === 'machines' || masterKey === 'products' || masterKey === 'supplier_products') && (
                          <td className="py-3 px-4 font-mono text-[12.5px] font-medium text-[#1D4ED8] whitespace-nowrap">
                            {it.code}
                          </td>
                        )}
                        <td className="py-3 px-5 font-medium text-slate-900 whitespace-nowrap">{it.name}</td>
                        {(masterKey === 'machines' || masterKey === 'products' || masterKey === 'supplier_products') && (
                          <td className="py-3 px-4 text-slate-600 whitespace-nowrap">{it.category_name || '—'}</td>
                        )}
                        {masterKey === 'supplier_products' && (
                          <td className="py-3 px-4 text-slate-600 whitespace-nowrap">{it.unit || '—'}</td>
                        )}
                        {masterKey === 'machines' && (
                          <>
                            <td className="py-3 px-4 text-slate-600">
                              {[it.model, it.capacity].filter(Boolean).join(' · ') || '—'}
                            </td>
                            <td className="py-3 px-4"><StatusText status={it.status || 'Operational'} /></td>
                          </>
                        )}
                        {(masterKey === 'units' || masterKey === 'supplier_categories' || masterKey === 'supplier_products') && (
                          <td className="py-3 px-4">
                            <StatusText status={it.is_active === 0 ? 'Inactive' : 'Active'} />
                          </td>
                        )}
                        {(masterKey === 'products' || masterKey === 'supplier_products' || masterKey === 'finishing_options') && (
                          <td className="py-3 px-4 text-right font-mono tabular-nums">
                            {formatCurrency(Number(it.base_rate ?? 0), settings.currency || 'PKR')}
                          </td>
                        )}
                        {masterKey === 'gsm_options' && (
                          <td className="py-3 px-4 font-mono">{it.gsm_value} g/m²</td>
                        )}
                        {masterKey === 'paper_sizes' && (
                          <td className="py-3 px-4 font-mono text-[12.5px]">{it.dimensions || '—'}</td>
                        )}
                        {masterKey !== 'machines' && (
                          <td className={`py-3 px-4 text-slate-500 max-w-[260px] truncate ${masterKey === 'units' ? 'hidden sm:table-cell' : ''}`}>
                            {it.description || '—'}
                          </td>
                        )}
                        <td className="py-3 px-5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => openEditMasterItem(it)}
                              title={`Edit ${it.name}`}
                              aria-label={`Edit ${it.name}`}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                            >
                              <Edit3 className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(it)}
                              title={`Delete ${it.name}`}
                              aria-label={`Delete ${it.name}`}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-700 hover:bg-rose-50 cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      </div>

      {/* Add / Edit Master Data Item Full-Page Form */}
      <FullPageForm
        open={addOpen}
        onClose={() => {
          setAddOpen(false);
          setEditingItem(null);
        }}
        title={editingItem ? `Edit ${activeMeta.singular}` : `Add ${activeMeta.singular}`}
        description={activeMeta.hint}
        backLabel={`Back to ${activeMeta.label}`}
        submitLabel={editingItem ? 'Save Changes' : 'Save Entry'}
        onSubmit={handleSaveMasterItem}
        maxWidthClass="max-w-3xl"
      >
        <div className="space-y-4">
          {itemError && (
            <div role="alert" className="px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-[13px]">
              {itemError}
            </div>
          )}

          {(masterKey === 'machines' || masterKey === 'products' || masterKey === 'supplier_products') && (
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Code</label>
              <input
                type="text"
                value={itemForm.code}
                onChange={(e) => setItemForm({ ...itemForm, code: e.target.value })}
                placeholder={
                  masterKey === 'machines'
                    ? 'e.g. MCH-07'
                    : masterKey === 'supplier_products'
                      ? 'Auto-generated (e.g. SPR-001)'
                      : 'e.g. PRD-007'
                }
                className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
              />
            </div>
          )}

          <div>
            <label className="block text-[13px] font-medium text-slate-700 mb-1">
              {masterKey === 'units' ? 'Unit Name *' : 'Name *'}
            </label>
            <input
              type="text"
              required
              maxLength={masterKey === 'units' ? 30 : 120}
              value={itemForm.name}
              onChange={(e) => setItemForm({ ...itemForm, name: e.target.value })}
              placeholder={masterKey === 'units' ? 'e.g. PCS, BOX, REAM, ROLL' : 'Enter display name'}
              className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
            />
          </div>

          {masterKey === 'machines' && (
            <>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Machine Category</label>
                <SearchableSelect
                  value={itemForm.category_id}
                  onChange={(val) => setItemForm({ ...itemForm, category_id: val })}
                  ariaLabel="Machine category"
                  placeholder="Select category"
                  searchPlaceholder="Search machine categories..."
                  clearable
                  options={machineCats.map((c) => ({ value: String(c.id), label: c.name }))}
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[13px] font-medium text-slate-700 mb-1">Model</label>
                  <input
                    type="text"
                    value={itemForm.model}
                    onChange={(e) => setItemForm({ ...itemForm, model: e.target.value })}
                    className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-slate-700 mb-1">Capacity</label>
                  <input
                    type="text"
                    value={itemForm.capacity}
                    onChange={(e) => setItemForm({ ...itemForm, capacity: e.target.value })}
                    className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[13px] font-medium text-slate-700 mb-1">Default Operator</label>
                  <input
                    type="text"
                    value={itemForm.assigned_operator}
                    onChange={(e) => setItemForm({ ...itemForm, assigned_operator: e.target.value })}
                    className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-slate-700 mb-1">Status</label>
                  <SearchableSelect
                    value={itemForm.status}
                    onChange={(val) => setItemForm({ ...itemForm, status: val })}
                    ariaLabel="Machine status"
                    placeholder="Select status"
                    searchPlaceholder="Search status..."
                    options={[
                      { value: 'Operational', label: 'Operational' },
                      { value: 'Maintenance', label: 'Maintenance' },
                      { value: 'Offline', label: 'Offline' },
                    ]}
                  />
                </div>
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Notes</label>
                <textarea
                  rows={2}
                  value={itemForm.notes}
                  onChange={(e) => setItemForm({ ...itemForm, notes: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
                />
              </div>
            </>
          )}

          {masterKey === 'products' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Category</label>
                <SearchableSelect
                  value={itemForm.category_id}
                  onChange={(val) => setItemForm({ ...itemForm, category_id: val })}
                  ariaLabel="Product category"
                  placeholder="Select category"
                  searchPlaceholder="Search product categories..."
                  clearable
                  options={productCats.map((c) => ({ value: String(c.id), label: c.name }))}
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Unit</label>
                <SearchableSelect
                  value={itemForm.unit}
                  onChange={(val) => setItemForm({ ...itemForm, unit: val })}
                  ariaLabel="Product unit"
                  placeholder="Select unit"
                  searchPlaceholder="Search units..."
                  options={
                    unitsList.length > 0
                      ? [
                          ...(itemForm.unit && !unitsList.some((u) => u.name === itemForm.unit)
                            ? [{ value: itemForm.unit, label: `${itemForm.unit} (current)` }]
                            : []),
                          ...unitsList.filter((u) => u.is_active !== 0).map((u) => ({ value: u.name, label: u.name })),
                        ]
                      : [{ value: itemForm.unit || 'Pcs', label: itemForm.unit || 'Pcs' }]
                  }
                />
              </div>
            </div>
          )}

          {masterKey === 'supplier_products' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Supplier Category</label>
                <SearchableSelect
                  value={itemForm.category_id}
                  onChange={(val) => setItemForm({ ...itemForm, category_id: val })}
                  ariaLabel="Supplier category"
                  placeholder="Select supplier category"
                  searchPlaceholder="Search supplier categories..."
                  clearable
                  options={supplierCats.filter((c) => c.is_active !== 0).map((c) => ({ value: String(c.id), label: c.name }))}
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Default Unit</label>
                <SearchableSelect
                  value={itemForm.unit}
                  onChange={(val) => setItemForm({ ...itemForm, unit: val })}
                  ariaLabel="Supplier product unit"
                  placeholder="Select unit"
                  searchPlaceholder="Search units..."
                  options={
                    unitsList.length > 0
                      ? [
                          ...(itemForm.unit && !unitsList.some((u) => u.name === itemForm.unit)
                            ? [{ value: itemForm.unit, label: `${itemForm.unit} (current)` }]
                            : []),
                          ...unitsList.filter((u) => u.is_active !== 0).map((u) => ({ value: u.name, label: u.name })),
                        ]
                      : [{ value: itemForm.unit || 'Pcs', label: itemForm.unit || 'Pcs' }]
                  }
                />
              </div>
            </div>
          )}

          {(masterKey === 'products' || masterKey === 'supplier_products' || masterKey === 'finishing_options') && (
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">
                {masterKey === 'supplier_products'
                  ? `Default Purchase Price (${settings.currency || 'PKR'})`
                  : `Base Rate (${settings.currency || 'PKR'})`}
              </label>
              <input
                type="number"
                step="0.01"
                min={0}
                value={itemForm.base_rate}
                onChange={(e) => setItemForm({ ...itemForm, base_rate: e.target.value })}
                className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
              />
            </div>
          )}

          {masterKey === 'products' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Default Paper Type</label>
                <input
                  type="text"
                  value={itemForm.default_paper_type}
                  onChange={(e) => setItemForm({ ...itemForm, default_paper_type: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Default GSM</label>
                <input
                  type="text"
                  value={itemForm.default_gsm}
                  onChange={(e) => setItemForm({ ...itemForm, default_gsm: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Default Paper Size</label>
                <input
                  type="text"
                  value={itemForm.default_paper_size}
                  onChange={(e) => setItemForm({ ...itemForm, default_paper_size: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Default Printing Colours</label>
                <input
                  type="text"
                  value={itemForm.default_colour}
                  onChange={(e) => setItemForm({ ...itemForm, default_colour: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Default Finishing</label>
                <input
                  type="text"
                  value={itemForm.default_finishing}
                  onChange={(e) => setItemForm({ ...itemForm, default_finishing: e.target.value })}
                  className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[13px] font-medium text-slate-700 mb-1">Default Printing Sides</label>
                <SearchableSelect
                  value={itemForm.default_printing_sides}
                  onChange={(val) => setItemForm({ ...itemForm, default_printing_sides: val })}
                  ariaLabel="Default printing sides"
                  placeholder="Select printing sides"
                  searchPlaceholder="Search printing sides..."
                  options={[
                    { value: 'Single Side', label: 'Single Side' },
                    { value: 'Double Side', label: 'Double Side' },
                    { value: 'Front & Back', label: 'Front & Back' },
                  ]}
                />
              </div>
            </div>
          )}

          {masterKey === 'gsm_options' && (
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">GSM Numeric Value</label>
              <input
                type="number"
                value={itemForm.gsm_value}
                onChange={(e) => setItemForm({ ...itemForm, gsm_value: e.target.value })}
                className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
              />
            </div>
          )}

          {masterKey === 'paper_sizes' && (
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Dimensions</label>
              <input
                type="text"
                value={itemForm.dimensions}
                onChange={(e) => setItemForm({ ...itemForm, dimensions: e.target.value })}
                placeholder="e.g. 210 × 297 mm"
                className="w-full px-3 py-2 text-[13.5px] font-mono border border-slate-300 rounded-lg"
              />
            </div>
          )}

          {masterKey !== 'machines' && (
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Description</label>
              <textarea
                rows={2}
                value={itemForm.description}
                onChange={(e) => setItemForm({ ...itemForm, description: e.target.value })}
                className="w-full px-3 py-2 text-[13.5px] border border-slate-300 rounded-lg"
              />
            </div>
          )}

          {(editingItem || masterKey === 'units' || masterKey === 'supplier_categories' || masterKey === 'supplier_products') && (
            <div>
              <label className="block text-[13px] font-medium text-slate-700 mb-1">Active Status</label>
              <SearchableSelect
                value={itemForm.is_active}
                onChange={(val) => setItemForm({ ...itemForm, is_active: val })}
                ariaLabel="Active status"
                placeholder="Select status"
                searchPlaceholder="Search status..."
                options={[
                  { value: '1', label: 'Active' },
                  { value: '0', label: 'Inactive' },
                ]}
              />
            </div>
          )}

        </div>
      </FullPageForm>

      {/* Delete Master Data Confirmation Dialog */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => {
          if (!deletingItem) setDeleteTarget(null);
        }}
        onConfirm={() => void handleConfirmDeleteMasterItem()}
        title={`Delete ${activeMeta.singular}`}
        description={deleteTarget?.name}
        message={
          deleteTarget
            ? `Are you sure you want to delete "${deleteTarget.name}"? This action cannot be undone.`
            : ''
        }
        confirmLabel="Confirm Delete"
        cancelLabel="Cancel"
        tone="danger"
        loading={deletingItem}
      />

      {/* Delete Blocked Warning Dialog */}
      <Dialog
        open={Boolean(deleteWarning)}
        onClose={() => setDeleteWarning(null)}
        title={deleteWarning?.title || 'Cannot Delete Record'}
        maxWidthClass="max-w-md"
      >
        <div className="space-y-5">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg border bg-amber-50 text-amber-700 border-amber-200 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <p className="text-[13.5px] text-slate-700 leading-relaxed pt-1">{deleteWarning?.message}</p>
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            {deleteWarning?.item && (
              <button
                type="button"
                disabled={deactivatingItem}
                onClick={() => void handleDeactivateWarnedItem()}
                className="px-4 py-2 text-[13px] font-semibold bg-amber-600 hover:bg-amber-700 disabled:bg-amber-400 text-white rounded-lg cursor-pointer"
              >
                {deactivatingItem ? 'Updating...' : 'Mark as Inactive'}
              </button>
            )}
            <button
              type="button"
              onClick={() => setDeleteWarning(null)}
              className="px-4 py-2 text-[13px] font-semibold bg-slate-900 hover:bg-slate-800 text-white rounded-lg cursor-pointer"
            >
              OK
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

function PaymentMethodsManager({ onToast }: { onToast: (msg: string, tone?: 'success' | 'error') => void }) {
  const [methods, setMethods] = useState<PaymentMethodConfig[]>([]);
  const [name, setName] = useState('');

  async function load() {
    try {
      const res = await apiFetch<{ methods: PaymentMethodConfig[] }>('/api/payment-methods');
      setMethods(res.methods);
    } catch {
      // ignore initial load error
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function handleAdd() {
    const trimmed = name.trim();
    if (trimmed.length < 2) return;
    try {
      await apiFetch('/api/payment-methods', { method: 'POST', body: JSON.stringify({ name: trimmed }) });
      setName('');
      onToast(`Payment method "${trimmed}" added.`, 'success');
      await load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to add payment method', 'error');
    }
  }

  return (
    <div className="space-y-2.5">
      <label className="block text-[13px] font-semibold text-slate-800">Configurable Payment Methods</label>
      <div className="flex flex-wrap gap-2 text-[12.5px]">
        {methods.map((m) => (
          <span key={m.id} className="px-2.5 py-1 rounded-md bg-slate-100 text-slate-800 border border-slate-200">
            {m.name}
          </span>
        ))}
      </div>
      <div className="flex gap-2 max-w-sm pt-1">
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Add method (e.g. SadaPay, Wire)"
          className="flex-1 px-3 py-1.5 text-[13px] border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
        />
        <button
          type="button"
          onClick={() => void handleAdd()}
          className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#172554] hover:bg-[#1E3A8A] text-white text-[12.5px] font-semibold rounded-lg cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" /> Add
        </button>
      </div>
    </div>
  );
}

const SEQUENCE_LABELS: Record<string, string> = {
  customer: 'Customer ID',
  employee: 'Employee ID',
  job_order: 'Job Order',
  invoice: 'Invoice',
  machine_slip: 'Machine Slip',
  payment: 'Payment Receipt',
  expense: 'Expense Voucher',
  purchase: 'Purchase Order',
  adjustment: 'Ledger Adjustment',
  supplier: 'Supplier ID',
  supplier_payment: 'Supplier Payment',
};

function formatPreviewSeq(s: DocumentSequence): string {
  const year = new Date().getFullYear();
  const nextVal = Number(s.last_value ?? 0) + 1;
  const num = String(nextVal).padStart(Number(s.padding || 4), '0');
  if (s.include_year === 1) {
    return `${s.prefix.toUpperCase()}${s.separator}${year}${s.separator}${num}`;
  }
  return `${s.prefix.toUpperCase()}${s.separator}${num}`;
}

function NumberingFormatsManager({ onToast }: { onToast: (msg: string, tone?: 'success' | 'error') => void }) {
  const [sequences, setSequences] = useState<DocumentSequence[]>([]);
  const [savingKey, setSavingKey] = useState<string | null>(null);

  async function load() {
    try {
      const res = await apiFetch<{ sequences: DocumentSequence[] }>('/api/sequences');
      setSequences(res.sequences);
    } catch {
      // ignore if user lacks permission
    }
  }

  useEffect(() => {
    void load();
  }, []);

  function updateLocal(seqKey: string, patch: Partial<DocumentSequence>) {
    setSequences((prev) => prev.map((s) => (s.seq_key === seqKey ? { ...s, ...patch } : s)));
  }

  async function saveSeq(s: DocumentSequence) {
    setSavingKey(s.seq_key);
    try {
      const res = await apiFetch<{ sequence: DocumentSequence }>(`/api/sequences/${s.seq_key}`, {
        method: 'PUT',
        body: JSON.stringify({
          prefix: s.prefix.toUpperCase(),
          padding: s.padding,
          separator: s.separator,
          include_year: s.include_year,
        }),
      });
      setSequences((prev) => prev.map((it) => (it.seq_key === s.seq_key ? res.sequence : it)));
      onToast(`Saved numbering format for ${SEQUENCE_LABELS[s.seq_key] || s.seq_key}.`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to save numbering format', 'error');
    } finally {
      setSavingKey(null);
    }
  }

  if (sequences.length === 0) return null;

  return (
    <div className="space-y-3">
      <div>
        <h3 className="text-[13.5px] font-semibold text-slate-900">Atomic Document Numbering Formats</h3>
        <p className="text-[12px] text-slate-500">
          Numbers increment atomically in SQLite, never duplicate under concurrent LAN users, and never reuse cancelled document IDs. Click <strong>Update</strong> on a row to save — changes apply only to newly created numbers.
        </p>
      </div>
      <div className="overflow-x-auto border border-slate-200 rounded-lg">
        <table className="w-full text-left border-collapse text-[12.5px]">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
              <th className="py-2 px-3">Document Type</th>
              <th className="py-2 px-3">Prefix</th>
              <th className="py-2 px-3">Separator</th>
              <th className="py-2 px-3">Digits</th>
              <th className="py-2 px-3">Include Year</th>
              <th className="py-2 px-3">Next Preview</th>
              <th className="py-2 px-3 text-right">Update</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {sequences.map((s) => (
              <tr key={s.seq_key}>
                <td className="py-2 px-3 font-medium text-slate-800 whitespace-nowrap">
                  {SEQUENCE_LABELS[s.seq_key] || s.seq_key}
                </td>
                <td className="py-2 px-3">
                  <input
                    type="text"
                    value={s.prefix}
                    onChange={(e) => updateLocal(s.seq_key, { prefix: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })}
                    className="w-20 px-2 py-1 font-mono border border-slate-300 rounded"
                  />
                </td>
                <td className="py-2 px-3">
                  <SearchableSelect
                    compact
                    value={s.separator}
                    onChange={(val) => updateLocal(s.seq_key, { separator: val as '-' | '/' | '' })}
                    ariaLabel={`Separator for ${SEQUENCE_LABELS[s.seq_key] || s.seq_key}`}
                    placeholder="None"
                    searchPlaceholder="Search..."
                    className="w-28"
                    options={[
                      { value: '-', label: 'Dash (-)' },
                      { value: '/', label: 'Slash (/)' },
                      { value: '', label: 'None' },
                    ]}
                  />
                </td>
                <td className="py-2 px-3">
                  <input
                    type="number"
                    min={3}
                    max={8}
                    value={s.padding}
                    onChange={(e) => updateLocal(s.seq_key, { padding: Number(e.target.value) })}
                    className="w-16 px-2 py-1 font-mono border border-slate-300 rounded"
                  />
                </td>
                <td className="py-2 px-3">
                  <input
                    type="checkbox"
                    checked={s.include_year === 1}
                    onChange={(e) => updateLocal(s.seq_key, { include_year: e.target.checked ? 1 : 0 })}
                    className="accent-[#1D4ED8]"
                  />
                </td>
                <td className="py-2 px-3 font-mono font-semibold text-[#1D4ED8] whitespace-nowrap">
                  {formatPreviewSeq(s)}
                </td>
                <td className="py-2 px-3 text-right">
                  <button
                    type="button"
                    disabled={savingKey === s.seq_key}
                    onClick={() => void saveSeq(s)}
                    className="px-2.5 py-1 text-[12px] font-medium bg-[#172554] hover:bg-[#1E3A8A] text-white rounded cursor-pointer disabled:opacity-50"
                  >
                    {savingKey === s.seq_key ? '...' : 'Apply'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function LanHostPanel({ onToast }: { onToast: (msg: string, tone?: 'success' | 'error') => void }) {
  const [lan, setLan] = useState<LanInfo | null>(null);

  useEffect(() => {
    apiFetch<LanInfo>('/api/system/lan-info').then(setLan).catch(() => {});
  }, []);

  function copyUrl(url: string) {
    navigator.clipboard?.writeText(url).then(
      () => onToast(`Copied ${url}`, 'success'),
      () => onToast('Unable to copy URL', 'error')
    );
  }

  if (!lan) return null;

  return (
    <div className="p-4 rounded-lg bg-blue-50 border border-blue-200 space-y-3 text-[13px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-semibold text-slate-900">
          <Network className="w-4 h-4 text-[#1D4ED8]" />
          LAN Host &amp; Multi-PC Connection Details
        </div>
        <span className="inline-flex items-center gap-1 text-[12px] font-medium text-emerald-700">
          <CheckCircle2 className="w-3.5 h-3.5" />
          Integrity: {lan.integrity.ok ? 'OK' : lan.integrity.status}
        </span>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-[12px]">
        <div>
          <span className="text-slate-500 block">Host Machine / OS</span>
          <span className="font-mono font-medium text-slate-900">{lan.hostname} ({lan.platform})</span>
        </div>
        <div>
          <span className="text-slate-500 block">Server Port / DB Size</span>
          <span className="font-mono font-medium text-slate-900">{lan.port} · {(lan.db_size_bytes / 1024).toFixed(1)} KB</span>
        </div>
        <div>
          <span className="text-slate-500 block">Local URL</span>
          <span className="font-mono font-medium text-[#1D4ED8]">{lan.local_url}</span>
        </div>
      </div>
      <div>
        <div className="text-[12px] font-medium text-slate-600 mb-1.5">Detected LAN URLs for Client Workstations:</div>
        <div className="flex flex-wrap gap-2">
          {(lan.lan_urls.length > 0 ? lan.lan_urls : [lan.local_url]).map((url) => (
            <button
              key={url}
              type="button"
              onClick={() => copyUrl(url)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white border border-slate-300 hover:border-[#1D4ED8] font-mono text-[12px] text-slate-800 cursor-pointer"
            >
              {url}
              <Copy className="w-3 h-3 text-slate-400" />
            </button>
          ))}
        </div>
      </div>
      <p className="text-[12px] text-slate-600 leading-relaxed">
        On client PCs in the same office network, open the LAN URL above in Chrome/Edge or launch <span className="font-mono">scripts/start-client-windows.bat</span>. Never share <span className="font-mono">{lan.db_path}</span> directly over Windows SMB file sharing.
      </p>
    </div>
  );
}

/* ==================== INDIVIDUAL EMPLOYEE DUTY SCHEDULES ==================== */
function EmployeeSchedulesManager({
  defaults,
  onToast,
}: {
  defaults: AttendanceSettingsConfig;
  onToast: (message: string, tone?: 'success' | 'error') => void;
}) {
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Employee | null>(null);
  const [saving, setSaving] = useState(false);
  const [schedForm, setSchedForm] = useState({
    custom_schedule_enabled: false,
    shift_start_time: defaults.officeStart,
    shift_end_time: defaults.officeEnd,
    break_duration_minutes: String(defaults.breakMinutes),
    grace_period_minutes: String(defaults.graceMinutes),
    standard_working_hours: String(defaults.standardHours),
  });

  async function loadEmployees() {
    setLoading(true);
    try {
      const res = await apiFetch<{ employees: Employee[] }>('/api/employees');
      setEmployees(res.employees || []);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load employees', 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadEmployees();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function openEditor(emp: Employee) {
    const resolved = resolveEmployeeDutySchedule(emp, defaults);
    setEditing(emp);
    setSchedForm({
      custom_schedule_enabled: resolved.isCustom,
      shift_start_time: resolved.officeStart,
      shift_end_time: resolved.officeEnd,
      break_duration_minutes: String(resolved.breakMinutes),
      grace_period_minutes: String(resolved.graceMinutes),
      standard_working_hours: String(resolved.standardHours),
    });
  }

  async function handleSaveSchedule(e: FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setSaving(true);
    try {
      await apiFetch(`/api/employees/${editing.id}/schedule`, {
        method: 'PUT',
        body: JSON.stringify({
          custom_schedule_enabled: schedForm.custom_schedule_enabled,
          shift_start_time: schedForm.custom_schedule_enabled ? schedForm.shift_start_time : '',
          shift_end_time: schedForm.custom_schedule_enabled ? schedForm.shift_end_time : '',
          break_duration_minutes: schedForm.custom_schedule_enabled ? Math.max(0, Number(schedForm.break_duration_minutes) || 0) : null,
          grace_period_minutes: schedForm.custom_schedule_enabled ? Math.max(0, Number(schedForm.grace_period_minutes) || 0) : null,
          standard_working_hours: schedForm.custom_schedule_enabled ? Math.max(1, Number(schedForm.standard_working_hours) || 8) : null,
        }),
      });
      onToast(`Duty schedule updated for ${editing.full_name}.`, 'success');
      setEditing(null);
      await loadEmployees();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update employee schedule', 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleResetToDefault(emp: Employee) {
    try {
      await apiFetch(`/api/employees/${emp.id}/schedule`, {
        method: 'PUT',
        body: JSON.stringify({
          custom_schedule_enabled: false,
          shift_start_time: '',
          shift_end_time: '',
          break_duration_minutes: null,
          grace_period_minutes: null,
          standard_working_hours: null,
        }),
      });
      onToast(`${emp.full_name} now uses company default duty timings.`, 'success');
      await loadEmployees();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to reset schedule', 'error');
    }
  }

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h3 className="text-[15.5px] font-semibold text-slate-900 flex items-center gap-2">
            <Users className="w-4 h-4 text-[#1D4ED8]" />
            Individual Employee Duty Schedules
          </h3>
          <p className="text-[12.5px] text-slate-500 mt-0.5">
            Assign custom shift timings to specific staff members when their duty hours differ from the company default ({formatTime12Hour(defaults.officeStart)} – {formatTime12Hour(defaults.officeEnd)}).
          </p>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-[13px]">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-600">
              <th className="py-2.5 px-5">Employee</th>
              <th className="py-2.5 px-3">Department</th>
              <th className="py-2.5 px-3">Schedule Mode</th>
              <th className="py-2.5 px-3">Duty Timings</th>
              <th className="py-2.5 px-3">Break / Grace</th>
              <th className="py-2.5 px-3">Std Hours</th>
              <th className="py-2.5 px-5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr>
                <td colSpan={7} className="py-8 text-center text-slate-500">Loading employees...</td>
              </tr>
            ) : employees.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-8 text-center text-slate-500">No employees found. Add employees in the Employees module first.</td>
              </tr>
            ) : (
              employees.map((emp) => {
                const sched = resolveEmployeeDutySchedule(emp, defaults);
                return (
                  <tr key={emp.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-5 whitespace-nowrap">
                      <div className="font-medium text-slate-900">{emp.full_name}</div>
                      <div className="text-[11.5px] font-mono text-slate-500">{emp.employee_code} · <span className="font-sans">{emp.designation}</span></div>
                    </td>
                    <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">{emp.department}</td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded text-[11.5px] font-semibold ${sched.isCustom ? 'bg-blue-50 text-[#1D4ED8] border border-blue-200' : 'bg-slate-100 text-slate-600 border border-slate-200'}`}>
                        {sched.isCustom ? 'Custom' : 'Default'}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[12.5px] whitespace-nowrap text-slate-800">
                      {formatTime12Hour(sched.officeStart)} – {formatTime12Hour(sched.officeEnd)}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[12px] text-slate-600 whitespace-nowrap">
                      {sched.breakMinutes}m / {sched.graceMinutes}m
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[12.5px] text-slate-700 whitespace-nowrap">
                      {sched.standardHours}h
                    </td>
                    <td className="py-2.5 px-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditor(emp)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] font-medium border border-slate-200 bg-white hover:bg-blue-50 hover:text-[#1D4ED8] hover:border-blue-200 rounded-lg cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" /> Configure
                        </button>
                        {sched.isCustom && (
                          <button
                            type="button"
                            onClick={() => void handleResetToDefault(emp)}
                            title="Reset to company default timings"
                            className="p-1.5 rounded-lg text-slate-400 hover:text-amber-700 hover:bg-amber-50 cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <Dialog
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        title={editing ? `Duty Schedule — ${editing.full_name}` : 'Duty Schedule'}
        maxWidthClass="max-w-lg"
      >
        {editing && (
          <form onSubmit={handleSaveSchedule} className="space-y-4">
            <label className="flex items-start gap-2.5 p-3 rounded-lg bg-slate-50 border border-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={schedForm.custom_schedule_enabled}
                onChange={(e) => setSchedForm({ ...schedForm, custom_schedule_enabled: e.target.checked })}
                className="mt-0.5 w-4 h-4 accent-[#1D4ED8]"
              />
              <div className="text-[12.5px]">
                <span className="font-semibold text-slate-900 block">Use custom duty timings for this employee</span>
                <span className="text-slate-500">
                  When unchecked, company default ({formatTime12Hour(defaults.officeStart)} – {formatTime12Hour(defaults.officeEnd)}, {defaults.graceMinutes}m grace, {defaults.standardHours}h) applies.
                </span>
              </div>
            </label>

            {schedForm.custom_schedule_enabled && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Shift Start Time</label>
                  <TimePicker12Hour
                    value={schedForm.shift_start_time}
                    onChange={(val) => setSchedForm({ ...schedForm, shift_start_time: val || defaults.officeStart })}
                    ariaLabel="Employee shift start time"
                    defaultHour="09"
                    defaultMinute="00"
                    defaultPeriod="AM"
                  />
                </div>
                <div>
                  <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Shift End Time</label>
                  <TimePicker12Hour
                    value={schedForm.shift_end_time}
                    onChange={(val) => setSchedForm({ ...schedForm, shift_end_time: val || defaults.officeEnd })}
                    ariaLabel="Employee shift end time"
                    defaultHour="05"
                    defaultMinute="00"
                    defaultPeriod="PM"
                  />
                </div>
                <div>
                  <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Break Duration (min)</label>
                  <input
                    type="number"
                    min={0}
                    max={480}
                    value={schedForm.break_duration_minutes}
                    onChange={(e) => setSchedForm({ ...schedForm, break_duration_minutes: e.target.value })}
                    className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Grace Period (min)</label>
                  <input
                    type="number"
                    min={0}
                    max={240}
                    value={schedForm.grace_period_minutes}
                    onChange={(e) => setSchedForm({ ...schedForm, grace_period_minutes: e.target.value })}
                    className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[12.5px] font-medium text-slate-700 mb-1">Standard Working Hours</label>
                  <input
                    type="number"
                    min={1}
                    max={24}
                    step={0.5}
                    value={schedForm.standard_working_hours}
                    onChange={(e) => setSchedForm({ ...schedForm, standard_working_hours: e.target.value })}
                    className="w-full px-3 py-2 text-[13px] font-mono border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="px-3.5 py-2 text-[13px] font-medium border border-slate-300 bg-white hover:bg-slate-50 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 text-[13px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg cursor-pointer disabled:opacity-60"
              >
                {saving ? 'Saving...' : 'Save Schedule'}
              </button>
            </div>
          </form>
        )}
      </Dialog>
    </div>
  );
}



