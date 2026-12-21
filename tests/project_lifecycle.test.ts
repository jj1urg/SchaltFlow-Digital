import { describe, expect, it } from 'vitest';
import { buildDigitalModuleTree } from '../src/core/moduleTree';
import {
  createBlankDigitalProject,
  shouldConfirmBeforeLoadSample,
  shouldConfirmBeforeNewProject,
} from '../src/core/projectLifecycle';
import { DIGITAL_SAMPLES } from '../src/core/samples';
import { runSimulation } from '../src/core/simulator';
import type { HdlSourceFile } from '../src/core/types';

describe('SchaltFlow Digital — Project lifecycle (New Project 4-choice guard)', () => {
  it('creates a blank starter project that elaborates and simulates cleanly', () => {
    const blank = createBlankDigitalProject('trackpad');
    expect(blank.files.length).toBeGreaterThanOrEqual(2);
    expect(blank.settings.inputMode).toBe('trackpad');
    expect(blank.topModule).toBe('tb_top');

    const res = runSimulation(blank.files, { topModule: blank.topModule, maxTime: 500 });
    expect(res.ok).toBe(true);
    expect(res.trace).not.toBeNull();
    expect(res.trace!.endTime).toBeGreaterThan(0);
  });

  it('decides accurately whether to prompt the 4-choice save modal before creating a new project', () => {
    // Already pristine blank -> no confirmation needed
    expect(
      shouldConfirmBeforeNewProject({
        syncStatus: 'local',
        linkedProjectId: null,
        isPristineBlank: true,
      }),
    ).toBe(false);

    // Synced to cloud with no unsaved edits -> no confirmation needed
    expect(
      shouldConfirmBeforeNewProject({
        syncStatus: 'synced',
        linkedProjectId: 'proj_abc',
        isPristineBlank: false,
      }),
    ).toBe(false);

    // Local unlinked non-blank work -> confirm!
    expect(
      shouldConfirmBeforeNewProject({
        syncStatus: 'local',
        linkedProjectId: null,
        isPristineBlank: false,
      }),
    ).toBe(true);

    // Cloud linked but dirty / offline / conflict / error -> confirm!
    for (const status of ['dirty', 'offline', 'conflict', 'error'] as const) {
      expect(
        shouldConfirmBeforeNewProject({
          syncStatus: status,
          linkedProjectId: 'proj_abc',
          isPristineBlank: false,
        }),
      ).toBe(true);
    }
  });

  it('requires confirmation before loading a sample whenever at least one HDL tab remains open', () => {
    expect(shouldConfirmBeforeLoadSample(0)).toBe(false);
    expect(shouldConfirmBeforeLoadSample(1)).toBe(true);
    expect(shouldConfirmBeforeLoadSample(2)).toBe(true);
  });
});

describe('SchaltFlow Digital — Logic-aligned HDL Module Hierarchy Tree', () => {
  it('builds nested hierarchy tree, package list, and orphan modules across multiple files', () => {
    const aluSample = DIGITAL_SAMPLES.find((s) => s.id === 'alu_pipeline')!;
    const extraOrphan: HdlSourceFile = {
      id: 'extra_tb',
      name: 'tb_extra.sv',
      content: `
        module tb_extra;
          logic x = 0;
          initial #5 x = 1;
        endmodule
      `,
    };
    const extraHeader: HdlSourceFile = {
      id: 'defs_h',
      name: 'defs.svh',
      content: '`define WIDTH 4\n',
    };

    const tree = buildDigitalModuleTree(
      [...aluSample.files, extraOrphan, extraHeader],
      'tb_alu_pipe',
    );

    // Root: tb_alu_pipe -> u_pipe (alu_pipe) -> u_alu (alu_core)
    expect(tree.root).not.toBeNull();
    expect(tree.root!.moduleName).toBe('tb_alu_pipe');
    expect(tree.root!.isTop).toBe(true);
    expect(tree.root!.fileId).toBe('tb_alu_pipe');
    expect(tree.root!.children).toHaveLength(1);

    const pipeNode = tree.root!.children[0];
    expect(pipeNode.instanceName).toBe('u_pipe');
    expect(pipeNode.moduleName).toBe('alu_pipe');
    expect(pipeNode.fileId).toBe('alu_pipe');
    expect(pipeNode.children).toHaveLength(1);
    expect(pipeNode.children[0].instanceName).toBe('u_alu');
    expect(pipeNode.children[0].moduleName).toBe('alu_core');

    // Packages & headers extracted
    expect(tree.packages.some((p) => p.name === 'alu_pkg' && p.kind === 'package')).toBe(true);
    expect(tree.packages.some((p) => p.name === 'defs.svh' && p.kind === 'header')).toBe(true);

    // Uninstantiated tb_extra appears in orphans
    expect(tree.orphans.some((o) => o.moduleName === 'tb_extra' && o.fileId === 'extra_tb')).toBe(
      true,
    );
  });
});
