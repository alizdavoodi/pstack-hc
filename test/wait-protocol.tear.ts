import { assert, choice, host, knownBug, test, type Choice } from "@anomaly/tear/mbt";
import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  childDir, claim, done, listChildren, plan, readChildFiles, readLaunch, readTask,
  reportPath, spawn, writeCollected, writeMarker, writeReplaced,
  type ChildName, type Grants, type Launch, type SpawnFlags,
} from "../src/child.ts";
import type { AbsPath, Config } from "../src/config.ts";
import { hc, type HcTerminal, type Terminal } from "../src/hc.ts";
import type { ResolvedSeat, RoleName, RolesFile } from "../src/roles.ts";
import { pass, type Ctx } from "../src/wait.ts";

type Act =
  | { op: "spawn"; stem: string }
  | { op: "childEvent"; idx: number; kind: "done" | "transient" | "account" | "block1" | "block2" | "approve" | "stall" }
  | { op: "toggleLaunchFail" }
  | { op: "watch" }
  | { op: "watchCommitReplaced" }
  | { op: "collect" }
  | { op: "collectOne"; idx: number };

type Reply =
  | { op: "spawn"; name: string }
  | { op: "childEvent"; applied: boolean; detail?: string }
  | { op: "toggleLaunchFail"; failNextLaunch: boolean }
  | { op: "watch"; respawns: number; fresh: string[] }
  | { op: "watchCommitReplaced"; committed: number; failedRespawns: string[] }
  | { op: "collect"; rows: string[]; surfacedAsks: string[]; collectedNames: string[] };

interface ChildSnap {
  name: string;
  replaces: string | null;
  respawnedAs: string | null;
  collectedRounds: number;
  doneRounds: number;
  live: boolean;
  blockedAsk: string | null;
}

interface Snap {
  children: ChildSnap[];
  failNextLaunch: boolean;
  /** Initial root children whose lineage has all settled (every node has collectedRounds > 0). */
  allSettledRoots: string[];
  /** Root children for which collect() ever printed a final (non-"respawned as") outcome row. */
  parentNotifiedFinal: string[];
  /** For each child, every permission ask that has been shown to the parent. */
  surfacedAsksByChild: Record<string, string[]>;
  /** Whether watch() has respawns whose spawn() wrote started.json/launch-failed but writeReplaced()/settle() has not run yet. */
  hasUncommittedReplaced: boolean;
  /** Whether a watch or collect just ran while a child was blocked on an unsurfaced ask, and neither surfaced nor pinged. */
  missedBlock: string | null;
}

const CONTRACT = readFileSync(join(import.meta.dir, "..", "port", "contract.md"), "utf8");
const APPROVALS = readFileSync(join(import.meta.dir, "..", "port", "approvals.md"), "utf8").trim();

const claudeSeat: ResolvedSeat = { cli: "claude", model: "opus", effort: "high", family: "anthropic", via: "role", pinned: true };
const codexSeat: ResolvedSeat = { cli: "codex", model: "gpt-5", effort: "high", family: "openai", via: "fallback", pinned: true };
const cfg: Config = {
  budget: "large",
  approvals: "auto",
  onDone: "retain",
  onDoneByRole: new Map(),
  roles: new Map(),
  blind: { piExtensions: [] },
};
const rf: RolesFile = { roles: [] };
const grants: Grants = { tree: "/pstack" as AbsPath, templates: "/tpl" as AbsPath };
// Realistic 14-char parent address (hc addresses can be arbitrary [A-Za-z0-9_/-]+).
const PARENT_ADDR = "t1s3p9a8b7c6d5" as Terminal;

interface FakeTerm {
  terminal: HcTerminal;
  screen: string;
}

interface App {
  root: AbsPath;
  run: AbsPath;
  self: HcTerminal;
  ctx: Ctx;
  terms: Map<string, FakeTerm>;
  nextAddr: number;
  failNextLaunch: boolean;
  rootChildren: string[];
  parentNotifiedFinal: Set<string>;
  surfacedAsksByChild: Map<string, Set<string>>;
  pendingSurfaceCheck: [string, string][];
  pendingReplaced: { l: Launch; next: Launch; s: Parameters<typeof writeReplaced>[1]["s"]; skipped: readonly string[]; tail: string; started: boolean; end: string }[];
  missedBlock: string | null;
  origHc: typeof hc extends infer T ? { [K in keyof T]: T[K] } : never;
}

const baseFlags = (stem: string): SpawnFlags => ({
  role: "general",
  briefs: ["b.md"],
  subagentType: null,
  readonly: false,
  environment: null,
  cloudBaseBranch: null,
  effort: null,
  seat: null,
  unlike: null,
  name: stem,
  maySpawn: false,
  lifecycle: "retain",
});

function rowText(r: string | string[]): string {
  return Array.isArray(r) ? r.join("  ") : r;
}

function backdateMarkers(dir: string, ms: number): void {
  const past = new Date(ms);
  for (const name of readdirSync(dir)) {
    if (/^(done|collected)-\d+\.json$/.test(name)) {
      utimesSync(join(dir, name), past, past);
    }
  }
}

const protocol = host<App, Act, Reply, Snap>({
  async open() {
    const root = mkdtempSync(join(tmpdir(), "pstack-tear-wait-")) as AbsPath;
    const run = join(root, "run") as AbsPath;
    const self: HcTerminal = {
      address: PARENT_ADDR,
      name: "main",
      live: true,
      status: { state: "idle", msg: null, app: "claude", kind: null },
      turn: 0,
      parent: null,
      labels: {},
      argv: ["claude"],
      firstSent: true,
      created: 1,
      session: 1234,
    };
    const terms = new Map<string, FakeTerm>();
    const origHc = { ...hc };
    const app: App = {
      root,
      run,
      self,
      ctx: {
        self,
        run,
        port: { pstack: "/pstack" as AbsPath, bin: "/bin/pstack-hc" as AbsPath, rf, contract: CONTRACT, approvals: APPROVALS, cfg },
        chain: [codexSeat],
        grants,
        fits: () => true,
      },
      terms,
      nextAddr: 1,
      failNextLaunch: false,
      rootChildren: [],
      parentNotifiedFinal: new Set(),
      surfacedAsksByChild: new Map(),
      pendingSurfaceCheck: [],
      pendingReplaced: [],
      missedBlock: null,
      origHc,
    };

    // Stand in for the external `hc` daemon at the hc.ts boundary.
    hc.self = async () => app.self;
    hc.get = async (id) => {
      for (const ft of app.terms.values()) {
        if (ft.terminal.address === id || ft.terminal.name === id) return { ...ft.terminal };
      }
      return null;
    };
    hc.launch = async (o) => {
      if (app.failNextLaunch) {
        app.failNextLaunch = false;
        throw new Error("simulated hc launch failure");
      }
      // Successful hc.launch waits for readiness (up to LAUNCH_WAIT_S = 7s) while a failed one writes launch-failed immediately.
      for (let i = 0; i < 20; i++) await Promise.resolve();
      const addr = `t${app.nextAddr++}` as Terminal;
      const terminal: HcTerminal = {
        address: addr,
        name: o.name,
        live: true,
        status: { state: "working", msg: null, app: o.command[0] ?? "claude", kind: null },
        turn: 1,
        parent: o.parent,
        labels: { ...o.labels },
        argv: [...o.command],
        firstSent: true,
        created: app.nextAddr,
        session: null,
      };
      app.terms.set(o.name, { terminal, screen: "" });
      return { terminal: addr, sent: true, turn: 1, reason: null };
    };
    hc.read = async (addr) => {
      for (const ft of app.terms.values()) {
        if (ft.terminal.address === addr || ft.terminal.name === addr) return ft.screen;
      }
      return "";
    };
    hc.send = async (addr, _text) => {
      await Promise.resolve();
      for (const ft of app.terms.values()) {
        if (ft.terminal.address === addr) {
          if (!ft.terminal.live) return "finished";
          if (ft.terminal.status?.state === "blocked") return "blocked";
          ft.terminal.status = { state: "working", msg: null, app: ft.terminal.status?.app ?? "claude", kind: null };
          return "sent";
        }
      }
      return "finished";
    };
    hc.end = async (addr) => {
      for (const ft of app.terms.values()) {
        if (ft.terminal.address === addr) ft.terminal.live = false;
      }
    };
    hc.ls = async () => [];

    return app;
  },

  async act(app, a) {
    if (a.op === "toggleLaunchFail") {
      app.failNextLaunch = !app.failNextLaunch;
      return { op: "toggleLaunchFail", failNextLaunch: app.failNextLaunch };
    }

    if (a.op === "spawn") {
      const taken = new Set<string>(await listChildren(app.run));
      const planned = plan({
        self: app.self,
        role: "general" as RoleName,
        seats: [claudeSeat],
        briefs: ["/b.md" as AbsPath],
        flags: baseFlags(a.stem),
        cfg,
        run: app.run,
        taken,
        cwd: app.root,
        repo: null,
        bin: "/bin/pstack-hc" as AbsPath,
        grants,
        gitReadonly: false,
        blind: null,
      });
      const l = planned[0]!.launch;
      const won = await claim(app.run, l);
      if (!won) return { op: "spawn", name: "" };
      app.rootChildren.push(l.name);
      const savedFail = app.failNextLaunch;
      app.failNextLaunch = false;
      await spawn([l], new Map([[l.name, "Do work.\n"]]), CONTRACT, "/pstack" as AbsPath, APPROVALS);
      app.failNextLaunch = savedFail;
      return { op: "spawn", name: l.name };
    }

    if (a.op === "childEvent") {
      const all = await listChildren(app.run);
      const name = all[a.idx];
      if (!name) return { op: "childEvent", applied: false };
      const ft = app.terms.get(name);
      if (!ft || !ft.terminal.live) return { op: "childEvent", applied: false };
      const dir = childDir(app.run, name);
      if (a.kind === "done") {
        const rep = reportPath(dir);
        writeFileSync(rep, `report for ${name}\n`);
        backdateMarkers(dir, statSync(rep).mtimeMs - 5_000);
        await done({ status: "DONE" }, { PSTACK_HC_DIR: dir });
        ft.terminal.turn += 1;
        ft.terminal.status = { state: "done", msg: null, app: ft.terminal.status?.app ?? "claude", kind: null };
        return { op: "childEvent", applied: true, detail: `${name}:done` };
      }
      if (a.kind === "transient") {
        ft.terminal.status = { state: "error", msg: "HTTP 503", app: ft.terminal.status?.app ?? "claude", kind: null };
        return { op: "childEvent", applied: true, detail: `${name}:transient` };
      }
      if (a.kind === "account") {
        ft.terminal.status = { state: "error", msg: "401 Unauthorized", app: ft.terminal.status?.app ?? "claude", kind: null };
        return { op: "childEvent", applied: true, detail: `${name}:account` };
      }
      if (a.kind === "block1" || a.kind === "block2") {
        if (ft.terminal.status?.state !== "working") return { op: "childEvent", applied: false };
        const msg = a.kind === "block1" ? "Allow tool: bash ls" : "Allow tool: bash git status";
        ft.terminal.status = { state: "blocked", msg, app: "omp", kind: "permission" };
        return { op: "childEvent", applied: true, detail: `${name}:${a.kind}` };
      }
      if (a.kind === "approve") {
        if (ft.terminal.status?.state !== "blocked") return { op: "childEvent", applied: false };
        // Approving a permission prompt resumes the SAME assistant turn.
        ft.terminal.status = { state: "working", msg: null, app: ft.terminal.status.app, kind: null };
        return { op: "childEvent", applied: true, detail: `${name}:approved` };
      }
      // stall
      ft.terminal.turn += 1;
      ft.terminal.status = { state: "done", msg: null, app: ft.terminal.status?.app ?? "claude", kind: null };
      return { op: "childEvent", applied: true, detail: `${name}:stall` };
    }

    if (a.op === "watchCommitReplaced") {
      const batch = app.pendingReplaced.splice(0);
      const failedRespawns: string[] = [];
      for (const item of batch) {
        await writeReplaced(item.l.dir, { s: item.s, end: item.end, failed: !item.started, skipped: item.skipped, tail: item.tail });
        if (!item.started) {
          failedRespawns.push(item.next.name);
          await writeCollected(item.next.dir, { round: 1, state: "failed", verdict: null, report: null, lifecycle: item.next.lifecycle, screenTail: "" });
        }
      }
      return { op: "watchCommitReplaced", committed: batch.length, failedRespawns };
    }

    if (a.op === "watch") {
      // Mirrors src/wait.ts watch() lines 443-459: tool hand only.
      const all = await listChildren(app.run);
      const p = await pass(app.ctx, new Set(all), new Set(), { parent: false, tool: true });
      if (p.respawns.length > 0) {
        const tasks = new Map(await Promise.all(p.respawns.map(async (x) => [x.next.name, await readTask(x.l.dir)] as const)));
        const launched = await spawn(p.respawns.map((x) => x.next), tasks, CONTRACT, "/pstack" as AbsPath, APPROVALS);
        for (let i = 0; i < p.respawns.length; i++) {
          const x = p.respawns[i]!;
          const r = launched[i]!;
          const started = r.started !== null;
          const end = started
            ? x.why
            : `respawn as ${x.next.name} on ${x.next.seat.cli}:${x.next.seat.model} failed: launch failed: ${JSON.stringify(r.reason ?? "unknown")}`;
          // Hold writeReplaced + settle until watchCommitReplaced so collect() can interleave during the real
          // window between spawn() writing launch-failed and watch() writing replaced.json (up to 7s with 2 respawns).
          app.pendingReplaced.push({ l: x.l, next: x.next, s: x.s, skipped: x.skipped, tail: x.tail, started, end });
        }
      }
      await Promise.all(p.sends.map((s) => s.run()));
      for (const { dir, key } of p.fresh) await writeMarker(dir, { m: "told", key });
      return { op: "watch", respawns: p.respawns.length, fresh: p.fresh.map((f) => f.key) };
    }

    // op === "collect" | "collectOne": mirrors src/wait.ts collectCommand() (parent hand only).
    const all = await listChildren(app.run);
    const chosen = a.op === "collectOne" ? (all[a.idx] ? [all[a.idx]!] : []) : all;
    const explicit = a.op === "collectOne" ? new Set<ChildName>(chosen) : new Set<ChildName>();
    const beforeBlocked = new Map<string, string>();
    for (const name of chosen) {
      const ft = app.terms.get(name);
      if (ft?.terminal.live && ft.terminal.status?.state === "blocked" && ft.terminal.status.kind === "permission" && ft.terminal.status.msg) {
        beforeBlocked.set(name, ft.terminal.status.msg);
      }
    }
    const p = await pass(app.ctx, new Set(chosen), explicit, { parent: true, tool: false });
    const rows = p.rows.map(rowText);
    const surfacedAsks: string[] = [];
    const collectedNames: string[] = [];
    for (const r of p.rows) {
      if (!Array.isArray(r)) continue;
      const name = r[0]!;
      const body = r.slice(1).join("  ");
      if (body.includes("blocked at")) {
        const m = /asks "(.*)"/.exec(body);
        if (m) {
          surfacedAsks.push(`${name}:${m[1]!}`);
          if (!app.surfacedAsksByChild.has(name)) app.surfacedAsksByChild.set(name, new Set());
          app.surfacedAsksByChild.get(name)!.add(m[1]!);
        }
      } else {
        collectedNames.push(name);
        // Find root ancestor of `name`.
        let rootName = name;
        for (let cur = name; ; ) {
          const l = await readLaunch(childDir(app.run, cur as ChildName)).catch(() => null);
          if (!l?.replaces) { rootName = cur; break; }
          cur = l.replaces;
        }
        // A row counts as a final notification to the parent unless it says "respawned as <x>" (which delegates to <x>).
        if (!body.includes("respawned as ")) {
          app.parentNotifiedFinal.add(rootName);
        }
      }
    }
    // Defer checking until observe() after the whole round is quiet so concurrent [collect | collect] doesn't false-positive.
    for (const [name, ask] of beforeBlocked) {
      app.pendingSurfaceCheck.push([name, ask]);
    }
    return { op: "collect", rows, surfacedAsks, collectedNames };
  },

  async observe(app) {
    const all = await listChildren(app.run);
    for (const [name, ask] of app.pendingSurfaceCheck) {
      const ft = app.terms.get(name);
      const stillBlockedSameAsk = ft?.terminal.live && ft.terminal.status?.state === "blocked" && ft.terminal.status.msg === ask;
      if (!stillBlockedSameAsk) continue;
      const seen = app.surfacedAsksByChild.get(name);
      if (!seen?.has(ask)) {
        const f = await readChildFiles(childDir(app.run, name as ChildName));
        if (f.collectedRounds === 0 && f.doneRounds === 0) {
          app.missedBlock = `${name} blocked asking "${ask}" was never surfaced by collect()`;
        }
      }
    }
    app.pendingSurfaceCheck = [];
    const children: ChildSnap[] = [];
    const byName = new Map<string, ChildSnap>();
    for (const name of all) {
      const dir = childDir(app.run, name);
      const l = await readLaunch(dir);
      const f = await readChildFiles(dir);
      const ft = app.terms.get(name);
      const snap: ChildSnap = {
        name,
        replaces: l.replaces,
        respawnedAs: f.respawnedAs,
        collectedRounds: f.collectedRounds,
        doneRounds: f.doneRounds,
        live: ft?.terminal.live ?? false,
        blockedAsk: ft?.terminal.live && ft.terminal.status?.state === "blocked" ? (ft.terminal.status.msg ?? null) : null,
      };
      children.push(snap);
      byName.set(name, snap);
    }
    // Check which root children have their entire respawn chain settled (collectedRounds > 0).
    const allSettledRoots: string[] = [];
    for (const rootName of app.rootChildren) {
      let cur: string | null = rootName;
      let settled = true;
      const visited = new Set<string>();
      while (cur && !visited.has(cur)) {
        visited.add(cur);
        const c = byName.get(cur);
        if (!c || c.collectedRounds === 0) { settled = false; break; }
        cur = c.respawnedAs;
      }
      if (settled) allSettledRoots.push(rootName);
    }
    const surfacedAsksByChild: Record<string, string[]> = {};
    for (const [k, v] of app.surfacedAsksByChild) surfacedAsksByChild[k] = [...v].sort();
    return {
      children,
      failNextLaunch: app.failNextLaunch,
      allSettledRoots,
      parentNotifiedFinal: [...app.parentNotifiedFinal].sort(),
      surfacedAsksByChild,
      hasUncommittedReplaced: app.pendingReplaced.length > 0,
      missedBlock: app.missedBlock,
    };
  },

  close(app) {
    Object.assign(hc, app.origHc);
    rmSync(app.root, { recursive: true, force: true });
  },
});

export default test<Act, Record<string, never>, { protocol: typeof protocol }>({
  id: "wait-watch-collect-protocol",
  maxSteps: 12,
  concurrency: 2,
  hosts: { protocol },
  state: () => ({}),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.protocol;
    const out: Choice<Act>[] = [
      choice<Act>({ op: "watch" }, 3),
      choice<Act>({ op: "collect" }, 3),
      choice<Act>({ op: "toggleLaunchFail" }, 2),
    ];
    if (snap.hasUncommittedReplaced) {
      out.push(choice<Act>({ op: "watchCommitReplaced" }, 4));
    }
    if (snap.children.length < 3) {
      out.push(
        choice<Act>({ op: "spawn", stem: "audit-worker-1a" }, 2),
        choice<Act>({ op: "spawn", stem: "audit-worker-1b" }, 2),
      );
    }
    for (let i = 0; i < snap.children.length; i++) {
      const c = snap.children[i]!;
      out.push(choice<Act>({ op: "collectOne", idx: i }, 2));
      if (!c.live) continue;
      out.push(
        choice<Act>({ op: "childEvent", idx: i, kind: "done" }, 1),
        choice<Act>({ op: "childEvent", idx: i, kind: "transient" }, 2),
        choice<Act>({ op: "childEvent", idx: i, kind: "account" }, 1),
        choice<Act>({ op: "childEvent", idx: i, kind: "block1" }, 2),
        choice<Act>({ op: "childEvent", idx: i, kind: "block2" }, 2),
        choice<Act>({ op: "childEvent", idx: i, kind: "approve" }, 2),
        choice<Act>({ op: "childEvent", idx: i, kind: "stall" }, 1),
      );
    }
    return out;
  },
  act(w, a) {
    w.hosts.protocol.send(a);
  },
  check(w) {
    const snap = w.snapshots.protocol;
    // 1. No two distinct children may share the same respawnedAs target.
    const targets = new Map<string, string>();
    for (const c of snap.children) {
      if (!c.respawnedAs) continue;
      const prev = targets.get(c.respawnedAs);
      if (prev !== undefined) {
        knownBug("respawn-name-truncation-collision", { issue: "child.ts:573 respawnLaunch truncates distinct stems to same name" });
      }
      assert(
        prev === undefined,
        "unique-respawn-target",
        `both ${prev} and ${c.name} respawnedAs the same child ${c.respawnedAs}`,
      );
      targets.set(c.respawnedAs, c.name);
    }
    // 2. Every settled root child must have notified the parent of a final outcome (never silently lost).
    for (const rootName of snap.allSettledRoots) {
      assert(
        snap.parentNotifiedFinal.includes(rootName),
        "no-silent-lost-failure",
        `root child ${rootName} and its entire respawn chain are settled, yet collect() never reported a final outcome to the parent`,
      );
    }
    // 3. A live child blocked on a new permission ask must be surfaced by collect().
    assert(
      snap.missedBlock === null,
      "no-swallowed-permission-block",
      snap.missedBlock ?? "",
    );
  },
});
