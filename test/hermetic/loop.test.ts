import { beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { hc, parseTerminal } from "../../src/hc.ts";
import { CONFIG, hcCli, useCore } from "./harness.ts";

const { ROWS } = (await import(join(import.meta.dir, "..", "..", "port", "terms.mjs"))) as { ROWS: Record<string, string> };
const core = useCore();
beforeAll(() => core().config(CONFIG));

const until = async (ok: () => Promise<boolean> | boolean, what: string, s = 30) => {
  for (let i = 0; i < s * 4; i++) { if (await ok()) return; await Bun.sleep(250); }
  throw new Error(`timed out waiting for ${what}`);
};

test("the /loop line the generated tree gives an agent wakes it, leaves no record once removed, and runs again under the same name", async () => {
  const r = hcCli(["run", "--bg", "--no-parent", "--name", "loop-main", "--", "env", `PSTACK_HC_DIR=${core().root}/loop-main`, "claude"]);
  expect(r.code, r.out).toBe(0);
  const main = parseTerminal((JSON.parse(r.out) as { address: string }).address);
  await until(async () => (await hc.get(main))?.status?.state === "idle", "the main agent to report idle");

  const row = ROWS["`/loop`"]!;
  const line = /`(hc run [^`]+)`/.exec(row)?.[1];
  const rm = /`(hc rm [^`]+)`/.exec(row)?.[1];
  expect(line, "the /loop row names an hc run line").toBeDefined();
  expect(rm, "the /loop row tells the agent to remove the beat").toBeDefined();
  const argv = (s: string) => s.replace("<n>", "1").replace("<seconds>", "1").split(" ").slice(1);
  const notes = () => core().log(main).split("beat-1 exited").length - 1;
  for (const round of [1, 2]) {
    const saved = process.env.HC_TERMINAL_ID;
    process.env.HC_TERMINAL_ID = main;
    try {
      expect(hcCli(argv(line!)).code, `run ${round}: the agent runs the line from its own terminal`).toBe(0);
    } finally {
      process.env.HC_TERMINAL_ID = saved;
    }
    await until(() => notes() === round, `run ${round}: hc's exit note for beat-1 in the agent's input`);
    expect(hcCli(argv(rm!)).code, `run ${round}: hc rm`).toBe(0);
    const all = hcCli(["ls", "--all"]);
    expect((JSON.parse(all.out) as { terminals: { name: string }[] }).terminals.map((t) => t.name), `run ${round}: no beat record is left`).not.toContain("beat-1");
  }
}, 60_000);
