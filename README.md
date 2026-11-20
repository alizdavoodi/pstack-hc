# pstack-hc

pstack-hc runs upstream [pstack](https://github.com/cursor/plugins) outside Cursor, with every subagent started as an `hc` terminal. The main agent can be Claude Code, Codex, pi, omp, opencode or agy. A Nix build turns a pinned upstream revision into one skill tree that tells the model to spawn through `pstack-hc spawn` and collect through `pstack-hc collect` when pstack-hc tells it a child has news, and a TOML file decides which CLI and model each pstack role runs on.

`DESIGN.md` explains how it works and why. `AGENTS.md` is for maintainers.

## Requirements

- Nix with flakes. Nothing is installed any other way.
- `hc` (herdr-core), with the main agent started inside an hc terminal. `pstack-hc` refuses to spawn anywhere else, because children are hc children of the agent that started them.
- At least one of `claude`, `codex`, `pi`, `omp`, `opencode`, `agy` on PATH.
- home-manager, to link the skills into each CLI's skill folder.

## Install

Add the flake to your home-manager flake and enable the module.

```nix
{
  inputs.pstack-hc.url = "path:/path/to/pstack-hc";   # or the repository's git URL

  # in your home-manager configuration:
  imports = [ inputs.pstack-hc.homeManagerModules.default ];
  programs.pstack-hc.enable = true;
}
```

This puts `pstack-hc` on PATH and links one folder per pstack skill into `~/.claude/skills`, `~/.agents/skills` (read by pi, omp and opencode), `~/.codex/skills` and `~/.gemini/config/skills` (read by agy). `programs.pstack-hc.folders.claude`, `.agents`, `.codex` and `.agy` turn each folder off. `programs.pstack-hc.excludeSkills` defaults to `[ ]`. Name a skill there when you already have your own by that name. pstack's copy then stays inside the tree, where pstack still reaches it by absolute path, and the slash command keeps running yours.

### Remove the other pstack installs first

A second pstack in front of a CLI would win over this one. `pstack-hc doctor` fails on each of these and never removes anything, so remove them by hand before `home-manager switch`.

```
FAIL  conflict: the upstream Claude plugin pstack@cursor-plugins is enabled in ~/.claude/settings.json
FAIL  conflict: a pstack-pi package is installed in ~/.pi/agent/settings.json
FAIL  conflict: ~/.claude/rules/pstack-models.md exists
FAIL  conflict: ~/.pi/agent/pstack-models.md exists
```

Disable the plugin in Claude Code, remove the `pstack-pi` (or `pstack-claude`) package from pi, and delete the two rule files. The rule files configured upstream's model choices, which `config.toml` now replaces. A plain folder named like a pstack skill in one of the three skill folders is expected to make home-manager refuse to link over it, so move such a folder away too. That refusal is home-manager's usual behavior and was not tried here.

`doctor` only warns about an excluded name, since that overlap is intended.

```
warn  skills ~/.claude/skills: 1 names are not pstack-hc's and shadow pstack's: tdd
```

## First run

```sh
pstack-hc setup     # writes ~/.config/pstack-hc/config.toml from the CLIs and models it finds; never overwrites
pstack-hc doctor    # repeat until it prints no FAIL
```

Then start the main agent in an hc terminal, for example `hc run claude` or a Herdr tab, and use pstack as upstream documents it: `/poteto-mode` in Claude Code and agy, `$poteto-mode` in Codex, `/skill:poteto-mode` in pi and omp, `@poteto-mode` in opencode. `pstack-hc --skill` prints the manual the model follows.

## Config

One file, `~/.config/pstack-hc/config.toml` (or under `$XDG_CONFIG_HOME`), serves every main CLI.

```toml
budget    = "large"    # effort for seats that name none: unlimited | large | medium | small
approvals = "auto"     # how children run without anyone clicking: auto | full
on_done   = "retain"   # a finished child's terminal: retain | remove

[on_done_by_role]
"swarm workers" = "remove"

[roles]
"judgment and prose" = "claude:opus xhigh"
"arena runners"      = ["claude:opus xhigh", "codex:gpt-6.1-sol xhigh"]
general  = "inherit-parent"
fast     = "claude:haiku low"
fallback = ["codex:gpt-6.1-sol high", "inherit-parent"]
```

A seat is `<cli>:<model> [effort]` or `inherit-parent`, which runs the child on the parent's own CLI and model. A list is a panel, one child per seat. `fallback` is tried in order when a child fails on its account or model. `setup` writes every role, and `DESIGN.md` "The whole config file" lists them all. `doctor` prints the resolved role table.

## Where state lives

- `~/.local/state/pstack-hc/runs/<main terminal>-<created ms>/<child>/` (or under `$XDG_STATE_HOME`) holds each child's brief, report, markers and saved screen. `pstack-hc where store` prints the current run's folder. Nothing in it is ever deleted by the port.
- A child spawned with `--environment cloud` works in `<repo>/.pstack/worktrees/<child>` on branch `pstack/<child>`. The port adds `.pstack/` to the repository's `info/exclude` and never deletes a worktree.
- Each spawn writes and then removes one template in `~/.config/herdr-core/templates`.

## Sync upstream

The upstream pin is `flake.lock`. Ask an agent in this repository to sync upstream. It follows the `sync-upstream` skill in `.agents/skills/sync-upstream/SKILL.md`, which builds the new revision, makes every port the build's gates name, and moves the lock last. Then edit `config.toml` for any role the report says changed.

## Status

Built on 2026-11-11. What has been checked:

- The unit tests, the gates, and `nix build` at the pinned upstream revision pass.
- The hermetic tests pass. They drive spawn, wait, collect, the watcher, done, retries, fallback, nudges, dialogs and the lifecycle against fake CLIs in a private hc core.
- Real Claude Code children were run once each, with Claude Code as the main agent: retain and remove, a second round, readonly, a worktree, a granted grandchild and `--effort`. `bash verify/live.sh claude` repeats the core of that.

- An opencode main agent ran poteto-mode's Feature playbook in ping mode, and one real opencode child ran a brief to `done PASS` (2026-11-14).

What has never run:

- Any real Codex, pi or omp child, or any of the three as the main agent. Their launch flags come from help text, and Codex's from its sandbox tool.
- The failure paths (account fallback, retries, stall and nudge) with a real CLI.
- Whether a main agent actually uses `pstack-hc spawn` instead of its built-in subagent tool.
- This home-manager module applied to a real home.
- Codex's handling of skills upstream marks explicit-only.

Use Claude Code as the main agent and for children until those are checked. `DESIGN.md` "What is left" lists the order.
