import type { DocText, Eol } from "./types";

const BOM = [0xef, 0xbb, 0xbf] as const;

function hasBom(bytes: Uint8Array): boolean {
  return BOM.every((b, i) => bytes[i] === b);
}

function dominantEol(text: string): Eol {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const cr = (text.match(/\r(?!\n)/g) ?? []).length;
  const lf = (text.match(/(?<!\r)\n/g) ?? []).length;
  if (crlf > lf && crlf >= cr) return "\r\n";
  if (cr > lf && cr > crlf) return "\r";
  return "\n";
}

export function decode(bytes: Uint8Array): DocText {
  const bom = hasBom(bytes);
  let raw: string;
  let encoding: DocText["encoding"];
  if (bom) {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(BOM.length));
    encoding = "utf-8-bom";
  } else {
    try {
      raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      encoding = "utf-8";
    } catch {
      raw = new TextDecoder("shift_jis").decode(bytes);
      encoding = "shift_jis";
    }
  }
  return { text: raw.replace(/\r\n?/g, "\n"), eol: dominantEol(raw), encoding };
}

export function encode(doc: DocText): Uint8Array {
  const body = new TextEncoder().encode(doc.eol === "\n" ? doc.text : doc.text.replace(/\n/g, doc.eol));
  if (doc.encoding !== "utf-8-bom") return body;
  const out = new Uint8Array(BOM.length + body.length);
  out.set(BOM, 0);
  out.set(body, BOM.length);
  return out;
}
