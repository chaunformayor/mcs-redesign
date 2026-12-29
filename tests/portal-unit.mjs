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

console.log(failed ? `\n${failed} FAILED` : '\nall passed')
process.exit(failed ? 1 : 0)
