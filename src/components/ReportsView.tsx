import React, { useEffect, useState } from 'react';
import { Download, Printer, Search, ArrowUpDown, ChevronLeft, ChevronRight, FileText } from 'lucide-react';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { apiRequest, downloadAuthenticatedFile } from '../lib/api.ts';
import type { Customer, Employee } from '../types.ts';
import {
  Button,
  EmptyState,
  Input,
  PageHeader,
  Select,
  SkeletonRows,
  Surface,
} from './ui/Primitives.tsx';

const REPORT_TYPES = [
  { id: 'calllog-pacs', label: 'PACS-wise Call Log Report' },
  { id: 'calllog-employee', label: 'Employee-wise Visit Report' },
  { id: 'calllog-date', label: 'Date-wise Visit Report' },
  { id: 'calllog-status', label: 'Open / Closed Call Log Report' },
  { id: 'calllog-reason', label: 'Reason-wise Call Log Report' },
  { id: 'calllog-solution', label: 'Solution-wise Call Log Report' },
  { id: 'calllog-duration', label: 'Visit Duration Report' },
  { id: 'employees', label: 'Employee Report' },
  { id: 'employees-pacs', label: 'PACS-wise Employee List' },
  { id: 'employees-status', label: 'Active & Inactive Employee Report' },
  { id: 'employees-designation', label: 'Designation-wise Employee Report' },
  { id: 'employees-joining', label: 'Employee Joining Date Report' },
  { id: 'pacs', label: 'PACS Report' },
  { id: 'calls-daily', label: 'Daily Call Log Summary' },
  { id: 'calls-monthly', label: 'Monthly Call Log Summary' },
  { id: 'visit-gps', label: 'PACS Visit GPS Report' },
  { id: 'employee-location-history', label: 'Employee Location History' },
  { id: 'attendance', label: 'Employee Attendance Report' },
  { id: 'attendance-date', label: 'Date-wise Attendance Report' },
  { id: 'attendance-late', label: 'Late Attendance Report' },
  { id: 'attendance-monthly', label: 'Monthly Attendance Summary' },
  { id: 'visits', label: 'PACS Visit Report' },
  { id: 'leaves', label: 'Leave Report' },
  { id: 'salary', label: 'Salary Report' },
  { id: 'gps', label: 'GPS Tracking Report' },
  { id: 'performance', label: 'Employee Performance Report' },
  { id: 'followups', label: 'Follow-up Report' },
  { id: 'pending-work', label: 'Pending Work Report' },
];

export function ReportsView({
  onNotify,
}: {
  onNotify: (type: 'success' | 'error' | 'info', msg: string) => void;
}) {
  const [reportType, setReportType] = useState('calllog-pacs');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState('');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalRows, setTotalRows] = useState(0);

  const [employees, setEmployees] = useState<Employee[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [columns, setColumns] = useState<string[]>([]);
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [loading, setLoading] = useState(false);

  function buildQuery(extra: Record<string, string> = {}) {
    const qs = new URLSearchParams(extra);
    if (fromDate) qs.set('fromDate', fromDate);
    if (toDate) qs.set('toDate', toDate);
    if (employeeId) qs.set('employeeId', employeeId);
    if (customerId) qs.set('pacsId', customerId);
    if (status) qs.set('status', status);
    if (search.trim()) qs.set('search', search.trim());
    if (sortBy) {
      qs.set('sortBy', sortBy);
      qs.set('sortDir', sortDir);
    }
    return qs;
  }

  async function loadReport(targetPage = page) {
    setLoading(true);
    try {
      const qs = buildQuery({ page: String(targetPage), pageSize: '50' });
      const res = await apiRequest<{
        columns: string[];
        rows: Array<Record<string, unknown>>;
        total: number;
        page: number;
        totalPages: number;
      }>(`/api/reports/${reportType}?${qs.toString()}`);
      setColumns(res.columns);
      setRows(res.rows);
      setTotalRows(res.total);
      setTotalPages(res.totalPages || 1);
      setPage(res.page || 1);
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to load report.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    Promise.all([
      apiRequest<{ employees: Employee[] }>('/api/employees').catch(() => ({ employees: [] })),
      apiRequest<{ pacs?: Customer[]; customers?: Customer[] }>('/api/pacs?pageSize=200').catch(() => ({ pacs: [], customers: [] })),
    ]).then(([eRes, cRes]) => {
      setEmployees(eRes.employees);
      setCustomers(cRes.pacs ?? cRes.customers ?? []);
    });
  }, []);

  useEffect(() => {
    setSortBy('');
    setPage(1);
    void loadReport(1);
  }, [reportType]);

  function toggleSort(col: string) {
    const nextDir: 'asc' | 'desc' = sortBy === col && sortDir === 'asc' ? 'desc' : 'asc';
    setSortBy(col);
    setSortDir(nextDir);
    const qs = buildQuery({ page: '1', pageSize: '50', sortBy: col, sortDir: nextDir });
    setLoading(true);
    apiRequest<{
      columns: string[];
      rows: Array<Record<string, unknown>>;
      total: number;
      page: number;
      totalPages: number;
    }>(`/api/reports/${reportType}?${qs.toString()}`)
      .then((res) => {
        setRows(res.rows);
        setTotalRows(res.total);
        setTotalPages(res.totalPages || 1);
        setPage(1);
      })
      .catch((err) => onNotify('error', err instanceof Error ? err.message : 'Sort failed.'))
      .finally(() => setLoading(false));
  }

  async function handleExportXlsx() {
    try {
      const qs = buildQuery({ format: 'xlsx' });
      await downloadAuthenticatedFile(`/api/reports/${reportType}?${qs.toString()}`, `report-${reportType}.xlsx`);
      onNotify('success', 'Excel (.xlsx) report downloaded.');
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Excel export failed.');
    }
  }

  async function handleExportPdf() {
    try {
      const qs = buildQuery();
      const res = await apiRequest<{
        columns: string[];
        rows: Array<Record<string, unknown>>;
      }>(`/api/reports/${reportType}?${qs.toString()}`);
      const label = REPORT_TYPES.find((r) => r.id === reportType)?.label || reportType;
      const doc = new jsPDF({ orientation: res.columns.length > 6 ? 'landscape' : 'portrait' });
      doc.setFontSize(14);
      doc.text(label, 14, 15);
      doc.setFontSize(9);
      doc.text(`Generated: ${new Date().toLocaleString()} · Rows: ${res.rows.length}`, 14, 21);
      autoTable(doc, {
        startY: 26,
        head: [res.columns],
        body: res.rows.map((r) => res.columns.map((c) => String(r[c] ?? ''))),
        styles: { fontSize: 7.5 },
        headStyles: { fillColor: [29, 78, 216] },
      });
      doc.save(`report-${reportType}.pdf`);
      onNotify('success', 'PDF report downloaded.');
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'PDF export failed.');
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Reports & Analytics"
        subtitle="Generate all 12 operational reports directly from PostgreSQL with search, filters, sorting, pagination, Excel (.xlsx), PDF export, and printing."
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={handleExportXlsx}>
              <Download className="w-3.5 h-3.5" />
              Excel (.xlsx)
            </Button>
            <Button variant="secondary" size="sm" onClick={handleExportPdf}>
              <FileText className="w-3.5 h-3.5" />
              Export PDF
            </Button>
            <Button variant="secondary" size="sm" onClick={() => window.print()}>
              <Printer className="w-3.5 h-3.5" />
              Print
            </Button>
          </>
        }
      />

      <Surface className="p-4 grid sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end no-print">
        <Select label="Report Type" value={reportType} onChange={(e) => setReportType(e.target.value)}>
          {REPORT_TYPES.map((r) => (
            <option key={r.id} value={r.id}>
              {r.label}
            </option>
          ))}
        </Select>
        <Input label="From Date" type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
        <Input label="To Date" type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
        <Select label="Employee" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
          <option value="">All Employees</option>
          {employees.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name}
            </option>
          ))}
        </Select>
        <Select label="PACS Society" value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
          <option value="">All PACS Societies</option>
          {customers.map((c) => (
            <option key={c.id} value={c.id}>
              {c.customerCode ? `${c.customerCode} — ` : ''}{c.name}
            </option>
          ))}
        </Select>
        <Input
          label="Status (optional)"
          placeholder="e.g. Completed, Pending"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        />
        <Input
          label="Search"
          placeholder="Search any column..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void loadReport(1)}
        />
        <Button onClick={() => void loadReport(1)}>
          <Search className="w-3.5 h-3.5" />
          Apply Filters
        </Button>
      </Surface>

      <Surface className="overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <span className="font-semibold text-slate-800 dark:text-slate-200">
            {REPORT_TYPES.find((r) => r.id === reportType)?.label}
          </span>
          <span className="tabular-nums">
            {totalRows} total record(s) · Page {page} of {totalPages}
          </span>
        </div>

        {loading ? (
          <SkeletonRows rows={6} cols={Math.min(6, Math.max(3, columns.length))} />
        ) : rows.length === 0 ? (
          <EmptyState
            title="No matching records"
            description="Adjust date range, employee, PACS, status, or search filters to view records."
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 font-medium text-slate-500 dark:text-slate-400">
                  <tr>
                    {columns.map((col) => (
                      <th key={col} className="px-4 py-3 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => toggleSort(col)}
                          className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
                        >
                          {col}
                          <ArrowUpDown className="w-3 h-3 opacity-60" />
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
                  {rows.map((row, idx) => (
                    <tr key={idx} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      {columns.map((col) => (
                        <td key={col} className="px-4 py-2.5 whitespace-nowrap text-slate-700 dark:text-slate-200">
                          {String(row[col] ?? '')}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {totalPages > 1 && (
              <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs no-print">
                <span className="text-slate-500 tabular-nums">
                  Showing page {page} of {totalPages}
                </span>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={page <= 1}
                    onClick={() => void loadReport(page - 1)}
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    Prev
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={page >= totalPages}
                    onClick={() => void loadReport(page + 1)}
                  >
                    Next
                    <ChevronRight className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </Surface>
    </div>
  );
}
