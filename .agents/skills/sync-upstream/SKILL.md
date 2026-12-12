---
name: sync-upstream
description: Move pstack-hc's pin on upstream cursor/plugins to a newer commit and port what the gates name. Use for "sync upstream", "update pstack", "move the pin", or when a newer upstream pstack is out.
---

# Sync upstream

You move the `upstream` input in `flake.lock` to a newer `cursor/plugins` commit and make every port the build asks for. Read `AGENTS.md` "Where things go" first. It is the contract.

Every fix lands in `generate.mjs` or `port/`. The tree is a build output, so nothing under `result/` or `.pstack/out` is ever edited. The lock moves only in step 5, so a failed attempt leaves nothing to undo.

Do not read files under `result/` or `/nix/store` with shell tools. Run the generator into `.pstack/out` and read that instead.

## 1. Start clean

Proceed when `git status --short` prints nothing and `nix build` succeeds. Otherwise stop and report what is dirty or failing.

Note the old source path:

```sh
old=$(nix eval --impure --raw --expr '(builtins.getFlake (toString ./.)).inputs.upstream.outPath')
```

## 2. Pick the target

The target is the sha the operator named. Else run `git ls-remote https://github.com/cursor/plugins main` and take its sha. If it equals `nix eval --raw .#upstreamRev`, report that the pin is current and stop.

## 3. Clear every gate

```sh
nix build -L --override-input upstream github:cursor/plugins/<target> 2>&1 | grep -E 'FAIL|terms '
```

Each `FAIL` line ends with `… <the port to make>`. Make that port, then rerun. G2, G3 and G6 stop the build before the later gates run, so more `FAIL` lines can appear once those clear. Repeat until the build prints the census line (`terms …, skills …, roles …`) and no `FAIL`.

| Gate | Port |
| --- | --- |
| G2 terms | the TERMS parser in `generate.mjs` |
| G3 acks | port the upstream change into the rule that encodes it (role kinds, budget levels, verdict words, pool pick, the effort rule, the spawn fields), or for a `{ sha256, guards }` entry review the guarded port rule (keep, adapt, or retire it), then set the printed hash in `port/acks.json`. Editing the hash is the acknowledgment, so never set it without the port or review. |
| G4 coverage | a `ROWS` entry in `port/terms.mjs` |
| G5 spawn census | `ROLE_KIND` or `FIELDS` in `port/terms.mjs`, plus a spawn flag in `COMMANDS` of `src/main.ts` and `port/manual.md` |
| G6 roles | the roles parser in `generate.mjs`, or `ROLE_KIND` |
| G7 patches | the find text in `port/patches.mjs`, so it occurs exactly once |
| G8 structure | a link or H1 rule in `generate.mjs`, or report it upstream |
| G9 residue | a `PORT_TERMS` entry and its `ROWS` line in `port/terms.mjs` |
| G10 adapter pointer | the adapter-pointer rule in `generate.mjs`. If upstream really dropped every pointer, delete the rule and its test case. |

## 4. Read what changed

```sh
new=$(nix eval --impure --raw --expr '(builtins.fetchTree "github:cursor/plugins/<target>").outPath')
node .agents/skills/sync-upstream/upstream-diff.mjs "$old" "$new"
```

The script refuses when both sources resolve to one store path, which is what reading the target through `./.`'s own input does: `--override-input` never reaches `builtins.getFlake`, and 00f8bff was a step that diffed the old pin against itself and read 0 lines as "nothing changed". It writes the `pstack/` diff to `.pstack/upstream.diff` and classes every other changed path: `read` is what the port consumes (`pstack/` and each companion skill), `other` is marketplace additions, CI and README text the port never sees. An empty `pstack/` diff with a non-empty `other` is a real sync.

Read the `pstack/` diff in full. A gate catches a changed shape, not a changed meaning, so for each hunk ask whether the injected block, a `ROWS` line or a patch now says something false. Fix it in `port/` the same way.

## 5. Move the pin and test

```sh
nix flake update upstream
nix build -L 2>&1 | tail -3
bun test test/unit
bun x tsc --noEmit
```

Every command must pass. Commit `flake.lock` together with every port as one commit. The message says what upstream changed and names the old and new sha.

## 6. Report

- The role diff, from setup-pstack step 5: `diff <(sed -n '/^### 5\./,/^### 6\./p' "$old/pstack/skills/setup-pstack/SKILL.md") <(sed -n '/^### 5\./,/^### 6\./p' "$new/pstack/skills/setup-pstack/SKILL.md")`. Name every added, removed or renamed role and whether its kind changed. The operator edits `~/.config/pstack-hc/config.toml` for these. A removed role fails every `pstack-hc` command until its lines are gone from `[roles]` and `[on_done_by_role]`, so say which lines to delete. Also remove it from the `setup` template in `src/doctor.ts`.
- New skills: `comm -13 <(ls "$old/pstack/skills") <(ls "$new/pstack/skills")`.
- New name collisions: run `pstack-hc doctor` after the operator rebuilds, and quote its `skills …` lines. A new skill whose name the operator already uses needs a new `excludeSkills` entry in their home-manager config.
- Each gate that fired and the port that cleared it.
