import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import { loadConfig } from '../src/config.mjs';
import { openDatabase } from '../src/db.mjs';
import { HorizonClient } from '../src/horizon.mjs';
import { buildReceiptBundle, canonicalJson, sha256Hex, verifyReceiptBundle } from '../src/receipt.mjs';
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

test('API: /healthz, SoloHost CSP (P0-6), Zero-Secret Guard field modes (P0-7), and amount bounds (P0-5)', async () => {
  const { app, baseUrl } = await startTestServer({ previewMode: false });
  try {
    const res = await fetch(`${baseUrl}/healthz`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-frame-options'), null);
    // P0-6: In SoloHost local mode (PREVIEW_MODE=false), omit frame-ancestors so Pi Desktop iframe works
    assert.equal((res.headers.get('content-security-policy') || '').includes('frame-ancestors'), false);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.version, '1.0.0');

    // Reject S... secret seed (including quoted/numbered wrappers)
    const seedRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ merchantAddress: `"S${'A'.repeat(55)}"` })
    });
    assert.equal(seedRes.status, 400);
    const seedJson = await seedRes.json();
    assert.equal(seedJson.code, 'SECRET_SEED_BLOCKED');

    // P0-7: Reject 6-word mnemonic in strict fields (merchantAddress & verify-tx)
    const addrMnemonicRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ merchantAddress: '1. alpha 2. bravo 3. charlie 4. delta 5. echo 6. foxtrot' })
    });
    assert.equal(addrMnemonicRes.status, 400);
    assert.equal((await addrMnemonicRes.json()).code, 'MNEMONIC_BLOCKED');

    const txMnemonicRes = await fetch(`${baseUrl}/api/verify-tx`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ txHash: 'alpha bravo charlie delta echo foxtrot' })
    });
    assert.equal(txMnemonicRes.status, 400);
    assert.equal((await txMnemonicRes.json()).code, 'MNEMONIC_BLOCKED');

    // P0-7: Allow legitimate 6-word itemNote & storeName without false positive
    const legitOrderRes = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lane: 'live',
        amountPi: '2.00',
        itemNote: 'Custom logo design for client website'
      })
    });
    assert.equal(legitOrderRes.status, 201);
    const legitOrder = await legitOrderRes.json();
    assert.equal(legitOrder.order.itemNote, 'Custom logo design for client website');

    // P0-7: Reject 12-word mnemonic passphrase in order itemNote
    const mnemonicRes = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        lane: 'live',
        amountPi: '2.00',
        itemNote: 'abandon ability able about above absent absorb abstract absurd abuse access accident'
      })
    });
    assert.equal(mnemonicRes.status, 400);
    const mnemonicJson = await mnemonicRes.json();
    assert.equal(mnemonicJson.code, 'MNEMONIC_BLOCKED');

    // P0-5: Reject malformed "5." and oversized amounts with HTTP 400 (never 500)
    const badDotRes = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lane: 'live', amountPi: '5.', itemNote: 'Espresso' })
    });
    assert.equal(badDotRes.status, 400);

    const hugeAmtRes = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lane: 'live', amountPi: '100000000001', itemNote: 'Oversized' })
    });
    assert.equal(hugeAmtRes.status, 400);
    assert.equal((await hugeAmtRes.json()).code, 'MAX_ORDER_AMOUNT');

    // Save valid runtime settings (including 6-word storeName) and verify reflected in /api/status
    const saveRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        merchantAddress: DEMO_MERCHANT_ADDRESS,
        storeName: 'Custom logo design for client website',
        pollIntervalSeconds: 20,
        orderTimeoutMinutes: 10
      })
    });
    assert.equal(saveRes.status, 200);
    await saveRes.json();
    const statusJson = await (await fetch(`${baseUrl}/api/status`)).json();
    assert.equal(statusJson.settings.storeName, 'Custom logo design for client website');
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

    // P0-6: Preview Mode includes frame-ancestors 'self' and omits X-Frame-Options
    assert.equal(resA.headers.get('x-frame-options'), null);
    assert.ok((resA.headers.get('content-security-policy') || '').includes("frame-ancestors 'self'"));

    // P2-4: POST /api/poll-now is guarded in Preview Mode
    const pollBlocked = await fetch(`${baseUrl}/api/poll-now`, {
      method: 'POST',
      headers: { Cookie: cookieA }
    });
    assert.equal(pollBlocked.status, 403);
    assert.equal((await pollBlocked.json()).code, 'PREVIEW_READ_ONLY');

    // P1-3: Promote SPAM_MEMO quarantined event via API in sim lane and link to an order
    const qList = await (await fetch(`${baseUrl}/api/quarantine?lane=sim`, { headers: { Cookie: cookieA } })).json();
    const spamEv = qList.events.find((e) => e.reason === 'SPAM_MEMO');
    assert.ok(spamEv, 'Expected SPAM_MEMO event from spam-dust scenario');

    const promoteRes = await fetch(`${baseUrl}/api/quarantine/${spamEv.id}/promote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ lane: 'sim' })
    });
    assert.equal(promoteRes.status, 200);
    const promoteJson = await promoteRes.json();
    assert.equal(promoteJson.ok, true);
    assert.equal(promoteJson.promoted.reason, 'PROMOTED_FROM_QUARANTINE');

    const newOrderRes = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ lane: 'sim', amountPi: '0.05', itemNote: 'Recovered item' })
    });
    assert.equal(newOrderRes.status, 201);
    const { order: targetOrder } = await newOrderRes.json();

    const linkRes = await fetch(`${baseUrl}/api/unmatched/${promoteJson.promoted.unmatchedId}/link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ lane: 'sim', orderId: targetOrder.id })
    });
    assert.equal(linkRes.status, 200);
    const linkJson = await linkRes.json();
    assert.equal(linkJson.ok, true);
  } finally {
    await app.close();
  }
});

test('API: P0-2 poll 2nd pass 0 DUPLICATE_REPLAY, P0-3 malformed Host safety, P0-4 XSS & filename sanitization, P2-1/P2-2/P2-3 routes', async () => {
  const txHash = 'b'.repeat(64);
  let dynamicPaymentRecord = null;
  const mockHorizon = new HorizonClient({
    baseUrl: 'https://api.mainnet.minepi.com',
    fetchImpl: async (url) => {
      if (String(url).includes('/payments?')) {
        return new Response(JSON.stringify({
          _embedded: {
            records: dynamicPaymentRecord ? [dynamicPaymentRecord] : []
          }
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        memo_type: 'text',
        memo: dynamicPaymentRecord?.testMemo || '',
        successful: true,
        operation_count: 1,
        created_at: dynamicPaymentRecord?.created_at || new Date().toISOString()
      }), { status: 200 });
    }
  });

  const { app, baseUrl } = await startTestServer({ previewMode: false, horizon: mockHorizon });
  const { port } = app.server.address();
  try {
    // P0-2: Create order, poll once (MATCHED), poll 2nd time (ALREADY_RECORDED, 0 DUPLICATE_REPLAY)
    const ordRes = await fetch(`${baseUrl}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lane: 'live', amountPi: '3.00', itemNote: 'Matcha Latte' })
    });
    assert.equal(ordRes.status, 201);
    const { order } = await ordRes.json();

    dynamicPaymentRecord = {
      id: '777001',
      type: 'payment',
      asset_type: 'native',
      from: DEMO_MERCHANT_ADDRESS,
      to: DEMO_MERCHANT_ADDRESS,
      amount: order.expectedAmountPi,
      transaction_hash: txHash,
      transaction_successful: true,
      created_at: new Date().toISOString(),
      testMemo: order.orderMemo
    };

    const poll1 = await app.runPollCycle();
    assert.equal(poll1.ok, true);
    assert.equal(poll1.matched, 1);

    const poll2 = await app.runPollCycle();
    assert.equal(poll2.ok, true);
    assert.equal(poll2.alreadyRecorded, 1);
    assert.equal(poll2.duplicates, 0);

    const qAfter = await (await fetch(`${baseUrl}/api/quarantine?lane=live`)).json();
    assert.equal(qAfter.events.filter((e) => e.reason === 'DUPLICATE_REPLAY').length, 0);

    // P0-3: Malformed Host header does NOT crash server
    const rawResp = await new Promise((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port, path: '/healthz', method: 'GET', headers: { Host: 'bad:host:port' } },
        (res) => {
          let data = '';
          res.on('data', (chunk) => { data += chunk; });
          res.on('end', () => resolve({ status: res.statusCode, body: data }));
        }
      );
      req.on('error', reject);
      req.end();
    });
    assert.ok(rawResp.status === 200 || rawResp.status === 400);
    // Server stays alive for subsequent requests
    const aliveRes = await fetch(`${baseUrl}/healthz`);
    assert.equal(aliveRes.status, 200);

    // P0-4: Receipt HTML endpoint blocks javascript: explorer_url and sanitizes Content-Disposition filename
    const craftedBundle = buildReceiptBundle({
      lane: 'live',
      order: {
        id: 'evil"../header\r\ninject;id',
        order_memo: 'CT-XSS1',
        item_note: 'Test',
        expected_amount_stroops: '10000000',
        paid_amount_stroops: '10000000',
        status: 'PAID',
        merchant_address: DEMO_MERCHANT_ADDRESS,
        store_name: 'Test Store'
      },
      payments: [
        {
          tx_hash: 'c'.repeat(64),
          op_id: '8881',
          amount_stroops: '10000000',
          memo: 'CT-XSS1',
          created_at_utc: '2026-12-13T01:00:00Z'
        }
      ],
      storeName: 'Test Store',
      merchantAddress: DEMO_MERCHANT_ADDRESS,
      issuedAtUtc: '2026-12-13T01:00:05Z'
    });
    craftedBundle.payload.payments[0].explorer_url = 'javascript:alert(1)';
    craftedBundle.receipt_sha256 = sha256Hex(canonicalJson(craftedBundle.payload));

    const htmlRes = await fetch(`${baseUrl}/api/preview/live-mainnet/receipt.html`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(craftedBundle)
    });
    assert.equal(htmlRes.status, 200);
    const cd = htmlRes.headers.get('content-disposition') || '';
    assert.equal(cd, 'attachment; filename="cleartill-mainnet-receipt-evilheaderinjectid.html"');
    const htmlBody = await htmlRes.text();
    assert.equal(/href\s*=\s*"javascript:/i.test(htmlBody), false);

    // P2-1: /privacy and /terms return HTTP 200 HTML
    const privRes = await fetch(`${baseUrl}/privacy`);
    assert.equal(privRes.status, 200);
    assert.ok((privRes.headers.get('content-type') || '').includes('text/html'));
    const termsRes = await fetch(`${baseUrl}/terms`);
    assert.equal(termsRes.status, 200);
    assert.ok((termsRes.headers.get('content-type') || '').includes('text/html'));

    // P2-2: Path traversal rejected with 404
    const trav1 = await fetch(`${baseUrl}/..%2fpackage.json`);
    assert.equal(trav1.status, 404);
    const trav2 = await fetch(`${baseUrl}/../public-secret/secret.txt`);
    assert.equal(trav2.status, 404);

    // P2-3: Invalid Z-report date returns HTTP 400
    const badDateRes = await fetch(`${baseUrl}/api/z-report?date=2026-99-99&lane=live`);
    assert.equal(badDateRes.status, 400);
    assert.equal((await badDateRes.json()).code, 'INVALID_DATE');
    const badDate2 = await fetch(`${baseUrl}/api/z-report?date=2026-02-30&lane=live`);
    assert.equal(badDate2.status, 400);
  } finally {
    await app.close();
  }
});

test('UI shell: self-hosted woff2 fonts, font-src CSP, zero external CDN references', async () => {
  const { app, baseUrl } = await startTestServer({ previewMode: true });
  try {
    const pageRes = await fetch(`${baseUrl}/`);
    assert.equal(pageRes.status, 200);
    assert.ok((pageRes.headers.get('content-security-policy') || '').includes("font-src 'self'"));
    const html = await pageRes.text();
    const css = await (await fetch(`${baseUrl}/styles.css`)).text();
    const js = await (await fetch(`${baseUrl}/app.js`)).text();

    // The only absolute URL allowed in the shell is the SVG XML namespace.
    for (const source of [html, css, js]) {
      const urls = source.match(/https?:\/\/[^\s"')]+/g) || [];
      assert.deepEqual(urls.filter((u) => !u.startsWith('http://www.w3.org/2000/svg')), []);
    }

    const fontUrls = [...css.matchAll(/url\((['"]?)(\/fonts\/[^'")]+\.woff2)\1\)/g)].map((m) => m[2]);
    assert.ok(fontUrls.length >= 2, 'styles.css declares self-hosted woff2 fonts');
    for (const fontUrl of new Set(fontUrls)) {
      const fontRes = await fetch(`${baseUrl}${fontUrl}`);
      assert.equal(fontRes.status, 200, fontUrl);
      assert.equal(fontRes.headers.get('content-type'), 'font/woff2');
      const bytes = Buffer.from(await fontRes.arrayBuffer());
      assert.equal(bytes.subarray(0, 4).toString('latin1'), 'wOF2', fontUrl);
    }
  } finally {
    await app.close();
  }
});

test('API: sim-lane test payments drive an open order through Partly paid to Paid', async () => {
  const { app, baseUrl } = await startTestServer({ previewMode: true });
  try {
    const first = await fetch(`${baseUrl}/api/status`);
    await first.json();
    const cookie = first.headers.get('set-cookie').split(';')[0];
    const post = (url, body) => fetch(`${baseUrl}${url}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(body)
    });

    const created = await (await post('/api/orders', { lane: 'sim', amountPi: '4.50', itemNote: 'Flat White' })).json();
    const orderId = created.order.id;
    assert.equal(created.order.status, 'PENDING');

    const badMode = await post(`/api/preview/orders/${orderId}/simulate-payment`, { mode: 'teleport' });
    assert.equal(badMode.status, 400);

    const partial = await (await post(`/api/preview/orders/${orderId}/simulate-payment`, { mode: 'partial' })).json();
    assert.equal(partial.order.status, 'UNDERPAID');
    assert.ok(BigInt(partial.order.remainingStroops) > 0n);
    assert.ok(partial.order.qrSvg.startsWith('<svg'));

    const noMemoAfterPartial = await post(`/api/preview/orders/${orderId}/simulate-payment`, { mode: 'no-memo' });
    assert.equal(noMemoAfterPartial.status, 409);

    const topUp = await (await post(`/api/preview/orders/${orderId}/simulate-payment`, { mode: 'memo' })).json();
    assert.equal(topUp.order.status, 'PAID');
    assert.equal(topUp.order.remainingStroops, '0');
    assert.equal(verifyReceiptBundle(topUp.order.receiptBundle).valid, true);

    const again = await post(`/api/preview/orders/${orderId}/simulate-payment`, { mode: 'memo' });
    assert.equal(again.status, 409);

    const second = await (await post('/api/orders', { lane: 'sim', amountPi: '2.25', itemNote: 'Filter Coffee' })).json();
    const noMemo = await (await post(`/api/preview/orders/${second.order.id}/simulate-payment`, { mode: 'no-memo' })).json();
    assert.equal(noMemo.order.status, 'PAID');
    assert.equal(noMemo.order.matchMode, 'MODE_B_MICRO_TAG');

    // Live ledger stays untouched by sim-lane test payments
    const liveOrders = await (await fetch(`${baseUrl}/api/orders?lane=live`, { headers: { Cookie: cookie } })).json();
    assert.equal(liveOrders.orders.length, 0);
  } finally {
    await app.close();
  }
});
