import { describe, expect, test } from "bun:test";
import { parseConfig } from "../../src/config.ts";
import { opencode } from "../../src/cli/opencode.ts";
import type { LaunchOptions } from "../../src/cli/index.ts";
import type { AbsPath } from "../../src/config.ts";
import { parseRole, parseRolesFile, parseSeat, resolve } from "../../src/roles.ts";
import type { ParentSeat, ResolvedSeat } from "../../src/roles.ts";

const rf = parseRolesFile(await Bun.file(`${import.meta.dir}/fixtures/core/roles.json`).json());
const general = parseRole("general", rf);
const launchOptions: LaunchOptions = {
  approvals: "auto", readonly: false, maySpawn: false,
  dir: "/state/c1" as AbsPath, cwd: "/repo" as AbsPath, tree: "/nix/tree/pstack" as AbsPath,
  templates: null, git: null, persona: null, blind: null, piExtensions: [],
};

function resolveGeneral(line: string, parent: ParentSeat): readonly ResolvedSeat[] {
  const cfg = parseConfig(`budget = "large"\n[roles]\ngeneral = "${line}"`, rf);
  return resolve(general, "single", { seat: null, unlike: false, effort: null }, cfg, parent, null);
}

const configuredModel = (model: string) => `OPENCODE_CONFIG_CONTENT=${JSON.stringify({
  agents: { build: { model, permissions: [] } }, default_agent: "build",
})}`;

describe("opencode seats and config integration", () => {
  test("parses an opencode seat with a provider-qualified model and explicit effort", () => {
    expect(parseSeat("opencode:anthropic/claude-opus-5-5 high")).toEqual({
      kind: "model", cli: "opencode", model: "anthropic/claude-opus-5-5", effort: "high",
    });
  });

  test("retains the colon in a provider model id without inventing an effort", () => {
    expect(parseSeat("opencode:ollama-cloud/deepseek-v4.1-flash:1017")).toEqual({
      kind: "model", cli: "opencode", model: "ollama-cloud/deepseek-v4.1-flash:1017",
    });
  });

  test("large-budget opencode general resolves to an open xhigh effort", () => {
    const seats = resolveGeneral("opencode:openai/gpt-6.1-sol", { cli: "claude", argv: ["claude"] });
    expect(seats).toHaveLength(1);
    expect(seats[0]).toMatchObject({
      cli: "opencode", model: "openai/gpt-6.1-sol", effort: "xhigh", family: "openai", pinned: false,
    });
  });
});

describe("opencode inherit-parent through resolve", () => {
  test.each([
    ["anthropic/claude-opus-5-5#high", "anthropic/claude-opus-5-5", "high", "anthropic"],
    ["openai/gpt-6.1-sol#none", "openai/gpt-6.1-sol", "off", "openai"],
    ["ollama-cloud/deepseek-v4.1-flash:1017", "ollama-cloud/deepseek-v4.1-flash:1017", null, "ollama-cloud"],
  ] as const)("inherits a direct launch with model %s", (configured, model, effort, family) => {
    const seats = resolveGeneral("inherit-parent", {
      cli: "opencode", argv: ["env", configuredModel(configured), "opencode", "--standalone"],
    });
    expect(seats).toHaveLength(1);
    expect(seats[0]).toMatchObject({ cli: "opencode", model, effort, family, pinned: false });
  });

  test("unwraps hc's sh -c launch, including leading pstack environment and quoted JSON", () => {
    const line = `PSTACK_HC_DIR=/state/c1 PSTACK_HC_BIN=/bin/pstack-hc env 'OPENCODE_CONFIG_CONTENT={"agents":{"build":{"model":"anthropic/claude-opus-5-5#high","permissions":[]}},"default_agent":"build"}' opencode --standalone`;
    const seats = resolveGeneral("inherit-parent", { cli: "opencode", argv: ["sh", "-c", line] });
    expect(seats).toHaveLength(1);
    expect(seats[0]).toMatchObject({
      cli: "opencode", model: "anthropic/claude-opus-5-5", effort: "high", family: "anthropic", pinned: false,
    });
  });

  test("a hand-started opencode shell inherits unknown model and effort rather than the budget", () => {
    const seats = resolveGeneral("inherit-parent", { cli: "opencode", argv: ["/bin/zsh", "-l"] });
    expect(seats).toHaveLength(1);
    expect(seats[0]).toMatchObject({ cli: "opencode", model: null, effort: null });
    const argv = opencode.launch(seats[0]!, launchOptions);
    expect(argv).not.toContain("--effort");
    expect(argv.some((word) => word.startsWith("--effort="))).toBe(false);
    expect(opencode.parse(argv)).toEqual({ model: null, effort: null });
  });
});
