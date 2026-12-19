import type { Point } from '../core/types';

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export interface PanSample {
  x: number;
  y: number;
  t: number;
}

export interface WheelPanSample {
  dx: number;
  dy: number;
  t: number;
}

export function computeWheelPanVelocity(
  samples: WheelPanSample[],
  now: number,
  maxSpeedPxPerMs = 2.8,
  minSpeedPxPerMs = 0.22,
): Point {
  if (samples.length < 3) return { x: 0, y: 0 };
  const last = samples[samples.length - 1];
  if (now - last.t > 120) return { x: 0, y: 0 };

  let startIdx = samples.length - 1;
  while (startIdx > 0 && last.t - samples[startIdx - 1].t <= 65) {
    startIdx--;
  }
  if (samples.length - startIdx < 3) return { x: 0, y: 0 };

  const refTime = startIdx > 0 ? samples[startIdx - 1].t : samples[startIdx].t;
  const spanMs = last.t - refTime;
  if (spanMs < 14) return { x: 0, y: 0 };

  let sumDx = 0;
  let sumDy = 0;
  const sumStart = startIdx > 0 ? startIdx : startIdx + 1;
  for (let i = sumStart; i < samples.length; i++) {
    sumDx += samples[i].dx;
    sumDy += samples[i].dy;
  }

  let vx = sumDx / spanMs;
  let vy = sumDy / spanMs;
  const avgSpeed = Math.hypot(vx, vy);
  if (avgSpeed < minSpeedPxPerMs) return { x: 0, y: 0 };

  const tailPrev = samples[samples.length - 2];
  const tailDt = Math.max(8, last.t - tailPrev.t);
  const tailSpeed = Math.hypot(last.dx, last.dy) / tailDt;
  if (tailSpeed < minSpeedPxPerMs * 0.85) return { x: 0, y: 0 };

  if (avgSpeed > maxSpeedPxPerMs) {
    const s = maxSpeedPxPerMs / avgSpeed;
    vx *= s;
    vy *= s;
  }
  return { x: vx, y: vy };
}

export function computeTouchPanVelocity(
  samples: PanSample[],
  now: number,
  maxSpeedPxPerMs = 3.2,
  minSpeedPxPerMs = 0.08,
): Point {
  if (samples.length < 2) return { x: 0, y: 0 };
  const last = samples[samples.length - 1];
  if (now - last.t > 80) return { x: 0, y: 0 };
  let first = samples[0];
  for (let i = samples.length - 2; i >= 0; i--) {
    first = samples[i];
    if (last.t - first.t >= 30) break;
  }
  const dt = last.t - first.t;
  if (dt < 4) return { x: 0, y: 0 };
  let vx = (last.x - first.x) / dt;
  let vy = (last.y - first.y) / dt;
  const speed = Math.hypot(vx, vy);
  if (speed < minSpeedPxPerMs) return { x: 0, y: 0 };
  if (speed > maxSpeedPxPerMs) {
    const scale = maxSpeedPxPerMs / speed;
    vx *= scale;
    vy *= scale;
  }
  return { x: vx, y: vy };
}

export function stepInertiaVelocity(
  vx: number,
  vy: number,
  dtMs: number,
  tauMs = 280,
  stopSpeedPxPerMs = 0.015,
): { dx: number; dy: number; vx: number; vy: number; active: boolean } {
  const dt = Math.max(0, Math.min(64, dtMs));
  const decay = Math.exp(-dt / tauMs);
  const dx = vx * tauMs * (1 - decay);
  const dy = vy * tauMs * (1 - decay);
  const nextVx = vx * decay;
  const nextVy = vy * decay;
  const active = Math.hypot(nextVx, nextVy) >= stopSpeedPxPerMs;
  return { dx, dy, vx: active ? nextVx : 0, vy: active ? nextVy : 0, active };
}

export function screenToWorld(screen: Point, vp: Viewport): Point {
  return {
    x: (screen.x - vp.x) / vp.zoom,
    y: (screen.y - vp.y) / vp.zoom,
  };
}
