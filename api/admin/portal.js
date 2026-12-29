// Admin side of the portal: who has a login, what role they have, and what each role may do.
import { prisma } from '../../lib/db.js'
import { verifyAdminToken, parseCookies } from '../../lib/auth.js'
import { ROLES, PERMISSIONS, issueToken, logEvent } from '../../lib/portal.js'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const EDITABLE_ROLES = ROLES.filter(role => role !== 'admin') // admins can always do everything
const NOT_SET_UP = 'The portal isn’t set up yet (its database tables are missing).'
const clean = (value, max = 200) => String(value ?? '').trim().slice(0, max)

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  const admin = await verifyAdminToken(parseCookies(req).mcs_admin)
  if (!admin) return res.status(401).json({ error: 'Unauthorized' })
  const me = admin.uid ? Number(admin.uid) : null
  const actor = me ? `portal admin #${me}` : 'owner'
  const { section } = req.query
  const id = parseInt(req.query.id)

  try {
    if (section === 'users') return await users(req, res, { id, me, actor })
    if (section === 'invite' && req.method === 'POST') return await invite(req, res, actor)
    if (section === 'link' && req.method === 'POST') return await link(res, id, actor)
    if (section === 'permissions') return await permissions(req, res, actor)
    if (section === 'events' && req.method === 'GET') return await events(req, res)
    return res.status(404).json({ error: 'Not found' })
  } catch (err) {
    if (err.code === 'P2021') return res.status(503).json({ error: NOT_SET_UP })
    console.error('[admin/portal]', section, err.code || err.name)
    return res.status(500).json({ error: 'Something went wrong. Please try again.' })
  }
}

// ── People ───────────────────────────────────────────────────────────────────

async function users(req, res, { id, me, actor }) {
  if (req.method === 'GET') {
    const [list, links, employees] = await Promise.all([
      prisma.portalUser.findMany({ orderBy: [{ role: 'asc' }, { name: 'asc' }], include: { employee: { select: { firstName: true, lastName: true } } } }),
      prisma.portalToken.findMany({ where: { usedAt: null, expiresAt: { gt: new Date() } }, select: { userId: true, kind: true, expiresAt: true } }),
      prisma.employee.findMany({ orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }], select: { id: true, firstName: true, lastName: true, email: true, employmentType: true, status: true } }),
    ])
    const linked = new Set(list.map(u => u.employeeId).filter(Boolean))
    return res.json({
      users: list.map(u => ({
        id: u.id, name: u.name, email: u.email, phone: u.phone, role: u.role, status: u.status, employeeId: u.employeeId,
        employeeName: u.employee ? `${u.employee.firstName} ${u.employee.lastName}` : null,
        lastLoginAt: u.lastLoginAt, createdAt: u.createdAt,
        openLink: links.find(l => l.userId === u.id) ?? null,
      })),
      employees: employees.map(e => ({ ...e, hasLogin: linked.has(e.id) })),
    })
  }

  if (!id) return res.status(400).json({ error: 'id required' })
  const user = await prisma.portalUser.findUnique({ where: { id } })
  if (!user) return res.status(404).json({ error: 'Not found' })
  if (id === me && (req.method === 'DELETE' || 'role' in (req.body ?? {}) || 'status' in (req.body ?? {}))) {
    return res.status(400).json({ error: 'You can’t change or remove your own account here.' })
  }

  if (req.method === 'PUT') {
    const body = req.body ?? {}
    const data = {}
    if ('name' in body) {
      data.name = clean(body.name, 100)
      if (!data.name) return res.status(400).json({ error: 'A name is required.' })
    }
    if ('phone' in body) data.phone = clean(body.phone, 30) || null
    if ('role' in body) {
      if (!ROLES.includes(body.role)) return res.status(400).json({ error: 'Choose a role.' })
      data.role = body.role
    }
    if ('employee_id' in body) {
      const employeeId = body.employee_id ? parseInt(body.employee_id) : null
      if (employeeId) {
        if (!(await prisma.employee.findUnique({ where: { id: employeeId }, select: { id: true } }))) return res.status(400).json({ error: 'That employee wasn’t found.' })
        if (await prisma.portalUser.findFirst({ where: { employeeId, NOT: { id } }, select: { id: true } })) return res.status(409).json({ error: 'That employee already has a portal login.' })
      }
      data.employeeId = employeeId
    }
    if ('status' in body) {
      if (!['active', 'disabled'].includes(body.status)) return res.status(400).json({ error: 'Choose active or disabled.' })
      // Turning an account back on only reactivates one that has a password; otherwise it waits for its link.
      data.status = body.status === 'disabled' ? 'disabled' : user.passwordHash ? 'active' : 'invited'
    }
    const role = data.role ?? user.role
    const employeeId = 'employeeId' in data ? data.employeeId : user.employeeId
    if (role === 'employee' && !employeeId) {
      return res.status(400).json({ error: 'An employee login has to be linked to an employee.' })
    }
    const updated = await prisma.portalUser.update({ where: { id }, data })
    const changes = Object.entries(data).filter(([key, value]) => String(user[key] ?? '') !== String(value ?? '')).map(([key, value]) => `${key}: ${user[key] ?? '-'} to ${value ?? '-'}`)
    if (changes.length) await logEvent({ userId: id, actor, event: 'user_updated', detail: changes.join('; '), ip: req.ip })
    return res.json({ user: { id: updated.id } })
  }

  if (req.method === 'DELETE') {
    // A vendor's invoices and files are records; turn the login off rather than losing them.
    if (user.role === 'vendor') {
      const [invoices, files] = await Promise.all([prisma.vendorInvoice.count({ where: { vendorId: id } }), prisma.vendorFile.count({ where: { vendorId: id } })])
        .catch(err => (err.code === 'P2021' ? [0, 0] : Promise.reject(err))) // vendor tables not created yet
      if (invoices || files) return res.status(409).json({ error: 'This vendor has invoices or documents on file, so the login can’t be deleted. Turn it off instead.' })
    }
    await prisma.portalUser.delete({ where: { id } })
    await logEvent({ actor, event: 'user_deleted', detail: `${user.email} (${user.role})`, ip: req.ip })
    return res.json({ ok: true })
  }

  return res.status(405).json({ error: 'Method not allowed' })
}

async function invite(req, res, actor) {
  const body = req.body ?? {}
  const email = clean(body.email).toLowerCase()
  const role = body.role
  let name = clean(body.name, 100)
  if (!ROLES.includes(role)) return res.status(400).json({ error: 'Choose a role.' })
  if (!EMAIL.test(email)) return res.status(400).json({ error: 'A valid email address is required.' })

  let employeeId = null
  if (role === 'employee') {
    employeeId = parseInt(body.employee_id) || null
    const employee = employeeId ? await prisma.employee.findUnique({ where: { id: employeeId } }) : null
    if (!employee) return res.status(400).json({ error: 'Choose which employee this login is for.' })
    if (await prisma.portalUser.findFirst({ where: { employeeId }, select: { id: true } })) return res.status(409).json({ error: 'That employee already has a portal login.' })
    name ||= `${employee.firstName} ${employee.lastName}`
  }
  if (!name) return res.status(400).json({ error: 'A name is required.' })
  if (await prisma.portalUser.findUnique({ where: { email }, select: { id: true } })) return res.status(409).json({ error: 'Someone with that email already has a portal login.' })

  const user = await prisma.portalUser.create({ data: { email, name, role, employeeId, status: 'invited' } })
  const { token, expiresAt } = await issueToken(user.id, 'invite')
  await logEvent({ userId: user.id, actor, event: 'invited', detail: role, ip: req.ip })
  return res.status(201).json({ user: { id: user.id, name, email, role }, token, expiresAt })
}

// A fresh link for someone: an invite if they haven't set a password yet, otherwise a reset.
async function link(res, id, actor) {
  const user = id ? await prisma.portalUser.findUnique({ where: { id } }) : null
  if (!user) return res.status(404).json({ error: 'Not found' })
  if (user.status === 'disabled') return res.status(400).json({ error: 'Turn this account back on first.' })
  const kind = user.passwordHash ? 'reset' : 'invite'
  const { token, expiresAt } = await issueToken(user.id, kind)
  await logEvent({ userId: user.id, actor, event: `${kind}_link_created` })
  return res.json({ user: { id: user.id, name: user.name, email: user.email, role: user.role }, kind, token, expiresAt })
}

// ── Roles and permissions ────────────────────────────────────────────────────

async function permissions(req, res, actor) {
  if (req.method === 'GET') {
    const rows = await prisma.rolePermission.findMany()
    return res.json({
      roles: EDITABLE_ROLES,
      catalog: PERMISSIONS,
      granted: Object.fromEntries(EDITABLE_ROLES.map(role => [role, rows.filter(r => r.role === role).map(r => r.permission)])),
    })
  }
  if (req.method === 'PUT') {
    const { role, permission, allowed } = req.body ?? {}
    const known = PERMISSIONS.find(p => p.key === permission)
    if (!EDITABLE_ROLES.includes(role)) return res.status(400).json({ error: 'Admins can always do everything; choose another role.' })
    if (!known || known.soon || !known.roles.includes(role)) return res.status(400).json({ error: 'That permission can’t be set for this role.' })
    if (allowed) await prisma.rolePermission.upsert({ where: { role_permission: { role, permission } }, update: {}, create: { role, permission } })
    else await prisma.rolePermission.deleteMany({ where: { role, permission } })
    await logEvent({ actor, event: 'permission_changed', detail: `${role}: ${permission} ${allowed ? 'on' : 'off'}`, ip: req.ip })
    return res.json({ ok: true })
  }
  return res.status(405).json({ error: 'Method not allowed' })
}

async function events(req, res) {
  const userId = parseInt(req.query.user_id) || undefined
  const rows = await prisma.portalEvent.findMany({ where: { userId }, orderBy: { id: 'desc' }, take: 100 })
  return res.json({ events: rows })
}
