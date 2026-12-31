// deno run --allow-net --allow-env index.ts
//
// Nano (XNO) payment rail for VMflow — sibling to x402-vend and the Stripe /
// Mercado Pago checkouts. Nano is feeless and final in about a second, and it
// needs no processor, facilitator or webhook: the operator's address is public,
// so this function reads a Nano node to see whether the payment arrived. No key
// is held anywhere; funds go straight to the operator's own wallet.
//
// Flow: POST { subdomain, amount }
//   1. no quote   -> 402 + { nano: { address, amount_raw, amount_xno, uri, quote, expires } }
//                    The payer (a phone wallet scanning `uri` as a QR code, a
//                    script, an AI agent) sends exactly amount_raw to address.
//   2. { ..., quote } -> the node is asked for a confirmed send of exactly that
//                    amount, made while the quote was open -> signed MQTT credit
//                    to the machine -> sales insert. Not there yet -> 402 again
//                    with the same quote, so the client simply retries.
//
// The quote is stateless: signed with the machine's passkey, so it cannot be
// altered. The sale's id is derived from the paying block's hash, so the same
// payment can never credit a machine twice (the second insert fails on the
// primary key). Zero schema changes.
//
// Operator setup: one row in `credentials`,
//   key = 'nano_pay_to', value = the nano_ address that receives payments
// (same pattern as 'x402_pay_to'). Prices follow the operator's `currency`
// credential (default USD), converted at the current XNO rate.
//
// Env (all optional):
//   NANO_RPC_URL     — any Nano node's RPC (default: a public node)
//   NANO_RATE_URL    — rate source, CoinGecko's simple/price API by default
//   NANO_QUOTE_TTL_S — how long a quote stays payable, in seconds (default 600)

import { Client } from 'https://deno.land/x/mqtt/deno/mod.ts'
import { createClient } from 'jsr:@supabase/supabase-js@2'
import { signCreditRpc } from '../_shared/vmflow-payload.ts'
import { DEFAULT_CURRENCY } from '../_shared/currency.ts'
import {
  findPayment, isNanoAddress, MAX_TAG, nodeRpc, normalizeNanoAddress, paymentUri,
  quoteRaw, rawToXno, readQuote, saleIdFromBlock, signQuote,
} from '../_shared/nano.ts'

const RPC_URL = Deno.env.get('NANO_RPC_URL') ?? 'https://rainstorm.city/api'
const RATE_URL = Deno.env.get('NANO_RATE_URL') ?? 'https://api.coingecko.com/api/v3/simple/price'
const QUOTE_TTL_S = Number(Deno.env.get('NANO_QUOTE_TTL_S') ?? 600)
// A node's local_timestamp can trail the real send a little (a node that saw
// the block late); allow that much past the quote's end.
const LATE_SLACK_S = 600

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status,
  })
}

// Currency units per XNO, e.g. 0.21 for USD
async function xnoRate(currency: string): Promise<number> {
  const url = `${RATE_URL}?ids=nano&vs_currencies=${encodeURIComponent(currency)}`
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) })
  if (!res.ok) throw new Error(`XNO rate: HTTP ${res.status}`)
  const rate = Number((await res.json())?.nano?.[currency])
  if (!(rate > 0)) throw new Error(`No XNO rate for currency ${currency.toUpperCase()}`)
  return rate
}

function quoteBody(quote: { payTo: string, raw: string, expires: number }, token: string) {
  const raw = BigInt(quote.raw)
  return {
    address: quote.payTo,
    amount_raw: quote.raw,
    amount_xno: rawToXno(raw),
    uri: paymentUri(quote.payTo, raw),
    expires: quote.expires,
    quote: token,
  }
}

Deno.serve(async (req) => {

  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const body = await req.json()
    if (!body.subdomain || !body.amount) throw new Error('subdomain and amount are required')
    const amount = Number(body.amount)
    if (!(amount > 0)) throw new Error('amount must be a positive number')

    // Payer is not a logged-in user (same as the Stripe webhook) -> service role
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    )

    // 1. Machine + operator
    const { data: embeddedData, error: embeddedError } = await supabase
      .from('embedded')
      .select('passkey, subdomain, status, id, machine_id')
      .eq('subdomain', body.subdomain)
      .single()

    if (embeddedError || !embeddedData) throw new Error('Machine not found')

    const { data: machine } = await supabase
      .from('machines')
      .select('owner_id')
      .eq('id', embeddedData.machine_id)
      .single()

    if (!machine) throw new Error('Machine not bound to an operator')

    // 2. Operator's receiving address
    const { data: cred } = await supabase
      .from('credentials')
      .select('value')
      .eq('owner_id', machine.owner_id)
      .eq('key', 'nano_pay_to')
      .maybeSingle()

    const payTo = normalizeNanoAddress(String(cred?.value ?? '').trim())
    if (!payTo) throw new Error('Nano not configured for this operator.')
    if (!isNanoAddress(payTo)) throw new Error('nano_pay_to is not a valid Nano address.')

    const now = Math.floor(Date.now() / 1000)

    // 3. No quote -> price the credit in XNO and answer 402 with what to pay
    if (!body.quote) {
      const { data: currencyCred } = await supabase
        .from('credentials')
        .select('value')
        .eq('owner_id', machine.owner_id)
        .eq('key', 'currency')
        .maybeSingle()
      const currency = (currencyCred?.value ?? DEFAULT_CURRENCY).toLowerCase()

      const rate = await xnoRate(currency)
      const tag = 1 + (crypto.getRandomValues(new Uint32Array(1))[0] % MAX_TAG)
      const quote = {
        subdomain: String(embeddedData.subdomain),
        amount,
        raw: quoteRaw(amount, rate, tag).toString(),
        payTo,
        issued: now,
        expires: now + QUOTE_TTL_S,
      }
      const token = await signQuote(embeddedData.passkey, quote)
      return json({ error: 'Payment required', nano: quoteBody(quote, token) }, 402)
    }

    // 4. Quote given -> it must be ours, for this machine, amount and address
    const quote = await readQuote(embeddedData.passkey, body.quote)
    if (!quote || quote.subdomain !== String(embeddedData.subdomain) || quote.amount !== amount || quote.payTo !== payTo) {
      return json({ error: 'Invalid quote, request a new one' }, 400)
    }
    if (now > quote.expires + LATE_SLACK_S) {
      return json({ error: 'Quote expired, request a new one' }, 410)
    }

    const payment = await findPayment(nodeRpc(RPC_URL), payTo, quote.raw, quote.issued, quote.expires + LATE_SLACK_S)
    if (!payment.hash || !payment.confirmed) {
      return json({
        error: payment.hash ? 'Payment seen, waiting for confirmation' : 'Payment not found yet',
        block: payment.hash,
        nano: quoteBody(quote, body.quote),
      }, 402)
    }

    // 5. Record sale (pending until the device reports the vend). The id comes
    // from the block, so a second claim on the same payment fails here.
    const { data: saleData, error: saleError } = await supabase.from('sales').insert([{
      id: saleIdFromBlock(payment.hash),
      embedded_id: embeddedData.id,
      machine_id: embeddedData.machine_id ?? null,
      item_price: amount,
      credit_amount: amount,
      channel: 'mqtt',
      status: 'pending',
      owner_id: machine.owner_id,
    }]).select('id, seq').single()

    if (saleError) {
      if (saleError.code === '23505') return json({ error: 'This payment was already credited', block: payment.hash }, 409)
      throw new Error(saleError.message)
    }

    // 6. Grant credit — identical to send-credit / webhook-stripe / x402-vend
    const itemPrice = Math.round(amount * 100)
    const creditLine = await signCreditRpc(embeddedData.passkey, itemPrice, saleData?.seq)

    const client = new Client({ url: `mqtt://broker:1883` })
    await client.connect()
    await client.publish(`${embeddedData.subdomain}.vmflow.xyz/rpc`, creditLine)
    await client.disconnect()

    return json({ status: embeddedData.status, sales_id: saleData?.id ?? null, block: payment.hash })

  } catch (err) {
    return json({ message: (err as Error)?.message ?? String(err) }, 500)
  }
})
