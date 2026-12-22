import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildDigitalModuleTree } from '../src/core/moduleTree';
import { formatSimTime } from '../src/core/simConfig';
import { runSimulation } from '../src/core/simulator';
import type { HdlSourceFile } from '../src/core/types';
import { computeVirtualWindow, isHugeFileForVirtualViewer } from '../src/core/virtualText';

describe('SchaltFlow Digital — Batch A: fm_mono_core, pkg::PARAM, FTW, $signed, timescale, file I/O, .mem tree', () => {
  it('resolves package-qualified parameters (pkg::PARAM) without import statement', () => {
    const files: HdlSourceFile[] = [
      {
        id: 'pkg',
        name: 'my_lut_pkg.sv',
        content: `
package my_lut_pkg;
  localparam int DATA_WIDTH = 14;
  localparam int ADDR_WIDTH = 10;
endpackage
`,
      },
      {
        id: 'top',
        name: 'top.sv',
        content: `
module top;
  localparam int MIX_W = 14 + my_lut_pkg::DATA_WIDTH;
  logic signed [my_lut_pkg::DATA_WIDTH-1:0] cos_out;
  logic [MIX_W-1:0] prod;
  initial begin
    cos_out = -14'sd100;
    prod = my_lut_pkg::ADDR_WIDTH;
    #5;
    $display("w=%0d prod=%0d cos=%0d", MIX_W, prod, $signed(cos_out));
    $finish;
  end
endmodule
`,
      },
    ];

    const res = runSimulation(files, { topModule: 'top', maxTime: 100 });
    expect(res.ok, JSON.stringify(res.diagnostics)).toBe(true);
    expect(res.elaborated?.signalMap['top.cos_out']?.width).toBe(14);
    expect(res.elaborated?.signalMap['top.prod']?.width).toBe(28);
    expect(res.trace?.console.some((c) => c.text.includes('w=28 prod=10 cos=-100'))).toBe(true);
  });

  it('evaluates underscore numeric literals, 64-bit size casts, and FTW constant expression', () => {
    const files: HdlSourceFile[] = [
      {
        id: 'ftw',
        name: 'ftw_tb.sv',
        content: `
module ftw_tb #(
  parameter int unsigned CLK_FREQ = 100_000_000,
  parameter int unsigned LOCAL_FREQ = 13_700_000,
  parameter int NCO_ACC_WIDTH = 32
);
  localparam logic [NCO_ACC_WIDTH-1:0] FTW = NCO_ACC_WIDTH'(((64'(LOCAL_FREQ) << NCO_ACC_WIDTH) + (64'(CLK_FREQ) / 2)) / 64'(CLK_FREQ));
  logic [31:0] ftw_obs;
  initial begin
    ftw_obs = FTW;
    #1;
    $display("FTW=%0d", ftw_obs);
    $finish;
  end
endmodule
`,
      },
    ];

    const res = runSimulation(files, { topModule: 'ftw_tb', maxTime: 50 });
    expect(res.ok, JSON.stringify(res.diagnostics)).toBe(true);
    expect(res.trace?.console.some((c) => c.text === 'FTW=588410520')).toBe(true);
  });

  it('formats $signed(...) negative values accurately in $display / $fdisplay and supports $signed in constant expressions', () => {
    const files: HdlSourceFile[] = [
      {
        id: 'sgn',
        name: 'sgn_tb.sv',
        content: `
module sgn_tb;
  localparam int NEG_C = $signed(8'hFE);
  logic [7:0] raw_u;
  logic signed [7:0] raw_s;
  initial begin
    raw_u = 8'hFB; // -5 if signed, 251 if unsigned
    raw_s = -8'sd12;
    #1;
    $display("u=%0d s=%0d raw_s=%0d neg_c=%0d", raw_u, $signed(raw_u), raw_s, NEG_C);
    $finish;
  end
endmodule
`,
      },
    ];

    const res = runSimulation(files, { topModule: 'sgn_tb', maxTime: 50 });
    expect(res.ok, JSON.stringify(res.diagnostics)).toBe(true);
    expect(res.trace?.console.some((c) => c.text === 'u=251 s=-5 raw_s=-12 neg_c=-2')).toBe(true);
  });

  it('honors `timescale directives for #delay scaling, $time reporting, and trace.timescale', () => {
    const files: HdlSourceFile[] = [
      {
        id: 'ts',
        name: 'ts_tb.sv',
        content: `
\`timescale 10ns / 1ns
module ts_tb;
  logic clk;
  initial begin
    clk = 0;
    #5 clk = 1;
    #5 clk = 0;
    $display("local_t=%0t", $time);
    $finish;
  end
endmodule
`,
      },
    ];

    const res = runSimulation(files, { topModule: 'ts_tb', maxTime: 500 });
    expect(res.ok, JSON.stringify(res.diagnostics)).toBe(true);
    expect(res.trace?.timescale).toBe('10ns/1ns');
    // #5 + #5 in 10ns unit = 100 ns total simulation time!
    expect(res.trace?.endTime).toBe(100);
    // $time inside 10ns timeunit reports 10
    expect(res.trace?.console.some((c) => c.text === 'local_t=10')).toBe(true);
    // Sub-ns formatting sanity
    expect(formatSimTime(0.5)).toBe('500 ps');
  });

  it('supports virtual file I/O ($fopen, $fdisplay, $fwrite, $fclose, $dumpfile) and emits trace.outputFiles', () => {
    const files: HdlSourceFile[] = [
      {
        id: 'io',
        name: 'file_io_tb.sv',
        content: `
\`timescale 1ns/1ps
module file_io_tb;
  int fd;
  logic signed [7:0] sample;
  initial begin
    $dumpfile("wave_out.vcd");
    $dumpvars(0, file_io_tb);
    fd = $fopen("fm_output.txt", "w");
    if (fd == 0) $fatal(1, "failed to open");
    sample = -8'sd42;
    #5;
    $fdisplay(fd, "%0d", $signed(sample));
    sample = 8'sd17;
    #5;
    $fwrite(fd, "val=%0d\\n", $signed(sample));
    $fclose(fd);
    $finish;
  end
endmodule
`,
      },
    ];

    const res = runSimulation(files, { topModule: 'file_io_tb', maxTime: 100 });
    expect(res.ok, JSON.stringify(res.diagnostics)).toBe(true);
    const outFiles = res.trace?.outputFiles ?? [];
    const txt = outFiles.find((f) => f.name === 'fm_output.txt');
    expect(txt).toBeDefined();
    expect(txt?.kind).toBe('text');
    expect(txt?.content).toBe('-42\nval=17\n');

    const vcd = outFiles.find((f) => f.name === 'wave_out.vcd');
    expect(vcd).toBeDefined();
    expect(vcd?.kind).toBe('vcd');
    expect(vcd?.content).toContain('$enddefinitions $end');
  });

  it('includes .mem / .hex data files in buildDigitalModuleTree dataFiles section', () => {
    const files: HdlSourceFile[] = [
      { id: 'tb', name: 'tb.sv', content: 'module tb; endmodule' },
      { id: 'mem', name: 'fm_input.mem', content: '0001\n0002\n0003\n' },
      { id: 'hex', name: 'rom_init.hex', content: 'AA\nBB\n' },
    ];
    const tree = buildDigitalModuleTree(files, 'tb');
    expect(tree.dataFiles).toHaveLength(2);
    expect(tree.dataFiles.map((d) => d.fileName)).toEqual(['fm_input.mem', 'rom_init.hex']);
  });

  it('computes windowed slices for 50,000-line .mem files in O(1) without mounting full DOM', () => {
    const huge = Array.from({ length: 50_000 }, (_, i) => i.toString(16).padStart(4, '0')).join(
      '\n',
    );
    expect(isHugeFileForVirtualViewer('fm_input.mem', huge)).toBe(true);
    expect(isHugeFileForVirtualViewer('small.sv', 'module a; endmodule')).toBe(false);

    const win = computeVirtualWindow(50_000, 100_000, 400, 20, 20);
    expect(win.startLine).toBe(4980);
    expect(win.endLine).toBe(5040);
    expect(win.endLine - win.startLine).toBe(60);
    expect(win.totalHeightPx).toBe(1_000_000);
  });

  it('parses, elaborates, and simulates the real fm_mono_core + tb_fm_mono_core + fm_input.mem cleanly', () => {
    const fmDir = path.resolve(__dirname, '../../SchaltFlow-Logic/docs/test_hdl/fm_hdl');
    const fileNames = [
      'nco_lut_pkg.sv',
      'fir_coeff_pkg.sv',
      'nco.sv',
      'cic_decimator.sv',
      'fir_tdm.sv',
      'atan_cordic.v',
      'fm_mono_core.sv',
      'tb_fm_mono_core.sv',
      'fm_input.mem',
    ];
    if (!fileNames.every((f) => fs.existsSync(path.join(fmDir, f)))) {
      return;
    }

    const files: HdlSourceFile[] = fileNames.map((name, idx) => ({
      id: `f_${idx}`,
      name,
      content: fs.readFileSync(path.join(fmDir, name), 'utf8'),
    }));

    // Run a short window (1500 ns = 150 clock cycles) to verify full elaboration, $readmemh, $fopen, and NCO/CIC/FIR clocking
    const res = runSimulation(files, { topModule: 'tb_fm_mono_core', maxTime: 1500 });
    expect(res.ok, JSON.stringify(res.diagnostics)).toBe(true);
    expect(res.elaborated?.instanceConsts['tb_fm_mono_core.dut']?.FTW).toBeDefined();
    // FTW == 588410520
    const ftwBits = res.elaborated?.instanceConsts['tb_fm_mono_core.dut']?.FTW?.bits ?? '';
    expect(Number.parseInt(ftwBits, 2)).toBe(588410520);
    // MIXER_MULT_WIDTH == 28 (14 + nco_lut_pkg::DATA_WIDTH)
    expect(res.elaborated?.signalMap['tb_fm_mono_core.dut.i_mult']?.width).toBe(28);
    // Should NOT trigger $fatal on $fopen("fm_output.txt", "w")
    expect(res.trace?.console.some((c) => c.text.includes('$fatal'))).toBe(false);
    // Virtual output file fm_output.txt should be registered
    expect(res.trace?.outputFiles?.some((f) => f.name === 'fm_output.txt')).toBe(true);
  });
});
