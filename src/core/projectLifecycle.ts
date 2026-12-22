import type { CloudSyncStatus } from './cloudSync';
import { parseHdlProject } from './parser';
import type { DigitalProject, InputMode } from './types';

export type NewProjectChoice = 'save_cloud' | 'save_local' | 'discard' | 'cancel';

export interface NewProjectGuardParams {
  syncStatus: CloudSyncStatus;
  linkedProjectId: string | null;
  isPristineBlank: boolean;
}

export interface OpenCloudGuardParams extends NewProjectGuardParams {
  targetProjectId: string;
}

export interface ModuleRemovalResult {
  project: DigitalProject;
  removed: boolean;
  removedFile: boolean;
}

/**
 * Replace comments (`//...`, `/*...*\/`) and double-quoted string literals with
 * spaces while preserving exact string length and newline positions.
 */
function maskCommentsAndStrings(source: string): string {
  const chars = source.split('');
  const n = chars.length;
  let i = 0;
  while (i < n) {
    if (chars[i] === '/' && chars[i + 1] === '/') {
      chars[i] = ' ';
      chars[i + 1] = ' ';
      i += 2;
      while (i < n && chars[i] !== '\n') {
        chars[i] = ' ';
        i += 1;
      }
      continue;
    }
    if (chars[i] === '/' && chars[i + 1] === '*') {
      chars[i] = ' ';
      chars[i + 1] = ' ';
      i += 2;
      while (i < n && !(chars[i] === '*' && chars[i + 1] === '/')) {
        if (chars[i] !== '\n') chars[i] = ' ';
        i += 1;
      }
      if (i < n) {
        chars[i] = ' ';
        chars[i + 1] = ' ';
        i += 2;
      }
      continue;
    }
    if (chars[i] === '"') {
      chars[i] = ' ';
      i += 1;
      while (i < n && chars[i] !== '"') {
        if (chars[i] === '\\' && i + 1 < n) {
          chars[i] = ' ';
          if (chars[i + 1] !== '\n') chars[i + 1] = ' ';
          i += 2;
          continue;
        }
        if (chars[i] !== '\n') chars[i] = ' ';
        i += 1;
      }
      if (i < n) {
        chars[i] = ' ';
        i += 1;
      }
      continue;
    }
    i += 1;
  }
  return chars.join('');
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Surgically remove a single `module` / `interface` / `package` declaration block
 * from a source file while preserving all other declarations.
 */
export function removeDeclarationBlock(
  source: string,
  kind: 'module' | 'interface' | 'package',
  name: string,
): { nextContent: string; removed: boolean } {
  const masked = maskCommentsAndStrings(source);
  const startRe = new RegExp(
    `\\b${kind}\\s+(?:(?:automatic|static)\\s+)?${escapeRegExp(name)}\\b`,
    'g',
  );
  const startMatch = startRe.exec(masked);
  if (!startMatch) {
    return { nextContent: source, removed: false };
  }

  const endRe = new RegExp(`\\bend${kind}\\b(?:\\s*:\\s*[A-Za-z_]\\w*)?`, 'g');
  endRe.lastIndex = startMatch.index + startMatch[0].length;
  const endMatch = endRe.exec(masked);
  if (!endMatch) {
    return { nextContent: source, removed: false };
  }

  // Expand to include leading horizontal whitespace on the opening line and trailing newline(s)
  let cutStart = startMatch.index;
  while (cutStart > 0 && (source[cutStart - 1] === ' ' || source[cutStart - 1] === '\t')) {
    cutStart -= 1;
  }
  let cutEnd = endMatch.index + endMatch[0].length;
  while (cutEnd < source.length && (source[cutEnd] === ' ' || source[cutEnd] === '\t')) {
    cutEnd += 1;
  }
  if (source[cutEnd] === '\r') cutEnd += 1;
  if (source[cutEnd] === '\n') cutEnd += 1;

  const combined = `${source.slice(0, cutStart)}${source.slice(cutEnd)}`;
  const cleaned = combined.replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '');
  return { nextContent: cleaned, removed: true };
}

function isEffectivelyEmptySource(source: string): boolean {
  const masked = maskCommentsAndStrings(source);
  const withoutTimescale = masked.replace(/`timescale[^\n]*/g, '');
  return withoutTimescale.trim().length === 0;
}

/**
 * Resolve the ordered list of currently open file tab IDs, filtering out deleted files.
 * When `openFileIds` is undefined (legacy projects), all files are treated as open tabs.
 */
export function resolveOpenFileIds(project: DigitalProject): string[] {
  const validIds = new Set(project.files.map((f) => f.id));
  if (project.openFileIds === undefined) {
    return project.files.map((f) => f.id);
  }
  return project.openFileIds.filter((id) => validIds.has(id));
}

/**
 * Close an upper file tab WITHOUT deleting the underlying file from `project.files`
 * (matching SchaltFlow-Logic: the file remains accessible from the Module Hierarchy tree).
 */
export function closeFileTab(project: DigitalProject, fileId: string): DigitalProject {
  const openIds = resolveOpenFileIds(project);
  const idx = openIds.indexOf(fileId);
  if (idx === -1) return project;
  const nextOpen = openIds.filter((id) => id !== fileId);
  const nextActive =
    project.activeFileId === fileId
      ? (nextOpen[Math.min(idx, nextOpen.length - 1)] ?? nextOpen[0] ?? '')
      : project.activeFileId;
  return {
    ...project,
    openFileIds: nextOpen,
    activeFileId: nextActive,
  };
}

/**
 * Open (or focus) a file in the upper tab bar.
 */
export function openFileTab(project: DigitalProject, fileId: string): DigitalProject {
  if (!project.files.some((f) => f.id === fileId)) return project;
  const openIds = resolveOpenFileIds(project);
  const nextOpen = openIds.includes(fileId) ? openIds : [...openIds, fileId];
  return {
    ...project,
    openFileIds: nextOpen,
    activeFileId: fileId,
  };
}

/**
 * Reorder open file tabs via drag-and-drop (moving `fromId` before/after `toId`).
 */
export function reorderFileTabs(
  project: DigitalProject,
  fromId: string,
  toId: string,
  position?: 'before' | 'after',
): DigitalProject {
  if (fromId === toId) return project;
  const openIds = resolveOpenFileIds(project);
  const fromIdx = openIds.indexOf(fromId);
  const toIdx = openIds.indexOf(toId);
  if (fromIdx === -1 || toIdx === -1) return project;
  const nextOpen = openIds.filter((id) => id !== fromId);
  const targetIdxAfterRemove = nextOpen.indexOf(toId);
  if (targetIdxAfterRemove === -1) return project;
  let insertIdx: number;
  if (position === 'before') {
    insertIdx = targetIdxAfterRemove;
  } else if (position === 'after') {
    insertIdx = targetIdxAfterRemove + 1;
  } else {
    insertIdx = toIdx;
  }
  nextOpen.splice(insertIdx, 0, fromId);
  return {
    ...project,
    openFileIds: nextOpen,
  };
}

/**
 * Rename a file in the project (rejects blank or duplicate file names).
 */
export function renameFileInProject(
  project: DigitalProject,
  fileId: string,
  nextName: string,
): DigitalProject {
  const trimmed = nextName.trim();
  if (!trimmed) return project;
  const target = project.files.find((f) => f.id === fileId);
  if (!target || target.name === trimmed) return project;
  if (project.files.some((f) => f.id !== fileId && f.name === trimmed)) {
    return project;
  }
  return {
    ...project,
    files: project.files.map((f) => (f.id === fileId ? { ...f, name: trimmed } : f)),
  };
}

const VALID_SV_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function replaceOutsideCommentsAndStrings(
  source: string,
  re: RegExp,
  replacer: (match: string, ...groups: string[]) => string,
): string {
  const masked = maskCommentsAndStrings(source);
  const edits: { start: number; end: number; text: string }[] = [];
  const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
  const scanner = new RegExp(re.source, flags);
  let m: RegExpExecArray | null;
  while ((m = scanner.exec(masked)) !== null) {
    const origMatch = source.slice(m.index, m.index + m[0].length);
    const groups = m.slice(1).map((g) => (g === undefined ? '' : g));
    const replaced = replacer(origMatch, ...groups);
    edits.push({ start: m.index, end: m.index + m[0].length, text: replaced });
    if (m[0].length === 0) scanner.lastIndex++;
  }
  if (edits.length === 0) return source;
  let out = '';
  let cursor = 0;
  for (const ed of edits) {
    out += source.slice(cursor, ed.start) + ed.text;
    cursor = ed.end;
  }
  out += source.slice(cursor);
  return out;
}

/**
 * Rename a module (or interface) declaration and its instantiations across all project files.
 */
export function renameModuleInProject(
  project: DigitalProject,
  oldName: string,
  newName: string,
  fileId?: string,
): { project: DigitalProject; renamed: boolean } {
  const next = newName.trim();
  if (!next || next === oldName || !VALID_SV_IDENT_RE.test(next)) {
    return { project, renamed: false };
  }
  const escOld = escapeRegExp(oldName);
  const declRe = new RegExp(
    `(\\b(?:module|interface)\\s+(?:(?:automatic|static)\\s+)?)${escOld}\\b`,
    'g',
  );
  const endRe = new RegExp(`(\\b(?:endmodule|endinterface)\\s*:\\s*)${escOld}\\b`, 'g');
  const instRe = new RegExp(
    `(^|[;\\n][ \\t]*)${escOld}(\\s*(?:#\\s*\\(|[A-Za-z_]\\w*\\s*\\())`,
    'g',
  );

  let foundDecl = false;
  const nextFiles = project.files.map((f) => {
    const masked = maskCommentsAndStrings(f.content);
    const hasDecl = declRe.test(masked);
    declRe.lastIndex = 0;
    if (hasDecl && (!fileId || f.id === fileId)) {
      foundDecl = true;
    }
    let updated = replaceOutsideCommentsAndStrings(f.content, declRe, (orig) =>
      orig.replace(new RegExp(`${escOld}$`), next),
    );
    updated = replaceOutsideCommentsAndStrings(updated, endRe, (orig) =>
      orig.replace(new RegExp(`${escOld}$`), next),
    );
    updated = replaceOutsideCommentsAndStrings(updated, instRe, (orig) => {
      const leadM = orig.match(/^([;\n]?[ \t]*)/);
      const lead = leadM ? leadM[1] : '';
      return `${lead}${next}${orig.slice(lead.length + oldName.length)}`;
    });
    return updated === f.content ? f : { ...f, content: updated };
  });

  if (!foundDecl) {
    return { project, renamed: false };
  }

  return {
    project: {
      ...project,
      files: nextFiles,
      topModule: project.topModule === oldName ? next : project.topModule,
    },
    renamed: true,
  };
}

/**
 * Rename a SystemVerilog package declaration and its `pkg::` / `import pkg::` references.
 */
export function renamePackageInProject(
  project: DigitalProject,
  oldName: string,
  newName: string,
): { project: DigitalProject; renamed: boolean } {
  const next = newName.trim();
  if (!next || next === oldName || !VALID_SV_IDENT_RE.test(next)) {
    return { project, renamed: false };
  }
  const escOld = escapeRegExp(oldName);
  const declRe = new RegExp(`(\\bpackage\\s+(?:(?:automatic|static)\\s+)?)${escOld}\\b`, 'g');
  const endRe = new RegExp(`(\\bendpackage\\s*:\\s*)${escOld}\\b`, 'g');
  const refRe = new RegExp(`\\b${escOld}(\\s*::)`, 'g');

  let foundDecl = false;
  const nextFiles = project.files.map((f) => {
    const masked = maskCommentsAndStrings(f.content);
    if (declRe.test(masked)) foundDecl = true;
    declRe.lastIndex = 0;
    let updated = replaceOutsideCommentsAndStrings(f.content, declRe, (orig) =>
      orig.replace(new RegExp(`${escOld}$`), next),
    );
    updated = replaceOutsideCommentsAndStrings(updated, endRe, (orig) =>
      orig.replace(new RegExp(`${escOld}$`), next),
    );
    updated = replaceOutsideCommentsAndStrings(updated, refRe, (orig) =>
      orig.replace(new RegExp(`^${escOld}`), next),
    );
    return updated === f.content ? f : { ...f, content: updated };
  });

  if (!foundDecl) return { project, renamed: false };
  return {
    project: { ...project, files: nextFiles },
    renamed: true,
  };
}

/**
 * Remove a file from the project (including the last remaining file so the user
 * can reach the empty "Create New HDL" state cleanly, matching Logic & Analog).
 */
export function removeFileFromProject(project: DigitalProject, fileId: string): DigitalProject {
  const idx = project.files.findIndex((f) => f.id === fileId);
  if (idx === -1) return project;

  const rest = project.files.filter((f) => f.id !== fileId);
  const prevOpen = resolveOpenFileIds(project);
  const openIdx = prevOpen.indexOf(fileId);
  const nextOpen = prevOpen.filter((id) => id !== fileId);
  if (rest.length === 0) {
    return {
      ...project,
      files: [],
      openFileIds: [],
      activeFileId: '',
      topModule: '',
    };
  }

  const nextActiveId =
    project.activeFileId === fileId
      ? (nextOpen[Math.min(Math.max(0, openIdx), nextOpen.length - 1)] ?? nextOpen[0] ?? '')
      : project.activeFileId;

  let nextTop = project.topModule;
  if (nextTop) {
    try {
      const parsed = parseHdlProject(rest);
      if (!parsed.moduleOrder.includes(nextTop)) {
        nextTop = '';
      }
    } catch {
      nextTop = '';
    }
  }

  return {
    ...project,
    files: rest,
    openFileIds: project.openFileIds === undefined ? undefined : nextOpen,
    activeFileId: nextActiveId,
    topModule: nextTop,
  };
}

/**
 * Delete a module (or interface) directly from the Module Hierarchy tree.
 * - If the owning file only defines this module, deletes the whole file.
 * - If multiple declarations share the file, removes only this module block.
 */
export function removeModuleFromProject(
  project: DigitalProject,
  moduleName: string,
  fileId?: string,
): ModuleRemovalResult {
  const owner =
    (fileId ? project.files.find((f) => f.id === fileId) : undefined) ??
    project.files.find((f) => {
      const masked = maskCommentsAndStrings(f.content);
      const re = new RegExp(
        `\\b(?:module|interface)\\s+(?:(?:automatic|static)\\s+)?${escapeRegExp(moduleName)}\\b`,
      );
      return re.test(masked);
    });

  if (!owner) {
    return { project, removed: false, removedFile: false };
  }

  let attempt = removeDeclarationBlock(owner.content, 'module', moduleName);
  if (!attempt.removed) {
    attempt = removeDeclarationBlock(owner.content, 'interface', moduleName);
  }
  if (!attempt.removed) {
    return { project, removed: false, removedFile: false };
  }

  if (isEffectivelyEmptySource(attempt.nextContent)) {
    return {
      project: removeFileFromProject(project, owner.id),
      removed: true,
      removedFile: true,
    };
  }

  const nextFiles = project.files.map((f) =>
    f.id === owner.id ? { ...f, content: attempt.nextContent } : f,
  );
  const nextTop = project.topModule === moduleName ? '' : project.topModule;
  return {
    project: {
      ...project,
      files: nextFiles,
      topModule: nextTop,
    },
    removed: true,
    removedFile: false,
  };
}

/**
 * Delete a package or header entry from the Module Hierarchy tree.
 */
export function removePackageOrHeaderFromProject(
  project: DigitalProject,
  entry: { name: string; fileId: string; kind: 'package' | 'header' },
): ModuleRemovalResult {
  const owner = project.files.find((f) => f.id === entry.fileId);
  if (!owner) {
    return { project, removed: false, removedFile: false };
  }

  if (entry.kind === 'header') {
    return {
      project: removeFileFromProject(project, owner.id),
      removed: true,
      removedFile: true,
    };
  }

  const attempt = removeDeclarationBlock(owner.content, 'package', entry.name);
  if (!attempt.removed || isEffectivelyEmptySource(attempt.nextContent)) {
    return {
      project: removeFileFromProject(project, owner.id),
      removed: true,
      removedFile: true,
    };
  }

  return {
    project: {
      ...project,
      files: project.files.map((f) =>
        f.id === owner.id ? { ...f, content: attempt.nextContent } : f,
      ),
    },
    removed: true,
    removedFile: false,
  };
}

/**
 * Determine whether clicking "New Project" should show the 4-choice confirmation modal
 * (Save to Cloud / Save Local / Discard / Cancel) to prevent accidental loss of work.
 */
export function shouldConfirmBeforeNewProject(params: NewProjectGuardParams): boolean {
  if (params.isPristineBlank) return false;
  if (params.linkedProjectId !== null && params.syncStatus === 'synced') return false;
  return true;
}

/**
 * Opening a recent cloud project replaces the current workspace. Confirm whenever
 * the current project is not synced to cloud (unless it is a pristine blank project).
 */
export function shouldConfirmBeforeOpenCloudProject(params: OpenCloudGuardParams): boolean {
  if (params.isPristineBlank) return false;
  if (params.linkedProjectId !== null && params.syncStatus === 'synced') return false;
  return true;
}

/**
 * Loading a sample replaces open HDL file tabs. Confirm whenever at least one
 * tab remains open so open files are never overwritten without confirmation.
 */
export function shouldConfirmBeforeLoadSample(openTabCount: number): boolean {
  return openTabCount > 0;
}

/**
 * Create a clean minimal starter project (1 module + 1 testbench) that simulates
 * cleanly out of the box when the user starts a fresh Digital project.
 */
export function createBlankDigitalProject(inputMode: InputMode = 'auto'): DigitalProject {
  return {
    version: 1,
    name: 'Untitled Digital Project',
    topModule: 'tb_top',
    activeFileId: 'top',
    files: [
      {
        id: 'top',
        name: 'top.sv',
        content: `module top (
  input  logic       clk,
  input  logic       rst_n,
  output logic [3:0] count
);
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n)
      count <= 4'd0;
    else
      count <= count + 4'd1;
  end
endmodule
`,
      },
      {
        id: 'tb_top',
        name: 'tb_top.sv',
        content: `module tb_top;
  logic       clk = 0;
  logic       rst_n = 0;
  logic [3:0] count;

  top u_dut (
    .clk(clk),
    .rst_n(rst_n),
    .count(count)
  );

  always #5 clk = ~clk;

  initial begin
    #12 rst_n = 1;
    #80;
    $display("[t=%0t] count=%0d", $time, count);
    $finish;
  end
endmodule
`,
      },
    ],
    watchedSignals: ['tb_top.clk', 'tb_top.rst_n', 'tb_top.count'],
    settings: {
      inputMode,
      maxSimTime: 2000,
      radix: 'hex',
    },
  };
}
