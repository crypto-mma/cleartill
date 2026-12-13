# Privacy Policy (ClearTill v1.0.0)

Effective Date: 2026-12-13

## 1. Local-First & Non-Custodial Design
ClearTill is a self-hosted **Goods & Services Merchant / Freelancer POS (Pi-Only Commerce)** register that runs locally inside the operator's Docker or SoloHost environment. All checkout orders, reconciled payment records, unmatched incoming entries, quarantine logs, and daily closing Z-reports are stored locally in the operator's SQLite database (`/data/cleartill.db`).

## 2. Zero-Secret Guarantee
ClearTill never asks for, accepts, transmits, logs, or stores wallet secret seeds (`S...`), private keys, or 12/24-word recovery passphrases. Both the browser interface and the HTTP server actively reject inputs matching secret seeds or mnemonic passphrases.

## 3. External Network Connections
ClearTill makes read-only HTTPS GET requests exclusively to the configured Pi Mainnet Horizon API (`https://api.mainnet.minepi.com` by default) to inspect public incoming payment operations for the merchant's public `G...` receiving address or to verify a transaction hash. ClearTill does not load external fonts, CSS frameworks, analytics trackers, or third-party scripts.

## 4. Preview Mode Session Cookie
When `PREVIEW_MODE=true` is enabled for public demonstration, ClearTill sets a single functional `HttpOnly; SameSite=Lax` cookie (`ct_preview_sid`) to isolate each visitor's simulated checkout tables (`sim_*`). Simulated sessions expire automatically and are purged from temporary storage.

## 5. Offline Receipt Verification
The built-in Verify Receipt tool computes SHA-256 hashes locally in the user's browser using WebCrypto (`crypto.subtle.digest`) with zero outbound network requests.

## 6. Operator Control & Deletion
Because ClearTill stores all operational records locally on the operator's device or named Docker volume (`cleartill_data`), the operator retains full control to export CSV Z-reports, export HTML/JSON receipts, or delete the database volume at any time.
