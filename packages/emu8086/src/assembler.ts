// Two-pass (with relaxation) 8086 assembler in MASM/TASM/emu8086 syntax.
// Public API per the design doc: assemble(), load(), AsmError, AsmLine, AsmResult.
// Lexing lives in asm-lexer.ts, operands/expressions in asm-operands.ts and the
// opcode encoder in asm-encode.ts.

import { AsmFail, splitCommas, tokenize, type Token } from "./asm-lexer";
import { encode, isJcc, isMnemonic, PREFIXES, type Fixup } from "./asm-encode";
import {
  evalNumber,
  parseOperand,
  REGS,
  type EvalCtx,
  type FixKind,
  type Section,
  type SymInfo,
} from "./asm-operands";
import type { Cpu } from "./cpu";

/** `col` is 1-based and points at the start of the offending token when the assembler knows it. */
export interface AsmError {
  line: number;
  col?: number;
  message: string;
}

/** addr = offset within the image (for "com", CS:origin is image offset 0). */
export interface AsmLine {
  line: number;
  addr: number;
  bytes: number[];
}

/**
 * Addition to the contract: a word in the image that holds a segment paragraph
 * *relative to the load segment* (`@data`, `@code`, `@stack`, `seg x`, the segment
 * half of `call far ptr label` and of `dd label`). The image already contains the
 * relative paragraph (0 for code, the data/stack paragraph index for small); `load`
 * adds `baseSeg` to the little-endian word at `offset`.
 */
export type FixupKind = FixKind;
export interface AsmFixup {
  offset: number;
  kind: FixupKind;
}

export interface AsmResult {
  ok: boolean;
  errors: AsmError[];
  /**
   * Non-fatal findings, same shape as errors (`ok` ignores them): unreferenced
   * labels, jumps/calls into data, `ret` outside a proc, a proc without `ret`
   * and a `.model small` program that never loads DS.
   */
  warnings: AsmError[];
  /** Flat bytes, code first; .data placed after, paragraph-aligned. */
  image: Uint8Array;
  /** Offset the image is loaded at within CS (0x100 for COM, 0 for .model). */
  origin: number;
  /** Relative segments; load() adds baseSeg to cs/ds/ss. */
  entry: { cs: number; ip: number; ds: number; ss: number; sp: number };
  lines: AsmLine[];
  labels: Record<string, number>;
  model: "com" | "small";
  fixups: AsmFixup[];
}

type Model = "com" | "small";

type Stmt =
  | { kind: "none" }
  | { kind: "instr"; mnemonic: string; col: number; prefixes: string[]; operands: Token[][] }
  | { kind: "data"; name?: Token; unit: 1 | 2 | 4; items: Token[] }
  | { kind: "equ"; name: Token; expr: Token[]; redefinable: boolean }
  | { kind: "proc"; name: Token; far: boolean }
  | { kind: "endp" }
  | { kind: "labeldef"; name: Token; size: 1 | 2 | 4 }
  | { kind: "directive"; name: string; args: Token[] };

interface ParsedLine {
  line: number;
  labels: Token[];
  stmt: Stmt;
  /** Column of the statement's first token after the labels (fallback for errors without one). */
  stmtCol?: number;
  error?: AsmFail;
}

const DATA_UNITS: Record<string, 1 | 2 | 4> = { db: 1, dw: 2, dd: 4 };
const SIZE_WORDS: Record<string, 1 | 2 | 4> = { byte: 1, word: 2, dword: 4 };
const DIRECTIVES = new Set([
  "org", ".model", ".stack", ".data", ".data?", ".const", ".code", ".startup", ".exit", "end",
  "assume", ".8086", ".186", ".286", ".386", ".486", ".586", ".686", "title", "page", ".list",
  ".nolist", "dosseg", ".dosseg", "name", "public", "even", "align", "include", "extrn", "extern",
]);
const UNSUPPORTED_BLOCKS = new Set(["segment", "ends", "macro", "endm", "struc", "struct"]);

function parseLine(text: string, line: number): ParsedLine {
  let toks: Token[];
  try {
    toks = tokenize(text);
  } catch (e) {
    return { line, labels: [], stmt: { kind: "none" }, error: e as AsmFail };
  }
  const labels: Token[] = [];
  while (toks.length >= 2 && toks[0].kind === "id" && toks[1].kind === "punct" && toks[1].text === ":") {
    labels.push(toks[0]);
    toks = toks.slice(2);
  }
  const stmtCol = toks[0]?.col;
  const done = (stmt: Stmt, error?: AsmFail): ParsedLine => ({ line, labels, stmt, stmtCol, error });
  if (toks.length === 0) return done({ kind: "none" });
  const t0 = toks[0];
  if (t0.kind !== "id") {
    return done({ kind: "none" }, new AsmFail(`expected an instruction or directive but found '${t0.raw}'`, t0.col));
  }
  const t1 = toks[1];
  if (t0.text in DATA_UNITS) return done({ kind: "data", unit: DATA_UNITS[t0.text], items: toks.slice(1) });
  if (t1 && t1.kind === "id") {
    if (t1.text in DATA_UNITS) return done({ kind: "data", name: t0, unit: DATA_UNITS[t1.text], items: toks.slice(2) });
    if (t1.text === "equ") return done({ kind: "equ", name: t0, expr: toks.slice(2), redefinable: false });
    if (t1.text === "proc") {
      const far = toks[2] !== undefined && toks[2].kind === "id" && toks[2].text === "far";
      return done({ kind: "proc", name: t0, far });
    }
    if (t1.text === "endp") return done({ kind: "endp" });
    if (t1.text === "label") {
      const sz = toks[2] && toks[2].kind === "id" ? SIZE_WORDS[toks[2].text] : undefined;
      if (sz === undefined) return done({ kind: "none" }, new AsmFail("'label' expects byte, word or dword", t1.col));
      return done({ kind: "labeldef", name: t0, size: sz });
    }
    if (UNSUPPORTED_BLOCKS.has(t1.text)) {
      return done({ kind: "none" }, new AsmFail(`'${t1.raw}' is not supported; use .model small with .code and .data`, t1.col));
    }
  }
  if (t1 && t1.kind === "punct" && t1.text === "=") {
    return done({ kind: "equ", name: t0, expr: toks.slice(2), redefinable: true });
  }
  const prefixes: string[] = [];
  let i = 0;
  while (i < toks.length && toks[i].kind === "id" && toks[i].text in PREFIXES) prefixes.push(toks[i++].text);
  if (prefixes.length > 0 && i >= toks.length) {
    return done({ kind: "instr", mnemonic: "", col: t0.col, prefixes, operands: [] });
  }
  const mt = toks[i];
  if (mt.kind === "id" && isMnemonic(mt.text)) {
    const rest = toks.slice(i + 1);
    return done({ kind: "instr", mnemonic: mt.text, col: mt.col, prefixes, operands: rest.length ? splitCommas(rest) : [] });
  }
  if (prefixes.length === 0 && DIRECTIVES.has(t0.text)) {
    return done({ kind: "directive", name: t0.text, args: toks.slice(1) });
  }
  return done({ kind: "none" }, new AsmFail(`unknown instruction or directive '${mt.raw}'`, mt.col));
}

interface Layout {
  dataPara: number;
  stackPara: number;
}

interface LineRec {
  line: number;
  section: Section;
  off: number;
  bytes: number[];
}

interface SecFixup {
  section: Section;
  off: number;
  kind: FixKind;
}

interface PassResult {
  syms: Map<string, SymInfo>;
  names: Map<string, string>;
  layout: Layout;
  code: number[];
  data: number[];
  origin: number;
  entryIp?: number;
  stackSize: number;
  lineRecs: LineRec[];
  fixups: SecFixup[];
  errors: Map<number, AsmError>;
  warnings: AsmError[];
  changed: boolean;
}

/** An open `proc` while its body is being assembled. */
interface OpenProc {
  name: Token;
  line: number;
  far: boolean;
  value: number;
  /** Saw ret/retn/retf or `.exit` inside the body. */
  returns: boolean;
}

const JUMPS = new Set(["jmp", "call"]);
const RET_MNEMONICS = new Set(["ret", "retn", "retf"]);

/** First identifier of an operand that names a data symbol (for the "jump into data" warning). */
function dataSymbolName(toks: Token[], lookup: (name: string) => SymInfo | undefined): string | undefined {
  for (const t of toks) {
    if (t.kind === "id" && lookup(t.text)?.kind === "data") return t.raw;
  }
  return undefined;
}

function runPass(
  lines: ParsedLine[],
  model: Model,
  prevSyms: Map<string, SymInfo>,
  prevLayout: Layout,
  wide: Set<string>,
): PassResult {
  const syms = new Map<string, SymInfo>();
  const names = new Map<string, string>();
  const defined = new Set<string>();
  const code: number[] = [];
  const data: number[] = [];
  const lineRecs: LineRec[] = [];
  const fixups: SecFixup[] = [];
  const errors = new Map<number, AsmError>();
  const warnings: AsmError[] = [];
  const procStack: OpenProc[] = [];
  /** Procs whose `endp` was seen; the "no ret" warning waits for `end` to know the entry proc. */
  const closedProcs: OpenProc[] = [];
  /** Code labels (`x:` and `proc` names) with where they were defined, for the unused-label warning. */
  const codeLabels: { tok: Token; line: number; value: number; section: Section }[] = [];
  /** Symbols looked up by some expression in this pass. */
  const used = new Set<string>();
  let dsLoaded = false;
  let modelLine: ParsedLine | undefined;
  let section: Section = "code";
  let origin = model === "com" ? 0x100 : 0;
  let entryIp: number | undefined;
  let stackSize = 256;
  let changed = false;

  const buf = (): number[] => (section === "code" ? code : data);
  const here = (): number => (section === "code" ? (model === "com" ? origin : 0) + code.length : data.length);
  const symSection = (): Section => (model === "com" ? "code" : section);
  const ctx: EvalCtx = {
    lookup: (name) => {
      used.add(name);
      return syms.get(name) ?? prevSyms.get(name);
    },
    here,
    para: (kind) => {
      if (model === "com") return 0;
      if (kind === "dataSeg") return prevLayout.dataPara;
      if (kind === "stackSeg") return prevLayout.stackPara;
      return 0;
    },
  };

  const fail = (msg: string, col?: number): never => {
    throw new AsmFail(msg, col);
  };

  /** Run `f`; an AsmFail without a column gets `col` (the start of the construct being parsed). */
  const withCol = <T>(f: () => T, col: number | undefined): T => {
    try {
      return f();
    } catch (e) {
      if (e instanceof AsmFail && e.col === undefined) e.col = col;
      throw e;
    }
  };

  const warn = (line: number, col: number | undefined, message: string): void => {
    warnings.push({ line, col, message });
  };

  const define = (tok: Token, info: SymInfo, redefinable = false): void => {
    const l = tok.raw.toLowerCase();
    if (REGS[l] || isMnemonic(l) || l in PREFIXES || l in DATA_UNITS) {
      fail(`'${tok.raw}' is a reserved word and cannot be used as a name`, tok.col);
    }
    if (defined.has(l)) fail(`duplicate symbol '${tok.raw}'`, tok.col);
    if (!redefinable) defined.add(l);
    syms.set(l, info);
    names.set(l, tok.raw);
  };

  const emit = (line: number, bytes: number[], fx: Fixup[] = []): void => {
    const b = buf();
    const off = b.length;
    // COM has a single segment: every segment value is the code segment.
    for (const f of fx) fixups.push({ section, off: off + f.at, kind: model === "com" ? "codeSeg" : f.kind });
    for (const x of bytes) b.push(x & 0xff);
    if (bytes.length > 0) lineRecs.push({ line, section, off, bytes });
  };

  const noBytesYet = (): boolean => code.length === 0 && data.length === 0;

  /** Expand a db/dw/dd item list into bytes; returns the element count. */
  const dataItems = (toks: Token[], unit: 1 | 2 | 4, bytes: number[], fx: Fixup[]): number => {
    if (toks.length === 0) fail("expected data values after db/dw/dd");
    let count = 0;
    for (const part of splitCommas(toks)) {
      if (part.length === 0) fail("expected a value between the commas");
      if (part.length === 1 && part[0].kind === "punct" && part[0].text === "?") {
        for (let k = 0; k < unit; k++) bytes.push(0);
        count++;
        continue;
      }
      if (part.length === 1 && part[0].kind === "str" && unit === 1) {
        for (const ch of part[0].text) bytes.push(ch.charCodeAt(0) & 0xff);
        count += part[0].text.length;
        continue;
      }
      let depth = 0;
      let dupAt = -1;
      for (let k = 0; k < part.length; k++) {
        const t = part[k];
        if (t.kind === "punct" && (t.text === "(" || t.text === "[")) depth++;
        else if (t.kind === "punct" && (t.text === ")" || t.text === "]")) depth--;
        else if (depth === 0 && t.kind === "id" && t.text === "dup") {
          dupAt = k;
          break;
        }
      }
      if (dupAt >= 0) {
        const n = evalNumber(part.slice(0, dupAt), ctx, "dup count").n;
        if (n < 0 || n > 65536) fail(`dup count ${n} must be 0..65536`, part[dupAt].col);
        const inner = part.slice(dupAt + 1);
        const open = inner[0];
        const close = inner[inner.length - 1];
        if (!open || open.kind !== "punct" || open.text !== "(" || !close || close.kind !== "punct" || close.text !== ")") {
          fail("'dup' needs its values in parentheses: n dup(...)", part[dupAt].col);
        }
        const tmp: number[] = [];
        const tmpFx: Fixup[] = [];
        const c = dataItems(inner.slice(1, -1), unit, tmp, tmpFx);
        for (let k = 0; k < n; k++) {
          for (const f of tmpFx) fx.push({ at: bytes.length + f.at, kind: f.kind });
          for (const x of tmp) bytes.push(x);
        }
        count += c * n;
        continue;
      }
      const v = withCol(() => evalNumber(part, ctx, "data value"), part[0].col);
      if (unit === 1) {
        if (v.fix) fail("a segment value needs dw, not db", part[0].col);
        if (v.n < -128 || v.n > 255) fail(`value ${v.n} does not fit in a byte (-128..255)`, part[0].col);
        bytes.push(v.n & 0xff);
      } else if (unit === 2) {
        if (!v.fix && (v.n < -32768 || v.n > 65535)) fail(`value ${v.n} does not fit in a word (-32768..65535)`, part[0].col);
        if (v.fix) fx.push({ at: bytes.length, kind: v.fix });
        bytes.push(v.n & 0xff, (v.n >> 8) & 0xff);
      } else {
        if (v.sym && v.sym.kind !== "const" && !v.fix) {
          // dd label = far pointer (offset, segment)
          const kind: FixKind = v.sym.section === "data" ? "dataSeg" : "codeSeg";
          const para = ctx.para(kind);
          bytes.push(v.n & 0xff, (v.n >> 8) & 0xff);
          fx.push({ at: bytes.length, kind });
          bytes.push(para & 0xff, (para >> 8) & 0xff);
        } else {
          if (v.fix) fail("a segment value needs dw, not dd", part[0].col);
          if (v.n < -2147483648 || v.n > 4294967295) fail(`value ${v.n} does not fit in a dword`, part[0].col);
          const u = v.n >>> 0;
          bytes.push(u & 0xff, (u >>> 8) & 0xff, (u >>> 16) & 0xff, (u >>> 24) & 0xff);
        }
      }
      count++;
    }
    return count;
  };

  const directive = (pl: ParsedLine, name: string, args: Token[]): boolean => {
    switch (name) {
      case "org":
        if (model !== "com") fail("org is only supported in COM programs (no .model, or .model tiny)");
        if (!noBytesYet()) fail("org must come before any code or data");
        origin = evalNumber(args, ctx, "org").n & 0xffff;
        return false;
      case ".model": {
        if (!noBytesYet()) fail(".model must come before any code or data");
        const m = args[0];
        if (!m || m.kind !== "id" || (m.text !== "small" && m.text !== "tiny")) {
          fail(`only .model small and .model tiny are supported${m ? `, not '${m.raw}'` : ""}`, m?.col);
        }
        modelLine = pl;
        return false;
      }
      case ".stack":
        if (args.length > 0) stackSize = evalNumber(args, ctx, ".stack").n;
        if (stackSize < 2 || stackSize > 0xfffe) fail(`.stack size ${stackSize} must be 2..65534`);
        return false;
      case ".data":
      case ".data?":
      case ".const":
        if (model === "small") section = "data";
        return false;
      case ".code":
        section = "code";
        return false;
      case ".startup": {
        const kind: FixKind = model === "small" ? "dataSeg" : "codeSeg";
        const para = ctx.para(kind);
        emit(pl.line, [0xb8, para & 0xff, (para >> 8) & 0xff, 0x8e, 0xd8], [{ at: 1, kind }]);
        dsLoaded = true;
        return false;
      }
      case ".exit":
        if (procStack.length > 0) procStack[procStack.length - 1].returns = true;
        if (args.length > 0) {
          const n = evalNumber(args, ctx, ".exit").n;
          if (n < 0 || n > 255) fail(`exit code ${n} must be 0..255`);
          emit(pl.line, [0xb8, n, 0x4c, 0xcd, 0x21]);
        } else {
          emit(pl.line, [0xb4, 0x4c, 0xcd, 0x21]);
        }
        return false;
      case "end":
        if (args.length > 0) {
          const v = evalNumber(args, ctx, "end");
          const sym = v.sym;
          if (!sym || sym.kind !== "code") {
            throw new AsmFail("'end' expects the entry label (a code label or proc)", args[0].col);
          }
          if (model === "small" && sym.section !== "code") fail("the entry label must be in the code segment", args[0].col);
          entryIp = v.n;
        }
        return true;
      case "even":
      case "align": {
        let a = 2;
        if (name === "align") {
          a = evalNumber(args, ctx, "align").n;
          if (a < 1 || a > 256 || (a & (a - 1)) !== 0) fail(`align ${a} must be a power of two up to 256`);
        }
        const pad: number[] = [];
        while ((buf().length + pad.length) % a !== 0) pad.push(section === "code" ? 0x90 : 0);
        emit(pl.line, pad);
        return false;
      }
      case ".186":
      case ".286":
      case ".386":
      case ".486":
      case ".586":
      case ".686":
        fail(`only 8086 instructions are supported; '${name}' is not available`);
        break;
      case "include":
        fail("include is not supported; paste the included code into the program");
        break;
      case "extrn":
      case "extern":
        fail(`'${name}' is not supported; the program must be a single module`);
        break;
      default:
        // assume, .8086, title, page, .list, .nolist, dosseg, name, public: nothing to do
        return false;
    }
    return false;
  };

  for (let i = 0; i < lines.length; i++) {
    const pl = lines[i];
    const record = (e: AsmFail): void => {
      if (!errors.has(pl.line)) errors.set(pl.line, { line: pl.line, col: e.col ?? pl.stmtCol, message: e.message });
    };
    if (pl.error) {
      record(pl.error);
      continue;
    }
    let ended = false;
    try {
      for (const lab of pl.labels) {
        define(lab, { kind: "code", value: here(), section: symSection() });
        codeLabels.push({ tok: lab, line: pl.line, value: here(), section: symSection() });
      }
      const st = pl.stmt;
      switch (st.kind) {
        case "none":
          break;
        case "instr": {
          const ops = st.operands.map((t) => withCol(() => parseOperand(t, ctx), t[0]?.col));
          const mn = st.mnemonic;
          const inProc = procStack[procStack.length - 1];
          if (RET_MNEMONICS.has(mn)) {
            if (inProc) inProc.returns = true;
            else if (model === "small") warn(pl.line, st.col, `'${mn}' outside any proc: in .model small the program should end with .exit or int 21h (AH=4Ch)`);
          }
          if ((JUMPS.has(mn) || isJcc(mn)) && st.operands.length === 1) {
            const target = dataSymbolName(st.operands[0], (name) => syms.get(name) ?? prevSyms.get(name));
            if (target !== undefined) warn(pl.line, st.operands[0][0].col, `'${mn}' target '${target}' is data (db/dw/dd), not code`);
          }
          if (
            (mn === "mov" || mn === "pop") && ops[0]?.kind === "reg" && ops[0].reg.name === "ds"
          ) dsLoaded = true;
          if (mn === "lds") dsLoaded = true;
          const relax = {
            isWide: (slot: string) => wide.has(`${i}:${slot}`),
            widen: (slot: string) => {
              const key = `${i}:${slot}`;
              if (!wide.has(key)) {
                wide.add(key);
                changed = true;
              }
            },
          };
          const enc = withCol(
            () =>
              encode(mn, st.prefixes, ops, {
                loc: here(),
                farProc: inProc !== undefined && inProc.far,
                relax,
                para: ctx.para,
              }),
            st.col,
          );
          emit(pl.line, enc.bytes, enc.fixups);
          break;
        }
        case "data": {
          const info: SymInfo = { kind: "data", value: here(), section: symSection(), size: st.unit, count: 0, bytes: 0 };
          if (st.name) define(st.name, info);
          const bytes: number[] = [];
          const fx: Fixup[] = [];
          info.count = dataItems(st.items, st.unit, bytes, fx);
          info.bytes = bytes.length;
          emit(pl.line, bytes, fx);
          break;
        }
        case "equ": {
          const v = evalNumber(st.expr, ctx, st.redefinable ? "'='" : "equ");
          define(st.name, { kind: "const", value: v.n, section: symSection() }, st.redefinable);
          break;
        }
        case "proc":
          define(st.name, { kind: "code", value: here(), section: symSection(), far: st.far });
          codeLabels.push({ tok: st.name, line: pl.line, value: here(), section: symSection() });
          procStack.push({ name: st.name, line: pl.line, far: st.far, value: here(), returns: false });
          break;
        case "endp": {
          if (procStack.length === 0) fail("endp without a matching proc", pl.stmtCol);
          const p = procStack.pop()!;
          closedProcs.push(p);
          break;
        }
        case "labeldef":
          define(st.name, { kind: "data", value: here(), section: symSection(), size: st.size, count: 1, bytes: st.size });
          break;
        case "directive":
          ended = directive(pl, st.name, st.args);
          break;
      }
    } catch (e) {
      if (!(e instanceof AsmFail)) throw e;
      record(e);
      // keep the layout stable so later labels and messages stay right
      if (e.bytes) emit(pl.line, e.bytes);
    }
    if (ended) break;
  }

  // ---- warnings that need the whole program ---------------------------------
  const entry = entryIp ?? (model === "com" ? origin : 0);
  const isEntry = (value: number, sec: Section): boolean => value === entry && sec === "code";
  for (const l of codeLabels) {
    const key = l.tok.text;
    if (used.has(key) || isEntry(l.value, l.section)) continue;
    warn(l.line, l.tok.col, `label '${l.tok.raw}' is defined but never referenced`);
  }
  for (const p of closedProcs) {
    if (p.returns || isEntry(p.value, "code")) continue;
    warn(p.line, p.name.col, `proc '${p.name.raw}' has no ret before endp; a call to it would run past its end`);
  }
  if (model === "small" && !dsLoaded) {
    warn(
      modelLine?.line ?? 1,
      modelLine?.stmtCol,
      "the program never loads DS; in .model small put mov ax, @data / mov ds, ax before using the data",
    );
  }
  warnings.sort((a, b) => a.line - b.line || (a.col ?? 0) - (b.col ?? 0));

  const dataPara = model === "small" ? Math.ceil(code.length / 16) : 0;
  const stackPara = model === "small" ? dataPara + Math.ceil(data.length / 16) : 0;
  return {
    syms,
    names,
    layout: { dataPara, stackPara },
    code,
    data,
    origin,
    entryIp,
    stackSize,
    lineRecs,
    fixups,
    errors,
    warnings,
    changed,
  };
}

function sameSyms(a: Map<string, SymInfo>, b: Map<string, SymInfo>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    const o = b.get(k);
    if (!o || o.kind !== v.kind || o.value !== v.value || o.size !== v.size || o.section !== v.section) return false;
  }
  return true;
}

const MAX_PASSES = 40;

export function assemble(src: string): AsmResult {
  const lines = src.split(/\r?\n/).map((text, i) => parseLine(text, i + 1));
  let model: Model = "com";
  for (const pl of lines) {
    if (pl.stmt.kind === "directive" && pl.stmt.name === ".model") {
      const m = pl.stmt.args[0];
      model = m && m.kind === "id" && m.text === "tiny" ? "com" : "small";
      break;
    }
  }

  const wide = new Set<string>();
  let prevSyms = new Map<string, SymInfo>();
  let prevLayout: Layout = { dataPara: 0, stackPara: 0 };
  let res = runPass(lines, model, prevSyms, prevLayout, wide);
  let converged = false;
  for (let pass = 1; pass < MAX_PASSES; pass++) {
    const stable =
      !res.changed &&
      sameSyms(res.syms, prevSyms) &&
      res.layout.dataPara === prevLayout.dataPara &&
      res.layout.stackPara === prevLayout.stackPara;
    if (stable) {
      converged = true;
      break;
    }
    prevSyms = res.syms;
    prevLayout = res.layout;
    res = runPass(lines, model, prevSyms, prevLayout, wide);
  }

  const errors = [...res.errors.values()].sort((a, b) => a.line - b.line);
  if (!converged) errors.unshift({ line: 1, message: `assembler did not converge after ${MAX_PASSES} passes` });

  const dataStart = res.layout.dataPara * 16;
  const imageLen = model === "small" && res.data.length > 0 ? dataStart + res.data.length : res.code.length;
  const image = new Uint8Array(imageLen);
  image.set(res.code, 0);
  if (model === "small" && res.data.length > 0) image.set(res.data, dataStart);
  const secBase = (s: Section): number => (s === "data" && model === "small" ? dataStart : 0);

  const asmLines: AsmLine[] = res.lineRecs.map((r) => ({ line: r.line, addr: secBase(r.section) + r.off, bytes: r.bytes }));
  const fixups: AsmFixup[] = res.fixups.map((f) => ({ offset: secBase(f.section) + f.off, kind: f.kind }));
  const labels: Record<string, number> = {};
  for (const [l, s] of res.syms) {
    if (s.kind !== "const") labels[res.names.get(l) ?? l] = s.value;
  }
  const entry =
    model === "com"
      ? { cs: 0, ip: res.entryIp ?? res.origin, ds: 0, ss: 0, sp: 0xfffe }
      : { cs: 0, ip: res.entryIp ?? 0, ds: 0, ss: res.layout.stackPara, sp: res.stackSize & 0xfffe };

  return {
    ok: errors.length === 0,
    errors,
    warnings: res.warnings,
    image,
    origin: model === "com" ? res.origin : 0,
    entry,
    lines: asmLines,
    labels,
    model,
    fixups,
  };
}

/**
 * Place the image in memory and set the entry registers.
 * COM: CS=DS=ES=SS=baseSeg, IP=origin, SP=0xFFFE, `int 20h` at CS:0000 and a 0 pushed so `ret` exits.
 * small: code at baseSeg, data at the next paragraph, stack after the data; DS=ES=baseSeg.
 */
export function load(cpu: Cpu, r: AsmResult, baseSeg = 0x1000): void {
  const img = Uint8Array.from(r.image);
  for (const f of r.fixups) {
    const v = (img[f.offset] | (img[f.offset + 1] << 8)) + baseSeg;
    img[f.offset] = v & 0xff;
    img[f.offset + 1] = (v >> 8) & 0xff;
  }
  const base = cpu.linear(baseSeg, r.origin);
  for (let i = 0; i < img.length; i++) cpu.writeByte(base + i, img[i]);
  const s = cpu.state;
  s.cs = (baseSeg + r.entry.cs) & 0xffff;
  s.ip = r.entry.ip & 0xffff;
  s.ds = (baseSeg + r.entry.ds) & 0xffff;
  s.es = s.ds;
  s.ss = (baseSeg + r.entry.ss) & 0xffff;
  s.sp = r.entry.sp & 0xffff;
  s.halted = false;
  if (r.model === "com") {
    if (r.origin >= 2) {
      cpu.writeByte(cpu.linear(s.cs, 0), 0xcd);
      cpu.writeByte(cpu.linear(s.cs, 1), 0x20);
    }
    cpu.push(0);
  }
}
