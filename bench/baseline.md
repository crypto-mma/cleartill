# ClearTill v1.0.0 Measured Benchmark Baseline

- **Measured At (UTC):** `2026-12-13T01:36:51.268Z`
- **Node.js Runtime:** `v22.23.5`
- **Command:** `make bench` (`node bench/run-bench.mjs`)

## 1. Live Pi Mainnet Horizon Benchmark (n=20, Read-Only)

Real HTTP requests against `https://api.mainnet.minepi.com/payments?limit=5&order=desc` plus per-transaction memo lookups (`/transactions/{hash}`):

| Metric | Measured Value |
|---|---|
| Requests / Success / Fail | 20 / 20 / 0 |
| End-to-end Lookup Latency p50 | **789.28 ms** |
| End-to-end Lookup Latency p95 | **869.8 ms** |
| Min / Max Latency | 777.35 ms / 1119.13 ms |
| Unique Native Payments Observed | 9 |
| Observed `memo_type: none` Rate | **100%** (9/9) |
| Observed Phishing Spam Memos | 0 |
| Observed Dust Payments (<= 0.001 Pi) | 1 |
| Observed Multi-Operation Txs | 0 |

## 2. Deterministic 100-Scenario Checkout Replay (SIMULATED)

All 100 scenarios run in isolated in-memory SQLite `sim_*` tables using integer stroop arithmetic and offline SHA-256 receipt generation/verification:

| Metric | Measured Value |
|---|---|
| Total Scenarios | 100 |
| Scenarios Passed | **100 / 100 (100%)** |
| False Approvals (Fake / Underpaid / Duplicate / Spam) | **0 / 100 (0%)** |
| Receipts Generated & SHA-256 Verified | 50 |
| Reconciliation + Receipt Latency p50 | **0.43 ms** |
| Reconciliation + Receipt Latency p95 | **1.31 ms** |
| Max Scenario Latency | 14.8 ms |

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
