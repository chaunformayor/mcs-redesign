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
- **Local folders:** `C:\Users\demet\mcs-redesign\` is the main checkout. Other Claude sessions share it (some push straight to `main`), so never switch its branch. Work in your own git worktree instead; `C:\Users\demet\mcs-staging` (branch `staging`) and `C:\Users\demet\mcs-portal` (branch `portal`, pushed to `staging`) already exist. Server files (compose, Caddy, deploy list, helper scripts) are in the private `oracle-servers` repo at `C:\Users\demet\oracle-servers\web\`.

## Workflow: test on staging first, then go live
- `main` is the live site. Every push to it is live in 1–2 minutes, so nothing goes there until the owner has seen it on staging and says to go live.
- `staging` is a separate copy of the site at **https://mcs-staging.163-192-102-55.sslip.io** (the tidier `staging.missouriconstructionservice.com` needs an A record at IONOS that hasn't been added yet; ask the owner first). The container `mcs-staging` runs the `staging` branch with its own Postgres (`mcs-staging-db`), its own admin password, JWT secret and encryption key, a read-only copy of live's public content (blog, projects, testimonials, contact settings), two made-up employees, a pay schedule with check numbers from 9000001, and no email (Brevo), no Blob photo storage and no live data. Every page has an orange STAGING badge, search engines are told to stay out, and it is neither monitored nor backed up. The staging admin password is saved on the owner's PC (the private oracle-servers README says where); never put it in chat or in this repo.
- To change the site: work in your own git worktree on a branch made from `staging` (`git worktree add ../mcs-<name> -b <name> origin/staging`). Fetch, merge `origin/staging` if it moved, then push your branch to staging (`git push origin <name>:refs/heads/staging`). Wait about 2 minutes (the server checks GitHub every 2 minutes, builds, health-checks and rolls back on failure) and test at the staging address.
- Going live happens only when the owner says so: fetch; if `main` moved, merge it into `staging` and retest; run any new SQL on live; then `git push origin staging:refs/heads/main`; check the live site after about 2 minutes.
- Database changes (a SQL file): `web/host/mcs-run-sql.sh staging <file.sql>` (oracle-servers repo), test, then `... live <file.sql>` just before the merge. Always before the code that needs it.
- `web/host/mcs-staging-refresh.sh` re-copies live's public content to staging. Never copy customer, applicant, employee, payroll or login data.
- Tests: `web/host/mcs-portal-test.sh` runs `tests/portal-staging.mjs` (about 143 checks of the portal, the vendor side and the client link against the real staging server; it refuses to run anywhere but staging and removes what it makes). `node tests/portal-unit.mjs` runs the offline checks (passwords, the permission list, the pay stub page).

## Stack
- **Frontend:** Plain HTML/CSS/JS — no framework
- **Backend:** `server.js` (Express) runs the same `api/*.js` handlers Vercel used to run, at the same URLs, serves the pages with clean URLs, and serves only page and image files (never code or notes). It also limits attempts: admin login 5 per 15 min, forms 10 per 15 min.
- **Database:** Neon Postgres (serverless PostgreSQL, free tier). Neon org "MISSOURI CONSTRUCTION SERVICE", project `cold-meadow-76612804`.
- **ORM:** Prisma 5 — schema at `prisma/schema.prisma`
- **Auth:** JWT (via `jose`) in httpOnly cookies: the admin session in `lib/auth.js` (shared admin password, or a portal admin's own login), portal sessions in `lib/portal.js`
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
| `server.js` | `/billing` | A short, memorable address for clients that forwards (302) to the billing portal, `CLIENT_PORTAL_URL` in `lib/portal.js` (Odoo's customer portal). Good for invoices and emails. |
| `site.js` | `/site.js` | Phone menu and call bar on the public pages (the only `.js` file served) |
| `portal.html` | `/portal` (invite and reset links are `/portal#t=…`) | Sign-in for employees, clients and vendors (admins are sent on to `/admin`). Employees see their own pay stubs and year-to-date pay, signed paperwork (SSN hidden), documents the office shared, and their details. Vendors see their own jobs and purchase orders, send invoices (with an optional PDF or photo) and upload their W-9 and insurance certificate, and get a reminder when one is missing or running out. Clients get a "Quotes & invoices" tab that opens the billing portal (Odoo's customer portal, `https://mcs.crm.brrrr8academy.com/my`), plus their details and password. |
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
| `api/portal.js` | `/api/portal?action=` | Portal: `login`, `logout`, `me`, `link-info`, `set-password`, `change-password`, `profile`, `paystubs`, `stub`, `paperwork`, `documents`, `file`; for vendors `jobs`, `invoices`, `invoice-create`, `invoice-withdraw`, `vendor-docs`, `vendor-file`. Every read is limited to the signed-in person's own records (their employee record, or a vendor's own jobs, invoices and files). |
| `api/portal-upload.js` | `/api/portal-upload` | Vendor uploads (multipart): W-9, insurance certificate, license, other, or an invoice attachment. Only PDF, JPG, PNG or WebP (checked by content, not by name), up to 10 MB, stored encrypted; 40 uploads per 15 minutes per visitor. |
| `api/admin/portal.js` | `/api/admin/portal?section=` | Admin: `users` (list, edit, turn off, delete), `invite`, `link` (new invite or reset link), `permissions` (what each role may do), `events` (activity log) |
| `api/admin/vendors.js` | `/api/admin/vendors?section=` | Admin: `summary` (the sidebar badge), `vendors` (W-9 / insurance status and totals per vendor), `jobs` (add, edit, assign, delete), `invoices` (review: approve, turn down with a reason, mark paid, send back, delete), `docs`, `file` |

**Important:** The [id].js pattern is NOT used. All single-item operations use `?id=` query params on the parent file (e.g. `/api/admin/blog?id=5`).

## Database (Neon Postgres)
Tables: `inquiries`, `quote_requests`, `blog_posts`, `projects`, `project_images`, `testimonials`, `site_settings`, and for HR `employees`, `payroll_records`, `employee_documents` (`seed-hr-tables.sql`), `onboarding_invites`, `tax_forms`, `employee_files` (`seed-onboarding-tables.sql`). Emergency photos are in `request_photos` (created by `lib/photos.js` on first use). `payroll_records.check_number` comes from `seed-check-numbers.sql`. Portal: `portal_users`, `portal_tokens`, `role_permissions`, `portal_events` and `employee_documents.shared_with_employee` (`seed-portal-tables.sql`). Vendors: `vendor_jobs`, `vendor_invoices`, `vendor_files` (`seed-vendor-tables.sql`, run after the portal one; it also switches the three vendor permissions on).

Schema: `prisma/schema.prisma`
Seed: `prisma/seed.js` (run once to insert default site settings)

The tables were created by running raw SQL in the Neon SQL Editor (not `prisma db push`).

**Never run `prisma db push`, `prisma migrate dev` or `prisma migrate deploy` against the live database.** Its tables were made with hand-written SQL files, so Prisma sees old differences (timestamp types, index names, foreign-key settings) and its script would, among other things, drop `request_photos` (created by `lib/photos.js`). Change live only with a SQL file through `web/host/mcs-run-sql.sh live <file.sql>`, run before the code that needs it. `prisma migrate diff` against live is fine as a read-only check that the new tables match the schema (on 2026-12-30 none of its lines mentioned them); on staging, which was built with `db push`, the diff is empty.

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

## HR, payroll and the portal: how it fits together
- **Employees** (Admin > Employees): W-2 employees and 1099 contractors, payroll entries, private documents, signed tax forms, and online new-hire paperwork (an emailed one-time link to `/onboard`: personal info plus W-4 and MO W-4, or W-9). SSNs and EINs are encrypted with `PII_ENCRYPTION_KEY`; documents are stored encrypted in the database, never on public Blob links.
- **Pay schedule** (Admin > Employees > Pay periods): two-week periods counted from a first day (live: Monday 2026-11-23); checks are printed the Thursday after a period ends; check numbers run in order from the first check number (live: 2026158996, staging: 9000001) and a repeated number is refused. Stored in `site_settings` (`pay_period_anchor`, `first_check_number`). A pay entry shows the full standard period even for someone hired mid-period.
- **Withholding** is figured on each pay entry from the employee's signed W-4s (`TAX_TABLES` in `admin.html`, 2026 and 2027; single with no adjustments if none is on file). Federal uses the IRS Pub. 15-T percentage method; Missouri uses the Department of Revenue formula, rounded to whole dollars.
- **Pay stubs** are built in two places that must stay identical: `printPayStub` in `admin.html` (admin) and `lib/paystub.js` (portal). They matched exactly on 2026-12-29 (same title, styling and text).
- **Portal** (`/portal`): roles admin, employee, client and vendor; see Key Decisions. People are invited with an emailed one-time link (Gmail and mail-app buttons in admin; the site itself sends no email). There is no self-service "forgot password": an admin makes a reset link (Portal logins > Link).

## Key Decisions
- **Portal roles and permissions** (`lib/portal.js`): four fixed roles (admin, employee, client, vendor). Admins can do everything. What the other roles may do is rows in `role_permissions`, edited in Admin > Portal logins > Roles & permissions; the list of permissions is `PERMISSIONS` in `lib/portal.js` (add a permission there and check it with `requirePortal(req, res, 'key')`). Permissions marked `soon` aren't checked anywhere yet. People get in with a one-time emailed link (`portal_tokens`, only the hash is stored), passwords are scrypt-hashed, accounts lock for 15 minutes after 8 wrong tries, and sessions (`mcs_portal` cookie, 12 hours) are checked against the database on every request. A portal admin also gets a normal `mcs_admin` session tied to their account (`uid` claim), which stops working the moment the account is turned off or its role changes. The owner's shared admin password still works as before.
- **Employees only see their own records**: portal endpoints use the signed-in user's linked `employeeId`, never an id from the browser.
- **Vendors are portal logins with the vendor role.** Jobs, invoices and files hang off that login (`vendor_id`), and every vendor endpoint filters by the signed-in user's id, never an id from the browser (`requireVendor` in `api/portal.js`). Files are stored encrypted in the database like employee documents (a W-9 carries a tax ID) and are accepted only if their first bytes say PDF, JPG, PNG or WebP (`sniffMime` in `lib/vendors.js`). A vendor login with invoices or files can't be deleted, only turned off. An invoice goes submitted, then approved or not approved (a reason is required), then paid (date, how, check number); the office can send one back to review; the vendor can withdraw one nobody has looked at. W-9 and insurance status, and the 30-day expiry warning, come from `complianceFor` in `lib/vendors.js`. The three vendor permissions are `jobs.view_own`, `invoices.submit` and `vendor_docs.manage_own`.
- **Clients use Odoo's customer portal for quotes, invoices and online payment.** The office already invoices in Odoo (30 posted invoices on 2026-12-29) and Stripe is live for MCS there, so nothing is rebuilt. This site keeps the client's login for their details and shows a "Quotes & invoices" tab that links to Odoo (`CLIENT_PORTAL_URL` in `lib/portal.js`; permission `invoices.view_own`, on by default for clients). Giving a client access in Odoo is `odoo/invite-portal-client.sh <contact number>` in the private oracle-servers repo (a dry run unless `--real`; it prints a one-time sign-up link for the owner to send himself). Client projects (`projects.view_own`) are still marked `soon`.
- **Payroll withholding is computed in `admin.html`** (`TAX_TABLES`): federal from IRS Pub. 15-T and Missouri from the DOR formula, using each employee's signed W-4s, two-week pay only. Has 2026 and 2027; add the next year from the new publications (no table = fields left blank).
- **No [id].js files** — consolidated into parent files with `?id=` to stay under the 12-function Hobby plan limit
- **Prisma `token` passed explicitly** to `put()` in upload.js to avoid "access denied" errors
- **Blog posts default to "draft"** — must change to "Published" in admin for them to appear on /blog
- **Projects default to "active"** — visible on /portfolio immediately after creation
- **`outputDirectory: "."` in vercel.json** — tells Vercel static files are in the project root
- **JWT in httpOnly cookies** — stateless auth that works across serverless invocations

## Status and open items (as of 2026-12-30)
**Everything is live (`main` = `staging`, release of 2026-12-30, 39be8f7):** the public site, HR, payroll with pay periods, check numbers and automatic withholding, online new-hire paperwork, the emergency page, the estimator sign-in guard, and the portal (employees, vendors, a client link to Odoo's customer portal, `/billing`). Both SQL files (`seed-portal-tables.sql`, `seed-vendor-tables.sql`) have been run on live and on staging. Checked after the release: the pages answer, signed-out visitors get 401 from the portal and admin APIs, `/estimator` sends a signed-out visitor to the sign-in page, and the live logs were clean.
**The live portal has no logins yet.** The owner adds people under Admin > Portal logins (employees first), then sends each their private link himself.

Open items:
1. **Clients.** Done through Odoo's customer portal (see Key Decisions) and rehearsed on 2026-12-29 with the "test customer" contact in Odoo (which uses the owner's own Gmail): sign-up page, MCS-branded sign-in, and the link from this portal. **The first real client was given a login on 2026-12-29** (a small, recent account; the owner sends each client their link himself). Still open: the MCS footer in Odoo shows a placeholder street address ("555 Washington Ave"), a client-facing address on `brrrr8academy.com` looks odd for MCS (a `portal.missouriconstructionservice.com` name would need an IONOS record, a proxy host and certificate), and the Odoo proxy containers need hardening plus a `/web/login` check (they returned 502 for 8 days after an Odoo restart; fixed 2026-12-29). Client projects are a later feature.
2. **Staging address.** Add the IONOS A record for `staging.missouriconstructionservice.com` (to the web server's address; ask the owner first), then a Caddy block in the oracle-servers `web/caddy/Caddyfile` (copy the sslip.io block) and update the addresses in this file.
3. **Portal extras if asked:** self-service forgot-password by email (a Brevo key exists on live; it needs a sender Brevo accepts), permissions for one person rather than a whole role, narrower admin roles. For vendors: an email before a certificate runs out or when an invoice arrives, a per-vendor 1099 summary (paid amounts by year are already on the vendors' W-9 & insurance tab), the office uploading a file for a vendor, and a vendor "mark job done" button.
4. **Payroll upkeep:** each new hire needs a Missouri new-hire report (Family Support Division, missouriemployer.dss.mo.gov) and a copy of the MO W-4 for the Department of Revenue, both within 20 days of hire (confirm the current instructions on the official pages; this site sends neither). The site figures withholding and prints stubs but files and deposits no taxes, and has no W-2 export yet. The pay date's year picks the tax tables and the year-to-date total. Update `onboard.html` and `api/onboard.js` when the IRS releases the 2027 W-4. Add 2028 tables to `TAX_TABLES` before the first 2028 pay date.
5. **Server housekeeping:** the web server's disk was 87% full on 2026-12-29 (4 GB free), mostly Docker build cache from rebuilds. A weekly automatic cleanup now runs (Sundays 05:30 UTC; `web/host/web-docker-prune.sh` in the private oracle-servers repo). It removes only build cache unused for 7 days, and emails if it fails or the disk is still 90% full afterwards. By hand: `sudo /usr/local/sbin/web-docker-prune.sh`.
