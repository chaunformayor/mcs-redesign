// Portal test for the STAGING site only: about 130 checks of sign-in, roles, permissions, "employees see
// only their own records", lock-out, the attempt limit, turning people off, and the vendor side
// (jobs, invoices, W-9 and insurance uploads).
//
// It creates its own made-up people ("Portal Test ..."), pay records and documents, and removes exactly
// those again, even if a check throws. It never touches other records. It refuses to run anywhere but staging.
//
// Run it from the oracle-servers repo:  web/host/mcs-portal-test.sh
// (that pipes this file into the staging container: `docker exec -i mcs-staging node --input-type=module`)
if (process.env.STAGING !== '1') {
  console.error('This test only runs on the staging site (STAGING=1). Stopping.')
  process.exit(2)
}

const base = 'http://localhost:3000'
const { prisma } = await import('/app/lib/db.js')
const { encryptText } = await import('/app/lib/pii.js')

// Each group of checks pretends to be a different visitor address, and the addresses change on every
// run, so the sign-in attempt limit (10 per 15 minutes per visitor) never leaks between groups or runs.
const RUN = 100 + Math.floor(Math.random() * 150)
const ip = (group, n) => `10.${RUN}.${group}.${n}`
const TEST_EMAILS = ['worker.test@example.com', 'admin.test@example.com', 'vendor.a.test@example.com', 'vendor.b.test@example.com', 'client.test@example.com']
const VENDOR_PERMISSIONS = ['jobs.view_own', 'invoices.submit', 'vendor_docs.manage_own']

let failed = 0, n = 0
const check = (label, ok, extra = '') => { n++; console.log(ok ? 'ok  ' : 'FAIL', label, ok ? '' : `<- ${extra}`); if (!ok) failed++ }

async function call(method, path, { cookie, body, from = ip(0, 1), raw = false } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'x-forwarded-for': from, ...(cookie ? { cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const cookies = res.headers.getSetCookie().map(c => c.split(';')[0])
  const data = raw ? Buffer.from(await res.arrayBuffer()) : await res.json().catch(() => ({}))
  return { status: res.status, data, headers: res.headers, cookies }
}
const jar = cookies => cookies.filter(c => !/=$/.test(c)).join('; ')

const made = { employeeIds: [], eventFloor: 0 }

// The vendor tables may not exist yet when this runs before seed-vendor-tables.sql; that is not an error here.
const quiet = promise => promise.catch(err => { if (err.code !== 'P2021') throw err })

async function cleanUp() {
  const users = await prisma.portalUser.findMany({ where: { email: { in: TEST_EMAILS } }, select: { id: true } })
  const vendorIds = users.map(u => u.id)
  // Vendor records first: invoices and files keep their vendor in place until they are gone.
  await quiet(prisma.vendorInvoice.deleteMany({ where: { vendorId: { in: vendorIds } } }))
  await quiet(prisma.vendorFile.deleteMany({ where: { vendorId: { in: vendorIds } } }))
  await quiet(prisma.vendorJob.deleteMany({ where: { OR: [{ vendorId: { in: vendorIds } }, { title: { startsWith: 'Portal Test ' } }] } }))
  await prisma.portalUser.deleteMany({ where: { email: { in: TEST_EMAILS } } })
  // Deleting a test employee also removes their pay records, documents, files and tax forms.
  await prisma.employee.deleteMany({ where: { OR: [{ id: { in: made.employeeIds } }, { firstName: 'Portal', lastName: { startsWith: 'Test ' } }] } })
  await prisma.portalEvent.deleteMany({
    where: {
      id: { gt: made.eventFloor },
      OR: [{ userId: { in: users.map(u => u.id) } }, { actor: { in: TEST_EMAILS } }, { actor: { startsWith: 'nobody' } }, { event: { in: ['permission_changed', 'user_deleted', 'job_created', 'job_updated', 'job_deleted', 'invoice_approved', 'invoice_rejected', 'invoice_paid', 'invoice_reopened', 'invoice_deleted', 'vendor_doc_deleted'] } }],
    },
  })
  const defaults = [['employee', 'paystubs.view_own'], ['client', 'invoices.view_own'], ...VENDOR_PERMISSIONS.map(permission => ['vendor', permission])]
  for (const [role, permission] of defaults) {
    await prisma.rolePermission.upsert({ where: { role_permission: { role, permission } }, update: {}, create: { role, permission } })
  }
}

try {
  await cleanUp() // leftovers of an earlier run that crashed
  made.eventFloor = (await prisma.portalEvent.aggregate({ _max: { id: true } }))._max.id ?? 0

  // ── Admin (the shared owner password) ──────────────────────────────────────
  const adminLogin = await call('POST', '/api/admin/auth', { body: { password: process.env.ADMIN_PASSWORD }, from: ip(99, 9) })
  const owner = jar(adminLogin.cookies)
  check('owner can sign in to admin', adminLogin.status === 200 && owner.includes('mcs_admin='))
  const adminApi = (method, path, body) => call(method, path, { cookie: owner, body, from: ip(99, 9) })

  const makeEmployee = async (last, type) => {
    const r = await adminApi('POST', '/api/admin/employees', { first_name: 'Portal', last_name: last, email: `${last.toLowerCase().replace(/\W/g, '.')}@example.com`, employment_type: type, pay_type: 'hourly', pay_rate: 20, hire_date: '2026-12-01', phone: '000-000-0000', address: '1 Test Way', position: 'tester' })
    made.employeeIds.push(r.data.employee.id)
    return r.data.employee
  }
  const worker = await makeEmployee('Test Worker', 'w2')
  const contractor = await makeEmployee('Test Contractor', '1099')
  check('test employee and contractor created', Boolean(worker?.id && contractor?.id))

  // Pay records for both people, to prove each only ever sees their own
  const makePay = (employee, gross, check_number) => adminApi('POST', '/api/admin/employees?section=payroll', {
    employee_id: employee.id, period_start: '2026-11-23', period_end: '2026-12-06', hours_regular: 40, gross_pay: gross,
    deduction_ss: gross * 0.062, deduction_medicare: gross * 0.0145, net_pay: gross * 0.9, payment_date: '2026-12-10', payment_method: 'check', check_number,
  }).then(r => r.data.record)
  const workerRecord = await makePay(worker, 1000, '9000901')
  const otherRecord = await makePay(contractor, 5000, '9000902')
  check('test pay records created', Boolean(workerRecord?.id && otherRecord?.id), 'is check number 9000901/9000902 already in use?')

  // ── Inviting people ────────────────────────────────────────────────────────
  const invite = body => adminApi('POST', '/api/admin/portal?section=invite', body)
  const inv = await invite({ name: '', email: 'Worker.Test@Example.com', role: 'employee', employee_id: worker.id })
  check('invite an employee (name taken from their record, email lowercased)', inv.status === 201 && inv.data.user.email === 'worker.test@example.com' && inv.data.user.name.startsWith('Portal'), JSON.stringify(inv.data))
  check('invite link is a 43-character token', /^[\w-]{43}$/.test(inv.data.token))
  check('same email again is refused', (await invite({ name: 'X', email: 'worker.test@example.com', role: 'client' })).status === 409)
  check('same employee twice is refused', (await invite({ email: 'other.test@example.com', role: 'employee', employee_id: worker.id })).status === 409)
  check('employee login needs an employee', (await invite({ name: 'X', email: 'x1.test@example.com', role: 'employee' })).status === 400)
  check('bad role refused', (await invite({ name: 'X', email: 'x2.test@example.com', role: 'owner' })).status === 400)
  check('bad email refused', (await invite({ name: 'X', email: 'not-an-email', role: 'client' })).status === 400)
  check('only the signed-in admin can invite', (await call('POST', '/api/admin/portal?section=invite', { body: { name: 'X', email: 'x3.test@example.com', role: 'client' }, from: ip(99, 8) })).status === 401)

  // ── Choosing a password from the link ──────────────────────────────────────
  const link = await call('POST', '/api/portal?action=link-info', { body: { token: inv.data.token }, from: ip(10, 1) })
  check('link says who it is for', link.status === 200 && link.data.email === 'worker.test@example.com' && link.data.kind === 'invite', JSON.stringify(link.data))
  check('made-up link is refused', (await call('POST', '/api/portal?action=link-info', { body: { token: 'A'.repeat(43) }, from: ip(10, 1) })).status === 410)
  check('malformed link is refused', (await call('POST', '/api/portal?action=link-info', { body: { token: 'short' }, from: ip(10, 1) })).status === 410)
  check('weak password refused', (await call('POST', '/api/portal?action=set-password', { body: { token: inv.data.token, password: 'short' }, from: ip(10, 1) })).status === 400)
  const PASSWORD = 'staging-test-password-1'
  const set = await call('POST', '/api/portal?action=set-password', { body: { token: inv.data.token, password: PASSWORD }, from: ip(10, 1) })
  let workerCookie = jar(set.cookies)
  check('choosing a password signs them in (portal session only, no admin session)', set.status === 200 && workerCookie.includes('mcs_portal=') && !workerCookie.includes('mcs_admin=') && set.data.next === '/portal', JSON.stringify(set.data))
  check('the link works only once', (await call('POST', '/api/portal?action=set-password', { body: { token: inv.data.token, password: 'another-password-2' }, from: ip(10, 1) })).status === 410)

  // ── Signing in ─────────────────────────────────────────────────────────────
  const bad = await call('POST', '/api/portal?action=login', { body: { email: 'worker.test@example.com', password: 'wrong-password' }, from: ip(20, 1) })
  const unknown = await call('POST', '/api/portal?action=login', { body: { email: 'nobody@example.com', password: 'wrong-password' }, from: ip(20, 1) })
  check('wrong password refused, and says the same as an unknown email', bad.status === 401 && unknown.status === 401 && bad.data.error === unknown.data.error)
  const good = await call('POST', '/api/portal?action=login', { body: { email: 'WORKER.test@example.com', password: PASSWORD }, from: ip(20, 1) })
  workerCookie = jar(good.cookies)
  check('right password signs in (email case ignored)', good.status === 200 && good.data.user.role === 'employee' && good.data.user.permissions.length === 4, JSON.stringify(good.data))
  const worker$ = (action, extra = '') => call('GET', `/api/portal?action=${action}${extra}`, { cookie: workerCookie, from: ip(20, 2) })
  check('anonymous visitor can not see pay stubs', (await call('GET', '/api/portal?action=paystubs', { from: ip(20, 3) })).status === 401)
  check('a made-up session cookie is refused', (await call('GET', '/api/portal?action=me', { cookie: 'mcs_portal=abc.def.ghi', from: ip(20, 3) })).status === 401)

  // ── Employees see only their own records ───────────────────────────────────
  const stubs = (await worker$('paystubs')).data
  check('employee sees their own pay stub', stubs.records?.length === 1 && stubs.records[0].id === workerRecord.id && stubs.records[0].checkNumber === '9000901', JSON.stringify(stubs))
  check('year-to-date totals are theirs only', stubs.ytd?.gross === 1000 && stubs.ytd.stubs === 1, JSON.stringify(stubs.ytd))
  const stubHtml = await call('GET', `/api/portal?action=stub&id=${workerRecord.id}`, { cookie: workerCookie, from: ip(20, 2), raw: true })
  const html = stubHtml.data.toString()
  check('own pay stub page opens', stubHtml.status === 200 && /text\/html/.test(stubHtml.headers.get('content-type')) && html.includes('Portal Test Worker') && html.includes('Check No. 9000901') && html.includes('$1,000.00'))
  check('stub page has a locked-down content policy', /default-src 'none'/.test(stubHtml.headers.get('content-security-policy') || ''))
  check('someone else’s pay stub is not found', (await worker$('stub', `&id=${otherRecord.id}`)).status === 404)
  check('a stub id that does not exist is not found', (await worker$('stub', '&id=99999999')).status === 404)

  await prisma.taxForm.create({ data: { employeeId: worker.id, formType: 'w4', taxYear: 2026, data: { secret: 'private answers' }, tinEncrypted: encryptText('999999999'), tinLast4: '9999', signedName: 'Test', signerIp: '1.1.1.1' } })
  const paper = (await worker$('paperwork')).data
  check('paperwork lists forms with only the last four digits', paper.forms?.length === 1 && paper.forms[0].tinLast4 === '9999' && !JSON.stringify(paper).includes('private answers') && !JSON.stringify(paper).includes('tinEncrypted'), JSON.stringify(paper))

  // Documents: private until shared
  const form = new FormData()
  form.set('type', 'employee-docs'); form.set('employee_id', String(worker.id)); form.set('file', new Blob(['%PDF-1.4 portal test document'], { type: 'application/pdf' }), 'handbook.pdf')
  const up = await fetch(base + '/api/admin/upload', { method: 'POST', headers: { cookie: owner, 'x-forwarded-for': ip(99, 9) }, body: form }).then(r => r.json())
  const doc = (await adminApi('POST', '/api/admin/employees?section=docs', { employee_id: worker.id, document_name: 'Handbook', document_type: 'other', file_url: up.url, file_type: 'application/pdf' })).data.document
  check('a new document is private by default', doc.sharedWithEmployee === false)
  check('employee does not see an unshared document', (await worker$('documents')).data.documents.length === 0)
  check('employee can not open an unshared document by id', (await worker$('file', `&id=${doc.id}`)).status === 404)
  await adminApi('PUT', `/api/admin/employees?section=docs&id=${doc.id}`, { shared: true })
  const docs = (await worker$('documents')).data.documents
  check('after sharing, the employee sees it', docs.length === 1 && docs[0].name === 'Handbook')
  const fileRes = await call('GET', `/api/portal?action=file&id=${doc.id}`, { cookie: workerCookie, from: ip(20, 2), raw: true })
  check('and can open it (decrypted, correct bytes)', fileRes.status === 200 && fileRes.data.toString() === '%PDF-1.4 portal test document' && fileRes.headers.get('content-type') === 'application/pdf')
  await adminApi('PUT', `/api/admin/employees?section=docs&id=${doc.id}`, { shared: false })
  check('unsharing hides it again', (await worker$('file', `&id=${doc.id}`)).status === 404)

  // Own details
  const prof = await call('PUT', '/api/portal?action=profile', { cookie: workerCookie, from: ip(20, 2), body: { phone: '314-555-0100', address: '1 Test St', emergencyContact: 'Sam', emergencyPhone: '314-555-0199', payRate: 99, status: 'terminated', position: 'boss' } })
  const after = (await adminApi('GET', '/api/admin/employees')).data.employees.find(e => e.id === worker.id)
  check('employee can update their own contact details', prof.status === 200 && after.phone === '314-555-0100' && after.address === '1 Test St' && after.emergencyContact === 'Sam')
  check('but not their pay rate, status or position', Number(after.payRate) === 20 && after.status === 'active' && after.position === 'tester', JSON.stringify([after.payRate, after.status, after.position]))

  // Password change
  check('changing password needs the current one', (await call('POST', '/api/portal?action=change-password', { cookie: workerCookie, from: ip(20, 2), body: { current: 'nope', next: 'a-new-password-99' } })).status === 400)
  check('changing password works', (await call('POST', '/api/portal?action=change-password', { cookie: workerCookie, from: ip(20, 2), body: { current: PASSWORD, next: 'a-new-password-99' } })).status === 200)
  check('the old password stops working', (await call('POST', '/api/portal?action=login', { body: { email: 'worker.test@example.com', password: PASSWORD }, from: ip(20, 4) })).status === 401)
  const relogin = await call('POST', '/api/portal?action=login', { body: { email: 'worker.test@example.com', password: 'a-new-password-99' }, from: ip(20, 4) })
  workerCookie = jar(relogin.cookies)
  check('the new password works', relogin.status === 200)

  // ── Roles and permissions ──────────────────────────────────────────────────
  const perm = (role, permission, allowed) => adminApi('PUT', '/api/admin/portal?section=permissions', { role, permission, allowed })
  check('turning off pay stubs for employees…', (await perm('employee', 'paystubs.view_own', false)).status === 200)
  check('…blocks the pay stubs page right away', (await worker$('paystubs')).status === 403 && (await worker$('stub', `&id=${workerRecord.id}`)).status === 403)
  check('…but nothing else', (await worker$('paperwork')).status === 200)
  check('turning it back on restores it', (await perm('employee', 'paystubs.view_own', true)).status === 200 && (await worker$('paystubs')).status === 200)
  check('a client can’t be given a pay-stub permission', (await perm('client', 'paystubs.view_own', true)).status === 400)
  check('a coming-soon permission can’t be switched on', (await perm('client', 'projects.view_own', true)).status === 400)
  check('admins’ permissions can’t be edited', (await perm('admin', 'profile.edit_own', false)).status === 400)
  const user = (await adminApi('GET', '/api/admin/portal?section=users')).data.users.find(u => u.email === 'worker.test@example.com')
  check('changing a role takes effect immediately', (await adminApi('PUT', `/api/admin/portal?section=users&id=${user.id}`, { role: 'client', employee_id: null })).status === 200 && (await worker$('paystubs')).status === 403 && (await worker$('me')).data.user.role === 'client')
  check('an employee login must stay linked to an employee', (await adminApi('PUT', `/api/admin/portal?section=users&id=${user.id}`, { role: 'employee' })).status === 400)
  check('back to employee, linked again', (await adminApi('PUT', `/api/admin/portal?section=users&id=${user.id}`, { role: 'employee', employee_id: worker.id })).status === 200 && (await worker$('paystubs')).status === 200)

  // ── Turning someone off ────────────────────────────────────────────────────
  await adminApi('PUT', `/api/admin/portal?section=users&id=${user.id}`, { status: 'disabled' })
  check('turned-off account is signed out right away', (await worker$('me')).status === 401)
  check('and can not sign in', (await call('POST', '/api/portal?action=login', { body: { email: 'worker.test@example.com', password: 'a-new-password-99' }, from: ip(20, 5) })).status === 401)
  check('a turned-off account can’t be sent a link', (await adminApi('POST', `/api/admin/portal?section=link&id=${user.id}`)).status === 400)
  await adminApi('PUT', `/api/admin/portal?section=users&id=${user.id}`, { status: 'active' })
  check('turned back on, the same password works', (await call('POST', '/api/portal?action=login', { body: { email: 'worker.test@example.com', password: 'a-new-password-99' }, from: ip(20, 5) })).status === 200)

  // Reset link
  const reset = (await adminApi('POST', `/api/admin/portal?section=link&id=${user.id}`)).data
  check('an active person gets a reset link', reset.kind === 'reset' && /^[\w-]{43}$/.test(reset.token))
  const resetDone = await call('POST', '/api/portal?action=set-password', { body: { token: reset.token, password: 'reset-password-123' }, from: ip(10, 2) })
  check('the reset link sets a new password', resetDone.status === 200 && (await call('POST', '/api/portal?action=login', { body: { email: 'worker.test@example.com', password: 'reset-password-123' }, from: ip(20, 6) })).status === 200)

  // Expired link
  const expired = (await adminApi('POST', `/api/admin/portal?section=link&id=${user.id}`)).data
  await prisma.portalToken.updateMany({ where: { userId: user.id, usedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } })
  check('an expired link is refused', (await call('POST', '/api/portal?action=link-info', { body: { token: expired.token }, from: ip(10, 3) })).status === 410)

  // ── Lock-out and the attempt limit ─────────────────────────────────────────
  for (let i = 0; i < 8; i++) await call('POST', '/api/portal?action=login', { body: { email: 'worker.test@example.com', password: 'wrong-' + i }, from: ip(30, 1) })
  const locked = await call('POST', '/api/portal?action=login', { body: { email: 'worker.test@example.com', password: 'reset-password-123' }, from: ip(30, 2) })
  check('8 wrong tries lock the account, even for the right password', locked.status === 401, JSON.stringify(locked.data))
  await prisma.portalUser.update({ where: { id: user.id }, data: { lockedUntil: null, failedLogins: 0 } })
  check('and it opens again once the lock is cleared', (await call('POST', '/api/portal?action=login', { body: { email: 'worker.test@example.com', password: 'reset-password-123' }, from: ip(30, 3) })).status === 200)
  let limited = 0
  for (let i = 0; i < 13; i++) if ((await call('POST', '/api/portal?action=login', { body: { email: `nobody${i}@example.com`, password: 'x' }, from: ip(40, 1) })).status === 429) limited++
  check('one visitor can only try sign-in 10 times per 15 minutes', limited === 3, `${limited} blocked`)

  // ── A portal admin ─────────────────────────────────────────────────────────
  const adminInvite = (await invite({ name: 'Test Admin', email: 'admin.test@example.com', role: 'admin' })).data
  const adminSet = await call('POST', '/api/portal?action=set-password', { body: { token: adminInvite.token, password: 'admin-test-password-1' }, from: ip(50, 1) })
  const adminCookies = jar(adminSet.cookies)
  check('a portal admin gets a portal session and an admin session', adminSet.data.next === '/admin' && adminCookies.includes('mcs_portal=') && adminCookies.includes('mcs_admin='), JSON.stringify(adminSet.data))
  const asAdmin = (method, path, body) => call(method, path, { cookie: adminCookies, body, from: ip(50, 2) })
  check('and can use the admin area', (await asAdmin('GET', '/api/admin/dashboard')).status === 200 && (await asAdmin('GET', '/api/admin/portal?section=users')).status === 200)
  const adminId = (await adminApi('GET', '/api/admin/portal?section=users')).data.users.find(u => u.email === 'admin.test@example.com').id
  check('a portal admin can’t turn off or demote themselves', (await asAdmin('PUT', `/api/admin/portal?section=users&id=${adminId}`, { status: 'disabled' })).status === 400 && (await asAdmin('PUT', `/api/admin/portal?section=users&id=${adminId}`, { role: 'client' })).status === 400)
  await adminApi('PUT', `/api/admin/portal?section=users&id=${adminId}`, { status: 'disabled' })
  check('turning an admin off ends their admin access immediately', (await asAdmin('GET', '/api/admin/dashboard')).status === 401 && (await asAdmin('GET', '/api/admin/portal?section=users')).status === 401)
  check('the owner’s own admin session is unaffected', (await adminApi('GET', '/api/admin/dashboard')).status === 200)

  // ── Sessions can't be borrowed across areas ────────────────────────────────
  const worker2 = jar((await call('POST', '/api/portal?action=login', { body: { email: 'worker.test@example.com', password: 'reset-password-123' }, from: ip(60, 1) })).cookies)
  check('an employee session can’t open admin pages', (await call('GET', '/api/admin/employees', { cookie: worker2, from: ip(60, 2) })).status === 401 && (await call('GET', '/api/admin/portal?section=users', { cookie: worker2, from: ip(60, 2) })).status === 401)
  check('the owner’s admin session is not a portal login', (await call('GET', '/api/portal?action=paystubs', { cookie: owner, from: ip(60, 3) })).status === 401)
  const est = await fetch(base + '/estimator', { redirect: 'manual', headers: { 'x-forwarded-for': ip(60, 4) } })
  check('the estimator page still needs an admin', est.status === 302)

  // Activity log
  const events = (await adminApi('GET', '/api/admin/portal?section=events')).data.events.map(e => e.event)
  check('the activity log recorded invites, sign-ins, failures, locks and changes', ['invited', 'invite_accepted', 'login', 'login_failed', 'locked', 'password_changed', 'user_updated', 'permission_changed'].every(e => events.includes(e)), events.join())

  // ── Vendors: documents, jobs, invoices ───────────────────────────────────────
  const pdf = label => Buffer.from(`%PDF-1.4\n% ${label}\n1 0 obj\n<<>>\nendobj\n%%EOF\n`)
  const makeVendor = async (label, group) => {
    const email = `vendor.${label}.test@example.com`
    const created = (await invite({ name: `Portal Test Vendor ${label.toUpperCase()}`, email, role: 'vendor' })).data
    const set = await call('POST', '/api/portal?action=set-password', { body: { token: created.token, password: `vendor-${label}-test-password` }, from: ip(group, 1) })
    return { id: created.user.id, cookie: jar(set.cookies), ip: ip(group, 2) }
  }
  const vA = await makeVendor('a', 70)
  const vB = await makeVendor('b', 71)
  const as = (who, method, path, body) => call(method, path, { cookie: who.cookie, body, from: who.ip })
  const upload = async (who, kind, content, { name = 'file.pdf', extra = {} } = {}) => {
    const form = new FormData()
    form.set('kind', kind)
    for (const [key, value] of Object.entries(extra)) form.set(key, value)
    form.set('file', new Blob([content], { type: 'application/pdf' }), name)
    const res = await fetch(base + '/api/portal-upload', { method: 'POST', headers: { ...(who.cookie ? { cookie: who.cookie } : {}), 'x-forwarded-for': who.ip }, body: form })
    return { status: res.status, data: await res.json().catch(() => ({})) }
  }
  const noOne = { cookie: '', ip: ip(72, 1) }
  const employee = { cookie: worker2, ip: ip(72, 2) }

  const vendorMe = (await as(vA, 'GET', '/api/portal?action=me')).data.user
  check('a new vendor starts with jobs, invoices, documents and details', vendorMe?.role === 'vendor' && vendorMe.permissions.length === 4 && [...VENDOR_PERMISSIONS, 'profile.edit_own'].every(k => vendorMe.permissions.includes(k)), JSON.stringify(vendorMe?.permissions))
  check('a vendor can’t see employee pages', (await as(vA, 'GET', '/api/portal?action=paystubs')).status === 403 && (await as(vA, 'GET', '/api/admin/employees')).status === 401)
  check('employees and signed-out visitors can’t open vendor screens',
    (await Promise.all(['jobs', 'invoices', 'vendor-docs'].map(a => call('GET', `/api/portal?action=${a}`, { cookie: worker2, from: ip(72, 3) })))).every(r => r.status === 403) &&
    (await Promise.all(['jobs', 'invoices', 'vendor-docs'].map(a => call('GET', `/api/portal?action=${a}`, { from: ip(72, 4) })))).every(r => r.status === 401))

  // Jobs the office assigns
  const addJob = body => adminApi('POST', '/api/admin/vendors?section=jobs', body)
  check('a job needs a title', (await addJob({ title: ' ', vendor_id: vA.id })).status === 400)
  check('a job can’t be given to an employee login', (await addJob({ title: 'Portal Test Wrong person', vendor_id: user.id })).status === 400)
  const job1 = (await addJob({ title: 'Portal Test Roof', vendor_id: vA.id, po_number: 'PT-1001', amount: 2500, address: '1 Test Way', start_date: '2026-12-30', due_date: '2027-01-15', description: 'Replace shingles' })).data.job
  const job2 = (await addJob({ title: 'Portal Test Plumbing', vendor_id: vB.id, po_number: 'PT-1002' })).data.job
  const job3 = (await addJob({ title: 'Portal Test Unassigned' })).data.job
  check('three jobs created', Boolean(job1?.id && job2?.id && job3?.id))
  check('the same PO number twice is refused', (await addJob({ title: 'Portal Test Duplicate', po_number: 'PT-1001' })).status === 409)
  check('a vendor can’t add jobs', (await as(vA, 'POST', '/api/admin/vendors?section=jobs', { title: 'Portal Test Hack' })).status === 401)
  const jobsA = (await as(vA, 'GET', '/api/portal?action=jobs')).data.jobs
  const jobsB = (await as(vB, 'GET', '/api/portal?action=jobs')).data.jobs
  check('a vendor sees only their own jobs', jobsA.length === 1 && jobsA[0].title === 'Portal Test Roof' && jobsA[0].poNumber === 'PT-1001' && jobsA[0].amount === 2500 && jobsB.length === 1 && jobsB[0].title === 'Portal Test Plumbing', JSON.stringify([jobsA, jobsB]).slice(0, 300))

  // W-9 and insurance
  const w9 = await upload(vA, 'w9', pdf('A W-9'), { name: 'w9.pdf' })
  check('a W-9 uploads', w9.status === 201 && w9.data.file.kind === 'w9' && w9.data.file.name === 'w9.pdf', JSON.stringify(w9.data))
  check('a web page renamed to .pdf is refused', (await upload(vA, 'w9', Buffer.from('<html><script>alert(1)</script></html> padding padding'), { name: 'w9.pdf' })).status === 400)
  check('a file over 10 MB is refused', (await upload(vA, 'other', Buffer.concat([pdf('big'), Buffer.alloc(10 * 1024 * 1024 + 10)]))).status === 400)
  check('an unknown kind of document is refused', (await upload(vA, 'passport', pdf('x'))).status === 400)
  check('insurance needs the date it runs out', (await upload(vA, 'insurance', pdf('no date'))).status === 400)
  check('insurance that already ran out is refused', (await upload(vA, 'insurance', pdf('old'), { extra: { expires_on: '2020-01-01' } })).status === 400)
  check('an absurd expiry date is refused', (await upload(vA, 'insurance', pdf('far'), { extra: { expires_on: '2099-01-01' } })).status === 400)
  const inDays = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)
  const ins1 = await upload(vA, 'insurance', pdf('ins soon'), { name: 'coi.pdf', extra: { expires_on: inDays(20) } })
  check('insurance uploads with its expiry date', ins1.status === 201 && ins1.data.file.expiresOn?.slice(0, 10) === inDays(20), JSON.stringify(ins1.data))
  const docs1 = (await as(vA, 'GET', '/api/portal?action=vendor-docs')).data
  check('a certificate with 20 days left shows as expiring', docs1.compliance.insurance.state === 'expiring' && [19, 20].includes(docs1.compliance.insurance.days) && docs1.compliance.w9.state === 'on_file', JSON.stringify(docs1.compliance))
  const ins2 = await upload(vA, 'insurance', pdf('ins later'), { name: 'coi-renewed.pdf', extra: { expires_on: inDays(200) } })
  check('a renewed certificate makes the status valid', ins2.status === 201 && (await as(vA, 'GET', '/api/portal?action=vendor-docs')).data.compliance.insurance.state === 'valid')
  const docsB = (await as(vB, 'GET', '/api/portal?action=vendor-docs')).data
  check('the other vendor sees none of it', docsB.files.length === 0 && docsB.compliance.w9.state === 'missing' && docsB.compliance.insurance.state === 'missing')
  check('signed-out and employee uploads are refused', (await upload(noOne, 'w9', pdf('x'))).status === 401 && (await upload(employee, 'w9', pdf('x'))).status === 403)

  // Opening files
  const own = await call('GET', `/api/portal?action=vendor-file&id=${w9.data.file.id}`, { cookie: vA.cookie, from: vA.ip, raw: true })
  check('a vendor can open their own file, byte for byte', own.status === 200 && own.data.equals(pdf('A W-9')) && own.headers.get('content-type') === 'application/pdf' && own.headers.get('x-content-type-options') === 'nosniff')
  check('another vendor can’t open it', (await as(vB, 'GET', `/api/portal?action=vendor-file&id=${w9.data.file.id}`)).status === 404)
  check('an employee can’t open it', (await as(employee, 'GET', `/api/portal?action=vendor-file&id=${w9.data.file.id}`)).status === 403)
  const adminOpen = await call('GET', `/api/admin/vendors?section=file&id=${w9.data.file.id}`, { cookie: owner, from: ip(99, 9), raw: true })
  check('the office can open it', adminOpen.status === 200 && adminOpen.data.equals(pdf('A W-9')))
  check('a vendor can’t use the office’s file link', (await as(vA, 'GET', `/api/admin/vendors?section=file&id=${w9.data.file.id}`)).status === 401)

  // Sending an invoice
  const today = new Date().toISOString().slice(0, 10)
  const file1 = await upload(vA, 'invoice', pdf('A invoice 1'), { name: 'invoice-1.pdf' })
  const sendInvoice = (who, body) => as(who, 'POST', '/api/portal?action=invoice-create', body)
  const draft = { jobId: job1.id, invoiceNumber: 'A-001', invoiceDate: today, amount: '1,250.50', description: 'Shingles and labor', fileId: file1.data.file.id }
  check('an invoice with no amount is refused', (await sendInvoice(vA, { ...draft, amount: '0' })).status === 400)
  check('an invoice for someone else’s job is refused', (await sendInvoice(vA, { ...draft, jobId: job2.id })).status === 400)
  check('an invoice for an unassigned job is refused', (await sendInvoice(vA, { ...draft, jobId: job3.id })).status === 400)
  check('an invoice can’t use another vendor’s file', (await sendInvoice(vB, { ...draft, jobId: job2.id })).status === 400)
  const inv1 = await sendInvoice(vA, draft)
  check('a good invoice is accepted', inv1.status === 201 && Boolean(inv1.data.invoice?.id), JSON.stringify(inv1.data))
  check('the same attachment can’t be used twice', (await sendInvoice(vA, { ...draft, invoiceNumber: 'A-002' })).status === 400)
  const listA = (await as(vA, 'GET', '/api/portal?action=invoices')).data
  check('the vendor sees it waiting for review', listA.invoices.length === 1 && listA.invoices[0].status === 'submitted' && listA.invoices[0].amount === 1250.5 && listA.invoices[0].jobTitle === 'Portal Test Roof' && listA.jobs.length === 1, JSON.stringify(listA).slice(0, 300))
  check('the other vendor sees nothing of it', (await as(vB, 'GET', '/api/portal?action=invoices')).data.invoices.length === 0)
  check('the job shows what has been invoiced', (await as(vA, 'GET', '/api/portal?action=jobs')).data.jobs[0].invoiced === 1250.5)
  check('another vendor can’t withdraw it', (await as(vB, 'POST', `/api/portal?action=invoice-withdraw&id=${inv1.data.invoice.id}`)).status === 404)
  const withdrawn = await as(vA, 'POST', `/api/portal?action=invoice-withdraw&id=${inv1.data.invoice.id}`)
  check('a vendor can withdraw an invoice nobody has looked at, and its file goes with it', withdrawn.status === 200 && (await as(vA, 'GET', '/api/portal?action=invoices')).data.invoices.length === 0 && (await as(vA, 'GET', `/api/portal?action=vendor-file&id=${file1.data.file.id}`)).status === 404)

  // The office reviews an invoice
  const file2 = await upload(vA, 'invoice', pdf('A invoice 2'), { name: 'invoice-2.pdf' })
  const inv2 = (await sendInvoice(vA, { ...draft, invoiceNumber: 'A-002', fileId: file2.data.file.id })).data.invoice
  const queue = (await adminApi('GET', '/api/admin/vendors?section=invoices&status=review')).data.invoices
  check('the office sees it in the review queue', queue.some(i => i.id === inv2.id && i.vendorName === 'Portal Test Vendor A' && i.amount === 1250.5 && i.fileName === 'invoice-2.pdf' && i.jobAmount === 2500 && i.jobInvoiced === 1250.5))
  check('the sidebar count includes it', (await adminApi('GET', '/api/admin/vendors?section=summary')).data.toReview >= 1)
  const decide = (action, extra = {}) => adminApi('PUT', `/api/admin/vendors?section=invoices&id=${inv2.id}`, { action, ...extra })
  const seen = async () => (await as(vA, 'GET', '/api/portal?action=invoices')).data.invoices.find(i => i.id === inv2.id)
  check('an unknown action is refused', (await decide('explode')).status === 400)
  check('turning an invoice down needs a reason', (await decide('reject')).status === 400)
  check('a vendor can’t review invoices', (await as(vA, 'PUT', `/api/admin/vendors?section=invoices&id=${inv2.id}`, { action: 'approve' })).status === 401)
  check('turning it down shows the vendor the reason', (await decide('reject', { note: 'Please add the PO number' })).status === 200 && (await seen()).status === 'rejected' && (await seen()).adminNote === 'Please add the PO number')
  check('a decided invoice can’t be withdrawn', (await as(vA, 'POST', `/api/portal?action=invoice-withdraw&id=${inv2.id}`)).status === 400)
  check('a turned-down invoice can’t be marked paid', (await decide('paid', { paid_on: today })).status === 400)
  check('approving it clears the old note', (await decide('approve')).status === 200 && (await seen()).status === 'approved' && (await seen()).adminNote === null)
  check('paid needs a real date', (await decide('paid', { paid_on: 'soon' })).status === 400)
  check('paid needs a known way of paying', (await decide('paid', { paid_on: today, paid_method: 'bitcoin' })).status === 400)
  check('marking it paid shows the vendor when and how', (await decide('paid', { paid_on: today, paid_method: 'check', paid_reference: '4821' })).status === 200 && (await seen()).status === 'paid' && (await seen()).paidReference === '4821' && (await seen()).paidMethod === 'check')
  check('the job shows what was paid', (await as(vA, 'GET', '/api/portal?action=jobs')).data.jobs[0].paid === 1250.5)
  check('a paid invoice can’t be deleted', (await adminApi('DELETE', `/api/admin/vendors?section=invoices&id=${inv2.id}`)).status === 400)
  const overview = (await adminApi('GET', '/api/admin/vendors?section=vendors')).data.vendors
  const ovA = overview.find(v => v.id === vA.id), ovB = overview.find(v => v.id === vB.id)
  check('the office overview adds it all up', ovA?.paidThisYear === 1250.5 && ovA.openJobs === 1 && ovA.compliance.w9.state === 'on_file' && ovA.compliance.insurance.state === 'valid' && ovB?.compliance.w9.state === 'missing' && ovB.compliance.insurance.state === 'missing', JSON.stringify([ovA, ovB]).slice(0, 400))
  check('sending it back to review clears the payment', (await decide('reopen')).status === 200 && (await seen()).status === 'submitted' && (await seen()).paidOn === null)
  check('the office can delete an invoice that isn’t paid, with its file', (await adminApi('DELETE', `/api/admin/vendors?section=invoices&id=${inv2.id}`)).status === 200 && (await as(vA, 'GET', `/api/portal?action=vendor-file&id=${file2.data.file.id}`)).status === 404)

  // Permissions switch things off at once
  check('turning off “send invoices” blocks that screen right away', (await perm('vendor', 'invoices.submit', false)).status === 200 && (await as(vA, 'GET', '/api/portal?action=invoices')).status === 403 && (await sendInvoice(vA, draft)).status === 403)
  check('…but not their documents', (await as(vA, 'GET', '/api/portal?action=vendor-docs')).status === 200)
  await perm('vendor', 'invoices.submit', true)
  check('turning off documents blocks uploads and the list', (await perm('vendor', 'vendor_docs.manage_own', false)).status === 200 && (await upload(vA, 'w9', pdf('late'))).status === 403 && (await as(vA, 'GET', '/api/portal?action=vendor-docs')).status === 403)
  await perm('vendor', 'vendor_docs.manage_own', true)
  check('turning off jobs hides them and the job choice on invoices', (await perm('vendor', 'jobs.view_own', false)).status === 200 && (await as(vA, 'GET', '/api/portal?action=jobs')).status === 403 && (await as(vA, 'GET', '/api/portal?action=invoices')).data.jobs.length === 0 && (await sendInvoice(vA, { ...draft, fileId: null })).status === 400)
  await perm('vendor', 'jobs.view_own', true)
  check('a vendor’s permissions can’t be given to other roles', (await perm('client', 'jobs.view_own', true)).status === 400 && (await perm('employee', 'invoices.submit', true)).status === 400)

  // Records are kept
  const inv3 = (await sendInvoice(vA, { ...draft, invoiceNumber: 'A-003', fileId: null })).data.invoice
  check('a job with invoices on it can’t be deleted', (await adminApi('DELETE', `/api/admin/vendors?section=jobs&id=${job1.id}`)).status === 409)
  check('a vendor with files or invoices can’t be deleted, only turned off', (await adminApi('DELETE', `/api/admin/portal?section=users&id=${vA.id}`)).status === 409)
  await adminApi('DELETE', `/api/admin/vendors?section=invoices&id=${inv3.id}`)
  check('a job with no invoices can be deleted', (await adminApi('DELETE', `/api/admin/vendors?section=jobs&id=${job3.id}`)).status === 200)
  const edited = await adminApi('PUT', `/api/admin/vendors?section=jobs&id=${job1.id}`, { title: 'Portal Test Roof', vendor_id: vA.id, po_number: 'PT-1001', status: 'completed' })
  check('the office can mark a job completed, and the vendor sees it', edited.status === 200 && (await as(vA, 'GET', '/api/portal?action=jobs')).data.jobs[0].status === 'completed')

  // The office manages a vendor's files
  const adminDocs = (await adminApi('GET', `/api/admin/vendors?section=docs&vendor_id=${vA.id}`)).data.files
  check('the office sees all of a vendor’s files', adminDocs.length === 3 && adminDocs.map(f => f.kind).sort().join() === 'insurance,insurance,w9', JSON.stringify(adminDocs))
  check('the office can delete a file', (await adminApi('DELETE', `/api/admin/vendors?section=docs&id=${ins1.data.file.id}`)).status === 200 && (await as(vA, 'GET', '/api/portal?action=vendor-docs')).data.files.length === 2)

  // Limits and the log
  let blocked = 0
  for (let i = 0; i < 43; i++) if ((await upload({ cookie: '', ip: ip(79, 1) }, 'w9', pdf('x'))).status === 429) blocked++
  check('one visitor can upload 40 times per 15 minutes', blocked === 3, `${blocked} blocked`)
  const vendorEvents = (await adminApi('GET', `/api/admin/portal?section=events&user_id=${vA.id}`)).data.events.map(e => e.event)
  check('the activity log recorded the vendor’s uploads and invoices and the office’s decisions', ['vendor_doc_uploaded', 'invoice_submitted', 'invoice_withdrawn', 'invoice_rejected', 'invoice_approved', 'invoice_paid', 'invoice_reopened', 'invoice_deleted', 'job_created', 'job_updated'].every(e => vendorEvents.includes(e)), vendorEvents.join())

  // ── Clients: a doorway to the billing portal (Odoo) ──────────────────────────
  const clientInvite = (await invite({ name: 'Portal Test Client', email: 'client.test@example.com', role: 'client' })).data
  const clientSet = await call('POST', '/api/portal?action=set-password', { body: { token: clientInvite.token, password: 'client-test-password-1' }, from: ip(75, 1) })
  const client = { cookie: jar(clientSet.cookies), ip: ip(75, 2) }
  const clientMe = (await as(client, 'GET', '/api/portal?action=me')).data.user
  check('a new client starts with the billing link and their details', clientMe?.role === 'client' && clientMe.permissions.includes('invoices.view_own') && clientMe.permissions.includes('profile.edit_own') && clientMe.permissions.length === 2, JSON.stringify(clientMe?.permissions))
  check('the client is given the billing portal address, over https', /^https:\/\/.+\/my$/.test(clientMe?.clientPortalUrl ?? ''), String(clientMe?.clientPortalUrl))
  check('a client can’t open employee or vendor screens',
    (await Promise.all(['paystubs', 'jobs', 'invoices', 'vendor-docs'].map(a => as(client, 'GET', `/api/portal?action=${a}`)))).every(r => r.status === 403))
  const billing = await fetch(base + '/billing', { redirect: 'manual', headers: { 'x-forwarded-for': ip(75, 3) } })
  check('missouriconstructionservice.com/billing forwards to the billing portal', billing.status === 302 && billing.headers.get('location') === clientMe?.clientPortalUrl, `${billing.status} ${billing.headers.get('location')}`)
  check('turning the billing link off removes the address at once', (await perm('client', 'invoices.view_own', false)).status === 200 && (await as(client, 'GET', '/api/portal?action=me')).data.user.clientPortalUrl === null)
  await perm('client', 'invoices.view_own', true)
  check('the billing link permission is for clients only', (await perm('vendor', 'invoices.view_own', true)).status === 400 && (await perm('employee', 'invoices.view_own', true)).status === 400)
} catch (err) {
  failed++
  console.log('FAIL the test stopped early:', err.message)
} finally {
  await cleanUp()
  const remaining = await prisma.employee.count({ where: { firstName: 'Portal', lastName: { startsWith: 'Test ' } } })
  const people = await prisma.portalUser.count({ where: { email: { in: TEST_EMAILS } } })
  const jobs = await prisma.vendorJob.count({ where: { title: { startsWith: 'Portal Test ' } } }).catch(() => 0)
  check('everything the test made was removed', remaining + people + jobs === 0, `${remaining} test employees, ${people} test logins, ${jobs} test jobs left`)
  console.log(`\n${n} checks, ${failed ? failed + ' FAILED' : 'all passed'}`)
  await prisma.$disconnect()
  process.exit(failed ? 1 : 0)
}
