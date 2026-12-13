const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const BASE32_MAP = new Map(BASE32_ALPHABET.split('').map((ch, idx) => [ch, idx]));

const VERSION_BYTE_ED25519_PUBLIC_KEY = 6 << 3; // 48 -> 'G'
const VERSION_BYTE_ED25519_SECRET_SEED = 18 << 3; // 144 -> 'S'

function crc16Xmodem(bytes) {
  let crc = 0x0000;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i] << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc;
}

function base32Decode(str) {
  const clean = str.toUpperCase();
  if (clean.length === 0 || clean.length % 8 !== 0) {
    return null;
  }
  const out = [];
  let bits = 0;
  let value = 0;
  for (let i = 0; i < clean.length; i += 1) {
    const idx = BASE32_MAP.get(clean[i]);
    if (idx === undefined) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >>> bits) & 0xff);
    }
  }
  if (bits > 0 && (value & ((1 << bits) - 1)) !== 0) {
    return null;
  }
  return Uint8Array.from(out);
}

function base32Encode(bytes) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (let i = 0; i < bytes.length; i += 1) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      output += BASE32_ALPHABET[(value >>> bits) & 31];
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function encodeEd25519PublicKey(raw32Bytes) {
  if (!(raw32Bytes instanceof Uint8Array) || raw32Bytes.length !== 32) {
    throw new Error('Ed25519 public key must be 32 bytes');
  }
  const payload = new Uint8Array(35);
  payload[0] = VERSION_BYTE_ED25519_PUBLIC_KEY;
  payload.set(raw32Bytes, 1);
  const crc = crc16Xmodem(payload.subarray(0, 33));
  payload[33] = crc & 0xff;
  payload[34] = (crc >>> 8) & 0xff;
  return base32Encode(payload);
}

export function isValidStrKey(str, expectedVersionByte) {
  if (typeof str !== 'string') return false;
  const trimmed = str.trim();
  if (trimmed.length !== 56) return false;
  const decoded = base32Decode(trimmed);
  if (!decoded || decoded.length !== 35) return false;
  if (decoded[0] !== expectedVersionByte) return false;
  const expectedCrc = crc16Xmodem(decoded.subarray(0, 33));
  const actualCrc = decoded[33] | (decoded[34] << 8);
  return expectedCrc === actualCrc;
}

const EMBEDDED_SECRET_SEED_REGEX = /(?:^|[^A-Z2-7])(S[A-Z2-7]{55})(?:[^A-Z2-7]|$)/i;
const NUMBERED_WORD_ITEM_REGEX = /(?:^|[\s,;]+)\d{1,2}[.):\-]\s*([a-z]{3,12})(?=$|[\s,;.)\]"'])/gi;

export function detectSecretInput(rawInput, { mode = 'strict' } = {}) {
  if (typeof rawInput !== 'string') return { blocked: false };
  const trimmed = rawInput.trim();
  if (!trimmed) return { blocked: false };

  // Detect Stellar/Pi secret seed (S... 56 chars) anywhere inside input, including quoted or numbered wrappers
  if (EMBEDDED_SECRET_SEED_REGEX.test(trimmed)) {
    return {
      blocked: true,
      code: 'SECRET_SEED_BLOCKED',
      message: 'Zero-Secret Guard: Secret seeds (S...) are strictly rejected. ClearTill only uses public G... receiving addresses.'
    };
  }

  const rawTokens = trimmed.split(/\s+/);
  for (const token of rawTokens) {
    const cleaned = token.replace(/^[^A-Z0-9]+|[^A-Z0-9]+$/gi, '').toUpperCase();
    if (/^S[A-Z2-7]{55}$/.test(cleaned) || isValidStrKey(cleaned, VERSION_BYTE_ED25519_SECRET_SEED)) {
      return {
        blocked: true,
        code: 'SECRET_SEED_BLOCKED',
        message: 'Zero-Secret Guard: Secret seeds (S...) are strictly rejected. ClearTill only uses public G... receiving addresses.'
      };
    }
  }

  // Mnemonic passphrase detection separated by field type:
  // - strict (address / txid / verification): >= 6 words or >= 6 numbered words
  // - text (itemNote / storeName): >= 12 words so normal multi-word notes are allowed
  const minWords = mode === 'text' ? 12 : 6;
  const numberedMatches = [...trimmed.matchAll(NUMBERED_WORD_ITEM_REGEX)];
  if (numberedMatches.length >= minWords) {
    return {
      blocked: true,
      code: 'MNEMONIC_BLOCKED',
      message: 'Zero-Secret Guard: Recovery passphrases are strictly rejected. Never enter a 12-word or 24-word passphrase.'
    };
  }

  const withoutListNumbers = trimmed.replace(/(?:^|[\s,;]+)\d{1,2}[.):\-]\s*/g, ' ').trim();
  const normalizedTokens = withoutListNumbers
    .split(/[\s,;]+/)
    .map((w) => w.replace(/^['"(\[]+|['")\],.!?;:]+$/g, ''))
    .filter(Boolean);

  if (normalizedTokens.length >= minWords) {
    const alphaWords = normalizedTokens.filter((w) => /^[a-z]{3,12}$/i.test(w));
    if (alphaWords.length >= minWords && alphaWords.length === normalizedTokens.length) {
      return {
        blocked: true,
        code: 'MNEMONIC_BLOCKED',
        message: 'Zero-Secret Guard: Recovery passphrases are strictly rejected. Never enter a 12-word or 24-word passphrase.'
      };
    }
  }

  return { blocked: false };
}

export function validatePublicAddress(rawInput) {
  if (typeof rawInput !== 'string') {
    return {
      ok: false,
      code: 'INVALID_ADDRESS',
      message: 'Merchant address must be a 56-character Pi public key starting with G.'
    };
  }

  const secretCheck = detectSecretInput(rawInput);
  if (secretCheck.blocked) {
    return {
      ok: false,
      code: secretCheck.code,
      message: secretCheck.message
    };
  }

  const trimmed = rawInput.trim().toUpperCase();
  if (!trimmed.startsWith('G') || trimmed.length !== 56) {
    return {
      ok: false,
      code: 'INVALID_ADDRESS_FORMAT',
      message: 'Merchant address must be a 56-character Pi public key starting with G.'
    };
  }

  if (!isValidStrKey(trimmed, VERSION_BYTE_ED25519_PUBLIC_KEY)) {
    return {
      ok: false,
      code: 'INVALID_STRKEY_CHECKSUM',
      message: 'Invalid Pi public address checksum. Verify all 56 characters.'
    };
  }

  return { ok: true, address: trimmed };
}

export function shortAddress(address) {
  if (!address || typeof address !== 'string') return 'Not configured';
  const clean = address.trim();
  if (clean.length <= 16) return clean;
  return `${clean.slice(0, 6)}...${clean.slice(-6)}`;
}

// Deterministic valid demo public address (non-secret, derived from fixed public bytes for preview UI)
export const DEMO_MERCHANT_ADDRESS = encodeEd25519PublicKey(
  Uint8Array.from([
    0x43, 0x6c, 0x65, 0x61, 0x72, 0x54, 0x69, 0x6c,
    0x6c, 0x50, 0x6f, 0x73, 0x50, 0x72, 0x65, 0x76,
    0x69, 0x65, 0x77, 0x41, 0x64, 0x64, 0x72, 0x65,
    0x73, 0x73, 0x32, 0x30, 0x32, 0x36, 0x76, 0x31
  ])
);
