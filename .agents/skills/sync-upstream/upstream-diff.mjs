#!/usr/bin/env node
// Diffs two resolved upstream sources for the sync-upstream skill, and says which of the changes the port reads.
//
// The failure this exists for: `--override-input` reaches a flake build but never builtins.getFlake, so a step that
// resolved the target through ./. 's own input diffed the old pin against itself, printed 0 lines, and every sync read
// an empty diff as "nothing changed" (00f8bff). An empty pstack/ diff is also the normal case now, because upstream
// ships most weeks as third_party plugin additions, so the two cannot be told apart by line count alone. Both paths
// are therefore checked for equality and every changed path is classified.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { UPSTREAM_GENERATOR } from "../../../generate.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** Every upstream path the port reads: pstack/ wholesale, the generator script G2 parses TERMS from, and each companion
 *  skill generate.mjs bundles. */
export function readset(portDir) {
  const companions = JSON.parse(readFileSync(join(portDir, "companions.json"), "utf8"));
  return ["pstack/", UPSTREAM_GENERATOR, ...companions.map((c) => `${c.plugin}/skills/${c.skill}/`)];
}

/** Splits the paths `diff -rq` reports into those the port reads and those it does not. */
export function classify(paths, prefixes) {
  const read = (p) => prefixes.some((x) => p === x.slice(0, -1) || p.startsWith(x));
  return { read: paths.filter(read), other: paths.filter((p) => !read(p)) };
}

// `Files <old>/a and <new>/a differ`, `Only in <new>/b: c`, `Only in <old>: c` for a path at the root, and the type-change
// line Apple diff prints instead of either when one side is a directory.
export function changedPaths(report, oldPath, newPath) {
  const onlyIn = (line, root) => {
    const head = `Only in ${root}`;
    if (!line.startsWith(head)) return null;
    const rest = line.slice(head.length);
    if (!rest.startsWith(": ") && !rest.startsWith("/")) return null;
    return rest.slice(rest.startsWith(": ") ? 2 : 1).replace(/^([^:]*): (.*)$/, "$1/$2");
  };
  const typeChange = new RegExp(`^File ${oldPath}/(.+) is a (?:directory|regular file) while file ${newPath}/`);
  return report.split("\n").filter(Boolean).flatMap((line) => {
    if (line.startsWith(`Files ${oldPath}/`)) return [line.slice(`Files ${oldPath}/`.length).split(" and ")[0]];
    const changed = typeChange.exec(line);
    if (changed) return [changed[1]];
    return [onlyIn(line, newPath) ?? onlyIn(line, oldPath)].filter((p) => p !== null);
  });
}

function main([oldArg, newArg, outArg]) {
  if (!oldArg || !newArg) {
    console.error("usage: node .agents/skills/sync-upstream/upstream-diff.mjs <old-source> <new-source> [out-dir]");
    return 2;
  }
  // A store path often reaches the skill through a symlink or a gcroot, and two spellings of one source must be refused.
  const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
  const [oldPath, newPath] = [oldArg, newArg].map(real);
  if (oldPath === newPath) {
    console.error(`refused: both sources are ${oldPath}, so this diffs a revision against itself and reports 0 lines.`);
    console.error("  --override-input never reaches builtins.getFlake: resolve the target with builtins.fetchTree, not ./. 's input.");
    return 1;
  }
  const diff = (args, max) => spawnSync("diff", args, { encoding: "utf8", maxBuffer: max });
  const pstack = diff(["-ru", join(oldPath, "pstack"), join(newPath, "pstack")], 1 << 28);
  if (pstack.status === 2) {
    console.error(`refused: ${pstack.stderr.split("\n")[0]}`);
    return 1;
  }
  const tree = diff(["-rq", oldPath, newPath], 1 << 30);
  const paths = changedPaths(tree.stdout, oldPath, newPath);
  const { read, other } = classify(paths, readset(join(ROOT, "port")));

  const outDir = outArg ? resolve(outArg) : join(ROOT, ".pstack");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "upstream.diff"), pstack.stdout);
  const lines = pstack.stdout === "" ? 0 : pstack.stdout.split("\n").length - 1;
  console.log(`old ${oldPath}`);
  console.log(`new ${newPath}`);
  console.log(`pstack diff ${lines} lines in ${join(outDir, "upstream.diff")}`);
  const tops = [...new Set(other.map((p) => p.split("/")[0] === p ? p : `${p.split("/")[0]}/`))].sort();
  console.log(`read ${read.length} changed path${read.length === 1 ? "" : "s"} the port consumes${read.length ? ":" : " — nothing it reads changed"}`);
  for (const p of read.slice(0, 20)) console.log(`  ${p}`);
  if (read.length > 20) console.log(`  … ${read.length - 20} more`);
  console.log(`other ${other.length} changed path${other.length === 1 ? "" : "s"} outside the read set: ${tops.join(" ") || "none"}`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
