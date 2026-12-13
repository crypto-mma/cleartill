import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildSep0007Uri, encodeQrMatrix, renderQrSvg } from '../src/qr.mjs';
import {
  buildReceiptBundle,
  canonicalJson,
  renderReceiptHtml,
  sha256Hex,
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
  MAX_ORDER_PI,
  formatMicroTag,
  formatStroopsToPi,
  parsePiToStroops,
  sumStroops
} from '../src/stroops.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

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

  // Reject floats, scientific notation, negatives, trailing dots, >7 decimals, and >max cap with statusCode 400
  assert.throws(() => parsePiToStroops(5.01), (err) => err.statusCode === 400);
  assert.throws(() => parsePiToStroops('-1.00'), (err) => err.statusCode === 400);
  assert.throws(() => parsePiToStroops('1e-5'), (err) => err.statusCode === 400);
  assert.throws(() => parsePiToStroops('0.12345678'), (err) => err.statusCode === 400);
  assert.throws(() => parsePiToStroops('NaN'), (err) => err.statusCode === 400);
  assert.throws(() => parsePiToStroops('5.'), (err) => err.statusCode === 400);
  assert.throws(() => parsePiToStroops(String(MAX_ORDER_PI + 1n)), (err) => err.statusCode === 400 && err.code === 'MAX_ORDER_AMOUNT');
  assert.throws(() => parsePiToStroops('9'.repeat(20)), (err) => err.statusCode === 400 && err.code === 'MAX_ORDER_AMOUNT');
  assert.equal(parsePiToStroops(String(MAX_ORDER_PI)), MAX_ORDER_PI * 10_000_000n);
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

  // Block S... secret seed (56 chars) including quoted, numbered, and embedded forms
  const fakeSeed = 'S' + 'A'.repeat(55);
  assert.equal(detectSecretInput(fakeSeed).blocked, true);
  assert.equal(detectSecretInput(fakeSeed).code, 'SECRET_SEED_BLOCKED');
  assert.equal(detectSecretInput(`"${fakeSeed}"`).code, 'SECRET_SEED_BLOCKED');
  assert.equal(detectSecretInput(`1. ${fakeSeed}`).code, 'SECRET_SEED_BLOCKED');
  assert.equal(detectSecretInput(`my key=(${fakeSeed})`, { mode: 'text' }).code, 'SECRET_SEED_BLOCKED');
  const seedValidate = validatePublicAddress(fakeSeed);
  assert.equal(seedValidate.ok, false);
  assert.equal(seedValidate.code, 'SECRET_SEED_BLOCKED');

  // Strict vs text mnemonic detection
  const sixWords = 'Custom logo design for client website';
  assert.equal(detectSecretInput(sixWords, { mode: 'text' }).blocked, false);
  assert.equal(detectSecretInput(sixWords, { mode: 'strict' }).code, 'MNEMONIC_BLOCKED');
  assert.equal(
    detectSecretInput('1. alpha 2. bravo 3. charlie 4. delta 5. echo 6. foxtrot', { mode: 'strict' }).code,
    'MNEMONIC_BLOCKED'
  );

  // Block 12/24-word mnemonic passphrase in BOTH strict and text modes
  const mnemonic = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
  assert.equal(detectSecretInput(mnemonic, { mode: 'strict' }).blocked, true);
  assert.equal(detectSecretInput(mnemonic, { mode: 'strict' }).code, 'MNEMONIC_BLOCKED');
  assert.equal(detectSecretInput(mnemonic, { mode: 'text' }).code, 'MNEMONIC_BLOCKED');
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

  // P0-4 XSS defense: untrusted explorer_url is ignored; invalid tx_hash omits <a> tag completely
  const xssWithValidHash = structuredClone(bundle);
  xssWithValidHash.payload.payments[0].explorer_url = 'javascript:alert(1)';
  xssWithValidHash.receipt_sha256 = sha256Hex(canonicalJson(xssWithValidHash.payload));
  const xssHtml1 = renderReceiptHtml(xssWithValidHash);
  assert.equal(/href\s*=\s*"javascript:/i.test(xssHtml1), false);
  assert.ok(xssHtml1.includes(`href="https://blockexplorer.minepi.com/mainnet/transactions/${'a'.repeat(64)}"`));

  const xssWithBadHash = structuredClone(bundle);
  xssWithBadHash.payload.payments[0].tx_hash = 'javascript:alert(1)';
  xssWithBadHash.payload.payments[0].explorer_url = 'javascript:alert(1)';
  xssWithBadHash.receipt_sha256 = sha256Hex(canonicalJson(xssWithBadHash.payload));
  const xssHtml2 = renderReceiptHtml(xssWithBadHash);
  assert.equal(/<a\s+href=/i.test(xssHtml2), false);
  assert.equal(/href\s*=\s*"javascript:/i.test(xssHtml2), false);
});

test('solohost: all numeric default entries in config_options.yml are quoted strings (P0-1)', () => {
  const cfgPath = path.join(ROOT_DIR, 'solohost', 'config_options.yml');
  const lines = fs.readFileSync(cfgPath, 'utf8').split(/\r?\n/);
  const defaultLines = lines
    .map((line, i) => ({ line, num: i + 1, match: line.match(/^\s*default\s*:\s*(.+?)\s*$/) }))
    .filter((entry) => entry.match);

  assert.ok(defaultLines.length >= 5, 'Expected all 5 SoloHost config fields to have default entries');
  for (const entry of defaultLines) {
    const val = entry.match[1];
    assert.equal(
      /^-?\d+(?:\.\d+)?$/.test(val),
      false,
      `Line ${entry.num} has bare numeric default (${val}); SoloHost requires quoted string defaults`
    );
    assert.ok(
      (val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")),
      `Line ${entry.num} default (${val}) must be quoted`
    );
  }
});
