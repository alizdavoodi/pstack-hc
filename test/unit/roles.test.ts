import { describe, expect, test } from "bun:test";
import { parseConfig } from "../../src/config.ts";
import type { Config } from "../../src/config.ts";
import { launchWords, nearest, parseRole, parseRolesFile, parseSeat, resolve, roleKind, step } from "../../src/roles.ts";
import type { ParentSeat, RoleName } from "../../src/roles.ts";

const rf = parseRolesFile(await Bun.file(`${import.meta.dir}/fixtures/core/roles.json`).json());
const cfg = (toml: string): Config => parseConfig(toml, rf);
const role = (s: string) => parseRole(s, rf);
const noFlags = { seat: null, unlike: false, effort: null };
const claudeParent: ParentSeat = { cli: "claude", argv: ["sh", "-c", "PSTACK_HC_DIR=/s/d claude --model opus --effort high --permission-mode auto"] };

const BASE = `
budget = "large"
[roles]
general = "inherit-parent"
fast = "claude:haiku low"
fallback = ["codex:gpt-6.1-sol high", "inherit-parent"]
"judgment and prose" = "claude:opus"
"how explorer" = "pi:openai-codex/gpt-6.1-sol high"
"arena runners" = ["claude:opus xhigh", "codex:gpt-6.1-sol xhigh"]
"arena cross-judge pool" = ["claude:opus xhigh", "codex:gpt-6.1-sol xhigh"]
`;

describe("seat grammar", () => {
  test.each([
    ["inherit-parent", { kind: "inherit" }],
    ["claude:opus", { kind: "model", cli: "claude", model: "opus" }],
    ["claude:opus xhigh", { kind: "model", cli: "claude", model: "opus", effort: "xhigh" }],
    ["  pi:openai-codex/gpt-6.1-sol high ", { kind: "model", cli: "pi", model: "openai-codex/gpt-6.1-sol", effort: "high" }],
    ["omp:anthropic/claude-opus-5-5 max", { kind: "model", cli: "omp", model: "anthropic/claude-opus-5-5", effort: "max" }],
  ])("accepts %p", (s, seat) => expect(parseSeat(s)).toEqual(seat as never));

  test.each([
    ["", /malformed seat/],
    ["opus", /malformed seat/],
    ["claude:", /malformed seat/],
    ["claude:-x", /malformed seat/],
    ["claude:opus xhigh extra", /malformed seat/],
    ["cursor:gpt-5", /unknown cli "cursor"/],
    ["claude:opus ultra", /unknown effort "ultra"/],
    ["inherit-parent high", /malformed seat/],
  ])("rejects %p", (s, err) => expect(() => parseSeat(s)).toThrow(err));
});

describe("roles", () => {
  test("upstream and port roles parse; others do not", () => {
    expect(String(role("how explorer"))).toBe("how explorer");
    expect(String(role("fallback"))).toBe("fallback");
    expect(() => role("how explorers")).toThrow(/unknown role "how explorers"/);
  });
  test("kinds come from roles.json and PORT_ROLES", () => {
    expect(roleKind(role("arena runners"), rf)).toBe("panel");
    expect(roleKind(role("arena cross-judge pool"), rf)).toBe("pool");
    expect(roleKind(role("general"), rf)).toBe("single");
    expect(roleKind(role("fallback"), rf)).toBe("chain");
  });
  test("roles.json shape is checked", () => {
    expect(() => parseRolesFile({ roles: [{ name: "x", kind: "chain", default: "" }] })).toThrow(/malformed role/);
    expect(() => parseRolesFile({})).toThrow(/no roles array/);
  });
});

describe("effort ladder", () => {
  test("step moves by N and clamps at both ends; a level replaces", () => {
    expect(step("high", { step: 1 })).toBe("xhigh");
    expect(step("high", { step: -2 })).toBe("low");
    expect(step("xhigh", { step: 5 })).toBe("max");
    expect(step("minimal", { step: -5 })).toBe("off");
    expect(step("high", { level: "low" })).toBe("low");
    expect(step("high", null)).toBe("high");
  });
  test("nearest never goes above the want when a level at or below exists", () => {
    expect(nearest(["minimal", "low", "medium", "high", "xhigh"], "max")).toBe("xhigh");
    expect(nearest(["low", "high"], "medium")).toBe("low");
    expect(nearest(["low", "medium"], "off")).toBe("low");
    expect(nearest([], "high")).toBeNull();
  });
});

describe("launchWords", () => {
  test("splits hc's sh -c line and drops env assignments", () => {
    expect(launchWords(["sh", "-c", `PSTACK_HC_DIR=/a\\ b codex -m gpt -c model_reasoning_effort="high" 'x y'`]))
      .toEqual(["codex", "-m", "gpt", "-c", "model_reasoning_effort=high", "x y"]);
    expect(launchWords(["claude", "--model", "opus"])).toEqual(["claude", "--model", "opus"]);
  });
});

describe("resolve", () => {
  const c = cfg(BASE);

  test("single: the role's seat, effort from the budget when the seat names none", () => {
    expect(resolve(role("judgment and prose"), "single", noFlags, c, claudeParent, null))
      .toEqual([{ cli: "claude", model: "opus", effort: "xhigh", family: "anthropic", via: "role", pinned: false }]);
  });

  test.each([
    ["unlimited", "max"], ["large", "xhigh"], ["medium", "high"], ["small", "medium"],
  ])("budget %p gives %p", (budget, level) => {
    const b = cfg(BASE.replace(`budget = "large"`, `budget = "${budget}"`));
    expect(resolve(role("judgment and prose"), "single", noFlags, b, claudeParent, null)[0]!.effort).toBe(level as never);
  });

  test("a budget above what the CLI offers clamps to its nearest level", () => {
    const b = cfg(BASE.replace(`budget = "large"`, `budget = "unlimited"`).replace(`"judgment and prose" = "claude:opus"`, `"judgment and prose" = "codex:gpt-6.1-sol"`));
    expect(resolve(role("judgment and prose"), "single", noFlags, b, claudeParent, null)[0]!.effort).toBe("xhigh");
  });

  test("panel: one seat per entry", () => {
    const seats = resolve(role("arena runners"), "panel", noFlags, c, claudeParent, null);
    expect(seats.map((s) => `${s.cli}:${s.model} ${s.effort} ${s.via}`)).toEqual(["claude:opus xhigh role", "codex:gpt-6.1-sol xhigh role"]);
  });

  test("pool: one seat whose family differs from the one to avoid", () => {
    const [pick, ...rest] = resolve(role("arena cross-judge pool"), "pool", noFlags, c, claudeParent, "anthropic");
    expect(rest).toEqual([]);
    expect(pick).toEqual({ cli: "codex", model: "gpt-6.1-sol", effort: "xhigh", family: "openai", via: "pool-pick", pinned: true });
  });

  test("pool: the first seat when every family matches the one to avoid", () => {
    const same = cfg(`[roles]\n"arena cross-judge pool" = ["claude:opus xhigh", "claude:fable xhigh"]`);
    expect(resolve(role("arena cross-judge pool"), "pool", noFlags, same, claudeParent, "anthropic"))
      .toEqual([{ cli: "claude", model: "opus", effort: "xhigh", family: "anthropic", via: "pool-pick", pinned: true }]);
  });

  test("--seat replaces the role's seats", () => {
    expect(resolve(role("arena runners"), "panel", { ...noFlags, seat: "omp:anthropic/claude-opus-5-5 low" }, c, claudeParent, null))
      .toEqual([{ cli: "omp", model: "anthropic/claude-opus-5-5", effort: "low", family: "anthropic", via: "seat-flag", pinned: true }]);
  });

  test("--unlike widens a single role with the fallback chain and picks another family", () => {
    expect(resolve(role("judgment and prose"), "single", { ...noFlags, unlike: true }, c, claudeParent, "anthropic"))
      .toEqual([{ cli: "codex", model: "gpt-6.1-sol", effort: "high", family: "openai", via: "unlike", pinned: true }]);
  });

  test("inherit-parent reads the parent's own launch flags", () => {
    expect(resolve(role("general"), "single", noFlags, c, claudeParent, null))
      .toEqual([{ cli: "claude", model: "opus", effort: "high", family: "anthropic", via: "role", pinned: false }]);
  });

  test("inherit-parent with a hand-started parent passes no model or effort", () => {
    expect(resolve(role("general"), "single", noFlags, c, { cli: "codex", argv: ["codex", "--no-daemon"] }, null))
      .toEqual([{ cli: "codex", model: null, effort: null, family: "openai", via: "role", pinned: false }]);
  });

  test("inherit-parent needs the parent's CLI", () => {
    expect(() => resolve(role("general"), "single", noFlags, c, { cli: null, argv: [] }, null)).toThrow(/cannot tell which CLI/);
  });

  test("a role with no line falls to general", () => {
    const seats = resolve(role("arena runners"), "panel", noFlags, cfg(`[roles]\ngeneral = "pi:anthropic/claude-sonnet medium"`), claudeParent, null);
    expect(seats).toEqual([{ cli: "pi", model: "anthropic/claude-sonnet", effort: "medium", family: "anthropic", via: "role", pinned: true }]);
  });

  test("--effort moves a seat that names no effort, leaves a pinned one, and never changes the CLI or the model", () => {
    const [up] = resolve(role("how explorer"), "single", { ...noFlags, effort: { step: 1 } }, c, claudeParent, null);
    expect(up).toEqual({ cli: "pi", model: "openai-codex/gpt-6.1-sol", effort: "high", family: "openai", via: "role", pinned: true });
    const [inh] = resolve(role("general"), "single", { ...noFlags, effort: { step: 9 } }, c, claudeParent, null);
    expect(inh).toEqual({ cli: "claude", model: "opus", effort: "max", family: "anthropic", via: "role", pinned: false });
    const [lvl] = resolve(role("fast"), "single", { ...noFlags, effort: { level: "off" } }, c, claudeParent, null);
    expect(lvl).toEqual({ cli: "claude", model: "haiku", effort: "low", family: "anthropic", via: "role", pinned: true });
  });

  test("the fallback chain resolves in order", () => {
    expect(resolve("fallback" as RoleName, "chain", noFlags, c, claudeParent, null).map((s) => `${s.cli} ${s.via}`)).toEqual(["codex fallback", "claude fallback"]);
  });
});
