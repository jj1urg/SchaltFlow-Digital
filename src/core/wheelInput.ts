import type { InputMode } from './types';

export interface WheelGestureInput {
  mode: InputMode;
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  now: number;
  lastTrackpadTs: number;
}

export interface WheelGestureResult {
  action: 'zoom' | 'pan';
  zoomFactor?: number;
  panDx?: number;
  panDy?: number;
  nextLastTrackpadTs: number;
}

const TRACKPAD_STICKY_MS = 650;

function isDiscreteMouseDetent(deltaY: number): boolean {
  const abs = Math.abs(deltaY);
  if (abs < 48 || !Number.isInteger(deltaY)) return false;
  return abs % 100 === 0 || abs % 120 === 0;
}

/**
 * Classify a wheel event into canvas zoom vs pan across Auto / Trackpad / Mouse modes.
 * Uses a sticky 650 ms trackpad gesture window + fractional/non-detent delta heuristics
 * so fast straight vertical trackpad swipes never accidentally flip into zoom mid-gesture.
 */
export function classifyWheelGesture(input: WheelGestureInput): WheelGestureResult {
  const { mode, deltaX, deltaY, deltaMode, ctrlKey, metaKey, shiftKey, now, lastTrackpadTs } =
    input;
  const scale = deltaMode === 1 ? 32 : deltaMode === 2 ? 400 : 1;
  const dx = deltaX * scale;
  const dy = deltaY * scale;

  // 1. Trackpad pinch-to-zoom (Ctrl+Wheel in Chromium/Firefox/Edge) or Meta+Wheel -> Always zoom
  if (ctrlKey || metaKey) {
    const zoomFactor = Math.max(0.75, Math.min(1.35, Math.exp(-dy * 0.01)));
    return { action: 'zoom', zoomFactor, nextLastTrackpadTs: lastTrackpadTs };
  }

  // 2. Explicit Trackpad mode -> 2-finger scroll always pans
  if (mode === 'trackpad') {
    return { action: 'pan', panDx: -dx, panDy: -dy, nextLastTrackpadTs: now };
  }

  // 3. Explicit Mouse mode -> Wheel zooms (Shift+Wheel pans horizontally)
  if (mode === 'mouse') {
    if (shiftKey) {
      const horiz = dx !== 0 ? dx : dy;
      return { action: 'pan', panDx: -horiz, panDy: 0, nextLastTrackpadTs: lastTrackpadTs };
    }
    const zoomFactor = dy < 0 ? 1.12 : 1 / 1.12;
    return { action: 'zoom', zoomFactor, nextLastTrackpadTs: lastTrackpadTs };
  }

  // 4. Auto mode: distinguish trackpad 2-finger pan vs discrete mouse wheel zoom
  const withinTrackpadGesture = now - lastTrackpadTs < TRACKPAD_STICKY_MS;
  const looksLikeTrackpad =
    withinTrackpadGesture ||
    Math.abs(deltaX) > 0 ||
    (deltaMode === 0 &&
      (!Number.isInteger(deltaY) || Math.abs(deltaY) < 48 || !isDiscreteMouseDetent(deltaY)));

  if (looksLikeTrackpad) {
    return { action: 'pan', panDx: -dx, panDy: -dy, nextLastTrackpadTs: now };
  }

  const zoomFactor = dy < 0 ? 1.12 : 1 / 1.12;
  return { action: 'zoom', zoomFactor, nextLastTrackpadTs: lastTrackpadTs };
}
