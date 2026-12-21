import React, { useEffect, useRef, useState } from 'react';
import {
  APIProvider,
  Map as GoogleMap,
  AdvancedMarker,
  InfoWindow,
} from '@vis.gl/react-google-maps';
import {
  Plus,
  Search,
  MapPin,
  Navigation,
  Eye,
  Pencil,
  RefreshCw,
  AlertTriangle,
  RotateCcw,
  Upload,
  X,
  Clock,
  Camera,
  BarChart3,
  Users,
  UserSquare2,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
} from 'lucide-react';
import { ApiError, apiRequest, currentHhMm, todayIsoDate } from '../lib/api.ts';
import type { AuthUser, Customer, Employee, VisitRecord } from '../types.ts';
import {
  Button,
  EmptyState,
  Input,
  Modal,
  PageHeader,
  Select,
  SkeletonRows,
  Surface,
  Textarea,
} from './ui/Primitives.tsx';

const MAPS_API_KEY = (import.meta.env?.VITE_GOOGLE_MAPS_API_KEY as string) || '';

const VISIT_STATUS_OPTIONS = [
  'Completed',
  'Pending',
  'Customer Not Available',
  'Rescheduled',
  'Cancelled',
];

const ALLOWED_PHOTO_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_RAW_UPLOAD_BYTES = 8 * 1024 * 1024;
const MAX_ENCODED_PHOTO_BYTES = 2 * 1024 * 1024;

interface VisitBucket {
  total: number;
  completed: number;
  pending: number;
  notAvailable: number;
  rescheduled: number;
  cancelled: number;
}

interface EmployeeVisitSummary extends VisitBucket {
  employeeId: number | null;
  employeeName: string;
  lastVisitDate: string;
}

interface CustomerVisitSummary extends VisitBucket {
  customerId: number | null;
  customerName: string;
  customerMobile: string;
  lastVisitDate: string;
}

interface VisitsResponse {
  visits: VisitRecord[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  counts?: VisitBucket;
  reports?: { daily: VisitBucket; weekly: VisitBucket; monthly: VisitBucket };
  employeeSummary?: EmployeeVisitSummary[];
  customerSummary?: CustomerVisitSummary[];
}

const EMPTY_BUCKET: VisitBucket = {
  total: 0,
  completed: 0,
  pending: 0,
  notAvailable: 0,
  rescheduled: 0,
  cancelled: 0,
};

function getVisitCode(v: VisitRecord): string {
  return v.visitCode || `VIS-${String(v.id).padStart(4, '0')}`;
}

function isSafePhotoSrc(src: string | undefined): boolean {
  if (!src) return false;
  const trimmed = src.trim();
  if (/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(trimmed)) return true;
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://') || trimmed.startsWith('/')) return true;
  return false;
}

function VisitStatusText({ status }: { status: string }) {
  const norm = status.toLowerCase();
  let cls = 'text-slate-600 dark:text-slate-300';
  if (norm === 'completed') {
    cls = 'text-emerald-700 dark:text-emerald-400';
  } else if (['pending', 'scheduled', 'in progress', 'rescheduled'].includes(norm)) {
    cls = 'text-amber-700 dark:text-amber-400';
  } else if (['customer not available', 'customer unavailable', 'cancelled'].includes(norm)) {
    cls = 'text-rose-700 dark:text-rose-400';
  }
  return <span className={`text-xs font-semibold whitespace-nowrap ${cls}`}>{status}</span>;
}

function formatDateRangeBounds(range: 'all' | 'daily' | 'weekly' | 'monthly'): { fromDate: string; toDate: string } {
  const today = todayIsoDate();
  if (range === 'daily') return { fromDate: today, toDate: today };
  if (range === 'weekly') {
    const start = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);
    return { fromDate: start, toDate: today };
  }
  if (range === 'monthly') {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10);
    return { fromDate: start, toDate: today };
  }
  return { fromDate: '', toDate: '' };
}

function VisitMapPreview({
  latitude,
  longitude,
  label,
  address,
  heightClass = 'h-56',
}: {
  latitude: number;
  longitude: number;
  label: string;
  address?: string;
  heightClass?: string;
}) {
  const [infoOpen, setInfoOpen] = useState(true);
  const mapsHref = `https://www.google.com/maps?q=${encodeURIComponent(`${latitude},${longitude}`)}`;

  if (!MAPS_API_KEY) {
    return (
      <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 p-4 text-xs flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
          <MapPin className="w-4 h-4 text-blue-600 shrink-0" />
          <span className="font-mono tabular-nums">
            {latitude.toFixed(6)}, {longitude.toFixed(6)}
          </span>
        </div>
        <a
          href={mapsHref}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 font-medium text-blue-700 dark:text-blue-400 hover:underline"
        >
          Open in Google Maps
          <ExternalLink className="w-3.5 h-3.5" />
        </a>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className={`${heightClass} w-full rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800`}>
        <APIProvider apiKey={MAPS_API_KEY} language="en" region="IN">
          <GoogleMap
            mapId="DEMO_MAP_ID"
            internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
            defaultCenter={{ lat: latitude, lng: longitude }}
            center={{ lat: latitude, lng: longitude }}
            defaultZoom={15}
            gestureHandling="cooperative"
            style={{ width: '100%', height: '100%' }}
          >
            <AdvancedMarker
              position={{ lat: latitude, lng: longitude }}
              title={label}
              onClick={() => setInfoOpen((prev) => !prev)}
            >
              <div className="px-2 py-1 rounded-md text-[11px] font-semibold text-white bg-blue-700 shadow-md border border-white/80 whitespace-nowrap flex items-center gap-1">
                <MapPin className="w-3 h-3" />
                {label}
              </div>
            </AdvancedMarker>
            {infoOpen && (
              <InfoWindow
                position={{ lat: latitude, lng: longitude }}
                onCloseClick={() => setInfoOpen(false)}
              >
                <div className="text-xs text-slate-800 max-w-[200px] space-y-0.5">
                  <div className="font-semibold">{label}</div>
                  {address && <div className="text-slate-600">{address}</div>}
                  <div className="font-mono text-[11px] text-slate-500">
                    {latitude.toFixed(6)}, {longitude.toFixed(6)}
                  </div>
                </div>
              </InfoWindow>
            )}
          </GoogleMap>
        </APIProvider>
      </div>
      <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
        <span className="font-mono tabular-nums">
          Lat: {latitude.toFixed(6)}, Lng: {longitude.toFixed(6)}
        </span>
        <a
          href={mapsHref}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 font-medium text-blue-700 dark:text-blue-400 hover:underline"
        >
          Open in Google Maps
          <ExternalLink className="w-3.5 h-3.5" />
        </a>
      </div>
    </div>
  );
}

async function compressImageToDataUrl(file: File): Promise<string> {
  if (!ALLOWED_PHOTO_MIME.has(file.type)) {
    throw new Error('Only JPEG, PNG, and WebP photos are supported.');
  }
  if (file.size > MAX_RAW_UPLOAD_BYTES) {
    throw new Error('Photo file must be smaller than 8 MB.');
  }

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read selected photo file.'));
    reader.readAsDataURL(file);
  });

  if (rawDataUrl.length <= MAX_ENCODED_PHOTO_BYTES) {
    return rawDataUrl;
  }

  return new Promise<string>((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 1280;
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        const scale = Math.min(maxDim / width, maxDim / height);
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Could not process image in this browser.'));
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);
      const compressed = canvas.toDataURL('image/jpeg', 0.8);
      if (compressed.length > MAX_ENCODED_PHOTO_BYTES) {
        reject(new Error('Compressed photo is still too large (max 2 MB). Please choose a smaller photo.'));
        return;
      }
      resolve(compressed);
    };
    img.onerror = () => reject(new Error('Selected file is not a valid image.'));
    img.src = rawDataUrl;
  });
}

export function VisitsView({
  user,
  onNotify,
}: {
  user: AuthUser;
  onNotify: (type: 'success' | 'error' | 'info', msg: string) => void;
}) {
  const [tab, setTab] = useState<'list' | 'reports'>('list');
  const [range, setRange] = useState<'all' | 'daily' | 'weekly' | 'monthly'>('all');
  const [visits, setVisits] = useState<VisitRecord[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [counts, setCounts] = useState<VisitBucket>(EMPTY_BUCKET);
  const [reports, setReports] = useState<{ daily: VisitBucket; weekly: VisitBucket; monthly: VisitBucket }>({
    daily: EMPTY_BUCKET,
    weekly: EMPTY_BUCKET,
    monthly: EMPTY_BUCKET,
  });
  const [employeeSummary, setEmployeeSummary] = useState<EmployeeVisitSummary[]>([]);
  const [customerSummary, setCustomerSummary] = useState<CustomerVisitSummary[]>([]);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [employeeFilter, setEmployeeFilter] = useState('');
  const [customerFilter, setCustomerFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);

  const [formOpen, setFormOpen] = useState(false);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<VisitRecord | null>(null);
  const [viewing, setViewing] = useState<VisitRecord | null>(null);
  const [viewLoading, setViewLoading] = useState(false);
  const [capturingGps, setCapturingGps] = useState(false);
  const [gpsStatusMsg, setGpsStatusMsg] = useState('');
  const [photoUploading, setPhotoUploading] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const reqSeqRef = useRef(0);

  const emptyForm = () => ({
    customerId: '',
    customerName: '',
    employeeId: user.userType === 'employee' ? String(user.id) : '',
    locationAddress: '',
    visitDate: todayIsoDate(),
    visitTime: currentHhMm(),
    checkInTime: '',
    checkOutTime: '',
    latitude: '',
    longitude: '',
    purpose: '',
    description: '',
    status: 'Completed',
    customerFeedback: '',
    remarks: '',
    photoUrl: '',
  });

  const [form, setForm] = useState(emptyForm);

  const canCreate = user.roleSlug === 'super_admin' || Boolean(user.permissions['visits']?.canCreate);
  const canEdit = user.roleSlug === 'super_admin' || Boolean(user.permissions['visits']?.canEdit);

  // Debounce search input
  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 250);
    return () => window.clearTimeout(t);
  }, [search]);

  // Load customer & employee dropdown directories once
  useEffect(() => {
    let active = true;
    Promise.all([
      apiRequest<{ pacs?: Customer[]; customers?: Customer[] }>('/api/pacs').catch(() => ({ pacs: [], customers: [] })),
      apiRequest<{ employees: Employee[] }>('/api/employees').catch(() => ({ employees: [] })),
    ]).then(([cRes, eRes]) => {
      if (!active) return;
      setCustomers(cRes.pacs ?? cRes.customers ?? []);
      setEmployees(eRes.employees ?? []);
    });
    return () => {
      active = false;
    };
  }, []);

  async function loadVisits() {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setLoadError('');
    try {
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('pageSize', String(pageSize));
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());
      if (statusFilter) params.set('status', statusFilter);
      if (employeeFilter) params.set('employeeId', employeeFilter);
      if (customerFilter) params.set('customerId', customerFilter);
      const { fromDate, toDate } = formatDateRangeBounds(range);
      if (fromDate) params.set('fromDate', fromDate);
      if (toDate) params.set('toDate', toDate);

      const res = await apiRequest<VisitsResponse>(`/api/visits?${params.toString()}`);
      if (seq !== reqSeqRef.current) return;

      setVisits(res.visits ?? []);
      setTotal(res.total ?? 0);
      setTotalPages(Math.max(1, res.totalPages ?? 1));
      if (res.counts) setCounts(res.counts);
      if (res.reports) setReports(res.reports);
      setEmployeeSummary(res.employeeSummary ?? []);
      setCustomerSummary(res.customerSummary ?? []);
    } catch (err: unknown) {
      if (seq !== reqSeqRef.current) return;
      const msg =
        err instanceof ApiError && err.status === 401
          ? 'Your session has expired. Please sign in again to load customer visits.'
          : err instanceof Error
            ? err.message
            : 'Failed to load customer visits from database.';
      setLoadError(msg);
      onNotify('error', msg);
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    void loadVisits();
  }, [page, pageSize, debouncedSearch, statusFilter, employeeFilter, customerFilter, range]);

  function openAddModal() {
    setEditing(null);
    setForm(emptyForm());
    setFormError('');
    setGpsStatusMsg('');
    setFormOpen(true);
  }

  function openEditModal(visit: VisitRecord) {
    setEditing(visit);
    setForm({
      customerId: visit.customerId ? String(visit.customerId) : '',
      customerName: visit.customerName || '',
      employeeId: visit.employeeId ? String(visit.employeeId) : user.userType === 'employee' ? String(user.id) : '',
      locationAddress: visit.locationAddress || '',
      visitDate: visit.visitDate || todayIsoDate(),
      visitTime: visit.visitTime || currentHhMm(),
      checkInTime: visit.checkInTime || '',
      checkOutTime: visit.checkOutTime || '',
      latitude: visit.latitude != null ? String(visit.latitude) : '',
      longitude: visit.longitude != null ? String(visit.longitude) : '',
      purpose: visit.purpose || '',
      description: visit.description || '',
      status: visit.status === 'Customer Unavailable' ? 'Customer Not Available' : visit.status || 'Completed',
      customerFeedback: visit.customerFeedback || '',
      remarks: visit.remarks || '',
      photoUrl: visit.photoUrl || '',
    });
    setFormError('');
    setGpsStatusMsg('');
    setFormOpen(true);
  }

  async function openViewModal(visit: VisitRecord) {
    setViewing(visit);
    setViewLoading(true);
    try {
      const res = await apiRequest<{ visit: VisitRecord }>(`/api/visits/${visit.id}`);
      if (res.visit) setViewing(res.visit);
    } catch {
      // Keep already-loaded row visible if detail refresh fails
    } finally {
      setViewLoading(false);
    }
  }

  function captureCurrentGps() {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      const msg = 'Geolocation is not supported by this browser or device.';
      setGpsStatusMsg(msg);
      onNotify('error', msg);
      return;
    }
    setCapturingGps(true);
    setGpsStatusMsg('Requesting actual device GPS coordinates...');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude.toFixed(6);
        const lng = pos.coords.longitude.toFixed(6);
        const acc = Math.round(pos.coords.accuracy);
        setForm((prev) => ({
          ...prev,
          latitude: lat,
          longitude: lng,
        }));
        setCapturingGps(false);
        const msg = `Actual GPS captured (±${acc} m accuracy).`;
        setGpsStatusMsg(msg);
        onNotify('success', msg);
      },
      (err) => {
        setCapturingGps(false);
        let msg = 'Unable to retrieve your GPS location.';
        if (err.code === err.PERMISSION_DENIED) {
          msg = 'Location permission was denied. Please enable location access in your browser settings to capture actual GPS coordinates.';
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          msg = 'GPS location information is currently unavailable on this device.';
        } else if (err.code === err.TIMEOUT) {
          msg = 'GPS request timed out. Please try again in an open area or check device location services.';
        }
        setGpsStatusMsg(msg);
        onNotify('error', msg);
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 },
    );
  }

  async function handlePhotoFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setPhotoUploading(true);
    setFormError('');
    try {
      const dataUrl = await compressImageToDataUrl(file);
      setForm((prev) => ({ ...prev, photoUrl: dataUrl }));
      onNotify('success', 'Photo attached successfully.');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to process selected photo.';
      setFormError(msg);
      onNotify('error', msg);
    } finally {
      setPhotoUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError('');

    if (!form.customerName.trim()) {
      setFormError('Please select a PACS society or enter the PACS name.');
      return;
    }
    if (!form.visitDate) {
      setFormError('Please enter a valid visit date.');
      return;
    }
    if (!form.visitTime) {
      setFormError('Please enter a valid visit time.');
      return;
    }

    const hasLat = form.latitude.trim() !== '';
    const hasLng = form.longitude.trim() !== '';
    if (hasLat !== hasLng) {
      setFormError('Please provide both Latitude and Longitude, or clear both fields.');
      return;
    }

    const latNum = hasLat ? Number(form.latitude) : null;
    const lngNum = hasLng ? Number(form.longitude) : null;
    if (hasLat && (!Number.isFinite(latNum) || latNum! < -90 || latNum! > 90)) {
      setFormError('Latitude must be a valid number between -90 and 90.');
      return;
    }
    if (hasLng && (!Number.isFinite(lngNum) || lngNum! < -180 || lngNum! > 180)) {
      setFormError('Longitude must be a valid number between -180 and 180.');
      return;
    }

    if (form.photoUrl.trim() && !isSafePhotoSrc(form.photoUrl)) {
      setFormError('Photo must be an uploaded JPEG/PNG/WebP image or a valid https:// URL.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        customerId: form.customerId ? Number(form.customerId) : null,
        customerName: form.customerName.trim(),
        employeeId: form.employeeId ? Number(form.employeeId) : null,
        locationAddress: form.locationAddress.trim(),
        visitDate: form.visitDate,
        visitTime: form.visitTime,
        checkInTime: form.checkInTime.trim(),
        checkOutTime: form.checkOutTime.trim(),
        latitude: latNum,
        longitude: lngNum,
        purpose: form.purpose.trim(),
        description: form.description.trim(),
        status: form.status,
        customerFeedback: form.customerFeedback.trim(),
        remarks: form.remarks.trim(),
        photoUrl: form.photoUrl.trim(),
      };

      if (editing) {
        const res = await apiRequest<{ visit: VisitRecord }>(`/api/visits/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        onNotify('success', `Visit ${res.visit?.visitCode || getVisitCode(editing)} updated.`);
      } else {
        const res = await apiRequest<{ visit: VisitRecord }>('/api/visits', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onNotify('success', `Customer visit ${res.visit?.visitCode || ''} saved.`);
      }
      setFormOpen(false);
      await loadVisits();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save customer visit.';
      setFormError(msg);
      onNotify('error', msg);
    } finally {
      setSaving(false);
    }
  }

  function resetFilters() {
    setSearch('');
    setDebouncedSearch('');
    setStatusFilter('');
    setEmployeeFilter('');
    setCustomerFilter('');
    setRange('all');
    setPage(1);
  }

  const hasActiveFilters = Boolean(
    search.trim() || statusFilter || employeeFilter || customerFilter || range !== 'all',
  );

  const previewLat = form.latitude.trim() !== '' ? Number(form.latitude) : NaN;
  const previewLng = form.longitude.trim() !== '' ? Number(form.longitude) : NaN;
  const hasValidPreviewCoords =
    Number.isFinite(previewLat) &&
    Number.isFinite(previewLng) &&
    previewLat >= -90 &&
    previewLat <= 90 &&
    previewLng >= -180 &&
    previewLng <= 180;

  const startIdx = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const endIdx = Math.min(total, page * pageSize);

  return (
    <div className="space-y-6">
      <PageHeader
        title="PACS Visits"
        subtitle="Manage field visits to PACS societies with actual GPS coordinates, check-in/out times, photo uploads, feedback, and reports."
        actions={
          <>
            <Button size="sm" variant="secondary" onClick={() => void loadVisits()} disabled={loading}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            {canCreate && (
              <Button size="sm" onClick={openAddModal}>
                <Plus className="w-4 h-4" />
                Add Visit
              </Button>
            )}
          </>
        }
      />

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <Surface className="p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Total Visits</div>
          <div className="mt-1 text-2xl font-bold tabular-nums font-display text-slate-900 dark:text-slate-50">
            {counts.total}
          </div>
        </Surface>
        <Surface className="p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Completed</div>
          <div className="mt-1 text-2xl font-bold tabular-nums font-display text-emerald-700 dark:text-emerald-400">
            {counts.completed}
          </div>
        </Surface>
        <Surface className="p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Pending</div>
          <div className="mt-1 text-2xl font-bold tabular-nums font-display text-amber-700 dark:text-amber-400">
            {counts.pending}
          </div>
        </Surface>
        <Surface className="p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Not Avail. / Resched.</div>
          <div className="mt-1 text-2xl font-bold tabular-nums font-display text-blue-700 dark:text-blue-400">
            {counts.notAvailable + counts.rescheduled}
          </div>
        </Surface>
        <Surface className="p-4 col-span-2 lg:col-span-1">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Cancelled</div>
          <div className="mt-1 text-2xl font-bold tabular-nums font-display text-rose-700 dark:text-rose-400">
            {counts.cancelled}
          </div>
        </Surface>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 border-b border-slate-200 dark:border-slate-800">
        <button
          type="button"
          onClick={() => setTab('list')}
          className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors cursor-pointer ${
            tab === 'list'
              ? 'border-blue-700 text-blue-700 dark:border-blue-500 dark:text-blue-400'
              : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
          }`}
        >
          Visit List
        </button>
        <button
          type="button"
          onClick={() => setTab('reports')}
          className={`inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors cursor-pointer ${
            tab === 'reports'
              ? 'border-blue-700 text-blue-700 dark:border-blue-500 dark:text-blue-400'
              : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
          }`}
        >
          <BarChart3 className="w-4 h-4" />
          Reports &amp; History
        </button>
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
          <Button size="sm" variant="secondary" onClick={() => void loadVisits()}>
            Retry
          </Button>
        </div>
      )}

      {tab === 'list' ? (
        <Surface className="overflow-hidden">
          {/* Search & Filters Toolbar */}
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-6 gap-2.5">
              <div className="relative xl:col-span-2">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search Visit ID, PACS ID, PACS name, employee, address, purpose..."
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-9 pr-3 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
                />
              </div>
              <Select
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">All Status</option>
                {VISIT_STATUS_OPTIONS.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </Select>
              <Select
                value={employeeFilter}
                onChange={(e) => {
                  setEmployeeFilter(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">All Employees</option>
                {employees.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                  </option>
                ))}
              </Select>
              <Select
                value={customerFilter}
                onChange={(e) => {
                  setCustomerFilter(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">All PACS Societies</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.customerCode ? `${c.customerCode} · ` : ''}{c.name}
                  </option>
                ))}
              </Select>
              <Select
                value={range}
                onChange={(e) => {
                  setRange(e.target.value as 'all' | 'daily' | 'weekly' | 'monthly');
                  setPage(1);
                }}
              >
                <option value="all">All Dates</option>
                <option value="daily">Daily (Today)</option>
                <option value="weekly">Weekly (7 Days)</option>
                <option value="monthly">Monthly</option>
              </Select>
            </div>
            {hasActiveFilters && (
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span>Showing filtered results ({total} match{total === 1 ? '' : 'es'})</span>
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
          </div>

          {/* Desktop Table (always-visible headers) */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3">Visit ID</th>
                  <th className="px-4 py-3">Date &amp; Time</th>
                  <th className="px-4 py-3">PACS</th>
                  <th className="px-4 py-3">Employee</th>
                  <th className="px-4 py-3">Address &amp; GPS</th>
                  <th className="px-4 py-3">Purpose / Feedback</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {loading ? (
                  <tr>
                    <td colSpan={8} className="p-0">
                      <SkeletonRows rows={5} cols={8} />
                    </td>
                  </tr>
                ) : visits.length === 0 ? (
                  <tr>
                    <td colSpan={8}>
                      <EmptyState
                        title={hasActiveFilters ? 'No visits match your filters' : 'No PACS visits recorded'}
                        description={
                          hasActiveFilters
                            ? 'Try adjusting your search query, status, employee, PACS, or date range.'
                            : 'Log a PACS field visit with actual device GPS coordinates, check-in/out times, and photo documentation.'
                        }
                        actionLabel={hasActiveFilters ? 'Reset Filters' : canCreate ? 'Add First Visit' : undefined}
                        onAction={hasActiveFilters ? resetFilters : canCreate ? openAddModal : undefined}
                      />
                    </td>
                  </tr>
                ) : (
                  visits.map((v) => (
                    <tr key={v.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-3 font-mono text-xs font-semibold text-blue-700 dark:text-blue-400 whitespace-nowrap">
                        {getVisitCode(v)}
                      </td>
                      <td className="px-4 py-3 text-xs tabular-nums whitespace-nowrap">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{v.visitDate}</div>
                        <div className="text-slate-500">{v.visitTime}</div>
                        {(v.checkInTime || v.checkOutTime) && (
                          <div className="text-[11px] text-slate-400 mt-0.5">
                            In {v.checkInTime || '—'} · Out {v.checkOutTime || '—'}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {v.pacsCode && (
                          <div className="font-mono text-[11px] font-semibold text-blue-700 dark:text-blue-400">
                            {v.pacsCode}
                          </div>
                        )}
                        <div className="font-medium text-slate-900 dark:text-slate-100">{v.pacsName || v.customerName}</div>
                        {v.customerMobile && (
                          <div className="text-xs text-slate-500 tabular-nums">{v.customerMobile}</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {v.employeeName || 'Unassigned'}
                      </td>
                      <td className="px-4 py-3 text-xs max-w-[210px]">
                        <div className="text-slate-700 dark:text-slate-300 truncate">{v.locationAddress || '—'}</div>
                        {v.latitude != null && v.longitude != null ? (
                          <div className="font-mono text-[11px] text-emerald-700 dark:text-emerald-400 flex items-center gap-1 mt-0.5 tabular-nums">
                            <MapPin className="w-3 h-3 shrink-0" />
                            {v.latitude.toFixed(5)}, {v.longitude.toFixed(5)}
                          </div>
                        ) : (
                          <div className="text-[11px] text-slate-400 mt-0.5">No GPS captured</div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs max-w-[220px]">
                        <div className="text-slate-800 dark:text-slate-200 truncate">{v.purpose || '—'}</div>
                        {(v.customerFeedback || v.remarks) && (
                          <div className="text-slate-500 truncate mt-0.5">
                            {v.customerFeedback || v.remarks}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <VisitStatusText status={v.status} />
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void openViewModal(v)}
                            aria-label={`View ${getVisitCode(v)}`}
                            title="View visit details"
                            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-blue-700 dark:hover:bg-slate-800 dark:hover:text-blue-400 cursor-pointer"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => openEditModal(v)}
                              aria-label={`Edit ${getVisitCode(v)}`}
                              title="Edit visit"
                              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-white cursor-pointer"
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Mobile Cards */}
          <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
            {loading ? (
              <SkeletonRows rows={4} cols={2} />
            ) : visits.length === 0 ? (
              <EmptyState
                title={hasActiveFilters ? 'No visits match your filters' : 'No customer visits recorded'}
                description={
                  hasActiveFilters
                    ? 'Try resetting your filters.'
                    : 'Log a field visit with GPS coordinates and photo documentation.'
                }
                actionLabel={hasActiveFilters ? 'Reset Filters' : canCreate ? 'Add First Visit' : undefined}
                onAction={hasActiveFilters ? resetFilters : canCreate ? openAddModal : undefined}
              />
            ) : (
              visits.map((v) => (
                <div key={v.id} className="p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-mono text-xs font-semibold text-blue-700 dark:text-blue-400">
                        {getVisitCode(v)}
                      </div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {v.pacsCode ? `${v.pacsCode} · ` : ''}{v.pacsName || v.customerName}
                      </div>
                      <div className="text-xs text-slate-500">
                        {v.visitDate} · {v.visitTime} · {v.employeeName || 'Unassigned'}
                      </div>
                    </div>
                    <VisitStatusText status={v.status} />
                  </div>
                  {v.locationAddress && (
                    <div className="text-xs text-slate-600 dark:text-slate-300 flex items-start gap-1.5">
                      <MapPin className="w-3.5 h-3.5 shrink-0 mt-0.5 text-slate-400" />
                      <span>{v.locationAddress}</span>
                    </div>
                  )}
                  {v.purpose && <div className="text-xs text-slate-700 dark:text-slate-300">{v.purpose}</div>}
                  <div className="flex items-center justify-between pt-1">
                    <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                      {v.latitude != null && v.longitude != null
                        ? `${v.latitude.toFixed(4)}, ${v.longitude.toFixed(4)}`
                        : 'No GPS'}
                    </span>
                    <div className="flex items-center gap-2">
                      <Button size="sm" variant="secondary" onClick={() => void openViewModal(v)}>
                        <Eye className="w-3.5 h-3.5" />
                        View
                      </Button>
                      {canEdit && (
                        <Button size="sm" variant="secondary" onClick={() => openEditModal(v)}>
                          <Pencil className="w-3.5 h-3.5" />
                          Edit
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Pagination Footer */}
          <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-500 dark:text-slate-400">
            <div className="flex items-center gap-2">
              <span className="tabular-nums">
                Showing {startIdx}–{endIdx} of {total}
              </span>
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                aria-label="Rows per page"
                className="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs text-slate-700 dark:text-slate-200"
              >
                <option value={10}>10 / page</option>
                <option value={20}>20 / page</option>
                <option value={50}>50 / page</option>
              </select>
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                Prev
              </Button>
              <span className="tabular-nums font-medium text-slate-700 dark:text-slate-300 px-1">
                Page {page} / {totalPages}
              </span>
              <Button
                size="sm"
                variant="secondary"
                disabled={page >= totalPages || loading}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                Next
                <ChevronRight className="w-3.5 h-3.5" />
              </Button>
            </div>
          </div>
        </Surface>
      ) : (
        <div className="space-y-6">
          {/* Daily / Weekly / Monthly Visit Reports */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {(
              [
                { key: 'daily', label: 'Daily Report (Today)', data: reports.daily },
                { key: 'weekly', label: 'Weekly Report (7 Days)', data: reports.weekly },
                { key: 'monthly', label: 'Monthly Report', data: reports.monthly },
              ] as const
            ).map(({ key, label, data }) => (
              <Surface key={key} className="p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 font-display">
                    {label}
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      setRange(key);
                      setTab('list');
                      setPage(1);
                    }}
                    className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    View visits
                  </button>
                </div>
                <div className="text-3xl font-bold tabular-nums font-display text-slate-900 dark:text-slate-50">
                  {data.total}
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs pt-2 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex justify-between">
                    <span className="text-slate-500">Completed</span>
                    <span className="font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">{data.completed}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Pending</span>
                    <span className="font-semibold tabular-nums text-amber-700 dark:text-amber-400">{data.pending}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Not Avail.</span>
                    <span className="font-semibold tabular-nums text-rose-700 dark:text-rose-400">{data.notAvailable}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Rescheduled</span>
                    <span className="font-semibold tabular-nums text-blue-700 dark:text-blue-400">{data.rescheduled}</span>
                  </div>
                </div>
              </Surface>
            ))}
          </div>

          {/* Employee-wise Visit Report */}
          <Surface className="overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
              <Users className="w-4 h-4 text-blue-700 dark:text-blue-400" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 font-display">
                Employee-wise Visit Report
              </h3>
            </div>
            {employeeSummary.length === 0 ? (
              <EmptyState
                title="No employee visit records yet"
                description="Once visits are recorded, per-employee completion totals will appear here."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="px-4 py-3">Employee</th>
                      <th className="px-4 py-3">Total</th>
                      <th className="px-4 py-3">Completed</th>
                      <th className="px-4 py-3">Pending</th>
                      <th className="px-4 py-3">Not Available</th>
                      <th className="px-4 py-3">Rescheduled</th>
                      <th className="px-4 py-3">Last Visit</th>
                      <th className="px-4 py-3 text-right">History</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {employeeSummary.map((row) => (
                      <tr key={String(row.employeeId ?? row.employeeName)}>
                        <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100">{row.employeeName}</td>
                        <td className="px-4 py-3 tabular-nums font-semibold">{row.total}</td>
                        <td className="px-4 py-3 tabular-nums text-emerald-700 dark:text-emerald-400">{row.completed}</td>
                        <td className="px-4 py-3 tabular-nums text-amber-700 dark:text-amber-400">{row.pending}</td>
                        <td className="px-4 py-3 tabular-nums text-rose-700 dark:text-rose-400">{row.notAvailable}</td>
                        <td className="px-4 py-3 tabular-nums text-blue-700 dark:text-blue-400">{row.rescheduled}</td>
                        <td className="px-4 py-3 text-xs tabular-nums text-slate-500">{row.lastVisitDate || '—'}</td>
                        <td className="px-4 py-3 text-right">
                          {row.employeeId && (
                            <button
                              type="button"
                              onClick={() => {
                                setEmployeeFilter(String(row.employeeId));
                                setCustomerFilter('');
                                setRange('all');
                                setTab('list');
                                setPage(1);
                              }}
                              className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                            >
                              View History
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Surface>

          {/* Customer-wise Visit Report */}
          <Surface className="overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
              <UserSquare2 className="w-4 h-4 text-blue-700 dark:text-blue-400" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 font-display">
                PACS-wise Visit Report
              </h3>
            </div>
            {customerSummary.length === 0 ? (
              <EmptyState
                title="No PACS visit records yet"
                description="Once visits are recorded, per-PACS visit counts and history will appear here."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="px-4 py-3">PACS</th>
                      <th className="px-4 py-3">Mobile</th>
                      <th className="px-4 py-3">Total</th>
                      <th className="px-4 py-3">Completed</th>
                      <th className="px-4 py-3">Pending</th>
                      <th className="px-4 py-3">Not Available</th>
                      <th className="px-4 py-3">Last Visit</th>
                      <th className="px-4 py-3 text-right">History</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {customerSummary.map((row) => (
                      <tr key={String(row.customerId ?? row.customerName)}>
                        <td className="px-4 py-3 font-medium text-slate-900 dark:text-slate-100">{row.customerName}</td>
                        <td className="px-4 py-3 text-xs tabular-nums text-slate-500">{row.customerMobile || '—'}</td>
                        <td className="px-4 py-3 tabular-nums font-semibold">{row.total}</td>
                        <td className="px-4 py-3 tabular-nums text-emerald-700 dark:text-emerald-400">{row.completed}</td>
                        <td className="px-4 py-3 tabular-nums text-amber-700 dark:text-amber-400">{row.pending}</td>
                        <td className="px-4 py-3 tabular-nums text-rose-700 dark:text-rose-400">{row.notAvailable}</td>
                        <td className="px-4 py-3 text-xs tabular-nums text-slate-500">{row.lastVisitDate || '—'}</td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => {
                              if (row.customerId) {
                                setCustomerFilter(String(row.customerId));
                                setSearch('');
                              } else {
                                setCustomerFilter('');
                                setSearch(row.customerName);
                              }
                              setEmployeeFilter('');
                              setRange('all');
                              setTab('list');
                              setPage(1);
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

      {/* Add / Edit Visit Modal */}
      <Modal
        open={formOpen}
        title={editing ? `Edit Visit ${getVisitCode(editing)}` : 'Add New PACS Visit'}
        onClose={() => !saving && setFormOpen(false)}
        maxWidth="max-w-3xl"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          {formError && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 px-3 py-2 text-xs text-rose-700 dark:text-rose-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{formError}</span>
            </div>
          )}

          <div className="flex items-center justify-between rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs">
            <span className="text-slate-500 dark:text-slate-400">Visit ID</span>
            <span className="font-mono font-semibold text-blue-700 dark:text-blue-400">
              {editing ? getVisitCode(editing) : 'Auto-generated on save (VIS-XXXX)'}
            </span>
          </div>

          <Select
            label="Select PACS from Database"
            value={form.customerId}
            onChange={(e) => {
              const found = customers.find((c) => String(c.id) === e.target.value);
              setForm((prev) => ({
                ...prev,
                customerId: e.target.value,
                customerName: found ? found.name : prev.customerName,
                locationAddress: found
                  ? [found.address || [found.doorNumber, found.street, found.area, found.city, found.taluk, found.district, found.state, found.pinCode].filter(Boolean).join(', ')]
                      .filter(Boolean)
                      .join(', ')
                  : prev.locationAddress,
              }));
            }}
          >
            <option value="">— Select existing PACS or enter manually —</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.customerCode ? `${c.customerCode} · ` : ''}{c.name} ({c.mobile})
              </option>
            ))}
          </Select>

          <div className="grid sm:grid-cols-2 gap-4">
            <Input
              label="PACS Name *"
              required
              value={form.customerName}
              onChange={(e) => setForm({ ...form, customerName: e.target.value })}
            />
            <Select
              label="Employee"
              value={form.employeeId}
              onChange={(e) => setForm({ ...form, employeeId: e.target.value })}
              disabled={user.userType === 'employee'}
            >
              <option value="">Select Employee</option>
              {employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name} {e.employeeCode ? `(${e.employeeCode})` : ''}
                </option>
              ))}
            </Select>
            <Input
              label="Visit Date *"
              type="date"
              required
              value={form.visitDate}
              onChange={(e) => setForm({ ...form, visitDate: e.target.value })}
            />
            <Input
              label="Visit Time *"
              type="time"
              required
              value={form.visitTime}
              onChange={(e) => setForm({ ...form, visitTime: e.target.value })}
            />
          </div>

          {/* Check-in and Check-out Times */}
          <div className="grid sm:grid-cols-2 gap-4">
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <Input
                  label="Check-in Time"
                  type="time"
                  value={form.checkInTime}
                  onChange={(e) => setForm({ ...form, checkInTime: e.target.value })}
                />
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="mb-0.5"
                onClick={() => setForm((prev) => ({ ...prev, checkInTime: currentHhMm() }))}
              >
                <Clock className="w-3.5 h-3.5" />
                Now
              </Button>
            </div>
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <Input
                  label="Check-out Time"
                  type="time"
                  value={form.checkOutTime}
                  onChange={(e) => setForm({ ...form, checkOutTime: e.target.value })}
                />
              </div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="mb-0.5"
                onClick={() => setForm((prev) => ({ ...prev, checkOutTime: currentHhMm() }))}
              >
                <Clock className="w-3.5 h-3.5" />
                Now
              </Button>
            </div>
          </div>

          <Input
            label="PACS Address"
            placeholder="Door no, street, village/town, taluk, district, PIN code"
            value={form.locationAddress}
            onChange={(e) => setForm({ ...form, locationAddress: e.target.value })}
          />

          {/* GPS Capture */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-800/30">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-blue-600" />
                Actual GPS Location
              </div>
              <div className="flex items-center gap-2">
                {(form.latitude || form.longitude) && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setForm((prev) => ({ ...prev, latitude: '', longitude: '' }));
                      setGpsStatusMsg('');
                    }}
                  >
                    Clear GPS
                  </Button>
                )}
                <Button type="button" size="sm" variant="secondary" onClick={captureCurrentGps} disabled={capturingGps}>
                  <Navigation className="w-3.5 h-3.5" />
                  {capturingGps ? 'Capturing...' : 'Capture Current GPS'}
                </Button>
              </div>
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              <Input
                label="Latitude"
                type="number"
                step="any"
                placeholder="e.g. 22.572646"
                value={form.latitude}
                onChange={(e) => setForm({ ...form, latitude: e.target.value })}
              />
              <Input
                label="Longitude"
                type="number"
                step="any"
                placeholder="e.g. 88.363895"
                value={form.longitude}
                onChange={(e) => setForm({ ...form, longitude: e.target.value })}
              />
            </div>
            {gpsStatusMsg && (
              <p className="text-xs text-slate-600 dark:text-slate-300">{gpsStatusMsg}</p>
            )}
            {hasValidPreviewCoords && (
              <VisitMapPreview
                latitude={previewLat}
                longitude={previewLng}
                label={form.customerName.trim() || 'Visit Location'}
                address={form.locationAddress.trim()}
                heightClass="h-44"
              />
            )}
          </div>

          <div className="grid sm:grid-cols-2 gap-4">
            <Input
              label="Visit Purpose"
              placeholder="e.g. Product Demo, Payment Collection, Inspection"
              value={form.purpose}
              onChange={(e) => setForm({ ...form, purpose: e.target.value })}
            />
            <Select
              label="Visit Status"
              value={form.status}
              onChange={(e) => setForm({ ...form, status: e.target.value })}
            >
              {VISIT_STATUS_OPTIONS.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </Select>
          </div>

          <Textarea
            label="Visit Description"
            rows={2}
            placeholder="Summary of discussion, items inspected, or actions taken during the visit"
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
          />

          <div className="grid sm:grid-cols-2 gap-4">
            <Textarea
              label="PACS / Office Bearer Feedback"
              rows={2}
              placeholder="Society response, concerns, or satisfaction note"
              value={form.customerFeedback}
              onChange={(e) => setForm({ ...form, customerFeedback: e.target.value })}
            />
            <Textarea
              label="Visit Remarks"
              rows={2}
              placeholder="Internal notes or next-step remarks"
              value={form.remarks}
              onChange={(e) => setForm({ ...form, remarks: e.target.value })}
            />
          </div>

          {/* Photo Upload */}
          <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <Camera className="w-3.5 h-3.5 text-blue-600" />
                Visit Photo Upload
              </div>
              <div className="flex items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => void handlePhotoFileChange(e)}
                  className="hidden"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={photoUploading}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload className="w-3.5 h-3.5" />
                  {photoUploading ? 'Processing...' : 'Upload Photo'}
                </Button>
                {form.photoUrl && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setForm((prev) => ({ ...prev, photoUrl: '' }))}
                  >
                    <X className="w-3.5 h-3.5" />
                    Remove
                  </Button>
                )}
              </div>
            </div>
            <Input
              label="Or paste image URL (https://)"
              placeholder="https://example.com/visit-photo.jpg"
              value={form.photoUrl.startsWith('data:') ? '' : form.photoUrl}
              onChange={(e) => setForm({ ...form, photoUrl: e.target.value })}
            />
            {isSafePhotoSrc(form.photoUrl) && (
              <div className="relative w-44 rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700">
                <img
                  src={form.photoUrl}
                  alt="Visit attachment preview"
                  className="w-full h-28 object-cover"
                />
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
            <Button type="button" variant="secondary" disabled={saving} onClick={() => setFormOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || photoUploading}>
              {saving ? 'Saving...' : editing ? 'Update Visit' : 'Save Visit'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* View Visit Details Modal */}
      <Modal
        open={Boolean(viewing)}
        title={viewing ? `Visit Details · ${getVisitCode(viewing)}` : 'Visit Details'}
        onClose={() => setViewing(null)}
        maxWidth="max-w-3xl"
      >
        {viewing && (
          <div className="space-y-5">
            {viewLoading && (
              <div className="text-xs text-slate-500">Refreshing latest record...</div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
              <div>
                <div className="font-mono text-xs font-semibold text-blue-700 dark:text-blue-400">
                  {getVisitCode(viewing)}{viewing.pacsCode ? ` · ${viewing.pacsCode}` : ''}
                </div>
                <h4 className="text-lg font-bold text-slate-900 dark:text-slate-100 font-display">
                  {viewing.pacsName || viewing.customerName}
                </h4>
                {viewing.customerMobile && (
                  <div className="text-xs text-slate-500 tabular-nums">{viewing.customerMobile}</div>
                )}
              </div>
              <div className="flex items-center gap-3">
                <VisitStatusText status={viewing.status} />
                {canEdit && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      const target = viewing;
                      setViewing(null);
                      openEditModal(target);
                    }}
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    Edit Visit
                  </Button>
                )}
              </div>
            </div>

            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4 text-sm">
              <div>
                <div className="text-xs text-slate-500">Assigned Employee</div>
                <div className="font-medium text-slate-900 dark:text-slate-100">
                  {viewing.employeeName || 'Unassigned'}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Visit Date &amp; Time</div>
                <div className="font-medium tabular-nums text-slate-900 dark:text-slate-100">
                  {viewing.visitDate} · {viewing.visitTime}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Check-in / Check-out</div>
                <div className="font-medium tabular-nums text-slate-900 dark:text-slate-100">
                  {viewing.checkInTime || '—'} / {viewing.checkOutTime || '—'}
                </div>
              </div>
              <div className="sm:col-span-2 lg:col-span-3">
                <div className="text-xs text-slate-500">PACS Address</div>
                <div className="font-medium text-slate-900 dark:text-slate-100">
                  {viewing.locationAddress || '—'}
                </div>
              </div>
            </div>

            {/* Visit Location Map */}
            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                Captured Visit Location
              </div>
              {viewing.latitude != null && viewing.longitude != null ? (
                <VisitMapPreview
                  latitude={viewing.latitude}
                  longitude={viewing.longitude}
                  label={viewing.customerName}
                  address={viewing.locationAddress}
                  heightClass="h-60"
                />
              ) : (
                <div className="rounded-lg border border-dashed border-slate-200 dark:border-slate-700 p-4 text-xs text-slate-500">
                  No GPS coordinates were captured for this visit.
                </div>
              )}
            </div>

            {/* Purpose, Description, Feedback, Remarks */}
            <div className="grid sm:grid-cols-2 gap-4 text-sm">
              <div className="rounded-lg bg-slate-50 dark:bg-slate-800/50 p-3.5 space-y-1">
                <div className="text-xs font-medium text-slate-500">Visit Purpose</div>
                <div className="text-slate-900 dark:text-slate-100">{viewing.purpose || '—'}</div>
              </div>
              <div className="rounded-lg bg-slate-50 dark:bg-slate-800/50 p-3.5 space-y-1">
                <div className="text-xs font-medium text-slate-500">PACS Feedback</div>
                <div className="text-slate-900 dark:text-slate-100 whitespace-pre-wrap">
                  {viewing.customerFeedback || '—'}
                </div>
              </div>
              <div className="rounded-lg bg-slate-50 dark:bg-slate-800/50 p-3.5 space-y-1">
                <div className="text-xs font-medium text-slate-500">Visit Description</div>
                <div className="text-slate-900 dark:text-slate-100 whitespace-pre-wrap">
                  {viewing.description || '—'}
                </div>
              </div>
              <div className="rounded-lg bg-slate-50 dark:bg-slate-800/50 p-3.5 space-y-1">
                <div className="text-xs font-medium text-slate-500">Visit Remarks</div>
                <div className="text-slate-900 dark:text-slate-100 whitespace-pre-wrap">
                  {viewing.remarks || '—'}
                </div>
              </div>
            </div>

            {/* Photo Preview */}
            {isSafePhotoSrc(viewing.photoUrl) && (
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                  Attached Visit Photo
                </div>
                <div className="rounded-lg overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 max-w-md">
                  <img
                    src={viewing.photoUrl}
                    alt={`Visit ${getVisitCode(viewing)}`}
                    className="w-full max-h-72 object-contain"
                  />
                </div>
              </div>
            )}

            {/* Quick History Filters */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    if (viewing.customerId) {
                      setCustomerFilter(String(viewing.customerId));
                      setSearch('');
                    } else {
                      setCustomerFilter('');
                      setSearch(viewing.customerName);
                    }
                    setEmployeeFilter('');
                    setRange('all');
                    setTab('list');
                    setPage(1);
                    setViewing(null);
                  }}
                >
                  PACS Visit History
                </Button>
                {viewing.employeeId && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setEmployeeFilter(String(viewing.employeeId));
                      setCustomerFilter('');
                      setSearch('');
                      setRange('all');
                      setTab('list');
                      setPage(1);
                      setViewing(null);
                    }}
                  >
                    Employee Visit History
                  </Button>
                )}
              </div>
              <Button size="sm" variant="ghost" onClick={() => setViewing(null)}>
                Close
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
