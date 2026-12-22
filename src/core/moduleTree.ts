import { parseHdlProject } from './parser';
import type { HdlSourceFile } from './types';

export interface DigitalModuleTreeNode {
  key: string;
  moduleName: string;
  instanceName?: string;
  fileId?: string;
  fileName?: string;
  isTop: boolean;
  children: DigitalModuleTreeNode[];
}

export interface DigitalPackageEntry {
  name: string;
  fileId: string;
  fileName: string;
  kind: 'package' | 'header';
}

export interface DigitalDataFileEntry {
  fileId: string;
  fileName: string;
  kind: 'mem' | 'hex' | 'data';
  lineCount: number;
}

export interface DigitalModuleTreeResult {
  root: DigitalModuleTreeNode | null;
  orphans: DigitalModuleTreeNode[];
  packages: DigitalPackageEntry[];
  dataFiles: DigitalDataFileEntry[];
}

const DATA_FILE_RE = /\.(mem|hex|bin|txt)$/i;

/**
 * Scan each source file to map module/package declarations back to their owning fileId/fileName.
 */
function indexDeclarationsByFile(files: HdlSourceFile[]): {
  moduleToFile: Map<string, HdlSourceFile>;
  packages: DigitalPackageEntry[];
  dataFiles: DigitalDataFileEntry[];
} {
  const moduleToFile = new Map<string, HdlSourceFile>();
  const packages: DigitalPackageEntry[] = [];
  const dataFiles: DigitalDataFileEntry[] = [];
  const seenPkg = new Set<string>();

  for (const file of files) {
    const dataMatch = file.name.match(DATA_FILE_RE);
    if (dataMatch) {
      const ext = dataMatch[1].toLowerCase();
      const kind: DigitalDataFileEntry['kind'] =
        ext === 'mem' ? 'mem' : ext === 'hex' ? 'hex' : 'data';
      let lineCount = 1;
      for (let i = 0; i < file.content.length; i++) {
        if (file.content.charCodeAt(i) === 10) lineCount++;
      }
      dataFiles.push({
        fileId: file.id,
        fileName: file.name,
        kind,
        lineCount,
      });
      continue;
    }

    const stripped = file.content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

    const modRe = /\b(?:module|interface)\s+([A-Za-z_]\w*)/g;
    let m: RegExpExecArray | null;
    let hasMod = false;
    while ((m = modRe.exec(stripped)) !== null) {
      hasMod = true;
      if (!moduleToFile.has(m[1])) {
        moduleToFile.set(m[1], file);
      }
    }

    const pkgRe = /\bpackage\s+([A-Za-z_]\w*)/g;
    let hasPkg = false;
    while ((m = pkgRe.exec(stripped)) !== null) {
      hasPkg = true;
      const pkgName = m[1];
      if (!seenPkg.has(pkgName)) {
        seenPkg.add(pkgName);
        packages.push({
          name: pkgName,
          fileId: file.id,
          fileName: file.name,
          kind: 'package',
        });
      }
    }

    if (!hasMod && !hasPkg && /\.(svh|vh)$/i.test(file.name)) {
      packages.push({
        name: file.name,
        fileId: file.id,
        fileName: file.name,
        kind: 'header',
      });
    }
  }

  return { moduleToFile, packages, dataFiles };
}

/**
 * Build a Logic-aligned HDL module hierarchy tree across all files in a Digital project.
 */
export function buildDigitalModuleTree(
  files: HdlSourceFile[],
  requestedTop?: string,
): DigitalModuleTreeResult {
  const parsed = parseHdlProject(files);
  const { moduleToFile, packages, dataFiles } = indexDeclarationsByFile(files);

  if (parsed.moduleOrder.length === 0) {
    return { root: null, orphans: [], packages, dataFiles };
  }

  // Pick top module (matching elaborator default when requestedTop is empty)
  let topName = requestedTop && parsed.modules[requestedTop] ? requestedTop : '';
  if (!topName) {
    const instantiated = new Set<string>();
    for (const mod of Object.values(parsed.modules)) {
      for (const inst of mod.instances) instantiated.add(inst.moduleName);
    }
    const roots = parsed.moduleOrder.filter((n) => !instantiated.has(n));
    topName =
      roots.find((n) => /^tb_|_tb$/i.test(n)) ??
      roots[0] ??
      parsed.moduleOrder[parsed.moduleOrder.length - 1];
  }

  const reachable = new Set<string>();

  const buildNode = (
    modName: string,
    pathKey: string,
    ancestors: Set<string>,
    instanceName?: string,
  ): DigitalModuleTreeNode | null => {
    const mod = parsed.modules[modName];
    const iface = parsed.interfaces?.[modName];
    if (!mod && !iface) return null;
    reachable.add(modName);

    const owner = moduleToFile.get(modName);
    const children: DigitalModuleTreeNode[] = [];

    if (mod && !ancestors.has(modName)) {
      const nextAnc = new Set(ancestors);
      nextAnc.add(modName);
      for (const inst of mod.instances) {
        const child = buildNode(
          inst.moduleName,
          `${pathKey}/${inst.instanceName}`,
          nextAnc,
          inst.instanceName,
        );
        if (child) children.push(child);
      }
    }

    return {
      key: pathKey,
      moduleName: modName,
      instanceName,
      fileId: owner?.id,
      fileName: owner?.name,
      isTop: modName === topName && !instanceName,
      children,
    };
  };

  const root = buildNode(topName, `root:${topName}`, new Set());

  const orphans: DigitalModuleTreeNode[] = [];
  for (const modName of parsed.moduleOrder) {
    if (reachable.has(modName)) continue;
    const node = buildNode(modName, `orphan:${modName}`, new Set());
    if (node) orphans.push(node);
  }

  return { root, orphans, packages, dataFiles };
}
