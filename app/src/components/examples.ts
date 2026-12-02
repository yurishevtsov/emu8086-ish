export interface Example {
  id: string;
  es: string;
  en: string;
  src: string;
}

// Shared by the examples that print a number in decimal.
const IMPRIMIR_AX = `; imprimir_ax: muestra AX (sin signo) en decimal. Conserva los registros.
imprimir_ax proc
    push ax
    push bx
    push cx
    push dx
    mov bx, 10           ; divisor
    xor cx, cx           ; cuenta de dígitos apilados
sacar:
    xor dx, dx
    div bx               ; AX = AX / 10, DX = resto (el dígito)
    push dx              ; apilar el dígito
    inc cx
    test ax, ax
    jnz sacar            ; mientras quede cociente
mostrar:
    pop dx               ; salen del último al primero
    add dl, '0'
    mov ah, 02h
    int 21h
    loop mostrar
    pop dx
    pop cx
    pop bx
    pop ax
    ret
imprimir_ax endp
`;

export const EXAMPLES: Example[] = [
  {
    id: "hola",
    es: "Hola mundo",
    en: "Hello world",
    src: `; Hola mundo: imprime una cadena con DOS (INT 21h, AH=09h).
; Programa .COM: todo vive en un segmento y el código empieza en 100h.
org 100h

inicio:
    mov ah, 09h          ; servicio 09h: imprimir cadena terminada en '$'
    mov dx, offset msg   ; DS:DX apunta a la cadena
    int 21h
    ret                  ; volver a DOS (la pila trae un 0 -> INT 20h)

msg db 'Hola, mundo!', 13, 10, '$'
`,
  },
  {
    id: "suma",
    es: "Suma de dos números",
    en: "Add two numbers",
    src: `; Suma de dos números: lee dos dígitos con eco (INT 21h, AH=01h)
; y muestra la suma. Haz clic en la consola y escribe cuando se detenga.
org 100h

inicio:
    mov ah, 09h
    mov dx, offset pide1
    int 21h
    mov ah, 01h          ; leer un carácter con eco -> AL
    int 21h
    sub al, '0'          ; de ASCII a valor
    mov bl, al           ; guardar el primero en BL

    mov ah, 09h
    mov dx, offset pide2
    int 21h
    mov ah, 01h
    int 21h
    sub al, '0'
    add bl, al           ; BL = a + b (0..18)

    mov ah, 09h
    mov dx, offset res
    int 21h
    cmp bl, 10
    jb un_digito         ; menor que 10: un solo dígito
    mov dl, '1'          ; la decena
    mov ah, 02h
    int 21h
    sub bl, 10
un_digito:
    mov dl, bl
    add dl, '0'
    mov ah, 02h          ; imprimir el carácter en DL
    int 21h
    mov ax, 4C00h        ; terminar con código 0
    int 21h

pide1 db 'Primer digito: $'
pide2 db 13, 10, 'Segundo digito: $'
res   db 13, 10, 'Suma: $'
`,
  },
  {
    id: "loop",
    es: "Bucle con LOOP",
    en: "Loop with LOOP",
    src: `; Bucle con LOOP: imprime los dígitos del 1 al 9.
; LOOP resta 1 a CX y salta mientras CX no sea 0.
org 100h

inicio:
    mov cx, 9            ; número de vueltas
    mov dl, '1'          ; carácter a imprimir
otra:
    mov ah, 02h          ; servicio 02h: imprimir el carácter en DL
    int 21h
    inc dl               ; siguiente dígito
    loop otra            ; CX = CX - 1; si CX != 0 vuelve a 'otra'
    mov ax, 4C00h
    int 21h
`,
  },
  {
    id: "reves",
    es: "Cadena al revés",
    en: "Reverse a string",
    src: `; Cadena al revés: lee una línea (INT 21h, AH=0Ah) y la imprime
; al revés usando la pila: PUSH apila en orden, POP saca al revés.
org 100h

inicio:
    mov ah, 09h
    mov dx, offset pide
    int 21h
    mov ah, 0Ah          ; entrada con buffer: DS:DX -> [max][leídos][chars...]
    mov dx, offset buf
    int 21h
    mov si, offset buf
    mov cl, [si+1]       ; cuántos caracteres se leyeron
    mov ch, 0
    jcxz fin             ; nada que invertir
    mov bx, cx           ; guardar la cuenta
    add si, 2            ; SI -> primer carácter
apilar:
    mov al, [si]
    push ax              ; cada carácter a la pila
    inc si
    loop apilar
    mov ah, 09h
    mov dx, offset salto
    int 21h
    mov cx, bx
desapilar:
    pop dx               ; salen en orden inverso
    mov ah, 02h
    int 21h
    loop desapilar
fin:
    mov ax, 4C00h
    int 21h

pide  db 'Escribe algo: $'
salto db 13, 10, '$'
buf   db 40, 0, 40 dup(?)   ; [máximo][leídos][caracteres]
`,
  },
  {
    id: "proc",
    es: "Procedimiento y pila",
    en: "Procedure and stack",
    src: `; Procedimiento y pila: un PROC que imprime AX en decimal, llamado dos veces.
; CALL apila la dirección de retorno; RET la desapila. Mira SP y la pila.
org 100h

inicio:
    mov ax, 1234
    call imprimir_ax
    mov ah, 09h
    mov dx, offset salto
    int 21h
    mov ax, 65535
    call imprimir_ax
    mov ax, 4C00h
    int 21h

${IMPRIMIR_AX}
salto db 13, 10, '$'
`,
  },
  {
    id: "factorial",
    es: "Factorial",
    en: "Factorial",
    src: `; Factorial: calcula 5! con MUL y lo imprime en decimal (120).
; MUL CX deja el producto en DX:AX; aquí cabe en AX.
org 100h

inicio:
    mov ah, 09h
    mov dx, offset msg
    int 21h
    mov cx, 5            ; n
    mov ax, 1            ; acumulador
otro:
    mul cx               ; AX = AX * CX
    loop otro            ; CX: 5, 4, 3, 2, 1
    call imprimir_ax     ; AX = 120
    mov ax, 4C00h
    int 21h

${IMPRIMIR_AX}
msg db '5! = $'
`,
  },
  {
    id: "small",
    es: ".model small con @data",
    en: ".model small with @data",
    src: `; .model small: código, datos y pila en segmentos separados.
; DOS no carga DS: el programa debe poner DS = @data antes de usar los datos.
.model small
.stack 100h
.data
msg db 'Hola desde .data$'
.code
main proc
    mov ax, @data        ; segmento de datos
    mov ds, ax
    mov ah, 9
    lea dx, msg          ; DX = offset de msg
    int 21h
    mov ah, 4Ch          ; terminar
    int 21h
main endp
end main
`,
  },
  {
    id: "flags",
    es: "Banderas",
    en: "Flags",
    src: `; Banderas: operaciones que encienden CF, ZF, SF, OF, AF y PF.
; Usa "Paso" y mira la fila de banderas después de cada instrucción.
org 100h

inicio:
    mov al, 0FFh
    add al, 1            ; 255 + 1 = 256: CF=1, ZF=1, AF=1, PF=1
    mov al, 7Fh
    add al, 1            ; 127 + 1 = -128 con signo: OF=1, SF=1, AF=1
    mov al, 5
    sub al, 6            ; 5 - 6 = -1: CF=1 (préstamo), SF=1, AF=1
    mov ax, 8000h
    sub ax, 1            ; 8000h - 1 = 7FFFh: OF=1 (de -32768 a 32767)
    mov al, 0Fh
    add al, 1            ; 0Fh + 1 = 10h: AF=1 (acarreo del nibble bajo)
    mov al, 3
    add al, 0            ; 3 = 00000011b: PF=1 (dos bits a 1, paridad par)
    xor ax, ax           ; AX = 0: ZF=1, PF=1, CF=0, OF=0
    mov ax, 4C00h
    int 21h
`,
  },
  {
    id: "tabla",
    es: "Tabla de multiplicar",
    en: "Multiplication table",
    src: `; Tabla de multiplicar: lee un dígito (INT 21h, AH=01h) y muestra su tabla
; del 1 al 10. MUL BL multiplica AL por BL y deja el producto en AX;
; cada número se imprime en decimal con imprimir_ax.
org 100h

inicio:
    mov ah, 09h
    mov dx, offset pide
    int 21h
    mov ah, 01h          ; leer el dígito con eco -> AL
    int 21h
    sub al, '0'
    mov bl, al           ; BL = n
    mov cx, 1            ; CX = multiplicador, de 1 a 10
fila:
    mov ah, 09h
    mov dx, offset salto
    int 21h
    mov al, bl
    mov ah, 0
    call imprimir_ax     ; n
    mov ah, 09h
    mov dx, offset por
    int 21h
    mov ax, cx
    call imprimir_ax     ; i
    mov ah, 09h
    mov dx, offset igual
    int 21h
    mov ax, cx
    mul bl               ; AX = AL * BL = i * n
    call imprimir_ax
    inc cx
    cmp cx, 10
    jbe fila             ; mientras i <= 10
    mov ax, 4C00h
    int 21h

${IMPRIMIR_AX}
pide  db 'Digito: $'
salto db 13, 10, '$'
por   db ' x $'
igual db ' = $'
`,
  },
  {
    id: "fibonacci",
    es: "Fibonacci en memoria",
    en: "Fibonacci in memory",
    src: `; Fibonacci en memoria: llena un array de 20 palabras (dw 20 dup(?)) con la
; sucesión y luego imprime los 15 primeros. [bx] y [bx+2] son los dos anteriores;
; la suma se guarda en [bx+4]. Mira el array crecer en la vista de memoria.
org 100h

inicio:
    mov bx, offset fib
    mov word ptr [bx], 1     ; F1
    mov word ptr [bx+2], 1   ; F2
    mov cx, 18               ; quedan 18 términos por calcular
llenar:
    mov ax, [bx]
    add ax, [bx+2]
    mov [bx+4], ax           ; F(n) = F(n-2) + F(n-1)
    add bx, 2                ; avanzar una palabra
    loop llenar
    mov si, offset fib
    mov cx, 15
imprimir:
    mov ax, [si]
    call imprimir_ax
    mov dl, ' '
    mov ah, 02h
    int 21h
    add si, 2
    loop imprimir
    mov ax, 4C00h
    int 21h

${IMPRIMIR_AX}
fib dw 20 dup(?)
`,
  },
  {
    id: "mayusculas",
    es: "Mayúsculas",
    en: "Uppercase",
    src: `; Mayúsculas: lee una línea (INT 21h, AH=0Ah) y la imprime en mayúsculas.
; Solo las letras a..z cambian: AND 0DFh apaga el bit 5, que es la única
; diferencia entre 'a' (61h) y 'A' (41h). El resto de caracteres pasa igual.
org 100h

inicio:
    mov ah, 09h
    mov dx, offset pide
    int 21h
    mov ah, 0Ah          ; entrada con buffer: [max][leídos][chars...]
    mov dx, offset buf
    int 21h
    mov ah, 09h
    mov dx, offset salto
    int 21h
    mov si, offset buf + 2   ; SI -> primer carácter
    mov cl, buf + 1          ; CX = caracteres leídos
    mov ch, 0
    jcxz fin
otra:
    mov al, [si]
    cmp al, 'a'
    jb imprimir          ; menor que 'a': no es minúscula
    cmp al, 'z'
    ja imprimir          ; mayor que 'z': tampoco
    and al, 0DFh         ; minúscula -> mayúscula
imprimir:
    mov dl, al
    mov ah, 02h
    int 21h
    inc si
    loop otra
fin:
    mov ax, 4C00h
    int 21h

pide  db 'Escribe algo: $'
salto db 13, 10, '$'
buf   db 40, 0, 40 dup(?)
`,
  },
  {
    id: "vocales",
    es: "Contar vocales",
    en: "Count vowels",
    src: `; Contar vocales: recorre la cadena con LODSB, que carga [SI] en AL y avanza SI,
; y cuenta las a, e, i, o, u. Termina al encontrar el '$' final.
; La cuenta se imprime en decimal con imprimir_ax.
org 100h

inicio:
    mov ah, 09h
    mov dx, offset frase
    int 21h
    mov si, offset frase
    xor bx, bx           ; BX = cuenta de vocales
    cld                  ; DF=0: SI avanza
siguiente:
    lodsb                ; AL = [SI]; SI = SI + 1
    cmp al, '$'
    je listo
    cmp al, 'a'
    je vocal
    cmp al, 'e'
    je vocal
    cmp al, 'i'
    je vocal
    cmp al, 'o'
    je vocal
    cmp al, 'u'
    jne siguiente
vocal:
    inc bx
    jmp siguiente
listo:
    mov ah, 09h
    mov dx, offset res
    int 21h
    mov ax, bx
    call imprimir_ax
    mov ax, 4C00h
    int 21h

${IMPRIMIR_AX}
frase db 'murcielago sin ortografia', 13, 10, '$'
res   db 'Vocales: $'
`,
  },
  {
    id: "burbuja",
    es: "Burbuja",
    en: "Bubble sort",
    src: `; Burbuja: ordena un array de bytes comparando cada elemento con su vecino
; e intercambiándolos (XCHG) si están al revés. Repite pasadas completas
; hasta que una no cambie nada. Imprime la lista antes y después.
org 100h

inicio:
    mov dx, offset antes
    mov ah, 09h
    int 21h
    call mostrar_lista
pasada:
    xor bl, bl           ; BL = 1 si hubo algún intercambio en esta pasada
    mov si, offset lista
    mov cx, n - 1        ; n - 1 parejas de vecinos
comparar:
    mov al, [si]
    cmp al, [si+1]
    jbe en_orden         ; [si] <= [si+1]: nada que hacer
    xchg al, [si+1]      ; intercambiar los dos bytes
    mov [si], al
    mov bl, 1
en_orden:
    inc si
    loop comparar
    test bl, bl
    jnz pasada           ; hubo cambios: otra pasada
    mov dx, offset despues
    mov ah, 09h
    int 21h
    call mostrar_lista
    mov ax, 4C00h
    int 21h

; mostrar_lista: imprime los n bytes de 'lista' separados por espacios.
mostrar_lista proc
    mov si, offset lista
    mov cx, n
otro:
    mov al, [si]
    mov ah, 0
    call imprimir_ax
    mov dl, ' '
    mov ah, 02h
    int 21h
    inc si
    loop otro
    ret
mostrar_lista endp

${IMPRIMIR_AX}
n       equ 8
lista   db 5, 3, 9, 1, 7, 2, 8, 6
antes   db 'Antes:   $'
despues db 13, 10, 'Despues: $'
`,
  },
  {
    id: "hex2dec",
    es: "Hex a decimal",
    en: "Hex to decimal",
    src: `; Hex a decimal: lee hasta 4 dígitos hexadecimales (INT 21h, AH=0Ah) y acumula
; el valor en BX: cada dígito nuevo desplaza lo anterior 4 bits (SHL BX, CL con
; CL=4, o sea x16) y se suma. El resultado se imprime en decimal.
org 100h

inicio:
    mov ah, 09h
    mov dx, offset pide
    int 21h
    mov ah, 0Ah
    mov dx, offset buf
    int 21h
    mov si, offset buf + 2   ; SI -> primer dígito
    mov cl, buf + 1          ; CX = dígitos leídos
    mov ch, 0
    xor bx, bx               ; BX = valor acumulado
    jcxz mostrar_valor
digito:
    mov al, [si]
    cmp al, '9'
    jbe numero
    and al, 0DFh         ; a..f -> A..F
    sub al, 'A' - 10     ; 'A' vale 10
    jmp sumar
numero:
    sub al, '0'
sumar:
    mov ah, 0
    push cx
    mov cl, 4
    shl bx, cl           ; BX = BX * 16
    pop cx
    add bx, ax
    inc si
    loop digito
mostrar_valor:
    mov ah, 09h
    mov dx, offset res
    int 21h
    mov ax, bx
    call imprimir_ax
    mov ax, 4C00h
    int 21h

${IMPRIMIR_AX}
pide db 'Hex (max 4 digitos): $'
res  db 13, 10, 'Decimal: $'
buf  db 5, 0, 5 dup(?)   ; 4 dígitos + el retorno de carro
`,
  },
  {
    id: "comparar",
    es: "Comparar cadenas",
    en: "Compare strings",
    src: `; Comparar cadenas: REPE CMPSB compara DS:SI con ES:DI byte a byte mientras
; sean iguales y queden bytes (CX). Al salir, ZF dice si la última pareja
; coincidió. Cambia la última letra de 'b' para ver 'iguales'.
org 100h

inicio:
    mov si, offset a
    mov di, offset b     ; en un .COM, ES = DS
    mov cx, largo
    cld
    repe cmpsb           ; repetir mientras [si] == [di] y CX > 0
    je iguales           ; ZF=1: hasta el último byte coincidió
    mov dx, offset msg_dist
    jmp mostrar_res
iguales:
    mov dx, offset msg_ig
mostrar_res:
    mov ah, 09h
    int 21h
    mov ax, 4C00h
    int 21h

a        db 'hola mundo'
largo    equ $ - a
b        db 'hola mundO'
msg_ig   db 'iguales', 13, 10, '$'
msg_dist db 'distintas', 13, 10, '$'
`,
  },
  {
    id: "teclas",
    es: "Bucle hasta ESC",
    en: "Loop until ESC",
    src: `; Bucle hasta ESC: INT 16h (AH=00h) espera una tecla y la devuelve en AL
; (AH = código de barrido). Cada tecla se repite en pantalla con INT 21h;
; ESC (1Bh) termina. Haz clic en la consola y escribe.
org 100h

inicio:
    mov ah, 09h
    mov dx, offset pide
    int 21h
leer:
    mov ah, 00h          ; BIOS: esperar una tecla
    int 16h
    cmp al, 1Bh          ; ESC
    je fin
    mov dl, al
    mov ah, 02h          ; eco
    int 21h
    jmp leer
fin:
    mov ah, 09h
    mov dx, offset adios
    int 21h
    mov ax, 4C00h
    int 21h

pide  db 'Escribe (ESC para salir): $'
adios db 13, 10, 'Adios', 13, 10, '$'
`,
  },
  {
    id: "parametros",
    es: "Parámetros por la pila",
    en: "Parameters on the stack",
    src: `; Parámetros por la pila: el que llama hace PUSH de los dos valores y CALL;
; el procedimiento los lee con [bp+4] y [bp+6] y los descarta con RET 4.
; Usa "Paso" y mira cómo cambia SP en cada PUSH, CALL y RET.
.model small
.stack 100h
.data
msg db 'Suma: $'
.code
main proc
    mov ax, @data
    mov ds, ax
    mov ah, 09h
    lea dx, msg
    int 21h
    mov ax, 1500
    push ax              ; segundo parámetro -> quedará en [bp+6]
    mov ax, 2750
    push ax              ; primer parámetro -> quedará en [bp+4]
    call sumar
    call imprimir_ax     ; AX = 4250
    mov ax, 4C00h
    int 21h
main endp

; sumar: AX = [bp+4] + [bp+6]. RET 4 quita los dos parámetros de la pila.
sumar proc
    push bp
    mov bp, sp           ; [bp] = BP guardado, [bp+2] = retorno, [bp+4] y [bp+6] = parámetros
    mov ax, [bp+4]
    add ax, [bp+6]
    pop bp
    ret 4
sumar endp

${IMPRIMIR_AX}
end main
`,
  },
];

export const DEFAULT_SRC = EXAMPLES[0].src;
