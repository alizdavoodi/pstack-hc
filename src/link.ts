import { accessSync, constants, existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, renameSync, symlinkSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { onPath, PROFILES } from "./cli/index.ts";
import { locate, type Env, type Outcome } from "./config.ts";
import type { CliName } from "./roles.ts";

/** Every packaged layout (Nix, release tarball, Homebrew) places skills under this suffix. */
export const TREE_MARK = "/share/pstack-hc/pstack/skills/";

/** Atomically replace an existing link so the skill name never goes missing during an update. */
function relink(path: string, target: string): void {
  const tmp = `${path}.pstack-hc-${process.pid}`;
  symlinkSync(target, tmp);
  try {
    renameSync(tmp, path);
  } catch (e) {
    unlinkSync(tmp);
    throw e;
  }
}

export function linkSkills(env: Env, cli: CliName | null, excluded: ReadonlySet<string>, remove: boolean): Outcome {
  const tree = locate(env).pstack;
  if (!tree && !remove) return { code: 1, text: "no generated tree; run the packaged pstack-hc" };
  const source = tree && join(tree, "skills");
  const wanted = new Set(source && !remove ? readdirSync(source, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(source, entry.name, "SKILL.md")) && !excluded.has(entry.name))
    .map((entry) => entry.name) : []);
  const detected = onPath(env);
  const profiles = cli ? [PROFILES[cli]] : (Object.keys(PROFILES) as CliName[])
    .filter((c) => remove || detected.has(c)).map((c) => PROFILES[c]);
  if (!profiles.length) return { code: 0, text: "no supported CLI on PATH; run pstack-hc link --cli NAME to select one" };

  const lines: string[] = [];
  for (const folder of new Set(profiles.map((p) => p.skills[0]!))) {
    if (remove && !existsSync(folder)) continue;
    try {
      if (!remove) mkdirSync(folder, { recursive: true });
      accessSync(folder, constants.W_OK);
    } catch (e) {
      if (["EROFS", "EACCES", "EPERM"].includes((e as NodeJS.ErrnoException).code ?? "")) {
        lines.push(`skipped ${folder}: read-only or not writable (managed by Nix or Home Manager?)`);
        continue;
      }
      throw e;
    }
    let linked = 0, removed = 0, unchanged = 0;
    for (const name of new Set([...readdirSync(folder), ...wanted])) {
      const path = join(folder, name);
      const target = source && join(source, name);
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat) {
        // Inspect the direct target and require matching skill basename: a retired package may already be gone,
        // a Home Manager link points through home-manager-files first, and a user alias is not ours to edit.
        const to = stat.isSymbolicLink() && resolve(folder, readlinkSync(path)).replace(/\/$/, "");
        if (!to || (to !== target && !to.endsWith(`${TREE_MARK}${name}`))) {
          if (wanted.has(name)) lines.push(`skipped ${path}: already exists and is not a pstack-hc link`);
          continue;
        }
        if (to === target && wanted.has(name)) { unchanged++; continue; }
        if (target && wanted.has(name)) {
          relink(path, target);
          linked++;
          continue;
        }
        unlinkSync(path);
        removed++;
        continue;
      }
      if (target && wanted.has(name)) { symlinkSync(target, path); linked++; }
    }
    lines.push(`${folder}: ${linked} linked, ${removed} removed, ${unchanged} unchanged`);
  }
  return { code: 0, text: lines.join("\n") || "no skill folders to clean" };
}
