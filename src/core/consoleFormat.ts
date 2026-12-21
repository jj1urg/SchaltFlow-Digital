import type { ConsoleEntry } from './types';

export interface ConsoleFormatOptions {
  includeTimestamps?: boolean;
}

/**
 * Format a single simulation console entry for clipboard copy or text export.
 * Defaults to raw stdout text (matching `$display` output directly); set
 * `includeTimestamps: true` to prefix each line with `[t=<time>] `.
 */
export function formatConsoleEntry(
  entry: ConsoleEntry,
  options: ConsoleFormatOptions = {},
): string {
  if (options.includeTimestamps) {
    return `[t=${entry.t}] ${entry.text}`;
  }
  return entry.text;
}

/**
 * Format an entire console log array into newline-delimited plain text.
 */
export function formatConsoleLog(
  entries: readonly ConsoleEntry[],
  options: ConsoleFormatOptions = {},
): string {
  return entries.map((entry) => formatConsoleEntry(entry, options)).join('\n');
}

/**
 * Build a safe download filename for exported console logs.
 */
export function buildConsoleExportFilename(topModule?: string): string {
  const cleaned = (topModule ?? '')
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned) return 'console.txt';
  return `${cleaned}_console.txt`;
}
