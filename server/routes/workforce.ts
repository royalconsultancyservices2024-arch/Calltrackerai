import { Router } from 'express';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { asc, desc, eq, and } from 'drizzle-orm';
import { db } from '../../src/db/index.ts';
import {
  employees,
  customers,
  employeeLocations,
  attendance,
  holidays,
  leaveRequests,
  salary,
  salaryPayments,
  notifications,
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

function dateInIst(d: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

function todayIso(): string {
  return dateInIst(new Date());
}

function nowTime(): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const hh = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const mm = parts.find((p) => p.type === 'minute')?.value ?? '00';
  return `${hh === '24' ? '00' : hh}:${mm}`;
}

function timeToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return 0;
  return h * 60 + m;
}

// ==================== LIVE GPS LOCATION TRACKING ====================
const locationPostSchema = z.object({
  employeeId: z.coerce.number().int().positive().optional(),
  latitude: z.coerce.number().min(-90).max(90),
  longitude: z.coerce.number().min(-180).max(180),
  accuracy: z.coerce.number().min(0).nullable().optional(),
  speed: z.coerce.number().min(0).nullable().optional(),
  heading: z.coerce.number().min(0).max(360).nullable().optional(),
  batteryLevel: z.coerce.number().int().min(0).max(100).nullable().optional(),
  isTracking: z.boolean().optional().default(true),
  addressLabel: z.string().trim().max(300).optional().default(''),
});

router.post('/locations', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = locationPostSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid GPS coordinates (latitude, longitude) are required.' });
      return;
    }

    let empId = req.auth!.userType === 'employee' ? req.auth!.id : parsed.data.employeeId;
    if (!empId) {
      // Allow admin to post tracking only if they select a valid employee
      res.status(400).json({ error: 'Please select an employee record to associate location updates.' });
      return;
    }

    const [created] = await db
      .insert(employeeLocations)
      .values({
        employeeId: empId,
        latitude: parsed.data.latitude,
        longitude: parsed.data.longitude,
        accuracy: parsed.data.accuracy ?? null,
        speed: parsed.data.speed ?? null,
        heading: parsed.data.heading ?? null,
        batteryLevel: parsed.data.batteryLevel ?? null,
        isTracking: parsed.data.isTracking,
        addressLabel: parsed.data.addressLabel,
        recordedAt: new Date(),
      })
      .returning();

    res.status(201).json({ location: created });
  } catch (error) {
    console.error('Post location error:', error);
    res.status(500).json({ error: 'Failed to store GPS location.' });
  }
});

router.get('/locations/live', requireAuth, requirePermission('tracking', 'canView'), async (req: AuthRequest, res) => {
  try {
    const [allEmps, recentLocs, gpsSettingRow] = await Promise.all([
      db
        .select({
          id: employees.id,
          name: employees.name,
          employeeCode: employees.employeeCode,
          department: employees.department,
          designation: employees.designation,
          mobile: employees.mobile,
          status: employees.status,
        })
        .from(employees),
      db
        .select()
        .from(employeeLocations)
        .orderBy(desc(employeeLocations.recordedAt))
        .limit(1000),
      db.select().from(appSettings).where(eq(appSettings.settingKey, 'gps')).limit(1),
    ]);

    const staleMinutes = Number(gpsSettingRow[0]?.settingValue?.['staleThresholdMinutes'] ?? 10);
    const updateIntervalSeconds = Number(gpsSettingRow[0]?.settingValue?.['updateIntervalSeconds'] ?? 60);
    const staleCutoff = Date.now() - staleMinutes * 60 * 1000;

    const latestByEmp: Record<number, typeof recentLocs[number]> = {};
    for (const loc of recentLocs) {
      if (!latestByEmp[loc.employeeId]) {
        latestByEmp[loc.employeeId] = loc;
      }
    }

    const isEmp = req.auth!.userType === 'employee';
    const filteredEmps = isEmp ? allEmps.filter((e) => e.id === req.auth!.id) : allEmps;

    const fleet = filteredEmps.map((emp) => {
      const latest = latestByEmp[emp.id] || null;
      let liveStatus: 'online' | 'stale' | 'offline' = 'offline';
      if (latest) {
        const ts = new Date(latest.recordedAt).getTime();
        if (latest.isTracking && ts >= staleCutoff) {
          liveStatus = 'online';
        } else {
          liveStatus = 'stale';
        }
      }
      return {
        employee: emp,
        latestLocation: latest,
        liveStatus,
      };
    });

    res.json({
      fleet,
      staleThresholdMinutes: staleMinutes,
      updateIntervalSeconds,
      serverTime: new Date().toISOString(),
    });
  } catch (error) {
    console.error('Live locations error:', error);
    res.status(500).json({ error: 'Failed to load live locations.' });
  }
});

router.get('/locations/history/:employeeId', requireAuth, requirePermission('tracking', 'canView'), async (req: AuthRequest, res) => {
  try {
    const employeeId = Number(req.params.employeeId);
    if (req.auth!.userType === 'employee' && req.auth!.id !== employeeId) {
      res.status(403).json({ error: 'You can only view your own route history.' });
      return;
    }

    const date = String(req.query.date ?? todayIso()).trim();
    const rows = await db
      .select()
      .from(employeeLocations)
      .where(eq(employeeLocations.employeeId, employeeId))
      .orderBy(employeeLocations.recordedAt);

    const dayRows = rows.filter((r) => dateInIst(new Date(r.recordedAt)) === date);

    let totalDistanceKm = 0;
    for (let i = 1; i < dayRows.length; i++) {
      totalDistanceKm += haversineKm(
        dayRows[i - 1].latitude,
        dayRows[i - 1].longitude,
        dayRows[i].latitude,
        dayRows[i].longitude,
      );
    }

    res.json({
      employeeId,
      date,
      points: dayRows,
      totalDistanceKm: Number(totalDistanceKm.toFixed(2)),
    });
  } catch (error) {
    console.error('Route history error:', error);
    res.status(500).json({ error: 'Failed to fetch route history.' });
  }
});

// ==================== ATTENDANCE MANAGEMENT ====================
const ATTENDANCE_STATUSES = [
  'Present',
  'Absent',
  'Half Day',
  'Late',
  'Leave',
  'Holiday',
] as const;

interface AttendancePolicy {
  workStartTime: string;
  workEndTime: string;
  graceMinutes: number;
  earlyGraceMinutes: number;
  halfDayHours: number;
}

async function loadAttendancePolicy(): Promise<AttendancePolicy> {
  const [attSetting] = await db
    .select()
    .from(appSettings)
    .where(eq(appSettings.settingKey, 'attendance'))
    .limit(1);
  const v = attSetting?.settingValue ?? {};
  return {
    workStartTime: String(v['workStartTime'] ?? '09:30'),
    workEndTime: String(v['workEndTime'] ?? '18:30'),
    graceMinutes: Number.isFinite(Number(v['graceMinutes'])) ? Number(v['graceMinutes']) : 15,
    earlyGraceMinutes: Number.isFinite(Number(v['earlyGraceMinutes'])) ? Number(v['earlyGraceMinutes']) : 15,
    halfDayHours: Number.isFinite(Number(v['halfDayHours'])) ? Number(v['halfDayHours']) : 4.5,
  };
}

function isValidTimeStr(t: string): boolean {
  return /^\d{2}:\d{2}$/.test(t);
}

function computeWorkingHours(checkInTime: string, checkOutTime: string): number {
  if (!isValidTimeStr(checkInTime) || !isValidTimeStr(checkOutTime)) return 0;
  const diff = timeToMinutes(checkOutTime) - timeToMinutes(checkInTime);
  if (diff <= 0) return 0;
  return Number((diff / 60).toFixed(2));
}

function computeLateInfo(checkInTime: string, policy: AttendancePolicy): { isLate: boolean; lateMinutes: number } {
  if (!isValidTimeStr(checkInTime)) return { isLate: false, lateMinutes: 0 };
  const threshold = timeToMinutes(policy.workStartTime) + policy.graceMinutes;
  const actual = timeToMinutes(checkInTime);
  if (actual > threshold) {
    return { isLate: true, lateMinutes: actual - timeToMinutes(policy.workStartTime) };
  }
  return { isLate: false, lateMinutes: 0 };
}

function computeEarlyInfo(checkOutTime: string, policy: AttendancePolicy): { isEarlyCheckout: boolean; earlyMinutes: number } {
  if (!isValidTimeStr(checkOutTime)) return { isEarlyCheckout: false, earlyMinutes: 0 };
  const endMins = timeToMinutes(policy.workEndTime);
  const threshold = endMins - policy.earlyGraceMinutes;
  const actual = timeToMinutes(checkOutTime);
  if (actual < threshold) {
    return { isEarlyCheckout: true, earlyMinutes: endMins - actual };
  }
  return { isEarlyCheckout: false, earlyMinutes: 0 };
}

function normalizeOptionalCoord(v: unknown): number | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const num = Number(v);
  return Number.isFinite(num) ? num : (NaN as number);
}

function safeDateStr(d: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : todayIso();
}

function safeMonthStr(m: string): string {
  return /^\d{4}-\d{2}$/.test(m) ? m : todayIso().slice(0, 7);
}

function datesInRange(fromDate: string, toDate: string): string[] {
  const out: string[] = [];
  const start = new Date(`${fromDate}T00:00:00Z`);
  const end = new Date(`${toDate}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return out;
  const cur = new Date(start);
  let guard = 0;
  while (cur <= end && guard < 370) {
    out.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
    guard++;
  }
  return out;
}

async function buildAttendanceSnapshot(params: {
  isEmp: boolean;
  authUserId: number;
  month: string;
  date: string;
  employeeId: number | null;
  department: string;
  statusFilter: string;
  search: string;
}) {
  const [allAtt, allEmps, allPacs, allHolidays, allApprovedLeaves, policy] = await Promise.all([
    params.isEmp
      ? db
          .select()
          .from(attendance)
          .where(eq(attendance.employeeId, params.authUserId))
          .orderBy(desc(attendance.attendanceDate), desc(attendance.id))
      : db
          .select()
          .from(attendance)
          .orderBy(desc(attendance.attendanceDate), desc(attendance.id)),
    db
      .select({
        id: employees.id,
        name: employees.name,
        employeeCode: employees.employeeCode,
        department: employees.department,
        designation: employees.designation,
        status: employees.status,
        pacsId: employees.pacsId,
      })
      .from(employees)
      .orderBy(asc(employees.name)),
    db
      .select({ id: customers.id, customerCode: customers.customerCode, name: customers.name })
      .from(customers),
    db.select().from(holidays).orderBy(asc(holidays.holidayDate)),
    db.select().from(leaveRequests).where(eq(leaveRequests.status, 'Approved')),
    loadAttendancePolicy(),
  ]);

  const pacsMap: Record<number, { code: string; name: string }> = {};
  for (const p of allPacs) pacsMap[p.id] = { code: p.customerCode, name: p.name };

  const empMap: Record<number, { name: string; code: string; dept: string; designation: string; status: string; pacsId: number | null }> = {};
  for (const e of allEmps) {
    empMap[e.id] = {
      name: e.name,
      code: e.employeeCode,
      dept: e.department ?? '',
      designation: e.designation ?? '',
      status: e.status ?? 'active',
      pacsId: e.pacsId ?? null,
    };
  }

  const holidayByDate: Record<string, typeof holidays.$inferSelect> = {};
  for (const h of allHolidays) holidayByDate[h.holidayDate] = h;

  const accessibleEmps = allEmps.filter((e) => {
    if (params.isEmp) return e.id === params.authUserId;
    if (e.status !== 'active') return false;
    if (params.employeeId && e.id !== params.employeeId) return false;
    if (params.department && (e.department ?? '').trim().toLowerCase() !== params.department.toLowerCase()) return false;
    return true;
  });

  const departments = Array.from(
    new Set(allEmps.map((e) => (e.department ?? '').trim()).filter(Boolean)),
  ).sort((a, b) => a.localeCompare(b));

  const enrichedAll = allAtt.map((a) => {
    const resolvedPacsId = a.pacsId ?? empMap[a.employeeId]?.pacsId ?? null;
    const pacs = resolvedPacsId ? pacsMap[resolvedPacsId] : undefined;
    return {
      ...a,
      employeeName: empMap[a.employeeId]?.name || 'Unknown',
      employeeCode: empMap[a.employeeId]?.code || '',
      department: empMap[a.employeeId]?.dept || '',
      designation: empMap[a.employeeId]?.designation || '',
      pacsId: resolvedPacsId,
      pacsCode: pacs?.code ?? '',
      pacsName: pacs?.name ?? '',
    };
  });

  // Leave lookup helper: employeeId -> YYYY-MM-DD -> leaveType
  const leaveMap = new Map<string, string>();
  for (const lv of allApprovedLeaves) {
    if (params.isEmp && lv.employeeId !== params.authUserId) continue;
    for (const d of datesInRange(lv.fromDate, lv.toDate)) {
      leaveMap.set(`${lv.employeeId}:${d}`, lv.leaveType);
    }
  }

  // Monthly filtered log records (matching month, employeeId, department, status, search)
  const monthRowsUnfiltered = enrichedAll.filter((a) => {
    if (params.month && !a.attendanceDate.startsWith(params.month)) return false;
    if (params.employeeId && a.employeeId !== params.employeeId) return false;
    if (params.department && a.department.trim().toLowerCase() !== params.department.toLowerCase()) return false;
    return true;
  });

  const filteredLog = monthRowsUnfiltered.filter((a) => {
    if (params.statusFilter) {
      if (params.statusFilter === 'Late') {
        if (a.status !== 'Late' && !a.isLate) return false;
      } else if (a.status !== params.statusFilter) {
        return false;
      }
    }
    if (
      params.search &&
      !`${a.employeeName} ${a.employeeCode} ${a.department} ${a.attendanceDate} ${a.status} ${a.notes}`
        .toLowerCase()
        .includes(params.search.toLowerCase())
    ) {
      return false;
    }
    return true;
  });

  // Summary counts for the month
  const summary = {
    present: 0,
    late: 0,
    halfDay: 0,
    absent: 0,
    leave: 0,
    holiday: 0,
    earlyCheckout: 0,
    totalHours: 0,
    avgHours: 0,
    recordsCount: monthRowsUnfiltered.length,
  };
  let hoursEntries = 0;
  for (const r of monthRowsUnfiltered) {
    if (r.status === 'Present') summary.present++;
    else if (r.status === 'Late') {
      summary.present++;
      summary.late++;
    } else if (r.status === 'Half Day') summary.halfDay++;
    else if (r.status === 'Absent') summary.absent++;
    else if (r.status === 'Leave') summary.leave++;
    else if (r.status === 'Holiday') summary.holiday++;
    if (r.isLate && r.status !== 'Late') summary.late++;
    if (r.isEarlyCheckout) summary.earlyCheckout++;
    if (r.workingHours > 0) {
      summary.totalHours += r.workingHours;
      hoursEntries++;
    }
  }
  summary.totalHours = Number(summary.totalHours.toFixed(2));
  summary.avgHours = hoursEntries > 0 ? Number((summary.totalHours / hoursEntries).toFixed(2)) : 0;

  // Daily Attendance Board for params.date
  const dailyHoliday = holidayByDate[params.date] || null;
  const dailyRecordByEmp: Record<number, (typeof enrichedAll)[number]> = {};
  for (const r of enrichedAll) {
    if (r.attendanceDate === params.date) {
      dailyRecordByEmp[r.employeeId] = r;
    }
  }

  const dailyBoard = accessibleEmps
    .map((e) => {
      const rec = dailyRecordByEmp[e.id] || null;
      const approvedLeaveType = leaveMap.get(`${e.id}:${params.date}`) || '';
      let resolvedStatus = 'Not Marked';
      if (rec) {
        resolvedStatus = rec.status;
      } else if (dailyHoliday) {
        resolvedStatus = 'Holiday';
      } else if (approvedLeaveType) {
        resolvedStatus = 'Leave';
      }
      return {
        employeeId: e.id,
        employeeName: e.name,
        employeeCode: e.employeeCode,
        department: e.department ?? '',
        designation: e.designation ?? '',
        attendanceDate: params.date,
        recordId: rec?.id ?? null,
        status: resolvedStatus,
        checkInTime: rec?.checkInTime ?? '',
        checkOutTime: rec?.checkOutTime ?? '',
        checkInLat: rec?.checkInLat ?? null,
        checkInLng: rec?.checkInLng ?? null,
        checkOutLat: rec?.checkOutLat ?? null,
        checkOutLng: rec?.checkOutLng ?? null,
        checkInAddress: rec?.checkInAddress ?? '',
        checkOutAddress: rec?.checkOutAddress ?? '',
        workingHours: rec?.workingHours ?? 0,
        isLate: rec?.isLate ?? false,
        lateMinutes: rec?.lateMinutes ?? 0,
        isEarlyCheckout: rec?.isEarlyCheckout ?? false,
        earlyMinutes: rec?.earlyMinutes ?? 0,
        isCorrected: rec?.isCorrected ?? false,
        updatedBy: rec?.updatedBy ?? '',
        pacsId: rec?.pacsId ?? e.pacsId ?? null,
        pacsCode: rec?.pacsCode || (e.pacsId ? pacsMap[e.pacsId]?.code ?? '' : ''),
        pacsName: rec?.pacsName || (e.pacsId ? pacsMap[e.pacsId]?.name ?? '' : ''),
        notes: rec?.notes || (approvedLeaveType ? `Approved ${approvedLeaveType} Leave` : dailyHoliday ? dailyHoliday.name : ''),
        leaveType: approvedLeaveType,
      };
    })
    .filter((row) => {
      if (params.statusFilter) {
        if (params.statusFilter === 'Late') {
          if (row.status !== 'Late' && !row.isLate) return false;
        } else if (row.status !== params.statusFilter) {
          return false;
        }
      }
      if (
        params.search &&
        !`${row.employeeName} ${row.employeeCode} ${row.department} ${row.status} ${row.notes}`
          .toLowerCase()
          .includes(params.search.toLowerCase())
      ) {
        return false;
      }
      return true;
    });

  const dailyCounts = {
    totalEmployees: accessibleEmps.length,
    present: 0,
    late: 0,
    halfDay: 0,
    absent: 0,
    leave: 0,
    holiday: 0,
    notMarked: 0,
    earlyCheckout: 0,
    totalHours: 0,
  };
  for (const e of accessibleEmps) {
    const rec = dailyRecordByEmp[e.id] || null;
    const approvedLeaveType = leaveMap.get(`${e.id}:${params.date}`) || '';
    const st = rec ? rec.status : dailyHoliday ? 'Holiday' : approvedLeaveType ? 'Leave' : 'Not Marked';
    if (st === 'Present') dailyCounts.present++;
    else if (st === 'Late') {
      dailyCounts.present++;
      dailyCounts.late++;
    } else if (st === 'Half Day') dailyCounts.halfDay++;
    else if (st === 'Absent') dailyCounts.absent++;
    else if (st === 'Leave') dailyCounts.leave++;
    else if (st === 'Holiday') dailyCounts.holiday++;
    else dailyCounts.notMarked++;

    if (rec?.isLate && st !== 'Late') dailyCounts.late++;
    if (rec?.isEarlyCheckout) dailyCounts.earlyCheckout++;
    if (rec?.workingHours) dailyCounts.totalHours += rec.workingHours;
  }
  dailyCounts.totalHours = Number(dailyCounts.totalHours.toFixed(2));

  // Monthly employee-wise summary
  const monthlySummary = accessibleEmps.map((e) => {
    const empRows = monthRowsUnfiltered.filter((r) => r.employeeId === e.id);
    let present = 0;
    let late = 0;
    let halfDay = 0;
    let absent = 0;
    let leave = 0;
    let holiday = 0;
    let earlyCheckout = 0;
    let totalHours = 0;
    let workedCount = 0;

    for (const r of empRows) {
      if (r.status === 'Present') present++;
      else if (r.status === 'Late') {
        present++;
        late++;
      } else if (r.status === 'Half Day') halfDay++;
      else if (r.status === 'Absent') absent++;
      else if (r.status === 'Leave') leave++;
      else if (r.status === 'Holiday') holiday++;
      if (r.isLate && r.status !== 'Late') late++;
      if (r.isEarlyCheckout) earlyCheckout++;
      if (r.workingHours > 0) {
        totalHours += r.workingHours;
        workedCount++;
      }
    }

    // Count approved leave dates in this month that don't already have an attendance record
    const existingDates = new Set(empRows.map((r) => r.attendanceDate));
    const [yr, mo] = params.month.split('-').map(Number);
    const dim = yr && mo ? new Date(yr, mo, 0).getDate() : 30;
    for (let d = 1; d <= dim; d++) {
      const ds = `${params.month}-${String(d).padStart(2, '0')}`;
      if (!existingDates.has(ds)) {
        if (holidayByDate[ds]) holiday++;
        else if (leaveMap.has(`${e.id}:${ds}`)) leave++;
      }
    }

    const totalHoursRounded = Number(totalHours.toFixed(2));
    const avgHours = workedCount > 0 ? Number((totalHours / workedCount).toFixed(2)) : 0;
    const denom = present + halfDay + absent;
    const attendanceRate = denom > 0 ? Math.round(((present + halfDay * 0.5) / denom) * 100) : 0;

    return {
      employeeId: e.id,
      employeeName: e.name,
      employeeCode: e.employeeCode,
      department: e.department ?? '',
      present,
      late,
      halfDay,
      absent,
      leave,
      holiday,
      earlyCheckout,
      totalHours: totalHoursRounded,
      avgHours,
      attendanceRate,
    };
  });

  // Calendar day summaries for the selected month
  const [yr, mo] = params.month.split('-').map(Number);
  const daysInMonth = yr && mo ? new Date(yr, mo, 0).getDate() : 30;
  const calendarDays = Array.from({ length: daysInMonth }, (_, i) => {
    const ds = `${params.month}-${String(i + 1).padStart(2, '0')}`;
    const dayRows = monthRowsUnfiltered.filter((r) => r.attendanceDate === ds);
    const hol = holidayByDate[ds] || null;
    let present = 0;
    let late = 0;
    let halfDay = 0;
    let absent = 0;
    let leave = 0;
    let holiday = 0;
    let earlyCheckout = 0;

    const coveredEmpIds = new Set<number>();
    for (const r of dayRows) {
      coveredEmpIds.add(r.employeeId);
      if (r.status === 'Present') present++;
      else if (r.status === 'Late') {
        present++;
        late++;
      } else if (r.status === 'Half Day') halfDay++;
      else if (r.status === 'Absent') absent++;
      else if (r.status === 'Leave') leave++;
      else if (r.status === 'Holiday') holiday++;
      if (r.isLate && r.status !== 'Late') late++;
      if (r.isEarlyCheckout) earlyCheckout++;
    }

    for (const e of accessibleEmps) {
      if (!coveredEmpIds.has(e.id) && leaveMap.has(`${e.id}:${ds}`) && !hol) {
        leave++;
      }
    }

    return {
      date: ds,
      holidayName: hol?.name || '',
      holidayType: hol?.holidayType || '',
      present,
      late,
      halfDay,
      absent,
      leave,
      holiday,
      earlyCheckout,
      totalRecords: dayRows.length,
    };
  });

  const monthHolidays = allHolidays.filter((h) => h.holidayDate.startsWith(params.month));
  const monthLeaves = allApprovedLeaves
    .filter((lv) => {
      if (params.isEmp && lv.employeeId !== params.authUserId) return false;
      const monthStart = `${params.month}-01`;
      const monthEnd = `${params.month}-${String(daysInMonth).padStart(2, '0')}`;
      return lv.fromDate <= monthEnd && lv.toDate >= monthStart;
    })
    .map((lv) => ({
      ...lv,
      employeeName: empMap[lv.employeeId]?.name || 'Unknown',
      employeeCode: empMap[lv.employeeId]?.code || '',
    }));

  return {
    attendance: filteredLog,
    total: filteredLog.length,
    summary,
    dailyBoard,
    dailyCounts,
    dailyHoliday,
    monthlySummary,
    calendarDays,
    holidays: monthHolidays,
    allHolidays,
    approvedLeaves: monthLeaves,
    departments,
    settings: policy,
    serverToday: todayIso(),
    serverTime: nowTime(),
  };
}

router.get('/attendance', requireAuth, requirePermission('attendance', 'canView'), async (req: AuthRequest, res) => {
  try {
    const isEmp = req.auth!.userType === 'employee';
    const month = safeMonthStr(String(req.query.month ?? '').trim());
    const date = safeDateStr(String(req.query.date ?? '').trim());
    const employeeId = req.query.employeeId ? Number(req.query.employeeId) : null;
    const department = String(req.query.department ?? '').trim();
    const statusFilter = String(req.query.status ?? '').trim();
    const search = String(req.query.search ?? '').trim();

    const data = await buildAttendanceSnapshot({
      isEmp,
      authUserId: req.auth!.id,
      month,
      date,
      employeeId: employeeId && Number.isInteger(employeeId) ? employeeId : null,
      department,
      statusFilter,
      search,
    });

    res.json(data);
  } catch (error) {
    console.error('List attendance error:', error);
    res.status(500).json({ error: 'Failed to load attendance records from database.' });
  }
});

router.post('/attendance/check-in', requireAuth, async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      employeeId: z.coerce.number().int().positive().optional(),
      pacsId: z.coerce.number().int().positive().nullable().optional(),
      latitude: z.preprocess(normalizeOptionalCoord, z.number().min(-90).max(90).nullable().optional()),
      longitude: z.preprocess(normalizeOptionalCoord, z.number().min(-180).max(180).nullable().optional()),
      accuracy: z.preprocess(normalizeOptionalCoord, z.number().min(0).max(100000).nullable().optional()),
      gpsStatus: z.enum(['captured', 'denied', 'unavailable', 'timeout', '']).optional().default(''),
      addressLabel: z.string().trim().max(300).optional().default(''),
      notes: z.string().trim().max(400).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid check-in payload.' });
      return;
    }

    const lat = parsed.data.latitude ?? null;
    const lng = parsed.data.longitude ?? null;
    if ((lat === null) !== (lng === null)) {
      res.status(400).json({ error: 'Provide both GPS latitude and longitude, or neither.' });
      return;
    }

    const empId = req.auth!.userType === 'employee' ? req.auth!.id : parsed.data.employeeId;
    if (!empId) {
      res.status(400).json({ error: 'Please select an employee to check in.' });
      return;
    }

    // Verify employee exists & is active
    const [emp] = await db.select().from(employees).where(eq(employees.id, empId)).limit(1);
    if (!emp) {
      res.status(404).json({ error: 'Employee not found.' });
      return;
    }
    if (emp.status !== 'active') {
      res.status(400).json({ error: 'Cannot check in an inactive employee.' });
      return;
    }

    // Authoritative server-side date & time
    const today = todayIso();
    const checkInTime = nowTime();

    const policy = await loadAttendancePolicy();
    const { isLate, lateMinutes } = computeLateInfo(checkInTime, policy);
    const initialStatus = isLate ? 'Late' : 'Present';

    const [existing] = await db
      .select()
      .from(attendance)
      .where(and(eq(attendance.employeeId, empId), eq(attendance.attendanceDate, today)))
      .limit(1);

    if (existing && existing.checkInTime) {
      res.status(409).json({
        error: `Duplicate check-in prevented: ${emp.name} already checked in today at ${existing.checkInTime}.`,
      });
      return;
    }

    const accuracy = lat !== null && parsed.data.accuracy != null ? Number(parsed.data.accuracy.toFixed(1)) : null;
    const gpsStatus = lat !== null ? 'captured' : parsed.data.gpsStatus || 'unavailable';

    const effectivePacsId = parsed.data.pacsId !== undefined ? parsed.data.pacsId : (emp.pacsId ?? null);

    const [record] = existing
      ? await db
          .update(attendance)
          .set({
            checkInTime,
            checkInLat: lat,
            checkInLng: lng,
            checkInAccuracy: accuracy,
            checkInGpsStatus: gpsStatus,
            checkInAddress: parsed.data.addressLabel,
            isLate,
            lateMinutes,
            status: initialStatus,
            pacsId: effectivePacsId ?? existing.pacsId ?? null,
            notes: parsed.data.notes || existing.notes,
            updatedBy: req.auth!.name,
            updatedAt: new Date(),
          })
          .where(eq(attendance.id, existing.id))
          .returning()
      : await db
          .insert(attendance)
          .values({
            employeeId: empId,
            attendanceDate: today,
            checkInTime,
            checkInLat: lat,
            checkInLng: lng,
            checkInAccuracy: accuracy,
            checkInGpsStatus: gpsStatus,
            checkInAddress: parsed.data.addressLabel,
            isLate,
            lateMinutes,
            status: initialStatus,
            pacsId: effectivePacsId,
            notes: parsed.data.notes,
            updatedBy: req.auth!.name,
          })
          .returning();

    if (lat != null && lng != null) {
      await db.insert(employeeLocations).values({
        employeeId: empId,
        latitude: lat,
        longitude: lng,
        accuracy,
        isTracking: false, // event-only capture during permitted attendance action
        addressLabel: parsed.data.addressLabel || 'Attendance Check-In',
      });
    }

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'CHECK_IN',
      entityType: 'attendance',
      entityId: record.id,
      details: `${emp.name} checked in on ${today} at ${checkInTime}${isLate ? ` (Late by ${lateMinutes}m)` : ''}${lat != null ? ` GPS ${lat.toFixed(5)},${lng!.toFixed(5)}` : ''}`,
      ipAddress: req.ip ?? '',
    });

    res.status(201).json({ record, serverDate: today, serverTime: checkInTime });
  } catch (error) {
    console.error('Check-in error:', error);
    res.status(500).json({ error: 'Failed to record check-in.' });
  }
});

router.post('/attendance/check-out', requireAuth, async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      employeeId: z.coerce.number().int().positive().optional(),
      latitude: z.preprocess(normalizeOptionalCoord, z.number().min(-90).max(90).nullable().optional()),
      longitude: z.preprocess(normalizeOptionalCoord, z.number().min(-180).max(180).nullable().optional()),
      accuracy: z.preprocess(normalizeOptionalCoord, z.number().min(0).max(100000).nullable().optional()),
      gpsStatus: z.enum(['captured', 'denied', 'unavailable', 'timeout', '']).optional().default(''),
      addressLabel: z.string().trim().max(300).optional().default(''),
      notes: z.string().trim().max(400).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid check-out payload.' });
      return;
    }

    const lat = parsed.data.latitude ?? null;
    const lng = parsed.data.longitude ?? null;
    if ((lat === null) !== (lng === null)) {
      res.status(400).json({ error: 'Provide both GPS latitude and longitude, or neither.' });
      return;
    }

    const empId = req.auth!.userType === 'employee' ? req.auth!.id : parsed.data.employeeId;
    if (!empId) {
      res.status(400).json({ error: 'Please select an employee to check out.' });
      return;
    }

    const [emp] = await db.select().from(employees).where(eq(employees.id, empId)).limit(1);
    if (!emp) {
      res.status(404).json({ error: 'Employee not found.' });
      return;
    }

    // Authoritative server-side date & time
    const today = todayIso();
    const checkOutTime = nowTime();

    const [existing] = await db
      .select()
      .from(attendance)
      .where(and(eq(attendance.employeeId, empId), eq(attendance.attendanceDate, today)))
      .limit(1);

    if (!existing || !existing.checkInTime) {
      res.status(400).json({ error: `Check-out denied: ${emp.name} has not checked in today.` });
      return;
    }
    if (existing.checkOutTime) {
      res.status(409).json({
        error: `Already checked out today at ${existing.checkOutTime}. Contact an Admin if a correction is needed.`,
      });
      return;
    }

    const policy = await loadAttendancePolicy();
    const workingHours = computeWorkingHours(existing.checkInTime, checkOutTime);
    const { isEarlyCheckout, earlyMinutes } = computeEarlyInfo(checkOutTime, policy);
    const status =
      workingHours < policy.halfDayHours
        ? 'Half Day'
        : existing.isLate
          ? 'Late'
          : 'Present';

    const accuracy = lat !== null && parsed.data.accuracy != null ? Number(parsed.data.accuracy.toFixed(1)) : null;
    const gpsStatus = lat !== null ? 'captured' : parsed.data.gpsStatus || 'unavailable';

    const [record] = await db
      .update(attendance)
      .set({
        checkOutTime,
        checkOutLat: lat,
        checkOutLng: lng,
        checkOutAccuracy: accuracy,
        checkOutGpsStatus: gpsStatus,
        checkOutAddress: parsed.data.addressLabel,
        workingHours,
        isEarlyCheckout,
        earlyMinutes,
        status,
        notes: parsed.data.notes ? (existing.notes ? `${existing.notes} | ${parsed.data.notes}` : parsed.data.notes) : existing.notes,
        updatedBy: req.auth!.name,
        updatedAt: new Date(),
      })
      .where(eq(attendance.id, existing.id))
      .returning();

    if (lat != null && lng != null) {
      await db.insert(employeeLocations).values({
        employeeId: empId,
        latitude: lat,
        longitude: lng,
        accuracy,
        isTracking: false, // event-only capture during permitted attendance action
        addressLabel: parsed.data.addressLabel || 'Attendance Check-Out',
      });
    }

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'CHECK_OUT',
      entityType: 'attendance',
      entityId: record.id,
      details: `${emp.name} checked out on ${today} at ${checkOutTime} (${workingHours}h, ${status}${isEarlyCheckout ? `, Early by ${earlyMinutes}m` : ''})`,
      ipAddress: req.ip ?? '',
    });

    res.json({ record, serverDate: today, serverTime: checkOutTime });
  } catch (error) {
    console.error('Check-out error:', error);
    res.status(500).json({ error: 'Failed to record check-out.' });
  }
});

router.post('/attendance/mark', requireAuth, requireAdminOrManager, async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      employeeId: z.coerce.number().int().positive(),
      pacsId: z.coerce.number().int().positive().nullable().optional(),
      attendanceDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Attendance date must be YYYY-MM-DD.'),
      status: z.enum(ATTENDANCE_STATUSES),
      checkInTime: z.string().trim().max(12).optional().default(''),
      checkOutTime: z.string().trim().max(12).optional().default(''),
      workingHours: z.coerce.number().min(0).max(24).optional(),
      notes: z.string().trim().max(500).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid attendance entry.' });
      return;
    }

    if (parsed.data.checkInTime && parsed.data.checkOutTime) {
      if (timeToMinutes(parsed.data.checkOutTime) < timeToMinutes(parsed.data.checkInTime)) {
        res.status(400).json({ error: 'Check-out time cannot be earlier than check-in time.' });
        return;
      }
    }

    const [emp] = await db.select().from(employees).where(eq(employees.id, parsed.data.employeeId)).limit(1);
    if (!emp) {
      res.status(404).json({ error: 'Employee not found.' });
      return;
    }

    const [existing] = await db
      .select()
      .from(attendance)
      .where(and(eq(attendance.employeeId, parsed.data.employeeId), eq(attendance.attendanceDate, parsed.data.attendanceDate)))
      .limit(1);

    const policy = await loadAttendancePolicy();
    const isOffDay = ['Absent', 'Leave', 'Holiday'].includes(parsed.data.status);
    const checkInTime = isOffDay ? '' : parsed.data.checkInTime;
    const checkOutTime = isOffDay ? '' : parsed.data.checkOutTime;
    const workingHours = isOffDay
      ? 0
      : checkInTime && checkOutTime
        ? computeWorkingHours(checkInTime, checkOutTime)
        : parsed.data.workingHours ?? 0;

    const lateInfo = isOffDay ? { isLate: false, lateMinutes: 0 } : computeLateInfo(checkInTime, policy);
    const isLate = parsed.data.status === 'Late' ? true : lateInfo.isLate;
    const earlyInfo = isOffDay ? { isEarlyCheckout: false, earlyMinutes: 0 } : computeEarlyInfo(checkOutTime, policy);

    const [record] = await db
      .insert(attendance)
      .values({
        employeeId: parsed.data.employeeId,
        attendanceDate: parsed.data.attendanceDate,
        status: parsed.data.status,
        checkInTime,
        checkOutTime,
        workingHours,
        isLate,
        lateMinutes: lateInfo.lateMinutes,
        isEarlyCheckout: earlyInfo.isEarlyCheckout,
        earlyMinutes: earlyInfo.earlyMinutes,
        isCorrected: Boolean(existing),
        pacsId: parsed.data.pacsId !== undefined ? parsed.data.pacsId : (existing?.pacsId ?? emp.pacsId ?? null),
        updatedBy: req.auth!.name,
        notes: parsed.data.notes,
      })
      .onConflictDoUpdate({
        target: [attendance.employeeId, attendance.attendanceDate],
        set: {
          status: parsed.data.status,
          checkInTime,
          checkOutTime,
          workingHours,
          isLate,
          lateMinutes: lateInfo.lateMinutes,
          isEarlyCheckout: earlyInfo.isEarlyCheckout,
          earlyMinutes: earlyInfo.earlyMinutes,
          isCorrected: true,
          pacsId: parsed.data.pacsId !== undefined ? parsed.data.pacsId : (existing?.pacsId ?? emp.pacsId ?? null),
          updatedBy: req.auth!.name,
          notes: parsed.data.notes,
          updatedAt: new Date(),
        },
      })
      .returning();

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: existing ? 'CORRECT_ATTENDANCE' : 'MARK_ATTENDANCE',
      entityType: 'attendance',
      entityId: record.id,
      details: existing
        ? `Corrected ${emp.name} (${parsed.data.attendanceDate}): ${existing.status} -> ${record.status}, in ${existing.checkInTime || '-'} -> ${record.checkInTime || '-'}, out ${existing.checkOutTime || '-'} -> ${record.checkOutTime || '-'}, hours ${existing.workingHours} -> ${record.workingHours}. Note: ${record.notes || 'None'}`
        : `Marked ${emp.name} (${parsed.data.attendanceDate}) as ${record.status} (${record.workingHours}h). Note: ${record.notes || 'None'}`,
      ipAddress: req.ip ?? '',
    });

    res.json({ record });
  } catch (error) {
    console.error('Mark attendance error:', error);
    res.status(500).json({ error: 'Failed to mark attendance.' });
  }
});

router.put('/attendance/:id', requireAuth, requireAdminOrManager, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid attendance record ID.' });
      return;
    }

    const [existing] = await db.select().from(attendance).where(eq(attendance.id, id)).limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Attendance record not found.' });
      return;
    }

    const schema = z.object({
      status: z.enum(ATTENDANCE_STATUSES),
      pacsId: z.coerce.number().int().positive().nullable().optional(),
      checkInTime: z.string().trim().max(12).optional().default(''),
      checkOutTime: z.string().trim().max(12).optional().default(''),
      workingHours: z.coerce.number().min(0).max(24).optional(),
      notes: z.string().trim().max(500).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid attendance update.' });
      return;
    }

    if (parsed.data.checkInTime && parsed.data.checkOutTime) {
      if (timeToMinutes(parsed.data.checkOutTime) < timeToMinutes(parsed.data.checkInTime)) {
        res.status(400).json({ error: 'Check-out time cannot be earlier than check-in time.' });
        return;
      }
    }

    const policy = await loadAttendancePolicy();
    const isOffDay = ['Absent', 'Leave', 'Holiday'].includes(parsed.data.status);
    const checkInTime = isOffDay ? '' : parsed.data.checkInTime;
    const checkOutTime = isOffDay ? '' : parsed.data.checkOutTime;
    const workingHours = isOffDay
      ? 0
      : checkInTime && checkOutTime
        ? computeWorkingHours(checkInTime, checkOutTime)
        : parsed.data.workingHours ?? existing.workingHours;

    const lateInfo = isOffDay ? { isLate: false, lateMinutes: 0 } : computeLateInfo(checkInTime, policy);
    const isLate = parsed.data.status === 'Late' ? true : lateInfo.isLate;
    const earlyInfo = isOffDay ? { isEarlyCheckout: false, earlyMinutes: 0 } : computeEarlyInfo(checkOutTime, policy);

    const [updated] = await db
      .update(attendance)
      .set({
        status: parsed.data.status,
        checkInTime,
        checkOutTime,
        workingHours,
        isLate,
        lateMinutes: lateInfo.lateMinutes,
        isEarlyCheckout: earlyInfo.isEarlyCheckout,
        earlyMinutes: earlyInfo.earlyMinutes,
        isCorrected: true,
        pacsId: parsed.data.pacsId !== undefined ? parsed.data.pacsId : existing.pacsId,
        updatedBy: req.auth!.name,
        notes: parsed.data.notes,
        updatedAt: new Date(),
      })
      .where(eq(attendance.id, id))
      .returning();

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'CORRECT_ATTENDANCE',
      entityType: 'attendance',
      entityId: updated.id,
      details: `Admin corrected #${id} (${updated.attendanceDate}): ${existing.status} -> ${updated.status}, in ${existing.checkInTime || '-'} -> ${updated.checkInTime || '-'}, out ${existing.checkOutTime || '-'} -> ${updated.checkOutTime || '-'}, hours ${existing.workingHours} -> ${updated.workingHours}. Reason: ${updated.notes || 'None'}`,
      ipAddress: req.ip ?? '',
    });

    res.json({ record: updated });
  } catch (error) {
    console.error('Update attendance error:', error);
    res.status(500).json({ error: 'Failed to update attendance record.' });
  }
});

router.post('/attendance/mark-absent-bulk', requireAuth, requireAdminOrManager, async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      attendanceDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD.'),
      notes: z.string().trim().max(400).optional().default('Auto-marked absent'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid date.' });
      return;
    }

    const date = parsed.data.attendanceDate;
    const [hol] = await db.select().from(holidays).where(eq(holidays.holidayDate, date)).limit(1);
    if (hol) {
      res.status(400).json({ error: `${date} is a holiday (${hol.name}). Cannot bulk-mark employees absent.` });
      return;
    }

    const [activeEmps, existingAtt, approvedLeaves] = await Promise.all([
      db.select({ id: employees.id }).from(employees).where(eq(employees.status, 'active')),
      db.select({ employeeId: attendance.employeeId }).from(attendance).where(eq(attendance.attendanceDate, date)),
      db.select().from(leaveRequests).where(eq(leaveRequests.status, 'Approved')),
    ]);

    const covered = new Set(existingAtt.map((a) => a.employeeId));
    for (const lv of approvedLeaves) {
      if (lv.fromDate <= date && lv.toDate >= date) {
        covered.add(lv.employeeId);
      }
    }

    const targets = activeEmps.filter((e) => !covered.has(e.id));
    if (targets.length === 0) {
      res.json({ markedCount: 0, message: 'All active employees already have attendance or approved leave for this date.' });
      return;
    }

    await db.insert(attendance).values(
      targets.map((e) => ({
        employeeId: e.id,
        attendanceDate: date,
        status: 'Absent',
        workingHours: 0,
        isCorrected: true,
        updatedBy: req.auth!.name,
        notes: parsed.data.notes,
      })),
    );

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'BULK_MARK_ABSENT',
      entityType: 'attendance',
      entityId: date,
      details: `Marked ${targets.length} unmarked active employee(s) as Absent for ${date}`,
      ipAddress: req.ip ?? '',
    });

    res.json({ markedCount: targets.length });
  } catch (error) {
    console.error('Bulk mark absent error:', error);
    res.status(500).json({ error: 'Failed to mark absent employees.' });
  }
});

router.post('/attendance/sync-leaves', requireAuth, requireAdminOrManager, async (req: AuthRequest, res) => {
  try {
    const month = safeMonthStr(String(req.body?.month ?? '').trim());
    const [yr, mo] = month.split('-').map(Number);
    const dim = yr && mo ? new Date(yr, mo, 0).getDate() : 30;
    const monthStart = `${month}-01`;
    const monthEnd = `${month}-${String(dim).padStart(2, '0')}`;

    const [approvedLeaves, monthAtt] = await Promise.all([
      db.select().from(leaveRequests).where(eq(leaveRequests.status, 'Approved')),
      db.select({ employeeId: attendance.employeeId, attendanceDate: attendance.attendanceDate }).from(attendance),
    ]);

    const existingKeys = new Set(monthAtt.map((a) => `${a.employeeId}:${a.attendanceDate}`));
    const inserts: Array<{
      employeeId: number;
      attendanceDate: string;
      status: string;
      workingHours: number;
      notes: string;
      updatedBy: string;
    }> = [];

    for (const lv of approvedLeaves) {
      if (lv.fromDate > monthEnd || lv.toDate < monthStart) continue;
      for (const d of datesInRange(lv.fromDate, lv.toDate)) {
        if (!d.startsWith(month)) continue;
        const key = `${lv.employeeId}:${d}`;
        if (!existingKeys.has(key)) {
          existingKeys.add(key);
          inserts.push({
            employeeId: lv.employeeId,
            attendanceDate: d,
            status: 'Leave',
            workingHours: 0,
            notes: `Approved ${lv.leaveType} Leave`,
            updatedBy: req.auth!.name,
          });
        }
      }
    }

    if (inserts.length > 0) {
      await db.insert(attendance).values(inserts);
      await logAudit({
        actorType: req.auth!.userType,
        actorId: req.auth!.id,
        actorEmail: req.auth!.email,
        actorName: req.auth!.name,
        action: 'SYNC_LEAVE_ATTENDANCE',
        entityType: 'attendance',
        entityId: month,
        details: `Synced ${inserts.length} approved leave attendance day(s) for ${month}`,
        ipAddress: req.ip ?? '',
      });
    }

    res.json({ syncedCount: inserts.length });
  } catch (error) {
    console.error('Sync leave attendance error:', error);
    res.status(500).json({ error: 'Failed to sync approved leaves.' });
  }
});

// ==================== HOLIDAY MANAGEMENT ====================
router.get('/holidays', requireAuth, requirePermission('attendance', 'canView'), async (req: AuthRequest, res) => {
  try {
    const year = String(req.query.year ?? '').trim();
    const month = String(req.query.month ?? '').trim();
    const rows = await db.select().from(holidays).orderBy(asc(holidays.holidayDate));
    const filtered = rows.filter((h) => {
      if (month && !h.holidayDate.startsWith(month)) return false;
      if (year && !h.holidayDate.startsWith(year)) return false;
      return true;
    });
    res.json({ holidays: filtered, total: filtered.length });
  } catch (error) {
    console.error('List holidays error:', error);
    res.status(500).json({ error: 'Failed to load holidays.' });
  }
});

router.post('/holidays', requireAuth, requireAdminOrManager, async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      holidayDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Holiday date must be YYYY-MM-DD.'),
      name: z.string().trim().min(2, 'Holiday name is required.').max(120),
      description: z.string().trim().max(400).optional().default(''),
      holidayType: z.enum(['Public', 'Company', 'Optional']).optional().default('Public'),
      applyToAttendance: z.boolean().optional().default(false),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid holiday data.' });
      return;
    }

    const [dup] = await db
      .select()
      .from(holidays)
      .where(eq(holidays.holidayDate, parsed.data.holidayDate))
      .limit(1);
    if (dup) {
      res.status(409).json({ error: `A holiday already exists on ${parsed.data.holidayDate} (${dup.name}).` });
      return;
    }

    const [created] = await db
      .insert(holidays)
      .values({
        holidayDate: parsed.data.holidayDate,
        name: parsed.data.name,
        description: parsed.data.description,
        holidayType: parsed.data.holidayType,
        createdBy: req.auth!.name,
      })
      .returning();

    let markedCount = 0;
    if (parsed.data.applyToAttendance) {
      const [activeEmps, existingAtt] = await Promise.all([
        db.select({ id: employees.id }).from(employees).where(eq(employees.status, 'active')),
        db.select({ employeeId: attendance.employeeId }).from(attendance).where(eq(attendance.attendanceDate, created.holidayDate)),
      ]);
      const covered = new Set(existingAtt.map((a) => a.employeeId));
      const targets = activeEmps.filter((e) => !covered.has(e.id));
      if (targets.length > 0) {
        await db.insert(attendance).values(
          targets.map((e) => ({
            employeeId: e.id,
            attendanceDate: created.holidayDate,
            status: 'Holiday',
            workingHours: 0,
            notes: created.name,
            updatedBy: req.auth!.name,
          })),
        );
        markedCount = targets.length;
      }
    }

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'CREATE_HOLIDAY',
      entityType: 'holidays',
      entityId: created.id,
      details: `Added holiday "${created.name}" on ${created.holidayDate} (${created.holidayType})${markedCount ? `, marked ${markedCount} employees` : ''}`,
      ipAddress: req.ip ?? '',
    });

    res.status(201).json({ holiday: created, markedCount });
  } catch (error) {
    console.error('Create holiday error:', error);
    res.status(500).json({ error: 'Failed to create holiday.' });
  }
});

router.delete('/holidays/:id', requireAuth, requireAdminOrManager, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid holiday ID.' });
      return;
    }

    const [deleted] = await db.delete(holidays).where(eq(holidays.id, id)).returning();
    if (!deleted) {
      res.status(404).json({ error: 'Holiday not found.' });
      return;
    }

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'DELETE_HOLIDAY',
      entityType: 'holidays',
      entityId: deleted.id,
      details: `Removed holiday "${deleted.name}" (${deleted.holidayDate})`,
      ipAddress: req.ip ?? '',
    });

    res.json({ deleted });
  } catch (error) {
    console.error('Delete holiday error:', error);
    res.status(500).json({ error: 'Failed to delete holiday.' });
  }
});

// ==================== ATTENDANCE EXCEL EXPORT ====================
router.get('/attendance/export', requireAuth, requirePermission('attendance', 'canView'), async (req: AuthRequest, res) => {
  try {
    const isEmp = req.auth!.userType === 'employee';
    const mode = String(req.query.mode ?? 'log').trim(); // log | daily | monthly
    const month = safeMonthStr(String(req.query.month ?? '').trim());
    const date = safeDateStr(String(req.query.date ?? '').trim());
    const employeeId = req.query.employeeId ? Number(req.query.employeeId) : null;
    const department = String(req.query.department ?? '').trim();
    const statusFilter = String(req.query.status ?? '').trim();
    const search = String(req.query.search ?? '').trim();

    const snap = await buildAttendanceSnapshot({
      isEmp,
      authUserId: req.auth!.id,
      month,
      date,
      employeeId: employeeId && Number.isInteger(employeeId) ? employeeId : null,
      department,
      statusFilter,
      search,
    });

    const wb = new ExcelJS.Workbook();
    wb.creator = 'Call Tracker Management System';
    wb.created = new Date();
    const safeCell = (v: unknown) => neutralizeCsvCell(String(v ?? ''));

    if (mode === 'daily') {
      const ws = wb.addWorksheet(`Daily ${date}`);
      ws.columns = [
        { header: 'Date', key: 'date', width: 14 },
        { header: 'Employee ID', key: 'code', width: 16 },
        { header: 'Employee Name', key: 'name', width: 24 },
        { header: 'Department', key: 'dept', width: 18 },
        { header: 'Check-In', key: 'inTime', width: 12 },
        { header: 'Check-Out', key: 'outTime', width: 12 },
        { header: 'Hours', key: 'hours', width: 10 },
        { header: 'Status', key: 'status', width: 14 },
        { header: 'Late (min)', key: 'late', width: 12 },
        { header: 'Early Out (min)', key: 'early', width: 15 },
        { header: 'Check-In GPS', key: 'inGps', width: 24 },
        { header: 'Check-Out GPS', key: 'outGps', width: 24 },
        { header: 'Notes', key: 'notes', width: 32 },
      ];
      ws.getRow(1).font = { bold: true };
      for (const r of snap.dailyBoard) {
        ws.addRow({
          date: r.attendanceDate,
          code: safeCell(r.employeeCode),
          name: safeCell(r.employeeName),
          dept: safeCell(r.department),
          inTime: r.checkInTime || '-',
          outTime: r.checkOutTime || '-',
          hours: r.workingHours,
          status: r.status,
          late: r.lateMinutes || 0,
          early: r.earlyMinutes || 0,
          inGps: r.checkInLat != null && r.checkInLng != null ? `${r.checkInLat.toFixed(5)}, ${r.checkInLng.toFixed(5)}` : '-',
          outGps: r.checkOutLat != null && r.checkOutLng != null ? `${r.checkOutLat.toFixed(5)}, ${r.checkOutLng.toFixed(5)}` : '-',
          notes: safeCell(r.notes),
        });
      }
    } else if (mode === 'monthly') {
      const ws = wb.addWorksheet(`Monthly ${month}`);
      ws.columns = [
        { header: 'Month', key: 'month', width: 12 },
        { header: 'Employee ID', key: 'code', width: 16 },
        { header: 'Employee Name', key: 'name', width: 24 },
        { header: 'Department', key: 'dept', width: 18 },
        { header: 'Present', key: 'present', width: 10 },
        { header: 'Late', key: 'late', width: 10 },
        { header: 'Half Day', key: 'halfDay', width: 10 },
        { header: 'Absent', key: 'absent', width: 10 },
        { header: 'Leave', key: 'leave', width: 10 },
        { header: 'Holiday', key: 'holiday', width: 10 },
        { header: 'Early Out', key: 'early', width: 11 },
        { header: 'Total Hours', key: 'hours', width: 13 },
        { header: 'Avg Hours', key: 'avg', width: 12 },
        { header: 'Attendance %', key: 'rate', width: 14 },
      ];
      ws.getRow(1).font = { bold: true };
      for (const r of snap.monthlySummary) {
        ws.addRow({
          month,
          code: safeCell(r.employeeCode),
          name: safeCell(r.employeeName),
          dept: safeCell(r.department),
          present: r.present,
          late: r.late,
          halfDay: r.halfDay,
          absent: r.absent,
          leave: r.leave,
          holiday: r.holiday,
          early: r.earlyCheckout,
          hours: r.totalHours,
          avg: r.avgHours,
          rate: `${r.attendanceRate}%`,
        });
      }
    } else {
      const ws = wb.addWorksheet(`Attendance ${month}`);
      ws.columns = [
        { header: 'Date', key: 'date', width: 14 },
        { header: 'Employee ID', key: 'code', width: 16 },
        { header: 'Employee Name', key: 'name', width: 24 },
        { header: 'Department', key: 'dept', width: 18 },
        { header: 'Check-In', key: 'inTime', width: 12 },
        { header: 'Check-Out', key: 'outTime', width: 12 },
        { header: 'Hours', key: 'hours', width: 10 },
        { header: 'Status', key: 'status', width: 14 },
        { header: 'Late (min)', key: 'late', width: 12 },
        { header: 'Early Out (min)', key: 'early', width: 15 },
        { header: 'Check-In GPS', key: 'inGps', width: 24 },
        { header: 'Check-Out GPS', key: 'outGps', width: 24 },
        { header: 'Corrected', key: 'corrected', width: 12 },
        { header: 'Updated By', key: 'updatedBy', width: 20 },
        { header: 'Notes', key: 'notes', width: 32 },
      ];
      ws.getRow(1).font = { bold: true };
      for (const r of snap.attendance) {
        ws.addRow({
          date: r.attendanceDate,
          code: safeCell(r.employeeCode),
          name: safeCell(r.employeeName),
          dept: safeCell(r.department),
          inTime: r.checkInTime || '-',
          outTime: r.checkOutTime || '-',
          hours: r.workingHours,
          status: r.status,
          late: r.lateMinutes || 0,
          early: r.earlyMinutes || 0,
          inGps: r.checkInLat != null && r.checkInLng != null ? `${r.checkInLat.toFixed(5)}, ${r.checkInLng.toFixed(5)}` : '-',
          outGps: r.checkOutLat != null && r.checkOutLng != null ? `${r.checkOutLat.toFixed(5)}, ${r.checkOutLng.toFixed(5)}` : '-',
          corrected: r.isCorrected ? 'Yes' : 'No',
          updatedBy: safeCell(r.updatedBy),
          notes: safeCell(r.notes),
        });
      }
    }

    const buffer = await wb.xlsx.writeBuffer();
    const filename = mode === 'daily' ? `attendance-daily-${date}.xlsx` : mode === 'monthly' ? `attendance-monthly-${month}.xlsx` : `attendance-log-${month}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(Buffer.from(buffer));
  } catch (error) {
    console.error('Export attendance error:', error);
    res.status(500).json({ error: 'Failed to export attendance Excel report.' });
  }
});

// ==================== LEAVE MANAGEMENT ====================
router.get('/leaves', requireAuth, requirePermission('leaves', 'canView'), async (req: AuthRequest, res) => {
  try {
    const isEmp = req.auth!.userType === 'employee';
    const statusFilter = String(req.query.status ?? '').trim();
    const typeFilter = String(req.query.leaveType ?? '').trim();
    const monthFilter = String(req.query.month ?? '').trim(); // YYYY-MM
    const empFilter = req.query.employeeId ? Number(req.query.employeeId) : null;
    const search = String(req.query.search ?? '').trim().toLowerCase();

    const [allLeaves, allEmps, payrollSet] = await Promise.all([
      isEmp
        ? db.select().from(leaveRequests).where(eq(leaveRequests.employeeId, req.auth!.id)).orderBy(desc(leaveRequests.createdAt))
        : db.select().from(leaveRequests).orderBy(desc(leaveRequests.createdAt)),
      db.select({ id: employees.id, name: employees.name, employeeCode: employees.employeeCode, department: employees.department }).from(employees),
      db.select().from(appSettings).where(eq(appSettings.settingKey, 'payroll')).limit(1),
    ]);
    const empMap: Record<number, { name: string; code: string; department: string }> = {};
    for (const e of allEmps) empMap[e.id] = { name: e.name, code: e.employeeCode, department: e.department || '' };

    const defaultCasual = Number(payrollSet[0]?.settingValue?.['defaultCasualLeaves'] ?? 12);
    const defaultSick = Number(payrollSet[0]?.settingValue?.['defaultSickLeaves'] ?? 8);
    const defaultEarned = Number(payrollSet[0]?.settingValue?.['defaultEarnedLeaves'] ?? 15);

    const enrichedAll = allLeaves.map((l) => ({
      ...l,
      employeeName: empMap[l.employeeId]?.name || 'Unknown',
      employeeCode: empMap[l.employeeId]?.code || '',
      department: empMap[l.employeeId]?.department || '',
    }));

    const filtered = enrichedAll.filter((l) => {
      if (statusFilter && l.status !== statusFilter) return false;
      if (typeFilter && l.leaveType !== typeFilter) return false;
      if (empFilter && l.employeeId !== empFilter) return false;
      if (monthFilter) {
        const startsInMonth = l.fromDate.startsWith(monthFilter);
        const endsInMonth = l.toDate.startsWith(monthFilter);
        const spansMonth = l.fromDate <= `${monthFilter}-31` && l.toDate >= `${monthFilter}-01`;
        if (!startsInMonth && !endsInMonth && !spansMonth) return false;
      }
      if (search) {
        const hay = `${l.employeeName} ${l.employeeCode} ${l.leaveType} ${l.reason} ${l.status}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    // Leave balances per employee (current year)
    const currentYear = String(new Date().getFullYear());
    const usedByEmp: Record<number, { Casual: number; Sick: number; Earned: number; Unpaid: number; Other: number }> = {};
    for (const l of allLeaves) {
      if (l.status === 'Approved' && l.fromDate.startsWith(currentYear)) {
        if (!usedByEmp[l.employeeId]) usedByEmp[l.employeeId] = { Casual: 0, Sick: 0, Earned: 0, Unpaid: 0, Other: 0 };
        if (l.leaveType === 'Casual' || l.leaveType === 'Sick' || l.leaveType === 'Earned' || l.leaveType === 'Unpaid') {
          usedByEmp[l.employeeId][l.leaveType] += l.daysCount;
        } else {
          usedByEmp[l.employeeId].Other += l.daysCount;
        }
      }
    }

    const balances = allEmps
      .filter((e) => !isEmp || e.id === req.auth!.id)
      .map((e) => {
        const used = usedByEmp[e.id] || { Casual: 0, Sick: 0, Earned: 0, Unpaid: 0, Other: 0 };
        return {
          employeeId: e.id,
          employeeName: e.name,
          employeeCode: e.employeeCode,
          casualBalance: Math.max(0, defaultCasual - used.Casual),
          sickBalance: Math.max(0, defaultSick - used.Sick),
          earnedBalance: Math.max(0, defaultEarned - used.Earned),
          unpaidUsed: used.Unpaid,
          otherUsed: used.Other,
        };
      });

    const summary = {
      total: filtered.length,
      pending: enrichedAll.filter((l) => l.status === 'Pending').length,
      approved: enrichedAll.filter((l) => l.status === 'Approved').length,
      rejected: enrichedAll.filter((l) => l.status === 'Rejected').length,
      cancelled: enrichedAll.filter((l) => l.status === 'Cancelled').length,
      totalApprovedDays: filtered.filter((l) => l.status === 'Approved').reduce((acc, l) => acc + l.daysCount, 0),
    };

    res.json({ leaves: filtered, balances, summary });
  } catch (error) {
    console.error('List leaves error:', error);
    res.status(500).json({ error: 'Failed to load leave requests.' });
  }
});

router.post('/leaves', requireAuth, requirePermission('leaves', 'canCreate'), async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      employeeId: z.coerce.number().int().positive().optional(),
      leaveType: z.enum(['Casual', 'Sick', 'Earned', 'Unpaid', 'Emergency', 'Other']),
      fromDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'From Date must be YYYY-MM-DD.'),
      toDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'To Date must be YYYY-MM-DD.'),
      reason: z.string().trim().min(2).max(1000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid leave application.' });
      return;
    }

    const empId = req.auth!.userType === 'employee' ? req.auth!.id : parsed.data.employeeId;
    if (!empId) {
      res.status(400).json({ error: 'Please select an employee.' });
      return;
    }

    const d1 = new Date(parsed.data.fromDate);
    const d2 = new Date(parsed.data.toDate);
    if (Number.isNaN(d1.getTime()) || Number.isNaN(d2.getTime()) || d2 < d1) {
      res.status(400).json({ error: 'To Date must be on or after From Date.' });
      return;
    }
    const daysCount = Math.round((d2.getTime() - d1.getTime()) / 86400000) + 1;

    const [created] = await db
      .insert(leaveRequests)
      .values({
        employeeId: empId,
        leaveType: parsed.data.leaveType,
        fromDate: parsed.data.fromDate,
        toDate: parsed.data.toDate,
        daysCount,
        reason: parsed.data.reason,
        status: 'Pending',
      })
      .returning();

    await db.insert(notifications).values({
      recipientType: 'admin',
      title: `New ${created.leaveType} Leave Request`,
      message: `${daysCount} day(s) requested from ${created.fromDate} to ${created.toDate}.`,
      type: 'leave',
      linkModule: 'leaves',
    });

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'APPLY_LEAVE',
      entityType: 'leave_requests',
      entityId: created.id,
      details: `${created.leaveType} leave (${created.fromDate} to ${created.toDate}, ${daysCount}d) for employee #${empId}`,
      ipAddress: req.ip ?? '',
    });

    res.status(201).json({ leave: created });
  } catch (error) {
    console.error('Apply leave error:', error);
    res.status(500).json({ error: 'Failed to submit leave request.' });
  }
});

router.put('/leaves/:id/review', requireAuth, requireAdminOrManager, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid leave request ID.' });
      return;
    }
    const schema = z.object({
      status: z.enum(['Approved', 'Rejected']),
      reviewNote: z.string().trim().max(500).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid review decision.' });
      return;
    }

    const [updated] = await db
      .update(leaveRequests)
      .set({
        status: parsed.data.status,
        reviewedBy: req.auth!.name,
        reviewedAt: new Date(),
        reviewNote: parsed.data.reviewNote,
        updatedAt: new Date(),
      })
      .where(eq(leaveRequests.id, id))
      .returning();

    if (!updated) {
      res.status(404).json({ error: 'Leave request not found.' });
      return;
    }

    await db.insert(notifications).values({
      recipientType: 'employee',
      recipientId: updated.employeeId,
      title: `Leave Request ${updated.status}`,
      message: `Your ${updated.leaveType} leave (${updated.fromDate} to ${updated.toDate}) was ${updated.status.toLowerCase()} by ${req.auth!.name}.`,
      type: 'leave',
      linkModule: 'leaves',
    });

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: `LEAVE_${updated.status.toUpperCase()}`,
      entityType: 'leave_requests',
      entityId: id,
      details: `${updated.status} leave for employee #${updated.employeeId}`,
      ipAddress: req.ip ?? '',
    });

    res.json({ leave: updated });
  } catch (error) {
    console.error('Review leave error:', error);
    res.status(500).json({ error: 'Failed to review leave request.' });
  }
});

router.put('/leaves/:id/cancel', requireAuth, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid leave request ID.' });
      return;
    }
    const [existing] = await db.select().from(leaveRequests).where(eq(leaveRequests.id, id)).limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Leave request not found.' });
      return;
    }

    const isAdmin = req.auth!.userType === 'admin' || ['super_admin', 'admin', 'manager'].includes(req.auth!.roleSlug);
    if (!isAdmin) {
      if (existing.employeeId !== req.auth!.id) {
        res.status(403).json({ error: 'You can only cancel your own leave requests.' });
        return;
      }
      if (existing.status !== 'Pending') {
        res.status(400).json({ error: 'Only pending leave requests can be cancelled by an employee.' });
        return;
      }
    } else if (existing.status === 'Rejected' || existing.status === 'Cancelled') {
      res.status(400).json({ error: `Leave request is already ${existing.status}.` });
      return;
    }

    const note = String(req.body?.note ?? '').trim().slice(0, 500);
    const [updated] = await db
      .update(leaveRequests)
      .set({
        status: 'Cancelled',
        reviewedBy: req.auth!.name,
        reviewedAt: new Date(),
        reviewNote: note || existing.reviewNote || 'Cancelled',
        updatedAt: new Date(),
      })
      .where(eq(leaveRequests.id, id))
      .returning();

    await db.insert(notifications).values({
      recipientType: isAdmin ? 'employee' : 'admin',
      recipientId: isAdmin ? updated.employeeId : null,
      title: 'Leave Request Cancelled',
      message: `${updated.leaveType} leave (${updated.fromDate} to ${updated.toDate}) was cancelled by ${req.auth!.name}.`,
      type: 'leave',
      linkModule: 'leaves',
    });

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'LEAVE_CANCELLED',
      entityType: 'leave_requests',
      entityId: id,
      details: `Cancelled leave for employee #${updated.employeeId}`,
      ipAddress: req.ip ?? '',
    });

    res.json({ leave: updated });
  } catch (error) {
    console.error('Cancel leave error:', error);
    res.status(500).json({ error: 'Failed to cancel leave request.' });
  }
});

// ==================== SALARY & PAYROLL ====================
router.get('/salary', requireAuth, requirePermission('salary', 'canView'), async (req: AuthRequest, res) => {
  try {
    const isEmp = req.auth!.userType === 'employee';
    const [allSalaries, allPayments, allEmps] = await Promise.all([
      isEmp
        ? db.select().from(salary).where(eq(salary.employeeId, req.auth!.id)).orderBy(desc(salary.year), desc(salary.month))
        : db.select().from(salary).orderBy(desc(salary.year), desc(salary.month)),
      isEmp
        ? db.select().from(salaryPayments).where(eq(salaryPayments.employeeId, req.auth!.id)).orderBy(desc(salaryPayments.paymentDate))
        : db.select().from(salaryPayments).orderBy(desc(salaryPayments.paymentDate)),
      db.select({ id: employees.id, name: employees.name, employeeCode: employees.employeeCode, department: employees.department, designation: employees.designation }).from(employees),
    ]);

    const empMap: Record<number, typeof allEmps[number]> = {};
    for (const e of allEmps) empMap[e.id] = e;

    const month = req.query.month ? Number(req.query.month) : null;
    const year = req.query.year ? Number(req.query.year) : null;
    const employeeId = req.query.employeeId ? Number(req.query.employeeId) : null;
    const paymentStatus = String(req.query.status ?? '').trim();

    const enriched = allSalaries
      .map((s) => {
        const payList = allPayments.filter((p) => p.salaryId === s.id);
        const latestPay = payList[0];
        return {
          ...s,
          overtime: Number(s.overtime ?? 0),
          employeeName: empMap[s.employeeId]?.name || 'Unknown',
          employeeCode: empMap[s.employeeId]?.employeeCode || '',
          department: empMap[s.employeeId]?.department || '',
          designation: empMap[s.employeeId]?.designation || '',
          paidAmount: Number(payList.reduce((acc, p) => acc + p.amount, 0).toFixed(2)),
          paymentDate: latestPay?.paymentDate || '',
          paymentMethod: latestPay?.paymentMethod || '',
        };
      })
      .filter((s) => {
        if (month && s.month !== month) return false;
        if (year && s.year !== year) return false;
        if (employeeId && s.employeeId !== employeeId) return false;
        if (paymentStatus && s.paymentStatus !== paymentStatus) return false;
        return true;
      });

    res.json({ salaries: enriched, payments: allPayments });
  } catch (error) {
    console.error('List salary error:', error);
    res.status(500).json({ error: 'Failed to load payroll records.' });
  }
});

router.post('/salary/calculate', requireAuth, requirePermission('salary', 'canCreate'), async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      employeeId: z.coerce.number().int().positive(),
      month: z.coerce.number().int().min(1).max(12),
      year: z.coerce.number().int().min(2020).max(2100),
      basicSalary: z.coerce.number().min(0),
      allowances: z.coerce.number().min(0).optional().default(0),
      incentives: z.coerce.number().min(0).optional().default(0),
      overtime: z.coerce.number().min(0).optional().default(0),
      deductions: z.coerce.number().min(0).optional().default(0),
      advanceSalary: z.coerce.number().min(0).optional().default(0),
      otherPayments: z.coerce.number().min(0).optional().default(0),
      workingDays: z.coerce.number().min(1).max(31).optional().default(26),
      notes: z.string().trim().max(600).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid salary calculation input.' });
      return;
    }

    const ymPrefix = `${parsed.data.year}-${String(parsed.data.month).padStart(2, '0')}`;
    const [attRows, payrollSetting] = await Promise.all([
      db.select().from(attendance).where(eq(attendance.employeeId, parsed.data.employeeId)),
      db.select().from(appSettings).where(eq(appSettings.settingKey, 'payroll')).limit(1),
    ]);

    const monthAtt = attRows.filter((a) => a.attendanceDate.startsWith(ymPrefix));
    const presentDays = monthAtt.filter((a) => a.status === 'Present' || a.status === 'Late').length;
    const halfDays = monthAtt.filter((a) => a.status === 'Half Day').length;
    const absentDays = monthAtt.filter((a) => a.status === 'Absent').length;

    const deductAbsent = Boolean(payrollSetting[0]?.settingValue?.['deductAbsentDays'] ?? true);
    const halfDayFactor = Number(payrollSetting[0]?.settingValue?.['halfDayFactor'] ?? 0.5);

    const perDay = parsed.data.basicSalary / parsed.data.workingDays;
    const attendanceDeduction = deductAbsent
      ? Number(((absentDays + halfDays * halfDayFactor) * perDay).toFixed(2))
      : 0;

    const netSalary = Number(
      Math.max(
        0,
        parsed.data.basicSalary +
          parsed.data.allowances +
          parsed.data.incentives +
          parsed.data.overtime +
          parsed.data.otherPayments -
          parsed.data.deductions -
          parsed.data.advanceSalary -
          attendanceDeduction,
      ).toFixed(2),
    );

    const [record] = await db
      .insert(salary)
      .values({
        employeeId: parsed.data.employeeId,
        month: parsed.data.month,
        year: parsed.data.year,
        basicSalary: parsed.data.basicSalary,
        allowances: parsed.data.allowances,
        incentives: parsed.data.incentives,
        overtime: parsed.data.overtime,
        deductions: parsed.data.deductions,
        advanceSalary: parsed.data.advanceSalary,
        otherPayments: parsed.data.otherPayments,
        workingDays: parsed.data.workingDays,
        presentDays,
        halfDays,
        absentDays,
        attendanceDeduction,
        netSalary,
        paymentStatus: 'Pending',
        notes: parsed.data.notes,
      })
      .onConflictDoUpdate({
        target: [salary.employeeId, salary.month, salary.year],
        set: {
          basicSalary: parsed.data.basicSalary,
          allowances: parsed.data.allowances,
          incentives: parsed.data.incentives,
          overtime: parsed.data.overtime,
          deductions: parsed.data.deductions,
          advanceSalary: parsed.data.advanceSalary,
          otherPayments: parsed.data.otherPayments,
          workingDays: parsed.data.workingDays,
          presentDays,
          halfDays,
          absentDays,
          attendanceDeduction,
          netSalary,
          notes: parsed.data.notes,
          updatedAt: new Date(),
        },
      })
      .returning();

    await db.insert(notifications).values({
      recipientType: 'employee',
      recipientId: record.employeeId,
      title: `Salary Generated · ${String(record.month).padStart(2, '0')}/${record.year}`,
      message: `Your payroll for ${String(record.month).padStart(2, '0')}/${record.year} has been calculated (Net: ₹${record.netSalary.toLocaleString('en-IN')}).`,
      type: 'info',
      linkModule: 'salary',
    });

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'GENERATE_SALARY',
      entityType: 'salary',
      entityId: record.id,
      details: `Calculated payroll for employee #${record.employeeId} (${record.month}/${record.year}): Net ${record.netSalary}, OT ${record.overtime}`,
      ipAddress: req.ip ?? '',
    });

    res.status(201).json({ salary: record });
  } catch (error) {
    console.error('Calculate salary error:', error);
    res.status(500).json({ error: 'Failed to generate salary record.' });
  }
});

router.post('/salary/generate-bulk', requireAuth, requirePermission('salary', 'canCreate'), async (req: AuthRequest, res) => {
  try {
    const schema = z.object({
      month: z.coerce.number().int().min(1).max(12),
      year: z.coerce.number().int().min(2020).max(2100),
      workingDays: z.coerce.number().min(1).max(31).optional().default(26),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid month, year, and working days are required.' });
      return;
    }

    const ymPrefix = `${parsed.data.year}-${String(parsed.data.month).padStart(2, '0')}`;
    const [activeEmps, allAtt, payrollSetting] = await Promise.all([
      db.select().from(employees).where(eq(employees.status, 'active')),
      db.select().from(attendance),
      db.select().from(appSettings).where(eq(appSettings.settingKey, 'payroll')).limit(1),
    ]);

    if (activeEmps.length === 0) {
      res.json({ generatedCount: 0, message: 'No active employees found to generate payroll.' });
      return;
    }

    const deductAbsent = Boolean(payrollSetting[0]?.settingValue?.['deductAbsentDays'] ?? true);
    const halfDayFactor = Number(payrollSetting[0]?.settingValue?.['halfDayFactor'] ?? 0.5);

    let generatedCount = 0;
    for (const emp of activeEmps) {
      const monthAtt = allAtt.filter((a) => a.employeeId === emp.id && a.attendanceDate.startsWith(ymPrefix));
      const presentDays = monthAtt.filter((a) => a.status === 'Present' || a.status === 'Late').length;
      const halfDays = monthAtt.filter((a) => a.status === 'Half Day').length;
      const absentDays = monthAtt.filter((a) => a.status === 'Absent').length;
      const perDay = emp.basicSalary / parsed.data.workingDays;
      const attendanceDeduction = deductAbsent
        ? Number(((absentDays + halfDays * halfDayFactor) * perDay).toFixed(2))
        : 0;
      const netSalary = Number(
        Math.max(0, emp.basicSalary + emp.defaultAllowances - attendanceDeduction).toFixed(2),
      );

      await db
        .insert(salary)
        .values({
          employeeId: emp.id,
          month: parsed.data.month,
          year: parsed.data.year,
          basicSalary: emp.basicSalary,
          allowances: emp.defaultAllowances,
          incentives: 0,
          overtime: 0,
          deductions: 0,
          advanceSalary: 0,
          otherPayments: 0,
          workingDays: parsed.data.workingDays,
          presentDays,
          halfDays,
          absentDays,
          attendanceDeduction,
          netSalary,
          paymentStatus: 'Pending',
          notes: 'Bulk monthly payroll generation',
        })
        .onConflictDoNothing({ target: [salary.employeeId, salary.month, salary.year] });
      generatedCount += 1;
    }

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'BULK_GENERATE_SALARY',
      entityType: 'salary',
      entityId: `${parsed.data.year}-${String(parsed.data.month).padStart(2, '0')}`,
      details: `Bulk generated payroll for up to ${generatedCount} active employee(s)`,
      ipAddress: req.ip ?? '',
    });

    res.status(201).json({ generatedCount });
  } catch (error) {
    console.error('Bulk generate salary error:', error);
    res.status(500).json({ error: 'Failed to bulk generate payroll.' });
  }
});

router.get('/salary/export', requireAuth, requirePermission('salary', 'canExport'), async (req: AuthRequest, res) => {
  try {
    const month = req.query.month ? Number(req.query.month) : null;
    const year = req.query.year ? Number(req.query.year) : null;
    const [allSalaries, allPayments, allEmps] = await Promise.all([
      db.select().from(salary).orderBy(desc(salary.year), desc(salary.month)),
      db.select().from(salaryPayments).orderBy(desc(salaryPayments.paymentDate)),
      db.select({ id: employees.id, name: employees.name, employeeCode: employees.employeeCode, department: employees.department }).from(employees),
    ]);
    const empMap: Record<number, typeof allEmps[number]> = {};
    for (const e of allEmps) empMap[e.id] = e;

    const filtered = allSalaries.filter((s) => {
      if (month && s.month !== month) return false;
      if (year && s.year !== year) return false;
      return true;
    });

    const wb = new ExcelJS.Workbook();
    wb.creator = 'CallTracker Enterprise';
    const ws = wb.addWorksheet('Salary Report');
    ws.columns = [
      { header: 'Month/Year', key: 'period', width: 14 },
      { header: 'Employee ID', key: 'code', width: 14 },
      { header: 'Employee Name', key: 'name', width: 24 },
      { header: 'Department', key: 'dept', width: 18 },
      { header: 'Present', key: 'present', width: 10 },
      { header: 'Half Days', key: 'half', width: 10 },
      { header: 'Absent', key: 'absent', width: 10 },
      { header: 'Basic', key: 'basic', width: 14 },
      { header: 'Allowances', key: 'allowances', width: 14 },
      { header: 'Incentives', key: 'incentives', width: 14 },
      { header: 'Overtime', key: 'overtime', width: 14 },
      { header: 'Other', key: 'other', width: 12 },
      { header: 'Deductions', key: 'deductions', width: 14 },
      { header: 'Advance', key: 'advance', width: 14 },
      { header: 'Att. Deduction', key: 'attDeduct', width: 16 },
      { header: 'Net Salary', key: 'net', width: 15 },
      { header: 'Paid Amount', key: 'paid', width: 15 },
      { header: 'Payment Date', key: 'payDate', width: 14 },
      { header: 'Mode', key: 'mode', width: 16 },
      { header: 'Status', key: 'status', width: 12 },
    ];
    ws.getRow(1).font = { bold: true };

    for (const s of filtered) {
      const payList = allPayments.filter((p) => p.salaryId === s.id);
      const paid = payList.reduce((acc, p) => acc + p.amount, 0);
      ws.addRow({
        period: `${String(s.month).padStart(2, '0')}/${s.year}`,
        code: neutralizeCsvCell(empMap[s.employeeId]?.employeeCode || ''),
        name: neutralizeCsvCell(empMap[s.employeeId]?.name || ''),
        dept: neutralizeCsvCell(empMap[s.employeeId]?.department || ''),
        present: s.presentDays,
        half: s.halfDays,
        absent: s.absentDays,
        basic: s.basicSalary,
        allowances: s.allowances,
        incentives: s.incentives,
        overtime: Number(s.overtime ?? 0),
        other: s.otherPayments,
        deductions: s.deductions,
        advance: s.advanceSalary,
        attDeduct: s.attendanceDeduction,
        net: s.netSalary,
        paid,
        payDate: payList[0]?.paymentDate || '',
        mode: payList[0]?.paymentMethod || '',
        status: s.paymentStatus,
      });
    }

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="salary-report-${year || 'all'}-${month || 'all'}.xlsx"`);
    await wb.xlsx.write(res);
    res.end();
  } catch (error) {
    console.error('Export salary error:', error);
    res.status(500).json({ error: 'Failed to export salary report.' });
  }
});

router.post('/salary/:id/pay', requireAuth, requirePermission('salary', 'canEdit'), async (req: AuthRequest, res) => {
  try {
    const salaryId = Number(req.params.id);
    const schema = z.object({
      amount: z.coerce.number().positive(),
      paymentDate: z.string().trim().min(8).max(20),
      paymentMethod: z.enum(['Bank Transfer', 'UPI', 'Cash', 'Cheque']),
      referenceNo: z.string().trim().max(120).optional().default(''),
      notes: z.string().trim().max(400).optional().default(''),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid payment amount, date, and method are required.' });
      return;
    }

    const [sal] = await db.select().from(salary).where(eq(salary.id, salaryId)).limit(1);
    if (!sal) {
      res.status(404).json({ error: 'Salary record not found.' });
      return;
    }

    const [payment] = await db
      .insert(salaryPayments)
      .values({
        salaryId,
        employeeId: sal.employeeId,
        amount: parsed.data.amount,
        paymentDate: parsed.data.paymentDate,
        paymentMethod: parsed.data.paymentMethod,
        referenceNo: parsed.data.referenceNo,
        status: 'Completed',
        notes: parsed.data.notes,
      })
      .returning();

    const allPay = await db.select().from(salaryPayments).where(eq(salaryPayments.salaryId, salaryId));
    const totalPaid = allPay.reduce((acc, p) => acc + p.amount, 0);
    const newStatus = totalPaid >= sal.netSalary ? 'Paid' : 'Partial';

    await db
      .update(salary)
      .set({ paymentStatus: newStatus, updatedAt: new Date() })
      .where(eq(salary.id, salaryId));

    await db.insert(notifications).values({
      recipientType: 'employee',
      recipientId: sal.employeeId,
      title: `Salary Payment ${newStatus}`,
      message: `₹${parsed.data.amount.toLocaleString('en-IN')} paid via ${parsed.data.paymentMethod} on ${parsed.data.paymentDate} for ${String(sal.month).padStart(2, '0')}/${sal.year}.`,
      type: 'info',
      linkModule: 'salary',
    });

    await logAudit({
      actorType: req.auth!.userType,
      actorId: req.auth!.id,
      actorEmail: req.auth!.email,
      actorName: req.auth!.name,
      action: 'SALARY_PAYMENT',
      entityType: 'salary_payments',
      entityId: payment.id,
      details: `Paid ₹${parsed.data.amount} (${parsed.data.paymentMethod}) for salary #${salaryId}`,
      ipAddress: req.ip ?? '',
    });

    res.status(201).json({ payment, paymentStatus: newStatus, totalPaid });
  } catch (error) {
    console.error('Pay salary error:', error);
    res.status(500).json({ error: 'Failed to record salary payment.' });
  }
});

export default router;
