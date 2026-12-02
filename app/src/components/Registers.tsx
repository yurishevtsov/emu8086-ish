import { useT } from "../i18n";
import { hexByte, hexWord } from "./format";
import type { RegName, RegSnap } from "./useEmulator";

export type RegMode = "hex" | "dec" | "bin";
export const REG_MODES: RegMode[] = ["hex", "dec", "bin"];

interface Props {
  regs: RegSnap;
  changed: ReadonlySet<string>;
  version: number;
  mode: RegMode;
  onMode: (m: RegMode) => void;
}

const GENERAL: RegName[] = ["ax", "bx", "cx", "dx"];
const POINTER: RegName[] = ["si", "di", "bp", "sp", "ip"];
const SEGMENT: RegName[] = ["cs", "ds", "es", "ss"];

/** 16 bits in nibbles: "0000 0001 0010 0011". */
function bin16(v: number): string {
  const s = (v & 0xffff).toString(2).padStart(16, "0");
  return `${s.slice(0, 4)} ${s.slice(4, 8)} ${s.slice(8, 12)} ${s.slice(12)}`;
}

function signed16(v: number): number {
  return v & 0x8000 ? v - 0x10000 : v;
}

export function Registers({ regs, changed, version, mode, onMode }: Props) {
  const t = useT();
  const fmt = (v: number) => (mode === "dec" ? String(v) : mode === "bin" ? bin16(v) : hexWord(v));
  const cell = (name: RegName, general = false) => {
    const v = regs[name];
    const hot = changed.has(name);
    return (
      <div key={hot ? `${name}-${version}` : name} className={`em-reg${hot ? " em-flash" : ""}${mode === "bin" ? " em-reg-bin" : ""}`}>
        <span className="em-reg-name">{name.toUpperCase()}</span>
        <span className="em-reg-val">{fmt(v)}</span>
        {general && mode === "dec" && (
          <span className="em-reg-bytes" title={t("con signo", "signed")}>
            <span>{signed16(v)}</span>
          </span>
        )}
        {general && mode === "hex" && (
          <span className="em-reg-bytes">
            <span title={`${name[0].toUpperCase()}H`}>{hexByte(v >> 8)}</span>
            <span title={`${name[0].toUpperCase()}L`}>{hexByte(v)}</span>
          </span>
        )}
      </div>
    );
  };
  return (
    <div className="em-panel em-registers">
      <div className="em-panel-head">
        <h2>{t("Registros", "Registers")}</h2>
        <div className="em-seg" role="group" aria-label={t("Formato de los registros", "Register format")}>
          {REG_MODES.map((m) => (
            <button key={m} type="button" className="em-mini" onClick={() => onMode(m)} aria-pressed={mode === m}>
              {m}
            </button>
          ))}
        </div>
      </div>
      <div className="em-reg-grid">{GENERAL.map((r) => cell(r, true))}</div>
      <div className="em-reg-grid em-reg-grid-5">{POINTER.map((r) => cell(r))}</div>
      <div className="em-reg-grid">{SEGMENT.map((r) => cell(r))}</div>
    </div>
  );
}
