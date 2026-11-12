import { beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { childDir, parseChildName, readLaunch, runDir, spawnCommand } from "../../src/child.ts";
import type { ChildName } from "../../src/child.ts";
import { hc, parseTerminal } from "../../src/hc.ts";
import { launchWords } from "../../src/roles.ts";
import { wait } from "../../src/wait.ts";
import { CONFIG, FINISH, hcCli, spawnFlags, useCore, writeBrief } from "./harness.ts";

const core = useCore();
beforeAll(() => {
  core().config(CONFIG);
  process.chdir(core().root);
});

const names = (text: string) => text.split("\n").filter((l) => !l.startsWith(" ")).map((l) => l.split(/\s+/)[0]!);
const run = async () => runDir(process.env, await hc.self());

test("a child is the caller's hc child, with its labels and the planned launch line as argv", async () => {
  const out = await spawnCommand(spawnFlags("general", [writeBrief(core().root)], { readonly: true }), process.env);
  expect(out.code, out.text).toBe(0);
  const [name] = names(out.text);
  const l = await readLaunch(childDir(await run(), parseChildName(name!)));
  const t = await hc.get(parseChildName(name!));
  expect(t?.parent).toBe(core().parent);
  expect(t?.labels).toEqual({ "pstack.dir": l.dir, "pstack.role": "general", "pstack.seat": "claude:opus xhigh", "pstack.depth": "1", "pstack.may-spawn": "0" });
  expect(t?.argv[2]?.startsWith(`PSTACK_HC_DIR=${l.dir} PSTACK_HC_BIN=${process.env.PSTACK_HC_BIN} claude `), "hc runs the line under sh -c with the state dir and the executable first").toBe(true);
  expect(launchWords(t!.argv)).toEqual([...l.argv]);
  expect(out.text).toMatch(new RegExp(`^${name}\\s+${t!.address}\\s+claude:opus xhigh\\s+started$`));
}, 60_000);

test("a persona's agent file reaches the child's launch line as a system-prompt flag", async () => {
  const out = await spawnCommand(spawnFlags("general", [writeBrief(core().root)], { subagentType: "comment-sicko" }), process.env);
  expect(out.code, out.text).toBe(0);
  const t = await hc.get(parseChildName(names(out.text)[0]!));
  const words = launchWords(t!.argv);
  expect(words[words.indexOf("--append-system-prompt-file") + 1], "the flag names the generated tree's agent file")
    .toBe(join(process.env.PSTACK_HC_TREE!, "pstack", "agents", "comment-sicko.md"));
}, 60_000);

test("a panel role starts one child per seat, and two brief files start two children", async () => {
  const panel = await spawnCommand(spawnFlags("arena runners", [writeBrief(core().root)]), process.env);
  expect(panel.code, panel.text).toBe(0);
  const seats = await Promise.all(names(panel.text).map(async (n) => (await hc.get(parseChildName(n)))?.labels["pstack.seat"]));
  expect(seats).toEqual(["claude:opus xhigh", "codex:gpt-6.1-sol xhigh"]);

  const began = Date.now();
  const two = await spawnCommand(spawnFlags("general", [writeBrief(core().root, "one"), writeBrief(core().root, "two")], { name: "pair" }), process.env);
  console.log(`spawn of two ready children: ${Date.now() - began} ms`);
  expect(two.code, two.text).toBe(0);
  expect(two.text.split("\n").map((l) => l.split(/\s+/).at(-1)), "both started, neither left to the watcher").toEqual(["started", "started"]);
  const kids = names(two.text);
  expect(kids).toEqual([`pair-1-${core().parent}`, `pair-2-${core().parent}`]);
  const tasks = await Promise.all(kids.map(async (n) => readFileSync(join(childDir(await run(), parseChildName(n)), "brief.md"), "utf8").trimEnd().split("\n").at(-1)));
  expect(tasks, "each child's brief ends with its own task").toEqual(["one", "two"]);

  const again = await spawnCommand(spawnFlags("general", [writeBrief(core().root)], { name: "pair" }), process.env);
  expect(names(again.text), "a later spawn takes the next free index").toEqual([`pair-3-${core().parent}`]);
}, 60_000);

test("a child without the grant is refused when it spawns", async () => {
  const dir = join(await run(), `nogrant-1-${core().parent}`);
  core().fakeIn(dir, { m: "run", sh: '"$PSTACK_HC_BIN" spawn general "$PSTACK_HC_DIR/brief.md" > "$PSTACK_HC_DIR/spawn.out" 2>&1; echo "exit=$?" >> "$PSTACK_HC_DIR/spawn.out"' });
  const out = await spawnCommand(spawnFlags("general", [writeBrief(core().root)], { name: "nogrant" }), process.env);
  expect(out.code, out.text).toBe(0);
  for (let i = 0; i < 10 && !readFileSync(join(dir, "spawn.out"), { flag: "a+" }).toString().includes("exit="); i++) await hc.waitChildren(10);
  const said = readFileSync(join(dir, "spawn.out"), "utf8");
  expect(said).toContain("you may not start subagents");
  expect(said).toContain("exit=1");
  expect(existsSync(join(dir, "sub")), "nothing was planned on disk").toBe(false);
}, 60_000);

test("a caller at depth 3 is refused even with the grant", async () => {
  const r = hcCli(["run", "--bg", "--name", "deep", "--label", "pstack.depth=3", "--label", "pstack.may-spawn=1", "--", "sleep", "600"]);
  expect(r.code, r.out).toBe(0);
  const deep = parseTerminal((JSON.parse(r.out) as { address: string }).address);
  const id = process.env.HC_TERMINAL_ID;
  process.env.HC_TERMINAL_ID = deep;
  try {
    const out = await spawnCommand(spawnFlags("general", [writeBrief(core().root)]), process.env);
    expect(out.code).toBe(1);
    expect(out.text).toContain("depth 3 of 3");
  } finally {
    process.env.HC_TERMINAL_ID = id;
    await hc.end(deep);
  }
}, 60_000);

test("--environment cloud starts the child in a new worktree on its own branch", async () => {
  const repo = join(core().root, "repo");
  mkdirSync(repo);
  const git = (...a: string[]) => {
    const p = Bun.spawnSync(["git", "-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...a], { cwd: repo });
    if (p.exitCode !== 0) throw new Error(p.stderr.toString());
    return p.stdout.toString().trim();
  };
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "base");
  process.chdir(repo);
  try {
    const out = await spawnCommand(spawnFlags("general", [writeBrief(core().root)], { environment: "cloud", name: "iso" }), process.env);
    expect(out.code, out.text).toBe(0);
    const name = `iso-1-${core().parent}`;
    const wt = join(repo, ".pstack", "worktrees", name);
    expect(out.text).toContain(`cwd=${wt}`);
    expect(git("-C", wt, "rev-parse", "--abbrev-ref", "HEAD")).toBe(`pstack/${name}`);
    expect(readFileSync(join(repo, ".git", "info", "exclude"), "utf8")).toContain(".pstack/");
    expect(git("status", "--porcelain"), "the worktree folder is excluded from the repo").toBe("");
    const brief = readFileSync(join(childDir(await run(), name as ChildName), "brief.md"), "utf8");
    expect(brief).toContain(`Work in ${wt}, your own git worktree on branch pstack/${name}.`);
  } finally {
    process.chdir(core().root);
  }
}, 60_000);

test("a pstack-hc path with a space launches, and the child finishes through it", async () => {
  const bin = process.env.PSTACK_HC_BIN!;
  const spaced = join(core().root, "with space", "pstack-hc");
  mkdirSync(join(spaced, ".."));
  writeFileSync(spaced, readFileSync(bin), { mode: 0o755 });
  const name = `spc-1-${core().parent}`;
  core().fakeIn(join(await run(), name), FINISH);
  process.env.PSTACK_HC_BIN = spaced;
  try {
    const out = await spawnCommand(spawnFlags("general", [writeBrief(core().root)], { name: "spc" }), process.env);
    expect(out.code, out.text).toBe(0);
    expect((await hc.get(parseChildName(name)))?.argv[2], "only the value is quoted").toContain(`PSTACK_HC_BIN='${spaced}' claude `);
    const done = await wait({ children: [name], any: false, timeoutS: 40 }, process.env);
    expect(done.text).toMatch(new RegExp(`^${name}\\s+done DONE`));
  } finally {
    process.env.PSTACK_HC_BIN = bin;
  }
}, 60_000);

test("where store and where transcripts <child> answer through the caller's run dir, never a raw address", async () => {
  const name = `whr-1-${core().parent}`;
  const out = await spawnCommand(spawnFlags("general", [writeBrief(core().root)], { name: "whr" }), process.env);
  expect(out.code, out.text).toBe(0);
  // A process of its own, so its home directory is the private HOME.
  const where = (...a: string[]) => {
    const p = Bun.spawnSync(["bun", join(import.meta.dir, "..", "..", "src", "main.ts"), "where", ...a], { env: process.env });
    return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
  };
  expect(where("store")).toEqual({ code: 0, out: `${await run()}\n`, err: "" });
  const folder = join(process.env.HOME!, ".claude", "projects", core().root.replace(/[^A-Za-z0-9]/g, "-"));
  expect(where("transcripts", name).out.trim(), "nothing while the child's CLI has no folder for its cwd").toBe("");
  mkdirSync(folder, { recursive: true });
  expect(where("transcripts", name)).toEqual({ code: 0, out: `${folder}\n`, err: "" });
  const stranger = where("transcripts", core().parent);
  expect(stranger.code).toBe(1);
  expect(stranger.err).toContain(`no child ${core().parent} in this agent's run`);
}, 60_000);

test("two spawns at once on one role take two names, each with its own brief, and wait collects both", async () => {
  core().fake("claude", FINISH);
  const outs = await Promise.all(["alpha", "beta"].map((t) => spawnCommand(spawnFlags("general", [writeBrief(core().root, t)], { name: "twin" }), process.env)));
  for (const o of outs) expect(o.code, o.text).toBe(0);
  const kids = outs.flatMap((o) => names(o.text));
  expect(new Set(kids).size, "two different names").toBe(2);
  const tasks = await Promise.all(kids.map(async (n) => readFileSync(join(childDir(await run(), parseChildName(n)), "brief.md"), "utf8").trimEnd().split("\n").at(-1)));
  expect(tasks.sort(), "each child keeps its own brief").toEqual(["alpha", "beta"]);
  const out = await wait({ children: kids, any: false, timeoutS: 40 }, process.env);
  for (const n of kids) expect(out.text).toMatch(new RegExp(`^${n}\\s+done DONE`, "m"));
}, 60_000);

test("a child that exits before taking its brief is a failed launch with its error, not a dialog", async () => {
  const error = "Error: Unknown tools in --tools: notebook, browser.";
  core().fakeIn(join(await run(), `dead-1-${core().parent}`), { m: "die", msg: error });
  const out = await spawnCommand(spawnFlags("general", [writeBrief(core().root)], { name: "dead" }), process.env);
  expect(out.code, out.text).toBe(1);
  expect(out.text).toMatch(new RegExp(`^dead-1-${core().parent}\\s+t\\d+\\s+claude:opus xhigh  failed to launch: `));
  expect(out.text.endsWith(error), "the reason is the last line of its screen").toBe(true);
  expect(out.text, "no dialog to answer").not.toContain("must answer");
}, 90_000);
