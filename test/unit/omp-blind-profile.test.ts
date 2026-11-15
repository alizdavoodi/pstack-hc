import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AbsPath } from "../../src/config.ts";
import { PROFILES, type LaunchOptions } from "../../src/cli/index.ts";
import { omp } from "../../src/cli/omp.ts";
import type { ResolvedSeat } from "../../src/roles.ts";

const dir = "/state/omp-writer" as AbsPath;
const tree = "/nix/tree/pstack" as AbsPath;
const capsule = "/work/capsule" as AbsPath;
const options = (overrides: Partial<LaunchOptions> = {}): LaunchOptions => ({
  approvals: "auto",
  readonly: false,
  maySpawn: false,
  dir,
  cwd: capsule,
  tree,
  templates: null,
  git: null,
  persona: null,
  blind: null,
  piExtensions: [],
  ...overrides,
});
const seat = (
  cli: ResolvedSeat["cli"],
  model: string | null,
  effort: ResolvedSeat["effort"],
): ResolvedSeat => ({ cli, model, effort, family: null, via: "role", pinned: effort !== null });

function blindArgv(flags: readonly string[], launchTree: AbsPath = tree): string[] {
  return [
    "omp", ...flags,
    `--append-system-prompt=${join(launchTree, "..", "port", "agents", "test-writer.md")}`,
    "--no-extensions", "-e", join(launchTree, "..", "port", "confine.ts"),
    "--no-skills", "--no-rules", "--no-context-files", "--no-lsp", "--no-title",
    "--approval-mode=write", "--tools=read,grep,glob,edit,write",
  ];
}

const identifierCases = [
  ["model and effort", "anthropic/claude-opus-5-5", "xhigh", ["--model=anthropic/claude-opus-5-5", "--thinking=xhigh"]],
  ["no model", null, "xhigh", ["--thinking=xhigh"]],
  ["no effort", "anthropic/claude-opus-5-5", null, ["--model=anthropic/claude-opus-5-5"]],
  ["neither model nor effort", null, null, []],
] as const;

describe("omp blind-writer profile contract", () => {
  test("the public omp export is reachable as PROFILES.omp", () => {
    expect(PROFILES.omp).toBe(omp);
  });

  for (const approvals of ["auto", "full"] as const) {
    for (const readonly of [false, true]) {
      test(`omp refuses neither blind nor ordinary launches (${approvals}, readonly=${readonly})`, () => {
        expect(omp.refuse(options({ approvals, readonly, blind: { capsule } }))).toBeNull();
        expect(omp.refuse(options({ approvals, readonly, blind: null }))).toBeNull();
      });
    }

    test.each(identifierCases)(`blind omp ${approvals}: %s`, (_, model, effort, flags) => {
      const argv = omp.launch(seat("omp", model, effort), options({ approvals, blind: { capsule } }));
      expect(argv).toEqual(blindArgv(flags));
      expect(argv.filter((arg) => arg.startsWith("--append-system-prompt=")), "exactly the writer's own prompt")
        .toEqual([`--append-system-prompt=${join(tree, "..", "port", "agents", "test-writer.md")}`]);
      expect(argv.join(" "), "the caller's persona never reaches a blind writer").not.toContain("/trusted/persona.md");
      expect(argv).not.toContain("--allow-home");
      expect(argv.join(" ")).not.toContain("bash");
    });

    test(`blind omp ${approvals} ignores provider extensions, persona, home cwd, and spawn permissions`, () => {
      const alternateTree = "/opt/another tree/pstack/" as AbsPath;
      const opts = options({
        approvals,
        readonly: true,
        maySpawn: true,
        cwd: homedir() as AbsPath,
        tree: alternateTree,
        templates: "/trusted/templates" as AbsPath,
        git: {
          common: "/repo/.git" as AbsPath,
          gitdir: "/repo/.git/worktrees/writer" as AbsPath,
          signs: true,
        },
        persona: "/trusted/persona.md" as AbsPath,
        blind: { capsule },
        piExtensions: ["/trusted/provider-a.ts" as AbsPath, "/trusted/provider-b.ts" as AbsPath],
      });
      const argv = omp.launch(seat("omp", "anthropic/claude-opus-5-5", "xhigh"), opts);
      expect(argv).toEqual(blindArgv(identifierCases[0][3], alternateTree));
      expect(argv.filter((arg) => arg.startsWith("--append-system-prompt=")), "exactly the writer's own prompt")
        .toEqual([`--append-system-prompt=${join(alternateTree, "..", "port", "agents", "test-writer.md")}`]);
      expect(argv.join(" "), "the caller's persona never reaches a blind writer").not.toContain("/trusted/persona.md");
      expect(argv).not.toContain("--allow-home");
      expect(argv.join(" ")).not.toContain("bash");
      expect(argv).not.toContain("/trusted/provider-a.ts");
      expect(argv).not.toContain("/trusted/provider-b.ts");
    });

    test(`pi still permits a blind launch with its measured file-tool suffix (${approvals})`, () => {
      const opts = options({
        approvals,
        blind: { capsule },
        piExtensions: ["/trusted/provider.ts" as AbsPath],
      });
      expect(PROFILES.pi.refuse(opts)).toBeNull();
      const argv = PROFILES.pi.launch(seat("pi", "ollama-cloud/deepseek-v4.1-flash:1017", "low"), opts);
      expect(argv.slice(-2)).toEqual(["--tools", "read,grep,find,ls,edit,write"]);
    });

    test.each(["claude", "codex"] as const)(`%s still refuses a blind writer (${approvals})`, (cli) => {
      expect(PROFILES[cli].refuse(options({ approvals, blind: { capsule } }))).toBe(
        "cannot carry a blind test writer: its read confinement is not measured",
      );
    });
  }
});

describe("ordinary omp launch remains unchanged", () => {
  // These baseline argv fixtures are supplied in test/unit/cli.test.ts.
  const modelFlags = ["--model=anthropic/claude-opus-5-5", "--thinking=xhigh"];
  const allTools = "--tools=read,bash,edit,write,grep,glob,lsp,todo,web_search,ask";
  const readonlyTools = "--tools=read,bash,grep,glob,lsp,todo,web_search,ask";
  const ordinarySeat = seat("omp", "anthropic/claude-opus-5-5", "xhigh");

  test.each([
    ["auto", options({}), ["omp", ...modelFlags, "--approval-mode=write", allTools]],
    ["auto readonly", options({ readonly: true }), ["omp", ...modelFlags, "--approval-mode=write", readonlyTools]],
    ["full", options({ approvals: "full" }), ["omp", ...modelFlags, "--approval-mode=yolo", allTools]],
    ["full readonly", options({ approvals: "full", readonly: true }), ["omp", ...modelFlags, "--approval-mode=yolo", readonlyTools]],
    ["home cwd", options({ cwd: homedir() as AbsPath }), ["omp", ...modelFlags, "--approval-mode=write", allTools, "--allow-home"]],
  ] as const)("non-blind omp baseline: %s", (_, opts, argv) => {
    expect(omp.launch(ordinarySeat, opts)).toEqual(argv);
  });

  test("non-blind omp still appends the persona file", () => {
    const persona = "/nix/tree/pstack/agents/comment-sicko.md" as AbsPath;
    expect(omp.launch(seat("omp", null, "low"), options({ persona }))).toEqual([
      "omp", "--thinking=low", `--append-system-prompt=${persona}`, "--approval-mode=write", allTools,
    ]);
  });

  test("non-blind omp with unknown model and effort still passes neither flag", () => {
    const argv = omp.launch(seat("omp", null, null), options());
    expect(argv.join(" ")).not.toMatch(/--model|-m |--effort|--thinking|reasoning_effort/);
  });
});
