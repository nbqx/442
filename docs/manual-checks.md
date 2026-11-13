# Manual checks for the desktop app

The self-test (`pnpm selftest:tauri`) runs inside the real WebView, but it cannot press keys,
open native dialogs, or use an input method. A person runs the checks below on macOS.

Start the app from the repository root:

```sh
pnpm tauri:dev
```

Each check lists the steps, then what you should see. Write down any difference.

## 1. First paint

1. Start the app and watch the window as it opens.

Expected: the window is titled `memo`. It shows white paper that fills the window. No black or
grey frame shows before the paper. A caret blinks at the top left.

## 2. Edit menu with the keyboard

1. Type `あいうえお` (or `abcde`).
2. Press Cmd+A.
3. Press Cmd+C.
4. Press the Right arrow, then Cmd+V.
5. Select the last two characters with Shift+Left twice, then press Cmd+X.
6. Paste with Cmd+V.

Expected: Cmd+A selects all the text, and the selection is drawn. After step 4 the text appears
twice. Step 5 removes two characters. Step 6 puts them back.

## 3. Edit menu with the mouse

1. Repeat check 2. Use the menu bar's Edit menu instead of the keys: Select All, Copy, Paste
   and Cut.

Expected: the same results as check 2. The Edit menu has Cut, Copy, Paste and Select All only.
It has no Undo and no Redo.

## 4. Undo and redo reach the sheet

1. Type `a`, `b`, `c` as three separate keystrokes, with a pause between each.
2. Press Cmd+Z three times.
3. Press Shift+Cmd+Z once.

Expected: each Cmd+Z removes one change, so the text goes from `abc` to empty in steps. Shift+Cmd+Z
brings back the last removed change. The menu bar's Edit menu does not flash, because it has no
Undo item.

## 5. Japanese input in horizontal writing

1. Turn on the Japanese input method (for example, the macOS Japanese – Romaji input).
2. Type `nihongo` and press Space to show the candidate window.
3. Choose a candidate and press Return.

Expected: the composing text is underlined at the caret. The candidate window opens just below
the composing text, not at the corner of the window or the screen. After Return, the chosen
text stays and the underline goes away. One Cmd+Z removes the whole committed word.

## 6. Japanese input in vertical writing

1. Open the settings (right click, then 設定…) and set 組方向 to vertical.
2. Repeat check 5.

Expected: the composing text is underlined beside the column. Write down where the candidate
window opens: beside the composing text, or somewhere else. WebKit places it from the caret
rectangle, so a wrong place means the hidden textarea is not following the caret.

## 7. Right click and Ctrl+click

1. With no selection, right click on the paper.
2. Press Esc. Ctrl+click on the paper.
3. Select a word and right click on it.
4. Start a Japanese composition (check 5, step 2), then right click.

Expected: steps 1 and 2 open the same context menu at the pointer. The selection does not move.
Step 3 shows Copy, Paste and Cut only. In step 4 no menu opens and the composition stays.
WebKit's own context menu (Reload, Inspect Element) never appears.

## 8. Open and save dialogs

1. Choose ファイル > 開く… from the context menu.
2. Choose a UTF-8 `.txt` file.
3. Change a character, then press Cmd+S.
4. Choose ファイル > 別名で保存…, and save as a new name in another folder.
5. Press Cancel in each dialog once.

Expected: the open dialog is a sheet attached to the window and lists text files. The file's
text appears, and the window title is the file name. After Cmd+S no dialog opens, and the file on
disk has the change (check it with `cat`). Save As writes the new file and the title changes to
the new name. Cancel leaves the document and the title unchanged. A Shift_JIS file opens with
readable text.

## 9. Font list

1. Open the settings and open the 書体 dropdown.

Expected: the list opens within a second or two and shows installed Japanese families first.
Every family in the list changes the text when you choose it. Write down a family that does not.

## 10. Full screen

Run this in the bundled app or `pnpm tauri:dev`, with the window focused. The self-test enters and
leaves full screen too, but the process it starts is not an activated app, so it cannot show what
a person sees when the window returns.

1. Type `あいうえお`, then press the Left arrow twice so the caret sits inside the text.
2. Right click the sheet. The last group lists 全画面表示 above 設定…, with no ✓. The hint reads
   ⌃⌘F.
3. Choose 全画面表示. Then right click again.
4. Press Ctrl+Cmd+F, then right click.
5. Click the green window button to leave full screen, then right click.
6. Enter full screen, open the menu, and click the green button without closing the menu.
7. Type `か` after each step above that returns to the window.

Expected: step 3 fills the screen, hides the menu bar, and the menu is closed. The next menu shows
✓. Step 4 leaves full screen and the ✓ is gone. Step 5 shows ✓ only if the window is in full
screen. Step 6 leaves no menu open. In every case the caret is where you left it and `か` goes
there. Write down any step where the caret jumps to the start of the text or typing does nothing
until you click: the self-test saw the caret move to 0 and the window lose focus on leaving full
screen, and this check tells whether a person sees it too.
