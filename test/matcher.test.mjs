import assert from 'node:assert/strict';
import test from 'node:test';

import { openDatabase } from '../src/db.mjs';
import {
  confirmLatePayment,
  createOrder,
  expireStaleOrders,
  getOrderWithPayments,
  linkUnmatchedToOrder,
  listOrders,
  listQuarantinedEvents,
  listUnmatchedEvents,
  reconcilePayment,
  recordOrderRefundNote
} from '../src/matcher.mjs';
import { verifyReceiptBundle } from '../src/receipt.mjs';
import { DEMO_MERCHANT_ADDRESS } from '../src/strkey.mjs';
import { parsePiToStroops } from '../src/stroops.mjs';
import { buildZReport, formatZReportCsv } from '../src/zreport.mjs';

const T0 = Date.parse('2026-12-13T01:00:00.000Z');
const M = DEMO_MERCHANT_ADDRESS;

test('matcher: enforces minimum order 0.01 Pi and active + 30m cooldown unique micro-tag lock', () => {
  const db = openDatabase(':memory:');
  try {
    assert.throws(
      () => createOrder(db, { lane: 'live', baseAmountPi: '0.009', merchantAddress: M, nowMs: T0 }),
      /Minimum order amount/
    );

    const seenExpected = new Set();
    for (let i = 0; i < 99; i += 1) {
      const ord = createOrder(db, {
        lane: 'live',
        baseAmountPi: '5.00',
        merchantAddress: M,
        timeoutMinutes: 15,
        nowMs: T0 + i
      });
      assert.equal(seenExpected.has(ord.expectedAmountStroops), false);
      seenExpected.add(ord.expectedAmountStroops);
    }

    // 100th order at exact same base amount within active+30m window must fail with 409
    assert.throws(
      () => createOrder(db, { lane: 'live', baseAmountPi: '5.00', merchantAddress: M, nowMs: T0 + 1000 }),
      /All 99 unique micro-tag slots/
    );

    // Even 10 minutes after expiry (still inside 30m cooldown), slots remain locked
    const duringCooldownMs = T0 + 25 * 60 * 1000;
    expireStaleOrders(db, { lane: 'live', nowMs: duringCooldownMs });
    assert.throws(
      () => createOrder(db, { lane: 'live', baseAmountPi: '5.00', merchantAddress: M, nowMs: duringCooldownMs }),
      /All 99 unique micro-tag slots/
    );

    // 31 minutes after expiry -> cooldown released -> slot can be allocated again
    const afterCooldownMs = T0 + 47 * 60 * 1000;
    const fresh = createOrder(db, { lane: 'live', baseAmountPi: '5.00', merchantAddress: M, nowMs: afterCooldownMs });
    assert.equal(fresh.status, 'PENDING');
  } finally {
    db.close();
  }
});

test('matcher: Mode A underpaid + 1:N split top-up + overpaid + duplicate replay block', () => {
  const db = openDatabase(':memory:');
  try {
    const ord = createOrder(db, { lane: 'live', baseAmountPi: '10.00', merchantAddress: M, nowMs: T0 });
    const expected = BigInt(ord.expectedAmountStroops);
    const firstPart = parsePiToStroops('4.00');
    const secondPart = expected - firstPart;

    // 1st partial tx -> UNDERPAID
    const r1 = reconcilePayment(db, {
      lane: 'live',
      payment: {
        txHash: '1'.repeat(64),
        opId: 'op1',
        toAddress: M,
        amountStroops: firstPart,
        memoType: 'text',
        memo: ord.orderMemo.toLowerCase(), // case-insensitive
        createdAtUtc: new Date(T0 + 5000).toISOString(),
        createdAtMs: T0 + 5000
      },
      nowMs: T0 + 5000
    });
    assert.equal(r1.status, 'UNDERPAID');
    assert.equal(r1.remainingStroops, secondPart);

    // Replay same (tx_hash, op_id) -> globally blocked
    const dup = reconcilePayment(db, {
      lane: 'live',
      payment: {
        txHash: '1'.repeat(64),
        opId: 'op1',
        toAddress: M,
        amountStroops: firstPart,
        memoType: 'text',
        memo: ord.orderMemo,
        createdAtUtc: new Date(T0 + 6000).toISOString(),
        createdAtMs: T0 + 6000
      },
      nowMs: T0 + 6000
    });
    assert.equal(dup.action, 'DUPLICATE_REPLAY_BLOCKED');

    // 2nd split top-up tx -> PAID with 2 order_payments rows & verifiable SHA-256 receipt
    const r2 = reconcilePayment(db, {
      lane: 'live',
      payment: {
        txHash: '2'.repeat(64),
        opId: 'op2',
        toAddress: M,
        amountStroops: secondPart,
        memoType: 'text',
        memo: ord.orderMemo,
        createdAtUtc: new Date(T0 + 10_000).toISOString(),
        createdAtMs: T0 + 10_000
      },
      nowMs: T0 + 10_000
    });
    assert.equal(r2.status, 'PAID');
    const settled = getOrderWithPayments(db, { lane: 'live', orderId: ord.id });
    assert.equal(settled.payments.length, 2);
    assert.equal(verifyReceiptBundle(settled.receiptBundle).valid, true);

    // 3rd extra tx with same memo -> OVERPAID with change_due_stroops
    const extra = parsePiToStroops('0.25');
    const r3 = reconcilePayment(db, {
      lane: 'live',
      payment: {
        txHash: '3'.repeat(64),
        opId: 'op3',
        toAddress: M,
        amountStroops: extra,
        memoType: 'text',
        memo: ord.orderMemo,
        createdAtUtc: new Date(T0 + 15_000).toISOString(),
        createdAtMs: T0 + 15_000
      },
      nowMs: T0 + 15_000
    });
    assert.equal(r3.status, 'OVERPAID');
    assert.equal(r3.changeDueStroops, extra);
  } finally {
    db.close();
  }
});

test('matcher: Mode B no-memo, blank text memo, multi-op tx, and unmatched manual linking', () => {
  const db = openDatabase(':memory:');
  try {
    const ord1 = createOrder(db, { lane: 'live', baseAmountPi: '2.00', merchantAddress: M, nowMs: T0 });
    const ord2 = createOrder(db, { lane: 'live', baseAmountPi: '2.00', merchantAddress: M, nowMs: T0 + 100 });
    const sharedTx = 'a'.repeat(64);

    // Same tx_hash with 2 distinct op_ids, one none memo and one blank text memo "   "
    const m1 = reconcilePayment(db, {
      lane: 'live',
      payment: {
        txHash: sharedTx,
        opId: '1001',
        toAddress: M,
        amountStroops: BigInt(ord1.expectedAmountStroops),
        memoType: 'none',
        memo: '',
        createdAtUtc: new Date(T0 + 2000).toISOString(),
        createdAtMs: T0 + 2000
      },
      nowMs: T0 + 2000
    });
    const m2 = reconcilePayment(db, {
      lane: 'live',
      payment: {
        txHash: sharedTx,
        opId: '1002',
        toAddress: M,
        amountStroops: BigInt(ord2.expectedAmountStroops),
        memoType: 'text',
        memo: '   ',
        createdAtUtc: new Date(T0 + 2000).toISOString(),
        createdAtMs: T0 + 2000
      },
      nowMs: T0 + 2000
    });
    assert.equal(m1.status, 'PAID');
    assert.equal(m1.matchMode, 'MODE_B_MICRO_TAG');
    assert.equal(m2.status, 'PAID');
    assert.equal(m2.matchMode, 'MODE_B_MICRO_TAG');

    // Mode B partial/mismatched payment NEVER auto-binds to an open order
    const ord3 = createOrder(db, { lane: 'live', baseAmountPi: '4.00', merchantAddress: M, nowMs: T0 + 3000 });
    const partialRes = reconcilePayment(db, {
      lane: 'live',
      payment: {
        txHash: 'b'.repeat(64),
        opId: '1003',
        toAddress: M,
        amountStroops: parsePiToStroops('3.99'),
        memoType: 'none',
        memo: '',
        createdAtUtc: new Date(T0 + 4000).toISOString(),
        createdAtMs: T0 + 4000
      },
      nowMs: T0 + 4000
    });
    assert.equal(partialRes.action, 'UNMATCHED');
    assert.equal(getOrderWithPayments(db, { lane: 'live', orderId: ord3.id }).status, 'PENDING');

    // Merchant manually links unmatched payment to ord3 -> becomes UNDERPAID
    const unmatched = listUnmatchedEvents(db, { lane: 'live' });
    assert.equal(unmatched.length, 1);
    const linked = linkUnmatchedToOrder(db, {
      lane: 'live',
      unmatchedId: unmatched[0].id,
      orderId: ord3.id,
      nowMs: T0 + 5000
    });
    assert.equal(linked.status, 'UNDERPAID');
  } finally {
    db.close();
  }
});

test('matcher: +5m late grace window, historical tx guard, dust/spam quarantine, and live vs sim Z-report isolation', () => {
  const db = openDatabase(':memory:');
  try {
    const ordLateConfirm = createOrder(db, { lane: 'live', baseAmountPi: '5.00', merchantAddress: M, timeoutMinutes: 15, nowMs: T0 });
    const ordLateRefund = createOrder(db, { lane: 'live', baseAmountPi: '6.00', merchantAddress: M, timeoutMinutes: 15, nowMs: T0 + 100 });

    // Historical tx (-30s before order creation) -> rejected to unmatched
    const hist = reconcilePayment(db, {
      lane: 'live',
      payment: {
        txHash: 'c'.repeat(64),
        opId: '2001',
        toAddress: M,
        amountStroops: BigInt(ordLateConfirm.expectedAmountStroops),
        memoType: 'text',
        memo: ordLateConfirm.orderMemo,
        createdAtUtc: new Date(T0 - 30_000).toISOString(),
        createdAtMs: T0 - 30_000
      },
      nowMs: T0
    });
    assert.equal(hist.action, 'UNMATCHED');
    assert.equal(hist.reason, 'HISTORICAL_TX_BEFORE_ORDER');

    // Payment at +15m04s -> LATE_PAYMENT_REVIEW (never silently auto-approved)
    const lateMs = ordLateConfirm.expiresAtMs + 4000;
    const lateRes1 = reconcilePayment(db, {
      lane: 'live',
      payment: {
        txHash: 'd'.repeat(64),
        opId: '2002',
        toAddress: M,
        amountStroops: BigInt(ordLateConfirm.expectedAmountStroops),
        memoType: 'text',
        memo: ordLateConfirm.orderMemo,
        createdAtUtc: new Date(lateMs).toISOString(),
        createdAtMs: lateMs
      },
      nowMs: lateMs
    });
    assert.equal(lateRes1.action, 'LATE_PAYMENT_REVIEW');
    assert.equal(getOrderWithPayments(db, { lane: 'live', orderId: ordLateConfirm.id }).status, 'LATE_PAYMENT_REVIEW');

    // Merchant confirms late payment -> promoted to PAID with valid receipt
    const confirmed = confirmLatePayment(db, { lane: 'live', orderId: ordLateConfirm.id, nowMs: lateMs + 1000 });
    assert.equal(confirmed.status, 'PAID');
    assert.ok(confirmed.receiptSha256);

    // Second late payment -> merchant records refund note
    reconcilePayment(db, {
      lane: 'live',
      payment: {
        txHash: 'e'.repeat(64),
        opId: '2003',
        toAddress: M,
        amountStroops: BigInt(ordLateRefund.expectedAmountStroops),
        memoType: 'none',
        memo: '',
        createdAtUtc: new Date(lateMs).toISOString(),
        createdAtMs: lateMs
      },
      nowMs: lateMs
    });
    const refunded = recordOrderRefundNote(db, { lane: 'live', orderId: ordLateRefund.id, note: 'Returned in person' });
    assert.equal(refunded.status, 'REFUNDED');

    // Dust & spam quarantine -> 0 revenue impact
    const dust = reconcilePayment(db, {
      lane: 'live',
      payment: {
        txHash: 'f'.repeat(64),
        opId: '2004',
        toAddress: M,
        amountStroops: parsePiToStroops('0.0003140'),
        memoType: 'none',
        memo: '',
        createdAtUtc: new Date(T0 + 5000).toISOString(),
        createdAtMs: T0 + 5000
      },
      nowMs: T0 + 5000
    });
    assert.equal(dust.action, 'QUARANTINED');
    assert.equal(dust.reason, 'DUST_AMOUNT');

    const spam = reconcilePayment(db, {
      lane: 'live',
      payment: {
        txHash: '9'.repeat(64),
        opId: '2005',
        toAddress: M,
        amountStroops: parsePiToStroops('1.00'),
        memoType: 'text',
        memo: '1Pi=314159$ https://airdrop-scam.xyz',
        createdAtUtc: new Date(T0 + 6000).toISOString(),
        createdAtMs: T0 + 6000
      },
      nowMs: T0 + 6000
    });
    assert.equal(spam.action, 'QUARANTINED');
    assert.equal(spam.reason, 'SPAM_MEMO');
    assert.equal(listQuarantinedEvents(db, { lane: 'live' }).length, 2);

    // Add simulated order in sim_* tables -> must NEVER bleed into live Z-report or live orders
    const simOrd = createOrder(db, { lane: 'sim', sessionId: 'sess_1', baseAmountPi: '99.00', merchantAddress: M, nowMs: T0 });
    reconcilePayment(db, {
      lane: 'sim',
      sessionId: 'sess_1',
      payment: {
        txHash: '8'.repeat(64),
        opId: '3001',
        toAddress: M,
        amountStroops: BigInt(simOrd.expectedAmountStroops),
        memoType: 'text',
        memo: simOrd.orderMemo,
        createdAtUtc: new Date(T0 + 2000).toISOString(),
        createdAtMs: T0 + 2000
      },
      nowMs: T0 + 2000
    });

    assert.equal(listOrders(db, { lane: 'live' }).length, 2);
    const liveZ = buildZReport(db, { lane: 'live', date: '2026-12-13' });
    const simZ = buildZReport(db, { lane: 'sim', sessionId: 'sess_1', date: '2026-12-13' });
    assert.equal(liveZ.summary.settledCount, 1);
    assert.equal(liveZ.summary.grossPaidStroops, ordLateConfirm.expectedAmountStroops);
    assert.equal(liveZ.summary.quarantinedCount, 2);
    assert.equal(simZ.summary.settledCount, 1);
    assert.equal(simZ.summary.grossPaidStroops, simOrd.expectedAmountStroops);

    const csv = formatZReportCsv(liveZ);
    assert.ok(csv.startsWith('date_utc,ledger_mode,order_id'));
    assert.ok(csv.includes('LIVE_MAINNET'));
    assert.equal(csv.includes('SIMULATED'), false);
  } finally {
    db.close();
  }
});
