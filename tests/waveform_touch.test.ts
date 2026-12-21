import { describe, expect, it } from 'vitest';
import {
  computeWaveformLongPressPan,
  computeWaveformTwoFingerTransform,
  hasMovedPastThreshold,
} from '../src/core/waveformTouch';

describe('SchaltFlow Digital — Touch Waveform Pan & Pinch-Zoom Helpers', () => {
  it('pans horizontally with two fingers when finger distance stays constant', () => {
    const res = computeWaveformTwoFingerTransform({
      startMidX: 200,
      currentMidX: 120, // dragged 80px left -> scroll right by 80px
      startDist: 100,
      currentDist: 100,
      startZoom: 4,
      startScrollLeft: 100,
      containerLeft: 0,
      containerWidth: 320,
    });
    expect(res.nextZoom).toBe(4);
    expect(res.nextScrollLeft).toBe(180);
  });

  it('clamps two-finger horizontal pan within [0, maxScrollLeft]', () => {
    const leftEdge = computeWaveformTwoFingerTransform({
      startMidX: 100,
      currentMidX: 400, // huge drag right
      startDist: 100,
      currentDist: 100,
      startZoom: 2,
      startScrollLeft: 50,
      containerLeft: 0,
      containerWidth: 300,
    });
    expect(leftEdge.nextScrollLeft).toBe(0);

    const rightEdge = computeWaveformTwoFingerTransform({
      startMidX: 300,
      currentMidX: -500, // huge drag left
      startDist: 100,
      currentDist: 100,
      startZoom: 2,
      startScrollLeft: 100,
      containerLeft: 0,
      containerWidth: 300,
    });
    // maxScrollLeft = 300 * 2 - 300 = 300
    expect(rightEdge.nextScrollLeft).toBe(300);
  });

  it('pinch-zooms smoothly around the midpoint anchor and clamps zoom to [1, 64]', () => {
    // 2x pinch spread centered at x=160 (midpoint of 320px viewport) starting at zoom=2, scrollLeft=160
    // Anchor in plot = 160 + 160 = 320 -> at zoom=4 becomes 640 -> new scrollLeft = 640 - 160 = 480
    const zoomedIn = computeWaveformTwoFingerTransform({
      startMidX: 160,
      currentMidX: 160,
      startDist: 80,
      currentDist: 160,
      startZoom: 2,
      startScrollLeft: 160,
      containerLeft: 0,
      containerWidth: 320,
    });
    expect(zoomedIn.nextZoom).toBe(4);
    expect(zoomedIn.nextScrollLeft).toBe(480);

    // Extreme pinch-out clamps to zoom=1 and scrollLeft=0
    const zoomedOut = computeWaveformTwoFingerTransform({
      startMidX: 160,
      currentMidX: 160,
      startDist: 200,
      currentDist: 20,
      startZoom: 2,
      startScrollLeft: 160,
      containerLeft: 0,
      containerWidth: 320,
    });
    expect(zoomedOut.nextZoom).toBe(1);
    expect(zoomedOut.nextScrollLeft).toBe(0);
  });

  it('pans horizontally during one-finger long-press drag and respects scroll bounds', () => {
    expect(
      computeWaveformLongPressPan({
        startX: 220,
        currentX: 140,
        startScrollLeft: 60,
        maxScrollLeft: 500,
      }),
    ).toBe(140);

    expect(
      computeWaveformLongPressPan({
        startX: 100,
        currentX: 300,
        startScrollLeft: 40,
        maxScrollLeft: 500,
      }),
    ).toBe(0);

    expect(
      computeWaveformLongPressPan({
        startX: 300,
        currentX: 0,
        startScrollLeft: 400,
        maxScrollLeft: 500,
      }),
    ).toBe(500);
  });

  it('detects finger movement threshold accurately for long-press cancellation', () => {
    expect(hasMovedPastThreshold(100, 100, 105, 104, 8)).toBe(false);
    expect(hasMovedPastThreshold(100, 100, 110, 100, 8)).toBe(true);
  });
});
