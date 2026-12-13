import assert from 'node:assert/strict';
import test from 'node:test';

import { loadConfig } from '../src/config.mjs';
import { openDatabase } from '../src/db.mjs';
import { HorizonClient } from '../src/horizon.mjs';
import { verifyReceiptBundle } from '../src/receipt.mjs';
import { createApp } from '../src/server.mjs';
import { DEMO_MERCHANT_ADDRESS } from '../src/strkey.mjs';

async function startTestServer(opts = {}) {
  const config = loadConfig({
    APP_PORT: '0',
    PORT: '18430',
    HOST: '127.0.0.1',
    DISABLE_POLLER: 'true',
    PREVIEW_MODE: opts.previewMode ? 'true' : 'false',
    MERCHANT_ADDRESS: opts.merchantAddress ?? DEMO_MERCHANT_ADDRESS,
    STORE_NAME: 'Test Counter',
    POLL_INTERVAL_SECONDS: '15',
    ORDER_TIMEOUT_MINUTES: '15'
  });
  const db = openDatabase(':memory:');
  const app = createApp({ config, db, horizon: opts.horizon });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  return { app, baseUrl: `http://127.0.0.1:${port}` };
}

test('API: /healthz, iframe-safe headers (no X-Frame-Options: DENY), and Zero-Secret Guard', async () => {
  const { app, baseUrl } = await startTestServer({ previewMode: false });
  try {
    const res = await fetch(`${baseUrl}/healthz`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-frame-options'), null);
    assert.ok((res.headers.get('content-security-policy') || '').includes('frame-ancestors'));
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.version, '1.0.0');

    // Reject S... secret seed
    const seedRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ merchantAddress: 'S' + 'A'.repeat(55) })
    });
    assert.equal(seedRes.status, 400);
    const seedJson = await seedRes.json();
    assert.equal(seedJson.code, 'SECRET_SEED_BLOCKED');

    // Reject mnemonic passphrase in order itemNote
    const mnemonicRes = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lane: 'live',
        amountPi: '2.00',
        itemNote: 'alpha bravo charlie delta echo foxtrot golf hotel'
      })
    });
    assert.equal(mnemonicRes.status, 400);
    const mnemonicJson = await mnemonicRes.json();
    assert.equal(mnemonicJson.code, 'MNEMONIC_BLOCKED');

    // Save valid runtime settings and verify reflected in /api/status
    const saveRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        merchantAddress: DEMO_MERCHANT_ADDRESS,
        storeName: 'Downtown Coffee',
        pollIntervalSeconds: 20,
        orderTimeoutMinutes: 10
      })
    });
    assert.equal(saveRes.status, 200);
    await saveRes.json();
    const statusJson = await (await fetch(`${baseUrl}/api/status`)).json();
    assert.equal(statusJson.settings.storeName, 'Downtown Coffee');
    assert.equal(statusJson.settings.pollIntervalSeconds, 20);
    assert.equal(statusJson.settings.orderTimeoutMinutes, 10);
  } finally {
    await app.close();
  }
});

test('API: Horizon Degraded outage guard with exponential backoff and zero fake approvals', async () => {
  const failingHorizon = new HorizonClient({
    baseUrl: 'https://horizon.invalid',
    fetchImpl: async () => new Response('Rate limited', { status: 429 })
  });
  const { app, baseUrl } = await startTestServer({ previewMode: false, horizon: failingHorizon });
  try {
    // Create live order
    const ordRes = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lane: 'live', amountPi: '5.00', itemNote: 'Latte' })
    });
    assert.equal(ordRes.status, 201);
    const { order } = await ordRes.json();
    assert.ok(order.qrSvg.includes('<svg'));

    // Trigger poll -> fails with 429 -> HORIZON_DEGRADED, backoff doubles, order stays PENDING
    const p1 = await (await fetch(`${baseUrl}/api/poll-now`, { method: 'POST' })).json();
    assert.equal(p1.ok, false);
    assert.equal(p1.health.state, 'HORIZON_DEGRADED');
    assert.equal(p1.health.consecutiveFailures, 1);
    assert.equal(p1.health.nextPollDelaySeconds, 30);

    const p2 = await (await fetch(`${baseUrl}/api/poll-now`, { method: 'POST' })).json();
    assert.equal(p2.health.consecutiveFailures, 2);
    assert.equal(p2.health.nextPollDelaySeconds, 60);

    const status = await (await fetch(`${baseUrl}/api/status`)).json();
    assert.equal(status.horizon.degraded, true);

    const ordCheck = await (await fetch(`${baseUrl}/api/orders/${order.id}?lane=live`)).json();
    assert.equal(ordCheck.order.status, 'PENDING');
  } finally {
    await app.close();
  }
});

test('API: Preview Mode session isolation, all 6 simulated scenarios, and receipt download/verify', async () => {
  const fakeHorizon = new HorizonClient({
    baseUrl: 'https://api.mainnet.minepi.com',
    fetchImpl: async (url) => {
      if (String(url).includes('/transactions/0000')) {
        return new Response('Not Found', { status: 404 });
      }
      if (String(url).includes('/payments?')) {
        return new Response(JSON.stringify({
          _embedded: {
            records: [
              {
                id: '999001',
                type: 'payment',
                asset_type: 'native',
                from: DEMO_MERCHANT_ADDRESS,
                to: DEMO_MERCHANT_ADDRESS,
                amount: '1.2500000',
                transaction_hash: 'a'.repeat(64),
                transaction_successful: true,
                created_at: '2026-12-13T01:10:00Z'
              }
            ]
          }
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        memo_type: 'none',
        successful: true,
        operation_count: 1,
        created_at: '2026-12-13T01:10:00Z'
      }), { status: 200 });
    }
  });

  const { app, baseUrl } = await startTestServer({ previewMode: true, horizon: fakeHorizon });
  try {
    // Visitor A gets a preview session cookie
    const resA = await fetch(`${baseUrl}/api/status`);
    await resA.json();
    const cookieA = resA.headers.get('set-cookie').split(';')[0];
    assert.ok(cookieA.startsWith('ct_preview_sid='));

    // Visitor B gets a different preview session cookie
    const resB = await fetch(`${baseUrl}/api/status`);
    await resB.json();
    const cookieB = resB.headers.get('set-cookie').split(';')[0];
    assert.notEqual(cookieA, cookieB);

    // Live writes blocked in Preview Mode
    const blockedLive = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ lane: 'live', amountPi: '2.00' })
    });
    await blockedLive.json();
    assert.equal(blockedLive.status, 403);

    // Run all 6 simulated scenarios as Visitor A
    const scenarios = ['memo-paid', 'micro-tag', 'underpaid-topup', 'duplicate-replay', 'fake-txid', 'spam-dust'];
    let lastSettledOrderId = null;
    for (const sc of scenarios) {
      const r = await fetch(`${baseUrl}/api/preview/simulate/${sc}`, {
        method: 'POST',
        headers: { Cookie: cookieA }
      });
      assert.equal(r.status, 200);
      const data = await r.json();
      assert.equal(data.ok, true);
      if (data.order && data.order.receiptBundle) {
        lastSettledOrderId = data.order.id;
      }
    }

    // Download JSON & HTML receipts for Visitor A's settled order and verify SHA-256
    assert.ok(lastSettledOrderId);
    const jsonReceipt = await (await fetch(`${baseUrl}/api/orders/${lastSettledOrderId}/receipt.json?lane=sim`, {
      headers: { Cookie: cookieA }
    })).json();
    assert.equal(verifyReceiptBundle(jsonReceipt).valid, true);

    const htmlReceipt = await (await fetch(`${baseUrl}/api/orders/${lastSettledOrderId}/receipt.html?lane=sim`, {
      headers: { Cookie: cookieA }
    })).text();
    assert.ok(htmlReceipt.includes(jsonReceipt.receipt_sha256));

    // Visitor B sees 0 orders (100% session isolation!)
    const ordersB = await (await fetch(`${baseUrl}/api/orders?lane=sim`, { headers: { Cookie: cookieB } })).json();
    assert.equal(ordersB.orders.length, 0);

    // Live Mainnet Read-Only fetch returns verifiable LIVE_MAINNET receipt bundle
    const liveFetch = await (await fetch(`${baseUrl}/api/preview/live-mainnet`, {
      method: 'POST',
      headers: { Cookie: cookieA }
    })).json();
    assert.equal(liveFetch.ok, true);
    assert.equal(liveFetch.count, 1);
    assert.equal(verifyReceiptBundle(liveFetch.payments[0].receiptBundle).valid, true);
    assert.equal(liveFetch.payments[0].receiptBundle.payload.ledger_mode, 'LIVE_MAINNET');

    // Fake TxID verification returns FAKE_TXID_BLOCKED
    const fakeTx = await (await fetch(`${baseUrl}/api/verify-tx`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ txHash: '0'.repeat(64), lane: 'sim' })
    })).json();
    assert.equal(fakeTx.verified, false);
    assert.equal(fakeTx.code, 'FAKE_TXID_BLOCKED');
  } finally {
    await app.close();
  }
});
