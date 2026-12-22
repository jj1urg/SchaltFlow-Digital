import { describe, expect, it } from 'vitest';
import {
  closeFileTab,
  createBlankDigitalProject,
  openFileTab,
  renameFileInProject,
  renameModuleInProject,
  reorderFileTabs,
  resolveOpenFileIds,
  shouldConfirmBeforeOpenCloudProject,
} from '../src/core/projectLifecycle';
import {
  computeWaveformTwoFingerTransform,
  computeWaveformWheelZoom,
  MAX_WAVEFORM_ZOOM,
} from '../src/core/waveformTouch';
import { classifyWheelGesture } from '../src/core/wheelInput';

describe('SchaltFlow Digital — Batch B UX: 4096x waveform zoom, pinch zoom, visualizer wheel guard, tabs, cloud open guard', () => {
  it('supports ultra-high waveform zoom up to 4096x and cursor-anchored trackpad pinch zoom', () => {
    expect(MAX_WAVEFORM_ZOOM).toBeGreaterThanOrEqual(4096);

    const twoFinger = computeWaveformTwoFingerTransform({
      startMidX: 300,
      currentMidX: 300,
      startDist: 50,
      currentDist: 200,
      startZoom: 1000,
      startScrollLeft: 50000,
      containerLeft: 100,
      containerWidth: 800,
    });
    expect(twoFinger.nextZoom).toBe(4000);

    // Trackpad pinch-in (negative deltaY with ctrlKey) zooms in while keeping cursor X anchored
    const wheelZoom = computeWaveformWheelZoom({
      currentZoom: 4,
      deltaY: -69.3147, // exp(+0.693) ~= 2x
      anchorClientX: 500,
      containerLeft: 100,
      containerWidth: 800,
      scrollLeft: 400,
    });
    expect(wheelZoom.nextZoom).toBeGreaterThan(7.5);
    expect(wheelZoom.nextZoom).toBeLessThan(8.5);
    // Anchor at plotX = 400 + 400 = 800 -> scaled ~1600 -> scrollLeft ~1200
    expect(wheelZoom.nextScrollLeft).toBeGreaterThan(1100);
    expect(wheelZoom.nextScrollLeft).toBeLessThan(1300);
  });

  it('prevents accidental zoom during fast straight vertical trackpad scrolls in Auto mode', () => {
    // First trackpad event establishes trackpad gesture window
    const g1 = classifyWheelGesture({
      mode: 'auto',
      deltaX: 0,
      deltaY: 18,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      now: 1000,
      lastTrackpadTs: 0,
    });
    expect(g1.action).toBe('pan');

    // Fast vertical swipe produces deltaY = 120 (which previously mimicked mouse wheel!)
    const g2 = classifyWheelGesture({
      mode: 'auto',
      deltaX: 0,
      deltaY: 120,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      now: 1080,
      lastTrackpadTs: g1.nextLastTrackpadTs,
    });
    expect(g2.action).toBe('pan');

    // Explicit pinch (ctrlKey) always zooms
    const g3 = classifyWheelGesture({
      mode: 'auto',
      deltaX: 0,
      deltaY: -12,
      deltaMode: 0,
      ctrlKey: true,
      metaKey: false,
      shiftKey: false,
      now: 1120,
      lastTrackpadTs: g2.nextLastTrackpadTs,
    });
    expect(g3.action).toBe('zoom');
  });

  it('closes upper tabs without deleting project files, reopens from tree, and supports tab reordering', () => {
    const base = createBlankDigitalProject();
    expect(resolveOpenFileIds(base)).toEqual(['top', 'tb_top']);

    // Close active tab 'top' -> file remains in base.files, only openFileIds shrinks!
    const afterClose = closeFileTab(base, 'top');
    expect(afterClose.files.map((f) => f.id)).toEqual(['top', 'tb_top']);
    expect(resolveOpenFileIds(afterClose)).toEqual(['tb_top']);
    expect(afterClose.activeFileId).toBe('tb_top');

    // Close last open tab -> 0 open tabs (empty workspace), yet both files stay in hierarchy tree!
    const allClosed = closeFileTab(afterClose, 'tb_top');
    expect(allClosed.files.map((f) => f.id)).toEqual(['top', 'tb_top']);
    expect(resolveOpenFileIds(allClosed)).toEqual([]);
    expect(allClosed.activeFileId).toBe('');

    // Reopen from tree
    const reopened = openFileTab(allClosed, 'top');
    expect(resolveOpenFileIds(reopened)).toEqual(['top']);
    expect(reopened.activeFileId).toBe('top');

    // Reorder tabs with explicit before/after insertion slot
    const bothOpen = openFileTab(reopened, 'tb_top');
    expect(resolveOpenFileIds(bothOpen)).toEqual(['top', 'tb_top']);
    const reorderedBefore = reorderFileTabs(bothOpen, 'tb_top', 'top', 'before');
    expect(resolveOpenFileIds(reorderedBefore)).toEqual(['tb_top', 'top']);
    const reorderedAfter = reorderFileTabs(reorderedBefore, 'tb_top', 'top', 'after');
    expect(resolveOpenFileIds(reorderedAfter)).toEqual(['top', 'tb_top']);
  });

  it('renames files from tabs/tree and renames module declarations from the hierarchy tree', () => {
    const base = createBlankDigitalProject();
    const renamedFile = renameFileInProject(base, 'top', 'counter.sv');
    expect(renamedFile.files.find((f) => f.id === 'top')?.name).toBe('counter.sv');

    // Empty or duplicate name is ignored safely
    expect(renameFileInProject(renamedFile, 'top', '   ').files[0].name).toBe('counter.sv');
    expect(renameFileInProject(renamedFile, 'top', 'tb_top.sv').files[0].name).toBe('counter.sv');

    // Rename module `top` -> `counter_core` updates declaration and instantiation in tb_top
    const renamedMod = renameModuleInProject(base, 'top', 'counter_core', 'top');
    expect(renamedMod.renamed).toBe(true);
    expect(renamedMod.project.files.find((f) => f.id === 'top')?.content).toContain(
      'module counter_core',
    );
    expect(renamedMod.project.files.find((f) => f.id === 'tb_top')?.content).toContain(
      'counter_core u_dut',
    );

    // Renaming topModule also updates project.topModule
    const renamedTop = renameModuleInProject(base, 'tb_top', 'tb_counter', 'tb_top');
    expect(renamedTop.renamed).toBe(true);
    expect(renamedTop.project.topModule).toBe('tb_counter');
  });

  it('guards opening a recent cloud project whenever current work is unsynced or local-only', () => {
    // Local-only edited project -> MUST confirm
    expect(
      shouldConfirmBeforeOpenCloudProject({
        targetProjectId: 'cloud_2',
        linkedProjectId: null,
        syncStatus: 'local',
        isPristineBlank: false,
      }),
    ).toBe(true);

    // Linked project with dirty edits -> MUST confirm
    expect(
      shouldConfirmBeforeOpenCloudProject({
        targetProjectId: 'cloud_2',
        linkedProjectId: 'cloud_1',
        syncStatus: 'dirty',
        isPristineBlank: false,
      }),
    ).toBe(true);

    // Linked project already synced -> NO confirmation needed
    expect(
      shouldConfirmBeforeOpenCloudProject({
        targetProjectId: 'cloud_2',
        linkedProjectId: 'cloud_1',
        syncStatus: 'synced',
        isPristineBlank: false,
      }),
    ).toBe(false);

    // Pristine blank project -> NO confirmation needed
    expect(
      shouldConfirmBeforeOpenCloudProject({
        targetProjectId: 'cloud_2',
        linkedProjectId: null,
        syncStatus: 'local',
        isPristineBlank: true,
      }),
    ).toBe(false);
  });
});
