import { beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { draftConfig } from "../../src/doctor.ts";
import { PORT_ROLES } from "../../src/roles.ts";

// Runs the worktree audit exactly as the build patches it, against a scratch repo whose HOME holds fixture transcript folders.
const ROOT = join(import.meta.dir, "../..");
// The flake check passes the pinned upstream; a local run asks nix for the same store path.
const UPSTREAM = process.env.PSTACK_HC_UPSTREAM
  ?? JSON.parse(Bun.spawnSync(["nix", "flake", "archive", "--json"], { cwd: ROOT }).stdout.toString()).inputs.upstream.path;

const dir = realpathSync(mkdtempSync(join(tmpdir(), "pstack-hc-audit-")));
const home = join(dir, "home");
const repo = join(dir, "repo");
const bin = join(dir, "bin");
const script = join(dir, "tree/skills/poteto-mode/scripts/worktree-audit.sh");
const hcBin = join(dir, "pstack-hc");
const wt = (n: string) => join(dir, "wt", n);

// Only these tools are on PATH, so no gh, origin or installed pstack-hc can answer for the fixture.
const TOOLS = ["bash", "git", "rg", "sed", "awk", "du", "date", "stat", "sort", "head", "xargs", "mktemp", "rm", "grep", "find", "tr", "dirname"];
const env = {
  HOME: home, PATH: bin, GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
};

function sh(cmd: string[], cwd = dir) {
  const p = Bun.spawnSync(cmd, { cwd, env });
  expect(p.exitCode, `${cmd.join(" ")}: ${p.stderr}`).toBe(0);
  return p.stdout.toString();
}

function put(path: string, body: string, ageDays = 0) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, body);
  const t = Date.now() / 1000 - ageDays * 86400;
  utimesSync(path, t, t);
}

beforeAll(() => {
  const gen = Bun.spawnSync(["node", join(ROOT, "generate.mjs"), UPSTREAM, join(dir, "tree"), join(ROOT, "port")]);
  expect(gen.exitCode, gen.stdout.toString()).toBe(0);
  mkdirSync(bin);
  for (const t of TOOLS) symlinkSync(Bun.which(t)!, join(bin, t));
  writeFileSync(hcBin, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(ROOT, "src/main.ts"))} "$@"\n`);
  chmodSync(hcBin, 0o755);

  mkdirSync(repo, { recursive: true });
  sh(["git", "init", "-q", "-b", "main"], repo);
  sh(["git", "commit", "-q", "--allow-empty", "-m", "base"], repo);
  for (const n of ["own-chat", "codex-chat", "old-chat", "quiet"]) sh(["git", "worktree", "add", "-q", "-b", n, wt(n)], repo);
  // A freshly spawned child: merged, only untracked files, its chat filed under its own path.
  put(join(wt("own-chat"), "new.ts"), "x");
  put(join(home, ".claude/projects", wt("own-chat").replace(/[^A-Za-z0-9]/g, "-"), "s.jsonl"), "{}\n");
  put(join(home, ".codex/sessions/2026/01/01/r.jsonl"), `{"type":"session_meta","payload":{"cwd":"${wt("codex-chat")}"}}\n`);
  put(join(home, ".pi/agent/sessions", `--${wt("old-chat").slice(1).replace(/\//g, "-")}--`, "s.jsonl"), "{}\n", 30);
});

function audit(withBin: boolean): Record<string, { last: string; bucket: string }> {
  const p = Bun.spawnSync(["bash", script, "-b", "main", repo], { cwd: repo, env: withBin ? { ...env, PSTACK_HC_BIN: hcBin } : env });
  expect(p.exitCode, p.stderr.toString()).toBe(0);
  const rows = p.stdout.toString().trim().split("\n").filter((l) => !l.startsWith("#")).slice(1).map((l) => l.split("\t"));
  return Object.fromEntries(rows.map((r) => [r[8]!.split("/").pop()!, { last: r[6]!, bucket: r[7]! }]));
}

test("a worktree's own recent chat in any CLI holds it; no recent chat anywhere leaves it safe", () => {
  const r = audit(true);
  expect(r["own-chat"]!.bucket, "claude chat keyed by the worktree's own path").toBe("verify-recent-chat");
  expect(r["codex-chat"]!.bucket, "codex session naming the worktree as its cwd").toBe("verify-recent-chat");
  expect(r["old-chat"], "a 30-day-old pi chat is not recent").toEqual({ last: expect.stringMatching(/^\d{4}-/), bucket: "safe" });
  expect(r["quiet"], "merged, clean, no chat anywhere").toEqual({ last: "-", bucket: "safe" });
});

test("when the executable cannot be reached, no worktree is safe and the last chat is unknown", () => {
  const r = audit(false);
  for (const n of ["own-chat", "codex-chat", "old-chat", "quiet"]) expect(r[n], n).toEqual({ last: "?", bucket: "verify-recent-chat" });
});

test("src/doctor.ts setup TEMPLATE defines the exact upstream roles plus PORT_ROLES", () => {
  const upstream = (JSON.parse(readFileSync(join(dir, "tree/roles.json"), "utf8")) as { roles: { name: string }[] }).roles.map((r) => r.name);
  const templateRoles = Object.keys((Bun.TOML.parse(draftConfig(() => true)) as { roles: Record<string, unknown> }).roles);
  const expected = [...upstream, ...Object.keys(PORT_ROLES)].sort();
  expect(templateRoles.sort(), "src/doctor.ts TEMPLATE roles drifted from upstream roles.json + PORT_ROLES; update TEMPLATE in src/doctor.ts").toEqual(expected);
});
