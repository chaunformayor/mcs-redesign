import { put } from '@vercel/blob'
import formidable from 'formidable'
import { createReadStream } from 'fs'
import { requireAdmin } from '../../lib/auth.js'

// Disable Vercel's default body parser so formidable can handle multipart
export const config = { api: { bodyParser: false } }

const IMG_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])
const DOC_TYPES = new Set(['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
const MAX_SIZE = 20 * 1024 * 1024 // 20 MB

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
