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

## 10. なんクリ and its footnotes

1. Open the settings and choose モード > なんクリ.
2. Type `吾輩は猫である。名前はまだ無い。`. Select `猫`, right click it and choose 注釈を作成.
3. Type `飼い主は苦沙弥先生。` with the Japanese input method, then press Return.
4. Select `無い`, choose 注釈を作成, type `この時点では。` and press Return.
5. Scroll the text with the wheel or the trackpad, over the upper tier and over the lower tier.
6. Save with Cmd+S and read the file with `cat`.
7. Choose モード > 縦組, then モード > なんクリ again.
8. Right click the second note and choose 注釈を削除.

Expected: the window has two tiers, the text in the upper 70 % and the notes below a pale rule.
After step 2 a thin line runs beside `猫` with a small 1 after it, no character of the text moves,
and the caret is in an empty note under that column. The candidate window in step 3 opens beside
the note, not over it. Return puts the caret back in the text just after `猫`. The second note
sits to the left of the first and does not overlap it. In step 5 the notes move with the text.
The file from step 6 is

```
吾輩は猫[^1]である。名前はまだ無い[^2]。

[^1]: 猫：飼い主は苦沙弥先生。
[^2]: 無い：この時点では。
```

In step 7 縦組 shows that same text, markers and footnote lines included, and なんクリ shows the
two notes again. After step 8 the second line and its number are gone and the text is unchanged.
