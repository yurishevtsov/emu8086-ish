// Expression evaluation and operand parsing for the 8086 assembler.

import { AsmFail, type Token } from "./asm-lexer";

export type Section = "code" | "data";
export type FixKind = "codeSeg" | "dataSeg" | "stackSeg";

export interface Reg {
  name: string;
  size: 1 | 2;
  code: number;
  sreg: boolean;
}

export interface SymInfo {
  kind: "code" | "data" | "const";
  value: number;
  section: Section;
  /** Element size of a data symbol (db=1, dw=2, dd=4). */
  size?: 1 | 2 | 4;
  /** Number of elements / total bytes of a data symbol (for `length`/`size`). */
  count?: number;
  bytes?: number;
  /** A `proc far` label. */
  far?: boolean;
}

export interface EvalCtx {
  lookup(name: string): SymInfo | undefined;
  /** Current location counter (`$`). */
  here(): number;
  /** Paragraph of a segment relative to the load segment (0 for code). */
  para(kind: FixKind): number;
}

export type Operand =
  | { kind: "reg"; reg: Reg }
  | {
      kind: "imm";
      value: number;
      fix?: FixKind;
      sym?: SymInfo;
      short: boolean;
      near: boolean;
      far: boolean;
      size?: 1 | 2 | 4;
    }
  | {
      kind: "mem";
      seg?: number;
      base?: "bx" | "bp";
      index?: "si" | "di";
      disp: number;
      size?: 1 | 2 | 4;
      sym?: SymInfo;
      short: boolean;
      near: boolean;
      far: boolean;
    }
  | { kind: "farptr"; seg: number; off: number };

const REG_LIST: [string, 1 | 2, number, boolean][] = [
  ["al", 1, 0, false], ["cl", 1, 1, false], ["dl", 1, 2, false], ["bl", 1, 3, false],
  ["ah", 1, 4, false], ["ch", 1, 5, false], ["dh", 1, 6, false], ["bh", 1, 7, false],
  ["ax", 2, 0, false], ["cx", 2, 1, false], ["dx", 2, 2, false], ["bx", 2, 3, false],
  ["sp", 2, 4, false], ["bp", 2, 5, false], ["si", 2, 6, false], ["di", 2, 7, false],
  ["es", 2, 0, true], ["cs", 2, 1, true], ["ss", 2, 2, true], ["ds", 2, 3, true],
];

export const REGS: Record<string, Reg> = {};
for (const [name, size, code, sreg] of REG_LIST) REGS[name] = { name, size, code, sreg };

const SIZE_WORDS: Record<string, 1 | 2 | 4> = { byte: 1, word: 2, dword: 4 };

/** Intermediate value while evaluating an expression. */
interface Val {
  n: number;
  base?: "bx" | "bp";
  index?: "si" | "di";
  /** A register used bare (only valid as the whole operand). */
  reg?: Reg;
  /** References memory (brackets or a data symbol). */
  mem: boolean;
  size?: 1 | 2 | 4;
  fix?: FixKind;
  sym?: SymInfo;
}

export class Cursor {
  pos = 0;
  constructor(public toks: Token[]) {}
  peek(off = 0): Token | undefined {
    return this.toks[this.pos + off];
  }
  next(): Token | undefined {
    return this.toks[this.pos++];
  }
  atEnd(): boolean {
    return this.pos >= this.toks.length;
  }
  isPunct(ch: string, off = 0): boolean {
    const t = this.peek(off);
    return t !== undefined && t.kind === "punct" && t.text === ch;
  }
  isId(name: string, off = 0): boolean {
    const t = this.peek(off);
    return t !== undefined && t.kind === "id" && t.text === name;
  }
  expectPunct(ch: string): void {
    const t = this.next();
    if (!t || t.kind !== "punct" || t.text !== ch) {
      throw new AsmFail(`expected '${ch}'${t ? ` but found '${t.raw}'` : ""}`, t?.col);
    }
  }
}

function pure(v: Val, what: string): void {
  if (v.reg || v.base || v.index) {
    throw new AsmFail(`a register cannot be used in ${what}; put it inside brackets, e.g. [bx+2]`);
  }
}

function noBareReg(v: Val): void {
  if (v.reg) {
    throw new AsmFail(`register ${v.reg.name} cannot be used in an expression; put it inside brackets, e.g. [bx+2]`);
  }
}

function add(a: Val, b: Val): Val {
  noBareReg(a);
  noBareReg(b);
  if (a.base && b.base) throw new AsmFail("only one base register (bx or bp) is allowed in an address");
  if (a.index && b.index) throw new AsmFail("only one index register (si or di) is allowed in an address");
  if (a.fix && b.fix) throw new AsmFail("two segment values cannot be added");
  return {
    n: a.n + b.n,
    base: a.base ?? b.base,
    index: a.index ?? b.index,
    mem: a.mem || b.mem,
    size: a.size ?? b.size,
    fix: a.fix ?? b.fix,
    sym: a.sym ?? b.sym,
  };
}

function sub(a: Val, b: Val): Val {
  noBareReg(a);
  pure(b, "a subtraction");
  if (b.fix) throw new AsmFail("a segment value cannot be subtracted");
  return { ...a, n: a.n - b.n };
}

function mulDiv(a: Val, b: Val, op: string): Val {
  pure(a, "a product");
  pure(b, "a product");
  if (a.fix || b.fix) throw new AsmFail(`'${op}' cannot be applied to a segment value`);
  if (op === "*") return { n: a.n * b.n, mem: false };
  if (b.n === 0) throw new AsmFail("division by zero in expression");
  if (op === "mod") return { n: a.n % b.n, mem: false };
  return { n: Math.trunc(a.n / b.n), mem: false };
}

function charValue(t: Token): number {
  if (t.text.length === 0 || t.text.length > 2) {
    throw new AsmFail(`string '${t.text}' is too long for a numeric value (1 or 2 characters)`, t.col);
  }
  let n = 0;
  for (const ch of t.text) n = (n << 8) | (ch.charCodeAt(0) & 0xff);
  return n;
}

export class ExprParser {
  private depth = 0;
  constructor(private cur: Cursor, private ctx: EvalCtx) {}

  expr(): Val {
    let v = this.term();
    for (;;) {
      if (this.cur.isPunct("+")) {
        this.cur.next();
        v = add(v, this.term());
      } else if (this.cur.isPunct("-")) {
        this.cur.next();
        v = sub(v, this.term());
      } else if (this.cur.isPunct("[")) {
        // juxtaposition: var[bx], [bx][si]
        v = add(v, this.bracket());
      } else {
        return v;
      }
    }
  }

  private term(): Val {
    let v = this.unary();
    for (;;) {
      if (this.cur.isPunct("*") || this.cur.isPunct("/")) {
        const op = this.cur.next()!.text;
        v = mulDiv(v, this.unary(), op);
      } else if (this.cur.isId("mod")) {
        this.cur.next();
        v = mulDiv(v, this.unary(), "mod");
      } else {
        return v;
      }
    }
  }

  private unary(): Val {
    if (this.cur.isPunct("-")) {
      this.cur.next();
      const v = this.unary();
      pure(v, "a negation");
      if (v.fix) throw new AsmFail("a segment value cannot be negated");
      return { n: -v.n, mem: false };
    }
    if (this.cur.isPunct("+")) {
      this.cur.next();
      return this.unary();
    }
    if (this.cur.isId("not")) {
      this.cur.next();
      const v = this.unary();
      pure(v, "'not'");
      return { n: ~v.n, mem: false };
    }
    return this.primary();
  }

  private bracket(): Val {
    this.cur.expectPunct("[");
    this.depth++;
    const v = this.expr();
    this.depth--;
    this.cur.expectPunct("]");
    if (v.reg) throw new AsmFail(`only bx, bp, si and di can address memory, not ${v.reg.name}`);
    return { ...v, mem: true };
  }

  private primary(): Val {
    const t = this.cur.next();
    if (!t) throw new AsmFail("expected a number, label or '(' but the operand ended");
    if (t.kind === "num") return { n: t.value, mem: false };
    if (t.kind === "str") return { n: charValue(t), mem: false };
    if (t.kind === "punct") {
      if (t.text === "$") return { n: this.ctx.here(), mem: false };
      if (t.text === "(") {
        const v = this.expr();
        this.cur.expectPunct(")");
        return v;
      }
      if (t.text === "[") {
        this.cur.pos--;
        return this.bracket();
      }
      throw new AsmFail(`expected a number, label or '(' but found '${t.raw}'`, t.col);
    }
    // identifier
    const name = t.text;
    if (name === "offset") {
      const v = this.unary();
      pure(v, "'offset'");
      return { n: v.n, mem: false, fix: v.fix, sym: v.sym };
    }
    if (name === "seg") {
      const v = this.unary();
      pure(v, "'seg'");
      if (!v.sym || v.sym.kind === "const") throw new AsmFail("'seg' needs a label or variable", t.col);
      const kind: FixKind = v.sym.section === "data" ? "dataSeg" : "codeSeg";
      return { n: this.ctx.para(kind), mem: false, fix: kind };
    }
    if (name === "low" || name === "high") {
      const v = this.unary();
      pure(v, `'${name}'`);
      return { n: name === "low" ? v.n & 0xff : (v.n >> 8) & 0xff, mem: false };
    }
    if (name === "length" || name === "size" || name === "lengthof" || name === "sizeof") {
      const id = this.cur.next();
      if (!id || id.kind !== "id") throw new AsmFail(`'${name}' needs a variable name`, t.col);
      const s = this.ctx.lookup(id.text);
      if (!s) throw new AsmFail(`undefined symbol '${id.raw}'`, id.col);
      if (s.kind !== "data") throw new AsmFail(`'${name}' needs a variable, but '${id.raw}' is not one`, id.col);
      const n = name.startsWith("length") ? (s.count ?? 1) : (s.bytes ?? s.size ?? 1);
      return { n, mem: false };
    }
    if (name === "@data" || name === "@code" || name === "@stack") {
      const kind: FixKind = name === "@data" ? "dataSeg" : name === "@code" ? "codeSeg" : "stackSeg";
      return { n: this.ctx.para(kind), mem: false, fix: kind };
    }
    const reg = REGS[name];
    if (reg) {
      if (this.depth === 0) return { n: 0, mem: false, reg };
      if (name === "bx" || name === "bp") return { n: 0, mem: false, base: name };
      if (name === "si" || name === "di") return { n: 0, mem: false, index: name };
      throw new AsmFail(`only bx, bp, si and di can address memory, not ${name}`, t.col);
    }
    if (name in SIZE_WORDS || name === "ptr" || name === "short" || name === "near" || name === "far") {
      throw new AsmFail(`'${t.raw}' must come at the start of the operand (e.g. byte ptr [bx])`, t.col);
    }
    const sym = this.ctx.lookup(name);
    if (!sym) throw new AsmFail(`undefined symbol '${t.raw}'`, t.col);
    if (sym.kind === "data") return { n: sym.value, mem: true, size: sym.size, sym };
    return { n: sym.value, mem: false, sym };
  }
}

/** Parse one instruction operand (the tokens between commas). */
export function parseOperand(toks: Token[], ctx: EvalCtx): Operand {
  const cur = new Cursor(toks);
  let size: 1 | 2 | 4 | undefined;
  let short = false;
  let near = false;
  let far = false;
  for (;;) {
    const t = cur.peek();
    if (!t || t.kind !== "id") break;
    if (t.text === "short") {
      short = true;
      cur.next();
    } else if (t.text === "near" || t.text === "far") {
      if (t.text === "near") near = true;
      else far = true;
      cur.next();
      if (cur.isId("ptr")) cur.next();
    } else if (t.text in SIZE_WORDS) {
      size = SIZE_WORDS[t.text];
      cur.next();
      if (cur.isId("ptr")) cur.next();
    } else {
      break;
    }
  }
  let seg: number | undefined;
  const t0 = cur.peek();
  if (t0 && t0.kind === "id" && REGS[t0.text]?.sreg && cur.isPunct(":", 1)) {
    seg = REGS[t0.text].code;
    cur.pos += 2;
  }
  if (cur.atEnd()) throw new AsmFail("missing operand", t0?.col);
  const p = new ExprParser(cur, ctx);
  const v = p.expr();
  if (cur.isPunct(":")) {
    cur.next();
    const off = p.expr();
    pure(v, "a far pointer");
    pure(off, "a far pointer");
    if (!cur.atEnd()) throw new AsmFail(`unexpected '${cur.peek()!.raw}' after the far pointer`, cur.peek()!.col);
    return { kind: "farptr", seg: v.n & 0xffff, off: off.n & 0xffff };
  }
  if (!cur.atEnd()) {
    const t = cur.peek()!;
    throw new AsmFail(`unexpected '${t.raw}' in operand`, t.col);
  }
  if (v.reg) {
    if (seg !== undefined) throw new AsmFail(`a segment override cannot be applied to register ${v.reg.name}`);
    if (size !== undefined && size !== v.reg.size) {
      throw new AsmFail(`${v.reg.name} is a ${v.reg.size === 1 ? "byte" : "word"} register; '${size === 1 ? "byte" : "word"} ptr' does not apply`);
    }
    return { kind: "reg", reg: v.reg };
  }
  if (v.mem || v.base || v.index || seg !== undefined) {
    if (v.fix) throw new AsmFail("a segment value cannot be used as an address");
    return {
      kind: "mem",
      seg,
      base: v.base,
      index: v.index,
      disp: v.n,
      size: size ?? v.size,
      sym: v.sym,
      short,
      near,
      far,
    };
  }
  return { kind: "imm", value: v.n, fix: v.fix, sym: v.sym, short, near, far, size };
}

/** Evaluate a whole token list as a pure numeric expression (directive arguments). */
export function evalNumber(toks: Token[], ctx: EvalCtx, what: string): { n: number; fix?: FixKind; sym?: SymInfo } {
  if (toks.length === 0) throw new AsmFail(`${what} expects a value`);
  const cur = new Cursor(toks);
  const v = new ExprParser(cur, ctx).expr();
  if (!cur.atEnd()) {
    const t = cur.peek()!;
    throw new AsmFail(`unexpected '${t.raw}' in ${what}`, t.col);
  }
  pure(v, what);
  return { n: v.n, fix: v.fix, sym: v.sym };
}
