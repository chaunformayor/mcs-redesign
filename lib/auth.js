import { SignJWT, jwtVerify } from 'jose'
import { prisma } from './db.js'

// In production there is no fallback secret: without ADMIN_JWT_SECRET, admin sessions can't be
// created or accepted (a public default would let anyone forge an admin cookie).
const getSecret = () => {
  const secret = process.env.ADMIN_JWT_SECRET
  if (!secret && process.env.NODE_ENV === 'production') throw new Error('ADMIN_JWT_SECRET is not set')
  return new TextEncoder().encode(secret || 'dev-secret-local-only')
}

// ── Token helpers ────────────────────────────────────────────────────────────

// The shared admin password signs in with no extra claims. An admin who signs in through the
// portal also carries uid (their portal user id) and a shorter life.
export async function signAdminToken(claims = {}, expires = '7d') {
  return new SignJWT({ role: 'admin', ...claims })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(expires)
    .sign(getSecret())
}

export async function verifyAdminToken(token) {
  if (!token) return null
  try {
    const { payload } = await jwtVerify(token, getSecret())
    if (payload.role !== 'admin') return null
    // A portal admin is only good while their account is still an active admin.
    if (payload.uid) {
      const user = await prisma.portalUser.findUnique({ where: { id: Number(payload.uid) }, select: { role: true, status: true } })
      if (user?.role !== 'admin' || user.status !== 'active') return null
    }
    return payload
  } catch {
    return null
  }
}

// ── Cookie helpers ───────────────────────────────────────────────────────────

export function parseCookies(req) {
  const header = req.headers?.cookie ?? ''
  return Object.fromEntries(
    header.split(';')
      .map(c => c.trim().split('='))
      .filter(([k]) => k)
      .map(([k, ...v]) => [k.trim(), v.join('=')])
  )
}

// Cookie string for setting the admin session (7 days unless told otherwise)
export function adminCookieHeader(token, maxAge = 7 * 24 * 60 * 60) {
  return `mcs_admin=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${maxAge}`
}

// Cookie string for clearing the admin session
export const clearAdminCookie =
  'mcs_admin=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0'

// ── Auth guard ───────────────────────────────────────────────────────────────

/**
 * Call at the start of any protected API handler.
 * Returns true if authenticated, false if it already sent a 401 response.
 */
export async function requireAdmin(req, res) {
  const cookies = parseCookies(req)
  const payload = await verifyAdminToken(cookies.mcs_admin)
  if (!payload) {
    res.status(401).json({ error: 'Unauthorized' })
    return false
  }
  return true
}
