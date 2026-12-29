# Missouri Construction Service — Project Context

## About the Owner
Chaun — St. Louis-based real estate investor and contractor, 25+ years experience.
- **Email:** missouriconstructionservice@gmail.com
- **Companies:** Missouri Construction Service, Midwest Investor Services, Luxe Property Solutions, BRRRR8
- **Tech preference:** Plain HTML/CSS/JS. No frameworks, no build steps unless necessary.

## This Project
**Missouri Construction Service** — main company website for the construction/contracting business.

- **Domain:** missouriconstructionservice.com
- **GitHub:** github.com/chaunformayor/mcs-redesign
- **Deployed on (since 2026-11-26):** the Oracle "web" server, as the Docker container `mcs`. Every push to `main` is live about 1–2 minutes later (the server checks GitHub every 2 minutes, rebuilds, health-checks `/healthz`, and rolls back on failure). Server setup, settings and backups are documented in the private `oracle-servers` repo (`web/`).
- **Before that:** Vercel (team: chauns-projects, project `mcs-redesign`). The domain no longer points to it, its builds had been failing since the API grew past 12 functions, and `vercel.json` now turns its Git builds off.
- **Local path:** `C:\Users\demet\mcs-redesign\`

## Workflow: test on staging first, then go live
- `main` is the live site. Every push to it is live in 1–2 minutes, so don't push untested work there.
- `staging` is a separate copy of the site at **https://staging.missouriconstructionservice.com** (until its DNS exists: https://mcs-staging.163-192-102-55.sslip.io). It runs the `staging` branch in the container `mcs-staging` with its own database (`mcs-staging-db`), its own admin login and encryption key, made-up HR data, and a copy of the public site content (blog, projects, testimonials). It has no email (Brevo), no Blob photo storage and no live data. Every page shows an orange STAGING badge.
- To change the site: work on the `staging` branch in its own checkout (`git worktree add ../mcs-staging staging`, so the shared main checkout isn't disturbed), push it, wait about 2 minutes, and test at the staging address. Only after the owner has seen it and says to go live: update `staging` from `main`, then `git push origin staging:main`.
- Database changes (a new SQL file): run it on staging first with `web/host/mcs-run-sql.sh staging <file.sql>` (oracle-servers repo), test, then run it on live (`live`) just before merging to `main`.
- Staging's deploy takes the same path as live: the server checks GitHub every 2 minutes, rebuilds, health-checks and rolls back on failure.

## Stack
- **Frontend:** Plain HTML/CSS/JS — no framework
- **Backend:** `server.js` (Express) runs the same `api/*.js` handlers Vercel used to run, at the same URLs, serves the pages with clean URLs, and serves only page and image files (never code or notes). It also limits attempts: admin login 5 per 15 min, forms 10 per 15 min.
- **Database:** Neon Postgres (serverless PostgreSQL, free tier). Neon org "MISSOURI CONSTRUCTION SERVICE", project `cold-meadow-76612804`.
- **ORM:** Prisma 5 — schema at `prisma/schema.prisma`
- **Auth:** JWT (via `jose`) in httpOnly cookies — `lib/auth.js`
- **Image uploads:** Vercel Blob (`@vercel/blob`) + formidable for multipart parsing
- **Styling:** `shared.css` used across all pages

## Pages
| File | URL | Notes |
|------|-----|-------|
| `index.html` | `/` | Homepage |
| `about.html` | `/about` | About page |
| `services.html` | `/services` | Services |
| `portfolio.html` | `/portfolio` | Pulls live projects from DB |
| `blog.html` | `/blog` | Pulls published posts from DB |
| `blog-post.html` | `/blog/:slug` | Individual post page (rewrite in vercel.json) |
| `contact.html` | `/contact` | Contact + quote request forms (wired to API) |
| `admin.html` | `/admin` | Admin SPA (JWT protected) |
| `admin-login.html` | `/admin-login` | Login page |
| `estimator.html` | `/estimator` | MCS Rehab Estimator (JWT protected, embedded in admin via iframe under Tools > Rehab Estimator). Tabbed internal cost estimator (Framing/Finishes/Flooring/Kitchen/Bathrooms/Exterior/Fees/Summary) with fully editable line items (name, qty, mat $/unit, labor hrs), add/delete rows, 10% material waste factor, $75/hr 2-person crew labor rate, and a "Generate Client-Facing Estimate" button that produces a Conservative/Full-Scope lump-sum client view (no line-item pricing) with print-to-PDF support. Auth guard pings `/api/admin/dashboard` on load and redirects to `/admin-login` on a 401 (same pattern as admin.html's `api()` helper) since it's a standalone static page outside the SPA shell. That page-side check is not protection on its own: `server.js` refuses to send the file without a signed-in admin (`ADMIN_ONLY`). Add any other internal page to that list.

| `emergency.html` | `/emergency` | Call button, plus a short request form with an optional photo. The form shows only when `BREVO_API_KEY` is set. |
| `site.js` | `/site.js` | Phone menu and call bar on the public pages (the only `.js` file served) |
| `portal.html` | `/portal` (invite and reset links are `/portal#t=…`) | Sign-in for employees, clients and vendors (admins are sent on to `/admin`). Employees see their own pay stubs and year-to-date pay, signed paperwork (SSN hidden), documents the office shared, and their details. Clients and vendors get a welcome page, their details and password for now. |
| `onboard.html` | `/onboard#t=…` | Public new-hire paperwork from an emailed one-time link: personal info + W-4 and MO W-4 (W-2), or W-9 (1099). Year-specific amounts and wording live here and at the top of `api/onboard.js`; update both for the 2027 W-4. |

## API Endpoints
| File | Route | Purpose |
|------|-------|---------|
| `api/public.js` | `/api/public?type=blog\|post\|projects` | Public data (no auth) |
| `api/inquiries.js` | `/api/inquiries` | Public contact form POST |
| `api/quotes.js` | `/api/quotes` | Public quote request POST |
| `api/admin/auth.js` | `/api/admin/auth` | POST login, DELETE logout |
| `api/admin/dashboard.js` | `/api/admin/dashboard` | Stats overview |
| `api/admin/blog.js` | `/api/admin/blog?id=` | Blog CRUD |
| `api/admin/projects.js` | `/api/admin/projects?id=` | Projects CRUD |
| `api/admin/testimonials.js` | `/api/admin/testimonials?id=` | Testimonials CRUD |
| `api/admin/inquiries.js` | `/api/admin/inquiries?id=` | Inquiries list + status update |
| `api/admin/quotes.js` | `/api/admin/quotes` | Quote requests list |
| `api/admin/settings.js` | `/api/admin/settings` | Site settings GET/POST |
| `api/admin/upload.js` | `/api/admin/upload` | Image upload to Vercel Blob; employee documents go encrypted into the database instead (never Blob, whose links are public) |
| `api/admin/employees.js` | `/api/admin/employees?section=` | HR: employees, `payroll`, `docs`, `file`, `invite`, `onboarding`, `forms`, `reveal`, `schedule` (two-week pay periods, checks printed the Thursday after a period ends; check numbers) |
| `api/onboard.js` | `/api/onboard` | Public new-hire paperwork (the invite token is the credential) |
| `api/portal.js` | `/api/portal?action=` | Portal: `login`, `logout`, `me`, `link-info`, `set-password`, `change-password`, `profile`, `paystubs`, `stub`, `paperwork`, `documents`, `file`. Every read is limited to the signed-in person's own employee record. |
| `api/admin/portal.js` | `/api/admin/portal?section=` | Admin: `users` (list, edit, turn off, delete), `invite`, `link` (new invite or reset link), `permissions` (what each role may do), `events` (activity log) |

**Important:** The [id].js pattern is NOT used. All single-item operations use `?id=` query params on the parent file (e.g. `/api/admin/blog?id=5`).

## Database (Neon Postgres)
Tables: `inquiries`, `quote_requests`, `blog_posts`, `projects`, `project_images`, `testimonials`, `site_settings`, and for HR `employees`, `payroll_records`, `employee_documents` (`seed-hr-tables.sql`), `onboarding_invites`, `tax_forms`, `employee_files` (`seed-onboarding-tables.sql`). Emergency photos are in `request_photos` (created by `lib/photos.js` on first use). `payroll_records.check_number` comes from `seed-check-numbers.sql`. Portal: `portal_users`, `portal_tokens`, `role_permissions`, `portal_events` and `employee_documents.shared_with_employee` (`seed-portal-tables.sql`).

Schema: `prisma/schema.prisma`
Seed: `prisma/seed.js` (run once to insert default site settings)

The tables were created by running raw SQL in the Neon SQL Editor (not `prisma db push`).

## Environment Variables (on the web server: `/opt/web/env/mcs.env`, root-only; never in this repo)
```
DATABASE_URL          Neon pooled connection (server.js turns connection_limit=1 into 5)
DIRECT_URL            Neon direct connection (for migrations)
ADMIN_JWT_SECRET      Long random string for signing JWT tokens (generated on the server; required)
ADMIN_PASSWORD        Login password, used only until one is saved in Admin -> Settings (then stored hashed in site_settings). There is no default password.
BLOB_READ_WRITE_TOKEN Vercel Blob store "mcsblob" (photos still live there)
BREVO_API_KEY         Brevo key for emailing new website requests (lib/alert.js). ALERT_EMAIL and ALERT_FROM are optional.
PII_ENCRYPTION_KEY    32 random bytes, base64. Encrypts SSNs, EINs and employee documents. Never change or lose it: that data can't be read without it.
STAGING               Set to 1 only on the staging copy (`/opt/web/env/mcs-staging.env`): shows the STAGING badge.
```

## Key Decisions
- **Portal roles and permissions** (`lib/portal.js`): four fixed roles (admin, employee, client, vendor). Admins can do everything. What the other roles may do is rows in `role_permissions`, edited in Admin > Portal logins > Roles & permissions; the list of permissions is `PERMISSIONS` in `lib/portal.js` (add a permission there and check it with `requirePortal(req, res, 'key')`). Permissions marked `soon` aren't checked anywhere yet. People get in with a one-time emailed link (`portal_tokens`, only the hash is stored), passwords are scrypt-hashed, accounts lock for 15 minutes after 8 wrong tries, and sessions (`mcs_portal` cookie, 12 hours) are checked against the database on every request. A portal admin also gets a normal `mcs_admin` session tied to their account (`uid` claim), which stops working the moment the account is turned off or its role changes. The owner's shared admin password still works as before.
- **Employees only see their own records**: portal endpoints use the signed-in user's linked `employeeId`, never an id from the browser.
- **Payroll withholding is computed in `admin.html`** (`TAX_TABLES`): federal from IRS Pub. 15-T and Missouri from the DOR formula, using each employee's signed W-4s, two-week pay only. Has 2026 and 2027; add the next year from the new publications (no table = fields left blank).
- **No [id].js files** — consolidated into parent files with `?id=` to stay under the 12-function Hobby plan limit
- **Prisma `token` passed explicitly** to `put()` in upload.js to avoid "access denied" errors
- **Blog posts default to "draft"** — must change to "Published" in admin for them to appear on /blog
- **Projects default to "active"** — visible on /portfolio immediately after creation
- **`outputDirectory: "."` in vercel.json** — tells Vercel static files are in the project root
- **JWT in httpOnly cookies** — stateless auth that works across serverless invocations

## What's Next (suggested)
1. Email notifications when new inquiry/quote arrives (Resend API, free)
2. Pull live testimonials onto homepage from DB
3. Pull latest blog posts onto homepage from DB
4. Wire homepage contact/quote forms to API if not already done
5. SEO meta descriptions on blog post pages
