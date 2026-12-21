import { eq, sql } from 'drizzle-orm';
import { db } from './index.ts';
import { appSettings, permissions, roles, auditLogs } from './schema.ts';

export const MODULES = [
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
] as const;

export const DEFAULT_SETTINGS: Record<string, Record<string, unknown>> = {
  company: {
    companyName: 'Royal Consultancy Services',
    companyLogo: '',
    address: '',
    contactNumber: '',
    email: '',
    currencySymbol: '₹',
    timezone: 'Asia/Kolkata',
  },
  attendance: {
    workStartTime: '09:30',
    workEndTime: '18:30',
    graceMinutes: 15,
    halfDayHours: 4.5,
    standardMonthlyDays: 26,
    weeklyOffDays: ['Sunday'],
  },
  gps: {
    updateIntervalSeconds: 60,
    staleThresholdMinutes: 10,
    requireConsent: true,
    trackOnlyDuringShift: true,
  },
  notifications: {
    followupReminders: true,
    leaveAlerts: true,
    attendanceAlerts: true,
    pushEnabled: false,
  },
  payroll: {
    deductAbsentDays: true,
    halfDayFactor: 0.5,
    defaultCasualLeaves: 12,
    defaultSickLeaves: 8,
    defaultEarnedLeaves: 15,
  },
  theme: {
    defaultMode: 'light',
    accentColor: 'blue',
  },
  backup: {
    autoBackupHint: 'Daily PostgreSQL pg_dump recommended on Render',
    retentionDays: 90,
  },
};

let bootstrapped = false;

/**
 * Idempotently initializes system roles, default RBAC permissions, and default settings.
 * Does NOT insert any dummy employee, customer, or call records.
 */
export async function ensureSystemBootstrap(): Promise<void> {
  if (bootstrapped) return;
  try {
    const roleDefs = [
      {
        slug: 'super_admin',
        name: 'Super Admin',
        description: 'Full unrestricted system, security, payroll, and role administration.',
        isSystem: true,
      },
      {
        slug: 'admin',
        name: 'Admin',
        description: 'Operations administration across employees, customers, calls, attendance, payroll, and reports.',
        isSystem: true,
      },
      {
        slug: 'manager',
        name: 'Manager',
        description: 'Team supervision across calls, visits, GPS tracking, attendance, and leave approvals.',
        isSystem: true,
      },
      {
        slug: 'employee',
        name: 'Employee',
        description: 'Field and calling executive access for self attendance, GPS sharing, calls, visits, and leaves.',
        isSystem: true,
      },
    ];

    const roleIdBySlug: Record<string, number> = {};
    for (const def of roleDefs) {
      await db.insert(roles).values(def).onConflictDoNothing({ target: roles.slug });
      const [row] = await db.select().from(roles).where(eq(roles.slug, def.slug)).limit(1);
      if (row) roleIdBySlug[def.slug] = row.id;
    }

    const permissionMatrix: Record<string, Record<string, [boolean, boolean, boolean, boolean, boolean]>> = {
      super_admin: Object.fromEntries(MODULES.map((m) => [m, [true, true, true, true, true]])),
      admin: {
        dashboard: [true, false, false, false, true],
        employees: [true, true, true, true, true],
        customers: [true, true, true, true, true],
        calls: [true, true, true, true, true],
        visits: [true, true, true, true, true],
        tracking: [true, false, false, false, true],
        attendance: [true, true, true, false, true],
        leaves: [true, true, true, false, true],
        salary: [true, true, true, false, true],
        reports: [true, false, false, false, true],
        roles: [true, false, false, false, false],
        settings: [true, false, true, false, false],
        audit: [true, false, false, false, true],
      },
      manager: {
        dashboard: [true, false, false, false, false],
        employees: [true, false, false, false, false],
        customers: [true, true, true, false, true],
        calls: [true, true, true, false, true],
        visits: [true, true, true, false, true],
        tracking: [true, false, false, false, true],
        attendance: [true, true, true, false, true],
        leaves: [true, false, true, false, true],
        salary: [false, false, false, false, false],
        reports: [true, false, false, false, true],
        roles: [false, false, false, false, false],
        settings: [false, false, false, false, false],
        audit: [false, false, false, false, false],
      },
      employee: {
        dashboard: [true, false, false, false, false],
        employees: [false, false, false, false, false],
        customers: [true, true, true, false, false],
        calls: [true, true, true, false, false],
        visits: [true, true, true, false, false],
        tracking: [true, true, false, false, false],
        attendance: [true, true, false, false, false],
        leaves: [true, true, false, false, false],
        salary: [true, false, false, false, false],
        reports: [false, false, false, false, false],
        roles: [false, false, false, false, false],
        settings: [false, false, false, false, false],
        audit: [false, false, false, false, false],
      },
    };

    for (const [slug, mods] of Object.entries(permissionMatrix)) {
      const roleId = roleIdBySlug[slug];
      if (!roleId) continue;
      for (const [module, flags] of Object.entries(mods)) {
        await db
          .insert(permissions)
          .values({
            roleId,
            module,
            canView: flags[0],
            canCreate: flags[1],
            canEdit: flags[2],
            canDelete: flags[3],
            canExport: flags[4],
          })
          .onConflictDoNothing();
      }
    }

    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
      await db
        .insert(appSettings)
        .values({ settingKey: key, settingValue: value })
        .onConflictDoNothing({ target: appSettings.settingKey });
    }

    // Non-destructive legacy Customer ID prefix migration (CUS-0001 -> PACS-0001) if no collision exists
    await db.execute(
      sql`
        UPDATE customers c
        SET customer_code = 'PACS-' || substring(c.customer_code FROM 5),
            updated_at = NOW()
        WHERE c.customer_code ~ '^CUS-[0-9]+$'
          AND NOT EXISTS (
            SELECT 1 FROM customers c2
            WHERE c2.customer_code = 'PACS-' || substring(c.customer_code FROM 5)
          )
      `,
    );

    bootstrapped = true;
  } catch (error) {
    console.error('System bootstrap warning:', error);
    // Allow retry on next request
  }
}

export async function logAudit(params: {
  actorType?: string;
  actorId?: number | null;
  actorEmail?: string;
  actorName?: string;
  action: string;
  entityType: string;
  entityId?: string | number;
  details?: string;
  ipAddress?: string;
}): Promise<void> {
  try {
    await db.insert(auditLogs).values({
      actorType: params.actorType ?? 'system',
      actorId: params.actorId ?? null,
      actorEmail: params.actorEmail ?? '',
      actorName: params.actorName ?? '',
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId != null ? String(params.entityId) : '',
      details: params.details ?? '',
      ipAddress: params.ipAddress ?? '',
    });
  } catch (error) {
    console.error('Audit log insert failed:', error);
  }
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function neutralizeCsvCell(value: unknown): string {
  const str = String(value ?? '');
  const escaped = str.replace(/"/g, '""');
  const trimmed = /^[=+\-@\t\r]/.test(str) ? `'${escaped}` : escaped;
  return `"${trimmed}"`;
}

export function safeUrl(url: string | null | undefined): string {
  if (!url) return '';
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('/')) {
    return trimmed;
  }
  return '';
}
