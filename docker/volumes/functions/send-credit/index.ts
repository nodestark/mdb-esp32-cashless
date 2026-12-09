// deno run --allow-net index.ts
import { Client } from 'https://deno.land/x/mqtt/deno/mod.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2'
import { signCreditRpc } from '../_shared/vmflow-payload.ts';
import { serveLogged, HttpError } from '../_shared/log.ts';

const MQTT_TIMEOUT_MS = 5000;

function toScaleFactor(p: number, x: number, y: number): number {
  return p / x / Math.pow(10, -y);
}

function fromScaleFactor(p: number, x: number, y: number): number {
  return p * x * Math.pow(10, -y);
}

function withTimeout<T>(p: Promise<T>, what: string): Promise<T> {
    return Promise.race([p, new Promise<T>((_, reject) =>
        setTimeout(() => reject(new Error(`${what} timed out after ${MQTT_TIMEOUT_MS}ms`)), MQTT_TIMEOUT_MS))]);
}

serveLogged("send-credit", async (req, ctx) => {

        if (req.method !== "POST") throw new HttpError(405, "Method not allowed");
        const body = await req.json().catch(() => { throw new HttpError(400, "Invalid JSON body"); });
        ctx.subdomain = body.subdomain;

        const amount = Number(body.amount);
        if (!Number.isFinite(amount) || amount <= 0) throw new HttpError(400, "Invalid amount");

        const supabase = createClient( Deno.env.get("SUPABASE_URL")!, Deno.env.get('SUPABASE_ANON_KEY')!,
            { global: { headers: { Authorization: req.headers.get('Authorization')! } } }
        )

        const { data: authData, error: authError } = await supabase.auth.getUser();
        if (authError || !authData?.user) throw new HttpError(401, "Unauthorized");
        ctx.user = authData.user.id;

        const { data: embeddedData, error } = await supabase.from("embedded").select("passkey,subdomain,status,id,machine_id").eq("subdomain", body.subdomain);
        if (error) throw new Error(`embedded lookup: ${error.message}`);
        if (!embeddedData?.length) throw new HttpError(404, "Unknown device");
        const embedded = embeddedData[0];

        // Remote credit only travels over MQTT: an offline device would never get
        // it and the sale would stay 'pending' forever. Refuse before recording it.
        if (embedded.status === "offline") throw new HttpError(409, "Device offline");

        const itemPrice = Math.round(toScaleFactor(amount, 1, 2))
        ctx.price = itemPrice;

        const { data: saleData, error: saleError } = await supabase.from("sales").insert([{ embedded_id: embedded.id, machine_id: embedded.machine_id ?? null, item_price: fromScaleFactor(itemPrice, 1, 2), credit_amount: fromScaleFactor(itemPrice, 1, 2), channel: "mqtt", status: "pending" }]).select("id, seq").single()
        if (saleError || !saleData) throw new Error(`sales insert: ${saleError?.message ?? "no row"}`);
        ctx.seq = saleData.seq;

        const creditLine = await signCreditRpc(embedded.passkey, itemPrice, saleData.seq);

        const client = new Client({ url: `mqtt://broker:1883` });
        await withTimeout(client.connect(), "mqtt connect");
        try {
            await withTimeout(client.publish(`${embedded.subdomain}.vmflow.xyz/rpc`, creditLine), "mqtt publish");
        } finally {
            client.disconnect().catch(() => {});
        }

        return new Response(JSON.stringify({status: embedded.status, sales_id: saleData.id}), { headers: { 'Content-Type': 'application/json' } })
})
