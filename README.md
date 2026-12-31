<div align="center">

[![PCBWay Award](https://img.shields.io/badge/%F0%9F%8F%86%20PCBWay-Popular%20Prize%202026-orange?style=for-the-badge)](pcbway-award-2026.jpg)
[![VMflow Dashboard](https://img.shields.io/badge/VMflow-Web%20Dashboard-0f172a?style=for-the-badge&logo=grafana&logoColor=white)](https://vmflow.xyz/dashboard)
[![Discord](https://img.shields.io/badge/Discord-Community-5865F2?style=for-the-badge&logo=discord&logoColor=white)](https://discord.gg/YgnusQaDHM)
[![License: MIT](https://img.shields.io/badge/License-MIT-green?style=for-the-badge)](LICENSE)
[![ESP-IDF](https://img.shields.io/badge/ESP--IDF-v5.5.1-E7352C?style=for-the-badge&logo=espressif&logoColor=white)](https://docs.espressif.com/projects/esp-idf/en/v5.5.1/)

# VMflow — Open-Source Vending Machine IoT Platform

**The first open-source vending platform designed for AI agents.**
</div>

---

The project aims to provide a modern, open, and extensible platform for vending machine connectivity. Based on the ESP32 platform, it enables machines to communicate via Bluetooth and cloud services, receive remote credits, report telemetry, and integrate with mobile applications and web dashboards.

![MDB Cashless](1411051686640.jpg)

# Features
- ESP32-based vending machine controller implementing MDB telemetry, cashless payments, and IoT connectivity;
- PCB design done in **KiCad**, facilitating production and customization of the hardware;
- Support for **EVA DTS DEX/DDCMP** (European Vending Association Data Transfer Standard), allowing remote monitoring and control of machines;
- **Web Dashboard**: [📊 Open Dashboard](https://vmflow.xyz/dashboard) – Centralized interface to monitor the vending machine network in real time, including device status, telemetry, sales data, inventory control, product catalog management, and real-time stock alerts. Features AI-powered diagnostics (via OpenAI) for operation-wide analysis, per-machine insights, and product catalog recommendations;
- **PAX Counter**: detects nearby mobile devices and periodically reports anonymized presence metrics to estimate foot traffic around the vending machine. This enables heatmaps, peak-hour analysis, and location performance insights;

# 🤖 Manage It With Your AI Agent

VMflow is built to be driven by AI agents — send credits, check device health, query sales, and trigger OTA updates, all from natural language.

**OpenClaw** — install the official VMflow skill:
```
$ openclaw skills install @nodestark/vmflow
```

**Any coding agent with a shell** (Claude Code, Codex, etc.) — [vmflow-cli](https://github.com/nodestark/vmflow-cli), browser login, no tokens to copy/paste:
```bash
npm install -g vmflow-cli
vmflow-cli auth login
vmflow-cli device credit 51 1.50   # everything else: vmflow-cli --help
```

**Agents without shell access** (ChatGPT, browser-based assistants) — paste this and it picks up the whole API surface:
```
read https://raw.githubusercontent.com/nodestark/mdb-esp32-cashless/main/AGENTS.md
```

# Getting Started

### 1. Flash the Firmware

👉 Install firmware via Web Installer (no setup required): **https://install.vmflow.xyz**

👉 Advanced (for development): ESP-IDF

```bash
git clone https://github.com/nodestark/mdb-esp32-cashless
cd mdb-esp32-cashless/mdb-slave-esp32s3

idf.py flash monitor
```
### 2. Register and Configure the Device — VMflow [Android App](./android)

Use the **VMflow Android app** to register the board and link it to your operator account. The app allows you to:

- **Device Registration**: register telemetry boards and bind them to your operator account
- **Wi-Fi Configuration**: remotely configure the Wi-Fi network of your devices via Bluetooth
- **Send Credits**: interact with devices in real time via Bluetooth and MQTT

[![Google Play](https://img.shields.io/badge/Google%20Play-Download-green?logo=google-play)](https://play.google.com/store/apps/details?id=xyz.vmflow.target)

## Hardware

![MDB Cashless](mdb-slave-esp32s3/mdb-slave-esp32s3-sim7080g_pcb_v2.jpg)
![MDB Cashless](mdb-slave-esp32s3/mdb-slave-esp32s3_pcb_v4.jpg)

[![PCBWay](https://www.pcbway.com/project/img/images/frompcbway-1220.png)](https://www.pcbway.com/project/member/?bmbno=1B3B95CB-4E28-4D)

---

[![Made with Supabase](https://supabase.com/badge-made-with-supabase-dark.svg)](https://supabase.com)

### 1️⃣ Get a Bearer Token

```bash
curl -X POST 'https://supabase.vmflow.xyz/auth/v1/token?grant_type=password' \
-H "apikey: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlLWRlbW8iLCJpYXQiOjE2NDE3NjkyMDAsImV4cCI6MTc5OTUzNTYwMH0.VGEEIztVo-do9cy_Qw2-2sF8bSONckhX71Nvtwj15X4" \
-H "Content-Type: application/json" \
-d '{ "email": "your_email@domain.xyz", "password": "your_password"}'
```

### 2️⃣ Send Credit to the Machine over MQTT

```bash
curl -X POST 'https://supabase.vmflow.xyz/functions/v1/send-credit' \
-H "apikey: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlLWRlbW8iLCJpYXQiOjE2NDE3NjkyMDAsImV4cCI6MTc5OTUzNTYwMH0.VGEEIztVo-do9cy_Qw2-2sF8bSONckhX71Nvtwj15X4" \
-H "Authorization: Bearer YOUR_ACCESS_TOKEN" \
-H "Content-Type: application/json" \
-d '{ "subdomain":51,"amount":1.50 }'
```

Returns `200 {"status":"online","sales_id":"…"}`. If the device is offline it returns `409 Device offline` and no sale is recorded — use Bluetooth (Android app) instead.

### 💸 Pay with x402 (crypto / AI agents)

[x402](https://x402.org) lets a person or an AI agent pay a machine directly over HTTP — no checkout page, no webhook. Call without payment to get a 402 quote, retry with a signed `X-PAYMENT` header to vend. Operator setup: add a `credentials` row with key `x402_pay_to` and your receiving wallet address.

```bash
# 1. Get a quote (returns 402 + payment requirements)
curl -X POST 'https://supabase.vmflow.xyz/functions/v1/x402-vend' \
-H "apikey: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlLWRlbW8iLCJpYXQiOjE2NDE3NjkyMDAsImV4cCI6MTc5OTUzNTYwMH0.VGEEIztVo-do9cy_Qw2-2sF8bSONckhX71Nvtwj15X4" \
-H "Content-Type: application/json" \
-d '{ "subdomain":51,"amount":1.50 }'

# 2. Retry with the signed payment (any x402 client library builds this header)
curl -X POST 'https://supabase.vmflow.xyz/functions/v1/x402-vend' \
-H "apikey: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlLWRlbW8iLCJpYXQiOjE2NDE3NjkyMDAsImV4cCI6MTc5OTUzNTYwMH0.VGEEIztVo-do9cy_Qw2-2sF8bSONckhX71Nvtwj15X4" \
-H "X-PAYMENT: <base64 payment payload>" \
-H "Content-Type: application/json" \
-d '{ "subdomain":51,"amount":1.50 }'
```

**Operator payouts:** [vmflow-spraay](https://github.com/plagtech/vmflow-spraay) — automated multi-party revenue splits for VMflow sales, settled as one batch transaction on Base (non-custodial, MIT).

### 💸 Pay with Nano (XNO)

[Nano](https://nano.org) is a feeless coin whose payments are final in about a second, which suits a vending machine: no processor, no facilitator, no webhook. The operator's address is public, so `nano-vend` reads a Nano node to see whether the payment arrived, and the money goes straight to the operator's own wallet. Operator setup: add a `credentials` row with key `nano_pay_to` and your `nano_` address. Prices follow your `currency` credential (default USD) at the current XNO rate.

```bash
# 1. Get a quote (returns 402 + address, exact amount and a nano: URI for a QR code)
curl -X POST 'https://supabase.vmflow.xyz/functions/v1/nano-vend' \
-H "apikey: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlLWRlbW8iLCJpYXQiOjE2NDE3NjkyMDAsImV4cCI6MTc5OTUzNTYwMH0.VGEEIztVo-do9cy_Qw2-2sF8bSONckhX71Nvtwj15X4" \
-H "Content-Type: application/json" \
-d '{ "subdomain":51,"amount":1.50 }'

# 2. Pay exactly amount_raw to address from any Nano wallet, then send the quote back to vend
#    (402 "Payment not found yet" means: retry in a second or two)
curl -X POST 'https://supabase.vmflow.xyz/functions/v1/nano-vend' \
-H "apikey: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlLWRlbW8iLCJpYXQiOjE2NDE3NjkyMDAsImV4cCI6MTc5OTUzNTYwMH0.VGEEIztVo-do9cy_Qw2-2sF8bSONckhX71Nvtwj15X4" \
-H "Content-Type: application/json" \
-d '{ "subdomain":51,"amount":1.50,"quote":"<quote from step 1>" }'
```

Each quote is the price plus a tiny random amount (at most 0.0001 XNO), so the amount tells payments apart; the quote is signed with the machine's passkey and stays payable for 10 minutes. The sale's id is taken from the paying block, so one payment can never credit a machine twice. Optional env: `NANO_RPC_URL` (any node, a public one by default), `NANO_RATE_URL`, `NANO_QUOTE_TTL_S`.

### 3️⃣ View Sales

```bash
curl -X GET 'https://supabase.vmflow.xyz/rest/v1/sales' \
-H "apikey: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlLWRlbW8iLCJpYXQiOjE2NDE3NjkyMDAsImV4cCI6MTc5OTUzNTYwMH0.VGEEIztVo-do9cy_Qw2-2sF8bSONckhX71Nvtwj15X4" \
-H "Authorization: Bearer YOUR_ACCESS_TOKEN"
```

### 4️⃣ View Devices

```bash
curl -X GET 'https://supabase.vmflow.xyz/rest/v1/embedded' \
-H "apikey: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlLWRlbW8iLCJpYXQiOjE2NDE3NjkyMDAsImV4cCI6MTc5OTUzNTYwMH0.VGEEIztVo-do9cy_Qw2-2sF8bSONckhX71Nvtwj15X4" \
-H "Authorization: Bearer YOUR_ACCESS_TOKEN"
```

### 5️⃣ View Paxcounter

![PAX Counter](pax-counter-heatmap.png)

```bash
curl -X GET 'https://supabase.vmflow.xyz/rest/v1/metrics?name=eq.paxcounter' \
-H "apikey: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlLWRlbW8iLCJpYXQiOjE2NDE3NjkyMDAsImV4cCI6MTc5OTUzNTYwMH0.VGEEIztVo-do9cy_Qw2-2sF8bSONckhX71Nvtwj15X4" \
-H "Authorization: Bearer YOUR_ACCESS_TOKEN"
```

# How to Contribute:
- Contributions are welcome! Feel free to open issues, send pull requests, or propose new features
- Before submitting a pull request, make sure the code complies with the style and quality guidelines defined in the project
- Help us improve documentation by adding usage examples, installation instructions, and any other relevant information

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.
