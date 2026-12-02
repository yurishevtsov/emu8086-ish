export function hex(v: number, width = 4): string {
  return (v >>> 0).toString(16).toUpperCase().padStart(width, "0");
}

export function hexByte(v: number): string {
  return hex(v & 0xff, 2);
}

export function hexWord(v: number): string {
  return hex(v & 0xffff, 4);
}

/** Printable ASCII for the hexdump and the console; control bytes become a dot or a space. */
export function ascii(code: number, blank = "."): string {
  if (code >= 0x20 && code < 0x7f) return String.fromCharCode(code);
  if (code >= 0xa0 && code <= 0xff) return String.fromCharCode(code);
  return blank;
}
