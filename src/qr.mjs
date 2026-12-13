// Pure ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level M, Versions 1..10)
// Zero external dependencies; outputs crisp monochrome SVG markup.

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(function initGaloisField() {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) {
      x ^= 0x11d;
    }
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEcc(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    for (let j = 0; j < ecCount - 1; j += 1) {
      rem[j] = rem[j + 1];
    }
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

// Versions 1..10, ECC Level M
// blocks: array of [blockCount, dataCodewordsPerBlock]
const VERSION_SPECS_M = [
  null,
  { version: 1, totalCodewords: 26, dataCodewords: 16, ecPerBlock: 10, blocks: [[1, 16]], align: [] },
  { version: 2, totalCodewords: 44, dataCodewords: 28, ecPerBlock: 16, blocks: [[1, 28]], align: [6, 18] },
  { version: 3, totalCodewords: 70, dataCodewords: 44, ecPerBlock: 26, blocks: [[1, 44]], align: [6, 22] },
  { version: 4, totalCodewords: 100, dataCodewords: 64, ecPerBlock: 18, blocks: [[2, 32]], align: [6, 26] },
  { version: 5, totalCodewords: 134, dataCodewords: 86, ecPerBlock: 24, blocks: [[2, 43]], align: [6, 30] },
  { version: 6, totalCodewords: 172, dataCodewords: 108, ecPerBlock: 16, blocks: [[4, 27]], align: [6, 34] },
  { version: 7, totalCodewords: 196, dataCodewords: 124, ecPerBlock: 18, blocks: [[4, 31]], align: [6, 22, 38] },
  { version: 8, totalCodewords: 242, dataCodewords: 154, ecPerBlock: 22, blocks: [[2, 38], [2, 39]], align: [6, 24, 42] },
  { version: 9, totalCodewords: 292, dataCodewords: 182, ecPerBlock: 22, blocks: [[3, 36], [2, 37]], align: [6, 26, 46] },
  { version: 10, totalCodewords: 346, dataCodewords: 216, ecPerBlock: 26, blocks: [[4, 43], [1, 44]], align: [6, 28, 50] }
];

function selectVersionSpec(byteLength) {
  for (let v = 1; v < VERSION_SPECS_M.length; v += 1) {
    const spec = VERSION_SPECS_M[v];
    const countBits = v <= 9 ? 8 : 16;
    const totalBitsNeeded = 4 + countBits + byteLength * 8;
    if (totalBitsNeeded <= spec.dataCodewords * 8) {
      return spec;
    }
  }
  throw new Error(`QR payload too long (${byteLength} bytes; max 213 bytes supported)`);
}

function buildDataCodewords(bytes, spec) {
  const bits = [];
  const pushBits = (value, length) => {
    for (let i = length - 1; i >= 0; i -= 1) {
      bits.push((value >>> i) & 1);
    }
  };

  // Mode indicator: Byte mode = 0100
  pushBits(0b0100, 4);
  // Character count indicator
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16);
  // Byte payload
  for (let i = 0; i < bytes.length; i += 1) {
    pushBits(bytes[i], 8);
  }
  // Terminator (up to 4 zero bits)
  const capacityBits = spec.dataCodewords * 8;
  const termLen = Math.min(4, capacityBits - bits.length);
  pushBits(0, termLen);
  // Pad to byte boundary
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }
  const codewords = new Uint8Array(spec.dataCodewords);
  const byteCount = bits.length / 8;
  for (let i = 0; i < byteCount; i += 1) {
    let val = 0;
    for (let b = 0; b < 8; b += 1) {
      val = (val << 1) | bits[i * 8 + b];
    }
    codewords[i] = val;
  }
  const padBytes = [0xec, 0x11];
  for (let i = byteCount; i < spec.dataCodewords; i += 1) {
    codewords[i] = padBytes[(i - byteCount) % 2];
  }
  return codewords;
}

function interleaveCodewords(dataCodewords, spec) {
  const dataBlocks = [];
  const eccBlocks = [];
  let offset = 0;
  for (const [count, len] of spec.blocks) {
    for (let i = 0; i < count; i += 1) {
      const slice = dataCodewords.subarray(offset, offset + len);
      offset += len;
      dataBlocks.push(slice);
      eccBlocks.push(rsComputeEcc(slice, spec.ecPerBlock));
    }
  }

  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  const out = [];
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const block of dataBlocks) {
      if (i < block.length) out.push(block[i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const block of eccBlocks) {
      out.push(block[i]);
    }
  }
  return Uint8Array.from(out);
}

function computeFormatBits(maskPattern) {
  // ECC Level M = 00
  const data = (0b00 << 3) | (maskPattern & 0x7);
  let rem = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= 0x537 << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version) {
  let rem = version << 12;
  for (let i = 17; i >= 12; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= 0x1f25 << (i - 12);
    }
  }
  return (version << 12) | rem;
}

function createEmptyGrid(size) {
  return Array.from({ length: size }, () => new Uint8Array(size));
}

function placeFunctionPatterns(spec) {
  const size = 17 + spec.version * 4;
  const modules = createEmptyGrid(size);
  const isFunc = createEmptyGrid(size);

  const setFunc = (r, c, dark) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      modules[r][c] = dark ? 1 : 0;
      isFunc[r][c] = 1;
    }
  };

  // Finder patterns + separators
  const placeFinder = (top, left) => {
    for (let dy = -1; dy <= 7; dy += 1) {
      for (let dx = -1; dx <= 7; dx += 1) {
        const r = top + dy;
        const c = left + dx;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const dist = Math.max(Math.abs(dy - 3), Math.abs(dx - 3));
        const dark = dist !== 2 && dist !== 4;
        setFunc(r, c, dark);
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    const dark = i % 2 === 0;
    setFunc(6, i, dark);
    setFunc(i, 6, dark);
  }

  // Alignment patterns
  const centers = spec.align;
  for (let i = 0; i < centers.length; i += 1) {
    for (let j = 0; j < centers.length; j += 1) {
      if ((i === 0 && j === 0) || (i === 0 && j === centers.length - 1) || (i === centers.length - 1 && j === 0)) {
        continue;
      }
      const cr = centers[i];
      const cc = centers[j];
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const dist = Math.max(Math.abs(dy), Math.abs(dx));
          setFunc(cr + dy, cc + dx, dist !== 1);
        }
      }
    }
  }

  // Reserve format info areas + dark module
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i += 1) {
    setFunc(8, size - 1 - i, false);
  }
  for (let i = 0; i < 7; i += 1) {
    setFunc(size - 1 - i, 8, false);
  }
  setFunc(size - 8, 8, true); // Dark module

  // Version info (versions >= 7)
  if (spec.version >= 7) {
    const vBits = computeVersionBits(spec.version);
    for (let i = 0; i < 18; i += 1) {
      const bit = ((vBits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  return { size, modules, isFunc };
}

function writeFormatInfo(modules, size, maskPattern) {
  const bits = computeFormatBits(maskPattern);
  // Top-left vertical + horizontal
  for (let i = 0; i <= 5; i += 1) {
    modules[i][8] = (bits >>> i) & 1;
  }
  modules[7][8] = (bits >>> 6) & 1;
  modules[8][8] = (bits >>> 7) & 1;
  modules[8][7] = (bits >>> 8) & 1;
  for (let i = 9; i < 15; i += 1) {
    modules[8][14 - i] = (bits >>> i) & 1;
  }
  // Bottom-left vertical + top-right horizontal
  for (let i = 0; i < 8; i += 1) {
    modules[8][size - 1 - i] = (bits >>> i) & 1;
  }
  for (let i = 8; i < 15; i += 1) {
    modules[size - 15 + i][8] = (bits >>> i) & 1;
  }
}

function placeDataBits(modules, isFunc, size, codewords) {
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // Skip timing column
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let colOffset = 0; colOffset < 2; colOffset += 1) {
        const c = right - colOffset;
        if (isFunc[r][c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
        }
        modules[r][c] = bit;
        bitIdx += 1;
      }
    }
    upward = !upward;
  }
}

function maskCondition(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function scorePenalty(modules, size) {
  let penalty = 0;

  // N1: adjacent modules in row/col of same color
  for (let r = 0; r < size; r += 1) {
    let runColor = modules[r][0];
    let runLen = 1;
    for (let c = 1; c < size; c += 1) {
      if (modules[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c += 1) {
    let runColor = modules[0][c];
    let runLen = 1;
    for (let r = 1; r < size; r += 1) {
      if (modules[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // N2: 2x2 blocks
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // N4: dark module balance
  let darkCount = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (modules[r][c]) darkCount += 1;
    }
  }
  const percent = (darkCount * 100) / (size * size);
  const k = Math.floor(Math.abs(percent - 50) / 5);
  penalty += k * 10;

  return penalty;
}

export function encodeQrMatrix(text) {
  if (typeof text !== 'string' || text.length === 0) {
    throw new Error('QR payload text must be a non-empty string');
  }
  const bytes = new TextEncoder().encode(text);
  const spec = selectVersionSpec(bytes.length);
  const dataCodewords = buildDataCodewords(bytes, spec);
  const finalCodewords = interleaveCodewords(dataCodewords, spec);

  const { size, modules: baseModules, isFunc } = placeFunctionPatterns(spec);
  placeDataBits(baseModules, isFunc, size, finalCodewords);

  let bestMask = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestGrid = null;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = baseModules.map((row) => Uint8Array.from(row));
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (!isFunc[r][c] && maskCondition(mask, r, c)) {
          candidate[r][c] ^= 1;
        }
      }
    }
    writeFormatInfo(candidate, size, mask);
    const score = scorePenalty(candidate, size);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestGrid = candidate;
    }
  }

  return {
    version: spec.version,
    mask: bestMask,
    size,
    modules: bestGrid.map((row) => Array.from(row, (v) => v === 1))
  };
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function renderQrSvg(text, {
  pixelSize = 180,
  margin = 4,
  fg = '#0F172A',
  bg = '#FFFFFF',
  label = 'Pi Wallet QR Code'
} = {}) {
  const { size, modules } = encodeQrMatrix(text);
  const viewBoxSize = size + margin * 2;
  const pathParts = [];
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (modules[r][c]) {
        pathParts.push(`M${c + margin},${r + margin}h1v1h-1z`);
      }
    }
  }
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewBoxSize} ${viewBoxSize}" width="${pixelSize}" height="${pixelSize}" role="img" aria-label="${escapeXml(label)}" shape-rendering="crispEdges">`,
    `<rect width="${viewBoxSize}" height="${viewBoxSize}" fill="${escapeXml(bg)}"/>`,
    `<path d="${pathParts.join('')}" fill="${escapeXml(fg)}"/>`,
    '</svg>'
  ].join('');
}

export function buildSep0007Uri({ destination, amountPi, memo }) {
  const params = new URLSearchParams();
  params.set('destination', destination);
  params.set('amount', amountPi);
  if (memo) {
    params.set('memo', memo);
    params.set('memo_type', 'MEMO_TEXT');
  }
  return `web+stellar:pay?${params.toString()}`;
}
