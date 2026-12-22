import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AudioWaveform,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Download,
  ListFilter,
  Pause,
  Play,
  SkipBack,
  Terminal,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { buildConsoleExportFilename, formatConsoleLog } from '../core/consoleFormat';
import { formatSimTime } from '../core/simConfig';
import { sampleSignalAtTime } from '../core/simulator';
import type { SignalRadixSetting, SimTrace, WaveformRadix } from '../core/types';
import {
  buildAnalogTrace,
  computeWaveformViewport,
  cycleWaveformDisplayMode,
  decimateDigitalSegments,
  formatAnalogBound,
  formatSignalWaveformValue,
  resolveSignalAnalogSigned,
  resolveSignalFracBits,
  sampleAnalogValueAtTime,
  type WaveformDisplayMode,
} from '../core/waveformAnalog';
import {
  computeWaveformLongPressPan,
  computeWaveformTwoFingerTransform,
  computeWaveformWheelZoom,
  hasMovedPastThreshold,
  MAX_WAVEFORM_ZOOM,
} from '../core/waveformTouch';

interface WaveformDockProps {
  trace: SimTrace | null;
  currentTime: number;
  onChangeTime: (t: number) => void;
  isPlaying: boolean;
  onTogglePlay: () => void;
  watchedSignals: string[];
  onToggleWatchSignal: (path: string) => void;
  radix: WaveformRadix;
  onChangeRadix: (radix: WaveformRadix) => void;
  fracBits: number;
  onChangeFracBits: (fracBits: number) => void;
  signalRadixOverrides: Record<string, WaveformRadix>;
  onChangeSignalRadix: (path: string, setting: SignalRadixSetting) => void;
  signalFracBitsOverrides: Record<string, number>;
  onChangeSignalFracBits: (path: string, fracBits: number | undefined) => void;
  onExportVcd: () => void;
  onNotify?: (msg: string) => void;
  height: number;
  onResizeHeight: (h: number) => void;
}

const ROW_H = 30;
const ANALOG_ROW_H = 68;
const AXIS_H = 24;

function modeShortLabel(mode: WaveformDisplayMode): string {
  if (mode === 'analog-step') return 'STEP';
  if (mode === 'analog-linear') return 'LINE';
  return 'BUS';
}

function modeTooltip(mode: WaveformDisplayMode): string {
  if (mode === 'analog-step') return 'アナログ(ステップ)表示中 — クリックで線形補間へ切替';
  if (mode === 'analog-linear') return 'アナログ(線形)表示中 — クリックでバス表示へ戻す';
  return 'バス表示中 — クリックでアナログ(ステップ)表示へ切替';
}

function radixBadgeLabel(radix: WaveformRadix): string {
  if (radix === 'signed') return 'SGN';
  return radix.toUpperCase();
}

const RADIX_MENU_OPTIONS: readonly { value: WaveformRadix; label: string }[] = [
  { value: 'hex', label: 'HEX（16進）' },
  { value: 'bin', label: 'BIN（2進）' },
  { value: 'dec', label: 'DEC（符号なし10進）' },
  { value: 'signed', label: 'SIGNED（符号付き10進）' },
];

interface SignalContextMenuState {
  path: string;
  shortPath: string;
  width: number;
  x: number;
  y: number;
}

function bitStrokeColor(bits: string): string {
  if (bits.includes('X')) return '#f87171';
  if (bits.includes('Z')) return '#c084fc';
  if (bits === '1') return '#38bdf8';
  if (bits === '0') return '#64748b';
  return '#38bdf8';
}

export const WaveformDock: React.FC<WaveformDockProps> = ({
  trace,
  currentTime,
  onChangeTime,
  isPlaying,
  onTogglePlay,
  watchedSignals,
  onToggleWatchSignal,
  radix,
  onChangeRadix,
  fracBits,
  onChangeFracBits,
  signalRadixOverrides,
  onChangeSignalRadix,
  signalFracBitsOverrides,
  onChangeSignalFracBits,
  onExportVcd,
  onNotify,
  height,
  onResizeHeight,
}) => {
  const [tab, setTab] = useState<'wave' | 'console'>('wave');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [timeZoom, setTimeZoom] = useState(1);
  const [signalModes, setSignalModes] = useState<Record<string, WaveformDisplayMode>>({});
  const [signalMenu, setSignalMenu] = useState<SignalContextMenuState | null>(null);
  const [includeConsoleTimestamps, setIncludeConsoleTimestamps] = useState(false);
  const [consoleCopied, setConsoleCopied] = useState(false);
  const consoleCopiedTimerRef = useRef<number | null>(null);
  const waveNamesRef = useRef<HTMLDivElement>(null);
  const waveAreaRef = useRef<HTMLDivElement>(null);
  const signalMenuRef = useRef<HTMLDivElement>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const [svgSize, setSvgSize] = useState({ width: 640, height: 180 });
  const [scrollLeft, setScrollLeft] = useState(0);
  const [touchPanMode, setTouchPanMode] = useState<'longpress-pan' | 'two-finger' | null>(null);
  const scrubbingRef = useRef(false);
  const syncingScrollRef = useRef(false);
  const timeZoomRef = useRef(timeZoom);
  const svgSizeRef = useRef(svgSize);
  const pendingScrollLeftRef = useRef<number | null>(null);
  const updateScrubRef = useRef<(clientX: number) => void>(() => {});
  const syncVerticalRef = useRef<() => void>(() => {});

  // Close signal context menu on outside click/tap or Escape
  useEffect(() => {
    if (!signalMenu) return;
    const onPointerOutside = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (signalMenuRef.current && target && signalMenuRef.current.contains(target)) return;
      setSignalMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSignalMenu(null);
    };
    window.addEventListener('mousedown', onPointerOutside);
    window.addEventListener('touchstart', onPointerOutside, { passive: true });
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerOutside);
      window.removeEventListener('touchstart', onPointerOutside);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [signalMenu]);

  const openSignalMenuAt = (
    sig: { path: string; width: number },
    shortPath: string,
    clientX: number,
    clientY: number,
  ) => {
    const estW = 240;
    const estH = sig.width > 1 ? 390 : 195;
    const x = Math.max(8, Math.min(clientX, window.innerWidth - estW - 8));
    const y = Math.max(8, Math.min(clientY, window.innerHeight - estH - 8));
    setSignalMenu({ path: sig.path, shortPath, width: sig.width, x, y });
  };

  const cancelLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressOriginRef.current = null;
  };

  const hasTrace = Boolean(trace);

  // Reset zoom/scroll whenever a new simulation trace arrives so [0..endTime] fits full width
  useEffect(() => {
    setTimeZoom(1);
    setScrollLeft(0);
    if (waveAreaRef.current) {
      waveAreaRef.current.scrollLeft = 0;
    }
  }, [trace]);

  // Measure wave canvas 1:1 pixel dimensions with ResizeObserver (prevents SVG text stretching
  // and re-attaches cleanly once `trace` mounts the wave canvas element!)
  useEffect(() => {
    const el = waveAreaRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      const measuredW = el.clientWidth > 0 ? el.clientWidth : Math.floor(rect.width);
      const measuredH = el.clientHeight > 0 ? el.clientHeight : Math.floor(rect.height);
      if (measuredW <= 0) return;
      setSvgSize({
        width: Math.max(240, measuredW),
        height: Math.max(100, measuredH),
      });
    };
    update();
    const rafId = window.requestAnimationFrame(update);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    ro?.observe(el);
    window.addEventListener('resize', update);
    return () => {
      window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [tab, hasTrace]);

  const displayedSignals = useMemo(() => {
    if (!trace) return [];
    const byPath = new Map(trace.signals.map((s) => [s.path, s]));
    const picked = watchedSignals
      .map((p) => byPath.get(p))
      .filter((s): s is NonNullable<typeof s> => Boolean(s));
    if (picked.length > 0) return picked;
    return trace.signals.slice(0, 10);
  }, [trace, watchedSignals]);

  const endTime = Math.max(1, trace?.endTime ?? 100);
  const { plotWidth, viewMinX, viewMaxX } = computeWaveformViewport({
    containerWidth: svgSize.width,
    containerHeight: svgSize.height,
    timeZoom,
    scrollLeft,
  });

  const timeToX = (t: number) => (t / endTime) * (plotWidth - 20) + 10;
  const xToTime = (x: number) => {
    const raw = ((x - 10) / Math.max(1, plotWidth - 20)) * endTime;
    return Math.max(0, Math.min(endTime, Math.round(raw)));
  };

  const getSignalMode = (path: string, width: number): WaveformDisplayMode => {
    if (width <= 1) return 'bus';
    return signalModes[path] ?? 'bus';
  };

  const handleCycleSignalMode = (path: string) => {
    setSignalModes((prev) => ({
      ...prev,
      [path]: cycleWaveformDisplayMode(prev[path] ?? 'bus'),
    }));
  };

  const multiBitDisplayed = useMemo(
    () => displayedSignals.filter((s) => s.width > 1),
    [displayedSignals],
  );
  const anyMultiBitAnalog = multiBitDisplayed.some((s) => (signalModes[s.path] ?? 'bus') !== 'bus');

  const handleToggleAllAnalog = () => {
    const nextMode: WaveformDisplayMode = anyMultiBitAnalog ? 'bus' : 'analog-step';
    setSignalModes((prev) => {
      const next = { ...prev };
      for (const sig of multiBitDisplayed) {
        next[sig.path] = nextMode;
      }
      return next;
    });
  };

  const rowLayouts = useMemo(() => {
    let cursorY = AXIS_H;
    return displayedSignals.map((sig) => {
      const mode: WaveformDisplayMode = sig.width > 1 ? (signalModes[sig.path] ?? 'bus') : 'bus';
      const overrideRadix: SignalRadixSetting = signalRadixOverrides[sig.path] ?? 'inherit';
      const overrideFracBits = signalFracBitsOverrides[sig.path];
      const effectiveFracBits = resolveSignalFracBits(overrideFracBits, fracBits);
      const rowHeight = mode === 'bus' ? ROW_H : ANALOG_ROW_H;
      const topY = cursorY;
      cursorY += rowHeight;
      const useSigned = resolveSignalAnalogSigned(overrideRadix, radix, sig.signed);
      const analog =
        mode !== 'bus' && trace
          ? buildAnalogTrace({
              changes: trace.changes[sig.path] ?? [],
              endTime,
              signed: useSigned,
              mode,
              timeToX: (t: number) => (t / endTime) * (plotWidth - 20) + 10,
              topY,
              rowHeight,
              plotWidth,
              viewMinX,
              viewMaxX,
            })
          : null;
      return {
        sig,
        mode,
        overrideRadix,
        overrideFracBits,
        effectiveFracBits,
        topY,
        rowHeight,
        useSigned,
        analog,
      };
    });
  }, [
    displayedSignals,
    signalModes,
    signalRadixOverrides,
    signalFracBitsOverrides,
    radix,
    fracBits,
    trace,
    endTime,
    plotWidth,
    viewMinX,
    viewMaxX,
  ]);

  const totalHeight = Math.max(
    svgSize.height,
    (rowLayouts.length > 0
      ? rowLayouts[rowLayouts.length - 1].topY + rowLayouts[rowLayouts.length - 1].rowHeight
      : AXIS_H) + 10,
  );

  const syncVerticalScroll = (source: 'names' | 'canvas') => {
    if (syncingScrollRef.current) return;
    const namesEl = waveNamesRef.current;
    const canvasEl = waveAreaRef.current;
    if (!namesEl || !canvasEl) return;
    syncingScrollRef.current = true;
    if (source === 'names') {
      canvasEl.scrollTop = namesEl.scrollTop;
    } else {
      namesEl.scrollTop = canvasEl.scrollTop;
    }
    requestAnimationFrame(() => {
      syncingScrollRef.current = false;
    });
  };

  const stepEvent = (dir: -1 | 1) => {
    if (!trace || trace.timestamps.length === 0) return;
    const ts = trace.timestamps;
    if (dir < 0) {
      let prev = ts[0];
      for (const t of ts) {
        if (t < currentTime) prev = t;
        else break;
      }
      onChangeTime(prev);
    } else {
      for (const t of ts) {
        if (t > currentTime) {
          onChangeTime(t);
          return;
        }
      }
      onChangeTime(ts[ts.length - 1]);
    }
  };

  const updateScrubFromClientX = (clientX: number) => {
    const el = waveAreaRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const x = clientX - rect.left + el.scrollLeft;
    onChangeTime(xToTime(x));
  };

  timeZoomRef.current = timeZoom;
  svgSizeRef.current = svgSize;
  updateScrubRef.current = updateScrubFromClientX;
  syncVerticalRef.current = () => syncVerticalScroll('canvas');

  // Apply deferred scrollLeft after pinch-zoom updates SVG plotWidth
  useEffect(() => {
    const pending = pendingScrollLeftRef.current;
    if (pending === null) return;
    pendingScrollLeftRef.current = null;
    const el = waveAreaRef.current;
    if (el) {
      el.scrollLeft = pending;
      setScrollLeft(el.scrollLeft);
    }
  }, [plotWidth]);

  // Mobile/touch gesture handler for zoomed waveform canvas:
  // - 1-finger tap / immediate horizontal drag: move cursor (time-travel)
  // - 1-finger long-press (~320ms) + drag: pan zoomed waveform horizontally/vertically
  // - 2-finger drag / pinch: pan zoomed waveform & pinch-zoom around midpoint
  useEffect(() => {
    const el = waveAreaRef.current;
    if (!el) return;

    type TouchGesture =
      | { kind: 'idle' }
      | {
          kind: 'pending';
          touchId: number;
          startX: number;
          startY: number;
          startScrollLeft: number;
          startScrollTop: number;
          timerId: number;
        }
      | { kind: 'scrub'; touchId: number }
      | {
          kind: 'longpress-pan';
          touchId: number;
          startX: number;
          startY: number;
          startScrollLeft: number;
          startScrollTop: number;
        }
      | {
          kind: 'two-finger';
          startMidX: number;
          startMidY: number;
          startDist: number;
          startZoom: number;
          startScrollLeft: number;
          startScrollTop: number;
        };

    let gesture: TouchGesture = { kind: 'idle' };

    const clearPendingTimer = () => {
      if (gesture.kind === 'pending') {
        window.clearTimeout(gesture.timerId);
      }
    };

    const findTouch = (list: TouchList, id: number): Touch | null => {
      for (let i = 0; i < list.length; i++) {
        if (list[i].identifier === id) return list[i];
      }
      return null;
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length >= 2) {
        clearPendingTimer();
        e.preventDefault();
        const t0 = e.touches[0];
        const t1 = e.touches[1];
        gesture = {
          kind: 'two-finger',
          startMidX: (t0.clientX + t1.clientX) / 2,
          startMidY: (t0.clientY + t1.clientY) / 2,
          startDist: Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY),
          startZoom: timeZoomRef.current,
          startScrollLeft: el.scrollLeft,
          startScrollTop: el.scrollTop,
        };
        setTouchPanMode('two-finger');
        return;
      }

      if (e.touches.length === 1) {
        clearPendingTimer();
        const t = e.touches[0];
        const touchId = t.identifier;
        const startX = t.clientX;
        const startY = t.clientY;
        const startScrollLeft = el.scrollLeft;
        const startScrollTop = el.scrollTop;
        const timerId = window.setTimeout(() => {
          if (gesture.kind === 'pending' && gesture.touchId === touchId) {
            gesture = {
              kind: 'longpress-pan',
              touchId,
              startX,
              startY,
              startScrollLeft,
              startScrollTop,
            };
            setTouchPanMode('longpress-pan');
            if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
              navigator.vibrate(12);
            }
          }
        }, 320);
        gesture = {
          kind: 'pending',
          touchId,
          startX,
          startY,
          startScrollLeft,
          startScrollTop,
          timerId,
        };
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (gesture.kind === 'two-finger' && e.touches.length >= 2) {
        e.preventDefault();
        const t0 = e.touches[0];
        const t1 = e.touches[1];
        const midX = (t0.clientX + t1.clientX) / 2;
        const midY = (t0.clientY + t1.clientY) / 2;
        const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
        const rect = el.getBoundingClientRect();
        const res = computeWaveformTwoFingerTransform({
          startMidX: gesture.startMidX,
          currentMidX: midX,
          startDist: gesture.startDist,
          currentDist: dist,
          startZoom: gesture.startZoom,
          startScrollLeft: gesture.startScrollLeft,
          containerLeft: rect.left,
          containerWidth: svgSizeRef.current.width,
        });
        pendingScrollLeftRef.current = res.nextScrollLeft;
        setTimeZoom(res.nextZoom);
        el.scrollLeft = res.nextScrollLeft;
        setScrollLeft(res.nextScrollLeft);
        el.scrollTop = Math.max(0, gesture.startScrollTop - (midY - gesture.startMidY));
        syncVerticalRef.current();
        return;
      }

      if (gesture.kind === 'longpress-pan') {
        const t = findTouch(e.touches, gesture.touchId) ?? e.touches[0];
        if (!t) return;
        e.preventDefault();
        const maxScrollLeft = Math.max(0, el.scrollWidth - el.clientWidth);
        const nextLeft = computeWaveformLongPressPan({
          startX: gesture.startX,
          currentX: t.clientX,
          startScrollLeft: gesture.startScrollLeft,
          maxScrollLeft,
        });
        el.scrollLeft = nextLeft;
        setScrollLeft(nextLeft);
        el.scrollTop = Math.max(0, gesture.startScrollTop - (t.clientY - gesture.startY));
        syncVerticalRef.current();
        return;
      }

      if (gesture.kind === 'pending') {
        const t = findTouch(e.touches, gesture.touchId);
        if (!t) return;
        if (hasMovedPastThreshold(gesture.startX, gesture.startY, t.clientX, t.clientY, 8)) {
          clearPendingTimer();
          const dx = Math.abs(t.clientX - gesture.startX);
          const dy = Math.abs(t.clientY - gesture.startY);
          if (dy > dx * 1.4) {
            // Vertical scroll through signal rows
            gesture = { kind: 'idle' };
            return;
          }
          e.preventDefault();
          gesture = { kind: 'scrub', touchId: t.identifier };
          updateScrubRef.current(t.clientX);
        }
        return;
      }

      if (gesture.kind === 'scrub') {
        const t = findTouch(e.touches, gesture.touchId) ?? e.touches[0];
        if (!t) return;
        e.preventDefault();
        updateScrubRef.current(t.clientX);
      }
    };

    const onTouchEndOrCancel = (e: TouchEvent) => {
      if (gesture.kind === 'pending') {
        clearPendingTimer();
        if (e.type === 'touchend') {
          updateScrubRef.current(gesture.startX);
        }
        gesture = { kind: 'idle' };
        setTouchPanMode(null);
        return;
      }

      if (e.touches.length === 0) {
        gesture = { kind: 'idle' };
        setTouchPanMode(null);
      } else if (gesture.kind === 'two-finger' && e.touches.length < 2) {
        gesture = { kind: 'idle' };
        setTouchPanMode(null);
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEndOrCancel);
    el.addEventListener('touchcancel', onTouchEndOrCancel);

    // Trackpad horizontal pinch-in / pinch-out zoom (`ctrlKey` or `metaKey` wheel event)
    const onWheelPinchZoom = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const res = computeWaveformWheelZoom({
        currentZoom: timeZoomRef.current,
        deltaY: e.deltaY,
        anchorClientX: e.clientX,
        containerLeft: rect.left,
        containerWidth: svgSizeRef.current.width,
        scrollLeft: el.scrollLeft,
      });
      pendingScrollLeftRef.current = res.nextScrollLeft;
      setTimeZoom(res.nextZoom);
      el.scrollLeft = res.nextScrollLeft;
      setScrollLeft(res.nextScrollLeft);
    };
    el.addEventListener('wheel', onWheelPinchZoom, { passive: false });

    return () => {
      clearPendingTimer();
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEndOrCancel);
      el.removeEventListener('touchcancel', onTouchEndOrCancel);
      el.removeEventListener('wheel', onWheelPinchZoom);
    };
  }, [tab, hasTrace]);

  const handleCopyConsole = async () => {
    if (!trace || trace.console.length === 0) return;
    const text = formatConsoleLog(trace.console, {
      includeTimestamps: includeConsoleTimestamps,
    });
    let copied = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      // fallback below
    }
    if (!copied) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        copied = false;
      }
    }
    if (copied) {
      setConsoleCopied(true);
      if (consoleCopiedTimerRef.current !== null) {
        window.clearTimeout(consoleCopiedTimerRef.current);
      }
      consoleCopiedTimerRef.current = window.setTimeout(() => setConsoleCopied(false), 1800);
      onNotify?.(`コンソール出力 (${trace.console.length} 行) をコピーしました`);
    } else {
      onNotify?.('クリップボードへのコピーに失敗しました');
    }
  };

  const handleExportConsoleText = () => {
    if (!trace || trace.console.length === 0) return;
    const text = formatConsoleLog(trace.console, {
      includeTimestamps: includeConsoleTimestamps,
    });
    const blob = new Blob([`${text}\n`], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = buildConsoleExportFilename(trace.topModule);
    a.click();
    URL.revokeObjectURL(url);
    onNotify?.(`コンソール出力 (${a.download}) をダウンロードしました`);
  };

  useEffect(() => {
    return () => {
      if (consoleCopiedTimerRef.current !== null) {
        window.clearTimeout(consoleCopiedTimerRef.current);
      }
    };
  }, []);

  // Drag handle to resize dock height
  const startDockResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = height;
    const onMove = (ev: PointerEvent) => {
      const next = Math.max(
        150,
        Math.min(window.innerHeight * 0.65, startH + (startY - ev.clientY)),
      );
      onResizeHeight(Math.round(next));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Axis ticks (culled to visible horizontal viewport so ultra-high zoom stays lightweight)
  const ticks = useMemo(() => {
    const targetCount = Math.max(4, Math.min(240, Math.floor(plotWidth / 90)));
    const rawStep = endTime / targetCount;
    const mag = 10 ** Math.floor(Math.log10(Math.max(1e-6, rawStep)));
    const nice = [1, 2, 5, 10].find((m) => m * mag >= rawStep) ?? 10;
    const step = Math.max(1e-6, nice * mag);
    const tMin = Math.max(0, ((viewMinX - 90 - 10) / Math.max(1, plotWidth - 20)) * endTime);
    const tMax = Math.min(endTime, ((viewMaxX + 90 - 10) / Math.max(1, plotWidth - 20)) * endTime);
    const firstK = Math.max(0, Math.floor(tMin / step));
    const lastK = Math.min(Math.ceil(endTime / step), Math.ceil(tMax / step));
    const out: number[] = [];
    for (let k = firstK; k <= lastK && out.length < 300; k++) {
      const t = Number((k * step).toFixed(6));
      if (t > endTime) break;
      out.push(t);
    }
    if (out[out.length - 1] !== endTime) {
      const endX = plotWidth - 10;
      if (endX >= viewMinX - 80 && endX <= viewMaxX + 80) out.push(endTime);
    }
    return out;
  }, [endTime, plotWidth, viewMinX, viewMaxX]);

  const applyButtonZoom = (multiplier: number) => {
    const el = waveAreaRef.current;
    const prevZoom = timeZoomRef.current;
    const nextZoom = Math.max(
      1,
      Math.min(MAX_WAVEFORM_ZOOM, Number((prevZoom * multiplier).toFixed(3))),
    );
    if (el) {
      const viewW = Math.max(1, svgSizeRef.current.width);
      const centerX = el.scrollLeft + viewW / 2;
      const ratio = nextZoom / prevZoom;
      const maxScroll = Math.max(0, Math.round(viewW * nextZoom) - viewW);
      const nextScroll = Math.max(0, Math.min(maxScroll, Math.round(centerX * ratio - viewW / 2)));
      pendingScrollLeftRef.current = nextScroll;
      el.scrollLeft = nextScroll;
      setScrollLeft(nextScroll);
    }
    setTimeZoom(nextZoom);
  };

  return (
    <section className="waveform-dock" style={{ height }} aria-label="波形タイムトラベルビューア">
      <div
        className="dock-resize-handle"
        onPointerDown={startDockResize}
        title="ドラッグして波形パネルの高さを調整"
      />

      <div className="dock-header">
        <div className="dock-tabs">
          <button
            type="button"
            className={`dock-tab ${tab === 'wave' ? 'active' : ''}`}
            onClick={() => setTab('wave')}
          >
            <Activity size={13} />
            <span>波形タイムトラベル</span>
          </button>
          <button
            type="button"
            className={`dock-tab ${tab === 'console' ? 'active' : ''}`}
            onClick={() => setTab('console')}
          >
            <Terminal size={13} />
            <span>コンソール</span>
            {trace && trace.console.length > 0 && (
              <span className="dock-badge">{trace.console.length}</span>
            )}
          </button>
        </div>

        <div className="dock-transport">
          <button
            type="button"
            className="icon-btn compact"
            onClick={() => onChangeTime(0)}
            disabled={!trace}
            data-tooltip="先頭 (t=0) へ戻る"
            aria-label="先頭へ戻る"
          >
            <SkipBack size={13} />
          </button>
          <button
            type="button"
            className="icon-btn compact"
            onClick={() => stepEvent(-1)}
            disabled={!trace}
            data-tooltip="前のイベント時刻へ"
            aria-label="前のイベント"
          >
            <ChevronLeft size={14} />
          </button>
          <button
            type="button"
            className={`icon-btn compact ${isPlaying ? 'active-blue' : ''}`}
            onClick={onTogglePlay}
            disabled={!trace}
            data-tooltip={isPlaying ? '一時停止' : 'タイムトラベル再生'}
            aria-label={isPlaying ? '一時停止' : '再生'}
          >
            {isPlaying ? <Pause size={13} /> : <Play size={13} />}
          </button>
          <button
            type="button"
            className="icon-btn compact"
            onClick={() => stepEvent(1)}
            disabled={!trace}
            data-tooltip="次のイベント時刻へ"
            aria-label="次のイベント"
          >
            <ChevronRight size={14} />
          </button>

          <span className="dock-time-readout">
            t = <strong>{formatSimTime(currentTime)}</strong> / {formatSimTime(trace?.endTime ?? 0)}
          </span>
        </div>

        <div className="dock-actions">
          <label
            className="mini-select"
            data-tooltip="波形の数値表示基数 (HEX / BIN / DEC / SIGNED)"
            data-tooltip-align="right"
          >
            <span>基数</span>
            <select value={radix} onChange={(e) => onChangeRadix(e.target.value as WaveformRadix)}>
              <option value="hex">HEX</option>
              <option value="bin">BIN</option>
              <option value="dec">DEC</option>
              <option value="signed">SIGNED</option>
            </select>
          </label>
          <label
            className={`mini-select ${fracBits > 0 ? 'active-fixed' : ''}`}
            data-tooltip="固定小数点の小数部ビット数 (0=整数、例: Q0.13 なら 13)"
            data-tooltip-align="right"
          >
            <span>小数bit</span>
            <input
              type="number"
              className="mini-num-input"
              min={0}
              max={32}
              value={fracBits}
              aria-label="固定小数点の小数部ビット数"
              onChange={(e) => {
                const v = Number(e.target.value);
                onChangeFracBits(Number.isFinite(v) ? Math.max(0, Math.min(32, Math.round(v))) : 0);
              }}
            />
          </label>
          <button
            type="button"
            className={`icon-btn compact ${anyMultiBitAnalog ? 'active-blue' : ''}`}
            onClick={handleToggleAllAnalog}
            disabled={!trace || multiBitDisplayed.length === 0}
            data-tooltip={
              anyMultiBitAnalog
                ? 'すべてのマルチビット信号をバス表示へ戻す'
                : 'すべてのマルチビット信号をアナログ波形で表示'
            }
            data-tooltip-align="right"
            aria-label="マルチビット信号のアナログ波形切替"
          >
            <AudioWaveform size={13} />
          </button>
          <button
            type="button"
            className="icon-btn compact"
            onClick={() => applyButtonZoom(1 / 2)}
            disabled={timeZoom <= 1}
            data-tooltip="時間軸を縮小 (トラックパッドはピンチ対応)"
            data-tooltip-align="right"
            aria-label="時間軸を縮小"
          >
            <ZoomOut size={13} />
          </button>
          <button
            type="button"
            className="icon-btn compact"
            onClick={() => applyButtonZoom(2)}
            disabled={timeZoom >= MAX_WAVEFORM_ZOOM}
            data-tooltip={`時間軸を拡大 (現在 ${Math.round(timeZoom * 10) / 10}× / 最大 ${MAX_WAVEFORM_ZOOM}×)`}
            data-tooltip-align="right"
            aria-label="時間軸を拡大"
          >
            <ZoomIn size={13} />
          </button>
          <button
            type="button"
            className={`icon-btn compact ${pickerOpen ? 'active-blue' : ''}`}
            onClick={() => setPickerOpen((v) => !v)}
            disabled={!trace}
            data-tooltip="表示する信号を選択"
            data-tooltip-align="right"
            aria-label="表示信号を選択"
          >
            <ListFilter size={13} />
          </button>
          <button
            type="button"
            className="icon-btn compact"
            onClick={onExportVcd}
            disabled={!trace}
            data-tooltip="標準 VCD (.vcd) ファイルをダウンロード"
            data-tooltip-align="right"
            aria-label="VCD ダウンロード"
          >
            <Download size={13} />
          </button>
        </div>
      </div>

      {pickerOpen && trace && (
        <div className="signal-picker-bar">
          {trace.signals.map((sig) => {
            const active = watchedSignals.includes(sig.path);
            return (
              <button
                key={sig.path}
                type="button"
                className={`sig-chip ${active ? 'active' : ''}`}
                onClick={() => onToggleWatchSignal(sig.path)}
              >
                {sig.path.replace(`${trace.topModule}.`, '')}
              </button>
            );
          })}
        </div>
      )}

      {tab === 'console' ? (
        <div className="console-pane">
          <div className="console-toolbar">
            <div className="console-toolbar-left">
              <span className="console-count">{trace ? `${trace.console.length} 行` : '0 行'}</span>
              <span className="console-hint">
                テキスト選択コピー対応 · 時刻クリックでタイムトラベル
              </span>
            </div>
            <div className="console-toolbar-right">
              <button
                type="button"
                className={`console-tool-btn ${includeConsoleTimestamps ? 'active' : ''}`}
                onClick={() => setIncludeConsoleTimestamps((v) => !v)}
                disabled={!trace || trace.console.length === 0}
                data-tooltip={
                  includeConsoleTimestamps
                    ? 'コピー・出力に [t=時刻] を含める（ON）'
                    : 'コピー・出力を $display 生テキストのみにする（時刻なし）'
                }
                data-tooltip-align="right"
                aria-pressed={includeConsoleTimestamps}
              >
                <Clock size={12} />
                <span>t=時刻付き</span>
              </button>
              <button
                type="button"
                className={`console-tool-btn ${consoleCopied ? 'active' : ''}`}
                onClick={() => void handleCopyConsole()}
                disabled={!trace || trace.console.length === 0}
                data-tooltip="コンソール全文をクリップボードへコピー"
                data-tooltip-align="right"
              >
                {consoleCopied ? <Check size={12} /> : <Copy size={12} />}
                <span>{consoleCopied ? 'コピー済' : 'コピー'}</span>
              </button>
              <button
                type="button"
                className="console-tool-btn"
                onClick={handleExportConsoleText}
                disabled={!trace || trace.console.length === 0}
                data-tooltip="コンソール出力をテキストファイル (.txt) として保存"
                data-tooltip-align="right"
              >
                <Download size={12} />
                <span>.txt 出力</span>
              </button>
            </div>
          </div>
          <div className="console-body">
            {!trace || trace.console.length === 0 ? (
              <div className="console-empty">$display 出力はありません</div>
            ) : (
              trace.console.map((entry, idx) => (
                <div key={idx} className={`console-line ${entry.level}`}>
                  <button
                    type="button"
                    className="console-time-btn"
                    onClick={() => onChangeTime(entry.t)}
                    title="クリックしてこの時刻へタイムトラベル"
                  >
                    t={entry.t}
                  </button>
                  <span
                    className="console-text"
                    onClick={() => {
                      const sel = window.getSelection?.()?.toString();
                      if (!sel) onChangeTime(entry.t);
                    }}
                  >
                    {entry.text}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      ) : !trace ? (
        <div className="console-empty">「実行」を押すと波形が表示されます</div>
      ) : (
        <div className="wave-split">
          {/* Left Signal Labels + Live Value at Current Cursor */}
          <div
            className="wave-names-col"
            ref={waveNamesRef}
            onScroll={() => syncVerticalScroll('names')}
          >
            <div className="wave-names-head">
              信号 ({displayedSignals.length}) · 右クリックで個別基数
            </div>
            {rowLayouts.map(
              ({
                sig,
                mode,
                overrideRadix,
                overrideFracBits,
                effectiveFracBits,
                rowHeight,
                analog,
              }) => {
                const sampled = sampleSignalAtTime(trace.changes[sig.path], currentTime, sig.width);
                const valStr = formatSignalWaveformValue({
                  bits: sampled.value,
                  globalRadix: radix,
                  overrideRadix,
                  globalFracBits: fracBits,
                  overrideFracBits,
                  enumLabels: sig.enumLabels,
                  sigSigned: sig.signed,
                });
                const shortPath = sig.path.replace(`${trace.topModule}.`, '');
                const isAnalog = mode !== 'bus';
                const hasRadixOverride = overrideRadix !== 'inherit';
                const hasFracOverride = overrideFracBits !== undefined;
                return (
                  <div
                    key={sig.path}
                    className={`wave-name-row ${sampled.changedAtT ? 'hot' : ''} ${isAnalog ? 'analog-row' : ''}`}
                    style={{ height: rowHeight }}
                    title={`${sig.path} [${sig.width}bit] = ${valStr}${effectiveFracBits > 0 ? ` (Q${effectiveFracBits})` : ''} (右クリックで基数・固定小数点を個別設定)`}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      openSignalMenuAt(sig, shortPath, e.clientX, e.clientY);
                    }}
                    onTouchStart={(e) => {
                      if (e.touches.length !== 1) {
                        cancelLongPress();
                        return;
                      }
                      const touch = e.touches[0];
                      longPressOriginRef.current = { x: touch.clientX, y: touch.clientY };
                      longPressTimerRef.current = window.setTimeout(() => {
                        openSignalMenuAt(sig, shortPath, touch.clientX, touch.clientY);
                        longPressTimerRef.current = null;
                      }, 450);
                    }}
                    onTouchMove={(e) => {
                      const origin = longPressOriginRef.current;
                      if (!origin || e.touches.length !== 1) return;
                      const t = e.touches[0];
                      if (Math.hypot(t.clientX - origin.x, t.clientY - origin.y) > 8) {
                        cancelLongPress();
                      }
                    }}
                    onTouchEnd={cancelLongPress}
                    onTouchCancel={cancelLongPress}
                  >
                    <div className="wave-name-main">
                      <span className="wave-sig-name">{shortPath}</span>
                      <div className="wave-name-right">
                        {hasRadixOverride && (
                          <button
                            type="button"
                            className="wave-radix-badge"
                            onClick={(e) => {
                              e.stopPropagation();
                              const rect = e.currentTarget.getBoundingClientRect();
                              openSignalMenuAt(sig, shortPath, rect.left, rect.bottom + 4);
                            }}
                            title={`個別基数: ${overrideRadix.toUpperCase()} — クリックで変更`}
                          >
                            {radixBadgeLabel(overrideRadix)}
                          </button>
                        )}
                        {sig.width > 1 && (hasFracOverride || effectiveFracBits > 0) && (
                          <button
                            type="button"
                            className="wave-q-badge"
                            onClick={(e) => {
                              e.stopPropagation();
                              const rect = e.currentTarget.getBoundingClientRect();
                              openSignalMenuAt(sig, shortPath, rect.left, rect.bottom + 4);
                            }}
                            title={`固定小数点: 小数部 ${effectiveFracBits} bit — クリックで変更`}
                          >
                            Q{effectiveFracBits}
                          </button>
                        )}
                        {sig.width > 1 && (
                          <button
                            type="button"
                            className={`wave-mode-btn ${mode}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleCycleSignalMode(sig.path);
                            }}
                            title={modeTooltip(getSignalMode(sig.path, sig.width))}
                            aria-label={`${shortPath} 表示モード切替 (${modeShortLabel(mode)})`}
                          >
                            {modeShortLabel(mode)}
                          </button>
                        )}
                        <span
                          className="wave-sig-val"
                          style={{ color: bitStrokeColor(sampled.value) }}
                        >
                          {valStr}
                        </span>
                      </div>
                    </div>
                    {isAnalog && analog?.range.valid && (
                      <div className="wave-analog-bounds">
                        <span>max {formatAnalogBound(analog.range.max, effectiveFracBits)}</span>
                        <span>min {formatAnalogBound(analog.range.min, effectiveFracBits)}</span>
                      </div>
                    )}
                  </div>
                );
              },
            )}
          </div>

          {/* Right 1:1 Pixel SVG Waveform Canvas */}
          <div className="wave-canvas-host">
            {touchPanMode && (
              <div className="wave-touch-badge" role="status">
                {touchPanMode === 'two-finger'
                  ? `↔ 2本指パン / ズーム (${timeZoom.toFixed(1)}×)`
                  : '↔ 横スクロール中（ドラッグで移動）'}
              </div>
            )}
            {!touchPanMode && timeZoom > 1 && (
              <div className="wave-touch-hint">2本指ドラッグ / 長押しドラッグで左右移動</div>
            )}
            <div
              className={`wave-canvas-col ${touchPanMode ? 'panning' : ''}`}
              ref={waveAreaRef}
              onScroll={(e) => {
                syncVerticalScroll('canvas');
                setScrollLeft(e.currentTarget.scrollLeft);
              }}
              onPointerDown={(e) => {
                if (e.pointerType === 'touch') return;
                scrubbingRef.current = true;
                e.currentTarget.setPointerCapture(e.pointerId);
                updateScrubFromClientX(e.clientX);
              }}
              onPointerMove={(e) => {
                if (e.pointerType === 'touch' || !scrubbingRef.current) return;
                updateScrubFromClientX(e.clientX);
              }}
              onPointerUp={(e) => {
                if (e.pointerType === 'touch') return;
                scrubbingRef.current = false;
              }}
            >
              <svg
                width={plotWidth}
                height={totalHeight}
                viewBox={`0 0 ${plotWidth} ${totalHeight}`}
                className="wave-svg"
              >
                {/* Grid & Time Axis */}
                <rect x={0} y={0} width={plotWidth} height={AXIS_H} fill="#0b1220" />
                {ticks.map((t) => {
                  const x = timeToX(t);
                  const nearRightEdge = x > plotWidth - 52;
                  return (
                    <g key={t}>
                      <line
                        x1={x}
                        y1={AXIS_H}
                        x2={x}
                        y2={totalHeight}
                        stroke="#1e293b"
                        strokeWidth={1}
                      />
                      <text
                        x={nearRightEdge ? x - 4 : x + 3}
                        y={16}
                        textAnchor={nearRightEdge ? 'end' : 'start'}
                        fill="#94a3b8"
                        fontSize={10}
                        fontFamily="ui-monospace, Menlo, monospace"
                      >
                        {endTime >= 1000 ? formatSimTime(t) : t}
                      </text>
                    </g>
                  );
                })}

                {/* Signal Waveforms */}
                {rowLayouts.map(
                  ({
                    sig,
                    mode,
                    overrideRadix,
                    overrideFracBits,
                    topY,
                    rowHeight,
                    useSigned,
                    analog,
                  }) => {
                    const yHi = topY + 6;
                    const yMid = topY + rowHeight / 2;
                    const yLo = topY + rowHeight - 6;
                    const list = trace.changes[sig.path] ?? [];

                    if (mode !== 'bus' && analog) {
                      const strokeColor = mode === 'analog-linear' ? '#34d399' : '#38bdf8';
                      const fillColor =
                        mode === 'analog-linear'
                          ? 'rgba(52, 211, 153, 0.14)'
                          : 'rgba(56, 189, 248, 0.13)';
                      const currentAnalogVal = analog.range.valid
                        ? sampleAnalogValueAtTime(list, currentTime, useSigned, mode)
                        : null;
                      const cursorX = timeToX(currentTime);
                      const cursorDotY =
                        currentAnalogVal !== null ? analog.valueToY(currentAnalogVal) : null;

                      return (
                        <g key={sig.path}>
                          <rect
                            x={0}
                            y={topY}
                            width={plotWidth}
                            height={rowHeight}
                            fill="rgba(15, 23, 42, 0.35)"
                          />
                          <line
                            x1={0}
                            y1={topY + rowHeight}
                            x2={plotWidth}
                            y2={topY + rowHeight}
                            stroke="#162033"
                            strokeWidth={1}
                          />
                          {/* Top / bottom subtle bounds guides */}
                          <line
                            x1={0}
                            y1={analog.yHi}
                            x2={plotWidth}
                            y2={analog.yHi}
                            stroke="#1e293b"
                            strokeWidth={0.75}
                            strokeDasharray="2 4"
                          />
                          <line
                            x1={0}
                            y1={analog.yLo}
                            x2={plotWidth}
                            y2={analog.yLo}
                            stroke="#1e293b"
                            strokeWidth={0.75}
                            strokeDasharray="2 4"
                          />
                          {/* Zero baseline when bipolar */}
                          {analog.zeroY !== null && (
                            <line
                              x1={0}
                              y1={analog.zeroY}
                              x2={plotWidth}
                              y2={analog.zeroY}
                              stroke="#475569"
                              strokeWidth={1}
                              strokeDasharray="4 3"
                            />
                          )}
                          {/* Invalid X/Z spans */}
                          {analog.invalidSpans.map((sp, idx) => {
                            const isX = sp.kind === 'X';
                            return (
                              <g key={`inv-${idx}`}>
                                <rect
                                  x={sp.x0}
                                  y={analog.yHi}
                                  width={Math.max(1, sp.x1 - sp.x0)}
                                  height={analog.yLo - analog.yHi}
                                  fill={
                                    isX ? 'rgba(248, 113, 113, 0.16)' : 'rgba(192, 132, 252, 0.16)'
                                  }
                                  stroke={isX ? '#f87171' : '#c084fc'}
                                  strokeWidth={1}
                                  strokeDasharray="3 2"
                                />
                                {sp.x1 - sp.x0 >= 18 && (
                                  <text
                                    x={(sp.x0 + sp.x1) / 2}
                                    y={yMid + 3.5}
                                    textAnchor="middle"
                                    fill={isX ? '#fca5a5' : '#d8b4fe'}
                                    fontSize={10}
                                    fontFamily="ui-monospace, Menlo, monospace"
                                  >
                                    {sp.kind}
                                  </text>
                                )}
                              </g>
                            );
                          })}
                          {/* Valid analog waveform runs */}
                          {analog.runs.map((run, idx) => (
                            <g key={`run-${idx}`}>
                              <path d={run.areaPath} fill={fillColor} stroke="none" />
                              <path
                                d={run.strokePath}
                                fill="none"
                                stroke={strokeColor}
                                strokeWidth={1.8}
                                strokeLinejoin="round"
                                strokeLinecap="round"
                              />
                            </g>
                          ))}
                          {/* Live cursor dot */}
                          {cursorDotY !== null && (
                            <circle
                              cx={cursorX}
                              cy={cursorDotY}
                              r={3.5}
                              fill="#f59e0b"
                              stroke="#0b1220"
                              strokeWidth={1.5}
                            />
                          )}
                        </g>
                      );
                    }

                    const digitalItems = decimateDigitalSegments({
                      changes: list,
                      endTime,
                      timeToX,
                      viewMinX,
                      viewMaxX,
                    });

                    return (
                      <g key={sig.path}>
                        <line
                          x1={0}
                          y1={topY + rowHeight}
                          x2={plotWidth}
                          y2={topY + rowHeight}
                          stroke="#162033"
                          strokeWidth={1}
                        />
                        {digitalItems.map((item, i) => {
                          if (item.kind === 'dense') {
                            const denseColor = item.hasX
                              ? '#f87171'
                              : item.hasZ
                                ? '#c084fc'
                                : '#38bdf8';
                            return (
                              <rect
                                key={`d-${i}`}
                                x={item.x0}
                                y={yHi}
                                width={Math.max(1.5, item.x1 - item.x0)}
                                height={yLo - yHi}
                                fill={
                                  item.hasX
                                    ? 'rgba(248, 113, 113, 0.25)'
                                    : item.hasZ
                                      ? 'rgba(192, 132, 252, 0.24)'
                                      : 'rgba(56, 189, 248, 0.24)'
                                }
                                stroke={denseColor}
                                strokeWidth={0.9}
                              />
                            );
                          }

                          const { x0, x1, v, prevV } = item;
                          const color = bitStrokeColor(v);

                          if (sig.width === 1) {
                            const y = v === '1' ? yHi : v === '0' ? yLo : yMid;
                            const prevY = prevV
                              ? prevV === '1'
                                ? yHi
                                : prevV === '0'
                                  ? yLo
                                  : yMid
                              : y;
                            return (
                              <g key={i}>
                                {prevV !== null && prevY !== y && (
                                  <line
                                    x1={x0}
                                    y1={prevY}
                                    x2={x0}
                                    y2={y}
                                    stroke={color}
                                    strokeWidth={1.6}
                                  />
                                )}
                                {v === '1' && (
                                  <rect
                                    x={x0}
                                    y={yHi}
                                    width={x1 - x0}
                                    height={yLo - yHi}
                                    fill="rgba(56, 189, 248, 0.08)"
                                  />
                                )}
                                <line
                                  x1={x0}
                                  y1={y}
                                  x2={x1}
                                  y2={y}
                                  stroke={color}
                                  strokeWidth={1.8}
                                />
                              </g>
                            );
                          }

                          // Multi-bit bus hexagon segment
                          const bevel = Math.min(4, (x1 - x0) / 3);
                          const pts = `${x0},${yMid} ${x0 + bevel},${yHi} ${x1 - bevel},${yHi} ${x1},${yMid} ${x1 - bevel},${yLo} ${x0 + bevel},${yLo}`;
                          const label = formatSignalWaveformValue({
                            bits: v,
                            globalRadix: radix,
                            overrideRadix,
                            globalFracBits: fracBits,
                            overrideFracBits,
                            enumLabels: sig.enumLabels,
                            sigSigned: sig.signed,
                          });
                          const segW = x1 - x0;
                          const showLabel = segW >= 24;
                          const maxChars = Math.max(1, Math.floor((segW - 10) / 6.5));
                          const clipped =
                            label.length > maxChars
                              ? `${label.slice(0, Math.max(1, maxChars - 1))}…`
                              : label;

                          return (
                            <g key={i}>
                              <polygon
                                points={pts}
                                fill={
                                  v.includes('X')
                                    ? 'rgba(248, 113, 113, 0.16)'
                                    : 'rgba(56, 189, 248, 0.11)'
                                }
                                stroke={color}
                                strokeWidth={1.3}
                              />
                              {showLabel && (
                                <text
                                  x={(x0 + x1) / 2}
                                  y={yMid + 3.5}
                                  textAnchor="middle"
                                  fill="#e2e8f0"
                                  fontSize={10}
                                  fontFamily="ui-monospace, Menlo, monospace"
                                >
                                  {clipped}
                                </text>
                              )}
                            </g>
                          );
                        })}
                      </g>
                    );
                  },
                )}

                {/* Interactive Time-Travel Cursor Line */}
                <line
                  x1={timeToX(currentTime)}
                  y1={0}
                  x2={timeToX(currentTime)}
                  y2={totalHeight}
                  stroke="#f59e0b"
                  strokeWidth={1.8}
                />
                <polygon
                  points={`${timeToX(currentTime) - 5},0 ${timeToX(currentTime) + 5},0 ${timeToX(currentTime)},8`}
                  fill="#f59e0b"
                />
              </svg>
            </div>
          </div>
        </div>
      )}
      {signalMenu && (
        <div
          ref={signalMenuRef}
          className="wave-context-menu"
          style={{ left: signalMenu.x, top: signalMenu.y }}
          role="menu"
          aria-label={`${signalMenu.shortPath} の個別表示設定`}
        >
          <div className="wave-ctx-header">
            <span className="wave-ctx-sig">{signalMenu.shortPath}</span>
            <span className="wave-ctx-width">[{signalMenu.width}bit]</span>
          </div>

          <div className="wave-ctx-section">基数表示</div>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={!signalRadixOverrides[signalMenu.path]}
            className={`wave-ctx-item ${!signalRadixOverrides[signalMenu.path] ? 'active' : ''}`}
            onClick={() => {
              onChangeSignalRadix(signalMenu.path, 'inherit');
              setSignalMenu(null);
            }}
          >
            <span className="wave-ctx-check">
              {!signalRadixOverrides[signalMenu.path] && <Check size={12} />}
            </span>
            <span>一括設定に従う ({radix.toUpperCase()})</span>
          </button>

          {RADIX_MENU_OPTIONS.map((opt) => {
            const active = signalRadixOverrides[signalMenu.path] === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                className={`wave-ctx-item ${active ? 'active' : ''}`}
                onClick={() => {
                  onChangeSignalRadix(signalMenu.path, opt.value);
                  setSignalMenu(null);
                }}
              >
                <span className="wave-ctx-check">{active && <Check size={12} />}</span>
                <span>{opt.label}</span>
              </button>
            );
          })}

          {signalMenu.width > 1 && (
            <>
              <div className="wave-ctx-divider" />
              <div className="wave-ctx-section">固定小数点（小数部ビット数）</div>
              <div className="wave-ctx-fixed-row">
                <label className="wave-ctx-fixed-label">
                  <span>小数bit</span>
                  <input
                    type="number"
                    className="wave-ctx-fixed-input"
                    min={0}
                    max={Math.min(32, signalMenu.width)}
                    value={resolveSignalFracBits(
                      signalFracBitsOverrides[signalMenu.path],
                      fracBits,
                    )}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isFinite(v)) return;
                      const clamped = Math.max(0, Math.min(signalMenu.width, Math.round(v)));
                      onChangeSignalFracBits(signalMenu.path, clamped);
                    }}
                  />
                </label>
                <button
                  type="button"
                  className="wave-ctx-mini-btn"
                  onClick={() => onChangeSignalFracBits(signalMenu.path, 0)}
                >
                  整数(0)
                </button>
                <button
                  type="button"
                  className="wave-ctx-mini-btn"
                  disabled={signalFracBitsOverrides[signalMenu.path] === undefined}
                  onClick={() => onChangeSignalFracBits(signalMenu.path, undefined)}
                >
                  一括({fracBits})
                </button>
              </div>
              <div className="wave-ctx-divider" />
              <div className="wave-ctx-section">波形表示形式</div>
              {(
                [
                  ['bus', 'バス表示 (BUS)'],
                  ['analog-step', 'アナログ・ステップ (STEP)'],
                  ['analog-linear', 'アナログ・線形補間 (LINE)'],
                ] as const
              ).map(([m, label]) => {
                const active = (signalModes[signalMenu.path] ?? 'bus') === m;
                return (
                  <button
                    key={m}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    className={`wave-ctx-item ${active ? 'active' : ''}`}
                    onClick={() => {
                      setSignalModes((prev) => ({ ...prev, [signalMenu.path]: m }));
                      setSignalMenu(null);
                    }}
                  >
                    <span className="wave-ctx-check">{active && <Check size={12} />}</span>
                    <span>{label}</span>
                  </button>
                );
              })}
            </>
          )}
        </div>
      )}
    </section>
  );
};
