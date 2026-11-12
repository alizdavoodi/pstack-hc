import { beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { childDir, done, runDir, spawnCommand } from "../../src/child.ts";
import type { ChildName } from "../../src/child.ts";
import { hc } from "../../src/hc.ts";
import { wait } from "../../src/wait.ts";
import { CONFIG, spawnFlags, useCore, writeBrief } from "./harness.ts";

const core = useCore();
beforeAll(() => {
  core().config(CONFIG);
  process.chdir(core().root);
});

test("done refuses without a report, then succeeds, and wait reports the verdict and report path", async () => {
  const name = `fin-1-${core().parent}`;
  const dir = childDir(runDir(process.env, await hc.self()), name as ChildName);
  core().fakeIn(dir, { m: "run", sh: [
    'cd "$PSTACK_HC_DIR"',
    '"$PSTACK_HC_BIN" done --status PASS > first.out 2>&1; echo "exit=$?" >> first.out',
    "printf 'all good\\n' > report.md",
    '"$PSTACK_HC_BIN" done --status PASS > second.out 2>&1',
  ].join("; ") });
  const spawned = await spawnCommand(spawnFlags("general", [writeBrief(core().root)], { name: "fin" }), process.env);
  expect(spawned.code, spawned.text).toBe(0);

  const out = await wait({ children: [name], any: false, timeoutS: 40 }, process.env);
  const first = readFileSync(join(dir, "first.out"), "utf8");
  expect(first).toContain(`refused: write your full answer to ${dir}/report.md first`);
  expect(first).toContain("exit=1");
  expect(readFileSync(join(dir, "second.out"), "utf8")).toBe("done: round 1, PASS. End your turn now.\n");
  expect(out.text).toMatch(new RegExp(`^${name}\\s+done PASS\\s+0m\\s+report=${dir}/report.md\\s+retained$`));
}, 60_000);

test("done refuses the last round's report until this round's answer is written", async () => {
  const dir = mkdtempSync(join(core().root, "stale-"));
  const report = join(dir, "report.md");
  writeFileSync(report, "round 1 answer\n");
  for (const f of ["done-1.json", "collected-1.json"]) writeFileSync(join(dir, f), "{}\n");
  const old = Date.now() / 1000 - 60;
  utimesSync(report, old, old);
  const env = { PSTACK_HC_DIR: dir };
  const stale = await done({ status: "PASS" }, env);
  expect(stale).toEqual({ code: 1, text: `pstack-hc done: refused: ${report} still holds the last round's answer. Write this round's full answer to it, then run pstack-hc done again` });
  writeFileSync(report, "round 2 answer\n");
  expect(await done({ status: "PASS" }, env)).toEqual({ code: 0, text: "done: round 2, PASS. End your turn now." });
});
