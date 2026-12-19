#!/bin/sh
# Run via /bin/sh from Rex. Only sources go in dotfiles.
set -eu
umask 077
src=$(CDPATH='' cd -P "$(dirname "$0")" && pwd)
cache="$HOME/Library/Caches/rex-input-source-router"
mkdir -p "$cache"
if [ "$#" -eq 0 ]; then
    exec >>"$cache/start.log" 2>&1
fi
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
bundled="$HOME/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex"
if [ -x "$bundled" ]; then
    router_rex="$bundled"
else
    router_rex=$(command -v rex) || { echo "Rex CLI not found" >&2; exit 1; }
fi
router_macism=$(command -v macism || true)
export router_rex router_macism
bin="$cache/router"
stamp=$(cksum <"$src/Router.swift"; cksum <"$src/main.swift"; cksum <"$src/Tests.swift"; cksum <"$src/start.sh"; uname -m; sw_vers -productVersion)
if [ ! -x "$bin" ] || [ "$(cat "$cache/build" 2>/dev/null || true)" != "$stamp" ] || [ "${1:-}" = --test ]; then
    xcode-select -p >/dev/null || { echo "Install Xcode Command Line Tools" >&2; exit 1; }
    compiler=$(xcrun --sdk macosx --find swiftc)
    sdk=$(xcrun --sdk macosx --show-sdk-path)
    "$compiler" --version
    tmp=$(mktemp -d "$cache/build.XXXXXXXX")
    trap 'command rm -f "$tmp/router" "$tmp/tests" "$tmp/stamp"; rmdir "$tmp"' EXIT
    "$compiler" -sdk "$sdk" -swift-version 5 "$src/Router.swift" "$src/Tests.swift" -o "$tmp/tests"
    "$tmp/tests"
    "$compiler" -sdk "$sdk" -swift-version 5 "$src/Router.swift" "$src/main.swift" -o "$tmp/router"
    printf '%s\n' "$stamp" >"$tmp/stamp"
    command mv -f "$tmp/router" "$bin"
    command mv -f "$tmp/stamp" "$cache/build"
    command rm -f "$tmp/tests"
    rmdir "$tmp"
    trap - EXIT
fi
exec "$bin" "$@"
