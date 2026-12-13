import type { AbsPath, Config, Env } from "../config.ts";
import type { CliName, Level, Offered, ResolvedSeat } from "../roles.ts";
import { agy } from "./agy.ts";
import { claude } from "./claude.ts";
import { codex } from "./codex.ts";
import { omp } from "./omp.ts";
import { opencode } from "./opencode.ts";
import { pi } from "./pi.ts";

/** What a child is told to use, so a profile can grant exactly that: read `tree`, write `dir` (its state dir), write `templates`
 * when it may spawn, and write `git` (the repository's common dir and this worktree's own git dir) when it has a worktree. */
export type LaunchOptions = {
  approvals: Config["approvals"]; readonly: boolean; maySpawn: boolean; dir: AbsPath; cwd: AbsPath; tree: AbsPath;
  templates: AbsPath | null; git: { common: AbsPath; gitdir: AbsPath; signs: boolean } | null;
  persona: AbsPath | null; // the child's persona agent file, for a profile that `carriesPersona`
  // The hc core's socket, for a launch that moves XDG_STATE_HOME: the child's `hc` then still reaches this core.
  hcSocket?: AbsPath;
};

export interface CliProfile {
  readonly binary: string;
  readonly apps: readonly string[]; // hc status.app: claude-code | codex | pi | omp | opencode | antigravity (measured)
  readonly nativeSpawnTools: readonly string[]; // named in the block; launch() disables them where the CLI can  [S4]
  readonly carriesPersona: boolean; // launch() puts o.persona in the system prompt; otherwise the brief tells the child to read it
  launch(seat: ResolvedSeat, o: LaunchOptions): readonly string[];
  refuse(o: LaunchOptions): string | null; // a launch this CLI cannot carry out, said in one line, or null
  // `hc keys` words that answer its permission prompt: approve this one command, or every one for the rest of the session
  readonly approve?: { readonly once: readonly string[]; readonly session: readonly string[] };
  // A folder-trust dialog the CLI raises before its first turn, as hc reports its message, and the keys that clear it
  // (claude, measured). Only a start block whose message is this text gets these keys.
  readonly trust?: { readonly msg: string; readonly keys: readonly string[] };
  parse(argv: readonly string[]): { model: string | null; effort: Level | null }; // for inherit-parent
  efforts(model: string | null): readonly Level[];
  readonly liveEfforts?: true; // spawn narrows efforts() with catalog(): the levels the model really offers
  family(model: string | null): string | null;
  catalog(timeoutMs?: number): Promise<ReadonlyMap<string, readonly Level[]>>; // setup and doctor; spawn bounds a live read
  transcripts(cwd: AbsPath): AbsPath;
  readonly skills: readonly AbsPath[];
  readonly rules: AbsPath;
  invoke(skill: string): string;
}

export const PROFILES = { claude, codex, pi, omp, opencode, agy } as const;

/** Every supported CLI currently resolvable on `env.PATH`, mapped to its executable path. */
export function onPath(env: Env): Map<CliName, string> {
  return new Map((Object.keys(PROFILES) as CliName[]).flatMap((c) => {
    const at = Bun.which(PROFILES[c].binary, { PATH: env.PATH ?? "" });
    return at ? [[c, at] as const] : [];
  }));
}

/** One `Offered` for resolve() from catalogs already read: a listed model gives its levels, and every other CLI or model
 *  gives null so the profile's ladder applies. Doctor and spawn both build theirs here, so they cannot disagree. */
export function offeredFrom(cats: ReadonlyMap<CliName, ReadonlyMap<string, readonly Level[]> | Error>): Offered {
  return (cli, model) => {
    const cat = cats.get(cli);
    return model === null || cat === undefined || cat instanceof Error ? null : cat.get(model) ?? null;
  };
}
