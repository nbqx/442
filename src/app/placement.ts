/** A note to be placed in the lower tier, in viewport px along the horizontal axis. */
export interface NoteBox {
  readonly id: number;
  /** The centre of the text column that holds the end of the note's string. */
  readonly column: number;
  /** From the right edge of the note's first column to the left edge of its last. */
  readonly width: number;
}

export interface PlacedNote {
  readonly id: number;
  readonly left: number;
  readonly right: number;
}

export interface Placement {
  /** The width of a note's first column: the note's type size. */
  readonly column: number;
  /** The least blank between two notes. */
  readonly gap: number;
  /**
   * The text's left end, past which nothing can be scrolled into view. No note reaches left of it:
   * the notes of the text's last columns start further right instead.
   */
  readonly floor: number;
}

/**
 * Where each note goes. `boxes` are in reading order, which runs from right to left. A note's first
 * column is centred under its string's column, or it starts further left when the note before it is
 * in the way. Then, from the text's end back, any note that would pass the floor is moved right,
 * pushing the notes before it.
 */
export function placeNotes(boxes: readonly NoteBox[], rule: Placement): PlacedNote[] {
  const rights: number[] = [];
  let room = Infinity;
  for (const box of boxes) {
    const right = Math.min(box.column + rule.column / 2, room);
    rights.push(right);
    room = right - box.width - rule.gap;
  }
  let floor = rule.floor;
  for (let i = boxes.length - 1; i >= 0; i--) {
    const width = boxes[i]?.width ?? 0;
    const right = Math.max(rights[i] ?? 0, floor + width);
    rights[i] = right;
    floor = right + rule.gap;
  }
  return boxes.map((box, i) => ({ id: box.id, left: (rights[i] ?? 0) - box.width, right: rights[i] ?? 0 }));
}

/** The width a note takes before it has been laid out: its characters in full columns, with no line breaking rule applied. */
export function estimatedWidth(characters: number, perColumn: number, em: number, pitch: number): number {
  const columns = Math.max(1, Math.ceil(characters / Math.max(1, perColumn)));
  return (columns - 1) * pitch + em;
}

/** The notes that reach into the window, widened by `around` px on each side. */
export function notesInView(placed: readonly PlacedNote[], width: number, around: number): Set<number> {
  return new Set(placed.filter((note) => note.right > -around && note.left < width + around).map((note) => note.id));
}
