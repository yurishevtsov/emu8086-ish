/*
 * DOS/BIOS console services for the 8086 emulator: INT 21h, 20h, 10h, 16h, 1Ah.
 *
 * Handlers run after the INT instruction has advanced IP by 2 and nothing has
 * been pushed (see Cpu.step). When a handler needs a key and io.readKey()
 * returns null it sets cpu.pendingInput and rewinds IP by 2 so the UI simply
 * re-executes the INT once a key arrives; no stack state is touched.
 */

import { FLAG, type Cpu, type IntHandler } from "./cpu";

export interface Io {
  /** Teletype at the cursor; handles \r \n \b \t \a. */
  putChar(code: number): void;
  /** ASCII code (or 0 followed by a scan code for special keys); null = nothing queued. */
  readKey(): number | null;
  screen: {
    cols: 80;
    rows: 25;
    chars: Uint8Array;
    attrs: Uint8Array;
    cursor: { row: number; col: number };
  };
  clear(): void;
  setCursor(row: number, col: number): void;
}

const CF = FLAG.CF;
const ZF = FLAG.ZF;

/** BIOS scan codes for the keys a console program is likely to inspect through INT 16h AH. */
const SCAN: Record<number, number> = {
  0x0d: 0x1c, 0x1b: 0x01, 0x20: 0x39, 0x08: 0x0e, 0x09: 0x0f,
  0x31: 0x02, 0x32: 0x03, 0x33: 0x04, 0x34: 0x05, 0x35: 0x06,
  0x36: 0x07, 0x37: 0x08, 0x38: 0x09, 0x39: 0x0a, 0x30: 0x0b,
};
{
  const row = "qwertyuiop";
  const row2 = "asdfghjkl";
  const row3 = "zxcvbnm";
  for (let i = 0; i < row.length; i++) SCAN[row.charCodeAt(i)] = 0x10 + i;
  for (let i = 0; i < row2.length; i++) SCAN[row2.charCodeAt(i)] = 0x1e + i;
  for (let i = 0; i < row3.length; i++) SCAN[row3.charCodeAt(i)] = 0x2c + i;
}

function scanCode(ascii: number): number {
  const lower = ascii >= 0x41 && ascii <= 0x5a ? ascii + 0x20 : ascii;
  return SCAN[lower] ?? 0;
}

export function installDos(cpu: Cpu, io: Io): void {
  // One-key lookahead so that "is a key waiting?" services can answer
  // without consuming the key the next read service will return.
  let peeked: number | null = null;
  const take = (): number | null => {
    if (peeked !== null) {
      const k = peeked;
      peeked = null;
      return k;
    }
    return io.readKey();
  };
  const peek = (): number | null => {
    if (peeked === null) peeked = io.readKey();
    return peeked;
  };
  const flush = (): void => {
    peeked = null;
    while (io.readKey() !== null) {
      /* drain */
    }
  };
  // Partial lines of INT 21h AH=0Ah, keyed by the buffer's linear address, so a
  // line interrupted by an empty key queue continues where it stopped.
  const partialLines = new Map<number, number[]>();

  const waitKey = (): void => {
    cpu.pendingInput = true;
    cpu.state.ip = (cpu.state.ip - 2) & 0xffff;
  };
  const setAl = (v: number): void => {
    cpu.state.ax = (cpu.state.ax & 0xff00) | (v & 0xff);
  };
  const fail = (code: number): void => {
    cpu.state.flags |= CF;
    cpu.state.ax = code;
  };
  const exit = (code: number): void => {
    cpu.state.halted = true;
    cpu.exitCode = code & 0xff;
  };

  /** Reads a line into the DOS buffer at DS:DX. Returns false when it must wait for a key. */
  const bufferedInput = (): boolean => {
    const s = cpu.state;
    const buf = cpu.linear(s.ds, s.dx);
    const max = cpu.readByte(buf); // buffer size including the terminating CR
    let line = partialLines.get(buf);
    if (line === undefined) {
      line = [];
      partialLines.set(buf, line);
    }
    for (;;) {
      const k = take();
      if (k === null) return false;
      if (k === 0) {
        // Special key: the scan code follows; DOS ignores it in line input.
        if (take() === null) peeked = 0; // keep the pair intact for the retry
        continue;
      }
      if (k === 0x0d || k === 0x0a) {
        // 0Ah accepted as Enter too, in case the UI maps the Enter key to "\n".
        cpu.writeByte(buf + 1, line.length);
        for (let i = 0; i < line.length; i++) cpu.writeByte(buf + 2 + i, line[i]);
        cpu.writeByte(buf + 2 + line.length, 0x0d);
        io.putChar(0x0d);
        partialLines.delete(buf);
        return true;
      }
      if (k === 0x08) {
        if (line.length > 0) {
          line.pop();
          io.putChar(0x08);
          io.putChar(0x20);
          io.putChar(0x08);
        }
        continue;
      }
      if (line.length < max - 1) {
        line.push(k & 0xff);
        io.putChar(k & 0xff);
      } else {
        io.putChar(0x07); // buffer full: DOS beeps and drops the key
      }
    }
  };

  const int21: IntHandler = (c) => {
    const s = c.state;
    const ah = s.ax >> 8;
    const al = s.ax & 0xff;
    s.flags &= ~CF;
    switch (ah) {
      case 0x01: {
        // Read character with echo.
        const k = take();
        if (k === null) {
          waitKey();
          return true;
        }
        setAl(k);
        io.putChar(k & 0xff);
        return true;
      }
      case 0x02: {
        // Write character in DL; DOS returns it in AL.
        const ch = s.dx & 0xff;
        io.putChar(ch);
        setAl(ch);
        return true;
      }
      case 0x06: {
        // Direct console I/O: DL=FFh reads without waiting (ZF=1 when none), else writes DL.
        if ((s.dx & 0xff) === 0xff) {
          const k = take();
          if (k === null) {
            s.flags |= ZF;
            setAl(0);
          } else {
            s.flags &= ~ZF;
            setAl(k);
          }
        } else {
          io.putChar(s.dx & 0xff);
          setAl(s.dx & 0xff);
        }
        return true;
      }
      case 0x07:
      case 0x08: {
        // Read character without echo.
        const k = take();
        if (k === null) {
          waitKey();
          return true;
        }
        setAl(k);
        return true;
      }
      case 0x09: {
        // Write the '$'-terminated string at DS:DX.
        let off = s.dx;
        for (let i = 0; i < 0x10000; i++) {
          const ch = c.rd8(s.ds, off);
          if (ch === 0x24) break;
          io.putChar(ch);
          off = (off + 1) & 0xffff;
        }
        setAl(0x24);
        return true;
      }
      case 0x0a:
        if (!bufferedInput()) waitKey();
        return true;
      case 0x0b:
        setAl(peek() === null ? 0 : 0xff);
        return true;
      case 0x0c: {
        // Flush the keyboard buffer, then run the input function in AL.
        flush();
        if (al === 0x01 || al === 0x06 || al === 0x07 || al === 0x08 || al === 0x0a) {
          s.ax = (al << 8) | (s.ax & 0xff);
          return int21(c, 0x21);
        }
        setAl(0);
        return true;
      }
      case 0x2a: {
        const d = new Date();
        s.cx = d.getFullYear();
        s.dx = ((d.getMonth() + 1) << 8) | d.getDate();
        setAl(d.getDay());
        return true;
      }
      case 0x2c: {
        const d = new Date();
        s.cx = (d.getHours() << 8) | d.getMinutes();
        s.dx = (d.getSeconds() << 8) | Math.floor(d.getMilliseconds() / 10);
        return true;
      }
      case 0x30:
        // DOS version 5.0; BX:CX = OEM serial number (0).
        s.ax = 0x0005;
        s.bx = 0;
        s.cx = 0;
        return true;
      case 0x4c:
        exit(al);
        return true;
      default:
        // Unknown function (file services 3Ch-42h included): CF=1, AX=1 "invalid function".
        fail(1);
        return true;
    }
  };

  const int20: IntHandler = () => {
    exit(0);
    return true;
  };

  const int10: IntHandler = (c) => {
    const s = c.state;
    const scr = io.screen;
    const ah = s.ax >> 8;
    const al = s.ax & 0xff;
    switch (ah) {
      case 0x00:
        io.clear(); // set video mode: text only, so just clear
        return true;
      case 0x02:
        io.setCursor(s.dx >> 8, s.dx & 0xff);
        return true;
      case 0x03:
        s.dx = (scr.cursor.row << 8) | scr.cursor.col;
        s.cx = 0x0607; // cursor shape: default underline
        return true;
      case 0x06:
      case 0x07: {
        // Scroll window up (06) / down (07) by AL lines; AL=0 clears the window.
        const top = Math.min(s.cx >> 8, scr.rows - 1);
        const left = Math.min(s.cx & 0xff, scr.cols - 1);
        const bottom = Math.min(s.dx >> 8, scr.rows - 1);
        const right = Math.min(s.dx & 0xff, scr.cols - 1);
        const attr = s.bx >> 8;
        const height = bottom - top + 1;
        const lines = al === 0 || al >= height ? height : al;
        const fillRow = (r: number): void => {
          for (let col = left; col <= right; col++) {
            scr.chars[r * scr.cols + col] = 0x20;
            scr.attrs[r * scr.cols + col] = attr;
          }
        };
        const copyRow = (dst: number, src: number): void => {
          for (let col = left; col <= right; col++) {
            scr.chars[dst * scr.cols + col] = scr.chars[src * scr.cols + col];
            scr.attrs[dst * scr.cols + col] = scr.attrs[src * scr.cols + col];
          }
        };
        if (ah === 0x06) {
          for (let r = top; r <= bottom; r++) {
            if (r + lines <= bottom) copyRow(r, r + lines);
            else fillRow(r);
          }
        } else {
          for (let r = bottom; r >= top; r--) {
            if (r - lines >= top) copyRow(r, r - lines);
            else fillRow(r);
          }
        }
        return true;
      }
      case 0x08: {
        const pos = scr.cursor.row * scr.cols + scr.cursor.col;
        s.ax = (scr.attrs[pos] << 8) | scr.chars[pos];
        return true;
      }
      case 0x09:
      case 0x0a: {
        // Write AL CX times at the cursor without moving it (09 also writes the attribute in BL).
        let pos = scr.cursor.row * scr.cols + scr.cursor.col;
        const end = scr.rows * scr.cols;
        for (let i = 0; i < s.cx && pos < end; i++, pos++) {
          scr.chars[pos] = al;
          if (ah === 0x09) scr.attrs[pos] = s.bx & 0xff;
        }
        return true;
      }
      case 0x0e:
        io.putChar(al);
        return true;
      case 0x13: {
        // Write string at ES:BP, CX chars, at DH:DL. AL bit 0: leave the cursor
        // after the string; bit 1: the string interleaves attribute bytes.
        const saved = { row: scr.cursor.row, col: scr.cursor.col };
        io.setCursor(s.dx >> 8, s.dx & 0xff);
        const withAttr = (al & 2) !== 0;
        let off = s.bp;
        for (let i = 0; i < s.cx; i++) {
          const ch = c.rd8(s.es, off);
          off = (off + 1) & 0xffff;
          const attr = withAttr ? c.rd8(s.es, off) : s.bx & 0xff;
          if (withAttr) off = (off + 1) & 0xffff;
          scr.attrs[scr.cursor.row * scr.cols + scr.cursor.col] = attr;
          io.putChar(ch);
        }
        if ((al & 1) === 0) io.setCursor(saved.row, saved.col);
        return true;
      }
      default:
        return true; // other video services: accepted and ignored
    }
  };

  const int16: IntHandler = (c) => {
    const s = c.state;
    const ah = s.ax >> 8;
    switch (ah) {
      case 0x00:
      case 0x10: {
        const k = take();
        if (k === null) {
          waitKey();
          return true;
        }
        if (k === 0) {
          // Special key: AL=0, AH=scan code (which is the next queued byte).
          const scan = take();
          if (scan === null) {
            peeked = 0;
            waitKey();
            return true;
          }
          s.ax = (scan & 0xff) << 8;
        } else {
          s.ax = (scanCode(k) << 8) | (k & 0xff);
        }
        return true;
      }
      case 0x01:
      case 0x11: {
        const k = peek();
        if (k === null) {
          s.flags |= ZF;
        } else {
          s.flags &= ~ZF;
          s.ax = k === 0 ? 0 : (scanCode(k) << 8) | (k & 0xff);
        }
        return true;
      }
      default:
        return true;
    }
  };

  const int1a: IntHandler = (c) => {
    const s = c.state;
    if (s.ax >> 8 === 0x00) {
      // Ticks since midnight at 18.2065 Hz in CX:DX, AL=0 (midnight not passed).
      const d = new Date();
      const secs = d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + d.getMilliseconds() / 1000;
      const ticks = Math.floor(secs * 18.2065);
      s.cx = (ticks >>> 16) & 0xffff;
      s.dx = ticks & 0xffff;
      s.ax &= 0xff00;
    }
    return true;
  };

  cpu.intHandlers.set(0x21, int21);
  cpu.intHandlers.set(0x20, int20);
  cpu.intHandlers.set(0x10, int10);
  cpu.intHandlers.set(0x16, int16);
  cpu.intHandlers.set(0x1a, int1a);
}
