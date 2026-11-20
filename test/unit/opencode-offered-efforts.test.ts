import { describe, expect, test } from "bun:test";
import { PROFILES } from "../../src/cli/index.ts";
import { parseConfig } from "../../src/config.ts";
import type { Config } from "../../src/config.ts";
import { parseRole, parseRolesFile, resolve } from "../../src/roles.ts";
import type { EffortFlag, Level, Offered, ParentSeat, ResolvedSeat, RoleKind } from "../../src/roles.ts";

const rf = parseRolesFile(await Bun.file(`${import.meta.dir}/fixtures/core/roles.json`).json());
const glm = "ollama-cloud/glm-5.3";
const ladder: readonly Level[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const glmLevels: readonly Level[] = ["low", "high", "max"];
const parent: ParentSeat = { cli: "claude", argv: ["claude", "--model", "opus"] };
const offered: Offered = (cli, model) => cli === "opencode" && model === glm ? glmLevels : null;

function config(lines: string, budget: Config["budget"] = "large") {
  return parseConfig(`budget = "${budget}"\n[roles]\n${lines}`, rf);
}

function seats(
  cfg: Config,
  options: {
    effort?: EffortFlag | null;
    offered?: Offered;
    role?: string;
    kind?: RoleKind;
    parent?: ParentSeat;
    seat?: string;
  } = {},
): readonly ResolvedSeat[] {
  return resolve(
    parseRole(options.role ?? "general", rf),
    options.kind ?? "single",
    { seat: options.seat ?? null, unlike: false, effort: options.effort ?? null },
    cfg, options.parent ?? parent, null, options.offered,
  );
}

function effortAndPin(result: readonly ResolvedSeat[]) {
  return result.map(({ effort, pinned }) => ({ effort, pinned }));
}

function withoutEffort(result: readonly ResolvedSeat[]) {
  return result.map(({ effort: _effort, ...rest }) => rest);
}

function inherited(model: string): ParentSeat {
  return {
    cli: "opencode",
    argv: ["env", `OPENCODE_CONFIG_CONTENT=${JSON.stringify({ agents: { build: { model } } })}`, "opencode", "--standalone"],
  };
}

describe("resolve with model-offered efforts", () => {
  test.each([
    { name: "no flag", effort: null },
    { name: "positive step", effort: { step: 2 } },
    { name: "absolute off", effort: { level: "off" } },
  ] satisfies { name: string; effort: EffortFlag | null }[])("a written xhigh is clamped but stays pinned with $name", ({ effort }) => {
    const cfg = config(`general = "opencode:${glm} xhigh"`);
    expect(effortAndPin(seats(cfg, { offered, effort }))).toEqual([{ effort: "high", pinned: true }]);
  });

  test.each([
    ["unlimited", "max"],
    ["large", "high"],
    ["medium", "high"],
    ["small", "low"],
  ] as const)("an open seat clamps budget %s to %s without pinning", (budget, expected) => {
    const cfg = config(`general = "opencode:${glm}"`, budget);
    expect(effortAndPin(seats(cfg, { offered }))).toEqual([{ effort: expected, pinned: false }]);
  });

  test.each([
    { name: "step -1", effort: { step: -1 }, expected: "high" },
    { name: "absolute medium", effort: { level: "medium" }, expected: "low" },
    { name: "absolute off", effort: { level: "off" }, expected: "low" },
  ] satisfies { name: string; effort: EffortFlag; expected: Level }[])("an open large-budget seat moves before clamping: $name", ({ effort, expected }) => {
    const cfg = config(`general = "opencode:${glm}"`);
    expect(effortAndPin(seats(cfg, { offered, effort }))).toEqual([{ effort: expected, pinned: false }]);
  });

  test.each([
    ["off", "low"], ["minimal", "low"], ["low", "low"], ["medium", "low"],
    ["high", "high"], ["xhigh", "high"], ["max", "max"],
  ] as const)("clamps requested %s by the ladder, not the offered array order", (level, expected) => {
    const unordered: Offered = () => ["max", "low", "high"];
    const cfg = config(`general = "opencode:${glm}"`);
    expect(effortAndPin(seats(cfg, { offered: unordered, effort: { level } })))
      .toEqual([{ effort: expected, pinned: false }]);
  });

  test.each([
    { written: "", pinned: false, effort: null },
    { written: "", pinned: false, effort: { level: "max" } },
    { written: " xhigh", pinned: true, effort: null },
    { written: " xhigh", pinned: true, effort: { step: 2 } },
  ] satisfies { written: string; pinned: boolean; effort: EffortFlag | null }[])("an empty offer yields null: written='$written', flag=$effort", ({ written, pinned, effort }) => {
    const cfg = config(`general = "opencode:${glm}${written}"`);
    expect(effortAndPin(seats(cfg, { offered: () => [], effort }))).toEqual([{ effort: null, pinned }]);
  });

  test("null offers preserve the profile fallback and the omitted-seventh-argument result", () => {
    const cfg = config(`general = "opencode:${glm}"`);
    const baseline = resolve(parseRole("general", rf), "single", { seat: null, unlike: false, effort: null }, cfg, parent, null);
    expect(effortAndPin(baseline)).toEqual([{ effort: "xhigh", pinned: false }]);
    expect(seats(cfg, { offered: () => null })).toEqual(baseline);
  });

  test("an unknown model retains its profile ladder even beside a known model", () => {
    const cfg = config(`"arena runners" = ["opencode:${glm} xhigh", "opencode:other/unknown xhigh"]`);
    const result = seats(cfg, { offered, role: "arena runners", kind: "panel" });
    expect(result.map(({ model, effort }) => ({ model, effort }))).toEqual([
      { model: glm, effort: "high" }, { model: "other/unknown", effort: "xhigh" },
    ]);
  });

  test.each([
    { name: "inherited xhigh", model: `${glm}#xhigh`, effort: null, expected: "high" },
    { name: "inherited no effort", model: glm, effort: null, expected: null },
    { name: "inherited no effort plus -1", model: glm, effort: { step: -1 }, expected: "high" },
  ] satisfies { name: string; model: string; effort: EffortFlag | null; expected: Level | null }[])("$name is clamped without pinning", ({ model, effort, expected }) => {
    const cfg = config('general = "inherit-parent"');
    const options = { parent: inherited(model), effort };
    const result = seats(cfg, { ...options, offered });
    expect(result[0]?.model).toBe(glm);
    expect(effortAndPin(result)).toEqual([{ effort: expected, pinned: false }]);
    expect(withoutEffort(result)).toEqual(withoutEffort(seats(cfg, options)));
  });

  test.each([
    { role: "arena runners", kind: "panel", line: '"arena runners"' },
    { role: "fallback", kind: "chain", line: "fallback" },
  ] satisfies { role: string; kind: RoleKind; line: string }[])("every $kind seat uses its own CLI and model", ({ role, kind, line }) => {
    const cfg = config(`${line} = ["opencode:${glm} xhigh", "claude:opus xhigh"]`);
    const calls: { cli: string; model: string | null }[] = [];
    const recording: Offered = (cli, model) => {
      calls.push({ cli, model });
      return offered(cli, model);
    };
    const result = seats(cfg, { role, kind, offered: recording });
    expect(result.map(({ cli, model, effort, pinned }) => ({ cli, model, effort, pinned }))).toEqual([
      { cli: "opencode", model: glm, effort: "high", pinned: true },
      { cli: "claude", model: "opus", effort: "xhigh", pinned: true },
    ]);
    expect(calls).toContainEqual({ cli: "opencode", model: glm });
    expect(calls).toContainEqual({ cli: "claude", model: "opus" });
    expect(withoutEffort(result)).toEqual(withoutEffort(seats(cfg, { role, kind })));
  });

  test("a pool pick is clamped and preserves every non-effort field", () => {
    const cfg = config(`"arena cross-judge pool" = ["opencode:${glm} xhigh"]`);
    const options = { role: "arena cross-judge pool", kind: "pool" as const };
    const result = seats(cfg, { ...options, offered });
    expect(effortAndPin(result)).toEqual([{ effort: "high", pinned: true }]);
    expect(withoutEffort(result)).toEqual(withoutEffort(seats(cfg, options)));
  });

  test.each(["", " xhigh"])("an explicit seat override preserves its metadata: effort suffix '%s'", (written) => {
    const cfg = config('general = "claude:opus high"');
    const options = { seat: `opencode:${glm}${written}` };
    const result = seats(cfg, { ...options, offered });
    expect(effortAndPin(result)).toEqual([{ effort: "high", pinned: written !== "" }]);
    expect(withoutEffort(result)).toEqual(withoutEffort(seats(cfg, options)));
  });

  test("offered is honored for a CLI without liveEfforts too", () => {
    const cfg = config('general = "claude:opus xhigh"');
    const calls: { cli: string; model: string | null }[] = [];
    const claudeOffer: Offered = (cli, model) => {
      calls.push({ cli, model });
      return cli === "claude" && model === "opus" ? ["low"] : null;
    };
    const result = seats(cfg, { offered: claudeOffer });
    expect(calls).toContainEqual({ cli: "claude", model: "opus" });
    expect(effortAndPin(result)).toEqual([{ effort: "low", pinned: true }]);
    expect(withoutEffort(result)).toEqual(withoutEffort(seats(cfg)));
  });
});

describe("live-effort profile declarations", () => {
  test("opencode and agy declare liveEfforts", () => {
    expect(PROFILES.opencode.liveEfforts).toBe(true);
    expect(PROFILES.agy.liveEfforts).toBe(true);
    for (const cli of ["claude", "codex", "pi", "omp"] as const) {
      expect("liveEfforts" in PROFILES[cli]).toBe(false);
    }
  });

  test.each([glm, "unknown/model", null])("opencode retains the whole fallback ladder for %s", (model) => {
    expect(PROFILES.opencode.efforts(model)).toEqual(ladder);
  });
});
