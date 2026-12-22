import { describe, expect, it } from 'vitest';
import {
  copyCurrentLine,
  cutCurrentLine,
  deleteSelectedLines,
  duplicateSelectedLines,
  indentSelection,
  insertAutoIndentedNewline,
  moveSelectedLines,
  toggleLineComment,
} from '../src/core/hdlEditor';

describe('SchaltFlow Digital — VS Code-compatible HDL editor helpers', () => {
  it('toggles single-line and multi-line comments with Ctrl/Cmd+/', () => {
    const src = '  a = 1;\n  b = 2;\n  c = 3;';
    const commented = toggleLineComment(src, 2, 16);
    expect(commented.value).toBe('  // a = 1;\n  // b = 2;\n  c = 3;');

    const uncommented = toggleLineComment(
      commented.value,
      commented.selectionStart,
      commented.selectionEnd,
    );
    expect(uncommented.value).toBe(src);
  });

  it('moves lines up/down (Alt+Up/Down) and duplicates lines (Shift+Alt+Up/Down)', () => {
    const src = 'line0\nline1\nline2';
    const movedUp = moveSelectedLines(src, 7, 7, -1);
    expect(movedUp.value).toBe('line1\nline0\nline2');

    const movedDown = moveSelectedLines(
      movedUp.value,
      movedUp.selectionStart,
      movedUp.selectionEnd,
      1,
    );
    expect(movedDown.value).toBe(src);

    const dupDown = duplicateSelectedLines(src, 6, 11, 1);
    expect(dupDown.value).toBe('line0\nline1\nline1\nline2');
  });

  it('deletes, cuts, and copies lines cleanly (Ctrl+Shift+K / Ctrl+X / Ctrl+C)', () => {
    const src = 'a\nb\nc';
    expect(copyCurrentLine(src, 2, 2)).toBe('b\n');
    expect(copyCurrentLine(src, 2, 3)).toBeNull();

    const cut = cutCurrentLine(src, 2, 2);
    expect(cut?.value).toBe('a\nc');
    expect(cut?.clipboardText).toBe('b\n');

    const del = deleteSelectedLines(src, 0, 3);
    expect(del.value).toBe('c');
  });

  it('indents/outdents selections (Tab / Shift+Tab) and auto-indents on Enter', () => {
    const src = '  begin\n  end';
    const indented = indentSelection(src, 0, src.length, false);
    expect(indented.value).toBe('    begin\n    end');
    const outdented = indentSelection(indented.value, 0, indented.value.length, true);
    expect(outdented.value).toBe(src);

    const afterBegin = insertAutoIndentedNewline('  always_ff @(posedge clk) begin', 32, 32);
    expect(afterBegin.value).toBe('  always_ff @(posedge clk) begin\n    ');

    const afterNormal = insertAutoIndentedNewline('    count <= count + 1;', 23, 23);
    expect(afterNormal.value).toBe('    count <= count + 1;\n    ');
  });
});
