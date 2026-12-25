// Emails the office when someone sends a request from the website, through Brevo.
// Needs BREVO_API_KEY on the server. ALERT_EMAIL (who gets it) and ALERT_FROM (a sender Brevo
// accepts) default to the office address.
const OFFICE = 'info@missouriconstructionservice.com'

export const alertsOn = () => Boolean(process.env.BREVO_API_KEY)

// Never throws: the request is already saved, and the visitor must not see an error for this.
export async function sendAlert({ subject, lines, replyTo }) {
  if (!alertsOn()) {
    console.warn('[alert] BREVO_API_KEY is not set, so no email was sent')
    return
  }
  try {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': process.env.BREVO_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({
        sender: { name: 'MCS Website', email: process.env.ALERT_FROM || OFFICE },
        to: (process.env.ALERT_EMAIL || OFFICE).split(',').map(e => ({ email: e.trim() })),
        ...(replyTo && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyTo) ? { replyTo: { email: replyTo } } : {}),
        subject: subject.replace(/[\r\n]+/g, ' ').slice(0, 200),
        textContent: [...lines, '', 'See it in Admin: https://www.missouriconstructionservice.com/admin'].join('\n'),
      }),
      signal: AbortSignal.timeout(6000),
    })
    if (!res.ok) console.error('[alert] Brevo answered', res.status, (await res.text()).slice(0, 300))
  } catch (err) {
    console.error('[alert] not sent:', err.message)
  }
}
