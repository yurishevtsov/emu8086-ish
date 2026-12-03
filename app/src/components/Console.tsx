import { useEffect, useRef, type KeyboardEvent } from "react";
import { useT } from "../i18n";
import { ascii } from "./format";
import { COLS, ROWS, type ConsoleIo } from "./io";

interface Props {
  io: ConsoleIo;
  version: number;
  waiting: boolean;
  focusTick: number;
  onKey: (code: number) => void;
}

export function Console({ io, version, waiting, focusTick, onKey }: Props) {
  const t = useT();
  const preRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    if (focusTick > 0) preRef.current?.focus({ preventScroll: true });
  }, [focusTick]);

  // The screen is shorter than 25 rows by default: keep the cursor row in view.
  const { cursor } = io.screen;
  useEffect(() => {
    const pre = preRef.current;
    const cur = pre?.querySelector<HTMLElement>(".em-cursor");
    if (!pre || !cur) return;
    const top = cur.offsetTop;
    const bottom = top + cur.offsetHeight;
    if (top < pre.scrollTop) pre.scrollTop = top;
    else if (bottom > pre.scrollTop + pre.clientHeight) pre.scrollTop = bottom - pre.clientHeight;
  }, [version, cursor.row]);

  const onKeyDown = (e: KeyboardEvent<HTMLPreElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    let code: number | null = null;
    if (e.key === "Enter") code = 13;
    else if (e.key === "Backspace") code = 8;
    else if (e.key.length === 1) {
      const c = e.key.charCodeAt(0);
      if (c < 256) code = c;
    }
    if (code === null) return;
    e.preventDefault();
    onKey(code);
  };

  const { chars } = io.screen;
  const rows: React.ReactNode[] = [];
  for (let r = 0; r < ROWS; r++) {
    let line = "";
    for (let c = 0; c < COLS; c++) line += ascii(chars[r * COLS + c], " ");
    if (r === cursor.row) {
      const col = Math.min(cursor.col, COLS - 1);
      rows.push(
        <span key={r}>
          {line.slice(0, col)}
          <span className={`em-cursor${waiting ? " em-cursor-blink" : ""}`}>{line[col] ?? " "}</span>
          {line.slice(col + 1)}
          {"\n"}
        </span>,
      );
    } else {
      rows.push(line + "\n");
    }
  }

  return (
    <div className="em-panel em-console">
      <div className="em-panel-head">
        <h2>{t("Consola", "Console")}</h2>
        <span className="em-muted">{waiting ? t("escribe…", "type…") : t("clic para escribir", "click to type")}</span>
      </div>
      <pre
        ref={preRef}
        className={`em-screen${waiting ? " em-screen-wait" : ""}`}
        tabIndex={0}
        aria-label={t("Consola de 80 por 25 caracteres; haz clic y escribe para enviar teclas al programa", "80 by 25 character console; click and type to send keys to the program")}
        onKeyDown={onKeyDown}
        onClick={() => preRef.current?.focus({ preventScroll: true })}
      >
        {rows}
      </pre>
    </div>
  );
}
