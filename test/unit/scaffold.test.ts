import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as child from "../../src/child.ts";
import * as cliIndex from "../../src/cli/index.ts";
import * as config from "../../src/config.ts";
import * as doctor from "../../src/doctor.ts";
import * as hc from "../../src/hc.ts";
import { COMMANDS } from "../../src/main.ts";
import * as observe from "../../src/observe.ts";
import * as roles from "../../src/roles.ts";
import * as wait from "../../src/wait.ts";
import * as where from "../../src/where.ts";

const root = join(import.meta.dir, "..", "..");

function designCommandsTable(): string[] {
  const md = readFileSync(join(root, "DESIGN.md"), "utf8");
  const section = md.split("### Commands")[1]!.split("### ")[0]!;
  return section.split("\n").filter((l) => l.startsWith("| `"));
}

function run(...args: string[]) {
  const p = Bun.spawnSync(["bun", join(root, "src/main.ts"), ...args], { env: { ...process.env, PSTACK_HC_TREE: "" } });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}

test("every module loads", () => {
  for (const m of [child, cliIndex, config, doctor, hc, observe, roles, wait, where]) expect(Object.keys(m).length).toBeGreaterThan(0);
  expect(Object.keys(cliIndex.PROFILES).sort()).toEqual(["claude", "codex", "omp", "pi"]);
});

test("every command and flag in DESIGN.md's Commands table exists in COMMANDS", () => {
  const rows = designCommandsTable();
  expect(rows.length).toBe(7);
  for (const row of rows) {
    const cell = row.replaceAll("\\|", "/").split("|")[1]!; // the spawn cell escapes its own pipes
    const names = [...cell.matchAll(/`([a-z]+)/g)].map((m) => m[1]!);
    const flags = [...cell.matchAll(/--[a-z-]+/g)].map((m) => m[0]);
    for (const name of names) {
      const cmd = COMMANDS[name];
      expect(cmd, `command ${name}`).toBeDefined();
      for (const f of flags) expect(Object.keys(cmd!.flags), `${name} ${f}`).toContain(f);
    }
  }
  expect(Object.keys(COMMANDS).sort()).toEqual(["collect", "doctor", "done", "setup", "spawn", "wait", "watch", "where"]);
});

test("--help lists every command", () => {
  const r = run("--help");
  expect(r.code).toBe(0);
  for (const name of Object.keys(COMMANDS)) expect(r.out).toContain(`  ${name} `);
});

test("--skill prints the manual with the spawn block markers", () => {
  const r = run("--skill");
  expect(r.code).toBe(0);
  expect(r.out).toContain("<!-- spawn-block:start -->");
  expect(r.out).toContain("<!-- spawn-block:end -->");
});

test("spawn without a generated tree exits 70 with one line", () => {
  const r = run("spawn", "general", "x.md");
  expect(r.code).toBe(70);
  expect(r.err.trim().split("\n")).toHaveLength(1);
});

test("unknown commands, flags and bad values exit 2 with one line", () => {
  for (const args of [["nope"], ["spawn", "general", "--bogus"], ["spawn", "general", "--effort", "huge"], ["done", "--status", "OK"], ["spawn"], ["where", "invoke"], ["spawn", "general", "--retain", "--remove"]]) {
    const r = run(...args);
    expect(r.code, args.join(" ")).toBe(2);
    expect(r.err.trim().split("\n"), args.join(" ")).toHaveLength(1);
  }
});

test("--effort accepts a signed step that looks like a flag", () => {
  expect(run("spawn", "general", "--effort", "-1", "x.md").code).toBe(70);
});
