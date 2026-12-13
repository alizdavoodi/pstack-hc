#!/usr/bin/env bash
# Smoke-test a native release archive, including two-generation upgrade and rollback safety, without network or real HOME.
set -euo pipefail
installer=$(cd "$(dirname "$0")/.." && pwd)/install.sh
archive=${1:?usage: verify/install.sh path/to/native-release.tar.gz}
name=$(basename "$archive")
tag=${name#pstack-hc-}; tag=${tag%-*-*.tar.gz}
suffix=${name#pstack-hc-"$tag"}
scratch=$(mktemp -d /tmp/pstack-hc-install.XXXXXXXX)
scratch=$(cd "$scratch" && pwd -P)
trap 'rm -rf "$scratch"' EXIT

export HOME="$scratch/home" PSTACK_HC_PREFIX="$scratch/prefix & space"
unset PSTACK_HC_VERSION PSTACK_HC_TREE PSTACK_HC_BIN PSTACK_HC_NO_LINK
mkdir -p "$HOME" "$scratch/bin" "$scratch/releases/latest/download" "$scratch/releases/download"
ln -s ../latest/download "$scratch/releases/download/$tag"
release=$scratch/releases/latest/download
cp "$archive" "$release/$name"
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
(cd "$release" && sha256 "$name") > "$release/SHA256SUMS"

# Redirect only this repository's release URLs to file://. Real curl, SHA tools, tar, sed, and the compiled CLI still run.
export MOCK_RELEASES="$scratch/releases" REAL_CURL=$(command -v curl)
printf '%s\n' '#!/bin/bash' 'base=https://github.com/alizdavoodi/pstack-hc/releases' \
  'args=(); for arg do case $arg in "$base"/*) arg="file://$MOCK_RELEASES/${arg#"$base"/}";; esac; args+=("$arg"); done' \
  'exec "$REAL_CURL" --proto =file "${args[@]}"' > "$scratch/bin/curl"
printf '#!/bin/sh\nexit 0\n' > "$scratch/bin/claude"
chmod +x "$scratch/bin/"*
# Build a Bun-free system PATH from the host's own tools so this script works on macOS, glibc Linux, and NixOS alike.
mkdir -p "$scratch/sysbin"
for tool in sh bash uname rm mv cp mkdir ln cat grep sed awk tar gzip gunzip find mktemp sha256sum shasum readlink ldd head tail wc env chmod dirname basename sysctl; do
  loc=$(command -v "$tool" 2>/dev/null || true)
  [ -n "$loc" ] && ln -sf "$loc" "$scratch/sysbin/$tool"
done
export PATH="$scratch/bin:$scratch/sysbin"
! command -v bun || { echo 'smoke-test PATH must not contain bun' >&2; exit 1; }

# 1. Fresh install via latest + Homebrew-style symlink invocation + prefix with spaces & ampersand.
sh "$installer"
exe="$PSTACK_HC_PREFIX/bin/pstack-hc"
ln -s "$exe" "$scratch/bin/pstack-hc"
pstack-hc --help > "$scratch/help"; grep -q '^  link ' "$scratch/help"
pstack-hc --skill > "$scratch/manual"; grep -q 'pstack-hc link' "$scratch/manual"
tree1=$(pstack-hc where pstack)
gen1_bin=$(cd -P "$(dirname "$exe")" && pwd)/../lib/pstack-hc/$(readlink "$PSTACK_HC_PREFIX/lib/pstack-hc/current")/bin/pstack-hc
[[ "$tree1" -ef "$PSTACK_HC_PREFIX/share/pstack-hc/pstack" ]]
[[ "$HOME/.claude/skills/poteto-help" -ef "$tree1/skills/poteto-help" ]]
grep -Fq "$tree1/skills/poteto-mode/SKILL.md" "$tree1/agents/poteto-agent.md"
if grep -R -Fq /__PSTACK_HC_TREE__/pstack "$tree1"; then echo 'unexpanded sentinel' >&2; exit 1; fi
pstack-hc link | grep '0 linked, 0 removed'

# 2. Two-generation upgrade: build a second archive missing one skill (poteto-help -> retired) and verify:
#    - current switches atomically to gen2
#    - old gen1 binary and its generation-stamped links still work intact
#    - skill links update to gen2 and prune the retired skill
tag2="${tag}-gen2"
name2="pstack-hc-${tag2}${suffix}"
mkdir -p "$scratch/gen2" "$scratch/releases/download/$tag2"
tar -xzf "$archive" -C "$scratch/gen2"
rm -rf "$scratch/gen2/share/pstack-hc/pstack/skills/poteto-help"
tar -czf "$scratch/releases/download/$tag2/$name2" -C "$scratch/gen2" bin share
(cd "$scratch/releases/download/$tag2" && sha256 "$name2") > "$scratch/releases/download/$tag2/SHA256SUMS"
PSTACK_HC_VERSION="$tag2" sh "$installer"
tree2=$(pstack-hc where pstack)
[[ "$tree2" != "$tree1" ]]
[[ ! -L "$HOME/.claude/skills/poteto-help" ]]
[[ "$HOME/.claude/skills/poteto-mode" -ef "$tree2/skills/poteto-mode" ]]
[[ "$("$gen1_bin" where pstack)" = "$tree1" ]]
grep -Fq "$tree1/skills/poteto-mode/SKILL.md" "$tree1/agents/poteto-agent.md"

# 3. Corrupt archive rejection must not displace the working gen2 install.
printf 'bad checksum payload' >> "$release/$name"
if sh "$installer" > "$scratch/rejected" 2>&1; then echo 'installer accepted a corrupt archive' >&2; exit 1; fi
grep 'SHA-256 mismatch' "$scratch/rejected"
[[ "$(pstack-hc where pstack)" = "$tree2" ]]

# 4. Uninstall cleanup.
pstack-hc link --remove
[[ ! -L "$HOME/.claude/skills/poteto-mode" ]]
printf 'PASS: latest + two-generation upgrade + old-gen continuity + prefix with spaces + symlink + checksum rejection + remove; no Bun on PATH\n'
