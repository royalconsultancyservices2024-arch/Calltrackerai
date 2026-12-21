import React, { useEffect, useState } from 'react';
import { Plus, Shield, LogOut, Pencil, KeyRound } from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import type { AdminUser, AuthUser, RoleRecord, SessionRecord } from '../types.ts';
import {
  Button,
  ConfirmDialog,
  Input,
  Modal,
  PageHeader,
  Select,
  StatusText,
  Surface,
} from './ui/Primitives.tsx';

export function RolesView({
  user,
  onNotify,
}: {
  user: AuthUser;
  onNotify: (type: 'success' | 'error' | 'info', msg: string) => void;
}) {
  const [roles, setRoles] = useState<RoleRecord[]>([]);
  const [admins, setAdmins] = useState<AdminUser[]>([]);
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [selectedRoleId, setSelectedRoleId] = useState<number | null>(null);
  const [addAdminOpen, setAddAdminOpen] = useState(false);
  const [editAdmin, setEditAdmin] = useState<{ id: number; name: string; mobile: string; roleSlug: string } | null>(null);
  const [resetTarget, setResetTarget] = useState<AdminUser | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [revokeTarget, setRevokeTarget] = useState<SessionRecord | null>(null);
  const [sessionFilter, setSessionFilter] = useState<'all' | 'active' | 'ended'>('all');

  const [newAdmin, setNewAdmin] = useState({
    name: '',
    email: '',
    mobile: '',
    password: '',
    roleSlug: 'admin',
  });

  const isSuperAdmin = user.roleSlug === 'super_admin';

  async function loadData() {
    try {
      const [rRes, sRes] = await Promise.all([
        apiRequest<{ roles: RoleRecord[]; admins: AdminUser[] }>('/api/roles'),
        apiRequest<{ sessions: SessionRecord[] }>('/api/auth/sessions').catch(() => ({ sessions: [] })),
      ]);
      setRoles(rRes.roles);
      setAdmins(rRes.admins);
      setSessions(sRes.sessions);
      if (!selectedRoleId && rRes.roles.length > 0) {
        setSelectedRoleId(rRes.roles[0].id);
      }
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to load RBAC data.');
    }
  }

  useEffect(() => {
    void loadData();
  }, []);

  const activeRole = roles.find((r) => r.id === selectedRoleId);

  function togglePerm(module: string, field: 'canView' | 'canCreate' | 'canEdit' | 'canDelete' | 'canExport') {
    if (!isSuperAdmin || !activeRole) return;
    setRoles((prev) =>
      prev.map((r) =>
        r.id !== activeRole.id
          ? r
          : {
              ...r,
              permissions: r.permissions.map((p) =>
                p.module !== module ? p : { ...p, [field]: !p[field] },
              ),
            },
      ),
    );
  }

  async function savePermissions() {
    if (!activeRole) return;
    try {
      await apiRequest(`/api/roles/${activeRole.id}/permissions`, {
        method: 'PUT',
        body: JSON.stringify({ permissions: activeRole.permissions }),
      });
      onNotify('success', `Saved permissions for ${activeRole.name}.`);
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to save permissions.');
    }
  }

  async function handleCreateAdmin(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiRequest('/api/admins', {
        method: 'POST',
        body: JSON.stringify(newAdmin),
      });
      onNotify('success', 'Admin user created.');
      setAddAdminOpen(false);
      setNewAdmin({ name: '', email: '', mobile: '', password: '', roleSlug: 'admin' });
      await loadData();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to create admin.');
    }
  }

  async function handleEditAdmin(e: React.FormEvent) {
    e.preventDefault();
    if (!editAdmin) return;
    try {
      await apiRequest(`/api/admins/${editAdmin.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: editAdmin.name,
          mobile: editAdmin.mobile,
          roleSlug: editAdmin.roleSlug,
        }),
      });
      onNotify('success', 'Admin account updated.');
      setEditAdmin(null);
      await loadData();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to update admin.');
    }
  }

  async function handleResetPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!resetTarget) return;
    try {
      await apiRequest(`/api/admins/${resetTarget.id}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ newPassword: resetPassword }),
      });
      onNotify('success', `Password reset for ${resetTarget.email}.`);
      setResetTarget(null);
      setResetPassword('');
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to reset password.');
    }
  }

  async function toggleAdminStatus(adm: AdminUser) {
    try {
      const next = adm.status === 'active' ? 'inactive' : 'active';
      await apiRequest(`/api/admins/${adm.id}/status`, {
        method: 'PUT',
        body: JSON.stringify({ status: next }),
      });
      onNotify('success', `${adm.name} set to ${next}.`);
      await loadData();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to update admin status.');
    }
  }

  async function confirmRevokeSession() {
    if (!revokeTarget) return;
    try {
      await apiRequest(`/api/auth/sessions/${revokeTarget.id}/revoke`, { method: 'POST' });
      onNotify('success', 'Session revoked (forced logout).');
      setRevokeTarget(null);
      await loadData();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to revoke session.');
    }
  }

  const roleSlugForId = (roleId: number | null) => roles.find((r) => r.id === roleId)?.slug || 'admin';
  const roleNameForId = (roleId: number | null) => roles.find((r) => r.id === roleId)?.name || 'Admin';

  const visibleSessions = sessions.filter((s) => {
    if (sessionFilter === 'active') return s.isActive;
    if (sessionFilter === 'ended') return !s.isActive;
    return true;
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Users, Roles & Active Sessions"
        subtitle="Manage administrator accounts, reset passwords, configure module-level RBAC permissions, review login history, and force-logout active sessions."
        actions={
          isSuperAdmin && (
            <Button size="sm" onClick={() => setAddAdminOpen(true)}>
              <Plus className="w-4 h-4" />
              Add Admin User
            </Button>
          )
        }
      />

      {/* Role Permissions Matrix */}
      <Surface className="overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex flex-wrap gap-1 p-1 rounded-lg bg-slate-200/70 dark:bg-slate-800/80">
            {roles.map((r) => (
              <button
                key={r.id}
                onClick={() => setSelectedRoleId(r.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                  selectedRoleId === r.id
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {r.name}
              </button>
            ))}
          </div>
          {isSuperAdmin && activeRole && activeRole.slug !== 'super_admin' && (
            <Button size="sm" onClick={savePermissions}>
              <Shield className="w-3.5 h-3.5" />
              Save Permissions
            </Button>
          )}
        </div>

        {activeRole && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 font-medium text-slate-500">
                <tr>
                  <th className="px-4 py-3">Module</th>
                  <th className="px-4 py-3 text-center">View</th>
                  <th className="px-4 py-3 text-center">Create</th>
                  <th className="px-4 py-3 text-center">Edit</th>
                  <th className="px-4 py-3 text-center">Delete</th>
                  <th className="px-4 py-3 text-center">Export</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {activeRole.permissions.map((p) => (
                  <tr key={p.module}>
                    <td className="px-4 py-2.5 font-medium capitalize">
                      {p.module === 'customers' ? 'PACS Management' : p.module === 'visits' ? 'PACS Visits' : p.module}
                    </td>
                    {(['canView', 'canCreate', 'canEdit', 'canDelete', 'canExport'] as const).map((field) => (
                      <td key={field} className="px-4 py-2.5 text-center">
                        <input
                          type="checkbox"
                          checked={p[field]}
                          disabled={!isSuperAdmin || activeRole.slug === 'super_admin'}
                          onChange={() => togglePerm(p.module, field)}
                          className="rounded border-slate-300 text-blue-600 focus:ring-blue-600 cursor-pointer disabled:opacity-50"
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Surface>

      {/* Admin Users */}
      <Surface className="overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 text-sm font-semibold font-display">
          Administrator Accounts ({admins.length})
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Name</th>
                <th className="px-4 py-2.5">Email</th>
                <th className="px-4 py-2.5">Role</th>
                <th className="px-4 py-2.5">Last Login</th>
                <th className="px-4 py-2.5">Status</th>
                {isSuperAdmin && <th className="px-4 py-2.5 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {admins.map((a) => (
                <tr key={a.id}>
                  <td className="px-4 py-2.5 font-medium">{a.name}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-500">{a.email}</td>
                  <td className="px-4 py-2.5 text-xs">{roleNameForId(a.roleId)}</td>
                  <td className="px-4 py-2.5 text-xs tabular-nums text-slate-500">
                    {a.lastLoginAt ? new Date(a.lastLoginAt).toLocaleString() : 'Never'}
                  </td>
                  <td className="px-4 py-2.5">
                    <StatusText status={a.status} />
                  </td>
                  {isSuperAdmin && (
                    <td className="px-4 py-2.5 text-right">
                      <div className="inline-flex flex-wrap justify-end gap-1">
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() =>
                            setEditAdmin({
                              id: a.id,
                              name: a.name,
                              mobile: a.mobile || '',
                              roleSlug: roleSlugForId(a.roleId),
                            })
                          }
                        >
                          <Pencil className="w-3 h-3" />
                          Edit
                        </Button>
                        <Button size="sm" variant="secondary" onClick={() => setResetTarget(a)}>
                          <KeyRound className="w-3 h-3" />
                          Reset
                        </Button>
                        {a.id !== user.id && (
                          <Button size="sm" variant="secondary" onClick={() => toggleAdminStatus(a)}>
                            {a.status === 'active' ? 'Deactivate' : 'Activate'}
                          </Button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Surface>

      {/* Active Sessions & Login History */}
      <Surface className="overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-semibold font-display">
            Login History &amp; Active Sessions ({visibleSessions.length})
          </div>
          <div className="inline-flex gap-1 p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs">
            {(['all', 'active', 'ended'] as const).map((f) => (
              <button
                key={f}
                onClick={() => setSessionFilter(f)}
                className={`px-2.5 py-1 rounded-md capitalize cursor-pointer ${
                  sessionFilter === f
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-500'
                }`}
              >
                {f}
              </button>
            ))}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500">
              <tr>
                <th className="px-4 py-2.5">User</th>
                <th className="px-4 py-2.5">Type</th>
                <th className="px-4 py-2.5">IP</th>
                <th className="px-4 py-2.5">Login At</th>
                <th className="px-4 py-2.5">Logout At</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
              {visibleSessions.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center text-slate-500">
                    No matching login sessions found.
                  </td>
                </tr>
              ) : (
                visibleSessions.map((s) => (
                  <tr key={s.id}>
                    <td className="px-4 py-2.5">{s.displayName || s.email}</td>
                    <td className="px-4 py-2.5 capitalize">{s.userType}</td>
                    <td className="px-4 py-2.5 font-mono">{s.ipAddress || '—'}</td>
                    <td className="px-4 py-2.5">{new Date(s.loginAt).toLocaleString()}</td>
                    <td className="px-4 py-2.5 text-slate-500">
                      {s.logoutAt ? new Date(s.logoutAt).toLocaleString() : '—'}
                    </td>
                    <td className="px-4 py-2.5">
                      <StatusText status={s.isActive ? 'active' : 'inactive'} />
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {s.isActive && (
                        <Button size="sm" variant="secondary" onClick={() => setRevokeTarget(s)}>
                          <LogOut className="w-3 h-3 text-rose-600" />
                          Force Logout
                        </Button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Surface>

      {/* Create Admin */}
      <Modal open={addAdminOpen} title="Add Administrator User" onClose={() => setAddAdminOpen(false)} maxWidth="max-w-md">
        <form onSubmit={handleCreateAdmin} className="space-y-4">
          <Input label="Full Name" required value={newAdmin.name} onChange={(e) => setNewAdmin({ ...newAdmin, name: e.target.value })} />
          <Input label="Email Address" type="email" required value={newAdmin.email} onChange={(e) => setNewAdmin({ ...newAdmin, email: e.target.value })} />
          <Input label="Mobile Number" value={newAdmin.mobile} onChange={(e) => setNewAdmin({ ...newAdmin, mobile: e.target.value })} />
          <Select label="Role" value={newAdmin.roleSlug} onChange={(e) => setNewAdmin({ ...newAdmin, roleSlug: e.target.value })}>
            <option value="super_admin">Super Admin</option>
            <option value="admin">Admin</option>
            <option value="manager">Manager</option>
          </Select>
          <Input label="Password (optional for Google SSO, min 8 chars)" type="password" minLength={8} value={newAdmin.password} onChange={(e) => setNewAdmin({ ...newAdmin, password: e.target.value })} />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setAddAdminOpen(false)}>Cancel</Button>
            <Button type="submit">Create User</Button>
          </div>
        </form>
      </Modal>

      {/* Edit Admin */}
      <Modal open={Boolean(editAdmin)} title="Edit Administrator User" onClose={() => setEditAdmin(null)} maxWidth="max-w-md">
        {editAdmin && (
          <form onSubmit={handleEditAdmin} className="space-y-4">
            <Input label="Full Name" required value={editAdmin.name} onChange={(e) => setEditAdmin({ ...editAdmin, name: e.target.value })} />
            <Input label="Mobile Number" value={editAdmin.mobile} onChange={(e) => setEditAdmin({ ...editAdmin, mobile: e.target.value })} />
            <Select label="Role" value={editAdmin.roleSlug} onChange={(e) => setEditAdmin({ ...editAdmin, roleSlug: e.target.value })}>
              <option value="super_admin">Super Admin</option>
              <option value="admin">Admin</option>
              <option value="manager">Manager</option>
            </Select>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" onClick={() => setEditAdmin(null)}>Cancel</Button>
              <Button type="submit">Save Changes</Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Reset Admin Password */}
      <Modal
        open={Boolean(resetTarget)}
        title={resetTarget ? `Reset Password · ${resetTarget.name}` : ''}
        onClose={() => setResetTarget(null)}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleResetPassword} className="space-y-4">
          <Input
            label="New Password (min 8 chars)"
            type="password"
            required
            minLength={8}
            value={resetPassword}
            onChange={(e) => setResetPassword(e.target.value)}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setResetTarget(null)}>Cancel</Button>
            <Button type="submit">Reset Password</Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        title="Force Logout Session"
        message={
          revokeTarget
            ? `Immediately revoke the active session for ${revokeTarget.displayName || revokeTarget.email}? They will be required to sign in again.`
            : ''
        }
        confirmLabel="Force Logout"
        danger
        onCancel={() => setRevokeTarget(null)}
        onConfirm={() => void confirmRevokeSession()}
      />
    </div>
  );
}
