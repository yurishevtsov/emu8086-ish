# emu8086-ish

8086 CPU core, DOS/BIOS services and a MASM-style assembler in TypeScript. Zero runtime dependencies, runs in Node and the browser.

## API

- `new Cpu()` — 1 MiB memory, registers in `cpu.state`, `cpu.step()` executes one instruction and returns `{ text, len }`.
- `installDos(cpu, io)` — INT 21h / INT 10h / INT 16h / INT 20h handlers. `io` implements `Io` (`putChar`, `readKey`, `screen`, `setCursor`, ...). When a key is needed and none is queued the CPU sets `cpu.pendingInput`.
- `assemble(src)` — returns `AsmResult`: `ok`, `errors`, `warnings`, `image`, `lines` (address and bytes per source line), `labels`, `model` (`"com"` or `"small"`), `origin`, `entry`.
- `load(cpu, asm, baseSeg)` — copies the image into memory and sets CS:IP, DS, ES, SS:SP.
- `disassemble(mem, cs, ip)` — `{ text, len }` for the instruction at CS:IP.
- `describeInstruction(text, lang)` / `explainFlagChange(text, before, after, lang)` — one-sentence help in `"es"` or `"en"`.

## Example: assemble and run headlessly

```ts
import { Cpu, assemble, installDos, load, type Io } from "emu8086-ish";

let out = "";
const io: Io = {
  screen: { cols: 80, rows: 25, chars: new Uint8Array(2000), attrs: new Uint8Array(2000), cursor: { row: 0, col: 0 } },
  putChar: (c) => { out += String.fromCharCode(c); },
  readKey: () => null,
  hasKeys: () => false,
  clear: () => {},
  setCursor: () => {},
};

const asm = assemble(`
org 100h
    mov ah, 09h
    mov dx, offset msg
    int 21h
    mov ax, 4C00h
    int 21h
msg db 'Hello, world!$'
`);
if (!asm.ok) throw new Error(asm.errors.map((e) => `${e.line}: ${e.message}`).join("\n"));

const cpu = new Cpu();
installDos(cpu, io);
load(cpu, asm, 0x1000);
while (!cpu.state.halted) cpu.step();
console.log(out, cpu.exitCode); // "Hello, world!" 0
```

Scripts: `npm test` (node:test via tsx), `npm run build` (emits `dist/`), `npm run typecheck`.
