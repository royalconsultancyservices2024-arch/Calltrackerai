import React, { useEffect, useMemo, useState } from 'react';
import { Plus, Check, X, Ban, CalendarDays, BarChart3, ListChecks, Search } from 'lucide-react';
import { apiRequest, todayIsoDate } from '../lib/api.ts';
import type { AuthUser, Employee, LeaveRecord } from '../types.ts';
import {
  Button,
  ConfirmDialog,
  EmptyState,
  Input,
  Modal,
  PageHeader,
  Select,
  SkeletonRows,
  StatusText,
  Surface,
  Textarea,
} from './ui/Primitives.tsx';

interface LeaveBalance {
  employeeId: number;
  employeeName: string;
  employeeCode?: string;
  casualBalance: number;
  sickBalance: number;
  earnedBalance: number;
  unpaidUsed?: number;
  otherUsed?: number;
}

interface LeaveSummary {
  total: number;
  pending: number;
  approved: number;
  rejected: number;
  cancelled: number;
  totalApprovedDays: number;
}

export function LeavesView({
  user,
  onNotify,
}: {
  user: AuthUser;
  onNotify: (type: 'success' | 'error' | 'info', msg: string) => void;
}) {
  const [tab, setTab] = useState<'requests' | 'calendar' | 'reports'>('requests');
  const [leaves, setLeaves] = useState<LeaveRecord[]>([]);
  const [balances, setBalances] = useState<LeaveBalance[]>([]);
  const [summary, setSummary] = useState<LeaveSummary>({
    total: 0,
    pending: 0,
    approved: 0,
    rejected: 0,
    cancelled: 0,
    totalApprovedDays: 0,
  });
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [loading, setLoading] = useState(true);
  const [applyOpen, setApplyOpen] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<LeaveRecord | null>(null);

  const [statusFilter, setStatusFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [empFilter, setEmpFilter] = useState('');
  const [monthFilter, setMonthFilter] = useState(todayIsoDate().slice(0, 7));
  const [search, setSearch] = useState('');

  const [form, setForm] = useState({
    employeeId: user.userType === 'employee' ? String(user.id) : '',
    leaveType: 'Casual',
    fromDate: todayIsoDate(),
    toDate: todayIsoDate(),
    reason: '',
  });

  const isAdmin = ['super_admin', 'admin', 'manager'].includes(user.roleSlug);

  async function loadData() {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (statusFilter) qs.set('status', statusFilter);
      if (typeFilter) qs.set('leaveType', typeFilter);
      if (empFilter) qs.set('employeeId', empFilter);
      if (tab === 'calendar' || tab === 'reports') {
        if (monthFilter) qs.set('month', monthFilter);
      }
      if (search.trim()) qs.set('search', search.trim());

      const [lRes, eRes] = await Promise.all([
        apiRequest<{ leaves: LeaveRecord[]; balances: LeaveBalance[]; summary?: LeaveSummary }>(
          `/api/leaves?${qs.toString()}`,
        ),
        apiRequest<{ employees: Employee[] }>('/api/employees').catch(() => ({ employees: [] })),
      ]);
      setLeaves(lRes.leaves);
      setBalances(lRes.balances);
      if (lRes.summary) setSummary(lRes.summary);
      setEmployees(eRes.employees);
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to load leave requests.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadData();
  }, [tab, statusFilter, typeFilter, empFilter, monthFilter]);

  const computedDays = useMemo(() => {
    const d1 = new Date(form.fromDate);
    const d2 = new Date(form.toDate);
    if (Number.isNaN(d1.getTime()) || Number.isNaN(d2.getTime()) || d2 < d1) return 0;
    return Math.round((d2.getTime() - d1.getTime()) / 86400000) + 1;
  }, [form.fromDate, form.toDate]);

  async function handleApply(e: React.FormEvent) {
    e.preventDefault();
    if (computedDays <= 0) {
      onNotify('error', 'To Date must be on or after From Date.');
      return;
    }
    try {
      await apiRequest('/api/leaves', {
        method: 'POST',
        body: JSON.stringify({
          ...form,
          employeeId: form.employeeId ? Number(form.employeeId) : undefined,
        }),
      });
      onNotify('success', 'Leave application submitted.');
      setApplyOpen(false);
      setForm({
        employeeId: user.userType === 'employee' ? String(user.id) : '',
        leaveType: 'Casual',
        fromDate: todayIsoDate(),
        toDate: todayIsoDate(),
        reason: '',
      });
      await loadData();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to submit leave request.');
    }
  }

  async function handleReview(id: number, status: 'Approved' | 'Rejected') {
    try {
      await apiRequest(`/api/leaves/${id}/review`, {
        method: 'PUT',
        body: JSON.stringify({ status }),
      });
      onNotify('success', `Leave request ${status.toLowerCase()}.`);
      await loadData();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to review leave.');
    }
  }

  async function handleCancelConfirm() {
    if (!cancelTarget) return;
    try {
      await apiRequest(`/api/leaves/${cancelTarget.id}/cancel`, { method: 'PUT' });
      onNotify('success', 'Leave request cancelled.');
      setCancelTarget(null);
      await loadData();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to cancel leave.');
    }
  }

  // Build calendar cells for selected monthFilter (YYYY-MM)
  const calendarDays = useMemo(() => {
    const [yr, mo] = monthFilter.split('-').map(Number);
    if (!yr || !mo) return [];
    const totalDays = new Date(yr, mo, 0).getDate();
    const list: Array<{ date: string; day: number; items: LeaveRecord[] }> = [];
    for (let d = 1; d <= totalDays; d++) {
      const dateStr = `${yr}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const items = leaves.filter(
        (l) => l.status !== 'Rejected' && l.status !== 'Cancelled' && l.fromDate <= dateStr && l.toDate >= dateStr,
      );
      list.push({ date: dateStr, day: d, items });
    }
    return list;
  }, [monthFilter, leaves]);

  const byTypeReport = useMemo(() => {
    const types = ['Casual', 'Sick', 'Earned', 'Unpaid', 'Emergency', 'Other'];
    return types.map((t) => {
      const rows = leaves.filter((l) => l.leaveType === t);
      return {
        type: t,
        requests: rows.length,
        approved: rows.filter((l) => l.status === 'Approved').length,
        days: rows.filter((l) => l.status === 'Approved').reduce((a, b) => a + b.daysCount, 0),
        pending: rows.filter((l) => l.status === 'Pending').length,
      };
    });
  }, [leaves]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Leave Management"
        subtitle="Apply, approve, reject, or cancel employee leave requests, track yearly balances, view the leave calendar, and review monthly leave reports."
        actions={
          <Button size="sm" onClick={() => setApplyOpen(true)}>
            <Plus className="w-4 h-4" />
            Apply Leave
          </Button>
        }
      />

      {/* Admin Approval Summary Strip */}
      <Surface className="grid grid-cols-2 md:grid-cols-5 divide-y md:divide-y-0 md:divide-x divide-slate-200 dark:divide-slate-800">
        {[
          { label: 'Pending Review', value: summary.pending, cls: 'text-amber-700 dark:text-amber-400' },
          { label: 'Approved', value: summary.approved, cls: 'text-emerald-700 dark:text-emerald-400' },
          { label: 'Rejected', value: summary.rejected, cls: 'text-rose-700 dark:text-rose-400' },
          { label: 'Cancelled', value: summary.cancelled, cls: 'text-slate-600 dark:text-slate-400' },
          { label: 'Approved Days (View)', value: summary.totalApprovedDays, cls: 'text-blue-700 dark:text-blue-400' },
        ].map((k) => (
          <div key={k.label} className="p-4">
            <div className="text-xs text-slate-500">{k.label}</div>
            <div className={`mt-1 text-xl font-bold tabular-nums font-display ${k.cls}`}>{k.value}</div>
          </div>
        ))}
      </Surface>

      {/* Tabs */}
      <div className="inline-flex flex-wrap gap-1 p-1 rounded-lg bg-slate-200/70 dark:bg-slate-800/80">
        {(
          [
            { id: 'requests', label: 'Leave Requests', icon: ListChecks },
            { id: 'calendar', label: 'Leave Calendar', icon: CalendarDays },
            { id: 'reports', label: 'Balances & Monthly Report', icon: BarChart3 },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                tab === t.id
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Filters */}
      <Surface className="p-4 grid sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
        <Input
          label="Search"
          placeholder="Name, code, reason..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void loadData()}
        />
        <Select label="Status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">All Statuses</option>
          <option value="Pending">Pending</option>
          <option value="Approved">Approved</option>
          <option value="Rejected">Rejected</option>
          <option value="Cancelled">Cancelled</option>
        </Select>
        <Select label="Leave Type" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
          <option value="">All Types</option>
          <option value="Casual">Casual Leave</option>
          <option value="Sick">Sick Leave</option>
          <option value="Earned">Earned Leave</option>
          <option value="Unpaid">Unpaid Leave</option>
          <option value="Emergency">Emergency Leave</option>
          <option value="Other">Other Leave</option>
        </Select>
        {isAdmin ? (
          <Select label="Employee" value={empFilter} onChange={(e) => setEmpFilter(e.target.value)}>
            <option value="">All Employees</option>
            {employees.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name} ({e.employeeCode})
              </option>
            ))}
          </Select>
        ) : (
          <Input label="Month" type="month" value={monthFilter} onChange={(e) => setMonthFilter(e.target.value)} />
        )}
        <div className="flex gap-2">
          {isAdmin && (
            <Input
              label="Month"
              type="month"
              value={monthFilter}
              onChange={(e) => setMonthFilter(e.target.value)}
              className="flex-1"
            />
          )}
          <Button variant="secondary" onClick={loadData} className="self-end">
            <Search className="w-3.5 h-3.5" />
          </Button>
        </div>
      </Surface>

      {tab === 'requests' && (
        <Surface className="overflow-hidden">
          {loading ? (
            <SkeletonRows rows={4} cols={7} />
          ) : leaves.length === 0 ? (
            <EmptyState
              title="No leave requests found"
              description="Submit a leave application or adjust your filters to inspect historical requests."
              actionLabel="Apply Leave"
              onAction={() => setApplyOpen(true)}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-3">Employee</th>
                    <th className="px-4 py-3">Leave Type</th>
                    <th className="px-4 py-3">Dates</th>
                    <th className="px-4 py-3 text-right">Days</th>
                    <th className="px-4 py-3">Reason</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {leaves.map((l) => {
                    const canCancel =
                      (isAdmin && (l.status === 'Pending' || l.status === 'Approved')) ||
                      (!isAdmin && l.status === 'Pending' && l.employeeId === user.id);
                    return (
                      <tr key={l.id}>
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900 dark:text-slate-100">{l.employeeName}</div>
                          <div className="text-xs font-mono text-slate-500">{l.employeeCode}</div>
                        </td>
                        <td className="px-4 py-3 text-xs">{l.leaveType}</td>
                        <td className="px-4 py-3 text-xs tabular-nums whitespace-nowrap">
                          {l.fromDate} → {l.toDate}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-xs">{l.daysCount}</td>
                        <td className="px-4 py-3 text-xs max-w-xs truncate">{l.reason}</td>
                        <td className="px-4 py-3">
                          <StatusText status={l.status} />
                          {l.reviewedBy && (
                            <div className="text-[11px] text-slate-400">{l.reviewedBy}</div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex flex-wrap justify-end gap-1">
                            {isAdmin && l.status === 'Pending' && (
                              <>
                                <Button size="sm" variant="secondary" onClick={() => handleReview(l.id, 'Approved')}>
                                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                                  Approve
                                </Button>
                                <Button size="sm" variant="secondary" onClick={() => handleReview(l.id, 'Rejected')}>
                                  <X className="w-3.5 h-3.5 text-rose-600" />
                                  Reject
                                </Button>
                              </>
                            )}
                            {canCancel && (
                              <Button size="sm" variant="secondary" onClick={() => setCancelTarget(l)}>
                                <Ban className="w-3.5 h-3.5 text-slate-600" />
                                Cancel
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Surface>
      )}

      {tab === 'calendar' && (
        <Surface className="p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold font-display">Employee Leave Calendar · {monthFilter}</h3>
            <span className="text-xs text-slate-500">Showing Pending &amp; Approved leaves</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2">
            {calendarDays.map((cell) => (
              <div
                key={cell.date}
                className={`min-h-[82px] p-2 rounded-lg border text-xs ${
                  cell.items.length > 0
                    ? 'border-blue-200 bg-blue-50/40 dark:border-blue-900 dark:bg-blue-950/20'
                    : 'border-slate-200 dark:border-slate-800'
                }`}
              >
                <div className="font-mono font-semibold text-slate-700 dark:text-slate-300 tabular-nums">
                  {cell.day}
                </div>
                <div className="mt-1 space-y-1">
                  {cell.items.slice(0, 3).map((item) => (
                    <div
                      key={item.id}
                      className={`px-1.5 py-0.5 rounded text-[10px] truncate ${
                        item.status === 'Approved'
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                          : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                      }`}
                      title={`${item.employeeName} · ${item.leaveType} (${item.status})`}
                    >
                      {item.employeeName?.split(' ')[0]} · {item.leaveType}
                    </div>
                  ))}
                  {cell.items.length > 3 && (
                    <div className="text-[10px] text-slate-500">+{cell.items.length - 3} more</div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Surface>
      )}

      {tab === 'reports' && (
        <div className="space-y-6">
          <Surface className="overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 text-sm font-semibold font-display">
              Monthly Leave Type Breakdown ({monthFilter})
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-medium text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5">Leave Type</th>
                    <th className="px-4 py-2.5 text-right">Requests</th>
                    <th className="px-4 py-2.5 text-right">Approved</th>
                    <th className="px-4 py-2.5 text-right">Pending</th>
                    <th className="px-4 py-2.5 text-right">Approved Days</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
                  {byTypeReport.map((row) => (
                    <tr key={row.type}>
                      <td className="px-4 py-2.5 font-medium">{row.type} Leave</td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs">{row.requests}</td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs text-emerald-700 dark:text-emerald-400">
                        {row.approved}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs text-amber-700 dark:text-amber-400">
                        {row.pending}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs font-semibold">{row.days}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Surface>

          <Surface className="overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 text-sm font-semibold font-display">
              Employee Leave Balances (Current Year)
            </div>
            {balances.length === 0 ? (
              <EmptyState title="No employees found" description="Add employees to view leave balances." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-medium text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5">Employee</th>
                      <th className="px-4 py-2.5 text-right">Casual Bal.</th>
                      <th className="px-4 py-2.5 text-right">Sick Bal.</th>
                      <th className="px-4 py-2.5 text-right">Earned Bal.</th>
                      <th className="px-4 py-2.5 text-right">Unpaid Used</th>
                      <th className="px-4 py-2.5 text-right">Other Used</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
                    {balances.map((b) => (
                      <tr key={b.employeeId}>
                        <td className="px-4 py-2.5">
                          <div className="font-medium">{b.employeeName}</div>
                          {b.employeeCode && <div className="text-xs font-mono text-slate-500">{b.employeeCode}</div>}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-xs">{b.casualBalance}</td>
                        <td className="px-4 py-2.5 text-right font-mono text-xs">{b.sickBalance}</td>
                        <td className="px-4 py-2.5 text-right font-mono text-xs">{b.earnedBalance}</td>
                        <td className="px-4 py-2.5 text-right font-mono text-xs text-slate-500">{b.unpaidUsed ?? 0}</td>
                        <td className="px-4 py-2.5 text-right font-mono text-xs text-slate-500">{b.otherUsed ?? 0}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Surface>
        </div>
      )}

      <Modal open={applyOpen} title="Apply for Leave" onClose={() => setApplyOpen(false)} maxWidth="max-w-lg">
        <form onSubmit={handleApply} className="space-y-4">
          {isAdmin && (
            <Select
              label="Employee"
              required
              value={form.employeeId}
              onChange={(e) => setForm({ ...form, employeeId: e.target.value })}
            >
              <option value="">Select Employee</option>
              {employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name} ({e.employeeCode})
                </option>
              ))}
            </Select>
          )}
          <Select label="Leave Type" value={form.leaveType} onChange={(e) => setForm({ ...form, leaveType: e.target.value })}>
            <option value="Casual">Casual Leave</option>
            <option value="Sick">Sick Leave</option>
            <option value="Earned">Earned Leave</option>
            <option value="Unpaid">Unpaid Leave</option>
            <option value="Emergency">Emergency Leave</option>
            <option value="Other">Other Leave</option>
          </Select>
          <div className="grid sm:grid-cols-2 gap-4">
            <Input
              label="From Date"
              type="date"
              required
              value={form.fromDate}
              onChange={(e) => setForm({ ...form, fromDate: e.target.value })}
            />
            <Input
              label="To Date"
              type="date"
              required
              value={form.toDate}
              onChange={(e) => setForm({ ...form, toDate: e.target.value })}
            />
          </div>
          <div className="text-xs text-slate-600 dark:text-slate-400">
            Calculated Duration:{' '}
            <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">
              {computedDays > 0 ? `${computedDays} day(s)` : 'Invalid date range'}
            </span>
          </div>
          <Textarea
            label="Leave Reason"
            required
            rows={3}
            value={form.reason}
            onChange={(e) => setForm({ ...form, reason: e.target.value })}
          />
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
            <Button type="button" variant="secondary" onClick={() => setApplyOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">Submit Request</Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(cancelTarget)}
        title="Cancel Leave Request"
        message={
          cancelTarget
            ? `Are you sure you want to cancel ${cancelTarget.employeeName}'s ${cancelTarget.leaveType} leave (${cancelTarget.fromDate} to ${cancelTarget.toDate})?`
            : ''
        }
        confirmLabel="Cancel Leave"
        danger
        onCancel={() => setCancelTarget(null)}
        onConfirm={() => void handleCancelConfirm()}
      />
    </div>
  );
}
