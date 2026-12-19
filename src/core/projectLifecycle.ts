import type { CloudSyncStatus } from './cloudSync';
import type { DigitalProject, InputMode } from './types';

export type NewProjectChoice = 'save_cloud' | 'save_local' | 'discard' | 'cancel';

export interface NewProjectGuardParams {
  syncStatus: CloudSyncStatus;
  linkedProjectId: string | null;
  isPristineBlank: boolean;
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
