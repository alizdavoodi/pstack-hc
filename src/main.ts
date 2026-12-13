#!/usr/bin/env bun
import { join } from "node:path";
import { spawnCommand, done } from "./child.ts";
import { locate, parseAbsPath, type Env, type Lifecycle, type Outcome } from "./config.ts";
import { PROFILES } from "./cli/index.ts";
import { linkSkills } from "./link.ts";
import type { CliName } from "./roles.ts";
import { doctor, setup } from "./doctor.ts";
import { VERDICTS, type Verdict } from "./observe.ts";
import { LEVELS, type EffortFlag, type Level } from "./roles.ts";
import { parseTerminal } from "./hc.ts";
import { collectCommand, handoff, MAX_WAIT_S, wait, watch } from "./wait.ts";
import { FACTS, where, type WhereFact } from "./where.ts";

type Kind = "bool" | "string" | "seconds" | "effort" | readonly string[];
type FlagSpec = { kind: Kind; arg?: string; help: string };
type Value = string | number | true | EffortFlag;
type Args = { pos: readonly string[]; flags: ReadonlyMap<string, Value> };
type Command = {
  who: "parent" | "child" | "any" | "operator" | "tool";
  args: string;
  pos: readonly [min: number, max: number];
  help: string;
  flags: Readonly<Record<string, FlagSpec>>;
  run(a: Args, env: Env): Promise<Outcome>;
};

class Usage extends Error {}

const str = (a: Args, f: string) => (a.flags.get(f) as string | undefined) ?? null;
const has = (a: Args, f: string) => a.flags.has(f);

export const COMMANDS: Readonly<Record<string, Command>> = {
  spawn: {
    who: "parent",
    args: "<role> [brief.md…]",
    pos: [1, Infinity],
    help: "Start children: seats times brief files.",
    flags: {
      "--subagent-type": { kind: "string", arg: "P", help: "persona; poteto-agent and comment-sicko also grant spawning" },
      "--readonly": { kind: "bool", help: "the child may change no file but its report" },
      "--environment": { kind: ["cloud"], help: "cloud: work in a fresh git worktree under .pstack/worktrees/" },
      "--cloud-base-branch": { kind: "string", arg: "B", help: "base branch of that worktree" },
      "--effort": { kind: "effort", arg: "±N|LEVEL", help: "step or set the effort when the role line names none" },
      "--seat": { kind: "string", arg: "S", help: "use this seat instead of the role's (swarm race arms)" },
      "--unlike": { kind: "string", arg: "CHILD|parent", help: "pick a seat from a different model family" },
      "--name": { kind: "string", arg: "N", help: "child name stem instead of the role" },
      "--may-spawn": { kind: "bool", help: "let the child start its own children" },
      "--retain": { kind: "bool", help: "keep the terminal after collection" },
      "--remove": { kind: "bool", help: "end the terminal after collection" },
    },
    run(a, env) {
      if (has(a, "--retain") && has(a, "--remove")) throw new Usage("spawn: --retain and --remove exclude each other");
      if (has(a, "--cloud-base-branch") && !has(a, "--environment")) throw new Usage("spawn: --cloud-base-branch needs --environment cloud");
      const lifecycle: Lifecycle | null = has(a, "--retain") ? "retain" : has(a, "--remove") ? "remove" : null;
      return spawnCommand({
        role: a.pos[0]!,
        briefs: a.pos.slice(1),
        subagentType: str(a, "--subagent-type"),
        readonly: has(a, "--readonly"),
        environment: has(a, "--environment") ? "cloud" : null,
        cloudBaseBranch: str(a, "--cloud-base-branch"),
        effort: (a.flags.get("--effort") as EffortFlag | undefined) ?? null,
        seat: str(a, "--seat"),
        unlike: str(a, "--unlike"),
        name: str(a, "--name"),
        maySpawn: has(a, "--may-spawn"),
        lifecycle,
      }, env, (self, bin) => handoff("spawn", self, bin, env));
    },
  },
  wait: {
    who: "parent",
    args: "[child…]",
    pos: [0, Infinity],
    help: `Blocking collect for a caller nothing wakes, when its next: line names wait. Without a watcher it also redelivers, nudges, retries and falls back. Blocks at most ${MAX_WAIT_S} s.`,
    flags: {
      "--any": { kind: "bool", help: "return once one target is finished" },
      "--timeout": { kind: "seconds", arg: "S", help: `block at most S seconds (default ${MAX_WAIT_S})` },
    },
    run: (a, env) =>
      wait({ children: a.pos, any: has(a, "--any"), timeoutS: (a.flags.get("--timeout") as number | undefined) ?? MAX_WAIT_S }, env),
  },
  collect: {
    who: "parent",
    args: "[child…]",
    pos: [0, Infinity],
    help: "Print what finished children hand over, without waiting. Never blocks and never sends.",
    flags: {},
    run: (a, env) => collectCommand(a.pos, env),
  },
  watch: {
    who: "tool",
    args: "<main>",
    pos: [1, 1],
    help: "Internal: pstack-hc starts it. Tends a main agent's children and tells it when one has news.",
    flags: {},
    run: (a, env) => watch(parseTerminal(a.pos[0]!), env),
  },
  done: {
    who: "child",
    args: "",
    pos: [0, 0],
    help: "Mark this round finished. Refuses without a non-empty report.md. Never calls hc.",
    flags: { "--status": { kind: VERDICTS, help: "the verdict, when the task asks for one" } },
    run: (a, env) => done({ status: (str(a, "--status") as Verdict | null) }, env),
  },
  where: {
    who: "any",
    args: `<${FACTS.join("|")}> [child|PATH|NAME]`,
    pos: [1, 2],
    help: "One path or string for the calling CLI: transcripts [child|PATH], skills, rules, pstack, store, invoke NAME. transcripts PATH prints every CLI's folder for PATH and works outside hc.",
    flags: {},
    run(a, env) {
      const [f, arg] = a.pos;
      const fact: WhereFact | null =
        f === "transcripts" ? (arg?.startsWith("/") ? { f, path: parseAbsPath(arg) } : { f, child: arg ?? null })
        : f === "invoke" ? (arg ? { f, name: arg } : null)
        : (f === "skills" || f === "rules" || f === "pstack" || f === "store") && arg === undefined ? { f }
        : null;
      if (!fact) throw new Usage(`where: expected ${COMMANDS.where!.args}`);
      return where(fact, env);
    },
  },
  link: {
    who: "operator",
    args: "",
    pos: [0, 0],
    help: "Link packaged skills into the primary folder of each CLI on PATH.",
    flags: {
      "--cli": { kind: Object.keys(PROFILES), help: "select one CLI even if it is not on PATH" },
      "--exclude": { kind: "string", arg: "NAME,…", help: "omit these comma-separated skill names" },
      "--remove": { kind: "bool", help: "remove only pstack-hc skill links (all CLI folders unless selected)" },
    },
    async run(a, env) {
      if (has(a, "--remove") && has(a, "--exclude")) throw new Usage("link: --remove and --exclude exclude each other");
      const raw = str(a, "--exclude");
      const excluded = raw === null ? new Set<string>() : new Set(raw.split(",").map((s) => s.trim()).filter(Boolean));
      if (raw !== null && excluded.size === 0) throw new Usage("link: --exclude needs at least one skill name");
      return linkSkills(env, str(a, "--cli") as CliName | null, excluded, has(a, "--remove"));
    },
  },
  setup: {
    who: "operator",
    args: "",
    pos: [0, 0],
    help: "Write the config from detected CLIs and models when absent. Never overwrites.",
    flags: {},
    run: (_, env) => setup(env),
  },
  doctor: {
    who: "operator",
    args: "",
    pos: [0, 0],
    help: "Validate seats, hc, conflicting installs and skill names. Print the resolved role table.",
    flags: {},
    run: (_, env) => doctor(env),
  },
};

function value(cmd: string, flag: string, kind: Exclude<Kind, "bool">, raw: string): Value {
  if (kind === "string" && raw !== "") return raw;
  if (kind === "seconds" && /^\d+$/.test(raw) && Number(raw) > 0) return Number(raw);
  if (kind === "effort") {
    if (/^[+-]\d+$/.test(raw)) return { step: Number(raw) };
    if ((LEVELS as readonly string[]).includes(raw)) return { level: raw as Level };
  }
  if (Array.isArray(kind) && kind.includes(raw)) return raw;
  throw new Usage(`${cmd}: bad value for ${flag}: ${JSON.stringify(raw)}`);
}

function parse(name: string, cmd: Command, argv: readonly string[]): Args {
  const pos: string[] = [];
  const flags = new Map<string, Value>();
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i]!;
    if (!tok.startsWith("-") || tok === "-") {
      pos.push(tok);
      continue;
    }
    const eq = tok.indexOf("=");
    const key = eq < 0 ? tok : tok.slice(0, eq);
    const spec = cmd.flags[key];
    if (!spec) throw new Usage(`${name}: unknown flag ${key}`);
    if (flags.has(key)) throw new Usage(`${name}: ${key} given twice`);
    if (spec.kind === "bool") {
      if (eq >= 0) throw new Usage(`${name}: ${key} takes no value`);
      flags.set(key, true);
      continue;
    }
    // The value is the next token even when it starts with "-", so `--effort -1` works.
    const raw = eq >= 0 ? tok.slice(eq + 1) : argv[++i];
    if (raw === undefined) throw new Usage(`${name}: ${key} needs a value`);
    flags.set(key, value(name, key, spec.kind, raw));
  }
  const [min, max] = cmd.pos;
  if (pos.length < min || pos.length > max) throw new Usage(`${name}: expected ${cmd.args || "no arguments"}`);
  return { pos, flags };
}

function synopsis(name: string, cmd: Command): string {
  const flags = Object.entries(cmd.flags).map(([f, s]) =>
    `[${f}${s.kind === "bool" ? "" : ` ${s.arg ?? (Array.isArray(s.kind) ? s.kind.join("|") : "V")}`}]`);
  return [name, cmd.args, ...flags].filter(Boolean).join(" ");
}

function commandHelp(name: string, cmd: Command): string {
  const rows = Object.entries(cmd.flags).map(([f, s]) => `  ${f.padEnd(20)} ${s.help}`);
  return [`pstack-hc ${synopsis(name, cmd)}`, `  (${cmd.who}) ${cmd.help}`, ...rows].join("\n");
}

function help(): string {
  const rows = Object.entries(COMMANDS).map(([n, c]) => `  ${n.padEnd(8)} ${c.who.padEnd(9)} ${c.help}`);
  return [
    "pstack-hc: pstack subagents as hc terminals.",
    "",
    "Usage: pstack-hc <command> [args]   pstack-hc <command> --help   pstack-hc --skill (the manual)",
    "",
    ...rows,
  ].join("\n");
}

const NL = (s: string) => (s === "" || s.endsWith("\n") ? s : s + "\n");

/** The manual with every placeholder filled, by the same filler the generator uses on the spawn block it quotes. */
async function renderedManual(env: Env): Promise<string> {
  const { port } = locate(env);
  const { fill } = await import(join(port, "manual.mjs"));
  const terms: unknown = await import(join(port, "terms.mjs"));
  const { PING } = terms as { PING?: unknown };
  if (typeof PING !== "string") throw new Error("port/terms.mjs has no PING");
  const [manual, approvals] = await Promise.all([
    Bun.file(join(port, "manual.md")).text(),
    Bun.file(join(port, "approvals.md")).text(),
  ]);
  // No skill is in hand here, so the two per-skill placeholders read as what a step supplies, not as none.
  return fill(manual, { roles: "the roles its steps name", fields: "the fields its steps name", ping: PING, approvals: approvals.trim() });
}

async function main(argv: readonly string[], env: Env): Promise<number> {
  const [first, ...rest] = argv;
  if (first === undefined || first === "--help") {
    process.stdout.write(NL(help()));
    return 0;
  }
  if (first === "--skill" && rest.length === 0) {
    process.stdout.write(NL(await renderedManual(env)));
    return 0;
  }
  const cmd = Object.hasOwn(COMMANDS, first) ? COMMANDS[first] : undefined;
  try {
    if (!cmd) throw new Usage(`unknown command ${first}; see pstack-hc --help`);
    if (rest.includes("--help")) {
      process.stdout.write(NL(commandHelp(first, cmd)));
      return 0;
    }
    const out = await cmd.run(parse(first, cmd, rest), env);
    (out.code === 0 ? process.stdout : process.stderr).write(NL(out.text));
    return out.code;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    process.stderr.write(e instanceof Usage ? `pstack-hc: ${msg}\n` : `pstack-hc ${first}: ${msg.split("\n")[0]}\n`);
    // 2: the caller typed something wrong. 70 (EX_SOFTWARE): the command itself failed or is not implemented.
    return e instanceof Usage ? 2 : 70;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2), process.env);
