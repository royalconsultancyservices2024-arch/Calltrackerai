import React, { useEffect, useMemo, useState } from 'react';
import {
  RefreshCw,
  PhoneCall,
  UserPlus,
  MapPin,
  Clock,
  Users,
  CalendarClock,
} from 'lucide-react';
import type { ChartConfiguration } from 'chart.js';
import { apiRequest } from '../lib/api.ts';
import type { CallRecord, FollowupRecord, NavSection } from '../types.ts';
import {
  Button,
  ChartCanvas,
  PageHeader,
  StatusText,
  Surface,
  EmptyState,
} from './ui/Primitives.tsx';

interface DashboardData {
  kpis: {
    totalEmployees: number;
    activeEmployees: number;
    inactiveEmployees: number;
    todayAttendance: number;
    employeesPresentToday?: number;
    employeesAbsentToday?: number;
    employeesCurrentlyWorking?: number;
    employeesCurrentlyAtPacs?: number;
    totalPacsVisitsToday?: number;
    openVisits?: number;
    completedVisits?: number;
    totalCalls: number;
    openCallLogs: number;
    closedCallLogs: number;
    todayCallLogVisits: number;
    completedCalls: number;
    pendingFollowups: number;
    todayVisits: number;
    employeesOnline: number;
    employeesStale: number;
    employeesWorking: number;
    pendingLeaves: number;
    callsLast30Days: number;
    staleThresholdMinutes: number;
  };
  charts: {
    daily: { labels: string[]; total: number[]; completed: number[] };
    monthly: { labels: string[]; calls: number[]; visits: number[] };
    attendanceBreakdown: {
      present: number;
      halfDay: number;
      absent: number;
      leave: number;
      late: number;
    };
    callStatusBreakdown: Array<{ status: string; count: number }>;
    employeePerformance: Array<{ name: string; calls: number; completed: number; visits: number }>;
  };
  currentlyAtPacs?: Array<{
    id: number;
    callCode: string;
    pacsCode: string;
    pacsName: string;
    employeeId: number | null;
    employeeCode: string;
    employeeName: string;
    reasonName: string;
    callDate: string;
    checkInTime: string;
    checkInLat: number | null;
    checkInLng: number | null;
    checkInAccuracy: number | null;
    checkInGpsStatus: string;
  }>;
  pendingVisitClosures: Array<{
    id: number;
    callCode: string;
    pacsCode: string;
    pacsName: string;
    employeeCode: string;
    employeeName: string;
    reasonName: string;
    callDate: string;
    checkInTime: string;
    checkInAt: string;
  }>;
  employeeWiseVisits: Array<{
    employeeId: number | null;
    employeeCode: string;
    name: string;
    total: number;
    open: number;
    closed: number;
    totalDurationMinutes: number;
  }>;
  pacsWiseVisits: Array<{
    pacsId: number | null;
    pacsCode: string;
    pacsName: string;
    total: number;
    open: number;
    closed: number;
    totalDurationMinutes: number;
  }>;
  recentCalls: CallRecord[];
  upcomingFollowups: FollowupRecord[];
}

export function DashboardView({
  dark,
  onNavigate,
  onNotify,
}: {
  dark: boolean;
  onNavigate: (section: NavSection) => void;
  onNotify: (type: 'success' | 'error' | 'info', msg: string) => void;
}) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function loadDashboard() {
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<DashboardData>('/api/dashboard/summary');
      setData(res);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to load dashboard summary.';
      setError(msg);
      onNotify('error', msg);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadDashboard();
  }, []);

  const textColor = dark ? '#94a3b8' : '#64748b';
  const gridColor = dark ? 'rgba(148, 163, 184, 0.12)' : 'rgba(15, 23, 42, 0.06)';

  const dailyConfig = useMemo<ChartConfiguration | null>(() => {
    if (!data) return null;
    return {
      type: 'line',
      data: {
        labels: data.charts.daily.labels,
        datasets: [
          {
            label: 'Total Calls',
            data: data.charts.daily.total,
            borderColor: '#1d4ed8',
            backgroundColor: 'rgba(29, 78, 216, 0.10)',
            fill: true,
            tension: 0.35,
            borderWidth: 2,
          },
          {
            label: 'Completed / Interested',
            data: data.charts.daily.completed,
            borderColor: '#16a34a',
            backgroundColor: 'transparent',
            tension: 0.35,
            borderWidth: 2,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { labels: { color: textColor, font: { size: 12 } } },
        },
        scales: {
          x: { grid: { display: false }, ticks: { color: textColor, font: { size: 11 } } },
          y: { beginAtZero: true, grid: { color: gridColor }, ticks: { color: textColor, precision: 0 } },
        },
      },
    };
  }, [data, textColor, gridColor]);

  const monthlyConfig = useMemo<ChartConfiguration | null>(() => {
    if (!data) return null;
    return {
      type: 'bar',
      data: {
        labels: data.charts.monthly.labels,
        datasets: [
          {
            label: 'Calls',
            data: data.charts.monthly.calls,
            backgroundColor: '#2563eb',
            borderRadius: 6,
          },
          {
            label: 'Visits',
            data: data.charts.monthly.visits,
            backgroundColor: dark ? '#38bdf8' : '#0ea5e9',
            borderRadius: 6,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { labels: { color: textColor, font: { size: 12 } } } },
        scales: {
          x: { grid: { display: false }, ticks: { color: textColor } },
          y: { beginAtZero: true, grid: { color: gridColor }, ticks: { color: textColor, precision: 0 } },
        },
      },
    };
  }, [data, textColor, gridColor, dark]);

  const attendanceConfig = useMemo<ChartConfiguration | null>(() => {
    if (!data) return null;
    const ab = data.charts.attendanceBreakdown;
    const hasAny = ab.present + ab.halfDay + ab.absent + ab.leave > 0;
    return {
      type: 'doughnut',
      data: {
        labels: hasAny ? ['Present', 'Half Day', 'Absent', 'Leave'] : ['No records yet'],
        datasets: [
          {
            data: hasAny ? [ab.present, ab.halfDay, ab.absent, ab.leave] : [1],
            backgroundColor: hasAny
              ? ['#16a34a', '#d97706', '#dc2626', '#2563eb']
              : [dark ? '#334155' : '#e2e8f0'],
            borderWidth: 0,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '66%',
        plugins: {
          legend: { position: 'bottom', labels: { color: textColor, font: { size: 12 } } },
        },
      },
    };
  }, [data, textColor, dark]);

  const perfConfig = useMemo<ChartConfiguration | null>(() => {
    if (!data) return null;
    const perf = data.charts.employeePerformance;
    return {
      type: 'bar',
      data: {
        labels: perf.length ? perf.map((p) => p.name) : ['No employee data'],
        datasets: [
          {
            label: 'Calls',
            data: perf.length ? perf.map((p) => p.calls) : [0],
            backgroundColor: '#1d4ed8',
            borderRadius: 5,
          },
          {
            label: 'Visits',
            data: perf.length ? perf.map((p) => p.visits) : [0],
            backgroundColor: '#10b981',
            borderRadius: 5,
          },
        ],
      },
      options: {
        indexAxis: 'y',
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { labels: { color: textColor, font: { size: 12 } } } },
        scales: {
          x: { beginAtZero: true, grid: { color: gridColor }, ticks: { color: textColor, precision: 0 } },
          y: { grid: { display: false }, ticks: { color: textColor, font: { size: 11 } } },
        },
      },
    };
  }, [data, textColor, gridColor]);

  const k = data?.kpis;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Operations Dashboard"
        subtitle="Live employee activity, call outcomes, attendance, and field GPS status."
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => onNavigate('calls')}>
              <PhoneCall className="w-3.5 h-3.5" />
              PACS Call Logs
            </Button>
            <Button variant="secondary" size="sm" onClick={() => onNavigate('employees')}>
              <UserPlus className="w-3.5 h-3.5" />
              Add Employee
            </Button>
            <Button variant="secondary" size="sm" onClick={loadDashboard} disabled={loading}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
          </>
        }
      />

      {error && (
        <div className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 p-4 text-sm text-rose-700 dark:text-rose-200">
          {error}
        </div>
      )}

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard
          label="Employees Present Today"
          value={k?.employeesPresentToday ?? k?.todayAttendance ?? 0}
          detail={`${k?.employeesAbsentToday ?? 0} absent today · IST`}
          icon={Users}
          onClick={() => onNavigate('attendance')}
        />
        <KpiCard
          label="Employees Absent Today"
          value={k?.employeesAbsentToday ?? 0}
          detail={`${k?.activeEmployees ?? 0} total active employees`}
          icon={Users}
          onClick={() => onNavigate('attendance')}
        />
        <KpiCard
          label="Currently Working"
          value={k?.employeesCurrentlyWorking ?? k?.employeesWorking ?? 0}
          detail="Checked in, pending check-out"
          icon={Clock}
          onClick={() => onNavigate('attendance')}
        />
        <KpiCard
          label="Currently at PACS"
          value={k?.employeesCurrentlyAtPacs ?? 0}
          detail={`${k?.openVisits ?? k?.openCallLogs ?? 0} active open visits`}
          icon={MapPin}
          onClick={() => onNavigate('calls')}
        />
      </div>

      {/* Secondary KPI Strip */}
      <Surface className="grid grid-cols-2 md:grid-cols-4 divide-y md:divide-y-0 md:divide-x divide-slate-200 dark:divide-slate-800">
        <div className="p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Total PACS Visits Today</div>
          <div className="mt-1 text-xl font-bold tabular-nums font-display text-slate-900 dark:text-slate-50">
            {k?.totalPacsVisitsToday ?? k?.todayCallLogVisits ?? 0}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Open Visits</div>
          <div className="mt-1 text-xl font-bold tabular-nums font-display text-amber-700 dark:text-amber-400">
            {k?.openVisits ?? k?.openCallLogs ?? 0}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Completed Visits</div>
          <div className="mt-1 text-xl font-bold tabular-nums font-display text-emerald-700 dark:text-emerald-400">
            {k?.completedVisits ?? k?.closedCallLogs ?? 0}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Late Check-Ins (Month)</div>
          <div className="mt-1 text-xl font-bold tabular-nums font-display text-slate-900 dark:text-slate-50">
            {data?.charts.attendanceBreakdown.late ?? 0}
          </div>
        </div>
      </Surface>

      {/* Employees Currently at PACS */}
      {(data?.currentlyAtPacs ?? []).length > 0 && (
        <Surface className="overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-semibold font-display text-slate-900 dark:text-slate-100">
              Employees Currently at PACS ({data?.currentlyAtPacs?.length ?? 0})
            </h3>
            <button
              onClick={() => onNavigate('calls')}
              className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
            >
              View Call Logs
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500">
                <tr>
                  <th className="px-4 py-2.5 text-left font-medium">Employee</th>
                  <th className="px-4 py-2.5 text-left font-medium">PACS Society</th>
                  <th className="px-4 py-2.5 text-left font-medium">Reason</th>
                  <th className="px-4 py-2.5 text-left font-medium">Check-in (IST)</th>
                  <th className="px-4 py-2.5 text-left font-medium">GPS Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {(data?.currentlyAtPacs ?? []).map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-slate-100">
                      {row.employeeCode ? `${row.employeeCode} · ` : ''}{row.employeeName}
                    </td>
                    <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300">
                      {row.pacsCode ? `${row.pacsCode} · ` : ''}{row.pacsName}
                    </td>
                    <td className="px-4 py-2.5 text-slate-500">{row.reasonName || '—'}</td>
                    <td className="px-4 py-2.5 tabular-nums text-slate-600 dark:text-slate-300">
                      {row.callDate} {row.checkInTime}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-[11px]">
                      {row.checkInLat != null && row.checkInLng != null ? (
                        <span className="text-emerald-700 dark:text-emerald-400">
                          {row.checkInLat.toFixed(5)}, {row.checkInLng.toFixed(5)}
                          {row.checkInAccuracy != null ? ` (±${row.checkInAccuracy}m)` : ''}
                        </span>
                      ) : (
                        <span className="text-amber-700 dark:text-amber-400">
                          {row.checkInGpsStatus || 'Not captured'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Surface>
      )}

      {/* Charts Row 1 */}
      <div className="grid lg:grid-cols-12 gap-6">
        <Surface className="lg:col-span-8 p-6">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 font-display">
                Daily Call Volume (Last 14 Days)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Total logged calls vs completed and interested outcomes
              </p>
            </div>
          </div>
          {dailyConfig && <ChartCanvas config={dailyConfig} height={260} />}
        </Surface>

        <Surface className="lg:col-span-4 p-6">
          <div className="mb-4">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 font-display">
              Monthly Attendance Mix
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Current month status distribution
            </p>
          </div>
          {attendanceConfig && <ChartCanvas config={attendanceConfig} height={260} />}
        </Surface>
      </div>

      {/* Charts Row 2 */}
      <div className="grid lg:grid-cols-12 gap-6">
        <Surface className="lg:col-span-6 p-6">
          <div className="mb-4">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 font-display">
              Monthly Performance (Last 6 Months)
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Combined call and PACS visit trend
            </p>
          </div>
          {monthlyConfig && <ChartCanvas config={monthlyConfig} height={250} />}
        </Surface>

        <Surface className="lg:col-span-6 p-6">
          <div className="mb-4">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 font-display">
              Employee Performance Leaderboard
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Calls and PACS visits completed per employee
            </p>
          </div>
          {perfConfig && <ChartCanvas config={perfConfig} height={250} />}
        </Surface>
      </div>

      {/* Pending Visit Closures + Employee-wise & PACS-wise Visits */}
      <div className="grid lg:grid-cols-3 gap-6">
        <Surface className="overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-semibold font-display text-slate-900 dark:text-slate-100">
              Pending Visit Closures
            </h3>
            <button
              onClick={() => onNavigate('calls')}
              className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
            >
              Open logs
            </button>
          </div>
          {!data || (data.pendingVisitClosures ?? []).length === 0 ? (
            <EmptyState
              title="No pending closures"
              description="All active PACS visit Call Logs have been closed."
            />
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-80 overflow-y-auto">
              {data.pendingVisitClosures.map((p) => (
                <div key={p.id} className="px-6 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold font-mono text-blue-700 dark:text-blue-400">{p.callCode}</span>
                    <span className="text-xs text-slate-500 tabular-nums">{p.callDate} · {p.checkInTime}</span>
                  </div>
                  <div className="mt-0.5 text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                    {p.pacsCode ? `${p.pacsCode} · ` : ''}{p.pacsName}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                    {p.employeeName}{p.reasonName ? ` · ${p.reasonName}` : ''}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Surface>

        <Surface className="overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-semibold font-display text-slate-900 dark:text-slate-100">
              Employee-wise Visits
            </h3>
          </div>
          {!data || (data.employeeWiseVisits ?? []).length === 0 ? (
            <EmptyState title="No visits yet" description="Employee visit counts appear once Call Logs are started." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 text-left font-medium">Employee</th>
                    <th className="px-2 py-2.5 text-right font-medium">Total</th>
                    <th className="px-2 py-2.5 text-right font-medium">Open</th>
                    <th className="px-2 py-2.5 text-right font-medium">Closed</th>
                    <th className="px-4 py-2.5 text-right font-medium">Duration</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.employeeWiseVisits.map((row, idx) => (
                    <tr key={`${row.employeeId ?? idx}`} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-slate-100 truncate max-w-[140px]">
                        {row.name}
                      </td>
                      <td className="px-2 py-2.5 text-right tabular-nums">{row.total}</td>
                      <td className="px-2 py-2.5 text-right tabular-nums text-amber-700 dark:text-amber-400">{row.open}</td>
                      <td className="px-2 py-2.5 text-right tabular-nums text-emerald-700 dark:text-emerald-400">{row.closed}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-slate-500">
                        {formatDashDuration(row.totalDurationMinutes)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Surface>

        <Surface className="overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-semibold font-display text-slate-900 dark:text-slate-100">
              PACS-wise Visits
            </h3>
          </div>
          {!data || (data.pacsWiseVisits ?? []).length === 0 ? (
            <EmptyState title="No PACS visits yet" description="PACS visit counts appear once Call Logs are started." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 text-left font-medium">PACS Society</th>
                    <th className="px-2 py-2.5 text-right font-medium">Total</th>
                    <th className="px-2 py-2.5 text-right font-medium">Open</th>
                    <th className="px-2 py-2.5 text-right font-medium">Closed</th>
                    <th className="px-4 py-2.5 text-right font-medium">Duration</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.pacsWiseVisits.map((row, idx) => (
                    <tr key={`${row.pacsId ?? idx}`} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-2.5 font-medium text-slate-900 dark:text-slate-100 truncate max-w-[140px]">
                        {row.pacsCode ? `${row.pacsCode} · ` : ''}{row.pacsName}
                      </td>
                      <td className="px-2 py-2.5 text-right tabular-nums">{row.total}</td>
                      <td className="px-2 py-2.5 text-right tabular-nums text-amber-700 dark:text-amber-400">{row.open}</td>
                      <td className="px-2 py-2.5 text-right tabular-nums text-emerald-700 dark:text-emerald-400">{row.closed}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-slate-500">
                        {formatDashDuration(row.totalDurationMinutes)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Surface>
      </div>

      {/* Recent Activity Lists */}
      <div className="grid lg:grid-cols-2 gap-6">
        <Surface className="overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-semibold font-display text-slate-900 dark:text-slate-100">
              Recent PACS Call Logs
            </h3>
            <button
              onClick={() => onNavigate('calls')}
              className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
            >
              View all
            </button>
          </div>
          {!data || data.recentCalls.length === 0 ? (
            <EmptyState
              title="No Call Logs recorded yet"
              description="Start your first PACS visit Call Log to populate analytics and visit tracking."
              actionLabel="Open PACS Call Logs"
              onAction={() => onNavigate('calls')}
            />
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {data.recentCalls.map((call) => (
                <div key={call.id} className="px-6 py-3 flex items-center justify-between gap-4 hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                      {call.callLogCode || `CL-${String(call.id).padStart(4, '0')}`} · {call.pacsName || call.customerName}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      {call.reasonName || call.callPurpose || 'Visit'} · {call.callDate} {call.callTime}
                    </div>
                  </div>
                  <StatusText status={call.status} />
                </div>
              ))}
            </div>
          )}
        </Surface>

        <Surface className="overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-semibold font-display text-slate-900 dark:text-slate-100">
              Pending &amp; Overdue Follow-ups
            </h3>
            <button
              onClick={() => onNavigate('calls')}
              className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
            >
              Manage
            </button>
          </div>
          {!data || data.upcomingFollowups.length === 0 ? (
            <EmptyState
              title="No pending follow-ups"
              description="Schedule a next follow-up date when logging any PACS call."
            />
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {data.upcomingFollowups.map((f) => {
                const isOverdue = f.followupDate < new Date().toISOString().slice(0, 10);
                return (
                  <div key={f.id} className="px-6 py-3 flex items-center justify-between gap-4 hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                        {f.notes || 'Follow-up scheduled'}
                      </div>
                      <div
                        className={`text-xs tabular-nums flex items-center gap-1.5 ${
                          isOverdue
                            ? 'text-rose-600 dark:text-rose-400 font-medium'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        <CalendarClock className="w-3.5 h-3.5" />
                        {f.followupDate} at {f.followupTime} · {f.priority} priority
                        {isOverdue ? ' · Overdue' : ''}
                      </div>
                    </div>
                    <StatusText status={isOverdue ? 'Overdue' : f.status} />
                  </div>
                );
              })}
            </div>
          )}
        </Surface>
      </div>
    </div>
  );
}

function KpiCard({
  label,
  value,
  detail,
  icon: Icon,
  onClick,
}: {
  label: string;
  value: number;
  detail: string;
  icon: React.FC<{ className?: string }>;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="text-left rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 hover:border-blue-400 dark:hover:border-blue-700 transition-colors cursor-pointer"
    >
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-slate-500 dark:text-slate-400">{label}</span>
        <Icon className="w-4 h-4 text-blue-700 dark:text-blue-400" />
      </div>
      <div className="mt-2.5 text-3xl font-bold tracking-tight tabular-nums font-display text-slate-900 dark:text-slate-50">
        {value.toLocaleString()}
      </div>
      <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">{detail}</div>
    </button>
  );
}

function formatDashDuration(minutes: number): string {
  if (!minutes || minutes <= 0) return '—';
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
}

