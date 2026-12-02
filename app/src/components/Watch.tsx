import { useMemo } from "react";
import type { AsmResult, Cpu } from "emu8086-ish";
import { useT } from "../i18n";
import { ascii, hex, hexByte, hexWord } from "./format";
import { BASE_SEG } from "./useEmulator";

interface Props {
  cpu: Cpu | null;
  asm: AsmResult | null;
  srcLines: string[];
  /** Linear addresses written in the last batch (from the hook's view). */
  written: ReadonlySet<number>;
  version: number;
}

type Size = "db" | "dw" | "dd";

interface WatchItem {
  name: string;
  /** Offset the label resolves to (what `offset name` yields). */
  offset: number;
  /** Where the declaring line sits in memory. */
  linear: number;
  size: Size;
  /** Bytes the declaring line emitted. */
  length: number;
}

const DIRECTIVE = /\b(db|dw|dd)\b/i;
/** Shown bytes for a `db` variable (the rest is summarised). */
const MAX_DB = 16;

/**
 * Labels that name a data line. The declaring line is the data-directive line
 * whose address equals the label offset (COM: image offset + origin) or, for a
 * `.model small` data segment (offsets relative to @data), the directive line
 * that starts with the label.
 */
function collect(asm: AsmResult, srcLines: string[]): WatchItem[] {
  const base = (BASE_SEG << 4) + asm.origin;
  const originAdj = asm.model === "com" ? asm.origin : 0;
  const out: WatchItem[] = [];
  const seen = new Set<string>();
  for (const [name, offset] of Object.entries(asm.labels)) {
    for (const l of asm.lines) {
      if (!l.bytes.length) continue;
      const text = srcLines[l.line - 1] ?? "";
      const m = DIRECTIVE.exec(text);
      if (!m) continue;
      const byAddr = l.addr + originAdj === offset;
      const byName = new RegExp(`^\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:?\\s+(db|dw|dd)\\b`, "i").test(text);
      if (!byAddr && !byName) continue;
      const key = `${name}@${l.addr}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ name, offset, linear: (base + l.addr) & 0xfffff, size: m[1].toLowerCase() as Size, length: l.bytes.length });
      break;
    }
  }
  out.sort((a, b) => a.linear - b.linear);
  return out;
}

function readValue(cpu: Cpu, it: WatchItem): { key: string; cells: string[] } {
  if (it.size === "db") {
    const n = Math.min(it.length, MAX_DB);
    const bytes: number[] = [];
    for (let i = 0; i < n; i++) bytes.push(cpu.readByte((it.linear + i) & 0xfffff));
    const hexs = bytes.map((b) => hexByte(b)).join(" ");
    const str = bytes.map((b) => ascii(b)).join("");
    return { key: hexs, cells: [hexs + (it.length > n ? " …" : ""), `"${str}"`] };
  }
  if (it.size === "dw") {
    const w = cpu.readWord(it.linear);
    const signed = w & 0x8000 ? w - 0x10000 : w;
    return { key: hexWord(w), cells: [hexWord(w), `${w} / ${signed}`] };
  }
  const lo = cpu.readWord(it.linear);
  const hi = cpu.readWord((it.linear + 2) & 0xfffff);
  const v = (hi << 16) | lo;
  return { key: hex(v >>> 0, 8), cells: [hex(v >>> 0, 8), String(v >>> 0)] };
}

function segOff(it: WatchItem): string {
  const segLin = it.linear - it.offset;
  if (segLin >= 0 && (segLin & 0xf) === 0) return `${hexWord(segLin >> 4)}:${hexWord(it.offset)}`;
  return hex(it.linear, 5);
}

export function Watch({ cpu, asm, srcLines, written, version }: Props) {
  const t = useT();
  const items = useMemo(() => (asm ? collect(asm, srcLines) : []), [asm, srcLines]);

  const rows = items.map((it) => {
    const val = cpu ? readValue(cpu, it) : { key: "", cells: ["—", ""] };
    let hot = false;
    if (cpu && written.size) {
      const n = Math.min(it.length, 64);
      for (let i = 0; i < n && !hot; i++) hot = written.has((it.linear + i) & 0xfffff);
    }
    return { it, val, hot };
  });

  return (
    <div className="em-panel em-watch">
      <div className="em-panel-head">
        <h2>{t("Variables", "Watch")}</h2>
        <span className="em-muted">{t("etiquetas de db / dw / dd", "db / dw / dd labels")}</span>
      </div>
      {items.length === 0 && <p className="em-muted">{asm ? t("sin variables", "no variables") : t("Ensambla el programa para ver sus variables.", "Assemble the program to see its variables.")}</p>}
      {items.length > 0 && (
        <table className="em-table em-watch-table">
          <tbody>
            {rows.map(({ it, val, hot }) => (
              <tr key={hot ? `${it.name}-${version}` : it.name} className={hot ? "em-row-hot" : ""}>
                <td className="em-watch-name">{it.name}</td>
                <td className="em-muted">{segOff(it)}</td>
                <td className="em-muted">
                  {it.size} ×{it.size === "db" ? it.length : it.size === "dw" ? it.length >> 1 : it.length >> 2}
                </td>
                <td className="em-watch-val">{val.cells[0]}</td>
                <td className="em-ascii">{val.cells[1]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
