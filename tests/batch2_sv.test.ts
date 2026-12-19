import { describe, expect, it } from 'vitest';
import { resolveLogicVecs, parseSvLiteral } from '../src/core/logic4';
import { runSimulation, sampleAtTime } from '../src/core/simulator';
import type { HdlSourceFile } from '../src/core/types';

describe('SchaltFlow Digital — Batch 2 SV/Verilog features', () => {
  it('resolves multi-driver 4-state vectors (0/1/Z/X) accurately', () => {
    expect(resolveLogicVecs([parseSvLiteral("4'bzzzz"), parseSvLiteral("4'b1010")]).bits).toBe(
      '1010',
    );
    expect(resolveLogicVecs([parseSvLiteral("4'bzzzz"), parseSvLiteral("4'bzzzz")]).bits).toBe(
      'ZZZZ',
    );
    expect(resolveLogicVecs([parseSvLiteral("4'b10zz"), parseSvLiteral("4'bzz01")]).bits).toBe(
      '1001',
    );
    // Bus contention: bit 3 has 1 vs 0 -> X
    expect(resolveLogicVecs([parseSvLiteral("4'b1010"), parseSvLiteral("4'b0010")]).bits).toBe(
      'X010',
    );
  });

  it('expands generate-for (genvar) and generate-if blocks with submodule instances and assigns', () => {
    const files: HdlSourceFile[] = [
      {
        id: 'inv',
        name: 'inv_cell.sv',
        content: `
          module inv_cell (
            input  logic a,
            output logic y
          );
            assign y = ~a;
          endmodule
        `,
      },
      {
        id: 'tb',
        name: 'tb_gen.sv',
        content: `
          module tb_gen;
            localparam int N = 4;
            localparam int INVERT_OUT = 1;
            logic [N-1:0] din = 4'b1010;
            logic [N-1:0] inv_out;
            logic [N-1:0] final_out;

            genvar i;
            generate
              for (i = 0; i < N; i = i + 1) begin : gen_inv
                inv_cell u_inv (
                  .a(din[i]),
                  .y(inv_out[i])
                );
              end

              if (INVERT_OUT == 1) begin : gen_mode
                assign final_out = inv_out;
              end else begin : gen_bypass
                assign final_out = din;
              end
            endgenerate

            initial begin
              #10 din = 4'b1100;
              #10 $finish;
            end
          endmodule
        `,
      },
    ];

    const res = runSimulation(files, { topModule: 'tb_gen', maxTime: 100 });
    expect(
      res.diagnostics.filter((d) => d.severity === 'error'),
      JSON.stringify(res.diagnostics),
    ).toHaveLength(0);
    expect(res.ok).toBe(true);
    // 4 generated inv_cell instances should exist in hierarchy!
    const invInsts = res.elaborated!.instances.filter((inst) => inst.moduleName === 'inv_cell');
    expect(invInsts).toHaveLength(4);
    expect(sampleAtTime(res.trace!, 0).values['tb_gen.final_out']).toBe('0101');
    expect(sampleAtTime(res.trace!, 10).values['tb_gen.final_out']).toBe('0011');
  });

  it('executes fork..join, fork..join_any, and fork..join_none parallel threads', () => {
    const files: HdlSourceFile[] = [
      {
        id: 'tb',
        name: 'tb_fork.sv',
        content: `
          module tb_fork;
            logic [7:0] t_join = 8'd0;
            logic [7:0] t_any  = 8'd0;
            logic [7:0] bg_done = 8'd0;

            initial begin
              // 1. fork..join waits for slowest branch (20ns)
              fork
                #10;
                #20;
              join
              t_join = $time; // 20

              // 2. fork..join_any resumes on fastest branch (20 + 5 = 25ns)
              fork
                #5;
                #30;
              join_any
              t_any = $time; // 25

              // 3. fork..join_none continues immediately while background sets bg_done at 25+10=35ns
              fork
                #10 bg_done = 8'd1;
              join_none

              #20 $finish; // finishes at 45ns
            end
          endmodule
        `,
      },
    ];

    const res = runSimulation(files, { maxTime: 100 });
    expect(
      res.diagnostics.filter((d) => d.severity === 'error'),
      JSON.stringify(res.diagnostics),
    ).toHaveLength(0);
    expect(res.ok).toBe(true);
    expect(res.trace!.endTime).toBe(45);
    expect(sampleAtTime(res.trace!, 20).values['tb_fork.t_join']).toBe('00010100'); // 20
    expect(sampleAtTime(res.trace!, 25).values['tb_fork.t_any']).toBe('00011001'); // 25
    expect(sampleAtTime(res.trace!, 30).values['tb_fork.bg_done']).toBe('00000000'); // not yet
    expect(sampleAtTime(res.trace!, 35).values['tb_fork.bg_done']).toBe('00000001'); // done at 35
  });

  it('resolves shared inout tri-state bus across multiple submodules (Z, single driver, and X conflict)', () => {
    const files: HdlSourceFile[] = [
      {
        id: 'dev',
        name: 'bus_dev.sv',
        content: `
          module bus_dev (
            input  logic       oe,
            input  logic [3:0] tx,
            output logic [3:0] rx,
            inout  logic [3:0] dq
          );
            assign dq = oe ? tx : 4'bzzzz;
            assign rx = dq;
          endmodule
        `,
      },
      {
        id: 'tb',
        name: 'tb_inout.sv',
        content: `
          module tb_inout;
            logic       oe1 = 0, oe2 = 0;
            logic [3:0] tx1 = 4'hA, tx2 = 4'h5;
            logic [3:0] rx1, rx2;
            wire  [3:0] bus;

            bus_dev u_d1 (.oe(oe1), .tx(tx1), .rx(rx1), .dq(bus));
            bus_dev u_d2 (.oe(oe2), .tx(tx2), .rx(rx2), .dq(bus));

            initial begin
              // t=0: both off -> Z
              #10 oe1 = 1; // t=10: d1 drives 4'hA -> d2 receives 4'hA
              #10 oe1 = 0; oe2 = 1; // t=20: d2 drives 4'h5 -> d1 receives 4'h5
              #10 oe1 = 1; oe2 = 1; // t=30: both drive A vs 5 -> XXXX contention!
              #10 $finish;
            end
          endmodule
        `,
      },
    ];

    const res = runSimulation(files, { topModule: 'tb_inout', maxTime: 100 });
    expect(
      res.diagnostics.filter((d) => d.severity === 'error'),
      JSON.stringify(res.diagnostics),
    ).toHaveLength(0);
    expect(res.ok).toBe(true);
    expect(sampleAtTime(res.trace!, 0).values['tb_inout.bus']).toBe('ZZZZ');
    expect(sampleAtTime(res.trace!, 10).values['tb_inout.bus']).toBe('1010');
    expect(sampleAtTime(res.trace!, 10).values['tb_inout.rx2']).toBe('1010');
    expect(sampleAtTime(res.trace!, 20).values['tb_inout.bus']).toBe('0101');
    expect(sampleAtTime(res.trace!, 20).values['tb_inout.rx1']).toBe('0101');
    expect(sampleAtTime(res.trace!, 30).values['tb_inout.bus']).toBe('XXXX');
  });

  it('executes $strobe and $monitor in Postponed region (after NBA updates settle)', () => {
    const files: HdlSourceFile[] = [
      {
        id: 'tb',
        name: 'tb_strobe.sv',
        content: `
          module tb_strobe;
            logic [3:0] val = 4'd0;

            initial begin
              $monitor("MON val=%0d", val);
              val <= 4'd5;
              $display("DISP val=%0d", val);
              $strobe("STRB val=%0d", val);
              #10 val <= 4'd9;
              #10 $finish;
            end
          endmodule
        `,
      },
    ];

    const res = runSimulation(files, { maxTime: 100 });
    expect(
      res.diagnostics.filter((d) => d.severity === 'error'),
      JSON.stringify(res.diagnostics),
    ).toHaveLength(0);
    expect(res.ok).toBe(true);
    const logs = res.trace!.console;
    // At t=0: $display sees old value (0) before NBA, while $strobe and $monitor see settled NBA value (5)!
    expect(logs.some((l) => l.t === 0 && l.text === 'DISP val=0')).toBe(true);
    expect(logs.some((l) => l.t === 0 && l.text === 'STRB val=5')).toBe(true);
    expect(logs.some((l) => l.t === 0 && l.text === 'MON val=5')).toBe(true);
    // At t=10: $monitor fires automatically when val settles to 9!
    expect(logs.some((l) => l.t === 10 && l.text === 'MON val=9')).toBe(true);
  });
});
