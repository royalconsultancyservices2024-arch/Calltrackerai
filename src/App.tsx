import React, { useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Users,
  Building2,
  PhoneCall,
  MapPin,
  Navigation,
  Clock,
  CalendarOff,
  Wallet,
  BarChart3,
  ShieldCheck,
  Settings,
  Smartphone,
  Bell,
  Sun,
  Moon,
  LogOut,
  Menu,
  X,
} from 'lucide-react';
import { onAuthStateChanged } from 'firebase/auth';
import { auth, logOutFirebase } from './lib/firebase.ts';
import { apiRequest, setMemoryToken, getMemoryToken } from './lib/api.ts';
import type { AuthUser, NavSection, NotificationItem } from './types.ts';
import { LoginView } from './components/LoginView.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { EmployeesView } from './components/EmployeesView.tsx';
import { CustomersView } from './components/CustomersView.tsx';
import { CallsView } from './components/CallsView.tsx';
import { VisitsView } from './components/VisitsView.tsx';
import { TrackingView } from './components/TrackingView.tsx';
import { AttendanceView } from './components/AttendanceView.tsx';
import { LeavesView } from './components/LeavesView.tsx';
import { SalaryView } from './components/SalaryView.tsx';
import { ReportsView } from './components/ReportsView.tsx';
import { RolesView } from './components/RolesView.tsx';
import { SettingsView } from './components/SettingsView.tsx';
import { MobileDocsView } from './components/MobileDocsView.tsx';
import { ToastBanner } from './components/ui/Primitives.tsx';

const NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  icon: React.FC<{ className?: string }>;
  permModule?: string;
}> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, permModule: 'dashboard' },
  { id: 'employees', label: 'Employees', icon: Users, permModule: 'employees' },
  { id: 'customers', label: 'PACS Management', icon: Building2, permModule: 'customers' },
  { id: 'calls', label: 'PACS Call Logs', icon: PhoneCall, permModule: 'calls' },
  { id: 'visits', label: 'PACS Visits', icon: MapPin, permModule: 'visits' },
  { id: 'tracking', label: 'Live GPS Tracking', icon: Navigation, permModule: 'tracking' },
  { id: 'attendance', label: 'Attendance', icon: Clock, permModule: 'attendance' },
  { id: 'leaves', label: 'Leave Requests', icon: CalendarOff, permModule: 'leaves' },
  { id: 'salary', label: 'Salary & Payroll', icon: Wallet, permModule: 'salary' },
  { id: 'reports', label: 'Reports & Export', icon: BarChart3, permModule: 'reports' },
  { id: 'roles', label: 'Roles & Sessions', icon: ShieldCheck, permModule: 'roles' },
  { id: 'settings', label: 'Settings & Audit', icon: Settings },
  { id: 'mobile', label: 'Mobile & API Docs', icon: Smartphone },
];

export default function App() {
  const [dark, setDark] = useState<boolean>(() => {
    try {
      return localStorage.getItem('ct_theme') === 'dark';
    } catch {
      return false;
    }
  });
  const [user, setUser] = useState<AuthUser | null>(null);
  const [booting, setBooting] = useState(true);
  const [active, setActive] = useState<NavSection>('dashboard');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifFilter, setNotifFilter] = useState<'all' | 'unread'>('all');
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [companyName, setCompanyName] = useState('Royal Consultancy Services');
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);
  const [toast, setToast] = useState<{ type: 'success' | 'error' | 'info'; message: string } | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (dark) root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem('ct_theme', dark ? 'dark' : 'light');
    } catch {
      // ignore
    }
  }, [dark]);

  useEffect(() => {
    const onQuota = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuota);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuota);
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      if (fbUser && !getMemoryToken()) {
        try {
          const res = await apiRequest<{ user: AuthUser }>('/api/auth/me');
          setUser(res.user);
        } catch {
          setUser(null);
        }
      }
      setBooting(false);
    });
    return () => unsub();
  }, []);

  function notify(type: 'success' | 'error' | 'info', message: string) {
    setToast({ type, message });
    window.setTimeout(() => {
      setToast((prev) => (prev?.message === message ? null : prev));
    }, 4500);
  }

  async function refreshMeta() {
    if (!user) return;
    try {
      const [nRes, sRes] = await Promise.all([
        apiRequest<{ notifications: NotificationItem[]; unreadCount: number }>('/api/notifications'),
        apiRequest<{ settings: Record<string, Record<string, unknown>> }>('/api/settings'),
      ]);
      setNotifications(nRes.notifications);
      setUnreadCount(nRes.unreadCount);
      const name = String(sRes.settings?.['company']?.['companyName'] ?? '');
      if (name) setCompanyName(name);
    } catch {
      // non-fatal
    }
  }

  useEffect(() => {
    if (user) {
      apiRequest('/api/notifications/check-overdue-followups', { method: 'POST' })
        .catch(() => {})
        .finally(() => {
          void refreshMeta();
        });
    }
  }, [user]);

  async function handleLogout() {
    try {
      if (getMemoryToken()) {
        await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});
      }
      setMemoryToken(null);
      await logOutFirebase().catch(() => {});
    } finally {
      setUser(null);
      setActive('dashboard');
    }
  }

  async function markNotificationRead(item: NotificationItem) {
    try {
      await apiRequest(`/api/notifications/${item.id}/read`, { method: 'PUT' });
      await refreshMeta();
      if (item.linkModule) {
        setActive(item.linkModule as NavSection);
        setNotifOpen(false);
      }
    } catch {
      // ignore
    }
  }

  async function markAllNotificationsRead() {
    try {
      await apiRequest('/api/notifications/read-all', { method: 'PUT' });
      await refreshMeta();
      notify('success', 'All notifications marked as read.');
    } catch {
      notify('error', 'Failed to mark notifications as read.');
    }
  }

  async function deleteNotification(e: React.MouseEvent, id: number) {
    e.stopPropagation();
    try {
      await apiRequest(`/api/notifications/${id}`, { method: 'DELETE' });
      await refreshMeta();
    } catch {
      notify('error', 'Failed to delete notification.');
    }
  }

  if (booting) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 text-sm">
        Loading CallTracker Enterprise...
      </div>
    );
  }

  if (!user) {
    return (
      <>
        <LoginView
          dark={dark}
          onToggleDark={() => setDark((d) => !d)}
          onAuthenticated={(u) => {
            setUser(u);
            notify('success', `Welcome back, ${u.name}.`);
          }}
        />
        <ToastBanner toast={toast} onDismiss={() => setToast(null)} />
      </>
    );
  }

  const visibleNav = NAV_ITEMS.filter((item) => {
    if (!item.permModule) return true;
    if (user.roleSlug === 'super_admin') return true;
    return Boolean(user.permissions[item.permModule]?.canView);
  });

  const activeLabel = NAV_ITEMS.find((n) => n.id === active)?.label ?? 'Dashboard';

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {mapsQuotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      <div className="flex-1 flex min-h-0">
        {/* Desktop Sidebar */}
        <aside className="hidden lg:flex lg:flex-col w-64 shrink-0 bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 sticky top-0 h-screen">
          <div className="h-16 px-5 flex items-center gap-3 border-b border-slate-200 dark:border-slate-800">
            <div className="w-8 h-8 rounded-lg bg-blue-700 flex items-center justify-center shrink-0">
              <PhoneCall className="w-4 h-4 text-white" />
            </div>
            <div className="min-w-0">
              <div className="text-sm font-bold font-display truncate">CallTracker</div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{companyName}</div>
            </div>
          </div>

          <nav className="flex-1 overflow-y-auto p-3 space-y-0.5">
            {visibleNav.map((item) => {
              const Icon = item.icon;
              const isActive = active === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setActive(item.id)}
                  className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm font-medium whitespace-nowrap cursor-pointer transition-colors ${
                    isActive
                      ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="p-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold truncate">{user.name}</div>
              <div className="text-[11px] text-slate-500 truncate">{user.roleName}</div>
              {user.userType === 'employee' && user.pacsCode && (
                <div className="text-[10px] font-mono text-blue-700 dark:text-blue-400 truncate mt-0.5" title={user.pacsName}>
                  {user.pacsCode} · {user.pacsName}
                </div>
              )}
            </div>
            <button
              onClick={handleLogout}
              title="Sign out"
              aria-label="Sign out"
              className="p-2 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-slate-800 cursor-pointer shrink-0"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </aside>

        {/* Mobile Drawer */}
        {mobileNavOpen && (
          <div className="fixed inset-0 z-50 lg:hidden flex">
            <div className="fixed inset-0 bg-slate-950/50" onClick={() => setMobileNavOpen(false)} />
            <aside className="relative w-72 max-w-[85vw] bg-white dark:bg-slate-900 h-full flex flex-col shadow-xl">
              <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
                <span className="text-sm font-bold font-display">CallTracker</span>
                <button onClick={() => setMobileNavOpen(false)} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <nav className="flex-1 overflow-y-auto p-3 space-y-0.5">
                {visibleNav.map((item) => {
                  const Icon = item.icon;
                  const isActive = active === item.id;
                  return (
                    <button
                      key={item.id}
                      onClick={() => {
                        setActive(item.id);
                        setMobileNavOpen(false);
                      }}
                      className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium ${
                        isActive
                          ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                          : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </nav>
              <div className="p-4 border-t border-slate-200 dark:border-slate-800">
                <button
                  onClick={handleLogout}
                  className="w-full flex items-center justify-center gap-2 py-2 text-sm font-medium text-rose-600 border border-rose-200 dark:border-rose-900 rounded-lg"
                >
                  <LogOut className="w-4 h-4" />
                  Sign Out
                </button>
              </div>
            </aside>
          </div>
        )}

        {/* Main Content Column */}
        <div className="flex-1 flex flex-col min-w-0">
          <header className="h-16 px-4 sm:px-8 bg-white/90 dark:bg-slate-900/90 backdrop-blur border-b border-slate-200 dark:border-slate-800 sticky top-0 z-30 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <button
                onClick={() => setMobileNavOpen(true)}
                aria-label="Open menu"
                className="lg:hidden p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Menu className="w-5 h-5" />
              </button>
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate font-display">
                {activeLabel}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <div className="relative">
                <button
                  onClick={() => {
                    setNotifOpen(!notifOpen);
                    if (!notifOpen) void refreshMeta();
                  }}
                  aria-label="Notifications"
                  className="relative p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Bell className="w-4 h-4" />
                  {unreadCount > 0 && (
                    <span className="absolute top-1 right-1 min-w-[16px] h-4 px-1 rounded-full bg-blue-700 text-[10px] font-bold text-white flex items-center justify-center tabular-nums">
                      {unreadCount}
                    </span>
                  )}
                </button>

                {notifOpen && (() => {
                  const shown = notifFilter === 'unread' ? notifications.filter((n) => !n.isRead) : notifications;
                  return (
                    <div className="absolute right-0 mt-2 w-80 sm:w-96 max-w-[92vw] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xl z-40 overflow-hidden">
                      <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold">Notifications ({unreadCount})</span>
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => setNotifFilter((f) => (f === 'all' ? 'unread' : 'all'))}
                            className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                          >
                            {notifFilter === 'all' ? 'Unread only' : 'Show all'}
                          </button>
                          {unreadCount > 0 && (
                            <button
                              onClick={() => void markAllNotificationsRead()}
                              className="text-blue-700 dark:text-blue-400 font-medium hover:underline cursor-pointer"
                            >
                              Mark all read
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="max-h-96 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                        {shown.length === 0 ? (
                          <div className="p-5 text-xs text-slate-500 text-center">
                            {notifFilter === 'unread' ? 'No unread notifications.' : 'No notifications yet.'}
                          </div>
                        ) : (
                          shown.slice(0, 30).map((n) => (
                            <div
                              key={n.id}
                              onClick={() => void markNotificationRead(n)}
                              className={`w-full text-left px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer flex items-start justify-between gap-2 ${
                                !n.isRead ? 'bg-blue-50/50 dark:bg-blue-950/20' : ''
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">{n.title}</div>
                                <div className="mt-0.5 text-xs text-slate-500 line-clamp-2">{n.message}</div>
                                <div className="mt-1 text-[10px] text-slate-400 tabular-nums">
                                  {new Date(n.createdAt).toLocaleString()}
                                </div>
                              </div>
                              <button
                                onClick={(e) => void deleteNotification(e, n.id)}
                                aria-label="Delete notification"
                                className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer shrink-0"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>

              <button
                onClick={() => setDark((d) => !d)}
                aria-label="Toggle dark mode"
                className="p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>
            </div>
          </header>

          <main className="flex-1 p-4 sm:p-8 max-w-[1440px] w-full mx-auto">
            {active === 'dashboard' && <DashboardView dark={dark} onNavigate={setActive} onNotify={notify} />}
            {active === 'employees' && <EmployeesView user={user} onNotify={notify} />}
            {active === 'customers' && <CustomersView user={user} onNotify={notify} />}
            {active === 'calls' && <CallsView user={user} onNotify={notify} />}
            {active === 'visits' && <VisitsView user={user} onNotify={notify} />}
            {active === 'tracking' && <TrackingView user={user} onNotify={notify} />}
            {active === 'attendance' && <AttendanceView user={user} onNotify={notify} />}
            {active === 'leaves' && <LeavesView user={user} onNotify={notify} />}
            {active === 'salary' && <SalaryView user={user} companyName={companyName} onNotify={notify} />}
            {active === 'reports' && <ReportsView onNotify={notify} />}
            {active === 'roles' && <RolesView user={user} onNotify={notify} />}
            {active === 'settings' && <SettingsView user={user} onSettingsSaved={refreshMeta} onNotify={notify} />}
            {active === 'mobile' && <MobileDocsView />}
          </main>
        </div>
      </div>

      <ToastBanner toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}
