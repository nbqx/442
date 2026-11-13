# todo (poteto-mode / Feature playbook)

- [x] 1. `how` over the affected subsystem. — skip: greenfield。対象は stone_engine_js のみで、README と src/{index,vanilla,engine,types,context}.ts を直接読んだ
- [x] 2. `architect` for parallel design exploration. — 4 案 + 審査役。土台は候補 1。docs/design/ に確定版
- [ ] 3. Write the throughput checkpoint as four todo items.
  - [x] Blocking first steps. — 骨組み(pnpm workspace、packages/sheet の入口と境界)と、レイアウト層のテスト(段落の同等性、マス目の整列)。これが通るまでキャレットの実装に入らない
  - [x] Independent workstreams. — (a) packages/sheet のレイアウト層 (b) src-tauri の殻と WebKit スパイク。ファイルが重ならないので並行。エディタの DOM 層とアプリ層は (a) の後に直列
  - [x] Shared mutable state. — 委譲先ごとに別の worktree と別のブランチ。共有するのは main の最初のコミットだけ
  - [x] Smallest safe decomposition. — 1) レイアウト層 2) エディタ DOM 層 3) アプリ層(設定、コマンド木、パレット、検索、ファイル、フォント) 4) Tauri 統合。各段階はテストか実画面の確認で閉じる
- [ ] 4. Delegate code-writing to a subagent using your configured feature model with a specific scope.
- [ ] 5. Verify on the matching surface. "Inconclusive" or wrong-surface is not a pass. Flag it.
- [ ] 6. Rebase into small, ordered commits. Stack follow-ups.
- [ ] 7. If the design is contested, `interrogate` before shipping.
- [ ] 8. Run **Opening a PR**.

## 調査でわかったこと

- stone-engine.js 0.3.1 は npm 公開済み。表示専用で、編集機能(カーソル・選択)は移植されていない
- `layoutText()` が文字ごとの `runs`(position / frame / line)を返す。`closestRunIndex(point)`、`firstRunFrame(line)`、`lineRanges()` があり、キャレットと選択を自前で描く材料はそろっている
- 参考の fastdiff は Tauri 2、`apps/desktop/src-tauri`、bundle targets に deb / appimage を含む。Linux のクロスビルドはやらないと決めてある

## 追加要求

- 縦書きと横書きを切り替えられること(ユーザーから 2 通目の指示)
- ProseMirror は使わない(ユーザーと合意)
- 原稿用紙のマス目表示を切り替えられること(ユーザーから 3 通目の指示)
- フォントを OS にインストールされているものから選べること(ユーザーから 4 通目の指示)

## 実測(スパイク。ヘッドレス Chrome 157、18px、640px、justify、5 回の中央値)

layout + svgString + innerHTML の合計。約 450 字 3.7ms、約 5,400 字 40ms、約 2 万字 172ms(横)/ 138ms(縦)、約 10 万字 826ms / 845ms。
結論: 全文の組み直しは 5 千字あたりで 1 フレームを超える。段落ごとに組み、見えている段落だけ描く。WebKit では未計測。
スパイクは scratchpad/spike/index.html。
- 操作はメニューバーではなく、ホットキーで出るドリルダウン式のフローティングウィンドウから行う(ユーザーから 5 通目の指示)
- 文字サイズと行間を変えられること(ユーザーから 6 通目の指示)
- レンダリングと編集の部分を、ほかのアプリから使えるモジュールとして切り出せるようにする。切り出し作業は後回しでよいが、境界は最初から守る(ユーザーから 7 通目の指示)
- まずビルドして単体の index.html で動く形にする。そのあと同じビルドを Tauri で包む(ユーザーから 8 通目の指示)
- undo は自前で持つ(1 回めの WebKit 実測のあと、ユーザーと合意)
- 見た目: 紙は窓いっぱい、純白と墨のみ、罫は緑のみ。操作は Ctrl+クリック(右クリック)で出るコンテクストメニュー。ほかは提案どおり(ユーザーから 9 通目の指示)
- 原稿用紙はやめる。白い紙だけ(ユーザーから 10 通目の指示)
- 禁則と約物の詰めをきちんと効かせる。揃え(両端、行頭、中央、行末)をメニューから変えられるようにする(ユーザーから 11 通目の指示)
- 禁則(する/しない)と約物の詰め(前後を見て詰める/常に全角/常に半角)をメニューに足す。禁則の強さ、文字一覧の編集、ぶら下げはエンジン側の別作業(ユーザーと合意)
- 行の長さをメニューから調整できるようにする(ユーザーから 12 通目の指示)
- 設定は輪(右クリック)と一覧(Cmd/Ctrl+K)の 2 つの見せ方にして、Tab で切り替える。数値は輪の中央にいまの値を出し、滑らかに変わること(ユーザーと試作で合意)
- 設定の見た目はネオ・ブルータリズムの札。モノクロのみ、小さめ(ユーザーと試作で合意)。Esc 1 回で閉じる
- 選択肢が多い設定(書体)はドロップダウンリストにする(ユーザーから)
- ネオ・ブルータリズムはやめて、細い罫 1 本のシンプルな見た目にする。右クリックのメニュー(切り取り、コピーなど)と設定の帯を同じ見た目でそろえる。「向き」は「組方向」。切り替えはフェード(ユーザーから)
- 文字と UI の色は #808080。メニューの外枠はそれより薄く(ユーザーから)
- 数値には単位を付ける(px、字)。メニューと設定の帯は 105% の小ぶりに(ユーザーから)
- 「大きさ」は「文字サイズ」。右クリックはメニューだけを出し、その中の「設定…」から設定の帯を開く(ユーザーから)
- 新規、開く、保存、別名で保存は、メニューの「ファイル」からドリルダウンで出す(ユーザーから)
- メニューの順序: ファイル(ホバーで横に次の階層)、コピー、貼り付け、切り取り、区切り、すべて選択、検索、置換、区切り、設定(ユーザーから)
- 設定は各項目を縦に積んだパネルにする。横幅を取らない(ユーザーから)
- 行の長さが紙面に収まらないときは、文字サイズを自動で縮めて行の長さを優先する(ユーザーから)
- 「行の長さ」は「行の文字数」。「行の文字数を優先」のチェックで、文字サイズを自動で縮めるか、文字サイズを優先するかを選ぶ(ユーザーから)
- 約物の項目名は「約物の詰め」、選択肢は「連続するときのみ」「なし」「すべて」(ユーザーから)
- 設定のいちばん下に、右揃えで「デフォルトにする」ボタンを置く(ユーザーから)
