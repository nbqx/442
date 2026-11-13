import { describe, expect, it } from "vitest";
import { decode, encode } from "../src/host/codec";

const utf8 = (s: string) => new TextEncoder().encode(s);
const withBom = (b: Uint8Array) => Uint8Array.from([0xef, 0xbb, 0xbf, ...b]);

describe("decode", () => {
  it("reads UTF-8 without a BOM", () => {
    expect(decode(utf8("こんにちは\n世界"))).toEqual({ text: "こんにちは\n世界", eol: "\n", encoding: "utf-8" });
  });

  it("strips and records a UTF-8 BOM", () => {
    expect(decode(withBom(utf8("あ")))).toEqual({ text: "あ", eol: "\n", encoding: "utf-8-bom" });
  });

  it("normalises CRLF and records it", () => {
    expect(decode(utf8("a\r\nb\r\n"))).toEqual({ text: "a\nb\n", eol: "\r\n", encoding: "utf-8" });
  });

  it("normalises a lone CR and records it", () => {
    expect(decode(utf8("a\rb\r"))).toEqual({ text: "a\nb\n", eol: "\r", encoding: "utf-8" });
  });

  it("records the dominant line ending of a mixed file and normalises all of them", () => {
    expect(decode(utf8("a\r\nb\r\nc\nd"))).toMatchObject({ text: "a\nb\nc\nd", eol: "\r\n" });
  });

  it("falls back to Shift_JIS when the bytes are not valid UTF-8", () => {
    const sjis = Uint8Array.from([0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea, 0x0d, 0x0a]);
    expect(decode(sjis)).toEqual({ text: "日本語\n", eol: "\r\n", encoding: "shift_jis" });
  });
});

describe("encode", () => {
  it("round-trips UTF-8, BOM and line endings", () => {
    for (const bytes of [utf8("あ\nい"), withBom(utf8("あ\r\nい\r\n")), utf8("x\ry\r"), utf8("\tあ\t\tい\t\r\n\t")]) {
      expect(encode(decode(bytes))).toEqual(bytes);
    }
  });

  it("writes Shift_JIS content back as UTF-8", () => {
    const doc = decode(Uint8Array.from([0x82, 0xa0]));
    expect(encode({ ...doc, encoding: "utf-8" })).toEqual(utf8("あ"));
  });
});
