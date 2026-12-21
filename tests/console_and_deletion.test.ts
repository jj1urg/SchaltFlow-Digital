import { describe, expect, it } from 'vitest';
import {
  buildConsoleExportFilename,
  formatConsoleEntry,
  formatConsoleLog,
} from '../src/core/consoleFormat';
import { buildDigitalModuleTree } from '../src/core/moduleTree';
import {
  createBlankDigitalProject,
  removeFileFromProject,
  removeModuleFromProject,
  removePackageOrHeaderFromProject,
} from '../src/core/projectLifecycle';
import type { ConsoleEntry, DigitalProject } from '../src/core/types';

describe('SchaltFlow Digital — Console copy & text export formatting', () => {
  const sampleEntries: ConsoleEntry[] = [
    { t: 0, text: 'Simulation start', level: 'info' },
    { t: 15, text: 'val=42, flag=1', level: 'info' },
    { t: 50, text: '$finish called at t=50', level: 'finish' },
  ];

  it('formats console entries as plain text by default and with timestamps when enabled', () => {
    expect(formatConsoleEntry(sampleEntries[1])).toBe('val=42, flag=1');
    expect(formatConsoleEntry(sampleEntries[1], { includeTimestamps: true })).toBe(
      '[t=15] val=42, flag=1',
    );

    expect(formatConsoleLog(sampleEntries)).toBe(
      ['Simulation start', 'val=42, flag=1', '$finish called at t=50'].join('\n'),
    );
    expect(formatConsoleLog(sampleEntries, { includeTimestamps: true })).toBe(
      ['[t=0] Simulation start', '[t=15] val=42, flag=1', '[t=50] $finish called at t=50'].join(
        '\n',
      ),
    );
  });

  it('builds safe filenames for console text export', () => {
    expect(buildConsoleExportFilename('tb_alu_pipe')).toBe('tb_alu_pipe_console.txt');
    expect(buildConsoleExportFilename('my top/mod')).toBe('my_top_mod_console.txt');
    expect(buildConsoleExportFilename('')).toBe('console.txt');
  });
});

describe('SchaltFlow Digital — Closing the last tab (empty HDL workspace)', () => {
  it('allows deleting files all the way down to zero files and clears activeFileId and topModule', () => {
    const proj = createBlankDigitalProject('auto');
    expect(proj.files).toHaveLength(2);

    const afterFirst = removeFileFromProject(proj, 'top');
    expect(afterFirst.files).toHaveLength(1);
    expect(afterFirst.activeFileId).toBe('tb_top');
    expect(afterFirst.topModule).toBe('tb_top');

    // Deleting the last remaining tab succeeds and leaves files empty
    const afterLast = removeFileFromProject(afterFirst, 'tb_top');
    expect(afterLast.files).toHaveLength(0);
    expect(afterLast.activeFileId).toBe('');
    expect(afterLast.topModule).toBe('');
  });

  it('clears topModule when the deleted file defined the selected topModule', () => {
    const proj = createBlankDigitalProject('auto');
    const next = removeFileFromProject(proj, 'tb_top');
    expect(next.files).toHaveLength(1);
    expect(next.files[0].id).toBe('top');
    expect(next.topModule).toBe('');
  });
});

describe('SchaltFlow Digital — Deleting modules/packages from Module Hierarchy', () => {
  it('deletes the owning file when it only contains the deleted module (even if last file)', () => {
    const proj = createBlankDigitalProject('auto');
    const res1 = removeModuleFromProject(proj, 'top', 'top');
    expect(res1.removed).toBe(true);
    expect(res1.removedFile).toBe(true);
    expect(res1.project.files.map((f) => f.id)).toEqual(['tb_top']);

    const res2 = removeModuleFromProject(res1.project, 'tb_top', 'tb_top');
    expect(res2.removed).toBe(true);
    expect(res2.removedFile).toBe(true);
    expect(res2.project.files).toHaveLength(0);
    expect(res2.project.activeFileId).toBe('');
    expect(res2.project.topModule).toBe('');
  });

  it('surgically removes only the target module block when multiple modules share one file', () => {
    const multiFileProj: DigitalProject = {
      version: 1,
      name: 'MultiModule',
      topModule: 'top_m',
      activeFileId: 'all',
      files: [
        {
          id: 'all',
          name: 'all.sv',
          content: `// shared file
module sub_a (input logic x, output logic y);
  // comment with endmodule inside string "endmodule"
  assign y = ~x;
endmodule : sub_a

module top_m;
  logic a = 0;
  logic b;
  sub_a u0(.x(a), .y(b));
endmodule
`,
        },
      ],
      watchedSignals: [],
      settings: { inputMode: 'auto', maxSimTime: 100, radix: 'hex' },
    };

    const res = removeModuleFromProject(multiFileProj, 'sub_a', 'all');
    expect(res.removed).toBe(true);
    expect(res.removedFile).toBe(false);
    expect(res.project.files).toHaveLength(1);
    expect(res.project.files[0].content).not.toContain('module sub_a');
    expect(res.project.files[0].content).toContain('module top_m');

    const tree = buildDigitalModuleTree(res.project.files, res.project.topModule);
    expect(tree.root?.moduleName).toBe('top_m');
    expect(tree.root?.children).toHaveLength(0);
  });

  it('deletes a standalone package or header entry from the module hierarchy', () => {
    const proj: DigitalProject = {
      version: 1,
      name: 'PkgProj',
      topModule: 'dut',
      activeFileId: 'dut',
      files: [
        {
          id: 'pkg',
          name: 'my_pkg.sv',
          content: `package my_pkg;\n  localparam int W = 8;\nendpackage\n`,
        },
        {
          id: 'hdr',
          name: 'defs.svh',
          content: '`define FOO 1\n',
        },
        {
          id: 'dut',
          name: 'dut.sv',
          content: `module dut;\nendmodule\n`,
        },
      ],
      watchedSignals: [],
      settings: { inputMode: 'auto', maxSimTime: 100, radix: 'hex' },
    };

    const r1 = removePackageOrHeaderFromProject(proj, {
      name: 'my_pkg',
      fileId: 'pkg',
      kind: 'package',
    });
    expect(r1.removed).toBe(true);
    expect(r1.removedFile).toBe(true);
    expect(r1.project.files.map((f) => f.id)).toEqual(['hdr', 'dut']);

    const r2 = removePackageOrHeaderFromProject(r1.project, {
      name: 'defs.svh',
      fileId: 'hdr',
      kind: 'header',
    });
    expect(r2.removed).toBe(true);
    expect(r2.removedFile).toBe(true);
    expect(r2.project.files.map((f) => f.id)).toEqual(['dut']);
  });
});
