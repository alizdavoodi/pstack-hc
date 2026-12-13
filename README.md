<div align="center">

# pstack-hc

Run upstream [pstack](https://github.com/cursor/plugins/tree/main/pstack) skills outside Cursor: spawn any coding CLI as a subagent (each model in its default agent) and follow every child in its own `hc` terminal.

[Why pstack-hc](#why-pstack-hc) | [Overview](#overview) | [Requirements](#requirements) | [Install](#install) | [First run](#first-run) | [Configuration](#configuration) | [Commands](#commands) | [Blind test writing](#blind-test-writing) | [State and worktrees](#state-and-worktrees) | [Sync upstream](#sync-upstream) | [Status](#status)

</div>

`pstack-hc` is built on upstream [pstack](https://github.com/cursor/plugins/tree/main/pstack), a collection of coding skills and multi-agent playbooks created by Lauren Tan (`poteto`) in [cursor/plugins](https://github.com/cursor/plugins). Inside Cursor, those playbooks spawn subagents through Cursor's built-in tools. `pstack-hc` does not fork or hand-edit the skill text. Instead, it compiles a pinned revision of upstream `pstack` (plus companion skills bundled from sibling plugins in `cursor/plugins`, such as `deslop` from [cursor-team-kit](https://github.com/cursor/plugins/tree/main/cursor-team-kit)) into a skill tree that works across six coding CLIs. Every spawning step runs `pstack-hc spawn` and collects results with `pstack-hc collect`, while one TOML file chooses which CLI, model, and reasoning effort each role uses.

## Why pstack-hc

Most coding CLIs only spawn subagents inside their own harness and hide child runs behind opaque tool calls. `pstack-hc` lifts both limits:

- **Any coding CLI as a subagent, with each model in its default agent.** Each role in [Configuration](#configuration) maps to any of the six [supported CLIs](#supported-clis) (`claude`, `codex`, `pi`, `omp`, `opencode`, `agy`), regardless of which CLI you run as your main agent. You can pair every model with the coding agent built for it (for example, Claude models in `claude`, OpenAI models in `codex`, or confined blind test writers in `pi`/`omp`), and mix CLIs side by side inside multi-model panels.
- **Follow every subagent directly in `hc`.** Because each subagent runs in its own live `hc` terminal, you can watch its progress in real time through `hc` or the optional Herdr app, inspect its output, or step in at any point. With `on_done = "retain"` (the default, overridable per role in `[on_done_by_role]`), child terminals stay open after collection so you can review the full session or send follow-up prompts (see [Managing running children](#managing-running-children)).

## Overview

When your main agent runs a pstack skill inside an `hc` terminal, `pstack-hc` manages the subagent lifecycle:

1. **Role routing.** `pstack-hc spawn` reads `~/.config/pstack-hc/config.toml` and maps each role to a seat (a CLI, model, and optional reasoning effort). A role resolves to a single child, a multi-model panel (one child per seat), or a pool (one seat chosen from a different model family than the parent).
2. **Terminal execution.** Each child starts in its own `hc` terminal with a brief file, a role contract, and CLI-specific permission and sandbox flags.
3. **Background watching.** A watcher terminal (`pstack-watch-<terminal>`) delivers briefs past startup dialogs, nudges stalled children, retries transient errors up to two times, falls back to another provider on account or quota errors, and sends a message to the main agent when a child has news.
4. **Collection.** Ordinary children write their answer to `report.md` and run `pstack-hc done` to finish a round with a verdict (`DONE`, `PASS`, `ISSUES`, or `BLOCKED`). Blind test writers have no shell, write `.pstack/report.md` inside their capsule, and finish when their turn ends. The main agent runs `pstack-hc collect` to read verdicts, report paths, and terminal status.
5. **Isolation.** Children spawned with `--environment cloud` work in dedicated git worktrees under `.pstack/worktrees/`. Blind test writers run inside an isolated directory (a capsule) containing only committed specification and context files.

### Supported CLIs

`pstack-hc` supports Linux and macOS (`x86_64` and `aarch64`) with six coding CLIs as main agents and as child seats:

| CLI | Project | Invoke a skill | Primary skill folder | Extra folders checked by `doctor` | Blind `test writer` |
| --- | --- | --- | --- | --- | --- |
| `claude` | Claude Code | `/poteto-mode` | `~/.claude/skills` | None | No |
| `codex` | OpenAI Codex CLI | `$poteto-mode` | `~/.codex/skills` | None | No |
| `pi` | pi coding agent | `/skill:poteto-mode` | `~/.agents/skills` | `~/.pi/agent/skills` | Yes |
| `omp` | oh-my-pi | `/skill:poteto-mode` | `~/.agents/skills` | `~/.omp/agent/skills` | Yes |
| `opencode` | opencode | `@poteto-mode` | `~/.agents/skills` | `~/.config/opencode/skills` | No |
| `agy` | Antigravity CLI | `/poteto-mode` | `~/.gemini/config/skills` | `~/.gemini/antigravity-cli/skills`, `~/.gemini/skills` | No |

When you link skills manually or through Home Manager, link them into the **Primary skill folder** for each CLI you use. `pstack-hc doctor` inspects both the primary and extra folders for name collisions.

## Requirements

You need these tools on Linux or macOS before installing `pstack-hc`:

- **`hc` ([herdr-core](https://github.com/herdrdev/herdr-core)) on `PATH`.** Install it with `curl -fsSL https://releases.herdr.dev/core/install.sh | sh` or from the [herdr-core repository](https://github.com/herdrdev/herdr-core). Start your main agent inside an `hc` terminal so `HC_TERMINAL_ID` is set. `pstack-hc` refuses to spawn outside `hc` because every child is an `hc` child of the calling terminal. The [Herdr desktop app](https://github.com/herdrdev/herdr-app) is optional and runs on the same core.
- **At least one supported CLI on `PATH`.** Install `claude`, `codex`, `pi`, `omp`, `opencode`, or `agy`. If you want blind test writing, or want `pstack-hc doctor`'s `test writer` check to pass, you also need `pi` or `omp`.
- **`git`.** Required for `--environment cloud` worktrees, `"test writer"`, and `"test deduplicator"`.
- **Either Bun (no Nix required) or Nix with flakes.** Use [Bun](https://bun.sh) if you do not use Nix or NixOS. Use Nix with flakes (and optionally Home Manager) if you want declarative builds and automatic skill symlinks.

## Install

Choose the install method that matches your environment.

### Without Nix (from source with Bun)

If you do not use NixOS or the Nix package manager, build the skill tree and wrapper directly with `bun` and `git`:

```sh
# 1. Clone pstack-hc
git clone https://github.com/alizdavoodi/pstack-hc.git
cd pstack-hc

# 2. Fetch the pinned upstream cursor/plugins commit from flake.lock
REV=$(bun -e 'console.log(JSON.parse(await Bun.file("flake.lock").text()).nodes.upstream.locked.rev)')
UPSTREAM=$(mktemp -d)
git init -q "$UPSTREAM"
git -C "$UPSTREAM" remote add origin https://github.com/cursor/plugins.git
git -C "$UPSTREAM" fetch --depth 1 -q origin "$REV"
git -C "$UPSTREAM" checkout -q FETCH_HEAD

# 3. Install sources and generate the skill tree under ~/.local/share/pstack-hc
SHARE="$HOME/.local/share/pstack-hc"
BIN="$HOME/.local/bin/pstack-hc"
mkdir -p "$SHARE" "$(dirname "$BIN")"
rm -rf "$SHARE/src" "$SHARE/port" "$SHARE/pstack"
cp -r src port "$SHARE/"
bun generate.mjs "$UPSTREAM" "$SHARE/pstack"
rm -rf "$UPSTREAM"

# 4. Create the wrapper binary (sets PSTACK_HC_TREE and PSTACK_HC_BIN)
BUN_BIN=$(command -v bun)
printf '#!/bin/sh\nexport PSTACK_HC_TREE="%s"\nexport PSTACK_HC_BIN="%s"\nexec "%s" "%s/src/main.ts" "$@"\n' \
  "$SHARE" "$BIN" "$BUN_BIN" "$SHARE" > "$BIN"
chmod +x "$BIN"
```

Add `~/.local/bin` to your `PATH` if it is not already there, then verify with `pstack-hc --help`.

Next, symlink the generated skills into the primary skill folder for each CLI you use (see [Supported CLIs](#supported-clis)). For example, for Claude Code and `pi`:

```sh
mkdir -p ~/.claude/skills ~/.agents/skills
ln -s "$(pstack-hc where pstack)"/skills/* ~/.claude/skills/
ln -s "$(pstack-hc where pstack)"/skills/* ~/.agents/skills/
```

> [!NOTE]
> Keep the installed tree at a path containing `/share/pstack-hc/pstack/skills/` (such as `~/.local/share/pstack-hc`), so `pstack-hc doctor` recognizes those symlinks as owned by `pstack-hc` instead of reporting shadowing warnings. `doctor` checks only for collisions and does not fail if zero skills are linked.

To upgrade a source install, run `git pull` and repeat steps 2 through 4. To uninstall, remove `~/.local/bin/pstack-hc`, `~/.local/share/pstack-hc`, and the symlinks pointing into `~/.local/share/pstack-hc/pstack/skills/`.

### With Nix and Home Manager

> [!IMPORTANT]
> If you previously installed upstream `pstack` in Claude Code or `pi`, clean it up before running `home-manager switch`. See [Remove conflicting pstack installs](#remove-conflicting-pstack-installs), or check first with `nix run github:alizdavoodi/pstack-hc -- doctor`.

Add the flake input and pass `homeManagerModules.default` in your `flake.nix`:

```nix
# flake.nix
{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    home-manager.url = "github:nix-community/home-manager";
    home-manager.inputs.nixpkgs.follows = "nixpkgs";
    pstack-hc.url = "github:alizdavoodi/pstack-hc"; # or "path:/path/to/pstack-hc"
  };

  outputs = { nixpkgs, home-manager, pstack-hc, ... }: {
    homeConfigurations."<user>" = home-manager.lib.homeManagerConfiguration {
      pkgs = nixpkgs.legacyPackages.aarch64-darwin; # or x86_64-linux, aarch64-linux, x86_64-darwin
      modules = [
        pstack-hc.homeManagerModules.default
        ./home.nix
      ];
    };
  };
}
```

Enable the module in your `home.nix`:

```nix
# home.nix
{
  programs.pstack-hc = {
    enable = true;

    # Optional: skip linking skills you already maintain yourself.
    # excludeSkills = [ "tdd" ];

    # Optional: disable symlinks for CLIs you do not use (all four default to true).
    # folders.claude = true;
    # folders.agents = true;
    # folders.codex = false;
    # folders.agy = true;
  };
}
```

Enabling `programs.pstack-hc` puts `pstack-hc` on `PATH` and creates one symlink per skill in `~/.claude/skills`, `~/.agents/skills`, `~/.codex/skills`, and `~/.gemini/config/skills`.

If you list a skill name in `excludeSkills`, Home Manager skips linking that skill into those four folders. Your own skill keeps handling the slash command, while pstack's copy stays inside the Nix store tree where other pstack skills reach it by absolute path.

> [!NOTE]
> `nix flake show` reports `homeManagerModules` as `unknown` because Nix only validates built-in flake output schemas. The module still evaluates normally.

### With Nix (without Home Manager)

Run the CLI once without installing:

```sh
nix run github:alizdavoodi/pstack-hc -- --help
```

Install into your Nix profile:

```sh
nix profile install github:alizdavoodi/pstack-hc
```

To upgrade or remove a Nix profile install later, run `nix profile upgrade pstack-hc` or `nix profile remove pstack-hc`.

Or build from a local clone:

```sh
git clone https://github.com/alizdavoodi/pstack-hc.git
cd pstack-hc
nix build
./result/bin/pstack-hc --help
```

The Nix wrapper sets `PSTACK_HC_TREE` and `PSTACK_HC_BIN` to the built store path. Always run the wrapped `bin/pstack-hc` binary rather than calling `bun src/main.ts` directly, because `spawn`, `collect`, `wait`, and `doctor` require the generated skill tree.

Without Home Manager, symlink the generated skills into your CLI's primary skill folder (see [Supported CLIs](#supported-clis)):

```sh
mkdir -p ~/.claude/skills
ln -s "$(pstack-hc where pstack)"/skills/* ~/.claude/skills/
```

`pstack-hc doctor` checks for name collisions, not missing symlinks, so verify that `ls ~/.claude/skills` (or your CLI's primary folder) lists the linked skills.

### Remove conflicting pstack installs

A second pstack installation in front of a CLI shadows `pstack-hc`. `pstack-hc doctor` checks for these conflicts and fails without deleting anything (paths are printed as expanded absolute paths under `$HOME`):

```text
FAIL  conflict: the upstream Claude plugin pstack@cursor-plugins is enabled in /Users/you/.claude/settings.json
FAIL  conflict: a pstack-pi package is installed in /Users/you/.pi/agent/settings.json
FAIL  conflict: /Users/you/.claude/rules/pstack-models.md exists
FAIL  conflict: /Users/you/.pi/agent/pstack-models.md exists
```

Before switching or starting your first run, clear any conflicts that apply to your machine:

1. Disable `pstack@cursor-plugins` in `~/.claude/settings.json`.
2. Remove any `pstack-pi` or `pstack-claude` package from `~/.pi/agent/settings.json`.
3. Delete `~/.claude/rules/pstack-models.md` and `~/.pi/agent/pstack-models.md`. `config.toml` replaces both files.
4. Move or exclude any unmanaged folder whose name matches a pstack skill in the skill folders listed under [Supported CLIs](#supported-clis). Home Manager refuses to overwrite unmanaged folders in its four managed folders (`~/.claude/skills`, `~/.agents/skills`, `~/.codex/skills`, and `~/.gemini/config/skills`). `excludeSkills` skips only those four folders.

When you intentionally keep your own skills, `doctor` prints a warning instead of a failure:

```text
warn  skills /Users/you/.claude/skills: 2 names are not pstack-hc's and shadow pstack's: deslop, tdd
```

## First run

1. Start your main coding agent inside an `hc` terminal, for example `hc run claude` or a tab in the Herdr app.
2. Generate your initial configuration file:

   ```sh
   pstack-hc setup
   ```

   `setup` detects installed CLIs and their listed models, drops seats your machine cannot run, and writes `~/.config/pstack-hc/config.toml`. It never overwrites an existing file. To regenerate the config later after installing a new CLI or upgrading `pstack-hc`, move `config.toml` aside and run `pstack-hc setup` again.
3. Validate your environment from inside the `hc` terminal:

   ```sh
   pstack-hc doctor
   ```

   Fix any `FAIL` lines and rerun `pstack-hc doctor`. `doctor` checks `hc` reachability, every configured seat, conflicting installs, skill collisions, and prints the resolved role table.

   > [!NOTE]
   > `doctor` checks whether the `"test writer"` role resolves to `pi` or `omp`, the two CLIs with measured read confinement. `setup` does not write a `"test writer"` line, so it inherits `general`. If `general` resolves to another CLI (such as `claude`), `doctor` prints `FAIL  test writer: claude: spawn refuses it: cannot carry a blind test writer: its read confinement is not measured`. Outside an `hc` terminal, `doctor` prints `FAIL  test writer: cannot tell which CLI you are; name a seat`. To clear it, add a valid `pi` or `omp` seat under `[roles]`, such as `"test writer" = "pi:<provider>/<model> high"`. If you do not use blind test writing and have neither `pi` nor `omp`, that single `FAIL` does not block normal skills.

4. List your installed skills with `ls "$(pstack-hc where pstack)/skills"`. Start with `poteto-help` or `poteto-mode` using your CLI's invocation syntax from [Supported CLIs](#supported-clis), such as `/poteto-help` in Claude Code or `agy`, `$poteto-help` in Codex, `/skill:poteto-help` in `pi` or `omp`, or `@poteto-help` in `opencode`.

To read the full operational manual that pstack skills reference, run `pstack-hc --skill`.

### What a run looks like

When a skill spawns subagents, the main agent writes a brief to a file and passes that file path to `pstack-hc spawn`:

```sh
printf 'List all exported functions in src/roles.ts and explain what each returns.\n' > brief.md
pstack-hc spawn general brief.md
```

`spawn` starts the child terminal, ensures the background watcher is running, and returns right away:

```text
general-1-t1s3  t52  claude:opus xhigh  started
next: end your turn or do other work. The message "pstack-hc: subagent news. Run `pstack-hc collect`." arrives when a child finishes or needs you.
```

When the child finishes, the watcher sends that message to the main agent. Running `pstack-hc collect` prints the verdict, elapsed time, report file path, and terminal status:

```text
general-1-t1s3  done DONE  2m  report=/Users/you/.local/state/pstack-hc/runs/t1s3-1796130926851/general-1-t1s3/report.md  retained
nothing pending
```

## Configuration

One file at `~/.config/pstack-hc/config.toml` (or `$XDG_CONFIG_HOME/pstack-hc/config.toml`) configures every main CLI.

The block below is an annotated example after hand-editing. `pstack-hc setup` generates a smaller starting file: it leaves `[on_done_by_role]` empty and omits `[blind]`, `"test writer"`, and `"test deduplicator"`. Replace the example model IDs with models your installed CLIs accept.

```toml
budget    = "large"    # default effort for seats without one: unlimited | large | medium | small
approvals = "auto"     # child permission mode: auto | full
on_done   = "retain"   # child terminal after collection: retain | remove

[on_done_by_role]
"swarm workers" = "remove"

# Optional: provider extensions loaded inside pi during confined blind test runs.
# [blind]
# pi_extensions = ["~/.pi/agent/extensions/my-provider.ts"]

[roles]
"feature, refactoring"   = "inherit-parent"
"bug-fix"                = "inherit-parent"
"perf-issue"             = "inherit-parent"
"hillclimb"              = "inherit-parent"
"judgment and prose"     = "claude:opus xhigh"
"arena runners"          = ["claude:opus xhigh", "codex:gpt-6.1-sol xhigh"]
"arena cross-judge pool" = ["claude:opus xhigh", "codex:gpt-6.1-sol xhigh"]
"swarm workers"          = "pi:openai/gpt-6.1-sol high"
"interrogate reviewers"  = ["claude:opus xhigh", "codex:gpt-6.1-sol xhigh"]

# Additional roles defined by pstack-hc:
general             = "inherit-parent"
fast                = "claude:haiku low"
fallback            = ["codex:gpt-6.1-sol high", "inherit-parent"]
"test writer"       = "pi:openai/gpt-6.1-sol high"
"test deduplicator" = "inherit-parent"
```

After every edit to `config.toml`, run `pstack-hc doctor`. `doctor` prints every config error one per line, whereas `spawn` and `collect` print only the first line of a config error and exit `70`.

### Configuration rules

- **Seats.** Write `"<cli>:<model> [effort]"` or `"inherit-parent"`. `inherit-parent` runs the child on the calling agent's own CLI and model.
- **Effort levels and budget.** Valid effort levels are `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, and `max`. When a seat omits an effort, `budget` supplies the target (`unlimited` maps to `max`, `large` to `xhigh`, `medium` to `high`, and `small` to `medium`) and clamps it to the closest level the model supports. A seat that names an effort pins it, so `--effort` on `spawn` leaves it unchanged.
- **Role kinds.** A single role takes one seat. A panel role (such as `"arena runners"` or `"interrogate reviewers"`) takes a list and starts one child per seat. A pool role (`"arena cross-judge pool"`) takes a list and picks one seat from a different model family than the parent or `--unlike` target. `fallback` is a chain tried in order when a child fails with an account, billing, auth, or missing-model error.
- **Model checks.** `pi` (`pi --list-models`), `omp` (`omp models --json`), `opencode` (`opencode api get /api/model`), and `agy` (`agy models`) expose live model catalogs that `setup` and `doctor` validate. `claude` and `codex` have no model-listing command, so `doctor` prints `warn` for their seats instead of failing.
- **Blind provider extensions.** `[blind].pi_extensions` accepts an array of absolute paths or `~/...` paths. Only `pi` loads them during blind test runs, and those files execute as trusted code inside `pi`'s process. `doctor` prints `FAIL` if a listed file is missing and `warn` when it exists.

### Child approval modes

`approvals` controls the permission flags passed to each child CLI:

| CLI | `approvals = "auto"` (default) | `approvals = "full"` |
| --- | --- | --- |
| `claude` | `--permission-mode auto` | `--permission-mode bypassPermissions` |
| `codex` | `-a never -s workspace-write` | `-a never -s danger-full-access` |
| `pi` | No approval prompts | No approval prompts |
| `omp` | `--approval-mode=write` (edits files unasked, prompts before each shell command) | `--approval-mode=yolo` |
| `opencode` | Default permissions (no `--auto` flag) | `--auto` |
| `agy` | `--mode accept-edits --sandbox` | `--dangerously-skip-permissions` |

When a child stops at a startup dialog or permission prompt, `pstack-hc` never answers the prompt itself. It prints a `blocked` row so the main agent inspects the child's screen with `hc read --lines 30 <child>`, approves benign prompts with `hc keys <child> ...`, and escalates destructive actions or login prompts to you. Run `pstack-hc --skill` to read the full approval policy.

## Commands

Run `pstack-hc` (or `pstack-hc --help`) for a command summary, and `pstack-hc <command> --help` for full flag syntax.

| Command | Caller | Purpose |
| --- | --- | --- |
| `pstack-hc setup` | Operator | Write `~/.config/pstack-hc/config.toml` from detected CLIs and models when absent. |
| `pstack-hc doctor` | Operator | Validate `hc`, seats, conflicts, and skill collisions, then print the resolved role table. |
| `pstack-hc spawn <role> <brief.md>...` | Parent | Start children (`seats x brief files`), or start `"test writer"` with one `task.json`. |
| `pstack-hc collect [child...]` | Parent | Print finished reports and pending children without blocking or sending. |
| `pstack-hc wait [child...]` | Parent | Blocking collection for callers without a watcher, such as nested children. Waits up to 100 s for news (up to 110 s total if it starts a redelivery or retry). |
| `pstack-hc done [--status V]` | Child | Mark the current round complete (`DONE`, `PASS`, `ISSUES`, or `BLOCKED`) after writing `report.md`. |
| `pstack-hc where <fact>` | Any | Print a CLI-specific path or string. Works anywhere: `pstack`, `transcripts /abs/path`. Needs an `hc` terminal: `store`, `skills`, `rules`, `invoke <skill>`, `transcripts [child]`. |
| `pstack-hc watch <main>` | Internal | Background watcher started by `spawn` or `collect`. You do not run this directly. |
| `pstack-hc --skill` | Any | Print the full operational manual (spawning skills embed its spawn block and reference this command). |

Exit codes are `0` for success (including bare `pstack-hc`), `1` for a refusal or `doctor` failure, `2` for a usage error, and `70` for an internal failure or an uncaught precondition error (such as running `collect` or `wait` outside `hc`, or running `spawn` or `collect` with an invalid `config.toml`).

### Managing running children

Because children run as `hc` terminals (and stay alive after collection when `on_done = "retain"`), you inspect or control them with plain `hc` commands:

- `hc read --lines 40 <child>` reads the child's terminal output without disturbing it.
- `hc send <child> "<text>"` sends a follow-up prompt for another round.
- `hc interrupt <child>` stops the child's active turn.
- `hc kill <child> && hc rm <child>` stops and removes a running or retained child terminal.

## Blind test writing

`pstack-hc` adds two dedicated roles for writing tests from a specification without exposing production implementation code:

- **`"test writer"`** takes one `task.json` file naming a git commit (`base`), a specification file, a destination folder (`dest`), and curated context files (`declarations`, `examples`, `support`, `docs`). `pstack-hc` copies only those committed blobs into an isolated capsule and launches a confined `pi` or `omp` child with file tools only and no shell. When the writer writes `.pstack/report.md` and ends its turn, `pstack-hc collect` seals new files under `dest` into `<child-state-dir>/sealed/` and records their SHA-256 hashes in `sealed.json`.
- **`"test deduplicator"`** runs in its own git worktree after your implementation passes the sealed tests. It removes duplicate tests and merges related test files without changing tested behavior.

Run `pstack-hc --skill` (or read `port/manual.md`) for the `task.json` schema and the full six-step workflow.

## State and worktrees

- **Run state.** `~/.local/state/pstack-hc/runs/<terminal>-<created-ms>[-<session-pid>]/<child>/` (or under `$XDG_STATE_HOME`) stores each child's `brief.md`, `report.md`, markers, saved screen tails (`collected-<round>.json`), and blind capsules or sealed tests. What the parent acts on, each child's `launch.json` and readonly snapshot, lives in `<run>/.parent/<child>/`, outside the state dir a sandboxed child may write. A child on a seat with no sandbox can write anywhere the user can. Nested children live under `<child>/sub/`. Inside an `hc` terminal, `pstack-hc where store` prints the active run folder for a main agent, or `<child>/sub/` for a child. `pstack-hc` never deletes briefs, reports, launch records, markers, or collected snapshots. A later blind-writer round replaces `sealed/` and `sealed.json` with the new seal.
- **`$XDG_STATE_HOME` and `hc`.** `hc` also reads `$XDG_STATE_HOME` to locate its core socket. Keep `$XDG_STATE_HOME` aligned with the running `hc` core, or set `HC_SOCKET` to the core socket path.
- **Git worktrees.** Children spawned with `--environment cloud` (and `"test deduplicator"`) work in `<repo>/.pstack/worktrees/<child>` on branch `pstack/<child>`. `pstack-hc` appends `.pstack/` to the repository's `info/exclude` and never deletes worktrees.
- **Launch templates.** Each spawn writes a single-use template in `~/.config/herdr-core/templates` (or `$XDG_CONFIG_HOME/herdr-core/templates`) and removes it once `hc run` creates the terminal.

## Sync upstream

The pinned upstream [cursor/plugins](https://github.com/cursor/plugins) revision (source of [pstack](https://github.com/cursor/plugins/tree/main/pstack) and bundled companion skills in `port/companions.json`) lives in `flake.lock`. To update it, ask an agent in this repository to sync upstream. It follows `.agents/skills/sync-upstream/SKILL.md`, which diffs the old and new upstream trees, runs the generator checks, ports any required changes, and updates `flake.lock` last. After a sync, check `config.toml` with `pstack-hc doctor` in case any role names changed.

## Status

What is verified today:

- **Unit tests and build checks.** `nix flake check` and `nix build` run the generator checks, CLI invariants, doc checks, and pure unit tests (`bun test test/unit`).
- **Hermetic integration tests.** `bun test` tests `spawn`, `collect`, `wait`, `watch`, `done`, retries, fallback, nudges, approval dialogs, blind sealing, and terminal lifecycles against fake CLIs in a private `hc` core.
- **Protocol models.** `bun run test:tear` runs state-model tests for child completion, the wait loop, and blind capsules. Known-bug interleavings are currently masked (`--masks` lists them).
- **Home Manager install.** `nix/home-manager.nix` has been applied to a real user home with all four managed skill folders.
- **Live CLI sessions.** Real Claude Code children (`bash verify/live.sh claude`), live `agy` main and child sessions (both `auto` and `full` approvals), live `opencode` main and child sessions, a live `pi` blind test-writer probe (`verify/blind-live.ts`, tailored to a `pi` provider extension and model), and `omp` launch and confinement flags (`omp 18.18.8` and `18.19.0`) have been verified.

What has not been verified end-to-end with live providers:

- Real Codex main or child sessions. Codex launch and sandbox flags were measured with `codex sandbox`, and Codex handling of upstream skills marked explicit-only is untested.
- Live failure recovery (account fallback, transient retries, and stalled-child nudges) against real providers outside the hermetic suite.

## Maintainers

See `AGENTS.md` for architecture boundaries, generator checks, placeholder rules, and test commands (`bun test test/unit`, `bun test`, `nix flake check`, `nix build -L`).
