import { prisma } from '../../lib/db.js'
import { requireAdmin } from '../../lib/auth.js'
import { getPhoto, photoIds } from '../../lib/photos.js'

export default async function handler(req, res) {
  if (!(await requireAdmin(req, res))) return

  if (req.method === 'GET' && req.query.photo) {
    const data = await getPhoto(parseInt(req.query.photo) || 0)
    if (!data) return res.status(404).json({ error: 'Not found' })
    res.setHeader('Content-Type', 'image/jpeg')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'private, no-store')
    return res.end(Buffer.from(data))
  }

  if (req.method === 'GET') {
    const { status } = req.query
    const quotes = await prisma.quoteRequest.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: 'desc' },
    })
    const withPhoto = await photoIds().catch(() => new Set())
    return res.json({ quotes: quotes.map(q => ({ ...q, hasPhoto: withPhoto.has(q.id) })) })
  }

  return res.status(405).json({ error: 'Method not allowed' })
}
