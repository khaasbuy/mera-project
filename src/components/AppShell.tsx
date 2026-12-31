import { useEffect, useState, type ReactNode } from 'react';
import {
  BarChart3,
  Bell,
  BookOpen,
  CalendarCheck2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  DatabaseBackup,
  FileSpreadsheet,
  HelpCircle,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Printer,
  Receipt,
  Search,
  Settings,
  Shield,
  ShoppingCart,
  Truck,
  UserCog,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { BrandMark, OfficialLogo } from './BrandMark';
import { Dialog } from './ui/Dialog';
import { apiFetch } from '../lib/api';
import { UI_THEME_OPTIONS, type UiThemeMode } from '../lib/uiTheme';
import type {
  AuthUser,
  CompanySettings,
  DashboardData,
  GlobalSearchResult,
  NavModuleId,
} from '../types/erp';

interface NavItem {
  id: NavModuleId;
  label: string;
  icon: typeof LayoutDashboard;
  group: 'Overview' | 'Sales & Press' | 'Finance' | 'Team & Supply' | 'System';
  requiresPermission?: string;
  requiresAnyPermission?: string[];
}

const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, group: 'Overview' },

  { id: 'customers', label: 'Customers', icon: Users, group: 'Sales & Press', requiresAnyPermission: ['customers.view', 'customers.manage', 'orders.manage'] },
  { id: 'job-orders', label: 'Job Orders', icon: ClipboardList, group: 'Sales & Press' },
  { id: 'products', label: 'Products & Categories', icon: Package, group: 'Sales & Press' },
  { id: 'machines', label: 'Machine Management', icon: Printer, group: 'Sales & Press' },

  { id: 'invoices', label: 'Invoices', icon: Receipt, group: 'Finance', requiresAnyPermission: ['invoices.manage', 'payments.manage', 'reports.view'] },
  { id: 'payments', label: 'Payments Received', icon: Wallet, group: 'Finance', requiresAnyPermission: ['payments.manage', 'invoices.manage', 'reports.view'] },
  { id: 'customer-ledger', label: 'Customer Ledger', icon: BookOpen, group: 'Finance', requiresAnyPermission: ['payments.manage', 'invoices.manage', 'reports.view'] },
  { id: 'expenses', label: 'Expenses', icon: FileSpreadsheet, group: 'Finance', requiresAnyPermission: ['expenses.manage', 'reports.view'] },
  { id: 'reports', label: 'Reports', icon: BarChart3, group: 'Finance', requiresPermission: 'reports.view' },

  { id: 'purchases', label: 'Purchases', icon: ShoppingCart, group: 'Team & Supply', requiresAnyPermission: ['expenses.manage', 'reports.view'] },
  { id: 'suppliers', label: 'Suppliers', icon: Truck, group: 'Team & Supply', requiresAnyPermission: ['expenses.manage', 'reports.view'] },
  { id: 'employees', label: 'Employees', icon: UserCog, group: 'Team & Supply', requiresAnyPermission: ['employees.manage', 'salaries.view'] },
  {
    id: 'attendance',
    label: 'Attendance',
    icon: CalendarCheck2,
    group: 'Team & Supply',
    requiresAnyPermission: ['attendance.manage', 'employees.manage', 'salaries.view'],
  },
  {
    id: 'salaries',
    label: 'Salary Management',
    icon: Wallet,
    group: 'Team & Supply',
    requiresPermission: 'salaries.view',
  },

  { id: 'settings', label: 'Settings', icon: Settings, group: 'System', requiresPermission: 'settings.manage' },
  { id: 'backups', label: 'Backup & Restore', icon: DatabaseBackup, group: 'System', requiresPermission: 'backups.manage' },
  { id: 'users', label: 'Users & Permissions', icon: Shield, group: 'System', requiresPermission: 'users.manage' },
];

const NAV_GROUPS: Array<NavItem['group']> = [
  'Overview',
  'Sales & Press',
  'Finance',
  'Team & Supply',
  'System',
];

const MODULE_TITLES: Record<NavModuleId, string> = {
  dashboard: 'Dashboard',
  customers: 'Customers',
  'customer-profile': 'Customer Profile',
  'job-orders': 'Job Orders',
  invoices: 'Invoices',
  payments: 'Payments Received',
  'customer-ledger': 'Customer Ledger',
  products: 'Products & Categories',
  machines: 'Machine Management',
  expenses: 'Expenses',
  purchases: 'Purchases',
  suppliers: 'Suppliers',
  employees: 'Employees',
  attendance: 'Attendance',
  salaries: 'Salary Management',
  reports: 'Reports',
  settings: 'Settings',
  backups: 'Backup & Restore',
  users: 'Users & Permissions',
};

const MODULE_GROUP_MAP: Record<NavModuleId, NavItem['group']> = {
  dashboard: 'Overview',
  customers: 'Sales & Press',
  'customer-profile': 'Sales & Press',
  'job-orders': 'Sales & Press',
  products: 'Sales & Press',
  machines: 'Sales & Press',
  invoices: 'Finance',
  payments: 'Finance',
  'customer-ledger': 'Finance',
  expenses: 'Finance',
  reports: 'Finance',
  purchases: 'Team & Supply',
  suppliers: 'Team & Supply',
  employees: 'Team & Supply',
  attendance: 'Team & Supply',
  salaries: 'Team & Supply',
  settings: 'System',
  backups: 'System',
  users: 'System',
};

const RESULT_TYPE_LABEL: Record<GlobalSearchResult['type'], string> = {
  customer: 'Customer',
  product: 'Product',
  job_order: 'Job Order',
  invoice: 'Invoice',
  machine_slip: 'Machine Slip',
  payment: 'Payment',
};

const SIDEBAR_COLLAPSED_KEY = 'usprintings_sidebar_collapsed';
const NAV_GROUPS_KEY = 'usprintings_nav_groups';

interface AppShellProps {
  activeModule: NavModuleId;
  onSelectModule: (id: NavModuleId) => void;
  onSelectSearchResult?: (result: GlobalSearchResult) => void;
  user: AuthUser;
  settings: Partial<CompanySettings>;
  notifications: DashboardData['notifications'];
  dbConnected: boolean;
  appVersion: string;
  uiMode: UiThemeMode;
  onChangeUiMode: (mode: UiThemeMode) => void;
  onLogout: () => void;
  children: ReactNode;
}

export function AppShell({
  activeModule,
  onSelectModule,
  onSelectSearchResult,
  user,
  settings,
  notifications,
  dbConnected,
  appVersion,
  uiMode,
  onChangeUiMode,
  onLogout,
  children,
}: AppShellProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1';
    } catch {
      return false;
    }
  });

  // Auto-collapse to icon rail in Compact Command mode, expand back in Executive/Light
  function handleSelectUiMode(mode: UiThemeMode) {
    onChangeUiMode(mode);
    if (mode === 'compact') {
      setSidebarCollapsed(true);
    } else if (uiMode === 'compact') {
      try {
        setSidebarCollapsed(localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1');
      } catch {
        setSidebarCollapsed(false);
      }
    }
  }

  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(() => {
    const defaults: Record<string, boolean> = {
      Overview: true,
      'Sales & Press': true,
      Finance: true,
      'Team & Supply': true,
      System: true,
    };
    try {
      const saved = localStorage.getItem(NAV_GROUPS_KEY);
      if (saved) {
        return { ...defaults, ...(JSON.parse(saved) as Record<string, boolean>) };
      }
    } catch {
      // ignore storage errors
    }
    return defaults;
  });

  // Always keep the active module's group expanded
  useEffect(() => {
    const group = MODULE_GROUP_MAP[activeModule];
    if (group && !expandedGroups[group]) {
      setExpandedGroups((prev) => ({ ...prev, [group]: true }));
    }
  }, [activeModule, expandedGroups]);

  function toggleSidebarCollapse() {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }

  function toggleGroup(group: string) {
    setExpandedGroups((prev) => {
      const next = { ...prev, [group]: !prev[group] };
      try {
        localStorage.setItem(NAV_GROUPS_KEY, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }

  // Global Search
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<GlobalSearchResult[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [liveConnected, setLiveConnected] = useState(dbConnected);

  useEffect(() => {
    setLiveConnected(dbConnected);
  }, [dbConnected]);

  useEffect(() => {
    let active = true;
    const ping = () => {
      fetch('/api/health', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error('offline'))))
        .then((d: { db_connected?: boolean }) => {
          if (active) setLiveConnected(Boolean(d.db_connected));
        })
        .catch(() => {
          if (active) setLiveConnected(false);
        });
    };
    const id = setInterval(ping, 30_000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);

  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 2) {
      setSearchResults([]);
      return;
    }
    setSearching(true);
    const t = setTimeout(() => {
      apiFetch<{ results: GlobalSearchResult[] }>(`/api/search?q=${encodeURIComponent(q)}`)
        .then((res) => setSearchResults(res.results || []))
        .catch(() => setSearchResults([]))
        .finally(() => setSearching(false));
    }, 240);
    return () => clearTimeout(t);
  }, [searchQuery]);

  const hasPerm = (code: string) =>
    user.role_name === 'Administrator' || user.permissions.includes(code);

  const visibleNavItems = NAV_ITEMS.filter((item) => {
    if (item.requiresPermission && !hasPerm(item.requiresPermission)) return false;
    if (item.requiresAnyPermission && !item.requiresAnyPermission.some(hasPerm)) return false;
    return true;
  });

  const initials =
    user.full_name
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((s) => s[0]?.toUpperCase() || '')
      .join('') || 'US';

  function handleNavClick(id: NavModuleId) {
    onSelectModule(id);
    setMobileMenuOpen(false);
  }

  function handleResultClick(r: GlobalSearchResult) {
    setSearchOpen(false);
    setMobileSearchOpen(false);
    setSearchQuery('');
    setSearchResults([]);
    onSelectSearchResult?.(r);
  }

  const activeGroup = MODULE_GROUP_MAP[activeModule];

  const searchDropdown = searchOpen && searchQuery.trim().length >= 2 && (
    <div className="absolute left-0 right-0 top-[calc(100%+6px)] bg-white dark:bg-[#111C33] border border-slate-200 dark:border-[#2E4673] rounded-xl shadow-xl overflow-hidden z-50 max-h-[360px] overflow-y-auto erp-scroll">
      <div className="px-3.5 py-2 border-b border-slate-100 dark:border-[#223559] bg-slate-50/80 dark:bg-[#162440] flex items-center justify-between text-[11.5px] text-slate-500 dark:text-slate-400">
        <span>
          {searching
            ? 'Searching...'
            : `${searchResults.length} match${searchResults.length === 1 ? '' : 'es'}`}
        </span>
        <button
          type="button"
          onClick={() => setSearchOpen(false)}
          className="hover:text-slate-800 dark:hover:text-slate-100 cursor-pointer font-medium"
        >
          Close
        </button>
      </div>
      {searchResults.length === 0 && !searching ? (
        <div className="px-4 py-6 text-center text-[13px] text-slate-500 dark:text-slate-400">
          No matching records found.
        </div>
      ) : (
        <div className="divide-y divide-slate-100 dark:divide-[#1C2E52]">
          {searchResults.map((r) => (
            <button
              key={`${r.type}-${r.id}`}
              type="button"
              onClick={() => handleResultClick(r)}
              className="w-full text-left px-3.5 py-2.5 hover:bg-[#EFF6FF] dark:hover:bg-[#1B2D4E] flex items-center justify-between gap-3 cursor-pointer transition-colors"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-[12px] font-semibold tabular-nums text-[#1D4ED8] dark:text-[#60A5FA] shrink-0">
                    {r.ref}
                  </span>
                  <span className="text-[13px] font-medium text-slate-900 dark:text-slate-100 truncate">
                    {r.title}
                  </span>
                </div>
                <div className="text-[11.5px] text-slate-500 dark:text-slate-400 truncate mt-0.5">{r.subtitle}</div>
              </div>
              <div className="text-right shrink-0">
                <div className="text-[11px] font-semibold text-[#1D4ED8] dark:text-[#60A5FA]">
                  {RESULT_TYPE_LABEL[r.type]}
                </div>
                {r.meta && (
                  <div className="text-[10.5px] text-slate-400 dark:text-slate-500 tabular-nums">{r.meta}</div>
                )}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );

  function renderSidebar(isMobile: boolean) {
    const isLightSidebar = uiMode === 'light';
    const isCompactMode = uiMode === 'compact';
    const collapsed = !isMobile && sidebarCollapsed;

    const sidebarBgClass = isLightSidebar
      ? 'bg-white text-slate-700 border-r border-slate-200 dark:bg-[#111C33] dark:text-slate-200 dark:border-[#223559]'
      : isCompactMode
        ? 'bg-[#0F1A3C] text-slate-200'
        : 'bg-[#172554] text-slate-200';

    const headerBorderClass = isLightSidebar
      ? 'border-b border-slate-200 dark:border-[#223559]'
      : 'border-b border-white/10';

    const footerClass = isLightSidebar
      ? 'border-t border-slate-200 bg-slate-50/80 text-slate-500 dark:border-[#223559] dark:bg-[#0D172B] dark:text-slate-400'
      : isCompactMode
        ? 'border-t border-white/10 bg-[#0B1430] text-slate-400'
        : 'border-t border-white/10 bg-[#111D44] text-slate-400';

    return (
      <div className={`flex flex-col h-full select-none transition-colors duration-150 ${sidebarBgClass}`}>
        {/* Brand Header */}
        <div
          className={`py-3.5 flex items-center shrink-0 ${headerBorderClass} ${
            collapsed ? 'px-2 justify-center' : 'px-4 justify-between gap-2'
          }`}
        >
          {collapsed ? (
            <button
              type="button"
              onClick={toggleSidebarCollapse}
              title="Expand sidebar"
              aria-label="Expand sidebar"
              className="w-10 h-10 p-1 rounded-xl bg-white hover:bg-slate-50 flex items-center justify-center shadow-sm ring-1 ring-slate-200/80 cursor-pointer transition-transform hover:scale-[1.04]"
            >
              <img
                src="/assets/aistudio/Site_Icon_US_Printings_84399596.png"
                alt="US Printings Logo"
                className="w-full h-full object-contain block select-none"
                draggable={false}
              />
            </button>
          ) : (
            <BrandMark
              height={34}
              light={!isLightSidebar}
              tagline={settings.tagline || 'Customized Printing Solutions'}
            />
          )}

          {isMobile && (
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="Close navigation menu"
              className={`p-1.5 rounded-lg cursor-pointer transition-colors ${
                isLightSidebar
                  ? 'text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:text-slate-300 dark:hover:text-white dark:hover:bg-white/10'
                  : 'text-slate-300 hover:text-white hover:bg-white/10'
              }`}
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>

        {/* Navigation Groups */}
        <nav
          aria-label="Main navigation"
          className={`flex-1 overflow-y-auto py-3.5 ${
            isLightSidebar ? 'erp-scroll' : 'erp-scroll-dark'
          } ${collapsed ? 'px-2 space-y-2' : 'px-3 space-y-3.5'}`}
        >
          {NAV_GROUPS.map((group) => {
            const items = visibleNavItems.filter((it) => it.group === group);
            if (items.length === 0) return null;
            const isOverview = group === 'Overview';
            const isExpanded = isOverview || collapsed || Boolean(expandedGroups[group]);

            return (
              <div key={group} className="space-y-1">
                {!isOverview && !collapsed && (
                  <button
                    type="button"
                    onClick={() => toggleGroup(group)}
                    aria-expanded={isExpanded}
                    className={`w-full flex items-center justify-between px-2.5 py-1 text-[10.5px] font-semibold tracking-[0.07em] uppercase transition-colors cursor-pointer rounded ${
                      isLightSidebar
                        ? 'text-slate-400 hover:text-[#172554] dark:text-blue-200/75 dark:hover:text-white'
                        : 'text-blue-200/70 hover:text-white'
                    }`}
                  >
                    <span>{group}</span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 transition-transform duration-150 ${
                        isExpanded ? 'rotate-0' : '-rotate-90'
                      }`}
                    />
                  </button>
                )}

                {!isOverview && collapsed && (
                  <div
                    className={`mx-2 my-1.5 border-t ${
                      isLightSidebar ? 'border-slate-200 dark:border-white/10' : 'border-white/10'
                    }`}
                    aria-hidden="true"
                  />
                )}

                {isExpanded && (
                  <div className="space-y-0.5">
                    {items.map((item) => {
                      const Icon = item.icon;
                      const isActive =
                        activeModule === item.id ||
                        (item.id === 'customers' && activeModule === 'customer-profile');

                      const activeClass = isLightSidebar
                        ? 'bg-[#EFF6FF] text-[#1D4ED8] font-semibold ring-1 ring-inset ring-[#DBEAFE] dark:bg-[#1D4ED8] dark:text-white dark:ring-0'
                        : 'bg-[#1D4ED8] text-white font-semibold shadow-[0_1px_2px_rgba(15,26,60,0.45),inset_0_1px_0_rgba(255,255,255,0.16)]';

                      const inactiveClass = isLightSidebar
                        ? 'text-slate-600 font-medium hover:text-[#172554] hover:bg-slate-100/80 dark:text-slate-200/90 dark:hover:text-white dark:hover:bg-white/[0.08]'
                        : 'text-slate-200/90 font-medium hover:text-white hover:bg-white/[0.08]';

                      const iconClass = isActive
                        ? isLightSidebar
                          ? 'text-[#1D4ED8] dark:text-white'
                          : 'text-white'
                        : isLightSidebar
                          ? 'text-slate-400 dark:text-blue-200/75'
                          : 'text-blue-200/75';

                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => handleNavClick(item.id)}
                          aria-current={isActive ? 'page' : undefined}
                          title={collapsed ? item.label : undefined}
                          className={`relative w-full flex items-center rounded-lg transition-all duration-150 cursor-pointer ${
                            isCompactMode ? 'text-[13px]' : 'text-[13.5px]'
                          } ${
                            collapsed ? 'justify-center p-2.5' : 'gap-3 px-3 py-2 text-left'
                          } ${isActive ? activeClass : inactiveClass}`}
                        >
                          {isActive && !collapsed && (
                            <span
                              aria-hidden="true"
                              className={`w-[3px] h-5 rounded-full absolute left-1 top-1/2 -translate-y-1/2 ${
                                isLightSidebar ? 'bg-[#1D4ED8] dark:bg-[#93C5FD]' : 'bg-[#93C5FD]'
                              }`}
                            />
                          )}
                          <Icon className={`w-[17px] h-[17px] shrink-0 transition-colors ${iconClass}`} />
                          {!collapsed && (
                            <span className="truncate whitespace-nowrap">{item.label}</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        {/* Sidebar Footer */}
        <div
          className={`text-[12px] shrink-0 ${footerClass} ${
            collapsed ? 'p-2 flex justify-center' : 'px-3.5 py-3 flex items-center justify-between gap-2'
          }`}
        >
          {!collapsed && (
            <div className="min-w-0">
              <div
                className={`font-semibold truncate ${
                  isLightSidebar ? 'text-[#172554] dark:text-slate-100' : 'text-slate-100'
                }`}
              >
                {settings.company_name || 'US PRINTINGS'}
              </div>
              <div
                className={`mt-0.5 truncate text-[11px] ${
                  isLightSidebar ? 'text-slate-500 dark:text-blue-200/80' : 'text-blue-200/80'
                }`}
              >
                Commercial ERP · {settings.currency || 'PKR'}
              </div>
            </div>
          )}
          {!isMobile && (
            <button
              type="button"
              onClick={toggleSidebarCollapse}
              title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              className={`p-2 rounded-lg cursor-pointer transition-colors shrink-0 ${
                isLightSidebar
                  ? 'text-slate-500 hover:text-[#172554] hover:bg-slate-200/70 dark:text-slate-300 dark:hover:text-white dark:hover:bg-white/10'
                  : 'text-slate-300 hover:text-white hover:bg-white/10'
              }`}
            >
              {collapsed ? (
                <PanelLeftOpen className="w-4 h-4" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen h-[100dvh] w-full flex overflow-hidden bg-[#F8FAFC] dark:bg-[#0B1220] transition-colors duration-150">
      {/* Desktop Collapsible Sidebar (adapts to Executive Navy / Light Studio / Compact Command) */}
      <aside
        className={`hidden lg:block shrink-0 h-full transition-[width] duration-200 ease-out ${
          uiMode === 'light' ? '' : 'border-r border-[#0F1A3C]'
        } ${sidebarCollapsed ? (uiMode === 'compact' ? 'w-[68px]' : 'w-[72px]') : uiMode === 'compact' ? 'w-[236px]' : 'w-[258px]'}`}
      >
        {renderSidebar(false)}
      </aside>

      {/* Mobile & Tablet Drawer Sidebar */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-[#0F1A3C]/60 backdrop-blur-[1px]"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 w-[272px] max-w-[84vw] h-full shadow-2xl">
            {renderSidebar(true)}
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0 h-full">
        {/* Top Navigation Bar */}
        <header className="shrink-0 bg-white dark:bg-[#111C33] border-b border-slate-200/90 dark:border-[#223559] px-3 sm:px-4 lg:px-6 relative z-30 transition-colors duration-150">
          <div className="h-[60px] flex items-center justify-between gap-2 sm:gap-3">
            <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Open navigation menu"
                className="lg:hidden p-2 -ml-1 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1B2D4E] cursor-pointer transition-colors shrink-0"
              >
                <Menu className="w-5 h-5" />
              </button>
              <OfficialLogo className="hidden sm:block lg:hidden h-6 w-auto" />
              <span aria-hidden="true" className="hidden sm:block lg:hidden h-5 w-px bg-slate-200 dark:bg-[#2E4673] shrink-0" />
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="hidden xl:inline text-[12.5px] font-medium text-slate-400 dark:text-slate-500 whitespace-nowrap">
                  {activeGroup}
                </span>
                <ChevronRight className="hidden xl:inline w-3.5 h-3.5 text-slate-300 dark:text-slate-600 shrink-0" />
                <h1 className="text-[15.5px] sm:text-[16.5px] font-semibold text-slate-900 dark:text-slate-100 truncate whitespace-nowrap tracking-tight">
                  {MODULE_TITLES[activeModule]}
                </h1>
              </div>
            </div>

            {/* Desktop/Tablet Global Search */}
            <div className="relative flex-1 max-w-md hidden sm:block">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onFocus={() => setSearchOpen(true)}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setSearchOpen(true);
                }}
                aria-label="Global search"
                placeholder="Search customer, JO#, invoice#, slip#, receipt#..."
                className="w-full pl-9 pr-3 py-2 text-[13px] bg-slate-50/90 dark:bg-[#0D172B] border border-slate-200 dark:border-[#2E4673] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-lg focus:outline-none focus:bg-white dark:focus:bg-[#0D172B] focus:border-[#1D4ED8] focus:ring-2 focus:ring-[#1D4ED8]/15 transition-all"
              />
              {searchDropdown}
            </div>

            <div className="flex items-center gap-0.5 sm:gap-1.5 shrink-0">
              {/* 3-Mode Master UI Theme Switcher */}
              <div
                role="group"
                aria-label="Interface layout mode"
                className="hidden xl:flex items-center bg-slate-100/90 dark:bg-[#162440] border border-slate-200/90 dark:border-[#2E4673] rounded-lg p-0.5 gap-0.5 shrink-0 mr-1"
              >
                {UI_THEME_OPTIONS.map((opt) => {
                  const active = uiMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handleSelectUiMode(opt.id)}
                      title={opt.description}
                      aria-pressed={active}
                      className={`px-2.5 py-1 text-[11.5px] font-semibold rounded-md transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                        active
                          ? 'bg-[#172554] text-white shadow-sm dark:bg-[#1D4ED8]'
                          : 'text-slate-600 hover:text-[#172554] dark:text-slate-300 dark:hover:text-white'
                      }`}
                    >
                      {opt.shortLabel}
                    </button>
                  );
                })}
              </div>

              {/* Mobile Search Toggle */}
              <button
                type="button"
                onClick={() => {
                  setMobileSearchOpen((o) => !o);
                  setNotifOpen(false);
                }}
                aria-label="Toggle search"
                className="sm:hidden p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#1B2D4E] transition-colors cursor-pointer"
              >
                <Search className="w-[18px] h-[18px]" />
              </button>

              {/* Notifications */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setNotifOpen((o) => !o)}
                  aria-label="View notifications"
                  className="relative p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#1B2D4E] transition-colors cursor-pointer"
                >
                  <Bell className="w-[18px] h-[18px]" />
                  {notifications.length > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-[16px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold flex items-center justify-center ring-2 ring-white dark:ring-[#111C33] tabular-nums">
                      {notifications.length > 9 ? '9+' : notifications.length}
                    </span>
                  )}
                </button>
                {notifOpen && (
                  <div className="fixed sm:absolute right-3 sm:right-0 top-[62px] sm:top-[calc(100%+8px)] w-[330px] max-w-[calc(100vw-24px)] bg-white dark:bg-[#111C33] border border-slate-200 dark:border-[#2E4673] rounded-xl shadow-xl overflow-hidden z-50 erp-modal-panel">
                    <div className="px-4 py-3 border-b border-slate-100 dark:border-[#223559] flex items-center justify-between bg-slate-50/70 dark:bg-[#162440]">
                      <span className="text-[13px] font-semibold text-slate-900 dark:text-slate-100">
                        Alerts &amp; Notifications ({notifications.length})
                      </span>
                      <button
                        type="button"
                        onClick={() => setNotifOpen(false)}
                        className="text-[12px] text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-white cursor-pointer font-medium"
                      >
                        Close
                      </button>
                    </div>
                    <div className="divide-y divide-slate-100 dark:divide-[#1C2E52] max-h-[300px] overflow-y-auto erp-scroll">
                      {notifications.length === 0 ? (
                        <div className="px-4 py-6 text-center text-[13px] text-slate-500 dark:text-slate-400">
                          No active alerts right now.
                        </div>
                      ) : (
                        notifications.map((n) => (
                          <div key={n.id} className="px-4 py-3 hover:bg-slate-50 dark:hover:bg-[#162440]">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[13px] font-medium text-slate-900 dark:text-slate-100 truncate">
                                {n.title}
                              </span>
                              <span
                                className={`text-[11px] font-semibold shrink-0 ${
                                  n.severity === 'urgent'
                                    ? 'text-rose-700 dark:text-rose-400'
                                    : n.severity === 'warning'
                                    ? 'text-amber-700 dark:text-amber-400'
                                    : 'text-[#1D4ED8] dark:text-blue-400'
                                }`}
                              >
                                {n.severity === 'urgent'
                                  ? 'Urgent'
                                  : n.severity === 'warning'
                                  ? 'Action'
                                  : 'Info'}
                              </span>
                            </div>
                            <p className="text-[12px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                              {n.detail}
                            </p>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>

              {hasPerm('settings.manage') && (
                <button
                  type="button"
                  onClick={() => onSelectModule('settings')}
                  aria-label="Open settings"
                  title="Settings"
                  className="hidden sm:inline-flex p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#1B2D4E] transition-colors cursor-pointer"
                >
                  <Settings className="w-[18px] h-[18px]" />
                </button>
              )}

              <button
                type="button"
                onClick={() => setHelpOpen(true)}
                aria-label="Open help guide"
                title="Quick guide"
                className="hidden sm:inline-flex p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-[#1B2D4E] transition-colors cursor-pointer"
              >
                <HelpCircle className="w-[18px] h-[18px]" />
              </button>

              <div className="h-6 w-px bg-slate-200 dark:bg-[#2E4673] mx-1 hidden md:block" aria-hidden="true" />

              <div className="hidden md:flex items-center gap-2.5 pr-1">
                <div className="w-8 h-8 rounded-full bg-gradient-to-br from-[#172554] to-[#1D4ED8] text-white text-[12px] font-semibold flex items-center justify-center shrink-0 ring-2 ring-slate-100 dark:ring-[#223559]">
                  {initials}
                </div>
                <div className="leading-tight">
                  <div className="text-[13px] font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {user.full_name}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    {user.role_name}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={onLogout}
                aria-label="Sign out"
                className="flex items-center gap-1.5 px-2 sm:px-3 py-1.5 text-[13px] font-medium text-slate-700 dark:text-slate-300 hover:text-rose-700 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <LogOut className="w-4 h-4" />
                <span className="hidden md:inline">Logout</span>
              </button>
            </div>
          </div>

          {/* Expandable Mobile Global Search Bar */}
          {mobileSearchOpen && (
            <div className="sm:hidden pb-3 pt-0.5 relative">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  autoFocus
                  value={searchQuery}
                  onFocus={() => setSearchOpen(true)}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setSearchOpen(true);
                  }}
                  aria-label="Mobile global search"
                  placeholder="Search customer, JO#, invoice#, slip#..."
                  className="w-full pl-9 pr-3 py-2 text-[13.5px] bg-slate-50 dark:bg-[#0D172B] border border-slate-300 dark:border-[#2E4673] text-slate-900 dark:text-slate-100 rounded-lg focus:outline-none focus:bg-white dark:focus:bg-[#0D172B] focus:border-[#1D4ED8]"
                />
                {searchDropdown}
              </div>
            </div>
          )}
        </header>

        {/* Scrollable Workspace Content */}
        <main
          className="erp-workspace flex-1 overflow-y-auto erp-scroll p-2.5 sm:p-3.5 lg:p-4 min-w-0 bg-[#F8FAFC] dark:bg-[#0B1220] transition-colors duration-150"
          onClick={() => {
            if (notifOpen) setNotifOpen(false);
            if (searchOpen) setSearchOpen(false);
          }}
        >
          {children}
        </main>

        {/* Compact Bottom Status Bar */}
        <footer className="h-[34px] shrink-0 bg-white dark:bg-[#111C33] border-t border-slate-200 dark:border-[#223559] px-3 sm:px-4 lg:px-6 flex items-center justify-between gap-3 text-[11.5px] sm:text-[12px] text-slate-500 dark:text-slate-400 transition-colors duration-150">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0 truncate">
            <span className="font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap truncate">
              {liveConnected ? 'Connected · SQLite Database' : 'Reconnecting to database...'}
            </span>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-600 hidden sm:inline">·</span>
            <span className="truncate hidden sm:inline">
              {user.username} ({user.role_name})
            </span>
          </div>
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <span className="font-mono">v{appVersion}</span>
            <span aria-hidden="true" className="text-slate-300 dark:text-slate-600 hidden sm:inline">·</span>
            <span
              className={`hidden sm:inline font-medium ${
                liveConnected ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'
              }`}
            >
              {liveConnected ? 'Ready' : 'Retrying'}
            </span>
          </div>
        </footer>
      </div>

      <Dialog
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        title="US Printings ERP — Quick Guide"
        description="Printing Press Management System"
      >
        <div className="space-y-4 text-[13.5px] text-slate-700 dark:text-slate-300 leading-relaxed">
          <div className="pb-3 border-b border-slate-200 dark:border-[#223559] flex items-center justify-between gap-3">
            <OfficialLogo className="h-9 w-auto" />
            <span className="text-[11.5px] font-mono text-slate-500 dark:text-slate-400 shrink-0">v{appVersion}</span>
          </div>
          <div>
            <h3 className="font-semibold text-slate-900 dark:text-slate-100 mb-1">First-Time Setup (4 Steps)</h3>
            <p>
              1. Verify company name, phone, and currency in <strong>Settings</strong>. 2. Add printing presses and standard products under <strong>Machines</strong> and <strong>Products</strong>. 3. Add your clients under <strong>Customers</strong>. 4. Start creating Job Orders, A5 Machine Slips, Invoices, and Payments.
            </p>
          </div>
          <div>
            <h3 className="font-semibold text-slate-900 dark:text-slate-100 mb-1">Core Printing Workflow</h3>
            <p>
              Customer → Multi-item Job Order → Send to Machine (generates standard A5 Machine Slip with zero pricing) → Create Invoice (duplicate-guarded) → Record Payment → Authoritative Customer Ledger.
            </p>
          </div>
          <div>
            <h3 className="font-semibold text-slate-900 dark:text-slate-100 mb-1">Global Search &amp; Navigation</h3>
            <p>
              Use the top search bar from any screen to jump directly to Customers, Job Orders, Invoices, Machine Slips, Payment Receipts, or Products. You can also collapse the sidebar to a compact icon rail for extra workspace width.
            </p>
          </div>
          <div>
            <h3 className="font-semibold text-slate-900 dark:text-slate-100 mb-1">Standard A5 Machine Slips</h3>
            <p>
              Machine Production Slips format cleanly on standard A5 paper (148 × 210 mm) with high-contrast navy headings, production checklists, operator signatures, and zero prices, rates, totals, balances, or payment details. All other invoices and reports remain standard A4.
            </p>
          </div>
          <div className="pt-2 flex justify-end">
            <button
              type="button"
              onClick={() => setHelpOpen(false)}
              className="px-4 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-medium rounded-lg cursor-pointer transition-colors"
            >
              Got it
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
