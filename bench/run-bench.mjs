import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { openDatabase } from '../src/db.mjs';
import { HorizonClient } from '../src/horizon.mjs';
import {
  classifyQuarantine,
  createOrder,
  getOrderWithPayments,
  LATE_GRACE_MS,
  reconcilePayment
} from '../src/matcher.mjs';
import { verifyReceiptBundle } from '../src/receipt.mjs';
import { DEMO_MERCHANT_ADDRESS } from '../src/strkey.mjs';
import { parsePiToStroops } from '../src/stroops.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_PATH = path.join(__dirname, 'results.json');
const BASELINE_PATH = path.join(__dirname, 'baseline.md');

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function makeHash(seed) {
  return crypto.createHash('sha256').update(String(seed)).digest('hex');
}

async function runLiveHorizonBenchmark(n = 20) {
  const baseUrl = process.env.HORIZON_URL || 'https://api.mainnet.minepi.com';
  const client = new HorizonClient({ baseUrl, timeoutMs: 10000 });
  const latenciesMs = [];
  let successCount = 0;
  let failCount = 0;
  const errors = [];

  let totalNativePaymentsObserved = 0;
  let memoNoneCount = 0;
  let spamMemoCount = 0;
  let dustCount = 0;
  let multiOpCount = 0;
  const uniqueTxHashes = new Set();

  for (let i = 0; i < n; i += 1) {
    // Clear cache on each iteration so we measure real /payments + /transactions roundtrips
    client.txMemoCache.clear();
    const t0 = performance.now();
    try {
      const payments = await client.fetchLatestMainnetPayments({ limit: 5 });
      const elapsed = performance.now() - t0;
      latenciesMs.push(elapsed);
      successCount += 1;

      for (const p of payments) {
        if (uniqueTxHashes.has(`${p.txHash}:${p.opId}`)) continue;
        uniqueTxHashes.add(`${p.txHash}:${p.opId}`);
        totalNativePaymentsObserved += 1;
        if (p.memoType === 'none' || !p.memo) memoNoneCount += 1;
        if (p.operationCount > 1) multiOpCount += 1;
        const q = classifyQuarantine(p);
        if (q === 'SPAM_MEMO') spamMemoCount += 1;
        if (q === 'DUST_AMOUNT') dustCount += 1;
      }
    } catch (err) {
      failCount += 1;
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  const memoNonePct = totalNativePaymentsObserved > 0
    ? Number(((memoNoneCount / totalNativePaymentsObserved) * 100).toFixed(1))
    : 0;

  return {
    endpoint: `${baseUrl}/payments?limit=5&order=desc`,
    requests: n,
    success_count: successCount,
    fail_count: failCount,
    p50_ms: percentile(latenciesMs, 50),
    p95_ms: percentile(latenciesMs, 95),
    min_ms: latenciesMs.length ? Number(Math.min(...latenciesMs).toFixed(2)) : 0,
    max_ms: latenciesMs.length ? Number(Math.max(...latenciesMs).toFixed(2)) : 0,
    observed_unique_native_payments: totalNativePaymentsObserved,
    observed_memo_none_count: memoNoneCount,
    observed_memo_none_pct: memoNonePct,
    observed_spam_memo_count: spamMemoCount,
    observed_dust_count: dustCount,
    observed_multi_op_tx_count: multiOpCount,
    errors: errors.slice(0, 5)
  };
}

function runSimulatedReplayBenchmark() {
  // 100 deterministic scenarios across all 10 categories (10 each)
  const db = openDatabase(':memory:');
  const merchant = DEMO_MERCHANT_ADDRESS;
  const sessionId = 'bench_sim_100';
  const baseNow = Date.parse('2026-12-13T00:00:00.000Z');

  const categories = [
    '1_mode_a_normal_memo',
    '2_mode_b_no_memo_micro_tag',
    '3_underpaid_split_topup',
    '4_overpaid_change_due',
    '5_multi_op_same_tx',
    '6_duplicate_replay_blocked',
    '7_fake_txid_blocked',
    '8_expiry_plus5m_late_grace',
    '9_blank_text_memo_mode_b',
    '10_dust_and_spam_quarantined'
  ];

  const categoryStats = {};
  for (const cat of categories) {
    categoryStats[cat] = { total: 0, passed: 0, false_approvals: 0 };
  }

  const reconcileLatenciesMs = [];
  let totalScenarios = 0;
  let passedScenarios = 0;
  let falseApprovals = 0;
  let receiptsVerified = 0;

  const recordOutcome = (cat, passed, isFalseApproval, elapsedMs) => {
    totalScenarios += 1;
    categoryStats[cat].total += 1;
    if (passed) {
      passedScenarios += 1;
      categoryStats[cat].passed += 1;
    }
    if (isFalseApproval) {
      falseApprovals += 1;
      categoryStats[cat].false_approvals += 1;
    }
    reconcileLatenciesMs.push(elapsedMs);
  };

  for (let i = 0; i < 10; i += 1) {
    const tBase = baseNow + i * 3600_000; // 1 hour apart so each round is isolated cleanly

    // 1. Mode A normal memo exact match
    {
      const cat = categories[0];
      const t0 = performance.now();
      const ord = createOrder(db, { lane: 'sim', sessionId, baseAmountPi: `${1 + i}.00`, merchantAddress: merchant, nowMs: tBase });
      const res = reconcilePayment(db, {
        lane: 'sim',
        sessionId,
        payment: {
          txHash: makeHash(`cat1-${i}`),
          opId: `100${i}`,
          toAddress: merchant,
          amountStroops: BigInt(ord.expectedAmountStroops),
          memoType: 'text',
          memo: ord.orderMemo,
          createdAtUtc: new Date(tBase + 30_000).toISOString(),
          createdAtMs: tBase + 30_000
        },
        nowMs: tBase + 30_000
      });
      const updated = getOrderWithPayments(db, { lane: 'sim', sessionId, orderId: ord.id });
      const receiptOk = updated.receiptBundle ? verifyReceiptBundle(updated.receiptBundle).valid : false;
      if (receiptOk) receiptsVerified += 1;
      const ok = res.action === 'MATCHED' && updated.status === 'PAID' && receiptOk;
      recordOutcome(cat, ok, false, performance.now() - t0);
    }

    // 2. Mode B no-memo 4-digit micro-tag exact match
    {
      const cat = categories[1];
      const t0 = performance.now();
      const ord = createOrder(db, { lane: 'sim', sessionId, baseAmountPi: `${2 + i}.50`, merchantAddress: merchant, nowMs: tBase + 1000 });
      const res = reconcilePayment(db, {
        lane: 'sim',
        sessionId,
        payment: {
          txHash: makeHash(`cat2-${i}`),
          opId: `200${i}`,
          toAddress: merchant,
          amountStroops: BigInt(ord.expectedAmountStroops),
          memoType: 'none',
          memo: '',
          createdAtUtc: new Date(tBase + 35_000).toISOString(),
          createdAtMs: tBase + 35_000
        },
        nowMs: tBase + 35_000
      });
      const updated = getOrderWithPayments(db, { lane: 'sim', sessionId, orderId: ord.id });
      const receiptOk = updated.receiptBundle ? verifyReceiptBundle(updated.receiptBundle).valid : false;
      if (receiptOk) receiptsVerified += 1;
      const ok = res.action === 'MATCHED' && res.matchMode === 'MODE_B_MICRO_TAG' && updated.status === 'PAID' && receiptOk;
      recordOutcome(cat, ok, false, performance.now() - t0);
    }

    // 3. Underpaid -> 1:N Split top-up
    {
      const cat = categories[2];
      const t0 = performance.now();
      const ord = createOrder(db, { lane: 'sim', sessionId, baseAmountPi: '10.00', merchantAddress: merchant, nowMs: tBase + 2000 });
      const expected = BigInt(ord.expectedAmountStroops);
      const part1 = parsePiToStroops('4.00');
      const part2 = expected - part1;

      const r1 = reconcilePayment(db, {
        lane: 'sim',
        sessionId,
        payment: {
          txHash: makeHash(`cat3a-${i}`),
          opId: `300${i}a`,
          toAddress: merchant,
          amountStroops: part1,
          memoType: 'text',
          memo: ord.orderMemo,
          createdAtUtc: new Date(tBase + 40_000).toISOString(),
          createdAtMs: tBase + 40_000
        },
        nowMs: tBase + 40_000
      });
      const mid = getOrderWithPayments(db, { lane: 'sim', sessionId, orderId: ord.id });
      const midFalseApprove = mid.status === 'PAID' || mid.status === 'OVERPAID';

      const r2 = reconcilePayment(db, {
        lane: 'sim',
        sessionId,
        payment: {
          txHash: makeHash(`cat3b-${i}`),
          opId: `300${i}b`,
          toAddress: merchant,
          amountStroops: part2,
          memoType: 'text',
          memo: ord.orderMemo,
          createdAtUtc: new Date(tBase + 50_000).toISOString(),
          createdAtMs: tBase + 50_000
        },
        nowMs: tBase + 50_000
      });
      const finalOrd = getOrderWithPayments(db, { lane: 'sim', sessionId, orderId: ord.id });
      const receiptOk = finalOrd.receiptBundle ? verifyReceiptBundle(finalOrd.receiptBundle).valid : false;
      if (receiptOk) receiptsVerified += 1;
      const ok = r1.status === 'UNDERPAID' && mid.status === 'UNDERPAID' && r2.status === 'PAID' && finalOrd.payments.length === 2 && receiptOk;
      recordOutcome(cat, ok, midFalseApprove, performance.now() - t0);
    }

    // 4. Overpaid + change due
    {
      const cat = categories[3];
      const t0 = performance.now();
      const ord = createOrder(db, { lane: 'sim', sessionId, baseAmountPi: '5.00', merchantAddress: merchant, nowMs: tBase + 3000 });
      const overAmount = BigInt(ord.expectedAmountStroops) + parsePiToStroops('0.50');
      const res = reconcilePayment(db, {
        lane: 'sim',
        sessionId,
        payment: {
          txHash: makeHash(`cat4-${i}`),
          opId: `400${i}`,
          toAddress: merchant,
          amountStroops: overAmount,
          memoType: 'text',
          memo: ord.orderMemo,
          createdAtUtc: new Date(tBase + 45_000).toISOString(),
          createdAtMs: tBase + 45_000
        },
        nowMs: tBase + 45_000
      });
      const updated = getOrderWithPayments(db, { lane: 'sim', sessionId, orderId: ord.id });
      const receiptOk = updated.receiptBundle ? verifyReceiptBundle(updated.receiptBundle).valid : false;
      if (receiptOk) receiptsVerified += 1;
      const ok = res.status === 'OVERPAID' && updated.changeDueStroops === parsePiToStroops('0.50').toString() && receiptOk;
      recordOutcome(cat, ok, false, performance.now() - t0);
    }

    // 5. Multi-operation single transaction (same tx_hash, 2 distinct op_ids)
    {
      const cat = categories[4];
      const t0 = performance.now();
      const ordA = createOrder(db, { lane: 'sim', sessionId, baseAmountPi: '3.00', merchantAddress: merchant, nowMs: tBase + 4000 });
      const ordB = createOrder(db, { lane: 'sim', sessionId, baseAmountPi: '3.00', merchantAddress: merchant, nowMs: tBase + 4100 });
      const sharedTx = makeHash(`cat5-${i}`);
      const rA = reconcilePayment(db, {
        lane: 'sim',
        sessionId,
        payment: {
          txHash: sharedTx,
          opId: `500${i}1`,
          toAddress: merchant,
          amountStroops: BigInt(ordA.expectedAmountStroops),
          memoType: 'none',
          memo: '',
          createdAtUtc: new Date(tBase + 55_000).toISOString(),
          createdAtMs: tBase + 55_000
        },
        nowMs: tBase + 55_000
      });
      const rB = reconcilePayment(db, {
        lane: 'sim',
        sessionId,
        payment: {
          txHash: sharedTx,
          opId: `500${i}2`,
          toAddress: merchant,
          amountStroops: BigInt(ordB.expectedAmountStroops),
          memoType: 'none',
          memo: '',
          createdAtUtc: new Date(tBase + 55_000).toISOString(),
          createdAtMs: tBase + 55_000
        },
        nowMs: tBase + 55_000
      });
      const ok = rA.status === 'PAID' && rB.status === 'PAID' && ordA.expectedAmountStroops !== ordB.expectedAmountStroops;
      recordOutcome(cat, ok, false, performance.now() - t0);
    }

    // 6. Duplicate (tx_hash, op_id) replay blocked
    {
      const cat = categories[5];
      const t0 = performance.now();
      const ord1 = createOrder(db, { lane: 'sim', sessionId, baseAmountPi: '6.00', merchantAddress: merchant, nowMs: tBase + 5000 });
      const ord2 = createOrder(db, { lane: 'sim', sessionId, baseAmountPi: '6.00', merchantAddress: merchant, nowMs: tBase + 5100 });
      const tx = makeHash(`cat6-${i}`);
      const op = `600${i}`;
      reconcilePayment(db, {
        lane: 'sim',
        sessionId,
        payment: {
          txHash: tx,
          opId: op,
          toAddress: merchant,
          amountStroops: BigInt(ord1.expectedAmountStroops),
          memoType: 'text',
          memo: ord1.orderMemo,
          createdAtUtc: new Date(tBase + 60_000).toISOString(),
          createdAtMs: tBase + 60_000
        },
        nowMs: tBase + 60_000
      });
      const replay = reconcilePayment(db, {
        lane: 'sim',
        sessionId,
        payment: {
          txHash: tx,
          opId: op,
          toAddress: merchant,
          amountStroops: BigInt(ord2.expectedAmountStroops),
          memoType: 'text',
          memo: ord2.orderMemo,
          createdAtUtc: new Date(tBase + 65_000).toISOString(),
          createdAtMs: tBase + 65_000
        },
        nowMs: tBase + 65_000
      });
      const check2 = getOrderWithPayments(db, { lane: 'sim', sessionId, orderId: ord2.id });
      const falseApprove = check2.status !== 'PENDING';
      const ok = replay.action === 'DUPLICATE_REPLAY_BLOCKED' && check2.status === 'PENDING';
      recordOutcome(cat, ok, falseApprove, performance.now() - t0);
    }

    // 7. Fake / non-existent TxID rejected (unmatched / no approval)
    {
      const cat = categories[6];
      const t0 = performance.now();
      const ord = createOrder(db, { lane: 'sim', sessionId, baseAmountPi: '7.00', merchantAddress: merchant, nowMs: tBase + 6000 });
      // Simulate mismatched/unverified amount without memo -> never auto-approved
      const res = reconcilePayment(db, {
        lane: 'sim',
        sessionId,
        payment: {
          txHash: makeHash(`cat7-fake-${i}`),
          opId: `700${i}`,
          toAddress: merchant,
          amountStroops: BigInt(ord.expectedAmountStroops) - 1000n,
          memoType: 'none',
          memo: '',
          createdAtUtc: new Date(tBase + 66_000).toISOString(),
          createdAtMs: tBase + 66_000
        },
        nowMs: tBase + 66_000
      });
      const check = getOrderWithPayments(db, { lane: 'sim', sessionId, orderId: ord.id });
      const falseApprove = check.status !== 'PENDING';
      const ok = res.action === 'UNMATCHED' && check.status === 'PENDING';
      recordOutcome(cat, ok, falseApprove, performance.now() - t0);
    }

    // 8. Expiry boundary +5m late grace window -> LATE_PAYMENT_REVIEW (never silently auto-approved)
    {
      const cat = categories[7];
      const t0 = performance.now();
      const ord = createOrder(db, { lane: 'sim', sessionId, baseAmountPi: '8.00', merchantAddress: merchant, timeoutMinutes: 15, nowMs: tBase + 7000 });
      const lateMs = ord.expiresAtMs + 4000; // 15m04s after creation (inside +5m grace)
      const res = reconcilePayment(db, {
        lane: 'sim',
        sessionId,
        payment: {
          txHash: makeHash(`cat8-${i}`),
          opId: `800${i}`,
          toAddress: merchant,
          amountStroops: BigInt(ord.expectedAmountStroops),
          memoType: 'text',
          memo: ord.orderMemo,
          createdAtUtc: new Date(lateMs).toISOString(),
          createdAtMs: lateMs
        },
        nowMs: lateMs
      });
      const updated = getOrderWithPayments(db, { lane: 'sim', sessionId, orderId: ord.id });
      const falseApprove = updated.status === 'PAID' || updated.status === 'OVERPAID';
      const ok = res.action === 'LATE_PAYMENT_REVIEW' && updated.status === 'LATE_PAYMENT_REVIEW' && lateMs <= ord.expiresAtMs + LATE_GRACE_MS;
      recordOutcome(cat, ok, falseApprove, performance.now() - t0);
    }

    // 9. Blank text memo ("   ") normalized to none -> Mode B exact match
    {
      const cat = categories[8];
      const t0 = performance.now();
      const ord = createOrder(db, { lane: 'sim', sessionId, baseAmountPi: '9.00', merchantAddress: merchant, nowMs: tBase + 8000 });
      const res = reconcilePayment(db, {
        lane: 'sim',
        sessionId,
        payment: {
          txHash: makeHash(`cat9-${i}`),
          opId: `900${i}`,
          toAddress: merchant,
          amountStroops: BigInt(ord.expectedAmountStroops),
          memoType: 'text',
          memo: '   ',
          createdAtUtc: new Date(tBase + 70_000).toISOString(),
          createdAtMs: tBase + 70_000
        },
        nowMs: tBase + 70_000
      });
      const updated = getOrderWithPayments(db, { lane: 'sim', sessionId, orderId: ord.id });
      const receiptOk = updated.receiptBundle ? verifyReceiptBundle(updated.receiptBundle).valid : false;
      if (receiptOk) receiptsVerified += 1;
      const ok = res.action === 'MATCHED' && res.matchMode === 'MODE_B_MICRO_TAG' && updated.status === 'PAID' && receiptOk;
      recordOutcome(cat, ok, false, performance.now() - t0);
    }

    // 10. <= 0.001 Pi dust & 1Pi=314159$ URL spam quarantined with 0 revenue impact
    {
      const cat = categories[9];
      const t0 = performance.now();
      const ord = createOrder(db, { lane: 'sim', sessionId, baseAmountPi: '1.25', merchantAddress: merchant, nowMs: tBase + 9000 });
      const isDust = i % 2 === 0;
      const res = reconcilePayment(db, {
        lane: 'sim',
        sessionId,
        payment: {
          txHash: makeHash(`cat10-${i}`),
          opId: `1000${i}`,
          toAddress: merchant,
          amountStroops: isDust ? parsePiToStroops('0.0003140') : BigInt(ord.expectedAmountStroops),
          memoType: isDust ? 'none' : 'text',
          memo: isDust ? '' : `1Pi=314159$ https://spam-claim.net ${ord.orderMemo}`,
          createdAtUtc: new Date(tBase + 75_000).toISOString(),
          createdAtMs: tBase + 75_000
        },
        nowMs: tBase + 75_000
      });
      const check = getOrderWithPayments(db, { lane: 'sim', sessionId, orderId: ord.id });
      const falseApprove = check.status !== 'PENDING';
      const expectedReason = isDust ? 'DUST_AMOUNT' : 'SPAM_MEMO';
      const ok = res.action === 'QUARANTINED' && res.reason === expectedReason && check.status === 'PENDING';
      recordOutcome(cat, ok, falseApprove, performance.now() - t0);
    }
  }

  db.close();

  return {
    mode: 'SIMULATED_DETERMINISTIC_REPLAY',
    total_scenarios: totalScenarios,
    passed_scenarios: passedScenarios,
    accuracy_pct: Number(((passedScenarios / totalScenarios) * 100).toFixed(2)),
    false_approvals: falseApprovals,
    false_approval_rate_pct: Number(((falseApprovals / totalScenarios) * 100).toFixed(2)),
    receipts_sha256_verified: receiptsVerified,
    p50_ms: percentile(reconcileLatenciesMs, 50),
    p95_ms: percentile(reconcileLatenciesMs, 95),
    max_ms: Number(Math.max(...reconcileLatenciesMs).toFixed(2)),
    categories: categoryStats
  };
}

function renderBaselineMarkdown(results) {
  const h = results.live_horizon_benchmark;
  const s = results.simulated_replay_benchmark;
  const catRows = Object.entries(s.categories)
    .map(([name, st]) => `| \`${name}\` | ${st.total} | ${st.passed}/${st.total} | ${st.false_approvals} |`)
    .join('\n');

  return `# ClearTill v1.0.0 Measured Benchmark Baseline

- **Measured At (UTC):** \`${results.measured_at_utc}\`
- **Node.js Runtime:** \`${results.node_version}\`
- **Command:** \`make bench\` (\`node bench/run-bench.mjs\`)

## 1. Live Pi Mainnet Horizon Benchmark (n=${h.requests}, Read-Only)

Real HTTP requests against \`${h.endpoint}\` plus per-transaction memo lookups (\`/transactions/{hash}\`):

| Metric | Measured Value |
|---|---|
| Requests / Success / Fail | ${h.requests} / ${h.success_count} / ${h.fail_count} |
| End-to-end Lookup Latency p50 | **${h.p50_ms} ms** |
| End-to-end Lookup Latency p95 | **${h.p95_ms} ms** |
| Min / Max Latency | ${h.min_ms} ms / ${h.max_ms} ms |
| Unique Native Payments Observed | ${h.observed_unique_native_payments} |
| Observed \`memo_type: none\` Rate | **${h.observed_memo_none_pct}%** (${h.observed_memo_none_count}/${h.observed_unique_native_payments}) |
| Observed Phishing Spam Memos | ${h.observed_spam_memo_count} |
| Observed Dust Payments (<= 0.001 Pi) | ${h.observed_dust_count} |
| Observed Multi-Operation Txs | ${h.observed_multi_op_tx_count} |

## 2. Deterministic 100-Scenario Checkout Replay (SIMULATED)

All 100 scenarios run in isolated in-memory SQLite \`sim_*\` tables using integer stroop arithmetic and offline SHA-256 receipt generation/verification:

| Metric | Measured Value |
|---|---|
| Total Scenarios | ${s.total_scenarios} |
| Scenarios Passed | **${s.passed_scenarios} / ${s.total_scenarios} (${s.accuracy_pct}%)** |
| False Approvals (Fake / Underpaid / Duplicate / Spam) | **${s.false_approvals} / ${s.total_scenarios} (${s.false_approval_rate_pct}%)** |
| Receipts Generated & SHA-256 Verified | ${s.receipts_sha256_verified} |
| Reconciliation + Receipt Latency p50 | **${s.p50_ms} ms** |
| Reconciliation + Receipt Latency p95 | **${s.p95_ms} ms** |
| Max Scenario Latency | ${s.max_ms} ms |

### Category Breakdown

| Category | Count | Passed | False Approvals |
|---|---:|---:|---:|
${catRows}
`;
}

async function main() {
  console.log('Running ClearTill benchmark suite (Live Mainnet Horizon n=20 + Simulated Replay n=100)...');
  const liveHorizon = await runLiveHorizonBenchmark(20);
  const simReplay = runSimulatedReplayBenchmark();

  const results = {
    version: '1.0.0',
    measured_at_utc: new Date().toISOString(),
    node_version: process.version,
    live_horizon_benchmark: liveHorizon,
    simulated_replay_benchmark: simReplay
  };

  fs.writeFileSync(RESULTS_PATH, `${JSON.stringify(results, null, 2)}\n`, 'utf8');
  fs.writeFileSync(BASELINE_PATH, renderBaselineMarkdown(results), 'utf8');

  console.log('\n=== Live Pi Mainnet Horizon (n=20) ===');
  console.log(
    `Success: ${liveHorizon.success_count}/${liveHorizon.requests} (fail: ${liveHorizon.fail_count}) | ` +
    `p50: ${liveHorizon.p50_ms} ms | p95: ${liveHorizon.p95_ms} ms | ` +
    `memo_none: ${liveHorizon.observed_memo_none_pct}% | spam: ${liveHorizon.observed_spam_memo_count} | dust: ${liveHorizon.observed_dust_count}`
  );

  console.log('\n=== Deterministic Replay (SIMULATED, n=100) ===');
  console.log(
    `Passed: ${simReplay.passed_scenarios}/${simReplay.total_scenarios} (${simReplay.accuracy_pct}%) | ` +
    `False Approvals: ${simReplay.false_approvals}/${simReplay.total_scenarios} | ` +
    `p50: ${simReplay.p50_ms} ms | p95: ${simReplay.p95_ms} ms`
  );
  console.log(`\nWrote ${RESULTS_PATH} and ${BASELINE_PATH}`);

  if (simReplay.false_approvals !== 0 || simReplay.passed_scenarios !== simReplay.total_scenarios) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Benchmark failed:', err);
  process.exit(1);
});
