import { describe, expect, it } from 'vitest';
import { formatGroupedBinary, formatVec } from '../src/core/logic4';
import {
  buildAnalogTrace,
  computeAnalogRange,
  computeWaveformViewport,
  cycleWaveformDisplayMode,
  decimateDigitalSegments,
  formatAnalogBound,
  formatSignalWaveformValue,
  parseAnalogBits,
  resolveSignalAnalogSigned,
  resolveSignalFracBits,
  resolveSignalRadix,
  sampleAnalogValueAtTime,
  setSignalFracBitsOverride,
  setSignalRadixOverride,
} from '../src/core/waveformAnalog';

describe('SchaltFlow Digital — Multi-bit Analog Waveform Helpers', () => {
  it('decodes unsigned, signed two-complement, wide >32-bit, and X/Z vectors accurately', () => {
    expect(parseAnalogBits('1010', false)).toBe(10);
    expect(parseAnalogBits('1010', true)).toBe(-6);
    expect(parseAnalogBits('1111', true)).toBe(-1);
    expect(parseAnalogBits('1000', true)).toBe(-8);
    expect(parseAnalogBits('0111', true)).toBe(7);

    // 48-bit signed negative (-1)
    expect(parseAnalogBits('1'.repeat(48), true)).toBe(-1);
    // 48-bit signed positive (2^40)
    expect(parseAnalogBits(`${'0'.repeat(7)}1${'0'.repeat(40)}`, true)).toBe(2 ** 40);

    // X / Z bits return null
    expect(parseAnalogBits('10X1', false)).toBeNull();
    expect(parseAnalogBits('ZZZZ', true)).toBeNull();
    expect(parseAnalogBits('', false)).toBeNull();
  });

  it('computes auto-scaled min/max range with zero-line detection and flat-signal padding', () => {
    const bipolar = computeAnalogRange([-100, 0, 50, 200]);
    expect(bipolar).toEqual({ valid: true, min: -100, max: 200, hasZeroLine: true });

    const unipolar = computeAnalogRange([10, 20, 40]);
    expect(unipolar).toEqual({ valid: true, min: 10, max: 40, hasZeroLine: false });

    const flatZero = computeAnalogRange([0, 0, 0]);
    expect(flatZero.valid).toBe(true);
    expect(flatZero.min).toBeLessThan(0);
    expect(flatZero.max).toBeGreaterThan(0);

    const flatNonZero = computeAnalogRange([42, 42]);
    expect(flatNonZero.valid).toBe(true);
    expect(flatNonZero.min).toBeLessThan(42);
    expect(flatNonZero.max).toBeGreaterThan(42);

    const allUnknown = computeAnalogRange([null, null]);
    expect(allUnknown.valid).toBe(false);
  });

  it('builds step and linear SVG paths and separates X/Z invalid spans', () => {
    const changes = [
      { t: 0, v: 'XXXX' },
      { t: 10, v: '1100' }, // -4 signed
      { t: 20, v: '0000' }, // 0 signed
      { t: 30, v: '0100' }, // +4 signed
    ];
    const timeToX = (t: number) => t * 10;

    const stepTrace = buildAnalogTrace({
      changes,
      endTime: 40,
      signed: true,
      mode: 'analog-step',
      timeToX,
      topY: 0,
      rowHeight: 68,
    });

    expect(stepTrace.range).toEqual({ valid: true, min: -4, max: 4, hasZeroLine: true });
    expect(stepTrace.invalidSpans).toEqual([{ x0: 0, x1: 100, kind: 'X' }]);
    expect(stepTrace.runs).toHaveLength(1);
    expect(stepTrace.runs[0].strokePath).toContain('M 100 ');
    expect(stepTrace.runs[0].strokePath).toContain('H 200');
    expect(stepTrace.runs[0].strokePath).toContain('H 400');
    expect(stepTrace.zeroY).toBeCloseTo(34, 1);
    expect(stepTrace.valueToY(4)).toBeLessThan(stepTrace.valueToY(0));
    expect(stepTrace.valueToY(0)).toBeLessThan(stepTrace.valueToY(-4));

    const linearTrace = buildAnalogTrace({
      changes,
      endTime: 40,
      signed: true,
      mode: 'analog-linear',
      timeToX,
      topY: 0,
      rowHeight: 68,
    });

    expect(linearTrace.runs).toHaveLength(1);
    expect(linearTrace.runs[0].strokePath).toContain('L 200 ');
    expect(linearTrace.runs[0].strokePath).toContain('L 300 ');
  });

  it('cycles waveform display modes cleanly', () => {
    expect(cycleWaveformDisplayMode('bus')).toBe('analog-step');
    expect(cycleWaveformDisplayMode('analog-step')).toBe('analog-linear');
    expect(cycleWaveformDisplayMode('analog-linear')).toBe('bus');
  });

  it('samples step-held and linearly interpolated analog values at arbitrary cursor times', () => {
    const changes = [
      { t: 0, v: '0000' }, // 0
      { t: 10, v: '1010' }, // 10 unsigned
      { t: 20, v: '0100' }, // 4 unsigned
    ];
    expect(sampleAnalogValueAtTime(changes, 5, false, 'analog-step')).toBe(0);
    expect(sampleAnalogValueAtTime(changes, 5, false, 'analog-linear')).toBeCloseTo(5, 5);
    expect(sampleAnalogValueAtTime(changes, 15, false, 'analog-linear')).toBeCloseTo(7, 5);
    expect(sampleAnalogValueAtTime(changes, 25, false, 'analog-linear')).toBe(4);
  });

  it('resolves per-signal radix overrides (inherit vs forced) for text formatting and analog signedness', () => {
    expect(resolveSignalRadix(undefined, 'hex')).toBe('hex');
    expect(resolveSignalRadix('inherit', 'dec')).toBe('dec');
    expect(resolveSignalRadix('signed', 'hex')).toBe('signed');
    expect(resolveSignalRadix('bin', 'signed')).toBe('bin');

    // Analog signedness consistency
    expect(resolveSignalAnalogSigned('inherit', 'hex', true)).toBe(true);
    expect(resolveSignalAnalogSigned('inherit', 'hex', false)).toBe(false);
    expect(resolveSignalAnalogSigned('inherit', 'signed', false)).toBe(true);
    expect(resolveSignalAnalogSigned('inherit', 'dec', true)).toBe(false);
    expect(resolveSignalAnalogSigned('signed', 'hex', false)).toBe(true);
    expect(resolveSignalAnalogSigned('dec', 'signed', true)).toBe(false);

    // Formatting: inherit preserves enum labels; explicit override forces numeric radix
    const enumLabels = { '00': 'IDLE', '01': 'RUN' };
    expect(
      formatSignalWaveformValue({
        bits: '01',
        globalRadix: 'hex',
        overrideRadix: 'inherit',
        enumLabels,
        sigSigned: false,
      }),
    ).toBe('RUN');
    expect(
      formatSignalWaveformValue({
        bits: '01',
        globalRadix: 'hex',
        overrideRadix: 'bin',
        enumLabels,
        sigSigned: false,
      }),
    ).toBe('01');
    expect(
      formatSignalWaveformValue({
        bits: '1111',
        globalRadix: 'hex',
        overrideRadix: 'signed',
        sigSigned: false,
      }),
    ).toBe('-1');
    expect(
      formatSignalWaveformValue({
        bits: '1111',
        globalRadix: 'signed',
        overrideRadix: 'dec',
        sigSigned: true,
      }),
    ).toBe('15');

    // Immutable override map helper
    const m1 = setSignalRadixOverride({}, 'tb.a', 'signed');
    expect(m1).toEqual({ 'tb.a': 'signed' });
    const m2 = setSignalRadixOverride(m1, 'tb.a', 'inherit');
    expect(m2).toEqual({});
  });

  it('fills full container width at 1x zoom and never cuts off non-constant signals across the viewport', () => {
    const vp1x = computeWaveformViewport({
      containerWidth: 1320,
      containerHeight: 260,
      timeZoom: 1,
      scrollLeft: 0,
    });
    expect(vp1x.plotWidth).toBe(1320);
    expect(vp1x.viewMinX).toBe(0);
    expect(vp1x.viewMaxX).toBe(1320);

    // Non-constant signal spanning 0..100000ns must reach the right edge (plotWidth - 10 = 1310)
    const changes = Array.from({ length: 2000 }, (_, i) => ({
      t: i * 50,
      v: (i % 16).toString(2).padStart(4, '0'),
    }));
    const timeToX = (t: number) => (t / 100_000) * (vp1x.plotWidth - 20) + 10;

    const digitalItems = decimateDigitalSegments({
      changes,
      endTime: 100_000,
      timeToX,
      viewMinX: vp1x.viewMinX,
      viewMaxX: vp1x.viewMaxX,
    });
    const lastDigitalX1 = digitalItems[digitalItems.length - 1]?.x1 ?? 0;
    expect(lastDigitalX1).toBeCloseTo(1310, 0);

    const analog = buildAnalogTrace({
      changes,
      endTime: 100_000,
      signed: false,
      mode: 'analog-step',
      timeToX,
      topY: 0,
      rowHeight: 68,
      plotWidth: vp1x.plotWidth,
      viewMinX: vp1x.viewMinX,
      viewMaxX: vp1x.viewMaxX,
    });
    expect(analog.runs).toHaveLength(1);
    expect(analog.runs[0].strokePath).toContain('1310');
  });

  it('groups wide binary bit strings by 4-bit nibbles from LSB for clean wrapped display', () => {
    expect(formatGroupedBinary('1')).toBe('1');
    expect(formatGroupedBinary('1010')).toBe('1010');
    expect(formatGroupedBinary('10110')).toBe('1_0110');
    expect(formatGroupedBinary('1100101011110000')).toBe('1100_1010_1111_0000');
  });

  it('formats fixed-point values accurately with configurable fractional bits (Q-format) globally and per-signal', () => {
    // 14-bit Q0.13 peak sine: +8191 / 8192 = 0.9998779... -> 0.999878
    const posPeak = (0x1fff).toString(2).padStart(14, '0');
    const negPeak = (0x2001).toString(2).padStart(14, '0');
    expect(formatVec({ width: 14, bits: posPeak, signed: true }, 'signed', 13)).toBe('0.999878');
    expect(formatVec({ width: 14, bits: negPeak, signed: true }, 'signed', 13)).toBe('-0.999878');

    // 8-bit Q4.4: 0xC8 = 200 unsigned / -56 signed -> +12.5 / -3.5
    expect(formatVec({ width: 8, bits: '11001000', signed: false }, 'signed', 4)).toBe('-3.5');
    expect(formatVec({ width: 8, bits: '11001000', signed: false }, 'dec', 4)).toBe('12.5');
    expect(formatVec({ width: 8, bits: '11001000', signed: false }, 'bin', 4)).toBe('1100.1000');
    expect(formatVec({ width: 8, bits: '11001000', signed: false }, 'hex', 4)).toBe('C.8');

    // Unknown bits in fixed-point
    expect(formatVec({ width: 4, bits: '01X0', signed: false }, 'signed', 2)).toBe('X');
    expect(formatVec({ width: 4, bits: '01X0', signed: false }, 'bin', 2)).toBe('01.X0');

    // Per-signal fracBits override resolution & storage helper
    expect(resolveSignalFracBits(undefined, 8)).toBe(8);
    expect(resolveSignalFracBits(13, 8)).toBe(13);
    expect(resolveSignalFracBits(0, 8)).toBe(0);

    const map1 = setSignalFracBitsOverride(undefined, 'tb.sin_out', 13);
    expect(map1).toEqual({ 'tb.sin_out': 13 });
    const map2 = setSignalFracBitsOverride(map1, 'tb.sin_out', undefined);
    expect(map2).toEqual({});

    // Waveform signal value formatting uses per-signal override when present, else global fracBits
    expect(
      formatSignalWaveformValue({
        bits: posPeak,
        globalRadix: 'signed',
        globalFracBits: 0,
        overrideFracBits: 13,
      }),
    ).toBe('0.999878');
    expect(
      formatSignalWaveformValue({
        bits: '11001000',
        globalRadix: 'dec',
        globalFracBits: 4,
      }),
    ).toBe('12.5');

    // Analog bound formatting scales by 2^-fracBits when fixed-point is active
    expect(formatAnalogBound(8192, 13)).toBe('1');
    expect(formatAnalogBound(-4096, 13)).toBe('-0.5');
  });
});
