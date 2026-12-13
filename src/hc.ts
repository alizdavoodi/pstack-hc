import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { parseAbsPath } from "./config.ts";
import type { AbsPath, Env } from "./config.ts";
import type { ChildName } from "./child.ts";

/** An hc terminal address such as `t1s3`. */
export type Terminal = string & { readonly __terminal: unique symbol };

/** `status.state` as hc reports it. All four CLIs end a turn as `done` (measured); an ended turn
 *  reported as `idle` is still accepted. */
export type HcState = "working" | "idle" | "done" | "blocked" | "error";

/** The fields of `hc get` the port reads. Parsed by parseHcTerminal(); hc's JSON never leaves this file. */
export type HcTerminal = {
  address: Terminal;
  name: string;
  live: boolean; // hc `state` is "live"; false once the process finished
  // null until the program reports. `kind` names what a block waits for: omp reports "permission" for its shell prompt (measured).
  status: { state: HcState; msg: string | null; app: string | null; kind: string | null } | null;
  turn: number;
  parent: Terminal | null;
  labels: Readonly<Record<string, string>>;
  argv: readonly string[]; // ["sh", "-c", "<launch line>"] for a template launch
  // false when hc gave up on the template's first message. null while hc still holds it: hc shows no first_message both in
  // flight and once sent (measured), and only an unsent one leaves turn 0 with no status past idle.
  firstSent: boolean | null;
  created: number; // created_ms: keys the main agent's run dir, since addresses are reused after a core restart
  // The agent program a main agent's commands run under, as a pid. A shell terminal outlives the agent in it, and hc ends
  // children only with the terminal's own program, so the pid tells one agent session from the next in that terminal.
  // Only hc.self() fills it; any other read is null, as is a caller hc's foreground job is no ancestor of.
  session: number | null;
};

/** One agent session's key: the address, its creation time, and the session pid when known. */
export const sessionKey = (t: HcTerminal): string => `${t.address}-${t.created}${t.session === null ? "" : `-${t.session}`}`;

/** Thrown by hc.self() when HC_TERMINAL_ID is unset: the caller is not inside an hc terminal. */
export class NotInHc extends Error {}

/** hc refused or failed: `kind` is hc's own `error.kind` (`not_found`, `blocked`, `finished`, `usage`, …). */
export class HcError extends Error {
  constructor(readonly kind: string, readonly code: number, message: string) {
    super(`hc: ${kind}: ${message}`);
  }
}

const STATES: readonly string[] = ["working", "idle", "done", "blocked", "error"] satisfies HcState[];

export function parseTerminal(s: string): Terminal {
  if (!/^[A-Za-z0-9][A-Za-z0-9_\/-]*$/.test(s)) throw new Error(`not an hc terminal address: ${JSON.stringify(s)}`);
  return s as Terminal;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

function bad(what: string): never {
  throw new Error(`unexpected hc output: ${what}`);
}

export function parseHcTerminal(json: unknown): HcTerminal {
  if (!isObj(json)) bad("terminal is not an object");
  const address = str(json.address) ?? bad("address");
  const st = json.status;
  let status: HcTerminal["status"] = null;
  if (st != null) {
    if (!isObj(st) || !STATES.includes(String(st.state))) bad(`status ${JSON.stringify(st)}`);
    status = { state: st.state as HcState, msg: str(st.msg), app: str(st.app), kind: str(st.kind) };
  }
  const labels: Record<string, string> = {};
  if (isObj(json.labels)) for (const [k, v] of Object.entries(json.labels)) if (typeof v === "string") labels[k] = v;
  const argv = Array.isArray(json.argv) ? json.argv.filter((a): a is string => typeof a === "string") : [];
  const parent = str(json.parent);
  return {
    address: parseTerminal(address),
    name: str(json.name) ?? "",
    live: json.state === "live",
    status,
    turn: typeof json.turn === "number" ? json.turn : bad("turn"),
    parent: parent === null ? null : parseTerminal(parent),
    labels,
    argv,
    firstSent: isObj(json.first_message) && json.first_message.sent === false ? false
      : json.first_message == null && json.turn === 0 && (status === null || status.state === "idle") ? null : true,
    created: typeof json.created_ms === "number" ? json.created_ms : 0,
    session: null,
  };
}

/** This process and its ancestors. Empty when `ps` cannot say, which leaves the session unknown. */
function lineage(): readonly number[] {
  let out = "";
  try {
    out = Bun.spawnSync(["ps", "-A", "-o", "pid=,ppid="], { stdin: "ignore", stderr: "ignore" }).stdout.toString();
  } catch {
    return [];
  }
  const up = new Map(out.trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number) as [number, number]));
  const chain: number[] = [];
  for (let pid: number | undefined = process.pid; pid !== undefined && pid > 1 && !chain.includes(pid); pid = up.get(pid)) chain.push(pid);
  return chain.length > 1 ? chain : [];
}

/** How long a launch waits on hc's readiness wait, which runs up to 60 s and cannot be shortened (measured). Real CLIs took
 *  3 to 8 s to their first message; past this the launch still completes in the core, and `spawn` returns within 10 s. */
export const LAUNCH_WAIT_S = 7;

/** POSIX shell quoting for the `sh -c` line hc builds from a template's `command`. */
export function shq(a: string): string {
  return /^[A-Za-z0-9_.\/=:@%+,-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`;
}

/** hc reads the templates folder from the same config location as the core it talks to. A child that may spawn is granted it. */
export function templateDir(env: Env): AbsPath {
  return parseAbsPath(join(env.XDG_CONFIG_HOME || join(env.HOME ?? "", ".config"), "herdr-core", "templates"));
}

/** The core's socket, for a launch that moves the child's XDG_STATE_HOME and so hc's own route to its core: HC_SOCKET when the
 *  operator set one, else HC_TERMINAL_SOCKET, which hc sets in every terminal it starts. hc is never asked to derive it, so a
 *  relative or empty value is no socket at all. It comes back as text, because its one use is a word of a launch line. */
export function hcSocket(env: Env): string | null {
  const usable = (v: string | undefined) => (v !== undefined && isAbsolute(v) ? v : null);
  return usable(env.HC_SOCKET) ?? usable(env.HC_TERMINAL_SOCKET);
}

function envWords(env: Readonly<Record<string, string>>): string[] {
  return Object.entries(env).map(([k, v]) => {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(k)) throw new Error(`not an environment variable name: ${JSON.stringify(k)}`);
    return `${k}=${v}`;
  });
}

const labelArgs = (labels: Record<string, string>) => Object.entries(labels).flatMap(([k, v]) => ["--label", `${k}=${v}`]);

type Ran = { code: number; out: string };

async function call(args: readonly string[], signal?: AbortSignal): Promise<Ran> {
  const p = Bun.spawn(["hc", ...args], { env: process.env, stdin: "ignore", stdout: "pipe", stderr: "pipe", signal });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (code === 0) return { code, out };
  let kind = `exit ${code}`;
  let message = err.trim();
  try {
    const e: unknown = JSON.parse(err);
    if (isObj(e) && isObj(e.error)) {
      kind = str(e.error.kind) ?? kind;
      message = str(e.error.message) ?? message;
    }
  } catch {
    // stderr was not hc's JSON error shape; keep the raw text
  }
  throw new HcError(kind, code, message);
}

async function json(args: readonly string[], signal?: AbortSignal): Promise<unknown> {
  const r = await call([...args, "--json"], signal);
  try {
    return JSON.parse(r.out);
  } catch {
    return bad(`not JSON from hc ${args[0]}: ${r.out.slice(0, 200)}`);
  }
}

/** Runs `f` and returns `fallback` when hc fails with one of `kinds`. */
async function unless<T>(kinds: readonly string[], fallback: T, f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (e) {
    if (e instanceof HcError && kinds.includes(e.kind)) return fallback;
    throw e;
  }
}

// The whole surface the rest of src/ may use.
export const hc = {
  async self(): Promise<HcTerminal> {
    const id = process.env.HC_TERMINAL_ID;
    if (!id) throw new NotInHc("not inside an hc terminal: HC_TERMINAL_ID is unset");
    const raw = await unless(["not_found"], null, () => json(["get", parseTerminal(id)]));
    if (raw === null) throw new NotInHc(`HC_TERMINAL_ID ${id} is not a terminal of this hc core`);
    // hc's foreground job is the agent while it runs a tool (measured under zsh). Requiring it to be an ancestor keeps a
    // shell or a stray job from passing for the session, whose end would then end live children.
    const fg = isObj(raw) && isObj(raw.foreground) && typeof raw.foreground.pid === "number" ? raw.foreground.pid : null;
    return { ...parseHcTerminal(raw), session: fg !== null && lineage().includes(fg) ? fg : null };
  },

  async get(t: Terminal | ChildName): Promise<HcTerminal | null> {
    return unless(["not_found"], null, async () => parseHcTerminal(await json(["get", t])));
  },

  /** `parent` is the Launch's recorded parent, so a respawn started from the watcher's terminal is still the main agent's
   *  child and ends with it. --no-notify: the watcher is the one voice about children.
   *  `sent` is null when `hc run` was still waiting for readiness after LAUNCH_WAIT_S: its client is dropped, and the core goes on
   *  to send the first message or record why not on the terminal (measured), which observe() reads from `hc get`. */
  async launch(o: { name: ChildName; parent: Terminal; env: Readonly<Record<string, string>>; cwd: AbsPath; labels: Record<string, string>; command: readonly string[]; body: string; task: string }):
    Promise<{ terminal: Terminal; sent: boolean | null; turn: number; reason: string | null }> {
    // hc takes the rest of the `command:` line verbatim, so the whole launch must stay on one line.
    envWords(o.env);
    const line = [...Object.entries(o.env).map(([k, v]) => `${k}=${shq(v)}`), ...o.command.map(shq)].join(" ");
    if (line.includes("\n")) throw new Error("a launch line cannot contain a newline");
    // Unique per launch: the templates folder is shared by every core and session of this user.
    const tpl = `pstack-hc-${o.name}-${randomUUID().slice(0, 8)}`;
    const dir = templateDir(process.env);
    const file = join(dir, `${tpl}.md`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, `---\nname: ${tpl}\ndescription: pstack-hc single-use launch\ncommand: ${line}\n---\n${o.body}\n`);
    try {
      const args = ["run", "--bg", "--no-notify", "--name", o.name, "--cwd", o.cwd, "--parent", o.parent, ...labelArgs(o.labels)];
      const stop = AbortSignal.timeout(LAUNCH_WAIT_S * 1000);
      let r: unknown;
      try {
        r = await json([...args, tpl, o.task], stop);
      } catch (e) {
        if (!stop.aborted) throw e;
        const t = await hc.get(o.name);
        if (!t) throw new Error(`hc run made no terminal within ${LAUNCH_WAIT_S} s`);
        return { terminal: t.address, sent: null, turn: 0, reason: null };
      }
      if (!isObj(r)) bad("run result");
      const fm = isObj(r.first_message) ? r.first_message : bad("first_message");
      return {
        terminal: parseTerminal(str(r.address) ?? bad("address")),
        sent: fm.sent === true,
        turn: typeof fm.turn === "number" ? fm.turn : typeof r.turn === "number" ? r.turn : 0,
        reason: str(fm.reason),
      };
    } finally {
      // Safe once `hc run` has returned or its terminal exists: hc has read the template by then (measured).
      rmSync(file, { force: true });
    }
  },

  /** A plain program as `parent`'s hc child (the caller's when unset), with no template and no task. Notify stays on, so
   *  hc itself reports its exit. No `--rm`: it also suppresses that exit note (measured), and the note matters more than
   *  the leftover finished record. `env` goes on the line because hc starts programs with the core's environment, not the caller's. */
  async daemon(o: { name: string; labels: Record<string, string>; env: Readonly<Record<string, string>>; command: readonly string[]; parent?: Terminal }): Promise<Terminal> {
    // --json goes before `--`, or hc hands it to the program.
    const r = await call(["run", "--bg", "--json", "--name", o.name, ...(o.parent ? ["--parent", o.parent] : []), ...labelArgs(o.labels), "--", "env", ...envWords(o.env), ...o.command]);
    const out: unknown = JSON.parse(r.out);
    return parseTerminal(str(isObj(out) ? out.address : null) ?? bad("address"));
  },

  /** Live terminals carrying the label. */
  async ls(label: `${string}=${string}`): Promise<readonly HcTerminal[]> {
    const r = await json(["ls", "--label", label]);
    return isObj(r) && Array.isArray(r.terminals) ? r.terminals.map(parseHcTerminal) : bad("ls result");
  },

  /** `of` is whose children: passed explicitly because `hc wait --children` does not always fall back to `HC_TERMINAL_ID`.
   *  A `message` reason means look again. Aborting `signal` ends the `hc wait` process, because two waits from one terminal
   *  can take each other's wake. */
  async waitChildren(timeoutS: number, of: Terminal, signal?: AbortSignal): Promise<"children" | "message" | "timeout" | "cancelled"> {
    const args = ["wait", "--children", "any", of, "--timeout", String(Math.max(1, Math.round(timeoutS)))];
    const r = await json(args, signal).catch((e: unknown) => { if (signal?.aborted) return null; throw e; });
    if (signal?.aborted) return "cancelled";
    const reason = isObj(r) ? r.reason : null;
    if (reason === "children" || reason === "message" || reason === "timeout") return reason;
    return bad(`wait reason ${JSON.stringify(reason)}`);
  },

  /** `unstarted` holds the turn the text was typed at. */
  async send(t: Terminal, text: string): Promise<"sent" | { unstarted: number } | "blocked" | "finished"> {
    try {
      // Exit 0 means hc typed it. `started` is whether a turn began within hc's ~5 s wait: false when the program ate the
      // line, null under a dialog that reports no status. `turn` is the turn when it typed (measured).
      const r = await json(["send", t, text]);
      if (!isObj(r) || typeof r.turn !== "number") return bad(`hc send reply ${JSON.stringify(r)}`);
      return r.started === true ? "sent" : { unstarted: r.turn };
    } catch (e) {
      if (e instanceof HcError && e.kind === "blocked") return "blocked";
      // A terminal that is gone cannot take a message any more than a finished one.
      if (e instanceof HcError && (e.kind === "finished" || e.kind === "not_found")) return "finished";
      throw e;
    }
  },

  async label(t: Terminal, labels: Record<string, string>): Promise<void> {
    await json(["label", t, ...Object.entries(labels).map(([k, v]) => `${k}=${v}`)]);
  },

  async read(t: Terminal, lines: number): Promise<string> {
    return (await call(["read", t, "--lines", String(lines)])).out;
  },

  async end(t: Terminal): Promise<void> {
    await unless(["not_found", "finished"], null, () => json(["kill", t]));
    await unless(["not_found"], null, () => json(["rm", t]));
  },
};
