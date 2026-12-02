// DOS/BIOS service tests with a scripted Io. Run: npx tsx --test src/lib/emu8086/dos.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Cpu, FLAG, type CpuState } from "./cpu";
import { installDos, type Io } from "./dos";

const SEG = 0x1000;
const ORG = 0x100;

class FakeIo implements Io {
  out: number[] = [];
  keys: number[] = [];
  screen = {
    cols: 80 as const,
    rows: 25 as const,
    chars: new Uint8Array(80 * 25).fill(0x20),
    attrs: new Uint8Array(80 * 25).fill(0x07),
    cursor: { row: 0, col: 0 },
  };
  cleared = 0;
  putChar(code: number): void {
    this.out.push(code);
    const c = this.screen.cursor;
    if (code === 0x0d) c.col = 0;
    else if (code === 0x0a) c.row++;
    else if (code === 0x08) c.col = Math.max(0, c.col - 1);
    else {
      this.screen.chars[c.row * 80 + c.col] = code;
      c.col++;
    }
  }
  readKey(): number | null {
    return this.keys.length ? (this.keys.shift() as number) : null;
  }
  clear(): void {
    this.cleared++;
    this.screen.chars.fill(0x20);
  }
  setCursor(row: number, col: number): void {
    this.screen.cursor = { row, col };
  }
  get text(): string {
    return String.fromCharCode(...this.out);
  }
}

function setup(bytes: number[], init: Partial<CpuState> = {}): { cpu: Cpu; io: FakeIo } {
  const cpu = new Cpu();
  cpu.reset();
  Object.assign(cpu.state, { cs: SEG, ds: SEG, es: SEG, ss: SEG, sp: 0xfffe, ip: ORG }, init);
  cpu.mem.set(bytes, cpu.linear(SEG, ORG));
  const io = new FakeIo();
  installDos(cpu, io);
  return { cpu, io };
}

const INT21 = [0xcd, 0x21];
const str = (s: string): number[] => Array.from(s, (c) => c.charCodeAt(0));

test("AH=02h writes DL; AH=09h writes a $-terminated string", () => {
  const { cpu, io } = setup(INT21, { ax: 0x0200, dx: 0x41 });
  cpu.step();
  assert.equal(io.text, "A");
  assert.equal(cpu.state.ax & 0xff, 0x41);
  assert.equal(cpu.state.ip, ORG + 2);
  const p = setup(INT21, { ax: 0x0900, dx: 0x200 });
  p.cpu.mem.set(str("Hola$no"), p.cpu.linear(SEG, 0x200));
  p.cpu.step();
  assert.equal(p.io.text, "Hola");
});

test("AH=01h echoes the key; with no key it sets pendingInput and rewinds IP", () => {
  const { cpu, io } = setup(INT21, { ax: 0x0100 });
  cpu.step();
  assert.equal(cpu.pendingInput, true);
  assert.equal(cpu.state.ip, ORG, "IP back on the INT");
  assert.equal(cpu.state.sp, 0xfffe, "stack untouched");
  io.keys.push(0x61);
  cpu.pendingInput = false;
  cpu.step();
  assert.equal(cpu.state.ax & 0xff, 0x61);
  assert.equal(io.text, "a");
  assert.equal(cpu.state.ip, ORG + 2);
});

test("AH=07h/08h read without echo; AH=06h direct I/O; AH=0Bh status", () => {
  const { cpu, io } = setup(INT21, { ax: 0x0800 });
  io.keys.push(0x7a);
  cpu.step();
  assert.equal(cpu.state.ax & 0xff, 0x7a);
  assert.equal(io.out.length, 0);
  const d = setup(INT21, { ax: 0x0600, dx: 0x00ff });
  d.cpu.step();
  assert.ok(d.cpu.state.flags & FLAG.ZF, "no key: ZF=1");
  assert.equal(d.cpu.pendingInput, false);
  d.io.keys.push(0x31);
  d.cpu.state.ip = ORG;
  d.cpu.step();
  assert.equal(d.cpu.state.flags & FLAG.ZF, 0);
  assert.equal(d.cpu.state.ax & 0xff, 0x31);
  d.cpu.state.ip = ORG;
  d.cpu.state.dx = 0x42;
  d.cpu.step();
  assert.equal(d.io.text, "B");
  const st = setup(INT21, { ax: 0x0b00 });
  st.cpu.step();
  assert.equal(st.cpu.state.ax & 0xff, 0);
  st.io.keys.push(0x20);
  st.cpu.state.ip = ORG;
  st.cpu.state.ax = 0x0b00;
  st.cpu.step();
  assert.equal(st.cpu.state.ax & 0xff, 0xff);
  st.cpu.state.ip = ORG;
  st.cpu.state.ax = 0x0100; // the peeked key is still delivered to the next read
  st.cpu.step();
  assert.equal(st.cpu.state.ax & 0xff, 0x20);
});

test("AH=0Ah buffered input: echo, backspace, max length, count and CR", () => {
  const { cpu, io } = setup(INT21, { ax: 0x0a00, dx: 0x200 });
  cpu.writeByte(cpu.linear(SEG, 0x200), 5); // room for 4 chars + CR
  io.keys.push(...str("abx"), 0x08, ...str("cde"), 0x0d);
  cpu.step();
  assert.equal(cpu.state.ip, ORG + 2);
  assert.equal(cpu.pendingInput, false);
  const buf = cpu.linear(SEG, 0x200);
  assert.equal(cpu.mem[buf + 1], 4, "count excludes the CR");
  assert.deepEqual(Array.from(cpu.mem.subarray(buf + 2, buf + 7)), [...str("abcd"), 0x0d]);
  assert.equal(io.text, "abx\b \bcd\x07\r", "echo, backspace erase, beep on the fifth char, CR");
});

test("AH=0Ah keeps the partial line across an empty queue", () => {
  const { cpu, io } = setup(INT21, { ax: 0x0a00, dx: 0x200 });
  cpu.writeByte(cpu.linear(SEG, 0x200), 10);
  io.keys.push(...str("ab"));
  cpu.step();
  assert.equal(cpu.pendingInput, true);
  assert.equal(cpu.state.ip, ORG);
  assert.equal(io.text, "ab");
  io.keys.push(...str("c"), 0x0d);
  cpu.pendingInput = false;
  cpu.step();
  assert.equal(cpu.state.ip, ORG + 2);
  const buf = cpu.linear(SEG, 0x200);
  assert.equal(cpu.mem[buf + 1], 3);
  assert.deepEqual(Array.from(cpu.mem.subarray(buf + 2, buf + 6)), [...str("abc"), 0x0d]);
  assert.equal(io.text, "abc\r", "no double echo on re-execution");
});

test("AH=4Ch and INT 20h halt with the exit code; AH=0Ch flushes; AH=30h; unknown AH", () => {
  const { cpu } = setup(INT21, { ax: 0x4c07 });
  cpu.step();
  assert.equal(cpu.state.halted, true);
  assert.equal(cpu.exitCode, 7);
  const e = setup([0xcd, 0x20]);
  e.cpu.step();
  assert.equal(e.cpu.state.halted, true);
  assert.equal(e.cpu.exitCode, 0);
  const f = setup(INT21, { ax: 0x0c01 });
  f.io.keys.push(0x31, 0x32);
  f.cpu.step();
  assert.equal(f.cpu.pendingInput, true, "queue flushed, then AH=01 waits");
  f.io.keys.push(0x33);
  f.cpu.pendingInput = false;
  f.cpu.step();
  assert.equal(f.cpu.state.ax & 0xff, 0x33);
  const v = setup(INT21, { ax: 0x3000 });
  v.cpu.step();
  assert.equal(v.cpu.state.ax, 0x0005);
  const u = setup(INT21, { ax: 0x3d00 });
  u.cpu.step();
  assert.ok(u.cpu.state.flags & FLAG.CF);
  assert.equal(u.cpu.state.ax, 1);
});

test("AH=2Ah/2Ch return a plausible date and time", () => {
  const { cpu } = setup(INT21, { ax: 0x2a00 });
  cpu.step();
  assert.ok(cpu.state.cx >= 2024);
  assert.ok((cpu.state.dx >> 8) >= 1 && (cpu.state.dx >> 8) <= 12);
  const t = setup(INT21, { ax: 0x2c00 });
  t.cpu.step();
  assert.ok(t.cpu.state.cx >> 8 < 24);
  assert.ok((t.cpu.state.cx & 0xff) < 60);
});

test("INT 10h: teletype, cursor, clear, scroll, read/write at cursor, write string", () => {
  const INT10 = [0xcd, 0x10];
  const { cpu, io } = setup(INT10, { ax: 0x0e48 });
  cpu.step();
  assert.equal(io.text, "H");
  const c = setup(INT10, { ax: 0x0200, dx: 0x0a05 });
  c.cpu.step();
  assert.deepEqual(c.io.screen.cursor, { row: 10, col: 5 });
  c.cpu.state.ip = ORG;
  c.cpu.state.ax = 0x0300;
  c.cpu.step();
  assert.equal(c.cpu.state.dx, 0x0a05);
  const cl = setup(INT10, { ax: 0x0003 });
  cl.cpu.step();
  assert.equal(cl.io.cleared, 1);
  const sc = setup(INT10, { ax: 0x0601, bx: 0x0700, cx: 0x0000, dx: 0x184f });
  sc.io.screen.chars[0] = 0x41;
  sc.io.screen.chars[80] = 0x42;
  sc.cpu.step();
  assert.equal(sc.io.screen.chars[0], 0x42, "row 1 scrolled into row 0");
  assert.equal(sc.io.screen.chars[24 * 80], 0x20);
  sc.cpu.state.ip = ORG;
  sc.cpu.state.ax = 0x0600;
  sc.cpu.step();
  assert.equal(sc.io.screen.chars[0], 0x20, "AL=0 clears the window");
  const w = setup(INT10, { ax: 0x092a, bx: 0x001f, cx: 3 });
  w.io.setCursor(2, 2);
  w.cpu.step();
  assert.deepEqual(Array.from(w.io.screen.chars.subarray(2 * 80 + 2, 2 * 80 + 5)), [0x2a, 0x2a, 0x2a]);
  assert.equal(w.io.screen.attrs[2 * 80 + 2], 0x1f);
  assert.deepEqual(w.io.screen.cursor, { row: 2, col: 2 }, "cursor does not move");
  w.cpu.state.ip = ORG;
  w.cpu.state.ax = 0x0800;
  w.cpu.step();
  assert.equal(w.cpu.state.ax, 0x1f2a);
  const s = setup(INT10, { ax: 0x1301, bx: 0x0007, cx: 2, dx: 0x0304, bp: 0x200 });
  s.cpu.mem.set(str("OK"), s.cpu.linear(SEG, 0x200));
  s.cpu.step();
  assert.equal(s.io.text, "OK");
  assert.deepEqual(s.io.screen.cursor, { row: 3, col: 6 });
});

test("INT 16h: read key with scan code, wait when empty, check status", () => {
  const INT16 = [0xcd, 0x16];
  const { cpu, io } = setup(INT16, { ax: 0x0000 });
  cpu.step();
  assert.equal(cpu.pendingInput, true);
  assert.equal(cpu.state.ip, ORG);
  io.keys.push(0x41);
  cpu.pendingInput = false;
  cpu.step();
  assert.equal(cpu.state.ax, 0x1e41, "AH = scan code of A");
  const sp = setup(INT16, { ax: 0x0000 });
  sp.io.keys.push(0, 0x48); // up arrow
  sp.cpu.step();
  assert.equal(sp.cpu.state.ax, 0x4800);
  const st = setup(INT16, { ax: 0x0100 });
  st.cpu.step();
  assert.ok(st.cpu.state.flags & FLAG.ZF);
  st.io.keys.push(0x0d);
  st.cpu.state.ip = ORG;
  st.cpu.step();
  assert.equal(st.cpu.state.flags & FLAG.ZF, 0);
  assert.equal(st.cpu.state.ax, 0x1c0d);
  st.cpu.state.ip = ORG;
  st.cpu.state.ax = 0x0000;
  st.cpu.step();
  assert.equal(st.cpu.state.ax, 0x1c0d, "status did not consume the key");
});

test("INT 1Ah AH=00h returns the tick count in CX:DX", () => {
  const { cpu } = setup([0xcd, 0x1a], { ax: 0x0000 });
  cpu.step();
  const ticks = (cpu.state.cx << 16) | cpu.state.dx;
  assert.ok(ticks >= 0 && ticks < 1573040);
  assert.equal(cpu.state.ax & 0xff, 0);
});

test("handlers are plain intHandlers entries, so a program can still hook the vector table", () => {
  const { cpu } = setup(INT21, { ax: 0x0200, dx: 0x41 });
  assert.equal(cpu.intHandlers.size, 5);
  cpu.intHandlers.delete(0x21);
  cpu.writeWord(0x21 * 4, 0x0000);
  cpu.writeWord(0x21 * 4 + 2, 0x2000);
  cpu.step();
  assert.equal(cpu.state.cs, 0x2000);
});
