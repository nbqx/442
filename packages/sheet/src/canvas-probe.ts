import { figureInk, type FaceProbe, type FigureInk, type GlyphHeights } from "./latin";
import { quoted } from "./families";

const SAMPLE = "Hamburgefonstiv";
const INSTALLED_SAMPLE = "Hamburgefonstiv 0123";
const HEIGHT_PX = 200;
const WIDTH = 900;
const HEIGHT = 140;
const BASELINE = 100;

/** Measures with a 2D canvas of `doc`. Returns null when the document has none. */
export function canvasFaceProbe(doc: Document): FaceProbe | null {
  const canvas = doc.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const c = canvas.getContext("2d", { willReadFrequently: true });
  if (c === null) return null;
  c.textAlign = "left";
  const widthIn = (font: string): number => {
    c.font = font;
    return c.measureText(INSTALLED_SAMPLE).width;
  };
  return {
    installed(family) {
      // Both generic faces, so a family that happens to match one of them still differs from the other.
      return ["monospace", "serif"].some((generic) => Math.abs(widthIn(`72px ${quoted(family)}, ${generic}`) - widthIn(`72px ${generic}`)) > 0.5);
    },
    heights(families): GlyphHeights {
      c.font = `${HEIGHT_PX}px ${families}`;
      return { cap: c.measureText("H").actualBoundingBoxAscent / HEIGHT_PX, x: c.measureText("x").actualBoundingBoxAscent / HEIGHT_PX };
    },
    figures(families): FigureInk {
      c.font = `${HEIGHT_PX}px ${families}`;
      return figureInk((figure) => {
        const m = c.measureText(figure);
        return { left: -m.actualBoundingBoxLeft / HEIGHT_PX, right: m.actualBoundingBoxRight / HEIGHT_PX };
      });
    },
    density(families, sizePx) {
      c.clearRect(0, 0, WIDTH, HEIGHT);
      c.font = `${sizePx}px ${families}`;
      c.textBaseline = "alphabetic";
      const width = Math.max(1, Math.min(WIDTH, Math.ceil(c.measureText(SAMPLE).width)));
      c.fillText(SAMPLE, 0, BASELINE);
      const data = c.getImageData(0, 0, width, HEIGHT).data;
      let ink = 0;
      for (let i = 3; i < data.length; i += 4) ink += data[i] ?? 0;
      return ink / 255 / (width * sizePx);
    },
  };
}
