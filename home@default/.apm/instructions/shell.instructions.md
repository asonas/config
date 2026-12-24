---
description: Shell execution rules for heredoc handling, commands that wait for input, and zsh globbing.
---

# Shell（シェル実行時の注意）

- 複数行のスクリプト（Python, Ruby, Node等）は、ヘレドク（`<< 'EOF'`）でインライン実行せず、ファイル編集機能で一時ファイルに書き出してからシェルで実行する。書き出し先はシステムプロンプトで提示される scratchpad ディレクトリを使い、提示が無い場合のみ `/tmp` を使う
- ループ、配列の展開、変数に入れたコマンドの実行、並列実行などを組み合わせた長い処理も、同じ場所のスクリプトファイルに書き出し、それを短いコマンドで実行する
- zsh ではグロブ文字（`^`, `~`, `#`, `[`, `]` 等）を含む引数をダブルクォートで囲む。例: `docker ps -qf "name=^app"`（`^` をクォートしないと `no matches found` になる）。ユーザーに示すコマンド例もzshで実行できる形にする

## 入力待ちで止まるコマンド

対話の入力を待つコマンドは、エージェントを止める。

- `.zshrc` が `rm`, `cp`, `mv` に `-i` のエイリアスを設定している。`command rm`, `command cp`, `command mv` で実行する（`\rm` でも可）
- `git merge` には `--no-edit` を、`npx` には `--yes` を付ける
- `git rebase -i`, `git tag -a`, `crontab -e` など `$EDITOR` を起動するコマンドを使わない
- `.zshrc` 内の `peco`/`fzf` を使うエイリアス・関数（`e`, `o`, `s`, `p`, `wt`, `pr` 等）を使わない
