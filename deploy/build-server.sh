#!/usr/bin/env bash
# Builds street-server for the VPS (x86_64 Linux) on this Mac, with the
# pinned compiler (rust-toolchain.toml), and prints the binary's path.
# Needs: zig, cargo-zigbuild, and the x86_64-unknown-linux-gnu target.
set -euo pipefail
cd "$(dirname "$0")/.."
target=x86_64-unknown-linux-gnu
cargo zigbuild --release -p street-server --target "$target" >&2
echo "target/$target/release/street-server"
