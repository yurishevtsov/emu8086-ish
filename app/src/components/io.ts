import type { Io } from "emu8086-ish";

export const COLS = 80;
export const ROWS = 25;

/**
 * Console backing store for the DOS/BIOS services: an 80x25 character grid with
 * teletype semantics and a keyboard queue. The grid lives outside React; the page
 * bumps a version counter after each batch of steps to repaint it.
 */
export class ConsoleIo implements Io {
  screen = {
    cols: 80 as const,
    rows: 25 as const,
    chars: new Uint8Array(COLS * ROWS),
    attrs: new Uint8Array(COLS * ROWS),
    cursor: { row: 0, col: 0 },
  };

  private keys: number[] = [];
  /** Characters written so far; the hook's loop guard watches it change. */
  outputCount = 0;

  constructor() {
    this.clear();
  }

  putChar(code: number): void {
    this.outputCount++;
    const c = code & 0xff;
    const cur = this.screen.cursor;
    switch (c) {
      case 0x0d: // \r
        cur.col = 0;
        return;
      case 0x0a: // \n
        cur.row++;
        break;
      case 0x08: // \b
        if (cur.col > 0) cur.col--;
        else if (cur.row > 0) {
          cur.row--;
          cur.col = COLS - 1;
        }
        return;
      case 0x09: // \t
        cur.col = Math.min(COLS, (Math.floor(cur.col / 8) + 1) * 8);
        if (cur.col >= COLS) {
          cur.col = 0;
          cur.row++;
        }
        break;
      case 0x07: // \a
        return;
      default:
        this.screen.chars[cur.row * COLS + cur.col] = c;
        this.screen.attrs[cur.row * COLS + cur.col] = 0x07;
        cur.col++;
        if (cur.col >= COLS) {
          cur.col = 0;
          cur.row++;
        }
    }
    if (cur.row >= ROWS) {
      this.scrollUp();
      cur.row = ROWS - 1;
    }
  }

  readKey(): number | null {
    return this.keys.length ? (this.keys.shift() as number) : null;
  }

  pushKey(code: number): void {
    this.keys.push(code & 0xff);
  }

  hasKeys(): boolean {
    return this.keys.length > 0;
  }

  clearKeys(): void {
    this.keys = [];
  }

  clear(): void {
    this.screen.chars.fill(0x20);
    this.screen.attrs.fill(0x07);
    this.screen.cursor.row = 0;
    this.screen.cursor.col = 0;
  }

  setCursor(row: number, col: number): void {
    this.screen.cursor.row = Math.max(0, Math.min(ROWS - 1, row | 0));
    this.screen.cursor.col = Math.max(0, Math.min(COLS - 1, col | 0));
  }

  private scrollUp(): void {
    this.screen.chars.copyWithin(0, COLS);
    this.screen.chars.fill(0x20, (ROWS - 1) * COLS);
    this.screen.attrs.copyWithin(0, COLS);
    this.screen.attrs.fill(0x07, (ROWS - 1) * COLS);
  }
}
