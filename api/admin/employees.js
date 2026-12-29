import { prisma } from '../../lib/db.js'
import { requireAdmin } from '../../lib/auth.js'
import { piiReady, hashToken, newToken, decrypt, decryptText } from '../../lib/pii.js'

const INVITE_DAYS = 14
const NOT_SET_UP = 'Online paperwork isn’t set up yet (the database tables or encryption key are missing).'
const tableMissing = err => err.code === 'P2021'

export default async function handler(req, res) {
  if (!(await requireAdmin(req, res))) return

  const { id, section, employee_id } = req.query

  // ── Online paperwork: invite links and signed tax forms ─────────────────────
  if (section === 'onboarding' && req.method === 'GET') {
    try {
      const [invites, forms] = await Promise.all([
        prisma.onboardingInvite.findMany({
          select: { employeeId: true, expiresAt: true, completedAt: true },
          orderBy: { id: 'asc' },
        }),
        prisma.taxForm.findMany({ select: { employeeId: true }, distinct: ['employeeId'] }),
      ])
      return res.json({ invites, withForms: forms.map(f => f.employeeId) })
    } catch (err) {
      if (tableMissing(err)) return res.json({ invites: [], withForms: [] })
      throw err
    }
  }

  if (section === 'invite' && req.method === 'POST') {
    if (!piiReady()) return res.status(503).json({ error: NOT_SET_UP })
    const body = req.body || {}

    let employee = null
    if (body.employee_id) {
      employee = await prisma.employee.findUnique({ where: { id: parseInt(body.employee_id) } })
      if (!employee) return res.status(404).json({ error: 'Employee not found' })
    } else if (!body.first_name || !body.last_name) {
      return res.status(400).json({ error: 'First and last name are required' })
    }
    const email = String((employee ? employee.email : body.email) || '').trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'A valid email address is required to send the link.' })
    }

    try {
      await prisma.onboardingInvite.count() // fail before creating anyone if the table is missing
    } catch (err) {
      if (tableMissing(err)) return res.status(503).json({ error: NOT_SET_UP })
      throw err
    }

    employee ??= await prisma.employee.create({
      data: {
        firstName:      body.first_name,
        lastName:       body.last_name,
        email,
        position:       body.position || null,
        employmentType: body.employment_type === '1099' ? '1099' : 'w2',
        payType:        body.pay_type || 'hourly',
        payRate:        parseFloat(body.pay_rate) || 0,
        hireDate:       body.hire_date ? new Date(body.hire_date) : null,
      },
    })

    const token = newToken()
    const expiresAt = new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000)
    await prisma.$transaction([
      prisma.onboardingInvite.deleteMany({ where: { employeeId: employee.id, completedAt: null } }),
      prisma.onboardingInvite.create({ data: { employeeId: employee.id, tokenHash: hashToken(token), expiresAt } }),
    ])
    return res.status(201).json({ token, expiresAt, employee })
  }

  if (section === 'forms' && req.method === 'GET') {
    if (!employee_id) return res.status(400).json({ error: 'employee_id required' })
    const forms = await prisma.taxForm.findMany({
      where: { employeeId: parseInt(employee_id) },
      orderBy: [{ signedAt: 'desc' }, { id: 'asc' }],
      select: { id: true, formType: true, taxYear: true, data: true, tinLast4: true, signedName: true, signedAt: true, signerIp: true },
    })
    return res.json({ forms })
  }

  // The full SSN or EIN, only when asked for (to show or print one form).
  if (section === 'reveal' && req.method === 'POST') {
    const formId = parseInt(req.body?.form_id)
    const form = formId ? await prisma.taxForm.findUnique({ where: { id: formId } }) : null
    if (!form) return res.status(404).json({ error: 'Not found' })
    res.setHeader('Cache-Control', 'no-store')
    return res.json({ tin: decryptText(form.tinEncrypted) })
  }

  if (section === 'file' && req.method === 'GET') {
    const file = parseInt(id) ? await prisma.employeeFile.findUnique({ where: { id: parseInt(id) } }) : null
    if (!file) return res.status(404).json({ error: 'Not found' })
    res.setHeader('Content-Type', file.mimeType)
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.fileName)}`)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'private, no-store')
    return res.end(decrypt(file.content))
  }

  // ── Pay schedule: two-week periods and check numbers ────────────────────────
  if (section === 'schedule') {
    if (req.method === 'GET') {
      const [rows, checks] = await Promise.all([
        prisma.siteSetting.findMany({ where: { settingKey: { in: ['pay_period_anchor', 'first_check_number'] } } }),
        prisma.payrollRecord.findMany({ where: { checkNumber: { not: null } }, select: { checkNumber: true } }),
      ])
      const saved = Object.fromEntries(rows.map(r => [r.settingKey, r.settingValue]))
      const first = saved.first_check_number || ''
      const used = checks.map(c => Number(c.checkNumber))
      const next = used.length ? Math.max(Number(first) || 0, Math.max(...used) + 1) : Number(first)
      return res.json({
        anchor:     saved.pay_period_anchor || '',
        firstCheck: first,
        nextCheck:  next ? String(next).padStart(first.length, '0') : '',
      })
    }

    if (req.method === 'POST') {
      const anchor = String(req.body?.anchor || '')
      const firstCheck = String(req.body?.firstCheck || '').trim()
      if (!/^\d{4}-\d{2}-\d{2}$/.test(anchor)) return res.status(400).json({ error: 'Choose the first day of a pay period.' })
      if (!/^\d{1,15}$/.test(firstCheck)) return res.status(400).json({ error: 'The check number must be digits only.' })
      for (const [settingKey, settingValue] of [['pay_period_anchor', anchor], ['first_check_number', firstCheck]]) {
        await prisma.siteSetting.upsert({ where: { settingKey }, update: { settingValue }, create: { settingKey, settingValue } })
      }
      return res.json({ success: true })
    }

    return res.status(405).json({ error: 'Method not allowed' })
  }

  // ── Employee Documents ──────────────────────────────────────────────────────
  if (section === 'docs') {
    if (req.method === 'GET') {
      if (!employee_id) return res.status(400).json({ error: 'employee_id required' })
      const documents = await prisma.employeeDocument.findMany({
        where: { employeeId: parseInt(employee_id) },
        orderBy: { uploadedAt: 'desc' },
      })
      return res.json({ documents })
    }

    if (req.method === 'POST') {
      const { employee_id: empId, document_name, document_type, file_url, file_type, shared } = req.body
      if (!empId || !document_name || !file_url) return res.status(400).json({ error: 'Missing required fields' })
      const doc = await prisma.employeeDocument.create({
        data: {
          employeeId:   parseInt(empId),
          documentName: document_name,
          documentType: document_type || 'other',
          fileUrl:      file_url,
          fileType:     file_type || null,
          sharedWithEmployee: shared === true,
        },
      })
      return res.status(201).json({ document: doc })
    }

    // Turn "share with the employee" (visible in their portal) on or off.
    if (req.method === 'PUT') {
      if (!id) return res.status(400).json({ error: 'id required' })
      const doc = await prisma.employeeDocument.update({ where: { id: parseInt(id) }, data: { sharedWithEmployee: req.body?.shared === true } })
      return res.json({ document: doc })
    }

    if (req.method === 'DELETE') {
      if (!id) return res.status(400).json({ error: 'id required' })
      const doc = await prisma.employeeDocument.delete({ where: { id: parseInt(id) } })
      const stored = /section=file&id=(\d+)$/.exec(doc.fileUrl)
      if (stored) {
        await prisma.employeeFile.deleteMany({ where: { id: Number(stored[1]), employeeId: doc.employeeId } })
      }
      return res.json({ success: true })
    }

    return res.status(405).json({ error: 'Method not allowed' })
  }

  // ── Payroll Records ─────────────────────────────────────────────────────────
  if (section === 'payroll') {
    if (req.method === 'GET') {
      if (!employee_id) return res.status(400).json({ error: 'employee_id required' })
      const records = await prisma.payrollRecord.findMany({
        where: { employeeId: parseInt(employee_id) },
        orderBy: { paymentDate: 'desc' },
        take: 100,
      })
      return res.json({ records })
    }

    if (req.method === 'POST') {
      const {
        employee_id: empId, period_start, period_end,
        hours_regular, hours_overtime,
        gross_pay, deduction_ss, deduction_medicare, deduction_federal,
        deduction_state, deduction_other, deduction_other_label,
        net_pay, payment_date, payment_method, notes, check_number,
      } = req.body

      if (!empId || !gross_pay || !payment_date) {
        return res.status(400).json({ error: 'employee_id, gross_pay, and payment_date are required' })
      }
      const byCheck = (payment_method || 'check') === 'check'
      const checkNumber = byCheck ? String(check_number || '').trim() || null : null
      if (checkNumber && !/^\d{1,15}$/.test(checkNumber)) {
        return res.status(400).json({ error: 'The check number must be digits only.' })
      }
      if (checkNumber && await prisma.payrollRecord.findUnique({ where: { checkNumber }, select: { id: true } })) {
        return res.status(409).json({ error: `Check number ${checkNumber} is already on another pay entry.` })
      }

      const record = await prisma.payrollRecord.create({
        data: {
          checkNumber,
          employeeId:         parseInt(empId),
          periodStart:        period_start  ? new Date(period_start)  : null,
          periodEnd:          period_end    ? new Date(period_end)    : null,
          hoursRegular:       parseFloat(hours_regular)  || 0,
          hoursOvertime:      parseFloat(hours_overtime) || 0,
          grossPay:           parseFloat(gross_pay),
          deductionSs:        parseFloat(deduction_ss)        || 0,
          deductionMedicare:  parseFloat(deduction_medicare)  || 0,
          deductionFederal:   parseFloat(deduction_federal)   || 0,
          deductionState:     parseFloat(deduction_state)     || 0,
          deductionOther:     parseFloat(deduction_other)     || 0,
          deductionOtherLabel: deduction_other_label || null,
          netPay:             parseFloat(net_pay) || parseFloat(gross_pay),
          paymentDate:        new Date(payment_date),
          paymentMethod:      payment_method || 'check',
          notes:              notes || null,
        },
      })
      return res.status(201).json({ record })
    }

    if (req.method === 'DELETE') {
      if (!id) return res.status(400).json({ error: 'id required' })
      await prisma.payrollRecord.delete({ where: { id: parseInt(id) } })
      return res.json({ success: true })
    }

    return res.status(405).json({ error: 'Method not allowed' })
  }

  // ── Employees ───────────────────────────────────────────────────────────────
  if (req.method === 'GET' && !id) {
    const employees = await prisma.employee.findMany({
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    })
    return res.json({ employees })
  }

  if (req.method === 'GET' && id) {
    const employee = await prisma.employee.findUnique({
      where: { id: parseInt(id) },
      include: { _count: { select: { payrollRecords: true, documents: true } } },
    })
    if (!employee) return res.status(404).json({ error: 'Not found' })
    return res.json({ employee })
  }

  if (req.method === 'POST') {
    const {
      first_name, last_name, email, phone, address,
      position, department, employment_type, pay_type, pay_rate,
      hire_date, status, emergency_contact, emergency_phone, notes,
    } = req.body
    if (!first_name || !last_name) return res.status(400).json({ error: 'First and last name are required' })

    const employee = await prisma.employee.create({
      data: {
        firstName:        first_name,
        lastName:         last_name,
        email:            email     || null,
        phone:            phone     || null,
        address:          address   || null,
        position:         position  || null,
        department:       department || null,
        employmentType:   employment_type || 'w2',
        payType:          pay_type  || 'hourly',
        payRate:          parseFloat(pay_rate) || 0,
        hireDate:         hire_date ? new Date(hire_date) : null,
        status:           status    || 'active',
        emergencyContact: emergency_contact || null,
        emergencyPhone:   emergency_phone   || null,
        notes:            notes     || null,
      },
    })
    return res.status(201).json({ employee })
  }

  if (req.method === 'PUT') {
    if (!id) return res.status(400).json({ error: 'id required' })
    const {
      first_name, last_name, email, phone, address,
      position, department, employment_type, pay_type, pay_rate,
      hire_date, status, emergency_contact, emergency_phone, notes,
    } = req.body
    if (!first_name || !last_name) return res.status(400).json({ error: 'First and last name are required' })

    const employee = await prisma.employee.update({
      where: { id: parseInt(id) },
      data: {
        firstName:        first_name,
        lastName:         last_name,
        email:            email     || null,
        phone:            phone     || null,
        address:          address   || null,
        position:         position  || null,
        department:       department || null,
        employmentType:   employment_type || 'w2',
        payType:          pay_type  || 'hourly',
        payRate:          parseFloat(pay_rate) || 0,
        hireDate:         hire_date ? new Date(hire_date) : null,
        status:           status    || 'active',
        emergencyContact: emergency_contact || null,
        emergencyPhone:   emergency_phone   || null,
        notes:            notes     || null,
      },
    })
    return res.json({ employee })
  }

  if (req.method === 'DELETE') {
    if (!id) return res.status(400).json({ error: 'id required' })
    await prisma.employee.delete({ where: { id: parseInt(id) } })
    return res.json({ success: true })
  }

  return res.status(405).json({ error: 'Method not allowed' })
}
