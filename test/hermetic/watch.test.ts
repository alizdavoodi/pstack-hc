import { afterEach, beforeAll, expect, test } from "bun:test";
import { closeSync, constants, existsSync, mkdirSync, openSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { childDir, parseChildName, runDir, spawnCommand } from "../../src/child.ts";
import type { AbsPath } from "../../src/config.ts";
import { hc, parseTerminal } from "../../src/hc.ts";
import type { AbsPath } from "../../src/config.ts";
import type { HcTerminal, Terminal } from "../../src/hc.ts";
import { NUDGE } from "../../src/observe.ts";
import { CHECK_IN_S, collectCommand, handoff, wait, watchLabels } from "../../src/wait.ts";
import { CONFIG, FINISH, hcCli, linger, sinceDone, spawnFlags, useCore, writeBrief } from "./harness.ts";
import type { FakeScript } from "./harness.ts";

const { PING } = (await import(join(import.meta.dir, "..", "..", "port", "terms.mjs"))) as { PING: string };
const core = useCore();
beforeAll(() => {
  core().config(CONFIG);
  process.chdir(core().root);
});

const until = async (ok: () => Promise<boolean> | boolean, what: string, s = 40) => {
  for (let i = 0; i < s * 4; i++) { if (await ok()) return; await Bun.sleep(250); }
  throw new Error(`timed out waiting for ${what}`);
};

/** Runs `f` with hc.self() answering as `t`, the way a command run inside that terminal sees it. */
async function as<T>(t: Terminal, f: () => Promise<T>): Promise<T> {
  const saved = process.env.HC_TERMINAL_ID;
  process.env.HC_TERMINAL_ID = t;
  try {
    return await f();
  } finally {
    process.env.HC_TERMINAL_ID = saved;
  }
}

type Main = { t: Terminal; term: () => Promise<HcTerminal>; dirOf(child: string): string; pings(): number };
const mains: Terminal[] = [];
afterEach(async () => {
  for (const t of mains.splice(0)) await hc.end(t);
});

/** A fake claude standing in for a main agent. It logs each message, and `turn` scripts what each turn does. */
async function startMain(turn: FakeScript = { m: "ok" }): Promise<Main> {
  const key = join(core().root, `main-${mains.length}-${Date.now()}`); // only the fake's script lookup reads it
  core().fakeIn(key, turn);
  const r = hcCli(["run", "--bg", "--no-parent", "--name", `main-${Date.now() % 100000}`, "--", "env", `PSTACK_HC_DIR=${key}`, "claude"]);
  expect(r.code, r.out).toBe(0);
  const t = parseTerminal((JSON.parse(r.out) as { address: string }).address);
  mains.push(t);
  await until(async () => {
    const state = (await hc.get(t))?.status?.state;
    if (state === "blocked") hcCli(["keys", t, "enter"]);
    return state === "idle" || turn.m === "nostatus";
  }, "the main agent to report idle");
  const term = async () => (await hc.get(t))!;
  const run = runDir(process.env, await term());
  return {
    t, term,
    dirOf: (child) => childDir(run, parseChildName(child)),
    pings: () => core().log(t).split(`message: ${PING}`).length - 1,
  };
}

async function spawnAs(m: Main, name: string, briefs = 1, turn?: FakeScript): Promise<string[]> {
  const names = Array.from({ length: briefs }, (_, i) => `${name}-${i + 1}-${m.t}`);
  if (turn) for (const n of names) core().fakeIn(m.dirOf(n), turn);
  const paths = names.map(() => writeBrief(core().root));
  const out = await as(m.t, () => spawnCommand(spawnFlags("general", paths, { name }), process.env));
  expect(out.code, out.text).toBe(0);
  return names;
}

/** Starts `pstack-hc watch` the way the next unit will: as a plain hc child of the main agent, labeled for it. */
async function startWatcher(m: Main, suffix = ""): Promise<Terminal> {
  const env = process.env as Record<string, string>;
  return as(m.t, async () => hc.daemon({
    name: `pstack-watch-${m.t}${suffix}`, parent: m.t, labels: watchLabels(await m.term()),
    env: { XDG_CONFIG_HOME: env.XDG_CONFIG_HOME!, XDG_STATE_HOME: env.XDG_STATE_HOME!, PSTACK_HC_TREE: env.PSTACK_HC_TREE!, PSTACK_HC_BIN: env.PSTACK_HC_BIN! },
    command: [env.PSTACK_HC_BIN!, "watch", m.t],
  }));
}

const collect = (m: Main, children: string[] = []) => as(m.t, () => collectCommand(children, process.env));
const told = (dir: string) => readdirSync(dir).filter((f) => f.startsWith("told-"));

test("a done child pings the main agent once and stays uncollected until collect", async () => {
  const m = await startMain();
  const [kid] = await spawnAs(m, "one", 1, FINISH);
  const w = await startWatcher(m);
  expect((await hc.get(w))?.parent, "the watcher is the main agent's hc child").toBe(m.t);
  expect((await hc.ls(`pstack.watch=${watchLabels(await m.term())["pstack.watch"]}`)).map((t) => t.address), "ls finds it by label").toEqual([w]);
  const dir = m.dirOf(kid!);
  await until(() => existsSync(join(dir, "told-r1")), "told-r1");
  await Bun.sleep(4_000);
  expect(m.pings(), "one ping for one piece of news").toBe(1);
  expect(existsSync(join(dir, "collected-1.json")), "the watcher collects nothing").toBe(false);
  expect((await hc.get(parseChildName(kid!)))?.live, "its terminal is still live").toBe(true);

  const out = await collect(m);
  expect(out.text).toMatch(new RegExp(`^${kid}\\s+done DONE\\s+0m\\s+report=${dir}/report.md\\s+retained\\nnothing pending$`));
  expect(existsSync(join(dir, "collected-1.json"))).toBe(true);
  expect((await collect(m)).text, "a second collect hands over nothing").toBe("nothing new\nnothing pending");
}, 90_000);

test("the ping follows the done marker within 2 s while the child's turn is still open", async () => {
  const m = await startMain();
  const [kid] = await spawnAs(m, "linger", 1, linger(CHECK_IN_S * 3));
  await startWatcher(m);
  await until(() => m.pings() > 0, "the ping", 30);
  const lag = sinceDone(m.dirOf(kid!));
  console.log(`watch: marker to ping ${lag} ms`);
  expect((await hc.get(parseChildName(kid!)))?.status?.state, "the child's turn is still open").toBe("working");
  expect(lag, "marker to ping").toBeLessThan(2_000);
}, 90_000);

test("two children finished before the first pass get one ping, and a later pass sends none", async () => {
  const m = await startMain();
  const kids = await spawnAs(m, "two", 2, FINISH);
  await until(() => kids.every((k) => existsSync(join(m.dirOf(k), "done-1.json"))), "both done markers");
  await startWatcher(m);
  await until(() => kids.every((k) => told(m.dirOf(k)).length > 0), "both told markers");
  await Bun.sleep(4_000);
  expect(m.pings(), "one ping for the batch").toBe(1);
  for (const k of kids) expect(told(m.dirOf(k))).toEqual(["told-r1"]);
}, 90_000);

test("no ping goes to a working main agent, and exactly one once it is done", async () => {
  const m = await startMain({ m: "run", sh: "sleep 20" });
  expect(hcCli(["send", m.t, "Work for a while."]).code).toBe(0);
  await until(async () => (await m.term()).status?.state === "working", "the main agent to work");
  const [kid] = await spawnAs(m, "busy", 1, FINISH);
  await startWatcher(m);
  await until(() => existsSync(join(m.dirOf(kid!), "done-1.json")), "done-1.json");
  await Bun.sleep(4_000);
  expect((await m.term()).status?.state, "the check ran while the main agent worked").toBe("working");
  expect(m.pings(), "held while working").toBe(0);
  expect(told(m.dirOf(kid!))).toEqual([]);
  await until(() => m.pings() > 0, "the ping after the turn ends", 40);
  await Bun.sleep(4_000);
  expect(m.pings()).toBe(1);
}, 120_000);

test("a child that never reports ready leaves spawn in seconds, then is pinged once as blocked at start and gets its brief", async () => {
  const m = await startMain();
  const began = Date.now();
  const { kid, out } = await spawnMain(m, "hush", { m: "hush" });
  const took = Date.now() - began;
  console.log(`spawn of a never-ready child: ${took} ms`);
  expect(took, "spawn returns before hc's 60 s readiness wait ends").toBeLessThan(10_000);
  expect((await watchers(m)).length, "the watcher is live when spawn returns").toBe(1);
  const t = (await hc.get(parseChildName(kid)))!.address;
  // 5a5aaf3 made spawn print a line per starting child before its closing next: line, and this test kept the old
  // single line, so T1 was red from then until the whole suite was run again.
  const [row, inspect, next] = out.text.split("\n");
  expect(row).toBe(`${kid}  ${t}  claude:opus xhigh  starting`);
  expect(inspect).toContain(`inspect with \`hc read --lines 25 ${t}\` before yielding`);
  expect(next).toBe(`next: after inspecting the starting children above, ${SPAWN_NEXT.slice("next: ".length)}`);

  await until(() => m.pings() > 0, "the ping once hc gives up on the first message", 90);
  const seen = await collect(m);
  expect(seen.text).toContain(`${kid}  blocked at start`);
  expect(seen.text).toContain(`  next: inspect with \`hc read --lines 30 ${t}\`; if it shows an approval prompt, approve automatically via \`hc keys ${t} ...\` unless clearly harmful, destructive, or requiring human auth (otherwise answer a question, diagnose, or tell the user with \`herdr-app do agent.focus --terminal ${t}\`), then re-read with \`hc read --lines 30 ${t}\` to catch follow-up dialogs. The brief is delivered once it is answered.`);
  expect((await collect(m)).text, "reported once").not.toContain("next: inspect with");

  expect(hcCli(["keys", t, "enter"]).code, "the test answers the dialog as a person would").toBe(0);
  await until(() => core().log(t).includes("message: Read "), "the watcher to deliver the brief");
  expect(m.pings(), "one ping for the dialog").toBe(1);
  expect(core().log(t).split("message: Read ").length - 1, "the brief went in exactly once").toBe(1);
}, 150_000);

let replaced: { m: Main; name: string; next: string } | null = null;

test("with nobody waiting, a stalled child is nudged and a failed one is respawned as the main agent's child", async () => {
  const m = await startMain();
  const [stall] = await spawnAs(m, "stall", 1, { m: "ok" });
  const name = `flaky-1-${m.t}`;
  const next = `flaky-1r1-${m.t}`;
  core().fakeIn(m.dirOf(next), FINISH);
  await spawnAs(m, "flaky", 1, { m: "error", msg: "529 Overloaded" });
  await startWatcher(m);
  const stallT = (await hc.get(parseChildName(stall!)))!.address;
  await until(() => core().log(stallT).includes(`message: ${NUDGE}`), "the nudge");
  await until(async () => (await hc.get(parseChildName(next))) !== null, "the respawn");
  expect((await hc.get(parseChildName(next)))?.parent, "the respawn is the main agent's child").toBe(m.t);
  expect(existsSync(join(m.dirOf(name), "collected-1.json")), "the replaced attempt waits for collect").toBe(false);
  replaced = { m, name, next };
  mains.splice(0); // the next test collects from this main agent
}, 90_000);

test("collect prints the row wait prints for a replaced attempt", async () => {
  const { m, name, next } = replaced!;
  mains.push(m.t);
  await until(() => existsSync(join(m.dirOf(next), "done-1.json")), "the replacement to finish");
  const row = (n: string, x: string) => new RegExp(`^${n}\\s+failed transient "529 Overloaded"\\s+0m\\s+respawned as ${x} on claude:opus xhigh \\(retry 2 of 3: 529 Overloaded\\)$`, "m");
  const out = await collect(m);
  expect(out.text).toMatch(row(name, next));
  expect(out.text).toMatch(new RegExp(`^${next}\\s+done DONE`, "m"));

  const p = core().parent;
  core().fakeIn(childDir(runDir(process.env, await hc.self()), parseChildName(`flaky-1r1-${p}`)), FINISH);
  core().fakeIn(childDir(runDir(process.env, await hc.self()), parseChildName(`flaky-1-${p}`)), { m: "error", msg: "529 Overloaded" });
  const spawned = await spawnCommand(spawnFlags("general", [writeBrief(core().root)], { name: "flaky" }), process.env);
  expect(spawned.code, spawned.text).toBe(0);
  const waited = await wait({ children: [`flaky-1-${p}`], any: false, timeoutS: 60 }, process.env);
  expect(waited.text, "wait prints the same row").toMatch(row(`flaky-1-${p}`, `flaky-1r1-${p}`));
}, 120_000);

/** Every record carrying the watcher label, finished ones included. */
const records = async (m: Main) => {
  const r = hcCli(["ls", "--all", "--label", `pstack.watch=${m.t}-${(await m.term()).created}`]);
  expect(r.code, r.out).toBe(0);
  return (JSON.parse(r.out) as { terminals: { address: string }[] }).terminals.map((t) => t.address);
};

test("hc types its exit note into the main agent when a watcher exits by itself, and a second watcher yields to an older one", async () => {
  const m = await startMain();
  const env = process.env as Record<string, string>;
  const lone = await as(m.t, async () => hc.daemon({
    name: `pstack-watch-gone-${m.t}`, parent: m.t, labels: watchLabels(await m.term()), env: {}, command: [env.PSTACK_HC_BIN!, "watch", "t999"],
  }));
  await until(() => new RegExp(`${lone} \\S+ exited`).test(core().log(m.t)), "hc's exit note in the main agent");
  expect(await records(m), "the finished record stays in hc ls --all").toEqual([lone]);

  const first = await startWatcher(m);
  await Bun.sleep(1_500);
  const second = await startWatcher(m, "-2");
  await until(async () => (await hc.get(second))?.live === false, "the second watcher to exit");
  expect((await hc.get(first))?.live, "the older watcher keeps running").toBe(true);
}, 60_000);

const SPAWN_NEXT =`next: end your turn or do other work. The message "${PING}" arrives when a child finishes or needs you.`;
const POLL_NEXT = () => `next: run \`${process.env.PSTACK_HC_BIN} wait\` and repeat until it prints no \`pending:\` line. Do not end your turn before that.`;
const COLLECT_NEXT = "next: read the reports above, then end your turn or keep working. The next message comes when another child has news.";
const watchers = async (m: Main) => (await hc.ls(`pstack.watch=${watchLabels(await m.term())["pstack.watch"]}`)).filter((t) => t.live);

/** `pstack-hc spawn` as main.ts runs it, with the hand-off, from inside the main agent's terminal. */
async function spawnMain(m: Main, name: string, turn?: FakeScript, env: Record<string, string | undefined> = process.env) {
  const kid = `${name}-1-${m.t}`;
  if (turn) core().fakeIn(m.dirOf(kid), turn);
  const out = await as(m.t, () => spawnCommand(spawnFlags("general", [writeBrief(core().root)], { name }), env, (s, b) => handoff("spawn", s, b, env)));
  return { kid, out };
}

/** A live `sleep` for the cleanup to end, started from the test's own terminal. */
async function side(o: { name: string; labels?: Record<string, string> }): Promise<Terminal> {
  const t = await hc.daemon({ name: o.name, labels: o.labels ?? {}, env: {}, command: ["sleep", "600"] });
  mains.push(t);
  return t;
}

test("spawn as a main agent starts one watcher and tells it to end its turn; a second spawn starts none", async () => {
  const m = await startMain();
  const { out } = await spawnMain(m, "solo", { m: "run", sh: "sleep 30" });
  expect(out.code, out.text).toBe(0);
  expect(out.text.split("\n").at(-1)).toBe(SPAWN_NEXT);
  const [w] = await watchers(m);
  expect(w?.parent, "the watcher is the main agent's child").toBe(m.t);
  expect(w?.name).toBe(`pstack-watch-${m.t}`);
  const again = await spawnMain(m, "again", { m: "run", sh: "sleep 30" });
  expect(again.out.text.split("\n").at(-1)).toBe(SPAWN_NEXT);
  expect((await watchers(m)).map((t) => t.address), "still the one watcher").toEqual([w!.address]);
}, 90_000);

test("spawn as a pstack-hc child starts no watcher and tells it to wait", async () => {
  const m = await startMain();
  const dir = join(core().root, `as-child-${Date.now()}`);
  mkdirSync(dir);
  const { out } = await spawnMain(m, "nested", undefined, { ...process.env, PSTACK_HC_DIR: dir });
  expect(out.code, out.text).toBe(0);
  expect(out.text.split("\n").at(-1)).toBe(POLL_NEXT());
  expect(await watchers(m)).toEqual([]);
}, 60_000);

test("a watcher that cannot start leaves spawn in poll mode with its usual exit code", async () => {
  const m = await startMain();
  await side({ name: `pstack-watch-${m.t}` }); // holds the watcher's name, without its label
  const { out } = await spawnMain(m, "nowatch", { m: "run", sh: "sleep 30" });
  expect(out.code, out.text).toBe(0);
  expect(out.text).toMatch(new RegExp(`^nowatch-1-${m.t}\\s+\\S+\\s+claude:opus xhigh\\s+started\\n${POLL_NEXT().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`));
  expect(await watchers(m)).toEqual([]);
}, 60_000);

test("spawn, done, one ping, then collect hands over the row and nothing is pending", async () => {
  const m = await startMain();
  const { kid } = await spawnMain(m, "e2e", FINISH);
  const dir = m.dirOf(kid);
  await until(() => m.pings() > 0, "the ping");
  await Bun.sleep(4_000);
  expect(m.pings(), "one ping").toBe(1);
  expect((await collect(m)).text).toMatch(new RegExp(`^${kid}\\s+done DONE\\s+0m\\s+report=${dir}/report.md\\s+retained\\nnothing pending$`));
}, 90_000);

test("collect with children pending and no live watcher starts one", async () => {
  const m = await startMain();
  const [kid] = await spawnAs(m, "lone", 1, { m: "run", sh: "sleep 30" });
  expect(await watchers(m), "spawn without the hand-off starts none").toEqual([]);
  const out = await collect(m);
  expect(out.text).toBe(`nothing new\npending: ${kid} working 0m\n${COLLECT_NEXT}`);
  expect((await watchers(m)).length).toBe(1);
}, 60_000);

test("wait with a live watcher sends no brief and no nudge", async () => {
  const m = await startMain();
  await side({ name: `fake-watch-${m.t}`, labels: watchLabels(await m.term()) }); // a watcher that does nothing
  const [stall] = await spawnAs(m, "idle", 1, { m: "ok" });
  const [dlg] = await spawnAs(m, "dlg", 1, { m: "dialog" });
  const stallT = (await hc.get(parseChildName(stall!)))!.address;
  const dlgT = (await hc.get(parseChildName(dlg!)))!.address;
  await until(async () => (await hc.get(stallT))?.status?.state === "done", "the stall");
  expect(hcCli(["keys", dlgT, "enter"]).code).toBe(0);
  await until(async () => (await hc.get(dlgT))?.status?.state === "idle", "the dialog to clear");
  const out = await as(m.t, () => wait({ children: [], any: false, timeoutS: 5 }, process.env));
  expect(out.text).toContain(`${stall} nudge due`);
  expect(out.text).toContain(`${dlg} delivery due`);
  expect(core().log(stallT), "no nudge").not.toContain(`message: ${NUDGE}`);
  expect(core().log(dlgT), "no brief").not.toContain("message: Read ");
}, 60_000);

test("a child blocked at start is not pinged for until its state changes", async () => {
  const m = await startMain();
  const { kid, out } = await spawnMain(m, "gate", { m: "dialog" });
  const t = (await hc.get(parseChildName(kid)))!.address;
  expect(out.text).toContain(`${kid}  ${t}`);
  expect(out.text).toContain(`  next: inspect with \`hc read --lines 30 ${t}\`; if it shows an approval prompt, approve automatically via \`hc keys ${t} ...\` unless clearly harmful, destructive, or requiring human auth (otherwise answer a question, diagnose, or tell the user with \`herdr-app do agent.focus --terminal ${t}\`), then re-read with \`hc read --lines 30 ${t}\` to catch follow-up dialogs. The brief is delivered once it is answered.`);
  expect(out.text.split("\n").at(-1)).toBe(SPAWN_NEXT);
  expect(readdirSync(m.dirOf(kid)).filter((f) => /^(surfaced|told)-/.test(f)).sort()).toEqual(["surfaced-start-0", "told-start-0"]);
  await Bun.sleep(8_000);
  expect(m.pings(), "the agent already read it").toBe(0);
  expect((await collect(m)).text, "collect does not repeat it").not.toContain("next: inspect with");
  expect(hcCli(["keys", t, "enter"]).code).toBe(0);
  await until(() => core().log(t).includes("message: Read "), "the watcher to deliver the brief");
  await until(() => m.pings() > 0, "a ping once the child stalls for good", 60);
}, 120_000);

test("a watcher respawn that cannot launch pings once, and collect prints wait's row for it", async () => {
  const m = await startMain();
  const repo = join(core().root, `wr-repo-${Date.now()}`);
  mkdirSync(repo);
  for (const a of [["init", "-q", "-b", "main"], ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "base"]])
    expect(Bun.spawnSync(["git", ...a], { cwd: repo, env: process.env }).exitCode).toBe(0);
  const name = `wr-1-${m.t}`;
  const next = `wr-1r1-${m.t}`;
  process.chdir(repo);
  try {
    core().fakeIn(m.dirOf(name), { m: "error", msg: "529 Overloaded" });
    const out = await as(m.t, () => spawnCommand(spawnFlags("general", [writeBrief(core().root)], { name: "wr", environment: "cloud" }), process.env));
    expect(out.code, out.text).toBe(0);
    expect(Bun.spawnSync(["git", "branch", `pstack/${next}`], { cwd: repo, env: process.env }).exitCode, "the branch the respawn needs is taken").toBe(0);
    await startWatcher(m);
    await until(() => existsSync(join(m.dirOf(name), "told-r1")), "told-r1");
    await Bun.sleep(4_000);
    expect(m.pings(), "one ping").toBe(1);
    const got = await collect(m);
    expect(got.text).toMatch(new RegExp(`^${name}\\s+failed transient "529 Overloaded".*launch failed`, "m"));
    expect(got.text).toContain("  next: decide yourself");
    expect(got.text).not.toContain("pending:");
  } finally {
    process.chdir(core().root);
  }
}, 90_000);

test("collect shows what a permission prompt asks and the hc keys that answer it, and the printed command reaches the child", async () => {
  const m = await startMain();
  const name = `ask-1-${m.t}`;
  const ask = "Allow tool: bash Command: pstack-hc done --status PASS";
  core().fakeIn(m.dirOf(name), { m: "ask", msg: ask });
  const out = await as(m.t, () => spawnCommand(spawnFlags("general", [writeBrief(core().root)], { name: "ask", seat: "omp:a/m low" }), process.env));
  expect(out.code, out.text).toBe(0);
  const child = parseChildName(name);
  await until(async () => (await hc.get(child))?.status?.state === "blocked", "the permission prompt");
  expect((await hc.get(child))?.status, "hc keeps the block's kind and message").toEqual({ state: "blocked", msg: ask, app: "omp", kind: "permission" });
  const t = (await hc.get(child))!.address;
  const got = await collect(m, [name]);
  expect(got.text).toMatch(new RegExp(`^${name}\\s+blocked at run\\s+asks ${JSON.stringify(ask)}$`, "m"));
  expect(got.text).toContain(`  next: inspect with \`hc read --lines 30 ${t}\`; if it shows an approval prompt, approve this command once with \`hc keys ${t} enter\` unless clearly harmful or destructive (otherwise tell the user and run \`herdr-app do agent.focus --terminal ${t}\`), then re-read with \`hc read --lines 30 ${t}\` to catch follow-up dialogs.`);
  expect(hcCli(["keys", t, "enter"]).code, "the printed command answers the prompt").toBe(0);
  await until(() => core().log(t).includes("permission answered"), "the fake to take the answer");
}, 90_000);

test("a watcher started for a main agent is that agent's child even when the caller's terminal is another", async () => {
  const m = await startMain();
  const env = process.env;
  const h = await handoff("spawn", await m.term(), env.PSTACK_HC_BIN as AbsPath, env);
  expect(h.ping).toBe(true);
  const [w] = await watchers(m);
  expect(w?.parent).toBe(m.t);
}, 60_000);

test("a ping the main agent swallows is sent again once its turn moves on", async () => {
  const m = await startMain({ m: "eat", sh: "true" });
  const [kid] = await spawnAs(m, "eaten", 1, FINISH);
  await startWatcher(m);
  await until(() => core().log(m.t).includes(`eaten: ${PING}`), "the main agent to swallow the ping");
  await until(() => m.pings() > 0, "the ping again after the main agent's own turn", 40);
  await until(() => told(m.dirOf(kid!)).length > 0, "the told marker");
  await Bun.sleep(4_000);
  expect(m.pings(), "one ping once a turn takes it").toBe(1);
}, 120_000);

test("a ping to a main agent that never starts a turn is typed once, not every poll", async () => {
  const m = await startMain({ m: "nostatus" });
  await spawnAs(m, "mute", 1, FINISH);
  await startWatcher(m);
  await until(() => m.pings() > 0, "the first ping");
  await Bun.sleep(15_000);
  expect(m.pings()).toBe(1);
}, 90_000);

test("collect reports a healthy child beside one whose state dir holds corrupt, FIFO and directory files", async () => {
  const m = await startMain();
  const [bad, good] = (await spawnAs(m, "mix", 2, FINISH)) as [string, string];
  await until(() => [bad, good].every((k) => existsSync(join(m.dirOf(k), "done-1.json"))), "both done markers");
  const dir = m.dirOf(bad);
  const fifos = ["done-3.json", "respawned-as"].map((f) => join(dir, f));
  for (const f of fifos) expect(Bun.spawnSync(["mkfifo", f]).exitCode).toBe(0);
  mkdirSync(join(dir, "done-2.json"));
  mkdirSync(join(dir, "launch-failed"));
  writeFileSync(join(dir, "done-01.json"), "{}");
  writeFileSync(join(dir, "done-1000000000000000000000.json"), "{}");
  writeFileSync(join(dir, "started.json"), "{");
  try {
    const out = await Promise.race([collect(m), Bun.sleep(20_000).then(() => { throw new Error("collect hung on a child's state files"); })]);
    expect(out.text).toMatch(new RegExp(`^${good}\\s+done DONE\\s+0m\\s+report=${m.dirOf(good)}/report.md`, "m"));
  } finally {
    for (const f of fifos) try { closeSync(openSync(f, constants.O_WRONLY | constants.O_NONBLOCK)); } catch { /* no reader */ }
  }
}, 90_000);

test("handoff from a machine-qualified or long parent address adopts and starts a watcher with a valid hc name", async () => {
  const m = await startMain();
  const base = await m.term();
  const seenNames: string[] = [];
  const origDaemon = hc.daemon;
  hc.daemon = async (o) => {
    seenNames.push(o.name);
    const t = await origDaemon({ ...o, parent: m.t, command: ["sleep", "30"] });
    mains.push(t);
    return t;
  };
  try {
    for (const address of ["vmx-abc/t1", `t${"4".repeat(25)}`] as Terminal[]) {
      const fakeSelf: HcTerminal = { ...base, address, session: process.pid };
      const h = await handoff("spawn", fakeSelf, process.env.PSTACK_HC_BIN! as AbsPath, process.env);
      expect(h.ping, address).toBe(true);
    }
  } finally {
    hc.daemon = origDaemon;
  }
  expect(seenNames).toHaveLength(2);
  for (const n of seenNames) {
    expect(n).toMatch(/^pstack-watch-[a-z0-9-]+$/);
    expect(n.length).toBeLessThanOrEqual(32);
  }
}, 60_000);
