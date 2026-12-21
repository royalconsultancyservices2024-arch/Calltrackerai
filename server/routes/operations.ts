import { Router } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { desc, eq, and } from 'drizzle-orm';
import { db } from '../../src/db/index.ts';
import {
  employees,
  customers,
  calls,
  callLogReasons,
  followups,
  customerVisits,
  employeeLocations,
  attendance,
  roles,
  notifications,
  type CallLogHistoryEntry,
  type PacsAssignmentRecord,
  type PacsDocumentRecord,
} from '../../src/db/schema.ts';
import { logAudit, neutralizeCsvCell, safeUrl } from '../../src/db/bootstrap.ts';
import { requireAuth, requirePermission, type AuthRequest } from '../../src/middleware/auth.ts';

const router = Router();

// ==================== EMPLOYEES (PACS-wise Employee Management) ====================
const AADHAAR_REGEX = /^\d{12}$/;
const EMP_PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

function normalizeAadhaarInput(v: unknown): string {
  return String(v ?? '').replace(/[\s-]/g, '').trim();
}

function isMaskedValue(v: string): boolean {
  return /^[X*]{4,}/i.test(v.trim());
}

function maskAadhaar(raw: string | null | undefined): string {
  const digits = normalizeAadhaarInput(raw);
  if (!digits) return '';
  if (digits.length < 4) return 'XXXX-XXXX-XXXX';
  return `XXXX-XXXX-${digits.slice(-4)}`;
}

function maskPan(raw: string | null | undefined): string {
  const clean = String(raw ?? '').trim().toUpperCase();
  if (!clean) return '';
  if (clean.length < 4) return 'XXXXXXXXXX';
  return `${'X'.repeat(Math.max(0, clean.length - 4))}${clean.slice(-4)}`;
}

function canViewFullKyc(auth: AuthRequest['auth'], empId: number): boolean {
  if (!auth) return false;
  if (['super_admin', 'admin'].includes(auth.roleSlug)) return true;
  if (auth.userType === 'employee' && auth.id === empId) return true;
  return false;
}

function isScopedEmployee(auth: AuthRequest['auth']): boolean {
  return Boolean(auth && auth.userType === 'employee' && auth.roleSlug === 'employee');
}

const employeeSchema = z.object({
  employeeCode: z.string().trim().min(2, 'Employee ID must be at least 2 characters.').max(40),
  name: z.string().trim().min(2, 'Employee Name must be at least 2 characters.').max(120),
  fatherName: z.string().trim().max(120).optional().default(''),
  dateOfBirth: z
    .string()
    .trim()
    .refine((v) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v), 'Date of Birth must be in YYYY-MM-DD format.')
    .optional()
    .default(''),
  gender: z.enum(['Male', 'Female', 'Other', '']).optional().default(''),
  mobile: z.string().trim().min(7, 'Mobile Number is required.').max(25),
  altMobile: z.string().trim().max(25).optional().default(''),
  email: z.string().trim().email('Please enter a valid Email ID.'),
  address: z.string().trim().max(500).optional().default(''),
  aadhaarNumber: z
    .preprocess(normalizeAadhaarInput, z.string())
    .refine(
      (v) => !v || isMaskedValue(v) || AADHAAR_REGEX.test(v),
      'Aadhaar Number must be a valid 12-digit number.',
    )
    .optional()
    .default(''),
  panNumber: z
    .preprocess((v) => String(v ?? '').trim().toUpperCase(), z.string())
    .refine(
      (v) => !v || isMaskedValue(v) || EMP_PAN_REGEX.test(v),
      'PAN Number must follow format ABCDE1234F.',
    )
    .optional()
    .default(''),
  dateOfJoining: z
    .string()
    .trim()
    .refine((v) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v), 'Date of Joining must be in YYYY-MM-DD format.')
    .optional()
    .default(''),
  department: z.string().trim().max(80).optional().default('Field Sales'),
  designation: z.string().trim().max(80).optional().default('Executive'),
  password: z.string().min(6, 'Password must be at least 6 characters.').max(128).optional().or(z.literal('')),
  profilePhoto: z.string().trim().max(500).optional().default(''),
  status: z.enum(['active', 'inactive']).optional().default('active'),
  emergencyContact: z.string().trim().max(60).optional().default(''),
  basicSalary: z.coerce.number().min(0).optional().default(0),
  defaultAllowances: z.coerce.number().min(0).optional().default(0),
  pacsId: z.coerce.number().int().positive().nullable().optional(),
  transferReason: z.string().trim().max(300).optional().default(''),
  roleSlug: z.string().trim().optional(),
});

function isPgUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const errObj = error as { code?: string; message?: string; cause?: { code?: string; message?: string } };
  if (errObj.code === '23505' || errObj.cause?.code === '23505') return true;
  const combined = `${errObj.message ?? ''} ${errObj.cause?.message ?? ''}`.toLowerCase();
  return combined.includes('unique constraint') || combined.includes('duplicate key');
}

function normalizeEmployeeRow(
  row: typeof employees.$inferSelect,
  pacsById: Map<number, { id: number; customerCode: string; name: string; district?: string | null; registrationNumber?: string | null }>,
  includeRawKyc = false,
) {
  const { passwordHash: _ph, aadhaarNumber, panNumber, ...rest } = row;
  const linked = rest.pacsId ? pacsById.get(rest.pacsId) : undefined;
  const rawAadhaar = String(aadhaarNumber ?? '');
  const rawPan = String(panNumber ?? '').toUpperCase();
  const history = Array.isArray(rest.pacsHistoryJson) ? rest.pacsHistoryJson : [];

  return {
    ...rest,
    employeeCode: String(rest.employeeCode ?? ''),
    name: String(rest.name ?? ''),
    fatherName: String(rest.fatherName ?? ''),
    dateOfBirth: String(rest.dateOfBirth ?? ''),
    gender: String(rest.gender ?? ''),
    mobile: String(rest.mobile ?? ''),
    altMobile: String(rest.altMobile ?? ''),
    email: String(rest.email ?? ''),
    address: String(rest.address ?? ''),
    dateOfJoining: String(rest.dateOfJoining ?? ''),
    department: String(rest.department ?? ''),
    designation: String(rest.designation ?? ''),
    status: String(rest.status || 'active').toLowerCase() === 'inactive' ? 'inactive' : 'active',
    documentsJson: Array.isArray(rest.documentsJson) ? rest.documentsJson : [],
    pacsHistoryJson: history,
    pacsCode: linked?.customerCode ?? '',
    pacsName: linked?.name ?? '',
    pacsDistrict: linked?.district ?? '',
    pacsRegNo: linked?.registrationNumber ?? '',
    hasAadhaar: Boolean(rawAadhaar),
    hasPan: Boolean(rawPan),
    aadhaarMasked: maskAadhaar(rawAadhaar),
    panMasked: maskPan(rawPan),
    ...(includeRawKyc ? { aadhaarNumber: rawAadhaar, panNumber: rawPan } : {}),
  };
}

async function getPacsLookupMap() {
  const pacsRows = await db
    .select({
      id: customers.id,
      customerCode: customers.customerCode,
      name: customers.name,
      district: customers.district,
      registrationNumber: customers.registrationNumber,
    })
    .from(customers);
  return {
    pacsRows,
    pacsById: new Map(pacsRows.map((p) => [p.id, p])),
  };
}

router.get('/employees', requireAuth, async (req: AuthRequest, res) => {
  try {
    const canViewAll =
      ['super_admin', 'admin', 'manager'].includes(req.auth!.roleSlug) ||
      Boolean(req.auth!.permissions?.['employees']?.canView && !isScopedEmployee(req.auth));

    const rows = canViewAll
      ? await db.select().from(employees).orderBy(desc(employees.id))
      : await db
          .select()
          .from(employees)
          .where(eq(employees.id, req.auth!.userType === 'employee' ? req.auth!.id : -1));

    const { pacsRows, pacsById } = await getPacsLookupMap();
    const safeRows = rows.map((r) => normalizeEmployeeRow(r, pacsById, false));

    const counts = {
      total: safeRows.length,
      active: safeRows.filter((e) => e.status === 'active').length,
      inactive: safeRows.filter((e) => e.status === 'inactive').length,
      assigned: safeRows.filter((e) => Boolean(e.pacsId)).length,
      unassigned: safeRows.filter((e) => !e.pacsId).length,
      pacsCount: new Set(safeRows.map((e) => e.pacsId).filter(Boolean)).size,
    };

    const departments = Array.from(
      new Set(safeRows.map((e) => e.department.trim()).filter(Boolean)),
    ).sort((a, b) => a.localeCompare(b));
    const designations = Array.from(
      new Set(safeRows.map((e) => e.designation.trim()).filter(Boolean)),
    ).sort((a, b) => a.localeCompare(b));

    const nextCodeNumber =
      safeRows.reduce((max, e) => (e.id > max ? e.id : max), 0) + 1;

    const search = String(req.query.search ?? '').toLowerCase().trim();
    const status = String(req.query.status ?? '').toLowerCase().trim();
    const department = String(req.query.department ?? '').toLowerCase().trim();
    const designation = String(req.query.designation ?? '').toLowerCase().trim();
    const pacsIdParam = String(req.query.pacsId ?? '').trim();
    const pacsCodeParam = String(req.query.pacsCode ?? '').toLowerCase().trim();
    const pacsNameParam = String(req.query.pacsName ?? '').toLowerCase().trim();

    const filtered = safeRows.filter((e) => {
      if (status && e.status !== status) return false;
      if (department && e.department.trim().toLowerCase() !== department) return false;
      if (designation && e.designation.trim().toLowerCase() !== designation) return false;
      if (pacsIdParam === 'unassigned') {
        if (e.pacsId) return false;
      } else if (pacsIdParam) {
        if (String(e.pacsId ?? '') !== pacsIdParam) return false;
      }
      if (pacsCodeParam && !e.pacsCode.toLowerCase().includes(pacsCodeParam)) return false;
      if (pacsNameParam && !e.pacsName.toLowerCase().includes(pacsNameParam)) return false;
      if (
        search &&
        !`${e.id} ${e.name} ${e.fatherName} ${e.employeeCode} ${e.email} ${e.mobile} ${e.altMobile} ${e.department} ${e.designation} ${e.pacsCode} ${e.pacsName}`
          .toLowerCase()
          .includes(search)
      ) {
        return false;
      }
      return true;
    });

    // Build PACS-wise grouped summary
    const groupMap = new Map<
      string,
      {
        key: string;
        pacsId: number | null;
        pacsCode: string;
        pacsName: string;
        pacsDistrict: string;
        total: number;
        active: number;
        inactive: number;
        employees: typeof filtered;
      }
    >();
    for (const emp of filtered) {
      const key = emp.pacsId ? String(emp.pacsId) : 'unassigned';
      let group = groupMap.get(key);
      if (!group) {
        group = {
          key,
          pacsId: emp.pacsId ?? null,
          pacsCode: emp.pacsCode || 'UNASSIGNED',
          pacsName: emp.pacsName || 'Unassigned Employees',
          pacsDistrict: emp.pacsDistrict || '',
          total: 0,
          active: 0,
          inactive: 0,
          employees: [],
        };
        groupMap.set(key, group);
      }
      group.total += 1;
      if (emp.status === 'active') group.active += 1;
      else group.inactive += 1;
      group.employees.push(emp);
    }
    const pacsGroups = Array.from(groupMap.values()).sort((a, b) => {
      if (a.pacsId === null) return 1;
      if (b.pacsId === null) return -1;
      return a.pacsCode.localeCompare(b.pacsCode);
    });

    res.json({
      employees: filtered,
      total: filtered.length,
      counts,
      departments,
      designations,
      pacsList: canViewAll
        ? pacsRows
        : pacsRows.filter((p) => p.id === (req.auth!.pacsId ?? -1)),
      pacsGroups,
      nextCodeNumber,
    });
  } catch (error) {
    console.error('List employees error:', error);
    res.status(500).json({ error: 'Failed to load employees from database.' });
  }
});

// Must be registered BEFORE /employees/:id
router.get('/employees/export', requireAuth, requirePermission('employees', 'canExport'), async (req: AuthRequest, res) => {
  try {
    const format = String(req.query.format ?? 'csv').toLowerCase();
    const search = String(req.query.search ?? '').toLowerCase().trim();
    const status = String(req.query.status ?? '').toLowerCase().trim();
    const department = String(req.query.department ?? '').toLowerCase().trim();
    const designation = String(req.query.designation ?? '').toLowerCase().trim();
    const pacsIdParam = String(req.query.pacsId ?? '').trim();

    const rows = await db.select().from(employees).orderBy(desc(employees.id));
    const { pacsById } = await getPacsLookupMap();
    // Exports NEVER expose raw Aadhaar/PAN — masked last 4 characters only.
    const safeRows = rows
      .map((r) => normalizeEmployeeRow(r, pacsById, false))
      .filter((e) => {
        if (status && e.status !== status) return false;
        if (department && e.department.trim().toLowerCase() !== department) return false;
        if (designation && e.designation.trim().toLowerCase() !== designation) return false;
        if (pacsIdParam === 'unassigned') {
          if (e.pacsId) return false;
        } else if (pacsIdParam && String(e.pacsId ?? '') !== pacsIdParam) {
          return false;
        }
        if (
          search &&
          !`${e.id} ${e.name} ${e.fatherName} ${e.employeeCode} ${e.email} ${e.mobile} ${e.altMobile} ${e.department} ${e.designation} ${e.pacsCode} ${e.pacsName}`
            .toLowerCase()
            .includes(search)
        ) {
          return false;
        }
        return true;
      });

    const colDefs = [
      { header: 'Employee ID', key: 'employeeCode', width: 14 },
      { header: 'Employee Name', key: 'name', width: 24 },
      { header: 'Father Name', key: 'fatherName', width: 22 },
      { header: 'DOB', key: 'dateOfBirth', width: 14 },
      { header: 'Gender', key: 'gender', width: 10 },
      { header: 'Mobile', key: 'mobile', width: 15 },
      { header: 'Alt Mobile', key: 'altMobile', width: 15 },
      { header: 'Email', key: 'email', width: 26 },
      { header: 'Department', key: 'department', width: 16 },
      { header: 'Designation', key: 'designation', width: 18 },
      { header: 'Date of Joining', key: 'dateOfJoining', width: 14 },
      { header: 'PACS ID', key: 'pacsCode', width: 14 },
      { header: 'PACS Name', key: 'pacsName', width: 26 },
      { header: 'Aadhaar (Masked)', key: 'aadhaarMasked', width: 18 },
      { header: 'PAN (Masked)', key: 'panMasked', width: 14 },
      { header: 'Address', key: 'address', width: 30 },
      { header: 'Status', key: 'status', width: 12 },
    ];

    if (format === 'xlsx') {
      const wb = new ExcelJS.Workbook();
      wb.creator = 'CallTracker PACS Enterprise';
      wb.created = new Date();
      const ws = wb.addWorksheet('Employees');
      ws.columns = colDefs;
      ws.getRow(1).font = { bold: true };
      for (const e of safeRows) {
        const obj: Record<string, string> = {};
        for (const col of colDefs) {
          const val = String((e as Record<string, unknown>)[col.key] ?? '');
          obj[col.key] = neutralizeCsvCell(val);
        }
        ws.addRow(obj);
      }
      const buffer = await wb.xlsx.writeBuffer();
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="pacs-employees.xlsx"');
      res.send(Buffer.from(buffer));
      return;
    }

    const csvLines = [
      colDefs.map((c) => neutralizeCsvCell(c.header)).join(','),
      ...safeRows.map((e) =>
        colDefs.map((c) => neutralizeCsvCell((e as Record<string, unknown>)[c.key] ?? '')).join(','),
      ),
    ];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="pacs-employees.csv"');
    res.send(csvLines.join('\r\n'));
  } catch (error) {
    console.error('Export employees error:', error);
    res.status(500).json({ error: 'Failed to export employees.' });
  }
});

router.get('/employees/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid employee ID.' });
      return;
    }

    const isSelf = req.auth!.userType === 'employee' && req.auth!.id === id;
    const canView =
      isSelf ||
      ['super_admin', 'admin', 'manager'].includes(req.auth!.roleSlug) ||
      Boolean(req.auth!.permissions?.['employees']?.canView && !isScopedEmployee(req.auth));

    if (!canView) {
      res.status(403).json({ error: 'Permission denied to view this employee profile.' });
      return;
    }

    const [row] = await db.select().from(employees).where(eq(employees.id, id)).limit(1);
    if (!row) {
      res.status(404).json({ error: 'Employee not found.' });
      return;
    }

    const wantsReveal = String(req.query.revealKyc ?? '') === '1' || String(req.query.revealKyc ?? '') === 'true';
    const allowReveal = wantsReveal && canViewFullKyc(req.auth, id);
    if (wantsReveal && !allowReveal) {
      res.status(403).json({ error: 'Only authorized Administrators can view full Aadhaar/PAN details.' });
      return;
    }

    if (allowReveal && (row.aadhaarNumber || row.panNumber)) {
      await logAudit({
        actorType: req.auth!.userType,
        actorId: req.auth!.id,
        actorEmail: req.auth!.email,
        actorName: req.auth!.name,
        action: 'VIEW_EMPLOYEE_KYC',
        entityType: 'employees',
        entityId: id,
        details: `Accessed full Aadhaar/PAN details for ${row.employeeCode}`,
        ipAddress: req.ip ?? '',
      });
    }

    const { pacsById } = await getPacsLookupMap();
    res.json({
      employee: normalizeEmployeeRow(row, pacsById, allowReveal),
      kycRevealed: allowReveal,
    });
  } catch (error) {
    console.error('Get employee detail error:', error);
    res.status(500).json({ error: 'Failed to load employee profile.' });
  }
});

router.post('/employees', requireAuth, requirePermission('employees', 'canCreate'), async (req: AuthRequest, res) => {
  try {
    const parsed = employeeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid employee data.' });
      return;
    }

    const mobileErr = normalizePhoneCheck(parsed.data.mobile, 'Mobile Number', true);
    if (mobileErr) {
      res.status(400).json({ error: mobileErr });
      return;
    }
    const altMobileErr = normalizePhoneCheck(parsed.data.altMobile, 'Alternative Mobile Number', false);
    if (altMobileErr) {
      res.status(400).json({ error: altMobileErr });
      return;
    }

    const cleanAadhaar = isMaskedValue(parsed.data.aadhaarNumber) ? '' : normalizeAadhaarInput(parsed.data.aadhaarNumber);
    const cleanPan = isMaskedValue(parsed.data.panNumber) ? '' : parsed.data.panNumber.toUpperCase();

    const { pacsById } = await getPacsLookupMap();
    const targetPacsId = parsed.data.pacsId ?? null;
    if (targetPacsId !== null && !pacsById.has(targetPacsId)) {
      res.status(400).json({ error: 'Selected PACS society does not exist.' });
      return;
    }

    const pacsHistory: PacsAssignmentRecord[] = [];
    if (targetPacsId !== null) {
      const targetPacs = pacsById.get(targetPacsId)!;
      pacsHistory.push({
        fromPacsId: null,
        fromPacsCode: '',
        fromPacsName: '',
        toPacsId: targetPacs.id,
        toPacsCode: targetPacs.customerCode,
        toPacsName: targetPacs.name,
        reason: parsed.data.transferReason || 'Initial PACS Assignment',
        transferredBy: req.auth!.name || req.auth!.email,
        transferredAt: new Date().toISOString(),
      });
    }

    const [roleRow] = await db
      .select()
      .from(roles)
      .where(eq(roles.slug, parsed.data.roleSlug || 'employee'))
      .limit(1);

    const passwordHash = parsed.data.password
      ? await bcrypt.hash(parsed.data.password, 12)
      : '';

    const [created] = await db
      .insert(employees)
      .values({
        employeeCode: parsed.data.employeeCode.toUpperCase(),
        name: parsed.data.name,
        fatherName: parsed.data.fatherName,
        dateOfBirth: parsed.data.dateOfBirth,
        gender: parsed.data.gender,
        mobile: parsed.data.mobile,
        altMobile: parsed.data.altMobile,
        email: parsed.data.email.toLowerCase(),
        address: parsed.data.address,
        aadhaarNumber: cleanAadhaar,
        panNumber: cleanPan,
        dateOfJoining: parsed.data.dateOfJoining || new Date().toISOString().slice(0, 10),
        department: parsed.data.department,
        designation: parsed.data.designation,
        passwordHash,
        profilePhoto: safeUrl(parsed.data.profilePhoto),
        status: parsed.data.status,
        emergencyContact: parsed.data.emergencyContact,
        basicSalary: parsed.data.basicSalary,
        defaultAllowances: parsed.data.defaultAllowances,
        pacsId: targetPacsId,
        pacsHistoryJson: pacsHistory,
        roleId: roleRow?.id ?? null,
      })
      .returning();

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'CREATE_EMPLOYEE',
      entityType: 'employees',
      entityId: created.id,
      details: `Added employee ${created.employeeCode} (${created.name})${targetPacsId ? ` assigned to ${pacsById.get(targetPacsId)?.customerCode}` : ''}`,
      ipAddress: req.ip ?? '',
    });

    res.status(201).json({ employee: normalizeEmployeeRow(created, pacsById, false) });
  } catch (error: unknown) {
    if (isPgUniqueViolation(error)) {
      res.status(409).json({ error: 'Employee ID or Email Address already exists.' });
      return;
    }
    console.error('Create employee error:', error);
    res.status(500).json({ error: 'Failed to create employee.' });
  }
});

router.put('/employees/:id', requireAuth, requirePermission('employees', 'canEdit'), async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid employee ID.' });
      return;
    }

    const [existing] = await db.select().from(employees).where(eq(employees.id, id)).limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Employee not found.' });
      return;
    }

    const parsed = employeeSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update data.' });
      return;
    }

    if (parsed.data.mobile !== undefined) {
      const err = normalizePhoneCheck(parsed.data.mobile, 'Mobile Number', true);
      if (err) {
        res.status(400).json({ error: err });
        return;
      }
    }
    if (parsed.data.altMobile !== undefined) {
      const err = normalizePhoneCheck(parsed.data.altMobile, 'Alternative Mobile Number', false);
      if (err) {
        res.status(400).json({ error: err });
        return;
      }
    }

    const { pacsById } = await getPacsLookupMap();
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (parsed.data.employeeCode !== undefined) updates['employeeCode'] = parsed.data.employeeCode.toUpperCase();
    if (parsed.data.name !== undefined) updates['name'] = parsed.data.name;
    if (parsed.data.fatherName !== undefined) updates['fatherName'] = parsed.data.fatherName;
    if (parsed.data.dateOfBirth !== undefined) updates['dateOfBirth'] = parsed.data.dateOfBirth;
    if (parsed.data.gender !== undefined) updates['gender'] = parsed.data.gender;
    if (parsed.data.mobile !== undefined) updates['mobile'] = parsed.data.mobile;
    if (parsed.data.altMobile !== undefined) updates['altMobile'] = parsed.data.altMobile;
    if (parsed.data.email !== undefined) updates['email'] = parsed.data.email.toLowerCase();
    if (parsed.data.address !== undefined) updates['address'] = parsed.data.address;
    if (parsed.data.dateOfJoining !== undefined) updates['dateOfJoining'] = parsed.data.dateOfJoining;
    if (parsed.data.department !== undefined) updates['department'] = parsed.data.department;
    if (parsed.data.designation !== undefined) updates['designation'] = parsed.data.designation;
    if (parsed.data.profilePhoto !== undefined) updates['profilePhoto'] = safeUrl(parsed.data.profilePhoto);
    if (parsed.data.status !== undefined) updates['status'] = parsed.data.status;
    if (parsed.data.emergencyContact !== undefined) updates['emergencyContact'] = parsed.data.emergencyContact;
    if (parsed.data.basicSalary !== undefined) updates['basicSalary'] = parsed.data.basicSalary;
    if (parsed.data.defaultAllowances !== undefined) updates['defaultAllowances'] = parsed.data.defaultAllowances;

    // Preserve existing Aadhaar/PAN when omitted, blank, or masked placeholder
    if (parsed.data.aadhaarNumber) {
      const cleanA = normalizeAadhaarInput(parsed.data.aadhaarNumber);
      if (cleanA && !isMaskedValue(cleanA)) updates['aadhaarNumber'] = cleanA;
    }
    if (parsed.data.panNumber) {
      const cleanP = parsed.data.panNumber.toUpperCase();
      if (cleanP && !isMaskedValue(cleanP)) updates['panNumber'] = cleanP;
    }

    // Preserve existing passwordHash when blank
    if (parsed.data.password && parsed.data.password.length >= 6) {
      updates['passwordHash'] = await bcrypt.hash(parsed.data.password, 12);
    }

    // Track PACS transfer history whenever pacsId changes
    let transferDetail = '';
    if (parsed.data.pacsId !== undefined) {
      const nextPacsId = parsed.data.pacsId ?? null;
      if (nextPacsId !== null && !pacsById.has(nextPacsId)) {
        res.status(400).json({ error: 'Selected PACS society does not exist.' });
        return;
      }
      if ((existing.pacsId ?? null) !== nextPacsId) {
        const fromPacs = existing.pacsId ? pacsById.get(existing.pacsId) : undefined;
        const toPacs = nextPacsId ? pacsById.get(nextPacsId) : undefined;
        const history = Array.isArray(existing.pacsHistoryJson) ? [...existing.pacsHistoryJson] : [];
        history.push({
          fromPacsId: existing.pacsId ?? null,
          fromPacsCode: fromPacs?.customerCode ?? '',
          fromPacsName: fromPacs?.name ?? '',
          toPacsId: nextPacsId,
          toPacsCode: toPacs?.customerCode ?? '',
          toPacsName: toPacs?.name ?? '',
          reason: parsed.data.transferReason || 'Updated via Employee Edit',
          transferredBy: req.auth!.name || req.auth!.email,
          transferredAt: new Date().toISOString(),
        });
        updates['pacsId'] = nextPacsId;
        updates['pacsHistoryJson'] = history;
        transferDetail = `Transferred ${existing.employeeCode} from ${fromPacs?.customerCode || 'Unassigned'} to ${toPacs?.customerCode || 'Unassigned'}`;
      }
    }

    if (parsed.data.roleSlug) {
      const [roleRow] = await db.select().from(roles).where(eq(roles.slug, parsed.data.roleSlug)).limit(1);
      if (roleRow) updates['roleId'] = roleRow.id;
    }

    const [updated] = await db
      .update(employees)
      .set(updates)
      .where(eq(employees.id, id))
      .returning();

    if (transferDetail) {
      await logAudit({
        actorType: req.auth!.userType,
        actorId: req.auth!.id,
        actorEmail: req.auth!.email,
        actorName: req.auth!.name,
        action: 'TRANSFER_EMPLOYEE_PACS',
        entityType: 'employees',
        entityId: id,
        details: `${transferDetail}${parsed.data.transferReason ? ` (${parsed.data.transferReason})` : ''}`,
        ipAddress: req.ip ?? '',
      });
    }

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'UPDATE_EMPLOYEE',
      entityType: 'employees',
      entityId: id,
      details: `Updated employee ${updated.employeeCode}`,
      ipAddress: req.ip ?? '',
    });

    res.json({ employee: normalizeEmployeeRow(updated, pacsById, false) });
  } catch (error: unknown) {
    if (isPgUniqueViolation(error)) {
      res.status(409).json({ error: 'Employee ID or Email Address already exists.' });
      return;
    }
    console.error('Update employee error:', error);
    res.status(500).json({ error: 'Failed to update employee.' });
  }
});

router.post('/employees/:id/transfer-pacs', requireAuth, requirePermission('employees', 'canEdit'), async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid employee ID.' });
      return;
    }
    const schema = z.object({
      toPacsId: z.coerce.number().int().positive().nullable(),
      reason: z.string().trim().max(300).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please select a valid target PACS society.' });
      return;
    }

    const [existing] = await db.select().from(employees).where(eq(employees.id, id)).limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Employee not found.' });
      return;
    }

    const { pacsById } = await getPacsLookupMap();
    const toPacsId = parsed.data.toPacsId ?? null;
    if (toPacsId !== null && !pacsById.has(toPacsId)) {
      res.status(400).json({ error: 'Target PACS society not found.' });
      return;
    }
    if ((existing.pacsId ?? null) === toPacsId) {
      res.status(400).json({ error: 'Employee is already assigned to this PACS society.' });
      return;
    }

    const fromPacs = existing.pacsId ? pacsById.get(existing.pacsId) : undefined;
    const toPacs = toPacsId ? pacsById.get(toPacsId) : undefined;
    const history = Array.isArray(existing.pacsHistoryJson) ? [...existing.pacsHistoryJson] : [];
    const record: PacsAssignmentRecord = {
      fromPacsId: existing.pacsId ?? null,
      fromPacsCode: fromPacs?.customerCode ?? '',
      fromPacsName: fromPacs?.name ?? '',
      toPacsId,
      toPacsCode: toPacs?.customerCode ?? '',
      toPacsName: toPacs?.name ?? '',
      reason: parsed.data.reason || 'Administrative PACS Transfer',
      transferredBy: req.auth!.name || req.auth!.email,
      transferredAt: new Date().toISOString(),
    };
    history.push(record);

    const [updated] = await db
      .update(employees)
      .set({
        pacsId: toPacsId,
        pacsHistoryJson: history,
        updatedAt: new Date(),
      })
      .where(eq(employees.id, id))
      .returning();

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'TRANSFER_EMPLOYEE_PACS',
      entityType: 'employees',
      entityId: id,
      details: `Transferred ${existing.employeeCode} from ${fromPacs?.customerCode || 'Unassigned'} to ${toPacs?.customerCode || 'Unassigned'}: ${record.reason}`,
      ipAddress: req.ip ?? '',
    });

    res.json({
      employee: normalizeEmployeeRow(updated, pacsById, false),
      transfer: record,
    });
  } catch (error) {
    console.error('Transfer employee PACS error:', error);
    res.status(500).json({ error: 'Failed to transfer employee to another PACS.' });
  }
});

router.post('/employees/:id/documents', requireAuth, requirePermission('employees', 'canEdit'), async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const schema = z.object({
      name: z.string().trim().min(1).max(160),
      type: z.string().trim().min(1).max(60),
      url: z.string().trim().min(1).max(1000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid document details.' });
      return;
    }
    const cleanUrl = safeUrl(parsed.data.url);
    if (!cleanUrl) {
      res.status(400).json({ error: 'Document URL must start with https:// or http://.' });
      return;
    }
    const [emp] = await db.select().from(employees).where(eq(employees.id, id)).limit(1);
    if (!emp) {
      res.status(404).json({ error: 'Employee not found.' });
      return;
    }
    const docs = Array.isArray(emp.documentsJson) ? [...emp.documentsJson] : [];
    docs.push({
      name: parsed.data.name,
      type: parsed.data.type,
      url: cleanUrl,
      uploadedAt: new Date().toISOString(),
    });
    const [updated] = await db
      .update(employees)
      .set({ documentsJson: docs, updatedAt: new Date() })
      .where(eq(employees.id, id))
      .returning();
    const { pacsById } = await getPacsLookupMap();
    res.json({ employee: normalizeEmployeeRow(updated, pacsById, false) });
  } catch (error) {
    console.error('Add document error:', error);
    res.status(500).json({ error: 'Failed to attach document.' });
  }
});

router.delete('/employees/:id', requireAuth, requirePermission('employees', 'canDelete'), async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid employee ID.' });
      return;
    }
    // Safe deactivation preserves historical calls, visits, attendance, and payroll!
    const [updated] = await db
      .update(employees)
      .set({ status: 'inactive', updatedAt: new Date() })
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
      action: 'DEACTIVATE_EMPLOYEE',
      entityType: 'employees',
      entityId: id,
      details: `Safely deactivated employee ${updated.employeeCode} (historical data preserved)`,
      ipAddress: req.ip ?? '',
    });

    const { pacsById } = await getPacsLookupMap();
    res.json({ ok: true, status: 'inactive', employee: normalizeEmployeeRow(updated, pacsById, false) });
  } catch (error) {
    console.error('Deactivate employee error:', error);
    res.status(500).json({ error: 'Failed to deactivate employee.' });
  }
});

// ==================== PACS MANAGEMENT (backed by `customers` table for zero duplication) ====================
const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const GST_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const TAN_REGEX = /^[A-Z]{4}[0-9]{5}[A-Z]$/;
const PIN_REGEX = /^[1-9][0-9]{5}$/;
const IFSC_REGEX = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const MOBILE_DIGITS_REGEX = /^[6-9][0-9]{9}$/;
const PACS_DOC_CATEGORIES = [
  'Registration Certificate',
  'PAN Card',
  'GST Certificate',
  'Audit Report',
  'Other PACS Documents',
] as const;
const PACS_DOC_DATA_REGEX = /^data:(application\/pdf|image\/(jpeg|jpg|png|webp));base64,[A-Za-z0-9+/=]+$/;
const MAX_PACS_DOC_LENGTH = 4_500_000; // ~3.3 MB binary file after base64 encoding

function optionalUpperTrim(v: unknown): string {
  return String(v ?? '').trim().toUpperCase();
}

function normalizePhoneCheck(v: string, label: string, required = false): string | null {
  const trimmed = v.trim();
  if (!trimmed) return required ? `${label} is required.` : null;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 10 && MOBILE_DIGITS_REGEX.test(digits)) return null;
  if (digits.length >= 10 && digits.length <= 15) return null;
  return `${label} must be a valid 10-digit mobile number.`;
}

function safeWebsiteUrl(v: string): string {
  const t = v.trim();
  if (!t) return '';
  const candidate = /^https?:\/\//i.test(t) ? t : `https://${t}`;
  try {
    const u = new URL(candidate);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.toString();
    return '';
  } catch {
    return '';
  }
}

const pacsBaseSchema = z.object({
  customerCode: z.string().trim().max(40).optional().default(''),
  name: z.string().trim().min(2, 'PACS Name must be at least 2 characters.').max(200),
  shortName: z.string().trim().max(80).optional().default(''),
  registrationNumber: z.string().trim().max(80).optional().default(''),
  registrationDate: z
    .string()
    .trim()
    .refine((v) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v), 'Registration Date must be in YYYY-MM-DD format.')
    .optional()
    .default(''),
  pacsType: z.string().trim().max(80).optional().default('Multipurpose PACS'),
  category: z.string().trim().max(60).optional().default('A-Class'),
  status: z.enum(['active', 'inactive', 'lead']).optional().default('active'),

  // Contact Details
  mobile: z.string().trim().min(7, 'Official Mobile Number is required.').max(25),
  altMobile: z.string().trim().max(25).optional().default(''),
  email: z
    .string()
    .trim()
    .refine((v) => !v || z.string().email().safeParse(v).success, 'Please enter a valid Official Email ID.')
    .optional()
    .default(''),
  website: z
    .string()
    .trim()
    .max(240)
    .refine((v) => !v || Boolean(safeWebsiteUrl(v)), 'Please enter a valid http/https website URL.')
    .optional()
    .default(''),

  // Address Details
  doorNumber: z.string().trim().max(60).optional().default(''),
  street: z.string().trim().max(180).optional().default(''),
  address: z.string().trim().max(500).optional().default(''),
  area: z.string().trim().max(120).optional().default(''),
  city: z.string().trim().max(120).optional().default(''), // Village / Town
  taluk: z.string().trim().max(120).optional().default(''),
  district: z.string().trim().max(120).optional().default(''),
  state: z.string().trim().max(120).optional().default(''),
  pinCode: z
    .string()
    .trim()
    .refine((v) => !v || PIN_REGEX.test(v), 'PIN Code must be a valid 6-digit Indian PIN Code.')
    .optional()
    .default(''),

  // Legal & Tax Details
  panNumber: z
    .preprocess(optionalUpperTrim, z.string().refine((v) => !v || PAN_REGEX.test(v), 'PAN Number must follow format ABCDE1234F.'))
    .optional()
    .default(''),
  gstNumber: z
    .preprocess(optionalUpperTrim, z.string().refine((v) => !v || GST_REGEX.test(v), 'GST Number must be a valid 15-character GSTIN.'))
    .optional()
    .default(''),
  tanNumber: z
    .preprocess(optionalUpperTrim, z.string().refine((v) => !v || TAN_REGEX.test(v), 'TAN Number must follow format ABCD12345E.'))
    .optional()
    .default(''),
  coopCertNumber: z.string().trim().max(100).optional().default(''),
  licenseDetails: z.string().trim().max(500).optional().default(''),

  // Management Details
  presidentName: z.string().trim().max(140).optional().default(''),
  secretaryName: z.string().trim().max(140).optional().default(''),
  ceoName: z.string().trim().max(140).optional().default(''),
  contactPersonName: z.string().trim().max(140).optional().default(''),
  contactPersonMobile: z.string().trim().max(25).optional().default(''),

  // Bank Details
  bankName: z.string().trim().max(160).optional().default(''),
  branchName: z.string().trim().max(160).optional().default(''),
  accountHolderName: z.string().trim().max(180).optional().default(''),
  accountNumber: z
    .string()
    .trim()
    .refine((v) => !v || /^[0-9]{6,22}$/.test(v), 'Account Number must contain 6 to 22 digits.')
    .optional()
    .default(''),
  ifscCode: z
    .preprocess(optionalUpperTrim, z.string().refine((v) => !v || IFSC_REGEX.test(v), 'IFSC Code must follow format SBIN0001234.'))
    .optional()
    .default(''),

  remarks: z.string().trim().max(1000).optional().default(''),
  assignedEmployeeId: z.coerce.number().int().positive().nullable().optional(),
  latitude: z.coerce.number().min(-90).max(90).nullable().optional(),
  longitude: z.coerce.number().min(-180).max(180).nullable().optional(),
});

const customerSchema = pacsBaseSchema.superRefine((data, ctx) => {
  const m1 = normalizePhoneCheck(data.mobile, 'Official Mobile Number', true);
  if (m1) ctx.addIssue({ code: z.ZodIssueCode.custom, message: m1, path: ['mobile'] });
  const m2 = normalizePhoneCheck(data.altMobile, 'Alternative Mobile Number', false);
  if (m2) ctx.addIssue({ code: z.ZodIssueCode.custom, message: m2, path: ['altMobile'] });
  const m3 = normalizePhoneCheck(data.contactPersonMobile, 'Contact Person Mobile Number', false);
  if (m3) ctx.addIssue({ code: z.ZodIssueCode.custom, message: m3, path: ['contactPersonMobile'] });
});

function buildFullAddress(data: {
  doorNumber?: string;
  street?: string;
  area?: string;
  city?: string;
  taluk?: string;
  district?: string;
  state?: string;
  pinCode?: string;
  address?: string;
}): string {
  const parts = [
    data.doorNumber,
    data.street,
    data.area,
    data.city,
    data.taluk ? (/taluk$/i.test(data.taluk.trim()) ? data.taluk.trim() : `${data.taluk.trim()} Taluk`) : '',
    data.district,
    data.state,
  ]
    .map((p) => String(p ?? '').trim())
    .filter(Boolean);
  const assembled = parts.join(', ');
  if (assembled) return data.pinCode ? `${assembled} - ${data.pinCode}` : assembled;
  return String(data.address ?? '').trim();
}

function formatCustomerCode(seq: number): string {
  return `PACS-${String(Math.max(1, seq)).padStart(4, '0')}`;
}

async function computeNextCustomerSequence(existingRows?: Array<{ id: number; customerCode: string | null }>): Promise<number> {
  const list =
    existingRows ??
    (await db.select({ id: customers.id, customerCode: customers.customerCode }).from(customers));
  let maxSeq = 0;
  for (const r of list) {
    if (r.id > maxSeq) maxSeq = r.id;
    const match = /^(?:PACS|CUS)-(\d+)$/i.exec(String(r.customerCode ?? '').trim());
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
  }
  return maxSeq + 1;
}

function normalizeCustomerRow<T extends Record<string, unknown>>(row: T) {
  const rawStatus = String(row['status'] ?? 'active').toLowerCase();
  const status: 'active' | 'inactive' | 'lead' =
    rawStatus === 'inactive' ? 'inactive' : rawStatus === 'lead' ? 'lead' : 'active';
  const docs = Array.isArray(row['documentsJson']) ? (row['documentsJson'] as PacsDocumentRecord[]) : [];
  return {
    ...row,
    customerCode: String(row['customerCode'] ?? ''),
    pacsId: String(row['customerCode'] ?? ''),
    name: String(row['name'] ?? ''),
    pacsName: String(row['name'] ?? ''),
    shortName: String(row['shortName'] ?? ''),
    registrationNumber: String(row['registrationNumber'] ?? ''),
    registrationDate: String(row['registrationDate'] ?? ''),
    pacsType: String(row['pacsType'] || 'Multipurpose PACS'),
    category: String(row['category'] || 'A-Class'),
    status,
    mobile: String(row['mobile'] ?? ''),
    altMobile: String(row['altMobile'] ?? ''),
    email: String(row['email'] ?? ''),
    website: String(row['website'] ?? ''),
    doorNumber: String(row['doorNumber'] ?? ''),
    street: String(row['street'] ?? ''),
    address: String(row['address'] ?? ''),
    area: String(row['area'] ?? ''),
    city: String(row['city'] ?? ''),
    taluk: String(row['taluk'] ?? ''),
    district: String(row['district'] ?? ''),
    state: String(row['state'] ?? ''),
    pinCode: String(row['pinCode'] ?? ''),
    panNumber: String(row['panNumber'] ?? ''),
    gstNumber: String(row['gstNumber'] ?? ''),
    tanNumber: String(row['tanNumber'] ?? ''),
    coopCertNumber: String(row['coopCertNumber'] ?? ''),
    licenseDetails: String(row['licenseDetails'] ?? ''),
    presidentName: String(row['presidentName'] ?? ''),
    secretaryName: String(row['secretaryName'] ?? ''),
    ceoName: String(row['ceoName'] ?? ''),
    contactPersonName: String(row['contactPersonName'] ?? ''),
    contactPersonMobile: String(row['contactPersonMobile'] ?? ''),
    bankName: String(row['bankName'] ?? ''),
    branchName: String(row['branchName'] ?? ''),
    accountHolderName: String(row['accountHolderName'] ?? ''),
    accountNumber: String(row['accountNumber'] ?? ''),
    ifscCode: String(row['ifscCode'] ?? ''),
    documentsJson: docs,
    remarks: String(row['remarks'] ?? ''),
  };
}

function mapSpreadsheetRow(raw: Record<string, unknown>) {
  const n: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    n[String(k).trim().toLowerCase().replace(/\s+/g, ' ')] = String(v ?? '').trim();
  }
  const rawStatus = (n['status'] || n['society status'] || 'active').toLowerCase();
  const status: 'active' | 'inactive' | 'lead' =
    rawStatus === 'inactive' ? 'inactive' : rawStatus === 'lead' ? 'lead' : 'active';
  return {
    customerCode: (
      n['pacs id'] || n['pacs code'] || n['customer code'] || n['customer id'] || n['code'] || ''
    ).toUpperCase(),
    name: n['pacs name'] || n['name'] || n['customer name'] || n['society name'] || '',
    shortName: n['short name'] || n['pacs short name'] || '',
    registrationNumber: n['registration number'] || n['reg no'] || n['pacs registration number'] || '',
    registrationDate: n['registration date'] || n['reg date'] || '',
    pacsType: n['pacs type'] || n['type'] || 'Multipurpose PACS',
    category: n['society category'] || n['category'] || n['customer category'] || 'A-Class',
    status,
    mobile: n['official mobile'] || n['official mobile number'] || n['mobile'] || n['mobile number'] || n['phone'] || '',
    altMobile: n['alternative mobile'] || n['alternative mobile number'] || n['alt mobile'] || n['alt phone'] || '',
    email: n['official email'] || n['official email id'] || n['email'] || '',
    website: n['website'] || '',
    doorNumber: n['door number'] || n['door no'] || '',
    street: n['street'] || '',
    address: n['address'] || n['full address'] || '',
    area: n['area'] || n['locality'] || '',
    city: n['village / town'] || n['village'] || n['town'] || n['city'] || '',
    taluk: n['taluk'] || n['tehsil'] || n['block'] || '',
    district: n['district'] || '',
    state: n['state'] || '',
    pinCode: n['pin'] || n['pin code'] || n['pincode'] || '',
    panNumber: (n['pan'] || n['pan number'] || '').toUpperCase(),
    gstNumber: (n['gst'] || n['gst number'] || n['gstin'] || '').toUpperCase(),
    tanNumber: (n['tan'] || n['tan number'] || '').toUpperCase(),
    coopCertNumber: n['coop reg certificate'] || n['cooperative registration certificate number'] || n['cert number'] || '',
    licenseDetails: n['license details'] || n['license'] || '',
    presidentName: n['president name'] || n['president'] || '',
    secretaryName: n['secretary name'] || n['secretary'] || '',
    ceoName: n['ceo name'] || n['ceo'] || '',
    contactPersonName: n['contact person name'] || n['contact person'] || '',
    contactPersonMobile: n['contact person mobile'] || n['contact person mobile number'] || '',
    bankName: n['bank name'] || '',
    branchName: n['branch name'] || n['branch'] || '',
    accountHolderName: n['account holder name'] || '',
    accountNumber: n['account number'] || n['a/c number'] || '',
    ifscCode: (n['ifsc'] || n['ifsc code'] || '').toUpperCase(),
    remarks: n['remarks'] || n['notes'] || '',
  };
}

router.get(['/pacs', '/customers'], requireAuth, async (req: AuthRequest, res) => {
  try {
    const scopedEmp = isScopedEmployee(req.auth);
    const hasPerm =
      req.auth!.roleSlug === 'super_admin' ||
      Boolean(req.auth!.permissions?.['customers']?.canView) ||
      scopedEmp;
    if (!hasPerm) {
      res.status(403).json({ error: 'Permission denied for customers (canView).' });
      return;
    }
    const rows = scopedEmp
      ? req.auth!.pacsId
        ? await db.select().from(customers).where(eq(customers.id, req.auth!.pacsId))
        : []
      : await db.select().from(customers).orderBy(desc(customers.id));
    const safeRows = rows.map((r) => normalizeCustomerRow(r));

    const counts = {
      total: safeRows.length,
      active: safeRows.filter((c) => c.status === 'active').length,
      lead: safeRows.filter((c) => c.status === 'lead').length,
      inactive: safeRows.filter((c) => c.status === 'inactive').length,
      withDocuments: safeRows.filter((c) => c.documentsJson.length > 0).length,
      withKyc: safeRows.filter((c) => Boolean(c.panNumber && c.bankName && c.accountNumber && c.ifscCode)).length,
    };

    const cities = Array.from(new Set(safeRows.map((c) => c.city.trim()).filter(Boolean))).sort((a, b) =>
      a.localeCompare(b),
    );
    const districts = Array.from(new Set(safeRows.map((c) => c.district.trim()).filter(Boolean))).sort((a, b) =>
      a.localeCompare(b),
    );
    const pacsTypes = Array.from(
      new Set([
        'Multipurpose PACS',
        'Credit PACS',
        'Agricultural Credit Society',
        'Service Co-operative',
        'LAMPS',
        'FSS',
        ...safeRows.map((c) => c.pacsType.trim()).filter(Boolean),
      ]),
    ).sort((a, b) => a.localeCompare(b));
    const categories = Array.from(
      new Set(['A-Class', 'B-Class', 'C-Class', 'D-Class', 'Regular', 'Model PACS', ...safeRows.map((c) => c.category.trim()).filter(Boolean)]),
    ).sort((a, b) => a.localeCompare(b));

    const nextSeq = await computeNextCustomerSequence(safeRows);
    const nextCode = formatCustomerCode(nextSeq);

    const search = String(req.query.search ?? '').toLowerCase().trim();
    const status = String(req.query.status ?? '').toLowerCase().trim();
    const city = String(req.query.city ?? '').toLowerCase().trim();
    const district = String(req.query.district ?? '').toLowerCase().trim();
    const pacsType = String(req.query.pacsType ?? '').toLowerCase().trim();
    const category = String(req.query.category ?? '').toLowerCase().trim();

    const filtered = safeRows.filter((c) => {
      if (status && c.status !== status) return false;
      if (city && c.city.trim().toLowerCase() !== city) return false;
      if (district && c.district.trim().toLowerCase() !== district) return false;
      if (pacsType && c.pacsType.trim().toLowerCase() !== pacsType) return false;
      if (category && c.category.trim().toLowerCase() !== category) return false;
      if (
        search &&
        !`${c.id} ${c.name} ${c.shortName} ${c.customerCode} ${c.registrationNumber} ${c.mobile} ${c.altMobile} ${c.email} ${c.doorNumber} ${c.street} ${c.address} ${c.area} ${c.city} ${c.taluk} ${c.district} ${c.state} ${c.pinCode} ${c.panNumber} ${c.gstNumber} ${c.presidentName} ${c.secretaryName} ${c.ceoName} ${c.contactPersonName} ${c.pacsType} ${c.category} ${c.remarks}`
          .toLowerCase()
          .includes(search)
      ) {
        return false;
      }
      return true;
    });

    res.json({
      pacs: filtered,
      customers: filtered, // backward-compatible alias
      total: filtered.length,
      counts,
      cities,
      districts,
      pacsTypes,
      categories,
      nextCode,
    });
  } catch (error) {
    console.error('List PACS error:', error);
    res.status(500).json({ error: 'Failed to load PACS records from database.' });
  }
});

router.get(['/pacs/export', '/customers/export'], requireAuth, requirePermission('customers', 'canExport'), async (req, res) => {
  try {
    const format = String(req.query.format ?? 'csv').toLowerCase();
    const rows = await db.select().from(customers).orderBy(desc(customers.id));
    const colDefs = [
      { header: 'PACS ID', key: 'customerCode', width: 14 },
      { header: 'PACS Name', key: 'name', width: 28 },
      { header: 'Short Name', key: 'shortName', width: 16 },
      { header: 'Registration Number', key: 'registrationNumber', width: 20 },
      { header: 'Registration Date', key: 'registrationDate', width: 16 },
      { header: 'PACS Type', key: 'pacsType', width: 20 },
      { header: 'Society Category', key: 'category', width: 16 },
      { header: 'Status', key: 'status', width: 12 },
      { header: 'Official Mobile', key: 'mobile', width: 16 },
      { header: 'Alt Mobile', key: 'altMobile', width: 16 },
      { header: 'Official Email', key: 'email', width: 24 },
      { header: 'Website', key: 'website', width: 24 },
      { header: 'Door Number', key: 'doorNumber', width: 12 },
      { header: 'Street', key: 'street', width: 20 },
      { header: 'Village / Town', key: 'city', width: 18 },
      { header: 'Taluk', key: 'taluk', width: 16 },
      { header: 'District', key: 'district', width: 16 },
      { header: 'State', key: 'state', width: 16 },
      { header: 'PIN Code', key: 'pinCode', width: 10 },
      { header: 'PAN Number', key: 'panNumber', width: 14 },
      { header: 'GST Number', key: 'gstNumber', width: 18 },
      { header: 'TAN Number', key: 'tanNumber', width: 14 },
      { header: 'Coop Cert Number', key: 'coopCertNumber', width: 20 },
      { header: 'License Details', key: 'licenseDetails', width: 24 },
      { header: 'President Name', key: 'presidentName', width: 20 },
      { header: 'Secretary Name', key: 'secretaryName', width: 20 },
      { header: 'CEO Name', key: 'ceoName', width: 20 },
      { header: 'Contact Person Name', key: 'contactPersonName', width: 20 },
      { header: 'Contact Person Mobile', key: 'contactPersonMobile', width: 18 },
      { header: 'Bank Name', key: 'bankName', width: 22 },
      { header: 'Branch Name', key: 'branchName', width: 18 },
      { header: 'Account Holder Name', key: 'accountHolderName', width: 24 },
      { header: 'Account Number', key: 'accountNumber', width: 20 },
      { header: 'IFSC Code', key: 'ifscCode', width: 14 },
      { header: 'Remarks', key: 'remarks', width: 28 },
    ];

    if (format === 'xlsx') {
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'CallTracker PACS Enterprise';
      workbook.created = new Date();
      const sheet = workbook.addWorksheet('PACS Directory');
      sheet.columns = colDefs;
      sheet.getRow(1).font = { bold: true };
      for (const r of rows) {
        const obj: Record<string, string> = {};
        for (const col of colDefs) {
          obj[col.key] = String((r as Record<string, unknown>)[col.key] ?? '');
        }
        sheet.addRow(obj);
      }
      const buffer = await workbook.xlsx.writeBuffer();
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="pacs-directory.xlsx"');
      res.send(Buffer.from(buffer));
      return;
    }

    const csvLines = [
      colDefs.map((c) => neutralizeCsvCell(c.header)).join(','),
      ...rows.map((r) =>
        colDefs
          .map((c) => neutralizeCsvCell((r as Record<string, unknown>)[c.key] ?? ''))
          .join(','),
      ),
    ];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="pacs-directory.csv"');
    res.send(csvLines.join('\r\n'));
  } catch (error) {
    console.error('Export PACS error:', error);
    res.status(500).json({ error: 'Failed to export PACS records.' });
  }
});

router.get(['/pacs/:id/history', '/customers/:id/history'], requireAuth, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid PACS ID.' });
      return;
    }
    const scopedEmp = isScopedEmployee(req.auth);
    const hasPerm =
      req.auth!.roleSlug === 'super_admin' ||
      Boolean(req.auth!.permissions?.['customers']?.canView) ||
      scopedEmp;
    if (!hasPerm) {
      res.status(403).json({ error: 'Permission denied for customers (canView).' });
      return;
    }
    if (scopedEmp && req.auth!.pacsId !== id) {
      res.status(403).json({ error: 'You can only view history for your assigned PACS society.' });
      return;
    }
    const [custCalls, custVisits, custFollowups, linkedEmps, linkedAtt, allEmps] = await Promise.all([
      db.select().from(calls).where(eq(calls.customerId, id)).orderBy(desc(calls.createdAt)),
      db.select().from(customerVisits).where(eq(customerVisits.customerId, id)).orderBy(desc(customerVisits.createdAt)),
      db.select().from(followups).where(eq(followups.customerId, id)).orderBy(desc(followups.followupDate)),
      db
        .select({
          id: employees.id,
          employeeCode: employees.employeeCode,
          name: employees.name,
          mobile: employees.mobile,
          email: employees.email,
          department: employees.department,
          designation: employees.designation,
          status: employees.status,
        })
        .from(employees)
        .where(
          scopedEmp
            ? and(eq(employees.pacsId, id), eq(employees.id, req.auth!.id))
            : eq(employees.pacsId, id),
        )
        .orderBy(desc(employees.id)),
      db.select().from(attendance).where(eq(attendance.pacsId, id)).orderBy(desc(attendance.attendanceDate)),
      db.select({ id: employees.id, name: employees.name, employeeCode: employees.employeeCode }).from(employees),
    ]);
    const empMap = new Map(allEmps.map((e) => [e.id, e.name]));
    res.json({
      calls: custCalls.map((c) => ({ ...c, employeeName: c.employeeId ? empMap.get(c.employeeId) ?? '' : '' })),
      visits: custVisits.map((v) => ({ ...v, employeeName: v.employeeId ? empMap.get(v.employeeId) ?? '' : '' })),
      followups: custFollowups.map((f) => ({ ...f, employeeName: f.employeeId ? empMap.get(f.employeeId) ?? '' : '' })),
      employees: linkedEmps,
      attendance: linkedAtt.map((a) => ({ ...a, employeeName: empMap.get(a.employeeId) ?? '' })),
    });
  } catch (error) {
    console.error('PACS history error:', error);
    res.status(500).json({ error: 'Failed to fetch PACS history.' });
  }
});

router.get(['/pacs/:id', '/customers/:id'], requireAuth, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid PACS ID.' });
      return;
    }
    const scopedEmp = isScopedEmployee(req.auth);
    const hasPerm =
      req.auth!.roleSlug === 'super_admin' ||
      Boolean(req.auth!.permissions?.['customers']?.canView) ||
      scopedEmp;
    if (!hasPerm) {
      res.status(403).json({ error: 'Permission denied for customers (canView).' });
      return;
    }
    if (scopedEmp && req.auth!.pacsId !== id) {
      res.status(403).json({ error: 'You can only view your assigned PACS society.' });
      return;
    }
    const [row] = await db.select().from(customers).where(eq(customers.id, id));
    if (!row) {
      res.status(404).json({ error: 'PACS society not found.' });
      return;
    }
    const normalized = normalizeCustomerRow(row);
    res.json({ pacs: normalized, customer: normalized });
  } catch (error) {
    console.error('Get PACS detail error:', error);
    res.status(500).json({ error: 'Failed to fetch PACS details.' });
  }
});

router.post(['/pacs', '/customers'], requireAuth, requirePermission('customers', 'canCreate'), async (req: AuthRequest, res) => {
  try {
    const parsed = customerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid PACS data.' });
      return;
    }

    const code = parsed.data.customerCode
      ? parsed.data.customerCode.toUpperCase()
      : formatCustomerCode(await computeNextCustomerSequence());
    const assembledAddress = buildFullAddress(parsed.data);
    const cleanedWebsite = parsed.data.website ? safeWebsiteUrl(parsed.data.website) : '';

    const [created] = await db
      .insert(customers)
      .values({
        ...parsed.data,
        customerCode: code,
        address: assembledAddress,
        website: cleanedWebsite,
        assignedEmployeeId: parsed.data.assignedEmployeeId ?? null,
        latitude: parsed.data.latitude ?? null,
        longitude: parsed.data.longitude ?? null,
      })
      .returning();

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'CREATE_PACS',
      entityType: 'pacs',
      entityId: created.id,
      details: `Added PACS ${created.customerCode} (${created.name})`,
      ipAddress: req.ip ?? '',
    });

    const normalized = normalizeCustomerRow(created);
    res.status(201).json({ pacs: normalized, customer: normalized });
  } catch (error: unknown) {
    if (isPgUniqueViolation(error)) {
      res.status(409).json({ error: 'PACS ID already exists. Leave blank to auto-generate.' });
      return;
    }
    console.error('Create PACS error:', error);
    res.status(500).json({ error: 'Failed to create PACS record.' });
  }
});

router.put(['/pacs/:id', '/customers/:id'], requireAuth, requirePermission('customers', 'canEdit'), async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid PACS ID.' });
      return;
    }
    const [existing] = await db.select().from(customers).where(eq(customers.id, id));
    if (!existing) {
      res.status(404).json({ error: 'PACS record not found.' });
      return;
    }

    const parsed = pacsBaseSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid PACS update.' });
      return;
    }

    if (parsed.data.mobile !== undefined) {
      const m1 = normalizePhoneCheck(parsed.data.mobile, 'Official Mobile Number', true);
      if (m1) { res.status(400).json({ error: m1 }); return; }
    }
    if (parsed.data.altMobile !== undefined) {
      const m2 = normalizePhoneCheck(parsed.data.altMobile, 'Alternative Mobile Number', false);
      if (m2) { res.status(400).json({ error: m2 }); return; }
    }
    if (parsed.data.contactPersonMobile !== undefined) {
      const m3 = normalizePhoneCheck(parsed.data.contactPersonMobile, 'Contact Person Mobile Number', false);
      if (m3) { res.status(400).json({ error: m3 }); return; }
    }

    const updates: Record<string, unknown> = { ...parsed.data, updatedAt: new Date() };
    if (parsed.data.customerCode !== undefined) {
      const trimmed = parsed.data.customerCode.trim();
      if (trimmed) updates['customerCode'] = trimmed.toUpperCase();
      else delete updates['customerCode'];
    }
    if (parsed.data.website !== undefined) {
      updates['website'] = parsed.data.website ? safeWebsiteUrl(parsed.data.website) : '';
    }
    updates['address'] = buildFullAddress({
      doorNumber: (parsed.data.doorNumber ?? existing.doorNumber) ?? '',
      street: (parsed.data.street ?? existing.street) ?? '',
      area: (parsed.data.area ?? existing.area) ?? '',
      city: (parsed.data.city ?? existing.city) ?? '',
      taluk: (parsed.data.taluk ?? existing.taluk) ?? '',
      district: (parsed.data.district ?? existing.district) ?? '',
      state: (parsed.data.state ?? existing.state) ?? '',
      pinCode: (parsed.data.pinCode ?? existing.pinCode) ?? '',
      address: (parsed.data.address ?? existing.address) ?? '',
    });

    const [updated] = await db
      .update(customers)
      .set(updates)
      .where(eq(customers.id, id))
      .returning();

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'UPDATE_PACS',
      entityType: 'pacs',
      entityId: id,
      details: `Updated PACS ${updated.customerCode} (${updated.name})`,
      ipAddress: req.ip ?? '',
    });

    const normalized = normalizeCustomerRow(updated);
    res.json({ pacs: normalized, customer: normalized });
  } catch (error: unknown) {
    if (isPgUniqueViolation(error)) {
      res.status(409).json({ error: 'PACS ID already exists.' });
      return;
    }
    console.error('Update PACS error:', error);
    res.status(500).json({ error: 'Failed to update PACS record.' });
  }
});

// PACS Documents Upload & Delete
router.post(['/pacs/:id/documents', '/customers/:id/documents'], requireAuth, requirePermission('customers', 'canEdit'), async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid PACS ID.' });
      return;
    }
    const [existing] = await db.select().from(customers).where(eq(customers.id, id));
    if (!existing) {
      res.status(404).json({ error: 'PACS record not found.' });
      return;
    }

    const docSchema = z.object({
      category: z.enum(PACS_DOC_CATEGORIES),
      name: z.string().trim().min(1, 'Document name is required.').max(180),
      mimeType: z.string().trim().max(100).optional().default(''),
      sizeBytes: z.coerce.number().int().min(0).max(3_500_000).optional().default(0),
      url: z.string().trim().min(5, 'Document file or URL is required.').max(MAX_PACS_DOC_LENGTH),
    });

    const parsed = docSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid document payload.' });
      return;
    }

    const rawUrl = parsed.data.url.trim();
    let finalUrl = '';
    let mimeType = parsed.data.mimeType;

    if (rawUrl.startsWith('data:')) {
      const m = PACS_DOC_DATA_REGEX.exec(rawUrl);
      if (!m) {
        res.status(400).json({ error: 'Only PDF, JPEG, PNG, and WebP files are allowed for PACS documents.' });
        return;
      }
      finalUrl = rawUrl;
      mimeType = m[1];
    } else if (/^https:\/\//i.test(rawUrl)) {
      finalUrl = safeUrl(rawUrl);
      if (!finalUrl) {
        res.status(400).json({ error: 'Invalid document URL. Use https:// links only.' });
        return;
      }
      mimeType = mimeType || 'application/octet-stream';
    } else {
      res.status(400).json({ error: 'Document must be a PDF/image upload (max 3MB) or an https:// link.' });
      return;
    }

    const currentDocs = Array.isArray(existing.documentsJson) ? [...existing.documentsJson] : [];
    if (currentDocs.length >= 25) {
      res.status(400).json({ error: 'Maximum 25 documents allowed per PACS society.' });
      return;
    }

    const newDoc: PacsDocumentRecord = {
      id: crypto.randomUUID(),
      category: parsed.data.category,
      name: parsed.data.name,
      mimeType,
      sizeBytes: parsed.data.sizeBytes,
      url: finalUrl,
      uploadedBy: req.auth!.name,
      uploadedAt: new Date().toISOString(),
    };

    currentDocs.unshift(newDoc);
    const [updated] = await db
      .update(customers)
      .set({ documentsJson: currentDocs, updatedAt: new Date() })
      .where(eq(customers.id, id))
      .returning();

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'UPLOAD_PACS_DOCUMENT',
      entityType: 'pacs',
      entityId: id,
      details: `Uploaded ${newDoc.category} (${newDoc.name}) for PACS ${existing.customerCode}`,
      ipAddress: req.ip ?? '',
    });

    res.status(201).json({ document: newDoc, documents: currentDocs, pacs: normalizeCustomerRow(updated) });
  } catch (error) {
    console.error('Upload PACS document error:', error);
    res.status(500).json({ error: 'Failed to upload PACS document.' });
  }
});

router.delete(['/pacs/:id/documents/:docId', '/customers/:id/documents/:docId'], requireAuth, requirePermission('customers', 'canEdit'), async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    const docId = String(req.params.docId ?? '').trim();
    if (!Number.isInteger(id) || id <= 0 || !docId) {
      res.status(400).json({ error: 'Invalid PACS or document ID.' });
      return;
    }
    const [existing] = await db.select().from(customers).where(eq(customers.id, id));
    if (!existing) {
      res.status(404).json({ error: 'PACS record not found.' });
      return;
    }

    const currentDocs = Array.isArray(existing.documentsJson) ? existing.documentsJson : [];
    const target = currentDocs.find((d) => d.id === docId);
    if (!target) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    const nextDocs = currentDocs.filter((d) => d.id !== docId);
    const [updated] = await db
      .update(customers)
      .set({ documentsJson: nextDocs, updatedAt: new Date() })
      .where(eq(customers.id, id))
      .returning();

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'DELETE_PACS_DOCUMENT',
      entityType: 'pacs',
      entityId: id,
      details: `Deleted ${target.category} (${target.name}) from PACS ${existing.customerCode}`,
      ipAddress: req.ip ?? '',
    });

    res.json({ ok: true, documents: nextDocs, pacs: normalizeCustomerRow(updated) });
  } catch (error) {
    console.error('Delete PACS document error:', error);
    res.status(500).json({ error: 'Failed to delete PACS document.' });
  }
});

router.delete(['/pacs/:id', '/customers/:id'], requireAuth, requirePermission('customers', 'canDelete'), async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid PACS ID.' });
      return;
    }

    // Safe deactivation preserves historical calls, follow-ups, visits, employees, and attendance links
    const [updated] = await db
      .update(customers)
      .set({ status: 'inactive', updatedAt: new Date() })
      .where(eq(customers.id, id))
      .returning();

    if (!updated) {
      res.status(404).json({ error: 'PACS record not found.' });
      return;
    }

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'DEACTIVATE_PACS',
      entityType: 'pacs',
      entityId: id,
      details: `Safely deactivated PACS ${updated.customerCode} (${updated.name})`,
      ipAddress: req.ip ?? '',
    });

    const normalized = normalizeCustomerRow(updated);
    res.json({ ok: true, status: 'inactive', pacs: normalized, customer: normalized });
  } catch (error) {
    console.error('Deactivate PACS error:', error);
    res.status(500).json({ error: 'Failed to deactivate PACS record.' });
  }
});

async function importCustomerBatch(
  rowsToImport: Array<z.infer<typeof customerSchema>>,
  auth: NonNullable<AuthRequest['auth']>,
  ipAddress: string,
) {
  let seq = await computeNextCustomerSequence();
  let imported = 0;
  let skipped = 0;

  for (const row of rowsToImport) {
    const code = row.customerCode ? row.customerCode.toUpperCase() : formatCustomerCode(seq++);
    const inserted = await db
      .insert(customers)
      .values({
        ...row,
        customerCode: code,
        address: buildFullAddress(row),
        website: row.website ? safeWebsiteUrl(row.website) : '',
        assignedEmployeeId: row.assignedEmployeeId ?? null,
        latitude: row.latitude ?? null,
        longitude: row.longitude ?? null,
      })
      .onConflictDoNothing({ target: customers.customerCode })
      .returning({ id: customers.id });

    if (inserted.length > 0) imported++;
    else skipped++;
  }

  await logAudit({
    actorType: auth.userType,
    actorId: auth.id,
    actorEmail: auth.email,
    actorName: auth.name,
    action: 'IMPORT_PACS',
    entityType: 'pacs',
    details: `Imported ${imported} PACS record(s), skipped ${skipped} duplicate(s)`,
    ipAddress,
  });

  return { imported, skipped };
}

router.post(['/pacs/import', '/customers/import'], requireAuth, requirePermission('customers', 'canCreate'), async (req: AuthRequest, res) => {
  try {
    const itemsSchema = z.object({
      rows: z.array(customerSchema).min(1).max(1000),
    });
    const parsed = itemsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid import payload. Ensure columns include PACS Name and Official Mobile.' });
      return;
    }

    const result = await importCustomerBatch(parsed.data.rows, req.auth!, req.ip ?? '');
    res.json({ ok: true, ...result });
  } catch (error) {
    console.error('Import PACS error:', error);
    res.status(500).json({ error: 'Failed to import PACS records.' });
  }
});

router.post(['/pacs/import-xlsx', '/customers/import-xlsx'], requireAuth, requirePermission('customers', 'canCreate'), async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      fileBase64: z.string().min(10).max(8_000_000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid Excel file payload.' });
      return;
    }

    const buf = Buffer.from(parsed.data.fileBase64, 'base64');
    const workbook = new ExcelJS.Workbook();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await workbook.xlsx.load(buf as any);
    const worksheet = workbook.worksheets[0];
    if (!worksheet || worksheet.rowCount < 2) {
      res.status(400).json({ error: 'Excel workbook is empty or missing data rows.' });
      return;
    }

    const headers: string[] = [];
    worksheet.getRow(1).eachCell({ includeEmpty: true }, (cell, colNumber) => {
      headers[colNumber] = String(cell.text ?? cell.value ?? '').trim();
    });

    const mappedRows: Array<z.infer<typeof customerSchema>> = [];
    for (let rIdx = 2; rIdx <= Math.min(worksheet.rowCount, 1001); rIdx++) {
      const row = worksheet.getRow(rIdx);
      const rawObj: Record<string, unknown> = {};
      let hasAny = false;
      headers.forEach((h, colNumber) => {
        if (!h) return;
        const val = row.getCell(colNumber).text ?? row.getCell(colNumber).value ?? '';
        const strVal = String(val).trim();
        if (strVal) hasAny = true;
        rawObj[h] = strVal;
      });
      if (!hasAny) continue;
      const mapped = mapSpreadsheetRow(rawObj);
      const checked = customerSchema.safeParse(mapped);
      if (checked.success) mappedRows.push(checked.data);
    }

    if (mappedRows.length === 0) {
      res.status(400).json({ error: 'No valid PACS rows found. Ensure "PACS Name" and "Official Mobile" columns exist.' });
      return;
    }

    const result = await importCustomerBatch(mappedRows, req.auth!, req.ip ?? '');
    res.json({ ok: true, ...result });
  } catch (error) {
    console.error('Import XLSX PACS error:', error);
    res.status(400).json({ error: 'Failed to parse Excel (.xlsx) file. Please upload a valid .xlsx workbook.' });
  }
});

// ==================== CALL LOG REASON MASTER & PACS VISIT CALL LOGS ====================
const CALL_ATTACHMENT_DATA_REGEX = /^data:(application\/pdf|image\/(jpeg|jpg|png|webp));base64,[A-Za-z0-9+/=]+$/;
const MAX_CALL_ATTACHMENT_LENGTH = 4_500_000;

function formatCallCode(id: number, stored?: string | null): string {
  if (stored && stored.trim()) return stored.trim();
  return `CL-${String(Math.max(1, id)).padStart(4, '0')}`;
}

function isCallOpenStatus(status: string | null | undefined): boolean {
  const s = String(status ?? '').toLowerCase();
  return s === 'open' || s === 'pending' || s === 'follow-up required';
}

function isCallClosedStatus(status: string | null | undefined): boolean {
  const s = String(status ?? '').toLowerCase();
  return s === 'closed' || s === 'completed';
}

function formatDurationMinutes(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || Number.isNaN(minutes)) return '—';
  const m = Math.max(0, Math.round(minutes));
  const hrs = Math.floor(m / 60);
  const rem = m % 60;
  if (hrs === 0) return `${rem}m`;
  if (rem === 0) return `${hrs}h`;
  return `${hrs}h ${rem}m`;
}

function nowIstParts(date = new Date()): { dateStr: string; timeStr: string } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) map[p.type] = p.value;
  return {
    dateStr: `${map.year}-${map.month}-${map.day}`,
    timeStr: `${map.hour === '24' ? '00' : map.hour}:${map.minute}`,
  };
}

function validateCallAttachment(raw: string | undefined): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return { ok: true, value: '' };
  if (trimmed.length > MAX_CALL_ATTACHMENT_LENGTH) {
    return { ok: false, error: 'Attachment file exceeds the maximum allowed size (~3 MB).' };
  }
  if (trimmed.startsWith('data:')) {
    if (!CALL_ATTACHMENT_DATA_REGEX.test(trimmed)) {
      return { ok: false, error: 'Only PDF, JPEG, PNG, and WebP attachments are allowed.' };
    }
    return { ok: true, value: trimmed };
  }
  if (/^https:\/\//i.test(trimmed) || /^http:\/\//i.test(trimmed)) {
    const cleaned = safeUrl(trimmed);
    if (!cleaned) return { ok: false, error: 'Invalid attachment URL.' };
    return { ok: true, value: cleaned };
  }
  return { ok: false, error: 'Attachment must be a PDF/image upload or an https:// link.' };
}

function isAdminRole(auth: AuthRequest['auth']): boolean {
  return Boolean(auth && ['super_admin', 'admin'].includes(auth.roleSlug));
}

// --- Reason Master ---
const reasonSchema = z.object({
  reasonName: z.string().trim().min(2, 'Reason name must be at least 2 characters.').max(140),
  description: z.string().trim().max(400).optional().default(''),
  status: z.enum(['active', 'inactive']).optional().default('active'),
});

router.get('/call-reasons', requireAuth, async (req, res) => {
  try {
    const activeOnly = String(req.query.activeOnly ?? '') === '1' || String(req.query.activeOnly ?? '') === 'true';
    const rows = activeOnly
      ? await db.select().from(callLogReasons).where(eq(callLogReasons.status, 'active')).orderBy(callLogReasons.reasonName)
      : await db.select().from(callLogReasons).orderBy(desc(callLogReasons.id));
    res.json({ reasons: rows, total: rows.length });
  } catch (error) {
    console.error('List call reasons error:', error);
    res.status(500).json({ error: 'Failed to load Call Log Reasons.' });
  }
});

router.post('/call-reasons', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (!isAdminRole(req.auth)) {
      res.status(403).json({ error: 'Only Administrators can manage Call Log Reasons.' });
      return;
    }
    const parsed = reasonSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid reason data.' });
      return;
    }
    const [created] = await db
      .insert(callLogReasons)
      .values({
        reasonName: parsed.data.reasonName,
        description: parsed.data.description,
        status: parsed.data.status,
        createdBy: req.auth!.name || req.auth!.email,
      })
      .returning();

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'CREATE_CALL_REASON',
      entityType: 'call_log_reasons',
      entityId: created.id,
      details: `Added Call Log Reason "${created.reasonName}"`,
      ipAddress: req.ip ?? '',
    });

    res.status(201).json({ reason: created });
  } catch (error: unknown) {
    if (isPgUniqueViolation(error)) {
      res.status(409).json({ error: 'A Call Log Reason with this name already exists.' });
      return;
    }
    console.error('Create call reason error:', error);
    res.status(500).json({ error: 'Failed to create Call Log Reason.' });
  }
});

router.put('/call-reasons/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (!isAdminRole(req.auth)) {
      res.status(403).json({ error: 'Only Administrators can manage Call Log Reasons.' });
      return;
    }
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid reason ID.' });
      return;
    }
    const parsed = reasonSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid reason update.' });
      return;
    }
    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (parsed.data.reasonName !== undefined) updates['reasonName'] = parsed.data.reasonName;
    if (parsed.data.description !== undefined) updates['description'] = parsed.data.description;
    if (parsed.data.status !== undefined) updates['status'] = parsed.data.status;

    const [updated] = await db
      .update(callLogReasons)
      .set(updates)
      .where(eq(callLogReasons.id, id))
      .returning();

    if (!updated) {
      res.status(404).json({ error: 'Call Log Reason not found.' });
      return;
    }

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'UPDATE_CALL_REASON',
      entityType: 'call_log_reasons',
      entityId: id,
      details: `Updated Call Log Reason "${updated.reasonName}" (${updated.status})`,
      ipAddress: req.ip ?? '',
    });

    res.json({ reason: updated });
  } catch (error: unknown) {
    if (isPgUniqueViolation(error)) {
      res.status(409).json({ error: 'A Call Log Reason with this name already exists.' });
      return;
    }
    console.error('Update call reason error:', error);
    res.status(500).json({ error: 'Failed to update Call Log Reason.' });
  }
});

router.delete('/call-reasons/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (!isAdminRole(req.auth)) {
      res.status(403).json({ error: 'Only Administrators can deactivate Call Log Reasons.' });
      return;
    }
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid reason ID.' });
      return;
    }
    const [updated] = await db
      .update(callLogReasons)
      .set({ status: 'inactive', updatedAt: new Date() })
      .where(eq(callLogReasons.id, id))
      .returning();
    if (!updated) {
      res.status(404).json({ error: 'Call Log Reason not found.' });
      return;
    }
    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'DEACTIVATE_CALL_REASON',
      entityType: 'call_log_reasons',
      entityId: id,
      details: `Deactivated Call Log Reason "${updated.reasonName}"`,
      ipAddress: req.ip ?? '',
    });
    res.json({ ok: true, reason: updated });
  } catch (error) {
    console.error('Deactivate call reason error:', error);
    res.status(500).json({ error: 'Failed to deactivate Call Log Reason.' });
  }
});

// --- Call Log Helpers ---
function summarizeCallBucket(list: Array<{ status: string; visitDurationMinutes?: number | null }>) {
  const closed = list.filter((c) => isCallClosedStatus(c.status));
  const open = list.filter((c) => isCallOpenStatus(c.status));
  const durations = closed
    .map((c) => c.visitDurationMinutes)
    .filter((d): d is number => typeof d === 'number' && !Number.isNaN(d));
  const avgDurationMinutes = durations.length
    ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
    : 0;
  return {
    total: list.length,
    open: open.length,
    closed: closed.length,
    completed: closed.length,
    pending: open.length,
    interested: list.filter((c) => c.status === 'Interested').length,
    notInterested: list.filter((c) => c.status === 'Not Interested').length,
    followupRequired: list.filter((c) => c.status === 'Follow-up Required').length,
    avgDurationMinutes,
  };
}

function enrichCallRow(
  c: typeof calls.$inferSelect,
  empById: Record<number, { name: string; code: string }>,
  pacsById: Record<number, { code: string; name: string; district: string; latitude: number | null; longitude: number | null }>,
  reasonById: Record<number, string>,
) {
  const linkedPacs = c.customerId ? pacsById[c.customerId] : undefined;
  const linkedEmp = c.employeeId ? empById[c.employeeId] : undefined;
  const isOpen = isCallOpenStatus(c.status);
  const isClosed = isCallClosedStatus(c.status);
  const reasonLabel = c.reasonName || (c.reasonId ? reasonById[c.reasonId] ?? '' : '') || c.callPurpose || '';

  return {
    ...c,
    callCode: formatCallCode(c.id, c.callLogCode),
    pacsCode: linkedPacs?.code ?? '',
    pacsName: linkedPacs?.name ?? String(c.customerName ?? ''),
    pacsDistrict: linkedPacs?.district ?? '',
    pacsLatitude: linkedPacs?.latitude ?? null,
    pacsLongitude: linkedPacs?.longitude ?? null,
    customerName: String(c.customerName ?? ''),
    customerMobile: String(c.customerMobile ?? ''),
    employeeCode: linkedEmp?.code ?? '',
    employeeName: linkedEmp?.name ?? 'Unassigned',
    reasonName: reasonLabel,
    checkInTime: c.callTime,
    checkOutTime: c.checkOutTime ?? '',
    visitDurationLabel: formatDurationMinutes(c.visitDurationMinutes),
    solution: String(c.solution ?? ''),
    closingRemarks: String(c.closingRemarks ?? ''),
    startAttachmentUrl: String(c.startAttachmentUrl ?? ''),
    closeAttachmentUrl: String(c.closeAttachmentUrl ?? ''),
    historyJson: Array.isArray(c.historyJson) ? c.historyJson : [],
    remarks: String(c.remarks ?? ''),
    callPurpose: String(c.callPurpose ?? ''),
    description: String(c.description ?? ''),
    nextFollowupDate: String(c.nextFollowupDate ?? ''),
    nextFollowupTime: String(c.nextFollowupTime ?? ''),
    isOpen,
    isClosed,
  };
}

async function loadCallEnrichmentMaps() {
  const [allEmps, allPacs, allReasons] = await Promise.all([
    db.select({ id: employees.id, name: employees.name, employeeCode: employees.employeeCode }).from(employees),
    db
      .select({
        id: customers.id,
        customerCode: customers.customerCode,
        name: customers.name,
        district: customers.district,
        latitude: customers.latitude,
        longitude: customers.longitude,
      })
      .from(customers),
    db.select({ id: callLogReasons.id, reasonName: callLogReasons.reasonName }).from(callLogReasons),
  ]);
  const empById: Record<number, { name: string; code: string }> = {};
  for (const e of allEmps) empById[e.id] = { name: e.name, code: e.employeeCode };
  const pacsById: Record<number, { code: string; name: string; district: string; latitude: number | null; longitude: number | null }> = {};
  for (const p of allPacs) {
    pacsById[p.id] = {
      code: p.customerCode,
      name: p.name,
      district: p.district ?? '',
      latitude: p.latitude ?? null,
      longitude: p.longitude ?? null,
    };
  }
  const reasonById: Record<number, string> = {};
  for (const r of allReasons) reasonById[r.id] = r.reasonName;
  return { empById, pacsById, reasonById };
}

router.get('/calls', requireAuth, requirePermission('calls', 'canView'), async (req: AuthRequest, res) => {
  try {
    const scopedEmp = isScopedEmployee(req.auth);
    const [allCalls, maps] = await Promise.all([
      scopedEmp
        ? db.select().from(calls).where(eq(calls.employeeId, req.auth!.id)).orderBy(desc(calls.id))
        : db.select().from(calls).orderBy(desc(calls.id)),
      loadCallEnrichmentMaps(),
    ]);

    const allEnriched = allCalls.map((c) => enrichCallRow(c, maps.empById, maps.pacsById, maps.reasonById));
    const { dateStr: today } = nowIstParts();
    const weekStart = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10);

    const baseCounts = summarizeCallBucket(allEnriched);
    const counts = {
      ...baseCounts,
      todayTotal: allEnriched.filter((c) => c.callDate === today).length,
    };

    const reports = {
      daily: summarizeCallBucket(allEnriched.filter((c) => c.callDate === today)),
      weekly: summarizeCallBucket(allEnriched.filter((c) => c.callDate >= weekStart)),
      monthly: summarizeCallBucket(allEnriched.filter((c) => c.callDate >= monthStart)),
    };

    // Active Open Call Log for logged-in employee (for quick Close banner)
    const activeCallLog =
      req.auth!.userType === 'employee'
        ? allEnriched.find((c) => c.employeeId === req.auth!.id && c.isOpen) ?? null
        : null;

    // Employee-wise summary
    const empStatsMap = new Map<
      string,
      {
        employeeId: number | null;
        employeeCode: string;
        employeeName: string;
        total: number;
        open: number;
        closed: number;
        completed: number;
        interested: number;
        followupRequired: number;
        totalDurationMinutes: number;
        lastCallDate: string;
      }
    >();
    for (const c of allEnriched) {
      const key = String(c.employeeId ?? 'unassigned');
      const cur = empStatsMap.get(key) ?? {
        employeeId: c.employeeId,
        employeeCode: c.employeeCode,
        employeeName: c.employeeName,
        total: 0,
        open: 0,
        closed: 0,
        completed: 0,
        interested: 0,
        followupRequired: 0,
        totalDurationMinutes: 0,
        lastCallDate: '',
      };
      cur.total++;
      if (c.isOpen) cur.open++;
      if (c.isClosed) { cur.closed++; cur.completed++; }
      if (c.status === 'Interested') cur.interested++;
      if (c.status === 'Follow-up Required') cur.followupRequired++;
      if (typeof c.visitDurationMinutes === 'number') cur.totalDurationMinutes += c.visitDurationMinutes;
      if (!cur.lastCallDate || c.callDate > cur.lastCallDate) cur.lastCallDate = c.callDate;
      empStatsMap.set(key, cur);
    }
    const employeeSummary = Array.from(empStatsMap.values()).sort((a, b) => b.total - a.total);

    // PACS-wise summary
    const pacsStatsMap = new Map<
      string,
      {
        customerId: number | null;
        pacsCode: string;
        customerName: string;
        customerMobile: string;
        total: number;
        open: number;
        closed: number;
        completed: number;
        interested: number;
        followupRequired: number;
        totalDurationMinutes: number;
        lastCallDate: string;
      }
    >();
    for (const c of allEnriched) {
      const key = c.customerId ? `id:${c.customerId}` : `mob:${c.customerMobile.toLowerCase()}`;
      const cur = pacsStatsMap.get(key) ?? {
        customerId: c.customerId,
        pacsCode: c.pacsCode,
        customerName: c.pacsName || c.customerName,
        customerMobile: c.customerMobile,
        total: 0,
        open: 0,
        closed: 0,
        completed: 0,
        interested: 0,
        followupRequired: 0,
        totalDurationMinutes: 0,
        lastCallDate: '',
      };
      cur.total++;
      if (c.isOpen) cur.open++;
      if (c.isClosed) { cur.closed++; cur.completed++; }
      if (c.status === 'Interested') cur.interested++;
      if (c.status === 'Follow-up Required') cur.followupRequired++;
      if (typeof c.visitDurationMinutes === 'number') cur.totalDurationMinutes += c.visitDurationMinutes;
      if (!cur.lastCallDate || c.callDate > cur.lastCallDate) cur.lastCallDate = c.callDate;
      pacsStatsMap.set(key, cur);
    }
    const customerSummary = Array.from(pacsStatsMap.values()).sort((a, b) => b.total - a.total);

    // Reason-wise summary
    const reasonStatsMap = new Map<string, { reasonId: number | null; reasonName: string; total: number; open: number; closed: number; totalDurationMinutes: number }>();
    for (const c of allEnriched) {
      const rName = c.reasonName || 'Unspecified';
      const cur = reasonStatsMap.get(rName) ?? { reasonId: c.reasonId ?? null, reasonName: rName, total: 0, open: 0, closed: 0, totalDurationMinutes: 0 };
      cur.total++;
      if (c.isOpen) cur.open++;
      if (c.isClosed) cur.closed++;
      if (typeof c.visitDurationMinutes === 'number') cur.totalDurationMinutes += c.visitDurationMinutes;
      reasonStatsMap.set(rName, cur);
    }
    const reasonSummary = Array.from(reasonStatsMap.values()).sort((a, b) => b.total - a.total);

    // Filters
    const search = String(req.query.search ?? '').toLowerCase().trim();
    const status = String(req.query.status ?? '').toLowerCase().trim();
    const fromDate = String(req.query.fromDate ?? '').trim();
    const toDate = String(req.query.toDate ?? '').trim();
    const employeeId = req.query.employeeId ? Number(req.query.employeeId) : null;
    const customerId = req.query.pacsId
      ? Number(req.query.pacsId)
      : req.query.customerId
        ? Number(req.query.customerId)
        : null;
    const reasonId = req.query.reasonId ? Number(req.query.reasonId) : null;

    const filtered = allEnriched.filter((c) => {
      if (status === 'open') {
        if (!c.isOpen) return false;
      } else if (status === 'closed') {
        if (!c.isClosed) return false;
      } else if (status && c.status.toLowerCase() !== status) {
        return false;
      }
      if (fromDate && c.callDate < fromDate) return false;
      if (toDate && c.callDate > toDate) return false;
      if (employeeId && c.employeeId !== employeeId) return false;
      if (customerId && c.customerId !== customerId) return false;
      if (reasonId && c.reasonId !== reasonId) return false;
      if (
        search &&
        !`${c.id} ${c.callCode} ${c.pacsCode} ${c.pacsName} ${c.employeeCode} ${c.employeeName} ${c.reasonName} ${c.remarks} ${c.solution} ${c.closingRemarks} ${c.status}`
          .toLowerCase()
          .includes(search)
      ) {
        return false;
      }
      return true;
    });

    res.json({
      calls: filtered,
      total: filtered.length,
      counts,
      reports,
      activeCallLog,
      employeeSummary,
      customerSummary,
      pacsSummary: customerSummary,
      reasonSummary,
    });
  } catch (error) {
    console.error('List calls error:', error);
    res.status(500).json({ error: 'Failed to load Call Logs from database.' });
  }
});

// Must be registered BEFORE /calls/:id
router.get('/calls/export', requireAuth, requirePermission('calls', 'canExport'), async (req: AuthRequest, res) => {
  try {
    const format = String(req.query.format ?? 'csv').toLowerCase();
    const scopedEmp = isScopedEmployee(req.auth);
    const [allCalls, maps] = await Promise.all([
      scopedEmp
        ? db.select().from(calls).where(eq(calls.employeeId, req.auth!.id)).orderBy(desc(calls.id))
        : db.select().from(calls).orderBy(desc(calls.id)),
      loadCallEnrichmentMaps(),
    ]);
    const rows = allCalls.map((c) => enrichCallRow(c, maps.empById, maps.pacsById, maps.reasonById));

    const colDefs = [
      { header: 'Call Log ID', key: 'callCode', width: 14 },
      { header: 'Visit Date', key: 'callDate', width: 13 },
      { header: 'Check-in', key: 'checkInTime', width: 10 },
      { header: 'Check-in Lat', key: 'checkInLat', width: 13 },
      { header: 'Check-in Lng', key: 'checkInLng', width: 13 },
      { header: 'Check-in Acc (m)', key: 'checkInAccuracy', width: 15 },
      { header: 'Check-out', key: 'checkOutTime', width: 10 },
      { header: 'Check-out Lat', key: 'checkOutLat', width: 13 },
      { header: 'Check-out Lng', key: 'checkOutLng', width: 13 },
      { header: 'Check-out Acc (m)', key: 'checkOutAccuracy', width: 15 },
      { header: 'Duration', key: 'visitDurationLabel', width: 12 },
      { header: 'Linked Visit ID', key: 'visitId', width: 13 },
      { header: 'Employee ID', key: 'employeeCode', width: 13 },
      { header: 'Employee Name', key: 'employeeName', width: 22 },
      { header: 'PACS ID', key: 'pacsCode', width: 13 },
      { header: 'PACS Name', key: 'pacsName', width: 26 },
      { header: 'Reason', key: 'reasonName', width: 22 },
      { header: 'Remarks', key: 'remarks', width: 26 },
      { header: 'Solution / Work Completed', key: 'solution', width: 32 },
      { header: 'Closing Remarks', key: 'closingRemarks', width: 24 },
      { header: 'Status', key: 'status', width: 12 },
      { header: 'Reopened Count', key: 'reopenedCount', width: 14 },
    ];

    if (format === 'xlsx') {
      const wb = new ExcelJS.Workbook();
      wb.creator = 'CallTracker PACS Enterprise';
      wb.created = new Date();
      const ws = wb.addWorksheet('PACS Call Logs');
      ws.columns = colDefs;
      ws.getRow(1).font = { bold: true };
      for (const r of rows) {
        const obj: Record<string, string> = {};
        for (const col of colDefs) {
          obj[col.key] = neutralizeCsvCell(String((r as Record<string, unknown>)[col.key] ?? ''));
        }
        ws.addRow(obj);
      }
      const buffer = await wb.xlsx.writeBuffer();
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="pacs-call-logs.xlsx"');
      res.send(Buffer.from(buffer));
      return;
    }

    const csvLines = [
      colDefs.map((c) => neutralizeCsvCell(c.header)).join(','),
      ...rows.map((r) =>
        colDefs.map((c) => neutralizeCsvCell((r as Record<string, unknown>)[c.key] ?? '')).join(','),
      ),
    ];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="pacs-call-logs.csv"');
    res.send(csvLines.join('\r\n'));
  } catch (error) {
    console.error('Export call logs error:', error);
    res.status(500).json({ error: 'Failed to export Call Logs.' });
  }
});

router.get('/calls/:id', requireAuth, requirePermission('calls', 'canView'), async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid Call Log ID.' });
      return;
    }
    const [call] = await db.select().from(calls).where(eq(calls.id, id)).limit(1);
    if (!call) {
      res.status(404).json({ error: 'Call Log not found.' });
      return;
    }
    if (isScopedEmployee(req.auth) && call.employeeId !== req.auth!.id) {
      res.status(403).json({ error: 'Access denied to this Call Log.' });
      return;
    }
    const maps = await loadCallEnrichmentMaps();
    const linkedFollowups = await db.select().from(followups).where(eq(followups.callId, id)).orderBy(desc(followups.id));
    res.json({
      call: enrichCallRow(call, maps.empById, maps.pacsById, maps.reasonById),
      followups: linkedFollowups,
    });
  } catch (error) {
    console.error('Get call error:', error);
    res.status(500).json({ error: 'Failed to load Call Log details.' });
  }
});

// Start Call Log / PACS Visit (Check-in with optional real device GPS)
const gpsStatusEnum = z.enum(['captured', 'denied', 'unavailable', 'timeout', '']).optional().default('');
const optGpsCoord = (min: number, max: number) =>
  z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? null : Number(v)),
    z.number().min(min).max(max).nullable().optional(),
  );
const optGpsAccuracy = z.preprocess(
  (v) => (v === '' || v === null || v === undefined ? null : Number(v)),
  z.number().min(0).max(100000).nullable().optional(),
);

const startCallLogSchema = z.object({
  pacsId: z.coerce.number().int().positive().optional(),
  customerId: z.coerce.number().int().positive().optional(),
  employeeId: z.coerce.number().int().positive().optional(),
  reasonId: z.coerce.number().int().positive('Please select a Call Log Reason.'),
  visitDate: z
    .string()
    .trim()
    .refine((v) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v), 'Visit Date must be in YYYY-MM-DD format.')
    .optional()
    .default(''),
  remarks: z.string().trim().max(1500).optional().default(''),
  startAttachmentUrl: z.string().max(MAX_CALL_ATTACHMENT_LENGTH).optional().default(''),
  latitude: optGpsCoord(-90, 90),
  longitude: optGpsCoord(-180, 180),
  accuracy: optGpsAccuracy,
  gpsStatus: gpsStatusEnum,
});

router.post('/calls', requireAuth, requirePermission('calls', 'canCreate'), async (req: AuthRequest, res) => {
  try {
    const parsed = startCallLogSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid Call Log entry.' });
      return;
    }

    const pacsId = parsed.data.pacsId ?? parsed.data.customerId ?? null;
    if (!pacsId) {
      res.status(400).json({ error: 'Please select a PACS society from PACS Management.' });
      return;
    }

    const targetEmployeeId =
      req.auth!.userType === 'employee'
        ? req.auth!.id
        : parsed.data.employeeId ?? null;
    if (!targetEmployeeId) {
      res.status(400).json({ error: 'An employee must be linked to every Call Log.' });
      return;
    }

    const attCheck = validateCallAttachment(parsed.data.startAttachmentUrl);
    if (!attCheck.ok) {
      res.status(400).json({ error: attCheck.error });
      return;
    }

    const [[pacs], [emp], [reason]] = await Promise.all([
      db.select().from(customers).where(eq(customers.id, pacsId)).limit(1),
      db.select({ id: employees.id, name: employees.name, employeeCode: employees.employeeCode, status: employees.status }).from(employees).where(eq(employees.id, targetEmployeeId)).limit(1),
      db.select().from(callLogReasons).where(eq(callLogReasons.id, parsed.data.reasonId)).limit(1),
    ]);

    if (!pacs) {
      res.status(404).json({ error: 'Selected PACS society not found.' });
      return;
    }
    if (!emp) {
      res.status(404).json({ error: 'Linked employee record not found.' });
      return;
    }
    if (emp.status !== 'active') {
      res.status(400).json({ error: 'Cannot start a Call Log for an inactive employee.' });
      return;
    }
    if (!reason || reason.status !== 'active') {
      res.status(400).json({ error: 'Please select an active Call Log Reason from the Reason Master.' });
      return;
    }

    // Rule: Prevent duplicate active Call Logs for the same employee
    const existingOpen = await db
      .select({ id: calls.id, callLogCode: calls.callLogCode, customerName: calls.customerName })
      .from(calls)
      .where(and(eq(calls.employeeId, targetEmployeeId), eq(calls.status, 'Open')))
      .limit(1);

    if (existingOpen.length > 0) {
      const code = formatCallCode(existingOpen[0].id, existingOpen[0].callLogCode);
      res.status(409).json({
        error: `This employee already has an active open Call Log (${code} at ${existingOpen[0].customerName}). Please close it before starting a new visit.`,
        activeCallId: existingOpen[0].id,
      });
      return;
    }

    const lat = parsed.data.latitude ?? null;
    const lng = parsed.data.longitude ?? null;
    if ((lat === null) !== (lng === null)) {
      res.status(400).json({ error: 'Provide both GPS latitude and longitude, or leave both empty.' });
      return;
    }
    const accuracy = lat !== null && parsed.data.accuracy != null ? Number(parsed.data.accuracy.toFixed(1)) : null;
    const gpsStatus = lat !== null ? 'captured' : parsed.data.gpsStatus || 'unavailable';

    const now = new Date();
    const { dateStr, timeStr } = nowIstParts(now);
    const visitDate = parsed.data.visitDate || dateStr;

    const gpsNote =
      lat !== null && lng !== null
        ? ` | GPS ${lat.toFixed(6)}, ${lng.toFixed(6)}${accuracy != null ? ` (±${accuracy}m)` : ''}`
        : ` | GPS ${gpsStatus}`;

    const historyEntry: CallLogHistoryEntry = {
      action: 'STARTED',
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorName: req.auth!.name || req.auth!.email,
      timestamp: now.toISOString(),
      details: `Checked in at ${pacs.customerCode} — ${pacs.name} (${reason.reasonName})${gpsNote}`,
    };

    const [inserted] = await db
      .insert(calls)
      .values({
        customerId: pacs.id,
        customerName: pacs.name,
        customerMobile: pacs.mobile || '',
        employeeId: emp.id,
        reasonId: reason.id,
        reasonName: reason.reasonName,
        callDate: visitDate,
        callTime: timeStr,
        checkInAt: now,
        checkInLat: lat,
        checkInLng: lng,
        checkInAccuracy: accuracy,
        checkInGpsAt: lat !== null ? now : null,
        checkInGpsStatus: gpsStatus,
        callType: 'PACS Visit',
        callPurpose: reason.reasonName,
        status: 'Open',
        startAttachmentUrl: attCheck.value,
        remarks: parsed.data.remarks,
        historyJson: [historyEntry],
      })
      .returning();

    const callCode = `CL-${String(inserted.id).padStart(4, '0')}`;

    // Create linked PACS Visit record (1-to-1 link between Call Log and Visit)
    const [linkedVisit] = await db
      .insert(customerVisits)
      .values({
        customerId: pacs.id,
        customerName: pacs.name,
        employeeId: emp.id,
        locationAddress: [pacs.address, pacs.city, pacs.district].filter(Boolean).join(', '),
        visitDate,
        visitTime: timeStr,
        latitude: lat,
        longitude: lng,
        checkInAccuracy: accuracy,
        purpose: reason.reasonName,
        description: parsed.data.remarks,
        status: 'Pending',
        remarks: parsed.data.remarks,
        photoUrl: attCheck.value.startsWith('data:image/') || /^https?:\/\//i.test(attCheck.value) ? attCheck.value : '',
        checkInTime: timeStr,
        checkInAt: now,
        callLogId: inserted.id,
      })
      .returning();

    const [updated] = await db
      .update(calls)
      .set({ callLogCode: callCode, visitId: linkedVisit.id })
      .where(eq(calls.id, inserted.id))
      .returning();

    // Event-only location record (no continuous tracking)
    if (lat !== null && lng !== null) {
      await db.insert(employeeLocations).values({
        employeeId: emp.id,
        latitude: lat,
        longitude: lng,
        accuracy,
        isTracking: false,
        addressLabel: `PACS Check-in: ${pacs.customerCode} ${pacs.name} (${callCode})`,
        recordedAt: now,
      });
    }

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'START_CALL_LOG',
      entityType: 'calls',
      entityId: updated.id,
      details: `Started ${callCode} (Visit V-${String(linkedVisit.id).padStart(4, '0')}) at ${pacs.customerCode} (${pacs.name}) by ${emp.employeeCode} for "${reason.reasonName}"${gpsNote}`,
      ipAddress: req.ip ?? '',
    });

    const maps = await loadCallEnrichmentMaps();
    res.status(201).json({
      call: enrichCallRow(updated, maps.empById, maps.pacsById, maps.reasonById),
      visit: linkedVisit,
    });
  } catch (error) {
    console.error('Start Call Log error:', error);
    res.status(500).json({ error: 'Failed to start Call Log.' });
  }
});

// Close Call Log / Complete PACS Visit (Check-out with optional real device GPS)
const closeCallLogSchema = z.object({
  solution: z.string().trim().min(3, 'Solution / Work Completed is mandatory (minimum 3 characters).').max(2000),
  closingRemarks: z.string().trim().max(1500).optional().default(''),
  closeAttachmentUrl: z.string().max(MAX_CALL_ATTACHMENT_LENGTH).optional().default(''),
  latitude: optGpsCoord(-90, 90),
  longitude: optGpsCoord(-180, 180),
  accuracy: optGpsAccuracy,
  gpsStatus: gpsStatusEnum,
});

router.post('/calls/:id/close', requireAuth, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid Call Log ID.' });
      return;
    }

    const [existing] = await db.select().from(calls).where(eq(calls.id, id)).limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Call Log not found.' });
      return;
    }

    // Rule: Only the logged-in employee can close their own Call Logs
    if (req.auth!.userType !== 'employee' || existing.employeeId !== req.auth!.id) {
      res.status(403).json({
        error: 'Only the assigned logged-in employee can close their own Call Log.',
      });
      return;
    }

    if (isCallClosedStatus(existing.status)) {
      res.status(409).json({ error: 'This Call Log is already closed.' });
      return;
    }

    const parsed = closeCallLogSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Solution / Work Completed is mandatory to close.' });
      return;
    }

    const attCheck = validateCallAttachment(parsed.data.closeAttachmentUrl);
    if (!attCheck.ok) {
      res.status(400).json({ error: attCheck.error });
      return;
    }

    const lat = parsed.data.latitude ?? null;
    const lng = parsed.data.longitude ?? null;
    if ((lat === null) !== (lng === null)) {
      res.status(400).json({ error: 'Provide both GPS latitude and longitude, or leave both empty.' });
      return;
    }
    const accuracy = lat !== null && parsed.data.accuracy != null ? Number(parsed.data.accuracy.toFixed(1)) : null;
    const gpsStatus = lat !== null ? 'captured' : parsed.data.gpsStatus || 'unavailable';

    const now = new Date();
    const { timeStr: checkOutTime } = nowIstParts(now);
    const startTs = existing.checkInAt ? new Date(existing.checkInAt).getTime() : new Date(existing.createdAt).getTime();
    const durationMinutes = Math.max(0, Math.round((now.getTime() - startTs) / 60000));

    const gpsNote =
      lat !== null && lng !== null
        ? ` | Check-out GPS ${lat.toFixed(6)}, ${lng.toFixed(6)}${accuracy != null ? ` (±${accuracy}m)` : ''}`
        : ` | Check-out GPS ${gpsStatus}`;

    const history = Array.isArray(existing.historyJson) ? [...existing.historyJson] : [];
    history.push({
      action: 'CLOSED',
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorName: req.auth!.name || req.auth!.email,
      timestamp: now.toISOString(),
      details: `Closed visit (${formatDurationMinutes(durationMinutes)}). Solution: ${parsed.data.solution.slice(0, 120)}${gpsNote}`,
    });

    const [updated] = await db
      .update(calls)
      .set({
        solution: parsed.data.solution,
        closingRemarks: parsed.data.closingRemarks,
        closeAttachmentUrl: attCheck.value,
        checkOutAt: now,
        checkOutTime,
        checkOutLat: lat,
        checkOutLng: lng,
        checkOutAccuracy: accuracy,
        checkOutGpsAt: lat !== null ? now : null,
        checkOutGpsStatus: gpsStatus,
        visitDurationMinutes: durationMinutes,
        status: 'Closed',
        closedById: req.auth!.id,
        closedByName: req.auth!.name || req.auth!.email,
        closedAt: now,
        historyJson: history,
        updatedAt: now,
      })
      .where(eq(calls.id, id))
      .returning();

    // Update linked PACS Visit record with check-out GPS & duration
    if (existing.visitId) {
      await db
        .update(customerVisits)
        .set({
          checkOutTime,
          checkOutAt: now,
          checkOutLat: lat,
          checkOutLng: lng,
          checkOutAccuracy: accuracy,
          visitDurationMinutes: durationMinutes,
          status: 'Completed',
          remarks: parsed.data.solution,
          updatedAt: now,
        })
        .where(eq(customerVisits.id, existing.visitId));
    } else {
      await db
        .update(customerVisits)
        .set({
          checkOutTime,
          checkOutAt: now,
          checkOutLat: lat,
          checkOutLng: lng,
          checkOutAccuracy: accuracy,
          visitDurationMinutes: durationMinutes,
          status: 'Completed',
          remarks: parsed.data.solution,
          updatedAt: now,
        })
        .where(eq(customerVisits.callLogId, id));
    }

    const callCode = formatCallCode(updated.id, updated.callLogCode);

    // Event-only location record (no continuous tracking)
    if (lat !== null && lng !== null && existing.employeeId) {
      await db.insert(employeeLocations).values({
        employeeId: existing.employeeId,
        latitude: lat,
        longitude: lng,
        accuracy,
        isTracking: false,
        addressLabel: `PACS Check-out: ${updated.customerName} (${callCode})`,
        recordedAt: now,
      });
    }

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'CLOSE_CALL_LOG',
      entityType: 'calls',
      entityId: id,
      details: `Closed ${callCode} at ${updated.customerName} (${formatDurationMinutes(durationMinutes)})${gpsNote}`,
      ipAddress: req.ip ?? '',
    });

    const maps = await loadCallEnrichmentMaps();
    res.json({
      call: enrichCallRow(updated, maps.empById, maps.pacsById, maps.reasonById),
    });
  } catch (error) {
    console.error('Close Call Log error:', error);
    res.status(500).json({ error: 'Failed to close Call Log.' });
  }
});

// Admin Reopen Closed Call Log with mandatory audit reason
router.post('/calls/:id/reopen', requireAuth, async (req: AuthRequest, res) => {
  try {
    if (!isAdminRole(req.auth)) {
      res.status(403).json({ error: 'Only Administrators can reopen a closed Call Log.' });
      return;
    }

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid Call Log ID.' });
      return;
    }

    const schema = z.object({
      reason: z.string().trim().min(3, 'Reopen reason is mandatory for audit tracking.').max(500),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Reopen reason is required.' });
      return;
    }

    const [existing] = await db.select().from(calls).where(eq(calls.id, id)).limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Call Log not found.' });
      return;
    }
    if (isCallOpenStatus(existing.status)) {
      res.status(409).json({ error: 'This Call Log is already open.' });
      return;
    }

    // Prevent reopening if the employee currently has another active Open Call Log
    if (existing.employeeId) {
      const otherOpen = await db
        .select({ id: calls.id, callLogCode: calls.callLogCode })
        .from(calls)
        .where(and(eq(calls.employeeId, existing.employeeId), eq(calls.status, 'Open')))
        .limit(1);
      if (otherOpen.length > 0 && otherOpen[0].id !== id) {
        res.status(409).json({
          error: `Cannot reopen because this employee already has an active open Call Log (${formatCallCode(otherOpen[0].id, otherOpen[0].callLogCode)}).`,
        });
        return;
      }
    }

    const now = new Date();
    const history = Array.isArray(existing.historyJson) ? [...existing.historyJson] : [];
    history.push({
      action: 'REOPENED',
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorName: req.auth!.name || req.auth!.email,
      timestamp: now.toISOString(),
      details: `Reopened by Admin. Reason: ${parsed.data.reason}`,
      previousCheckOutTime: existing.checkOutTime ?? '',
      previousDurationMinutes: existing.visitDurationMinutes ?? null,
    });

    const [updated] = await db
      .update(calls)
      .set({
        status: 'Open',
        checkOutAt: null,
        checkOutTime: '',
        checkOutLat: null,
        checkOutLng: null,
        checkOutAccuracy: null,
        checkOutGpsAt: null,
        checkOutGpsStatus: '',
        visitDurationMinutes: null,
        reopenedCount: (existing.reopenedCount ?? 0) + 1,
        reopenedBy: req.auth!.name || req.auth!.email,
        reopenedAt: now,
        reopenReason: parsed.data.reason,
        historyJson: history,
        updatedAt: now,
      })
      .where(eq(calls.id, id))
      .returning();

    if (existing.visitId) {
      await db
        .update(customerVisits)
        .set({
          status: 'Pending',
          checkOutAt: null,
          checkOutTime: '',
          checkOutLat: null,
          checkOutLng: null,
          checkOutAccuracy: null,
          visitDurationMinutes: null,
          updatedAt: now,
        })
        .where(eq(customerVisits.id, existing.visitId));
    }

    const callCode = formatCallCode(updated.id, updated.callLogCode);
    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'REOPEN_CALL_LOG',
      entityType: 'calls',
      entityId: id,
      details: `Reopened ${callCode} (${updated.customerName}). Reason: ${parsed.data.reason}`,
      ipAddress: req.ip ?? '',
    });

    const maps = await loadCallEnrichmentMaps();
    res.json({
      call: enrichCallRow(updated, maps.empById, maps.pacsById, maps.reasonById),
    });
  } catch (error) {
    console.error('Reopen Call Log error:', error);
    res.status(500).json({ error: 'Failed to reopen Call Log.' });
  }
});

// Edit Open Call Log remarks / attachment (employees strictly blocked from modifying Closed Call Logs)
router.put('/calls/:id', requireAuth, requirePermission('calls', 'canEdit'), async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid Call Log ID.' });
      return;
    }

    const [existing] = await db.select().from(calls).where(eq(calls.id, id)).limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Call Log not found.' });
      return;
    }

    if (req.auth!.userType === 'employee') {
      if (existing.employeeId !== req.auth!.id) {
        res.status(403).json({ error: 'You can only edit your own Call Logs.' });
        return;
      }
      if (isCallClosedStatus(existing.status)) {
        res.status(403).json({ error: 'Closed Call Logs cannot be modified by employees.' });
        return;
      }
    }

    const updateSchema = z.object({
      remarks: z.string().trim().max(1500).optional(),
      reasonId: z.coerce.number().int().positive().optional(),
      startAttachmentUrl: z.string().max(MAX_CALL_ATTACHMENT_LENGTH).optional(),
    });
    const parsed = updateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update data.' });
      return;
    }

    const updates: Record<string, unknown> = { updatedAt: new Date() };
    if (parsed.data.remarks !== undefined) updates['remarks'] = parsed.data.remarks;
    if (parsed.data.startAttachmentUrl !== undefined) {
      const attCheck = validateCallAttachment(parsed.data.startAttachmentUrl);
      if (!attCheck.ok) {
        res.status(400).json({ error: attCheck.error });
        return;
      }
      updates['startAttachmentUrl'] = attCheck.value;
    }
    if (parsed.data.reasonId !== undefined) {
      const [reason] = await db.select().from(callLogReasons).where(eq(callLogReasons.id, parsed.data.reasonId)).limit(1);
      if (!reason || reason.status !== 'active') {
        res.status(400).json({ error: 'Selected reason is invalid or inactive.' });
        return;
      }
      updates['reasonId'] = reason.id;
      updates['reasonName'] = reason.reasonName;
      updates['callPurpose'] = reason.reasonName;
    }

    const history = Array.isArray(existing.historyJson) ? [...existing.historyJson] : [];
    history.push({
      action: 'UPDATED',
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorName: req.auth!.name || req.auth!.email,
      timestamp: new Date().toISOString(),
      details: 'Updated open Call Log notes/reason',
    });
    updates['historyJson'] = history;

    const [updated] = await db
      .update(calls)
      .set(updates)
      .where(eq(calls.id, id))
      .returning();

    const callCode = formatCallCode(updated.id, updated.callLogCode);
    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'UPDATE_CALL_LOG',
      entityType: 'calls',
      entityId: id,
      details: `Updated ${callCode} (${updated.customerName})`,
      ipAddress: req.ip ?? '',
    });

    const maps = await loadCallEnrichmentMaps();
    res.json({ call: enrichCallRow(updated, maps.empById, maps.pacsById, maps.reasonById) });
  } catch (error) {
    console.error('Update Call Log error:', error);
    res.status(500).json({ error: 'Failed to update Call Log.' });
  }
});

router.get('/followups', requireAuth, requirePermission('calls', 'canView'), async (req: AuthRequest, res) => {
  try {
    const isEmp = req.auth!.userType === 'employee';
    const [allFollowups, allCustomers, allCalls, allEmps] = await Promise.all([
      isEmp
        ? db.select().from(followups).where(eq(followups.employeeId, req.auth!.id)).orderBy(followups.followupDate)
        : db.select().from(followups).orderBy(followups.followupDate),
      db.select({ id: customers.id, customerCode: customers.customerCode, name: customers.name, mobile: customers.mobile }).from(customers),
      db
        .select({
          id: calls.id,
          customerName: calls.customerName,
          customerMobile: calls.customerMobile,
          callPurpose: calls.callPurpose,
          status: calls.status,
          callDate: calls.callDate,
        })
        .from(calls),
      db.select({ id: employees.id, name: employees.name }).from(employees),
    ]);
    const custMap: Record<number, { customerCode: string; name: string; mobile: string }> = {};
    for (const c of allCustomers) custMap[c.id] = c;
    const callMap: Record<number, typeof allCalls[number]> = {};
    for (const cl of allCalls) callMap[cl.id] = cl;
    const empMap: Record<number, string> = {};
    for (const e of allEmps) empMap[e.id] = e.name;

    const todayStr = new Date().toISOString().slice(0, 10);
    const enriched = allFollowups.map((f) => {
      const linkedCall = f.callId ? callMap[f.callId] : undefined;
      const linkedCust = f.customerId ? custMap[f.customerId] : undefined;
      const isOverdue = f.status === 'Pending' && f.followupDate < todayStr;
      const isToday = f.status === 'Pending' && f.followupDate === todayStr;
      return {
        ...f,
        pacsCode: linkedCust?.customerCode ?? '',
        pacsName: linkedCust?.name || linkedCall?.customerName || '',
        customerName:
          linkedCust?.name ||
          linkedCall?.customerName ||
          '',
        customerMobile:
          linkedCust?.mobile ||
          linkedCall?.customerMobile ||
          '',
        employeeName: f.employeeId ? empMap[f.employeeId] || 'Unassigned' : 'Unassigned',
        callPurpose: linkedCall?.callPurpose || '',
        previousCallStatus: linkedCall?.status || '',
        previousCallDate: linkedCall?.callDate || '',
        isOverdue,
        isToday,
      };
    });

    const summary = {
      total: enriched.length,
      pending: enriched.filter((f) => f.status === 'Pending').length,
      overdue: enriched.filter((f) => f.isOverdue).length,
      today: enriched.filter((f) => f.isToday).length,
      completed: enriched.filter((f) => f.status === 'Completed').length,
    };

    res.json({ followups: enriched, summary });
  } catch (error) {
    console.error('List followups error:', error);
    res.status(500).json({ error: 'Failed to load follow-ups.' });
  }
});

router.put('/followups/:id', requireAuth, requirePermission('calls', 'canEdit'), async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) {
      res.status(400).json({ error: 'Invalid follow-up ID.' });
      return;
    }
    const schema = z.object({
      status: z.enum(['Pending', 'Completed', 'Missed', 'Cancelled']),
      notes: z.string().max(1000).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid follow-up update.' });
      return;
    }
    const [updated] = await db
      .update(followups)
      .set({
        status: parsed.data.status,
        notes: parsed.data.notes,
        completedAt: parsed.data.status === 'Completed' ? new Date() : null,
        updatedAt: new Date(),
      })
      .where(and(eq(followups.id, id)))
      .returning();
    if (!updated) {
      res.status(404).json({ error: 'Follow-up not found.' });
      return;
    }
    res.json({ followup: updated });
  } catch (error) {
    console.error('Update followup error:', error);
    res.status(500).json({ error: 'Failed to update follow-up.' });
  }
});

// ==================== CUSTOMER VISITS ====================
const VISIT_STATUSES = [
  'Completed',
  'Pending',
  'Customer Not Available',
  'Rescheduled',
  'Cancelled',
  // Backward compatibility with legacy visit statuses
  'Scheduled',
  'In Progress',
  'Customer Unavailable',
] as const;

const DATA_IMAGE_REGEX = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const MAX_VISIT_PHOTO_LENGTH = 3_500_000;

function formatVisitCode(id: number): string {
  return `VIS-${String(id).padStart(4, '0')}`;
}

function safeVisitPhoto(raw: string | undefined | null): string {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  if (value.startsWith('data:')) {
    if (value.length <= MAX_VISIT_PHOTO_LENGTH && DATA_IMAGE_REGEX.test(value)) {
      return value;
    }
    return '';
  }
  return safeUrl(value);
}

function normalizeCoord(v: unknown): number | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const num = Number(v);
  return Number.isFinite(num) ? num : (NaN as number);
}

const visitSchema = z.object({
  customerId: z.coerce.number().int().positive().nullable().optional(),
  customerName: z.string().trim().min(1, 'Customer name is required.').max(160),
  employeeId: z.coerce.number().int().positive().nullable().optional(),
  locationAddress: z.string().trim().max(400).optional().default(''),
  visitDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Visit date must be in YYYY-MM-DD format.'),
  visitTime: z
    .string()
    .trim()
    .min(4, 'Visit time is required.')
    .max(12),
  latitude: z.preprocess(normalizeCoord, z.number().min(-90).max(90).nullable().optional()),
  longitude: z.preprocess(normalizeCoord, z.number().min(-180).max(180).nullable().optional()),
  purpose: z.string().trim().max(240).optional().default(''),
  description: z.string().trim().max(2000).optional().default(''),
  status: z.enum(VISIT_STATUSES).optional().default('Completed'),
  customerFeedback: z.string().trim().max(1500).optional().default(''),
  remarks: z.string().trim().max(1500).optional().default(''),
  photoUrl: z.string().trim().max(MAX_VISIT_PHOTO_LENGTH).optional().default(''),
  checkInTime: z.string().trim().max(20).optional().default(''),
  checkOutTime: z.string().trim().max(20).optional().default(''),
});

function summarizeVisitBucket(
  rows: Array<{ status: string }>,
) {
  let completed = 0;
  let pending = 0;
  let notAvailable = 0;
  let rescheduled = 0;
  let cancelled = 0;

  for (const r of rows) {
    const s = String(r.status || '').toLowerCase();
    if (s === 'completed') completed++;
    else if (s === 'pending' || s === 'scheduled' || s === 'in progress') pending++;
    else if (s === 'customer not available' || s === 'customer unavailable') notAvailable++;
    else if (s === 'rescheduled') rescheduled++;
    else if (s === 'cancelled') cancelled++;
  }

  return {
    total: rows.length,
    completed,
    pending,
    notAvailable,
    rescheduled,
    cancelled,
  };
}

function enrichVisit(
  v: typeof customerVisits.$inferSelect,
  empById: Record<number, string>,
  custById: Record<number, { customerCode?: string; name: string; mobile: string }>,
) {
  const linkedCust = v.customerId ? custById[v.customerId] : undefined;
  return {
    ...v,
    visitCode: formatVisitCode(v.id),
    pacsCode: linkedCust?.customerCode || '',
    pacsName: String(linkedCust?.name || v.customerName || ''),
    customerName: String(v.customerName || linkedCust?.name || ''),
    customerMobile: linkedCust?.mobile || '',
    employeeName: v.employeeId ? empById[v.employeeId] || 'Unassigned' : 'Unassigned',
    locationAddress: String(v.locationAddress ?? ''),
    purpose: String(v.purpose ?? ''),
    description: String(v.description ?? ''),
    customerFeedback: String(v.customerFeedback ?? ''),
    remarks: String(v.remarks ?? ''),
    photoUrl: safeVisitPhoto(v.photoUrl),
    checkInTime: String(v.checkInTime ?? ''),
    checkOutTime: String(v.checkOutTime ?? ''),
  };
}

router.get('/visits', requireAuth, requirePermission('visits', 'canView'), async (req: AuthRequest, res) => {
  try {
    const isEmp = req.auth!.userType === 'employee';
    const [allVisits, allEmps, allCusts] = await Promise.all([
      isEmp
        ? db
            .select()
            .from(customerVisits)
            .where(eq(customerVisits.employeeId, req.auth!.id))
            .orderBy(desc(customerVisits.visitDate), desc(customerVisits.visitTime), desc(customerVisits.id))
        : db
            .select()
            .from(customerVisits)
            .orderBy(desc(customerVisits.visitDate), desc(customerVisits.visitTime), desc(customerVisits.id)),
      db.select({ id: employees.id, name: employees.name }).from(employees),
      db.select({ id: customers.id, customerCode: customers.customerCode, name: customers.name, mobile: customers.mobile }).from(customers),
    ]);

    const empById: Record<number, string> = {};
    for (const e of allEmps) empById[e.id] = e.name;

    const custById: Record<number, { customerCode?: string; name: string; mobile: string }> = {};
    for (const c of allCusts) custById[c.id] = { customerCode: c.customerCode, name: c.name, mobile: c.mobile };

    const allEnriched = allVisits.map((v) => enrichVisit(v, empById, custById));
    const counts = summarizeVisitBucket(allEnriched);

    // Daily / Weekly / Monthly visit reports from unfiltered accessible PostgreSQL rows
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const weekStart = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10);

    const reports = {
      daily: summarizeVisitBucket(allEnriched.filter((v) => v.visitDate === today)),
      weekly: summarizeVisitBucket(allEnriched.filter((v) => v.visitDate >= weekStart)),
      monthly: summarizeVisitBucket(allEnriched.filter((v) => v.visitDate >= monthStart)),
    };

    // Employee-wise visit report
    const empStatsMap = new Map<
      string,
      {
        employeeId: number | null;
        employeeName: string;
        total: number;
        completed: number;
        pending: number;
        notAvailable: number;
        rescheduled: number;
        cancelled: number;
        lastVisitDate: string;
      }
    >();
    for (const v of allEnriched) {
      const key = String(v.employeeId ?? 'unassigned');
      const cur = empStatsMap.get(key) ?? {
        employeeId: v.employeeId,
        employeeName: v.employeeName,
        total: 0,
        completed: 0,
        pending: 0,
        notAvailable: 0,
        rescheduled: 0,
        cancelled: 0,
        lastVisitDate: '',
      };
      cur.total++;
      const s = v.status.toLowerCase();
      if (s === 'completed') cur.completed++;
      else if (s === 'pending' || s === 'scheduled' || s === 'in progress') cur.pending++;
      else if (s === 'customer not available' || s === 'customer unavailable') cur.notAvailable++;
      else if (s === 'rescheduled') cur.rescheduled++;
      else if (s === 'cancelled') cur.cancelled++;
      if (!cur.lastVisitDate || v.visitDate > cur.lastVisitDate) cur.lastVisitDate = v.visitDate;
      empStatsMap.set(key, cur);
    }
    const employeeSummary = Array.from(empStatsMap.values()).sort((a, b) => b.total - a.total);

    // Customer-wise visit report
    const custStatsMap = new Map<
      string,
      {
        customerId: number | null;
        customerName: string;
        customerMobile: string;
        total: number;
        completed: number;
        pending: number;
        notAvailable: number;
        rescheduled: number;
        cancelled: number;
        lastVisitDate: string;
      }
    >();
    for (const v of allEnriched) {
      const key = v.customerId ? `id:${v.customerId}` : `name:${v.customerName.toLowerCase()}`;
      const cur = custStatsMap.get(key) ?? {
        customerId: v.customerId,
        customerName: v.customerName,
        customerMobile: v.customerMobile,
        total: 0,
        completed: 0,
        pending: 0,
        notAvailable: 0,
        rescheduled: 0,
        cancelled: 0,
        lastVisitDate: '',
      };
      cur.total++;
      const s = v.status.toLowerCase();
      if (s === 'completed') cur.completed++;
      else if (s === 'pending' || s === 'scheduled' || s === 'in progress') cur.pending++;
      else if (s === 'customer not available' || s === 'customer unavailable') cur.notAvailable++;
      else if (s === 'rescheduled') cur.rescheduled++;
      else if (s === 'cancelled') cur.cancelled++;
      if (!cur.lastVisitDate || v.visitDate > cur.lastVisitDate) cur.lastVisitDate = v.visitDate;
      custStatsMap.set(key, cur);
    }
    const customerSummary = Array.from(custStatsMap.values()).sort((a, b) => b.total - a.total);

    const search = String(req.query.search ?? '').toLowerCase().trim();
    const status = String(req.query.status ?? '').toLowerCase().trim();
    const fromDate = String(req.query.fromDate ?? '').trim();
    const toDate = String(req.query.toDate ?? '').trim();
    const employeeId = req.query.employeeId ? Number(req.query.employeeId) : null;
    const customerId = req.query.customerId ? Number(req.query.customerId) : null;

    const filtered = allEnriched.filter((v) => {
      if (status) {
        const vs = v.status.toLowerCase();
        if (status === 'customer not available') {
          if (vs !== 'customer not available' && vs !== 'customer unavailable') return false;
        } else if (status === 'pending') {
          if (vs !== 'pending' && vs !== 'scheduled' && vs !== 'in progress') return false;
        } else if (vs !== status) {
          return false;
        }
      }
      if (fromDate && v.visitDate < fromDate) return false;
      if (toDate && v.visitDate > toDate) return false;
      if (employeeId && v.employeeId !== employeeId) return false;
      if (customerId && v.customerId !== customerId) return false;
      if (
        search &&
        !`${v.id} ${v.visitCode} ${v.pacsCode} ${v.pacsName} ${v.customerName} ${v.customerMobile} ${v.employeeName} ${v.locationAddress} ${v.purpose} ${v.description} ${v.customerFeedback} ${v.remarks} ${v.status}`
          .toLowerCase()
          .includes(search)
      ) {
        return false;
      }
      return true;
    });

    const total = filtered.length;
    const rawPage = Number(req.query.page ?? 1);
    const rawPageSize = Number(req.query.pageSize ?? 10);
    const pageSize = Number.isFinite(rawPageSize) ? Math.min(100, Math.max(1, Math.floor(rawPageSize))) : 10;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const page = Number.isFinite(rawPage) ? Math.min(totalPages, Math.max(1, Math.floor(rawPage))) : 1;
    const start = (page - 1) * pageSize;
    const paginated = req.query.page || req.query.pageSize ? filtered.slice(start, start + pageSize) : filtered;

    res.json({
      visits: paginated,
      total,
      page,
      pageSize,
      totalPages,
      counts,
      reports,
      employeeSummary,
      customerSummary,
    });
  } catch (error) {
    console.error('List visits error:', error);
    res.status(500).json({ error: 'Failed to load customer visits from database.' });
  }
});

router.get('/visits/:id', requireAuth, requirePermission('visits', 'canView'), async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid visit ID.' });
      return;
    }

    const [row] = await db.select().from(customerVisits).where(eq(customerVisits.id, id));
    if (!row) {
      res.status(404).json({ error: 'Customer visit not found.' });
      return;
    }
    if (req.auth!.userType === 'employee' && row.employeeId !== req.auth!.id) {
      res.status(403).json({ error: 'You do not have access to this visit record.' });
      return;
    }

    const [allEmps, allCusts] = await Promise.all([
      db.select({ id: employees.id, name: employees.name }).from(employees),
      db.select({ id: customers.id, name: customers.name, mobile: customers.mobile }).from(customers),
    ]);
    const empById: Record<number, string> = {};
    for (const e of allEmps) empById[e.id] = e.name;
    const custById: Record<number, { name: string; mobile: string }> = {};
    for (const c of allCusts) custById[c.id] = { name: c.name, mobile: c.mobile };

    res.json({ visit: enrichVisit(row, empById, custById) });
  } catch (error) {
    console.error('Get visit error:', error);
    res.status(500).json({ error: 'Failed to load visit details.' });
  }
});

router.post('/visits', requireAuth, requirePermission('visits', 'canCreate'), async (req: AuthRequest, res) => {
  try {
    const parsed = visitSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid visit data.' });
      return;
    }

    const lat = parsed.data.latitude ?? null;
    const lng = parsed.data.longitude ?? null;
    if ((lat === null) !== (lng === null)) {
      res.status(400).json({ error: 'Please provide both latitude and longitude, or leave both empty.' });
      return;
    }

    const rawPhoto = String(parsed.data.photoUrl ?? '').trim();
    const cleanedPhoto = safeVisitPhoto(rawPhoto);
    if (rawPhoto && !cleanedPhoto) {
      res.status(400).json({ error: 'Photo must be a valid JPEG, PNG, or WebP upload (max 2MB) or an https:// image URL.' });
      return;
    }

    const employeeId =
      req.auth!.userType === 'employee'
        ? req.auth!.id
        : parsed.data.employeeId ?? null;

    const [created] = await db
      .insert(customerVisits)
      .values({
        customerId: parsed.data.customerId ?? null,
        customerName: parsed.data.customerName,
        employeeId,
        locationAddress: parsed.data.locationAddress,
        visitDate: parsed.data.visitDate,
        visitTime: parsed.data.visitTime,
        latitude: lat,
        longitude: lng,
        purpose: parsed.data.purpose,
        description: parsed.data.description,
        status: parsed.data.status,
        customerFeedback: parsed.data.customerFeedback,
        remarks: parsed.data.remarks,
        photoUrl: cleanedPhoto,
        checkInTime: parsed.data.checkInTime,
        checkOutTime: parsed.data.checkOutTime,
      })
      .returning();

    const visitCode = formatVisitCode(created.id);

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'CREATE_VISIT',
      entityType: 'customer_visits',
      entityId: created.id,
      details: `Logged visit ${visitCode} to ${created.customerName} (${created.status})`,
      ipAddress: req.ip ?? '',
    });

    res.status(201).json({ visit: { ...created, visitCode } });
  } catch (error) {
    console.error('Create visit error:', error);
    res.status(500).json({ error: 'Failed to save customer visit.' });
  }
});

router.put('/visits/:id', requireAuth, requirePermission('visits', 'canEdit'), async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid visit ID.' });
      return;
    }

    const [existing] = await db.select().from(customerVisits).where(eq(customerVisits.id, id));
    if (!existing) {
      res.status(404).json({ error: 'Customer visit not found.' });
      return;
    }
    if (req.auth!.userType === 'employee' && existing.employeeId !== req.auth!.id) {
      res.status(403).json({ error: 'You do not have permission to edit this visit.' });
      return;
    }

    const incoming = req.body && typeof req.body === 'object' ? req.body : {};
    const mergedPayload = {
      customerId: existing.customerId,
      customerName: existing.customerName,
      employeeId: existing.employeeId,
      locationAddress: existing.locationAddress ?? '',
      visitDate: existing.visitDate,
      visitTime: existing.visitTime,
      latitude: existing.latitude,
      longitude: existing.longitude,
      purpose: existing.purpose ?? '',
      description: existing.description ?? '',
      status: existing.status,
      customerFeedback: existing.customerFeedback ?? '',
      remarks: existing.remarks ?? '',
      photoUrl: existing.photoUrl ?? '',
      checkInTime: existing.checkInTime ?? '',
      checkOutTime: existing.checkOutTime ?? '',
      ...incoming,
    };

    const parsed = visitSchema.safeParse(mergedPayload);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid visit update data.' });
      return;
    }

    const lat = parsed.data.latitude ?? null;
    const lng = parsed.data.longitude ?? null;
    if ((lat === null) !== (lng === null)) {
      res.status(400).json({ error: 'Please provide both latitude and longitude, or leave both empty.' });
      return;
    }

    const rawPhoto = req.body.photoUrl === undefined ? existing.photoUrl ?? '' : String(parsed.data.photoUrl ?? '').trim();
    const cleanedPhoto = safeVisitPhoto(rawPhoto);
    if (rawPhoto && !cleanedPhoto) {
      res.status(400).json({ error: 'Photo must be a valid JPEG, PNG, or WebP upload (max 2MB) or an https:// image URL.' });
      return;
    }

    const employeeId =
      req.auth!.userType === 'employee'
        ? req.auth!.id
        : parsed.data.employeeId ?? existing.employeeId ?? null;

    const [updated] = await db
      .update(customerVisits)
      .set({
        customerId: parsed.data.customerId ?? null,
        customerName: parsed.data.customerName,
        employeeId,
        locationAddress: parsed.data.locationAddress,
        visitDate: parsed.data.visitDate,
        visitTime: parsed.data.visitTime,
        latitude: lat,
        longitude: lng,
        purpose: parsed.data.purpose,
        description: parsed.data.description,
        status: parsed.data.status,
        customerFeedback: parsed.data.customerFeedback,
        remarks: parsed.data.remarks,
        photoUrl: cleanedPhoto,
        checkInTime: parsed.data.checkInTime,
        checkOutTime: parsed.data.checkOutTime,
        updatedAt: new Date(),
      })
      .where(eq(customerVisits.id, id))
      .returning();

    const visitCode = formatVisitCode(updated.id);

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'UPDATE_VISIT',
      entityType: 'customer_visits',
      entityId: updated.id,
      details: `Updated visit ${visitCode} for ${updated.customerName} (${updated.status})`,
      ipAddress: req.ip ?? '',
    });

    res.json({ visit: { ...updated, visitCode } });
  } catch (error) {
    console.error('Update visit error:', error);
    res.status(500).json({ error: 'Failed to update customer visit.' });
  }
});

export default router;
