import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { COMMANDS } from "../../src/main.ts";
import { PORT_ROLES as SRC_PORT_ROLES } from "../../src/roles.ts";

const ROOT = join(import.meta.dir, "../..");
// The generator and port tables are plain .mjs, which tsconfig does not type; a computed specifier keeps the import untyped on purpose.
const js = (p: string) => import(join(ROOT, p));
const { manualGate } = await js("generate.mjs");
const { FIELDS, PING, PORT_ROLES } = await js("port/terms.mjs");
const { PATCHES } = await js("port/patches.mjs");
const POINTER: string = PATCHES["skills/poteto-help/SKILL.md"][0].find;

const UPSTREAM: Record<string, string> = {
  "scripts/generate-pstack-harness-trees.mjs": [
    "const TERMS = [",
    '  { key: "`Task`", re: /`Task`|\\bTask (tool|subagent|call)/ },',
    '  { key: "`AskQuestion`", re: /AskQuestion/ },',
    "];",
    'const ROUTE_KEY = "Run another pstack skill";',
    "",
  ].join("\n"),
  "pstack/docs/harness/claude-code.md": "# Adapter\n\n## Subagent fields\n\n| Cursor | X |\n| --- | --- |\n| `readonly: true` | y |\n",
  "pstack/agents/poteto-agent.md":
    "# Agent\n\nWith no path, before any other work, search `~/.cursor/plugins/` for a file whose path ends in `skills/poteto-mode/SKILL.md`. If more than one file matches, use the copy whose `.cursor-plugin/plugin.json` has the highest `version`. Your skill catalog hides this skill, so a missing catalog entry does not mean pstack is absent. If no such file exists, stop and tell your parent.\n",
  "pstack/skills/poteto-mode/SKILL.md": "---\nname: poteto-mode\n---\n\n# Poteto mode\n\nPlain text.\n",
  "pstack/skills/poteto-mode/scripts/worktree-audit.sh": PATCHES["skills/poteto-mode/scripts/worktree-audit.sh"].map((p: { find: string }) => `${p.find}\n`).join(""),
  "pstack/skills/setup-pstack/SKILL.md": [
    "---\nname: setup-pstack\n---\n\n# Setup\n\n### 1. Detect\n\nx\n\n### 5. Write the rule\n",
    "```\n# budget: large (xhigh)\nhow explorer: grok-4.7-xhigh-fast\narena runners: claude-opus-5-5-xhigh, grok-4.7-xhigh-fast\n",
    "arena cross-judge pool: claude-opus-5-5-xhigh, grok-4.7-xhigh-fast\ninterrogate reviewers: claude-opus-5-5-xhigh\n```\n",
    "\n### 7. Offer\n\ny\n",
  ].join(""),
  "pstack/skills/how/SKILL.md":
    "---\nname: how\n---\n\n# How\n\nEvery spawn is a Task subagent with `readonly: true`. Explorers use the `how explorer` line. Prefer AskQuestion. See [arena](../arena/SKILL.md).\n",
  "pstack/skills/arena/SKILL.md":
    "---\nname: arena\n---\n\n# Arena\n\nUse the `arena runners` line.\n\nLast line.\n",
  "cursor-team-kit/skills/deslop/SKILL.md": "---\nname: deslop\n---\n\n# Deslop\n\nRemove slop.\n",
  "pstack/skills/poteto-help/SKILL.md": `---\nname: poteto-help\n---\n\n# Help\n\nBefore.\n\n${POINTER.trimEnd()}\n\nAfter.\n`,
};

type Plant = { file: string; edit: (s: string) => string } | { port: string; edit: (s: string) => string };

function run(plant?: Plant, embed?: string) {
  const dir = mkdtempSync(join(tmpdir(), "pstack-hc-gen-"));
  for (const [path, body] of Object.entries(UPSTREAM)) {
    mkdirSync(dirname(join(dir, "up", path)), { recursive: true });
    writeFileSync(join(dir, "up", path), body);
  }
  // Every patch needs its find text upstream exactly once, so a skill the fixture lacks gets a stub that holds it.
  for (const [path, patches] of Object.entries(PATCHES as Record<string, { find: string }[]>)) {
    const file = join(dir, "up/pstack", path);
    const have = existsSync(file) ? readFileSync(file, "utf8") : `---\nname: ${path.split("/")[1]}\n---\n\n# Stub\n`;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, have + patches.filter((p) => !have.includes(p.find)).map((p) => `\n${p.find}\n`).join(""));
  }
  cpSync(join(ROOT, "port"), join(dir, "port"), { recursive: true });
  const adapter = UPSTREAM["pstack/docs/harness/claude-code.md"]!;
  writeFileSync(join(dir, "port/acks.json"), JSON.stringify({ "docs/harness/claude-code.md": createHash("sha256").update(adapter).digest("hex") }));
  if (plant) {
    const path = "file" in plant ? join(dir, "up", plant.file) : join(dir, "port", plant.port);
    // A plant may add a file upstream lacks, such as a pstack skill that collides with a companion.
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, plant.edit(existsSync(path) ? readFileSync(path, "utf8") : ""));
  }
  const out = join(dir, "out");
  const p = Bun.spawnSync(["node", join(ROOT, "generate.mjs"), join(dir, "up"), out, join(dir, "port"), ...(embed ? ["--embed", embed] : [])]);
  return { code: p.exitCode, stdout: p.stdout.toString(), out };
}

describe("generate.mjs", () => {
  test("a clean fixture builds the tree", () => {
    const r = run();
    expect(r.code, r.stdout).toBe(0);
    expect(r.stdout).toContain("adapter pointers removed 1, dangling 0, residue 0, roles 4");
    expect(readFileSync(join(r.out, "skills/poteto-help/SKILL.md"), "utf8"), "pointer paragraph removed with its blank line")
      .toContain("Before.\n\nAfter.\n");
    const how = readFileSync(join(r.out, "skills/how/SKILL.md"), "utf8");
    expect(how, "block follows the H1 with only how's role and field").toMatch(/# How\n\n\*\*Subagents here go through/);
    expect(how).toContain("In this skill: `how explorer`.");
    expect(how).toContain("same names: `--readonly`.");
    expect(how, "the block quotes the watcher's PING").toContain(`arrives as your next input: \`\` ${PING} \`\` It comes from pstack-hc`);
    expect(how, "the block quotes the one approval policy verbatim")
      .toContain(readFileSync(join(ROOT, "port/approvals.md"), "utf8").trim());
    expect(how.replace(/\s+/g, " "), "the block keeps a retained child running until the user asks")
      .toContain("Leave it running, and end one only when the user asks");
    const arena = readFileSync(join(r.out, "skills/arena/SKILL.md"), "utf8").replace(/\s+/g, " ");
    expect(arena, "spawn block clarifies brief files are positional arguments").toContain("Pass brief files as positional arguments (not a flag)");
    expect(arena, "spawn block surfaces --readonly and --cloud-base-branch even when not in {{fields}}")
      .toContain("Any `spawn` also accepts `--readonly` and `--cloud-base-branch <branch>` (with `--environment cloud`)");
    const swarm = readFileSync(join(r.out, "skills/swarm/SKILL.md"), "utf8");
    expect(swarm, "swarm Phase C includes the attack-the-premise escalation rule")
      .toContain("pause patching and apply the **principle-attack-the-premise** skill before spawning another fix worker.");
    expect(readFileSync(join(r.out, "skills/deslop/SKILL.md"), "utf8"), "the companion skill ships in the tree").toContain("# Deslop");
    expect(how, "escaping link is absolute").toContain(`](${join(r.out, "skills/arena/SKILL.md")})`);
    const roles = JSON.parse(readFileSync(join(r.out, "roles.json"), "utf8"));
    expect(roles.roles.map((r: { name: string; kind: string }) => `${r.name}=${r.kind}`)).toEqual([
      "how explorer=single", "arena runners=panel", "arena cross-judge pool=pool", "interrogate reviewers=panel",
    ]);
  });

  test("release staging embeds the requested prefix in both links and prose, and rejects relative prefixes", () => {
    const embed = "/__PSTACK_HC_TREE__/pstack";
    const r = run(undefined, embed);
    expect(r.code, r.stdout).toBe(0);
    expect(readFileSync(join(r.out, "skills/how/SKILL.md"), "utf8")).toContain(`](${embed}/skills/arena/SKILL.md)`);
    expect(readFileSync(join(r.out, "agents/poteto-agent.md"), "utf8")).toContain(embed + "/skills/poteto-mode/SKILL.md");
    expect(readFileSync(join(r.out, "skills/how/SKILL.md"), "utf8")).not.toContain(r.out);
    const bad = run(undefined, "relative/path");
    expect(bad.code).toBe(1);
    expect(bad.stdout).toContain("--embed must be an absolute path");
  });

  // The third cell names the fault where one gate has several plants in one file, so each test has its own name.
  const cases: [string, Plant, string?][] = [
    ["G2 terms", { file: "scripts/generate-pstack-harness-trees.mjs", edit: (s) => s.replace("re: /AskQuestion/", "re: new RegExp('x')") }],
    ["G3 acks", { file: "pstack/docs/harness/claude-code.md", edit: (s) => s + "| `resume` | z |\n" }],
    ["G4 coverage", { port: "terms.mjs", edit: (s) => s.replace(/^\s*"`AskQuestion`": .*$/m, "") }],
    ["G5 spawn census", { file: "pstack/skills/how/SKILL.md", edit: (s) => s.replace("`how explorer` line", "`how wanderer` line") }, "unknown role"],
    ["G5 spawn census", { file: "pstack/skills/how/SKILL.md", edit: (s) => s + "\nGive each explorer its own worktree.\n" }, "worktree without the flag"],
    ["G6 roles", { file: "pstack/skills/setup-pstack/SKILL.md", edit: (s) => s.replace("how explorer:", "general:") }],
    ["G7 patches", { file: "pstack/skills/poteto-mode/scripts/worktree-audit.sh", edit: (s) => s.replace("$HOME/.cursor", "$HOME/.cursr") }],
    ["G8 structure", { file: "pstack/skills/arena/SKILL.md", edit: (s) => s.replace("name: arena", "name: arena2") }],
    ["G7 patches", { file: "pstack/skills/poteto-help/SKILL.md", edit: (s) => s.replace("is skipped with a one-line note", "is skipped") }],
    ["G10 adapter pointer", { file: "pstack/skills/arena/SKILL.md", edit: (s) => s + "\nSee the [adapter](../../docs/harness/claude-code.md).\n" }],
    ["G9 residue", { file: "pstack/skills/arena/SKILL.md", edit: (s) => s + "\nOpen it in Cursor.\n" }],
    ["G8 structure", { port: "manual.md", edit: (s) => s.replace("`` {{ping}} ``", "the ping") }, "no ping placeholder"],
    ["G8 structure", { port: "manual.md", edit: (s) => s.replace("{{approvals}}", "the policy") }, "no approvals placeholder"],
    ["G8 structure", { port: "manual.md", edit: (s) => s.replace("- Approvals. {{approvals}}", "- Approvals. {{max_depth}} {{approvals}}") }, "an unfilled name"],
    ["G8 structure", { port: "companions.json", edit: (s) => s.replace('"deslop"', '"desloppify"') }, "companion missing upstream"],
    ["G8 structure", { file: "pstack/skills/deslop/SKILL.md", edit: () => "---\nname: deslop\n---\n\n# Deslop\n" }, "companion collides with a pstack skill"],
    ["G8 structure", { port: "manual.md", edit: (s) => s.replace("Never sleep,", "Run `pstack-hc wait`. Never sleep,") }, "names wait"],
    ["G8 structure", { port: "manual.md", edit: (s) => s.replace("Never sleep,", "Repeat until none are pending. Never sleep,") }, "a polling loop"],
  ];
  for (const [gate, plant, fault] of cases) {
    test(`${gate} fails the build on its planted fault: ${"file" in plant ? plant.file : plant.port}${fault ? ` (${fault})` : ""}`, () => {
      const r = run(plant);
      expect(r.code, r.stdout).toBe(1);
      expect(r.stdout).toMatch(new RegExp(`^FAIL ${gate}: .* … `, "m"));
    });
  }

  test("a worktree asked for in prose passes once the step names --environment, which then joins the Fields line", () => {
    const r = run({ file: "pstack/skills/how/SKILL.md", edit: (s) => s + "\nGive each explorer its own worktree with `--environment cloud`.\n" });
    expect(r.code, r.stdout).toBe(0);
    expect(readFileSync(join(r.out, "skills/how/SKILL.md"), "utf8")).toContain("same names: `--readonly`, `--environment`.");
  });

  test("a skill that names cursor-team-kit is told to run the bundled deslop, not to skip it", () => {
    const r = run({ file: "pstack/skills/arena/SKILL.md", edit: (s) => s + "\nBefore commit, run deslop from cursor-team-kit.\n" });
    expect(r.code, r.stdout).toBe(0);
    const arena = readFileSync(join(r.out, "skills/arena/SKILL.md"), "utf8");
    expect(arena).toContain(`\`deslop\` is bundled at \`${join(r.out, "skills/deslop/SKILL.md")}\`; read and follow it directly`);
    expect(arena, "the skip line covers only the other cursor-team-kit skills").not.toContain("`deslop`, `control-cli`");
  });

  test("G3 accepts a named { sha256, guards } entry and names what it guards on drift", () => {
    const ok = run({
      port: "acks.json",
      edit: (s) => {
        const a = JSON.parse(s);
        return JSON.stringify({ "docs/harness/claude-code.md": { sha256: a["docs/harness/claude-code.md"], guards: "port/contract.md: test rule" } });
      },
    });
    expect(ok.code, ok.stdout).toBe(0);
    const drifted = run({
      port: "acks.json",
      edit: () => JSON.stringify({ "docs/harness/claude-code.md": { sha256: "0".repeat(64), guards: "port/contract.md: test rule" } }),
    });
    expect(drifted.code, drifted.stdout).toBe(1);
    expect(drifted.stdout).toContain("FAIL G3 acks: upstream docs/harness/claude-code.md changed");
    expect(drifted.stdout).toContain("[guards: port/contract.md: test rule]");
  });

  test("G11 passes on the real manual and contract, and fails on a flag either lacks", () => {
    const manual = readFileSync(join(ROOT, "port/manual.md"), "utf8");
    const contract = readFileSync(join(ROOT, "port/contract.md"), "utf8");
    expect(manualGate(manual, COMMANDS, FIELDS, contract)).toEqual([]);
    const planted = manualGate(manual.replace("`--may-spawn`", "`--may-spawnx`"), COMMANDS, FIELDS, contract);
    expect(planted.join("\n")).toContain("G11 manual: port/manual.md names --may-spawnx");
    const badContractFlag = manualGate(manual, COMMANDS, FIELDS, contract.replace("`--environment cloud`", "`--isolate-now`"));
    expect(badContractFlag.join("\n")).toContain("G11 contract: port/contract.md names --isolate-now");
    const badContractCmd = manualGate(manual, COMMANDS, FIELDS, contract.replace("`{{bin}} done`", "`{{bin}} finish`"));
    expect(badContractCmd.join("\n")).toContain("G11 contract: port/contract.md names `pstack-hc finish`");
    expect(manualGate(manual, COMMANDS, { ...FIELDS, worktree: "--worktree" }, contract).join("\n")).toContain("FIELDS maps worktree");
  });

  test("port roles agree with src/roles.ts", () => {
    expect([...PORT_ROLES].sort()).toEqual(Object.keys(SRC_PORT_ROLES).sort());
  });
});
