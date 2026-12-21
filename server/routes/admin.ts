import { Router } from 'express';
import ExcelJS from 'exceljs';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { desc, eq } from 'drizzle-orm';
import { db } from '../../src/db/index.ts';
import {
  admins,
  employees,
  customers,
  calls,
  customerVisits,
  attendance,
  holidays,
  leaveRequests,
  salary,
  salaryPayments,
  employeeLocations,
  followups,
  notifications,
  roles,
  permissions,
  auditLogs,
  appSettings,
} from '../../src/db/schema.ts';
import { haversineKm, logAudit, neutralizeCsvCell } from '../../src/db/bootstrap.ts';
import {
  requireAuth,
  requirePermission,
  requireAdminOrManager,
  type AuthRequest,
} from '../../src/middleware/auth.ts';

const router = Router();

function userCanSeeNotification(
  n: typeof notifications.$inferSelect,
  auth: NonNullable<AuthRequest['auth']>,
): boolean {
  if (n.recipientType === 'all') return true;
  if (auth.userType === 'admin' && n.recipientType === 'admin') return true;
  if (auth.userType === 'employee' && n.recipientType === 'employee' && n.recipientId === auth.id) {
    return true;
  }
  return false;
}

// ==================== NOTIFICATIONS ====================
router.get('/notifications', requireAuth, async (req: AuthRequest, res) => {
  try {
    const filter = String(req.query.filter ?? 'all').toLowerCase(); // all, unread, read
    const all = await db.select().from(notifications).orderBy(desc(notifications.createdAt)).limit(200);
    const mine = all.filter((n) => userCanSeeNotification(n, req.auth!));
    const filtered =
      filter === 'unread' ? mine.filter((n) => !n.isRead) : filter === 'read' ? mine.filter((n) => n.isRead) : mine;
    res.json({
      notifications: filtered,
      unreadCount: mine.filter((n) => !n.isRead).length,
      totalCount: mine.length,
    });
  } catch (error) {
    console.error('List notifications error:', error);
    res.status(500).json({ error: 'Failed to load notifications.' });
  }
});

router.post('/notifications', requireAuth, requireAdminOrManager, async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      recipientType: z.enum(['all', 'admin', 'employee']).default('all'),
      recipientId: z.coerce.number().int().positive().nullable().optional(),
      title: z.string().trim().min(2).max(160),
      message: z.string().trim().min(2).max(1000),
      type: z.enum(['info', 'followup', 'leave', 'alert', 'announcement']).default('announcement'),
      linkModule: z.string().trim().max(40).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Title and message are required.' });
      return;
    }
    const [created] = await db.insert(notifications).values(parsed.data).returning();
    res.status(201).json({ notification: created });
  } catch (error) {
    console.error('Create notification error:', error);
    res.status(500).json({ error: 'Failed to send notification.' });
  }
});

router.put('/notifications/read-all', requireAuth, async (req: AuthRequest, res) => {
  try {
    const all = await db.select().from(notifications).where(eq(notifications.isRead, false)).limit(500);
    const mineIds = all.filter((n) => userCanSeeNotification(n, req.auth!)).map((n) => n.id);
    for (const id of mineIds) {
      await db.update(notifications).set({ isRead: true }).where(eq(notifications.id, id));
    }
    res.json({ ok: true, updatedCount: mineIds.length });
  } catch (error) {
    console.error('Mark all read error:', error);
    res.status(500).json({ error: 'Failed to mark notifications as read.' });
  }
});

router.put('/notifications/:id/read', requireAuth, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid notification ID.' });
      return;
    }
    const [target] = await db.select().from(notifications).where(eq(notifications.id, id)).limit(1);
    if (!target || !userCanSeeNotification(target, req.auth!)) {
      res.status(404).json({ error: 'Notification not found.' });
      return;
    }
    await db.update(notifications).set({ isRead: true }).where(eq(notifications.id, id));
    res.json({ ok: true });
  } catch (error) {
    console.error('Mark read error:', error);
    res.status(500).json({ error: 'Failed to update notification.' });
  }
});

router.delete('/notifications/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid notification ID.' });
      return;
    }
    const [target] = await db.select().from(notifications).where(eq(notifications.id, id)).limit(1);
    if (!target) {
      res.status(404).json({ error: 'Notification not found.' });
      return;
    }
    const isAdmin = req.auth!.userType === 'admin' || ['super_admin', 'admin', 'manager'].includes(req.auth!.roleSlug);
    if (!isAdmin && !(target.recipientType === 'employee' && target.recipientId === req.auth!.id)) {
      res.status(403).json({ error: 'Not authorized to delete this notification.' });
      return;
    }
    await db.delete(notifications).where(eq(notifications.id, id));
    res.json({ ok: true });
  } catch (error) {
    console.error('Delete notification error:', error);
    res.status(500).json({ error: 'Failed to delete notification.' });
  }
});

// Idempotently generate overdue follow-up alert notifications
router.post('/notifications/check-overdue-followups', requireAuth, async (req: AuthRequest, res) => {
  try {
    const todayStr = new Date().toISOString().slice(0, 10);
    const [allFollowups, existingNotifs] = await Promise.all([
      db.select().from(followups).where(eq(followups.status, 'Pending')),
      db.select().from(notifications).orderBy(desc(notifications.createdAt)).limit(300),
    ]);

    const overdue = allFollowups.filter((f) => f.followupDate < todayStr);
    const existingKeys = new Set(
      existingNotifs
        .filter((n) => n.type === 'followup' && new Date(n.createdAt).toISOString().slice(0, 10) === todayStr)
        .map((n) => `${n.title}|${n.recipientType}|${n.recipientId ?? ''}`),
    );

    let createdCount = 0;
    if (overdue.length > 0) {
      const adminTitle = `Overdue Follow-ups (${overdue.length})`;
      const adminKey = `${adminTitle}|admin|`;
      if (!existingKeys.has(adminKey)) {
        await db.insert(notifications).values({
          recipientType: 'admin',
          title: adminTitle,
          message: `There are ${overdue.length} pending follow-up(s) past their scheduled date. Review them in Calls & Follow-ups.`,
          type: 'followup',
          linkModule: 'calls',
        });
        createdCount += 1;
      }

      const byEmp: Record<number, number> = {};
      for (const f of overdue) {
        if (f.employeeId) byEmp[f.employeeId] = (byEmp[f.employeeId] || 0) + 1;
      }
      for (const [empIdStr, count] of Object.entries(byEmp)) {
        const empId = Number(empIdStr);
        const empTitle = `You have ${count} overdue follow-up(s)`;
        const empKey = `${empTitle}|employee|${empId}`;
        if (!existingKeys.has(empKey)) {
          await db.insert(notifications).values({
            recipientType: 'employee',
            recipientId: empId,
            title: empTitle,
            message: `Please complete your ${count} overdue customer follow-up(s).`,
            type: 'followup',
            linkModule: 'calls',
          });
          createdCount += 1;
        }
      }
    }

    res.json({ overdueCount: overdue.length, createdCount });
  } catch (error) {
    console.error('Check overdue followups error:', error);
    res.status(500).json({ error: 'Failed to check overdue follow-ups.' });
  }
});

// ==================== ROLES, PERMISSIONS & ADMIN USERS ====================
router.get('/roles', requireAuth, requirePermission('roles', 'canView'), async (_req, res) => {
  try {
    const [allRoles, allPerms, allAdmins] = await Promise.all([
      db.select().from(roles).orderBy(roles.id),
      db.select().from(permissions),
      db.select().from(admins).orderBy(desc(admins.createdAt)),
    ]);

    const safeAdmins = allAdmins.map(({ passwordHash: _ph, ...rest }) => rest);
    res.json({
      roles: allRoles.map((r) => ({
        ...r,
        permissions: allPerms.filter((p) => p.roleId === r.id),
      })),
      admins: safeAdmins,
    });
  } catch (error) {
    console.error('List roles error:', error);
    res.status(500).json({ error: 'Failed to load roles & permissions.' });
  }
});

router.put('/roles/:roleId/permissions', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (req.auth!.roleSlug !== 'super_admin') {
      res.status(403).json({ error: 'Only Super Admin can modify role permissions.' });
      return;
    }
    const roleId = Number(req.params.roleId);
    const schema = z.object({
      permissions: z.array(
        z.object({
          module: z.string().min(1),
          canView: z.boolean(),
          canCreate: z.boolean(),
          canEdit: z.boolean(),
          canDelete: z.boolean(),
          canExport: z.boolean(),
        }),
      ),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid permissions matrix.' });
      return;
    }

    for (const p of parsed.data.permissions) {
      await db
        .insert(permissions)
        .values({ roleId, ...p })
        .onConflictDoUpdate({
          target: [permissions.roleId, permissions.module],
          set: {
            canView: p.canView,
            canCreate: p.canCreate,
            canEdit: p.canEdit,
            canDelete: p.canDelete,
            canExport: p.canExport,
            updatedAt: new Date(),
          },
        });
    }

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'UPDATE_PERMISSIONS',
      entityType: 'roles',
      entityId: roleId,
      details: `Updated ${parsed.data.permissions.length} module permissions`,
      ipAddress: req.ip ?? '',
    });

    res.json({ ok: true });
  } catch (error) {
    console.error('Update permissions error:', error);
    res.status(500).json({ error: 'Failed to update permissions.' });
  }
});

router.post('/admins', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (req.auth!.roleSlug !== 'super_admin') {
      res.status(403).json({ error: 'Only Super Admin can create administrator accounts.' });
      return;
    }
    const schema = z.object({
      name: z.string().trim().min(2).max(120),
      email: z.string().trim().email(),
      mobile: z.string().trim().max(25).optional().default(''),
      password: z.string().min(8).max(128).optional().or(z.literal('')),
      roleSlug: z.enum(['super_admin', 'admin', 'manager']).default('admin'),
      status: z.enum(['active', 'inactive']).default('active'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid admin user data.' });
      return;
    }
    const [roleRow] = await db.select().from(roles).where(eq(roles.slug, parsed.data.roleSlug)).limit(1);
    const passwordHash = parsed.data.password ? await bcrypt.hash(parsed.data.password, 12) : '';
    const [created] = await db
      .insert(admins)
      .values({
        name: parsed.data.name,
        email: parsed.data.email.toLowerCase(),
        mobile: parsed.data.mobile,
        passwordHash,
        roleId: roleRow?.id ?? null,
        status: parsed.data.status,
      })
      .returning();

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'CREATE_ADMIN',
      entityType: 'admins',
      entityId: created.id,
      details: `Created admin ${created.email} (${parsed.data.roleSlug})`,
      ipAddress: req.ip ?? '',
    });

    const { passwordHash: _ph, ...safe } = created;
    res.status(201).json({ admin: safe });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : '';
    if (msg.includes('unique') || msg.includes('duplicate')) {
      res.status(409).json({ error: 'An admin with this email already exists.' });
      return;
    }
    console.error('Create admin error:', error);
    res.status(500).json({ error: 'Failed to create admin user.' });
  }
});

router.put('/admins/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (req.auth!.roleSlug !== 'super_admin') {
      res.status(403).json({ error: 'Only Super Admin can edit administrator accounts.' });
      return;
    }
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid admin ID.' });
      return;
    }
    const schema = z.object({
      name: z.string().trim().min(2).max(120),
      mobile: z.string().trim().max(25).optional().default(''),
      roleSlug: z.enum(['super_admin', 'admin', 'manager']),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid admin update data.' });
      return;
    }
    const [roleRow] = await db.select().from(roles).where(eq(roles.slug, parsed.data.roleSlug)).limit(1);
    const [updated] = await db
      .update(admins)
      .set({
        name: parsed.data.name,
        mobile: parsed.data.mobile,
        roleId: roleRow?.id ?? null,
        updatedAt: new Date(),
      })
      .where(eq(admins.id, id))
      .returning();

    if (!updated) {
      res.status(404).json({ error: 'Admin user not found.' });
      return;
    }

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'UPDATE_ADMIN',
      entityType: 'admins',
      entityId: id,
      details: `Updated admin ${updated.email} -> role ${parsed.data.roleSlug}`,
      ipAddress: req.ip ?? '',
    });

    const { passwordHash: _ph, ...safe } = updated;
    res.json({ admin: safe });
  } catch (error) {
    console.error('Update admin error:', error);
    res.status(500).json({ error: 'Failed to update admin user.' });
  }
});

router.post('/admins/:id/reset-password', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (req.auth!.roleSlug !== 'super_admin') {
      res.status(403).json({ error: 'Only Super Admin can reset administrator passwords.' });
      return;
    }
    const id = Number(req.params.id);
    const schema = z.object({ newPassword: z.string().min(8).max(128) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'New password must be at least 8 characters.' });
      return;
    }
    const passwordHash = await bcrypt.hash(parsed.data.newPassword, 12);
    const [updated] = await db
      .update(admins)
      .set({ passwordHash, updatedAt: new Date() })
      .where(eq(admins.id, id))
      .returning();
    if (!updated) {
      res.status(404).json({ error: 'Admin user not found.' });
      return;
    }
    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'RESET_ADMIN_PASSWORD',
      entityType: 'admins',
      entityId: id,
      details: `Password reset for ${updated.email}`,
      ipAddress: req.ip ?? '',
    });
    res.json({ ok: true });
  } catch (error) {
    console.error('Reset admin password error:', error);
    res.status(500).json({ error: 'Failed to reset password.' });
  }
});

router.post('/employees/:id/reset-password', requireAuth, requireAdminOrManager, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const schema = z.object({ newPassword: z.string().min(8).max(128) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'New password must be at least 8 characters.' });
      return;
    }
    const passwordHash = await bcrypt.hash(parsed.data.newPassword, 12);
    const [updated] = await db
      .update(employees)
      .set({ passwordHash, updatedAt: new Date() })
      .where(eq(employees.id, id))
      .returning();
    if (!updated) {
      res.status(404).json({ error: 'Employee not found.' });
      return;
    }
    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'RESET_EMPLOYEE_PASSWORD',
      entityType: 'employees',
      entityId: id,
      details: `Password reset for employee ${updated.employeeCode} (${updated.email})`,
      ipAddress: req.ip ?? '',
    });
    res.json({ ok: true });
  } catch (error) {
    console.error('Reset employee password error:', error);
    res.status(500).json({ error: 'Failed to reset employee password.' });
  }
});

router.put('/admins/:id/status', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (req.auth!.roleSlug !== 'super_admin') {
      res.status(403).json({ error: 'Only Super Admin can change admin account status.' });
      return;
    }
    const id = Number(req.params.id);
    const status = req.body?.status === 'inactive' ? 'inactive' : 'active';
    const [updated] = await db
      .update(admins)
      .set({ status, updatedAt: new Date() })
      .where(eq(admins.id, id))
      .returning();
    if (!updated) {
      res.status(404).json({ error: 'Admin user not found.' });
      return;
    }
    const { passwordHash: _ph, ...safe } = updated;
    res.json({ admin: safe });
  } catch (error) {
    console.error('Update admin status error:', error);
    res.status(500).json({ error: 'Failed to update admin status.' });
  }
});

// ==================== REPORTS & ANALYTICS (12 REPORTS) ====================
router.get('/reports/:type', requireAuth, requirePermission('reports', 'canView'), async (req, res) => {
  try {
    const type = req.params.type;
    const fromDate = String(req.query.fromDate ?? '').trim();
    const toDate = String(req.query.toDate ?? '').trim();
    const status = String(req.query.status ?? '').trim();
    const search = String(req.query.search ?? '').trim().toLowerCase();
    const sortBy = String(req.query.sortBy ?? '').trim();
    const sortDir = String(req.query.sortDir ?? 'desc').toLowerCase() === 'asc' ? 'asc' : 'desc';
    const employeeId = req.query.employeeId ? Number(req.query.employeeId) : null;
    const customerId = req.query.pacsId
      ? Number(req.query.pacsId)
      : req.query.customerId
        ? Number(req.query.customerId)
        : null;
    const format = String(req.query.format ?? 'json').toLowerCase();
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize ?? 50) || 50));

    const [emps, custs] = await Promise.all([
      db.select().from(employees),
      db.select().from(customers).orderBy(desc(customers.id)),
    ]);
    const empName: Record<number, string> = {};
    for (const e of emps) empName[e.id] = e.name;
    const custName: Record<number, string> = {};
    const custCode: Record<number, string> = {};
    for (const c of custs) {
      custName[c.id] = c.name;
      custCode[c.id] = c.customerCode;
    }

    let columns: string[] = [];
    let rows: Array<Record<string, unknown>> = [];

    const maskId = (val: string | null | undefined, isAadhaar: boolean) => {
      const clean = String(val ?? '').replace(/[\s-]/g, '').trim().toUpperCase();
      if (!clean) return '';
      if (isAadhaar) return clean.length >= 4 ? `XXXX-XXXX-${clean.slice(-4)}` : 'XXXX-XXXX-XXXX';
      return clean.length >= 4 ? `${'X'.repeat(Math.max(0, clean.length - 4))}${clean.slice(-4)}` : 'XXXXXXXXXX';
    };

    if (type === 'employees') {
      columns = ['Employee ID', 'Name', 'Father Name', 'Gender', 'DOB', 'Mobile', 'Alt Mobile', 'Email', 'Department', 'Designation', 'PACS ID', 'PACS Name', 'DOJ', 'Aadhaar (Masked)', 'PAN (Masked)', 'Status', 'Basic Salary'];
      rows = emps
        .filter((e) => !status || e.status.toLowerCase() === status.toLowerCase())
        .filter((e) => !employeeId || e.id === employeeId)
        .filter((e) => !customerId || e.pacsId === customerId)
        .map((e) => ({
          'Employee ID': e.employeeCode,
          Name: e.name,
          'Father Name': e.fatherName ?? '',
          Gender: e.gender ?? '',
          DOB: e.dateOfBirth ?? '',
          Mobile: e.mobile,
          'Alt Mobile': e.altMobile ?? '',
          Email: e.email,
          Department: e.department,
          Designation: e.designation,
          'PACS ID': e.pacsId ? custCode[e.pacsId] || '' : '',
          'PACS Name': e.pacsId ? custName[e.pacsId] || '' : '',
          DOJ: e.dateOfJoining,
          'Aadhaar (Masked)': maskId(e.aadhaarNumber, true),
          'PAN (Masked)': maskId(e.panNumber, false),
          Status: e.status,
          'Basic Salary': e.basicSalary,
        }));
    } else if (type === 'employees-pacs') {
      columns = ['PACS ID', 'PACS Name', 'Employee ID', 'Employee Name', 'Designation', 'Department', 'Mobile', 'Email', 'DOJ', 'Status'];
      rows = emps
        .filter((e) => !status || e.status.toLowerCase() === status.toLowerCase())
        .filter((e) => !employeeId || e.id === employeeId)
        .filter((e) => !customerId || e.pacsId === customerId)
        .map((e) => ({
          'PACS ID': e.pacsId ? custCode[e.pacsId] || '' : 'UNASSIGNED',
          'PACS Name': e.pacsId ? custName[e.pacsId] || '' : 'Unassigned',
          'Employee ID': e.employeeCode,
          'Employee Name': e.name,
          Designation: e.designation ?? '',
          Department: e.department ?? '',
          Mobile: e.mobile,
          Email: e.email,
          DOJ: e.dateOfJoining ?? '',
          Status: e.status,
        }))
        .sort((a, b) => {
          const pa = String(a['PACS ID']);
          const pb = String(b['PACS ID']);
          if (pa === 'UNASSIGNED' && pb !== 'UNASSIGNED') return 1;
          if (pb === 'UNASSIGNED' && pa !== 'UNASSIGNED') return -1;
          return pa.localeCompare(pb) || String(a['Employee ID']).localeCompare(String(b['Employee ID']));
        });
    } else if (type === 'employees-status') {
      columns = ['Status', 'Employee ID', 'Employee Name', 'Father Name', 'Designation', 'PACS ID', 'PACS Name', 'Mobile', 'Email', 'DOJ'];
      rows = emps
        .filter((e) => !status || e.status.toLowerCase() === status.toLowerCase())
        .filter((e) => !employeeId || e.id === employeeId)
        .filter((e) => !customerId || e.pacsId === customerId)
        .map((e) => ({
          Status: e.status === 'active' ? 'Active' : 'Inactive',
          'Employee ID': e.employeeCode,
          'Employee Name': e.name,
          'Father Name': e.fatherName ?? '',
          Designation: e.designation ?? '',
          'PACS ID': e.pacsId ? custCode[e.pacsId] || '' : 'UNASSIGNED',
          'PACS Name': e.pacsId ? custName[e.pacsId] || '' : 'Unassigned',
          Mobile: e.mobile,
          Email: e.email,
          DOJ: e.dateOfJoining ?? '',
        }))
        .sort((a, b) => String(a.Status).localeCompare(String(b.Status)) || String(a['Employee ID']).localeCompare(String(b['Employee ID'])));
    } else if (type === 'employees-designation') {
      columns = ['Designation', 'Total Employees', 'Active', 'Inactive', 'Assigned PACS Count', 'Employee Names'];
      const byDesig = new Map<string, typeof emps>();
      for (const e of emps) {
        if (status && e.status.toLowerCase() !== status.toLowerCase()) continue;
        if (employeeId && e.id !== employeeId) continue;
        if (customerId && e.pacsId !== customerId) continue;
        const d = (e.designation || 'Unspecified').trim();
        const arr = byDesig.get(d) ?? [];
        arr.push(e);
        byDesig.set(d, arr);
      }
      rows = Array.from(byDesig.entries())
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([desig, list]) => ({
          Designation: desig,
          'Total Employees': list.length,
          Active: list.filter((x) => x.status === 'active').length,
          Inactive: list.filter((x) => x.status === 'inactive').length,
          'Assigned PACS Count': new Set(list.map((x) => x.pacsId).filter(Boolean)).size,
          'Employee Names': list.map((x) => `${x.employeeCode} ${x.name}`).join(', '),
        }));
    } else if (type === 'employees-joining') {
      columns = ['Date of Joining', 'Employee ID', 'Employee Name', 'Designation', 'Department', 'PACS ID', 'PACS Name', 'Mobile', 'Status'];
      rows = emps
        .filter((e) => !status || e.status.toLowerCase() === status.toLowerCase())
        .filter((e) => !employeeId || e.id === employeeId)
        .filter((e) => !customerId || e.pacsId === customerId)
        .filter((e) => (!fromDate || (e.dateOfJoining ?? '') >= fromDate) && (!toDate || (e.dateOfJoining ?? '') <= toDate))
        .map((e) => ({
          'Date of Joining': e.dateOfJoining ?? '',
          'Employee ID': e.employeeCode,
          'Employee Name': e.name,
          Designation: e.designation ?? '',
          Department: e.department ?? '',
          'PACS ID': e.pacsId ? custCode[e.pacsId] || '' : 'UNASSIGNED',
          'PACS Name': e.pacsId ? custName[e.pacsId] || '' : 'Unassigned',
          Mobile: e.mobile,
          Status: e.status === 'active' ? 'Active' : 'Inactive',
        }))
        .sort((a, b) => String(b['Date of Joining']).localeCompare(String(a['Date of Joining'])));
    } else if (type === 'customers' || type === 'pacs') {
      columns = ['PACS ID', 'PACS Name', 'Reg. No.', 'Type', 'Category', 'Official Mobile', 'Village / Town', 'Taluk', 'District', 'State', 'PIN', 'PAN', 'GST', 'President', 'Secretary', 'Status'];
      rows = custs
        .filter((c) => !status || c.status.toLowerCase() === status.toLowerCase())
        .filter((c) => !customerId || c.id === customerId)
        .filter((c) => !employeeId || c.assignedEmployeeId === employeeId)
        .map((c) => ({
          'PACS ID': c.customerCode,
          'PACS Name': c.name,
          'Reg. No.': c.registrationNumber ?? '',
          Type: c.pacsType ?? 'Multipurpose PACS',
          Category: c.category,
          'Official Mobile': c.mobile,
          'Village / Town': c.city,
          Taluk: c.taluk ?? '',
          District: c.district,
          State: c.state ?? '',
          PIN: c.pinCode,
          PAN: c.panNumber ?? '',
          GST: c.gstNumber ?? '',
          President: c.presidentName ?? '',
          Secretary: c.secretaryName ?? '',
          Status: c.status,
        }));
    } else if (
      type === 'calllog-pacs' ||
      type === 'calllog-employee' ||
      type === 'calllog-date' ||
      type === 'calllog-status' ||
      type === 'calllog-reason' ||
      type === 'calllog-solution' ||
      type === 'calllog-duration'
    ) {
      const allCalls = await db.select().from(calls).orderBy(desc(calls.id));
      const empCodeMap: Record<number, string> = {};
      for (const e of emps) empCodeMap[e.id] = e.employeeCode;
      const fmtDur = (m: number | null | undefined) => {
        if (m === null || m === undefined) return '—';
        const hrs = Math.floor(m / 60);
        const rem = m % 60;
        return hrs > 0 ? (rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`) : `${rem}m`;
      };
      const scopedCalls = allCalls
        .filter((c) => (!fromDate || c.callDate >= fromDate) && (!toDate || c.callDate <= toDate))
        .filter((c) => !employeeId || c.employeeId === employeeId)
        .filter((c) => !customerId || c.customerId === customerId)
        .filter((c) => {
          if (!status) return true;
          const s = status.toLowerCase();
          if (s === 'open') return ['Open', 'Pending', 'Follow-up Required'].includes(c.status);
          if (s === 'closed') return ['Closed', 'Completed'].includes(c.status);
          return c.status.toLowerCase() === s;
        });

      if (type === 'calllog-pacs') {
        columns = ['PACS ID', 'PACS Name', 'Call Log ID', 'Visit Date', 'Employee', 'Reason', 'Check-in', 'Check-out', 'Duration', 'Status', 'Solution'];
        rows = scopedCalls
          .map((c) => ({
            'PACS ID': c.customerId ? custCode[c.customerId] || '' : '',
            'PACS Name': c.customerId ? custName[c.customerId] || c.customerName : c.customerName,
            'Call Log ID': c.callLogCode || `CL-${String(c.id).padStart(4, '0')}`,
            'Visit Date': c.callDate,
            Employee: c.employeeId ? empName[c.employeeId] || '' : '',
            Reason: c.reasonName || c.callPurpose || '',
            'Check-in': c.callTime,
            'Check-out': c.checkOutTime || '—',
            Duration: fmtDur(c.visitDurationMinutes),
            Status: c.status,
            Solution: c.solution || '—',
          }))
          .sort((a, b) => String(a['PACS ID']).localeCompare(String(b['PACS ID'])));
      } else if (type === 'calllog-employee') {
        columns = ['Employee ID', 'Employee Name', 'Total Visits', 'Open Logs', 'Closed Logs', 'Total Duration', 'Avg Duration'];
        const byEmp = new Map<string, { code: string; name: string; total: number; open: number; closed: number; dur: number; durCount: number }>();
        for (const c of scopedCalls) {
          const key = String(c.employeeId ?? 'unassigned');
          const cur = byEmp.get(key) ?? {
            code: c.employeeId ? empCodeMap[c.employeeId] || '' : '',
            name: c.employeeId ? empName[c.employeeId] || 'Unassigned' : 'Unassigned',
            total: 0,
            open: 0,
            closed: 0,
            dur: 0,
            durCount: 0,
          };
          cur.total++;
          if (['Open', 'Pending', 'Follow-up Required'].includes(c.status)) cur.open++;
          if (['Closed', 'Completed'].includes(c.status)) cur.closed++;
          if (typeof c.visitDurationMinutes === 'number') { cur.dur += c.visitDurationMinutes; cur.durCount++; }
          byEmp.set(key, cur);
        }
        rows = Array.from(byEmp.values())
          .sort((a, b) => b.total - a.total)
          .map((e) => ({
            'Employee ID': e.code,
            'Employee Name': e.name,
            'Total Visits': e.total,
            'Open Logs': e.open,
            'Closed Logs': e.closed,
            'Total Duration': fmtDur(e.dur),
            'Avg Duration': e.durCount ? fmtDur(Math.round(e.dur / e.durCount)) : '—',
          }));
      } else if (type === 'calllog-date') {
        columns = ['Visit Date', 'Total Visits', 'Open', 'Closed', 'Unique PACS', 'Unique Employees', 'Total Duration'];
        const byDate = new Map<string, { total: number; open: number; closed: number; pacs: Set<string>; emps: Set<string>; dur: number }>();
        for (const c of scopedCalls) {
          const cur = byDate.get(c.callDate) ?? { total: 0, open: 0, closed: 0, pacs: new Set(), emps: new Set(), dur: 0 };
          cur.total++;
          if (['Open', 'Pending', 'Follow-up Required'].includes(c.status)) cur.open++;
          if (['Closed', 'Completed'].includes(c.status)) cur.closed++;
          if (c.customerId) cur.pacs.add(String(c.customerId));
          if (c.employeeId) cur.emps.add(String(c.employeeId));
          if (typeof c.visitDurationMinutes === 'number') cur.dur += c.visitDurationMinutes;
          byDate.set(c.callDate, cur);
        }
        rows = Array.from(byDate.entries())
          .sort((a, b) => b[0].localeCompare(a[0]))
          .map(([dt, v]) => ({
            'Visit Date': dt,
            'Total Visits': v.total,
            Open: v.open,
            Closed: v.closed,
            'Unique PACS': v.pacs.size,
            'Unique Employees': v.emps.size,
            'Total Duration': fmtDur(v.dur),
          }));
      } else if (type === 'calllog-status') {
        columns = ['Status', 'Call Log ID', 'Visit Date', 'PACS ID', 'PACS Name', 'Employee', 'Reason', 'Check-in', 'Check-out', 'Reopened'];
        rows = scopedCalls
          .map((c) => ({
            Status: c.status,
            'Call Log ID': c.callLogCode || `CL-${String(c.id).padStart(4, '0')}`,
            'Visit Date': c.callDate,
            'PACS ID': c.customerId ? custCode[c.customerId] || '' : '',
            'PACS Name': c.customerName,
            Employee: c.employeeId ? empName[c.employeeId] || '' : '',
            Reason: c.reasonName || c.callPurpose || '',
            'Check-in': c.callTime,
            'Check-out': c.checkOutTime || '—',
            Reopened: c.reopenedCount ?? 0,
          }))
          .sort((a, b) => String(a.Status).localeCompare(String(b.Status)));
      } else if (type === 'calllog-reason') {
        columns = ['Reason', 'Total Call Logs', 'Open', 'Closed', 'Total Duration', 'Avg Duration'];
        const byReason = new Map<string, { total: number; open: number; closed: number; dur: number; durCount: number }>();
        for (const c of scopedCalls) {
          const r = c.reasonName || c.callPurpose || 'Unspecified';
          const cur = byReason.get(r) ?? { total: 0, open: 0, closed: 0, dur: 0, durCount: 0 };
          cur.total++;
          if (['Open', 'Pending', 'Follow-up Required'].includes(c.status)) cur.open++;
          if (['Closed', 'Completed'].includes(c.status)) cur.closed++;
          if (typeof c.visitDurationMinutes === 'number') { cur.dur += c.visitDurationMinutes; cur.durCount++; }
          byReason.set(r, cur);
        }
        rows = Array.from(byReason.entries())
          .sort((a, b) => b[1].total - a[1].total)
          .map(([r, v]) => ({
            Reason: r,
            'Total Call Logs': v.total,
            Open: v.open,
            Closed: v.closed,
            'Total Duration': fmtDur(v.dur),
            'Avg Duration': v.durCount ? fmtDur(Math.round(v.dur / v.durCount)) : '—',
          }));
      } else if (type === 'calllog-solution') {
        columns = ['Call Log ID', 'Visit Date', 'PACS ID', 'PACS Name', 'Employee', 'Reason', 'Solution / Work Completed', 'Closing Remarks', 'Closed By'];
        rows = scopedCalls
          .filter((c) => Boolean(c.solution && c.solution.trim()))
          .map((c) => ({
            'Call Log ID': c.callLogCode || `CL-${String(c.id).padStart(4, '0')}`,
            'Visit Date': c.callDate,
            'PACS ID': c.customerId ? custCode[c.customerId] || '' : '',
            'PACS Name': c.customerName,
            Employee: c.employeeId ? empName[c.employeeId] || '' : '',
            Reason: c.reasonName || c.callPurpose || '',
            'Solution / Work Completed': c.solution || '',
            'Closing Remarks': c.closingRemarks || '',
            'Closed By': c.closedByName || '',
          }));
      } else if (type === 'calllog-duration') {
        columns = ['Call Log ID', 'Visit Date', 'PACS ID', 'PACS Name', 'Employee', 'Reason', 'Check-in', 'Check-out', 'Duration (min)', 'Duration', 'Status'];
        rows = scopedCalls
          .map((c) => ({
            'Call Log ID': c.callLogCode || `CL-${String(c.id).padStart(4, '0')}`,
            'Visit Date': c.callDate,
            'PACS ID': c.customerId ? custCode[c.customerId] || '' : '',
            'PACS Name': c.customerName,
            Employee: c.employeeId ? empName[c.employeeId] || '' : '',
            Reason: c.reasonName || c.callPurpose || '',
            'Check-in': c.callTime,
            'Check-out': c.checkOutTime || '—',
            'Duration (min)': c.visitDurationMinutes ?? '',
            Duration: fmtDur(c.visitDurationMinutes),
            Status: c.status,
          }))
          .sort((a, b) => Number(b['Duration (min)'] || -1) - Number(a['Duration (min)'] || -1));
      }
    } else if (type === 'calls-daily' || type === 'calls-monthly' || type === 'calls') {
      const allCalls = await db.select().from(calls).orderBy(desc(calls.callDate));
      columns = ['Date', 'Time', 'PACS ID', 'PACS Name', 'Mobile', 'Employee', 'Type', 'Purpose', 'Status', 'Next Follow-up', 'Remarks'];
      rows = allCalls
        .filter((c) => (!fromDate || c.callDate >= fromDate) && (!toDate || c.callDate <= toDate))
        .filter((c) => !status || c.status.toLowerCase() === status.toLowerCase())
        .filter((c) => !employeeId || c.employeeId === employeeId)
        .filter((c) => !customerId || c.customerId === customerId)
        .map((c) => ({
          Date: c.callDate,
          Time: c.callTime,
          'PACS ID': c.customerId ? custCode[c.customerId] || '' : '',
          'PACS Name': c.customerName,
          Mobile: c.customerMobile,
          Employee: c.employeeId ? empName[c.employeeId] || '' : '',
          Type: c.callType,
          Purpose: c.callPurpose,
          Status: c.status,
          'Next Follow-up': c.nextFollowupDate,
          Remarks: c.remarks,
        }));
    } else if (type === 'visits') {
      const allVisits = await db.select().from(customerVisits).orderBy(desc(customerVisits.visitDate));
      columns = ['Date', 'Time', 'PACS ID', 'PACS Name', 'Employee', 'Location', 'Purpose', 'Status', 'Lat', 'Lng', 'Remarks'];
      rows = allVisits
        .filter((v) => (!fromDate || v.visitDate >= fromDate) && (!toDate || v.visitDate <= toDate))
        .filter((v) => !status || v.status.toLowerCase() === status.toLowerCase())
        .filter((v) => !employeeId || v.employeeId === employeeId)
        .filter((v) => !customerId || v.customerId === customerId)
        .map((v) => ({
          Date: v.visitDate,
          Time: v.visitTime,
          'PACS ID': v.customerId ? custCode[v.customerId] || '' : '',
          'PACS Name': v.customerName,
          Employee: v.employeeId ? empName[v.employeeId] || '' : '',
          Location: v.locationAddress,
          Purpose: v.purpose,
          Status: v.status,
          Lat: v.latitude ?? '',
          Lng: v.longitude ?? '',
          Remarks: v.remarks,
        }));
    } else if (type === 'attendance') {
      const allAtt = await db.select().from(attendance).orderBy(desc(attendance.attendanceDate));
      columns = ['Date', 'Employee', 'PACS ID', 'PACS Name', 'Check-In (IST)', 'Check-In GPS', 'Check-Out (IST)', 'Check-Out GPS', 'Hours', 'Late', 'Early Out', 'Status', 'Notes'];
      rows = allAtt
        .filter((a) => (!fromDate || a.attendanceDate >= fromDate) && (!toDate || a.attendanceDate <= toDate))
        .filter((a) => !status || a.status.toLowerCase() === status.toLowerCase())
        .filter((a) => !employeeId || a.employeeId === employeeId)
        .filter((a) => !customerId || a.pacsId === customerId)
        .map((a) => ({
          Date: a.attendanceDate,
          Employee: empName[a.employeeId] || '',
          'PACS ID': a.pacsId ? custCode[a.pacsId] || '' : '',
          'PACS Name': a.pacsId ? custName[a.pacsId] || '' : '',
          'Check-In (IST)': a.checkInTime,
          'Check-In GPS': a.checkInLat != null && a.checkInLng != null ? `${a.checkInLat.toFixed(5)}, ${a.checkInLng.toFixed(5)}${a.checkInAccuracy != null ? ` (±${a.checkInAccuracy}m)` : ''}` : a.checkInGpsStatus || '—',
          'Check-Out (IST)': a.checkOutTime,
          'Check-Out GPS': a.checkOutLat != null && a.checkOutLng != null ? `${a.checkOutLat.toFixed(5)}, ${a.checkOutLng.toFixed(5)}${a.checkOutAccuracy != null ? ` (±${a.checkOutAccuracy}m)` : ''}` : a.checkOutGpsStatus || '—',
          Hours: a.workingHours,
          Late: a.isLate ? `Yes (${a.lateMinutes ?? 0}m)` : 'No',
          'Early Out': a.isEarlyCheckout ? 'Yes' : 'No',
          Status: a.status,
          Notes: a.notes,
        }));
    } else if (type === 'attendance-date') {
      const allAtt = await db.select().from(attendance).orderBy(desc(attendance.attendanceDate));
      const activeEmpCount = emps.filter((e) => e.status === 'active').length;
      const byDate = new Map<string, typeof allAtt>();
      for (const a of allAtt) {
        if ((fromDate && a.attendanceDate < fromDate) || (toDate && a.attendanceDate > toDate)) continue;
        if (employeeId && a.employeeId !== employeeId) continue;
        const arr = byDate.get(a.attendanceDate) ?? [];
        arr.push(a);
        byDate.set(a.attendanceDate, arr);
      }
      columns = ['Date', 'Present', 'Late', 'Half Day', 'Absent', 'Leave', 'Working Now', 'Total Hours'];
      rows = Array.from(byDate.entries())
        .sort((a, b) => b[0].localeCompare(a[0]))
        .map(([dt, list]) => {
          const present = list.filter((x) => x.status === 'Present').length;
          const late = list.filter((x) => x.status === 'Late' || x.isLate).length;
          const halfDay = list.filter((x) => x.status === 'Half Day').length;
          const leave = list.filter((x) => x.status === 'Leave').length;
          const explicitAbsent = list.filter((x) => x.status === 'Absent').length;
          const absent = employeeId ? explicitAbsent : Math.max(explicitAbsent, activeEmpCount - list.filter((x) => ['Present', 'Late', 'Half Day', 'Leave', 'Holiday'].includes(x.status)).length);
          return {
            Date: dt,
            Present: present,
            Late: late,
            'Half Day': halfDay,
            Absent: absent,
            Leave: leave,
            'Working Now': list.filter((x) => x.checkInTime && !x.checkOutTime).length,
            'Total Hours': Number(list.reduce((acc, x) => acc + Number(x.workingHours || 0), 0).toFixed(2)),
          };
        });
    } else if (type === 'attendance-late') {
      const allAtt = await db.select().from(attendance).orderBy(desc(attendance.attendanceDate));
      columns = ['Date', 'Employee', 'PACS ID', 'PACS Name', 'Check-In (IST)', 'Late By (min)', 'Check-In GPS', 'Status'];
      rows = allAtt
        .filter((a) => a.isLate || a.status === 'Late')
        .filter((a) => (!fromDate || a.attendanceDate >= fromDate) && (!toDate || a.attendanceDate <= toDate))
        .filter((a) => !employeeId || a.employeeId === employeeId)
        .filter((a) => !customerId || a.pacsId === customerId)
        .map((a) => ({
          Date: a.attendanceDate,
          Employee: empName[a.employeeId] || '',
          'PACS ID': a.pacsId ? custCode[a.pacsId] || '' : '',
          'PACS Name': a.pacsId ? custName[a.pacsId] || '' : '',
          'Check-In (IST)': a.checkInTime,
          'Late By (min)': a.lateMinutes ?? 0,
          'Check-In GPS': a.checkInLat != null && a.checkInLng != null ? `${a.checkInLat.toFixed(5)}, ${a.checkInLng.toFixed(5)}` : a.checkInGpsStatus || '—',
          Status: a.status,
        }));
    } else if (type === 'attendance-monthly') {
      const allAtt = await db.select().from(attendance);
      const groups = new Map<string, { month: string; empId: number; present: number; late: number; halfDay: number; absent: number; leave: number; holiday: number; hours: number }>();
      for (const a of allAtt) {
        if ((fromDate && a.attendanceDate < fromDate) || (toDate && a.attendanceDate > toDate)) continue;
        if (employeeId && a.employeeId !== employeeId) continue;
        const ym = a.attendanceDate.slice(0, 7);
        const key = `${ym}:${a.employeeId}`;
        const cur = groups.get(key) ?? { month: ym, empId: a.employeeId, present: 0, late: 0, halfDay: 0, absent: 0, leave: 0, holiday: 0, hours: 0 };
        if (a.status === 'Present') cur.present++;
        else if (a.status === 'Late') cur.late++;
        else if (a.status === 'Half Day') cur.halfDay++;
        else if (a.status === 'Absent') cur.absent++;
        else if (a.status === 'Leave') cur.leave++;
        else if (a.status === 'Holiday') cur.holiday++;
        cur.hours += Number(a.workingHours || 0);
        groups.set(key, cur);
      }
      columns = ['Month', 'Employee', 'Present', 'Late', 'Half Day', 'Absent', 'Leave', 'Holiday', 'Total Hours'];
      rows = Array.from(groups.values())
        .sort((a, b) => b.month.localeCompare(a.month) || (empName[a.empId] || '').localeCompare(empName[b.empId] || ''))
        .map((g) => ({
          Month: g.month,
          Employee: empName[g.empId] || '',
          Present: g.present,
          Late: g.late,
          'Half Day': g.halfDay,
          Absent: g.absent,
          Leave: g.leave,
          Holiday: g.holiday,
          'Total Hours': Number(g.hours.toFixed(2)),
        }));
    } else if (type === 'visit-gps') {
      const allCalls = await db.select().from(calls).orderBy(desc(calls.id));
      const allPacsCoords = new Map(custs.map((c) => [c.id, { lat: c.latitude, lng: c.longitude }]));
      columns = ['Call Log ID', 'Date', 'PACS ID', 'PACS Name', 'Employee', 'Check-In (IST)', 'Check-In GPS', 'In Acc (m)', 'Check-Out (IST)', 'Check-Out GPS', 'Out Acc (m)', 'Dist to PACS (km)', 'Duration (min)', 'Status'];
      rows = allCalls
        .filter((c) => (!fromDate || c.callDate >= fromDate) && (!toDate || c.callDate <= toDate))
        .filter((c) => !employeeId || c.employeeId === employeeId)
        .filter((c) => !customerId || c.customerId === customerId)
        .filter((c) => !status || c.status.toLowerCase() === status.toLowerCase())
        .map((c) => {
          const pCoords = c.customerId ? allPacsCoords.get(c.customerId) : undefined;
          const dist =
            pCoords?.lat != null && pCoords?.lng != null && c.checkInLat != null && c.checkInLng != null
              ? Number(haversineKm(pCoords.lat, pCoords.lng, c.checkInLat, c.checkInLng).toFixed(2))
              : '';
          return {
            'Call Log ID': c.callLogCode || `CL-${String(c.id).padStart(4, '0')}`,
            Date: c.callDate,
            'PACS ID': c.customerId ? custCode[c.customerId] || '' : '',
            'PACS Name': (c.customerId ? custName[c.customerId] : '') || c.customerName,
            Employee: c.employeeId ? empName[c.employeeId] || '' : '',
            'Check-In (IST)': c.callTime,
            'Check-In GPS': c.checkInLat != null && c.checkInLng != null ? `${c.checkInLat.toFixed(6)}, ${c.checkInLng.toFixed(6)}` : c.checkInGpsStatus || '—',
            'In Acc (m)': c.checkInAccuracy ?? '—',
            'Check-Out (IST)': c.checkOutTime || '—',
            'Check-Out GPS': c.checkOutLat != null && c.checkOutLng != null ? `${c.checkOutLat.toFixed(6)}, ${c.checkOutLng.toFixed(6)}` : c.checkOutGpsStatus || '—',
            'Out Acc (m)': c.checkOutAccuracy ?? '—',
            'Dist to PACS (km)': dist,
            'Duration (min)': c.visitDurationMinutes ?? '—',
            Status: c.status,
          };
        });
    } else if (type === 'gps' || type === 'employee-location-history') {
      const locs = await db.select().from(employeeLocations).orderBy(desc(employeeLocations.recordedAt)).limit(500);
      columns = ['Timestamp (IST)', 'Employee', 'Event / Label', 'Latitude', 'Longitude', 'Accuracy (m)'];
      rows = locs
        .filter((l) => !employeeId || l.employeeId === employeeId)
        .filter((l) => {
          const d = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(l.recordedAt));
          return (!fromDate || d >= fromDate) && (!toDate || d <= toDate);
        })
        .map((l) => ({
          'Timestamp (IST)': new Date(l.recordedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
          Employee: empName[l.employeeId] || '',
          'Event / Label': l.addressLabel || 'Location Check-in',
          Latitude: l.latitude,
          Longitude: l.longitude,
          'Accuracy (m)': l.accuracy ?? '—',
        }));
    } else if (type === 'performance') {
      const [allCalls, allVisits, allAtt] = await Promise.all([
        db.select().from(calls),
        db.select().from(customerVisits),
        db.select().from(attendance),
      ]);
      columns = ['Employee', 'Department', 'Total Calls', 'Completed Calls', 'Visits', 'Present Days', 'Hours Logged'];
      rows = emps
        .filter((e) => !employeeId || e.id === employeeId)
        .map((e) => {
          const ec = allCalls.filter((c) => c.employeeId === e.id && (!fromDate || c.callDate >= fromDate) && (!toDate || c.callDate <= toDate));
          const ev = allVisits.filter((v) => v.employeeId === e.id && (!fromDate || v.visitDate >= fromDate) && (!toDate || v.visitDate <= toDate));
          const ea = allAtt.filter((a) => a.employeeId === e.id && (!fromDate || a.attendanceDate >= fromDate) && (!toDate || a.attendanceDate <= toDate));
          return {
            Employee: e.name,
            Department: e.department,
            'Total Calls': ec.length,
            'Completed Calls': ec.filter((c) => c.status === 'Completed' || c.status === 'Interested').length,
            Visits: ev.length,
            'Present Days': ea.filter((a) => a.status === 'Present' || a.status === 'Late' || a.status === 'Half Day').length,
            'Hours Logged': Number(ea.reduce((acc, a) => acc + a.workingHours, 0).toFixed(2)),
          };
        });
    } else if (type === 'followups') {
      const allF = await db.select().from(followups).orderBy(desc(followups.followupDate));
      columns = ['Date', 'Time', 'PACS ID', 'PACS Name', 'Employee', 'Priority', 'Status', 'Notes'];
      rows = allF
        .filter((f) => (!fromDate || f.followupDate >= fromDate) && (!toDate || f.followupDate <= toDate))
        .filter((f) => !status || f.status.toLowerCase() === status.toLowerCase())
        .filter((f) => !employeeId || f.employeeId === employeeId)
        .filter((f) => !customerId || f.customerId === customerId)
        .map((f) => ({
          Date: f.followupDate,
          Time: f.followupTime,
          'PACS ID': f.customerId ? custCode[f.customerId] || '' : '',
          'PACS Name': f.customerId ? custName[f.customerId] || '' : '',
          Employee: f.employeeId ? empName[f.employeeId] || '' : '',
          Priority: f.priority,
          Status: f.status,
          Notes: f.notes,
        }));
    } else if (type === 'salary') {
      const allS = await db.select().from(salary).orderBy(desc(salary.year), desc(salary.month));
      columns = ['Month/Year', 'Employee', 'Basic', 'Allowances', 'Incentives', 'Overtime', 'Deductions', 'Advance', 'Att. Deduction', 'Net Salary', 'Status'];
      rows = allS
        .filter((s) => !employeeId || s.employeeId === employeeId)
        .filter((s) => !status || s.paymentStatus.toLowerCase() === status.toLowerCase())
        .map((s) => ({
          'Month/Year': `${String(s.month).padStart(2, '0')}/${s.year}`,
          Employee: empName[s.employeeId] || '',
          Basic: s.basicSalary,
          Allowances: s.allowances,
          Incentives: s.incentives,
          Overtime: Number(s.overtime ?? 0),
          Deductions: s.deductions,
          Advance: s.advanceSalary,
          'Att. Deduction': s.attendanceDeduction,
          'Net Salary': s.netSalary,
          Status: s.paymentStatus,
        }));
    } else if (type === 'leaves') {
      const allL = await db.select().from(leaveRequests).orderBy(desc(leaveRequests.fromDate));
      columns = ['Employee', 'Type', 'From', 'To', 'Days', 'Status', 'Reason', 'Reviewed By'];
      rows = allL
        .filter((l) => !employeeId || l.employeeId === employeeId)
        .filter((l) => !status || l.status.toLowerCase() === status.toLowerCase())
        .filter((l) => (!fromDate || l.fromDate >= fromDate) && (!toDate || l.toDate <= toDate))
        .map((l) => ({
          Employee: empName[l.employeeId] || '',
          Type: l.leaveType,
          From: l.fromDate,
          To: l.toDate,
          Days: l.daysCount,
          Status: l.status,
          Reason: l.reason,
          'Reviewed By': l.reviewedBy,
        }));
    } else if (type === 'pending-work') {
      const todayStr = new Date().toISOString().slice(0, 10);
      const [allFollowups, allCalls, allVisits, allLeaves] = await Promise.all([
        db.select().from(followups).where(eq(followups.status, 'Pending')),
        db.select().from(calls),
        db.select().from(customerVisits),
        db.select().from(leaveRequests).where(eq(leaveRequests.status, 'Pending')),
      ]);

      columns = ['Category', 'Date', 'PACS / Subject', 'Employee', 'Priority / Aging', 'Status', 'Details'];
      const combined: Array<Record<string, unknown>> = [];

      for (const f of allFollowups) {
        if (employeeId && f.employeeId !== employeeId) continue;
        if (customerId && f.customerId !== customerId) continue;
        if ((fromDate && f.followupDate < fromDate) || (toDate && f.followupDate > toDate)) continue;
        combined.push({
          Category: f.followupDate < todayStr ? 'Overdue Follow-up' : 'Pending Follow-up',
          Date: f.followupDate,
          'PACS / Subject': f.customerId ? `${custCode[f.customerId] ? custCode[f.customerId] + ' — ' : ''}${custName[f.customerId] || ''}` : `Follow-up #${f.id}`,
          Employee: f.employeeId ? empName[f.employeeId] || '' : '',
          'Priority / Aging': f.followupDate < todayStr ? 'Overdue' : f.priority,
          Status: f.status,
          Details: f.notes,
        });
      }
      for (const c of allCalls.filter((x) => x.status === 'Pending' || x.status === 'Follow-up Required')) {
        if (employeeId && c.employeeId !== employeeId) continue;
        if (customerId && c.customerId !== customerId) continue;
        if ((fromDate && c.callDate < fromDate) || (toDate && c.callDate > toDate)) continue;
        combined.push({
          Category: 'Pending Call',
          Date: c.callDate,
          'PACS / Subject': c.customerId && custCode[c.customerId] ? `${custCode[c.customerId]} — ${c.customerName}` : c.customerName,
          Employee: c.employeeId ? empName[c.employeeId] || '' : '',
          'Priority / Aging': c.callDate < todayStr ? 'Overdue' : 'Normal',
          Status: c.status,
          Details: c.callPurpose || c.remarks,
        });
      }
      for (const v of allVisits.filter((x) => x.status === 'Pending' || x.status === 'Rescheduled')) {
        if (employeeId && v.employeeId !== employeeId) continue;
        if (customerId && v.customerId !== customerId) continue;
        if ((fromDate && v.visitDate < fromDate) || (toDate && v.visitDate > toDate)) continue;
        combined.push({
          Category: 'Pending Visit',
          Date: v.visitDate,
          'PACS / Subject': v.customerId && custCode[v.customerId] ? `${custCode[v.customerId]} — ${v.customerName}` : (v.customerName || `Visit #${v.id}`),
          Employee: v.employeeId ? empName[v.employeeId] || '' : '',
          'Priority / Aging': v.visitDate < todayStr ? 'Overdue' : 'Normal',
          Status: v.status,
          Details: v.purpose || v.remarks,
        });
      }
      for (const l of allLeaves) {
        if (employeeId && l.employeeId !== employeeId) continue;
        if (customerId) continue;
        if ((fromDate && l.fromDate < fromDate) || (toDate && l.toDate > toDate)) continue;
        combined.push({
          Category: 'Leave Approval',
          Date: l.fromDate,
          'PACS / Subject': `${l.leaveType} Leave (${l.daysCount}d)`,
          Employee: empName[l.employeeId] || '',
          'Priority / Aging': 'Awaiting Review',
          Status: l.status,
          Details: l.reason,
        });
      }

      rows = combined.filter((r) => !status || String(r.Status).toLowerCase() === status.toLowerCase());
    } else {
      res.status(404).json({ error: 'Unknown report type.' });
      return;
    }

    if (search) {
      rows = rows.filter((r) =>
        columns.some((c) => String(r[c] ?? '').toLowerCase().includes(search)),
      );
    }

    if (sortBy && columns.includes(sortBy)) {
      rows.sort((a, b) => {
        const va = a[sortBy] ?? '';
        const vb = b[sortBy] ?? '';
        const na = Number(va);
        const nb = Number(vb);
        let cmp = 0;
        if (va !== '' && vb !== '' && !Number.isNaN(na) && !Number.isNaN(nb)) {
          cmp = na - nb;
        } else {
          cmp = String(va).localeCompare(String(vb));
        }
        return sortDir === 'asc' ? cmp : -cmp;
      });
    }

    if (format === 'csv') {
      const lines = [
        columns.map(neutralizeCsvCell).join(','),
        ...rows.map((r) => columns.map((c) => neutralizeCsvCell(r[c])).join(',')),
      ];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="report-${type}.csv"`);
      res.send(lines.join('\r\n'));
      return;
    }

    if (format === 'xlsx') {
      const wb = new ExcelJS.Workbook();
      wb.creator = 'CallTracker Enterprise';
      const ws = wb.addWorksheet(type.slice(0, 31));
      ws.columns = columns.map((c) => ({ header: c, key: c, width: 18 }));
      ws.getRow(1).font = { bold: true };
      for (const r of rows) {
        const safeRow: Record<string, unknown> = {};
        for (const c of columns) {
          const v = r[c];
          safeRow[c] = typeof v === 'string' ? neutralizeCsvCell(v) : v ?? '';
        }
        ws.addRow(safeRow);
      }
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="report-${type}.xlsx"`);
      await wb.xlsx.write(res);
      res.end();
      return;
    }

    const total = rows.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const pagedRows = req.query.page ? rows.slice((page - 1) * pageSize, page * pageSize) : rows;

    res.json({ type, columns, rows: pagedRows, total, page, pageSize, totalPages });
  } catch (error) {
    console.error('Report error:', error);
    res.status(500).json({ error: 'Failed to generate report.' });
  }
});

// ==================== AUDIT LOGS ====================
router.get('/audit-logs', requireAuth, requirePermission('audit', 'canView'), async (req, res) => {
  try {
    const search = String(req.query.search ?? '').trim().toLowerCase();
    const action = String(req.query.action ?? '').trim().toLowerCase();
    const entityType = String(req.query.entityType ?? '').trim().toLowerCase();
    const fromDate = String(req.query.fromDate ?? '').trim();
    const toDate = String(req.query.toDate ?? '').trim();
    const format = String(req.query.format ?? 'json').toLowerCase();
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize ?? 50) || 50));

    const all = await db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(1000);
    const filtered = all.filter((l) => {
      const d = new Date(l.createdAt).toISOString().slice(0, 10);
      if (fromDate && d < fromDate) return false;
      if (toDate && d > toDate) return false;
      if (action && !l.action.toLowerCase().includes(action)) return false;
      if (entityType && l.entityType.toLowerCase() !== entityType) return false;
      if (search) {
        const hay = `${l.actorName} ${l.actorEmail} ${l.action} ${l.entityType} ${l.entityId} ${l.details}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    if (format === 'xlsx') {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Audit Logs');
      ws.columns = [
        { header: 'Timestamp', key: 'ts', width: 22 },
        { header: 'Actor', key: 'actor', width: 22 },
        { header: 'Email', key: 'email', width: 26 },
        { header: 'Action', key: 'action', width: 22 },
        { header: 'Entity', key: 'entity', width: 20 },
        { header: 'Details', key: 'details', width: 48 },
        { header: 'IP', key: 'ip', width: 16 },
      ];
      ws.getRow(1).font = { bold: true };
      for (const l of filtered) {
        ws.addRow({
          ts: new Date(l.createdAt).toISOString(),
          actor: neutralizeCsvCell(l.actorName || 'System'),
          email: neutralizeCsvCell(l.actorEmail || ''),
          action: neutralizeCsvCell(l.action),
          entity: neutralizeCsvCell(`${l.entityType}${l.entityId ? ` #${l.entityId}` : ''}`),
          details: neutralizeCsvCell(l.details || ''),
          ip: neutralizeCsvCell(l.ipAddress || ''),
        });
      }
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="audit-logs.xlsx"');
      await wb.xlsx.write(res);
      res.end();
      return;
    }

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const logs = filtered.slice((page - 1) * pageSize, page * pageSize);

    res.json({ logs, total, page, pageSize, totalPages });
  } catch (error) {
    console.error('Audit logs error:', error);
    res.status(500).json({ error: 'Failed to load audit logs.' });
  }
});

// ==================== SUPER ADMIN DATABASE BACKUP EXPORT ====================
router.get('/admin/backup', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (req.auth!.roleSlug !== 'super_admin') {
      res.status(403).json({ error: 'Only Super Admin can download a database backup.' });
      return;
    }

    const [
      allRoles,
      allPerms,
      allAdmins,
      allEmployees,
      allCustomers,
      allCalls,
      allFollowups,
      allVisits,
      allAttendance,
      allHolidays,
      allLeaves,
      allSalary,
      allSalaryPayments,
      allLocations,
      allNotifications,
      allAuditLogs,
      allSettings,
    ] = await Promise.all([
      db.select().from(roles),
      db.select().from(permissions),
      db.select().from(admins),
      db.select().from(employees),
      db.select().from(customers),
      db.select().from(calls),
      db.select().from(followups),
      db.select().from(customerVisits),
      db.select().from(attendance),
      db.select().from(holidays),
      db.select().from(leaveRequests),
      db.select().from(salary),
      db.select().from(salaryPayments),
      db.select().from(employeeLocations),
      db.select().from(notifications),
      db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(2000),
      db.select().from(appSettings),
    ]);

    // Explicitly strip sensitive credential hashes & session tokens
    const safeAdmins = allAdmins.map(({ passwordHash: _ph, ...rest }) => rest);
    const safeEmployees = allEmployees.map(({ passwordHash: _ph, ...rest }) => rest);

    const exportedAt = new Date().toISOString();
    const payload = {
      backupVersion: '1.0',
      exportedAt,
      exportedBy: req.auth!.email,
      securityNote: 'Password hashes and active session tokens are intentionally excluded.',
      counts: {
        roles: allRoles.length,
        permissions: allPerms.length,
        admins: safeAdmins.length,
        employees: safeEmployees.length,
        customers: allCustomers.length,
        calls: allCalls.length,
        followups: allFollowups.length,
        customerVisits: allVisits.length,
        attendance: allAttendance.length,
        holidays: allHolidays.length,
        leaveRequests: allLeaves.length,
        salary: allSalary.length,
        salaryPayments: allSalaryPayments.length,
        employeeLocations: allLocations.length,
        notifications: allNotifications.length,
        auditLogs: allAuditLogs.length,
        appSettings: allSettings.length,
      },
      data: {
        roles: allRoles,
        permissions: allPerms,
        admins: safeAdmins,
        employees: safeEmployees,
        customers: allCustomers,
        calls: allCalls,
        followups: allFollowups,
        customerVisits: allVisits,
        attendance: allAttendance,
        holidays: allHolidays,
        leaveRequests: allLeaves,
        salary: allSalary,
        salaryPayments: allSalaryPayments,
        employeeLocations: allLocations,
        notifications: allNotifications,
        auditLogs: allAuditLogs,
        appSettings: allSettings,
      },
    };

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'DOWNLOAD_BACKUP',
      entityType: 'system',
      entityId: exportedAt,
      details: `Exported sanitized PostgreSQL JSON backup (${safeEmployees.length} employees, ${allCustomers.length} customers, ${allCalls.length} calls)`,
      ipAddress: req.ip ?? '',
    });

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="calltracker-backup-${exportedAt.slice(0, 10)}.json"`);
    res.send(JSON.stringify(payload, null, 2));
  } catch (error) {
    console.error('Backup export error:', error);
    res.status(500).json({ error: 'Failed to export database backup.' });
  }
});

// ==================== SETTINGS ====================
router.get('/settings', requireAuth, async (_req, res) => {
  try {
    const rows = await db.select().from(appSettings);
    const settings: Record<string, Record<string, unknown>> = {};
    for (const r of rows) settings[r.settingKey] = r.settingValue;
    res.json({ settings });
  } catch (error) {
    console.error('Fetch settings error:', error);
    res.status(500).json({ error: 'Failed to load settings.' });
  }
});

router.put('/settings/:key', requireAuth, requirePermission('settings', 'canEdit'), async (req: AuthRequest, res) => {
  try {
    const key = req.params.key;
    if (!['company', 'attendance', 'gps', 'notifications', 'payroll', 'theme', 'backup'].includes(key)) {
      res.status(400).json({ error: 'Invalid settings section.' });
      return;
    }
    const value = typeof req.body === 'object' && req.body !== null ? req.body : {};
    const [updated] = await db
      .insert(appSettings)
      .values({ settingKey: key, settingValue: value, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: appSettings.settingKey,
        set: { settingValue: value, updatedAt: new Date() },
      })
      .returning();

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'UPDATE_SETTINGS',
      entityType: 'app_settings',
      entityId: key,
      details: `Updated ${key} configuration`,
      ipAddress: req.ip ?? '',
    });

    res.json({ setting: updated });
  } catch (error) {
    console.error('Update settings error:', error);
    res.status(500).json({ error: 'Failed to save settings.' });
  }
});

export default router;
