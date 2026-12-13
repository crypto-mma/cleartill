# ClearTill v1.0.0

**Goods & Services Merchant / Freelancer POS (Pi-Only Commerce)**

ClearTill is a self-hosted, non-custodial point-of-sale register and deterministic Pi Mainnet payment verifier built for small merchants (cafes, local shops, pop-up booths) and solo freelancers. It eliminates fake payment screenshot fraud, missed underpayments, manual BlockExplorer refreshing, and missing sales ledgers using read-only Pi Mainnet Horizon verification, exact integer stroop accounting, offline SHA-256 self-verifying receipts, and daily closing Z-reports.

- **Non-Custodial & Zero-Secret:** Uses only your public 56-character `G...` Pi receiving address via read-only Horizon queries (`https://api.mainnet.minepi.com`). Secret seeds (`S...`) and 12/24-word recovery passphrases are actively blocked on both client and server. No central API key and no off-chain fiat/crypto exchange.
- **Single-Counter / Solo-Operator Register:** Designed specifically for SoloHost Desktop and SoloHost Remote v0.6.4 (single-device pairing model).
- **Zero External Dependencies:** Pure Node.js 22 built-in modules (`node:http`, `node:sqlite`, `node:crypto`, `node:test`) with zero npm packages and zero external font/CSS/JS CDNs.

---

## Architecture & End-to-End Flow

```text
[1. Zero-Secret Counter Setup]
   Merchant enters ONLY public 56-char G... address (S... seeds & mnemonics blocked)
        |
        v
[2. Checkout Slip Creation (Min 0.01 Pi)]
   SQLite BEGIN IMMEDIATE allocates unique CT-XXXX memo + collision-free 4-digit micro-tag
   (+0.0001 to +0.0099 Pi, locked across active + 30-minute post-expiry cooldown)
   Pure built-in SVG QR renders raw 56-char G... key + 1-tap Exact Amount & Memo copy tiles
        |
        v
[3. Read-Only Pi Mainnet Horizon Polling]
   Polls /accounts/{G...}/payments?order=desc&limit=50 + cached /transactions/{hash}
   Filters: type==="payment" && asset_type==="native" && to===G... && transaction_successful
   Outage guard: HTTP 429/5xx/network errors trigger HORIZON_DEGRADED banner + exp backoff
        |
        v
[4. Dual Deterministic Matcher (Integer BigInt Stroops)]
   - Global idempotency: UNIQUE(tx_hash, op_id) blocks duplicate replays while supporting multi-op txs
   - Quarantine gate: <= 0.001 Pi dust & URL / 314159 spam memos isolated (0 revenue impact)
   - Mode A (CT-XXXX memo): supports 1:N split top-ups (UNDERPAID -> PAID / OVERPAID)
   - Mode B (no memo / blank text memo): exact expected_amount_stroops match only
   - Time bounds (Horizon UTC): [created_at - 10s, expires_at] + 5-min LATE_PAYMENT_REVIEW grace
   - Unmatched real payments: isolated in Unmatched Incoming Queue for manual link or refund note
        |
        v
[5. Offline Self-Verifying Receipts & Daily Z-Report]
   - Canonical sorted-key JSON + SHA-256 fingerprint + self-contained HTML Receipt Card
   - Browser Verify Receipt tab checks SHA-256 via WebCrypto (crypto.subtle.digest) with 0 requests
   - Daily Closing Z-Report & CSV export with strict LIVE vs SIMULATED table separation
```

---

## Official Pi Next Hackathon 2026 Judgment Criteria Mapping

| # | Official Judgment Criterion | Verified Implementation Evidence |
|---|---|---|
| 1 | **Alignment with Mainnet Listing Guidelines & SoloHost** | Pinned image `ghcr.io/crypto-mma/cleartill:v1.0.0`, `pi.ui.primary: "true"`, port `18430`, named volume `cleartill_data:/data`, zero colons in defaults, `/healthz` healthcheck in [`solohost/docker-compose.yml`](solohost/docker-compose.yml#L1-L32); schema-validated fields in [`solohost/config_options.yml`](solohost/config_options.yml#L1-L44); iframe-compatible CSP without `X-Frame-Options: DENY` in [`src/server.mjs`](src/server.mjs#L56-L71); non-Pi editorial palette in [`public/styles.css`](public/styles.css#L1-L31); policies in [`PRIVACY.md`](PRIVACY.md) and [`TERMS.md`](TERMS.md). |
| 2 | **Pi utility and alignment with ecosystem needs** | Solves real Pi Mainnet commerce friction (no-memo payments, phishing spam memos, dust txs, fake payment screenshots, underpayments) via dual matcher [`src/matcher.mjs`](src/matcher.mjs#L400-L657), Pi Wallet raw `G...` SVG QR in [`src/qr.mjs`](src/qr.mjs#L380-L465), and direct Pi Wallet notice in [`public/index.html`](public/index.html#L254-L259). |
| 3 | **Technical completeness and innovation** | Exact integer BigInt stroop math in [`src/stroops.mjs`](src/stroops.mjs#L10-L72); StrKey CRC16-XMODEM & Zero-Secret Guard in [`src/strkey.mjs`](src/strkey.mjs#L77-L158); physically separated live vs `sim_*` SQLite tables with `UNIQUE(tx_hash, op_id)` in [`src/db.mjs`](src/db.mjs#L1-L184); Horizon outage guard with exponential backoff in [`src/horizon.mjs`](src/horizon.mjs#L188-L239); offline canonical SHA-256 receipts in [`src/receipt.mjs`](src/receipt.mjs#L32-L106); zero-request WebCrypto verifier in [`public/app.js`](public/app.js#L816-L881). |
| 4 | **UI/UX, accessibility, and ease of navigation** | High-contrast light editorial POS ("Thermal Paper" `#F8FAFC` / Crisp White `#FFFFFF` / Warm Slate `#1E293B` / Verified Emerald `#059669`), 3 navigation tabs (Counter, Orders & Ledger Queue, Z-Report & Verify Receipt), responsive 1440px desktop & 390px SoloHost Remote mobile layout with 48px touch targets in [`public/index.html`](public/index.html) and [`public/styles.css`](public/styles.css), plus first-60-second zero-login preview in [`src/preview.mjs`](src/preview.mjs#L27-L299). |
| 5 | **Long-term utility on the Pi Mainnet blockchain** | Persistent SQLite ledger on Docker named volume (`cleartill_data:/data`), 1:N split top-up tracking, `+5m` late payment review confirmation/refund workflow in [`src/matcher.mjs`](src/matcher.mjs#L659-L717), manual unmatched linking in [`src/matcher.mjs`](src/matcher.mjs#L719-L800), and daily closing Z-report & CSV export in [`src/zreport.mjs`](src/zreport.mjs#L13-L202). |
| 6 | **Uniqueness and distinctive use cases** | Purpose-built local-privacy Pi-only merchant POS combining dual memo/micro-tag deterministic matching, real-time Mainnet phishing/dust quarantine, and zero-request offline browser WebCrypto receipt verification with 1-byte tamper testing. |

---

## Quick Start

### 1. SoloHost (Recommended for Pi Desktop)
Paste `solohost/docker-compose.yml` and `solohost/config_options.yml` into Pi Desktop SoloHost, set your public `MERCHANT_ADDRESS` (`G...`) and `STORE_NAME`, and launch on local port `18430`.

### 2. Local Node.js 22 (Zero `npm install` Required)
```sh
# Standard local counter mode
PORT=18430 DATA_DIR=./data npm start

# Zero-login Preview Mode (Live Mainnet Read-Only + isolated Simulated Checkout)
PREVIEW_MODE=true PORT=18430 DATA_DIR=./data npm start
```
Open `http://127.0.0.1:18430`.

### 3. Local Docker
```sh
docker build -t ghcr.io/crypto-mma/cleartill:v1.0.0 .
docker run -d --name cleartill \
  -p 127.0.0.1:18430:8080 \
  -v cleartill_data:/data \
  -e STORE_NAME="Roastery Counter #1" \
  ghcr.io/crypto-mma/cleartill:v1.0.0
```

---

## Measured Benchmarks (`make bench`)

Reproduce at any time with `make verify` (runs unit/API tests, hygiene lint, and live + simulated benchmarks). Exact raw measurements are committed in [`bench/results.json`](bench/results.json) and [`bench/baseline.md`](bench/baseline.md):

| Benchmark Suite | Scope | Measured Result |
|---|---|---|
| **Live Pi Mainnet Horizon** (`api.mainnet.minepi.com`) | `n = 20` real HTTPS requests (`/payments?limit=5&order=desc` + `/transactions/{hash}`) | **20 / 20 succeeded (0 fail)**, **p50 = 789.28 ms**, **p95 = 869.8 ms**, observed `memo_type: none` = 100%, dust = 1 |
| **Deterministic Checkout Replay** (`SIMULATED`, isolated `sim_*` tables) | `n = 100` scenarios across all 10 categories (Mode A, Mode B micro-tag, split top-up, overpaid, multi-op tx, duplicate replay, unmatched fake/partial, +5m late grace, blank memo, dust/spam quarantine) | **100 / 100 passed (100%)**, **0 / 100 false approvals (0%)**, **p50 = 0.43 ms**, **p95 = 1.31 ms**, 50/50 receipts SHA-256 verified |

---

## Honest Operational Limitations

1. **SoloHost Remote v0.6.4 Single-Device Pairing:** SoloHost Remote pairs one mobile device at a time; ClearTill is intentionally designed and positioned as a **Single-Counter / Solo-Operator Mobile Register**, not a multi-cashier cloud franchise POS.
2. **Direct Pi Wallet Payments Only:** Customers must send directly from Pi Wallet rather than centralized exchange (CEX) withdrawals, because exchange withdrawal fees alter the exact stroop amount required for Mode B micro-tag matching.
3. **Public Horizon API Dependency:** Real-time automatic verification requires reachability to the configured Pi Mainnet Horizon endpoint (`https://api.mainnet.minepi.com` by default). During rate-limiting or outages, ClearTill explicitly shows a `HORIZON DEGRADED` alert banner with exponential backoff and never fabricates payment approval.
4. **99-Slot Micro-Tag Window per Identical Base Amount:** Within a single active + 30-minute cooldown window, up to 99 concurrent orders can share the exact same base Pi price (`+0.0001` to `+0.0099 Pi`). Beyond 99 identical concurrent base prices in 30 minutes, the cashier adjusts the base price slightly or relies on expired cooldown slots releasing automatically.
