// MCS website as a long-running server (the Oracle "web" server, see oracle-servers/web).
// It does what Vercel did for this repo:
//   - serves the pages with clean URLs (/about -> about.html; /about.html redirects to /about)
//   - runs the Vercel-style handlers in api/ (api/admin/blog.js answers /api/admin/blog)
//   - parses JSON bodies, except for handlers that set config.api.bodyParser = false (uploads)
// and adds what Vercel couldn't: login and form attempt limits that hold on one long-running server.
// Only page and image files are served; code, config and notes in the repo never are.
// Vercel ignores this file.
import express from 'express'
import rateLimit from 'express-rate-limit'
import { existsSync, statSync, readdirSync, readFileSync } from 'node:fs'
import { join, dirname, extname, relative, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseCookies, verifyAdminToken } from './lib/auth.js'
import { CLIENT_PORTAL_URL } from './lib/portal.js'

const ROOT = dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT) || 3000

// Vercel needed connection_limit=1 for Neon (one connection per short-lived function). A long-running
// server can share a small pool instead.
if (process.env.DATABASE_URL?.includes('connection_limit=1')) {
  process.env.DATABASE_URL = process.env.DATABASE_URL.replace('connection_limit=1', 'connection_limit=5')
}

// The staging copy runs with STAGING=1: every page gets a small badge and a "STAGING" tab title,
// so nobody mistakes it for the live site.
const STAGING = process.env.STAGING === '1'
const STAGING_BADGE = '<div style="position:fixed;left:8px;bottom:8px;z-index:2147483647;pointer-events:none;background:#c2410c;color:#fff;font:700 11px system-ui,sans-serif;padding:4px 9px;border-radius:6px">STAGING · test copy, made-up data</div>'
const stagingPage = file => readFileSync(file, 'utf8').replace('<title>', '<title>STAGING · ').replace('</body>', STAGING_BADGE + '</body>')

const app = express()
app.disable('x-powered-by')
app.set('trust proxy', 1) // Caddy is the one proxy in front; req.ip is the visitor

app.get('/healthz', (req, res) => res.type('text').send('ok'))

// ── Attempt limits (per visitor IP) ──────────────────────────────────────────
const limit = (max, minutes, message) =>
  rateLimit({ windowMs: minutes * 60 * 1000, max, standardHeaders: true, legacyHeaders: false, message: { error: message } })
app.post('/api/admin/auth', limit(5, 15, 'Too many login attempts. Try again in 15 minutes.'))
app.post(['/api/inquiries', '/api/quotes'], limit(10, 15, 'Too many submissions. Please try again later.'))
app.post('/api/public', limit(5, 15, 'Too many submissions. Please try again later.'))
app.post('/api/onboard', limit(40, 15, 'Too many attempts. Please try again in 15 minutes.'))
// Portal sign-in and invite/reset links: 10 tries per 15 minutes per visitor (the rest of the portal is covered by the general limit).
const portalLimit = limit(10, 15, 'Too many attempts. Please try again in 15 minutes.')
app.post('/api/portal', (req, res, next) =>
  ['login', 'set-password', 'link-info'].includes(req.query.action) ? portalLimit(req, res, next) : next())
// Vendor file uploads are the heaviest request the portal takes: 40 per 15 minutes per visitor.
app.post('/api/portal-upload', limit(40, 15, 'Too many uploads. Please try again in 15 minutes.'))
app.use('/api', limit(300, 15, 'Too many requests. Please try again later.'))

// ── API: api/<path>.js answers /api/<path> ───────────────────────────────────
function findHandlers(dir, base = '/api') {
  const routes = {}
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) Object.assign(routes, findHandlers(full, `${base}/${entry.name}`))
    else if (entry.name.endsWith('.js')) routes[`${base}/${entry.name.slice(0, -3)}`] = full
  }
  return routes
}
const jsonBody = [express.json({ limit: '2mb' }), express.urlencoded({ extended: true, limit: '2mb' })]
for (const [route, file] of Object.entries(findHandlers(join(ROOT, 'api')))) {
  const mod = await import(pathToFileURL(file).href)
  const parseBody = mod.config?.api?.bodyParser !== false
  app.all(route, ...(parseBody ? jsonBody : []), async (req, res, next) => {
    try {
      await mod.default(req, res)
    } catch (err) {
      next(err)
    }
  })
}
app.all('/api/*', (req, res) => res.status(404).json({ error: 'Not found' }))

// ── Pages and images ─────────────────────────────────────────────────────────
// Only these file types are ever served as files. No .js/.md/.json/.prisma/.sql, so the code,
// config and notes in this repo are never downloadable.
const PUBLIC_EXT = new Set(['.html', '.css', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.ico',
  '.pdf', '.txt', '.xml', '.woff', '.woff2', '.webmanifest'])
const PRIVATE_DIRS = new Set(['api', 'lib', 'prisma', 'node_modules', 'vercel'])

function publicFile(urlPath) {
  const file = join(ROOT, urlPath)
  const rel = relative(ROOT, file)
  if (rel.startsWith('..') || rel.split(sep).some(part => part.startsWith('.'))) return null
  if (PRIVATE_DIRS.has(rel.split(sep)[0])) return null
  if (!PUBLIC_EXT.has(extname(file).toLowerCase())) return null
  try { return statSync(file).isFile() ? file : null } catch { return null }
}

const REWRITES = { '/admin': '/admin.html', '/admin-login': '/admin-login.html', '/careers': '/careers.html' }

// Pages with internal information: nothing is sent without a signed-in admin. A check inside the
// page is too late, because the whole file has already been delivered by then. The list names
// files, not addresses, so every spelling of an address is covered.
const ADMIN_ONLY = new Set(['estimator.html'])

// A short address clients can remember and that can go on invoices and in emails:
// missouriconstructionservice.com/billing goes to the billing portal (Odoo's customer portal).
// A temporary redirect, so the destination can change later without clients' bookmarks breaking.
app.get('/billing', (req, res) => res.set('Cache-Control', 'no-store').redirect(302, CLIENT_PORTAL_URL))

// The one script the pages share. Other .js files stay private.
app.get('/site.js', (req, res) => res.set('Cache-Control', 'no-cache').sendFile(join(ROOT, 'site.js')))

app.get('*', (req, res, next) => {
  let p
  try { p = decodeURIComponent(req.path) } catch { return res.status(400).end() }
  const query = req.originalUrl.slice(req.path.length)

  // trailingSlash: false and cleanUrls: true, as on Vercel
  if (p.length > 1 && p.endsWith('/')) return res.redirect(308, p.replace(/\/+$/, '') + query)
  if (p.endsWith('.html')) {
    const clean = p.replace(/(\/index)?\.html$/, '') || '/'
    return res.redirect(308, clean + query)
  }

  const target = REWRITES[p] ?? p
  const candidates = target === '/' ? ['/index.html'] : [target, `${target}.html`, `${target}/index.html`]
  for (const c of candidates) {
    const file = publicFile(c)
    if (file) {
      const adminOnly = ADMIN_ONLY.has(relative(ROOT, file).toLowerCase())
      const send = () => {
        if (extname(file) === '.html') {
          res.set('Cache-Control', adminOnly ? 'private, no-store' : 'no-cache')
          if (STAGING) return res.type('html').send(stagingPage(file))
        } else if (c.startsWith('/portfolio-photos/')) res.set('Cache-Control', 'public, max-age=604800')
        return res.sendFile(file)
      }
      if (!adminOnly) return send()
      return verifyAdminToken(parseCookies(req).mcs_admin)
        .then(admin => (admin ? send() : res.set('Cache-Control', 'no-store').redirect(302, '/admin-login')))
        .catch(next)
    }
  }
  next()
})

app.use((req, res) => res.status(404).type('text').send('Page not found'))

app.use((err, req, res, next) => {
  console.error('[server error]', req.method, req.path, err?.message)
  if (!res.headersSent) res.status(500).json({ error: 'Server error' })
})

app.listen(PORT, () => console.log(`MCS site listening on :${PORT}`))
