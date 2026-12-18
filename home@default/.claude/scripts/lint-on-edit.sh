#!/bin/bash
# PostToolUse hook: format and lint only the file that was just edited.
# Runs synchronously so the file is settled before Claude's next edit, and
# never rewrites other files in the project.

INPUT=$(cat)
FILE_PATH=$(printf '%s\n' "$INPUT" | jq -r '.tool_input.file_path // empty') || exit 0
PROJECT_DIR=$(printf '%s\n' "$INPUT" | jq -r '.cwd // empty') || exit 0

case "$FILE_PATH" in
  /*) ;;
  *) exit 0 ;;
esac
if [ -z "$PROJECT_DIR" ] || [ ! -f "$FILE_PATH" ]; then
  exit 0
fi
# A symlink can point into another repository, whose owner is not checked
# below.
if [ -L "$FILE_PATH" ]; then
  exit 0
fi

FILE_DIR=$(cd -P -- "$(dirname "$FILE_PATH")" 2>/dev/null && pwd -P) || exit 0
FILE_PATH="$FILE_DIR/${FILE_PATH##*/}"
WORKTREE=$(git -C "$FILE_DIR" rev-parse --show-toplevel 2>/dev/null) || exit 0
if [ -z "$WORKTREE" ]; then
  exit 0
fi

# A formatter rewrites the whole file, so in a repository that belongs to
# someone else it buries the intended change under unrelated formatting.
# Format only where origin is the user's own GitHub repository, or where
# there is no origin at all. An origin this cannot read as exactly that
# (another host, an ssh alias, several URLs) counts as someone else's.
REMOTES=$(git -C "$WORKTREE" remote 2>/dev/null) || exit 0
if [[ $'\n'"$REMOTES"$'\n' == *$'\norigin\n'* ]]; then
  ORIGIN=$(git -C "$WORKTREE" remote get-url --all origin 2>/dev/null) || exit 0
  # The global value: a repository must not be able to name its own owner.
  OWNER=$(git config --global --get github.user 2>/dev/null) || exit 0
  [[ "$OWNER" =~ ^[A-Za-z0-9-]+$ ]] || exit 0
  [[ "$ORIGIN" != *$'\n'* ]] || exit 0
  case "$ORIGIN" in
    "git@github.com:$OWNER/"*|"https://github.com/$OWNER/"*|"ssh://git@github.com/$OWNER/"*) ;;
    *) exit 0 ;;
  esac
fi

# The session can sit in the main checkout while it edits a file in another
# worktree. Take the tools from the worktree that owns the file, so a file is
# never formatted with another checkout's dependencies.
if [ "$(git -C "$PROJECT_DIR" rev-parse --show-toplevel 2>/dev/null)" != "$WORKTREE" ]; then
  PROJECT_DIR="$WORKTREE"
fi

cd "$PROJECT_DIR" || exit 0

case "$FILE_PATH" in
  *.ts|*.tsx|*.js|*.jsx)
    if [ -x node_modules/.bin/prettier ]; then
      node_modules/.bin/prettier --write "$FILE_PATH" >/dev/null 2>&1
    fi
    if [ -x node_modules/.bin/eslint ]; then
      node_modules/.bin/eslint --fix "$FILE_PATH" >/dev/null 2>&1
    fi
    ;;
  *.rb)
    if [ -f Gemfile ] && grep -q "rubocop" Gemfile; then
      bundle exec rubocop -a "$FILE_PATH" >/dev/null 2>&1
    fi
    ;;
  *.rs)
    # Given a path, rustfmt also rewrites the files of the `mod` declarations
    # in it, and `cargo fmt -- <file>` formats the whole crate. Given the
    # source on stdin it formats that source alone. It cannot learn the
    # edition from stdin, so read it from the nearest Cargo.toml above the
    # file, inside this worktree.
    if command -v rustfmt >/dev/null 2>&1; then
      dir="$FILE_DIR"
      while [ ! -f "$dir/Cargo.toml" ] && [ "$dir" != "$WORKTREE" ] && [ "$dir" != "/" ]; do
        dir=$(dirname "$dir")
      done
      if [ -f "$dir/Cargo.toml" ]; then
        edition=$(sed -n 's/^edition *= *"\([0-9]*\)".*/\1/p' "$dir/Cargo.toml" | head -n 1)
        # Writing the result over the file in place would truncate it first,
        # and a failed write would then lose the source. Build the result
        # next to the file and rename it into place, and only while the file
        # still holds what was formatted.
        original=$(mktemp "$FILE_DIR/.lint-original.XXXXXX") || exit 0
        formatted=$(mktemp "$FILE_DIR/.lint-formatted.XXXXXX") || {
          command rm -f "$original"
          exit 0
        }
        trap 'command rm -f "$original" "$formatted"' EXIT
        # Copying with -p first gives the result the file's own mode.
        # rustfmt looks for rustfmt.toml from its working directory.
        if command cp -p "$FILE_PATH" "$original" &&
           command cp -p "$original" "$formatted" &&
           (cd "$FILE_DIR" && rustfmt --edition "${edition:-2021}" < "$original" > "$formatted" 2>/dev/null) &&
           [ -s "$formatted" ] &&
           [ ! -L "$FILE_PATH" ] &&
           cmp -s "$original" "$FILE_PATH" &&
           ! cmp -s "$original" "$formatted"; then
          command mv -f "$formatted" "$FILE_PATH"
        fi
      fi
    fi
    ;;
  *.css|*.json)
    if [ -x node_modules/.bin/prettier ]; then
      node_modules/.bin/prettier --write "$FILE_PATH" >/dev/null 2>&1
    fi
    ;;
esac

exit 0
