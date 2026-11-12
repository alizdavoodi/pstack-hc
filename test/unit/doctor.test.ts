import { beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseOmpModels } from "../../src/cli/omp.ts";
import { parsePiModels, PI_LEVELS } from "../../src/cli/pi.ts";
import { draftConfig } from "../../src/doctor.ts";
import { parseConfig } from "../../src/config.ts";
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
    expect(written, "pi's listed model is kept").toContain(`"how explorer"           = "pi:openai-codex/gpt-6.1-sol high"`);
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
    expect(r.out).toContain(`ok    seat "pi:openai-codex/gpt-6.1-sol high" (how explorer): listed by pi`);
    expect(r.out).toMatch(/^ {2}how explorer +single {2}pi:openai-codex\/gpt-6\.1-sol high$/m);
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
    expect(r.out).toContain(`FAIL  seat "pi:openai-codex/gpt-nope high" (how explorer): pi lists no model "openai-codex/gpt-nope"`);
    expect(r.out).toContain(`warn  skills ${join(home, ".claude/skills")}: 1 names are not pstack-hc's and shadow pstack's: tdd`);
  });

  test("fails a seat that spawn would refuse under the config, like a missing model", () => {
    const base = readFileSync(configFile, "utf8").replace("pi:openai-codex/gpt-nope high", "omp:a/m low");
    writeFileSync(configFile, base);
    const auto = run("doctor");
    expect(auto.code).toBe(1);
    expect(auto.out).toContain(`FAIL  seat "omp:a/m low" (how explorer): spawn refuses it: omp asks before every shell command unless approvals = "full"`);
    writeFileSync(configFile, base.replace(/^approvals = "auto"/m, `approvals = "full"`));
    expect(run("doctor").out, "under full the seat is only checked against the catalog").toContain(`ok    seat "omp:a/m low" (how explorer): listed by omp`);
  });
});

test("the setup template is the design's config block and says an omp seat needs full", () => {
  const block = /### The whole config file\n\n```toml\n([\s\S]*?)```/.exec(readFileSync(join(ROOT, "DESIGN.md"), "utf8"))![1];
  expect(draftConfig(() => true)).toBe(block!);
  expect(block).toContain(`approvals = "auto"     # nobody clicks for a child: auto | full. An omp seat needs full\n`);
});

test("the drafted config with every seat kept is the design's example and parses", () => {
  const all = draftConfig(() => true);
  expect(all).toContain(`"architect runners"      = ["claude:opus xhigh", "claude:fable xhigh"]`);
  const rf = JSON.parse(readFileSync(join(tree, "pstack/roles.json"), "utf8"));
  expect(parseConfig(all, rf).roles.size).toBe(20);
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
