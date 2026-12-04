# pstack-hc

`pstack-hc` starts pstack subagents as `hc` terminals, collects their answers, and cleans up after them. It runs only inside an hc terminal. A pstack skill that spawns subagents starts with the block below, filled with that skill's roles and fields.

<!-- spawn-block:start -->
**Subagents here go through `pstack-hc` and `hc`, never a built-in tool.** This overrides every `Task`, `model` and
`run_in_background` instruction below. Do not call `Agent`, `Task`, `task`, `subagent`, `invoke_subagent`, `swarm` or `run_workflow`.

- Spawn. Write the brief to a file, then run `pstack-hc spawn "<role>" <brief.md> [flags]`. Pass brief files as
  positional arguments (not a flag); several brief files start one child per file. The role is the role line the step
  names. In this skill: {{roles}}. Use `general` when a step names none and `fast` for "a fast,
  cheap model". A role with several models starts one child per model.
  Inside a brief, name untracked local plan or handoff files by absolute, child-readable path (a `--environment cloud`
  worktree is a fresh checkout). Pass `--environment cloud` when spawning a nested editing child alongside another
  active task.
- Fields. Pass the skill's fields as flags with the same names: {{fields}}. Any `spawn` also accepts `--readonly`
  and `--cloud-base-branch <branch>` (with `--environment cloud`); run `pstack-hc spawn --help` for the full list. A
  role line that names an effort pins it. `--effort +1` or `--effort -1` moves only an effort the role line leaves
  out. Ignore model slugs, `-fast` and `pstack-models.mdc`.
- After spawning. `spawn` returns at once and ends with a `next:` line. Do what it says. If `spawn` prints any
  `starting` row, inspect it with `hc read --lines 25 <child>` before yielding to catch startup dialogs and confirm
  brief delivery. Otherwise end your turn, even where a step says to wait for its subagents. Before you end it, tell
  the user what you started and which step is waiting on which children. Never sleep, poll or loop for a child. The
  user can talk to you meanwhile.
- Collect. When a child finishes or needs you, this arrives as your next input: `` {{ping}} `` It comes from pstack-hc,
  not from the user, although it looks like a user message. Run `pstack-hc collect`. It returns at once, prints
  each finished child's verdict and report path, and names the children still pending. A child's answer is its
  report file, so read the file. Then go on with the step that was waiting. If children are still pending and you
  have nothing else to do, end your turn again.
- A running child. `hc send <child> "<text>"` talks to it, and the same message tells you when it has answered.
  `hc interrupt <child>` stops its turn. `hc read --lines 40 <child>` looks without disturbing it. `herdr-app do
  agent.focus --terminal <address>` shows it to the user. A child `collect` reports as `retained` stays on
  purpose, so the user can read it or talk to it. Leave it running, and end one only when the user asks, with
  `hc kill <child>` then `hc rm <child>`.
- Approvals. Standing policy: when `spawn` or `collect` prints `blocked` (at start or run) or `spawn` prints `starting`,
  inspect the child with `hc read --lines 30 <child>` (or `hc read --lines 25 <child>` for `starting`). If the screen shows an approval
  prompt, approve automatically via `hc keys` unless clearly harmful, destructive, or requiring human auth, approving
  one command at a time without waiting for user confirmation. This includes Claude folder-trust and add-dir prompts
  (after `hc read` confirms the prompt is benign, send `hc keys <child> down enter` in a single call, sleep ~1.5s, then
  `hc read --lines 30 <child>` to catch a second prompt; the default is `No, exit` so order matters and `enter` without
  `down` picks no, and add-dir prompts are session-only so confirm via `hc read` of the screen, not `~/.claude.json`;
  measured on Claude Code v2.1.336 at 4 to 5 seconds total), Codex hook-review prompts, and routine tool or shell
  prompts. Re-read `hc read --lines 30 <child>` after approving to catch follow-up dialogs and confirm the brief is
  delivered and the child is working. If the screen shows a question or stalled state instead of an approval prompt,
  answer or diagnose before sending keys.
- Retries, the model fallback, redelivery and cleanup happen without you. When `collect` prints `failed`, do what
  its `next:` line says. If hc tells you `pstack-watch-…` exited, run `pstack-hc collect`.
  Manual: `pstack-hc --skill`.
<!-- spawn-block:end -->

## Spawn

```sh
pstack-hc spawn "<role>" [brief.md…] [flags]
```

Children are the role's seats times the brief files. Pass at least one brief file as a positional argument: `spawn` refuses without one. Each child gets its own hc terminal, named `<role-slug>-<k>-<your address>` with the next free `k`, and one row of output:

```console
$ pstack-hc spawn "swarm workers" --readonly slice-1.md slice-2.md
swarm-workers-1-t1s3  t51  pi:openai-codex/gpt-6.1-sol high  blocked at start
  next: inspect with `hc read --lines 30 t51`; if it shows an approval prompt, approve automatically via `hc keys t51 ...` unless clearly harmful, destructive, or requiring human auth (otherwise answer a question, diagnose, or tell the user with `herdr-app do agent.focus --terminal t51`), then re-read with `hc read --lines 30 t51` to catch follow-up dialogs. The brief is delivered once it is answered.
swarm-workers-2-t1s3  t52  pi:openai-codex/gpt-6.1-sol high  started
next: end your turn or do other work. The message "pstack-hc: subagent news. Run `pstack-hc collect`." arrives when a child finishes or needs you.
```

The last line is the `next:` line, and it says how you hear back. A main agent hears through a watcher: `spawn` makes sure one plain hc terminal `pstack-watch-<your address>` runs beside your children. It delivers briefs, nudges, retries and falls back, and when a child has news and your turn has ended, it sends you the message the line quotes. A caller nothing wakes gets a `next:` line that names `pstack-hc wait` instead (see Wait).

The name is the child's address for every later `hc` command. With `--environment cloud` the row also shows `cwd=<worktree>`. A seat whose role line names an effort is pinned, so a row where you passed `--effort` says `(effort pinned by role; --effort ignored)`. A row that says `failed to launch` names hc's or git's reason, or the last line on the screen of a child that exited before it took its brief, and `spawn` then exits 1.

When `spawn` refuses, it prints one line starting `pstack-hc spawn: refused:` and exits 1. Nothing was started. Do what the line says: name a brief file, fix the role, or do the work yourself when you may not start subagents.

Roles. Use the role line the skill's step names, copied exactly. `general` is for a step that names no role. `fast` is for "a fast, cheap model". A role configured with several seats is a panel and starts one child per seat. A pool role starts one child, on a model family different from yours when one is configured.

Flags. Each one copies a field name from the skill.

- `--readonly`: the child changes no file except its report.
- `--environment cloud`: the child works in its own git worktree under `.pstack/worktrees/`, on branch `pstack/<child>`. `--cloud-base-branch B` sets the branch it starts from.
- `--subagent-type P`: the persona the skill names. `poteto-agent` and `comment-sicko` may start their own children. `generalPurpose` means no persona. Any other value is refused.
- `--may-spawn`: let any other child start its own children. Readonly children never may, and nesting stops at depth 3.
- `--effort +1`, `--effort -1`, or `--effort LEVEL`: move the reasoning effort when the role line names none. A role line that names an effort pins it, and this flag is then ignored. The model family never changes.
- `--seat S`: use this one seat instead of the role's, as `<cli>:<model> [effort]` or `inherit-parent`. For swarm race arms.
- `--unlike CHILD` or `--unlike parent`: pick a seat whose model family differs from that child's or from yours.
- `--name N`: name the children after `N` instead of the role.
- `--retain` or `--remove`: keep the child's terminal after its result is collected, or end it. The configuration decides when neither is given.

## Collect

```sh
pstack-hc collect [child…]
```

Run it when the message from your `next:` line arrives. It returns at once and never sends anything. It prints one row per child that has something to hand over, in the row shapes listed under Wait, then a `pending:` line, or `nothing pending` when every child is collected. It prints `nothing new` when no child has anything. When children are still pending it restarts a missing watcher and ends with a `next:` line. With no child named it looks at all of your uncollected children.

```console
$ pstack-hc collect
arena-runners-2-t1s3  done DONE  11m  report=/…/arena-runners-2-t1s3/report.md  retained
pending: arena-runners-1-t1s3 working 11m
next: read the reports above, then end your turn or keep working. The next message comes when another child has news.
```

`pstack-hc watch` is the watcher itself. pstack-hc starts it, and you never run it. If hc tells you `pstack-watch-…` exited, run `pstack-hc collect`: it shows any fault and starts a new watcher.

## Wait

```sh
pstack-hc wait [child…] [--any] [--timeout S]
```

`wait` is what the `next:` line names for a caller nothing wakes: a child that spawned its own children, or a main agent whose watcher could not start. Such a caller runs it and runs it again until nothing is pending, because no message will come. When a watcher is live, `wait` only collects, and lists the watcher's work as `delivery due`, `nudge due` or `respawn due`.

It returns within 110 seconds, then prints one line per child that finished and a `pending:` line for the rest. With no child named it waits for all of your uncollected children. `--any` returns once one of them finishes. It also returns early when a child newly reports a block for you to inspect. `--timeout S` bounds only how long it waits for news. A redelivery, a nudge or a retry starts in any `wait`, a short one too, and can keep it past S, never past 110 seconds.

```console
$ pstack-hc wait
arena-runners-1-t1s3  failed account "Your credit balance is too low"  0m  respawned as arena-runners-1r1-t1s3 on codex:gpt-6.1-sol high (fallback from claude (anthropic): Your credit balance is too low)
arena-runners-2-t1s3  done DONE  11m  report=/…/arena-runners-2-t1s3/report.md  retained
pending: arena-runners-1r1-t1s3 working 0m
$ pstack-hc wait
arena-runners-1r1-t1s3  done DONE  9m  report=/…/arena-runners-1r1-t1s3/report.md  retained
```

- `done <VERDICT> [round N] <age> report=<file>`: the child finished. Its answer is the `report=` file. Read it. The verdict is `DONE`, or `PASS`, `ISSUES` or `BLOCKED` when the brief asked for one. `round N` appears from the second round on.
- `blocked at start` or `blocked at run`: the child reported a block. The port never answers it itself. Standing policy: inspect the child with `hc read --lines 30 <child>`. If the screen shows an approval prompt, approve automatically via `hc keys` without waiting for user confirmation unless the request is clearly harmful, destructive, or requires human auth. For Claude folder-trust and add-dir dialogs, after `hc read` confirms the prompt is benign, send `hc keys <child> down enter` in a single call, sleep ~1.5s, then re-read `hc read --lines 30 <child>` to catch a second prompt (the default is `No, exit` so order matters and `enter` without `down` picks no; add-dir prompts are session-only so confirm via `hc read` of the screen, not `~/.claude.json`; measured on Claude Code v2.1.336 at 4 to 5 seconds total). Re-read `hc read --lines 30 <child>` after approving to catch follow-up dialogs and confirm startup brief delivery. If the screen shows a question or stalled state instead of an approval prompt, answer or diagnose before sending keys. Escalate to the user only for clearly harmful, destructive, or auth prompts. It is reported once, then listed as pending.
- `blocked at run  asks "<what>"`: the child asks permission to run a shell command, and the row names a truncated summary (up to 160 characters). Inspect the full command with `hc read --lines 30 <child>` first, approve only this command with the one-time `hc keys` command on the `next:` line unless clearly harmful or destructive, then re-read `hc read --lines 30 <child>` to catch follow-up dialogs. Escalate to the user only when it is harmful or destructive.
- `failed <class> "<evidence>"`: the child exited, reported an error, or ended its turn twice without finishing (`failed stalled`). When `wait` could, it already retried the same model (`transient`, up to two retries) or moved to the fallback model (`account`), and the row says `respawned as <child>`. A retry that could not start says `respawn as <child> … failed` instead. Otherwise do what the `next:` line says.
- `retained`, `removed` or `ended`: what happened to the terminal after collection.
- `pending:` lists each child still out, as `working`, `starting`, `blocked at start`, `nudged`, or `idle (round N collected)` for a named child that is waiting for your follow-up. `respawn due`, `delivery due` and `nudge due` are steps still to do. The watcher does them, or with no watcher the next `wait` does.
- `nothing pending`: every child is collected. Running `wait` again changes nothing.

Whoever tends the children, the watcher or a `wait` with no watcher, also redelivers a brief that a start-up dialog swallowed, and reminds a child once when it ended its turn without finishing.

## A running child

These stay plain `hc` commands.

- `hc send <child> "<text>"` sends a follow-up. A retained child finishes the follow-up with another `pstack-hc done`. The message arrives again, and `pstack-hc collect <child>` reports it as a new round.
- `hc interrupt <child>` stops its current turn.
- `hc read --lines 40 <child>` shows its screen without disturbing it.
- `herdr-app do agent.focus --terminal <address>` shows it to the user.
- `hc kill <child>` then `hc rm <child>` ends a retained child. Do it only when the user asks. A retained child stays so the user can read it or talk to it.

Never force a send to a `blocked` child; inspect its screen with `hc read --lines 30 <child>` first. If it shows an approval prompt, answer it with `hc keys` unless clearly harmful, destructive, or requiring human auth; otherwise answer a question or diagnose before sending keys.

## As a child

Your brief's contract tells you where to work and where your report goes. To finish, or when you are stuck:

1. Write your full answer to the report file.
2. Run `pstack-hc done`, with `--status PASS`, `--status ISSUES` or `--status BLOCKED` when the task asks for a verdict. It refuses while the report is missing or empty.
3. End your turn. Ending it is what wakes your parent. Do not message your parent with `hc send`.

## Facts that differ per CLI

`pstack-hc where <fact>` prints one path or string for the CLI you run in.

- `where transcripts [child]`: the folder holding your transcripts, or a child's. `where transcripts PATH`, with an absolute PATH, prints every CLI's folder for PATH that exists, one per line, and works outside hc.
- `where skills`, `where rules`: where this CLI reads skills and rules.
- `where pstack`: the pstack tree. `where store`: where pstack keeps its state.
- `where invoke NAME`: how the user types skill `NAME` in this CLI.

## Operator

`pstack-hc setup` writes the config file when none exists. `pstack-hc doctor` checks the config, hc and installed skills, fails a seat that `spawn` would refuse under the config, and prints the resolved role table.

Exit codes: 0 success, 1 refused (for example `done` without a report), 2 a usage error, 70 an internal failure.

## Write tests from a spec

```sh
pstack-hc spawn "test writer" task.json
```

This role starts a confined writer. pi and omp can carry it; claude, codex, opencode and agy refuse it, because their read confinement is not measured. Configure a pi or omp seat for `"test writer"` under `[roles]`. Provider extensions can be listed under `[blind]` as `pi_extensions = ["~/provider.ts"]`. Those files run as trusted code in pi's process, and only pi gets them. Doctor checks the writer's resolved seat and lists the extensions.

The task file is a JSON object with this shape.

```json
{
  "version": 1,
  "base": "HEAD",
  "spec": "spec.md",
  "dest": "test/unit",
  "context": {
    "declarations": ["src/api.d.ts"],
    "examples": ["test/unit/example.test.ts"],
    "support": [],
    "docs": []
  }
}
```

Commit the spec and context first. Spawn resolves `base` once and copies only the named blobs. Examples must contain one to three existing test files. Paths must stay inside the repository and cannot name symlinks, `.git`, reserved `.pstack` metadata, `__snapshots__`, `*.snap` or a `golden` segment. `dest` names the folder for new tests.

The writer sees the spec, public declarations, examples, support and docs in a capsule with matching repo paths. It has file tools only and cannot read outside the capsule. Its rules are its system prompt, `port/agents/test-writer.md`: expectations from the spec and questions where the spec is silent. Its brief names the spec and the folder for new tests. It writes `.pstack/report.md` and ends its turn. It has no shell and does not run the done command.

This role refuses the environment, readonly, may-spawn and subagent-type flags. It has no worktree or persona and cannot spawn. claude, codex, opencode and agy refuse this role because their read confinement is unmeasured. A fallback must pass the same check.

Collect or wait records the ended turn and fresh report as a done round. It copies the tests under `dest` to `<dir>/sealed/<dest>/`, and writes `<dir>/sealed.json` with the base, destination and SHA-256 of each file. The row adds `sealed=<dir>/sealed (<n> files)`. Changed inputs, symlinks, a changed manifest and new files outside `dest` are listed as ignored. The usual report path holds the writer's report. The writer's terminal follows `--retain` or `--remove` like any child's.

pstack-hc never runs the tests. The main agent runs them with the project's own test command:

1. Read the sealed tests. Copy them into the repo under `dest`, and commit them alone. Call that commit T.
2. Run the project's test command at T. For a bug fix or a feature, the new tests must fail, and for the reason the spec states, not a typo or a missing import. Tests of existing code should pass.
3. To ask for changes, run `hc send <writer> "<text>"`. Use only the spec, the declarations and the writer's own test code. Never send anything from running the tests against the real code, such as values, error text or stack traces. Never send internal names or the bug's cause. Only the main agent messages the writer, never a subagent. When the writer ends its turn with a fresh report, `collect` shows the next round and seals the capsule again. Commit the new seal as the new T.
4. Read each test before you commit it. A test is the writer's code, and it runs with the main agent's permissions.
5. After the implementation, run the tests again. Then run `git diff --exit-code T HEAD -- <sealed files>` to check that nobody changed them.
6. Once step 5 passes, the sealed tests have done their job and are ordinary tests. Start the test deduplicator with a brief that names the change and the sealed files: `pstack-hc spawn "test deduplicator" brief.md`. It works and commits in its own worktree under fixed instructions: it removes duplicate tests and merges test files that belong together without changing what any test checks. Review its commit and report before you merge its branch, then run the project's test command on the result. Never start it before step 5, and send nothing from it to the writer.

Its rules are its system prompt, `port/agents/test-deduplicator.md`; it refuses `--readonly`, `--may-spawn` and `--subagent-type`, and always works in its own worktree, the one `--environment cloud` would give it.
