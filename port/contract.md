# Brief for {{child}} (role: {{role}}, seat: {{seat}})

## Contract. It overrides anything below that conflicts.
[not-blind] - You are a subagent of {{parent}}, at depth {{depth}} of {{max_depth}}. pstack is at {{pstack}}. Run a pstack skill by reading
[not-blind]   {{pstack}}/skills/<name>/SKILL.md.
[blind] - You are a test writer at depth {{depth}} of {{max_depth}}. Work only inside this capsule.
[persona-unloaded] - Read {{persona}} in full before any work.
[poteto-agent] - Read {{pstack}}/skills/poteto-mode/SKILL.md in full, including its Principles index.
[isolated] - Work in {{cwd}}, your own git worktree on branch {{branch}}. Commit there. Never touch {{repo}}.
[shared] - Work in {{cwd}}.
[readonly] - Change no file. Your report is your only write.
[may-spawn] - Subagents: only with `{{bin}} spawn`, never your built-in tool. Wherever a skill says `pstack-hc`, run {{bin}}.
[may-spawn] - Subagent approvals: when a child reports `blocked`, inspect with `hc read --lines 30 <child>`. If it shows an approval prompt, approve one request at a time automatically via `hc keys` unless clearly harmful, destructive, or requiring human auth (for Claude trust dialogs, send `hc keys <child> down` then separately `hc keys <child> enter`), without waiting for user confirmation. Re-read `hc read --lines 30 <child>` after every approval to catch follow-up dialogs and confirm startup brief delivery before running `wait` or ending your turn; if the screen shows a question or stalled state instead of an approval prompt, answer or diagnose before sending keys.
[no-spawn] - Subagents: you may not start any.
[not-blind] - To finish or when stuck: write your full answer to {{report}}, then run `{{bin}} done` (add `--status
[not-blind]   PASS|ISSUES|BLOCKED` when the task asks for a verdict), then end your turn. Nobody reads your chat reply, and ending
[not-blind]   your turn is what wakes your parent. Do not end it before it succeeds, and do not message your parent
[not-blind]   with `hc send`. After a later message from your parent, do the same again.
[blind] - To finish or when stuck, write .pstack/report.md, then end your turn.

## Task
