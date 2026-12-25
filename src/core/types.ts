export type InputMode = 'auto' | 'trackpad' | 'mouse';
export type VisualizerView = 'hierarchy' | 'process' | 'fsm';
export type WaveformRadix = 'hex' | 'bin' | 'dec' | 'signed';
export type SignalRadixSetting = 'inherit' | WaveformRadix;

export interface Point {
  x: number;
  y: number;
}

export interface HdlSourceFile {
  id: string;
  name: string;
  content: string;
}

export interface DigitalProjectSettings {
  inputMode: InputMode;
  maxSimTime: number;
  radix: WaveformRadix;
  /** Global fixed-point fractional bit width (0 = integer) */
  fracBits?: number;
  signalRadix?: Record<string, WaveformRadix>;
  /** Per-signal fixed-point fractional bit width override (`undefined` = inherit global) */
  signalFracBits?: Record<string, number>;
}

export interface DigitalProject {
  version: number;
  name: string;
  topModule: string;
  activeFileId: string;
  /** Ordered list of file IDs currently open in the upper tab bar (undefined => all files open) */
  openFileIds?: string[];
  files: HdlSourceFile[];
  watchedSignals: string[];
  settings: DigitalProjectSettings;
}

export interface Diagnostic {
  severity: 'error' | 'warning' | 'info';
  message: string;
  file?: string;
  line?: number;
  column?: number;
  length?: number;
  code?: string;
  caretLabel?: string;
  help?: string;
}

// --- 4-state Logic Vector ---
export type Bit4 = '0' | '1' | 'X' | 'Z';

export interface LogicVec {
  width: number;
  /** MSB-first string of length `width` containing only '0', '1', 'X', 'Z' */
  bits: string;
  signed?: boolean;
}

// --- AST Types ---
export interface RangeAst {
  msb: ExprAst;
  lsb: ExprAst;
}

export interface EnumMemberAst {
  name: string;
  value?: ExprAst;
}

export interface EnumTypeAst {
  kind: 'enum';
  name: string;
  baseWidth: number;
  signed: boolean;
  members: EnumMemberAst[];
}

export interface StructFieldAst {
  name: string;
  width: number;
  signed: boolean;
  typeName?: string;
}

export interface StructTypeAst {
  kind: 'struct';
  name: string;
  packed: boolean;
  fields: StructFieldAst[];
}

export type TypedefAst = EnumTypeAst | StructTypeAst;

export interface ParamAst {
  name: string;
  isLocal: boolean;
  signed?: boolean;
  range?: RangeAst;
  arrayRanges?: RangeAst[];
  defaultExpr?: ExprAst;
}

export interface PortAst {
  name: string;
  direction: 'input' | 'output' | 'inout';
  typeName?: string;
  interfaceName?: string;
  modportName?: string;
  signed: boolean;
  range?: RangeAst;
  packedRanges?: RangeAst[];
  line?: number;
}

export interface DeclAst {
  name: string;
  kind: 'logic' | 'reg' | 'wire' | 'int' | 'bit' | 'real' | 'event';
  typeName?: string;
  signed: boolean;
  range?: RangeAst;
  packedRanges?: RangeAst[];
  arrayRange?: RangeAst;
  arrayRanges?: RangeAst[];
  initExpr?: ExprAst;
  line?: number;
}

export interface FuncArgAst {
  name: string;
  direction: 'input' | 'output' | 'inout';
  typeName?: string;
  signed: boolean;
  range?: RangeAst;
  /** Bit width implied by primitive keyword when no explicit range is present (e.g. logic=1, int=32). */
  defaultWidth?: number;
}

export interface FunctionAst {
  name: string;
  returnTypeName?: string;
  returnSigned: boolean;
  returnRange?: RangeAst;
  args: FuncArgAst[];
  localDecls: DeclAst[];
  body: StmtAst;
}

export interface TaskAst {
  name: string;
  args: FuncArgAst[];
  localDecls: DeclAst[];
  body: StmtAst;
}

export interface SensitivityItem {
  edge: 'posedge' | 'negedge' | 'any';
  signal: string;
}

export interface ProcessAst {
  id: string;
  kind: 'always_ff' | 'always_comb' | 'always_latch' | 'always' | 'initial' | 'final';
  sensitivity: SensitivityItem[] | 'star' | 'none';
  body: StmtAst;
  line?: number;
}

export interface AssignAst {
  id: string;
  lhs: LValueAst;
  rhs: ExprAst;
  line?: number;
}

export interface PortConnAst {
  portName?: string; // undefined => positional
  expr: ExprAst;
}

export interface ParamOverrideAst {
  paramName?: string;
  expr: ExprAst;
}

export interface InstAst {
  moduleName: string;
  instanceName: string;
  paramOverrides: ParamOverrideAst[];
  portConns: PortConnAst[];
  line?: number;
}

export interface PackageAst {
  name: string;
  typedefs: TypedefAst[];
  params: ParamAst[];
  functions: FunctionAst[];
}

export interface ModportAst {
  name: string;
  members: { name: string; direction: 'input' | 'output' | 'inout' }[];
}

export interface InterfaceAst {
  name: string;
  params: ParamAst[];
  ports: PortAst[];
  decls: DeclAst[];
  assigns: AssignAst[];
  modports: Record<string, ModportAst>;
}

export type GenerateBodyItem =
  | { kind: 'assign'; assign: AssignAst }
  | { kind: 'process'; process: ProcessAst }
  | { kind: 'inst'; inst: InstAst }
  | { kind: 'decl'; decl: DeclAst }
  | { kind: 'gen'; gen: GenerateItemAst };

export type GenerateItemAst =
  | {
      kind: 'gen_for';
      varName: string;
      initExpr: ExprAst;
      condExpr: ExprAst;
      stepExpr: ExprAst;
      label?: string;
      items: GenerateBodyItem[];
    }
  | {
      kind: 'gen_if';
      condExpr: ExprAst;
      thenItems: GenerateBodyItem[];
      elseItems?: GenerateBodyItem[];
    };

export interface ModuleAst {
  name: string;
  file?: string;
  line?: number;
  imports: string[];
  params: ParamAst[];
  ports: PortAst[];
  typedefs: TypedefAst[];
  decls: DeclAst[];
  assigns: AssignAst[];
  processes: ProcessAst[];
  instances: InstAst[];
  functions: FunctionAst[];
  tasks: TaskAst[];
  generates: GenerateItemAst[];
  /** Module simulation time unit in nanoseconds (default 1 = 1ns) */
  timeUnitNs?: number;
  /** Formatted timescale string (e.g. '1ns/1ps', '10ns/1ns') */
  timescale?: string;
}

export interface ParsedDesign {
  packages: Record<string, PackageAst>;
  interfaces: Record<string, InterfaceAst>;
  globalTypedefs: Record<string, TypedefAst>;
  modules: Record<string, ModuleAst>;
  moduleOrder: string[];
  /** First detected file-level timescale directive (if any) */
  timescale?: string;
  timeUnitNs?: number;
  diagnostics: Diagnostic[];
}

// --- Statements ---
export type LValueAst =
  | { kind: 'id'; name: string }
  | { kind: 'member'; target: string; field: string }
  | { kind: 'index'; target: string; index: ExprAst }
  | { kind: 'multi_index'; target: string; indices: ExprAst[] }
  | { kind: 'slice'; target: string; msb: ExprAst; lsb: ExprAst }
  | { kind: 'indexed_part'; target: string; base: ExprAst; width: ExprAst; dir: '+' | '-' }
  | { kind: 'concat'; items: LValueAst[] };

export type StmtAst =
  | { kind: 'empty' }
  | { kind: 'block'; name?: string; stmts: StmtAst[]; localNames?: string[] }
  | { kind: 'assign'; blocking: boolean; lhs: LValueAst; rhs: ExprAst; delay?: ExprAst }
  | { kind: 'delay'; delay: ExprAst; stmt?: StmtAst }
  | { kind: 'event'; triggers: SensitivityItem[]; stmt?: StmtAst }
  | { kind: 'if'; cond: ExprAst; thenBranch: StmtAst; elseBranch?: StmtAst }
  | { kind: 'assert'; cond: ExprAst; thenBranch?: StmtAst; elseBranch?: StmtAst }
  | {
      kind: 'case';
      mode: 'case' | 'casez' | 'casex';
      expr: ExprAst;
      arms: { exprs: ExprAst[]; stmt: StmtAst }[];
      defaultStmt?: StmtAst;
    }
  | { kind: 'forever'; body: StmtAst }
  | { kind: 'repeat'; count: ExprAst; body: StmtAst }
  | { kind: 'while'; cond: ExprAst; body: StmtAst }
  | { kind: 'do_while'; body: StmtAst; cond: ExprAst }
  | { kind: 'for'; init?: StmtAst; cond?: ExprAst; step?: StmtAst; body: StmtAst }
  | { kind: 'fork'; mode: 'join' | 'join_any' | 'join_none'; stmts: StmtAst[] }
  | { kind: 'wait'; cond: ExprAst; stmt?: StmtAst }
  | { kind: 'wait_fork' }
  | { kind: 'disable_fork' }
  | { kind: 'trigger_event'; name: string }
  | { kind: 'break' }
  | { kind: 'continue' }
  | { kind: 'return'; expr?: ExprAst }
  | { kind: 'call'; name: string; args: ExprAst[] }
  | {
      kind: 'sys';
      name:
        | '$display'
        | '$write'
        | '$strobe'
        | '$monitor'
        | '$finish'
        | '$stop'
        | '$fatal'
        | '$error'
        | '$warning'
        | '$info'
        | '$readmemh'
        | '$readmemb'
        | '$fdisplay'
        | '$fwrite'
        | '$fstrobe'
        | '$fclose'
        | '$dumpfile'
        | '$dumpvars';
      args: ExprAst[];
    };

export type InsideItemAst =
  | { kind: 'val'; expr: ExprAst }
  | { kind: 'range'; lo: ExprAst; hi: ExprAst };

// --- Expressions ---
export type ExprAst =
  | { kind: 'lit'; raw: string }
  | { kind: 'real'; value: number }
  | { kind: 'str'; value: string }
  | { kind: 'time' }
  | { kind: 'sys_call'; name: string; args: ExprAst[] }
  | { kind: 'call'; name: string; args: ExprAst[] }
  | { kind: 'id'; name: string }
  | { kind: 'hier'; parts: string[] }
  | { kind: 'member'; target: ExprAst; field: string }
  | { kind: 'index'; target: ExprAst; index: ExprAst }
  | { kind: 'slice'; target: ExprAst; msb: ExprAst; lsb: ExprAst }
  | { kind: 'indexed_part'; target: ExprAst; base: ExprAst; width: ExprAst; dir: '+' | '-' }
  | { kind: 'concat'; items: ExprAst[] }
  | { kind: 'array_lit'; items: ExprAst[]; defaultExpr?: ExprAst }
  | { kind: 'rep'; count: ExprAst; items: ExprAst[] }
  | { kind: 'unary'; op: string; arg: ExprAst }
  | { kind: 'binary'; op: string; left: ExprAst; right: ExprAst }
  | { kind: 'inside'; expr: ExprAst; items: InsideItemAst[] }
  | { kind: 'size_cast'; size: ExprAst; expr: ExprAst }
  | { kind: 'ternary'; cond: ExprAst; thenExpr: ExprAst; elseExpr: ExprAst };

// --- Elaborated Design (for Simulator + 3-View Visualizer) ---
export interface ElaboratedPort {
  name: string;
  direction: 'input' | 'output' | 'inout';
  signalPath: string;
  width: number;
  connectedExpr?: string;
  connectedParentSignal?: string;
}

export interface HierarchyInstance {
  path: string;
  instanceName: string;
  moduleName: string;
  parentPath: string | null;
  children: string[];
  ports: ElaboratedPort[];
  params: Record<string, number>;
}

export interface StructFieldLayout {
  name: string;
  msb: number;
  lsb: number;
  width: number;
  signed: boolean;
}

export interface ElaboratedSignal {
  path: string;
  name: string;
  instancePath: string;
  width: number;
  signed: boolean;
  kind: 'port_in' | 'port_out' | 'port_inout' | 'reg' | 'wire' | 'mem' | 'real' | 'event';
  enumTypeName?: string;
  /** Map of canonical binary string -> enum member label */
  enumLabels?: Record<string, string>;
  /** Map of enum member label -> integer value */
  enumValues?: Record<string, number>;
  structFields?: StructFieldLayout[];
  memDepth?: number;
  memDims?: number[];
  packedDims?: number[];
  initExpr?: ExprAst;
}

export interface ElaboratedProcess {
  id: string;
  instancePath: string;
  label: string;
  kind: 'always_ff' | 'always_comb' | 'always_latch' | 'always' | 'initial' | 'final' | 'assign';
  sensitivity: SensitivityItem[] | 'star' | 'none';
  reads: string[];
  writes: string[];
  astProcess?: ProcessAst;
  astAssign?: AssignAst;
}

export interface PortBinding {
  direction: 'in' | 'out';
  srcInstancePath: string;
  dstInstancePath: string;
  srcExpr: ExprAst;
  dstSignalPath: string;
  /** Optional LValue for partial output connections like `.y(inv_out[0])` */
  dstLValue?: LValueAst;
  srcSignalPaths: string[];
}

export interface FsmStateNode {
  id: string;
  label: string;
  bits: string;
  isReset: boolean;
}

export interface FsmTransitionEdge {
  id: string;
  from: string;
  to: string;
  condition: string;
}

export interface FsmGraph {
  id: string;
  instancePath: string;
  moduleName: string;
  stateSignalPath: string;
  nextStateSignalPath?: string;
  states: FsmStateNode[];
  transitions: FsmTransitionEdge[];
}

export interface ElaboratedDesign {
  topModule: string;
  rootPath: string;
  instances: HierarchyInstance[];
  instanceMap: Record<string, HierarchyInstance>;
  signals: ElaboratedSignal[];
  signalMap: Record<string, ElaboratedSignal>;
  /** Per-instance local constants (params, localparams, enum members) */
  instanceConsts: Record<string, Record<string, LogicVec>>;
  /** Per-instance constant arrays (e.g., package localparam COEFF [0:60]) */
  instanceConstArrays: Record<string, Record<string, LogicVec[]>>;
  instanceFunctions: Record<string, Record<string, FunctionAst>>;
  instanceTasks: Record<string, Record<string, TaskAst>>;
  processes: ElaboratedProcess[];
  portBindings: PortBinding[];
  /** Maps inout port signal paths to their shared canonical parent net path */
  inoutAliases: Record<string, string>;
  /** Maps interface port member paths to their canonical interface instance signal paths */
  signalAliases: Record<string, string>;
  /** Per-instance simulation time unit in nanoseconds (from `timescale / timeunit) */
  instanceTimeUnits: Record<string, number>;
  /** Effective timescale label for top module (e.g. '1ns/1ps') */
  timescale: string;
  fsms: FsmGraph[];
  diagnostics: Diagnostic[];
}

// --- Simulation Trace & Time-Travel ---
export interface SignalChange {
  t: number;
  /** MSB-first 4-state bit string */
  v: string;
}

export interface TraceSignalMeta {
  path: string;
  name: string;
  instancePath: string;
  width: number;
  signed: boolean;
  kind: ElaboratedSignal['kind'];
  enumLabels?: Record<string, string>;
}

export interface FsmTransitionEvent {
  t: number;
  from: string;
  to: string;
}

export interface ConsoleEntry {
  t: number;
  text: string;
  level: 'info' | 'warn' | 'finish';
}

export interface SimOutputFile {
  name: string;
  content: string;
  kind: 'text' | 'vcd';
  lineCount: number;
  byteSize: number;
}

export interface SimTrace {
  topModule: string;
  endTime: number;
  timescale: string;
  timestamps: number[];
  signals: TraceSignalMeta[];
  changes: Record<string, SignalChange[]>;
  processHits: Record<number, string[]>;
  fsmTransitions: Record<string, FsmTransitionEvent[]>;
  console: ConsoleEntry[];
  outputFiles?: SimOutputFile[];
}

export interface TimeSnapshot {
  time: number;
  values: Record<string, string>;
  changedSignals: Set<string>;
  firedProcesses: Set<string>;
  activeFsmStates: Record<
    string,
    {
      stateLabel: string;
      bits: string;
      lastTransition?: FsmTransitionEvent;
    }
  >;
}

export interface SimOptions {
  topModule?: string;
  maxTime?: number;
  maxEvents?: number;
  maxDeltaPerTime?: number;
}

export interface SimStats {
  eventsProcessed: number;
  elapsedMs: number;
  finishedByDirective: boolean;
}

export interface SimResult {
  ok: boolean;
  aborted?: boolean;
  diagnostics: Diagnostic[];
  elaborated: ElaboratedDesign | null;
  trace: SimTrace | null;
  stats: SimStats;
}
