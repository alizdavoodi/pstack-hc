import { createHash } from "node:crypto";
import type { AbsPath } from "./config.ts";
import type { ChildFiles, Launch } from "./child.ts";
import type { HcTerminal } from "./hc.ts";
import type { ResolvedSeat } from "./roles.ts";

export const VERDICTS = ["DONE", "PASS", "ISSUES", "BLOCKED"] as const;
export type Verdict = (typeof VERDICTS)[number];
export type FailureClass = "account" | "transient" | "unknown";
export type ChildState =
  | { s: "starting" } // spawn is still launching it, or hc still holds its first message after spawn stopped waiting
  | { s: "working" } | { s: "done"; verdict: Verdict; report: AbsPath }
  // Someone must answer its dialog. Never forced. One surface per episode. `ask` is what a permission prompt wants to run.
  | { s: "blocked"; at: "start" | "run"; episode: string; screen: string; ask: string | null }
  | { s: "undelivered" } // the dialog is gone, the launch task never went in
  | { s: "stalled" } // turn ended past delivery, no new done marker
  | { s: "failed"; where: "launch" | "exit" | "error"; cls: FailureClass; evidence: string };
export type Action = { a: "none" | "surface" | "deliver" | "nudge" | "collect" } | { a: "respawn"; seat: ResolvedSeat; why: string };

/** Which process may carry out an action. Invariant: no action belongs to two hands, so two callers holding one hand
 *  each never repeat each other's work. */
export type Hand = "parent" | "tool";
export const HAND = {
  none: null, collect: "parent", surface: "parent", deliver: "tool", nudge: "tool", respawn: "tool",
} as const satisfies Record<Action["a"], Hand | null>;

/** The round a collect of this state records: a done round, else the round after the last done or collected one. */
export const collectRound = (s: ChildState, f: ChildFiles) => (s.s === "done" ? f.doneRounds : Math.max(f.doneRounds, f.collectedRounds) + 1);

/** The identity of one piece of news for the parent, or null when the action is no reason to tell it. Pure. */
export function newsKey(a: Action, s: ChildState, f: ChildFiles): string | null {
  if (a.a === "surface" && s.s === "blocked") return s.episode;
  // A replaced attempt's row rides along with its replacement's collect, unless the replacement never started.
  if (a.a === "collect" && (!f.respawnedAs || f.replaced?.failed)) return `r${collectRound(s, f)}`;
  return null;
}

const MAX_ATTEMPTS = 3;
export const NUDGE = "Write report.md, then run pstack-hc done.";
export const BLIND_NUDGE = "Write .pstack/report.md, then end your turn.";

/** Pure; first match wins. `report` is reportPath(l.dir), passed in so this module names no state file. */
export function observe(l: Launch, t: HcTerminal | null, f: ChildFiles, screenTail: string, report: AbsPath): ChildState {
  if (f.doneRounds > f.collectedRounds) return { s: "done", verdict: f.lastVerdict ?? "DONE", report };
  if (!f.started && f.launching) return { s: "starting" };
  // A launch cut short after `hc run` made its terminal: hc's record stands in, as it does once spawn stopped waiting.
  const started = f.started ?? (t && { sent: null, turn: 0 });
  if (!started) return { s: "failed", where: "launch", cls: "unknown", evidence: f.launchFailed ?? "no terminal and no started record" };
  const failed = (where: "exit" | "error"): ChildState => {
    const msg = t?.status?.msg ?? null;
    return { s: "failed", where, cls: classify(msg, screenTail), evidence: msg ?? lastLine(screenTail) ?? (t ? "exited" : "terminal gone") };
  };
  if (!t || !t.live) return failed("exit");
  const state = t.status?.state ?? null;
  if (state === "error") return failed("error");
  const sent = f.delivered || (started.sent ?? t.firstSent);
  if (sent === null) return { s: "starting" };
  const blocked = (at: "start" | "run", episode = blockedEpisode(at, t.turn, permissionAsk(t))): ChildState => ({ s: "blocked", at, episode, screen: screenTail, ask: permissionAsk(t) });
  if (state === "blocked") return blocked(sent ? "run" : "start");
  // A delivery that started no turn is never typed again into the same turn; a person looks, or the child moves on.
  if (!sent && state === "idle") return f.unstarted.has(t.turn) ? blocked("start", `unstarted-${t.turn}`) : { s: "undelivered" };
  if (!sent) return blocked("start");
  // All four CLIs end a turn as `done` (measured), but an ended turn reported as `idle` still counts. A nudge is
  // answered only by a turn after it.
  if ((state === "idle" || state === "done") && t.turn > (f.nudgedTurn ?? started.turn)) return { s: "stalled" };
  return { s: "working" };
}

/** One episode per prompt: two permission asks in one turn are two pieces of news. The hex suffix keeps the key safe in
 *  a marker filename, and a block with no ask keeps the plain `${at}-${turn}` key. */
export const blockedEpisode = (at: "start" | "run", turn: number, ask: string | null): string =>
  ask ? `${at}-${turn}-${createHash("sha256").update(ask).digest("hex").slice(0, 8)}` : `${at}-${turn}`;

/** hc's status message for a permission block, which names what the child wants to run; null for any other block. */
export const permissionAsk = (t: HcTerminal | null): string | null =>
  t?.status?.state === "blocked" && t.status.kind === "permission" ? t.status.msg ?? "" : null;

export const lastLine =(text: string) => text.split("\n").map((x) => x.trim()).findLast(Boolean) ?? null;

// Account: retrying the same provider will not help, so the chain moves on. A plain 429 is transient,
// but a 429 that says a usage limit or quota was reached is the account (measured on pi and omp).
const ACCOUNT = /credit balance|usage limit|quota|billing|insufficient|unauthori[sz]ed|\b401\b|\b403\b|invalid (api )?key|api key|authenticat|not logged in|log ?in required|subscription|upgrade for higher limits|model .{0,40}(not found|not available|not supported|does not exist)|no access to model|does not have access/i;
const TRANSIENT = /\b429\b|rate.?limit|too many requests|overloaded|\b5(00|02|03|04|29)\b|timed? ?out|ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket hang up|network|temporar|try again/i;

const classifyText = (text: string): FailureClass => (ACCOUNT.test(text) ? "account" : TRANSIENT.test(text) ? "transient" : "unknown");

/** Reads hc's `status.msg` first, the screen tail second. Only for a terminal that exited or reports error. */
export function classify(statusMsg: string | null, screenTail: string): FailureClass {
  const fromMsg = statusMsg ? classifyText(statusMsg) : "unknown";
  return fromMsg !== "unknown" ? fromMsg : classifyText(screenTail);
}

/** Pure. `chain` is the fallback seats still untried; `dirty` means the child left uncommitted work. */
export function nextAction(l: Launch, s: ChildState, f: ChildFiles, chain: readonly ResolvedSeat[], dirty: boolean): Action {
  switch (s.s) {
    case "starting": case "working": return { a: "none" };
    case "undelivered": return { a: "deliver" };
    case "blocked": return { a: f.surfaced.has(s.episode) ? "none" : "surface" };
    case "done": return { a: "collect" };
    case "stalled": return { a: f.nudgedTurn === null ? "nudge" : "collect" };
    case "failed": {
      if (f.respawnedAs || dirty) return { a: "collect" };
      if (s.cls === "transient" && l.attempt < MAX_ATTEMPTS) return { a: "respawn", seat: l.seat, why: `retry ${l.attempt + 1} of ${MAX_ATTEMPTS}: ${s.evidence}` };
      const next = s.cls === "account" ? chain.find((c) => c.family === null || c.family !== l.seat.family) : undefined;
      if (next) return { a: "respawn", seat: next, why: `fallback from ${l.seat.cli} (${l.seat.family ?? "unknown family"}): ${s.evidence}` };
      return { a: "collect" };
    }
  }
}
