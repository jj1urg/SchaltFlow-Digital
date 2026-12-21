import React, { useRef, useState } from 'react';
import {
  Binary,
  BookOpen,
  Clock,
  Download,
  FilePlus2,
  FolderOpen,
  HelpCircle,
  Loader2,
  MessageSquarePlus,
  Play,
  Save,
} from 'lucide-react';
import { DIGITAL_SAMPLES } from '../core/samples';
import { formatSimTime, parseSimTimeInput, SIM_TIME_PRESETS } from '../core/simConfig';
import { APP_VERSION } from '../core/version';
import { CloudSyncToolbarControls, CloudSyncToolbarProps, HubBackButton } from './CloudSyncUi';

interface TopBarProps {
  projectName: string;
  onRenameProject: (name: string) => void;
  isSimulating: boolean;
  onRunSim: () => void;
  maxSimTime: number;
  onChangeMaxSimTime: (ns: number) => void;
  onSelectSample: (sampleId: string) => void;
  onNewProject: () => void;
  onSaveProjectFile: () => void;
  onLoadProjectFile: (file: File) => void;
  onExportVcd: () => void;
  canExportVcd: boolean;
  onOpenFeedback: () => void;
  onOpenHelp: () => void;
  cloudSync: CloudSyncToolbarProps;
}

export const TopBar: React.FC<TopBarProps> = ({
  projectName,
  onRenameProject,
  isSimulating,
  onRunSim,
  maxSimTime,
  onChangeMaxSimTime,
  onSelectSample,
  onNewProject,
  onSaveProjectFile,
  onLoadProjectFile,
  onExportVcd,
  canExportVcd,
  onOpenFeedback,
  onOpenHelp,
  cloudSync,
}) => {
  const openFileRef = useRef<HTMLInputElement>(null);
  const [editingCustomTime, setEditingCustomTime] = useState(false);
  const [customTimeText, setCustomTimeText] = useState('');

  const isPresetTime = SIM_TIME_PRESETS.some((p) => p.ns === maxSimTime);

  const commitCustomTime = () => {
    const parsed = parseSimTimeInput(customTimeText);
    setEditingCustomTime(false);
    if (parsed !== null && parsed !== maxSimTime) {
      onChangeMaxSimTime(parsed);
    }
  };

  return (
    <header className="topbar">
      <div className="topbar-row main-toolbar">
        {/* Left: Hub Back + Brand + Project Name */}
        <div className="toolbar-group brand-group">
          <HubBackButton />
          <div className="brand-logo" title={`SchaltFlow Digital ${APP_VERSION.full}`}>
            <Binary size={18} className="accent-blue" />
            <span className="brand-logo-text">
              SchaltFlow <span className="accent-blue">Digital</span>
            </span>
            <span className="brand-version">{APP_VERSION.short}</span>
          </div>
          <input
            className="project-name-input"
            value={projectName}
            onChange={(e) => onRenameProject(e.target.value)}
            aria-label="プロジェクト名"
          />
        </div>

        {/* Center: Run Simulation + Samples */}
        <div className="toolbar-group">
          <button
            type="button"
            className="pill-btn primary-run-btn"
            onClick={onRunSim}
            disabled={isSimulating}
            data-tooltip="シミュレーションを実行 (Ctrl/Cmd + Enter)"
          >
            {isSimulating ? <Loader2 size={14} className="cloud-spin" /> : <Play size={14} />}
            <span>{isSimulating ? '実行中...' : '実行'}</span>
          </button>

          {editingCustomTime ? (
            <label
              className="select-pill sim-time-custom-pill"
              data-tooltip="上限時間を入力 (例: 20us, 200us, 1ms, 5000ns) して Enter"
            >
              <Clock size={13} />
              <input
                type="text"
                className="sim-time-custom-input"
                value={customTimeText}
                autoFocus
                placeholder="例: 100us"
                aria-label="カスタムシミュレーション上限時間"
                onChange={(e) => setCustomTimeText(e.target.value)}
                onBlur={commitCustomTime}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitCustomTime();
                  } else if (e.key === 'Escape') {
                    setEditingCustomTime(false);
                  }
                }}
              />
            </label>
          ) : (
            <label
              className="select-pill"
              data-tooltip="シミュレーション時間上限 (長いテストベンチは 100µs〜1ms へ拡張)"
            >
              <Clock size={13} />
              <select
                value={String(maxSimTime)}
                aria-label="シミュレーション時間上限"
                onChange={(e) => {
                  if (e.target.value === '__custom__') {
                    setCustomTimeText(formatSimTime(maxSimTime).replace(/\s+/g, ''));
                    setEditingCustomTime(true);
                    return;
                  }
                  const ns = Number(e.target.value);
                  if (Number.isFinite(ns) && ns > 0) {
                    onChangeMaxSimTime(ns);
                  }
                }}
              >
                {!isPresetTime && (
                  <option value={String(maxSimTime)}>{formatSimTime(maxSimTime)}</option>
                )}
                {SIM_TIME_PRESETS.map((p) => (
                  <option key={p.ns} value={String(p.ns)}>
                    {p.label}
                  </option>
                ))}
                <option value="__custom__">カスタム...</option>
              </select>
            </label>
          )}
        </div>

        {/* Right: New / Save / Open / VCD / CloudSync / Samples / Feedback / Help (consistent order with Logic & Analog) */}
        <div className="toolbar-group right-group">
          <button
            type="button"
            className="icon-btn"
            onClick={onNewProject}
            data-tooltip="新規プロジェクトを作成"
            data-tooltip-align="right"
            aria-label="新規プロジェクトを作成"
          >
            <FilePlus2 size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={onSaveProjectFile}
            data-tooltip="プロジェクトを保存 (.sdproj.json)"
            data-tooltip-align="right"
            aria-label="プロジェクトを保存"
          >
            <Save size={15} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => openFileRef.current?.click()}
            data-tooltip="プロジェクトファイルを開く (.sdproj.json)"
            data-tooltip-align="right"
            aria-label="プロジェクトを開く"
          >
            <FolderOpen size={15} />
          </button>
          <input
            ref={openFileRef}
            type="file"
            accept=".json,.sdproj.json"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) {
                onLoadProjectFile(f);
                e.target.value = '';
              }
            }}
          />
          <button
            type="button"
            className="icon-btn"
            onClick={onExportVcd}
            disabled={!canExportVcd}
            data-tooltip="VCD 波形ファイルをダウンロード (.vcd)"
            data-tooltip-align="right"
            aria-label="VCD 波形ファイルをダウンロード"
          >
            <Download size={15} />
          </button>

          <div className="divider" />

          <CloudSyncToolbarControls {...cloudSync} />

          <div className="divider" />

          <label
            className="select-pill"
            data-tooltip="組み込みマルチファイルサンプルを読み込み"
            data-tooltip-align="right"
          >
            <BookOpen size={13} />
            <select
              defaultValue=""
              aria-label="サンプルを読み込む"
              onChange={(e) => {
                if (e.target.value) {
                  onSelectSample(e.target.value);
                  e.target.value = '';
                }
              }}
            >
              <option value="" disabled>
                サンプル...
              </option>
              {DIGITAL_SAMPLES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            className="icon-btn"
            onClick={onOpenFeedback}
            data-tooltip="フィードバック / 不具合報告 (GitHub Issue)"
            data-tooltip-align="right"
            aria-label="フィードバックを送る"
          >
            <MessageSquarePlus size={15} />
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={onOpenHelp}
            data-tooltip="使い方ガイド・ショートカット (?)"
            data-tooltip-align="right"
            aria-label="使い方ガイドを開く"
          >
            <HelpCircle size={15} />
          </button>
        </div>
      </div>
    </header>
  );
};
