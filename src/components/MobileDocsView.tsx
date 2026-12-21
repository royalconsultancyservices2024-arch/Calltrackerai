import React from 'react';
import { Smartphone, Database, Terminal, BookOpen } from 'lucide-react';
import { PageHeader, Surface } from './ui/Primitives.tsx';

export function MobileDocsView() {
  const endpoints = [
    ['POST', '/api/auth/login', 'Admin/Employee login (email, code, or mobile + bcrypt password)'],
    ['GET', '/api/auth/me', 'Fetch current authenticated user profile and RBAC permissions'],
    ['POST', '/api/auth/logout', 'Revoke current session token'],
    ['GET', '/api/dashboard/summary', 'Live PostgreSQL KPIs and Chart.js datasets'],
    ['GET / POST / PUT / DELETE', '/api/employees', 'Employee management & safe deactivation'],
    ['GET / POST / PUT', '/api/pacs', 'PACS directory (alias /api/customers), docs, Excel/CSV import/export, history'],
    ['GET / POST / PUT', '/api/calls', 'Call logging with automatic follow-up generation'],
    ['GET / POST', '/api/visits', 'PACS field visits with GPS coordinates'],
    ['POST / GET', '/api/locations', 'Live GPS upload, fleet status (online/stale/offline), route history'],
    ['POST / GET', '/api/attendance/check-in', 'Attendance check-in/out & monthly calendar'],
    ['GET / POST / PUT', '/api/leaves & /:id/cancel', 'Leave applications, Other type, balances, approvals & cancellations'],
    ['GET / POST', '/api/salary/calculate & /generate-bulk', 'Attendance-based payroll (with overtime), bulk run & .xlsx export'],
    ['GET / POST / PUT / DELETE', '/api/notifications & /check-overdue-followups', 'Unread/read alerts, overdue reminders & broadcasts'],
    ['GET', '/api/reports/:type', '12 operational reports incl. pending-work (JSON, CSV, Excel .xlsx)'],
    ['GET / POST / PUT', '/api/roles & /api/admins/:id/reset-password', 'RBAC matrix, admin editing, password reset & forced logout'],
    ['GET / PUT', '/api/settings/:key', 'Company, shift, GPS, payroll, notification & backup settings'],
    ['GET', '/api/audit-logs?format=xlsx', 'Filtered, paginated audit logs with Excel export'],
    ['GET', '/api/admin/backup', 'Super Admin sanitized PostgreSQL JSON backup export'],
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Mobile App, Migrations & API Docs"
        subtitle="Reference files included in the repository for your Flutter Android app, non-destructive PostgreSQL migrations, Render, and GitHub deployment."
      />

      <div className="grid md:grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { icon: Smartphone, title: 'Flutter Android App', path: '/flutter_app/', desc: 'Complete Android companion app source connected to the REST API.' },
          { icon: Database, title: 'SQL Schema & Migration', path: '/database/migrations/001_upgrade_calltracker.sql', desc: 'Non-destructive CREATE IF NOT EXISTS / ALTER migration preserving live data.' },
          { icon: BookOpen, title: 'API Documentation', path: '/docs/API.md', desc: 'Full endpoint reference, request bodies, auth headers, and status codes.' },
          { icon: Terminal, title: 'Render & GitHub Guide', path: '/docs/DEPLOYMENT.md', desc: 'Step-by-step setup, env vars, migrations, and security checklist.' },
        ].map((item) => (
          <Surface key={item.title} className="p-5 space-y-2">
            <item.icon className="w-5 h-5 text-blue-700 dark:text-blue-400" />
            <div className="font-semibold text-sm font-display text-slate-900 dark:text-slate-100">{item.title}</div>
            <div className="font-mono text-[11px] text-blue-700 dark:text-blue-400 break-all">{item.path}</div>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">{item.desc}</p>
          </Surface>
        ))}
      </div>

      <Surface className="p-5 space-y-2 border-blue-200 dark:border-blue-800 bg-blue-50/40 dark:bg-blue-950/20">
        <div className="text-sm font-semibold font-display text-slate-900 dark:text-slate-100">
          Android GPS Permission &amp; Event-Only Location Policy (IST)
        </div>
        <ul className="text-xs text-slate-600 dark:text-slate-300 list-disc pl-5 space-y-1 leading-relaxed">
          <li>Request <span className="font-mono">ACCESS_FINE_LOCATION</span> and <span className="font-mono">ACCESS_COARSE_LOCATION</span> at runtime before Attendance Check-in/Check-out and PACS Visit Check-in/Check-out.</li>
          <li><strong>No continuous background tracking:</strong> Location is captured strictly on explicit Attendance and PACS Visit actions (<span className="font-mono">isTracking: false</span>).</li>
          <li><strong>No fake coordinates:</strong> If permission is denied, GPS is unavailable, or lookup times out, pass <span className="font-mono">latitude: null, longitude: null</span> with <span className="font-mono">gpsStatus: &quot;denied&quot; | &quot;unavailable&quot; | &quot;timeout&quot;</span>.</li>
          <li>Pass real GPS <span className="font-mono">accuracy</span> (meters) with every capture; all server timestamps are recorded in <strong>India Standard Time (Asia/Kolkata)</strong>.</li>
        </ul>
      </Surface>

      <Surface className="overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 text-sm font-semibold font-display">
          REST API Quick Reference
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Method</th>
                <th className="px-4 py-2.5">Endpoint</th>
                <th className="px-4 py-2.5">Purpose</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {endpoints.map(([method, endpoint, desc]) => (
                <tr key={endpoint}>
                  <td className="px-4 py-2.5 font-mono font-semibold text-blue-700 dark:text-blue-400 whitespace-nowrap">{method}</td>
                  <td className="px-4 py-2.5 font-mono whitespace-nowrap">{endpoint}</td>
                  <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">{desc}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Surface>
    </div>
  );
}
