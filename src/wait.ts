import {
  ageMs, blockedRows, childDir, claim, collectedPath, deliverText, doneMarkers, fallbackChain, isDirty, listChildren, loadPort, parentSeat,
  parentTag, parseChildName, quote, readChildFiles, readLaunch, readTask, refusal, reportPath, respawnLaunch, runDir, seatText, spawn, table,
  treeChanged, writeCollected, writeMarker, writeReplaced,
} from "./child.ts";
import { join } from "node:path";
import { locate, parseAbsPath } from "./config.ts";
import type { ChildFiles, ChildName, Grants, Launch } from "./child.ts";
import type { AbsPath, Config, Env, Outcome } from "./config.ts";
import { hc, hcSocket, HcError, LAUNCH_WAIT_S, parseTerminal, sessionKey, shq, templateDir } from "./hc.ts";
import type { HcState, HcTerminal, Terminal } from "./hc.ts";
import { collectRound, HAND, newsKey, NUDGE, nextAction, observe } from "./observe.ts";
import type { ChildState, Hand } from "./observe.ts";
import type { ResolvedSeat } from "./roles.ts";

/** --timeout bounds only the block for news. The hard cap is the shell tool that kills a command at 120 s, so a launch or a
 *  send starts whenever its worst case ends within MAX_WAIT_S + GRACE_S of the start, and every wait can act in its first 50 s. */
export const MAX_WAIT_S = 100;
const GRACE_S = 10;
/** hc holds a send up to 60 s for a person's unfinished draft in the child, and has no option to shorten it (hc manual). */
const SEND_S = 60;
/** A child leaving a start-up dialog only turns idle, which wakes no `hc wait --children`, so a blocked child is polled. */
export const BLOCKED_POLL_S = 3;
/** hc wakes a wait only for a turn end the parent has not seen, and any `hc get` or `hc read` of that child by the same
 *  parent marks it seen (measured), for example a second `pstack-hc wait`. So no block outlasts a check-in, which is all a missed wake costs. */
export const CHECK_IN_S = 10;
const SCREEN_LINES = 40;
/** How often a block looks for a new done marker. */
const MARKER_POLL_MS = 250;

/** Blocks for news of `of`'s children (the caller's by default) until hc reports one, `timeoutS` passes, `closed` holds, or a
 *  done marker not in `seen` appears under `run`. `done` never calls hc and a child writes its marker seconds before its turn ends, so
 *  hc alone would leave the marker to the next check-in. `seen` is taken before the pass, so a marker written during it
 *  also wakes. The hc wait starts before the first await, so a send made after the call is reported to it. */
async function block(run: AbsPath, seen: ReadonlySet<string>, timeoutS: number, of: Terminal, closed?: () => boolean) {
  const stop = new AbortController();
  const news = hc.waitChildren(timeoutS, of, stop.signal);
  for (;;) {
    const r = await Promise.race([news, Bun.sleep(MARKER_POLL_MS).then(() => null)]);
    if (r) return r;
    if (closed?.() || [...await doneMarkers(run)].some((m) => !seen.has(m))) {
      stop.abort();
      return news;
    }
  }
}

/** `pstack-hc wait` argv. Empty `children` means every uncollected child of this agent. */
export type WaitFlags = { children: readonly string[]; any: boolean; timeoutS: number };

type Row = string[] | string;
const mins = (ms: number) => `${Math.max(0, Math.floor(ms / 60_000))}m`;
/** A refused or failed send leaves no marker, so the next pass tries again. */
const sendTo = (t: Terminal, text: string) =>
  hc.send(t, text).catch((e: unknown) => { if (e instanceof HcError) return "failed" as const; throw e; });

/** A delivery or nudge queued by a pass: `ok` is its pending item once started, `due` when it did not fit. */
type Send = { ok: string; due: string; run: () => Promise<unknown> };
/** A respawn whose name this wait claimed, launched with the rest of its pass. */
type Respawn = { l: Launch; f: ChildFiles; s: ChildState; tail: string; next: Launch; why: string; skipped: readonly string[] };

/** Fallback seats not yet tried along this child's respawn line, by seat and by family. A seat plan would refuse counts
 *  as tried, and its reason is kept for the row, so a respawn never throws inside wait. */
async function untried(l: Launch, chain: readonly ResolvedSeat[], run: AbsPath, cfg: Config, g: Grants):
  Promise<{ seats: readonly ResolvedSeat[]; skipped: readonly string[] }> {
  const tried: ResolvedSeat[] = [l.seat];
  for (let r = l.replaces; r; ) {
    const prev = await readLaunch(childDir(run, r)).catch(() => null);
    if (!prev) break;
    tried.push(prev.seat);
    r = prev.replaces;
  }
  const open = chain.filter((c) => !tried.some((t) => (t.cli === c.cli && t.model === c.model) || (c.family !== null && t.family === c.family)));
  const why = open.map((c) => refusal(c, cfg, l, g));
  return { seats: open.filter((_, i) => !why[i]), skipped: why.filter((w): w is string => w !== null) };
}

/** Ends the terminal per the lifecycle (screen tail already in hand), then writes collected-<round>.json last. `end` replaces
 *  the lifecycle word in the row; `next` adds the line that hands the task back to the parent. */
async function collect(rows: Row[], l: Launch, f: ChildFiles, s: ChildState, t: HcTerminal | null, tail: string, end: string | null,
  next: boolean, skipped: readonly string[] = []): Promise<void> {
  const round = collectRound(s, f);
  // A replaced attempt is ended whatever the lifecycle, so it never works beside its replacement.
  if (t && (l.lifecycle === "remove" || f.respawnedAs)) await hc.end(t.address);
  const kept = l.lifecycle === "remove" && t ? "removed" : t?.live ? "retained" : "ended";
  const age = mins(await ageMs(l.dir));
  const r = round > 1 ? [`round ${round}`] : [];
  if (s.s === "done") rows.push([l.name, `done ${s.verdict}`, ...r, age, `report=${s.report}`, kept]);
  else {
    const why = s.s === "failed" ? `failed ${s.cls} ${quote(s.evidence)}` : `failed stalled ${quote("ended its turn twice without pstack-hc done")}`;
    rows.push([l.name, why, ...r, age, end ?? kept], ...skipped.map((w) => `  skipped ${w}`));
    if (next) rows.push(
      `  next: decide yourself: do the task, or spawn it again (another --seat if the model failed). Its last screen is in ${collectedPath(l.dir, round)}.`);
  }
  const tree = l.readonly ? await treeChanged(l) : false;
  if (tree === "changed")
    rows.push(`  warning: ${l.name} was spawned readonly, but files under ${l.cwd} changed since it started. Check \`git status\` there before you rely on them.`);
  if (tree === "unreadable")
    rows.push(`  warning: ${l.name} was spawned readonly, but ${l.cwd} could no longer be verified with git. Check it before you rely on it.`);
  await writeCollected(l.dir, {
    round, state: s.s === "stalled" ? "failed" : s.s, verdict: s.s === "done" ? s.verdict : null,
    report: s.s === "done" ? s.report : null, lifecycle: l.lifecycle, screenTail: tail,
  });
}

/** What every pass of one caller shares. `fits` says whether a launch or send of that worst case still fits the budget. */
export type Ctx = {
  self: HcTerminal; run: AbsPath; port: Awaited<ReturnType<typeof loadPort>>; chain: readonly ResolvedSeat[]; grants: Grants;
  fits(worstS: number): boolean;
};
export type Hands = Readonly<Record<Hand, boolean>>;
/** `fresh` holds each parent-hand action seen but not held, keyed by newsKey. */
export type Pass = {
  rows: Row[]; pending: string[]; finished: boolean; surfaced: boolean; blocked: boolean;
  sends: Send[]; respawns: Respawn[]; fresh: { dir: AbsPath; key: string }[];
};

/** `self` is the agent whose children these are: the caller, or the main agent for the watcher. */
export async function context(env: Env, began = Date.now(), owner?: HcTerminal): Promise<Ctx> {
  const port = await loadPort(env);
  const self = owner ?? await hc.self();
  const sock = hcSocket(env);
  return {
    self, run: runDir(env, self), port, chain: await fallbackChain(port.cfg, port.rf, parentSeat(self)),
    grants: { tree: port.pstack, templates: templateDir(env), hcSocket: sock === null ? undefined : parseAbsPath(sock) },
    fits: (worstS) => began + (MAX_WAIT_S + GRACE_S) * 1000 - Date.now() >= worstS * 1000,
  };
}

/** One look at every target. Carries out each action whose hand is held. Mutates `targets` as children settle or are replaced. */
export async function pass(ctx: Ctx, targets: Set<ChildName>, explicit: ReadonlySet<ChildName>, hands: Hands): Promise<Pass> {
  const { self, run, port, chain, grants, fits } = ctx;
  const p: Pass = { rows: [], pending: [], finished: false, surfaced: false, blocked: false, sends: [], respawns: [], fresh: [] };
  const { rows, pending, sends, respawns } = p;
  for (const name of [...targets]) {
    const dir = childDir(run, name);
    const l = await readLaunch(dir); // claim() never leaves a child dir without it
    const before = await readChildFiles(dir);
    // A collected round is not pending. A named one is watched for its next round, never nudged (decision 2).
    const settled = before.collectedRounds > 0 && before.collectedRounds >= before.doneRounds;
    if (settled && !explicit.has(name)) { targets.delete(name); continue; }
    // A launch cut short before started.json still has its terminal under the child's name, which is unique.
    const found = await hc.get(before.started?.terminal ?? name);
    // Read again after the terminal: a child writes done-<n>.json before its turn ends, so a turn end seen here always
    // comes with its marker. Files read before the get would show a turn that ended in between as stalled, and nudge it.
    const f = await readChildFiles(dir);
    // Addresses are reused after a core restart, so only this agent's own child by name counts.
    const t = found && found.name === name && found.parent === self.address ? found : null;
    // `hc get` and `hc read` mark a child's ended turn as seen, and `hc wait --children any` wakes only for unseen news
    // (measured). A read after a get that said working could swallow a turn that ended between them, so the screen is
    // read only for a child the pass will act on. The state never depends on the tail, only its evidence does.
    const quiet = observe(l, t, f, "", reportPath(dir));
    const idle = quiet.s === "working" || quiet.s === "starting";
    const tail = t && !idle ? await hc.read(t.address, SCREEN_LINES).catch(() => "") : "";
    const s = idle ? quiet : observe(l, t, f, tail, reportPath(dir));
    if (settled && s.s !== "done") {
      if (t?.live) pending.push(`${name} ${s.s === "working" ? "working" : "idle"} (round ${f.collectedRounds} collected)`);
      else { rows.push([name, `ended (round ${f.collectedRounds} collected)`]); targets.delete(name); }
      continue;
    }
    const dirty = s.s === "failed" && l.isolate ? await isDirty(l.cwd) : false;
    const open = await untried(l, chain, run, port.cfg, grants);
    const a = nextAction(l, s, f, open.seats, dirty);
    // Only an account fallback reads the chain, so only it explains a seat it passed over.
    const skipped = s.s === "failed" && s.cls === "account" ? open.skipped : [];
    if (s.s === "blocked") p.blocked = true;
    const age = mins(await ageMs(dir));
    const hand = HAND[a.a];
    if (hand && !hands[hand]) {
      if (hand === "tool") pending.push(`${name} ${a.a === "deliver" ? "delivery" : a.a} due`);
      else {
        const key = newsKey(a, s, f);
        if (key && !f.told.has(key)) p.fresh.push({ dir, key });
      }
      continue;
    }
    switch (a.a) {
      case "none":
        pending.push(s.s === "starting" ? `${name} starting` : `${name} ${s.s === "blocked" ? `blocked at ${s.at}` : "working"} ${age}`);
        break;
      case "surface":
        if (s.s === "blocked" && await writeMarker(dir, { m: "surfaced", episode: s.episode })) {
          rows.push(...blockedRows([name], t!.address, s.at, !hands.tool, l.seat.cli, s.ask));
          p.surfaced = true;
        }
        pending.push(`${name} blocked at ${s.s === "blocked" ? s.at : "start"} ${age}`);
        break;
      case "deliver":
        // Sent before the marker: a crash between them repeats one harmless line instead of losing the brief.
        sends.push({ ok: `${name} working ${age}`, due: `${name} delivery due`,
          run: async () => {
            const r = await sendTo(t!.address, deliverText(l));
            if (r === "sent") await writeMarker(dir, { m: "delivered" });
            if (typeof r === "object") await writeMarker(dir, { m: "unstarted", turn: r.unstarted });
          } });
        break;
      case "nudge":
        // Sent before the marker, for the same reason as deliver; the marker records the turn it must outlast.
        sends.push({ ok: `${name} nudged`, due: `${name} nudge due`,
          run: async () => {
            const r = await sendTo(t!.address, NUDGE);
            // A nudge that started no turn still spends the round, and turn -1 lets the child's next pass collect it.
            if (r === "sent" || typeof r === "object") await writeMarker(dir, { m: "nudged", round: f.doneRounds + 1, turn: r === "sent" ? t!.turn : -1 });
          } });
        break;
      case "collect": {
        const by = s.s === "failed" ? f.respawnedAs : null;
        const byFiles = by && !f.replaced ? await readChildFiles(childDir(run, by)) : null;
        // A watcher launching the replacement writes how it went once the launch returns, and the row needs that.
        if (byFiles?.launching) { pending.push(`${name} respawning`); break; }
        // The launch failed but the watcher has not yet recorded it on the original, so this collect carries the failure.
        if (by && byFiles && byFiles.launchFailed !== null) {
          const nextLaunch = await readLaunch(childDir(run, by));
          await collect(rows, l, f, s, t, tail, respawnFailedEnd(nextLaunch, byFiles.launchFailed), true, skipped);
          await settle(nextLaunch);
          targets.delete(name);
          p.finished = true;
          break;
        }
        if (by) targets.add(by);
        const r = by ? f.replaced : null;
        await collect(rows, l, f, r?.s ?? s, t, r?.tail ?? tail, by ? (r?.end ?? `respawned as ${by}`) : null, !f.respawnedAs || !!r?.failed,
          f.respawnedAs ? (r?.skipped ?? []) : skipped);
        targets.delete(name);
        p.finished = true;
        break;
      }
      case "respawn": {
        if (!fits(LAUNCH_WAIT_S)) { pending.push(`${name} respawn due`); break; }
        const next = respawnLaunch(l, a.seat, port.cfg, run, grants);
        const row = `respawned as ${next.name} on ${seatText(a.seat)} (${a.why})`;
        const won = await claim(run, next);
        // A loser of the claim writes the marker too: the winner may have crashed before it did.
        await writeMarker(dir, { m: "respawned-as", name: next.name });
        // Ended whatever the lifecycle, so the replaced attempt never works beside its replacement. After the marker, so a
        // crash here still leaves a wait that collects it as replaced and ends it then.
        if (t) await hc.end(t.address);
        if (won) respawns.push({ l, f, s, tail, next, why: row, skipped });
        else {
          targets.add(next.name);
          await collect(rows, l, f, s, null, tail, row, false, skipped);
          targets.delete(name);
        }
        break;
      }
    }
  }
  return p;
}

/** One pass's respawns launch together, so their hc readiness waits overlap instead of adding up. `end` is the replaced
 *  attempt's row text. */
async function launchRespawns(xs: readonly Respawn[], port: Ctx["port"]): Promise<{ x: Respawn; started: boolean; end: string }[]> {
  if (!xs.length) return [];
  const tasks = new Map(await Promise.all(xs.map(async (x) => [x.next.name, await readTask(x.l.dir)] as const)));
  const launched = await spawn(xs.map((x) => x.next), tasks, port.contract, port.pstack, port.approvals);
  return xs.map((x, i) => {
    const r = launched[i]!;
    return { x, started: r.started !== null, end: r.started ? x.why : respawnFailedEnd(x.next, r.reason) };
  });
}

const respawnFailedEnd = (next: Launch, reason: string | null) =>
  `respawn as ${next.name} on ${seatText(next.seat)} failed: launch failed: ${quote(reason ?? "unknown")}`;

/** A replacement that never started is settled once its original carries the row, so no later pass reports it again. */
const settle = (l: Launch) => writeCollected(l.dir, { round: 1, state: "failed", verdict: null, report: null, lifecycle: l.lifecycle, screenTail: "" });

/** Named children, refused unless each is a child of this run. */
function named(cmd: string, children: readonly string[], all: readonly ChildName[]): ChildName[] | Outcome {
  let names: ChildName[];
  try {
    names = children.map(parseChildName);
  } catch (e) {
    return { code: 1, text: `pstack-hc ${cmd}: refused: ${(e as Error).message}` };
  }
  const strangers = names.filter((n) => !all.includes(n));
  return strangers.length ? { code: 1, text: `pstack-hc ${cmd}: refused: not a child of yours: ${strangers.join(", ")}` } : names;
}

/** The wait loop: a pass with both hands, block in hc.waitChildren, then apply the lifecycle. */
export async function wait(flags: WaitFlags, env: Env): Promise<Outcome> {
  const began = Date.now();
  const ctx = await context(env, began);
  const { run, port, fits } = ctx;
  const all = await listChildren(run);
  const names = named("wait", flags.children, all);
  if (!Array.isArray(names)) return names;
  const explicit = new Set<ChildName>(names);
  const targets = new Set<ChildName>(names.length ? names : all);
  const deadline = began + Math.min(flags.timeoutS, MAX_WAIT_S) * 1000;
  const rows: Row[] = [];

  for (let lastPass = false; ; ) {
    // Watched or polled, never both: a live watcher holds the tool hand, so a brief or nudge never goes in twice.
    const tool = !(await watchers(ctx.self)).length;
    const seen = await doneMarkers(run);
    // hc reports a turn the parent started with `hc send` only to a wait already running, so sends go out after it starts.
    const { rows: passRows, pending, sends, respawns, finished, surfaced, blocked } = await pass(ctx, targets, explicit, { parent: true, tool });
    rows.push(...passRows);
    // One pass's respawns launch together, so their hc readiness waits overlap instead of adding up.
    for (const { x, started, end } of await launchRespawns(respawns, port)) {
      if (started) targets.add(x.next.name);
      await collect(rows, x.l, x.f, x.s, null, x.tail, end, !started, x.skipped);
      if (!started) await settle(x.next);
      targets.delete(x.l.name);
    }
    const sendAll = () => {
      const go = fits(SEND_S);
      for (const x of sends) pending.push(go ? x.ok : x.due);
      return go ? Promise.all(sends.map((x) => x.run())) : Promise.resolve([]);
    };
    const remaining = deadline - Date.now();
    if (lastPass || targets.size === 0 || (flags.any && finished) || surfaced || remaining <= 0) {
      await sendAll();
      if (pending.length) rows.push(`pending: ${pending.join(", ")}`);
      break;
    }
    // `hc send` returns once the turn it started is reported, and a turn that short can end unseen by this wait (measured on
    // the fake); real turns take seconds. Either way the check-in bounds the cost.
    const news = block(run, seen, Math.min(Math.ceil(remaining / 1000), blocked ? BLOCKED_POLL_S : CHECK_IN_S), ctx.self.address);
    await sendAll();
    const why = await news;
    // A message is for the agent to read: one more pass to report what changed, then return.
    if (why === "message") lastPass = true;
  }
  return { code: 0, text: rows.length ? table(rows, 1) : "nothing pending" };
}

/** `pstack-hc collect`: one pass with the parent hand. Never blocks for news and never sends. */
export async function collectCommand(children: readonly string[], env: Env): Promise<Outcome> {
  const ctx = await context(env);
  const all = await listChildren(ctx.run);
  const names = named("collect", children, all);
  if (!Array.isArray(names)) return names;
  const p = await pass(ctx, new Set(names.length ? names : all), new Set(names), { parent: true, tool: false });
  const tail = p.pending.length
    ? [`pending: ${p.pending.join(", ")}`, (await handoff("collect", ctx.self, ctx.port.bin, env)).next]
    : ["nothing pending"];
  return { code: 0, text: [p.rows.length ? table(p.rows, 1) : "nothing new", ...tail].join("\n") };
}

const watchers = async (main: HcTerminal) => (await hc.ls(`pstack.watch=${watchLabels(main)["pstack.watch"]}`)).filter((t) => t.live);

/** Forwarded on the watcher's launch line, because hc starts programs with the core's environment, not the caller's. */
const WATCH_ENV = ["HOME", "PATH", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "PSTACK_HC_TREE", "PSTACK_HC_BIN"] as const;

const watcherName = (parent: Terminal): Terminal => parseTerminal(`pstack-watch-${parentTag(parent)}`);

/** Ping mode: the caller is no pstack-hc child (nobody talks to a child, and it may not wake) and one watcher is live
 *  for it, started here when missing. A watcher that cannot start leaves the caller in poll mode. */
async function ensureWatcher(self: HcTerminal, bin: AbsPath, env: Env): Promise<boolean> {
  if (env.PSTACK_HC_DIR) return false;
  if ((await watchers(self)).length) return true;
  if (await adopt(self)) return true;
  const fwd = Object.fromEntries(WATCH_ENV.flatMap((k) => (env[k] ? [[k, env[k]!]] : [])));
  try {
    await hc.daemon({ name: watcherName(self.address), labels: watchLabels(self), env: fwd, command: [bin, "watch", self.address], parent: self.address });
    return true;
  } catch (e) {
    if (e instanceof HcError) return false;
    throw e;
  }
}

/** The watcher of an agent that closed in this terminal stays, idle and holding its name, because ending it would type an
 *  exit note at the shell prompt (measured). The next agent here takes it over by relabeling it. */
async function adopt(self: HcTerminal): Promise<boolean> {
  if (self.session === null) return false;
  const w = await hc.get(watcherName(self.address));
  const was = Number(w?.labels["pstack.session"]);
  if (!w?.live || w.parent !== self.address || !(was > 1) || running(was)) return false;
  await hc.label(w.address, watchLabels(self));
  return true;
}

export type Handoff = { ping: boolean; next: string };

/** What the caller does after `spawn` or `collect` left children pending, as one `next:` line. */
export async function handoff(after: "spawn" | "collect", self: HcTerminal, bin: AbsPath, env: Env): Promise<Handoff> {
  if (!(await ensureWatcher(self, bin, env)))
    return { ping: false, next: `next: run \`${shq(bin)} wait\` and repeat until it prints no \`pending:\` line. Do not end your turn before that.` };
  return {
    ping: true,
    next: after === "spawn"
      ? `next: end your turn or do other work. The message "${await pingText(env)}" arrives when a child finishes or needs you.`
      : "next: read the reports above, then end your turn or keep working. The next message comes when another child has news.",
  };
}

/** Read from the installed port/, the same file the generator reads, so the text has one copy. */
async function pingText(env: Env): Promise<string> {
  const m: unknown = await import(join(locate(env).port, "terms.mjs"));
  const text = (m as { PING?: unknown }).PING;
  if (typeof text !== "string") throw new Error("port/terms.mjs has no PING");
  return text;
}

/** The labels a watcher carries: the main agent's session key, and the session pid it watches for when known. */
export const watchLabels = (main: HcTerminal): Record<string, string> =>
  ({ "pstack.watch": sessionKey(main), ...(main.session === null ? {} : { "pstack.session": String(main.session) }) });

/** Signal 0 checks a pid without touching it. EPERM means it runs as someone else. */
function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The agent closed while its terminal, a shell, lives on, and hc ends children only with the terminal's own program. */
async function endChildren(run: AbsPath, main: Terminal): Promise<void> {
  for (const name of await listChildren(run)) {
    const t = await hc.get(name);
    if (t?.parent === main && t.labels["pstack.dir"] === childDir(run, name)) await hc.end(t.address);
  }
}

/** `pstack-hc watch <main>`: the tool hand for a main agent's children while nobody waits. Prints no row and collects
 *  nothing. Pings the main agent once per batch of news. Ends the children of an agent that closed, then idles until
 *  the next agent in the terminal relabels it. Returns when the terminal is gone or an older watcher runs. */
export async function watch(main: Terminal, env: Env): Promise<Outcome> {
  const first = await hc.get(main);
  if (!first?.live) return { code: 0, text: `watch: ${main} is gone` };
  const me = process.env.HC_TERMINAL_ID ? parseTerminal(process.env.HC_TERMINAL_ID) : null;
  const text = await pingText(env);
  let ctx = null as Ctx | null;
  let swept = false;
  // A ping the main agent took without starting a turn, kept until its turn or state moves so a stuck one is not typed at again.
  let unstartedPing = null as { turn: number; state: HcState | null } | null;
  // An error ends the watcher on purpose: hc then types its exit note into the main agent, whose `collect` runs the same
  // pass(), shows the fault, and starts a new watcher.
  for (;;) {
    const owner = await hc.get(main);
    if (!owner?.live || owner.created !== first.created) return { code: 0, text: `watch: ${main} is gone` };
    const mine = me ? await hc.get(me) : null;
    // The session comes from this watcher's label, because only the main agent can tell which process it is.
    const label = mine?.labels["pstack.session"];
    const session = label ? Number(label) : null;
    if (ctx?.self.session !== session) {
      ctx = { ...(await context(env, Date.now(), { ...first, session })), fits: () => true };
      swept = false;
      unstartedPing = null;
    }
    const closed = () => session !== null && !running(session);
    if (closed()) {
      if (!swept) await endChildren(ctx.run, main);
      swept = true;
      await Bun.sleep(CHECK_IN_S * 1000);
      continue;
    }
    const peers = (await hc.ls(`pstack.watch=${watchLabels(ctx.self)["pstack.watch"]}`)).filter((t) => t.live && t.address !== me);
    if (mine && peers.some((t) => t.created < mine.created || (t.created === mine.created && t.address < mine.address)))
      return { code: 0, text: `watch: an older watcher runs for ${main}` };
    const seen = await doneMarkers(ctx.run);
    const p = await pass(ctx, new Set(await listChildren(ctx.run)), new Set(), { parent: false, tool: true });
    for (const { x, started, end } of await launchRespawns(p.respawns, ctx.port)) {
      await writeReplaced(x.l.dir, { s: x.s, end, failed: !started, skipped: x.skipped, tail: x.tail });
      if (!started) await settle(x.next);
    }
    const state = owner.status?.state ?? null;
    if (unstartedPing && (owner.turn !== unstartedPing.turn || state !== unstartedPing.state)) unstartedPing = null;
    const held = p.fresh.length > 0 && (state === "working" || state === "blocked" || unstartedPing !== null);
    // hc reports a turn started with `hc send` only to a wait already running, so sends go out after it starts.
    const news = block(ctx.run, seen, p.blocked || p.fresh.length ? BLOCKED_POLL_S : CHECK_IN_S, main, closed);
    // Awaited together so a throw in the sends still leaves `news` handled.
    await Promise.all([news, (async () => {
      await Promise.all(p.sends.map((x) => x.run()));
      // The markers follow the send that was typed, so a refused or failed send leaves the news for the next pass.
      const r = p.fresh.length && !held ? await sendTo(main, text) : null;
      if (r === "sent") for (const { dir, key } of p.fresh) await writeMarker(dir, { m: "told", key });
      else if (typeof r === "object" && r !== null) unstartedPing = { turn: r.unstarted, state };
    })()]);
  }
}
