import { describe, expect, it } from "vitest";
import { fileOffsetIn, noteOrder, parseAnnotated, textOffsetIn, writeAnnotated, type Annotated, type NoteEntry } from "../src/app/annotated";

const EXAMPLE = "吾輩は猫[^1]である。名前はまだ無い[^2]。\n\n[^1]: 猫：ネコ科の動物。\n[^2]: 無い：この時点では。";
const EXAMPLE_TEXT = "吾輩は猫である。名前はまだ無い。";

const note = (start: number, end: number, text: string): NoteEntry => ({ range: { start, end }, note: text });
const strings = (doc: Annotated): string[] => doc.notes.map((n) => doc.text.slice(n.range.start, n.range.end));
const untouched = (file: string): void => expect(parseAnnotated(file)).toEqual({ text: file, notes: [] });

describe("parseAnnotated", () => {
  it("takes the markers and the notes block out of the text and anchors each note on its string", () => {
    const doc = parseAnnotated(EXAMPLE);
    expect(doc.text).toBe(EXAMPLE_TEXT);
    expect(doc.notes).toEqual([note(3, 4, "ネコ科の動物。"), note(13, 15, "この時点では。")]);
    expect(strings(doc)).toEqual(["猫", "無い"]);
  });

  it("returns a file with no notes as its own text", () => {
    untouched("ただの文章。\n\n二段落目。\n");
    untouched("");
  });

  it("keeps a note whose string is not before its marker, with an empty range at the marker", () => {
    const doc = parseAnnotated("吾輩は猫[^1]である。\n\n[^1]: 犬：ちがう字。");
    expect(doc).toEqual({ text: "吾輩は猫である。", notes: [note(4, 4, "ちがう字。")] });
  });

  it("orders notes by their strings, whatever the numbers and the order of the lines say", () => {
    const doc = parseAnnotated("甲[^7]乙[^3]\n\n[^3]: 乙：二つ目\n[^7]: 甲：一つ目");
    expect(doc.notes.map((n) => n.note)).toEqual(["一つ目", "二つ目"]);
  });

  it("anchors two notes whose markers sit side by side on the text before both", () => {
    const doc = parseAnnotated("猫犬[^1][^2]\n\n[^1]: 犬：a\n[^2]: 猫犬：b");
    expect(doc.text).toBe("猫犬");
    expect(doc.notes).toEqual([note(0, 2, "b"), note(1, 2, "a")]);
  });

  it("reads the notes as Markdown footnotes and no other Markdown", () => {
    const doc = parseAnnotated("# 吾輩は猫[^1]である\n\n- **名前**はまだ無い\n\n[^1]: 猫：飼い主は苦沙弥先生。");
    expect(doc).toEqual({ text: "# 吾輩は猫である\n\n- **名前**はまだ無い", notes: [note(5, 6, "飼い主は苦沙弥先生。")] });
    expect(writeAnnotated(doc)).toBe("# 吾輩は猫[^1]である\n\n- **名前**はまだ無い\n\n[^1]: 猫：飼い主は苦沙弥先生。");
  });

  it("drops one newline after the block's last line", () => {
    expect(parseAnnotated(`${EXAMPLE}\n`)).toEqual(parseAnnotated(EXAMPLE));
  });

  describe("what is not a note stays in the text", () => {
    it("a marker with no note line", () => untouched("猫[^1]である。"));
    it("a marker whose line belongs to another number", () => {
      const doc = parseAnnotated("猫[^1]と犬[^2]\n\n[^2]: 犬：いぬ");
      expect(doc).toEqual({ text: "猫[^1]と犬", notes: [note(6, 7, "いぬ")] });
    });
    it("a note line with no marker, beside one that has its marker", () => {
      const doc = parseAnnotated("猫[^1]\n\n[^1]: 猫：ねこ\n[^2]: 犬：いぬ");
      expect(doc).toEqual({ text: "猫\n\n[^2]: 犬：いぬ", notes: [note(0, 1, "ねこ")] });
    });
    it("a number that heads two lines", () => untouched("猫[^1]\n\n[^1]: 猫：a\n[^1]: 猫：b"));
    it("a number that marks two places", () => untouched("猫[^1]と猫[^1]\n\n[^1]: 猫：a"));
    it("a duplicate number beside a good note", () => {
      const doc = parseAnnotated("猫[^1]犬[^2]鳥[^1]\n\n[^1]: 猫：a\n[^2]: 犬：b");
      expect(doc).toEqual({ text: "猫[^1]犬鳥[^1]\n\n[^1]: 猫：a", notes: [note(5, 6, "b")] });
    });
    it("a notes block that is not at the end", () => untouched("猫[^1]\n\n[^1]: 猫：ねこ\n\nあとがき"));
    it("a notes block with no blank line before it", () => untouched("猫[^1]\n[^1]: 猫：ねこ"));
    it("a file that is only a notes block", () => {
      untouched("[^1]: 猫：ねこ\n[^2]: 犬：いぬ");
      untouched("\n\n[^1]: 猫：ねこ");
    });
    it("a line that starts like a note and has no colon", () => untouched("猫[^1]\n\n[^1]猫 ねこ"));
    it("a line with no space after the footnote's colon", () => untouched("猫[^1]\n\n[^1]:猫：ねこ"));
    it("a line with a fullwidth colon in place of the footnote's", () => untouched("猫[^1]\n\n[^1]：猫：ねこ"));
    it("a marker written with other digits than its line", () => untouched("猫[^01]\n\n[^1]: 猫：ねこ"));
    it("a marker inside the block, which is not in the body", () => untouched("猫\n\n[^1]: 猫：ねこ[^1]"));
  });

  describe("the fullwidth colon", () => {
    it("in the note belongs to the note", () => {
      const doc = parseAnnotated("猫[^1]\n\n[^1]: 猫：学名：Felis catus");
      expect(doc.notes).toEqual([note(0, 1, "学名：Felis catus")]);
    });
    it("in the string is written with a backslash and read back", () => {
      const doc: Annotated = { text: "時刻は午後：三時だ", notes: [note(3, 8, "午後の三時")] };
      const file = writeAnnotated(doc);
      expect(file).toBe("時刻は午後：三時[^1]だ\n\n[^1]: 午後\\：三時：午後の三時");
      expect(parseAnnotated(file)).toEqual(doc);
    });
    it("in a string that repeats itself around the colon is still read as one string", () => {
      const doc: Annotated = { text: "犬：犬", notes: [note(0, 3, "犬：犬とは")] };
      expect(parseAnnotated(writeAnnotated(doc))).toEqual(doc);
    });
  });

  it("reads a backslash before any other character as a backslash", () => {
    const doc = parseAnnotated("C:\\Users[^1]\n\n[^1]: C:\\Users：フォルダ");
    expect(doc).toEqual({ text: "C:\\Users", notes: [note(0, 8, "フォルダ")] });
  });
});

describe("writeAnnotated", () => {
  it("writes the example in the agreed format", () => {
    expect(writeAnnotated({ text: EXAMPLE_TEXT, notes: [note(3, 4, "ネコ科の動物。"), note(13, 15, "この時点では。")] })).toBe(EXAMPLE);
  });

  it("returns the text alone when there are no notes", () => {
    expect(writeAnnotated({ text: "猫[^1]\n", notes: [] })).toBe("猫[^1]\n");
  });

  it("numbers by the order of the strings, not of the notes it was given", () => {
    const file = writeAnnotated({ text: "甲乙", notes: [note(1, 2, "乙の注"), note(0, 1, "甲の注")] });
    expect(file).toBe("甲[^1]乙[^2]\n\n[^1]: 甲：甲の注\n[^2]: 乙：乙の注");
  });

  it("passes over a number the text itself spells, so that marker stays text", () => {
    const doc: Annotated = { text: "本文に[^1]と書いた猫", notes: [note(11, 12, "ねこ")] };
    const file = writeAnnotated(doc);
    expect(file).toBe("本文に[^1]と書いた猫[^2]\n\n[^2]: 猫：ねこ");
    expect(parseAnnotated(file)).toEqual(doc);
  });

  it("writes a string that spans a paragraph break on one line", () => {
    const doc: Annotated = { text: "上の行\n下の行", notes: [note(2, 5, "行またぎ")] };
    expect(writeAnnotated(doc).split("\n").at(-1)).toBe("[^1]: 行\\n下：行またぎ");
    expect(parseAnnotated(writeAnnotated(doc))).toEqual(doc);
  });

  it("keeps a note whose string was deleted, with an empty string", () => {
    const doc: Annotated = { text: "吾輩はである", notes: [note(3, 3, "ねこ")] };
    expect(writeAnnotated(doc)).toBe("吾輩は[^1]である\n\n[^1]: ：ねこ");
    expect(parseAnnotated(writeAnnotated(doc))).toEqual(doc);
  });

  it("keeps notes on an empty text", () => {
    const doc: Annotated = { text: "", notes: [note(0, 0, "a"), note(0, 0, "b")] };
    expect(parseAnnotated(writeAnnotated(doc))).toEqual(doc);
  });

  it("keeps a text that ends with blank lines or with lines that look like notes", () => {
    for (const text of ["猫\n", "猫\n\n", "猫\n\n[^9]: 犬：いぬ", "猫\n[^9]: 犬：いぬ", "\n"]) {
      const doc: Annotated = { text, notes: [note(0, text.startsWith("猫") ? 1 : 0, "ねこ")] };
      expect(parseAnnotated(writeAnnotated(doc)), JSON.stringify(text)).toEqual(doc);
    }
  });
});

describe("round trips", () => {
  const HOSTILE = [
    EXAMPLE,
    "猫[^1]と犬[^2]\n\n[^2]: 犬：いぬ",
    "猫[^1]\n\n[^1]: 猫：ねこ\n[^2]: 犬：いぬ",
    "猫[^1]犬[^2]鳥[^1]\n\n[^1]: 猫：a\n[^2]: 犬：b",
    "猫[^5]犬[^3]\n\n[^3]: 犬：b\n[^5]: 猫：a\n",
    "甲[^1]\n\n[^9]: x：y\n\n[^1]: 甲：a",
    "猫[^2][^1]\n\n[^1]: ：empty\n[^2]: 犬：mismatch",
    "[^1]: \n\n[^1]: ：冒頭",
    "a\\：b[^1]\n\n[^1]: a\\\\\\：b：バックスラッシュ",
  ];

  it("writing what was parsed gives a file that parses to the same value", () => {
    for (const file of HOSTILE) {
      const doc = parseAnnotated(file);
      expect(parseAnnotated(writeAnnotated(doc)), file).toEqual(doc);
    }
  });

  it("a file already in the written form comes back byte for byte", () => {
    for (const file of [EXAMPLE, "ただの文章。\n", "猫[^1]である。"]) expect(writeAnnotated(parseAnnotated(file))).toBe(file);
  });

  it("holds for texts and notes built from the format's own characters", () => {
    const PIECES = ["猫", "犬", "：", "\\", "\n", "\n\n", "[^1]", "[^2]", "[^", "]", "1", "n", "[^3]: 犬：鳥", "a"];
    let seed = 20261114;
    const next = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    for (let round = 0; round < 3000; round++) {
      const text = Array.from({ length: next(12) }, () => PIECES[next(PIECES.length)] ?? "").join("");
      const notes = Array.from({ length: 1 + next(4) }, (_, i) => {
        const a = next(text.length + 1);
        const b = next(text.length + 1);
        return note(Math.min(a, b), Math.max(a, b), `注${i}${PIECES[next(4)] ?? ""}`);
      });
      const doc: Annotated = { text, notes: [...notes].sort(noteOrder) };
      const file = writeAnnotated(doc);
      expect(parseAnnotated(file), JSON.stringify(file)).toEqual(doc);
    }
  });
});

describe("caret positions across the two forms", () => {
  it("maps a file position to the same place in the text", () => {
    expect(textOffsetIn(EXAMPLE, 0)).toBe(0);
    expect(textOffsetIn(EXAMPLE, 4)).toBe(4);
    expect(textOffsetIn(EXAMPLE, 6)).toBe(4);
    expect(textOffsetIn(EXAMPLE, 8)).toBe(4);
    expect(textOffsetIn(EXAMPLE, 9)).toBe(5);
    expect(textOffsetIn(EXAMPLE, EXAMPLE.indexOf("。\n\n") + 1)).toBe(EXAMPLE_TEXT.length);
    expect(textOffsetIn(EXAMPLE, EXAMPLE.length)).toBe(EXAMPLE_TEXT.length);
  });

  it("maps a text position to the same place in the file, after the marker at a string's end", () => {
    const doc = parseAnnotated(EXAMPLE);
    expect(fileOffsetIn(doc, 0)).toBe(0);
    expect(fileOffsetIn(doc, 3)).toBe(3);
    expect(fileOffsetIn(doc, 4)).toBe(8);
    expect(fileOffsetIn(doc, 5)).toBe(9);
    expect(fileOffsetIn(doc, EXAMPLE_TEXT.length)).toBe(EXAMPLE.indexOf("\n\n"));
  });

  it("is the identity for a file with no notes", () => {
    expect(textOffsetIn("猫[^1]である", 5)).toBe(5);
    expect(fileOffsetIn({ text: "猫である", notes: [] }, 3)).toBe(3);
  });

  it("goes there and back for every position of the text", () => {
    const doc = parseAnnotated(EXAMPLE);
    for (let at = 0; at <= doc.text.length; at++) expect(textOffsetIn(EXAMPLE, fileOffsetIn(doc, at))).toBe(at);
  });
});
