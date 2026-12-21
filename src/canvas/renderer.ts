import { formatBitsWithEnum } from '../core/logic4';
import type { ElaboratedDesign, TimeSnapshot, WaveformRadix } from '../core/types';
import type { BoxNode, GraphEdge, VisualGraph } from './layout';
import type { Viewport } from './viewport';

export interface RenderVisualizerOptions {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  vp: Viewport;
  graph: VisualGraph;
  elaborated: ElaboratedDesign | null;
  snapshot: TimeSnapshot | null;
  radix: WaveformRadix;
  hoveredNodeId: string | null;
  selectedNodeId: string | null;
}

function colorForBits(bits: string | undefined): string {
  if (!bits) return '#64748b';
  if (bits.includes('X')) return '#f87171';
  if (bits.includes('Z')) return '#c084fc';
  if (bits.includes('1')) return '#38bdf8';
  return '#94a3b8';
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  size: number,
  color: string,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(-size, -size * 0.55);
  ctx.lineTo(-size * 0.78, 0);
  ctx.lineTo(-size, size * 0.55);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function trimPointToBox(
  cx: number,
  cy: number,
  tx: number,
  ty: number,
  hw: number,
  hh: number,
): { x: number; y: number } {
  const dx = tx - cx;
  const dy = ty - cy;
  if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) return { x: cx, y: cy };
  const scaleX = Math.abs(dx) > 0.001 ? hw / Math.abs(dx) : Infinity;
  const scaleY = Math.abs(dy) > 0.001 ? hh / Math.abs(dy) : Infinity;
  const s = Math.min(scaleX, scaleY);
  return { x: cx + dx * s, y: cy + dy * s };
}

function drawDotGrid(ctx: CanvasRenderingContext2D, w: number, h: number, vp: Viewport) {
  const step = 24 * vp.zoom;
  if (step < 8) return;
  const offsetX = ((vp.x % step) + step) % step;
  const offsetY = ((vp.y % step) + step) % step;
  ctx.fillStyle = 'rgba(148, 163, 184, 0.14)';
  for (let x = offsetX; x < w; x += step) {
    for (let y = offsetY; y < h; y += step) {
      ctx.fillRect(x - 0.75, y - 0.75, 1.5, 1.5);
    }
  }
}

function drawEdge(
  ctx: CanvasRenderingContext2D,
  edge: GraphEdge,
  graph: VisualGraph,
  snapshot: TimeSnapshot | null,
) {
  let isHot = false;
  let stroke = '#334155';
  let lineWidth = 1.6;

  if (edge.kind === 'fsm' && edge.fsmEdge && graph.fsm && snapshot) {
    const active = snapshot.activeFsmStates[graph.fsm.id];
    const lastTr = active?.lastTransition;
    if (lastTr && lastTr.from === edge.fsmEdge.from && lastTr.to === edge.fsmEdge.to) {
      isHot = lastTr.t === snapshot.time;
      stroke = isHot ? '#38bdf8' : '#818cf8';
      lineWidth = isHot ? 3 : 2.2;
    } else {
      stroke = '#475569';
    }
  } else if (edge.signalPath && snapshot) {
    const changed = snapshot.changedSignals.has(edge.signalPath);
    const procFired = edge.processId ? snapshot.firedProcesses.has(edge.processId) : false;
    isHot = changed || procFired;
    stroke = changed
      ? '#38bdf8'
      : procFired
        ? '#818cf8'
        : edge.kind === 'data_write'
          ? '#3b82f6'
          : '#334155';
    lineWidth = isHot ? 2.4 : 1.5;
  }

  ctx.save();
  if (isHot) {
    ctx.shadowColor = stroke;
    ctx.shadowBlur = 10;
  }
  ctx.strokeStyle = stroke;
  ctx.lineWidth = lineWidth;

  if (edge.kind === 'fsm') {
    if (edge.isSelfLoop) {
      const r = 24;
      const sx = edge.fromX + 54;
      const sy = edge.fromY - 24;
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0.3, Math.PI * 1.75);
      ctx.stroke();
      drawArrowHead(
        ctx,
        sx + r * Math.cos(Math.PI * 1.75),
        sy + r * Math.sin(Math.PI * 1.75),
        0.9,
        8,
        stroke,
      );
      ctx.restore();
      return;
    }
    const hw = 78;
    const hh = 32;
    const midX = (edge.fromX + edge.toX) / 2;
    const midY = (edge.fromY + edge.toY) / 2;
    const dx = edge.toX - edge.fromX;
    const dy = edge.toY - edge.fromY;
    const len = Math.max(1, Math.hypot(dx, dy));
    const nx = -dy / len;
    const ny = dx / len;
    const offset = edge.curveOffset ?? 18;
    const ctrlX = midX + nx * offset;
    const ctrlY = midY + ny * offset;

    const pStart = trimPointToBox(edge.fromX, edge.fromY, ctrlX, ctrlY, hw, hh);
    const pEnd = trimPointToBox(edge.toX, edge.toY, ctrlX, ctrlY, hw, hh);

    ctx.beginPath();
    ctx.moveTo(pStart.x, pStart.y);
    ctx.quadraticCurveTo(ctrlX, ctrlY, pEnd.x, pEnd.y);
    ctx.stroke();

    const angle = Math.atan2(pEnd.y - ctrlY, pEnd.x - ctrlX);
    drawArrowHead(ctx, pEnd.x, pEnd.y, angle, 9, stroke);

    if (edge.label) {
      const lx = 0.25 * pStart.x + 0.5 * ctrlX + 0.25 * pEnd.x;
      const ly = 0.25 * pStart.y + 0.5 * ctrlY + 0.25 * pEnd.y;
      ctx.shadowBlur = 0;
      ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      const txt = edge.label.length > 26 ? `${edge.label.slice(0, 24)}…` : edge.label;
      const tw = ctx.measureText(txt).width + 10;
      drawRoundedRect(ctx, lx - tw / 2, ly - 9, tw, 18, 5);
      ctx.fillStyle = isHot ? 'rgba(14, 165, 233, 0.25)' : 'rgba(15, 23, 42, 0.92)';
      ctx.fill();
      ctx.strokeStyle = isHot ? '#38bdf8' : '#334155';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = isHot ? '#e0f2fe' : '#cbd5e1';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(txt, lx, ly);
    }
    ctx.restore();
    return;
  }

  // Rounded-corner orthogonal polyline (used for hierarchy output return lanes)
  if (edge.waypoints && edge.waypoints.length >= 2) {
    const pts = edge.waypoints;
    const radius = 8;
    if (edge.isReturn && !isHot) {
      stroke = '#475569';
      ctx.strokeStyle = stroke;
    }
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length - 1; i++) {
      const prev = pts[i - 1];
      const curr = pts[i];
      const next = pts[i + 1];
      const d1 = Math.hypot(curr.x - prev.x, curr.y - prev.y);
      const d2 = Math.hypot(next.x - curr.x, next.y - curr.y);
      const r = Math.min(radius, d1 * 0.45, d2 * 0.45);
      if (r < 0.5) {
        ctx.lineTo(curr.x, curr.y);
        continue;
      }
      const xBefore = curr.x - ((curr.x - prev.x) / d1) * r;
      const yBefore = curr.y - ((curr.y - prev.y) / d1) * r;
      const xAfter = curr.x + ((next.x - curr.x) / d2) * r;
      const yAfter = curr.y + ((next.y - curr.y) / d2) * r;
      ctx.lineTo(xBefore, yBefore);
      ctx.quadraticCurveTo(curr.x, curr.y, xAfter, yAfter);
    }
    const last = pts[pts.length - 1];
    const prevLast = pts[pts.length - 2];
    ctx.lineTo(last.x, last.y);
    ctx.stroke();

    const arrowAngle = Math.atan2(last.y - prevLast.y, last.x - prevLast.x);
    drawArrowHead(ctx, last.x, last.y, arrowAngle, 7, stroke);

    // Subtle signal pill on the longest horizontal return leg
    if (edge.label && edge.isReturn) {
      let bestMid: { x: number; y: number } | null = null;
      let bestLen = 68;
      for (let i = 0; i < pts.length - 1; i++) {
        if (Math.abs(pts[i].y - pts[i + 1].y) < 0.5) {
          const segLen = Math.abs(pts[i + 1].x - pts[i].x);
          if (segLen > bestLen) {
            bestLen = segLen;
            bestMid = { x: (pts[i].x + pts[i + 1].x) / 2, y: pts[i].y };
          }
        }
      }
      if (bestMid) {
        ctx.shadowBlur = 0;
        ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        const txt = edge.label.length > 18 ? `${edge.label.slice(0, 16)}…` : edge.label;
        const tw = ctx.measureText(txt).width + 8;
        drawRoundedRect(ctx, bestMid.x - tw / 2, bestMid.y - 7.5, tw, 15, 4);
        ctx.fillStyle = isHot ? 'rgba(14, 165, 233, 0.25)' : 'rgba(15, 23, 42, 0.92)';
        ctx.fill();
        ctx.strokeStyle = isHot ? '#38bdf8' : '#334155';
        ctx.lineWidth = 0.9;
        ctx.stroke();
        ctx.fillStyle = isHot ? '#e0f2fe' : '#94a3b8';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(txt, bestMid.x, bestMid.y);
      }
    }
    ctx.restore();
    return;
  }

  // Smooth cubic Bezier for hierarchy & process dataflow
  const dx = edge.toX - edge.fromX;
  const bend = Math.max(36, Math.abs(dx) * 0.42);
  const c1x = edge.fromX + (edge.curveOffset ? -bend : bend);
  const c1y = edge.fromY + (edge.curveOffset ?? 0);
  const c2x = edge.toX - (edge.curveOffset ? -bend : bend);
  const c2y = edge.toY + (edge.curveOffset ?? 0);

  if (edge.curveOffset) {
    ctx.setLineDash([4, 3]);
  }
  ctx.beginPath();
  ctx.moveTo(edge.fromX, edge.fromY);
  ctx.bezierCurveTo(c1x, c1y, c2x, c2y, edge.toX, edge.toY);
  ctx.stroke();
  ctx.setLineDash([]);

  const arrowAngle = Math.atan2(edge.toY - c2y, edge.toX - c2x);
  drawArrowHead(ctx, edge.toX, edge.toY, arrowAngle, 7, stroke);
  ctx.restore();
}

function drawNode(
  ctx: CanvasRenderingContext2D,
  node: BoxNode,
  graph: VisualGraph,
  elaborated: ElaboratedDesign | null,
  snapshot: TimeSnapshot | null,
  radix: WaveformRadix,
  isHovered: boolean,
  isSelected: boolean,
) {
  ctx.save();

  if (node.kind === 'instance') {
    const borderColor = isSelected ? '#38bdf8' : isHovered ? '#7dd3fc' : '#334155';
    drawRoundedRect(ctx, node.x, node.y, node.w, node.h, 10);
    ctx.fillStyle = '#0f172a';
    ctx.fill();
    ctx.lineWidth = isSelected || isHovered ? 2 : 1.4;
    ctx.strokeStyle = borderColor;
    ctx.stroke();

    // Header bar
    drawRoundedRect(ctx, node.x, node.y, node.w, 36, 10);
    ctx.fillStyle = '#172554';
    ctx.fill();
    ctx.fillRect(node.x, node.y + 26, node.w, 10);

    ctx.fillStyle = '#f8fafc';
    ctx.font = '700 12.5px Inter, -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(node.title, node.x + 12, node.y + 14);

    ctx.fillStyle = '#7dd3fc';
    ctx.font = '500 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(node.subtitle ?? '', node.x + 12, node.y + 28);

    if (node.badge) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = '500 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'right';
      ctx.fillText(node.badge, node.x + node.w - 10, node.y + 18);
    }

    // Ports with live 4-state values
    if (node.ports) {
      for (const pp of node.ports) {
        const isLeft = pp.x === node.x;
        const bits = snapshot?.values[pp.port.signalPath];
        const sig = elaborated?.signalMap[pp.port.signalPath];
        const changed = snapshot?.changedSignals.has(pp.port.signalPath) ?? false;
        const valColor = colorForBits(bits);
        const valTxt = bits ? formatBitsWithEnum(bits, radix, sig?.enumLabels, sig?.signed) : '?';

        // Pin dot
        ctx.beginPath();
        ctx.arc(pp.x, pp.y, changed ? 5 : 4, 0, Math.PI * 2);
        ctx.fillStyle = valColor;
        ctx.fill();
        if (changed) {
          ctx.strokeStyle = '#e0f2fe';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }

        // Port label + live value
        ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textAlign = isLeft ? 'left' : 'right';
        ctx.fillStyle = '#cbd5e1';
        ctx.fillText(pp.port.name, isLeft ? pp.x + 9 : pp.x - 9, pp.y);

        ctx.fillStyle = valColor;
        ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        const valX = isLeft ? pp.x + node.w * 0.48 : pp.x - node.w * 0.48;
        ctx.textAlign = isLeft ? 'right' : 'left';
        ctx.fillText(valTxt.slice(0, 10), valX, pp.y);
      }
    }
    ctx.restore();
    return;
  }

  if (node.kind === 'process') {
    const fired = node.processId ? (snapshot?.firedProcesses.has(node.processId) ?? false) : false;
    const accent =
      node.processKind === 'always_ff'
        ? '#38bdf8'
        : node.processKind === 'always_comb'
          ? '#a855f7'
          : node.processKind === 'assign'
            ? '#22c55e'
            : '#f59e0b';

    if (fired) {
      ctx.shadowColor = accent;
      ctx.shadowBlur = 16;
    }
    drawRoundedRect(ctx, node.x, node.y, node.w, node.h, 10);
    ctx.fillStyle = fired ? '#16243d' : '#0f172a';
    ctx.fill();
    ctx.lineWidth = fired || isSelected ? 2.2 : 1.4;
    ctx.strokeStyle = fired ? accent : isHovered ? '#94a3b8' : '#334155';
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Left accent strip
    drawRoundedRect(ctx, node.x, node.y, 6, node.h, 3);
    ctx.fillStyle = accent;
    ctx.fill();

    // Badge
    if (node.badge) {
      drawRoundedRect(ctx, node.x + node.w - 50, node.y + 8, 40, 18, 5);
      ctx.fillStyle = fired ? accent : 'rgba(51, 65, 85, 0.7)';
      ctx.fill();
      ctx.fillStyle = fired ? '#070b14' : '#e2e8f0';
      ctx.font = '800 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(node.badge, node.x + node.w - 30, node.y + 17);
    }

    ctx.fillStyle = '#f8fafc';
    ctx.font = '700 11.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const title = node.title.length > 26 ? `${node.title.slice(0, 24)}…` : node.title;
    ctx.fillText(title, node.x + 14, node.y + 24);

    ctx.fillStyle = fired ? accent : '#94a3b8';
    ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(
      fired ? '● FIRED AT CURRENT TIME' : (node.subtitle ?? ''),
      node.x + 14,
      node.y + 46,
    );
    ctx.restore();
    return;
  }

  if (node.kind === 'signal') {
    const bits = node.signalPath ? snapshot?.values[node.signalPath] : undefined;
    const sig = node.signalPath ? elaborated?.signalMap[node.signalPath] : undefined;
    const changed = node.signalPath
      ? (snapshot?.changedSignals.has(node.signalPath) ?? false)
      : false;
    const valColor = colorForBits(bits);
    const valText = bits ? formatBitsWithEnum(bits, radix, sig?.enumLabels, sig?.signed) : 'X';

    if (changed) {
      ctx.shadowColor = '#38bdf8';
      ctx.shadowBlur = 14;
    }
    drawRoundedRect(ctx, node.x, node.y, node.w, node.h, 8);
    ctx.fillStyle = changed ? '#112238' : '#0f172a';
    ctx.fill();
    ctx.lineWidth = changed || isSelected ? 2 : 1.3;
    ctx.strokeStyle = changed ? '#38bdf8' : isHovered ? '#7dd3fc' : '#334155';
    ctx.stroke();
    ctx.shadowBlur = 0;

    ctx.fillStyle = '#f1f5f9';
    ctx.font = '700 11.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(node.title, node.x + 10, node.y + 16);

    ctx.fillStyle = '#64748b';
    ctx.font = '500 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(`${node.badge ?? ''} ${node.subtitle ?? ''}`, node.x + 10, node.y + 34);

    // Value pill on right
    const valDisplay = valText.length > 11 ? `${valText.slice(0, 10)}…` : valText;
    ctx.font = '700 11px ui-monospace, SFMono-Regular, Menlo, monospace';
    const vw = Math.max(36, ctx.measureText(valDisplay).width + 12);
    drawRoundedRect(ctx, node.x + node.w - vw - 8, node.y + 12, vw, 24, 6);
    ctx.fillStyle = 'rgba(2, 6, 23, 0.75)';
    ctx.fill();
    ctx.strokeStyle = valColor;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = valColor;
    ctx.textAlign = 'center';
    ctx.fillText(valDisplay, node.x + node.w - vw / 2 - 8, node.y + 24);
    ctx.restore();
    return;
  }

  // FSM State Node
  const activeInfo = graph.fsm && snapshot ? snapshot.activeFsmStates[graph.fsm.id] : undefined;
  const isActive = activeInfo?.stateLabel === node.title;

  if (isActive) {
    ctx.shadowColor = '#38bdf8';
    ctx.shadowBlur = 22;
  }
  drawRoundedRect(ctx, node.x, node.y, node.w, node.h, 28);
  ctx.fillStyle = isActive ? '#0c4a6e' : '#0f172a';
  ctx.fill();
  ctx.lineWidth = isActive ? 3 : isHovered || isSelected ? 2 : 1.5;
  ctx.strokeStyle = isActive ? '#38bdf8' : node.fsmState?.isReset ? '#818cf8' : '#475569';
  ctx.stroke();
  ctx.shadowBlur = 0;

  if (node.fsmState?.isReset) {
    drawRoundedRect(ctx, node.x + 4, node.y + 4, node.w - 8, node.h - 8, 24);
    ctx.strokeStyle = isActive ? 'rgba(186, 230, 253, 0.55)' : 'rgba(129, 140, 248, 0.45)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  ctx.fillStyle = isActive ? '#ffffff' : '#f1f5f9';
  ctx.font = '700 12px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(node.title, node.x + node.w / 2, node.y + 22);

  ctx.fillStyle = isActive ? '#bae6fd' : '#94a3b8';
  ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(
    isActive ? `ACTIVE · ${node.subtitle ?? ''}` : (node.subtitle ?? ''),
    node.x + node.w / 2,
    node.y + 40,
  );
  ctx.restore();
}

export function renderVisualizerCanvas({
  ctx,
  width,
  height,
  vp,
  graph,
  elaborated,
  snapshot,
  radix,
  hoveredNodeId,
  selectedNodeId,
}: RenderVisualizerOptions) {
  ctx.save();
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#070b14';
  ctx.fillRect(0, 0, width, height);

  drawDotGrid(ctx, width, height, vp);

  if (graph.nodes.length === 0) {
    ctx.fillStyle = '#94a3b8';
    ctx.font = '600 13px Inter, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      graph.emptyReason ?? 'シミュレーションを実行すると可視化が表示されます',
      width / 2,
      height / 2,
    );
    ctx.restore();
    return;
  }

  ctx.translate(vp.x, vp.y);
  ctx.scale(vp.zoom, vp.zoom);

  for (const edge of graph.edges) {
    drawEdge(ctx, edge, graph, snapshot);
  }

  for (const node of graph.nodes) {
    drawNode(
      ctx,
      node,
      graph,
      elaborated,
      snapshot,
      radix,
      hoveredNodeId === node.id,
      selectedNodeId === node.id,
    );
  }

  ctx.restore();
}
