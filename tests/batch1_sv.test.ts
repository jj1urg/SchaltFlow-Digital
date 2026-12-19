import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { vecToInt } from '../src/core/logic4';
import { runSimulation, sampleAtTime } from '../src/core/simulator';
import type { HdlSourceFile } from '../src/core/types';

describe('SchaltFlow Digital — Batch 1 SV/Verilog features', () => {
  it('evaluates wire declaration assignments continuously (`wire x = expr;`)', () => {
    const files: HdlSourceFile[] = [
      {
        id: 'tb',
        name: 'tb_wire.sv',
        content: `
          module tb_wire;
            logic [3:0] a = 4'd2;
            logic [3:0] b = 4'd3;
            wire  [3:0] sum = a + b;
            wire        gt5 = (sum > 4'd5);

            initial begin
              #10 a = 4'd5;
              #10 b = 4'd4;
              #10 $finish;
            end
          endmodule
        `,
      },
    ];
    const res = runSimulation(files, { maxTime: 100 });
    expect(res.ok).toBe(true);
    expect(sampleAtTime(res.trace!, 0).values['tb_wire.sum']).toBe('0101');
    expect(sampleAtTime(res.trace!, 0).values['tb_wire.gt5']).toBe('0');
    expect(sampleAtTime(res.trace!, 10).values['tb_wire.sum']).toBe('1000');
    expect(sampleAtTime(res.trace!, 10).values['tb_wire.gt5']).toBe('1');
    expect(sampleAtTime(res.trace!, 20).values['tb_wire.sum']).toBe('1001');
  });

  it('supports user-defined function (ANSI & non-ANSI) and behavioral task with #delay/@(posedge)', () => {
    const files: HdlSourceFile[] = [
      {
        id: 'tb',
        name: 'tb_func_task.sv',
        content: `
          module tb_func_task;
            logic       clk = 0;
            logic [7:0] x = 8'd0;
            logic [7:0] y;
            logic [7:0] z;

            function logic [7:0] add_one(input logic [7:0] v);
              return v + 8'd1;
            endfunction

            function [7:0] double_val;
              input [7:0] v;
              begin
                double_val = v << 1;
              end
            endfunction

            assign y = add_one(x);
            assign z = double_val(y);

            task send_val(input logic [7:0] val);
              begin
                @(posedge clk);
                x = val;
              end
            endtask

            always #5 clk = ~clk;

            initial begin
              send_val(8'd10);
              send_val(8'd20);
              #10 $finish;
            end
          endmodule
        `,
      },
    ];
    const res = runSimulation(files, { maxTime: 200 });
    expect(
      res.diagnostics.filter((d) => d.severity === 'error'),
      JSON.stringify(res.diagnostics),
    ).toHaveLength(0);
    expect(res.ok).toBe(true);
    // At t=5: x=10 -> y=11 -> z=22
    expect(sampleAtTime(res.trace!, 5).values['tb_func_task.y']).toBe('00001011');
    expect(sampleAtTime(res.trace!, 5).values['tb_func_task.z']).toBe('00010110');
    // At t=15: x=20 -> y=21 -> z=42
    expect(sampleAtTime(res.trace!, 15).values['tb_func_task.y']).toBe('00010101');
    expect(sampleAtTime(res.trace!, 15).values['tb_func_task.z']).toBe('00101010');
  });

  it('supports shorthand unpacked arrays, packed 2D arrays, always_latch, do-while, break, continue', () => {
    const files: HdlSourceFile[] = [
      {
        id: 'tb',
        name: 'tb_arrays_ctrl.sv',
        content: `
          module tb_arrays_ctrl;
            logic [7:0] mem [4];
            logic [3:0][7:0] packed_bus;
            logic [7:0] sum = 8'd0;
            logic [7:0] lane2;
            logic en = 0;
            logic [7:0] latch_q;

            assign lane2 = packed_bus[2];

            always_latch begin
              if (en) latch_q = lane2;
            end

            initial begin
              int i;
              for (i = 0; i < 4; i++) begin
                mem[i] = i + 1; // 1, 2, 3, 4
              end
              packed_bus[2] = 8'hAB;

              i = 0;
              do begin
                i = i + 1;
                if (i == 2) continue;
                sum = sum + mem[i - 1];
                if (i == 3) break;
              end while (i < 4);
              // sum = mem[0] (1) + mem[2] (3) = 4

              #5 en = 1;
              #5 en = 0;
              packed_bus[2] = 8'hCD;
              #5 $finish;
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
    // sum == 4
    expect(sampleAtTime(res.trace!, 10).values['tb_arrays_ctrl.sum']).toBe('00000100');
    // packed_bus[2] was 0xAB when en=1, latched into latch_q, and held even after packed_bus[2] changed to 0xCD!
    expect(sampleAtTime(res.trace!, 5).values['tb_arrays_ctrl.latch_q']).toBe('10101011');
    expect(sampleAtTime(res.trace!, 15).values['tb_arrays_ctrl.lane2']).toBe('11001101');
    expect(sampleAtTime(res.trace!, 15).values['tb_arrays_ctrl.latch_q']).toBe('10101011');
  });

  it('supports $signed/$unsigned, $bits, $urandom, and $readmemh/$readmemb from project files', () => {
    const files: HdlSourceFile[] = [
      {
        id: 'rom_hex',
        name: 'rom.hex',
        content: `// Sample hex ROM
AA
55
@04
F0
`,
      },
      {
        id: 'tb',
        name: 'tb_sys.sv',
        content: `
          module tb_sys;
            logic [7:0] rom [8];
            logic [7:0] r0, r1, r4;
            logic [7:0] u_neg = 8'hFE; // -2 if signed, 254 if unsigned
            logic       is_neg;
            logic [7:0] w_bits;
            logic [31:0] rnd1, rnd2;

            assign is_neg = ($signed(u_neg) < 0);
            assign w_bits = $bits(rom[0]);

            initial begin
              $readmemh("rom.hex", rom);
              #5;
              r0 = rom[0];
              r1 = rom[1];
              r4 = rom[4];
              rnd1 = $urandom(12345);
              rnd2 = $urandom;
              #5 $finish;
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
    const snap = sampleAtTime(res.trace!, 10);
    expect(snap.values['tb_sys.is_neg']).toBe('1');
    expect(snap.values['tb_sys.w_bits']).toBe('00001000'); // 8
    expect(snap.values['tb_sys.r0']).toBe('10101010'); // 0xAA
    expect(snap.values['tb_sys.r1']).toBe('01010101'); // 0x55
    expect(snap.values['tb_sys.r4']).toBe('11110000'); // 0xF0
    expect(snap.values['tb_sys.rnd1']).not.toBe(snap.values['tb_sys.rnd2']);
  });

  it('parses and simulates real-world atan_cordic.v (functions atan_lut/sat16, wire=expr, 16-stage pipeline)', () => {
    const cordicPath = resolve(
      __dirname,
      '../../SchaltFlow-Logic/docs/test_hdl/fm_ip/atan_cordic.v',
    );
    const cordicSrc = readFileSync(cordicPath, 'utf-8');
    const tbSrc = `
      module tb_cordic;
        logic        clk = 0;
        logic        rst = 0;
        logic        s_valid = 0;
        logic        s_ready;
        logic [31:0] s_data = 32'd0;
        logic        m_valid;
        logic        m_ready = 1;
        logic [15:0] m_data;

        atan_cordic u_cordic (
          .clk(clk),
          .rst(rst),
          .s_axis_tvalid(s_valid),
          .s_axis_tready(s_ready),
          .s_axis_tdata(s_data),
          .m_axis_tvalid(m_valid),
          .m_axis_tready(m_ready),
          .m_axis_tdata(m_data)
        );

        always #5 clk = ~clk;

        initial begin
          #12 rst = 1;
          // Feed (x = 10000, y = 10000) -> atan2 = pi/4 -> ~8192
          @(negedge clk);
          s_data  = {16'sd10000, 16'sd10000};
          s_valid = 1;
          repeat (22) @(posedge clk);
          $finish;
        end
      endmodule
    `;

    const res = runSimulation(
      [
        { id: 'cordic', name: 'atan_cordic.v', content: cordicSrc },
        { id: 'tb', name: 'tb_cordic.sv', content: tbSrc },
      ],
      { topModule: 'tb_cordic', maxTime: 500 },
    );
    expect(
      res.diagnostics.filter((d) => d.severity === 'error'),
      JSON.stringify(res.diagnostics),
    ).toHaveLength(0);
    expect(res.ok).toBe(true);
    const snap = sampleAtTime(res.trace!, res.trace!.endTime);
    expect(snap.values['tb_cordic.m_valid']).toBe('1');
    const angle = vecToInt({ width: 16, bits: snap.values['tb_cordic.m_data'], signed: true });
    expect(angle).not.toBeNull();
    // pi/4 scaled to +-32768 is 8192 (within small CORDIC quantization tolerance)
    expect(Math.abs(angle! - 8192)).toBeLessThan(64);
  });
});
