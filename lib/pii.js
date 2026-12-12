// Encryption for Social Security numbers, EINs and employee documents (AES-256-GCM).
// The key lives only in the PII_ENCRYPTION_KEY setting; without it nothing sensitive is accepted.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

function loadKey() {
  const key = Buffer.from(process.env.PII_ENCRYPTION_KEY || '', 'base64')
  return key.length === 32 ? key : null
}

export const piiReady = () => loadKey() !== null

export function encrypt(plain) {
  const key = loadKey()
  if (!key) throw new Error('PII_ENCRYPTION_KEY is not set')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const body = Buffer.concat([cipher.update(plain), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body])
}

export function decrypt(sealed) {
  const key = loadKey()
  if (!key) throw new Error('PII_ENCRYPTION_KEY is not set')
  const buf = Buffer.from(sealed)
  const decipher = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12))
  decipher.setAuthTag(buf.subarray(12, 28))
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()])
}

export const encryptText = text => encrypt(Buffer.from(text, 'utf8')).toString('base64')
export const decryptText = sealed => decrypt(Buffer.from(sealed, 'base64')).toString('utf8')

// Invite links are stored only as a hash, so a database leak doesn't expose usable links.
export const hashToken = token => createHash('sha256').update(token).digest('hex')
export const newToken = () => randomBytes(32).toString('base64url')
