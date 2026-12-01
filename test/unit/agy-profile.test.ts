import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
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
  type AgySettings = {
    trustedWorkspaces?: string[];
    allowNonWorkspaceAccess?: boolean;
    toolPermission?: string;
    permissions?: { allow?: string[]; deny?: string[] };
  };
  const parseSettings = (argv: readonly string[]): AgySettings => {
    const i = argv.indexOf("--settings");
    expect(i).toBeGreaterThan(-1);
    return JSON.parse(argv[i + 1]!) as AgySettings;
  };
  const s = seat("gemini-4-neon", "high");
  const home = homedir();
  const nixReads = [
    "read_file(/nix)",
    `read_file(${join(home, ".nix-profile")})`,
    `read_file(${join(home, ".local", "state", "nix")})`,
  ];
  const baseAllow = [
    "write_file(/state/c1)",
    "read_file(/state)",
    "read_file(/nix/tree/pstack)",
    ...nixReads,
  ];
  const autoSettings = JSON.stringify({
    trustedWorkspaces: ["/repo"],
    allowNonWorkspaceAccess: false,
    toolPermission: "proceed-in-sandbox",
    permissions: { allow: baseAllow },
  });
  const fullSettings = JSON.stringify({ trustedWorkspaces: ["/repo"] });
  const fullRoSettings = JSON.stringify({
    trustedWorkspaces: ["/repo"],
    permissions: { deny: ["write_file(/repo)"] },
  });
  const roSettings = JSON.stringify({
    trustedWorkspaces: ["/repo"],
    allowNonWorkspaceAccess: false,
    toolPermission: "proceed-in-sandbox",
    permissions: { allow: baseAllow, deny: ["write_file(/repo)"] },
  });

  test.each([
    ["auto", options(), ["agy", "--model", "gemini-4-neon", "--effort", "high", "--mode", "accept-edits", "--sandbox", "--settings", autoSettings]],
    ["full", options({ approvals: "full" }), ["agy", "--model", "gemini-4-neon", "--effort", "high", "--dangerously-skip-permissions", "--settings", fullSettings]],
    ["auto readonly", options({ readonly: true }), ["agy", "--model", "gemini-4-neon", "--effort", "high", "--mode", "accept-edits", "--sandbox", "--settings", roSettings]],
    ["full readonly", options({ approvals: "full", readonly: true }), ["agy", "--model", "gemini-4-neon", "--effort", "high", "--dangerously-skip-permissions", "--settings", fullRoSettings]],
  ])("%s", (_, opts, argv) => {
    expect(agy.launch(s, opts)).toEqual(argv);
  });

  test("grants templates dir when spawning is allowed", () => {
    const argv = agy.launch(s, options({ maySpawn: true, templates: "/cfg/herdr-core/templates" as AbsPath }));
    expect(argv).toEqual([
      "agy", "--model", "gemini-4-neon", "--effort", "high",
      "--mode", "accept-edits", "--sandbox", "--settings",
      JSON.stringify({
        trustedWorkspaces: ["/repo"],
        allowNonWorkspaceAccess: false,
        toolPermission: "proceed-in-sandbox",
        permissions: {
          allow: [
            "write_file(/state/c1)",
            "read_file(/state)",
            "read_file(/nix/tree/pstack)",
            "write_file(/cfg/herdr-core/templates)",
            ...nixReads,
          ],
        },
      }),
    ]);
  });

  test("omits parent read grant when state dir sits directly under /", () => {
    const settings = parseSettings(agy.launch(s, options({ dir: "/c1" as AbsPath })));
    expect(settings.permissions?.allow).toEqual([
      "write_file(/c1)",
      "read_file(/nix/tree/pstack)",
      ...nixReads,
    ]);
  });

  test("grants worktree git dirs as write_file in auto and read_file in readonly", () => {
    const nested = { common: "/repo/.git" as AbsPath, gitdir: "/repo/.git/worktrees/c1" as AbsPath, signs: false };
    expect(parseSettings(agy.launch(s, options({ git: nested }))).permissions?.allow).toEqual([
      "write_file(/state/c1)",
      "read_file(/state)",
      "read_file(/nix/tree/pstack)",
      "write_file(/repo/.git)",
      ...nixReads,
    ]);
    expect(parseSettings(agy.launch(s, options({ git: nested, readonly: true }))).permissions?.allow).toEqual([
      "write_file(/state/c1)",
      "read_file(/state)",
      "read_file(/nix/tree/pstack)",
      "read_file(/repo/.git)",
      ...nixReads,
    ]);

    const separate = { common: "/repo/.git" as AbsPath, gitdir: "/repo/.git-worktree" as AbsPath, signs: false };
    expect(parseSettings(agy.launch(s, options({ git: separate }))).permissions?.allow).toEqual([
      "write_file(/state/c1)",
      "read_file(/state)",
      "read_file(/nix/tree/pstack)",
      "write_file(/repo/.git)",
      "write_file(/repo/.git-worktree)",
      ...nixReads,
    ]);
    expect(parseSettings(agy.launch(s, options({ git: separate, readonly: true }))).permissions?.allow).toEqual([
      "write_file(/state/c1)",
      "read_file(/state)",
      "read_file(/nix/tree/pstack)",
      "read_file(/repo/.git)",
      "read_file(/repo/.git-worktree)",
      ...nixReads,
    ]);

    const same = { common: "/repo/.git" as AbsPath, gitdir: "/repo/.git" as AbsPath, signs: false };
    expect(parseSettings(agy.launch(s, options({ git: same }))).permissions?.allow).toEqual([
      "write_file(/state/c1)",
      "read_file(/state)",
      "read_file(/nix/tree/pstack)",
      "write_file(/repo/.git)",
      ...nixReads,
    ]);
  });

  test("includes canonical and symlink cwd in trustedWorkspaces and readonly deny", () => {
    const root = mkdtempSync(join(tmpdir(), "agy-profile-"));
    try {
      const target = join(root, "real-repo");
      const link = join(root, "link-repo") as AbsPath;
      mkdirSync(target);
      symlinkSync(target, link);
      const canonical = realpathSync(target) as AbsPath;

      const ro = parseSettings(agy.launch(s, options({ cwd: link, readonly: true })));
      expect(ro.trustedWorkspaces).toEqual([canonical, link]);
      expect(ro.permissions?.deny).toEqual([`write_file(${canonical})`, `write_file(${link})`]);

      const auto = parseSettings(agy.launch(s, options({ cwd: link })));
      expect(auto.trustedWorkspaces).toEqual([canonical, link]);
      expect(auto.permissions?.deny).toBeUndefined();

      const full = parseSettings(agy.launch(s, options({ cwd: link, approvals: "full" })));
      expect(full.trustedWorkspaces).toEqual([canonical, link]);
      expect(full.permissions).toBeUndefined();

      const fullRo = parseSettings(agy.launch(s, options({ cwd: link, approvals: "full", readonly: true })));
      expect(fullRo.trustedWorkspaces).toEqual([canonical, link]);
      expect(fullRo.permissions?.deny).toEqual([`write_file(${canonical})`, `write_file(${link})`]);

      const canonicalRo = parseSettings(agy.launch(s, options({ cwd: canonical, readonly: true })));
      expect(canonicalRo.trustedWorkspaces).toEqual([canonical]);
      expect(canonicalRo.permissions?.deny).toEqual([`write_file(${canonical})`]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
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
