// The portal's own endpoints: sign in, set a password from an invite link, and each person's
// own pay stubs, paperwork, documents and details; for vendors, their jobs, invoices and W-9 /
// insurance files. Every read is limited to the signed-in person's own records (their employee
// row, or their own vendor records), whatever ids the browser asks for.
import { prisma } from '../lib/db.js'
import { decrypt } from '../lib/pii.js'
import { signAdminToken, adminCookieHeader, clearAdminCookie } from '../lib/auth.js'
import { renderPayStub } from '../lib/paystub.js'
import { DOC_KINDS, FILE_KINDS, JOB_LABELS, MAX_OPEN_INVOICES, checkInvoice, complianceFor } from '../lib/vendors.js'
import {
  SESSION_HOURS, lockSettings, hashToken, hashPassword, checkPassword, passwordProblem,
  getPortalUser, requirePortal, permissionsFor, publicUser, signPortalToken, sessionCookie, clearSessionCookie, logEvent,
} from '../lib/portal.js'

const BAD_LINK = 'This link has expired or was already used. Ask the office for a new one.'
const clean = (value, max = 200) => String(value ?? '').trim().slice(0, max)
const num = value => Number(value || 0)
const wrongMethod = res => res.status(405).json({ error: 'Method not allowed' })

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  const action = String(req.query.action || '')
  try {
    switch (action) {
      case 'login':           return await login(req, res)
      case 'logout':          return await logout(req, res)
      case 'me':              return await me(req, res)
      case 'link-info':       return await linkInfo(req, res)
      case 'set-password':    return await setPassword(req, res)
      case 'change-password': return await changePassword(req, res)
      case 'profile':         return await profile(req, res)
      case 'paystubs':        return await paystubs(req, res)
      case 'stub':            return await stub(req, res)
      case 'paperwork':       return await paperwork(req, res)
      case 'documents':       return await documents(req, res)
      case 'file':            return await file(req, res)
      case 'jobs':            return await vendorJobs(req, res)
      case 'invoices':        return await vendorInvoices(req, res)
      case 'invoice-create':  return await invoiceCreate(req, res)
      case 'invoice-withdraw': return await invoiceWithdraw(req, res)
      case 'vendor-docs':     return await vendorDocs(req, res)
      case 'vendor-file':     return await vendorFile(req, res)
      default:                return res.status(404).json({ error: 'Not found' })
    }
  } catch (err) {
    // Database errors can echo what was submitted, so log only the error code.
    console.error('[portal]', action, err.code || err.name)
    return res.status(500).json({ error: 'Something went wrong. Please try again.' })
  }
}

// ── Signing in and out ───────────────────────────────────────────────────────

async function startSession(req, res, user, event) {
  await prisma.portalUser.update({ where: { id: user.id }, data: { lastLoginAt: new Date(), failedLogins: 0, lockedUntil: null } })
  await logEvent({ userId: user.id, actor: user.email, event, ip: req.ip })
  const cookies = [sessionCookie(await signPortalToken(user))]
  // Admins also get a normal admin session (tied to their account), so /admin opens for them.
  if (user.role === 'admin') cookies.push(adminCookieHeader(await signAdminToken({ uid: user.id }, `${SESSION_HOURS}h`), SESSION_HOURS * 3600))
  res.setHeader('Set-Cookie', cookies)
  return res.json({ ok: true, next: user.role === 'admin' ? '/admin' : '/portal', user: publicUser({ ...user, permissions: await permissionsFor(user.role) }) })
}

async function login(req, res) {
  if (req.method !== 'POST') return wrongMethod(res)
  const email = clean(req.body?.email).toLowerCase()
  const password = String(req.body?.password ?? '')
  const user = email ? await prisma.portalUser.findUnique({ where: { email } }) : null
  const locked = Boolean(user?.lockedUntil && user.lockedUntil > new Date())
  const passwordOk = await checkPassword(password, user?.passwordHash)

  if (!user || locked || user.status !== 'active' || !passwordOk) {
    if (user && !locked && user.status === 'active') {
      const failed = user.failedLogins + 1
      const lockNow = failed >= lockSettings.MAX_FAILED_LOGINS
      await prisma.portalUser.update({
        where: { id: user.id },
        data: lockNow ? { failedLogins: 0, lockedUntil: new Date(Date.now() + lockSettings.LOCK_MINUTES * 60 * 1000) } : { failedLogins: failed },
      })
      await logEvent({ userId: user.id, actor: user.email, event: lockNow ? 'locked' : 'login_failed', ip: req.ip })
    } else {
      await logEvent({ userId: user?.id ?? null, actor: email || 'unknown', event: 'login_failed', detail: !user ? 'no such account' : locked ? 'locked' : user.status, ip: req.ip })
    }
    return res.status(401).json({ error: `That email and password don’t match. After ${lockSettings.MAX_FAILED_LOGINS} wrong tries an account is locked for ${lockSettings.LOCK_MINUTES} minutes.` })
  }
  return startSession(req, res, user, 'login')
}

async function logout(req, res) {
  if (req.method !== 'POST') return wrongMethod(res)
  const user = await getPortalUser(req)
  const cookies = [clearSessionCookie]
  if (user?.role === 'admin') cookies.push(clearAdminCookie)
  res.setHeader('Set-Cookie', cookies)
  return res.json({ ok: true })
}

async function me(req, res) {
  const user = await getPortalUser(req)
  if (!user) return res.status(401).json({ error: 'Please sign in.' })
  return res.json({ user: publicUser(user) })
}

// ── Invite and reset links ───────────────────────────────────────────────────

async function findLink(token) {
  if (!/^[\w-]{43}$/.test(token)) return null
  const row = await prisma.portalToken.findUnique({ where: { tokenHash: hashToken(token) }, include: { user: true } })
  if (!row || row.usedAt || row.expiresAt < new Date() || row.user.status === 'disabled') return null
  return row
}

// The page asks who the link is for before showing the "choose a password" form.
async function linkInfo(req, res) {
  if (req.method !== 'POST') return wrongMethod(res)
  const row = await findLink(String(req.body?.token ?? ''))
  if (!row) return res.status(410).json({ error: BAD_LINK })
  return res.json({ name: row.user.name, email: row.user.email, kind: row.kind })
}

async function setPassword(req, res) {
  if (req.method !== 'POST') return wrongMethod(res)
  const row = await findLink(String(req.body?.token ?? ''))
  if (!row) return res.status(410).json({ error: BAD_LINK })
  const password = String(req.body?.password ?? '')
  const problem = passwordProblem(password, row.user.email)
  if (problem) return res.status(400).json({ error: problem })

  const claimed = await prisma.portalToken.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } })
  if (!claimed.count) return res.status(410).json({ error: BAD_LINK })
  const user = await prisma.portalUser.update({
    where: { id: row.user.id },
    data: { passwordHash: await hashPassword(password), status: 'active', failedLogins: 0, lockedUntil: null },
  })
  return startSession(req, res, user, row.kind === 'invite' ? 'invite_accepted' : 'password_reset')
}

async function changePassword(req, res) {
  if (req.method !== 'POST') return wrongMethod(res)
  const user = await requirePortal(req, res)
  if (!user) return
  if (!(await checkPassword(String(req.body?.current ?? ''), user.passwordHash))) {
    return res.status(400).json({ error: 'Your current password isn’t right.' })
  }
  const next = String(req.body?.next ?? '')
  const problem = passwordProblem(next, user.email)
  if (problem) return res.status(400).json({ error: problem })
  await prisma.portalUser.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(next) } })
  await logEvent({ userId: user.id, actor: user.email, event: 'password_changed', ip: req.ip })
  return res.json({ ok: true })
}

// ── Their own details ────────────────────────────────────────────────────────

async function profile(req, res) {
  const user = await requirePortal(req, res, 'profile.edit_own')
  if (!user) return

  // Employees edit their employee record; everyone else edits their portal account.
  if (user.employeeId) {
    if (req.method === 'PUT') {
      const body = req.body ?? {}
      const data = {}
      for (const [field, key, max] of [['phone', 'phone', 30], ['address', 'address', 200], ['emergencyContact', 'emergencyContact', 80], ['emergencyPhone', 'emergencyPhone', 30]]) {
        if (key in body) data[field] = clean(body[key], max) || null
      }
      await prisma.employee.update({ where: { id: user.employeeId }, data })
      await logEvent({ userId: user.id, actor: user.email, event: 'profile_updated', ip: req.ip })
    } else if (req.method !== 'GET') return wrongMethod(res)
    const e = await prisma.employee.findUnique({ where: { id: user.employeeId } })
    return res.json({ kind: 'employee', name: `${e.firstName} ${e.lastName}`, email: user.email, position: e.position, hireDate: e.hireDate,
      phone: e.phone, address: e.address, emergencyContact: e.emergencyContact, emergencyPhone: e.emergencyPhone })
  }

  if (req.method === 'PUT') {
    const body = req.body ?? {}
    const name = clean(body.name, 100)
    if (!name) return res.status(400).json({ error: 'Your name can’t be empty.' })
    await prisma.portalUser.update({ where: { id: user.id }, data: { name, phone: clean(body.phone, 30) || null } })
    await logEvent({ userId: user.id, actor: user.email, event: 'profile_updated', ip: req.ip })
  } else if (req.method !== 'GET') return wrongMethod(res)
  const u = await prisma.portalUser.findUnique({ where: { id: user.id } })
  return res.json({ kind: 'account', name: u.name, email: u.email, phone: u.phone })
}

// ── Pay stubs ────────────────────────────────────────────────────────────────

async function paystubs(req, res) {
  const user = await requirePortal(req, res, 'paystubs.view_own')
  if (!user) return
  if (!user.employeeId) return res.json({ linked: false, records: [], ytd: null })

  const records = await prisma.payrollRecord.findMany({ where: { employeeId: user.employeeId }, orderBy: { paymentDate: 'desc' }, take: 100 })
  const year = new Date().getUTCFullYear()
  const thisYear = records.filter(r => r.paymentDate.getUTCFullYear() === year)
  const total = key => thisYear.reduce((sum, r) => sum + num(r[key]), 0)
  const taxes = r => num(r.deductionSs) + num(r.deductionMedicare) + num(r.deductionFederal) + num(r.deductionState) + num(r.deductionOther)
  return res.json({
    linked: true,
    ytd: { year, gross: total('grossPay'), deductions: thisYear.reduce((sum, r) => sum + taxes(r), 0), net: total('netPay'), stubs: thisYear.length },
    records: records.map(r => ({
      id: r.id, periodStart: r.periodStart, periodEnd: r.periodEnd, paymentDate: r.paymentDate,
      hoursRegular: num(r.hoursRegular), hoursOvertime: num(r.hoursOvertime),
      grossPay: num(r.grossPay), deductions: taxes(r), netPay: num(r.netPay),
      paymentMethod: r.paymentMethod, checkNumber: r.checkNumber,
    })),
  })
}

async function stub(req, res) {
  const user = await requirePortal(req, res, 'paystubs.view_own')
  if (!user) return
  const id = parseInt(req.query.id)
  const record = id && user.employeeId ? await prisma.payrollRecord.findFirst({ where: { id, employeeId: user.employeeId } }) : null
  if (!record) return res.status(404).json({ error: 'That pay stub wasn’t found.' })
  const [employee, records] = await Promise.all([
    prisma.employee.findUnique({ where: { id: user.employeeId } }),
    prisma.payrollRecord.findMany({ where: { employeeId: user.employeeId } }),
  ])
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'")
  res.setHeader('X-Content-Type-Options', 'nosniff')
  return res.send(renderPayStub({ employee, record, records }))
}

// ── Signed tax forms (no numbers beyond the last four digits) ────────────────

async function paperwork(req, res) {
  const user = await requirePortal(req, res, 'paperwork.view_own')
  if (!user) return
  if (!user.employeeId) return res.json({ linked: false, forms: [] })
  const forms = await prisma.taxForm.findMany({
    where: { employeeId: user.employeeId },
    orderBy: { signedAt: 'desc' },
    select: { id: true, formType: true, taxYear: true, signedAt: true, tinLast4: true },
  })
  return res.json({ linked: true, forms })
}

// ── Documents the office chose to share ──────────────────────────────────────

async function documents(req, res) {
  const user = await requirePortal(req, res, 'documents.view_own')
  if (!user) return
  if (!user.employeeId) return res.json({ linked: false, documents: [] })
  const docs = await prisma.employeeDocument.findMany({
    where: { employeeId: user.employeeId, sharedWithEmployee: true },
    orderBy: { uploadedAt: 'desc' },
  })
  return res.json({ linked: true, documents: docs.map(d => ({ id: d.id, name: d.documentName, type: d.documentType, uploadedAt: d.uploadedAt })) })
}

async function file(req, res) {
  const user = await requirePortal(req, res, 'documents.view_own')
  if (!user) return
  const id = parseInt(req.query.id)
  const doc = id && user.employeeId
    ? await prisma.employeeDocument.findFirst({ where: { id, employeeId: user.employeeId, sharedWithEmployee: true } })
    : null
  const stored = /section=file&id=(\d+)$/.exec(doc?.fileUrl ?? '')
  const found = stored ? await prisma.employeeFile.findFirst({ where: { id: Number(stored[1]), employeeId: user.employeeId } }) : null
  if (!found) return res.status(404).json({ error: 'That document wasn’t found.' })
  res.setHeader('Content-Type', found.mimeType)
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(found.fileName)}`)
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cache-Control', 'private, no-store')
  return res.end(decrypt(found.content))
}

// ── Vendors: jobs, invoices, W-9 and insurance ───────────────────────────────

// Admins hold every permission but have no vendor records, so these screens are for vendor logins only.
async function requireVendor(req, res, permission) {
  const user = await requirePortal(req, res, permission)
  if (!user) return null
  if (user.role !== 'vendor') {
    res.status(403).json({ error: 'Your account can’t open this.' })
    return null
  }
  return user
}

async function vendorJobs(req, res) {
  const user = await requireVendor(req, res, 'jobs.view_own')
  if (!user) return
  const jobs = await prisma.vendorJob.findMany({
    where: { vendorId: user.id },
    include: { invoices: { select: { amount: true, status: true } } },
  })
  const open = j => (['assigned', 'in_progress'].includes(j.status) ? 0 : 1)
  jobs.sort((a, b) => open(a) - open(b) || (a.dueDate?.getTime() ?? Infinity) - (b.dueDate?.getTime() ?? Infinity) || b.id - a.id)
  return res.json({
    jobs: jobs.map(j => ({
      id: j.id, title: j.title, poNumber: j.poNumber, address: j.address, description: j.description,
      status: j.status, statusLabel: JOB_LABELS[j.status] ?? j.status,
      startDate: j.startDate, dueDate: j.dueDate, amount: j.amount === null ? null : num(j.amount),
      invoiced: j.invoices.filter(i => i.status !== 'rejected').reduce((sum, i) => sum + num(i.amount), 0),
      paid: j.invoices.filter(i => i.status === 'paid').reduce((sum, i) => sum + num(i.amount), 0),
    })),
  })
}

async function vendorInvoices(req, res) {
  const user = await requireVendor(req, res, 'invoices.submit')
  if (!user) return
  const [invoices, jobs] = await Promise.all([
    prisma.vendorInvoice.findMany({
      where: { vendorId: user.id }, orderBy: { id: 'desc' }, take: 200,
      include: { job: { select: { title: true, poNumber: true } } },
    }),
    // Picking a job is only offered to vendors who may see their jobs.
    user.permissions.has('jobs.view_own')
      ? prisma.vendorJob.findMany({ where: { vendorId: user.id, status: { not: 'cancelled' } }, orderBy: { id: 'desc' }, select: { id: true, title: true, poNumber: true } })
      : [],
  ])
  return res.json({
    jobs,
    invoices: invoices.map(i => ({
      id: i.id, invoiceNumber: i.invoiceNumber, invoiceDate: i.invoiceDate, amount: num(i.amount), description: i.description,
      status: i.status, adminNote: i.adminNote, paidOn: i.paidOn, paidMethod: i.paidMethod, paidReference: i.paidReference,
      createdAt: i.createdAt, jobTitle: i.job?.title ?? null, poNumber: i.job?.poNumber ?? null, fileId: i.fileId,
    })),
  })
}

async function invoiceCreate(req, res) {
  if (req.method !== 'POST') return wrongMethod(res)
  const user = await requireVendor(req, res, 'invoices.submit')
  if (!user) return
  const checked = checkInvoice(req.body ?? {})
  if (checked.error) return res.status(400).json({ error: checked.error })
  const v = checked.value

  if ((await prisma.vendorInvoice.count({ where: { vendorId: user.id, status: 'submitted' } })) >= MAX_OPEN_INVOICES) {
    return res.status(400).json({ error: `You already have ${MAX_OPEN_INVOICES} invoices waiting for review. Please wait until the office has been through them.` })
  }
  if (v.jobId) {
    const job = user.permissions.has('jobs.view_own')
      ? await prisma.vendorJob.findFirst({ where: { id: v.jobId, vendorId: user.id, status: { not: 'cancelled' } }, select: { id: true } })
      : null
    if (!job) return res.status(400).json({ error: 'Choose one of your jobs, or leave it blank.' })
  }
  if (v.fileId) {
    const attachment = await prisma.vendorFile.findFirst({ where: { id: v.fileId, vendorId: user.id, kind: 'invoice' }, select: { id: true } })
    if (!attachment || (await prisma.vendorInvoice.count({ where: { fileId: v.fileId } }))) {
      return res.status(400).json({ error: 'That attachment can’t be used. Please attach the file again.' })
    }
  }
  const invoice = await prisma.vendorInvoice.create({ data: { ...v, vendorId: user.id } })
  await logEvent({ userId: user.id, actor: user.email, event: 'invoice_submitted', detail: `#${invoice.id}, $${v.amount.toFixed(2)}`, ip: req.ip })
  return res.status(201).json({ invoice: { id: invoice.id } })
}

// A vendor can take back an invoice the office hasn't looked at yet.
async function invoiceWithdraw(req, res) {
  if (req.method !== 'POST') return wrongMethod(res)
  const user = await requireVendor(req, res, 'invoices.submit')
  if (!user) return
  const id = parseInt(req.query.id)
  const invoice = id ? await prisma.vendorInvoice.findFirst({ where: { id, vendorId: user.id } }) : null
  if (!invoice) return res.status(404).json({ error: 'That invoice wasn’t found.' })
  if (invoice.status !== 'submitted') return res.status(400).json({ error: 'The office has already looked at this invoice, so it can’t be withdrawn. Call them if something is wrong.' })
  await prisma.$transaction([
    prisma.vendorInvoice.delete({ where: { id } }),
    ...(invoice.fileId ? [prisma.vendorFile.deleteMany({ where: { id: invoice.fileId, vendorId: user.id, kind: 'invoice' } })] : []),
  ])
  await logEvent({ userId: user.id, actor: user.email, event: 'invoice_withdrawn', detail: `#${id}`, ip: req.ip })
  return res.json({ ok: true })
}

async function vendorDocs(req, res) {
  const user = await requireVendor(req, res, 'vendor_docs.manage_own')
  if (!user) return
  const files = await prisma.vendorFile.findMany({
    where: { vendorId: user.id, kind: { in: DOC_KINDS } },
    orderBy: { id: 'desc' },
    select: { id: true, kind: true, fileName: true, sizeBytes: true, expiresOn: true, createdAt: true },
  })
  return res.json({
    compliance: complianceFor(files),
    kinds: Object.fromEntries(DOC_KINDS.map(k => [k, FILE_KINDS[k]])),
    files: files.map(f => ({ id: f.id, kind: f.kind, kindLabel: FILE_KINDS[f.kind], name: f.fileName, size: f.sizeBytes, expiresOn: f.expiresOn, uploadedAt: f.createdAt })),
  })
}

async function vendorFile(req, res) {
  const user = await requireVendor(req, res)
  if (!user) return
  const id = parseInt(req.query.id)
  const found = id ? await prisma.vendorFile.findFirst({ where: { id, vendorId: user.id } }) : null
  // Invoice attachments need the invoice permission, everything else the documents permission.
  const needed = found?.kind === 'invoice' ? 'invoices.submit' : 'vendor_docs.manage_own'
  if (!found || !user.permissions.has(needed)) return res.status(404).json({ error: 'That file wasn’t found.' })
  res.setHeader('Content-Type', found.mimeType)
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(found.fileName)}`)
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Cache-Control', 'private, no-store')
  return res.end(decrypt(found.content))
}
