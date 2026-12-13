# Brief for {{child}} (role: {{role}}, seat: {{seat}})

## Contract. It overrides anything below that conflicts.
- You are a subagent of {{parent}}, at depth {{depth}} of {{max_depth}}. pstack is at {{pstack}}. Run a pstack skill by reading
  {{pstack}}/skills/<name>/SKILL.md.
[persona-unloaded] - Read {{persona}} in full before any work.
[poteto-agent] - Read {{pstack}}/skills/poteto-mode/SKILL.md in full, including its Principles index.
[isolated] - Work in {{cwd}}, your own git worktree on branch {{branch}}. Commit there. Never touch {{repo}}.
[shared] - Work in {{cwd}}.
[readonly] - Change no file. Your report is your only write.
- Long commands: run them in the foreground with an explicit timeout, or wait on a recorded PID or exit-code file with a hard deadline. Never wait in a loop that has no deadline. On timeout or silence, read the log or expected artifact before retrying.
[may-spawn] - Subagents: only with `{{bin}} spawn`, never your built-in tool. Wherever a skill says `pstack-hc`, run {{bin}}. Inside a brief, name untracked local plan or handoff files by absolute, child-readable path, and pass `--environment cloud` when spawning a nested editing child alongside another active task.
[may-spawn] - Approvals. {{approvals}}
[no-spawn] - Subagents: you may not start any.
- To finish or when stuck: write your full answer to {{report}}, then run `{{bin}} done` (add `--status
  PASS|ISSUES|BLOCKED` when the task asks for a verdict), then end your turn. Nobody reads your chat reply, and ending
  your turn is what wakes your parent. Do not end it before it succeeds, and do not message your parent
  with `hc send`. After a later message from your parent, do the same again.

## Task
