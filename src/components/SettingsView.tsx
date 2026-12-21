import React, { useEffect, useState } from 'react';
import { Save, Send, Lock, Download, Search, ChevronLeft, ChevronRight, Database } from 'lucide-react';
import { apiRequest, downloadAuthenticatedFile } from '../lib/api.ts';
import type { AuditLogRecord, AuthUser } from '../types.ts';
import {
  Button,
  Input,
  PageHeader,
  Select,
  Surface,
  Textarea,
} from './ui/Primitives.tsx';

export function SettingsView({
  user,
  onSettingsSaved,
  onNotify,
}: {
  user: AuthUser;
  onSettingsSaved: () => void;
  onNotify: (type: 'success' | 'error' | 'info', msg: string) => void;
}) {
  const [company, setCompany] = useState<Record<string, unknown>>({});
  const [attendance, setAttendance] = useState<Record<string, unknown>>({});
  const [gps, setGps] = useState<Record<string, unknown>>({});
  const [payroll, setPayroll] = useState<Record<string, unknown>>({});
  const [notifSettings, setNotifSettings] = useState<Record<string, unknown>>({});
  const [backupSettings, setBackupSettings] = useState<Record<string, unknown>>({});

  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [auditSearch, setAuditSearch] = useState('');
  const [auditAction, setAuditAction] = useState('');
  const [auditEntity, setAuditEntity] = useState('');
  const [auditFrom, setAuditFrom] = useState('');
  const [auditTo, setAuditTo] = useState('');
  const [auditPage, setAuditPage] = useState(1);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditTotalPages, setAuditTotalPages] = useState(1);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [backupLoading, setBackupLoading] = useState(false);

  const [announcementTitle, setAnnouncementTitle] = useState('');
  const [announcementMsg, setAnnouncementMsg] = useState('');

  const isSuperAdmin = user.roleSlug === 'super_admin';
  const canEditSettings = isSuperAdmin || user.permissions['settings']?.canEdit;
  const canViewAudit = isSuperAdmin || user.permissions['audit']?.canView;

  async function loadAudit(page = auditPage) {
    if (!canViewAudit) return;
    const qs = new URLSearchParams({ page: String(page), pageSize: '25' });
    if (auditSearch.trim()) qs.set('search', auditSearch.trim());
    if (auditAction.trim()) qs.set('action', auditAction.trim());
    if (auditEntity.trim()) qs.set('entityType', auditEntity.trim());
    if (auditFrom) qs.set('fromDate', auditFrom);
    if (auditTo) qs.set('toDate', auditTo);
    const aRes = await apiRequest<{
      logs: AuditLogRecord[];
      total: number;
      page: number;
      totalPages: number;
    }>(`/api/audit-logs?${qs.toString()}`).catch(() => ({
      logs: [],
      total: 0,
      page: 1,
      totalPages: 1,
    }));
    setAuditLogs(aRes.logs);
    setAuditTotal(aRes.total);
    setAuditPage(aRes.page);
    setAuditTotalPages(aRes.totalPages);
  }

  async function loadAll() {
    try {
      const sRes = await apiRequest<{ settings: Record<string, Record<string, unknown>> }>('/api/settings');
      setCompany(sRes.settings['company'] || {});
      setAttendance(sRes.settings['attendance'] || {});
      setGps(sRes.settings['gps'] || {});
      setPayroll(sRes.settings['payroll'] || {});
      setNotifSettings(sRes.settings['notifications'] || {});
      setBackupSettings(sRes.settings['backup'] || {});
      if (canViewAudit) await loadAudit(1);
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to load settings.');
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  async function saveSection(key: string, value: Record<string, unknown>) {
    try {
      await apiRequest(`/api/settings/${key}`, {
        method: 'PUT',
        body: JSON.stringify(value),
      });
      onNotify('success', `Saved ${key} settings.`);
      onSettingsSaved();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : `Failed to save ${key} settings.`);
    }
  }

  async function handleDownloadBackup() {
    setBackupLoading(true);
    try {
      const dateStr = new Date().toISOString().slice(0, 10);
      await downloadAuthenticatedFile('/api/admin/backup', `calltracker-backup-${dateStr}.json`);
      onNotify('success', 'Sanitized PostgreSQL backup downloaded (JSON).');
      await loadAudit(1);
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to export backup.');
    } finally {
      setBackupLoading(false);
    }
  }

  async function handleExportAuditExcel() {
    try {
      const qs = new URLSearchParams({ format: 'xlsx' });
      if (auditSearch.trim()) qs.set('search', auditSearch.trim());
      if (auditAction.trim()) qs.set('action', auditAction.trim());
      if (auditEntity.trim()) qs.set('entityType', auditEntity.trim());
      if (auditFrom) qs.set('fromDate', auditFrom);
      if (auditTo) qs.set('toDate', auditTo);
      await downloadAuthenticatedFile(`/api/audit-logs?${qs.toString()}`, 'audit-logs.xlsx');
      onNotify('success', 'Audit logs exported to Excel.');
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to export audit logs.');
    }
  }

  async function handlePasswordChange(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiRequest('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setCurrentPassword('');
      setNewPassword('');
      onNotify('success', 'Password updated successfully.');
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to change password.');
    }
  }

  async function sendAnnouncement(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiRequest('/api/notifications', {
        method: 'POST',
        body: JSON.stringify({
          recipientType: 'all',
          title: announcementTitle,
          message: announcementMsg,
          type: 'announcement',
        }),
      });
      setAnnouncementTitle('');
      setAnnouncementMsg('');
      onNotify('success', 'Announcement broadcast to all users.');
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to send announcement.');
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="System Settings, Backup & Audit Logs"
        subtitle="Configure organization profile, shift rules, GPS intervals, payroll defaults, notifications, security passwords, sanitized database backups, and audit log exports."
        actions={
          isSuperAdmin && (
            <Button size="sm" onClick={handleDownloadBackup} disabled={backupLoading}>
              <Database className="w-3.5 h-3.5" />
              {backupLoading ? 'Preparing Backup...' : 'Download DB Backup (JSON)'}
            </Button>
          )
        }
      />

      {canEditSettings && (
        <div className="grid lg:grid-cols-2 gap-6">
          <Surface className="p-6 space-y-4">
            <h3 className="text-sm font-semibold font-display">Company Profile</h3>
            <Input
              label="Company Name"
              value={String(company['companyName'] ?? '')}
              onChange={(e) => setCompany({ ...company, companyName: e.target.value })}
            />
            <Input
              label="Company Logo URL (optional https://)"
              value={String(company['logoUrl'] ?? '')}
              onChange={(e) => setCompany({ ...company, logoUrl: e.target.value })}
            />
            <div className="grid sm:grid-cols-2 gap-3">
              <Input
                label="Contact Number"
                value={String(company['contactNumber'] ?? '')}
                onChange={(e) => setCompany({ ...company, contactNumber: e.target.value })}
              />
              <Input
                label="Company Email"
                value={String(company['email'] ?? '')}
                onChange={(e) => setCompany({ ...company, email: e.target.value })}
              />
            </div>
            <Input
              label="Address"
              value={String(company['address'] ?? '')}
              onChange={(e) => setCompany({ ...company, address: e.target.value })}
            />
            <div className="flex justify-end">
              <Button size="sm" onClick={() => saveSection('company', company)}>
                <Save className="w-3.5 h-3.5" />
                Save Company
              </Button>
            </div>
          </Surface>

          <Surface className="p-6 space-y-4">
            <h3 className="text-sm font-semibold font-display">Working Hours &amp; Attendance Rules</h3>
            <div className="grid sm:grid-cols-2 gap-3">
              <Input
                label="Shift Start Time"
                type="time"
                value={String(attendance['workStartTime'] ?? '09:30')}
                onChange={(e) => setAttendance({ ...attendance, workStartTime: e.target.value })}
              />
              <Input
                label="Shift End Time"
                type="time"
                value={String(attendance['workEndTime'] ?? '18:30')}
                onChange={(e) => setAttendance({ ...attendance, workEndTime: e.target.value })}
              />
              <Input
                label="Late Grace Minutes"
                type="number"
                value={String(attendance['graceMinutes'] ?? 15)}
                onChange={(e) => setAttendance({ ...attendance, graceMinutes: Number(e.target.value) })}
              />
              <Input
                label="Half Day Threshold (hrs)"
                type="number"
                step="0.5"
                value={String(attendance['halfDayHours'] ?? 4.5)}
                onChange={(e) => setAttendance({ ...attendance, halfDayHours: Number(e.target.value) })}
              />
            </div>
            <Input
              label="Weekly Holiday(s)"
              placeholder="e.g. Sunday"
              value={String(attendance['weeklyHoliday'] ?? 'Sunday')}
              onChange={(e) => setAttendance({ ...attendance, weeklyHoliday: e.target.value })}
            />
            <div className="flex justify-end">
              <Button size="sm" onClick={() => saveSection('attendance', attendance)}>
                <Save className="w-3.5 h-3.5" />
                Save Attendance
              </Button>
            </div>
          </Surface>

          <Surface className="p-6 space-y-4">
            <h3 className="text-sm font-semibold font-display">GPS Tracking Configuration</h3>
            <div className="grid sm:grid-cols-2 gap-3">
              <Input
                label="Update Interval (seconds)"
                type="number"
                min="15"
                value={String(gps['updateIntervalSeconds'] ?? 60)}
                onChange={(e) => setGps({ ...gps, updateIntervalSeconds: Number(e.target.value) })}
              />
              <Input
                label="Stale Threshold (minutes)"
                type="number"
                min="2"
                value={String(gps['staleThresholdMinutes'] ?? 10)}
                onChange={(e) => setGps({ ...gps, staleThresholdMinutes: Number(e.target.value) })}
              />
            </div>
            <div className="flex justify-end">
              <Button size="sm" onClick={() => saveSection('gps', gps)}>
                <Save className="w-3.5 h-3.5" />
                Save GPS Settings
              </Button>
            </div>
          </Surface>

          <Surface className="p-6 space-y-4">
            <h3 className="text-sm font-semibold font-display">Payroll &amp; Leave Defaults</h3>
            <div className="grid sm:grid-cols-3 gap-3">
              <Input
                label="Casual Leaves/yr"
                type="number"
                value={String(payroll['defaultCasualLeaves'] ?? 12)}
                onChange={(e) => setPayroll({ ...payroll, defaultCasualLeaves: Number(e.target.value) })}
              />
              <Input
                label="Sick Leaves/yr"
                type="number"
                value={String(payroll['defaultSickLeaves'] ?? 8)}
                onChange={(e) => setPayroll({ ...payroll, defaultSickLeaves: Number(e.target.value) })}
              />
              <Input
                label="Earned Leaves/yr"
                type="number"
                value={String(payroll['defaultEarnedLeaves'] ?? 15)}
                onChange={(e) => setPayroll({ ...payroll, defaultEarnedLeaves: Number(e.target.value) })}
              />
            </div>
            <Select
              label="Deduct Absent Days Automatically"
              value={String(payroll['deductAbsentDays'] ?? true)}
              onChange={(e) => setPayroll({ ...payroll, deductAbsentDays: e.target.value === 'true' })}
            >
              <option value="true">Enabled</option>
              <option value="false">Disabled</option>
            </Select>
            <div className="flex justify-end">
              <Button size="sm" onClick={() => saveSection('payroll', payroll)}>
                <Save className="w-3.5 h-3.5" />
                Save Payroll
              </Button>
            </div>
          </Surface>

          <Surface className="p-6 space-y-4">
            <h3 className="text-sm font-semibold font-display">Notification &amp; Reminder Preferences</h3>
            <div className="grid sm:grid-cols-2 gap-3">
              <Select
                label="Overdue Follow-up Alerts"
                value={String(notifSettings['followupAlerts'] ?? true)}
                onChange={(e) => setNotifSettings({ ...notifSettings, followupAlerts: e.target.value === 'true' })}
              >
                <option value="true">Enabled</option>
                <option value="false">Disabled</option>
              </Select>
              <Select
                label="Attendance Late Alerts"
                value={String(notifSettings['attendanceAlerts'] ?? true)}
                onChange={(e) => setNotifSettings({ ...notifSettings, attendanceAlerts: e.target.value === 'true' })}
              >
                <option value="true">Enabled</option>
                <option value="false">Disabled</option>
              </Select>
            </div>
            <div className="flex justify-end">
              <Button size="sm" onClick={() => saveSection('notifications', notifSettings)}>
                <Save className="w-3.5 h-3.5" />
                Save Notifications
              </Button>
            </div>
          </Surface>

          <Surface className="p-6 space-y-4">
            <h3 className="text-sm font-semibold font-display">Backup Policy</h3>
            <div className="grid sm:grid-cols-2 gap-3">
              <Select
                label="Scheduled Backup Reminder"
                value={String(backupSettings['frequency'] ?? 'weekly')}
                onChange={(e) => setBackupSettings({ ...backupSettings, frequency: e.target.value })}
              >
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
              </Select>
              <Input
                label="Retention (days)"
                type="number"
                min="7"
                value={String(backupSettings['retentionDays'] ?? 30)}
                onChange={(e) => setBackupSettings({ ...backupSettings, retentionDays: Number(e.target.value) })}
              />
            </div>
            <p className="text-xs text-slate-500">
              JSON backups exclude password hashes and active session tokens. For full disaster recovery, use PostgreSQL <code>pg_dump</code> / Cloud SQL automated backups as documented in <code>/docs/DEPLOYMENT.md</code>.
            </p>
            <div className="flex justify-end">
              <Button size="sm" onClick={() => saveSection('backup', backupSettings)}>
                <Save className="w-3.5 h-3.5" />
                Save Backup Policy
              </Button>
            </div>
          </Surface>
        </div>
      )}

      {/* Password & Broadcast Announcement */}
      <div className="grid lg:grid-cols-2 gap-6">
        <Surface className="p-6">
          <h3 className="text-sm font-semibold font-display mb-4">Change Account Password</h3>
          <form onSubmit={handlePasswordChange} className="space-y-3">
            <Input
              label="Current Password (if already set)"
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
            />
            <Input
              label="New Password (min 8 chars)"
              type="password"
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
            <Button type="submit" size="sm">
              <Lock className="w-3.5 h-3.5" />
              Update Password
            </Button>
          </form>
        </Surface>

        {['super_admin', 'admin', 'manager'].includes(user.roleSlug) && (
          <Surface className="p-6">
            <h3 className="text-sm font-semibold font-display mb-4">Send Admin Announcement</h3>
            <form onSubmit={sendAnnouncement} className="space-y-3">
              <Input
                label="Title"
                required
                placeholder="e.g. Monthly Team Review"
                value={announcementTitle}
                onChange={(e) => setAnnouncementTitle(e.target.value)}
              />
              <Textarea
                label="Message"
                required
                rows={2}
                placeholder="Announcement visible to all logged-in employees and admins..."
                value={announcementMsg}
                onChange={(e) => setAnnouncementMsg(e.target.value)}
              />
              <Button type="submit" size="sm">
                <Send className="w-3.5 h-3.5" />
                Broadcast Notification
              </Button>
            </form>
          </Surface>
        )}
      </div>

      {/* Audit Logs with filters, pagination, and Excel export */}
      {canViewAudit && (
        <Surface className="overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm font-semibold font-display">
              Security &amp; Activity Audit Log ({auditTotal})
            </div>
            <Button size="sm" variant="secondary" onClick={handleExportAuditExcel}>
              <Download className="w-3.5 h-3.5" />
              Export Excel
            </Button>
          </div>
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 grid sm:grid-cols-2 lg:grid-cols-6 gap-2 items-end">
            <Input
              label="Search"
              placeholder="Actor, details..."
              value={auditSearch}
              onChange={(e) => setAuditSearch(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void loadAudit(1)}
            />
            <Input
              label="Action"
              placeholder="e.g. LOGIN, SALARY"
              value={auditAction}
              onChange={(e) => setAuditAction(e.target.value)}
            />
            <Select label="Entity" value={auditEntity} onChange={(e) => setAuditEntity(e.target.value)}>
              <option value="">All Entities</option>
              <option value="employees">Employees</option>
              <option value="customers">PACS Societies</option>
              <option value="calls">Calls</option>
              <option value="customer_visits">PACS Visits</option>
              <option value="attendance">Attendance</option>
              <option value="leave_requests">Leaves</option>
              <option value="salary">Salary</option>
              <option value="admins">Admins</option>
              <option value="roles">Roles</option>
              <option value="app_settings">Settings</option>
              <option value="system">System / Backup</option>
            </Select>
            <Input label="From" type="date" value={auditFrom} onChange={(e) => setAuditFrom(e.target.value)} />
            <Input label="To" type="date" value={auditTo} onChange={(e) => setAuditTo(e.target.value)} />
            <Button variant="secondary" onClick={() => void loadAudit(1)}>
              <Search className="w-3.5 h-3.5" />
              Filter
            </Button>
          </div>
          <div className="overflow-x-auto max-h-96">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 sticky top-0 text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Timestamp</th>
                  <th className="px-4 py-2.5">Actor</th>
                  <th className="px-4 py-2.5">Action</th>
                  <th className="px-4 py-2.5">Entity</th>
                  <th className="px-4 py-2.5">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
                {auditLogs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-6 text-center text-slate-500">
                      No matching audit entries.
                    </td>
                  </tr>
                ) : (
                  auditLogs.map((l) => (
                    <tr key={l.id}>
                      <td className="px-4 py-2 whitespace-nowrap">{new Date(l.createdAt).toLocaleString()}</td>
                      <td className="px-4 py-2">{l.actorName || l.actorEmail || 'System'}</td>
                      <td className="px-4 py-2 font-mono font-medium">{l.action}</td>
                      <td className="px-4 py-2">{l.entityType} {l.entityId ? `#${l.entityId}` : ''}</td>
                      <td className="px-4 py-2 max-w-md truncate text-slate-500">{l.details}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {auditTotalPages > 1 && (
            <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs">
              <span className="text-slate-500 tabular-nums">Page {auditPage} of {auditTotalPages}</span>
              <div className="flex gap-2">
                <Button size="sm" variant="secondary" disabled={auditPage <= 1} onClick={() => void loadAudit(auditPage - 1)}>
                  <ChevronLeft className="w-3.5 h-3.5" />
                  Prev
                </Button>
                <Button size="sm" variant="secondary" disabled={auditPage >= auditTotalPages} onClick={() => void loadAudit(auditPage + 1)}>
                  Next
                  <ChevronRight className="w-3.5 h-3.5" />
                </Button>
              </div>
            </div>
          )}
        </Surface>
      )}
    </div>
  );
}
