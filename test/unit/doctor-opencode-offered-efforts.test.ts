import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dir, "../..");
const glm = "ollama-cloud/glm-5.3";
const coreRoles = readFileSync(join(import.meta.dir, "fixtures/core/roles.json"), "utf8");

type Model = { id: string; providerID: string; variants: { id: string }[] };

function catalog(levels: readonly string[]): Model[] {
  return [{ id: "glm-5.3", providerID: "ollama-cloud", variants: levels.map((id) => ({ id })) }];
}

// Exercise doctor's public command with isolated HOME, config, tree and CLI catalogs,
// following doctor.test.ts. Unrelated machine checks need not pass for these assertions.
function runDoctor(seat: string, models: Model[], budget = "large") {
  const root = mkdtempSync(join(tmpdir(), "pstack-hc-doctor-live-efforts-"));
  try {
    const home = join(root, "home");
    const xdg = join(root, "xdg");
    const bin = join(root, "bin");
    const tree = join(root, "share/pstack-hc");
    for (const dir of [home, bin, join(xdg, "pstack-hc"), join(tree, "pstack/skills/how"), join(tree, "pstack/skills/tdd")]) {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(join(tree, "pstack/roles.json"), coreRoles);
    writeFileSync(join(xdg, "pstack-hc/config.toml"), `budget = "${budget}"\n[roles]\ngeneral = "${seat}"\n`);
    writeFileSync(join(bin, "opencode"), `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify({ data: models })}'\n`, { mode: 0o755 });
    writeFileSync(join(bin, "omp"), `#!/bin/sh\nprintf '%s\\n' '{"models":[{"selector":"a/m","kind":"chat","thinking":["low","high","max"]}]}'\n`, { mode: 0o755 });
    const env = {
      HOME: home, XDG_CONFIG_HOME: xdg, PSTACK_HC_TREE: tree,
      PATH: `${bin}:${dirname(process.execPath)}:/bin:/usr/bin`,
    };
    const result = Bun.spawnSync([process.execPath, join(ROOT, "src/main.ts"), "doctor"], { env });
    return result.stdout.toString() + result.stderr.toString();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function seatLine(out: string, seat: string) {
  const lines = out.split(/\r?\n/).filter((line) => line.includes(`seat "${seat}" (`));
  expect(lines, out).toHaveLength(1);
  return lines[0]!;
}

describe("doctor checks live model efforts", () => {
  test("an open opencode seat warns about budget xhigh and the role table displays high", () => {
    const seat = `opencode:${glm}`;
    const out = runDoctor(seat, catalog(["low", "high", "max"]));
    const line = seatLine(out, seat);
    expect(line).toStartWith("warn  seat ");
    expect(line).toEndWith("the model offers low | high | max; xhigh becomes high");
    expect(out).toMatch(/^ {2}general +single {2}opencode:ollama-cloud\/glm-5\.3 high$/m);
  });

  test("a written effort is checked instead of the small budget's medium", () => {
    const seat = `opencode:${glm} xhigh`;
    const line = seatLine(runDoctor(seat, catalog(["low", "high", "max"]), "small"), seat);
    expect(line).toStartWith("warn  seat ");
    expect(line).toEndWith("the model offers low | high | max; xhigh becomes high");
  });

  test("a written offered level keeps the existing ok line", () => {
    const seat = `opencode:${glm} high`;
    const line = seatLine(runDoctor(seat, catalog(["low", "high", "max"])), seat);
    expect(line).toStartWith("ok    seat ");
    expect(line).toEndWith("listed by opencode");
  });

  test.each([
    ["unlimited", "max"],
    ["medium", "high"],
  ] as const)("an open seat whose %s budget asks for offered %s is ok", (budget) => {
    const seat = `opencode:${glm}`;
    const line = seatLine(runDoctor(seat, catalog(["low", "high", "max"]), budget), seat);
    expect(line).toStartWith("ok    seat ");
    expect(line).toEndWith("listed by opencode");
  });

  test("an open small-budget seat warns about medium becoming low", () => {
    const seat = `opencode:${glm}`;
    const line = seatLine(runDoctor(seat, catalog(["low", "high", "max"]), "small"), seat);
    expect(line).toStartWith("warn  seat ");
    expect(line).toEndWith("the model offers low | high | max; medium becomes low");
  });

  test.each(["", " xhigh"])("a catalog entry with no levels leaves effort out (suffix '%s')", (written) => {
    const seat = `opencode:${glm}${written}`;
    const out = runDoctor(seat, catalog([]));
    const line = seatLine(out, seat);
    expect(line).toStartWith("warn  seat ");
    expect(line).toEndWith("the model offers no effort; xhigh is left out");
  });

  test("warning lists catalog order while clamping by the effort ladder", () => {
    const seat = `opencode:${glm} xhigh`;
    const line = seatLine(runDoctor(seat, catalog(["max", "low", "high"])), seat);
    expect(line).toStartWith("warn  seat ");
    expect(line).toEndWith("the model offers max | low | high; xhigh becomes high");
  });

  test("the catalog's none variant satisfies an explicitly requested off", () => {
    const seat = `opencode:${glm} off`;
    const line = seatLine(runDoctor(seat, catalog(["none", "low"])), seat);
    expect(line).toStartWith("ok    seat ");
    expect(line).toEndWith("listed by opencode");
  });

  test("none is reported as off when it is the clamped effort", () => {
    const seat = `opencode:${glm} minimal`;
    const out = runDoctor(seat, catalog(["none", "high"]));
    const line = seatLine(out, seat);
    expect(line).toStartWith("warn  seat ");
    expect(line).toEndWith("the model offers off | high; minimal becomes off");
    expect(out).toMatch(/^ {2}general +single {2}opencode:ollama-cloud\/glm-5\.3 off$/m);
  });

  test("an unlisted model remains a model failure, not an effort warning", () => {
    const seat = `opencode:${glm} xhigh`;
    const line = seatLine(runDoctor(seat, [{ id: "other-model", providerID: "ollama-cloud", variants: [{ id: "high" }] }]), seat);
    expect(line).toStartWith("FAIL  seat ");
    expect(line).toEndWith(`opencode lists no model "${glm}"`);
  });
});

describe("doctor effort checks on a CLI without liveEfforts", () => {
  test("a written unsupported omp effort warns with the clamped level", () => {
    const seat = "omp:a/m xhigh";
    const line = seatLine(runDoctor(seat, []), seat);
    expect(line).toStartWith("warn  seat ");
    expect(line).toEndWith("the model offers low | high | max; xhigh becomes high");
  });

  test("an open omp seat gets no warning despite budget xhigh being absent", () => {
    const seat = "omp:a/m";
    const line = seatLine(runDoctor(seat, []), seat);
    expect(line).toStartWith("ok    seat ");
    expect(line).toEndWith("listed by omp");
  });
});
