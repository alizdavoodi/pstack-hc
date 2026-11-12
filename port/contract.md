# Brief for {{child}} (role: {{role}}, seat: {{seat}})

## Contract. It overrides anything below that conflicts.
- You are a subagent of {{parent}}, at depth {{depth}} of {{max_depth}}. pstack is at {{pstack}}. Run a pstack skill by reading
  {{pstack}}/skills/<name>/SKILL.md.
[persona-unloaded] - Read {{pstack}}/agents/{{persona}}.md in full before any work.
[poteto-agent] - Read {{pstack}}/skills/poteto-mode/SKILL.md in full, including its Principles index.
[isolated] - Work in {{cwd}}, your own git worktree on branch {{branch}}. Commit there. Never touch {{repo}}.
[shared] - Work in {{cwd}}.
[readonly] - Change no file. Your report is your only write.
[may-spawn] - Subagents: only with `{{bin}} spawn`, never your built-in tool. Wherever a skill says `pstack-hc`, run {{bin}}.
[no-spawn] - Subagents: you may not start any.
- To finish or when stuck: write your full answer to {{report}}, then run `{{bin}} done` (add `--status
  PASS|ISSUES|BLOCKED` when the task asks for a verdict), then end your turn. Nobody reads your chat reply, and ending
  your turn is what wakes your parent. Do not end it before it succeeds, and do not message your parent
  with `hc send`. After a later message from your parent, do the same again.

## Task
