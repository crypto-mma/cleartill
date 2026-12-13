# ClearTill Benchmark Suite

Run with:

```sh
make bench
```

The harness executes two strictly separated measurements and writes machine-readable JSON to `bench/results.json` plus a Markdown report to `bench/baseline.md`:

1. **Live Pi Mainnet Horizon Benchmark (`n=20`, Read-Only):**
   Queries `https://api.mainnet.minepi.com/payments?limit=5&order=desc` and resolves `/transactions/{hash}` memos without cache reuse across iterations. Records real `p50_ms`, `p95_ms`, success/failure counts, observed `memo_type: none` percentage, phishing spam memo count, dust payment count (`<= 0.001 Pi`), and multi-operation transaction count.
2. **Deterministic Checkout Replay (`n=100`, `SIMULATED`):**
   Replays 100 scenarios across all 10 checkout edge-case categories in isolated SQLite `sim_*` tables:
   - Mode A exact memo match
   - Mode B no-memo 4-digit micro-tag match
   - Underpaid + 1:N split top-up settlement
   - Overpaid with exact change due calculation
   - Multi-operation single transaction (`(tx_hash, op_id)` separation)
   - Duplicate `(tx_hash, op_id)` replay attack block
   - Unverified / mismatched no-memo payment isolation
   - Expiry boundary +5 minute `LATE_PAYMENT_REVIEW` grace window
   - Blank text memo (`"   "`) normalized to Mode B
   - `<= 0.001 Pi` dust and `1Pi=314159$` URL phishing spam quarantine

All live metrics and simulated metrics are explicitly separated and never blended.
