import { describe, expect, it } from 'vitest';
import { formatRustDiagnostic } from '../src/core/diagnostics';
import { parseHdlProject } from '../src/core/parser';
import { runSimulation } from '../src/core/simulator';
import type { HdlSourceFile } from '../src/core/types';

describe('SchaltFlow Digital — Exact Line Spans, Rust-Style Diagnostics & Strict Validation', () => {
  it('points missing semicolon to the exact line (not shifted up after `timescale or pushed to next line)', () => {
    const files: HdlSourceFile[] = [
      {
        id: 'f1',
        name: 'top.sv',
        content: [
          '// Header comment 1', // line 1
          '// Header comment 2', // line 2
          '`timescale 1ns/1ps', // line 3
          '', // line 4
          'module top(', // line 5
          '  input logic a,', // line 6
          '  output logic y', // line 7
          ');', // line 8
          '  assign y = a', // line 9 (missing semicolon HERE!)
          '', // line 10
          'endmodule', // line 11
        ].join('\n'),
      },
    ];

    const parsed = parseHdlProject(files);
    const errs = parsed.diagnostics.filter((d) => d.severity === 'error');
    expect(errs.length).toBeGreaterThanOrEqual(1);
    expect(errs[0].file).toBe('top.sv');
    expect(errs[0].line).toBe(9);
    expect(errs[0].column).toBeGreaterThanOrEqual(14);
    expect(errs[0].help).toContain(';');

    const formatted = formatRustDiagnostic(errs[0], files);
    expect(formatted.lineText).toBe('  assign y = a');
    expect(formatted.location).toMatch(/^top\.sv:9:\d+$/);
    expect(formatted.caretPadding).toBeGreaterThanOrEqual(13);
  });

  it('rejects stray top-level typo tokens like `moduel` with a helpful suggestion', () => {
    const files: HdlSourceFile[] = [
      {
        id: 'f1',
        name: 'bad_top.sv',
        content: `moduel broken;
  logic a;
endmodule
`,
      },
    ];
    const res = runSimulation(files, { topModule: 'broken', maxTime: 100 });
    const errs = res.diagnostics.filter((d) => d.severity === 'error');
    expect(errs.length).toBeGreaterThanOrEqual(1);
    expect(errs.some((e) => e.line === 1 && e.help?.includes('module'))).toBe(true);
  });

  it('rejects missing `endmodule`, unclosed `begin`, unclosed comments/strings, and malformed statements', () => {
    const missingEndMod = parseHdlProject([
      { id: '1', name: 'a.sv', content: 'module a;\n  logic x;\n' },
    ]);
    expect(
      missingEndMod.diagnostics.some(
        (d) => d.severity === 'error' && d.message.includes('endmodule'),
      ),
    ).toBe(true);

    const unclosedComment = parseHdlProject([
      { id: '2', name: 'b.sv', content: 'module b;\n  /* never closed\nendmodule\n' },
    ]);
    expect(unclosedComment.diagnostics.some((d) => d.severity === 'error' && d.line === 2)).toBe(
      true,
    );

    const unclosedStr = parseHdlProject([
      {
        id: '3',
        name: 'c.sv',
        content: 'module c;\n  initial $display("unterminated);\nendmodule\n',
      },
    ]);
    expect(unclosedStr.diagnostics.some((d) => d.severity === 'error' && d.line === 2)).toBe(true);

    const badStmt = parseHdlProject([
      {
        id: '4',
        name: 'd.sv',
        content: 'module d;\n  logic a, b;\n  initial begin\n    a b;\n  end\nendmodule\n',
      },
    ]);
    expect(badStmt.diagnostics.some((d) => d.severity === 'error' && d.line === 4)).toBe(true);
  });

  it('rejects undeclared identifiers with typo suggestions, unknown types, duplicate decls, input writes, and unknown ports', () => {
    const files: HdlSourceFile[] = [
      {
        id: 'sub',
        name: 'sub.sv',
        content: `module sub(
  input logic clk,
  output logic q
);
  assign q = clk;
endmodule
`,
      },
      {
        id: 'top',
        name: 'top.sv',
        content: `module top(
  input logic clk_in,
  output logic out_y
);
  logic data_val;
  logic data_val;
  bogus_type mystery_sig;

  assign clk_in = 1'b0;
  assign out_y = data_vall;

  sub u_sub (
    .clk(clk_in),
    .bad_port(out_y)
  );
endmodule
`,
      },
    ];

    const res = runSimulation(files, { topModule: 'top', maxTime: 100 });
    expect(res.ok).toBe(false);
    const errs = res.diagnostics.filter((d) => d.severity === 'error');
    // Duplicate declaration of `data_val`
    expect(errs.some((e) => e.message.includes('data_val') && e.message.includes('重複'))).toBe(
      true,
    );
    // Unknown type `bogus_type`
    expect(errs.some((e) => e.message.includes('bogus_type'))).toBe(true);
    // Writing to `input` port `clk_in`
    expect(errs.some((e) => e.message.includes('clk_in') && e.message.includes('input'))).toBe(
      true,
    );
    // Undeclared identifier `data_vall` with typo suggestion `data_val`
    expect(errs.some((e) => e.message.includes('data_vall') && e.help?.includes('data_val'))).toBe(
      true,
    );
    // Unknown named port `.bad_port` on `sub` with help listing `clk` / `q`
    expect(errs.some((e) => e.message.includes('bad_port') && e.help?.includes('q'))).toBe(true);
  });
});
