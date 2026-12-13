import assert from 'node:assert/strict';
import test from 'node:test';

import { buildSep0007Uri, encodeQrMatrix, renderQrSvg } from '../src/qr.mjs';
import {
  buildReceiptBundle,
  canonicalJson,
  renderReceiptHtml,
  verifyReceiptBundle
} from '../src/receipt.mjs';
import {
  DEMO_MERCHANT_ADDRESS,
  detectSecretInput,
  encodeEd25519PublicKey,
  shortAddress,
  validatePublicAddress
} from '../src/strkey.mjs';
import {
  formatMicroTag,
  formatStroopsToPi,
  parsePiToStroops,
  sumStroops
} from '../src/stroops.mjs';

test('stroops: exact integer parsing and formatting with zero floating-point drift', () => {
  assert.equal(parsePiToStroops('0.01'), 100_000n);
  assert.equal(parsePiToStroops('1'), 10_000_000n);
  assert.equal(parsePiToStroops('5.0017'), 50_017_000n);
  assert.equal(parsePiToStroops('0.0003140'), 3_140n);
  assert.equal(parsePiToStroops('123456.7890123'), 1_234_567_890_123n);

  assert.equal(formatStroopsToPi(50_017_000n), '5.0017');
  assert.equal(formatStroopsToPi(10_000_000n), '1.00');
  assert.equal(formatStroopsToPi(3_140n, { minDecimals: 7 }), '0.0003140');
  assert.equal(formatMicroTag(17_000n), '+0.0017');
  assert.equal(sumStroops(['1000000', 2_000_000, 3_000_000n]), 6_000_000n);

  // Reject floats, scientific notation, negatives, and >7 decimals
  assert.throws(() => parsePiToStroops(5.01));
  assert.throws(() => parsePiToStroops('-1.00'));
  assert.throws(() => parsePiToStroops('1e-5'));
  assert.throws(() => parsePiToStroops('0.12345678'));
  assert.throws(() => parsePiToStroops('NaN'));
});

test('strkey & Zero-Secret Guard: validates G... public keys and blocks S... seeds & passphrases', () => {
  const valid = validatePublicAddress(DEMO_MERCHANT_ADDRESS);
  assert.equal(valid.ok, true);
  assert.equal(valid.address.length, 56);
  assert.equal(valid.address.startsWith('G'), true);
  assert.equal(shortAddress(valid.address).includes('...'), true);

  // Tamper checksum byte
  const badChar = DEMO_MERCHANT_ADDRESS.endsWith('A') ? 'B' : 'A';
  const badChecksum = DEMO_MERCHANT_ADDRESS.slice(0, -1) + badChar;
  const badRes = validatePublicAddress(badChecksum);
  assert.equal(badRes.ok, false);
  assert.equal(badRes.code, 'INVALID_STRKEY_CHECKSUM');

  // Block S... secret seed (56 chars)
  const fakeSeed = 'S' + 'A'.repeat(55);
  assert.equal(detectSecretInput(fakeSeed).blocked, true);
  assert.equal(detectSecretInput(fakeSeed).code, 'SECRET_SEED_BLOCKED');
  const seedValidate = validatePublicAddress(fakeSeed);
  assert.equal(seedValidate.ok, false);
  assert.equal(seedValidate.code, 'SECRET_SEED_BLOCKED');

  // Block 12/24-word mnemonic passphrase
  const mnemonic = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
  assert.equal(detectSecretInput(mnemonic).blocked, true);
  assert.equal(detectSecretInput(mnemonic).code, 'MNEMONIC_BLOCKED');
  assert.equal(validatePublicAddress(mnemonic).code, 'MNEMONIC_BLOCKED');

  // Custom generated Ed25519 key roundtrip
  const customG = encodeEd25519PublicKey(new Uint8Array(32).fill(7));
  assert.equal(validatePublicAddress(customG).ok, true);
});

test('qr: pure built-in ISO QR encoder generates valid matrices and crisp SVG for G... and SEP-0007', () => {
  const gMatrix = encodeQrMatrix(DEMO_MERCHANT_ADDRESS);
  assert.equal(gMatrix.version, 4); // 56 bytes fits Version 4-M (64 data bytes)
  assert.equal(gMatrix.size, 33);
  // Check top-left, top-right, bottom-left 7x7 finder corners
  assert.equal(gMatrix.modules[0][0], true);
  assert.equal(gMatrix.modules[0][6], true);
  assert.equal(gMatrix.modules[3][3], true);
  assert.equal(gMatrix.modules[1][1], false);
  assert.equal(gMatrix.modules[0][gMatrix.size - 1], true);
  assert.equal(gMatrix.modules[gMatrix.size - 1][0], true);
  // Check dark module at (size - 8, 8)
  assert.equal(gMatrix.modules[gMatrix.size - 8][8], true);

  const gSvg = renderQrSvg(DEMO_MERCHANT_ADDRESS);
  assert.ok(gSvg.startsWith('<svg '));
  assert.ok(gSvg.includes('viewBox="0 0 41 41"'));
  assert.ok(gSvg.includes('<path d="'));

  const sepUri = buildSep0007Uri({
    destination: DEMO_MERCHANT_ADDRESS,
    amountPi: '5.0017',
    memo: 'CT-4821'
  });
  assert.ok(sepUri.startsWith('web+stellar:pay?'));
  assert.ok(sepUri.includes('memo_type=MEMO_TEXT'));
  const sepMatrix = encodeQrMatrix(sepUri);
  assert.ok(sepMatrix.version >= 7 && sepMatrix.version <= 10);
  const sepSvg = renderQrSvg(sepUri);
  assert.ok(sepSvg.startsWith('<svg ') && sepSvg.includes('</svg>'));
});

test('receipt: canonical SHA-256 verification detects 1-byte tamper and renders self-contained HTML', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}');

  const bundle = buildReceiptBundle({
    lane: 'live',
    order: {
      id: 'ord_1',
      order_memo: 'CT-4821',
      item_note: 'Espresso',
      expected_amount_stroops: '50017000',
      paid_amount_stroops: '50017000',
      status: 'PAID',
      merchant_address: DEMO_MERCHANT_ADDRESS,
      store_name: 'Roastery #1'
    },
    payments: [
      {
        tx_hash: 'a'.repeat(64),
        op_id: '12345',
        amount_stroops: '50017000',
        memo: 'CT-4821',
        created_at_utc: '2026-12-13T01:00:00Z'
      }
    ],
    storeName: 'Roastery #1',
    merchantAddress: DEMO_MERCHANT_ADDRESS,
    issuedAtUtc: '2026-12-13T01:00:05Z'
  });

  const validCheck = verifyReceiptBundle(bundle);
  assert.equal(validCheck.valid, true);
  assert.equal(validCheck.expectedHash, validCheck.computedHash);

  // Tamper 1 byte
  const tampered = structuredClone(bundle);
  tampered.payload.paid_amount_stroops = '50017001';
  const badCheck = verifyReceiptBundle(tampered);
  assert.equal(badCheck.valid, false);
  assert.notEqual(badCheck.expectedHash, badCheck.computedHash);

  // HTML receipt has zero external CDN links and zero em dashes
  const html = renderReceiptHtml(bundle);
  assert.ok(html.includes(bundle.receipt_sha256));
  assert.ok(html.includes('https://blockexplorer.minepi.com/mainnet/transactions/'));
  assert.equal(html.includes('\u2014'), false);
  assert.equal(/<link\b[^>]+https?:\/\//i.test(html), false);
  assert.equal(/<script\b[^>]+src=/i.test(html), false);
});
