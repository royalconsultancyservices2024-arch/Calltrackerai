import React, { useEffect, useRef, useState } from 'react';
import {
  Plus,
  Search,
  Upload,
  Download,
  Eye,
  Pencil,
  Ban,
  CheckCircle2,
  RefreshCw,
  AlertTriangle,
  RotateCcw,
  PhoneCall,
  MapPin,
  CalendarClock,
  Users,
  Clock,
  FileText,
  Trash2,
  ExternalLink,
  Building2,
  ShieldCheck,
  Landmark,
  UserCheck,
  Link as LinkIcon,
  FileSpreadsheet,
} from 'lucide-react';
import {
  ApiError,
  apiRequest,
  getActiveBearerToken,
  parseCsvText,
} from '../lib/api.ts';
import type {
  AttendanceRecord,
  AuthUser,
  CallRecord,
  Customer,
  Employee,
  FollowupRecord,
  PacsDocument,
  VisitRecord,
} from '../types.ts';
import {
  Button,
  ConfirmDialog,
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

interface PacsCounts {
  total: number;
  active: number;
  lead: number;
  inactive: number;
  withDocuments: number;
  withKyc: number;
}

interface PacsListResponse {
  pacs?: Customer[];
  customers?: Customer[];
  total: number;
  counts?: Partial<PacsCounts>;
  cities?: string[];
  districts?: string[];
  pacsTypes?: string[];
  categories?: string[];
  nextCode?: string;
}

interface PacsHistoryResponse {
  calls: CallRecord[];
  visits: VisitRecord[];
  followups: FollowupRecord[];
  employees: Employee[];
  attendance: AttendanceRecord[];
}

const DEFAULT_PACS_TYPES = [
  'Multipurpose PACS',
  'Primary Agricultural Credit Society',
  'Dairy Cooperative',
  'Fisheries Cooperative',
  'Marketing Cooperative',
  'Women Cooperative',
  'Other Cooperative',
];

const DEFAULT_CATEGORIES = ['A-Class', 'B-Class', 'C-Class', 'D-Class', 'Audit Pending', 'Model PACS'];

const DOCUMENT_CATEGORIES = [
  'Registration Certificate',
  'PAN Card',
  'GST Certificate',
  'Audit Report',
  'Other PACS Documents',
] as const;

const FORM_TABS = [
  { id: 'basic', label: 'Basic Details' },
  { id: 'address', label: 'Address' },
  { id: 'contact', label: 'Contact' },
  { id: 'legal', label: 'Legal & Tax' },
  { id: 'management', label: 'Management' },
  { id: 'bank', label: 'Bank Details' },
] as const;

type FormTabId = (typeof FORM_TABS)[number]['id'];
type ProfileTabId = 'overview' | 'documents' | 'employees' | 'calls' | 'visits' | 'followups' | 'attendance';

const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const GST_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const TAN_RE = /^[A-Z]{4}[0-9]{5}[A-Z]$/;
const PIN_RE = /^[1-9][0-9]{5}$/;
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const MOBILE_RE = /^([6-9]\d{9}|\+?[0-9]{10,15})$/;
const ACCOUNT_RE = /^[0-9]{6,22}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const ALLOWED_DOC_MIMES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);
const MAX_DOC_SIZE_BYTES = 3 * 1024 * 1024; // 3 MB raw file limit

async function downloadFileAuthenticated(url: string, filename: string): Promise<void> {
  const token = await getActiveBearerToken();
  const headers: Record<string, string> = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(url, { headers });
  if (!res.ok) {
    let msg = `Export failed (${res.status})`;
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      const data = await res.json().catch(() => null);
      if (data?.error) msg = data.error;
    }
    throw new Error(msg);
  }
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objUrl);
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return 'Link';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function safeHref(url: string): string | null {
  const trimmed = String(url || '').trim();
  if (/^https:\/\//i.test(trimmed)) return trimmed;
  if (/^data:(application\/pdf|image\/(jpeg|jpg|png|webp));base64,/i.test(trimmed)) return trimmed;
  return null;
}

function emptyForm(nextCode: string) {
  return {
    customerCode: nextCode,
    name: '',
    shortName: '',
    registrationNumber: '',
    registrationDate: '',
    pacsType: 'Multipurpose PACS',
    category: 'A-Class',
    status: 'active',
    doorNumber: '',
    street: '',
    area: '',
    city: '',
    taluk: '',
    district: '',
    state: 'Tamil Nadu',
    pinCode: '',
    address: '',
    mobile: '',
    altMobile: '',
    email: '',
    website: '',
    panNumber: '',
    gstNumber: '',
    tanNumber: '',
    coopCertNumber: '',
    licenseDetails: '',
    presidentName: '',
    secretaryName: '',
    ceoName: '',
    contactPersonName: '',
    contactPersonMobile: '',
    bankName: '',
    branchName: '',
    accountHolderName: '',
    accountNumber: '',
    ifscCode: '',
    remarks: '',
    assignedEmployeeId: '',
  };
}

function DetailRow({ label, value, mono = false }: { label: string; value?: string | null; mono?: boolean }) {
  const display = value && value.trim() ? value : '—';
  return (
    <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-1 py-2 border-b border-slate-100 dark:border-slate-800/80 last:border-b-0">
      <span className="text-xs text-slate-500 dark:text-slate-400 shrink-0">{label}</span>
      <span
        className={`text-sm text-slate-900 dark:text-slate-100 sm:text-right break-words ${
          mono ? 'font-mono text-xs' : 'font-medium'
        }`}
      >
        {display}
      </span>
    </div>
  );
}

export function CustomersView({
  user,
  onNotify,
}: {
  user: AuthUser;
  onNotify: (type: 'success' | 'error' | 'info', msg: string) => void;
}) {
  const [rows, setRows] = useState<Customer[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [counts, setCounts] = useState<PacsCounts>({
    total: 0,
    active: 0,
    lead: 0,
    inactive: 0,
    withDocuments: 0,
    withKyc: 0,
  });
  const [districts, setDistricts] = useState<string[]>([]);
  const [pacsTypes, setPacsTypes] = useState<string[]>(DEFAULT_PACS_TYPES);
  const [categories, setCategories] = useState<string[]>(DEFAULT_CATEGORIES);
  const [nextCode, setNextCode] = useState('PACS-0001');

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [districtFilter, setDistrictFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');

  // Form state
  const [formOpen, setFormOpen] = useState(false);
  const [formTab, setFormTab] = useState<FormTabId>('basic');
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<Customer | null>(null);
  const [form, setForm] = useState(() => emptyForm('PACS-0001'));

  // Profile modal state
  const [viewing, setViewing] = useState<Customer | null>(null);
  const [profileTab, setProfileTab] = useState<ProfileTabId>('overview');
  const [historyLoading, setHistoryLoading] = useState(false);
  const [history, setHistory] = useState<PacsHistoryResponse | null>(null);

  // Document upload / preview / delete state
  const [docMode, setDocMode] = useState<'file' | 'link'>('file');
  const [docCategory, setDocCategory] = useState<string>('Registration Certificate');
  const [docName, setDocName] = useState('');
  const [docUrl, setDocUrl] = useState('');
  const [docUploading, setDocUploading] = useState(false);
  const [previewDoc, setPreviewDoc] = useState<PacsDocument | null>(null);
  const [confirmDeleteDoc, setConfirmDeleteDoc] = useState<PacsDocument | null>(null);
  const docFileRef = useRef<HTMLInputElement | null>(null);

  // Deactivate / Activate & Import / Export state
  const [confirmDeactivate, setConfirmDeactivate] = useState<Customer | null>(null);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const importFileRef = useRef<HTMLInputElement | null>(null);
  const reqSeqRef = useRef(0);

  const canCreate = user?.roleSlug === 'super_admin' || Boolean(user?.permissions?.['customers']?.canCreate);
  const canEdit = user?.roleSlug === 'super_admin' || Boolean(user?.permissions?.['customers']?.canEdit);
  const canDelete = user?.roleSlug === 'super_admin' || Boolean(user?.permissions?.['customers']?.canDelete);
  const canExport = user?.roleSlug === 'super_admin' || Boolean(user?.permissions?.['customers']?.canExport);

  const employeeNameById = new Map(employees.map((e) => [e.id, `${e.name} (${e.employeeCode})`]));

  function mergeDistinct(defaults: string[], incoming?: string[]): string[] {
    const set = new Set<string>(defaults);
    if (Array.isArray(incoming)) {
      for (const v of incoming) {
        const clean = String(v || '').trim();
        if (clean) set.add(clean);
      }
    }
    return Array.from(set);
  }

  async function loadData(overrides?: {
    search?: string;
    status?: string;
    district?: string;
    pacsType?: string;
    category?: string;
  }) {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setLoadError('');
    try {
      const qs = new URLSearchParams();
      const s = overrides?.search !== undefined ? overrides.search : search;
      const st = overrides?.status !== undefined ? overrides.status : statusFilter;
      const d = overrides?.district !== undefined ? overrides.district : districtFilter;
      const t = overrides?.pacsType !== undefined ? overrides.pacsType : typeFilter;
      const c = overrides?.category !== undefined ? overrides.category : categoryFilter;

      if (s.trim()) qs.set('search', s.trim());
      if (st) qs.set('status', st);
      if (d) qs.set('district', d);
      if (t) qs.set('pacsType', t);
      if (c) qs.set('category', c);

      const query = qs.toString();
      const [pacsRes, empRes] = await Promise.all([
        apiRequest<PacsListResponse>(`/api/pacs${query ? `?${query}` : ''}`),
        apiRequest<{ employees: Employee[] }>('/api/employees').catch(() => ({ employees: [] })),
      ]);

      if (seq !== reqSeqRef.current) return;

      const list = Array.isArray(pacsRes?.pacs)
        ? pacsRes.pacs
        : Array.isArray(pacsRes?.customers)
          ? pacsRes.customers
          : [];
      setRows(list);
      setEmployees(Array.isArray(empRes?.employees) ? empRes.employees : []);

      // Keep currently opened profile modal in sync after refresh
      setViewing((prev) => {
        if (!prev) return null;
        return list.find((item) => item.id === prev.id) ?? prev;
      });

      setCounts({
        total: pacsRes?.counts?.total ?? list.length,
        active: pacsRes?.counts?.active ?? list.filter((x) => x.status === 'active').length,
        lead: pacsRes?.counts?.lead ?? list.filter((x) => x.status === 'lead').length,
        inactive: pacsRes?.counts?.inactive ?? list.filter((x) => x.status === 'inactive').length,
        withDocuments:
          pacsRes?.counts?.withDocuments ??
          list.filter((x) => Array.isArray(x.documentsJson) && x.documentsJson.length > 0).length,
        withKyc:
          pacsRes?.counts?.withKyc ??
          list.filter((x) => Boolean(x.panNumber && x.gstNumber)).length,
      });

      if (Array.isArray(pacsRes?.districts)) setDistricts(pacsRes.districts);
      setPacsTypes(mergeDistinct(DEFAULT_PACS_TYPES, pacsRes?.pacsTypes));
      setCategories(mergeDistinct(DEFAULT_CATEGORIES, pacsRes?.categories));
      if (typeof pacsRes?.nextCode === 'string' && pacsRes.nextCode) {
        setNextCode(pacsRes.nextCode);
      }
    } catch (err: unknown) {
      if (seq !== reqSeqRef.current) return;
      const msg =
        err instanceof ApiError && err.status === 401
          ? 'Your session has expired. Please sign out and sign in again to view PACS societies.'
          : err instanceof Error
            ? err.message
            : 'Failed to load PACS societies from the database.';
      setLoadError(msg);
      onNotify('error', msg);
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    if (!search.trim()) {
      void loadData();
      return;
    }
    const timer = window.setTimeout(() => {
      void loadData();
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search, statusFilter, districtFilter, typeFilter, categoryFilter]);

  function resetFilters() {
    setSearch('');
    setStatusFilter('');
    setDistrictFilter('');
    setTypeFilter('');
    setCategoryFilter('');
  }

  function openAdd() {
    setEditing(null);
    setFormError('');
    setFormTab('basic');
    setForm(emptyForm(nextCode));
    setFormOpen(true);
  }

  function openEdit(item: Customer) {
    setEditing(item);
    setFormError('');
    setFormTab('basic');
    setForm({
      customerCode: item.customerCode || item.pacsId || '',
      name: item.name || item.pacsName || '',
      shortName: item.shortName || '',
      registrationNumber: item.registrationNumber || '',
      registrationDate: item.registrationDate || '',
      pacsType: item.pacsType || 'Multipurpose PACS',
      category: item.category || 'A-Class',
      status: item.status || 'active',
      doorNumber: item.doorNumber || '',
      street: item.street || '',
      area: item.area || '',
      city: item.city || '',
      taluk: item.taluk || '',
      district: item.district || '',
      state: item.state || '',
      pinCode: item.pinCode || '',
      address: item.address || '',
      mobile: item.mobile || '',
      altMobile: item.altMobile || '',
      email: item.email || '',
      website: item.website || '',
      panNumber: item.panNumber || '',
      gstNumber: item.gstNumber || '',
      tanNumber: item.tanNumber || '',
      coopCertNumber: item.coopCertNumber || '',
      licenseDetails: item.licenseDetails || '',
      presidentName: item.presidentName || '',
      secretaryName: item.secretaryName || '',
      ceoName: item.ceoName || '',
      contactPersonName: item.contactPersonName || '',
      contactPersonMobile: item.contactPersonMobile || '',
      bankName: item.bankName || '',
      branchName: item.branchName || '',
      accountHolderName: item.accountHolderName || '',
      accountNumber: item.accountNumber || '',
      ifscCode: item.ifscCode || '',
      remarks: item.remarks || '',
      assignedEmployeeId: item.assignedEmployeeId ? String(item.assignedEmployeeId) : '',
    });
    setFormOpen(true);
  }

  function validateForm(): { error: string; tab?: FormTabId } | null {
    if (form.name.trim().length < 2) {
      return { error: 'PACS Name is required (at least 2 characters).', tab: 'basic' };
    }
    if (form.registrationDate.trim() && !/^\d{4}-\d{2}-\d{2}$/.test(form.registrationDate.trim())) {
      return { error: 'Registration Date must be in YYYY-MM-DD format.', tab: 'basic' };
    }
    if (form.pinCode.trim() && !PIN_RE.test(form.pinCode.trim())) {
      return { error: 'PIN Code must be a valid 6-digit Indian PIN code (e.g., 600001).', tab: 'address' };
    }
    const mobile = form.mobile.replace(/[\s-]/g, '');
    if (!mobile || !MOBILE_RE.test(mobile)) {
      return { error: 'Enter a valid Official Mobile Number (10 digits starting with 6–9, or 10–15 digits).', tab: 'contact' };
    }
    const altMobile = form.altMobile.replace(/[\s-]/g, '');
    if (altMobile && !MOBILE_RE.test(altMobile)) {
      return { error: 'Alternative Mobile Number format is invalid.', tab: 'contact' };
    }
    if (form.email.trim() && !EMAIL_RE.test(form.email.trim())) {
      return { error: 'Enter a valid Official Email ID.', tab: 'contact' };
    }
    if (form.website.trim()) {
      try {
        const parsed = new URL(form.website.trim().startsWith('http') ? form.website.trim() : `https://${form.website.trim()}`);
        if (!['http:', 'https:'].includes(parsed.protocol)) {
          return { error: 'Website URL must use http:// or https://.', tab: 'contact' };
        }
      } catch {
        return { error: 'Enter a valid Website URL (e.g., https://example.coop).', tab: 'contact' };
      }
    }
    const pan = form.panNumber.trim().toUpperCase();
    if (pan && !PAN_RE.test(pan)) {
      return { error: 'PAN Number must follow the 10-character format (e.g., AAACP1234F).', tab: 'legal' };
    }
    const gst = form.gstNumber.trim().toUpperCase();
    if (gst && !GST_RE.test(gst)) {
      return { error: 'GST Number must be a valid 15-character GSTIN (e.g., 33AAACP1234F1Z5).', tab: 'legal' };
    }
    const tan = form.tanNumber.trim().toUpperCase();
    if (tan && !TAN_RE.test(tan)) {
      return { error: 'TAN Number must follow the 10-character format (e.g., CHEN12345A).', tab: 'legal' };
    }
    const cpMobile = form.contactPersonMobile.replace(/[\s-]/g, '');
    if (cpMobile && !MOBILE_RE.test(cpMobile)) {
      return { error: 'Contact Person Mobile Number format is invalid.', tab: 'management' };
    }
    if (form.accountNumber.trim() && !ACCOUNT_RE.test(form.accountNumber.trim())) {
      return { error: 'Bank Account Number must contain 6 to 22 digits.', tab: 'bank' };
    }
    const ifsc = form.ifscCode.trim().toUpperCase();
    if (ifsc && !IFSC_RE.test(ifsc)) {
      return { error: 'IFSC Code must follow the 11-character format (e.g., SBIN0001234).', tab: 'bank' };
    }
    return null;
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    const issue = validateForm();
    if (issue) {
      setFormError(issue.error);
      if (issue.tab) setFormTab(issue.tab);
      return;
    }

    setSaving(true);
    setFormError('');
    try {
      const normalizedWebsite = form.website.trim()
        ? /^https?:\/\//i.test(form.website.trim())
          ? form.website.trim()
          : `https://${form.website.trim()}`
        : '';

      const payload = {
        customerCode: editing ? form.customerCode.trim() : undefined,
        name: form.name.trim(),
        shortName: form.shortName.trim(),
        registrationNumber: form.registrationNumber.trim(),
        registrationDate: form.registrationDate.trim(),
        pacsType: form.pacsType.trim() || 'Multipurpose PACS',
        category: form.category.trim() || 'A-Class',
        status: form.status,
        doorNumber: form.doorNumber.trim(),
        street: form.street.trim(),
        area: form.area.trim(),
        city: form.city.trim(),
        taluk: form.taluk.trim(),
        district: form.district.trim(),
        state: form.state.trim(),
        pinCode: form.pinCode.trim(),
        address: form.address.trim(),
        mobile: form.mobile.replace(/[\s-]/g, ''),
        altMobile: form.altMobile.replace(/[\s-]/g, ''),
        email: form.email.trim(),
        website: normalizedWebsite,
        panNumber: form.panNumber.trim().toUpperCase(),
        gstNumber: form.gstNumber.trim().toUpperCase(),
        tanNumber: form.tanNumber.trim().toUpperCase(),
        coopCertNumber: form.coopCertNumber.trim(),
        licenseDetails: form.licenseDetails.trim(),
        presidentName: form.presidentName.trim(),
        secretaryName: form.secretaryName.trim(),
        ceoName: form.ceoName.trim(),
        contactPersonName: form.contactPersonName.trim(),
        contactPersonMobile: form.contactPersonMobile.replace(/[\s-]/g, ''),
        bankName: form.bankName.trim(),
        branchName: form.branchName.trim(),
        accountHolderName: form.accountHolderName.trim(),
        accountNumber: form.accountNumber.trim(),
        ifscCode: form.ifscCode.trim().toUpperCase(),
        remarks: form.remarks.trim(),
        assignedEmployeeId: form.assignedEmployeeId ? Number(form.assignedEmployeeId) : null,
      };

      if (editing) {
        const res = await apiRequest<{ pacs?: Customer; customer?: Customer }>(`/api/pacs/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        const updated = res.pacs ?? res.customer;
        onNotify('success', `Updated ${updated?.name ?? form.name} (${editing.customerCode}).`);
      } else {
        const res = await apiRequest<{ pacs?: Customer; customer?: Customer }>('/api/pacs', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        const created = res.pacs ?? res.customer;
        onNotify('success', `Created ${created?.name ?? form.name} (${created?.customerCode ?? 'New PACS'}).`);
      }
      setFormOpen(false);
      await loadData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save PACS record.';
      setFormError(msg);
      onNotify('error', msg);
    } finally {
      setSaving(false);
    }
  }

  async function openProfile(item: Customer, initialTab: ProfileTabId = 'overview') {
    setViewing(item);
    setProfileTab(initialTab);
    setHistory(null);
    setHistoryLoading(true);
    try {
      const [detailRes, histRes] = await Promise.all([
        apiRequest<{ pacs?: Customer; customer?: Customer }>(`/api/pacs/${item.id}`).catch(() => null),
        apiRequest<PacsHistoryResponse>(`/api/pacs/${item.id}/history`),
      ]);
      const fresh = detailRes?.pacs ?? detailRes?.customer;
      if (fresh) setViewing(fresh);
      setHistory({
        calls: Array.isArray(histRes?.calls) ? histRes.calls : [],
        visits: Array.isArray(histRes?.visits) ? histRes.visits : [],
        followups: Array.isArray(histRes?.followups) ? histRes.followups : [],
        employees: Array.isArray(histRes?.employees) ? histRes.employees : [],
        attendance: Array.isArray(histRes?.attendance) ? histRes.attendance : [],
      });
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to load PACS profile history.');
    } finally {
      setHistoryLoading(false);
    }
  }

  async function handleToggleStatus(target: Customer) {
    try {
      if (target.status === 'inactive') {
        await apiRequest(`/api/pacs/${target.id}`, {
          method: 'PUT',
          body: JSON.stringify({ status: 'active' }),
        });
        onNotify('success', `Reactivated ${target.name} (${target.customerCode}).`);
      } else {
        await apiRequest(`/api/pacs/${target.id}`, { method: 'DELETE' });
        onNotify('success', `Deactivated ${target.name} (${target.customerCode}). All linked records are preserved.`);
      }
      setConfirmDeactivate(null);
      await loadData();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Status update failed.');
    }
  }

  async function handleDocFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !viewing) return;
    if (!ALLOWED_DOC_MIMES.has(file.type.toLowerCase())) {
      onNotify('error', 'Only PDF, JPG, PNG, and WebP files are allowed.');
      e.target.value = '';
      return;
    }
    if (file.size > MAX_DOC_SIZE_BYTES) {
      onNotify('error', 'File is too large. Maximum allowed size is 3 MB.');
      e.target.value = '';
      return;
    }
    setDocUploading(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Failed to read selected file.'));
        reader.readAsDataURL(file);
      });
      const res = await apiRequest<{ document: PacsDocument; documents: PacsDocument[] }>(
        `/api/pacs/${viewing.id}/documents`,
        {
          method: 'POST',
          body: JSON.stringify({
            name: docName.trim() || file.name,
            category: docCategory,
            mimeType: file.type,
            sizeBytes: file.size,
            url: dataUrl,
          }),
        },
      );
      setViewing((prev) => (prev ? { ...prev, documentsJson: res.documents } : prev));
      setRows((prev) =>
        prev.map((r) => (r.id === viewing.id ? { ...r, documentsJson: res.documents } : r)),
      );
      setDocName('');
      onNotify('success', `Uploaded "${res.document.name}" (${docCategory}).`);
      await loadData();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Document upload failed.');
    } finally {
      setDocUploading(false);
      e.target.value = '';
    }
  }

  async function handleDocLinkUpload(e: React.FormEvent) {
    e.preventDefault();
    if (!viewing) return;
    const trimmedUrl = docUrl.trim();
    if (!/^https:\/\//i.test(trimmedUrl)) {
      onNotify('error', 'Document link must start with https://');
      return;
    }
    if (!docName.trim()) {
      onNotify('error', 'Enter a document name.');
      return;
    }
    setDocUploading(true);
    try {
      const res = await apiRequest<{ document: PacsDocument; documents: PacsDocument[] }>(
        `/api/pacs/${viewing.id}/documents`,
        {
          method: 'POST',
          body: JSON.stringify({
            name: docName.trim(),
            category: docCategory,
            mimeType: 'text/uri-list',
            sizeBytes: 0,
            url: trimmedUrl,
          }),
        },
      );
      setViewing((prev) => (prev ? { ...prev, documentsJson: res.documents } : prev));
      setDocName('');
      setDocUrl('');
      onNotify('success', `Added document link "${res.document.name}".`);
      await loadData();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to save document link.');
    } finally {
      setDocUploading(false);
    }
  }

  async function handleDeleteDoc(doc: PacsDocument) {
    if (!viewing) return;
    try {
      const res = await apiRequest<{ documents: PacsDocument[] }>(
        `/api/pacs/${viewing.id}/documents/${encodeURIComponent(doc.id)}`,
        { method: 'DELETE' },
      );
      setViewing((prev) => (prev ? { ...prev, documentsJson: res.documents } : prev));
      setConfirmDeleteDoc(null);
      onNotify('success', `Removed "${doc.name}".`);
      await loadData();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to delete document.');
    }
  }

  async function handleExport(format: 'csv' | 'xlsx') {
    setExporting(true);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('search', search.trim());
      if (statusFilter) qs.set('status', statusFilter);
      if (districtFilter) qs.set('district', districtFilter);
      if (typeFilter) qs.set('pacsType', typeFilter);
      if (categoryFilter) qs.set('category', categoryFilter);
      if (format === 'xlsx') qs.set('format', 'xlsx');
      const url = `/api/pacs/export${qs.toString() ? `?${qs.toString()}` : ''}`;
      await downloadFileAuthenticated(url, format === 'xlsx' ? 'pacs-directory.xlsx' : 'pacs-directory.csv');
      onNotify('success', `Exported PACS directory as ${format.toUpperCase()}.`);
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Export failed.');
    } finally {
      setExporting(false);
    }
  }

  function downloadTemplate() {
    const headers = [
      'PACS ID',
      'PACS Name',
      'Short Name',
      'Registration Number',
      'Registration Date',
      'PACS Type',
      'Society Category',
      'Society Status',
      'Door Number',
      'Street',
      'Area',
      'Village / Town',
      'Taluk',
      'District',
      'State',
      'PIN Code',
      'Official Mobile',
      'Alternative Mobile',
      'Official Email',
      'Website',
      'PAN Number',
      'GST Number',
      'TAN Number',
      'Cooperative Cert Number',
      'License Details',
      'President Name',
      'Secretary Name',
      'CEO Name',
      'Contact Person Name',
      'Contact Person Mobile',
      'Bank Name',
      'Branch Name',
      'Account Holder Name',
      'Account Number',
      'IFSC Code',
      'Remarks',
    ];
    const csv = `${headers.join(',')}\n`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = 'pacs-import-template.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(objUrl);
  }

  async function handleImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setImporting(true);
    try {
      const lower = file.name.toLowerCase();
      if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
        const buffer = await file.arrayBuffer();
        const res = await apiRequest<{ imported: number; skipped?: number; message?: string }>(
          '/api/pacs/import-xlsx',
          {
            method: 'POST',
            body: JSON.stringify({ fileBase64: arrayBufferToBase64(buffer), fileName: file.name }),
          },
        );
        onNotify('success', res.message || `Imported ${res.imported} PACS records.`);
      } else {
        const text = await file.text();
        const parsed = parseCsvText(text);
        if (!parsed.length) {
          onNotify('error', 'CSV file is empty or missing headers.');
          return;
        }
        const res = await apiRequest<{ imported: number; skipped?: number; message?: string }>(
          '/api/pacs/import',
          {
            method: 'POST',
            body: JSON.stringify({ rows: parsed }),
          },
        );
        onNotify('success', res.message || `Imported ${res.imported} PACS records.`);
      }
      await loadData();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setImporting(false);
      e.target.value = '';
    }
  }

  const activeFilterCount = [search.trim(), statusFilter, districtFilter, typeFilter, categoryFilter].filter(Boolean).length;
  const currentTabIndex = FORM_TABS.findIndex((t) => t.id === formTab);

  return (
    <div>
      <PageHeader
        title="PACS Management"
        subtitle="Manage Primary Agricultural Co-operative Credit Societies, legal KYC records, office bearers, bank details, compliance documents, and linked field operations."
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => void loadData()} disabled={loading}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            {canExport && (
              <>
                <Button variant="secondary" size="sm" onClick={downloadTemplate}>
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  Template
                </Button>
                <Button variant="secondary" size="sm" onClick={() => void handleExport('csv')} disabled={exporting}>
                  <Download className="w-3.5 h-3.5" />
                  CSV
                </Button>
                <Button variant="secondary" size="sm" onClick={() => void handleExport('xlsx')} disabled={exporting}>
                  <Download className="w-3.5 h-3.5" />
                  Excel
                </Button>
              </>
            )}
            {canCreate && (
              <>
                <input
                  ref={importFileRef}
                  type="file"
                  accept=".csv,.xlsx,.xls"
                  className="hidden"
                  onChange={(e) => void handleImportFile(e)}
                />
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => importFileRef.current?.click()}
                  disabled={importing}
                >
                  <Upload className="w-3.5 h-3.5" />
                  {importing ? 'Importing...' : 'Import'}
                </Button>
                <Button size="sm" onClick={openAdd}>
                  <Plus className="w-3.5 h-3.5" />
                  Add PACS
                </Button>
              </>
            )}
          </>
        }
      />

      {/* Summary KPI strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 mb-5">
        <Surface className="p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Total PACS</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-50">{counts.total}</div>
        </Surface>
        <Surface className="p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Active Societies</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">{counts.active}</div>
        </Surface>
        <Surface className="p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Inactive Societies</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-rose-700 dark:text-rose-400">{counts.inactive}</div>
        </Surface>
        <Surface className="p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">KYC Complete (PAN & GST)</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-blue-700 dark:text-blue-400">{counts.withKyc}</div>
        </Surface>
        <Surface className="p-4 col-span-2 lg:col-span-1">
          <div className="text-xs text-slate-500 dark:text-slate-400">With Documents</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-amber-700 dark:text-amber-400">{counts.withDocuments}</div>
        </Surface>
      </div>

      {/* Filters */}
      <Surface className="p-4 mb-5">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-6 gap-3">
          <div className="lg:col-span-2 relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search PACS ID, name, reg no, village, PAN, GST, mobile..."
              className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
            />
          </div>
          <select
            value={districtFilter}
            onChange={(e) => setDistrictFilter(e.target.value)}
            aria-label="Filter by District"
            className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
          >
            <option value="">All Districts</option>
            {districts.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter by Status"
            className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
          >
            <option value="">All Statuses</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            aria-label="Filter by PACS Type"
            className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
          >
            <option value="">All PACS Types</option>
            {pacsTypes.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
          <div className="flex gap-2">
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              aria-label="Filter by Category"
              className="flex-1 min-w-0 px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
            >
              <option value="">All Categories</option>
              {categories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            {activeFilterCount > 0 && (
              <Button variant="ghost" size="sm" onClick={resetFilters} title="Reset filters" aria-label="Reset filters">
                <RotateCcw className="w-3.5 h-3.5" />
              </Button>
            )}
          </div>
        </div>
      </Surface>

      {/* Error Banner */}
      {loadError && (
        <div className="mb-5 p-4 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-sm text-rose-800 dark:text-rose-200">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{loadError}</span>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void loadData()}>
            Retry
          </Button>
        </div>
      )}

      {/* List Container */}
      <Surface className="overflow-hidden">
        {loading ? (
          <SkeletonRows rows={6} cols={8} />
        ) : rows.length === 0 ? (
          <EmptyState
            title={activeFilterCount > 0 ? 'No PACS societies match your filters' : 'No PACS societies registered yet'}
            description={
              activeFilterCount > 0
                ? 'Try clearing or adjusting your search keywords, district, status, or category filters.'
                : 'Add your first Primary Agricultural Co-operative Credit Society or import a society directory via Excel/CSV.'
            }
            actionLabel={activeFilterCount > 0 ? 'Reset Filters' : canCreate ? 'Add First PACS' : undefined}
            onAction={activeFilterCount > 0 ? resetFilters : canCreate ? openAdd : undefined}
          />
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden lg:block overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs font-semibold text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-800/40">
                    <th className="px-4 py-3">PACS ID</th>
                    <th className="px-4 py-3">PACS Name</th>
                    <th className="px-4 py-3">Reg. No & Type</th>
                    <th className="px-4 py-3">Village / District</th>
                    <th className="px-4 py-3">Official Contact</th>
                    <th className="px-4 py-3">Office Bearers</th>
                    <th className="px-4 py-3 text-center">Docs</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rows.map((item) => {
                    const docsCount = Array.isArray(item.documentsJson) ? item.documentsJson.length : 0;
                    const locationParts = [item.city || item.area, item.taluk, item.district].filter(Boolean);
                    return (
                      <tr key={item.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="px-4 py-3 font-mono text-xs font-semibold text-blue-700 dark:text-blue-400 whitespace-nowrap">
                          {item.customerCode}
                        </td>
                        <td className="px-4 py-3 max-w-[260px]">
                          <button
                            onClick={() => void openProfile(item)}
                            className="font-semibold text-slate-900 dark:text-slate-100 hover:text-blue-700 dark:hover:text-blue-400 text-left cursor-pointer"
                          >
                            {item.name}
                          </button>
                          <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                            {[item.shortName, item.category].filter(Boolean).join(' · ') || '—'}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="text-xs font-medium text-slate-800 dark:text-slate-200">
                            {item.registrationNumber || '—'}
                          </div>
                          <div className="text-xs text-slate-500 truncate max-w-[180px]">
                            {item.pacsType || 'Multipurpose PACS'}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="text-xs text-slate-800 dark:text-slate-200">
                            {locationParts.length ? locationParts.slice(0, 2).join(', ') : '—'}
                          </div>
                          <div className="text-xs text-slate-500">
                            {[item.district && !locationParts.slice(0, 2).includes(item.district) ? item.district : '', item.pinCode]
                              .filter(Boolean)
                              .join(' · ') || item.state || ''}
                          </div>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <div className="text-xs font-medium tabular-nums text-slate-900 dark:text-slate-100">
                            {item.mobile || '—'}
                          </div>
                          <div className="text-xs text-slate-500 truncate max-w-[170px]">{item.email || '—'}</div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="text-xs text-slate-800 dark:text-slate-200 truncate max-w-[170px]">
                            {item.presidentName ? `Pres: ${item.presidentName}` : item.contactPersonName || '—'}
                          </div>
                          <div className="text-xs text-slate-500 truncate max-w-[170px]">
                            {item.secretaryName ? `Sec: ${item.secretaryName}` : item.ceoName ? `CEO: ${item.ceoName}` : ''}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <button
                            onClick={() => void openProfile(item, 'documents')}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer tabular-nums"
                          >
                            <FileText className="w-3.5 h-3.5" />
                            {docsCount}
                          </button>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <StatusText status={item.status} />
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-right">
                          <div className="inline-flex items-center gap-1">
                            <button
                              onClick={() => void openProfile(item)}
                              title="View PACS Profile"
                              aria-label="View PACS Profile"
                              className="p-1.5 rounded-lg text-slate-500 hover:text-blue-700 hover:bg-blue-50 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            {canEdit && (
                              <button
                                onClick={() => openEdit(item)}
                                title="Edit PACS"
                                aria-label="Edit PACS"
                                className="p-1.5 rounded-lg text-slate-500 hover:text-amber-700 hover:bg-amber-50 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                <Pencil className="w-4 h-4" />
                              </button>
                            )}
                            {canDelete && (
                              <button
                                onClick={() => setConfirmDeactivate(item)}
                                title={item.status === 'inactive' ? 'Activate PACS' : 'Deactivate PACS'}
                                aria-label={item.status === 'inactive' ? 'Activate PACS' : 'Deactivate PACS'}
                                className={`p-1.5 rounded-lg cursor-pointer ${
                                  item.status === 'inactive'
                                    ? 'text-slate-500 hover:text-emerald-700 hover:bg-emerald-50 dark:hover:bg-slate-800'
                                    : 'text-slate-500 hover:text-rose-700 hover:bg-rose-50 dark:hover:bg-slate-800'
                                }`}
                              >
                                {item.status === 'inactive' ? (
                                  <CheckCircle2 className="w-4 h-4" />
                                ) : (
                                  <Ban className="w-4 h-4" />
                                )}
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

            {/* Mobile Card Layout */}
            <div className="lg:hidden divide-y divide-slate-200 dark:divide-slate-800">
              {rows.map((item) => {
                const docsCount = Array.isArray(item.documentsJson) ? item.documentsJson.length : 0;
                return (
                  <div key={item.id} className="p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-mono text-xs font-semibold text-blue-700 dark:text-blue-400">
                          {item.customerCode}
                        </div>
                        <button
                          onClick={() => void openProfile(item)}
                          className="text-sm font-semibold text-slate-900 dark:text-slate-100 text-left hover:underline"
                        >
                          {item.name}
                        </button>
                        <div className="text-xs text-slate-500">
                          {[item.pacsType, item.category].filter(Boolean).join(' · ')}
                        </div>
                      </div>
                      <StatusText status={item.status} />
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-xs text-slate-600 dark:text-slate-300">
                      <div>
                        <span className="text-slate-400">District:</span> {item.district || '—'}
                      </div>
                      <div>
                        <span className="text-slate-400">Mobile:</span> {item.mobile || '—'}
                      </div>
                      <div>
                        <span className="text-slate-400">Reg No:</span> {item.registrationNumber || '—'}
                      </div>
                      <div>
                        <span className="text-slate-400">Documents:</span> {docsCount}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 pt-1">
                      <Button variant="secondary" size="sm" onClick={() => void openProfile(item)}>
                        <Eye className="w-3.5 h-3.5" />
                        Profile
                      </Button>
                      {canEdit && (
                        <Button variant="secondary" size="sm" onClick={() => openEdit(item)}>
                          <Pencil className="w-3.5 h-3.5" />
                          Edit
                        </Button>
                      )}
                      {canDelete && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => setConfirmDeactivate(item)}
                          className={item.status === 'inactive' ? 'text-emerald-700' : 'text-rose-600'}
                        >
                          {item.status === 'inactive' ? 'Activate' : 'Deactivate'}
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

      {/* Add / Edit PACS Modal */}
      <Modal
        open={formOpen}
        title={editing ? `Edit PACS — ${editing.customerCode}` : 'Register New PACS'}
        onClose={() => setFormOpen(false)}
        maxWidth="max-w-4xl"
      >
        <form onSubmit={(e) => void handleSave(e)} className="space-y-5">
          {/* Section tabs */}
          <div className="flex flex-wrap gap-1.5 pb-3 border-b border-slate-200 dark:border-slate-800">
            {FORM_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setFormTab(t.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                  formTab === t.id
                    ? 'bg-blue-700 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {formError && (
            <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-200 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          {formTab === 'basic' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input
                label="PACS ID (Auto-generated)"
                value={form.customerCode}
                disabled
                className="font-mono bg-slate-50 dark:bg-slate-800/60"
              />
              <Select
                label="Society Status"
                value={form.status}
                onChange={(e) => setForm((f) => ({ ...f, status: e.target.value }))}
              >
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </Select>
              <div className="sm:col-span-2">
                <Input
                  label="PACS Name *"
                  required
                  placeholder="e.g., Thanjavur Primary Agricultural Co-operative Credit Society"
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                />
              </div>
              <Input
                label="PACS Short Name"
                placeholder="e.g., Thanjavur PACS"
                value={form.shortName}
                onChange={(e) => setForm((f) => ({ ...f, shortName: e.target.value }))}
              />
              <Input
                label="PACS Registration Number"
                placeholder="e.g., TJR-PACS-1954-0082"
                value={form.registrationNumber}
                onChange={(e) => setForm((f) => ({ ...f, registrationNumber: e.target.value }))}
              />
              <Input
                label="Registration Date"
                type="date"
                value={form.registrationDate}
                onChange={(e) => setForm((f) => ({ ...f, registrationDate: e.target.value }))}
              />
              <Select
                label="PACS Type"
                value={form.pacsType}
                onChange={(e) => setForm((f) => ({ ...f, pacsType: e.target.value }))}
              >
                {pacsTypes.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </Select>
              <Select
                label="Society Category"
                value={form.category}
                onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}
              >
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
              <Select
                label="Assigned Field Officer (Optional)"
                value={form.assignedEmployeeId}
                onChange={(e) => setForm((f) => ({ ...f, assignedEmployeeId: e.target.value }))}
              >
                <option value="">Unassigned</option>
                {employees.map((emp) => (
                  <option key={emp.id} value={String(emp.id)}>
                    {emp.name} ({emp.employeeCode})
                  </option>
                ))}
              </Select>
              <div className="sm:col-span-2">
                <Textarea
                  label="Remarks"
                  rows={2}
                  placeholder="Optional internal notes about this society..."
                  value={form.remarks}
                  onChange={(e) => setForm((f) => ({ ...f, remarks: e.target.value }))}
                />
              </div>
            </div>
          )}

          {formTab === 'address' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input
                label="Door Number"
                placeholder="e.g., 14/2A"
                value={form.doorNumber}
                onChange={(e) => setForm((f) => ({ ...f, doorNumber: e.target.value }))}
              />
              <Input
                label="Street"
                placeholder="e.g., Cooperative Bank Street"
                value={form.street}
                onChange={(e) => setForm((f) => ({ ...f, street: e.target.value }))}
              />
              <Input
                label="Area / Landmark"
                placeholder="e.g., Near Bus Stand"
                value={form.area}
                onChange={(e) => setForm((f) => ({ ...f, area: e.target.value }))}
              />
              <Input
                label="Village / Town"
                placeholder="e.g., Orathanadu"
                value={form.city}
                onChange={(e) => setForm((f) => ({ ...f, city: e.target.value }))}
              />
              <Input
                label="Taluk"
                placeholder="e.g., Orathanadu Taluk"
                value={form.taluk}
                onChange={(e) => setForm((f) => ({ ...f, taluk: e.target.value }))}
              />
              <Input
                label="District"
                placeholder="e.g., Thanjavur"
                value={form.district}
                onChange={(e) => setForm((f) => ({ ...f, district: e.target.value }))}
              />
              <Input
                label="State"
                placeholder="e.g., Tamil Nadu"
                value={form.state}
                onChange={(e) => setForm((f) => ({ ...f, state: e.target.value }))}
              />
              <Input
                label="PIN Code (6 digits)"
                maxLength={6}
                placeholder="e.g., 614625"
                value={form.pinCode}
                onChange={(e) => setForm((f) => ({ ...f, pinCode: e.target.value.replace(/\D/g, '') }))}
              />
              <div className="sm:col-span-2">
                <Textarea
                  label="Full Address Override (optional — auto-assembled from fields above if blank)"
                  rows={2}
                  value={form.address}
                  onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))}
                />
              </div>
            </div>
          )}

          {formTab === 'contact' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input
                label="Official Mobile Number *"
                required
                placeholder="e.g., 9876543210"
                value={form.mobile}
                onChange={(e) => setForm((f) => ({ ...f, mobile: e.target.value }))}
              />
              <Input
                label="Alternative Mobile Number"
                placeholder="e.g., 9443012345"
                value={form.altMobile}
                onChange={(e) => setForm((f) => ({ ...f, altMobile: e.target.value }))}
              />
              <Input
                label="Official Email ID"
                type="email"
                placeholder="e.g., office@example.coop"
                value={form.email}
                onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
              />
              <Input
                label="Website"
                placeholder="e.g., https://example.coop"
                value={form.website}
                onChange={(e) => setForm((f) => ({ ...f, website: e.target.value }))}
              />
            </div>
          )}

          {formTab === 'legal' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input
                label="PAN Number (10 chars)"
                maxLength={10}
                placeholder="AAACP1234F"
                className="font-mono uppercase"
                value={form.panNumber}
                onChange={(e) => setForm((f) => ({ ...f, panNumber: e.target.value.toUpperCase() }))}
              />
              <Input
                label="GST Number (15 chars GSTIN)"
                maxLength={15}
                placeholder="33AAACP1234F1Z5"
                className="font-mono uppercase"
                value={form.gstNumber}
                onChange={(e) => setForm((f) => ({ ...f, gstNumber: e.target.value.toUpperCase() }))}
              />
              <Input
                label="TAN Number (Optional, 10 chars)"
                maxLength={10}
                placeholder="CHEN12345A"
                className="font-mono uppercase"
                value={form.tanNumber}
                onChange={(e) => setForm((f) => ({ ...f, tanNumber: e.target.value.toUpperCase() }))}
              />
              <Input
                label="Cooperative Registration Certificate Number"
                placeholder="e.g., COOP-CERT-2024-091"
                value={form.coopCertNumber}
                onChange={(e) => setForm((f) => ({ ...f, coopCertNumber: e.target.value }))}
              />
              <div className="sm:col-span-2">
                <Textarea
                  label="License Details (Optional)"
                  rows={2}
                  placeholder="Fertilizer / PDS / Seed license details if applicable..."
                  value={form.licenseDetails}
                  onChange={(e) => setForm((f) => ({ ...f, licenseDetails: e.target.value }))}
                />
              </div>
            </div>
          )}

          {formTab === 'management' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input
                label="President Name"
                placeholder="Full name"
                value={form.presidentName}
                onChange={(e) => setForm((f) => ({ ...f, presidentName: e.target.value }))}
              />
              <Input
                label="Secretary Name"
                placeholder="Full name"
                value={form.secretaryName}
                onChange={(e) => setForm((f) => ({ ...f, secretaryName: e.target.value }))}
              />
              <Input
                label="Chief Executive Officer (CEO) Name"
                placeholder="Full name"
                value={form.ceoName}
                onChange={(e) => setForm((f) => ({ ...f, ceoName: e.target.value }))}
              />
              <Input
                label="Contact Person Name"
                placeholder="Primary liaison name"
                value={form.contactPersonName}
                onChange={(e) => setForm((f) => ({ ...f, contactPersonName: e.target.value }))}
              />
              <Input
                label="Contact Person Mobile Number"
                placeholder="e.g., 9876543210"
                value={form.contactPersonMobile}
                onChange={(e) => setForm((f) => ({ ...f, contactPersonMobile: e.target.value }))}
              />
            </div>
          )}

          {formTab === 'bank' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input
                label="Bank Name"
                placeholder="e.g., District Central Co-operative Bank"
                value={form.bankName}
                onChange={(e) => setForm((f) => ({ ...f, bankName: e.target.value }))}
              />
              <Input
                label="Branch Name"
                placeholder="e.g., Main Branch"
                value={form.branchName}
                onChange={(e) => setForm((f) => ({ ...f, branchName: e.target.value }))}
              />
              <div className="sm:col-span-2">
                <Input
                  label="Account Holder Name"
                  placeholder="Official society account name"
                  value={form.accountHolderName}
                  onChange={(e) => setForm((f) => ({ ...f, accountHolderName: e.target.value }))}
                />
              </div>
              <Input
                label="Account Number (6–22 digits)"
                className="font-mono"
                placeholder="e.g., 123456789012"
                value={form.accountNumber}
                onChange={(e) => setForm((f) => ({ ...f, accountNumber: e.target.value.replace(/\D/g, '') }))}
              />
              <Input
                label="IFSC Code (11 chars)"
                maxLength={11}
                placeholder="e.g., SBIN0001234"
                className="font-mono uppercase"
                value={form.ifscCode}
                onChange={(e) => setForm((f) => ({ ...f, ifscCode: e.target.value.toUpperCase() }))}
              />
            </div>
          )}

          {/* Modal Footer */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-200 dark:border-slate-800">
            <div className="flex gap-2">
              {currentTabIndex > 0 && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setFormTab(FORM_TABS[currentTabIndex - 1].id)}
                >
                  Previous
                </Button>
              )}
              {currentTabIndex < FORM_TABS.length - 1 && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setFormTab(FORM_TABS[currentTabIndex + 1].id)}
                >
                  Next Section
                </Button>
              )}
            </div>
            <div className="flex gap-2">
              <Button type="button" variant="secondary" onClick={() => setFormOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? 'Saving...' : editing ? 'Save PACS Changes' : 'Create PACS'}
              </Button>
            </div>
          </div>
        </form>
      </Modal>

      {/* PACS Full Profile Modal */}
      <Modal
        open={Boolean(viewing)}
        title={viewing ? `${viewing.name} (${viewing.customerCode})` : 'PACS Profile'}
        onClose={() => setViewing(null)}
        maxWidth="max-w-5xl"
      >
        {viewing && (() => {
          const docs = Array.isArray(viewing.documentsJson) ? viewing.documentsJson : [];
          const tabs: Array<{ id: ProfileTabId; label: string; count?: number }> = [
            { id: 'overview', label: 'Details (All Sections)' },
            { id: 'documents', label: 'Documents', count: docs.length },
            { id: 'employees', label: 'Employees', count: history?.employees.length ?? 0 },
            { id: 'calls', label: 'Calls', count: history?.calls.length ?? 0 },
            { id: 'visits', label: 'Visits', count: history?.visits.length ?? 0 },
            { id: 'followups', label: 'Follow-ups', count: history?.followups.length ?? 0 },
            { id: 'attendance', label: 'Attendance', count: history?.attendance.length ?? 0 },
          ];
          return (
            <div className="space-y-5">
              {/* Top Profile Summary */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-blue-700 dark:text-blue-400">
                      {viewing.customerCode}
                    </span>
                    <StatusText status={viewing.status} />
                  </div>
                  <div className="text-base font-bold text-slate-900 dark:text-slate-100">{viewing.name}</div>
                  <div className="text-xs text-slate-500">
                    {[viewing.pacsType, viewing.category, viewing.registrationNumber ? `Reg: ${viewing.registrationNumber}` : '']
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2 shrink-0">
                  {canEdit && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        const target = viewing;
                        setViewing(null);
                        openEdit(target);
                      }}
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      Edit
                    </Button>
                  )}
                  {canDelete && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setConfirmDeactivate(viewing)}
                    >
                      {viewing.status === 'inactive' ? 'Activate' : 'Deactivate'}
                    </Button>
                  )}
                </div>
              </div>

              {/* Profile Sub-tabs */}
              <div className="flex flex-wrap gap-1.5 pb-2 border-b border-slate-200 dark:border-slate-800">
                {tabs.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setProfileTab(t.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                      profileTab === t.id
                        ? 'bg-blue-700 text-white'
                        : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                    }`}
                  >
                    {t.label}
                    {t.count !== undefined ? ` (${t.count})` : ''}
                  </button>
                ))}
              </div>

              {/* Tab 1: Overview (All 6 detail sections) */}
              {profileTab === 'overview' && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <Surface className="p-4">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500 mb-2">
                      <Building2 className="w-4 h-4 text-blue-600" /> Basic Details
                    </div>
                    <DetailRow label="PACS ID" value={viewing.customerCode} mono />
                    <DetailRow label="PACS Name" value={viewing.name} />
                    <DetailRow label="Short Name" value={viewing.shortName} />
                    <DetailRow label="Registration Number" value={viewing.registrationNumber} mono />
                    <DetailRow label="Registration Date" value={viewing.registrationDate} />
                    <DetailRow label="PACS Type" value={viewing.pacsType} />
                    <DetailRow label="Society Category" value={viewing.category} />
                    <DetailRow
                      label="Assigned Field Officer"
                      value={viewing.assignedEmployeeId ? employeeNameById.get(viewing.assignedEmployeeId) ?? `EMP #${viewing.assignedEmployeeId}` : ''}
                    />
                  </Surface>

                  <Surface className="p-4">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500 mb-2">
                      <MapPin className="w-4 h-4 text-emerald-600" /> Address Details
                    </div>
                    <DetailRow label="Door Number" value={viewing.doorNumber} />
                    <DetailRow label="Street" value={viewing.street} />
                    <DetailRow label="Area / Landmark" value={viewing.area} />
                    <DetailRow label="Village / Town" value={viewing.city} />
                    <DetailRow label="Taluk" value={viewing.taluk} />
                    <DetailRow label="District" value={viewing.district} />
                    <DetailRow label="State" value={viewing.state} />
                    <DetailRow label="PIN Code" value={viewing.pinCode} mono />
                  </Surface>

                  <Surface className="p-4">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500 mb-2">
                      <PhoneCall className="w-4 h-4 text-amber-600" /> Contact Details
                    </div>
                    <DetailRow label="Official Mobile" value={viewing.mobile} mono />
                    <DetailRow label="Alternative Mobile" value={viewing.altMobile} mono />
                    <DetailRow label="Official Email" value={viewing.email} />
                    <DetailRow label="Website" value={viewing.website} />
                    <DetailRow label="Remarks" value={viewing.remarks} />
                  </Surface>

                  <Surface className="p-4">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500 mb-2">
                      <ShieldCheck className="w-4 h-4 text-indigo-600" /> Legal & Tax Details
                    </div>
                    <DetailRow label="PAN Number" value={viewing.panNumber} mono />
                    <DetailRow label="GST Number" value={viewing.gstNumber} mono />
                    <DetailRow label="TAN Number" value={viewing.tanNumber} mono />
                    <DetailRow label="Co-op Reg. Certificate No." value={viewing.coopCertNumber} mono />
                    <DetailRow label="License Details" value={viewing.licenseDetails} />
                  </Surface>

                  <Surface className="p-4">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500 mb-2">
                      <UserCheck className="w-4 h-4 text-cyan-600" /> Management Details
                    </div>
                    <DetailRow label="President Name" value={viewing.presidentName} />
                    <DetailRow label="Secretary Name" value={viewing.secretaryName} />
                    <DetailRow label="CEO Name" value={viewing.ceoName} />
                    <DetailRow label="Contact Person" value={viewing.contactPersonName} />
                    <DetailRow label="Contact Person Mobile" value={viewing.contactPersonMobile} mono />
                  </Surface>

                  <Surface className="p-4">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500 mb-2">
                      <Landmark className="w-4 h-4 text-rose-600" /> Bank Details
                    </div>
                    <DetailRow label="Bank Name" value={viewing.bankName} />
                    <DetailRow label="Branch Name" value={viewing.branchName} />
                    <DetailRow label="Account Holder Name" value={viewing.accountHolderName} />
                    <DetailRow label="Account Number" value={viewing.accountNumber} mono />
                    <DetailRow label="IFSC Code" value={viewing.ifscCode} mono />
                  </Surface>
                </div>
              )}

              {/* Tab 2: Documents Manager */}
              {profileTab === 'documents' && (
                <div className="space-y-4">
                  {canEdit && (
                    <Surface className="p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-sm font-semibold">Upload PACS Document</div>
                        <div className="flex gap-1.5 text-xs">
                          <button
                            type="button"
                            onClick={() => setDocMode('file')}
                            className={`px-2.5 py-1 rounded-md cursor-pointer ${
                              docMode === 'file' ? 'bg-blue-700 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            Upload File (PDF/Image)
                          </button>
                          <button
                            type="button"
                            onClick={() => setDocMode('link')}
                            className={`px-2.5 py-1 rounded-md cursor-pointer ${
                              docMode === 'link' ? 'bg-blue-700 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            Add HTTPS Link
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <Select
                          label="Document Category"
                          value={docCategory}
                          onChange={(e) => setDocCategory(e.target.value)}
                        >
                          {DOCUMENT_CATEGORIES.map((cat) => (
                            <option key={cat} value={cat}>
                              {cat}
                            </option>
                          ))}
                        </Select>
                        <Input
                          label="Document Title (optional for file)"
                          placeholder="e.g., Audit Report FY 2024-25"
                          value={docName}
                          onChange={(e) => setDocName(e.target.value)}
                        />
                        {docMode === 'file' ? (
                          <div className="flex items-end">
                            <input
                              ref={docFileRef}
                              type="file"
                              accept=".pdf,.jpg,.jpeg,.png,.webp"
                              className="hidden"
                              onChange={(e) => void handleDocFileChange(e)}
                            />
                            <Button
                              type="button"
                              className="w-full"
                              disabled={docUploading}
                              onClick={() => docFileRef.current?.click()}
                            >
                              <Upload className="w-4 h-4" />
                              {docUploading ? 'Uploading...' : 'Select File (max 3 MB)'}
                            </Button>
                          </div>
                        ) : (
                          <form onSubmit={(e) => void handleDocLinkUpload(e)} className="flex items-end gap-2">
                            <div className="flex-1 min-w-0">
                              <Input
                                label="HTTPS Document URL"
                                placeholder="https://..."
                                value={docUrl}
                                onChange={(e) => setDocUrl(e.target.value)}
                              />
                            </div>
                            <Button type="submit" disabled={docUploading}>
                              <LinkIcon className="w-4 h-4" />
                              Save
                            </Button>
                          </form>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500">
                        Supported files: PDF, JPG, PNG, WebP (up to 3 MB each, max 25 documents per PACS). Executable files and SVG/HTML are blocked.
                      </p>
                    </Surface>
                  )}

                  {docs.length === 0 ? (
                    <EmptyState
                      title="No documents uploaded yet"
                      description="Upload Registration Certificates, PAN Cards, GST Certificates, Audit Reports, or other compliance records for this PACS."
                    />
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {docs.map((doc) => {
                        const validHref = safeHref(doc.url);
                        const isPdf = doc.mimeType === 'application/pdf' || doc.url.startsWith('data:application/pdf');
                        const isImg = doc.mimeType.startsWith('image/') || doc.url.startsWith('data:image/');
                        return (
                          <Surface key={doc.id} className="p-4 flex items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="text-[11px] font-semibold text-blue-700 dark:text-blue-400">
                                {doc.category}
                              </div>
                              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                                {doc.name}
                              </div>
                              <div className="mt-1 text-xs text-slate-500">
                                {formatBytes(doc.sizeBytes)} · {new Date(doc.uploadedAt).toLocaleDateString()}
                                {doc.uploadedBy ? ` · ${doc.uploadedBy}` : ''}
                              </div>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              {validHref && (isImg || isPdf) && (
                                <button
                                  type="button"
                                  onClick={() => setPreviewDoc(doc)}
                                  title="Preview Document"
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-blue-700 hover:bg-blue-50 dark:hover:bg-slate-800 cursor-pointer"
                                >
                                  <Eye className="w-4 h-4" />
                                </button>
                              )}
                              {validHref && (
                                <a
                                  href={validHref}
                                  download={validHref.startsWith('data:') ? doc.name : undefined}
                                  target={validHref.startsWith('https://') ? '_blank' : undefined}
                                  rel="noopener noreferrer"
                                  title={validHref.startsWith('https://') ? 'Open external link' : 'Download file'}
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-emerald-700 hover:bg-emerald-50 dark:hover:bg-slate-800"
                                >
                                  {validHref.startsWith('https://') ? (
                                    <ExternalLink className="w-4 h-4" />
                                  ) : (
                                    <Download className="w-4 h-4" />
                                  )}
                                </a>
                              )}
                              {canEdit && (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteDoc(doc)}
                                  title="Delete Document"
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-rose-700 hover:bg-rose-50 dark:hover:bg-slate-800 cursor-pointer"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              )}
                            </div>
                          </Surface>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Linked Records Tabs */}
              {profileTab !== 'overview' && profileTab !== 'documents' && historyLoading && (
                <SkeletonRows rows={4} cols={5} />
              )}

              {profileTab === 'employees' && !historyLoading && (
                (history?.employees.length ?? 0) === 0 ? (
                  <EmptyState
                    title="No employees assigned to this PACS"
                    description="Link employees to this PACS from the Employees module to track field coverage here."
                  />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs font-semibold text-slate-500">
                          <th className="py-2 pr-3">Employee ID</th>
                          <th className="py-2 pr-3">Name</th>
                          <th className="py-2 pr-3">Designation</th>
                          <th className="py-2 pr-3">Mobile</th>
                          <th className="py-2">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {history?.employees.map((emp) => (
                          <tr key={emp.id}>
                            <td className="py-2.5 pr-3 font-mono text-xs">{emp.employeeCode}</td>
                            <td className="py-2.5 pr-3 font-medium">{emp.name}</td>
                            <td className="py-2.5 pr-3 text-slate-500">{emp.designation || emp.department || '—'}</td>
                            <td className="py-2.5 pr-3 tabular-nums">{emp.mobile}</td>
                            <td className="py-2.5"><StatusText status={emp.status} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              )}

              {profileTab === 'calls' && !historyLoading && (
                (history?.calls.length ?? 0) === 0 ? (
                  <EmptyState
                    title="No call history"
                    description="Calls logged for this PACS society will appear here automatically."
                  />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs font-semibold text-slate-500">
                          <th className="py-2 pr-3">Date & Time</th>
                          <th className="py-2 pr-3">Type</th>
                          <th className="py-2 pr-3">Purpose</th>
                          <th className="py-2 pr-3">Employee</th>
                          <th className="py-2">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {history?.calls.map((c) => (
                          <tr key={c.id}>
                            <td className="py-2.5 pr-3 text-xs tabular-nums whitespace-nowrap">
                              {c.callDate} {c.callTime}
                            </td>
                            <td className="py-2.5 pr-3 text-xs">{c.callType}</td>
                            <td className="py-2.5 pr-3">{c.callPurpose || c.description || '—'}</td>
                            <td className="py-2.5 pr-3 text-xs text-slate-500">
                              {c.employeeName || (c.employeeId ? employeeNameById.get(c.employeeId) : '—')}
                            </td>
                            <td className="py-2.5"><StatusText status={c.status} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              )}

              {profileTab === 'visits' && !historyLoading && (
                (history?.visits.length ?? 0) === 0 ? (
                  <EmptyState
                    title="No visit history"
                    description="Field visits recorded for this PACS society will appear here automatically."
                  />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs font-semibold text-slate-500">
                          <th className="py-2 pr-3">Date & Time</th>
                          <th className="py-2 pr-3">Purpose</th>
                          <th className="py-2 pr-3">Employee</th>
                          <th className="py-2 pr-3">GPS</th>
                          <th className="py-2">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {history?.visits.map((v) => (
                          <tr key={v.id}>
                            <td className="py-2.5 pr-3 text-xs tabular-nums whitespace-nowrap">
                              {v.visitDate} {v.visitTime}
                            </td>
                            <td className="py-2.5 pr-3">{v.purpose || v.description || '—'}</td>
                            <td className="py-2.5 pr-3 text-xs text-slate-500">
                              {v.employeeName || (v.employeeId ? employeeNameById.get(v.employeeId) : '—')}
                            </td>
                            <td className="py-2.5 pr-3 font-mono text-xs text-slate-500">
                              {v.latitude != null && v.longitude != null
                                ? `${Number(v.latitude).toFixed(4)}, ${Number(v.longitude).toFixed(4)}`
                                : '—'}
                            </td>
                            <td className="py-2.5"><StatusText status={v.status} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              )}

              {profileTab === 'followups' && !historyLoading && (
                (history?.followups.length ?? 0) === 0 ? (
                  <EmptyState
                    title="No follow-ups scheduled"
                    description="Follow-up reminders connected to this PACS society will appear here."
                  />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs font-semibold text-slate-500">
                          <th className="py-2 pr-3">Due Date & Time</th>
                          <th className="py-2 pr-3">Priority</th>
                          <th className="py-2 pr-3">Notes</th>
                          <th className="py-2 pr-3">Employee</th>
                          <th className="py-2">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {history?.followups.map((fu) => (
                          <tr key={fu.id}>
                            <td className="py-2.5 pr-3 text-xs tabular-nums whitespace-nowrap">
                              {fu.followupDate} {fu.followupTime}
                            </td>
                            <td className="py-2.5 pr-3 text-xs capitalize">{fu.priority}</td>
                            <td className="py-2.5 pr-3">{fu.notes || '—'}</td>
                            <td className="py-2.5 pr-3 text-xs text-slate-500">
                              {fu.employeeName || (fu.employeeId ? employeeNameById.get(fu.employeeId) : '—')}
                            </td>
                            <td className="py-2.5"><StatusText status={fu.status} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              )}

              {profileTab === 'attendance' && !historyLoading && (
                (history?.attendance.length ?? 0) === 0 ? (
                  <EmptyState
                    title="No attendance check-ins at this PACS"
                    description="When employees check in at this PACS location, their attendance logs will appear here."
                  />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs font-semibold text-slate-500">
                          <th className="py-2 pr-3">Date</th>
                          <th className="py-2 pr-3">Employee</th>
                          <th className="py-2 pr-3">Check-in</th>
                          <th className="py-2 pr-3">Check-out</th>
                          <th className="py-2 pr-3">Hours</th>
                          <th className="py-2">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {history?.attendance.map((a) => (
                          <tr key={a.id}>
                            <td className="py-2.5 pr-3 text-xs tabular-nums">{a.attendanceDate}</td>
                            <td className="py-2.5 pr-3 text-xs font-medium">
                              {a.employeeName || (a.employeeId ? employeeNameById.get(a.employeeId) : `EMP #${a.employeeId}`)}
                            </td>
                            <td className="py-2.5 pr-3 text-xs tabular-nums">{a.checkInTime || '—'}</td>
                            <td className="py-2.5 pr-3 text-xs tabular-nums">{a.checkOutTime || '—'}</td>
                            <td className="py-2.5 pr-3 text-xs tabular-nums">{a.workingHours ?? 0}h</td>
                            <td className="py-2.5"><StatusText status={a.status} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              )}
            </div>
          );
        })()}
      </Modal>

      {/* Document Inline Preview Modal */}
      <Modal
        open={Boolean(previewDoc)}
        title={previewDoc ? `${previewDoc.name} (${previewDoc.category})` : 'Document Preview'}
        onClose={() => setPreviewDoc(null)}
        maxWidth="max-w-4xl"
      >
        {previewDoc && (() => {
          const validHref = safeHref(previewDoc.url);
          if (!validHref) {
            return <div className="text-sm text-rose-600">Preview blocked: unsupported document URL format.</div>;
          }
          const isPdf = previewDoc.mimeType === 'application/pdf' || validHref.startsWith('data:application/pdf');
          if (isPdf) {
            return (
              <div className="space-y-3">
                <iframe
                  title={previewDoc.name}
                  src={validHref}
                  className="w-full h-[65vh] rounded-lg border border-slate-200 dark:border-slate-700"
                />
                <div className="flex justify-end">
                  <a
                    href={validHref}
                    download={previewDoc.name}
                    className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-blue-700 text-white hover:bg-blue-800"
                  >
                    <Download className="w-4 h-4" />
                    Download PDF
                  </a>
                </div>
              </div>
            );
          }
          return (
            <div className="space-y-3 text-center">
              <img
                src={validHref}
                alt={previewDoc.name}
                className="max-h-[65vh] mx-auto rounded-lg border border-slate-200 dark:border-slate-700 object-contain"
              />
              <div className="flex justify-end">
                <a
                  href={validHref}
                  download={previewDoc.name}
                  className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-blue-700 text-white hover:bg-blue-800"
                >
                  <Download className="w-4 h-4" />
                  Download Image
                </a>
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* Deactivate / Activate Confirmation */}
      <ConfirmDialog
        open={Boolean(confirmDeactivate)}
        title={confirmDeactivate?.status === 'inactive' ? 'Activate PACS Society' : 'Deactivate PACS Society'}
        message={
          confirmDeactivate?.status === 'inactive'
            ? `Reactivate "${confirmDeactivate?.name}" (${confirmDeactivate?.customerCode})?`
            : `Deactivate "${confirmDeactivate?.name}" (${confirmDeactivate?.customerCode})? All linked employees, calls, visits, follow-ups, attendance logs, and documents will be preserved.`
        }
        confirmLabel={confirmDeactivate?.status === 'inactive' ? 'Activate' : 'Deactivate'}
        danger={confirmDeactivate?.status !== 'inactive'}
        onCancel={() => setConfirmDeactivate(null)}
        onConfirm={() => confirmDeactivate && void handleToggleStatus(confirmDeactivate)}
      />

      {/* Delete Document Confirmation */}
      <ConfirmDialog
        open={Boolean(confirmDeleteDoc)}
        title="Delete Document"
        message={`Remove "${confirmDeleteDoc?.name}" from this PACS record?`}
        confirmLabel="Delete"
        danger
        onCancel={() => setConfirmDeleteDoc(null)}
        onConfirm={() => confirmDeleteDoc && void handleDeleteDoc(confirmDeleteDoc)}
      />
    </div>
  );
}

export { CustomersView as PacsView };
