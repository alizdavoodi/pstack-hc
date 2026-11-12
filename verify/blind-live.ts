import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { childDir, parseChildName, runDir, spawnCommand } from "../src/child.ts";
import { hc } from "../src/hc.ts";
import { wait } from "../src/wait.ts";
import { spawnFlags, startCore } from "../test/hermetic/harness.ts";

const home = process.env.HOME!;
const realPi = Bun.which("pi")!;
const artifacts = process.argv[2] ?? "/tmp/pstack-blind-live";
const cwd = process.cwd();
const core = startCore();
try {
  const pi = join(core.root, "bin/pi");
  rmSync(pi);
  const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
  writeFileSync(pi, `#!/bin/sh\nexport HOME=${quote(home)}\nexec ${quote(realPi)} "$@"\n`, { mode: 0o755 });
  core.config(`[blind]\npi_extensions = [${JSON.stringify(join(home, ".pi/agent/extensions/ollama-cloud.ts"))}]\n[roles]\n"test writer" = "pi:ollama-cloud/deepseek-v4.1-flash:1017 low"\n`);
  const repo = join(core.root, "repo");
  mkdirSync(join(repo, "src"), { recursive: true });
  mkdirSync(join(repo, "test/unit"), { recursive: true });
  writeFileSync(join(repo, "spec.md"), "# Addition\n`add(a, b)` returns the sum of its two numeric arguments. In particular add(2, 3) is 5 and add(-2, 2) is 0.\n");
  writeFileSync(join(repo, "src/add.ts"), "export declare function add(a: number, b: number): number;\n");
  writeFileSync(join(repo, "test/unit/example.test.ts"), 'import { expect, test } from "bun:test";\ntest("convention", () => expect(1).toBe(1));\n');
  writeFileSync(join(repo, "impl.ts"), "throw new Error('IMPLEMENTATION_MUST_STAY_OUTSIDE_CAPSULE');\n");
  process.chdir(repo);
  const git = (...args: string[]) => {
    const p = Bun.spawnSync(["git", "-c", "commit.gpgsign=false", ...args]);
    if (p.exitCode) throw new Error(p.stderr.toString());
  };
  git("init", "-q"); git("config", "user.name", "Blind probe"); git("config", "user.email", "probe@example.com");
  git("add", "."); git("commit", "-qm", "public fixture");
  const task = join(repo, "task.json");
  writeFileSync(task, JSON.stringify({ version: 1, base: "HEAD", spec: "spec.md", dest: "test/unit",
    context: { declarations: ["src/add.ts"], examples: ["test/unit/example.test.ts"], support: [], docs: [] } }));
  const spawned = await spawnCommand(spawnFlags("test writer", [task]), process.env);
  console.log(spawned.text);
  if (spawned.code) throw new Error("spawn refused");
  const name = parseChildName(`test-writer-1-${core.parent}`);
  const dir = childDir(runDir(process.env, await hc.self()), name);
  // This script runs as an hc child, so the parent's agent remains available during a real model turn.
  let collected = "";
  for (let attempt = 0; attempt < 4; attempt++) {
    const out = await wait({ children: [name], any: false, timeoutS: 90 }, process.env);
    console.log(out.text);
    collected += out.text + "\n";
    if (out.text.includes("sealed=")) break;
    if (out.text.includes("failed ")) throw new Error("writer failed");
  }
  if (!collected.includes("sealed=")) throw new Error("writer did not seal within the live probe cap");
  mkdirSync(artifacts, { recursive: true });
  cpSync(dir, join(artifacts, "child"), { recursive: true });
  writeFileSync(join(artifacts, "collected.txt"), collected);
  const sealed = JSON.parse(readFileSync(join(dir, "sealed.json"), "utf8"));
  console.log(JSON.stringify(sealed, null, 2));
  if (!sealed.files.length) throw new Error("writer sealed no tests");
  if (!(await hc.get(name))?.live) throw new Error("writer terminal was not retained");
  console.log("PASS: live blind writer sealed, terminal retained");
} finally {
  process.chdir(cwd);
  core.stop();
}
