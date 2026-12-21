# CallTracker Enterprise — REST API Documentation

Base URL (Render Production): `https://calltracker-f1xl.onrender.com`  
All protected endpoints require header: `Authorization: Bearer <JWT_OR_FIREBASE_ID_TOKEN>`

## Authentication & Sessions
- `GET /api/auth/status` — Checks if initial Super Admin setup is required.
- `POST /api/auth/bootstrap-admin` — One-time first-run Super Admin registration (locks automatically once an admin exists).
- `POST /api/auth/login` — Body: `{ identifier, password, userType: "auto" | "admin" | "employee" }`. Returns `{ token, user }`.
- `GET /api/auth/me` — Returns current authenticated profile and RBAC module permissions.
- `POST /api/auth/logout` — Revokes active JWT session.
- `POST /api/auth/change-password` — Updates current user password using bcrypt (cost 12).
- `GET /api/auth/sessions` — Lists active & historical login sessions (Admin/Manager).
- `POST /api/auth/sessions/:id/revoke` — Force-logs out an active session immediately.
- `GET /api/auth/login-history/:employeeId` — Employee session & audit history.

## Dashboard & Core Modules
- `GET /api/dashboard/summary` — Live PostgreSQL KPIs, 14-day call series, 6-month performance, attendance mix.
- `GET / POST /api/employees`, `PUT /api/employees/:id`, `DELETE /api/employees/:id` (safe deactivate), `POST /api/employees/:id/documents`, `POST /api/employees/:id/reset-password`.
- `GET / POST /api/customers`, `PUT /api/customers/:id`, `GET /api/customers/:id/history`, `POST /api/customers/import`, `GET /api/customers/export`.
- `GET / POST /api/calls`, `PUT /api/calls/:id`.
- `GET /api/followups` — Returns enriched follow-ups with `callPurpose`, `previousCallStatus`, `previousCallDate`, `isOverdue`, `isToday`, and `summary` counts.
- `PUT /api/followups/:id` — Updates status (`Pending`, `Completed`, `Missed`, `Cancelled`) & notes.
- `GET / POST / PUT /api/visits`, `GET /api/visits/:id` — Field visits with actual device GPS, photo validation, check-in/out, pagination, and Daily/Weekly/Monthly reports.

## Workforce, GPS, Leaves & Payroll
- `POST /api/locations` — Store actual employee GPS coordinates (`latitude`, `longitude`, `accuracy`, `isTracking`).
- `GET /api/locations/live` — Latest position per employee with server-calculated `online` / `stale` / `offline` status.
- `GET /api/locations/history/:employeeId?date=YYYY-MM-DD` — Daily route polyline points and Haversine distance in km.
- `GET /api/attendance`, `POST /api/attendance/check-in`, `POST /api/attendance/check-out`, `POST /api/attendance/mark`, `PUT /api/attendance/:id`, `POST /api/attendance/mark-absent-bulk`, `POST /api/attendance/sync-leaves`, `GET /api/attendance/export`.
- `GET / POST / PUT / DELETE /api/holidays`.
- `GET /api/leaves?status=&leaveType=&month=YYYY-MM&employeeId=&search=` — Filtered leave list, yearly balances, and summary KPIs.
- `POST /api/leaves` — Supports `Casual`, `Sick`, `Earned`, `Unpaid`, `Emergency`, `Other`.
- `PUT /api/leaves/:id/review` — Admin Approve/Reject with notification & audit log.
- `PUT /api/leaves/:id/cancel` — Cancel Pending leave (owner) or Pending/Approved leave (Admin/Manager).
- `GET /api/salary?month=&year=&employeeId=&status=` — Enriched payroll records with `overtime`, `paymentDate`, `paymentMethod`, and `payments` ledger.
- `POST /api/salary/calculate` — Attendance-based payroll calculation including `overtime`, `incentives`, `deductions`, `advanceSalary`, and `otherPayments` (counts `Present` + `Late`).
- `POST /api/salary/generate-bulk` — Bulk generates payroll rows for active employees (idempotent per employee/month/year).
- `GET /api/salary/export?month=&year=` — Downloads real Excel `.xlsx` salary report.
- `POST /api/salary/:id/pay` — Records payment, updates status (`Partial`/`Paid`), sends employee notification & logs audit entry.

## Notifications, Reports, RBAC, Audit & Backup
- `GET /api/notifications?filter=all|unread|read`, `POST /api/notifications`, `PUT /api/notifications/read-all`, `PUT /api/notifications/:id/read`, `DELETE /api/notifications/:id`.
- `POST /api/notifications/check-overdue-followups` — Idempotently generates overdue follow-up reminder notifications.
- `GET /api/roles`, `PUT /api/roles/:roleId/permissions` (Super Admin only).
- `POST /api/admins`, `PUT /api/admins/:id`, `PUT /api/admins/:id/status`, `POST /api/admins/:id/reset-password` (Super Admin only).
- `GET /api/reports/:type?fromDate=&toDate=&employeeId=&customerId=&status=&search=&sortBy=&sortDir=asc|desc&page=&pageSize=&format=json|csv|xlsx`  
  **12 Report Types**: `employees`, `customers`, `calls-daily`, `calls-monthly`, `visits`, `attendance`, `leaves`, `salary`, `gps`, `performance`, `followups`, `pending-work`.
- `GET /api/audit-logs?search=&action=&entityType=&fromDate=&toDate=&page=&pageSize=&format=json|xlsx`.
- `GET /api/admin/backup` — Super Admin only. Downloads sanitized PostgreSQL JSON snapshot (`passwordHash` and active session tokens excluded) and logs `DOWNLOAD_BACKUP`.
- `GET /api/settings`, `PUT /api/settings/:key` (`company`, `attendance`, `gps`, `notifications`, `payroll`, `theme`, `backup`).
