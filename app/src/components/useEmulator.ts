import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Cpu, CpuError, assemble, disassemble, installDos, load, type AsmResult } from "emu8086-ish";
import { ConsoleIo } from "./io";
import { DEFAULT_SRC, EXAMPLES } from "./examples";

export const BASE_SEG = 0x1000;
/** Steps per animation frame when the speed slider sits at "max". */
export const MAX_BATCH = 20000;
/** Undo depth of "step back". */
export const HISTORY_SIZE = 200;
/** Run pauses after this many steps without console output or an input wait. */
export const LOOP_GUARD_STEPS = 5_000_000;
/** Step cap for "step over" (run until the CALL returns). */
export const STEP_OVER_CAP = 1_000_000;
/** Step cap for "run to cursor". */
export const RUN_TO_CURSOR_CAP = 10_000_000;
/** Written addresses remembered per batch for the memory flash; beyond this the batch only keeps the first ones. */
const MAX_WRITE_FLASH = 4096;
const SRC_KEY = "emu8086.src";

export const REG_NAMES = ["ax", "bx", "cx", "dx", "si", "di", "bp", "sp", "ip", "cs", "ds", "es", "ss"] as const;
export type RegName = (typeof REG_NAMES)[number];
export type RegSnap = Record<RegName, number> & { flags: number };

export type Status =
  | { kind: "ready" }
  | { kind: "running" }
  | { kind: "waiting" }
  | { kind: "stopped"; line: number }
  | { kind: "finished"; code: number }
  | { kind: "guard"; steps: number }
  | { kind: "error"; message: string; cs: number; ip: number; line: number | null };

export type AsmErrorItem = AsmResult["errors"][number];

/** Flags word plus the context a flags explainer needs: what just ran and what runs next. */
export interface FlagsInfo {
  /** Current FLAGS word. */
  flags: number;
  /** FLAGS word as published by the previous batch. */
  prevFlags: number;
  /** Disassembly of the last executed instruction ("" before the first step). */
  lastText: string;
  /** Disassembly of the instruction at CS:IP ("" when halted or no program). */
  nextText: string;
}

/** What the panels render. Rebuilt from the engine after every batch of steps (never during render). */
export interface View {
  cpu: Cpu | null;
  regs: RegSnap;
  /** Registers (and "flags") that differ from the previous publish. */
  changed: ReadonlySet<string>;
  /** Linear addresses of the bytes written during the last batch. */
  written: ReadonlySet<number>;
  currentLine: number | null;
  nextInstr: string;
  flags: FlagsInfo;
  /** Entries available to "step back". */
  historyLength: number;
  version: number;
}

export type EmuView = View;

interface HistoryEntry {
  regs: RegSnap;
  halted: boolean;
  pendingInput: boolean;
  exitCode: number | null;
  /** Memory writes of the step as [linear, oldByte] pairs, in write order. */
  writes: number[];
}

function snapshot(cpu: Cpu): RegSnap {
  const s = cpu.state;
  return { ax: s.ax, bx: s.bx, cx: s.cx, dx: s.dx, si: s.si, di: s.di, bp: s.bp, sp: s.sp, ip: s.ip, cs: s.cs, ds: s.ds, es: s.es, ss: s.ss, flags: s.flags };
}

const EMPTY_SNAP: RegSnap = { ax: 0, bx: 0, cx: 0, dx: 0, si: 0, di: 0, bp: 0, sp: 0, ip: 0, cs: 0, ds: 0, es: 0, ss: 0, flags: 0xf002 };
const EMPTY_VIEW: View = {
  cpu: null,
  regs: EMPTY_SNAP,
  changed: new Set(),
  written: new Set(),
  currentLine: null,
  nextInstr: "",
  flags: { flags: 0xf002, prevFlags: 0xf002, lastText: "", nextText: "" },
  historyLength: 0,
  version: 0,
};

const DATA_DIRECTIVE = /^\s*(?:[A-Za-z_@$?.][\w@$?.]*\s+)?(?:db|dw|dd)\b/i;

/**
 * addr -> source line. `AsmLine.addr` is the offset inside the segment image:
 * for a COM program the instruction at IP has addr = IP - origin (0x100);
 * for `.model small` the code segment starts at 0, so addr = IP.
 * Data lines may share an addr with code lines; when two lines claim the same
 * addr the data directive loses.
 */
function buildLineMap(r: AsmResult, srcLines: string[]): Map<number, number> {
  const map = new Map<number, number>();
  const isData = (line: number) => DATA_DIRECTIVE.test(srcLines[line - 1] ?? "");
  for (const l of r.lines) {
    if (!l.bytes.length) continue;
    const prev = map.get(l.addr);
    if (prev === undefined || (!isData(l.line) && isData(prev))) map.set(l.addr, l.line);
  }
  return map;
}

function errorMessage(e: unknown): string {
  if (e instanceof CpuError || e instanceof Error) return String((e as { message: unknown }).message);
  return String(e);
}

/**
 * Records every memory write the engine makes on this Cpu instance. All writes
 * in cpu.ts go through writeByte/writeWord/wr8/wr16/rmWrite8 (rmWrite16 uses
 * wr16), so wrapping those five on the instance catches them all; `onWrite`
 * gets the linear address before the byte changes.
 */
function trackWrites(cpu: Cpu, onWrite: (linear: number) => void): void {
  const c = cpu as unknown as Record<string, unknown>;
  const writeByte = cpu.writeByte.bind(cpu);
  const writeWord = cpu.writeWord.bind(cpu);
  const wr8 = cpu.wr8.bind(cpu);
  const wr16 = cpu.wr16.bind(cpu);
  const rmWrite8 = (c.rmWrite8 as (v: number) => void).bind(cpu);
  cpu.writeByte = (linear, v) => {
    onWrite(linear & 0xfffff);
    writeByte(linear, v);
  };
  cpu.writeWord = (linear, v) => {
    onWrite(linear & 0xfffff);
    onWrite((linear + 1) & 0xfffff);
    writeWord(linear, v);
  };
  cpu.wr8 = (seg, off, v) => {
    onWrite(cpu.linear(seg, off));
    wr8(seg, off, v);
  };
  cpu.wr16 = (seg, off, v) => {
    onWrite(cpu.linear(seg, off));
    onWrite(cpu.linear(seg, off + 1));
    wr16(seg, off, v);
  };
  c.rmWrite8 = (v: number) => {
    if (c.mod !== 3) onWrite(cpu.linear(c.eaSeg as number, c.ea as number));
    rmWrite8(v);
  };
}

export function useEmulator() {
  const [io] = useState(() => new ConsoleIo());

  const cpuRef = useRef<Cpu | null>(null);
  const asmRef = useRef<AsmResult | null>(null);
  const lineMapRef = useRef<Map<number, number>>(new Map());
  const bpRef = useRef<Set<number>>(new Set());
  const speedRef = useRef(100);
  const runningRef = useRef(false);
  const rafRef = useRef(0);
  const accRef = useRef(0);
  const lastTsRef = useRef(0);
  const stepsSinceRunRef = useRef(0);
  const resumeRef = useRef<"run" | "step">("step");
  const frameRef = useRef<(ts: number) => void>(() => {});
  /** Ring buffer for "step back": the newest entry sits at (histHead - 1). */
  const histRef = useRef<HistoryEntry[]>(new Array<HistoryEntry>(HISTORY_SIZE));
  const histHeadRef = useRef(0);
  const histLenRef = useRef(0);
  /** Writes of the step in flight ([linear, old] pairs); null = not inside a step. */
  const stepWritesRef = useRef<number[] | null>(null);
  /** Addresses written since the last publish. */
  const batchWritesRef = useRef<Set<number>>(new Set());
  /** Steps since the last console output (loop guard). */
  const silentStepsRef = useRef(0);
  /** io.outputCount at the last guard check. */
  const lastOutputRef = useRef(0);
  /** Disassembly of the last executed instruction. */
  const lastTextRef = useRef("");
  const prevFlagsRef = useRef(EMPTY_SNAP.flags);
  /** Active "run until" goal (step over / run to cursor): stop when `done` says so or `cap` steps elapse. */
  const untilRef = useRef<{ done: (cpu: Cpu) => boolean; cap: number; count: number } | null>(null);

  const [src, setSrcState] = useState(DEFAULT_SRC);
  const [dirty, setDirty] = useState(false);
  const [asm, setAsm] = useState<AsmResult | null>(null);
  const [errors, setErrors] = useState<AsmErrorItem[]>([]);
  const [warnings, setWarnings] = useState<AsmErrorItem[]>([]);
  const [status, setStatus] = useState<Status>({ kind: "ready" });
  const [view, setView] = useState<View>(EMPTY_VIEW);
  const [speed, setSpeedState] = useState(100);
  const [breakpoints, setBreakpoints] = useState<Set<number>>(new Set());
  const [focusTick, setFocusTick] = useState(0);
  const [errorTick, setErrorTick] = useState(0);

  // Draft: read once on mount, write on every change.
  useEffect(() => {
    try {
      const saved = localStorage.getItem(SRC_KEY);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time load from localStorage on mount
      if (saved !== null && saved.trim()) setSrcState(saved);
    } catch {}
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem(SRC_KEY, src);
    } catch {}
  }, [src]);

  const setSrc = useCallback((v: string) => {
    setSrcState(v);
    setDirty(true);
  }, []);

  const srcLines = useMemo(() => src.split("\n"), [src]);

  const lineAt = useCallback((cs: number, ip: number): number | null => {
    const r = asmRef.current;
    if (!r) return null;
    if (cs !== ((BASE_SEG + r.entry.cs) & 0xffff)) return null;
    const addr = r.model === "com" ? ip - r.origin : ip;
    return lineMapRef.current.get(addr) ?? null;
  }, []);

  /** Pushes the engine state into React. `changed` = registers that differ from the previous publish. */
  const publish = useCallback(
    (changed: ReadonlySet<string> = new Set()) => {
      const cpu = cpuRef.current;
      let regs = EMPTY_SNAP;
      let currentLine: number | null = null;
      let nextInstr = "";
      if (cpu) {
        regs = snapshot(cpu);
        currentLine = lineAt(cpu.state.cs, cpu.state.ip);
        if (!cpu.state.halted) {
          try {
            nextInstr = disassemble(cpu.mem, cpu.state.cs, cpu.state.ip).text;
          } catch {
            nextInstr = "??";
          }
        }
      }
      const written = batchWritesRef.current;
      batchWritesRef.current = new Set();
      const flags: FlagsInfo = { flags: regs.flags, prevFlags: prevFlagsRef.current, lastText: lastTextRef.current, nextText: nextInstr };
      prevFlagsRef.current = regs.flags;
      const historyLength = histLenRef.current;
      setView((v) => ({ cpu, regs, changed, written, currentLine, nextInstr, flags, historyLength, version: v.version + 1 }));
    },
    [lineAt],
  );

  const stopLoop = useCallback(() => {
    runningRef.current = false;
    untilRef.current = null;
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = 0;
  }, []);

  const clearHistory = useCallback(() => {
    histHeadRef.current = 0;
    histLenRef.current = 0;
    histRef.current = new Array<HistoryEntry>(HISTORY_SIZE);
    stepWritesRef.current = null;
    batchWritesRef.current = new Set();
    lastTextRef.current = "";
  }, []);

  const freshCpu = useCallback(
    (r: AsmResult) => {
      stopLoop();
      const cpu = new Cpu();
      installDos(cpu, io);
      load(cpu, r, BASE_SEG);
      trackWrites(cpu, (linear) => {
        const w = stepWritesRef.current;
        if (!w) return;
        w.push(linear, cpu.mem[linear]);
        const b = batchWritesRef.current;
        if (b.size < MAX_WRITE_FLASH) b.add(linear);
      });
      cpuRef.current = cpu;
      io.clear();
      io.clearKeys();
      stepsSinceRunRef.current = 0;
      silentStepsRef.current = 0;
      clearHistory();
      prevFlagsRef.current = cpu.state.flags;
      setStatus({ kind: "ready" });
      publish();
    },
    [clearHistory, io, publish, stopLoop],
  );

  const doAssemble = useCallback((): AsmResult | null => {
    const r = assemble(src);
    setErrors(r.errors);
    setWarnings(r.warnings);
    setDirty(false);
    if (!r.ok) {
      stopLoop();
      asmRef.current = null;
      lineMapRef.current = new Map();
      cpuRef.current = null;
      clearHistory();
      setAsm(null);
      setStatus({ kind: "ready" });
      publish();
      return null;
    }
    asmRef.current = r;
    lineMapRef.current = buildLineMap(r, src.split("\n"));
    setAsm(r);
    freshCpu(r);
    return r;
  }, [clearHistory, freshCpu, publish, src, stopLoop]);

  /** Runs one instruction, recording the undo entry for it. */
  const stepOnce = useCallback((cpu: Cpu) => {
    const entry: HistoryEntry = {
      regs: snapshot(cpu),
      halted: cpu.state.halted,
      pendingInput: cpu.pendingInput,
      exitCode: cpu.exitCode,
      writes: [],
    };
    stepWritesRef.current = entry.writes;
    try {
      const res = cpu.step();
      lastTextRef.current = res.text;
    } finally {
      stepWritesRef.current = null;
      const ring = histRef.current;
      ring[histHeadRef.current] = entry;
      histHeadRef.current = (histHeadRef.current + 1) % HISTORY_SIZE;
      if (histLenRef.current < HISTORY_SIZE) histLenRef.current++;
    }
  }, []);

  /**
   * Executes up to `n` steps. Returns true when the caller may keep going,
   * false when the program halted, asked for a key, raised an error, hit a
   * breakpoint, met the "run until" goal, or tripped the loop guard (status is
   * set here in those cases).
   */
  const runBatch = useCallback(
    (n: number, checkBreakpoints: boolean): boolean => {
      const cpu = cpuRef.current;
      if (!cpu) return false;
      const before = snapshot(cpu);
      let cont = true;
      const stopAt = (fallback: Status) => {
        const line = lineAt(cpu.state.cs, cpu.state.ip);
        setStatus(line !== null ? { kind: "stopped", line } : fallback);
      };
      try {
        for (let i = 0; i < n; i++) {
          const until = untilRef.current;
          if (until && until.count > 0 && until.done(cpu)) {
            untilRef.current = null;
            stopAt({ kind: "ready" });
            cont = false;
            break;
          }
          if (until && until.count >= until.cap) {
            untilRef.current = null;
            stopAt({ kind: "ready" });
            cont = false;
            break;
          }
          if (checkBreakpoints && stepsSinceRunRef.current > 0) {
            const line = lineAt(cpu.state.cs, cpu.state.ip);
            if (line !== null && bpRef.current.has(line)) {
              setStatus({ kind: "stopped", line });
              cont = false;
              break;
            }
          }
          stepOnce(cpu);
          stepsSinceRunRef.current++;
          if (io.outputCount !== lastOutputRef.current) {
            lastOutputRef.current = io.outputCount;
            silentStepsRef.current = 0;
          } else {
            silentStepsRef.current++;
          }
          if (until) until.count++;
          if (cpu.state.halted) {
            setStatus({ kind: "finished", code: (cpu.exitCode ?? 0) & 0xff });
            cont = false;
            break;
          }
          if (cpu.pendingInput) {
            silentStepsRef.current = 0;
            setStatus({ kind: "waiting" });
            setFocusTick((t) => t + 1);
            cont = false;
            break;
          }
          if (checkBreakpoints && silentStepsRef.current >= LOOP_GUARD_STEPS) {
            silentStepsRef.current = 0;
            setStatus({ kind: "guard", steps: LOOP_GUARD_STEPS });
            cont = false;
            break;
          }
        }
      } catch (e) {
        const cs = cpu.state.cs;
        const ip = cpu.state.ip;
        setStatus({ kind: "error", message: errorMessage(e), cs, ip, line: lineAt(cs, ip) });
        setErrorTick((t) => t + 1);
        cont = false;
      }
      if (!cont) untilRef.current = null;
      const after = snapshot(cpu);
      const changed = new Set<string>();
      for (const k of Object.keys(after) as (keyof RegSnap)[]) if (before[k] !== after[k]) changed.add(k);
      publish(changed);
      return cont;
    },
    [io, lineAt, publish, stepOnce],
  );

  const frame = useCallback(
    (ts: number) => {
      if (!runningRef.current) return;
      const dt = lastTsRef.current ? (ts - lastTsRef.current) / 1000 : 0;
      lastTsRef.current = ts;
      let n: number;
      if (speedRef.current >= 100 || untilRef.current) {
        n = MAX_BATCH;
      } else {
        const rate = 10 ** (speedRef.current / 20); // 1 step/s at 0, 10 at 20, ... 10k at 80
        accRef.current += rate * dt;
        n = Math.min(MAX_BATCH, Math.floor(accRef.current));
        accRef.current -= n;
      }
      if (n > 0 && !runBatch(n, true)) {
        runningRef.current = false;
        rafRef.current = 0;
        return;
      }
      rafRef.current = requestAnimationFrame((t) => frameRef.current(t));
    },
    [runBatch],
  );
  useEffect(() => {
    frameRef.current = frame;
  }, [frame]);

  const ensureAssembled = useCallback((): boolean => {
    if (asmRef.current && cpuRef.current) return true;
    return doAssemble() !== null;
  }, [doAssemble]);

  const startLoop = useCallback(() => {
    stepsSinceRunRef.current = 0;
    silentStepsRef.current = 0;
    runningRef.current = true;
    resumeRef.current = "run";
    accRef.current = 0;
    lastTsRef.current = 0;
    setStatus({ kind: "running" });
    rafRef.current = requestAnimationFrame((t) => frameRef.current(t));
  }, []);

  const run = useCallback(() => {
    if (runningRef.current) return;
    if (!ensureAssembled()) return;
    const cpu = cpuRef.current;
    if (!cpu || cpu.state.halted) return;
    untilRef.current = null;
    startLoop();
  }, [ensureAssembled, startLoop]);

  const step = useCallback(() => {
    if (runningRef.current) return;
    if (!ensureAssembled()) return;
    const cpu = cpuRef.current;
    if (!cpu || cpu.state.halted || cpu.pendingInput) return;
    resumeRef.current = "step";
    untilRef.current = null;
    if (runBatch(1, false)) setStatus({ kind: "ready" });
  }, [ensureAssembled, runBatch]);

  /** Runs (through the frame loop, at full speed) until `done` holds or `cap` steps elapse. */
  const runUntil = useCallback(
    (done: (cpu: Cpu) => boolean, cap: number) => {
      const cpu = cpuRef.current;
      if (!cpu || cpu.state.halted || cpu.pendingInput) return;
      untilRef.current = { done, cap, count: 0 };
      startLoop();
    },
    [startLoop],
  );

  /** CALL: run until it returns to the next instruction; anything else: a plain step. */
  const stepOver = useCallback(() => {
    if (runningRef.current) return;
    if (!ensureAssembled()) return;
    const cpu = cpuRef.current;
    if (!cpu || cpu.state.halted || cpu.pendingInput) return;
    let d: { text: string; len: number };
    try {
      d = disassemble(cpu.mem, cpu.state.cs, cpu.state.ip);
    } catch {
      step();
      return;
    }
    if (!/^call\b/.test(d.text)) {
      step();
      return;
    }
    const cs = cpu.state.cs;
    const ret = (cpu.state.ip + d.len) & 0xffff;
    runUntil((c) => c.state.cs === cs && c.state.ip === ret, STEP_OVER_CAP);
  }, [ensureAssembled, runUntil, step]);

  /** Runs until execution reaches `line` (or, when it has no code, the next line that has some). */
  const runToCursor = useCallback(
    (line: number) => {
      if (runningRef.current) return;
      if (!ensureAssembled()) return;
      const r = asmRef.current;
      if (!r) return;
      let target: number | null = null;
      for (const l of r.lines) {
        if (!l.bytes.length || l.line < line) continue;
        if (DATA_DIRECTIVE.test(srcLines[l.line - 1] ?? "")) continue;
        if (target === null || l.line < target) target = l.line;
      }
      if (target === null) return;
      const goal = target;
      runUntil((c) => lineAt(c.state.cs, c.state.ip) === goal, RUN_TO_CURSOR_CAP);
    },
    [ensureAssembled, lineAt, runUntil, srcLines],
  );

  const pause = useCallback(() => {
    if (!runningRef.current) return;
    stopLoop();
    const cpu = cpuRef.current;
    const line = cpu ? lineAt(cpu.state.cs, cpu.state.ip) : null;
    setStatus(line !== null ? { kind: "stopped", line } : { kind: "ready" });
  }, [lineAt, stopLoop]);

  /** Undoes the last step: registers, memory, halted and pendingInput. The console is not rewound. */
  const stepBack = useCallback(() => {
    if (runningRef.current) return;
    const cpu = cpuRef.current;
    if (!cpu || histLenRef.current === 0) return;
    histHeadRef.current = (histHeadRef.current - 1 + HISTORY_SIZE) % HISTORY_SIZE;
    histLenRef.current--;
    const entry = histRef.current[histHeadRef.current];
    const w = entry.writes;
    for (let i = w.length - 2; i >= 0; i -= 2) cpu.mem[w[i]] = w[i + 1];
    const before = snapshot(cpu);
    const s = cpu.state;
    for (const k of REG_NAMES) s[k] = entry.regs[k];
    s.flags = entry.regs.flags;
    s.halted = entry.halted;
    cpu.pendingInput = entry.pendingInput;
    cpu.exitCode = entry.exitCode;
    for (let i = 0; i < w.length; i += 2) batchWritesRef.current.add(w[i]);
    // The flags explainer sees the undone instruction as "last".
    const prev = histLenRef.current > 0 ? histRef.current[(histHeadRef.current - 1 + HISTORY_SIZE) % HISTORY_SIZE] : null;
    try {
      lastTextRef.current = prev ? disassemble(cpu.mem, prev.regs.cs, prev.regs.ip).text : "";
    } catch {
      lastTextRef.current = "";
    }
    const changed = new Set<string>();
    for (const k of Object.keys(before) as (keyof RegSnap)[]) if (before[k] !== entry.regs[k]) changed.add(k);
    resumeRef.current = "step";
    setStatus(cpu.pendingInput ? { kind: "waiting" } : { kind: "ready" });
    publish(changed);
  }, [publish]);

  const reset = useCallback(() => {
    stopLoop();
    const r = asmRef.current;
    if (r) {
      freshCpu(r);
    } else {
      cpuRef.current = null;
      clearHistory();
      io.clear();
      io.clearKeys();
      setStatus({ kind: "ready" });
      publish();
    }
  }, [clearHistory, freshCpu, io, publish, stopLoop]);

  /** Console key: queue it and, if the CPU was waiting on it, resume. */
  const pushKey = useCallback(
    (code: number) => {
      io.pushKey(code);
      const cpu = cpuRef.current;
      if (!cpu || !cpu.pendingInput) return;
      cpu.pendingInput = false;
      if (resumeRef.current === "run") startLoop();
      else if (runBatch(1, false)) setStatus({ kind: "ready" });
    },
    [io, runBatch, startLoop],
  );

  const toggleBreakpoint = useCallback((line: number) => {
    setBreakpoints((prev) => {
      const next = new Set(prev);
      if (next.has(line)) next.delete(line);
      else next.add(line);
      bpRef.current = next;
      return next;
    });
  }, []);

  const setSpeed = useCallback((v: number) => {
    speedRef.current = v;
    setSpeedState(v);
  }, []);

  const toggleFlag = useCallback(
    (bit: number) => {
      const cpu = cpuRef.current;
      if (!cpu || runningRef.current) return;
      cpu.state.flags ^= 1 << bit;
      publish(new Set(["flags"]));
    },
    [publish],
  );

  const loadExample = useCallback(
    (id: string) => {
      const ex = EXAMPLES.find((e) => e.id === id);
      if (!ex) return;
      stopLoop();
      setSrcState(ex.src);
      setDirty(false);
      setErrors([]);
      setWarnings([]);
      asmRef.current = null;
      lineMapRef.current = new Map();
      cpuRef.current = null;
      clearHistory();
      setAsm(null);
      io.clear();
      io.clearKeys();
      setStatus({ kind: "ready" });
      publish();
    },
    [clearHistory, io, publish, stopLoop],
  );

  useEffect(() => () => stopLoop(), [stopLoop]);

  return {
    io,
    view,
    cpu: view.cpu,
    regs: view.regs,
    changed: view.changed,
    written: view.written,
    version: view.version,
    currentLine: view.currentLine,
    nextInstr: view.nextInstr,
    flagsInfo: view.flags,
    historyLength: view.historyLength,
    status,
    errorTick,
    asm,
    errors,
    warnings,
    src,
    setSrc,
    srcLines,
    dirty,
    speed,
    setSpeed,
    breakpoints,
    toggleBreakpoint,
    focusTick,
    running: status.kind === "running",
    waiting: status.kind === "waiting",
    assemble: doAssemble,
    step,
    stepBack,
    stepOver,
    runToCursor,
    run,
    pause,
    reset,
    pushKey,
    toggleFlag,
    loadExample,
  };
}

export type Emulator = ReturnType<typeof useEmulator>;
