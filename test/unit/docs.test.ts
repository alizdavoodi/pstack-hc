import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The maintainer docs restate three lists the code owns: the placeholders the renderers fill, the files that exist, and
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

// A repo-relative path, or a bare uppercase doc name such as DESIGN.md: the two shapes the delete left behind.
const PATH = /(?:^|[\s`(\[])((?:(?:src|port|test|verify|nix|\.agents|docs)\/)[\w./-]+|[A-Z][A-Z0-9_-]*\.md)(?=$|[\s`)\]"',.])/g;

test("every file a maintainer doc names exists, so a deleted file stops taking its readers with it", () => {
  const missing: string[] = [];
  for (const doc of DOCS) {
    for (const [, path] of read(doc).matchAll(PATH)) {
      if (/[<>*]$/.test(path!) || path!.endsWith("/")) continue;
      if (!existsSync(join(ROOT, path!))) missing.push(`${doc}: ${path}`);
    }
  }
  expect(missing, "delete the reference with the file").toEqual([]);
});

test("the placeholder table lists exactly what the two renderers fill", () => {
  const documented = new Set([...read("AGENTS.md").matchAll(/^\| `\{\{([a-z_]+)\}\}` \|/gm)].map((m) => m[1]));
  const filled = new Set(["port/manual.md", "port/contract.md"].flatMap((f) => [...read(f).matchAll(/\{\{([a-z_]+)\}\}/g)].map((m) => m[1])));
  expect([...documented].sort(), "a placeholder the tables omit cannot be learned from the doc").toEqual([...filled].sort());
});

test("every verify fixture is read by a script, so a brief nothing starts is deleted", () => {
  const readers = DOCS.map(read).join("\n") + read("verify/live.sh");
  for (const f of readdirSync(join(ROOT, "verify/fixtures"))) {
    const name = f.replace(/\.md$/, "");
    expect(readers, `verify/fixtures/${f} is read by nothing … delete it, or name it in verify/live.sh`).toContain(name);
  }
});
