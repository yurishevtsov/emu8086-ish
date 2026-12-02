import { useCallback, useEffect, useRef } from "react";
import type { AsmResult } from "emu8086-ish";
import { useT } from "../i18n";
import { hexByte, hexWord } from "./format";

interface Props {
  asm: AsmResult | null;
  srcLines: string[];
  currentLine: number | null;
}

function download(name: string, data: BlobPart, type: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** addr, bytes, source for every line (lines without bytes keep their text). */
function listingText(asm: AsmResult, srcLines: string[]): string {
  const base = asm.model === "com" ? asm.origin : 0;
  const out: string[] = [];
  for (const l of asm.lines) {
    const addr = l.bytes.length ? hexWord(l.addr + base) : "    ";
    const bytes = l.bytes.map((b) => hexByte(b)).join(" ");
    out.push(`${addr}  ${bytes.padEnd(20)}  ${srcLines[l.line - 1] ?? ""}`);
  }
  return out.join("\n") + "\n";
}

export function Listing({ asm, srcLines, currentLine }: Props) {
  const t = useT();
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const box = boxRef.current;
    if (!box || currentLine === null) return;
    const row = box.querySelector<HTMLElement>(`[data-line="${currentLine}"]`);
    if (!row) return;
    const top = row.offsetTop - box.offsetTop;
    if (top < box.scrollTop || top + row.offsetHeight > box.scrollTop + box.clientHeight) {
      box.scrollTop = Math.max(0, top - box.clientHeight / 2);
    }
  }, [currentLine, asm]);

  const binName = asm?.model === "com" ? "programa.com" : "programa.bin";
  const onImage = useCallback(() => {
    if (!asm) return;
    download(binName, new Uint8Array(asm.image), "application/octet-stream");
  }, [asm, binName]);
  const onList = useCallback(() => {
    if (!asm) return;
    download("programa.lst", listingText(asm, srcLines), "text/plain;charset=utf-8");
  }, [asm, srcLines]);

  return (
    <div className="em-panel em-listing">
      <div className="em-panel-head">
        <h2>{t("Listado", "Listing")}</h2>
        {asm && (
          <span className="em-muted">
            {asm.model === "com" ? "COM" : ".model small"} · org {hexWord(asm.origin)} · {asm.image.length} bytes
          </span>
        )}
      </div>
      <div className="em-listing-box" ref={boxRef}>
        {!asm && <p className="em-muted">{t("Ensambla el programa para ver el listado.", "Assemble the program to see the listing.")}</p>}
        {asm && (
          <table className="em-table">
            <tbody>
              {asm.lines.map((l, i) => (
                <tr key={`${l.line}-${i}`} data-line={l.line} className={l.line === currentLine ? "em-cur" : ""}>
                  <td className="em-muted">{hexWord(l.addr + (asm.model === "com" ? asm.origin : 0))}</td>
                  <td className="em-bytes">{l.bytes.map((b) => hexByte(b)).join(" ")}</td>
                  <td className="em-src">{srcLines[l.line - 1] ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {asm && (
        <div className="em-downloads">
          <button type="button" className="em-mini" onClick={onImage} title={t("Imagen binaria del programa", "Binary image of the program")}>
            ↓ {binName}
          </button>
          <button type="button" className="em-mini" onClick={onList} title={t("Dirección, bytes y fuente por línea", "Address, bytes and source per line")}>
            ↓ programa.lst
          </button>
        </div>
      )}
    </div>
  );
}
