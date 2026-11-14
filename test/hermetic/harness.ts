import { afterAll, beforeAll } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseTerminal } from "../../src/hc.ts";
import type { Terminal } from "../../src/hc.ts";
import type { SpawnFlags } from "../../src/child.ts";

/** What a fake CLI does once it is up. See the mode list at the top of fake-cli.sh. */
export type FakeScript =
  | { m: "ok" }                    // report status, end each turn
  | { m: "nostatus" }              // never report status: hc run waits its 60 s and reports sent: false
  | { m: "dialog" }                // blocked at start until a line arrives
  | { m: "hush" }                  // a dialog with no status until a line arrives: hc run waits its 60 s
  | { m: "dialog2" }               // blocked at start, then again inside its first turn
  | { m: "ask"; msg: string }      // blocked inside its first turn by a permission prompt asking for `msg`
  | { m: "exit"; code: number }    // exit with `code` on the first message
  | { m: "error"; msg: string }    // report error with `msg` on the first message
  | { m: "run"; sh: string }       // run `sh` in each turn (write a file, call pstack-hc done), then end the turn
  | { m: "eat"; sh: string }       // a dialog, then swallow the first message, take a turn of its own 7 s later, then as run
  | { m: "blind" }                // write a test and capsule report, without calling done
  | { m: "die"; msg: string };     // print `msg` and exit before reporting any status

export const FAKE_CLIS = ["claude", "codex", "pi", "omp", "opencode"] as const;

export type Core = {
  root: string;             // the temp dir holding HOME, XDG_* and the fake bin dir
  parent: Terminal;         // the terminal the test acts from: HC_TERMINAL_ID points at it
  templates: string;        // the private core's template folder
  /** Script one fake CLI for every launch that has no per-dir script. */
  fake(cli: (typeof FAKE_CLIS)[number], s: FakeScript): void;
  /** Script the fake launched with PSTACK_HC_DIR=dir. Wins over fake(). Creates nothing under dir. */
  fakeIn(dir: string, s: FakeScript): void;
  /** What a fake saw: its argv line and each message, by terminal address. */
  log(t: Terminal): string;
  /** Write pstack-hc's config.toml inside the private config home. */
  config(toml: string): void;
  /** Kill every terminal, stop the core, restore the environment and remove root. Idempotent. */
  stop(): void;
};

const FAKE = join(import.meta.dir, "fake-cli.sh");
const SAVED = ["HOME", "PATH", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR",
  "HC_SESSION", "HC_TERMINAL_ID", "HC_TERMINAL_SOCKET", "HC_SCOPE", "PSTACK_FAKE", "PSTACK_HC_DIR", "PSTACK_HC_TREE", "PSTACK_HC_BIN"] as const;
const REPO = join(import.meta.dir, "..", "..");

function hcRaw(args: string[]): { code: number; out: string } {
  const p = Bun.spawnSync(["hc", ...args, "--json"], { env: process.env, stdin: "ignore" });
  return { code: p.exitCode, out: p.stdout.toString() };
}

function script(s: FakeScript): string {
  const arg = s.m === "exit" ? String(s.code) : s.m === "error" || s.m === "die" || s.m === "ask" ? s.msg : s.m === "run" || s.m === "eat" ? s.sh : "";
  return `${s.m}\n${arg}`;
}

let sessions = 0;

/**
 * Start a private hc core. Every hc call in this process, src/hc.ts included, then talks to it as `parent`.
 * The operator's core and config are never reached: HOME, XDG_* and HC_SESSION all point into `root`.
 */
export function startCore(): Core {
  const saved = Object.fromEntries(SAVED.map((k) => [k, process.env[k]]));
  // macOS caps a socket path at 103 bytes, so the root sits directly under /tmp.
  const root = realpathSync(mkdtempSync("/tmp/pstack-hc-"));
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    try {
      const ls = hcRaw(["ls"]);
      const terms = ls.code === 0 ? (JSON.parse(ls.out) as { terminals: { address: string }[] }).terminals : [];
      for (const t of terms) hcRaw(["kill", t.address]);
      hcRaw(["server", "stop"]);
    } finally {
      for (const k of SAVED) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
      rmSync(root, { recursive: true, force: true });
    }
  };
  try {
    const session = `ph${process.pid % 100000}x${sessions++}`;
    const dirs = { home: join(root, "home"), cfg: join(root, "cfg"), state: join(root, "state"), data: join(root, "data"),
      cache: join(root, "cache"), bin: join(root, "bin"), fake: join(root, "fake") };
    for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
    for (const cli of FAKE_CLIS) symlinkSync(FAKE, join(dirs.bin, cli));
    // Off PATH on purpose: a child reaches pstack-hc only through the PSTACK_HC_BIN its launch line sets, as on a machine without the package installed.
    const bin = join(root, "pstack-hc");
    writeFileSync(bin, `#!/bin/sh\nexec bun ${JSON.stringify(join(REPO, "src", "main.ts"))} "$@"\n`, { mode: 0o755 });
    // A stand-in for the generated tree: the unit fixture's roles.json, and the repo's own port/.
    const tree = join(root, "tree");
    mkdirSync(join(tree, "pstack"), { recursive: true });
    writeFileSync(join(tree, "pstack", "roles.json"), readFileSync(join(REPO, "test", "unit", "fixtures", "core", "roles.json")));
    symlinkSync(join(REPO, "port"), join(tree, "port"));
    const templates = join(dirs.cfg, "herdr-core", "templates");
    mkdirSync(templates, { recursive: true });

    delete process.env.HC_TERMINAL_ID;
    delete process.env.HC_TERMINAL_SOCKET;
    delete process.env.HC_SCOPE;
    delete process.env.PSTACK_HC_DIR;
    delete process.env.XDG_RUNTIME_DIR;
    Object.assign(process.env, {
      HOME: dirs.home, XDG_CONFIG_HOME: dirs.cfg, XDG_STATE_HOME: dirs.state, XDG_DATA_HOME: dirs.data,
      XDG_CACHE_HOME: dirs.cache, HC_SESSION: session, PSTACK_FAKE: dirs.fake, PATH: `${dirs.bin}:${saved.PATH ?? ""}`,
      PSTACK_HC_TREE: tree, PSTACK_HC_BIN: bin,
    });

    // The core takes its environment from the call that starts it, so PATH already has the fakes first.
    const started = hcRaw(["server", "start"]);
    if (started.code !== 0) throw new Error(`private hc core did not start: ${started.out}`);
    const run = hcRaw(["run", "--bg", "--no-parent", "--name", "test-parent", "--", "sleep", "86400"]);
    if (run.code !== 0) throw new Error(`parent terminal did not start: ${run.out}`);
    const parent = parseTerminal((JSON.parse(run.out) as { address: string }).address);
    process.env.HC_TERMINAL_ID = parent;
    process.env.HC_TERMINAL_SOCKET = join(dirs.state, "herdr-core", session, `${session}.sock`);

    return {
      root, parent, templates, stop,
      config: (toml) => {
        mkdirSync(join(dirs.cfg, "pstack-hc"), { recursive: true });
        writeFileSync(join(dirs.cfg, "pstack-hc", "config.toml"), toml);
      },
      fake: (cli, s) => writeFileSync(join(dirs.fake, `${cli}.mode`), script(s)),
      // Kept outside the child's state dir, which spawn must create itself to claim the name.
      fakeIn: (dir, s) => {
        mkdirSync(join(dirs.fake, "dirs"), { recursive: true });
        writeFileSync(join(dirs.fake, "dirs", `${dir.replaceAll("/", "_")}.mode`), script(s));
      },
      log: (t) => {
        try {
          return readFileSync(join(dirs.fake, "log", `${t}.txt`), "utf8");
        } catch {
          return "";
        }
      },
    };
  } catch (e) {
    stop();
    throw e;
  }
}

/** A private core for the whole test file: started in beforeAll, always stopped in afterAll. */
export function useCore(): () => Core {
  let core: Core | null = null;
  beforeAll(() => {
    core = startCore();
  });
  afterAll(() => core?.stop());
  return () => core ?? (() => { throw new Error("useCore() is read before beforeAll ran"); })();
}

/** Raw `hc` for what a test does by hand that the port never does: answer a dialog, start a labeled terminal. */
export const hcCli = hcRaw;

/** The config every pstack-hc hermetic test runs under. The test parent is `sleep`, so no seat inherits. */
export const CONFIG = `on_done = "retain"
[on_done_by_role]
"how explorer" = "remove"
[roles]
general = "claude:opus xhigh"
"how explorer" = "pi:openai-codex/gpt-6.1-sol high"
"arena runners" = ["claude:opus xhigh", "codex:gpt-6.1-sol xhigh"]
fallback = ["codex:gpt-6.1-sol high"]
`;

/** A fake's turn that writes a report and finishes the round. */
export const FINISH = { m: "run", sh: 'printf "answer\\n" > "$PSTACK_HC_DIR/report.md" && "$PSTACK_HC_BIN" done' } satisfies FakeScript;

/** Writes its marker 4 s into the turn, after the caller has blocked, then keeps the turn open for `s` seconds. */
export const linger = (s: number) => ({ m: "run", sh: `sleep 4 && ${FINISH.sh} && sleep ${s}` }) satisfies FakeScript;

/** Milliseconds since the child's first done marker was written, by the clock `pstack-hc done` records in it. */
export const sinceDone = (dir: string) => Date.now() - (JSON.parse(readFileSync(join(dir, "done-1.json"), "utf8")) as { ms: number }).ms;

export function spawnFlags(role: string, briefs: readonly string[], p: Partial<SpawnFlags> = {}): SpawnFlags {
  return { role, briefs, subagentType: null, readonly: false, environment: null, cloudBaseBranch: null, effort: null,
    seat: null, unlike: null, name: null, maySpawn: false, lifecycle: null, ...p };
}

let briefs = 0;
export function writeBrief(dir: string, text = "Say hello."): string {
  const path = join(dir, `brief-${++briefs}.md`);
  writeFileSync(path, text + "\n");
  return path;
}
