import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..", "..", "src");
const files = readdirSync(SRC, { recursive: true }).map(String).filter((f) => f.endsWith(".ts")).sort();
const read = (f: string) => readFileSync(join(SRC, f), "utf8");
const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
const inCli = (f: string) => f.startsWith("cli/");

test("only hc.ts runs hc and ps, only child.ts runs git, and only the profiles run a CLI's listing command", () => {
  const spawns = files.flatMap((f) => [...read(f).matchAll(/(?:Bun\.spawn(?:Sync)?|child_process|execSync|execFile)\s*\(?\s*(\[[^\]]*)?/g)].map((m) => `${f}: ${m[1] ?? m[0]}`));
  // pi.ts holds output(), which pi and omp use for `pi --list-models` and `omp models --json`: a CLI's own listing command is a
  // CLI fact like its flags, starts no session, and runs only from setup and doctor.
  // hc.ts runs `ps` once per hc.self() to check that hc's foreground job is the caller's own agent session.
  expect(spawns).toEqual(['child.ts: ["git", ...args', 'cli/pi.ts: [...argv', 'hc.ts: ["ps", "-A", "-o", "pid=,ppid="', 'hc.ts: ["hc", ...args']);
});

test("a CLI's flags, paths and environment exist only in src/cli/", () => {
  const literals = (text: string) => new Set([...text.matchAll(/["`](--?[A-Za-z][\w-]*)/g)].map((m) => m[1]!));
  const cliFlags = new Set(files.filter(inCli).flatMap((f) => [...literals(code(f))]));
  // Same spelling, different owner: `sh -c` in a template launch line, pstack-hc's own --effort, and hc's --json.
  const notTheCli = new Set(["-c", "--effort", "--json"]);
  const leaks = files.filter((f) => !inCli(f)).flatMap((f) => {
    const text = code(f);
    const flags = [...literals(text)].filter((x) => cliFlags.has(x) && !notTheCli.has(x));
    const paths = [...text.matchAll(/[/"'~]\.(claude|codex|pi|omp|agents|gemini|config\/opencode|local\/share\/opencode)\b|CODEX_\w+/g)].map((m) => m[0]);
    return [...flags, ...paths].map((x) => `${f}: ${x}`);
  });
  expect(leaks).toEqual([]);
});

test("only main.ts prints or sets an exit code, so a module cannot report around it", () => {
  const out = files.filter((f) => f !== "main.ts").flatMap((f) =>
    [...code(f).matchAll(/process\.(?:stdout|stderr)\.write|Bun\.write\(\s*Bun\.std(?:out|err)\b|console\.\w+\(|process\.exit(?:Code|\()/g)].map((m) => `${f}: ${m[0]}`));
  expect(out, "return an Outcome or throw; main.ts is the only printer").toEqual([]);
});
