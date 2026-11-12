import { existsSync } from "node:fs";
import { childDir, listChildren, parseChildName, readLaunch, runDir } from "./child.ts";
import { PROFILES } from "./cli/index.ts";
import { locate, parseAbsPath, type AbsPath, type Env, type Outcome } from "./config.ts";
import { hc, NotInHc, type HcTerminal } from "./hc.ts";
import type { CliName } from "./roles.ts";

export const FACTS = ["transcripts", "skills", "rules", "pstack", "store", "invoke"] as const;

/** `pstack-hc where` argv. */
export type WhereFact =
  | { f: "transcripts"; child: string | null }
  | { f: "transcripts"; path: AbsPath }
  | { f: "skills" } | { f: "rules" } | { f: "pstack" } | { f: "store" }
  | { f: "invoke"; name: string };

const ok = (text: string): Outcome => ({ text, code: 0 });
const no = (text: string): Outcome => ({ text: `pstack-hc where: ${text}`, code: 1 });

/** The CLI running in an hc terminal, from the app hc measured, never from argv. */
export function cliOf(t: HcTerminal): CliName | null {
  const app = t.status?.app;
  return (Object.keys(PROFILES) as CliName[]).find((c) => app && PROFILES[c].apps.includes(app)) ?? null;
}

/** A fact about one CLI. Transcripts print nothing when the folder does not exist: a calling script reads empty as "no recent chats". */
export function answer(fact: Exclude<WhereFact, { f: "pstack" | "store" } | { f: "transcripts"; child: string } | { f: "transcripts"; path: AbsPath }>, cli: CliName, cwd: string): Outcome {
  const p = PROFILES[cli];
  switch (fact.f) {
    case "transcripts": {
      const dir = p.transcripts(parseAbsPath(cwd));
      return ok(existsSync(dir) ? dir : "");
    }
    case "skills": return ok(p.skills.join("\n"));
    case "rules": return ok(p.rules);
    case "invoke": return ok(p.invoke(fact.name));
  }
}

/** Every CLI's transcript folder for a path, one per line, the ones that exist. Pure path functions, so it needs no hc terminal: the worktree audit reads it for any worktree, from a child too. */
export function transcriptsOf(path: AbsPath): Outcome {
  const dirs = new Set(Object.values(PROFILES).map((p) => p.transcripts(path)));
  return ok([...dirs].filter((d) => existsSync(d)).join("\n"));
}

/** One path or string for the calling CLI. */
export async function where(fact: WhereFact, env: Env): Promise<Outcome> {
  if (fact.f === "pstack") {
    const tree = locate(env).pstack;
    return tree ? ok(tree) : no("no generated tree; run the packaged pstack-hc");
  }
  if (fact.f === "transcripts" && "path" in fact) return transcriptsOf(fact.path);
  let self: HcTerminal;
  try { self = await hc.self(); }
  catch (e) {
    if (e instanceof NotInHc) return no(`${e.message}; it answers for the CLI running in one`);
    throw e;
  }
  if (fact.f === "store") return ok(runDir(env, self));
  if (fact.f === "transcripts" && fact.child !== null) {
    // Resolved through this agent's own run dir, so a raw hc address can never point it at a stranger's terminal.
    const run = runDir(env, self);
    const name = parseChildName(fact.child);
    if (!(await listChildren(run)).includes(name)) return no(`no child ${fact.child} in this agent's run`);
    const l = await readLaunch(childDir(run, name));
    const dir = PROFILES[l.seat.cli].transcripts(l.cwd);
    return ok(existsSync(dir) ? dir : "");
  }
  const cli = cliOf(self);
  if (!cli) return no(`hc reports app ${JSON.stringify(self.status?.app ?? null)} for ${self.address}, which no CLI profile claims`);
  return answer(fact as Parameters<typeof answer>[0], cli, process.cwd());
}
