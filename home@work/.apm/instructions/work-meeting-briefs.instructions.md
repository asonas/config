---
description: Where meeting briefs are saved on the work machine
applyTo: "**"
---

# 会議ブリーフの保存先（仕事用マシンのみ）

- 会議の前に作るブリーフをObsidianに保存する時は、asonas Vaultの `companies/bm-sms/meeting-briefs/` に置く
- ファイル名は `YYYY-MM-DD_<会議名か内容>-ブリーフ.md` とし、先頭の日付は会議の開催日にする
- `companies/bm-sms/meetings/` と `companies/bm-sms/meet-notes/` は自動で生成・取り込みされるノートの置き場なので、ブリーフを置かない
- このルールの元ファイル `~/.apm/instructions/work-meeting-briefs.instructions.md` は公開リポジトリに自動でpushされる。会議名・人名・取引先名・社内URLを書かない
