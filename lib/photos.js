// Damage photos sent with an emergency request. They are kept in the database, never in public
// storage, and only a signed-in admin can open them.
import { prisma } from './db.js'

const MAX_BYTES = 1_400_000

let ready
function ensureTable() {
  ready ??= prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS request_photos (
    quote_request_id INTEGER PRIMARY KEY REFERENCES quote_requests(id) ON DELETE CASCADE,
    data BYTEA NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`).catch(err => { ready = undefined; throw err })
  return ready
}

// The page shrinks every photo to a JPEG before sending; anything else is refused.
export function decodeJpeg(base64) {
  if (typeof base64 !== 'string' || !base64) return null
  const data = Buffer.from(base64, 'base64')
  if (data.length > MAX_BYTES || data[0] !== 0xff || data[1] !== 0xd8 || data[2] !== 0xff) return null
  return data
}

export async function savePhoto(quoteId, data) {
  await ensureTable()
  await prisma.$executeRaw`INSERT INTO request_photos (quote_request_id, data) VALUES (${quoteId}, ${data})`
}

export async function photoIds() {
  await ensureTable()
  const rows = await prisma.$queryRaw`SELECT quote_request_id AS id FROM request_photos`
  return new Set(rows.map(r => r.id))
}

export async function getPhoto(quoteId) {
  await ensureTable()
  const rows = await prisma.$queryRaw`SELECT data FROM request_photos WHERE quote_request_id = ${quoteId}`
  return rows[0]?.data ?? null
}
