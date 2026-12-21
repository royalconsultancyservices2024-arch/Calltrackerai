import { Router } from 'express';
import { eq, gte, desc, and } from 'drizzle-orm';
import { db } from '../../src/db/index.ts';
import {
  employees,
  customers,
  calls,
  followups,
  customerVisits,
  attendance,
  employeeLocations,
  leaveRequests,
  appSettings,
} from '../../src/db/schema.ts';
import { requireAuth, type AuthRequest } from '../../src/middleware/auth.ts';

const router = Router();

function todayIso(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

router.get('/summary', requireAuth, async (req: AuthRequest, res) => {
  try {
    const today = todayIso();
    const isEmployee = req.auth!.userType === 'employee';
    const empId = req.auth!.id;

    const [
      allEmployees,
      allPacs,
      allCalls,
      allFollowups,
      allVisits,
      allAttendance,
      recentLocations,
      pendingLeaves,
      gpsSettingRow,
    ] = await Promise.all([
      db.select({ id: employees.id, employeeCode: employees.employeeCode, name: employees.name, status: employees.status, department: employees.department }).from(employees),
      db.select({ id: customers.id, customerCode: customers.customerCode, name: customers.name }).from(customers),
      isEmployee
        ? db.select().from(calls).where(eq(calls.employeeId, empId))
        : db.select().from(calls),
      isEmployee
        ? db.select().from(followups).where(eq(followups.employeeId, empId))
        : db.select().from(followups),
      isEmployee
        ? db.select().from(customerVisits).where(eq(customerVisits.employeeId, empId))
        : db.select().from(customerVisits),
      isEmployee
        ? db.select().from(attendance).where(eq(attendance.employeeId, empId))
        : db.select().from(attendance),
      db
        .select()
        .from(employeeLocations)
        .orderBy(desc(employeeLocations.recordedAt))
        .limit(500),
      isEmployee
        ? db
            .select({ id: leaveRequests.id })
            .from(leaveRequests)
            .where(and(eq(leaveRequests.status, 'Pending'), eq(leaveRequests.employeeId, empId)))
        : db.select({ id: leaveRequests.id }).from(leaveRequests).where(eq(leaveRequests.status, 'Pending')),
      db.select().from(appSettings).where(eq(appSettings.settingKey, 'gps')).limit(1),
    ]);

    const staleMinutes = Number(gpsSettingRow[0]?.settingValue?.['staleThresholdMinutes'] ?? 10);
    const staleCutoff = Date.now() - staleMinutes * 60 * 1000;

    // Latest location per employee
    const latestByEmp: Record<number, typeof recentLocations[number]> = {};
    for (const loc of recentLocations) {
      if (!latestByEmp[loc.employeeId]) {
        latestByEmp[loc.employeeId] = loc;
      }
    }

    let employeesOnline = 0;
    let employeesStale = 0;
    for (const loc of Object.values(latestByEmp)) {
      const ts = new Date(loc.recordedAt).getTime();
      if (loc.isTracking && ts >= staleCutoff) {
        employeesOnline++;
      } else {
        employeesStale++;
      }
    }

    const totalEmployees = allEmployees.length;
    const activeEmployees = allEmployees.filter((e) => e.status === 'active').length;
    const inactiveEmployees = totalEmployees - activeEmployees;

    const todayAttendanceRows = allAttendance.filter((a) => a.attendanceDate === today);
    const todayPresent = todayAttendanceRows.filter(
      (a) => a.status === 'Present' || a.status === 'Late' || a.status === 'Half Day'
    ).length;
    const todayExplicitAbsent = todayAttendanceRows.filter((a) => a.status === 'Absent').length;
    const todayOnLeaveOrHoliday = todayAttendanceRows.filter(
      (a) => a.status === 'Leave' || a.status === 'Holiday'
    ).length;
    const employeesPresentToday = todayPresent;
    const employeesAbsentToday = isEmployee
      ? todayExplicitAbsent
      : Math.max(todayExplicitAbsent, activeEmployees - todayPresent - todayOnLeaveOrHoliday);
    const todayWorking = todayAttendanceRows.filter((a) => a.checkInTime && !a.checkOutTime).length;
    const employeesCurrentlyWorking = todayWorking;

    const isOpenCall = (s: string) => ['Open', 'Pending', 'Follow-up Required'].includes(s);
    const isClosedCall = (s: string) => ['Closed', 'Completed'].includes(s);

    const totalCalls = allCalls.length;
    const openCallLogs = allCalls.filter((c) => isOpenCall(c.status)).length;
    const closedCallLogs = allCalls.filter((c) => isClosedCall(c.status)).length;
    const todayCallLogVisits = allCalls.filter((c) => c.callDate === today).length;
    const completedCalls = closedCallLogs;
    const pendingFollowups = allFollowups.filter((f) => f.status === 'Pending').length;
    const todayVisits = Math.max(todayCallLogVisits, allVisits.filter((v) => v.visitDate === today).length);
    const totalPacsVisitsToday = todayCallLogVisits;
    const openVisits = openCallLogs;
    const completedVisits = closedCallLogs;

    const empMap = new Map(allEmployees.map((e) => [e.id, e]));
    const pacsMap = new Map(allPacs.map((p) => [p.id, p]));

    const openCallRows = allCalls.filter((c) => isOpenCall(c.status)).sort((a, b) => a.id - b.id);
    const employeesCurrentlyAtPacs = new Set(
      openCallRows.map((c) => c.employeeId).filter((id): id is number => id != null),
    ).size;

    const currentlyAtPacs = openCallRows.slice(0, 15).map((c) => ({
      id: c.id,
      callCode: c.callLogCode || `CL-${String(c.id).padStart(4, '0')}`,
      pacsCode: c.customerId ? pacsMap.get(c.customerId)?.customerCode ?? '' : '',
      pacsName: (c.customerId ? pacsMap.get(c.customerId)?.name : '') || c.customerName,
      employeeId: c.employeeId,
      employeeCode: c.employeeId ? empMap.get(c.employeeId)?.employeeCode ?? '' : '',
      employeeName: c.employeeId ? empMap.get(c.employeeId)?.name ?? 'Unassigned' : 'Unassigned',
      reasonName: c.reasonName || c.callPurpose || '',
      callDate: c.callDate,
      checkInTime: c.callTime,
      checkInLat: c.checkInLat ?? null,
      checkInLng: c.checkInLng ?? null,
      checkInAccuracy: c.checkInAccuracy ?? null,
      checkInGpsStatus: c.checkInGpsStatus ?? '',
    }));

    const pendingVisitClosures = openCallRows.slice(0, 10).map((c) => ({
      id: c.id,
      callCode: c.callLogCode || `CL-${String(c.id).padStart(4, '0')}`,
      pacsCode: c.customerId ? pacsMap.get(c.customerId)?.customerCode ?? '' : '',
      pacsName: (c.customerId ? pacsMap.get(c.customerId)?.name : '') || c.customerName,
      employeeCode: c.employeeId ? empMap.get(c.employeeId)?.employeeCode ?? '' : '',
      employeeName: c.employeeId ? empMap.get(c.employeeId)?.name ?? 'Unassigned' : 'Unassigned',
      reasonName: c.reasonName || c.callPurpose || '',
      callDate: c.callDate,
      checkInTime: c.callTime,
      checkInAt: c.checkInAt ?? c.createdAt,
    }));

    const empVisitStats = new Map<string, { employeeId: number | null; employeeCode: string; name: string; total: number; open: number; closed: number; totalDurationMinutes: number }>();
    for (const c of allCalls) {
      const emp = c.employeeId ? empMap.get(c.employeeId) : undefined;
      const key = String(c.employeeId ?? 'unassigned');
      const cur = empVisitStats.get(key) ?? {
        employeeId: c.employeeId,
        employeeCode: emp?.employeeCode ?? '',
        name: emp?.name ?? 'Unassigned',
        total: 0,
        open: 0,
        closed: 0,
        totalDurationMinutes: 0,
      };
      cur.total++;
      if (isOpenCall(c.status)) cur.open++;
      if (isClosedCall(c.status)) cur.closed++;
      if (typeof c.visitDurationMinutes === 'number') cur.totalDurationMinutes += c.visitDurationMinutes;
      empVisitStats.set(key, cur);
    }
    const employeeWiseVisits = Array.from(empVisitStats.values()).sort((a, b) => b.total - a.total).slice(0, 10);

    const pacsVisitStats = new Map<string, { pacsId: number | null; pacsCode: string; pacsName: string; total: number; open: number; closed: number; totalDurationMinutes: number }>();
    for (const c of allCalls) {
      const pacs = c.customerId ? pacsMap.get(c.customerId) : undefined;
      const key = String(c.customerId ?? c.customerName);
      const cur = pacsVisitStats.get(key) ?? {
        pacsId: c.customerId,
        pacsCode: pacs?.customerCode ?? '',
        pacsName: pacs?.name ?? c.customerName,
        total: 0,
        open: 0,
        closed: 0,
        totalDurationMinutes: 0,
      };
      cur.total++;
      if (isOpenCall(c.status)) cur.open++;
      if (isClosedCall(c.status)) cur.closed++;
      if (typeof c.visitDurationMinutes === 'number') cur.totalDurationMinutes += c.visitDurationMinutes;
      pacsVisitStats.set(key, cur);
    }
    const pacsWiseVisits = Array.from(pacsVisitStats.values()).sort((a, b) => b.total - a.total).slice(0, 10);

    // Build last 14 days call trend
    const dailyLabels: string[] = [];
    const dailyCallsTotal: number[] = [];
    const dailyCallsCompleted: number[] = [];
    for (let i = 13; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const iso = d.toISOString().slice(0, 10);
      dailyLabels.push(iso.slice(5));
      const dayCalls = allCalls.filter((c) => c.callDate === iso);
      dailyCallsTotal.push(dayCalls.length);
      dailyCallsCompleted.push(dayCalls.filter((c) => c.status === 'Completed' || c.status === 'Interested').length);
    }

    // Monthly performance (last 6 months)
    const monthLabels: string[] = [];
    const monthCalls: number[] = [];
    const monthVisits: number[] = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date();
      d.setMonth(d.getMonth() - i);
      const ym = d.toISOString().slice(0, 7);
      monthLabels.push(d.toLocaleString('en-US', { month: 'short' }));
      monthCalls.push(allCalls.filter((c) => c.callDate.startsWith(ym)).length);
      monthVisits.push(allVisits.filter((v) => v.visitDate.startsWith(ym)).length);
    }

    // Attendance status summary (current month)
    const currentMonth = today.slice(0, 7);
    const monthAtt = allAttendance.filter((a) => a.attendanceDate.startsWith(currentMonth));
    const attendanceBreakdown = {
      present: monthAtt.filter((a) => a.status === 'Present' || a.status === 'Late').length,
      halfDay: monthAtt.filter((a) => a.status === 'Half Day').length,
      absent: monthAtt.filter((a) => a.status === 'Absent').length,
      leave: monthAtt.filter((a) => a.status === 'Leave').length,
      late: monthAtt.filter((a) => a.isLate || a.status === 'Late').length,
    };

    // Call status distribution
    const callStatuses = [
      'Completed',
      'Pending',
      'Not Reachable',
      'Busy',
      'Interested',
      'Not Interested',
      'Follow-up Required',
    ];
    const callStatusBreakdown = callStatuses.map((status) => ({
      status,
      count: allCalls.filter((c) => c.status === status).length,
    }));

    // Employee performance top 8
    const perfMap: Record<number, { name: string; calls: number; completed: number; visits: number }> = {};
    for (const emp of allEmployees) {
      perfMap[emp.id] = { name: emp.name, calls: 0, completed: 0, visits: 0 };
    }
    for (const c of allCalls) {
      if (c.employeeId && perfMap[c.employeeId]) {
        perfMap[c.employeeId].calls++;
        if (c.status === 'Completed' || c.status === 'Interested') {
          perfMap[c.employeeId].completed++;
        }
      }
    }
    for (const v of allVisits) {
      if (v.employeeId && perfMap[v.employeeId]) {
        perfMap[v.employeeId].visits++;
      }
    }
    const employeePerformance = Object.values(perfMap)
      .sort((a, b) => b.calls + b.visits - (a.calls + a.visits))
      .slice(0, 8);

    // Recent calls & upcoming followups
    const recentCalls = [...allCalls].sort((a, b) => b.id - a.id).slice(0, 6);
    const upcomingFollowups = allFollowups
      .filter((f) => f.status === 'Pending')
      .sort((a, b) => a.followupDate.localeCompare(b.followupDate))
      .slice(0, 6);

    const lastMonthIso = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    const monthCallsCount = await db
      .select({ id: calls.id })
      .from(calls)
      .where(
        isEmployee
          ? and(gte(calls.callDate, lastMonthIso), eq(calls.employeeId, empId))
          : gte(calls.callDate, lastMonthIso)
      );

    res.json({
      kpis: {
        totalEmployees,
        activeEmployees,
        inactiveEmployees,
        todayAttendance: todayPresent,
        employeesPresentToday,
        employeesAbsentToday,
        employeesCurrentlyWorking,
        employeesCurrentlyAtPacs,
        totalPacsVisitsToday,
        openVisits,
        completedVisits,
        totalCalls,
        openCallLogs,
        closedCallLogs,
        todayCallLogVisits,
        completedCalls,
        pendingFollowups,
        todayVisits,
        employeesOnline,
        employeesStale,
        employeesWorking: todayWorking,
        pendingLeaves: pendingLeaves.length,
        callsLast30Days: monthCallsCount.length,
        staleThresholdMinutes: staleMinutes,
      },
      charts: {
        daily: { labels: dailyLabels, total: dailyCallsTotal, completed: dailyCallsCompleted },
        monthly: { labels: monthLabels, calls: monthCalls, visits: monthVisits },
        attendanceBreakdown,
        callStatusBreakdown,
        employeePerformance,
      },
      currentlyAtPacs,
      pendingVisitClosures,
      employeeWiseVisits,
      pacsWiseVisits,
      recentCalls,
      upcomingFollowups,
    });
  } catch (error) {
    console.error('Dashboard summary error:', error);
    res.status(500).json({ error: 'Failed to load dashboard metrics.' });
  }
});

export default router;
