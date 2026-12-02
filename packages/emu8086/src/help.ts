// Student-facing help for the 8086 emulator: one-sentence descriptions of
// every mnemonic the disassembler can emit, and plain-language explanations
// of flag changes after a step. Pure data + string functions; no engine access.
import { FLAG } from "./cpu";

export type HelpLang = "es" | "en";

export interface InstructionHelp {
  mnemonic: string;
  summary: string;
  flags: string;
  example?: string;
}

/**
 * Flag field tokens:
 *   "*none"  -> "ninguna" / "none"
 *   "*all"   -> "CF PF AF ZF SF OF"
 *   "*undef" -> "el resto indefinido" / "rest undefined"
 */
interface Entry {
  es: string;
  en: string;
  f: string;
  ex?: string;
}

const ALL = "CF PF AF ZF SF OF";

const TABLE: Record<string, Entry> = {
  // ---- data transfer ----
  mov: { es: "Copia el operando fuente en el destino; el fuente no cambia.", en: "Copies the source operand into the destination; the source is unchanged.", f: "*none", ex: "mov ax, [bx+si+2]" },
  push: { es: "Resta 2 a SP y guarda la palabra en la cima de la pila.", en: "Subtracts 2 from SP and stores the word at the top of the stack.", f: "*none", ex: "push ax" },
  pop: { es: "Saca la palabra de la cima de la pila al destino y suma 2 a SP.", en: "Takes the word at the top of the stack into the destination and adds 2 to SP.", f: "*none", ex: "pop bx" },
  xchg: { es: "Intercambia el contenido de los dos operandos.", en: "Swaps the contents of the two operands.", f: "*none", ex: "xchg ax, bx" },
  in: { es: "Lee un byte o palabra del puerto de E/S indicado en AL o AX.", en: "Reads a byte or word from the given I/O port into AL or AX.", f: "*none", ex: "in al, 60h" },
  out: { es: "Escribe AL o AX en el puerto de E/S indicado.", en: "Writes AL or AX to the given I/O port.", f: "*none", ex: "out dx, al" },
  xlat: { es: "Reemplaza AL por el byte de la tabla en DS:[BX+AL].", en: "Replaces AL with the byte of the table at DS:[BX+AL].", f: "*none", ex: "xlat" },
  lea: { es: "Carga en el registro la dirección efectiva (el offset) del operando de memoria, no su contenido.", en: "Loads the effective address (the offset) of the memory operand into the register, not its contents.", f: "*none", ex: "lea si, [bx+4]" },
  lds: { es: "Carga un puntero lejano de memoria: el offset en el registro y el segmento en DS.", en: "Loads a far pointer from memory: the offset into the register and the segment into DS.", f: "*none", ex: "lds si, [ptr]" },
  les: { es: "Carga un puntero lejano de memoria: el offset en el registro y el segmento en ES.", en: "Loads a far pointer from memory: the offset into the register and the segment into ES.", f: "*none", ex: "les di, [ptr]" },
  lahf: { es: "Copia los flags SF, ZF, AF, PF y CF en el byte AH.", en: "Copies the flags SF, ZF, AF, PF and CF into AH.", f: "*none", ex: "lahf" },
  sahf: { es: "Carga SF, ZF, AF, PF y CF desde el byte AH.", en: "Loads SF, ZF, AF, PF and CF from AH.", f: "SF ZF AF PF CF", ex: "sahf" },
  pushf: { es: "Guarda la palabra FLAGS completa en la pila.", en: "Pushes the whole FLAGS word onto the stack.", f: "*none", ex: "pushf" },
  popf: { es: "Carga la palabra FLAGS completa desde la pila.", en: "Loads the whole FLAGS word from the stack.", f: "CF PF AF ZF SF TF IF DF OF", ex: "popf" },

  // ---- arithmetic ----
  add: { es: "Suma el fuente al destino y guarda el resultado en el destino.", en: "Adds the source to the destination and stores the result in the destination.", f: "*all", ex: "add ax, bx" },
  adc: { es: "Suma el fuente más el acarreo (CF) al destino; sirve para sumas de más de 16 bits.", en: "Adds the source plus the carry (CF) to the destination; used for sums wider than 16 bits.", f: "*all", ex: "adc dx, 0" },
  inc: { es: "Suma 1 al operando sin tocar CF.", en: "Adds 1 to the operand without touching CF.", f: "PF AF ZF SF OF", ex: "inc cx" },
  aaa: { es: "Ajusta AL después de sumar dos dígitos BCD desempaquetados (0-9).", en: "Adjusts AL after adding two unpacked BCD digits (0-9).", f: "AF CF; *undef", ex: "aaa" },
  daa: { es: "Ajusta AL a BCD empaquetado (dos dígitos decimales por byte) después de una suma.", en: "Adjusts AL to packed BCD (two decimal digits per byte) after an addition.", f: "CF PF AF ZF SF; OF *undef", ex: "daa" },
  sub: { es: "Resta el fuente del destino y guarda el resultado en el destino.", en: "Subtracts the source from the destination and stores the result in the destination.", f: "*all", ex: "sub ax, 10h" },
  sbb: { es: "Resta el fuente más el préstamo (CF) del destino; sirve para restas de más de 16 bits.", en: "Subtracts the source plus the borrow (CF) from the destination; used for differences wider than 16 bits.", f: "*all", ex: "sbb dx, 0" },
  dec: { es: "Resta 1 al operando sin tocar CF.", en: "Subtracts 1 from the operand without touching CF.", f: "PF AF ZF SF OF", ex: "dec cx" },
  neg: { es: "Cambia el signo del operando (complemento a dos: 0 - operando).", en: "Negates the operand (two's complement: 0 - operand).", f: "*all", ex: "neg ax" },
  cmp: { es: "Resta el fuente del destino solo para fijar los flags; no guarda el resultado.", en: "Subtracts the source from the destination only to set the flags; the result is not stored.", f: "*all", ex: "cmp al, 'q'" },
  aas: { es: "Ajusta AL después de restar dos dígitos BCD desempaquetados.", en: "Adjusts AL after subtracting two unpacked BCD digits.", f: "AF CF; *undef", ex: "aas" },
  das: { es: "Ajusta AL a BCD empaquetado después de una resta.", en: "Adjusts AL to packed BCD after a subtraction.", f: "CF PF AF ZF SF; OF *undef", ex: "das" },
  mul: { es: "Multiplica sin signo AL o AX por el operando; el resultado va a AX o a DX:AX.", en: "Unsigned multiply of AL or AX by the operand; the result goes to AX or DX:AX.", f: "CF OF; *undef", ex: "mul bx" },
  imul: { es: "Multiplica con signo AL o AX por el operando; el resultado va a AX o a DX:AX.", en: "Signed multiply of AL or AX by the operand; the result goes to AX or DX:AX.", f: "CF OF; *undef", ex: "imul cl" },
  aam: { es: "Convierte el byte AL en dos dígitos decimales: AH = AL / 10, AL = AL mod 10.", en: "Splits AL into two decimal digits: AH = AL / 10, AL = AL mod 10.", f: "PF ZF SF; *undef", ex: "aam" },
  div: { es: "Divide sin signo AX (o DX:AX) por el operando: cociente en AL (AX), resto en AH (DX); si no cabe, interrupción 0.", en: "Unsigned divide of AX (or DX:AX) by the operand: quotient in AL (AX), remainder in AH (DX); interrupt 0 if it does not fit.", f: "*undef", ex: "div bl" },
  idiv: { es: "Divide con signo AX (o DX:AX) por el operando: cociente en AL (AX), resto en AH (DX).", en: "Signed divide of AX (or DX:AX) by the operand: quotient in AL (AX), remainder in AH (DX).", f: "*undef", ex: "idiv cx" },
  aad: { es: "Convierte dos dígitos decimales en AH:AL en un byte: AL = AH*10 + AL, AH = 0.", en: "Joins two decimal digits in AH:AL into one byte: AL = AH*10 + AL, AH = 0.", f: "PF ZF SF; *undef", ex: "aad" },
  cbw: { es: "Extiende el signo de AL a AX (AH se llena con el bit 7 de AL).", en: "Sign-extends AL into AX (AH is filled with bit 7 of AL).", f: "*none", ex: "cbw" },
  cwd: { es: "Extiende el signo de AX a DX:AX (DX se llena con el bit 15 de AX); se usa antes de idiv.", en: "Sign-extends AX into DX:AX (DX is filled with bit 15 of AX); used before idiv.", f: "*none", ex: "cwd" },

  // ---- logic ----
  not: { es: "Invierte todos los bits del operando (complemento a uno).", en: "Inverts every bit of the operand (one's complement).", f: "*none", ex: "not al" },
  and: { es: "AND bit a bit: un bit queda en 1 solo si está en 1 en ambos operandos; limpia CF y OF.", en: "Bitwise AND: a bit is 1 only if it is 1 in both operands; clears CF and OF.", f: "CF PF ZF SF OF; AF *undef", ex: "and al, 0Fh" },
  or: { es: "OR bit a bit: un bit queda en 1 si está en 1 en cualquiera de los operandos; limpia CF y OF.", en: "Bitwise OR: a bit is 1 if it is 1 in either operand; clears CF and OF.", f: "CF PF ZF SF OF; AF *undef", ex: "or al, 20h" },
  xor: { es: "XOR bit a bit: un bit queda en 1 si difiere entre los operandos; xor ax, ax pone AX a cero.", en: "Bitwise XOR: a bit is 1 if it differs between the operands; xor ax, ax zeroes AX.", f: "CF PF ZF SF OF; AF *undef", ex: "xor ax, ax" },
  test: { es: "Hace AND solo para fijar los flags; no guarda el resultado.", en: "Performs AND only to set the flags; the result is not stored.", f: "CF PF ZF SF OF; AF *undef", ex: "test al, 1" },

  // ---- shifts / rotates ----
  shl: { es: "Desplaza los bits a la izquierda (multiplica por 2 en cada paso); el bit que sale va a CF.", en: "Shifts bits left (multiplies by 2 each step); the bit shifted out goes to CF.", f: "CF OF PF ZF SF; AF *undef", ex: "shl ax, 1" },
  shr: { es: "Desplaza los bits a la derecha metiendo ceros (divide sin signo por 2); el bit que sale va a CF.", en: "Shifts bits right filling with zeros (unsigned divide by 2); the bit shifted out goes to CF.", f: "CF OF PF ZF SF; AF *undef", ex: "shr ax, cl" },
  sar: { es: "Desplaza a la derecha conservando el signo (divide con signo por 2); el bit que sale va a CF.", en: "Shifts right keeping the sign bit (signed divide by 2); the bit shifted out goes to CF.", f: "CF OF PF ZF SF; AF *undef", ex: "sar ax, 1" },
  rol: { es: "Rota los bits a la izquierda: el bit que sale por arriba entra por abajo y se copia en CF.", en: "Rotates bits left: the bit leaving at the top re-enters at the bottom and is copied to CF.", f: "CF OF", ex: "rol al, 1" },
  ror: { es: "Rota los bits a la derecha: el bit que sale por abajo entra por arriba y se copia en CF.", en: "Rotates bits right: the bit leaving at the bottom re-enters at the top and is copied to CF.", f: "CF OF", ex: "ror al, 1" },
  rcl: { es: "Rota a la izquierda a través de CF (CF actúa como un bit extra).", en: "Rotates left through CF (CF acts as an extra bit).", f: "CF OF", ex: "rcl ax, 1" },
  rcr: { es: "Rota a la derecha a través de CF (CF actúa como un bit extra).", en: "Rotates right through CF (CF acts as an extra bit).", f: "CF OF", ex: "rcr ax, 1" },

  // ---- string ops ----
  movsb: { es: "Copia un byte de DS:[SI] a ES:[DI] y avanza SI y DI (según DF); con rep copia CX bytes.", en: "Copies one byte from DS:[SI] to ES:[DI] and advances SI and DI (per DF); with rep it copies CX bytes.", f: "*none", ex: "rep movsb" },
  movsw: { es: "Copia una palabra de DS:[SI] a ES:[DI] y avanza SI y DI en 2; con rep copia CX palabras.", en: "Copies one word from DS:[SI] to ES:[DI] and advances SI and DI by 2; with rep it copies CX words.", f: "*none", ex: "rep movsw" },
  cmpsb: { es: "Compara el byte DS:[SI] con ES:[DI] (resta sin guardar) y avanza ambos; con repe busca la primera diferencia.", en: "Compares the byte at DS:[SI] with ES:[DI] (subtract without storing) and advances both; with repe it finds the first difference.", f: "*all", ex: "repe cmpsb" },
  cmpsw: { es: "Compara la palabra DS:[SI] con ES:[DI] y avanza ambos en 2.", en: "Compares the word at DS:[SI] with ES:[DI] and advances both by 2.", f: "*all", ex: "repe cmpsw" },
  scasb: { es: "Compara AL con el byte ES:[DI] y avanza DI; con repne busca un byte en memoria.", en: "Compares AL with the byte at ES:[DI] and advances DI; with repne it searches memory for a byte.", f: "*all", ex: "repne scasb" },
  scasw: { es: "Compara AX con la palabra ES:[DI] y avanza DI en 2.", en: "Compares AX with the word at ES:[DI] and advances DI by 2.", f: "*all", ex: "repne scasw" },
  lodsb: { es: "Carga en AL el byte DS:[SI] y avanza SI.", en: "Loads the byte at DS:[SI] into AL and advances SI.", f: "*none", ex: "lodsb" },
  lodsw: { es: "Carga en AX la palabra DS:[SI] y avanza SI en 2.", en: "Loads the word at DS:[SI] into AX and advances SI by 2.", f: "*none", ex: "lodsw" },
  stosb: { es: "Guarda AL en ES:[DI] y avanza DI; con rep rellena CX bytes.", en: "Stores AL at ES:[DI] and advances DI; with rep it fills CX bytes.", f: "*none", ex: "rep stosb" },
  stosw: { es: "Guarda AX en ES:[DI] y avanza DI en 2; con rep rellena CX palabras.", en: "Stores AX at ES:[DI] and advances DI by 2; with rep it fills CX words.", f: "*none", ex: "rep stosw" },

  // ---- control transfer ----
  call: { es: "Guarda la dirección de retorno en la pila y salta al procedimiento.", en: "Pushes the return address on the stack and jumps to the procedure.", f: "*none", ex: "call imprimir" },
  ret: { es: "Saca la dirección de retorno de la pila y vuelve a ella; el número opcional descarta bytes de parámetros.", en: "Pops the return address from the stack and returns to it; the optional number discards parameter bytes.", f: "*none", ex: "ret" },
  retf: { es: "Retorno lejano: saca IP y CS de la pila.", en: "Far return: pops IP and CS from the stack.", f: "*none", ex: "retf" },
  jmp: { es: "Salta incondicionalmente a la dirección indicada.", en: "Jumps unconditionally to the given address.", f: "*none", ex: "jmp bucle" },
  jo: { es: "Salta si OF=1 (desbordamiento con signo).", en: "Jumps if OF=1 (signed overflow).", f: "*none", ex: "jo error" },
  jno: { es: "Salta si OF=0 (sin desbordamiento con signo).", en: "Jumps if OF=0 (no signed overflow).", f: "*none", ex: "jno ok" },
  jb: { es: "Salta si CF=1: menor sin signo (alias jc, jnae).", en: "Jumps if CF=1: unsigned below (alias jc, jnae).", f: "*none", ex: "jb menor" },
  jnb: { es: "Salta si CF=0: mayor o igual sin signo (alias jae, jnc).", en: "Jumps if CF=0: unsigned above or equal (alias jae, jnc).", f: "*none", ex: "jnb sigue" },
  jz: { es: "Salta si ZF=1: el resultado fue cero o los operandos de cmp eran iguales (alias je).", en: "Jumps if ZF=1: the result was zero or the cmp operands were equal (alias je).", f: "*none", ex: "jz igual" },
  jnz: { es: "Salta si ZF=0: resultado distinto de cero o operandos distintos (alias jne).", en: "Jumps if ZF=0: non-zero result or different operands (alias jne).", f: "*none", ex: "jnz bucle" },
  jbe: { es: "Salta si CF=1 o ZF=1: menor o igual sin signo (alias jna).", en: "Jumps if CF=1 or ZF=1: unsigned below or equal (alias jna).", f: "*none", ex: "jbe fin" },
  ja: { es: "Salta si CF=0 y ZF=0: mayor sin signo (alias jnbe).", en: "Jumps if CF=0 and ZF=0: unsigned above (alias jnbe).", f: "*none", ex: "ja mayor" },
  js: { es: "Salta si SF=1: el resultado es negativo.", en: "Jumps if SF=1: the result is negative.", f: "*none", ex: "js negativo" },
  jns: { es: "Salta si SF=0: el resultado no es negativo.", en: "Jumps if SF=0: the result is not negative.", f: "*none", ex: "jns positivo" },
  jp: { es: "Salta si PF=1: número par de bits en 1 en el byte bajo (alias jpe).", en: "Jumps if PF=1: even number of 1 bits in the low byte (alias jpe).", f: "*none", ex: "jp par" },
  jnp: { es: "Salta si PF=0: número impar de bits en 1 en el byte bajo (alias jpo).", en: "Jumps if PF=0: odd number of 1 bits in the low byte (alias jpo).", f: "*none", ex: "jnp impar" },
  jl: { es: "Salta si SF≠OF: menor con signo (alias jnge).", en: "Jumps if SF≠OF: signed less (alias jnge).", f: "*none", ex: "jl menor" },
  jge: { es: "Salta si SF=OF: mayor o igual con signo (alias jnl).", en: "Jumps if SF=OF: signed greater or equal (alias jnl).", f: "*none", ex: "jge sigue" },
  jle: { es: "Salta si ZF=1 o SF≠OF: menor o igual con signo (alias jng).", en: "Jumps if ZF=1 or SF≠OF: signed less or equal (alias jng).", f: "*none", ex: "jle fin" },
  jg: { es: "Salta si ZF=0 y SF=OF: mayor con signo (alias jnle).", en: "Jumps if ZF=0 and SF=OF: signed greater (alias jnle).", f: "*none", ex: "jg mayor" },
  jcxz: { es: "Salta si CX=0; útil antes de un bucle con loop para no ejecutarlo 65536 veces.", en: "Jumps if CX=0; useful before a loop with loop so it does not run 65536 times.", f: "*none", ex: "jcxz fin" },
  loop: { es: "Resta 1 a CX y salta si CX≠0: la forma habitual de repetir un bloque CX veces.", en: "Subtracts 1 from CX and jumps if CX≠0: the usual way to repeat a block CX times.", f: "*none", ex: "loop bucle" },
  loope: { es: "Resta 1 a CX y salta si CX≠0 y ZF=1 (alias loopz).", en: "Subtracts 1 from CX and jumps if CX≠0 and ZF=1 (alias loopz).", f: "*none", ex: "loope bucle" },
  loopne: { es: "Resta 1 a CX y salta si CX≠0 y ZF=0 (alias loopnz).", en: "Subtracts 1 from CX and jumps if CX≠0 and ZF=0 (alias loopnz).", f: "*none", ex: "loopne bucle" },
  int: { es: "Llama a la rutina de interrupción n: guarda FLAGS, CS e IP en la pila y salta por la tabla de vectores; int 21h son los servicios de DOS.", en: "Calls interrupt routine n: pushes FLAGS, CS and IP and jumps through the vector table; int 21h is the DOS service call.", f: "IF TF", ex: "int 21h" },
  int3: { es: "Interrupción 3 de un byte: el punto de ruptura de los depuradores.", en: "One-byte interrupt 3: the debugger breakpoint.", f: "IF TF", ex: "int3" },
  into: { es: "Ejecuta la interrupción 4 solo si OF=1; sirve para atrapar desbordamientos.", en: "Executes interrupt 4 only if OF=1; used to trap overflows.", f: "IF TF", ex: "into" },
  iret: { es: "Vuelve de una interrupción: saca IP, CS y FLAGS de la pila.", en: "Returns from an interrupt: pops IP, CS and FLAGS from the stack.", f: "CF PF AF ZF SF TF IF DF OF", ex: "iret" },

  // ---- flag ops ----
  clc: { es: "Pone CF a 0.", en: "Clears CF to 0.", f: "CF", ex: "clc" },
  cmc: { es: "Invierte CF.", en: "Complements CF.", f: "CF", ex: "cmc" },
  stc: { es: "Pone CF a 1.", en: "Sets CF to 1.", f: "CF", ex: "stc" },
  cld: { es: "Pone DF a 0: las instrucciones de cadena avanzan SI y DI hacia arriba.", en: "Clears DF to 0: string instructions move SI and DI upward.", f: "DF", ex: "cld" },
  std: { es: "Pone DF a 1: las instrucciones de cadena mueven SI y DI hacia abajo.", en: "Sets DF to 1: string instructions move SI and DI downward.", f: "DF", ex: "std" },
  cli: { es: "Pone IF a 0: la CPU ignora las interrupciones enmascarables.", en: "Clears IF to 0: the CPU ignores maskable interrupts.", f: "IF", ex: "cli" },
  sti: { es: "Pone IF a 1: la CPU vuelve a aceptar interrupciones.", en: "Sets IF to 1: the CPU accepts interrupts again.", f: "IF", ex: "sti" },

  // ---- processor control ----
  hlt: { es: "Detiene la CPU hasta la próxima interrupción; aquí termina el programa.", en: "Halts the CPU until the next interrupt; here it ends the program.", f: "*none", ex: "hlt" },
  wait: { es: "Espera a que el coprocesador 8087 termine; sin coprocesador no hace nada.", en: "Waits for the 8087 coprocessor to finish; with no coprocessor it does nothing.", f: "*none", ex: "wait" },
  lock: { es: "Prefijo: bloquea el bus durante la siguiente instrucción para que otro procesador no acceda a la memoria.", en: "Prefix: locks the bus during the next instruction so another processor cannot touch memory.", f: "*none", ex: "lock xchg [sem], al" },
  nop: { es: "No hace nada durante un ciclo; sirve para rellenar o alinear código.", en: "Does nothing for one cycle; used to pad or align code.", f: "*none", ex: "nop" },
  esc: { es: "Entrega la instrucción al coprocesador 8087; sin coprocesador solo calcula la dirección.", en: "Hands the instruction to the 8087 coprocessor; with no coprocessor it only computes the address.", f: "*none", ex: "esc 0, [bx]" },
  rep: { es: "Prefijo: repite la instrucción de cadena CX veces, restando 1 a CX en cada vuelta.", en: "Prefix: repeats the string instruction CX times, subtracting 1 from CX each pass.", f: "*none", ex: "rep movsb" },
  repe: { es: "Prefijo: repite la instrucción de cadena mientras CX≠0 y ZF=1 (alias repz).", en: "Prefix: repeats the string instruction while CX≠0 and ZF=1 (alias repz).", f: "*none", ex: "repe cmpsb" },
  repne: { es: "Prefijo: repite la instrucción de cadena mientras CX≠0 y ZF=0 (alias repnz).", en: "Prefix: repeats the string instruction while CX≠0 and ZF=0 (alias repnz).", f: "*none", ex: "repne scasb" },
};

const ALIAS: Record<string, string> = {
  jc: "jb", jnae: "jb",
  jae: "jnb", jnc: "jnb",
  je: "jz", jne: "jnz",
  jna: "jbe", jnbe: "ja",
  jpe: "jp", jpo: "jnp",
  jnge: "jl", jnl: "jge", jng: "jle", jnle: "jg",
  loopz: "loope", loopnz: "loopne",
  sal: "shl",
  repz: "repe", repnz: "repne",
  movs: "movsw", cmps: "cmpsw", scas: "scasw", lods: "lodsw", stos: "stosw",
  retn: "ret",
};

const SEG_PREFIX = /^(es|cs|ss|ds):$/;
const REP_PREFIX = /^(rep|repe|repz|repne|repnz)$/;

/** Splits a disassembly line into prefixes and the mnemonic itself. */
function parse(text: string): { mnemonic: string; rep: string; seg: string; lock: boolean } | null {
  const tokens = text.trim().toLowerCase().split(/\s+/);
  let rep = "";
  let seg = "";
  let lock = false;
  while (tokens.length > 0) {
    const t = tokens[0];
    if (t === "lock") lock = true;
    else if (REP_PREFIX.test(t)) rep = t;
    else if (SEG_PREFIX.test(t)) seg = t.slice(0, 2);
    else break;
    tokens.shift();
  }
  if (tokens.length === 0) {
    // A bare prefix ("rep", "lock") is described as itself.
    const bare = lock ? "lock" : rep;
    return bare === "" ? null : { mnemonic: bare, rep: "", seg: "", lock: false };
  }
  const mnemonic = tokens[0].replace(/,$/, "");
  if (mnemonic === "" || mnemonic === "db") return null;
  return { mnemonic, rep, seg, lock };
}

function canonical(m: string): string {
  return ALIAS[m] ?? m;
}

function flagsText(f: string, lang: HelpLang): string {
  const es = lang === "es";
  return f
    .replace("*all", ALL)
    .replace("*none", es ? "ninguna" : "none")
    .replace("*undef", es ? "el resto indefinido" : "rest undefined");
}

/**
 * Looks up one disassembly line ("mov ax, [bx+si+2]", "rep movsb", "es: lodsb",
 * "jnz 0105") and returns a student-level description, or null for data bytes
 * and unknown mnemonics.
 */
export function describeInstruction(text: string, lang: HelpLang): InstructionHelp | null {
  const p = parse(text);
  if (p === null) return null;
  const key = canonical(p.mnemonic);
  const e = TABLE[key];
  if (e === undefined) return null;
  const es = lang === "es";
  let summary = es ? e.es : e.en;
  if (p.rep !== "") {
    const r = canonical(p.rep);
    if (r === "rep") summary += es ? " Con rep se repite CX veces." : " With rep it repeats CX times.";
    else if (r === "repe") summary += es ? " Con repe se repite mientras CX≠0 y ZF=1." : " With repe it repeats while CX≠0 and ZF=1.";
    else summary += es ? " Con repne se repite mientras CX≠0 y ZF=0." : " With repne it repeats while CX≠0 and ZF=0.";
  }
  if (p.seg !== "") {
    const S = p.seg.toUpperCase();
    summary += es ? ` El prefijo ${S}: usa el segmento ${S} en lugar del habitual.` : ` The ${S}: prefix uses segment ${S} instead of the default one.`;
  }
  if (p.lock && key !== "lock") summary += es ? " Con lock el bus queda bloqueado durante la instrucción." : " With lock the bus is held for the whole instruction.";
  return { mnemonic: p.mnemonic, summary, flags: flagsText(e.f, lang), example: e.ex };
}

// ---------------------------------------------------------------------------
// Flag-change explanations

type Kind = "add" | "sub" | "cmp" | "incdec" | "logic" | "shift" | "rotate" | "mul" | "div" | "bcd" | "load" | "flagop" | "int" | "other";

function kindOf(m: string): Kind {
  switch (m) {
    case "add": case "adc": return "add";
    case "sub": case "sbb": case "neg": return "sub";
    case "cmp": case "cmpsb": case "cmpsw": case "scasb": case "scasw": return "cmp";
    case "inc": case "dec": return "incdec";
    case "and": case "or": case "xor": case "test": return "logic";
    case "shl": case "shr": case "sar": return "shift";
    case "rol": case "ror": case "rcl": case "rcr": return "rotate";
    case "mul": case "imul": return "mul";
    case "div": case "idiv": return "div";
    case "aaa": case "aas": case "aam": case "aad": case "daa": case "das": return "bcd";
    case "sahf": case "popf": case "iret": return "load";
    case "clc": case "stc": case "cmc": case "cld": case "std": case "cli": case "sti": return "flagop";
    case "int": case "int3": case "into": return "int";
    default: return "other";
  }
}

/** Order of relevance for the up-to-three sentences. */
const ORDER: Array<[string, number]> = [
  ["CF", FLAG.CF],
  ["ZF", FLAG.ZF],
  ["OF", FLAG.OF],
  ["SF", FLAG.SF],
  ["DF", FLAG.DF],
  ["IF", FLAG.IF],
  ["TF", FLAG.TF],
  ["AF", FLAG.AF],
  ["PF", FLAG.PF],
];

function sentence(flag: string, on: boolean, m: string, kind: Kind, lang: HelpLang): string {
  const es = lang === "es";
  const v = on ? 1 : 0;
  const tag = `${flag}=${v}: `;
  if (kind === "load") {
    const src = m === "sahf" ? "AH" : es ? "la pila" : "the stack";
    return tag + (es ? `cargada desde ${src}, no calculada.` : `loaded from ${src}, not computed.`);
  }
  if (kind === "int") {
    if (flag === "IF") return tag + (es ? "la entrada en la interrupción desactiva las interrupciones; iret las restaura." : "entering the interrupt disables interrupts; iret restores them.");
    if (flag === "TF") return tag + (es ? "la entrada en la interrupción desactiva el paso a paso." : "entering the interrupt turns off single-step.");
  }
  switch (flag) {
    case "CF":
      if (kind === "flagop") {
        if (m === "cmc") return tag + (es ? "cmc invirtió el acarreo." : "cmc inverted the carry.");
        return tag + (es ? `${m} fijó el acarreo a ${v} directamente.` : `${m} set the carry to ${v} directly.`);
      }
      if (kind === "shift" || kind === "rotate") {
        return tag + (es ? `el último bit que salió por el extremo fue ${v}.` : `the last bit shifted out was ${v}.`);
      }
      if (kind === "logic") return tag + (es ? "las operaciones lógicas siempre limpian CF." : "logic operations always clear CF.");
      if (kind === "mul") {
        return tag + (on
          ? (es ? "la mitad alta del producto (DX o AH) contiene bits significativos: el resultado no cabe en el tamaño del operando." : "the high half of the product (DX or AH) holds significant bits: the result does not fit in the operand size.")
          : (es ? "el producto cabe en la mitad baja (AX o AL)." : "the product fits in the low half (AX or AL)."));
      }
      if (kind === "add") {
        return tag + (on
          ? (es ? "hubo acarreo fuera del tamaño del operando: la suma sin signo no cabe (p. ej. FFFFh + 1)." : "there was a carry out of the operand size: the unsigned sum does not fit (e.g. FFFFh + 1).")
          : (es ? "la suma sin signo cabe en el operando, sin acarreo." : "the unsigned sum fits in the operand, no carry."));
      }
      if (kind === "sub" || kind === "cmp") {
        const pre = kind === "cmp" && m.startsWith("cmp") ? (es ? "cmp resta sin guardar; " : "cmp subtracts without storing; ") : "";
        return tag + pre + (on
          ? (es ? "hubo préstamo: sin signo, el destino era menor que el fuente (jb se tomaría)." : "there was a borrow: unsigned, the destination was below the source (jb would be taken).")
          : (es ? "sin préstamo: sin signo, el destino era mayor o igual que el fuente (jnb se tomaría)." : "no borrow: unsigned, the destination was above or equal to the source (jnb would be taken)."));
      }
      if (kind === "bcd") return tag + (es ? "acarreo decimal del ajuste BCD." : "decimal carry from the BCD adjustment.");
      return tag + (es ? "acarreo fuera del tamaño del operando." : "carry out of the operand size.");
    case "ZF":
      if (kind === "cmp") {
        return tag + (on
          ? (es ? "cmp resta sin guardar y dio cero: los operandos son iguales, jz/je se tomaría." : "cmp subtracts without storing and got zero: the operands are equal, jz/je would be taken.")
          : (es ? "los operandos son distintos: jnz/jne se tomaría." : "the operands differ: jnz/jne would be taken."));
      }
      return tag + (on
        ? (es ? "el resultado es cero: el salto jz/je se tomaría." : "the result is zero: a jz/je jump would be taken.")
        : (es ? "el resultado no es cero: jz/je no se tomaría, jnz/jne sí." : "the result is not zero: jz/je would not be taken, jnz/jne would."));
    case "OF":
      if (kind === "logic") return tag + (es ? "las operaciones lógicas siempre limpian OF." : "logic operations always clear OF.");
      if (kind === "mul") return tag + (es ? "igual que CF: indica si el producto necesita la mitad alta." : "same as CF: tells whether the product needs the high half.");
      if (kind === "shift" || kind === "rotate") {
        return tag + (on
          ? (es ? "el bit de signo cambió en un desplazamiento de 1 bit." : "the sign bit changed on a 1-bit shift.")
          : (es ? "el bit de signo no cambió." : "the sign bit did not change."));
      }
      if (on) {
        if (kind === "add") return tag + (es ? "el resultado con signo no cabe en el operando (p. ej. 7FFFh + 1 = 8000h, que es negativo)." : "the signed result does not fit the operand (e.g. 7FFFh + 1 = 8000h, which is negative).");
        if (kind === "incdec") return tag + (es ? `${m} cruzó el límite con signo (7FFFh a 8000h o al revés).` : `${m} crossed the signed boundary (7FFFh to 8000h or back).`);
        return tag + (es ? "el resultado con signo no cabe en el operando (p. ej. 8000h - 1 = 7FFFh, que es positivo)." : "the signed result does not fit the operand (e.g. 8000h - 1 = 7FFFh, which is positive).");
      }
      return tag + (es ? "el resultado con signo cabe en el operando." : "the signed result fits the operand.");
    case "SF":
      return tag + (on
        ? (es ? "el bit más alto quedó en 1: el resultado es negativo en complemento a dos." : "the top bit is 1: the result is negative in two's complement.")
        : (es ? "el bit más alto quedó en 0: el resultado es positivo o cero." : "the top bit is 0: the result is positive or zero."));
    case "AF":
      return tag + (on
        ? (es ? "hubo acarreo del bit 3 al 4 (del nibble bajo al alto); lo usan daa/aaa." : "there was a carry from bit 3 to bit 4 (low nibble to high); daa/aaa use it.")
        : (es ? "sin acarreo del bit 3 al 4; lo usan daa/aaa." : "no carry from bit 3 to bit 4; daa/aaa use it."));
    case "PF":
      return tag + (on
        ? (es ? "número par de bits en 1 en el byte bajo del resultado." : "even number of 1 bits in the low byte of the result.")
        : (es ? "número impar de bits en 1 en el byte bajo del resultado." : "odd number of 1 bits in the low byte of the result."));
    case "DF":
      return tag + (on
        ? (es ? "std: las instrucciones de cadena ahora restan a SI y DI (recorren hacia abajo)." : "std: string instructions now decrement SI and DI (walk downward).")
        : (es ? "cld: las instrucciones de cadena ahora suman a SI y DI (recorren hacia arriba)." : "cld: string instructions now increment SI and DI (walk upward)."));
    case "IF":
      return tag + (on
        ? (es ? "sti: la CPU vuelve a atender interrupciones." : "sti: the CPU accepts interrupts again.")
        : (es ? "cli: la CPU ignora las interrupciones enmascarables." : "cli: the CPU ignores maskable interrupts."));
    case "TF":
      return tag + (on
        ? (es ? "modo paso a paso: habría una interrupción 1 tras cada instrucción." : "single-step mode: an interrupt 1 would fire after every instruction.")
        : (es ? "modo paso a paso desactivado." : "single-step mode off."));
  }
  return tag;
}

/**
 * Explains, in up to three short sentences, the flags that changed when the
 * instruction `text` ran with FLAGS `before` and left FLAGS `after`.
 * Only the meaning of each flag is described; operand values are not recomputed.
 */
export function explainFlagChange(text: string, before: number, after: number, lang: HelpLang): string[] {
  const diff = (before ^ after) & 0xffff;
  if (diff === 0) return [];
  const p = parse(text);
  const m = p === null ? "" : canonical(p.mnemonic);
  const kind = kindOf(m);
  const es = lang === "es";
  if (kind === "div") {
    return [es ? "div/idiv dejan todos los flags indefinidos: no conviene leerlos." : "div/idiv leave every flag undefined: do not rely on them."];
  }
  const out: string[] = [];
  for (const [name, bit] of ORDER) {
    if ((diff & bit) === 0) continue;
    out.push(sentence(name, (after & bit) !== 0, m, kind, lang));
    if (out.length === 3) break;
  }
  if (kind === "incdec" && out.length < 3) {
    out.push(es ? `CF no cambia con ${m}: se conserva para sumas de varias palabras.` : `CF is untouched by ${m}: it is preserved for multi-word arithmetic.`);
  }
  return out;
}

/** Every mnemonic with a description (canonical names, no aliases). */
export const KNOWN_MNEMONICS: readonly string[] = Object.keys(TABLE);
