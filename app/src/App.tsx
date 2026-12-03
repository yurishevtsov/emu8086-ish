import { useCallback, useEffect, useRef, useState } from "react";
import { LangToggle, useT } from "./i18n";
import { Console } from "./components/Console";
import { Controls } from "./components/Controls";
import { Dock } from "./components/Dock";
import { Editor } from "./components/Editor";
import { Flags } from "./components/Flags";
import { Listing } from "./components/Listing";
import { MemoryView } from "./components/MemoryView";
import { Registers } from "./components/Registers";
import { SettingsDialog } from "./components/SettingsDialog";
import { StarNudge } from "./components/StarNudge";
import { useSettings } from "./settings";
import { StackView } from "./components/StackView";
import { Watch } from "./components/Watch";
import { useEmulator } from "./components/useEmulator";
import { InstructionCard } from "./components/InstructionCard";

const REPO_URL = "https://github.com/yurishevtsov/emu8086-ish";

/** Shortcuts stay out of the way while typing in the editor, the console or any field. */
function typingTarget(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT") return true;
  return (el as HTMLElement).isContentEditable || el.classList.contains("em-screen");
}

export default function App() {
  const t = useT();
  const emu = useEmulator();
  const [settings] = useSettings();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [nudging, setNudging] = useState(false);
  const onNudge = useCallback((v: boolean) => setNudging(v), []);
  useEffect(() => {
    document.documentElement.dataset.fontSize = settings.fontSize;
  }, [settings.fontSize]);
  const caretLineRef = useRef(1);

  // F10 step over, F11 step, F5 run/pause, F8 run to cursor, Escape pause.
  const emuRef = useRef(emu);
  useEffect(() => {
    emuRef.current = emu;
  }, [emu]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (typingTarget(document.activeElement)) return;
      const m = emuRef.current;
      switch (e.key) {
        case "F10":
          m.stepOver();
          break;
        case "F11":
          m.step();
          break;
        case "F5":
          if (m.running) m.pause();
          else m.run();
          break;
        case "F8":
          m.runToCursor(caretLineRef.current);
          break;
        case "Escape":
          if (!m.running) return;
          m.pause();
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const jumpTo = emu.status.kind === "error" && emu.status.line !== null ? { line: emu.status.line, tick: emu.errorTick } : null;

  return (
    <div className="em-page" data-flash={settings.flash ? "on" : "off"}>
      <header className="em-head">
        <div>
          <h1>{t("Emulador 8086", "8086 emulator")}</h1>
          <p>{t("Un 8086 que funciona-ish: ensambla, corre paso a paso y mira qué pasa.", "An 8086 that funciona-ish: assemble, step through and watch what happens.")}</p>
        </div>
        <div className="em-head-links">
          <LangToggle />
          <button type="button" className="em-gear" onClick={() => setSettingsOpen(true)} title={t("Ajustes", "Settings")} aria-label={t("Ajustes", "Settings")}>
            ⚙
          </button>
          <span className="em-repo">
            <a href={REPO_URL} className={`em-back${nudging ? " em-back-pop" : ""}`} target="_blank" rel="noreferrer">
              GitHub
            </a>
            <StarNudge repoUrl={REPO_URL} onOpen={onNudge} />
          </span>
        </div>
      </header>

      <div className="em-grid">
        <div className="em-col">
          <section className="em-panel em-o1" aria-label={t("Controles", "Controls")}>
            <Controls
              status={emu.status}
              running={emu.running}
              dirty={emu.dirty}
              speed={emu.speed}
              onSpeed={emu.setSpeed}
              nextInstr={emu.nextInstr}
              historyLength={emu.historyLength}
              onAssemble={() => void emu.assemble()}
              onStep={emu.step}
              onStepBack={emu.stepBack}
              onStepOver={emu.stepOver}
              onRunToCursor={() => emu.runToCursor(caretLineRef.current)}
              onRun={emu.run}
              onPause={emu.pause}
              onReset={emu.reset}
              onExample={emu.loadExample}
            />
          </section>
          <section className="em-panel em-o2" aria-label={t("Editor", "Editor")}>
            <div className="em-panel-head">
              <h2>{t("Fuente", "Source")}</h2>
              <span className="em-muted">{t("clic en un número de línea = punto de parada", "click a line number = breakpoint")}</span>
            </div>
            <Editor
              src={emu.src}
              onChange={emu.setSrc}
              currentLine={emu.currentLine}
              breakpoints={emu.breakpoints}
              onToggleBreakpoint={emu.toggleBreakpoint}
              errors={emu.errors}
              warnings={emu.warnings}
              jumpTo={jumpTo}
              onCaretLine={(line) => {
                caretLineRef.current = line;
              }}
            />
          </section>
          <div className="em-o8">
            <Listing asm={emu.asm} srcLines={emu.srcLines} currentLine={emu.currentLine} />
          </div>
          <div className="em-o9">
            <Watch cpu={emu.cpu} asm={emu.asm} srcLines={emu.srcLines} written={emu.written} version={emu.version} />
          </div>
        </div>

        <div className="em-col">
          <div className="em-o3">
            <Console io={emu.io} version={emu.version} waiting={emu.waiting} focusTick={emu.focusTick} onKey={emu.pushKey} />
          </div>
          <div className="em-o4">
            <Registers regs={emu.regs} changed={emu.changed} version={emu.version} />
          </div>
          <div className="em-o5">
            <Flags flags={emu.regs.flags} changed={emu.changed.has("flags")} version={emu.version} onToggle={emu.toggleFlag} />
            {settings.instructionCard && (
              <InstructionCard nextText={emu.flagsInfo.nextText || null} lastText={emu.flagsInfo.lastText || null} prevFlags={emu.flagsInfo.prevFlags} flags={emu.flagsInfo.flags} />
            )}
          </div>
          <div className="em-o6">
            <StackView cpu={emu.cpu} />
          </div>
          <div className="em-o7">
            <MemoryView cpu={emu.cpu} regs={emu.regs} written={emu.written} version={emu.version} />
          </div>
        </div>
      </div>
      <Dock running={emu.running} onAssemble={() => void emu.assemble()} onStep={emu.step} onRun={emu.run} onPause={emu.pause} onReset={emu.reset} />
      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </div>
  );
}
