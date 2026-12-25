import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Cpu,
  Database,
  Download,
  FileCode2,
  FileOutput,
  FolderGit2,
  Layers,
  Package,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { formatRustDiagnostic } from '../core/diagnostics';
import {
  copyCurrentLine,
  cutCurrentLine,
  deleteSelectedLines,
  duplicateSelectedLines,
  type EditorEditResult,
  indentSelection,
  insertAutoIndentedNewline,
  moveSelectedLines,
  toggleLineComment,
} from '../core/hdlEditor';
import {
  buildDigitalModuleTree,
  type DigitalModuleTreeNode,
  type DigitalPackageEntry,
} from '../core/moduleTree';
import { DIGITAL_SAMPLES } from '../core/samples';
import type { Diagnostic, HdlSourceFile, SimOutputFile } from '../core/types';
import {
  computeVirtualWindow,
  formatByteSize,
  isHugeFileForVirtualViewer,
} from '../core/virtualText';

const HDL_KEYWORDS = new Set([
  'module',
  'endmodule',
  'input',
  'output',
  'inout',
  'wire',
  'reg',
  'logic',
  'bit',
  'int',
  'integer',
  'real',
  'realtime',
  'assign',
  'always',
  'always_comb',
  'always_ff',
  'always_latch',
  'initial',
  'final',
  'parameter',
  'localparam',
  'begin',
  'end',
  'fork',
  'join',
  'join_any',
  'join_none',
  'if',
  'else',
  'for',
  'do',
  'while',
  'repeat',
  'forever',
  'break',
  'continue',
  'case',
  'casex',
  'casez',
  'endcase',
  'default',
  'posedge',
  'negedge',
  'edge',
  'or',
  'generate',
  'endgenerate',
  'genvar',
  'function',
  'endfunction',
  'task',
  'endtask',
  'typedef',
  'struct',
  'packed',
  'enum',
  'import',
  'export',
  'package',
  'endpackage',
  'interface',
  'endinterface',
  'modport',
  'event',
  'wait',
  'disable',
  'inside',
  'assert',
  'assume',
  'cover',
  'property',
  'endproperty',
  'sequence',
  'endsequence',
  'signed',
  'unsigned',
  'automatic',
  'static',
  'unique',
  'priority',
  'return',
  'timeunit',
  'timeprecision',
]);

function highlightHdlLines(source: string): React.ReactNode[][] {
  const rawLines = source.split('\n');
  let inBlockComment = false;
  const tokenRe =
    /(\/\/.*$|\/\*[\s\S]*?\*\/|\/\*[\s\S]*$|"(?:\\.|[^"\\])*"|`[a-zA-Z_]\w*|\$[a-zA-Z_]\w*|\b\d+'[sS]?[bhdoBHDO][0-9a-fA-FxXzZ_?]+\b|\b'[01xXzZ?]\b|\b\d[\d_]*\.\d[\d_]*(?:[eE][+-]?\d+)?\b|\b\d[\d_]*\b|\b[a-zA-Z_]\w*\b)/g;

  return rawLines.map((line) => {
    const nodes: React.ReactNode[] = [];
    let key = 0;
    let sliceStart = 0;

    if (inBlockComment) {
      const endIdx = line.indexOf('*/');
      if (endIdx === -1) {
        return [
          <span key={0} className="hdl-tok-comment">
            {line || ' '}
          </span>,
        ];
      }
      nodes.push(
        <span key={key++} className="hdl-tok-comment">
          {line.slice(0, endIdx + 2)}
        </span>,
      );
      inBlockComment = false;
      sliceStart = endIdx + 2;
    }

    const rest = line.slice(sliceStart);
    tokenRe.lastIndex = 0;
    let lastIdx = 0;
    let match: RegExpExecArray | null;

    while ((match = tokenRe.exec(rest)) !== null) {
      if (match.index > lastIdx) {
        nodes.push(rest.slice(lastIdx, match.index));
      }
      const tok = match[0];
      if (tok.startsWith('/*') && !tok.endsWith('*/')) {
        inBlockComment = true;
        nodes.push(
          <span key={key++} className="hdl-tok-comment">
            {tok}
          </span>,
        );
      } else if (tok.startsWith('//') || tok.startsWith('/*')) {
        nodes.push(
          <span key={key++} className="hdl-tok-comment">
            {tok}
          </span>,
        );
      } else if (tok.startsWith('"')) {
        nodes.push(
          <span key={key++} className="hdl-tok-str">
            {tok}
          </span>,
        );
      } else if (tok.startsWith('`')) {
        nodes.push(
          <span key={key++} className="hdl-tok-dir">
            {tok}
          </span>,
        );
      } else if (tok.startsWith('$')) {
        nodes.push(
          <span key={key++} className="hdl-tok-sys">
            {tok}
          </span>,
        );
      } else if (/^\d|^'/.test(tok)) {
        nodes.push(
          <span key={key++} className="hdl-tok-num">
            {tok}
          </span>,
        );
      } else if (HDL_KEYWORDS.has(tok)) {
        nodes.push(
          <span key={key++} className="hdl-tok-kw">
            {tok}
          </span>,
        );
      } else {
        nodes.push(tok);
      }
      lastIdx = match.index + tok.length;
    }

    if (lastIdx < rest.length) {
      nodes.push(rest.slice(lastIdx));
    }
    return nodes.length > 0 ? nodes : [' '];
  });
}

const VIRTUAL_LINE_HEIGHT = 20;

interface VirtualizedTextViewProps {
  fileName: string;
  content: string;
  readOnlyReason: string;
  onDownload: () => void;
  onBackToSource?: () => void;
}

const VirtualizedTextView: React.FC<VirtualizedTextViewProps> = ({
  fileName,
  content,
  readOnlyReason,
  onDownload,
  onBackToSource,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(420);
  const [jumpInput, setJumpInput] = useState('');

  const lines = useMemo(() => content.split('\n'), [content]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setViewportH(Math.max(120, el.clientHeight));
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);

      return () => ro.disconnect();
    }
    return undefined;
  }, []);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
      setScrollTop(0);
    }
  }, [fileName]);

  const win = useMemo(
    () => computeVirtualWindow(lines.length, scrollTop, viewportH, VIRTUAL_LINE_HEIGHT, 35),
    [lines.length, scrollTop, viewportH],
  );

  const visibleLines = useMemo(
    () => lines.slice(win.startLine, win.endLine),
    [lines, win.startLine, win.endLine],
  );

  const handleJump = (e: React.FormEvent) => {
    e.preventDefault();
    const n = Number.parseInt(jumpInput, 10);
    if (!Number.isFinite(n) || n < 1) return;
    const clamped = Math.min(lines.length, Math.max(1, n));
    const nextTop = (clamped - 1) * VIRTUAL_LINE_HEIGHT;
    if (scrollRef.current) {
      scrollRef.current.scrollTop = nextTop;
      setScrollTop(nextTop);
    }
  };

  return (
    <div className="virtual-viewer">
      <div className="virtual-viewer-bar">
        <div className="virtual-viewer-meta">
          <span className="virtual-viewer-name">{fileName}</span>
          <span className="virtual-viewer-stat">
            {lines.length.toLocaleString()} 行 · {formatByteSize(content.length)}
          </span>
          <span className="virtual-viewer-badge">{readOnlyReason}</span>
        </div>
        <div className="virtual-viewer-actions">
          <form className="virtual-jump-form" onSubmit={handleJump}>
            <input
              type="number"
              min={1}
              max={lines.length}
              value={jumpInput}
              onChange={(e) => setJumpInput(e.target.value)}
              placeholder="行へ移動"
              aria-label="指定行へジャンプ"
            />
          </form>
          <button
            type="button"
            className="code-tab-action-btn"
            onClick={onDownload}
            title={`${fileName} をダウンロード`}
          >
            <Download size={12} />
            <span>保存</span>
          </button>
          {onBackToSource && (
            <button
              type="button"
              className="code-tab-action-btn"
              onClick={onBackToSource}
              title="HDL ソース表示へ戻る"
            >
              <span>ソースへ戻る</span>
            </button>
          )}
        </div>
      </div>
      <div
        ref={scrollRef}
        className="virtual-viewer-scroll"
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      >
        <div style={{ height: win.totalHeightPx, position: 'relative' }}>
          <div style={{ transform: `translateY(${win.topSpacerPx}px)` }}>
            {visibleLines.map((line, i) => {
              const ln = win.startLine + i + 1;

              return (
                <div key={ln} className="virtual-viewer-row">
                  <span className="virtual-viewer-ln">{ln}</span>
                  <span className="virtual-viewer-txt">{line || ' '}</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};

interface CodePanelProps {
  files: HdlSourceFile[];
  openFileIds: string[];
  activeFileId: string;
  onSelectFile: (id: string) => void;
  onUpdateFileContent: (id: string, content: string) => void;
  onAddFile: () => void;
  onCloseTab: (id: string) => void;
  onReorderTabs: (fromId: string, toId: string, position: 'before' | 'after') => void;
  onRenameFile: (id: string, nextName: string) => void;
  onRenameModule: (oldName: string, nextName: string, fileId?: string) => void;
  onRenamePackage: (entry: DigitalPackageEntry, nextName: string) => void;
  onDeleteFile: (id: string) => void;
  onDeleteModule: (moduleName: string, fileId?: string) => void;
  onDeletePackage: (entry: DigitalPackageEntry) => void;
  onUploadFiles: (files: FileList) => void;
  onSelectSample: (sampleId: string) => void;
  onCreateStarterTemplate: () => void;
  topModule: string;
  availableModules: string[];
  onChangeTopModule: (name: string) => void;
  diagnostics: Diagnostic[];
  outputFiles?: SimOutputFile[];
  onRunSim: () => void;
}

export const CodePanel: React.FC<CodePanelProps> = ({
  files,
  openFileIds,
  activeFileId,
  onSelectFile,
  onUpdateFileContent,
  onAddFile,
  onCloseTab,
  onReorderTabs,
  onRenameFile,
  onRenameModule,
  onRenamePackage,
  onDeleteFile,
  onDeleteModule,
  onDeletePackage,
  onUploadFiles,
  onSelectSample,
  onCreateStarterTemplate,
  topModule,
  availableModules,
  onChangeTopModule,
  diagnostics,
  outputFiles = [],
  onRunSim,
}) => {
  const uploadRef = useRef<HTMLInputElement>(null);
  const editorWrapRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [showTree, setShowTree] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  );
  const [collapsedKeys, setCollapsedKeys] = useState<Set<string>>(() => new Set());
  const [previewOutputName, setPreviewOutputName] = useState<string | null>(null);
  const [dragTabId, setDragTabId] = useState<string | null>(null);
  const [dropHint, setDropHint] = useState<{
    targetId: string;
    position: 'before' | 'after';
  } | null>(null);
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingTabName, setEditingTabName] = useState('');
  const [editingTreeKey, setEditingTreeKey] = useState<string | null>(null);
  const [editingTreeName, setEditingTreeName] = useState('');
  const [indentWidth, setIndentWidth] = useState<2 | 4 | 8>(() => {
    try {
      const saved = Number(localStorage.getItem('schaltflow-digital:indentWidth'));
      if (saved === 2 || saved === 4 || saved === 8) return saved;
    } catch {
      // ignore storage errors
    }
    return 2;
  });
  const [indentUseTabs, setIndentUseTabs] = useState<boolean>(() => {
    try {
      return localStorage.getItem('schaltflow-digital:indentUseTabs') === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem('schaltflow-digital:indentWidth', String(indentWidth));
      localStorage.setItem('schaltflow-digital:indentUseTabs', indentUseTabs ? '1' : '0');
    } catch {
      // ignore storage errors
    }
  }, [indentWidth, indentUseTabs]);
  const undoStackRef = useRef<Map<string, { value: string; s: number; e: number }[]>>(new Map());
  const redoStackRef = useRef<Map<string, { value: string; s: number; e: number }[]>>(new Map());

  const commitTabRename = (fileId: string) => {
    const trimmed = editingTabName.trim();
    setEditingTabId(null);
    if (trimmed) onRenameFile(fileId, trimmed);
  };

  const openFiles = useMemo(() => {
    const byId = new Map(files.map((f) => [f.id, f]));
    return openFileIds.map((id) => byId.get(id)).filter((f): f is HdlSourceFile => Boolean(f));
  }, [files, openFileIds]);

  const activeFile = useMemo(() => {
    if (openFiles.length === 0) return undefined;
    return openFiles.find((f) => f.id === activeFileId) ?? openFiles[0];
  }, [openFiles, activeFileId]);

  const activeOutputFile = useMemo(
    () =>
      previewOutputName ? (outputFiles.find((f) => f.name === previewOutputName) ?? null) : null,
    [outputFiles, previewOutputName],
  );

  const moduleTree = useMemo(
    () => buildDigitalModuleTree(files, topModule || undefined),
    [files, topModule],
  );

  const hasTreeEntries = Boolean(
    moduleTree.root ||
    moduleTree.orphans.length > 0 ||
    moduleTree.packages.length > 0 ||
    moduleTree.dataFiles.length > 0 ||
    outputFiles.length > 0,
  );

  const isActiveFileHuge = useMemo(
    () => Boolean(activeFile && isHugeFileForVirtualViewer(activeFile.name, activeFile.content)),
    [activeFile],
  );

  const highlightedLines = useMemo(
    () =>
      isActiveFileHuge || activeOutputFile ? [] : highlightHdlLines(activeFile?.content ?? ''),
    [activeFile?.content, isActiveFileHuge, activeOutputFile],
  );

  const downloadTextFile = (name: string, content: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  };

  const selectProjectFile = (id: string) => {
    setPreviewOutputName(null);
    onSelectFile(id);
  };

  const errorLines = useMemo(() => {
    const set = new Set<number>();
    if (!activeFile) return set;
    for (const d of diagnostics) {
      if (d.severity === 'error' && d.line && (!d.file || d.file === activeFile.name)) {
        set.add(d.line);
      }
    }
    return set;
  }, [diagnostics, activeFile]);

  const toggleCollapse = (key: string) => {
    setCollapsedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const renderTreeNode = (node: DigitalModuleTreeNode, depth: number, isOrphan = false) => {
    const hasChildren = node.children.length > 0;
    const isCollapsed = collapsedKeys.has(node.key);
    const isActiveFile = Boolean(node.fileId && node.fileId === activeFile?.id);
    const treeEditKey = `mod:${node.key}`;
    const isRenaming = editingTreeKey === treeEditKey;

    const commitModuleRename = () => {
      const trimmed = editingTreeName.trim();
      setEditingTreeKey(null);
      if (trimmed && trimmed !== node.moduleName) {
        onRenameModule(node.moduleName, trimmed, node.fileId);
      }
    };

    return (
      <div key={node.key} className="code-tree-branch">
        <div
          className={`code-tree-row ${isActiveFile && !activeOutputFile ? 'active' : ''}`}
          style={{ paddingLeft: 8 + depth * 14 }}
          onClick={() => {
            if (!isRenaming && node.fileId) selectProjectFile(node.fileId);
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            setEditingTreeKey(treeEditKey);
            setEditingTreeName(node.moduleName);
          }}
          title={`${node.moduleName}${node.fileName ? ` (${node.fileName})` : ''}（ダブルクリックで名前変更）`}
        >
          <button
            type="button"
            className={`code-tree-chevron ${hasChildren ? '' : 'empty'}`}
            onClick={(e) => {
              e.stopPropagation();
              if (hasChildren) toggleCollapse(node.key);
            }}
            aria-label={isCollapsed ? '展開' : '折りたたみ'}
            tabIndex={hasChildren ? 0 : -1}
          >
            {hasChildren ? (
              isCollapsed ? (
                <ChevronRight size={11} />
              ) : (
                <ChevronDown size={11} />
              )
            ) : null}
          </button>
          <Cpu size={12} className="code-tree-icon" />
          {isRenaming ? (
            <input
              className="code-tree-rename-input"
              value={editingTreeName}
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setEditingTreeName(e.target.value)}
              onBlur={commitModuleRename}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') commitModuleRename();
                else if (e.key === 'Escape') setEditingTreeKey(null);
              }}
            />
          ) : (
            <span className="code-tree-label">
              {node.instanceName ? (
                <>
                  <span className="code-tree-inst">{node.instanceName}:</span> {node.moduleName}
                </>
              ) : (
                node.moduleName
              )}
            </span>
          )}
          {node.isTop && <span className="code-tree-badge top">TOP</span>}
          {isOrphan && !isRenaming && (
            <button
              type="button"
              className="code-tree-set-top"
              onClick={(e) => {
                e.stopPropagation();
                onChangeTopModule(node.moduleName);
                if (node.fileId) selectProjectFile(node.fileId);
              }}
              title={`${node.moduleName} を Top モジュールに設定`}
            >
              TOP化
            </button>
          )}
          {!isRenaming && (
            <button
              type="button"
              className="code-tree-edit"
              onClick={(e) => {
                e.stopPropagation();
                setEditingTreeKey(treeEditKey);
                setEditingTreeName(node.moduleName);
              }}
              title={`モジュール ${node.moduleName} の名前を変更`}
              aria-label={`モジュール ${node.moduleName} の名前を変更`}
            >
              <Pencil size={10} />
            </button>
          )}
          <button
            type="button"
            className="code-tree-del"
            onClick={(e) => {
              e.stopPropagation();
              onDeleteModule(node.moduleName, node.fileId);
            }}
            title={`モジュール ${node.moduleName} を削除`}
            aria-label={`モジュール ${node.moduleName} を削除`}
          >
            <Trash2 size={11} />
          </button>
        </div>
        {hasChildren && !isCollapsed && (
          <div>{node.children.map((child) => renderTreeNode(child, depth + 1, false))}</div>
        )}
      </div>
    );
  };

  const pushUndoSnapshot = (fileId: string, value: string, s: number, e: number) => {
    let stack = undoStackRef.current.get(fileId);
    if (!stack) {
      stack = [];
      undoStackRef.current.set(fileId, stack);
    }
    stack.push({ value, s, e });
    if (stack.length > 100) stack.shift();
    redoStackRef.current.set(fileId, []);
  };

  const applyEditorResult = (el: HTMLTextAreaElement, res: EditorEditResult) => {
    if (!activeFile) return;
    if (res.value !== activeFile.content) {
      pushUndoSnapshot(activeFile.id, activeFile.content, el.selectionStart, el.selectionEnd);
      onUpdateFileContent(activeFile.id, res.value);
    }
    if (res.clipboardText !== undefined) {
      void navigator.clipboard?.writeText(res.clipboardText).catch(() => undefined);
    }
    window.requestAnimationFrame(() => {
      el.selectionStart = res.selectionStart;
      el.selectionEnd = res.selectionEnd;
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();

    if (mod && e.key === 'Enter') {
      e.preventDefault();
      onRunSim();
      return;
    }
    if (!activeFile) return;

    // Undo / Redo inside HDL editor (per file)
    if (mod && k === 'z' && !e.shiftKey) {
      const undoStack = undoStackRef.current.get(activeFile.id);
      const prevSnap = undoStack?.pop();
      if (prevSnap) {
        e.preventDefault();
        let redoStack = redoStackRef.current.get(activeFile.id);
        if (!redoStack) {
          redoStack = [];
          redoStackRef.current.set(activeFile.id, redoStack);
        }
        redoStack.push({
          value: activeFile.content,
          s: el.selectionStart,
          e: el.selectionEnd,
        });
        onUpdateFileContent(activeFile.id, prevSnap.value);
        window.requestAnimationFrame(() => {
          el.selectionStart = prevSnap.s;
          el.selectionEnd = prevSnap.e;
        });
      }
      return;
    }
    if ((mod && k === 'y') || (mod && e.shiftKey && k === 'z')) {
      const redoStack = redoStackRef.current.get(activeFile.id);
      const nextSnap = redoStack?.pop();
      if (nextSnap) {
        e.preventDefault();
        let undoStack = undoStackRef.current.get(activeFile.id);
        if (!undoStack) {
          undoStack = [];
          undoStackRef.current.set(activeFile.id, undoStack);
        }
        undoStack.push({
          value: activeFile.content,
          s: el.selectionStart,
          e: el.selectionEnd,
        });
        onUpdateFileContent(activeFile.id, nextSnap.value);
        window.requestAnimationFrame(() => {
          el.selectionStart = nextSnap.s;
          el.selectionEnd = nextSnap.e;
        });
      }
      return;
    }

    // Tab / Shift+Tab: Indent / Outdent
    if (e.key === 'Tab') {
      e.preventDefault();
      applyEditorResult(
        el,
        indentSelection(activeFile.content, el.selectionStart, el.selectionEnd, e.shiftKey, {
          width: indentWidth,
          useTabs: indentUseTabs,
        }),
      );
      return;
    }

    // Enter: Smart auto-indent
    if (e.key === 'Enter' && !mod && !e.altKey) {
      e.preventDefault();
      applyEditorResult(
        el,
        insertAutoIndentedNewline(activeFile.content, el.selectionStart, el.selectionEnd, {
          width: indentWidth,
          useTabs: indentUseTabs,
        }),
      );
      return;
    }

    // Ctrl/Cmd+X with empty selection: Cut entire current line (VS Code)
    if (mod && !e.shiftKey && !e.altKey && k === 'x') {
      const res = cutCurrentLine(activeFile.content, el.selectionStart, el.selectionEnd);
      if (res) {
        e.preventDefault();
        applyEditorResult(el, res);
      }
      return;
    }

    // Ctrl/Cmd+C with empty selection: Copy entire current line (VS Code)
    if (mod && !e.shiftKey && !e.altKey && k === 'c') {
      const copied = copyCurrentLine(activeFile.content, el.selectionStart, el.selectionEnd);
      if (copied !== null) {
        e.preventDefault();
        void navigator.clipboard?.writeText(copied).catch(() => undefined);
      }
      return;
    }

    // Ctrl/Cmd+Shift+K: Delete current/selected lines (VS Code)
    if (mod && e.shiftKey && k === 'k') {
      e.preventDefault();
      applyEditorResult(
        el,
        deleteSelectedLines(activeFile.content, el.selectionStart, el.selectionEnd),
      );
      return;
    }

    // Ctrl/Cmd+/: Toggle line comment `// ` (VS Code)
    if (mod && !e.altKey && e.key === '/') {
      e.preventDefault();
      applyEditorResult(
        el,
        toggleLineComment(activeFile.content, el.selectionStart, el.selectionEnd),
      );
      return;
    }

    // Alt+Up / Alt+Down: Move lines; Shift+Alt+Up / Down: Duplicate lines (VS Code)
    if (e.altKey && !mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const dir: -1 | 1 = e.key === 'ArrowUp' ? -1 : 1;
      const res = e.shiftKey
        ? duplicateSelectedLines(activeFile.content, el.selectionStart, el.selectionEnd, dir)
        : moveSelectedLines(activeFile.content, el.selectionStart, el.selectionEnd, dir);
      applyEditorResult(el, res);
    }
  };

  const handleTextareaScroll = (e: React.UIEvent<HTMLTextAreaElement>) => {
    // Textarea never scrolls independently; outer .code-editor-wrap owns all scrolling
    // so macOS trackpad overscroll can never detach the caret from highlighted text.
    if (e.currentTarget.scrollTop !== 0) e.currentTarget.scrollTop = 0;
    if (e.currentTarget.scrollLeft !== 0) e.currentTarget.scrollLeft = 0;
  };

  const jumpToDiagnostic = (diag: Diagnostic) => {
    const targetFile = diag.file ? files.find((f) => f.name === diag.file) : activeFile;
    if (targetFile && targetFile.id !== activeFile?.id) {
      selectProjectFile(targetFile.id);
    }
    if (!diag.line || !targetFile) return;
    const lineIdx = Math.max(0, diag.line - 1);
    const colIdx = Math.max(0, (diag.column ?? 1) - 1);
    window.requestAnimationFrame(() => {
      const wrap = editorWrapRef.current;
      if (wrap) {
        wrap.scrollTop = Math.max(0, lineIdx * 20 - 60);
      }
      const ta = textareaRef.current;
      if (ta) {
        const lines = targetFile.content.split('\n');
        let offset = 0;
        for (let i = 0; i < Math.min(lineIdx, lines.length); i++) {
          offset += lines[i].length + 1;
        }
        const targetOffset = Math.min(
          targetFile.content.length,
          offset + Math.min(colIdx, lines[lineIdx]?.length ?? 0),
        );
        ta.focus();
        ta.setSelectionRange(targetOffset, targetOffset);
      }
    });
  };

  return (
    <section className="code-panel" aria-label="HDL ソースコードエディタ">
      <div className="code-panel-head">
        <div className="code-panel-title">
          <button
            type="button"
            className={`icon-btn compact ${showTree ? 'active-blue' : ''}`}
            onClick={() => setShowTree((v) => !v)}
            data-tooltip={showTree ? 'モジュール階層ツリーを隠す' : 'モジュール階層ツリーを表示'}
            data-tooltip-align="left"
            aria-label="モジュール階層ツリー切替"
          >
            <FolderGit2 size={13} />
          </button>
          <FileCode2 size={14} className="accent-blue" />
          <span>SystemVerilog / Verilog</span>
        </div>
        <div className="code-panel-controls">
          <label
            className="mini-select"
            data-tooltip="タブ(\\t)表示幅・インデント幅"
            data-tooltip-align="right"
          >
            <span>Tab</span>
            <select
              value={indentWidth}
              onChange={(e) => setIndentWidth(Number(e.target.value) as 2 | 4 | 8)}
              aria-label="インデント幅"
            >
              <option value={2}>2</option>
              <option value={4}>4</option>
              <option value={8}>8</option>
            </select>
          </label>
          <button
            type="button"
            className={`indent-mode-btn ${indentUseTabs ? 'active' : ''}`}
            onClick={() => setIndentUseTabs((v) => !v)}
            data-tooltip={
              indentUseTabs
                ? 'Tabキーでタブ文字(\\t)を挿入（クリックでスペース挿入へ切替）'
                : 'Tabキーでスペースを挿入（クリックでタブ文字 \\t 挿入へ切替）'
            }
            data-tooltip-align="right"
            aria-label="インデント文字切替"
          >
            {indentUseTabs ? '\\t' : 'SP'}
          </button>
          <label
            className="mini-select"
            data-tooltip="シミュレーションのトップモジュール"
            data-tooltip-align="right"
          >
            <span>Top</span>
            <select value={topModule} onChange={(e) => onChangeTopModule(e.target.value)}>
              {availableModules.length === 0 ? (
                <option value={topModule}>{topModule || '(自動)'}</option>
              ) : (
                availableModules.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))
              )}
            </select>
          </label>
          <input
            ref={uploadRef}
            type="file"
            accept=".sv,.v,.svh,.vh,.hex,.mem,.bin,.txt"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                onUploadFiles(e.target.files);
                e.target.value = '';
              }
            }}
          />
        </div>
      </div>

      {/* File Tabs (draggable reorder with vertical insertion line + double-click rename + inline 新規HDL) */}
      <div className="code-tabs-bar">
        <div className="code-tabs" role="tablist">
          {openFiles.map((f) => {
            const active = f.id === activeFile?.id;
            const isEditing = editingTabId === f.id;
            const isDragging = dragTabId === f.id;
            const dropClass =
              dropHint && dropHint.targetId === f.id && dragTabId !== f.id
                ? dropHint.position === 'before'
                  ? 'drop-before'
                  : 'drop-after'
                : '';

            return (
              <div
                key={f.id}
                role="tab"
                aria-selected={active}
                draggable={!isEditing && openFiles.length > 1}
                className={`code-tab ${active && !activeOutputFile ? 'active' : ''} ${isDragging ? 'dragging' : ''} ${dropClass}`}
                onClick={() => {
                  if (!isEditing) selectProjectFile(f.id);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setEditingTabId(f.id);
                  setEditingTabName(f.name);
                }}
                onDragStart={(e) => {
                  if (isEditing) {
                    e.preventDefault();
                    return;
                  }
                  setDragTabId(f.id);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', f.id);
                }}
                onDragOver={(e) => {
                  if (!dragTabId || dragTabId === f.id) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  const rect = e.currentTarget.getBoundingClientRect();
                  const position: 'before' | 'after' =
                    e.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
                  if (!dropHint || dropHint.targetId !== f.id || dropHint.position !== position) {
                    setDropHint({ targetId: f.id, position });
                  }
                }}
                onDragLeave={() => {
                  if (dropHint?.targetId === f.id) setDropHint(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  const fromId = dragTabId || e.dataTransfer.getData('text/plain');
                  const rect = e.currentTarget.getBoundingClientRect();
                  const position: 'before' | 'after' =
                    e.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
                  if (fromId && fromId !== f.id) {
                    onReorderTabs(fromId, f.id, position);
                  }
                  setDragTabId(null);
                  setDropHint(null);
                }}
                onDragEnd={() => {
                  setDragTabId(null);
                  setDropHint(null);
                }}
                title={
                  openFiles.length > 1
                    ? `${f.name}（ダブルクリックで名前変更 / ドラッグで順番入替）`
                    : `${f.name}（ダブルクリックで名前変更）`
                }
              >
                {isEditing ? (
                  <input
                    className="tab-rename-input"
                    value={editingTabName}
                    autoFocus
                    onFocus={(e) => e.currentTarget.select()}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => setEditingTabName(e.target.value)}
                    onBlur={() => commitTabRename(f.id)}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === 'Enter') commitTabRename(f.id);
                      else if (e.key === 'Escape') setEditingTabId(null);
                    }}
                  />
                ) : (
                  <span className="code-tab-name">{f.name}</span>
                )}
                <button
                  type="button"
                  className="code-tab-del"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(f.id);
                  }}
                  title={`${f.name} のタブを閉じる（モジュール階層ツリーに残ります）`}
                  aria-label={`${f.name} のタブを閉じる`}
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            className="code-tab-new-inline"
            onClick={onAddFile}
            data-tooltip="新規 HDL ファイルを追加"
            aria-label="新規 HDL ファイルを追加"
          >
            <Plus size={12} />
            <span>新規HDL</span>
          </button>
        </div>
        <div className="code-tabs-actions">
          <button
            type="button"
            className="code-tab-action-btn"
            onClick={() => uploadRef.current?.click()}
            data-tooltip=".sv / .v / .svh / .mem ファイルを読み込み"
            data-tooltip-align="right"
            aria-label="HDL ファイルを読み込み"
          >
            <Upload size={12} />
            <span>読込</span>
          </button>
        </div>
      </div>

      {/* Main Split: Logic-aligned Collapsible Module Hierarchy Tree + Highlighted Code Editor */}
      <div className="code-main-split">
        {showTree && hasTreeEntries && (
          <aside className="code-tree-sidebar" aria-label="HDL モジュール階層ツリー">
            {moduleTree.root && (
              <div className="code-tree-section">
                <div className="code-tree-heading">モジュール階層</div>
                {renderTreeNode(moduleTree.root, 0, false)}
              </div>
            )}

            {moduleTree.packages.length > 0 && (
              <div className="code-tree-section">
                <div className="code-tree-heading">パッケージ / ヘッダ</div>
                {moduleTree.packages.map((pkg) => {
                  const isActive = pkg.fileId === activeFile?.id;
                  const treeEditKey = `pkg:${pkg.kind}:${pkg.name}`;
                  const isRenaming = editingTreeKey === treeEditKey;
                  const commitPkgRename = () => {
                    const trimmed = editingTreeName.trim();
                    setEditingTreeKey(null);
                    if (trimmed && trimmed !== pkg.name) {
                      onRenamePackage(pkg, trimmed);
                    }
                  };

                  return (
                    <div
                      key={`${pkg.kind}:${pkg.name}`}
                      className={`code-tree-row ${isActive && !activeOutputFile ? 'active' : ''}`}
                      style={{ paddingLeft: 10 }}
                      onClick={() => {
                        if (!isRenaming) selectProjectFile(pkg.fileId);
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        setEditingTreeKey(treeEditKey);
                        setEditingTreeName(pkg.name);
                      }}
                      title={`${pkg.name} (${pkg.fileName})（ダブルクリックで名前変更）`}
                    >
                      <Package size={12} className="code-tree-icon pkg" />
                      {isRenaming ? (
                        <input
                          className="code-tree-rename-input"
                          value={editingTreeName}
                          autoFocus
                          onFocus={(e) => e.currentTarget.select()}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setEditingTreeName(e.target.value)}
                          onBlur={commitPkgRename}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === 'Enter') commitPkgRename();
                            else if (e.key === 'Escape') setEditingTreeKey(null);
                          }}
                        />
                      ) : (
                        <span className="code-tree-label">{pkg.name}</span>
                      )}
                      <span className="code-tree-badge pkg">
                        {pkg.kind === 'package' ? 'PKG' : 'HDR'}
                      </span>
                      {!isRenaming && (
                        <button
                          type="button"
                          className="code-tree-edit"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingTreeKey(treeEditKey);
                            setEditingTreeName(pkg.name);
                          }}
                          title={`${pkg.name} の名前を変更`}
                          aria-label={`${pkg.name} の名前を変更`}
                        >
                          <Pencil size={10} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="code-tree-del"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeletePackage(pkg);
                        }}
                        title={`${pkg.name} を削除`}
                        aria-label={`${pkg.name} を削除`}
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {moduleTree.dataFiles.length > 0 && (
              <div className="code-tree-section">
                <div className="code-tree-heading">データファイル</div>
                {moduleTree.dataFiles.map((df) => {
                  const isActive = df.fileId === activeFile?.id && !activeOutputFile;
                  const treeEditKey = `data:${df.fileId}`;
                  const isRenaming = editingTreeKey === treeEditKey;
                  const commitDataRename = () => {
                    const trimmed = editingTreeName.trim();
                    setEditingTreeKey(null);
                    if (trimmed && trimmed !== df.fileName) {
                      onRenameFile(df.fileId, trimmed);
                    }
                  };

                  return (
                    <div
                      key={df.fileId}
                      className={`code-tree-row ${isActive ? 'active' : ''}`}
                      style={{ paddingLeft: 10 }}
                      onClick={() => {
                        if (!isRenaming) selectProjectFile(df.fileId);
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        setEditingTreeKey(treeEditKey);
                        setEditingTreeName(df.fileName);
                      }}
                      title={`${df.fileName} (${df.lineCount.toLocaleString()} 行)（ダブルクリックで名前変更）`}
                    >
                      <Database size={12} className="code-tree-icon data" />
                      {isRenaming ? (
                        <input
                          className="code-tree-rename-input"
                          value={editingTreeName}
                          autoFocus
                          onFocus={(e) => e.currentTarget.select()}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => setEditingTreeName(e.target.value)}
                          onBlur={commitDataRename}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === 'Enter') commitDataRename();
                            else if (e.key === 'Escape') setEditingTreeKey(null);
                          }}
                        />
                      ) : (
                        <span className="code-tree-label">{df.fileName}</span>
                      )}
                      <span className="code-tree-badge data">
                        {df.kind === 'mem' ? 'MEM' : df.kind === 'hex' ? 'HEX' : 'DAT'}
                      </span>
                      {!isRenaming && (
                        <button
                          type="button"
                          className="code-tree-edit"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingTreeKey(treeEditKey);
                            setEditingTreeName(df.fileName);
                          }}
                          title={`${df.fileName} の名前を変更`}
                          aria-label={`${df.fileName} の名前を変更`}
                        >
                          <Pencil size={10} />
                        </button>
                      )}
                      <button
                        type="button"
                        className="code-tree-del"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteFile(df.fileId);
                        }}
                        title={`${df.fileName} を削除`}
                        aria-label={`${df.fileName} を削除`}
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {outputFiles.length > 0 && (
              <div className="code-tree-section">
                <div className="code-tree-heading">出力ファイル</div>
                {outputFiles.map((of) => {
                  const isActive = activeOutputFile?.name === of.name;

                  return (
                    <div
                      key={of.name}
                      className={`code-tree-row ${isActive ? 'active' : ''}`}
                      style={{ paddingLeft: 10 }}
                      onClick={() => setPreviewOutputName(of.name)}
                      title={`${of.name} (${of.lineCount.toLocaleString()} 行 / ${formatByteSize(of.byteSize)})`}
                    >
                      <FileOutput size={12} className="code-tree-icon out" />
                      <span className="code-tree-label">{of.name}</span>
                      <span className="code-tree-badge out">
                        {of.kind === 'vcd' ? 'VCD' : 'OUT'}
                      </span>
                      <button
                        type="button"
                        className="code-tree-del"
                        onClick={(e) => {
                          e.stopPropagation();
                          downloadTextFile(of.name, of.content);
                        }}
                        title={`${of.name} をダウンロード`}
                        aria-label={`${of.name} をダウンロード`}
                      >
                        <Download size={11} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {moduleTree.orphans.length > 0 && (
              <div className="code-tree-section">
                <div className="code-tree-heading">その他のモジュール</div>
                {moduleTree.orphans.map((o) => renderTreeNode(o, 0, true))}
              </div>
            )}
          </aside>
        )}

        {activeOutputFile ? (
          <VirtualizedTextView
            fileName={activeOutputFile.name}
            content={activeOutputFile.content}
            readOnlyReason="シミュレーション出力ファイル"
            onDownload={() => downloadTextFile(activeOutputFile.name, activeOutputFile.content)}
            onBackToSource={() => setPreviewOutputName(null)}
          />
        ) : openFiles.length === 0 ? (
          <div className="empty-workspace">
            <div className="empty-workspace-card">
              <div className="empty-workspace-icon">
                <FileCode2 size={28} className="accent-blue" />
              </div>
              <h2 className="empty-workspace-title">開いている HDL タブがありません</h2>
              <p className="empty-workspace-desc">
                {files.length > 0
                  ? '左のモジュール階層ツリーまたは下のファイル一覧からタブを再度開くか、新規 HDL ファイルを追加できます。'
                  : '新規 HDL ファイルを作成するか、ローカルの .sv / .v / .svh ファイルを読み込んでシミュレーションを開始できます。'}
              </p>
              <div className="empty-workspace-actions">
                <button type="button" className="pill-btn active-blue" onClick={onAddFile}>
                  <Plus size={14} />
                  <span>新規HDLを作成</span>
                </button>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => uploadRef.current?.click()}
                >
                  <Upload size={14} />
                  <span>HDL読込</span>
                </button>
                {files.length === 0 && (
                  <button type="button" className="pill-btn" onClick={onCreateStarterTemplate}>
                    <Sparkles size={14} />
                    <span>テンプレート作成</span>
                  </button>
                )}
              </div>
              {files.length > 0 && (
                <div className="empty-workspace-samples">
                  <div className="empty-workspace-sub">
                    <FileCode2 size={12} />
                    <span>プロジェクト内のファイルを再度開く ({files.length})</span>
                  </div>
                  <div className="empty-sample-chips">
                    {files.map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        className="empty-sample-chip"
                        onClick={() => selectProjectFile(f.id)}
                      >
                        <span className="empty-sample-dot" />
                        <span>{f.name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="empty-workspace-samples">
                <div className="empty-workspace-sub">
                  <Layers size={12} />
                  <span>サンプルから開く</span>
                </div>
                <div className="empty-sample-chips">
                  {DIGITAL_SAMPLES.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      className="empty-sample-chip"
                      onClick={() => onSelectSample(s.id)}
                    >
                      <span className="empty-sample-dot" />
                      <span>{s.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        ) : isActiveFileHuge && activeFile ? (
          <VirtualizedTextView
            fileName={activeFile.name}
            content={activeFile.content}
            readOnlyReason="大容量ファイル高速表示"
            onDownload={() => downloadTextFile(activeFile.name, activeFile.content)}
          />
        ) : (
          <div ref={editorWrapRef} className="code-editor-wrap">
            <div className="code-editor-inner">
              <div className="code-gutter" aria-hidden="true">
                {highlightedLines.map((_, idx) => {
                  const ln = idx + 1;

                  return (
                    <div
                      key={ln}
                      className={`code-gutter-line ${errorLines.has(ln) ? 'error' : ''}`}
                    >
                      {ln}
                    </div>
                  );
                })}
              </div>
              <div
                className="code-editor-stage"
                style={{ ['--editor-tab-size' as string]: indentWidth }}
              >
                <pre className="code-highlight-layer" aria-hidden="true">
                  {highlightedLines.map((nodes, idx) => {
                    const ln = idx + 1;

                    return (
                      <div key={ln} className={`code-hl-line ${errorLines.has(ln) ? 'error' : ''}`}>
                        {nodes}
                      </div>
                    );
                  })}
                </pre>
                <textarea
                  ref={textareaRef}
                  className="code-textarea"
                  value={activeFile?.content ?? ''}
                  wrap="off"
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  onChange={(e) => {
                    if (activeFile) {
                      pushUndoSnapshot(
                        activeFile.id,
                        activeFile.content,
                        e.target.selectionStart,
                        e.target.selectionEnd,
                      );
                      onUpdateFileContent(activeFile.id, e.target.value);
                    }
                  }}
                  onScroll={handleTextareaScroll}
                  onKeyDown={handleKeyDown}
                  aria-label="HDL コード入力"
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Rust-style Diagnostics Strip */}
      {diagnostics.length > 0 && (
        <div className="code-diag-strip">
          {diagnostics.slice(0, 8).map((d, i) => {
            const rust = formatRustDiagnostic(d, files);
            const gutterW = rust.lineNumber ? String(rust.lineNumber).length : 1;
            const padGutter = ' '.repeat(gutterW);
            const lineNumStr = rust.lineNumber
              ? String(rust.lineNumber).padStart(gutterW, ' ')
              : '';
            return (
              <div
                key={i}
                className={`diag-card ${d.severity}`}
                onClick={() => jumpToDiagnostic(d)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    jumpToDiagnostic(d);
                  }
                }}
                title="クリックで該当箇所へジャンプ"
              >
                <div className="diag-card-head">
                  {d.severity === 'error' ? <AlertCircle size={13} /> : <AlertTriangle size={13} />}
                  <span className={`diag-code ${d.severity}`}>
                    {d.severity === 'error'
                      ? 'error'
                      : d.severity === 'warning'
                        ? 'warning'
                        : 'note'}
                    {d.code ? `[${d.code}]` : ''}
                  </span>
                  <span className="diag-msg">{d.message}</span>
                </div>
                {rust.location && (
                  <div className="diag-loc">
                    <span className="diag-arrow">--&gt;</span> {rust.location}
                  </div>
                )}
                {rust.lineText !== null && rust.lineNumber !== null && (
                  <pre className="diag-snippet">
                    <span className="diag-snip-gutter">{`${lineNumStr} | `}</span>
                    <span className="diag-snip-code">{rust.lineText}</span>
                    {'\n'}
                    <span className="diag-snip-gutter">{`${padGutter} | `}</span>
                    <span>{' '.repeat(rust.caretPadding)}</span>
                    <span className={`diag-snip-caret ${d.severity}`}>
                      {'^'.repeat(rust.caretLength)}
                      {rust.caretLabel ? ` ${rust.caretLabel}` : ''}
                    </span>
                  </pre>
                )}
                {rust.help && (
                  <div className="diag-help">
                    <span className="diag-help-tag">= help:</span> {rust.help}
                  </div>
                )}
              </div>
            );
          })}
          {diagnostics.length > 8 && (
            <div className="diag-more">
              他 {diagnostics.length - 8} 件の診断メッセージがあります
            </div>
          )}
        </div>
      )}
    </section>
  );
};
