// Run: npx tsx --test src/lib/emu8086/help.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { FLAG } from "./cpu";
import { KNOWN_MNEMONICS, describeInstruction, explainFlagChange } from "./help";

const MNEMONICS = [
  "mov", "push", "pop", "xchg", "in", "out", "xlat", "lea", "lds", "les", "lahf", "sahf", "pushf", "popf",
  "add", "adc", "inc", "aaa", "daa", "sub", "sbb", "dec", "neg", "cmp", "aas", "das", "mul", "imul", "aam", "div", "idiv", "aad", "cbw", "cwd",
  "not", "and", "or", "xor", "test",
  "shl", "sal", "shr", "sar", "rol", "ror", "rcl", "rcr",
  "movsb", "movsw", "cmpsb", "cmpsw", "scasb", "scasw", "lodsb", "lodsw", "stosb", "stosw",
  "call", "ret", "retf", "jmp",
  "jo", "jno", "jb", "jc", "jnae", "jnb", "jae", "jnc", "jz", "je", "jnz", "jne", "jbe", "jna", "ja", "jnbe",
  "js", "jns", "jp", "jpe", "jnp", "jpo", "jl", "jnge", "jge", "jnl", "jle", "jng", "jg", "jnle", "jcxz",
  "loop", "loope", "loopz", "loopne", "loopnz",
  "int", "int3", "into", "iret",
  "clc", "cmc", "stc", "cld", "std", "cli", "sti",
  "hlt", "wait", "lock", "nop", "esc", "rep", "repe", "repz", "repne", "repnz",
];

test("every mnemonic resolves in both languages", () => {
  for (const m of MNEMONICS) {
    for (const lang of ["es", "en"] as const) {
      const d = describeInstruction(m, lang);
      assert.ok(d, `${m} (${lang}) missing`);
      assert.equal(d.mnemonic, m);
      assert.ok(d.summary.length > 10, `${m} summary too short`);
      assert.ok(d.flags.length > 0, `${m} flags empty`);
      assert.ok(!d.flags.includes("*"), `${m} flags token unreplaced: ${d.flags}`);
    }
  }
});

test("every table entry is covered by the list", () => {
  for (const m of KNOWN_MNEMONICS) assert.ok(MNEMONICS.includes(m), `${m} not in test list`);
});

test("operands, prefixes and jcc targets are stripped", () => {
  assert.equal(describeInstruction("mov ax, [bx+si+2]", "en")?.mnemonic, "mov");
  assert.equal(describeInstruction("jnz 0105", "es")?.mnemonic, "jnz");
  assert.equal(describeInstruction("loop 0100", "es")?.mnemonic, "loop");
  assert.equal(describeInstruction("rep movsb", "es")?.mnemonic, "movsb");
  assert.equal(describeInstruction("repne scasb", "en")?.mnemonic, "scasb");
  assert.equal(describeInstruction("es: lodsb", "en")?.mnemonic, "lodsb");
  assert.equal(describeInstruction("es: rep movsw", "es")?.mnemonic, "movsw");
  assert.equal(describeInstruction("lock xchg [bx], al", "en")?.mnemonic, "xchg");
  assert.equal(describeInstruction("cs: mov ax, [0010]", "en")?.mnemonic, "mov");
  assert.equal(describeInstruction("ret 0004", "es")?.mnemonic, "ret");
  assert.equal(describeInstruction("int 21", "es")?.mnemonic, "int");
  assert.equal(describeInstruction("shl byte ptr [bx], cl", "es")?.mnemonic, "shl");
});

test("prefix notes are appended to the summary", () => {
  assert.match(describeInstruction("rep movsb", "es")!.summary, /CX veces/);
  assert.match(describeInstruction("repe cmpsb", "en")!.summary, /ZF=1/);
  assert.match(describeInstruction("es: lodsb", "es")!.summary, /ES:/);
  assert.match(describeInstruction("lock xchg [bx], al", "en")!.summary, /lock/);
});

test("unknown text and data bytes give null", () => {
  assert.equal(describeInstruction("db 0F", "es"), null);
  assert.equal(describeInstruction("", "en"), null);
  assert.equal(describeInstruction("frobnicate ax", "en"), null);
});

test("flags are in Intel notation and localized", () => {
  assert.equal(describeInstruction("add ax, bx", "en")!.flags, "CF PF AF ZF SF OF");
  assert.equal(describeInstruction("mov ax, bx", "es")!.flags, "ninguna");
  assert.equal(describeInstruction("mov ax, bx", "en")!.flags, "none");
  assert.equal(describeInstruction("mul bx", "es")!.flags, "CF OF; el resto indefinido");
  assert.equal(describeInstruction("inc ax", "en")!.flags, "PF AF ZF SF OF");
  assert.equal(describeInstruction("cld", "en")!.flags, "DF");
});

const { CF, PF, AF, ZF, SF, TF, IF, DF, OF } = FLAG;
const BASE = 0xf002;

function explain(text: string, before: number, after: number, lang: "es" | "en" = "es"): string {
  const out = explainFlagChange(text, before, after, lang);
  assert.ok(out.length >= 1 && out.length <= 3, `${text}: ${out.length} sentences`);
  return out.join(" ");
}

test("flag-change explanations mention the right flags", () => {
  assert.match(explain("add ax, 1", BASE, BASE | OF | SF), /OF=1.*7FFFh/);
  assert.match(explain("add ax, 1", BASE, BASE | OF | SF), /SF=1.*negativo/);
  assert.match(explain("add ax, bx", BASE, BASE | CF), /CF=1.*acarreo/);
  assert.match(explain("sub ax, bx", BASE, BASE | CF, "en"), /CF=1.*borrow/);
  assert.match(explain("cmp al, 'q'", BASE, BASE | ZF), /ZF=1.*cmp resta sin guardar.*jz/);
  assert.match(explain("cmp al, 'q'", BASE | ZF, BASE, "en"), /ZF=0.*jnz/);
  assert.match(explain("xor ax, ax", BASE | CF | OF, BASE | ZF | PF), /ZF=1.*cero/);
  assert.match(explain("inc cx", BASE | CF, BASE | CF | ZF), /CF no cambia/);
  assert.match(explain("dec cx", BASE, BASE | ZF, "en"), /CF is untouched/);
  assert.match(explain("shl ax, 1", BASE, BASE | CF), /CF=1.*último bit/);
  assert.match(explain("shr ax, 1", BASE, BASE | CF, "en"), /CF=1.*last bit/);
  assert.match(explain("mul bx", BASE, BASE | CF | OF, "en"), /CF=1.*high half/);
  assert.match(explain("cld", BASE | DF, BASE), /DF=0.*cld/);
  assert.match(explain("std", BASE, BASE | DF, "en"), /DF=1.*std/);
  assert.match(explain("cli", BASE | IF, BASE), /IF=0.*cli/);
  assert.match(explain("sti", BASE, BASE | IF, "en"), /IF=1.*sti/);
  assert.match(explain("sahf", BASE, BASE | CF | ZF), /cargadas? desde AH/);
  assert.match(explain("popf", BASE, BASE | TF | AF, "en"), /loaded from the stack/);
  assert.match(explain("stc", BASE, BASE | CF), /CF=1.*stc/);
  assert.match(explain("daa", BASE, BASE | AF), /AF=1.*bit 3/);
  assert.match(explain("int 21", BASE | IF, BASE, "en"), /IF=0.*interrupt/);
  assert.match(explain("div bl", BASE, BASE | PF, "en"), /undefined/);
});

test("no change gives no sentences and at most three are returned", () => {
  assert.deepEqual(explainFlagChange("add ax, bx", BASE | CF, BASE | CF, "es"), []);
  assert.deepEqual(explainFlagChange("mov ax, bx", BASE, BASE, "en"), []);
  assert.equal(explainFlagChange("add ax, bx", BASE, BASE | CF | PF | AF | ZF | SF | OF, "es").length, 3);
});
