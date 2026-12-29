// Portal sign-in: passwords, sessions, roles and permissions.
// Roles are admin, employee, client and vendor. A role's permissions are rows in role_permissions
// that an admin edits (Admin > Portal > Roles & permissions); admins can do everything.
import { SignJWT, jwtVerify } from 'jose'
import { scrypt, randomBytes, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { prisma } from './db.js'
import { hashToken, newToken } from './pii.js'
import { parseCookies } from './auth.js'

const scryptAsync = promisify(scrypt)

export const ROLES = ['admin', 'employee', 'client', 'vendor']
export const ROLE_LABELS = { admin: 'Admin', employee: 'Employee', client: 'Client', vendor: 'Vendor' }

// Every permission the portal knows. Ones marked soon are listed so the plan is visible, but
// nothing checks them yet and they can't be switched on.
export const PERMISSIONS = [
  { key: 'paystubs.view_own',  label: 'See their own pay stubs and year-to-date pay',     roles: ['employee'] },
  { key: 'paperwork.view_own', label: 'See their own signed tax forms (SSN hidden)',      roles: ['employee'] },
  { key: 'documents.view_own', label: 'See documents the office shared with them',        roles: ['employee'] },
  { key: 'profile.edit_own',   label: 'Update their own contact details',                 roles: ['employee', 'client', 'vendor'] },
  { key: 'projects.view_own',  label: 'See their own projects and estimates',             roles: ['client'], soon: true },
  { key: 'invoices.view_own',  label: 'See their own quotes, invoices and payments (opens the billing portal)', roles: ['client'] },
  { key: 'jobs.view_own',      label: 'See their own jobs and purchase orders',           roles: ['vendor'] },
  { key: 'invoices.submit',    label: 'Send invoices and see where they stand',           roles: ['vendor'] },
  { key: 'vendor_docs.manage_own', label: 'Upload their W-9 and insurance certificate',   roles: ['vendor'] },
]
const IMPLEMENTED = PERMISSIONS.filter(p => !p.soon)

export const PORTAL_COOKIE = 'mcs_portal'
export const SESSION_HOURS = 12
const MAX_FAILED_LOGINS = 8
const LOCK_MINUTES = 15
const TOKEN_DAYS = { invite: 7, reset: 3 }

const secret = () => {
  const value = process.env.ADMIN_JWT_SECRET
  if (!value && process.env.NODE_ENV === 'production') throw new Error('ADMIN_JWT_SECRET is not set')
  return new TextEncoder().encode(value || 'dev-secret-local-only')
}

// ── Passwords ────────────────────────────────────────────────────────────────

export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex')
  return `${salt}:${(await scryptAsync(password, salt, 64)).toString('hex')}`
}

let dummyHash
// With no stored hash (unknown email) this still does the same work, so timing doesn't reveal
// which emails have accounts.
export async function checkPassword(password, stored) {
  if (!stored) {
    dummyHash ??= await hashPassword(randomBytes(8).toString('hex'))
    await checkPassword(password, dummyHash)
    return false
  }
  const [salt, hash] = stored.split(':')
  if (!salt || !hash) return false
  const derived = await scryptAsync(password, salt, 64)
  const expected = Buffer.from(hash, 'hex')
  return expected.length === derived.length && timingSafeEqual(expected, derived)
}

export function passwordProblem(password, email = '') {
  if (typeof password !== 'string' || password.length < 10) return 'Use at least 10 characters.'
  if (password.length > 200) return 'That password is too long.'
  if (password.toLowerCase() === String(email).toLowerCase()) return 'The password can’t be your email address.'
  if (/^(.)\1+$/.test(password)) return 'Choose something less repetitive.'
  return null
}

// ── Sessions ─────────────────────────────────────────────────────────────────

export const signPortalToken = user =>
  new SignJWT({ uid: user.id })
    .setProtectedHeader({ alg: 'HS256' })
    .setAudience('portal')
    .setIssuedAt()
    .setExpirationTime(`${SESSION_HOURS}h`)
    .sign(secret())

export const sessionCookie = token =>
  `${PORTAL_COOKIE}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${SESSION_HOURS * 3600}`
export const clearSessionCookie = `${PORTAL_COOKIE}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`

export async function permissionsFor(role) {
  if (role === 'admin') return new Set(IMPLEMENTED.map(p => p.key))
  const allowed = new Set(IMPLEMENTED.filter(p => p.roles.includes(role)).map(p => p.key))
  const rows = await prisma.rolePermission.findMany({ where: { role } })
  return new Set(rows.map(r => r.permission).filter(key => allowed.has(key)))
}

// The signed-in portal user, read fresh from the database each time so a disabled account or a
// changed role takes effect immediately.
export async function getPortalUser(req) {
  const token = parseCookies(req)[PORTAL_COOKIE]
  if (!token) return null
  let uid
  try {
    uid = Number((await jwtVerify(token, secret(), { audience: 'portal' })).payload.uid)
  } catch {
    return null
  }
  const user = Number.isInteger(uid) ? await prisma.portalUser.findUnique({ where: { id: uid } }) : null
  if (!user || user.status !== 'active') return null
  return { ...user, permissions: await permissionsFor(user.role) }
}

// Sends the 401 or 403 itself and returns null when the request isn't allowed.
export async function requirePortal(req, res, permission) {
  const user = await getPortalUser(req)
  if (!user) {
    res.status(401).json({ error: 'Please sign in.' })
    return null
  }
  if (permission && !user.permissions.has(permission)) {
    res.status(403).json({ error: 'Your account can’t open this.' })
    return null
  }
  return user
}

// Clients' quotes, invoices and online payments live in Odoo's own customer portal (the office already
// invoices there), so this portal just points to it. Set CLIENT_PORTAL_URL to use another address.
export const CLIENT_PORTAL_URL = process.env.CLIENT_PORTAL_URL || 'https://mcs.crm.brrrr8academy.com/my'

export const publicUser = user => ({
  name: user.name,
  email: user.email,
  phone: user.phone,
  role: user.role,
  roleLabel: ROLE_LABELS[user.role],
  employeeLinked: Boolean(user.employeeId),
  permissions: [...user.permissions],
  clientPortalUrl: user.permissions.has('invoices.view_own') ? CLIENT_PORTAL_URL : null,
})

// ── One-time links ───────────────────────────────────────────────────────────

// A new invite or reset link replaces any earlier unused one for that person.
export async function issueToken(userId, kind) {
  const token = newToken()
  const expiresAt = new Date(Date.now() + TOKEN_DAYS[kind] * 24 * 60 * 60 * 1000)
  await prisma.$transaction([
    prisma.portalToken.deleteMany({ where: { userId, usedAt: null } }),
    prisma.portalToken.create({ data: { userId, kind, tokenHash: hashToken(token), expiresAt } }),
  ])
  return { token, expiresAt }
}
export { hashToken }

// ── Activity log ─────────────────────────────────────────────────────────────

export async function logEvent({ userId = null, actor, event, detail = null, ip = null }) {
  try {
    await prisma.portalEvent.create({ data: { userId, actor: String(actor).slice(0, 200), event, detail: detail && String(detail).slice(0, 300), ip } })
  } catch {
    // The log must never break a sign-in or an admin action.
  }
}

export const lockSettings = { MAX_FAILED_LOGINS, LOCK_MINUTES }
