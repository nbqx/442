export interface Draft {
  readonly text: string;
  readonly updatedAt: number;
}

const DB_NAME = "memo";
const STORE = "draft";
const KEY = "current";
const DEBOUNCE_MS = 1000;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = f(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

function isDraft(v: unknown): v is Draft {
  return typeof v === "object" && v !== null && "text" in v && typeof v.text === "string" && "updatedAt" in v && typeof v.updatedAt === "number";
}

export async function restoreDraft(): Promise<Draft | null> {
  try {
    const found: unknown = await withStore("readonly", (s) => s.get(KEY));
    return isDraft(found) ? found : null;
  } catch {
    return null;
  }
}

export async function clearDraft(): Promise<void> {
  try {
    await withStore("readwrite", (s) => s.delete(KEY));
  } catch {
    return;
  }
}

async function putDraft(text: string): Promise<void> {
  try {
    await withStore("readwrite", (s) => s.put({ text, updatedAt: Date.now() } satisfies Draft, KEY));
  } catch {
    return;
  }
}

export interface DraftKeeper {
  /** A draft exists exactly while the document has unsaved text. The last call within the debounce wins. */
  schedule(text: string | null): void;
}

export function createDraftKeeper(): DraftKeeper {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    schedule(text) {
      clearTimeout(timer);
      timer = setTimeout(() => void (text === null ? clearDraft() : putDraft(text)), DEBOUNCE_MS);
    },
  };
}
