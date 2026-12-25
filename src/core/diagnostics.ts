import type { Diagnostic, HdlSourceFile } from './types';

/** Compute Levenshtein edit distance between two short strings. */
export function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[n];
}

/** Find the closest candidate identifier/keyword within `maxDist` edits (case-insensitive tie-break). */
export function findClosestMatch(
  target: string,
  candidates: Iterable<string>,
  maxDist = 2,
): string | null {
  if (!target) return null;
  const limit = target.length <= 3 ? Math.min(1, maxDist) : maxDist;
  let best: string | null = null;
  let bestDist = limit + 1;
  const lowerTarget = target.toLowerCase();

  for (const cand of candidates) {
    if (!cand || cand === target) continue;
    if (Math.abs(cand.length - target.length) > limit) continue;
    const d = editDistance(lowerTarget, cand.toLowerCase());
    if (d < bestDist) {
      bestDist = d;
      best = cand;
    }
  }
  return bestDist <= limit ? best : null;
}

export interface FormattedRustDiagnostic {
  severity: Diagnostic['severity'];
  code?: string;
  header: string;
  location: string | null;
  lineNumber: number | null;
  lineText: string | null;
  caretPadding: number;
  caretLength: number;
  caretLabel?: string;
  help?: string;
  plainText: string;
}

/**
 * Format a `Diagnostic` into a `rustc`-inspired structured snippet with file:line:col,
 * exact source line, caret underline (`^^^`), and `help:` suggestion.
 */
export function formatRustDiagnostic(
  diag: Diagnostic,
  files: readonly HdlSourceFile[],
): FormattedRustDiagnostic {
  const sevLabel =
    diag.severity === 'error' ? 'error' : diag.severity === 'warning' ? 'warning' : 'note';
  const codeTag = diag.code ? `[${diag.code}]` : '';
  const header = `${sevLabel}${codeTag}: ${diag.message}`;

  const location = diag.file
    ? diag.line
      ? diag.column
        ? `${diag.file}:${diag.line}:${diag.column}`
        : `${diag.file}:${diag.line}`
      : diag.file
    : null;

  let lineText: string | null = null;
  if (diag.file && diag.line && diag.line >= 1) {
    const srcFile = files.find((f) => f.name === diag.file);
    if (srcFile) {
      const lines = srcFile.content.split(/\r?\n/);
      if (diag.line <= lines.length) {
        lineText = lines[diag.line - 1];
      }
    }
  }

  const rawCol = Math.max(1, diag.column ?? 1);
  const caretPadding =
    lineText !== null ? Math.min(rawCol - 1, lineText.length) : Math.max(0, rawCol - 1);
  const caretLength = Math.max(1, diag.length ?? 1);

  const outLines: string[] = [header];
  if (location) {
    const gutterWidth = diag.line ? String(diag.line).length : 1;
    const padGutter = ' '.repeat(gutterWidth);
    outLines.push(`${padGutter}--> ${location}`);
    if (lineText !== null && diag.line) {
      const lineStr = String(diag.line).padStart(gutterWidth, ' ');
      const carets = '^'.repeat(caretLength);
      const labelSuffix = diag.caretLabel ? ` ${diag.caretLabel}` : '';
      outLines.push(`${padGutter} |`);
      outLines.push(`${lineStr} | ${lineText}`);
      outLines.push(`${padGutter} | ${' '.repeat(caretPadding)}${carets}${labelSuffix}`);
    }
  }
  if (diag.help) {
    outLines.push(`  = help: ${diag.help}`);
  }

  return {
    severity: diag.severity,
    code: diag.code,
    header,
    location,
    lineNumber: diag.line ?? null,
    lineText,
    caretPadding,
    caretLength,
    caretLabel: diag.caretLabel,
    help: diag.help,
    plainText: outLines.join('\n'),
  };
}
