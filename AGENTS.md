# VMflow — Agent Context

> Drop-in context for AI agents managing a VMflow vending fleet.
> Two control planes: **MQTT RPC** (real-time, signed, device-direct) and **Supabase REST** (data, credits, telemetry history).

Each device is identified by its `<subdomain>` (e.g. `51`) and holds a per-device
`passkey` used to sign (HMAC-SHA256) RPC commands, device messages and BLE payloads.

---

## 1. MQTT RPC — real-time device control

Signed commands sent straight to a device over MQTT. Authentication is an HMAC,
not a session — every message is self-contained and expires fast.

**Envelope**
```
<cmd>:<args>:<ts>:<hmac>
```
- `cmd`  — one of the commands below
- `args` — command argument; **never empty**: commands without one send `-` (e.g. `info:-:<ts>:<hmac>`)
- `ts`   — UTC epoch seconds (`date +%s`)
- `hmac` — `HMAC-SHA256(passkey, "<cmd>:<args>:<ts>")`, lowercase hex (everything before the last colon)

Multiple arguments are comma-separated inside `<args>` (`:` delimits only the envelope).
A message without `<args>` is rejected as malformed.

**Freshness:** device accepts only if `|now - ts| <= 10s`. Sign at send time; do not cache signatures.

**Topics**
| Direction | Topic |
|-----------|-------|
| Publish (command) | `<subdomain>.vmflow.xyz/rpc` |
| Generic ack       | `domain.vmflow.xyz/<subdomain>/rpc/confirm` (`ok`) — fired for every command |
| Command reply     | `domain.vmflow.xyz/<subdomain>/rpc/<cmd>` — only for commands with a payload |

Broker host: `mqtt.vmflow.xyz`. (`<subdomain>.vmflow.xyz` is the **topic prefix**, not a hostname.)

**Commands**
| cmd | Effect | Reply topic |
|-----|--------|-------------|
| `info`    | Publish device snapshot JSON (see schema) | `.../rpc/info` |
| `credit`  | Grant credit. Envelope `credit:<amount>[,<seq>]:<ts>:<hmac>`, `<amount>` in 1/100 units (cents); optional `<seq>` = `sales.seq` of the pending sale, echoed back in `vend_success`/`vend_fail` (a seq not above the last accepted one is rejected) | `.../rpc/credit` (`ok`) |
| `echo`    | Liveness / RTT probe — replies with the request `ts` | `.../rpc/echo` |
| `ota`     | OTA update. Envelope `ota:<tag>:<ts>:<hmac>`, `<tag>` = GitHub release tag (e.g. `firmware-v1.3.12`), `-` for latest | `.../rpc/confirm` |
| `dex`     | Trigger EVA-DTS DEX/DDCMP telemetry pull from the VMC | `.../rpc/confirm` |
| `oos`     | Send MDB "command out of sequence" to the VMC | `.../rpc/confirm` |
| `buzzer`  | 1s beep (physical locate) | `.../rpc/confirm` |
| `restart` | Reboot the device after 3s | `.../rpc/confirm` |

**`info` snapshot schema** (what an agent reads for diagnostics)
```json
{
  "version": "fw version string",
  "uptime_s": 12345,
  "reset_reason": 1,
  "free_heap": 180000,
  "min_free_heap": 150000,
  "machine_state": "ENABLED|IDLE|VEND|OTHER",
  "last_sale_price": 150,
  "last_sale_item": 3,
  "last_vend_success_time": 1730000000,
  "vmc_feature_level": 3,
  "vend_fail_count": 0
}
```

**Send a command** (helper: `examples/tools/rpc.sh`)
```bash
SUB=51 PASSKEY=<passkey> ./examples/tools/rpc.sh info
./examples/tools/rpc.sh -s 51 -k <passkey> -w echo   # -w waits for reply
```

**Raw equivalent** (no helper)
```bash
SUB=51; PASSKEY=<passkey>; CMD=info; ARGS=-
TS=$(date +%s)
SIG=$(printf '%s' "$CMD:$ARGS:$TS" | openssl dgst -sha256 -hmac "$PASSKEY" -hex | awk '{print $NF}')
mosquitto_pub -h mqtt.vmflow.xyz -t "$SUB.vmflow.xyz/rpc" -m "$CMD:$ARGS:$TS:$SIG" -q 1
```

---

## 2. Supabase REST — data & credits

Base: `https://supabase.vmflow.xyz`. All requests need `apikey` (anon) and a
`Bearer` access token from the login step.

**Anon key** (public, safe to embed — gates only at the API edge; row access is enforced by RLS after login):
```
eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlLWRlbW8iLCJpYXQiOjE2NDE3NjkyMDAsImV4cCI6MTc5OTUzNTYwMH0.VGEEIztVo-do9cy_Qw2-2sF8bSONckhX71Nvtwj15X4
```

**Get a token**
```bash
curl -X POST 'https://supabase.vmflow.xyz/auth/v1/token?grant_type=password' \
  -H "apikey: <ANON_KEY>" -H "Content-Type: application/json" \
  -d '{"email":"you@domain.xyz","password":"..."}'
```

**Endpoints**
| Action | Method | Path |
|--------|--------|------|
| Send credit to a machine (signs a `credit` RPC over MQTT) | POST | `/functions/v1/send-credit` — body `{"subdomain":51,"amount":1.50}` → `200 {"status","sales_id"}`; `409` device offline (no sale recorded), `404` unknown device, `401` bad token |
| Approve a BLE vend request (phone app relays the device payload) | POST | `/functions/v1/request-credit` — body `{"subdomain":51,"payload":"<base64 19 bytes>"}` → `{"payload","sales_id"}` |
| Pay with x402 (no account needed) | POST | `/functions/v1/x402-vend` — see README |
| List sales      | GET | `/rest/v1/sales` |
| List devices    | GET | `/rest/v1/embedded` |
| PAX foot-traffic | GET | `/rest/v1/metrics?name=eq.paxcounter` |

All `/rest/v1/*` calls take `apikey` + `Authorization: Bearer <token>`.

---

## 3. Agent playbooks

- **Health sweep:** `info` each device → flag `machine_state=OTHER`, rising `vend_fail_count`, or `min_free_heap` near zero.
- **Is it alive?** `echo` → measure RTT against reply on `.../rpc/echo`.
- **Locate a machine:** `buzzer`.
- **Pull telemetry:** `dex`, then read DEX/DDCMP results downstream.
- **Recover a stuck VMC:** `oos`, escalate to `restart` if needed.
- **Reconcile sales:** `/rest/v1/sales` vs the device's `last_sale_*` from `info`.

## Notes
- Secrets: `passkey` per device (HMAC signing). Never log or commit it.
- Repo: <https://github.com/nodestark/mdb-esp32-cashless>
- Firmware RPC handler: `mdb-slave-esp32s3/main/mdb-slave-esp32s3.c`
