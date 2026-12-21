import { Router } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { z } from 'zod';
import { desc, eq } from 'drizzle-orm';
import { db } from '../../src/db/index.ts';
import {
  admins,
  customers,
  employees,
  employeeSessions,
  roles,
  auditLogs,
} from '../../src/db/schema.ts';
import { ensureSystemBootstrap, logAudit } from '../../src/db/bootstrap.ts';
import {
  requireAuth,
  requireAdminOrManager,
  signAppJwt,
  loadPermissionsMap,
  type AuthRequest,
} from '../../src/middleware/auth.ts';

const router = Router();

const loginSchema = z.object({
  identifier: z.string().trim().min(3),
  password: z.string().min(6),
  userType: z.enum(['admin', 'employee', 'auto']).optional().default('auto'),
});

const bootstrapSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email(),
  mobile: z.string().trim().max(30).optional().default(''),
  password: z.string().min(8).max(128),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().optional().default(''),
  newPassword: z.string().min(8).max(128),
});

// Public check: does the instance need first-run Super Admin setup?
router.get('/status', async (_req, res) => {
  try {
    await ensureSystemBootstrap();
    const existing = await db.select({ id: admins.id }).from(admins).limit(1);
    res.json({
      hasAdmin: existing.length > 0,
      needsSetup: existing.length === 0,
    });
  } catch (error) {
    console.error('Auth status check failed:', error);
    res.status(500).json({ error: 'Unable to check system setup status.' });
  }
});

// One-time atomic first-run Super Admin setup (locks itself permanently once an admin exists)
router.post('/bootstrap-admin', async (req, res) => {
  try {
    await ensureSystemBootstrap();
    const parsed = bootstrapSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please provide a valid name, email, and password (min 8 chars).' });
      return;
    }

    const existing = await db.select({ id: admins.id }).from(admins).limit(1);
    if (existing.length > 0) {
      res.status(403).json({ error: 'Initial Super Admin account is already configured.' });
      return;
    }

    const [superRole] = await db.select().from(roles).where(eq(roles.slug, 'super_admin')).limit(1);
    const passwordHash = await bcrypt.hash(parsed.data.password, 12);
    const email = parsed.data.email.toLowerCase();

    const [created] = await db
      .insert(admins)
      .values({
        name: parsed.data.name,
        email,
        mobile: parsed.data.mobile,
        passwordHash,
        roleId: superRole?.id ?? null,
        status: 'active',
        lastLoginAt: new Date(),
      })
      .returning();

    const tokenId = crypto.randomUUID();
    await db.insert(employeeSessions).values({
      userType: 'admin',
      adminId: created.id,
      email: created.email,
      displayName: created.name,
      tokenId,
      ipAddress: req.ip ?? '',
      userAgent: String(req.headers['user-agent'] ?? '').slice(0, 250),
      isActive: true,
    });

    const token = signAppJwt({
      userType: 'admin',
      sub: created.id,
      email: created.email,
      name: created.name,
      roleSlug: 'super_admin',
      jti: tokenId,
    });

    await logAudit({
      actorType: 'admin',
      actorId: created.id,
      actorEmail: created.email,
      actorName: created.name,
      action: 'BOOTSTRAP_SUPER_ADMIN',
      entityType: 'admins',
      entityId: created.id,
      details: 'Initialized first Super Admin account',
      ipAddress: req.ip ?? '',
    });

    const permissions = await loadPermissionsMap(superRole?.id ?? null, 'super_admin');
    res.status(201).json({
      token,
      user: {
        userType: 'admin',
        id: created.id,
        name: created.name,
        email: created.email,
        roleSlug: 'super_admin',
        roleName: 'Super Admin',
        permissions,
      },
    });
  } catch (error) {
    console.error('Bootstrap admin failed:', error);
    res.status(500).json({ error: 'Failed to create initial administrator account.' });
  }
});

// Email / Employee Code + Password login (Web & Flutter Mobile REST API)
router.post('/login', async (req, res) => {
  try {
    await ensureSystemBootstrap();
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid email/code and password are required.' });
      return;
    }

    const identifier = parsed.data.identifier.toLowerCase();
    const password = parsed.data.password;
    const requestedType = parsed.data.userType;

    if (requestedType === 'admin' || requestedType === 'auto') {
      const [admin] = await db.select().from(admins).where(eq(admins.email, identifier)).limit(1);
      if (admin) {
        if (admin.status !== 'active') {
          res.status(403).json({ error: 'Administrator account is inactive.' });
          return;
        }
        if (!admin.passwordHash) {
          res.status(401).json({ error: 'This account uses Google Sign-In. Please sign in with Google.' });
          return;
        }
        const ok = await bcrypt.compare(password, admin.passwordHash);
        if (!ok) {
          res.status(401).json({ error: 'Invalid credentials.' });
          return;
        }
        const [role] = admin.roleId
          ? await db.select().from(roles).where(eq(roles.id, admin.roleId)).limit(1)
          : [];
        const roleSlug = role?.slug ?? 'admin';
        const tokenId = crypto.randomUUID();

        await db.update(admins).set({ lastLoginAt: new Date() }).where(eq(admins.id, admin.id));
        await db.insert(employeeSessions).values({
          userType: 'admin',
          adminId: admin.id,
          email: admin.email,
          displayName: admin.name,
          tokenId,
          ipAddress: req.ip ?? '',
          userAgent: String(req.headers['user-agent'] ?? '').slice(0, 250),
          isActive: true,
        });

        const token = signAppJwt({
          userType: 'admin',
          sub: admin.id,
          email: admin.email,
          name: admin.name,
          roleSlug,
          jti: tokenId,
        });

        await logAudit({
          actorType: 'admin',
          actorId: admin.id,
          actorEmail: admin.email,
          actorName: admin.name,
          action: 'LOGIN',
          entityType: 'admins',
          entityId: admin.id,
          details: 'Password login successful',
          ipAddress: req.ip ?? '',
        });

        const permissions = await loadPermissionsMap(admin.roleId, roleSlug);
        res.json({
          token,
          user: {
            userType: 'admin',
            id: admin.id,
            name: admin.name,
            email: admin.email,
            roleSlug,
            roleName: role?.name ?? 'Admin',
            permissions,
          },
        });
        return;
      }
    }

    if (requestedType === 'employee' || requestedType === 'auto') {
      let [emp] = await db.select().from(employees).where(eq(employees.email, identifier)).limit(1);
      if (!emp) {
        [emp] = await db
          .select()
          .from(employees)
          .where(eq(employees.employeeCode, parsed.data.identifier.toUpperCase()))
          .limit(1);
      }
      if (!emp) {
        [emp] = await db
          .select()
          .from(employees)
          .where(eq(employees.mobile, parsed.data.identifier))
          .limit(1);
      }

      if (emp) {
        if (emp.status !== 'active') {
          res.status(403).json({ error: 'Employee account is inactive.' });
          return;
        }
        if (!emp.passwordHash) {
          res.status(401).json({ error: 'No password set for this employee. Please use Google Sign-In or contact admin.' });
          return;
        }
        const ok = await bcrypt.compare(password, emp.passwordHash);
        if (!ok) {
          res.status(401).json({ error: 'Invalid credentials.' });
          return;
        }
        const [role] = emp.roleId
          ? await db.select().from(roles).where(eq(roles.id, emp.roleId)).limit(1)
          : [];
        const roleSlug = role?.slug ?? 'employee';
        const tokenId = crypto.randomUUID();

        await db.update(employees).set({ lastLoginAt: new Date() }).where(eq(employees.id, emp.id));
        await db.insert(employeeSessions).values({
          userType: 'employee',
          employeeId: emp.id,
          email: emp.email,
          displayName: emp.name,
          tokenId,
          ipAddress: req.ip ?? '',
          userAgent: String(req.headers['user-agent'] ?? '').slice(0, 250),
          isActive: true,
        });

        const token = signAppJwt({
          userType: 'employee',
          sub: emp.id,
          email: emp.email,
          name: emp.name,
          roleSlug,
          jti: tokenId,
        });

        await logAudit({
          actorType: 'employee',
          actorId: emp.id,
          actorEmail: emp.email,
          actorName: emp.name,
          action: 'LOGIN',
          entityType: 'employees',
          entityId: emp.id,
          details: 'Employee login successful',
          ipAddress: req.ip ?? '',
        });

        const permissions = await loadPermissionsMap(emp.roleId, roleSlug);
        const [assignedPacs] = emp.pacsId
          ? await db
              .select({ id: customers.id, customerCode: customers.customerCode, name: customers.name })
              .from(customers)
              .where(eq(customers.id, emp.pacsId))
              .limit(1)
          : [];
        res.json({
          token,
          user: {
            userType: 'employee',
            id: emp.id,
            name: emp.name,
            email: emp.email,
            employeeCode: emp.employeeCode,
            roleSlug,
            roleName: role?.name ?? 'Employee',
            pacsId: emp.pacsId ?? null,
            pacsCode: assignedPacs?.customerCode ?? '',
            pacsName: assignedPacs?.name ?? '',
            permissions,
          },
        });
        return;
      }
    }

    res.status(401).json({ error: 'Invalid credentials.' });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Sign-in failed. Please try again.' });
  }
});

// Current authenticated user profile (also used after Firebase Google Sign-In)
router.get('/me', requireAuth, async (req: AuthRequest, res) => {
  res.json({ user: req.auth });
});

router.post('/logout', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (req.auth?.tokenId) {
      await db
        .update(employeeSessions)
        .set({ isActive: false, logoutAt: new Date() })
        .where(eq(employeeSessions.tokenId, req.auth.tokenId));
    }
    await logAudit({
      actorType: req.auth?.userType,
      actorId: req.auth?.id,
      actorEmail: req.auth?.email,
      actorName: req.auth?.name,
      action: 'LOGOUT',
      entityType: req.auth?.userType === 'admin' ? 'admins' : 'employees',
      entityId: req.auth?.id,
      details: 'User logged out',
      ipAddress: req.ip ?? '',
    });
    res.json({ ok: true });
  } catch (error) {
    console.error('Logout error:', error);
    res.status(500).json({ error: 'Logout failed.' });
  }
});

router.post('/change-password', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'New password must be at least 8 characters.' });
      return;
    }

    const newHash = await bcrypt.hash(parsed.data.newPassword, 12);
    if (req.auth!.userType === 'admin') {
      const [admin] = await db.select().from(admins).where(eq(admins.id, req.auth!.id)).limit(1);
      if (!admin) {
        res.status(404).json({ error: 'Account not found.' });
        return;
      }
      if (admin.passwordHash && parsed.data.currentPassword) {
        const match = await bcrypt.compare(parsed.data.currentPassword, admin.passwordHash);
        if (!match) {
          res.status(400).json({ error: 'Current password is incorrect.' });
          return;
        }
      }
      await db.update(admins).set({ passwordHash: newHash, updatedAt: new Date() }).where(eq(admins.id, admin.id));
    } else {
      const [emp] = await db.select().from(employees).where(eq(employees.id, req.auth!.id)).limit(1);
      if (!emp) {
        res.status(404).json({ error: 'Employee not found.' });
        return;
      }
      if (emp.passwordHash && parsed.data.currentPassword) {
        const match = await bcrypt.compare(parsed.data.currentPassword, emp.passwordHash);
        if (!match) {
          res.status(400).json({ error: 'Current password is incorrect.' });
          return;
        }
      }
      await db.update(employees).set({ passwordHash: newHash, updatedAt: new Date() }).where(eq(employees.id, emp.id));
    }

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'CHANGE_PASSWORD',
      entityType: req.auth!.userType === 'admin' ? 'admins' : 'employees',
      entityId: req.auth!.id,
      details: 'Password updated',
      ipAddress: req.ip ?? '',
    });

    res.json({ ok: true, message: 'Password updated successfully.' });
  } catch (error) {
    console.error('Change password error:', error);
    res.status(500).json({ error: 'Failed to update password.' });
  }
});

// Active Sessions & Force Logout (Admin/Manager)
router.get('/sessions', requireAuth, requireAdminOrManager, async (_req, res) => {
  try {
    const rows = await db
      .select()
      .from(employeeSessions)
      .orderBy(desc(employeeSessions.loginAt))
      .limit(100);
    res.json({ sessions: rows });
  } catch (error) {
    console.error('Fetch sessions error:', error);
    res.status(500).json({ error: 'Failed to load sessions.' });
  }
});

router.post('/sessions/:id/revoke', requireAuth, requireAdminOrManager, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'Invalid session ID.' });
      return;
    }
    const [updated] = await db
      .update(employeeSessions)
      .set({ isActive: false, logoutAt: new Date() })
      .where(eq(employeeSessions.id, id))
      .returning();

    if (!updated) {
      res.status(404).json({ error: 'Session not found.' });
      return;
    }

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'FORCE_LOGOUT',
      entityType: 'employee_sessions',
      entityId: id,
      details: `Revoked session for ${updated.email || updated.displayName}`,
      ipAddress: req.ip ?? '',
    });

    res.json({ session: updated });
  } catch (error) {
    console.error('Revoke session error:', error);
    res.status(500).json({ error: 'Failed to revoke session.' });
  }
});

// Employee login history helper
router.get('/login-history/:employeeId', requireAuth, requireAdminOrManager, async (req, res) => {
  try {
    const employeeId = Number(req.params.employeeId);
    const sessions = await db
      .select()
      .from(employeeSessions)
      .where(eq(employeeSessions.employeeId, employeeId))
      .orderBy(desc(employeeSessions.loginAt))
      .limit(50);
    const activity = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.actorId, employeeId))
      .orderBy(desc(auditLogs.createdAt))
      .limit(50);
    res.json({ sessions, activity });
  } catch (error) {
    console.error('History error:', error);
    res.status(500).json({ error: 'Failed to fetch history.' });
  }
});

export default router;
