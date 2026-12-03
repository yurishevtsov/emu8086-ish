import { useT } from "../i18n";
import { hexByte, hexWord } from "./format";
import type { RegName, RegSnap } from "./useEmulator";
import { useSettings, type RegMode } from "../settings";

export type { RegMode } from "../settings";
export const REG_MODES: RegMode[] = ["hex", "dec", "bin"];

interface Props {
  regs: RegSnap;
  changed: ReadonlySet<string>;
  version: number;
}

const GENERAL: RegName[] = ["ax", "bx", "cx", "dx"];
const POINTER: RegName[] = ["si", "di", "bp", "sp", "ip"];
const SEGMENT: RegName[] = ["cs", "ds", "es", "ss"];
/** Table layout follows the order students see in emu8086 for Windows. */
const TABLE_ROWS: Array<RegName[]> = [GENERAL, ["cs", "ip"], ["ss", "sp", "bp", "si", "di"], ["ds", "es"]];

/** 16 bits in nibbles: "0000 0001 0010 0011". */
function bin16(v: number): string {
  const s = (v & 0xffff).toString(2).padStart(16, "0");
  return `${s.slice(0, 4)} ${s.slice(4, 8)} ${s.slice(8, 12)} ${s.slice(12)}`;
}
function bin8(v: number): string {
  const s = (v & 0xff).toString(2).padStart(8, "0");
  return `${s.slice(0, 4)} ${s.slice(4)}`;
}

function signed16(v: number): number {
  return v & 0x8000 ? v - 0x10000 : v;
}

function fmtWord(v: number, mode: RegMode): string {
  return mode === "dec" ? String(v) : mode === "bin" ? bin16(v) : hexWord(v);
}
function fmtByte(v: number, mode: RegMode): string {
  return mode === "dec" ? String(v & 0xff) : mode === "bin" ? bin8(v) : hexByte(v);
}

export function Registers({ regs, changed, version }: Props) {
  const t = useT();
  const [s, update] = useSettings();
  const mode = s.regMode;
  const hotClass = (name: string) => (s.flash && changed.has(name) ? " em-flash" : "");
  const hotKey = (name: string) => (changed.has(name) ? `${name}-${version}` : name);

  const head = (
    <div className="em-panel-head">
      <h2>{t("Registros", "Registers")}</h2>
      <div className="em-seg" role="group" aria-label={t("Formato de los registros", "Register format")}>
        {REG_MODES.map((m) => (
          <button key={m} type="button" className="em-mini" onClick={() => update({ regMode: m })} aria-pressed={mode === m}>
            {m}
          </button>
        ))}
        <button
          type="button"
          className="em-mini"
          onClick={() => update({ regLayout: s.regLayout === "table" ? "grid" : "table" })}
          title={t("Cambiar disposición", "Switch layout")}
          aria-label={t("Cambiar disposición", "Switch layout")}
        >
          {s.regLayout === "table" ? "▦" : "☰"}
        </button>
      </div>
    </div>
  );

  if (s.regLayout === "table") {
    const split = mode !== "dec";
    const row = (name: RegName) => {
      const v = regs[name];
      const general = GENERAL.includes(name);
      const hi = name[0].toUpperCase();
      return (
        <tr key={hotKey(name)} className={`em-rt-row${hotClass(name)}`}>
          <th scope="row">{name.toUpperCase()}</th>
          {general && split ? (
            <>
              <td className="em-rt-h" title={`${hi}H`}>
                {fmtByte(v >> 8, mode)}
              </td>
              <td className="em-rt-l" title={`${hi}L`}>
                {fmtByte(v, mode)}
              </td>
            </>
          ) : (
            <td colSpan={2} className="em-rt-w">
              {fmtWord(v, mode)}
            </td>
          )}
          {s.regDecimal && (
            <td className="em-rt-dec" title={general ? `${t("con signo", "signed")}: ${signed16(v)}` : undefined}>
              {mode === "dec" ? (general ? signed16(v) : "") : v}
            </td>
          )}
        </tr>
      );
    };
    return (
      <div className="em-panel em-registers">
        {head}
        <table className="em-rt" aria-label={t("Registros", "Registers")}>
          <thead>
            <tr>
              <th />
              <th className="em-rt-h">H</th>
              <th className="em-rt-l">L</th>
              {s.regDecimal && <th className="em-rt-dec">{mode === "dec" ? "±" : "dec"}</th>}
            </tr>
          </thead>
          {TABLE_ROWS.map((group, i) => (
            <tbody key={i}>{group.map(row)}</tbody>
          ))}
        </table>
      </div>
    );
  }

  const cell = (name: RegName, general = false) => {
    const v = regs[name];
    return (
      <div key={hotKey(name)} className={`em-reg${hotClass(name)}${mode === "bin" ? " em-reg-bin" : ""}`}>
        <span className="em-reg-name">{name.toUpperCase()}</span>
        <span className="em-reg-val">{fmtWord(v, mode)}</span>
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
      {head}
      <div className="em-reg-grid">{GENERAL.map((r) => cell(r, true))}</div>
      <div className="em-reg-grid em-reg-grid-5">{POINTER.map((r) => cell(r))}</div>
      <div className="em-reg-grid">{SEGMENT.map((r) => cell(r))}</div>
    </div>
  );
}
