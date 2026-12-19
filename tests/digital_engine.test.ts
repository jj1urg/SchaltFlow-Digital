import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  concatVec,
  formatVec,
  isTruthy,
  parseSvLiteral,
  sliceVec,
  vecBinaryOp,
  vecCaseMatch,
  vecFromInt,
  vecToInt,
  vecUnaryOp,
} from '../src/core/logic4';
import { parseHdlProject } from '../src/core/parser';
import { elaborateDesign } from '../src/core/elaborator';
import { exportVcd, runSimulation, sampleAtTime } from '../src/core/simulator';
import { DIGITAL_SAMPLES } from '../src/core/samples';
import { createSimEngineClient } from '../src/core/simClient';
import { stepInertiaVelocity } from '../src/canvas/viewport';
import type { HdlSourceFile } from '../src/core/types';

describe('SchaltFlow Digital — 4-state logic vector engine (logic4)', () => {
  it('parses SystemVerilog literals and formats across radices', () => {
    const a = parseSvLiteral("8'hA5");
    expect(a.width).toBe(8);
    expect(a.bits).toBe('10100101');
    expect(formatVec(a, 'hex')).toBe('A5');
    expect(formatVec(a, 'dec')).toBe('165');
    expect(formatVec(a, 'signed')).toBe('-91');

    const xz = parseSvLiteral("4'b10xZ");
    expect(xz.bits).toBe('10XZ');
    expect(vecToInt(xz)).toBeNull();
    expect(isTruthy(xz)).toBe(true);
    expect(formatVec(xz, 'bin')).toBe('10XZ');
  });

  it('performs arithmetic, bitwise, slicing, concat, and casez matching with 4-state semantics', () => {
    const x = vecFromInt(12, 8);
    const y = vecFromInt(5, 8);
    expect(vecToInt(vecBinaryOp('+', x, y))).toBe(17);
    expect(vecToInt(vecBinaryOp('-', x, y))).toBe(7);
    expect(vecToInt(vecBinaryOp('&', x, y))).toBe(4);
    expect(vecToInt(vecBinaryOp('<<', y, vecFromInt(2, 4)))).toBe(20);
    expect(sliceVec(parseSvLiteral("8'b1101_0010"), 7, 4).bits).toBe('1101');
    expect(concatVec([parseSvLiteral("4'hA"), parseSvLiteral("4'h5")]).bits).toBe('10100101');
    expect(vecUnaryOp('~', parseSvLiteral("4'b10XZ")).bits).toBe('01XX');

    // X propagation in arithmetic, masking in bitwise AND with 0
    const unk = parseSvLiteral("4'b01X0");
    expect(vecBinaryOp('+', unk, parseSvLiteral("4'd1")).bits).toBe('XXXX');
    expect(vecBinaryOp('&', unk, parseSvLiteral("4'b1001")).bits).toBe('0000');

    // casez wildcard '?' / 'Z'
    expect(vecCaseMatch(parseSvLiteral("4'b1011"), parseSvLiteral("4'b10??"), 'casez')).toBe(true);
    expect(vecCaseMatch(parseSvLiteral("4'b0111"), parseSvLiteral("4'b10??"), 'casez')).toBe(false);
  });
});

describe('SchaltFlow Digital — Parser, Elaborator & 3-View Extraction', () => {
  const sampleFiles: HdlSourceFile[] = [
    {
      id: 'pkg',
      name: 'fsm_pkg.sv',
      content: `
        package fsm_pkg;
          typedef enum logic [1:0] {
            ST_IDLE = 2'd0,
            ST_RUN  = 2'd1,
            ST_DONE = 2'd2
          } state_t;
        endpackage
      `,
    },
    {
      id: 'dut',
      name: 'mini_fsm.sv',
      content: `
        module mini_fsm import fsm_pkg::*; (
          input  logic clk,
          input  logic rst_n,
          input  logic start,
          output logic busy,
          output state_t state_o
        );
          state_t state, next_state;

          assign busy = (state == ST_RUN);
          assign state_o = state;

          always_ff @(posedge clk or negedge rst_n) begin
            if (!rst_n)
              state <= ST_IDLE;
            else
              state <= next_state;
          end

          always_comb begin
            next_state = state;
            case (state)
              ST_IDLE: if (start) next_state = ST_RUN;
              ST_RUN:  next_state = ST_DONE;
              ST_DONE: next_state = ST_IDLE;
              default: next_state = ST_IDLE;
            endcase
          end
        endmodule
      `,
    },
    {
      id: 'tb',
      name: 'tb_mini_fsm.sv',
      content: `
        module tb_mini_fsm;
          import fsm_pkg::*;
          logic clk = 0;
          logic rst_n = 0;
          logic start = 0;
          logic busy;
          state_t state_o;

          mini_fsm u_dut (
            .clk(clk),
            .rst_n(rst_n),
            .start(start),
            .busy(busy),
            .state_o(state_o)
          );

          always #5 clk = ~clk;

          initial begin
            #12 rst_n = 1;
            #10 start = 1;
            #10 start = 0;
            #40;
            $display("DONE time=%0t state=%s", $time, state_o);
            $finish;
          end
        endmodule
      `,
    },
  ];

  it('elaborates multi-file hierarchy, process/register dataflow, and FSM transitions', () => {
    const parsed = parseHdlProject(sampleFiles);
    expect(parsed.diagnostics.filter((d) => d.severity === 'error')).toHaveLength(0);

    const elab = elaborateDesign(parsed);
    expect(elab.topModule).toBe('tb_mini_fsm');

    // Hierarchy: root tb_mini_fsm -> child u_dut (mini_fsm)
    expect(elab.instances.map((i) => i.path)).toContain('tb_mini_fsm');
    expect(elab.instances.map((i) => i.path)).toContain('tb_mini_fsm.u_dut');

    // Process & Register graph includes always_ff, always_comb, assign, initial
    const procKinds = new Set(elab.processes.map((p) => p.kind));
    expect(procKinds.has('always_ff')).toBe(true);
    expect(procKinds.has('always_comb')).toBe(true);
    expect(procKinds.has('assign')).toBe(true);
    expect(procKinds.has('initial')).toBe(true);

    // FSM extraction detects state_t states and transitions
    expect(elab.fsms.length).toBeGreaterThanOrEqual(1);
    const fsm = elab.fsms[0];
    expect(fsm.states.map((s) => s.label)).toEqual(
      expect.arrayContaining(['ST_IDLE', 'ST_RUN', 'ST_DONE']),
    );
    expect(fsm.transitions.some((tr) => tr.from === 'ST_IDLE' && tr.to === 'ST_RUN')).toBe(true);
    expect(fsm.transitions.some((tr) => tr.from === 'ST_RUN' && tr.to === 'ST_DONE')).toBe(true);
    expect(fsm.transitions.some((tr) => tr.from === 'ST_DONE' && tr.to === 'ST_IDLE')).toBe(true);
  });

  it('simulates stratified discrete events, supports time-travel sampling, $display, and VCD export', () => {
    const res = runSimulation(sampleFiles, { maxTime: 500 });
    expect(res.ok).toBe(true);
    expect(res.trace).not.toBeNull();
    const trace = res.trace!;

    // $finish stops at t = 12 + 10 + 10 + 40 = 72
    expect(trace.endTime).toBe(72);

    // $display captured
    expect(trace.console.some((c) => c.text.includes('DONE time=72'))).toBe(true);

    // Time-travel sampling checks:
    // At t=0: rst_n=0 -> state=ST_IDLE (00), busy=0
    const s0 = sampleAtTime(trace, 0);
    expect(s0.values['tb_mini_fsm.u_dut.state']).toBe('00');
    expect(s0.values['tb_mini_fsm.busy']).toBe('0');

    // Start goes high at t=22; next posedge clk is t=25 -> state becomes ST_RUN (01), busy=1
    const s25 = sampleAtTime(trace, 25);
    expect(s25.values['tb_mini_fsm.u_dut.state']).toBe('01');
    expect(s25.values['tb_mini_fsm.busy']).toBe('1');

    // Next posedge clk is t=35 -> state becomes ST_DONE (10), busy=0
    const s35 = sampleAtTime(trace, 35);
    expect(s35.values['tb_mini_fsm.u_dut.state']).toBe('10');
    expect(s35.values['tb_mini_fsm.busy']).toBe('0');

    // FSM transition history recorded
    const fsmId = res.elaborated!.fsms[0].id;
    const transitions = trace.fsmTransitions[fsmId] ?? [];
    expect(transitions.some((tr) => tr.from === 'ST_IDLE' && tr.to === 'ST_RUN')).toBe(true);
    expect(transitions.some((tr) => tr.from === 'ST_RUN' && tr.to === 'ST_DONE')).toBe(true);

    // VCD export contains valid header and timestamps
    const vcd = exportVcd(trace);
    expect(vcd).toContain('$timescale');
    expect(vcd).toContain('$scope module tb_mini_fsm');
    expect(vcd).toContain('$enddefinitions $end');
    expect(vcd).toContain('#25');
  });

  it('guards against infinite zero-delay loops cleanly without hanging', () => {
    const loopFile: HdlSourceFile[] = [
      {
        id: 'loop',
        name: 'tb_loop.sv',
        content: `
          module tb_loop;
            logic a = 0;
            always_comb a = ~a;
          endmodule
        `,
      },
    ];
    const res = runSimulation(loopFile, { maxTime: 100, maxEvents: 500, maxDeltaPerTime: 50 });
    expect(res.trace).not.toBeNull();
    expect(res.diagnostics.some((d) => d.severity === 'warning')).toBe(true);
  });

  it('simulates all built-in multi-file sample projects cleanly', () => {
    expect(DIGITAL_SAMPLES.length).toBeGreaterThanOrEqual(3);
    for (const sample of DIGITAL_SAMPLES) {
      const res = runSimulation(sample.files, { topModule: sample.topModule, maxTime: 2000 });
      expect(res.ok, `Sample "${sample.name}" failed: ${JSON.stringify(res.diagnostics)}`).toBe(
        true,
      );
      expect(res.trace).not.toBeNull();
      expect(res.trace!.endTime).toBeGreaterThan(0);
      expect(res.trace!.timestamps.length).toBeGreaterThan(2);
    }
  });

  it('supports typedef struct packed, `define/`include, and smooth viewport inertia physics', () => {
    const structFiles: HdlSourceFile[] = [
      {
        id: 'defs',
        name: 'defs.svh',
        content: "`define MAGIC_VAL 4'hA\n",
      },
      {
        id: 'top',
        name: 'tb_struct.sv',
        content: `
          \`include "defs.svh"
          module tb_struct;
            typedef struct packed {
              logic       valid;
              logic [3:0] data;
            } pkt_t;

            pkt_t pkt;
            logic [3:0] out_d;
            assign out_d = pkt.data;

            initial begin
              pkt.valid = 1'b1;
              pkt.data  = \`MAGIC_VAL;
              #10;
              $finish;
            end
          endmodule
        `,
      },
    ];

    const res = runSimulation(structFiles, { maxTime: 50 });
    expect(res.ok).toBe(true);
    const snap = sampleAtTime(res.trace!, 10);
    expect(snap.values['tb_struct.pkt']).toBe('11010');
    expect(snap.values['tb_struct.out_d']).toBe('1010');

    const step = stepInertiaVelocity(1.2, -0.4, 16);
    expect(step.active).toBe(true);
    expect(step.dx).toBeGreaterThan(0);
    expect(step.dy).toBeLessThan(0);
  });

  it('settles in-flight Worker requests cleanly when SimEngineClient is disposed (StrictMode safe)', async () => {
    const origWorker = globalThis.Worker;
    class HangingMockWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: ErrorEvent) => void) | null = null;
      terminated = false;
      postMessage() {
        // intentionally never responds before dispose()
      }
      terminate() {
        this.terminated = true;
      }
    }
    (globalThis as unknown as { Worker: unknown }).Worker = HangingMockWorker;
    try {
      const client = createSimEngineClient();
      const promise = client.run(DIGITAL_SAMPLES[0].files, { maxTime: 100 });
      client.dispose();
      const result = await Promise.race([
        promise,
        new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 100)),
      ]);
      expect(result).not.toBe('timeout');
      if (result !== 'timeout') {
        expect(result.aborted).toBe(true);
      }
    } finally {
      (globalThis as unknown as { Worker: unknown }).Worker = origWorker;
    }
  });

  it('parses and simulates real-world cic_decimator.sv + tb_cic_decimator.sv (2D arrays, $clog2, assert/$fatal, real/$cos/$rtoi/**)', () => {
    const fmDir = resolve(__dirname, '../../SchaltFlow-Logic/docs/test_hdl/fm_hdl');
    const cicSrc = readFileSync(resolve(fmDir, 'cic_decimator.sv'), 'utf-8');
    const tbSrc = readFileSync(resolve(fmDir, 'tb_cic_decimator.sv'), 'utf-8');

    const files: HdlSourceFile[] = [
      { id: 'cic', name: 'cic_decimator.sv', content: cicSrc },
      { id: 'tb_cic', name: 'tb_cic_decimator.sv', content: tbSrc },
    ];

    // Check zero parse/elaboration errors and clean simulation with real sine wave input
    const res = runSimulation(files, {
      topModule: 'tb_cic_decimator',
      maxTime: 2500,
      maxEvents: 120000,
    });
    expect(
      res.diagnostics.filter((d) => d.severity === 'error'),
      `Diagnostics: ${JSON.stringify(res.diagnostics)}`,
    ).toHaveLength(0);
    expect(res.ok).toBe(true);
    expect(res.trace).not.toBeNull();
    expect(res.elaborated?.signalMap['tb_cic_decimator.dut.integ_reg']?.width).toBe(44);

    // After reset release (t > 60ns), in_data is driven by $rtoi((2**15 - 1) * $cos(...)) -> non-zero!
    const snap = sampleAtTime(res.trace!, 100);
    expect(snap.values['tb_cic_decimator.in_data_valid']).toBe('1');
    expect(snap.values['tb_cic_decimator.in_data']).not.toBe('0000000000000000');
    expect(snap.values['tb_cic_decimator.in_data']).not.toContain('X');
  });

  it('parses and simulates real-world fir_coeff_pkg.sv + fir_tdm.sv (parameter arrays, assignment patterns, signed MAC)', () => {
    const fmDir = resolve(__dirname, '../../SchaltFlow-Logic/docs/test_hdl/fm_hdl');
    const pkgSrc = readFileSync(resolve(fmDir, 'fir_coeff_pkg.sv'), 'utf-8');
    const firSrc = readFileSync(resolve(fmDir, 'fir_tdm.sv'), 'utf-8');
    const tbSrc = `
      module tb_fir_tdm;
        logic clk = 0;
        logic rst_n = 0;
        logic s_valid = 0;
        logic s_ready;
        logic signed [24:0] s_data = 25'sd0;
        logic m_valid;
        logic signed [15:0] m_data;

        fir_tdm u_fir (
          .clk(clk),
          .rst_n(rst_n),
          .s_valid(s_valid),
          .s_ready(s_ready),
          .s_data(s_data),
          .m_valid(m_valid),
          .m_data(m_data)
        );

        always #5 clk = ~clk;

        initial begin
          #12 rst_n = 1;
          @(posedge clk);
          s_data = 25'sd16777215;
          s_valid = 1;
          @(posedge clk);
          s_valid = 0;
          repeat (68) @(posedge clk);
          $finish;
        end
      endmodule
    `;

    const res = runSimulation(
      [
        { id: 'pkg', name: 'fir_coeff_pkg.sv', content: pkgSrc },
        { id: 'fir', name: 'fir_tdm.sv', content: firSrc },
        { id: 'tb', name: 'tb_fir_tdm.sv', content: tbSrc },
      ],
      { topModule: 'tb_fir_tdm', maxTime: 1000, maxEvents: 100000 },
    );
    expect(
      res.diagnostics.filter((d) => d.severity === 'error'),
      `Diagnostics: ${JSON.stringify(res.diagnostics)}`,
    ).toHaveLength(0);
    expect(res.ok).toBe(true);
    expect(res.trace).not.toBeNull();
    // Should assert m_valid at least once after 61 taps of TDM MAC
    const mValidChanges = res.trace!.changes['tb_fir_tdm.m_valid'] ?? [];
    expect(mValidChanges.some((c) => c.v === '1')).toBe(true);
  });
});
