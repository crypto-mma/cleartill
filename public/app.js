(function () {
  'use strict';

  const state = {
    tab: 'counter',
    previewMode: false,
    lane: 'live',
    activeOrder: null,
    sep0007Enabled: false,
    keypadInput: '5.00',
    statusData: null,
    defaultMerchantAddress: '',
    defaultMerchantAddressShort: 'GBBWYZ...3DCEZW',
    defaultQrSvg: '',
    orders: [],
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

  function $(id) {
    return document.getElementById(id);
  }

  async function apiFetch(url, options = {}) {
    const opts = {
      credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(options.headers || {}) },
      ...options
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

  function showAlert(el, message, tone = '') {
    if (!el) return;
    el.textContent = message;
    el.className = `alert ${tone ? `alert-${tone}` : ''}`.trim();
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
    if (btnEl) {
      const labelEl = btnEl.querySelector('span') || btnEl;
      const orig = labelEl.textContent;
      labelEl.textContent = 'Copied';
      setTimeout(() => { labelEl.textContent = orig; }, 1200);
    }
  }

  // --- Tabs ---
  function switchTab(tabName) {
    state.tab = tabName;
    document.querySelectorAll('.tab-panel').forEach((el) => {
      el.classList.toggle('hidden', el.id !== `tab-${tabName}`);
    });
    document.querySelectorAll('.nav-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === tabName);
    });
    if (tabName === 'orders') {
      loadOrdersTab();
    } else if (tabName === 'zreport') {
      loadZReport();
    }
  }

  function setLane(lane) {
    state.lane = lane === 'sim' ? 'sim' : 'live';
    ['orders', 'zreport'].forEach((prefix) => {
      const liveBtn = $(`${prefix}-lane-live`);
      const simBtn = $(`${prefix}-lane-sim`);
      if (liveBtn) liveBtn.classList.toggle('active', state.lane === 'live');
      if (simBtn) simBtn.classList.toggle('active', state.lane === 'sim');
    });
    if (state.tab === 'orders') loadOrdersTab();
    if (state.tab === 'zreport') loadZReport();
  }

  // --- Status & Horizon Banner ---
  async function loadStatus() {
    try {
      const data = await apiFetch('/api/status');
      state.statusData = data;
      state.previewMode = Boolean(data.settings.previewMode);

      if (!state.initializedLane) {
        state.initializedLane = true;
        state.lane = state.previewMode ? 'sim' : 'live';
        setLane(state.lane);
      }

      $('store-name-heading').textContent = data.settings.storeName || 'Roastery Counter #1';
      $('mode-badge').textContent = state.previewMode ? 'Terminal Active' : `Port ${data.settings.hostPort}`;

      state.defaultMerchantAddress = data.settings.activeMerchantAddress || data.settings.merchantAddress || data.settings.demoMerchantAddress || '';
      state.defaultMerchantAddressShort = data.settings.activeMerchantAddressShort || data.settings.merchantAddressShort || 'GBBWYZ...3DCEZW';
      if (data.settings.defaultQrSvg) {
        state.defaultQrSvg = data.settings.defaultQrSvg;
      }

      // Horizon health indicator & Degraded Banner
      const h = data.horizon;
      const pill = $('horizon-pill');
      const dot = $('horizon-dot');
      const pillText = $('horizon-pill-text');
      const banner = $('degraded-banner');

      if (h.degraded) {
        pill.className = 'pill pill-crimson';
        dot.className = 'dot dot-sm dot-crimson';
        pillText.textContent = 'HORIZON DEGRADED';
        $('degraded-reason').textContent = h.lastError || 'Horizon API unavailable.';
        $('degraded-meta').textContent = ` Last OK: ${h.lastSuccessUtc || 'never'} | Failures: ${h.consecutiveFailures} | Next retry: ${h.nextPollDelaySeconds}s`;
        banner.classList.remove('hidden');
      } else if (h.state === 'SYNCED' && h.lastSuccessUtc) {
        pill.className = 'pill pill-emerald-soft';
        dot.className = 'dot dot-sm dot-emerald';
        pillText.textContent = `Mainnet Synced · ${h.lastSuccessUtc.slice(11, 19)} UTC`;
        banner.classList.add('hidden');
      } else {
        pill.className = 'pill';
        dot.className = 'dot dot-sm dot-emerald';
        pillText.textContent = state.previewMode
          ? 'Mainnet Ready Read-Only'
          : (data.settings.merchantConfigured ? 'Horizon Polling Ready' : 'Configure G... Address');
        banner.classList.add('hidden');
      }

      if (!state.activeOrder) {
        renderDraftSlip();
      }

      // Populate Counter Settings form if user hasn't edited it
      if (!$('cfg-merchant-address').dataset.dirty) {
        $('cfg-merchant-address').value = data.settings.merchantAddress || '';
      }
      if (!$('cfg-store-name').dataset.dirty) {
        $('cfg-store-name').value = data.settings.storeName || '';
      }
      if (!$('cfg-poll-interval').dataset.dirty) {
        $('cfg-poll-interval').value = String(data.settings.pollIntervalSeconds || 15);
      }
      if (!$('cfg-order-timeout').dataset.dirty) {
        $('cfg-order-timeout').value = String(data.settings.orderTimeoutMinutes || 15);
      }
      $('settings-summary-addr').textContent = data.settings.merchantConfigured
        ? data.settings.merchantAddressShort
        : (state.previewMode ? 'Demo Read-Only' : 'Not configured');

      if (state.previewMode) {
        $('save-settings-btn').disabled = true;
        $('save-settings-btn').textContent = 'Locked in Preview Mode';
        if ($('poll-now-btn')) {
          $('poll-now-btn').disabled = true;
          $('poll-now-btn').title = 'Live background polling is disabled in Preview Mode';
        }
      }
    } catch {
      // Ignore transient network errors during background refresh
    }
  }

  // --- Active Payment Slip Rendering ---
  function formatCountdown(expiresAtMs) {
    const diffSec = Math.floor((expiresAtMs - Date.now()) / 1000);
    if (diffSec <= 0) return 'EXPIRED / LATE GRACE';
    const mins = Math.floor(diffSec / 60);
    const secs = diffSec % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')} LEFT`;
  }

  function statusStyle(status) {
    switch (status) {
      case 'PAID':
      case 'OVERPAID':
        return { pill: 'pill pill-emerald', dot: 'dot dot-emerald' };
      case 'PENDING':
      case 'UNDERPAID':
      case 'LATE_PAYMENT_REVIEW':
        return { pill: 'pill pill-amber', dot: 'dot dot-amber' };
      default:
        return { pill: 'pill pill-crimson', dot: 'dot dot-crimson' };
    }
  }

  function slipStatusStyle(status) {
    switch (status) {
      case 'PAID':
      case 'OVERPAID':
        return { pill: 'status-pill status-pill-verified', dot: 'dot dot-emerald' };
      case 'PENDING':
      case 'UNDERPAID':
      case 'LATE_PAYMENT_REVIEW':
        return { pill: 'status-pill status-pill-waiting', dot: 'dot dot-amber' };
      default:
        return { pill: 'status-pill status-pill-error', dot: 'dot dot-crimson' };
    }
  }

  function formatDraftExactAmount(rawVal) {
    const num = Number.parseFloat(rawVal);
    const safe = Number.isFinite(num) && num >= 0.01 ? num : 0.01;
    const micro = 0.0001;
    const total = safe + micro;
    return {
      baseLabel: safe.toFixed(2),
      exactLabel: total.toFixed(4)
    };
  }

  function renderDraftSlip() {
    const { baseLabel, exactLabel } = formatDraftExactAmount(state.keypadInput);
    const note = ($('invoice-note')?.value || '').trim();

    $('slip-order-memo').textContent = '#CT-READY';
    const laneBadge = $('slip-lane-badge');
    laneBadge.className = 'pill pill-square hidden';
    laneBadge.textContent = 'READY';

    $('slip-store-note').textContent = note ? `Customer Checkout Slip · ${note}` : 'Customer Checkout Slip';
    $('slip-status-pill').className = 'status-pill status-pill-waiting';
    $('slip-status-pill').querySelector('.dot').className = 'dot dot-amber';
    $('slip-status-text').textContent = 'READY AT COUNTER';

    if (state.defaultQrSvg) {
      $('qr-container').innerHTML = state.defaultQrSvg;
    }
    $('slip-address-short').textContent = state.defaultMerchantAddressShort || 'GBBWYZ...3DCEZW';
    $('slip-exact-amount').textContent = `${exactLabel} Pi`;
    $('slip-microtag-pill').textContent = '+0.0001 unique micro-tag';
    $('slip-memo-tile').textContent = 'CT-READY';
    $('slip-paid-meta').textContent = `Base ${baseLabel} Pi + 4-digit micro-tag (locked on Generate)`;
    $('slip-receipt-bar').classList.add('hidden');
  }

  function renderActiveSlip(order) {
    state.activeOrder = order;
    if (!order) {
      renderDraftSlip();
      return;
    }

    $('slip-order-memo').textContent = `#${order.orderMemo}`;
    const laneBadge = $('slip-lane-badge');
    if (order.lane === 'live') {
      laneBadge.className = 'pill pill-emerald-soft pill-square';
      laneBadge.textContent = 'LIVE MAINNET';
    } else {
      laneBadge.className = 'pill pill-amber pill-square';
      laneBadge.textContent = 'SIMULATED';
    }

    $('slip-store-note').textContent = order.itemNote
      ? `Customer Checkout Slip · ${order.itemNote}`
      : 'Customer Checkout Slip';

    const sty = slipStatusStyle(order.status);
    $('slip-status-pill').className = sty.pill;
    $('slip-status-pill').querySelector('.dot').className = sty.dot;
    if (order.status === 'PENDING') {
      $('slip-status-text').textContent = `AWAITING PAYMENT AT COUNTER · ${formatCountdown(order.expiresAtMs)}`;
    } else if (order.status === 'UNDERPAID') {
      $('slip-status-text').textContent = `UNDERPAID · REMAINING ${order.remainingPi} Pi`;
    } else if (order.status === 'PAID') {
      const modeTag = order.matchMode === 'MODE_B_MICRO_TAG' ? ' (MODE B MICRO-TAG)' : (order.matchMode === 'MODE_A_MEMO' ? ' (MODE A MEMO)' : '');
      $('slip-status-text').textContent = `VERIFIED ON-CHAIN · PAID${modeTag}`;
    } else if (order.status === 'OVERPAID') {
      $('slip-status-text').textContent = `OVERPAID · CHANGE DUE ${order.changeDuePi} Pi`;
    } else if (order.status === 'LATE_PAYMENT_REVIEW') {
      $('slip-status-text').textContent = 'LATE PAYMENT REVIEW (+5M GRACE)';
    } else {
      $('slip-status-text').textContent = order.status;
    }

    // QR Code (raw G... by default, experimental SEP-0007 toggle)
    $('qr-container').innerHTML = state.sep0007Enabled ? order.sep0007QrSvg : order.qrSvg;
    $('slip-address-short').textContent = order.merchantAddressShort || order.merchantAddress;

    $('slip-microtag-pill').textContent = `${order.microTagLabel} unique micro-tag`;
    $('slip-exact-amount').textContent = `${order.expectedAmountPi} Pi`;
    $('slip-memo-tile').textContent = order.orderMemo;

    if (BigInt(order.paidAmountStroops || '0') > 0n) {
      $('slip-paid-meta').textContent = `Paid: ${order.paidAmountPi} Pi (${order.payments.length} tx${order.payments.length === 1 ? '' : 's'})`;
    } else {
      $('slip-paid-meta').textContent = `Base ${order.baseAmountPi} Pi + ${order.microTagLabel} Pi (${order.expectedAmountStroops} stroops)`;
    }

    const receiptBar = $('slip-receipt-bar');
    if (order.receiptBundle) {
      receiptBar.classList.remove('hidden');
      $('slip-receipt-hash').textContent = `SHA-256: ${order.receiptSha256}`;
      $('slip-dl-html').href = `/api/orders/${encodeURIComponent(order.id)}/receipt.html?lane=${encodeURIComponent(order.lane)}`;
      $('slip-dl-json').href = `/api/orders/${encodeURIComponent(order.id)}/receipt.json?lane=${encodeURIComponent(order.lane)}`;
    } else {
      receiptBar.classList.add('hidden');
    }
  }

  // --- Keypad ---
  function updateKeypadDisplay(val) {
    state.keypadInput = val;
    $('keypad-display').textContent = val || '0.00';
    if (!state.activeOrder || state.activeOrder.status !== 'PENDING') {
      state.activeOrder = null;
      renderDraftSlip();
    }
  }

  document.querySelectorAll('.keypad-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-key');
      if (key === 'clear') {
        updateKeypadDisplay('0.00');
        return;
      }
      if (key === 'backspace') {
        if (state.keypadInput.length <= 1) updateKeypadDisplay('0');
        else updateKeypadDisplay(state.keypadInput.slice(0, -1));
        return;
      }
      if (key === '.') {
        if (!state.keypadInput.includes('.')) updateKeypadDisplay(`${state.keypadInput}.`);
        return;
      }
      if (state.keypadInput === '0' || state.keypadInput === '0.00') {
        updateKeypadDisplay(key);
      } else {
        const parts = state.keypadInput.split('.');
        if (parts[1] && parts[1].length >= 4) return;
        updateKeypadDisplay(state.keypadInput + key);
      }
    });
  });

  document.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('invoice-note').value = btn.getAttribute('data-note') || '';
      state.activeOrder = null;
      updateKeypadDisplay(btn.getAttribute('data-amount') || '1.00');
    });
  });

  $('invoice-note').addEventListener('input', () => {
    if (!state.activeOrder) renderDraftSlip();
  });

  // On narrow viewports the slip sits above the keypad, so bring it back into view.
  function scrollSlipIntoViewOnMobile() {
    if (!window.matchMedia('(max-width: 960px)').matches) return;
    const slip = document.querySelector('.slip-card');
    if (slip) slip.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // --- Generate Checkout Card ---
  $('generate-checkout-btn').addEventListener('click', async () => {
    const feedback = $('create-order-feedback');
    hideAlert(feedback);
    const amountPi = state.keypadInput.trim();
    const itemNote = $('invoice-note').value.trim();

    const secretErr = detectClientSecret(itemNote, 'text');
    if (secretErr) {
      showAlert(feedback, secretErr, 'crimson');
      return;
    }

    const targetLane = state.previewMode ? 'sim' : 'live';
    try {
      const res = await apiFetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lane: targetLane, amountPi, itemNote })
      });
      renderActiveSlip(res.order);
      scrollSlipIntoViewOnMobile();
      showAlert(
        feedback,
        `Created ${targetLane === 'sim' ? 'Simulated' : 'Live'} order #${res.order.orderMemo} for ${res.order.expectedAmountPi} Pi.`,
        targetLane === 'sim' ? 'amber' : 'emerald'
      );
      loadStatus();
    } catch (err) {
      showAlert(feedback, err.message, 'crimson');
    }
  });

  // --- Copy Buttons & SEP-0007 Toggle ---
  $('copy-amount-btn').addEventListener('click', () => {
    const val = state.activeOrder
      ? state.activeOrder.expectedAmountPi
      : formatDraftExactAmount(state.keypadInput).exactLabel;
    copyText(val, $('copy-amount-btn'));
  });
  $('copy-memo-btn').addEventListener('click', () => {
    const val = state.activeOrder ? state.activeOrder.orderMemo : 'CT-READY';
    copyText(val, $('copy-memo-btn'));
  });
  $('copy-address-btn').addEventListener('click', () => {
    const val = state.activeOrder ? state.activeOrder.merchantAddress : state.defaultMerchantAddress;
    copyText(val, $('copy-address-btn'));
  });
  $('sep0007-toggle').addEventListener('change', async (e) => {
    state.sep0007Enabled = Boolean(e.target.checked);
    if (state.activeOrder) {
      renderActiveSlip(state.activeOrder);
      return;
    }
    if (state.sep0007Enabled && state.defaultMerchantAddress) {
      const { exactLabel } = formatDraftExactAmount(state.keypadInput);
      const uri = `web+stellar:pay?destination=${encodeURIComponent(state.defaultMerchantAddress)}&amount=${encodeURIComponent(exactLabel)}&memo=CT-READY&memo_type=MEMO_TEXT`;
      try {
        const res = await fetch(`/api/qr?text=${encodeURIComponent(uri)}`);
        if (res.ok) $('qr-container').innerHTML = await res.text();
      } catch {
        // fallback to default QR
      }
    } else {
      renderDraftSlip();
    }
  });

  $('slip-verify-now-btn').addEventListener('click', () => {
    if (state.activeOrder && state.activeOrder.receiptBundle) {
      openVerifierWithBundle(state.activeOrder.receiptBundle);
    }
  });

  // --- Live Mainnet (Read-Only) Fetch ---
  $('fetch-mainnet-btn').addEventListener('click', async () => {
    const btn = $('fetch-mainnet-btn');
    const listEl = $('live-mainnet-results');
    btn.disabled = true;
    btn.textContent = 'Querying api.mainnet.minepi.com...';
    listEl.classList.remove('hidden');
    listEl.innerHTML = '<div class="alert">Fetching live Pi Mainnet payments...</div>';

    try {
      const data = await apiFetch('/api/preview/live-mainnet', { method: 'POST' });
      state.lastLiveMainnetPayments = data.payments || [];
      loadStatus();

      if (state.lastLiveMainnetPayments.length === 0) {
        listEl.innerHTML = '<div class="alert alert-amber">No native payments returned in latest batch.</div>';
        return;
      }

      listEl.innerHTML = `<div style="font-size:11px;color:var(--emerald-ink);font-weight:600;" class="mono">Fetched ${data.count} real Mainnet txs in ${data.latencyMs}ms</div>` +
        state.lastLiveMainnetPayments.map((p, idx) => {
          const flagHtml = p.quarantineFlag
            ? `<span class="pill pill-crimson pill-square">${escapeHtml(p.quarantineFlag)}</span>`
            : `<span class="pill pill-emerald-soft pill-square">CLEAN NATIVE</span>`;
          const memoLabel = p.memo ? `Memo: ${escapeHtml(p.memo.slice(0, 32))}` : 'memo_type: none';
          return `<div class="mainnet-item">
            <div class="mainnet-item-top">
              <strong class="mono">${escapeHtml(p.amountPi)} Pi</strong>
              ${flagHtml}
            </div>
            <div class="mono" style="font-size:11px;color:var(--muted);">
              ${escapeHtml(p.fromShort)} -&gt; ${escapeHtml(p.toShort)} · ${memoLabel}
            </div>
            <div class="mainnet-item-actions">
              <a class="link-emerald" href="${escapeHtml(p.explorerUrl)}" target="_blank" rel="noopener noreferrer">BlockExplorer Tx</a>
              <button class="btn btn-secondary btn-sm mainnet-verify-btn" data-idx="${idx}" type="button">Verify SHA-256</button>
              <button class="btn btn-secondary btn-sm mainnet-html-btn" data-idx="${idx}" type="button">HTML Receipt</button>
            </div>
          </div>`;
        }).join('');

      listEl.querySelectorAll('.mainnet-verify-btn').forEach((vBtn) => {
        vBtn.addEventListener('click', () => {
          const item = state.lastLiveMainnetPayments[Number(vBtn.getAttribute('data-idx'))];
          if (item && item.receiptBundle) openVerifierWithBundle(item.receiptBundle);
        });
      });

      listEl.querySelectorAll('.mainnet-html-btn').forEach((hBtn) => {
        hBtn.addEventListener('click', async () => {
          const item = state.lastLiveMainnetPayments[Number(hBtn.getAttribute('data-idx'))];
          if (!item || !item.receiptBundle) return;
          const res = await fetch('/api/preview/live-mainnet/receipt.html', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(item.receiptBundle)
          });
          if (!res.ok) return;
          const htmlText = await res.text();
          const blob = new Blob([htmlText], { type: 'text/html;charset=utf-8' });
          const blobUrl = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = blobUrl;
          a.download = `cleartill-mainnet-${item.opId}.html`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
        });
      });
    } catch (err) {
      listEl.innerHTML = `<div class="alert alert-crimson">${escapeHtml(err.message)}</div>`;
      loadStatus();
    } finally {
      btn.disabled = false;
      btn.textContent = 'Fetch Latest Mainnet Payment';
    }
  });

  // --- Simulated Checkout 6 Scenarios ---
  document.querySelectorAll('.scenario-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const scenario = btn.getAttribute('data-scenario');
      const feedback = $('sim-feedback');
      showAlert(feedback, `Running simulated scenario "${scenario}"...`, 'amber');
      try {
        const res = await apiFetch(`/api/preview/simulate/${encodeURIComponent(scenario)}`, {
          method: 'POST'
        });
        const tone = res.outcome === 'SETTLED' ? 'emerald' : (res.outcome === 'BLOCKED' ? 'crimson' : 'amber');
        showAlert(feedback, `[SIMULATED] ${res.title}: ${res.summary}`, tone);
        if (res.order) {
          renderActiveSlip(res.order);
        }
        loadStatus();
      } catch (err) {
        showAlert(feedback, err.message, 'crimson');
      }
    });
  });

  $('reset-sim-btn').addEventListener('click', async () => {
    await apiFetch('/api/preview/reset', { method: 'POST' });
    state.activeOrder = null;
    renderDraftSlip();
    showAlert($('sim-feedback'), 'Simulated session tables cleared. Live ledger untouched.', 'amber');
    loadStatus();
    if (state.tab === 'orders') loadOrdersTab();
    if (state.tab === 'zreport') loadZReport();
  });

  // --- Counter Settings & Live Client Zero-Secret Guard ---
  ['cfg-merchant-address', 'cfg-store-name', 'cfg-poll-interval', 'cfg-order-timeout'].forEach((id) => {
    $(id).addEventListener('input', (e) => {
      e.target.dataset.dirty = '1';
      if (id === 'cfg-merchant-address' || id === 'cfg-store-name') {
        const mode = id === 'cfg-store-name' ? 'text' : 'strict';
        const msg = detectClientSecret(e.target.value, mode);
        if (msg) {
          showAlert($('zero-secret-alert'), msg, 'crimson');
          $('save-settings-btn').disabled = true;
        } else {
          hideAlert($('zero-secret-alert'));
          if (!state.previewMode) $('save-settings-btn').disabled = false;
        }
      }
    });
  });

  $('save-settings-btn').addEventListener('click', async () => {
    const feedback = $('settings-feedback');
    hideAlert(feedback);
    const merchantAddress = $('cfg-merchant-address').value.trim();
    const storeName = $('cfg-store-name').value.trim();
    const pollIntervalSeconds = Number.parseInt($('cfg-poll-interval').value, 10);
    const orderTimeoutMinutes = Number.parseInt($('cfg-order-timeout').value, 10);

    const secretErr = detectClientSecret(merchantAddress, 'strict') || detectClientSecret(storeName, 'text');
    if (secretErr) {
      showAlert($('zero-secret-alert'), secretErr, 'crimson');
      return;
    }

    try {
      await apiFetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ merchantAddress, storeName, pollIntervalSeconds, orderTimeoutMinutes })
      });
      ['cfg-merchant-address', 'cfg-store-name', 'cfg-poll-interval', 'cfg-order-timeout'].forEach((id) => {
        delete $(id).dataset.dirty;
      });
      showAlert(feedback, 'Counter settings saved and applied to live runtime.', 'emerald');
      loadStatus();
    } catch (err) {
      showAlert(feedback, err.message, 'crimson');
    }
  });

  // --- Orders & Ledger Queue Tab ---
  async function loadOrdersTab() {
    const lane = state.lane;
    const [ordersRes, unmatchedRes, quarantineRes] = await Promise.all([
      apiFetch(`/api/orders?lane=${lane}`),
      apiFetch(`/api/unmatched?lane=${lane}`),
      apiFetch(`/api/quarantine?lane=${lane}`)
    ]);

    state.orders = ordersRes.orders || [];
    $('orders-count-pill').textContent = `${state.orders.length} orders (${lane.toUpperCase()})`;

    const tbody = $('orders-tbody');
    if (state.orders.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" style="color:var(--subtle);text-align:center;">No orders in this lane yet.</td></tr>';
    } else {
      tbody.innerHTML = state.orders.map((ord) => {
        const sty = statusStyle(ord.status);
        const actions = [];
        actions.push(`<button class="btn btn-secondary btn-sm ord-open-btn" data-id="${escapeHtml(ord.id)}" type="button">Slip</button>`);
        if (ord.status === 'LATE_PAYMENT_REVIEW') {
          actions.push(`<button class="btn btn-emerald btn-sm ord-confirm-late-btn" data-id="${escapeHtml(ord.id)}" type="button">Confirm Late</button>`);
          actions.push(`<button class="btn btn-crimson btn-sm ord-refund-btn" data-id="${escapeHtml(ord.id)}" type="button">Refund Note</button>`);
        }
        if (ord.receiptBundle) {
          actions.push(`<button class="btn btn-primary btn-sm ord-verify-btn" data-id="${escapeHtml(ord.id)}" type="button">Verify</button>`);
          actions.push(`<a class="btn btn-secondary btn-sm" href="/api/orders/${encodeURIComponent(ord.id)}/receipt.html?lane=${encodeURIComponent(lane)}" download>HTML</a>`);
        }
        return `<tr>
          <td>
            <div class="mono" style="font-weight:600;">${escapeHtml(ord.orderMemo)}</div>
            <div style="font-size:12px;color:var(--muted);">${escapeHtml(ord.itemNote || 'Counter Sale')}</div>
          </td>
          <td><span class="${sty.pill}">${escapeHtml(ord.status)}</span></td>
          <td class="num-right mono">${escapeHtml(ord.expectedAmountPi)} Pi</td>
          <td class="num-right mono">
            ${escapeHtml(ord.paidAmountPi)} Pi
            ${ord.status === 'UNDERPAID' ? `<div style="font-size:11px;color:var(--amber-ink);">Rem ${escapeHtml(ord.remainingPi)}</div>` : ''}
            ${ord.status === 'OVERPAID' ? `<div style="font-size:11px;color:var(--emerald-ink);">Chg ${escapeHtml(ord.changeDuePi)}</div>` : ''}
          </td>
          <td class="mono" style="font-size:12px;">
            ${ord.payments.length} tx${ord.payments.length === 1 ? '' : 's'}
            <div style="color:var(--subtle);font-size:11px;">${escapeHtml(ord.matchMode || 'PENDING')}</div>
          </td>
          <td><div style="display:flex;gap:6px;flex-wrap:wrap;">${actions.join('')}</div></td>
        </tr>`;
      }).join('');

      tbody.querySelectorAll('.ord-open-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const found = state.orders.find((o) => o.id === btn.getAttribute('data-id'));
          if (found) {
            renderActiveSlip(found);
            switchTab('counter');
          }
        });
      });

      tbody.querySelectorAll('.ord-verify-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const found = state.orders.find((o) => o.id === btn.getAttribute('data-id'));
          if (found && found.receiptBundle) openVerifierWithBundle(found.receiptBundle);
        });
      });

      tbody.querySelectorAll('.ord-confirm-late-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-id');
          await apiFetch(`/api/orders/${encodeURIComponent(id)}/confirm-late`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ lane })
          });
          loadOrdersTab();
        });
      });

      tbody.querySelectorAll('.ord-refund-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-id');
          await apiFetch(`/api/orders/${encodeURIComponent(id)}/refund`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ lane, note: 'Refund recorded by merchant at counter' })
          });
          loadOrdersTab();
        });
      });
    }

    // Unmatched incoming queue
    const unmatched = unmatchedRes.events || [];
    const openUnmatched = unmatched.filter((u) => u.status === 'OPEN');
    $('unmatched-count-pill').textContent = `${openUnmatched.length} open`;
    const openOrders = state.orders.filter((o) => o.status === 'PENDING' || o.status === 'UNDERPAID');

    const unmatchedEl = $('unmatched-list');
    if (unmatched.length === 0) {
      unmatchedEl.innerHTML = '<p style="margin:0;color:var(--subtle);font-size:13px;">No unmatched incoming payments in this lane.</p>';
    } else {
      unmatchedEl.innerHTML = unmatched.map((ev) => {
        const orderOptions = openOrders
          .map((o) => `<option value="${escapeHtml(o.id)}">${escapeHtml(o.orderMemo)} (${escapeHtml(o.expectedAmountPi)} Pi)</option>`)
          .join('');
        const controls = ev.status === 'OPEN'
          ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;">
              ${openOrders.length > 0 ? `<select class="select unm-select" data-id="${ev.id}" style="width:auto;padding:4px 8px;font-size:12px;">${orderOptions}</select>
              <button class="btn btn-emerald btn-sm unm-link-btn" data-id="${ev.id}" type="button">Link to Order</button>` : ''}
              <button class="btn btn-secondary btn-sm unm-refund-btn" data-id="${ev.id}" type="button">Record Refund</button>
            </div>`
          : `<div class="mono" style="font-size:11px;color:var(--muted);">Resolved: ${escapeHtml(ev.status)} ${escapeHtml(ev.resolutionNote || ev.linkedOrderId || '')}</div>`;

        return `<div class="mainnet-item">
          <div class="mainnet-item-top">
            <strong class="mono">${escapeHtml(ev.amountPi)} Pi</strong>
            <span class="pill pill-amber pill-square">${escapeHtml(ev.reason)}</span>
          </div>
          <div class="mono" style="font-size:11px;color:var(--muted);">
            Tx: ${escapeHtml(ev.txHash.slice(0, 14))}... · Memo: ${escapeHtml(ev.memo || '(none)')} · ${escapeHtml(ev.createdAtUtc)}
          </div>
          ${controls}
        </div>`;
      }).join('');

      unmatchedEl.querySelectorAll('.unm-link-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-id');
          const select = unmatchedEl.querySelector(`.unm-select[data-id="${id}"]`);
          if (!select || !select.value) return;
          await apiFetch(`/api/unmatched/${id}/link`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ lane, orderId: select.value })
          });
          loadOrdersTab();
        });
      });

      unmatchedEl.querySelectorAll('.unm-refund-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-id');
          await apiFetch(`/api/unmatched/${id}/resolve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ lane, resolution: 'REFUNDED', note: 'Refunded manually' })
          });
          loadOrdersTab();
        });
      });
    }

    // Quarantined events
    const quarantined = quarantineRes.events || [];
    $('quarantine-count-pill').textContent = `${quarantined.length} events`;
    const quarantineEl = $('quarantine-list');
    if (quarantined.length === 0) {
      quarantineEl.innerHTML = '<p style="margin:0;color:var(--subtle);font-size:13px;">No quarantined dust, phishing spam, or blocked replays.</p>';
    } else {
      quarantineEl.innerHTML = quarantined.map((q) => {
        const canPromote = q.reason !== 'DUPLICATE_REPLAY' && q.reason !== 'FAKE_TXID' && BigInt(q.amountStroops || '0') > 0n;
        const actionHtml = canPromote
          ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;">
              <button class="btn btn-secondary btn-sm quar-promote-btn" data-id="${q.id}" type="button">Move to Unmatched Queue</button>
            </div>`
          : '';
        return `
        <div class="mainnet-item">
          <div class="mainnet-item-top">
            <span class="mono" style="font-weight:600;">${escapeHtml(q.amountPi)} Pi</span>
            <span class="pill pill-crimson pill-square">${escapeHtml(q.reason)}</span>
          </div>
          <div class="mono" style="font-size:11px;color:var(--muted);">
            Tx: ${escapeHtml(q.txHash.slice(0, 16))}... · Memo: ${escapeHtml(q.memo || '(none)')}
          </div>
          ${actionHtml}
        </div>
      `;
      }).join('');

      quarantineEl.querySelectorAll('.quar-promote-btn').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-id');
          btn.disabled = true;
          try {
            await apiFetch(`/api/quarantine/${id}/promote`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ lane })
            });
            await loadOrdersTab();
            await loadStatus();
          } catch (err) {
            btn.disabled = false;
            showAlert($('verify-tx-result'), err.message, 'crimson');
          }
        });
      });
    }
  }

  // Manual TxID Verifier with 0-byte client-side Zero-Secret Guard
  $('verify-tx-input').addEventListener('input', (e) => {
    const out = $('verify-tx-result');
    const secretErr = detectClientSecret(e.target.value, 'strict');
    if (secretErr) {
      showAlert(out, secretErr, 'crimson');
      $('verify-tx-btn').disabled = true;
    } else {
      $('verify-tx-btn').disabled = false;
      if (out.textContent && out.textContent.startsWith('Zero-Secret Guard:')) {
        hideAlert(out);
      }
    }
  });

  $('verify-tx-btn').addEventListener('click', async () => {
    const txHash = $('verify-tx-input').value.trim();
    const out = $('verify-tx-result');
    if (!txHash) {
      showAlert(out, 'Paste a 64-character Pi Mainnet TxID first.', 'amber');
      return;
    }
    const secretErr = detectClientSecret(txHash, 'strict');
    if (secretErr) {
      showAlert(out, secretErr, 'crimson');
      return;
    }
    showAlert(out, 'Checking Pi Mainnet Horizon...', '');
    try {
      const res = await apiFetch('/api/verify-tx', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ txHash, lane: state.lane })
      });
      if (!res.verified) {
        showAlert(out, `${res.code}: ${res.error}`, 'crimson');
        loadOrdersTab();
      } else {
        const paySummary = (res.payments || []).map((p) => `${p.amountPi} Pi`).join(', ') || '0 native payments';
        showAlert(out, `VERIFIED ON PI MAINNET: Ledger #${res.ledger} · ${paySummary} · UTC ${res.createdAtUtc}`, 'emerald');
      }
    } catch (err) {
      showAlert(out, err.message, 'crimson');
    }
  });

  // --- Z-Report Tab ---
  async function loadZReport() {
    const dateInput = $('zreport-date');
    if (!dateInput.value) {
      dateInput.value = new Date().toISOString().slice(0, 10);
    }
    const date = dateInput.value;
    const lane = state.lane;
    $('download-zreport-csv').href = `/api/z-report.csv?date=${encodeURIComponent(date)}&lane=${encodeURIComponent(lane)}`;

    const report = await apiFetch(`/api/z-report?date=${encodeURIComponent(date)}&lane=${encodeURIComponent(lane)}`);
    const s = report.summary;
    $('kpi-settled').textContent = String(s.settledCount);
    $('kpi-gross').textContent = `${s.grossPaidPi} Pi`;
    $('kpi-change').textContent = `${s.overpaidChangeDuePi} Pi`;
    $('kpi-quarantined').textContent = String(s.quarantinedCount);
    $('zreport-breakdown').textContent =
      `Lane: ${report.ledgerMode} | Date: ${report.date} | Paid: ${s.paidCount} | Overpaid: ${s.overpaidCount} | ` +
      `Underpaid: ${s.underpaidCount} (Rem ${s.underpaidRemainingPi} Pi) | Pending: ${s.pendingCount} | ` +
      `Late Review: ${s.lateReviewCount} | Expired: ${s.expiredCount} | Unmatched Open: ${s.unmatchedOpenCount}`;
  }

  // --- 0-Request Offline WebCrypto Receipt Verifier ---
  async function verifyReceiptLocally() {
    const raw = $('receipt-json-input').value.trim();
    const outBox = $('receipt-verify-output');
    const banner = $('receipt-verify-banner');
    outBox.classList.remove('hidden');

    if (!raw) {
      showAlert(banner, 'Paste a JSON receipt bundle to verify.', 'amber');
      return;
    }

    let bundle;
    try {
      bundle = JSON.parse(raw);
    } catch {
      showAlert(banner, 'TAMPERED / INVALID JSON: Could not parse receipt JSON bundle.', 'crimson');
      $('verify-expected-hash').textContent = '(invalid JSON)';
      $('verify-computed-hash').textContent = '(cannot compute)';
      $('verify-decoded-meta').textContent = '';
      return;
    }

    if (!bundle || typeof bundle !== 'object' || !bundle.payload || typeof bundle.receipt_sha256 !== 'string') {
      showAlert(banner, 'INVALID SCHEMA: Expected {"payload": {...}, "receipt_sha256": "..."}.', 'crimson');
      return;
    }

    const expected = bundle.receipt_sha256.trim().toLowerCase();
    const computed = await localSha256Hex(canonicalJson(bundle.payload));
    const isMatch = expected === computed && /^[0-9a-f]{64}$/.test(expected);

    $('verify-expected-hash').textContent = expected;
    $('verify-computed-hash').textContent = computed;
    $('verify-decoded-meta').textContent =
      `Mode: ${bundle.payload.ledger_mode || 'UNKNOWN'} | Order: ${bundle.payload.order_memo || bundle.payload.order_id} | ` +
      `Paid: ${bundle.payload.paid_amount_pi} Pi (${bundle.payload.paid_amount_stroops} stroops) | Status: ${bundle.payload.status}`;

    if (isMatch) {
      showAlert(banner, 'VERIFIED (EXACT SHA-256 MATCH) · 0 network requests · Receipt is authentic and unaltered.', 'emerald');
    } else {
      showAlert(banner, 'TAMPERED / HASH MISMATCH · Local WebCrypto SHA-256 does not match receipt fingerprint!', 'crimson');
    }
  }

  async function tamperOneByteAndVerify() {
    const input = $('receipt-json-input');
    const raw = input.value.trim();
    if (!raw) {
      showAlert($('receipt-verify-banner'), 'Load or paste a receipt bundle first before running Tamper 1 Byte Test.', 'amber');
      $('receipt-verify-output').classList.remove('hidden');
      return;
    }
    try {
      const bundle = JSON.parse(raw);
      if (bundle && bundle.payload && typeof bundle.payload.paid_amount_stroops === 'string') {
        const current = BigInt(bundle.payload.paid_amount_stroops);
        bundle.payload.paid_amount_stroops = (current + 1n).toString();
      } else if (bundle && bundle.payload) {
        bundle.payload.order_id = `${bundle.payload.order_id || 'ord'}X`;
      }
      input.value = JSON.stringify(bundle, null, 2);
      await verifyReceiptLocally();
    } catch {
      await verifyReceiptLocally();
    }
  }

  function openVerifierWithBundle(bundle) {
    $('receipt-json-input').value = JSON.stringify(bundle, null, 2);
    switchTab('zreport');
    verifyReceiptLocally();
  }

  // --- Wire Navigation & Controls ---
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab')));
  });

  ['orders-lane-live', 'orders-lane-sim', 'zreport-lane-live', 'zreport-lane-sim'].forEach((id) => {
    $(id).addEventListener('click', () => setLane($(id).getAttribute('data-lane')));
  });

  $('poll-now-btn').addEventListener('click', async () => {
    await apiFetch('/api/poll-now', { method: 'POST' });
    await loadStatus();
    await loadOrdersTab();
  });

  $('retry-poll-btn').addEventListener('click', async () => {
    await apiFetch('/api/poll-now', { method: 'POST' });
    await loadStatus();
  });

  $('refresh-orders-btn').addEventListener('click', () => loadOrdersTab());
  $('refresh-zreport-btn').addEventListener('click', () => loadZReport());
  $('verify-receipt-btn').addEventListener('click', () => verifyReceiptLocally());
  $('tamper-test-btn').addEventListener('click', () => tamperOneByteAndVerify());
  $('clear-receipt-btn').addEventListener('click', () => {
    $('receipt-json-input').value = '';
    $('receipt-verify-output').classList.add('hidden');
  });

  // Countdown tick for active pending order
  setInterval(() => {
    if (state.activeOrder && state.activeOrder.status === 'PENDING') {
      $('slip-status-text').textContent = `AWAITING PAYMENT AT COUNTER · ${formatCountdown(state.activeOrder.expiresAtMs)}`;
    }
  }, 1000);

  // Initial load
  $('zreport-date').value = new Date().toISOString().slice(0, 10);
  loadStatus().then(async () => {
    try {
      const res = await apiFetch(`/api/orders?lane=${state.lane}`);
      if (res.orders && res.orders.length > 0) {
        renderActiveSlip(res.orders[0]);
      }
    } catch {
      // ignore on cold boot
    }
  });
})();
