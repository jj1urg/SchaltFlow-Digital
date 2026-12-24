import { parseTimescaleUnitNs } from './simConfig';
import type {
  AssignAst,
  DeclAst,
  Diagnostic,
  EnumMemberAst,
  ExprAst,
  FuncArgAst,
  FunctionAst,
  GenerateBodyItem,
  GenerateItemAst,
  HdlSourceFile,
  InsideItemAst,
  InstAst,
  InterfaceAst,
  LValueAst,
  ModportAst,
  ModuleAst,
  PackageAst,
  ParamAst,
  ParamOverrideAst,
  ParsedDesign,
  PortAst,
  PortConnAst,
  ProcessAst,
  RangeAst,
  SensitivityItem,
  StmtAst,
  StructFieldAst,
  TaskAst,
  TypedefAst,
} from './types';

interface Token {
  type: 'id' | 'sys' | 'num' | 'real' | 'str' | 'op' | 'eof';
  value: string;
  line: number;
  file: string;
  timescale?: string;
  timeUnitNs?: number;
}

const PRIMITIVE_TYPES = new Set([
  'logic',
  'reg',
  'wire',
  'bit',
  'int',
  'integer',
  'real',
  'realtime',
  'event',
]);
const DIR_KEYWORDS = new Set(['input', 'output', 'inout']);

interface MacroDef {
  params?: string[];
  body: string;
}

function splitMacroArgs(raw: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let inStr = false;
  let start = 0;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"' && raw[i - 1] !== '\\') {
      inStr = !inStr;
      continue;
    }
    if (inStr) continue;
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      args.push(raw.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = raw.slice(start).trim();
  if (tail.length > 0 || args.length > 0) args.push(tail);
  return args;
}

function expandMacrosInLine(line: string, defines: Map<string, MacroDef>): string {
  let cur = line;
  for (let pass = 0; pass < 8; pass++) {
    let changed = false;
    let out = '';
    let i = 0;
    while (i < cur.length) {
      if (cur[i] === '"') {
        out += cur[i++];
        while (i < cur.length && cur[i] !== '"') {
          if (cur[i] === '\\' && i + 1 < cur.length) {
            out += cur[i] + cur[i + 1];
            i += 2;
          } else {
            out += cur[i++];
          }
        }
        if (i < cur.length) out += cur[i++];
        continue;
      }
      if (cur[i] === '`') {
        const m = cur.slice(i + 1).match(/^([A-Za-z_]\w*)/);
        if (m) {
          const name = m[1];
          const def = defines.get(name);
          if (def) {
            const afterName = i + 1 + name.length;
            if (def.params) {
              let p = afterName;
              while (p < cur.length && /\s/.test(cur[p])) p++;
              if (cur[p] === '(') {
                let depth = 1;
                let q = p + 1;
                let inStr = false;
                while (q < cur.length && depth > 0) {
                  const c = cur[q];
                  if (c === '"' && cur[q - 1] !== '\\') inStr = !inStr;
                  else if (!inStr) {
                    if (c === '(') depth++;
                    else if (c === ')') depth--;
                  }
                  q++;
                }
                if (depth === 0) {
                  const argVals = splitMacroArgs(cur.slice(p + 1, q - 1));
                  let body = def.body;
                  def.params.forEach((paramName, idx) => {
                    const replacement = argVals[idx] ?? '';
                    body = body.replace(new RegExp(`\\b${paramName}\\b`, 'g'), replacement);
                  });
                  out += body;
                  i = q;
                  changed = true;
                  continue;
                }
              }
            } else {
              out += def.body;
              i = afterName;
              changed = true;
              continue;
            }
          }
        }
      }
      out += cur[i++];
    }
    cur = out;
    if (!changed) break;
  }
  return cur;
}

function stripCommentsPreserveLines(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === '"') {
      out += ch;
      i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === '\\' && i + 1 < src.length) {
          out += src[i] + src[i + 1];
          i += 2;
        } else {
          out += src[i];
          i++;
        }
      }
      if (i < src.length) {
        out += '"';
        i++;
      }
    } else if (ch === '/' && next === '/') {
      i += 2;
      while (i < src.length && src[i] !== '\n') i++;
    } else if (ch === '/' && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

function parseTimescaleDirective(line: string): { timescale: string; timeUnitNs: number } | null {
  const m = line.match(
    /^`timescale\s+(\d+(?:\.\d+)?\s*(?:fs|ps|ns|us|ms|s))\s*\/\s*(\d+(?:\.\d+)?\s*(?:fs|ps|ns|us|ms|s))/i,
  );
  if (!m) return null;
  const unitStr = m[1].replace(/\s+/g, '');
  const precStr = m[2].replace(/\s+/g, '');
  const unitNs = parseTimescaleUnitNs(unitStr);
  if (unitNs === null) return null;
  return { timescale: `${unitStr}/${precStr}`, timeUnitNs: unitNs };
}

function preprocessSingleFile(
  file: HdlSourceFile,
  fileByName: Map<string, HdlSourceFile>,
  defines: Map<string, MacroDef>,
  diagnostics: Diagnostic[],
  includeStack: Set<string>,
  activeTimescale: { timescale?: string; timeUnitNs?: number },
): { text: string; file: string; timescale?: string; timeUnitNs?: number }[] {
  if (includeStack.has(file.name)) {
    diagnostics.push({
      severity: 'error',
      file: file.name,
      message: `循環 \`include が検出されました: ${file.name}`,
    });
    return [];
  }
  includeStack.add(file.name);
  const cleaned = stripCommentsPreserveLines(file.content);
  const lines = cleaned.split(/\r?\n/);
  const chunks: { text: string; file: string; timescale?: string; timeUnitNs?: number }[] = [];
  let buf: string[] = [];
  let chunkTimescale = activeTimescale.timescale;
  let chunkTimeUnitNs = activeTimescale.timeUnitNs;
  const condStack: { active: boolean; matched: boolean; parentActive: boolean }[] = [];

  const isActive = () => condStack.length === 0 || condStack[condStack.length - 1].active;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    let rawLine = lines[lineIdx];
    let continuationBlanks = 0;
    while (rawLine.trimEnd().endsWith('\\') && lineIdx + 1 < lines.length) {
      rawLine = `${rawLine.trimEnd().slice(0, -1)} ${lines[++lineIdx]}`;
      continuationBlanks++;
    }
    const trimmed = rawLine.trim();

    if (trimmed.startsWith('`ifdef ')) {
      const parentActive = isActive();
      const name = trimmed.slice(7).trim().split(/\s+/)[0];
      const cond = defines.has(name);
      condStack.push({ active: parentActive && cond, matched: cond, parentActive });
      buf.push('');
      for (let k = 0; k < continuationBlanks; k++) buf.push('');
      continue;
    }
    if (trimmed.startsWith('`ifndef ')) {
      const parentActive = isActive();
      const name = trimmed.slice(8).trim().split(/\s+/)[0];
      const cond = !defines.has(name);
      condStack.push({ active: parentActive && cond, matched: cond, parentActive });
      buf.push('');
      for (let k = 0; k < continuationBlanks; k++) buf.push('');
      continue;
    }
    if (trimmed.startsWith('`elsif ')) {
      if (condStack.length > 0) {
        const top = condStack[condStack.length - 1];
        const name = trimmed.slice(7).trim().split(/\s+/)[0];
        const cond = !top.matched && defines.has(name);
        top.active = top.parentActive && cond;
        if (cond) top.matched = true;
      }
      buf.push('');
      for (let k = 0; k < continuationBlanks; k++) buf.push('');
      continue;
    }
    if (trimmed === '`else') {
      if (condStack.length > 0) {
        const top = condStack[condStack.length - 1];
        top.active = top.parentActive && !top.matched;
        top.matched = true;
      }
      buf.push('');
      for (let k = 0; k < continuationBlanks; k++) buf.push('');
      continue;
    }
    if (trimmed === '`endif') {
      condStack.pop();
      buf.push('');
      for (let k = 0; k < continuationBlanks; k++) buf.push('');
      continue;
    }

    if (!isActive()) {
      buf.push('');
      for (let k = 0; k < continuationBlanks; k++) buf.push('');
      continue;
    }

    if (trimmed.startsWith('`timescale')) {
      const parsedTs = parseTimescaleDirective(trimmed);
      if (parsedTs) {
        if (buf.length > 0) {
          chunks.push({
            text: buf.join('\n'),
            file: file.name,
            timescale: chunkTimescale,
            timeUnitNs: chunkTimeUnitNs,
          });
          buf = [];
        }
        activeTimescale.timescale = parsedTs.timescale;
        activeTimescale.timeUnitNs = parsedTs.timeUnitNs;
        chunkTimescale = parsedTs.timescale;
        chunkTimeUnitNs = parsedTs.timeUnitNs;
      }
      buf.push('');
      for (let k = 0; k < continuationBlanks; k++) buf.push('');
      continue;
    }

    if (trimmed.startsWith('`default_nettype')) {
      buf.push('');
      for (let k = 0; k < continuationBlanks; k++) buf.push('');
      continue;
    }

    // Function-like macro: `define NAME(a, b) body (no space between NAME and '(')
    const fnDefMatch = trimmed.match(/^`define\s+([A-Za-z_]\w*)\(([^)]*)\)(.*)$/);
    if (fnDefMatch) {
      const params = fnDefMatch[2]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      defines.set(fnDefMatch[1], { params, body: (fnDefMatch[3] ?? '').trim() });
      buf.push('');
      for (let k = 0; k < continuationBlanks; k++) buf.push('');
      continue;
    }

    const defMatch = trimmed.match(/^`define\s+([A-Za-z_]\w*)(?:\s+(.*))?$/);
    if (defMatch) {
      defines.set(defMatch[1], { body: (defMatch[2] ?? '1').trim() });
      buf.push('');
      for (let k = 0; k < continuationBlanks; k++) buf.push('');
      continue;
    }

    const undefMatch = trimmed.match(/^`undef\s+([A-Za-z_]\w*)$/);
    if (undefMatch) {
      defines.delete(undefMatch[1]);
      buf.push('');
      for (let k = 0; k < continuationBlanks; k++) buf.push('');
      continue;
    }

    const incMatch = trimmed.match(/^`include\s+"([^"]+)"/);
    if (incMatch) {
      if (buf.length > 0) {
        chunks.push({
          text: buf.join('\n'),
          file: file.name,
          timescale: chunkTimescale,
          timeUnitNs: chunkTimeUnitNs,
        });
        buf = [];
      }
      const incName = incMatch[1];
      const incFile = fileByName.get(incName);
      if (!incFile) {
        diagnostics.push({
          severity: 'warning',
          file: file.name,
          line: lineIdx + 1,
          message: `\`include "${incName}" がプロジェクト内に見つかりません。`,
        });
      } else {
        chunks.push(
          ...preprocessSingleFile(
            incFile,
            fileByName,
            defines,
            diagnostics,
            includeStack,
            activeTimescale,
          ),
        );
        chunkTimescale = activeTimescale.timescale;
        chunkTimeUnitNs = activeTimescale.timeUnitNs;
      }
      continue;
    }

    buf.push(expandMacrosInLine(rawLine, defines));
    for (let k = 0; k < continuationBlanks; k++) buf.push('');
  }

  if (buf.length > 0) {
    chunks.push({
      text: buf.join('\n'),
      file: file.name,
      timescale: chunkTimescale,
      timeUnitNs: chunkTimeUnitNs,
    });
  }
  includeStack.delete(file.name);
  return chunks;
}

const THREE_CHAR_OPS = new Set(['===', '!==', '<<<', '>>>']);
const TWO_CHAR_OPS = new Set([
  '==',
  '!=',
  '<=',
  '>=',
  '<<',
  '>>',
  '&&',
  '||',
  '+:',
  '-:',
  '::',
  '+=',
  '-=',
  '++',
  '--',
  '**',
  "'{",
  '~&',
  '~|',
  '~^',
  '^~',
  '->',
]);

function tokenize(
  chunks: { text: string; file: string; timescale?: string; timeUnitNs?: number }[],
): Token[] {
  const tokens: Token[] = [];

  for (const chunk of chunks) {
    const s = chunk.text;
    const startIdx = tokens.length;
    let i = 0;
    let line = 1;
    while (i < s.length) {
      const ch = s[i];
      if (ch === '\n') {
        line++;
        i++;
        continue;
      }
      if (/\s/.test(ch)) {
        i++;
        continue;
      }
      // String literal
      if (ch === '"') {
        let val = '';
        i++;
        while (i < s.length && s[i] !== '"') {
          if (s[i] === '\\' && i + 1 < s.length) {
            const esc = s[i + 1];
            if (esc === 'n') val += '\n';
            else if (esc === 't') val += '\t';
            else val += esc;
            i += 2;
          } else {
            if (s[i] === '\n') line++;
            val += s[i];
            i++;
          }
        }
        if (i < s.length && s[i] === '"') i++;
        tokens.push({ type: 'str', value: val, line, file: chunk.file });
        continue;
      }

      // Sized or unsized numeric literal or floating-point real literal
      if (
        /\d/.test(ch) ||
        (ch === "'" && i + 1 < s.length && /[01xzXZ?sSbBoOdDhH]/.test(s[i + 1]))
      ) {
        const rest = s.slice(i);
        const realMatch = rest.match(/^\d[\d_]*\.\d[\d_]*(?:[eE][+-]?\d+)?|^\d[\d_]*[eE][+-]?\d+/);
        if (realMatch) {
          tokens.push({
            type: 'real',
            value: realMatch[0].replaceAll('_', ''),
            line,
            file: chunk.file,
          });
          i += realMatch[0].length;
          continue;
        }
        const litMatch =
          rest.match(/^\d*'[sS]?[bBoOdDhH][0-9a-fA-FxXzZ?_]+/) ||
          rest.match(/^'[01xzXZ?]/) ||
          rest.match(/^\d[\d_]*/);
        if (litMatch) {
          tokens.push({ type: 'num', value: litMatch[0], line, file: chunk.file });
          i += litMatch[0].length;
          continue;
        }
      }

      // System identifier ($display, $time, $finish, ...)
      if (ch === '$') {
        const m = s.slice(i).match(/^\$[A-Za-z_]\w*/);
        if (m) {
          tokens.push({ type: 'sys', value: m[0], line, file: chunk.file });
          i += m[0].length;
          continue;
        }
      }

      // Identifier / keyword
      if (/[A-Za-z_]/.test(ch)) {
        const m = s.slice(i).match(/^[A-Za-z_]\w*/);
        if (m) {
          tokens.push({ type: 'id', value: m[0], line, file: chunk.file });
          i += m[0].length;
          continue;
        }
      }

      // Operators
      const three = s.slice(i, i + 3);
      if (THREE_CHAR_OPS.has(three)) {
        tokens.push({ type: 'op', value: three, line, file: chunk.file });
        i += 3;
        continue;
      }
      const two = s.slice(i, i + 2);
      if (TWO_CHAR_OPS.has(two)) {
        tokens.push({ type: 'op', value: two, line, file: chunk.file });
        i += 2;
        continue;
      }
      tokens.push({ type: 'op', value: ch, line, file: chunk.file });
      i++;
    }
    if (chunk.timescale || chunk.timeUnitNs !== undefined) {
      for (let ti = startIdx; ti < tokens.length; ti++) {
        tokens[ti].timescale = chunk.timescale;
        tokens[ti].timeUnitNs = chunk.timeUnitNs;
      }
    }
  }

  tokens.push({ type: 'eof', value: '', line: 0, file: '' });
  return tokens;
}

class SvParser {
  private tokens: Token[];
  private pos = 0;
  private diagnostics: Diagnostic[];
  private knownTypedefs = new Set<string>();
  private knownInterfaces = new Set<string>();
  private nextProcUid = 1;

  constructor(tokens: Token[], diagnostics: Diagnostic[]) {
    this.tokens = tokens;
    this.diagnostics = diagnostics;
  }

  private peek(offset = 0): Token {
    const idx = Math.min(this.pos + offset, this.tokens.length - 1);
    return this.tokens[idx];
  }

  private next(): Token {
    const tok = this.peek();
    if (this.pos < this.tokens.length - 1) this.pos++;
    return tok;
  }

  private match(val: string): boolean {
    if (this.peek().value === val && this.peek().type !== 'eof') {
      this.next();
      return true;
    }
    return false;
  }

  private expect(val: string, context?: string): boolean {
    if (this.match(val)) return true;
    const tok = this.peek();
    this.diagnostics.push({
      severity: 'error',
      file: tok.file,
      line: tok.line,
      message: `${context ? `${context}: ` : ''}'${val}' が必要ですが '${tok.value || 'EOF'}' が見つかりました。`,
    });
    return false;
  }

  parseDesign(): ParsedDesign {
    const packages: Record<string, PackageAst> = {};
    const interfaces: Record<string, InterfaceAst> = {};
    const globalTypedefs: Record<string, TypedefAst> = {};
    const modules: Record<string, ModuleAst> = {};
    const moduleOrder: string[] = [];

    while (this.peek().type !== 'eof') {
      const tok = this.peek();
      if (tok.value === 'package') {
        const pkg = this.parsePackage();
        if (pkg) packages[pkg.name] = pkg;
      } else if (tok.value === 'interface') {
        const iface = this.parseInterface();
        if (iface) {
          interfaces[iface.name] = iface;
          this.knownInterfaces.add(iface.name);
        }
      } else if (tok.value === 'typedef') {
        const td = this.parseTypedef();
        if (td) {
          globalTypedefs[td.name] = td;
          this.knownTypedefs.add(td.name);
        }
      } else if (tok.value === 'module') {
        const mod = this.parseModule();
        if (mod) {
          modules[mod.name] = mod;
          if (!moduleOrder.includes(mod.name)) moduleOrder.push(mod.name);
        }
      } else if (tok.value === 'import') {
        this.skipUntil(';');
      } else {
        this.next();
      }
    }

    return {
      packages,
      interfaces,
      globalTypedefs,
      modules,
      moduleOrder,
      diagnostics: this.diagnostics,
    };
  }

  private parseInterface(): InterfaceAst | null {
    this.expect('interface');
    const name = this.next().value;
    const params: ParamAst[] = [];
    const ports: PortAst[] = [];
    const decls: DeclAst[] = [];
    const assigns: AssignAst[] = [];
    const modports: Record<string, ModportAst> = {};

    if (this.match('#')) {
      this.expect('(', 'interface parameters');
      while (this.peek().type !== 'eof' && this.peek().value !== ')') {
        params.push(...this.parseParamDecls(false, false));
        this.match(',');
      }
      this.expect(')', 'interface parameters');
    }

    if (this.match('(')) {
      let lastDir: 'input' | 'output' | 'inout' = 'input';
      let lastTypeName: string | undefined;
      let lastSigned = false;
      let lastPackedRanges: RangeAst[] | undefined;

      while (this.peek().type !== 'eof' && this.peek().value !== ')') {
        if (DIR_KEYWORDS.has(this.peek().value)) {
          lastDir = this.next().value as 'input' | 'output' | 'inout';
          lastTypeName = undefined;
          lastSigned = false;
          lastPackedRanges = undefined;
        }
        if (PRIMITIVE_TYPES.has(this.peek().value)) {
          const k = this.next().value;
          lastTypeName = undefined;
          if (k === 'int' || k === 'integer') lastSigned = true;
        } else if (this.knownTypedefs.has(this.peek().value)) {
          lastTypeName = this.next().value;
        }
        if (this.match('signed')) lastSigned = true;
        if (this.match('unsigned')) lastSigned = false;
        if (this.peek().value === '[') {
          const ranges: RangeAst[] = [];
          while (this.peek().value === '[') ranges.push(this.parseRange());
          lastPackedRanges = ranges;
        }
        const portName = this.next().value;
        ports.push({
          name: portName,
          direction: lastDir,
          typeName: lastTypeName,
          signed: lastSigned,
          range: lastPackedRanges?.[0],
          packedRanges: lastPackedRanges,
        });
        if (!this.match(',')) break;
      }
      this.expect(')', 'interface ports');
    }
    this.expect(';', 'interface header');

    while (this.peek().type !== 'eof' && this.peek().value !== 'endinterface') {
      const tok = this.peek();
      if (tok.value === 'parameter' || tok.value === 'localparam') {
        params.push(...this.parseParamDecls(tok.value === 'localparam', true));
      } else if (tok.value === 'modport') {
        this.next();
        const mpName = this.next().value;
        const members: { name: string; direction: 'input' | 'output' | 'inout' }[] = [];
        this.expect('(', 'modport');
        let curDir: 'input' | 'output' | 'inout' = 'input';
        while (this.peek().type !== 'eof' && this.peek().value !== ')') {
          if (DIR_KEYWORDS.has(this.peek().value)) {
            curDir = this.next().value as 'input' | 'output' | 'inout';
          }
          const mName = this.next().value;
          if (mName && mName !== ',' && mName !== ')') {
            members.push({ name: mName, direction: curDir });
          }
          if (!this.match(',')) break;
        }
        this.expect(')', 'modport');
        this.expect(';', 'modport');
        modports[mpName] = { name: mpName, members };
      } else if (tok.value === 'assign') {
        const line = tok.line;
        this.next();
        const lhs = this.parseLValue();
        this.expect('=', 'assign');
        const rhs = this.parseExpr();
        this.expect(';', 'assign');
        assigns.push({ id: `assign_${this.nextProcUid++}`, lhs, rhs, line });
      } else if (PRIMITIVE_TYPES.has(tok.value) || this.knownTypedefs.has(tok.value)) {
        decls.push(...this.parseVarDecls());
      } else {
        this.next();
      }
    }
    this.match('endinterface');
    if (this.match(':')) this.next();
    return { name, params, ports, decls, assigns, modports };
  }

  private skipUntil(stopVal: string) {
    while (this.peek().type !== 'eof' && this.peek().value !== stopVal) {
      this.next();
    }
    this.match(stopVal);
  }

  private parsePackage(): PackageAst | null {
    this.expect('package');
    const nameTok = this.next();
    this.expect(';', 'package');
    const typedefs: TypedefAst[] = [];
    const params: ParamAst[] = [];
    const functions: FunctionAst[] = [];

    while (this.peek().type !== 'eof' && this.peek().value !== 'endpackage') {
      if (this.peek().value === 'typedef') {
        const td = this.parseTypedef();
        if (td) {
          typedefs.push(td);
          this.knownTypedefs.add(td.name);
        }
      } else if (this.peek().value === 'parameter' || this.peek().value === 'localparam') {
        params.push(...this.parseParamDecls(this.peek().value === 'localparam', true));
      } else if (this.peek().value === 'function') {
        const fn = this.parseFunction();
        if (fn) functions.push(fn);
      } else {
        this.next();
      }
    }
    this.match('endpackage');
    if (this.match(':')) this.next();
    return { name: nameTok.value, typedefs, params, functions };
  }

  private parseTypedef(): TypedefAst | null {
    this.expect('typedef');
    if (this.match('enum')) {
      let baseWidth = 32;
      let signed = false;
      if (PRIMITIVE_TYPES.has(this.peek().value)) {
        const kind = this.next().value;
        if (kind === 'logic' || kind === 'reg' || kind === 'bit') baseWidth = 1;
        if (this.match('signed')) signed = true;
        if (this.match('unsigned')) signed = false;
        if (this.peek().value === '[') {
          const r = this.parseRange();
          const hi = this.evalConstLiteral(r.msb);
          const lo = this.evalConstLiteral(r.lsb);
          if (hi !== null && lo !== null) baseWidth = Math.abs(hi - lo) + 1;
        }
      }
      this.expect('{', 'typedef enum');
      const members: EnumMemberAst[] = [];
      while (this.peek().type !== 'eof' && this.peek().value !== '}') {
        const mName = this.next().value;
        let val: ExprAst | undefined;
        if (this.match('=')) {
          val = this.parseExpr();
        }
        members.push({ name: mName, value: val });
        if (!this.match(',')) break;
      }
      this.expect('}', 'typedef enum');
      const typeName = this.next().value;
      this.expect(';', 'typedef enum');
      return { kind: 'enum', name: typeName, baseWidth, signed, members };
    }

    if (this.match('struct')) {
      const packed = this.match('packed');
      this.expect('{', 'typedef struct');
      const fields: StructFieldAst[] = [];
      while (this.peek().type !== 'eof' && this.peek().value !== '}') {
        let width = 1;
        let signed = false;
        let fieldTypeName: string | undefined;
        if (PRIMITIVE_TYPES.has(this.peek().value)) {
          const k = this.next().value;
          if (k === 'int' || k === 'integer') {
            width = 32;
            signed = true;
          }
        } else if (this.knownTypedefs.has(this.peek().value)) {
          fieldTypeName = this.next().value;
        }
        if (this.match('signed')) signed = true;
        if (this.match('unsigned')) signed = false;
        if (this.peek().value === '[') {
          const r = this.parseRange();
          const hi = this.evalConstLiteral(r.msb);
          const lo = this.evalConstLiteral(r.lsb);
          if (hi !== null && lo !== null) width = Math.abs(hi - lo) + 1;
        }
        while (this.peek().type !== 'eof' && this.peek().value !== ';') {
          const fname = this.next().value;
          fields.push({ name: fname, width, signed, typeName: fieldTypeName });
          if (!this.match(',')) break;
        }
        this.expect(';', 'struct field');
      }
      this.expect('}', 'typedef struct');
      const typeName = this.next().value;
      this.expect(';', 'typedef struct');
      return { kind: 'struct', name: typeName, packed, fields };
    }

    this.skipUntil(';');
    return null;
  }

  private evalConstLiteral(expr: ExprAst): number | null {
    if (expr.kind === 'lit') {
      const n = Number.parseInt(expr.raw.replaceAll('_', ''), 10);
      return Number.isNaN(n) ? null : n;
    }
    if (expr.kind === 'unary' && expr.op === '-') {
      const v = this.evalConstLiteral(expr.arg);
      return v === null ? null : -v;
    }
    if (expr.kind === 'binary') {
      const l = this.evalConstLiteral(expr.left);
      const r = this.evalConstLiteral(expr.right);
      if (l === null || r === null) return null;
      if (expr.op === '+') return l + r;
      if (expr.op === '-') return l - r;
      if (expr.op === '*') return l * r;
      if (expr.op === '/') return r === 0 ? null : Math.trunc(l / r);
    }
    return null;
  }

  private parseRange(): RangeAst {
    this.expect('[', 'range');
    const first = this.parseExpr();
    if (this.match(':')) {
      const lsb = this.parseExpr();
      this.expect(']', 'range');
      return { msb: first, lsb };
    }
    // Shorthand array dimension `[N]` => `[N-1:0]`
    this.expect(']', 'range');
    return {
      msb: { kind: 'binary', op: '-', left: first, right: { kind: 'lit', raw: '1' } },
      lsb: { kind: 'lit', raw: '0' },
    };
  }

  private parseParamDecls(isLocal: boolean, expectSemi: boolean): ParamAst[] {
    if (this.peek().value === 'parameter' || this.peek().value === 'localparam') {
      this.next();
    }
    let signed = false;
    let range: RangeAst | undefined;
    // Optional type & range
    if (PRIMITIVE_TYPES.has(this.peek().value) || this.knownTypedefs.has(this.peek().value)) {
      const k = this.next().value;
      if (k === 'int' || k === 'integer') signed = true;
    }
    if (this.match('signed')) signed = true;
    else if (this.match('unsigned')) signed = false;
    if (this.peek().value === '[') range = this.parseRange();

    const out: ParamAst[] = [];
    while (this.peek().type !== 'eof') {
      const name = this.next().value;
      const arrayRanges: RangeAst[] = [];
      while (this.peek().value === '[') {
        arrayRanges.push(this.parseRange());
      }
      let defaultExpr: ExprAst | undefined;
      if (this.match('=')) {
        defaultExpr = this.parseExpr();
      }
      out.push({
        name,
        isLocal,
        signed,
        range,
        arrayRanges: arrayRanges.length > 0 ? arrayRanges : undefined,
        defaultExpr,
      });
      if (expectSemi) {
        if (this.match(',')) continue;
        this.expect(';', 'parameter');
        break;
      } else {
        if (this.peek().value === ',') {
          // Stop if next token starts another `parameter`
          if (this.peek(1).value === 'parameter' || this.peek(1).value === 'localparam') {
            this.next();
            break;
          }
          this.next();
          continue;
        }
        break;
      }
    }
    return out;
  }

  private parseModule(): ModuleAst | null {
    const modStartTok = this.peek();
    this.expect('module');
    const name = this.next().value;
    let timeUnitNs: number | undefined = modStartTok.timeUnitNs;
    let timescale: string | undefined = modStartTok.timescale;
    let timeUnitStr: string | undefined;
    let timePrecStr: string | undefined;
    const imports: string[] = [];
    const params: ParamAst[] = [];
    const ports: PortAst[] = [];
    const typedefs: TypedefAst[] = [];
    const decls: DeclAst[] = [];
    const assigns: AssignAst[] = [];
    const processes: ProcessAst[] = [];
    const instances: InstAst[] = [];
    const functions: FunctionAst[] = [];
    const tasks: TaskAst[] = [];
    const generates: GenerateItemAst[] = [];

    // Header imports: `module foo import pkg::*; #(...) (...)`
    while (this.peek().value === 'import') {
      imports.push(...this.parseImportStmt());
    }

    // Parameter port list `#(...)`
    if (this.match('#')) {
      this.expect('(', 'module parameters');
      while (this.peek().type !== 'eof' && this.peek().value !== ')') {
        params.push(...this.parseParamDecls(false, false));
        this.match(',');
      }
      this.expect(')', 'module parameters');
    }

    // Port list `(...)`
    if (this.match('(')) {
      let lastDir: 'input' | 'output' | 'inout' = 'input';
      let lastTypeName: string | undefined;
      let lastSigned = false;
      let lastPackedRanges: RangeAst[] | undefined;

      while (this.peek().type !== 'eof' && this.peek().value !== ')') {
        let dir: 'input' | 'output' | 'inout' | null = null;
        if (DIR_KEYWORDS.has(this.peek().value)) {
          dir = this.next().value as 'input' | 'output' | 'inout';
          lastDir = dir;
          lastTypeName = undefined;
          lastSigned = false;
          lastPackedRanges = undefined;
        }

        // Interface port: `axis_if.master m_axis` or `axis_if bus`
        if (
          dir === null &&
          this.peek().type === 'id' &&
          !PRIMITIVE_TYPES.has(this.peek().value) &&
          (this.peek(1).value === '.' ||
            (this.knownInterfaces.has(this.peek().value) && this.peek(1).type === 'id'))
        ) {
          const ifaceName = this.next().value;
          let modportName: string | undefined;
          if (this.match('.')) {
            modportName = this.next().value;
          }
          const portName = this.next().value;
          ports.push({
            name: portName,
            direction: 'inout',
            interfaceName: ifaceName,
            modportName,
            signed: false,
          });
          if (!this.match(',')) break;
          continue;
        }

        if (PRIMITIVE_TYPES.has(this.peek().value)) {
          const k = this.next().value;
          lastTypeName = undefined;
          if (k === 'int' || k === 'integer') lastSigned = true;
        } else if (
          this.knownTypedefs.has(this.peek().value) ||
          (dir !== null && this.peek(1).type === 'id' && this.peek(1).value !== ')')
        ) {
          lastTypeName = this.next().value;
        }

        if (this.match('signed')) lastSigned = true;
        if (this.match('unsigned')) lastSigned = false;

        if (this.peek().value === '[') {
          const ranges: RangeAst[] = [];
          while (this.peek().value === '[') ranges.push(this.parseRange());
          lastPackedRanges = ranges;
        }

        const portName = this.next().value;
        // Skip optional default or unpacked dim
        if (this.peek().value === '=') {
          this.next();
          this.parseExpr();
        }
        ports.push({
          name: portName,
          direction: lastDir,
          typeName: lastTypeName,
          signed: lastSigned,
          range: lastPackedRanges?.[0],
          packedRanges: lastPackedRanges,
        });
        if (!this.match(',')) break;
      }
      this.expect(')', 'module ports');
    }
    this.expect(';', 'module header');

    const portByName = new Map(ports.map((p) => [p.name, p]));

    while (this.peek().type !== 'eof' && this.peek().value !== 'endmodule') {
      const tok = this.peek();

      if (tok.value === 'import') {
        imports.push(...this.parseImportStmt());
      } else if (tok.value === 'timeunit' || tok.value === 'timeprecision') {
        const kw = this.next().value;
        let rawUnit = '';
        while (this.peek().type !== 'eof' && this.peek().value !== ';') {
          rawUnit += this.next().value;
        }
        this.match(';');
        if (kw === 'timeunit') {
          const parts = rawUnit.split('/');
          const uNs = parseTimescaleUnitNs(parts[0]);
          if (uNs !== null) {
            timeUnitNs = uNs;
            timeUnitStr = parts[0].trim();
            if (parts[1]) timePrecStr = parts[1].trim();
          }
        } else if (kw === 'timeprecision' && rawUnit.trim()) {
          timePrecStr = rawUnit.trim();
        }
      } else if (tok.value === 'typedef') {
        const td = this.parseTypedef();
        if (td) {
          typedefs.push(td);
          this.knownTypedefs.add(td.name);
        }
      } else if (tok.value === 'parameter' || tok.value === 'localparam') {
        params.push(...this.parseParamDecls(tok.value === 'localparam', true));
      } else if (DIR_KEYWORDS.has(tok.value)) {
        // Non-ANSI port declaration inside module body
        const dir = this.next().value as 'input' | 'output' | 'inout';
        let typeName: string | undefined;
        let signed = false;
        let range: RangeAst | undefined;
        if (PRIMITIVE_TYPES.has(this.peek().value)) this.next();
        else if (this.knownTypedefs.has(this.peek().value)) typeName = this.next().value;
        if (this.match('signed')) signed = true;
        if (this.peek().value === '[') range = this.parseRange();
        while (this.peek().type !== 'eof' && this.peek().value !== ';') {
          const pName = this.next().value;
          const existing = portByName.get(pName);
          if (existing) {
            existing.direction = dir;
            existing.typeName = typeName;
            existing.signed = signed;
            existing.range = range;
          } else {
            const p: PortAst = { name: pName, direction: dir, typeName, signed, range };
            ports.push(p);
            portByName.set(pName, p);
          }
          if (!this.match(',')) break;
        }
        this.expect(';', 'port decl');
      } else if (tok.value === 'assign') {
        const line = tok.line;
        this.next();
        const lhs = this.parseLValue();
        this.expect('=', 'assign');
        const rhs = this.parseExpr();
        this.expect(';', 'assign');
        assigns.push({ id: `assign_${this.nextProcUid++}`, lhs, rhs, line });
      } else if (tok.value === 'genvar') {
        this.skipUntil(';');
      } else if (tok.value === 'generate') {
        this.next();
        while (this.peek().type !== 'eof' && this.peek().value !== 'endgenerate') {
          const item = this.parseGenerateItem();
          if (item) generates.push(item);
          else this.next();
        }
        this.match('endgenerate');
      } else if (tok.value === 'for' || tok.value === 'if') {
        const item = this.parseGenerateItem();
        if (item) generates.push(item);
      } else if (tok.value === 'function') {
        const fn = this.parseFunction();
        if (fn) functions.push(fn);
      } else if (tok.value === 'task') {
        const tk = this.parseTask();
        if (tk) tasks.push(tk);
      } else if (
        tok.value === 'always_ff' ||
        tok.value === 'always_comb' ||
        tok.value === 'always_latch' ||
        tok.value === 'always' ||
        tok.value === 'initial' ||
        tok.value === 'final'
      ) {
        processes.push(this.parseProcess());
      } else if (PRIMITIVE_TYPES.has(tok.value) || this.knownTypedefs.has(tok.value)) {
        decls.push(...this.parseVarDecls());
      } else if (tok.type === 'id' && this.looksLikeInstantiation()) {
        const inst = this.parseInstantiation();
        if (inst) instances.push(inst);
      } else if (tok.type === 'id' && this.peek(1).type === 'id') {
        // Fallback: unknown typedef used as variable decl (e.g. from forward package)
        decls.push(...this.parseVarDecls());
      } else {
        this.next();
      }
    }

    this.match('endmodule');
    if (this.match(':')) this.next();

    if (timeUnitStr) {
      timescale = timePrecStr ? `${timeUnitStr}/${timePrecStr}` : timeUnitStr;
    }

    return {
      name,
      imports,
      params,
      ports,
      typedefs,
      decls,
      assigns,
      processes,
      instances,
      functions,
      tasks,
      generates,
      timeUnitNs,
      timescale,
    };
  }

  private parseGenerateItem(): GenerateItemAst | null {
    const tok = this.peek();
    if (tok.value === 'for') {
      this.next();
      this.expect('(', 'generate for');
      this.match('genvar');
      const varName = this.next().value;
      this.expect('=', 'generate for init');
      const initExpr = this.parseExpr();
      this.expect(';', 'generate for init');
      const condExpr = this.parseExpr();
      this.expect(';', 'generate for cond');
      // Step: `i = i + 1` or `i++` or `i += 1`
      const stepVar = this.next().value;
      let stepExpr: ExprAst;
      if (this.match('++')) {
        stepExpr = {
          kind: 'binary',
          op: '+',
          left: { kind: 'id', name: stepVar },
          right: { kind: 'lit', raw: '1' },
        };
      } else if (this.match('--')) {
        stepExpr = {
          kind: 'binary',
          op: '-',
          left: { kind: 'id', name: stepVar },
          right: { kind: 'lit', raw: '1' },
        };
      } else if (this.match('+=')) {
        stepExpr = {
          kind: 'binary',
          op: '+',
          left: { kind: 'id', name: stepVar },
          right: this.parseExpr(),
        };
      } else if (this.match('-=')) {
        stepExpr = {
          kind: 'binary',
          op: '-',
          left: { kind: 'id', name: stepVar },
          right: this.parseExpr(),
        };
      } else {
        this.expect('=', 'generate for step');
        stepExpr = this.parseExpr();
      }
      this.expect(')', 'generate for');
      const { label, items } = this.parseGenerateBlock();
      return { kind: 'gen_for', varName, initExpr, condExpr, stepExpr, label, items };
    }
    if (tok.value === 'if') {
      this.next();
      this.expect('(', 'generate if');
      const condExpr = this.parseExpr();
      this.expect(')', 'generate if');
      const thenBlock = this.parseGenerateBlock();
      let elseItems: GenerateBodyItem[] | undefined;
      if (this.match('else')) {
        if (this.peek().value === 'if') {
          const nested = this.parseGenerateItem();
          elseItems = nested ? [{ kind: 'gen', gen: nested }] : [];
        } else {
          elseItems = this.parseGenerateBlock().items;
        }
      }
      return { kind: 'gen_if', condExpr, thenItems: thenBlock.items, elseItems };
    }
    return null;
  }

  private parseGenerateBlock(): { label?: string; items: GenerateBodyItem[] } {
    const items: GenerateBodyItem[] = [];
    let label: string | undefined;
    if (this.match('begin')) {
      if (this.match(':')) label = this.next().value;
      while (this.peek().type !== 'eof' && this.peek().value !== 'end') {
        const one = this.parseGenerateBodyItem();
        if (one.length > 0) items.push(...one);
        else this.next();
      }
      this.expect('end', 'generate begin..end');
      if (this.match(':')) this.next();
    } else {
      items.push(...this.parseGenerateBodyItem());
    }
    return { label, items };
  }

  private parseGenerateBodyItem(): GenerateBodyItem[] {
    const tok = this.peek();
    if (tok.value === 'for' || tok.value === 'if') {
      const g = this.parseGenerateItem();
      return g ? [{ kind: 'gen', gen: g }] : [];
    }
    if (tok.value === 'assign') {
      const line = tok.line;
      this.next();
      const lhs = this.parseLValue();
      this.expect('=', 'assign');
      const rhs = this.parseExpr();
      this.expect(';', 'assign');
      return [{ kind: 'assign', assign: { id: `assign_${this.nextProcUid++}`, lhs, rhs, line } }];
    }
    if (
      tok.value === 'always_ff' ||
      tok.value === 'always_comb' ||
      tok.value === 'always_latch' ||
      tok.value === 'always' ||
      tok.value === 'initial'
    ) {
      return [{ kind: 'process', process: this.parseProcess() }];
    }
    if (PRIMITIVE_TYPES.has(tok.value) || this.knownTypedefs.has(tok.value)) {
      return this.parseVarDecls().map((d) => ({ kind: 'decl', decl: d }));
    }
    if (tok.type === 'id' && this.looksLikeInstantiation()) {
      const inst = this.parseInstantiation();
      return inst ? [{ kind: 'inst', inst }] : [];
    }
    return [];
  }

  private primitiveDefaultWidth(keyword: string): number {
    if (keyword === 'int' || keyword === 'integer') return 32;
    if (keyword === 'shortint') return 16;
    if (keyword === 'longint') return 64;
    if (keyword === 'byte') return 8;
    return 1;
  }

  private parseFuncTaskArgList(): FuncArgAst[] {
    const args: FuncArgAst[] = [];
    this.expect('(', 'arg list');
    let lastDir: 'input' | 'output' | 'inout' = 'input';
    while (this.peek().type !== 'eof' && this.peek().value !== ')') {
      if (DIR_KEYWORDS.has(this.peek().value)) {
        lastDir = this.next().value as 'input' | 'output' | 'inout';
      }
      let typeName: string | undefined;
      let signed = false;
      let range: RangeAst | undefined;
      let defaultWidth: number | undefined;
      if (PRIMITIVE_TYPES.has(this.peek().value)) {
        const k = this.next().value;
        if (k === 'int' || k === 'integer' || k === 'shortint' || k === 'longint' || k === 'byte') {
          signed = true;
        }
        defaultWidth = this.primitiveDefaultWidth(k);
      } else if (this.knownTypedefs.has(this.peek().value)) {
        typeName = this.next().value;
      }
      if (this.match('signed')) signed = true;
      else if (this.match('unsigned')) signed = false;
      if (this.peek().value === '[') range = this.parseRange();
      const name = this.next().value;
      args.push({ name, direction: lastDir, typeName, signed, range, defaultWidth });
      if (!this.match(',')) break;
    }
    this.expect(')', 'arg list');
    return args;
  }

  private parseFunction(): FunctionAst | null {
    this.expect('function');
    if (this.peek().value === 'automatic' || this.peek().value === 'static') this.next();

    let returnTypeName: string | undefined;
    let returnSigned = false;
    let returnRange: RangeAst | undefined;

    if (this.match('void')) {
      // void return
    } else if (PRIMITIVE_TYPES.has(this.peek().value)) {
      const k = this.next().value;
      if (k === 'int' || k === 'integer') returnSigned = true;
    } else if (this.knownTypedefs.has(this.peek().value)) {
      returnTypeName = this.next().value;
    }
    if (this.match('signed')) returnSigned = true;
    else if (this.match('unsigned')) returnSigned = false;
    if (this.peek().value === '[') returnRange = this.parseRange();

    const name = this.next().value;
    const args: FuncArgAst[] = [];
    if (this.peek().value === '(') {
      args.push(...this.parseFuncTaskArgList());
    }
    this.expect(';', 'function header');

    const localDecls: DeclAst[] = [];
    const stmts: StmtAst[] = [];
    while (this.peek().type !== 'eof' && this.peek().value !== 'endfunction') {
      const tok = this.peek();
      if (DIR_KEYWORDS.has(tok.value)) {
        const dir = this.next().value as 'input' | 'output' | 'inout';
        let typeName: string | undefined;
        let signed = false;
        let range: RangeAst | undefined;
        if (PRIMITIVE_TYPES.has(this.peek().value)) {
          const k = this.next().value;
          if (k === 'int' || k === 'integer') signed = true;
        } else if (this.knownTypedefs.has(this.peek().value)) {
          typeName = this.next().value;
        }
        if (this.match('signed')) signed = true;
        else if (this.match('unsigned')) signed = false;
        if (this.peek().value === '[') range = this.parseRange();
        while (this.peek().type !== 'eof' && this.peek().value !== ';') {
          const argName = this.next().value;
          args.push({ name: argName, direction: dir, typeName, signed, range });
          if (!this.match(',')) break;
        }
        this.expect(';', 'function arg');
      } else if (PRIMITIVE_TYPES.has(tok.value) || this.knownTypedefs.has(tok.value)) {
        const decls = this.parseVarDecls();
        localDecls.push(...decls);
        for (const d of decls) {
          if (d.initExpr) {
            stmts.push({
              kind: 'assign',
              blocking: true,
              lhs: { kind: 'id', name: d.name },
              rhs: d.initExpr,
            });
          }
        }
      } else {
        stmts.push(this.parseStmt());
      }
    }
    this.match('endfunction');
    if (this.match(':')) this.next();

    const body: StmtAst = stmts.length === 1 ? stmts[0] : { kind: 'block', stmts };
    return { name, returnTypeName, returnSigned, returnRange, args, localDecls, body };
  }

  private parseTask(): TaskAst | null {
    this.expect('task');
    if (this.peek().value === 'automatic' || this.peek().value === 'static') this.next();
    const name = this.next().value;
    const args: FuncArgAst[] = [];
    if (this.peek().value === '(') {
      args.push(...this.parseFuncTaskArgList());
    }
    this.expect(';', 'task header');

    const localDecls: DeclAst[] = [];
    const stmts: StmtAst[] = [];
    while (this.peek().type !== 'eof' && this.peek().value !== 'endtask') {
      const tok = this.peek();
      if (DIR_KEYWORDS.has(tok.value)) {
        const dir = this.next().value as 'input' | 'output' | 'inout';
        let typeName: string | undefined;
        let signed = false;
        let range: RangeAst | undefined;
        let defaultWidth: number | undefined;
        if (PRIMITIVE_TYPES.has(this.peek().value)) {
          const k = this.next().value;
          if (
            k === 'int' ||
            k === 'integer' ||
            k === 'shortint' ||
            k === 'longint' ||
            k === 'byte'
          ) {
            signed = true;
          }
          defaultWidth = this.primitiveDefaultWidth(k);
        } else if (this.knownTypedefs.has(this.peek().value)) {
          typeName = this.next().value;
        }
        if (this.match('signed')) signed = true;
        else if (this.match('unsigned')) signed = false;
        if (this.peek().value === '[') range = this.parseRange();
        while (this.peek().type !== 'eof' && this.peek().value !== ';') {
          const argName = this.next().value;
          args.push({ name: argName, direction: dir, typeName, signed, range, defaultWidth });
          if (!this.match(',')) break;
        }
        this.expect(';', 'task arg');
      } else if (PRIMITIVE_TYPES.has(tok.value) || this.knownTypedefs.has(tok.value)) {
        const decls = this.parseVarDecls();
        localDecls.push(...decls);
        for (const d of decls) {
          if (d.initExpr) {
            stmts.push({
              kind: 'assign',
              blocking: true,
              lhs: { kind: 'id', name: d.name },
              rhs: d.initExpr,
            });
          }
        }
      } else {
        stmts.push(this.parseStmt());
      }
    }
    this.match('endtask');
    if (this.match(':')) this.next();

    const body: StmtAst = stmts.length === 1 ? stmts[0] : { kind: 'block', stmts };
    return { name, args, localDecls, body };
  }

  private parseImportStmt(): string[] {
    this.expect('import');
    const out: string[] = [];
    while (this.peek().type !== 'eof' && this.peek().value !== ';') {
      const pkg = this.next().value;
      if (this.match('::')) {
        this.next(); // '*' or symbol
      }
      out.push(pkg);
      if (!this.match(',')) break;
    }
    this.expect(';', 'import');
    return out;
  }

  private looksLikeInstantiation(): boolean {
    const t0 = this.peek(0);
    const t1 = this.peek(1);
    const t2 = this.peek(2);
    if (t0.type !== 'id') return false;
    if (PRIMITIVE_TYPES.has(t0.value) || this.knownTypedefs.has(t0.value)) return false;
    // `ModName #(...) inst (...);`
    if (t1.value === '#') return true;
    // `ModName inst (...);`
    if (t1.type === 'id' && t2.value === '(') return true;
    return false;
  }

  private parseInstantiation(): InstAst | null {
    const line = this.peek().line;
    const moduleName = this.next().value;
    const paramOverrides: ParamOverrideAst[] = [];
    if (this.match('#')) {
      this.expect('(', 'param overrides');
      while (this.peek().type !== 'eof' && this.peek().value !== ')') {
        if (this.match('.')) {
          const pName = this.next().value;
          this.expect('(', 'named param override');
          const expr = this.parseExpr();
          this.expect(')', 'named param override');
          paramOverrides.push({ paramName: pName, expr });
        } else {
          paramOverrides.push({ expr: this.parseExpr() });
        }
        if (!this.match(',')) break;
      }
      this.expect(')', 'param overrides');
    }

    const instanceName = this.next().value;
    const portConns: PortConnAst[] = [];
    this.expect('(', 'instance ports');
    while (this.peek().type !== 'eof' && this.peek().value !== ')') {
      if (this.match('.')) {
        const pName = this.next().value;
        if (this.match('(')) {
          if (this.peek().value !== ')') {
            const expr = this.parseExpr();
            portConns.push({ portName: pName, expr });
          }
          this.expect(')', 'named port conn');
        } else {
          // Implicit `.port` SystemVerilog shorthand
          portConns.push({ portName: pName, expr: { kind: 'id', name: pName } });
        }
      } else {
        portConns.push({ expr: this.parseExpr() });
      }
      if (!this.match(',')) break;
    }
    this.expect(')', 'instance ports');
    this.expect(';', 'instance');
    return { moduleName, instanceName, paramOverrides, portConns, line };
  }

  private parseVarDecls(): DeclAst[] {
    const first = this.next().value;
    let kind: DeclAst['kind'] = 'logic';
    let typeName: string | undefined;
    let signed = false;
    let range: RangeAst | undefined;

    if (PRIMITIVE_TYPES.has(first)) {
      if (first === 'integer' || first === 'int') {
        kind = 'int';
        signed = true;
      } else if (first === 'real' || first === 'realtime') {
        kind = 'real';
        signed = true;
      } else {
        kind = first as DeclAst['kind'];
      }
    } else {
      typeName = first;
    }

    if (this.match('signed')) signed = true;
    if (this.match('unsigned')) signed = false;
    const packedRanges: RangeAst[] = [];
    while (this.peek().value === '[') {
      packedRanges.push(this.parseRange());
    }
    range = packedRanges[0];

    const decls: DeclAst[] = [];
    while (this.peek().type !== 'eof' && this.peek().value !== ';') {
      const name = this.next().value;
      const arrayRanges: RangeAst[] = [];
      while (this.peek().value === '[') {
        arrayRanges.push(this.parseRange());
      }
      let initExpr: ExprAst | undefined;
      if (this.match('=')) {
        initExpr = this.parseExpr();
      }
      decls.push({
        name,
        kind,
        typeName,
        signed,
        range,
        packedRanges: packedRanges.length > 0 ? packedRanges : undefined,
        arrayRange: arrayRanges[0],
        arrayRanges: arrayRanges.length > 0 ? arrayRanges : undefined,
        initExpr,
      });
      if (!this.match(',')) break;
    }
    this.expect(';', 'variable declaration');
    return decls;
  }

  private parseProcess(): ProcessAst {
    const kwTok = this.next();
    const kind = kwTok.value as ProcessAst['kind'];
    let sensitivity: SensitivityItem[] | 'star' | 'none' = 'none';

    if (kind === 'always_comb' || kind === 'always_latch') {
      sensitivity = 'star';
    } else if (this.peek().value === '@') {
      sensitivity = this.parseSensitivity();
    }

    const body = this.parseStmt();
    return {
      id: `${kind}_${this.nextProcUid++}`,
      kind,
      sensitivity,
      body,
      line: kwTok.line,
    };
  }

  private parseSensitivity(): SensitivityItem[] | 'star' {
    this.expect('@');
    if (this.match('*')) return 'star';
    if (this.match('(')) {
      if (this.match('*')) {
        this.expect(')', '@(*)');
        return 'star';
      }
      const items: SensitivityItem[] = [];
      while (this.peek().type !== 'eof' && this.peek().value !== ')') {
        let edge: SensitivityItem['edge'] = 'any';
        if (this.match('posedge')) edge = 'posedge';
        else if (this.match('negedge')) edge = 'negedge';
        let sig = this.next().value;
        while (this.match('.')) {
          sig += `.${this.next().value}`;
        }
        items.push({ edge, signal: sig });
        if (this.match('or') || this.match(',')) continue;
        break;
      }
      this.expect(')', 'sensitivity list');
      return items;
    }
    let sig = this.next().value;
    while (this.match('.')) {
      sig += `.${this.next().value}`;
    }
    return [{ edge: 'any', signal: sig }];
  }

  private parseStmt(): StmtAst {
    const tok = this.peek();

    if (tok.value === ';') {
      this.next();
      return { kind: 'empty' };
    }

    if (tok.value === '->') {
      this.next();
      let name = this.next().value;
      while (this.match('.')) {
        name += `.${this.next().value}`;
      }
      this.expect(';', 'event trigger');
      return { kind: 'trigger_event', name };
    }

    if (tok.value === 'wait') {
      this.next();
      if (this.match('fork')) {
        this.expect(';', 'wait fork');
        return { kind: 'wait_fork' };
      }
      this.expect('(', 'wait');
      const cond = this.parseExpr();
      this.expect(')', 'wait');
      if (this.match(';')) {
        return { kind: 'wait', cond };
      }
      const stmt = this.parseStmt();
      return { kind: 'wait', cond, stmt };
    }

    if (tok.value === 'disable') {
      this.next();
      if (this.match('fork')) {
        this.expect(';', 'disable fork');
        return { kind: 'disable_fork' };
      }
      this.skipUntil(';');
      return { kind: 'empty' };
    }

    if (tok.value === 'fork') {
      this.next();
      const stmts: StmtAst[] = [];
      while (
        this.peek().type !== 'eof' &&
        this.peek().value !== 'join' &&
        this.peek().value !== 'join_any' &&
        this.peek().value !== 'join_none'
      ) {
        stmts.push(this.parseStmt());
      }
      let mode: 'join' | 'join_any' | 'join_none' = 'join';
      if (this.match('join_any')) mode = 'join_any';
      else if (this.match('join_none')) mode = 'join_none';
      else this.expect('join', 'fork..join');
      return { kind: 'fork', mode, stmts };
    }

    if (tok.value === 'begin') {
      this.next();
      let name: string | undefined;
      if (this.match(':')) {
        name = this.next().value;
      }
      const stmts: StmtAst[] = [];
      while (this.peek().type !== 'eof' && this.peek().value !== 'end') {
        // Ignore inline local declarations inside begin..end or convert initializers to assignments
        if (PRIMITIVE_TYPES.has(this.peek().value) || this.knownTypedefs.has(this.peek().value)) {
          const localDecls = this.parseVarDecls();
          for (const d of localDecls) {
            if (d.initExpr) {
              stmts.push({
                kind: 'assign',
                blocking: true,
                lhs: { kind: 'id', name: d.name },
                rhs: d.initExpr,
              });
            }
          }
          continue;
        }
        stmts.push(this.parseStmt());
      }
      this.expect('end', 'begin..end');
      if (this.match(':')) this.next();
      return { kind: 'block', name, stmts };
    }

    if (tok.value === '#') {
      this.next();
      const delay = this.parsePrimary();
      if (this.match(';')) {
        return { kind: 'delay', delay };
      }
      const stmt = this.parseStmt();
      return { kind: 'delay', delay, stmt };
    }

    if (tok.value === '@') {
      const sens = this.parseSensitivity();
      const triggers: SensitivityItem[] = sens === 'star' ? [] : sens;
      if (this.match(';')) {
        return { kind: 'event', triggers };
      }
      const stmt = this.parseStmt();
      return { kind: 'event', triggers, stmt };
    }

    if (tok.value === 'if') {
      this.next();
      this.expect('(', 'if');
      const cond = this.parseExpr();
      this.expect(')', 'if');
      const thenBranch = this.parseStmt();
      let elseBranch: StmtAst | undefined;
      if (this.match('else')) {
        elseBranch = this.parseStmt();
      }
      return { kind: 'if', cond, thenBranch, elseBranch };
    }

    if (tok.value === 'assert') {
      this.next();
      this.expect('(', 'assert');
      const cond = this.parseExpr();
      this.expect(')', 'assert');
      let thenBranch: StmtAst | undefined;
      let elseBranch: StmtAst | undefined;
      if (this.match('else')) {
        elseBranch = this.parseStmt();
      } else if (this.match(';')) {
        // standalone assert(cond);
      } else {
        thenBranch = this.parseStmt();
        if (this.match('else')) {
          elseBranch = this.parseStmt();
        }
      }
      return { kind: 'assert', cond, thenBranch, elseBranch };
    }

    if (tok.value === 'case' || tok.value === 'casez' || tok.value === 'casex') {
      const mode = this.next().value as 'case' | 'casez' | 'casex';
      this.expect('(', mode);
      const expr = this.parseExpr();
      this.expect(')', mode);
      const arms: { exprs: ExprAst[]; stmt: StmtAst }[] = [];
      let defaultStmt: StmtAst | undefined;
      while (this.peek().type !== 'eof' && this.peek().value !== 'endcase') {
        if (this.match('default')) {
          this.match(':');
          defaultStmt = this.parseStmt();
        } else {
          const exprs: ExprAst[] = [];
          while (this.peek().type !== 'eof' && this.peek().value !== ':') {
            exprs.push(this.parseExpr());
            if (!this.match(',')) break;
          }
          this.expect(':', 'case arm');
          const stmt = this.parseStmt();
          arms.push({ exprs, stmt });
        }
      }
      this.expect('endcase', mode);
      return { kind: 'case', mode, expr, arms, defaultStmt };
    }

    if (tok.value === 'forever') {
      this.next();
      return { kind: 'forever', body: this.parseStmt() };
    }

    if (tok.value === 'repeat') {
      this.next();
      this.expect('(', 'repeat');
      const count = this.parseExpr();
      this.expect(')', 'repeat');
      return { kind: 'repeat', count, body: this.parseStmt() };
    }

    if (tok.value === 'while') {
      this.next();
      this.expect('(', 'while');
      const cond = this.parseExpr();
      this.expect(')', 'while');
      return { kind: 'while', cond, body: this.parseStmt() };
    }

    if (tok.value === 'do') {
      this.next();
      const body = this.parseStmt();
      this.expect('while', 'do..while');
      this.expect('(', 'do..while');
      const cond = this.parseExpr();
      this.expect(')', 'do..while');
      this.expect(';', 'do..while');
      return { kind: 'do_while', body, cond };
    }

    if (tok.value === 'break') {
      this.next();
      this.expect(';', 'break');
      return { kind: 'break' };
    }

    if (tok.value === 'continue') {
      this.next();
      this.expect(';', 'continue');
      return { kind: 'continue' };
    }

    if (tok.value === 'return') {
      this.next();
      let expr: ExprAst | undefined;
      if (this.peek().value !== ';') {
        expr = this.parseExpr();
      }
      this.expect(';', 'return');
      return { kind: 'return', expr };
    }

    if (tok.value === 'for') {
      this.next();
      this.expect('(', 'for');
      let init: StmtAst | undefined;
      if (this.peek().value !== ';') {
        // Support `int i = 0` or `i = 0`
        if (PRIMITIVE_TYPES.has(this.peek().value)) this.next();
        init = this.parseSimpleAssignNoSemi();
      }
      this.expect(';', 'for init');
      let cond: ExprAst | undefined;
      if (this.peek().value !== ';') cond = this.parseExpr();
      this.expect(';', 'for cond');
      let step: StmtAst | undefined;
      if (this.peek().value !== ')') step = this.parseSimpleAssignNoSemi();
      this.expect(')', 'for');
      const body = this.parseStmt();
      return { kind: 'for', init, cond, step, body };
    }

    if (tok.type === 'sys') {
      const sysName = this.next().value;
      const args: ExprAst[] = [];
      if (this.match('(')) {
        while (this.peek().type !== 'eof' && this.peek().value !== ')') {
          args.push(this.parseExpr());
          if (!this.match(',')) break;
        }
        this.expect(')', sysName);
      }
      this.expect(';', sysName);
      if (
        sysName === '$display' ||
        sysName === '$write' ||
        sysName === '$strobe' ||
        sysName === '$monitor' ||
        sysName === '$finish' ||
        sysName === '$stop' ||
        sysName === '$fatal' ||
        sysName === '$error' ||
        sysName === '$warning' ||
        sysName === '$info' ||
        sysName === '$readmemh' ||
        sysName === '$readmemb' ||
        sysName === '$fdisplay' ||
        sysName === '$fwrite' ||
        sysName === '$fstrobe' ||
        sysName === '$fclose' ||
        sysName === '$dumpfile' ||
        sysName === '$dumpvars'
      ) {
        return { kind: 'sys', name: sysName, args };
      }
      return { kind: 'empty' };
    }

    // User task/function call statement: `send_val(8'd10);` or bare zero-arg `pulse_clk;`
    if (tok.type === 'id' && this.peek(1).value === '(') {
      const name = this.next().value;
      this.next(); // '('
      const args: ExprAst[] = [];
      while (this.peek().type !== 'eof' && this.peek().value !== ')') {
        args.push(this.parseExpr());
        if (!this.match(',')) break;
      }
      this.expect(')', name);
      this.expect(';', name);
      return { kind: 'call', name, args };
    }
    if (tok.type === 'id' && this.peek(1).value === ';') {
      const name = this.next().value;
      this.next(); // ';'
      return { kind: 'call', name, args: [] };
    }

    // Assignment statement
    const stmt = this.parseSimpleAssignNoSemi();
    this.expect(';', 'assignment');
    return stmt;
  }

  private parseSimpleAssignNoSemi(): StmtAst {
    const lhs = this.parseLValue();
    const op = this.peek().value;
    if (op === '++' || op === '--') {
      this.next();
      const rhsExpr: ExprAst = {
        kind: 'binary',
        op: op === '++' ? '+' : '-',
        left: this.lvalueToExpr(lhs),
        right: { kind: 'lit', raw: '1' },
      };
      return { kind: 'assign', blocking: true, lhs, rhs: rhsExpr };
    }
    if (op === '+=' || op === '-=') {
      this.next();
      const val = this.parseExpr();
      const rhsExpr: ExprAst = {
        kind: 'binary',
        op: op === '+=' ? '+' : '-',
        left: this.lvalueToExpr(lhs),
        right: val,
      };
      return { kind: 'assign', blocking: true, lhs, rhs: rhsExpr };
    }
    if (op === '=' || op === '<=') {
      this.next();
      const blocking = op === '=';
      let delay: ExprAst | undefined;
      if (this.match('#')) {
        delay = this.parsePrimary();
      }
      const rhs = this.parseExpr();
      return { kind: 'assign', blocking, lhs, rhs, delay };
    }
    // Unexpected token recovery
    this.next();
    return { kind: 'empty' };
  }

  private lvalueToExpr(lv: LValueAst): ExprAst {
    switch (lv.kind) {
      case 'id':
        return { kind: 'id', name: lv.name };
      case 'member':
        return { kind: 'member', target: { kind: 'id', name: lv.target }, field: lv.field };
      case 'index':
        return { kind: 'index', target: { kind: 'id', name: lv.target }, index: lv.index };
      case 'multi_index': {
        let cur: ExprAst = { kind: 'id', name: lv.target };
        for (const idx of lv.indices) {
          cur = { kind: 'index', target: cur, index: idx };
        }
        return cur;
      }
      case 'slice':
        return { kind: 'slice', target: { kind: 'id', name: lv.target }, msb: lv.msb, lsb: lv.lsb };
      case 'indexed_part':
        return {
          kind: 'indexed_part',
          target: { kind: 'id', name: lv.target },
          base: lv.base,
          width: lv.width,
          dir: lv.dir,
        };
      case 'concat':
        return { kind: 'concat', items: lv.items.map((x) => this.lvalueToExpr(x)) };
    }
  }

  private parseLValue(): LValueAst {
    if (this.match('{')) {
      const items: LValueAst[] = [];
      while (this.peek().type !== 'eof' && this.peek().value !== '}') {
        items.push(this.parseLValue());
        if (!this.match(',')) break;
      }
      this.expect('}', 'concat lvalue');
      return { kind: 'concat', items };
    }

    const name = this.next().value;
    if (this.match('.')) {
      const field = this.next().value;
      return { kind: 'member', target: name, field };
    }
    if (this.match('[')) {
      const first = this.parseExpr();
      if (this.match(':')) {
        const lsb = this.parseExpr();
        this.expect(']', 'slice lvalue');
        return { kind: 'slice', target: name, msb: first, lsb };
      }
      if (this.match('+:')) {
        const width = this.parseExpr();
        this.expect(']', 'indexed part lvalue');
        return { kind: 'indexed_part', target: name, base: first, width, dir: '+' };
      }
      if (this.match('-:')) {
        const width = this.parseExpr();
        this.expect(']', 'indexed part lvalue');
        return { kind: 'indexed_part', target: name, base: first, width, dir: '-' };
      }
      this.expect(']', 'index lvalue');
      if (this.peek().value === '[') {
        const indices: ExprAst[] = [first];
        while (this.match('[')) {
          indices.push(this.parseExpr());
          this.expect(']', 'multi-dim index lvalue');
        }
        return { kind: 'multi_index', target: name, indices };
      }
      return { kind: 'index', target: name, index: first };
    }
    return { kind: 'id', name };
  }

  // --- Expressions (precedence climbing) ---
  private parseExpr(): ExprAst {
    return this.parseTernary();
  }

  private parseTernary(): ExprAst {
    const cond = this.parseLogOr();
    if (this.match('?')) {
      const thenExpr = this.parseExpr();
      this.expect(':', 'ternary');
      const elseExpr = this.parseTernary();
      return { kind: 'ternary', cond, thenExpr, elseExpr };
    }
    return cond;
  }

  private parseLogOr(): ExprAst {
    let left = this.parseLogAnd();
    while (this.match('||')) {
      left = { kind: 'binary', op: '||', left, right: this.parseLogAnd() };
    }
    return left;
  }

  private parseLogAnd(): ExprAst {
    let left = this.parseBitOr();
    while (this.match('&&')) {
      left = { kind: 'binary', op: '&&', left, right: this.parseBitOr() };
    }
    return left;
  }

  private parseBitOr(): ExprAst {
    let left = this.parseBitXor();
    while (this.match('|')) {
      left = { kind: 'binary', op: '|', left, right: this.parseBitXor() };
    }
    return left;
  }

  private parseBitXor(): ExprAst {
    let left = this.parseBitAnd();
    while (this.peek().value === '^' || this.peek().value === '~^' || this.peek().value === '^~') {
      const op = this.next().value;
      left = { kind: 'binary', op, left, right: this.parseBitAnd() };
    }
    return left;
  }

  private parseBitAnd(): ExprAst {
    let left = this.parseEquality();
    while (this.match('&')) {
      left = { kind: 'binary', op: '&', left, right: this.parseEquality() };
    }
    return left;
  }

  private parseEquality(): ExprAst {
    let left = this.parseRelational();
    while (
      this.peek().value === '==' ||
      this.peek().value === '!=' ||
      this.peek().value === '===' ||
      this.peek().value === '!=='
    ) {
      const op = this.next().value;
      left = { kind: 'binary', op, left, right: this.parseRelational() };
    }
    return left;
  }

  private parseRelational(): ExprAst {
    let left = this.parseShift();
    while (
      this.peek().value === '<' ||
      this.peek().value === '<=' ||
      this.peek().value === '>' ||
      this.peek().value === '>=' ||
      this.peek().value === 'inside'
    ) {
      if (this.match('inside')) {
        this.expect('{', 'inside');
        const items: InsideItemAst[] = [];
        while (this.peek().type !== 'eof' && this.peek().value !== '}') {
          if (this.match('[')) {
            const lo = this.parseExpr();
            this.expect(':', 'inside range');
            const hi = this.parseExpr();
            this.expect(']', 'inside range');
            items.push({ kind: 'range', lo, hi });
          } else {
            items.push({ kind: 'val', expr: this.parseExpr() });
          }
          if (!this.match(',')) break;
        }
        this.expect('}', 'inside');
        left = { kind: 'inside', expr: left, items };
        continue;
      }
      const op = this.next().value;
      left = { kind: 'binary', op, left, right: this.parseShift() };
    }
    return left;
  }

  private parseShift(): ExprAst {
    let left = this.parseAdd();
    while (
      this.peek().value === '<<' ||
      this.peek().value === '>>' ||
      this.peek().value === '<<<' ||
      this.peek().value === '>>>'
    ) {
      const op = this.next().value;
      left = { kind: 'binary', op, left, right: this.parseAdd() };
    }
    return left;
  }

  private parseAdd(): ExprAst {
    let left = this.parseMul();
    while (this.peek().value === '+' || this.peek().value === '-') {
      const op = this.next().value;
      left = { kind: 'binary', op, left, right: this.parseMul() };
    }
    return left;
  }

  private parseMul(): ExprAst {
    let left = this.parsePow();
    while (this.peek().value === '*' || this.peek().value === '/' || this.peek().value === '%') {
      const op = this.next().value;
      left = { kind: 'binary', op, left, right: this.parsePow() };
    }
    return left;
  }

  private parsePow(): ExprAst {
    let left = this.parseUnary();
    while (this.match('**')) {
      left = { kind: 'binary', op: '**', left, right: this.parseUnary() };
    }
    return left;
  }

  private parseUnary(): ExprAst {
    const v = this.peek().value;
    if (
      v === '~' ||
      v === '!' ||
      v === '-' ||
      v === '+' ||
      v === '&' ||
      v === '|' ||
      v === '^' ||
      v === '~&' ||
      v === '~|' ||
      v === '~^' ||
      v === '^~'
    ) {
      this.next();
      return { kind: 'unary', op: v, arg: this.parseUnary() };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): ExprAst {
    let expr = this.parsePrimary();
    while (true) {
      if (this.match('.')) {
        const field = this.next().value;
        expr = { kind: 'member', target: expr, field };
      } else if (this.match('[')) {
        const first = this.parseExpr();
        if (this.match(':')) {
          const lsb = this.parseExpr();
          this.expect(']', 'slice');
          expr = { kind: 'slice', target: expr, msb: first, lsb };
        } else if (this.match('+:')) {
          const width = this.parseExpr();
          this.expect(']', 'indexed part-select');
          expr = { kind: 'indexed_part', target: expr, base: first, width, dir: '+' };
        } else if (this.match('-:')) {
          const width = this.parseExpr();
          this.expect(']', 'indexed part-select');
          expr = { kind: 'indexed_part', target: expr, base: first, width, dir: '-' };
        } else {
          this.expect(']', 'index');
          expr = { kind: 'index', target: expr, index: first };
        }
      } else {
        break;
      }
    }
    return expr;
  }

  private parsePrimary(): ExprAst {
    const tok = this.peek();
    if (tok.type === 'num') {
      this.next();
      // SystemVerilog numeric size cast: `64'(expr)` or `32'(a + b)`
      if (this.peek().value === "'" && this.peek(1).value === '(') {
        this.next(); // '\''
        this.next(); // '('
        const inner = this.parseExpr();
        this.expect(')', 'size cast');
        return { kind: 'size_cast', size: { kind: 'lit', raw: tok.value }, expr: inner };
      }
      return { kind: 'lit', raw: tok.value };
    }
    if (tok.type === 'real') {
      this.next();
      return { kind: 'real', value: Number.parseFloat(tok.value) };
    }
    if (tok.type === 'str') {
      this.next();
      return { kind: 'str', value: tok.value };
    }
    if (tok.type === 'sys') {
      this.next();
      if (tok.value === '$time' || tok.value === '$stime') {
        return { kind: 'time' };
      }
      const args: ExprAst[] = [];
      if (this.match('(')) {
        while (this.peek().type !== 'eof' && this.peek().value !== ')') {
          args.push(this.parseExpr());
          if (!this.match(',')) break;
        }
        this.expect(')', tok.value);
      }
      return { kind: 'sys_call', name: tok.value, args };
    }
    if (tok.value === '(') {
      this.next();
      const inner = this.parseExpr();
      this.expect(')', 'parenthesized expr');
      return inner;
    }
    if (tok.value === "'{") {
      this.next();
      const items: ExprAst[] = [];
      let defaultExpr: ExprAst | undefined;
      while (this.peek().type !== 'eof' && this.peek().value !== '}') {
        if (this.peek().value === 'default' && this.peek(1).value === ':') {
          this.next();
          this.next();
          defaultExpr = this.parseExpr();
        } else {
          const item = this.parseExpr();
          // Support keyed element `idx: val`
          if (this.match(':')) {
            const val = this.parseExpr();
            items.push(val);
          } else {
            items.push(item);
          }
        }
        if (!this.match(',')) break;
      }
      this.expect('}', 'assignment pattern');
      return { kind: 'array_lit', items, defaultExpr };
    }
    if (tok.value === '{') {
      this.next();
      const first = this.parseExpr();
      // Replication `{N{a, b}}`
      if (this.match('{')) {
        const items: ExprAst[] = [];
        while (this.peek().type !== 'eof' && this.peek().value !== '}') {
          items.push(this.parseExpr());
          if (!this.match(',')) break;
        }
        this.expect('}', 'replication inner');
        this.expect('}', 'replication outer');
        return { kind: 'rep', count: first, items };
      }
      const items: ExprAst[] = [first];
      while (this.match(',')) {
        items.push(this.parseExpr());
      }
      this.expect('}', 'concat');
      return { kind: 'concat', items };
    }
    if (tok.type === 'id') {
      this.next();
      // Preserve package qualifier for `pkg::CONST` or `pkg::func(...)` so modules work even without `import pkg::*;`
      let name = tok.value;
      if (this.match('::')) {
        const member = this.next().value;
        name = `${name}::${member}`;
      }
      // SystemVerilog parameter size cast: `NCO_ACC_WIDTH'(expr)`
      if (this.peek().value === "'" && this.peek(1).value === '(') {
        this.next(); // '\''
        this.next(); // '('
        const inner = this.parseExpr();
        this.expect(')', 'size cast');
        return { kind: 'size_cast', size: { kind: 'id', name }, expr: inner };
      }
      if (this.match('(')) {
        const args: ExprAst[] = [];
        while (this.peek().type !== 'eof' && this.peek().value !== ')') {
          args.push(this.parseExpr());
          if (!this.match(',')) break;
        }
        this.expect(')', name);
        return { kind: 'call', name, args };
      }
      return { kind: 'id', name };
    }

    this.next();
    return { kind: 'lit', raw: '0' };
  }
}

export function parseHdlProject(files: HdlSourceFile[]): ParsedDesign {
  const diagnostics: Diagnostic[] = [];
  const fileByName = new Map<string, HdlSourceFile>();
  for (const f of files) {
    fileByName.set(f.name, f);
  }
  const defines = new Map<string, MacroDef>();
  const allChunks: { text: string; file: string; timescale?: string; timeUnitNs?: number }[] = [];
  const activeTimescale: { timescale?: string; timeUnitNs?: number } = {};
  let firstTimescale: string | undefined;
  let firstTimeUnitNs: number | undefined;

  // Process packages/interfaces/headers first so typedef & interface names are known when parsing modules
  const ordered = [...files].sort((a, b) => {
    const aPkg = /\b(package|interface)\b/.test(a.content) || a.name.endsWith('.svh') ? 0 : 1;
    const bPkg = /\b(package|interface)\b/.test(b.content) || b.name.endsWith('.svh') ? 0 : 1;
    return aPkg - bPkg;
  });

  for (const f of ordered) {
    // Skip non-HDL memory data files (.hex, .mem, .bin, .txt) used by $readmemh/$readmemb
    if (/\.(hex|mem|bin|txt)$/i.test(f.name)) {
      continue;
    }
    // Skip .svh files at top-level if they are only meant for `include; if they contain module/package/interface, include them
    if (f.name.endsWith('.svh') && !/\b(module|package|interface|typedef)\b/.test(f.content)) {
      continue;
    }
    // Each file starts with its own local timescale unless specified inside it
    const fileTs: { timescale?: string; timeUnitNs?: number } = {};
    const fileChunks = preprocessSingleFile(f, fileByName, defines, diagnostics, new Set(), fileTs);
    if (!firstTimescale && fileTs.timescale) {
      firstTimescale = fileTs.timescale;
      firstTimeUnitNs = fileTs.timeUnitNs;
    }
    if (fileTs.timescale) {
      activeTimescale.timescale = fileTs.timescale;
      activeTimescale.timeUnitNs = fileTs.timeUnitNs;
    }
    allChunks.push(...fileChunks);
  }

  const tokens = tokenize(allChunks);
  const parser = new SvParser(tokens, diagnostics);
  const design = parser.parseDesign();
  if (firstTimescale) {
    design.timescale = firstTimescale;
    design.timeUnitNs = firstTimeUnitNs;
  }
  return design;
}
