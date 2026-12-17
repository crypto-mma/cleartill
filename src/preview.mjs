import crypto from 'node:crypto';
import { touchSimSession } from './db.mjs';
import {
  createOrder,
  getOrderWithPayments,
  reconcilePayment,
  recordFakeTxQuarantine
} from './matcher.mjs';
import { DEMO_MERCHANT_ADDRESS } from './strkey.mjs';
import { parsePiToStroops } from './stroops.mjs';

export const PREVIEW_COOKIE_NAME = 'ct_preview_sid';

export function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

export function ensurePreviewSession(req, res, db) {
  const cookies = parseCookies(req.headers.cookie);
  let sid = cookies[PREVIEW_COOKIE_NAME];
  let isNew = false;
  if (!sid || !/^[a-zA-Z0-9_-]{16,64}$/.test(sid)) {
    sid = `sid_${crypto.randomBytes(16).toString('hex')}`;
    isNew = true;
  }
  touchSimSession(db, sid);
  if (isNew && res) {
    res.setHeader(
      'Set-Cookie',
      `${PREVIEW_COOKIE_NAME}=${encodeURIComponent(sid)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400`
    );
  }
  return sid;
}

function randomTxHash() {
  return crypto.randomBytes(32).toString('hex');
}

function randomOpId() {
  return String(BigInt(Date.now()) * 100000n + BigInt(crypto.randomInt(1, 99999)));
}

export function runSimulatedScenario(db, { sessionId, scenario, merchantAddress, storeName }) {
  const merchant = merchantAddress || DEMO_MERCHANT_ADDRESS;
  const store = storeName || 'Roastery Counter #1 (Simulated)';
  const nowMs = Date.now();
  const createdAtUtc = new Date(nowMs + 2000).toISOString();
  const createdAtMs = nowMs + 2000;

  switch (scenario) {
    case 'memo-paid': {
      const order = createOrder(db, {
        lane: 'sim',
        sessionId,
        baseAmountPi: '5.00',
        itemNote: 'Espresso + Beans',
        merchantAddress: merchant,
        storeName: store,
        nowMs
      });
      const result = reconcilePayment(db, {
        lane: 'sim',
        sessionId,
        payment: {
          txHash: randomTxHash(),
          opId: randomOpId(),
          fromAddress: 'GCUSTOMERMODEA555555555555555555555555555555555555555555',
          toAddress: merchant,
          amountStroops: BigInt(order.expectedAmountStroops),
          memoType: 'text',
          memo: order.orderMemo,
          createdAtUtc,
          createdAtMs
        },
        nowMs: createdAtMs
      });
      const updated = getOrderWithPayments(db, { lane: 'sim', sessionId, orderId: order.id });
      return {
        scenario,
        title: 'Mode A Memo Exact Match',
        outcome: 'SETTLED',
        badge: 'PAID',
        summary: `Order ${updated.orderMemo} settled via exact memo match (${updated.paidAmountPi} Pi). Offline SHA-256 receipt issued.`,
        result,
        order: updated
      };
    }

    case 'micro-tag': {
      const order = createOrder(db, {
        lane: 'sim',
        sessionId,
        baseAmountPi: '2.25',
        itemNote: 'Filter Coffee',
        merchantAddress: merchant,
        storeName: store,
        nowMs
      });
      const result = reconcilePayment(db, {
        lane: 'sim',
        sessionId,
        payment: {
          txHash: randomTxHash(),
          opId: randomOpId(),
          fromAddress: 'GCUSTOMERMODEB555555555555555555555555555555555555555555',
          toAddress: merchant,
          amountStroops: BigInt(order.expectedAmountStroops),
          memoType: 'none',
          memo: '',
          createdAtUtc,
          createdAtMs
        },
        nowMs: createdAtMs
      });
      const updated = getOrderWithPayments(db, { lane: 'sim', sessionId, orderId: order.id });
      return {
        scenario,
        title: 'Mode B No-Memo 4-Digit Micro-Tag Match',
        outcome: 'SETTLED',
        badge: 'PAID',
        summary: `Order ${updated.orderMemo} settled with memo_type=none via unique micro-tag ${updated.microTagLabel} (${updated.paidAmountPi} Pi).`,
        result,
        order: updated
      };
    }

    case 'underpaid-topup': {
      const order = createOrder(db, {
        lane: 'sim',
        sessionId,
        baseAmountPi: '10.00',
        itemNote: 'Design Consultation',
        merchantAddress: merchant,
        storeName: store,
        nowMs
      });
      const firstAmount = parsePiToStroops('6.00');
      const expected = BigInt(order.expectedAmountStroops);
      const secondAmount = expected - firstAmount;

      const step1 = reconcilePayment(db, {
        lane: 'sim',
        sessionId,
        payment: {
          txHash: randomTxHash(),
          opId: randomOpId(),
          fromAddress: 'GCUSTOMERSPLIT555555555555555555555555555555555555555555',
          toAddress: merchant,
          amountStroops: firstAmount,
          memoType: 'text',
          memo: order.orderMemo,
          createdAtUtc,
          createdAtMs
        },
        nowMs: createdAtMs
      });

      const step2Ms = createdAtMs + 5000;
      const step2 = reconcilePayment(db, {
        lane: 'sim',
        sessionId,
        payment: {
          txHash: randomTxHash(),
          opId: randomOpId(),
          fromAddress: 'GCUSTOMERSPLIT555555555555555555555555555555555555555555',
          toAddress: merchant,
          amountStroops: secondAmount,
          memoType: 'text',
          memo: order.orderMemo,
          createdAtUtc: new Date(step2Ms).toISOString(),
          createdAtMs: step2Ms
        },
        nowMs: step2Ms
      });

      const updated = getOrderWithPayments(db, { lane: 'sim', sessionId, orderId: order.id });
      return {
        scenario,
        title: 'Underpaid -> 1:N Split Top-Up Settled',
        outcome: 'SETTLED',
        badge: 'PAID',
        summary: `Step 1 marked ${updated.orderMemo} UNDERPAID (6.00 Pi). Step 2 split top-up bound second tx to 1:N ledger -> PAID (${updated.paidAmountPi} Pi across ${updated.payments.length} txs).`,
        steps: [step1, step2],
        order: updated
      };
    }

    case 'duplicate-replay': {
      const order1 = createOrder(db, {
        lane: 'sim',
        sessionId,
        baseAmountPi: '3.50',
        itemNote: 'Original Settled Order',
        merchantAddress: merchant,
        storeName: store,
        nowMs
      });
      const sharedTxHash = randomTxHash();
      const sharedOpId = randomOpId();

      reconcilePayment(db, {
        lane: 'sim',
        sessionId,
        payment: {
          txHash: sharedTxHash,
          opId: sharedOpId,
          fromAddress: 'GCUSTOMERREPLAY55555555555555555555555555555555555555555',
          toAddress: merchant,
          amountStroops: BigInt(order1.expectedAmountStroops),
          memoType: 'text',
          memo: order1.orderMemo,
          createdAtUtc,
          createdAtMs
        },
        nowMs: createdAtMs
      });

      const order2 = createOrder(db, {
        lane: 'sim',
        sessionId,
        baseAmountPi: '3.50',
        itemNote: 'Replay Target Order',
        merchantAddress: merchant,
        storeName: store,
        nowMs: createdAtMs + 1000
      });

      const replayResult = reconcilePayment(db, {
        lane: 'sim',
        sessionId,
        payment: {
          txHash: sharedTxHash,
          opId: sharedOpId,
          fromAddress: 'GCUSTOMERREPLAY55555555555555555555555555555555555555555',
          toAddress: merchant,
          amountStroops: BigInt(order2.expectedAmountStroops),
          memoType: 'text',
          memo: order2.orderMemo,
          createdAtUtc: new Date(createdAtMs + 2000).toISOString(),
          createdAtMs: createdAtMs + 2000
        },
        nowMs: createdAtMs + 2000
      });

      const updatedOrder2 = getOrderWithPayments(db, { lane: 'sim', sessionId, orderId: order2.id });
      return {
        scenario,
        title: 'Duplicate (tx_hash, op_id) Replay Blocked',
        outcome: 'BLOCKED',
        badge: 'BLOCKED',
        summary: `Replaying (${sharedTxHash.slice(0, 10)}..., op ${sharedOpId}) against ${updatedOrder2.orderMemo} was globally blocked. Target order remains ${updatedOrder2.status} with 0 double-credit.`,
        result: replayResult,
        order: updatedOrder2
      };
    }

    case 'fake-txid': {
      const fakeHash = `deadbeef${crypto.randomBytes(28).toString('hex')}`;
      recordFakeTxQuarantine(db, { lane: 'sim', sessionId, txHash: fakeHash, nowMs });
      return {
        scenario,
        title: 'Fake / Non-Existent TxID Blocked',
        outcome: 'BLOCKED',
        badge: 'BLOCKED',
        summary: `Fabricated TxID ${fakeHash.slice(0, 14)}... does not exist on Pi Mainnet Horizon. Rejected with FAKE_TXID_BLOCKED and quarantined.`,
        fakeTxHash: fakeHash
      };
    }

    case 'spam-dust': {
      const spamRes = reconcilePayment(db, {
        lane: 'sim',
        sessionId,
        payment: {
          txHash: randomTxHash(),
          opId: randomOpId(),
          fromAddress: 'GSPAMMERACCOUNT55555555555555555555555555555555555555555',
          toAddress: merchant,
          amountStroops: parsePiToStroops('0.05'),
          memoType: 'text',
          memo: '1Pi=314159$ claim at https://phish-airdrop.xyz',
          createdAtUtc,
          createdAtMs
        },
        nowMs: createdAtMs
      });

      const dustRes = reconcilePayment(db, {
        lane: 'sim',
        sessionId,
        payment: {
          txHash: randomTxHash(),
          opId: randomOpId(),
          fromAddress: 'GDUSTACCOUNT55555555555555555555555555555555555555555555',
          toAddress: merchant,
          amountStroops: parsePiToStroops('0.0003140'),
          memoType: 'none',
          memo: '',
          createdAtUtc,
          createdAtMs
        },
        nowMs: createdAtMs
      });

      return {
        scenario,
        title: 'Phishing Spam & Dust Quarantined',
        outcome: 'QUARANTINED',
        badge: 'QUARANTINED',
        summary: 'Quarantined 1Pi=314159$ URL spam memo (SPAM_MEMO) and 0.0003140 Pi dust tx (DUST_AMOUNT). Zero order matches and zero revenue impact.',
        results: [spamRes, dustRes]
      };
    }

    default: {
      const err = new Error(`Unknown simulated scenario: ${scenario}`);
      err.statusCode = 400;
      throw err;
    }
  }
}

const SIM_PAYMENT_MODES = {
  // Customer types the memo and sends whatever is still due.
  memo: (order) => ({ amountStroops: BigInt(order.remainingStroops), memoType: 'text', memo: order.orderMemo }),
  // Customer skips the memo and sends the exact tagged amount.
  'no-memo': (order) => ({ amountStroops: BigInt(order.expectedAmountStroops), memoType: 'none', memo: '' }),
  // Customer sends about half of what is due, with the memo, leaving the order partly paid.
  partial: (order) => {
    const half = (BigInt(order.remainingStroops) / 2n / 1000n) * 1000n;
    return { amountStroops: half > 0n ? half : 1n, memoType: 'text', memo: order.orderMemo };
  }
};

export function simulateOrderPayment(db, { sessionId, orderId, mode, nowMs = Date.now() }) {
  const buildPayment = SIM_PAYMENT_MODES[mode];
  if (!buildPayment) {
    const err = new Error(`Unknown simulated payment mode: ${mode}`);
    err.statusCode = 400;
    throw err;
  }
  const order = getOrderWithPayments(db, { lane: 'sim', sessionId, orderId });
  if (!order) {
    const err = new Error('Simulated order not found');
    err.statusCode = 404;
    throw err;
  }
  if (order.status !== 'PENDING' && order.status !== 'UNDERPAID') {
    const err = new Error(`Order ${order.orderMemo} is ${order.status} and no longer takes payments`);
    err.statusCode = 409;
    throw err;
  }
  if (mode === 'no-memo' && order.status !== 'PENDING') {
    const err = new Error('A no-memo payment must carry the full tagged amount, so it only applies before any partial payment');
    err.statusCode = 409;
    throw err;
  }
  const result = reconcilePayment(db, {
    lane: 'sim',
    sessionId,
    payment: {
      txHash: randomTxHash(),
      opId: randomOpId(),
      fromAddress: 'GCUSTOMERCOUNTER5555555555555555555555555555555555555555',
      toAddress: order.merchantAddress,
      ...buildPayment(order),
      createdAtUtc: new Date(nowMs).toISOString(),
      createdAtMs: nowMs
    },
    nowMs
  });
  return { mode, result, order: getOrderWithPayments(db, { lane: 'sim', sessionId, orderId }) };
}
