---
description: Git workflow rules (worktree-first development, safe path handling).
---

# Git Workflow

- Before creating or amending commits, rebasing (including continue), cherry-picking, or integrating a branch into main, read `asonas:commit-style` and follow its signing and verification workflow.

- gitリポジトリで新しい作業（機能開発、バグ修正、実験）を始めるときは、標準の `git worktree` でworktreeを作成すること。mainブランチで直接コミットしない
- 新しいブランチとworktreeは `git worktree add -b <branch> .worktrees/<branch> <start-point>` で作成する
- 例外: `/software-factory-mode-2026aki`（および2026akiを土台にする2026hashi）を起動したsessionでは、worktreeの場所・branch名の付け方・後始末はそのスキルの指示に従う（`.claude/worktrees/<branch>`、`対象-性質` のcamelCase）。それ以外のsessionでは `.worktrees/<branch>` を使う
- 作業完了後は、そのsessionで自分が作成したworktreeを `git worktree remove .worktrees/<branch>` で削除し、マージ済みを確認してから `git branch -d <branch>` を実行する。ユーザーや他のsessionが作成したworktreeとbranchは、指示が無い限り削除しない。`git worktree prune` はリポジトリの全worktreeを対象にするので、指示が無い限り実行しない
- Never use `cd /path && git ...`. Use `git -C /path ...` instead to avoid bare repository attack warnings
- カレントディレクトリがworktree内であれば、絶対パスで `cd` せずそのままコマンドを実行すること。`cd /absolute/path/to/worktree && mise run test:backend` のような冗長なコマンドは禁止。単に `mise run test:backend` と実行すればよい
