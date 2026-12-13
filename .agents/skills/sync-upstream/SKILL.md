---
name: sync-upstream
description: Move pstack-hc's pin on upstream cursor/plugins to a newer commit and port what the gates name. Use for "sync upstream", "update pstack", "move the pin", or when a newer upstream pstack is out.
---

# Sync upstream

Do not read files under `result/` or `/nix/store` with shell tools; build into `.pstack/out` instead.

1. **Start clean:** require empty `git status --short` and passing `nix build`. Save old pin:
   `old=$(nix eval --impure --raw --expr '(builtins.getFlake (toString ./.)).inputs.upstream.outPath')`
2. **Pick target:** use the operator's SHA, or `git ls-remote https://github.com/cursor/plugins main`. Stop if it equals `nix eval --raw .#upstreamRev`.
3. **Clear gates:** `nix build -L --override-input upstream github:cursor/plugins/<target> 2>&1 | grep -E 'FAIL|terms '` until the census line prints with no `FAIL`. Never bump a `port/acks.json` hash without porting or reconciling the guarded rule.
4. **Diff:** `new=$(nix eval --impure --raw --expr '(builtins.fetchTree "github:cursor/plugins/<target>").outPath')` then `node .agents/skills/sync-upstream/upstream-diff.mjs "$old" "$new"`. Read `.pstack/upstream.diff` in full.
5. **Update & verify:** `nix flake update upstream && nix build -L && bun test test/unit && bun x tsc --noEmit`. Commit `flake.lock` with all ports in one commit naming old and new SHA.
6. **Report:** role changes (name removed `[roles]`/`[on_done_by_role]` lines for `~/.config/pstack-hc/config.toml`), new skills, `pstack-hc doctor` collisions, and gates cleared.
