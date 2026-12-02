// Hand-assembled test vectors for the 8086 core (bytes from the Intel opcode
// map; no dependency on the assembler). Run: npx tsx --test src/lib/emu8086/cpu.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Cpu, CpuError, FLAG, FLAGS_FIXED, disassemble, flagsWord, unpackFlags, type CpuState } from "./cpu";

const CODE_SEG = 0x1000;
const ORG = 0x100;

/** Fresh COM-style CPU with `bytes` at 1000:0100 and the given register overrides. */
function make(bytes: number[], init: Partial<CpuState> = {}): Cpu {
  const cpu = new Cpu();
  cpu.reset();
  Object.assign(cpu.state, { cs: CODE_SEG, ds: CODE_SEG, es: CODE_SEG, ss: CODE_SEG, sp: 0xfffe, ip: ORG }, init);
  cpu.mem.set(bytes, cpu.linear(CODE_SEG, ORG));
  return cpu;
}

/** Runs `bytes` for `steps` instructions and returns the CPU. */
function run(bytes: number[], init: Partial<CpuState> = {}, steps = 1): Cpu {
  const cpu = make(bytes, init);
  for (let i = 0; i < steps; i++) cpu.step();
  return cpu;
}

/** Names of the set status flags, e.g. "CF AF SF". */
function flagsOf(cpu: Cpu): string {
  const f = cpu.state.flags;
  const names: string[] = [];
  for (const [name, bit] of Object.entries(FLAG)) if (f & bit) names.push(name);
  return names.join(" ");
}

function setFlags(cpu: Cpu, ...names: (keyof typeof FLAG)[]): void {
  let f = FLAGS_FIXED;
  for (const n of names) f |= FLAG[n];
  cpu.state.flags = f;
}

test("reset: registers 0, flags F002, not halted", () => {
  const cpu = new Cpu();
  cpu.state.ax = 5;
  cpu.state.halted = true;
  cpu.reset();
  assert.equal(cpu.state.ax, 0);
  assert.equal(cpu.state.flags, 0xf002);
  assert.equal(cpu.state.halted, false);
  assert.equal(cpu.mem.length, 0x100000);
});

test("flagsWord/unpackFlags round trip with reserved bits", () => {
  const w = flagsWord({ cf: true, pf: false, af: true, zf: false, sf: true, tf: false, if: true, df: false, of: true });
  assert.equal(w, 0xf002 | 0x1 | 0x10 | 0x80 | 0x200 | 0x800);
  assert.deepEqual(unpackFlags(w), { cf: true, pf: false, af: true, zf: false, sf: true, tf: false, if: true, df: false, of: true });
});

test("ADD flags: 7FFF+1 sets OF SF AF PF", () => {
  const cpu = run([0x05, 0x01, 0x00], { ax: 0x7fff }); // add ax, 1
  assert.equal(cpu.state.ax, 0x8000);
  assert.equal(flagsOf(cpu), "PF AF SF OF");
});

test("ADD flags: 0F+1 sets AF only (0x10 has odd parity)", () => {
  const cpu = run([0x04, 0x01], { ax: 0x0f }); // add al, 1
  assert.equal(cpu.state.ax & 0xff, 0x10);
  assert.equal(flagsOf(cpu), "AF");
});

test("ADD flags: FF+1 wraps to 0 with CF ZF AF PF, no OF", () => {
  const cpu = run([0x04, 0x01], { ax: 0xff });
  assert.equal(cpu.state.ax & 0xff, 0);
  assert.equal(flagsOf(cpu), "CF PF AF ZF");
});

test("ADD flags: parity of the low byte only", () => {
  assert.equal(flagsOf(run([0x04, 0x03], { ax: 0 })), "PF"); // 03: two bits
  assert.equal(flagsOf(run([0x04, 0x07], { ax: 0 })), ""); // 07: three bits
  assert.equal(flagsOf(run([0x04, 0xff], { ax: 0 })), "PF SF"); // ff: eight bits
  assert.equal(flagsOf(run([0x05, 0x01, 0x07], { ax: 0 })), ""); // 0701: low byte 01 is odd, the high byte's bits do not count
});

test("ADD word: 0100+0100 low byte 00 sets PF, high byte ignored", () => {
  const cpu = run([0x05, 0x00, 0x01], { ax: 0x0100 });
  assert.equal(cpu.state.ax, 0x0200);
  assert.equal(flagsOf(cpu), "PF");
});

test("SUB flags: 0-1 borrows (CF AF SF PF), 80-1 overflows (OF AF)", () => {
  let cpu = run([0x2c, 0x01], { ax: 0 }); // sub al, 1
  assert.equal(cpu.state.ax & 0xff, 0xff);
  assert.equal(flagsOf(cpu), "CF PF AF SF");
  cpu = run([0x2c, 0x01], { ax: 0x80 });
  assert.equal(cpu.state.ax & 0xff, 0x7f);
  assert.equal(flagsOf(cpu), "AF OF");
});

test("CMP sets flags without storing", () => {
  const cpu = run([0x3d, 0x34, 0x12], { ax: 0x1234 }); // cmp ax, 1234
  assert.equal(cpu.state.ax, 0x1234);
  assert.equal(flagsOf(cpu), "PF ZF");
  const lt = run([0x3c, 0x05], { ax: 0x03 }); // cmp al, 5
  assert.ok(lt.state.flags & FLAG.CF);
});

test("INC/DEC keep CF; INC 7FFF sets OF, DEC 8000 sets OF, INC FFFF sets ZF", () => {
  let cpu = make([0x40], { ax: 0xffff }); // inc ax
  setFlags(cpu, "CF");
  cpu.step();
  assert.equal(cpu.state.ax, 0);
  assert.equal(flagsOf(cpu), "CF PF AF ZF");
  cpu = run([0x40], { ax: 0x7fff });
  assert.equal(flagsOf(cpu), "PF AF SF OF");
  cpu = run([0x48], { ax: 0x8000 }); // dec ax
  assert.equal(cpu.state.ax, 0x7fff);
  assert.equal(flagsOf(cpu), "PF AF OF");
  cpu = run([0xfe, 0xc8], { ax: 0x01 }); // dec al (FE /1)
  assert.equal(flagsOf(cpu), "PF ZF");
});

test("NEG: 0 -> ZF no CF; 1 -> CF; 80h -> OF CF", () => {
  assert.equal(flagsOf(run([0xf6, 0xd8], { ax: 0 })), "PF ZF"); // neg al
  let cpu = run([0xf6, 0xd8], { ax: 1 });
  assert.equal(cpu.state.ax & 0xff, 0xff);
  assert.equal(flagsOf(cpu), "CF PF AF SF");
  cpu = run([0xf6, 0xd8], { ax: 0x80 });
  assert.equal(cpu.state.ax & 0xff, 0x80);
  assert.equal(flagsOf(cpu), "CF SF OF");
  cpu = run([0xf7, 0xd8], { ax: 0x8000 }); // neg ax
  assert.equal(flagsOf(cpu), "CF PF SF OF");
});

test("ADC/SBB use carry in", () => {
  let cpu = run([0xf9, 0x14, 0x01], { ax: 0 }, 2); // stc; adc al, 1
  assert.equal(cpu.state.ax & 0xff, 2);
  cpu = run([0xf9, 0x1c, 0x01], { ax: 5 }, 2); // stc; sbb al, 1
  assert.equal(cpu.state.ax & 0xff, 3);
  cpu = run([0xf9, 0x15, 0xff, 0xff], { ax: 0 }, 2); // stc; adc ax, ffff -> 0, CF
  assert.equal(cpu.state.ax, 0);
  assert.equal(flagsOf(cpu), "CF PF AF ZF");
  cpu = run([0xf9, 0x19, 0xc0], { ax: 0, bx: 0x1234 }, 2); // stc; sbb ax, ax -> ffff
  assert.equal(cpu.state.ax, 0xffff);
  assert.equal(flagsOf(cpu), "CF PF AF SF");
});

test("logic ops clear CF/OF and set SZP", () => {
  let cpu = make([0x24, 0x0f], { ax: 0xf0 }); // and al, 0f
  setFlags(cpu, "CF", "OF");
  cpu.step();
  assert.equal(cpu.state.ax & 0xff, 0);
  assert.equal(flagsOf(cpu), "PF ZF");
  cpu = run([0x0c, 0x80], { ax: 0x01 }); // or al, 80
  assert.equal(cpu.state.ax & 0xff, 0x81);
  assert.equal(flagsOf(cpu), "PF SF");
  cpu = run([0x35, 0xff, 0xff], { ax: 0x00ff }); // xor ax, ffff
  assert.equal(cpu.state.ax, 0xff00);
  cpu = run([0xa8, 0x01], { ax: 0x02 }); // test al, 1
  assert.equal(cpu.state.ax, 0x02);
  assert.equal(flagsOf(cpu), "PF ZF");
  cpu = run([0x85, 0xd8], { ax: 0x8000, bx: 0x8000 }); // test ax, bx
  assert.equal(flagsOf(cpu), "PF SF");
});

test("group 1 immediates: 80/81/83 with sign extension", () => {
  let cpu = run([0x80, 0xc3, 0x05], { bx: 0x10 }); // add bl, 5
  assert.equal(cpu.state.bx, 0x15);
  cpu = run([0x81, 0xeb, 0x00, 0x01], { bx: 0x0200 }); // sub bx, 0100
  assert.equal(cpu.state.bx, 0x0100);
  cpu = run([0x83, 0xc3, 0xfe], { bx: 0x0005 }); // add bx, -2
  assert.equal(cpu.state.bx, 0x0003);
  cpu = run([0x83, 0x3e, 0x00, 0x02, 0x07], {}); // cmp word ptr [0200], 7
  cpu.wr16(CODE_SEG, 0x200, 7);
  cpu.state.ip = ORG;
  cpu.step();
  assert.ok(cpu.state.flags & FLAG.ZF);
  assert.equal(cpu.state.ip, ORG + 5);
});

test("MUL: CF=OF when the high half is non-zero", () => {
  let cpu = run([0xf6, 0xe3], { ax: 0x10, bx: 0x10 }); // mul bl
  assert.equal(cpu.state.ax, 0x0100);
  assert.ok(cpu.state.flags & FLAG.CF);
  assert.ok(cpu.state.flags & FLAG.OF);
  cpu = make([0xf6, 0xe3], { ax: 0x02, bx: 0x03 });
  setFlags(cpu, "CF", "OF");
  cpu.step();
  assert.equal(cpu.state.ax, 6);
  assert.equal(cpu.state.flags & (FLAG.CF | FLAG.OF), 0);
  cpu = run([0xf7, 0xe3], { ax: 0x1234, bx: 0x10 }); // mul bx
  assert.equal(cpu.state.ax, 0x2340);
  assert.equal(cpu.state.dx, 0x0001);
  assert.ok(cpu.state.flags & FLAG.CF);
  cpu = run([0xf7, 0xe3], { ax: 0xffff, bx: 0xffff });
  assert.equal(cpu.state.dx, 0xfffe);
  assert.equal(cpu.state.ax, 0x0001);
});

test("IMUL: signed product, CF=OF unless the high half is a sign extension", () => {
  let cpu = run([0xf6, 0xeb], { ax: 0xfe, bx: 0x03 }); // imul bl: -2 * 3
  assert.equal(cpu.state.ax, 0xfffa);
  assert.equal(cpu.state.flags & (FLAG.CF | FLAG.OF), 0);
  cpu = run([0xf6, 0xeb], { ax: 0x7f, bx: 0x02 }); // 127 * 2 = 254: AH=0 is not sext of FE
  assert.equal(cpu.state.ax, 0x00fe);
  assert.equal(cpu.state.flags & (FLAG.CF | FLAG.OF), FLAG.CF | FLAG.OF);
  cpu = run([0xf7, 0xeb], { ax: 0xffff, bx: 0xffff }); // -1 * -1
  assert.equal(cpu.state.ax, 1);
  assert.equal(cpu.state.dx, 0);
  assert.equal(cpu.state.flags & (FLAG.CF | FLAG.OF), 0);
  cpu = run([0xf7, 0xeb], { ax: 0x8000, bx: 0x0002 }); // -32768 * 2 = -65536
  assert.equal(cpu.state.dx, 0xffff);
  assert.equal(cpu.state.ax, 0x0000);
  assert.equal(cpu.state.flags & (FLAG.CF | FLAG.OF), FLAG.CF | FLAG.OF);
});

test("DIV/IDIV quotient and remainder", () => {
  let cpu = run([0xf6, 0xf3], { ax: 0x0105, bx: 0x10 }); // div bl: 261 / 16
  assert.equal(cpu.state.ax & 0xff, 0x10);
  assert.equal(cpu.state.ax >> 8, 0x05);
  cpu = run([0xf7, 0xf3], { dx: 0x0001, ax: 0x0000, bx: 0x0002 }); // div bx: 65536 / 2
  assert.equal(cpu.state.ax, 0x8000);
  assert.equal(cpu.state.dx, 0);
  cpu = run([0xf7, 0xf3], { dx: 0x8000, ax: 0x0000, bx: 0xffff }); // div bx: 80000000h / ffffh (unsigned)
  assert.equal(cpu.state.ax, 0x8000);
  assert.equal(cpu.state.dx, 0x8000);
  cpu = run([0xf6, 0xfb], { ax: 0xfff7, bx: 0x02 }); // idiv bl: -9 / 2 = -4 rem -1
  assert.equal(cpu.state.ax & 0xff, 0xfc);
  assert.equal(cpu.state.ax >> 8, 0xff);
  cpu = run([0xf7, 0xfb], { dx: 0xffff, ax: 0xfff7, bx: 0xfffe }); // idiv bx: -9 / -2 = 4 rem -1
  assert.equal(cpu.state.ax, 4);
  assert.equal(cpu.state.dx, 0xffff);
});

/** Installs a vector and returns the CPU so that INT n lands at handlerSeg:0. */
function withVector(cpu: Cpu, n: number, seg: number, off: number): Cpu {
  cpu.writeWord(n * 4, off);
  cpu.writeWord(n * 4 + 2, seg);
  return cpu;
}

test("DIV by zero raises INT 0 pushing the address of the next instruction", () => {
  const cpu = withVector(make([0xf6, 0xf3, 0x90], { ax: 0x1234, bx: 0 }), 0, 0x2000, 0x0010);
  setFlags(cpu, "IF", "CF");
  cpu.step();
  assert.equal(cpu.state.cs, 0x2000);
  assert.equal(cpu.state.ip, 0x0010);
  assert.equal(cpu.state.sp, 0xfff8);
  assert.equal(cpu.rd16(CODE_SEG, 0xfff8), ORG + 2, "pushed IP is the instruction after DIV (8086)");
  assert.equal(cpu.rd16(CODE_SEG, 0xfffa), CODE_SEG);
  assert.equal(cpu.rd16(CODE_SEG, 0xfffc), FLAGS_FIXED | FLAG.IF | FLAG.CF);
  assert.equal(cpu.state.flags & FLAG.IF, 0, "IF cleared");
  assert.equal(cpu.state.ax, 0x1234, "AX untouched");
});

test("DIV quotient overflow and IDIV -128 raise INT 0; no vector throws", () => {
  let cpu = withVector(make([0xf6, 0xf3], { ax: 0x1000, bx: 0x01 }), 0, 0x2000, 0);
  cpu.step();
  assert.equal(cpu.state.cs, 0x2000);
  cpu = withVector(make([0xf6, 0xfb], { ax: 0xff80, bx: 0x01 }), 0, 0x2000, 0); // idiv bl: -128/1
  cpu.step();
  assert.equal(cpu.state.cs, 0x2000);
  cpu = withVector(make([0xf7, 0xfb], { dx: 0x0001, ax: 0x0000, bx: 0x0002 }), 0, 0x2000, 0); // 65536/2 > 7fff
  cpu.step();
  assert.equal(cpu.state.cs, 0x2000);
  cpu = make([0xf6, 0xf3], { ax: 1, bx: 0 });
  assert.throws(() => cpu.step(), (e: unknown) => e instanceof CpuError && e.message === "unhandled interrupt 00h");
  assert.equal(cpu.state.ip, ORG, "IP left on the faulting instruction after the throw");
});

test("INT 0 goes through intHandlers first", () => {
  const cpu = make([0xf6, 0xf3], { ax: 1, bx: 0 });
  let seen = -1;
  cpu.intHandlers.set(0, (c, n) => {
    seen = n;
    assert.equal(c.state.ip, ORG + 2);
    return true;
  });
  cpu.step();
  assert.equal(seen, 0);
  assert.equal(cpu.state.ip, ORG + 2);
});

test("all 24 ModR/M memory forms: effective address and default segment", () => {
  const regs = { bx: 0x1000, si: 0x0010, di: 0x0020, bp: 0x2000, ds: 0x3000, ss: 0x4000 };
  const bases = [
    regs.bx + regs.si, regs.bx + regs.di, regs.bp + regs.si, regs.bp + regs.di,
    regs.si, regs.di, regs.bp, regs.bx,
  ];
  const stackBased = [false, false, true, true, false, false, true, false];
  for (let mod = 0; mod < 3; mod++) {
    for (let rm = 0; rm < 8; rm++) {
      const bytes = [0x8b, (mod << 6) | rm]; // mov ax, [...]
      let ea: number;
      let seg: number;
      if (mod === 0 && rm === 6) {
        bytes.push(0x34, 0x12);
        ea = 0x1234;
        seg = regs.ds; // direct address: DS, not BP/SS
      } else {
        let disp = 0;
        if (mod === 1) {
          bytes.push(0xfe); // -2
          disp = -2;
        } else if (mod === 2) {
          bytes.push(0x00, 0x01); // +0100
          disp = 0x100;
        }
        ea = (bases[rm] + disp) & 0xffff;
        seg = stackBased[rm] ? regs.ss : regs.ds;
      }
      const cpu = make(bytes, regs);
      const marker = 0xa000 | (mod << 4) | rm;
      cpu.wr16(seg, ea, marker);
      // Poison the other segment at the same offset so a wrong default is caught.
      cpu.wr16(seg === regs.ds ? regs.ss : regs.ds, ea, 0xdead);
      cpu.step();
      assert.equal(cpu.state.ax, marker, `mod=${mod} rm=${rm}`);
      assert.equal(cpu.state.ip, ORG + bytes.length);
    }
  }
});

test("segment override prefix applies to the ModR/M operand", () => {
  const cpu = make([0x26, 0x8b, 0x05], { es: 0x5000, ds: 0x3000, di: 0x10 }); // mov ax, es:[di]
  cpu.wr16(0x5000, 0x10, 0xbeef);
  cpu.wr16(0x3000, 0x10, 0x0bad);
  const r = cpu.step();
  assert.equal(cpu.state.ax, 0xbeef);
  assert.equal(r.len, 3);
  assert.equal(r.text, "mov ax, es:[di]");
  const bp = make([0x3e, 0x8b, 0x46, 0x02], { ds: 0x3000, ss: 0x4000, bp: 0x100 }); // mov ax, ds:[bp+2]
  bp.wr16(0x3000, 0x102, 0x1111);
  bp.wr16(0x4000, 0x102, 0x2222);
  bp.step();
  assert.equal(bp.state.ax, 0x1111);
});

test("shifts by 1: CF and OF", () => {
  let cpu = run([0xd0, 0xe0], { ax: 0x80 }); // shl al, 1
  assert.equal(cpu.state.ax & 0xff, 0);
  assert.equal(flagsOf(cpu), "CF PF ZF OF");
  cpu = run([0xd0, 0xe0], { ax: 0x40 });
  assert.equal(cpu.state.ax & 0xff, 0x80);
  assert.equal(flagsOf(cpu), "SF OF");
  cpu = run([0xd0, 0xe8], { ax: 0x81 }); // shr al, 1
  assert.equal(cpu.state.ax & 0xff, 0x40);
  assert.equal(flagsOf(cpu), "CF OF");
  cpu = run([0xd0, 0xf8], { ax: 0x81 }); // sar al, 1
  assert.equal(cpu.state.ax & 0xff, 0xc0);
  assert.equal(flagsOf(cpu), "CF PF SF");
  cpu = run([0xd1, 0xe0], { ax: 0x8001 }); // shl ax, 1
  assert.equal(cpu.state.ax, 0x0002);
  assert.equal(flagsOf(cpu), "CF OF");
});

test("rotates by 1: only CF and OF change", () => {
  let cpu = make([0xd0, 0xc0], { ax: 0x81 }); // rol al, 1
  setFlags(cpu, "ZF");
  cpu.step();
  assert.equal(cpu.state.ax & 0xff, 0x03);
  assert.equal(flagsOf(cpu), "CF ZF OF");
  cpu = run([0xd0, 0xc8], { ax: 0x01 }); // ror al, 1
  assert.equal(cpu.state.ax & 0xff, 0x80);
  assert.equal(flagsOf(cpu), "CF OF");
  cpu = make([0xd0, 0xd0], { ax: 0x80 }); // rcl al, 1 with CF=1
  setFlags(cpu, "CF");
  cpu.step();
  assert.equal(cpu.state.ax & 0xff, 0x01);
  assert.equal(flagsOf(cpu), "CF OF");
  cpu = make([0xd0, 0xd8], { ax: 0x01 }); // rcr al, 1 with CF=1
  setFlags(cpu, "CF");
  cpu.step();
  assert.equal(cpu.state.ax & 0xff, 0x80);
  assert.equal(flagsOf(cpu), "CF OF");
  cpu = run([0xd1, 0xc0], { ax: 0x4000 }); // rol ax, 1 -> 8000, CF=0, OF=1
  assert.equal(cpu.state.ax, 0x8000);
  assert.equal(flagsOf(cpu), "OF");
});

test("shifts by CL use the full unmasked count; count 0 leaves flags", () => {
  let cpu = run([0xd2, 0xe0], { ax: 0x0f, cx: 4 }); // shl al, cl
  assert.equal(cpu.state.ax & 0xff, 0xf0);
  assert.equal(flagsOf(cpu), "PF SF OF"); // OF from the last iteration (undefined on the 8086 for counts > 1)
  cpu = run([0xd2, 0xe0], { ax: 0xff, cx: 0x20 }); // 32 shifts: an 80186 would mask to 0
  assert.equal(cpu.state.ax & 0xff, 0x00);
  assert.equal(flagsOf(cpu), "PF ZF");
  cpu = run([0xd3, 0xe0], { ax: 0x1234, cx: 4 }); // shl ax, cl
  assert.equal(cpu.state.ax, 0x2340);
  cpu = run([0xd3, 0xe8], { ax: 0x1234, cx: 4 }); // shr ax, cl
  assert.equal(cpu.state.ax, 0x0123);
  assert.ok(!(cpu.state.flags & FLAG.CF));
  cpu = run([0xd2, 0xc0], { ax: 0x81, cx: 9 }); // rol al, cl by 9 = by 1
  assert.equal(cpu.state.ax & 0xff, 0x03);
  cpu = make([0xd2, 0xe0], { ax: 0x80, cx: 0 });
  setFlags(cpu, "CF", "ZF");
  cpu.step();
  assert.equal(cpu.state.ax & 0xff, 0x80);
  assert.equal(flagsOf(cpu), "CF ZF");
  cpu = make([0xd3, 0xe8], { ax: 0xffff, cx: 0x10 }); // shr ax, 16 -> 0, CF=1
  cpu.step();
  assert.equal(cpu.state.ax, 0);
  assert.ok(cpu.state.flags & FLAG.CF);
  cpu = run([0xd0, 0x26, 0x00, 0x02], {}); // shl byte ptr [0200], 1
  cpu.wr8(CODE_SEG, 0x200, 0x21);
  cpu.state.ip = ORG;
  cpu.step();
  assert.equal(cpu.rd8(CODE_SEG, 0x200), 0x42);
});

test("REP MOVSB: one iteration per step, IP stays until CX=0", () => {
  const cpu = make([0xf3, 0xa4, 0x90], { si: 0x200, di: 0x300, cx: 3 });
  cpu.mem.set([0x61, 0x62, 0x63], cpu.linear(CODE_SEG, 0x200));
  let r = cpu.step();
  assert.equal(r.text, "rep movsb");
  assert.equal(r.len, 2);
  assert.equal(cpu.state.ip, ORG);
  assert.equal(cpu.state.cx, 2);
  cpu.step();
  r = cpu.step();
  assert.equal(cpu.state.cx, 0);
  assert.equal(cpu.state.ip, ORG + 2);
  assert.equal(cpu.state.si, 0x203);
  assert.equal(cpu.state.di, 0x303);
  assert.deepEqual(Array.from(cpu.mem.subarray(cpu.linear(CODE_SEG, 0x300), cpu.linear(CODE_SEG, 0x303))), [0x61, 0x62, 0x63]);
  const skip = make([0xf3, 0xa4], { cx: 0, si: 0x200, di: 0x300 });
  skip.step();
  assert.equal(skip.state.ip, ORG + 2, "REP with CX=0 does nothing");
  assert.equal(skip.state.si, 0x200);
});

test("MOVSW with DF=1 moves backwards; overrides apply to the source", () => {
  const cpu = make([0xfd, 0xf3, 0xa5], { si: 0x202, di: 0x302, cx: 2 });
  cpu.wr16(CODE_SEG, 0x200, 0x1111);
  cpu.wr16(CODE_SEG, 0x202, 0x2222);
  cpu.step();
  cpu.step();
  cpu.step();
  assert.equal(cpu.rd16(CODE_SEG, 0x302), 0x2222);
  assert.equal(cpu.rd16(CODE_SEG, 0x300), 0x1111);
  assert.equal(cpu.state.si, 0x1fe);
  assert.equal(cpu.state.di, 0x2fe);
  const ov = make([0x26, 0xa4], { es: 0x5000, ds: 0x3000, si: 0, di: 0 }); // es: movsb
  ov.wr8(0x5000, 0, 0x77);
  ov.step();
  assert.equal(ov.rd8(0x5000, 0), 0x77, "source read from ES, destination still ES:DI");
  assert.equal(ov.state.si, 1);
});

test("STOSB/STOSW/LODSB", () => {
  let cpu = make([0xf3, 0xaa], { ax: 0x41, di: 0x300, cx: 4 });
  for (let i = 0; i < 4; i++) cpu.step();
  assert.deepEqual(Array.from(cpu.mem.subarray(cpu.linear(CODE_SEG, 0x300), cpu.linear(CODE_SEG, 0x304))), [0x41, 0x41, 0x41, 0x41]);
  assert.equal(cpu.state.di, 0x304);
  cpu = run([0xab], { ax: 0x1234, di: 0x300 });
  assert.equal(cpu.rd16(CODE_SEG, 0x300), 0x1234);
  assert.equal(cpu.state.di, 0x302);
  cpu = make([0xac], { si: 0x200, ax: 0xff00 });
  cpu.wr8(CODE_SEG, 0x200, 0x5a);
  cpu.step();
  assert.equal(cpu.state.ax, 0xff5a);
  assert.equal(cpu.state.si, 0x201);
  cpu = make([0xad], { si: 0x200 });
  cpu.wr16(CODE_SEG, 0x200, 0xabcd);
  cpu.step();
  assert.equal(cpu.state.ax, 0xabcd);
});

test("REPE CMPSB stops at the first difference, REPNE SCASB at the first match", () => {
  const cpu = make([0xf3, 0xa6], { si: 0x200, di: 0x300, cx: 5 });
  cpu.mem.set([0x61, 0x62, 0x63, 0x64, 0x65], cpu.linear(CODE_SEG, 0x200));
  cpu.mem.set([0x61, 0x62, 0x78, 0x64, 0x65], cpu.linear(CODE_SEG, 0x300));
  cpu.step();
  cpu.step();
  cpu.step();
  assert.equal(cpu.state.cx, 2);
  assert.equal(cpu.state.ip, ORG + 2, "left the loop at the mismatch");
  assert.equal(cpu.state.flags & FLAG.ZF, 0);
  assert.equal(cpu.state.si, 0x203);
  const eq = make([0xf3, 0xa6], { si: 0x200, di: 0x300, cx: 2 });
  eq.mem.set([1, 2], eq.linear(CODE_SEG, 0x200));
  eq.mem.set([1, 2], eq.linear(CODE_SEG, 0x300));
  eq.step();
  eq.step();
  assert.equal(eq.state.cx, 0);
  assert.ok(eq.state.flags & FLAG.ZF);
  const sc = make([0xf2, 0xae], { ax: 0x63, di: 0x300, cx: 10 });
  sc.mem.set([0x61, 0x62, 0x63, 0x64], sc.linear(CODE_SEG, 0x300));
  let r = sc.step();
  assert.equal(r.text, "repne scasb");
  sc.step();
  r = sc.step();
  assert.ok(sc.state.flags & FLAG.ZF);
  assert.equal(sc.state.cx, 7);
  assert.equal(sc.state.di, 0x303);
  assert.equal(sc.state.ip, ORG + 2);
  const ne = make([0xf3, 0xae], { ax: 0x61, di: 0x300, cx: 3 }); // repe scasb over "aab"
  ne.mem.set([0x61, 0x61, 0x62], ne.linear(CODE_SEG, 0x300));
  ne.step();
  ne.step();
  ne.step();
  assert.equal(ne.state.cx, 0);
  assert.equal(ne.state.flags & FLAG.ZF, 0);
});

test("PUSH SP pushes the value before the decrement", () => {
  const cpu = run([0x54], { sp: 0xfffe }); // push sp
  assert.equal(cpu.state.sp, 0xfffc);
  assert.equal(cpu.rd16(CODE_SEG, 0xfffc), 0xfffe);
  const pop = make([0x5c], { sp: 0xfffc });
  pop.wr16(CODE_SEG, 0xfffc, 0x1234);
  pop.step();
  assert.equal(pop.state.sp, 0x1234);
});

test("push/pop registers and segments, PUSHF/POPF, push/pop memory", () => {
  let cpu = run([0x50, 0x1e, 0x9c], { ax: 0x1234, ds: 0x5678 }, 3);
  setFlags(cpu);
  assert.equal(cpu.rd16(CODE_SEG, 0xfffc), 0x1234);
  assert.equal(cpu.rd16(CODE_SEG, 0xfffa), 0x5678);
  assert.equal(cpu.rd16(CODE_SEG, 0xfff8) & 0xf002, 0xf002, "reserved bits pushed set");
  cpu = make([0x9d], { sp: 0xfffc });
  cpu.wr16(CODE_SEG, 0xfffc, 0xffff);
  cpu.step();
  assert.equal(cpu.state.flags, 0xffd7, "POPF keeps only the defined bits plus the fixed ones");
  cpu = make([0x9d], { sp: 0xfffc });
  cpu.wr16(CODE_SEG, 0xfffc, 0);
  cpu.step();
  assert.equal(cpu.state.flags, 0xf002);
  cpu = make([0x07, 0x0f], { sp: 0xfffa });
  cpu.wr16(CODE_SEG, 0xfffa, 0x2222);
  cpu.wr16(CODE_SEG, 0xfffc, 0x3333);
  cpu.step();
  cpu.step();
  assert.equal(cpu.state.es, 0x2222);
  assert.equal(cpu.state.cs, 0x3333, "POP CS accepted as on the 8086");
  cpu = make([0xff, 0x36, 0x00, 0x02, 0x8f, 0x06, 0x02, 0x02], {}); // push [0200]; pop [0202]
  cpu.wr16(CODE_SEG, 0x200, 0x4321);
  cpu.step();
  cpu.step();
  assert.equal(cpu.rd16(CODE_SEG, 0x202), 0x4321);
  assert.equal(cpu.state.sp, 0xfffe);
});

test("CALL/RET near, RET n, and CALL/RETF far", () => {
  const cpu = make([0xe8, 0x03, 0x00, 0x90, 0x90, 0x90, 0xc3], {}); // call +3; ...; ret
  cpu.step();
  assert.equal(cpu.state.ip, ORG + 6);
  assert.equal(cpu.rd16(CODE_SEG, 0xfffc), ORG + 3);
  cpu.step();
  assert.equal(cpu.state.ip, ORG + 3);
  assert.equal(cpu.state.sp, 0xfffe);
  const retn = make([0xc2, 0x04, 0x00], { sp: 0xfff8 });
  retn.wr16(CODE_SEG, 0xfff8, 0x0123);
  retn.step();
  assert.equal(retn.state.ip, 0x0123);
  assert.equal(retn.state.sp, 0xfffe);
  const far = make([0x9a, 0x00, 0x02, 0x00, 0x20], {}); // call 2000:0200
  far.mem.set([0xcb], far.linear(0x2000, 0x200)); // retf
  far.step();
  assert.equal(far.state.cs, 0x2000);
  assert.equal(far.state.ip, 0x0200);
  assert.equal(far.rd16(CODE_SEG, 0xfffc), CODE_SEG);
  assert.equal(far.rd16(CODE_SEG, 0xfffa), ORG + 5);
  far.step();
  assert.equal(far.state.cs, CODE_SEG);
  assert.equal(far.state.ip, ORG + 5);
  assert.equal(far.state.sp, 0xfffe);
  const ind = make([0xff, 0x1e, 0x00, 0x02], {}); // call dword ptr [0200]
  ind.wr16(CODE_SEG, 0x200, 0x0010);
  ind.wr16(CODE_SEG, 0x202, 0x3000);
  ind.step();
  assert.equal(ind.state.cs, 0x3000);
  assert.equal(ind.state.ip, 0x0010);
  const reg = run([0xff, 0xd3], { bx: 0x0400 }); // call bx
  assert.equal(reg.state.ip, 0x0400);
  assert.equal(reg.rd16(CODE_SEG, 0xfffc), ORG + 2);
});

test("JMP short/near/far and indirect", () => {
  assert.equal(run([0xeb, 0xfe]).state.ip, ORG); // jmp $
  assert.equal(run([0xe9, 0x00, 0x01]).state.ip, ORG + 0x103);
  const far = run([0xea, 0x34, 0x12, 0x00, 0x20]);
  assert.equal(far.state.cs, 0x2000);
  assert.equal(far.state.ip, 0x1234);
  assert.equal(run([0xff, 0xe0], { ax: 0x0500 }).state.ip, 0x0500); // jmp ax
  const mem = make([0xff, 0x2f], { bx: 0x200 }); // jmp dword ptr [bx]
  mem.wr16(CODE_SEG, 0x200, 0x0001);
  mem.wr16(CODE_SEG, 0x202, 0x4000);
  mem.step();
  assert.equal(mem.state.cs, 0x4000);
  assert.equal(mem.state.ip, 1);
});

test("INT n / IRET round trip restores flags and CS:IP", () => {
  const cpu = withVector(make([0xcd, 0x21, 0x90], {}), 0x21, 0x2000, 0x0000);
  cpu.mem.set([0xf8, 0xcf], cpu.linear(0x2000, 0)); // clc; iret
  setFlags(cpu, "CF", "IF", "TF", "DF");
  cpu.state.flags &= ~FLAG.TF; // keep TF off for this test
  const r = cpu.step();
  assert.equal(r.text, "int 21");
  assert.equal(cpu.state.cs, 0x2000);
  assert.equal(cpu.state.ip, 0);
  assert.equal(cpu.state.flags & FLAG.IF, 0);
  assert.equal(cpu.state.sp, 0xfff8);
  assert.equal(cpu.rd16(CODE_SEG, 0xfff8), ORG + 2);
  cpu.step(); // clc
  assert.equal(cpu.state.flags & FLAG.CF, 0);
  cpu.step(); // iret
  assert.equal(cpu.state.cs, CODE_SEG);
  assert.equal(cpu.state.ip, ORG + 2);
  assert.equal(cpu.state.sp, 0xfffe);
  assert.equal(cpu.state.flags, FLAGS_FIXED | FLAG.CF | FLAG.IF | FLAG.DF);
});

test("INT n: JS handler returning true skips the vector table; zero vector throws", () => {
  const cpu = make([0xcd, 0x21], { ax: 0x0900 });
  let got: number[] = [];
  cpu.intHandlers.set(0x21, (c, n) => {
    got = [n, c.state.ip];
    return true;
  });
  cpu.step();
  assert.deepEqual(got, [0x21, ORG + 2]);
  assert.equal(cpu.state.sp, 0xfffe, "nothing pushed");
  const fallthrough = withVector(make([0xcd, 0x21], {}), 0x21, 0x2000, 0);
  fallthrough.intHandlers.set(0x21, () => false);
  fallthrough.step();
  assert.equal(fallthrough.state.cs, 0x2000);
  const none = make([0xcd, 0x80], {});
  assert.throws(() => none.step(), (e: unknown) => e instanceof CpuError && e.message === "unhandled interrupt 80h" && e.ip === ORG);
  assert.equal(none.state.ip, ORG);
});

test("INT 3, INTO", () => {
  const cpu = withVector(make([0xcc], {}), 3, 0x2000, 0x0003);
  cpu.step();
  assert.equal(cpu.state.ip, 3);
  assert.equal(cpu.rd16(CODE_SEG, 0xfff8), ORG + 1);
  const into = withVector(make([0xce], {}), 4, 0x2000, 0x0004);
  setFlags(into, "OF");
  into.step();
  assert.equal(into.state.cs, 0x2000);
  const noInto = make([0xce], {});
  noInto.step();
  assert.equal(noInto.state.ip, ORG + 1);
});

test("TF single-step trap fires after the instruction", () => {
  const cpu = withVector(make([0x90], {}), 1, 0x2000, 0x0001);
  setFlags(cpu, "TF");
  cpu.step();
  assert.equal(cpu.state.cs, 0x2000);
  assert.equal(cpu.state.ip, 1);
  assert.equal(cpu.rd16(CODE_SEG, 0xfff8), ORG + 1);
  assert.equal(cpu.state.flags & FLAG.TF, 0);
});

test("JCXZ and LOOP/LOOPE/LOOPNE", () => {
  assert.equal(run([0xe3, 0x02], { cx: 0 }).state.ip, ORG + 4);
  assert.equal(run([0xe3, 0x02], { cx: 1 }).state.ip, ORG + 2);
  let cpu = run([0xe2, 0xfe], { cx: 3 }); // loop $
  assert.equal(cpu.state.ip, ORG);
  assert.equal(cpu.state.cx, 2);
  cpu = run([0xe2, 0xfe], { cx: 1 });
  assert.equal(cpu.state.ip, ORG + 2);
  assert.equal(cpu.state.cx, 0);
  cpu = run([0xe2, 0xfe], { cx: 0 }); // wraps to FFFF and jumps
  assert.equal(cpu.state.cx, 0xffff);
  assert.equal(cpu.state.ip, ORG);
  cpu = make([0xe1, 0xfe], { cx: 5 }); // loope with ZF=0: falls through
  cpu.step();
  assert.equal(cpu.state.ip, ORG + 2);
  cpu = make([0xe1, 0xfe], { cx: 5 });
  setFlags(cpu, "ZF");
  cpu.step();
  assert.equal(cpu.state.ip, ORG);
  cpu = make([0xe0, 0xfe], { cx: 5 }); // loopne with ZF=0: jumps
  cpu.step();
  assert.equal(cpu.state.ip, ORG);
  cpu = make([0xe0, 0xfe], { cx: 5 });
  setFlags(cpu, "ZF");
  cpu.step();
  assert.equal(cpu.state.ip, ORG + 2);
});

test("conditional jumps", () => {
  const taken = (op: number, ...flags: (keyof typeof FLAG)[]): boolean => {
    const cpu = make([op, 0x10], {});
    setFlags(cpu, ...flags);
    cpu.step();
    return cpu.state.ip === ORG + 0x12;
  };
  assert.equal(taken(0x75), true); // jnz
  assert.equal(taken(0x75, "ZF"), false);
  assert.equal(taken(0x74, "ZF"), true); // jz
  assert.equal(taken(0x72, "CF"), true); // jb
  assert.equal(taken(0x77, "CF"), false); // ja
  assert.equal(taken(0x77), true);
  assert.equal(taken(0x76, "ZF"), true); // jbe
  assert.equal(taken(0x7c, "SF"), true); // jl: SF != OF
  assert.equal(taken(0x7c, "SF", "OF"), false);
  assert.equal(taken(0x7d, "SF", "OF"), true); // jge
  assert.equal(taken(0x7e, "ZF"), true); // jle
  assert.equal(taken(0x7f, "ZF"), false); // jg
  assert.equal(taken(0x7f), true);
  assert.equal(taken(0x70, "OF"), true); // jo
  assert.equal(taken(0x78, "SF"), true); // js
  assert.equal(taken(0x7a, "PF"), true); // jp
  assert.equal(taken(0x7b, "PF"), false); // jnp
  const back = run([0x90, 0xeb, 0xfd], {}, 2); // nop; jmp -3
  assert.equal(back.state.ip, ORG);
});

test("HLT halts; further steps do nothing", () => {
  const cpu = run([0xf4, 0x90]);
  assert.equal(cpu.state.halted, true);
  assert.equal(cpu.state.ip, ORG + 1);
  const r = cpu.step();
  assert.equal(r.len, 0);
  assert.equal(cpu.state.ip, ORG + 1);
});

test("XLAT with and without override", () => {
  const cpu = make([0xd7], { bx: 0x200, ax: 0x02 });
  cpu.wr8(CODE_SEG, 0x202, 0x5a);
  cpu.step();
  assert.equal(cpu.state.ax & 0xff, 0x5a);
  const ov = make([0x26, 0xd7], { es: 0x5000, bx: 0x10, ax: 0x01 });
  ov.wr8(0x5000, 0x11, 0x7e);
  ov.step();
  assert.equal(ov.state.ax & 0xff, 0x7e);
});

test("LAHF/SAHF", () => {
  const cpu = make([0x9f], { ax: 0 });
  setFlags(cpu, "CF", "ZF", "OF");
  cpu.step();
  assert.equal(cpu.state.ax >> 8, 0x43, "SF ZF AF PF CF plus bit 1");
  const sahf = make([0x9e], { ax: 0xff00 });
  setFlags(sahf, "OF");
  sahf.step();
  assert.equal(sahf.state.flags, FLAGS_FIXED | FLAG.OF | 0xd5);
  const clear = make([0x9e], { ax: 0x0000 });
  setFlags(clear, "CF", "ZF", "IF");
  clear.step();
  assert.equal(clear.state.flags, FLAGS_FIXED | FLAG.IF);
});

test("AAM/AAD/DAA/DAS/AAA/AAS", () => {
  let cpu = run([0xd4, 0x0a], { ax: 0x003f }); // aam: 63 -> 06 03
  assert.equal(cpu.state.ax, 0x0603);
  assert.equal(flagsOf(cpu), "PF");
  cpu = run([0xd5, 0x0a], { ax: 0x0603 }); // aad -> 63
  assert.equal(cpu.state.ax, 0x003f);
  cpu = run([0x04, 0x27, 0x27], { ax: 0x15 }, 2); // add al, 27h; daa -> 42
  assert.equal(cpu.state.ax & 0xff, 0x42);
  assert.equal(cpu.state.flags & FLAG.CF, 0);
  cpu = run([0x04, 0x01, 0x27], { ax: 0x99 }, 2); // 99 + 01 -> 00 with CF
  assert.equal(cpu.state.ax & 0xff, 0x00);
  assert.ok(cpu.state.flags & FLAG.CF);
  assert.ok(cpu.state.flags & FLAG.ZF);
  cpu = run([0x2c, 0x05, 0x2f], { ax: 0x42 }, 2); // 42 - 05 -> 37 after das
  assert.equal(cpu.state.ax & 0xff, 0x37);
  cpu = run([0x37], { ax: 0x000f }); // aaa
  assert.equal(cpu.state.ax, 0x0105);
  assert.ok(cpu.state.flags & FLAG.AF);
  assert.ok(cpu.state.flags & FLAG.CF);
  cpu = run([0x37], { ax: 0x0005 });
  assert.equal(cpu.state.ax, 0x0005);
  assert.equal(cpu.state.flags & (FLAG.AF | FLAG.CF), 0);
  cpu = run([0x3f], { ax: 0x0100 }); // aas on AL=0 with AF clear: nothing
  assert.equal(cpu.state.ax, 0x0100);
  cpu = run([0x2c, 0x03, 0x3f], { ax: 0x0102 }, 2); // 2 - 3 -> ff, aas -> AH=0, AL=9
  assert.equal(cpu.state.ax, 0x0009);
  const de = withVector(make([0xd4, 0x00], {}), 0, 0x2000, 0); // aam 0 -> INT 0
  de.step();
  assert.equal(de.state.cs, 0x2000);
});

test("CBW/CWD, XCHG, LEA, LES/LDS, MOV sreg, moffs, MOV imm to memory", () => {
  assert.equal(run([0x98], { ax: 0x0080 }).state.ax, 0xff80);
  assert.equal(run([0x98], { ax: 0xff7f }).state.ax, 0x007f);
  let cpu = run([0x99], { ax: 0x8000 });
  assert.equal(cpu.state.dx, 0xffff);
  cpu = run([0x93], { ax: 1, bx: 2 }); // xchg ax, bx
  assert.equal(cpu.state.ax, 2);
  assert.equal(cpu.state.bx, 1);
  cpu = make([0x86, 0x07], { ax: 0x11, bx: 0x200 }); // xchg [bx], al
  cpu.wr8(CODE_SEG, 0x200, 0x22);
  cpu.step();
  assert.equal(cpu.state.ax & 0xff, 0x22);
  assert.equal(cpu.rd8(CODE_SEG, 0x200), 0x11);
  cpu = run([0x8d, 0x40, 0x05], { bx: 0x1000, si: 0x10 }); // lea ax, [bx+si+5]
  assert.equal(cpu.state.ax, 0x1015);
  cpu = make([0xc4, 0x3e, 0x00, 0x02, 0xc5, 0x36, 0x00, 0x02], {}); // les di, [0200]; lds si, [0200]
  cpu.wr16(CODE_SEG, 0x200, 0x1234);
  cpu.wr16(CODE_SEG, 0x202, 0x5678);
  cpu.step();
  cpu.step();
  assert.equal(cpu.state.di, 0x1234);
  assert.equal(cpu.state.es, 0x5678);
  assert.equal(cpu.state.si, 0x1234);
  assert.equal(cpu.state.ds, 0x5678);
  cpu = run([0x8e, 0xd8, 0x8c, 0xc1], { ax: 0x2345, es: 0x1111 }, 2); // mov ds, ax; mov cx, es
  assert.equal(cpu.state.ds, 0x2345);
  assert.equal(cpu.state.cx, 0x1111);
  cpu = make([0xa1, 0x00, 0x02, 0xa2, 0x02, 0x02], {}); // mov ax, [0200]; mov [0202], al
  cpu.wr16(CODE_SEG, 0x200, 0xabcd);
  cpu.step();
  cpu.step();
  assert.equal(cpu.state.ax, 0xabcd);
  assert.equal(cpu.rd8(CODE_SEG, 0x202), 0xcd);
  cpu = run([0xc7, 0x06, 0x00, 0x02, 0x34, 0x12, 0xc6, 0x47, 0x01, 0x99], { bx: 0x300 }, 2);
  assert.equal(cpu.rd16(CODE_SEG, 0x200), 0x1234);
  assert.equal(cpu.rd8(CODE_SEG, 0x301), 0x99);
  cpu = run([0xb4, 0x09, 0xbb, 0xcd, 0xab], { ax: 0x0001 }, 2); // mov ah, 9; mov bx, abcd
  assert.equal(cpu.state.ax, 0x0901);
  assert.equal(cpu.state.bx, 0xabcd);
  cpu = run([0xf6, 0xd3], { bx: 0x0f }); // not bl
  assert.equal(cpu.state.bx, 0xf0);
});

test("IN/OUT, ESC, WAIT, LOCK, flag instructions", () => {
  let cpu = run([0xe4, 0x60], { ax: 0xffff }); // in al, 60
  assert.equal(cpu.state.ax, 0xff00);
  cpu = run([0xed], { ax: 0xffff, dx: 0x3f8 }); // in ax, dx
  assert.equal(cpu.state.ax, 0);
  cpu = run([0xe6, 0x60, 0xee], {}, 2);
  assert.equal(cpu.state.ip, ORG + 3);
  cpu = run([0xd9, 0x06, 0x00, 0x02], {}); // esc with a memory operand
  assert.equal(cpu.state.ip, ORG + 4);
  cpu = run([0x9b, 0xf0, 0x87, 0xd8], { ax: 1, bx: 2 }, 2); // wait; lock xchg ax, bx
  assert.equal(cpu.state.ax, 2);
  assert.equal(cpu.state.ip, ORG + 4);
  cpu = run([0xf9, 0xf5, 0xfd, 0xfb, 0xfa, 0xfc, 0xf8], {}, 7);
  assert.equal(cpu.state.flags, FLAGS_FIXED);
  cpu = run([0xf9, 0xfd, 0xfb], {}, 3);
  assert.equal(cpu.state.flags, FLAGS_FIXED | FLAG.CF | FLAG.DF | FLAG.IF);
});

test("invalid opcodes throw CpuError with cs/ip/opcode", () => {
  for (const op of [0x60, 0x6f, 0xc0, 0xc1, 0xc8, 0xc9, 0xd6, 0xf1]) {
    const cpu = make([op, 0x00], {});
    assert.throws(() => cpu.step(), (e: unknown) => e instanceof CpuError && e.opcode === op && e.cs === CODE_SEG && e.ip === ORG);
  }
  assert.throws(() => run([0xfe, 0xf0]), CpuError); // FE /6
  assert.throws(() => run([0xff, 0xf8]), CpuError); // FF /7
  assert.throws(() => run([0xf6, 0xc8, 0x00]), CpuError); // F6 /1
  assert.throws(() => run([0x8d, 0xc0]), CpuError); // lea ax, ax
});

test("memory helpers wrap at 1 MiB and within the segment", () => {
  const cpu = new Cpu();
  cpu.writeWord(0xfffff, 0x1234);
  assert.equal(cpu.readByte(0xfffff), 0x34);
  assert.equal(cpu.readByte(0), 0x12);
  assert.equal(cpu.readWord(0xfffff), 0x1234);
  cpu.wr16(0x1000, 0xffff, 0xabcd);
  assert.equal(cpu.rd8(0x1000, 0xffff), 0xcd);
  assert.equal(cpu.rd8(0x1000, 0x0000), 0xab);
  assert.equal(cpu.linear(0xffff, 0x0010), 0x00000);
});

test("step result reports ip, cs, len and text", () => {
  const cpu = make([0xb8, 0x34, 0x12], {});
  const r = cpu.step();
  assert.deepEqual(r, { ip: ORG, cs: CODE_SEG, len: 3, text: "mov ax, 1234" });
});

test("disassembler text for a set of encodings", () => {
  const cases: [number[], string, number][] = [
    [[0x8b, 0x40, 0x02], "mov ax, [bx+si+2]", 3],
    [[0x8b, 0x46, 0xfe], "mov ax, [bp-2]", 3],
    [[0x8b, 0x46, 0x00], "mov ax, [bp]", 3],
    [[0x8b, 0x84, 0x34, 0x12], "mov ax, [si+1234]", 4],
    [[0x8b, 0x0e, 0x00, 0x02], "mov cx, [0200]", 4],
    [[0x26, 0x88, 0x05], "mov es:[di], al", 3],
    [[0x75, 0x03], "jnz 0105", 2],
    [[0xe9, 0x00, 0x10], "jmp 1103", 3],
    [[0xe8, 0xfd, 0xff], "call 0100", 3],
    [[0x9a, 0x00, 0x01, 0x34, 0x12], "call 1234:0100", 5],
    [[0xf3, 0xa4], "rep movsb", 2],
    [[0xf3, 0xa6], "repe cmpsb", 2],
    [[0xf2, 0xae], "repne scasb", 2],
    [[0xb0, 0x0a], "mov al, 0a", 2],
    [[0x83, 0xc3, 0xfe], "add bx, fffe", 3],
    [[0x81, 0x3e, 0x00, 0x02, 0x34, 0x12], "cmp word ptr [0200], 1234", 6],
    [[0xc6, 0x07, 0x41], "mov byte ptr [bx], 41", 3],
    [[0xfe, 0x07], "inc byte ptr [bx]", 2],
    [[0xff, 0x37], "push word ptr [bx]", 2],
    [[0xff, 0x1f], "call dword ptr [bx]", 2],
    [[0xff, 0x27], "jmp word ptr [bx]", 2],
    [[0xff, 0xe0], "jmp ax", 2],
    [[0xd1, 0xe0], "shl ax, 1", 2],
    [[0xd2, 0x2e, 0x00, 0x02], "shr byte ptr [0200], cl", 4],
    [[0xd3, 0xd8], "rcr ax, cl", 2],
    [[0xf7, 0xe3], "mul bx", 2],
    [[0xf6, 0x3e, 0x00, 0x02], "idiv byte ptr [0200]", 4],
    [[0xf6, 0xc0, 0x01], "test al, 01", 3],
    [[0xc2, 0x04, 0x00], "ret 0004", 3],
    [[0xcb], "retf", 1],
    [[0xcd, 0x21], "int 21", 2],
    [[0xcc], "int3", 1],
    [[0xd4, 0x0a], "aam", 2],
    [[0xd4, 0x10], "aam 10", 2],
    [[0x90], "nop", 1],
    [[0x93], "xchg ax, bx", 1],
    [[0x8d, 0x47, 0x02], "lea ax, [bx+2]", 3],
    [[0xc4, 0x3e, 0x00, 0x02], "les di, [0200]", 4],
    [[0x8e, 0xd8], "mov ds, ax", 2],
    [[0x8c, 0xc1], "mov cx, es", 2],
    [[0xa1, 0x00, 0x02], "mov ax, [0200]", 3],
    [[0xa2, 0x00, 0x02], "mov [0200], al", 3],
    [[0xe4, 0x60], "in al, 60", 2],
    [[0xee], "out dx, al", 1],
    [[0xe2, 0xfe], "loop 0100", 2],
    [[0xe3, 0x05], "jcxz 0107", 2],
    [[0x1e], "push ds", 1],
    [[0x0f], "pop cs", 1],
    [[0x60], "db 60", 1],
    [[0xf0, 0x87, 0x07], "lock xchg [bx], ax", 3],
    [[0x26, 0x90], "es: nop", 2],
    [[0x2e, 0xf3, 0xa5], "cs: rep movsw", 3],
    [[0xd7], "xlat", 1],
    [[0xd9, 0x06, 0x00, 0x02], "esc 08, [0200]", 4],
    [[0x87, 0xd8], "xchg ax, bx", 2],
    [[0x00, 0xc1], "add cl, al", 2],
    [[0x3b, 0x4f, 0x80], "cmp cx, [bx-80]", 3],
  ];
  for (const [bytes, text, len] of cases) {
    const cpu = make(bytes, {});
    assert.deepEqual(disassemble(cpu.mem, CODE_SEG, ORG), { text, len }, bytes.map((b) => b.toString(16)).join(" "));
  }
});
