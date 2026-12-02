import type { Cpu } from "emu8086-ish";
import { useT } from "../i18n";
import { hexWord } from "./format";

interface Props {
  cpu: Cpu | null;
}

const WORDS = 8;

export function StackView({ cpu }: Props) {
  const t = useT();
  const rows: Array<{ off: number; val: number }> = [];
  if (cpu) {
    const { ss, sp } = cpu.state;
    for (let i = 0; i < WORDS; i++) {
      const off = (sp + i * 2) & 0xffff;
      rows.push({ off, val: cpu.readWord(cpu.linear(ss, off)) });
    }
  }
  return (
    <div className="em-panel em-stack">
      <div className="em-panel-head">
        <h2>{t("Pila", "Stack")}</h2>
        <span className="em-muted">{cpu ? `SS:SP ${hexWord(cpu.state.ss)}:${hexWord(cpu.state.sp)}` : "SS:SP"}</span>
      </div>
      <table className="em-table">
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td className="em-muted">{t("sin programa", "no program")}</td>
            </tr>
          )}
          {rows.map((r, i) => (
            <tr key={r.off} className={i === 0 ? "em-top" : ""}>
              <td className="em-muted">{hexWord(r.off)}</td>
              <td>{hexWord(r.val)}</td>
              <td className="em-muted">{i === 0 ? `← SP (${t("cima", "top")})` : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
