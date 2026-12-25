/**
 * Web Push, as the standards ask for it: the message is encrypted for the browser that
 * subscribed (RFC 8291, content coding aes128gcm of RFC 8188), so the push service in between
 * reads nothing of it, and the request is signed with this host's own key (VAPID, RFC 8292).
 */
import {
  createCipheriv,
  createECDH,
  createHmac,
  createPrivateKey,
  randomBytes,
  sign,
} from 'node:crypto'

const CURVE = 'prime256v1'
const RECORD = 4096
/** A push service refuses more than 4 KB: header (86), delimiter (1) and tag (16) included. */
export const MAX_PLAIN = RECORD - 86 - 17
/** Apple refuses a signature valid for more than a day, and new ones more often than hourly. */
const VALID_S = 12 * 3600
const RENEW_S = 3600

export interface PushKeys {
  /** Uncompressed point and scalar, base64url: what the browser is given and what it is not. */
  publicKey: string
  privateKey: string
}

export interface PushTarget {
  endpoint: string
  /** The browser's public key and secret, base64url. */
  p256dh: string
  auth: string
}

const b64 = (b: Uint8Array): string => Buffer.from(b).toString('base64url')
const raw = (s: string): Buffer => Buffer.from(s, 'base64url')
const hmac = (key: Uint8Array, ...parts: Uint8Array[]): Buffer => {
  const h = createHmac('sha256', key)
  for (const p of parts) h.update(p)
  return h.digest()
}
const text = (s: string): Buffer => Buffer.from(s, 'latin1')
const ONE = Buffer.from([1])

export const createPushKeys = (): PushKeys => {
  const ecdh = createECDH(CURVE)
  const publicKey = b64(ecdh.generateKeys())
  // (A scalar with leading zeros comes out shorter.)
  const d = ecdh.getPrivateKey()
  return { publicKey, privateKey: b64(Buffer.concat([Buffer.alloc(32 - d.length), d])) }
}

/** The encrypted body. `fixed` is for the example in the standard: never pass it otherwise. */
export const encrypt = (
  plain: Uint8Array,
  to: Pick<PushTarget, 'p256dh' | 'auth'>,
  fixed?: { privateKey: string; salt: string },
): Buffer => {
  if (plain.length > MAX_PLAIN) throw new RangeError('the message is too long')
  const ecdh = createECDH(CURVE)
  if (fixed) ecdh.setPrivateKey(raw(fixed.privateKey))
  else ecdh.generateKeys()
  const ours = ecdh.getPublicKey()
  const theirs = raw(to.p256dh)
  const salt = fixed ? raw(fixed.salt) : randomBytes(16)
  const keyInfo = Buffer.concat([text('WebPush: info\0'), theirs, ours])
  const ikm = hmac(hmac(raw(to.auth), ecdh.computeSecret(theirs)), keyInfo, ONE)
  const prk = hmac(salt, ikm)
  const key = hmac(prk, text('Content-Encoding: aes128gcm\0'), ONE).subarray(0, 16)
  const nonce = hmac(prk, text('Content-Encoding: nonce\0'), ONE).subarray(0, 12)
  const cipher = createCipheriv('aes-128-gcm', key, nonce)
  const size = Buffer.alloc(5)
  size.writeUInt32BE(RECORD, 0)
  size[4] = ours.length
  return Buffer.concat([
    salt,
    size,
    ours,
    cipher.update(plain),
    // The last (only) record ends with 2.
    cipher.update(Buffer.from([2])),
    cipher.final(),
    cipher.getAuthTag(),
  ])
}

/** Signs for a push service, once per service and half a day. */
export class Vapid {
  readonly publicKey: string
  readonly #key: ReturnType<typeof createPrivateKey>
  readonly #contact: string
  readonly #made = new Map<string, { header: string; until: number }>()

  constructor(keys: PushKeys, contact: string) {
    this.publicKey = keys.publicKey
    this.#contact = contact
    const point = raw(keys.publicKey)
    this.#key = createPrivateKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: b64(point.subarray(1, 33)),
        y: b64(point.subarray(33, 65)),
        d: keys.privateKey,
      },
      format: 'jwk',
    })
  }

  header(endpoint: string, now = Date.now()): string {
    const aud = new URL(endpoint).origin
    const s = Math.floor(now / 1000)
    const known = this.#made.get(aud)
    if (known && known.until - s > RENEW_S) return known.header
    const part = (o: object) => b64(Buffer.from(JSON.stringify(o)))
    const until = s + VALID_S
    const body = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud, exp: until, sub: this.#contact })}`
    const signature = sign('sha256', Buffer.from(body), {
      key: this.#key,
      dsaEncoding: 'ieee-p1363',
    })
    const header = `vapid t=${body}.${b64(signature)}, k=${this.publicKey}`
    this.#made.set(aud, { header, until })
    return header
  }
}
