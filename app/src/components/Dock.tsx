import { useT } from "../i18n";

interface Props {
  running: boolean;
  onAssemble: () => void;
  onStep: () => void;
  onRun: () => void;
  onPause: () => void;
  onReset: () => void;
}

/**
 * Phone-only bar fixed to the bottom of the screen so you can step while
 * looking at the registers. Hidden by CSS at desktop widths; the full
 * controls panel at the top keeps every button.
 */
export function Dock({ running, onAssemble, onStep, onRun, onPause, onReset }: Props) {
  const t = useT();
  return (
    <nav className="em-dock" aria-label={t("Controles rápidos", "Quick controls")}>
      <button type="button" className="em-btn" onClick={onAssemble} disabled={running}>
        {t("Ensamblar", "Assemble")}
      </button>
      <button type="button" className="em-btn" onClick={onStep} disabled={running}>
        {t("Paso", "Step")}
      </button>
      {running ? (
        <button type="button" className="em-btn em-btn-primary" onClick={onPause}>
          {t("Pausa", "Pause")}
        </button>
      ) : (
        <button type="button" className="em-btn em-btn-primary" onClick={onRun}>
          {t("Correr", "Run")}
        </button>
      )}
      <button type="button" className="em-btn" onClick={onReset}>
        {t("Reiniciar", "Reset")}
      </button>
    </nav>
  );
}
