import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  Download,
  ListFilter,
  Pause,
  Play,
  SkipBack,
  Terminal,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { formatBitsWithEnum } from '../core/logic4';
import { sampleSignalAtTime } from '../core/simulator';
import type { SimTrace, WaveformRadix } from '../core/types';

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
  onExportVcd: () => void;
  height: number;
  onResizeHeight: (h: number) => void;
}

const ROW_H = 30;
const AXIS_H = 24;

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
  onExportVcd,
  height,
  onResizeHeight,
}) => {
  const [tab, setTab] = useState<'wave' | 'console'>('wave');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [timeZoom, setTimeZoom] = useState(1);
  const waveAreaRef = useRef<HTMLDivElement>(null);
  const [svgSize, setSvgSize] = useState({ width: 640, height: 180 });
  const scrubbingRef = useRef(false);

  // Measure wave canvas 1:1 pixel dimensions with ResizeObserver (prevents SVG text stretching!)
  useEffect(() => {
    const el = waveAreaRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      setSvgSize({
        width: Math.max(240, Math.floor(rect.width)),
        height: Math.max(100, Math.floor(rect.height)),
      });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [tab]);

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
  const plotWidth = Math.max(svgSize.width, Math.round(svgSize.width * timeZoom));
  const totalHeight = Math.max(svgSize.height, AXIS_H + displayedSignals.length * ROW_H + 10);

  const timeToX = (t: number) => (t / endTime) * (plotWidth - 20) + 10;
  const xToTime = (x: number) => {
    const raw = ((x - 10) / Math.max(1, plotWidth - 20)) * endTime;
    return Math.max(0, Math.min(endTime, Math.round(raw)));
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

  // Axis ticks
  const ticks = useMemo(() => {
    const targetCount = Math.max(4, Math.min(18, Math.floor(plotWidth / 85)));
    const rawStep = endTime / targetCount;
    const mag = 10 ** Math.floor(Math.log10(Math.max(1, rawStep)));
    const nice = [1, 2, 5, 10].find((m) => m * mag >= rawStep) ?? 10;
    const step = Math.max(1, nice * mag);
    const out: number[] = [];
    for (let t = 0; t <= endTime; t += step) out.push(t);
    if (out[out.length - 1] !== endTime) out.push(endTime);
    return out;
  }, [endTime, plotWidth]);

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
            t = <strong>{currentTime}</strong> / {trace?.endTime ?? 0} {trace?.timescale ?? 'ns'}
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
          <button
            type="button"
            className="icon-btn compact"
            onClick={() => setTimeZoom((z) => Math.max(1, Number((z / 1.4).toFixed(2))))}
            disabled={timeZoom <= 1}
            data-tooltip="時間軸を縮小"
            data-tooltip-align="right"
            aria-label="時間軸を縮小"
          >
            <ZoomOut size={13} />
          </button>
          <button
            type="button"
            className="icon-btn compact"
            onClick={() => setTimeZoom((z) => Math.min(8, Number((z * 1.4).toFixed(2))))}
            data-tooltip="時間軸を拡大"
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
        <div className="console-body">
          {!trace || trace.console.length === 0 ? (
            <div className="console-empty">$display 出力はありません</div>
          ) : (
            trace.console.map((entry, idx) => (
              <button
                key={idx}
                type="button"
                className={`console-line ${entry.level}`}
                onClick={() => onChangeTime(entry.t)}
                title="クリックしてこの時刻へタイムトラベル"
              >
                <span className="console-time">t={entry.t}</span>
                <span className="console-text">{entry.text}</span>
              </button>
            ))
          )}
        </div>
      ) : !trace ? (
        <div className="console-empty">「実行」を押すと波形が表示されます</div>
      ) : (
        <div className="wave-split">
          {/* Left Signal Labels + Live Value at Current Cursor */}
          <div className="wave-names-col">
            <div className="wave-names-head">信号 ({displayedSignals.length})</div>
            {displayedSignals.map((sig) => {
              const sampled = sampleSignalAtTime(trace.changes[sig.path], currentTime, sig.width);
              const valStr = formatBitsWithEnum(sampled.value, radix, sig.enumLabels, sig.signed);
              const shortPath = sig.path.replace(`${trace.topModule}.`, '');
              return (
                <div
                  key={sig.path}
                  className={`wave-name-row ${sampled.changedAtT ? 'hot' : ''}`}
                  title={`${sig.path} [${sig.width}bit] = ${sampled.value}`}
                >
                  <span className="wave-sig-name">{shortPath}</span>
                  <span className="wave-sig-val" style={{ color: bitStrokeColor(sampled.value) }}>
                    {valStr}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Right 1:1 Pixel SVG Waveform Canvas */}
          <div
            className="wave-canvas-col"
            ref={waveAreaRef}
            onPointerDown={(e) => {
              scrubbingRef.current = true;
              e.currentTarget.setPointerCapture(e.pointerId);
              updateScrubFromClientX(e.clientX);
            }}
            onPointerMove={(e) => {
              if (!scrubbingRef.current) return;
              updateScrubFromClientX(e.clientX);
            }}
            onPointerUp={() => {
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
                      x={x + 3}
                      y={16}
                      fill="#94a3b8"
                      fontSize={10}
                      fontFamily="ui-monospace, Menlo, monospace"
                    >
                      {t}
                    </text>
                  </g>
                );
              })}

              {/* Signal Waveforms */}
              {displayedSignals.map((sig, rowIdx) => {
                const topY = AXIS_H + rowIdx * ROW_H;
                const yHi = topY + 6;
                const yMid = topY + ROW_H / 2;
                const yLo = topY + ROW_H - 6;
                const list = trace.changes[sig.path] ?? [];

                return (
                  <g key={sig.path}>
                    <line
                      x1={0}
                      y1={topY + ROW_H}
                      x2={plotWidth}
                      y2={topY + ROW_H}
                      stroke="#162033"
                      strokeWidth={1}
                    />
                    {list.map((seg, i) => {
                      const t0 = seg.t;
                      const t1 = i + 1 < list.length ? list[i + 1].t : endTime;
                      const x0 = timeToX(t0);
                      const x1 = Math.max(x0 + 1, timeToX(t1));
                      const color = bitStrokeColor(seg.v);

                      if (sig.width === 1) {
                        const y = seg.v === '1' ? yHi : seg.v === '0' ? yLo : yMid;
                        const prev = i > 0 ? list[i - 1] : null;
                        const prevY = prev
                          ? prev.v === '1'
                            ? yHi
                            : prev.v === '0'
                              ? yLo
                              : yMid
                          : y;
                        return (
                          <g key={i}>
                            {prev && prevY !== y && (
                              <line
                                x1={x0}
                                y1={prevY}
                                x2={x0}
                                y2={y}
                                stroke={color}
                                strokeWidth={1.6}
                              />
                            )}
                            {seg.v === '1' && (
                              <rect
                                x={x0}
                                y={yHi}
                                width={x1 - x0}
                                height={yLo - yHi}
                                fill="rgba(56, 189, 248, 0.08)"
                              />
                            )}
                            <line x1={x0} y1={y} x2={x1} y2={y} stroke={color} strokeWidth={1.8} />
                          </g>
                        );
                      }

                      // Multi-bit bus hexagon segment
                      const bevel = Math.min(4, (x1 - x0) / 3);
                      const pts = `${x0},${yMid} ${x0 + bevel},${yHi} ${x1 - bevel},${yHi} ${x1},${yMid} ${x1 - bevel},${yLo} ${x0 + bevel},${yLo}`;
                      const label = formatBitsWithEnum(seg.v, radix, sig.enumLabels, sig.signed);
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
                              seg.v.includes('X')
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
              })}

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
      )}
    </section>
  );
};
