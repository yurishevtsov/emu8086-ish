import { useState } from "react";
import type { Cpu } from "emu8086-ish";
import { useT } from "../i18n";
import { ascii, hexByte, hexWord } from "./format";
import type { RegSnap } from "./useEmulator";

interface Props {
  cpu: Cpu | null;
  regs: RegSnap;
  /** Linear addresses written in the last batch; they flash. */
  written: ReadonlySet<number>;
  version: number;
}

const ROWS = 8;
const COLS = 16;

const SEG_REGS = ["cs", "ds", "es", "ss"] as const;
const OFF_REGS = ["ip", "sp", "bp", "bx", "si", "di", "dx"] as const;

const PRESETS = ["CS:IP", "DS:0000", "DS:SI", "DS:DI", "DS:DX", "SS:SP"] as const;

/** "DS:0000", "CS:IP", "1000:0100" -> { seg, off }; register names follow the live CPU. */
function parseAddr(text: string, regs: RegSnap): { seg: number; off: number } | null {
  const parts = text.trim().split(":");
  if (parts.length !== 2) return null;
  const [s, o] = parts.map((p) => p.trim().toLowerCase().replace(/h$/, ""));
  let seg: number;
  let off: number;
  if ((SEG_REGS as readonly string[]).includes(s)) seg = regs[s as (typeof SEG_REGS)[number]];
  else if (/^[0-9a-f]{1,4}$/.test(s)) seg = parseInt(s, 16);
  else return null;
  if ((OFF_REGS as readonly string[]).includes(o)) off = regs[o as (typeof OFF_REGS)[number]];
  else if (/^[0-9a-f]{1,4}$/.test(o)) off = parseInt(o, 16);
  else return null;
  return { seg: seg & 0xffff, off: off & 0xffff };
}

export function MemoryView({ cpu, regs, written, version }: Props) {
  const t = useT();
  const [text, setText] = useState("DS:0000");
  const addr = parseAddr(text, regs);
  const start = addr ? addr.off & 0xfff0 : 0;

  return (
    <div className="em-panel em-memory">
      <div className="em-panel-head">
        <h2>{t("Memoria", "Memory")}</h2>
        <div className="em-mem-ctl">
          <input
            type="text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            spellCheck={false}
            aria-label={t("Dirección segmento:desplazamiento", "Segment:offset address")}
            aria-invalid={addr === null}
          />
          {PRESETS.map((p) => (
            <button key={p} type="button" className="em-mini" onClick={() => setText(p)} aria-pressed={text === p}>
              {p === "CS:IP" ? "IP" : p === "DS:0000" ? "DS" : p}
            </button>
          ))}
        </div>
      </div>
      <pre className="em-dump">
        {addr === null && t("dirección no válida", "invalid address")}
        {addr !== null && !cpu && t("sin programa", "no program")}
        {addr !== null &&
          cpu &&
          Array.from({ length: ROWS }, (_, r) => {
            const rowOff = (start + r * COLS) & 0xffff;
            const bytes: number[] = [];
            const lin: number[] = [];
            for (let c = 0; c < COLS; c++) {
              const l = cpu.linear(addr.seg, (rowOff + c) & 0xffff);
              lin.push(l);
              bytes.push(cpu.readByte(l));
            }
            return (
              <div key={r}>
                <span className="em-muted">{`${hexWord(addr.seg)}:${hexWord(rowOff)}`}</span>
                {"  "}
                {bytes.map((b, c) => {
                  const off = (rowOff + c) & 0xffff;
                  const isCur = off === addr.off;
                  const hot = written.has(lin[c]);
                  return (
                    <span key={hot ? `${c}-${version}` : c} className={`${isCur ? "em-byte-cur" : ""}${hot ? " em-byte-hot" : ""}`}>
                      {hexByte(b)}
                      {c === 7 ? "  " : " "}
                    </span>
                  );
                })}
                {" "}
                <span className="em-ascii">{bytes.map((b) => ascii(b)).join("")}</span>
              </div>
            );
          })}
      </pre>
    </div>
  );
}
