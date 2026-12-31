// Nano (XNO) helpers for the nano-vend payment rail.
//
// A Nano payment needs no processor: the operator's address is public, so any
// node can tell whether a send of an exact amount reached it. Each quote is
// the price in XNO plus a small random tag, so the amount itself identifies the
// payment; a block confirmed by the network is final (about a second), with no
// further confirmations to wait for. The node is only read, it holds no key.

import { blake2b } from 'npm:@noble/hashes@1.8.0/blake2b'

const ALPHABET = '13456789abcdefghijkmnopqrstuwxyz'
const ADDRESS = /^(?:nano|xrb)_([13][13456789abcdefghijkmnopqrstuwxyz]{59})$/

// 1 XNO = 10^30 raw. Prices are rounded up to a millionth of XNO, and the tag
// adds 1..999999 steps of 10^20 raw (at most 0.0001 XNO).
export const RAW_PER_XNO = 10n ** 30n
const MICRO = 10n ** 24n
const TAG_STEP = 10n ** 20n
export const MAX_TAG = 999_999

const TIMEOUT_MS = 10_000

// nano_ (or legacy xrb_) address whose last 8 characters are the key's checksum
export function isNanoAddress(value: string): boolean {
  const match = ADDRESS.exec(value)
  if (!match) return false
  let bits = ''
  for (const c of match[1]) bits += ALPHABET.indexOf(c).toString(2).padStart(5, '0')
  // 4 bits of padding, the 256-bit public key, a 40-bit checksum
  const bytes = Uint8Array.from(bits.slice(4).match(/.{8}/g)!, (b) => parseInt(b, 2))
  const checksum = blake2b(bytes.slice(0, 32), { dkLen: 5 }).reverse()
  return checksum.every((b, i) => b === bytes[32 + i])
}

// Same account, one spelling: nodes may answer with the legacy prefix
export function normalizeNanoAddress(value: string): string {
  return value.replace(/^xrb_/, 'nano_')
}

// Price in raw for `amount` of the operator's currency at `rate` (currency
// units per XNO), rounded up to a millionth of XNO, plus `tag` steps.
export function quoteRaw(amount: number, rate: number, tag: number): bigint {
  if (!(amount > 0) || !(rate > 0)) throw new Error('amount and rate must be positive')
  if (!Number.isInteger(tag) || tag < 1 || tag > MAX_TAG) throw new Error(`invalid tag: ${tag}`)
  const micro = BigInt(Math.ceil((amount / rate) * 1e6 - 1e-9))
  return micro * MICRO + BigInt(tag) * TAG_STEP
}

// Raw amount as XNO, without trailing zeros ("1.5", "0.000001")
export function rawToXno(raw: bigint): string {
  const whole = raw / RAW_PER_XNO
  const frac = (raw % RAW_PER_XNO).toString().padStart(30, '0').replace(/0+$/, '')
  return frac ? `${whole}.${frac}` : `${whole}`
}

// nano: payment URI (amount in raw), what wallets read from a QR code
export function paymentUri(address: string, raw: bigint): string {
  return `nano:${address}?amount=${raw}`
}

// A sale id derived from the paying block: inserting the same block twice
// fails on the primary key, so one payment never credits a machine twice.
export function saleIdFromBlock(hash: string): string {
  if (!/^[0-9A-Fa-f]{64}$/.test(hash)) throw new Error('invalid block hash')
  const h = hash.slice(0, 32).toLowerCase()
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

// ---- Quotes: stateless, signed with the machine's passkey ------------------

export interface Quote {
  subdomain: string
  amount: number
  raw: string
  payTo: string
  issued: number   // unix seconds
  expires: number  // unix seconds; a payment must be made by then
}

function b64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromB64url(text: string): Uint8Array {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/')
  return Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0))
}

async function hmac(passkey: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(passkey), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  )
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data)))
}

export async function signQuote(passkey: string, quote: Quote): Promise<string> {
  const body = b64url(new TextEncoder().encode(JSON.stringify(quote)))
  return `${body}.${b64url(await hmac(passkey, `nano-quote:${body}`))}`
}

// The quote, if its signature is valid; null otherwise (constant-time compare)
export async function readQuote(passkey: string, token: string): Promise<Quote | null> {
  const [body, sig] = String(token).split('.')
  if (!body || !sig) return null
  let given: Uint8Array
  try { given = fromB64url(sig) } catch { return null }
  const want = await hmac(passkey, `nano-quote:${body}`)
  if (given.length !== want.length) return null
  let diff = 0
  for (let i = 0; i < want.length; i++) diff |= given[i] ^ want[i]
  if (diff !== 0) return null
  try { return JSON.parse(new TextDecoder().decode(fromB64url(body))) as Quote } catch { return null }
}

// ---- Node RPC ---------------------------------------------------------------

// deno-lint-ignore no-explicit-any
export type Rpc = (action: string, params: Record<string, unknown>) => Promise<any>

export function nodeRpc(url: string): Rpc {
  return async (action, params) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...params }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) throw new Error(`${action}: HTTP ${res.status}`)
    const body = await res.json()
    if (typeof body !== 'object' || body === null) throw new Error(`${action}: malformed answer`)
    if (body.error) throw new Error(`${action}: ${body.error}`)
    return body
  }
}

interface BlockInfo {
  subtype?: string
  amount: string
  confirmed: string | boolean
  local_timestamp: string
  contents?: { link_as_account?: string }
}

export interface Payment {
  hash: string | null  // the paying send block, if one was found
  confirmed: boolean
}

const RECEIVABLE_LIMIT = 1000
const HISTORY_PAGE = 100
const HISTORY_MAX_PAGES = 10

// A send of exactly `raw` to `address`, made between `notBefore` and
// `notAfter` (unix seconds), whether the operator's wallet has received it yet
// or not.
export async function findPayment(
  rpc: Rpc, address: string, raw: string, notBefore: number, notAfter: number,
): Promise<Payment> {
  const candidates = new Set<string>()

  // Not yet received. `threshold` also returns larger amounts, so a full page
  // may have left the payment out: that is an error, not "unpaid".
  const receivable = await rpc('receivable', {
    account: address, count: String(RECEIVABLE_LIMIT), threshold: raw, source: 'true',
  })
  const waiting = Object.entries((receivable.blocks || {}) as Record<string, { amount: string }>)
  if (waiting.length >= RECEIVABLE_LIMIT) throw new Error('receivable: too many blocks waiting, receive them in the wallet')
  for (const [hash, info] of waiting) if (info.amount === raw) candidates.add(hash)

  // Already received: the account's blocks, newest first, back to the quote
  let head: string | undefined
  for (let page = 0; page < HISTORY_MAX_PAGES; page++) {
    let answer
    try {
      answer = await rpc('account_history', {
        account: address, count: String(HISTORY_PAGE), raw: 'true', ...(head ? { head } : {}),
      })
    } catch (err) {
      // An address that never received anything has no account yet
      if (!head && /Account not found/i.test((err as Error).message)) break
      throw err
    }
    const history = (answer.history || []) as Array<{ type: string, subtype?: string, amount: string, link?: string, local_timestamp?: string }>
    for (const entry of history) {
      const kind = entry.subtype ?? entry.type
      if ((kind === 'receive' || kind === 'open') && entry.amount === raw && entry.link) candidates.add(entry.link)
    }
    const oldest = history[history.length - 1]
    if (!answer.previous || !oldest || Number(oldest.local_timestamp ?? 0) < notBefore) break
    head = answer.previous
  }

  const found: Payment = { hash: null, confirmed: false }
  if (candidates.size === 0) return found

  const { blocks } = await rpc('blocks_info', {
    hashes: [...candidates], json_block: 'true', include_not_found: 'true',
  })
  const recipient = normalizeNanoAddress(address)
  for (const [hash, block] of Object.entries((blocks ?? {}) as Record<string, BlockInfo>)) {
    if (block.subtype !== 'send' || block.amount !== raw) continue
    if (normalizeNanoAddress(block.contents?.link_as_account ?? '') !== recipient) continue
    const at = Number(block.local_timestamp)
    if (at < notBefore || at > notAfter) continue
    found.hash = hash
    if (String(block.confirmed) === 'true') return { hash, confirmed: true }
  }
  return found
}
