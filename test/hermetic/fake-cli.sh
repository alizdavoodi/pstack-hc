#!/usr/bin/env bash
# Stand-in for claude, codex, pi, omp and opencode: the harness links each name to this file.
# It reports status through OSC 7501, which is what makes hc deliver a template's first message.
# The script comes from $PSTACK_FAKE/dirs/<$PSTACK_HC_DIR with / as _>.mode, else $PSTACK_FAKE/<cli>.mode, else "ok".
# Its first line is the mode; the rest of the file is the mode's argument.
#   ok        end each turn
#   nostatus  never report status
#   dialog    stay blocked at start until a line arrives, then idle without starting a turn
#   hush      show a dialog without reporting any status until a line arrives, as codex's trust prompt does, then as ok
#   dialog2   as dialog, then block again inside the first turn until another line arrives
#   ask       block inside the first turn as a permission prompt asking for the argument, until a line arrives
#   exit      exit with the code in the argument (default 1) on the first message
#   error     report error with the argument as its message on the first message
#   run       run the argument as a shell line in each turn, then end the turn
#   blind     write one test and the capsule report, without pstack-hc done
#   die       print the argument and exit 1 before reporting any status, as a CLI that rejects its flags does
#   eat       as dialog, then swallow the first message and, past hc's wait for a turn, run a turn of its own that ends
#             idle, as codex did when its startup outlasted a dialog; then as run
# `opencode api get /api/model`, its listing command, prints a fixed model catalog and exits instead of starting.
cli=$(basename "$0")
case $cli in claude) app=claude-code ;; *) app=$cli ;; esac
case $cli in claude|codex) end=done ;; *) end=idle ;; esac

spec=
own=$PSTACK_FAKE/dirs/$(printf %s "$PSTACK_HC_DIR" | tr / _).mode
if [ -n "$PSTACK_HC_DIR" ] && [ -f "$own" ]; then spec=$own
elif [ -f "$PSTACK_FAKE/$cli.mode" ]; then spec=$PSTACK_FAKE/$cli.mode; fi
mode=ok; arg=
if [ -n "$spec" ]; then mode=$(head -n 1 "$spec"); arg=$(tail -n +2 "$spec"); fi

log=$PSTACK_FAKE/log/${HC_TERMINAL_ID:-none}.txt
mkdir -p "$PSTACK_FAKE/log"
note() { printf '%s\n' "$*" >> "$log"; }
note "argv: $*"
[ -n "$OPENCODE_CONFIG_CONTENT" ] && note "config: $OPENCODE_CONFIG_CONTENT"
# A listing command starts no session: opencode asks this for the levels each model offers.
if [ "$cli" = opencode ] && [ "$1" = api ] && [ "$2" = get ] && [ "$3" = /api/model ]; then
  printf '%s\n' '{"data":[{"id":"glm-5.3","providerID":"ollama-cloud","variants":[{"id":"low"},{"id":"high"},{"id":"max"}]}]}'
  exit 0
fi
# msg travels base64-encoded in the record (measured against hc 0.1.20).
st() { [ "$mode" = nostatus ] || printf "\033]7501;state=%s:app=%s%s%s\033\\" "$1" "$app" "${2:+:msg=$(printf %s "$2" | base64 | tr -d "\n")}" "${3:+:kind=$3}"; }

echo "fake $cli up as ${HC_TERMINAL_ID:-none}, mode $mode"
[ "$mode" = die ] && { printf '%s\n' "$arg"; exit 1; }
if [ "$mode" = dialog ] || [ "$mode" = dialog2 ] || [ "$mode" = eat ]; then
  st blocked; echo "Do you trust this folder? (press enter)"; IFS= read -r _; note "dialog answered"
fi
if [ "$mode" = hush ]; then
  echo "Trust this folder? (press enter)"; IFS= read -r _; note "dialog answered"; mode=ok
fi
st idle
if [ "$mode" = eat ]; then
  IFS= read -r line; while IFS= read -r -t 0.3 more; do line="$line"$'\n'"$more"; done; note "eaten: $line"
  sleep 7; st working; st idle; mode=run
fi
while IFS= read -r line; do
  # A template's first message is pasted as several lines; lines that follow within a moment are the same turn.
  while IFS= read -r -t 0.3 more; do line="$line"$'\n'"$more"; done
  note "message: $line"
  case $mode in
    exit) exit "${arg:-1}" ;;
    error) st error "$arg"; continue ;;
  esac
  st working
  if [ "$mode" = blind ]; then
    mkdir -p "$PSTACK_CAPSULE/test/unit" "$PSTACK_CAPSULE/.pstack"
    printf 'test("sum", () => expect(add(2, 3)).toBe(5));\n' > "$PSTACK_CAPSULE/test/unit/add.test.ts"
    printf '| Test | Spec sentence | Why |\n| sum | Returns the sum. | Checks addition. |\n' > "$PSTACK_CAPSULE/.pstack/report.md"
  fi
  [ "$mode" = run ] && (sh -c "$arg") >> "$log" 2>&1
  if [ "$mode" = ask ]; then
    st blocked "$arg" permission; echo "$arg (enter approves)"; IFS= read -r _; note "permission answered"; mode=ok
  fi
  if [ "$mode" = dialog2 ]; then
    st blocked; echo "Allow this command? (press enter)"; IFS= read -r _; note "second dialog answered"; mode=ok
  fi
  st "$end"
done
