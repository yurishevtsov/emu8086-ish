import { useEffect, useRef } from "react";
import { useT } from "../i18n";
import { useSettings, type FontSize, type RegLayout, type RegMode } from "../settings";

interface Props {
  open: boolean;
  onClose: () => void;
}

const SHORTCUTS: Array<[string, string, string]> = [
  ["F11", "un paso", "one step"],
  ["F10", "paso por encima (CALL entero)", "step over (whole CALL)"],
  ["F5", "correr / pausar", "run / pause"],
  ["F8", "correr hasta el cursor", "run to cursor"],
  ["Esc", "pausar", "pause"],
];

export function SettingsDialog({ open, onClose }: Props) {
  const t = useT();
  const [s, update, reset] = useSettings();
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);

  const choice = <K extends RegLayout | RegMode | FontSize>(value: K, current: K, label: string, onPick: (v: K) => void) => (
    <button key={value} type="button" className="em-mini" aria-pressed={current === value} onClick={() => onPick(value)}>
      {label}
    </button>
  );
  const toggle = (checked: boolean, onChange: (v: boolean) => void, label: string, hint?: string) => (
    <label className="em-set-row">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
    </label>
  );

  return (
    <dialog ref={ref} className="em-dialog" onClose={onClose} onClick={(e) => e.target === ref.current && onClose()} aria-label={t("Ajustes", "Settings")}>
      <div className="em-dialog-body">
        <div className="em-panel-head">
          <h2>{t("Ajustes", "Settings")}</h2>
          <button type="button" className="em-mini" onClick={onClose} aria-label={t("Cerrar", "Close")}>
            ✕
          </button>
        </div>

        <h3>{t("Registros", "Registers")}</h3>
        <div className="em-set-row">
          <span>{t("Disposición", "Layout")}</span>
          <span className="em-seg">
            {choice<RegLayout>("table", s.regLayout, t("tabla (H | L)", "table (H | L)"), (v) => update({ regLayout: v }))}
            {choice<RegLayout>("grid", s.regLayout, t("cuadrícula", "grid"), (v) => update({ regLayout: v }))}
          </span>
        </div>
        <div className="em-set-row">
          <span>{t("Formato", "Format")}</span>
          <span className="em-seg">
            {(["hex", "dec", "bin"] as const).map((m) => choice<RegMode>(m, s.regMode, m, (v) => update({ regMode: v })))}
          </span>
        </div>
        {toggle(s.regDecimal, (v) => update({ regDecimal: v }), t("Columna decimal junto al hex", "Decimal column next to hex"), t("solo en la tabla", "table layout only"))}

        <h3>{t("Pantalla", "Display")}</h3>
        {toggle(s.flash, (v) => update({ flash: v }), t("Resaltar lo que acaba de cambiar", "Highlight what just changed"))}
        {toggle(s.instructionCard, (v) => update({ instructionCard: v }), t("Tarjeta «qué hace esta instrucción»", "“What does this instruction do” card"))}
        <div className="em-set-row">
          <span>{t("Tamaño de letra", "Font size")}</span>
          <span className="em-seg">
            {choice<FontSize>("small", s.fontSize, t("pequeña", "small"), (v) => update({ fontSize: v }))}
            {choice<FontSize>("normal", s.fontSize, "normal", (v) => update({ fontSize: v }))}
            {choice<FontSize>("large", s.fontSize, t("grande", "large"), (v) => update({ fontSize: v }))}
          </span>
        </div>

        <h3>{t("Atajos", "Shortcuts")}</h3>
        <table className="em-set-keys">
          <tbody>
            {SHORTCUTS.map(([k, es, en]) => (
              <tr key={k}>
                <td>
                  <kbd>{k}</kbd>
                </td>
                <td>{t(es, en)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="em-set-foot">
          <span className="em-muted">{t("Se guarda en este navegador.", "Saved in this browser.")}</span>
          <button type="button" className="em-mini" onClick={reset}>
            {t("Valores por defecto", "Reset to defaults")}
          </button>
        </div>
      </div>
    </dialog>
  );
}
