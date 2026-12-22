/**
 * Pure DOM-free virtualization helpers for fast rendering of huge `.mem` / `.hex` / output files
 * (e.g., 50,000+ line stimulus or simulation dump files).
 */

export const LARGE_FILE_LINE_THRESHOLD = 2000;
export const LARGE_FILE_CHAR_THRESHOLD = 120_000;

export interface VirtualWindow {
  startLine: number; // 0-based inclusive
  endLine: number; // 0-based exclusive
  topSpacerPx: number;
  bottomSpacerPx: number;
  totalHeightPx: number;
}

export function countLinesFast(content: string): number {
  if (!content) return 1;
  let count = 1;
  for (let i = 0; i < content.length; i++) {
    if (content.charCodeAt(i) === 10) count++;
  }
  return count;
}

export function isHugeFileForVirtualViewer(fileName: string, content: string): boolean {
  if (content.length >= LARGE_FILE_CHAR_THRESHOLD) return true;
  if (countLinesFast(content) >= LARGE_FILE_LINE_THRESHOLD) return true;
  if (/\.(mem|hex|bin)$/i.test(fileName) && countLinesFast(content) > 500) return true;
  return false;
}

export function computeVirtualWindow(
  totalLines: number,
  scrollTop: number,
  viewportHeight: number,
  lineHeight: number,
  overscan = 30,
): VirtualWindow {
  const safeTotal = Math.max(0, Math.floor(totalLines));
  const safeLH = Math.max(1, lineHeight);
  const safeTop = Math.max(0, scrollTop);
  const safeView = Math.max(safeLH, viewportHeight);

  const firstVisible = Math.floor(safeTop / safeLH);
  const visibleCount = Math.ceil(safeView / safeLH);

  const startLine = Math.max(0, firstVisible - overscan);
  const endLine = Math.min(safeTotal, firstVisible + visibleCount + overscan);

  const totalHeightPx = safeTotal * safeLH;
  const topSpacerPx = startLine * safeLH;
  const bottomSpacerPx = Math.max(0, (safeTotal - endLine) * safeLH);

  return {
    startLine,
    endLine,
    topSpacerPx,
    bottomSpacerPx,
    totalHeightPx,
  };
}

export function formatByteSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}
