#!/usr/bin/env bash
# Builds the macOS app from a release build: lays out
# "Streetball Revival.app" (the launcher, the programs it starts in bin,
# the papers in Resources/docs), signs it ad hoc (Apple Silicon will not run
# an unsigned program; this is not notarization) and zips it.
#
# Usage: tools/macos/bundle.sh <release-dir> <out-dir> <version>
#   e.g. tools/macos/bundle.sh target/release dist v0.1.0-jl.1
# Makes <out-dir>/Streetball Revival.app and
#       <out-dir>/streetball-revival-<version>-macos.zip
# Relative paths are taken from the current folder.
set -euo pipefail

APP_NAME="Streetball Revival.app"
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"

_fail() {
    echo "bundle: $*" >&2
    exit 1
}

_check_args() {
    [ "$#" -eq 3 ] || _fail "usage: bundle.sh <release-dir> <out-dir> <version>"
    [ -d "$1" ] || _fail "no release build at $1"
}

# A fresh, empty app folder (an older build's files would linger).
_make_skeleton() {
    local app="$1"
    rm -rf "$app"
    mkdir -p "$app/Contents/MacOS/bin" "$app/Contents/Resources/docs"
}

_copy_binaries() {
    local release="$1" app="$2"
    cp "$release/StreetballRevival" "$app/Contents/MacOS/StreetballRevival"
    cp "$release/street-game" "$release/street-server" "$release/street-export" \
        "$app/Contents/MacOS/bin/"
}

_copy_docs() {
    local docs="$1/Contents/Resources/docs"
    cp "$ROOT/README.md" "$ROOT/LEGAL.md" "$ROOT/LICENSE" "$docs/"
    cp "$ROOT/docs/PLAYING.md" "$docs/HOW TO PLAY ONLINE.md"
    cp "$ROOT/docs/MACOS.md" "$docs/MACOS.md"
}

# The version macOS shows: a tag's leading "v" dropped (v0.1.0 -> 0.1.0).
_short_version() {
    printf '%s' "${1#v}"
}

_write_plist() {
    local app="$1" version
    version="$(_short_version "$2")"
    sed "s|__VERSION__|$version|" "$HERE/Info.plist" > "$app/Contents/Info.plist"
}

_sign() {
    codesign --force --deep -s - "$1"
}

_zip() {
    local app="$1" zip="$2"
    rm -f "$zip"
    ditto -c -k --keepParent "$app" "$zip"
}

main() {
    _check_args "$@"
    local release="$1" out="$2" version="$3"
    local app="$out/$APP_NAME"
    local zip="$out/streetball-revival-$version-macos.zip"
    mkdir -p "$out"
    _make_skeleton "$app"
    _copy_binaries "$release" "$app"
    _copy_docs "$app"
    _write_plist "$app" "$version"
    _sign "$app"
    _zip "$app" "$zip"
    echo "bundle: made $app and $zip"
}

main "$@"
