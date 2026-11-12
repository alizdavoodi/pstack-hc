import { beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { childDir, parseChildName, readLaunch, runDir, sealBlind, spawnCommand } from "../../src/child.ts";
import { hc } from "../../src/hc.ts";
import { collectCommand, context, pass, wait } from "../../src/wait.ts";
import { CONFIG, spawnFlags, useCore } from "./harness.ts";

const core = useCore();
let repo: string;
let taskPath: string;
beforeAll(() => {
  core().config(CONFIG + '\n"test writer" = "pi:openai-codex/gpt-6.1-sol high"\n');
  repo = join(core().root, "repo");
  mkdirSync(repo);
  process.chdir(repo);
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(["git", "-c", "commit.gpgsign=false", ...args]);
    if (r.exitCode) throw new Error(r.stderr.toString());
  };
  git("init", "-q"); git("config", "user.name", "Test"); git("config", "user.email", "test@example.com");
  writeFileSync("spec.md", "Returns the sum.\n");
  writeFileSync("api.d.ts", "export declare function add(a: number, b: number): number;\n");
  writeFileSync("example.ts", "test example\n");
  git("add", "."); git("commit", "-qm", "fixture");
  taskPath = join(repo, "task.json");
  writeFileSync(taskPath, JSON.stringify({ version: 1, base: "HEAD", spec: "spec.md", dest: "test/unit",
    context: { declarations: ["api.d.ts"], examples: ["example.ts"], support: [], docs: [] } }));
});

async function launch(stem: string) {
  const name = parseChildName(`${stem}-1-${core().parent}`);
  const dir = childDir(runDir(process.env, await hc.self()), name);
  const out = await spawnCommand(spawnFlags("test writer", [taskPath], { name: stem }), process.env);
  expect(out.code, out.text).toBe(0);
  const terminal = (await hc.get(name))!;
  return { name, dir, terminal };
}

/** Waits for a turn after `after` to end. */
const ended = async (name: string, after = 0) => {
  for (let i = 0; i < 120; i++) {
    const t = await hc.get(parseChildName(name));
    if (t && t.turn > after && ["idle", "done"].includes(t.status?.state ?? "")) return;
    await Bun.sleep(100);
  }
  throw new Error("fake writer did not end its turn");
};

test("collect records an ended blind writer, seals its files, and retains it", async () => {
  core().fake("pi", { m: "blind" });
  const { name, dir, terminal } = await launch("seal");
  await ended(name);
  const brief = readFileSync(join(dir, "capsule/.pstack/brief.md"), "utf8");
  expect(brief).toBe(readFileSync(join(dir, "brief.md"), "utf8"));
  expect(brief).toContain("Read the spec at \"spec.md\"");
  expect(brief).not.toContain('"context"');
  expect(core().log(terminal.address)).toContain(`${dir}/capsule/.pstack/brief.md`);
  // The watcher hand and the parent hand can both record the same done round.
  const ctx = await context(process.env);
  await Promise.all([pass(ctx, new Set([name]), new Set(), { parent: false, tool: true }),
    pass(ctx, new Set([name]), new Set(), { parent: false, tool: true })]);
  expect(existsSync(join(dir, "done-1.json"))).toBe(true);
  expect(existsSync(join(dir, "done-2.json"))).toBe(false);
  expect((await hc.get(terminal.address))?.live).toBe(true);
  const out = await collectCommand([name], process.env);
  expect(out.text).toContain("done DONE");
  expect(out.text).toContain(`sealed=${dir}/sealed (1 files)`);
  expect(out.text).toContain("retained");
  expect((await hc.get(terminal.address))?.live).toBe(true);
  const bytes = readFileSync(join(dir, "sealed/test/unit/add.test.ts"));
  const sealed = JSON.parse(readFileSync(join(dir, "sealed.json"), "utf8"));
  expect(sealed).toMatchObject({ dest: "test/unit", files: [{ path: "test/unit/add.test.ts", sha256: createHash("sha256").update(bytes).digest("hex") }] });
  expect(readFileSync(join(dir, "report.md"), "utf8")).toContain("Spec sentence");
  expect(existsSync(join(dir, "collected-1.json"))).toBe(true);
  const before = readFileSync(join(dir, "sealed.json"), "utf8");
  await sealBlind(await readLaunch(dir));
  expect(readFileSync(join(dir, "sealed.json"), "utf8")).toBe(before);
  expect((await collectCommand([], process.env)).text).toContain("nothing pending");
}, 60_000);

test("each turn that ends with a fresh report is a new round, found by a bare collect", async () => {
  // Turn 1 writes add, turn 2 adds sub, turn 3 deletes add. Every turn rewrites the report.
  core().fake("pi", { m: "run", sh: `u="$PSTACK_CAPSULE/test/unit"; mkdir -p "$u"
if [ ! -e "$u/add.test.ts" ]; then echo add > "$u/add.test.ts"
elif [ ! -e "$u/sub.test.ts" ]; then echo sub > "$u/sub.test.ts"
else rm "$u/add.test.ts"; fi
printf "| Test | Spec sentence |\\n" > "$PSTACK_CAPSULE/.pstack/report.md"` });
  const { name, dir, terminal } = await launch("rounds");
  await ended(name);
  const round = async (text: string) => {
    const turn = (await hc.get(terminal.address))!.turn;
    expect(await hc.send(terminal.address, text)).toBe("sent");
    await ended(name, turn);
    return (await collectCommand([], process.env)).text;
  };
  const first = await collectCommand([name], process.env);
  expect(first.text).toContain(`sealed=${dir}/sealed (1 files)`);
  expect(first.text).toContain("retained");
  const second = await round("Add a test for subtraction.");
  expect(second).toContain("round 2");
  expect(second).toContain(`sealed=${dir}/sealed (2 files)`);
  expect(JSON.parse(readFileSync(join(dir, "sealed.json"), "utf8")).files.map((f: { path: string }) => f.path))
    .toEqual(["test/unit/add.test.ts", "test/unit/sub.test.ts"]);
  expect(existsSync(join(dir, "collected-2.json"))).toBe(true);
  const third = await round("Drop the addition test.");
  expect(third).toContain("round 3");
  expect(third).toContain(`sealed=${dir}/sealed (1 files)`);
  expect(existsSync(join(dir, "sealed/test/unit/add.test.ts"))).toBe(false);
  expect(existsSync(join(dir, "sealed/test/unit/sub.test.ts"))).toBe(true);
}, 60_000);

test("a changed input and a forged manifest are ignored while new tests are sealed", async () => {
  core().fake("pi", { m: "blind" });
  const { name, dir } = await launch("tamper");
  await ended(name);
  writeFileSync(join(dir, "capsule/spec.md"), "forged spec");
  writeFileSync(join(dir, "capsule/.pstack/manifest.json"), '{"files":[]}');
  writeFileSync(join(dir, "capsule/outside.ts"), "outside dest");
  symlinkSync(taskPath, join(dir, "capsule/test/unit/link.test.ts"));
  const out = await collectCommand([name], process.env);
  expect(out.text).toContain("ignored: spec.md (changed input)");
  expect(out.text).toContain(".pstack/manifest.json (changed or deleted manifest)");
  expect(out.text).toContain("outside.ts");
  expect(existsSync(join(dir, "sealed/spec.md"))).toBe(false);
  expect(existsSync(join(dir, "sealed/outside.ts"))).toBe(false);
  expect(out.text).toContain("test/unit/link.test.ts");
  expect(existsSync(join(dir, "sealed/test/unit/link.test.ts"))).toBe(false);
  expect(JSON.parse(readFileSync(join(dir, "sealed.json"), "utf8")).files).toHaveLength(1);
}, 60_000);

test("an ended writer without a report gets only the blind nudge", async () => {
  core().fake("pi", { m: "ok" });
  const { name, terminal } = await launch("no-report");
  const out = await wait({ children: [name], any: false, timeoutS: 30 }, process.env);
  expect(core().log(terminal.address)).toContain("message: Write .pstack/report.md, then end your turn.");
  expect(core().log(terminal.address)).not.toContain("then run pstack-hc done");
  expect(out.text).toContain("failed stalled");
}, 60_000);

test("a retry rebuilds a new capsule from the pinned blobs", async () => {
  core().fake("pi", { m: "error", msg: "529 Overloaded" });
  const retryName = parseChildName(`retry-1r1-${core().parent}`);
  const retryDir = childDir(runDir(process.env, await hc.self()), retryName);
  core().fakeIn(retryDir, { m: "blind" });
  const { name, dir } = await launch("retry");
  writeFileSync(join(dir, "capsule/spec.md"), "old attempt changed its spec");
  const out = await wait({ children: [name], any: false, timeoutS: 40 }, process.env);
  expect(out.text).toContain(`respawned as ${retryName}`);
  expect(out.text).toContain(`sealed=${retryDir}/sealed (1 files)`);
  expect(readFileSync(join(retryDir, "capsule/spec.md"), "utf8")).toBe("Returns the sum.\n");
}, 60_000);

test("an account failure skips unconfined fallback seats", async () => {
  core().config(CONFIG.replace('fallback = ["codex:gpt-6.1-sol high"]', 'fallback = ["claude:haiku low"]') + '\n"test writer" = "pi:openai-codex/gpt-6.1-sol high"\n');
  core().fake("pi", { m: "error", msg: "401 Unauthorized" });
  const { name } = await launch("account");
  const out = await wait({ children: [name], any: false, timeoutS: 30 }, process.env);
  expect(out.text).toContain("failed account");
  expect(out.text).toContain("skipped claude:haiku low: cannot carry a blind test writer");
  expect(out.text).not.toContain("respawned as");
}, 60_000);
