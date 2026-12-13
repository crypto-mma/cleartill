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
  promoteQuarantinedEvent,
  reconcilePayment,
  recordFakeTxQuarantine,
  recordOrderRefundNote
} from '../src/matcher.mjs';
import { verifyReceiptBundle } from '../src/receipt.mjs';
import { DEMO_MERCHANT_ADDRESS, encodeEd25519PublicKey } from '../src/strkey.mjs';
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

test('matcher: P0-2 poll re-observation idempotency vs different-order replay, P1-1 outage recovery, P1-3 quarantine promote, P2-4 recipient enforcement', () => {
  const db = openDatabase(':memory:');
  const otherMerchant = encodeEd25519PublicKey(new Uint8Array(32).fill(9));
  try {
    // P0-2: Poll re-observation is idempotent (0 DUPLICATE_REPLAY quarantine), different-order replay quarantines
    const ordA = createOrder(db, { lane: 'live', baseAmountPi: '3.00', merchantAddress: M, nowMs: T0 });
    const ordB = createOrder(db, { lane: 'live', baseAmountPi: '3.00', merchantAddress: M, nowMs: T0 + 100 });
    const payA = {
      txHash: '4'.repeat(64),
      opId: '4001',
      toAddress: M,
      amountStroops: BigInt(ordA.expectedAmountStroops),
      memoType: 'text',
      memo: ordA.orderMemo,
      createdAtUtc: new Date(T0 + 5000).toISOString(),
      createdAtMs: T0 + 5000
    };
    const firstMatch = reconcilePayment(db, { lane: 'live', payment: payA, nowMs: T0 + 5000, source: 'poll' });
    assert.equal(firstMatch.action, 'MATCHED');

    const pollAgain = reconcilePayment(db, { lane: 'live', payment: payA, nowMs: T0 + 20_000, source: 'poll' });
    assert.equal(pollAgain.action, 'ALREADY_RECORDED');
    assert.equal(listQuarantinedEvents(db, { lane: 'live' }).length, 0);

    // Explicit replay against DIFFERENT order B -> rejected AND quarantined as DUPLICATE_REPLAY
    const replayB = reconcilePayment(db, {
      lane: 'live',
      payment: { ...payA, memo: ordB.orderMemo },
      nowMs: T0 + 25_000,
      source: 'direct'
    });
    assert.equal(replayB.action, 'DUPLICATE_REPLAY_BLOCKED');
    assert.equal(replayB.quarantined, true);
    assert.equal(listQuarantinedEvents(db, { lane: 'live' }).filter((q) => q.reason === 'DUPLICATE_REPLAY').length, 1);

    // P2-4: Recipient enforcement blocks payments sent to another G... address in Mode A and Mode B
    const wrongToModeA = reconcilePayment(db, {
      lane: 'live',
      payment: {
        txHash: '5'.repeat(64),
        opId: '5001',
        toAddress: otherMerchant,
        amountStroops: BigInt(ordB.expectedAmountStroops),
        memoType: 'text',
        memo: ordB.orderMemo,
        createdAtUtc: new Date(T0 + 6000).toISOString(),
        createdAtMs: T0 + 6000
      },
      nowMs: T0 + 6000
    });
    assert.equal(wrongToModeA.action, 'UNMATCHED');
    assert.equal(wrongToModeA.reason, 'RECIPIENT_MISMATCH');
    assert.equal(getOrderWithPayments(db, { lane: 'live', orderId: ordB.id }).status, 'PENDING');

    const wrongToModeB = reconcilePayment(db, {
      lane: 'live',
      payment: {
        txHash: '5'.repeat(64),
        opId: '5002',
        toAddress: otherMerchant,
        amountStroops: BigInt(ordB.expectedAmountStroops),
        memoType: 'none',
        memo: '',
        createdAtUtc: new Date(T0 + 6500).toISOString(),
        createdAtMs: T0 + 6500
      },
      nowMs: T0 + 6500
    });
    assert.equal(wrongToModeB.action, 'UNMATCHED');
    assert.equal(wrongToModeB.reason, 'RECIPIENT_MISMATCH');
    assert.equal(getOrderWithPayments(db, { lane: 'live', orderId: ordB.id }).status, 'PENDING');

    // P1-1: Mode B recovery for an order already marked EXPIRED during a poller outage
    const ordOutage = createOrder(db, { lane: 'live', baseAmountPi: '7.50', merchantAddress: M, timeoutMinutes: 15, nowMs: T0 + 1000 });
    const outageNow = ordOutage.lateGraceUntilMs + 60_000;
    expireStaleOrders(db, { lane: 'live', nowMs: outageNow });
    assert.equal(getOrderWithPayments(db, { lane: 'live', orderId: ordOutage.id }).status, 'EXPIRED');

    // Payment ledger timestamp was on time (T0 + 3 minutes) -> Mode B recovers EXPIRED order to PAID
    const onTimePayMs = T0 + 3 * 60 * 1000;
    const recovered = reconcilePayment(db, {
      lane: 'live',
      payment: {
        txHash: '6'.repeat(64),
        opId: '6001',
        toAddress: M,
        amountStroops: BigInt(ordOutage.expectedAmountStroops),
        memoType: 'none',
        memo: '',
        createdAtUtc: new Date(onTimePayMs).toISOString(),
        createdAtMs: onTimePayMs
      },
      nowMs: outageNow,
      source: 'poll'
    });
    assert.equal(recovered.action, 'MATCHED');
    assert.equal(recovered.matchMode, 'MODE_B_MICRO_TAG');
    assert.equal(getOrderWithPayments(db, { lane: 'live', orderId: ordOutage.id }).status, 'PAID');

    // P1-3: Promote false-positive SPAM_MEMO quarantine -> Unmatched Queue -> link to order -> PAID
    const ordRecover = createOrder(db, { lane: 'live', baseAmountPi: '4.25', merchantAddress: M, nowMs: outageNow });
    const falseSpamPay = {
      txHash: '7'.repeat(64),
      opId: '7001',
      toAddress: M,
      amountStroops: BigInt(ordRecover.expectedAmountStroops),
      memoType: 'text',
      memo: 'invoice from coffee.app counter',
      createdAtUtc: new Date(outageNow + 1000).toISOString(),
      createdAtMs: outageNow + 1000
    };
    const qRes = reconcilePayment(db, { lane: 'live', payment: falseSpamPay, nowMs: outageNow + 1000 });
    assert.equal(qRes.action, 'QUARANTINED');
    assert.equal(qRes.reason, 'SPAM_MEMO');

    const spamRow = listQuarantinedEvents(db, { lane: 'live' }).find((q) => q.txHash === '7'.repeat(64));
    assert.ok(spamRow);
    const promoted = promoteQuarantinedEvent(db, { lane: 'live', quarantineId: spamRow.id, nowMs: outageNow + 2000 });
    assert.equal(promoted.reason, 'PROMOTED_FROM_QUARANTINE');
    assert.equal(listQuarantinedEvents(db, { lane: 'live' }).some((q) => q.id === spamRow.id), false);

    // Re-polling after promotion does NOT re-quarantine
    const repollAfterPromote = reconcilePayment(db, { lane: 'live', payment: falseSpamPay, nowMs: outageNow + 3000, source: 'poll' });
    assert.equal(repollAfterPromote.action, 'ALREADY_UNMATCHED');

    // Link promoted unmatched payment to ordRecover -> PAID
    const linked = linkUnmatchedToOrder(db, { lane: 'live', unmatchedId: promoted.unmatchedId, orderId: ordRecover.id, nowMs: outageNow + 4000 });
    assert.equal(linked.status, 'PAID');

    // DUPLICATE_REPLAY and FAKE_TXID cannot be promoted
    const dupRow = listQuarantinedEvents(db, { lane: 'live' }).find((q) => q.reason === 'DUPLICATE_REPLAY');
    assert.throws(
      () => promoteQuarantinedEvent(db, { lane: 'live', quarantineId: dupRow.id }),
      (err) => err.statusCode === 409 && err.code === 'QUARANTINE_NOT_PROMOTABLE'
    );
    recordFakeTxQuarantine(db, { lane: 'live', txHash: '0'.repeat(64), nowMs: outageNow + 5000 });
    const fakeRow = listQuarantinedEvents(db, { lane: 'live' }).find((q) => q.reason === 'FAKE_TXID');
    assert.throws(
      () => promoteQuarantinedEvent(db, { lane: 'live', quarantineId: fakeRow.id }),
      (err) => err.statusCode === 409 && err.code === 'QUARANTINE_NOT_PROMOTABLE'
    );

    // P2-3: buildZReport rejects invalid calendar dates and expires stale orders first
    assert.throws(() => buildZReport(db, { lane: 'live', date: '2026-99-99' }), (err) => err.statusCode === 400);
    assert.throws(() => buildZReport(db, { lane: 'live', date: '2026-02-30' }), (err) => err.statusCode === 400);
    const staleOrd = createOrder(db, { lane: 'live', baseAmountPi: '1.50', merchantAddress: M, timeoutMinutes: 1, nowMs: T0 + 5000 });
    assert.equal(staleOrd.status, 'PENDING');
    const zReport = buildZReport(db, { lane: 'live', date: '2026-12-13', nowMs: staleOrd.lateGraceUntilMs + 1000 });
    assert.ok(zReport.summary.expiredCount >= 1);
    assert.equal(getOrderWithPayments(db, { lane: 'live', orderId: staleOrd.id }).status, 'EXPIRED');
  } finally {
    db.close();
  }
});
