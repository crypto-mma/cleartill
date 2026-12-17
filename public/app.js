(function () {
  'use strict';

  const state = {
    screen: 'charge',
    payOrigin: 'charge',
    receiptOrigin: 'receipts',
    previewMode: false,
    lane: 'live',
    laneInitialized: false,
    keypadInput: '5.00',
    statusData: null,
    defaultMerchantAddress: '',
    defaultMerchantAddressShort: 'GBBWYZ...3DCEZW',
    defaultQrSvg: '',
    storeName: 'Roastery Counter #1',
    orderTimeoutMinutes: 15,
    activeOrder: null,
    sep0007Enabled: false,
    orders: [],
    receipt: null,
    lastLiveMainnetPayments: []
  };

  // --- Pure Canonical JSON & Local SHA-256 (0 network requests) ---
  function canonicalizeValue(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(canonicalizeValue);
    const out = {};
    const keys = Object.keys(value).sort();
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (value[k] !== undefined) out[k] = canonicalizeValue(value[k]);
    }
    return out;
  }

  function canonicalJson(value) {
    return JSON.stringify(canonicalizeValue(value));
  }

  // Fallback pure-JS SHA-256 for non-localhost plain HTTP LAN contexts where SubtleCrypto is absent
  function sha256FallbackHex(str) {
    const bytes = new TextEncoder().encode(str);
    const K = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const bitLen = bytes.length * 8;
    const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
    const padded = new Uint8Array(paddedLen);
    padded.set(bytes);
    padded[bytes.length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(paddedLen - 4, bitLen >>> 0, false);

    const W = new Uint32Array(64);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));

    for (let off = 0; off < paddedLen; off += 64) {
      for (let i = 0; i < 16; i += 1) W[i] = view.getUint32(off + i * 4, false);
      for (let i = 16; i < 64; i += 1) {
        const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
        const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let i = 0; i < 64; i += 1) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0;
        d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, '0')).join('');
  }

  async function localSha256Hex(str) {
    if (window.crypto && window.crypto.subtle && typeof window.crypto.subtle.digest === 'function') {
      const encoded = new TextEncoder().encode(str);
      const hashBuf = await window.crypto.subtle.digest('SHA-256', encoded);
      return Array.from(new Uint8Array(hashBuf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
    return sha256FallbackHex(str);
  }

  // --- Client-Side Zero-Secret Guard ---
  const EMBEDDED_SECRET_SEED_RE = /(?:^|[^A-Z2-7])(S[A-Z2-7]{55})(?:[^A-Z2-7]|$)/i;
  const NUMBERED_WORD_ITEM_RE = /(?:^|[\s,;]+)\d{1,2}[.):\-]\s*([a-z]{3,12})(?=$|[\s,;.)\]"'])/gi;

  function detectClientSecret(raw, mode = 'strict') {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return null;

    // Match secret seeds anywhere inside input (including quoted, numbered, or embedded)
    if (EMBEDDED_SECRET_SEED_RE.test(trimmed)) {
      return 'Zero-Secret Guard: Secret seeds (S...) are strictly blocked. ClearTill only uses public G... receiving addresses.';
    }
    const rawTokens = trimmed.split(/\s+/);
    for (const token of rawTokens) {
      const cleaned = token.replace(/^[^A-Z0-9]+|[^A-Z0-9]+$/gi, '');
      if (/^S[A-Z2-7]{55}$/i.test(cleaned)) {
        return 'Zero-Secret Guard: Secret seeds (S...) are strictly blocked. ClearTill only uses public G... receiving addresses.';
      }
    }

    // Separate mnemonic threshold by field type: strict >= 6 words, normal text >= 12 words
    const minWords = mode === 'text' ? 12 : 6;
    const numberedMatches = Array.from(trimmed.matchAll(NUMBERED_WORD_ITEM_RE));
    if (numberedMatches.length >= minWords) {
      return 'Zero-Secret Guard: Recovery passphrases are strictly blocked. Never enter a 12-word or 24-word passphrase.';
    }
    const withoutNumbers = trimmed.replace(/(?:^|[\s,;]+)\d{1,2}[.):\-]\s*/g, ' ').trim();
    const cleanedTokens = withoutNumbers
      .split(/[\s,;]+/)
      .map((w) => w.replace(/^['"(\[]+|['")\],.!?;:]+$/g, ''))
      .filter(Boolean);
    if (cleanedTokens.length >= minWords && cleanedTokens.every((w) => /^[a-z]{3,12}$/i.test(w))) {
      return 'Zero-Secret Guard: Recovery passphrases are strictly blocked. Never enter a 12-word or 24-word passphrase.';
    }
    return null;
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // --- Domain tables: one place for every status word the UI shows ---
  const ORDER_STATUS = {
    PENDING: { chip: 'Waiting', long: 'Waiting for payment', tone: 'wait', icon: 'clock', open: true },
    UNDERPAID: { chip: 'Partly paid', long: 'Partly paid', tone: 'wait', icon: 'clock', open: true },
    LATE_PAYMENT_REVIEW: { chip: 'Late review', long: 'Late review', tone: 'wait', icon: 'clock', open: false },
    PAID: { chip: 'Paid', long: 'Paid', tone: 'ok', icon: 'check', open: false },
    OVERPAID: { chip: 'Paid', long: 'Paid, change owed', tone: 'ok', icon: 'check', open: false },
    EXPIRED: { chip: 'Expired', long: 'Expired', tone: 'gray', icon: 'minus-circle', open: false },
    CANCELLED: { chip: 'Cancelled', long: 'Cancelled', tone: 'gray', icon: 'x', open: false },
    REFUNDED: { chip: 'Refunded', long: 'Refunded', tone: 'gray', icon: 'refresh', open: false }
  };

  const MATCH_MODE_LABEL = {
    MODE_A_MEMO: 'Memo match',
    MODE_B_MICRO_TAG: 'No-memo match',
    MODE_A_LATE_GRACE: 'Memo match, late',
    MODE_B_LATE_GRACE: 'No-memo match, late',
    MANUAL_LINK: 'Linked by hand',
    LATE_CONFIRMED: 'Late, confirmed'
  };

  const QUARANTINE_REASON = {
    DUPLICATE_REPLAY: { title: 'Duplicate replay', icon: 'ban', tone: 'red' },
    SPAM_MEMO: { title: 'Spam memo', icon: 'alert', tone: 'red' },
    DUST_AMOUNT: { title: 'Dust', icon: 'dust', tone: 'gray' },
    FAKE_TXID: { title: 'Fake TxID', icon: 'shield-x', tone: 'red' }
  };

  const UNMATCHED_REASON = {
    RECIPIENT_MISMATCH: 'Sent to a different address',
    HISTORICAL_TX_BEFORE_ORDER: 'Sent before the order existed',
    ORDER_CLOSED: 'The order was already closed',
    EXPIRED_WINDOW: 'Arrived after the pay window',
    UNRECOGNIZED_MEMO: 'Memo matches no order',
    AMBIGUOUS_MATCH: 'Fits more than one order',
    NO_EXACT_MATCH: 'No memo and no exact amount'
  };

  const SCENARIO_MESSAGE = {
    'memo-paid': 'Memo match: the order is paid and a receipt was issued.',
    'micro-tag': 'No-memo match: the unique tag paid the order.',
    'underpaid-topup': 'Split top-up: partly paid first, then paid in full.',
    'duplicate-replay': 'Replay blocked: the same payment cannot pay twice.',
    'fake-txid': 'Fake TxID blocked: it does not exist on Pi Mainnet.',
    'spam-dust': 'Spam memo and dust kept out of revenue.'
  };

  // Screens: tab = which tab lights up, focus = hide navigation on mobile.
  const SCREENS = {
    charge: { tab: () => 'charge', focus: () => false, load: () => loadToday() },
    pay: { tab: () => state.payOrigin, focus: () => true, load: () => {} },
    orders: { tab: () => 'orders', focus: () => false, load: () => loadOrdersTab() },
    receipts: { tab: () => 'receipts', focus: () => Boolean(state.receipt), load: () => loadReceiptsTab() },
    closeout: { tab: () => 'closeout', focus: () => false, load: () => loadZReport() }
  };

  function icon(name) {
    return `<svg class="i" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
  }

  function $(id) {
    return document.getElementById(id);
  }

  async function apiFetch(url, options = {}) {
    const opts = {
      credentials: 'same-origin',
      ...options,
      headers: { Accept: 'application/json', ...(options.headers || {}) }
    };
    const res = await fetch(url, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function postJson(url, body = {}) {
    return apiFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  }

  function showAlert(el, message, tone = '') {
    if (!el) return;
    el.textContent = message;
    el.className = `alert${tone ? ` alert-${tone}` : ''}`;
    el.classList.remove('hidden');
  }

  function hideAlert(el) {
    if (el) el.classList.add('hidden');
  }

  function copyText(text, btnEl) {
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    if (!btnEl) return;
    const labelEl = btnEl.querySelector('[data-copy-label]');
    const orig = labelEl ? labelEl.textContent : '';
    if (labelEl) labelEl.textContent = 'Copied';
    btnEl.classList.add('copied');
    setTimeout(() => {
      if (labelEl) labelEl.textContent = orig;
      btnEl.classList.remove('copied');
    }, 1200);
  }

  function setBusy(btn, busy, label) {
    if (!btn) return;
    if (busy) {
      btn.dataset.label = btn.innerHTML;
      btn.disabled = true;
      if (label) btn.textContent = label;
    } else {
      btn.disabled = false;
      if (btn.dataset.label) btn.innerHTML = btn.dataset.label;
    }
  }

  // --- Formatting ---
  function hhmmss(iso) {
    return iso ? String(iso).slice(11, 19) : '';
  }

  function longDate(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  }

  function weekdayDate(isoDate) {
    const d = new Date(`${isoDate}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return isoDate;
    return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  }

  // Trim a Pi string to at least 4 decimals ("0.0500000" -> "0.0500", "0.0003140" -> "0.000314").
  function trimPi(value) {
    const s = String(value ?? '');
    const m = s.match(/^(-?\d+)\.(\d+)$/);
    if (!m) return s;
    let frac = m[2].replace(/0+$/, '');
    if (frac.length < 4) frac = frac.padEnd(4, '0');
    return `${m[1]}.${frac}`;
  }

  function stroopsToPi(stroops) {
    let v;
    try {
      v = BigInt(String(stroops));
    } catch {
      return String(stroops);
    }
    const neg = v < 0n;
    if (neg) v = -v;
    const int = v / 10000000n;
    const frac = (v % 10000000n).toString().padStart(7, '0');
    return trimPi(`${neg ? '-' : ''}${int}.${frac}`);
  }

  function formatKeypadAmount(raw) {
    const str = String(raw || '0');
    const [intRaw, fracRaw = ''] = str.split('.');
    const intPart = (intRaw || '0').replace(/^0+(?=\d)/, '') || '0';
    const frac = fracRaw.padEnd(2, '0');
    return `${intPart}.${frac}`;
  }

  function laneLabel(lane) {
    return lane === 'sim' ? 'Simulated lane' : 'Live lane';
  }

  function orderTitle(order) {
    return (order.itemNote || '').trim() || 'Counter sale';
  }

  function orderCaption(order) {
    const parts = [order.orderMemo];
    const status = ORDER_STATUS[order.status] || { chip: order.status };
    if ((order.status === 'PAID' || order.status === 'OVERPAID') && MATCH_MODE_LABEL[order.matchMode]) {
      parts.push(MATCH_MODE_LABEL[order.matchMode]);
    } else {
      parts.push(status.chip);
    }
    const txCount = Array.isArray(order.payments) ? order.payments.length : 0;
    if (txCount > 1) parts.push(`${txCount} tx`);
    return parts.join(' · ');
  }

  function orderRowHtml(order, { dataAttr = 'data-order-id' } = {}) {
    const status = ORDER_STATUS[order.status] || { tone: 'gray', icon: 'info', chip: order.status };
    const settled = order.status === 'PAID' || order.status === 'OVERPAID';
    const amount = settled ? order.paidAmountPi : order.expectedAmountPi;
    const amountTone = status.tone === 'wait' ? 'wait' : (status.tone === 'gray' ? 'muted' : '');
    return `<li><button class="row" type="button" ${dataAttr}="${escapeHtml(order.id || order.orderId)}">
      <span class="ico ${status.tone}">${icon(status.icon)}</span>
      <span class="t"><b>${escapeHtml(orderTitle(order))}</b><span>${escapeHtml(orderCaption(order))}</span></span>
      <span class="a ${amountTone}">${escapeHtml(trimPi(amount))}<small>Pi</small></span>
    </button></li>`;
  }

  function emptySalesHtml() {
    return `<li class="empty-row">
      <span class="ico gray big">${icon('pos')}</span>
      <p class="sub">No sales yet. Charge your first order.</p>
      <button class="btn primary goto" data-goto="charge" type="button">${icon('qr')}Charge</button>
    </li>`;
  }

  function quarantineCaption(ev) {
    const amount = `${trimPi(ev.amountPi)} Pi`;
    switch (ev.reason) {
      case 'DUPLICATE_REPLAY':
        return ev.memo ? `${ev.memo} · ${amount}` : amount;
      case 'SPAM_MEMO':
        return /https?:|www\./i.test(ev.memo || '') ? `${amount} · link in memo` : `${amount} · ${ev.memo || 'spam memo'}`;
      case 'FAKE_TXID':
        return 'Not found on Pi Mainnet';
      default:
        return amount;
    }
  }

  function quarantineRowHtml(ev, { withPromote = false } = {}) {
    const meta = QUARANTINE_REASON[ev.reason] || { title: ev.reason, icon: 'alert', tone: 'gray' };
    const canPromote = withPromote && ev.reason !== 'DUPLICATE_REPLAY' && ev.reason !== 'FAKE_TXID' && BigInt(ev.amountStroops || '0') > 0n;
    return `<li class="row${canPromote ? ' row-block' : ''}">
      <span class="ico ${meta.tone}">${icon(meta.icon)}</span>
      <span class="t"><b>${escapeHtml(meta.title)}</b><span>${escapeHtml(quarantineCaption(ev))}</span>
        ${canPromote ? `<span class="act"><button class="textlink quar-promote-btn" data-id="${escapeHtml(ev.id)}" type="button">Move to Needs a match</button></span>` : ''}
      </span>
    </li>`;
  }

  // --- Navigation ---
  function show(screen) {
    const def = SCREENS[screen] || SCREENS.charge;
    state.screen = SCREENS[screen] ? screen : 'charge';
    document.querySelectorAll('.screen').forEach((el) => {
      el.classList.toggle('hidden', el.id !== `screen-${state.screen}`);
    });
    const tab = def.tab();
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      const on = btn.getAttribute('data-tab') === tab;
      btn.classList.toggle('active', on);
      if (on) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
    document.body.dataset.screen = state.screen;
    document.body.dataset.focus = def.focus() ? 'true' : 'false';
    window.scrollTo(0, 0);
    Promise.resolve(def.load()).catch(() => {});
  }

  function goBack() {
    if (state.screen === 'pay') {
      show(state.payOrigin || 'charge');
      return;
    }
    if (state.screen === 'receipts') {
      state.receipt = null;
      renderReceipt();
      show(state.receiptOrigin && state.receiptOrigin !== 'receipts' ? state.receiptOrigin : 'receipts');
      return;
    }
    show('charge');
  }

  function setLane(lane) {
    state.lane = lane === 'sim' ? 'sim' : 'live';
    ['orders', 'zreport'].forEach((prefix) => {
      $(`${prefix}-lane-live`).classList.toggle('active', state.lane === 'live');
      $(`${prefix}-lane-sim`).classList.toggle('active', state.lane === 'sim');
    });
  }

  // --- Status and Horizon sync health ---
  async function loadStatus() {
    let data;
    try {
      data = await apiFetch('/api/status');
    } catch {
      return;
    }
    state.statusData = data;
    const s = data.settings;
    state.previewMode = Boolean(s.previewMode);
    if (!state.laneInitialized) {
      state.laneInitialized = true;
      setLane(state.previewMode ? 'sim' : 'live');
    }
    state.storeName = s.storeName || 'Roastery Counter #1';
    state.orderTimeoutMinutes = s.orderTimeoutMinutes || 15;
    state.defaultMerchantAddress = s.activeMerchantAddress || s.merchantAddress || s.demoMerchantAddress || '';
    state.defaultMerchantAddressShort = s.activeMerchantAddressShort || s.merchantAddressShort || 'GBBWYZ...3DCEZW';
    if (s.defaultQrSvg) state.defaultQrSvg = s.defaultQrSvg;

    $('store-name-heading').textContent = state.storeName;
    $('window-minutes').textContent = String(state.orderTimeoutMinutes);
    $('window-chip').textContent = `${state.orderTimeoutMinutes} min`;
    renderHorizon(data.horizon, s);
    renderPreviewSlip();
    renderSettings(s);
  }

  function renderHorizon(h, settings) {
    const pill = $('horizon-pill');
    const dot = $('horizon-dot');
    const text = $('horizon-pill-text');
    const banner = $('degraded-banner');
    pill.classList.remove('degraded');
    pill.title = h.lastSuccessUtc ? `Last Pi Mainnet sync ${hhmmss(h.lastSuccessUtc)} UTC` : 'Read-only Pi Mainnet Horizon';
    if (h.degraded) {
      pill.classList.add('degraded');
      dot.className = 'dot wait';
      text.textContent = 'Sync paused';
      $('degraded-reason').textContent = 'Pi Mainnet Horizon could not be reached. No payment is approved until sync is back.';
      const lastOk = h.lastSuccessUtc ? `${hhmmss(h.lastSuccessUtc)} UTC` : 'not yet';
      $('degraded-meta').textContent = `Last good sync: ${lastOk} · ${h.consecutiveFailures} failed ${h.consecutiveFailures === 1 ? 'try' : 'tries'} · next try in ${h.nextPollDelaySeconds}s`;
      banner.classList.remove('hidden');
      return;
    }
    banner.classList.add('hidden');
    if (!settings.previewMode && !settings.merchantConfigured) {
      dot.className = 'dot wait';
      text.textContent = 'Add your G... address';
    } else if (h.state === 'SYNCED' && h.lastSuccessUtc && !settings.previewMode) {
      dot.className = 'dot';
      text.textContent = `Synced ${hhmmss(h.lastSuccessUtc).slice(0, 5)} UTC`;
    } else {
      dot.className = 'dot';
      text.textContent = 'Mainnet read-only';
    }
  }

  function renderSettings(s) {
    ['cfg-merchant-address', 'cfg-store-name', 'cfg-poll-interval', 'cfg-order-timeout'].forEach((id) => {
      const el = $(id);
      if (el.dataset.dirty) return;
      if (id === 'cfg-merchant-address') el.value = s.merchantAddress || '';
      if (id === 'cfg-store-name') el.value = s.storeName || '';
      if (id === 'cfg-poll-interval') el.value = String(s.pollIntervalSeconds || 15);
      if (id === 'cfg-order-timeout') el.value = String(s.orderTimeoutMinutes || 15);
    });
    $('settings-summary-addr').textContent = s.merchantConfigured
      ? s.merchantAddressShort
      : (state.previewMode ? 'Demo address, read-only' : 'Not set up yet');
    if (state.previewMode) {
      $('save-settings-btn').disabled = true;
      $('save-settings-btn').textContent = 'Locked in preview';
      $('poll-now-btn').disabled = true;
      $('poll-now-btn').title = 'Live background sync is off in preview';
    }
  }

  async function retrySync() {
    const btn = $('retry-poll-btn');
    setBusy(btn, true, 'Retrying...');
    try {
      if (state.previewMode) {
        await apiFetch('/api/preview/live-mainnet', { method: 'POST' });
      } else {
        await apiFetch('/api/poll-now', { method: 'POST' });
      }
    } catch {
      // The status call below shows the result either way.
    } finally {
      setBusy(btn, false);
      await loadStatus();
    }
  }

  // --- Screen 1: Charge ---
  function renderKeypad() {
    const raw = state.keypadInput || '0';
    $('keypad-display').textContent = raw;
    const formatted = formatKeypadAmount(raw);
    $('charge-label').textContent = `Charge ${formatted} Pi`;
    const value = Number.parseFloat(formatted);
    $('generate-checkout-btn').disabled = !(Number.isFinite(value) && value >= 0.01);
    const note = $('invoice-note').value.trim();
    document.querySelectorAll('.preset-btn').forEach((btn) => {
      const same = btn.getAttribute('data-note') === note && formatKeypadAmount(btn.getAttribute('data-amount')) === formatted;
      btn.classList.toggle('on', same);
    });
    renderPreviewSlip();
  }

  function renderPreviewSlip() {
    const formatted = formatKeypadAmount(state.keypadInput || '0');
    const decimals = formatted.split('.')[1] || '';
    $('preview-store').textContent = state.storeName;
    $('preview-addr').textContent = state.defaultMerchantAddressShort;
    $('preview-item').textContent = $('invoice-note').value.trim() || 'Counter sale';
    $('preview-base').textContent = formatted;
    $('preview-total').textContent = decimals.length <= 2 ? `${formatted}XX Pi` : `${formatted} Pi + tag`;
    const qr = $('preview-qr');
    if (state.defaultQrSvg && !qr.dataset.filled) {
      qr.innerHTML = state.defaultQrSvg;
      qr.dataset.filled = '1';
    }
  }

  function pressKey(key) {
    let next = state.keypadInput;
    if (key === 'clear') {
      next = '0';
    } else if (key === 'backspace') {
      next = next.length <= 1 ? '0' : next.slice(0, -1);
    } else if (key === '.') {
      if (!next.includes('.')) next = `${next}.`;
    } else if (/^\d$/.test(key)) {
      const [, frac] = next.split('.');
      if (frac !== undefined && frac.length >= 4) return;
      if (next === '0' || next === '0.00') next = key;
      else if (next.replace('.', '').length < 12) next += key;
    }
    state.keypadInput = next;
    renderKeypad();
  }

  async function loadToday() {
    try {
      const date = new Date().toISOString().slice(0, 10);
      const report = await apiFetch(`/api/z-report?date=${date}&lane=${state.lane}`);
      const s = report.summary;
      const waiting = s.pendingCount + s.underpaidCount + s.lateReviewCount;
      const lane = state.lane === 'sim' ? 'simulated lane' : 'live lane';
      $('today-line').textContent = s.totalOrders === 0
        ? `Today: no sales yet (${lane})`
        : `Today: ${s.settledCount} paid · ${trimPi(s.grossPaidPi)} Pi · ${waiting} waiting (${lane})`;
    } catch {
      // Keep the last line on a transient error.
    }
  }

  async function createOrder() {
    const feedback = $('create-order-feedback');
    hideAlert(feedback);
    const amountPi = formatKeypadAmount(state.keypadInput);
    const itemNote = $('invoice-note').value.trim();
    const secretErr = detectClientSecret(itemNote, 'text');
    if (secretErr) {
      showAlert(feedback, secretErr, 'red');
      return;
    }
    const btn = $('generate-checkout-btn');
    btn.disabled = true;
    try {
      const res = await postJson('/api/orders', { lane: state.previewMode ? 'sim' : 'live', amountPi, itemNote });
      openPay(res.order, 'charge');
    } catch (err) {
      showAlert(feedback, err.message, 'red');
    } finally {
      renderKeypad();
    }
  }

  // --- Screen 2: Pay QR ---
  function openPay(order, origin) {
    state.payOrigin = origin || 'charge';
    state.sep0007Enabled = false;
    $('sep0007-toggle').checked = false;
    renderPay(order);
    hideAlert($('pay-feedback'));
    show('pay');
  }

  function renderPay(order) {
    state.activeOrder = order;
    if (!order) return;
    const status = ORDER_STATUS[order.status] || { chip: order.status, long: order.status, tone: 'gray', icon: 'info', open: false };
    const settled = order.status === 'PAID' || order.status === 'OVERPAID';
    const underpaid = order.status === 'UNDERPAID';

    $('focus-title').textContent = `Order ${order.orderMemo}`;
    $('pay-title').textContent = `Order ${order.orderMemo}`;
    $('pay-sub').textContent = `${orderTitle(order)} · created ${hhmmss(order.createdAtUtc)} UTC`;
    const chipHtml = `${icon(status.icon)}<span>${escapeHtml(status.long)}</span>`;
    $('pay-chip').className = `chip ${status.tone}`;
    $('pay-chip').innerHTML = chipHtml;
    $('focus-chip').className = `chip ${status.tone} focus-chip`;
    $('focus-chip').innerHTML = `${icon(status.icon)}<span>${escapeHtml(status.chip)}</span>`;

    const heroAmount = settled ? order.paidAmountPi : (underpaid ? order.remainingPi : order.expectedAmountPi);
    $('pay-cap').textContent = settled ? 'Paid' : (underpaid ? 'Still due' : 'Pay exactly');
    $('slip-exact-amount').textContent = trimPi(heroAmount);
    $('slip-exact-amount').style.color = underpaid ? 'var(--amber)' : '';
    $('pay-base').textContent = underpaid
      ? `${trimPi(order.expectedAmountPi)} total · ${trimPi(order.paidAmountPi)} paid`
      : `${order.baseAmountPi} ${orderTitle(order)}`;
    $('slip-microtag-pill').textContent = `${order.microTagLabel} tag`;

    const box = $('pay-state');
    let boxHtml = '';
    let boxTone = '';
    if (underpaid) {
      boxTone = 'wait';
      boxHtml = `${icon('coins')}<span>Partly paid. ${escapeHtml(trimPi(order.remainingPi))} Pi still due, sent with memo ${escapeHtml(order.orderMemo)}.</span>`;
    } else if (settled) {
      boxTone = 'ok';
      const mode = MATCH_MODE_LABEL[order.matchMode] || 'Matched';
      const change = order.status === 'OVERPAID' ? ` · ${trimPi(order.changeDuePi)} Pi change owed` : '';
      boxHtml = `${icon('check-circle')}<span>Paid · ${escapeHtml(mode)}${escapeHtml(change)}</span>`;
    } else if (order.status === 'LATE_PAYMENT_REVIEW') {
      boxTone = 'wait';
      boxHtml = `${icon('clock')}<span>Payment arrived after the window. Review it before it counts.</span>`;
    } else if (!status.open) {
      boxTone = 'gray';
      boxHtml = `${icon(status.icon)}<span>${escapeHtml(status.long)}. This order no longer takes payments.</span>`;
    }
    box.className = boxTone ? `state-box ${boxTone}` : 'state-box hidden';
    box.innerHTML = boxHtml;

    $('qr-container').innerHTML = state.sep0007Enabled ? order.sep0007QrSvg : order.qrSvg;
    $('pay-store').textContent = order.storeName || state.storeName;
    $('slip-address-short').textContent = order.merchantAddressShort || order.merchantAddress;

    $('copy-amount-btn').querySelector('[data-copy-label]').textContent = underpaid ? 'Still due' : 'Exact amount';
    $('tile-amount').textContent = `${trimPi(underpaid ? order.remainingPi : order.expectedAmountPi)} Pi`;
    $('slip-memo-tile').textContent = order.orderMemo;
    $('how-memo').textContent = `Payment carries memo ${order.orderMemo}`;
    $('how-tag').textContent = `Exact ${trimPi(order.expectedAmountPi)} Pi, tag ${order.microTagLabel} is unique`;

    $('step-created-t').textContent = `${hhmmss(order.createdAtUtc)} UTC`;
    $('step-waiting-t').textContent = `until ${hhmmss(order.expiresAtUtc)}`;
    $('step-late-t').textContent = `until ${hhmmss(order.lateGraceUntilUtc)}`;
    $('step-waiting').className = `d ${status.open ? 'on' : (settled ? 'ok' : 'done')}`;
    $('step-late').className = `d ${order.status === 'LATE_PAYMENT_REVIEW' ? 'on' : (status.open ? '' : 'done')}`;

    const simOpen = order.lane === 'sim' && status.open;
    $('sim-pay-card').classList.toggle('hidden', !simOpen);
    document.querySelectorAll('.sim-pay-btn').forEach((btn) => {
      btn.disabled = btn.getAttribute('data-mode') === 'no-memo' && order.status !== 'PENDING';
    });
    const liveLocked = state.previewMode && order.lane === 'live';
    $('late-actions').classList.toggle('hidden', order.status !== 'LATE_PAYMENT_REVIEW' || liveLocked);
    $('cancel-order-btn').classList.toggle('hidden', order.status !== 'PENDING' || liveLocked);
    $('view-receipt-btn').classList.toggle('hidden', !order.receiptBundle);
    tickCountdown();
  }

  function tickCountdown() {
    const order = state.activeOrder;
    if (!order) return;
    const timer = $('pay-timer');
    const open = (ORDER_STATUS[order.status] || {}).open;
    if (!open) {
      timer.classList.add('done');
      $('pay-countdown').textContent = order.status === 'PAID' || order.status === 'OVERPAID'
        ? `Paid ${hhmmss(order.settledAtUtc || order.createdAtUtc)} UTC`
        : 'Pay window closed';
      return;
    }
    const total = Math.max(1, order.expiresAtMs - order.createdAtMs);
    const left = order.expiresAtMs - Date.now();
    if (left <= 0) {
      timer.classList.add('done');
      $('pay-countdown').textContent = 'Window closed, late review open';
      return;
    }
    timer.classList.remove('done');
    const secs = Math.floor(left / 1000);
    $('pay-countdown').textContent = `Expires in ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
    $('pay-timer-bar').style.width = `${Math.max(0, Math.min(100, (left / total) * 100))}%`;
  }

  async function refreshActiveOrder() {
    const order = state.activeOrder;
    if (!order) return;
    try {
      const res = await apiFetch(`/api/orders/${encodeURIComponent(order.id)}?lane=${encodeURIComponent(order.lane)}`);
      if (state.activeOrder && state.activeOrder.id === res.order.id) renderPay(res.order);
    } catch {
      // Keep showing the last known state.
    }
  }

  async function simulatePayment(mode) {
    const order = state.activeOrder;
    if (!order) return;
    const feedback = $('pay-feedback');
    hideAlert(feedback);
    try {
      const res = await postJson(`/api/preview/orders/${encodeURIComponent(order.id)}/simulate-payment`, { mode });
      renderPay(res.order);
    } catch (err) {
      showAlert(feedback, err.message, 'red');
    }
  }

  async function orderAction(action, body = {}) {
    const order = state.activeOrder;
    if (!order) return;
    const feedback = $('pay-feedback');
    hideAlert(feedback);
    try {
      const res = await postJson(`/api/orders/${encodeURIComponent(order.id)}/${action}`, { lane: order.lane, ...body });
      renderPay(res.order);
    } catch (err) {
      showAlert(feedback, err.message, 'red');
    }
  }

  async function toggleSep0007(enabled) {
    state.sep0007Enabled = enabled;
    if (state.activeOrder) renderPay(state.activeOrder);
  }

  async function openOrderById(orderId, lane, origin) {
    try {
      const res = await apiFetch(`/api/orders/${encodeURIComponent(orderId)}?lane=${encodeURIComponent(lane)}`);
      const order = res.order;
      if (order.receiptBundle) {
        openReceipt(order.receiptBundle, { kind: 'order', order }, origin);
      } else {
        openPay(order, origin);
      }
    } catch {
      // The row stays where it is if the order vanished.
    }
  }

  // --- Orders ---
  async function loadOrdersTab() {
    const lane = state.lane;
    $('orders-sub').textContent = `${laneLabel(lane)} · newest first`;
    const [ordersRes, unmatchedRes, quarantineRes] = await Promise.all([
      apiFetch(`/api/orders?lane=${lane}`),
      apiFetch(`/api/unmatched?lane=${lane}`),
      apiFetch(`/api/quarantine?lane=${lane}`)
    ]);
    state.orders = ordersRes.orders || [];
    $('orders-count-pill').textContent = String(state.orders.length);
    $('orders-list').innerHTML = state.orders.length === 0
      ? emptySalesHtml()
      : state.orders.map((o) => orderRowHtml(o)).join('');
    renderUnmatched(unmatchedRes.events || [], lane);
    const quarantined = quarantineRes.events || [];
    $('quarantine-count-pill').textContent = String(quarantined.length);
    $('quarantine-list').innerHTML = quarantined.length === 0
      ? '<li class="sub empty-line">Nothing kept out. Dust, spam and replays land here.</li>'
      : quarantined.map((q) => quarantineRowHtml(q, { withPromote: true })).join('');
  }

  function renderUnmatched(events, lane) {
    const open = events.filter((e) => e.status === 'OPEN');
    $('unmatched-count-pill').textContent = `${open.length} open`;
    const openOrders = state.orders.filter((o) => o.status === 'PENDING' || o.status === 'UNDERPAID');
    const list = $('unmatched-list');
    if (events.length === 0) {
      list.innerHTML = '<p class="sub">Nothing to match right now.</p>';
      return;
    }
    list.innerHTML = events.map((ev) => {
      const reason = UNMATCHED_REASON[ev.reason] || String(ev.reason || '').toLowerCase().replace(/_/g, ' ');
      const options = openOrders.map((o) => `<option value="${escapeHtml(o.id)}">${escapeHtml(o.orderMemo)} (${escapeHtml(trimPi(o.expectedAmountPi))} Pi)</option>`).join('');
      const controls = ev.status === 'OPEN'
        ? `<div class="btn-row">
            ${openOrders.length > 0 ? `<select class="select unm-select" data-id="${escapeHtml(ev.id)}" aria-label="Order to link">${options}</select>
            <button class="btn secondary sm unm-link-btn" data-id="${escapeHtml(ev.id)}" type="button">Link</button>` : ''}
            <button class="textlink unm-refund-btn" data-id="${escapeHtml(ev.id)}" type="button">Record refund</button>
          </div>`
        : `<p class="cap">Resolved: ${escapeHtml(String(ev.status).toLowerCase())} ${escapeHtml(ev.resolutionNote || '')}</p>`;
      return `<div class="mini" data-lane="${escapeHtml(lane)}">
        <div class="mini-top"><b class="num">${escapeHtml(trimPi(ev.amountPi))} Pi</b><span class="chip wait">${escapeHtml(reason)}</span></div>
        <p class="cap mono">Tx ${escapeHtml(String(ev.txHash).slice(0, 12))}... · memo ${escapeHtml(ev.memo || 'none')}</p>
        ${controls}
      </div>`;
    }).join('');
  }

  async function verifyTxId() {
    const txHash = $('verify-tx-input').value.trim();
    const out = $('verify-tx-result');
    if (!txHash) {
      showAlert(out, 'Paste a 64-character Pi Mainnet transaction hash first.', 'wait');
      return;
    }
    const secretErr = detectClientSecret(txHash, 'strict');
    if (secretErr) {
      showAlert(out, secretErr, 'red');
      return;
    }
    showAlert(out, 'Checking Pi Mainnet Horizon...');
    try {
      const res = await postJson('/api/verify-tx', { txHash, lane: state.lane });
      if (!res.verified) {
        showAlert(out, res.error || 'Not found on Pi Mainnet.', 'red');
        loadOrdersTab().catch(() => {});
      } else {
        const pays = (res.payments || []).map((p) => `${trimPi(p.amountPi)} Pi`).join(', ') || 'no native payments';
        showAlert(out, `Found on Pi Mainnet: ledger ${res.ledger} · ${pays} · ${hhmmss(res.createdAtUtc)} UTC`, 'ok');
      }
    } catch (err) {
      showAlert(out, err.message, 'red');
    }
  }

  // --- Screen 4: Close out ---
  async function loadZReport() {
    const dateInput = $('zreport-date');
    if (!dateInput.value) dateInput.value = new Date().toISOString().slice(0, 10);
    const date = dateInput.value;
    const lane = state.lane;
    const sim = lane === 'sim';
    const csv = $('download-zreport-csv');
    csv.href = `/api/z-report.csv?date=${encodeURIComponent(date)}&lane=${encodeURIComponent(lane)}`;

    const [report, quarantineRes] = await Promise.all([
      apiFetch(`/api/z-report?date=${encodeURIComponent(date)}&lane=${encodeURIComponent(lane)}`),
      apiFetch(`/api/quarantine?lane=${encodeURIComponent(lane)}`)
    ]);
    const s = report.summary;
    const isToday = date === new Date().toISOString().slice(0, 10);
    $('co-sub').textContent = `${weekdayDate(report.date)} · ${laneLabel(lane)}`;
    $('co-lane-tag').classList.toggle('hidden', !sim);
    $('sums-lane-tag').classList.toggle('hidden', !sim);
    document.querySelector('.total-cap').firstChild.textContent = isToday ? 'Received today' : `Received ${weekdayDate(report.date)}`;
    $('kpi-gross').textContent = trimPi(s.grossPaidPi);
    $('kpi-paid').textContent = String(s.settledCount);
    $('kpi-waiting').textContent = String(s.pendingCount + s.underpaidCount + s.lateReviewCount);
    $('kpi-quarantined').textContent = String(s.quarantinedCount);
    $('co-generated').textContent = `Generated ${hhmmss(report.generatedAtUtc)} UTC`;
    $('sum-gross').textContent = `${trimPi(s.grossPaidPi)} Pi`;
    $('sum-expected').textContent = `${trimPi(s.expectedSettledPi)} Pi`;
    $('kpi-change').textContent = `${trimPi(s.overpaidChangeDuePi)} Pi`;
    $('sum-underpaid').textContent = `${trimPi(s.underpaidRemainingPi)} Pi`;

    const items = (report.orders || []).slice().reverse();
    $('co-count').textContent = String(items.length);
    $('co-orders').innerHTML = items.length === 0
      ? emptySalesHtml()
      : items.map((it) => orderRowHtml({ ...it, id: it.orderId }, { dataAttr: 'data-co-order-id' })).join('');
    csv.className = items.length === 0 ? 'btn secondary' : 'btn primary';

    const quarantined = quarantineRes.events || [];
    $('co-quarantine').innerHTML = quarantined.length === 0
      ? '<li class="sub empty-line">Nothing kept out of revenue.</li>'
      : quarantined.map((q) => quarantineRowHtml(q)).join('');
    $('co-note-text').textContent = s.quarantinedCount === 0
      ? 'Nothing kept out of revenue'
      : `${s.quarantinedCount} dust, spam, replay or fake ${s.quarantinedCount === 1 ? 'payment' : 'payments'} kept out of revenue`;
  }

  // --- Screen 3: Receipts (0-request WebCrypto verification) ---
  async function fingerprintOf(bundle) {
    const expected = String(bundle.receipt_sha256 || '').trim().toLowerCase();
    const computed = await localSha256Hex(canonicalJson(bundle.payload));
    return { expected, computed, match: expected === computed && /^[0-9a-f]{64}$/.test(expected) };
  }

  function parseBundle(raw) {
    let bundle;
    try {
      bundle = JSON.parse(raw);
    } catch {
      return { error: 'This is not valid JSON, so there is nothing to fingerprint.' };
    }
    if (!bundle || typeof bundle !== 'object' || !bundle.payload || typeof bundle.payload !== 'object' || typeof bundle.receipt_sha256 !== 'string') {
      return { error: 'Expected a ClearTill receipt: {"payload": {...}, "receipt_sha256": "..."}.' };
    }
    return { bundle };
  }

  async function openReceipt(bundle, source, origin) {
    state.receiptOrigin = origin || state.screen || 'receipts';
    state.receipt = { bundle, source: source || { kind: 'file' }, check: await fingerprintOf(bundle) };
    renderReceipt();
    show('receipts');
  }

  function receiptChecks(p, check, isLive) {
    const expected = BigInt(p.expected_amount_stroops || '0');
    const paid = BigInt(p.paid_amount_stroops || '0');
    const found = isLive
      ? { tone: 'ok', icon: 'search', title: 'Found on Pi Mainnet', cap: 'Horizon payment, transaction successful', pass: true }
      : { tone: 'wait', icon: 'flask', title: 'Simulated payment', cap: 'Simulated lane, never sent to Mainnet', pass: false };
    let amount;
    if (paid === expected) {
      amount = { tone: 'ok', icon: 'coins', title: 'Amount matches', cap: `${stroopsToPi(expected)} Pi expected, ${stroopsToPi(paid)} Pi paid`, pass: true };
    } else if (paid > expected) {
      amount = { tone: 'wait', icon: 'coins', title: 'Paid more than expected', cap: `${stroopsToPi(paid - expected)} Pi more than ${stroopsToPi(expected)} Pi`, pass: false };
    } else {
      amount = { tone: 'red', icon: 'coins', title: 'Amount is short', cap: `${stroopsToPi(expected - paid)} Pi short of ${stroopsToPi(expected)} Pi`, pass: false };
    }
    const print = check.match
      ? { tone: 'ok', icon: 'fingerprint', title: 'Fingerprint matches', cap: 'SHA-256 in your browser, 0 requests', pass: true }
      : { tone: 'red', icon: 'fingerprint', title: 'Fingerprint does not match', cap: 'The receipt changed after it was issued', pass: false };
    return [found, amount, print];
  }

  function renderReceipt() {
    const view = $('receipt-view');
    const empty = $('receipt-empty');
    const r = state.receipt;
    document.body.dataset.focus = state.screen === 'receipts' && r ? 'true' : (state.screen === 'pay' ? 'true' : 'false');
    if (!r) {
      view.classList.add('hidden');
      empty.classList.remove('hidden');
      return;
    }
    view.classList.remove('hidden');
    empty.classList.add('hidden');
    $('focus-title').textContent = 'Receipt';

    const p = r.bundle.payload;
    const payments = Array.isArray(p.payments) ? p.payments : [];
    const first = payments[0] || {};
    const isLive = p.ledger_mode === 'LIVE_MAINNET';
    const mainnetItem = r.source.kind === 'mainnet' ? r.source.item : null;
    const ok = r.check.match;

    $('rc-issuer').textContent = p.store_name || 'ClearTill';
    const stamp = $('rc-stamp');
    const when = first.created_at_utc || p.issued_at_utc;
    if (!ok) {
      stamp.className = 'stamp fail';
      $('rc-stamp-icon').setAttribute('href', '#i-x');
      $('rc-stamp-title').textContent = 'Fingerprint does not match';
      $('rc-stamp-meta').textContent = 'This receipt was changed after it was issued';
    } else if (isLive) {
      stamp.className = 'stamp';
      $('rc-stamp-icon').setAttribute('href', '#i-check');
      $('rc-stamp-title').textContent = 'Verified on Pi Mainnet';
      $('rc-stamp-meta').textContent = `Ledger time ${hhmmss(when)} UTC · ${longDate(when)}`;
    } else {
      stamp.className = 'stamp sim';
      $('rc-stamp-icon').setAttribute('href', '#i-flask');
      $('rc-stamp-title').textContent = 'Simulated payment';
      $('rc-stamp-meta').textContent = `Simulated lane · ${hhmmss(when)} UTC · ${longDate(when)}`;
    }

    const paidPiStr = stroopsToPi(p.paid_amount_stroops);
    $('rc-amount').textContent = paidPiStr;
    $('rc-amount').closest('.amount').classList.toggle('long', paidPiStr.length > 9);
    const rows = [['Status', String(p.status || '')]];
    const isSample = String(p.order_id || '').startsWith('mainnet_');
    if (!isSample && p.order_memo) rows.push(['Order', `${p.order_memo}${p.item_note ? ` · ${p.item_note}` : ''}`]);
    rows.push(['Memo', first.memo ? first.memo : 'none']);
    if (mainnetItem) rows.push(['From', mainnetItem.fromShort]);
    rows.push(['To', mainnetItem ? mainnetItem.toShort : shortAddress(p.merchant_address)]);
    rows.push(['Operation', String(first.op_id || '')]);
    if (payments.length > 1) rows.push(['Payments', `${payments.length} tx`]);
    $('rc-rows').innerHTML = rows.map(([k, v]) => `<div class="kv"><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`).join('');
    $('rc-txid').textContent = payments.map((x) => x.tx_hash).join('\n') || 'none';
    $('rc-txid').style.whiteSpace = 'pre-line';

    $('verify-expected-hash').textContent = r.check.expected || '(missing)';
    $('verify-computed-hash').textContent = r.check.computed;
    $('rc-computed').classList.toggle('hidden', ok);
    const match = $('rc-match');
    match.className = ok ? 'match' : 'match fail';
    match.innerHTML = `${icon(ok ? 'check-circle' : 'x')}<span>${ok ? 'Match' : 'No match'}</span>`;

    const checks = receiptChecks(p, r.check, isLive);
    const passed = checks.filter((c) => c.pass).length;
    $('rc-checks-title').textContent = !ok
      ? 'Fingerprint does not match'
      : (passed === checks.length ? `${passed} checks passed` : `${passed} of ${checks.length} checks passed`);
    $('rc-checks-sub').textContent = `Receipt bundle ${p.schema_version || 'unknown'}`;
    $('rc-checks').innerHTML = checks.map((c) => `<li class="row"><span class="ico ${c.tone}">${icon(c.icon)}</span><span class="t"><b>${escapeHtml(c.title)}</b><span>${escapeHtml(c.cap)}</span></span></li>`).join('');

    const laneEl = $('rc-lane');
    const laneDot = laneEl.querySelector('.dot');
    if (isSample) {
      laneDot.className = 'dot';
      $('rc-lane-text').textContent = 'Live Mainnet sample · read-only';
    } else if (isLive) {
      laneDot.className = 'dot';
      $('rc-lane-text').textContent = 'Live lane · Pi Mainnet';
    } else {
      laneDot.className = 'dot wait';
      $('rc-lane-text').textContent = 'Simulated lane';
    }

    $('rc-download-btn').disabled = !ok;
    const explorer = $('rc-explorer-link');
    const explorerUrl = isLive && typeof first.explorer_url === 'string' && /^https:\/\//.test(first.explorer_url) ? first.explorer_url : '';
    explorer.classList.toggle('hidden', !explorerUrl);
    if (explorerUrl) explorer.href = explorerUrl;
  }

  function shortAddress(addr) {
    const s = String(addr || '');
    return s.length > 14 ? `${s.slice(0, 6)}...${s.slice(-6)}` : s;
  }

  function downloadBlob(content, type, filename) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  async function downloadReceipt() {
    const r = state.receipt;
    if (!r || !r.check.match) return;
    if (r.source.kind === 'order') {
      const o = r.source.order;
      const a = document.createElement('a');
      a.href = `/api/orders/${encodeURIComponent(o.id)}/receipt.html?lane=${encodeURIComponent(o.lane)}`;
      a.download = '';
      document.body.appendChild(a);
      a.click();
      a.remove();
      return;
    }
    const res = await fetch('/api/preview/live-mainnet/receipt.html', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(r.bundle)
    });
    if (!res.ok) return;
    const safeId = String(r.bundle.payload.order_id || 'receipt').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60);
    downloadBlob(await res.text(), 'text/html;charset=utf-8', `cleartill-receipt-${safeId}.html`);
  }

  async function tamperOneByte() {
    const r = state.receipt;
    if (!r) return;
    const tampered = JSON.parse(JSON.stringify(r.bundle));
    if (typeof tampered.payload.paid_amount_stroops === 'string' && /^\d+$/.test(tampered.payload.paid_amount_stroops)) {
      tampered.payload.paid_amount_stroops = (BigInt(tampered.payload.paid_amount_stroops) + 1n).toString();
    } else {
      tampered.payload.order_id = `${tampered.payload.order_id || 'ord'}X`;
    }
    $('receipt-json-input').value = JSON.stringify(tampered, null, 2);
    state.receipt = { bundle: tampered, source: r.source, check: await fingerprintOf(tampered) };
    renderReceipt();
    showAlert($('receipt-verify-banner'), 'Changed one byte of the paid amount. The browser fingerprint no longer matches.', 'red');
  }

  async function verifyPastedReceipt() {
    const banner = $('receipt-verify-banner');
    const raw = $('receipt-json-input').value.trim();
    if (!raw) {
      showAlert(banner, 'Paste or upload a receipt JSON first.', 'wait');
      return;
    }
    const parsed = parseBundle(raw);
    if (parsed.error) {
      showAlert(banner, parsed.error, 'red');
      return;
    }
    await openReceipt(parsed.bundle, { kind: 'file' }, 'receipts');
    const check = state.receipt.check;
    showAlert(banner, check.match
      ? 'Fingerprint matches. Computed in this browser with 0 network requests.'
      : 'Fingerprint does not match. The receipt changed after it was issued.', check.match ? 'ok' : 'red');
  }

  async function loadReceiptsTab() {
    renderReceipt();
    const lane = state.lane;
    $('receipts-lane-chip').textContent = laneLabel(lane);
    $('receipts-lane-chip').className = `chip ${lane === 'sim' ? 'wait' : 'gray'}`;
    let orders = [];
    try {
      orders = (await apiFetch(`/api/orders?lane=${lane}`)).orders || [];
    } catch {
      orders = [];
    }
    state.orders = orders;
    const withReceipt = orders.filter((o) => o.receiptBundle).slice(0, 6);
    const samples = state.lastLiveMainnetPayments.slice(0, 5);
    const rows = [
      ...samples.map((p, idx) => `<li><button class="row" type="button" data-sample-idx="${idx}">
        <span class="ico ${p.quarantineFlag ? 'red' : 'ok'}">${icon(p.quarantineFlag ? 'alert' : 'check')}</span>
        <span class="t"><b>Mainnet payment</b><span>${escapeHtml(p.memo ? `memo ${p.memo.slice(0, 20)}` : 'no memo')} · live sample · ${escapeHtml(hhmmss(p.createdAtUtc))} UTC</span></span>
        <span class="a">${escapeHtml(trimPi(p.amountPi))}<small>Pi</small></span></button></li>`),
      ...withReceipt.map((o) => orderRowHtml(o, { dataAttr: 'data-receipt-order-id' }))
    ];
    $('receipts-list').innerHTML = rows.length === 0
      ? '<li class="sub empty-line">No receipts yet. Paid orders issue one automatically.</li>'
      : rows.join('');
  }

  async function fetchMainnetSample(feedbackEl) {
    const buttons = [$('fetch-mainnet-btn'), $('fetch-mainnet-receipt-btn')];
    buttons.forEach((b) => setBusy(b, true, 'Reading Pi Mainnet...'));
    hideAlert(feedbackEl);
    try {
      const data = await apiFetch('/api/preview/live-mainnet', { method: 'POST' });
      state.lastLiveMainnetPayments = data.payments || [];
      await loadStatus();
      const pick = state.lastLiveMainnetPayments.find((p) => !p.quarantineFlag) || state.lastLiveMainnetPayments[0];
      if (!pick) {
        showAlert(feedbackEl, 'Pi Mainnet returned no native payments in the latest batch.', 'wait');
        return;
      }
      await openReceipt(pick.receiptBundle, { kind: 'mainnet', item: pick }, state.screen === 'receipts' ? 'receipts' : state.screen);
    } catch (err) {
      showAlert(feedbackEl, `Could not read Pi Mainnet: ${err.message}`, 'red');
      await loadStatus();
    } finally {
      buttons.forEach((b) => setBusy(b, false));
    }
  }

  // --- Test payments and settings ---
  async function runScenario(btn) {
    const scenario = btn.getAttribute('data-scenario');
    const feedback = $('sim-feedback');
    showAlert(feedback, 'Running a simulated payment...', 'wait');
    try {
      const res = await apiFetch(`/api/preview/simulate/${encodeURIComponent(scenario)}`, { method: 'POST' });
      const tone = res.outcome === 'SETTLED' ? 'ok' : (res.outcome === 'BLOCKED' ? 'red' : 'wait');
      feedback.className = `alert alert-${tone}`;
      feedback.innerHTML = `<span>Simulated lane. ${escapeHtml(SCENARIO_MESSAGE[scenario] || res.title)}</span>${res.order
        ? ` <button class="textlink sim-open-btn" type="button" data-order-id="${escapeHtml(res.order.id)}">Open order</button>`
        : ''}`;
      loadToday();
    } catch (err) {
      showAlert(feedback, err.message, 'red');
    }
  }

  function onSettingsInput(e) {
    const id = e.target.id;
    e.target.dataset.dirty = '1';
    if (id !== 'cfg-merchant-address' && id !== 'cfg-store-name') return;
    const msg = detectClientSecret(e.target.value, id === 'cfg-store-name' ? 'text' : 'strict');
    if (msg) {
      showAlert($('zero-secret-alert'), msg, 'red');
      $('save-settings-btn').disabled = true;
    } else {
      hideAlert($('zero-secret-alert'));
      if (!state.previewMode) $('save-settings-btn').disabled = false;
    }
  }

  async function saveSettings() {
    const feedback = $('settings-feedback');
    hideAlert(feedback);
    const merchantAddress = $('cfg-merchant-address').value.trim();
    const storeName = $('cfg-store-name').value.trim();
    const secretErr = detectClientSecret(merchantAddress, 'strict') || detectClientSecret(storeName, 'text');
    if (secretErr) {
      showAlert($('zero-secret-alert'), secretErr, 'red');
      return;
    }
    try {
      await postJson('/api/settings', {
        merchantAddress,
        storeName,
        pollIntervalSeconds: Number.parseInt($('cfg-poll-interval').value, 10),
        orderTimeoutMinutes: Number.parseInt($('cfg-order-timeout').value, 10)
      });
      ['cfg-merchant-address', 'cfg-store-name', 'cfg-poll-interval', 'cfg-order-timeout'].forEach((id) => {
        delete $(id).dataset.dirty;
      });
      showAlert(feedback, 'Settings saved.', 'ok');
      loadStatus();
    } catch (err) {
      showAlert(feedback, err.message, 'red');
    }
  }

  // --- Wiring ---
  document.addEventListener('click', (e) => {
    const goto = e.target.closest('.goto');
    if (goto) {
      show(goto.getAttribute('data-goto'));
      return;
    }
    const orderRow = e.target.closest('[data-order-id]');
    if (orderRow && orderRow.closest('#orders-list')) {
      const found = state.orders.find((o) => o.id === orderRow.getAttribute('data-order-id'));
      if (found && found.receiptBundle) openReceipt(found.receiptBundle, { kind: 'order', order: found }, 'orders');
      else if (found) openPay(found, 'orders');
      return;
    }
    if (orderRow && orderRow.classList.contains('sim-open-btn')) {
      openOrderById(orderRow.getAttribute('data-order-id'), 'sim', 'charge');
      return;
    }
    const coRow = e.target.closest('[data-co-order-id]');
    if (coRow) {
      openOrderById(coRow.getAttribute('data-co-order-id'), state.lane, 'closeout');
      return;
    }
    const rcRow = e.target.closest('[data-receipt-order-id]');
    if (rcRow) {
      const found = state.orders.find((o) => o.id === rcRow.getAttribute('data-receipt-order-id'));
      if (found && found.receiptBundle) openReceipt(found.receiptBundle, { kind: 'order', order: found }, 'receipts');
      return;
    }
    const sampleRow = e.target.closest('[data-sample-idx]');
    if (sampleRow) {
      const item = state.lastLiveMainnetPayments[Number(sampleRow.getAttribute('data-sample-idx'))];
      if (item) openReceipt(item.receiptBundle, { kind: 'mainnet', item }, 'receipts');
      return;
    }
    const promote = e.target.closest('.quar-promote-btn');
    if (promote) {
      promote.disabled = true;
      postJson(`/api/quarantine/${promote.getAttribute('data-id')}/promote`, { lane: state.lane })
        .then(() => loadOrdersTab())
        .catch((err) => showAlert($('verify-tx-result'), err.message, 'red'));
      return;
    }
    const link = e.target.closest('.unm-link-btn');
    if (link) {
      const id = link.getAttribute('data-id');
      const select = document.querySelector(`.unm-select[data-id="${CSS.escape(id)}"]`);
      if (select && select.value) {
        postJson(`/api/unmatched/${id}/link`, { lane: state.lane, orderId: select.value }).then(() => loadOrdersTab()).catch(() => {});
      }
      return;
    }
    const refund = e.target.closest('.unm-refund-btn');
    if (refund) {
      postJson(`/api/unmatched/${refund.getAttribute('data-id')}/resolve`, { lane: state.lane, resolution: 'REFUNDED', note: 'Refunded manually' })
        .then(() => loadOrdersTab())
        .catch(() => {});
    }
  });

  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => show(btn.getAttribute('data-tab')));
  });
  document.querySelectorAll('[data-back]').forEach((btn) => btn.addEventListener('click', goBack));
  $('focus-back-btn').addEventListener('click', goBack);

  document.querySelectorAll('.keypad-btn').forEach((btn) => {
    btn.addEventListener('click', () => pressKey(btn.getAttribute('data-key')));
  });
  document.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('invoice-note').value = btn.getAttribute('data-note') || '';
      state.keypadInput = btn.getAttribute('data-amount') || '1.00';
      renderKeypad();
    });
  });
  $('invoice-note').addEventListener('input', renderKeypad);
  document.addEventListener('keydown', (e) => {
    if (state.screen !== 'charge' || e.target.closest('input, textarea, select')) return;
    if (/^[0-9.]$/.test(e.key)) pressKey(e.key);
    else if (e.key === 'Backspace') pressKey('backspace');
    else if (e.key === 'Escape') pressKey('clear');
    else if (e.key === 'Enter' && !$('generate-checkout-btn').disabled) createOrder();
  });
  $('generate-checkout-btn').addEventListener('click', createOrder);

  $('copy-amount-btn').addEventListener('click', () => {
    const o = state.activeOrder;
    if (o) copyText(o.status === 'UNDERPAID' ? trimPi(o.remainingPi) : o.expectedAmountPi, $('copy-amount-btn'));
  });
  $('copy-memo-btn').addEventListener('click', () => {
    if (state.activeOrder) copyText(state.activeOrder.orderMemo, $('copy-memo-btn'));
  });
  $('copy-address-btn').addEventListener('click', () => {
    const addr = state.activeOrder ? state.activeOrder.merchantAddress : state.defaultMerchantAddress;
    copyText(addr, $('copy-address-btn'));
  });
  $('sep0007-toggle').addEventListener('change', (e) => toggleSep0007(Boolean(e.target.checked)));
  document.querySelectorAll('.sim-pay-btn').forEach((btn) => {
    btn.addEventListener('click', () => simulatePayment(btn.getAttribute('data-mode')));
  });
  $('cancel-order-btn').addEventListener('click', () => orderAction('cancel'));
  $('confirm-late-btn').addEventListener('click', () => orderAction('confirm-late'));
  $('refund-late-btn').addEventListener('click', () => orderAction('refund', { note: 'Refund recorded at the counter' }));
  $('view-receipt-btn').addEventListener('click', () => {
    const o = state.activeOrder;
    if (o && o.receiptBundle) openReceipt(o.receiptBundle, { kind: 'order', order: o }, 'pay');
  });

  ['orders-lane-live', 'orders-lane-sim', 'zreport-lane-live', 'zreport-lane-sim'].forEach((id) => {
    $(id).addEventListener('click', () => {
      setLane($(id).getAttribute('data-lane'));
      Promise.resolve(SCREENS[state.screen].load()).catch(() => {});
    });
  });
  $('zreport-date').addEventListener('change', () => loadZReport().catch(() => {}));
  $('refresh-zreport-btn').addEventListener('click', () => loadZReport().catch(() => {}));
  $('refresh-orders-btn').addEventListener('click', () => loadOrdersTab().catch(() => {}));
  $('poll-now-btn').addEventListener('click', async () => {
    try {
      await apiFetch('/api/poll-now', { method: 'POST' });
    } catch (err) {
      showAlert($('verify-tx-result'), err.message, 'red');
    }
    await loadStatus();
    loadOrdersTab().catch(() => {});
  });
  $('retry-poll-btn').addEventListener('click', retrySync);
  $('verify-tx-input').addEventListener('input', (e) => {
    const secretErr = detectClientSecret(e.target.value, 'strict');
    $('verify-tx-btn').disabled = Boolean(secretErr);
    if (secretErr) showAlert($('verify-tx-result'), secretErr, 'red');
    else if ($('verify-tx-result').textContent.startsWith('Zero-Secret Guard:')) hideAlert($('verify-tx-result'));
  });
  $('verify-tx-btn').addEventListener('click', verifyTxId);

  $('fetch-mainnet-btn').addEventListener('click', () => fetchMainnetSample($('sim-feedback')));
  $('fetch-mainnet-receipt-btn').addEventListener('click', () => fetchMainnetSample($('receipts-feedback')));
  document.querySelectorAll('.scenario-btn').forEach((btn) => btn.addEventListener('click', () => runScenario(btn)));
  $('reset-sim-btn').addEventListener('click', async () => {
    await apiFetch('/api/preview/reset', { method: 'POST' }).catch(() => {});
    showAlert($('sim-feedback'), 'Simulated lane cleared. The live ledger was not touched.', 'wait');
    loadToday();
  });
  ['cfg-merchant-address', 'cfg-store-name', 'cfg-poll-interval', 'cfg-order-timeout'].forEach((id) => {
    $(id).addEventListener('input', onSettingsInput);
  });
  $('save-settings-btn').addEventListener('click', saveSettings);

  $('rc-download-btn').addEventListener('click', downloadReceipt);
  $('rc-json-btn').addEventListener('click', () => {
    const r = state.receipt;
    if (!r) return;
    const safeId = String(r.bundle.payload.order_id || 'receipt').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60);
    downloadBlob(`${JSON.stringify(r.bundle, null, 2)}\n`, 'application/json', `cleartill-receipt-${safeId}.json`);
  });
  $('tamper-test-btn').addEventListener('click', tamperOneByte);
  $('verify-receipt-btn').addEventListener('click', verifyPastedReceipt);
  $('receipt-file-input').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    $('receipt-json-input').value = await file.text();
    e.target.value = '';
    verifyPastedReceipt();
  });
  $('clear-receipt-btn').addEventListener('click', () => {
    $('receipt-json-input').value = '';
    hideAlert($('receipt-verify-banner'));
  });

  setInterval(() => {
    if (state.screen === 'pay') tickCountdown();
  }, 1000);
  setInterval(() => {
    const o = state.activeOrder;
    if (state.screen === 'pay' && o && (ORDER_STATUS[o.status] || {}).open) refreshActiveOrder();
  }, 5000);
  setInterval(loadStatus, 30000);

  // Initial load
  $('zreport-date').value = new Date().toISOString().slice(0, 10);
  renderKeypad();
  show('charge');
  loadStatus().then(() => loadToday());
})();
