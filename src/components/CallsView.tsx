import React, { useEffect, useMemo, useState } from 'react';
import {
  Plus,
  RefreshCw,
  Search,
  Eye,
  Pencil,
  Download,
  FileText,
  Clock,
  CheckCircle2,
  RotateCcw,
  Tag,
  BarChart3,
  ClipboardList,
  Building2,
  Paperclip,
  AlertCircle,
  Power,
  X,
  MapPin,
} from 'lucide-react';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { apiRequest, downloadAuthenticatedFile } from '../lib/api.ts';
import { GpsMapPreview, type GpsPin } from './ui/GpsMapPreview.tsx';
import type {
  AuthUser,
  CallLogReason,
  CallRecord,
  Customer,
  Employee,
} from '../types.ts';
import {
  Button,
  EmptyState,
  Input,
  Modal,
  PageHeader,
  Select,
  SkeletonRows,
  StatusText,
  Surface,
  Textarea,
} from './ui/Primitives.tsx';

type CallsTab = 'logs' | 'reasons' | 'analytics';

interface BucketSummary {
  total: number;
  open: number;
  closed: number;
  avgDurationMinutes: number;
}

interface CallsApiResponse {
  calls: CallRecord[];
  total: number;
  counts: {
    total: number;
    todayTotal: number;
    open: number;
    closed: number;
    avgDurationMinutes: number;
  };
  reports: {
    daily: BucketSummary;
    weekly: BucketSummary;
    monthly: BucketSummary;
  };
  activeCallLog: CallRecord | null;
  employeeSummary: Array<{
    employeeId: number | null;
    employeeCode: string;
    employeeName: string;
    total: number;
    open: number;
    closed: number;
    totalDurationMinutes: number;
    lastCallDate: string;
  }>;
  pacsSummary: Array<{
    customerId: number | null;
    pacsCode: string;
    customerName: string;
    total: number;
    open: number;
    closed: number;
    totalDurationMinutes: number;
    lastCallDate: string;
  }>;
  reasonSummary: Array<{
    reasonId: number | null;
    reasonName: string;
    total: number;
    open: number;
    closed: number;
    totalDurationMinutes: number;
  }>;
}

const MAX_ATTACHMENT_BYTES = 3 * 1024 * 1024;
const ALLOWED_ATTACHMENT_MIME = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'application/pdf',
];

function isAdminUser(user: AuthUser): boolean {
  return (
    user.userType === 'admin' ||
    ['admin', 'super_admin', 'superadmin'].includes(user.roleSlug.toLowerCase())
  );
}

function getTodayIst(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function formatDuration(minutes?: number | null): string {
  if (minutes === null || minutes === undefined || Number.isNaN(minutes)) return '—';
  if (minutes <= 0) return '< 1m';
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
}

function elapsedMinutesFrom(iso?: string | null, fallbackIso?: string): number {
  const src = iso || fallbackIso;
  if (!src) return 0;
  const ms = new Date(src).getTime();
  if (Number.isNaN(ms)) return 0;
  return Math.max(0, Math.floor((Date.now() - ms) / 60000));
}

function isSafeAttachmentUrl(val?: string | null): boolean {
  if (!val) return false;
  const s = val.trim();
  if (/^https?:\/\//i.test(s)) return true;
  if (/^data:(image\/(jpeg|jpg|png|webp)|application\/pdf);base64,[A-Za-z0-9+/=\s]+$/i.test(s)) {
    return true;
  }
  return false;
}

function isImageAttachment(val?: string | null): boolean {
  if (!val || !isSafeAttachmentUrl(val)) return false;
  const s = val.trim().toLowerCase();
  if (s.startsWith('data:image/')) return true;
  return /\.(png|jpe?g|webp)(\?.*)?$/i.test(s);
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('Failed to read selected file.'));
    reader.readAsDataURL(file);
  });
}

export function CallsView({
  user,
  onNotify,
}: {
  user: AuthUser;
  onNotify: (type: 'success' | 'error' | 'info', msg: string) => void;
}) {
  const admin = isAdminUser(user);
  const isEmployee = user.userType === 'employee';
  const canCreate = admin || user.permissions?.calls?.canCreate !== false;
  const canExport = admin || user.permissions?.calls?.canExport !== false;

  const [tab, setTab] = useState<CallsTab>('logs');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [data, setData] = useState<CallsApiResponse | null>(null);
  const [reasons, setReasons] = useState<CallLogReason[]>([]);
  const [pacsList, setPacsList] = useState<Customer[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);

  // Live ticker so active Open Call Log elapsed time refreshes cleanly
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setTick((n) => n + 1), 30000);
    return () => window.clearInterval(t);
  }, []);

  // Filters
  const [search, setSearch] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [filterPacsId, setFilterPacsId] = useState('');
  const [filterEmployeeId, setFilterEmployeeId] = useState('');
  const [filterReasonId, setFilterReasonId] = useState('');
  const [filterFromDate, setFilterFromDate] = useState('');
  const [filterToDate, setFilterToDate] = useState('');

  // Modals
  const [startOpen, setStartOpen] = useState(false);
  const [closeTarget, setCloseTarget] = useState<CallRecord | null>(null);
  const [editTarget, setEditTarget] = useState<CallRecord | null>(null);
  const [reopenTarget, setReopenTarget] = useState<CallRecord | null>(null);
  const [viewTarget, setViewTarget] = useState<CallRecord | null>(null);

  // Start form
  const [startPacsId, setStartPacsId] = useState('');
  const [startEmployeeId, setStartEmployeeId] = useState(isEmployee ? String(user.id) : '');
  const [startVisitDate, setStartVisitDate] = useState(getTodayIst());
  const [startReasonId, setStartReasonId] = useState('');
  const [startRemarks, setStartRemarks] = useState('');
  const [startAttachment, setStartAttachment] = useState('');
  const [startGps, setStartGps] = useState<{
    status: 'idle' | 'capturing' | 'captured' | 'denied' | 'unavailable' | 'timeout';
    latitude: number | null;
    longitude: number | null;
    accuracy: number | null;
  }>({ status: 'idle', latitude: null, longitude: null, accuracy: null });

  // Close form
  const [closeSolution, setCloseSolution] = useState('');
  const [closeRemarks, setCloseRemarks] = useState('');
  const [closeAttachment, setCloseAttachment] = useState('');
  const [closeGps, setCloseGps] = useState<{
    status: 'idle' | 'capturing' | 'captured' | 'denied' | 'unavailable' | 'timeout';
    latitude: number | null;
    longitude: number | null;
    accuracy: number | null;
  }>({ status: 'idle', latitude: null, longitude: null, accuracy: null });

  // Edit Open form
  const [editReasonId, setEditReasonId] = useState('');
  const [editRemarks, setEditRemarks] = useState('');
  const [editAttachment, setEditAttachment] = useState('');

  // Reopen form
  const [reopenReason, setReopenReason] = useState('');

  // Reason Master modal
  const [reasonModalOpen, setReasonModalOpen] = useState(false);
  const [editingReason, setEditingReason] = useState<CallLogReason | null>(null);
  const [reasonName, setReasonName] = useState('');
  const [reasonDesc, setReasonDesc] = useState('');
  const [reasonStatus, setReasonStatus] = useState<'active' | 'inactive'>('active');

  const activeReasons = useMemo(
    () => reasons.filter((r) => r.status === 'active'),
    [reasons],
  );

  const selectedStartPacs = useMemo(
    () => pacsList.find((p) => String(p.id) === startPacsId) ?? null,
    [pacsList, startPacsId],
  );

  function buildFilterQuery(): URLSearchParams {
    const qs = new URLSearchParams();
    if (search.trim()) qs.set('search', search.trim());
    if (filterStatus) qs.set('status', filterStatus);
    if (filterPacsId) qs.set('pacsId', filterPacsId);
    if (filterEmployeeId) qs.set('employeeId', filterEmployeeId);
    if (filterReasonId) qs.set('reasonId', filterReasonId);
    if (filterFromDate) qs.set('fromDate', filterFromDate);
    if (filterToDate) qs.set('toDate', filterToDate);
    return qs;
  }

  async function loadAll(useCurrentFilters = true) {
    setLoading(true);
    try {
      const qs = useCurrentFilters ? buildFilterQuery().toString() : '';
      const [callsRes, reasonsRes, pacsRes, empRes] = await Promise.all([
        apiRequest<CallsApiResponse>(`/api/calls${qs ? `?${qs}` : ''}`),
        apiRequest<{ reasons: CallLogReason[] }>('/api/call-reasons'),
        apiRequest<{ pacs?: Customer[]; customers?: Customer[] }>('/api/pacs?pageSize=200').catch(() => ({
          pacs: [],
          customers: [],
        })),
        admin
          ? apiRequest<{ employees: Employee[] }>('/api/employees').catch(() => ({ employees: [] }))
          : Promise.resolve({ employees: [] as Employee[] }),
      ]);
      setData(callsRes);
      setReasons(reasonsRes.reasons ?? []);
      setPacsList(pacsRes.pacs ?? pacsRes.customers ?? []);
      if (admin) setEmployees(empRes.employees ?? []);
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to load Call Logs.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll(false);
  }, []);

  function resetFilters() {
    setSearch('');
    setFilterStatus('');
    setFilterPacsId('');
    setFilterEmployeeId('');
    setFilterReasonId('');
    setFilterFromDate('');
    setFilterToDate('');
    void loadAll(false);
  }

  function captureRealGps(
    setter: React.Dispatch<
      React.SetStateAction<{
        status: 'idle' | 'capturing' | 'captured' | 'denied' | 'unavailable' | 'timeout';
        latitude: number | null;
        longitude: number | null;
        accuracy: number | null;
      }>
    >,
  ) {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setter({ status: 'unavailable', latitude: null, longitude: null, accuracy: null });
      return;
    }
    setter({ status: 'capturing', latitude: null, longitude: null, accuracy: null });
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setter({
          status: 'captured',
          latitude: Number(pos.coords.latitude.toFixed(6)),
          longitude: Number(pos.coords.longitude.toFixed(6)),
          accuracy: pos.coords.accuracy != null ? Number(pos.coords.accuracy.toFixed(1)) : null,
        });
      },
      (err) => {
        const status =
          err.code === err.PERMISSION_DENIED
            ? 'denied'
            : err.code === err.TIMEOUT
              ? 'timeout'
              : 'unavailable';
        setter({ status, latitude: null, longitude: null, accuracy: null });
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    );
  }

  function openStartModal() {
    if (isEmployee && data?.activeCallLog) {
      onNotify(
        'info',
        `You already have an open Call Log (${data.activeCallLog.callCode}). Please close it before starting a new visit.`,
      );
      return;
    }
    if (activeReasons.length === 0) {
      onNotify(
        'info',
        admin
          ? 'Please add at least one active Reason in the Reason Master tab first.'
          : 'No active Call Log Reasons are configured. Please contact your administrator.',
      );
      return;
    }
    setStartPacsId(user.pacsId ? String(user.pacsId) : '');
    setStartEmployeeId(isEmployee ? String(user.id) : '');
    setStartVisitDate(getTodayIst());
    setStartReasonId(activeReasons[0] ? String(activeReasons[0].id) : '');
    setStartRemarks('');
    setStartAttachment('');
    setStartOpen(true);
    captureRealGps(setStartGps);
  }

  async function handleAttachmentPick(
    e: React.ChangeEvent<HTMLInputElement>,
    setter: (val: string) => void,
  ) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!ALLOWED_ATTACHMENT_MIME.includes(file.type)) {
      onNotify('error', 'Only PDF, JPEG, PNG, or WebP attachments are allowed.');
      return;
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      onNotify('error', 'Attachment file must be 3 MB or smaller.');
      return;
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      setter(dataUrl);
      onNotify('success', `Attached "${file.name}".`);
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to read attachment.');
    }
  }

  async function submitStartCallLog(e: React.FormEvent) {
    e.preventDefault();
    if (!startPacsId) {
      onNotify('error', 'Please select a PACS society.');
      return;
    }
    if (!isEmployee && !startEmployeeId) {
      onNotify('error', 'Please select an employee.');
      return;
    }
    if (!startReasonId) {
      onNotify('error', 'Please select a reason from the Reason Master.');
      return;
    }
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        pacsId: Number(startPacsId),
        reasonId: Number(startReasonId),
        visitDate: startVisitDate,
        remarks: startRemarks.trim(),
        startAttachmentUrl: startAttachment.trim(),
        latitude: startGps.latitude,
        longitude: startGps.longitude,
        accuracy: startGps.accuracy,
        gpsStatus: startGps.status === 'idle' || startGps.status === 'capturing' ? 'unavailable' : startGps.status,
      };
      if (!isEmployee) payload.employeeId = Number(startEmployeeId);
      const res = await apiRequest<{ call: CallRecord }>('/api/calls', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setStartOpen(false);
      const gpsMsg =
        startGps.status === 'captured'
          ? ` with GPS${startGps.accuracy != null ? ` (±${startGps.accuracy}m)` : ''}`
          : startGps.status === 'denied'
            ? ' (GPS permission denied — saved without coordinates)'
            : ' (GPS unavailable — saved without coordinates)';
      onNotify('success', `Started Call Log ${res.call.callCode} at ${res.call.pacsName}${gpsMsg}.`);
      await loadAll(true);
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to start Call Log.');
    } finally {
      setSaving(false);
    }
  }

  function openCloseModal(record: CallRecord) {
    setCloseTarget(record);
    setCloseSolution('');
    setCloseRemarks('');
    setCloseAttachment('');
    captureRealGps(setCloseGps);
  }

  async function submitCloseCallLog(e: React.FormEvent) {
    e.preventDefault();
    if (!closeTarget) return;
    if (closeSolution.trim().length < 3) {
      onNotify('error', 'Solution / Work Completed is mandatory (at least 3 characters).');
      return;
    }
    setSaving(true);
    try {
      const res = await apiRequest<{ call: CallRecord }>(`/api/calls/${closeTarget.id}/close`, {
        method: 'POST',
        body: JSON.stringify({
          solution: closeSolution.trim(),
          closingRemarks: closeRemarks.trim(),
          closeAttachmentUrl: closeAttachment.trim(),
          latitude: closeGps.latitude,
          longitude: closeGps.longitude,
          accuracy: closeGps.accuracy,
          gpsStatus: closeGps.status === 'idle' || closeGps.status === 'capturing' ? 'unavailable' : closeGps.status,
        }),
      });
      setCloseTarget(null);
      const gpsMsg =
        closeGps.status === 'captured'
          ? ` · GPS${closeGps.accuracy != null ? ` (±${closeGps.accuracy}m)` : ''}`
          : closeGps.status === 'denied'
            ? ' · GPS denied'
            : '';
      onNotify(
        'success',
        `Closed ${res.call.callCode} (${res.call.visitDurationLabel || formatDuration(res.call.visitDurationMinutes)})${gpsMsg}.`,
      );
      await loadAll(true);
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to close Call Log.');
    } finally {
      setSaving(false);
    }
  }

  function openEditModal(record: CallRecord) {
    setEditTarget(record);
    setEditReasonId(record.reasonId ? String(record.reasonId) : '');
    setEditRemarks(record.remarks || '');
    setEditAttachment(record.startAttachmentUrl || '');
  }

  async function submitEditCallLog(e: React.FormEvent) {
    e.preventDefault();
    if (!editTarget) return;
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        remarks: editRemarks.trim(),
        startAttachmentUrl: editAttachment.trim(),
      };
      if (editReasonId) payload.reasonId = Number(editReasonId);
      await apiRequest(`/api/calls/${editTarget.id}`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      setEditTarget(null);
      onNotify('success', `Updated Call Log ${editTarget.callCode}.`);
      await loadAll(true);
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to update Call Log.');
    } finally {
      setSaving(false);
    }
  }

  async function submitReopenCallLog(e: React.FormEvent) {
    e.preventDefault();
    if (!reopenTarget) return;
    if (reopenReason.trim().length < 3) {
      onNotify('error', 'Please enter a valid audit reason to reopen this Call Log.');
      return;
    }
    setSaving(true);
    try {
      await apiRequest(`/api/calls/${reopenTarget.id}/reopen`, {
        method: 'POST',
        body: JSON.stringify({ reason: reopenReason.trim() }),
      });
      setReopenTarget(null);
      setReopenReason('');
      onNotify('success', `Reopened Call Log ${reopenTarget.callCode}.`);
      await loadAll(true);
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to reopen Call Log.');
    } finally {
      setSaving(false);
    }
  }

  function openAddReasonModal() {
    setEditingReason(null);
    setReasonName('');
    setReasonDesc('');
    setReasonStatus('active');
    setReasonModalOpen(true);
  }

  function openEditReasonModal(r: CallLogReason) {
    setEditingReason(r);
    setReasonName(r.reasonName);
    setReasonDesc(r.description || '');
    setReasonStatus(r.status);
    setReasonModalOpen(true);
  }

  async function submitReason(e: React.FormEvent) {
    e.preventDefault();
    if (reasonName.trim().length < 2) {
      onNotify('error', 'Reason name must be at least 2 characters.');
      return;
    }
    setSaving(true);
    try {
      if (editingReason) {
        await apiRequest(`/api/call-reasons/${editingReason.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            reasonName: reasonName.trim(),
            description: reasonDesc.trim(),
            status: reasonStatus,
          }),
        });
        onNotify('success', `Updated reason "${reasonName.trim()}".`);
      } else {
        await apiRequest('/api/call-reasons', {
          method: 'POST',
          body: JSON.stringify({
            reasonName: reasonName.trim(),
            description: reasonDesc.trim(),
            status: reasonStatus,
          }),
        });
        onNotify('success', `Added reason "${reasonName.trim()}".`);
      }
      setReasonModalOpen(false);
      await loadAll(true);
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to save reason.');
    } finally {
      setSaving(false);
    }
  }

  async function toggleReasonStatus(r: CallLogReason) {
    try {
      const next = r.status === 'active' ? 'inactive' : 'active';
      await apiRequest(`/api/call-reasons/${r.id}`, {
        method: 'PUT',
        body: JSON.stringify({ status: next }),
      });
      onNotify('success', `Reason "${r.reasonName}" marked ${next}.`);
      await loadAll(true);
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to update reason status.');
    }
  }

  async function handleExportExcel() {
    try {
      await downloadAuthenticatedFile('/api/calls/export?format=xlsx', 'pacs-call-logs.xlsx');
      onNotify('success', 'Excel report downloaded.');
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Excel export failed.');
    }
  }

  function handleExportPdf() {
    const rows = data?.calls ?? [];
    if (rows.length === 0) {
      onNotify('info', 'No Call Logs available to export.');
      return;
    }
    const doc = new jsPDF({ orientation: 'landscape' });
    doc.setFontSize(14);
    doc.text('PACS Visit Call Logs & Issue Resolution Report', 14, 15);
    doc.setFontSize(9);
    doc.setTextColor(100);
    doc.text(`Generated: ${new Date().toLocaleString()} | Records: ${rows.length}`, 14, 21);

    autoTable(doc, {
      startY: 26,
      head: [['Call Log ID', 'Date', 'PACS', 'Employee', 'Reason', 'Check-in', 'Check-out', 'Duration', 'Status', 'Solution']],
      body: rows.map((c) => [
        c.callCode || `CL-${String(c.id).padStart(4, '0')}`,
        c.callDate,
        `${c.pacsCode ? `${c.pacsCode} - ` : ''}${c.pacsName || c.customerName}`,
        `${c.employeeCode ? `${c.employeeCode} - ` : ''}${c.employeeName || 'Unassigned'}`,
        c.reasonName || '—',
        c.checkInTime || c.callTime || '—',
        c.checkOutTime || '—',
        c.visitDurationLabel || formatDuration(c.visitDurationMinutes),
        c.status,
        (c.solution || '').slice(0, 60),
      ]),
      styles: { fontSize: 7.5, cellPadding: 2 },
      headStyles: { fillColor: [29, 78, 216] },
    });
    doc.save('pacs-call-logs.pdf');
    onNotify('success', 'PDF report downloaded.');
  }

  const rows = data?.calls ?? [];
  const counts = data?.counts;
  const activeLog = data?.activeCallLog ?? null;

  return (
    <div className="space-y-6">
      <PageHeader
        title="PACS Visit Call Logs"
        subtitle="Track employee visits to PACS societies from check-in to mandatory issue resolution and closure."
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => void loadAll(true)} disabled={loading}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            {canExport && (
              <>
                <Button variant="secondary" size="sm" onClick={() => void handleExportExcel()}>
                  <Download className="w-3.5 h-3.5" />
                  Excel
                </Button>
                <Button variant="secondary" size="sm" onClick={handleExportPdf}>
                  <FileText className="w-3.5 h-3.5" />
                  PDF
                </Button>
              </>
            )}
            {canCreate && tab === 'logs' && (
              <Button size="sm" onClick={openStartModal}>
                <Plus className="w-3.5 h-3.5" />
                Start Call Log
              </Button>
            )}
            {admin && tab === 'reasons' && (
              <Button size="sm" onClick={openAddReasonModal}>
                <Plus className="w-3.5 h-3.5" />
                Add Reason
              </Button>
            )}
          </>
        }
      />

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 dark:border-slate-800">
        {[
          { id: 'logs' as CallsTab, label: 'Call Logs', icon: ClipboardList, count: counts?.total },
          { id: 'reasons' as CallsTab, label: 'Reason Master', icon: Tag, count: reasons.length },
          { id: 'analytics' as CallsTab, label: 'Analytics & History', icon: BarChart3 },
        ].map((t) => {
          const Icon = t.icon;
          const isActive = tab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors cursor-pointer ${
                isActive
                  ? 'border-blue-700 text-blue-700 dark:border-blue-400 dark:text-blue-400'
                  : 'border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Icon className="w-4 h-4" />
              {t.label}
              {typeof t.count === 'number' && (
                <span className="text-xs text-slate-400 tabular-nums">({t.count})</span>
              )}
            </button>
          );
        })}
      </div>

      {/* TAB 1: CALL LOGS */}
      {tab === 'logs' && (
        <div className="space-y-5">
          {/* Active Open Call Log Banner for logged-in employee */}
          {isEmployee && activeLog && (
            <div className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-amber-800 dark:text-amber-300">
                  <Clock className="w-4 h-4" />
                  ACTIVE PACS VISIT · {activeLog.callCode}
                </div>
                <div className="text-base font-bold text-slate-900 dark:text-slate-50 font-display truncate">
                  {activeLog.pacsCode ? `${activeLog.pacsCode} · ` : ''}
                  {activeLog.pacsName || activeLog.customerName}
                </div>
                <div className="text-xs text-slate-600 dark:text-slate-300 flex flex-wrap gap-x-4 gap-y-1">
                  <span>Reason: <strong>{activeLog.reasonName || '—'}</strong></span>
                  <span className="tabular-nums">Check-in: <strong>{activeLog.callDate} {activeLog.checkInTime || activeLog.callTime}</strong></span>
                  <span className="tabular-nums">
                    Elapsed: <strong>{formatDuration(elapsedMinutesFrom(activeLog.checkInAt, activeLog.createdAt))}</strong>
                  </span>
                </div>
              </div>
              <Button onClick={() => openCloseModal(activeLog)} className="shrink-0">
                <CheckCircle2 className="w-4 h-4" />
                Close Call Log
              </Button>
            </div>
          )}

          {/* Setup hint if no active reasons exist */}
          {!loading && activeReasons.length === 0 && (
            <div className="rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-sm text-blue-900 dark:text-blue-200">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  {admin
                    ? 'Add at least one active visit reason in the Reason Master before employees can start PACS Call Logs.'
                    : 'No active Call Log Reasons are available yet. Please ask your administrator to configure Reason Master.'}
                </span>
              </div>
              {admin && (
                <Button variant="secondary" size="sm" onClick={() => setTab('reasons')}>
                  Open Reason Master
                </Button>
              )}
            </div>
          )}

          {/* KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            <KpiMini label="Today's Visits" value={counts?.todayTotal ?? 0} />
            <KpiMini label="Total Call Logs" value={counts?.total ?? 0} />
            <KpiMini label="Open Logs" value={counts?.open ?? 0} tone="amber" />
            <KpiMini label="Closed Logs" value={counts?.closed ?? 0} tone="emerald" />
            <KpiMini
              label="Avg Duration"
              value={counts?.avgDurationMinutes ? formatDuration(counts.avgDurationMinutes) : '—'}
            />
          </div>

          {/* Search & Filters */}
          <Surface className="p-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="sm:col-span-2 lg:col-span-2 relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void loadAll(true)}
                  placeholder="Search Call Log ID, PACS, employee, reason, solution..."
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-9 pr-3 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
                />
              </div>
              <Select value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)}>
                <option value="">All Statuses</option>
                <option value="open">Open</option>
                <option value="closed">Closed</option>
              </Select>
              <Select value={filterPacsId} onChange={(e) => setFilterPacsId(e.target.value)}>
                <option value="">All PACS Societies</option>
                {pacsList.map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {p.customerCode} · {p.name}
                  </option>
                ))}
              </Select>
              {admin && (
                <Select value={filterEmployeeId} onChange={(e) => setFilterEmployeeId(e.target.value)}>
                  <option value="">All Employees</option>
                  {employees.map((emp) => (
                    <option key={emp.id} value={String(emp.id)}>
                      {emp.employeeCode} · {emp.name}
                    </option>
                  ))}
                </Select>
              )}
              <Select value={filterReasonId} onChange={(e) => setFilterReasonId(e.target.value)}>
                <option value="">All Reasons</option>
                {reasons.map((r) => (
                  <option key={r.id} value={String(r.id)}>
                    {r.reasonName}
                  </option>
                ))}
              </Select>
              <Input
                type="date"
                value={filterFromDate}
                onChange={(e) => setFilterFromDate(e.target.value)}
                aria-label="From date"
              />
              <Input
                type="date"
                value={filterToDate}
                onChange={(e) => setFilterToDate(e.target.value)}
                aria-label="To date"
              />
            </div>
            <div className="mt-3 flex flex-wrap justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={resetFilters}>
                Reset
              </Button>
              <Button size="sm" onClick={() => void loadAll(true)}>
                <Search className="w-3.5 h-3.5" />
                Apply Filters
              </Button>
            </div>
          </Surface>

          {/* Table / Mobile Cards */}
          <Surface className="overflow-hidden">
            {loading ? (
              <div className="p-6">
                <SkeletonRows rows={5} />
              </div>
            ) : rows.length === 0 ? (
              <EmptyState
                title="No Call Logs found"
                description={
                  isEmployee
                    ? 'Start your first PACS visit Call Log when you arrive at a society.'
                    : 'No PACS visit Call Logs match the current filters.'
                }
                actionLabel={canCreate ? 'Start Call Log' : undefined}
                onAction={canCreate ? openStartModal : undefined}
              />
            ) : (
              <>
                {/* Desktop Table */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs text-slate-500 uppercase tracking-wider">
                      <tr>
                        <th className="px-4 py-3 text-left font-medium">Call Log ID</th>
                        <th className="px-4 py-3 text-left font-medium">Visit Date &amp; Times</th>
                        <th className="px-4 py-3 text-left font-medium">PACS Society</th>
                        <th className="px-4 py-3 text-left font-medium">Employee</th>
                        <th className="px-4 py-3 text-left font-medium">Reason</th>
                        <th className="px-4 py-3 text-left font-medium">Duration</th>
                        <th className="px-4 py-3 text-left font-medium">Status</th>
                        <th className="px-4 py-3 text-right font-medium">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {rows.map((c) => {
                        const isOwner = isEmployee && c.employeeId === user.id;
                        const isOpen = c.isOpen ?? c.status.toLowerCase() === 'open';
                        const isClosed = c.isClosed ?? c.status.toLowerCase() === 'closed';
                        return (
                          <tr key={c.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                            <td className="px-4 py-3 font-mono text-xs font-semibold text-blue-700 dark:text-blue-400 whitespace-nowrap">
                              {c.callCode || `CL-${String(c.id).padStart(4, '0')}`}
                            </td>
                            <td className="px-4 py-3 text-xs tabular-nums whitespace-nowrap">
                              <div className="font-medium text-slate-900 dark:text-slate-100">{c.callDate}</div>
                              <div className="text-slate-500">
                                In: {c.checkInTime || c.callTime || '—'} · Out: {c.checkOutTime || '—'}
                              </div>
                            </td>
                            <td className="px-4 py-3">
                              <div className="font-medium text-slate-900 dark:text-slate-100 max-w-[200px] truncate">
                                {c.pacsName || c.customerName}
                              </div>
                              {c.pacsCode && (
                                <div className="text-xs font-mono text-slate-500">{c.pacsCode}</div>
                              )}
                            </td>
                            <td className="px-4 py-3">
                              <div className="text-slate-900 dark:text-slate-100 max-w-[160px] truncate">
                                {c.employeeName || 'Unassigned'}
                              </div>
                              {c.employeeCode && (
                                <div className="text-xs font-mono text-slate-500">{c.employeeCode}</div>
                              )}
                            </td>
                            <td className="px-4 py-3 text-xs text-slate-700 dark:text-slate-300 max-w-[160px] truncate">
                              {c.reasonName || '—'}
                            </td>
                            <td className="px-4 py-3 text-xs tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                              {isOpen
                                ? `${formatDuration(elapsedMinutesFrom(c.checkInAt, c.createdAt))} (live)`
                                : c.visitDurationLabel || formatDuration(c.visitDurationMinutes)}
                            </td>
                            <td className="px-4 py-3">
                              <StatusText status={c.status} />
                            </td>
                            <td className="px-4 py-3">
                              <div className="flex items-center justify-end gap-1">
                                <button
                                  onClick={() => setViewTarget(c)}
                                  title="View details"
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-blue-700 hover:bg-blue-50 dark:hover:bg-blue-950/50 cursor-pointer"
                                >
                                  <Eye className="w-4 h-4" />
                                </button>
                                {isOpen && isOwner && (
                                  <Button size="sm" onClick={() => openCloseModal(c)}>
                                    Close
                                  </Button>
                                )}
                                {isOpen && (admin || isOwner) && (
                                  <button
                                    onClick={() => openEditModal(c)}
                                    title="Edit open Call Log"
                                    className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                                  >
                                    <Pencil className="w-4 h-4" />
                                  </button>
                                )}
                                {isClosed && admin && (
                                  <button
                                    onClick={() => {
                                      setReopenTarget(c);
                                      setReopenReason('');
                                    }}
                                    title="Reopen closed Call Log (Admin)"
                                    className="p-1.5 rounded-lg text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/50 cursor-pointer"
                                  >
                                    <RotateCcw className="w-4 h-4" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Cards */}
                <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
                  {rows.map((c) => {
                    const isOwner = isEmployee && c.employeeId === user.id;
                    const isOpen = c.isOpen ?? c.status.toLowerCase() === 'open';
                    const isClosed = c.isClosed ?? c.status.toLowerCase() === 'closed';
                    return (
                      <div key={c.id} className="p-4 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-xs font-semibold text-blue-700 dark:text-blue-400">
                            {c.callCode || `CL-${String(c.id).padStart(4, '0')}`}
                          </span>
                          <StatusText status={c.status} />
                        </div>
                        <div>
                          <div className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                            {c.pacsCode ? `${c.pacsCode} · ` : ''}{c.pacsName || c.customerName}
                          </div>
                          <div className="text-xs text-slate-500 mt-0.5">
                            {c.employeeName || 'Unassigned'} · {c.reasonName || '—'}
                          </div>
                        </div>
                        <div className="text-xs text-slate-500 tabular-nums flex flex-wrap gap-x-3 gap-y-0.5">
                          <span>{c.callDate}</span>
                          <span>In: {c.checkInTime || c.callTime || '—'}</span>
                          <span>Out: {c.checkOutTime || '—'}</span>
                          <span>
                            {isOpen
                              ? `${formatDuration(elapsedMinutesFrom(c.checkInAt, c.createdAt))} (live)`
                              : c.visitDurationLabel || formatDuration(c.visitDurationMinutes)}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-2 pt-1">
                          <Button variant="secondary" size="sm" onClick={() => setViewTarget(c)}>
                            <Eye className="w-3.5 h-3.5" />
                            View
                          </Button>
                          {isOpen && isOwner && (
                            <Button size="sm" onClick={() => openCloseModal(c)}>
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Close Call Log
                            </Button>
                          )}
                          {isOpen && (admin || isOwner) && (
                            <Button variant="secondary" size="sm" onClick={() => openEditModal(c)}>
                              <Pencil className="w-3.5 h-3.5" />
                              Edit
                            </Button>
                          )}
                          {isClosed && admin && (
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => {
                                setReopenTarget(c);
                                setReopenReason('');
                              }}
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              Reopen
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </Surface>
        </div>
      )}

      {/* TAB 2: REASON MASTER */}
      {tab === 'reasons' && (
        <Surface className="overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold font-display text-slate-900 dark:text-slate-100">
                Call Log Reason Master
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {admin
                  ? 'Add, edit, activate, or deactivate reasons that employees select when starting a PACS visit.'
                  : 'Active visit reasons maintained by your administrator.'}
              </p>
            </div>
            {admin && (
              <Button size="sm" onClick={openAddReasonModal}>
                <Plus className="w-3.5 h-3.5" />
                Add Reason
              </Button>
            )}
          </div>
          {reasons.length === 0 ? (
            <EmptyState
              title="No visit reasons configured"
              description={
                admin
                  ? 'Create your first Call Log Reason (e.g., Audit Support, Software Issue, Training) so employees can start visits.'
                  : 'No Call Log Reasons have been added yet.'
              }
              actionLabel={admin ? 'Add First Reason' : undefined}
              onAction={admin ? openAddReasonModal : undefined}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 dark:bg-slate-800/60 text-xs text-slate-500 uppercase tracking-wider">
                  <tr>
                    <th className="px-6 py-3 text-left font-medium">Reason Name</th>
                    <th className="px-6 py-3 text-left font-medium">Description</th>
                    <th className="px-6 py-3 text-left font-medium">Status</th>
                    {admin && <th className="px-6 py-3 text-right font-medium">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {reasons.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-6 py-3 font-medium text-slate-900 dark:text-slate-100">
                        {r.reasonName}
                      </td>
                      <td className="px-6 py-3 text-xs text-slate-500 dark:text-slate-400">
                        {r.description || '—'}
                      </td>
                      <td className="px-6 py-3">
                        <StatusText status={r.status} />
                      </td>
                      {admin && (
                        <td className="px-6 py-3">
                          <div className="flex items-center justify-end gap-2">
                            <Button variant="secondary" size="sm" onClick={() => openEditReasonModal(r)}>
                              <Pencil className="w-3.5 h-3.5" />
                              Edit
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => void toggleReasonStatus(r)}
                            >
                              <Power className="w-3.5 h-3.5" />
                              {r.status === 'active' ? 'Deactivate' : 'Activate'}
                            </Button>
                          </div>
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

      {/* TAB 3: ANALYTICS & HISTORY */}
      {tab === 'analytics' && (
        <div className="space-y-6">
          <div className="grid md:grid-cols-3 gap-4">
            <BucketCard title="Today (Daily)" bucket={data?.reports.daily} />
            <BucketCard title="Last 7 Days (Weekly)" bucket={data?.reports.weekly} />
            <BucketCard title="Current Month (Monthly)" bucket={data?.reports.monthly} />
          </div>

          <div className="grid lg:grid-cols-2 gap-6">
            <SummaryTable
              title="Employee-wise Visit Summary"
              emptyText="No employee visits recorded yet."
              headers={['Employee', 'Total', 'Open', 'Closed', 'Duration']}
              rows={(data?.employeeSummary ?? []).map((e) => [
                `${e.employeeCode ? `${e.employeeCode} · ` : ''}${e.employeeName}`,
                String(e.total),
                String(e.open),
                String(e.closed),
                formatDuration(e.totalDurationMinutes),
              ])}
            />
            <SummaryTable
              title="PACS-wise Visit Summary"
              emptyText="No PACS visits recorded yet."
              headers={['PACS Society', 'Total', 'Open', 'Closed', 'Duration']}
              rows={(data?.pacsSummary ?? []).map((p) => [
                `${p.pacsCode ? `${p.pacsCode} · ` : ''}${p.customerName}`,
                String(p.total),
                String(p.open),
                String(p.closed),
                formatDuration(p.totalDurationMinutes),
              ])}
            />
          </div>

          <SummaryTable
            title="Reason-wise Call Log Summary"
            emptyText="No reason breakdown available yet."
            headers={['Visit Reason', 'Total', 'Open', 'Closed', 'Duration']}
            rows={(data?.reasonSummary ?? []).map((r) => [
              r.reasonName,
              String(r.total),
              String(r.open),
              String(r.closed),
              formatDuration(r.totalDurationMinutes),
            ])}
          />
        </div>
      )}

      {/* MODAL: START CALL LOG */}
      <Modal
        open={startOpen}
        title="Start Call Log / PACS Visit"
        onClose={() => setStartOpen(false)}
        maxWidth="max-w-xl"
      >
        <form onSubmit={submitStartCallLog} className="space-y-4">
          <div className="grid sm:grid-cols-2 gap-3 rounded-lg bg-slate-50 dark:bg-slate-800/60 p-3 text-xs">
            <div>
              <div className="text-slate-500">Call Log ID</div>
              <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">
                Auto-generated on submit
              </div>
            </div>
            <div>
              <div className="text-slate-500">Check-in Time</div>
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                Auto-captured server time (IST)
              </div>
            </div>
          </div>

          {isEmployee ? (
            <div className="grid sm:grid-cols-2 gap-3">
              <Input
                label="Employee ID"
                value={user.employeeCode || String(user.id)}
                readOnly
                disabled
              />
              <Input label="Employee Name" value={user.name} readOnly disabled />
            </div>
          ) : (
            <Select
              label="Employee *"
              value={startEmployeeId}
              onChange={(e) => setStartEmployeeId(e.target.value)}
              required
            >
              <option value="">Select active employee</option>
              {employees
                .filter((emp) => emp.status === 'active')
                .map((emp) => (
                  <option key={emp.id} value={String(emp.id)}>
                    {emp.employeeCode} · {emp.name}
                  </option>
                ))}
            </Select>
          )}

          <Select
            label="PACS ID / Society *"
            value={startPacsId}
            onChange={(e) => setStartPacsId(e.target.value)}
            required
          >
            <option value="">Select PACS from PACS Management</option>
            {pacsList
              .filter((p) => p.status !== 'inactive')
              .map((p) => (
                <option key={p.id} value={String(p.id)}>
                  {p.customerCode} · {p.name}
                </option>
              ))}
          </Select>

          {selectedStartPacs && (
            <div className="rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/60 dark:bg-blue-950/30 p-3 flex items-start gap-2.5 text-xs">
              <Building2 className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  {selectedStartPacs.name}
                </div>
                <div className="text-slate-500 dark:text-slate-400">
                  ID: {selectedStartPacs.customerCode}
                  {selectedStartPacs.district ? ` · ${selectedStartPacs.district}` : ''}
                  {selectedStartPacs.mobile ? ` · ${selectedStartPacs.mobile}` : ''}
                </div>
              </div>
            </div>
          )}

          <div className="grid sm:grid-cols-2 gap-3">
            <Input
              label="Visit Date *"
              type="date"
              value={startVisitDate}
              onChange={(e) => setStartVisitDate(e.target.value)}
              required
            />
            <Select
              label="Reason (Reason Master) *"
              value={startReasonId}
              onChange={(e) => setStartReasonId(e.target.value)}
              required
            >
              <option value="">Select active reason</option>
              {activeReasons.map((r) => (
                <option key={r.id} value={String(r.id)}>
                  {r.reasonName}
                </option>
              ))}
            </Select>
          </div>

          <Textarea
            label="Remarks"
            rows={3}
            value={startRemarks}
            onChange={(e) => setStartRemarks(e.target.value)}
            placeholder="Describe the issue, request, or visit objective..."
          />

          <AttachmentField
            label="Attachment / Photo (Optional)"
            value={startAttachment}
            onChange={setStartAttachment}
            onFilePick={(e) => void handleAttachmentPick(e, setStartAttachment)}
          />

          <GpsCaptureCard
            title="Check-in GPS Location (Event-only)"
            gps={startGps}
            onRetry={() => captureRealGps(setStartGps)}
          />

          {(selectedStartPacs?.latitude != null && selectedStartPacs?.longitude != null) ||
          (startGps.latitude != null && startGps.longitude != null) ? (
            <GpsMapPreview
              heightClass="h-44"
              pins={[
                ...(selectedStartPacs?.latitude != null && selectedStartPacs?.longitude != null
                  ? [
                      {
                        id: 'pacs',
                        label: `PACS: ${selectedStartPacs.customerCode}`,
                        latitude: selectedStartPacs.latitude,
                        longitude: selectedStartPacs.longitude,
                        color: 'blue' as const,
                        subtitle: selectedStartPacs.name,
                      },
                    ]
                  : []),
                ...(startGps.latitude != null && startGps.longitude != null
                  ? [
                      {
                        id: 'checkin',
                        label: 'Your Check-in',
                        latitude: startGps.latitude,
                        longitude: startGps.longitude,
                        accuracy: startGps.accuracy,
                        color: 'emerald' as const,
                        subtitle: 'Captured device location',
                      },
                    ]
                  : []),
              ]}
            />
          ) : null}

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setStartOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? 'Starting...' : 'Start Call Log'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* MODAL: CLOSE CALL LOG */}
      <Modal
        open={Boolean(closeTarget)}
        title={`Close Call Log · ${closeTarget?.callCode || ''}`}
        onClose={() => setCloseTarget(null)}
        maxWidth="max-w-xl"
      >
        {closeTarget && (
          <form onSubmit={submitCloseCallLog} className="space-y-4">
            <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 p-3 grid sm:grid-cols-2 gap-2 text-xs">
              <div>
                <span className="text-slate-500">PACS: </span>
                <strong className="text-slate-900 dark:text-slate-100">
                  {closeTarget.pacsCode ? `${closeTarget.pacsCode} · ` : ''}
                  {closeTarget.pacsName || closeTarget.customerName}
                </strong>
              </div>
              <div>
                <span className="text-slate-500">Reason: </span>
                <strong className="text-slate-900 dark:text-slate-100">
                  {closeTarget.reasonName || '—'}
                </strong>
              </div>
              <div className="tabular-nums">
                <span className="text-slate-500">Check-in: </span>
                <strong>{closeTarget.callDate} {closeTarget.checkInTime || closeTarget.callTime}</strong>
              </div>
              <div className="tabular-nums">
                <span className="text-slate-500">Elapsed: </span>
                <strong>{formatDuration(elapsedMinutesFrom(closeTarget.checkInAt, closeTarget.createdAt))}</strong>
              </div>
            </div>

            <Textarea
              label="Solution / Work Completed *"
              rows={4}
              value={closeSolution}
              onChange={(e) => setCloseSolution(e.target.value)}
              placeholder="Enter detailed resolution or work completed at the PACS (mandatory)..."
              required
            />

            <Textarea
              label="Closing Remarks"
              rows={2}
              value={closeRemarks}
              onChange={(e) => setCloseRemarks(e.target.value)}
              placeholder="Any follow-up notes or handoff comments..."
            />

            <AttachmentField
              label="Closing Attachment / Photo (Optional)"
              value={closeAttachment}
              onChange={setCloseAttachment}
              onFilePick={(e) => void handleAttachmentPick(e, setCloseAttachment)}
            />

            <GpsCaptureCard
              title="Check-out GPS Location (Event-only)"
              gps={closeGps}
              onRetry={() => captureRealGps(setCloseGps)}
            />

            <div className="text-xs text-slate-500">
              Check-out time (IST), Visit Duration, linked PACS Visit, and Closed status are automatically recorded by the server. Once closed, this Call Log cannot be edited by employees.
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" onClick={() => setCloseTarget(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving}>
                <CheckCircle2 className="w-4 h-4" />
                {saving ? 'Closing...' : 'Close Call Log'}
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* MODAL: EDIT OPEN CALL LOG */}
      <Modal
        open={Boolean(editTarget)}
        title={`Edit Open Call Log · ${editTarget?.callCode || ''}`}
        onClose={() => setEditTarget(null)}
        maxWidth="max-w-lg"
      >
        {editTarget && (
          <form onSubmit={submitEditCallLog} className="space-y-4">
            <Select
              label="Reason"
              value={editReasonId}
              onChange={(e) => setEditReasonId(e.target.value)}
            >
              <option value="">Keep current reason</option>
              {activeReasons.map((r) => (
                <option key={r.id} value={String(r.id)}>
                  {r.reasonName}
                </option>
              ))}
            </Select>
            <Textarea
              label="Remarks"
              rows={3}
              value={editRemarks}
              onChange={(e) => setEditRemarks(e.target.value)}
            />
            <AttachmentField
              label="Start Attachment / Photo (Optional)"
              value={editAttachment}
              onChange={setEditAttachment}
              onFilePick={(e) => void handleAttachmentPick(e, setEditAttachment)}
            />
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" onClick={() => setEditTarget(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? 'Saving...' : 'Save Changes'}
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* MODAL: ADMIN REOPEN */}
      <Modal
        open={Boolean(reopenTarget)}
        title={`Reopen Closed Call Log · ${reopenTarget?.callCode || ''}`}
        onClose={() => setReopenTarget(null)}
        maxWidth="max-w-md"
      >
        {reopenTarget && (
          <form onSubmit={submitReopenCallLog} className="space-y-4">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Reopening returns this Call Log to <strong>Open</strong> status so the assigned employee can complete and close it again. Previous check-out details are preserved in the audit history.
            </p>
            <Textarea
              label="Mandatory Reopen Reason (Audited) *"
              rows={3}
              value={reopenReason}
              onChange={(e) => setReopenReason(e.target.value)}
              placeholder="Explain why this closed Call Log is being reopened..."
              required
            />
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" onClick={() => setReopenTarget(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving}>
                <RotateCcw className="w-4 h-4" />
                {saving ? 'Reopening...' : 'Reopen Call Log'}
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* MODAL: VIEW CALL LOG DETAILS */}
      <Modal
        open={Boolean(viewTarget)}
        title={`Call Log Details · ${viewTarget?.callCode || ''}`}
        onClose={() => setViewTarget(null)}
        maxWidth="max-w-2xl"
      >
        {viewTarget && (
          <div className="space-y-5 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
              <div>
                <div className="font-mono text-xs font-semibold text-blue-700 dark:text-blue-400">
                  {viewTarget.callCode || `CL-${String(viewTarget.id).padStart(4, '0')}`}
                </div>
                <div className="text-base font-bold text-slate-900 dark:text-slate-50 font-display">
                  {viewTarget.pacsCode ? `${viewTarget.pacsCode} · ` : ''}
                  {viewTarget.pacsName || viewTarget.customerName}
                </div>
              </div>
              <StatusText status={viewTarget.status} />
            </div>

            <div className="grid sm:grid-cols-2 gap-3 text-xs">
              <DetailItem label="Employee" value={`${viewTarget.employeeCode ? `${viewTarget.employeeCode} · ` : ''}${viewTarget.employeeName || 'Unassigned'}`} />
              <DetailItem label="Visit Date" value={viewTarget.callDate} />
              <DetailItem label="Reason" value={viewTarget.reasonName || '—'} />
              <DetailItem
                label="Duration"
                value={
                  viewTarget.isOpen
                    ? `${formatDuration(elapsedMinutesFrom(viewTarget.checkInAt, viewTarget.createdAt))} (in progress)`
                    : viewTarget.visitDurationLabel || formatDuration(viewTarget.visitDurationMinutes)
                }
              />
              <DetailItem label="Check-in Time (IST)" value={viewTarget.checkInTime || viewTarget.callTime || '—'} />
              <DetailItem label="Check-out Time (IST)" value={viewTarget.checkOutTime || 'Pending closure'} />
              {viewTarget.visitId ? (
                <DetailItem
                  label="Linked PACS Visit"
                  value={`V-${String(viewTarget.visitId).padStart(4, '0')}`}
                />
              ) : null}
              <DetailItem
                label="Check-in GPS"
                value={
                  viewTarget.checkInLat != null && viewTarget.checkInLng != null
                    ? `${viewTarget.checkInLat.toFixed(6)}, ${viewTarget.checkInLng.toFixed(6)}${viewTarget.checkInAccuracy != null ? ` (±${viewTarget.checkInAccuracy}m)` : ''}`
                    : viewTarget.checkInGpsStatus || 'Not captured'
                }
              />
              <DetailItem
                label="Check-out GPS"
                value={
                  viewTarget.checkOutLat != null && viewTarget.checkOutLng != null
                    ? `${viewTarget.checkOutLat.toFixed(6)}, ${viewTarget.checkOutLng.toFixed(6)}${viewTarget.checkOutAccuracy != null ? ` (±${viewTarget.checkOutAccuracy}m)` : ''}`
                    : viewTarget.isOpen
                      ? 'Pending check-out'
                      : viewTarget.checkOutGpsStatus || 'Not captured'
                }
              />
              {viewTarget.closedByName && (
                <DetailItem label="Closed By" value={viewTarget.closedByName} />
              )}
              {typeof viewTarget.reopenedCount === 'number' && viewTarget.reopenedCount > 0 && (
                <DetailItem
                  label="Reopened"
                  value={`${viewTarget.reopenedCount}× (Last: ${viewTarget.reopenedBy || 'Admin'})`}
                />
              )}
            </div>

            {/* PACS + Check-in + Check-out Map */}
            {(() => {
              const pins: GpsPin[] = [];
              if (viewTarget.pacsLatitude != null && viewTarget.pacsLongitude != null) {
                pins.push({
                  id: 'pacs',
                  label: `PACS (${viewTarget.pacsCode || 'Society'})`,
                  latitude: viewTarget.pacsLatitude,
                  longitude: viewTarget.pacsLongitude,
                  color: 'blue',
                  subtitle: viewTarget.pacsName || viewTarget.customerName,
                });
              }
              if (viewTarget.checkInLat != null && viewTarget.checkInLng != null) {
                pins.push({
                  id: 'in',
                  label: 'Check-in',
                  latitude: viewTarget.checkInLat,
                  longitude: viewTarget.checkInLng,
                  accuracy: viewTarget.checkInAccuracy,
                  color: 'emerald',
                  subtitle: `${viewTarget.callDate} ${viewTarget.checkInTime || viewTarget.callTime || ''} IST`,
                });
              }
              if (viewTarget.checkOutLat != null && viewTarget.checkOutLng != null) {
                pins.push({
                  id: 'out',
                  label: 'Check-out',
                  latitude: viewTarget.checkOutLat,
                  longitude: viewTarget.checkOutLng,
                  accuracy: viewTarget.checkOutAccuracy,
                  color: 'amber',
                  subtitle: `${viewTarget.checkOutTime || ''} IST`,
                });
              }
              if (pins.length === 0) return null;
              return (
                <div className="space-y-1.5">
                  <div className="text-xs font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider">
                    Visit GPS Map (PACS &amp; Employee Locations)
                  </div>
                  <GpsMapPreview pins={pins} heightClass="h-56" />
                </div>
              );
            })()}

            <DetailBlock label="Opening Remarks" value={viewTarget.remarks} />
            {viewTarget.startAttachmentUrl && isSafeAttachmentUrl(viewTarget.startAttachmentUrl) && (
              <AttachmentPreview label="Start Attachment" url={viewTarget.startAttachmentUrl} />
            )}

            <DetailBlock
              label="Solution / Work Completed"
              value={viewTarget.solution}
              highlight={Boolean(viewTarget.solution)}
            />
            {viewTarget.closingRemarks && (
              <DetailBlock label="Closing Remarks" value={viewTarget.closingRemarks} />
            )}
            {viewTarget.closeAttachmentUrl && isSafeAttachmentUrl(viewTarget.closeAttachmentUrl) && (
              <AttachmentPreview label="Closing Attachment" url={viewTarget.closeAttachmentUrl} />
            )}

            {viewTarget.reopenReason && (
              <DetailBlock label="Latest Admin Reopen Reason" value={viewTarget.reopenReason} />
            )}

            {viewTarget.historyJson && viewTarget.historyJson.length > 0 && (
              <div>
                <div className="text-xs font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider mb-2">
                  Audit History Timeline
                </div>
                <div className="space-y-2 border-l-2 border-slate-200 dark:border-slate-700 pl-4">
                  {viewTarget.historyJson.map((h, i) => (
                    <div key={i} className="text-xs">
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {h.action} · {h.actorName}
                      </div>
                      <div className="text-slate-500 tabular-nums">
                        {new Date(h.timestamp).toLocaleString()}
                      </div>
                      <div className="text-slate-600 dark:text-slate-300 mt-0.5">{h.details}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              {viewTarget.isOpen && isEmployee && viewTarget.employeeId === user.id && (
                <Button
                  onClick={() => {
                    const t = viewTarget;
                    setViewTarget(null);
                    openCloseModal(t);
                  }}
                >
                  <CheckCircle2 className="w-4 h-4" />
                  Close Call Log
                </Button>
              )}
              {viewTarget.isClosed && admin && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    const t = viewTarget;
                    setViewTarget(null);
                    setReopenTarget(t);
                    setReopenReason('');
                  }}
                >
                  <RotateCcw className="w-4 h-4" />
                  Reopen Call Log
                </Button>
              )}
              <Button variant="secondary" onClick={() => setViewTarget(null)}>
                Close
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* MODAL: REASON MASTER ADD / EDIT */}
      <Modal
        open={reasonModalOpen}
        title={editingReason ? 'Edit Call Log Reason' : 'Add Call Log Reason'}
        onClose={() => setReasonModalOpen(false)}
        maxWidth="max-w-md"
      >
        <form onSubmit={submitReason} className="space-y-4">
          <Input
            label="Reason Name *"
            value={reasonName}
            onChange={(e) => setReasonName(e.target.value)}
            placeholder="e.g., Audit Support, Software Issue, Training"
            required
          />
          <Textarea
            label="Description"
            rows={2}
            value={reasonDesc}
            onChange={(e) => setReasonDesc(e.target.value)}
            placeholder="Optional description for employees..."
          />
          <Select
            label="Status"
            value={reasonStatus}
            onChange={(e) => setReasonStatus(e.target.value as 'active' | 'inactive')}
          >
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </Select>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setReasonModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? 'Saving...' : editingReason ? 'Update Reason' : 'Add Reason'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

function KpiMini({
  label,
  value,
  tone,
}: {
  label: string;
  value: number | string;
  tone?: 'amber' | 'emerald';
}) {
  const cls =
    tone === 'amber'
      ? 'text-amber-700 dark:text-amber-400'
      : tone === 'emerald'
        ? 'text-emerald-700 dark:text-emerald-400'
        : 'text-slate-900 dark:text-slate-50';
  return (
    <Surface className="p-4">
      <div className="text-xs text-slate-500 dark:text-slate-400">{label}</div>
      <div className={`mt-1 text-2xl font-bold tabular-nums font-display ${cls}`}>{value}</div>
    </Surface>
  );
}

function BucketCard({ title, bucket }: { title: string; bucket?: BucketSummary }) {
  return (
    <Surface className="p-5 space-y-3">
      <div className="text-sm font-semibold font-display text-slate-900 dark:text-slate-100">{title}</div>
      <div className="grid grid-cols-2 gap-3 text-xs">
        <div>
          <div className="text-slate-500">Total Visits</div>
          <div className="text-lg font-bold tabular-nums text-slate-900 dark:text-slate-50">{bucket?.total ?? 0}</div>
        </div>
        <div>
          <div className="text-slate-500">Open</div>
          <div className="text-lg font-bold tabular-nums text-amber-700 dark:text-amber-400">{bucket?.open ?? 0}</div>
        </div>
        <div>
          <div className="text-slate-500">Closed</div>
          <div className="text-lg font-bold tabular-nums text-emerald-700 dark:text-emerald-400">{bucket?.closed ?? 0}</div>
        </div>
        <div>
          <div className="text-slate-500">Avg Duration</div>
          <div className="text-lg font-bold tabular-nums text-slate-900 dark:text-slate-50">
            {bucket?.avgDurationMinutes ? formatDuration(bucket.avgDurationMinutes) : '—'}
          </div>
        </div>
      </div>
    </Surface>
  );
}

function SummaryTable({
  title,
  emptyText,
  headers,
  rows,
}: {
  title: string;
  emptyText: string;
  headers: string[];
  rows: string[][];
}) {
  return (
    <Surface className="overflow-hidden">
      <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
        <h3 className="text-sm font-semibold font-display text-slate-900 dark:text-slate-100">{title}</h3>
      </div>
      {rows.length === 0 ? (
        <div className="p-6 text-xs text-slate-500 text-center">{emptyText}</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500">
              <tr>
                {headers.map((h, i) => (
                  <th
                    key={h}
                    className={`px-4 py-2.5 font-medium ${i === 0 ? 'text-left' : 'text-right'}`}
                  >
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {rows.map((r, rIdx) => (
                <tr key={rIdx} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  {r.map((cell, cIdx) => (
                    <td
                      key={cIdx}
                      className={`px-4 py-2.5 ${
                        cIdx === 0 ? 'font-medium text-slate-900 dark:text-slate-100' : 'text-right tabular-nums text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Surface>
  );
}

function AttachmentField({
  label,
  value,
  onChange,
  onFilePick,
}: {
  label: string;
  value: string;
  onChange: (val: string) => void;
  onFilePick: (e: React.ChangeEvent<HTMLInputElement>) => void;
}) {
  return (
    <div className="space-y-2">
      <div className="text-xs font-medium text-slate-600 dark:text-slate-400">{label}</div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer">
          <Paperclip className="w-3.5 h-3.5" />
          Upload Photo / PDF (max 3MB)
          <input
            type="file"
            accept=".pdf,image/jpeg,image/png,image/webp"
            className="sr-only"
            onChange={onFilePick}
          />
        </label>
        {value && (
          <button
            type="button"
            onClick={() => onChange('')}
            className="inline-flex items-center gap-1 text-xs text-rose-600 hover:underline cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            Remove attachment
          </button>
        )}
      </div>
      {value.startsWith('data:') ? (
        <div className="text-xs text-emerald-700 dark:text-emerald-400">
          File ready to upload ({Math.round((value.length * 0.75) / 1024)} KB)
        </div>
      ) : (
        <Input
          placeholder="Or paste an https:// attachment URL"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  );
}

function AttachmentPreview({ label, url }: { label: string; url: string }) {
  if (!isSafeAttachmentUrl(url)) return null;
  const img = isImageAttachment(url);
  return (
    <div className="space-y-1.5">
      <div className="text-xs font-semibold text-slate-600 dark:text-slate-400">{label}</div>
      {img ? (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-block rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden"
        >
          <img src={url} alt={label} className="max-h-48 object-contain bg-slate-50 dark:bg-slate-950" />
        </a>
      ) : (
        <a
          href={url}
          download={url.startsWith('data:') ? `${label.toLowerCase().replace(/\s+/g, '-')}.pdf` : undefined}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-2 text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline"
        >
          <Paperclip className="w-3.5 h-3.5" />
          Open / Download {label}
        </a>
      )}
    </div>
  );
}

function GpsCaptureCard({
  title,
  gps,
  onRetry,
}: {
  title: string;
  gps: {
    status: 'idle' | 'capturing' | 'captured' | 'denied' | 'unavailable' | 'timeout';
    latitude: number | null;
    longitude: number | null;
    accuracy: number | null;
  };
  onRetry: () => void;
}) {
  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
      <div className="flex items-start gap-2 min-w-0">
        <MapPin
          className={`w-4 h-4 shrink-0 mt-0.5 ${
            gps.status === 'captured'
              ? 'text-emerald-600 dark:text-emerald-400'
              : gps.status === 'denied' || gps.status === 'timeout'
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-slate-400'
          }`}
        />
        <div className="min-w-0">
          <div className="font-semibold text-slate-800 dark:text-slate-100">{title}</div>
          {gps.status === 'capturing' && (
            <div className="text-slate-500">Requesting device GPS location...</div>
          )}
          {gps.status === 'captured' && gps.latitude != null && gps.longitude != null && (
            <div className="font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
              {gps.latitude.toFixed(6)}, {gps.longitude.toFixed(6)}
              {gps.accuracy != null ? ` (±${gps.accuracy}m)` : ''}
            </div>
          )}
          {gps.status === 'denied' && (
            <div className="text-amber-700 dark:text-amber-400">
              Location permission denied. No fake coordinates will be saved. Allow GPS in browser/device settings and retry.
            </div>
          )}
          {gps.status === 'timeout' && (
            <div className="text-amber-700 dark:text-amber-400">
              GPS lookup timed out. You can retry or continue without coordinates.
            </div>
          )}
          {gps.status === 'unavailable' && (
            <div className="text-slate-500">
              Device GPS unavailable. Visit will save without coordinates.
            </div>
          )}
          {gps.status === 'idle' && (
            <div className="text-slate-500">GPS not captured yet.</div>
          )}
        </div>
      </div>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        onClick={onRetry}
        disabled={gps.status === 'capturing'}
      >
        <RefreshCw className={`w-3.5 h-3.5 ${gps.status === 'capturing' ? 'animate-spin' : ''}`} />
        {gps.status === 'captured' ? 'Recapture' : 'Capture GPS'}
      </Button>
    </div>
  );
}

function DetailItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-slate-50 dark:bg-slate-800/50 p-2.5">
      <div className="text-[11px] text-slate-500">{label}</div>
      <div className="font-medium text-slate-900 dark:text-slate-100 mt-0.5">{value}</div>
    </div>
  );
}

function DetailBlock({
  label,
  value,
  highlight,
}: {
  label: string;
  value?: string;
  highlight?: boolean;
}) {
  return (
    <div
      className={`rounded-lg p-3 border text-xs ${
        highlight
          ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-950/30'
          : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
      }`}
    >
      <div className="font-semibold text-slate-600 dark:text-slate-400 mb-1">{label}</div>
      <div className="text-slate-800 dark:text-slate-200 whitespace-pre-wrap leading-relaxed">
        {value?.trim() || '—'}
      </div>
    </div>
  );
}
