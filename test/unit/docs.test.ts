import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// The maintainer docs restate three lists the code owns: the placeholders each renderer fills, the files that exist, and
// the fixtures a script reads. Each drifted once with nothing failing: AGENTS.md's table omitted {{ping}} while G8
// required it (1ccfedb), six files still named DESIGN.md after d66ade7 deleted it (d6ac95c), and four fixtures read by
// no script survived a layout live.sh had stopped creating (1ccfedb).
const ROOT = join(import.meta.dir, "../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const DOCS = [
  "AGENTS.md",
  "README.md",
  ...(readdirSync(join(ROOT, ".agents/skills"), { recursive: true }) as string[])
    .filter((f) => f.endsWith(".md")).map((f) => join(".agents/skills", f)),
];

// A repo-relative path, often with a `:line` suffix, or a bare uppercase doc name such as DESIGN.md: the two shapes the
// delete left behind.
const PATH = /(?:^|[\s`(\[])((?:(?:src|port|test|verify|nix|\.agents|docs)\/)[\w./-]+|[A-Z][A-Z0-9_-]*\.md)(?=$|[\s`)\]"',.:])/g;

// Every basename in the checkout, so "a filename no file carries" means what it says. Symlinks are skipped: result/
// points into the store.
function basenames(): Set<string> {
  const names = new Set(readdirSync(ROOT));
  for (const dir of ["src", "port", "test", "verify", "nix", ".agents"]) {
    for (const rel of readdirSync(join(ROOT, dir), { recursive: true }) as string[]) {
      const full = join(ROOT, dir, rel);
      if (statSync(full).isSymbolicLink()) continue;
      names.add(rel.split("/").pop()!);
    }
  }
  return names;
}

test("every file a maintainer doc names exists, so a deleted file stops taking its readers with it", () => {
  const names = basenames();
  const missing: string[] = [];
  for (const doc of DOCS) {
    for (const [, found] of read(doc).matchAll(PATH)) {
      // A sentence can end on a path, and a file is often named with its line: neither is part of the name.
      const path = found!.replace(/:[\d:,]+$/, "").replace(/[.,;:]+$/, "");
      if (path.endsWith("/") || (path.includes("/") ? existsSync(join(ROOT, path)) : names.has(path))) continue;
      missing.push(`${doc}: ${path}`);
    }
  }
  expect(missing, "delete the reference with the file").toEqual([]);
});

// The two tables sit either side of the sentence that introduces the contract's table.
const rows = (text: string) => new Set([...text.matchAll(/^\| `\{\{([a-z_]+)\}\}` \|/gm)].map((m) => m[1]));
const filled = (file: string) => new Set([...read(file).matchAll(/\{\{([a-z_]+)\}\}/g)].map((m) => m[1]));

test("each placeholder table lists what its own file fills, so a row cannot hide in the other table", () => {
  const agents = read("AGENTS.md");
  const split = agents.indexOf("`port/contract.md` is filled by");
  expect(split, "AGENTS.md no longer introduces the contract table").toBeGreaterThan(0);
  const [manualRows, contractRows] = [rows(agents.slice(0, split)), rows(agents.slice(split))];
  const [manual, contract] = [filled("port/manual.md"), filled("port/contract.md")];
  const problems: string[] = [];
  for (const name of manual) {
    if (!manualRows.has(name) && !contract.has(name)) problems.push(`the manual table omits {{${name}}}, which port/manual.md fills`);
    if (!contract.has(name) && contractRows.has(name)) problems.push(`the contract table documents {{${name}}}, which only port/manual.md fills`);
  }
  for (const name of contract) {
    if (!contractRows.has(name) && !manual.has(name)) problems.push(`the contract table omits {{${name}}}, which port/contract.md fills`);
    if (!manual.has(name) && manualRows.has(name)) problems.push(`the manual table documents {{${name}}}, which only port/contract.md fills`);
    if (!manualRows.has(name) && !contractRows.has(name)) problems.push(`neither table documents {{${name}}}, which port/contract.md fills`);
  }
  expect(problems, "a row in the wrong table is a doc that teaches the wrong file").toEqual([]);
});

test("every verify fixture is read by a script, so a brief nothing starts is deleted", () => {
  const scripts = readdirSync(join(ROOT, "verify")).filter((f) => f.endsWith(".sh")).map((f) => read(join("verify", f))).join("\n");
  for (const f of readdirSync(join(ROOT, "verify/fixtures"))) {
    expect(scripts, `verify/fixtures/${f} is read by no script … delete it, or name it in verify/live.sh`).toContain(f);
  }
});
