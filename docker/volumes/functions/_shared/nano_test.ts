// deno test docker/volumes/functions/_shared/nano_test.ts
import { assert, assertEquals, assertRejects, assertThrows } from 'jsr:@std/assert@1'
import {
  findPayment, isNanoAddress, paymentUri, quoteRaw, rawToXno, readQuote, type Rpc,
  saleIdFromBlock, signQuote,
} from './nano.ts'

const ADDR = 'nano_1dctqbmqxfppo9pswbm6kg9d4s4mbraqn8i4m7ob9gnzz91aurmuho48jx3c'
const OTHER = 'nano_3t6k35gi95xu6tergt6p69ck76ogmitsa8mnijtpxm9fkcm736xtoncuohr3'
const HASH_A = 'A'.repeat(64)
const HASH_B = 'B'.repeat(64)

Deno.test('address checksum', () => {
  assert(isNanoAddress(ADDR))
  assert(isNanoAddress(ADDR.replace('nano_', 'xrb_')))
  assert(!isNanoAddress(ADDR.slice(0, -1) + (ADDR.endsWith('c') ? 'd' : 'c')))
  assert(!isNanoAddress('nano_123'))
  assert(!isNanoAddress('bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh'))
})

Deno.test('quote amount: price rounded up to a millionth XNO, plus the tag', () => {
  // 1.50 USD at 0.25 USD/XNO = 6 XNO
  assertEquals(quoteRaw(1.5, 0.25, 1), 6n * 10n ** 30n + 10n ** 20n)
  // 1 USD at 0.3 USD/XNO = 3.333333.. -> 3.333334 XNO
  assertEquals(quoteRaw(1, 0.3, 7), 3_333_334n * 10n ** 24n + 7n * 10n ** 20n)
  assertThrows(() => quoteRaw(1, 0.3, 0))
  assertThrows(() => quoteRaw(1, 0.3, 1_000_000))
  assertThrows(() => quoteRaw(0, 0.3, 1))
  assertThrows(() => quoteRaw(1, 0, 1))
})

Deno.test('raw to XNO and the nano: URI', () => {
  assertEquals(rawToXno(10n ** 30n), '1')
  assertEquals(rawToXno(15n * 10n ** 29n), '1.5')
  assertEquals(rawToXno(1n), '0.000000000000000000000000000001')
  assertEquals(paymentUri(ADDR, 6n * 10n ** 30n), `nano:${ADDR}?amount=6000000000000000000000000000000`)
})

Deno.test('sale id comes from the block hash', () => {
  assertEquals(saleIdFromBlock('0123456789ABCDEF'.repeat(4)), '01234567-89ab-cdef-0123-456789abcdef')
  assertThrows(() => saleIdFromBlock('xyz'))
})

Deno.test('quotes are signed with the passkey', async () => {
  const q = { subdomain: '51', amount: 1.5, raw: '6000000000000000000000000000000', payTo: ADDR, issued: 100, expires: 700 }
  const token = await signQuote('secret', q)
  assertEquals(await readQuote('secret', token), q)
  assertEquals(await readQuote('other-passkey', token), null)
  // A changed amount breaks the signature
  const [body, sig] = token.split('.')
  const forged = btoa(JSON.stringify({ ...q, raw: '1' })).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
  assertEquals(await readQuote('secret', `${forged}.${sig}`), null)
  assertEquals(await readQuote('secret', body), null)
  assertEquals(await readQuote('secret', 'garbage'), null)
})

// A fake node: `receivable`, `account_history` and `blocks_info` answers
function fakeNode(opts: {
  receivable?: Record<string, { amount: string }>
  history?: Array<Record<string, string>>
  blocks: Record<string, Record<string, unknown>>
  noAccount?: boolean
}): Rpc {
  return (action, params) => {
    if (action === 'receivable') return Promise.resolve({ blocks: opts.receivable ?? '' })
    if (action === 'account_history') {
      if (opts.noAccount) return Promise.reject(new Error('account_history: Account not found'))
      return Promise.resolve({ history: opts.history ?? '' })
    }
    if (action === 'blocks_info') {
      const out: Record<string, unknown> = {}
      for (const h of params.hashes as string[]) if (opts.blocks[h]) out[h] = opts.blocks[h]
      return Promise.resolve({ blocks: out })
    }
    return Promise.reject(new Error(`unexpected ${action}`))
  }
}

const RAW = '6000000000000000000000000000000'
const send = (over: Record<string, unknown> = {}) => ({
  subtype: 'send', amount: RAW, confirmed: 'true', local_timestamp: '150',
  contents: { link_as_account: ADDR }, ...over,
})

Deno.test('payment waiting to be received is found and confirmed', async () => {
  const rpc = fakeNode({ receivable: { [HASH_A]: { amount: RAW } }, blocks: { [HASH_A]: send() }, noAccount: true })
  assertEquals(await findPayment(rpc, ADDR, RAW, 100, 800), { hash: HASH_A, confirmed: true })
})

Deno.test('payment already received is found through the history', async () => {
  const rpc = fakeNode({
    history: [{ type: 'state', subtype: 'receive', amount: RAW, link: HASH_B, local_timestamp: '160' }],
    blocks: { [HASH_B]: send() },
  })
  assertEquals(await findPayment(rpc, ADDR, RAW, 100, 800), { hash: HASH_B, confirmed: true })
})

Deno.test('unconfirmed send is reported but not accepted', async () => {
  const rpc = fakeNode({ receivable: { [HASH_A]: { amount: RAW } }, blocks: { [HASH_A]: send({ confirmed: 'false' }) } })
  assertEquals(await findPayment(rpc, ADDR, RAW, 100, 800), { hash: HASH_A, confirmed: false })
})

Deno.test('wrong amount, recipient or time is not a payment', async () => {
  const cases = [
    send({ amount: '5999999999999999999999999999999' }),
    send({ contents: { link_as_account: OTHER } }),
    send({ local_timestamp: '50' }),   // before the quote
    send({ local_timestamp: '900' }),  // after it closed
    send({ subtype: 'receive' }),
  ]
  for (const block of cases) {
    const rpc = fakeNode({ receivable: { [HASH_A]: { amount: RAW } }, blocks: { [HASH_A]: block } })
    assertEquals(await findPayment(rpc, ADDR, RAW, 100, 800), { hash: null, confirmed: false })
  }
  // Nothing at all
  assertEquals(await findPayment(fakeNode({ blocks: {} }), ADDR, RAW, 100, 800), { hash: null, confirmed: false })
})

Deno.test('a node error is an error, not "unpaid"', async () => {
  const rpc: Rpc = () => Promise.reject(new Error('receivable: HTTP 503'))
  await assertRejects(() => findPayment(rpc, ADDR, RAW, 100, 800), Error, 'HTTP 503')
})
