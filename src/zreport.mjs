import { laneTables } from './db.mjs';
import { expireStaleOrders } from './matcher.mjs';
import { formatStroopsToPi } from './stroops.mjs';

function parseUtcDateRange(dateStr) {
  let clean;
  if (dateStr === null || dateStr === undefined || String(dateStr).trim() === '') {
    clean = new Date().toISOString().slice(0, 10);
  } else {
    const raw = String(dateStr).trim();
    const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) {
      const err = new Error(`Invalid date format "${raw}". Expected YYYY-MM-DD.`);
      err.statusCode = 400;
      err.code = 'INVALID_DATE';
      throw err;
    }
    const year = Number.parseInt(match[1], 10);
    const month = Number.parseInt(match[2], 10);
    const day = Number.parseInt(match[3], 10);
    const dt = new Date(Date.UTC(year, month - 1, day));
    if (
      Number.isNaN(dt.getTime()) ||
      dt.getUTCFullYear() !== year ||
      dt.getUTCMonth() !== month - 1 ||
      dt.getUTCDate() !== day
    ) {
      const err = new Error(`Invalid calendar date "${raw}". Expected a real YYYY-MM-DD date.`);
      err.statusCode = 400;
      err.code = 'INVALID_DATE';
      throw err;
    }
    clean = raw;
  }
  const startMs = Date.parse(`${clean}T00:00:00.000Z`);
  const endMs = startMs + 24 * 60 * 60 * 1000;
  return { date: clean, startMs, endMs };
}

export function buildZReport(db, { lane = 'live', sessionId = null, date = null, nowMs = Date.now() }) {
  const t = laneTables(lane);
  const { date: reportDate, startMs, endMs } = parseUtcDateRange(date);
  expireStaleOrders(db, { lane, sessionId, nowMs });

  const orders = t.isSim
    ? db.prepare(`
        SELECT * FROM sim_orders
        WHERE session_id = ? AND created_at_ms >= ? AND created_at_ms < ?
        ORDER BY created_at_ms ASC
      `).all(sessionId, startMs, endMs)
    : db.prepare(`
        SELECT * FROM orders
        WHERE created_at_ms >= ? AND created_at_ms < ?
        ORDER BY created_at_ms ASC
      `).all(startMs, endMs);

  const unmatchedOpenRow = t.isSim
    ? db.prepare(`
        SELECT COUNT(*) AS cnt FROM sim_unmatched_events
        WHERE session_id = ? AND status = 'OPEN' AND recorded_at_ms >= ? AND recorded_at_ms < ?
      `).get(sessionId, startMs, endMs)
    : db.prepare(`
        SELECT COUNT(*) AS cnt FROM unmatched_events
        WHERE status = 'OPEN' AND recorded_at_ms >= ? AND recorded_at_ms < ?
      `).get(startMs, endMs);

  const quarantinedRow = t.isSim
    ? db.prepare(`
        SELECT COUNT(*) AS cnt FROM sim_quarantined_events
        WHERE session_id = ? AND recorded_at_ms >= ? AND recorded_at_ms < ?
      `).get(sessionId, startMs, endMs)
    : db.prepare(`
        SELECT COUNT(*) AS cnt FROM quarantined_events
        WHERE recorded_at_ms >= ? AND recorded_at_ms < ?
      `).get(startMs, endMs);

  let settledCount = 0;
  let paidCount = 0;
  let overpaidCount = 0;
  let underpaidCount = 0;
  let pendingCount = 0;
  let lateReviewCount = 0;
  let expiredCount = 0;
  let refundedCount = 0;
  let cancelledCount = 0;

  let grossPaidStroops = 0n;
  let expectedSettledStroops = 0n;
  let overpaidChangeDueStroops = 0n;
  let underpaidRemainingStroops = 0n;

  const lineItems = [];

  for (const ord of orders) {
    const expected = BigInt(ord.expected_amount_stroops);
    const paid = BigInt(ord.paid_amount_stroops);
    const remaining = expected > paid ? expected - paid : 0n;
    const changeDue = paid > expected ? paid - expected : 0n;

    if (ord.status === 'PAID') {
      settledCount += 1;
      paidCount += 1;
      grossPaidStroops += paid;
      expectedSettledStroops += expected;
    } else if (ord.status === 'OVERPAID') {
      settledCount += 1;
      overpaidCount += 1;
      grossPaidStroops += paid;
      expectedSettledStroops += expected;
      overpaidChangeDueStroops += changeDue;
    } else if (ord.status === 'UNDERPAID') {
      underpaidCount += 1;
      underpaidRemainingStroops += remaining;
    } else if (ord.status === 'PENDING') {
      pendingCount += 1;
    } else if (ord.status === 'LATE_PAYMENT_REVIEW') {
      lateReviewCount += 1;
    } else if (ord.status === 'EXPIRED') {
      expiredCount += 1;
    } else if (ord.status === 'REFUNDED') {
      refundedCount += 1;
    } else if (ord.status === 'CANCELLED') {
      cancelledCount += 1;
    }

    lineItems.push({
      orderId: ord.id,
      orderMemo: ord.order_memo,
      itemNote: ord.item_note,
      status: ord.status,
      matchMode: ord.match_mode || '',
      expectedAmountStroops: ord.expected_amount_stroops,
      expectedAmountPi: formatStroopsToPi(expected, { minDecimals: 4 }),
      paidAmountStroops: ord.paid_amount_stroops,
      paidAmountPi: formatStroopsToPi(paid, { minDecimals: 4 }),
      changeDuePi: formatStroopsToPi(changeDue, { minDecimals: 4 }),
      remainingPi: formatStroopsToPi(remaining, { minDecimals: 4 }),
      createdAtUtc: new Date(ord.created_at_ms).toISOString(),
      settledAtUtc: ord.settled_at_ms ? new Date(ord.settled_at_ms).toISOString() : '',
      receiptSha256: ord.receipt_sha256 || ''
    });
  }

  return {
    date: reportDate,
    lane,
    ledgerMode: lane === 'live' ? 'LIVE_MAINNET' : 'SIMULATED',
    generatedAtUtc: new Date().toISOString(),
    summary: {
      totalOrders: orders.length,
      settledCount,
      paidCount,
      overpaidCount,
      underpaidCount,
      pendingCount,
      lateReviewCount,
      expiredCount,
      refundedCount,
      cancelledCount,
      unmatchedOpenCount: Number(unmatchedOpenRow?.cnt || 0),
      quarantinedCount: Number(quarantinedRow?.cnt || 0),
      grossPaidStroops: grossPaidStroops.toString(),
      grossPaidPi: formatStroopsToPi(grossPaidStroops, { minDecimals: 4 }),
      expectedSettledStroops: expectedSettledStroops.toString(),
      expectedSettledPi: formatStroopsToPi(expectedSettledStroops, { minDecimals: 4 }),
      overpaidChangeDueStroops: overpaidChangeDueStroops.toString(),
      overpaidChangeDuePi: formatStroopsToPi(overpaidChangeDueStroops, { minDecimals: 4 }),
      underpaidRemainingStroops: underpaidRemainingStroops.toString(),
      underpaidRemainingPi: formatStroopsToPi(underpaidRemainingStroops, { minDecimals: 4 })
    },
    orders: lineItems
  };
}

function csvCell(value) {
  let str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function formatZReportCsv(report) {
  const headers = [
    'date_utc',
    'ledger_mode',
    'order_id',
    'order_memo',
    'item_note',
    'status',
    'match_mode',
    'expected_pi',
    'expected_stroops',
    'paid_pi',
    'paid_stroops',
    'change_due_pi',
    'remaining_pi',
    'created_at_utc',
    'settled_at_utc',
    'receipt_sha256'
  ];

  const rows = [headers.join(',')];
  for (const item of report.orders) {
    rows.push(
      [
        report.date,
        report.ledgerMode,
        item.orderId,
        item.orderMemo,
        item.itemNote,
        item.status,
        item.matchMode,
        item.expectedAmountPi,
        item.expectedAmountStroops,
        item.paidAmountPi,
        item.paidAmountStroops,
        item.changeDuePi,
        item.remainingPi,
        item.createdAtUtc,
        item.settledAtUtc,
        item.receiptSha256
      ]
        .map(csvCell)
        .join(',')
    );
  }
  return `${rows.join('\n')}\n`;
}
