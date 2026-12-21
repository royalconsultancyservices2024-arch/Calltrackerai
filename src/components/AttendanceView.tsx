import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ChartConfiguration } from 'chart.js';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  LogIn,
  LogOut,
  Plus,
  Search,
  RefreshCw,
  AlertTriangle,
  RotateCcw,
  Calendar,
  Clock,
  MapPin,
  Pencil,
  Download,
  FileText,
  Printer,
  Trash2,
  UserX,
  CalendarCheck,
  BarChart3,
  ExternalLink,
  ShieldCheck,
} from 'lucide-react';
import { ApiError, apiRequest, getActiveBearerToken, todayIsoDate } from '../lib/api.ts';
import type { AttendanceRecord, AuthUser, Customer, Employee, HolidayRecord } from '../types.ts';
import {
  Button,
  ChartCanvas,
  ConfirmDialog,
  EmptyState,
  Input,
  Modal,
  PageHeader,
  Select,
  SkeletonRows,
  Surface,
  Textarea,
} from './ui/Primitives.tsx';

const ATTENDANCE_STATUS_OPTIONS = [
  'Present',
  'Late',
  'Half Day',
  'Absent',
  'Leave',
  'Holiday',
];

interface AttendanceSummary {
  present: number;
  late: number;
  halfDay: number;
  absent: number;
  leave: number;
  holiday: number;
  earlyCheckout: number;
  totalHours: number;
  avgHours: number;
  recordsCount: number;
}

interface DailyBoardRow {
  employeeId: number;
  employeeName: string;
  employeeCode: string;
  department: string;
  designation: string;
  attendanceDate: string;
  recordId: number | null;
  status: string;
  checkInTime: string;
  checkOutTime: string;
  checkInLat: number | null;
  checkInLng: number | null;
  checkOutLat: number | null;
  checkOutLng: number | null;
  checkInAddress: string;
  checkOutAddress: string;
  workingHours: number;
  isLate: boolean;
  lateMinutes: number;
  isEarlyCheckout: boolean;
  earlyMinutes: number;
  isCorrected: boolean;
  updatedBy: string;
  notes: string;
  leaveType: string;
  pacsId?: number | null;
  pacsCode?: string;
  pacsName?: string;
}

interface DailyCounts {
  totalEmployees: number;
  present: number;
  late: number;
  halfDay: number;
  absent: number;
  leave: number;
  holiday: number;
  notMarked: number;
  earlyCheckout: number;
  totalHours: number;
}

interface MonthlySummaryRow {
  employeeId: number;
  employeeName: string;
  employeeCode: string;
  department: string;
  present: number;
  late: number;
  halfDay: number;
  absent: number;
  leave: number;
  holiday: number;
  earlyCheckout: number;
  totalHours: number;
  avgHours: number;
  attendanceRate: number;
}

interface CalendarDayInfo {
  date: string;
  holidayName: string;
  holidayType: string;
  present: number;
  late: number;
  halfDay: number;
  absent: number;
  leave: number;
  holiday: number;
  earlyCheckout: number;
  totalRecords: number;
}

interface AttendancePolicy {
  workStartTime: string;
  workEndTime: string;
  graceMinutes: number;
  earlyGraceMinutes: number;
  halfDayHours: number;
}

interface AttendanceApiResponse {
  attendance: AttendanceRecord[];
  total: number;
  summary: AttendanceSummary;
  dailyBoard: DailyBoardRow[];
  dailyCounts: DailyCounts;
  dailyHoliday: HolidayRecord | null;
  monthlySummary: MonthlySummaryRow[];
  calendarDays: CalendarDayInfo[];
  holidays: HolidayRecord[];
  allHolidays: HolidayRecord[];
  departments: string[];
  settings: AttendancePolicy;
  serverToday: string;
  serverTime: string;
}

const EMPTY_SUMMARY: AttendanceSummary = {
  present: 0,
  late: 0,
  halfDay: 0,
  absent: 0,
  leave: 0,
  holiday: 0,
  earlyCheckout: 0,
  totalHours: 0,
  avgHours: 0,
  recordsCount: 0,
};

const EMPTY_DAILY_COUNTS: DailyCounts = {
  totalEmployees: 0,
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

function AttStatusText({ status }: { status: string }) {
  const norm = status.toLowerCase();
  let cls = 'text-slate-500 dark:text-slate-400';
  if (norm === 'present') cls = 'text-emerald-700 dark:text-emerald-400';
  else if (norm === 'late') cls = 'text-orange-700 dark:text-orange-400';
  else if (norm === 'half day') cls = 'text-amber-700 dark:text-amber-400';
  else if (norm === 'absent') cls = 'text-rose-700 dark:text-rose-400';
  else if (norm === 'leave') cls = 'text-blue-700 dark:text-blue-400';
  else if (norm === 'holiday') cls = 'text-indigo-700 dark:text-indigo-400';
  return <span className={`text-xs font-semibold whitespace-nowrap ${cls}`}>{status}</span>;
}

function previewWorkingHours(checkIn: string, checkOut: string): string {
  if (!/^\d{2}:\d{2}$/.test(checkIn) || !/^\d{2}:\d{2}$/.test(checkOut)) return '—';
  const [h1, m1] = checkIn.split(':').map(Number);
  const [h2, m2] = checkOut.split(':').map(Number);
  const diff = h2 * 60 + m2 - (h1 * 60 + m1);
  if (diff <= 0) return '0.00h';
  return `${(diff / 60).toFixed(2)}h`;
}

function mapsCoordsUrl(lat: number | null, lng: number | null): string | null {
  if (lat == null || lng == null) return null;
  return `https://www.google.com/maps?q=${encodeURIComponent(`${lat},${lng}`)}`;
}

export function AttendanceView({
  user,
  onNotify,
}: {
  user: AuthUser;
  onNotify: (type: 'success' | 'error' | 'info', msg: string) => void;
}) {
  const [tab, setTab] = useState<'daily' | 'calendar' | 'history' | 'reports' | 'holidays'>('daily');
  const [month, setMonth] = useState(todayIsoDate().slice(0, 7));
  const [selectedDate, setSelectedDate] = useState(todayIsoDate());
  const [selectedEmp, setSelectedEmp] = useState<string>(
    user.userType === 'employee' ? String(user.id) : '',
  );
  const [punchEmpId, setPunchEmpId] = useState<string>(
    user.userType === 'employee' ? String(user.id) : '',
  );
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [dailyBoard, setDailyBoard] = useState<DailyBoardRow[]>([]);
  const [dailyCounts, setDailyCounts] = useState<DailyCounts>(EMPTY_DAILY_COUNTS);
  const [dailyHoliday, setDailyHoliday] = useState<HolidayRecord | null>(null);
  const [summary, setSummary] = useState<AttendanceSummary>(EMPTY_SUMMARY);
  const [monthlySummary, setMonthlySummary] = useState<MonthlySummaryRow[]>([]);
  const [calendarDays, setCalendarDays] = useState<CalendarDayInfo[]>([]);
  const [allHolidays, setAllHolidays] = useState<HolidayRecord[]>([]);
  const [departments, setDepartments] = useState<string[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [pacsList, setPacsList] = useState<Customer[]>([]);
  const [policy, setPolicy] = useState<AttendancePolicy>({
    workStartTime: '09:30',
    workEndTime: '18:30',
    graceMinutes: 15,
    earlyGraceMinutes: 15,
    halfDayHours: 4.5,
  });
  const [serverToday, setServerToday] = useState(todayIsoDate());
  const [serverTime, setServerTime] = useState('');

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [punchBusy, setPunchBusy] = useState<'in' | 'out' | null>(null);
  const [exportBusy, setExportBusy] = useState(false);

  const [markOpen, setMarkOpen] = useState(false);
  const [markEditingId, setMarkEditingId] = useState<number | null>(null);
  const [markError, setMarkError] = useState('');
  const [markSaving, setMarkSaving] = useState(false);
  const [markForm, setMarkForm] = useState({
    employeeId: '',
    attendanceDate: todayIsoDate(),
    status: 'Present',
    checkInTime: '09:30',
    checkOutTime: '18:30',
    notes: '',
    pacsId: '',
  });

  const [holidayOpen, setHolidayOpen] = useState(false);
  const [holidayError, setHolidayError] = useState('');
  const [holidaySaving, setHolidaySaving] = useState(false);
  const [holidayForm, setHolidayForm] = useState({
    holidayDate: todayIsoDate(),
    name: '',
    holidayType: 'Public',
    description: '',
    applyToAttendance: true,
  });
  const [deleteHolidayTarget, setDeleteHolidayTarget] = useState<HolidayRecord | null>(null);
  const [bulkAbsentOpen, setBulkAbsentOpen] = useState(false);
  const [bulkSyncing, setBulkSyncing] = useState(false);

  const reqSeqRef = useRef(0);
  const isAdmin = ['super_admin', 'admin', 'manager'].includes(user.roleSlug);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(search), 250);
    return () => window.clearTimeout(t);
  }, [search]);

  useEffect(() => {
    let active = true;
    Promise.all([
      apiRequest<{ employees: Employee[] }>('/api/employees'),
      apiRequest<{ pacs?: Customer[]; customers?: Customer[] }>('/api/pacs').catch(() => ({ pacs: [], customers: [] })),
    ])
      .then(([res, pacsRes]) => {
        if (!active) return;
        const list = res.employees ?? [];
        setEmployees(list);
        setPacsList(pacsRes.pacs ?? pacsRes.customers ?? []);
        if (isAdmin && !punchEmpId && list.length > 0) {
          const firstActive = list.find((e) => e.status === 'active') || list[0];
          setPunchEmpId(String(firstActive.id));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isAdmin]);

  async function loadData() {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setLoadError('');
    try {
      const qs = new URLSearchParams();
      if (month) qs.set('month', month);
      if (selectedDate) qs.set('date', selectedDate);
      if (selectedEmp) qs.set('employeeId', selectedEmp);
      if (departmentFilter) qs.set('department', departmentFilter);
      if (statusFilter) qs.set('status', statusFilter);
      if (debouncedSearch.trim()) qs.set('search', debouncedSearch.trim());

      const res = await apiRequest<AttendanceApiResponse>(`/api/attendance?${qs.toString()}`);
      if (seq !== reqSeqRef.current) return;

      setRecords(res.attendance ?? []);
      setDailyBoard(res.dailyBoard ?? []);
      setDailyCounts(res.dailyCounts ?? EMPTY_DAILY_COUNTS);
      setDailyHoliday(res.dailyHoliday ?? null);
      setSummary(res.summary ?? EMPTY_SUMMARY);
      setMonthlySummary(res.monthlySummary ?? []);
      setCalendarDays(res.calendarDays ?? []);
      setAllHolidays(res.allHolidays ?? []);
      setDepartments(res.departments ?? []);
      if (res.settings) setPolicy(res.settings);
      if (res.serverToday) setServerToday(res.serverToday);
      if (res.serverTime) setServerTime(res.serverTime);
    } catch (err: unknown) {
      if (seq !== reqSeqRef.current) return;
      const msg =
        err instanceof ApiError && err.status === 401
          ? 'Your session has expired. Please sign in again to load attendance.'
          : err instanceof Error
            ? err.message
            : 'Failed to load attendance data.';
      setLoadError(msg);
      onNotify('error', msg);
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    void loadData();
  }, [month, selectedDate, selectedEmp, departmentFilter, statusFilter, debouncedSearch]);

  function captureGpsWithConsent(): Promise<{
    latitude: number | null;
    longitude: number | null;
    accuracy: number | null;
    gpsStatus: 'captured' | 'denied' | 'unavailable' | 'timeout';
  }> {
    return new Promise((resolve) => {
      if (typeof navigator === 'undefined' || !navigator.geolocation) {
        resolve({ latitude: null, longitude: null, accuracy: null, gpsStatus: 'unavailable' });
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          resolve({
            latitude: Number(pos.coords.latitude.toFixed(6)),
            longitude: Number(pos.coords.longitude.toFixed(6)),
            accuracy: pos.coords.accuracy != null ? Number(pos.coords.accuracy.toFixed(1)) : null,
            gpsStatus: 'captured',
          });
        },
        (err) => {
          const gpsStatus =
            err.code === err.PERMISSION_DENIED
              ? 'denied'
              : err.code === err.TIMEOUT
                ? 'timeout'
                : 'unavailable';
          resolve({
            latitude: null,
            longitude: null,
            accuracy: null,
            gpsStatus,
          });
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
      );
    });
  }

  async function handleCheckIn() {
    const targetEmpId = user.userType === 'employee' ? user.id : Number(punchEmpId || selectedEmp);
    if (!targetEmpId) {
      onNotify('error', 'Please select an active employee to check in.');
      return;
    }
    setPunchBusy('in');
    try {
      const gps = await captureGpsWithConsent();
      const res = await apiRequest<{ record: AttendanceRecord; serverDate: string; serverTime: string }>(
        '/api/attendance/check-in',
        {
          method: 'POST',
          body: JSON.stringify({
            employeeId: targetEmpId,
            latitude: gps.latitude,
            longitude: gps.longitude,
            accuracy: gps.accuracy,
            gpsStatus: gps.gpsStatus,
          }),
        },
      );
      const gpsNote =
        gps.latitude != null
          ? ` with GPS${gps.accuracy != null ? ` (±${gps.accuracy}m)` : ''}`
          : gps.gpsStatus === 'denied'
            ? ' (location permission denied — saved without GPS)'
            : gps.gpsStatus === 'timeout'
              ? ' (GPS timed out — saved without GPS)'
              : ' (GPS unavailable — saved without GPS)';
      const lateNote = res.record.isLate ? ` · Late by ${res.record.lateMinutes ?? 0}m` : '';
      onNotify('success', `Checked in at ${res.serverTime} IST${lateNote}${gpsNote}.`);
      setSelectedDate(res.serverDate);
      setMonth(res.serverDate.slice(0, 7));
      await loadData();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Check-in failed.');
    } finally {
      setPunchBusy(null);
    }
  }

  async function handleCheckOut() {
    const targetEmpId = user.userType === 'employee' ? user.id : Number(punchEmpId || selectedEmp);
    if (!targetEmpId) {
      onNotify('error', 'Please select an employee to check out.');
      return;
    }
    setPunchBusy('out');
    try {
      const gps = await captureGpsWithConsent();
      const res = await apiRequest<{ record: AttendanceRecord; serverDate: string; serverTime: string }>(
        '/api/attendance/check-out',
        {
          method: 'POST',
          body: JSON.stringify({
            employeeId: targetEmpId,
            latitude: gps.latitude,
            longitude: gps.longitude,
            accuracy: gps.accuracy,
            gpsStatus: gps.gpsStatus,
          }),
        },
      );
      const gpsNote =
        gps.latitude != null
          ? ` with GPS${gps.accuracy != null ? ` (±${gps.accuracy}m)` : ''}`
          : gps.gpsStatus === 'denied'
            ? ' (location permission denied — saved without GPS)'
            : gps.gpsStatus === 'timeout'
              ? ' (GPS timed out — saved without GPS)'
              : ' (GPS unavailable — saved without GPS)';
      onNotify(
        'success',
        `Checked out at ${res.serverTime} IST · Worked ${res.record.workingHours.toFixed(2)}h (${res.record.status})${gpsNote}.`,
      );
      await loadData();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Check-out failed.');
    } finally {
      setPunchBusy(null);
    }
  }

  function openMarkNew(prefillDate?: string, prefillEmpId?: number) {
    setMarkEditingId(null);
    setMarkError('');
    setMarkForm({
      employeeId: prefillEmpId ? String(prefillEmpId) : selectedEmp || punchEmpId || '',
      attendanceDate: prefillDate || selectedDate || serverToday,
      status: 'Present',
      checkInTime: policy.workStartTime,
      checkOutTime: policy.workEndTime,
      notes: '',
      pacsId: '',
    });
    setMarkOpen(true);
  }

  function openCorrectRecord(row: {
    id: number | null;
    employeeId: number;
    attendanceDate: string;
    status: string;
    checkInTime: string;
    checkOutTime: string;
    notes: string;
    pacsId?: number | null;
  }) {
    setMarkEditingId(row.id);
    setMarkError('');
    setMarkForm({
      employeeId: String(row.employeeId),
      attendanceDate: row.attendanceDate,
      status: row.status === 'Not Marked' ? 'Present' : row.status,
      checkInTime: row.checkInTime || policy.workStartTime,
      checkOutTime: row.checkOutTime || policy.workEndTime,
      notes: row.notes || '',
      pacsId: row.pacsId ? String(row.pacsId) : '',
    });
    setMarkOpen(true);
  }

  async function handleSaveMark(e: React.FormEvent) {
    e.preventDefault();
    setMarkError('');
    if (!markForm.employeeId) {
      setMarkError('Please select an employee.');
      return;
    }
    setMarkSaving(true);
    try {
      if (markEditingId) {
        await apiRequest(`/api/attendance/${markEditingId}`, {
          method: 'PUT',
          body: JSON.stringify({
            status: markForm.status,
            checkInTime: markForm.checkInTime,
            checkOutTime: markForm.checkOutTime,
            notes: markForm.notes.trim(),
            pacsId: markForm.pacsId ? Number(markForm.pacsId) : null,
          }),
        });
        onNotify('success', 'Attendance corrected and logged to Audit Trail.');
      } else {
        await apiRequest('/api/attendance/mark', {
          method: 'POST',
          body: JSON.stringify({
            employeeId: Number(markForm.employeeId),
            attendanceDate: markForm.attendanceDate,
            status: markForm.status,
            checkInTime: markForm.checkInTime,
            checkOutTime: markForm.checkOutTime,
            notes: markForm.notes.trim(),
            pacsId: markForm.pacsId ? Number(markForm.pacsId) : null,
          }),
        });
        onNotify('success', 'Attendance saved and logged to Audit Trail.');
      }
      setMarkOpen(false);
      await loadData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save attendance.';
      setMarkError(msg);
      onNotify('error', msg);
    } finally {
      setMarkSaving(false);
    }
  }

  async function handleBulkMarkAbsent() {
    setBulkAbsentOpen(false);
    setBulkSyncing(true);
    try {
      const res = await apiRequest<{ markedCount: number; message?: string }>('/api/attendance/mark-absent-bulk', {
        method: 'POST',
        body: JSON.stringify({ attendanceDate: selectedDate }),
      });
      onNotify(
        'success',
        res.markedCount > 0
          ? `Marked ${res.markedCount} unmarked employee(s) as Absent for ${selectedDate}.`
          : res.message || 'No unmarked employees found.',
      );
      await loadData();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to mark absent employees.');
    } finally {
      setBulkSyncing(false);
    }
  }

  async function handleSyncLeaves() {
    setBulkSyncing(true);
    try {
      const res = await apiRequest<{ syncedCount: number }>('/api/attendance/sync-leaves', {
        method: 'POST',
        body: JSON.stringify({ month }),
      });
      onNotify(
        'success',
        res.syncedCount > 0
          ? `Synced ${res.syncedCount} approved leave day(s) for ${month}.`
          : `All approved leave days for ${month} are already synced.`,
      );
      await loadData();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to sync approved leaves.');
    } finally {
      setBulkSyncing(false);
    }
  }

  async function handleCreateHoliday(e: React.FormEvent) {
    e.preventDefault();
    setHolidayError('');
    if (!holidayForm.name.trim()) {
      setHolidayError('Please enter a holiday name.');
      return;
    }
    setHolidaySaving(true);
    try {
      const res = await apiRequest<{ holiday: HolidayRecord; markedCount: number }>('/api/holidays', {
        method: 'POST',
        body: JSON.stringify(holidayForm),
      });
      onNotify(
        'success',
        `Holiday "${res.holiday.name}" added${res.markedCount ? ` (${res.markedCount} employees marked Holiday)` : ''}.`,
      );
      setHolidayOpen(false);
      setHolidayForm({
        holidayDate: todayIsoDate(),
        name: '',
        holidayType: 'Public',
        description: '',
        applyToAttendance: true,
      });
      await loadData();
    } catch (err: unknown) {
      setHolidayError(err instanceof Error ? err.message : 'Failed to add holiday.');
    } finally {
      setHolidaySaving(false);
    }
  }

  async function handleConfirmDeleteHoliday() {
    if (!deleteHolidayTarget) return;
    const target = deleteHolidayTarget;
    setDeleteHolidayTarget(null);
    try {
      await apiRequest(`/api/holidays/${target.id}`, { method: 'DELETE' });
      onNotify('success', `Holiday "${target.name}" removed.`);
      await loadData();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to delete holiday.');
    }
  }

  async function handleExcelExport() {
    setExportBusy(true);
    try {
      const mode = tab === 'daily' ? 'daily' : tab === 'reports' ? 'monthly' : 'log';
      const qs = new URLSearchParams({ mode, month, date: selectedDate });
      if (selectedEmp) qs.set('employeeId', selectedEmp);
      if (departmentFilter) qs.set('department', departmentFilter);
      if (statusFilter) qs.set('status', statusFilter);
      if (debouncedSearch.trim()) qs.set('search', debouncedSearch.trim());

      const token = await getActiveBearerToken();
      const res = await fetch(`/api/attendance/export?${qs.toString()}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error('Failed to export Excel report.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download =
        mode === 'daily'
          ? `attendance-daily-${selectedDate}.xlsx`
          : mode === 'monthly'
            ? `attendance-monthly-${month}.xlsx`
            : `attendance-log-${month}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      onNotify('success', 'Attendance Excel report downloaded.');
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Excel export failed.');
    } finally {
      setExportBusy(false);
    }
  }

  function handlePdfExport() {
    try {
      const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
      const title =
        tab === 'daily'
          ? `Daily Attendance Report - ${selectedDate}`
          : tab === 'reports'
            ? `Monthly Attendance Report - ${month}`
            : `Attendance Log - ${month}`;
      doc.setFontSize(14);
      doc.text(title, 40, 38);
      doc.setFontSize(9);
      doc.setTextColor(100);
      doc.text(`Generated: ${new Date().toLocaleString()} · Shift Policy: ${policy.workStartTime} - ${policy.workEndTime}`, 40, 54);

      if (tab === 'daily') {
        autoTable(doc, {
          startY: 66,
          head: [['Emp ID', 'Employee', 'Department', 'In', 'Out', 'Hours', 'Late(m)', 'Early(m)', 'Status', 'Notes']],
          body: dailyBoard.map((r) => [
            r.employeeCode,
            r.employeeName,
            r.department || '-',
            r.checkInTime || '-',
            r.checkOutTime || '-',
            r.workingHours.toFixed(2),
            String(r.lateMinutes || 0),
            String(r.earlyMinutes || 0),
            r.status,
            r.notes || '-',
          ]),
          styles: { fontSize: 8 },
          headStyles: { fillColor: [29, 78, 216] },
        });
      } else if (tab === 'reports') {
        autoTable(doc, {
          startY: 66,
          head: [['Emp ID', 'Employee', 'Dept', 'Present', 'Late', 'Half Day', 'Absent', 'Leave', 'Holiday', 'Early Out', 'Hours', 'Avg', 'Rate']],
          body: monthlySummary.map((r) => [
            r.employeeCode,
            r.employeeName,
            r.department || '-',
            String(r.present),
            String(r.late),
            String(r.halfDay),
            String(r.absent),
            String(r.leave),
            String(r.holiday),
            String(r.earlyCheckout),
            r.totalHours.toFixed(2),
            r.avgHours.toFixed(2),
            `${r.attendanceRate}%`,
          ]),
          styles: { fontSize: 8 },
          headStyles: { fillColor: [29, 78, 216] },
        });
      } else {
        autoTable(doc, {
          startY: 66,
          head: [['Date', 'Emp ID', 'Employee', 'Dept', 'In', 'Out', 'Hours', 'Late(m)', 'Early(m)', 'Status', 'Corrected', 'Notes']],
          body: records.map((r) => [
            r.attendanceDate,
            r.employeeCode || '-',
            r.employeeName || '-',
            r.department || '-',
            r.checkInTime || '-',
            r.checkOutTime || '-',
            r.workingHours.toFixed(2),
            String(r.lateMinutes || 0),
            String(r.earlyMinutes || 0),
            r.status,
            r.isCorrected ? 'Yes' : 'No',
            r.notes || '-',
          ]),
          styles: { fontSize: 8 },
          headStyles: { fillColor: [29, 78, 216] },
        });
      }

      const fileName =
        tab === 'daily'
          ? `attendance-daily-${selectedDate}.pdf`
          : tab === 'reports'
            ? `attendance-monthly-${month}.pdf`
            : `attendance-log-${month}.pdf`;
      doc.save(fileName);
      onNotify('success', 'Attendance PDF exported.');
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'PDF export failed.');
    }
  }

  function resetFilters() {
    setSearch('');
    setDebouncedSearch('');
    setStatusFilter('');
    setDepartmentFilter('');
    if (isAdmin) setSelectedEmp('');
  }

  // Monthly calendar weekday offset
  const [calYear, calMonth] = month.split('-').map(Number);
  const firstDayOffset = calYear && calMonth ? new Date(calYear, calMonth - 1, 1).getDay() : 0;

  // Chart.js configurations for Monthly Report tab
  const dailyTrendConfig = useMemo<ChartConfiguration>(
    () => ({
      type: 'bar',
      data: {
        labels: calendarDays.map((d) => d.date.slice(8)),
        datasets: [
          {
            label: 'Present',
            data: calendarDays.map((d) => d.present),
            backgroundColor: '#10b981',
            borderRadius: 3,
          },
          {
            label: 'Half Day',
            data: calendarDays.map((d) => d.halfDay),
            backgroundColor: '#f59e0b',
            borderRadius: 3,
          },
          {
            label: 'Absent',
            data: calendarDays.map((d) => d.absent),
            backgroundColor: '#ef4444',
            borderRadius: 3,
          },
          {
            label: 'Leave',
            data: calendarDays.map((d) => d.leave),
            backgroundColor: '#3b82f6',
            borderRadius: 3,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, font: { size: 11 } } } },
        scales: {
          x: { stacked: true, grid: { display: false } },
          y: { stacked: true, beginAtZero: true, ticks: { precision: 0 } },
        },
      },
    }),
    [calendarDays],
  );

  const statusDistConfig = useMemo<ChartConfiguration>(
    () => ({
      type: 'doughnut',
      data: {
        labels: ['On-Time Present', 'Late', 'Half Day', 'Absent', 'Leave', 'Holiday'],
        datasets: [
          {
            data: [
              Math.max(0, summary.present - summary.late),
              summary.late,
              summary.halfDay,
              summary.absent,
              summary.leave,
              summary.holiday,
            ],
            backgroundColor: ['#10b981', '#f97316', '#f59e0b', '#ef4444', '#3b82f6', '#6366f1'],
            borderWidth: 1,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, font: { size: 11 } } } },
      },
    }),
    [summary],
  );

  const punchTargetRow = dailyBoard.find(
    (r) => String(r.employeeId) === (user.userType === 'employee' ? String(user.id) : punchEmpId),
  );
  const hasFilters = Boolean(search.trim() || statusFilter || departmentFilter || (isAdmin && selectedEmp));
  const isOffStatusForm = ['Absent', 'Leave', 'Holiday'].includes(markForm.status);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Attendance Management"
        subtitle="Server-verified check-in/check-out with actual GPS capture, late/early tracking, leave & holiday integration, and Excel/PDF reports."
        actions={
          <>
            <Button size="sm" variant="secondary" onClick={() => void handleExcelExport()} disabled={exportBusy}>
              <Download className="w-3.5 h-3.5" />
              Excel
            </Button>
            <Button size="sm" variant="secondary" onClick={handlePdfExport}>
              <FileText className="w-3.5 h-3.5" />
              PDF
            </Button>
            <Button size="sm" variant="secondary" onClick={() => window.print()}>
              <Printer className="w-3.5 h-3.5" />
              Print
            </Button>
            <Button size="sm" variant="secondary" onClick={() => void loadData()} disabled={loading}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            {isAdmin && (
              <Button size="sm" onClick={() => openMarkNew()}>
                <Plus className="w-4 h-4" />
                Mark / Correct
              </Button>
            )}
          </>
        }
      />

      {/* Check-in / Check-out Live Action Bar */}
      <Surface className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 no-print">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <Clock className="w-3.5 h-3.5 text-blue-600" />
            <span className="font-semibold text-slate-800 dark:text-slate-100 tabular-nums">
              Server Date: {serverToday} {serverTime ? `· ${serverTime}` : ''}
            </span>
            <span>·</span>
            <span>
              Shift {policy.workStartTime}–{policy.workEndTime} (Grace {policy.graceMinutes}m · Half-day &lt;{policy.halfDayHours}h)
            </span>
          </div>
          {punchTargetRow && selectedDate === serverToday && (
            <div className="text-xs text-slate-600 dark:text-slate-300">
              <span className="font-medium">{punchTargetRow.employeeName}:</span>{' '}
              {punchTargetRow.checkInTime ? (
                <>
                  Checked in at <span className="font-mono tabular-nums font-semibold">{punchTargetRow.checkInTime}</span>
                  {punchTargetRow.checkOutTime ? (
                    <>
                      {' '}
                      · Out at <span className="font-mono tabular-nums font-semibold">{punchTargetRow.checkOutTime}</span> (
                      {punchTargetRow.workingHours.toFixed(2)}h)
                    </>
                  ) : (
                    ' · Currently on duty'
                  )}
                </>
              ) : (
                `Not checked in yet (${punchTargetRow.status})`
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isAdmin && employees.length > 0 && (
            <Select
              value={punchEmpId}
              onChange={(e) => setPunchEmpId(e.target.value)}
              className="w-48"
              aria-label="Employee to punch"
            >
              <option value="">Select Employee</option>
              {employees
                .filter((e) => e.status === 'active')
                .map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name} ({e.employeeCode})
                  </option>
                ))}
            </Select>
          )}
          <Button
            size="sm"
            variant="secondary"
            disabled={punchBusy !== null}
            onClick={() => void handleCheckIn()}
          >
            <LogIn className="w-3.5 h-3.5 text-emerald-600" />
            {punchBusy === 'in' ? 'Checking In...' : 'Check In'}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={punchBusy !== null}
            onClick={() => void handleCheckOut()}
          >
            <LogOut className="w-3.5 h-3.5 text-amber-600" />
            {punchBusy === 'out' ? 'Checking Out...' : 'Check Out'}
          </Button>
        </div>
      </Surface>

      {/* Summary KPI Strip */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        <Surface className="p-4">
          <div className="text-xs text-slate-500">
            {tab === 'daily' ? `Present (${selectedDate})` : `Present (${month})`}
          </div>
          <div className="mt-1 text-2xl font-bold tabular-nums font-display text-emerald-700 dark:text-emerald-400">
            {tab === 'daily' ? dailyCounts.present : summary.present}
          </div>
        </Surface>
        <Surface className="p-4">
          <div className="text-xs text-slate-500">Late Arrivals</div>
          <div className="mt-1 text-2xl font-bold tabular-nums font-display text-orange-700 dark:text-orange-400">
            {tab === 'daily' ? dailyCounts.late : summary.late}
          </div>
        </Surface>
        <Surface className="p-4">
          <div className="text-xs text-slate-500">Half Day</div>
          <div className="mt-1 text-2xl font-bold tabular-nums font-display text-amber-700 dark:text-amber-400">
            {tab === 'daily' ? dailyCounts.halfDay : summary.halfDay}
          </div>
        </Surface>
        <Surface className="p-4">
          <div className="text-xs text-slate-500">Absent</div>
          <div className="mt-1 text-2xl font-bold tabular-nums font-display text-rose-700 dark:text-rose-400">
            {tab === 'daily' ? dailyCounts.absent : summary.absent}
          </div>
        </Surface>
        <Surface className="p-4">
          <div className="text-xs text-slate-500">Leave / Holiday</div>
          <div className="mt-1 text-2xl font-bold tabular-nums font-display text-blue-700 dark:text-blue-400">
            {tab === 'daily'
              ? dailyCounts.leave + dailyCounts.holiday
              : summary.leave + summary.holiday}
          </div>
        </Surface>
        <Surface className="p-4">
          <div className="text-xs text-slate-500">Working Hours</div>
          <div className="mt-1 text-2xl font-bold tabular-nums font-display text-slate-900 dark:text-slate-100">
            {(tab === 'daily' ? dailyCounts.totalHours : summary.totalHours).toFixed(1)}h
          </div>
        </Surface>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 dark:border-slate-800 no-print">
        {(
          [
            { id: 'daily', label: 'Daily Dashboard' },
            { id: 'calendar', label: 'Monthly Calendar' },
            { id: 'history', label: 'Attendance History' },
            { id: 'reports', label: 'Monthly Report & Charts' },
            { id: 'holidays', label: 'Holidays' },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 whitespace-nowrap transition-colors cursor-pointer ${
              tab === t.id
                ? 'border-blue-700 text-blue-700 dark:border-blue-500 dark:text-blue-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loadError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 p-4 flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 text-sm text-rose-800 dark:text-rose-200">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{loadError}</span>
          </div>
          <Button size="sm" variant="secondary" onClick={() => void loadData()}>
            Retry
          </Button>
        </div>
      )}

      {/* Search & Filters Toolbar (hidden on Holidays tab) */}
      {tab !== 'holidays' && (
        <Surface className="p-4 space-y-3 no-print">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 items-end">
            <div className="relative lg:col-span-2">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search employee name, code, dept, notes..."
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-9 pr-3 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
              />
            </div>
            {tab === 'daily' ? (
              <Input
                label="Date"
                type="date"
                value={selectedDate}
                onChange={(e) => {
                  setSelectedDate(e.target.value);
                  if (e.target.value.length >= 7) setMonth(e.target.value.slice(0, 7));
                }}
              />
            ) : (
              <Input
                label="Month"
                type="month"
                value={month}
                onChange={(e) => {
                  setMonth(e.target.value);
                  if (e.target.value && !selectedDate.startsWith(e.target.value)) {
                    setSelectedDate(`${e.target.value}-01`);
                  }
                }}
              />
            )}
            <Select label="Status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="">All Status</option>
              {ATTENDANCE_STATUS_OPTIONS.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
              {tab === 'daily' && <option value="Not Marked">Not Marked</option>}
            </Select>
            <Select label="Department" value={departmentFilter} onChange={(e) => setDepartmentFilter(e.target.value)}>
              <option value="">All Departments</option>
              {departments.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </Select>
            {isAdmin ? (
              <Select label="Employee" value={selectedEmp} onChange={(e) => setSelectedEmp(e.target.value)}>
                <option value="">All Employees</option>
                {employees.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name} ({e.employeeCode})
                  </option>
                ))}
              </Select>
            ) : (
              <div />
            )}
          </div>
          {hasFilters && (
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>Filtered view active</span>
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1 font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset Filters
              </button>
            </div>
          )}
        </Surface>
      )}

      {/* TAB 1: DAILY ATTENDANCE DASHBOARD */}
      {tab === 'daily' && (
        <div className="space-y-4">
          {dailyHoliday && (
            <div className="rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/50 px-4 py-3 text-sm text-indigo-800 dark:text-indigo-200 flex items-center gap-2">
              <Calendar className="w-4 h-4 shrink-0" />
              <span>
                <strong>{dailyHoliday.holidayDate}</strong> is a {dailyHoliday.holidayType} Holiday:{' '}
                <strong>{dailyHoliday.name}</strong>
                {dailyHoliday.description ? ` — ${dailyHoliday.description}` : ''}
              </span>
            </div>
          )}

          {isAdmin && (
            <div className="flex flex-wrap items-center justify-between gap-2 no-print">
              <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                Active Employees: {dailyCounts.totalEmployees} · Not Marked: {dailyCounts.notMarked} · Early Out: {dailyCounts.earlyCheckout}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="secondary" disabled={bulkSyncing} onClick={() => void handleSyncLeaves()}>
                  <CalendarCheck className="w-3.5 h-3.5 text-blue-600" />
                  Sync Approved Leaves
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={bulkSyncing || Boolean(dailyHoliday)}
                  onClick={() => setBulkAbsentOpen(true)}
                >
                  <UserX className="w-3.5 h-3.5 text-rose-600" />
                  Mark Unmarked Absent
                </Button>
              </div>
            </div>
          )}

          <Surface className="overflow-hidden">
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-3">Employee</th>
                    <th className="px-4 py-3">Department</th>
                    <th className="px-4 py-3">Check-In</th>
                    <th className="px-4 py-3">Check-Out</th>
                    <th className="px-4 py-3 text-right">Hours</th>
                    <th className="px-4 py-3">GPS</th>
                    <th className="px-4 py-3">Late / Early</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Notes</th>
                    {isAdmin && <th className="px-4 py-3 text-right no-print">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {loading ? (
                    <tr>
                      <td colSpan={isAdmin ? 10 : 9} className="p-0">
                        <SkeletonRows rows={5} cols={7} />
                      </td>
                    </tr>
                  ) : dailyBoard.length === 0 ? (
                    <tr>
                      <td colSpan={isAdmin ? 10 : 9}>
                        <EmptyState
                          title="No active employees found"
                          description="Add active employees in Employee Management or adjust your search filters."
                        />
                      </td>
                    </tr>
                  ) : (
                    dailyBoard.map((r) => {
                      const inLink = mapsCoordsUrl(r.checkInLat, r.checkInLng);
                      const outLink = mapsCoordsUrl(r.checkOutLat, r.checkOutLng);
                      return (
                        <tr key={r.employeeId} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                          <td className="px-4 py-3">
                            <div className="font-medium text-slate-900 dark:text-slate-100">{r.employeeName}</div>
                            <div className="text-xs font-mono text-slate-500">{r.employeeCode}</div>
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                            <div>{r.department || '—'}</div>
                            {r.pacsName && (
                              <div className="text-[11px] text-blue-700 dark:text-blue-400 truncate max-w-[180px]">
                                {r.pacsCode ? `${r.pacsCode} · ` : ''}{r.pacsName}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 font-mono text-xs tabular-nums">{r.checkInTime || '—'}</td>
                          <td className="px-4 py-3 font-mono text-xs tabular-nums">{r.checkOutTime || '—'}</td>
                          <td className="px-4 py-3 text-right font-mono text-xs tabular-nums">
                            {r.workingHours > 0 ? `${r.workingHours.toFixed(2)}h` : '—'}
                          </td>
                          <td className="px-4 py-3 text-xs whitespace-nowrap">
                            {inLink || outLink ? (
                              <div className="flex flex-col gap-0.5">
                                {inLink && (
                                  <a
                                    href={inLink}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 text-blue-700 dark:text-blue-400 hover:underline"
                                  >
                                    <MapPin className="w-3 h-3" /> In Map <ExternalLink className="w-2.5 h-2.5" />
                                  </a>
                                )}
                                {outLink && (
                                  <a
                                    href={outLink}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 hover:underline"
                                  >
                                    <MapPin className="w-3 h-3" /> Out Map <ExternalLink className="w-2.5 h-2.5" />
                                  </a>
                                )}
                              </div>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-xs whitespace-nowrap">
                            {r.isLate && (
                              <div className="text-orange-700 dark:text-orange-400 tabular-nums">
                                Late {r.lateMinutes > 0 ? `${r.lateMinutes}m` : ''}
                              </div>
                            )}
                            {r.isEarlyCheckout && (
                              <div className="text-amber-700 dark:text-amber-400 tabular-nums">
                                Early {r.earlyMinutes > 0 ? `${r.earlyMinutes}m` : ''}
                              </div>
                            )}
                            {!r.isLate && !r.isEarlyCheckout && <span className="text-slate-400">—</span>}
                          </td>
                          <td className="px-4 py-3">
                            <AttStatusText status={r.status} />
                            {r.isCorrected && (
                              <div className="text-[10px] text-slate-400 mt-0.5">Corrected</div>
                            )}
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-500 max-w-[180px] truncate">
                            {r.notes || '—'}
                          </td>
                          {isAdmin && (
                            <td className="px-4 py-3 text-right no-print">
                              <button
                                type="button"
                                onClick={() =>
                                  openCorrectRecord({
                                    id: r.recordId,
                                    employeeId: r.employeeId,
                                    attendanceDate: r.attendanceDate,
                                    status: r.status,
                                    checkInTime: r.checkInTime,
                                    checkOutTime: r.checkOutTime,
                                    notes: r.notes,
                                    pacsId: r.pacsId ?? null,
                                  })
                                }
                                title="Correct / Mark Attendance"
                                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-blue-700 dark:hover:bg-slate-800 dark:hover:text-blue-400 cursor-pointer"
                              >
                                <Pencil className="w-4 h-4" />
                              </button>
                            </td>
                          )}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Mobile Cards */}
            <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
              {loading ? (
                <SkeletonRows rows={4} cols={2} />
              ) : dailyBoard.length === 0 ? (
                <EmptyState title="No active employees found" description="Try adjusting your filters." />
              ) : (
                dailyBoard.map((r) => (
                  <div key={r.employeeId} className="p-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-semibold text-slate-900 dark:text-slate-100">{r.employeeName}</div>
                        <div className="text-xs text-slate-500">{r.employeeCode} · {r.department || '—'}</div>
                      </div>
                      <AttStatusText status={r.status} />
                    </div>
                    <div className="flex flex-wrap gap-3 text-xs tabular-nums text-slate-600 dark:text-slate-300">
                      <span>In: {r.checkInTime || '—'}</span>
                      <span>Out: {r.checkOutTime || '—'}</span>
                      <span>Hrs: {r.workingHours > 0 ? `${r.workingHours.toFixed(2)}h` : '—'}</span>
                    </div>
                    {isAdmin && (
                      <div className="pt-1 flex justify-end">
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() =>
                            openCorrectRecord({
                              id: r.recordId,
                              employeeId: r.employeeId,
                              attendanceDate: r.attendanceDate,
                              status: r.status,
                              checkInTime: r.checkInTime,
                              checkOutTime: r.checkOutTime,
                              notes: r.notes,
                              pacsId: r.pacsId ?? null,
                            })
                          }
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          Correct
                        </Button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </Surface>
        </div>
      )}

      {/* TAB 2: MONTHLY ATTENDANCE CALENDAR */}
      {tab === 'calendar' && (
        <Surface className="p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold font-display text-slate-900 dark:text-slate-100">
              Monthly Attendance Calendar ({month})
            </h3>
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
              <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" />Present</span>
              <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-orange-500" />Late</span>
              <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-amber-500" />Half Day</span>
              <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-rose-500" />Absent</span>
              <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-blue-500" />Leave</span>
              <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-indigo-500" />Holiday</span>
            </div>
          </div>

          <div className="grid grid-cols-7 gap-2 text-center text-xs font-medium text-slate-500">
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
              <div key={d} className="py-1">{d}</div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-2">
            {Array.from({ length: firstDayOffset }).map((_, i) => (
              <div key={`pad-${i}`} className="min-h-[84px] rounded-lg bg-slate-50/40 dark:bg-slate-900/20" />
            ))}
            {calendarDays.map((day) => {
              const isToday = day.date === serverToday;
              const isHol = Boolean(day.holidayName);
              const hasIssues = day.absent > 0;
              const hasPresent = day.present > 0 || day.halfDay > 0;
              return (
                <button
                  type="button"
                  key={day.date}
                  onClick={() => {
                    setSelectedDate(day.date);
                    setTab('daily');
                  }}
                  className={`min-h-[84px] text-left rounded-lg border p-2 transition-colors cursor-pointer ${
                    isToday ? 'ring-2 ring-blue-600/60' : ''
                  } ${
                    isHol
                      ? 'border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/40'
                      : hasIssues && !hasPresent
                        ? 'border-rose-200 dark:border-rose-900 bg-rose-50/60 dark:bg-rose-950/30'
                        : hasPresent
                          ? 'border-emerald-200 dark:border-emerald-900 bg-emerald-50/60 dark:bg-emerald-950/30'
                          : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold tabular-nums text-slate-800 dark:text-slate-100">
                      {Number(day.date.slice(8))}
                    </span>
                    {isToday && <span className="text-[10px] font-semibold text-blue-700 dark:text-blue-400">Today</span>}
                  </div>
                  {isHol && (
                    <div className="mt-1 text-[10px] font-medium text-indigo-700 dark:text-indigo-300 truncate">
                      {day.holidayName}
                    </div>
                  )}
                  <div className="mt-1.5 space-y-0.5 text-[10px] tabular-nums">
                    {day.present > 0 && <div className="text-emerald-700 dark:text-emerald-400">{day.present} Present</div>}
                    {day.late > 0 && <div className="text-orange-700 dark:text-orange-400">{day.late} Late</div>}
                    {day.halfDay > 0 && <div className="text-amber-700 dark:text-amber-400">{day.halfDay} Half Day</div>}
                    {day.absent > 0 && <div className="text-rose-700 dark:text-rose-400">{day.absent} Absent</div>}
                    {day.leave > 0 && <div className="text-blue-700 dark:text-blue-400">{day.leave} Leave</div>}
                  </div>
                </button>
              );
            })}
          </div>
          <p className="text-xs text-slate-500">Click any date tile to inspect or manage attendance on that day.</p>
        </Surface>
      )}

      {/* TAB 3: ATTENDANCE HISTORY LOG */}
      {tab === 'history' && (
        <Surface className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3">Date</th>
                  <th className="px-4 py-3">Employee</th>
                  <th className="px-4 py-3">Check-In</th>
                  <th className="px-4 py-3">Check-Out</th>
                  <th className="px-4 py-3 text-right">Hours</th>
                  <th className="px-4 py-3">GPS</th>
                  <th className="px-4 py-3">Flags</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Audit</th>
                  {isAdmin && <th className="px-4 py-3 text-right no-print">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {loading ? (
                  <tr>
                    <td colSpan={isAdmin ? 10 : 9} className="p-0">
                      <SkeletonRows rows={5} cols={8} />
                    </td>
                  </tr>
                ) : records.length === 0 ? (
                  <tr>
                    <td colSpan={isAdmin ? 10 : 9}>
                      <EmptyState
                        title="No attendance history for this period"
                        description="Check-ins, check-outs, and marked entries for this month will appear here."
                      />
                    </td>
                  </tr>
                ) : (
                  records.map((r) => {
                    const inLink = mapsCoordsUrl(r.checkInLat, r.checkInLng);
                    const outLink = mapsCoordsUrl(r.checkOutLat, r.checkOutLng);
                    return (
                      <tr key={r.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-3 text-xs tabular-nums whitespace-nowrap">{r.attendanceDate}</td>
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900 dark:text-slate-100">{r.employeeName}</div>
                          <div className="text-xs font-mono text-slate-500">{r.employeeCode} · {r.department || '—'}</div>
                          {r.pacsName && (
                            <div className="text-[11px] text-blue-700 dark:text-blue-400 truncate max-w-[200px]">
                              {r.pacsCode ? `${r.pacsCode} · ` : ''}{r.pacsName}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs tabular-nums">{r.checkInTime || '—'}</td>
                        <td className="px-4 py-3 font-mono text-xs tabular-nums">{r.checkOutTime || '—'}</td>
                        <td className="px-4 py-3 text-right font-mono text-xs tabular-nums">{r.workingHours.toFixed(2)}h</td>
                        <td className="px-4 py-3 text-xs whitespace-nowrap">
                          {inLink && (
                            <a href={inLink} target="_blank" rel="noopener noreferrer" className="text-blue-700 dark:text-blue-400 hover:underline mr-2">
                              In
                            </a>
                          )}
                          {outLink && (
                            <a href={outLink} target="_blank" rel="noopener noreferrer" className="text-emerald-700 dark:text-emerald-400 hover:underline">
                              Out
                            </a>
                          )}
                          {!inLink && !outLink && <span className="text-slate-400">—</span>}
                        </td>
                        <td className="px-4 py-3 text-xs whitespace-nowrap">
                          {[
                            r.isLate ? `Late (${r.lateMinutes ?? 0}m)` : '',
                            r.isEarlyCheckout ? `Early (${r.earlyMinutes ?? 0}m)` : '',
                          ]
                            .filter(Boolean)
                            .join(' · ') || '—'}
                        </td>
                        <td className="px-4 py-3">
                          <AttStatusText status={r.status} />
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-500 whitespace-nowrap">
                          {r.isCorrected ? `Corrected by ${r.updatedBy || 'Admin'}` : 'Auto'}
                        </td>
                        {isAdmin && (
                          <td className="px-4 py-3 text-right no-print">
                            <button
                              type="button"
                              onClick={() =>
                                openCorrectRecord({
                                  id: r.id,
                                  employeeId: r.employeeId,
                                  attendanceDate: r.attendanceDate,
                                  status: r.status,
                                  checkInTime: r.checkInTime,
                                  checkOutTime: r.checkOutTime,
                                  notes: r.notes,
                                  pacsId: r.pacsId ?? null,
                                })
                              }
                              aria-label={`Correct attendance ${r.id}`}
                              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-blue-700 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </Surface>
      )}

      {/* TAB 4: MONTHLY REPORT & CHARTS */}
      {tab === 'reports' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <Surface className="lg:col-span-8 p-5">
              <div className="flex items-center gap-2 mb-3">
                <BarChart3 className="w-4 h-4 text-blue-700 dark:text-blue-400" />
                <h3 className="text-sm font-semibold font-display text-slate-900 dark:text-slate-100">
                  Daily Attendance Trend ({month})
                </h3>
              </div>
              <ChartCanvas config={dailyTrendConfig} height={260} />
            </Surface>
            <Surface className="lg:col-span-4 p-5">
              <h3 className="text-sm font-semibold font-display text-slate-900 dark:text-slate-100 mb-3">
                Status Distribution ({month})
              </h3>
              <ChartCanvas config={statusDistConfig} height={260} />
            </Surface>
          </div>

          <Surface className="overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h3 className="text-sm font-semibold font-display text-slate-900 dark:text-slate-100">
                Employee-wise Monthly Attendance Summary ({month})
              </h3>
              <span className="text-xs text-slate-500 tabular-nums">Avg Shift: {summary.avgHours.toFixed(2)}h</span>
            </div>
            {monthlySummary.length === 0 ? (
              <EmptyState title="No employee data for this month" description="Active employees and their monthly totals will appear here." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="px-4 py-3">Employee</th>
                      <th className="px-4 py-3">Present</th>
                      <th className="px-4 py-3">Late</th>
                      <th className="px-4 py-3">Half Day</th>
                      <th className="px-4 py-3">Absent</th>
                      <th className="px-4 py-3">Leave</th>
                      <th className="px-4 py-3">Holiday</th>
                      <th className="px-4 py-3">Early Out</th>
                      <th className="px-4 py-3 text-right">Total Hrs</th>
                      <th className="px-4 py-3 text-right">Avg Hrs</th>
                      <th className="px-4 py-3 text-right">Rate</th>
                      <th className="px-4 py-3 text-right no-print">History</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {monthlySummary.map((r) => (
                      <tr key={r.employeeId} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-3">
                          <div className="font-medium text-slate-900 dark:text-slate-100">{r.employeeName}</div>
                          <div className="text-xs font-mono text-slate-500">{r.employeeCode} · {r.department || '—'}</div>
                        </td>
                        <td className="px-4 py-3 tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">{r.present}</td>
                        <td className="px-4 py-3 tabular-nums text-orange-700 dark:text-orange-400">{r.late}</td>
                        <td className="px-4 py-3 tabular-nums text-amber-700 dark:text-amber-400">{r.halfDay}</td>
                        <td className="px-4 py-3 tabular-nums text-rose-700 dark:text-rose-400">{r.absent}</td>
                        <td className="px-4 py-3 tabular-nums text-blue-700 dark:text-blue-400">{r.leave}</td>
                        <td className="px-4 py-3 tabular-nums text-indigo-700 dark:text-indigo-400">{r.holiday}</td>
                        <td className="px-4 py-3 tabular-nums text-slate-600 dark:text-slate-300">{r.earlyCheckout}</td>
                        <td className="px-4 py-3 text-right font-mono text-xs tabular-nums">{r.totalHours.toFixed(2)}h</td>
                        <td className="px-4 py-3 text-right font-mono text-xs tabular-nums">{r.avgHours.toFixed(2)}h</td>
                        <td className="px-4 py-3 text-right tabular-nums font-semibold">{r.attendanceRate}%</td>
                        <td className="px-4 py-3 text-right no-print">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedEmp(String(r.employeeId));
                              setTab('history');
                            }}
                            className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                          >
                            View History
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Surface>
        </div>
      )}

      {/* TAB 5: HOLIDAY MANAGEMENT */}
      {tab === 'holidays' && (
        <Surface className="overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold font-display text-slate-900 dark:text-slate-100">
                Holiday Calendar Management
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Holidays are reflected automatically across the daily dashboard, monthly calendar, and reports.
              </p>
            </div>
            {isAdmin && (
              <Button size="sm" onClick={() => setHolidayOpen(true)}>
                <Plus className="w-4 h-4" />
                Add Holiday
              </Button>
            )}
          </div>
          {allHolidays.length === 0 ? (
            <EmptyState
              title="No holidays configured"
              description="Add public or company holidays so employees are not mistakenly marked absent."
              actionLabel={isAdmin ? 'Add First Holiday' : undefined}
              onAction={isAdmin ? () => setHolidayOpen(true) : undefined}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-3">Date</th>
                    <th className="px-4 py-3">Holiday Name</th>
                    <th className="px-4 py-3">Type</th>
                    <th className="px-4 py-3">Description</th>
                    <th className="px-4 py-3">Added By</th>
                    {isAdmin && <th className="px-4 py-3 text-right no-print">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {allHolidays.map((h) => (
                    <tr key={h.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-3 font-mono text-xs tabular-nums whitespace-nowrap">{h.holidayDate}</td>
                      <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100">{h.name}</td>
                      <td className="px-4 py-3 text-xs text-indigo-700 dark:text-indigo-400 font-semibold">{h.holidayType}</td>
                      <td className="px-4 py-3 text-xs text-slate-500">{h.description || '—'}</td>
                      <td className="px-4 py-3 text-xs text-slate-500">{h.createdBy || '—'}</td>
                      {isAdmin && (
                        <td className="px-4 py-3 text-right no-print">
                          <button
                            type="button"
                            onClick={() => setDeleteHolidayTarget(h)}
                            aria-label={`Delete holiday ${h.name}`}
                            className="p-1.5 rounded-lg text-slate-500 hover:bg-rose-50 hover:text-rose-700 dark:hover:bg-rose-950/50 dark:hover:text-rose-400 cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Surface>
      )}

      {/* Mark / Admin Correct Attendance Modal */}
      <Modal
        open={markOpen}
        title={markEditingId ? 'Correct Attendance Record' : 'Mark Employee Attendance'}
        onClose={() => !markSaving && setMarkOpen(false)}
        maxWidth="max-w-lg"
      >
        <form onSubmit={handleSaveMark} className="space-y-4">
          <div className="rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/50 px-3 py-2 text-xs text-blue-800 dark:text-blue-200 flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
            <span>Every manual entry or correction is permanently recorded in the Audit Log with your account and timestamp.</span>
          </div>
          {markError && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 px-3 py-2 text-xs text-rose-700 dark:text-rose-200">
              {markError}
            </div>
          )}
          <Select
            label="Employee *"
            required
            disabled={Boolean(markEditingId)}
            value={markForm.employeeId}
            onChange={(e) => setMarkForm({ ...markForm, employeeId: e.target.value })}
          >
            <option value="">Select Employee</option>
            {employees.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name} ({e.employeeCode})
              </option>
            ))}
          </Select>
          <div className="grid sm:grid-cols-2 gap-4">
            <Input
              label="Attendance Date *"
              type="date"
              required
              disabled={Boolean(markEditingId)}
              value={markForm.attendanceDate}
              onChange={(e) => setMarkForm({ ...markForm, attendanceDate: e.target.value })}
            />
            <Select
              label="Status *"
              value={markForm.status}
              onChange={(e) => setMarkForm({ ...markForm, status: e.target.value })}
            >
              {ATTENDANCE_STATUS_OPTIONS.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </Select>
          </div>
          {!isOffStatusForm && (
            <>
              <div className="grid sm:grid-cols-2 gap-4">
                <Input
                  label="Check-In Time"
                  type="time"
                  value={markForm.checkInTime}
                  onChange={(e) => setMarkForm({ ...markForm, checkInTime: e.target.value })}
                />
                <Input
                  label="Check-Out Time"
                  type="time"
                  value={markForm.checkOutTime}
                  onChange={(e) => setMarkForm({ ...markForm, checkOutTime: e.target.value })}
                />
              </div>
              <div className="text-xs text-slate-500 flex items-center justify-between rounded-lg bg-slate-50 dark:bg-slate-800/50 px-3 py-2">
                <span>Calculated Working Hours (auto)</span>
                <span className="font-mono font-semibold text-slate-800 dark:text-slate-100 tabular-nums">
                  {previewWorkingHours(markForm.checkInTime, markForm.checkOutTime)}
                </span>
              </div>
            </>
          )}
          <Select
            label="PACS Location (optional)"
            value={markForm.pacsId}
            onChange={(e) => setMarkForm({ ...markForm, pacsId: e.target.value })}
          >
            <option value="">No specific PACS</option>
            {pacsList.map((p) => (
              <option key={p.id} value={String(p.id)}>
                {p.customerCode} — {p.name}
              </option>
            ))}
          </Select>
          <Textarea
            label="Reason / Remarks"
            rows={2}
            placeholder="Reason for marking or correcting attendance"
            value={markForm.notes}
            onChange={(e) => setMarkForm({ ...markForm, notes: e.target.value })}
          />
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
            <Button type="button" variant="secondary" disabled={markSaving} onClick={() => setMarkOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={markSaving}>
              {markSaving ? 'Saving...' : 'Save Attendance'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Add Holiday Modal */}
      <Modal
        open={holidayOpen}
        title="Add Company / Public Holiday"
        onClose={() => !holidaySaving && setHolidayOpen(false)}
        maxWidth="max-w-md"
      >
        <form onSubmit={handleCreateHoliday} className="space-y-4">
          {holidayError && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 px-3 py-2 text-xs text-rose-700 dark:text-rose-200">
              {holidayError}
            </div>
          )}
          <Input
            label="Holiday Date *"
            type="date"
            required
            value={holidayForm.holidayDate}
            onChange={(e) => setHolidayForm({ ...holidayForm, holidayDate: e.target.value })}
          />
          <Input
            label="Holiday Name *"
            required
            placeholder="e.g. Republic Day, Diwali"
            value={holidayForm.name}
            onChange={(e) => setHolidayForm({ ...holidayForm, name: e.target.value })}
          />
          <Select
            label="Holiday Type"
            value={holidayForm.holidayType}
            onChange={(e) => setHolidayForm({ ...holidayForm, holidayType: e.target.value })}
          >
            <option value="Public">Public</option>
            <option value="Company">Company</option>
            <option value="Optional">Optional</option>
          </Select>
          <Textarea
            label="Description"
            rows={2}
            value={holidayForm.description}
            onChange={(e) => setHolidayForm({ ...holidayForm, description: e.target.value })}
          />
          <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={holidayForm.applyToAttendance}
              onChange={(e) => setHolidayForm({ ...holidayForm, applyToAttendance: e.target.checked })}
              className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
            />
            Automatically mark all unmarked active employees as Holiday on this date
          </label>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
            <Button type="button" variant="secondary" disabled={holidaySaving} onClick={() => setHolidayOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={holidaySaving}>
              {holidaySaving ? 'Saving...' : 'Save Holiday'}
            </Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={bulkAbsentOpen}
        title="Mark Unmarked Employees Absent"
        message={`All active employees without an attendance entry or approved leave on ${selectedDate} will be marked Absent. This action is recorded in the Audit Log.`}
        confirmLabel="Mark Absent"
        danger
        onCancel={() => setBulkAbsentOpen(false)}
        onConfirm={() => void handleBulkMarkAbsent()}
      />

      <ConfirmDialog
        open={Boolean(deleteHolidayTarget)}
        title="Remove Holiday"
        message={
          deleteHolidayTarget
            ? `Remove "${deleteHolidayTarget.name}" (${deleteHolidayTarget.holidayDate}) from the holiday calendar? Existing historical attendance rows will be preserved.`
            : ''
        }
        confirmLabel="Remove Holiday"
        danger
        onCancel={() => setDeleteHolidayTarget(null)}
        onConfirm={() => void handleConfirmDeleteHoliday()}
      />
    </div>
  );
}
