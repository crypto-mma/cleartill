# ClearTill v1.0.0

**Goods & Services Merchant / Freelancer POS (Pi-Only Commerce)**

**Live Read-Only HTTPS Preview:** [https://cleartill-preview.onrender.com](https://cleartill-preview.onrender.com) (zero login, no Pi wallet secret needed; health check at [`/healthz`](https://cleartill-preview.onrender.com/healthz))

**Demo Video (2:40, 1080p):** [https://youtu.be/Sy8omqpJ2Cc](https://youtu.be/Sy8omqpJ2Cc) (walkthrough of live Mainnet verification, simulated checkout scenarios, offline WebCrypto receipt check, and Z-report closeout)

ClearTill is a self-hosted point-of-sale register, customer receipt issuer, and daily closeout ledger for small shops, cafes, pop-up booths, and solo freelancers accepting Pi on Mainnet. It matches incoming Pi Wallet transfers automatically using read-only Horizon polling, handles both memo-tagged and no-memo payments cleanly with exact integer stroop accounting, issues self-verifying HTML/JSON customer receipts, and closes out the day with a one-click Z-report and CSV export.

- **Non-Custodial & Zero-Secret:** Uses only your public 56-character `G...` Pi receiving address via read-only Horizon queries (`https://api.mainnet.minepi.com`). Secret seeds (`S...`) and recovery passphrases are never requested and are blocked on both browser and server.
- **Single-Counter / Solo-Operator Register:** Built for SoloHost Desktop and SoloHost Remote v0.6.4 single-device pairing, keeping all store records locally in SQLite.
- **Zero External Dependencies:** Pure Node.js 22 built-in modules (`node:http`, `node:sqlite`, `node:crypto`, `node:test`) with zero npm packages, self-hosted WOFF2 fonts, inline SVG icons, and zero external font, CSS, or script CDNs.

### 60-Second Verification Flow

1. Open [https://cleartill-preview.onrender.com](https://cleartill-preview.onrender.com) (runs `PREVIEW_MODE=true` with read-only Pi Mainnet Horizon access and per-session isolated `sim_*` SQLite tables).
2. On **Charge**, expand **Try a test payment** and click **Load live Mainnet sample** (or open **Receipts** and click **Load live Mainnet sample**) to inspect a live Pi Mainnet Horizon payment and render its SHA-256 **Verified on Pi Mainnet** receipt.
3. Run one-click scenarios under **Try a test payment** (**Memo match, paid**, **No-memo match, paid**, **Split top-up**, **Replay blocked**, **Fake TxID blocked**, **Spam and dust kept out**), or tap **Charge** on the keypad to open **Pay QR** and step a simulated order from `Waiting` through `Partly paid` to `Paid` without touching live ledger tables.
4. Open **Receipts** to verify a receipt SHA-256 fingerprint offline in the browser via WebCrypto (`crypto.subtle.digest`) and run **Tamper 1 byte test**, then open **Close out** to inspect the closing Z-report, quarantined payments, and **Export CSV**.

---

## Why I Built ClearTill

Taking Pi at a real counter or on a freelance invoice breaks down in four ordinary, everyday moments:

1. **Busy counter lines and missing memos:** Most customers paying from Pi Wallet scan an address, type the number, and tap Send without opening the optional memo field. In our live Mainnet census below, over 92% of native payments carried no memo at all. When two customers order a 2.25 Pi coffee back to back, a raw wallet history list cannot tell the cashier which transfer paid which cup.
2. **Manual BlockExplorer refreshing and phone-screen confusion:** Without a register watching the merchant's public `G...` address, a cashier ends up refreshing BlockExplorer on a second phone or squinting at a customer's screenshot while the line waits. If a customer accidentally sends 4.00 Pi instead of 5.00 Pi, or sends a few minutes after the register timed out, there is no clean place to track the remaining balance or confirm the late transfer.
3. **Customers asking for a real receipt:** Standard wallet transfers leave no itemized receipt showing the store name, item note, exact stroop total, and verified transaction hashes. ClearTill generates a standalone HTML receipt card and canonical JSON bundle with a SHA-256 fingerprint that anyone can verify offline in the browser later, even without an internet connection.
4. **End-of-day closeout bookkeeping:** At closing time, solo merchants and freelancers still need clean daily totals: how many orders settled, total Pi received, any overpaid change owed back, and a CSV file for bookkeeping without dust transfers or test orders polluting the numbers.

ClearTill stays focused on those four counter jobs: create a slip with a unique 4-digit micro-tag (`+0.0001` to `+0.0099 Pi`) and optional `CT-XXXX` memo, confirm settlement against Pi Mainnet Horizon, hand over an offline-verifiable receipt, and export the daily Z-report.

---

## Counter Workflow & Architecture

```text
[1. One-Time Public Address Setup]
   Merchant enters ONLY their public 56-char G... address and store name
        |
        v
[2. Checkout Slip Creation (0.01 Pi to 100B Pi)]
   SQLite BEGIN IMMEDIATE allocates a unique CT-XXXX memo + collision-free 4-digit micro-tag
   (+0.0001 to +0.0099 Pi, locked across active + 30-minute post-expiry cooldown)
   Built-in SVG QR renders raw 56-char G... key + 1-tap Exact Amount & Memo copy tiles
        |
        v
[3. Read-Only Pi Mainnet Horizon Sync]
   Polls /accounts/{G...}/payments?order=desc&limit=50 + cached /transactions/{hash}
   Filters: type==="payment" && asset_type==="native" && to===G... && transaction_successful
   Outage guard: HTTP 429/5xx/network errors show "Pi Mainnet sync is paused" banner + exp backoff
   Matches incoming payments BEFORE expiring stale orders so outage recoveries settle cleanly
        |
        v
[4. Dual Deterministic Settlement Engine (Integer BigInt Stroops)]
   - Idempotent poller check on UNIQUE(tx_hash, op_id) supports multi-op txs without false alerts
   - Recipient check enforces payment toAddress === order.merchant_address
   - Mode A (CT-XXXX memo): supports 1:N split top-ups (UNDERPAID -> PAID / OVERPAID)
   - Mode B (no memo / blank text memo): exact expected_amount_stroops match (including outage recovery)
   - Time bounds (Horizon UTC): [created_at - 10s, expires_at] + 5-min LATE_PAYMENT_REVIEW grace
   - Unmatched & Quarantined queues: dust/spam stays out of revenue; false-positive spam can be
     promoted to Unmatched Queue and manually linked to an order
        |
        v
[5. Customer Receipts & End-of-Day Z-Report]
   - Canonical sorted-key JSON + SHA-256 fingerprint + standalone printable HTML Receipt Card
   - Browser Receipts tab checks SHA-256 via WebCrypto (crypto.subtle.digest) with 0 requests
   - Close out daily Z-Report & CSV export with strict LIVE vs SIMULATED table separation
```

---

## Official Pi Next Hackathon 2026 Judgment Criteria Mapping

| # | Official Judgment Criterion | Verified Implementation Evidence |
|---|---|---|
| 1 | **Alignment with Mainnet Listing Guidelines & SoloHost** | Pinned image `ghcr.io/crypto-mma/cleartill:v1.0.0`, `pi.ui.primary: "true"`, port `18430`, named volume `cleartill_data:/data`, zero colons in defaults, `/healthz` healthcheck in [`solohost/docker-compose.yml`](solohost/docker-compose.yml#L1-L30); quoted string defaults and schema-validated fields in [`solohost/config_options.yml`](solohost/config_options.yml#L1-L47); mode-split CSP (`font-src 'self'`, omitting `frame-ancestors` in SoloHost mode and setting `frame-ancestors 'self'` in Preview Mode, without `X-Frame-Options: DENY`) in [`src/server.mjs`](src/server.mjs#L63-L77); self-hosted WOFF2 fonts and local tokens in [`public/styles.css`](public/styles.css#L1-L36); MIT [`LICENSE`](LICENSE), [`PRIVACY.md`](PRIVACY.md), [`TERMS.md`](TERMS.md), and live `/privacy` & `/terms` routes. |
| 2 | **Pi utility and alignment with ecosystem needs** | Solves everyday Pi Mainnet counter checkout friction (no-memo transfers, split top-ups, late arrivals, receipt disputes, dust/spam clutter) via the dual matcher in [`src/matcher.mjs`](src/matcher.mjs#L407-L731), Pi Wallet raw `G...` SVG QR in [`src/qr.mjs`](src/qr.mjs#L380-L464), and direct Pi Wallet guidance in [`public/index.html`](public/index.html#L274). |
| 3 | **Technical completeness and innovation** | Exact integer BigInt stroop math with 400 validation and supply cap in [`src/stroops.mjs`](src/stroops.mjs#L19-L91); StrKey CRC16-XMODEM & field-aware Zero-Secret Guard in [`src/strkey.mjs`](src/strkey.mjs#L77-L187); physically separated live vs `sim_*` SQLite tables with `UNIQUE(tx_hash, op_id)` in [`src/db.mjs`](src/db.mjs#L1-L184); Horizon outage guard with exponential backoff in [`src/horizon.mjs`](src/horizon.mjs#L188-L242); safe server-reconstructed receipt links & SHA-256 receipts in [`src/receipt.mjs`](src/receipt.mjs#L34-L134); zero-request WebCrypto receipt verifier and 1-byte tamper test in [`public/app.js`](public/app.js#L93-L102) and [`public/app.js`](public/app.js#L904-L1114). |
| 4 | **UI/UX, accessibility, and ease of navigation** | High-contrast "White Receipt, Quiet Counter" POS (`#F2F4F6` canvas / `#FFFFFF` cards & zigzag receipts / `#191B1F` ink / `#1A1B21` primary CTA / `#9A5208` on `#FFF3E3` waiting & micro-tag / `#0B7A45` on `#E7F6EE` verified / `#C7362C` on `#FDECEA` alert), 4 focused tabs (`Charge`, `Orders`, `Receipts`, `Close out`) plus dedicated `Pay QR` checkout slip, inline SVG icons, self-hosted Pretendard Variable & JetBrains Mono fonts, responsive 1440px desktop & 390px SoloHost Remote mobile layout with 44px-56px touch targets and first-paint ISO QR preview in [`public/index.html`](public/index.html) and [`public/styles.css`](public/styles.css), plus first-60-second zero-login preview in [`src/preview.mjs`](src/preview.mjs#L27-L383). |
| 5 | **Long-term utility on the Pi Mainnet blockchain** | Persistent SQLite ledger on Docker named volume (`cleartill_data:/data`), 1:N split top-up tracking, `+5m` late payment confirmation/refund workflow, manual unmatched linking, and quarantine false-positive recovery in [`src/matcher.mjs`](src/matcher.mjs#L733-L998), plus validated daily closing Z-reports and CSV exports in [`src/zreport.mjs`](src/zreport.mjs#L40-L232). |
| 6 | **Uniqueness and distinctive use cases** | Purpose-built local-first Pi merchant register combining dual memo/micro-tag matching for no-memo wallets, manual exception recovery, offline browser WebCrypto receipt verification, and clean daily closeout accounting. |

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

Reproduce at any time with `make verify` (runs unit/API tests, hygiene lint, and live census + simulated replay benchmarks). Raw outputs are saved in [`bench/results.json`](bench/results.json) and [`bench/baseline.md`](bench/baseline.md):

| Benchmark Suite | Scope | Measured Result |
|---|---|---|
| **Live Pi Mainnet Payment Census** (`api.mainnet.minepi.com`) | Paginated cursor walk (`/payments?order=desc&limit=200&join=transactions`) across ledgers `30238678` to `30238707` (`2026-12-13T01:51:44Z` to `2026-12-13T01:54:09Z`), `n = 1,185` unique native payments (6 pages, 0 failures) | **No-memo (`memo_type: none` / blank): 1,097 / 1,185 (92.57%)**, **Memo-present: 88 / 1,185 (7.43%)**, dust (`<= 0.001 Pi`) = **26**, spam memos = **0**, page fetch latency **p50 = 219.77 ms**, **p95 = 692.63 ms** |
| **Deterministic Checkout Replay** (`SIMULATED`, isolated `sim_*` tables) | `n = 100` scenarios across all 10 checkout categories (Mode A, Mode B micro-tag, split top-up, overpaid, multi-op tx, duplicate replay, unmatched partial, +5m late grace, blank memo, dust/spam quarantine) | **100 / 100 passed (100%)**, **0 / 100 false approvals (0%)**, **p50 = 0.39 ms**, **p95 = 1.07 ms**, 50/50 receipts SHA-256 verified |

Note on census variability: Mainnet memo adoption, exchange batch transfers, and dust volume fluctuate by time of day and regional traffic. The `92.57%` no-memo share reflects the exact 30-ledger window sampled above, not a fixed network-wide constant, and shows why ClearTill supports both Mode A memo matching and Mode B no-memo micro-tag matching.

---

## Honest Operational Limitations

1. **SoloHost Remote v0.6.4 Single-Device Pairing:** SoloHost Remote pairs one mobile device at a time; ClearTill is built as a **Single-Counter / Solo-Operator Register**, not a multi-cashier cloud franchise POS.
2. **Direct Pi Wallet Payments Only:** Customers should send directly from Pi Wallet rather than centralized exchange (CEX) withdrawals, because exchange withdrawal fees alter the exact stroop amount required for Mode B micro-tag matching.
3. **Public Horizon API Dependency:** Automatic payment detection depends on reachability to the configured Pi Mainnet Horizon endpoint (`https://api.mainnet.minepi.com` by default). During rate-limiting or outages, ClearTill displays a "Pi Mainnet sync is paused" banner with a **Retry sync now** action and exponential backoff, never fabricates payment approval, and recovers on-time payments automatically once polling resumes.
4. **99-Slot Micro-Tag Window per Identical Base Amount:** Within a single active + 30-minute cooldown window, up to 99 concurrent orders can share the exact same base Pi price (`+0.0001` to `+0.0099 Pi`). Beyond 99 identical concurrent base prices in 30 minutes, the cashier adjusts the base price slightly or waits for expired cooldown slots to release automatically.

---

## Fonts & Licenses

- **ClearTill source code:** MIT License ([`LICENSE`](LICENSE)).
- **Self-hosted UI & monospace fonts (zero external CDNs):**
  - **Pretendard Variable** (Latin & UI subsets in `public/fonts/PretendardVariable.subset.*.woff2`): Copyright (c) 2021, Kil Hyung-jin, licensed under the SIL Open Font License 1.1 ([`public/fonts/OFL-Pretendard.txt`](public/fonts/OFL-Pretendard.txt)).
  - **JetBrains Mono** (Latin variable WOFF2 in `public/fonts/JetBrainsMono-Latin.var.woff2`): Copyright 2020 The JetBrains Mono Project Authors, licensed under the SIL Open Font License 1.1 ([`public/fonts/OFL-JetBrainsMono.txt`](public/fonts/OFL-JetBrainsMono.txt)).
- **Icons:** Inline SVG symbol sprite bundled in [`public/index.html`](public/index.html#L12-L51).
