import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  computeMaxEventsForTime,
  formatSimTime,
  parseSimTimeInput,
  SIM_TIME_PRESETS,
} from '../src/core/simConfig';
import { runSimulation } from '../src/core/simulator';
import type { HdlSourceFile } from '../src/core/types';
import {
  buildAnalogTrace,
  decimateDigitalSegments,
  parseAnalogBits,
} from '../src/core/waveformAnalog';

describe('SchaltFlow Digital — Simulation Duration Config & High-Density Waveform Optimization', () => {
  it('parses and formats ns / us / ms simulation time values cleanly', () => {
    expect(SIM_TIME_PRESETS.some((p) => p.ns === 2000)).toBe(true);
    expect(SIM_TIME_PRESETS.some((p) => p.ns === 100_000)).toBe(true);
    expect(SIM_TIME_PRESETS.some((p) => p.ns === 1_000_000)).toBe(true);

    expect(parseSimTimeInput('500')).toBe(500);
    expect(parseSimTimeInput('500ns')).toBe(500);
    expect(parseSimTimeInput('2us')).toBe(2000);
    expect(parseSimTimeInput('100 µs')).toBe(100_000);
    expect(parseSimTimeInput('0.5ms')).toBe(500_000);
    expect(parseSimTimeInput('1ms')).toBe(1_000_000);
    expect(parseSimTimeInput('invalid')).toBeNull();
    expect(parseSimTimeInput('-5')).toBeNull();

    expect(formatSimTime(500)).toBe('500 ns');
    expect(formatSimTime(2000)).toBe('2 µs');
    expect(formatSimTime(2500)).toBe('2.5 µs');
    expect(formatSimTime(100_000)).toBe('100 µs');
    expect(formatSimTime(1_000_000)).toBe('1 ms');
    expect(formatSimTime(1_500_000)).toBe('1.5 ms');
  });

  it('scales maxEvents automatically with maxTime so long DSP testbenches do not stop prematurely', () => {
    expect(computeMaxEventsForTime(2000)).toBe(80_000);
    expect(computeMaxEventsForTime(100_000)).toBeGreaterThanOrEqual(300_000);
    expect(computeMaxEventsForTime(1_000_000)).toBeGreaterThanOrEqual(2_500_000);
  });

  it('decimates dense digital/bus transitions and analog samples to pixel-bounded SVG counts', () => {
    // 20,000 clock edges compressed into 600px plot width
    const denseClk = Array.from({ length: 20_000 }, (_, i) => ({
      t: i * 5,
      v: i % 2 === 0 ? '0' : '1',
    }));
    const timeToX = (t: number) => (t / 100_000) * 600 + 10;

    const digitalItems = decimateDigitalSegments({
      changes: denseClk,
      endTime: 100_000,
      timeToX,
      viewMinX: 0,
      viewMaxX: 620,
    });
    expect(digitalItems.length).toBeGreaterThan(0);
    expect(digitalItems.length).toBeLessThan(1200);
    expect(digitalItems.some((it) => it.kind === 'dense')).toBe(true);

    // 10,000 analog sine samples compressed into 600px plot width
    const denseSine = Array.from({ length: 10_000 }, (_, i) => {
      const val = Math.round(1000 * Math.cos((2 * Math.PI * i) / 10_000));
      const bits = ((val < 0 ? (1 << 16) + val : val) >>> 0).toString(2).padStart(16, '0');
      return { t: i * 10, v: bits };
    });

    const analog = buildAnalogTrace({
      changes: denseSine,
      endTime: 100_000,
      signed: true,
      mode: 'analog-linear',
      timeToX,
      topY: 0,
      rowHeight: 68,
      plotWidth: 600,
    });
    expect(analog.range.valid).toBe(true);
    expect(analog.range.min).toBeCloseTo(-1000, -1);
    expect(analog.range.max).toBeCloseTo(1000, -1);
    expect(analog.runs).toHaveLength(1);
    // Path should be pixel-aggregated instead of 10,000 raw L commands
    const lineCmdCount = (analog.runs[0].strokePath.match(/\b[LHV]\b/g) ?? []).length;
    expect(lineCmdCount).toBeLessThan(2600);
  });

  it('simulates tb_cic_decimator.sv for 100us with automatic maxEvents scaling and produces full bipolar cosine output', () => {
    const fmDir = resolve(__dirname, '../../SchaltFlow-Logic/docs/test_hdl/fm_hdl');
    const files: HdlSourceFile[] = [
      {
        id: 'cic',
        name: 'cic_decimator.sv',
        content: readFileSync(resolve(fmDir, 'cic_decimator.sv'), 'utf-8'),
      },
      {
        id: 'tb',
        name: 'tb_cic_decimator.sv',
        content: readFileSync(resolve(fmDir, 'tb_cic_decimator.sv'), 'utf-8'),
      },
    ];

    // Without explicitly passing maxEvents, simulator should auto-scale for maxTime=100_000
    const res = runSimulation(files, { topModule: 'tb_cic_decimator', maxTime: 100_000 });
    expect(res.ok).toBe(true);
    expect(res.trace!.endTime).toBe(100_000);
    expect(res.diagnostics.filter((d) => d.severity === 'warning')).toHaveLength(0);

    const outChanges = res.trace!.changes['tb_cic_decimator.out_data'] ?? [];
    expect(outChanges.length).toBeGreaterThan(50);
    const numericOut = outChanges
      .map((c) => parseAnalogBits(c.v, true))
      .filter((v): v is number => v !== null);
    expect(Math.max(...numericOut)).toBeGreaterThan(1_000_000);
    expect(Math.min(...numericOut)).toBeLessThan(-1_000_000);
  });
});
