import { expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Exercise the real CLI with a private HOME. Only the fake Claude binary is discoverable.
test("link reconciles selected skills without taking over other files or link managers", () => {
  const home = mkdtempSync(join(tmpdir(), "pstack-hc-link-"));
  const tree = join(home, "prefix/share/pstack-hc");
  const src = join(tree, "pstack/skills");
  const folder = join(home, ".claude/skills");
  const path = (name: string) => join(folder, name);
  const bin = join(home, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), "", { mode: 0o755 });
  const run = (...args: string[]) => {
    const p = Bun.spawnSync([process.execPath, join(import.meta.dir, "../../src/main.ts"), "link", ...args], {
      env: { HOME: home, PATH: bin, PSTACK_HC_TREE: tree },
    });
    expect(p.exitCode, p.stderr.toString()).toBe(0);
    return p.stdout.toString();
  };
  try {
    for (const n of ["fresh", "excluded", "file", "dir", "foreign", "dangling", "update"]) {
      mkdirSync(join(src, n), { recursive: true });
      writeFileSync(join(src, n, "SKILL.md"), `# ${n}\n`);
    }
    mkdirSync(join(src, "not-a-skill"), { recursive: true }); // directory without SKILL.md is ignored
    mkdirSync(path("dir"), { recursive: true });
    writeFileSync(path("file"), "mine");
    symlinkSync(join(home, "managed"), path("foreign"));
    symlinkSync(join(src, "foreign"), join(home, "managed")); // indirect manager's link that resolves into our package
    symlinkSync(join(src, "fresh"), path("my-alias")); // operator alias pointing at our skill under another name
    symlinkSync("/missing", path("dangling"));
    const old = join(home, "old/share/pstack-hc/pstack/skills");
    for (const n of ["retired", "update"]) symlinkSync(join(old, n), path(n));
    const output = run("--exclude", " excluded ");
    expect(readlinkSync(path("fresh"))).toBe(join(src, "fresh"));
    expect(readlinkSync(path("update"))).toBe(join(src, "update"));
    expect(existsSync(path("not-a-skill"))).toBe(false);
    expect(lstatSync(path("retired"), { throwIfNoEntry: false })).toBeUndefined();
    expect(existsSync(path("excluded"))).toBe(false);
    expect(readlinkSync(path("my-alias"))).toBe(join(src, "fresh"));
    for (const n of ["dir", "file", "foreign", "dangling"]) expect(output).toContain(`skipped ${path(n)}`);
    expect(run("--exclude", "excluded")).toContain("0 linked, 0 removed, 2 unchanged");
    run("--exclude", "fresh, excluded");
    expect(existsSync(path("fresh"))).toBe(false);
    const codex = join(home, ".codex/skills/fresh");
    expect(existsSync(codex)).toBe(false);
    run("--cli", "codex");
    expect(readlinkSync(codex)).toBe(join(src, "fresh"));
    // Shared primary folder (~/.agents/skills) for pi and omp is written once.
    writeFileSync(join(bin, "pi"), "", { mode: 0o755 });
    writeFileSync(join(bin, "omp"), "", { mode: 0o755 });
    const sharedOut = run();
    expect(sharedOut.split(`${join(home, ".agents/skills")}:`).length - 1).toBe(1);
    run("--remove", "--cli", "claude");
    expect(existsSync(path("update"))).toBe(false);
    expect(readlinkSync(path("my-alias"))).toBe(join(src, "fresh")); // alias preserved on remove too
    expect(existsSync(codex)).toBe(true);
    run("--remove"); // also finds links for the absent Codex CLI
    expect(existsSync(codex)).toBe(false);
    expect(lstatSync(path("dir")).isDirectory()).toBe(true);
    expect(readFileSync(path("file"), "utf8")).toBe("mine");
    expect(readlinkSync(path("foreign"))).toBe(join(home, "managed"));
    expect(readlinkSync(path("dangling"))).toBe("/missing");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("link skips a read-only skill folder with a clear note instead of failing with EROFS/EACCES", () => {
  const home = mkdtempSync(join(tmpdir(), "pstack-hc-link-ro-"));
  const tree = join(home, "prefix/share/pstack-hc");
  const src = join(tree, "pstack/skills");
  const roFolder = join(home, ".claude/skills");
  const bin = join(home, "bin");
  mkdirSync(join(src, "fresh"), { recursive: true });
  writeFileSync(join(src, "fresh/SKILL.md"), "# fresh\n");
  mkdirSync(roFolder, { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), "", { mode: 0o755 });
  writeFileSync(join(bin, "codex"), "", { mode: 0o755 });
  chmodSync(roFolder, 0o555);
  try {
    const p = Bun.spawnSync([process.execPath, join(import.meta.dir, "../../src/main.ts"), "link"], {
      env: { HOME: home, PATH: bin, PSTACK_HC_TREE: tree },
    });
    expect(p.exitCode, p.stderr.toString()).toBe(0);
    const out = p.stdout.toString();
    expect(out).toContain(`skipped ${roFolder}: read-only or not writable`);
    expect(readlinkSync(join(home, ".codex/skills/fresh"))).toBe(join(src, "fresh"));
  } finally {
    chmodSync(roFolder, 0o755);
    rmSync(home, { recursive: true, force: true });
  }
});
