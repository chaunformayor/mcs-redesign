import { prisma } from '../lib/db.js'
import { alertsOn, sendAlert } from '../lib/alert.js'
import { decodeJpeg, savePhoto } from '../lib/photos.js'

const text = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

export default async function handler(req, res) {
  // The emergency page shows its form only when a request would actually reach someone.
  if (req.method === 'GET') return res.json({ alerts: alertsOn() })
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  const b = req.body ?? {}
  const emergency = b.emergency === true

  const data = {
    name:               text(b.name, 200),
    email:              text(b.email, 200).toLowerCase(),
    phone:              text(b.phone, 50),
    service:            emergency ? 'Emergency Services' : text(b.service, 100),
    projectDescription: text(b.project_description, 5000),
    address:            text(b.address, 300),
    timeline:           emergency ? 'ASAP / Emergency' : text(b.timeline, 100),
    budget:             text(b.budget, 100),
  }

  if (emergency) {
    if (!data.name || !data.phone || !data.address || !data.projectDescription) {
      return res.status(400).json({ error: 'Name, phone, address, and what happened are required' })
    }
  } else if (!data.name || !data.email || !data.phone || !data.service) {
    return res.status(400).json({ error: 'Name, email, phone, and service are required' })
  }

  const quote = await prisma.quoteRequest.create({ data })

  // A photo that can't be saved must not lose the request.
  let photoNote = ''
  const photo = emergency ? decodeJpeg(b.photo) : null
  if (photo) {
    try {
      await savePhoto(quote.id, photo)
      photoNote = 'A photo is attached to this request in Admin.'
    } catch (err) {
      console.error('[quotes] photo not saved:', err.message)
      photoNote = 'The visitor sent a photo, but it could not be saved.'
    }
  }

  await sendAlert({
    subject: emergency ? `EMERGENCY: ${data.projectDescription} - ${data.address}` : `New quote request: ${data.service} - ${data.name}`,
    replyTo: data.email,
    lines: [
      `Name: ${data.name}`,
      `Phone: ${data.phone}`,
      data.email && `Email: ${data.email}`,
      `Service: ${data.service}`,
      data.address && `Address: ${data.address}`,
      data.projectDescription && `Details: ${data.projectDescription}`,
      data.timeline && `Timeline: ${data.timeline}`,
      data.budget && `Budget: ${data.budget}`,
      photoNote,
    ].filter(Boolean),
  })

  return res.status(201).json({ success: true })
}
