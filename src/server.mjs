import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadConfig } from './config.mjs';
import {
  cleanupExpiredSimSessions,
  clearSimSession,
  getAllSettings,
  openDatabase,
  setSetting
} from './db.mjs';
import { HorizonClient, PollerHealth } from './horizon.mjs';
import {
  cancelOrder,
  classifyQuarantine,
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
  recordOrderRefundNote,
  resolveUnmatchedEvent
} from './matcher.mjs';
import { ensurePreviewSession, runSimulatedScenario, simulateOrderPayment } from './preview.mjs';
import { buildSep0007Uri, renderQrSvg } from './qr.mjs';
import {
  buildReceiptBundle,
  explorerTxUrl,
  renderReceiptHtml,
  verifyReceiptBundle
} from './receipt.mjs';
import {
  DEMO_MERCHANT_ADDRESS,
  detectSecretInput,
  shortAddress,
  validatePublicAddress
} from './strkey.mjs';
import { formatStroopsToPi } from './stroops.mjs';
import { buildZReport, formatZReportCsv } from './zreport.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const PUBLIC_DIR_PREFIX = PUBLIC_DIR.endsWith(path.sep) ? PUBLIC_DIR : `${PUBLIC_DIR}${path.sep}`;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
};

const BASE_CSP_DIRECTIVES = [
  "default-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'"
];

function buildCspHeader(previewMode) {
  if (previewMode) {
    return [...BASE_CSP_DIRECTIVES, "frame-ancestors 'self'"].join('; ');
  }
  return BASE_CSP_DIRECTIVES.join('; ');
}

function sanitizeFilenamePart(value, fallback = 'receipt') {
  const clean = String(value ?? '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
  return clean || fallback;
}

function renderLegalPage({ title, heading, sections }) {
  const sectionHtml = sections
    .map(
      (s) => `<section class="sec"><h2>${s.heading}</h2><p>${s.body}</p></section>`
    )
    .join('\n');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${title} | ClearTill v1.0.0</title>
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 32px 16px;
    background: #F8FAFC;
    color: #0F172A;
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    line-height: 1.6;
  }
  main {
    max-width: 720px;
    margin: 0 auto;
    background: #FFFFFF;
    border: 1px solid #E2E8F0;
    border-radius: 8px;
    padding: 28px;
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 12px;
    border-bottom: 1px solid #E2E8F0;
    padding-bottom: 14px;
    margin-bottom: 20px;
  }
  h1 { margin: 0; font-size: 22px; color: #091426; }
  h2 { margin: 18px 0 6px; font-size: 15px; color: #1E293B; }
  p { margin: 0 0 10px; font-size: 14px; color: #334155; }
  a { color: #059669; text-decoration: none; font-weight: 600; font-size: 13px; }
  a:hover { text-decoration: underline; }
  footer {
    margin-top: 24px;
    padding-top: 14px;
    border-top: 1px solid #E2E8F0;
    display: flex;
    justify-content: space-between;
    font-size: 12px;
    color: #64748B;
  }
</style>
</head>
<body>
  <main>
    <header>
      <h1>${heading}</h1>
      <a href="/">Back to ClearTill POS</a>
    </header>
    ${sectionHtml}
    <footer>
      <span>ClearTill v1.0.0 · Local-First Non-Custodial Merchant POS</span>
      <span><a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></span>
    </footer>
  </main>
</body>
</html>
`;
}

const PRIVACY_HTML = renderLegalPage({
  title: 'Privacy Policy',
  heading: 'ClearTill Privacy Policy',
  sections: [
    {
      heading: '1. Local-First Merchant Data',
      body: 'ClearTill runs locally in your SoloHost, Docker, or Node.js environment. Checkout orders, reconciled payment records, unmatched incoming items, quarantine logs, and daily Z-reports stay in your local SQLite database.'
    },
    {
      heading: '2. Zero-Secret Design',
      body: 'ClearTill uses only your public 56-character G... Pi receiving address. Secret seeds (S...) and 12/24-word recovery passphrases are never requested and are actively blocked in both the browser and server.'
    },
    {
      heading: '3. External Network Activity',
      body: 'ClearTill sends read-only HTTPS GET requests only to the configured Pi Mainnet Horizon API (https://api.mainnet.minepi.com by default) to verify public ledger payments. No external fonts, CDN scripts, or analytics trackers are loaded.'
    },
    {
      heading: '4. Preview Mode Session Cookie & Offline Receipts',
      body: 'In Preview Mode, a single functional HttpOnly cookie (ct_preview_sid) isolates temporary simulated checkout tables. Offline receipt verification runs inside your browser with WebCrypto and zero outbound network requests.'
    }
  ]
});

const TERMS_HTML = renderLegalPage({
  title: 'Terms of Service',
  heading: 'ClearTill Terms of Service',
  sections: [
    {
      heading: '1. Scope & Independent Software Notice',
      body: 'ClearTill is an independent open-source point-of-sale register and receipt tool for goods and services paid in Pi. It is not affiliated with, endorsed by, or operated by Pi Network, SocialChain, or the Pi Core Team.'
    },
    {
      heading: '2. Non-Custodial Pi-Only Commerce',
      body: 'ClearTill does not custody, transmit, escrow, or convert funds, and does not provide exchange or brokerage services. Merchants are solely responsible for verifying their public G... receiving address and meeting local tax and commercial rules.'
    },
    {
      heading: '3. Direct Pi Wallet Payments',
      body: 'Customers should send directly from Pi Wallet rather than exchange withdrawals, because withdrawal fees alter exact stroop totals used for deterministic micro-tag matching.'
    },
    {
      heading: '4. Operational Limits & No Warranty',
      body: 'Live payment detection depends on reachability of the configured Pi Mainnet Horizon API. Under SoloHost Remote v0.6.4, remote pairing serves a single counter device. Software is provided AS IS under the MIT License without warranty.'
    }
  ]
});

async function readJsonBody(req, maxBytes = 256 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error('Request payload too large');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error('Invalid JSON request body');
    err.statusCode = 400;
    throw err;
  }
}

function enrichOrderWithQr(order) {
  if (!order) return null;
  const sepUri = buildSep0007Uri({
    destination: order.merchantAddress,
    amountPi: order.expectedAmountPi,
    memo: order.orderMemo
  });
  return {
    ...order,
    merchantAddressShort: shortAddress(order.merchantAddress),
    qrSvg: renderQrSvg(order.merchantAddress, {
      pixelSize: 176,
      fg: '#1a1c1b',
      bg: '#ffffff',
      label: `Merchant Pi public address ${shortAddress(order.merchantAddress)}`
    }),
    sep0007Uri: sepUri,
    sep0007QrSvg: renderQrSvg(sepUri, {
      pixelSize: 176,
      fg: '#1a1c1b',
      bg: '#ffffff',
      label: `Experimental SEP-0007 URI for ${order.orderMemo}`
    })
  };
}

export function createApp({ config = loadConfig(), db = null, horizon = null } = {}) {
  const database = db || openDatabase(config.dbPath);
  const horizonClient = horizon || new HorizonClient({ baseUrl: config.horizonUrl });
  const pollerHealth = new PollerHealth(config.pollIntervalSeconds);
  const cspHeader = buildCspHeader(config.previewMode);

  function applyCommonHeaders(res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', cspHeader);
  }

  function sendJson(res, statusCode, data) {
    const payload = JSON.stringify(data, (_key, value) => (typeof value === 'bigint' ? value.toString() : value));
    applyCommonHeaders(res);
    res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(payload);
  }

  function sendText(res, statusCode, contentType, body, extraHeaders = {}) {
    applyCommonHeaders(res);
    res.writeHead(statusCode, { 'Content-Type': contentType, 'Cache-Control': 'no-store', ...extraHeaders });
    res.end(body);
  }

  function getRuntimeSettings() {
    const saved = getAllSettings(database);
    const merchantRaw = saved.merchant_address !== undefined ? saved.merchant_address : config.merchantAddress;
    const merchantValid = merchantRaw ? validatePublicAddress(merchantRaw) : { ok: false };
    const storeName = saved.store_name || config.storeName;
    const pollIntervalSeconds = Math.max(
      3,
      Math.min(300, Number.parseInt(saved.poll_interval_seconds || String(config.pollIntervalSeconds), 10) || config.pollIntervalSeconds)
    );
    const orderTimeoutMinutes = Math.max(
      1,
      Math.min(120, Number.parseInt(saved.order_timeout_minutes || String(config.orderTimeoutMinutes), 10) || config.orderTimeoutMinutes)
    );

    pollerHealth.setBaseInterval(pollIntervalSeconds);

    return {
      merchantAddress: merchantValid.ok ? merchantValid.address : '',
      merchantConfigured: merchantValid.ok,
      merchantConfigError: merchantRaw && !merchantValid.ok ? merchantValid.message : null,
      storeName,
      pollIntervalSeconds,
      orderTimeoutMinutes,
      hostPort: config.hostPort,
      previewMode: config.previewMode,
      horizonUrl: config.horizonUrl
    };
  }

  let pollTimer = null;
  let cleanupTimer = null;
  let pollInFlight = false;

  async function runPollCycle() {
    if (pollInFlight) return { skipped: true };
    const settings = getRuntimeSettings();

    if (!settings.merchantConfigured) {
      expireStaleOrders(database, { lane: 'live', nowMs: Date.now() });
      return { skipped: true, reason: 'MERCHANT_NOT_CONFIGURED' };
    }

    pollInFlight = true;
    try {
      const payments = await horizonClient.fetchAccountPayments(settings.merchantAddress, { limit: 50 });
      let matched = 0;
      let lateReview = 0;
      let unmatched = 0;
      let quarantined = 0;
      let duplicates = 0;
      let alreadyRecorded = 0;

      // Match incoming payments BEFORE expiring stale orders so outage recoveries settle cleanly
      // Process oldest-to-newest so chronological order and split top-ups apply cleanly
      const chronological = [...payments].sort((a, b) => a.createdAtMs - b.createdAtMs);
      for (const payment of chronological) {
        const res = reconcilePayment(database, {
          lane: 'live',
          payment,
          nowMs: Date.now(),
          source: 'poll'
        });
        if (res.action === 'MATCHED') matched += 1;
        else if (res.action === 'LATE_PAYMENT_REVIEW') lateReview += 1;
        else if (res.action === 'UNMATCHED') unmatched += 1;
        else if (res.action === 'QUARANTINED') quarantined += 1;
        else if (res.action === 'DUPLICATE_REPLAY_BLOCKED') duplicates += 1;
        else if (res.action === 'ALREADY_RECORDED') alreadyRecorded += 1;
      }

      expireStaleOrders(database, { lane: 'live', nowMs: Date.now() });

      pollerHealth.recordSuccess(Date.now());
      return {
        ok: true,
        fetched: payments.length,
        matched,
        lateReview,
        unmatched,
        quarantined,
        duplicates,
        alreadyRecorded,
        health: pollerHealth.snapshot()
      };
    } catch (err) {
      pollerHealth.recordFailure(err, Date.now());
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        health: pollerHealth.snapshot()
      };
    } finally {
      pollInFlight = false;
    }
  }

  function scheduleNextPoll() {
    if (config.disablePoller) return;
    if (pollTimer) clearTimeout(pollTimer);
    const delayMs = Math.max(3000, pollerHealth.nextPollDelaySeconds * 1000);
    pollTimer = setTimeout(async () => {
      await runPollCycle();
      scheduleNextPoll();
    }, delayMs);
    pollTimer.unref?.();
  }

  function startBackgroundJobs() {
    if (!config.disablePoller) {
      scheduleNextPoll();
    }
    cleanupTimer = setInterval(() => {
      cleanupExpiredSimSessions(database);
    }, 30 * 60 * 1000);
    cleanupTimer.unref?.();
  }

  function stopBackgroundJobs() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (cleanupTimer) {
      clearInterval(cleanupTimer);
      cleanupTimer = null;
    }
  }

  function resolveLane(urlObj, bodyLane = null) {
    const raw = (bodyLane || urlObj.searchParams.get('lane') || (config.previewMode ? 'sim' : 'live')).toLowerCase();
    return raw === 'sim' ? 'sim' : 'live';
  }

  async function handleRequest(req, res) {
    try {
      let urlObj;
      try {
        urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      } catch {
        const err = new Error('Malformed request URL');
        err.statusCode = 400;
        err.code = 'BAD_REQUEST';
        throw err;
      }
      const pathname = urlObj.pathname;
      const method = (req.method || 'GET').toUpperCase();

      // Health check (used by Docker healthcheck and SoloHost)
      if (method === 'GET' && pathname === '/healthz') {
        const probe = database.prepare('SELECT 1 AS ok').get();
        return sendJson(res, 200, {
          ok: probe?.ok === 1,
          service: 'cleartill',
          version: config.version,
          previewMode: config.previewMode,
          db: 'ok',
          utc: new Date().toISOString()
        });
      }

      if (method === 'GET' && pathname === '/privacy') {
        return sendText(res, 200, 'text/html; charset=utf-8', PRIVACY_HTML);
      }

      if (method === 'GET' && pathname === '/terms') {
        return sendText(res, 200, 'text/html; charset=utf-8', TERMS_HTML);
      }

      // Ensure preview session cookie for API and page requests
      const sessionId = ensurePreviewSession(req, res, database);

      if (method === 'GET' && pathname === '/api/status') {
        const settings = getRuntimeSettings();
        expireStaleOrders(database, { lane: 'live' });
        expireStaleOrders(database, { lane: 'sim', sessionId });

        const livePending = database.prepare(`SELECT COUNT(*) AS cnt FROM orders WHERE status IN ('PENDING','UNDERPAID','LATE_PAYMENT_REVIEW')`).get().cnt;
        const liveUnmatched = database.prepare(`SELECT COUNT(*) AS cnt FROM unmatched_events WHERE status = 'OPEN'`).get().cnt;
        const liveQuarantined = database.prepare(`SELECT COUNT(*) AS cnt FROM quarantined_events`).get().cnt;

        const simPending = database.prepare(`SELECT COUNT(*) AS cnt FROM sim_orders WHERE session_id = ? AND status IN ('PENDING','UNDERPAID','LATE_PAYMENT_REVIEW')`).get(sessionId).cnt;
        const simUnmatched = database.prepare(`SELECT COUNT(*) AS cnt FROM sim_unmatched_events WHERE session_id = ? AND status = 'OPEN'`).get(sessionId).cnt;
        const simQuarantined = database.prepare(`SELECT COUNT(*) AS cnt FROM sim_quarantined_events WHERE session_id = ?`).get(sessionId).cnt;

        const activeMerchantAddress = settings.merchantAddress || DEMO_MERCHANT_ADDRESS;
        const activeMerchantAddressShort = shortAddress(activeMerchantAddress);

        return sendJson(res, 200, {
          version: config.version,
          utc: new Date().toISOString(),
          settings: {
            ...settings,
            merchantAddressShort: shortAddress(settings.merchantAddress || (config.previewMode ? DEMO_MERCHANT_ADDRESS : '')),
            demoMerchantAddress: DEMO_MERCHANT_ADDRESS,
            activeMerchantAddress,
            activeMerchantAddressShort,
            defaultQrSvg: renderQrSvg(activeMerchantAddress, {
              pixelSize: 176,
              fg: '#1a1c1b',
              bg: '#ffffff',
              label: `Merchant Pi public address ${activeMerchantAddressShort}`
            })
          },
          horizon: pollerHealth.snapshot(),
          counts: {
            live: { pending: livePending, unmatchedOpen: liveUnmatched, quarantined: liveQuarantined },
            sim: { pending: simPending, unmatchedOpen: simUnmatched, quarantined: simQuarantined }
          }
        });
      }

      if (method === 'POST' && pathname === '/api/settings') {
        const body = await readJsonBody(req);

        // Zero-Secret Guard checks address strictly and text fields with 12-word mnemonic threshold
        if (typeof body.merchantAddress === 'string') {
          const secretCheck = detectSecretInput(body.merchantAddress, { mode: 'strict' });
          if (secretCheck.blocked) {
            return sendJson(res, 400, { ok: false, code: secretCheck.code, error: secretCheck.message });
          }
        }
        if (typeof body.storeName === 'string') {
          const secretCheck = detectSecretInput(body.storeName, { mode: 'text' });
          if (secretCheck.blocked) {
            return sendJson(res, 400, { ok: false, code: secretCheck.code, error: secretCheck.message });
          }
        }

        if (config.previewMode) {
          return sendJson(res, 403, {
            ok: false,
            code: 'PREVIEW_READ_ONLY',
            error: 'Live merchant settings are locked in Preview Read-Only mode. Deploy locally via SoloHost or Docker to bind your own G... address.'
          });
        }

        const nowMs = Date.now();
        if (body.merchantAddress !== undefined) {
          const rawAddr = String(body.merchantAddress).trim();
          if (rawAddr === '') {
            setSetting(database, 'merchant_address', '', nowMs);
          } else {
            const valid = validatePublicAddress(rawAddr);
            if (!valid.ok) {
              return sendJson(res, 400, { ok: false, code: valid.code, error: valid.message });
            }
            setSetting(database, 'merchant_address', valid.address, nowMs);
          }
        }

        if (body.storeName !== undefined) {
          const cleanName = String(body.storeName).trim().slice(0, 80);
          if (cleanName) setSetting(database, 'store_name', cleanName, nowMs);
        }

        if (body.pollIntervalSeconds !== undefined) {
          const sec = Number.parseInt(String(body.pollIntervalSeconds), 10);
          if (!Number.isFinite(sec) || sec < 3 || sec > 300) {
            return sendJson(res, 400, { ok: false, error: 'pollIntervalSeconds must be between 3 and 300.' });
          }
          setSetting(database, 'poll_interval_seconds', String(sec), nowMs);
        }

        if (body.orderTimeoutMinutes !== undefined) {
          const mins = Number.parseInt(String(body.orderTimeoutMinutes), 10);
          if (!Number.isFinite(mins) || mins < 1 || mins > 120) {
            return sendJson(res, 400, { ok: false, error: 'orderTimeoutMinutes must be between 1 and 120.' });
          }
          setSetting(database, 'order_timeout_minutes', String(mins), nowMs);
        }

        const updated = getRuntimeSettings();
        return sendJson(res, 200, { ok: true, settings: updated });
      }

      if (method === 'GET' && pathname === '/api/orders') {
        const lane = resolveLane(urlObj);
        expireStaleOrders(database, { lane, sessionId });
        const orders = listOrders(database, { lane, sessionId, limit: 60 }).map(enrichOrderWithQr);
        return sendJson(res, 200, { lane, orders });
      }

      if (method === 'POST' && pathname === '/api/orders') {
        const body = await readJsonBody(req);
        const lane = resolveLane(urlObj, body.lane);

        if (config.previewMode && lane === 'live') {
          return sendJson(res, 403, {
            ok: false,
            code: 'PREVIEW_READ_ONLY',
            error: 'Live order writes are disabled in Preview Mode. Use the Simulated Checkout lane or Live Mainnet Read-Only fetcher.'
          });
        }

        if (typeof body.itemNote === 'string') {
          const secretCheck = detectSecretInput(body.itemNote, { mode: 'text' });
          if (secretCheck.blocked) {
            return sendJson(res, 400, { ok: false, code: secretCheck.code, error: secretCheck.message });
          }
        }

        const settings = getRuntimeSettings();
        const merchantAddress = lane === 'live'
          ? settings.merchantAddress
          : (settings.merchantAddress || DEMO_MERCHANT_ADDRESS);

        if (!merchantAddress) {
          return sendJson(res, 400, {
            ok: false,
            code: 'MERCHANT_ADDRESS_REQUIRED',
            error: 'Configure your public G... Pi merchant address in Counter Settings before creating a live order.'
          });
        }

        const created = createOrder(database, {
          lane,
          sessionId: lane === 'sim' ? sessionId : null,
          baseAmountPi: String(body.amountPi ?? body.baseAmountPi ?? ''),
          itemNote: String(body.itemNote ?? ''),
          merchantAddress,
          storeName: settings.storeName,
          timeoutMinutes: settings.orderTimeoutMinutes
        });

        return sendJson(res, 201, { ok: true, order: enrichOrderWithQr(created) });
      }

      // Order sub-routes: /api/orders/:id, /receipt.json, /receipt.html, /cancel, /confirm-late, /refund
      const orderMatch = pathname.match(/^\/api\/orders\/([a-zA-Z0-9_-]+)(?:\/([a-zA-Z0-9._-]+))?$/);
      if (orderMatch) {
        const orderId = orderMatch[1];
        const subAction = orderMatch[2] || '';

        if (method === 'GET' && !subAction) {
          const lane = resolveLane(urlObj);
          const order = getOrderWithPayments(database, { lane, sessionId, orderId });
          if (!order) return sendJson(res, 404, { ok: false, error: 'Order not found' });
          return sendJson(res, 200, { ok: true, order: enrichOrderWithQr(order) });
        }

        if (method === 'GET' && subAction === 'receipt.json') {
          const lane = resolveLane(urlObj);
          const order = getOrderWithPayments(database, { lane, sessionId, orderId });
          if (!order || !order.receiptBundle) {
            return sendJson(res, 404, { ok: false, error: 'Settled receipt not available for this order' });
          }
          return sendText(
            res,
            200,
            'application/json; charset=utf-8',
            `${JSON.stringify(order.receiptBundle, null, 2)}\n`,
            { 'Content-Disposition': `attachment; filename="cleartill-receipt-${sanitizeFilenamePart(order.orderMemo, 'order')}.json"` }
          );
        }

        if (method === 'GET' && subAction === 'receipt.html') {
          const lane = resolveLane(urlObj);
          const order = getOrderWithPayments(database, { lane, sessionId, orderId });
          if (!order || !order.receiptBundle) {
            return sendJson(res, 404, { ok: false, error: 'Settled receipt not available for this order' });
          }
          const html = renderReceiptHtml(order.receiptBundle);
          return sendText(res, 200, 'text/html; charset=utf-8', html, {
            'Content-Disposition': `attachment; filename="cleartill-receipt-${sanitizeFilenamePart(order.orderMemo, 'order')}.html"`
          });
        }

        if (method === 'POST' && subAction === 'cancel') {
          const body = await readJsonBody(req);
          const lane = resolveLane(urlObj, body.lane);
          if (config.previewMode && lane === 'live') {
            return sendJson(res, 403, { ok: false, error: 'Live lane is read-only in Preview Mode' });
          }
          const updated = cancelOrder(database, { lane, sessionId, orderId });
          return sendJson(res, 200, { ok: true, order: enrichOrderWithQr(updated) });
        }

        if (method === 'POST' && subAction === 'confirm-late') {
          const body = await readJsonBody(req);
          const lane = resolveLane(urlObj, body.lane);
          if (config.previewMode && lane === 'live') {
            return sendJson(res, 403, { ok: false, error: 'Live lane is read-only in Preview Mode' });
          }
          const summary = confirmLatePayment(database, { lane, sessionId, orderId });
          const updated = getOrderWithPayments(database, { lane, sessionId, orderId });
          return sendJson(res, 200, { ok: true, summary, order: enrichOrderWithQr(updated) });
        }

        if (method === 'POST' && subAction === 'refund') {
          const body = await readJsonBody(req);
          const lane = resolveLane(urlObj, body.lane);
          if (config.previewMode && lane === 'live') {
            return sendJson(res, 403, { ok: false, error: 'Live lane is read-only in Preview Mode' });
          }
          const updated = recordOrderRefundNote(database, { lane, sessionId, orderId, note: body.note || '' });
          return sendJson(res, 200, { ok: true, order: enrichOrderWithQr(updated) });
        }
      }

      if (method === 'GET' && pathname === '/api/unmatched') {
        const lane = resolveLane(urlObj);
        const events = listUnmatchedEvents(database, { lane, sessionId, limit: 60 });
        return sendJson(res, 200, { lane, events });
      }

      const unmatchedMatch = pathname.match(/^\/api\/unmatched\/(\d+)\/(link|resolve)$/);
      if (method === 'POST' && unmatchedMatch) {
        const unmatchedId = Number.parseInt(unmatchedMatch[1], 10);
        const action = unmatchedMatch[2];
        const body = await readJsonBody(req);
        const lane = resolveLane(urlObj, body.lane);
        if (config.previewMode && lane === 'live') {
          return sendJson(res, 403, { ok: false, error: 'Live lane is read-only in Preview Mode' });
        }
        if (action === 'link') {
          if (!body.orderId) return sendJson(res, 400, { ok: false, error: 'orderId is required' });
          const summary = linkUnmatchedToOrder(database, {
            lane,
            sessionId,
            unmatchedId,
            orderId: String(body.orderId)
          });
          return sendJson(res, 200, { ok: true, summary });
        }
        const resolved = resolveUnmatchedEvent(database, {
          lane,
          sessionId,
          unmatchedId,
          resolution: body.resolution || 'REFUNDED',
          note: body.note || ''
        });
        return sendJson(res, 200, { ok: true, resolved });
      }

      if (method === 'GET' && pathname === '/api/quarantine') {
        const lane = resolveLane(urlObj);
        const events = listQuarantinedEvents(database, { lane, sessionId, limit: 60 });
        return sendJson(res, 200, { lane, events });
      }

      const quarantinePromoteMatch = pathname.match(/^\/api\/quarantine\/(\d+)\/promote$/);
      if (method === 'POST' && quarantinePromoteMatch) {
        const quarantineId = Number.parseInt(quarantinePromoteMatch[1], 10);
        const body = await readJsonBody(req);
        const lane = resolveLane(urlObj, body.lane);
        if (config.previewMode && lane === 'live') {
          return sendJson(res, 403, { ok: false, error: 'Live lane is read-only in Preview Mode' });
        }
        const promoted = promoteQuarantinedEvent(database, { lane, sessionId, quarantineId });
        return sendJson(res, 200, { ok: true, promoted });
      }

      if (method === 'POST' && pathname === '/api/poll-now') {
        if (config.previewMode) {
          return sendJson(res, 403, {
            ok: false,
            code: 'PREVIEW_READ_ONLY',
            error: 'Live background polling is disabled in Preview Mode.'
          });
        }
        const result = await runPollCycle();
        return sendJson(res, 200, result);
      }

      if (method === 'POST' && pathname === '/api/verify-tx') {
        const body = await readJsonBody(req);
        const txHash = String(body.txHash || '').trim();
        const lane = resolveLane(urlObj, body.lane);
        const secretCheck = detectSecretInput(txHash, { mode: 'strict' });
        if (secretCheck.blocked) {
          return sendJson(res, 400, { ok: false, code: secretCheck.code, error: secretCheck.message });
        }

        const result = await horizonClient.verifyTxOnHorizon(txHash);
        if (!result.exists) {
          if (lane === 'sim' || !config.previewMode) {
            recordFakeTxQuarantine(database, { lane, sessionId, txHash });
          }
          return sendJson(res, 200, {
            ok: false,
            verified: false,
            code: result.code,
            error: result.message
          });
        }

        const firstPay = result.payments[0];
        let receiptBundle = null;
        if (firstPay) {
          receiptBundle = buildReceiptBundle({
            lane: 'live',
            order: {
              id: `mainnet_tx_${result.txHash.slice(0, 12)}`,
              order_memo: result.memo || 'MAINNET-TX',
              item_note: 'Direct Mainnet TxID Verification',
              expected_amount_stroops: firstPay.amountStroops.toString(),
              paid_amount_stroops: firstPay.amountStroops.toString(),
              status: 'PAID',
              merchant_address: firstPay.toAddress,
              store_name: 'Pi Mainnet Public Ledger (Read-Only)'
            },
            payments: result.payments.map((p) => ({
              tx_hash: p.txHash,
              op_id: p.opId,
              amount_stroops: p.amountStroops.toString(),
              memo: p.memo,
              created_at_utc: p.createdAtUtc
            })),
            storeName: 'Pi Mainnet Public Ledger (Read-Only)',
            merchantAddress: firstPay.toAddress,
            issuedAtUtc: result.createdAtUtc
          });
        }

        return sendJson(res, 200, {
          ok: true,
          verified: true,
          txHash: result.txHash,
          createdAtUtc: result.createdAtUtc,
          ledger: result.ledger,
          memoType: result.memoType,
          memo: result.memo,
          operationCount: result.operationCount,
          explorerUrl: explorerTxUrl(result.txHash),
          payments: result.payments.map((p) => ({
            txHash: p.txHash,
            opId: p.opId,
            fromAddress: p.fromAddress,
            toAddress: p.toAddress,
            amountStroops: p.amountStroops.toString(),
            amountPi: formatStroopsToPi(p.amountStroops, { minDecimals: 4 }),
            createdAtUtc: p.createdAtUtc
          })),
          receiptBundle
        });
      }

      if (method === 'GET' && pathname === '/api/z-report') {
        const lane = resolveLane(urlObj);
        const date = urlObj.searchParams.get('date');
        expireStaleOrders(database, { lane, sessionId, nowMs: Date.now() });
        const report = buildZReport(database, { lane, sessionId, date });
        return sendJson(res, 200, report);
      }

      if (method === 'GET' && pathname === '/api/z-report.csv') {
        const lane = resolveLane(urlObj);
        const date = urlObj.searchParams.get('date');
        expireStaleOrders(database, { lane, sessionId, nowMs: Date.now() });
        const report = buildZReport(database, { lane, sessionId, date });
        const csv = formatZReportCsv(report);
        return sendText(res, 200, 'text/csv; charset=utf-8', csv, {
          'Content-Disposition': `attachment; filename="cleartill-zreport-${sanitizeFilenamePart(report.lane, 'live')}-${sanitizeFilenamePart(report.date, 'report')}.csv"`
        });
      }

      if (method === 'POST' && pathname === '/api/preview/live-mainnet') {
        const t0 = performance.now();
        try {
          const livePayments = await horizonClient.fetchLatestMainnetPayments({ limit: 5 });
          const latencyMs = Math.round(performance.now() - t0);
          pollerHealth.recordSuccess(Date.now());

          const items = livePayments.map((p) => {
            const quarantineFlag = classifyQuarantine(p);
            const bundle = buildReceiptBundle({
              lane: 'live',
              order: {
                id: `mainnet_${p.opId}`,
                order_memo: p.memo || 'NO-MEMO',
                item_note: 'Pi Mainnet Live Read-Only Payment',
                expected_amount_stroops: p.amountStroops.toString(),
                paid_amount_stroops: p.amountStroops.toString(),
                status: 'PAID',
                merchant_address: p.toAddress,
                store_name: 'Pi Mainnet Public Ledger (Read-Only)'
              },
              payments: [
                {
                  tx_hash: p.txHash,
                  op_id: p.opId,
                  amount_stroops: p.amountStroops.toString(),
                  memo: p.memo,
                  created_at_utc: p.createdAtUtc
                }
              ],
              storeName: 'Pi Mainnet Public Ledger (Read-Only)',
              merchantAddress: p.toAddress,
              issuedAtUtc: p.createdAtUtc
            });

            return {
              txHash: p.txHash,
              opId: p.opId,
              fromAddress: p.fromAddress,
              toAddress: p.toAddress,
              fromShort: shortAddress(p.fromAddress),
              toShort: shortAddress(p.toAddress),
              amountStroops: p.amountStroops.toString(),
              amountPi: formatStroopsToPi(p.amountStroops, { minDecimals: 4 }),
              memoType: p.memoType,
              memo: p.memo,
              operationCount: p.operationCount,
              createdAtUtc: p.createdAtUtc,
              explorerUrl: explorerTxUrl(p.txHash),
              quarantineFlag,
              receiptBundle: bundle
            };
          });

          return sendJson(res, 200, {
            ok: true,
            source: config.horizonUrl,
            latencyMs,
            fetchedAtUtc: new Date().toISOString(),
            count: items.length,
            payments: items
          });
        } catch (err) {
          pollerHealth.recordFailure(err, Date.now());
          return sendJson(res, 502, {
            ok: false,
            code: 'HORIZON_DEGRADED',
            error: err instanceof Error ? err.message : String(err),
            health: pollerHealth.snapshot()
          });
        }
      }

      if (method === 'POST' && pathname === '/api/preview/live-mainnet/receipt.html') {
        const body = await readJsonBody(req);
        const check = verifyReceiptBundle(body);
        if (!check.valid) {
          return sendJson(res, 400, { ok: false, error: check.error || 'Invalid receipt bundle' });
        }
        const html = renderReceiptHtml(body);
        const safeId = sanitizeFilenamePart(body.payload.order_id, 'mainnet');
        return sendText(res, 200, 'text/html; charset=utf-8', html, {
          'Content-Disposition': `attachment; filename="cleartill-mainnet-receipt-${safeId}.html"`
        });
      }

      const simMatch = pathname.match(/^\/api\/preview\/simulate\/([a-z0-9-]+)$/);
      if (method === 'POST' && simMatch) {
        const scenario = simMatch[1];
        const settings = getRuntimeSettings();
        const result = runSimulatedScenario(database, {
          sessionId,
          scenario,
          merchantAddress: settings.merchantAddress || DEMO_MERCHANT_ADDRESS,
          storeName: settings.storeName
        });
        if (result.order) {
          result.order = enrichOrderWithQr(result.order);
        }
        return sendJson(res, 200, { ok: true, ...result });
      }

      const simPayMatch = pathname.match(/^\/api\/preview\/orders\/([a-zA-Z0-9_-]+)\/simulate-payment$/);
      if (method === 'POST' && simPayMatch) {
        const body = await readJsonBody(req);
        const simulated = simulateOrderPayment(database, { sessionId, orderId: simPayMatch[1], mode: String(body.mode || '') });
        return sendJson(res, 200, { ok: true, ...simulated, order: enrichOrderWithQr(simulated.order) });
      }

      if (method === 'POST' && pathname === '/api/preview/reset') {
        clearSimSession(database, sessionId);
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'GET' && pathname === '/api/qr') {
        const text = urlObj.searchParams.get('text') || '';
        if (!text || text.length > 210) {
          return sendJson(res, 400, { ok: false, error: 'QR text must be between 1 and 210 characters.' });
        }
        const secretCheck = detectSecretInput(text);
        if (secretCheck.blocked) {
          return sendJson(res, 400, { ok: false, code: secretCheck.code, error: secretCheck.message });
        }
        const svg = renderQrSvg(text, { pixelSize: 176, fg: '#1a1c1b', bg: '#ffffff' });
        return sendText(res, 200, 'image/svg+xml; charset=utf-8', svg);
      }

      // Static assets
      if (method === 'GET' || method === 'HEAD') {
        let decodedPathname;
        try {
          decodedPathname = decodeURIComponent(pathname);
        } catch {
          return sendJson(res, 400, { ok: false, code: 'BAD_REQUEST', error: 'Invalid path encoding' });
        }
        const relPath = decodedPathname === '/' ? 'index.html' : decodedPathname.replace(/^\/+/, '');
        const safePath = path.resolve(PUBLIC_DIR, relPath);
        if (!safePath.startsWith(PUBLIC_DIR_PREFIX) || !fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
          return sendJson(res, 404, { ok: false, error: 'Not found' });
        }
        const ext = path.extname(safePath).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        const content = fs.readFileSync(safePath);
        applyCommonHeaders(res);
        res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300' });
        if (method === 'HEAD') {
          res.end();
        } else {
          res.end(content);
        }
        return;
      }

      return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    } catch (err) {
      if (res.headersSent) {
        res.end();
        return;
      }
      const status = err && Number.isInteger(err.statusCode) ? err.statusCode : 500;
      return sendJson(res, status, {
        ok: false,
        code: err?.code || 'INTERNAL_ERROR',
        error: err instanceof Error ? err.message : String(err)
      });
    }
  }

  const server = http.createServer((req, res) => {
    Promise.resolve(handleRequest(req, res)).catch((err) => {
      if (!res.headersSent) {
        sendJson(res, 500, {
          ok: false,
          code: 'INTERNAL_ERROR',
          error: err instanceof Error ? err.message : 'Unexpected server error'
        });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });

  return {
    server,
    db: database,
    horizon: horizonClient,
    pollerHealth,
    config,
    runPollCycle,
    startBackgroundJobs,
    stopBackgroundJobs,
    close() {
      stopBackgroundJobs();
      return new Promise((resolve) => {
        server.close(() => {
          try {
            database.close();
          } catch {
            // ignore already closed
          }
          resolve();
        });
        server.closeAllConnections?.();
      });
    }
  };
}

const isDirectMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectMain) {
  const config = loadConfig();
  const app = createApp({ config });
  app.startBackgroundJobs();

  app.server.listen(config.listenPort, config.host, () => {
    console.log(
      `ClearTill v${config.version} listening on http://${config.host}:${config.listenPort} ` +
      `(previewMode=${config.previewMode}, horizon=${config.horizonUrl}, db=${config.dbPath})`
    );
  });

  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
