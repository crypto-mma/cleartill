import crypto from 'node:crypto';
import { formatStroopsToPi } from './stroops.mjs';

export function canonicalizeValue(value) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  const sorted = {};
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== undefined) {
      sorted[key] = canonicalizeValue(value[key]);
    }
  }
  return sorted;
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalizeValue(value));
}

export function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

const STRICT_TX_HASH_REGEX = /^[0-9a-fA-F]{64}$/;

export function explorerTxUrl(txHash) {
  return `https://blockexplorer.minepi.com/mainnet/transactions/${encodeURIComponent(txHash)}`;
}

export function buildReceiptBundle({
  lane,
  order,
  payments,
  storeName,
  merchantAddress,
  issuedAtUtc = new Date().toISOString()
}) {
  const sortedPayments = [...payments]
    .sort((a, b) => {
      const tCmp = String(a.created_at_utc).localeCompare(String(b.created_at_utc));
      if (tCmp !== 0) return tCmp;
      const hCmp = String(a.tx_hash).localeCompare(String(b.tx_hash));
      if (hCmp !== 0) return hCmp;
      return String(a.op_id).localeCompare(String(b.op_id));
    })
    .map((p) => ({
      tx_hash: String(p.tx_hash),
      op_id: String(p.op_id),
      amount_stroops: String(p.amount_stroops),
      amount_pi: formatStroopsToPi(String(p.amount_stroops), { minDecimals: 4 }),
      memo: String(p.memo || ''),
      created_at_utc: String(p.created_at_utc),
      explorer_url: explorerTxUrl(String(p.tx_hash))
    }));

  const payload = {
    schema_version: 'cleartill-receipt-v1',
    ledger_mode: lane === 'live' ? 'LIVE_MAINNET' : 'SIMULATED',
    order_id: String(order.id),
    store_name: String(storeName || order.store_name || 'ClearTill Counter #1'),
    merchant_address: String(merchantAddress || order.merchant_address || ''),
    order_memo: String(order.order_memo || ''),
    item_note: String(order.item_note || ''),
    expected_amount_stroops: String(order.expected_amount_stroops),
    paid_amount_stroops: String(order.paid_amount_stroops),
    expected_amount_pi: formatStroopsToPi(String(order.expected_amount_stroops), { minDecimals: 4 }),
    paid_amount_pi: formatStroopsToPi(String(order.paid_amount_stroops), { minDecimals: 4 }),
    status: String(order.status),
    payments: sortedPayments,
    issued_at_utc: String(issuedAtUtc)
  };

  const canonical = canonicalJson(payload);
  const receipt_sha256 = sha256Hex(canonical);
  return { payload, receipt_sha256 };
}

export function verifyReceiptBundle(bundle) {
  if (!bundle || typeof bundle !== 'object' || !bundle.payload || typeof bundle.receipt_sha256 !== 'string') {
    return {
      valid: false,
      expectedHash: '',
      computedHash: '',
      error: 'Receipt bundle must include "payload" object and "receipt_sha256" hex string.'
    };
  }
  const expectedHash = bundle.receipt_sha256.trim().toLowerCase();
  const computedHash = sha256Hex(canonicalJson(bundle.payload));
  return {
    valid: expectedHash === computedHash && /^[0-9a-f]{64}$/.test(expectedHash),
    expectedHash,
    computedHash,
    error: expectedHash === computedHash ? null : 'SHA-256 mismatch: receipt payload was altered or corrupted.'
  };
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderReceiptHtml(bundle) {
  const { payload, receipt_sha256 } = bundle;
  const isLive = payload.ledger_mode === 'LIVE_MAINNET';
  const badgeColor = isLive ? '#059669' : '#D97706';
  const badgeBg = isLive ? '#ECFDF5' : '#FFFBEB';
  const badgeBorder = isLive ? '#A7F3D0' : '#FDE68A';
  const badgeLabel = isLive ? 'LIVE MAINNET VERIFIED' : 'SIMULATED PREVIEW RECEIPT';

  const paymentRows = (payload.payments || [])
    .map((p) => {
      const rawHash = typeof p.tx_hash === 'string' ? p.tx_hash.trim() : '';
      const shortHash = rawHash.length > 20 ? `${rawHash.slice(0, 12)}...${rawHash.slice(-8)}` : rawHash;
      const hashCell = STRICT_TX_HASH_REGEX.test(rawHash)
        ? `<a href="${escapeHtml(explorerTxUrl(rawHash))}" target="_blank" rel="noopener noreferrer">${escapeHtml(shortHash)}</a>`
        : `<span>${escapeHtml(shortHash || 'invalid')}</span>`;
      return `<tr>
        <td class="mono">${hashCell}</td>
        <td class="mono">${escapeHtml(p.op_id)}</td>
        <td class="mono">${escapeHtml(p.created_at_utc)}</td>
        <td class="mono right">${escapeHtml(p.amount_pi)} Pi</td>
      </tr>`;
    })
    .join('\n');

  const safeBundleJson = JSON.stringify(bundle, null, 2).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>ClearTill Receipt ${escapeHtml(payload.order_memo || payload.order_id)}</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 24px 16px;
    background: #F8FAFC;
    color: #0F172A;
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    line-height: 1.5;
  }
  .slip {
    max-width: 680px;
    margin: 0 auto;
    background: #FFFFFF;
    border: 1px solid #E2E8F0;
    border-radius: 8px;
    padding: 28px;
  }
  .header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 16px;
    padding-bottom: 16px;
    border-bottom: 1px dashed #CBD5E1;
  }
  .brand { font-size: 20px; font-weight: 700; color: #091426; margin: 0; }
  .sub { font-size: 12px; color: #475569; margin: 4px 0 0; }
  .badge {
    display: inline-block;
    padding: 4px 10px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.04em;
    color: ${badgeColor};
    background: ${badgeBg};
    border: 1px solid ${badgeBorder};
  }
  .grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    padding: 16px 0;
    border-bottom: 1px dashed #CBD5E1;
  }
  .kv-label { font-size: 11px; font-weight: 600; color: #64748B; text-transform: uppercase; letter-spacing: 0.04em; }
  .kv-val { font-size: 14px; font-weight: 600; color: #0F172A; word-break: break-all; margin-top: 2px; }
  .mono {
    font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
    font-variant-numeric: tabular-nums;
  }
  .totals {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    padding: 16px 0;
    border-bottom: 1px dashed #CBD5E1;
  }
  .total-amount { font-size: 28px; font-weight: 700; color: #091426; }
  table { width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 12px; }
  th { text-align: left; font-size: 11px; text-transform: uppercase; color: #64748B; padding: 8px 6px; border-bottom: 1px solid #E2E8F0; }
  td { padding: 8px 6px; border-bottom: 1px solid #F1F5F9; color: #1E293B; }
  .right { text-align: right; }
  a { color: #059669; text-decoration: none; }
  a:hover { text-decoration: underline; }
  .hash-box {
    margin-top: 16px;
    padding: 12px;
    background: #F8FAFC;
    border: 1px solid #E2E8F0;
    border-radius: 6px;
  }
  .hash-val { font-size: 12px; word-break: break-all; color: #0F172A; margin-top: 4px; }
  .notice {
    margin-top: 16px;
    font-size: 12px;
    color: #475569;
    padding-top: 12px;
    border-top: 1px solid #E2E8F0;
  }
  @media print {
    body { background: #FFFFFF; padding: 0; }
    .slip { border: none; max-width: 100%; }
  }
</style>
</head>
<body>
  <article class="slip">
    <header class="header">
      <div>
        <h1 class="brand">${escapeHtml(payload.store_name)}</h1>
        <p class="sub">ClearTill Offline Self-Verifying Receipt (${escapeHtml(payload.schema_version)})</p>
      </div>
      <span class="badge">${badgeLabel}</span>
    </header>

    <section class="grid">
      <div>
        <div class="kv-label">Order Memo / ID</div>
        <div class="kv-val mono">${escapeHtml(payload.order_memo || payload.order_id)}</div>
      </div>
      <div>
        <div class="kv-label">Status</div>
        <div class="kv-val mono">${escapeHtml(payload.status)}</div>
      </div>
      <div>
        <div class="kv-label">Merchant Public Key</div>
        <div class="kv-val mono">${escapeHtml(payload.merchant_address)}</div>
      </div>
      <div>
        <div class="kv-label">Issued At (UTC)</div>
        <div class="kv-val mono">${escapeHtml(payload.issued_at_utc)}</div>
      </div>
      ${payload.item_note ? `<div style="grid-column: 1 / -1;"><div class="kv-label">Item / Service Note</div><div class="kv-val">${escapeHtml(payload.item_note)}</div></div>` : ''}
    </section>

    <section class="totals">
      <div>
        <div class="kv-label">Paid Total (Exact Stroops: ${escapeHtml(payload.paid_amount_stroops)})</div>
        <div class="sub">Expected: ${escapeHtml(payload.expected_amount_pi)} Pi (${escapeHtml(payload.expected_amount_stroops)} stroops)</div>
      </div>
      <div class="total-amount mono">${escapeHtml(payload.paid_amount_pi)} Pi</div>
    </section>

    <section>
      <div class="kv-label" style="margin-top: 16px;">Verified On-Chain Payment Operations</div>
      <table>
        <thead>
          <tr>
            <th>Tx Hash (BlockExplorer)</th>
            <th>Op ID</th>
            <th>Ledger Time (UTC)</th>
            <th class="right">Amount</th>
          </tr>
        </thead>
        <tbody>
          ${paymentRows}
        </tbody>
      </table>
    </section>

    <section class="hash-box">
      <div class="kv-label">Canonical Receipt SHA-256 Fingerprint</div>
      <div class="hash-val mono">${escapeHtml(receipt_sha256)}</div>
    </section>

    <footer class="notice">
      Goods &amp; Services Merchant / Freelancer POS (Pi-Only Commerce). Pay directly from Pi Wallet (avoid CEX withdrawals; exchange fees alter exact amount). Verify this receipt offline with zero network requests in ClearTill's Verify Receipt tab.
    </footer>
  </article>
  <script id="cleartill-receipt-bundle" type="application/json">${safeBundleJson}</script>
</body>
</html>
`;
}
