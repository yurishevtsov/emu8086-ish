// Tokenizer for the 8086 assembler (MASM/TASM/emu8086 flavour).
// One source line in, a flat token list out. Comments start with ';'.

export type TokKind = "id" | "num" | "str" | "punct";

export interface Token {
  kind: TokKind;
  /** Identifiers lower-cased, punctuation as-is, string contents for "str". */
  text: string;
  /** Original spelling (for messages and label names). */
  raw: string;
  /** Numeric value for "num" tokens. */
  value: number;
  /** 1-based column. */
  col: number;
}

/** Thrown anywhere inside the assembler; caught per line and turned into an AsmError. */
export class AsmFail extends Error {
  col?: number;
  /** Placeholder bytes to emit anyway so the following labels keep their addresses. */
  bytes?: number[];
  constructor(message: string, col?: number, bytes?: number[]) {
    super(message);
    this.col = col;
    this.bytes = bytes;
  }
}

const ID_START = /[A-Za-z_@.$?]/;
const ID_CONT = /[A-Za-z0-9_@$?]/;
const PUNCT = "[](),:+-*/=";

const DIGITS: Record<number, RegExp> = {
  2: /^[01]+$/,
  8: /^[0-7]+$/,
  10: /^[0-9]+$/,
  16: /^[0-9a-f]+$/,
};

/** `10`, `0Ah`, `1010b`, `12d`, `17o`/`17q`. `0xA` is rejected with a hint. */
export function parseNumber(text: string, col: number): number {
  const lower = text.toLowerCase();
  if (/^0x[0-9a-f]+$/.test(lower)) {
    throw new AsmFail(
      `invalid number '${text}'; use the h suffix for hexadecimal (0${text.slice(2)}h)`,
      col,
    );
  }
  let radix = 10;
  let digits = lower;
  const last = lower[lower.length - 1];
  if (last === "h") {
    radix = 16;
    digits = lower.slice(0, -1);
  } else if (last === "b" && /^[01]+b$/.test(lower)) {
    radix = 2;
    digits = lower.slice(0, -1);
  } else if (last === "d" && /^[0-9]+d$/.test(lower)) {
    radix = 10;
    digits = lower.slice(0, -1);
  } else if (last === "o" || last === "q") {
    radix = 8;
    digits = lower.slice(0, -1);
  }
  if (!DIGITS[radix].test(digits)) {
    throw new AsmFail(`invalid number '${text}'`, col);
  }
  return parseInt(digits, radix);
}

export function tokenize(line: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    if (c === ";") break;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const col = i + 1;
    if (c === "'" || c === '"') {
      let j = i + 1;
      let s = "";
      for (;;) {
        if (j >= line.length) throw new AsmFail("unterminated string", col);
        if (line[j] === c) {
          if (line[j + 1] === c) {
            s += c;
            j += 2;
            continue;
          }
          j++;
          break;
        }
        s += line[j++];
      }
      out.push({ kind: "str", text: s, raw: line.slice(i, j), value: 0, col });
      i = j;
      continue;
    }
    if (/[0-9]/.test(c)) {
      let j = i;
      while (j < line.length && /[0-9A-Za-z]/.test(line[j])) j++;
      const text = line.slice(i, j);
      out.push({ kind: "num", text, raw: text, value: parseNumber(text, col), col });
      i = j;
      continue;
    }
    if (ID_START.test(c)) {
      let j = i + 1;
      while (j < line.length && ID_CONT.test(line[j])) j++;
      const text = line.slice(i, j);
      if (text === "$" || text === "?") {
        out.push({ kind: "punct", text, raw: text, value: 0, col });
      } else {
        out.push({ kind: "id", text: text.toLowerCase(), raw: text, value: 0, col });
      }
      i = j;
      continue;
    }
    if (PUNCT.includes(c)) {
      out.push({ kind: "punct", text: c, raw: c, value: 0, col });
      i++;
      continue;
    }
    throw new AsmFail(`unexpected character '${c}'`, col);
  }
  return out;
}

/** Split a token list on top-level commas (not inside parentheses or brackets). */
export function splitCommas(toks: Token[]): Token[][] {
  const out: Token[][] = [];
  let depth = 0;
  let cur: Token[] = [];
  for (const t of toks) {
    if (t.kind === "punct") {
      if (t.text === "(" || t.text === "[") depth++;
      else if (t.text === ")" || t.text === "]") depth--;
      else if (t.text === "," && depth === 0) {
        out.push(cur);
        cur = [];
        continue;
      }
    }
    cur.push(t);
  }
  out.push(cur);
  return out;
}
