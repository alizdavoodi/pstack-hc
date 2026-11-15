import { beforeAll, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { hc, parseTerminal } from "../../src/hc.ts";
import type { Terminal } from "../../src/hc.ts";
import { CONFIG, hcCli, useCore, writeBrief } from "./harness.ts";

const core = useCore();
beforeAll(() => {
  core().config(CONFIG);
  process.chdir(core().root);
});

const until = async (ok: () => Promise<boolean> | boolean, what: string, s = 40) => {
  for (let i = 0; i < s * 4; i++) { if (await ok()) return; await Bun.sleep(250); }
  throw new Error(`timed out waiting for ${what}`);
};

const out = (t: Terminal, what: string) => join(core().root, `${what}-${t}.txt`);
const read = (f: string) => (existsSync(f) ? readFileSync(f, "utf8") : "");
const screen = (t: Terminal) => (JSON.parse(hcCli(["read", t, "--lines", "40"]).out) as { text: string }).text;
const live = async (name: string) => (await hc.get(parseTerminal(name)))?.live === true;

/** An interactive shell in its own terminal, the way a person opens an agent in a pane. */
async function shell(): Promise<Terminal> {
  const r = Bun.spawnSync(["hc", "run", "--bg", "--json", "--no-parent", "--", "/bin/zsh", "-f", "-i"], { env: process.env, stdin: "ignore" });
  const t = parseTerminal((JSON.parse(r.stdout.toString()) as { address: string }).address);
  await until(async () => (await hc.get(t))?.live === true, "the shell to start");
  return t;
}

/** Opens a fake pi in the shell as a foreground job, then has it run `sh` as one turn. */
async function agentRuns(t: Terminal, sh: string): Promise<void> {
  core().fake("pi", { m: "run", sh });
  hcCli(["send", t, "pi"]);
  await until(async () => (await hc.get(t))?.status?.app === "pi", "pi to start in the shell");
  hcCli(["send", t, "go"]);
}

async function spawnFromAgent(t: Terminal): Promise<string> {
  const brief = writeBrief(core().root);
  await agentRuns(t, `"$PSTACK_HC_BIN" spawn general ${brief} > ${out(t, "spawn")} 2>&1`);
  await until(() => read(out(t, "spawn")).includes("next:"), "spawn to return inside the agent");
  const child = `general-1-${t}`;
  await until(() => live(child), "the child to run");
  await until(() => live(`pstack-watch-${t}`), "the watcher to run");
  return child;
}

const watcher = async (t: Terminal) => (await hc.get(parseTerminal(`pstack-watch-${t}`)))!;
const watchers = (t: Terminal) =>
  (JSON.parse(hcCli(["ls"]).out) as { terminals: { name?: string; parent?: string }[] }).terminals.filter((x) => x.parent === t && x.name?.startsWith("pstack-watch-"));

test("closing the agent in a shell ends its children, leaves another agent's alone, types nothing, and the next agent there inherits none", async () => {
  const [a, b] = [await shell(), await shell()];
  const [childA, childB] = [await spawnFromAgent(a), await spawnFromAgent(b)];
  const before = await watcher(a);

  hcCli(["keys", a, "ctrl+c"]);
  await until(async () => (await hc.get(a))?.status === null, "the agent in the first shell to close");
  const closed = Date.now();
  await until(async () => !(await live(childA)), "the closed agent's child to end", 15);
  console.log(`session: close to cleanup ${Date.now() - closed} ms`);

  expect((await hc.get(a))?.live, "the shell itself keeps running").toBe(true);
  expect(await live(childB), "the other agent's child keeps running").toBe(true);
  expect(await live(`pstack-watch-${b}`), "the other agent's watcher keeps running").toBe(true);
  await Bun.sleep(6000); // past hc's quiet pause, so any exit note or ping would have been typed
  expect(screen(a).split("^C").at(-1)!.trim(), "nothing was typed into the shell once the agent closed").toMatch(/^\S*%$/);

  const brief = writeBrief(core().root);
  await agentRuns(a, `"$PSTACK_HC_BIN" collect > ${out(a, "collect")} 2>&1; "$PSTACK_HC_BIN" spawn general ${brief} > ${out(a, "respawn")} 2>&1`);
  await until(() => read(out(a, "respawn")).includes("next:"), "the reopened agent to spawn");
  expect(read(out(a, "collect")), "the reopened agent inherits no children").toBe("nothing new\nnothing pending\n");
  const after = await watcher(a);
  expect(after.address, "the reopened agent takes over the idle watcher").toBe(before.address);
  expect(after.labels["pstack.session"], "relabeled for the new agent").not.toBe(before.labels["pstack.session"]);
  expect(watchers(a).length, "one watcher per terminal").toBe(1);
  await until(() => live(childA), "the new agent's child to run");

  for (const t of [a, b]) await hc.end(t);
}, 120_000);
