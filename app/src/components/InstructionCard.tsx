import { useLang } from "../i18n";
import { describeInstruction, explainFlagChange } from "emu8086-ish";

interface Props {
  /** Disassembly of the instruction at CS:IP (what will run next), or null when nothing is loaded. */
  nextText: string | null;
  /** Disassembly of the instruction that just ran, or null before the first step. */
  lastText: string | null;
  /** FLAGS before the last instruction ran. */
  prevFlags: number;
  /** FLAGS now. */
  flags: number;
}

const amber = { color: "var(--em-amber)", fontWeight: 700 } as const;
const muted = { color: "#64748b" } as const;
const mono = { fontFamily: "var(--em-mono)", color: "#cbd5e1" } as const;
const para = { margin: "0.25rem 0", lineHeight: 1.45 } as const;

export function InstructionCard({ nextText, lastText, prevFlags, flags }: Props) {
  const { lang, t } = useLang();
  const next = nextText === null ? null : describeInstruction(nextText, lang);
  const changes = lastText === null ? [] : explainFlagChange(lastText, prevFlags, flags, lang);

  return (
    <div className="em-panel em-instruction">
      <div className="em-panel-head">
        <h2>{t("Siguiente", "Next")}</h2>
        {nextText !== null && <span className="em-muted" style={mono}>{nextText}</span>}
      </div>
      {nextText === null ? (
        <p className="em-muted" style={para}>{t("Nada cargado.", "Nothing loaded.")}</p>
      ) : next === null ? (
        <p className="em-muted" style={para}>{t("Sin descripción para esta instrucción.", "No description for this instruction.")}</p>
      ) : (
        <>
          <p style={para}>
            <span style={amber}>{next.mnemonic}</span>
            {" "}
            <span>{next.summary}</span>
          </p>
          <p style={para}>
            <span style={muted}>{t("Flags: ", "Flags: ")}</span>
            <span style={mono}>{next.flags}</span>
          </p>
          {next.example !== undefined && (
            <p style={para}>
              <span style={muted}>{t("Ejemplo: ", "Example: ")}</span>
              <code style={mono}>{next.example}</code>
            </p>
          )}
        </>
      )}
      {lastText !== null && (
        <div style={{ marginTop: "0.6rem", paddingTop: "0.5rem", borderTop: "1px solid var(--em-line)" }}>
          <p style={para}>
            <span style={muted}>{t("Última: ", "Last: ")}</span>
            <span style={mono}>{lastText}</span>
          </p>
          {changes.length > 0 && (
            <ul style={{ margin: "0.25rem 0 0", paddingLeft: "1.1rem", fontSize: "0.8rem", lineHeight: 1.45, color: "#cbd5e1" }}>
              {changes.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
