#!/usr/bin/env bash
# Checks a built macOS app: every file the release needs is in place, the
# Info.plist is valid, and the (ad-hoc) signature verifies. Exits non-zero
# and says what is wrong otherwise.
#
# Usage: tools/macos/check_bundle.sh "<path>/Streetball Revival.app"
set -euo pipefail

# The bundle's layout, relative to the .app.
LAYOUT=(
    "Contents/Info.plist"
    "Contents/MacOS/StreetballRevival"
    "Contents/MacOS/bin/street-game"
    "Contents/MacOS/bin/street-server"
    "Contents/MacOS/bin/street-export"
    "Contents/Resources/docs/README.md"
    "Contents/Resources/docs/LEGAL.md"
    "Contents/Resources/docs/LICENSE"
    "Contents/Resources/docs/HOW TO PLAY ONLINE.md"
    "Contents/Resources/docs/MACOS.md"
)

_fail() {
    echo "check_bundle: $*" >&2
    exit 1
}

_check_args() {
    [ "$#" -eq 1 ] || _fail "usage: check_bundle.sh <app>"
    [ -d "$1" ] || _fail "no app at $1"
}

_check_layout() {
    local app="$1" rel
    for rel in "${LAYOUT[@]}"; do
        [ -e "$app/$rel" ] || _fail "missing $rel"
    done
}

_check_programs() {
    local app="$1" rel
    for rel in "Contents/MacOS/StreetballRevival" "Contents/MacOS/bin/street-game" \
        "Contents/MacOS/bin/street-server" "Contents/MacOS/bin/street-export"; do
        [ -x "$app/$rel" ] || _fail "$rel is not runnable"
    done
}

_check_plist() {
    plutil -lint "$1/Contents/Info.plist" >/dev/null || _fail "Info.plist is not valid"
}

_check_signature() {
    codesign -v "$1" || _fail "the signature does not verify"
}

main() {
    _check_args "$@"
    _check_layout "$1"
    _check_programs "$1"
    _check_plist "$1"
    _check_signature "$1"
    echo "check_bundle: ok ($1)"
}

main "$@"
