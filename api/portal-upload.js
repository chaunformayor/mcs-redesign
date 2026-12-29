// Vendor uploads: a W-9, an insurance certificate, a license, another document, or the file that goes
// with an invoice. A file is accepted only if its first bytes say it is a PDF, JPG, PNG or WebP, then
// it is stored encrypted in the database (a W-9 carries a tax ID). Nothing here is ever public.
import formidable from 'formidable'
import { readFile, unlink } from 'node:fs/promises'
import { prisma } from '../lib/db.js'
import { encrypt, piiReady } from '../lib/pii.js'
import { requirePortal, logEvent } from '../lib/portal.js'
import {
  DOC_KINDS, FILE_KINDS, KINDS_WITH_EXPIRY, MAX_FILE_BYTES, MAX_FILES_PER_VENDOR, MAX_BYTES_PER_VENDOR,
  parseDay, sniffMime, safeFileName,
} from '../lib/vendors.js'

// formidable reads the body itself (see server.js: handlers that set this skip the JSON parser).
export const config = { api: { bodyParser: false } }

const first = value => (Array.isArray(value) ? value[0] : value)
const dayNumber = date => Math.floor(date.getTime() / 86400000)

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
  const user = await requirePortal(req, res)
  if (!user) return
  if (user.role !== 'vendor') return res.status(403).json({ error: 'Your account can’t open this.' })

  const form = formidable({ maxFileSize: MAX_FILE_BYTES, maxFiles: 1 })
  form.parse(req, async (err, fields, files) => {
    const file = first(files?.file)
    try {
      if (err) {
        const tooBig = err.code === 1009 || /maxFileSize/i.test(err.message)
        return res.status(400).json({ error: tooBig ? 'Files can be up to 10 MB.' : 'The upload didn’t work. Please try again.' })
      }
      if (!file) return res.status(400).json({ error: 'Choose a file to upload.' })

      const kind = String(first(fields.kind) ?? '')
      if (kind !== 'invoice' && !DOC_KINDS.includes(kind)) return res.status(400).json({ error: 'Choose what kind of document this is.' })
      if (!user.permissions.has(kind === 'invoice' ? 'invoices.submit' : 'vendor_docs.manage_own')) {
        return res.status(403).json({ error: 'Your account can’t open this.' })
      }
      if (!piiReady()) return res.status(503).json({ error: 'Private document storage isn’t set up yet. Please call the office.' })

      // Insurance needs the date it runs out; a license may have one.
      let expiresOn = null
      const given = String(first(fields.expires_on) ?? '').trim()
      if (KINDS_WITH_EXPIRY.includes(kind) && (given || kind === 'insurance')) {
        expiresOn = parseDay(given)
        if (!expiresOn) return res.status(400).json({ error: 'Enter the date your insurance runs out.' })
        const days = dayNumber(expiresOn) - dayNumber(new Date())
        if (days < 0) return res.status(400).json({ error: 'That has already run out. Please upload a current one.' })
        if (days > 365 * 6) return res.status(400).json({ error: 'Check the expiry date.' })
      }

      const content = await readFile(file.filepath)
      const mimeType = sniffMime(content)
      if (!mimeType) return res.status(400).json({ error: 'Please upload a PDF, JPG, PNG or WebP file.' })

      const used = await prisma.vendorFile.aggregate({ where: { vendorId: user.id }, _count: true, _sum: { sizeBytes: true } })
      if (used._count >= MAX_FILES_PER_VENDOR || (used._sum.sizeBytes ?? 0) + content.length > MAX_BYTES_PER_VENDOR) {
        return res.status(400).json({ error: 'You’ve reached the upload limit. Please call the office.' })
      }

      const saved = await prisma.vendorFile.create({
        data: { vendorId: user.id, kind, fileName: safeFileName(file.originalFilename), mimeType, sizeBytes: content.length, expiresOn, content: encrypt(content) },
      })
      if (kind !== 'invoice') await logEvent({ userId: user.id, actor: user.email, event: 'vendor_doc_uploaded', detail: `${FILE_KINDS[kind]}: ${saved.fileName}`, ip: req.ip })
      return res.status(201).json({
        file: { id: saved.id, kind, kindLabel: FILE_KINDS[kind], name: saved.fileName, size: saved.sizeBytes, expiresOn: saved.expiresOn, uploadedAt: saved.createdAt },
      })
    } catch (e) {
      console.error('[portal-upload]', e.code || e.name)
      return res.status(500).json({ error: 'Something went wrong. Please try again.' })
    } finally {
      if (file?.filepath) await unlink(file.filepath).catch(() => {})
    }
  })
}
