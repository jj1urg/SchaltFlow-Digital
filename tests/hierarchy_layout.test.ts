import { describe, expect, it } from 'vitest';
import { buildHierarchyLayout, type BoxNode, type GraphEdge } from '../src/canvas/layout';
import { DIGITAL_SAMPLES } from '../src/core/samples';
import { runSimulation } from '../src/core/simulator';

/**
 * Returns true if the axis-aligned segment `(x1,y1)-(x2,y2)` strictly enters
 * the interior of `box` (shrunk by `eps` so touching the box boundary at a pin is allowed).
 */
function segmentCrossesBoxInterior(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  box: BoxNode,
  eps = 1,
): boolean {
  const left = box.x + eps;
  const right = box.x + box.w - eps;
  const top = box.y + eps;
  const bottom = box.y + box.h - eps;

  const minX = Math.min(x1, x2);
  const maxX = Math.max(x1, x2);
  const minY = Math.min(y1, y2);
  const maxY = Math.max(y1, y2);

  if (maxX <= left || minX >= right || maxY <= top || minY >= bottom) {
    return false;
  }

  // Horizontal segment
  if (Math.abs(y1 - y2) < 0.01) {
    return y1 > top && y1 < bottom && maxX > left && minX < right;
  }
  // Vertical segment
  if (Math.abs(x1 - x2) < 0.01) {
    return x1 > left && x1 < right && maxY > top && minY < bottom;
  }
  // Diagonal / non-orthogonal fallback: sample along segment
  for (let i = 1; i < 20; i++) {
    const t = i / 20;
    const px = x1 + (x2 - x1) * t;
    const py = y1 + (y2 - y1) * t;
    if (px > left && px < right && py > top && py < bottom) return true;
  }
  return false;
}

function edgeCrossesAnyBox(edge: GraphEdge, boxes: BoxNode[]): boolean {
  const pts =
    edge.waypoints && edge.waypoints.length >= 2
      ? edge.waypoints
      : [
          { x: edge.fromX, y: edge.fromY },
          { x: edge.toX, y: edge.toY },
        ];
  for (let i = 0; i < pts.length - 1; i++) {
    for (const box of boxes) {
      if (segmentCrossesBoxInterior(pts[i].x, pts[i].y, pts[i + 1].x, pts[i + 1].y, box)) {
        return true;
      }
    }
  }
  return false;
}

describe('SchaltFlow Digital — Hierarchy Block Diagram Routing (4-bit Pipeline ALU)', () => {
  it('routes child output ports back to their immediate parent without crossing any module box', () => {
    const aluSample = DIGITAL_SAMPLES.find((s) => s.id === 'alu_pipeline')!;
    const sim = runSimulation(aluSample.files, { topModule: aluSample.topModule, maxTime: 50 });
    expect(sim.ok).toBe(true);
    const graph = buildHierarchyLayout(sim.elaborated!);

    const tbBox = graph.nodes.find((n) => n.instancePath === 'tb_alu_pipe')!;
    const pipeBox = graph.nodes.find((n) => n.instancePath === 'tb_alu_pipe.u_pipe')!;
    const aluBox = graph.nodes.find((n) => n.instancePath === 'tb_alu_pipe.u_pipe.u_alu')!;
    expect(tbBox).toBeDefined();
    expect(pipeBox).toBeDefined();
    expect(aluBox).toBeDefined();

    // u_alu outputs (y, zero) must flow FROM u_alu right edge TO u_pipe right edge (NOT tb_alu_pipe!)
    for (const portName of ['y', 'zero']) {
      const edge = graph.edges.find((e) => e.id === `he:tb_alu_pipe.u_pipe.u_alu:${portName}`);
      expect(edge).toBeDefined();
      expect(edge!.fromX).toBe(aluBox.x + aluBox.w);
      expect(edge!.toX).toBe(pipeBox.x + pipeBox.w);
      expect(edge!.waypoints && edge!.waypoints.length).toBeGreaterThanOrEqual(4);
      // Every waypoint of u_alu's return wire stays strictly to the right of u_pipe's left edge
      // (never reaches across u_pipe toward tb_alu_pipe)
      for (const pt of edge!.waypoints!) {
        expect(pt.x).toBeGreaterThanOrEqual(pipeBox.x + pipeBox.w);
      }
    }

    // u_pipe outputs (result_o, zero_o) must flow FROM u_pipe right edge TO tb_alu_pipe right edge
    for (const portName of ['result_o', 'zero_o']) {
      const edge = graph.edges.find((e) => e.id === `he:tb_alu_pipe.u_pipe:${portName}`);
      expect(edge).toBeDefined();
      expect(edge!.fromX).toBe(pipeBox.x + pipeBox.w);
      expect(edge!.toX).toBe(tbBox.x + tbBox.w);
      expect(edge!.waypoints && edge!.waypoints.length).toBeGreaterThanOrEqual(4);
    }

    // NO hierarchy edge may cross through the interior of ANY instance box
    for (const edge of graph.edges) {
      expect(edgeCrossesAnyBox(edge, graph.nodes)).toBe(false);
    }

    // Graph bounds must enclose all edge waypoints so Fit-to-View never clips return lanes
    for (const edge of graph.edges) {
      for (const pt of edge.waypoints ?? []) {
        expect(pt.x).toBeGreaterThanOrEqual(graph.bounds.minX);
        expect(pt.x).toBeLessThanOrEqual(graph.bounds.maxX);
        expect(pt.y).toBeGreaterThanOrEqual(graph.bounds.minY);
        expect(pt.y).toBeLessThanOrEqual(graph.bounds.maxY);
      }
    }
  });
});
