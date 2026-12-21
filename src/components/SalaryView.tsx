import React, { useEffect, useState } from 'react';
import { Plus, Printer, IndianRupee, Download, FileText, Users, History } from 'lucide-react';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  apiRequest,
  downloadAuthenticatedFile,
  formatCurrency,
  todayIsoDate,
} from '../lib/api.ts';
import type { AuthUser, Employee, SalaryPayment, SalaryRecord } from '../types.ts';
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
} from './ui/Primitives.tsx';

export function SalaryView({
  user,
  companyName,
  onNotify,
}: {
  user: AuthUser;
  companyName: string;
  onNotify: (type: 'success' | 'error' | 'info', msg: string) => void;
}) {
  const now = new Date();
  const [tab, setTab] = useState<'payroll' | 'history'>('payroll');
  const [salaries, setSalaries] = useState<SalaryRecord[]>([]);
  const [payments, setPayments] = useState<SalaryPayment[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [loading, setLoading] = useState(true);
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [year, setYear] = useState(now.getFullYear());
  const [empFilter, setEmpFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [bulkLoading, setBulkLoading] = useState(false);

  const [genOpen, setGenOpen] = useState(false);
  const [payTarget, setPayTarget] = useState<SalaryRecord | null>(null);
  const [slipTarget, setSlipTarget] = useState<SalaryRecord | null>(null);

  const [form, setForm] = useState({
    employeeId: '',
    month: now.getMonth() + 1,
    year: now.getFullYear(),
    basicSalary: '0',
    allowances: '0',
    incentives: '0',
    overtime: '0',
    deductions: '0',
    advanceSalary: '0',
    otherPayments: '0',
    workingDays: '26',
    notes: '',
  });

  const [payForm, setPayForm] = useState({
    amount: '0',
    paymentDate: todayIsoDate(),
    paymentMethod: 'Bank Transfer',
    referenceNo: '',
    notes: '',
  });

  const canCreate = user.roleSlug === 'super_admin' || user.permissions['salary']?.canCreate;
  const canEdit = user.roleSlug === 'super_admin' || user.permissions['salary']?.canEdit;
  const canExport = user.roleSlug === 'super_admin' || user.permissions['salary']?.canExport;

  async function loadData() {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (tab === 'payroll') {
        qs.set('month', String(month));
        qs.set('year', String(year));
      }
      if (empFilter) qs.set('employeeId', empFilter);
      if (statusFilter) qs.set('status', statusFilter);

      const [sRes, eRes] = await Promise.all([
        apiRequest<{ salaries: SalaryRecord[]; payments: SalaryPayment[] }>(`/api/salary?${qs.toString()}`),
        apiRequest<{ employees: Employee[] }>('/api/employees').catch(() => ({ employees: [] })),
      ]);
      setSalaries(sRes.salaries);
      setPayments(sRes.payments || []);
      setEmployees(eRes.employees);
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to load payroll.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadData();
  }, [tab, month, year, empFilter, statusFilter]);

  async function handleGenerate(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiRequest('/api/salary/calculate', {
        method: 'POST',
        body: JSON.stringify({
          employeeId: Number(form.employeeId),
          month: Number(form.month),
          year: Number(form.year),
          basicSalary: Number(form.basicSalary || 0),
          allowances: Number(form.allowances || 0),
          incentives: Number(form.incentives || 0),
          overtime: Number(form.overtime || 0),
          deductions: Number(form.deductions || 0),
          advanceSalary: Number(form.advanceSalary || 0),
          otherPayments: Number(form.otherPayments || 0),
          workingDays: Number(form.workingDays || 26),
          notes: form.notes,
        }),
      });
      onNotify('success', 'Monthly payroll calculated with attendance adjustments.');
      setGenOpen(false);
      await loadData();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to calculate payroll.');
    }
  }

  async function handleBulkGenerate() {
    setBulkLoading(true);
    try {
      const res = await apiRequest<{ generatedCount: number; message?: string }>('/api/salary/generate-bulk', {
        method: 'POST',
        body: JSON.stringify({ month, year, workingDays: 26 }),
      });
      onNotify(
        'success',
        res.message || `Bulk payroll generated for up to ${res.generatedCount} active employee(s).`,
      );
      await loadData();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Bulk generation failed.');
    } finally {
      setBulkLoading(false);
    }
  }

  async function handleExportExcel() {
    try {
      await downloadAuthenticatedFile(
        `/api/salary/export?month=${month}&year=${year}`,
        `salary-report-${year}-${String(month).padStart(2, '0')}.xlsx`,
      );
      onNotify('success', 'Salary Excel report downloaded.');
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to export salary Excel.');
    }
  }

  function handleDownloadSlipPdf(s: SalaryRecord) {
    const doc = new jsPDF();
    const period = `${String(s.month).padStart(2, '0')}/${s.year}`;

    doc.setFontSize(16);
    doc.text(companyName || 'CallTracker Enterprise', 14, 18);
    doc.setFontSize(11);
    doc.text(`Salary Slip · Period: ${period}`, 14, 25);
    doc.text(`Status: ${s.paymentStatus}`, 160, 25);

    autoTable(doc, {
      startY: 32,
      head: [['Employee Details', 'Value', 'Attendance Summary', 'Days']],
      body: [
        ['Employee Name', s.employeeName || '', 'Working Days', String(s.workingDays)],
        ['Employee ID', s.employeeCode || '', 'Present Days', String(s.presentDays)],
        ['Department', s.department || '—', 'Half Days', String(s.halfDays)],
        ['Designation', s.designation || '—', 'Absent Days', String(s.absentDays)],
      ],
      styles: { fontSize: 9 },
      headStyles: { fillColor: [29, 78, 216] },
    });

    const afterMeta = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 72;
    autoTable(doc, {
      startY: afterMeta + 8,
      head: [['Earnings', 'Amount (INR)', 'Deductions', 'Amount (INR)']],
      body: [
        ['Basic Salary', s.basicSalary.toFixed(2), 'General Deductions', s.deductions.toFixed(2)],
        ['Allowances', s.allowances.toFixed(2), 'Advance Salary', s.advanceSalary.toFixed(2)],
        ['Incentives', s.incentives.toFixed(2), 'Attendance Deduction', s.attendanceDeduction.toFixed(2)],
        ['Overtime', Number(s.overtime ?? 0).toFixed(2), '', ''],
        ['Other Payments', s.otherPayments.toFixed(2), '', ''],
      ],
      styles: { fontSize: 9 },
      headStyles: { fillColor: [30, 41, 59] },
    });

    const afterLines = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 125;
    doc.setFontSize(12);
    doc.text(`Net Payable Salary: INR ${s.netSalary.toFixed(2)}`, 14, afterLines + 12);
    doc.setFontSize(10);
    doc.text(`Paid Amount: INR ${(s.paidAmount ?? 0).toFixed(2)}`, 14, afterLines + 20);
    if (s.paymentDate) {
      doc.text(`Last Payment: ${s.paymentDate} (${s.paymentMethod || '—'})`, 14, afterLines + 27);
    }
    if (s.notes) {
      doc.setFontSize(9);
      doc.text(`Notes: ${s.notes}`, 14, afterLines + 36);
    }

    doc.save(`salary-slip-${s.employeeCode || s.employeeId}-${period.replace('/', '-')}.pdf`);
    onNotify('success', 'Salary slip PDF downloaded.');
  }

  async function handlePay(e: React.FormEvent) {
    e.preventDefault();
    if (!payTarget) return;
    try {
      await apiRequest(`/api/salary/${payTarget.id}/pay`, {
        method: 'POST',
        body: JSON.stringify({
          ...payForm,
          amount: Number(payForm.amount),
        }),
      });
      onNotify('success', 'Salary payment recorded.');
      setPayTarget(null);
      await loadData();
    } catch (err: unknown) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to record payment.');
    }
  }

  const totalNet = salaries.reduce((a, b) => a + b.netSalary, 0);
  const totalPaid = salaries.reduce((a, b) => a + (b.paidAmount ?? 0), 0);
  const totalOvertime = salaries.reduce((a, b) => a + Number(b.overtime ?? 0), 0);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Salary & Payroll Management"
        subtitle="Attendance-based monthly salary calculation, overtime, incentives, advance deductions, bulk payroll generation, PDF salary slips, and Excel reports."
        actions={
          <>
            {canExport && (
              <Button variant="secondary" size="sm" onClick={handleExportExcel}>
                <Download className="w-3.5 h-3.5" />
                Export Excel
              </Button>
            )}
            {canCreate && (
              <>
                <Button variant="secondary" size="sm" onClick={handleBulkGenerate} disabled={bulkLoading}>
                  <Users className="w-3.5 h-3.5" />
                  {bulkLoading ? 'Generating...' : 'Bulk Generate'}
                </Button>
                <Button size="sm" onClick={() => setGenOpen(true)}>
                  <Plus className="w-4 h-4" />
                  Calculate Payroll
                </Button>
              </>
            )}
          </>
        }
      />

      <div className="inline-flex gap-1 p-1 rounded-lg bg-slate-200/70 dark:bg-slate-800/80">
        <button
          onClick={() => setTab('payroll')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
            tab === 'payroll'
              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
              : 'text-slate-600 dark:text-slate-400'
          }`}
        >
          <IndianRupee className="w-3.5 h-3.5" />
          Monthly Payroll
        </button>
        <button
          onClick={() => setTab('history')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
            tab === 'history'
              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
              : 'text-slate-600 dark:text-slate-400'
          }`}
        >
          <History className="w-3.5 h-3.5" />
          Salary &amp; Payment History
        </button>
      </div>

      <Surface className="p-4 flex flex-wrap gap-3 items-end justify-between">
        <div className="flex flex-wrap gap-3">
          {tab === 'payroll' && (
            <>
              <Select label="Month" value={month} onChange={(e) => setMonth(Number(e.target.value))} className="w-36">
                {Array.from({ length: 12 }, (_, i) => (
                  <option key={i + 1} value={i + 1}>
                    {new Date(2025, i, 1).toLocaleString('en-US', { month: 'long' })}
                  </option>
                ))}
              </Select>
              <Input label="Year" type="number" value={year} onChange={(e) => setYear(Number(e.target.value))} className="w-28" />
            </>
          )}
          <Select label="Employee" value={empFilter} onChange={(e) => setEmpFilter(e.target.value)} className="w-48">
            <option value="">All Employees</option>
            {employees.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name} ({e.employeeCode})
              </option>
            ))}
          </Select>
          <Select label="Status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="w-36">
            <option value="">All Statuses</option>
            <option value="Pending">Pending</option>
            <option value="Partial">Partial</option>
            <option value="Paid">Paid</option>
          </Select>
        </div>
        <div className="flex flex-wrap gap-6 text-right">
          <div>
            <div className="text-xs text-slate-500">Overtime</div>
            <div className="text-lg font-bold tabular-nums font-mono">{formatCurrency(totalOvertime)}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Total Net Payroll</div>
            <div className="text-lg font-bold tabular-nums font-mono">{formatCurrency(totalNet)}</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Disbursed</div>
            <div className="text-lg font-bold tabular-nums font-mono text-emerald-700 dark:text-emerald-400">
              {formatCurrency(totalPaid)}
            </div>
          </div>
        </div>
      </Surface>

      <Surface className="overflow-hidden">
        {loading ? (
          <SkeletonRows rows={4} cols={8} />
        ) : salaries.length === 0 ? (
          <EmptyState
            title="No payroll records found"
            description="Calculate monthly salary for an employee or use Bulk Generate for all active employees."
            actionLabel={canCreate ? 'Calculate Payroll' : undefined}
            onAction={canCreate ? () => setGenOpen(true) : undefined}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-3">Employee / Period</th>
                  <th className="px-4 py-3 text-right">Basic + Allow</th>
                  <th className="px-4 py-3 text-right">Inc. / OT</th>
                  <th className="px-4 py-3 text-right">Deduct + Adv</th>
                  <th className="px-4 py-3 text-right">Att. Deduct</th>
                  <th className="px-4 py-3 text-right">Net Salary</th>
                  <th className="px-4 py-3">Payment Info</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {salaries.map((s) => (
                  <tr key={s.id}>
                    <td className="px-4 py-3">
                      <div className="font-medium">{s.employeeName}</div>
                      <div className="text-xs font-mono text-slate-500">
                        {s.employeeCode} · {String(s.month).padStart(2, '0')}/{s.year} · {s.presentDays}P/{s.halfDays}H/{s.absentDays}A
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-xs">
                      {formatCurrency(s.basicSalary + s.allowances)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-xs">
                      {formatCurrency(s.incentives + Number(s.overtime ?? 0) + s.otherPayments)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-xs text-rose-600">
                      -{formatCurrency(s.deductions + s.advanceSalary)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-xs text-rose-600">
                      -{formatCurrency(s.attendanceDeduction)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold">
                      {formatCurrency(s.netSalary)}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500 tabular-nums">
                      {s.paymentDate ? (
                        <div>
                          <div>{s.paymentDate}</div>
                          <div className="text-[11px]">{s.paymentMethod}</div>
                        </div>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <StatusText status={s.paymentStatus} />
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex gap-1">
                        {canEdit && s.paymentStatus !== 'Paid' && (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                              setPayTarget(s);
                              setPayForm({
                                ...payForm,
                                amount: String(Math.max(0, s.netSalary - (s.paidAmount ?? 0))),
                              });
                            }}
                          >
                            <IndianRupee className="w-3.5 h-3.5" />
                            Pay
                          </Button>
                        )}
                        <Button size="sm" variant="secondary" onClick={() => setSlipTarget(s)}>
                          <FileText className="w-3.5 h-3.5" />
                          Slip
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Surface>

      {tab === 'history' && payments.length > 0 && (
        <Surface className="overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 text-sm font-semibold font-display">
            Disbursement Ledger ({payments.length})
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Payment Date</th>
                  <th className="px-4 py-2.5">Mode</th>
                  <th className="px-4 py-2.5">Reference / UTR</th>
                  <th className="px-4 py-2.5 text-right">Amount</th>
                  <th className="px-4 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
                {payments.map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-2.5">{p.paymentDate}</td>
                    <td className="px-4 py-2.5">{p.paymentMethod}</td>
                    <td className="px-4 py-2.5 font-mono">{p.referenceNo || '—'}</td>
                    <td className="px-4 py-2.5 text-right font-mono font-semibold">{formatCurrency(p.amount)}</td>
                    <td className="px-4 py-2.5"><StatusText status={p.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Surface>
      )}

      {/* Generate Payroll Modal */}
      <Modal open={genOpen} title="Calculate Monthly Payroll" onClose={() => setGenOpen(false)}>
        <form onSubmit={handleGenerate} className="space-y-4">
          <Select
            label="Employee"
            required
            value={form.employeeId}
            onChange={(e) => {
              const emp = employees.find((x) => String(x.id) === e.target.value);
              setForm({
                ...form,
                employeeId: e.target.value,
                basicSalary: emp ? String(emp.basicSalary) : form.basicSalary,
                allowances: emp ? String(emp.defaultAllowances) : form.allowances,
              });
            }}
          >
            <option value="">Select Employee</option>
            {employees.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name} ({e.employeeCode})
              </option>
            ))}
          </Select>
          <div className="grid sm:grid-cols-3 gap-4">
            <Input label="Month (1-12)" type="number" min="1" max="12" required value={form.month} onChange={(e) => setForm({ ...form, month: Number(e.target.value) })} />
            <Input label="Year" type="number" required value={form.year} onChange={(e) => setForm({ ...form, year: Number(e.target.value) })} />
            <Input label="Working Days" type="number" min="1" max="31" required value={form.workingDays} onChange={(e) => setForm({ ...form, workingDays: e.target.value })} />
            <Input label="Basic Salary" type="number" min="0" required value={form.basicSalary} onChange={(e) => setForm({ ...form, basicSalary: e.target.value })} />
            <Input label="Allowances" type="number" min="0" value={form.allowances} onChange={(e) => setForm({ ...form, allowances: e.target.value })} />
            <Input label="Incentives" type="number" min="0" value={form.incentives} onChange={(e) => setForm({ ...form, incentives: e.target.value })} />
            <Input label="Overtime" type="number" min="0" value={form.overtime} onChange={(e) => setForm({ ...form, overtime: e.target.value })} />
            <Input label="Deductions" type="number" min="0" value={form.deductions} onChange={(e) => setForm({ ...form, deductions: e.target.value })} />
            <Input label="Advance Salary" type="number" min="0" value={form.advanceSalary} onChange={(e) => setForm({ ...form, advanceSalary: e.target.value })} />
            <Input label="Other Payments" type="number" min="0" value={form.otherPayments} onChange={(e) => setForm({ ...form, otherPayments: e.target.value })} />
          </div>
          <Input label="Notes" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
            <Button type="button" variant="secondary" onClick={() => setGenOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">Generate Payroll</Button>
          </div>
        </form>
      </Modal>

      {/* Record Payment Modal */}
      <Modal
        open={Boolean(payTarget)}
        title={payTarget ? `Record Payment · ${payTarget.employeeName}` : ''}
        onClose={() => setPayTarget(null)}
        maxWidth="max-w-md"
      >
        <form onSubmit={handlePay} className="space-y-4">
          <Input label="Payment Amount" type="number" step="0.01" required value={payForm.amount} onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })} />
          <Input label="Payment Date" type="date" required value={payForm.paymentDate} onChange={(e) => setPayForm({ ...payForm, paymentDate: e.target.value })} />
          <Select label="Method" value={payForm.paymentMethod} onChange={(e) => setPayForm({ ...payForm, paymentMethod: e.target.value })}>
            <option value="Bank Transfer">Bank Transfer</option>
            <option value="UPI">UPI</option>
            <option value="Cash">Cash</option>
            <option value="Cheque">Cheque</option>
          </Select>
          <Input label="Reference / UTR Number" value={payForm.referenceNo} onChange={(e) => setPayForm({ ...payForm, referenceNo: e.target.value })} />
          <div className="flex justify-end gap-2 pt-3">
            <Button type="button" variant="secondary" onClick={() => setPayTarget(null)}>
              Cancel
            </Button>
            <Button type="submit">Save Payment</Button>
          </div>
        </form>
      </Modal>

      {/* Printable / PDF Salary Slip Modal */}
      <Modal open={Boolean(slipTarget)} title="Salary Slip" onClose={() => setSlipTarget(null)} maxWidth="max-w-2xl">
        {slipTarget && (
          <div className="space-y-5">
            <div className="border-b border-slate-200 dark:border-slate-800 pb-4 flex justify-between items-start">
              <div>
                <h3 className="text-lg font-bold font-display">{companyName}</h3>
                <p className="text-xs text-slate-500">
                  Salary Slip · {String(slipTarget.month).padStart(2, '0')}/{slipTarget.year}
                </p>
              </div>
              <StatusText status={slipTarget.paymentStatus} />
            </div>
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div><span className="text-xs text-slate-500">Employee:</span> <span className="font-medium">{slipTarget.employeeName}</span></div>
              <div><span className="text-xs text-slate-500">Code:</span> <span className="font-mono">{slipTarget.employeeCode}</span></div>
              <div><span className="text-xs text-slate-500">Department:</span> {slipTarget.department || '—'}</div>
              <div><span className="text-xs text-slate-500">Attendance:</span> {slipTarget.presentDays}P · {slipTarget.halfDays}H · {slipTarget.absentDays}A</div>
            </div>
            <div className="grid sm:grid-cols-2 gap-6 border-t border-b border-slate-200 dark:border-slate-800 py-4 text-sm">
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-500">Earnings</div>
                <div className="flex justify-between"><span>Basic Salary</span><span className="font-mono tabular-nums">{formatCurrency(slipTarget.basicSalary)}</span></div>
                <div className="flex justify-between"><span>Allowances</span><span className="font-mono tabular-nums">{formatCurrency(slipTarget.allowances)}</span></div>
                <div className="flex justify-between"><span>Incentives</span><span className="font-mono tabular-nums">{formatCurrency(slipTarget.incentives)}</span></div>
                <div className="flex justify-between"><span>Overtime</span><span className="font-mono tabular-nums">{formatCurrency(Number(slipTarget.overtime ?? 0))}</span></div>
                <div className="flex justify-between"><span>Other Payments</span><span className="font-mono tabular-nums">{formatCurrency(slipTarget.otherPayments)}</span></div>
              </div>
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-500">Deductions</div>
                <div className="flex justify-between"><span>General Deductions</span><span className="font-mono tabular-nums">{formatCurrency(slipTarget.deductions)}</span></div>
                <div className="flex justify-between"><span>Advance Salary</span><span className="font-mono tabular-nums">{formatCurrency(slipTarget.advanceSalary)}</span></div>
                <div className="flex justify-between"><span>Attendance Deduction</span><span className="font-mono tabular-nums">{formatCurrency(slipTarget.attendanceDeduction)}</span></div>
              </div>
            </div>
            <div className="flex items-center justify-between text-base font-bold">
              <span>Net Payable Salary</span>
              <span className="font-mono tabular-nums text-blue-700 dark:text-blue-400">{formatCurrency(slipTarget.netSalary)}</span>
            </div>
            <div className="flex flex-wrap justify-end gap-2 no-print pt-2">
              <Button variant="secondary" onClick={() => setSlipTarget(null)}>
                Close
              </Button>
              <Button variant="secondary" onClick={() => window.print()}>
                <Printer className="w-4 h-4" />
                Print
              </Button>
              <Button onClick={() => handleDownloadSlipPdf(slipTarget)}>
                <Download className="w-4 h-4" />
                Download PDF
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
