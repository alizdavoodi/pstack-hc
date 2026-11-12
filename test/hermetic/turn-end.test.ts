import { beforeAll, expect, test } from "bun:test";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { childDir, parseChildName, runDir, spawnCommand } from "../../src/child.ts";
import { hc } from "../../src/hc.ts";
import { wait } from "../../src/wait.ts";
import { CONFIG, FINISH, spawnFlags, useCore, writeBrief } from "./harness.ts";

const core = useCore();
beforeAll(() => {
  core().config(CONFIG);
  process.chdir(core().root);
});

// The window is one `hc get` wide inside a pass: the child's turn ends after the pass first reads its files and before it gets
// its terminal. The get is wrapped so the child finishes right then, which puts the turn end in the window on every run.
test("a child whose turn ends while a pass looks at it is collected on round 1, never nudged", async () => {
  const go = join(core().root, "go");
  core().fake("pi", { m: "run", sh: `while [ ! -e '${go}' ]; do sleep 0.05; done; ${FINISH.sh}` });
  const spawned = await spawnCommand(spawnFlags("how explorer", [writeBrief(core().root)], { name: "race" }), process.env);
  expect(spawned.code, spawned.text).toBe(0);
  const name = parseChildName(`race-1-${core().parent}`);
  const dir = childDir(runDir(process.env, await hc.self()), name);
  const t = (await hc.get(name))!.address;
  const get = hc.get;
  hc.get = async (x) => {
    if (x !== t || existsSync(go)) return get(x);
    writeFileSync(go, "");
    for (;;) {
      const r = await get(x);
      if (existsSync(join(dir, "done-1.json")) && r?.status?.state === "idle") return r;
      await Bun.sleep(50);
    }
  };
  try {
    const out = await wait({ children: [], any: false, timeoutS: 40 }, process.env);
    expect(existsSync(go), "the pass got the child's terminal").toBe(true);
    expect(out.text).toMatch(new RegExp(`^${name}\\s+done DONE`, "m"));
    expect(readdirSync(dir).filter((f) => f.startsWith("nudged-")), "a child that ran pstack-hc done is never nudged").toEqual([]);
  } finally {
    hc.get = get;
  }
}, 60_000);
