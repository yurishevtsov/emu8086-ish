import { useEffect, useState } from "react";
import { useT } from "../i18n";

const KEY = "emu8086.nudged";
/** Visible-tab minutes before the nudge shows. `?nudge=1` shows it at once. */
const AFTER_MS = 4 * 60_000;
const TICK_MS = 5_000;

interface Props {
  repoUrl: string;
  /** Called when the nudge opens/closes so the header link can pop. */
  onOpen: (open: boolean) => void;
}

function alreadyNudged(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

function remember(): void {
  try {
    localStorage.setItem(KEY, "1");
  } catch {
    // ignore
  }
}

export function StarNudge({ repoUrl, onOpen }: Props) {
  const t = useT();
  const [open, setOpen] = useState(() => new URLSearchParams(window.location.search).get("nudge") === "1");

  useEffect(() => {
    if (open || alreadyNudged()) return;
    let used = 0;
    const id = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      used += TICK_MS;
      if (used >= AFTER_MS) {
        window.clearInterval(id);
        setOpen(true);
      }
    }, TICK_MS);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- arm the timer once per mount
  }, []);

  useEffect(() => {
    onOpen(open);
  }, [open, onOpen]);

  if (!open) return null;
  const close = () => {
    remember();
    setOpen(false);
  };
  return (
    <div className="em-nudge" role="dialog" aria-label={t("Proyecto de código abierto", "Open source project")}>
      <p>
        {t("Esto es código abierto. ", "This is open source. ")}
        <b>{t("Dale una estrella", "Star it")}</b>
        {t(", haz un fork y despliega el tuyo. ¿Un bug? Abre un issue.", ", fork it and deploy your own. Found a bug? Open an issue.")}
      </p>
      <div className="em-btns">
        <a className="em-btn em-btn-primary" href={repoUrl} target="_blank" rel="noreferrer" onClick={close}>
          ★ {t("Estrella en GitHub", "Star on GitHub")}
        </a>
        <a className="em-btn" href={`${repoUrl}/issues`} target="_blank" rel="noreferrer" onClick={close}>
          {t("Reportar un bug", "Report a bug")}
        </a>
        <button type="button" className="em-btn" onClick={close}>
          {t("Cerrar", "Close")}
        </button>
      </div>
    </div>
  );
}
