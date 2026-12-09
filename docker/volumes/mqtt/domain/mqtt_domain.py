# paho-mqtt
# supabase

import os
import re
import logging
import threading
from collections import Counter
import hmac
import hashlib
import paho.mqtt.client as mqtt
from supabase import create_client, Client

from datetime import datetime, timezone
import time

# Freshness window for signed device->server messages. Devices on flaky links keep
# QoS1 publishes in the outbox and deliver them after reconnecting, so this is far
# wider than the firmware's server->device RPC_FRESHNESS_SEC (10s). Replays inside
# the window are rejected by signature dedupe below.
FRESHNESS_SEC = 3600

# How long after a remote credit the device's vend_success may still claim that sale.
VEND_MATCH_SEC = 900

# Hourly counters "<event>.<outcome>", logged as one summary line.
STATS_EVERY_SEC = 3600
stats = Counter()
_stats_lock = threading.Lock()

logging.basicConfig(format="%(asctime)s %(levelname)s %(message)s",
                    datefmt="%Y-%m-%dT%H:%M:%S%z", level=logging.INFO)
logging.getLogger("httpx").setLevel(logging.WARNING)
log = logging.getLogger("domain")


def count(key: str):
    with _stats_lock:
        stats[key] += 1


def stats_loop():
    while True:
        time.sleep(STATS_EVERY_SEC)
        with _stats_lock:
            snap = dict(sorted(stats.items()))
            stats.clear()
        log.info("stats %s", " ".join(f"{k}={v}" for k, v in snap.items()) or "idle")


_seen_sigs = {}


def _seen_before(sig: str) -> bool:
    now = time.time()
    for k in [k for k, exp in _seen_sigs.items() if exp < now]:
        del _seen_sigs[k]
    if sig in _seen_sigs:
        return True
    _seen_sigs[sig] = now + FRESHNESS_SEC
    return False


def verify_signed_line(passkey: str, line: str, tag: str = "", fresh: bool = True):
    """Verify "<fields...>:<ts>:<hmac_hex>". Returns the list of leading fields
    (everything before <ts>) if the HMAC is valid, <ts> is fresh and the message
    was not seen before, else None (reason is logged). fresh=False skips the
    <ts> window, for idempotent reports a device may send before its clock syncs."""
    idx = line.rfind(":")
    if idx < 0:
        return _reject(tag, "malformed", line)
    msg, sig = line[:idx], line[idx + 1:]

    calc = hmac.new(passkey.encode(), msg.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(calc, sig):
        return _reject(tag, "bad_hmac", line)

    fields = msg.split(":")
    if len(fields) < 2:
        return _reject(tag, "malformed", line)

    try:
        ts = int(fields[-1])
    except ValueError:
        return _reject(tag, "bad_ts", line)
    dt = int(time.time()) - ts
    if fresh and abs(dt) > FRESHNESS_SEC:
        return _reject(tag, "stale", line, f"dt={dt}s")
    if fresh and dt > 10:
        count(f"{tag.split('/')[1]}.late")

    if _seen_before(sig):
        # QoS1 redelivery after a reconnect: expected, counted only.
        count(f"{tag.split('/')[1]}.duplicate")
        return None

    return fields[:-1]


def _reject(tag: str, reason: str, line: str, extra: str = ""):
    count(f"{tag.split('/')[1]}.{reason}")
    log.warning("[%s] rejected %s %s %s", tag, reason, extra, _short(line))
    return None


def _short(line: str) -> str:
    # Drop the HMAC: it is noise in the log and the fields are enough to trace.
    return repr(line.rsplit(":", 1)[0][:80])


def get_embedded(domain_id: int, cols: str, tag: str):
    res = supabase.table("embedded").select(cols).eq("subdomain", domain_id).execute()
    if not res.data:
        count(f"{tag.split('/')[1]}.unknown_device")
        log.warning("[%s] unknown subdomain", tag)
        return None
    return res.data[0]

role_key = os.environ.get('SERVICE_ROLE_KEY')

supabaseUrl = os.environ.get('SUPABASE_PUBLIC_URL')
supabase: Client = create_client(supabaseUrl, role_key)


def to_scale_factor(p: float, x: float, y: float) -> float:
    return p / x / (10 ** -y)


def from_scale_factor(p: float, x: float, y: float) -> float:
    return p * x * (10 ** -y)


def on_connect(client, userdata, flags, rc):
    if rc == 0:
        log.info("connected to broker")
        client.subscribe("domain.vmflow.xyz/+/#")
    else:
        log.error("broker connection failed rc=%s", rc)


def on_disconnect(client, userdata, rc):
    log.warning("disconnected from broker rc=%s", rc)


def on_message(client, userdata, msg):
    try:
        handle_message(msg)
    except Exception:
        count("error")
        log.exception("unhandled error topic=%s payload=%r", msg.topic, msg.payload[:80])


def handle_message(msg):
        match = re.match(r"^domain.vmflow.xyz/(\d+)/(sale|status|paxcounter|vend_fail|vend_success|vmc_id)$", msg.topic)
        if match:
            domain_id = int(match.group(1))
            event_type = match.group(2)
            tag = f"{domain_id}/{event_type}"

            if event_type == "status":
                raw = msg.payload.decode('utf-8', errors='ignore')
                # "online,<reset_reason>[,<firmware version>]" or "offline" (LWT).
                # Older firmware sends no version.
                parts = raw.split(',')
                new_status = parts[0]
                reset_reason = float(parts[1]) if len(parts) > 1 and parts[1] else None
                firmware_version = parts[2].strip() if len(parts) > 2 and parts[2].strip() else None

                embedded_s = get_embedded(domain_id, "id, machine_id, status", tag)
                if not embedded_s:
                    return
                current_status = embedded_s["status"]

                update = {
                    "status_at": datetime.now(timezone.utc).isoformat(),
                    "status": new_status
                }
                if firmware_version:
                    update["firmware_version"] = firmware_version

                supabase.table("embedded").update(update).eq("subdomain", domain_id).execute()

                count(f"status.{new_status}")
                if new_status != current_status:
                    log.info("[%s] %s -> %s reset=%s fw=%s", tag, current_status, new_status, reset_reason, firmware_version)
                    supabase.table("metrics").insert([{
                        "embedded_id": embedded_s["id"],
                        "machine_id":  embedded_s["machine_id"],
                        "name":        new_status,
                        "value":       reset_reason
                    }]).execute()

            # Signed-text envelopes: "<count>:<ts>:<hmac>" (pax), "<price>:<item>:<ts>:<hmac>" (sale).
            line = msg.payload.decode('utf-8', errors='ignore')

            if event_type == "paxcounter":
                embedded = get_embedded(domain_id, "passkey, subdomain, id, machine_id", tag)
                if not embedded:
                    return

                fields = verify_signed_line(embedded["passkey"], line, tag)
                if fields and len(fields) == 1:
                    pax_counter = int(fields[0])
                    count("paxcounter.ok")

                    supabase.table("metrics").insert([{"embedded_id": embedded["id"],
                                                     "machine_id": embedded["machine_id"],
                                                     "name": "paxcounter",
                                                     "value": pax_counter}]).execute()

            if event_type == "sale":
                embedded = get_embedded(domain_id, "passkey,subdomain,id,owner_id,machine_id", tag)
                if not embedded:
                    return

                fields = verify_signed_line(embedded["passkey"], line, tag)
                if fields and len(fields) == 2:
                    item_price = int(fields[0])
                    item_number = int(fields[1])
                    count("sale.ok")
                    log.info("[%s] cash sale price=%s item=%s", tag, item_price, item_number)

                    supabase.table("sales").insert([{"owner_id":   embedded["owner_id"],
                                                     "embedded_id": embedded["id"],
                                                     "machine_id":  embedded["machine_id"],
                                                     "item_number": item_number,
                                                     "item_price":  from_scale_factor(item_price, 1, 2),
                                                     "channel":     "cash"}]).execute()

            # Remote-credit vend: "<price>:<item>[:<seq>]:<ts>:<hmac>". The sale row
            # was inserted 'pending' (item_number NULL) when the credit was sent;
            # attach the item so trg_fill_sale_coil_data maps product/coil and
            # debits stock. <seq> (sales.seq echoed from the credit) pins the exact
            # row; without it (v1.3.7, legacy credits) fall back to the latest
            # pending remote-credit sale of the device.
            if event_type == "vend_success":
                embedded = get_embedded(domain_id, "passkey, id", tag)
                if not embedded:
                    return

                fields = verify_signed_line(embedded["passkey"], line, tag)
                if fields and len(fields) in (2, 3):
                    item_number = int(fields[1])
                    # The pending row holds the credit sent (credit_amount); item_price
                    # becomes what the vended product actually cost.
                    vend = {"item_number": item_number, "status": "success",
                            "item_price": from_scale_factor(int(fields[0]), 1, 2)}

                    if len(fields) == 3:
                        # 'failed' too: a retry in the same session can still vend.
                        updated = supabase.table("sales").update(vend) \
                            .eq("seq", int(fields[2])).eq("embedded_id", embedded["id"]) \
                            .in_("status", ["pending", "failed"]).execute()
                        if not updated.data:
                            count("vend_success.no_match")
                            log.warning("[%s] no pending sale seq=%s item=%s", tag, fields[2], item_number)
                        else:
                            count("vend_success.ok")
                            log.info("[%s] seq=%s item=%s", tag, fields[2], item_number)
                        return

                    ts = int(line.split(":")[2])
                    since = datetime.fromtimestamp(ts - VEND_MATCH_SEC, timezone.utc).isoformat()

                    sale = supabase.table("sales").select("id") \
                        .eq("embedded_id", embedded["id"]).eq("channel", "mqtt") \
                        .eq("status", "pending").gte("created_at", since) \
                        .order("created_at", desc=True).limit(1).execute()
                    if not sale.data:
                        count("vend_success.no_match")
                        log.warning("[%s] no pending remote-credit sale for item %s (legacy, no seq)", tag, item_number)
                        return
                    count("vend_success.ok")
                    log.info("[%s] legacy match item=%s", tag, item_number)

                    supabase.table("sales").update(vend) \
                        .eq("id", sale.data[0]["id"]).eq("status", "pending").execute()

            # VMC identity from MDB EXPANSION REQUEST ID, sent on VMC setup:
            # "<manufacturer>:<serial>:<model>:<sw version BCD>:<ts>:<hmac>". Often
            # before the clock syncs, and harmless to replay, so no freshness check.
            if event_type == "vmc_id":
                embedded = get_embedded(domain_id, "passkey, machine_id", tag)
                if not embedded:
                    return

                fields = verify_signed_line(embedded["passkey"], line, tag, fresh=False)
                if fields and len(fields) == 4:
                    manufacturer, serial, model, sw_version = (f.strip() for f in fields)
                    count("vmc_id.ok")
                    log.info("[%s] vmc manufacturer=%s serial=%s model=%s sw=%s", tag, manufacturer, serial, model, sw_version)

                    if not embedded["machine_id"]:
                        count("vmc_id.no_machine")
                        return
                    # Blank fields (some VMCs send only spaces) never erase a known value.
                    update = {k: v for k, v in {
                        "vmc_manufacturer": manufacturer,
                        "vmc_serial":       serial,
                        "vmc_model":        model,
                        "vmc_sw_version":   sw_version,
                    }.items() if v}
                    update["vmc_id_at"] = datetime.now(timezone.utc).isoformat()
                    supabase.table("machines").update(update).eq("id", embedded["machine_id"]).execute()

            if event_type == "vend_fail":
                embedded = get_embedded(domain_id, "passkey, id, machine_id", tag)
                if not embedded:
                    return

                fields = verify_signed_line(embedded["passkey"], line, tag)
                if not fields:
                    return
                if len(fields) == 1:
                    # Legacy firmware: "<raw price>,<item>[,<seq>]:<ts>", unscaled MDB price.
                    parts = fields[0].split(",")
                    vf_price = None
                else:
                    # "<price>:<item>[:<seq>]:<ts>", price in 1/100 units (same as vend_success).
                    parts = fields
                    vf_price = from_scale_factor(int(parts[0]), 1, 2)
                if len(parts) not in (2, 3):
                    _reject(tag, "malformed", line)
                    return

                vf_item = int(parts[1])
                payload = {"item_price": vf_price if vf_price is not None else int(parts[0]),
                           "item_number": vf_item}
                if len(parts) == 3:
                    payload["seq"] = int(parts[2])
                    # Record which item failed: the pending row has item_number NULL.
                    supabase.table("sales").update({"status": "failed", "item_number": vf_item}) \
                        .eq("seq", payload["seq"]).eq("embedded_id", embedded["id"]) \
                        .eq("status", "pending").execute()

                count("vend_fail.ok")
                log.info("[%s] %s", tag, payload)
                supabase.table("metrics").insert([{
                    "embedded_id": embedded["id"],
                    "machine_id":  embedded["machine_id"],
                    "name":        "vend_fail",
                    "payload":     payload
                }]).execute()

client = mqtt.Client()

client.on_connect = on_connect
client.on_disconnect = on_disconnect
client.on_message = on_message

mqttHost = os.environ.get('MQTT_HOST')
log.info("starting, broker=%s", mqttHost)
threading.Thread(target=stats_loop, daemon=True).start()
client.connect(mqttHost, 1883, keepalive=60)
client.loop_forever()
