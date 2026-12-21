import type { Bit4, LogicVec, WaveformRadix } from './types';

function clampWidth(width: number): number {
  return Math.max(1, Math.min(256, Math.floor(width) || 1));
}

export function normalizeBits(raw: string, width: number, fill: Bit4 = '0'): string {
  const w = clampWidth(width);
  const clean = raw
    .toUpperCase()
    .replaceAll('_', '')
    .replace(/[^01XZ]/g, 'X');
  if (clean.length === w) return clean;
  if (clean.length > w) return clean.slice(clean.length - w);
  return fill.repeat(w - clean.length) + clean;
}

export function vecFromBits(bits: string, signed = false): LogicVec {
  const clean = bits
    .toUpperCase()
    .replaceAll('_', '')
    .replace(/[^01XZ]/g, 'X');
  const finalBits = clean.length > 0 ? clean : '0';
  return { width: finalBits.length, bits: finalBits, signed };
}

export function vecUnknown(width: number, signed = false): LogicVec {
  const w = clampWidth(width);
  return { width: w, bits: 'X'.repeat(w), signed };
}

export function vecHighZ(width: number, signed = false): LogicVec {
  const w = clampWidth(width);
  return { width: w, bits: 'Z'.repeat(w), signed };
}

export function vecZero(width: number, signed = false): LogicVec {
  const w = clampWidth(width);
  return { width: w, bits: '0'.repeat(w), signed };
}

export function vecFromBigInt(val: bigint, width: number, signed = false): LogicVec {
  const w = clampWidth(width);
  const mask = (1n << BigInt(w)) - 1n;
  const masked = val & mask;
  const bin = masked.toString(2).padStart(w, '0');
  return { width: w, bits: bin.slice(-w), signed };
}

export function vecFromInt(val: number | bigint, width: number, signed = false): LogicVec {
  const bi = typeof val === 'bigint' ? val : BigInt(Math.trunc(val));
  return vecFromBigInt(bi, width, signed);
}

export function hasUnknown(v: LogicVec): boolean {
  return v.bits.includes('X') || v.bits.includes('Z');
}

export function vecToBigInt(v: LogicVec): bigint | null {
  if (hasUnknown(v)) return null;
  let u = BigInt(`0b${v.bits}`);
  if (v.signed && v.bits[0] === '1') {
    u -= 1n << BigInt(v.width);
  }
  return u;
}

export function vecToInt(v: LogicVec): number | null {
  const bi = vecToBigInt(v);
  if (bi === null) return null;
  return Number(bi);
}

export function isTruthy(v: LogicVec): boolean {
  return v.bits.includes('1');
}

export function resizeVec(v: LogicVec, width: number, signedOverride?: boolean): LogicVec {
  const w = clampWidth(width);
  const signed = signedOverride ?? Boolean(v.signed);
  if (v.width === w) {
    return { width: w, bits: v.bits, signed };
  }
  if (v.width > w) {
    return { width: w, bits: v.bits.slice(v.width - w), signed };
  }
  const msb = v.bits[0] as Bit4;
  let fill: Bit4 = '0';
  if (msb === 'X' || msb === 'Z') {
    fill = msb;
  } else if (signed && msb === '1') {
    fill = '1';
  }
  return {
    width: w,
    bits: fill.repeat(w - v.width) + v.bits,
    signed,
  };
}

/**
 * Parse Verilog / SystemVerilog numeric literal:
 * - Unsized fill: '0, '1, 'x, 'z
 * - Sized/unsized based: 8'hA5, 4'b10xZ, 16'sd-5, 'hFF, 4'b10??
 * - Plain decimal integer: 42
 */
export function parseSvLiteral(raw: string): LogicVec {
  const s = raw.trim().replaceAll('_', '');
  if (!s) return vecZero(1);

  // Unsized fill literal: '0, '1, 'x, 'z
  if (/^'[01xzXZ?]$/.test(s)) {
    const ch = s[1].toUpperCase();
    const b: Bit4 = ch === '?' ? 'Z' : (ch as Bit4);
    // Represent as 32-bit fill; resizeVec extends '0'/'X'/'Z' cleanly and we tag fill via 32-bit
    return { width: 32, bits: b.repeat(32), signed: false };
  }

  const basedMatch = s.match(/^(\d+)?'([sS])?([bBoOdDhH])([0-9a-fA-FxXzZ?]+)$/);
  if (basedMatch) {
    const explicitWidth = basedMatch[1] ? Number.parseInt(basedMatch[1], 10) : 32;
    const isSigned = Boolean(basedMatch[2]);
    const base = basedMatch[3].toLowerCase();
    const digits = basedMatch[4].toUpperCase().replaceAll('?', 'Z');
    const w = clampWidth(explicitWidth);

    if (base === 'd') {
      if (digits === 'X') return vecUnknown(w, isSigned);
      if (digits === 'Z') return vecHighZ(w, isSigned);
      if (/[XZ]/.test(digits)) return vecUnknown(w, isSigned);
      const bi = BigInt(digits);
      return vecFromBigInt(bi, w, isSigned);
    }

    const bitsPerDigit = base === 'b' ? 1 : base === 'o' ? 3 : 4;
    let out = '';
    for (const ch of digits) {
      if (ch === 'X' || ch === 'Z') {
        out += ch.repeat(bitsPerDigit);
      } else {
        const radix = base === 'b' ? 2 : base === 'o' ? 8 : 16;
        const n = Number.parseInt(ch, radix);
        if (Number.isNaN(n)) {
          out += 'X'.repeat(bitsPerDigit);
        } else {
          out += n.toString(2).padStart(bitsPerDigit, '0');
        }
      }
    }
    const msb = (out[0] as Bit4) ?? '0';
    const fill: Bit4 = msb === 'X' || msb === 'Z' ? msb : '0';
    return { width: w, bits: normalizeBits(out, w, fill), signed: isSigned };
  }

  // Plain decimal integer
  if (/^[+-]?\d+$/.test(s)) {
    const bi = BigInt(s);
    return vecFromBigInt(bi, 32, true);
  }

  return vecUnknown(1);
}

export function sliceVec(v: LogicVec, hi: number, lo: number): LogicVec {
  const high = Math.max(hi, lo);
  const low = Math.min(hi, lo);
  const outWidth = high - low + 1;
  let out = '';
  for (let bitIdx = high; bitIdx >= low; bitIdx--) {
    if (bitIdx < 0 || bitIdx >= v.width) {
      out += 'X';
    } else {
      out += v.bits[v.width - 1 - bitIdx];
    }
  }
  return { width: outWidth, bits: out, signed: false };
}

export function setSliceVec(target: LogicVec, hi: number, lo: number, value: LogicVec): LogicVec {
  const high = Math.max(hi, lo);
  const low = Math.min(hi, lo);
  const sliceWidth = high - low + 1;
  const resized = resizeVec(value, sliceWidth, false);
  const chars = target.bits.split('');
  for (let i = 0; i < sliceWidth; i++) {
    const bitIdx = low + i;
    if (bitIdx >= 0 && bitIdx < target.width) {
      chars[target.width - 1 - bitIdx] = resized.bits[sliceWidth - 1 - i];
    }
  }
  return { width: target.width, bits: chars.join(''), signed: target.signed };
}

export function concatVec(vecs: LogicVec[]): LogicVec {
  if (vecs.length === 0) return vecZero(1);
  const bits = vecs.map((v) => v.bits).join('');
  return { width: bits.length, bits, signed: false };
}

export function replicateVec(count: number, v: LogicVec): LogicVec {
  const n = Math.max(1, Math.min(256, Math.floor(count)));
  const bits = v.bits.repeat(n);
  return { width: bits.length, bits, signed: false };
}

function bitNot(a: string): Bit4 {
  if (a === '0') return '1';
  if (a === '1') return '0';
  return 'X';
}

function bitAnd(a: string, b: string): Bit4 {
  if (a === '0' || b === '0') return '0';
  if (a === '1' && b === '1') return '1';
  return 'X';
}

function bitOr(a: string, b: string): Bit4 {
  if (a === '1' || b === '1') return '1';
  if (a === '0' && b === '0') return '0';
  return 'X';
}

function bitXor(a: string, b: string): Bit4 {
  if (a === 'X' || a === 'Z' || b === 'X' || b === 'Z') return 'X';
  return a === b ? '0' : '1';
}

export function vecUnaryOp(op: string, a: LogicVec): LogicVec {
  switch (op) {
    case '~': {
      let out = '';
      for (let i = 0; i < a.width; i++) out += bitNot(a.bits[i]);
      return { width: a.width, bits: out, signed: a.signed };
    }
    case '!': {
      if (a.bits.includes('1')) return vecFromInt(0, 1);
      if (hasUnknown(a)) return vecUnknown(1);
      return vecFromInt(1, 1);
    }
    case '&': {
      if (a.bits.includes('0')) return vecFromInt(0, 1);
      if (hasUnknown(a)) return vecUnknown(1);
      return vecFromInt(1, 1);
    }
    case '~&': {
      return vecUnaryOp('~', vecUnaryOp('&', a));
    }
    case '|': {
      if (a.bits.includes('1')) return vecFromInt(1, 1);
      if (hasUnknown(a)) return vecUnknown(1);
      return vecFromInt(0, 1);
    }
    case '~|': {
      return vecUnaryOp('~', vecUnaryOp('|', a));
    }
    case '^': {
      if (hasUnknown(a)) return vecUnknown(1);
      let parity = 0;
      for (let i = 0; i < a.width; i++) if (a.bits[i] === '1') parity ^= 1;
      return vecFromInt(parity, 1);
    }
    case '~^':
    case '^~': {
      return vecUnaryOp('~', vecUnaryOp('^', a));
    }
    case '+':
      return a;
    case '-': {
      const bi = vecToBigInt(a);
      if (bi === null) return vecUnknown(a.width, a.signed);
      return vecFromBigInt(-bi, a.width, a.signed);
    }
    default:
      return a;
  }
}

export function vecBinaryOp(op: string, a: LogicVec, b: LogicVec): LogicVec {
  // Logical ops produce 1-bit result
  if (op === '&&') {
    const la = a.bits.includes('1') ? '1' : hasUnknown(a) ? 'X' : '0';
    const lb = b.bits.includes('1') ? '1' : hasUnknown(b) ? 'X' : '0';
    return { width: 1, bits: bitAnd(la, lb), signed: false };
  }
  if (op === '||') {
    const la = a.bits.includes('1') ? '1' : hasUnknown(a) ? 'X' : '0';
    const lb = b.bits.includes('1') ? '1' : hasUnknown(b) ? 'X' : '0';
    return { width: 1, bits: bitOr(la, lb), signed: false };
  }

  // Shifts keep left operand width
  if (op === '<<' || op === '<<<' || op === '>>' || op === '>>>') {
    const sh = vecToInt(b);
    if (sh === null) return vecUnknown(a.width, a.signed);
    if (sh <= 0) return { width: a.width, bits: a.bits, signed: a.signed };
    if (sh >= a.width) {
      const fill: Bit4 = op === '>>>' && a.signed ? (a.bits[0] as Bit4) : '0';
      return { width: a.width, bits: fill.repeat(a.width), signed: a.signed };
    }
    if (op === '<<' || op === '<<<') {
      return {
        width: a.width,
        bits: a.bits.slice(sh) + '0'.repeat(sh),
        signed: a.signed,
      };
    }
    const fill: Bit4 = op === '>>>' && a.signed ? (a.bits[0] as Bit4) : '0';
    return {
      width: a.width,
      bits: fill.repeat(sh) + a.bits.slice(0, a.width - sh),
      signed: a.signed,
    };
  }

  const w = Math.max(a.width, b.width);
  const bothSigned = Boolean(a.signed && b.signed);
  const ra = resizeVec(a, w, bothSigned);
  const rb = resizeVec(b, w, bothSigned);

  // Case equality === and !==
  if (op === '===' || op === '!==') {
    const eq = ra.bits === rb.bits;
    return vecFromInt(op === '===' ? (eq ? 1 : 0) : eq ? 0 : 1, 1);
  }

  // Logical equality == and != (X/Z yields X unless definite mismatch on 0 vs 1)
  if (op === '==' || op === '!=') {
    let sawUnknown = false;
    for (let i = 0; i < w; i++) {
      const ca = ra.bits[i];
      const cb = rb.bits[i];
      if ((ca === '0' && cb === '1') || (ca === '1' && cb === '0')) {
        return vecFromInt(op === '==' ? 0 : 1, 1);
      }
      if (ca === 'X' || ca === 'Z' || cb === 'X' || cb === 'Z') {
        sawUnknown = true;
      }
    }
    if (sawUnknown) return vecUnknown(1);
    return vecFromInt(op === '==' ? 1 : 0, 1);
  }

  // Bitwise ops
  if (op === '&' || op === '|' || op === '^' || op === '~^' || op === '^~') {
    let out = '';
    for (let i = 0; i < w; i++) {
      const ca = ra.bits[i];
      const cb = rb.bits[i];
      if (op === '&') out += bitAnd(ca, cb);
      else if (op === '|') out += bitOr(ca, cb);
      else if (op === '^') out += bitXor(ca, cb);
      else out += bitNot(bitXor(ca, cb));
    }
    return { width: w, bits: out, signed: bothSigned };
  }

  // Relational & Arithmetic ops propagate X if either operand has X/Z
  const bia = vecToBigInt(ra);
  const bib = vecToBigInt(rb);
  if (bia === null || bib === null) {
    if (op === '<' || op === '<=' || op === '>' || op === '>=') return vecUnknown(1);
    return vecUnknown(w, bothSigned);
  }

  switch (op) {
    case '<':
      return vecFromInt(bia < bib ? 1 : 0, 1);
    case '<=':
      return vecFromInt(bia <= bib ? 1 : 0, 1);
    case '>':
      return vecFromInt(bia > bib ? 1 : 0, 1);
    case '>=':
      return vecFromInt(bia >= bib ? 1 : 0, 1);
    case '+':
      return vecFromBigInt(bia + bib, w, bothSigned);
    case '-':
      return vecFromBigInt(bia - bib, w, bothSigned);
    case '*': {
      const prodW = Math.min(256, a.width + b.width);
      return vecFromBigInt(bia * bib, prodW, bothSigned);
    }
    case '**':
      return bib < 0n ? vecZero(w, bothSigned) : vecFromBigInt(bia ** bib, w, bothSigned);
    case '/':
      return bib === 0n ? vecUnknown(w, bothSigned) : vecFromBigInt(bia / bib, w, bothSigned);
    case '%':
      return bib === 0n ? vecUnknown(w, bothSigned) : vecFromBigInt(bia % bib, w, bothSigned);
    default:
      return vecUnknown(w, bothSigned);
  }
}

export function vecCaseMatch(
  val: LogicVec,
  pat: LogicVec,
  mode: 'case' | 'casez' | 'casex',
): boolean {
  const w = Math.max(val.width, pat.width);
  const a = resizeVec(val, w, false).bits;
  const b = resizeVec(pat, w, false).bits;
  for (let i = 0; i < w; i++) {
    const ca = a[i];
    const cb = b[i];
    if (mode === 'casez' && (ca === 'Z' || cb === 'Z')) continue;
    if (mode === 'casex' && (ca === 'Z' || cb === 'Z' || ca === 'X' || cb === 'X')) continue;
    if (ca !== cb) return false;
  }
  return true;
}

export function formatVec(
  v: LogicVec,
  radix: WaveformRadix,
  fracBits = 0,
  maxDecPlaces = 6,
): string {
  const f = Math.max(0, Math.min(v.width, Math.round(fracBits)));

  if (f === 0) {
    if (radix === 'bin') return v.bits;
    if (radix === 'hex') {
      const padLen = Math.ceil(v.width / 4) * 4;
      const padded = v.bits.padStart(
        padLen,
        v.bits[0] === 'X' || v.bits[0] === 'Z' ? v.bits[0] : '0',
      );
      let out = '';
      for (let i = 0; i < padded.length; i += 4) {
        const nib = padded.slice(i, i + 4);
        if (nib.includes('X')) out += 'X';
        else if (nib.includes('Z')) out += 'Z';
        else out += Number.parseInt(nib, 2).toString(16).toUpperCase();
      }
      return out;
    }
    if (radix === 'dec') {
      if (hasUnknown(v)) return v.bits.includes('X') ? 'X' : 'Z';
      return BigInt(`0b${v.bits}`).toString(10);
    }
    // signed
    if (hasUnknown(v)) return v.bits.includes('X') ? 'X' : 'Z';
    const signedVec: LogicVec = { width: v.width, bits: v.bits, signed: true };
    return (vecToBigInt(signedVec) ?? 0n).toString(10);
  }

  // --- Fixed-point formatting (f > 0 fractional bits) ---
  const intLen = v.width - f;
  if (radix === 'bin') {
    const intPart = intLen > 0 ? v.bits.slice(0, intLen) : '0';
    const fracPart = v.bits.slice(intLen);
    return `${intPart}.${fracPart}`;
  }

  if (radix === 'hex') {
    const intBits = intLen > 0 ? v.bits.slice(0, intLen) : '';
    const intHex =
      intBits.length > 0
        ? formatVec({ width: intBits.length, bits: intBits, signed: false }, 'hex', 0)
        : v.bits.includes('X')
          ? 'X'
          : v.bits.includes('Z')
            ? 'Z'
            : '0';
    const fracBitsStr = v.bits.slice(intLen);
    const padFrac = fracBitsStr.padEnd(Math.ceil(f / 4) * 4, '0');
    let fracHex = '';
    for (let i = 0; i < padFrac.length; i += 4) {
      const nib = padFrac.slice(i, i + 4);
      if (nib.includes('X')) fracHex += 'X';
      else if (nib.includes('Z')) fracHex += 'Z';
      else fracHex += Number.parseInt(nib, 2).toString(16).toUpperCase();
    }
    return `${intHex}.${fracHex}`;
  }

  // Exact BigInt fixed-point decimal ('dec' / 'signed')
  if (hasUnknown(v)) return v.bits.includes('X') ? 'X' : 'Z';
  const u = BigInt(`0b${v.bits}`);
  let signedVal = u;
  if (radix === 'signed' && v.bits[0] === '1') {
    signedVal = u - (1n << BigInt(v.width));
  }
  const neg = signedVal < 0n;
  const absVal = neg ? -signedVal : signedVal;
  let intPart = absVal >> BigInt(f);
  const mask = (1n << BigInt(f)) - 1n;
  const rem = absVal & mask;
  const decPlaces = Math.min(f, Math.max(1, maxDecPlaces));
  const scale = 10n ** BigInt(decPlaces);
  const denom = 1n << BigInt(f);
  let rounded = (rem * scale + (denom >> 1n)) / denom;
  if (rounded >= scale) {
    intPart += 1n;
    rounded -= scale;
  }
  const fracStr = rounded.toString().padStart(decPlaces, '0').replace(/0+$/, '');
  const sign = neg && (intPart > 0n || fracStr !== '') ? '-' : '';
  return fracStr ? `${sign}${intPart.toString()}.${fracStr}` : `${sign}${intPart.toString()}`;
}

export function formatBitsWithEnum(
  bits: string,
  radix: WaveformRadix,
  enumLabels?: Record<string, string>,
  signed = false,
  fracBits = 0,
): string {
  if (enumLabels && enumLabels[bits]) {
    return enumLabels[bits];
  }
  if (bits.length === 1) return bits;
  return formatVec({ width: bits.length, bits, signed }, radix, fracBits);
}

/**
 * Group wide binary strings into 4-bit nibbles from LSB (e.g. `1_0110`) for readable wrapping.
 */
export function formatGroupedBinary(bits: string): string {
  if (bits.length <= 4) return bits;
  const rem = bits.length % 4;
  const groups: string[] = [];
  if (rem > 0) groups.push(bits.slice(0, rem));
  for (let i = rem; i < bits.length; i += 4) {
    groups.push(bits.slice(i, i + 4));
  }
  return groups.join('_');
}

/**
 * IEEE 1364 4-state multi-driver bus resolution:
 * - Z floats (ignored if any non-Z driver exists)
 * - 0 vs 1 contention -> X
 * - Any X driver -> X
 * - All Z -> Z
 */
export function resolveLogicVecs(
  drivers: LogicVec[],
  targetWidth?: number,
  signed = false,
): LogicVec {
  if (drivers.length === 0) return vecHighZ(targetWidth ?? 1, signed);
  const w = targetWidth ?? Math.max(...drivers.map((d) => d.width));
  const resized = drivers.map((d) => resizeVec(d, w, signed));
  let out = '';
  for (let i = 0; i < w; i++) {
    let acc: Bit4 = 'Z';
    for (const d of resized) {
      const b = d.bits[i] as Bit4;
      if (b === 'Z') continue;
      if (b === 'X') {
        acc = 'X';
        break;
      }
      if (acc === 'Z') {
        acc = b;
      } else if (acc !== b) {
        acc = 'X';
        break;
      }
    }
    out += acc;
  }
  return { width: w, bits: out, signed };
}
