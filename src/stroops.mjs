export const STROOPS_PER_PI = 10_000_000n;
export const MIN_ORDER_STROOPS = 100_000n; // 0.01 Pi
export const MAX_ORDER_PI = 100_000_000_000n; // 100 billion Pi total supply cap (12 digits)
export const MAX_ORDER_STROOPS = MAX_ORDER_PI * STROOPS_PER_PI;
export const DUST_MAX_STROOPS = 10_000n; // 0.001 Pi
export const MICRO_TAG_STEP_STROOPS = 1_000n; // 0.0001 Pi
export const MICRO_TAG_MIN_SLOTS = 1;
export const MICRO_TAG_MAX_SLOTS = 99;

const STRICT_PI_REGEX = /^\d+(?:\.\d{1,7})?$/;

function createAmountError(message, code = 'INVALID_AMOUNT') {
  const err = new Error(message);
  err.statusCode = 400;
  err.code = code;
  return err;
}

export function parsePiToStroops(input) {
  if (typeof input === 'bigint') {
    if (input < 0n) {
      throw createAmountError('Amount must be non-negative');
    }
    if (input > MAX_ORDER_STROOPS) {
      throw createAmountError('Pi amount exceeds maximum allowed value (100,000,000,000 Pi).', 'MAX_ORDER_AMOUNT');
    }
    return input;
  }
  if (typeof input !== 'string') {
    throw createAmountError('Pi amount must be provided as a decimal string');
  }
  const trimmed = input.trim();
  if (!STRICT_PI_REGEX.test(trimmed)) {
    throw createAmountError(`Invalid Pi amount format: "${trimmed}" (expected non-negative decimal with up to 7 decimal places)`);
  }
  const [wholePart, fracPart = ''] = trimmed.split('.');
  if (wholePart.length > 12) {
    throw createAmountError('Pi amount exceeds maximum allowed value (100,000,000,000 Pi).', 'MAX_ORDER_AMOUNT');
  }
  const paddedFrac = fracPart.padEnd(7, '0');
  const stroops = BigInt(wholePart) * STROOPS_PER_PI + BigInt(paddedFrac);
  if (stroops > MAX_ORDER_STROOPS) {
    throw createAmountError('Pi amount exceeds maximum allowed value (100,000,000,000 Pi).', 'MAX_ORDER_AMOUNT');
  }
  return stroops;
}

export function toStroopsBigInt(value) {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  if (typeof value === 'number' && Number.isSafeInteger(value)) {
    return BigInt(value);
  }
  throw new Error(`Invalid stroops integer value: ${String(value)}`);
}

export function formatStroopsToPi(stroopsInput, { minDecimals = 2, trimTrailing = true } = {}) {
  const value = toStroopsBigInt(stroopsInput);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / STROOPS_PER_PI;
  const fracRaw = (abs % STROOPS_PER_PI).toString().padStart(7, '0');

  let frac = fracRaw;
  if (trimTrailing) {
    frac = fracRaw.replace(/0+$/, '');
    if (frac.length < minDecimals) {
      frac = frac.padEnd(minDecimals, '0');
    }
  } else if (minDecimals > 0 && frac.length < minDecimals) {
    frac = frac.padEnd(minDecimals, '0');
  }

  const sign = negative ? '-' : '';
  return frac.length > 0 ? `${sign}${whole.toString()}.${frac}` : `${sign}${whole.toString()}`;
}

export function formatMicroTag(tagStroopsInput) {
  const tag = toStroopsBigInt(tagStroopsInput);
  return `+${formatStroopsToPi(tag, { minDecimals: 4, trimTrailing: true })}`;
}

export function sumStroops(list) {
  let total = 0n;
  for (const item of list) {
    total += toStroopsBigInt(item);
  }
  return total;
}
