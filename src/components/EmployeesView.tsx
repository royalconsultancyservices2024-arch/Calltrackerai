import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus,
  Search,
  Eye,
  EyeOff,
  Pencil,
  UserX,
  UserCheck,
  FileText,
  RefreshCw,
  AlertTriangle,
  RotateCcw,
  ArrowRightLeft,
  Building2,
  Download,
  ShieldCheck,
  LayoutList,
  Layers,
  History,
} from 'lucide-react';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  ApiError,
  apiRequest,
  downloadAuthenticatedFile,
  formatCurrency,
  todayIsoDate,
} from '../lib/api.ts';
import type {
  AuthUser,
  Customer,
  Employee,
  SessionRecord,
  AuditLogRecord,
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

interface PacsGroup {
  key: string;
  pacsId: number | null;
  pacsCode: string;
  pacsName: string;
  pacsDistrict: string;
  total: number;
  active: number;
  inactive: number;
  employees: Employee[];
}

interface PacsSummary {
  id: number;
  customerCode: string;
  name: string;
  district?: string | null;
  registrationNumber?: string | null;
}

interface EmployeesResponse {
  employees: Employee[];
  total: number;
  counts?: {
    total: number;
    active: number;
    inactive: number;
    assigned?: number;
    unassigned?: number;
    pacsCount?: number;
  };
  departments?: string[];
  designations?: string[];
  pacsList?: PacsSummary[];
  pacsGroups?: PacsGroup[];
  nextCodeNumber?: number;
}

export function EmployeesView({
  user,
  onNotify,
}: {
  user: AuthUser;
  onNotify: (type: 'success' | 'error' | 'info', msg: string) => void;
}) {
  const [rows, setRows] = useState<Employee[]>([]);
  const [pacsGroups, setPacsGroups] = useState<PacsGroup[]>([]);
  const [pacsList, setPacsList] = useState<PacsSummary[]>([]);
  const [counts, setCounts] = useState({
    total: 0,
    active: 0,
    inactive: 0,
    assigned: 0,
    unassigned: 0,
    pacsCount: 0,
  });
  const [departments, setDepartments] = useState<string[]>([]);
  const [designations, setDesignations] = useState<string[]>([]);
  const [nextCodeNum, setNextCodeNum] = useState(1);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [viewMode, setViewMode] = useState<'table' | 'pacs'>('table');

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [pacsFilter, setPacsFilter] = useState('');
  const [designationFilter, setDesignationFilter] = useState('');
  const [deptFilter, setDeptFilter] = useState('');

  const [formOpen, setFormOpen] = useState(false);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<Employee | null>(null);

  const [transferTarget, setTransferTarget] = useState<Employee | null>(null);
  const [transferPacsId, setTransferPacsId] = useState('');
  const [transferReason, setTransferReason] = useState('');
  const [transferSaving, setTransferSaving] = useState(false);
  const [transferError, setTransferError] = useState('');

  const [viewing, setViewing] = useState<Employee | null>(null);
  const [kycRevealed, setKycRevealed] = useState(false);
  const [kycLoading, setKycLoading] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyData, setHistoryData] = useState<{
    sessions: SessionRecord[];
    activity: AuditLogRecord[];
  } | null>(null);
  const [confirmDeactivate, setConfirmDeactivate] = useState<Employee | null>(null);

  const [docName, setDocName] = useState('');
  const [docType, setDocType] = useState('ID Proof');
  const [docUrl, setDocUrl] = useState('');

  const reqSeqRef = useRef(0);

  const [form, setForm] = useState({
    employeeCode: '',
    name: '',
    fatherName: '',
    dateOfBirth: '',
    gender: '',
    mobile: '',
    altMobile: '',
    email: '',
    address: '',
    aadhaarNumber: '',
    panNumber: '',
    dateOfJoining: todayIsoDate(),
    department: 'Field Sales',
    designation: 'Executive',
    password: '',
    profilePhoto: '',
    status: 'active',
    emergencyContact: '',
    basicSalary: '0',
    defaultAllowances: '0',
    pacsId: '',
    transferReason: '',
  });

  const isScopedEmployee = user?.userType === 'employee' && user?.roleSlug === 'employee';
  const canCreate = user?.roleSlug === 'super_admin' || Boolean(user?.permissions?.['employees']?.canCreate);
  const canEdit = user?.roleSlug === 'super_admin' || Boolean(user?.permissions?.['employees']?.canEdit);
  const canDelete = user?.roleSlug === 'super_admin' || Boolean(user?.permissions?.['employees']?.canDelete);
  const canExport = user?.roleSlug === 'super_admin' || Boolean(user?.permissions?.['employees']?.canExport);
  const isAdminKyc = ['super_admin', 'admin'].includes(user?.roleSlug ?? '');

  function buildFilterQuery(overrides?: {
    search?: string;
    status?: string;
    pacsId?: string;
    designation?: string;
    department?: string;
  }) {
    const qs = new URLSearchParams();
    const s = overrides?.search !== undefined ? overrides.search : search;
    const st = overrides?.status !== undefined ? overrides.status : statusFilter;
    const pc = overrides?.pacsId !== undefined ? overrides.pacsId : pacsFilter;
    const dg = overrides?.designation !== undefined ? overrides.designation : designationFilter;
    const dp = overrides?.department !== undefined ? overrides.department : deptFilter;
    if (s.trim()) qs.set('search', s.trim());
    if (st) qs.set('status', st);
    if (pc) qs.set('pacsId', pc);
    if (dg) qs.set('designation', dg);
    if (dp) qs.set('department', dp);
    return qs;
  }

  async function loadEmployees(overrides?: {
    search?: string;
    status?: string;
    pacsId?: string;
    designation?: string;
    department?: string;
  }) {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setLoadError('');
    try {
      const qs = buildFilterQuery(overrides);
      const query = qs.toString();
      const [res, pacsRes] = await Promise.all([
        apiRequest<EmployeesResponse>(`/api/employees${query ? `?${query}` : ''}`),
        apiRequest<{ pacs?: Customer[]; customers?: Customer[] }>('/api/pacs').catch(() => ({
          pacs: [],
          customers: [],
        })),
      ]);
      if (seq !== reqSeqRef.current) return;

      const list = Array.isArray(res?.employees) ? res.employees : [];
      setRows(list);
      setPacsGroups(Array.isArray(res?.pacsGroups) ? res.pacsGroups : []);
      if (Array.isArray(res?.pacsList) && res.pacsList.length > 0) {
        setPacsList(res.pacsList);
      } else {
        const fallback = Array.isArray(pacsRes?.pacs)
          ? pacsRes.pacs
          : Array.isArray(pacsRes?.customers)
            ? pacsRes.customers
            : [];
        setPacsList(
          fallback.map((p) => ({
            id: p.id,
            customerCode: p.customerCode,
            name: p.name,
            district: p.district,
            registrationNumber: p.registrationNumber,
          })),
        );
      }

      if (res?.counts) {
        setCounts({
          total: res.counts.total ?? list.length,
          active: res.counts.active ?? 0,
          inactive: res.counts.inactive ?? 0,
          assigned: res.counts.assigned ?? list.filter((e) => Boolean(e.pacsId)).length,
          unassigned: res.counts.unassigned ?? list.filter((e) => !e.pacsId).length,
          pacsCount: res.counts.pacsCount ?? 0,
        });
      }
      if (Array.isArray(res?.departments)) setDepartments(res.departments);
      if (Array.isArray(res?.designations)) setDesignations(res.designations);
      if (typeof res?.nextCodeNumber === 'number') setNextCodeNum(res.nextCodeNumber);
    } catch (err: unknown) {
      if (seq !== reqSeqRef.current) return;
      const msg =
        err instanceof ApiError && err.status === 401
          ? 'Your session has expired. Please sign out and sign in again to view the employee list.'
          : err instanceof Error
            ? err.message
            : 'Failed to load employees from the database.';
      setLoadError(msg);
      onNotify('error', msg);
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    if (!search.trim()) {
      void loadEmployees();
      return;
    }
    const timer = window.setTimeout(() => {
      void loadEmployees();
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search, statusFilter, pacsFilter, designationFilter, deptFilter]);

  function resetFilters() {
    setSearch('');
    setStatusFilter('');
    setPacsFilter('');
    setDesignationFilter('');
    setDeptFilter('');
  }

  const selectedFormPacs = useMemo(() => {
    if (!form.pacsId) return null;
    return pacsList.find((p) => String(p.id) === form.pacsId) ?? null;
  }, [form.pacsId, pacsList]);

  const selectedTransferPacs = useMemo(() => {
    if (!transferPacsId) return null;
    return pacsList.find((p) => String(p.id) === transferPacsId) ?? null;
  }, [transferPacsId, pacsList]);

  function openAdd() {
    setEditing(null);
    setFormError('');
    setForm({
      employeeCode: `EMP${String(nextCodeNum).padStart(3, '0')}`,
      name: '',
      fatherName: '',
      dateOfBirth: '',
      gender: '',
      mobile: '',
      altMobile: '',
      email: '',
      address: '',
      aadhaarNumber: '',
      panNumber: '',
      dateOfJoining: todayIsoDate(),
      department: 'Field Sales',
      designation: 'Executive',
      password: '',
      profilePhoto: '',
      status: 'active',
      emergencyContact: '',
      basicSalary: '18000',
      defaultAllowances: '2000',
      pacsId: pacsFilter && pacsFilter !== 'unassigned' ? pacsFilter : '',
      transferReason: '',
    });
    setFormOpen(true);
  }

  function openEdit(emp: Employee) {
    setEditing(emp);
    setFormError('');
    setForm({
      employeeCode: emp.employeeCode,
      name: emp.name,
      fatherName: emp.fatherName || '',
      dateOfBirth: emp.dateOfBirth || '',
      gender: emp.gender || '',
      mobile: emp.mobile,
      altMobile: emp.altMobile || '',
      email: emp.email,
      address: emp.address || '',
      aadhaarNumber: '',
      panNumber: '',
      dateOfJoining: emp.dateOfJoining || '',
      department: emp.department || 'Field Sales',
      designation: emp.designation || 'Executive',
      password: '',
      profilePhoto: emp.profilePhoto || '',
      status: emp.status,
      emergencyContact: emp.emergencyContact || '',
      basicSalary: String(emp.basicSalary || 0),
      defaultAllowances: String(emp.defaultAllowances || 0),
      pacsId: emp.pacsId ? String(emp.pacsId) : '',
      transferReason: '',
    });
    setFormOpen(true);
  }

  function openTransfer(emp: Employee) {
    setTransferTarget(emp);
    setTransferPacsId(emp.pacsId ? String(emp.pacsId) : '');
    setTransferReason('');
    setTransferError('');
  }

  async function openView(emp: Employee) {
    setViewing(emp);
    setKycRevealed(false);
    setHistoryData(null);
    setHistoryLoading(true);
    try {
      const detailPromise = apiRequest<{ employee: Employee }>(`/api/employees/${emp.id}`).catch(() => ({
        employee: emp,
      }));
      const histPromise = !isScopedEmployee
        ? apiRequest<{ sessions: SessionRecord[]; activity: AuditLogRecord[] }>(
            `/api/auth/login-history/${emp.id}`,
          ).catch(() => ({ sessions: [], activity: [] }))
        : Promise.resolve({ sessions: [], activity: [] });
      const [detailRes, histRes] = await Promise.all([detailPromise, histPromise]);
      setViewing(detailRes.employee);
      setHistoryData(histRes);
    } finally {
      setHistoryLoading(false);
    }
  }

  async function toggleRevealKyc() {
    if (!viewing) return;
    if (kycRevealed) {
      setKycRevealed(false);
      setViewing({
        ...viewing,
        aadhaarNumber: undefined,
        panNumber: undefined,
      });
      return;
    }
    setKycLoading(true);
    try {
      const res = await apiRequest<{ employee: Employee; kycRevealed: boolean }>(
        `/api/employees/${viewing.id}?revealKyc=1`,
      );
      setViewing(res.employee);
      setKycRevealed(Boolean(res.kycRevealed));
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Unable to reveal protected IDs.');
    } finally {
      setKycLoading(false);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setFormError('');
    const aadhaarDigits = form.aadhaarNumber.replace(/[\s-]/g, '');
    if (aadhaarDigits && !/^\d{12}$/.test(aadhaarDigits)) {
      setFormError('Aadhaar Number must be exactly 12 digits.');
      return;
    }
    const panClean = form.panNumber.trim().toUpperCase();
    if (panClean && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(panClean)) {
      setFormError('PAN Number must follow format ABCDE1234F.');
      return;
    }

    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        employeeCode: form.employeeCode.trim(),
        name: form.name.trim(),
        fatherName: form.fatherName.trim(),
        dateOfBirth: form.dateOfBirth,
        gender: form.gender,
        mobile: form.mobile.trim(),
        altMobile: form.altMobile.trim(),
        email: form.email.trim(),
        address: form.address.trim(),
        dateOfJoining: form.dateOfJoining,
        department: form.department.trim() || 'Field Sales',
        designation: form.designation.trim() || 'Executive',
        profilePhoto: form.profilePhoto.trim(),
        status: form.status,
        emergencyContact: form.emergencyContact.trim(),
        basicSalary: Number(form.basicSalary || 0),
        defaultAllowances: Number(form.defaultAllowances || 0),
        pacsId: form.pacsId ? Number(form.pacsId) : null,
      };
      if (aadhaarDigits) payload['aadhaarNumber'] = aadhaarDigits;
      if (panClean) payload['panNumber'] = panClean;
      if (form.password.trim()) payload['password'] = form.password.trim();
      if (form.transferReason.trim()) payload['transferReason'] = form.transferReason.trim();
      if (!editing) payload['roleSlug'] = 'employee';

      if (editing) {
        await apiRequest(`/api/employees/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        onNotify('success', 'Employee updated successfully.');
      } else {
        await apiRequest('/api/employees', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onNotify('success', 'Employee added to database successfully.');
      }
      setFormOpen(false);
      await loadEmployees();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save employee.';
      setFormError(msg);
      onNotify('error', msg);
    } finally {
      setSaving(false);
    }
  }

  async function handleTransferSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!transferTarget) return;
    setTransferError('');
    setTransferSaving(true);
    try {
      const toPacsId = transferPacsId ? Number(transferPacsId) : null;
      const res = await apiRequest<{ employee: Employee }>(
        `/api/employees/${transferTarget.id}/transfer-pacs`,
        {
          method: 'POST',
          body: JSON.stringify({
            toPacsId,
            reason: transferReason.trim(),
          }),
        },
      );
      onNotify('success', `${transferTarget.name} transferred successfully. History recorded.`);
      setTransferTarget(null);
      if (viewing?.id === transferTarget.id) {
        setViewing(res.employee);
        setKycRevealed(false);
      }
      await loadEmployees();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to transfer employee.';
      setTransferError(msg);
      onNotify('error', msg);
    } finally {
      setTransferSaving(false);
    }
  }

  async function handleDeactivate() {
    if (!confirmDeactivate) return;
    try {
      await apiRequest(`/api/employees/${confirmDeactivate.id}`, { method: 'DELETE' });
      onNotify('success', `${confirmDeactivate.name} deactivated safely. Historical records preserved.`);
      setConfirmDeactivate(null);
      if (viewing?.id === confirmDeactivate.id) setViewing(null);
      await loadEmployees();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to deactivate employee.');
    }
  }

  async function handleReactivate(emp: Employee) {
    try {
      await apiRequest(`/api/employees/${emp.id}`, {
        method: 'PUT',
        body: JSON.stringify({ status: 'active' }),
      });
      onNotify('success', `${emp.name} reactivated.`);
      if (viewing?.id === emp.id) setViewing({ ...viewing, status: 'active' });
      await loadEmployees();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to reactivate employee.');
    }
  }

  async function handleAddDoc(e: React.FormEvent) {
    e.preventDefault();
    if (!viewing) return;
    try {
      const res = await apiRequest<{ employee: Employee }>(`/api/employees/${viewing.id}/documents`, {
        method: 'POST',
        body: JSON.stringify({ name: docName, type: docType, url: docUrl }),
      });
      setViewing(res.employee);
      setDocName('');
      setDocUrl('');
      onNotify('success', 'Document link attached to profile.');
      await loadEmployees();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to attach document.');
    }
  }

  async function exportExcel() {
    try {
      const qs = buildFilterQuery();
      qs.set('format', 'xlsx');
      await downloadAuthenticatedFile(`/api/employees/export?${qs.toString()}`, 'pacs-employees.xlsx');
      onNotify('success', 'Excel file downloaded (Aadhaar/PAN masked for privacy).');
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Excel export failed.');
    }
  }

  function exportPdf() {
    const doc = new jsPDF({ orientation: 'landscape' });
    doc.setFontSize(14);
    doc.text('PACS-wise Employee Directory', 14, 15);
    doc.setFontSize(9);
    doc.text(
      `Generated: ${new Date().toLocaleString()} | Records: ${rows.length} | Aadhaar & PAN masked for privacy`,
      14,
      21,
    );
    autoTable(doc, {
      startY: 26,
      head: [['Emp ID', 'Name', 'Father Name', 'Mobile', 'Designation', 'PACS ID', 'PACS Name', 'DOJ', 'Aadhaar', 'PAN', 'Status']],
      body: rows.map((e) => [
        e.employeeCode,
        e.name,
        e.fatherName || '',
        e.mobile,
        e.designation || '',
        e.pacsCode || 'UNASSIGNED',
        e.pacsName || 'Unassigned',
        e.dateOfJoining || '',
        e.aadhaarMasked || '',
        e.panMasked || '',
        e.status,
      ]),
      styles: { fontSize: 7.5 },
      headStyles: { fillColor: [29, 78, 216] },
    });
    doc.save('pacs-employees.pdf');
    onNotify('success', 'PDF report exported.');
  }

  const hasFilters = Boolean(
    search.trim() || statusFilter || pacsFilter || designationFilter || deptFilter,
  );
  const canRevealViewingKyc = Boolean(
    viewing && (isAdminKyc || (user?.userType === 'employee' && user?.id === viewing.id)),
  );

  function renderEmployeeActions(emp: Employee) {
    return (
      <div className="flex items-center justify-end gap-1 flex-wrap">
        <button
          onClick={() => openView(emp)}
          title="View employee profile"
          aria-label={`View ${emp.name}`}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-blue-700 hover:bg-blue-50 dark:hover:bg-slate-800 cursor-pointer"
        >
          <Eye className="w-3.5 h-3.5" />
          View
        </button>
        {canEdit && (
          <button
            onClick={() => openTransfer(emp)}
            title="Transfer to another PACS"
            aria-label={`Transfer ${emp.name}`}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <ArrowRightLeft className="w-3.5 h-3.5" />
            Transfer
          </button>
        )}
        {canEdit && (
          <button
            onClick={() => openEdit(emp)}
            title="Edit employee"
            aria-label={`Edit ${emp.name}`}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-blue-700 hover:bg-blue-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <Pencil className="w-3.5 h-3.5" />
            Edit
          </button>
        )}
        {canDelete && emp.status === 'active' && (
          <button
            onClick={() => setConfirmDeactivate(emp)}
            title="Safely deactivate employee"
            aria-label={`Deactivate ${emp.name}`}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <UserX className="w-3.5 h-3.5" />
            Deactivate
          </button>
        )}
        {canEdit && emp.status === 'inactive' && (
          <button
            onClick={() => handleReactivate(emp)}
            title="Reactivate employee"
            aria-label={`Reactivate ${emp.name}`}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <UserCheck className="w-3.5 h-3.5" />
            Activate
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="PACS-wise Employee Management"
        subtitle="Manage employee records, PACS assignments, transfers, protected KYC details, and society-wise staffing."
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => loadEmployees()} disabled={loading}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            {canExport && rows.length > 0 && (
              <>
                <Button variant="secondary" size="sm" onClick={exportExcel}>
                  <Download className="w-3.5 h-3.5" />
                  Excel
                </Button>
                <Button variant="secondary" size="sm" onClick={exportPdf}>
                  <FileText className="w-3.5 h-3.5" />
                  PDF
                </Button>
              </>
            )}
            {canCreate && (
              <Button size="sm" onClick={openAdd}>
                <Plus className="w-4 h-4" />
                Add Employee
              </Button>
            )}
          </>
        }
      />

      {/* Employee self-scope banner */}
      {isScopedEmployee && (
        <Surface className="p-4 border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/40 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-blue-700/10 text-blue-700 dark:text-blue-300 flex items-center justify-center">
              <Building2 className="w-4 h-4" />
            </div>
            <div>
              <div className="text-xs font-medium text-blue-800 dark:text-blue-200">
                Your Assigned PACS Society
              </div>
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {user.pacsName
                  ? `${user.pacsCode} — ${user.pacsName}`
                  : 'No PACS society assigned yet. Contact your administrator.'}
              </div>
            </div>
          </div>
          <span className="text-xs text-blue-700 dark:text-blue-300">
            Access scoped to your profile & assigned PACS
          </span>
        </Surface>
      )}

      {/* Summary Counts */}
      {!isScopedEmployee && (
        <Surface className="grid grid-cols-2 sm:grid-cols-5 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-slate-800">
          <div className="p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Total Employees</div>
            <div className="mt-1 text-xl font-bold tabular-nums font-display text-slate-900 dark:text-slate-50">
              {counts.total}
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Active</div>
            <div className="mt-1 text-xl font-bold tabular-nums font-display text-emerald-700 dark:text-emerald-400">
              {counts.active}
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Inactive</div>
            <div className="mt-1 text-xl font-bold tabular-nums font-display text-rose-700 dark:text-rose-400">
              {counts.inactive}
            </div>
          </div>
          <div className="p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Assigned to PACS</div>
            <div className="mt-1 text-xl font-bold tabular-nums font-display text-blue-700 dark:text-blue-400">
              {counts.assigned}
            </div>
          </div>
          <div className="p-4 col-span-2 sm:col-span-1">
            <div className="text-xs text-slate-500 dark:text-slate-400">PACS Covered</div>
            <div className="mt-1 text-xl font-bold tabular-nums font-display text-slate-900 dark:text-slate-50">
              {counts.pacsCount}
            </div>
          </div>
        </Surface>
      )}

      {/* Search & Filter Bar */}
      {!isScopedEmployee && (
        <Surface className="p-4 space-y-3">
          <div className="flex flex-col lg:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                placeholder="Search by Employee ID, Name, Mobile, Father Name, or PACS..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && loadEmployees()}
                className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/30"
              />
            </div>
            <Select
              aria-label="Filter by PACS"
              value={pacsFilter}
              onChange={(e) => setPacsFilter(e.target.value)}
              className="lg:w-64"
            >
              <option value="">All PACS Societies</option>
              <option value="unassigned">Unassigned Only</option>
              {pacsList.map((p) => (
                <option key={p.id} value={String(p.id)}>
                  {p.customerCode} — {p.name}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Filter by designation"
              value={designationFilter}
              onChange={(e) => setDesignationFilter(e.target.value)}
              className="lg:w-44"
            >
              <option value="">All Designations</option>
              {designations.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="lg:w-36"
            >
              <option value="">All Status</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </Select>
            {departments.length > 1 && (
              <Select
                aria-label="Filter by department"
                value={deptFilter}
                onChange={(e) => setDeptFilter(e.target.value)}
                className="lg:w-40"
              >
                <option value="">All Departments</option>
                {departments.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </Select>
            )}
            {hasFilters && (
              <Button variant="secondary" onClick={resetFilters}>
                <RotateCcw className="w-3.5 h-3.5" />
                Reset
              </Button>
            )}
          </div>
        </Surface>
      )}

      {/* Error State Banner */}
      {loadError && (
        <Surface className="p-4 border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-sm text-rose-800 dark:text-rose-200">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold">Unable to load employee list</div>
              <div className="text-xs mt-0.5 opacity-90">{loadError}</div>
            </div>
          </div>
          <Button variant="secondary" size="sm" onClick={() => loadEmployees()}>
            Retry
          </Button>
        </Surface>
      )}

      {/* Employee List / PACS-wise View */}
      <Surface className="overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 font-display">
              {viewMode === 'pacs' ? 'PACS-wise Employee Directory' : 'Employee List'}
            </h3>
            <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              {loading ? 'Loading...' : `${rows.length} shown`}
            </span>
          </div>
          {!isScopedEmployee && (
            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-slate-800/60">
                <button
                  type="button"
                  onClick={() => setViewMode('table')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                    viewMode === 'table'
                      ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  <LayoutList className="w-3.5 h-3.5" />
                  Table View
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('pacs')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                    viewMode === 'pacs'
                      ? 'bg-white dark:bg-slate-900 text-blue-700 dark:text-blue-300 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  PACS-wise
                </button>
              </div>
              {hasFilters && !loading && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  Clear
                </button>
              )}
            </div>
          )}
        </div>

        {loading ? (
          <div>
            <div className="px-4 pt-3 text-xs text-slate-500 dark:text-slate-400">
              Loading employees from PostgreSQL...
            </div>
            <SkeletonRows rows={4} cols={7} />
          </div>
        ) : loadError ? (
          <div className="py-10 px-6 text-center text-sm text-slate-500 dark:text-slate-400">
            Employee list could not be loaded. Click <strong>Retry</strong> above to try again.
          </div>
        ) : rows.length === 0 ? (
          <EmptyState
            title={hasFilters ? 'No matching employees found' : 'No employee records in PostgreSQL yet'}
            description={
              hasFilters
                ? 'Try clearing your search query or changing the PACS, designation, or status filters.'
                : 'The connected PostgreSQL database currently has 0 employees. Click Add Employee to create your first real employee record.'
            }
            actionLabel={hasFilters ? 'Clear Filters' : canCreate ? 'Add Employee' : undefined}
            onAction={hasFilters ? resetFilters : canCreate ? openAdd : undefined}
          />
        ) : viewMode === 'pacs' ? (
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {pacsGroups.map((group) => (
              <div key={group.key}>
                <div className="px-4 py-3 bg-slate-50/90 dark:bg-slate-800/50 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Building2 className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                        <span className="font-mono text-xs text-blue-700 dark:text-blue-400 mr-2">
                          {group.pacsCode}
                        </span>
                        {group.pacsName}
                      </div>
                      {group.pacsDistrict && (
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          District: {group.pacsDistrict}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                    {group.total} employee{group.total === 1 ? '' : 's'} ·{' '}
                    <span className="text-emerald-700 dark:text-emerald-400">{group.active} active</span>
                    {group.inactive > 0 && (
                      <span className="text-rose-700 dark:text-rose-400"> · {group.inactive} inactive</span>
                    )}
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-left">
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {group.employees.map((emp) => (
                        <tr key={emp.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                          <td className="px-4 py-2.5 whitespace-nowrap font-mono text-xs font-semibold text-slate-900 dark:text-slate-100 w-32">
                            {emp.employeeCode}
                          </td>
                          <td className="px-4 py-2.5 min-w-[180px]">
                            <div className="font-medium text-slate-900 dark:text-slate-100">{emp.name}</div>
                            <div className="text-xs text-slate-500 dark:text-slate-400">
                              {emp.designation || 'Executive'}
                              {emp.dateOfJoining ? ` · Joined ${emp.dateOfJoining}` : ''}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-xs tabular-nums text-slate-700 dark:text-slate-200 whitespace-nowrap">
                            {emp.mobile}
                          </td>
                          <td className="px-4 py-2.5 text-xs text-slate-600 dark:text-slate-300">
                            {emp.email}
                          </td>
                          <td className="px-4 py-2.5 whitespace-nowrap">
                            <StatusText status={emp.status} />
                          </td>
                          <td className="px-4 py-2.5">{renderEmployeeActions(emp)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <>
            {/* Desktop / Tablet Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-3 whitespace-nowrap">Employee ID</th>
                    <th className="px-4 py-3 whitespace-nowrap">Name & Designation</th>
                    <th className="px-4 py-3 whitespace-nowrap">Contact</th>
                    <th className="px-4 py-3 whitespace-nowrap">Assigned PACS</th>
                    <th className="px-4 py-3 whitespace-nowrap">DOJ</th>
                    <th className="px-4 py-3 whitespace-nowrap">Status</th>
                    <th className="px-4 py-3 text-right whitespace-nowrap">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {rows.map((emp) => (
                    <tr key={emp.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="font-mono text-xs font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                          {emp.employeeCode}
                        </div>
                        <div className="text-[11px] font-mono tabular-nums text-slate-400">
                          ID #{emp.id}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{emp.name}</div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          {emp.designation || 'Executive'}
                          {emp.fatherName ? ` · S/o ${emp.fatherName}` : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <div className="tabular-nums text-slate-800 dark:text-slate-200">{emp.mobile}</div>
                        <div className="text-slate-500 dark:text-slate-400 truncate max-w-[200px]">
                          {emp.email}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs max-w-[220px]">
                        {emp.pacsName ? (
                          <div>
                            <div className="font-mono text-[11px] font-semibold text-blue-700 dark:text-blue-400">
                              {emp.pacsCode || `#${emp.pacsId}`}
                            </div>
                            <div className="text-slate-700 dark:text-slate-200 truncate">
                              {emp.pacsName}
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-400">Unassigned</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {emp.dateOfJoining || '—'}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <StatusText status={emp.status} />
                      </td>
                      <td className="px-4 py-3">{renderEmployeeActions(emp)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile Card Layout */}
            <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
              {rows.map((emp) => (
                <div key={emp.id} className="p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-semibold text-sm text-slate-900 dark:text-slate-100 truncate">
                        {emp.name}
                      </div>
                      <div className="text-xs font-mono tabular-nums text-slate-500 mt-0.5">
                        {emp.employeeCode} · {emp.designation || 'Executive'}
                      </div>
                    </div>
                    <StatusText status={emp.status} />
                  </div>
                  <div className="text-xs text-slate-600 dark:text-slate-300 space-y-0.5">
                    <div className="tabular-nums">{emp.mobile}</div>
                    <div className="truncate">{emp.email}</div>
                    <div className="text-blue-700 dark:text-blue-400 truncate">
                      {emp.pacsName ? `PACS: ${emp.pacsCode} — ${emp.pacsName}` : 'PACS: Unassigned'}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1 pt-1">{renderEmployeeActions(emp)}</div>
                </div>
              ))}
            </div>
          </>
        )}

        <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between">
          <span className="tabular-nums">
            Showing {rows.length} of {counts.total} employee(s)
          </span>
          {hasFilters && <span>Filtered view</span>}
        </div>
      </Surface>

      {/* Add / Edit Employee Modal */}
      <Modal
        open={formOpen}
        title={editing ? `Edit Employee · ${editing.employeeCode}` : 'Add New Employee'}
        onClose={() => setFormOpen(false)}
        maxWidth="max-w-3xl"
      >
        <form onSubmit={handleSave} className="space-y-5">
          {formError && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-200">
              {formError}
            </div>
          )}

          {/* Section 1: Personal Details */}
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-3">
              Personal Details
            </h4>
            <div className="grid sm:grid-cols-3 gap-3.5">
              <Input
                label="Employee ID / Code"
                required
                value={form.employeeCode}
                onChange={(e) => setForm({ ...form, employeeCode: e.target.value.toUpperCase() })}
              />
              <Input
                label="Employee Name"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
              <Input
                label="Father Name"
                value={form.fatherName}
                onChange={(e) => setForm({ ...form, fatherName: e.target.value })}
              />
              <Input
                label="Date of Birth"
                type="date"
                value={form.dateOfBirth}
                onChange={(e) => setForm({ ...form, dateOfBirth: e.target.value })}
              />
              <Select
                label="Gender"
                value={form.gender}
                onChange={(e) => setForm({ ...form, gender: e.target.value })}
              >
                <option value="">Select Gender</option>
                <option value="Male">Male</option>
                <option value="Female">Female</option>
                <option value="Other">Other</option>
              </Select>
              <Input
                label="Mobile Number"
                required
                value={form.mobile}
                onChange={(e) => setForm({ ...form, mobile: e.target.value })}
              />
              <Input
                label="Alternative Mobile Number"
                value={form.altMobile}
                onChange={(e) => setForm({ ...form, altMobile: e.target.value })}
              />
              <Input
                label="Email ID"
                type="email"
                required
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
              />
              <Input
                label="Emergency Contact"
                value={form.emergencyContact}
                onChange={(e) => setForm({ ...form, emergencyContact: e.target.value })}
              />
              <div className="sm:col-span-3">
                <Textarea
                  label="Address"
                  rows={2}
                  value={form.address}
                  onChange={(e) => setForm({ ...form, address: e.target.value })}
                />
              </div>
            </div>
          </div>

          {/* Section 2: Protected Identity (KYC) */}
          <div className="border-t border-slate-200 dark:border-slate-800 pt-4">
            <div className="flex items-center gap-2 mb-3">
              <ShieldCheck className="w-4 h-4 text-blue-700 dark:text-blue-400" />
              <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Identity Details (Masked & Access-Controlled)
              </h4>
            </div>
            <div className="grid sm:grid-cols-2 gap-3.5">
              <div>
                <Input
                  label="Aadhaar Number (12 digits)"
                  placeholder={editing?.hasAadhaar ? `Saved: ${editing.aadhaarMasked} (leave blank to keep)` : '123456789012'}
                  maxLength={14}
                  value={form.aadhaarNumber}
                  onChange={(e) => setForm({ ...form, aadhaarNumber: e.target.value })}
                />
              </div>
              <div>
                <Input
                  label="PAN Number"
                  placeholder={editing?.hasPan ? `Saved: ${editing.panMasked} (leave blank to keep)` : 'ABCDE1234F'}
                  maxLength={10}
                  value={form.panNumber}
                  onChange={(e) => setForm({ ...form, panNumber: e.target.value.toUpperCase() })}
                />
              </div>
            </div>
          </div>

          {/* Section 3: PACS Assignment */}
          <div className="border-t border-slate-200 dark:border-slate-800 pt-4">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-3">
              PACS Assignment
            </h4>
            <div className="grid sm:grid-cols-2 gap-3.5 items-start">
              <Select
                label="Select PACS ID"
                value={form.pacsId}
                onChange={(e) => setForm({ ...form, pacsId: e.target.value })}
              >
                <option value="">No PACS Assigned</option>
                {pacsList.map((p) => (
                  <option key={p.id} value={String(p.id)}>
                    {p.customerCode} — {p.name}
                  </option>
                ))}
              </Select>
              <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 px-3 py-2">
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Assigned PACS Name (Auto-displayed)
                </div>
                {selectedFormPacs ? (
                  <div className="mt-0.5">
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      {selectedFormPacs.name}
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      {selectedFormPacs.customerCode}
                      {selectedFormPacs.district ? ` · ${selectedFormPacs.district}` : ''}
                      {selectedFormPacs.registrationNumber
                        ? ` · Reg: ${selectedFormPacs.registrationNumber}`
                        : ''}
                    </div>
                  </div>
                ) : (
                  <div className="text-xs text-slate-400 mt-1">Select a PACS ID to preview details</div>
                )}
              </div>
              {editing && String(editing.pacsId ?? '') !== form.pacsId && (
                <div className="sm:col-span-2">
                  <Input
                    label="Transfer Reason (recorded in PACS assignment history)"
                    placeholder="e.g., District rotation / Branch reassignment"
                    value={form.transferReason}
                    onChange={(e) => setForm({ ...form, transferReason: e.target.value })}
                  />
                </div>
              )}
            </div>
          </div>

          {/* Section 4: Employment & Login Credentials */}
          <div className="border-t border-slate-200 dark:border-slate-800 pt-4">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 mb-3">
              Employment & Login Access
            </h4>
            <div className="grid sm:grid-cols-3 gap-3.5">
              <Input
                label="Designation"
                value={form.designation}
                onChange={(e) => setForm({ ...form, designation: e.target.value })}
              />
              <Input
                label="Department"
                value={form.department}
                onChange={(e) => setForm({ ...form, department: e.target.value })}
              />
              <Input
                label="Date of Joining"
                type="date"
                value={form.dateOfJoining}
                onChange={(e) => setForm({ ...form, dateOfJoining: e.target.value })}
              />
              <Select
                label="Employment Status"
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value })}
              >
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </Select>
              <Input
                label="Basic Monthly Salary"
                type="number"
                min="0"
                value={form.basicSalary}
                onChange={(e) => setForm({ ...form, basicSalary: e.target.value })}
              />
              <Input
                label="Default Allowances"
                type="number"
                min="0"
                value={form.defaultAllowances}
                onChange={(e) => setForm({ ...form, defaultAllowances: e.target.value })}
              />
              <div className="sm:col-span-2">
                <Input
                  label={
                    editing
                      ? 'Reset Login Password (leave blank to keep existing)'
                      : 'Individual Login Password (optional, min 6 chars)'
                  }
                  type="password"
                  minLength={form.password ? 6 : undefined}
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                />
              </div>
              <Input
                label="Profile Photo URL (https://)"
                value={form.profilePhoto}
                onChange={(e) => setForm({ ...form, profilePhoto: e.target.value })}
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
            <Button type="button" variant="secondary" onClick={() => setFormOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? 'Saving...' : editing ? 'Save Changes' : 'Create Employee'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Transfer PACS Modal */}
      <Modal
        open={Boolean(transferTarget)}
        title={transferTarget ? `Transfer PACS · ${transferTarget.employeeCode}` : ''}
        onClose={() => setTransferTarget(null)}
        maxWidth="max-w-lg"
      >
        {transferTarget && (
          <form onSubmit={handleTransferSubmit} className="space-y-4">
            {transferError && (
              <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-200">
                {transferError}
              </div>
            )}
            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-3 text-xs space-y-1">
              <div className="text-slate-500 dark:text-slate-400">Current Assignment</div>
              <div className="font-semibold text-sm text-slate-900 dark:text-slate-100">
                {transferTarget.name} ({transferTarget.employeeCode})
              </div>
              <div className="text-blue-700 dark:text-blue-400 font-medium">
                {transferTarget.pacsName
                  ? `${transferTarget.pacsCode} — ${transferTarget.pacsName}`
                  : 'Currently Unassigned'}
              </div>
            </div>

            <Select
              label="Transfer To PACS Society"
              value={transferPacsId}
              onChange={(e) => setTransferPacsId(e.target.value)}
            >
              <option value="">Unassign from PACS</option>
              {pacsList.map((p) => (
                <option key={p.id} value={String(p.id)}>
                  {p.customerCode} — {p.name}
                </option>
              ))}
            </Select>

            {selectedTransferPacs && (
              <div className="rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/30 p-3 text-xs">
                <div className="text-blue-700 dark:text-blue-300 font-medium">New PACS Society</div>
                <div className="font-semibold text-sm text-slate-900 dark:text-slate-100 mt-0.5">
                  {selectedTransferPacs.name}
                </div>
                <div className="font-mono text-slate-600 dark:text-slate-300">
                  {selectedTransferPacs.customerCode}
                  {selectedTransferPacs.district ? ` · ${selectedTransferPacs.district}` : ''}
                </div>
              </div>
            )}

            <Textarea
              label="Transfer Reason / Order Reference"
              rows={2}
              placeholder="e.g., Official transfer order #142 — staffing balance"
              value={transferReason}
              onChange={(e) => setTransferReason(e.target.value)}
            />

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setTransferTarget(null)}
                disabled={transferSaving}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={transferSaving}>
                <ArrowRightLeft className="w-3.5 h-3.5" />
                {transferSaving ? 'Transferring...' : 'Confirm Transfer'}
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Employee Profile, Protected KYC, PACS History & Documents Modal */}
      <Modal
        open={Boolean(viewing)}
        title={viewing ? `Employee Profile · ${viewing.name}` : ''}
        onClose={() => {
          setViewing(null);
          setKycRevealed(false);
        }}
        maxWidth="max-w-3xl"
      >
        {viewing && (
          <div className="space-y-6">
            {/* Assigned PACS Banner */}
            <div className="rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50/70 dark:bg-blue-950/30 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-blue-700/10 text-blue-700 dark:text-blue-300 flex items-center justify-center shrink-0">
                  <Building2 className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-[11px] font-medium text-blue-700 dark:text-blue-300 uppercase tracking-wide">
                    Assigned PACS Society
                  </div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {viewing.pacsName ? `${viewing.pacsCode} — ${viewing.pacsName}` : 'Unassigned'}
                  </div>
                  {(viewing.pacsDistrict || viewing.pacsRegNo) && (
                    <div className="text-xs text-slate-600 dark:text-slate-300">
                      {viewing.pacsDistrict ? `District: ${viewing.pacsDistrict}` : ''}
                      {viewing.pacsDistrict && viewing.pacsRegNo ? ' · ' : ''}
                      {viewing.pacsRegNo ? `Reg: ${viewing.pacsRegNo}` : ''}
                    </div>
                  )}
                </div>
              </div>
              {canEdit && (
                <Button size="sm" variant="secondary" onClick={() => openTransfer(viewing)}>
                  <ArrowRightLeft className="w-3.5 h-3.5" />
                  Transfer PACS
                </Button>
              )}
            </div>

            {/* Personal & Job Grid */}
            <div className="grid sm:grid-cols-3 gap-4 text-sm">
              <div>
                <div className="text-xs text-slate-500">Employee ID / Code</div>
                <div className="font-mono font-semibold mt-0.5 tabular-nums">
                  {viewing.employeeCode} (#{viewing.id})
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Father Name</div>
                <div className="mt-0.5">{viewing.fatherName || '—'}</div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Status</div>
                <div className="mt-0.5">
                  <StatusText status={viewing.status} />
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Date of Birth · Gender</div>
                <div className="mt-0.5 tabular-nums">
                  {viewing.dateOfBirth || '—'} {viewing.gender ? `· ${viewing.gender}` : ''}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Mobile · Alt Mobile</div>
                <div className="mt-0.5 tabular-nums">
                  {viewing.mobile}
                  {viewing.altMobile ? ` / ${viewing.altMobile}` : ''}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Email ID</div>
                <div className="mt-0.5 break-all">{viewing.email}</div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Designation · Department</div>
                <div className="mt-0.5">
                  {viewing.designation || '—'} · {viewing.department || '—'}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Date of Joining</div>
                <div className="mt-0.5 tabular-nums">{viewing.dateOfJoining || '—'}</div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Basic Salary · Allowances</div>
                <div className="mt-0.5 font-mono tabular-nums text-xs">
                  {formatCurrency(viewing.basicSalary)} · {formatCurrency(viewing.defaultAllowances)}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Emergency Contact</div>
                <div className="mt-0.5">{viewing.emergencyContact || '—'}</div>
              </div>
              <div className="sm:col-span-2">
                <div className="text-xs text-slate-500">Address</div>
                <div className="mt-0.5">{viewing.address || '—'}</div>
              </div>
            </div>

            {/* Protected KYC Panel */}
            <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/40 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-blue-700 dark:text-blue-400" />
                  <h4 className="text-sm font-semibold font-display">Protected Identity (Aadhaar & PAN)</h4>
                </div>
                {canRevealViewingKyc && (viewing.hasAadhaar || viewing.hasPan) && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={toggleRevealKyc}
                    disabled={kycLoading}
                  >
                    {kycRevealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    {kycLoading ? 'Verifying...' : kycRevealed ? 'Hide Numbers' : 'Reveal Full IDs'}
                  </Button>
                )}
              </div>
              <div className="grid sm:grid-cols-2 gap-4 text-sm">
                <div>
                  <div className="text-xs text-slate-500">Aadhaar Number</div>
                  <div className="font-mono font-medium mt-0.5 tabular-nums">
                    {kycRevealed && viewing.aadhaarNumber
                      ? viewing.aadhaarNumber.replace(/(\d{4})(\d{4})(\d{4})/, '$1-$2-$3')
                      : viewing.aadhaarMasked || 'Not provided'}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-slate-500">PAN Number</div>
                  <div className="font-mono font-medium mt-0.5">
                    {kycRevealed && viewing.panNumber
                      ? viewing.panNumber
                      : viewing.panMasked || 'Not provided'}
                  </div>
                </div>
              </div>
              <p className="text-[11px] text-slate-500 mt-2">
                Aadhaar and PAN are masked by default and excluded from unmasked exports. Authorized access is audit-logged.
              </p>
            </div>

            <div className="flex flex-wrap gap-2">
              {canEdit && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    const target = viewing;
                    setViewing(null);
                    openEdit(target);
                  }}
                >
                  <Pencil className="w-3.5 h-3.5" />
                  Edit Employee
                </Button>
              )}
              {canDelete && viewing.status === 'active' && (
                <Button size="sm" variant="secondary" onClick={() => setConfirmDeactivate(viewing)}>
                  <UserX className="w-3.5 h-3.5 text-rose-600" />
                  Deactivate
                </Button>
              )}
              {canEdit && viewing.status === 'inactive' && (
                <Button size="sm" variant="secondary" onClick={() => handleReactivate(viewing)}>
                  <UserCheck className="w-3.5 h-3.5 text-emerald-600" />
                  Reactivate
                </Button>
              )}
            </div>

            {/* PACS Transfer History Timeline */}
            <div className="border-t border-slate-200 dark:border-slate-800 pt-4">
              <div className="flex items-center gap-2 mb-3">
                <History className="w-4 h-4 text-slate-500" />
                <h4 className="text-sm font-semibold font-display">PACS Assignment & Transfer History</h4>
              </div>
              {viewing.pacsHistoryJson && viewing.pacsHistoryJson.length > 0 ? (
                <div className="space-y-2 max-h-48 overflow-y-auto">
                  {[...viewing.pacsHistoryJson].reverse().map((entry, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs flex flex-wrap items-start justify-between gap-2"
                    >
                      <div>
                        <div className="font-medium text-slate-900 dark:text-slate-100">
                          <span className="font-mono text-slate-500">
                            {entry.fromPacsCode || 'UNASSIGNED'}
                          </span>
                          {' → '}
                          <span className="font-mono text-blue-700 dark:text-blue-400">
                            {entry.toPacsCode || 'UNASSIGNED'}
                          </span>
                          {entry.toPacsName ? ` (${entry.toPacsName})` : ''}
                        </div>
                        {entry.reason && (
                          <div className="text-slate-600 dark:text-slate-300 mt-0.5">{entry.reason}</div>
                        )}
                      </div>
                      <div className="text-right text-[11px] text-slate-500 tabular-nums">
                        <div>{new Date(entry.transferredAt).toLocaleString()}</div>
                        <div>by {entry.transferredBy}</div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-500">No PACS assignment or transfer history recorded yet.</p>
              )}
            </div>

            {/* Documents */}
            <div className="border-t border-slate-200 dark:border-slate-800 pt-4">
              <h4 className="text-sm font-semibold font-display mb-3">Employee Documents</h4>
              {viewing.documentsJson?.length ? (
                <ul className="space-y-2 mb-4">
                  {viewing.documentsJson.map((d, i) => (
                    <li
                      key={i}
                      className="flex items-center justify-between text-sm py-1.5 border-b border-slate-100 dark:border-slate-800"
                    >
                      <span className="flex items-center gap-2">
                        <FileText className="w-4 h-4 text-blue-600" />
                        {d.name} <span className="text-xs text-slate-500">· {d.type}</span>
                      </span>
                      <a
                        href={d.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline"
                      >
                        Open
                      </a>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-slate-500 mb-3">No documents attached yet.</p>
              )}
              {canEdit && (
                <form onSubmit={handleAddDoc} className="grid sm:grid-cols-4 gap-2 items-end">
                  <Input
                    label="Document Name"
                    required
                    value={docName}
                    onChange={(e) => setDocName(e.target.value)}
                  />
                  <Select label="Type" value={docType} onChange={(e) => setDocType(e.target.value)}>
                    <option value="ID Proof">ID Proof</option>
                    <option value="Offer Letter">Offer Letter</option>
                    <option value="Address Proof">Address Proof</option>
                    <option value="Agreement">Agreement</option>
                  </Select>
                  <Input
                    label="Secure HTTPS URL"
                    required
                    placeholder="https://..."
                    value={docUrl}
                    onChange={(e) => setDocUrl(e.target.value)}
                  />
                  <Button type="submit" size="sm">
                    Attach
                  </Button>
                </form>
              )}
            </div>

            {/* Login History */}
            {!isScopedEmployee && (
              <div className="border-t border-slate-200 dark:border-slate-800 pt-4">
                <h4 className="text-sm font-semibold font-display mb-2">Recent Login History</h4>
                {historyLoading ? (
                  <p className="text-xs text-slate-500">Loading login history...</p>
                ) : historyData?.sessions.length ? (
                  <div className="text-xs divide-y divide-slate-100 dark:divide-slate-800 max-h-40 overflow-y-auto">
                    {historyData.sessions.map((s) => (
                      <div key={s.id} className="py-2 flex items-center justify-between gap-2">
                        <span className="tabular-nums">
                          {new Date(s.loginAt).toLocaleString()} · {s.ipAddress || 'Web/App'}
                        </span>
                        <StatusText status={s.isActive ? 'active' : 'inactive'} />
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">No login sessions recorded yet.</p>
                )}
              </div>
            )}
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(confirmDeactivate)}
        title="Deactivate Employee"
        message={`Safely deactivate ${confirmDeactivate?.name}? All historical calls, visits, attendance, transfer history, and salary records will be permanently preserved.`}
        confirmLabel="Deactivate"
        danger
        onCancel={() => setConfirmDeactivate(null)}
        onConfirm={handleDeactivate}
      />
    </div>
  );
}
