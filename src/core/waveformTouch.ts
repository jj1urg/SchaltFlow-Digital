export const MAX_WAVEFORM_ZOOM = 4096;

export interface TwoFingerWaveformTransformInput {
  startMidX: number;
  currentMidX: number;
  startDist: number;
  currentDist: number;
  startZoom: number;
  startScrollLeft: number;
  containerLeft: number;
  containerWidth: number;
  minZoom?: number;
  maxZoom?: number;
}

export interface TwoFingerWaveformTransformResult {
  nextZoom: number;
  nextScrollLeft: number;
}

export interface LongPressPanInput {
  startX: number;
  currentX: number;
  startScrollLeft: number;
  maxScrollLeft: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Compute updated zoom and horizontal `scrollLeft` for a two-finger touch
 * drag / pinch gesture on the waveform canvas while keeping the time coordinate
 * under the gesture midpoint anchored.
 */
export function computeWaveformTwoFingerTransform(
  input: TwoFingerWaveformTransformInput,
): TwoFingerWaveformTransformResult {
  const {
    startMidX,
    currentMidX,
    startDist,
    currentDist,
    startZoom,
    startScrollLeft,
    containerLeft,
    containerWidth,
    minZoom = 1,
    maxZoom = MAX_WAVEFORM_ZOOM,
  } = input;

  const safeStartZoom = Math.max(minZoom, startZoom);
  const safeWidth = Math.max(1, containerWidth);
  const scale = startDist > 12 && currentDist > 0 ? currentDist / startDist : 1;
  const nextZoom = clamp(Number((safeStartZoom * scale).toFixed(2)), minZoom, maxZoom);
  const effectiveScale = nextZoom / safeStartZoom;

  const anchorPlotX = startScrollLeft + (startMidX - containerLeft);
  const scaledAnchorX = anchorPlotX * effectiveScale;
  const rawScrollLeft = scaledAnchorX - (currentMidX - containerLeft);
  const maxScrollLeft = Math.max(0, Math.round(safeWidth * nextZoom) - safeWidth);
  const nextScrollLeft = clamp(Math.round(rawScrollLeft), 0, maxScrollLeft);

  return { nextZoom, nextScrollLeft };
}

export interface WaveformWheelZoomInput {
  currentZoom: number;
  deltaY: number;
  anchorClientX: number;
  containerLeft: number;
  containerWidth: number;
  scrollLeft: number;
  minZoom?: number;
  maxZoom?: number;
}

/**
 * Compute updated horizontal waveform zoom & scrollLeft for a trackpad pinch
 * (`ctrlKey` / `metaKey` wheel event) anchored around the cursor X coordinate.
 */
export function computeWaveformWheelZoom(
  input: WaveformWheelZoomInput,
): TwoFingerWaveformTransformResult {
  const {
    currentZoom,
    deltaY,
    anchorClientX,
    containerLeft,
    containerWidth,
    scrollLeft,
    minZoom = 1,
    maxZoom = MAX_WAVEFORM_ZOOM,
  } = input;
  const safeStartZoom = Math.max(minZoom, currentZoom);
  const safeWidth = Math.max(1, containerWidth);
  const scale = clamp(Math.exp(-deltaY * 0.01), 0.5, 2.2);
  const nextZoom = clamp(Number((safeStartZoom * scale).toFixed(3)), minZoom, maxZoom);
  const effectiveScale = nextZoom / safeStartZoom;

  const localX = clamp(anchorClientX - containerLeft, 0, safeWidth);
  const anchorPlotX = scrollLeft + localX;
  const scaledAnchorX = anchorPlotX * effectiveScale;
  const maxScrollLeft = Math.max(0, Math.round(safeWidth * nextZoom) - safeWidth);
  const nextScrollLeft = clamp(Math.round(scaledAnchorX - localX), 0, maxScrollLeft);

  return { nextZoom, nextScrollLeft };
}

/**
 * Compute clamped horizontal `scrollLeft` during a one-finger long-press pan.
 */
export function computeWaveformLongPressPan(input: LongPressPanInput): number {
  const { startX, currentX, startScrollLeft, maxScrollLeft } = input;
  const dx = currentX - startX;
  return clamp(Math.round(startScrollLeft - dx), 0, Math.max(0, maxScrollLeft));
}

/**
 * Return true when pointer movement exceeds the tap/long-press slop radius.
 */
export function hasMovedPastThreshold(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  thresholdPx = 8,
): boolean {
  return Math.hypot(x1 - x0, y1 - y0) > thresholdPx;
}
