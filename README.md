<p align="center">
  <img src="docs/pstack-hc-hero.webp" width="100%" alt="A potato conductor leads Claude Code, Codex and pi through one playbook, each working in its own live terminal.">
</p>

<h1 align="center">pstack-hc</h1>

<p align="center"><b>Upstream pstack playbooks for any coding CLI on Linux and macOS.</b><br>Spawn any coding CLI as a subagent, pair every model with its default agent, and follow every child live in its own <code>hc</code> terminal.</p>

<p align="center">Works with <b>Claude Code</b>, <b>Codex</b>, <b>pi</b>, <b>oh-my-pi</b>, <b>opencode</b> and <b>Antigravity</b>.</p>

<p align="center">
  <a href="https://github.com/alizdavoodi/pstack-hc/releases/latest"><img src="https://img.shields.io/github/v/release/alizdavoodi/pstack-hc?label=release&amp;color=80abcf" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/Linux%20%7C%20macOS-697e92" alt="Linux and macOS">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-9ac7dc" alt="MIT license"></a>
  <a href="https://github.com/alizdavoodi/pstack-hc/stargazers"><img src="https://img.shields.io/github/stars/alizdavoodi/pstack-hc?style=flat&amp;color=80abcf" alt="GitHub stars"></a>
</p>

<p align="center"><a href="#install"><b>Install</b></a>: ask your agent, run one line, or use Nix.</p>

Type `/poteto-mode` in Claude Code (or `$poteto-mode` in Codex, `/skill:poteto-mode` in `pi`) and say what you want built. The playbook fans work out across your coding CLIs, each in its own `hc` terminal, using the models and subscriptions you already have.

Most coding CLIs only spawn subagents inside their own harness and hide child runs behind opaque tool calls. You can't pair a Claude parent with a Codex reviewer, or watch a stuck child work. `pstack-hc` lifts both limits: it compiles a pinned revision of upstream [pstack](https://github.com/cursor/plugins/tree/main/pstack) (plus companion skills like `deslop`) so every spawn goes through `hc` and one TOML file.

- **Every model in its default agent.** Map each role to `claude`, `codex`, `pi`, `omp`, `opencode`, or `agy`, and mix CLIs side by side in multi-model panels.
- **Watch every child live.** Each subagent runs in its own `hc` terminal, so you can read its output, send follow-ups, or step in at any point.
- **Compiles upstream, never forks.** Builds straight from a pinned [cursor/plugins](https://github.com/cursor/plugins) revision instead of hand-editing skill prose.
- **Recovers on its own.** A background watcher clears startup dialogs, nudges stalled children, retries transient errors, and falls back to another provider on quota or auth failures.
- **Safe and isolated.** Approvals stay bounded by default, destructive or login prompts come back to you, and `--environment cloud` children work in dedicated git worktrees.

## Install

Requires Linux or macOS (`x86_64` or `aarch64`), [`hc`](https://github.com/herdrdev/herdr-core) on `PATH`, at least one supported CLI, and `git` for cloud worktrees. The standalone release needs **neither Bun nor Nix**.

If you don't have `hc` yet, install [herdr-core](https://github.com/herdrdev/herdr-core) first (the [Herdr desktop app](https://github.com/herdrdev/herdr-app) is optional and runs on the same core):

```sh
curl -fsSL https://releases.herdr.dev/core/install.sh | sh
```

**Ask your agent.** Paste this into your coding CLI:

```text
Install pstack-hc from https://github.com/alizdavoodi/pstack-hc using the
one-line installer. Show me the command before you run it.
```

**Or run one line.** It checks the release's `SHA256SUMS`, installs under `~/.local`, and links skills for every supported CLI on `PATH` without overwriting existing skills.

```sh
curl -fsSL https://raw.githubusercontent.com/alizdavoodi/pstack-hc/main/install.sh | sh
```

Rerun the command to upgrade. Older generations under `~/.local/lib/pstack-hc` stay in place so already-running children keep working. If `~/.local/bin` is not on your `PATH`, the script prints the export line to add.

**Using Nix and Home Manager?** Add the flake input and enable `programs.pstack-hc`:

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

```nix
# home.nix
{
  programs.pstack-hc = {
    enable = true;

    # Optional: skip linking skills you maintain yourself (pstack still reaches its copy in the store).
    # excludeSkills = [ "tdd" ];

    # Optional: disable symlinks for CLIs you do not use (all four default to true).
    # folders.claude = true;
    # folders.agents = true;
    # folders.codex = false;
    # folders.agy = true;
  };
}
```

Enabling `programs.pstack-hc` puts `pstack-hc` on `PATH` and creates one symlink per skill in `~/.claude/skills`, `~/.agents/skills`, `~/.codex/skills`, and `~/.gemini/config/skills`. (`nix flake show` prints `homeManagerModules` as `unknown` because Nix only validates built-in output schemas; the module still evaluates normally.)

<details>
<summary><b>Using Nix without Home Manager</b> (<code>nix profile</code>, <code>nix run</code>, or local <code>nix build</code>)</summary>

Run once without installing:

```sh
nix run github:alizdavoodi/pstack-hc -- --help
```

Install into your Nix profile and link skills for the CLIs on `PATH`:

```sh
nix profile install github:alizdavoodi/pstack-hc
pstack-hc link
```

After `nix profile upgrade pstack-hc`, rerun `pstack-hc link`. Before `nix profile remove pstack-hc`, run `pstack-hc link --remove`.

Or build from a local clone:

```sh
git clone https://github.com/alizdavoodi/pstack-hc.git
cd pstack-hc
nix build
./result/bin/pstack-hc link
```

The Nix wrapper sets `PSTACK_HC_TREE` and `PSTACK_HC_BIN` to the store path. Always run the wrapped `bin/pstack-hc` binary rather than calling `bun src/main.ts` directly, because `spawn`, `collect`, `wait`, and `doctor` require the generated skill tree.

</details>

<details>
<summary><b>Install options and uninstall</b> (custom prefix, pinned version, cleanup)</summary>

- `PSTACK_HC_PREFIX` installs elsewhere: `curl -fsSL https://raw.githubusercontent.com/alizdavoodi/pstack-hc/main/install.sh | PSTACK_HC_PREFIX="$HOME/tools" sh`
- `PSTACK_HC_VERSION` pins a release tag.
- `PSTACK_HC_NO_LINK=1` skips skill linking.
- If you previously installed manually from source at `~/.local/bin/pstack-hc` or `~/.local/share/pstack-hc`, move those aside before your first run.
- To choose a specific CLI or omit skill names when linking, see `pstack-hc link --help`.

To uninstall (substituting your prefix if you set `PSTACK_HC_PREFIX`):

```sh
pstack-hc link --remove
rm -rf ~/.local/bin/pstack-hc ~/.local/share/pstack-hc ~/.local/lib/pstack-hc
```

Uninstall leaves `~/.config/pstack-hc` and run history in place.

</details>

<details>
<summary><b>Already have upstream pstack installed?</b> Clear conflicts first</summary>

A second pstack install in front of a CLI shadows `pstack-hc`. Check with `pstack-hc doctor` (or `nix run github:alizdavoodi/pstack-hc -- doctor` before `home-manager switch`); `doctor` reports conflicts without deleting anything:

```text
FAIL  conflict: the upstream Claude plugin pstack@cursor-plugins is enabled in /Users/you/.claude/settings.json
FAIL  conflict: a pstack-pi package is installed in /Users/you/.pi/agent/settings.json
FAIL  conflict: /Users/you/.claude/rules/pstack-models.md exists
FAIL  conflict: /Users/you/.pi/agent/pstack-models.md exists
```

Clear any that apply:

1. Disable `pstack@cursor-plugins` in `~/.claude/settings.json`.
2. Remove any `pstack-pi` or `pstack-claude` package from `~/.pi/agent/settings.json`.
3. Delete `~/.claude/rules/pstack-models.md` and `~/.pi/agent/pstack-models.md` (`config.toml` replaces both).
4. Move or exclude any unmanaged folder whose name matches a pstack skill in the skill folders listed under [Every model in its own agent](#every-model-in-its-own-agent). Home Manager refuses to overwrite unmanaged folders in its four managed folders; `excludeSkills` skips only those four.

When you intentionally keep your own skills, `doctor` warns instead of failing:

```text
warn  skills /Users/you/.claude/skills: 2 names are not pstack-hc's and shadow pstack's: deslop, tdd
```

</details>

Then start your agent inside an `hc` terminal and initialize your config:

```sh
hc run claude       # or open a tab in the Herdr app (HC_TERMINAL_ID must be set)
pstack-hc setup     # writes ~/.config/pstack-hc/config.toml from detected CLIs
pstack-hc doctor    # checks hc, seats, conflicts, and prints your role table
```

`setup` drops seats your machine cannot run and never overwrites an existing config (move `config.toml` aside to regenerate it later). Once `doctor` is green, list every installed skill with `ls "$(pstack-hc where pstack)/skills"`, read the full manual with `pstack-hc --skill`, and try `/poteto-help` or `/poteto-mode` (`$poteto-mode` in Codex, `/skill:poteto-mode` in `pi` or `omp`, `@poteto-mode` in `opencode`).

## See every subagent live

When a playbook spawns subagents, the main agent writes a brief to a file and calls `pstack-hc spawn`. `spawn` starts each child in its own `hc` terminal, starts the background watcher (`pstack-watch-<terminal>`), and returns immediately:

```sh
printf 'List all exported functions in src/roles.ts and explain what each returns.\n' > brief.md
pstack-hc spawn general brief.md
```

```text
general-1-t1s3  t52  claude:opus xhigh  started
next: end your turn or do other work. The message "pstack-hc: subagent news. Run `pstack-hc collect`." arrives when a child finishes or needs you.
```

Each child writes its answer to `report.md` and calls `pstack-hc done` with a verdict (`DONE`, `PASS`, `ISSUES`, or `BLOCKED`). While it runs, the watcher clears startup dialogs, nudges stalled children, retries transient errors up to two times, falls back to another provider on quota or auth errors, and pings the main agent when there is news.

Running `pstack-hc collect` returns the verdict, elapsed time, report path, and terminal status:

```text
general-1-t1s3  done DONE  2m  report=/Users/you/.local/state/pstack-hc/runs/t1s3-1796130926851/general-1-t1s3/report.md  retained
nothing pending
```

Because children stay open by default (`on_done = "retain"`, overridable per role in `[on_done_by_role]`), you inspect or steer any child with plain `hc`:

- `hc read --lines 40 <child>` reads the terminal without disturbing it.
- `hc send <child> "<text>"` sends a follow-up prompt for another round.
- `hc interrupt <child>` stops the active turn.
- `hc kill <child> && hc rm <child>` stops and removes a running or retained child.

## Every model in its own agent

Six coding CLIs work both as your main agent and as child seats:

| CLI | Project | Invoke a skill | Primary skill folder | Extra folders checked by `doctor` |
| --- | --- | --- | --- | --- |
| `claude` | Claude Code | `/poteto-mode` | `~/.claude/skills` | None |
| `codex` | OpenAI Codex CLI | `$poteto-mode` | `~/.codex/skills` | None |
| `pi` | pi coding agent | `/skill:poteto-mode` | `~/.agents/skills` | `~/.pi/agent/skills` |
| `omp` | oh-my-pi | `/skill:poteto-mode` | `~/.agents/skills` | `~/.omp/agent/skills` |
| `opencode` | opencode | `@poteto-mode` | `~/.agents/skills` | `~/.config/opencode/skills` |
| `agy` | Antigravity CLI | `/poteto-mode` | `~/.gemini/config/skills` | `~/.gemini/antigravity-cli/skills`, `~/.gemini/skills` |

`pstack-hc link` and the Home Manager module manage the primary folders. `pstack-hc doctor` inspects both primary and extra folders for collisions.

One file at `~/.config/pstack-hc/config.toml` (or `$XDG_CONFIG_HOME/pstack-hc/config.toml`) routes every role across your installed CLIs. The example below is annotated after hand-editing; `pstack-hc setup` generates a starting file with an empty `[on_done_by_role]` table and only seats your machine can run (replace example model IDs with models your CLIs accept):

```toml
budget    = "large"    # default effort for seats without one: unlimited | large | medium | small
approvals = "auto"     # child permission mode: auto | full
on_done   = "retain"   # child terminal after collection: retain | remove

[on_done_by_role]
"swarm workers" = "remove"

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
general  = "inherit-parent"
fast     = "claude:haiku low"
fallback = ["codex:gpt-6.1-sol high", "inherit-parent"]
```

Run `pstack-hc doctor` after every edit to `config.toml`. `doctor` lists every config error one per line, whereas `spawn` and `collect` print only the first error line and exit `70`.

<details>
<summary><b>Configuration rules</b> (seats, effort levels, role kinds, model checks)</summary>

- **Seats.** Write `"<cli>:<model> [effort]"` or `"inherit-parent"`. `inherit-parent` runs the child on the calling agent's own CLI and model.
- **Effort levels and budget.** Valid effort levels are `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, and `max`. When a seat omits an effort, `budget` supplies the target (`unlimited` -> `max`, `large` -> `xhigh`, `medium` -> `high`, `small` -> `medium`) and clamps it to the closest level the model supports. A seat that names an effort pins it, so `--effort` on `spawn` leaves it unchanged.
- **Role kinds.** A single role takes one seat. A panel role (`"arena runners"`, `"interrogate reviewers"`) takes a list and starts one child per seat. A pool role (`"arena cross-judge pool"`) takes a list and picks one seat from a different model family than the parent or `--unlike` target. `fallback` is a chain tried in order on account, billing, auth, or missing-model errors.
- **Model checks.** `pi` (`pi --list-models`), `omp` (`omp models --json`), `opencode` (`opencode api get /api/model`), and `agy` (`agy models`) expose live model catalogs validated by `setup` and `doctor`. `claude` and `codex` have no model-listing command, so `doctor` prints `warn` for their seats instead of failing.

</details>

## Approvals stay under your control

`approvals` sets the permission flags passed to each child CLI (`auto` by default):

| CLI | `approvals = "auto"` (default) | `approvals = "full"` |
| --- | --- | --- |
| `claude` | `--permission-mode auto` | `--permission-mode bypassPermissions` |
| `codex` | `-a never -s workspace-write` | `-a never -s danger-full-access` |
| `pi` | No approval prompts | No approval prompts |
| `omp` | `--approval-mode=write` (edits files unasked, prompts before each shell command) | `--approval-mode=yolo` |
| `opencode` | Default permissions (no `--auto` flag) | `--auto` |
| `agy` | `--mode accept-edits --sandbox` | `--dangerously-skip-permissions` |

When a child stops at a startup dialog or permission prompt, `pstack-hc` never answers the prompt itself. It surfaces a `blocked` row so the main agent inspects the screen with `hc read --lines 30 <child>`, approves benign prompts with `hc keys <child> ...`, and leaves destructive actions and sign-ins to you. Run `pstack-hc --skill` to read the full approval policy.

## Isolated worktrees, clean state

Children spawned with `--environment cloud` work in dedicated git worktrees at `<repo>/.pstack/worktrees/<child>` on branch `pstack/<child>`. `pstack-hc` adds `.pstack/` to the repository's `info/exclude` and never deletes worktrees or run history.

What the parent trusts (each child's `launch.json` and readonly snapshot) lives in `<run>/.parent/<child>/`, outside the state directory a sandboxed child can write. A child on a seat with no sandbox can still write anywhere the user can.

<details>
<summary><b>State layout, <code>$XDG_STATE_HOME</code>, and launch templates</b></summary>

- **Run state.** `~/.local/state/pstack-hc/runs/<terminal>-<created-ms>[-<session-pid>]/<child>/` (or under `$XDG_STATE_HOME`) stores `brief.md`, `report.md`, markers, and saved screen tails (`collected-<round>.json`). Nested children live under `<child>/sub/`. Inside an `hc` terminal, `pstack-hc where store` prints the active run folder (or `<child>/sub/` for a child).
- **`$XDG_STATE_HOME` and `hc`.** `hc` also reads `$XDG_STATE_HOME` to find its core socket. Keep `$XDG_STATE_HOME` aligned with the running `hc` core, or set `HC_SOCKET` to the core socket path.
- **Launch templates.** Each spawn writes a single-use template in `~/.config/herdr-core/templates` (or `$XDG_CONFIG_HOME/herdr-core/templates`) and removes it once `hc run` creates the terminal.

</details>

## Commands

Run `pstack-hc` (or `pstack-hc --help`) for a summary, and `pstack-hc <command> --help` for full flag syntax.

| Command | Caller | Purpose |
| --- | --- | --- |
| `pstack-hc link` | Operator | Link skills for detected CLIs, or remove package links with `--remove`. |
| `pstack-hc setup` | Operator | Write `~/.config/pstack-hc/config.toml` from detected CLIs and models when absent. |
| `pstack-hc doctor` | Operator | Validate `hc`, seats, conflicts, and skill collisions, then print the resolved role table. |
| `pstack-hc spawn <role> <brief.md>...` | Parent | Start children (`seats x brief files`). |
| `pstack-hc collect [child...]` | Parent | Print finished reports and pending children without blocking or sending. |
| `pstack-hc wait [child...]` | Parent | Blocking collection for callers without a watcher (such as nested children); waits up to 100 s for news (up to 110 s total on redelivery or retry). |
| `pstack-hc done [--status V]` | Child | Mark the current round complete (`DONE`, `PASS`, `ISSUES`, or `BLOCKED`) after writing `report.md`. |
| `pstack-hc where <fact>` | Any | Print a CLI-specific path or string. Anywhere: `pstack`, `transcripts /abs/path`. Inside `hc`: `store`, `skills`, `rules`, `invoke <skill>`, `transcripts [child]`. |
| `pstack-hc watch <main>` | Internal | Background watcher started by `spawn` or `collect`. Not run directly. |
| `pstack-hc --skill` | Any | Print the full operational manual referenced by spawning skills. |

Exit codes: `0` success (including bare `pstack-hc`), `1` refusal or `doctor` failure, `2` usage error, `70` internal failure or uncaught precondition error (such as running `collect` or `wait` outside `hc`, or running `spawn` or `collect` with an invalid `config.toml`).

<details>
<summary><b>Syncing upstream and verification status</b></summary>

**Sync upstream.** The pinned [cursor/plugins](https://github.com/cursor/plugins) revision (source of [pstack](https://github.com/cursor/plugins/tree/main/pstack) and companion skills in `port/companions.json`) lives in `flake.lock`. Ask an agent in this repo to sync upstream; it follows `.agents/skills/sync-upstream/SKILL.md`, diffs the old and new trees, runs the generator checks, ports any required changes, and updates `flake.lock` last. Run `pstack-hc doctor` after a sync in case role names changed.

**Verified today:**

- Unit tests, generator checks, CLI invariants, and doc checks (`bun test test/unit`, `nix flake check`, `nix build`).
- Hermetic integration suite (`bun test`) covering `spawn`, `collect`, `wait`, `watch`, `done`, retries, fallback, nudges, approval dialogs, and terminal lifecycles against fake CLIs in a private `hc` core.
- State-model protocol checks (`bun run test:tear`; known-bug interleavings are currently masked, listed via `--masks`).
- Home Manager install (`nix/home-manager.nix`) applied to a real user home with all four managed skill folders.
- Live sessions on Claude Code (`bash verify/live.sh claude`), `agy` (`auto` and `full` approvals), `opencode`, and measured `omp` launch flags (`omp 18.18.8` and `18.19.0`).

**Not yet verified end-to-end with live providers:**

- Real Codex main or child sessions (launch and sandbox flags were measured with `codex sandbox`; Codex handling of upstream explicit-only skills is untested).
- Live failure recovery (account fallback, transient retries, and stalled-child nudges) against real providers outside the hermetic suite.

</details>

<p align="center">⭐ If this looks useful, <b>a star helps others find it.</b></p>

## Learn more

[Maintainers](AGENTS.md) · [License](LICENSE) · [Upstream notices](NOTICE) · [Upstream pstack](https://github.com/cursor/plugins/tree/main/pstack) · [herdr-core](https://github.com/herdrdev/herdr-core) · [Herdr app](https://github.com/herdrdev/herdr-app)

MIT licensed. Built on upstream [pstack](https://github.com/cursor/plugins/tree/main/pstack) (and companion skills such as `deslop` from [cursor-team-kit](https://github.com/cursor/plugins/tree/main/cursor-team-kit)) by Lauren Tan (`poteto`) in [cursor/plugins](https://github.com/cursor/plugins); see [NOTICE](NOTICE).
