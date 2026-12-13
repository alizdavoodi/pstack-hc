import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// Keep doc references, port prose placement, template placeholders/tags, and verify fixtures honest without duplicating
// code-owned tables in maintainer prose.
const ROOT = join(import.meta.dir, "../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const DOCS = [
  "AGENTS.md",
  "README.md",
  ...(readdirSync(join(ROOT, ".agents/skills"), { recursive: true }) as string[])
    .filter((f) => f.endsWith(".md")).map((f) => join(".agents/skills", f)),
];

const IGNORED_DIRS = new Set([".git", ".claude", ".orchestrate", ".pstack", "node_modules", "result"]);
const ALLOWED_MD = /^(?:AGENTS\.md|README\.md|port\/[^/]+\.md|\.agents\/skills\/.+\.md|verify\/fixtures\/[^/]+\.md)$/;

function walkMd(dir = "", out: string[] = []): string[] {
  for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    if (entry.isSymbolicLink() || IGNORED_DIRS.has(entry.name)) continue;
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) walkMd(rel, out);
    else if (entry.name.endsWith(".md")) out.push(rel);
  }
  return out;
}

test("port-owned prose lives only in port/ (no stray .md files in src/, docs/, test/, or elsewhere)", () => {
  const stray = walkMd().filter((p) => !ALLOWED_MD.test(p)).sort();
  expect(stray, "port-owned prose belongs in port/ (not src/, docs/, or elsewhere)").toEqual([]);
});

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

test("every placeholder in port/manual.md and every tag in src/child.ts matches its template", () => {
  const manualPlaceholders = new Set([...read("port/manual.md").matchAll(/\{\{([a-z_]+)\}\}/g)].map((m) => m[1]));
  expect([...manualPlaceholders].sort(), "port/manual.md placeholders must match what generate.mjs and main.ts fill")
    .toEqual(["approvals", "fields", "ping", "roles"]);

  const contractTags = new Set([...read("port/contract.md").matchAll(/^\[([a-z-]+)\] /gm)].map((m) => m[1]));
  const childTagsMatch = read("src/child.ts").match(/const TAGS = \[([^\]]+)\]/);
  expect(childTagsMatch, "src/child.ts TAGS definition").not.toBeNull();
  const codeTags = new Set([...childTagsMatch![1]!.matchAll(/"([a-z-]+)"/g)].map((m) => m[1]));
  expect([...contractTags].sort(), "port/contract.md tags and src/child.ts TAGS must match").toEqual([...codeTags].sort());
});

test("every verify fixture is read by a script, so a brief nothing starts is deleted", () => {
  const scripts = readdirSync(join(ROOT, "verify")).filter((f) => f.endsWith(".sh")).map((f) => read(join("verify", f))).join("\n");
  for (const f of readdirSync(join(ROOT, "verify/fixtures"))) {
    expect(scripts, `verify/fixtures/${f} is read by no script … delete it, or name it in verify/live.sh`).toContain(f);
  }
});
