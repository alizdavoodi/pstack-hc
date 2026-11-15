import { beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseOmpModels } from "../../src/cli/omp.ts";
import { parsePiModels, PI_LEVELS } from "../../src/cli/pi.ts";
import { doctor, draftConfig } from "../../src/doctor.ts";
import { PROFILES } from "../../src/cli/index.ts";
import type { CliProfile } from "../../src/cli/index.ts";
import { PORT_ROLES } from "../../src/roles.ts";

const ROOT = join(import.meta.dir, "../..");
const root = mkdtempSync(join(tmpdir(), "pstack-hc-doctor-"));
const home = join(root, "home");
const xdg = join(root, "xdg");
const bin = join(root, "bin");
const tree = join(root, "share/pstack-hc");
const configFile = join(xdg, "pstack-hc/config.toml");

function run(cmd: "setup" | "doctor") {
  const env = { HOME: home, XDG_CONFIG_HOME: xdg, PSTACK_HC_TREE: tree, PATH: `${bin}:${dirname(process.execPath)}:/bin:/usr/bin` };
  const p = Bun.spawnSync([process.execPath, join(ROOT, "src/main.ts"), cmd], { env });
  return { code: p.exitCode, out: p.stdout.toString() + p.stderr.toString() };
}

beforeAll(() => {
  // A tree whose roles are exactly the template's, so the drafted config parses against it.
  const roles = (Bun.TOML.parse(draftConfig(() => true)) as { roles: Record<string, unknown> }).roles;
  const rf = Object.entries(roles).filter(([n]) => !(n in PORT_ROLES)).map(([name, v]) => ({
    name, kind: name === "arena cross-judge pool" ? "pool" : Array.isArray(v) ? "panel" : "single", default: "x",
  }));
  for (const s of ["how", "tdd"]) mkdirSync(join(tree, "pstack/skills", s), { recursive: true });
  writeFileSync(join(tree, "pstack/roles.json"), JSON.stringify({ roles: rf }));
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "pi"), "#!/bin/sh\nprintf 'provider model context max-out thinking images\\nopenai-codex gpt-6.1-sol 500K 128K yes yes\\n'\n");
  chmodSync(join(bin, "pi"), 0o755);
  writeFileSync(join(bin, "omp"), `#!/bin/sh\nprintf %s '{"models":[{"selector":"a/m","kind":"chat","thinking":["low"]}]}'\n`);
  chmodSync(join(bin, "omp"), 0o755);
  mkdirSync(join(home, ".agents/skills"), { recursive: true });
  symlinkSync(join(tree, "pstack/skills/how"), join(home, ".agents/skills/how"));
});

describe("setup", () => {
  test("writes the config once from the CLIs on PATH and refuses the second time", () => {
    const first = run("setup");
    expect(first.code, first.out).toBe(0);
    const written = readFileSync(configFile, "utf8");
    expect(written, "pi's listed model is kept").toContain(`"swarm workers"          = "pi:openai-codex/gpt-6.1-sol high"`);
    expect(written, "a seat whose CLI is missing becomes inherit-parent").toContain(`"judgment and prose"     = "inherit-parent"`);
    expect(written, "a panel keeps no missing seat").toContain(`"arena runners"          = "inherit-parent"`);
    expect(written).toContain(`fallback = ["inherit-parent"]`);

    writeFileSync(configFile, written + "# operator edit\n");
    const second = run("setup");
    expect(second.code).toBe(1);
    expect(second.out).toContain("exists and was not changed");
    expect(readFileSync(configFile, "utf8"), "the existing file is untouched").toEndWith("# operator edit\n");
  });
});

describe("doctor", () => {
  test("a clean machine reports no conflict, no collision and the role table", () => {
    const r = run("doctor");
    expect(r.out).toContain("ok    conflicts: none");
    expect(r.out, "a link into a pstack-hc tree is ours").toContain(`ok    skills ${join(home, ".agents/skills")}: no name collides with pstack`);
    expect(r.out).toContain(`ok    seat "pi:openai-codex/gpt-6.1-sol high" (swarm workers): listed by pi`);
    expect(r.out).toMatch(/^ {2}swarm workers +single {2}pi:openai-codex\/gpt-6\.1-sol high$/m);
    expect(r.out, "outside hc the caller is flagged").toContain("FAIL  hc: not inside an hc terminal");
  });

  test("flags a planted conflict, bad seat and collision", () => {
    mkdirSync(join(home, ".claude/rules"), { recursive: true });
    writeFileSync(join(home, ".claude/rules/pstack-models.md"), "x");
    writeFileSync(join(home, ".claude/settings.json"), JSON.stringify({ enabledPlugins: { "pstack@cursor-plugins": true } }));
    mkdirSync(join(home, ".claude/skills/tdd"), { recursive: true });
    writeFileSync(configFile, readFileSync(configFile, "utf8").replace("gpt-6.1-sol high", "gpt-nope high"));

    const r = run("doctor");
    expect(r.code).toBe(1);
    expect(r.out).toContain(`FAIL  conflict: ${join(home, ".claude/rules/pstack-models.md")} exists`);
    expect(r.out).toContain("FAIL  conflict: the upstream Claude plugin pstack@cursor-plugins is enabled");
    expect(r.out).toContain(`FAIL  seat "pi:openai-codex/gpt-nope high" (swarm workers): pi lists no model "openai-codex/gpt-nope"`);
    expect(r.out).toContain(`warn  skills ${join(home, ".claude/skills")}: 1 names are not pstack-hc's and shadow pstack's: tdd`);
  });

  test("passes an omp seat under auto, and fails a seat its profile refuses under the config", async () => {
    writeFileSync(configFile, readFileSync(configFile, "utf8").replace("pi:openai-codex/gpt-nope high", "omp:a/m low"));
    expect(run("doctor").out, "an omp child asks before shell commands, so auto is fine").toContain(`ok    seat "omp:a/m low" (swarm workers): listed by omp`);
    // No CLI refuses on the config alone any more, so the check is proven with a stubbed refusal, in process.
    const saved = { refuse: PROFILES.omp.refuse, PATH: process.env.PATH, HOME: process.env.HOME };
    (PROFILES.omp as { refuse: CliProfile["refuse"] }).refuse = (o) => (o.approvals === "auto" ? "stub refusal" : null);
    process.env.PATH = `${bin}:/bin:/usr/bin`;
    process.env.HOME = home;
    try {
      const r = await doctor({ HOME: home, XDG_CONFIG_HOME: xdg, PSTACK_HC_TREE: tree, PATH: process.env.PATH });
      expect(r.code).toBe(1);
      expect(r.text).toContain(`FAIL  seat "omp:a/m low" (swarm workers): spawn refuses it: stub refusal`);
    } finally {
      (PROFILES.omp as { refuse: CliProfile["refuse"] }).refuse = saved.refuse;
      process.env.PATH = saved.PATH;
      process.env.HOME = saved.HOME;
    }
  });
});

test("the setup template is the design's config block and says an omp child asks under auto", () => {
  const block = /### The whole config file\n\n```toml\n([\s\S]*?)```/.exec(readFileSync(join(ROOT, "DESIGN.md"), "utf8"))![1];
  expect(draftConfig(() => true)).toBe(block!);
  expect(block).toContain(`approvals = "auto"     # nobody clicks for a child: auto | full. Under auto an omp child asks before each shell command\n`);
});

test("catalog parsers read pi's table and omp's JSON", () => {
  const pi = parsePiModels("provider model context max-out thinking images\nopenai-codex gpt-6.1-sol 500K 128K yes yes\namazon nova 1M 10K no yes\n");
  expect([...pi]).toEqual([["openai-codex/gpt-6.1-sol", PI_LEVELS], ["amazon/nova", []]]);
  const omp = parseOmpModels(JSON.stringify({ models: [
    { selector: "anthropic/claude-opus-5-5", kind: "chat", thinking: ["low", "high", "bogus"] },
    { selector: "a/embed", kind: "embedding", thinking: null },
    { selector: "a/plain", kind: "chat", thinking: null },
  ] }));
  expect([...omp]).toEqual([["anthropic/claude-opus-5-5", ["low", "high"]], ["a/plain", []]]);
});

test("doctor accepts an omp test-writer seat and refuses an unmeasured CLI, including inheritance from general", () => {
  for (const roles of ['"test writer" = "codex:a/m low"', 'general = "codex:a/m low"\n"test writer" = "inherit-parent"', 'general = "codex:a/m low"']) {
    writeFileSync(configFile, `[roles]\n${roles}\n`);
    const out = run("doctor").out;
    expect(out).toContain("FAIL  test writer:");
    if (!roles.includes("inherit-parent")) expect(out).toContain("cannot carry a blind test writer");
  }
  writeFileSync(configFile, `[roles]\n"test writer" = "omp:a/m low"\n`);
  expect(run("doctor").out).toContain("ok    test writer: omp carries blind launches");
});
