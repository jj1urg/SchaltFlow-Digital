import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Cpu,
  GitBranch,
  Layers,
  Maximize2,
  Mouse,
  Sparkles,
  Touchpad,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  BoxNode,
  buildFsmLayout,
  buildHierarchyLayout,
  buildProcessRegisterLayout,
  hitTestVisualNode,
} from '../canvas/layout';
import { renderVisualizerCanvas } from '../canvas/renderer';
import {
  computeTouchPanVelocity,
  computeWheelPanVelocity,
  PanSample,
  screenToWorld,
  stepInertiaVelocity,
  Viewport,
  WheelPanSample,
} from '../canvas/viewport';
import { formatBitsWithEnum, formatGroupedBinary } from '../core/logic4';
import { classifyWheelGesture } from '../core/wheelInput';
import type {
  ElaboratedDesign,
  InputMode,
  TimeSnapshot,
  VisualizerView,
  WaveformRadix,
} from '../core/types';

interface VisualizerCanvasProps {
  elaborated: ElaboratedDesign | null;
  snapshot: TimeSnapshot | null;
  view: VisualizerView;
  onChangeView: (view: VisualizerView) => void;
  scopePath: string;
  onChangeScopePath: (path: string) => void;
  selectedFsmId: string;
  onChangeFsmId: (id: string) => void;
  inputMode: InputMode;
  onChangeInputMode: (mode: InputMode) => void;
  radix: WaveformRadix;
  onToggleWatchSignal: (path: string) => void;
}

const INPUT_MODE_CYCLE: InputMode[] = ['auto', 'trackpad', 'mouse'];
const INPUT_MODE_LABEL: Record<InputMode, string> = {
  auto: '自動',
  trackpad: 'トラックパッド',
  mouse: 'マウス',
};

export const VisualizerCanvas: React.FC<VisualizerCanvasProps> = ({
  elaborated,
  snapshot,
  view,
  onChangeView,
  scopePath,
  onChangeScopePath,
  selectedFsmId,
  onChangeFsmId,
  inputMode,
  onChangeInputMode,
  radix,
  onToggleWatchSignal,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [vp, setVp] = useState<Viewport>({ x: 40, y: 40, zoom: 1 });
  const vpRef = useRef<Viewport>(vp);
  const [hoveredNode, setHoveredNode] = useState<BoxNode | null>(null);
  const [selectedNode, setSelectedNode] = useState<BoxNode | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const activeFsm = useMemo(() => {
    if (!elaborated || elaborated.fsms.length === 0) return undefined;
    return elaborated.fsms.find((f) => f.id === selectedFsmId) ?? elaborated.fsms[0];
  }, [elaborated, selectedFsmId]);

  const graph = useMemo(() => {
    if (!elaborated) {
      return {
        view,
        nodes: [],
        edges: [],
        bounds: { minX: 0, minY: 0, maxX: 600, maxY: 400 },
        emptyReason: '「実行」を押すと 3 ビュー可視化が生成されます',
      };
    }
    if (view === 'hierarchy') return buildHierarchyLayout(elaborated);
    if (view === 'process')
      return buildProcessRegisterLayout(elaborated, scopePath || elaborated.rootPath);
    return buildFsmLayout(activeFsm);
  }, [elaborated, view, scopePath, activeFsm]);

  const renderStateRef = useRef({
    graph,
    elaborated,
    snapshot,
    radix,
    hoveredId: hoveredNode?.id ?? null,
    selectedId: selectedNode?.id ?? null,
    inputMode,
  });
  renderStateRef.current = {
    graph,
    elaborated,
    snapshot,
    radix,
    hoveredId: hoveredNode?.id ?? null,
    selectedId: selectedNode?.id ?? null,
    inputMode,
  };

  const drawNow = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const rect = container.getBoundingClientRect();
    const w = Math.max(1, Math.ceil(rect.width));
    const h = Math.max(1, Math.ceil(rect.height));
    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const rs = renderStateRef.current;
    renderVisualizerCanvas({
      ctx,
      width: w,
      height: h,
      vp: vpRef.current,
      graph: rs.graph,
      elaborated: rs.elaborated,
      snapshot: rs.snapshot,
      radix: rs.radix,
      hoveredNodeId: rs.hoveredId,
      selectedNodeId: rs.selectedId,
    });
  }, []);

  const stopInertiaRef = useRef<() => void>(() => undefined);

  const setVpSynced = useCallback(
    (next: Viewport) => {
      vpRef.current = next;
      setVp(next);
      drawNow();
    },
    [drawNow],
  );

  const fitToView = useCallback(() => {
    stopInertiaRef.current();
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const w = Math.max(200, rect.width);
    const h = Math.max(160, rect.height);
    const { minX, minY, maxX, maxY } = graph.bounds;
    const cw = Math.max(120, maxX - minX);
    const ch = Math.max(120, maxY - minY);
    const padTop = 58;
    const padSide = 44;
    const zoom = Math.max(
      0.32,
      Math.min(1.45, Math.min((w - padSide * 2) / cw, (h - padTop - 48) / ch)),
    );
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    setVpSynced({
      x: w / 2 - cx * zoom,
      y: (h + padTop - 24) / 2 - cy * zoom,
      zoom,
    });
  }, [graph.bounds, setVpSynced]);

  // Auto-fit when switching view/scope/fsm or new design elaborated
  const layoutKey = `${view}:${scopePath}:${activeFsm?.id ?? ''}:${graph.nodes.length}`;
  const prevLayoutKeyRef = useRef<string>('');
  useEffect(() => {
    if (prevLayoutKeyRef.current !== layoutKey) {
      prevLayoutKeyRef.current = layoutKey;
      setSelectedNode(null);
      setHoveredNode(null);
      fitToView();
    }
  }, [layoutKey, fitToView]);

  // Redraw whenever snapshot, graph, hover, selection, or radix changes
  useEffect(() => {
    drawNow();
  }, [drawNow, graph, snapshot, radix, hoveredNode, selectedNode, vp]);

  // ResizeObserver for crisp 1:1 HiDPI canvas on pane resize
  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => drawNow());
    ro.observe(container);
    return () => ro.disconnect();
  }, [drawNow]);

  // Unified native wheel (trackpad/mouse adaptive inertia) + touch (1-finger pan + 2-finger pinch zoom)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let wheelSamples: WheelPanSample[] = [];
    let wheelInertiaTimer: number | null = null;
    let inertiaRaf: number | null = null;
    let vpRaf: number | null = null;
    let pendingVp: Viewport | null = null;
    let lastTrackpadTs = 0;

    const scheduleVpUpdate = (updater: (cur: Viewport) => Viewport) => {
      const next = updater(pendingVp ?? vpRef.current);
      pendingVp = next;
      vpRef.current = next;
      if (vpRaf === null) {
        vpRaf = window.requestAnimationFrame(() => {
          vpRaf = null;
          if (pendingVp) {
            setVp(pendingVp);
            pendingVp = null;
          }
          drawNow();
        });
      }
    };

    const clearWheelInertia = () => {
      if (wheelInertiaTimer !== null) {
        window.clearTimeout(wheelInertiaTimer);
        wheelInertiaTimer = null;
      }
      wheelSamples = [];
    };

    const stopInertia = (sync = true) => {
      if (inertiaRaf !== null) {
        window.cancelAnimationFrame(inertiaRaf);
        inertiaRaf = null;
        if (sync) setVp(vpRef.current);
      }
    };
    stopInertiaRef.current = () => {
      clearWheelInertia();
      stopInertia(true);
    };

    const startInertia = (initVx: number, initVy: number) => {
      stopInertia(false);
      let vx = initVx;
      let vy = initVy;
      let lastT = performance.now();
      const tick = (now: number) => {
        const step = stepInertiaVelocity(vx, vy, now - lastT);
        lastT = now;
        vx = step.vx;
        vy = step.vy;
        if (Math.abs(step.dx) > 0.01 || Math.abs(step.dy) > 0.01) {
          const prev = vpRef.current;
          vpRef.current = { x: prev.x + step.dx, y: prev.y + step.dy, zoom: prev.zoom };
          drawNow();
        }
        if (step.active) {
          inertiaRaf = window.requestAnimationFrame(tick);
        } else {
          inertiaRaf = null;
          setVp(vpRef.current);
        }
      };
      inertiaRaf = window.requestAnimationFrame(tick);
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      stopInertia(false);
      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const mode = renderStateRef.current.inputMode;
      const now = performance.now();

      const gesture = classifyWheelGesture({
        mode,
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        deltaMode: e.deltaMode,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        shiftKey: e.shiftKey,
        now,
        lastTrackpadTs,
      });
      lastTrackpadTs = gesture.nextLastTrackpadTs;

      if (gesture.action === 'zoom') {
        clearWheelInertia();
        const factor = gesture.zoomFactor ?? 1;
        scheduleVpUpdate((cur) => {
          const nextZoom = Math.max(0.22, Math.min(3.5, cur.zoom * factor));
          const ratio = nextZoom / cur.zoom;
          return {
            x: sx - (sx - cur.x) * ratio,
            y: sy - (sy - cur.y) * ratio,
            zoom: nextZoom,
          };
        });
      } else {
        const dx = gesture.panDx ?? -e.deltaX;
        const dy = gesture.panDy ?? -e.deltaY;
        wheelSamples.push({ dx, dy, t: now });
        if (wheelSamples.length > 10) wheelSamples.shift();
        scheduleVpUpdate((cur) => ({ ...cur, x: cur.x + dx, y: cur.y + dy }));

        if (wheelInertiaTimer !== null) window.clearTimeout(wheelInertiaTimer);
        wheelInertiaTimer = window.setTimeout(() => {
          const vel = computeWheelPanVelocity(wheelSamples, performance.now());
          wheelSamples = [];
          if (Math.hypot(vel.x, vel.y) > 0.05) startInertia(vel.x, vel.y);
        }, 42);
      }
    };

    const onGesture = (e: Event) => e.preventDefault();

    // Touch: 1-finger pan with inertia, 2-finger pinch-zoom + midpoint pan, tap to select/drill
    let pinch: { dist: number; cx: number; cy: number } | null = null;
    let single: {
      startX: number;
      startY: number;
      lastX: number;
      lastY: number;
      moved: boolean;
      samples: PanSample[];
    } | null = null;

    const recordSample = (samples: PanSample[], x: number, y: number, now: number) => {
      samples.push({ x, y, t: now });
      while (samples.length > 8 || (samples.length > 2 && now - samples[0].t > 100)) {
        samples.shift();
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 0) return;
      e.preventDefault();
      stopInertia(false);
      clearWheelInertia();
      if (e.touches.length >= 2) {
        single = null;
        const t0 = e.touches[0];
        const t1 = e.touches[1];
        pinch = {
          dist: Math.max(1, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY)),
          cx: (t0.clientX + t1.clientX) / 2,
          cy: (t0.clientY + t1.clientY) / 2,
        };
      } else {
        pinch = null;
        const t0 = e.touches[0];
        single = {
          startX: t0.clientX,
          startY: t0.clientY,
          lastX: t0.clientX,
          lastY: t0.clientY,
          moved: false,
          samples: [{ x: t0.clientX, y: t0.clientY, t: performance.now() }],
        };
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      if (e.touches.length >= 2 && pinch) {
        const t0 = e.touches[0];
        const t1 = e.touches[1];
        const dist = Math.max(1, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY));
        const cx = (t0.clientX + t1.clientX) / 2;
        const cy = (t0.clientY + t1.clientY) / 2;
        const sx = cx - rect.left;
        const sy = cy - rect.top;
        const panDx = cx - pinch.cx;
        const panDy = cy - pinch.cy;
        const scaleFactor = dist / pinch.dist;
        pinch = { dist, cx, cy };
        scheduleVpUpdate((cur) => {
          const nextZoom = Math.max(0.22, Math.min(3.5, cur.zoom * scaleFactor));
          const ratio = nextZoom / cur.zoom;
          return {
            x: sx - (sx - (cur.x + panDx)) * ratio,
            y: sy - (sy - (cur.y + panDy)) * ratio,
            zoom: nextZoom,
          };
        });
      } else if (e.touches.length === 1 && single) {
        const t0 = e.touches[0];
        const dx = t0.clientX - single.lastX;
        const dy = t0.clientY - single.lastY;
        if (Math.hypot(t0.clientX - single.startX, t0.clientY - single.startY) > 6) {
          single.moved = true;
        }
        single.lastX = t0.clientX;
        single.lastY = t0.clientY;
        recordSample(single.samples, t0.clientX, t0.clientY, performance.now());
        scheduleVpUpdate((cur) => ({ ...cur, x: cur.x + dx, y: cur.y + dy }));
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) pinch = null;
      if (e.touches.length === 0 && single) {
        if (single.moved) {
          const vel = computeTouchPanVelocity(single.samples, performance.now());
          if (Math.hypot(vel.x, vel.y) > 0.05) startInertia(vel.x, vel.y);
        } else {
          const rect = canvas.getBoundingClientRect();
          const wPt = screenToWorld(
            { x: single.startX - rect.left, y: single.startY - rect.top },
            vpRef.current,
          );
          const hit = hitTestVisualNode(wPt, renderStateRef.current.graph);
          setSelectedNode(hit);
        }
        single = null;
      }
    };

    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('gesturestart', onGesture, { passive: false });
    canvas.addEventListener('gesturechange', onGesture, { passive: false });
    canvas.addEventListener('touchstart', onTouchStart, { passive: false });
    canvas.addEventListener('touchmove', onTouchMove, { passive: false });
    canvas.addEventListener('touchend', onTouchEnd, { passive: false });
    canvas.addEventListener('touchcancel', onTouchEnd, { passive: false });

    return () => {
      clearWheelInertia();
      stopInertia(false);
      if (vpRaf !== null) window.cancelAnimationFrame(vpRaf);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('gesturestart', onGesture);
      canvas.removeEventListener('gesturechange', onGesture);
      canvas.removeEventListener('touchstart', onTouchStart);
      canvas.removeEventListener('touchmove', onTouchMove);
      canvas.removeEventListener('touchend', onTouchEnd);
      canvas.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [drawNow]);

  // Mouse pan & click/double-click navigation
  const dragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 && e.button !== 1) return;
    stopInertiaRef.current();
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: vpRef.current.x,
      origY: vpRef.current.y,
      moved: false,
    };
    setIsDragging(true);
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (dragRef.current) {
      const dx = e.clientX - dragRef.current.startX;
      const dy = e.clientY - dragRef.current.startY;
      if (Math.hypot(dx, dy) > 4) dragRef.current.moved = true;
      setVpSynced({
        x: dragRef.current.origX + dx,
        y: dragRef.current.origY + dy,
        zoom: vpRef.current.zoom,
      });
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const wPt = screenToWorld({ x: e.clientX - rect.left, y: e.clientY - rect.top }, vpRef.current);
    const hit = hitTestVisualNode(wPt, graph);
    if (hit?.id !== hoveredNode?.id) setHoveredNode(hit);
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    setIsDragging(false);
    if (drag && !drag.moved) {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const wPt = screenToWorld(
        { x: e.clientX - rect.left, y: e.clientY - rect.top },
        vpRef.current,
      );
      const hit = hitTestVisualNode(wPt, graph);
      setSelectedNode(hit);
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const wPt = screenToWorld({ x: e.clientX - rect.left, y: e.clientY - rect.top }, vpRef.current);
    const hit = hitTestVisualNode(wPt, graph);
    if (hit?.kind === 'instance' && hit.instancePath) {
      onChangeScopePath(hit.instancePath);
      onChangeView('process');
    } else if (hit?.kind === 'signal' && hit.signalPath) {
      onToggleWatchSignal(hit.signalPath);
    }
  };

  const zoomBy = (factor: number) => {
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const sx = rect.width / 2;
    const sy = rect.height / 2;
    const cur = vpRef.current;
    const nextZoom = Math.max(0.22, Math.min(3.5, cur.zoom * factor));
    const ratio = nextZoom / cur.zoom;
    setVpSynced({
      x: sx - (sx - cur.x) * ratio,
      y: sy - (sy - cur.y) * ratio,
      zoom: nextZoom,
    });
  };

  const cycleInputMode = () => {
    const idx = INPUT_MODE_CYCLE.indexOf(inputMode);
    onChangeInputMode(INPUT_MODE_CYCLE[(idx + 1) % INPUT_MODE_CYCLE.length]);
  };

  const inspected = selectedNode ?? hoveredNode;
  const inspectedSig =
    inspected?.signalPath && elaborated ? elaborated.signalMap[inspected.signalPath] : undefined;
  const inspectedBits =
    inspected?.signalPath && snapshot ? snapshot.values[inspected.signalPath] : undefined;

  return (
    <div className="visualizer-wrap" ref={containerRef}>
      {/* Floating View Switcher & Scope Controls */}
      <div className="vis-toolbar">
        <div className="vis-tabs" role="tablist" aria-label="読み取り専用ビジュアライズ切替">
          <button
            type="button"
            role="tab"
            aria-selected={view === 'hierarchy'}
            className={`vis-tab ${view === 'hierarchy' ? 'active' : ''}`}
            onClick={() => onChangeView('hierarchy')}
          >
            <Layers size={13} />
            <span>階層ブロック図</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'process'}
            className={`vis-tab ${view === 'process' ? 'active' : ''}`}
            onClick={() => onChangeView('process')}
          >
            <Cpu size={13} />
            <span>プロセス＆レジスタ</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'fsm'}
            className={`vis-tab ${view === 'fsm' ? 'active' : ''}`}
            onClick={() => onChangeView('fsm')}
          >
            <GitBranch size={13} />
            <span>FSM 状態遷移</span>
            {elaborated && elaborated.fsms.length > 0 && (
              <span className="vis-tab-count">{elaborated.fsms.length}</span>
            )}
          </button>
        </div>

        <div className="vis-toolbar-right">
          {view === 'process' && elaborated && elaborated.instances.length > 0 && (
            <label className="vis-scope-select">
              <span>スコープ</span>
              <select
                value={scopePath || elaborated.rootPath}
                onChange={(e) => onChangeScopePath(e.target.value)}
              >
                {elaborated.instances.map((inst) => (
                  <option key={inst.path} value={inst.path}>
                    {inst.path} ({inst.moduleName})
                  </option>
                ))}
              </select>
            </label>
          )}

          {view === 'fsm' && elaborated && elaborated.fsms.length > 0 && (
            <label className="vis-scope-select">
              <span>FSM</span>
              <select value={activeFsm?.id ?? ''} onChange={(e) => onChangeFsmId(e.target.value)}>
                {elaborated.fsms.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.stateSignalPath}
                  </option>
                ))}
              </select>
            </label>
          )}

          <span
            className="vis-readonly-badge"
            title="読み取り専用ライブプレビュー（波形時刻に同期）"
          >
            READ-ONLY · t={snapshot?.time ?? 0}ns
          </span>
        </div>
      </div>

      <canvas
        ref={canvasRef}
        className={`visualizer-canvas ${isDragging ? 'dragging' : hoveredNode ? 'pointing' : ''}`}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={() => {
          dragRef.current = null;
          setIsDragging(false);
          setHoveredNode(null);
        }}
        onDoubleClick={handleDoubleClick}
      />

      {/* Bottom-left Inspector Readout */}
      <div className="vis-hud-left">
        {inspected ? (
          <div className="vis-inspect-card">
            <div className="vis-inspect-head">
              <strong>{inspected.title}</strong>
              {inspected.subtitle && <span>{inspected.subtitle}</span>}
            </div>
            {inspectedSig && inspectedBits && (
              <div className="vis-inspect-val">
                <span>現在値:</span>
                <code>
                  {formatBitsWithEnum(
                    inspectedBits,
                    radix,
                    inspectedSig.enumLabels,
                    inspectedSig.signed,
                  )}
                </code>
                <span className="vis-inspect-bin">({formatGroupedBinary(inspectedBits)})</span>
              </div>
            )}
            {inspected.kind === 'instance' && inspected.instancePath && (
              <button
                type="button"
                className="vis-inspect-action"
                onClick={() => {
                  onChangeScopePath(inspected.instancePath!);
                  onChangeView('process');
                }}
              >
                このモジュールのプロセス図を開く →
              </button>
            )}
            {inspected.kind === 'signal' && inspected.signalPath && (
              <button
                type="button"
                className="vis-inspect-action"
                onClick={() => onToggleWatchSignal(inspected.signalPath!)}
              >
                波形ウォッチ切替 (ダブルクリック可)
              </button>
            )}
          </div>
        ) : (
          <div className="vis-hint-pill">
            {view === 'hierarchy'
              ? 'モジュールをダブルクリックで内部プロセス図へ移動'
              : view === 'process'
                ? '波形時刻に同期して発火ブロック・変化信号が発光します'
                : 'アクティブ状態と直近遷移が波形カーソルに連動します'}
          </div>
        )}
      </div>

      {/* Bottom-right Zoom / Fit / Input Mode HUD (matching Logic & Analog) */}
      <div className="vis-hud-right">
        <button
          type="button"
          className="hud-btn"
          onClick={cycleInputMode}
          data-tooltip={`入力モード: ${INPUT_MODE_LABEL[inputMode]}（クリックで切替）`}
          data-tooltip-pos="top"
          data-tooltip-align="right"
        >
          {inputMode === 'auto' ? (
            <Sparkles size={13} />
          ) : inputMode === 'trackpad' ? (
            <Touchpad size={13} />
          ) : (
            <Mouse size={13} />
          )}
          <span>{INPUT_MODE_LABEL[inputMode]}</span>
        </button>
        <div className="hud-sep" />
        <button
          type="button"
          className="hud-btn icon"
          onClick={() => zoomBy(1 / 1.2)}
          data-tooltip="縮小"
          data-tooltip-pos="top"
          aria-label="縮小"
        >
          <ZoomOut size={14} />
        </button>
        <span className="hud-zoom-pct">{Math.round(vp.zoom * 100)}%</span>
        <button
          type="button"
          className="hud-btn icon"
          onClick={() => zoomBy(1.2)}
          data-tooltip="拡大"
          data-tooltip-pos="top"
          aria-label="拡大"
        >
          <ZoomIn size={14} />
        </button>
        <button
          type="button"
          className="hud-btn icon"
          onClick={fitToView}
          data-tooltip="全体を表示"
          data-tooltip-pos="top"
          data-tooltip-align="right"
          aria-label="全体表示"
        >
          <Maximize2 size={14} />
        </button>
      </div>
    </div>
  );
};
