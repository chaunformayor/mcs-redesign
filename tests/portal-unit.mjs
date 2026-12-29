// Offline checks for the portal's pure code (passwords, the permission list, the pay stub page). No database needed.
// Run from the repo folder:  node tests/portal-unit.mjs
import { pathToFileURL } from 'node:url'

const root = new URL('..', import.meta.url).href.replace(/\/$/, '')
const { passwordProblem, hashPassword, checkPassword, PERMISSIONS, ROLES } = await import(`${root}/lib/portal.js`)
const { renderPayStub } = await import(`${root}/lib/paystub.js`)

let failed = 0
const check = (label, ok, extra = '') => { console.log(ok ? 'ok  ' : 'FAIL', label, ok ? '' : extra); if (!ok) failed++ }

// Password rules
check('short password refused', passwordProblem('short') !== null)
check('9 characters refused', passwordProblem('123456789') !== null)
check('10 characters accepted', passwordProblem('a1b2c3d4e5') === null)
check('email as password refused', passwordProblem('Dave@Example.com', 'dave@example.com') !== null)
check('repeated character refused', passwordProblem('aaaaaaaaaaaa') !== null)
check('very long refused', passwordProblem('x'.repeat(201) + 'a') !== null)

// Hashing
const hash = await hashPassword('correct horse battery')
check('right password accepted', await checkPassword('correct horse battery', hash))
check('wrong password refused', !(await checkPassword('wrong horse battery', hash)))
check('no stored hash refused', !(await checkPassword('anything at all', null)))
check('garbage hash refused', !(await checkPassword('anything at all', 'nonsense')))
check('hash is salted', hash !== (await hashPassword('correct horse battery')))
const t = performance.now(); await checkPassword('x', null); const missing = performance.now() - t
const t2 = performance.now(); await checkPassword('x', hash); const real = performance.now() - t2
check('unknown email takes about as long as a real check', missing > real * 0.4, `${missing.toFixed(0)}ms vs ${real.toFixed(0)}ms`)

// Catalog
check('four roles', ROLES.join() === 'admin,employee,client,vendor')
check('every permission names real roles', PERMISSIONS.every(p => p.roles.every(r => ROLES.includes(r) && r !== 'admin')))

// Pay stub: a sample two-week check, with a hostile name and address to prove escaping
const employee = { firstName: 'Sam', lastName: 'Sample', address: '1 Main St, St. Louis, MO 63101', employmentType: 'w2', payType: 'hourly', payRate: '17' }
const record = { id: 1, periodStart: new Date('2026-11-23'), periodEnd: new Date('2026-12-06'), paymentDate: new Date('2026-12-10'),
  hoursRegular: '72', hoursOvertime: '16', grossPay: '1632', deductionSs: '101.18', deductionMedicare: '23.66', deductionFederal: '111.99',
  deductionState: '41', deductionOther: '0', netPay: '1354.17', paymentMethod: 'check', checkNumber: '2026158996', notes: null }
const html = renderPayStub({ employee, record, records: [record] })
for (const s of ['Nov 23, 2026 – Dec 6, 2026', 'Dec 10, 2026', 'Method: Check No. 2026158996', '72 hrs @ $17.00 / hr', '16 hrs @ $25.50/hr', '$1,224.00', '$408.00',
  '$1,632.00', '$101.18', '$23.66', '$111.99', '$41.00', '$277.83', '$1,354.17', 'YTD 2026', 'YTD Net Pay (2026): $1,354.17', 'Sam Sample', 'W-2 Employee']) {
  check(`stub shows ${s}`, html.includes(s))
}
check('stub has no percentages beside deductions', !/\((6\.2|1\.45|4\.7)%\)/.test(html))
const hostile = renderPayStub({ employee: { ...employee, firstName: '<script>alert(1)</script>', address: '"><img src=x onerror=alert(1)>' }, record: { ...record, notes: '<b>x</b>', deductionOtherLabel: '<i>y</i>', deductionOther: '5' }, records: [record] })
check('stub escapes names, addresses and labels', !hostile.includes('<script>alert') && !hostile.includes('<img src=x') && !hostile.includes('<b>x</b>') && !hostile.includes('<i>y</i>'))

// ── Vendors: uploads, W-9 and insurance status, invoices, jobs ──
const { sniffMime, safeFileName, parseDay, insuranceStatus, complianceFor, checkInvoice, checkJob } = await import(`${root}/lib/vendors.js`)
const bytes = (...b) => Buffer.from([...b, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
check('PDF recognised', sniffMime(Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj')) === 'application/pdf')
check('JPEG recognised', sniffMime(bytes(0xff, 0xd8, 0xff, 0xe0)) === 'image/jpeg')
check('PNG recognised', sniffMime(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) === 'image/png')
check('WebP recognised', sniffMime(Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('WEBP'), Buffer.alloc(8)])) === 'image/webp')
check('HTML refused', sniffMime(Buffer.from('<html><script>alert(1)</script></html>')) === null)
check('SVG refused', sniffMime(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>')) === null)
check('script refused', sniffMime(Buffer.from('#!/bin/sh\necho hello world, padding padding')) === null)
check('empty and tiny files refused', sniffMime(Buffer.alloc(0)) === null && sniffMime(Buffer.from('%PDF-')) === null)
check('file name cleaned of slashes, quotes and line breaks', !/[\\/"\r\n]/.test(safeFileName('../../etc/pa"ss\r\nwd.pdf')) && safeFileName('') === 'document')

check('real date parsed as midnight UTC', parseDay('2026-12-29')?.toISOString() === '2026-12-29T00:00:00.000Z')
check('February 30 refused', parseDay('2026-02-30') === null)
check('other date formats refused', parseDay('12/29/2026') === null && parseDay('') === null && parseDay(undefined) === null)

const now = new Date('2026-12-29T15:00:00Z')
const at = n => new Date(Date.UTC(2026, 11, 29 + n))
check('insurance 31 days out is valid', insuranceStatus(at(31), now).state === 'valid')
check('insurance 30 days out is expiring', insuranceStatus(at(30), now).state === 'expiring' && insuranceStatus(at(30), now).days === 30)
check('insurance that runs out today is expiring, not expired', insuranceStatus(at(0), now).state === 'expiring' && insuranceStatus(at(0), now).days === 0)
check('insurance that ran out yesterday is expired', insuranceStatus(at(-1), now).state === 'expired')
check('no date means missing', insuranceStatus(null, now).state === 'missing')
const files = [
  { kind: 'w9', createdAt: new Date('2026-01-02'), expiresOn: null },
  { kind: 'insurance', createdAt: new Date('2025-01-01'), expiresOn: at(-10) },
  { kind: 'insurance', createdAt: new Date('2026-06-01'), expiresOn: at(200) },
  { kind: 'other', createdAt: new Date('2026-02-02'), expiresOn: null },
]
check('the newest insurance counts, not an old expired one', complianceFor(files, now).insurance.state === 'valid' && complianceFor(files, now).w9.state === 'on_file')
check('nothing uploaded means both missing', complianceFor([], now).w9.state === 'missing' && complianceFor([], now).insurance.state === 'missing')
check('only an old certificate means expired', complianceFor([files[1]], now).insurance.state === 'expired')
check('an "other" file is not a W-9', complianceFor([files[3]], now).w9.state === 'missing')

const good = { amount: '$1,250.50', invoiceDate: '2026-12-20', invoiceNumber: ' INV-7 ', description: 'Framing', jobId: '3', fileId: '' }
const accepted = checkInvoice(good, now).value
check('invoice accepted and tidied', accepted && accepted.amount === 1250.5 && accepted.invoiceNumber === 'INV-7' && accepted.jobId === 3 && accepted.fileId === null && accepted.invoiceDate.toISOString() === '2026-12-20T00:00:00.000Z')
check('zero, negative, empty and text amounts refused', [0, -5, '', 'abc', null].every(a => checkInvoice({ ...good, amount: a }, now).error))
check('an amount over a million refused', Boolean(checkInvoice({ ...good, amount: '1000000.01' }, now).error))
check('amount rounded to cents', checkInvoice({ ...good, amount: '19.999' }, now).value.amount === 20)
check('invoice dated a week ahead accepted, a month ahead refused', !checkInvoice({ ...good, invoiceDate: '2027-01-05' }, now).error && Boolean(checkInvoice({ ...good, invoiceDate: '2027-02-01' }, now).error))
check('invoice dated three years ago refused', Boolean(checkInvoice({ ...good, invoiceDate: '2023-12-01' }, now).error))
check('invoice with a nonsense date refused', Boolean(checkInvoice({ ...good, invoiceDate: 'tomorrow' }, now).error))
check('long description trimmed to 2000', checkInvoice({ ...good, description: 'x'.repeat(5000) }, now).value.description.length === 2000)
check('job and file ids must be positive whole numbers', checkInvoice({ ...good, jobId: '-4', fileId: '1.5' }, now).value.jobId === null && checkInvoice({ ...good, jobId: '-4', fileId: '1.5' }, now).value.fileId === null)

check('a job needs a title', Boolean(checkJob({ title: '   ' }).error))
const job = checkJob({ title: 'Roof', vendor_id: '4', po_number: ' PO-9 ', amount: '2,500', start_date: '2026-12-30', due_date: '2027-01-05', status: 'in_progress' }).value
check('job parsed', job.vendorId === 4 && job.poNumber === 'PO-9' && job.amount === 2500 && job.status === 'in_progress' && job.dueDate.toISOString() === '2027-01-05T00:00:00.000Z')
check('due date before start date refused', Boolean(checkJob({ title: 'x', start_date: '2027-01-05', due_date: '2026-12-30' }).error))
check('unknown job status refused', Boolean(checkJob({ title: 'x', status: 'done' }).error))
check('negative job amount refused', Boolean(checkJob({ title: 'x', amount: '-1' }).error))
check('empty optional job fields become null', (({ vendorId, poNumber, address, description, startDate, dueDate, amount }) => [vendorId, poNumber, address, description, startDate, dueDate, amount].every(v => v === null))(checkJob({ title: 'x' }).value))

const live = ['jobs.view_own', 'invoices.submit', 'vendor_docs.manage_own']
check('the three vendor permissions are live and vendor-only', live.every(k => { const p = PERMISSIONS.find(x => x.key === k); return p && !p.soon && p.roles.join() === 'vendor' }))
check('client projects are still "soon", client quotes and invoices are live', PERMISSIONS.find(p => p.key === 'projects.view_own')?.soon === true
  && PERMISSIONS.find(p => p.key === 'invoices.view_own')?.soon !== true && PERMISSIONS.find(p => p.key === 'invoices.view_own')?.roles.join() === 'client')
const { publicUser, CLIENT_PORTAL_URL } = await import(`${root}/lib/portal.js`)
const asClient = permissions => publicUser({ name: 'C', email: 'c@example.com', phone: null, role: 'client', employeeId: null, permissions: new Set(permissions) })
check('a client with the invoices permission gets the billing portal address (https)', asClient(['invoices.view_own']).clientPortalUrl === CLIENT_PORTAL_URL && /^https:\/\/.+\/my$/.test(CLIENT_PORTAL_URL))
check('a client without it gets no address', asClient(['profile.edit_own']).clientPortalUrl === null)

console.log(failed ? `\n${failed} FAILED` : '\nall passed')
process.exit(failed ? 1 : 0)
