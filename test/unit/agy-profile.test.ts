import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import type { AbsPath } from "../../src/config.ts";
import { agy, parseAgyModels } from "../../src/cli/agy.ts";
import { PROFILES, type LaunchOptions } from "../../src/cli/index.ts";
import type { Level, ResolvedSeat } from "../../src/roles.ts";

const LEVELS: readonly Level[] = ["low", "medium", "high", "xhigh", "max"];
const options = (overrides: Partial<LaunchOptions> = {}): LaunchOptions => ({
  approvals: "auto", readonly: false, maySpawn: false,
  dir: "/state/c1" as AbsPath, cwd: "/repo" as AbsPath, tree: "/nix/tree/pstack" as AbsPath,
  templates: null, git: null, persona: null, blind: null, piExtensions: [],
  ...overrides,
});
const seat = (model: string | null, effort: Level | null): ResolvedSeat => ({
  cli: "agy", model, effort, family: agy.family(model), via: "role", pinned: effort !== null,
});

describe("agy profile facts", () => {
  test("exports the registered profile with its measured capabilities", () => {
    expect(PROFILES.agy).toBe(agy);
    expect(agy.binary).toBe("agy");
    expect(agy.apps).toEqual(["antigravity"]);
    expect(agy.nativeSpawnTools).toEqual(["invoke_subagent", "swarm", "run_workflow"]);
    expect(agy.carriesPersona).toBe(false);
    expect(agy.liveEfforts).toBe(true);
    expect(agy.approve).toBeUndefined();
    expect(agy.trust).toBeUndefined();
  });

  test.each([null, "gemini-4-neon", "claude-opus-5-5", "gpt-oss-120b"])(
    "offers the agy effort ladder for %s", (model) => {
      expect(agy.efforts(model)).toEqual(LEVELS);
    },
  );

  test.each([
    ["gemini-4-neon", "google"],
    ["gemini-4-neon-high", "google"],
    ["gemini-pro-orchestrator-neon", "google"],
    ["claude-opus-5-5", "anthropic"],
    ["claude-sonnet-5-5-medium", "anthropic"],
    ["gpt-oss-120b-medium", "openai"],
    [null, null],
  ] as const)("family of %s is %s", (model, family) => {
    expect(agy.family(model)).toBe(family);
  });

  test("uses documented skill invocation, global paths and brain transcript directory", () => {
    const home = homedir();
    expect(agy.invoke("poteto-mode")).toBe("/poteto-mode");
    expect(String(agy.rules)).toBe(`${home}/.gemini/config/AGENTS.md`);
    expect(agy.skills.map(String)).toEqual([
      `${home}/.gemini/config/skills`,
      `${home}/.gemini/antigravity-cli/skills`,
      `${home}/.gemini/skills`,
    ]);
    expect(String(agy.transcripts("/repo" as AbsPath))).toBe(`${home}/.gemini/antigravity-cli/brain`);
  });
});

describe("agy launch argv", () => {
  const s = seat("gemini-4-neon", "high");
  const autoSettings = JSON.stringify({
    trustedWorkspaces: ["/repo"],
    permissions: { allow: ["write_file(/state/c1)", "read_file(/nix/tree/pstack)"] },
  });
  const fullSettings = JSON.stringify({ trustedWorkspaces: ["/repo"] });
  const roSettings = JSON.stringify({
    trustedWorkspaces: ["/repo"],
    permissions: { allow: ["write_file(/state/c1)", "read_file(/nix/tree/pstack)"], deny: ["write_file(/repo)"] },
  });

  test.each([
    ["auto", options(), ["agy", "--model", "gemini-4-neon", "--effort", "high", "--add-dir", "/state/c1", "--add-dir", "/nix/tree/pstack", "--mode", "accept-edits", "--settings", autoSettings]],
    ["full", options({ approvals: "full" }), ["agy", "--model", "gemini-4-neon", "--effort", "high", "--add-dir", "/state/c1", "--add-dir", "/nix/tree/pstack", "--dangerously-skip-permissions", "--settings", fullSettings]],
    ["auto readonly", options({ readonly: true }), ["agy", "--model", "gemini-4-neon", "--effort", "high", "--add-dir", "/state/c1", "--add-dir", "/nix/tree/pstack", "--mode", "accept-edits", "--sandbox", "--settings", roSettings]],
    ["full readonly", options({ approvals: "full", readonly: true }), ["agy", "--model", "gemini-4-neon", "--effort", "high", "--add-dir", "/state/c1", "--add-dir", "/nix/tree/pstack", "--mode", "accept-edits", "--sandbox", "--settings", roSettings]],
  ])("%s", (_, opts, argv) => {
    expect(agy.launch(s, opts)).toEqual(argv);
  });

  test("grants templates dir when spawning is allowed", () => {
    const argv = agy.launch(s, options({ maySpawn: true, templates: "/cfg/herdr-core/templates" as AbsPath }));
    expect(argv).toEqual([
      "agy", "--model", "gemini-4-neon", "--effort", "high",
      "--add-dir", "/state/c1", "--add-dir", "/nix/tree/pstack", "--add-dir", "/cfg/herdr-core/templates",
      "--mode", "accept-edits", "--settings",
      JSON.stringify({
        trustedWorkspaces: ["/repo"],
        permissions: { allow: ["write_file(/state/c1)", "read_file(/nix/tree/pstack)", "write_file(/cfg/herdr-core/templates)"] },
      }),
    ]);
  });

  test("omits --effort when the model id already carries an effort suffix", () => {
    const argv = agy.launch(seat("gemini-4-neon-medium", "high"), options());
    expect(argv).toContain("--model");
    expect(argv).toContain("gemini-4-neon-medium");
    expect(argv).not.toContain("--effort");
  });

  test("omits --model and --effort when both are null, and leaves persona out of argv", () => {
    const argv = agy.launch(seat(null, null), options({ persona: "/nix/tree/pstack/agents/comment-sicko.md" as AbsPath }));
    expect(argv.join(" ")).not.toMatch(/--model|--effort|comment-sicko/);
  });
});

describe("agy blind-writer refusal", () => {
  test("refuses only blind writers", () => {
    expect(agy.refuse(options())).toBeNull();
    expect(agy.refuse(options({ readonly: true }))).toBeNull();
    expect(agy.refuse(options({ approvals: "full" }))).toBeNull();
    expect(agy.refuse(options({ blind: { capsule: "/capsule" as AbsPath } }))).toBe(
      "cannot carry a blind test writer: its read confinement is not measured",
    );
  });
});

describe("agy argv parsing", () => {
  test("recovers what launch wrote", () => {
    const s = seat("gemini-4-neon", "xhigh");
    expect(agy.parse(agy.launch(s, options()))).toEqual({ model: "gemini-4-neon", effort: "xhigh" });
  });

  test("parses hand-typed forms and ignores unknown effort levels", () => {
    expect(agy.parse(["agy", "--model=claude-opus-5-5", "--effort=high"])).toEqual({ model: "claude-opus-5-5", effort: "high" });
    expect(agy.parse(["agy", "--model", "gemini-4-neon-medium"])).toEqual({ model: "gemini-4-neon-medium", effort: null });
    expect(agy.parse(["agy", "--model", "gemini-4-neon", "--effort", "minimal"])).toEqual({ model: "gemini-4-neon", effort: null });
    expect(agy.parse(["agy"])).toEqual({ model: null, effort: null });
  });
});

describe("agy model catalog parser", () => {
  test("groups suffixed variants under their base model and keeps exact ids with empty efforts", () => {
    const table = [
      "gemini-4-neon-high              Gemini 4 Neon (High)",
      "gemini-4-neon-xhigh             Gemini 4 Neon (XHigh)",
      "gemini-4-neon-medium            Gemini 4 Neon (Medium)",
      "gemini-4-neon-low               Gemini 4 Neon (Low)",
      "gemini-pro-orchestrator-neon    Orchestrator (Neon)",
      "claude-opus-5-5-low             Claude Opus 5.5 (Low)",
      "claude-opus-5-5-high            Claude Opus 5.5 (High)",
      "gpt-oss-120b-medium             GPT-OSS 120B (Medium)",
      "",
    ].join("\n");
    const cat = parseAgyModels(table);
    expect(cat.get("gemini-4-neon")).toEqual(["high", "xhigh", "medium", "low"]);
    expect(cat.get("gemini-4-neon-high")).toEqual([]);
    expect(cat.get("gemini-pro-orchestrator-neon")).toEqual([]);
    expect(cat.get("claude-opus-5-5")).toEqual(["low", "high"]);
    expect(cat.get("claude-opus-5-5-low")).toEqual([]);
    expect(cat.get("gpt-oss-120b")).toEqual(["medium"]);
    expect(cat.get("gpt-oss-120b-medium")).toEqual([]);
  });
});
