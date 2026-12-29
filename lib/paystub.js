// The pay stub page, built on the server so an employee can open their own from the portal.
// It mirrors the stub the admin prints from admin.html (printPayStub): change both together.
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const fmtDate = d => (d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '—')
const fmtMoney = n => '$' + Number(n || 0).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
const num = v => Number(v || 0)
const METHODS = { check: 'Check', direct_deposit: 'Direct Deposit', cash: 'Cash', zelle: 'Zelle' }

// employee: the employees row; record: the payroll_records row to show; records: all of that
// employee's payroll rows (for the year-to-date columns).
export function renderPayStub({ employee: emp, record: r, records }) {
  const is1099 = emp.employmentType === '1099'
  const hourly = emp.payType === 'hourly'
  const period = r.periodStart ? fmtDate(r.periodStart) + (r.periodEnd ? ' – ' + fmtDate(r.periodEnd) : '') : '—'
  const method = METHODS[r.paymentMethod] || r.paymentMethod
  const empName = esc(`${emp.firstName || ''} ${emp.lastName || ''}`)
  const empAddr = esc(emp.address || '')
  const payRate = hourly ? '$' + num(emp.payRate).toFixed(2) + ' / hr' : '$' + num(emp.payRate).toLocaleString('en-US') + ' / yr (salary)'

  // Year to date: every payment in the same calendar year up to and including this one.
  const paid = new Date(r.paymentDate)
  const year = paid.getUTCFullYear()
  const inYear = records.filter(x => new Date(x.paymentDate).getUTCFullYear() === year && new Date(x.paymentDate) <= paid)
  const sum = key => inYear.reduce((total, x) => total + num(x[key]), 0)
  const ytd = {
    gross: sum('grossPay'), ss: sum('deductionSs'), medicare: sum('deductionMedicare'), federal: sum('deductionFederal'),
    state: sum('deductionState'), other: sum('deductionOther'), net: sum('netPay'), hoursReg: sum('hoursRegular'), hoursOt: sum('hoursOvertime'),
  }
  const ytdDeductions = ytd.ss + ytd.medicare + ytd.federal + ytd.state + ytd.other

  let earningsRows = ''
  if (!is1099 && hourly) {
    const reg = num(r.hoursRegular), ot = num(r.hoursOvertime), rate = num(emp.payRate)
    if (reg > 0) earningsRows += `<tr><td>Regular Pay</td><td>${reg} hrs @ ${payRate}</td><td>${fmtMoney(reg * rate)}</td><td style="color:#6b7280">${fmtMoney(ytd.hoursReg * rate)}</td></tr>`
    if (ot > 0) earningsRows += `<tr><td>Overtime Pay (1.5x)</td><td>${ot} hrs @ $${(rate * 1.5).toFixed(2)}/hr</td><td>${fmtMoney(ot * rate * 1.5)}</td><td style="color:#6b7280">${fmtMoney(ytd.hoursOt * rate * 1.5)}</td></tr>`
  }
  if (!earningsRows) earningsRows = `<tr><td colspan="2">Gross Pay</td><td>${fmtMoney(r.grossPay)}</td><td style="color:#6b7280">${fmtMoney(ytd.gross)}</td></tr>`

  const deductions = [
    ['Social Security', r.deductionSs, ytd.ss],
    ['Medicare', r.deductionMedicare, ytd.medicare],
    ['Federal Income Tax', r.deductionFederal, ytd.federal],
    ['Missouri State Tax', r.deductionState, ytd.state],
    [esc(r.deductionOtherLabel || 'Other'), r.deductionOther, ytd.other],
  ].filter(([, current]) => num(current) > 0)
  const totalDeductions = deductions.reduce((total, [, current]) => total + num(current), 0)

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="robots" content="noindex"/>
<title>Pay Stub — ${empName} — ${fmtDate(r.paymentDate)}</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0}
  body{font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;font-size:12px;color:#111;background:#fff;padding:32px}
  .stub{max-width:680px;margin:0 auto;border:1px solid #ccc;border-radius:4px;overflow:hidden}
  .header{background:#0D1B2A;color:#fff;padding:20px 24px;display:flex;justify-content:space-between;align-items:flex-start}
  .co-name{font-size:18px;font-weight:700;letter-spacing:.5px}
  .co-sub{font-size:11px;color:#F7901E;margin-top:2px}
  .co-info{font-size:11px;color:#9ca3af;margin-top:6px;line-height:1.6}
  .stub-title{font-size:13px;font-weight:700;text-align:right}
  .stub-date{font-size:12px;color:#9ca3af;text-align:right;margin-top:4px}
  .section{padding:16px 24px;border-bottom:1px solid #e5e7eb}
  .section:last-child{border-bottom:none}
  .section-title{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#6b7280;margin-bottom:10px}
  .info-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px 24px}
  .info-row{display:flex;flex-direction:column;gap:1px}
  .info-label{font-size:10px;color:#6b7280}
  .info-val{font-size:13px;font-weight:600}
  table{width:100%;border-collapse:collapse}
  th{text-align:left;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:#6b7280;padding:4px 0;border-bottom:1px solid #e5e7eb}
  td{padding:5px 0;font-size:12px;border-bottom:1px solid #f3f4f6}
  td:last-child{text-align:right;font-weight:600}
  .totals-row td{font-weight:700;border-top:2px solid #0D1B2A;border-bottom:none;padding-top:8px}
  .net-section{background:#f9fafb;padding:16px 24px;display:flex;justify-content:space-between;align-items:center}
  .net-label{font-size:14px;font-weight:700;text-transform:uppercase;letter-spacing:.5px}
  .net-amount{font-size:24px;font-weight:700;color:#0D1B2A}
  .footer{padding:12px 24px;font-size:10px;color:#9ca3af;text-align:center;background:#f9fafb;border-top:1px solid #e5e7eb}
  @media print{
    body{padding:0}
    .stub{border:none;border-radius:0;max-width:100%}
    .no-print{display:none}
  }
</style>
</head>
<body>
<div class="no-print" style="text-align:center;margin-bottom:16px">
  <button onclick="window.print()" style="background:#0D1B2A;color:#fff;border:none;padding:10px 24px;border-radius:6px;font-size:13px;font-weight:600;cursor:pointer">🖨️ Print Pay Stub</button>
</div>
<div class="stub">
  <div class="header">
    <div>
      <div class="co-name">Missouri Construction Service</div>
      <div class="co-sub">EMPLOYER PAY STATEMENT</div>
      <div class="co-info">St. Louis, MO<br>missouriconstructionservice@gmail.com</div>
    </div>
    <div>
      <div class="stub-title">PAY STUB</div>
      <div class="stub-date">Payment Date: ${fmtDate(r.paymentDate)}</div>
      <div class="stub-date">Method: ${esc(method)}${r.checkNumber ? ' No. ' + esc(r.checkNumber) : ''}</div>
    </div>
  </div>

  <div class="section">
    <div class="section-title">Employee Information</div>
    <div class="info-grid">
      <div class="info-row"><span class="info-label">Name</span><span class="info-val">${empName}</span></div>
      ${empAddr ? `<div class="info-row"><span class="info-label">Address</span><span class="info-val">${empAddr}</span></div>` : ''}
      <div class="info-row"><span class="info-label">Type</span><span class="info-val">${is1099 ? '1099 Contractor' : 'W-2 Employee'}</span></div>
      ${!is1099 ? `<div class="info-row"><span class="info-label">Pay Rate</span><span class="info-val">${payRate}</span></div>` : ''}
    </div>
  </div>

  <div class="section">
    <div class="section-title">Pay Period</div>
    <div class="info-grid">
      <div class="info-row"><span class="info-label">Period</span><span class="info-val">${period}</span></div>
      <div class="info-row"><span class="info-label">Payment Date</span><span class="info-val">${fmtDate(r.paymentDate)}</span></div>
      ${!is1099 && num(r.hoursRegular) > 0 ? `<div class="info-row"><span class="info-label">Regular Hours</span><span class="info-val">${num(r.hoursRegular)}</span></div>` : ''}
      ${!is1099 && num(r.hoursOvertime) > 0 ? `<div class="info-row"><span class="info-label">Overtime Hours</span><span class="info-val">${num(r.hoursOvertime)}</span></div>` : ''}
    </div>
  </div>

  <div class="section">
    <div class="section-title">Earnings</div>
    <table>
      <thead><tr><th>Description</th><th>Details</th><th style="text-align:right">Current</th><th style="text-align:right">YTD ${year}</th></tr></thead>
      <tbody>${earningsRows}
      <tr class="totals-row"><td colspan="2">Gross Pay</td><td>${fmtMoney(r.grossPay)}</td><td>${fmtMoney(ytd.gross)}</td></tr>
      </tbody>
    </table>
  </div>

  ${!is1099 && deductions.length ? `
  <div class="section">
    <div class="section-title">Deductions</div>
    <table>
      <thead><tr><th>Description</th><th style="text-align:right">Current</th><th style="text-align:right">YTD ${year}</th></tr></thead>
      <tbody>
      ${deductions.map(([label, current, yearToDate]) =>
        `<tr><td>${label}</td><td>${fmtMoney(current)}</td><td style="color:#6b7280">${fmtMoney(yearToDate)}</td></tr>`).join('')}
      <tr class="totals-row"><td>Total Deductions</td><td>${fmtMoney(totalDeductions)}</td><td>${fmtMoney(ytdDeductions)}</td></tr>
      </tbody>
    </table>
  </div>` : ''}

  <div class="net-section">
    <div>
      <div class="net-label">Net Pay${is1099 ? ' (1099 — no tax withheld)' : ''}</div>
      <div style="font-size:11px;color:#6b7280;margin-top:4px">YTD Net Pay (${year}): ${fmtMoney(ytd.net)}</div>
    </div>
    <div class="net-amount">${fmtMoney(r.netPay)}</div>
  </div>

  ${r.notes ? `<div class="section"><div class="section-title">Notes</div><div style="font-size:12px;color:#374151">${esc(r.notes)}</div></div>` : ''}

  <div class="footer">This pay stub is for record-keeping purposes. Missouri Construction Service &middot; St. Louis, MO</div>
</div>
</body></html>`
}
