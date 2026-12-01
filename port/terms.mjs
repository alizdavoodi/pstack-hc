// What the port says in place of each Cursor name. Upstream's TERMS are derived from its generator at build time; this file holds only the port's side.
// Row text is CLI-neutral: where a fact differs per CLI it names `pstack-hc where <fact>`. `{{pstack}}` becomes the absolute tree path.

/** TERMS keys the injected spawn block answers, so they need no row. */
export const SPAWN_KEYS = [
  "`Task`",
  "generalPurpose",
  "poteto-agent",
  "comment-sicko",
  "`readonly: true`",
  '`environment: "cloud"`',
  "cloud_base_branch",
  "`run_in_background: true`",
  "`resume`",
  "`file_attachments`",
  "claude-",
  "grok-",
  "gpt-",
  "inherit-parent",
  "pstack-models.mdc",
];

/** Cursor names upstream's TERMS never lists, but which no other CLI can run as written. */
export const PORT_TERMS = [
  { key: "`/loop`", re: /\/loop\b/ },
  { key: "`create-skill`", re: /create-skill/ },
  { key: "`cursor-team-kit`", re: /cursor-team-kit/ },
  { key: "`mcps/`", re: /mcps\// },
  { key: "A Cursor restart", re: /Cursor restart/ },
  { key: "Cursor's own features", re: /Cursor's (built-in|own|Plan Mode|docs)/ },
  { key: "`.cursor/worktrees/`", re: /\.cursor\/worktrees/ },
  { key: "Cursor's app data", re: /Application Support\/Cursor/ },
];

/** One line per non-spawn key, injected after the H1 of every skill that uses the key. */
export const ROWS = {
  "`AskQuestion`": "`AskQuestion`: use your question tool if you have one, otherwise ask in plain text.",
  todolist: "A todolist: use your todo tool if you have one, otherwise keep the list in your reply and update it at each phase.",
  ".cursor/skills/": "`.cursor/skills/` or `~/.cursor/skills/`: the folder `pstack-hc where skills` prints.",
  "~/.cursor/plugins/": "`~/.cursor/plugins/` or `.cursor-plugin/plugin.json`: pstack is installed at `{{pstack}}`, and nothing needs to be searched for.",
  ".cursor/rules/": "`.cursor/rules/` or an always-applied rule: the folder `pstack-hc where rules` prints.",
  "agent-transcripts": "Transcripts in `~/.cursor/projects/<slug>/agent-transcripts/`: the folder `pstack-hc where transcripts` prints, or `pstack-hc where transcripts <child>` for a child's.",
  "Cursor-only features":
    "Bugbot, Cursor Automations, Cursor cloud agents and a built-in PR tool: a step that needs one of them gets one line in your reply, `Skipped outside Cursor: <step>. <reason>.`, and you go on. Bugbot comments on a PR are ordinary review threads, and a built-in PR tool means the forge command the step gives, such as `gh pr create`, with no skip line.",
  "Run another pstack skill":
    'Another pstack skill (`/name` or "the **name** skill"): read `{{pstack}}/skills/<name>/SKILL.md` and follow it. When you tell the user to type one, write what `pstack-hc where invoke <name>` prints.',
  "`/loop`": "`/loop`: run `hc run --bg --name beat-<n> sleep <seconds>`. hc tells you when `beat-<n>` exits, which starts your next turn. Then run `hc rm beat-<n>`.",
  "`create-skill`": "`create-skill`: follow the authoring rules the step gives, and your CLI's own skill-authoring guide if it has one.",
  "`cursor-team-kit`": "`deslop` is bundled at `{{pstack}}/skills/deslop/SKILL.md`; read and follow it directly (do not skip it). Other skills from `cursor-team-kit` (`control-cli`, `control-ui`): run one when your CLI lists it, otherwise write `Skipped outside Cursor: <step>. cursor-team-kit is not installed.` and go on.",
  "`mcps/`": "`mcps/`: the MCP servers your CLI lists.",
  "A Cursor restart": "A Cursor restart: a restart of your CLI.",
  "Cursor's own features":
    "Cursor's own skills, Plan Mode and Custom Modes: read a sentence about one as about your CLI's equivalent when it has one. Otherwise the sentence does not apply.",
  "`.cursor/worktrees/`": "`.cursor/worktrees/`: worktrees an editor made. pstack-hc children work in `<repo>/.pstack/worktrees/`, so look there too.",
  "Cursor's app data": "`~/Library/Application Support/Cursor`: an editor's app data. Skip it when that folder does not exist.",
};

/**
 * Spawn fields: the name a skill writes in backticks (`readonly: true`, `model`) to the `pstack-hc spawn` flag that carries it.
 * null means the spawn block already tells the model to ignore the field.
 */
export const FIELDS = {
  subagent_type: "--subagent-type",
  readonly: "--readonly",
  environment: "--environment",
  cloud_base_branch: "--cloud-base-branch",
  model: null,
  run_in_background: null,
};

/** Kinds of step-5 roles whose default is a list. A role with one default is single. */
export const ROLE_KIND = {
  "arena runners": "panel",
  "interrogate reviewers": "panel",
  "arena cross-judge pool": "pool",
};

/** Roles the port adds. The model may name them; they never enter roles.json. */
export const PORT_ROLES = ["general", "fast", "fallback", "test writer", "test deduplicator"];

/** The one message the watcher types into a main agent with news. src reads it from the installed port/ at run time. */
export const PING = "pstack-hc: subagent news. Run `pstack-hc collect`.";
