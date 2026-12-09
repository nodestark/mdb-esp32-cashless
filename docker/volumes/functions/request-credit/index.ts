// deno run --allow-net index.ts
import { createClient } from 'jsr:@supabase/supabase-js@2'
import { decodeBase64, encodeBase64 } from 'jsr:@std/encoding/base64'
import { verifyBlePayload, tagBlePayload } from '../_shared/vmflow-payload.ts';
import { serveLogged, HttpError } from '../_shared/log.ts';

function toScaleFactor(p: number, x: number, y: number): number {
  return p / x / Math.pow(10, -y);
}

function fromScaleFactor(p: number, x: number, y: number): number {
  return p * x * Math.pow(10, -y);
}

serveLogged("request-credit", async (req, ctx) => {

        if (req.method !== "POST") throw new HttpError(405, "Method not allowed");
        const body = await req.json().catch(() => { throw new HttpError(400, "Invalid JSON body"); });
        ctx.subdomain = body.subdomain;

        let payload: Uint8Array;
        try {
            payload = decodeBase64(body.payload);
        } catch {
            throw new HttpError(400, "Invalid payload");
        }

        const supabase = createClient( Deno.env.get("SUPABASE_URL")!, Deno.env.get('SUPABASE_ANON_KEY')!,
            { global: { headers: { Authorization: req.headers.get('Authorization')! } } }
        )

        // 401 (not 500) on a missing/expired JWT so the app refreshes its session;
        // otherwise RLS just hides the device and it looks like "Unknown device".
        const { data: authData, error: authError } = await supabase.auth.getUser();
        if (authError || !authData?.user) throw new HttpError(401, "Unauthorized");
        ctx.user = authData.user.id;

        const { data: embeddedData, error: embeddedError } = await supabase.from("embedded").select("passkey,subdomain,id,machine_id").eq("subdomain", body.subdomain);

        if (embeddedError) throw new Error(`embedded lookup: ${embeddedError.message}`);
        if (!embeddedData?.length) throw new HttpError(404, "Unknown device");

        if (payload.length !== 19 || payload[0] !== 0x0a) {
            throw new HttpError(400, "Invalid payload");
        }
        const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);

        if (!(await verifyBlePayload(embeddedData[0].passkey, payload))) {
            throw new HttpError(403, "Invalid signature");
        }

        // No freshness check here: the device may be offline with its clock never
        // synced (it counts from boot), and the approval echoes the device's own ts,
        // so the firmware enforces the window against its own clock. A replayed
        // request only produces another sale for the sender.

        const itemPrice = view.getUint32(1);
        const itemNumber = view.getUint16(5);
        ctx.price = itemPrice;
        ctx.item = itemNumber;

        const { data: saleData, error: salesError } = await supabase.from("sales").insert([{
            embedded_id: embeddedData[0].id,
            machine_id:  embeddedData[0].machine_id ?? null,
            item_number: itemNumber,
            item_price:  fromScaleFactor(itemPrice, 1, 2),
            credit_amount: fromScaleFactor(itemPrice, 1, 2),
            channel:     "ble",
            lat:         (body.lat !== undefined ? body.lat : null),
            lng:         (body.lng !== undefined ? body.lng : null) }]).select("id, seq").single()

        if (salesError || !saleData) {
            throw new Error(`sales insert: ${salesError?.message ?? "no row"}`);
        }
        ctx.seq = saleData.seq;

        // Approval: same price/item/ts, cmd APPROVE, bytes 11-14 = sales.seq. The
        // firmware accepts it once (seq above the last accepted) and only for the
        // vend request it is waiting on (price and item must match). Older firmware
        // ignores bytes 11-14 (still covered by the tag).
        payload[0] = 0x03;
        view.setUint32(11, saleData.seq);
        await tagBlePayload(embeddedData[0].passkey, payload);

        return new Response(JSON.stringify({payload: encodeBase64(payload), sales_id: saleData.id}), { headers: { 'Content-Type': 'application/json' } })
})
