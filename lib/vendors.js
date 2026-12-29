// Rules for the vendor side of the portal: which files a vendor may upload, how W-9 and insurance
// status is worked out, and how an invoice or a job is checked. Plain functions, no database, so
// they can be tested offline (tests/portal-unit.mjs).

export const FILE_KINDS = { w9: 'W-9', insurance: 'Certificate of insurance', license: 'License', other: 'Other document', invoice: 'Invoice attachment' }
export const DOC_KINDS = ['w9', 'insurance', 'license', 'other']      // listed under "W-9 & insurance"
export const KINDS_WITH_EXPIRY = ['insurance', 'license']
export const MAX_FILE_BYTES = 10 * 1024 * 1024                         // files live in the database, encrypted
export const MAX_FILES_PER_VENDOR = 40
export const MAX_BYTES_PER_VENDOR = 100 * 1024 * 1024
export const MAX_OPEN_INVOICES = 25                                    // waiting for review at one time
export const EXPIRING_DAYS = 30

export const JOB_STATUSES = ['assigned', 'in_progress', 'completed', 'cancelled']
export const JOB_LABELS = { assigned: 'Assigned', in_progress: 'In progress', completed: 'Completed', cancelled: 'Cancelled' }
export const INVOICE_STATUSES = ['submitted', 'approved', 'rejected', 'paid']
export const INVOICE_LABELS = { submitted: 'Waiting for review', approved: 'Approved', rejected: 'Not approved', paid: 'Paid' }
export const PAY_METHODS = ['check', 'zelle', 'ach', 'cash', 'other']

const clean = (value, max) => String(value ?? '').trim().slice(0, max)

// ── Files ────────────────────────────────────────────────────────────────────

// What a file really is, from its first bytes, never from the name or type the browser claimed.
// Only these four are accepted, so nothing a browser could run is ever stored or served.
export function sniffMime(buf) {
  if (!buf || buf.length < 12) return null
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf'
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  return null
}

// A file name that is safe to show and to put in a download header.
export const safeFileName = name => clean(String(name ?? '').replace(/[\\/\r\n"]+/g, '_'), 120) || 'document'

// ── Dates ────────────────────────────────────────────────────────────────────

// "2026-12-29" to midnight UTC of that day, or null if it isn't a real calendar date.
export function parseDay(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? '').trim())
  if (!m) return null
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] ? d : null
}
const dayNumber = date => Math.floor(new Date(date).getTime() / 86400000)

// ── W-9 and insurance ────────────────────────────────────────────────────────

// valid, expiring (30 days or less left), expired, or missing.
export function insuranceStatus(expiresOn, now = new Date()) {
  if (!expiresOn) return { state: 'missing' }
  const days = dayNumber(expiresOn) - dayNumber(now)
  return { state: days < 0 ? 'expired' : days <= EXPIRING_DAYS ? 'expiring' : 'valid', days, expiresOn }
}

// What the office needs from one vendor: a W-9 on file and an insurance certificate that hasn't run out.
// The newest W-9 counts, and the insurance certificate that runs the longest.
export function complianceFor(files, now = new Date()) {
  const w9 = files.filter(f => f.kind === 'w9').sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0]
  const insurance = files.filter(f => f.kind === 'insurance' && f.expiresOn).sort((a, b) => new Date(b.expiresOn) - new Date(a.expiresOn))[0]
  return {
    w9: w9 ? { state: 'on_file', uploadedAt: w9.createdAt } : { state: 'missing' },
    insurance: insurance ? insuranceStatus(insurance.expiresOn, now) : { state: 'missing' },
  }
}

// ── Invoices (what a vendor sends in) ────────────────────────────────────────

export function checkInvoice(body, now = new Date()) {
  const amount = Number(String(body?.amount ?? '').replace(/[$,\s]/g, ''))
  if (!Number.isFinite(amount) || amount <= 0) return { error: 'Enter the invoice amount.' }
  if (amount > 1_000_000) return { error: 'That amount looks too large. Please check it, or call the office.' }
  const invoiceDate = parseDay(body?.invoiceDate)
  const today = dayNumber(now)
  if (!invoiceDate || dayNumber(invoiceDate) > today + 7 || dayNumber(invoiceDate) < today - 730) return { error: 'Check the invoice date.' }
  return {
    value: {
      amount: Math.round(amount * 100) / 100,
      invoiceDate,
      invoiceNumber: clean(body.invoiceNumber, 50) || null,
      description: clean(body.description, 2000) || null,
      jobId: Number.isInteger(Number(body.jobId)) && Number(body.jobId) > 0 ? Number(body.jobId) : null,
      fileId: Number.isInteger(Number(body.fileId)) && Number(body.fileId) > 0 ? Number(body.fileId) : null,
    },
  }
}

// ── Jobs (what the office assigns) ───────────────────────────────────────────

export function checkJob(body) {
  const title = clean(body?.title, 120)
  if (!title) return { error: 'A job needs a title.' }
  const status = body.status ?? 'assigned'
  if (!JOB_STATUSES.includes(status)) return { error: 'Choose a status.' }
  const startDate = body.start_date ? parseDay(body.start_date) : null
  const dueDate = body.due_date ? parseDay(body.due_date) : null
  if ((body.start_date && !startDate) || (body.due_date && !dueDate)) return { error: 'Check the dates.' }
  if (startDate && dueDate && dueDate < startDate) return { error: 'The due date can’t be before the start date.' }
  let amount = null
  if (body.amount !== undefined && body.amount !== null && String(body.amount).trim() !== '') {
    amount = Number(String(body.amount).replace(/[$,\s]/g, ''))
    if (!Number.isFinite(amount) || amount < 0 || amount > 10_000_000) return { error: 'Check the amount.' }
    amount = Math.round(amount * 100) / 100
  }
  const vendorId = parseInt(body.vendor_id) || null
  return {
    value: {
      title, status, startDate, dueDate, amount, vendorId,
      poNumber: clean(body.po_number, 40) || null,
      address: clean(body.address, 200) || null,
      description: clean(body.description, 2000) || null,
    },
  }
}
