import crypto from 'node:crypto';
import { laneTables } from './db.mjs';
import { normalizeMemo } from './horizon.mjs';
import { buildReceiptBundle } from './receipt.mjs';
import {
  DUST_MAX_STROOPS,
  MAX_ORDER_STROOPS,
  MICRO_TAG_MAX_SLOTS,
  MICRO_TAG_MIN_SLOTS,
  MICRO_TAG_STEP_STROOPS,
  MIN_ORDER_STROOPS,
  formatMicroTag,
  formatStroopsToPi,
  parsePiToStroops,
  sumStroops,
  toStroopsBigInt
} from './stroops.mjs';

export const LATE_GRACE_MS = 5 * 60 * 1000; // +5 minutes late grace review window
export const MICRO_TAG_COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes cooldown after expiry
export const LOWER_BOUND_TOLERANCE_MS = 10 * 1000; // 10 seconds tolerance for Horizon ledger skew

const MEMO_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

const SPAM_PATTERNS = [
  /https?:\/\//i,
  /\bwww\./i,
  /\.(?:net|com|org|io|xyz|app|me)\b/i,
  /314159/
];

export function classifyQuarantine({ amountStroops, memoType, memo }) {
  const stroops = toStroopsBigInt(amountStroops);
  if (stroops <= DUST_MAX_STROOPS) {
    return 'DUST_AMOUNT';
  }
  const normalized = normalizeMemo(memoType, memo);
  if (normalized.memo) {
    for (const pattern of SPAM_PATTERNS) {
      if (pattern.test(normalized.memo)) {
        return 'SPAM_MEMO';
      }
    }
  }
  return null;
}

function generateOrderMemoCandidate() {
  const bytes = crypto.randomBytes(4);
  let suffix = '';
  for (let i = 0; i < 4; i += 1) {
    suffix += MEMO_ALPHABET[bytes[i] % MEMO_ALPHABET.length];
  }
  return `CT-${suffix}`;
}

export function createOrder(db, {
  lane = 'live',
  sessionId = null,
  baseAmountPi,
  itemNote = '',
  merchantAddress,
  storeName = 'ClearTill Counter #1',
  timeoutMinutes = 15,
  nowMs = Date.now(),
  preferredMemo = null
}) {
  const t = laneTables(lane);
  if (t.isSim && !sessionId) {
    throw new Error('sessionId is required for simulated orders');
  }
  if (!merchantAddress) {
    throw new Error('Merchant public address is required to create an order');
  }

  const baseStroops = parsePiToStroops(String(baseAmountPi));
  if (baseStroops < MIN_ORDER_STROOPS) {
    const err = new Error('Minimum order amount is 0.01 Pi (100,000 stroops).');
    err.statusCode = 400;
    err.code = 'MIN_ORDER_AMOUNT';
    throw err;
  }
  if (baseStroops > MAX_ORDER_STROOPS) {
    const err = new Error('Maximum order amount is 100,000,000,000 Pi.');
    err.statusCode = 400;
    err.code = 'MAX_ORDER_AMOUNT';
    throw err;
  }

  const clampedTimeout = Math.max(1, Math.min(120, Number(timeoutMinutes) || 15));
  const expiresAtMs = nowMs + clampedTimeout * 60 * 1000;
  const lateGraceUntilMs = expiresAtMs + LATE_GRACE_MS;
  const cooldownCutoffMs = nowMs - MICRO_TAG_COOLDOWN_MS;

  db.exec('BEGIN IMMEDIATE');
  try {
    const lockedRows = t.isSim
      ? db.prepare(`
          SELECT expected_amount_stroops, order_memo
          FROM sim_orders
          WHERE session_id = ?
            AND (status IN ('PENDING', 'UNDERPAID', 'LATE_PAYMENT_REVIEW') OR expires_at_ms >= ?)
        `).all(sessionId, cooldownCutoffMs)
      : db.prepare(`
          SELECT expected_amount_stroops, order_memo
          FROM orders
          WHERE status IN ('PENDING', 'UNDERPAID', 'LATE_PAYMENT_REVIEW')
             OR expires_at_ms >= ?
        `).all(cooldownCutoffMs);

    const lockedAmounts = new Set(lockedRows.map((r) => String(r.expected_amount_stroops)));
    const lockedMemos = new Set(lockedRows.map((r) => String(r.order_memo).toUpperCase()));

    // Pick unique 4-digit micro-tag (+0.0001 to +0.0099 Pi)
    const startOffset = crypto.randomInt(0, MICRO_TAG_MAX_SLOTS);
    let microTagStroops = null;
    let expectedStroops = null;
    for (let i = 0; i < MICRO_TAG_MAX_SLOTS; i += 1) {
      const slot = ((startOffset + i) % MICRO_TAG_MAX_SLOTS) + MICRO_TAG_MIN_SLOTS;
      const tag = BigInt(slot) * MICRO_TAG_STEP_STROOPS;
      const candidateExpected = baseStroops + tag;
      if (!lockedAmounts.has(candidateExpected.toString())) {
        microTagStroops = tag;
        expectedStroops = candidateExpected;
        break;
      }
    }

    if (microTagStroops === null || expectedStroops === null) {
      const err = new Error('All 99 unique micro-tag slots for this exact amount are active or in 30-minute cooldown. Adjust base amount slightly or wait for cooldown.');
      err.statusCode = 409;
      err.code = 'MICRO_TAG_EXHAUSTED';
      throw err;
    }

    let orderMemo = preferredMemo ? String(preferredMemo).trim().toUpperCase() : null;
    if (orderMemo && lockedMemos.has(orderMemo)) {
      orderMemo = null;
    }
    for (let attempt = 0; attempt < 50 && !orderMemo; attempt += 1) {
      const cand = generateOrderMemoCandidate();
      if (!lockedMemos.has(cand)) {
        orderMemo = cand;
      }
    }
    if (!orderMemo) {
      orderMemo = `CT-${crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 4)}`;
    }

    const orderId = `${lane === 'live' ? 'ord' : 'sim'}_${nowMs}_${crypto.randomBytes(4).toString('hex')}`;
    const cleanNote = String(itemNote || '').trim().slice(0, 140);

    if (t.isSim) {
      db.prepare(`
        INSERT INTO sim_orders (
          id, session_id, order_memo, item_note,
          base_amount_stroops, micro_tag_stroops, expected_amount_stroops, paid_amount_stroops,
          status, match_mode, merchant_address, store_name,
          created_at_ms, expires_at_ms, late_grace_until_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, '0', 'PENDING', NULL, ?, ?, ?, ?, ?)
      `).run(
        orderId,
        sessionId,
        orderMemo,
        cleanNote,
        baseStroops.toString(),
        microTagStroops.toString(),
        expectedStroops.toString(),
        merchantAddress,
        storeName,
        nowMs,
        expiresAtMs,
        lateGraceUntilMs
      );
    } else {
      db.prepare(`
        INSERT INTO orders (
          id, order_memo, item_note,
          base_amount_stroops, micro_tag_stroops, expected_amount_stroops, paid_amount_stroops,
          status, match_mode, merchant_address, store_name,
          created_at_ms, expires_at_ms, late_grace_until_ms
        ) VALUES (?, ?, ?, ?, ?, ?, '0', 'PENDING', NULL, ?, ?, ?, ?, ?)
      `).run(
        orderId,
        orderMemo,
        cleanNote,
        baseStroops.toString(),
        microTagStroops.toString(),
        expectedStroops.toString(),
        merchantAddress,
        storeName,
        nowMs,
        expiresAtMs,
        lateGraceUntilMs
      );
    }

    db.exec('COMMIT');
    return getOrderWithPayments(db, { lane, sessionId, orderId });
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function expireStaleOrders(db, { lane = 'live', sessionId = null, nowMs = Date.now() }) {
  const t = laneTables(lane);
  if (t.isSim) {
    return db.prepare(`
      UPDATE sim_orders
      SET status = 'EXPIRED'
      WHERE session_id = ? AND status = 'PENDING' AND late_grace_until_ms < ?
    `).run(sessionId, nowMs).changes;
  }
  return db.prepare(`
    UPDATE orders
    SET status = 'EXPIRED'
    WHERE status = 'PENDING' AND late_grace_until_ms < ?
  `).run(nowMs).changes;
}

function recordQuarantine(db, t, sessionId, payment, reason, nowMs) {
  if (t.isSim) {
    db.prepare(`
      INSERT OR IGNORE INTO sim_quarantined_events (
        session_id, tx_hash, op_id, from_address, to_address,
        amount_stroops, memo_type, memo, reason,
        created_at_utc, created_at_ms, recorded_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      sessionId,
      payment.txHash,
      payment.opId,
      payment.fromAddress || '',
      payment.toAddress || '',
      toStroopsBigInt(payment.amountStroops).toString(),
      payment.memoType || 'none',
      payment.memo || '',
      reason,
      payment.createdAtUtc,
      payment.createdAtMs,
      nowMs
    );
  } else {
    db.prepare(`
      INSERT OR IGNORE INTO quarantined_events (
        tx_hash, op_id, from_address, to_address,
        amount_stroops, memo_type, memo, reason,
        created_at_utc, created_at_ms, recorded_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      payment.txHash,
      payment.opId,
      payment.fromAddress || '',
      payment.toAddress || '',
      toStroopsBigInt(payment.amountStroops).toString(),
      payment.memoType || 'none',
      payment.memo || '',
      reason,
      payment.createdAtUtc,
      payment.createdAtMs,
      nowMs
    );
  }
}

function recordUnmatched(db, t, sessionId, payment, reason, nowMs) {
  if (t.isSim) {
    db.prepare(`
      INSERT OR IGNORE INTO sim_unmatched_events (
        session_id, tx_hash, op_id, from_address, to_address,
        amount_stroops, memo_type, memo, reason,
        created_at_utc, created_at_ms, status, recorded_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?)
    `).run(
      sessionId,
      payment.txHash,
      payment.opId,
      payment.fromAddress || '',
      payment.toAddress || '',
      toStroopsBigInt(payment.amountStroops).toString(),
      payment.memoType || 'none',
      payment.memo || '',
      reason,
      payment.createdAtUtc,
      payment.createdAtMs,
      nowMs
    );
  } else {
    db.prepare(`
      INSERT OR IGNORE INTO unmatched_events (
        tx_hash, op_id, from_address, to_address,
        amount_stroops, memo_type, memo, reason,
        created_at_utc, created_at_ms, status, recorded_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?)
    `).run(
      payment.txHash,
      payment.opId,
      payment.fromAddress || '',
      payment.toAddress || '',
      toStroopsBigInt(payment.amountStroops).toString(),
      payment.memoType || 'none',
      payment.memo || '',
      reason,
      payment.createdAtUtc,
      payment.createdAtMs,
      nowMs
    );
  }
}

function finalizeOrderTotals(db, { lane, sessionId, orderId, matchMode, forceLateReview = false, nowMs = Date.now() }) {
  const t = laneTables(lane);
  const order = t.isSim
    ? db.prepare('SELECT * FROM sim_orders WHERE session_id = ? AND id = ?').get(sessionId, orderId)
    : db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!order) throw new Error(`Order not found: ${orderId}`);

  const payments = t.isSim
    ? db.prepare('SELECT * FROM sim_order_payments WHERE session_id = ? AND order_id = ? ORDER BY created_at_ms ASC, id ASC').all(sessionId, orderId)
    : db.prepare('SELECT * FROM order_payments WHERE order_id = ? ORDER BY created_at_ms ASC, id ASC').all(orderId);

  const paidStroops = sumStroops(payments.map((p) => p.amount_stroops));
  const expectedStroops = BigInt(order.expected_amount_stroops);

  let nextStatus;
  let settledAtMs = order.settled_at_ms || null;
  let receiptSha256 = order.receipt_sha256 || null;
  let receiptJson = order.receipt_json || null;

  if (forceLateReview) {
    nextStatus = 'LATE_PAYMENT_REVIEW';
  } else if (paidStroops < expectedStroops) {
    nextStatus = 'UNDERPAID';
  } else if (paidStroops === expectedStroops) {
    nextStatus = 'PAID';
    settledAtMs = settledAtMs || nowMs;
  } else {
    nextStatus = 'OVERPAID';
    settledAtMs = settledAtMs || nowMs;
  }

  if (nextStatus === 'PAID' || nextStatus === 'OVERPAID') {
    const bundle = buildReceiptBundle({
      lane,
      order: {
        ...order,
        paid_amount_stroops: paidStroops.toString(),
        status: nextStatus
      },
      payments,
      storeName: order.store_name,
      merchantAddress: order.merchant_address,
      issuedAtUtc: new Date(settledAtMs || nowMs).toISOString()
    });
    receiptSha256 = bundle.receipt_sha256;
    receiptJson = JSON.stringify(bundle);
  }

  if (t.isSim) {
    db.prepare(`
      UPDATE sim_orders
      SET paid_amount_stroops = ?, status = ?, match_mode = COALESCE(?, match_mode),
          settled_at_ms = ?, receipt_sha256 = ?, receipt_json = ?
      WHERE session_id = ? AND id = ?
    `).run(
      paidStroops.toString(),
      nextStatus,
      matchMode,
      settledAtMs,
      receiptSha256,
      receiptJson,
      sessionId,
      orderId
    );
  } else {
    db.prepare(`
      UPDATE orders
      SET paid_amount_stroops = ?, status = ?, match_mode = COALESCE(?, match_mode),
          settled_at_ms = ?, receipt_sha256 = ?, receipt_json = ?
      WHERE id = ?
    `).run(
      paidStroops.toString(),
      nextStatus,
      matchMode,
      settledAtMs,
      receiptSha256,
      receiptJson,
      orderId
    );
  }

  const remainingStroops = expectedStroops > paidStroops ? expectedStroops - paidStroops : 0n;
  const changeDueStroops = paidStroops > expectedStroops ? paidStroops - expectedStroops : 0n;

  return {
    orderId,
    status: nextStatus,
    paidStroops,
    expectedStroops,
    remainingStroops,
    changeDueStroops,
    receiptSha256
  };
}

export function reconcilePayment(db, { lane = 'live', sessionId = null, payment, nowMs = Date.now(), source = 'direct', targetOrderId = null }) {
  const t = laneTables(lane);
  if (t.isSim && !sessionId) {
    throw new Error('sessionId is required for simulated payment reconciliation');
  }

  const normalizedMemo = normalizeMemo(payment.memoType, payment.memo);
  const amountStroops = toStroopsBigInt(payment.amountStroops);
  const createdAtUtc = String(payment.createdAtUtc || new Date(nowMs).toISOString());
  const parsedCreatedMs = Number.isFinite(payment.createdAtMs) ? payment.createdAtMs : Date.parse(createdAtUtc);
  const createdAtMs = Number.isFinite(parsedCreatedMs) ? parsedCreatedMs : nowMs;

  const cleanPayment = {
    txHash: String(payment.txHash),
    opId: String(payment.opId),
    fromAddress: String(payment.fromAddress || ''),
    toAddress: String(payment.toAddress || '').trim(),
    amountStroops,
    memoType: normalizedMemo.memoType,
    memo: normalizedMemo.memo,
    createdAtUtc,
    createdAtMs
  };
  const cleanToUpper = cleanPayment.toAddress.toUpperCase();
  const memoUpper = cleanPayment.memo.trim().toUpperCase();

  db.exec('BEGIN IMMEDIATE');
  try {
    // 1. Global idempotency check on (tx_hash, op_id)
    const existingPayment = t.isSim
      ? db.prepare('SELECT id, order_id FROM sim_order_payments WHERE session_id = ? AND tx_hash = ? AND op_id = ?')
          .get(sessionId, cleanPayment.txHash, cleanPayment.opId)
      : db.prepare('SELECT id, order_id FROM order_payments WHERE tx_hash = ? AND op_id = ?')
          .get(cleanPayment.txHash, cleanPayment.opId);

    if (existingPayment) {
      // Poller re-observing an already-recorded on-chain payment is idempotent (never a replay attack)
      if (source === 'poll') {
        db.exec('COMMIT');
        return {
          action: 'ALREADY_RECORDED',
          duplicate: false,
          existingOrderId: existingPayment.order_id,
          txHash: cleanPayment.txHash,
          opId: cleanPayment.opId
        };
      }

      const existingOrder = t.isSim
        ? db.prepare('SELECT id, order_memo FROM sim_orders WHERE session_id = ? AND id = ?')
            .get(sessionId, existingPayment.order_id)
        : db.prepare('SELECT id, order_memo FROM orders WHERE id = ?')
            .get(existingPayment.order_id);

      const targetsDifferentOrder = Boolean(
        (targetOrderId && targetOrderId !== existingPayment.order_id) ||
        (memoUpper && existingOrder && memoUpper !== String(existingOrder.order_memo || '').toUpperCase())
      );

      if (targetsDifferentOrder) {
        recordQuarantine(db, t, sessionId, cleanPayment, 'DUPLICATE_REPLAY', nowMs);
      }

      db.exec('COMMIT');
      return {
        action: 'DUPLICATE_REPLAY_BLOCKED',
        duplicate: true,
        quarantined: targetsDifferentOrder,
        existingOrderId: existingPayment.order_id,
        txHash: cleanPayment.txHash,
        opId: cleanPayment.opId
      };
    }

    // Check if already in unmatched_events (checked before quarantine so promoted events stay in unmatched queue)
    const existingUnmatched = t.isSim
      ? db.prepare('SELECT id, status FROM sim_unmatched_events WHERE session_id = ? AND tx_hash = ? AND op_id = ?')
          .get(sessionId, cleanPayment.txHash, cleanPayment.opId)
      : db.prepare('SELECT id, status FROM unmatched_events WHERE tx_hash = ? AND op_id = ?')
          .get(cleanPayment.txHash, cleanPayment.opId);

    if (existingUnmatched) {
      db.exec('COMMIT');
      return {
        action: 'ALREADY_UNMATCHED',
        unmatchedId: existingUnmatched.id,
        status: existingUnmatched.status
      };
    }

    // 2. Dust & spam quarantine gate (NEVER match or count in revenue)
    const quarantineReason = classifyQuarantine(cleanPayment);
    if (quarantineReason) {
      recordQuarantine(db, t, sessionId, cleanPayment, quarantineReason, nowMs);
      db.exec('COMMIT');
      return {
        action: 'QUARANTINED',
        reason: quarantineReason,
        txHash: cleanPayment.txHash,
        opId: cleanPayment.opId
      };
    }

    const insertOrderPayment = (orderId, matchMode) => {
      if (t.isSim) {
        db.prepare(`
          INSERT INTO sim_order_payments (
            session_id, order_id, tx_hash, op_id, from_address, to_address,
            amount_stroops, memo_type, memo, match_mode,
            created_at_utc, created_at_ms, recorded_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          sessionId,
          orderId,
          cleanPayment.txHash,
          cleanPayment.opId,
          cleanPayment.fromAddress,
          cleanPayment.toAddress,
          cleanPayment.amountStroops.toString(),
          cleanPayment.memoType,
          cleanPayment.memo,
          matchMode,
          cleanPayment.createdAtUtc,
          cleanPayment.createdAtMs,
          nowMs
        );
      } else {
        db.prepare(`
          INSERT INTO order_payments (
            order_id, tx_hash, op_id, from_address, to_address,
            amount_stroops, memo_type, memo, match_mode,
            created_at_utc, created_at_ms, recorded_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          orderId,
          cleanPayment.txHash,
          cleanPayment.opId,
          cleanPayment.fromAddress,
          cleanPayment.toAddress,
          cleanPayment.amountStroops.toString(),
          cleanPayment.memoType,
          cleanPayment.memo,
          matchMode,
          cleanPayment.createdAtUtc,
          cleanPayment.createdAtMs,
          nowMs
        );
      }
    };

    // 3. Mode A: Exact case-insensitive CT-XXXX order memo match
    if (memoUpper) {
      const memoOrder = t.isSim
        ? db.prepare('SELECT * FROM sim_orders WHERE session_id = ? AND UPPER(order_memo) = ? ORDER BY created_at_ms DESC LIMIT 1')
            .get(sessionId, memoUpper)
        : db.prepare('SELECT * FROM orders WHERE UPPER(order_memo) = ? ORDER BY created_at_ms DESC LIMIT 1')
            .get(memoUpper);

      if (memoOrder) {
        // Explicit recipient enforcement: payment destination must match the order's merchant_address
        if (!cleanToUpper || cleanToUpper !== String(memoOrder.merchant_address || '').trim().toUpperCase()) {
          recordUnmatched(db, t, sessionId, cleanPayment, 'RECIPIENT_MISMATCH', nowMs);
          db.exec('COMMIT');
          return { action: 'UNMATCHED', reason: 'RECIPIENT_MISMATCH' };
        }

        // Lower time bound check (blocks historical txs prior to order creation - 10s)
        if (cleanPayment.createdAtMs < memoOrder.created_at_ms - LOWER_BOUND_TOLERANCE_MS) {
          recordUnmatched(db, t, sessionId, cleanPayment, 'HISTORICAL_TX_BEFORE_ORDER', nowMs);
          db.exec('COMMIT');
          return { action: 'UNMATCHED', reason: 'HISTORICAL_TX_BEFORE_ORDER' };
        }

        if (memoOrder.status === 'CANCELLED' || memoOrder.status === 'REFUNDED') {
          recordUnmatched(db, t, sessionId, cleanPayment, 'ORDER_CLOSED', nowMs);
          db.exec('COMMIT');
          return { action: 'UNMATCHED', reason: 'ORDER_CLOSED' };
        }

        if (cleanPayment.createdAtMs <= memoOrder.expires_at_ms) {
          insertOrderPayment(memoOrder.id, 'MODE_A_MEMO');
          const summary = finalizeOrderTotals(db, {
            lane,
            sessionId,
            orderId: memoOrder.id,
            matchMode: 'MODE_A_MEMO',
            forceLateReview: false,
            nowMs
          });
          db.exec('COMMIT');
          return { action: 'MATCHED', matchMode: 'MODE_A_MEMO', ...summary };
        }

        if (cleanPayment.createdAtMs <= memoOrder.late_grace_until_ms) {
          insertOrderPayment(memoOrder.id, 'MODE_A_LATE_GRACE');
          const summary = finalizeOrderTotals(db, {
            lane,
            sessionId,
            orderId: memoOrder.id,
            matchMode: 'MODE_A_LATE_GRACE',
            forceLateReview: true,
            nowMs
          });
          db.exec('COMMIT');
          return { action: 'LATE_PAYMENT_REVIEW', matchMode: 'MODE_A_LATE_GRACE', ...summary };
        }

        recordUnmatched(db, t, sessionId, cleanPayment, 'EXPIRED_WINDOW', nowMs);
        db.exec('COMMIT');
        return { action: 'UNMATCHED', reason: 'EXPIRED_WINDOW' };
      }

      // Non-empty non-spam memo that does NOT match any order
      recordUnmatched(db, t, sessionId, cleanPayment, 'UNRECOGNIZED_MEMO', nowMs);
      db.exec('COMMIT');
      return { action: 'UNMATCHED', reason: 'UNRECOGNIZED_MEMO' };
    }

    // 4. Mode B: No memo (or normalized blank text memo "") -> ONLY exact expected_amount_stroops + merchant match
    // Includes EXPIRED orders with paid_amount_stroops='0' so on-time/grace payments recover cleanly after outages
    const exactCandidates = cleanToUpper
      ? (t.isSim
        ? db.prepare(`
            SELECT * FROM sim_orders
            WHERE session_id = ?
              AND status IN ('PENDING', 'EXPIRED')
              AND paid_amount_stroops = '0'
              AND UPPER(merchant_address) = ?
              AND expected_amount_stroops = ?
              AND ? >= (created_at_ms - ?)
              AND ? <= late_grace_until_ms
          `).all(sessionId, cleanToUpper, cleanPayment.amountStroops.toString(), cleanPayment.createdAtMs, LOWER_BOUND_TOLERANCE_MS, cleanPayment.createdAtMs)
        : db.prepare(`
            SELECT * FROM orders
            WHERE status IN ('PENDING', 'EXPIRED')
              AND paid_amount_stroops = '0'
              AND UPPER(merchant_address) = ?
              AND expected_amount_stroops = ?
              AND ? >= (created_at_ms - ?)
              AND ? <= late_grace_until_ms
          `).all(cleanToUpper, cleanPayment.amountStroops.toString(), cleanPayment.createdAtMs, LOWER_BOUND_TOLERANCE_MS, cleanPayment.createdAtMs))
      : [];

    if (exactCandidates.length === 1) {
      const order = exactCandidates[0];
      if (cleanPayment.createdAtMs <= order.expires_at_ms) {
        insertOrderPayment(order.id, 'MODE_B_MICRO_TAG');
        const summary = finalizeOrderTotals(db, {
          lane,
          sessionId,
          orderId: order.id,
          matchMode: 'MODE_B_MICRO_TAG',
          forceLateReview: false,
          nowMs
        });
        db.exec('COMMIT');
        return { action: 'MATCHED', matchMode: 'MODE_B_MICRO_TAG', ...summary };
      }

      // Within +5 min late grace window -> LATE_PAYMENT_REVIEW
      insertOrderPayment(order.id, 'MODE_B_LATE_GRACE');
      const summary = finalizeOrderTotals(db, {
        lane,
        sessionId,
        orderId: order.id,
        matchMode: 'MODE_B_LATE_GRACE',
        forceLateReview: true,
        nowMs
      });
      db.exec('COMMIT');
      return { action: 'LATE_PAYMENT_REVIEW', matchMode: 'MODE_B_LATE_GRACE', ...summary };
    }

    // Determine exact reason for unmatched Mode B payment
    const wrongRecipientMatch = t.isSim
      ? db.prepare(`
          SELECT id FROM sim_orders
          WHERE session_id = ?
            AND status IN ('PENDING', 'EXPIRED')
            AND paid_amount_stroops = '0'
            AND expected_amount_stroops = ?
            AND UPPER(merchant_address) != ?
            AND ? >= (created_at_ms - ?)
            AND ? <= late_grace_until_ms
          LIMIT 1
        `).get(sessionId, cleanPayment.amountStroops.toString(), cleanToUpper, cleanPayment.createdAtMs, LOWER_BOUND_TOLERANCE_MS, cleanPayment.createdAtMs)
      : db.prepare(`
          SELECT id FROM orders
          WHERE status IN ('PENDING', 'EXPIRED')
            AND paid_amount_stroops = '0'
            AND expected_amount_stroops = ?
            AND UPPER(merchant_address) != ?
            AND ? >= (created_at_ms - ?)
            AND ? <= late_grace_until_ms
          LIMIT 1
        `).get(cleanPayment.amountStroops.toString(), cleanToUpper, cleanPayment.createdAtMs, LOWER_BOUND_TOLERANCE_MS, cleanPayment.createdAtMs);

    const expiredMatch = t.isSim
      ? db.prepare(`
          SELECT id FROM sim_orders
          WHERE session_id = ? AND expected_amount_stroops = ? AND ? > late_grace_until_ms
          LIMIT 1
        `).get(sessionId, cleanPayment.amountStroops.toString(), cleanPayment.createdAtMs)
      : db.prepare(`
          SELECT id FROM orders
          WHERE expected_amount_stroops = ? AND ? > late_grace_until_ms
          LIMIT 1
        `).get(cleanPayment.amountStroops.toString(), cleanPayment.createdAtMs);

    const reason = exactCandidates.length > 1
      ? 'AMBIGUOUS_MATCH'
      : wrongRecipientMatch
        ? 'RECIPIENT_MISMATCH'
        : expiredMatch
          ? 'EXPIRED_WINDOW'
          : 'NO_EXACT_MATCH';

    recordUnmatched(db, t, sessionId, cleanPayment, reason, nowMs);
    db.exec('COMMIT');
    return { action: 'UNMATCHED', reason };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function confirmLatePayment(db, { lane = 'live', sessionId = null, orderId, nowMs = Date.now() }) {
  const t = laneTables(lane);
  db.exec('BEGIN IMMEDIATE');
  try {
    const order = t.isSim
      ? db.prepare('SELECT * FROM sim_orders WHERE session_id = ? AND id = ?').get(sessionId, orderId)
      : db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) {
      const err = new Error('Order not found');
      err.statusCode = 404;
      throw err;
    }
    if (order.status !== 'LATE_PAYMENT_REVIEW') {
      const err = new Error(`Order is ${order.status}, not LATE_PAYMENT_REVIEW`);
      err.statusCode = 409;
      throw err;
    }
    const summary = finalizeOrderTotals(db, {
      lane,
      sessionId,
      orderId,
      matchMode: order.match_mode || 'LATE_CONFIRMED',
      forceLateReview: false,
      nowMs
    });
    db.exec('COMMIT');
    return summary;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function recordOrderRefundNote(db, { lane = 'live', sessionId = null, orderId, note = '' }) {
  const t = laneTables(lane);
  const cleanNote = String(note || 'Merchant recorded refund').trim().slice(0, 200);
  const res = t.isSim
    ? db.prepare(`UPDATE sim_orders SET status = 'REFUNDED', refund_note = ? WHERE session_id = ? AND id = ?`).run(cleanNote, sessionId, orderId)
    : db.prepare(`UPDATE orders SET status = 'REFUNDED', refund_note = ? WHERE id = ?`).run(cleanNote, orderId);
  if (res.changes === 0) {
    const err = new Error('Order not found');
    err.statusCode = 404;
    throw err;
  }
  return getOrderWithPayments(db, { lane, sessionId, orderId });
}

export function cancelOrder(db, { lane = 'live', sessionId = null, orderId }) {
  const t = laneTables(lane);
  const res = t.isSim
    ? db.prepare(`UPDATE sim_orders SET status = 'CANCELLED' WHERE session_id = ? AND id = ? AND status = 'PENDING'`).run(sessionId, orderId)
    : db.prepare(`UPDATE orders SET status = 'CANCELLED' WHERE id = ? AND status = 'PENDING'`).run(orderId);
  if (res.changes === 0) {
    const err = new Error('Only PENDING orders can be cancelled');
    err.statusCode = 409;
    throw err;
  }
  return getOrderWithPayments(db, { lane, sessionId, orderId });
}

export function linkUnmatchedToOrder(db, { lane = 'live', sessionId = null, unmatchedId, orderId, nowMs = Date.now() }) {
  const t = laneTables(lane);
  let committed = false;
  db.exec('BEGIN IMMEDIATE');
  try {
    const ev = t.isSim
      ? db.prepare(`SELECT * FROM sim_unmatched_events WHERE session_id = ? AND id = ? AND status = 'OPEN'`).get(sessionId, unmatchedId)
      : db.prepare(`SELECT * FROM unmatched_events WHERE id = ? AND status = 'OPEN'`).get(unmatchedId);
    if (!ev) {
      const err = new Error('Open unmatched event not found');
      err.statusCode = 404;
      throw err;
    }

    const order = t.isSim
      ? db.prepare('SELECT * FROM sim_orders WHERE session_id = ? AND id = ?').get(sessionId, orderId)
      : db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (!order) {
      const err = new Error('Target order not found');
      err.statusCode = 404;
      throw err;
    }

    if (ev.to_address && ev.to_address.trim().toUpperCase() !== String(order.merchant_address || '').trim().toUpperCase()) {
      const err = new Error('Payment destination address does not match order merchant address.');
      err.statusCode = 409;
      err.code = 'RECIPIENT_MISMATCH';
      throw err;
    }

    const alreadyBound = t.isSim
      ? db.prepare('SELECT id, order_id FROM sim_order_payments WHERE session_id = ? AND tx_hash = ? AND op_id = ?')
          .get(sessionId, ev.tx_hash, ev.op_id)
      : db.prepare('SELECT id, order_id FROM order_payments WHERE tx_hash = ? AND op_id = ?')
          .get(ev.tx_hash, ev.op_id);
    if (alreadyBound) {
      recordQuarantine(db, t, sessionId, {
        txHash: ev.tx_hash,
        opId: ev.op_id,
        fromAddress: ev.from_address,
        toAddress: ev.to_address,
        amountStroops: BigInt(ev.amount_stroops),
        memoType: ev.memo_type,
        memo: ev.memo,
        createdAtUtc: ev.created_at_utc,
        createdAtMs: ev.created_at_ms
      }, 'DUPLICATE_REPLAY', nowMs);
      db.exec('COMMIT');
      committed = true;
      const err = new Error('This payment operation is already bound to another order.');
      err.statusCode = 409;
      err.code = 'DUPLICATE_REPLAY_BLOCKED';
      throw err;
    }

    if (t.isSim) {
      db.prepare(`
        INSERT INTO sim_order_payments (
          session_id, order_id, tx_hash, op_id, from_address, to_address,
          amount_stroops, memo_type, memo, match_mode,
          created_at_utc, created_at_ms, recorded_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'MANUAL_LINK', ?, ?, ?)
      `).run(
        sessionId, orderId, ev.tx_hash, ev.op_id, ev.from_address, ev.to_address,
        ev.amount_stroops, ev.memo_type, ev.memo, ev.created_at_utc, ev.created_at_ms, nowMs
      );
      db.prepare(`UPDATE sim_unmatched_events SET status = 'LINKED', linked_order_id = ? WHERE session_id = ? AND id = ?`)
        .run(orderId, sessionId, unmatchedId);
    } else {
      db.prepare(`
        INSERT INTO order_payments (
          order_id, tx_hash, op_id, from_address, to_address,
          amount_stroops, memo_type, memo, match_mode,
          created_at_utc, created_at_ms, recorded_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'MANUAL_LINK', ?, ?, ?)
      `).run(
        orderId, ev.tx_hash, ev.op_id, ev.from_address, ev.to_address,
        ev.amount_stroops, ev.memo_type, ev.memo, ev.created_at_utc, ev.created_at_ms, nowMs
      );
      db.prepare(`UPDATE unmatched_events SET status = 'LINKED', linked_order_id = ? WHERE id = ?`)
        .run(orderId, unmatchedId);
    }

    const summary = finalizeOrderTotals(db, {
      lane,
      sessionId,
      orderId,
      matchMode: 'MANUAL_LINK',
      forceLateReview: false,
      nowMs
    });
    db.exec('COMMIT');
    committed = true;
    return summary;
  } catch (err) {
    if (!committed) {
      db.exec('ROLLBACK');
    }
    throw err;
  }
}

export function resolveUnmatchedEvent(db, { lane = 'live', sessionId = null, unmatchedId, resolution = 'REFUNDED', note = '' }) {
  const t = laneTables(lane);
  const nextStatus = resolution === 'DISMISSED' ? 'DISMISSED' : 'REFUNDED';
  const cleanNote = String(note || '').trim().slice(0, 200);
  const res = t.isSim
    ? db.prepare(`UPDATE sim_unmatched_events SET status = ?, resolution_note = ? WHERE session_id = ? AND id = ?`)
        .run(nextStatus, cleanNote, sessionId, unmatchedId)
    : db.prepare(`UPDATE unmatched_events SET status = ?, resolution_note = ? WHERE id = ?`)
        .run(nextStatus, cleanNote, unmatchedId);
  if (res.changes === 0) {
    const err = new Error('Unmatched event not found');
    err.statusCode = 404;
    throw err;
  }
  return { id: unmatchedId, status: nextStatus, resolutionNote: cleanNote };
}

export function promoteQuarantinedEvent(db, { lane = 'live', sessionId = null, quarantineId, nowMs = Date.now() }) {
  const t = laneTables(lane);
  if (t.isSim && !sessionId) {
    throw new Error('sessionId is required for simulated quarantine promotion');
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    const ev = t.isSim
      ? db.prepare('SELECT * FROM sim_quarantined_events WHERE session_id = ? AND id = ?').get(sessionId, quarantineId)
      : db.prepare('SELECT * FROM quarantined_events WHERE id = ?').get(quarantineId);
    if (!ev) {
      const err = new Error('Quarantined event not found');
      err.statusCode = 404;
      err.code = 'QUARANTINE_NOT_FOUND';
      throw err;
    }

    if (ev.reason === 'DUPLICATE_REPLAY' || ev.reason === 'FAKE_TXID') {
      const err = new Error(`Quarantined events with reason ${ev.reason} cannot be promoted to the unmatched queue.`);
      err.statusCode = 409;
      err.code = 'QUARANTINE_NOT_PROMOTABLE';
      throw err;
    }

    if (toStroopsBigInt(ev.amount_stroops) <= 0n) {
      const err = new Error('Zero-amount quarantined events cannot be promoted.');
      err.statusCode = 409;
      err.code = 'QUARANTINE_NOT_PROMOTABLE';
      throw err;
    }

    const alreadyBound = t.isSim
      ? db.prepare('SELECT id, order_id FROM sim_order_payments WHERE session_id = ? AND tx_hash = ? AND op_id = ?')
          .get(sessionId, ev.tx_hash, ev.op_id)
      : db.prepare('SELECT id, order_id FROM order_payments WHERE tx_hash = ? AND op_id = ?')
          .get(ev.tx_hash, ev.op_id);
    if (alreadyBound) {
      const err = new Error('This payment operation is already bound to an order and cannot be promoted.');
      err.statusCode = 409;
      err.code = 'PAYMENT_ALREADY_BOUND';
      throw err;
    }

    const payment = {
      txHash: ev.tx_hash,
      opId: ev.op_id,
      fromAddress: ev.from_address,
      toAddress: ev.to_address,
      amountStroops: BigInt(ev.amount_stroops),
      memoType: ev.memo_type,
      memo: ev.memo,
      createdAtUtc: ev.created_at_utc,
      createdAtMs: ev.created_at_ms
    };

    recordUnmatched(db, t, sessionId, payment, 'PROMOTED_FROM_QUARANTINE', nowMs);

    const unmatchedRow = t.isSim
      ? db.prepare('SELECT * FROM sim_unmatched_events WHERE session_id = ? AND tx_hash = ? AND op_id = ?')
          .get(sessionId, ev.tx_hash, ev.op_id)
      : db.prepare('SELECT * FROM unmatched_events WHERE tx_hash = ? AND op_id = ?')
          .get(ev.tx_hash, ev.op_id);

    if (t.isSim) {
      db.prepare('DELETE FROM sim_quarantined_events WHERE session_id = ? AND id = ?').run(sessionId, quarantineId);
    } else {
      db.prepare('DELETE FROM quarantined_events WHERE id = ?').run(quarantineId);
    }

    db.exec('COMMIT');
    return {
      quarantineId,
      unmatchedId: unmatchedRow.id,
      txHash: unmatchedRow.tx_hash,
      opId: unmatchedRow.op_id,
      amountStroops: unmatchedRow.amount_stroops,
      amountPi: formatStroopsToPi(unmatchedRow.amount_stroops, { minDecimals: 4 }),
      memo: unmatchedRow.memo,
      reason: unmatchedRow.reason,
      status: unmatchedRow.status
    };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function recordFakeTxQuarantine(db, { lane = 'live', sessionId = null, txHash, nowMs = Date.now() }) {
  const t = laneTables(lane);
  const payment = {
    txHash: String(txHash).trim(),
    opId: `fake_${nowMs}`,
    fromAddress: '',
    toAddress: '',
    amountStroops: 0n,
    memoType: 'none',
    memo: '',
    createdAtUtc: new Date(nowMs).toISOString(),
    createdAtMs: nowMs
  };
  recordQuarantine(db, t, sessionId, payment, 'FAKE_TXID', nowMs);
}

export function formatOrderRecord(row, payments = [], lane = 'live') {
  if (!row) return null;
  const expected = BigInt(row.expected_amount_stroops);
  const paid = BigInt(row.paid_amount_stroops);
  const remaining = expected > paid ? expected - paid : 0n;
  const changeDue = paid > expected ? paid - expected : 0n;
  return {
    id: row.id,
    lane,
    orderMemo: row.order_memo,
    itemNote: row.item_note,
    baseAmountStroops: row.base_amount_stroops,
    baseAmountPi: formatStroopsToPi(row.base_amount_stroops, { minDecimals: 2 }),
    microTagStroops: row.micro_tag_stroops,
    microTagLabel: formatMicroTag(row.micro_tag_stroops),
    expectedAmountStroops: row.expected_amount_stroops,
    expectedAmountPi: formatStroopsToPi(row.expected_amount_stroops, { minDecimals: 4 }),
    paidAmountStroops: row.paid_amount_stroops,
    paidAmountPi: formatStroopsToPi(row.paid_amount_stroops, { minDecimals: 4 }),
    remainingStroops: remaining.toString(),
    remainingPi: formatStroopsToPi(remaining, { minDecimals: 4 }),
    changeDueStroops: changeDue.toString(),
    changeDuePi: formatStroopsToPi(changeDue, { minDecimals: 4 }),
    status: row.status,
    matchMode: row.match_mode,
    merchantAddress: row.merchant_address,
    storeName: row.store_name,
    createdAtMs: row.created_at_ms,
    createdAtUtc: new Date(row.created_at_ms).toISOString(),
    expiresAtMs: row.expires_at_ms,
    expiresAtUtc: new Date(row.expires_at_ms).toISOString(),
    lateGraceUntilMs: row.late_grace_until_ms,
    lateGraceUntilUtc: new Date(row.late_grace_until_ms).toISOString(),
    settledAtMs: row.settled_at_ms || null,
    settledAtUtc: row.settled_at_ms ? new Date(row.settled_at_ms).toISOString() : null,
    refundNote: row.refund_note || '',
    receiptSha256: row.receipt_sha256 || null,
    receiptBundle: row.receipt_json ? JSON.parse(row.receipt_json) : null,
    payments: payments.map((p) => ({
      id: p.id,
      txHash: p.tx_hash,
      opId: p.op_id,
      fromAddress: p.from_address,
      toAddress: p.to_address,
      amountStroops: p.amount_stroops,
      amountPi: formatStroopsToPi(p.amount_stroops, { minDecimals: 4 }),
      memoType: p.memo_type,
      memo: p.memo,
      matchMode: p.match_mode,
      createdAtUtc: p.created_at_utc,
      createdAtMs: p.created_at_ms
    }))
  };
}

export function getOrderWithPayments(db, { lane = 'live', sessionId = null, orderId }) {
  const t = laneTables(lane);
  const row = t.isSim
    ? db.prepare('SELECT * FROM sim_orders WHERE session_id = ? AND id = ?').get(sessionId, orderId)
    : db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!row) return null;
  const payments = t.isSim
    ? db.prepare('SELECT * FROM sim_order_payments WHERE session_id = ? AND order_id = ? ORDER BY created_at_ms ASC, id ASC').all(sessionId, orderId)
    : db.prepare('SELECT * FROM order_payments WHERE order_id = ? ORDER BY created_at_ms ASC, id ASC').all(orderId);
  return formatOrderRecord(row, payments, lane);
}

export function listOrders(db, { lane = 'live', sessionId = null, limit = 50 }) {
  const t = laneTables(lane);
  const rows = t.isSim
    ? db.prepare('SELECT * FROM sim_orders WHERE session_id = ? ORDER BY created_at_ms DESC LIMIT ?').all(sessionId, limit)
    : db.prepare('SELECT * FROM orders ORDER BY created_at_ms DESC LIMIT ?').all(limit);

  return rows.map((row) => {
    const payments = t.isSim
      ? db.prepare('SELECT * FROM sim_order_payments WHERE session_id = ? AND order_id = ? ORDER BY created_at_ms ASC, id ASC').all(sessionId, row.id)
      : db.prepare('SELECT * FROM order_payments WHERE order_id = ? ORDER BY created_at_ms ASC, id ASC').all(row.id);
    return formatOrderRecord(row, payments, lane);
  });
}

export function listUnmatchedEvents(db, { lane = 'live', sessionId = null, limit = 50 }) {
  const t = laneTables(lane);
  const rows = t.isSim
    ? db.prepare('SELECT * FROM sim_unmatched_events WHERE session_id = ? ORDER BY recorded_at_ms DESC LIMIT ?').all(sessionId, limit)
    : db.prepare('SELECT * FROM unmatched_events ORDER BY recorded_at_ms DESC LIMIT ?').all(limit);
  return rows.map((r) => ({
    id: r.id,
    lane,
    txHash: r.tx_hash,
    opId: r.op_id,
    fromAddress: r.from_address,
    toAddress: r.to_address,
    amountStroops: r.amount_stroops,
    amountPi: formatStroopsToPi(r.amount_stroops, { minDecimals: 4 }),
    memoType: r.memo_type,
    memo: r.memo,
    reason: r.reason,
    createdAtUtc: r.created_at_utc,
    status: r.status,
    linkedOrderId: r.linked_order_id,
    resolutionNote: r.resolution_note
  }));
}

export function listQuarantinedEvents(db, { lane = 'live', sessionId = null, limit = 50 }) {
  const t = laneTables(lane);
  const rows = t.isSim
    ? db.prepare('SELECT * FROM sim_quarantined_events WHERE session_id = ? ORDER BY recorded_at_ms DESC LIMIT ?').all(sessionId, limit)
    : db.prepare('SELECT * FROM quarantined_events ORDER BY recorded_at_ms DESC LIMIT ?').all(limit);
  return rows.map((r) => ({
    id: r.id,
    lane,
    txHash: r.tx_hash,
    opId: r.op_id,
    fromAddress: r.from_address,
    toAddress: r.to_address,
    amountStroops: r.amount_stroops,
    amountPi: formatStroopsToPi(r.amount_stroops, { minDecimals: 7 }),
    memoType: r.memo_type,
    memo: r.memo,
    reason: r.reason,
    createdAtUtc: r.created_at_utc
  }));
}
