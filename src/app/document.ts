import type { DocText, FileRef, Host } from "../host/types";
import type { SheetHandle } from "@memo/sheet";

export interface DocumentSession {
  newDoc(): void;
  open(): Promise<void>;
  save(): Promise<void>;
  saveAs(): Promise<void>;
  isDirty(): boolean;
  /** Replaces the text as an unsaved document, used to restore a draft. */
  adoptUnsaved(text: string): void;
  title(): string;
}

export function titleFor(name: string | null, dirty: boolean): string {
  return `${dirty ? "● " : ""}${name ?? "無題"}`;
}

interface OpenState {
  ref: FileRef | null;
  eol: DocText["eol"];
  encoding: DocText["encoding"];
  savedText: string;
}

export function createDocumentSession(sheet: SheetHandle, host: Host, onState: () => void): DocumentSession {
  const state: OpenState = { ref: null, eol: "\n", encoding: "utf-8", savedText: "" };
  const snapshot = (): DocText => ({ text: sheet.text(), eol: state.eol, encoding: state.encoding === "shift_jis" ? "utf-8" : state.encoding });
  const afterSave = (ref: FileRef | null, doc: DocText): void => {
    if (ref === null) return;
    state.ref = ref;
    state.encoding = doc.encoding;
    state.savedText = doc.text;
    onState();
  };
  return {
    newDoc() {
      state.ref = null;
      state.eol = "\n";
      state.encoding = "utf-8";
      state.savedText = "";
      sheet.setText("");
      onState();
    },
    async open() {
      const opened = await host.files.open();
      if (opened === null) return;
      state.ref = opened.ref;
      state.eol = opened.doc.eol;
      state.encoding = opened.doc.encoding;
      state.savedText = opened.doc.text;
      sheet.setText(opened.doc.text);
      onState();
    },
    async save() {
      const doc = snapshot();
      afterSave(await host.files.save(state.ref, doc), doc);
    },
    async saveAs() {
      const doc = snapshot();
      afterSave(await host.files.saveAs(doc, state.ref?.name ?? "memo.txt"), doc);
    },
    isDirty: () => sheet.text() !== state.savedText,
    adoptUnsaved(text) {
      state.ref = null;
      state.savedText = "";
      sheet.setText(text);
      onState();
    },
    title: () => titleFor(state.ref?.name ?? null, sheet.text() !== state.savedText),
  };
}
