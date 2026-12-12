import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "..", "..", ".agents", "skills", "sync-upstream", "upstream-diff.mjs");
const { changedPaths, classify, readset } = await import(SCRIPT);

// Two resolved upstream sources, shaped like cursor/plugins: the port reads pstack/ and the bundled companions, and
// upstream ships most weeks as third_party plugin additions the port never sees.
function sources(pstack = "same\n") {
  const dir = mkdtempSync(join(tmpdir(), "pstack-hc-upstream-"));
  const put = (side: string, path: string, body: string) => {
    mkdirSync(join(dir, side, path, ".."), { recursive: true });
    writeFileSync(join(dir, side, path), body);
  };
  for (const side of ["old", "new"]) {
    put(side, "pstack/skills/how/SKILL.md", pstack);
    put(side, "cursor-team-kit/skills/deslop/SKILL.md", "Remove slop.\n");
    put(side, "third_party/known/mcp.json", "{}\n");
  }
  return { old: join(dir, "old"), new: join(dir, "new"), dir, put };
}

function run(...args: string[]) {
  const p = Bun.spawnSync(["node", SCRIPT, ...args]);
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}

test("a source diffed against itself is refused, because --override-input never reaches builtins.getFlake", () => {
  const { old, dir } = sources();
  const r = run(old, old, join(dir, "out"));
  expect(r.code).toBe(1);
  expect(r.err).toContain("diffs a revision against itself and reports 0 lines");
  expect(r.err, "the message names the fix, not just the fault").toContain("builtins.fetchTree");
});

test("a second path to the same source is refused too, since a gcroot or result link is how a pin arrives", () => {
  const { old, dir } = sources();
  const link = join(dir, "pin-link");
  symlinkSync(old, link);
  const r = run(old, link, join(dir, "out"));
  expect(r.code).toBe(1);
  expect(r.err).toContain("diffs a revision against itself");
});

test("an empty pstack diff is reported as such, with the marketplace paths that did change", () => {
  const { old, dir } = sources();
  const newPath = join(dir, "new");
  mkdirSync(join(newPath, "third_party"), { recursive: true });
  writeFileSync(join(newPath, "third_party/shipped-new-plugin"), "");
  const r = run(old, newPath, join(dir, "out"));
  expect(r.code).toBe(0);
  expect(r.out).toContain("pstack diff 0 lines");
  expect(r.out).toMatch(/read 0 changed paths the port consumes/);
  expect(r.out, "the reader is told what changed and that the port does not read it").toContain("third_party/");
  expect(readFileSync(join(dir, "out", "upstream.diff"), "utf8")).toBe("");
});

test("a pstack file and a bundled companion are the two kinds of change the port reads", () => {
  const { old, dir, put } = sources();
  const newPath = join(dir, "new");
  put("new", "pstack/skills/how/SKILL.md", "changed\n");
  put("new", "cursor-team-kit/skills/deslop/SKILL.md", "Remove slop carefully.\n");
  const r = run(old, newPath, join(dir, "out"));
  expect(r.code).toBe(0);
  expect(r.out).toContain("read 2 changed paths the port consumes");
  expect(r.out).toContain("pstack/skills/how/SKILL.md");
  expect(r.out).toContain("cursor-team-kit/skills/deslop/SKILL.md");
  expect(readFileSync(join(dir, "out", "upstream.diff"), "utf8")).toContain("pstack/skills/how/SKILL.md");
});

test("the read set is pstack/, the generator script G2 parses, and each companion skill", () => {
  // generate.mjs reads TERMS out of the generator script for G2, so a sync that only changes it still changes what G2 sees.
  const prefixes = readset(join(import.meta.dir, "..", "..", "port"));
  expect(classify(["scripts/generate-pstack-harness-trees.mjs"], prefixes).read).toEqual(["scripts/generate-pstack-harness-trees.mjs"]);
  expect(classify(["cursor-team-kit/skills/deslop/SKILL.md", "pstack/skills/how/SKILL.md"], prefixes).read).toHaveLength(2);
  expect(classify(["third_party/new-plugin/mcp.json", "README.md", ".github/workflows/x.yml"], prefixes).read).toEqual([]);
});

test("diff -rq's three line shapes and the read set agree on what the port consumes", () => {
  const [o, n] = ["/nix/old", "/nix/new"];
  const report = [
    `Files ${o}/pstack/skills/how/SKILL.md and ${n}/pstack/skills/how/SKILL.md differ`,
    `Only in ${n}/third_party/new-plugin: mcp.json`,
    `Only in ${o}/third_party/gone-plugin: mcp.json`,
    `Only in ${n}: README.md`,
    `File ${o}/pstack/skills/arena is a directory while file ${n}/pstack/skills/arena is a regular file`,
  ].join("\n");
  const paths = changedPaths(report, o, n);
  expect(paths).toEqual([
    "pstack/skills/how/SKILL.md", "third_party/new-plugin/mcp.json", "third_party/gone-plugin/mcp.json", "README.md", "pstack/skills/arena",
  ]);
  expect(classify(paths, ["pstack/", "cursor-team-kit/skills/deslop/"])).toEqual({
    read: ["pstack/skills/how/SKILL.md", "pstack/skills/arena"],
    other: ["third_party/new-plugin/mcp.json", "third_party/gone-plugin/mcp.json", "README.md"],
  });
});
