import { findClosestMatch } from './diagnostics';
import { parseSvLiteral, resizeVec, vecBinaryOp, vecFromInt, vecToInt, vecUnaryOp } from './logic4';
import type {
  AssignAst,
  DeclAst,
  Diagnostic,
  ElaboratedDesign,
  ElaboratedPort,
  ElaboratedProcess,
  ElaboratedSignal,
  EnumTypeAst,
  ExprAst,
  FsmGraph,
  FsmStateNode,
  FsmTransitionEdge,
  FunctionAst,
  GenerateBodyItem,
  GenerateItemAst,
  HierarchyInstance,
  InstAst,
  InterfaceAst,
  LogicVec,
  LValueAst,
  ModuleAst,
  ParsedDesign,
  PortBinding,
  ProcessAst,
  RangeAst,
  StmtAst,
  StructFieldLayout,
  StructTypeAst,
  TaskAst,
  TypedefAst,
} from './types';

function evalConstExpr(expr: ExprAst | undefined, consts: Record<string, LogicVec>): number {
  if (!expr) return 0;
  const v = evalConstVec(expr, consts);
  return vecToInt(v) ?? 0;
}

function evalConstVec(expr: ExprAst, consts: Record<string, LogicVec>): LogicVec {
  switch (expr.kind) {
    case 'lit':
      return parseSvLiteral(expr.raw);
    case 'real':
      return vecFromInt(Math.trunc(expr.value), 32, true);
    case 'id':
      return consts[expr.name] ?? vecFromInt(0, 32, true);
    case 'sys_call': {
      if (expr.name === '$clog2' && expr.args.length > 0) {
        const val = vecToInt(evalConstVec(expr.args[0], consts)) ?? 1;
        return vecFromInt(val <= 1 ? 0 : Math.ceil(Math.log2(val)), 32, true);
      }
      if (expr.name === '$signed' && expr.args.length > 0) {
        const v = evalConstVec(expr.args[0], consts);
        return { ...v, signed: true };
      }
      if (expr.name === '$unsigned' && expr.args.length > 0) {
        const v = evalConstVec(expr.args[0], consts);
        return { ...v, signed: false };
      }
      if (expr.name === '$rtoi' && expr.args.length > 0) {
        return evalConstVec(expr.args[0], consts);
      }
      return vecFromInt(0, 32, true);
    }
    case 'size_cast': {
      const targetW = Math.max(1, Math.min(256, vecToInt(evalConstVec(expr.size, consts)) ?? 32));
      const inner = evalConstVec(expr.expr, consts);
      return resizeVec(inner, targetW, inner.signed);
    }
    case 'unary':
      return vecUnaryOp(expr.op, evalConstVec(expr.arg, consts));
    case 'binary':
      return vecBinaryOp(
        expr.op,
        evalConstVec(expr.left, consts),
        evalConstVec(expr.right, consts),
      );
    case 'ternary': {
      const c = vecToInt(evalConstVec(expr.cond, consts));
      return c ? evalConstVec(expr.thenExpr, consts) : evalConstVec(expr.elseExpr, consts);
    }
    default:
      return vecFromInt(0, 32, true);
  }
}

export function exprToLabel(expr: ExprAst): string {
  switch (expr.kind) {
    case 'lit':
      return expr.raw;
    case 'real':
      return String(expr.value);
    case 'str':
      return `"${expr.value}"`;
    case 'time':
      return '$time';
    case 'sys_call':
      return `${expr.name}(${expr.args.map(exprToLabel).join(', ')})`;
    case 'call':
      return `${expr.name}(${expr.args.map(exprToLabel).join(', ')})`;
    case 'id':
      return expr.name;
    case 'hier':
      return expr.parts.join('.');
    case 'member':
      return `${exprToLabel(expr.target)}.${expr.field}`;
    case 'index':
      return `${exprToLabel(expr.target)}[${exprToLabel(expr.index)}]`;
    case 'slice':
      return `${exprToLabel(expr.target)}[${exprToLabel(expr.msb)}:${exprToLabel(expr.lsb)}]`;
    case 'indexed_part':
      return `${exprToLabel(expr.target)}[${exprToLabel(expr.base)}${expr.dir}:${exprToLabel(expr.width)}]`;
    case 'unary':
      return `${expr.op}${exprToLabel(expr.arg)}`;
    case 'binary':
      return `${exprToLabel(expr.left)} ${expr.op} ${exprToLabel(expr.right)}`;
    case 'size_cast':
      return `${exprToLabel(expr.size)}'(${exprToLabel(expr.expr)})`;
    case 'ternary':
      return `${exprToLabel(expr.cond)} ? ${exprToLabel(expr.thenExpr)} : ${exprToLabel(expr.elseExpr)}`;
    case 'concat':
      return `{${expr.items.map(exprToLabel).join(', ')}}`;
    case 'array_lit':
      return `'{${expr.defaultExpr ? `default: ${exprToLabel(expr.defaultExpr)}` : `${expr.items.length} items`}}`;
    case 'rep':
      return `{${exprToLabel(expr.count)}{${expr.items.map(exprToLabel).join(', ')}}}`;
    case 'inside':
      return `${exprToLabel(expr.expr)} inside {${expr.items
        .map((it) =>
          it.kind === 'val'
            ? exprToLabel(it.expr)
            : `[${exprToLabel(it.lo)}:${exprToLabel(it.hi)}]`,
        )
        .join(', ')}}`;
  }
}

function collectStmtLocalNames(stmt: StmtAst, out: Set<string>): void {
  switch (stmt.kind) {
    case 'block':
      if (stmt.name) out.add(stmt.name);
      if (stmt.localNames) {
        for (const n of stmt.localNames) out.add(n);
      }
      for (const s of stmt.stmts) collectStmtLocalNames(s, out);
      break;
    case 'if':
    case 'assert':
      if (stmt.thenBranch) collectStmtLocalNames(stmt.thenBranch, out);
      if (stmt.elseBranch) collectStmtLocalNames(stmt.elseBranch, out);
      break;
    case 'case':
      for (const arm of stmt.arms) collectStmtLocalNames(arm.stmt, out);
      if (stmt.defaultStmt) collectStmtLocalNames(stmt.defaultStmt, out);
      break;
    case 'delay':
    case 'event':
    case 'wait':
      if (stmt.stmt) collectStmtLocalNames(stmt.stmt, out);
      break;
    case 'forever':
    case 'repeat':
    case 'while':
    case 'do_while':
      collectStmtLocalNames(stmt.body, out);
      break;
    case 'for':
      if (stmt.init && stmt.init.kind === 'assign' && stmt.init.lhs.kind === 'id') {
        out.add(stmt.init.lhs.name);
      }
      collectStmtLocalNames(stmt.body, out);
      break;
    case 'fork':
      for (const s of stmt.stmts) collectStmtLocalNames(s, out);
      break;
    default:
      break;
  }
}

function collectExprIds(expr: ExprAst, out: Set<string>) {
  switch (expr.kind) {
    case 'sys_call':
      expr.args.forEach((a) => collectExprIds(a, out));
      break;
    case 'call':
      expr.args.forEach((a) => collectExprIds(a, out));
      break;
    case 'id':
      out.add(expr.name);
      break;
    case 'hier':
      out.add(expr.parts.join('.'));
      break;
    case 'member':
      if (expr.target.kind === 'id') {
        out.add(`${expr.target.name}.${expr.field}`);
      }
      collectExprIds(expr.target, out);
      break;
    case 'index':
      collectExprIds(expr.target, out);
      collectExprIds(expr.index, out);
      break;
    case 'slice':
      collectExprIds(expr.target, out);
      collectExprIds(expr.msb, out);
      collectExprIds(expr.lsb, out);
      break;
    case 'indexed_part':
      collectExprIds(expr.target, out);
      collectExprIds(expr.base, out);
      collectExprIds(expr.width, out);
      break;
    case 'concat':
      expr.items.forEach((x) => collectExprIds(x, out));
      break;
    case 'array_lit':
      expr.items.forEach((x) => collectExprIds(x, out));
      if (expr.defaultExpr) collectExprIds(expr.defaultExpr, out);
      break;
    case 'rep':
      collectExprIds(expr.count, out);
      expr.items.forEach((x) => collectExprIds(x, out));
      break;
    case 'unary':
      collectExprIds(expr.arg, out);
      break;
    case 'binary':
      collectExprIds(expr.left, out);
      collectExprIds(expr.right, out);
      break;
    case 'inside':
      collectExprIds(expr.expr, out);
      for (const it of expr.items) {
        if (it.kind === 'val') collectExprIds(it.expr, out);
        else {
          collectExprIds(it.lo, out);
          collectExprIds(it.hi, out);
        }
      }
      break;
    case 'size_cast':
      collectExprIds(expr.size, out);
      collectExprIds(expr.expr, out);
      break;
    case 'ternary':
      collectExprIds(expr.cond, out);
      collectExprIds(expr.thenExpr, out);
      collectExprIds(expr.elseExpr, out);
      break;
    default:
      break;
  }
}

function collectLValueTargets(lv: LValueAst, writes: Set<string>, reads: Set<string>) {
  switch (lv.kind) {
    case 'id':
      writes.add(lv.name);
      break;
    case 'member':
      writes.add(lv.target);
      writes.add(`${lv.target}.${lv.field}`);
      break;
    case 'index':
      writes.add(lv.target);
      collectExprIds(lv.index, reads);
      break;
    case 'multi_index':
      writes.add(lv.target);
      lv.indices.forEach((idx) => collectExprIds(idx, reads));
      break;
    case 'slice':
      writes.add(lv.target);
      collectExprIds(lv.msb, reads);
      collectExprIds(lv.lsb, reads);
      break;
    case 'indexed_part':
      writes.add(lv.target);
      collectExprIds(lv.base, reads);
      collectExprIds(lv.width, reads);
      break;
    case 'concat':
      lv.items.forEach((i) => collectLValueTargets(i, writes, reads));
      break;
  }
}

function collectStmtDeps(stmt: StmtAst, reads: Set<string>, writes: Set<string>) {
  switch (stmt.kind) {
    case 'empty':
      break;
    case 'block':
      stmt.stmts.forEach((s) => collectStmtDeps(s, reads, writes));
      break;
    case 'assign':
      collectLValueTargets(stmt.lhs, writes, reads);
      collectExprIds(stmt.rhs, reads);
      if (stmt.delay) collectExprIds(stmt.delay, reads);
      break;
    case 'delay':
      collectExprIds(stmt.delay, reads);
      if (stmt.stmt) collectStmtDeps(stmt.stmt, reads, writes);
      break;
    case 'event':
      stmt.triggers.forEach((t) => reads.add(t.signal));
      if (stmt.stmt) collectStmtDeps(stmt.stmt, reads, writes);
      break;
    case 'if':
      collectExprIds(stmt.cond, reads);
      collectStmtDeps(stmt.thenBranch, reads, writes);
      if (stmt.elseBranch) collectStmtDeps(stmt.elseBranch, reads, writes);
      break;
    case 'assert':
      collectExprIds(stmt.cond, reads);
      if (stmt.thenBranch) collectStmtDeps(stmt.thenBranch, reads, writes);
      if (stmt.elseBranch) collectStmtDeps(stmt.elseBranch, reads, writes);
      break;
    case 'case':
      collectExprIds(stmt.expr, reads);
      for (const arm of stmt.arms) {
        arm.exprs.forEach((e) => collectExprIds(e, reads));
        collectStmtDeps(arm.stmt, reads, writes);
      }
      if (stmt.defaultStmt) collectStmtDeps(stmt.defaultStmt, reads, writes);
      break;
    case 'forever':
      collectStmtDeps(stmt.body, reads, writes);
      break;
    case 'repeat':
      collectExprIds(stmt.count, reads);
      collectStmtDeps(stmt.body, reads, writes);
      break;
    case 'while':
      collectExprIds(stmt.cond, reads);
      collectStmtDeps(stmt.body, reads, writes);
      break;
    case 'do_while':
      collectStmtDeps(stmt.body, reads, writes);
      collectExprIds(stmt.cond, reads);
      break;
    case 'return':
      if (stmt.expr) collectExprIds(stmt.expr, reads);
      break;
    case 'call':
      stmt.args.forEach((a) => collectExprIds(a, reads));
      break;
    case 'fork':
      stmt.stmts.forEach((s) => collectStmtDeps(s, reads, writes));
      break;
    case 'wait':
      collectExprIds(stmt.cond, reads);
      if (stmt.stmt) collectStmtDeps(stmt.stmt, reads, writes);
      break;
    case 'trigger_event':
      writes.add(stmt.name);
      break;
    case 'wait_fork':
    case 'disable_fork':
    case 'break':
    case 'continue':
      break;
    case 'for':
      if (stmt.init) collectStmtDeps(stmt.init, reads, writes);
      if (stmt.cond) collectExprIds(stmt.cond, reads);
      if (stmt.step) collectStmtDeps(stmt.step, reads, writes);
      collectStmtDeps(stmt.body, reads, writes);
      break;
    case 'sys':
      stmt.args.forEach((a) => collectExprIds(a, reads));
      break;
  }
}

function chooseDefaultTopModule(parsed: ParsedDesign, requested?: string): string | null {
  if (requested && parsed.modules[requested]) return requested;
  if (parsed.moduleOrder.length === 0) return null;

  const instantiated = new Set<string>();
  for (const mod of Object.values(parsed.modules)) {
    for (const inst of mod.instances) {
      instantiated.add(inst.moduleName);
    }
  }
  const roots = parsed.moduleOrder.filter((name) => !instantiated.has(name));
  // Prefer root testbench (tb_*) if available
  const tbRoot = roots.find((n) => /^tb_|_tb$/i.test(n));
  if (tbRoot) return tbRoot;
  if (roots.length > 0) return roots[0];
  return parsed.moduleOrder[parsed.moduleOrder.length - 1];
}

function buildStructFields(st: StructTypeAst): { width: number; fields: StructFieldLayout[] } {
  // SystemVerilog packed struct: first field is MSB, last field is LSB
  const totalWidth = st.fields.reduce((acc, f) => acc + f.width, 0);
  let cursor = totalWidth;
  const fields: StructFieldLayout[] = [];
  for (const f of st.fields) {
    const msb = cursor - 1;
    const lsb = cursor - f.width;
    fields.push({ name: f.name, msb, lsb, width: f.width, signed: f.signed });
    cursor -= f.width;
  }
  return { width: Math.max(1, totalWidth), fields };
}

function resolveEnumMeta(
  en: EnumTypeAst,
  consts: Record<string, LogicVec>,
): {
  width: number;
  enumLabels: Record<string, string>;
  enumValues: Record<string, number>;
} {
  let width = en.baseWidth;
  if (width === 32 && en.members.length > 0 && en.members.length <= 64) {
    // Keep declared width if explicit, otherwise compact if default 32? Wait: keep baseWidth exact!
  }
  const enumLabels: Record<string, string> = {};
  const enumValues: Record<string, number> = {};
  let nextVal = 0;
  for (const m of en.members) {
    const val = m.value ? evalConstExpr(m.value, consts) : nextVal;
    nextVal = val + 1;
    const bits = resizeVec(vecFromInt(val, width, en.signed), width, en.signed).bits;
    enumLabels[bits] = m.name;
    enumValues[m.name] = val;
    consts[m.name] = vecFromInt(val, width, en.signed);
  }
  return { width, enumLabels, enumValues };
}

/**
 * Extract FSM state transitions from case statements in an instance.
 */
function extractFsmsForInstance(
  inst: HierarchyInstance,
  mod: ModuleAst,
  instanceSignals: ElaboratedSignal[],
  consts: Record<string, LogicVec>,
): FsmGraph[] {
  const sigByName = new Map(instanceSignals.map((s) => [s.name, s]));
  const fsms: FsmGraph[] = [];
  const visitedStateSigs = new Set<string>();

  // 1. Find `state <= next_state` pairs in always_ff and reset state
  const ffSourceForState = new Map<string, { nextName?: string; resetExpr?: ExprAst }>();
  const scanFf = (stmt: StmtAst, inResetBranch: boolean) => {
    switch (stmt.kind) {
      case 'block':
        stmt.stmts.forEach((s) => scanFf(s, inResetBranch));
        break;
      case 'if': {
        const condTxt = exprToLabel(stmt.cond).toLowerCase();
        const looksReset = /rst|reset/.test(condTxt);
        scanFf(stmt.thenBranch, inResetBranch || looksReset);
        if (stmt.elseBranch) scanFf(stmt.elseBranch, false);
        break;
      }
      case 'assign': {
        if (stmt.lhs.kind === 'id') {
          const entry = ffSourceForState.get(stmt.lhs.name) ?? {};
          if (inResetBranch) {
            entry.resetExpr = stmt.rhs;
          } else if (stmt.rhs.kind === 'id' && sigByName.has(stmt.rhs.name)) {
            entry.nextName = stmt.rhs.name;
          }
          ffSourceForState.set(stmt.lhs.name, entry);
        }
        break;
      }
      default:
        break;
    }
  };

  for (const proc of mod.processes) {
    if (proc.kind === 'always_ff' || proc.kind === 'always') {
      scanFf(proc.body, false);
    }
  }

  // 2. Scan case statements matching a state register
  const collectNextAssignments = (
    stmt: StmtAst,
    targetNames: Set<string>,
    condParts: string[],
    out: { targetExpr: ExprAst; cond: string }[],
  ) => {
    switch (stmt.kind) {
      case 'block':
        stmt.stmts.forEach((s) => collectNextAssignments(s, targetNames, condParts, out));
        break;
      case 'if': {
        const cLabel = exprToLabel(stmt.cond);
        collectNextAssignments(stmt.thenBranch, targetNames, [...condParts, cLabel], out);
        if (stmt.elseBranch) {
          collectNextAssignments(stmt.elseBranch, targetNames, [...condParts, `!(${cLabel})`], out);
        }
        break;
      }
      case 'assign': {
        if (stmt.lhs.kind === 'id' && targetNames.has(stmt.lhs.name)) {
          out.push({
            targetExpr: stmt.rhs,
            cond: condParts.length > 0 ? condParts.join(' && ') : 'always',
          });
        }
        break;
      }
      default:
        break;
    }
  };

  const scanCases = (stmt: StmtAst) => {
    if (stmt.kind === 'block') {
      stmt.stmts.forEach(scanCases);
      return;
    }
    if (stmt.kind === 'if') {
      scanCases(stmt.thenBranch);
      if (stmt.elseBranch) scanCases(stmt.elseBranch);
      return;
    }
    if (stmt.kind !== 'case') return;
    if (stmt.expr.kind !== 'id') return;

    const stateName = stmt.expr.name;
    const stateSig = sigByName.get(stateName);
    if (!stateSig || visitedStateSigs.has(stateSig.path)) return;

    const ffInfo = ffSourceForState.get(stateName);
    const targetNames = new Set<string>([stateName]);
    if (ffInfo?.nextName) targetNames.add(ffInfo.nextName);

    // Build states list from enumLabels or case arm constants
    const stateLabelByBits = new Map<string, string>();
    const stateBitsByLabel = new Map<string, string>();

    if (stateSig.enumLabels) {
      for (const [bits, label] of Object.entries(stateSig.enumLabels)) {
        stateLabelByBits.set(bits, label);
        stateBitsByLabel.set(label, bits);
      }
    }

    const resolveStateLabel = (e: ExprAst): { label: string; bits: string } | null => {
      if (e.kind === 'id' && stateBitsByLabel.has(e.name)) {
        return { label: e.name, bits: stateBitsByLabel.get(e.name)! };
      }
      if (e.kind === 'id' && consts[e.name]) {
        const bits = resizeVec(consts[e.name], stateSig.width, stateSig.signed).bits;
        const label = stateLabelByBits.get(bits) ?? e.name;
        stateLabelByBits.set(bits, label);
        stateBitsByLabel.set(label, bits);
        return { label, bits };
      }
      if (e.kind === 'lit') {
        const bits = resizeVec(parseSvLiteral(e.raw), stateSig.width, stateSig.signed).bits;
        const label = stateLabelByBits.get(bits) ?? e.raw;
        stateLabelByBits.set(bits, label);
        stateBitsByLabel.set(label, bits);
        return { label, bits };
      }
      return null;
    };

    const transitions: FsmTransitionEdge[] = [];
    const seenEdge = new Set<string>();
    let edgeUid = 1;

    for (const arm of stmt.arms) {
      const fromStates = arm.exprs
        .map(resolveStateLabel)
        .filter((x): x is { label: string; bits: string } => x !== null);
      if (fromStates.length === 0) continue;

      const assigns: { targetExpr: ExprAst; cond: string }[] = [];
      collectNextAssignments(arm.stmt, targetNames, [], assigns);

      for (const from of fromStates) {
        for (const a of assigns) {
          const to = resolveStateLabel(a.targetExpr);
          if (!to) continue;
          const key = `${from.label}->${to.label}:${a.cond}`;
          if (seenEdge.has(key)) continue;
          seenEdge.add(key);
          transitions.push({
            id: `tr_${edgeUid++}`,
            from: from.label,
            to: to.label,
            condition: a.cond,
          });
        }
      }
    }

    // Only accept as an FSM if it's an enum or has at least 2 states and 1 transition
    if (stateBitsByLabel.size < 2 || transitions.length === 0) return;

    const resetInfo = ffInfo?.resetExpr ? resolveStateLabel(ffInfo.resetExpr) : null;
    const states: FsmStateNode[] = Array.from(stateBitsByLabel.entries()).map(([label, bits]) => ({
      id: label,
      label,
      bits,
      isReset: resetInfo ? resetInfo.label === label : false,
    }));

    // Ensure at least first state marked reset if none detected
    if (!states.some((s) => s.isReset) && states.length > 0) {
      states[0].isReset = true;
    }

    visitedStateSigs.add(stateSig.path);
    fsms.push({
      id: `fsm:${stateSig.path}`,
      instancePath: inst.path,
      moduleName: inst.moduleName,
      stateSignalPath: stateSig.path,
      nextStateSignalPath: ffInfo?.nextName ? `${inst.path}.${ffInfo.nextName}` : undefined,
      states,
      transitions,
    });
  };

  for (const proc of mod.processes) {
    scanCases(proc.body);
  }

  return fsms;
}

function substExpr(expr: ExprAst, env: Record<string, number>): ExprAst {
  switch (expr.kind) {
    case 'id':
      return expr.name in env ? { kind: 'lit', raw: String(env[expr.name]) } : expr;
    case 'member':
      return { ...expr, target: substExpr(expr.target, env) };
    case 'index':
      return { ...expr, target: substExpr(expr.target, env), index: substExpr(expr.index, env) };
    case 'slice':
      return {
        ...expr,
        target: substExpr(expr.target, env),
        msb: substExpr(expr.msb, env),
        lsb: substExpr(expr.lsb, env),
      };
    case 'indexed_part':
      return {
        ...expr,
        target: substExpr(expr.target, env),
        base: substExpr(expr.base, env),
        width: substExpr(expr.width, env),
      };
    case 'concat':
      return { ...expr, items: expr.items.map((x) => substExpr(x, env)) };
    case 'array_lit':
      return {
        ...expr,
        items: expr.items.map((x) => substExpr(x, env)),
        defaultExpr: expr.defaultExpr ? substExpr(expr.defaultExpr, env) : undefined,
      };
    case 'rep':
      return {
        ...expr,
        count: substExpr(expr.count, env),
        items: expr.items.map((x) => substExpr(x, env)),
      };
    case 'unary':
      return { ...expr, arg: substExpr(expr.arg, env) };
    case 'binary':
      return { ...expr, left: substExpr(expr.left, env), right: substExpr(expr.right, env) };
    case 'inside':
      return {
        ...expr,
        expr: substExpr(expr.expr, env),
        items: expr.items.map((it) =>
          it.kind === 'val'
            ? { kind: 'val', expr: substExpr(it.expr, env) }
            : { kind: 'range', lo: substExpr(it.lo, env), hi: substExpr(it.hi, env) },
        ),
      };
    case 'size_cast':
      return {
        ...expr,
        size: substExpr(expr.size, env),
        expr: substExpr(expr.expr, env),
      };
    case 'ternary':
      return {
        ...expr,
        cond: substExpr(expr.cond, env),
        thenExpr: substExpr(expr.thenExpr, env),
        elseExpr: substExpr(expr.elseExpr, env),
      };
    case 'sys_call':
      return { ...expr, args: expr.args.map((a) => substExpr(a, env)) };
    case 'call':
      return { ...expr, args: expr.args.map((a) => substExpr(a, env)) };
    default:
      return expr;
  }
}

function substLValue(lv: LValueAst, env: Record<string, number>): LValueAst {
  switch (lv.kind) {
    case 'index':
      return { ...lv, index: substExpr(lv.index, env) };
    case 'multi_index':
      return { ...lv, indices: lv.indices.map((i) => substExpr(i, env)) };
    case 'slice':
      return { ...lv, msb: substExpr(lv.msb, env), lsb: substExpr(lv.lsb, env) };
    case 'indexed_part':
      return { ...lv, base: substExpr(lv.base, env), width: substExpr(lv.width, env) };
    case 'concat':
      return { ...lv, items: lv.items.map((i) => substLValue(i, env)) };
    default:
      return lv;
  }
}

function substStmt(stmt: StmtAst, env: Record<string, number>): StmtAst {
  switch (stmt.kind) {
    case 'block':
      return { ...stmt, stmts: stmt.stmts.map((s) => substStmt(s, env)) };
    case 'assign':
      return {
        ...stmt,
        lhs: substLValue(stmt.lhs, env),
        rhs: substExpr(stmt.rhs, env),
        delay: stmt.delay ? substExpr(stmt.delay, env) : undefined,
      };
    case 'delay':
      return {
        ...stmt,
        delay: substExpr(stmt.delay, env),
        stmt: stmt.stmt ? substStmt(stmt.stmt, env) : undefined,
      };
    case 'event':
      return { ...stmt, stmt: stmt.stmt ? substStmt(stmt.stmt, env) : undefined };
    case 'wait':
      return {
        ...stmt,
        cond: substExpr(stmt.cond, env),
        stmt: stmt.stmt ? substStmt(stmt.stmt, env) : undefined,
      };
    case 'if':
      return {
        ...stmt,
        cond: substExpr(stmt.cond, env),
        thenBranch: substStmt(stmt.thenBranch, env),
        elseBranch: stmt.elseBranch ? substStmt(stmt.elseBranch, env) : undefined,
      };
    case 'assert':
      return {
        ...stmt,
        cond: substExpr(stmt.cond, env),
        thenBranch: stmt.thenBranch ? substStmt(stmt.thenBranch, env) : undefined,
        elseBranch: stmt.elseBranch ? substStmt(stmt.elseBranch, env) : undefined,
      };
    case 'case':
      return {
        ...stmt,
        expr: substExpr(stmt.expr, env),
        arms: stmt.arms.map((a) => ({
          exprs: a.exprs.map((e) => substExpr(e, env)),
          stmt: substStmt(a.stmt, env),
        })),
        defaultStmt: stmt.defaultStmt ? substStmt(stmt.defaultStmt, env) : undefined,
      };
    case 'forever':
      return { ...stmt, body: substStmt(stmt.body, env) };
    case 'repeat':
      return { ...stmt, count: substExpr(stmt.count, env), body: substStmt(stmt.body, env) };
    case 'while':
      return { ...stmt, cond: substExpr(stmt.cond, env), body: substStmt(stmt.body, env) };
    case 'do_while':
      return { ...stmt, body: substStmt(stmt.body, env), cond: substExpr(stmt.cond, env) };
    case 'for':
      return {
        ...stmt,
        init: stmt.init ? substStmt(stmt.init, env) : undefined,
        cond: stmt.cond ? substExpr(stmt.cond, env) : undefined,
        step: stmt.step ? substStmt(stmt.step, env) : undefined,
        body: substStmt(stmt.body, env),
      };
    case 'fork':
      return { ...stmt, stmts: stmt.stmts.map((s) => substStmt(s, env)) };
    case 'return':
      return { ...stmt, expr: stmt.expr ? substExpr(stmt.expr, env) : undefined };
    case 'call':
      return { ...stmt, args: stmt.args.map((a) => substExpr(a, env)) };
    case 'sys':
      return { ...stmt, args: stmt.args.map((a) => substExpr(a, env)) };
    default:
      return stmt;
  }
}

function expandGenerateList(
  generates: GenerateItemAst[],
  consts: Record<string, LogicVec>,
): { decls: DeclAst[]; assigns: AssignAst[]; processes: ProcessAst[]; instances: InstAst[] } {
  const decls: DeclAst[] = [];
  const assigns: AssignAst[] = [];
  const processes: ProcessAst[] = [];
  const instances: InstAst[] = [];
  let genUid = 1;

  const evalWithGenEnv = (expr: ExprAst, env: Record<string, number>): number => {
    const merged: Record<string, LogicVec> = { ...consts };
    for (const [k, v] of Object.entries(env)) merged[k] = vecFromInt(v, 32, true);
    return evalConstExpr(expr, merged);
  };

  const expandBody = (items: GenerateBodyItem[], env: Record<string, number>, suffix: string) => {
    for (const item of items) {
      if (item.kind === 'gen') {
        expandGen(item.gen, env, suffix);
      } else if (item.kind === 'decl') {
        decls.push({
          ...item.decl,
          initExpr: item.decl.initExpr ? substExpr(item.decl.initExpr, env) : undefined,
        });
      } else if (item.kind === 'assign') {
        assigns.push({
          ...item.assign,
          id: `${item.assign.id}${suffix}_${genUid++}`,
          lhs: substLValue(item.assign.lhs, env),
          rhs: substExpr(item.assign.rhs, env),
        });
      } else if (item.kind === 'process') {
        processes.push({
          ...item.process,
          id: `${item.process.id}${suffix}_${genUid++}`,
          body: substStmt(item.process.body, env),
        });
      } else if (item.kind === 'inst') {
        instances.push({
          ...item.inst,
          instanceName: suffix ? `${item.inst.instanceName}${suffix}` : item.inst.instanceName,
          paramOverrides: item.inst.paramOverrides.map((ov) => ({
            ...ov,
            expr: substExpr(ov.expr, env),
          })),
          portConns: item.inst.portConns.map((pc) => ({
            ...pc,
            expr: substExpr(pc.expr, env),
          })),
        });
      }
    }
  };

  const expandGen = (g: GenerateItemAst, env: Record<string, number>, suffix: string) => {
    if (g.kind === 'gen_if') {
      const condVal = evalWithGenEnv(g.condExpr, env);
      if (condVal !== 0) expandBody(g.thenItems, env, suffix);
      else if (g.elseItems) expandBody(g.elseItems, env, suffix);
      return;
    }
    // gen_for
    let curVal = evalWithGenEnv(g.initExpr, env);
    let guard = 0;
    while (guard++ < 256) {
      const nextEnv = { ...env, [g.varName]: curVal };
      if (evalWithGenEnv(g.condExpr, nextEnv) === 0) break;
      const iterSuffix = `${suffix}_${curVal}`;
      expandBody(g.items, nextEnv, iterSuffix);
      curVal = evalWithGenEnv(g.stepExpr, nextEnv);
    }
  };

  for (const g of generates) {
    expandGen(g, {}, '');
  }

  return { decls, assigns, processes, instances };
}

function exprToOutputLValue(expr: ExprAst): { baseName: string; lvalue: LValueAst } | null {
  if (expr.kind === 'id') {
    return { baseName: expr.name, lvalue: { kind: 'id', name: expr.name } };
  }
  if (expr.kind === 'index' && expr.target.kind === 'id') {
    return {
      baseName: expr.target.name,
      lvalue: { kind: 'index', target: expr.target.name, index: expr.index },
    };
  }
  if (expr.kind === 'slice' && expr.target.kind === 'id') {
    return {
      baseName: expr.target.name,
      lvalue: { kind: 'slice', target: expr.target.name, msb: expr.msb, lsb: expr.lsb },
    };
  }
  return null;
}

export function elaborateDesign(parsed: ParsedDesign, requestedTop?: string): ElaboratedDesign {
  const diagnostics: Diagnostic[] = [...parsed.diagnostics];
  const topModule = chooseDefaultTopModule(parsed, requestedTop);

  const instances: HierarchyInstance[] = [];
  const instanceMap: Record<string, HierarchyInstance> = {};
  const signals: ElaboratedSignal[] = [];
  const signalMap: Record<string, ElaboratedSignal> = {};
  const instanceConsts: Record<string, Record<string, LogicVec>> = {};
  const instanceConstArrays: Record<string, Record<string, LogicVec[]>> = {};
  const instanceFunctions: Record<string, Record<string, FunctionAst>> = {};
  const instanceTasks: Record<string, Record<string, TaskAst>> = {};
  const instanceTimeUnits: Record<string, number> = {};
  const processes: ElaboratedProcess[] = [];
  const portBindings: PortBinding[] = [];
  const inoutAliases: Record<string, string> = {};
  const signalAliases: Record<string, string> = {};
  const interfaceMembersByInst = new Map<string, string[]>();
  const interfacePortTargets = new Map<string, string>();
  const fsms: FsmGraph[] = [];
  const validatedModules = new Set<string>();

  if (!topModule || !parsed.modules[topModule]) {
    diagnostics.push({
      severity: 'error',
      message: 'シミュレーション可能なトップモジュールが見つかりません。',
    });
    return {
      topModule: topModule ?? '',
      rootPath: topModule ?? '',
      instances,
      instanceMap,
      signals,
      signalMap,
      instanceConsts,
      instanceConstArrays,
      instanceFunctions,
      instanceTasks,
      processes,
      portBindings,
      inoutAliases,
      signalAliases,
      fsms,
      diagnostics,
    };
  }

  const MAX_DEPTH = 12;

  const elaborateInterfaceInstance = (
    iface: InterfaceAst,
    instPath: string,
    instName: string,
    parentPath: string,
    paramOverrideValues: Record<string, number>,
  ): HierarchyInstance => {
    const consts: Record<string, LogicVec> = {};
    const resolvedParams: Record<string, number> = {};
    for (const p of iface.params) {
      const val =
        paramOverrideValues[p.name] !== undefined
          ? paramOverrideValues[p.name]
          : evalConstExpr(p.defaultExpr, consts);
      resolvedParams[p.name] = val;
      consts[p.name] = vecFromInt(val, 32, true);
    }
    instanceConsts[instPath] = consts;
    instanceConstArrays[instPath] = {};
    instanceFunctions[instPath] = {};
    instanceTasks[instPath] = {};

    const memberNames: string[] = [];
    const elabPorts: ElaboratedPort[] = [];

    const calcWidth = (range?: RangeAst, packedRanges?: RangeAst[], defaultW = 1): number => {
      const pList = packedRanges && packedRanges.length > 0 ? packedRanges : range ? [range] : [];
      if (pList.length === 0) return defaultW;
      return pList.reduce((acc, r) => {
        const msb = evalConstExpr(r.msb, consts);
        const lsb = evalConstExpr(r.lsb, consts);
        return acc * Math.max(1, Math.abs(msb - lsb) + 1);
      }, 1);
    };

    for (const port of iface.ports) {
      const w = calcWidth(port.range, port.packedRanges, 1);
      const sigPath = `${instPath}.${port.name}`;
      if (!signalMap[sigPath]) {
        const sig: ElaboratedSignal = {
          path: sigPath,
          name: port.name,
          instancePath: instPath,
          width: w,
          signed: port.signed,
          kind:
            port.direction === 'input'
              ? 'port_in'
              : port.direction === 'output'
                ? 'port_out'
                : 'port_inout',
        };
        signalMap[sigPath] = sig;
        signals.push(sig);
      }
      memberNames.push(port.name);
      elabPorts.push({
        name: port.name,
        direction: port.direction,
        signalPath: sigPath,
        width: w,
      });
    }

    for (const d of iface.decls) {
      const defaultW = d.kind === 'int' || d.kind === 'real' ? 32 : 1;
      const w = calcWidth(d.range, d.packedRanges, defaultW);
      const sigPath = `${instPath}.${d.name}`;
      if (!signalMap[sigPath]) {
        const sig: ElaboratedSignal = {
          path: sigPath,
          name: d.name,
          instancePath: instPath,
          width: w,
          signed: d.signed,
          kind:
            d.kind === 'event'
              ? 'event'
              : d.kind === 'real'
                ? 'real'
                : d.kind === 'wire'
                  ? 'wire'
                  : 'reg',
          initExpr: d.initExpr,
        };
        signalMap[sigPath] = sig;
        signals.push(sig);
      }
      if (!memberNames.includes(d.name)) memberNames.push(d.name);
    }

    interfaceMembersByInst.set(instPath, memberNames);

    for (const a of iface.assigns) {
      const reads = new Set<string>();
      const writes = new Set<string>();
      collectLValueTargets(a.lhs, writes, reads);
      collectExprIds(a.rhs, reads);
      const resolveIfPaths = (set: Set<string>): string[] => {
        const out: string[] = [];
        for (const n of set) {
          const p = `${instPath}.${n}`;
          if (signalMap[p]) out.push(p);
        }
        return out;
      };
      processes.push({
        id: `${instPath}.${a.id}`,
        instancePath: instPath,
        label: `assign ${a.lhs.kind === 'id' ? a.lhs.name : 'if'}`,
        kind: 'assign',
        sensitivity: 'star',
        reads: resolveIfPaths(reads),
        writes: resolveIfPaths(writes),
        astAssign: a,
      });
    }

    const hierNode: HierarchyInstance = {
      path: instPath,
      instanceName: instName,
      moduleName: iface.name,
      parentPath,
      children: [],
      ports: elabPorts,
      params: resolvedParams,
    };
    instances.push(hierNode);
    instanceMap[instPath] = hierNode;
    return hierNode;
  };

  const elaborateInstance = (
    modName: string,
    instPath: string,
    instName: string,
    parentPath: string | null,
    paramOverrideValues: Record<string, number>,
    depth: number,
  ): HierarchyInstance | null => {
    const mod = parsed.modules[modName];
    if (!mod) {
      const suggestion = findClosestMatch(modName, Object.keys(parsed.modules));
      diagnostics.push({
        severity: 'error',
        code: 'E0104',
        message: `モジュール '${modName}' の定義が見つかりません (${instPath})。`,
        help: suggestion
          ? `もしかしてモジュール '${suggestion}' の入力ミスですか？`
          : '対象のモジュール定義を含むファイルがプロジェクトに追加されているか確認してください。',
      });
      return null;
    }
    if (depth > MAX_DEPTH) {
      diagnostics.push({
        severity: 'error',
        message: `モジュール階層のネストが深すぎます (${instPath})。`,
      });
      return null;
    }

    // Collect typedefs & constants in scope (global -> imported packages -> module local)
    const typedefs: Record<string, TypedefAst> = { ...parsed.globalTypedefs };
    const consts: Record<string, LogicVec> = {};
    const constArrays: Record<string, LogicVec[]> = {};
    const funcs: Record<string, FunctionAst> = {};
    const tasks: Record<string, TaskAst> = {};

    const evalParamEntry = (
      p: ModuleAst['params'][number],
      overrideVal?: number,
      keyPrefix = '',
    ): number => {
      const targetKey = keyPrefix ? `${keyPrefix}${p.name}` : p.name;
      if (p.arrayRanges && p.arrayRanges.length > 0 && p.defaultExpr?.kind === 'array_lit') {
        const elemW = p.range
          ? Math.max(
              1,
              Math.abs(evalConstExpr(p.range.msb, consts) - evalConstExpr(p.range.lsb, consts)) + 1,
            )
          : 32;
        const elemSigned = Boolean(p.signed);
        const depth = p.arrayRanges.reduce(
          (acc, r) =>
            acc *
            Math.max(1, Math.abs(evalConstExpr(r.msb, consts) - evalConstExpr(r.lsb, consts)) + 1),
          1,
        );
        const defVec = p.defaultExpr.defaultExpr
          ? resizeVec(evalConstVec(p.defaultExpr.defaultExpr, consts), elemW, elemSigned)
          : vecFromInt(0, elemW, elemSigned);
        const arr: LogicVec[] = [];
        for (let i = 0; i < depth; i++) {
          const itemExpr = p.defaultExpr.items[i];
          arr.push(
            itemExpr ? resizeVec(evalConstVec(itemExpr, consts), elemW, elemSigned) : defVec,
          );
        }
        constArrays[targetKey] = arr;
        return 0;
      }
      const paramW = p.range
        ? Math.max(
            1,
            Math.abs(evalConstExpr(p.range.msb, consts) - evalConstExpr(p.range.lsb, consts)) + 1,
          )
        : 32;
      const paramSigned = p.signed ?? true;
      if (overrideVal !== undefined) {
        consts[targetKey] = vecFromInt(overrideVal, paramW, paramSigned);
        return overrideVal;
      }
      const rawVec = p.defaultExpr
        ? evalConstVec(p.defaultExpr, consts)
        : vecFromInt(0, paramW, paramSigned);
      const sized = resizeVec(rawVec, paramW, paramSigned);
      consts[targetKey] = sized;
      return vecToInt(sized) ?? 0;
    };

    const registerTypedef = (td: TypedefAst, keyPrefix = '') => {
      typedefs[keyPrefix ? `${keyPrefix}${td.name}` : td.name] = td;
      if (td.kind === 'enum') {
        if (!keyPrefix) {
          resolveEnumMeta(td, consts);
        } else {
          const tmpConsts: Record<string, LogicVec> = { ...consts };
          const meta = resolveEnumMeta(td, tmpConsts);
          for (const [mName, mVal] of Object.entries(meta.enumValues)) {
            consts[`${keyPrefix}${mName}`] = vecFromInt(mVal, meta.width, td.signed);
          }
        }
      }
    };

    for (const td of Object.values(parsed.globalTypedefs)) {
      registerTypedef(td);
    }

    // Expose all package symbols via qualified `pkg::SYM` lookup even when the module omits `import pkg::*;`
    for (const [pkgName, pkg] of Object.entries(parsed.packages)) {
      const pkgLocalConsts: Record<string, LogicVec> = {};
      for (const p of pkg.params) {
        // Temporarily evaluate inside package scope so intra-package refs like `LUT_DEPTH = 1 << LUT_ADDR_WIDTH` resolve
        const prevBackup: Record<string, LogicVec | undefined> = {};
        for (const [k, v] of Object.entries(pkgLocalConsts)) {
          prevBackup[k] = consts[k];
          consts[k] = v;
        }
        evalParamEntry(p, undefined, `${pkgName}::`);
        const qualifiedVec = consts[`${pkgName}::${p.name}`];
        if (qualifiedVec) pkgLocalConsts[p.name] = qualifiedVec;
        for (const [k, v] of Object.entries(prevBackup)) {
          if (v === undefined) delete consts[k];
          else consts[k] = v;
        }
      }
      for (const td of pkg.typedefs) {
        registerTypedef(td, `${pkgName}::`);
      }
      for (const fn of pkg.functions) {
        funcs[`${pkgName}::${fn.name}`] = fn;
      }
    }

    for (const pkgName of mod.imports) {
      const pkg = parsed.packages[pkgName];
      if (!pkg) {
        diagnostics.push({
          severity: 'warning',
          message: `パッケージ '${pkgName}' が見つかりません (${modName})。`,
        });
        continue;
      }
      for (const p of pkg.params) {
        evalParamEntry(p);
      }
      for (const td of pkg.typedefs) {
        registerTypedef(td);
      }
      for (const fn of pkg.functions) {
        funcs[fn.name] = fn;
      }
    }

    // Also evaluate module parameters with overrides
    const resolvedParams: Record<string, number> = {};
    for (const p of mod.params) {
      const overrideVal =
        !p.isLocal && p.name in paramOverrideValues ? paramOverrideValues[p.name] : undefined;
      resolvedParams[p.name] = evalParamEntry(p, overrideVal);
    }

    for (const td of mod.typedefs) {
      registerTypedef(td);
    }
    for (const fn of mod.functions) {
      funcs[fn.name] = fn;
    }
    for (const tk of mod.tasks) {
      tasks[tk.name] = tk;
    }

    instanceConsts[instPath] = consts;
    instanceConstArrays[instPath] = constArrays;
    instanceFunctions[instPath] = funcs;
    instanceTasks[instPath] = tasks;
    instanceTimeUnits[instPath] = mod.timeUnitNs ?? parsed.timeUnitNs ?? 1;

    const resolveType = (
      typeName: string | undefined,
      range: RangeAst | undefined,
      packedRanges: RangeAst[] | undefined,
      signedFlag: boolean,
      defaultWidth: number,
    ): {
      width: number;
      signed: boolean;
      packedDims?: number[];
      enumTypeName?: string;
      enumLabels?: Record<string, string>;
      enumValues?: Record<string, number>;
      structFields?: StructFieldLayout[];
    } => {
      if (typeName && typedefs[typeName]) {
        const td = typedefs[typeName];
        if (td.kind === 'enum') {
          const meta = resolveEnumMeta(td, consts);
          return {
            width: meta.width,
            signed: td.signed,
            enumTypeName: td.name,
            enumLabels: meta.enumLabels,
            enumValues: meta.enumValues,
          };
        }
        const st = buildStructFields(td);
        return { width: st.width, signed: false, structFields: st.fields };
      }
      const pList = packedRanges && packedRanges.length > 0 ? packedRanges : range ? [range] : [];
      if (pList.length > 0) {
        const dims = pList.map((r) => {
          const msb = evalConstExpr(r.msb, consts);
          const lsb = evalConstExpr(r.lsb, consts);
          return Math.max(1, Math.abs(msb - lsb) + 1);
        });
        const totalWidth = dims.reduce((acc, n) => acc * n, 1);
        return {
          width: totalWidth,
          signed: signedFlag,
          packedDims: dims.length > 1 ? dims : undefined,
        };
      }
      return { width: defaultWidth, signed: signedFlag };
    };

    const instSignals: ElaboratedSignal[] = [];
    const addSignal = (sig: ElaboratedSignal) => {
      if (signalMap[sig.path]) return;
      signalMap[sig.path] = sig;
      signals.push(sig);
      instSignals.push(sig);
    };

    const elabPorts: ElaboratedPort[] = [];
    for (const port of mod.ports) {
      const sigPath = `${instPath}.${port.name}`;
      if (port.interfaceName) {
        elabPorts.push({
          name: port.name,
          direction: 'inout',
          signalPath: sigPath,
          width: 0,
        });
        continue;
      }
      const tInfo = resolveType(port.typeName, port.range, port.packedRanges, port.signed, 1);
      const kind =
        port.direction === 'input'
          ? 'port_in'
          : port.direction === 'output'
            ? 'port_out'
            : 'port_inout';
      addSignal({
        path: sigPath,
        name: port.name,
        instancePath: instPath,
        width: tInfo.width,
        signed: tInfo.signed,
        kind,
        packedDims: tInfo.packedDims,
        enumTypeName: tInfo.enumTypeName,
        enumLabels: tInfo.enumLabels,
        enumValues: tInfo.enumValues,
        structFields: tInfo.structFields,
      });
      elabPorts.push({
        name: port.name,
        direction: port.direction,
        signalPath: sigPath,
        width: tInfo.width,
      });
    }

    const wireContinuousAssigns: { name: string; expr: ExprAst }[] = [];
    const genExpanded = expandGenerateList(mod.generates ?? [], consts);
    const allDecls = [...mod.decls, ...genExpanded.decls];
    const allAssigns = [...mod.assigns, ...genExpanded.assigns];
    const allProcesses = [...mod.processes, ...genExpanded.processes];
    const allInstances = [...mod.instances, ...genExpanded.instances];

    for (const d of allDecls) {
      const defaultW = d.kind === 'int' || d.kind === 'real' ? 32 : 1;
      const tInfo = resolveType(d.typeName, d.range, d.packedRanges, d.signed, defaultW);
      const sigPath = `${instPath}.${d.name}`;
      const ranges = d.arrayRanges ?? (d.arrayRange ? [d.arrayRange] : []);
      const memDims =
        ranges.length > 0
          ? ranges.map((r) =>
              Math.max(
                1,
                Math.abs(evalConstExpr(r.msb, consts) - evalConstExpr(r.lsb, consts)) + 1,
              ),
            )
          : undefined;
      const memDepth = memDims ? memDims.reduce((acc, n) => acc * n, 1) : undefined;
      const isWireContinuous = d.kind === 'wire' && !memDepth && Boolean(d.initExpr);
      if (isWireContinuous && d.initExpr) {
        wireContinuousAssigns.push({ name: d.name, expr: d.initExpr });
      }
      addSignal({
        path: sigPath,
        name: d.name,
        instancePath: instPath,
        width: tInfo.width,
        signed: tInfo.signed,
        kind: memDepth
          ? 'mem'
          : d.kind === 'event'
            ? 'event'
            : d.kind === 'real'
              ? 'real'
              : d.kind === 'wire'
                ? 'wire'
                : 'reg',
        packedDims: tInfo.packedDims,
        enumTypeName: tInfo.enumTypeName,
        enumLabels: tInfo.enumLabels,
        enumValues: tInfo.enumValues,
        structFields: tInfo.structFields,
        memDepth,
        memDims,
        initExpr: isWireContinuous ? undefined : d.initExpr,
      });
    }

    const hierNode: HierarchyInstance = {
      path: instPath,
      instanceName: instName,
      moduleName: modName,
      parentPath,
      children: [],
      ports: elabPorts,
      params: resolvedParams,
    };
    instances.push(hierNode);
    instanceMap[instPath] = hierNode;

    const resolveLocalPaths = (names: Set<string>): string[] => {
      const out: string[] = [];
      for (const n of names) {
        const p = `${instPath}.${n}`;
        if (signalMap[p]) {
          out.push(p);
        } else if (signalAliases[p]) {
          out.push(signalAliases[p]);
        }
      }
      return out;
    };

    // Implicit continuous assigns from `wire x = expr;`
    for (const wa of wireContinuousAssigns) {
      const reads = new Set<string>();
      collectExprIds(wa.expr, reads);
      const lhs: LValueAst = { kind: 'id', name: wa.name };
      const id = `wire_assign_${wa.name}`;
      processes.push({
        id: `${instPath}.${id}`,
        instancePath: instPath,
        label: `assign ${wa.name}`,
        kind: 'assign',
        sensitivity: 'star',
        reads: resolveLocalPaths(reads),
        writes: resolveLocalPaths(new Set([wa.name])),
        astAssign: { id, lhs, rhs: wa.expr },
      });
    }

    // Continuous assigns
    for (const a of allAssigns) {
      const reads = new Set<string>();
      const writes = new Set<string>();
      collectLValueTargets(a.lhs, writes, reads);
      collectExprIds(a.rhs, reads);
      const lhsName = a.lhs.kind === 'id' ? a.lhs.name : 'bus';
      processes.push({
        id: `${instPath}.${a.id}`,
        instancePath: instPath,
        label: `assign ${lhsName}`,
        kind: 'assign',
        sensitivity: 'star',
        reads: resolveLocalPaths(reads),
        writes: resolveLocalPaths(writes),
        astAssign: a,
      });
    }

    // Procedural blocks
    for (const p of allProcesses) {
      const reads = new Set<string>();
      const writes = new Set<string>();
      collectStmtDeps(p.body, reads, writes);
      if (Array.isArray(p.sensitivity)) {
        for (const s of p.sensitivity) reads.add(s.signal);
      }
      const label =
        p.kind === 'always_ff' && Array.isArray(p.sensitivity) && p.sensitivity.length > 0
          ? `always_ff @(${p.sensitivity.map((s) => `${s.edge} ${s.signal}`).join(', ')})`
          : p.kind === 'always_comb'
            ? 'always_comb'
            : p.kind === 'always_latch'
              ? 'always_latch'
              : p.kind === 'initial'
                ? 'initial'
                : p.kind === 'final'
                  ? 'final'
                  : Array.isArray(p.sensitivity) && p.sensitivity.length > 0
                    ? `always @(${p.sensitivity.map((s) => s.signal).join(', ')})`
                    : 'always';

      processes.push({
        id: `${instPath}.${p.id}`,
        instancePath: instPath,
        label,
        kind: p.kind,
        sensitivity: p.sensitivity,
        reads: resolveLocalPaths(reads),
        writes: resolveLocalPaths(writes),
        astProcess: p,
      });
    }

    // Pass 1: Interface instantiations (so interface signals exist before module ports bind to them)
    const moduleInstList: InstAst[] = [];
    for (const childAst of allInstances) {
      const ifaceDef = parsed.interfaces?.[childAst.moduleName];
      if (!ifaceDef) {
        moduleInstList.push(childAst);
        continue;
      }
      const childPath = `${instPath}.${childAst.instanceName}`;
      const childParamOverrides: Record<string, number> = {};
      const nonLocalParams = ifaceDef.params.filter((p) => !p.isLocal);
      childAst.paramOverrides.forEach((ov, idx) => {
        const pName = ov.paramName ?? nonLocalParams[idx]?.name;
        if (pName) childParamOverrides[pName] = evalConstExpr(ov.expr, consts);
      });
      const ifHier = elaborateInterfaceInstance(
        ifaceDef,
        childPath,
        childAst.instanceName,
        instPath,
        childParamOverrides,
      );
      hierNode.children.push(childPath);

      childAst.portConns.forEach((conn, idx) => {
        const portDef = conn.portName
          ? ifHier.ports.find((p) => p.name === conn.portName)
          : ifHier.ports[idx];
        if (!portDef) return;
        portDef.connectedExpr = exprToLabel(conn.expr);
        const parentIds = new Set<string>();
        collectExprIds(conn.expr, parentIds);
        const srcPaths = resolveLocalPaths(parentIds);
        if (portDef.direction === 'input') {
          portBindings.push({
            direction: 'in',
            srcInstancePath: instPath,
            dstInstancePath: childPath,
            srcExpr: conn.expr,
            dstSignalPath: portDef.signalPath,
            srcSignalPaths: srcPaths,
          });
        }
      });
    }

    // Pass 2: Submodule instantiations
    for (const childAst of moduleInstList) {
      const childMod = parsed.modules[childAst.moduleName];
      const childPath = `${instPath}.${childAst.instanceName}`;

      if (!childMod && !validatedModules.has(`${modName}:inst:${childAst.instanceName}`)) {
        const suggestion = findClosestMatch(childAst.moduleName, [
          ...Object.keys(parsed.modules),
          ...Object.keys(parsed.interfaces ?? {}),
        ]);
        diagnostics.push({
          severity: 'error',
          code: 'E0104',
          file: mod.file,
          line: childAst.line,
          caretLabel: `未定義のモジュール '${childAst.moduleName}'`,
          message: `サブモジュール '${childAst.moduleName}' (${childAst.instanceName}) の定義が見つかりません。`,
          help: suggestion
            ? `もしかして '${suggestion}' の入力ミスですか？`
            : 'このモジュールを定義する .sv / .v ファイルをプロジェクトへ追加してください。',
        });
        continue;
      }

      // Resolve parameter overrides & pre-bind interface port aliases BEFORE elaborating child body
      const childParamOverrides: Record<string, number> = {};
      if (childMod) {
        // Validate named port connections exist on the child module
        if (!validatedModules.has(modName)) {
          const validPortNames = childMod.ports.map((p) => p.name);
          const validPortSet = new Set(validPortNames);
          for (const conn of childAst.portConns) {
            if (conn.portName && !validPortSet.has(conn.portName)) {
              const suggestion = findClosestMatch(conn.portName, validPortNames);
              diagnostics.push({
                severity: 'error',
                code: 'E0105',
                file: mod.file,
                line: childAst.line,
                caretLabel: `存在しないポート '.${conn.portName}'`,
                message: `モジュール '${childAst.moduleName}' にポート '${conn.portName}' は存在しません (${childAst.instanceName})。`,
                help: suggestion
                  ? `もしかして '.${suggestion}' ですか？（利用可能なポート: ${validPortNames.join(', ') || 'なし'}）`
                  : `利用可能なポート: ${validPortNames.join(', ') || 'なし'}`,
              });
            }
          }
        }
        const nonLocalParams = childMod.params.filter((p) => !p.isLocal);
        childAst.paramOverrides.forEach((ov, idx) => {
          const pName = ov.paramName ?? nonLocalParams[idx]?.name;
          if (pName) {
            childParamOverrides[pName] = evalConstExpr(ov.expr, consts);
          }
        });

        childAst.portConns.forEach((conn, idx) => {
          const portAst = conn.portName
            ? childMod.ports.find((p) => p.name === conn.portName)
            : childMod.ports[idx];
          if (!portAst?.interfaceName || conn.expr.kind !== 'id') return;
          const candidatePath = `${instPath}.${conn.expr.name}`;
          const targetIfPath = interfaceMembersByInst.has(candidatePath)
            ? candidatePath
            : interfacePortTargets.get(candidatePath);
          if (!targetIfPath) return;
          interfacePortTargets.set(`${childPath}.${portAst.name}`, targetIfPath);
          const members = interfaceMembersByInst.get(targetIfPath) ?? [];
          for (const m of members) {
            signalAliases[`${childPath}.${portAst.name}.${m}`] = `${targetIfPath}.${m}`;
          }
        });
      }

      const childHier = elaborateInstance(
        childAst.moduleName,
        childPath,
        childAst.instanceName,
        instPath,
        childParamOverrides,
        depth + 1,
      );
      if (!childHier) continue;
      hierNode.children.push(childPath);

      // Connect ports
      childAst.portConns.forEach((conn, idx) => {
        const portDef = conn.portName
          ? childHier.ports.find((p) => p.name === conn.portName)
          : childHier.ports[idx];
        if (!portDef) return;
        const portAst = childMod?.ports.find((p) => p.name === portDef.name);
        if (portAst?.interfaceName) {
          portDef.connectedExpr = exprToLabel(conn.expr);
          return;
        }

        portDef.connectedExpr = exprToLabel(conn.expr);
        const parentIds = new Set<string>();
        collectExprIds(conn.expr, parentIds);
        const srcPaths = resolveLocalPaths(parentIds);
        if (conn.expr.kind === 'id' && signalMap[`${instPath}.${conn.expr.name}`]) {
          portDef.connectedParentSignal = `${instPath}.${conn.expr.name}`;
        }

        if (portDef.direction === 'inout') {
          if (conn.expr.kind === 'id') {
            const parentSigPath = `${instPath}.${conn.expr.name}`;
            if (signalMap[parentSigPath]) {
              const canon = inoutAliases[parentSigPath] ?? parentSigPath;
              inoutAliases[portDef.signalPath] = canon;
            }
          }
          return;
        }
        if (portDef.direction === 'input') {
          portBindings.push({
            direction: 'in',
            srcInstancePath: instPath,
            dstInstancePath: childPath,
            srcExpr: conn.expr,
            dstSignalPath: portDef.signalPath,
            srcSignalPaths: srcPaths,
          });
        }
        if (portDef.direction === 'output') {
          const outLv = exprToOutputLValue(conn.expr);
          if (outLv) {
            const parentSigPath = `${instPath}.${outLv.baseName}`;
            if (signalMap[parentSigPath]) {
              portBindings.push({
                direction: 'out',
                srcInstancePath: childPath,
                dstInstancePath: instPath,
                srcExpr: { kind: 'id', name: portDef.name },
                dstSignalPath: parentSigPath,
                dstLValue: outLv.lvalue.kind === 'id' ? undefined : outLv.lvalue,
                srcSignalPaths: [portDef.signalPath],
              });
            }
          }
        }
      });
    }

    // Strict per-module semantic validation (runs once per module definition)
    if (!validatedModules.has(modName)) {
      validatedModules.add(modName);
      const knownTypeNames = [...Object.keys(typedefs), ...Object.keys(parsed.interfaces ?? {})];

      // 1. Duplicate ports & duplicate signal declarations (allowing Verilog-2001 port + reg/wire redecl once)
      const seenPortNames = new Set<string>();
      for (const p of mod.ports) {
        if (seenPortNames.has(p.name)) {
          diagnostics.push({
            severity: 'error',
            code: 'E0102',
            file: mod.file,
            line: p.line ?? mod.line,
            caretLabel: 'ポート名が重複しています',
            message: `モジュール '${modName}' でポート '${p.name}' が重複宣言されています。`,
            help: 'ポート名が一意になるように修正してください。',
          });
        }
        seenPortNames.add(p.name);
        if (p.typeName && !typedefs[p.typeName] && !parsed.interfaces?.[p.typeName]) {
          const sug = findClosestMatch(p.typeName, knownTypeNames);
          diagnostics.push({
            severity: 'error',
            code: 'E0103',
            file: mod.file,
            line: p.line ?? mod.line,
            caretLabel: `未定義の型 '${p.typeName}'`,
            message: `ポート '${p.name}' に未定義の型 '${p.typeName}' が指定されています。`,
            help: sug
              ? `もしかして '${sug}' ですか？`
              : "標準型 ('logic', 'wire', 'reg', 'int') を使用するか、typedef / package import を追加してください。",
          });
        }
      }

      const seenDeclNames = new Set<string>();
      for (const d of mod.decls) {
        if (seenDeclNames.has(d.name)) {
          diagnostics.push({
            severity: 'error',
            code: 'E0102',
            file: mod.file,
            line: d.line ?? mod.line,
            caretLabel: '信号名が重複しています',
            message: `モジュール '${modName}' で信号 '${d.name}' が重複宣言されています。`,
            help: '重複している宣言を削除するか、別名に変更してください。',
          });
        }
        seenDeclNames.add(d.name);
        if (d.typeName && !typedefs[d.typeName] && !parsed.interfaces?.[d.typeName]) {
          const sug = findClosestMatch(d.typeName, knownTypeNames);
          diagnostics.push({
            severity: 'error',
            code: 'E0103',
            file: mod.file,
            line: d.line ?? mod.line,
            caretLabel: `未定義の型 '${d.typeName}'`,
            message: `変数 '${d.name}' に未定義の型 '${d.typeName}' が指定されています。`,
            help: sug
              ? `もしかして '${sug}' ですか？`
              : "標準型 ('logic', 'reg', 'wire', 'int') を使用するか、typedef / package import を確認してください。",
          });
        }
      }

      // 2. Build full declared identifier scope for this module
      const declaredScope = new Set<string>([modName]);
      const inputPortNames = new Set<string>();
      const constParamNames = new Set<string>();
      for (const p of mod.ports) {
        declaredScope.add(p.name);
        if (p.direction === 'input') inputPortNames.add(p.name);
      }
      for (const d of allDecls) declaredScope.add(d.name);
      for (const p of mod.params) {
        declaredScope.add(p.name);
        constParamNames.add(p.name);
      }
      for (const k of Object.keys(consts)) declaredScope.add(k);
      for (const k of Object.keys(constArrays)) declaredScope.add(k);
      for (const k of Object.keys(funcs)) declaredScope.add(k);
      for (const k of Object.keys(tasks)) declaredScope.add(k);
      for (const inst of allInstances) declaredScope.add(inst.instanceName);
      for (const pkgName of Object.keys(parsed.packages)) declaredScope.add(pkgName);
      for (const td of Object.values(typedefs)) {
        declaredScope.add(td.name);
        if (td.kind === 'enum') {
          for (const m of td.members) declaredScope.add(m.name);
        }
      }

      const reportedUndef = new Set<string>();
      const checkIdentifier = (rawId: string, line?: number, localScope?: Set<string>) => {
        if (!rawId) return;
        const root = rawId.includes('::')
          ? rawId.split('::')[0]
          : rawId.includes('.')
            ? rawId.split('.')[0]
            : rawId;
        if (declaredScope.has(root) || declaredScope.has(rawId)) return;
        if (localScope && (localScope.has(root) || localScope.has(rawId))) return;
        const dedupKey = `${root}:${line ?? 0}`;
        if (reportedUndef.has(dedupKey)) return;
        reportedUndef.add(dedupKey);
        const sug = findClosestMatch(root, declaredScope);
        diagnostics.push({
          severity: 'error',
          code: 'E0107',
          file: mod.file,
          line: line ?? mod.line,
          caretLabel: `未宣言の識別子 '${root}'`,
          message: `未宣言の信号または識別子 '${root}' が参照されています (${modName})。`,
          help: sug
            ? `もしかして '${sug}' の入力ミスですか？`
            : `モジュール '${modName}' 内で 'logic ${root};' のように宣言してください。`,
        });
      };

      const checkWriteTarget = (rawId: string, line?: number, localScope?: Set<string>) => {
        const root = rawId.includes('.') ? rawId.split('.')[0] : rawId;
        if (localScope?.has(root)) return;
        if (inputPortNames.has(root)) {
          diagnostics.push({
            severity: 'error',
            code: 'E0106',
            file: mod.file,
            line: line ?? mod.line,
            caretLabel: `input ポート '${root}' への書き込み`,
            message: `input ポート '${root}' へは代入できません (${modName})。`,
            help: `外部から駆動される input ポートは読み取り専用です。出力する場合は 'output' または 'inout' に変更してください。`,
          });
        } else if (constParamNames.has(root)) {
          diagnostics.push({
            severity: 'error',
            code: 'E0106',
            file: mod.file,
            line: line ?? mod.line,
            caretLabel: `定数パラメータ '${root}' への書き込み`,
            message: `parameter / localparam '${root}' へは代入できません (${modName})。`,
            help: '値を変更したい場合は parameter ではなく logic / reg 変数として宣言してください。',
          });
        } else {
          checkIdentifier(rawId, line, localScope);
        }
      };

      // Check continuous assigns
      for (const a of allAssigns) {
        const reads = new Set<string>();
        const writes = new Set<string>();
        collectLValueTargets(a.lhs, writes, reads);
        collectExprIds(a.rhs, reads);
        for (const w of writes) checkWriteTarget(w, a.line);
        for (const r of reads) checkIdentifier(r, a.line);
      }

      // Check procedural blocks
      for (const p of allProcesses) {
        const localScope = new Set<string>();
        collectStmtLocalNames(p.body, localScope);
        const reads = new Set<string>();
        const writes = new Set<string>();
        collectStmtDeps(p.body, reads, writes);
        if (Array.isArray(p.sensitivity)) {
          for (const s of p.sensitivity) reads.add(s.signal);
        }
        for (const w of writes) checkWriteTarget(w, p.line, localScope);
        for (const r of reads) checkIdentifier(r, p.line, localScope);
      }

      // Check submodule port connections
      for (const childAst of allInstances) {
        for (const conn of childAst.portConns) {
          const ids = new Set<string>();
          collectExprIds(conn.expr, ids);
          for (const id of ids) checkIdentifier(id, childAst.line);
        }
      }
    }

    // Extract FSMs in this module instance
    fsms.push(...extractFsmsForInstance(hierNode, mod, instSignals, consts));

    return hierNode;
  };

  elaborateInstance(topModule, topModule, topModule, null, {}, 0);

  const topModAst = parsed.modules[topModule];
  const timescale = topModAst?.timescale ?? parsed.timescale ?? '1ns/1ps';

  return {
    topModule,
    rootPath: topModule,
    instances,
    instanceMap,
    signals,
    signalMap,
    instanceConsts,
    instanceConstArrays,
    instanceFunctions,
    instanceTasks,
    instanceTimeUnits,
    timescale,
    processes,
    portBindings,
    inoutAliases,
    signalAliases,
    fsms,
    diagnostics,
  };
}
