#!/usr/bin/env bash
# T2 live check: real children through the packaged pstack-hc, run by an agent inside an hc terminal.
# Usage: nix build && bash verify/live.sh claude
# pstack-hc's own config and state go to a scratch dir under .pstack/live/script; the children run in the caller's hc core.
set -u
cli=${1:-}
[ "$cli" = claude ] || { echo "FAIL usage: verify/live.sh claude (no other CLI is wired yet)"; exit 2; }
[ -n "${HC_TERMINAL_ID:-}" ] || { echo "FAIL not inside an hc terminal"; exit 2; }
root=$(cd "$(dirname "$0")/.." && pwd)
bin=$(cd "$root/result" 2>/dev/null && pwd -P)/bin/pstack-hc
[ -x "$bin" ] || { echo "FAIL $bin is missing; run nix build"; exit 2; }
hc=$(command -v hc)

L=$root/.pstack/live/script
rm -rf "$L"
mkdir -p "$L/config" "$L/state" "$L/bin" "$L/briefs"
# The briefs name {{root}}, so a run from a worktree or another clone reads its own checkout, not this one.
for f in count-ts first-line; do sed "s#{{root}}#$root#g" "$root/verify/fixtures/$f.md" > "$L/briefs/$f.md"; done
# hc finds its core socket and its templates under the XDG dirs, so it keeps the real ones while pstack-hc gets scratch ones.
ln -s "${XDG_CONFIG_HOME:-$HOME/.config}/herdr-core" "$L/config/herdr-core"
printf '#!/bin/sh\nexec env XDG_STATE_HOME="%s" XDG_CONFIG_HOME="%s" "%s" "$@"\n' \
  "${XDG_STATE_HOME:-$HOME/.local/state}" "${XDG_CONFIG_HOME:-$HOME/.config}" "$hc" > "$L/bin/hc"
chmod +x "$L/bin/hc"
export PATH="$L/bin:$PATH" XDG_CONFIG_HOME="$L/config" XDG_STATE_HOME="$L/state"

fails=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; fails=$((fails + 1)); }
check() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1: got '$2', want '$3'"; fi; }
has() { case $2 in *"$3"*) ok "$1" ;; *) bad "$1: '$3' not in '$2'" ;; esac; }
# One field of `hc get` (a JS property path such as .labels["pstack.role"]), or empty when the terminal is gone.
field() { hc get "$1" --json 2>/dev/null | J=$2 bun -e 'const t=await Bun.stdin.text(); if(t){const v=new Function("d","return d"+process.env.J)(JSON.parse(t)); console.log(typeof v==="object"?JSON.stringify(v):v??"")}'; }

started=()
cleanup() {
  for t in "${started[@]}"; do hc kill "$t" >/dev/null 2>&1; hc rm "$t" >/dev/null 2>&1; done
}
trap cleanup EXIT

"$bin" setup >/dev/null || { echo "FAIL pstack-hc setup"; exit 1; }
sed -i.bak 's/^fallback .*/fallback = ["claude:haiku low"]/' "$L/config/pstack-hc/config.toml"

# Rows look like `<name>  <terminal>  <seat>  started`.
spawn() {
  local out
  out=$("$bin" spawn "$@" 2>&1)
  echo "$out" | sed 's/^/     /' >&2
  while read -r name term _; do [ -n "$term" ] && [ "$term" != - ] && started+=("$term"); done <<< "$(echo "$out" | awk 'NF>=3 && $1!~/^next:/')"
  echo "$out"
}
wait_all() {
  local out all=
  for _ in 1 2 3; do
    out=$("$bin" wait "$@" 2>&1); all+=$out$'\n'
    case $out in *pending:*) ;; *) break ;; esac
  done
  echo "$all" | sed '/^$/d;s/^/     /' >&2
  echo "$all"
}
report() { cat -- "$(echo "$1" | /usr/bin/grep -o 'report=[^ ]*' | head -1 | cut -d= -f2)" 2>/dev/null; }

echo "== a single-seat child, retained, then a second round"
out=$(spawn fast "$L/briefs/count-ts.md")
name=$(echo "$out" | awk 'NR==1{print $1}'); t=$(echo "$out" | awk 'NR==1{print $2}')
has "spawn row says started" "$out" started
check "hc parent is this agent" "$(field "$t" .parent)" "$HC_TERMINAL_ID"
check "role label" "$(field "$t" '.labels["pstack.role"]')" fast
check "seat label" "$(field "$t" '.labels["pstack.seat"]')" "claude:haiku low"
has "argv runs claude with the seat" "$(field "$t" '.argv[2]')" "claude --model haiku --effort low"
has "argv carries the executable for the child" "$(field "$t" '.argv[2]')" "PSTACK_HC_BIN=$bin"
w=$(wait_all)
has "wait collects done and retains" "$w" "$name  done DONE"
has "lifecycle retain" "$w" retained
check "status.app" "$(field "$t" .status.app)" claude-code
check "child still live after collection" "$(field "$t" .state)" live
r=$(report "$w"); [ -n "$r" ] && ok "report is non-empty: $(echo "$r" | head -1)" || bad "report is empty"
hc send "$t" "Round 2: write the number 42 as your whole report, then finish as your contract says." >/dev/null
w2=$(wait_all "$name")
has "a follow-up is collected as round 2" "$w2" "round 2"
has "round 2 report" "$(report "$w2")" 42
hc kill "$t" >/dev/null; hc rm "$t" >/dev/null
check "hc kill and rm end it" "$(field "$t" .state)" ""

echo "== two briefs with --remove"
out=$(spawn fast --remove "$L/briefs/count-ts.md" "$L/briefs/first-line.md")
check "two children started" "$(echo "$out" | /usr/bin/grep -c ' started$')" 2
w=$(wait_all)
check "both collected and removed" "$(echo "$w" | /usr/bin/grep -c 'done DONE.* removed$')" 2
for n in $(echo "$out" | awk '/ started$/{print $1}'); do
  d=$L/state/pstack-hc/runs/$HC_TERMINAL_ID-*/$n
  check "$n terminal is gone" "$(field "$(echo "$out" | awk -v n="$n" '$1==n{print $2}')" .state)" ""
  [ -s $d/report.md ] && ok "$n report is non-empty" || bad "$n report is empty"
  tail_len=$(bun -e 'console.log(JSON.parse(await Bun.file(process.argv[1]).text()).screenTail.length)' $d/collected-1.json 2>/dev/null)
  [ "${tail_len:-0}" -gt 0 ] && ok "$n screen tail saved ($tail_len chars)" || bad "$n screen tail missing"
done

echo "== $fails failed"
[ "$fails" -eq 0 ]
