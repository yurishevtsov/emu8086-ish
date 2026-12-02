// Instruction encoding for the 8086 assembler. Pure: operands in, bytes out.
// Every instruction is encoded in its shortest valid form.

import { AsmFail } from "./asm-lexer";
import type { FixKind, Operand, Reg } from "./asm-operands";

/** Sticky "use the wide form" flags, kept across passes so sizes only grow. */
export interface Relax {
  isWide(slot: string): boolean;
  widen(slot: string): void;
}

export interface InstrCtx {
  /** Offset of the instruction within its segment (`$`). */
  loc: number;
  /** Inside a `proc far`: `ret` becomes `retf`. */
  farProc: boolean;
  relax: Relax;
  para(kind: FixKind): number;
}

export interface Fixup {
  /** Byte offset within the instruction. */
  at: number;
  kind: FixKind;
}

export interface Encoded {
  bytes: number[];
  fixups: Fixup[];
}

type MemOp = Extract<Operand, { kind: "mem" }>;

const ALU: Record<string, number> = { add: 0, or: 1, adc: 2, sbb: 3, and: 4, sub: 5, xor: 6, cmp: 7 };
const SHIFT: Record<string, number> = { rol: 0, ror: 1, rcl: 2, rcr: 3, shl: 4, sal: 4, shr: 5, sar: 7 };
const UNARY: Record<string, number> = { not: 2, neg: 3, mul: 4, imul: 5, div: 6, idiv: 7 };
const JCC: Record<string, number> = {
  jo: 0x70, jno: 0x71,
  jb: 0x72, jnae: 0x72, jc: 0x72,
  jnb: 0x73, jae: 0x73, jnc: 0x73,
  je: 0x74, jz: 0x74,
  jne: 0x75, jnz: 0x75,
  jbe: 0x76, jna: 0x76,
  ja: 0x77, jnbe: 0x77,
  js: 0x78, jns: 0x79,
  jp: 0x7a, jpe: 0x7a,
  jnp: 0x7b, jpo: 0x7b,
  jl: 0x7c, jnge: 0x7c,
  jge: 0x7d, jnl: 0x7d,
  jle: 0x7e, jng: 0x7e,
  jg: 0x7f, jnle: 0x7f,
};
const LOOPS: Record<string, number> = { loopne: 0xe0, loopnz: 0xe0, loope: 0xe1, loopz: 0xe1, loop: 0xe2, jcxz: 0xe3 };
const SIMPLE: Record<string, number[]> = {
  daa: [0x27], das: [0x2f], aaa: [0x37], aas: [0x3f],
  nop: [0x90], cbw: [0x98], cwd: [0x99], wait: [0x9b], fwait: [0x9b],
  pushf: [0x9c], popf: [0x9d], sahf: [0x9e], lahf: [0x9f],
  movsb: [0xa4], movsw: [0xa5], cmpsb: [0xa6], cmpsw: [0xa7],
  stosb: [0xaa], stosw: [0xab], lodsb: [0xac], lodsw: [0xad], scasb: [0xae], scasw: [0xaf],
  into: [0xce], iret: [0xcf], xlat: [0xd7], xlatb: [0xd7],
  hlt: [0xf4], cmc: [0xf5], clc: [0xf8], stc: [0xf9], cli: [0xfa], sti: [0xfb], cld: [0xfc], std: [0xfd],
};
const STRING_OPS: Record<string, number> = { movs: 0xa4, cmps: 0xa6, stos: 0xaa, lods: 0xac, scas: 0xae };
const OTHER = new Set([
  "mov", "push", "pop", "xchg", "in", "out", "lea", "lds", "les", "inc", "dec", "test",
  "jmp", "call", "ret", "retn", "retf", "int", "aam", "aad",
]);
export const PREFIXES: Record<string, number> = { lock: 0xf0, rep: 0xf3, repe: 0xf3, repz: 0xf3, repne: 0xf2, repnz: 0xf2 };
const SEG_PREFIX = [0x26, 0x2e, 0x36, 0x3e];
const PUSH_SREG = [0x06, 0x0e, 0x16, 0x1e];
const POP_SREG = [0x07, -1, 0x17, 0x1f];
const RM_TABLE: Record<string, number> = { "bx+si": 0, "bx+di": 1, "bp+si": 2, "bp+di": 3, si: 4, di: 5, bp: 6, bx: 7 };

/** Conditional jumps plus loop/jcxz: everything that takes a code label and is not jmp/call. */
export function isJcc(name: string): boolean {
  return name in JCC || name in LOOPS;
}

export function isMnemonic(name: string): boolean {
  return (
    name in ALU || name in SHIFT || name in UNARY || name in JCC || name in LOOPS ||
    name in SIMPLE || name in STRING_OPS || OTHER.has(name)
  );
}

class Out implements Encoded {
  bytes: number[] = [];
  fixups: Fixup[] = [];
  b(...xs: number[]): void {
    for (const x of xs) this.bytes.push(x & 0xff);
  }
  w(v: number, fix?: FixKind): void {
    if (fix) this.fixups.push({ at: this.bytes.length, kind: fix });
    this.b(v & 0xff, (v >> 8) & 0xff);
  }
}

const sizeName = (s: number) => (s === 1 ? "byte" : s === 2 ? "word" : "dword");

function fail(msg: string): never {
  throw new AsmFail(msg);
}

function opSize(op: Operand): 1 | 2 | 4 | undefined {
  if (op.kind === "reg") return op.reg.size;
  if (op.kind === "mem") return op.size;
  return undefined;
}

/** Size of a single r/m operand; memory needs byte ptr / word ptr or a sized variable. */
function needSize(op: Operand, mn: string): 1 | 2 {
  const s = opSize(op);
  if (s === undefined) fail("operand size unknown; use byte ptr or word ptr");
  if (s === 4) fail(`'${mn}' does not take a dword operand`);
  return s;
}

function pairSize(a: Operand, b: Operand, mn: string): 1 | 2 {
  if (a.kind === "mem" && b.kind === "mem") fail(`'${mn}' cannot have two memory operands`);
  const sa = opSize(a);
  const sb = opSize(b);
  if (sa !== undefined && sb !== undefined && sa !== sb) {
    fail(`operand size mismatch: ${sizeName(sa)} and ${sizeName(sb)} operands`);
  }
  const s = sa ?? sb;
  if (s === undefined) fail("operand size unknown; use byte ptr or word ptr");
  if (s === 4) fail(`'${mn}' does not take a dword operand`);
  return s;
}

function notSreg(op: Operand, mn: string): void {
  if (op.kind === "reg" && op.reg.sreg) fail(`'${mn}' cannot use segment register ${op.reg.name}`);
}

function isAcc(op: Operand, size: number): boolean {
  return op.kind === "reg" && !op.reg.sreg && op.reg.code === 0 && op.reg.size === size;
}

function isDirect(m: MemOp): boolean {
  return m.base === undefined && m.index === undefined;
}

function segPrefix(out: Out, m: MemOp): void {
  if (m.seg === undefined) return;
  const def = m.base === "bp" ? 2 : 3;
  if (m.seg !== def) out.b(SEG_PREFIX[m.seg]);
}

/** Emit [seg prefix] opcode modrm [disp]. */
function emitRM(out: Out, opcode: number[], regField: number, op: Operand, ctx: InstrCtx, slot = "disp"): void {
  if (op.kind === "reg") {
    out.b(...opcode, 0xc0 | (regField << 3) | op.reg.code);
    return;
  }
  if (op.kind !== "mem") fail("expected a register or memory operand");
  segPrefix(out, op);
  out.b(...opcode);
  if (isDirect(op)) {
    out.b((regField << 3) | 6);
    out.w(op.disp);
    return;
  }
  const key = [op.base, op.index].filter((x) => x !== undefined).join("+");
  const rm = RM_TABLE[key];
  const bpAlone = op.base === "bp" && op.index === undefined;
  const d = ((op.disp & 0xffff) << 16) >> 16;
  const wide = ctx.relax.isWide(slot) || d < -128 || d > 127;
  if (wide) {
    ctx.relax.widen(slot);
    out.b(0x80 | (regField << 3) | rm);
    out.w(d);
  } else if (d === 0 && !bpAlone) {
    out.b((regField << 3) | rm);
  } else {
    out.b(0x40 | (regField << 3) | rm, d);
  }
}

function regOf(op: Operand): Reg {
  if (op.kind !== "reg") fail("expected a register");
  return op.reg;
}

function immValue(op: Operand): number {
  if (op.kind !== "imm") fail("expected an immediate value");
  return op.value;
}

function imm8(out: Out, op: Operand): void {
  if (op.kind !== "imm") fail("expected an immediate value");
  if (op.fix) fail("a segment value needs a 16-bit operand");
  if (op.value < -128 || op.value > 255) fail(`immediate value ${op.value} does not fit in 8 bits (-128..255)`);
  out.b(op.value);
}

function imm16(out: Out, op: Operand): void {
  if (op.kind !== "imm") fail("expected an immediate value");
  if (!op.fix && (op.value < -32768 || op.value > 65535)) {
    fail(`immediate value ${op.value} does not fit in 16 bits (-32768..65535)`);
  }
  out.w(op.value, op.fix);
}

function fitsSigned8(v: number): boolean {
  const s = ((v & 0xffff) << 16) >> 16;
  return s >= -128 && s <= 127;
}

function asMem(op: Operand): MemOp {
  if (op.kind === "mem") return op;
  if (op.kind === "imm" && !op.fix) {
    return { kind: "mem", disp: op.value, sym: op.sym, short: false, near: false, far: false };
  }
  fail("expected a memory operand");
}

function encodeMov(out: Out, d: Operand, s: Operand, ctx: InstrCtx): void {
  if (d.kind === "farptr" || s.kind === "farptr") fail("mov cannot use a far pointer");
  if (d.kind === "imm") fail("the destination of mov cannot be an immediate value");
  if (d.kind === "reg" && d.reg.sreg) {
    if (d.reg.name === "cs") fail("mov to cs is not allowed");
    if (s.kind === "imm") {
      fail(`an immediate cannot be moved into ${d.reg.name}; go through a register (mov ax, ... / mov ${d.reg.name}, ax)`);
    }
    if (s.kind === "reg" && s.reg.sreg) fail("segment register to segment register move is not allowed");
    if (opSize(s) !== undefined && opSize(s) !== 2) fail(`mov ${d.reg.name} needs a 16-bit source`);
    emitRM(out, [0x8e], d.reg.code, s, ctx);
    return;
  }
  if (s.kind === "reg" && s.reg.sreg) {
    if (opSize(d) !== undefined && opSize(d) !== 2) fail(`mov from ${s.reg.name} needs a 16-bit destination`);
    emitRM(out, [0x8c], s.reg.code, d, ctx);
    return;
  }
  if (s.kind === "imm") {
    if (d.kind === "reg") {
      if (d.reg.size === 1) {
        out.b(0xb0 + d.reg.code);
        imm8(out, s);
      } else {
        out.b(0xb8 + d.reg.code);
        imm16(out, s);
      }
      return;
    }
    const size = needSize(d, "mov");
    emitRM(out, [0xc6 + (size - 1)], 0, d, ctx);
    if (size === 1) imm8(out, s);
    else imm16(out, s);
    return;
  }
  const size = pairSize(d, s, "mov");
  if (d.kind === "reg" && s.kind === "reg") {
    out.b(0x88 + (size - 1), 0xc0 | (s.reg.code << 3) | d.reg.code);
    return;
  }
  if (d.kind === "reg" && s.kind === "mem") {
    if (isAcc(d, size) && isDirect(s)) {
      segPrefix(out, s);
      out.b(0xa0 + (size - 1));
      out.w(s.disp);
      return;
    }
    emitRM(out, [0x8a + (size - 1)], d.reg.code, s, ctx);
    return;
  }
  if (d.kind === "mem" && s.kind === "reg") {
    if (isAcc(s, size) && isDirect(d)) {
      segPrefix(out, d);
      out.b(0xa2 + (size - 1));
      out.w(d.disp);
      return;
    }
    emitRM(out, [0x88 + (size - 1)], s.reg.code, d, ctx);
    return;
  }
  fail("invalid operand combination for mov");
}

function encodeAlu(out: Out, mn: string, op: number, d: Operand, s: Operand, ctx: InstrCtx): void {
  notSreg(d, mn);
  notSreg(s, mn);
  if (d.kind === "imm" || d.kind === "farptr" || s.kind === "farptr") fail(`invalid operand combination for ${mn}`);
  if (s.kind === "imm") {
    const size = needSize(d, mn);
    if (size === 1) {
      if (isAcc(d, 1)) out.b(0x04 + op * 8);
      else emitRM(out, [0x80], op, d, ctx);
      imm8(out, s);
      return;
    }
    if (isAcc(d, 2)) {
      out.b(0x05 + op * 8);
      imm16(out, s);
      return;
    }
    const narrow = !s.fix && fitsSigned8(s.value) && !ctx.relax.isWide("imm");
    if (narrow) {
      emitRM(out, [0x83], op, d, ctx);
      out.b(s.value);
      return;
    }
    if (!s.fix) ctx.relax.widen("imm");
    emitRM(out, [0x81], op, d, ctx);
    imm16(out, s);
    return;
  }
  const size = pairSize(d, s, mn);
  if (s.kind === "reg") {
    // r/m, r
    emitRM(out, [op * 8 + (size - 1)], s.reg.code, d, ctx);
    return;
  }
  // r, m
  emitRM(out, [op * 8 + 2 + (size - 1)], regOf(d).code, s, ctx);
}

function encodeShift(out: Out, mn: string, op: number, ops: Operand[], ctx: InstrCtx): void {
  if (ops.length < 1 || ops.length > 2) fail(`'${mn}' expects 2 operands, got ${ops.length}`);
  const d = ops[0];
  notSreg(d, mn);
  const size = needSize(d, mn);
  let byCl = false;
  if (ops.length === 2) {
    const c = ops[1];
    if (c.kind === "reg" && c.reg.name === "cl") byCl = true;
    else if (c.kind === "imm" && c.value === 1 && !c.fix) byCl = false;
    else fail("8086: shift count must be 1 or CL (shift by n is an 80186+ instruction; use mov cl, n first)");
  }
  emitRM(out, [0xd0 + (byCl ? 2 : 0) + (size - 1)], op, d, ctx);
}

function encodeTest(out: Out, d: Operand, s: Operand, ctx: InstrCtx): void {
  notSreg(d, "test");
  notSreg(s, "test");
  if (d.kind === "imm" && s.kind !== "imm") [d, s] = [s, d];
  if (s.kind === "imm") {
    const size = needSize(d, "test");
    if (isAcc(d, size)) out.b(0xa8 + (size - 1));
    else emitRM(out, [0xf6 + (size - 1)], 0, d, ctx);
    if (size === 1) imm8(out, s);
    else imm16(out, s);
    return;
  }
  const size = pairSize(d, s, "test");
  if (s.kind === "reg") {
    emitRM(out, [0x84 + (size - 1)], s.reg.code, d, ctx);
    return;
  }
  emitRM(out, [0x84 + (size - 1)], regOf(d).code, s, ctx);
}

function encodeXchg(out: Out, d: Operand, s: Operand, ctx: InstrCtx): void {
  notSreg(d, "xchg");
  notSreg(s, "xchg");
  if (d.kind === "imm" || s.kind === "imm") fail("xchg cannot take an immediate value");
  const size = pairSize(d, s, "xchg");
  if (d.kind === "reg" && s.kind === "reg") {
    if (size === 2 && (d.reg.code === 0 || s.reg.code === 0)) {
      out.b(0x90 + (d.reg.code === 0 ? s.reg.code : d.reg.code));
      return;
    }
    out.b(0x86 + (size - 1), 0xc0 | (s.reg.code << 3) | d.reg.code);
    return;
  }
  if (s.kind === "reg") emitRM(out, [0x86 + (size - 1)], s.reg.code, d, ctx);
  else emitRM(out, [0x86 + (size - 1)], regOf(d).code, s, ctx);
}

function encodePushPop(out: Out, mn: string, op: Operand, ctx: InstrCtx): void {
  const isPush = mn === "push";
  if (op.kind === "reg") {
    if (op.reg.sreg) {
      if (!isPush && op.reg.name === "cs") fail("pop cs is not allowed");
      out.b(isPush ? PUSH_SREG[op.reg.code] : POP_SREG[op.reg.code]);
      return;
    }
    if (op.reg.size !== 2) fail(`'${mn}' needs a 16-bit operand, not ${op.reg.name}`);
    out.b((isPush ? 0x50 : 0x58) + op.reg.code);
    return;
  }
  if (op.kind === "mem") {
    if (op.size !== undefined && op.size !== 2) fail(`'${mn}' needs a word operand`);
    if (isPush) emitRM(out, [0xff], 6, op, ctx);
    else emitRM(out, [0x8f], 0, op, ctx);
    return;
  }
  if (isPush) fail("8086 has no push immediate (that is an 80186+ instruction); load the value into a register first");
  fail("pop needs a register or memory operand");
}

function rel8(target: number, next: number): number | null {
  const d = ((target - next) & 0xffff) << 16 >> 16;
  return d >= -128 && d <= 127 ? d : null;
}

function outOfRange(out: Out, mn: string, opc: number, target: number, next: number): never {
  const d = ((target - next) & 0xffff) << 16 >> 16;
  throw new AsmFail(
    `'${mn}' target is out of range for a short jump (displacement ${d}; must be -128..127)`,
    undefined,
    [...out.bytes, opc, 0],
  );
}

function farSegOf(op: Operand, ctx: InstrCtx): { n: number; kind: FixKind } {
  const kind: FixKind = op.kind === "imm" && op.sym && op.sym.section === "data" ? "dataSeg" : "codeSeg";
  return { n: ctx.para(kind), kind };
}

function encodeJmpCall(out: Out, mn: string, op: Operand, ctx: InstrCtx): void {
  const isCall = mn === "call";
  if (op.kind === "farptr") {
    out.b(isCall ? 0x9a : 0xea);
    out.w(op.off);
    out.w(op.seg);
    return;
  }
  if (op.kind === "reg") {
    if (op.reg.sreg || op.reg.size !== 2) fail(`'${mn}' needs a 16-bit general register`);
    out.b(0xff, 0xc0 | ((isCall ? 2 : 4) << 3) | op.reg.code);
    return;
  }
  if (op.kind === "mem") {
    const far = op.far || op.size === 4;
    if (op.size === 1) fail(`'${mn}' needs a word or dword memory operand`);
    emitRM(out, [0xff], (isCall ? 2 : 4) + (far ? 1 : 0), op, ctx);
    return;
  }
  const far = op.far || (op.sym?.far === true && !op.near && !op.short);
  if (far) {
    const seg = farSegOf(op, ctx);
    out.b(isCall ? 0x9a : 0xea);
    out.w(op.value);
    out.w(seg.n, seg.kind);
    return;
  }
  const start = out.bytes.length;
  const target = op.value;
  if (isCall) {
    if (op.short) fail("call has no short form");
    out.b(0xe8);
    out.w(target - (ctx.loc + start + 3));
    return;
  }
  const shortRel = rel8(target, ctx.loc + start + 2);
  if (op.short) {
    if (shortRel === null) outOfRange(out, "jmp short", 0xeb, target, ctx.loc + start + 2);
    out.b(0xeb, shortRel);
    return;
  }
  if (!op.near && shortRel !== null && !ctx.relax.isWide("jmp")) {
    out.b(0xeb, shortRel);
    return;
  }
  if (!op.near) ctx.relax.widen("jmp");
  out.b(0xe9);
  out.w(target - (ctx.loc + start + 3));
}

function encodeJcc(out: Out, mn: string, opc: number, op: Operand, ctx: InstrCtx): void {
  if (op.kind !== "imm" || op.fix) fail(`'${mn}' needs a label`);
  const start = out.bytes.length;
  const target = op.value;
  const shortRel = rel8(target, ctx.loc + start + 2);
  if (op.short || opc >= 0xe0) {
    if (shortRel === null) outOfRange(out, mn, opc, target, ctx.loc + start + 2);
    out.b(opc, shortRel);
    return;
  }
  if (shortRel !== null && !ctx.relax.isWide("jmp")) {
    out.b(opc, shortRel);
    return;
  }
  // Jcc has no near form on the 8086: invert the condition and jump over a near jmp.
  ctx.relax.widen("jmp");
  out.b(opc ^ 1, 3, 0xe9);
  out.w(target - (ctx.loc + start + 5));
}

function encodeStringOp(out: Out, mn: string, base: number, ops: Operand[], ctx: InstrCtx): void {
  const want = mn === "movs" || mn === "cmps" ? 2 : 1;
  if (ops.length !== want) fail(`'${mn}' expects ${want} operand${want === 1 ? "" : "s"}, got ${ops.length}`);
  let size: 1 | 2 | 4 | undefined;
  for (const op of ops) {
    if (op.kind !== "mem") fail(`'${mn}' operands must be memory references (e.g. byte ptr es:[di])`);
    if (op.size !== undefined) {
      if (size !== undefined && size !== op.size) fail(`operand size mismatch: ${sizeName(size)} and ${sizeName(op.size)} operands`);
      size = op.size;
    }
  }
  if (size === undefined) fail("operand size unknown; use byte ptr or word ptr");
  if (size === 4) fail(`'${mn}' does not take a dword operand`);
  const src = mn === "movs" ? ops[1] : mn === "stos" || mn === "scas" ? undefined : ops[0];
  if (src && src.kind === "mem" && src.seg !== undefined && src.seg !== 3) out.b(SEG_PREFIX[src.seg]);
  void ctx;
  out.b(base + (size - 1));
}

export function encode(mn: string, prefixes: string[], ops: Operand[], ctx: InstrCtx): Encoded {
  const out = new Out();
  for (const p of prefixes) out.b(PREFIXES[p]);
  if (mn === "") return out;
  const n = ops.length;
  const expect = (k: number): void => {
    if (n !== k) fail(`'${mn}' expects ${k} operand${k === 1 ? "" : "s"}, got ${n}`);
  };

  if (mn in SIMPLE) {
    if (!((mn === "xlat" || mn === "xlatb") && n === 1)) expect(0);
    out.b(...SIMPLE[mn]);
    return out;
  }
  if (mn in ALU) {
    expect(2);
    encodeAlu(out, mn, ALU[mn], ops[0], ops[1], ctx);
    return out;
  }
  if (mn in SHIFT) {
    encodeShift(out, mn, SHIFT[mn], ops, ctx);
    return out;
  }
  if (mn in UNARY) {
    expect(1);
    notSreg(ops[0], mn);
    const size = needSize(ops[0], mn);
    emitRM(out, [0xf6 + (size - 1)], UNARY[mn], ops[0], ctx);
    return out;
  }
  if (mn in JCC) {
    expect(1);
    encodeJcc(out, mn, JCC[mn], ops[0], ctx);
    return out;
  }
  if (mn in LOOPS) {
    expect(1);
    encodeJcc(out, mn, LOOPS[mn], ops[0], ctx);
    return out;
  }
  if (mn in STRING_OPS) {
    encodeStringOp(out, mn, STRING_OPS[mn], ops, ctx);
    return out;
  }
  switch (mn) {
    case "mov":
      expect(2);
      encodeMov(out, ops[0], ops[1], ctx);
      return out;
    case "test":
      expect(2);
      encodeTest(out, ops[0], ops[1], ctx);
      return out;
    case "xchg":
      expect(2);
      encodeXchg(out, ops[0], ops[1], ctx);
      return out;
    case "push":
    case "pop":
      expect(1);
      encodePushPop(out, mn, ops[0], ctx);
      return out;
    case "inc":
    case "dec": {
      expect(1);
      const op = ops[0];
      notSreg(op, mn);
      const sub = mn === "inc" ? 0 : 1;
      if (op.kind === "reg" && op.reg.size === 2) {
        out.b((mn === "inc" ? 0x40 : 0x48) + op.reg.code);
        return out;
      }
      const size = needSize(op, mn);
      emitRM(out, [0xfe + (size - 1)], sub, op, ctx);
      return out;
    }
    case "lea": {
      expect(2);
      const r = regOf(ops[0]);
      if (r.sreg || r.size !== 2) fail("lea needs a 16-bit general register as destination");
      emitRM(out, [0x8d], r.code, asMem(ops[1]), ctx);
      return out;
    }
    case "lds":
    case "les": {
      expect(2);
      const r = regOf(ops[0]);
      if (r.sreg || r.size !== 2) fail(`${mn} needs a 16-bit general register as destination`);
      const m = asMem(ops[1]);
      if (m.size !== undefined && m.size !== 4) fail(`${mn} needs a dword memory operand`);
      emitRM(out, [mn === "lds" ? 0xc5 : 0xc4], r.code, m, ctx);
      return out;
    }
    case "in": {
      expect(2);
      const [d, s] = ops;
      if (!isAcc(d, 1) && !isAcc(d, 2)) fail("in needs al or ax as destination");
      const size = regOf(d).size;
      if (s.kind === "reg" && s.reg.name === "dx") out.b(0xec + (size - 1));
      else if (s.kind === "imm") {
        if (s.value < 0 || s.value > 255) fail("port number must be 0..255 (use dx for larger ports)");
        out.b(0xe4 + (size - 1), s.value);
      } else fail("in needs a port number or dx as source");
      return out;
    }
    case "out": {
      expect(2);
      const [d, s] = ops;
      if (!isAcc(s, 1) && !isAcc(s, 2)) fail("out needs al or ax as source");
      const size = regOf(s).size;
      if (d.kind === "reg" && d.reg.name === "dx") out.b(0xee + (size - 1));
      else if (d.kind === "imm") {
        if (d.value < 0 || d.value > 255) fail("port number must be 0..255 (use dx for larger ports)");
        out.b(0xe6 + (size - 1), d.value);
      } else fail("out needs a port number or dx as destination");
      return out;
    }
    case "int": {
      expect(1);
      const v = immValue(ops[0]);
      if (v < 0 || v > 255) fail(`interrupt number ${v} must be 0..255`);
      if (v === 3) out.b(0xcc);
      else out.b(0xcd, v);
      return out;
    }
    case "ret":
    case "retn":
    case "retf": {
      if (n > 1) fail(`'${mn}' expects at most 1 operand, got ${n}`);
      const far = mn === "retf" || (mn === "ret" && ctx.farProc);
      if (n === 0) out.b(far ? 0xcb : 0xc3);
      else {
        out.b(far ? 0xca : 0xc2);
        imm16(out, ops[0]);
      }
      return out;
    }
    case "jmp":
    case "call":
      expect(1);
      encodeJmpCall(out, mn, ops[0], ctx);
      return out;
    case "aam":
    case "aad": {
      if (n > 1) fail(`'${mn}' expects at most 1 operand, got ${n}`);
      out.b(mn === "aam" ? 0xd4 : 0xd5);
      if (n === 1) imm8(out, ops[0]);
      else out.b(0x0a);
      return out;
    }
  }
  fail(`unknown instruction '${mn}'`);
}
