# CEnT@HOME Availability Monitor

Private, mobile-first Next.js application that automatically discovers and monitors **CISIA `CEnT@HOME` dates from 10/01/2027 to 31/01/2027** (excluding `CENT@UNI`) every 10 minutes and dispatches one Fast2SMS availability alert per active recipient when a date transitions to `AVAILABLE`.

## Verified Calendar Source

- URL: `https://testcisia.it/calendario.php?tolc=cents&l=gb&lingua=inglese` (configurable via `CISIA_CALENDAR_URL`)
- Rendering: Server-rendered HTML inside `<table id="calendario">` (parsed with `cheerio`, no browser automation required).
- Discovers every upcoming `FORMAT = CENT@HOME` date (`DATE >= today` in `Europe/Rome`), sorted chronologically nearest-first, and preserves historical database records and availability events.
- Marks `AVAILABLE` only on explicit positive state (e.g. `AVAILABLE SEATS` with non-zero seats). Network failures preserve the last known state while logging `FAILED`; parsing/structure failures set `UNKNOWN` without triggering alerts.

## 1. Public View & Admin Authentication

- **`/` (Public Calendar View):** Displays upcoming `CEnT@HOME` dates, availability status, universities, seats, booking deadlines, backend health, last successful check, and next scheduled check without requiring login.
- **`/dashboard` & Control Endpoints (Protected):** Administrative controls (`Check Now`, `Pause/Resume Monitoring`, `Send Test SMS`, `Logout`) require signing in with an authorized phone number (checked against `authorized_users` in Supabase) and a private server-side access code (`ACCESS_CODE` or SHA-256 `ACCESS_CODE_HASH`).
- Repeated incorrect login attempts are rate-limited and temporarily locked out (`LOGIN_MAX_FAILED_ATTEMPTS`, `LOGIN_LOCKOUT_SECONDS`).

## 2. Supabase Setup

1. Create a Supabase project.
2. Open the **SQL Editor** and run the migrations in order:
   - [`supabase/migrations/001_initial_schema.sql`](supabase/migrations/001_initial_schema.sql)
   - [`supabase/migrations/002_one_time_status_report.sql`](supabase/migrations/002_one_time_status_report.sql)
   - [`supabase/migrations/003_security_hardening.sql`](supabase/migrations/003_security_hardening.sql)
3. Add your authorized Indian phone numbers (E.164 format, e.g. `+919876543210`) using [`supabase/seed.example.sql`](supabase/seed.example.sql), assigning `role = 'admin'` to the operator account (`monitored_dates` rows are populated automatically on calendar checks).

## 3. Fast2SMS Alerts Setup

Fast2SMS Quick SMS API (`POST https://www.fast2sms.com/dev/bulkV2`) is used **only** for availability alerts and manual test notifications:

1. Set `FAST2SMS_API_KEY` and `FAST2SMS_ROUTE=q` in server environment variables.
2. Ensure authorized recipients in `public.authorized_users` are Indian mobile numbers (`+91XXXXXXXXXX`); the sender formats them into the 10-digit strings expected by Fast2SMS.
3. Set `FAST2SMS_TEST_MODE=true` (or `SAFE_TEST_MODE=true`) during automated or dry-run testing to suppress real SMS sends.

## 4. Environment Variables

Copy `.env.example` to `.env.local` for local runs and configure the same variables in Vercel:

- `SUPABASE_URL`
- `SUPABASE_ANON_KEY` (optional; server uses `SUPABASE_SERVICE_ROLE_KEY`)
- `SUPABASE_SERVICE_ROLE_KEY`
- `FAST2SMS_API_KEY`
- `FAST2SMS_ROUTE` (default `q`)
- `FAST2SMS_TEST_MODE` (default `false`)
- `SESSION_SECRET` (32+ byte random string)
- `CRON_SECRET` (32+ byte random string)
- `ACCESS_CODE` or `ACCESS_CODE_HASH`
- `LOGIN_MAX_FAILED_ATTEMPTS` (default `5`)
- `LOGIN_LOCKOUT_SECONDS` (default `900`)
- `ADMIN_PHONE_NUMBERS` (optional comma-separated E.164 admin filter for test notifications)
- `CISIA_CALENDAR_URL` (defaults to `https://testcisia.it/calendario.php?tolc=cents&l=gb&lingua=inglese`)
- `CHECK_INTERVAL_SECONDS` (default `600` = 10 minutes)

## 5. Production Deployment & Permanent 10-Minute Scheduler

1. Deploy this project to Vercel with all environment variables configured (including `CHECK_INTERVAL_SECONDS=600` and `CRON_SECRET`).
2. [`vercel.json`](vercel.json) intentionally defines no Vercel Cron jobs (`{}`) because Vercel Hobby plans reject sub-daily cron schedules.
3. `/api/cron/check` remains active and protected by `Authorization: Bearer <CRON_SECRET>` (or `x-cron-secret`).
4. To run checks every 10 minutes on Vercel Hobby, configure an external scheduler (after deployment succeeds) to send `GET` or `POST` requests every 10 minutes to `https://<your-production-domain>/api/cron/check` with header `Authorization: Bearer <CRON_SECRET>`.
   - *(If you later upgrade to Vercel Pro, you may optionally add a `*/10 * * * *` cron in `vercel.json`.)*

## 6. Local Verification

```bash
npm install
npm test
npm run typecheck
npm run build
npm run dev
```
