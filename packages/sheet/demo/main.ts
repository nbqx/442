import { DEFAULT_APPEARANCE, autoLatin, canvasFaceProbe, mount, range, type SheetChange, type SheetHandle } from "../src/index";

declare global {
  interface Window {
    sheet: SheetHandle;
    sheetApi: {
      readonly mount: typeof mount;
      readonly range: typeof range;
      readonly DEFAULT_APPEARANCE: typeof DEFAULT_APPEARANCE;
      readonly autoLatin: typeof autoLatin;
      readonly canvasFaceProbe: typeof canvasFaceProbe;
    };
    sheetChanges: SheetChange[];
  }
}

const SAMPLE =
  "吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。「何でも薄暗い」じめじめした所で、" +
  "Hello world と泣いていた事だけは記憶している……。2024年12月3日、（そして）『終わり』。\n\n" +
  "二つ目の段落。ここから書く。";

const paper = document.getElementById("paper");
if (paper === null) throw new Error("the demo page has no #paper element");

const sheet = mount(paper, { text: SAMPLE, appearance: DEFAULT_APPEARANCE });
window.sheet = sheet;
window.sheetApi = { mount, range, DEFAULT_APPEARANCE, autoLatin, canvasFaceProbe };
window.sheetChanges = [];
sheet.onChange((change) => window.sheetChanges.push(change));
sheet.focus();
