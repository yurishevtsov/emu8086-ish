/*
 * 8086 CPU core for emu8086-ish: decoder, executor, disassembler.
 *
 * The public names and signatures follow the contract in
 * 8086-emulator-design.md ("Architecture and public API"). Where the doc leaves
 * a choice open, the decision is commented at the place it is taken.
 *
 * Layout: one Cpu class holds memory, registers and a few decoder scratch
 * fields (operand decoding writes into instance fields, so the hot path
 * allocates nothing beyond the StepResult), followed by a table-driven
 * disassembler that only shares the constant tables with the executor.
 */

export type Flags = {
  cf: boolean;
  pf: boolean;
  af: boolean;
  zf: boolean;
  sf: boolean;
  tf: boolean;
  if: boolean;
  df: boolean;
  of: boolean;
};

/** Bit masks of the FLAGS word. */
export const FLAG = {
  CF: 0x0001,
  PF: 0x0004,
  AF: 0x0010,
  ZF: 0x0040,
  SF: 0x0080,
  TF: 0x0100,
  IF: 0x0200,
  DF: 0x0400,
  OF: 0x0800,
} as const;

const CF = FLAG.CF;
const PF = FLAG.PF;
const AF = FLAG.AF;
const ZF = FLAG.ZF;
const SF = FLAG.SF;
const TF = FLAG.TF;
const IF = FLAG.IF;
const DF = FLAG.DF;
const OF = FLAG.OF;

/** Bits 1 and 12-15 always read as 1 on a real 8086 (visible through PUSHF). */
export const FLAGS_FIXED = 0xf002;
/** The nine defined flag bits; everything else is forced to FLAGS_FIXED on write. */
const FLAGS_MASK = 0x0fd5;
const STATUS = CF | PF | AF | ZF | SF | OF;

export const MEM_SIZE = 0x100000;

export function flagsWord(f: Flags): number {
  return (
    FLAGS_FIXED |
    (f.cf ? CF : 0) |
    (f.pf ? PF : 0) |
    (f.af ? AF : 0) |
    (f.zf ? ZF : 0) |
    (f.sf ? SF : 0) |
    (f.tf ? TF : 0) |
    (f.if ? IF : 0) |
    (f.df ? DF : 0) |
    (f.of ? OF : 0)
  );
}

export function unpackFlags(w: number): Flags {
  return {
    cf: (w & CF) !== 0,
    pf: (w & PF) !== 0,
    af: (w & AF) !== 0,
    zf: (w & ZF) !== 0,
    sf: (w & SF) !== 0,
    tf: (w & TF) !== 0,
    if: (w & IF) !== 0,
    df: (w & DF) !== 0,
    of: (w & OF) !== 0,
  };
}

export interface CpuState {
  ax: number;
  bx: number;
  cx: number;
  dx: number;
  si: number;
  di: number;
  bp: number;
  sp: number;
  ip: number;
  cs: number;
  ds: number;
  es: number;
  ss: number;
  /** Packed FLAGS word, reserved bits as on a real 8086 (bit 1 set, bits 12-15 set). */
  flags: number;
  halted: boolean;
}

/** true = handled in JS, false = continue through the vector table. */
export type IntHandler = (cpu: Cpu, n: number) => boolean;

export interface StepResult {
  ip: number;
  cs: number;
  len: number;
  /** Disassembly of the executed instruction, lowercase Intel syntax. */
  text: string;
  cycles?: number;
}

export class CpuError extends Error {
  readonly cs: number;
  readonly ip: number;
  readonly opcode: number;
  constructor(message: string, at: { cs: number; ip: number; opcode: number }) {
    super(message);
    this.name = "CpuError";
    this.cs = at.cs;
    this.ip = at.ip;
    this.opcode = at.opcode;
  }
}

// Register numbering follows the ModR/M reg field: AX CX DX BX SP BP SI DI
// (only AX is needed by name below) and ES CS SS DS.
const AX = 0;
const ES = 0;
const CS = 1;
const SS = 2;
const DS = 3;

const REG16 = ["ax", "cx", "dx", "bx", "sp", "bp", "si", "di"];
const REG8 = ["al", "cl", "dl", "bl", "ah", "ch", "dh", "bh"];
const SREG = ["es", "cs", "ss", "ds"];
const EA_TEXT = ["bx+si", "bx+di", "bp+si", "bp+di", "si", "di", "bp", "bx"];
const JCC = ["jo", "jno", "jb", "jnb", "jz", "jnz", "jbe", "ja", "js", "jns", "jp", "jnp", "jl", "jge", "jle", "jg"];
const ALU = ["add", "or", "adc", "sbb", "and", "sub", "xor", "cmp"];
const SHIFT = ["rol", "ror", "rcl", "rcr", "shl", "shr", "shl", "sar"];

const PARITY = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let b = i;
  b ^= b >> 4;
  b ^= b >> 2;
  b ^= b >> 1;
  PARITY[i] = (b & 1) ^ 1;
}

function sext8(v: number): number {
  return (v << 24) >> 24;
}

function hex(v: number, width: number): string {
  return v.toString(16).padStart(width, "0");
}

export class Cpu {
  mem = new Uint8Array(MEM_SIZE);
  state: CpuState = {
    ax: 0, bx: 0, cx: 0, dx: 0, si: 0, di: 0, bp: 0, sp: 0,
    ip: 0, cs: 0, ds: 0, es: 0, ss: 0,
    flags: FLAGS_FIXED,
    halted: false,
  };
  intHandlers = new Map<number, IntHandler>();
  /** Set by an interrupt handler that needed a key and found none queued. */
  pendingInput = false;
  /** Exit code recorded by INT 21h AH=4Ch (or 0 for INT 20h); null until the program exits. */
  exitCode: number | null = null;

  // Decoder scratch: written by step()/modrm(), read by the executor.
  private pc = 0; // fetch offset within CS for the instruction being executed
  private startIp = 0;
  private seg = -1; // segment override register index, -1 = none
  private rep = 0; // 0 none, 0xf3 = REP/REPE, 0xf2 = REPNE
  private mod = 0;
  private reg = 0;
  private rm = 0;
  private ea = 0; // effective address offset of the ModR/M memory operand
  private eaSeg = 0; // segment value used with ea (after override)
  private jumped = false; // instruction set IP itself; step() must not overwrite it

  reset(): void {
    const s = this.state;
    s.ax = s.bx = s.cx = s.dx = s.si = s.di = s.bp = s.sp = 0;
    s.ip = s.cs = s.ds = s.es = s.ss = 0;
    s.flags = FLAGS_FIXED;
    s.halted = false;
    this.pendingInput = false;
    this.exitCode = null;
  }

  // ---- memory -------------------------------------------------------------

  linear(seg: number, off: number): number {
    return ((seg << 4) + (off & 0xffff)) & 0xfffff;
  }

  readByte(linear: number): number {
    return this.mem[linear & 0xfffff];
  }

  writeByte(linear: number, v: number): void {
    this.mem[linear & 0xfffff] = v & 0xff;
  }

  readWord(linear: number): number {
    return this.mem[linear & 0xfffff] | (this.mem[(linear + 1) & 0xfffff] << 8);
  }

  writeWord(linear: number, v: number): void {
    this.mem[linear & 0xfffff] = v & 0xff;
    this.mem[(linear + 1) & 0xfffff] = (v >> 8) & 0xff;
  }

  /** Segment-relative access; the offset wraps within the 64 KiB segment as on the 8086. */
  rd8(seg: number, off: number): number {
    return this.mem[this.linear(seg, off)];
  }

  wr8(seg: number, off: number, v: number): void {
    this.mem[this.linear(seg, off)] = v & 0xff;
  }

  rd16(seg: number, off: number): number {
    return this.mem[this.linear(seg, off)] | (this.mem[this.linear(seg, off + 1)] << 8);
  }

  wr16(seg: number, off: number, v: number): void {
    this.mem[this.linear(seg, off)] = v & 0xff;
    this.mem[this.linear(seg, off + 1)] = (v >> 8) & 0xff;
  }

  // ---- registers ----------------------------------------------------------

  getReg16(i: number): number {
    const s = this.state;
    switch (i & 7) {
      case 0: return s.ax;
      case 1: return s.cx;
      case 2: return s.dx;
      case 3: return s.bx;
      case 4: return s.sp;
      case 5: return s.bp;
      case 6: return s.si;
      default: return s.di;
    }
  }

  setReg16(i: number, v: number): void {
    const s = this.state;
    v &= 0xffff;
    switch (i & 7) {
      case 0: s.ax = v; break;
      case 1: s.cx = v; break;
      case 2: s.dx = v; break;
      case 3: s.bx = v; break;
      case 4: s.sp = v; break;
      case 5: s.bp = v; break;
      case 6: s.si = v; break;
      default: s.di = v;
    }
  }

  getReg8(i: number): number {
    const r = this.getReg16(i & 3);
    return i & 4 ? r >> 8 : r & 0xff;
  }

  setReg8(i: number, v: number): void {
    const r = this.getReg16(i & 3);
    this.setReg16(i & 3, i & 4 ? (r & 0x00ff) | ((v & 0xff) << 8) : (r & 0xff00) | (v & 0xff));
  }

  getSeg(i: number): number {
    const s = this.state;
    switch (i & 3) {
      case 0: return s.es;
      case 1: return s.cs;
      case 2: return s.ss;
      default: return s.ds;
    }
  }

  setSeg(i: number, v: number): void {
    const s = this.state;
    v &= 0xffff;
    switch (i & 3) {
      case 0: s.es = v; break;
      case 1: s.cs = v; break;
      case 2: s.ss = v; break;
      default: s.ds = v;
    }
  }

  /** Writes the FLAGS word the way POPF/IRET/SAHF do: defined bits only, reserved bits fixed. */
  setFlags(v: number): void {
    this.state.flags = (v & FLAGS_MASK) | FLAGS_FIXED;
  }

  // ---- stack and interrupts ----------------------------------------------

  push(v: number): void {
    const s = this.state;
    s.sp = (s.sp - 2) & 0xffff;
    this.wr16(s.ss, s.sp, v);
  }

  pop(): number {
    const s = this.state;
    const v = this.rd16(s.ss, s.sp);
    s.sp = (s.sp + 2) & 0xffff;
    return v;
  }

  /**
   * Interrupt entry through the vector table: push FLAGS, CS, IP; clear TF and
   * IF; load CS:IP from 0000:n*4. A zero vector means nobody installed a
   * handler, so instead of running the bytes at 0000:0000 this throws
   * CpuError("unhandled interrupt nnh").
   */
  raise(n: number): void {
    const s = this.state;
    const off = this.readWord(n * 4);
    const seg = this.readWord(n * 4 + 2);
    if (off === 0 && seg === 0) {
      // Reported at the start of the instruction being stepped (the INT or the
      // faulting DIV); step() also rewinds IP there.
      throw new CpuError(`unhandled interrupt ${hex(n, 2)}h`, { cs: s.cs, ip: this.startIp, opcode: n });
    }
    this.push(s.flags);
    this.push(s.cs);
    this.push(s.ip);
    s.flags &= ~(TF | IF);
    s.cs = seg;
    s.ip = off;
    this.jumped = true;
  }

  /** Software interrupt: a JS handler that returns true replaces the vector table. */
  private interrupt(n: number): void {
    const h = this.intHandlers.get(n);
    if (h !== undefined && h(this, n)) return;
    this.raise(n);
  }

  // ---- fetch and ModR/M ---------------------------------------------------

  private fetch8(): number {
    const v = this.mem[this.linear(this.state.cs, this.pc)];
    this.pc = (this.pc + 1) & 0xffff;
    return v;
  }

  private fetch16(): number {
    const lo = this.fetch8();
    return lo | (this.fetch8() << 8);
  }

  /** Default data segment for non-ModR/M memory operands (moffs, XLAT, string source). */
  private dataSeg(): number {
    return this.seg >= 0 ? this.getSeg(this.seg) : this.state.ds;
  }

  /**
   * Decodes a ModR/M byte plus displacement into mod/reg/rm and, for memory
   * operands, ea/eaSeg. BP-based forms default to SS, everything else to DS
   * (the direct address form mod=00 rm=110 is DS, not BP); a segment prefix
   * overrides either.
   */
  private modrm(): void {
    const b = this.fetch8();
    const mod = b >> 6;
    const rm = b & 7;
    this.mod = mod;
    this.reg = (b >> 3) & 7;
    this.rm = rm;
    if (mod === 3) return;
    const s = this.state;
    let ea: number;
    let segIdx = DS;
    if (mod === 0 && rm === 6) {
      ea = this.fetch16();
    } else {
      switch (rm) {
        case 0: ea = s.bx + s.si; break;
        case 1: ea = s.bx + s.di; break;
        case 2: ea = s.bp + s.si; segIdx = SS; break;
        case 3: ea = s.bp + s.di; segIdx = SS; break;
        case 4: ea = s.si; break;
        case 5: ea = s.di; break;
        case 6: ea = s.bp; segIdx = SS; break;
        default: ea = s.bx;
      }
      if (mod === 1) ea += sext8(this.fetch8());
      else if (mod === 2) ea += this.fetch16();
    }
    this.ea = ea & 0xffff;
    this.eaSeg = this.getSeg(this.seg >= 0 ? this.seg : segIdx);
  }

  private rmRead8(): number {
    return this.mod === 3 ? this.getReg8(this.rm) : this.mem[this.linear(this.eaSeg, this.ea)];
  }

  private rmWrite8(v: number): void {
    if (this.mod === 3) this.setReg8(this.rm, v);
    else this.mem[this.linear(this.eaSeg, this.ea)] = v & 0xff;
  }

  private rmRead16(): number {
    return this.mod === 3 ? this.getReg16(this.rm) : this.rd16(this.eaSeg, this.ea);
  }

  private rmWrite16(v: number): void {
    if (this.mod === 3) this.setReg16(this.rm, v);
    else this.wr16(this.eaSeg, this.ea, v);
  }

  /** Requires a memory operand (LEA, LES, LDS, far CALL/JMP through memory). */
  private requireMem(op: number): void {
    if (this.mod === 3) this.invalid(op);
  }

  private invalid(op: number): never {
    const s = this.state;
    throw new CpuError(`invalid opcode ${hex(op, 2)}h at ${hex(s.cs, 4)}:${hex(this.startIp, 4)}`, {
      cs: s.cs,
      ip: this.startIp,
      opcode: op,
    });
  }

  private jump(off: number): void {
    this.state.ip = off & 0xffff;
    this.jumped = true;
  }

  // ---- flag arithmetic ----------------------------------------------------

  private szp(res: number, w: number): number {
    let f = 0;
    if (res === 0) f |= ZF;
    if (res & (w ? 0x8000 : 0x80)) f |= SF;
    if (PARITY[res & 0xff]) f |= PF;
    return f;
  }

  private add(a: number, b: number, c: number, w: number): number {
    const mask = w ? 0xffff : 0xff;
    const sign = w ? 0x8000 : 0x80;
    const r = a + b + c;
    const res = r & mask;
    let f = this.state.flags & ~STATUS;
    if (r > mask) f |= CF;
    if ((a ^ b ^ res) & 0x10) f |= AF;
    if (~(a ^ b) & (a ^ res) & sign) f |= OF;
    this.state.flags = f | this.szp(res, w);
    return res;
  }

  private sub(a: number, b: number, c: number, w: number): number {
    const mask = w ? 0xffff : 0xff;
    const sign = w ? 0x8000 : 0x80;
    const r = a - b - c;
    const res = r & mask;
    let f = this.state.flags & ~STATUS;
    if (r < 0) f |= CF;
    if ((a ^ b ^ res) & 0x10) f |= AF;
    if ((a ^ b) & (a ^ res) & sign) f |= OF;
    this.state.flags = f | this.szp(res, w);
    return res;
  }

  /** AND/OR/XOR/TEST: CF=OF=0, SZP from the result. AF is undefined on the 8086; cleared here. */
  private logic(res: number, w: number): number {
    this.state.flags = (this.state.flags & ~STATUS) | this.szp(res, w);
    return res;
  }

  /** The eight ALU operations in ModR/M reg-field order; CMP (7) returns the result without storing. */
  private alu(op: number, a: number, b: number, w: number): number {
    switch (op) {
      case 0: return this.add(a, b, 0, w);
      case 1: return this.logic(a | b, w);
      case 2: return this.add(a, b, this.state.flags & CF, w);
      case 3: return this.sub(a, b, this.state.flags & CF, w);
      case 4: return this.logic(a & b, w);
      case 6: return this.logic(a ^ b, w);
      default: return this.sub(a, b, 0, w);
    }
  }

  /** INC/DEC: like ADD/SUB 1 but CF is preserved. */
  private incDec(a: number, dec: number, w: number): number {
    const cf = this.state.flags & CF;
    const r = dec ? this.sub(a, 1, 0, w) : this.add(a, 1, 0, w);
    this.state.flags = (this.state.flags & ~CF) | cf;
    return r;
  }

  private cond(n: number): boolean {
    const f = this.state.flags;
    let r: boolean;
    switch (n >> 1) {
      case 0: r = (f & OF) !== 0; break;
      case 1: r = (f & CF) !== 0; break;
      case 2: r = (f & ZF) !== 0; break;
      case 3: r = (f & (CF | ZF)) !== 0; break;
      case 4: r = (f & SF) !== 0; break;
      case 5: r = (f & PF) !== 0; break;
      case 6: r = ((f & SF) !== 0) !== ((f & OF) !== 0); break;
      default: r = (f & ZF) !== 0 || ((f & SF) !== 0) !== ((f & OF) !== 0);
    }
    return n & 1 ? !r : r;
  }

  // ---- step ---------------------------------------------------------------

  /**
   * Executes one instruction including its prefixes. A REP string instruction
   * runs one iteration per call and leaves IP on the instruction while CX != 0
   * (so the UI can step through it). On a halted CPU nothing executes and the
   * result has len 0 and text "(halted)".
   */
  step(): StepResult {
    const s = this.state;
    const startIp = s.ip;
    const startCs = s.cs;
    if (s.halted) return { ip: startIp, cs: startCs, len: 0, text: "(halted)" };
    const trap = (s.flags & TF) !== 0;
    this.pc = startIp;
    this.startIp = startIp;
    this.seg = -1;
    this.rep = 0;
    this.jumped = false;
    let op = this.fetch8();
    for (let n = 0; ; n++) {
      // A real 8086 has no prefix limit, but a run of prefix bytes longer than
      // any instruction is never code: stop instead of spinning for 64 KiB.
      if (n === 16) this.invalid(op);
      if (op === 0x26) this.seg = ES;
      else if (op === 0x2e) this.seg = CS;
      else if (op === 0x36) this.seg = SS;
      else if (op === 0x3e) this.seg = DS;
      else if (op === 0xf2 || op === 0xf3) this.rep = op;
      else if (op !== 0xf0) break; // F0 = LOCK, a no-op here
      op = this.fetch8();
    }
    try {
      this.exec(op);
    } catch (e) {
      // Nothing of a faulting instruction is committed: leave IP on it.
      if (e instanceof CpuError) s.ip = startIp;
      throw e;
    }
    if (!this.jumped) s.ip = this.pc;
    const len = (this.pc - startIp) & 0xffff;
    // Single-step trap (INT 1): TF is sampled before the instruction, so the
    // POPF/IRET that sets TF is not itself trapped; an INT/IRET/POPF that
    // clears TF is not trapped either (its handler runs at full speed).
    if (trap && s.flags & TF && !s.halted) this.raise(1);
    return { ip: startIp, cs: startCs, len, text: disassemble(this.mem, startCs, startIp).text };
  }

  private exec(op: number): void {
    const s = this.state;
    if (op < 0x40) {
      const form = op & 7;
      if (form < 6) {
        this.aluForm(op >> 3, form);
        return;
      }
      switch (op) {
        case 0x06: case 0x0e: case 0x16: case 0x1e:
          this.push(this.getSeg(op >> 3));
          return;
        case 0x07: case 0x0f: case 0x17: case 0x1f:
          // 0F = POP CS: executes on a real 8086 (removed on the 80186).
          this.setSeg(op >> 3, this.pop());
          return;
        case 0x27: this.daa(); return;
        case 0x2f: this.das(); return;
        case 0x37: this.aaa(); return;
        case 0x3f: this.aas(); return;
      }
      this.invalid(op); // 26/2E/36/3E are prefixes and never reach here
    }
    if (op < 0x48) {
      this.setReg16(op & 7, this.incDec(this.getReg16(op & 7), 0, 1));
      return;
    }
    if (op < 0x50) {
      this.setReg16(op & 7, this.incDec(this.getReg16(op & 7), 1, 1));
      return;
    }
    if (op < 0x58) {
      // PUSH SP stores the value SP had before the decrement (8086; the 286+
      // store the decremented value). push() reads its argument first, so this
      // falls out naturally.
      this.push(this.getReg16(op & 7));
      return;
    }
    if (op < 0x60) {
      this.setReg16(op & 7, this.pop());
      return;
    }
    if (op < 0x70) this.invalid(op); // 60-6F: undocumented Jcc aliases on the 8086, PUSHA.. on the 80186
    if (op < 0x80) {
      const rel = sext8(this.fetch8());
      if (this.cond(op & 15)) this.jump(this.pc + rel);
      return;
    }
    switch (op) {
      case 0x80:
      case 0x82: {
        // 82 is the documented alias of 80 (byte immediate, byte operand).
        this.modrm();
        const a = this.rmRead8();
        const r = this.alu(this.reg, a, this.fetch8(), 0);
        if (this.reg !== 7) this.rmWrite8(r);
        return;
      }
      case 0x81: {
        this.modrm();
        const a = this.rmRead16();
        const r = this.alu(this.reg, a, this.fetch16(), 1);
        if (this.reg !== 7) this.rmWrite16(r);
        return;
      }
      case 0x83: {
        this.modrm();
        const a = this.rmRead16();
        const r = this.alu(this.reg, a, sext8(this.fetch8()) & 0xffff, 1);
        if (this.reg !== 7) this.rmWrite16(r);
        return;
      }
      case 0x84: this.modrm(); this.logic(this.rmRead8() & this.getReg8(this.reg), 0); return;
      case 0x85: this.modrm(); this.logic(this.rmRead16() & this.getReg16(this.reg), 1); return;
      case 0x86: {
        this.modrm();
        const a = this.rmRead8();
        this.rmWrite8(this.getReg8(this.reg));
        this.setReg8(this.reg, a);
        return;
      }
      case 0x87: {
        this.modrm();
        const a = this.rmRead16();
        this.rmWrite16(this.getReg16(this.reg));
        this.setReg16(this.reg, a);
        return;
      }
      case 0x88: this.modrm(); this.rmWrite8(this.getReg8(this.reg)); return;
      case 0x89: this.modrm(); this.rmWrite16(this.getReg16(this.reg)); return;
      case 0x8a: this.modrm(); this.setReg8(this.reg, this.rmRead8()); return;
      case 0x8b: this.modrm(); this.setReg16(this.reg, this.rmRead16()); return;
      case 0x8c: this.modrm(); this.rmWrite16(this.getSeg(this.reg & 3)); return; // 8086 ignores bit 2 of reg
      case 0x8d: this.modrm(); this.requireMem(op); this.setReg16(this.reg, this.ea); return;
      case 0x8e: this.modrm(); this.setSeg(this.reg & 3, this.rmRead16()); return; // MOV CS,r/m executes on a real 8086
      case 0x8f: this.modrm(); this.rmWrite16(this.pop()); return;
      case 0x90: return; // NOP (= XCHG AX,AX)
      case 0x91: case 0x92: case 0x93: case 0x94: case 0x95: case 0x96: case 0x97: {
        const r = op & 7;
        const t = s.ax;
        s.ax = this.getReg16(r);
        this.setReg16(r, t);
        return;
      }
      case 0x98: s.ax = sext8(s.ax & 0xff) & 0xffff; return; // CBW
      case 0x99: s.dx = s.ax & 0x8000 ? 0xffff : 0; return; // CWD
      case 0x9a: {
        const off = this.fetch16();
        const seg = this.fetch16();
        this.push(s.cs);
        this.push(this.pc);
        s.cs = seg;
        this.jump(off);
        return;
      }
      case 0x9b: return; // WAIT: no 8087, nothing to wait for
      case 0x9c: this.push(s.flags); return;
      case 0x9d: this.setFlags(this.pop()); return;
      case 0x9e: s.flags = (s.flags & 0xff00) | ((s.ax >> 8) & FLAGS_MASK) | 0x02; return; // SAHF
      case 0x9f: s.ax = (s.ax & 0xff) | ((s.flags & 0xff) << 8); return; // LAHF
      case 0xa0: this.setReg8(AX, this.rd8(this.dataSeg(), this.fetch16())); return;
      case 0xa1: s.ax = this.rd16(this.dataSeg(), this.fetch16()); return;
      case 0xa2: this.wr8(this.dataSeg(), this.fetch16(), s.ax); return;
      case 0xa3: this.wr16(this.dataSeg(), this.fetch16(), s.ax); return;
      case 0xa4: case 0xa5: case 0xa6: case 0xa7:
      case 0xaa: case 0xab: case 0xac: case 0xad: case 0xae: case 0xaf:
        this.stringOp(op);
        return;
      case 0xa8: this.logic((s.ax & 0xff) & this.fetch8(), 0); return;
      case 0xa9: this.logic(s.ax & this.fetch16(), 1); return;
      case 0xb0: case 0xb1: case 0xb2: case 0xb3: case 0xb4: case 0xb5: case 0xb6: case 0xb7:
        this.setReg8(op & 7, this.fetch8());
        return;
      case 0xb8: case 0xb9: case 0xba: case 0xbb: case 0xbc: case 0xbd: case 0xbe: case 0xbf:
        this.setReg16(op & 7, this.fetch16());
        return;
      case 0xc2: {
        const n = this.fetch16();
        this.jump(this.pop());
        s.sp = (s.sp + n) & 0xffff;
        return;
      }
      case 0xc3: this.jump(this.pop()); return;
      case 0xc4:
      case 0xc5: {
        this.modrm();
        this.requireMem(op);
        this.setReg16(this.reg, this.rd16(this.eaSeg, this.ea));
        this.setSeg(op === 0xc4 ? ES : DS, this.rd16(this.eaSeg, this.ea + 2));
        return;
      }
      case 0xc6: this.modrm(); this.rmWrite8(this.fetch8()); return; // reg field ignored, as on the 8086
      case 0xc7: this.modrm(); this.rmWrite16(this.fetch16()); return;
      case 0xca: {
        const n = this.fetch16();
        const ip = this.pop();
        s.cs = this.pop();
        this.jump(ip);
        s.sp = (s.sp + n) & 0xffff;
        return;
      }
      case 0xcb: {
        const ip = this.pop();
        s.cs = this.pop();
        this.jump(ip);
        return;
      }
      case 0xcc: this.softInt(3); return;
      case 0xcd: this.softInt(this.fetch8()); return;
      case 0xce: if (s.flags & OF) this.softInt(4); return;
      case 0xcf: {
        const ip = this.pop();
        s.cs = this.pop();
        this.setFlags(this.pop());
        this.jump(ip);
        return;
      }
      case 0xd0: case 0xd1: case 0xd2: case 0xd3: this.shift(op); return;
      case 0xd4: this.aam(this.fetch8()); return;
      case 0xd5: this.aad(this.fetch8()); return;
      case 0xd7: this.setReg8(AX, this.rd8(this.dataSeg(), s.bx + (s.ax & 0xff))); return; // XLAT
      case 0xd8: case 0xd9: case 0xda: case 0xdb: case 0xdc: case 0xdd: case 0xde: case 0xdf:
        this.modrm(); // ESC: 8087 instruction, no coprocessor here; treated as a NOP
        return;
      case 0xe0: case 0xe1: case 0xe2: {
        const rel = sext8(this.fetch8());
        s.cx = (s.cx - 1) & 0xffff;
        let go = s.cx !== 0;
        if (op === 0xe0) go = go && !(s.flags & ZF);
        else if (op === 0xe1) go = go && (s.flags & ZF) !== 0;
        if (go) this.jump(this.pc + rel);
        return;
      }
      case 0xe3: {
        const rel = sext8(this.fetch8());
        if (s.cx === 0) this.jump(this.pc + rel);
        return;
      }
      // Ports: IN reads 0, OUT is a no-op (no PC hardware emulated).
      case 0xe4: this.fetch8(); this.setReg8(AX, 0); return;
      case 0xe5: this.fetch8(); s.ax = 0; return;
      case 0xe6: case 0xe7: this.fetch8(); return;
      case 0xe8: {
        const rel = this.fetch16();
        this.push(this.pc);
        this.jump(this.pc + rel);
        return;
      }
      case 0xe9: {
        const rel = this.fetch16();
        this.jump(this.pc + rel);
        return;
      }
      case 0xea: {
        const off = this.fetch16();
        s.cs = this.fetch16();
        this.jump(off);
        return;
      }
      case 0xeb: {
        const rel = sext8(this.fetch8());
        this.jump(this.pc + rel);
        return;
      }
      case 0xec: this.setReg8(AX, 0); return;
      case 0xed: s.ax = 0; return;
      case 0xee: case 0xef: return;
      case 0xf4: s.halted = true; return;
      case 0xf5: s.flags ^= CF; return;
      case 0xf6: this.grp3(0); return;
      case 0xf7: this.grp3(1); return;
      case 0xf8: s.flags &= ~CF; return;
      case 0xf9: s.flags |= CF; return;
      case 0xfa: s.flags &= ~IF; return;
      case 0xfb: s.flags |= IF; return;
      case 0xfc: s.flags &= ~DF; return;
      case 0xfd: s.flags |= DF; return;
      case 0xfe: {
        this.modrm();
        if (this.reg > 1) this.invalid(op);
        this.rmWrite8(this.incDec(this.rmRead8(), this.reg, 0));
        return;
      }
      case 0xff: this.grp5(op); return;
    }
    // C0, C1, C8, C9 (8086 aliases of C2/C3/CA/CB, 80186 shifts/ENTER/LEAVE),
    // D6 (SALC), F1: undocumented, rejected so that 80186+ code fails loudly.
    this.invalid(op);
  }

  /** Software INT: IP already points past the instruction when the handler runs. */
  private softInt(n: number): void {
    this.state.ip = this.pc;
    this.jumped = true;
    this.interrupt(n);
  }

  private aluForm(alu: number, form: number): void {
    const s = this.state;
    switch (form) {
      case 0: {
        this.modrm();
        const r = this.alu(alu, this.rmRead8(), this.getReg8(this.reg), 0);
        if (alu !== 7) this.rmWrite8(r);
        return;
      }
      case 1: {
        this.modrm();
        const r = this.alu(alu, this.rmRead16(), this.getReg16(this.reg), 1);
        if (alu !== 7) this.rmWrite16(r);
        return;
      }
      case 2: {
        this.modrm();
        const r = this.alu(alu, this.getReg8(this.reg), this.rmRead8(), 0);
        if (alu !== 7) this.setReg8(this.reg, r);
        return;
      }
      case 3: {
        this.modrm();
        const r = this.alu(alu, this.getReg16(this.reg), this.rmRead16(), 1);
        if (alu !== 7) this.setReg16(this.reg, r);
        return;
      }
      case 4: {
        const r = this.alu(alu, s.ax & 0xff, this.fetch8(), 0);
        if (alu !== 7) this.setReg8(AX, r);
        return;
      }
      default: {
        const r = this.alu(alu, s.ax, this.fetch16(), 1);
        if (alu !== 7) s.ax = r;
      }
    }
  }

  private stringOp(op: number): void {
    const s = this.state;
    if (this.rep !== 0 && s.cx === 0) return; // REP with CX=0: nothing happens
    const w = op & 1;
    const delta = s.flags & DF ? -(1 + w) : 1 + w;
    const src = this.dataSeg(); // the DS:SI side honours a segment override, ES:DI never does
    switch (op) {
      case 0xa4:
        this.wr8(s.es, s.di, this.rd8(src, s.si));
        s.si = (s.si + delta) & 0xffff;
        s.di = (s.di + delta) & 0xffff;
        break;
      case 0xa5:
        this.wr16(s.es, s.di, this.rd16(src, s.si));
        s.si = (s.si + delta) & 0xffff;
        s.di = (s.di + delta) & 0xffff;
        break;
      case 0xa6:
        this.sub(this.rd8(src, s.si), this.rd8(s.es, s.di), 0, 0);
        s.si = (s.si + delta) & 0xffff;
        s.di = (s.di + delta) & 0xffff;
        break;
      case 0xa7:
        this.sub(this.rd16(src, s.si), this.rd16(s.es, s.di), 0, 1);
        s.si = (s.si + delta) & 0xffff;
        s.di = (s.di + delta) & 0xffff;
        break;
      case 0xaa:
        this.wr8(s.es, s.di, s.ax);
        s.di = (s.di + delta) & 0xffff;
        break;
      case 0xab:
        this.wr16(s.es, s.di, s.ax);
        s.di = (s.di + delta) & 0xffff;
        break;
      case 0xac:
        this.setReg8(AX, this.rd8(src, s.si));
        s.si = (s.si + delta) & 0xffff;
        break;
      case 0xad:
        s.ax = this.rd16(src, s.si);
        s.si = (s.si + delta) & 0xffff;
        break;
      case 0xae:
        this.sub(s.ax & 0xff, this.rd8(s.es, s.di), 0, 0);
        s.di = (s.di + delta) & 0xffff;
        break;
      default:
        this.sub(s.ax, this.rd16(s.es, s.di), 0, 1);
        s.di = (s.di + delta) & 0xffff;
    }
    if (this.rep !== 0) {
      s.cx = (s.cx - 1) & 0xffff;
      let again = s.cx !== 0;
      if (again && (op === 0xa6 || op === 0xa7 || op === 0xae || op === 0xaf)) {
        const zf = (s.flags & ZF) !== 0;
        again = this.rep === 0xf3 ? zf : !zf;
      }
      // One iteration per step(): stay on the instruction (prefixes included) while it repeats.
      if (again) this.jump(this.startIp);
    }
  }

  /**
   * D0-D3: shifts and rotates by 1 or by CL. The 8086 uses the full 8-bit CL
   * count (masking to 5 bits arrived with the 80186), so counts above the
   * operand width are honoured bit by bit. A count of 0 changes nothing, not
   * even flags. OF is defined only for a count of 1; here it reflects the last
   * iteration. Shifts set SZP from the result (AF undefined, left alone);
   * rotates touch only CF and OF.
   */
  private shift(op: number): void {
    const s = this.state;
    const w = op & 1;
    this.modrm();
    const count = op & 2 ? s.cx & 0xff : 1;
    if (count === 0) return;
    const bits = w ? 16 : 8;
    const mask = w ? 0xffff : 0xff;
    const msb = 1 << (bits - 1);
    let v = w ? this.rmRead16() : this.rmRead8();
    let cf = s.flags & CF;
    let of = 0;
    let szp = false;
    switch (this.reg) {
      case 0: // ROL
        for (let i = 0; i < count; i++) {
          cf = v & msb ? 1 : 0;
          v = ((v << 1) | cf) & mask;
        }
        of = (v & msb ? 1 : 0) ^ cf;
        break;
      case 1: // ROR
        for (let i = 0; i < count; i++) {
          cf = v & 1;
          v = (v >> 1) | (cf << (bits - 1));
        }
        of = ((v >> (bits - 1)) ^ (v >> (bits - 2))) & 1;
        break;
      case 2: // RCL
        for (let i = 0; i < count; i++) {
          const m = v & msb ? 1 : 0;
          v = ((v << 1) | cf) & mask;
          cf = m;
        }
        of = (v & msb ? 1 : 0) ^ cf;
        break;
      case 3: // RCR
        for (let i = 0; i < count; i++) {
          of = (v & msb ? 1 : 0) ^ cf;
          const l = v & 1;
          v = (v >> 1) | (cf << (bits - 1));
          cf = l;
        }
        break;
      case 4:
      case 6: // SHL/SAL (6 is the undocumented SAL alias; the 8086 shifts left for it)
        for (let i = 0; i < count; i++) {
          cf = v & msb ? 1 : 0;
          v = (v << 1) & mask;
        }
        of = (v & msb ? 1 : 0) ^ cf;
        szp = true;
        break;
      case 5: // SHR
        for (let i = 0; i < count; i++) {
          of = v & msb ? 1 : 0;
          cf = v & 1;
          v >>= 1;
        }
        szp = true;
        break;
      default: // SAR
        for (let i = 0; i < count; i++) {
          cf = v & 1;
          v = (v >> 1) | (v & msb);
        }
        of = 0;
        szp = true;
    }
    if (w) this.rmWrite16(v);
    else this.rmWrite8(v);
    let f = s.flags & ~(CF | OF);
    if (cf) f |= CF;
    if (of) f |= OF;
    if (szp) f = (f & ~(ZF | SF | PF)) | this.szp(v, w);
    s.flags = f;
  }

  /** F6/F7: TEST, NOT, NEG, MUL, IMUL, DIV, IDIV. */
  private grp3(w: number): void {
    const s = this.state;
    const op = 0xf6 | w;
    this.modrm();
    const v = w ? this.rmRead16() : this.rmRead8();
    switch (this.reg) {
      case 0:
        this.logic(v & (w ? this.fetch16() : this.fetch8()), w);
        return;
      case 1:
        this.invalid(op); // undocumented TEST alias
        return;
      case 2:
        if (w) this.rmWrite16(~v);
        else this.rmWrite8(~v);
        return;
      case 3: {
        const r = this.sub(0, v, 0, w);
        if (w) this.rmWrite16(r);
        else this.rmWrite8(r);
        return;
      }
      case 4: {
        // MUL: CF=OF=1 when the high half is non-zero. SF/ZF/AF/PF are
        // undefined on the 8086 and left unchanged here.
        let high: number;
        if (w) {
          const r = s.ax * v;
          s.ax = r & 0xffff;
          s.dx = high = (r >>> 16) & 0xffff;
        } else {
          const r = (s.ax & 0xff) * v;
          s.ax = r & 0xffff;
          high = r >> 8;
        }
        this.setCfOf(high !== 0);
        return;
      }
      case 5: {
        // IMUL: CF=OF=1 when the high half is not the sign extension of the low half.
        if (w) {
          const r = ((s.ax << 16) >> 16) * ((v << 16) >> 16);
          s.ax = r & 0xffff;
          s.dx = (r >> 16) & 0xffff;
          this.setCfOf(s.dx !== (s.ax & 0x8000 ? 0xffff : 0));
        } else {
          const r = sext8(s.ax & 0xff) * sext8(v);
          s.ax = r & 0xffff;
          this.setCfOf(s.ax >> 8 !== (s.ax & 0x80 ? 0xff : 0));
        }
        return;
      }
      case 6: {
        // DIV: divide error when the divisor is 0 or the quotient does not fit.
        if (w) {
          const dividend = ((s.dx << 16) | s.ax) >>> 0; // unsigned 32-bit
          if (v === 0) return this.divError();
          const q = Math.floor(dividend / v);
          if (q > 0xffff) return this.divError();
          s.ax = q;
          s.dx = dividend % v;
        } else {
          if (v === 0) return this.divError();
          const q = Math.floor(s.ax / v);
          if (q > 0xff) return this.divError();
          s.ax = (q & 0xff) | ((s.ax % v) << 8);
        }
        return;
      }
      default: {
        // IDIV. The 8086 microcode divides magnitudes and checks the quotient
        // against 7Fh/7FFFh before applying the sign, so a quotient of exactly
        // -128/-32768 also raises the divide error (the 1979 manual's wording
        // notwithstanding). Remainder takes the sign of the dividend.
        if (w) {
          const dividend = (s.dx << 16) | s.ax; // signed 32-bit
          const d = (v << 16) >> 16;
          if (d === 0) return this.divError();
          const q = Math.trunc(dividend / d);
          if (q > 0x7fff || q < -0x7fff) return this.divError();
          s.ax = q & 0xffff;
          s.dx = (dividend % d) & 0xffff;
        } else {
          const dividend = (s.ax << 16) >> 16;
          const d = sext8(v);
          if (d === 0) return this.divError();
          const q = Math.trunc(dividend / d);
          if (q > 0x7f || q < -0x7f) return this.divError();
          s.ax = (q & 0xff) | (((dividend % d) & 0xff) << 8);
        }
      }
    }
  }

  private setCfOf(on: boolean): void {
    if (on) this.state.flags |= CF | OF;
    else this.state.flags &= ~(CF | OF);
  }

  /**
   * Divide error (INT 0). The 8086 pushes the CS:IP of the instruction
   * *following* the faulting DIV/IDIV (the 286 and later push the faulting
   * instruction's own address so it can be restarted). AX/DX are left as they
   * were.
   */
  private divError(): void {
    this.state.ip = this.pc;
    this.jumped = true;
    this.interrupt(0);
  }

  /** FF: INC, DEC, CALL, CALL FAR, JMP, JMP FAR, PUSH on a word r/m. */
  private grp5(op: number): void {
    const s = this.state;
    this.modrm();
    switch (this.reg) {
      case 0:
        this.rmWrite16(this.incDec(this.rmRead16(), 0, 1));
        return;
      case 1:
        this.rmWrite16(this.incDec(this.rmRead16(), 1, 1));
        return;
      case 2: {
        const t = this.rmRead16();
        this.push(this.pc);
        this.jump(t);
        return;
      }
      case 3: {
        this.requireMem(op);
        const off = this.rd16(this.eaSeg, this.ea);
        const seg = this.rd16(this.eaSeg, this.ea + 2);
        this.push(s.cs);
        this.push(this.pc);
        s.cs = seg;
        this.jump(off);
        return;
      }
      case 4:
        this.jump(this.rmRead16());
        return;
      case 5: {
        this.requireMem(op);
        const off = this.rd16(this.eaSeg, this.ea);
        s.cs = this.rd16(this.eaSeg, this.ea + 2);
        this.jump(off);
        return;
      }
      case 6:
        this.push(this.rmRead16()); // PUSH [SP-relative] reads before SP moves
        return;
      default:
        this.invalid(op);
    }
  }

  // ---- BCD adjusts ----------------------------------------------------------

  private aaa(): void {
    const s = this.state;
    let al = s.ax & 0xff;
    let ah = s.ax >> 8;
    if ((al & 0x0f) > 9 || s.flags & AF) {
      al += 6;
      ah = (ah + 1) & 0xff;
      s.flags |= AF | CF;
    } else {
      s.flags &= ~(AF | CF);
    }
    s.ax = (ah << 8) | (al & 0x0f);
  }

  private aas(): void {
    const s = this.state;
    let al = s.ax & 0xff;
    let ah = s.ax >> 8;
    if ((al & 0x0f) > 9 || s.flags & AF) {
      al -= 6;
      ah = (ah - 1) & 0xff;
      s.flags |= AF | CF;
    } else {
      s.flags &= ~(AF | CF);
    }
    s.ax = (ah << 8) | (al & 0x0f);
  }

  /** AAM base: AH = AL / base, AL = AL mod base; base 0 raises the divide error. */
  private aam(base: number): void {
    const s = this.state;
    if (base === 0) return this.divError();
    const al = s.ax & 0xff;
    const q = Math.floor(al / base);
    const r = al % base;
    s.ax = ((q & 0xff) << 8) | r;
    s.flags = (s.flags & ~(ZF | SF | PF)) | this.szp(r, 0);
  }

  private aad(base: number): void {
    const s = this.state;
    const al = ((s.ax >> 8) * base + (s.ax & 0xff)) & 0xff;
    s.ax = al;
    s.flags = (s.flags & ~(ZF | SF | PF)) | this.szp(al, 0);
  }

  private daa(): void {
    const s = this.state;
    const oldAl = s.ax & 0xff;
    const oldCf = s.flags & CF;
    let al = oldAl;
    let f = s.flags & ~(CF | AF);
    if ((al & 0x0f) > 9 || s.flags & AF) {
      al += 6;
      if (oldCf || al > 0xff) f |= CF;
      f |= AF;
    }
    if (oldAl > 0x99 || oldCf) {
      al += 0x60;
      f |= CF;
    } else {
      f &= ~CF;
    }
    al &= 0xff;
    s.ax = (s.ax & 0xff00) | al;
    s.flags = (f & ~(ZF | SF | PF)) | this.szp(al, 0);
  }

  private das(): void {
    const s = this.state;
    const oldAl = s.ax & 0xff;
    const oldCf = s.flags & CF;
    let al = oldAl;
    let f = s.flags & ~(CF | AF);
    if ((al & 0x0f) > 9 || s.flags & AF) {
      al -= 6;
      if (oldCf || al < 0) f |= CF;
      f |= AF;
    }
    if (oldAl > 0x99 || oldCf) {
      al -= 0x60;
      f |= CF;
    }
    al &= 0xff;
    s.ax = (s.ax & 0xff00) | al;
    s.flags = (f & ~(ZF | SF | PF)) | this.szp(al, 0);
  }
}

// ---- disassembler ----------------------------------------------------------
//
// Output format (lowercase Intel syntax, all numbers hexadecimal without
// suffix):
//   registers        ax, al, es ...
//   immediates       2 digits for a byte, 4 for a word: "mov al, 0a", "add ax, fffe"
//   memory           [bx+si], [bx+si+2], [bp-2], [si+1234], direct [0100],
//                    segment override as prefix: es:[di]
//   size tag         "byte ptr"/"word ptr"/"dword ptr" only when no register
//                    operand fixes the size: "inc byte ptr [bx]", "jmp dword ptr [bx]"
//   branch targets   absolute 4-digit offset: "jnz 0105", "call 0200"; far: "call 1234:0100"
//   string ops       "movsb", "rep movsb", "repe cmpsb", "repne scasb"
//   prefixes that no operand consumes are printed in front: "lock xchg ...", "es: nop"
//   invalid          "db 60" (length 1)

type OperandSpec = string;
interface OpSpec {
  m: string; // mnemonic, or grp1..grp5 for ModR/M-selected mnemonics
  ops: OperandSpec[];
}

const OPTABLE: (OpSpec | null)[] = new Array(256).fill(null);

function def(op: number, m: string, ...ops: OperandSpec[]): void {
  OPTABLE[op] = { m, ops };
}

for (let i = 0; i < 8; i++) {
  const base = i << 3;
  def(base, ALU[i], "Eb", "Gb");
  def(base + 1, ALU[i], "Ew", "Gw");
  def(base + 2, ALU[i], "Gb", "Eb");
  def(base + 3, ALU[i], "Gw", "Ew");
  def(base + 4, ALU[i], "al", "Ib");
  def(base + 5, ALU[i], "ax", "Iw");
  def(0x40 + i, "inc", "Zw");
  def(0x48 + i, "dec", "Zw");
  def(0x50 + i, "push", "Zw");
  def(0x58 + i, "pop", "Zw");
  def(0xb0 + i, "mov", "Zb", "Ib");
  def(0xb8 + i, "mov", "Zw", "Iw");
  def(0xd8 + i, "esc", "Xe");
  if (i > 0) def(0x90 + i, "xchg", "ax", "Zw");
}
for (let i = 0; i < 4; i++) {
  def(0x06 + i * 8, "push", SREG[i]);
  def(0x07 + i * 8, "pop", SREG[i]);
}
def(0x27, "daa");
def(0x2f, "das");
def(0x37, "aaa");
def(0x3f, "aas");
for (let i = 0; i < 16; i++) def(0x70 + i, JCC[i], "Jb");
def(0x80, "grp1", "Eb", "Ib");
def(0x81, "grp1", "Ew", "Iw");
def(0x82, "grp1", "Eb", "Ib");
def(0x83, "grp1", "Ew", "Is");
def(0x84, "test", "Eb", "Gb");
def(0x85, "test", "Ew", "Gw");
def(0x86, "xchg", "Eb", "Gb");
def(0x87, "xchg", "Ew", "Gw");
def(0x88, "mov", "Eb", "Gb");
def(0x89, "mov", "Ew", "Gw");
def(0x8a, "mov", "Gb", "Eb");
def(0x8b, "mov", "Gw", "Ew");
def(0x8c, "mov", "Ew", "Sw");
def(0x8d, "lea", "Gw", "M");
def(0x8e, "mov", "Sw", "Ew");
def(0x8f, "pop", "Ew");
def(0x90, "nop");
def(0x98, "cbw");
def(0x99, "cwd");
def(0x9a, "call", "Ap");
def(0x9b, "wait");
def(0x9c, "pushf");
def(0x9d, "popf");
def(0x9e, "sahf");
def(0x9f, "lahf");
def(0xa0, "mov", "al", "Ob");
def(0xa1, "mov", "ax", "Ow");
def(0xa2, "mov", "Ob", "al");
def(0xa3, "mov", "Ow", "ax");
def(0xa4, "movsb");
def(0xa5, "movsw");
def(0xa6, "cmpsb");
def(0xa7, "cmpsw");
def(0xa8, "test", "al", "Ib");
def(0xa9, "test", "ax", "Iw");
def(0xaa, "stosb");
def(0xab, "stosw");
def(0xac, "lodsb");
def(0xad, "lodsw");
def(0xae, "scasb");
def(0xaf, "scasw");
def(0xc2, "ret", "Iw");
def(0xc3, "ret");
def(0xc4, "les", "Gw", "Mp");
def(0xc5, "lds", "Gw", "Mp");
def(0xc6, "mov", "Eb", "Ib");
def(0xc7, "mov", "Ew", "Iw");
def(0xca, "retf", "Iw");
def(0xcb, "retf");
def(0xcc, "int3");
def(0xcd, "int", "Ib");
def(0xce, "into");
def(0xcf, "iret");
def(0xd0, "grp2", "Eb", "1");
def(0xd1, "grp2", "Ew", "1");
def(0xd2, "grp2", "Eb", "cl");
def(0xd3, "grp2", "Ew", "cl");
def(0xd4, "aam", "Ib");
def(0xd5, "aad", "Ib");
def(0xd7, "xlat");
def(0xe0, "loopne", "Jb");
def(0xe1, "loope", "Jb");
def(0xe2, "loop", "Jb");
def(0xe3, "jcxz", "Jb");
def(0xe4, "in", "al", "Ib");
def(0xe5, "in", "ax", "Ib");
def(0xe6, "out", "Ib", "al");
def(0xe7, "out", "Ib", "ax");
def(0xe8, "call", "Jw");
def(0xe9, "jmp", "Jw");
def(0xea, "jmp", "Ap");
def(0xeb, "jmp", "Jb");
def(0xec, "in", "al", "dx");
def(0xed, "in", "ax", "dx");
def(0xee, "out", "dx", "al");
def(0xef, "out", "dx", "ax");
def(0xf4, "hlt");
def(0xf5, "cmc");
def(0xf6, "grp3", "Eb");
def(0xf7, "grp3", "Ew");
def(0xf8, "clc");
def(0xf9, "stc");
def(0xfa, "cli");
def(0xfb, "sti");
def(0xfc, "cld");
def(0xfd, "std");
def(0xfe, "grp4", "Eb");
def(0xff, "grp5", "Ew");

const GRP3 = ["test", "", "not", "neg", "mul", "imul", "div", "idiv"];
const GRP4 = ["inc", "dec", "", "", "", "", "", ""];
const GRP5 = ["inc", "dec", "call", "call", "jmp", "jmp", "push", ""];

/** Operand kinds whose presence fixes the operand size, so memory operands need no "ptr" tag. */
function sizesOperand(spec: OperandSpec): boolean {
  const k = spec[0];
  return k === "G" || k === "S" || k === "Z" || spec === "al" || spec === "ax";
}

export function disassemble(mem: Uint8Array, cs: number, ip: number): { text: string; len: number } {
  const base = (cs & 0xffff) << 4;
  let pc = ip & 0xffff;
  const fetch8 = (): number => {
    const v = mem[(base + pc) & 0xfffff];
    pc = (pc + 1) & 0xffff;
    return v;
  };
  const fetch16 = (): number => {
    const lo = fetch8();
    return lo | (fetch8() << 8);
  };
  const lenSoFar = (): number => (pc - ip) & 0xffff;

  let segPrefix = "";
  let rep = 0;
  let lock = false;
  let op = fetch8();
  for (let guard = 0; guard < 16; guard++) {
    if (op === 0x26) segPrefix = "es:";
    else if (op === 0x2e) segPrefix = "cs:";
    else if (op === 0x36) segPrefix = "ss:";
    else if (op === 0x3e) segPrefix = "ds:";
    else if (op === 0xf2 || op === 0xf3) rep = op;
    else if (op === 0xf0) lock = true;
    else break;
    op = fetch8();
  }
  const spec = OPTABLE[op];
  if (spec === null) return { text: `db ${hex(op, 2)}`, len: lenSoFar() };

  let mnemonic = spec.m;
  const needModrm = spec.ops.some((o) => "EGSMX".includes(o[0])) || mnemonic.startsWith("grp");
  let mod = 0;
  let reg = 0;
  let rm = 0;
  let memText = ""; // ModR/M operand without size tag (register name when mod=3)
  let segUsed = false;
  if (needModrm) {
    const b = fetch8();
    mod = b >> 6;
    reg = (b >> 3) & 7;
    rm = b & 7;
    if (mod !== 3) {
      let inner: string;
      if (mod === 0 && rm === 6) inner = hex(fetch16(), 4);
      else {
        inner = EA_TEXT[rm];
        if (mod === 1) {
          const d = sext8(fetch8());
          if (d < 0) inner += "-" + (-d).toString(16);
          else if (d > 0) inner += "+" + d.toString(16);
        } else if (mod === 2) inner += "+" + hex(fetch16(), 4);
      }
      memText = `${segPrefix}[${inner}]`;
      segUsed = true;
    }
  }
  if (mnemonic.startsWith("grp")) {
    switch (mnemonic) {
      case "grp1": mnemonic = ALU[reg]; break;
      case "grp2": mnemonic = SHIFT[reg]; break;
      case "grp3": mnemonic = GRP3[reg]; break;
      case "grp4": mnemonic = GRP4[reg]; break;
      default: mnemonic = GRP5[reg];
    }
    if (mnemonic === "") return { text: `db ${hex(op, 2)}`, len: lenSoFar() };
  }
  let ops = spec.ops;
  if (mnemonic === "test" && op >= 0xf6 && op <= 0xf7) ops = [ops[0], op === 0xf6 ? "Ib" : "Iw"];
  else if (op === 0xff && (reg === 3 || reg === 5)) ops = ["Mp"];

  const tagged = !ops.some(sizesOperand);
  const out: string[] = [];
  for (const o of ops) {
    const w = o[1] === "w";
    switch (o[0]) {
      case "E":
        if (mod === 3) out.push(w ? REG16[rm] : REG8[rm]);
        else out.push((tagged ? (w ? "word ptr " : "byte ptr ") : "") + memText);
        break;
      case "M":
        if (mod === 3) out.push(REG16[rm]); // undefined encoding; the executor rejects it
        else out.push((o === "Mp" && tagged ? "dword ptr " : "") + memText);
        break;
      case "G": out.push(w ? REG16[reg] : REG8[reg]); break;
      case "S": out.push(SREG[reg & 3]); break;
      case "Z": out.push(w ? REG16[op & 7] : REG8[op & 7]); break;
      case "I":
        if (o === "Ib") out.push(hex(fetch8(), 2));
        else if (o === "Iw") out.push(hex(fetch16(), 4));
        else out.push(hex(sext8(fetch8()) & 0xffff, 4));
        break;
      case "J": {
        const rel = w ? (fetch16() << 16) >> 16 : sext8(fetch8());
        out.push(hex((pc + rel) & 0xffff, 4));
        break;
      }
      case "A": {
        const off = fetch16();
        const seg = fetch16();
        out.push(`${hex(seg, 4)}:${hex(off, 4)}`);
        break;
      }
      case "O":
        out.push(`${segPrefix}[${hex(fetch16(), 4)}]`);
        segUsed = true;
        break;
      case "X": // ESC: opcode number then r/m
        out.push(hex(((op & 7) << 3) | reg, 2));
        out.push(mod === 3 ? REG16[rm] : memText);
        break;
      default:
        out.push(o);
    }
  }
  if (op === 0xd4 && out[0] === "0a") out.length = 0; // plain "aam"/"aad" for the usual base 10
  if (op === 0xd5 && out[0] === "0a") out.length = 0;

  let text = out.length ? `${mnemonic} ${out.join(", ")}` : mnemonic;
  const isString = (op >= 0xa4 && op <= 0xa7) || (op >= 0xaa && op <= 0xaf);
  if (rep !== 0) {
    const isCmp = op === 0xa6 || op === 0xa7 || op === 0xae || op === 0xaf;
    text = `${rep === 0xf2 ? "repne" : isCmp ? "repe" : "rep"} ${text}`;
  }
  if (isString && segPrefix !== "") segUsed = false; // shown as a prefix: "es: rep movsb"
  if (segPrefix !== "" && !segUsed) text = `${segPrefix} ${text}`;
  if (lock) text = `lock ${text}`;
  return { text, len: lenSoFar() };
}
