import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Cpu,
  FileCode2,
  FolderGit2,
  Layers,
  Package,
  Plus,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  buildDigitalModuleTree,
  type DigitalModuleTreeNode,
  type DigitalPackageEntry,
} from '../core/moduleTree';
import { DIGITAL_SAMPLES } from '../core/samples';
import type { Diagnostic, HdlSourceFile } from '../core/types';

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

interface CodePanelProps {
  files: HdlSourceFile[];
  activeFileId: string;
  onSelectFile: (id: string) => void;
  onUpdateFileContent: (id: string, content: string) => void;
  onAddFile: () => void;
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
  onRunSim: () => void;
}

export const CodePanel: React.FC<CodePanelProps> = ({
  files,
  activeFileId,
  onSelectFile,
  onUpdateFileContent,
  onAddFile,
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
  onRunSim,
}) => {
  const uploadRef = useRef<HTMLInputElement>(null);
  const [showTree, setShowTree] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  );
  const [collapsedKeys, setCollapsedKeys] = useState<Set<string>>(() => new Set());

  const activeFile = useMemo(
    () => files.find((f) => f.id === activeFileId) ?? files[0],
    [files, activeFileId],
  );

  const moduleTree = useMemo(
    () => buildDigitalModuleTree(files, topModule || undefined),
    [files, topModule],
  );

  const hasTreeEntries = Boolean(
    moduleTree.root || moduleTree.orphans.length > 0 || moduleTree.packages.length > 0,
  );

  const highlightedLines = useMemo(
    () => highlightHdlLines(activeFile?.content ?? ''),
    [activeFile?.content],
  );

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

    return (
      <div key={node.key} className="code-tree-branch">
        <div
          className={`code-tree-row ${isActiveFile ? 'active' : ''}`}
          style={{ paddingLeft: 8 + depth * 14 }}
          onClick={() => {
            if (node.fileId) onSelectFile(node.fileId);
          }}
          title={`${node.moduleName}${node.fileName ? ` (${node.fileName})` : ''}`}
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
          <span className="code-tree-label">
            {node.instanceName ? (
              <>
                <span className="code-tree-inst">{node.instanceName}:</span> {node.moduleName}
              </>
            ) : (
              node.moduleName
            )}
          </span>
          {node.isTop && <span className="code-tree-badge top">TOP</span>}
          {isOrphan && (
            <button
              type="button"
              className="code-tree-set-top"
              onClick={(e) => {
                e.stopPropagation();
                onChangeTopModule(node.moduleName);
                if (node.fileId) onSelectFile(node.fileId);
              }}
              title={`${node.moduleName} を Top モジュールに設定`}
            >
              TOP化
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

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      onRunSim();
      return;
    }
    if (e.key === 'Tab' && activeFile) {
      e.preventDefault();
      const ta = e.currentTarget;
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const next = `${activeFile.content.slice(0, start)}  ${activeFile.content.slice(end)}`;
      onUpdateFileContent(activeFile.id, next);
      window.requestAnimationFrame(() => {
        ta.selectionStart = ta.selectionEnd = start + 2;
      });
    }
  };

  const handleTextareaScroll = (e: React.UIEvent<HTMLTextAreaElement>) => {
    // Textarea never scrolls independently; outer .code-editor-wrap owns all scrolling
    // so macOS trackpad overscroll can never detach the caret from highlighted text.
    if (e.currentTarget.scrollTop !== 0) e.currentTarget.scrollTop = 0;
    if (e.currentTarget.scrollLeft !== 0) e.currentTarget.scrollLeft = 0;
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

      {/* File Tabs + inline New / Upload buttons (matching Logic & Analog tab bar) */}
      <div className="code-tabs-bar">
        <div className="code-tabs" role="tablist">
          {files.map((f) => {
            const active = f.id === activeFile?.id;
            return (
              <div
                key={f.id}
                role="tab"
                aria-selected={active}
                className={`code-tab ${active ? 'active' : ''}`}
                onClick={() => onSelectFile(f.id)}
              >
                <span className="code-tab-name">{f.name}</span>
                <button
                  type="button"
                  className="code-tab-del"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteFile(f.id);
                  }}
                  title={`${f.name} を削除`}
                  aria-label={`${f.name} を削除`}
                >
                  <Trash2 size={11} />
                </button>
              </div>
            );
          })}
        </div>
        <div className="code-tabs-actions">
          <button
            type="button"
            className="code-tab-action-btn"
            onClick={onAddFile}
            data-tooltip="新規 HDL ファイルを追加"
            data-tooltip-align="right"
            aria-label="新規 HDL ファイルを追加"
          >
            <Plus size={12} />
            <span>新規HDL</span>
          </button>
          <button
            type="button"
            className="code-tab-action-btn"
            onClick={() => uploadRef.current?.click()}
            data-tooltip=".sv / .v / .svh ファイルを読み込み"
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
                  return (
                    <div
                      key={`${pkg.kind}:${pkg.name}`}
                      className={`code-tree-row ${isActive ? 'active' : ''}`}
                      style={{ paddingLeft: 10 }}
                      onClick={() => onSelectFile(pkg.fileId)}
                      title={`${pkg.name} (${pkg.fileName})`}
                    >
                      <Package size={12} className="code-tree-icon pkg" />
                      <span className="code-tree-label">{pkg.name}</span>
                      <span className="code-tree-badge pkg">
                        {pkg.kind === 'package' ? 'PKG' : 'HDR'}
                      </span>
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

            {moduleTree.orphans.length > 0 && (
              <div className="code-tree-section">
                <div className="code-tree-heading">その他のモジュール</div>
                {moduleTree.orphans.map((o) => renderTreeNode(o, 0, true))}
              </div>
            )}
          </aside>
        )}

        {files.length === 0 ? (
          <div className="empty-workspace">
            <div className="empty-workspace-card">
              <div className="empty-workspace-icon">
                <FileCode2 size={28} className="accent-blue" />
              </div>
              <h2 className="empty-workspace-title">開いている HDL タブがありません</h2>
              <p className="empty-workspace-desc">
                新規 HDL ファイルを作成するか、ローカルの .sv / .v / .svh
                ファイルを読み込んでシミュレーションを開始できます。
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
                <button type="button" className="pill-btn" onClick={onCreateStarterTemplate}>
                  <Sparkles size={14} />
                  <span>テンプレート作成</span>
                </button>
              </div>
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
        ) : (
          <div className="code-editor-wrap">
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
              <div className="code-editor-stage">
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
                  className="code-textarea"
                  value={activeFile?.content ?? ''}
                  wrap="off"
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  onChange={(e) => {
                    if (activeFile) onUpdateFileContent(activeFile.id, e.target.value);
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

      {/* Diagnostics Strip */}
      {diagnostics.length > 0 && (
        <div className="code-diag-strip">
          {diagnostics.slice(0, 4).map((d, i) => (
            <div key={i} className={`diag-item ${d.severity}`}>
              {d.severity === 'error' ? <AlertCircle size={13} /> : <AlertTriangle size={13} />}
              <span>
                {d.file ? `${d.file}${d.line ? `:${d.line}` : ''} — ` : ''}
                {d.message}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
