export interface SimTimePreset {
  ns: number;
  label: string;
}

export const MIN_SIM_TIME_NS = 10;
export const MAX_SIM_TIME_NS = 10_000_000_000; // 10 s upper guardrail
export const DEFAULT_SIM_TIME_NS = 2_000;

export const SIM_TIME_PRESETS: readonly SimTimePreset[] = [
  { ns: 2_000, label: '2 µs' },
  { ns: 10_000, label: '10 µs' },
  { ns: 50_000, label: '50 µs' },
  { ns: 100_000, label: '100 µs' },
  { ns: 500_000, label: '500 µs' },
  { ns: 1_000_000, label: '1 ms' },
  { ns: 5_000_000, label: '5 ms' },
  { ns: 10_000_000, label: '10 ms' },
  { ns: 50_000_000, label: '50 ms' },
  { ns: 100_000_000, label: '100 ms' },
  { ns: 500_000_000, label: '500 ms' },
  { ns: 1_000_000_000, label: '1 s' },
];

/**
 * Parse a user-entered simulation duration string (e.g. "2000", "50us", "100 µs", "1ms", "1s") into ns.
 * Returns null if the input cannot be parsed as a positive finite number.
 */
export function parseSimTimeInput(raw: string): number | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  const m = trimmed.match(/^([0-9]+(?:\.[0-9]+)?)\s*(ns|us|µs|μs|ms|s)?$/);
  if (!m) return null;
  const num = Number.parseFloat(m[1]);
  if (!Number.isFinite(num) || num <= 0) return null;
  const unit = m[2] ?? 'ns';
  let ns = num;
  if (unit === 'us' || unit === 'µs' || unit === 'μs') {
    ns = num * 1_000;
  } else if (unit === 'ms') {
    ns = num * 1_000_000;
  } else if (unit === 's') {
    ns = num * 1_000_000_000;
  }
  const rounded = Math.round(ns);
  if (rounded <= 0) return null;
  return Math.max(MIN_SIM_TIME_NS, Math.min(MAX_SIM_TIME_NS, rounded));
}

function formatCompactNumber(val: number): string {
  const rounded = Number(val.toFixed(3));
  return String(rounded);
}

/**
 * Parse a SystemVerilog time literal (e.g. "1ns", "10ns", "100ps", "1us", "1ms", "1fs", "1s")
 * into nanoseconds. Returns null if invalid.
 */
export function parseTimescaleUnitNs(raw: string): number | null {
  const m = raw.trim().match(/^(\d+(?:\.\d+)?)\s*(fs|ps|ns|us|µs|μs|ms|s)$/i);
  if (!m) return null;
  const val = Number.parseFloat(m[1]);
  if (!Number.isFinite(val) || val <= 0) return null;
  const unit = m[2].toLowerCase();
  switch (unit) {
    case 's':
      return val * 1_000_000_000;
    case 'ms':
      return val * 1_000_000;
    case 'us':
    case 'µs':
    case 'μs':
      return val * 1_000;
    case 'ns':
      return val;
    case 'ps':
      return val / 1_000;
    case 'fs':
      return val / 1_000_000;
    default:
      return null;
  }
}

export function formatSimTime(ns: number): string {
  if (!Number.isFinite(ns)) return '0 ns';
  const abs = Math.abs(ns);
  if (abs >= 1_000_000_000) {
    return `${formatCompactNumber(ns / 1_000_000_000)} s`;
  }
  if (abs >= 1_000_000) {
    return `${formatCompactNumber(ns / 1_000_000)} ms`;
  }
  if (abs >= 1_000) {
    return `${formatCompactNumber(ns / 1_000)} µs`;
  }
  if (abs > 0 && abs < 0.001) {
    return `${formatCompactNumber(ns * 1_000_000)} fs`;
  }
  if (abs > 0 && abs < 1) {
    return `${formatCompactNumber(ns * 1_000)} ps`;
  }
  return `${formatCompactNumber(ns)} ns`;
}

/**
 * Automatically scale the safety event budget with simulation duration so long DSP /
 * multi-clock testbenches (100 µs - 1 ms) run to completion while still guarding against
 * infinite zero-delay loops.
 */
export function computeMaxEventsForTime(maxTimeNs: number): number {
  const safeTime = Math.max(1, Number.isFinite(maxTimeNs) ? maxTimeNs : DEFAULT_SIM_TIME_NS);
  return Math.min(5_000_000, Math.max(80_000, Math.ceil(safeTime * 4)));
}
