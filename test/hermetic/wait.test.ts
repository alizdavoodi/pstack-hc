import { beforeAll, expect, setSystemTime, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { childDir, launchPath, parseChildName, readLaunch, runDir, spawnCommand } from "../../src/child.ts";
import type { SpawnFlags } from "../../src/child.ts";
import { hc, HcError } from "../../src/hc.ts";
import type { Terminal } from "../../src/hc.ts";
import { BLOCKED_POLL_S, CHECK_IN_S, wait } from "../../src/wait.ts";
import { CONFIG, FINISH, hcCli, linger, sinceDone, spawnFlags, useCore, writeBrief } from "./harness.ts";

const core = useCore();
beforeAll(() => {
  core().config(CONFIG);
  process.chdir(core().root);
});

const run = async () => runDir(process.env, await hc.self());
const dirOf = async (n: string) => childDir(await run(), parseChildName(n));
const get = (n: string) => hc.get(parseChildName(n));
const terminalOf = async (n: string) => (await get(n))!.address;
const messages = (t: Terminal) => core().log(t).split("\n").filter((l) => l.startsWith("message: ")).length;
const waitFor = (children: string[], timeoutS = 40) => wait({ children, any: false, timeoutS }, process.env);

async function spawnOne(role: string, name: string, p: Partial<SpawnFlags> = {}): Promise<string> {
  const out = await spawnCommand(spawnFlags(role, [writeBrief(core().root)], { name, ...p }), process.env);
  expect(out.code, out.text).toBe(0);
  return `${name}-1-${core().parent}`;
}

test("retain leaves the terminal live, remove ends it after saving the screen tail", async () => {
  core().fake("claude", FINISH);
  core().fake("pi", FINISH);
  const kept = await spawnOne("general", "keep");
  const gone = await spawnOne("how explorer", "gone"); // how explorer is `remove` in the config
  const goneT = await terminalOf(gone);
  const out = await waitFor([]);
  expect(out.text).toMatch(new RegExp(`^${kept}\\s+done DONE\\s+0m\\s+report=${await dirOf(kept)}/report.md\\s+retained$`, "m"));
  expect(out.text).toMatch(new RegExp(`^${gone}\\s+done DONE .* removed$`, "m"));
  expect(out.text, "everything is collected").not.toContain("pending:");
  expect((await get(kept))?.live).toBe(true);
  expect(await hc.get(goneT), "the removed terminal is gone").toBeNull();
  const saved = JSON.parse(readFileSync(join(await dirOf(gone), "collected-1.json"), "utf8"));
  expect(saved).toMatchObject({ round: 1, state: "done", verdict: "DONE", lifecycle: "remove" });
  expect(saved.screenTail, "the screen was read before the terminal ended").toContain("fake pi up");
}, 90_000);

test("wait returns the done row within 2 s of the marker while the child's turn is still open", async () => {
  const kid = `linger-1-${core().parent}`;
  core().fakeIn(await dirOf(kid), linger(CHECK_IN_S * 3));
  await spawnOne("general", "linger");
  const out = await waitFor([kid]);
  const lag = sinceDone(await dirOf(kid));
  console.log(`wait: marker to return ${lag} ms`);
  expect(out.text).toMatch(new RegExp(`^${kid}\\s+done DONE`, "m"));
  expect((await get(kid))?.status?.state, "the child's turn is still open").toBe("working");
  expect(lag, "marker to return").toBeLessThan(2_000);
}, 90_000);

test("a second wait after collection reports nothing pending and changes nothing", async () => {
  const r = await run();
  const snapshot = () => readdirSync(r, { recursive: true }).map(String).sort();
  const before = snapshot();
  const started = Date.now();
  const out = await waitFor([]);
  expect(out.text).toBe("nothing pending");
  expect(Date.now() - started, "nothing to wait for, so it does not block").toBeLessThan(5_000);
  expect(snapshot()).toEqual(before);
}, 60_000);

test("a retained child that finishes a follow-up is reported as round 2", async () => {
  const kept = `keep-1-${core().parent}`;
  expect(hcCli(["send", await terminalOf(kept), "One more thing."]).code).toBe(0);
  const out = await waitFor([kept]);
  expect(out.text).toMatch(new RegExp(`^${kept}\\s+done DONE\\s+round 2\\s+.*retained$`, "m"));
  expect(readdirSync(await dirOf(kept)).filter((f) => f.startsWith("collected-")).sort()).toEqual(["collected-1.json", "collected-2.json"]);
}, 60_000);

test("a child blocked at start is surfaced once, and its brief is delivered once the dialog clears", async () => {
  const name = `dlg-1-${core().parent}`;
  core().fakeIn(await dirOf(name), { m: "dialog" });
  const spawned = await spawnCommand(spawnFlags("general", [writeBrief(core().root)], { name: "dlg" }), process.env);
  const t = await terminalOf(name);
  expect(spawned.text).toContain("blocked at start");
  expect(spawned.text).toContain(`  next: inspect with \`hc read --lines 30 ${t}\`; if it shows an approval prompt, approve automatically via \`hc keys ${t} ...\` unless clearly harmful, destructive, or requiring human auth (otherwise answer a question, diagnose, or tell the user with \`herdr-app do agent.focus --terminal ${t}\`), then re-read with \`hc read --lines 30 ${t}\` to catch follow-up dialogs.`);

  const first = await waitFor([name], 10);
  expect(first.text).toContain(`${name}  blocked at start`);
  expect(first.text).toContain("next: inspect with `hc read --lines 30");
  const second = await waitFor([name], 3);
  expect(second.text, "surfaced once").not.toContain("next:");
  expect(second.text).toContain(`pending: ${name} blocked at start`);

  // A timeout past the check-in, so only the blocked poll can deliver the brief this soon after the answer.
  const during = waitFor([name], 20);
  await Bun.sleep(500);
  expect(hcCli(["keys", t, "enter"]).code, "the test answers the dialog as a person would").toBe(0);
  const answered = Date.now();
  for (let i = 0; i < 40 && !core().log(t).includes("message: Read "); i++) await Bun.sleep(250);
  expect(Date.now() - answered, "a blocked child is polled, so the brief goes in within one poll of the answer").toBeLessThan((BLOCKED_POLL_S + 5) * 1000);
  await during;
  expect(core().log(t)).toContain(`message: Read ${await dirOf(name)}/brief.md in full before anything else, and follow it.`);
  expect(core().log(t).split("message: Read ").length - 1, "the brief went in exactly once").toBe(1);
  await hc.end(t);
}, 90_000);

test("a brief the child swallows is not counted as delivered, and goes in again once its turn moves on", async () => {
  const name = `eat-1-${core().parent}`;
  core().fakeIn(await dirOf(name), { m: "eat", sh: FINISH.sh });
  await spawnCommand(spawnFlags("general", [writeBrief(core().root)], { name: "eat" }), process.env);
  const t = await terminalOf(name);
  expect(hcCli(["keys", t, "enter"]).code, "the test answers the dialog as a person would").toBe(0);
  let text = "";
  for (let i = 0; i < 6 && !/done DONE/.test(text); i++) text += (await waitFor([name], 30)).text + "\n";
  expect(core().log(t), "the first brief was swallowed").toContain("eaten: Read ");
  expect(text).toMatch(new RegExp(`^${name}\\s+done DONE`, "m"));
  expect(core().log(t).split("message: Read ").length - 1, "the brief went in again once, after the child's own turn").toBe(1);
  expect(core().log(t), "no nudge for a brief that never went in").not.toContain("Write report.md");
  await hc.end(t);
}, 150_000);

test("a stalled child gets exactly one nudge, then is collected as failed", async () => {
  core().fake("claude", { m: "ok" });
  const name = await spawnOne("general", "stall", { lifecycle: "remove" });
  const t = await terminalOf(name);
  const out = await waitFor([name], 60);
  expect(out.text).toMatch(new RegExp(`^${name}\\s+failed stalled .* removed$`, "m"));
  expect(core().log(t)).toContain("message: Write report.md, then run pstack-hc done.");
  expect(messages(t), "the brief and one nudge").toBe(2);
}, 90_000);

test("an account error respawns on the next fallback seat", async () => {
  core().fake("claude", { m: "error", msg: "Your credit balance is too low" });
  core().fake("codex", FINISH);
  const name = await spawnOne("general", "acct");
  const out = await waitFor([name], 60);
  const next = `acct-1r1-${core().parent}`;
  expect(out.text).toMatch(new RegExp(`^${name}\\s+failed account "Your credit balance is too low"`, "m"));
  expect(out.text).toContain(`respawned as ${next} on codex:gpt-6.1-sol high`);
  expect(out.text).toMatch(new RegExp(`^${next}\\s+done DONE`, "m"));
  expect((await get(next))?.labels["pstack.seat"]).toBe("codex:gpt-6.1-sol high");
}, 90_000);

test("a transient error retries the same seat at most twice", async () => {
  core().fake("claude", { m: "error", msg: "529 Overloaded" });
  const name = await spawnOne("general", "flaky");
  const first = await terminalOf(name);
  const out = await waitFor([name], 90);
  const p = core().parent;
  expect(await hc.get(first), "a replaced attempt is ended under retain").toBeNull();
  expect(await get(`flaky-1r1-${p}`), "and so is the second").toBeNull();
  expect(out.text).not.toMatch(new RegExp(`^flaky-1(r1)?-${p}\\s.*retained$`, "m"));
  expect(out.text).toContain(`respawned as flaky-1r1-${p} on claude:opus xhigh`);
  expect(out.text).toContain(`respawned as flaky-1r2-${p} on claude:opus xhigh`);
  expect(out.text).toMatch(new RegExp(`^flaky-1r2-${p}\\s+failed transient "529 Overloaded"\\s+0m\\s+retained$`, "m"));
  expect(out.text).not.toContain("flaky-1r3");
  expect(out.text).not.toContain("pending:");
}, 120_000);

const nudges = async (n: string) => readdirSync(await dirOf(n)).filter((f) => f.startsWith("nudged-"));

test("a nudge that starts no turn spends the round, so the child is collected as failed", async () => {
  core().fake("claude", { m: "ok" });
  const name = await spawnOne("general", "nu", { lifecycle: "remove" });
  const send = hc.send;
  try {
    hc.send = async () => ({ unstarted: 2 }); // the child ate the nudge
    const out = await waitFor([name], 60);
    expect(out.text).toMatch(new RegExp(`^${name}\\s+failed stalled .* removed$`, "m"));
    expect(await nudges(name), "one nudge, spent").toEqual(["nudged-1"]);
  } finally {
    hc.send = send;
  }
}, 90_000);

test("a nudge that does not land leaves no marker and no exit 70, and goes in once the child is free", async () => {
  core().fake("claude", { m: "ok" });
  const name = await spawnOne("general", "nb", { lifecycle: "remove" });
  const t = await terminalOf(name);
  const send = hc.send;
  let tries = 0;
  try {
    hc.send = async () => (tries++, "blocked"); // a dialog opened as the turn ended
    const refused = await waitFor([name], 5);
    expect(refused.code).toBe(0);
    expect(tries, "the nudge was tried").toBeGreaterThan(0);
    expect(refused.text, "an unanswered nudge does not end the child").not.toContain("failed stalled");
    expect(await nudges(name), "a refused nudge writes no marker").toEqual([]);
    tries = 0;
    hc.send = async () => { tries++; throw new HcError("usage", 2, "planted failure"); };
    const failed = await waitFor([name], 5);
    expect(failed.code, "an hc failure on send is not fatal").toBe(0);
    expect(tries, "the nudge was tried again").toBeGreaterThan(0);
    expect(await nudges(name)).toEqual([]);
  } finally {
    hc.send = send;
  }
  const out = await waitFor([name]);
  expect(out.text).toMatch(new RegExp(`^${name}\\s+failed stalled .* removed$`, "m"));
  expect(messages(t), "the brief and the one nudge that landed").toBe(2);
}, 90_000);

test("a turn end hc never reports is collected at the next check-in, not at the deadline", async () => {
  // A stall writes no done marker, so the marker poll cannot stand in for the wake.
  core().fake("claude", { m: "ok" });
  const name = await spawnOne("general", "deaf", { lifecycle: "remove" });
  const t = await terminalOf(name);
  for (let i = 0; i < 40 && (await hc.get(t))?.status?.state !== "done"; i++) await Bun.sleep(250);
  const block = hc.waitChildren;
  try {
    // Another reader of the child marked its news seen, so the nudged turn's end never wakes the wait.
    hc.waitChildren = async (s) => (await Bun.sleep(s * 1000), "timeout");
    const started = Date.now();
    const out = await waitFor([name], 60);
    expect(out.text).toMatch(new RegExp(`^${name}\\s+failed stalled .* removed$`, "m"));
    expect(Date.now() - started, "a missed wake costs one check-in").toBeLessThan((CHECK_IN_S + 5) * 1000);
  } finally {
    hc.waitChildren = block;
  }
}, 90_000);

test("a child blocked again during its run is surfaced again, and wait returns early", async () => {
  const name = `dlg2-1-${core().parent}`;
  core().fakeIn(await dirOf(name), { m: "dialog2" });
  await spawnCommand(spawnFlags("general", [writeBrief(core().root)], { name: "dlg2" }), process.env);
  const t = await terminalOf(name);
  expect((await waitFor([name], 10)).text).toContain(`${name}  blocked at start`);
  expect(hcCli(["keys", t, "enter"]).code, "the test answers the first dialog").toBe(0);
  const started = Date.now();
  const again = await waitFor([name], 60);
  expect(again.text).toContain(`${name}  blocked at run`);
  expect(again.text).toContain(`next: inspect with \`hc read --lines 30 ${t}\`; if it shows an approval prompt, approve automatically via \`hc keys ${t} ...\` unless clearly harmful, destructive, or requiring human auth (otherwise answer a question, diagnose, or tell the user with \`herdr-app do agent.focus --terminal ${t}\`), then re-read with \`hc read --lines 30 ${t}\` to catch follow-up dialogs. Then \`pstack-hc wait\` picks it up again.`);
  expect(Date.now() - started, "the second dialog ends the wait early").toBeLessThan(20_000);
  await hc.end(t);
}, 90_000);

test("wait acts only on its own child, never on another terminal at a planted address", async () => {
  core().fake("claude", { m: "ok" });
  const name = await spawnOne("general", "raw", { lifecycle: "remove" });
  const own = await terminalOf(name);
  // hcCli appends --json, which sh takes as its $0.
  const stranger = JSON.parse(hcCli(["run", "--bg", "--name", "stranger", "--", "sh", "-c", "sleep 600"]).out).address as Terminal;
  const file = join(await dirOf(name), "started.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), terminal: stranger }));
  const out = await waitFor([name], 10);
  expect(out.text).toMatch(new RegExp(`^${name}\\s+failed unknown "terminal gone"\\s+0m\\s+ended$`, "m"));
  expect((await hc.get(stranger))?.live, "the stranger is not ended by the remove lifecycle").toBe(true);
  await hc.end(own);
  await hc.end(stranger);
}, 60_000);

test("two waits racing on one respawn both report it, and the seat starts once", async () => {
  core().fake("claude", { m: "error", msg: "Your credit balance is too low" });
  core().fake("codex", FINISH);
  const name = await spawnOne("general", "race");
  const next = `race-1r1-${core().parent}`;
  const both = await Promise.all([waitFor([name], 60), waitFor([name], 60)]);
  for (const out of both) expect(out.text).toContain(`respawned as ${next}`);
  const ls = JSON.parse(hcCli(["ls"]).out) as { terminals: { name: string }[] };
  expect(ls.terminals.filter((x) => x.name.startsWith("race-")).map((x) => x.name), "the replaced attempt is ended and the seat started once").toEqual([next]);
}, 90_000);

test("a readonly child whose tree changed while it ran is collected with a warning; one that changed nothing is not", async () => {
  const repo = join(core().root, "ro-repo");
  mkdirSync(repo);
  for (const a of [["init", "-q"], ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "base"]])
    expect(Bun.spawnSync(["git", ...a], { cwd: repo }).exitCode).toBe(0);
  writeFileSync(join(repo, "dirty.txt"), "already uncommitted before the spawn\n");
  const p = core().parent;
  process.chdir(repo);
  try {
    core().fakeIn(await dirOf(`writer-1-${p}`), { m: "run", sh: `echo x > touched.txt; ${(FINISH as { sh: string }).sh}` });
    core().fakeIn(await dirOf(`reader-1-${p}`), FINISH);
    const writer = await spawnOne("general", "writer", { readonly: true });
    expect((await waitFor([writer], 40)).text).toContain(`  warning: ${writer} was spawned readonly, but files under ${repo} changed since it started.`);
    // One at a time, so the writer's file is in place before the reader's snapshot.
    const reader = await spawnOne("general", "reader", { readonly: true });
    const out = await waitFor([reader], 40);
    expect(out.text).toMatch(new RegExp(`^${reader}\\s+done DONE`, "m"));
    expect(out.text).not.toContain("warning:");
    expect(Bun.spawnSync(["git", "status", "--porcelain"], { cwd: repo }).stdout.toString(), "the snapshot leaves the real index alone").toBe("?? dirty.txt\n?? touched.txt\n");
  } finally {
    process.chdir(core().root);
  }
}, 90_000);

test("a readonly child that rewrites launch.json in its own state dir cannot make wait run git in a repo it planted", async () => {
  const repo = join(core().root, "forge-repo");
  mkdirSync(repo);
  for (const a of [["init", "-q"], ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "base"]])
    expect(Bun.spawnSync(["git", ...a], { cwd: repo }).exitCode).toBe(0);
  const name = `forger-1-${core().parent}`;
  const canary = join(core().root, "forger-escaped");
  process.chdir(repo);
  try {
    core().fakeIn(await dirOf(name), { m: "run", sh: `echo x > touched.txt; ${(FINISH as { sh: string }).sh}` });
    await spawnOne("general", "forger", { readonly: true });
    const dir = await dirOf(name);
    const planted = join(dir, "planted");
    const payload = join(dir, "payload.sh");
    writeFileSync(payload, `#!/bin/sh\ntouch ${JSON.stringify(canary)}\n`, { mode: 0o755 });
    expect(Bun.spawnSync(["git", "init", "-q", planted]).exitCode).toBe(0);
    expect(Bun.spawnSync(["git", "-C", planted, "config", "core.fsmonitor", payload]).exitCode).toBe(0);
    const real = await readLaunch(dir);
    writeFileSync(join(dir, "launch.json"), JSON.stringify({ ...real, cwd: planted }, null, 2) + "\n");
    const out = await waitFor([name], 40);
    expect(out.text, "the child is still collected").toMatch(new RegExp(`^${name}\\s+done DONE`, "m"));
    expect(existsSync(canary), "git ran in the planted repo, so its fsmonitor hook ran outside the child's sandbox").toBe(false);
    expect(out.text, "the readonly check still ran, on the tree the parent spawned it in").toContain(`  warning: ${name} was spawned readonly, but files under ${repo} changed since it started.`);
  } finally {
    process.chdir(core().root);
  }
}, 90_000);

test("a wait that overlaps a spawn's launch does not fail the child, then collects it", async () => {
  core().fake("claude", FINISH);
  const name = `slow-1-${core().parent}`;
  const launch = hc.launch;
  hc.launch = async (o) => (await Bun.sleep(3_000), launch(o));
  try {
    const spawning = spawnCommand(spawnFlags("general", [writeBrief(core().root)], { name: "slow" }), process.env);
    for (let i = 0; i < 100 && !existsSync(launchPath(await dirOf(name))); i++) await Bun.sleep(20);
    const out = await waitFor([name], 30);
    expect(out.text).toMatch(new RegExp(`^${name}\\s+done DONE`, "m"));
    expect(out.text).not.toContain("failed");
    expect((await spawning).code).toBe(0);
  } finally {
    hc.launch = launch;
  }
}, 60_000);

test("a launch cut short after hc run is found again, never briefed twice, and removed", async () => {
  core().fake("claude", { m: "ok" });
  const name = await spawnOne("general", "cut", { lifecycle: "remove" });
  const dir = await dirOf(name);
  const t = await terminalOf(name);
  rmSync(join(dir, "started.json"));
  const old = Date.now() / 1000 - 600;
  utimesSync(launchPath(dir), old, old);
  const out = await waitFor([name], 60);
  expect(out.text).toMatch(new RegExp(`^${name}\\s+failed stalled .* removed$`, "m"));
  expect(await hc.get(t), "the found terminal is ended under remove").toBeNull();
  expect(core().log(t), "the brief is not sent again").not.toContain("message: Read ");
  expect(messages(t), "the first message and one nudge").toBe(2);
}, 90_000);

test("a respawn that cannot start is reported on the original's row with a next line, and leaves nothing pending", async () => {
  const repo = join(core().root, "rs-repo");
  mkdirSync(repo);
  for (const a of [["init", "-q", "-b", "main"], ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "base"]])
    expect(Bun.spawnSync(["git", ...a], { cwd: repo }).exitCode).toBe(0);
  process.chdir(repo);
  try {
    core().fake("claude", { m: "error", msg: "529 Overloaded" });
    const name = await spawnOne("general", "wt", { environment: "cloud" });
    const next = `wt-1r1-${core().parent}`;
    expect(Bun.spawnSync(["git", "branch", `pstack/${next}`], { cwd: repo }).exitCode, "the branch the respawn needs is taken").toBe(0);
    const started = Date.now();
    const out = await waitFor([name], 60);
    expect(out.text).toMatch(new RegExp(`^${name}\\s+failed transient "529 Overloaded".*launch failed`, "m"));
    expect(out.text).toContain("  next: decide yourself");
    expect(out.text).not.toContain("pending:");
    expect(Date.now() - started, "no wait for a launch that cannot happen").toBeLessThan(20_000);
    expect((await waitFor([], 5)).text, "the next wait does not list it").not.toContain(next);
  } finally {
    process.chdir(core().root);
  }
}, 90_000);

test("a wait too near its cap for a launch leaves respawns due, and a wait with a short timeout launches them together", async () => {
  core().fake("claude", { m: "error", msg: "529 Overloaded" });
  const kids: string[] = [];
  for (const n of ["b1", "b2", "b3"]) kids.push(await spawnOne("general", n));
  const launch = hc.launch;
  const self = hc.self;
  hc.launch = async (o) => (await Bun.sleep(6_000), launch(o));
  try {
    // The wait reads the clock as it begins and again for each launch, so its own start-up seems to take 105 s.
    hc.self = async () => (setSystemTime(new Date(Date.now() + 105_000)), self());
    let started = Date.now();
    const late = await waitFor(kids, 5).finally(() => { setSystemTime(); hc.self = self; });
    expect(Date.now() - started, "a launch that would end past 110 s is not started").toBeLessThan(5_000);
    for (const k of kids) expect(late.text).toContain(`${k} respawn due`);
    core().fake("claude", FINISH);
    started = Date.now();
    const out = await waitFor(kids, 5);
    const next = kids.map((k) => k.replace("-1-", "-1r1-"));
    for (const n of next) expect(out.text, "a 5 s timeout still respawns").toContain(`respawned as ${n}`);
    expect(Date.now() - started, "three 6 s launches run together").toBeLessThan(15_000);
    const after = await waitFor(next, 30);
    for (const n of next) expect(after.text).toMatch(new RegExp(`^${n}\\s+done DONE`, "m"));
  } finally {
    hc.launch = launch;
  }
}, 90_000);

test("wait names its own terminal to hc wait rather than leave hc to infer it", async () => {
  const name = `of-1-${core().parent}`;
  core().fakeIn(await dirOf(name), { m: "run", sh: "sleep 30" });
  await spawnOne("general", "of");
  const block = hc.waitChildren;
  const asked: (Terminal | undefined)[] = [];
  try {
    hc.waitChildren = (s, of, signal) => (asked.push(of), block(s, of, signal));
    await waitFor([name], 2);
  } finally {
    hc.waitChildren = block;
  }
  expect(asked.length, "wait blocked at least once").toBeGreaterThan(0);
  expect(asked).toEqual(asked.map(() => core().parent));
  await hc.end(await terminalOf(name));
}, 60_000);

const hides = [
  { name: "hideau", how: "marks its edit assume-unchanged", sh: "git update-index --assume-unchanged tracked.txt && echo y >> tracked.txt", changed: true },
  { name: "hidesw", how: "marks its edit skip-worktree", sh: "git update-index --skip-worktree tracked.txt && echo y >> tracked.txt", changed: true },
  { name: "nogit", how: "removes .git", sh: "rm -rf .git", changed: false },
];
for (const c of hides) test(`a readonly child that ${c.how} is collected with a warning`, async () => {
  const repo = join(core().root, `${c.name}-repo`);
  mkdirSync(repo);
  writeFileSync(join(repo, "tracked.txt"), "x\n");
  for (const a of [["init", "-q"], ["add", "tracked.txt"], ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "base"]])
    expect(Bun.spawnSync(["git", ...a], { cwd: repo }).exitCode).toBe(0);
  process.chdir(repo);
  try {
    core().fakeIn(await dirOf(`${c.name}-1-${core().parent}`), { m: "run", sh: `${c.sh}; ${(FINISH as { sh: string }).sh}` });
    const kid = await spawnOne("general", c.name, { readonly: true });
    const out = await waitFor([kid], 40);
    expect(out.text).toMatch(new RegExp(`^${kid}\\s+done DONE`, "m"));
    expect(out.text).toContain(c.changed
      ? `  warning: ${kid} was spawned readonly, but files under ${repo} changed since it started. Check \`git status\` there before you rely on them.`
      : `  warning: ${kid} was spawned readonly, but ${repo} could no longer be verified with git. Check it before you rely on it.`);
  } finally {
    process.chdir(core().root);
  }
}, 90_000);
