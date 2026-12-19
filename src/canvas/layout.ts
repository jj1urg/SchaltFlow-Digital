import type {
  ElaboratedDesign,
  ElaboratedPort,
  ElaboratedProcess,
  ElaboratedSignal,
  FsmGraph,
  FsmStateNode,
  FsmTransitionEdge,
  HierarchyInstance,
  Point,
  VisualizerView,
} from '../core/types';

export interface BoxNode {
  id: string;
  kind: 'instance' | 'process' | 'signal' | 'fsm_state';
  x: number;
  y: number;
  w: number;
  h: number;
  title: string;
  subtitle?: string;
  badge?: string;
  signalPath?: string;
  instancePath?: string;
  processId?: string;
  processKind?: ElaboratedProcess['kind'];
  signalKind?: ElaboratedSignal['kind'];
  ports?: { port: ElaboratedPort; x: number; y: number }[];
  fsmState?: FsmStateNode;
}

export interface GraphEdge {
  id: string;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  kind: 'hier' | 'data_read' | 'data_write' | 'fsm';
  label?: string;
  signalPath?: string;
  processId?: string;
  fsmEdge?: FsmTransitionEdge;
  curveOffset?: number;
  isSelfLoop?: boolean;
}

export interface VisualGraph {
  view: VisualizerView;
  nodes: BoxNode[];
  edges: GraphEdge[];
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  fsm?: FsmGraph;
  emptyReason?: string;
}

function computeBounds(nodes: BoxNode[]): VisualGraph['bounds'] {
  if (nodes.length === 0) {
    return { minX: 0, minY: 0, maxX: 600, maxY: 400 };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x - 40);
    minY = Math.min(minY, n.y - 40);
    maxX = Math.max(maxX, n.x + n.w + 40);
    maxY = Math.max(maxY, n.y + n.h + 40);
  }
  return { minX, minY, maxX, maxY };
}

export function buildHierarchyLayout(elab: ElaboratedDesign): VisualGraph {
  const nodes: BoxNode[] = [];
  const edges: GraphEdge[] = [];
  if (elab.instances.length === 0) {
    return {
      view: 'hierarchy',
      nodes,
      edges,
      bounds: computeBounds(nodes),
      emptyReason: 'モジュール階層がありません',
    };
  }

  // Group instances by tree depth
  const depthMap = new Map<string, number>();
  const levels: HierarchyInstance[][] = [];
  const visit = (path: string, depth: number) => {
    const inst = elab.instanceMap[path];
    if (!inst) return;
    depthMap.set(path, depth);
    if (!levels[depth]) levels[depth] = [];
    levels[depth].push(inst);
    for (const c of inst.children) visit(c, depth + 1);
  };
  visit(elab.rootPath, 0);

  const nodeByPath = new Map<string, BoxNode>();
  const colGap = 330;
  const rowGap = 36;

  levels.forEach((levelInsts, depth) => {
    let curY = 40;
    const x = 40 + depth * colGap;
    for (const inst of levelInsts) {
      const inPorts = inst.ports.filter((p) => p.direction === 'input' || p.direction === 'inout');
      const outPorts = inst.ports.filter((p) => p.direction === 'output');
      const maxRows = Math.max(inPorts.length, outPorts.length, 1);
      const w = 240;
      const h = Math.max(92, 54 + maxRows * 24 + 14);

      const portPositions: { port: ElaboratedPort; x: number; y: number }[] = [];
      inPorts.forEach((p, idx) => {
        portPositions.push({ port: p, x, y: curY + 56 + idx * 24 });
      });
      outPorts.forEach((p, idx) => {
        portPositions.push({ port: p, x: x + w, y: curY + 56 + idx * 24 });
      });

      const paramKeys = Object.keys(inst.params);
      const paramHint =
        paramKeys.length > 0
          ? paramKeys
              .slice(0, 2)
              .map((k) => `${k}=${inst.params[k]}`)
              .join(', ')
          : undefined;

      const box: BoxNode = {
        id: `inst:${inst.path}`,
        kind: 'instance',
        x,
        y: curY,
        w,
        h,
        title: inst.instanceName,
        subtitle: inst.moduleName,
        badge: paramHint,
        instancePath: inst.path,
        ports: portPositions,
      };
      nodes.push(box);
      nodeByPath.set(inst.path, box);
      curY += h + rowGap;
    }
  });

  // Connect parent instance -> child instance ports
  for (const inst of elab.instances) {
    if (!inst.parentPath) continue;
    const parentBox = nodeByPath.get(inst.parentPath);
    const childBox = nodeByPath.get(inst.path);
    if (!parentBox || !childBox) continue;

    if (childBox.ports && childBox.ports.length > 0) {
      childBox.ports.forEach((pp, idx) => {
        const py = parentBox.y + 50 + Math.min(parentBox.h - 62, idx * 18);
        edges.push({
          id: `he:${inst.path}:${pp.port.name}`,
          fromX: parentBox.x + parentBox.w,
          fromY: py,
          toX: pp.x,
          toY: pp.y,
          kind: 'hier',
          label: pp.port.connectedExpr || pp.port.name,
          signalPath: pp.port.signalPath,
        });
      });
    } else {
      edges.push({
        id: `he:${inst.path}:link`,
        fromX: parentBox.x + parentBox.w,
        fromY: parentBox.y + parentBox.h / 2,
        toX: childBox.x,
        toY: childBox.y + childBox.h / 2,
        kind: 'hier',
      });
    }
  }

  return {
    view: 'hierarchy',
    nodes,
    edges,
    bounds: computeBounds(nodes),
  };
}

export function buildProcessRegisterLayout(elab: ElaboratedDesign, scopePath: string): VisualGraph {
  const nodes: BoxNode[] = [];
  const edges: GraphEdge[] = [];

  const scopeSignals = elab.signals.filter((s) => s.instancePath === scopePath);
  const scopeProcs = elab.processes.filter((p) => p.instancePath === scopePath);

  if (scopeSignals.length === 0 && scopeProcs.length === 0) {
    return {
      view: 'process',
      nodes,
      edges,
      bounds: computeBounds(nodes),
      emptyReason: 'このスコープにプロセス・信号がありません',
    };
  }

  // Classify signals into 3 clean columns:
  // Col 0: Input Ports & Unwritten Source Signals
  // Col 1: Processes (always_ff / always_comb / assign / initial)
  // Col 2: Registers, Wires, Memories & Output Ports
  const writtenSet = new Set<string>();
  for (const p of scopeProcs) {
    for (const w of p.writes) writtenSet.add(w);
  }

  const leftSigs: ElaboratedSignal[] = [];
  const rightSigs: ElaboratedSignal[] = [];

  for (const s of scopeSignals) {
    if (s.kind === 'port_in' || (!writtenSet.has(s.path) && s.kind !== 'port_out')) {
      leftSigs.push(s);
    } else {
      rightSigs.push(s);
    }
  }

  const nodeById = new Map<string, BoxNode>();
  const sigW = 196;
  const sigH = 48;
  const sigGap = 16;

  // Column 0: Inputs
  leftSigs.forEach((s, idx) => {
    const box: BoxNode = {
      id: `sig:${s.path}`,
      kind: 'signal',
      x: 40,
      y: 44 + idx * (sigH + sigGap),
      w: sigW,
      h: sigH,
      title: s.name,
      subtitle: s.width > 1 ? `[${s.width - 1}:0]` : '1-bit',
      badge: s.kind === 'port_in' ? 'IN' : s.kind.toUpperCase(),
      signalPath: s.path,
      signalKind: s.kind,
    };
    nodes.push(box);
    nodeById.set(box.id, box);
  });

  // Column 1: Processes
  const procW = 248;
  const procH = 66;
  const procGap = 24;
  const procX = leftSigs.length > 0 ? 330 : 60;

  scopeProcs.forEach((p, idx) => {
    const box: BoxNode = {
      id: `proc:${p.id}`,
      kind: 'process',
      x: procX,
      y: 44 + idx * (procH + procGap),
      w: procW,
      h: procH,
      title: p.label,
      subtitle: `R:${p.reads.length}  W:${p.writes.length}`,
      badge:
        p.kind === 'always_ff'
          ? 'FF'
          : p.kind === 'always_comb'
            ? 'COMB'
            : p.kind === 'assign'
              ? 'CONT'
              : p.kind === 'initial'
                ? 'TB'
                : 'PROC',
      processId: p.id,
      processKind: p.kind,
    };
    nodes.push(box);
    nodeById.set(box.id, box);
  });

  // Column 2: Driven Registers & Outputs
  const rightX = procX + procW + 100;
  rightSigs.forEach((s, idx) => {
    const box: BoxNode = {
      id: `sig:${s.path}`,
      kind: 'signal',
      x: rightX,
      y: 44 + idx * (sigH + sigGap),
      w: sigW,
      h: sigH,
      title: s.name,
      subtitle:
        s.enumTypeName ??
        (s.memDepth
          ? `[${s.width - 1}:0]×${s.memDepth}`
          : s.width > 1
            ? `[${s.width - 1}:0]`
            : '1-bit'),
      badge:
        s.kind === 'port_out'
          ? 'OUT'
          : s.kind === 'mem'
            ? 'MEM'
            : s.kind === 'wire'
              ? 'WIRE'
              : 'REG',
      signalPath: s.path,
      signalKind: s.kind,
    };
    nodes.push(box);
    nodeById.set(box.id, box);
  });

  // Edges: Signal -> Process (read) and Process -> Signal (write)
  for (const p of scopeProcs) {
    const pNode = nodeById.get(`proc:${p.id}`);
    if (!pNode) continue;

    for (const rPath of p.reads) {
      const sNode = nodeById.get(`sig:${rPath}`);
      if (!sNode) continue;
      const fromRight = sNode.x > pNode.x;
      edges.push({
        id: `rd:${p.id}:${rPath}`,
        fromX: fromRight ? sNode.x : sNode.x + sNode.w,
        fromY: sNode.y + sNode.h / 2,
        toX: fromRight ? pNode.x + pNode.w : pNode.x,
        toY: pNode.y + pNode.h * 0.35,
        kind: 'data_read',
        signalPath: rPath,
        processId: p.id,
        curveOffset: fromRight ? 42 : 0,
      });
    }

    for (const wPath of p.writes) {
      const sNode = nodeById.get(`sig:${wPath}`);
      if (!sNode) continue;
      edges.push({
        id: `wr:${p.id}:${wPath}`,
        fromX: pNode.x + pNode.w,
        fromY: pNode.y + pNode.h * 0.65,
        toX: sNode.x,
        toY: sNode.y + sNode.h / 2,
        kind: 'data_write',
        signalPath: wPath,
        processId: p.id,
      });
    }
  }

  return {
    view: 'process',
    nodes,
    edges,
    bounds: computeBounds(nodes),
  };
}

export function buildFsmLayout(fsm: FsmGraph | undefined): VisualGraph {
  const nodes: BoxNode[] = [];
  const edges: GraphEdge[] = [];
  if (!fsm || fsm.states.length === 0) {
    return {
      view: 'fsm',
      nodes,
      edges,
      bounds: computeBounds(nodes),
      emptyReason: 'このプロジェクトでは FSM (state レジスタ + case 遷移) が検出されませんでした',
    };
  }

  const count = fsm.states.length;
  const radiusX = Math.max(175, count * 46);
  const radiusY = Math.max(135, count * 34);
  const cx = radiusX + 120;
  const cy = radiusY + 100;
  const nodeW = 148;
  const nodeH = 56;

  const nodeByLabel = new Map<string, BoxNode>();
  fsm.states.forEach((st, idx) => {
    const angle = -Math.PI / 2 + (idx / count) * Math.PI * 2;
    const x = cx + Math.cos(angle) * radiusX - nodeW / 2;
    const y = cy + Math.sin(angle) * radiusY - nodeH / 2;
    const box: BoxNode = {
      id: `fsm:${st.id}`,
      kind: 'fsm_state',
      x,
      y,
      w: nodeW,
      h: nodeH,
      title: st.label,
      subtitle: `${st.bits.length}'b${st.bits}`,
      badge: st.isReset ? 'RESET' : undefined,
      signalPath: fsm.stateSignalPath,
      fsmState: st,
    };
    nodes.push(box);
    nodeByLabel.set(st.label, box);
  });

  // Detect reciprocal edge pairs so we curve them apart cleanly
  const pairSet = new Set(fsm.transitions.map((t) => `${t.from}->${t.to}`));

  for (const tr of fsm.transitions) {
    const src = nodeByLabel.get(tr.from);
    const dst = nodeByLabel.get(tr.to);
    if (!src || !dst) continue;

    const isSelf = tr.from === tr.to;
    const hasReverse = !isSelf && pairSet.has(`${tr.to}->${tr.from}`);

    edges.push({
      id: `fe:${tr.id}`,
      fromX: src.x + src.w / 2,
      fromY: src.y + src.h / 2,
      toX: dst.x + dst.w / 2,
      toY: dst.y + dst.h / 2,
      kind: 'fsm',
      label: tr.condition === 'always' ? '' : tr.condition,
      fsmEdge: tr,
      curveOffset: isSelf ? 48 : hasReverse ? 34 : 18,
      isSelfLoop: isSelf,
    });
  }

  return {
    view: 'fsm',
    nodes,
    edges,
    bounds: computeBounds(nodes),
    fsm,
  };
}

export function hitTestVisualNode(worldPt: Point, graph: VisualGraph): BoxNode | null {
  for (let i = graph.nodes.length - 1; i >= 0; i--) {
    const n = graph.nodes[i];
    if (worldPt.x >= n.x && worldPt.x <= n.x + n.w && worldPt.y >= n.y && worldPt.y <= n.y + n.h) {
      return n;
    }
  }
  return null;
}
