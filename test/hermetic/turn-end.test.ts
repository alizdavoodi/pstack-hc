import { beforeAll, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { childDir, parseChildName, runDir, spawnCommand } from "../../src/child.ts";
import { hc } from "../../src/hc.ts";
import { wait } from "../../src/wait.ts";
import { CONFIG, FINISH, spawnFlags, useCore, writeBrief } from "./harness.ts";

const core = useCore();
beforeAll(() => {
  core().config(CONFIG);
  process.chdir(core().root);
});

// The window is one `hc get` wide inside a pass, so no test can force it. Many turn ends while passes run make it likely:
// on the code that read the child's files before its terminal, this failed in about half the runs.
test("a child whose turn ends while a pass looks at it is collected on round 1, never nudged", async () => {
  // Turn ends spread over 2 s after spawn returns, so most land while the wait's passes run.
  core().fake("pi", { m: "run", sh: `sleep $(awk "BEGIN{srand($$); print rand() * 2}") && ${FINISH.sh}` });
  const run = runDir(process.env, await hc.self());
  for (const name of ["racea", "raceb", "racec", "raced"]) {
    const briefs = Array.from({ length: 16 }, () => writeBrief(core().root));
    const spawned = await spawnCommand(spawnFlags("how explorer", briefs, { name }), process.env);
    expect(spawned.code, spawned.text).toBe(0);
    const out = await wait({ children: [], any: false, timeoutS: 40 }, process.env);
    expect(out.text, "every child is collected").not.toContain("pending:");
    const kids = readdirSync(run).filter((d) => d.startsWith(`${name}-`));
    expect(kids).toHaveLength(16);
    const nudged = kids.filter((k) => readdirSync(childDir(run, parseChildName(k))).some((f) => f.startsWith("nudged-")));
    expect(nudged, `a child that ran pstack-hc done is never nudged:\n${out.text}`).toEqual([]);
  }
}, 180_000);
