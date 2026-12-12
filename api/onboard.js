// Public new-hire paperwork (onboard.html). The invite token in the request body is the only
// credential: it's single use, expires, and only its hash is stored. Social Security numbers and
// EINs are encrypted before they reach the database, and are never sent back to this page.
import { prisma } from '../lib/db.js'
import { piiReady, encryptText, hashToken } from '../lib/pii.js'

// Form revision shown on onboard.html. Update these together when the IRS releases a new W-4.
const W4_YEAR = 2026
const PER_CHILD = 2200
const PER_OTHER_DEPENDENT = 500
const MO_W4_YEAR = 2027 // "Revised 12-2026"
const W9_YEAR = 2024 // "Rev. March 2024"

const BAD_LINK = "This link isn't valid. Ask Missouri Construction Service to send you a new one."

class Invalid extends Error {}
class AlreadySent extends Error {}

function text(value, label, { max = 120, required = true } = {}) {
  const s = typeof value === 'string' ? value.trim() : ''
  if (!s && required) throw new Invalid(`${label} is required.`)
  if (s.length > max) throw new Invalid(`${label} is too long.`)
  return s
}

function money(value, label) {
  const n = value === '' || value == null ? 0 : Number(value)
  if (!Number.isFinite(n) || n < 0 || n > 10_000_000) throw new Invalid(`${label} must be a number, 0 or more.`)
  return Math.round(n * 100) / 100
}

function count(value, label) {
  const n = value === '' || value == null ? 0 : Number(value)
  if (!Number.isInteger(n) || n < 0 || n > 30) throw new Invalid(`${label} must be a whole number.`)
  return n
}

function choice(value, label, allowed) {
  if (!allowed.includes(value)) throw new Invalid(`Choose ${label}.`)
  return value
}

function taxNumber(value, label) {
  const digits = String(value ?? '').replace(/[\s-]/g, '')
  if (!/^\d{9}$/.test(digits) || /^0{9}$/.test(digits)) throw new Invalid(`${label} must be 9 digits.`)
  return digits
}

function phoneNumber(value, label) {
  const s = text(value, label, { max: 30 })
  if (s.replace(/\D/g, '').length < 10) throw new Invalid(`${label} needs the area code and number.`)
  return s
}

function parsePerson(body) {
  const person = {
    firstName: text(body.firstName, 'First name', { max: 60 }),
    middleInitial: text(body.middleInitial, 'Middle initial', { max: 1, required: false }).toUpperCase(),
    lastName: text(body.lastName, 'Last name', { max: 60 }),
    address: text(body.address, 'Street address'),
    apt: text(body.apt, 'Apt or unit', { max: 20, required: false }),
    city: text(body.city, 'City', { max: 60 }),
    state: text(body.state, 'State', { max: 2 }).toUpperCase(),
    zip: text(body.zip, 'ZIP code', { max: 10 }),
  }
  if (!/^[A-Z]{2}$/.test(person.state)) throw new Invalid('State must be 2 letters, like MO.')
  if (!/^\d{5}(-\d{4})?$/.test(person.zip)) throw new Invalid('ZIP code must be 5 digits.')
  const contact = {
    phone: phoneNumber(body.phone, 'Phone'),
    emergencyName: text(body.emergencyName, 'Emergency contact name', { max: 80 }),
    emergencyRelation: text(body.emergencyRelation, 'Relationship', { max: 40, required: false }),
    emergencyPhone: phoneNumber(body.emergencyPhone, 'Emergency contact phone'),
  }
  return { person, contact }
}

function parseW2(body, person) {
  const tin = taxNumber(body.ssn, 'Social Security number')

  const exempt = body.exempt === true
  const w4 = { ...person, exempt }
  if (!exempt) {
    w4.filingStatus = choice(body.filingStatus, 'your federal filing status', ['single', 'married_jointly', 'head_of_household'])
    w4.multipleJobs = body.multipleJobs === true
    w4.childrenUnder17 = count(body.childrenUnder17, 'Number of children under 17')
    w4.otherDependents = count(body.otherDependents, 'Number of other dependents')
    w4.otherCredits = money(body.otherCredits, 'Other credits')
    w4.step3Total = w4.childrenUnder17 * PER_CHILD + w4.otherDependents * PER_OTHER_DEPENDENT + w4.otherCredits
    w4.otherIncome = money(body.otherIncome, 'Other income')
    w4.deductions = money(body.deductions, 'Deductions')
    w4.extraWithholding = money(body.extraWithholding, 'Extra withholding')
  }

  const reduced = body.moReduced === '' || body.moReduced == null ? null : money(body.moReduced, 'Missouri reduced withholding')
  const mo = {
    ...person,
    filingStatus: choice(body.moFilingStatus, 'your Missouri filing status',
      ['single_mws_mfs', 'married_spouse_not_working', 'head_of_household']),
    additionalWithholding: money(body.moAdditional, 'Missouri additional withholding'),
    reducedWithholding: reduced,
    exemptReason: body.moExempt ? choice(body.moExempt, 'a Missouri exemption reason', ['refund', 'scra', 'military']) : null,
  }

  if (body.agreeW4 !== true || body.agreeMo !== true) throw new Invalid('Check both signature boxes to sign your forms.')

  return {
    tin,
    forms: [
      { formType: 'w4', taxYear: W4_YEAR, data: w4 },
      { formType: 'mo_w4', taxYear: MO_W4_YEAR, data: mo },
    ],
  }
}

function parseW9(body, person) {
  const classification = choice(body.classification, 'your tax classification',
    ['individual', 'c_corp', 's_corp', 'partnership', 'trust', 'llc', 'other'])
  const llcClass = classification === 'llc' ? choice(body.llcClass, "the LLC's tax classification", ['C', 'S', 'P']) : null
  const tinType = choice(body.tinType, 'SSN or EIN', ['ssn', 'ein'])
  const tin = taxNumber(body.tin, tinType === 'ssn' ? 'Social Security number' : 'EIN')
  const flowThrough = classification === 'partnership' || classification === 'trust' || llcClass === 'P'

  const w9 = {
    ...person,
    name: text(body.w9Name, 'Name on your tax return'),
    businessName: text(body.businessName, 'Business name', { required: false }),
    classification,
    llcClass,
    otherDescription: classification === 'other' ? text(body.otherDescription, 'Describe "Other"', { max: 80 }) : '',
    foreignPartners: flowThrough && body.foreignPartners === true,
    exemptPayeeCode: text(body.exemptPayeeCode, 'Exempt payee code', { max: 10, required: false }),
    fatcaCode: text(body.fatcaCode, 'FATCA code', { max: 10, required: false }),
    tinType,
    backupWithholding: body.backupWithholding === true,
  }

  if (body.agreeW9 !== true) throw new Invalid('Check the signature box to sign your W-9.')

  return { tin, forms: [{ formType: 'w9', taxYear: W9_YEAR, data: w9 }] }
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  const body = req.body && typeof req.body === 'object' ? req.body : {}
  const token = typeof body.token === 'string' ? body.token : ''
  if (!/^[\w-]{43}$/.test(token)) return res.status(404).json({ error: BAD_LINK })

  try {
    const invite = await prisma.onboardingInvite.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { employee: true },
    })
    if (!invite) return res.status(404).json({ error: BAD_LINK })
    if (invite.completedAt) return res.status(410).json({ error: 'Your paperwork was already sent in. You’re all set.' })
    if (invite.expiresAt < new Date()) {
      return res.status(410).json({ error: 'This link has expired. Ask Missouri Construction Service to send you a new one.' })
    }

    const { employee } = invite
    const is1099 = employee.employmentType === '1099'

    if (body.action !== 'submit') {
      return res.json({
        firstName: employee.firstName,
        lastName: employee.lastName,
        email: employee.email,
        phone: employee.phone,
        type: is1099 ? '1099' : 'w2',
      })
    }

    if (!piiReady()) return res.status(503).json({ error: 'This page isn’t ready yet. Please contact us.' })

    const { person, contact } = parsePerson(body)
    const { tin, forms } = is1099 ? parseW9(body, person) : parseW2(body, person)
    const signedName = text(body.signedName, 'Your signature (type your full name)', { max: 120 })

    const now = new Date()
    const street = person.apt ? `${person.address}, ${person.apt}` : person.address
    const signature = {
      employeeId: employee.id,
      tinEncrypted: encryptText(tin),
      tinLast4: tin.slice(-4),
      signedName,
      signedAt: now,
      signerIp: req.ip || null,
      userAgent: String(req.headers['user-agent'] || '').slice(0, 300),
    }

    await prisma.$transaction(async tx => {
      const claimed = await tx.onboardingInvite.updateMany({
        where: { id: invite.id, completedAt: null },
        data: { completedAt: now },
      })
      if (!claimed.count) throw new AlreadySent()
      await tx.taxForm.createMany({ data: forms.map(form => ({ ...signature, ...form })) })
      await tx.employee.update({
        where: { id: employee.id },
        data: {
          firstName: person.firstName,
          lastName: person.lastName,
          phone: contact.phone,
          address: `${street}, ${person.city}, ${person.state} ${person.zip}`,
          emergencyContact: contact.emergencyRelation
            ? `${contact.emergencyName} (${contact.emergencyRelation})`
            : contact.emergencyName,
          emergencyPhone: contact.emergencyPhone,
        },
      })
    })

    return res.json({ success: true })
  } catch (err) {
    if (err instanceof Invalid) return res.status(400).json({ error: err.message })
    if (err instanceof AlreadySent) return res.status(410).json({ error: 'Your paperwork was already sent in. You’re all set.' })
    // Database errors can echo what was submitted, so log only the error code.
    console.error('[onboard]', err.code || err.name)
    return res.status(500).json({ error: 'Something went wrong. Please try again.' })
  }
}
