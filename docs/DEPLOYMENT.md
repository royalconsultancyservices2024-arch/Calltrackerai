# CallTracker Enterprise — Installation, Migration, Backup & Deployment Guide

## 1. Environment Variables
Copy `.env.example` to `.env` (never commit `.env` to GitHub) and fill in:
- `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`
- `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD` (for schema migrations only)
- `JWT_SECRET` (strong random 32+ byte secret on Render)
- `CORS_ALLOWED_ORIGINS` (comma-separated frontend domains)
- `VITE_GOOGLE_MAPS_API_KEY` (restricted to HTTP referrers + Maps JavaScript API)

## 2. Database Migration (Safe on Existing Production Data)
1. Back up your PostgreSQL database first:
   ```bash
   pg_dump "$DATABASE_URL" > backup_calltracker_$(date +%F).sql
   ```
2. Push schema changes non-destructively (Drizzle):
   ```bash
   npx drizzle-kit push --config=src/db/drizzle.config.ts
   ```
   Or apply SQL migrations in `database/migrations/` (all statements are non-destructive and preserve existing employees, customers, calls, visits, attendance, and admin records).

## 3. Backup & Restore Procedure
- **In-App Sanitized Backup (Super Admin)**: Navigate to **Settings & Audit** → **Download DB Backup (JSON)** (`GET /api/admin/backup`). Password hashes and active session tokens are intentionally stripped from JSON exports.
- **Full Disaster Recovery Backup (PostgreSQL)**:
  ```bash
  pg_dump --format=custom --no-owner "$DATABASE_URL" -f calltracker_$(date +%F).dump
  ```
- **Restore**:
  ```bash
  pg_restore --clean --if-exists --no-owner -d "$DATABASE_URL" calltracker_YYYY-MM-DD.dump
  ```
- Store backups off-site in encrypted storage and verify restore integrity periodically.

## 4. Local Installation & Build
```bash
npm install
npm run build
npm start
```

## 5. Render Deployment
1. Push your updated code to GitHub (`royalconsultancyservices2024-arch/CallTracker`).
2. On Render Web Service:
   - Build Command: `npm install && npm run build`
   - Start Command: `npm start`
   - Add all environment variables in Render Dashboard → Environment.
3. Verify `GET https://calltracker-f1xl.onrender.com/api/health` returns `{ "ok": true }`.

## 6. First-Run Super Admin Setup
- On a fresh database with zero admins, open the app login screen and complete the **Initialize Super Admin** form (or sign in with Google once). The bootstrap route locks permanently once the first admin exists.

## 7. Flutter Android App & Push / Background GPS Setup
```bash
cd flutter_app
flutter pub get
flutter build apk --release --dart-define=API_BASE_URL=https://calltracker-f1xl.onrender.com
```
- **Location Permissions**: Declare `ACCESS_FINE_LOCATION` and `ACCESS_COARSE_LOCATION` in `android/app/src/main/AndroidManifest.xml`. If enabling background route tracking on Android 10+, also add `ACCESS_BACKGROUND_LOCATION`, display a clear foreground notification & in-app consent prompt before requesting it, and allow employees to stop tracking at any time.
- **Push Notifications (FCM)**: To receive real-time Android push alerts when the app is closed, configure Firebase Cloud Messaging (FCM) with `google-services.json` in `flutter_app/android/app/`, register the device token with your backend, and store your FCM service account credentials securely in server environment variables (never in client code or Git).
