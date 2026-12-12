# pstack-hc maintainer rules

## Where things go

- Upstream text changes only through a generator rule in `generate.mjs`. Never hand-edit the generated tree. It is a build output.
- A CLI flag or CLI path goes in its profile, `src/cli/<cli>.ts`, and nowhere else. A new CLI is one new profile file plus its key in `PROFILES`. `test/unit/invariants.test.ts` fails when a flag, a CLI home path or a `CODEX_*` name leaks elsewhere.
- A launch flag is measured before it is encoded. Run the real CLI, or its sandbox tool for codex, and record the measured behavior in the profile's comments. When a combination cannot be measured or does not work, the profile's `refuse` names it and `plan` refuses it with one line. During the build, help text alone produced a readonly codex launch line that, once measured, could not have written the child's report.
- A translated Cursor term goes in `port/terms.mjs` (`PORT_TERMS`, `ROWS`). A spawn field goes in `FIELDS` there and as a flag in the `COMMANDS` table of `src/main.ts`.
- A patch to upstream text goes in `port/patches.mjs` as an exact find and replace. Gate G7 fails when the text moves, which is the point.
- A step that asks in prose for a worktree per child gets a patch that names `--environment cloud` there, keeping upstream's fallback. G5 fails until it does.
- A `pstack-hc` flag or command goes in `COMMANDS` in `src/main.ts` and in `port/manual.md`. Gate G11 fails when the two disagree, or when `port/contract.md` names a command or flag `COMMANDS` lacks.
- Port-owned prose lives only in `port/`.
- Local operational guardrails (from `/reflect` or post-mortems) follow a 3-tier order: fix in `src/` with a test first; else add general child or spawning rules to `port/contract.md` or the spawn block in `port/manual.md` (with a `{ sha256, guards }` watch in `port/acks.json` when overlapping an upstream file); use `port/patches.mjs` plus a `{ sha256, guards }` entry in `port/acks.json` only when a rule must sit at a specific upstream playbook step. On `sync-upstream`, reconcile each triggered `guards` entry as keep, adapt, or retire.
- Only `src/hc.ts` executes `hc`. Only `src/child.ts` runs git and names a file in a state dir. Only `src/main.ts` prints or sets an exit code.
- The generator reads the spawn-block span out of `port/manual.md`. It is the only copy of that text.
- The procedure for moving the upstream pin is the `sync-upstream` skill in `.agents/skills/`.

## File map

| Path | Holds |
| --- | --- |
| `flake.nix`, `flake.lock` | the package, `checks.unit`, the home-manager module output, and the upstream pin |
| `nix/home-manager.nix` | `programs.pstack-hc`: one link per skill in each CLI's skill folder |
| `generate.mjs` | the generator and gates G2 to G10; exports `manualGate` (G11) for the unit test |
| `port/acks.json` | the hashed upstream sections (G3) |
| `port/companions.json` | the skills bundled from sibling upstream plugins, such as `cursor-team-kit/skills/deslop` |
| `port/terms.mjs` | `SPAWN_KEYS`, `PORT_TERMS`, `ROWS`, `FIELDS`, `ROLE_KIND`, `PORT_ROLES` |
| `port/patches.mjs` | `PATCHES`, `SETUP_SECTION` |
| `port/manual.md` | the manual `pstack-hc --skill` prints, with the spawn block |
| `port/approvals.md` | the one copy of the standing approval policy, quoted by the spawn block and by `port/contract.md` |
| `port/manual.mjs` | `fill()`, the placeholder filler both renders of the manual use |
| `port/contract.md` | the child's contract, filled per launch |
| `port/agents/`, `port/confine.ts` | the dedicated roles' system prompts and the measured pi file-tool confinement |
| `src/main.ts` | argv parsing, `COMMANDS`, printing, exit codes |
| `src/config.ts` | `config.toml` parsing, `locate()` |
| `src/test-task.ts` | the pure version 1 test-task parser and curated path types |
| `src/roles.ts` | seat grammar, role kinds, `resolve()` |
| `src/cli/` | one `CliProfile` per CLI; `index.ts` has `LaunchOptions` and `PROFILES` |
| `src/hc.ts` | every `hc` call |
| `src/child.ts` | `plan`, `spawn`, `done`, the brief, worktrees, the readonly snapshot, the state-dir layout |
| `src/observe.ts` | pure `observe`, `classify`, `nextAction` |
| `src/wait.ts` | the wait loop and the lifecycle |
| `src/where.ts`, `src/doctor.ts` | per-CLI facts; `setup` and `doctor` |
| `test/unit/` | T0, no hc and no network |
| `test/hermetic/` | T1, `harness.ts` and `fake-cli.sh` under a private hc core |
| `verify/live.sh`, `verify/fixtures/` | T2, real claude children |

## Markers and placeholders

`port/manual.md` holds the spawn block between the lines `<!-- spawn-block:start -->` and `<!-- spawn-block:end -->`. Inside it the generator replaces these.

| Placeholder | Value |
| --- | --- |
| `{{roles}}` | the skill's role names, each in backticks, comma separated |
| `{{fields}}` | the skill's spawn fields as flags, each in backticks, comma separated |
| `{{ping}}` | `PING` from `port/terms.mjs`, the watcher's message; G8 fails when the block does not quote it |
| `{{approvals}}` | `port/approvals.md`, the standing approval policy; G8 fails when the block does not quote it |

`port/contract.md` is filled by `composeBrief` in `src/child.ts` for every launch. An ordinary child gets the parent's brief after `## Task`. A blind writer gets the destination folder and its spec path there, and its rules are its system prompt.

| Placeholder | Value |
| --- | --- |
| `{{child}}` | the child's name |
| `{{role}}` | the role it was spawned for |
| `{{seat}}` | the resolved seat, as `<cli>:<model> [effort]` or `<cli> (inherit-parent)` |
| `{{parent}}` | the parent's hc address |
| `{{depth}}` | the child's depth, 1 for a child of the main agent |
| `{{max_depth}}` | the nesting cap, 3 |
| `{{pstack}}` | the absolute path of the generated pstack tree |
| `{{bin}}` | the absolute path of the parent's `pstack-hc` executable, because a child may not have it on PATH |
| `{{persona}}` | the absolute path of the child's system-prompt file: a persona's agent file, or a dedicated role's own prompt |
| `{{cwd}}` | the child's working directory |
| `{{branch}}` | the worktree branch, `pstack/<child>` |
| `{{repo}}` | the repository the worktree came from |
| `{{report}}` | the absolute path of the child's `report.md` |

A contract line that starts with a tag is kept only when the tag holds, and the tag is then removed.

| Tag | Holds when |
| --- | --- |
| `[persona-unloaded]` | the child has a system-prompt file and its CLI cannot put a file in the system prompt (codex) |
| `[poteto-agent]` | the persona is `poteto-agent` |
| `[isolated]` | the child has its own worktree |
| `[shared]` | it has no worktree and is not blind |
| `[readonly]` | the child is readonly |
| `[may-spawn]` | the child may spawn |
| `[no-spawn]` | it may not |
| `[blind]` | the child is a confined test writer |
| `[not-blind]` | the child is not a confined test writer |

## Tests

- A test that needs hc uses the hermetic harness (`useCore()` in `test/hermetic/harness.ts`), which starts its own core with its own `HC_SESSION` and XDG dirs and stops it afterwards. Never point a test at the operator's hc core, and never stop, restart or update that core.
- The harness keeps `pstack-hc` off PATH, so a fake child reaches it only through `$PSTACK_HC_BIN`, the way a real child does.
- Nothing installs imperatively. `bun install` fetches the two dev dependencies only.

## Commands

```sh
bun install                 # dev dependencies only: typescript, @types/bun
bun test                    # T0 and T1, about three minutes. bunfig.toml roots it at ./test
bun test test/unit          # T0 alone, a few seconds
bun x tsc --noEmit          # strict typecheck
nix build -L                # the package; runs gates G2 to G10 and prints the census line
nix flake check             # checks.unit: the unit tier in the Nix sandbox, including G11
bash verify/live.sh claude  # T2: needs `nix build` first and an hc terminal; starts three real claude:haiku low children
bun src/main.ts --help
```

`verify/live.sh` costs tokens from the operator's Claude subscription, about three short haiku sessions per run. It writes its scratch config and state under `.pstack/live/script/`, and the children run in the caller's own hc core. It accepts only `claude` today.
