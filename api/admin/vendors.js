// Admin side of the vendor portal: review the invoices vendors send in, assign jobs, and keep an eye
// on each vendor's W-9 and insurance. Vendors are portal logins with the "vendor" role.
import { prisma } from '../../lib/db.js'
import { decrypt } from '../../lib/pii.js'
import { verifyAdminToken, parseCookies } from '../../lib/auth.js'
import { logEvent } from '../../lib/portal.js'
import {
  DOC_KINDS, FILE_KINDS, INVOICE_STATUSES, PAY_METHODS, checkJob, complianceFor, parseDay,
} from '../../lib/vendors.js'

const NOT_SET_UP = 'The vendor tables aren’t set up yet (run seed-vendor-tables.sql).'
const clean = (value, max = 200) => String(value ?? '').trim().slice(0, max)
const num = value => Number(value || 0)
const OPEN_JOBS = ['assigned', 'in_progress']

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  const admin = await verifyAdminToken(parseCookies(req).mcs_admin)
  if (!admin) return res.status(401).json({ error: 'Unauthorized' })
  const actor = admin.uid ? `portal admin #${Number(admin.uid)}` : 'owner'
  const { section } = req.query
  const id = parseInt(req.query.id)

  try {
    if (section === 'summary' && req.method === 'GET') return await summary(res)
    if (section === 'vendors' && req.method === 'GET') return await vendors(res)
    if (section === 'jobs') return await jobs(req, res, { id, actor })
    if (section === 'invoices') return await invoices(req, res, { id, actor })
    if (section === 'docs') return await docs(req, res, { id, actor })
    if (section === 'file' && req.method === 'GET') return await file(res, id)
    return res.status(404).json({ error: 'Not found' })
  } catch (err) {
    if (err.code === 'P2021') return res.status(503).json({ error: NOT_SET_UP })
    console.error('[admin/vendors]', section, err.code || err.name)
    return res.status(500).json({ error: 'Something went wrong. Please try again.' })
  }
}

// What the sidebar badge shows: invoices waiting for review. (Kept to one cheap count, because the
// admin page asks for it every time it opens.)
async function summary(res) {
  return res.json({ toReview: await prisma.vendorInvoice.count({ where: { status: 'submitted' } }) })
}

// Every vendor login with what the office needs to know at a glance.
async function vendorOverview() {
  const list = await prisma.portalUser.findMany({ where: { role: 'vendor' }, orderBy: { name: 'asc' }, select: { id: true, name: true, email: true, phone: true, status: true } })
  if (!list.length) return []
  const ids = list.map(v => v.id)
  const year = new Date().getUTCFullYear()
  const [files, openJobs, byStatus, paidThisYear] = await Promise.all([
    prisma.vendorFile.findMany({ where: { vendorId: { in: ids }, kind: { in: DOC_KINDS } }, select: { vendorId: true, kind: true, expiresOn: true, createdAt: true } }),
    prisma.vendorJob.groupBy({ by: ['vendorId'], where: { vendorId: { in: ids }, status: { in: OPEN_JOBS } }, _count: true }),
    prisma.vendorInvoice.groupBy({ by: ['vendorId', 'status'], where: { vendorId: { in: ids } }, _count: true, _sum: { amount: true } }),
    prisma.vendorInvoice.groupBy({ by: ['vendorId'], where: { vendorId: { in: ids }, status: 'paid', paidOn: { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) } }, _sum: { amount: true } }),
  ])
  return list.map(v => {
    const unpaid = byStatus.filter(r => r.vendorId === v.id && ['submitted', 'approved'].includes(r.status))
    return {
      ...v,
      compliance: complianceFor(files.filter(f => f.vendorId === v.id)),
      fileCount: files.filter(f => f.vendorId === v.id).length,
      openJobs: openJobs.find(r => r.vendorId === v.id)?._count ?? 0,
      unpaidCount: unpaid.reduce((sum, r) => sum + r._count, 0),
      unpaidTotal: unpaid.reduce((sum, r) => sum + num(r._sum.amount), 0),
      paidThisYear: num(paidThisYear.find(r => r.vendorId === v.id)?._sum.amount),
    }
  })
}

async function vendors(res) {
  return res.json({ vendors: await vendorOverview(), year: new Date().getUTCFullYear() })
}

// ── Jobs ─────────────────────────────────────────────────────────────────────

const jobRow = j => ({
  id: j.id, vendorId: j.vendorId, vendorName: j.vendor?.name ?? null, title: j.title, poNumber: j.poNumber, address: j.address,
  description: j.description, status: j.status, startDate: j.startDate, dueDate: j.dueDate,
  amount: j.amount === null ? null : num(j.amount),
  invoiced: (j.invoices ?? []).filter(i => i.status !== 'rejected').reduce((sum, i) => sum + num(i.amount), 0),
  paid: (j.invoices ?? []).filter(i => i.status === 'paid').reduce((sum, i) => sum + num(i.amount), 0),
})

async function jobs(req, res, { id, actor }) {
  if (req.method === 'GET') {
    const status = String(req.query.status || 'open')
    const where = status === 'open' ? { status: { in: OPEN_JOBS } } : status === 'all' ? {} : { status }
    const list = await prisma.vendorJob.findMany({
      where, orderBy: { id: 'desc' }, take: 300,
      include: { vendor: { select: { name: true } }, invoices: { select: { amount: true, status: true } } },
    })
    return res.json({ jobs: list.map(jobRow) })
  }

  if (req.method === 'POST' || req.method === 'PUT') {
    const checked = checkJob(req.body ?? {})
    if (checked.error) return res.status(400).json({ error: checked.error })
    const v = checked.value
    if (v.vendorId && !(await prisma.portalUser.findFirst({ where: { id: v.vendorId, role: 'vendor' }, select: { id: true } }))) {
      return res.status(400).json({ error: 'Choose a vendor from the list.' })
    }
    try {
      if (req.method === 'POST') {
        const job = await prisma.vendorJob.create({ data: v })
        await logEvent({ userId: v.vendorId, actor, event: 'job_created', detail: `#${job.id} ${job.title}`, ip: req.ip })
        return res.status(201).json({ job: { id: job.id } })
      }
      if (!id || !(await prisma.vendorJob.findUnique({ where: { id }, select: { id: true } }))) return res.status(404).json({ error: 'Not found' })
      const job = await prisma.vendorJob.update({ where: { id }, data: v })
      await logEvent({ userId: v.vendorId, actor, event: 'job_updated', detail: `#${job.id} ${job.title} (${job.status})`, ip: req.ip })
      return res.json({ job: { id: job.id } })
    } catch (err) {
      if (err.code === 'P2002') return res.status(409).json({ error: 'That PO number is already on another job.' })
      throw err
    }
  }

  if (req.method === 'DELETE') {
    const job = id ? await prisma.vendorJob.findUnique({ where: { id }, include: { _count: { select: { invoices: true } } } }) : null
    if (!job) return res.status(404).json({ error: 'Not found' })
    if (job._count.invoices) return res.status(409).json({ error: 'This job has invoices on it. Mark it cancelled instead.' })
    await prisma.vendorJob.delete({ where: { id } })
    await logEvent({ userId: job.vendorId, actor, event: 'job_deleted', detail: `#${id} ${job.title}`, ip: req.ip })
    return res.json({ ok: true })
  }
  return res.status(405).json({ error: 'Method not allowed' })
}

// ── Invoices ─────────────────────────────────────────────────────────────────

const invoiceRow = i => ({
  id: i.id, vendorId: i.vendorId, vendorName: i.vendor?.name ?? null, vendorEmail: i.vendor?.email ?? null,
  jobId: i.jobId, jobTitle: i.job?.title ?? null, poNumber: i.job?.poNumber ?? null,
  // So the office can see at a glance whether the job's agreed amount is being exceeded.
  jobAmount: i.job?.amount == null ? null : num(i.job.amount),
  jobInvoiced: i.job ? i.job.invoices.filter(x => x.status !== 'rejected').reduce((sum, x) => sum + num(x.amount), 0) : null,
  invoiceNumber: i.invoiceNumber, invoiceDate: i.invoiceDate, amount: num(i.amount), description: i.description,
  status: i.status, adminNote: i.adminNote, decidedAt: i.decidedAt, paidOn: i.paidOn, paidMethod: i.paidMethod, paidReference: i.paidReference,
  createdAt: i.createdAt, fileId: i.fileId, fileName: i.file?.fileName ?? null,
})

async function invoices(req, res, { id, actor }) {
  if (req.method === 'GET') {
    const filter = String(req.query.status || 'review')
    const where = filter === 'review' ? { status: 'submitted' } : filter === 'all' ? {} : INVOICE_STATUSES.includes(filter) ? { status: filter } : { status: 'submitted' }
    const list = await prisma.vendorInvoice.findMany({
      where, orderBy: { id: 'desc' }, take: 300,
      include: {
        vendor: { select: { name: true, email: true } },
        job: { select: { title: true, poNumber: true, amount: true, invoices: { select: { amount: true, status: true } } } },
        file: { select: { fileName: true } },
      },
    })
    return res.json({ invoices: list.map(invoiceRow) })
  }

  const invoice = id ? await prisma.vendorInvoice.findUnique({ where: { id } }) : null
  if (!invoice) return res.status(404).json({ error: 'Not found' })

  if (req.method === 'PUT') {
    const body = req.body ?? {}
    const note = clean(body.note, 1000) || null
    let data
    switch (body.action) {
      case 'approve':
        if (!['submitted', 'rejected'].includes(invoice.status)) return res.status(400).json({ error: 'Only an invoice waiting for review can be approved.' })
        data = { status: 'approved', decidedAt: new Date(), adminNote: note }
        break
      case 'reject':
        if (!['submitted', 'approved'].includes(invoice.status)) return res.status(400).json({ error: 'This invoice can’t be turned down now.' })
        if (!note) return res.status(400).json({ error: 'Tell the vendor why, so they can fix it and send it again.' })
        data = { status: 'rejected', decidedAt: new Date(), adminNote: note }
        break
      case 'paid': {
        if (invoice.status === 'rejected') return res.status(400).json({ error: 'Approve the invoice before marking it paid.' })
        const paidOn = parseDay(body.paid_on)
        if (!paidOn) return res.status(400).json({ error: 'Enter the date it was paid.' })
        const method = body.paid_method ? String(body.paid_method) : null
        if (method && !PAY_METHODS.includes(method)) return res.status(400).json({ error: 'Choose how it was paid.' })
        data = {
          status: 'paid', decidedAt: invoice.decidedAt ?? new Date(), paidOn, paidMethod: method,
          paidReference: clean(body.paid_reference, 60) || null, ...(note ? { adminNote: note } : {}),
        }
        break
      }
      case 'reopen':
        if (invoice.status === 'submitted') return res.status(400).json({ error: 'It is already waiting for review.' })
        data = { status: 'submitted', decidedAt: null, adminNote: null, paidOn: null, paidMethod: null, paidReference: null }
        break
      default:
        return res.status(400).json({ error: 'Choose what to do with this invoice.' })
    }
    await prisma.vendorInvoice.update({ where: { id }, data })
    await logEvent({ userId: invoice.vendorId, actor, event: `invoice_${body.action === 'approve' ? 'approved' : body.action === 'reject' ? 'rejected' : body.action === 'paid' ? 'paid' : 'reopened'}`, detail: `#${id}, $${num(invoice.amount).toFixed(2)}`, ip: req.ip })
    return res.json({ ok: true, status: data.status })
  }

  if (req.method === 'DELETE') {
    if (invoice.status === 'paid') return res.status(400).json({ error: 'A paid invoice is a record and can’t be deleted. Send it back to review first if it was entered by mistake.' })
    await prisma.$transaction([
      prisma.vendorInvoice.delete({ where: { id } }),
      ...(invoice.fileId ? [prisma.vendorFile.deleteMany({ where: { id: invoice.fileId, kind: 'invoice' } })] : []),
    ])
    await logEvent({ userId: invoice.vendorId, actor, event: 'invoice_deleted', detail: `#${id}, $${num(invoice.amount).toFixed(2)}`, ip: req.ip })
    return res.json({ ok: true })
  }
  return res.status(405).json({ error: 'Method not allowed' })
}

// ── A vendor's files (W-9, insurance, license, other) ────────────────────────

async function docs(req, res, { id, actor }) {
  if (req.method === 'GET') {
    const vendorId = parseInt(req.query.vendor_id)
    if (!vendorId) return res.status(400).json({ error: 'vendor_id required' })
    const files = await prisma.vendorFile.findMany({
      where: { vendorId, kind: { in: DOC_KINDS } }, orderBy: { id: 'desc' },
      select: { id: true, kind: true, fileName: true, sizeBytes: true, expiresOn: true, createdAt: true },
    })
    return res.json({ files: files.map(f => ({ id: f.id, kind: f.kind, kindLabel: FILE_KINDS[f.kind], name: f.fileName, size: f.sizeBytes, expiresOn: f.expiresOn, uploadedAt: f.createdAt })) })
  }
  if (req.method === 'DELETE') {
    const found = id ? await prisma.vendorFile.findFirst({ where: { id, kind: { in: DOC_KINDS } }, select: { id: true, vendorId: true, kind: true, fileName: true } }) : null
    if (!found) return res.status(404).json({ error: 'Not found' })
    await prisma.vendorFile.delete({ where: { id } })
    await logEvent({ userId: found.vendorId, actor, event: 'vendor_doc_deleted', detail: `${FILE_KINDS[found.kind]}: ${found.fileName}`, ip: req.ip })
    return res.json({ ok: true })
  }
  return res.status(405).json({ error: 'Method not allowed' })
}

async function file(res, id) {
  const found = id ? await prisma.vendorFile.findUnique({ where: { id } }) : null
  if (!found) return res.status(404).json({ error: 'Not found' })
  res.setHeader('Content-Type', found.mimeType)
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(found.fileName)}`)
  res.setHeader('X-Content-Type-Options', 'nosniff')
  return res.end(decrypt(found.content))
}
