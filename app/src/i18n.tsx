import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type Lang = "es" | "en";

const KEY = "emu8086.lang";
const EVT = "emu8086:lang";

export function readLang(): Lang {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "es" || v === "en") return v;
    return typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("es") ? "es" : "en";
  } catch {
    return "en";
  }
}

export function writeLang(lang: Lang): void {
  try {
    localStorage.setItem(KEY, lang);
  } catch {
  }
  window.dispatchEvent(new Event(EVT));
}

type Ctx = { lang: Lang; setLang: (l: Lang) => void; t: (es: string, en: string) => string };

const LangContext = createContext<Ctx>({ lang: "en", setLang: () => {}, t: (_es, en) => en });

export function LangProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(readLang);
  useEffect(() => {
    const sync = () => setLangState(readLang());
    window.addEventListener(EVT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(EVT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    writeLang(l);
  }, []);
  const value = useMemo<Ctx>(() => ({ lang, setLang, t: (es, en) => (lang === "es" ? es : en) }), [lang, setLang]);
  return <LangContext.Provider value={value}>{children}</LangContext.Provider>;
}

export function useLang(): Ctx {
  return useContext(LangContext);
}

export function useT(): (es: string, en: string) => string {
  return useContext(LangContext).t;
}

export function LangToggle({ className = "" }: { className?: string }) {
  const { lang, setLang } = useLang();
  const btn = (l: Lang) => (
    <button type="button" onClick={() => setLang(l)} aria-pressed={lang === l}>
      {l}
    </button>
  );
  return (
    <span className={`em-lang ${className}`.trim()}>
      {btn("es")}
      <span>|</span>
      {btn("en")}
    </span>
  );
}
