import type { AbsPath, Config } from "../config.ts";
import type { Level, ResolvedSeat } from "../roles.ts";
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
  persona: AbsPath | null; // the persona's agent file, which a profile that `carriesPersona` appends to the system prompt
  blind: { capsule: AbsPath } | null;
  piExtensions: readonly AbsPath[];
};

export interface CliProfile {
  readonly binary: string;
  readonly apps: readonly string[]; // hc status.app: claude-code | codex | pi | omp | opencode (measured)
  readonly nativeSpawnTools: readonly string[]; // named in the block; launch() disables them where the CLI can  [S4]
  readonly carriesPersona: boolean; // launch() puts o.persona in the system prompt; otherwise the brief tells the child to read it
  launch(seat: ResolvedSeat, o: LaunchOptions): readonly string[];
  refuse(o: LaunchOptions): string | null; // a launch this CLI cannot carry out, said in one line, or null
  // `hc keys` words that answer its permission prompt: approve this one command, or every one for the rest of the session
  readonly approve?: { readonly once: readonly string[]; readonly session: readonly string[] };
  parse(argv: readonly string[]): { model: string | null; effort: Level | null }; // for inherit-parent
  efforts(model: string | null): readonly Level[];
  family(model: string | null): string | null;
  catalog(): Promise<ReadonlyMap<string, readonly Level[]>>; // setup and doctor only
  transcripts(cwd: AbsPath): AbsPath;
  readonly skills: readonly AbsPath[];
  readonly rules: AbsPath;
  invoke(skill: string): string;
}

export const PROFILES = { claude, codex, pi, omp, opencode } as const;
