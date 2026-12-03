// Scripts and agent files are run or loaded, not read through a skill's injected rows, so each port change to one is an exact find and replace here.
// So is any upstream prose the port removes, so that a change to it fails the build instead of passing silently.
// A find text must occur exactly once, or the build fails (G7). `{{pstack}}` becomes the absolute tree path.

export const PATCHES = {
  // The audit marks a worktree in use when a recent chat touched it. A Cursor-only path would make every chat invisible and call in-use worktrees safe to delete.
  // So it reads every CLI's folders, the worktree's own as well as the main repo's, and when it cannot reach them no worktree is safe.
  "skills/poteto-mode/scripts/worktree-audit.sh": [
    {
      find: [
        "# Transcripts dir: ~/.cursor/projects/<slugified-repo-path>/agent-transcripts.",
        "slug=$(printf '%s' \"$main_wt\" | sed 's#^/##; s#/#-#g')",
        'transcripts="$HOME/.cursor/projects/$slug/agent-transcripts"',
      ].join("\n"),
      replace: [
        "# Transcript folders: `pstack-hc where transcripts <path>` prints every CLI's folder for a path, with no hc terminal.",
        "# A child reaches the executable through $PSTACK_HC_BIN. Without it or rg, chats are unknown and no worktree is called safe.",
        'hc_bin="${PSTACK_HC_BIN:-$(command -v pstack-hc)}"',
        'folders() { [ -n "$hc_bin" ] && "$hc_bin" where transcripts "$1" 2>/dev/null; }',
        'command -v rg >/dev/null 2>&1 && main_dirs=$(folders "$main_wt") && chats=known || chats=unknown',
      ].join("\n"),
    },
    {
      find: [
        '\tif [ -d "$transcripts" ]; then',
        '\t\tf=$(rg -l -e "${wt}/" -e "${wt}\\"" "$transcripts" 2>/dev/null \\',
      ].join("\n"),
      replace: [
        "\t# Any transcript in a folder keyed by the worktree's own path counts. A folder the main repo lists too is keyed by no path",
        "\t# (codex files sessions by date), so there, as in the main repo's folders, only a transcript naming the worktree counts.",
        '\tif [ "$chats" = unknown ] || ! wt_dirs=$(folders "$wt"); then last="?"',
        "\telse",
        "\t\tf=$( { printf '%s\\n' \"$wt_dirs\" | grep -vxF -f <(printf '%s\\n' \"$main_dirs\") | while read -r d; do find \"$d\" -type f; done",
        "\t\t\tprintf '%s\\n' \"$main_dirs\" | while read -r d; do [ -n \"$d\" ] && rg -l -e \"${wt}/\" -e \"${wt}\\\"\" \"$d\"; done; } 2>/dev/null \\",
      ].join("\n"),
    },
    { find: 'if [ "$recent" = yes ]; then bucket=verify-recent-chat', replace: 'if [ "$recent" = yes ] || [ "$last" = "?" ]; then bucket=verify-recent-chat' },
  ],
  // The agent file is read by a child as its persona; the tree's own path replaces the search through Cursor's plugin cache.
  "agents/poteto-agent.md": [
    {
      find: "With no path, before any other work, search `~/.cursor/plugins/` for a file whose path ends in `skills/poteto-mode/SKILL.md`. If more than one file matches, use the copy whose `.cursor-plugin/plugin.json` has the highest `version`. Your skill catalog hides this skill, so a missing catalog entry does not mean pstack is absent. If no such file exists, stop and tell your parent.",
      replace: "With no path, read `{{pstack}}/skills/poteto-mode/SKILL.md`. Your skill catalog may hide this skill, so a missing catalog entry does not mean pstack is absent.",
    },
  ],
  // The port has no rule file, so every session would read as an older setup and nag the user to rerun /setup-pstack.
  "skills/poteto-mode/SKILL.md": [
    {
      find: " If the rule has no `# defaults: 3` line, an older setup wrote it. Keep honoring its lines, and tell the user once per session to rerun `/setup-pstack`.",
      replace: "",
    },
  ],
  // No adapter document exists in the port, and upstream measured that a pointer to one competes with the inlined block.
  // This paragraph is upstream's Claude Code install text, so it goes whole; G10 fails on any other line that links the adapter.
  "skills/poteto-help/SKILL.md": [
    {
      find: "pstack is built for Cursor, and it also installs in Claude Code with `/plugin marketplace add cursor/plugins`, then `/plugin install pstack@cursor-plugins`. There, each command takes a `pstack:` prefix, such as `/pstack:poteto-mode`. The [Claude Code adapter](../../docs/harness/claude-code.md) maps the Cursor names, and a step that needs a Cursor-only feature, such as Bugbot or Automations, is skipped with a one-line note.\n\n",
      replace: "",
    },
    {
      find: "| Give each agent its own worktree, or run them as cloud agents, which each get their own machine. |",
      replace: "| Give each agent its own worktree: spawn them with `--environment cloud`. |",
    },
  ],
  // These steps ask for a worktree per child in prose, with no Cursor field name, so nothing would put `--environment` in
  // their Fields line. Naming the flag at the step does both, since the generator counts a flag the text names (G5).
  "skills/arena/SKILL.md": [
    {
      find: "4. Give each candidate its own output location (a git worktree where possible, otherwise `/tmp/arena-<slug>/candidate-<n>/`), per the **separate-before-serializing-shared-state** principle skill.",
      replace: "4. Give each candidate its own output location, per the **separate-before-serializing-shared-state** principle skill. Where possible that is a git worktree: spawn the candidates with `--environment cloud`, and each works in its own worktree. Otherwise use `/tmp/arena-<slug>/candidate-<n>/`. When `spawn` refuses `--environment cloud` for one seat, spawn each other seat with it through `--seat`, and that seat without it, writing to its `/tmp` folder.",
    },
  ],
  "skills/interrogate/SKILL.md": [
    {
      // A pstack-hc worktree is a fresh `git worktree add` at HEAD or the base branch, so uncommitted work reaches it only through the brief.
      find: "Copy the scope's uncommitted changes into each worktree.",
      replace: "Spawn the adversaries with `--environment cloud`, so each gets its own worktree. That worktree starts at `HEAD`, or at the `--cloud-base-branch` you pass, without the scope's uncommitted changes, so from the repository root write `git diff HEAD --binary` to a file beside the briefs, append `git diff --no-index --binary /dev/null <file>` for each untracked file the scope adds, and have each brief tell its adversary to `git apply` that file first.",
    },
  ],
  "skills/poteto-mode/playbooks/hillclimb.md": [
    {
      find: "fan them to parallel subagents, each in its own worktree",
      replace: "fan them to parallel subagents, each in its own worktree with `--environment cloud`",
    },
  ],
  "skills/figure-it-out/SKILL.md": [
    {
      find: "give each worker its own worktree or branch",
      replace: "give each worker its own worktree and branch, which `--environment cloud` on `pstack-hc spawn` makes",
    },
  ],
  // Guardrail from red-team swarm post-mortem: two consecutive ISSUES in the same failure class mean pause and test the premise.
  "skills/swarm/SKILL.md": [
    {
      find: "For coverage, every required slice needs a result.",
      replace:
        "For coverage, every required slice needs a result. When two consecutive red-team or verification rounds return `ISSUES` in the same failure class on a slice, pause patching and apply the **principle-attack-the-premise** skill before spawning another fix worker.",
    },
  ],
};

/** Replaces setup-pstack steps 1 to 6. The port owns one TOML file for every CLI, so no model writes a rule file. */
export const SETUP_SECTION = `### 1 to 6. Configure pstack-hc

pstack-hc keeps every role's models in one file for every CLI, \`~/.config/pstack-hc/config.toml\`.

1. Run \`pstack-hc setup\`. It writes that file from the CLIs and models it detects. It never overwrites a file that exists.
2. Run \`pstack-hc doctor\` and show the user the role table it prints, with every problem it reports.
3. To change a role, the budget or the \`fallback\` models, edit the file with the user, following the comments in it. A seat is \`<cli>:<model> [effort]\` or \`inherit-parent\`, and a list is a panel.
4. Run \`pstack-hc doctor\` again until it reports no problem. Never write a \`pstack-models\` rule file.
`;
