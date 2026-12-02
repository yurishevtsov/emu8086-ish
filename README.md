# emu8086-ish

An 8086 that *funciona-ish*: assemble, step through and watch what happens.

A small, dependency-free 8086 emulator with a MASM-style assembler and DOS/BIOS services, plus a browser UI for stepping through programs. Interface in Spanish and English.

## Demo features

- Editor with breakpoints (click a line number), assembler errors and warnings that jump to the line.
- Step, step back (200 levels of undo), step over, run to cursor, run/pause, speed slider. Shortcuts: F5 run/pause, F8 run to cursor, F10 step over, F11 step, Esc pause.
- 17 example programs: hello world, loops, procedures, stack parameters, `.model small`, string instructions, sorting, flags and more.
- Registers in hex, decimal or binary; flags you can toggle; a card that explains the next instruction and the last flag change.
- Stack view, memory dump with `DS:SI` / `SS:SP` style presets, write flashes, and a watch panel for `db` / `dw` / `dd` labels.
- 80x25 console with keyboard input (INT 21h and INT 16h), listing with `.com` / `.lst` downloads.
- Loop guard that pauses runaway programs, CPU errors that jump to the offending line.
- Single-column layout on phones, animations respect `prefers-reduced-motion`.

## Run it

Node 20 or newer.

```sh
npm install
npm run dev        # Vite dev server for the app
npm test           # engine tests (node:test)
npm run typecheck
npm run lint
npm run build      # packages/emu8086/dist + app/dist
```

## Use the engine

The engine lives in [`packages/emu8086`](packages/emu8086) as the `emu8086-ish` package: `Cpu`, `installDos`, `assemble`, `load`, `disassemble`, `describeInstruction`, `explainFlagChange`. See its README for a headless example.

## Layout

```
packages/emu8086/   engine: cpu.ts, dos.ts, assembler.ts, asm-*.ts, help.ts, tests
app/                Vite + React UI
```

## License

MIT. See [LICENSE](LICENSE).
