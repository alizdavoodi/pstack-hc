import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import type { AbsPath } from "../../src/config.ts";
import { PROFILES, type LaunchOptions } from "../../src/cli/index.ts";
import { opencode, parseOpencodeModels } from "../../src/cli/opencode.ts";
import type { Level, ResolvedSeat } from "../../src/roles.ts";

const levels: readonly Level[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const options = (overrides: Partial<LaunchOptions> = {}): LaunchOptions => ({
  approvals: "auto", readonly: false, maySpawn: false,
  dir: "/state/c1" as AbsPath, cwd: "/repo" as AbsPath, tree: "/nix/tree/pstack" as AbsPath,
  templates: null, git: null, persona: null, blind: null, piExtensions: [],
  ...overrides,
});
const seat = (model: string | null, effort: Level | null): ResolvedSeat => ({
  cli: "opencode", model, effort, family: null, via: "role", pinned: false,
});
const denySubagent = { action: "subagent", resource: "*", effect: "deny" };
const denyEdit = { action: "edit", resource: "*", effect: "deny" };
const configWord = (value: unknown) => `OPENCODE_CONFIG_CONTENT=${JSON.stringify(value)}`;
const modelWord = (model: unknown) => configWord({ agents: { build: { model } } });

function launchConfig(argv: readonly string[]): unknown {
  expect(argv[0]).toBe("env");
  expect(argv[1]!.startsWith("OPENCODE_CONFIG_CONTENT=")).toBe(true);
  const json = argv[1]!.slice("OPENCODE_CONFIG_CONTENT=".length);
  expect(json).not.toMatch(/[\r\n]/);
  return JSON.parse(json);
}

describe("opencode profile facts", () => {
  test("exports the fifth registered profile with its fixed capabilities", () => {
    expect(Object.keys(PROFILES).sort()).toEqual(["agy", "claude", "codex", "omp", "opencode", "pi"]);
    expect(PROFILES.opencode).toBe(opencode);
    expect(opencode.binary).toBe("opencode");
    expect(opencode.apps).toEqual(["opencode"]);
    expect(opencode.nativeSpawnTools).toEqual(["subagent"]);
    expect(opencode.carriesPersona).toBe(true);
    expect(opencode.approve).toBeUndefined();
  });

  test.each([null, "anthropic/claude-opus-5-5", "openai/gpt-6.1-sol", "local/unknown"])(
    "offers the full effort ladder for model %s", (model) => {
      expect(opencode.efforts(model)).toEqual(levels);
    },
  );

  test.each([
    ["anthropic/claude-opus-5-5", "anthropic"],
    ["openai/gpt-6.1-sol", "openai"],
    ["openai-codex/gpt-6.1-sol", "openai"],
    ["openai-compatible/custom", "openai"],
    ["google/gemini-model", "google"],
    ["google-vertex/gemini-model", "google"],
    ["gemini/model", "google"],
    ["gemini-custom/model", "google"],
    ["ollama-cloud/deepseek-v4.1-flash:1017", "ollama-cloud"],
    ["openrouter/deepseek/model", "openrouter"],
    [null, null],
  ] as const)("family of %s is %s", (model, family) => {
    expect(opencode.family(model)).toBe(family);
  });

  test("uses the documented skill invocation and home-based instruction paths", () => {
    const home = homedir();
    expect(opencode.invoke("poteto-mode")).toBe("@poteto-mode");
    expect(String(opencode.rules)).toBe(`${home}/.config/opencode/AGENTS.md`);
    expect(opencode.skills.map(String)).toEqual([`${home}/.agents/skills`, `${home}/.config/opencode/skills`]);
  });

  test.each(["/repo", "/other/project", "/private/tmp/a.b", homedir()])(
    "transcripts for %s use the shared opencode data directory", (cwd) => {
      expect(String(opencode.transcripts(cwd as AbsPath))).toBe(`${homedir()}/.local/share/opencode`);
    },
  );
});

describe("opencode launch JSON and permissions", () => {
  for (const approvals of ["auto", "full"] as const) {
    for (const readonly of [false, true]) {
      for (const persona of [null, "/trusted/persona's instructions\nsecond line.md" as AbsPath]) {
        test(`exact launch (${approvals}, readonly=${readonly}, persona=${persona !== null})`, () => {
          const argv = opencode.launch(seat("anthropic/claude-opus-5-5", "high"), options({ approvals, readonly, persona }));
          expect(argv.slice(2)).toEqual(approvals === "full"
            ? ["opencode", "--standalone", "--auto"]
            : ["opencode", "--standalone"]);
          expect(argv).toHaveLength(approvals === "full" ? 5 : 4);
          expect(launchConfig(argv)).toEqual({
            agents: { build: {
              model: "anthropic/claude-opus-5-5#high",
              permissions: readonly ? [denySubagent, denyEdit] : [denySubagent],
            } },
            default_agent: "build",
            ...(persona === null ? {} : { instructions: [persona] }),
          });
        });
      }
    }
  }

  test.each([
    [null, "openai/gpt-6.1-sol"],
    ["off", "openai/gpt-6.1-sol#none"],
    ["minimal", "openai/gpt-6.1-sol#minimal"],
    ["low", "openai/gpt-6.1-sol#low"],
    ["medium", "openai/gpt-6.1-sol#medium"],
    ["high", "openai/gpt-6.1-sol#high"],
    ["xhigh", "openai/gpt-6.1-sol#xhigh"],
    ["max", "openai/gpt-6.1-sol#max"],
  ] as const)("encodes effort %s as model %s", (effort, model) => {
    expect(launchConfig(opencode.launch(seat("openai/gpt-6.1-sol", effort), options()))).toEqual({
      agents: { build: { model, permissions: [denySubagent] } }, default_agent: "build",
    });
  });

  test.each([null, ...levels])("omits the model and variant for a null model with effort %s", (effort) => {
    expect(launchConfig(opencode.launch(seat(null, effort), options()))).toEqual({
      agents: { build: { permissions: [denySubagent] } }, default_agent: "build",
    });
  });

  const ignoredOptions: readonly [string, Partial<LaunchOptions>][] = [
    ["maySpawn", { maySpawn: true }],
    ["templates", { templates: "/trusted/templates" as AbsPath }],
    ["git", { git: { common: "/repo/.git" as AbsPath, gitdir: "/repo/.git/worktrees/c1" as AbsPath, signs: true } }],
    ["dir", { dir: "/other/state" as AbsPath }],
    ["cwd", { cwd: homedir() as AbsPath }],
    ["tree", { tree: "/other/tree" as AbsPath }],
    ["piExtensions", { piExtensions: ["/trusted/provider.ts" as AbsPath] }],
  ];
  for (const approvals of ["auto", "full"] as const) {
    for (const readonly of [false, true]) {
      test.each(ignoredOptions)(`ignores %s (${approvals}, readonly=${readonly})`, (_, patch) => {
        const s = seat("ollama-cloud/deepseek-v4.1-flash:1017", "low");
        const baseline = options({ approvals, readonly });
        const changed = options({ approvals, readonly, ...patch });
        // Compare parsed objects, not JSON key order.
        const before = opencode.launch(s, baseline);
        const after = opencode.launch(s, changed);
        expect(after[0]).toBe(before[0]);
        expect(after.slice(2)).toEqual(before.slice(2));
        expect(launchConfig(after)).toEqual(launchConfig(before));
      });
    }
  }
});

describe("opencode blind-writer refusal", () => {
  for (const approvals of ["auto", "full"] as const) {
    for (const readonly of [false, true]) {
      test(`refuses only blind writers (${approvals}, readonly=${readonly})`, () => {
        expect(opencode.refuse(options({ approvals, readonly }))).toBeNull();
        expect(opencode.refuse(options({ approvals, readonly, blind: { capsule: "/capsule" as AbsPath } }))).toBe(
          "cannot carry a blind test writer: its read confinement is not measured",
        );
      });
    }
  }
});

describe("opencode parent argv parsing", () => {
  test.each([
    ["anthropic/claude-opus-5-5#high", "anthropic/claude-opus-5-5", "high"],
    ["openai/gpt-6.1-sol#none", "openai/gpt-6.1-sol", "off"],
    ["ollama-cloud/deepseek-v4.1-flash:1017", "ollama-cloud/deepseek-v4.1-flash:1017", null],
    ["a/m#fast", "a/m", null],
    ...levels.map((effort) => [`a/m#${effort}`, "a/m", effort] as const),
  ] as const)("parses configured model %s", (configured, model, effort) => {
    expect(opencode.parse(["env", modelWord(configured), "opencode", "--standalone"])).toEqual({ model, effort });
  });

  test("the last matching environment word wins", () => {
    expect(opencode.parse([modelWord("a/first#low"), "opencode", modelWord("b/last#max")])).toEqual({
      model: "b/last", effort: "max",
    });
    expect(opencode.parse([modelWord("a/first#low"), "OPENCODE_CONFIG_CONTENT={"])).toEqual({ model: null, effort: null });
    expect(opencode.parse([modelWord("a/first#low"), configWord({})])).toEqual({ model: null, effort: null });
  });

  const invalidArgv: readonly [string, readonly string[]][] = [
    ["empty argv", []],
    ["no config word", ["opencode", "--standalone"]],
    ["hand-started shell", ["/bin/zsh", "-l"]],
    ["prefix does not start the word", [`OTHER_${modelWord("a/m#high")}`]],
    ["empty JSON", ["OPENCODE_CONFIG_CONTENT="]],
    ["malformed JSON", ["OPENCODE_CONFIG_CONTENT={"]],
    ["null JSON", [configWord(null)]],
    ["array JSON", [configWord([])]],
    ["missing agents", [configWord({})]],
    ["null agents", [configWord({ agents: null })]],
    ["missing build", [configWord({ agents: {} })]],
    ["null build", [configWord({ agents: { build: null } })]],
    ["missing model", [configWord({ agents: { build: {} } })]],
    ["null model", [modelWord(null)]],
    ["numeric model", [modelWord(42)]],
    ["boolean model", [modelWord(false)]],
    ["array model", [modelWord(["a/m"])]],
    ["object model", [modelWord({ id: "a/m" })]],
  ];
  test.each(invalidArgv)("returns unknown identity without throwing: %s", (_, argv) => {
    expect(opencode.parse(argv)).toEqual({ model: null, effort: null });
  });

  for (const model of [null, "anthropic/claude-opus-5-5", "openai/gpt-6.1-sol", "openrouter/deepseek/deepseek-v4.1:1017"]) {
    test.each([null, ...levels])(`launch/parse round trip for ${model} with effort %s`, (effort) => {
      for (const approvals of ["auto", "full"] as const) {
        for (const readonly of [false, true]) {
          for (const persona of [null, "/trusted/persona.md" as AbsPath]) {
            expect(opencode.parse(opencode.launch(seat(model, effort), options({ approvals, readonly, persona })))).toEqual({
              model, effort: model === null ? null : effort,
            });
          }
        }
      }
    });
  }
});

describe("opencode model catalog text", () => {
  test("parses the documented catalog with variant filtering and slash-containing ids", () => {
    const result = parseOpencodeModels(JSON.stringify({
      data: [
        { id: "deepseek-flash", providerID: "deepseek", variants: [{ id: "none" }, { id: "low" }, { id: "high" }, { id: "max" }] },
        { id: "deepseek/deepseek-v4.1-flash-1017", providerID: "openrouter", variants: [{ id: "low" }, { id: "fast" }] },
        { id: "plain", providerID: "local" },
      ], location: {},
    }));
    expect(result).toBeInstanceOf(Map);
    expect([...result]).toEqual([
      ["deepseek/deepseek-flash", ["off", "low", "high", "max"]],
      ["openrouter/deepseek/deepseek-v4.1-flash-1017", ["low"]],
      ["local/plain", []],
    ]);
  });

  test("preserves catalog variant order instead of sorting by effort", () => {
    expect([...parseOpencodeModels(JSON.stringify({ data: [{
      providerID: "local", id: "namespace/model:1017",
      variants: ["max", "fast", "minimal", "none", "xhigh", "medium", "low", "high"].map((id) => ({ id })),
    }] }))]).toEqual([["local/namespace/model:1017", ["max", "minimal", "off", "xhigh", "medium", "low", "high"]]]);
  });

  test("accepts off as a level and omits all non-level variant ids", () => {
    expect([...parseOpencodeModels(JSON.stringify({ data: [{
      providerID: "local", id: "model", variants: [{ id: "off" }, { id: "auto" }, { id: "HIGH" }, { id: "fast" }],
    }] }))]).toEqual([["local/model", ["off"]]]);
  });

  test("missing, empty, and entirely unrecognized variant lists all offer no levels", () => {
    expect([...parseOpencodeModels(JSON.stringify({ data: [
      { providerID: "local", id: "missing" },
      { providerID: "local", id: "empty", variants: [] },
      { providerID: "local", id: "unknown", variants: [{ id: "fast" }] },
    ] }))]).toEqual([["local/missing", []], ["local/empty", []], ["local/unknown", []]]);
  });

  test("an empty data array produces an empty Map", () => {
    expect([...parseOpencodeModels('{"data":[]}')]).toEqual([]);
  });

  test.each([
    ["missing", {}], ["null", { data: null }], ["object", { data: {} }],
    ["string", { data: "models" }], ["number", { data: 1 }], ["boolean", { data: false }],
  ] as const)("rejects a %s data field", (_, value) => {
    expect(() => parseOpencodeModels(JSON.stringify(value))).toThrow();
  });
});
