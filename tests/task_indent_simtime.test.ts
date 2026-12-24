import { describe, expect, it } from 'vitest';
import { indentSelection, insertAutoIndentedNewline } from '../src/core/hdlEditor';
import {
  formatSimTime,
  MAX_SIM_TIME_NS,
  parseSimTimeInput,
  SIM_TIME_PRESETS,
} from '../src/core/simConfig';
import { runSimulation } from '../src/core/simulator';
import type { HdlSourceFile } from '../src/core/types';

describe('Digital: task refinements, configurable indent, and 1s sim time presets', () => {
  it('supports simulation time presets and parsing/formatting up to 1 s', () => {
    expect(MAX_SIM_TIME_NS).toBeGreaterThanOrEqual(1_000_000_000);
    expect(SIM_TIME_PRESETS.some((p) => p.ns === 10_000_000)).toBe(true);
    expect(SIM_TIME_PRESETS.some((p) => p.ns === 100_000_000)).toBe(true);
    expect(SIM_TIME_PRESETS.some((p) => p.ns === 1_000_000_000)).toBe(true);

    expect(parseSimTimeInput('10ms')).toBe(10_000_000);
    expect(parseSimTimeInput('0.5s')).toBe(500_000_000);
    expect(parseSimTimeInput('1 s')).toBe(1_000_000_000);
    expect(formatSimTime(1_000_000_000)).toBe('1 s');
    expect(formatSimTime(1_500_000_000)).toBe('1.5 s');
    expect(formatSimTime(250_000_000)).toBe('250 ms');
  });

  it('supports configurable space width and tab character mode in editor indent helpers', () => {
    const src = 'a\nb';
    // 4-space indent
    const sp4 = indentSelection(src, 0, src.length, false, { width: 4, useTabs: false });
    expect(sp4.value).toBe('    a\n    b');
    const sp4Out = indentSelection(sp4.value, 0, sp4.value.length, true, {
      width: 4,
      useTabs: false,
    });
    expect(sp4Out.value).toBe('a\nb');

    // Tab character indent
    const tabSingle = indentSelection('abc', 0, 0, false, { width: 4, useTabs: true });
    expect(tabSingle.value).toBe('\tabc');
    expect(tabSingle.selectionStart).toBe(1);

    const tabBlock = indentSelection(src, 0, src.length, false, { width: 4, useTabs: true });
    expect(tabBlock.value).toBe('\ta\n\tb');
    const tabOut = indentSelection(tabBlock.value, 0, tabBlock.value.length, true, {
      width: 4,
      useTabs: true,
    });
    expect(tabOut.value).toBe('a\nb');

    // Smart auto-indent with 4 spaces or tab
    const nlSp4 = insertAutoIndentedNewline('if (x) begin', 12, 12, { width: 4, useTabs: false });
    expect(nlSp4.value).toBe('if (x) begin\n    ');
    const nlTab = insertAutoIndentedNewline('if (x) begin', 12, 12, { width: 4, useTabs: true });
    expect(nlTab.value).toBe('if (x) begin\n\t');
  });

  it('executes bare zero-arg task calls, 1-bit logic args, sync localDecls, and early return inside task', () => {
    const files: HdlSourceFile[] = [
      {
        id: 'tb',
        name: 'tb_task.sv',
        content: `
module tb_task;
  logic clk = 0;
  logic flag = 0;
  logic [7:0] sync_out = 0;
  logic [7:0] step_count = 0;

  task pulse_clk;
    #5 clk = 1;
    #5 clk = 0;
  endtask

  task check_early(input logic skip, output logic [7:0] res);
    logic [7:0] tmp = 8'hA0;
    if (skip) begin
      res = tmp;
      return;
    end
    res = tmp + 8'h05;
  endtask

  always @(posedge clk) begin
    check_early(flag, sync_out);
  end

  initial begin
    flag = 1'b1;
    pulse_clk;
    step_count = 8'd1;
    flag = 1'b0;
    pulse_clk;
    step_count = 8'd2;
    #10 $finish;
  end
endmodule
`,
      },
    ];

    const res = runSimulation(files, 'tb_task', { maxTime: 500 });
    expect(res.diagnostics.filter((d) => d.severity === 'error')).toHaveLength(0);
    const stepTrace = res.trace?.changes['tb_task.step_count'];
    const syncTrace = res.trace?.changes['tb_task.sync_out'];
    expect(stepTrace).toBeDefined();
    expect(syncTrace).toBeDefined();

    // First posedge clk with flag=1 should hit early return -> 8'hA0 (10100000)
    expect(syncTrace!.some((p) => p.v === '10100000')).toBe(true);
    // Second posedge clk with flag=0 should fall through -> 8'hA5 (10100101)
    expect(syncTrace!.at(-1)?.v).toBe('10100101');
    // Caller initial block should not be aborted by task return
    expect(stepTrace!.at(-1)?.v).toBe('00000010');
  });
});
