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
  expect(leaks, "move CLI flags, home paths, and CODEX_* names into src/cli/<cli>.ts").toEqual([]);
});

test("only child.ts names files in a state dir, so the state-dir layout stays in one module", () => {
  const stateFiles = /["`](?:launch\.json|started\.json|replaced\.json|launch-failed|tree-at-start|snapshot\.index|\.parent|done-|collected-|nudged-|surfaced-|told-)["`]|join\([^)]*["`](?:report\.md|brief\.md|delivered|respawned-as|unstarted-)/g;
  const leaks = files.filter((f) => f !== "child.ts").flatMap((f) =>
    [...code(f).matchAll(stateFiles)].map((m) => `${f}: ${m[0]}`));
  expect(leaks, "only src/child.ts may name files in a state dir; export a helper from src/child.ts instead").toEqual([]);
});

test("tests that talk to hc live in test/hermetic/ and isolate through useCore() or startCore()", () => {
  const TEST = join(import.meta.dir, "..");
  const testCode = (rel: string) => readFileSync(join(TEST, rel), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  const problems: string[] = [];
  for (const f of readdirSync(join(TEST, "unit")).filter((x) => x.endsWith(".test.ts")).sort()) {
    const src = testCode(join("unit", f));
    if (/import\s*\{[^}]*\bhc\b[^}]*\}\s*from\s*["'][^"']*hc\.ts["']/.test(src) || /Bun\.spawn(?:Sync)?\(\s*\[\s*["']hc["']/.test(src)) {
      problems.push(`test/unit/${f}: calls hc directly; move to test/hermetic/ and use useCore() from test/hermetic/harness.ts`);
    }
  }
  for (const f of readdirSync(join(TEST, "hermetic")).filter((x) => x.endsWith(".test.ts")).sort()) {
    const src = testCode(join("hermetic", f));
    if (!/\b(?:useCore|startCore)\s*\(/.test(src)) {
      problems.push(`test/hermetic/${f}: does not call useCore() or startCore() from test/hermetic/harness.ts`);
    }
    if (/["']hc["']\s*,\s*["']server["']/.test(src)) {
      problems.push(`test/hermetic/${f}: calls hc server directly; let test/hermetic/harness.ts manage the private core`);
    }
  }
  expect(problems, "tests that talk to hc must live in test/hermetic/ and call useCore() from test/hermetic/harness.ts so they never touch the operator's hc core").toEqual([]);
});

test("only main.ts prints or sets an exit code, so a module cannot report around it", () => {
  const out = files.filter((f) => f !== "main.ts").flatMap((f) =>
    [...code(f).matchAll(/process\.(?:stdout|stderr)\.write|Bun\.write\(\s*Bun\.std(?:out|err)\b|console\.\w+\(|process\.exit(?:Code|\()/g)].map((m) => `${f}: ${m[0]}`));
  expect(out, "return an Outcome or throw; main.ts is the only printer").toEqual([]);
});
