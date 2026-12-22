import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Code2, Layers } from 'lucide-react';
import { CloudConflictModal } from './components/CloudSyncUi';
import { CodePanel } from './components/CodePanel';
import { HelpModal } from './components/HelpModal';
import { NewProjectModal } from './components/NewProjectModal';
import { TopBar } from './components/TopBar';
import { VisualizerCanvas } from './components/VisualizerCanvas';
import { WaveformDock } from './components/WaveformDock';
import { buildFeedbackIssueUrl } from './core/feedback';
import type { DigitalPackageEntry } from './core/moduleTree';
import { parseHdlProject } from './core/parser';
import {
  closeFileTab,
  createBlankDigitalProject,
  NewProjectChoice,
  openFileTab,
  removeFileFromProject,
  removeModuleFromProject,
  removePackageOrHeaderFromProject,
  renameFileInProject,
  renameModuleInProject,
  renamePackageInProject,
  reorderFileTabs,
  resolveOpenFileIds,
  shouldConfirmBeforeLoadSample,
  shouldConfirmBeforeNewProject,
  shouldConfirmBeforeOpenCloudProject,
} from './core/projectLifecycle';
import { createProjectFromSample, DIGITAL_SAMPLES } from './core/samples';
import { createSimEngineClient, SimEngineClient } from './core/simClient';
import { formatSimTime } from './core/simConfig';
import { exportVcd, sampleAtTime } from './core/simulator';
import type {
  DigitalProject,
  HdlSourceFile,
  InputMode,
  SignalRadixSetting,
  SimResult,
  VisualizerView,
  WaveformRadix,
} from './core/types';
import { setSignalFracBitsOverride, setSignalRadixOverride } from './core/waveformAnalog';
import { APP_VERSION } from './core/version';
import { useCloudSync } from './store/useCloudSync';

const STORAGE_PROJECT_KEY = 'schaltflow-digital:project';
const STORAGE_INPUT_MODE_KEY = 'schaltflow-digital:inputMode';

function loadInitialProject(): DigitalProject {
  try {
    const raw = window.localStorage.getItem(STORAGE_PROJECT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DigitalProject>;
      if (parsed && Array.isArray(parsed.files)) {
        const savedInput = window.localStorage.getItem(STORAGE_INPUT_MODE_KEY) as InputMode | null;
        return {
          version: 1,
          name: parsed.name || 'Untitled Digital Project',
          topModule: parsed.topModule || '',
          activeFileId: parsed.activeFileId || parsed.files[0]?.id || '',
          files: parsed.files,
          watchedSignals: Array.isArray(parsed.watchedSignals) ? parsed.watchedSignals : [],
          settings: {
            inputMode: savedInput || parsed.settings?.inputMode || 'auto',
            maxSimTime: parsed.settings?.maxSimTime || 2000,
            radix: parsed.settings?.radix || 'hex',
            fracBits: parsed.settings?.fracBits ?? 0,
            signalRadix: parsed.settings?.signalRadix,
            signalFracBits: parsed.settings?.signalFracBits,
          },
        };
      }
    }
  } catch {
    // ignore storage errors
  }
  const initial = createProjectFromSample('traffic_fsm');
  try {
    const savedInput = window.localStorage.getItem(STORAGE_INPUT_MODE_KEY) as InputMode | null;
    if (savedInput === 'auto' || savedInput === 'trackpad' || savedInput === 'mouse') {
      initial.settings.inputMode = savedInput;
    }
  } catch {
    // ignore
  }
  return initial;
}

export const App: React.FC = () => {
  const [project, setProject] = useState<DigitalProject>(() => loadInitialProject());
  const [simResult, setSimResult] = useState<SimResult | null>(null);
  const [isSimulating, setIsSimulating] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [view, setView] = useState<VisualizerView>('fsm');
  const [scopePath, setScopePath] = useState('');
  const [selectedFsmId, setSelectedFsmId] = useState('');
  const [codeWidth, setCodeWidth] = useState(() =>
    typeof window !== 'undefined' ? Math.max(300, Math.round(window.innerWidth * 0.5)) : 640,
  );
  const [dockHeight, setDockHeight] = useState(() =>
    typeof window !== 'undefined' ? Math.max(200, Math.round(window.innerHeight * 0.35)) : 300,
  );
  const [toast, setToast] = useState<string | null>(null);
  const [conflictModalOpen, setConflictModalOpen] = useState(false);
  const [helpModalOpen, setHelpModalOpen] = useState(false);
  const [pendingReplaceAction, setPendingReplaceAction] = useState<
    | null
    | { kind: 'new_project' }
    | { kind: 'load_sample'; sampleId: string; sampleName: string }
    | { kind: 'open_cloud'; projectId: string; projectName?: string }
  >(null);
  const [isPristineBlank, setIsPristineBlank] = useState(false);

  // Touch / compact responsive detection (consistent with Logic & Analog)
  const [isCompact, setIsCompact] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 860 : false,
  );
  const [isTouchUi, setIsTouchUi] = useState(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(pointer: coarse)').matches || window.innerWidth < 860
      : false,
  );
  const [mobilePane, setMobilePane] = useState<'code' | 'vis' | 'wave'>('vis');

  const engineRef = useRef<SimEngineClient | null>(null);
  const runSeqRef = useRef(0);
  const initialProjectRef = useRef(project);
  const toastTimerRef = useRef<number | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  useEffect(() => {
    const onResize = () => {
      const narrow = window.innerWidth < 860;
      const coarse = window.matchMedia('(pointer: coarse)').matches;
      setIsCompact(narrow);
      setIsTouchUi(coarse || narrow);
      setCodeWidth((prev) => Math.max(260, Math.min(Math.round(window.innerWidth * 0.7), prev)));
      setDockHeight((prev) => Math.max(150, Math.min(Math.round(window.innerHeight * 0.65), prev)));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // '?' shortcut to open Help guide when not typing in an input/textarea
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '?' || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      e.preventDefault();
      setHelpModalOpen((v) => !v);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Persist project & inputMode in schaltflow-digital:* namespace
  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_PROJECT_KEY, JSON.stringify(project));
      window.localStorage.setItem(STORAGE_INPUT_MODE_KEY, project.settings.inputMode);
    } catch {
      // ignore quota errors
    }
  }, [project]);

  // Available module names for Top selector
  const availableModules = useMemo(() => {
    try {
      return parseHdlProject(project.files).moduleOrder;
    } catch {
      return [];
    }
  }, [project.files]);

  const runSimForProject = useCallback(
    async (targetProj: DigitalProject, silentToast = false) => {
      if (targetProj.files.length === 0) {
        runSeqRef.current += 1;
        setIsSimulating(false);
        setIsPlaying(false);
        setSimResult(null);
        if (!silentToast) {
          notify('シミュレーションする HDL ファイルがありません');
        }
        return;
      }
      if (!engineRef.current) engineRef.current = createSimEngineClient();
      const runId = ++runSeqRef.current;
      setIsSimulating(true);
      setIsPlaying(false);
      try {
        const res = await engineRef.current.run(targetProj.files, {
          topModule: targetProj.topModule || undefined,
          maxTime: targetProj.settings.maxSimTime || 2000,
        });
        if (res.aborted || runId !== runSeqRef.current) return;
        setSimResult(res);
        if (res.ok && res.elaborated && res.trace) {
          // Focus first child DUT if root is a testbench, else root
          const rootInst = res.elaborated.instanceMap[res.elaborated.rootPath];
          const preferredScope =
            rootInst && rootInst.children.length > 0
              ? rootInst.children[0]
              : res.elaborated.rootPath;
          setScopePath((prev) =>
            prev && res.elaborated!.instanceMap[prev] ? prev : preferredScope,
          );
          if (res.elaborated.fsms.length > 0) {
            setSelectedFsmId((prev) =>
              res.elaborated!.fsms.some((f) => f.id === prev) ? prev : res.elaborated!.fsms[0].id,
            );
          } else {
            setSelectedFsmId('');
            setView((cur) => (cur === 'fsm' ? 'process' : cur));
          }

          // Start cursor near an interesting midpoint or 0
          const ts = res.trace.timestamps;
          setCurrentTime(ts.length > 2 ? ts[Math.min(ts.length - 1, 2)] : 0);

          if (!silentToast) {
            notify(
              `シミュレーション完了 (${formatSimTime(res.trace.endTime)}, ${res.stats.eventsProcessed.toLocaleString()} events, ${res.stats.elapsedMs.toFixed(1)}ms)`,
            );
          }
        } else if (!silentToast) {
          const errCount = res.diagnostics.filter((d) => d.severity === 'error').length;
          notify(`シミュレーションエラー (${errCount} 件)`);
        }
      } finally {
        if (runId === runSeqRef.current) {
          setIsSimulating(false);
        }
      }
    },
    [notify],
  );

  // Initialize Web Worker engine and run initial simulation (React StrictMode safe)
  useEffect(() => {
    engineRef.current = createSimEngineClient();
    if (initialProjectRef.current.files.length > 0) {
      void runSimForProject(initialProjectRef.current, true);
    }
    return () => {
      engineRef.current?.dispose();
      engineRef.current = null;
    };
  }, [runSimForProject]);

  // Playback timer stepping smoothly through trace timestamps
  useEffect(() => {
    if (!isPlaying || !simResult?.trace) return;
    const ts = simResult.trace.timestamps;
    if (ts.length <= 1) {
      setIsPlaying(false);
      return;
    }
    const timer = window.setInterval(() => {
      setCurrentTime((cur) => {
        const next = ts.find((t) => t > cur);
        if (next === undefined) {
          return ts[0];
        }
        return next;
      });
    }, 340);
    return () => window.clearInterval(timer);
  }, [isPlaying, simResult?.trace]);

  // Time-travel snapshot at currentTime (O(log N) binary search, zero re-simulation)
  const snapshot = useMemo(() => {
    if (!simResult?.trace) return null;
    return sampleAtTime(simResult.trace, currentTime, simResult.elaborated);
  }, [simResult, currentTime]);

  // Cloud Sync (SchaltFlow Hub `/api/projects`, appType: 'digital')
  const cloudSync = useCloudSync<DigitalProject>({
    appType: 'digital',
    project,
    projectName: project.name,
    onApplyRemoteProject: (remoteData, meta) => {
      const normalized: DigitalProject = {
        ...remoteData,
        name: meta.name || remoteData.name,
      };
      setProject(normalized);
      setIsPristineBlank(false);
      void runSimForProject(normalized, true);
    },
    onNotify: notify,
  });

  useEffect(() => {
    if (cloudSync.syncState.conflict) {
      setConflictModalOpen(true);
    }
  }, [cloudSync.syncState.conflict]);

  const resetToBlankProject = useCallback(
    (toastMsg = '新規プロジェクトを作成しました') => {
      const blank = createBlankDigitalProject(project.settings.inputMode);
      cloudSync.detachToLocal();
      setProject(blank);
      setIsPristineBlank(true);
      setView('process');
      setPendingReplaceAction(null);
      void runSimForProject(blank, true);
      notify(toastMsg);
    },
    [cloudSync, notify, project.settings.inputMode, runSimForProject],
  );

  const applySampleProject = useCallback(
    (sampleId: string, toastMsg?: string) => {
      const next = createProjectFromSample(sampleId);
      next.settings.inputMode = project.settings.inputMode;
      cloudSync.detachToLocal();
      setProject(next);
      setIsPristineBlank(false);
      setPendingReplaceAction(null);
      setView(sampleId === 'alu_pipeline' ? 'hierarchy' : 'fsm');
      void runSimForProject(next, Boolean(toastMsg));
      if (toastMsg) notify(toastMsg);
    },
    [cloudSync, notify, project.settings.inputMode, runSimForProject],
  );

  const handleRequestNewProject = () => {
    const needConfirm = shouldConfirmBeforeNewProject({
      syncStatus: cloudSync.syncState.status,
      linkedProjectId: cloudSync.syncState.projectId,
      isPristineBlank,
    });
    if (!needConfirm) {
      resetToBlankProject();
      return;
    }
    setPendingReplaceAction({ kind: 'new_project' });
  };

  const openFileIds = useMemo(() => resolveOpenFileIds(project), [project]);

  const handleSelectSample = (sampleId: string) => {
    if (!shouldConfirmBeforeLoadSample(openFileIds.length)) {
      applySampleProject(sampleId);
      return;
    }
    const sampleName = DIGITAL_SAMPLES.find((s) => s.id === sampleId)?.name ?? sampleId;
    setPendingReplaceAction({ kind: 'load_sample', sampleId, sampleName });
  };

  const handleRequestOpenCloudProject = (projectId: string) => {
    const needConfirm = shouldConfirmBeforeOpenCloudProject({
      targetProjectId: projectId,
      syncStatus: cloudSync.syncState.status,
      linkedProjectId: cloudSync.syncState.projectId,
      isPristineBlank,
    });
    if (!needConfirm) {
      void cloudSync.openCloudProject(projectId);
      return;
    }
    const targetName = cloudSync.cloudProjects.find((p) => p.id === projectId)?.name;
    setPendingReplaceAction({ kind: 'open_cloud', projectId, projectName: targetName });
  };

  const handleReplaceChoice = async (choice: NewProjectChoice) => {
    const action = pendingReplaceAction;
    if (choice === 'cancel' || !action) {
      setPendingReplaceAction(null);
      return;
    }
    const execute = async (msg: string) => {
      if (action.kind === 'load_sample') {
        applySampleProject(action.sampleId, msg);
      } else if (action.kind === 'open_cloud') {
        setPendingReplaceAction(null);
        await cloudSync.openCloudProject(action.projectId);
        if (msg) notify(msg);
      } else {
        resetToBlankProject(msg);
      }
    };
    const doneLabel =
      action.kind === 'load_sample'
        ? `サンプル「${action.sampleName}」を読み込みました`
        : action.kind === 'open_cloud'
          ? `クラウドプロジェクト「${action.projectName ?? ''}」を開きました`
          : '新規プロジェクトを作成しました';
    if (choice === 'save_cloud') {
      const saved = await cloudSync.saveToCloudNow();
      if (saved) {
        await execute(`クラウドへ保存し、${doneLabel}`);
      }
      return;
    }
    if (choice === 'save_local') {
      handleSaveProjectFile();
      await execute(`ローカルへ保存し、${doneLabel}`);
      return;
    }
    await execute(
      action.kind === 'load_sample'
        ? `前のタブを閉じてサンプル「${action.sampleName}」を読み込みました`
        : action.kind === 'open_cloud'
          ? ''
          : '前のプロジェクトを破棄し、新規プロジェクトを作成しました',
    );
  };

  const handleUpdateFileContent = (id: string, content: string) => {
    setIsPristineBlank(false);
    setProject((prev) => ({
      ...prev,
      files: prev.files.map((f) => (f.id === id ? { ...f, content } : f)),
    }));
  };

  const handleAddFile = () => {
    const idx = project.files.length + 1;
    const defaultName = project.files.length === 0 ? 'top.sv' : `module_${idx}.sv`;
    const name = window.prompt('新規ファイル名 (.sv / .v / .svh)', defaultName);
    if (!name || !name.trim()) return;
    const clean = name.trim();
    const id = `file_${Date.now()}`;
    const modName = clean.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_]/g, '_') || `module_${idx}`;
    const newFile: HdlSourceFile = {
      id,
      name: clean,
      content: `module ${modName} (\n  input  logic clk,\n  input  logic rst_n\n);\n\nendmodule\n`,
    };
    setIsPristineBlank(false);
    setProject((prev) => ({
      ...prev,
      activeFileId: id,
      openFileIds: [...resolveOpenFileIds(prev), id],
      topModule: prev.topModule || modName,
      files: [...prev.files, newFile],
    }));
  };

  const handleCloseTab = (id: string) => {
    setProject((prev) => closeFileTab(prev, id));
  };

  const handleReorderTabs = (fromId: string, toId: string, position: 'before' | 'after') => {
    setProject((prev) => reorderFileTabs(prev, fromId, toId, position));
  };

  const handleRenameFile = (id: string, nextName: string) => {
    setIsPristineBlank(false);
    setProject((prev) => renameFileInProject(prev, id, nextName));
  };

  const handleRenameModule = (oldName: string, nextName: string, fileId?: string) => {
    const res = renameModuleInProject(project, oldName, nextName, fileId);
    if (!res.renamed) {
      notify(`モジュール名 "${nextName}" は無効または変更できません`);
      return;
    }
    setIsPristineBlank(false);
    setProject(res.project);
    notify(`モジュール名を "${oldName}" → "${nextName}" に変更しました`);
  };

  const handleRenamePackage = (entry: DigitalPackageEntry, nextName: string) => {
    if (entry.kind === 'header') {
      handleRenameFile(entry.fileId, nextName);
      return;
    }
    const res = renamePackageInProject(project, entry.name, nextName);
    if (!res.renamed) {
      notify(`パッケージ名 "${nextName}" は無効または変更できません`);
      return;
    }
    setIsPristineBlank(false);
    setProject(res.project);
    notify(`パッケージ名を "${entry.name}" → "${nextName}" に変更しました`);
  };

  const handleDeleteFile = (id: string) => {
    setIsPristineBlank(false);
    const next = removeFileFromProject(project, id);
    setProject(next);
    if (next.files.length === 0) {
      setIsPlaying(false);
      setSimResult(null);
    }
  };

  const handleDeleteModule = (moduleName: string, fileId?: string) => {
    const res = removeModuleFromProject(project, moduleName, fileId);
    if (!res.removed) return;
    setIsPristineBlank(false);
    setProject(res.project);
    if (res.project.files.length === 0) {
      setIsPlaying(false);
      setSimResult(null);
    }
    notify(`モジュール "${moduleName}" を削除しました`);
  };

  const handleDeletePackage = (entry: DigitalPackageEntry) => {
    const res = removePackageOrHeaderFromProject(project, entry);
    if (!res.removed) return;
    setIsPristineBlank(false);
    setProject(res.project);
    if (res.project.files.length === 0) {
      setIsPlaying(false);
      setSimResult(null);
    }
    notify(`"${entry.name}" を削除しました`);
  };

  const handleCreateStarterTemplate = () => {
    const starter = createBlankDigitalProject(project.settings.inputMode);
    const next: DigitalProject = {
      ...project,
      topModule: starter.topModule,
      activeFileId: starter.activeFileId,
      files: starter.files,
      watchedSignals: starter.watchedSignals,
    };
    setIsPristineBlank(false);
    setProject(next);
    setView('process');
    void runSimForProject(next, false);
  };

  const handleUploadFiles = (fileList: FileList) => {
    const reads = Array.from(fileList).map(
      (file) =>
        new Promise<HdlSourceFile>((resolve) => {
          const reader = new FileReader();
          reader.onload = () =>
            resolve({
              id: `up_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              name: file.name,
              content: typeof reader.result === 'string' ? reader.result : '',
            });
          reader.readAsText(file);
        }),
    );
    void Promise.all(reads).then((loaded) => {
      if (loaded.length === 0) return;
      setIsPristineBlank(false);
      setProject((prev) => ({
        ...prev,
        activeFileId: loaded[0].id,
        openFileIds: [...resolveOpenFileIds(prev), ...loaded.map((f) => f.id)],
        files: [...prev.files, ...loaded],
      }));
      notify(`${loaded.length} 件の HDL ファイルを読み込みました`);
    });
  };

  const handleToggleWatchSignal = (path: string) => {
    setProject((prev) => {
      const exists = prev.watchedSignals.includes(path);
      return {
        ...prev,
        watchedSignals: exists
          ? prev.watchedSignals.filter((p) => p !== path)
          : [...prev.watchedSignals, path],
      };
    });
  };

  const handleSaveProjectFile = () => {
    const blob = new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(project.name || 'schaltflow-digital').replace(/\s+/g, '_')}.sdproj.json`;
    a.click();
    URL.revokeObjectURL(url);
    notify('プロジェクトファイル (.sdproj.json) を保存しました');
  };

  const handleLoadProjectFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const text = typeof reader.result === 'string' ? reader.result : '';
        const parsed = JSON.parse(text) as DigitalProject;
        if (!parsed || !Array.isArray(parsed.files) || parsed.files.length === 0) {
          notify('不正なプロジェクトファイルです');
          return;
        }
        cloudSync.detachToLocal();
        setProject(parsed);
        setIsPristineBlank(false);
        void runSimForProject(parsed, false);
      } catch {
        notify('プロジェクトファイルの読み込みに失敗しました');
      }
    };
    reader.readAsText(file);
  };

  const handleExportVcd = () => {
    if (!simResult?.trace) return;
    const vcd = exportVcd(simResult.trace);
    const blob = new Blob([vcd], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(project.topModule || 'waveform').replace(/\s+/g, '_')}.vcd`;
    a.click();
    URL.revokeObjectURL(url);
    notify('VCD ファイル (.vcd) をダウンロードしました');
  };

  const handleOpenFeedback = () => {
    const url = buildFeedbackIssueUrl(APP_VERSION.full, {
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio,
      isTouchUi,
      coarsePointer: window.matchMedia('(pointer: coarse)').matches,
      maxTouchPoints: navigator.maxTouchPoints ?? 0,
      isStandalone: window.matchMedia('(display-mode: standalone)').matches,
      inputMode: project.settings.inputMode,
      userAgent: navigator.userAgent,
      settingsSummary: `view=${view}, radix=${project.settings.radix}, files=${project.files.length}`,
    });
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  // Drag handle to resize desktop CodePanel width
  const startCodeResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = codeWidth;
    const onMove = (ev: PointerEvent) => {
      const next = Math.max(260, Math.min(window.innerWidth * 0.7, startW + (ev.clientX - startX)));
      setCodeWidth(Math.round(next));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const codeNode = (
    <CodePanel
      files={project.files}
      openFileIds={openFileIds}
      activeFileId={project.activeFileId}
      onSelectFile={(id) => setProject((p) => openFileTab(p, id))}
      onUpdateFileContent={handleUpdateFileContent}
      onAddFile={handleAddFile}
      onCloseTab={handleCloseTab}
      onReorderTabs={handleReorderTabs}
      onRenameFile={handleRenameFile}
      onRenameModule={handleRenameModule}
      onRenamePackage={handleRenamePackage}
      onDeleteFile={handleDeleteFile}
      onDeleteModule={handleDeleteModule}
      onDeletePackage={handleDeletePackage}
      onUploadFiles={handleUploadFiles}
      onSelectSample={handleSelectSample}
      onCreateStarterTemplate={handleCreateStarterTemplate}
      topModule={project.topModule || simResult?.elaborated?.topModule || ''}
      availableModules={availableModules}
      onChangeTopModule={(top) => setProject((p) => ({ ...p, topModule: top }))}
      diagnostics={simResult?.diagnostics ?? []}
      outputFiles={simResult?.trace?.outputFiles ?? []}
      onRunSim={() => void runSimForProject(project)}
    />
  );

  const visNode = (
    <VisualizerCanvas
      elaborated={simResult?.elaborated ?? null}
      snapshot={snapshot}
      view={view}
      onChangeView={setView}
      scopePath={scopePath}
      onChangeScopePath={setScopePath}
      selectedFsmId={selectedFsmId}
      onChangeFsmId={setSelectedFsmId}
      inputMode={project.settings.inputMode}
      onChangeInputMode={(inputMode: InputMode) =>
        setProject((p) => ({ ...p, settings: { ...p.settings, inputMode } }))
      }
      radix={project.settings.radix}
      onToggleWatchSignal={handleToggleWatchSignal}
    />
  );

  const waveNode = (
    <WaveformDock
      trace={simResult?.trace ?? null}
      currentTime={currentTime}
      onChangeTime={(t) => {
        setIsPlaying(false);
        setCurrentTime(t);
      }}
      isPlaying={isPlaying}
      onTogglePlay={() => setIsPlaying((v) => !v)}
      watchedSignals={project.watchedSignals}
      onToggleWatchSignal={handleToggleWatchSignal}
      radix={project.settings.radix}
      onChangeRadix={(radix: WaveformRadix) =>
        setProject((p) => ({ ...p, settings: { ...p.settings, radix } }))
      }
      fracBits={project.settings.fracBits ?? 0}
      onChangeFracBits={(fracBits: number) =>
        setProject((p) => ({ ...p, settings: { ...p.settings, fracBits } }))
      }
      signalRadixOverrides={project.settings.signalRadix ?? {}}
      onChangeSignalRadix={(path: string, setting: SignalRadixSetting) =>
        setProject((p) => ({
          ...p,
          settings: {
            ...p.settings,
            signalRadix: setSignalRadixOverride(p.settings.signalRadix, path, setting),
          },
        }))
      }
      signalFracBitsOverrides={project.settings.signalFracBits ?? {}}
      onChangeSignalFracBits={(path: string, nextFrac: number | undefined) =>
        setProject((p) => ({
          ...p,
          settings: {
            ...p.settings,
            signalFracBits: setSignalFracBitsOverride(p.settings.signalFracBits, path, nextFrac),
          },
        }))
      }
      onExportVcd={handleExportVcd}
      onNotify={notify}
      height={isCompact ? 9999 : dockHeight}
      onResizeHeight={setDockHeight}
    />
  );

  return (
    <div className={`app-shell ${isTouchUi ? 'touch-ui' : ''}`}>
      <TopBar
        projectName={project.name}
        onRenameProject={(name) => {
          setIsPristineBlank(false);
          setProject((p) => ({ ...p, name }));
        }}
        isSimulating={isSimulating}
        onRunSim={() => void runSimForProject(project)}
        maxSimTime={project.settings.maxSimTime || 2000}
        onChangeMaxSimTime={(maxSimTime) => {
          const nextProj: DigitalProject = {
            ...project,
            settings: { ...project.settings, maxSimTime },
          };
          setProject(nextProj);
          void runSimForProject(nextProj);
        }}
        onSelectSample={handleSelectSample}
        onNewProject={handleRequestNewProject}
        onSaveProjectFile={handleSaveProjectFile}
        onLoadProjectFile={handleLoadProjectFile}
        onExportVcd={handleExportVcd}
        canExportVcd={Boolean(simResult?.trace)}
        onOpenFeedback={handleOpenFeedback}
        onOpenHelp={() => setHelpModalOpen(true)}
        cloudSync={{
          authChecked: cloudSync.authChecked,
          user: cloudSync.user,
          quota: cloudSync.quota,
          syncState: cloudSync.syncState,
          cloudProjects: cloudSync.cloudProjects,
          loadingCloudList: cloudSync.loadingCloudList,
          busyAction: cloudSync.busyAction,
          onRefreshCloudProjects: () => void cloudSync.refreshCloudProjects(),
          onSaveToCloudNow: () => void cloudSync.saveToCloudNow(),
          onSaveAsNewCloudProject: () => void cloudSync.saveAsNewCloudProject(),
          onOpenCloudProject: (id) => handleRequestOpenCloudProject(id),
          onOpenConflictModal: () => setConflictModalOpen(true),
          onSignOut: () => void cloudSync.signOut(),
        }}
      />

      {isCompact ? (
        <main className="mobile-workspace">
          <div className="mobile-pane-host">
            {mobilePane === 'code' && codeNode}
            {mobilePane === 'vis' && visNode}
            {mobilePane === 'wave' && waveNode}
          </div>
          <nav className="mobile-tabbar" aria-label="モバイル画面切替">
            <button
              type="button"
              className={`mobile-tab-btn ${mobilePane === 'code' ? 'active' : ''}`}
              onClick={() => setMobilePane('code')}
            >
              <Code2 size={16} />
              <span>コード</span>
            </button>
            <button
              type="button"
              className={`mobile-tab-btn ${mobilePane === 'vis' ? 'active' : ''}`}
              onClick={() => setMobilePane('vis')}
            >
              <Layers size={16} />
              <span>ビジュアライズ</span>
            </button>
            <button
              type="button"
              className={`mobile-tab-btn ${mobilePane === 'wave' ? 'active' : ''}`}
              onClick={() => setMobilePane('wave')}
            >
              <Activity size={16} />
              <span>波形 · t={currentTime}</span>
            </button>
          </nav>
        </main>
      ) : (
        <main className="desktop-workspace">
          <div className="desktop-top-split">
            <div className="code-pane-host" style={{ width: codeWidth }}>
              {codeNode}
            </div>
            <div
              className="vertical-splitter"
              onPointerDown={startCodeResize}
              title="ドラッグしてエディタ幅を調整"
            />
            <div className="vis-pane-host">{visNode}</div>
          </div>
          {waveNode}
        </main>
      )}

      {toast && (
        <div className="toast-pill" role="status">
          {toast}
        </div>
      )}

      {helpModalOpen && <HelpModal onClose={() => setHelpModalOpen(false)} />}

      {pendingReplaceAction && (
        <NewProjectModal
          mode={pendingReplaceAction.kind}
          sampleName={
            pendingReplaceAction.kind === 'load_sample'
              ? pendingReplaceAction.sampleName
              : undefined
          }
          targetProjectName={
            pendingReplaceAction.kind === 'open_cloud'
              ? pendingReplaceAction.projectName
              : undefined
          }
          openTabCount={openFileIds.length}
          projectName={project.name}
          userLoggedIn={Boolean(cloudSync.user)}
          linkedProjectId={cloudSync.syncState.projectId}
          syncStatus={cloudSync.syncState.status}
          busy={cloudSync.busyAction}
          onChoice={(choice) => void handleReplaceChoice(choice)}
        />
      )}

      {conflictModalOpen && cloudSync.syncState.conflict && (
        <CloudConflictModal
          conflict={cloudSync.syncState.conflict}
          currentProjectName={project.name}
          busy={cloudSync.busyAction}
          onResolve={(choice, newName) => {
            void cloudSync.resolveConflict(choice, newName).then(() => setConflictModalOpen(false));
          }}
          onClose={() => setConflictModalOpen(false)}
        />
      )}
    </div>
  );
};
