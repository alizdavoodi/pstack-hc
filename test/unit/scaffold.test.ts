import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COMMANDS } from "../../src/main.ts";

const root = join(import.meta.dir, "..", "..");

function run(...args: string[]) {
  const p = Bun.spawnSync(["bun", join(root, "src/main.ts"), ...args], { env: { ...process.env, PSTACK_HC_TREE: "" } });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}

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

test("--skill fills every placeholder, so the message it quotes is the one that arrives", async () => {
  const r = run("--skill");
  expect(r.code).toBe(0);
  expect(r.out, "a printed manual with {{…}} tells an agent to watch for text it will never see").not.toContain("{{");
  const { PING } = await import(join(root, "port", "terms.mjs"));
  expect(r.out).toContain(`arrives as your next input: \`\` ${PING} \`\``);
  expect(r.out, "the manual quotes the one approval policy, as a skill's block does")
    .toContain(readFileSync(join(root, "port", "approvals.md"), "utf8").trim());
});

test("spawn without a generated tree exits 70 with one line", () => {
  const r = run("spawn", "general", "x.md");
  expect(r.code).toBe(70);
  expect(r.err.trim().split("\n")).toHaveLength(1);
  expect(r.err, "the missing tree is the cause, not some other internal failure").toContain("no generated pstack tree");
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
