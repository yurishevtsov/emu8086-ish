import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type UIEvent } from "react";
import { useT } from "../i18n";
import type { AsmErrorItem } from "./useEmulator";

interface Props {
  src: string;
  onChange: (v: string) => void;
  currentLine: number | null;
  breakpoints: ReadonlySet<number>;
  onToggleBreakpoint: (line: number) => void;
  errors: AsmErrorItem[];
  warnings?: AsmErrorItem[];
  /** Line to jump to and highlight (CPU error at CS:IP); `tick` distinguishes repeats of the same line. */
  jumpTo?: { line: number; tick: number } | null;
  /** 1-based line under the caret, reported whenever the selection moves. */
  onCaretLine?: (line: number) => void;
}

/** Must match `--em-lh` in styles.css (gutter rows, textarea line-height, current-line bar). */
const LINE_H = 21;

export function Editor({ src, onChange, currentLine, breakpoints, onToggleBreakpoint, errors, warnings = [], jumpTo, onCaretLine }: Props) {
  const t = useT();
  const taRef = useRef<HTMLTextAreaElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const lineCount = src.split("\n").length;

  const onScroll = useCallback((e: UIEvent<HTMLTextAreaElement>) => setScrollTop(e.currentTarget.scrollTop), []);

  const reportCaret = useCallback(() => {
    const ta = taRef.current;
    if (!ta || !onCaretLine) return;
    let line = 1;
    const end = ta.selectionStart;
    for (let i = 0; i < end && i < ta.value.length; i++) if (ta.value.charCodeAt(i) === 10) line++;
    onCaretLine(line);
  }, [onCaretLine]);

  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key !== "Tab") return;
      e.preventDefault();
      const ta = e.currentTarget;
      ta.setRangeText("  ", ta.selectionStart, ta.selectionEnd, "end");
      onChange(ta.value);
    },
    [onChange],
  );

  const goToLine = useCallback((line: number) => {
    const ta = taRef.current;
    if (!ta) return;
    const lines = ta.value.split("\n");
    const idx = Math.max(0, Math.min(lines.length - 1, line - 1));
    let pos = 0;
    for (let i = 0; i < idx; i++) pos += lines[i].length + 1;
    ta.focus();
    ta.setSelectionRange(pos, pos + lines[idx].length);
    ta.scrollTop = Math.max(0, idx * LINE_H - ta.clientHeight / 2);
    setScrollTop(ta.scrollTop);
  }, []);

  const jumpLine = jumpTo?.line;
  const jumpTick = jumpTo?.tick;
  useEffect(() => {
    if (jumpLine !== undefined && jumpTick !== undefined) goToLine(jumpLine);
  }, [goToLine, jumpLine, jumpTick]);

  return (
    <div className="em-editor">
      <div className="em-editor-box">
        <div className="em-gutter" aria-hidden="true">
          <div style={{ transform: `translateY(${-scrollTop}px)` }}>
            {Array.from({ length: lineCount }, (_, i) => {
              const n = i + 1;
              const bp = breakpoints.has(n);
              return (
                <div
                  key={n}
                  className={`em-ln${bp ? " em-ln-bp" : ""}${currentLine === n ? " em-ln-cur" : ""}`}
                  onClick={() => onToggleBreakpoint(n)}
                  title={t("Punto de parada", "Breakpoint")}
                >
                  <span className="em-ln-dot">{bp ? "●" : ""}</span>
                  {n}
                </div>
              );
            })}
          </div>
        </div>
        <div className="em-editor-scroll">
          {currentLine !== null && (
            <div className="em-cur-line" aria-hidden="true" style={{ top: `${(currentLine - 1) * LINE_H - scrollTop}px`, height: `${LINE_H}px` }} />
          )}
          <textarea
            ref={taRef}
            className="em-textarea"
            value={src}
            onChange={(e) => onChange(e.target.value)}
            onScroll={onScroll}
            onKeyDown={onKeyDown}
            onKeyUp={reportCaret}
            onClick={reportCaret}
            onSelect={reportCaret}
            wrap="off"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            aria-label={t("Código fuente en ensamblador", "Assembly source code")}
          />
        </div>
      </div>
      {errors.length > 0 && (
        <ul className="em-errors" aria-label={t("Errores de ensamblado", "Assembly errors")}>
          {errors.map((e, i) => (
            <li key={i}>
              <button type="button" onClick={() => goToLine(e.line)}>
                {t(`línea ${e.line}: ${e.message}`, `line ${e.line}: ${e.message}`)}
              </button>
            </li>
          ))}
        </ul>
      )}
      {warnings.length > 0 && (
        <ul className="em-errors em-warnings" aria-label={t("Avisos de ensamblado", "Assembly warnings")}>
          {warnings.map((e, i) => (
            <li key={i}>
              <button type="button" onClick={() => goToLine(e.line)}>
                {t(`aviso, línea ${e.line}: ${e.message}`, `warning, line ${e.line}: ${e.message}`)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
