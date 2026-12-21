import { describe, expect, it } from 'vitest';
import { runSimulation, sampleAtTime } from '../src/core/simulator';
import type { HdlSourceFile } from '../src/core/types';

describe('SchaltFlow Digital — Batch 3 SV/Verilog features', () => {
  it('expands function-like macros and handles `ifdef / `elsif / `else / `endif / `undef', () => {
    const files: HdlSourceFile[] = [
      {
        id: 'tb',
        name: 'tb_macro.sv',
        content: `
          \`define MODE_B
          \`define ADD2(a, b) ((a) + (b))
          \`define SCALE(x, k) ((x) * (k))

          module tb_macro;
            logic [7:0] res = 8'd0;
            logic [7:0] mode_id = 8'd0;

            initial begin
              \`ifdef MODE_A
                mode_id = 8'd1;
              \`elsif MODE_B
                mode_id = 8'd2;
              \`else
                mode_id = 8'd3;
              \`endif

              res = \`SCALE(\`ADD2(8'd3, 8'd4), 8'd5); // (3 + 4) * 5 = 35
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
    expect(sampleAtTime(res.trace!, 10).values['tb_macro.mode_id']).toBe('00000010'); // 2
    expect(sampleAtTime(res.trace!, 10).values['tb_macro.res']).toBe('00100011'); // 35
  });

  it('elaborates and simulates SystemVerilog interface and modport across producer/consumer modules', () => {
    const files: HdlSourceFile[] = [
      {
        id: 'if',
        name: 'axis_if.sv',
        content: `
          interface axis_if #(parameter int W = 8) (input logic clk);
            logic         valid;
            logic         ready;
            logic [W-1:0] data;

            modport master (input clk, input ready, output valid, output data);
            modport slave  (input clk, input valid, input data, output ready);
          endinterface
        `,
      },
      {
        id: 'prod',
        name: 'axis_prod.sv',
        content: `
          module axis_prod (
            input logic rst_n,
            axis_if.master m_axis
          );
            always_ff @(posedge m_axis.clk or negedge rst_n) begin
              if (!rst_n) begin
                m_axis.valid <= 1'b0;
                m_axis.data  <= 8'd0;
              end else if (!m_axis.valid) begin
                m_axis.valid <= 1'b1;
                m_axis.data  <= 8'h5A;
              end else if (m_axis.ready) begin
                m_axis.data  <= m_axis.data + 8'd1;
              end
            end
          endmodule
        `,
      },
      {
        id: 'cons',
        name: 'axis_cons.sv',
        content: `
          module axis_cons (
            input  logic       rst_n,
            output logic [7:0] last_rx,
            axis_if.slave      s_axis
          );
            assign s_axis.ready = rst_n;

            always_ff @(posedge s_axis.clk or negedge rst_n) begin
              if (!rst_n) begin
                last_rx <= 8'd0;
              end else if (s_axis.valid && s_axis.ready) begin
                last_rx <= s_axis.data;
              end
            end
          endmodule
        `,
      },
      {
        id: 'tb',
        name: 'tb_axis.sv',
        content: `
          module tb_axis;
            logic clk = 0;
            logic rst_n = 0;
            logic [7:0] last_rx;

            always #5 clk = ~clk;

            axis_if #(.W(8)) u_bus (.clk(clk));
            axis_prod u_prod (.rst_n(rst_n), .m_axis(u_bus));
            axis_cons u_cons (.rst_n(rst_n), .last_rx(last_rx), .s_axis(u_bus));

            initial begin
              #12 rst_n = 1;
              #40 $finish;
            end
          endmodule
        `,
      },
    ];

    const res = runSimulation(files, { topModule: 'tb_axis', maxTime: 100 });
    expect(
      res.diagnostics.filter((d) => d.severity === 'error'),
      JSON.stringify(res.diagnostics),
    ).toHaveLength(0);
    expect(res.ok).toBe(true);
    // At t=52: producer drove 0x5A, then 0x5B, 0x5C, and consumer latched via s_axis!
    const finalSnap = sampleAtTime(res.trace!, 52);
    expect(finalSnap.values['tb_axis.u_bus.valid']).toBe('1');
    expect(finalSnap.values['tb_axis.u_bus.ready']).toBe('1');
    expect(Number.parseInt(finalSnap.values['tb_axis.last_rx'], 2)).toBeGreaterThanOrEqual(0x5a);
  });

  it('supports wait(cond) level-sensitive suspension and named event triggers (-> ev / @(ev))', () => {
    const files: HdlSourceFile[] = [
      {
        id: 'tb',
        name: 'tb_sync.sv',
        content: `
          module tb_sync;
            logic [3:0] count = 4'd0;
            logic       wait_hit = 1'b0;
            logic       ev_hit = 1'b0;
            event       go_ev;

            initial begin
              #10 count = 4'd3;
              #10 count = 4'd5;
              #10 -> go_ev;
              #10 $finish;
            end

            initial begin
              wait (count == 4'd5);
              wait_hit = 1'b1;
              @(go_ev);
              ev_hit = 1'b1;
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
    expect(sampleAtTime(res.trace!, 15).values['tb_sync.wait_hit']).toBe('0');
    expect(sampleAtTime(res.trace!, 20).values['tb_sync.wait_hit']).toBe('1');
    expect(sampleAtTime(res.trace!, 25).values['tb_sync.ev_hit']).toBe('0');
    expect(sampleAtTime(res.trace!, 30).values['tb_sync.ev_hit']).toBe('1');
  });

  it('supports disable fork, wait fork, and final blocks for timeout-guarded testbenches', () => {
    const files: HdlSourceFile[] = [
      {
        id: 'tb',
        name: 'tb_fork_ctrl.sv',
        content: `
          module tb_fork_ctrl;
            logic done = 1'b0;
            logic timed_out = 1'b0;
            logic bg1 = 1'b0;
            logic bg2 = 1'b0;
            logic all_bg_done = 1'b0;

            initial begin
              #15 done = 1'b1;
            end

            initial begin
              // Timeout guard: done arrives at t=15, disable fork must cancel the #40 timeout!
              fork
                begin
                  @(posedge done);
                end
                begin
                  #40 timed_out = 1'b1;
                end
              join_any
              disable fork;

              // wait fork must wait for all join_none background jobs (15+10=25, 15+20=35)
              fork
                begin #10 bg1 = 1'b1; end
                begin #20 bg2 = 1'b1; end
              join_none
              wait fork;
              all_bg_done = 1'b1;

              #20 $finish; // finishes at t=55 (past the cancelled #40 timeout!)
            end

            final begin
              $display("FINAL timed_out=%0d all_bg=%0d", timed_out, all_bg_done);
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
    expect(res.trace!.endTime).toBe(55);
    expect(sampleAtTime(res.trace!, 55).values['tb_fork_ctrl.timed_out']).toBe('0');
    expect(sampleAtTime(res.trace!, 30).values['tb_fork_ctrl.all_bg_done']).toBe('0');
    expect(sampleAtTime(res.trace!, 35).values['tb_fork_ctrl.all_bg_done']).toBe('1');
    expect(res.trace!.console.some((l) => l.text === 'FINAL timed_out=0 all_bg=1')).toBe(true);
  });

  it('evaluates SystemVerilog inside operator with values, ranges, and wildcard literals', () => {
    const files: HdlSourceFile[] = [
      {
        id: 'tb',
        name: 'tb_inside.sv',
        content: `
          module tb_inside;
            logic [3:0] x = 4'd0;
            logic       hit_range;
            logic       hit_wild;

            assign hit_range = x inside {4'd1, [4'd4:4'd7], 4'd15};
            assign hit_wild  = x inside {4'b10??};

            initial begin
              #10 x = 4'd5;  // in [4:7] -> hit_range=1, hit_wild=0
              #10 x = 4'd9;  // 4'b1001  -> hit_range=0, hit_wild=1
              #10 x = 4'd15; // 15       -> hit_range=1, hit_wild=0
              #10 x = 4'd2;  // neither  -> hit_range=0, hit_wild=0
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
    expect(sampleAtTime(res.trace!, 10).values['tb_inside.hit_range']).toBe('1');
    expect(sampleAtTime(res.trace!, 10).values['tb_inside.hit_wild']).toBe('0');
    expect(sampleAtTime(res.trace!, 20).values['tb_inside.hit_range']).toBe('0');
    expect(sampleAtTime(res.trace!, 20).values['tb_inside.hit_wild']).toBe('1');
    expect(sampleAtTime(res.trace!, 30).values['tb_inside.hit_range']).toBe('1');
    expect(sampleAtTime(res.trace!, 40).values['tb_inside.hit_range']).toBe('0');
  });
});
