import { expect, test } from "bun:test";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { HcError, NotInHc, hc, parseTerminal } from "../../src/hc.ts";
import type { AbsPath } from "../../src/config.ts";
import type { ChildName } from "../../src/child.ts";
import { hcCli, useCore } from "./harness.ts";

const core = useCore();

let n = 0;
function child(command: readonly string[] = ["claude", "--model", "opus 5", "--effort", "x'y"]) {
  const name = `kid-${++n}` as ChildName;
  const dir = join(core().root, "runs", name) as AbsPath;
  mkdirSync(dir, { recursive: true });
  return { name, parent: core().parent, dir, env: { PSTACK_HC_DIR: dir }, cwd: core().root as AbsPath, labels: { "pstack.role": "how explorer", "pstack.dir": dir }, command, body: "Read the brief.", task: join(dir, "brief.md") };
}

const leftoverTemplates = () => readdirSync(core().templates).filter((f) => f.startsWith("pstack-hc-"));

test("a launched child is its given parent's child, not the caller's, with its labels and the launch line as argv", async () => {
  // A parent other than the caller, as when the watcher respawns the main agent's child.
  const other = await hc.daemon({ name: "other-parent", labels: {}, env: {}, command: ["sleep", "600"] });
  const o = { ...child(), parent: other };
  const r = await hc.launch(o);
  expect(r.sent, "the fake reports status, so the first message is delivered").toBe(true);
  const t = await hc.get(r.terminal);
  expect(t?.parent).toBe(other);
  expect(t?.labels).toMatchObject(o.labels);
  expect(t?.argv).toEqual(["sh", "-c", `PSTACK_HC_DIR=${o.dir} claude --model 'opus 5' --effort 'x'\\''y'`]);
  expect(core().log(r.terminal), "shell quoting survives sh -c").toContain("argv: --model opus 5 --effort x'y");
  expect(leftoverTemplates(), "the template is unlinked after launch").toEqual([]);
  await hc.end(r.terminal);
  await hc.end(other);
}, 60_000);

test("the template is unlinked when hc run fails", async () => {
  const o = { ...child(), cwd: join(core().root, "missing") as AbsPath };
  const err = await hc.launch(o).catch((e: unknown) => e);
  expect(err, "a missing cwd is hc's typed refusal").toBeInstanceOf(HcError);
  expect(leftoverTemplates()).toEqual([]);
}, 60_000);

test("a child blocked at start is reported unsent, and send refuses it", async () => {
  const o = child();
  core().fakeIn(o.dir, { m: "dialog" });
  const r = await hc.launch(o);
  expect(r.sent).toBe(false);
  expect(r.reason, "hc says why the task was not sent").toContain("blocked");
  expect((await hc.get(r.terminal))?.status?.state).toBe("blocked");
  expect(await hc.send(r.terminal, "hello")).toBe("blocked");
  await hc.end(r.terminal);
}, 60_000);

test("a send the program eats is unstarted at the turn it was typed, and the next one is sent", async () => {
  const o = child();
  core().fakeIn(o.dir, { m: "eat", sh: "true" });
  const r = await hc.launch(o);
  expect(hcCli(["keys", r.terminal, "enter"]).code, "the test answers the dialog as a person would").toBe(0);
  for (let i = 0; i < 40 && (await hc.get(r.terminal))?.status?.state !== "idle"; i++) await Bun.sleep(100);
  expect(await hc.send(r.terminal, "first")).toEqual({ unstarted: 0 });
  for (let i = 0; i < 80 && (await hc.get(r.terminal))?.turn !== 1; i++) await Bun.sleep(100);
  expect(await hc.send(r.terminal, "second")).toBe("sent");
  await hc.end(r.terminal);
}, 60_000);

test("waitChildren returns children when a child ends its turn, and timeout when nothing happens", async () => {
  const o = child(["codex", "--no-daemon"]);
  const waiting = hc.waitChildren(30, core().parent);
  const r = await hc.launch(o);
  expect(await waiting).toBe("children");
  expect((await hc.get(r.terminal))?.turn).toBeGreaterThan(r.turn);
  expect(await hc.waitChildren(2, core().parent), "a reported child does not wake the next wait").toBe("timeout");
  await hc.end(r.terminal);
}, 60_000);

test("an error status carries the program's own message", async () => {
  const o = child(["pi"]);
  core().fakeIn(o.dir, { m: "error", msg: "429 Too Many Requests: usage limit" });
  const waiting = hc.waitChildren(30, core().parent);
  const r = await hc.launch(o);
  expect(await waiting).toBe("children");
  expect((await hc.get(r.terminal))?.status).toEqual({ state: "error", msg: "429 Too Many Requests: usage limit", app: "pi", kind: null });
  await hc.end(r.terminal);
}, 60_000);

test("end is idempotent and tolerates a missing terminal", async () => {
  const r = await hc.launch(child());
  await hc.end(r.terminal);
  expect(await hc.get(r.terminal), "end kills and removes").toBeNull();
  await hc.end(r.terminal);
  await hc.end(parseTerminal("nope-404"));
  expect(await hc.send(r.terminal, "late"), "a removed terminal takes no message").toBe("finished");
}, 60_000);

test("self is the test terminal inside the core, and NotInHc outside it", async () => {
  expect((await hc.self()).address).toBe(core().parent);
  const id = process.env.HC_TERMINAL_ID;
  delete process.env.HC_TERMINAL_ID;
  try {
    await expect(hc.self()).rejects.toBeInstanceOf(NotInHc);
  } finally {
    process.env.HC_TERMINAL_ID = id;
  }
}, 60_000);

test("a daemon is the given parent's child, not the caller's", async () => {
  const other = await hc.daemon({ name: "daemon-parent", labels: {}, env: {}, command: ["sleep", "600"] });
  const d = await hc.daemon({ name: "daemon-child", labels: {}, env: {}, command: ["sleep", "600"], parent: other });
  expect((await hc.get(d))?.parent).toBe(other);
  await hc.end(d);
  await hc.end(other);
}, 60_000);

test("a launch whose template someone else removed after hc read it still returns its terminal", async () => {
  const o = child();
  core().fakeIn(o.dir, { m: "nostatus" });
  const launching = hc.launch(o);
  for (let i = 0; i < 100 && !(await hc.get(o.name)); i++) await Bun.sleep(50);
  expect(await hc.get(o.name), "hc made the terminal, so it read the template").not.toBeNull();
  for (const f of leftoverTemplates()) rmSync(join(core().templates, f), { force: true });
  const r = await launching;
  expect(r.terminal).toBe((await hc.get(o.name))!.address);
  await hc.end(r.terminal);
}, 60_000);

test("two launches under one child name never run each other's launch line or fail on each other's template", async () => {
  const a = child(["claude", "--model", "a"]);
  const b = { ...child(["codex", "--model", "b"]), name: a.name };
  const results = await Promise.allSettled([hc.launch(a), hc.launch(b)]);
  const won = results.flatMap((r, i) => (r.status === "fulfilled" ? [{ r: r.value, o: [a, b][i]! }] : []));
  expect(won.length, "one of them gets the name").toBeGreaterThan(0);
  for (const { r, o } of won) expect((await hc.get(r.terminal))?.argv.at(-1), "each terminal runs its own launch line").toContain(o.command.join(" "));
  for (const r of results) if (r.status === "rejected") expect(r.reason, "a loser fails in hc, not on a missing template").toBeInstanceOf(HcError);
  expect(leftoverTemplates()).toEqual([]);
  for (const { r } of won) await hc.end(r.terminal);
}, 60_000);
