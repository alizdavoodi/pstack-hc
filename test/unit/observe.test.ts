import { describe, expect, test } from "bun:test";
import type { ChildFiles, ChildName, Launch } from "../../src/child.ts";
import type { AbsPath } from "../../src/config.ts";
import type { HcState, HcTerminal, Terminal } from "../../src/hc.ts";
import { parseHcTerminal } from "../../src/hc.ts";
import { classify, newsKey, nextAction, observe } from "../../src/observe.ts";
import type { ChildState } from "../../src/observe.ts";
import type { ResolvedSeat, RoleName } from "../../src/roles.ts";

const fixture = (name: string) => Bun.file(`${import.meta.dir}/fixtures/core/${name}`).text();
const report = "/s/c/report.md" as AbsPath;
const codexSeat: ResolvedSeat = { cli: "codex", model: "gpt-6.1-sol", effort: "xhigh", family: "openai", via: "role", pinned: true };
const claudeSeat: ResolvedSeat = { cli: "claude", model: "opus", effort: "xhigh", family: "anthropic", via: "fallback", pinned: true };
const launch: Launch = {
  name: "c-1-t1" as ChildName, role: "arena runners" as RoleName, seat: codexSeat, attempt: 1, replaces: null, argv: ["codex"],
  dir: "/s/c" as AbsPath, cwd: "/repo" as AbsPath, bin: "/b/pstack-hc" as AbsPath, readonly: false, isolate: null, persona: null, blind: null,
  maySpawn: false, depth: 1, lifecycle: "retain", parent: "t1" as Terminal,
};
const files = (p: Partial<ChildFiles> = {}): ChildFiles => ({
  doneRounds: 0, collectedRounds: 0, lastVerdict: null, started: { terminal: "t9" as Terminal, sent: true, turn: 1 },
  launchFailed: null, launching: false, delivered: false, unstarted: new Set(), nudgedTurn: null, surfaced: new Set(), respawnedAs: null, replaced: null, told: new Set(), ...p,
});
const term = (state: HcState | null, p: Partial<HcTerminal> = {}): HcTerminal => ({
  address: "t9" as Terminal, name: "c-1-t1", live: true, status: state && { state, msg: null, app: "codex", kind: null },
  turn: 1, parent: "t1" as Terminal, labels: {}, argv: [], firstSent: true, created: 1, session: null, ...p,
});
const unsent = { started: { terminal: "t9" as Terminal, sent: false, turn: 0 } };
const left = { started: { terminal: "t9" as Terminal, sent: null, turn: 0 } };

describe("observe, first match wins", () => {
  test.each<[string, HcTerminal | null, ChildFiles, ChildState]>([
    ["a new done marker beats a dead terminal", null, files({ doneRounds: 1, lastVerdict: "PASS" }), { s: "done", verdict: "PASS", report }],
    ["a done marker with no verdict is DONE", term("done", { turn: 2 }), files({ doneRounds: 2, collectedRounds: 1 }), { s: "done", verdict: "DONE", report }],
    ["a launch in flight", term("working"), files({ started: null, launching: true }), { s: "starting" }],
    ["a launch in flight before its terminal exists", null, files({ started: null, launching: true }), { s: "starting" }],
    ["a launch that failed", null, files({ started: null, launchFailed: "git worktree: no" }), { s: "failed", where: "launch", cls: "unknown", evidence: "git worktree: no" }],
    ["a launch that died before hc run", null, files({ started: null }), { s: "failed", where: "launch", cls: "unknown", evidence: "no terminal and no started record" }],
    ["a launch cut short after hc run, past its first turn", term("idle"), files({ started: null }), { s: "stalled" }],
    ["a launch cut short after hc run, still working", term("working", { turn: 0 }), files({ started: null }), { s: "working" }],
    ["a launch cut short whose first message never went in", term("idle", { turn: 0, firstSent: false }), files({ started: null }), { s: "undelivered" }],
    ["a failed launch whose terminal exists anyway is that terminal", term("working", { turn: 0 }), files({ started: null, launchFailed: "x" }), { s: "working" }],
    ["spawn stopped waiting while hc still holds the first message", term("idle", { turn: 0, firstSent: null }), files(left), { s: "starting" }],
    ["spawn stopped waiting and hc gave up on a silent dialog", term(null, { turn: 0, firstSent: false }), files(left), { s: "blocked", at: "start", episode: "start-0", screen: "", ask: null }],
    ["spawn stopped waiting and hc sent the first message", term("working"), files(left), { s: "working" }],
    ["spawn stopped waiting and the first turn ended", term("done"), files(left), { s: "stalled" }],
    ["terminal gone", null, files(), { s: "failed", where: "exit", cls: "unknown", evidence: "terminal gone" }],
    ["process finished", term("idle", { live: false }), files(), { s: "failed", where: "exit", cls: "unknown", evidence: "exited" }],
    ["status error", term("error"), files(), { s: "failed", where: "error", cls: "unknown", evidence: "exited" }],
    ["blocked after delivery", term("blocked"), files(), { s: "blocked", at: "run", episode: "run-1", screen: "", ask: null }],
    ["blocked before delivery", term("blocked"), files(unsent), { s: "blocked", at: "start", episode: "start-1", screen: "", ask: null }],
    ["a permission prompt carries what it asks", term("blocked", { status: { state: "blocked", msg: "Allow tool: bash Command: ls", app: "omp", kind: "permission" } }), files(),
      { s: "blocked", at: "run", episode: "run-1-cac1ce5f", screen: "", ask: "Allow tool: bash Command: ls" }],
    ["another kind of block asks nothing", term("blocked", { status: { state: "blocked", msg: "Trust this folder?", app: "omp", kind: "question" } }), files(),
      { s: "blocked", at: "run", episode: "run-1", screen: "", ask: null }],
    ["dialog gone, task never went in", term("idle", { turn: 0 }), files(unsent), { s: "undelivered" }],
    ["a delivery that started no turn, at that turn", term("idle", { turn: 0 }), files({ ...unsent, unstarted: new Set([0]) }),
      { s: "blocked", at: "start", episode: "unstarted-0", screen: "", ask: null }],
    ["a delivery that started no turn, once the child's turn moved on", term("idle", { turn: 1 }), files({ ...unsent, unstarted: new Set([0]) }), { s: "undelivered" }],
    ["not sent and not idle", term("working", { turn: 0 }), files(unsent), { s: "blocked", at: "start", episode: "start-0", screen: "", ask: null }],
    ["a redelivered task counts as sent", term("working", { turn: 0 }), files({ ...unsent, delivered: true }), { s: "working" }],
    ["idle past the delivery turn", term("idle", { turn: 2 }), files(), { s: "stalled" }],
    ["done past the delivery turn", term("done", { turn: 2 }), files(), { s: "stalled" }],
    ["idle at the delivery turn", term("idle", { turn: 1 }), files(), { s: "working" }],
    ["idle at the nudge turn: the nudge is not answered yet", term("done", { turn: 3 }), files({ nudgedTurn: 3 }), { s: "working" }],
    ["a nudge that started no turn is past at once", term("idle", { turn: 3 }), files({ nudgedTurn: -1 }), { s: "stalled" }],
    ["idle past the nudge turn", term("done", { turn: 4 }), files({ nudgedTurn: 3 }), { s: "stalled" }],
    ["working", term("working", { turn: 2 }), files(), { s: "working" }],
    ["no status yet", term(null), files(), { s: "working" }],
  ])("%s", (_, t, f, want) => expect(observe(launch, t, f, "", report)).toEqual(want));

  test("two permission asks in one turn are two episodes, and a block with no ask keeps its turn key", () => {
    const ask = (msg: string) => term("blocked", { status: { state: "blocked", msg, app: "omp", kind: "permission" } });
    const first = observe(launch, ask("Allow tool: bash Command: ls"), files(), "", report);
    const second = observe(launch, ask("Allow tool: bash Command: rm x"), files(), "", report);
    expect(first.s === "blocked" && second.s === "blocked" && first.episode !== second.episode).toBe(true);
    expect(observe(launch, term("blocked"), files(), "", report)).toMatchObject({ episode: "run-1", ask: null });
  });

  test("a failure carries status.msg, else the last screen line, as evidence", () => {
    const t = term("error", { status: { state: "error", msg: "HTTP 503", app: "codex", kind: null } });
    expect(observe(launch, t, files(), "x", report)).toMatchObject({ cls: "transient", evidence: "HTTP 503" });
    expect(observe(launch, null, files(), "a\nconnection timed out\n\n", report)).toMatchObject({ cls: "transient", evidence: "connection timed out" });
  });

  test("a done child is never reclassified, so its own 'Unauthorized' output stays a task result", async () => {
    const screen = await fixture("done-unauthorized.screen.txt");
    const t = term("done", { turn: 2, live: false, status: { state: "error", msg: "Unauthorized", app: "codex", kind: null } });
    expect(observe(launch, t, files({ doneRounds: 1, lastVerdict: "ISSUES" }), screen, report)).toEqual({ s: "done", verdict: "ISSUES", report });
  });
});

describe("classify on recorded texts", () => {
  test("pi's provider 429 in status.msg is an account failure", async () => {
    expect(classify(await fixture("pi-429.status-msg.txt"), "")).toBe("account");
  });
  test("status.msg is read before the screen tail", async () => {
    expect(classify(await fixture("omp-429.status-msg.txt"), await fixture("omp-429-retry.screen.txt"))).toBe("account");
  });
  test("the screen tail decides when status.msg says nothing useful", async () => {
    expect(classify(null, await fixture("omp-429-retry.screen.txt"))).toBe("transient");
    expect(classify("exited", await fixture("omp-429-retry.screen.txt"))).toBe("transient");
  });
  test.each([
    ["Your credit balance is too low to access the Anthropic API", "account"],
    ["Error: 401 Unauthorized", "account"],
    ["model gpt-9 not found", "account"],
    ["API Error: 529 Overloaded", "transient"],
    ["429 Too Many Requests", "transient"],
    ["segmentation fault", "unknown"],
  ])("%p is %p", (text, cls) => expect(classify(null, text)).toBe(cls as never));
});

describe("nextAction, one case per row", () => {
  const failed = (cls: "account" | "transient" | "unknown"): ChildState => ({ s: "failed", where: "error", cls, evidence: "e" });
  test.each<[string, ChildState, ChildFiles, Launch, readonly ResolvedSeat[], boolean, ReturnType<typeof nextAction>]>([
    ["starting", { s: "starting" }, files(), launch, [], false, { a: "none" }],
    ["working", { s: "working" }, files(), launch, [], false, { a: "none" }],
    ["undelivered", { s: "undelivered" }, files(), launch, [], false, { a: "deliver" }],
    ["blocked, not yet surfaced", { s: "blocked", at: "start", episode: "start-0", screen: "", ask: null }, files(), launch, [], false, { a: "surface" }],
    ["blocked, this episode surfaced", { s: "blocked", at: "run", episode: "run-2", screen: "", ask: null }, files({ surfaced: new Set(["run-2"]) }), launch, [], false, { a: "none" }],
    ["blocked again after an earlier episode", { s: "blocked", at: "run", episode: "run-2", screen: "", ask: null }, files({ surfaced: new Set(["start-0"]) }), launch, [], false, { a: "surface" }],
    ["done", { s: "done", verdict: "DONE", report }, files(), launch, [], false, { a: "collect" }],
    ["stalled, not nudged this round", { s: "stalled" }, files(), launch, [], false, { a: "nudge" }],
    ["stalled, nudged this round", { s: "stalled" }, files({ nudgedTurn: 2 }), launch, [], false, { a: "collect" }],
    ["transient on the first attempt", failed("transient"), files(), launch, [claudeSeat], false, { a: "respawn", seat: codexSeat, why: "retry 2 of 3: e" }],
    ["transient one attempt under the cap", failed("transient"), files(), { ...launch, attempt: 2 }, [claudeSeat], false, { a: "respawn", seat: codexSeat, why: "retry 3 of 3: e" }],
    ["transient at the attempt cap", failed("transient"), files(), { ...launch, attempt: 3 }, [claudeSeat], false, { a: "collect" }],
    ["transient on a dirty tree", failed("transient"), files(), launch, [], true, { a: "collect" }],
    ["account, chain skips the failed provider", failed("account"), files(), launch, [{ ...codexSeat, via: "fallback" }, claudeSeat], false,
      { a: "respawn", seat: claudeSeat, why: "fallback from codex (openai): e" }],
    ["account, chain exhausted", failed("account"), files(), launch, [{ ...codexSeat, via: "fallback" }], false, { a: "collect" }],
    ["account on a dirty tree", failed("account"), files(), launch, [claudeSeat], true, { a: "collect" }],
    ["unknown failure", failed("unknown"), files(), launch, [claudeSeat], false, { a: "collect" }],
    ["already respawned", failed("transient"), files({ respawnedAs: "c-1r1-t1" as ChildName }), launch, [claudeSeat], false, { a: "collect" }],
  ])("%s", (_, s, f, l, chain, dirty, want) => expect(nextAction(l, s, f, chain, dirty)).toEqual(want));
});

describe("newsKey, one piece of news per key", () => {
  const failed: ChildState = { s: "failed", where: "exit", cls: "unknown", evidence: "e" };
  test.each<[string, ReturnType<typeof nextAction>, ChildState, ChildFiles, string | null]>([
    ["a done round", { a: "collect" }, { s: "done", verdict: "PASS", report }, files({ doneRounds: 2, collectedRounds: 1 }), "r2"],
    ["a failed round after one collected", { a: "collect" }, failed, files({ doneRounds: 1, collectedRounds: 1 }), "r2"],
    ["a blocked episode", { a: "surface" }, { s: "blocked", at: "run", episode: "run-3", screen: "", ask: null }, files(), "run-3"],
    ["a replaced attempt", { a: "collect" }, failed, files({ respawnedAs: "c-1r1-t1" as ChildName }), null],
    ["a nudge is no news", { a: "nudge" }, { s: "stalled" }, files(), null],
  ])("%s", (_, a, s, f, want) => expect(newsKey(a, s, f)).toBe(want));
});

test("hc's record says whether it still holds a template's first message", () => {
  const first = (j: Record<string, unknown>) => parseHcTerminal({ address: "t9", turn: 0, state: "live", ...j }).firstSent;
  expect(first({}), "no first_message and no turn: in flight").toBeNull();
  expect(first({ status: { state: "idle" } }), "ready, still being typed").toBeNull();
  expect(first({ first_message: { sent: false, reason: "never ready" } })).toBe(false);
  expect(first({ turn: 1, status: { state: "done" } }), "a turn means it went in").toBe(true);
  expect(first({ status: { state: "working" } })).toBe(true);
});
