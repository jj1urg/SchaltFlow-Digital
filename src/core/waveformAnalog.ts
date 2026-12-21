import { formatBitsWithEnum } from './logic4';
import type { SignalChange, SignalRadixSetting, WaveformRadix } from './types';

export type WaveformDisplayMode = 'bus' | 'analog-step' | 'analog-linear';

export interface AnalogRange {
  valid: boolean;
  min: number;
  max: number;
  hasZeroLine: boolean;
}

export interface AnalogRun {
  strokePath: string;
  areaPath: string;
}

export interface AnalogInvalidSpan {
  x0: number;
  x1: number;
  kind: 'X' | 'Z';
}

export interface AnalogTraceGeometry {
  range: AnalogRange;
  yHi: number;
  yLo: number;
  zeroY: number | null;
  baselineY: number;
  valueToY: (value: number) => number;
  runs: AnalogRun[];
  invalidSpans: AnalogInvalidSpan[];
}

export type DecimatedDigitalItem =
  | {
      kind: 'seg';
      t0: number;
      t1: number;
      x0: number;
      x1: number;
      v: string;
      prevV: string | null;
    }
  | {
      kind: 'dense';
      x0: number;
      x1: number;
      hasX: boolean;
      hasZ: boolean;
    };

export function cycleWaveformDisplayMode(mode: WaveformDisplayMode): WaveformDisplayMode {
  if (mode === 'bus') return 'analog-step';
  if (mode === 'analog-step') return 'analog-linear';
  return 'bus';
}

export function computeWaveformViewport(params: {
  containerWidth: number;
  containerHeight: number;
  timeZoom: number;
  scrollLeft: number;
}): { plotWidth: number; viewMinX: number; viewMaxX: number; minHeight: number } {
  const safeW = Math.max(240, Math.floor(params.containerWidth));
  const safeH = Math.max(100, Math.floor(params.containerHeight));
  const zoom = Math.max(1, params.timeZoom);
  const plotWidth = Math.max(safeW, Math.round(safeW * zoom));
  if (zoom <= 1.001) {
    return { plotWidth, viewMinX: 0, viewMaxX: plotWidth, minHeight: safeH };
  }
  const pad = Math.max(160, Math.round(safeW * 0.25));
  const viewMinX = Math.max(0, params.scrollLeft - pad);
  const viewMaxX = Math.min(plotWidth, params.scrollLeft + safeW + pad);
  return { plotWidth, viewMinX, viewMaxX, minHeight: safeH };
}

/**
 * Decode a 4-state MSB-first bit string into a JS number for analog plotting.
 * Returns null if the vector is empty or contains unknown ('X') / high-Z ('Z') bits.
 * Supports arbitrary bit widths (>32-bit) via BigInt two's-complement conversion.
 */
export function parseAnalogBits(bits: string, signed: boolean): number | null {
  if (!bits) return null;
  const upper = bits.toUpperCase();
  if (/[^01]/.test(upper)) return null;
  let val = BigInt(`0b${upper}`);
  if (signed && upper[0] === '1') {
    val -= 1n << BigInt(upper.length);
  }
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

export function computeAnalogRange(values: readonly (number | null)[]): AnalogRange {
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    if (v === null || !Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return { valid: false, min: 0, max: 1, hasZeroLine: false };
  }
  if (min === max) {
    const pad = min === 0 ? 1 : Math.max(1, Math.abs(min) * 0.25);
    min -= pad;
    max += pad;
  }
  return {
    valid: true,
    min,
    max,
    hasZeroLine: min < 0 && max > 0,
  };
}

export function formatAnalogBound(value: number, fracBits = 0): string {
  if (!Number.isFinite(value)) return '—';
  const f = Math.max(0, Math.min(32, Math.round(fracBits)));
  const scaled = f > 0 ? value / 2 ** f : value;
  const abs = Math.abs(scaled);
  if (abs >= 1e9) return `${(scaled / 1e9).toFixed(1)}G`;
  if (abs >= 1e6) return `${(scaled / 1e6).toFixed(1)}M`;
  if (abs >= 1e4) return `${(scaled / 1e3).toFixed(1)}k`;
  if (Number.isInteger(scaled)) return String(scaled);
  if (f > 0) {
    return Number(scaled.toFixed(Math.min(4, Math.max(2, Math.ceil(f * 0.30103))))).toString();
  }
  return scaled.toFixed(1);
}

function fmtCoord(n: number): string {
  return Number(n.toFixed(2)).toString();
}

export function buildAnalogTrace(params: {
  changes: readonly SignalChange[];
  endTime: number;
  signed: boolean;
  mode: 'analog-step' | 'analog-linear';
  timeToX: (t: number) => number;
  topY: number;
  rowHeight: number;
  plotWidth?: number;
  viewMinX?: number;
  viewMaxX?: number;
}): AnalogTraceGeometry {
  const {
    changes,
    endTime,
    signed,
    mode,
    timeToX,
    topY,
    rowHeight,
    plotWidth,
    viewMinX,
    viewMaxX,
  } = params;
  const padY = 7;
  const yHi = topY + padY;
  const yLo = topY + rowHeight - padY;
  const plotH = Math.max(4, yLo - yHi);

  const decoded = changes.map((seg) => ({
    t: seg.t,
    bits: seg.v,
    val: parseAnalogBits(seg.v, signed),
  }));
  const range = computeAnalogRange(decoded.map((d) => d.val));

  const span = Math.max(1e-12, range.max - range.min);
  const valueToY = (value: number): number => {
    const ratio = (value - range.min) / span;
    const clamped = Math.max(0, Math.min(1, ratio));
    return yLo - clamped * plotH;
  };

  const zeroY = range.valid && range.hasZeroLine ? valueToY(0) : null;
  const baselineY = zeroY ?? yLo;

  const runs: AnalogRun[] = [];
  const invalidSpans: AnalogInvalidSpan[] = [];

  if (!range.valid) {
    for (let i = 0; i < decoded.length; i++) {
      const seg = decoded[i];
      const t1 = i + 1 < decoded.length ? decoded[i + 1].t : endTime;
      const x0 = timeToX(seg.t);
      const x1 = Math.max(x0 + 1, timeToX(t1));
      if (viewMaxX !== undefined && x0 > viewMaxX) break;
      if (viewMinX !== undefined && x1 < viewMinX) continue;
      const kind: 'X' | 'Z' = seg.bits.toUpperCase().includes('X') ? 'X' : 'Z';
      invalidSpans.push({ x0, x1, kind });
    }
    return { range, yHi, yLo, zeroY, baselineY, valueToY, runs, invalidSpans };
  }

  type ValidSeg = { x0: number; x1: number; y: number };
  let currentRun: ValidSeg[] = [];

  const maxVisibleWidth =
    viewMinX !== undefined && viewMaxX !== undefined
      ? Math.max(200, viewMaxX - viewMinX)
      : (plotWidth ?? 1200);
  const shouldDecimate = decoded.length > maxVisibleWidth * 2;

  const flushRun = () => {
    if (currentRun.length === 0) return;
    const first = currentRun[0];
    const last = currentRun[currentRun.length - 1];
    let strokePath = '';

    if (shouldDecimate && currentRun.length > maxVisibleWidth * 1.5) {
      // Peak-preserving per-pixel min/max decimation: zero aliasing & bounded SVG path size
      const bucketPx = Math.max(1, (last.x1 - first.x0) / Math.max(300, maxVisibleWidth));
      interface PixelBucket {
        x0: number;
        x1: number;
        firstY: number;
        minY: number;
        maxY: number;
        lastY: number;
      }
      const buckets: PixelBucket[] = [];
      let curBucketIdx = -1;
      for (const seg of currentRun) {
        const bIdx = Math.floor((seg.x0 - first.x0) / bucketPx);
        if (bIdx !== curBucketIdx || buckets.length === 0) {
          curBucketIdx = bIdx;
          buckets.push({
            x0: seg.x0,
            x1: seg.x1,
            firstY: seg.y,
            minY: seg.y,
            maxY: seg.y,
            lastY: seg.y,
          });
        } else {
          const b = buckets[buckets.length - 1];
          if (seg.x1 > b.x1) b.x1 = seg.x1;
          if (seg.y < b.minY) b.minY = seg.y;
          if (seg.y > b.maxY) b.maxY = seg.y;
          b.lastY = seg.y;
        }
      }

      const b0 = buckets[0];
      strokePath = `M ${fmtCoord(b0.x0)} ${fmtCoord(b0.firstY)}`;
      for (const b of buckets) {
        const xm = fmtCoord((b.x0 + b.x1) / 2);
        if (Math.abs(b.maxY - b.minY) > 0.5) {
          strokePath += ` L ${xm} ${fmtCoord(b.minY)} L ${xm} ${fmtCoord(b.maxY)}`;
        }
        strokePath += ` L ${fmtCoord(b.x1)} ${fmtCoord(b.lastY)}`;
      }
    } else if (mode === 'analog-step') {
      strokePath = `M ${fmtCoord(first.x0)} ${fmtCoord(first.y)} H ${fmtCoord(first.x1)}`;
      for (let k = 1; k < currentRun.length; k++) {
        const s = currentRun[k];
        strokePath += ` V ${fmtCoord(s.y)} H ${fmtCoord(s.x1)}`;
      }
    } else {
      strokePath = `M ${fmtCoord(first.x0)} ${fmtCoord(first.y)}`;
      for (let k = 1; k < currentRun.length; k++) {
        const s = currentRun[k];
        strokePath += ` L ${fmtCoord(s.x0)} ${fmtCoord(s.y)}`;
      }
      if (last.x1 > last.x0) {
        strokePath += ` L ${fmtCoord(last.x1)} ${fmtCoord(last.y)}`;
      }
    }

    const areaPath = `${strokePath} L ${fmtCoord(last.x1)} ${fmtCoord(baselineY)} L ${fmtCoord(first.x0)} ${fmtCoord(baselineY)} Z`;
    runs.push({ strokePath, areaPath });
    currentRun = [];
  };

  for (let i = 0; i < decoded.length; i++) {
    const seg = decoded[i];
    const t1 = i + 1 < decoded.length ? decoded[i + 1].t : endTime;
    const x0 = timeToX(seg.t);
    const x1 = Math.max(x0 + 0.5, timeToX(t1));
    if (viewMaxX !== undefined && x0 > viewMaxX) break;
    if (viewMinX !== undefined && x1 < viewMinX) continue;
    if (seg.val === null) {
      flushRun();
      const kind: 'X' | 'Z' = seg.bits.toUpperCase().includes('X') ? 'X' : 'Z';
      invalidSpans.push({ x0, x1, kind });
    } else {
      currentRun.push({ x0, x1, y: valueToY(seg.val) });
    }
  }
  flushRun();

  return { range, yHi, yLo, zeroY, baselineY, valueToY, runs, invalidSpans };
}

/**
 * Cull off-screen segments and merge sub-pixel high-frequency digital/bus transitions into
 * compact dense hatch bands so long simulations (100us-1ms, 100k+ edges) render smoothly.
 */
export function decimateDigitalSegments(params: {
  changes: readonly SignalChange[];
  endTime: number;
  timeToX: (t: number) => number;
  viewMinX?: number;
  viewMaxX?: number;
  minSegmentPx?: number;
}): DecimatedDigitalItem[] {
  const { changes, endTime, timeToX, viewMinX, viewMaxX, minSegmentPx = 1.5 } = params;
  const out: DecimatedDigitalItem[] = [];
  let dense: { x0: number; x1: number; hasX: boolean; hasZ: boolean } | null = null;

  const flushDense = () => {
    if (!dense) return;
    out.push({ kind: 'dense', ...dense });
    dense = null;
  };

  for (let i = 0; i < changes.length; i++) {
    const seg = changes[i];
    const t0 = seg.t;
    const t1 = i + 1 < changes.length ? changes[i + 1].t : endTime;
    const x0 = timeToX(t0);
    const rawX1 = timeToX(t1);
    if (viewMaxX !== undefined && x0 > viewMaxX) break;
    if (viewMinX !== undefined && rawX1 < viewMinX) continue;

    const widthPx = rawX1 - x0;
    if (widthPx < minSegmentPx && i + 1 < changes.length) {
      const upper = seg.v.toUpperCase();
      const hasX = upper.includes('X');
      const hasZ = upper.includes('Z');
      if (dense) {
        dense.x1 = Math.max(dense.x1, rawX1);
        dense.hasX = dense.hasX || hasX;
        dense.hasZ = dense.hasZ || hasZ;
      } else {
        dense = { x0, x1: Math.max(x0 + 1, rawX1), hasX, hasZ };
      }
    } else {
      flushDense();
      out.push({
        kind: 'seg',
        t0,
        t1,
        x0,
        x1: Math.max(x0 + 1, rawX1),
        v: seg.v,
        prevV: i > 0 ? changes[i - 1].v : null,
      });
    }
  }
  flushDense();
  return out;
}

/**
 * Sample the numeric analog value at cursor time `t` (binary search, O(log N)).
 * For `analog-linear`, linearly interpolates between adjacent valid samples.
 */
export function sampleAnalogValueAtTime(
  changes: readonly SignalChange[] | undefined,
  t: number,
  signed: boolean,
  mode: 'analog-step' | 'analog-linear',
): number | null {
  if (!changes || changes.length === 0) return null;
  let lo = 0;
  let hi = changes.length - 1;
  let idx = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (changes[mid].t <= t) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const cur = changes[idx];
  const curVal = parseAnalogBits(cur.v, signed);
  if (curVal === null || mode === 'analog-step') return curVal;

  const next = changes[idx + 1];
  if (!next || next.t <= cur.t || t <= cur.t) return curVal;
  const nextVal = parseAnalogBits(next.v, signed);
  if (nextVal === null) return curVal;
  const alpha = Math.max(0, Math.min(1, (t - cur.t) / (next.t - cur.t)));
  return curVal + (nextVal - curVal) * alpha;
}

export function resolveSignalRadix(
  override: SignalRadixSetting | undefined,
  globalRadix: WaveformRadix,
): WaveformRadix {
  if (!override || override === 'inherit') return globalRadix;
  return override;
}

export function resolveSignalAnalogSigned(
  override: SignalRadixSetting | undefined,
  globalRadix: WaveformRadix,
  sigSigned: boolean,
): boolean {
  if (override === 'signed') return true;
  if (override === 'dec') return false;
  if (override === 'hex' || override === 'bin') return sigSigned;
  if (globalRadix === 'signed') return true;
  if (globalRadix === 'dec') return false;
  return sigSigned;
}

export function resolveSignalFracBits(override: number | undefined, globalFracBits = 0): number {
  const raw = override !== undefined ? override : globalFracBits;
  return Number.isFinite(raw) ? Math.max(0, Math.min(32, Math.round(raw))) : 0;
}

export function setSignalFracBitsOverride(
  current: Record<string, number> | undefined,
  signalPath: string,
  fracBits: number | undefined,
): Record<string, number> {
  const next: Record<string, number> = { ...current };
  if (fracBits === undefined || !Number.isFinite(fracBits)) {
    delete next[signalPath];
  } else {
    next[signalPath] = Math.max(0, Math.min(32, Math.round(fracBits)));
  }
  return next;
}

export function formatSignalWaveformValue(params: {
  bits: string;
  globalRadix: WaveformRadix;
  overrideRadix?: SignalRadixSetting;
  globalFracBits?: number;
  overrideFracBits?: number;
  enumLabels?: Record<string, string>;
  sigSigned?: boolean;
}): string {
  const {
    bits,
    globalRadix,
    overrideRadix,
    globalFracBits = 0,
    overrideFracBits,
    enumLabels,
    sigSigned = false,
  } = params;
  const isForcedRadix = Boolean(overrideRadix && overrideRadix !== 'inherit');
  const effectiveRadix = resolveSignalRadix(overrideRadix, globalRadix);
  const effectiveFrac = resolveSignalFracBits(overrideFracBits, globalFracBits);
  const suppressEnum = isForcedRadix || effectiveFrac > 0;
  return formatBitsWithEnum(
    bits,
    effectiveRadix,
    suppressEnum ? undefined : enumLabels,
    sigSigned,
    effectiveFrac,
  );
}

export function setSignalRadixOverride(
  current: Record<string, WaveformRadix> | undefined,
  signalPath: string,
  setting: SignalRadixSetting,
): Record<string, WaveformRadix> {
  const next: Record<string, WaveformRadix> = { ...current };
  if (setting === 'inherit') {
    delete next[signalPath];
  } else {
    next[signalPath] = setting;
  }
  return next;
}
