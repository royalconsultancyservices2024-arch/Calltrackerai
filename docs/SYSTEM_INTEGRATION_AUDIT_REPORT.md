# System Integration Audit Report — Call Tracker Management System

**Audit Date:** December 21, 2026  
**Environment:** Live AI Studio Full-Stack App (`http://localhost:3000`, Cloud SQL PostgreSQL `ai-studio-0e18e8b3`)  
**External Reference Backend Checked:** `https://calltracker-f1xl.onrender.com/api/health` (`200 OK`)

---

## 1. Executive Summary

All **16 modules** of the Call Tracker Management System were audited end-to-end against the live PostgreSQL database, Express API routes, production Vite build output, authentication/RBAC guards, and Excel/CSV export generators.

- **6 real defects** were identified and **fixed** (4 dashboard scoping/accuracy bugs, 1 production-build hero image bug, and 1 partial-update API bug on visits), plus semantic status color mapping in `StatusText`.
- **All 16 modules passed** live CRUD, relationship, export, RBAC, and regression checks using temporary records that were completely removed afterward.
- **Production data preserved:** Database table counts after testing exactly match the pre-audit baseline. Zero dummy or fake records remain.

---

## 2. Working Features (Verified Live)

| # | Module | Verified Capabilities | Status |
|---|---|---|---|
| 1 | Admin & Super Admin Login | `POST /api/auth/login`, `GET /api/auth/me`, unauthenticated `401` guard | PASS |
| 2 | Employee Login | Real bcrypt password login via `POST /api/auth/login`, `/api/auth/me`, immediate session revocation (`403`) on deactivation | PASS |
| 3 | Employee Management | Create, List, Search, Update, Deactivate (`DELETE /api/employees/:id`) | PASS |
| 4 | Customer Management | Create, Search, CSV export (`GET /api/customers/export`), Excel export (`?format=xlsx`) | PASS |
| 5 | Call Management | Create with Customer/Employee FK linking, overdue follow-up generation, `GET /api/customers/:id/history` | PASS |
| 6 | Customer Visit Management | Create with GPS lat/lng, full & partial `PUT /api/visits/:id` preserving untouched fields | PASS |
| 7 | Attendance Management | Admin mark (`Late` status), Holiday creation, Excel export (`GET /api/attendance/export`) | PASS |
| 8 | Leave Management | Apply leave, list/filter leaves, employee-scoped dashboard count | PASS |
| 9 | Salary Management | Calculate with `basicSalary`, `allowances`, `incentives`, `overtime`, `deductions` (`Late` counted as present: net `32000`), Excel export (`GET /api/salary/export`) | PASS |
| 10 | Follow-up Management | `GET /api/followups` with `isOverdue`, `isToday`, call purpose & summary | PASS |
| 11 | Live GPS Tracking | `POST /api/locations` (employee token), `GET /api/locations/live` (`fleet` online status), `GET /api/locations/history/:employeeId` | PASS |
| 12 | Notifications | `POST /api/notifications/check-overdue-followups`, list, mark read | PASS |
| 13 | Reports & Analytics | All 13 report slugs (`employees`, `customers`, `calls-daily`, `calls-monthly`, `calls`, `visits`, `attendance`, `gps`, `performance`, `followups`, `salary`, `leaves`, `pending-work`) + `.xlsx` export | PASS |
| 14 | User Roles & Permissions | `GET /api/roles` (4 roles, 52 permissions); employee blocked (`403`) from admin role routes | PASS |
| 15 | Company Settings & Backup | `GET /api/settings`, `GET /api/admin/backup` verified stripped of `passwordHash` / bcrypt hashes | PASS |
| 16 | Audit Logs | `GET /api/audit-logs`, `.xlsx` export, automatic audit logging on mutations | PASS |

### Static Code & Hygiene Checks
- `window.alert` / `window.open`: **0 occurrences**
- `console.log` / `TODO` / `FIXME`: **0 occurrences** in `src/` and `server/`
- Hardcoded Render/localhost URLs in components/routes: **0 occurrences**
- Production hero image bundle: `dist/assets/login_enterprise_office_1797836425718-BBNEUJw1.jpg` (`857,407` bytes) confirmed bundled and referenced from `dist/assets/index-*.js`

---

## 3. Failed Features Found & Fixed During Audit

| ID | File | Issue Found | Fix Applied | Regression Verified |
|---|---|---|---|---|
| **Bug #1** | `server/routes/dashboard.ts` | Employee dashboard leaked **all** employees' `pendingLeaves` and `callsLast30Days` counts. | Scoped both queries with `and(..., eq(..., empId))` when `req.auth.userType === 'employee'`. | PASS (`pendingLeaves === 0`, `callsLast30Days === 1` for emp1 while admin saw `2`) |
| **Bug #2** | `server/routes/dashboard.ts` | `kpis.todayAttendance` excluded `status === 'Late'` records. | Updated filter to include `'Present'`, `'Late'`, and `'Half Day'`. | PASS (`todayAttendance >= 1` for Late mark) |
| **Bug #3** | `server/routes/dashboard.ts` | Monthly attendance doughnut chart excluded `status === 'Late'` from `present`, and `late` only checked `a.isLate`. | Included `a.status === 'Late'` in `present` and `a.isLate \|\| a.status === 'Late'` in `late`. | PASS (`present >= 1`, `late >= 1`) |
| **Bug #4** | `server/routes/dashboard.ts` & `src/components/DashboardView.tsx` | Overdue pending follow-ups (`followupDate < today`) were filtered out of the dashboard follow-ups list even though KPIs counted them. | Removed `followupDate >= today` filter, renamed heading to **Pending & Overdue Follow-ups**, and highlighted overdue dates in rose text. | PASS (yesterday's follow-up returned in `upcomingFollowups`) |
| **Bug #5** | `src/components/LoginView.tsx` | String literal path `/src/assets/images/login_enterprise_office_1797836425718.jpg` was not copied into `dist/` by Vite (404 in production). | Switched to static ES `import HERO_IMG from '../assets/images/login_enterprise_office_1797836425718.jpg';`. | PASS (file present in `dist/assets/` & referenced in bundle) |
| **Bug #6** | `server/routes/operations.ts` | `PUT /api/visits/:id` required every mandatory field even for partial updates (e.g., check-out status change), returning `400`. | Safely merged incoming fields over the `existing` visit record before running full `visitSchema.safeParse()`. | PASS (partial `{ status, checkOutTime, customerFeedback }` returned `200` and preserved all existing fields) |
| **UI Polish** | `src/components/ui/Primitives.tsx` | `StatusText` lacked semantic colors for `overdue`, `late`, `rescheduled`, and `customer not available`. | Added `late`/`rescheduled` (amber) and `overdue`/`customer not available` (rose). | PASS (`tsc --noEmit` & Vite build) |

---

## 4. Missing / Optional Enhancements

These items are **not broken**, but worth planning as follow-ups:
1. **Employee Reset Password UI Button:** Backend route `POST /api/employees/:id/reset-password` exists and works, whereas only Admin password reset is currently wired in the UI (`RolesView.tsx`). Adding a Reset Password action button to `EmployeesView.tsx` will expose this capability to admins.
2. **Firebase Cloud Messaging (FCM) Push Setup:** In-app notifications and overdue follow-up detection work end-to-end; background Android push alerts require uploading `google-services.json` and configuring server FCM credentials.
3. **Password-Login Hard Refresh Persistence:** Custom JWTs are intentionally stored only in JS memory (`memoryJwtToken` in `src/lib/api.ts`) to prevent XSS theft from `localStorage`. Firebase Google SSO persists across refreshes; password-login users must re-authenticate after a full browser refresh unless migrated to `HttpOnly; Secure; SameSite=None` cookies.
4. **Full Browser Automated Click-Through:** All API endpoints, exports, RBAC checks, and production build assets were verified programmatically; interactive mobile-viewport visual inspection in a real browser/device should be performed after deploying to production.

---

## 5. Backend Issues & Environment Configuration

1. **Separate Databases (AI Studio Cloud SQL vs External Render API):**
   - This app connects to its **Cloud SQL PostgreSQL** instance (`ai-studio-0e18e8b3`).
   - The external Render API (`https://calltracker-f1xl.onrender.com`) responds `200 OK` (`{"success":true,"message":"Call Tracker API is running"}`) and runs against a **separate Render PostgreSQL database**.
   - Records created on Render will **not** appear inside this app unless both point to the same PostgreSQL instance or data is migrated via `pg_dump` / `pg_restore`.
2. **`JWT_SECRET` Environment Variable Not Pinned:**
   - In `src/middleware/auth.ts`, when `process.env.JWT_SECRET` is missing, the server generates a random CSPRNG secret at startup.
   - **Impact:** Restarting the server invalidates all active password-login JWTs immediately. **Required fix for production:** Set a persistent, high-entropy `JWT_SECRET` in the server environment.

---

## 6. Database Issues & Clean Baseline Verification

All **19 tables** in the `public` schema are healthy and aligned with Drizzle (`salary.overtime` confirmed present). No orphan or dummy records were found.

| Table | Pre-Audit Count | Post-Audit Count |
|---|---:|---:|
| `admins` | 1 | 1 |
| `app_settings` | 7 | 7 |
| `audit_logs` | 5 | 5 |
| `employee_sessions` | 7 | 7 |
| `permissions` | 52 | 52 |
| `roles` | 4 | 4 |
| `employees` | 0 | 0 |
| `customers` | 0 | 0 |
| `calls` | 0 | 0 |
| `customer_visits` | 0 | 0 |
| `attendance` | 0 | 0 |
| `holidays` | 0 | 0 |
| `leave_requests` | 0 | 0 |
| `salary` | 0 | 0 |
| `salary_payments` | 0 | 0 |
| `followups` | 0 | 0 |
| `employee_locations` | 0 | 0 |
| `notifications` | 0 | 0 |
| `users` | 0 | 0 |

---

## 7. Required Next Actions for Production Launch

1. Set a persistent `JWT_SECRET` environment variable on the hosting server.
2. Decide on a single canonical PostgreSQL database (either migrate Render data into Cloud SQL or point the deployed backend to the Render database).
3. *(Optional)* Add an Employee **Reset Password** button in `EmployeesView.tsx` wired to the existing `POST /api/employees/:id/reset-password` endpoint.
4. *(Optional)* Move custom JWT auth to `HttpOnly; Secure; SameSite=None` cookies if password-login sessions must survive hard browser refreshes.
5. *(Optional)* Configure FCM (`google-services.json` + server key) when enabling background Android push notifications.
