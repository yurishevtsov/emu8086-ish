import { useLang } from "../i18n";
import { EXAMPLES } from "./examples";
import { hexWord } from "./format";
import type { Status } from "./useEmulator";

interface Props {
  status: Status;
  running: boolean;
  dirty: boolean;
  speed: number;
  onSpeed: (v: number) => void;
  nextInstr: string;
  /** Entries "step back" can undo. */
  historyLength: number;
  onAssemble: () => void;
  onStep: () => void;
  onStepBack: () => void;
  onStepOver: () => void;
  onRunToCursor: () => void;
  onRun: () => void;
  onPause: () => void;
  onReset: () => void;
  onExample: (id: string) => void;
}

function speedLabel(v: number): string {
  if (v >= 100) return "max";
  const rate = Math.round(10 ** (v / 20));
  return rate >= 1000 ? `${Math.round(rate / 1000)}k/s` : `${rate}/s`;
}

export function Controls({
  status,
  running,
  dirty,
  speed,
  onSpeed,
  nextInstr,
  historyLength,
  onAssemble,
  onStep,
  onStepBack,
  onStepOver,
  onRunToCursor,
  onRun,
  onPause,
  onReset,
  onExample,
}: Props) {
  const { lang, t } = useLang();

  let text: string;
  let tone = "";
  switch (status.kind) {
    case "ready":
      text = t("Listo", "Ready");
      break;
    case "running":
      text = t("Ejecutando", "Running");
      tone = "em-status-run";
      break;
    case "waiting":
      text = t("Esperando teclado", "Waiting for input");
      tone = "em-status-wait";
      break;
    case "stopped":
      text = t(`Detenido en línea ${status.line}`, `Stopped at line ${status.line}`);
      tone = "em-status-stop";
      break;
    case "finished":
      text = t(`Terminado (código ${status.code})`, `Finished (code ${status.code})`);
      tone = "em-status-done";
      break;
    case "guard":
      text = t(
        `¿Bucle infinito? ${status.steps.toLocaleString("es-ES")} pasos sin salida.`,
        `Infinite loop? ${status.steps.toLocaleString("en-US")} steps without output.`,
      );
      tone = "em-status-stop";
      break;
    case "error":
      text = `${t("Error", "Error")}: ${status.message} @ ${hexWord(status.cs)}:${hexWord(status.ip)}`;
      tone = "em-status-err";
      break;
  }

  return (
    <div className="em-controls">
      <div className="em-btns">
        <button type="button" className="em-btn" onClick={onAssemble} disabled={running}>
          {t("Ensamblar", "Assemble")}
        </button>
        <button type="button" className="em-btn" onClick={onStep} disabled={running} title={t("Ejecuta una instrucción (F11)", "Execute one instruction (F11)")}>
          {t("Paso", "Step")}
        </button>
        <button
          type="button"
          className="em-btn"
          onClick={onStepOver}
          disabled={running}
          title={t("Si es CALL, ejecuta hasta que vuelva; si no, un paso (F10)", "If it is a CALL, run until it returns; otherwise one step (F10)")}
        >
          {t("Saltar", "Step over")}
        </button>
        <button
          type="button"
          className="em-btn"
          onClick={onStepBack}
          disabled={running || historyLength === 0}
          title={t(
            `Deshace el último paso (${historyLength} disponibles); la consola no retrocede`,
            `Undo the last step (${historyLength} available); the console does not rewind`,
          )}
        >
          {t("Paso atrás", "Step back")}
        </button>
        {running ? (
          <button type="button" className="em-btn em-btn-primary" onClick={onPause} title={t("Pausa (F5 o Esc)", "Pause (F5 or Esc)")}>
            {t("Pausa", "Pause")}
          </button>
        ) : (
          <button type="button" className="em-btn em-btn-primary" onClick={onRun} title={t("Correr (F5)", "Run (F5)")}>
            {t("Correr", "Run")}
          </button>
        )}
        <button
          type="button"
          className="em-btn"
          onClick={onRunToCursor}
          disabled={running}
          title={t("Ejecuta hasta la línea del cursor del editor (F8)", "Run until the line under the editor caret (F8)")}
        >
          {t("Hasta el cursor", "Run to cursor")}
        </button>
        <button type="button" className="em-btn" onClick={onReset}>
          {t("Reiniciar", "Reset")}
        </button>
      </div>
      <div className="em-row">
        <label className="em-speed">
          <span>{t("Velocidad", "Speed")}</span>
          <input type="range" min={0} max={100} step={1} value={speed} onChange={(e) => onSpeed(Number(e.target.value))} />
          <output>{speedLabel(speed)}</output>
        </label>
        <label className="em-examples">
          <span>{t("Ejemplos", "Examples")}</span>
          <select defaultValue="" onChange={(e) => e.target.value && onExample(e.target.value)}>
            <option value="" disabled>
              {t("Cargar un ejemplo…", "Load an example…")}
            </option>
            {EXAMPLES.map((ex) => (
              <option key={ex.id} value={ex.id}>
                {lang === "es" ? ex.es : ex.en}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className={`em-status ${tone}`} role="status" aria-live="polite">
        <span className="em-status-text">{text}</span>
        {dirty && <span className="em-dirty">{t("fuente modificada", "source modified")}</span>}
        {nextInstr && status.kind !== "running" && (
          <span className="em-next">
            {t("siguiente", "next")}: <code>{nextInstr}</code>
          </span>
        )}
      </div>
    </div>
  );
}
