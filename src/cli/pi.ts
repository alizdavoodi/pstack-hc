import { homedir } from "node:os";
import { join } from "node:path";
import type { AbsPath } from "../config.ts";
import type { Level } from "../roles.ts";
import type { CliProfile } from "./index.ts";

// The argv helpers the profiles share live here, not in index.ts: index.ts builds PROFILES from the
// profile modules, so a profile importing a value from it would read PROFILES' inputs before they exist.

/** The value of `--name v` or `--name=v`, last occurrence winning, as a CLI's own parser does. */
export function flagValue(words: readonly string[], names: readonly string[]): string | null {
  let v: string | null = null;
  words.forEach((w, i) => {
    for (const n of names) {
      if (w === n && words[i + 1] !== undefined) v = words[i + 1]!;
      else if (w.startsWith(`${n}=`)) v = w.slice(n.length + 1);
    }
  });
  return v;
}

export const asLevel = (s: string | null, ladder: readonly Level[]): Level | null =>
  s !== null && (ladder as readonly string[]).includes(s) ? (s as Level) : null;

/** A model's vendor, from a `provider/id` prefix or else the model name. */
export function familyOf(model: string | null): string | null {
  if (!model) return null;
  const [provider, id] = model.includes("/") ? [model.slice(0, model.indexOf("/")), model.slice(model.indexOf("/") + 1)] : [null, model];
  if (provider) return /^openai/.test(provider) ? "openai" : /^(google|gemini)/.test(provider) ? "google" : provider;
  return /^(claude|opus|sonnet|haiku|fable)/.test(id) ? "anthropic" : /^(gpt|o\d|codex)/.test(id) ? "openai" : /^gemini/.test(id) ? "google" : null;
}

/** pi and omp name a session folder after the cwd: `/a/b` becomes `--a-b--`. */
export const sessionFolder = (cwd: string) => `--${cwd.replace(/^\//, "").replace(/\//g, "-")}--`;

export const PI_LEVELS: readonly Level[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** Stdout of a listing command that starts no session; a non-zero exit throws with its stderr. `timeoutMs` ends the
 *  process at the limit, and its wait with it: a service the command started can keep holding the pipe. */
export async function output(argv: readonly string[], timeoutMs?: number): Promise<string> {
  // `env` is explicit because Bun resolves the executable through the environment the process started with (measured),
  // so a caller that puts a stand-in on PATH by changing process.env would otherwise reach the real CLI.
  const p = Bun.spawn([...argv], {
    env: process.env, stdout: "pipe", stderr: "pipe", stdin: "ignore", ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
  });
  const read = Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  read.catch(() => undefined); // the limit abandons the read
  const limit = timeoutMs === undefined ? null : new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error(`${argv.join(" ")} did not exit within ${timeoutMs} ms`)), timeoutMs).unref();
  });
  const [out, err, code] = await (limit === null ? read : Promise.race([read, limit]));
  if (code !== 0) throw new Error(`${argv.join(" ")} exited ${code}: ${err.trim().split("\n")[0] ?? ""}`);
  return out;
}

/** `pi --list-models` table: `provider model context max-out thinking images`. A model without thinking takes no effort. */
export function parsePiModels(table: string): Map<string, readonly Level[]> {
  return new Map(table.split("\n").slice(1).flatMap((line) => {
    const [provider, model, , , thinking] = line.trim().split(/\s+/);
    return provider && model && thinking ? [[`${provider}/${model}`, thinking === "yes" ? PI_LEVELS : []] as const] : [];
  }));
}

export const pi: CliProfile = {
  binary: "pi",
  apps: ["pi"],
  nativeSpawnTools: ["subagent"],
  carriesPersona: true,
  // pi has no approval prompts, so `approvals` changes nothing. Readonly removes the two writing tools.  [S4]
  launch(seat, o) {
    // The writer's rules are its system prompt, never a caller's persona: a blind writer gets one fixed prompt.
    if (o.blind) return [
      "pi", ...(seat.model ? ["--model", seat.model] : []), ...(seat.effort ? ["--thinking", seat.effort] : []),
      "--append-system-prompt", join(o.tree, "..", "port", "agents", "test-writer.md"),
      "--offline", "--no-extensions", "-e", join(o.tree, "..", "port", "confine.ts"),
      ...o.piExtensions.flatMap((p) => ["-e", p]),
      "--no-mcp", "--no-skills", "--no-context-files", "--no-prompt-templates", "--no-themes",
      "--tools", "read,grep,find,ls,edit,write",
    ];
    return [
      "pi",
      ...(seat.model ? ["--model", seat.model] : []),
      ...(seat.effort ? ["--thinking", seat.effort] : []),
      // Measured: given a path, pi appends the file's text.
      ...(o.persona ? ["--append-system-prompt", o.persona] : []),
      "--exclude-tools", [...pi.nativeSpawnTools, ...(o.readonly ? ["edit", "write"] : [])].join(","),
    ];
  },
  refuse: () => null,
  parse(argv) {
    const raw = flagValue(argv, ["--model"]);
    // `--model provider/id:thinking` is pi's shorthand; an explicit --thinking wins.
    const m = raw === null ? null : /^(.*):([a-z]+)$/.exec(raw);
    const suffix = m ? asLevel(m[2]!, PI_LEVELS) : null;
    return { model: suffix && m ? m[1]! : raw, effort: asLevel(flagValue(argv, ["--thinking"]), PI_LEVELS) ?? suffix ?? null };
  },
  efforts: () => PI_LEVELS,
  family: familyOf,
  catalog: async () => parsePiModels(await output(["pi", "--list-models"])),
  transcripts: (cwd) => join(homedir(), ".pi", "agent", "sessions", sessionFolder(cwd)) as AbsPath,
  // pi reads its own folder and the shared Agent Skills one; both exist on the operator machine.
  get skills() { return [join(homedir(), ".agents", "skills"), join(homedir(), ".pi", "agent", "skills")] as AbsPath[]; },
  get rules() { return join(homedir(), ".pi", "agent", "AGENTS.md") as AbsPath; },
  invoke: (skill) => `/skill:${skill}`,
};
