import { elaborateDesign } from './elaborator';
import { computeMaxEventsForTime } from './simConfig';
import {
  concatVec,
  formatVec,
  isTruthy,
  parseSvLiteral,
  replicateVec,
  resizeVec,
  resolveLogicVecs,
  setSliceVec,
  sliceVec,
  vecBinaryOp,
  vecCaseMatch,
  vecFromBits,
  vecFromInt,
  vecHighZ,
  vecToInt,
  vecUnaryOp,
  vecUnknown,
  vecZero,
} from './logic4';
import { parseHdlProject } from './parser';
import type {
  ConsoleEntry,
  Diagnostic,
  ElaboratedDesign,
  ElaboratedProcess,
  ExprAst,
  FsmTransitionEvent,
  HdlSourceFile,
  LogicVec,
  LValueAst,
  PortBinding,
  SensitivityItem,
  SignalChange,
  SimOptions,
  SimOutputFile,
  SimResult,
  SimTrace,
  StmtAst,
  TimeSnapshot,
  TraceSignalMeta,
} from './types';

type SuspendRequest =
  | { kind: 'delay'; dt: number }
  | { kind: 'wait_edge'; instancePath: string; triggers: SensitivityItem[] }
  | { kind: 'wait_cond'; cond: ExprAst; instPath: string; procId: string }
  | { kind: 'wait_fork' }
  | { kind: 'disable_fork' }
  | {
      kind: 'fork';
      mode: 'join' | 'join_any' | 'join_none';
      stmts: StmtAst[];
      instPath: string;
      procId: string;
    }
  | { kind: 'finish' };

interface ForkGroup {
  mode: 'join' | 'join_any' | 'join_none';
  remaining: number;
  parent: CoroutineThread;
  parentWoken: boolean;
}

interface CoroutineThread {
  proc: ElaboratedProcess;
  gen: Generator<SuspendRequest, unknown, void>;
  waitingTriggers?: { instancePath: string; triggers: SensitivityItem[] };
  waitingCond?: { cond: ExprAst; instPath: string; procId: string };
  waitingForForkChildren?: boolean;
  parentThread?: CoroutineThread;
  activeChildren?: Set<CoroutineThread>;
  cancelled?: boolean;
  forkGroup?: ForkGroup;
}

interface ScheduledWakeup {
  time: number;
  seq: number;
  thread: CoroutineThread;
}

interface PendingNba {
  signalPath: string;
  value: LogicVec;
  memIndex?: number;
}

export function runSimulation(files: HdlSourceFile[], options: SimOptions = {}): SimResult {
  const startWall = performance.now();
  const maxTime = options.maxTime ?? 2000;
  const maxEvents = options.maxEvents ?? computeMaxEventsForTime(maxTime);
  const maxDeltaPerTime = options.maxDeltaPerTime ?? 64;

  const parsed = parseHdlProject(files);
  const parseErrors = parsed.diagnostics.filter((d) => d.severity === 'error');
  if (parseErrors.length > 0) {
    return {
      ok: false,
      diagnostics: parsed.diagnostics,
      elaborated: null,
      trace: null,
      stats: {
        eventsProcessed: 0,
        elapsedMs: performance.now() - startWall,
        finishedByDirective: false,
      },
    };
  }

  const elab = elaborateDesign(parsed, options.topModule);
  const elabErrors = elab.diagnostics.filter((d) => d.severity === 'error');
  if (elabErrors.length > 0) {
    return {
      ok: false,
      diagnostics: elab.diagnostics,
      elaborated: elab,
      trace: null,
      stats: {
        eventsProcessed: 0,
        elapsedMs: performance.now() - startWall,
        finishedByDirective: false,
      },
    };
  }

  const diagnostics: Diagnostic[] = [...elab.diagnostics];
  const resolveNet = (sigPath: string): string =>
    elab.inoutAliases[sigPath] ?? elab.signalAliases?.[sigPath] ?? sigPath;
  const aliasesByCanon = new Map<string, string[]>();
  for (const [alias, canon] of Object.entries(elab.inoutAliases)) {
    let list = aliasesByCanon.get(canon);
    if (!list) {
      list = [];
      aliasesByCanon.set(canon, list);
    }
    list.push(alias);
  }
  const multiDriverNets = new Set<string>(aliasesByCanon.keys());
  const assignWriteCounts = new Map<string, number>();
  for (const proc of elab.processes) {
    if (proc.kind === 'assign') {
      for (const w of proc.writes) {
        const canon = resolveNet(w);
        const count = (assignWriteCounts.get(canon) ?? 0) + 1;
        assignWriteCounts.set(canon, count);
        if (count >= 2) multiDriverNets.add(canon);
      }
    }
  }
  const netDrivers = new Map<string, Map<string, LogicVec>>();
  for (const canon of multiDriverNets) {
    netDrivers.set(canon, new Map());
  }

  const simState = new Map<string, LogicVec>();
  const realState = new Map<string, number>();
  const memState = new Map<string, LogicVec[]>();
  const localVarStacks = new Map<string, Map<string, LogicVec>[]>();
  const rawFilesByName = new Map<string, string>(files.map((f) => [f.name, f.content]));
  // Virtual output file descriptors (`$fopen` / `$fdisplay` / `$fwrite` / `$fclose` / `$dumpfile`)
  let nextVirtualFd = 1;
  const openVirtualFiles = new Map<number, { name: string; chunks: string[]; closed: boolean }>();
  const virtualOutputOrder: string[] = [];
  const virtualFileBuffers = new Map<string, string[]>();
  let dumpfileName: string | null = null;
  let rngState = 0x12345678;

  const openVirtualFile = (name: string, mode = 'w'): number => {
    const cleanName = name.trim() || `output_${nextVirtualFd}.txt`;
    const fd = nextVirtualFd++;
    let chunks = virtualFileBuffers.get(cleanName);
    if (!chunks || !mode.includes('a')) {
      chunks = [];
      virtualFileBuffers.set(cleanName, chunks);
    }
    if (!virtualOutputOrder.includes(cleanName)) {
      virtualOutputOrder.push(cleanName);
    }
    openVirtualFiles.set(fd, { name: cleanName, chunks, closed: false });
    return fd;
  };

  const writeVirtualFile = (fd: number, text: string, appendNewline: boolean) => {
    const entry = openVirtualFiles.get(fd);
    if (!entry || entry.closed) return;
    entry.chunks.push(appendNewline ? `${text}\n` : text);
  };

  const closeVirtualFile = (fd: number) => {
    const entry = openVirtualFiles.get(fd);
    if (entry) entry.closed = true;
  };

  const nextUrandom = (seed?: number): number => {
    if (seed !== undefined) rngState = seed >>> 0 || 1;
    let x = rngState >>> 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    rngState = x >>> 0;
    return rngState;
  };

  // Initialize signals
  for (const sig of elab.signals) {
    if (sig.kind === 'mem' && sig.memDepth) {
      const arr: LogicVec[] = [];
      for (let i = 0; i < sig.memDepth; i++) arr.push(vecZero(sig.width, sig.signed));
      memState.set(sig.path, arr);
      simState.set(sig.path, vecZero(sig.width, sig.signed));
    } else if (sig.kind === 'real') {
      realState.set(sig.path, 0);
      simState.set(sig.path, vecZero(32, true));
    } else if (sig.kind === 'event') {
      simState.set(sig.path, vecZero(1, false));
    } else if (multiDriverNets.has(resolveNet(sig.path))) {
      simState.set(sig.path, vecHighZ(sig.width, sig.signed));
    } else if (sig.kind === 'reg') {
      // Uninitialized regs start as 0 if explicit init exists, else X (or 0 for int)
      simState.set(sig.path, vecUnknown(sig.width, sig.signed));
    } else {
      simState.set(sig.path, vecUnknown(sig.width, sig.signed));
    }
  }

  const pushLocalFrame = (procId: string, initial?: Map<string, LogicVec>) => {
    let stack = localVarStacks.get(procId);
    if (!stack) {
      stack = [];
      localVarStacks.set(procId, stack);
    }
    stack.push(initial ?? new Map());
  };

  const popLocalFrame = (procId: string): Map<string, LogicVec> | undefined => {
    const stack = localVarStacks.get(procId);
    return stack ? stack.pop() : undefined;
  };

  const hasLocalVar = (procId: string, name: string): boolean => {
    const stack = localVarStacks.get(procId);
    if (!stack) return false;
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].has(name)) return true;
    }
    return false;
  };

  const getLocalVar = (procId: string, name: string): LogicVec | undefined => {
    const stack = localVarStacks.get(procId);
    if (!stack) return undefined;
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].has(name)) return stack[i].get(name);
    }
    return undefined;
  };

  const setLocalVar = (procId: string, name: string, val: LogicVec) => {
    let stack = localVarStacks.get(procId);
    if (!stack || stack.length === 0) {
      stack = [new Map()];
      localVarStacks.set(procId, stack);
    }
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].has(name)) {
        stack[i].set(name, val);
        return;
      }
    }
    stack[stack.length - 1].set(name, val);
  };

  let currentTime = 0;

  const computeFlatMemIndex = (dims: number[] | undefined, indices: number[]): number => {
    if (!dims || dims.length <= 1) return indices[0] ?? -1;
    let flat = 0;
    for (let i = 0; i < indices.length; i++) {
      const dim = dims[i] ?? 1;
      const idx = indices[i];
      if (idx < 0 || idx >= dim) return -1;
      let stride = 1;
      for (let j = i + 1; j < dims.length; j++) stride *= dims[j];
      flat += idx * stride;
    }
    return flat;
  };

  const evalRealExpr = (expr: ExprAst, instPath: string, procId?: string): number => {
    switch (expr.kind) {
      case 'real':
        return expr.value;
      case 'lit':
        return vecToInt(parseSvLiteral(expr.raw)) ?? 0;
      case 'time':
        return currentTime;
      case 'id': {
        const sigPath = `${instPath}.${expr.name}`;
        if (realState.has(sigPath)) return realState.get(sigPath)!;
        return vecToInt(evalExpr(expr, instPath, procId)) ?? 0;
      }
      case 'unary': {
        const v = evalRealExpr(expr.arg, instPath, procId);
        return expr.op === '-' ? -v : v;
      }
      case 'binary': {
        const l = evalRealExpr(expr.left, instPath, procId);
        const r = evalRealExpr(expr.right, instPath, procId);
        switch (expr.op) {
          case '+':
            return l + r;
          case '-':
            return l - r;
          case '*':
            return l * r;
          case '/':
            return r === 0 ? 0 : l / r;
          case '**':
            return l ** r;
          default:
            return vecToInt(evalExpr(expr, instPath, procId)) ?? 0;
        }
      }
      case 'ternary':
        return isTruthy(evalExpr(expr.cond, instPath, procId))
          ? evalRealExpr(expr.thenExpr, instPath, procId)
          : evalRealExpr(expr.elseExpr, instPath, procId);
      case 'sys_call': {
        const a0 = expr.args[0] ? evalRealExpr(expr.args[0], instPath, procId) : 0;
        const a1 = expr.args[1] ? evalRealExpr(expr.args[1], instPath, procId) : 0;
        switch (expr.name) {
          case '$cos':
            return Math.cos(a0);
          case '$sin':
            return Math.sin(a0);
          case '$tan':
            return Math.tan(a0);
          case '$sqrt':
            return Math.sqrt(Math.max(0, a0));
          case '$abs':
            return Math.abs(a0);
          case '$ln':
            return a0 > 0 ? Math.log(a0) : 0;
          case '$log10':
            return a0 > 0 ? Math.log10(a0) : 0;
          case '$floor':
            return Math.floor(a0);
          case '$ceil':
            return Math.ceil(a0);
          case '$pow':
            return a0 ** a1;
          case '$itor':
            return a0;
          case '$rtoi':
            return Math.trunc(a0);
          case '$clog2':
            return a0 <= 1 ? 0 : Math.ceil(Math.log2(a0));
          default:
            return a0;
        }
      }
      default:
        return vecToInt(evalExpr(expr, instPath, procId)) ?? 0;
    }
  };

  const evalExpr = (expr: ExprAst, instPath: string, procId?: string): LogicVec => {
    switch (expr.kind) {
      case 'lit':
        return parseSvLiteral(expr.raw);
      case 'real':
        return vecFromInt(Math.trunc(expr.value), 32, true);
      case 'str':
        return vecZero(1);
      case 'time': {
        const unitNs = elab.instanceTimeUnits[instPath] ?? 1;
        return vecFromInt(Math.round(currentTime / unitNs), 64, false);
      }
      case 'size_cast': {
        const targetW = Math.max(
          1,
          Math.min(256, vecToInt(evalExpr(expr.size, instPath, procId)) ?? 32),
        );
        const inner = evalExpr(expr.expr, instPath, procId);
        return resizeVec(inner, targetW, inner.signed);
      }
      case 'sys_call': {
        if (expr.name === '$fopen' && expr.args.length > 0) {
          const fnameArg = expr.args[0];
          const modeArg = expr.args[1];
          const fname = fnameArg.kind === 'str' ? fnameArg.value : `output_${nextVirtualFd}.txt`;
          const mode = modeArg && modeArg.kind === 'str' ? modeArg.value : 'w';
          const fd = openVirtualFile(fname, mode);
          return vecFromInt(fd, 32, true);
        }
        if (expr.name === '$signed' && expr.args.length > 0) {
          const v = evalExpr(expr.args[0], instPath, procId);
          return { ...v, signed: true };
        }
        if (expr.name === '$unsigned' && expr.args.length > 0) {
          const v = evalExpr(expr.args[0], instPath, procId);
          return { ...v, signed: false };
        }
        if (expr.name === '$bits' && expr.args.length > 0) {
          const v = evalExpr(expr.args[0], instPath, procId);
          return vecFromInt(v.width, 32, true);
        }
        if (expr.name === '$urandom' || expr.name === '$random') {
          const seed =
            expr.args.length > 0
              ? (vecToInt(evalExpr(expr.args[0], instPath, procId)) ?? undefined)
              : undefined;
          return vecFromInt(nextUrandom(seed), 32, expr.name === '$random');
        }
        const r = evalRealExpr(expr, instPath, procId);
        return vecFromInt(Math.trunc(r), 32, true);
      }
      case 'call': {
        const fn = elab.instanceFunctions[instPath]?.[expr.name];
        if (!fn) return vecUnknown(32, true);
        const callProcId = procId ?? `__fn_${instPath}`;
        const frame = new Map<string, LogicVec>();
        const retWidth = fn.returnRange
          ? Math.max(
              1,
              Math.abs(
                (vecToInt(evalExpr(fn.returnRange.msb, instPath, procId)) ?? 0) -
                  (vecToInt(evalExpr(fn.returnRange.lsb, instPath, procId)) ?? 0),
              ) + 1,
            )
          : 32;
        frame.set(fn.name, vecZero(retWidth, fn.returnSigned));
        fn.args.forEach((argDef, idx) => {
          const argW = argDef.range
            ? Math.max(
                1,
                Math.abs(
                  (vecToInt(evalExpr(argDef.range.msb, instPath, procId)) ?? 0) -
                    (vecToInt(evalExpr(argDef.range.lsb, instPath, procId)) ?? 0),
                ) + 1,
              )
            : 32;
          const rawVal = expr.args[idx]
            ? evalExpr(expr.args[idx], instPath, procId)
            : vecZero(argW, argDef.signed);
          frame.set(argDef.name, resizeVec(rawVal, argW, argDef.signed));
        });
        for (const ld of fn.localDecls) {
          const lw = ld.range
            ? Math.max(
                1,
                Math.abs(
                  (vecToInt(evalExpr(ld.range.msb, instPath, procId)) ?? 0) -
                    (vecToInt(evalExpr(ld.range.lsb, instPath, procId)) ?? 0),
                ) + 1,
              )
            : ld.kind === 'int'
              ? 32
              : 1;
          frame.set(ld.name, vecZero(lw, ld.signed));
        }
        pushLocalFrame(callProcId, frame);
        const ctrl = execStmtSync(fn.body, instPath, callProcId);
        const finishedFrame = popLocalFrame(callProcId);
        const rawRet =
          ctrl.kind === 'return' && ctrl.value
            ? ctrl.value
            : (finishedFrame?.get(fn.name) ?? vecZero(retWidth, fn.returnSigned));
        return resizeVec(rawRet, retWidth, fn.returnSigned);
      }
      case 'id': {
        if (procId) {
          const lv = getLocalVar(procId, expr.name);
          if (lv) return lv;
        }
        const sigPath = resolveNet(`${instPath}.${expr.name}`);
        const sv = simState.get(sigPath);
        if (sv) return sv;
        const c = elab.instanceConsts[instPath]?.[expr.name];
        if (c) return c;
        return vecUnknown(1);
      }
      case 'hier': {
        const joined = resolveNet(`${instPath}.${expr.parts.join('.')}`);
        return simState.get(joined) ?? vecUnknown(1);
      }
      case 'member': {
        // Struct field access or hierarchical signal access (e.g., u_dut.state)
        if (expr.target.kind === 'id') {
          const sigPath = resolveNet(`${instPath}.${expr.target.name}`);
          const sig = elab.signalMap[sigPath];
          if (sig?.structFields) {
            const field = sig.structFields.find((f) => f.name === expr.field);
            const cur = simState.get(sigPath);
            if (field && cur) {
              const sliced = sliceVec(cur, field.msb, field.lsb);
              return { ...sliced, signed: field.signed };
            }
          }
          // Hierarchical child access
          const hierPath = resolveNet(`${instPath}.${expr.target.name}.${expr.field}`);
          if (simState.has(hierPath)) return simState.get(hierPath)!;
        }
        return vecUnknown(1);
      }
      case 'index': {
        // Unwrap chained array indices: `comb_delay_reg[i][d]`
        const idxExprs: ExprAst[] = [expr.index];
        let baseTarget: ExprAst = expr.target;
        while (baseTarget.kind === 'index') {
          idxExprs.unshift(baseTarget.index);
          baseTarget = baseTarget.target;
        }
        if (baseTarget.kind === 'id') {
          const sigPath = `${instPath}.${baseTarget.name}`;
          const mem = memState.get(sigPath);
          const sig = elab.signalMap[sigPath];
          if (mem && sig) {
            const dims = sig.memDims ?? [mem.length];
            const dimCount = dims.length;
            const memIndices: number[] = [];
            for (let i = 0; i < Math.min(dimCount, idxExprs.length); i++) {
              const v = vecToInt(evalExpr(idxExprs[i], instPath, procId));
              if (v === null) return vecUnknown(sig.width, sig.signed);
              memIndices.push(v);
            }
            const flat = computeFlatMemIndex(dims, memIndices);
            if (flat < 0 || flat >= mem.length) return vecUnknown(sig.width, sig.signed);
            let result = mem[flat];
            // If extra index remains, slice bit of element
            if (idxExprs.length > dimCount) {
              const bitIdx = vecToInt(evalExpr(idxExprs[dimCount], instPath, procId));
              if (bitIdx === null) return vecUnknown(1);
              result = sliceVec(result, bitIdx, bitIdx);
            }
            return result;
          }
          // Packed multi-dimensional array (e.g. `logic [3:0][7:0] packed_bus; packed_bus[2]`)
          if (sig?.packedDims && sig.packedDims.length >= 2) {
            const cur = simState.get(sigPath);
            if (!cur) return vecUnknown(1);
            const elemW = sig.packedDims.slice(1).reduce((a, b) => a * b, 1);
            const idx0 = vecToInt(evalExpr(idxExprs[0], instPath, procId));
            if (idx0 === null) return vecUnknown(elemW, sig.signed);
            const lo = idx0 * elemW;
            const hi = lo + elemW - 1;
            let result = sliceVec(cur, hi, lo);
            if (idxExprs.length > 1) {
              const bitIdx = vecToInt(evalExpr(idxExprs[1], instPath, procId));
              if (bitIdx === null) return vecUnknown(1);
              result = sliceVec(result, bitIdx, bitIdx);
            }
            return result;
          }
          // Constant parameter array (e.g., package localparam COEFF[tap_cnt])
          const constArr = elab.instanceConstArrays[instPath]?.[baseTarget.name];
          if (constArr) {
            const idx = vecToInt(evalExpr(idxExprs[0], instPath, procId));
            if (idx === null || idx < 0 || idx >= constArr.length) {
              return vecUnknown(constArr[0]?.width ?? 32, constArr[0]?.signed ?? true);
            }
            let result = constArr[idx];
            if (idxExprs.length > 1) {
              const bitIdx = vecToInt(evalExpr(idxExprs[1], instPath, procId));
              if (bitIdx === null) return vecUnknown(1);
              result = sliceVec(result, bitIdx, bitIdx);
            }
            return result;
          }
        }
        const idxVal = vecToInt(evalExpr(expr.index, instPath, procId));
        const target = evalExpr(expr.target, instPath, procId);
        if (idxVal === null) return vecUnknown(1);
        return sliceVec(target, idxVal, idxVal);
      }
      case 'slice': {
        const target = evalExpr(expr.target, instPath, procId);
        const msb = vecToInt(evalExpr(expr.msb, instPath, procId));
        const lsb = vecToInt(evalExpr(expr.lsb, instPath, procId));
        if (msb === null || lsb === null) return vecUnknown(1);
        return sliceVec(target, msb, lsb);
      }
      case 'indexed_part': {
        const target = evalExpr(expr.target, instPath, procId);
        const base = vecToInt(evalExpr(expr.base, instPath, procId));
        const width = vecToInt(evalExpr(expr.width, instPath, procId));
        if (base === null || width === null || width <= 0) return vecUnknown(1);
        if (expr.dir === '+') return sliceVec(target, base + width - 1, base);
        return sliceVec(target, base, base - width + 1);
      }
      case 'concat':
        return concatVec(expr.items.map((it) => evalExpr(it, instPath, procId)));
      case 'array_lit':
        return expr.defaultExpr
          ? evalExpr(expr.defaultExpr, instPath, procId)
          : expr.items[0]
            ? evalExpr(expr.items[0], instPath, procId)
            : vecZero(1);
      case 'rep': {
        const cnt = vecToInt(evalExpr(expr.count, instPath, procId)) ?? 1;
        const inner = concatVec(expr.items.map((it) => evalExpr(it, instPath, procId)));
        return replicateVec(cnt, inner);
      }
      case 'unary':
        return vecUnaryOp(expr.op, evalExpr(expr.arg, instPath, procId));
      case 'binary':
        return vecBinaryOp(
          expr.op,
          evalExpr(expr.left, instPath, procId),
          evalExpr(expr.right, instPath, procId),
        );
      case 'inside': {
        const lhs = evalExpr(expr.expr, instPath, procId);
        const lhsInt = vecToInt(lhs);
        for (const item of expr.items) {
          if (item.kind === 'val') {
            const rhs = evalExpr(item.expr, instPath, procId);
            if (vecCaseMatch(lhs, rhs, 'casez')) return vecFromBits('1');
          } else {
            const loInt = vecToInt(evalExpr(item.lo, instPath, procId));
            const hiInt = vecToInt(evalExpr(item.hi, instPath, procId));
            if (lhsInt !== null && loInt !== null && hiInt !== null) {
              const minB = Math.min(loInt, hiInt);
              const maxB = Math.max(loInt, hiInt);
              if (lhsInt >= minB && lhsInt <= maxB) return vecFromBits('1');
            }
          }
        }
        return vecFromBits('0');
      }
      case 'ternary': {
        const cond = evalExpr(expr.cond, instPath, procId);
        return isTruthy(cond)
          ? evalExpr(expr.thenExpr, instPath, procId)
          : evalExpr(expr.elseExpr, instPath, procId);
      }
    }
  };

  // Apply inline variable initializers (`logic clk = 0;`, `real pi = 3.14;`, `buf_mem = '{default: '0};`)
  for (const sig of elab.signals) {
    if (sig.initExpr) {
      if (sig.kind === 'mem') {
        const mem = memState.get(sig.path);
        if (mem && sig.initExpr.kind === 'array_lit') {
          const defVal = sig.initExpr.defaultExpr
            ? resizeVec(evalExpr(sig.initExpr.defaultExpr, sig.instancePath), sig.width, sig.signed)
            : vecZero(sig.width, sig.signed);
          for (let i = 0; i < mem.length; i++) {
            const it = sig.initExpr.items[i];
            mem[i] = it ? resizeVec(evalExpr(it, sig.instancePath), sig.width, sig.signed) : defVal;
          }
          simState.set(sig.path, mem[0] ?? defVal);
        }
      } else if (sig.kind === 'real') {
        const rv = evalRealExpr(sig.initExpr, sig.instancePath);
        realState.set(sig.path, rv);
        simState.set(sig.path, vecFromInt(Math.trunc(rv), 32, true));
      } else {
        const v = evalExpr(sig.initExpr, sig.instancePath);
        simState.set(sig.path, resizeVec(v, sig.width, sig.signed));
      }
    }
  }

  // Build dependency fanout tables for fast delta-cycle scheduling
  const combDeps = new Map<string, ElaboratedProcess[]>();
  const edgeDeps = new Map<string, { proc: ElaboratedProcess; edge: SensitivityItem['edge'] }[]>();
  const bindingDeps = new Map<string, PortBinding[]>();

  for (const proc of elab.processes) {
    if (
      proc.kind === 'assign' ||
      proc.kind === 'always_comb' ||
      proc.kind === 'always_latch' ||
      proc.sensitivity === 'star'
    ) {
      for (const r of proc.reads) {
        const canon = resolveNet(r);
        let arr = combDeps.get(canon);
        if (!arr) {
          arr = [];
          combDeps.set(canon, arr);
        }
        if (!arr.includes(proc)) arr.push(proc);
      }
    } else if (Array.isArray(proc.sensitivity) && proc.sensitivity.length > 0) {
      for (const s of proc.sensitivity) {
        const sigPath = resolveNet(`${proc.instancePath}.${s.signal}`);
        let arr = edgeDeps.get(sigPath);
        if (!arr) {
          arr = [];
          edgeDeps.set(sigPath, arr);
        }
        arr.push({ proc, edge: s.edge });
      }
    }
  }

  for (const b of elab.portBindings) {
    for (const sp of b.srcSignalPaths) {
      const canon = resolveNet(sp);
      let arr = bindingDeps.get(canon);
      if (!arr) {
        arr = [];
        bindingDeps.set(canon, arr);
      }
      if (!arr.includes(b)) arr.push(b);
    }
  }

  // Recording structures for Time-Travel Trace
  const changes: Record<string, SignalChange[]> = {};
  for (const sig of elab.signals) {
    changes[sig.path] = [{ t: 0, v: simState.get(sig.path)!.bits }];
  }
  const processHitsMap = new Map<number, Set<string>>();
  const consoleLogs: ConsoleEntry[] = [];
  const fsmTransitions: Record<string, FsmTransitionEvent[]> = {};
  const fsmPrevState = new Map<string, string>();
  const fsmBySignalPath = new Map<string, (typeof elab.fsms)[number][]>();

  for (const fsm of elab.fsms) {
    fsmTransitions[fsm.id] = [];
    let arr = fsmBySignalPath.get(fsm.stateSignalPath);
    if (!arr) {
      arr = [];
      fsmBySignalPath.set(fsm.stateSignalPath, arr);
    }
    arr.push(fsm);
  }

  const recordProcessHit = (t: number, procId: string) => {
    let set = processHitsMap.get(t);
    if (!set) {
      set = new Set();
      processHitsMap.set(t, set);
    }
    set.add(procId);
  };

  const recordSignalAtTime = (sigPath: string, t: number, bits: string) => {
    const arr = changes[sigPath];
    if (!arr) return;
    const last = arr[arr.length - 1];
    if (last && last.t === t) {
      last.v = bits;
    } else if (!last || last.v !== bits) {
      arr.push({ t, v: bits });
    }
  };

  const activeProcs = new Set<ElaboratedProcess>();
  const activeBindings = new Set<PortBinding>();
  const activeThreads: CoroutineThread[] = [];
  const waitingThreads = new Set<CoroutineThread>();
  const waitingCondThreads = new Set<CoroutineThread>();
  const nbaQueue: PendingNba[] = [];
  const futureQueue: ScheduledWakeup[] = [];
  const postponedStrobes: { args: ExprAst[]; instPath: string; procId: string }[] = [];
  let activeMonitor: {
    args: ExprAst[];
    instPath: string;
    procId: string;
    lastText: string | null;
  } | null = null;
  let seqCounter = 1;
  let finishedByDirective = false;
  let eventsProcessed = 0;

  const mirrorAliases = (canon: string, val: LogicVec) => {
    const aliases = aliasesByCanon.get(canon);
    if (!aliases) return;
    for (const a of aliases) {
      simState.set(a, val);
      recordSignalAtTime(a, currentTime, val.bits);
    }
  };

  const scheduleFuture = (time: number, thread: CoroutineThread) => {
    futureQueue.push({ time, seq: seqCounter++, thread });
  };

  const triggerSignalChange = (sigPath: string, oldBits: string, newBits: string) => {
    if (oldBits === newBits) return;
    recordSignalAtTime(sigPath, currentTime, newBits);

    const oldLsb = oldBits[oldBits.length - 1];
    const newLsb = newBits[newBits.length - 1];
    const isPosedge = (oldLsb === '0' || oldLsb === 'X' || oldLsb === 'Z') && newLsb === '1';
    const isNegedge = (oldLsb === '1' || oldLsb === 'X' || oldLsb === 'Z') && newLsb === '0';

    const cList = combDeps.get(sigPath);
    if (cList) {
      for (const p of cList) activeProcs.add(p);
    }

    const eList = edgeDeps.get(sigPath);
    if (eList) {
      for (const item of eList) {
        if (
          item.edge === 'any' ||
          (item.edge === 'posedge' && isPosedge) ||
          (item.edge === 'negedge' && isNegedge)
        ) {
          activeProcs.add(item.proc);
        }
      }
    }

    const bList = bindingDeps.get(sigPath);
    if (bList) {
      for (const b of bList) activeBindings.add(b);
    }

    // Wake any coroutine waiting on `@(posedge/negedge sig)`
    for (const wt of Array.from(waitingThreads)) {
      if (wt.cancelled) {
        waitingThreads.delete(wt);
        continue;
      }
      if (!wt.waitingTriggers) continue;
      const matched = wt.waitingTriggers.triggers.some((tr) => {
        const p = resolveNet(`${wt.waitingTriggers!.instancePath}.${tr.signal}`);
        if (p !== sigPath) return false;
        if (tr.edge === 'posedge') return isPosedge;
        if (tr.edge === 'negedge') return isNegedge;
        return true;
      });
      if (matched) {
        waitingThreads.delete(wt);
        wt.waitingTriggers = undefined;
        activeThreads.push(wt);
      }
    }

    // Wake any coroutine waiting on `wait (cond)`
    for (const wt of Array.from(waitingCondThreads)) {
      if (wt.cancelled) {
        waitingCondThreads.delete(wt);
        continue;
      }
      if (!wt.waitingCond) continue;
      if (isTruthy(evalExpr(wt.waitingCond.cond, wt.waitingCond.instPath, wt.waitingCond.procId))) {
        waitingCondThreads.delete(wt);
        wt.waitingCond = undefined;
        activeThreads.push(wt);
      }
    }
  };

  const triggerNamedEvent = (evPath: string) => {
    const eList = edgeDeps.get(evPath);
    if (eList) {
      for (const item of eList) {
        if (item.edge === 'any') activeProcs.add(item.proc);
      }
    }
    for (const wt of Array.from(waitingThreads)) {
      if (wt.cancelled) {
        waitingThreads.delete(wt);
        continue;
      }
      if (!wt.waitingTriggers) continue;
      const matched = wt.waitingTriggers.triggers.some(
        (tr) => resolveNet(`${wt.waitingTriggers!.instancePath}.${tr.signal}`) === evPath,
      );
      if (matched) {
        waitingThreads.delete(wt);
        wt.waitingTriggers = undefined;
        activeThreads.push(wt);
      }
    }
  };

  const cancelThreadSubtree = (parent: CoroutineThread) => {
    if (!parent.activeChildren) return;
    for (const child of Array.from(parent.activeChildren)) {
      child.cancelled = true;
      waitingThreads.delete(child);
      waitingCondThreads.delete(child);
      child.waitingTriggers = undefined;
      child.waitingCond = undefined;
      cancelThreadSubtree(child);
    }
    parent.activeChildren.clear();
  };

  const commitWrite = (
    lv: LValueAst,
    val: LogicVec,
    instPath: string,
    blocking: boolean,
    procId?: string,
  ) => {
    if (lv.kind === 'concat') {
      // Slice RHS from MSB down across items
      const widths = lv.items.map((item) => {
        if (item.kind === 'id') return elab.signalMap[`${instPath}.${item.name}`]?.width ?? 1;
        return 1;
      });
      const totalW = widths.reduce((a, b) => a + b, 0);
      const resized = resizeVec(val, totalW, false);
      let cursor = totalW;
      lv.items.forEach((item, idx) => {
        const w = widths[idx];
        const part = sliceVec(resized, cursor - 1, cursor - w);
        commitWrite(item, part, instPath, blocking, procId);
        cursor -= w;
      });
      return;
    }

    if (lv.kind === 'id') {
      if (procId && hasLocalVar(procId, lv.name)) {
        const curLocal = getLocalVar(procId, lv.name)!;
        setLocalVar(procId, lv.name, resizeVec(val, curLocal.width, curLocal.signed));
        return;
      }
      const rawPath = `${instPath}.${lv.name}`;
      const sigPath = resolveNet(rawPath);
      const sig = elab.signalMap[sigPath] ?? elab.signalMap[rawPath];
      if (!sig) {
        if (procId) setLocalVar(procId, lv.name, val);
        return;
      }
      const nextVal = resizeVec(val, sig.width, sig.signed);
      if (multiDriverNets.has(sigPath) && blocking) {
        const drivers = netDrivers.get(sigPath)!;
        drivers.set(procId ?? rawPath, nextVal);
        const resolved = resolveLogicVecs(Array.from(drivers.values()), sig.width, sig.signed);
        const old = simState.get(sigPath)!;
        simState.set(sigPath, resolved);
        mirrorAliases(sigPath, resolved);
        triggerSignalChange(sigPath, old.bits, resolved.bits);
        return;
      }
      if (blocking) {
        const old = simState.get(sigPath)!;
        simState.set(sigPath, nextVal);
        mirrorAliases(sigPath, nextVal);
        triggerSignalChange(sigPath, old.bits, nextVal.bits);
      } else {
        nbaQueue.push({ signalPath: sigPath, value: nextVal });
      }
      return;
    }

    if (lv.kind === 'member') {
      const sigPath = resolveNet(`${instPath}.${lv.target}`);
      const sig = elab.signalMap[sigPath];
      const field = sig?.structFields?.find((f) => f.name === lv.field);
      const cur = simState.get(sigPath);
      if (sig && field && cur) {
        const updated = setSliceVec(cur, field.msb, field.lsb, val);
        if (blocking) {
          simState.set(sigPath, updated);
          mirrorAliases(sigPath, updated);
          triggerSignalChange(sigPath, cur.bits, updated.bits);
        } else {
          nbaQueue.push({ signalPath: sigPath, value: updated });
        }
        return;
      }
      // Interface port or child instance member write (e.g., `m_axis.valid <= 1'b1;`)
      const rawMember = `${instPath}.${lv.target}.${lv.field}`;
      const memberPath = resolveNet(rawMember);
      const memberSig = elab.signalMap[memberPath];
      if (!memberSig) return;
      const nextVal = resizeVec(val, memberSig.width, memberSig.signed);
      if (multiDriverNets.has(memberPath) && blocking) {
        const drivers = netDrivers.get(memberPath)!;
        drivers.set(procId ?? rawMember, nextVal);
        const resolved = resolveLogicVecs(
          Array.from(drivers.values()),
          memberSig.width,
          memberSig.signed,
        );
        const old = simState.get(memberPath)!;
        simState.set(memberPath, resolved);
        mirrorAliases(memberPath, resolved);
        triggerSignalChange(memberPath, old.bits, resolved.bits);
        return;
      }
      if (blocking) {
        const old = simState.get(memberPath)!;
        simState.set(memberPath, nextVal);
        mirrorAliases(memberPath, nextVal);
        triggerSignalChange(memberPath, old.bits, nextVal.bits);
      } else {
        nbaQueue.push({ signalPath: memberPath, value: nextVal });
      }
      return;
    }

    if (lv.kind === 'index' || lv.kind === 'multi_index') {
      const sigPath = `${instPath}.${lv.target}`;
      const sig = elab.signalMap[sigPath];
      const idxExprs = lv.kind === 'multi_index' ? lv.indices : [lv.index];
      const indices: number[] = [];
      for (const ie of idxExprs) {
        const iv = vecToInt(evalExpr(ie, instPath, procId));
        if (iv === null) return;
        indices.push(iv);
      }
      if (!sig) return;
      const mem = memState.get(sigPath);
      if (mem) {
        const flat = computeFlatMemIndex(sig.memDims, indices);
        if (flat >= 0 && flat < mem.length) {
          const nextVal = resizeVec(val, sig.width, sig.signed);
          if (blocking) {
            const oldElem = mem[flat];
            mem[flat] = nextVal;
            simState.set(sigPath, nextVal);
            if (oldElem.bits !== nextVal.bits) {
              triggerSignalChange(sigPath, '__mem__', nextVal.bits);
            }
          } else {
            nbaQueue.push({ signalPath: sigPath, value: nextVal, memIndex: flat });
          }
        }
        return;
      }
      const idx = indices[0];
      const cur = simState.get(sigPath)!;
      let updated: LogicVec;
      if (sig.packedDims && sig.packedDims.length >= 2) {
        const elemW = sig.packedDims.slice(1).reduce((a, b) => a * b, 1);
        if (indices.length > 1) {
          const bitPos = idx * elemW + indices[1];
          updated = setSliceVec(cur, bitPos, bitPos, val);
        } else {
          const lo = idx * elemW;
          updated = setSliceVec(cur, lo + elemW - 1, lo, val);
        }
      } else {
        updated = setSliceVec(cur, idx, idx, val);
      }
      if (blocking) {
        simState.set(sigPath, updated);
        triggerSignalChange(sigPath, cur.bits, updated.bits);
      } else {
        nbaQueue.push({ signalPath: sigPath, value: updated });
      }
      return;
    }

    if (lv.kind === 'slice' || lv.kind === 'indexed_part') {
      const sigPath = `${instPath}.${lv.target}`;
      const cur = simState.get(sigPath);
      if (!cur) return;
      let hi = 0;
      let lo = 0;
      if (lv.kind === 'slice') {
        hi = vecToInt(evalExpr(lv.msb, instPath, procId)) ?? 0;
        lo = vecToInt(evalExpr(lv.lsb, instPath, procId)) ?? 0;
      } else {
        const base = vecToInt(evalExpr(lv.base, instPath, procId)) ?? 0;
        const w = vecToInt(evalExpr(lv.width, instPath, procId)) ?? 1;
        hi = lv.dir === '+' ? base + w - 1 : base;
        lo = lv.dir === '+' ? base : base - w + 1;
      }
      const updated = setSliceVec(cur, hi, lo, val);
      if (blocking) {
        simState.set(sigPath, updated);
        triggerSignalChange(sigPath, cur.bits, updated.bits);
      } else {
        nbaQueue.push({ signalPath: sigPath, value: updated });
      }
    }
  };

  const formatDisplay = (args: ExprAst[], instPath: string, procId?: string): string => {
    if (args.length === 0) return '';
    const first = args[0];
    const argLabel = (arg: ExprAst, spec: string): string => {
      if (arg.kind === 'str') return arg.value;
      const v = evalExpr(arg, instPath, procId);
      if (spec === 's' && arg.kind === 'id') {
        const sig = elab.signalMap[`${instPath}.${arg.name}`];
        if (sig?.enumLabels?.[v.bits]) return sig.enumLabels[v.bits];
      }
      if (spec === 'h' || spec === 'x') return formatVec(v, 'hex');
      if (spec === 'b') return formatVec(v, 'bin');
      if (spec === 't') return String(vecToInt(v) ?? currentTime);
      if (spec === 'u') return formatVec(v, 'dec');
      return formatVec(v, v.signed ? 'signed' : 'dec');
    };

    if (first.kind === 'str') {
      let argIdx = 1;
      return first.value.replace(/%0?([dhxbtscuDHXBTSU])/g, (_m, sp: string) => {
        const arg = args[argIdx++];
        if (!arg) return '';
        return argLabel(arg, sp.toLowerCase());
      });
    }
    return args.map((a) => argLabel(a, 'd')).join(' ');
  };

  type CtrlFlow =
    | { kind: 'none' }
    | { kind: 'break' }
    | { kind: 'continue' }
    | { kind: 'return'; value?: LogicVec };

  const NONE_CTRL: CtrlFlow = { kind: 'none' };

  const execReadmem = (
    radix: 'hex' | 'bin',
    args: ExprAst[],
    instPath: string,
    procId?: string,
  ) => {
    if (args.length < 2) return;
    const fileArg = args[0];
    const memArg = args[1];
    if (fileArg.kind !== 'str' || memArg.kind !== 'id') return;
    const fileContent = rawFilesByName.get(fileArg.value);
    const sigPath = `${instPath}.${memArg.name}`;
    const mem = memState.get(sigPath);
    const sig = elab.signalMap[sigPath];
    if (!fileContent || !mem || !sig) return;

    const startAddr = args[2] ? (vecToInt(evalExpr(args[2], instPath, procId)) ?? 0) : 0;
    const endAddr = args[3]
      ? (vecToInt(evalExpr(args[3], instPath, procId)) ?? mem.length - 1)
      : mem.length - 1;

    const cleaned = fileContent.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    const tokens = cleaned.split(/\s+/).filter(Boolean);
    let addr = startAddr;
    let anyChanged = false;
    for (const tok of tokens) {
      if (tok.startsWith('@')) {
        const parsedAddr = Number.parseInt(tok.slice(1), 16);
        if (!Number.isNaN(parsedAddr)) addr = parsedAddr;
        continue;
      }
      if (addr > endAddr || addr >= mem.length) break;
      const lit = parseSvLiteral(`${sig.width}'${radix === 'hex' ? 'h' : 'b'}${tok}`);
      const nextVal = resizeVec(lit, sig.width, sig.signed);
      if (addr >= 0) {
        mem[addr] = nextVal;
        anyChanged = true;
      }
      addr++;
    }
    if (anyChanged) {
      simState.set(sigPath, mem[0] ?? vecZero(sig.width, sig.signed));
      triggerSignalChange(sigPath, '__mem__', simState.get(sigPath)!.bits);
    }
  };

  // Synchronous statement executor for always_ff / always_comb / functions
  const execStmtSync = (stmt: StmtAst, instPath: string, procId: string): CtrlFlow => {
    switch (stmt.kind) {
      case 'empty':
        return NONE_CTRL;
      case 'break':
        return { kind: 'break' };
      case 'continue':
        return { kind: 'continue' };
      case 'return':
        return {
          kind: 'return',
          value: stmt.expr ? evalExpr(stmt.expr, instPath, procId) : undefined,
        };
      case 'trigger_event':
        triggerNamedEvent(resolveNet(`${instPath}.${stmt.name}`));
        return NONE_CTRL;
      case 'block': {
        for (const s of stmt.stmts) {
          const c = execStmtSync(s, instPath, procId);
          if (c.kind !== 'none') return c;
        }
        return NONE_CTRL;
      }
      case 'assign': {
        const rhsVal = evalExpr(stmt.rhs, instPath, procId);
        commitWrite(stmt.lhs, rhsVal, instPath, stmt.blocking, procId);
        return NONE_CTRL;
      }
      case 'if': {
        const c = evalExpr(stmt.cond, instPath, procId);
        if (isTruthy(c)) return execStmtSync(stmt.thenBranch, instPath, procId);
        if (stmt.elseBranch) return execStmtSync(stmt.elseBranch, instPath, procId);
        return NONE_CTRL;
      }
      case 'assert': {
        const c = evalExpr(stmt.cond, instPath, procId);
        if (isTruthy(c)) {
          if (stmt.thenBranch) return execStmtSync(stmt.thenBranch, instPath, procId);
        } else if (stmt.elseBranch) {
          return execStmtSync(stmt.elseBranch, instPath, procId);
        } else {
          consoleLogs.push({
            t: currentTime,
            text: `Assertion failed at t=${currentTime}`,
            level: 'warn',
          });
        }
        return NONE_CTRL;
      }
      case 'case': {
        const sel = evalExpr(stmt.expr, instPath, procId);
        for (const arm of stmt.arms) {
          if (
            arm.exprs.some((ae) => vecCaseMatch(sel, evalExpr(ae, instPath, procId), stmt.mode))
          ) {
            return execStmtSync(arm.stmt, instPath, procId);
          }
        }
        if (stmt.defaultStmt) return execStmtSync(stmt.defaultStmt, instPath, procId);
        return NONE_CTRL;
      }
      case 'for': {
        if (stmt.init) execStmtSync(stmt.init, instPath, procId);
        let iter = 0;
        while (iter++ < 1024) {
          if (stmt.cond && !isTruthy(evalExpr(stmt.cond, instPath, procId))) break;
          const c = execStmtSync(stmt.body, instPath, procId);
          if (c.kind === 'return') return c;
          if (c.kind === 'break') break;
          if (stmt.step) execStmtSync(stmt.step, instPath, procId);
        }
        return NONE_CTRL;
      }
      case 'repeat': {
        const n = Math.min(
          1024,
          Math.max(0, vecToInt(evalExpr(stmt.count, instPath, procId)) ?? 0),
        );
        for (let i = 0; i < n; i++) {
          const c = execStmtSync(stmt.body, instPath, procId);
          if (c.kind === 'return') return c;
          if (c.kind === 'break') break;
        }
        return NONE_CTRL;
      }
      case 'while': {
        let iter = 0;
        while (iter++ < 1024 && isTruthy(evalExpr(stmt.cond, instPath, procId))) {
          const c = execStmtSync(stmt.body, instPath, procId);
          if (c.kind === 'return') return c;
          if (c.kind === 'break') break;
        }
        return NONE_CTRL;
      }
      case 'do_while': {
        let iter = 0;
        do {
          const c = execStmtSync(stmt.body, instPath, procId);
          if (c.kind === 'return') return c;
          if (c.kind === 'break') break;
        } while (++iter < 1024 && isTruthy(evalExpr(stmt.cond, instPath, procId)));
        return NONE_CTRL;
      }
      case 'call': {
        const tk = elab.instanceTasks[instPath]?.[stmt.name];
        if (tk) {
          const frame = new Map<string, LogicVec>();
          tk.args.forEach((argDef, idx) => {
            const argW = argDef.range
              ? Math.max(
                  1,
                  Math.abs(
                    (vecToInt(evalExpr(argDef.range.msb, instPath, procId)) ?? 0) -
                      (vecToInt(evalExpr(argDef.range.lsb, instPath, procId)) ?? 0),
                  ) + 1,
                )
              : (argDef.defaultWidth ?? 32);
            const val = stmt.args[idx]
              ? evalExpr(stmt.args[idx], instPath, procId)
              : vecZero(argW, argDef.signed);
            frame.set(argDef.name, resizeVec(val, argW, argDef.signed));
          });
          for (const ld of tk.localDecls) {
            const lw = ld.range
              ? Math.max(
                  1,
                  Math.abs(
                    (vecToInt(evalExpr(ld.range.msb, instPath, procId)) ?? 0) -
                      (vecToInt(evalExpr(ld.range.lsb, instPath, procId)) ?? 0),
                  ) + 1,
                )
              : ld.kind === 'int'
                ? 32
                : 1;
            frame.set(ld.name, vecZero(lw, ld.signed));
          }
          pushLocalFrame(procId, frame);
          execStmtSync(tk.body, instPath, procId);
          const outFrame = popLocalFrame(procId);
          tk.args.forEach((argDef, idx) => {
            if (argDef.direction !== 'input' && stmt.args[idx]?.kind === 'id' && outFrame) {
              const outVal = outFrame.get(argDef.name);
              if (outVal) {
                commitWrite(
                  { kind: 'id', name: stmt.args[idx].name },
                  outVal,
                  instPath,
                  true,
                  procId,
                );
              }
            }
          });
        } else if (elab.instanceFunctions[instPath]?.[stmt.name]) {
          evalExpr({ kind: 'call', name: stmt.name, args: stmt.args }, instPath, procId);
        }
        return NONE_CTRL;
      }
      case 'sys': {
        if (stmt.name === '$readmemh') {
          execReadmem('hex', stmt.args, instPath, procId);
        } else if (stmt.name === '$readmemb') {
          execReadmem('bin', stmt.args, instPath, procId);
        } else if (
          stmt.name === '$fdisplay' ||
          stmt.name === '$fwrite' ||
          stmt.name === '$fstrobe'
        ) {
          if (stmt.args.length >= 2) {
            const fd = vecToInt(evalExpr(stmt.args[0], instPath, procId)) ?? 0;
            const text = formatDisplay(stmt.args.slice(1), instPath, procId);
            writeVirtualFile(fd, text, stmt.name !== '$fwrite');
          }
        } else if (stmt.name === '$fclose') {
          if (stmt.args.length >= 1) {
            const fd = vecToInt(evalExpr(stmt.args[0], instPath, procId)) ?? 0;
            closeVirtualFile(fd);
          }
        } else if (stmt.name === '$dumpfile') {
          const fArg = stmt.args[0];
          if (fArg && fArg.kind === 'str' && fArg.value.trim()) {
            dumpfileName = fArg.value.trim();
          }
        } else if (stmt.name === '$dumpvars') {
          if (!dumpfileName) dumpfileName = 'dump.vcd';
        } else if (stmt.name === '$display' || stmt.name === '$write' || stmt.name === '$info') {
          consoleLogs.push({
            t: currentTime,
            text: formatDisplay(stmt.args, instPath, procId),
            level: 'info',
          });
        } else if (stmt.name === '$strobe') {
          postponedStrobes.push({ args: stmt.args, instPath, procId });
        } else if (stmt.name === '$monitor') {
          activeMonitor = { args: stmt.args, instPath, procId, lastText: null };
        } else if (stmt.name === '$warning' || stmt.name === '$error') {
          consoleLogs.push({
            t: currentTime,
            text: `${stmt.name}: ${formatDisplay(stmt.args, instPath, procId)}`,
            level: 'warn',
          });
        } else if (stmt.name === '$fatal') {
          const msgArgs = stmt.args.length > 1 ? stmt.args.slice(1) : stmt.args;
          finishedByDirective = true;
          consoleLogs.push({
            t: currentTime,
            text: `$fatal: ${formatDisplay(msgArgs, instPath, procId)}`,
            level: 'warn',
          });
        } else if (stmt.name === '$finish' || stmt.name === '$stop') {
          finishedByDirective = true;
          consoleLogs.push({
            t: currentTime,
            text: `${stmt.name} called at t=${currentTime}`,
            level: 'finish',
          });
        }
        return NONE_CTRL;
      }
      default:
        return NONE_CTRL;
    }
  };

  // Coroutine statement executor for initial & behavioral `always #delay ...`
  function* execStmtGen(
    stmt: StmtAst,
    instPath: string,
    procId: string,
  ): Generator<SuspendRequest, CtrlFlow, void> {
    switch (stmt.kind) {
      case 'empty':
        return NONE_CTRL;
      case 'break':
        return { kind: 'break' };
      case 'continue':
        return { kind: 'continue' };
      case 'return':
        return {
          kind: 'return',
          value: stmt.expr ? evalExpr(stmt.expr, instPath, procId) : undefined,
        };
      case 'trigger_event':
        triggerNamedEvent(resolveNet(`${instPath}.${stmt.name}`));
        return NONE_CTRL;
      case 'block': {
        for (const s of stmt.stmts) {
          const c = yield* execStmtGen(s, instPath, procId);
          if (c.kind !== 'none') return c;
        }
        return NONE_CTRL;
      }
      case 'fork': {
        yield {
          kind: 'fork',
          mode: stmt.mode,
          stmts: stmt.stmts,
          instPath,
          procId,
        };
        return NONE_CTRL;
      }
      case 'delay': {
        const rawDt = Math.max(0, evalRealExpr(stmt.delay, instPath, procId));
        const unitNs = elab.instanceTimeUnits[instPath] ?? 1;
        yield { kind: 'delay', dt: rawDt * unitNs };
        if (stmt.stmt) return yield* execStmtGen(stmt.stmt, instPath, procId);
        return NONE_CTRL;
      }
      case 'event': {
        yield { kind: 'wait_edge', instancePath: instPath, triggers: stmt.triggers };
        if (stmt.stmt) return yield* execStmtGen(stmt.stmt, instPath, procId);
        return NONE_CTRL;
      }
      case 'wait': {
        if (!isTruthy(evalExpr(stmt.cond, instPath, procId))) {
          yield { kind: 'wait_cond', cond: stmt.cond, instPath, procId };
        }
        if (stmt.stmt) return yield* execStmtGen(stmt.stmt, instPath, procId);
        return NONE_CTRL;
      }
      case 'wait_fork': {
        yield { kind: 'wait_fork' };
        return NONE_CTRL;
      }
      case 'disable_fork': {
        yield { kind: 'disable_fork' };
        return NONE_CTRL;
      }
      case 'assign': {
        if (stmt.delay) {
          const rhsSnap = evalExpr(stmt.rhs, instPath, procId);
          const rawDt = Math.max(0, evalRealExpr(stmt.delay, instPath, procId));
          const unitNs = elab.instanceTimeUnits[instPath] ?? 1;
          yield { kind: 'delay', dt: rawDt * unitNs };
          commitWrite(stmt.lhs, rhsSnap, instPath, stmt.blocking, procId);
        } else {
          const rhsVal = evalExpr(stmt.rhs, instPath, procId);
          commitWrite(stmt.lhs, rhsVal, instPath, stmt.blocking, procId);
        }
        return NONE_CTRL;
      }
      case 'if': {
        if (isTruthy(evalExpr(stmt.cond, instPath, procId))) {
          return yield* execStmtGen(stmt.thenBranch, instPath, procId);
        } else if (stmt.elseBranch) {
          return yield* execStmtGen(stmt.elseBranch, instPath, procId);
        }
        return NONE_CTRL;
      }
      case 'assert': {
        if (isTruthy(evalExpr(stmt.cond, instPath, procId))) {
          if (stmt.thenBranch) return yield* execStmtGen(stmt.thenBranch, instPath, procId);
        } else if (stmt.elseBranch) {
          return yield* execStmtGen(stmt.elseBranch, instPath, procId);
        } else {
          consoleLogs.push({
            t: currentTime,
            text: `Assertion failed at t=${currentTime}`,
            level: 'warn',
          });
        }
        return NONE_CTRL;
      }
      case 'case': {
        const sel = evalExpr(stmt.expr, instPath, procId);
        for (const arm of stmt.arms) {
          if (
            arm.exprs.some((ae) => vecCaseMatch(sel, evalExpr(ae, instPath, procId), stmt.mode))
          ) {
            return yield* execStmtGen(arm.stmt, instPath, procId);
          }
        }
        if (stmt.defaultStmt) return yield* execStmtGen(stmt.defaultStmt, instPath, procId);
        return NONE_CTRL;
      }
      case 'forever': {
        let guard = 0;
        while (guard++ < maxEvents) {
          const c = yield* execStmtGen(stmt.body, instPath, procId);
          if (c.kind === 'return') return c;
          if (c.kind === 'break') break;
        }
        return NONE_CTRL;
      }
      case 'repeat': {
        const n = Math.max(0, vecToInt(evalExpr(stmt.count, instPath, procId)) ?? 0);
        for (let i = 0; i < n; i++) {
          const c = yield* execStmtGen(stmt.body, instPath, procId);
          if (c.kind === 'return') return c;
          if (c.kind === 'break') break;
        }
        return NONE_CTRL;
      }
      case 'while': {
        let guard = 0;
        while (guard++ < maxEvents && isTruthy(evalExpr(stmt.cond, instPath, procId))) {
          const c = yield* execStmtGen(stmt.body, instPath, procId);
          if (c.kind === 'return') return c;
          if (c.kind === 'break') break;
        }
        return NONE_CTRL;
      }
      case 'do_while': {
        let guard = 0;
        do {
          const c = yield* execStmtGen(stmt.body, instPath, procId);
          if (c.kind === 'return') return c;
          if (c.kind === 'break') break;
        } while (++guard < maxEvents && isTruthy(evalExpr(stmt.cond, instPath, procId)));
        return NONE_CTRL;
      }
      case 'for': {
        if (stmt.init) yield* execStmtGen(stmt.init, instPath, procId);
        let guard = 0;
        while (guard++ < maxEvents) {
          if (stmt.cond && !isTruthy(evalExpr(stmt.cond, instPath, procId))) break;
          const c = yield* execStmtGen(stmt.body, instPath, procId);
          if (c.kind === 'return') return c;
          if (c.kind === 'break') break;
          if (stmt.step) yield* execStmtGen(stmt.step, instPath, procId);
        }
        return NONE_CTRL;
      }
      case 'call': {
        const tk = elab.instanceTasks[instPath]?.[stmt.name];
        if (tk) {
          const frame = new Map<string, LogicVec>();
          tk.args.forEach((argDef, idx) => {
            const argW = argDef.range
              ? Math.max(
                  1,
                  Math.abs(
                    (vecToInt(evalExpr(argDef.range.msb, instPath, procId)) ?? 0) -
                      (vecToInt(evalExpr(argDef.range.lsb, instPath, procId)) ?? 0),
                  ) + 1,
                )
              : (argDef.defaultWidth ?? 32);
            const val = stmt.args[idx]
              ? evalExpr(stmt.args[idx], instPath, procId)
              : vecZero(argW, argDef.signed);
            frame.set(argDef.name, resizeVec(val, argW, argDef.signed));
          });
          for (const ld of tk.localDecls) {
            const lw = ld.range
              ? Math.max(
                  1,
                  Math.abs(
                    (vecToInt(evalExpr(ld.range.msb, instPath, procId)) ?? 0) -
                      (vecToInt(evalExpr(ld.range.lsb, instPath, procId)) ?? 0),
                  ) + 1,
                )
              : ld.kind === 'int'
                ? 32
                : 1;
            frame.set(ld.name, vecZero(lw, ld.signed));
          }
          pushLocalFrame(procId, frame);
          yield* execStmtGen(tk.body, instPath, procId);
          const outFrame = popLocalFrame(procId);
          tk.args.forEach((argDef, idx) => {
            if (argDef.direction !== 'input' && stmt.args[idx]?.kind === 'id' && outFrame) {
              const outVal = outFrame.get(argDef.name);
              if (outVal) {
                commitWrite(
                  { kind: 'id', name: stmt.args[idx].name },
                  outVal,
                  instPath,
                  true,
                  procId,
                );
              }
            }
          });
        } else if (elab.instanceFunctions[instPath]?.[stmt.name]) {
          evalExpr({ kind: 'call', name: stmt.name, args: stmt.args }, instPath, procId);
        }
        return NONE_CTRL;
      }
      case 'sys': {
        if (stmt.name === '$readmemh') {
          execReadmem('hex', stmt.args, instPath, procId);
        } else if (stmt.name === '$readmemb') {
          execReadmem('bin', stmt.args, instPath, procId);
        } else if (
          stmt.name === '$fdisplay' ||
          stmt.name === '$fwrite' ||
          stmt.name === '$fstrobe'
        ) {
          if (stmt.args.length >= 2) {
            const fd = vecToInt(evalExpr(stmt.args[0], instPath, procId)) ?? 0;
            const text = formatDisplay(stmt.args.slice(1), instPath, procId);
            writeVirtualFile(fd, text, stmt.name !== '$fwrite');
          }
        } else if (stmt.name === '$fclose') {
          if (stmt.args.length >= 1) {
            const fd = vecToInt(evalExpr(stmt.args[0], instPath, procId)) ?? 0;
            closeVirtualFile(fd);
          }
        } else if (stmt.name === '$dumpfile') {
          const fArg = stmt.args[0];
          if (fArg && fArg.kind === 'str' && fArg.value.trim()) {
            dumpfileName = fArg.value.trim();
          }
        } else if (stmt.name === '$dumpvars') {
          if (!dumpfileName) dumpfileName = 'dump.vcd';
        } else if (stmt.name === '$display' || stmt.name === '$write' || stmt.name === '$info') {
          consoleLogs.push({
            t: currentTime,
            text: formatDisplay(stmt.args, instPath, procId),
            level: 'info',
          });
        } else if (stmt.name === '$strobe') {
          postponedStrobes.push({ args: stmt.args, instPath, procId });
        } else if (stmt.name === '$monitor') {
          activeMonitor = { args: stmt.args, instPath, procId, lastText: null };
        } else if (stmt.name === '$warning' || stmt.name === '$error') {
          consoleLogs.push({
            t: currentTime,
            text: `${stmt.name}: ${formatDisplay(stmt.args, instPath, procId)}`,
            level: 'warn',
          });
        } else if (stmt.name === '$fatal') {
          const msgArgs = stmt.args.length > 1 ? stmt.args.slice(1) : stmt.args;
          finishedByDirective = true;
          consoleLogs.push({
            t: currentTime,
            text: `$fatal: ${formatDisplay(msgArgs, instPath, procId)}`,
            level: 'warn',
          });
          yield { kind: 'finish' };
        } else if (stmt.name === '$finish' || stmt.name === '$stop') {
          finishedByDirective = true;
          consoleLogs.push({
            t: currentTime,
            text: `${stmt.name} called at t=${currentTime}`,
            level: 'finish',
          });
          yield { kind: 'finish' };
        }
        return NONE_CTRL;
      }
    }
  }

  function* alwaysLoopGen(proc: ElaboratedProcess): Generator<SuspendRequest, void, void> {
    let guard = 0;
    while (guard++ < maxEvents && proc.astProcess) {
      yield* execStmtGen(proc.astProcess.body, proc.instancePath, proc.id);
    }
  }

  // Schedule initial evaluations at t=0
  for (const b of elab.portBindings) activeBindings.add(b);
  for (const proc of elab.processes) {
    if (proc.kind === 'initial' && proc.astProcess) {
      activeThreads.push({
        proc,
        gen: execStmtGen(proc.astProcess.body, proc.instancePath, proc.id),
      });
    } else if (proc.kind === 'always' && proc.sensitivity === 'none' && proc.astProcess) {
      // Procedural `always #5 clk = ~clk;`
      activeThreads.push({
        proc,
        gen: alwaysLoopGen(proc),
      });
    } else if (
      proc.kind === 'assign' ||
      proc.kind === 'always_comb' ||
      proc.kind === 'always_latch' ||
      proc.sensitivity === 'star'
    ) {
      activeProcs.add(proc);
    }
  }

  // Also check async reset level for `always_ff @(posedge clk or negedge rst_n)` at t=0
  for (const proc of elab.processes) {
    if (proc.kind === 'always_ff' && Array.isArray(proc.sensitivity)) {
      const hasResetEdge = proc.sensitivity.some((s) => {
        const sigPath = `${proc.instancePath}.${s.signal}`;
        const cur = simState.get(sigPath);
        if (!cur) return false;
        const lsb = cur.bits[cur.bits.length - 1];
        return (
          (s.edge === 'negedge' && lsb === '0') ||
          (s.edge === 'posedge' && /rst/i.test(s.signal) && lsb === '1')
        );
      });
      if (hasResetEdge) activeProcs.add(proc);
    }
  }

  const checkFsmTransitionsAtTime = (t: number) => {
    for (const fsm of elab.fsms) {
      const curBits = simState.get(fsm.stateSignalPath)?.bits;
      if (!curBits) continue;
      const stateNode = fsm.states.find((s) => s.bits === curBits);
      const label = stateNode?.label ?? curBits;
      const prev = fsmPrevState.get(fsm.id);
      if (prev === undefined) {
        fsmPrevState.set(fsm.id, label);
      } else if (prev !== label) {
        fsmTransitions[fsm.id].push({ t, from: prev, to: label });
        fsmPrevState.set(fsm.id, label);
      }
    }
  };

  let hitEventGuard = false;
  let hitDeltaGuard = false;

  // Main IEEE 1364 Stratified Event Loop
  while (!finishedByDirective) {
    let deltaCount = 0;

    while (
      !finishedByDirective &&
      (activeBindings.size > 0 ||
        activeProcs.size > 0 ||
        activeThreads.length > 0 ||
        nbaQueue.length > 0)
    ) {
      if (++deltaCount > maxDeltaPerTime) {
        hitDeltaGuard = true;
        activeBindings.clear();
        activeProcs.clear();
        activeThreads.length = 0;
        nbaQueue.length = 0;
        break;
      }
      if (eventsProcessed >= maxEvents) {
        hitEventGuard = true;
        break;
      }

      // 1. Active Region: port bindings, combinational/edge processes, and active coroutines
      if (activeBindings.size > 0) {
        const batch = Array.from(activeBindings);
        activeBindings.clear();
        for (const b of batch) {
          eventsProcessed++;
          if (b.dstLValue) {
            const v = evalExpr(b.srcExpr, b.srcInstancePath);
            commitWrite(b.dstLValue, v, b.dstInstancePath, true);
            continue;
          }
          const dstPath = resolveNet(b.dstSignalPath);
          const dstSig = elab.signalMap[dstPath];
          if (!dstSig) continue;
          const v = resizeVec(evalExpr(b.srcExpr, b.srcInstancePath), dstSig.width, dstSig.signed);
          const old = simState.get(dstPath)!;
          if (old.bits !== v.bits) {
            simState.set(dstPath, v);
            mirrorAliases(dstPath, v);
            triggerSignalChange(dstPath, old.bits, v.bits);
          }
        }
        continue;
      }

      if (activeThreads.length > 0) {
        const th = activeThreads.shift()!;
        if (th.cancelled) continue;
        eventsProcessed++;
        recordProcessHit(currentTime, th.proc.id);
        const step = th.gen.next();
        if (step.done) {
          if (th.parentThread?.activeChildren) {
            th.parentThread.activeChildren.delete(th);
            if (
              th.parentThread.waitingForForkChildren &&
              th.parentThread.activeChildren.size === 0 &&
              !th.parentThread.cancelled
            ) {
              th.parentThread.waitingForForkChildren = false;
              activeThreads.push(th.parentThread);
            }
          }
          if (th.forkGroup) {
            th.forkGroup.remaining--;
            if (
              !th.forkGroup.parentWoken &&
              !th.forkGroup.parent.cancelled &&
              (th.forkGroup.mode === 'join_any' || th.forkGroup.remaining === 0)
            ) {
              th.forkGroup.parentWoken = true;
              activeThreads.push(th.forkGroup.parent);
            }
          }
        } else if (step.value) {
          const req = step.value;
          if (req.kind === 'delay') {
            if (req.dt === 0) {
              activeThreads.push(th);
            } else if (currentTime + req.dt <= maxTime) {
              scheduleFuture(currentTime + req.dt, th);
            }
          } else if (req.kind === 'wait_edge') {
            th.waitingTriggers = { instancePath: req.instancePath, triggers: req.triggers };
            waitingThreads.add(th);
          } else if (req.kind === 'wait_cond') {
            if (isTruthy(evalExpr(req.cond, req.instPath, req.procId))) {
              activeThreads.push(th);
            } else {
              th.waitingCond = { cond: req.cond, instPath: req.instPath, procId: req.procId };
              waitingCondThreads.add(th);
            }
          } else if (req.kind === 'wait_fork') {
            if (!th.activeChildren || th.activeChildren.size === 0) {
              activeThreads.push(th);
            } else {
              th.waitingForForkChildren = true;
            }
          } else if (req.kind === 'disable_fork') {
            cancelThreadSubtree(th);
            activeThreads.push(th);
          } else if (req.kind === 'fork') {
            if (req.stmts.length === 0) {
              activeThreads.push(th);
            } else {
              if (!th.activeChildren) th.activeChildren = new Set();
              const group: ForkGroup = {
                mode: req.mode,
                remaining: req.stmts.length,
                parent: th,
                parentWoken: req.mode === 'join_none',
              };
              if (req.mode === 'join_none') {
                activeThreads.push(th);
              }
              for (const childStmt of req.stmts) {
                const childThread: CoroutineThread = {
                  proc: th.proc,
                  gen: execStmtGen(childStmt, req.instPath, req.procId),
                  parentThread: th,
                  forkGroup: group,
                };
                th.activeChildren.add(childThread);
                activeThreads.push(childThread);
              }
            }
          } else if (req.kind === 'finish') {
            finishedByDirective = true;
          }
        }
        continue;
      }

      if (activeProcs.size > 0) {
        const batch = Array.from(activeProcs);
        activeProcs.clear();
        for (const proc of batch) {
          eventsProcessed++;
          recordProcessHit(currentTime, proc.id);
          if (proc.kind === 'assign' && proc.astAssign) {
            const v = evalExpr(proc.astAssign.rhs, proc.instancePath, proc.id);
            commitWrite(proc.astAssign.lhs, v, proc.instancePath, true, proc.id);
          } else if (proc.astProcess) {
            execStmtSync(proc.astProcess.body, proc.instancePath, proc.id);
          }
        }
        continue;
      }

      // 2. NBA Region: commit all non-blocking assignments simultaneously
      if (nbaQueue.length > 0) {
        const batch = nbaQueue.splice(0, nbaQueue.length);
        for (const item of batch) {
          eventsProcessed++;
          if (item.memIndex !== undefined) {
            const mem = memState.get(item.signalPath);
            if (mem && item.memIndex >= 0 && item.memIndex < mem.length) {
              const oldElem = mem[item.memIndex];
              mem[item.memIndex] = item.value;
              simState.set(item.signalPath, item.value);
              if (oldElem.bits !== item.value.bits) {
                triggerSignalChange(item.signalPath, '__mem__', item.value.bits);
              }
            }
            continue;
          }
          const old = simState.get(item.signalPath)!;
          simState.set(item.signalPath, item.value);
          mirrorAliases(item.signalPath, item.value);
          triggerSignalChange(item.signalPath, old.bits, item.value.bits);
        }
      }
    }

    // 3. Postponed Region: flush $strobe calls and check $monitor after Active + NBA settle
    if (postponedStrobes.length > 0) {
      const strobes = postponedStrobes.splice(0, postponedStrobes.length);
      for (const st of strobes) {
        consoleLogs.push({
          t: currentTime,
          text: formatDisplay(st.args, st.instPath, st.procId),
          level: 'info',
        });
      }
    }
    if (activeMonitor) {
      const monText = formatDisplay(
        activeMonitor.args,
        activeMonitor.instPath,
        activeMonitor.procId,
      );
      if (monText !== activeMonitor.lastText) {
        activeMonitor.lastText = monText;
        consoleLogs.push({
          t: currentTime,
          text: monText,
          level: 'info',
        });
      }
    }

    // End of current timestamp t: record FSM state transition if state changed
    checkFsmTransitionsAtTime(currentTime);

    if (finishedByDirective || hitEventGuard || futureQueue.length === 0) {
      break;
    }

    // Advance simulation clock to next scheduled event timestamp
    futureQueue.sort((a, b) => a.time - b.time || a.seq - b.seq);
    while (futureQueue.length > 0 && futureQueue[0].thread.cancelled) {
      futureQueue.shift();
    }
    if (futureQueue.length === 0) break;
    const nextTime = futureQueue[0].time;
    if (nextTime > maxTime) break;
    currentTime = nextTime;
    while (futureQueue.length > 0 && futureQueue[0].time === currentTime) {
      const woken = futureQueue.shift()!;
      if (!woken.thread.cancelled) activeThreads.push(woken.thread);
    }
  }

  // Execute IEEE 1800 `final` blocks synchronously at end of simulation
  for (const proc of elab.processes) {
    if (proc.kind === 'final' && proc.astProcess) {
      recordProcessHit(currentTime, proc.id);
      execStmtSync(proc.astProcess.body, proc.instancePath, proc.id);
    }
  }

  if (hitDeltaGuard) {
    diagnostics.push({
      severity: 'warning',
      message: `同一時刻でのデルタサイクル上限 (${maxDeltaPerTime}) に到達したため、ゼロ遅延ループ保護が作動しました。`,
    });
  }
  if (hitEventGuard) {
    diagnostics.push({
      severity: 'warning',
      message: `イベント実行上限 (${maxEvents}) に到達したため、シミュレーションを安全に停止しました。`,
    });
  }

  // Collect sorted unique timestamps across all signals, hits, and console logs
  const tsSet = new Set<number>([0, currentTime]);
  for (const list of Object.values(changes)) {
    for (const c of list) tsSet.add(c.t);
  }
  for (const t of processHitsMap.keys()) tsSet.add(t);
  const timestamps = Array.from(tsSet).sort((a, b) => a - b);

  const processHits: Record<number, string[]> = {};
  for (const [t, set] of processHitsMap.entries()) {
    processHits[t] = Array.from(set);
  }

  const traceSignals: TraceSignalMeta[] = elab.signals.map((s) => ({
    path: s.path,
    name: s.name,
    instancePath: s.instancePath,
    width: s.width,
    signed: s.signed,
    kind: s.kind,
    enumLabels: s.enumLabels,
  }));

  const trace: SimTrace = {
    topModule: elab.topModule,
    endTime: currentTime,
    timescale: elab.timescale,
    timestamps,
    signals: traceSignals,
    changes,
    processHits,
    fsmTransitions,
    console: consoleLogs,
  };

  // Assemble virtual output files ($fopen/$fdisplay/$fwrite and $dumpfile VCD)
  const outputFiles: SimOutputFile[] = [];
  for (const fname of virtualOutputOrder) {
    const content = (virtualFileBuffers.get(fname) ?? []).join('');
    let lineCount = 0;
    if (content.length > 0) {
      lineCount = 1;
      for (let i = 0; i < content.length; i++) {
        if (content.charCodeAt(i) === 10) lineCount++;
      }
      if (content.endsWith('\n')) lineCount = Math.max(0, lineCount - 1);
    }
    outputFiles.push({
      name: fname,
      content,
      kind: /\.vcd$/i.test(fname) ? 'vcd' : 'text',
      lineCount,
      byteSize: content.length,
    });
  }
  if (dumpfileName) {
    const vcdContent = exportVcd(trace);
    let lineCount = 1;
    for (let i = 0; i < vcdContent.length; i++) {
      if (vcdContent.charCodeAt(i) === 10) lineCount++;
    }
    outputFiles.push({
      name: dumpfileName,
      content: vcdContent,
      kind: 'vcd',
      lineCount,
      byteSize: vcdContent.length,
    });
  }
  if (outputFiles.length > 0) {
    trace.outputFiles = outputFiles;
  }

  return {
    ok: true,
    diagnostics,
    elaborated: elab,
    trace,
    stats: {
      eventsProcessed,
      elapsedMs: performance.now() - startWall,
      finishedByDirective,
    },
  };
}

/**
 * Binary-search signal value at timestamp `t` (O(log N)).
 */
export function sampleSignalAtTime(
  list: SignalChange[] | undefined,
  t: number,
  width: number,
): { value: string; changedAtT: boolean } {
  if (!list || list.length === 0) {
    return { value: 'X'.repeat(width), changedAtT: false };
  }
  let lo = 0;
  let hi = list.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].t <= t) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const hit = list[ans];
  return {
    value: hit.v,
    changedAtT: hit.t === t && ans > 0,
  };
}

export function sampleAtTime(
  trace: SimTrace,
  t: number,
  elaborated?: ElaboratedDesign | null,
): TimeSnapshot {
  const values: Record<string, string> = {};
  const changedSignals = new Set<string>();

  for (const sig of trace.signals) {
    const sampled = sampleSignalAtTime(trace.changes[sig.path], t, sig.width);
    values[sig.path] = sampled.value;
    if (sampled.changedAtT) changedSignals.add(sig.path);
  }

  const firedProcesses = new Set<string>(trace.processHits[t] ?? []);
  const activeFsmStates: TimeSnapshot['activeFsmStates'] = {};

  if (elaborated) {
    for (const fsm of elaborated.fsms) {
      const bits = values[fsm.stateSignalPath] ?? 'X';
      const stateNode = fsm.states.find((s) => s.bits === bits);
      const stateLabel = stateNode?.label ?? bits;
      const trs = trace.fsmTransitions[fsm.id] ?? [];
      let lastTransition: FsmTransitionEvent | undefined;
      for (const tr of trs) {
        if (tr.t <= t) lastTransition = tr;
        else break;
      }
      activeFsmStates[fsm.id] = { stateLabel, bits, lastTransition };
    }
  }

  return {
    time: t,
    values,
    changedSignals,
    firedProcesses,
    activeFsmStates,
  };
}

function vcdIdCode(index: number): string {
  // Printable ASCII 33 ('!') to 126 ('~'), base 94
  const base = 94;
  let n = index;
  let out = '';
  do {
    out = String.fromCharCode(33 + (n % base)) + out;
    n = Math.floor(n / base) - 1;
  } while (n >= 0);
  return out;
}

/**
 * Export simulation trace to standard IEEE 1364 Value Change Dump (.vcd).
 */
export function exportVcd(trace: SimTrace): string {
  const lines: string[] = [];
  lines.push('$date');
  lines.push(`  ${new Date().toISOString()}`);
  lines.push('$end');
  lines.push('$version');
  lines.push('  SchaltFlow Digital Simulator');
  lines.push('$end');
  lines.push('$timescale');
  lines.push(`  ${trace.timescale}`);
  lines.push('$end');

  // Group signals by instancePath
  const byInst = new Map<string, TraceSignalMeta[]>();
  for (const s of trace.signals) {
    let arr = byInst.get(s.instancePath);
    if (!arr) {
      arr = [];
      byInst.set(s.instancePath, arr);
    }
    arr.push(s);
  }

  const idMap = new Map<string, string>();
  let idx = 0;

  for (const [instPath, sigs] of byInst.entries()) {
    const parts = instPath.split('.');
    for (const p of parts) {
      lines.push(`$scope module ${p} $end`);
    }
    for (const s of sigs) {
      const code = vcdIdCode(idx++);
      idMap.set(s.path, code);
      const vcdType = s.kind === 'wire' ? 'wire' : 'reg';
      lines.push(`$var ${vcdType} ${s.width} ${code} ${s.name} $end`);
    }
    for (let i = 0; i < parts.length; i++) {
      lines.push('$upscope $end');
    }
  }

  lines.push('$enddefinitions $end');

  // Collect all events by timestamp
  const eventsByTime = new Map<number, { code: string; width: number; bits: string }[]>();
  for (const s of trace.signals) {
    const code = idMap.get(s.path)!;
    const ch = trace.changes[s.path] ?? [];
    for (const item of ch) {
      let arr = eventsByTime.get(item.t);
      if (!arr) {
        arr = [];
        eventsByTime.set(item.t, arr);
      }
      arr.push({ code, width: s.width, bits: item.v.toLowerCase() });
    }
  }

  const sortedTimes = Array.from(eventsByTime.keys()).sort((a, b) => a - b);
  for (const t of sortedTimes) {
    lines.push(`#${t}`);
    const evs = eventsByTime.get(t)!;
    for (const ev of evs) {
      if (ev.width === 1) {
        lines.push(`${ev.bits}${ev.code}`);
      } else {
        lines.push(`b${ev.bits} ${ev.code}`);
      }
    }
  }

  return `${lines.join('\n')}\n`;
}

// Re-export helper for consumers
export { vecFromBits };
