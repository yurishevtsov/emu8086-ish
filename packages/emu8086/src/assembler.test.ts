// Assembler tests: expected bytes are taken from the Intel 8086 opcode map by hand.
// Run: npx tsx --test src/lib/emu8086/assembler.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { assemble, load, type AsmResult } from "./assembler";
import type { Cpu } from "./cpu";

const hex = (b: ArrayLike<number>): string =>
  Array.from(b)
    .map((x) => x.toString(16).padStart(2, "0"))
    .join(" ");

/** Assemble and return the image as a hex string; fails the test on any error. */
function bytes(src: string): string {
  const r = assemble(src);
  assert.deepEqual(r.errors, [], `unexpected errors for ${JSON.stringify(src)}`);
  assert.equal(r.ok, true);
  return hex(r.image);
}

/** Assemble and return the first error message; fails the test if it assembled. */
function err(src: string): string {
  const r = assemble(src);
  assert.equal(r.ok, false, `expected an error for ${JSON.stringify(src)} but got ${hex(r.image)}`);
  return r.errors[0].message;
}

const each = (cases: [string, string][]): void => {
  for (const [src, want] of cases) assert.equal(bytes(src), want, src);
};

// ---------------------------------------------------------------- mov

test("mov register forms and accumulator short forms", () => {
  each([
    ["mov ax, bx", "89 d8"],
    ["mov al, bl", "88 d8"],
    ["mov al, [1234h]", "a0 34 12"],
    ["mov ax, [1234h]", "a1 34 12"],
    ["mov [1234h], al", "a2 34 12"],
    ["mov [1234h], ax", "a3 34 12"],
    ["mov bl, [1234h]", "8a 1e 34 12"],
    ["mov [1234h], bx", "89 1e 34 12"],
    ["mov ax, 1234h", "b8 34 12"],
    ["mov cl, 5", "b1 05"],
    ["mov dx, -5", "ba fb ff"],
    ["mov bh, 0FFh", "b7 ff"],
    ["mov si, 0", "be 00 00"],
    ["mov byte ptr [bx], 1", "c6 07 01"],
    ["mov word ptr [bx+2], 1234h", "c7 47 02 34 12"],
    ["mov ds, ax", "8e d8"],
    ["mov ax, ds", "8c d8"],
    ["mov es, [bx]", "8e 07"],
    ["mov [bx], cs", "8c 0f"],
    ["mov ss, bx", "8e d3"],
  ]);
});

test("mov errors", () => {
  assert.match(err("mov cs, ax"), /mov to cs is not allowed/);
  assert.match(err("mov ds, 1234h"), /immediate cannot be moved into ds/);
  assert.match(err("mov [bx], 1"), /^operand size unknown; use byte ptr or word ptr$/);
  assert.match(err("mov ax, bl"), /operand size mismatch/);
  assert.match(err("mov al, 300"), /immediate value 300 does not fit in 8 bits/);
  assert.match(err("mov [bx], [si]"), /two memory operands/);
  assert.match(err("mov 5, ax"), /destination of mov cannot be an immediate/);
  assert.match(err("mov ax"), /'mov' expects 2 operands, got 1/);
});

// ---------------------------------------------------------------- ModR/M

test("all 24 ModR/M memory forms (mod 00, 01, 10) plus [bp]", () => {
  each([
    ["mov ax, [bx+si]", "8b 00"],
    ["mov ax, [bx+di]", "8b 01"],
    ["mov ax, [bp+si]", "8b 02"],
    ["mov ax, [bp+di]", "8b 03"],
    ["mov ax, [si]", "8b 04"],
    ["mov ax, [di]", "8b 05"],
    ["mov ax, [1234h]", "a1 34 12"],
    ["mov bx, [1234h]", "8b 1e 34 12"],
    ["mov ax, [bx]", "8b 07"],
    ["mov ax, [bp]", "8b 46 00"],
    ["mov ax, [bx+si+2]", "8b 40 02"],
    ["mov ax, [bx+di-1]", "8b 41 ff"],
    ["mov ax, [bp+si+7Fh]", "8b 42 7f"],
    ["mov ax, [bp+di-80h]", "8b 43 80"],
    ["mov ax, [si+1]", "8b 44 01"],
    ["mov ax, [di+1]", "8b 45 01"],
    ["mov ax, [bp+1]", "8b 46 01"],
    ["mov ax, [bx+1]", "8b 47 01"],
    ["mov ax, [bx+si+100h]", "8b 80 00 01"],
    ["mov ax, [bx+di+80h]", "8b 81 80 00"],
    ["mov ax, [bp+si-81h]", "8b 82 7f ff"],
    ["mov ax, [bp+di+1234h]", "8b 83 34 12"],
    ["mov ax, [si+200]", "8b 84 c8 00"],
    ["mov ax, [di+1000h]", "8b 85 00 10"],
    ["mov ax, [bp+128]", "8b 86 80 00"],
    ["mov ax, [bx+300]", "8b 87 2c 01"],
    ["mov cl, [si+1]", "8a 4c 01"],
    ["mov [bp], al", "88 46 00"],
  ]);
});

test("alternative address spellings", () => {
  each([
    ["mov ax, [bx][si]", "8b 00"],
    ["mov ax, [bx]+2", "8b 47 02"],
    ["mov ax, 2[bx]", "8b 47 02"],
    ["mov ax, [bx+2][si]", "8b 40 02"],
    ["mov ax, [si-2]", "8b 44 fe"],
    ["mov ax, [bp-2]", "8b 46 fe"],
    ["mov ax, [bx+si+3]", "8b 40 03"],
  ]);
});

test("segment override prefixes (redundant ones omitted)", () => {
  each([
    ["mov es:[di], ax", "26 89 05"],
    ["mov ax, ss:[bx]", "36 8b 07"],
    ["mov ax, ds:[bp]", "3e 8b 46 00"],
    ["mov ax, ss:[bp]", "8b 46 00"],
    ["mov ax, ds:[bx]", "8b 07"],
    ["mov al, cs:[1234h]", "2e a0 34 12"],
    ["mov al, es:[bx+si]", "26 8a 00"],
    ["org 100h\nmov al, cs:v\nv db 0", "2e a0 04 01 00"],
  ]);
});

test("variables give the operand size and address", () => {
  const src = ["org 100h", "mov al, b", "mov ax, w", "mov b, al", "mov w, 1", "mov b, 2", "b db 0", "w dw 0"].join("\n");
  assert.equal(bytes(src), "a0 14 01 a1 15 01 a2 14 01 c7 06 15 01 01 00 c6 06 14 01 02 00 00 00");
  assert.match(err("org 100h\nmov ax, b\nb db 0"), /operand size mismatch/);
  assert.equal(bytes("org 100h\nmov ax, word ptr b\nb db 0, 0"), "a1 03 01 00 00");
  const r = assemble(["org 100h", "mov al, t[bx]", "mov al, t[bx+si]", "mov al, [bx+t]", "t db 5"].join("\n"));
  assert.equal(hex(r.image), "8a 87 0c 01 8a 80 0c 01 8a 87 0c 01 05");
  assert.equal(r.labels.t, 0x10c);
});

test("address register errors", () => {
  assert.match(err("mov ax, [ax]"), /only bx, bp, si and di can address memory, not ax/);
  assert.match(err("mov ax, [bx+bp]"), /only one base register/);
  assert.match(err("mov ax, [si+di]"), /only one index register/);
  assert.match(err("mov ax, bx+1"), /register bx cannot be used in an expression/);
  assert.match(err("mov ax, [bx"), /expected '\]'/);
});

// ---------------------------------------------------------------- ALU group

test("add/or/adc/sbb/and/sub/xor/cmp encodings and shortest forms", () => {
  each([
    ["add ax, 5", "05 05 00"],
    ["add ax, 1234h", "05 34 12"],
    ["add al, 5", "04 05"],
    ["add bx, 5", "83 c3 05"],
    ["add bx, -1", "83 c3 ff"],
    ["add bx, 0FFFFh", "83 c3 ff"],
    ["add bx, 200", "81 c3 c8 00"],
    ["add bl, 5", "80 c3 05"],
    ["sub cx, 1", "83 e9 01"],
    ["cmp dx, 100h", "81 fa 00 01"],
    ["and al, 0Fh", "24 0f"],
    ["or ax, 8000h", "0d 00 80"],
    ["xor bx, bx", "31 db"],
    ["adc ax, bx", "11 d8"],
    ["sbb al, [si]", "1a 04"],
    ["cmp [di], cl", "38 0d"],
    ["add byte ptr [bx], 1", "80 07 01"],
    ["add word ptr [bx], 1", "83 07 01"],
    ["add word ptr [bx], 300", "81 07 2c 01"],
    ["cmp ax, [bx+si]", "3b 00"],
    ["sub [bx+2], dx", "29 57 02"],
    ["cmp al, 'z'+1", "3c 7b"],
  ]);
  assert.match(err("add [bx], 1"), /operand size unknown/);
  assert.match(err("add ax, cs"), /cannot use segment register cs/);
});

test("inc/dec/neg/not/mul/imul/div/idiv", () => {
  each([
    ["inc ax", "40"],
    ["inc di", "47"],
    ["dec cx", "49"],
    ["inc al", "fe c0"],
    ["dec bl", "fe cb"],
    ["inc byte ptr [bx]", "fe 07"],
    ["dec word ptr [si]", "ff 0c"],
    ["neg al", "f6 d8"],
    ["not ax", "f7 d0"],
    ["mul bl", "f6 e3"],
    ["imul cx", "f7 e9"],
    ["div word ptr [si]", "f7 34"],
    ["idiv byte ptr [bx+1]", "f6 7f 01"],
  ]);
  assert.match(err("inc [bx]"), /operand size unknown/);
  assert.match(err("mul [bx]"), /operand size unknown/);
});

test("shifts and rotates: count must be 1 or CL", () => {
  each([
    ["shl ax, 1", "d1 e0"],
    ["sal ax, 1", "d1 e0"],
    ["shr bl, cl", "d2 eb"],
    ["sar word ptr [bx], 1", "d1 3f"],
    ["rol al, 1", "d0 c0"],
    ["ror ax, cl", "d3 c8"],
    ["rcl dx, 1", "d1 d2"],
    ["rcr cl, cl", "d2 d9"],
    ["shl ax", "d1 e0"],
  ]);
  assert.match(err("shl ax, 3"), /^8086: shift count must be 1 or CL/);
  assert.match(err("shr byte ptr [bx], 2"), /^8086: shift count must be 1 or CL/);
  assert.match(err("shl [bx], 1"), /operand size unknown/);
});

test("test, xchg, push, pop", () => {
  each([
    ["test al, 1", "a8 01"],
    ["test ax, 1", "a9 01 00"],
    ["test bl, 1", "f6 c3 01"],
    ["test word ptr [bx], 1", "f7 07 01 00"],
    ["test al, bl", "84 d8"],
    ["test [bx], al", "84 07"],
    ["test al, [bx]", "84 07"],
    ["xchg ax, bx", "93"],
    ["xchg bx, ax", "93"],
    ["xchg ax, ax", "90"],
    ["xchg bl, cl", "86 cb"],
    ["xchg cx, dx", "87 d1"],
    ["xchg [bx], ax", "87 07"],
    ["xchg al, [si]", "86 04"],
    ["push ax", "50"],
    ["push bp", "55"],
    ["pop di", "5f"],
    ["push es", "06"],
    ["push cs", "0e"],
    ["push ss", "16"],
    ["push ds", "1e"],
    ["pop es", "07"],
    ["pop ss", "17"],
    ["pop ds", "1f"],
    ["push word ptr [bx]", "ff 37"],
    ["push [bx]", "ff 37"],
    ["pop [si]", "8f 04"],
  ]);
  assert.match(err("pop cs"), /pop cs is not allowed/);
  assert.match(err("push 5"), /8086 has no push immediate/);
  assert.match(err("push al"), /needs a 16-bit operand/);
});

test("lea, lds, les, in, out, int, ret and no-operand instructions", () => {
  each([
    ["lea bx, [si+2]", "8d 5c 02"],
    ["lea ax, [bx+si]", "8d 00"],
    ["org 100h\nlea dx, m\nm db 0", "8d 16 04 01 00"],
    ["lds si, [bx]", "c5 37"],
    ["les di, [bp+4]", "c4 7e 04"],
    ["les di, dword ptr [bx]", "c4 3f"],
    ["in al, 60h", "e4 60"],
    ["in ax, dx", "ed"],
    ["in al, dx", "ec"],
    ["out 20h, al", "e6 20"],
    ["out dx, ax", "ef"],
    ["int 21h", "cd 21"],
    ["int 3", "cc"],
    ["into", "ce"],
    ["iret", "cf"],
    ["ret", "c3"],
    ["ret 4", "c2 04 00"],
    ["retn", "c3"],
    ["retf", "cb"],
    ["retf 2", "ca 02 00"],
    ["nop", "90"],
    ["hlt", "f4"],
    ["cld\nstd\ncli\nsti\nclc\nstc\ncmc", "fc fd fa fb f8 f9 f5"],
    ["cbw\ncwd\nlahf\nsahf\npushf\npopf\nxlat\nwait", "98 99 9f 9e 9c 9d d7 9b"],
    ["aaa\naas\naam\naad\ndaa\ndas", "37 3f d4 0a d5 0a 27 2f"],
  ]);
  assert.match(err("in bl, 60h"), /in needs al or ax/);
  assert.match(err("int 300"), /must be 0..255/);
});

test("string instructions with rep/repe/repne and lock", () => {
  each([
    ["movsb\nmovsw\ncmpsb\ncmpsw\nstosb\nstosw\nlodsb\nlodsw\nscasb\nscasw", "a4 a5 a6 a7 aa ab ac ad ae af"],
    ["rep movsb", "f3 a4"],
    ["rep stosw", "f3 ab"],
    ["repe cmpsb", "f3 a6"],
    ["repz cmpsw", "f3 a7"],
    ["repne scasb", "f2 ae"],
    ["repnz scasw", "f2 af"],
    ["lock xchg [bx], ax", "f0 87 07"],
    ["lock inc word ptr [si]", "f0 ff 04"],
    ["movs byte ptr es:[di], byte ptr [si]", "a4"],
    ["movs byte ptr es:[di], byte ptr cs:[si]", "2e a4"],
    ["stos word ptr es:[di]", "ab"],
    ["rep movs word ptr es:[di], word ptr [si]", "f3 a5"],
  ]);
  assert.match(err("movs es:[di], [si]"), /operand size unknown/);
});

// ---------------------------------------------------------------- jumps and calls

test("jmp/call/jcc/loop/jcxz forms", () => {
  const src = [
    "org 100h",
    "start: nop",
    "jmp start",
    "jmp short start",
    "jmp near ptr start",
    "call start",
    "jz start",
    "jmp fwd",
    "nop",
    "fwd: nop",
    "loop start",
    "jcxz fwd",
    "jmp bx",
    "jmp [bx]",
    "jmp word ptr [bx]",
    "jmp dword ptr [bx]",
    "call [bx]",
    "call word ptr [si+2]",
    "call dword ptr [bx]",
    "call far ptr 1234h:5678h",
    "jmp far ptr 1234h:5678h",
    "jmp 1234h:5678h",
    "call bx",
  ].join("\n");
  assert.equal(
    bytes(src),
    "90 eb fd eb fb e9 f8 ff e8 f5 ff 74 f3 eb 01 90 90 e2 ed e3 fb ff e3 ff 27 ff 27 ff 2f ff 17 ff 54 02 ff 1f " +
      "9a 78 56 34 12 ea 78 56 34 12 ea 78 56 34 12 ff d3",
  );
});

test("every conditional jump opcode and its aliases", () => {
  const names: [string, number][] = [
    ["jo", 0x70], ["jno", 0x71], ["jb", 0x72], ["jnae", 0x72], ["jc", 0x72], ["jnb", 0x73], ["jae", 0x73], ["jnc", 0x73],
    ["je", 0x74], ["jz", 0x74], ["jne", 0x75], ["jnz", 0x75], ["jbe", 0x76], ["jna", 0x76], ["ja", 0x77], ["jnbe", 0x77],
    ["js", 0x78], ["jns", 0x79], ["jp", 0x7a], ["jpe", 0x7a], ["jnp", 0x7b], ["jpo", 0x7b], ["jl", 0x7c], ["jnge", 0x7c],
    ["jge", 0x7d], ["jnl", 0x7d], ["jle", 0x7e], ["jng", 0x7e], ["jg", 0x7f], ["jnle", 0x7f],
    ["loopne", 0xe0], ["loopnz", 0xe0], ["loope", 0xe1], ["loopz", 0xe1], ["loop", 0xe2], ["jcxz", 0xe3],
  ];
  for (const [name, opc] of names) {
    assert.equal(bytes(`${name} $`), hex([opc, 0xfe]), name);
  }
});

test("jump relaxation: forward jmp widens to near", () => {
  const r = assemble("org 100h\njmp far_label\ndb 200 dup(0)\nfar_label: nop");
  assert.equal(r.ok, true);
  assert.equal(r.image.length, 204);
  assert.equal(hex(r.image.subarray(0, 3)), "e9 c8 00");
  assert.equal(r.labels.far_label, 0x1cb);
  assert.deepEqual(r.lines[0], { line: 2, addr: 0, bytes: [0xe9, 0xc8, 0x00] });
});

test("jump relaxation: backward jmp uses near when short does not fit", () => {
  const r = assemble("org 100h\nback: nop\ndb 200 dup(0)\njmp back");
  assert.equal(r.ok, true);
  assert.equal(hex(r.image.subarray(201)), "e9 34 ff");
});

test("jump relaxation: short boundary at +127 and chained widening", () => {
  assert.equal(bytes("jmp l\ndb 127 dup(0)\nl: nop").slice(0, 5), "eb 7f");
  assert.equal(bytes("jmp l\ndb 128 dup(0)\nl: nop").slice(0, 8), "e9 80 00");
  const r = assemble("org 100h\njmp a\njmp b\ndb 125 dup(0)\na: nop\ndb 2 dup(0)\nb: nop");
  assert.equal(r.ok, true);
  assert.equal(hex(r.image.subarray(0, 6)), "e9 80 00 e9 80 00");
  assert.equal(r.labels.a, 0x183);
  assert.equal(r.labels.b, 0x186);
});

test("Jcc too far is rewritten as inverted short jump over a near jmp", () => {
  const r = assemble("org 100h\njz far_label\ndb 200 dup(0)\nfar_label: nop");
  assert.equal(r.ok, true);
  assert.equal(r.image.length, 206);
  assert.deepEqual(r.lines[0], { line: 2, addr: 0, bytes: [0x75, 0x03, 0xe9, 0xc8, 0x00] });
  assert.equal(r.labels.far_label, 0x1cd);
  const back = assemble("org 100h\nback: nop\ndb 200 dup(0)\nja back");
  assert.equal(back.ok, true);
  assert.equal(hex(back.image.subarray(201)), "76 03 e9 32 ff");
});

test("jump range errors", () => {
  assert.match(err("jmp short l\ndb 200 dup(0)\nl: nop"), /'jmp short' target is out of range for a short jump \(displacement 200; must be -128\.\.127\)/);
  assert.match(err("jz short l\ndb 200 dup(0)\nl: nop"), /'jz' target is out of range for a short jump/);
  assert.match(err("loop l\ndb 200 dup(0)\nl: nop"), /'loop' target is out of range for a short jump/);
  assert.match(err("jcxz l\ndb 200 dup(0)\nl: nop"), /'jcxz' target is out of range/);
  assert.match(err("jz ax"), /'jz' needs a label/);
  assert.match(err("call short l\nl: nop"), /call has no short form/);
});

test("far jumps and calls to labels get a segment fixup", () => {
  const r = assemble("org 100h\njmp far ptr l\nl: nop");
  assert.equal(r.ok, true);
  assert.equal(hex(r.image), "ea 05 01 00 00 90");
  assert.deepEqual(r.fixups, [{ offset: 3, kind: "codeSeg" }]);
});

// ---------------------------------------------------------------- proc / endp

test("proc near/far sizes ret and calls", () => {
  const r = assemble("org 100h\nf proc far\nret\nf endp\ng proc\nret\ng endp\ncall f\ncall near ptr f\ncall g");
  assert.equal(r.ok, true);
  assert.equal(hex(r.image), "cb c3 9a 00 01 00 00 e8 f6 ff e8 f4 ff");
  assert.deepEqual(r.fixups, [{ offset: 5, kind: "codeSeg" }]);
  assert.equal(r.labels.f, 0x100);
  assert.equal(r.labels.g, 0x101);
  assert.match(err("ret\nx endp"), /endp without a matching proc/);
});

// ---------------------------------------------------------------- data directives

test("db/dw/dd with lists, strings, ?, negative values", () => {
  each([
    ["db 1, 2, 3", "01 02 03"],
    ["db 'AB', 0Dh, 0Ah, '$'", "41 42 0d 0a 24"],
    ["db \"it's\"", "69 74 27 73"],
    ["db 'it''s'", "69 74 27 73"],
    ["db ?", "00"],
    ["db -1", "ff"],
    ["db ';'", "3b"],
    ["dw 1234h", "34 12"],
    ["dw 'ab'", "62 61"],
    ["dw 'a'", "61 00"],
    ["dw ?", "00 00"],
    ["dw -2", "fe ff"],
    ["dw 1, 2", "01 00 02 00"],
    ["dd 12345678h", "78 56 34 12"],
    ["dd ?", "00 00 00 00"],
    ["dd -1", "ff ff ff ff"],
    ["x db 1\ny dw 2", "01 02 00"],
  ]);
  assert.match(err("db 256"), /value 256 does not fit in a byte/);
  assert.match(err("dw 70000"), /value 70000 does not fit in a word/);
  assert.match(err("dw 'abc'"), /too long for a numeric value/);
  assert.match(err("db"), /expected data values/);
  assert.match(err("db 1,,2"), /expected a value between the commas/);
});

test("dup, nested dup, length and size", () => {
  each([
    ["db 3 dup(0)", "00 00 00"],
    ["db 2 dup(1, 2)", "01 02 01 02"],
    ["db 2 dup(1, 2 dup(7))", "01 07 07 01 07 07"],
    ["db 3 dup(1, 2 dup(7))", "01 07 07 01 07 07 01 07 07"],
    ["dw 2 dup(?)", "00 00 00 00"],
    ["db 3 dup('ab')", "61 62 61 62 61 62"],
    ["db 0 dup(1)", ""],
    ["n equ 2\ndb n dup(n)", "02 02"],
    ["buf db 40, 0, 40 dup(?)", "28 00 " + "00 ".repeat(39) + "00"],
    ["x db 1, 2, 3\nmov cx, length x\nmov dx, size x", "01 02 03 b9 03 00 ba 03 00"],
    ["y dw 4 dup(0)\nmov cx, length y\nmov dx, size y", "00 00 00 00 00 00 00 00 b9 04 00 ba 08 00"],
  ]);
  assert.match(err("db 2 dup 1"), /'dup' needs its values in parentheses/);
});

test("dd label is a far pointer with a segment fixup", () => {
  const r = assemble("org 100h\np dd lbl\nlbl: nop");
  assert.equal(r.ok, true);
  assert.equal(hex(r.image), "04 01 00 00 90");
  assert.deepEqual(r.fixups, [{ offset: 2, kind: "codeSeg" }]);
});

test("equ, =, $, offset and expressions", () => {
  each([
    ["org 100h\nmsg db 'Hola'\nlen equ $ - msg\nmov cx, len", "48 6f 6c 61 b9 04 00"],
    ["x = 1\nmov al, x\nx = 2\nmov al, x", "b0 01 b0 02"],
    ["mov al, k\nk equ 7", "b0 07"],
    ["mov al, 'A'", "b0 41"],
    ["mov ax, (2+3)*4", "b8 14 00"],
    ["mov ax, 10/3", "b8 03 00"],
    ["mov ax, 10 mod 3", "b8 01 00"],
    ["mov al, low 1234h", "b0 34"],
    ["mov al, high 1234h", "b0 12"],
    ["mov ax, not 0", "b8 ff ff"],
    ["mov ax, -(1+1)", "b8 fe ff"],
    ["jmp $", "eb fe"],
    ["org 100h\nmov dx, offset msg + 2\nmsg db 'abc'", "ba 05 01 61 62 63"],
    ["org 100h\nmov dx, offset msg\nmsg db 'abc'", "ba 03 01 61 62 63"],
    ["org 100h\nmov bx, offset t\nmov al, [bx+1]\nt db 1, 2", "bb 06 01 8a 47 01 01 02"],
    ["org 100h\ndw msg\ndw offset msg\nmsg db 0", "04 01 04 01 00"],
  ]);
  assert.match(err("mov ax, 1/0"), /division by zero/);
  assert.match(err("mov ax, nope"), /undefined symbol 'nope'/);
});

test("number formats", () => {
  each([
    ["mov ax, 10", "b8 0a 00"],
    ["mov ax, 0Ah", "b8 0a 00"],
    ["mov ax, 0ah", "b8 0a 00"],
    ["mov ax, 1010b", "b8 0a 00"],
    ["mov ax, 12d", "b8 0c 00"],
    ["mov ax, 0FFFFh", "b8 ff ff"],
    ["mov ax, 0BEEFh", "b8 ef be"],
    ["mov ax, 17o", "b8 0f 00"],
    ["mov al, 11b", "b0 03"],
    ["mov al, 1Bh", "b0 1b"],
  ]);
  assert.match(err("mov ax, 0x10"), /invalid number '0x10'; use the h suffix for hexadecimal \(010h\)/);
  assert.match(err("mov ax, 12ab"), /invalid number '12ab'/);
  assert.match(err("mov ax, 0A h"), /invalid number '0A'/);
  assert.match(err("db 'abc"), /unterminated string/);
});

// ---------------------------------------------------------------- syntax odds and ends

test("case insensitivity, comments, labels on the same line, label forms", () => {
  each([
    ["MOV AX, BX", "89 d8"],
    ["org 100h\nMsg DB 'x'\nmov dx, OFFSET MSG", "78 ba 00 01"],
    ["mov ax, 1 ; comment ; more", "b8 01 00"],
    ["start: mov ax, 1", "b8 01 00"],
    ["a: b: nop", "90"],
    ["a: db 1\njmp a", "01 eb fd"],
    ["a db 1\nb: db 2", "01 02"],
    ["  ; only a comment\n\n\tnop\n", "90"],
    ["nop\nend\ngarbage here", "90"],
    ["assume cs:code, ds:data\n.8086\ntitle demo\nnop", "90"],
    ["db 1\neven\ndb 2", "01 90 02"],
    ["v label byte\ndb 1\nmov al, v", "01 a0 00 01"],
  ]);
  const r = assemble("A: nop\njmp a");
  assert.equal(r.ok, true);
  assert.deepEqual(r.labels, { A: 0x100 });
});

test("errors: one per line, first wins, assembling continues", () => {
  const r = assemble("mov ax, bx\nfoo ax, 1\nmov ax, 1\nmov [bx], nope\nnop");
  assert.equal(r.ok, false);
  assert.deepEqual(
    r.errors.map((e) => [e.line, e.message]),
    [
      [2, "unknown instruction or directive 'foo'"],
      [4, "undefined symbol 'nope'"],
    ],
  );
  assert.equal(r.errors[0].col, 1);
  assert.equal(hex(r.image), "89 d8 b8 01 00 90");
});

test("miscellaneous error messages", () => {
  assert.match(err("a: nop\na: nop"), /duplicate symbol 'a'/);
  assert.match(err("ax: nop"), /'ax' is a reserved word/);
  assert.match(err("nop\norg 200h"), /org must come before any code or data/);
  assert.match(err(".model medium"), /only .model small and .model tiny are supported, not 'medium'/);
  assert.match(err(".model small\norg 100h"), /org is only supported in COM programs/);
  assert.match(err(".286"), /only 8086 instructions are supported/);
  assert.match(err("include io.inc"), /include is not supported/);
  assert.match(err("code segment"), /'segment' is not supported/);
  assert.match(err("mov ax, byte ptr 5 + bx"), /register bx cannot be used in an expression/);
  assert.match(err("mov ax, [bx] + bx"), /register bx cannot be used in an expression/);
  assert.match(err("db 1 2"), /unexpected '2' in data value/);
  assert.match(err("mov ax, ]"), /expected a number, label or '\(' but found '\]'/);
  assert.match(err("mov ax,"), /missing operand/);
  assert.match(err("mov es:ax, 1"), /segment override cannot be applied to register ax/);
  assert.match(err("inc"), /'inc' expects 1 operand, got 0/);
  assert.match(err("end nope"), /undefined symbol 'nope'/);
  assert.match(err("end 5"), /'end' expects the entry label/);
  assert.match(err("mov ax, seg 5"), /'seg' needs a label or variable/);
  assert.match(err("mov al, 5 ? 1"), /unexpected '\?' in operand/);
  assert.match(err("mov ax, byte ptr bx"), /bx is a word register; 'byte ptr' does not apply/);
});

// ---------------------------------------------------------------- programs and layout

test("hola mundo COM program", () => {
  const src = ["org 100h", "mov ah, 9", "mov dx, offset msg", "int 21h", "ret", "msg db 'Hola$'"].join("\n");
  const r = assemble(src);
  assert.equal(r.ok, true);
  assert.equal(hex(r.image), "b4 09 ba 08 01 cd 21 c3 48 6f 6c 61 24");
  assert.equal(r.model, "com");
  assert.equal(r.origin, 0x100);
  assert.deepEqual(r.entry, { cs: 0, ip: 0x100, ds: 0, ss: 0, sp: 0xfffe });
  assert.deepEqual(r.labels, { msg: 0x108 });
  assert.deepEqual(r.fixups, []);
  assert.deepEqual(
    r.lines.map((l) => [l.line, l.addr, hex(l.bytes)]),
    [
      [2, 0, "b4 09"],
      [3, 2, "ba 08 01"],
      [4, 5, "cd 21"],
      [5, 7, "c3"],
      [6, 8, "48 6f 6c 61 24"],
    ],
  );
});

test("COM defaults: origin 100h without org, entry from end, @data is the code segment", () => {
  const r = assemble("nop\nstart: nop\nmov ax, @data\nend start");
  assert.equal(r.ok, true);
  assert.equal(r.origin, 0x100);
  assert.equal(r.entry.ip, 0x101);
  assert.equal(hex(r.image), "90 90 b8 00 00");
  assert.deepEqual(r.fixups, [{ offset: 3, kind: "codeSeg" }]);
  const t = assemble(".model tiny\n.code\norg 100h\nnop\nend");
  assert.equal(t.model, "com");
  assert.equal(t.origin, 0x100);
  const z = assemble("org 0\nnop");
  assert.equal(z.origin, 0);
  assert.equal(z.entry.ip, 0);
});

test(".model small layout with @data fixup, .stack, .data/.code", () => {
  const src = [
    ".model small",
    ".stack 100h",
    ".data",
    "msg db 'Hi$'",
    "num dw 5",
    ".code",
    "main proc",
    "  mov ax, @data",
    "  mov ds, ax",
    "  mov ah, 9",
    "  int 21h",
    "  ret",
    "main endp",
    "end main",
  ].join("\n");
  const r = assemble(src);
  assert.equal(r.ok, true);
  assert.equal(r.model, "small");
  assert.equal(r.origin, 0);
  assert.equal(hex(r.image), "b8 01 00 8e d8 b4 09 cd 21 c3 00 00 00 00 00 00 48 69 24 05 00");
  assert.deepEqual(r.fixups, [{ offset: 1, kind: "dataSeg" }]);
  assert.deepEqual(r.entry, { cs: 0, ip: 0, ds: 0, ss: 2, sp: 0x100 });
  assert.deepEqual(r.labels, { msg: 0, num: 3, main: 0 });
  assert.deepEqual(
    r.lines.map((l) => [l.line, l.addr]),
    [[4, 16], [5, 19], [8, 0], [9, 3], [10, 5], [11, 7], [12, 9]],
  );
});

test(".model small: data addressing, seg, @stack, default stack, entry label", () => {
  const src = [
    ".model small",
    ".data",
    "tbl dw 1, 2, 3",
    "b db 7",
    ".code",
    "start:",
    "mov ax, seg tbl",
    "mov bx, @stack",
    "mov cx, @code",
    "mov ax, tbl",
    "mov ax, tbl[si]",
    "mov al, b",
    "end start",
  ].join("\n");
  const r = assemble(src);
  assert.equal(r.ok, true);
  // code: 3+3+3+3+2+3 = 17 bytes -> data para 2, data 7 bytes -> stack para 3
  assert.equal(hex(r.image.subarray(0, 17)), "b8 02 00 bb 03 00 b9 00 00 a1 00 00 8b 04 a0 06 00");
  assert.equal(hex(r.image.subarray(32)), "01 00 02 00 03 00 07");
  assert.deepEqual(r.fixups, [
    { offset: 1, kind: "dataSeg" },
    { offset: 4, kind: "stackSeg" },
    { offset: 7, kind: "codeSeg" },
  ]);
  assert.deepEqual(r.entry, { cs: 0, ip: 0, ds: 0, ss: 3, sp: 256 });
});

test(".startup and .exit expansions", () => {
  const r = assemble(".model small\n.data\nx db 1\n.code\n.startup\n.exit\nend");
  assert.equal(r.ok, true);
  assert.equal(hex(r.image.subarray(0, 9)), "b8 01 00 8e d8 b4 4c cd 21");
  assert.deepEqual(r.fixups, [{ offset: 1, kind: "dataSeg" }]);
  assert.equal(bytes(".model small\n.code\n.exit 1\nend"), "b8 01 4c cd 21");
  assert.equal(bytes("org 100h\n.exit"), "b4 4c cd 21");
});

test("small-model program with a far jump into the data segment is rejected as entry", () => {
  assert.match(err(".model small\n.data\nx db 0\n.code\nnop\nend x"), /'end' expects the entry label/);
});

// ---------------------------------------------------------------- load()

interface FakeState {
  ax: number; bx: number; cx: number; dx: number; si: number; di: number; bp: number; sp: number;
  ip: number; cs: number; ds: number; es: number; ss: number; flags: number; halted: boolean;
}

function fakeCpu() {
  const fake = {
    mem: new Uint8Array(0x100000),
    state: {
      ax: 0, bx: 0, cx: 0, dx: 0, si: 0, di: 0, bp: 0, sp: 0, ip: 0, cs: 0, ds: 0, es: 0, ss: 0,
      flags: 0xf002, halted: true,
    } as FakeState,
    pushes: [] as number[],
    linear(seg: number, off: number): number {
      return ((seg << 4) + (off & 0xffff)) & 0xfffff;
    },
    writeByte(addr: number, v: number): void {
      this.mem[addr & 0xfffff] = v & 0xff;
    },
    push(v: number): void {
      this.pushes.push(v);
      this.state.sp = (this.state.sp - 2) & 0xffff;
      const a = this.linear(this.state.ss, this.state.sp);
      this.mem[a] = v & 0xff;
      this.mem[a + 1] = (v >> 8) & 0xff;
    },
  };
  return fake;
}

const asCpu = (f: ReturnType<typeof fakeCpu>): Cpu => f as unknown as Cpu;

test("load COM: image at CS:100h, int 20h at CS:0, segments equal, 0 pushed", () => {
  const r: AsmResult = assemble("org 100h\nmov ah, 9\nret");
  const cpu = fakeCpu();
  load(asCpu(cpu), r);
  assert.equal(hex(cpu.mem.subarray(0x10100, 0x10103)), "b4 09 c3");
  assert.equal(hex(cpu.mem.subarray(0x10000, 0x10002)), "cd 20");
  const s = cpu.state;
  assert.deepEqual([s.cs, s.ds, s.es, s.ss, s.ip], [0x1000, 0x1000, 0x1000, 0x1000, 0x100]);
  assert.equal(s.sp, 0xfffc);
  assert.deepEqual(cpu.pushes, [0]);
  assert.equal(hex(cpu.mem.subarray(0x1fffc, 0x1fffe)), "00 00");
  assert.equal(s.halted, false);
});

test("load small: fixups patched with baseSeg, SS/SP after the data", () => {
  const r = assemble(".model small\n.stack 200h\n.data\nx db 1, 2\n.code\nmov ax, @data\nmov ds, ax\nend");
  assert.equal(r.ok, true);
  const cpu = fakeCpu();
  load(asCpu(cpu), r, 0x2000);
  // code: b8 01 00 8e d8 (5 bytes) -> data para 1 -> patched to 2001h
  assert.equal(hex(cpu.mem.subarray(0x20000, 0x20005)), "b8 01 20 8e d8");
  assert.equal(hex(cpu.mem.subarray(0x20010, 0x20012)), "01 02");
  const s = cpu.state;
  assert.deepEqual([s.cs, s.ds, s.es, s.ss, s.sp, s.ip], [0x2000, 0x2000, 0x2000, 0x2002, 0x200, 0]);
  assert.deepEqual(cpu.pushes, []);
  // the result itself is left unpatched
  assert.equal(hex(r.image.subarray(0, 3)), "b8 01 00");
});

// ---------------------------------------------------------------- diagnostics: columns

test("errors carry the column of the offending token", () => {
  // lexer: unexpected character
  const lex = assemble("    mov ax, 1 # 2");
  assert.deepEqual(lex.errors.map((e) => [e.line, e.col]), [[1, 15]]);
  assert.match(lex.errors[0].message, /unexpected character '#'/);
  // parser: unknown instruction after a label
  const parse = assemble("start:  movv ax, 1");
  assert.deepEqual(parse.errors.map((e) => [e.line, e.col]), [[1, 9]]);
  assert.match(parse.errors[0].message, /unknown instruction or directive 'movv'/);
  // operand: undefined symbol points at the symbol, not the mnemonic
  const sym = assemble("  mov dx, offset nope");
  assert.deepEqual(sym.errors.map((e) => [e.line, e.col]), [[1, 18]]);
  assert.match(sym.errors[0].message, /undefined symbol 'nope'/);
  // encoder: errors without a token fall back to the mnemonic column
  const enc = assemble("  mov ax, bl");
  assert.deepEqual(enc.errors.map((e) => [e.line, e.col]), [[1, 3]]);
  assert.match(enc.errors[0].message, /operand size mismatch/);
  // operand expression errors fall back to the operand's first token
  const expr = assemble("mov ax, bx+1");
  assert.equal(expr.errors[0].col, 9);
  // data values keep the column of the value
  const dat = assemble("x db 1, 300");
  assert.equal(dat.errors[0].col, 9);
  // a clean program has no errors and no warnings
  const ok = assemble("org 100h\nmov ah, 4Ch\nint 21h");
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.warnings, []);
});

// ---------------------------------------------------------------- diagnostics: warnings

const warnings = (src: string): [number, number | undefined, string][] => {
  const r = assemble(src);
  assert.deepEqual(r.errors, [], `unexpected errors for ${JSON.stringify(src)}`);
  return r.warnings.map((w) => [w.line, w.col, w.message]);
};

test("warning: label defined but never referenced (entry and end labels exempt)", () => {
  assert.deepEqual(warnings("org 100h\ninicio:\n  nop\n  unused:\n  nop\nfin: ret\njmp fin"), [
    [4, 3, "label 'unused' is defined but never referenced"],
  ]);
  // the entry label named in `end` and a label at the entry address are fine
  assert.deepEqual(warnings(".model small\n.code\nmain proc\n  mov ax, @data\n  mov ds, ax\n  .exit\nmain endp\nend main"), []);
  assert.deepEqual(warnings("org 100h\nstart: ret"), []);
  // a proc that nobody calls is reported too
  assert.deepEqual(warnings("org 100h\nret\nf proc\nret\nf endp"), [[3, 1, "label 'f' is defined but never referenced"]]);
  // a reference before the definition counts
  assert.deepEqual(warnings("org 100h\njmp l\nnop\nl: ret"), []);
});

test("warning: jmp/call/jcc whose target is a db/dw/dd line", () => {
  // a dw target assembles as an indirect jump through the variable: legal, almost never intended
  assert.deepEqual(warnings("org 100h\njmp tbl\ntbl dw 0"), [[2, 5, "'jmp' target 'tbl' is data (db/dw/dd), not code"]]);
  assert.deepEqual(warnings("org 100h\ncall tbl\nret\ntbl dw 0"), [[2, 6, "'call' target 'tbl' is data (db/dw/dd), not code"]]);
  // db and jcc targets are errors already; the warning still names the variable
  const r = assemble("org 100h\njmp msg\njz v\nmsg db 'x$'\nv dd 0");
  assert.equal(r.ok, false);
  assert.deepEqual(r.warnings.map((w) => w.message), [
    "'jmp' target 'msg' is data (db/dw/dd), not code",
    "'jz' target 'v' is data (db/dw/dd), not code",
  ]);
  assert.deepEqual(warnings("org 100h\nl: jmp l"), []);
});

test("warning: ret outside any proc in .model small", () => {
  assert.deepEqual(warnings(".model small\n.code\nmov ax, @data\nmov ds, ax\nret\nend"), [
    [5, 1, "'ret' outside any proc: in .model small the program should end with .exit or int 21h (AH=4Ch)"],
  ]);
  // COM programs return to DOS with ret: no warning
  assert.deepEqual(warnings("org 100h\nret"), []);
  assert.deepEqual(warnings(".model small\n.code\n.startup\nf proc\nret\nf endp\ncall f\n.exit\nend"), []);
});

test("warning: proc without ret reaching endp (entry proc exempt)", () => {
  assert.deepEqual(warnings(".model small\n.code\n.startup\nf proc\n  nop\nf endp\ncall f\n.exit\nend"), [
    [4, 1, "proc 'f' has no ret before endp; a call to it would run past its end"],
  ]);
  // the entry proc (named in end) ends through DOS, not ret
  assert.deepEqual(warnings(".model small\n.code\nmain proc\n.startup\nmov ah, 4Ch\nint 21h\nmain endp\nend main"), []);
  // .exit inside a proc counts as leaving it
  assert.deepEqual(warnings(".model small\n.code\n.startup\nf proc\n.exit\nf endp\ncall f\nend"), []);
  assert.deepEqual(warnings("org 100h\ncall f\nret\nf proc far\nret\nf endp"), []);
});

test("warning: .model small program never loads DS", () => {
  assert.deepEqual(warnings(".model small\n.data\nx db 1\n.code\nmov al, x\n.exit\nend"), [
    [1, 1, "the program never loads DS; in .model small put mov ax, @data / mov ds, ax before using the data"],
  ]);
  assert.deepEqual(warnings("  .model small\n.code\n.exit\nend").map((w) => w[1]), [3]);
  assert.deepEqual(warnings(".model small\n.code\nmov ax, @data\nmov ds, ax\n.exit\nend"), []);
  assert.deepEqual(warnings(".model small\n.code\npush cs\npop ds\n.exit\nend"), []);
  assert.deepEqual(warnings(".model small\n.code\n.startup\n.exit\nend"), []);
  assert.deepEqual(warnings(".model small\n.code\nlds si, dword ptr [bx]\n.exit\nend"), []);
  // COM: DS is already right
  assert.deepEqual(warnings("org 100h\nmov al, x\nret\nx db 1"), []);
});
