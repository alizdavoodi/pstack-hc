import { expect, test } from "bun:test";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCapsule, prepareCapsule } from "../../src/child.ts";
import { parseAbsPath } from "../../src/config.ts";
import { parseTestTask } from "../../src/test-task.ts";

const task = () => ({ version: 1, base: "HEAD", spec: "spec.md", dest: "test/unit", context: {
  declarations: ["api.d.ts"], examples: ["test/example.ts"], support: [], docs: [],
} });

test("task boundary rejects malformed shapes and every excluded path", () => {
  expect(String(parseTestTask(JSON.stringify(task())).dest)).toBe("test/unit");
  for (const text of ["{", "null", "[]", JSON.stringify({ ...task(), version: 2 }), JSON.stringify({ ...task(), base: "-x" }),
    JSON.stringify({ ...task(), context: {} }), JSON.stringify({ ...task(), context: { ...task().context, examples: [] } }),
    JSON.stringify({ ...task(), context: { ...task().context, examples: ["a", "b", "c", "d"] } }),
    JSON.stringify({ ...task(), execution: {} })]) expect(() => parseTestTask(text)).toThrow();
  for (const path of ["", ".", "/abs", "../spec", "a/../spec", ".git/config", "a/.git/x", "__snapshots__/x", "a.snap", "a/golden/x", ".pstack/brief.md", "a\\b"]) {
    for (const key of ["spec", "dest"])
      expect(() => parseTestTask(JSON.stringify({ ...task(), [key]: path })), `${key} ${path}`).toThrow();
    expect(() => parseTestTask(JSON.stringify({ ...task(), context: { ...task().context, docs: [path] } }))).toThrow();
  }
});

test("capsule copies exact committed blobs, excludes untracked files and refuses symlinks", async () => {
  const root = mkdtempSync(join(tmpdir(), "blind-unit-"));
  const repo = join(root, "repo");
  mkdirSync(join(repo, "test"), { recursive: true });
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(["git", "-c", "commit.gpgsign=false", ...args], { cwd: repo });
    if (r.exitCode !== 0) throw new Error(r.stderr.toString());
    return r.stdout.toString().trim();
  };
  try {
    git("init", "-q");
    git("config", "user.name", "Test"); git("config", "user.email", "test@example.com");
    writeFileSync(join(repo, "spec.md"), "Sum the arguments.\n\n");
    writeFileSync(join(repo, "api.d.ts"), "export declare function add(a: number, b: number): number;\n");
    writeFileSync(join(repo, "test/example.ts"), "example\n");
    symlinkSync("spec.md", join(repo, "link.md"));
    git("add", "."); git("commit", "-qm", "fixture");
    writeFileSync(join(repo, "spec.md"), "working tree leak");
    writeFileSync(join(repo, "untracked.md"), "untracked leak");
    const input = await prepareCapsule(parseAbsPath(repo), parseTestTask(JSON.stringify(task())));
    const capsule = parseAbsPath(join(root, "capsule"));
    await buildCapsule(capsule, input);
    expect(readFileSync(join(capsule, "spec.md"), "utf8")).toBe("Sum the arguments.\n\n");
    expect(readdirSync(capsule)).not.toContain(".git");
    const manifest = JSON.parse(readFileSync(join(capsule, ".pstack/manifest.json"), "utf8"));
    expect(manifest.files.map((f: { kind: string }) => f.kind)).toEqual(["spec", "declaration", "example"]);
    for (const f of manifest.files) expect(lstatSync(join(capsule, f.path)).isSymbolicLink()).toBe(false);
    for (const spec of ["link.md", "untracked.md", "test", "missing.md"])
      await expect(prepareCapsule(parseAbsPath(repo), parseTestTask(JSON.stringify({ ...task(), spec })))).rejects.toThrow(spec === "link.md" ? "symlink" : "not a tracked blob");
    await expect(prepareCapsule(parseAbsPath(repo), parseTestTask(JSON.stringify({ ...task(), base: "absent" })))).rejects.toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
