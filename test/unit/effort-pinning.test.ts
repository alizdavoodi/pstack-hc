import { describe, expect, test } from "bun:test";
import { parseConfig } from "../../src/config.ts";
import type { Config } from "../../src/config.ts";
import { parseRole, parseRolesFile, resolve } from "../../src/roles.ts";
import type { EffortFlag, Level, ParentSeat, ResolvedSeat, RoleKind } from "../../src/roles.ts";

const rf = parseRolesFile(await Bun.file(`${import.meta.dir}/fixtures/core/roles.json`).json());
const parent: ParentSeat = { cli: "claude", argv: ["claude", "--model", "opus", "--effort", "high"] };
const parentWithoutEffort: ParentSeat = { cli: "claude", argv: ["claude", "--model", "opus"] };
const levels: Level[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const budgetCases = [
  ["unlimited", "max"],
  ["large", "xhigh"],
  ["medium", "high"],
  ["small", "medium"],
] as const;
// Expected outputs for requests off, minimal, low, medium, high, xhigh, max.
// These tables encode the corrected spec's per-CLI capabilities directly.
const models: { model: string; expectedLevels: readonly Level[] }[] = [
  {
    model: "claude:claude-opus-5-5",
    expectedLevels: ["low", "low", "low", "medium", "high", "xhigh", "max"],
  },
  {
    model: "codex:gpt-6.1-sol",
    expectedLevels: ["minimal", "minimal", "low", "medium", "high", "xhigh", "xhigh"],
  },
  { model: "pi:anthropic/claude-sonnet", expectedLevels: levels },
  { model: "omp:anthropic/claude-opus-5-5", expectedLevels: levels },
];
const effortCases: { name: string; effort: EffortFlag | null }[] = [
  { name: "no flag", effort: null },
  { name: "+1", effort: { step: 1 } },
  { name: "-2", effort: { step: -2 } },
  { name: "+9", effort: { step: 9 } },
  { name: "-9", effort: { step: -9 } },
  { name: "zero step", effort: { step: 0 } },
  ...levels.map((level) => ({ name: level, effort: { level } })),
];

function config(lines: string, budget: Config["budget"] = "large"): Config {
  return parseConfig(`budget = "${budget}"\n[roles]\n${lines}`, rf);
}

function seats(
  cfg: Config,
  effort: EffortFlag | null = null,
  options: {
    role?: string;
    kind?: RoleKind;
    seat?: string;
    unlike?: boolean;
    parent?: ParentSeat;
    avoid?: string;
  } = {},
): readonly ResolvedSeat[] {
  return resolve(
    parseRole(options.role ?? "general", rf),
    options.kind ?? "single",
    { seat: options.seat ?? null, unlike: options.unlike ?? false, effort },
    cfg,
    options.parent ?? parent,
    options.avoid ?? null,
  );
}

function effortAndPin(result: readonly ResolvedSeat[]) {
  return result.map(({ effort, pinned }) => ({ effort, pinned }));
}

function identity(result: readonly ResolvedSeat[]) {
  return result.map(({ cli, model, family }) => ({ cli, model, family }));
}

describe("written efforts are pinned", () => {
  test.each(effortCases)("explicit medium ignores $name and preserves identity", ({ effort }) => {
    const cfg = config('general = "claude:claude-opus-5-5 medium"');
    const result = seats(cfg, effort);
    expect(effortAndPin(result)).toEqual([{ effort: "medium", pinned: true }]);
    expect(identity(result)).toEqual(identity(seats(cfg)));
  });

  for (const { model, expectedLevels } of models) {
    test.each(levels)(`${model} pins explicit %s after CLI normalization`, (level) => {
      const cfg = config(`general = "${model} ${level}"`);
      const expected = expectedLevels[levels.indexOf(level)]!;
      for (const { effort } of effortCases) {
        const result = seats(cfg, effort);
        expect(effortAndPin(result)).toEqual([{ effort: expected, pinned: true }]);
        expect(identity(result)).toEqual(identity(seats(cfg)));
      }
    });
  }

  test.each(budgetCases)("a written medium overrides budget %s (%s)", (budget) => {
    const cfg = config('general = "claude:claude-opus-5-5 medium"', budget);
    expect(effortAndPin(seats(cfg, { level: "max" })))
      .toEqual([{ effort: "medium", pinned: true }]);
  });

  test("a missing role inherits the general seat's pin", () => {
    const cfg = config('general = "pi:anthropic/claude-sonnet medium"');
    const options = { role: "arena runners", kind: "panel" as const };
    const result = seats(cfg, { step: 1 }, options);
    expect(effortAndPin(result)).toEqual([{ effort: "medium", pinned: true }]);
    expect(identity(result)).toEqual(identity(seats(cfg, null, options)));
  });

  test("a panel resolves pinned and open seats independently", () => {
    const cfg = config('"arena runners" = ["claude:opus xhigh", "codex:gpt-6.1-sol"]');
    const options = { role: "arena runners", kind: "panel" as const };
    const result = seats(cfg, { step: -1 }, options);
    expect(effortAndPin(result)).toEqual([
      { effort: "xhigh", pinned: true },
      { effort: "high", pinned: false },
    ]);
    expect(identity(result)).toEqual(identity(seats(cfg, null, options)));
  });

  test("an explicit --seat effort stays pinned despite a positive step", () => {
    const cfg = config('general = "codex:gpt-6.1-sol"');
    const options = { seat: "omp:anthropic/claude-opus-5-5 low" };
    const result = seats(cfg, { step: 2 }, options);
    expect(effortAndPin(result)).toEqual([{ effort: "low", pinned: true }]);
    expect(result[0]!.cli).toBe("omp");
    expect(result[0]!.model).toBe("anthropic/claude-opus-5-5");
    expect(identity(result)).toEqual(identity(seats(cfg, null, options)));
  });

  test.each([false, true])("a pool pick retains its pin with unlike=%s", (unlike) => {
    const cfg = config('"arena cross-judge pool" = ["claude:opus xhigh", "codex:gpt-6.1-sol high"]');
    const options = { role: "arena cross-judge pool", kind: "pool" as const, unlike, avoid: "anthropic" };
    const result = seats(cfg, { step: 1 }, options);
    expect(effortAndPin(result)).toEqual([{ effort: "high", pinned: true }]);
    expect(result[0]!.cli).toBe("codex");
    expect(result[0]!.model).toBe("gpt-6.1-sol");
    expect(identity(result)).toEqual(identity(seats(cfg, null, options)));
  });

  test("a fallback chain retains each entry's independent pin", () => {
    const cfg = config('fallback = ["codex:gpt-6.1-sol high", "claude:opus"]');
    const options = { role: "fallback", kind: "chain" as const };
    const result = seats(cfg, { step: -1 }, options);
    expect(effortAndPin(result)).toEqual([
      { effort: "high", pinned: true },
      { effort: "high", pinned: false },
    ]);
    expect(result.map(({ cli }) => cli)).toEqual(["codex", "claude"]);
    expect(identity(result)).toEqual(identity(seats(cfg, null, options)));
  });
});

describe("open efforts move without becoming pinned", () => {
  const openCases: { name: string; effort: EffortFlag | null; expected: Level }[] = [
    { name: "no flag", effort: null, expected: "xhigh" },
    { name: "-1", effort: { step: -1 }, expected: "high" },
    { name: "+1", effort: { step: 1 }, expected: "max" },
    { name: "absolute low", effort: { level: "low" }, expected: "low" },
  ];
  test.each(openCases)("an open role uses budget large with $name", ({ effort, expected }) => {
    const cfg = config('"judgment and prose" = "claude:opus"');
    const options = { role: "judgment and prose" };
    const result = seats(cfg, effort, options);
    expect(effortAndPin(result)).toEqual([{ effort: expected, pinned: false }]);
    expect(identity(result)).toEqual(identity(seats(cfg, null, options)));
  });

  for (const { model, expectedLevels } of models) {
    test.each(budgetCases)(`${model} normalizes budget %s (%s) without an effort`, (budget, budgetLevel) => {
      const cfg = config(`general = "${model}"`, budget);
      const expected = expectedLevels[levels.indexOf(budgetLevel)]!;
      expect(effortAndPin(seats(cfg))).toEqual([{ effort: expected, pinned: false }]);
    });

    test.each(levels)(`${model} normalizes absolute effort %s without pinning`, (level) => {
      const cfg = config(`general = "${model}"`);
      const result = seats(cfg, { level });
      const expected = expectedLevels[levels.indexOf(level)]!;
      expect(effortAndPin(result)).toEqual([{ effort: expected, pinned: false }]);
      expect(identity(result)).toEqual(identity(seats(cfg)));
    });
  }

  test.each([
    [-9, "off"],
    [9, "max"],
  ] as const)("a step of %s clamps an open pi small-budget seat to %s", (step, expected) => {
    const cfg = config('general = "pi:anthropic/claude-sonnet"', "small");
    expect(effortAndPin(seats(cfg, { step }))).toEqual([{ effort: expected, pinned: false }]);
  });

  test("a large negative step on claude stops at its lowest offered level", () => {
    const cfg = config('general = "claude:opus"', "small");
    expect(effortAndPin(seats(cfg, { step: -9 }))).toEqual([{ effort: "low", pinned: false }]);
  });

  test.each(levels)("open pi steps traverse the ladder to %s", (expected) => {
    const cfg = config('general = "pi:anthropic/claude-sonnet"', "small");
    const step = levels.indexOf(expected) - levels.indexOf("medium");
    expect(effortAndPin(seats(cfg, { step }))).toEqual([{ effort: expected, pinned: false }]);
  });
});

describe("inherited efforts remain open", () => {
  for (const [name, lines] of [
    ["explicit inherit-parent", 'general = "inherit-parent"'],
    ["no role or general line", ""],
  ] as const) {
    const inheritedCases: {
      name: string;
      parent: ParentSeat;
      effort: EffortFlag | null;
      expected: Level | null;
    }[] = [
      { name: "parent high, no flag", parent, effort: null, expected: "high" },
      { name: "parent high, +1", parent, effort: { step: 1 }, expected: "xhigh" },
      { name: "no parent effort, no flag", parent: parentWithoutEffort, effort: null, expected: null },
      { name: "no parent effort, -1", parent: parentWithoutEffort, effort: { step: -1 }, expected: "high" },
    ];
    test.each(inheritedCases)(`${name}: $name`, ({ parent: callingParent, effort, expected }) => {
      const cfg = config(lines);
      const options = { role: "judgment and prose", parent: callingParent };
      const result = seats(cfg, effort, options);
      expect(effortAndPin(result)).toEqual([{ effort: expected, pinned: false }]);
      expect(identity(result)).toEqual(identity(seats(cfg, null, options)));
    });
  }
});
