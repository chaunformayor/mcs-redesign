import { prisma } from '../../lib/db.js'
import { requireAdmin } from '../../lib/auth.js'

export default async function handler(req, res) {
  if (!(await requireAdmin(req, res))) return

  const { id, section, employee_id } = req.query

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
      const { employee_id: empId, document_name, document_type, file_url, file_type } = req.body
      if (!empId || !document_name || !file_url) return res.status(400).json({ error: 'Missing required fields' })
      const doc = await prisma.employeeDocument.create({
        data: {
          employeeId:   parseInt(empId),
          documentName: document_name,
          documentType: document_type || 'other',
          fileUrl:      file_url,
          fileType:     file_type || null,
        },
      })
      return res.status(201).json({ document: doc })
    }

    if (req.method === 'DELETE') {
      if (!id) return res.status(400).json({ error: 'id required' })
      await prisma.employeeDocument.delete({ where: { id: parseInt(id) } })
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
        net_pay, payment_date, payment_method, notes,
      } = req.body

      if (!empId || !gross_pay || !payment_date) {
        return res.status(400).json({ error: 'employee_id, gross_pay, and payment_date are required' })
      }

      const record = await prisma.payrollRecord.create({
        data: {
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
