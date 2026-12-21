import type { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { eq, and } from 'drizzle-orm';
import { adminAuth } from '../lib/firebase-admin.ts';
import { db } from '../db/index.ts';
import { admins, customers, employees, employeeSessions, permissions, roles, users } from '../db/schema.ts';

// In-memory CSPRNG fallback when JWT_SECRET is not provided in environment
const JWT_SECRET = process.env['JWT_SECRET'] || crypto.randomBytes(32).toString('hex');

export interface ModulePerm {
  canView: boolean;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canExport: boolean;
}

export interface AuthContext {
  userType: 'admin' | 'employee';
  id: number; // admins.id or employees.id
  uid?: string;
  email: string;
  name: string;
  roleSlug: string;
  roleName: string;
  roleId: number | null;
  tokenId?: string;
  employeeCode?: string;
  pacsId?: number | null;
  pacsCode?: string;
  pacsName?: string;
  permissions: Record<string, ModulePerm>;
}

export interface AuthRequest extends Request {
  auth?: AuthContext;
}

export function signAppJwt(payload: {
  userType: 'admin' | 'employee';
  sub: number;
  email: string;
  name: string;
  roleSlug: string;
  jti: string;
}): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '12h' });
}

export async function loadPermissionsMap(roleId: number | null, roleSlug: string): Promise<Record<string, ModulePerm>> {
  const allModules = [
    'dashboard',
    'employees',
    'customers',
    'calls',
    'visits',
    'tracking',
    'attendance',
    'leaves',
    'salary',
    'reports',
    'roles',
    'settings',
    'audit',
  ];

  const map: Record<string, ModulePerm> = {};
  if (roleSlug === 'super_admin') {
    for (const m of allModules) {
      map[m] = { canView: true, canCreate: true, canEdit: true, canDelete: true, canExport: true };
    }
    return map;
  }

  for (const m of allModules) {
    map[m] = { canView: false, canCreate: false, canEdit: false, canDelete: false, canExport: false };
  }

  if (!roleId) return map;

  const rows = await db.select().from(permissions).where(eq(permissions.roleId, roleId));
  for (const row of rows) {
    map[row.module] = {
      canView: row.canView,
      canCreate: row.canCreate,
      canEdit: row.canEdit,
      canDelete: row.canDelete,
      canExport: row.canExport,
    };
  }
  return map;
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Authentication token is empty.' });
    return;
  }

  // First try app JWT (bcrypt email/password login for web & Flutter mobile)
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as unknown as {
      userType?: 'admin' | 'employee';
      sub?: number;
      email?: string;
      name?: string;
      roleSlug?: string;
      jti?: string;
    };

    if (decoded && typeof decoded.jti === 'string' && typeof decoded.sub === 'number') {
      const [session] = await db
        .select()
        .from(employeeSessions)
        .where(and(eq(employeeSessions.tokenId, decoded.jti), eq(employeeSessions.isActive, true)))
        .limit(1);

      if (!session) {
        res.status(401).json({ error: 'Session has been revoked or expired. Please sign in again.' });
        return;
      }

      if (decoded.userType === 'admin') {
        const [admin] = await db.select().from(admins).where(eq(admins.id, decoded.sub)).limit(1);
        if (!admin || admin.status !== 'active') {
          res.status(403).json({ error: 'Account is inactive or removed.' });
          return;
        }
        const [role] = admin.roleId
          ? await db.select().from(roles).where(eq(roles.id, admin.roleId)).limit(1)
          : [];
        const roleSlug = role?.slug ?? 'admin';
        const perms = await loadPermissionsMap(admin.roleId, roleSlug);
        req.auth = {
          userType: 'admin',
          id: admin.id,
          email: admin.email,
          name: admin.name,
          roleSlug,
          roleName: role?.name ?? 'Admin',
          roleId: admin.roleId,
          tokenId: decoded.jti,
          permissions: perms,
        };
      } else {
        const [emp] = await db.select().from(employees).where(eq(employees.id, decoded.sub)).limit(1);
        if (!emp || emp.status !== 'active') {
          res.status(403).json({ error: 'Employee account is inactive.' });
          return;
        }
        const [role] = emp.roleId
          ? await db.select().from(roles).where(eq(roles.id, emp.roleId)).limit(1)
          : [];
        const roleSlug = role?.slug ?? 'employee';
        const perms = await loadPermissionsMap(emp.roleId, roleSlug);
        const [assignedPacs] = emp.pacsId
          ? await db
              .select({ id: customers.id, customerCode: customers.customerCode, name: customers.name })
              .from(customers)
              .where(eq(customers.id, emp.pacsId))
              .limit(1)
          : [];
        req.auth = {
          userType: 'employee',
          id: emp.id,
          email: emp.email,
          name: emp.name,
          roleSlug,
          roleName: role?.name ?? 'Employee',
          roleId: emp.roleId,
          tokenId: decoded.jti,
          employeeCode: emp.employeeCode,
          pacsId: emp.pacsId ?? null,
          pacsCode: assignedPacs?.customerCode ?? '',
          pacsName: assignedPacs?.name ?? '',
          permissions: perms,
        };
      }

      // Non-blocking activity touch
      void db
        .update(employeeSessions)
        .set({ lastActivityAt: new Date() })
        .where(eq(employeeSessions.id, session.id))
        .catch(() => {});

      next();
      return;
    }
  } catch {
    // Fall through to Firebase ID Token verification
  }

  // Try Firebase ID Token (Google Sign-In)
  try {
    const decodedFb = await adminAuth.verifyIdToken(token);
    const uid = decodedFb.uid;
    const email = (decodedFb.email ?? '').toLowerCase();
    const displayName = decodedFb.name || email.split('@')[0] || 'User';

    // Atomic upsert into users table
    await db
      .insert(users)
      .values({ uid, email, displayName, lastLoginAt: new Date() })
      .onConflictDoUpdate({
        target: users.uid,
        set: { email, displayName, lastLoginAt: new Date() },
      });

    // Check if mapped to an admin
    const [existingAdmin] = await db
      .select()
      .from(admins)
      .where(eq(admins.email, email))
      .limit(1);

    if (existingAdmin) {
      if (existingAdmin.status !== 'active') {
        res.status(403).json({ error: 'Admin account is deactivated.' });
        return;
      }
      if (!existingAdmin.firebaseUid) {
        await db.update(admins).set({ firebaseUid: uid, lastLoginAt: new Date() }).where(eq(admins.id, existingAdmin.id));
      }
      const [role] = existingAdmin.roleId
        ? await db.select().from(roles).where(eq(roles.id, existingAdmin.roleId)).limit(1)
        : [];
      const roleSlug = role?.slug ?? 'admin';
      const perms = await loadPermissionsMap(existingAdmin.roleId, roleSlug);
      req.auth = {
        userType: 'admin',
        id: existingAdmin.id,
        uid,
        email: existingAdmin.email,
        name: existingAdmin.name,
        roleSlug,
        roleName: role?.name ?? 'Admin',
        roleId: existingAdmin.roleId,
        permissions: perms,
      };
      next();
      return;
    }

    // Check if mapped to an employee
    const [existingEmp] = await db
      .select()
      .from(employees)
      .where(eq(employees.email, email))
      .limit(1);

    if (existingEmp) {
      if (existingEmp.status !== 'active') {
        res.status(403).json({ error: 'Employee account is deactivated.' });
        return;
      }
      if (!existingEmp.firebaseUid) {
        await db.update(employees).set({ firebaseUid: uid, lastLoginAt: new Date() }).where(eq(employees.id, existingEmp.id));
      }
      const [role] = existingEmp.roleId
        ? await db.select().from(roles).where(eq(roles.id, existingEmp.roleId)).limit(1)
        : [];
      const roleSlug = role?.slug ?? 'employee';
      const perms = await loadPermissionsMap(existingEmp.roleId, roleSlug);
      const [assignedPacs] = existingEmp.pacsId
        ? await db
            .select({ id: customers.id, customerCode: customers.customerCode, name: customers.name })
            .from(customers)
            .where(eq(customers.id, existingEmp.pacsId))
            .limit(1)
        : [];
      req.auth = {
        userType: 'employee',
        id: existingEmp.id,
        uid,
        email: existingEmp.email,
        name: existingEmp.name,
        roleSlug,
        roleName: role?.name ?? 'Employee',
        roleId: existingEmp.roleId,
        employeeCode: existingEmp.employeeCode,
        pacsId: existingEmp.pacsId ?? null,
        pacsCode: assignedPacs?.customerCode ?? '',
        pacsName: assignedPacs?.name ?? '',
        permissions: perms,
      };
      next();
      return;
    }

    // First-run: if zero admins exist yet, atomically promote the first authenticated user as Super Admin
    const allAdmins = await db.select({ id: admins.id }).from(admins).limit(1);
    if (allAdmins.length === 0) {
      const [superRole] = await db.select().from(roles).where(eq(roles.slug, 'super_admin')).limit(1);
      const [created] = await db
        .insert(admins)
        .values({
          name: displayName,
          email,
          roleId: superRole?.id ?? null,
          firebaseUid: uid,
          status: 'active',
          lastLoginAt: new Date(),
        })
        .onConflictDoNothing()
        .returning();

      const adminRow =
        created || (await db.select().from(admins).where(eq(admins.email, email)).limit(1))[0];

      if (adminRow) {
        const perms = await loadPermissionsMap(superRole?.id ?? null, 'super_admin');
        req.auth = {
          userType: 'admin',
          id: adminRow.id,
          uid,
          email: adminRow.email,
          name: adminRow.name,
          roleSlug: 'super_admin',
          roleName: 'Super Admin',
          roleId: superRole?.id ?? null,
          permissions: perms,
        };
        next();
        return;
      }
    }

    res.status(403).json({
      error: 'Your Google account is not yet registered in this organization. Contact your administrator.',
    });
  } catch (error) {
    console.error('Token verification failed:', error);
    res.status(401).json({ error: 'Invalid or expired authentication token.' });
  }
};

export const requirePermission = (moduleName: string, action: keyof ModulePerm) => {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (req.auth.roleSlug === 'super_admin') {
      next();
      return;
    }
    const perm = req.auth.permissions[moduleName];
    if (!perm || !perm[action]) {
      res.status(403).json({ error: `Permission denied for ${moduleName} (${action}).` });
      return;
    }
    next();
  };
};

export const requireAdminOrManager = (req: AuthRequest, res: Response, next: NextFunction): void => {
  if (!req.auth) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (!['super_admin', 'admin', 'manager'].includes(req.auth.roleSlug)) {
    res.status(403).json({ error: 'Administrator or Manager access required.' });
    return;
  }
  next();
};
