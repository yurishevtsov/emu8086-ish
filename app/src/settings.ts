import { useCallback, useSyncExternalStore } from "react";

/**
 * Per-browser preferences. Stored in localStorage; a fresh profile gets the
 * defaults. Nothing here is required for the emulator to work.
 */
export type RegLayout = "table" | "grid";
export type RegMode = "hex" | "dec" | "bin";
export type FontSize = "small" | "normal" | "large";

export interface Settings {
  /** "table": one register per row, AX..DX split into H and L (like emu8086). "grid": compact tiles. */
  regLayout: RegLayout;
  regMode: RegMode;
  /** Decimal value next to the hex one in the table layout. */
  regDecimal: boolean;
  /** Amber flash on registers, flags and memory that just changed. */
  flash: boolean;
  /** "What does this instruction do" card under the flags. */
  instructionCard: boolean;
  fontSize: FontSize;
}

export const DEFAULTS: Settings = {
  regLayout: "table",
  regMode: "hex",
  regDecimal: false,
  flash: true,
  instructionCard: true,
  fontSize: "normal",
};

const KEY = "emu8086.settings";
const EVT = "emu8086:settings";

function sanitize(raw: unknown): Settings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof Settings, unknown>>;
  const pick = <T,>(v: unknown, allowed: readonly T[], d: T): T => (allowed.includes(v as T) ? (v as T) : d);
  const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
  return {
    regLayout: pick(r.regLayout, ["table", "grid"] as const, DEFAULTS.regLayout),
    regMode: pick(r.regMode, ["hex", "dec", "bin"] as const, DEFAULTS.regMode),
    regDecimal: bool(r.regDecimal, DEFAULTS.regDecimal),
    flash: bool(r.flash, DEFAULTS.flash),
    instructionCard: bool(r.instructionCard, DEFAULTS.instructionCard),
    fontSize: pick(r.fontSize, ["small", "normal", "large"] as const, DEFAULTS.fontSize),
  };
}

function read(): Settings {
  try {
    const s = localStorage.getItem(KEY);
    return s ? sanitize(JSON.parse(s)) : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

let cached: Settings = read();

function write(next: Settings): void {
  cached = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // private window or storage blocked: keep the in-memory value
  }
  window.dispatchEvent(new Event(EVT));
}

function subscribe(cb: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY || e.key === null) {
      cached = read();
      cb();
    }
  };
  window.addEventListener(EVT, cb);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(EVT, cb);
    window.removeEventListener("storage", onStorage);
  };
}

export function useSettings(): [Settings, (patch: Partial<Settings>) => void, () => void] {
  const s = useSyncExternalStore(subscribe, () => cached, () => DEFAULTS);
  const update = useCallback((patch: Partial<Settings>) => write(sanitize({ ...cached, ...patch })), []);
  const reset = useCallback(() => write(DEFAULTS), []);
  return [s, update, reset];
}
