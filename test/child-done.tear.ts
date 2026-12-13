import { assert, choice, host, knownBug, test, type Choice } from "@anomaly/tear/mbt";
import { mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  claim, done, readChildFiles, reportPath, writeCollected,
  type ChildName, type Launch,
} from "../src/child.ts";
import type { AbsPath, Outcome } from "../src/config.ts";
import type { Terminal } from "../src/hc.ts";
import type { Verdict } from "../src/observe.ts";
import type { RoleName } from "../src/roles.ts";

type Act =
  | { op: "writeReport"; body: string }
  | { op: "done"; status: Verdict | null }
  | { op: "collect" };

type Reply =
  | { op: "writeReport" }
  | { op: "done"; code: Outcome["code"]; text: string }
  | { op: "collect"; round: number };

interface Snap {
  doneRounds: number;
  collectedRounds: number;
  doneFiles: number;
  lastVerdict: Verdict | null;
}

interface App {
  root: AbsPath;
  dir: AbsPath;
}

interface State {
  reportsWritten: number;
}

const dummyLaunch = (dir: AbsPath): Launch => ({
  name: "general-1-t1" as ChildName,
  role: "general" as RoleName,
  seat: { cli: "claude", model: "opus", effort: "high", family: "anthropic", via: "role", pinned: true },
  attempt: 1,
  replaces: null,
  argv: ["claude"],
  dir,
  cwd: dir,
  bin: "/bin/pstack-hc" as AbsPath,
  readonly: false,
  isolate: null,
  persona: null,
  blind: null,
  maySpawn: false,
  depth: 1,
  lifecycle: "retain",
  parent: "t1" as Terminal,
});

function backdateMarkers(dir: string, ms: number): void {
  const past = new Date(ms);
  for (const name of readdirSync(dir)) {
    if (/^(done|collected)-\d+\.json$/.test(name)) {
      utimesSync(join(dir, name), past, past);
    }
  }
}

const child = host<App, Act, Reply, Snap>({
  async open() {
    const root = mkdtempSync(join(tmpdir(), "pstack-tear-done-")) as AbsPath;
    const dir = join(root, "general-1-t1") as AbsPath;
    const ok = await claim(root, dummyLaunch(dir));
    if (!ok) throw new Error("claim failed in fresh temp dir");
    return { root, dir };
  },
  async act(app, a) {
    if (a.op === "writeReport") {
      const report = reportPath(app.dir);
      writeFileSync(report, a.body);
      // Simulate time passing since previous markers without putting report.md in the future.
      backdateMarkers(app.dir, statSync(report).mtimeMs - 5_000);
      return { op: "writeReport" };
    }
    if (a.op === "done") {
      const out = await done({ status: a.status }, { PSTACK_HC_DIR: app.dir });
      return { op: "done", code: out.code, text: out.text.replaceAll(app.root, "<root>") };
    }
    const f = await readChildFiles(app.dir);
    const round = f.doneRounds > f.collectedRounds ? f.doneRounds : Math.max(f.doneRounds, f.collectedRounds) + 1;
    await writeCollected(app.dir, {
      round,
      state: f.doneRounds > f.collectedRounds ? "done" : "failed",
      verdict: f.doneRounds > f.collectedRounds ? (f.lastVerdict ?? "DONE") : null,
      report: f.doneRounds > f.collectedRounds ? reportPath(app.dir) : null,
      lifecycle: "retain",
      screenTail: "",
    });
    return { op: "collect", round };
  },
  async observe(app) {
    const f = await readChildFiles(app.dir);
    const doneFiles = readdirSync(app.dir).filter((n) => /^done-\d+\.json$/.test(n)).length;
    return {
      doneRounds: f.doneRounds,
      collectedRounds: f.collectedRounds,
      doneFiles,
      lastVerdict: f.lastVerdict,
    };
  },
  close(app) {
    rmSync(app.root, { recursive: true, force: true });
  },
});

export default test<Act, State, { child: typeof child }>({
  id: "child-done-rounds",
  maxSteps: 10,
  concurrency: 2,
  hosts: { child },
  state: () => ({ reportsWritten: 0 }),
  choices(w): Choice<Act>[] {
    return [
      choice<Act>({ op: "writeReport", body: `report #${w.state.reportsWritten + 1}\n` }, 2),
      choice<Act>({ op: "done", status: "DONE" }, 2),
      choice<Act>({ op: "done", status: "PASS" }, 2),
      choice<Act>({ op: "collect" }, 1),
    ];
  },
  act(w, a) {
    if (a.op === "writeReport") w.state.reportsWritten += 1;
    w.hosts.child.send(a);
  },
  check(w) {
    const snap = w.snapshots.child;
    if (snap.doneFiles > w.state.reportsWritten) {
      knownBug("concurrent-done-double-round", { issue: "child.ts:667 done() increments round on EEXIST without rechecking mtime" });
    }
    assert(
      snap.doneFiles <= w.state.reportsWritten,
      "at-most-one-done-per-report",
      `got ${snap.doneFiles} done markers for only ${w.state.reportsWritten} written reports`,
    );
    assert(
      snap.doneFiles <= snap.doneRounds,
      "done-rounds-covers-files",
      `doneRounds=${snap.doneRounds} < doneFiles=${snap.doneFiles}`,
    );
  },
});
