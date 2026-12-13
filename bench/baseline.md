# ClearTill v1.0.0 Measured Benchmark Baseline

- **Measured At (UTC):** `2026-12-13T01:54:16.989Z`
- **Node.js Runtime:** `v22.23.5`
- **Command:** `make bench` (`node bench/run-bench.mjs`)

## 1. Live Pi Mainnet Payment Census (n=1185, Paginated Read-Only)

Paginated cursor walk against `https://api.mainnet.minepi.com/payments?order=desc&limit=200&join=transactions`:

| Metric | Measured Value |
|---|---|
| Ledger Range | `30238678` to `30238707` |
| UTC Window | `2026-12-13T01:51:44Z` to `2026-12-13T01:54:09Z` |
| Pages Fetched / Failures | 6 / 0 |
| Unique Native Payments Sampled | **1185** |
| No-Memo Payments (`memo_type: none` or blank) | **1097** (**92.57%**) |
| Memo-Present Payments | **88** (**7.43%**) |
| Dust Payments (<= 0.001 Pi) | 26 |
| Phishing Spam Memos | 0 |
| Multi-Operation Transactions | 425 |
| Page Fetch Latency p50 / p95 | **219.77 ms** / **692.63 ms** |
| Page Fetch Latency Min / Max | 195.51 ms / 692.63 ms |

Note: Mainnet memo usage and dust activity vary by time of day, regional wallet traffic, and exchange batch sweeps. This census records the exact ledger window sampled at benchmark runtime rather than a universal constant.

## 2. Deterministic 100-Scenario Checkout Replay (SIMULATED)

All 100 scenarios run in isolated in-memory SQLite `sim_*` tables using integer stroop arithmetic and offline SHA-256 receipt generation/verification:

| Metric | Measured Value |
|---|---|
| Total Scenarios | 100 |
| Scenarios Passed | **100 / 100 (100%)** |
| False Approvals (Fake / Underpaid / Duplicate / Spam) | **0 / 100 (0%)** |
| Receipts Generated & SHA-256 Verified | 50 |
| Reconciliation + Receipt Latency p50 | **0.39 ms** |
| Reconciliation + Receipt Latency p95 | **1.07 ms** |
| Max Scenario Latency | 14.34 ms |

### Category Breakdown

| Category | Count | Passed | False Approvals |
|---|---:|---:|---:|
| `1_mode_a_normal_memo` | 10 | 10/10 | 0 |
| `2_mode_b_no_memo_micro_tag` | 10 | 10/10 | 0 |
| `3_underpaid_split_topup` | 10 | 10/10 | 0 |
| `4_overpaid_change_due` | 10 | 10/10 | 0 |
| `5_multi_op_same_tx` | 10 | 10/10 | 0 |
| `6_duplicate_replay_blocked` | 10 | 10/10 | 0 |
| `7_fake_txid_blocked` | 10 | 10/10 | 0 |
| `8_expiry_plus5m_late_grace` | 10 | 10/10 | 0 |
| `9_blank_text_memo_mode_b` | 10 | 10/10 | 0 |
| `10_dust_and_spam_quarantined` | 10 | 10/10 | 0 |
