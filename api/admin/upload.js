import { put } from '@vercel/blob'
import formidable from 'formidable'
import { createReadStream } from 'fs'
import { readFile, unlink } from 'fs/promises'
import { requireAdmin } from '../../lib/auth.js'
import { prisma } from '../../lib/db.js'
import { piiReady, encrypt } from '../../lib/pii.js'

// Disable Vercel's default body parser so formidable can handle multipart
export const config = { api: { bodyParser: false } }

const IMG_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])
const DOC_TYPES = new Set(['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
const MAX_SIZE = 20 * 1024 * 1024 // 20 MB
const MAX_DOC_SIZE = 10 * 1024 * 1024 // 10 MB, employee documents live in the database

export default async function handler(req, res) {
  if (!(await requireAdmin(req, res))) return
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  const form = formidable({ maxFileSize: MAX_SIZE })

  form.parse(req, async (err, fields, files) => {
    if (err) {
      return res.status(400).json({ error: 'Upload failed: ' + err.message })
    }

    const file = Array.isArray(files.file) ? files.file[0] : files.file
    if (!file) return res.status(400).json({ error: 'No file provided' })

    const folder = (Array.isArray(fields.type) ? fields.type[0] : fields.type) || 'uploads'
    const isDocUpload = folder === 'employee-docs'
    const allowed = isDocUpload ? new Set([...IMG_TYPES, ...DOC_TYPES]) : IMG_TYPES
    if (!allowed.has(file.mimetype)) {
      return res.status(400).json({ error: isDocUpload ? 'Invalid file type. Allowed: JPEG, PNG, GIF, WebP, PDF, Word' : 'Invalid file type. Allowed: JPEG, PNG, GIF, WebP' })
    }

    // Employee documents (IDs, tax forms) never go to Blob, whose links are public: they're stored
    // encrypted in the database and only served to a signed-in admin.
    if (isDocUpload) {
      try {
        const employeeId = parseInt(Array.isArray(fields.employee_id) ? fields.employee_id[0] : fields.employee_id)
        if (!employeeId) return res.status(400).json({ error: 'employee_id required' })
        if (file.size > MAX_DOC_SIZE) return res.status(400).json({ error: 'Documents can be up to 10 MB.' })
        if (!piiReady()) return res.status(503).json({ error: 'Private document storage isn’t set up yet (encryption key missing).' })
        const saved = await prisma.employeeFile.create({
          data: {
            employeeId,
            fileName: (file.originalFilename || 'document').slice(0, 200),
            mimeType: file.mimetype,
            content:  encrypt(await readFile(file.filepath)),
          },
        })
        return res.json({
          success: true,
          url:     `/api/admin/employees?section=file&id=${saved.id}`,
          name:    file.originalFilename,
          size:    file.size,
          type:    file.mimetype,
        })
      } catch (e) {
        console.error('[upload]', e.code || e.name)
        return res.status(500).json({ error: 'Couldn’t save the document.' })
      } finally {
        await unlink(file.filepath).catch(() => {})
      }
    }

    const ext    = file.originalFilename?.split('.').pop() || 'jpg'
    const name   = `${folder}/${Date.now()}.${ext}`

    try {
      const token = process.env.BLOB_READ_WRITE_TOKEN
      if (!token) return res.status(500).json({ error: 'BLOB_READ_WRITE_TOKEN is not set in environment variables' })

      const stream = createReadStream(file.filepath)
      const blob   = await put(name, stream, {
        access:      'public',
        contentType: file.mimetype,
        token,
      })
      return res.json({
        success: true,
        url:     blob.url,
        name:    file.originalFilename,
        size:    file.size,
        type:    file.mimetype,
      })
    } catch (e) {
      return res.status(500).json({ error: 'Blob upload failed: ' + e.message })
    }
  })
}
