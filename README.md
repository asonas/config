# asonas/config

Personal configuration managed as live files with mise.

This repository is replacing the symlink-based `asonas/dotfiles` setup through
an incremental migration. The existing dotfiles repository remains the
authority only for paths and bootstrap behavior that have not yet been migrated
and verified here.

## Goals

- Edit the files used by applications directly in their normal locations.
- Let mise save revisions automatically and synchronize them between machines.
- Track only an explicit allowlist of human-authored configuration.
- Rebuild generated agent configuration from its sources instead of copying
  generated files between machines.
- Bootstrap a new machine from declarations and source files without recreating
  the old symlink layout.

## Architecture

There are three kinds of state:

| Kind | Examples | Owner |
| --- | --- | --- |
| Authored configuration | `~/.zshrc`, `~/.gitconfig`, agent instruction sources under `~/.apm/` | mise history |
| Derived configuration | installed agent skills and plugins, compiled agent instructions | `~/bin/agent-skills` |
| Runtime state | databases, sessions, logs, caches, credentials | the local application |

The remote Git repository is a transport and history store for mise. Normal
editing happens at the live path under the home or mise configuration directory,
not in a cloned source tree.

### Allowlist policy

Track exact files by default. Track a directory only when it is exclusively
human-authored configuration and applications do not write runtime state into
it. A tracked directory also includes files added beneath it later.

Do not track broad mixed-state directories such as:

- `~/.config`
- `~/.claude`
- `~/.codex`
- `~/.apm`

Select safe files or narrowly scoped subdirectories within them instead. This
keeps databases, sessions, logs, caches, generated dependencies, and credentials
out of history.

The repository may be public only while every tracked path and every saved
revision is safe to publish. Removing a value from the current file does not
remove it from earlier history. Configure encryption before the first save of a
file that requires secrecy.

## mise-owned sources

The global mise configuration declares tools, bootstrap resources, the history
watcher, and every tracked path. Its target location is:

```text
~/.config/mise/config.toml
```

The initial configuration should enumerate individual files. For example:

```toml
[dotfiles]
"~/.zshrc" = { mode = "track" }
"~/.gitconfig" = { mode = "track" }
"~/.apm/instructions/base.instructions.md" = { mode = "track" }

[bootstrap.services.mise-history]
builtin = "history-watch"
```

This is an illustrative subset, not the migration manifest. Add a path only
after inspecting the live target and the complete candidate set that the entry
would capture.

## Agent rules and skills

`~/bin/agent-skills` installs and updates rules and skills for Claude Code and
Codex. It replaced APM. The instruction sources keep their original location
under `~/.apm/`, so do not delete that directory even though APM is gone.

These sources are authored configuration and belong in mise history:

- explicitly listed files under `~/.apm/instructions/`, shared by both agents
- explicitly listed files under `~/.apm/codex-instructions/`, for Codex only
- `~/bin/agent-skills`, which declares the plugins and third-party skills
- `~/bin/install_gist_skills`, which installs the skills kept in Gists

These outputs are derived and must be regenerated rather than tracked:

- `~/.claude/rules/*.md`, one file per shared instruction source
- `~/.codex/AGENTS.md`, compiled from both instruction directories
- installed plugins and skills under `~/.claude/`, `~/.codex/`, and `~/.agents/`

Run the helper through its mise tasks:

| Task | Purpose |
| --- | --- |
| `mise run agents:install` | Retire what APM deployed, write rules, then install plugins and skills |
| `mise run agents:update` | Update plugins and skills, then write rules |
| `mise run agents:rules` | Write rules only |

`agents:install` is safe to run repeatedly, including on a machine that still
has APM-managed skills. It removes the old APM watcher services and the files
listed in APM's deployment receipts, and keeps files edited since deployment.

The `agent-rules-watch` service watches both instruction directories and writes
the rules again after a change, including edits synced from other machines. It
starts with `--postpone`, so restarting it does not write the rules. It never
installs or updates skills.

## Daily operation

Edit a tracked file at its live path. The history watcher records the change.

```sh
$EDITOR ~/.zshrc
mise bootstrap dotfiles status
mise bootstrap dotfiles history --path ~/.zshrc
```

Preview recovery before changing a live file:

```sh
mise bootstrap dotfiles rollback ~/.zshrc --dry-run
mise bootstrap dotfiles rollback ~/.zshrc
mise bootstrap dotfiles undo
```

For a newly considered path:

1. Inspect the file or full directory tree, including hidden files.
2. Confirm that every candidate is authored configuration and safe for the
   repository's visibility.
3. Show the exact tracking candidate set before mutation.
4. Track the smallest stable path.
5. Confirm `mise bootstrap dotfiles status` and the saved revision.
6. Expect the path to be public soon after step 4: in sync mode the history
   watcher pushes new checkpoints to the origin without a manual step, so finish
   the review in steps 1-3 before tracking.

Exclusions are a backstop, not the primary boundary. Prefer a narrow tracking
entry over tracking a broad directory with a growing denylist.

## Herdr plugins

Herdr's `~/.config/herdr/.plugins.lock` is a process lock, and `plugins.json`
is generated runtime state containing machine-local paths. Do not track either
file. Declare the desired plugin and its resolved Git commit in
`~/bin/herdr-plugins-apply` instead.

The `bootstrap` task runs `herdr:plugins` after mise has installed tools. It
installs or updates `shibayu36/herdr-equalize-panes` only when the installed
commit differs, and enables an already pinned plugin if needed. The task skips
the `headless` profile. The helper is restored from `home/bin/herdr-plugins-apply`
on every platform, including headless hosts, so it can perform that check.
Herdr itself remains installed outside mise, so desktop
bootstrap requires the `herdr` command to exist before the final task runs.
Run the task directly after changing the pinned commit:

```sh
mise run herdr:plugins
```

## Windows configuration

Windows-specific snapshots are stored under `home@windows/`. Entries with a
Windows variant retain their existing source under `home@default/` as the default for other
platforms; an absent Windows file does not remove that default source.

The PowerShell project selector `e` is tracked in
`~/Documents/PowerShell/profile.ps1`. The host-specific profile keeps the
coreutils-generated integration outside the tracked file.

Native Windows bootstrap skips Colima, the prebuilt mairu package, and Herdr
plugins. It runs the same `~/bin/agent-skills` helper through Ruby, so the
plugin and skill list has no Windows variant. Put the absolute mise executable
paths needed by Windows Scheduled Tasks in untracked
`~/.config/mise/config.local.toml` service overrides.

## Nastack

The global bootstrap declares `asonas/nastack` as a Git checkout and runs
`nastack:setup` after the existing tasks on macOS/Linux. Scripts remain owned
by that repository; mise history tracks only its deployment declarations and
`~/.config/nastack/bootstrap.toml`, a non-secret template with workspace,
project mappings, GitHub App identity, and portable paths.

The setup creates the runner links and a mode-600 local configuration only
when missing. Existing machine configuration is preserved and conflicting
paths stop setup. Private keys, envchain secrets, and execution history are
never tracked. Run `mise run nastack:check` to identify missing local setup;
it does not access authentication APIs or display stored secrets.

An isolated mise bootstrap fixture verified repository cloning, first-time
configuration and link creation, and idempotent reruns. This Mac also passed
the GitHub configuration/key check. Linear App registration and Keychain
setup were completed on 2026-10-30, with Bot-authored Issue/comment/Attachment
creation and reuse verified on ASO-15. Both local checks now pass. Verified
Linear identity IDs are in the tracked template; the client secret remains
in envchain. Generic PR/Issue skills and personal gh/Linear MCP authentication
are unchanged.

See `asonas/nastack/docs/bootstrap.md` for restoration and credential setup.

## Bootstrap operation

Linux desktop machines and headless Linux hosts use different mise profiles.
Run desktop machines with the `desktop` profile so GUI configuration such as
Chromium, Ghostty, Herdr, Hyprland, and WezTerm is tracked and restored. Run
headless machines with the `headless` profile; those entries have no matching
variant during normal history and bootstrap operations and are skipped.
macOS-only configuration continues to use `os = "macos"` variants.

WSL terminals use the `wsl` profile. It restores only the Herdr configuration
from `home@wsl/.config/herdr/config.toml`, with `Ctrl+J` and Ctrl-modified
workspace bindings matching Windows WezTerm; Linux desktop GUI entries remain
excluded. The shared `.zshrc` selects `wsl` when `WSL_DISTRO_NAME` is set and
`MISE_ENV` is unset. For initial setup, use `mise -E wsl bootstrap` and set the
machine-local history watcher's `MISE_ENV` to `wsl` as described below.

For a headless host such as the NAS, preview adoption with:

```sh
mise -E headless bootstrap --adopt git@github.com:asonas/config.git --dry-run
```

The initial adoption restores the setup history before profile selectors take
effect. Back up existing paths first, then remove any GUI files restored by the
initial adoption from a headless host. Subsequent capture and synchronization
use the selected profile.

Keep the profile on the history watcher in the machine-local, untracked
`~/.config/mise/config.local.toml`:

```toml
[bootstrap.services.mise-history]
scope = "user"
builtin = "history-watch"
environment = { MISE_ENV = "headless" }
```

Reapply the service after changing this local setting:

```sh
mise -E headless bootstrap services apply
```

For an Omarchy desktop, use `mise -E desktop` for bootstrap and dotfile history
commands so Linux GUI entries remain selected.

The intended new-machine flow is:

1. Install a mise version that supports tracked dotfiles and history services.
2. Adopt the repository with `mise bootstrap --adopt <repository-url>`.
3. Review the complete bootstrap dry run.
4. Apply declared tools, packages, services, and tracked files.
5. Run `mise run agents:install` to install agent rules, plugins, and skills.
6. Verify the generated Claude, Codex, and shared skill locations.

The exact commands and ordering will be finalized and tested during migration.
Do not treat this design document as proof that bootstrap is already implemented.

## Migration from asonas/dotfiles

Migrate incrementally. For each path:

1. Resolve the existing symlink and preserve its current content and metadata.
2. Account for uncommitted changes in the old repository.
3. Display the exact symlink removals and regular-file replacements as a dry run.
4. Replace the symlink with an equivalent regular file.
5. Track the live file with mise and verify its initial revision.
6. Confirm that the application still reads the expected configuration.
7. Remove the old installer responsibility only after the new path is verified.

Keep the old repository available as historical evidence until every managed
path, bootstrap helper, APM workaround, and platform-specific behavior has been
accounted for. Archive it only after a second-machine restore succeeds.

## Current status

- Repository design documented.
- mise 2026.11.14 installed, with self-update enabled.
- 24 legacy dotfile entries migrated from symlinks to regular live paths.
- Agent instruction sources tracked at their live paths under `~/.apm/`.
- 54 explicit entries covering 102 files tracked in mise history.
- Neovim history and Karabiner automatic backups excluded from future captures.
- The `mise-history` user service is running and automatic capture is active.
- The public `asonas/config` repository is connected as the setup origin in
  sync mode: the history watcher publishes new checkpoints automatically.
- APM replaced by `~/bin/agent-skills`, which also runs the Gist workflow.
- GUI dotfiles use the `desktop` profile on Linux and are skipped by the
  `headless` profile used on the NAS. macOS-only files use OS variants.
- The headless profile was adopted and verified on the NAS: tracked files were
  restored as regular files, automatic history sync is running, and
  GUI-only paths are absent after initial-adoption cleanup.
