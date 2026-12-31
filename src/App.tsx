import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import { AppShell } from './components/AppShell';
import { AttendanceView } from './components/AttendanceView';
import { AuthScreen } from './components/AuthScreen';
import { BackupsView, UsersPermissionsView } from './components/BackupUsersViews';
import { CustomerProfileView } from './components/CustomerProfileView';
import { CustomersView } from './components/CustomersView';
import { DashboardView } from './components/DashboardView';
import {
  EmployeesView,
  ExpensesView,
  SuppliersAndPurchasesView,
} from './components/ErpOperationsViews';
import { ReportsView } from './components/ReportsView';
import {
  CustomerLedgerView,
  InvoicesView,
  PaymentsView,
} from './components/InvoicesPaymentsView';
import { JobOrdersView } from './components/JobOrdersView';
import { MachinesView, ProductsView } from './components/MachinesProductsView';
import { PrintRoot } from './components/PrintRoot';
import { SettingsView } from './components/SettingsView';
import { StartupSplash } from './components/StartupSplash';
import { apiFetch, setAuthToken, setUnauthorizedHandler } from './lib/api';
import {
  applyUiThemeMode,
  readStoredUiThemeMode,
  type UiThemeMode,
} from './lib/uiTheme';
import type {
  AuthUser,
  CompanySettings,
  DashboardData,
  GlobalSearchResult,
  NavModuleId,
} from './types/erp';

const DEFAULT_SETTINGS: CompanySettings = {
  company_name: 'US PRINTINGS',
  tagline: 'Customized Printing Solutions',
  logo_url: '',
  address: '',
  phone: '',
  whatsapp: '',
  email: '',
  ntn_number: '',
  invoice_footer: '',
  currency: 'PKR',
  date_format: 'DD MMM YYYY',
  prefix_customer: 'CUST',
  prefix_job_order: 'JO',
  prefix_invoice: 'INV',
  prefix_payment: 'REC',
  prefix_expense: 'EXP',
  prefix_purchase: 'PO',
  prefix_machine_slip: 'MS',
  prefix_adjustment: 'ADJ',
  prefix_supplier_payment: 'SPY',
  theme: 'light',
  default_printer: '',
  db_mode: 'SQLite Central Service (LAN-Ready)',
  lan_server_port: '3000',
  attendance_office_start: '09:00',
  attendance_office_end: '17:00',
  attendance_break_minutes: '0',
  attendance_grace_minutes: '15',
  attendance_standard_hours: '8',
};

interface AuthStatus {
  setupRequired: boolean;
  hasUsers: boolean;
  companyName: string;
  tagline: string;
  currency: string;
}

export default function App() {
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [activeModule, setActiveModule] = useState<NavModuleId>('dashboard');
  const [selectedCustomerId, setSelectedCustomerId] = useState<number | null>(null);
  const [deepLinkOrderId, setDeepLinkOrderId] = useState<number | null>(null);
  const [deepLinkSlipId, setDeepLinkSlipId] = useState<number | null>(null);
  const [deepLinkInvoiceId, setDeepLinkInvoiceId] = useState<number | null>(null);
  const [settings, setSettings] = useState<CompanySettings>(DEFAULT_SETTINGS);
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(false);
  const [dbConnected, setDbConnected] = useState(true);
  const [appVersion, setAppVersion] = useState('3.0.0');
  const [startupState, setStartupState] = useState<{
    percent: number;
    message: string;
    detail: string;
    error: string | null;
  }>({
    percent: 20,
    message: 'Initializing Application',
    detail: 'Secure Local SQLite Engine',
    error: null,
  });
  const [toast, setToast] = useState<{ message: string; tone: 'success' | 'error' } | null>(null);
  const [theme] = useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem('usprintings_theme') === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });
  const [uiMode, setUiMode] = useState<UiThemeMode>(() => readStoredUiThemeMode());

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem('usprintings_theme', theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  useEffect(() => {
    applyUiThemeMode(uiMode);
  }, [uiMode]);

  const [triggers, setTriggers] = useState({
    customer: 0,
    order: 0,
    invoice: 0,
    payment: 0,
    expense: 0,
    employee: 0,
  });

  const showToast = useCallback((message: string, tone: 'success' | 'error' = 'success') => {
    setToast({ message, tone });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  const refreshAuthStatus = useCallback(async () => {
    setStartupState({
      percent: 45,
      message: 'Connecting to Local Database',
      detail: 'Checking SQLite Health',
      error: null,
    });
    try {
      const health = await apiFetch<{ ok: boolean; db_connected: boolean; app_version: string }>('/api/health');
      setDbConnected(health.db_connected);
      setAppVersion(health.app_version || '3.0.0');
      if (!health.ok || !health.db_connected) {
        throw new Error('The local SQLite database is currently unavailable.');
      }

      setStartupState({
        percent: 78,
        message: 'Loading Business Modules',
        detail: 'Preparing Workspace Security',
        error: null,
      });

      const status = await apiFetch<AuthStatus>('/api/auth/status');

      setStartupState({
        percent: 100,
        message: 'Application Ready',
        detail: 'Opening Workspace',
        error: null,
      });
      setAuthStatus(status);
      window.usPrintingsDesktop?.notifyAppReady?.();
    } catch (err) {
      setDbConnected(false);
      setStartupState({
        percent: 45,
        message: 'Unable to Connect',
        detail: 'Database or server error',
        error:
          err instanceof Error
            ? err.message
            : 'Unable to reach the local ERP backend or SQLite database.',
      });
      window.usPrintingsDesktop?.notifyAppReady?.();
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthToken(null);
      setUser(null);
      void refreshAuthStatus();
    });
    void refreshAuthStatus();
  }, [refreshAuthStatus]);

  const loadWorkspaceData = useCallback(async () => {
    setDashboardLoading(true);
    try {
      const [dashRes, settingsRes] = await Promise.all([
        apiFetch<DashboardData>('/api/dashboard'),
        apiFetch<{ settings: CompanySettings }>('/api/settings'),
      ]);
      setDashboard(dashRes);
      setSettings((prev) => ({ ...prev, ...settingsRes.settings }));
      setDbConnected(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load workspace data', 'error');
    } finally {
      setDashboardLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    if (user) {
      void loadWorkspaceData();
    }
  }, [user, loadWorkspaceData]);

  async function handleLogout() {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore logout network errors
    }
    setAuthToken(null);
    setUser(null);
    setActiveModule('dashboard');
    await refreshAuthStatus();
  }

  function handleOpenProfile(customerId: number) {
    setSelectedCustomerId(customerId);
    setActiveModule('customer-profile');
  }

  function handleOpenOrder(orderId: number) {
    setDeepLinkOrderId(orderId);
    setActiveModule('job-orders');
  }

  function handleOpenSlip(slipId: number) {
    setDeepLinkSlipId(slipId);
    setActiveModule('job-orders');
  }

  function handleOpenInvoice(invoiceId: number) {
    setDeepLinkInvoiceId(invoiceId);
    setActiveModule('invoices');
  }

  function handleSearchResult(r: GlobalSearchResult) {
    switch (r.type) {
      case 'customer':
        handleOpenProfile(r.id);
        break;
      case 'job_order':
        handleOpenOrder(r.id);
        break;
      case 'invoice':
        handleOpenInvoice(r.id);
        break;
      case 'machine_slip':
        handleOpenSlip(r.id);
        break;
      case 'payment':
        setActiveModule('payments');
        break;
      case 'product':
        setActiveModule('products');
        break;
    }
  }

  function handleQuickAction(
    action: 'add-customer' | 'new-order' | 'new-invoice' | 'record-payment' | 'add-expense' | 'add-employee'
  ) {
    switch (action) {
      case 'add-customer':
        setActiveModule('customers');
        setTriggers((p) => ({ ...p, customer: p.customer + 1 }));
        break;
      case 'new-order':
        setActiveModule('job-orders');
        setTriggers((p) => ({ ...p, order: p.order + 1 }));
        break;
      case 'new-invoice':
        setActiveModule('invoices');
        setTriggers((p) => ({ ...p, invoice: p.invoice + 1 }));
        break;
      case 'record-payment':
        setActiveModule('payments');
        setTriggers((p) => ({ ...p, payment: p.payment + 1 }));
        break;
      case 'add-expense':
        setActiveModule('expenses');
        setTriggers((p) => ({ ...p, expense: p.expense + 1 }));
        break;
      case 'add-employee':
        setActiveModule('employees');
        setTriggers((p) => ({ ...p, employee: p.employee + 1 }));
        break;
    }
  }

  const canViewSalaries =
    Boolean(user) &&
    (user!.role_name === 'Administrator' || user!.permissions.includes('salaries.view'));

  const canEditSalaries =
    Boolean(user) &&
    (user!.role_name === 'Administrator' ||
      user!.permissions.includes('salaries.edit') ||
      user!.permissions.includes('salaries.approve'));

  const canApproveSalaries =
    Boolean(user) &&
    (user!.role_name === 'Administrator' || user!.permissions.includes('salaries.approve'));

  const canManageEmployees =
    Boolean(user) &&
    (user!.role_name === 'Administrator' || user!.permissions.includes('employees.manage'));

  const canManageLeaves =
    Boolean(user) &&
    (user!.role_name === 'Administrator' ||
      user!.permissions.includes('leaves.manage') ||
      user!.permissions.includes('employees.manage'));

  const canManageOvertime =
    Boolean(user) &&
    (user!.role_name === 'Administrator' ||
      user!.permissions.includes('overtime.manage') ||
      user!.permissions.includes('employees.manage'));

  const canManageAttendance =
    Boolean(user) &&
    (user!.role_name === 'Administrator' ||
      user!.permissions.includes('attendance.manage') ||
      user!.permissions.includes('employees.manage') ||
      canViewSalaries);

  if (!authStatus) {
    return (
      <StartupSplash
        percent={startupState.percent}
        message={startupState.message}
        detail={startupState.detail}
        version={appVersion}
        error={startupState.error}
        onRetry={() => {
          void refreshAuthStatus();
        }}
      />
    );
  }

  if (!user) {
    return (
      <AuthScreen
        setupRequired={authStatus.setupRequired}
        companyName={authStatus.companyName}
        tagline={authStatus.tagline}
        onRefreshAuthStatus={refreshAuthStatus}
        onAuthenticated={(authenticatedUser) => {
          setUser(authenticatedUser);
          setActiveModule('dashboard');
        }}
      />
    );
  }

  return (
    <>
      <AppShell
        activeModule={activeModule}
        onSelectModule={(mod) => setActiveModule(mod)}
        onSelectSearchResult={handleSearchResult}
        user={user}
        settings={settings}
        notifications={dashboard?.notifications || []}
        dbConnected={dbConnected}
        appVersion={appVersion}
        uiMode={uiMode}
        onChangeUiMode={setUiMode}
        onLogout={handleLogout}
      >
        {activeModule === 'dashboard' && (
          <DashboardView
            data={dashboard}
            loading={dashboardLoading}
            settings={settings}
            theme={theme}
            uiMode={uiMode}
            onNavigate={setActiveModule}
            onQuickAction={handleQuickAction}
          />
        )}

        {activeModule === 'customers' && (
          <CustomersView
            settings={settings}
            onOpenProfile={handleOpenProfile}
            onDataChanged={loadWorkspaceData}
            openAddTrigger={triggers.customer}
            onToast={showToast}
          />
        )}

        {activeModule === 'customer-profile' && selectedCustomerId !== null && (
          <CustomerProfileView
            customerId={selectedCustomerId}
            settings={settings}
            onBack={() => setActiveModule('customers')}
            onToast={showToast}
            onOpenOrder={handleOpenOrder}
            onOpenInvoice={handleOpenInvoice}
          />
        )}

        {activeModule === 'job-orders' && (
          <JobOrdersView
            settings={settings}
            onDataChanged={loadWorkspaceData}
            onToast={showToast}
            openAddTrigger={triggers.order}
            initialOrderId={deepLinkOrderId}
            initialSlipId={deepLinkSlipId}
            onClearDeepLink={() => {
              setDeepLinkOrderId(null);
              setDeepLinkSlipId(null);
            }}
            onOpenInvoice={handleOpenInvoice}
          />
        )}

        {activeModule === 'invoices' && (
          <InvoicesView
            settings={settings}
            onDataChanged={loadWorkspaceData}
            onToast={showToast}
            openAddTrigger={triggers.invoice}
            initialInvoiceId={deepLinkInvoiceId}
            onClearDeepLink={() => setDeepLinkInvoiceId(null)}
          />
        )}

        {activeModule === 'payments' && (
          <PaymentsView
            settings={settings}
            onDataChanged={loadWorkspaceData}
            onToast={showToast}
            openAddTrigger={triggers.payment}
          />
        )}

        {activeModule === 'customer-ledger' && (
          <CustomerLedgerView
            settings={settings}
            onToast={showToast}
            onDataChanged={loadWorkspaceData}
          />
        )}

        {activeModule === 'products' && (
          <ProductsView settings={settings} onToast={showToast} />
        )}

        {activeModule === 'machines' && (
          <MachinesView settings={settings} onToast={showToast} onOpenOrder={handleOpenOrder} />
        )}

        {activeModule === 'expenses' && (
          <ExpensesView
            settings={settings}
            onDataChanged={loadWorkspaceData}
            onToast={showToast}
            openAddTrigger={triggers.expense}
          />
        )}

        {activeModule === 'purchases' && (
          <SuppliersAndPurchasesView mode="purchases" settings={settings} onToast={showToast} onDataChanged={loadWorkspaceData} />
        )}

        {activeModule === 'suppliers' && (
          <SuppliersAndPurchasesView mode="suppliers" settings={settings} onToast={showToast} onDataChanged={loadWorkspaceData} />
        )}

        {activeModule === 'employees' && (
          <EmployeesView
            mode="employees"
            settings={settings}
            onToast={showToast}
            openAddTrigger={triggers.employee}
            canViewSalaries={canViewSalaries}
            canManageAttendance={canManageAttendance}
            canManageEmployees={canManageEmployees}
            canManageLeaves={canManageLeaves}
            canManageOvertime={canManageOvertime}
            canEditSalaries={canEditSalaries}
            canApproveSalaries={canApproveSalaries}
          />
        )}

        {activeModule === 'attendance' && (
          <AttendanceView
            settings={settings}
            onToast={showToast}
            canManageAttendance={canManageAttendance}
          />
        )}

        {activeModule === 'salaries' && (
          <EmployeesView
            mode="salaries"
            settings={settings}
            onToast={showToast}
            canViewSalaries={canViewSalaries}
            canManageAttendance={canManageAttendance}
            canManageEmployees={canManageEmployees}
            canManageLeaves={canManageLeaves}
            canManageOvertime={canManageOvertime}
            canEditSalaries={canEditSalaries}
            canApproveSalaries={canApproveSalaries}
          />
        )}

        {activeModule === 'reports' && (
          <ReportsView
            dashboard={dashboard}
            settings={settings}
            onToast={showToast}
            onOpenInvoice={handleOpenInvoice}
            onOpenCustomer={handleOpenProfile}
          />
        )}

        {activeModule === 'settings' && (
          <SettingsView
            settings={settings}
            uiMode={uiMode}
            onChangeUiMode={setUiMode}
            onSettingsSaved={(updated) => setSettings(updated)}
            onToast={showToast}
          />
        )}

        {activeModule === 'backups' && (
          <BackupsView onToast={showToast} onDataChanged={() => void loadWorkspaceData()} />
        )}

        {activeModule === 'users' && (
          <UsersPermissionsView currentUser={user} onToast={showToast} />
        )}
      </AppShell>

      {/* Non-blocking Toast Banner */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-12 right-5 z-[60] max-w-[420px] pl-3.5 pr-2.5 py-2.5 rounded-xl shadow-xl border text-[13px] font-medium flex items-center gap-2.5 erp-modal-panel ${
            toast.tone === 'error'
              ? 'bg-rose-950 text-white border-rose-700/80'
              : 'bg-[#172554] text-white border-blue-400/40'
          }`}
        >
          {toast.tone === 'error' ? (
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          )}
          <span className="flex-1 leading-snug">{toast.message}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss notification"
            className="p-1 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 cursor-pointer transition-colors shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <PrintRoot />
    </>
  );
}
