import { beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { childDir, parseChildName, runDir, spawnCommand } from "../../src/child.ts";
import { hc } from "../../src/hc.ts";
import { context, pass } from "../../src/wait.ts";
import { CONFIG, FINISH, hcCli, spawnFlags, useCore, writeBrief } from "./harness.ts";

const core = useCore();
beforeAll(() => {
  core().config(CONFIG);
  process.chdir(core().root);
});

const dirOf = async (n: string) => childDir(runDir(process.env, await hc.self()), parseChildName(n));
const until = async (ok: () => Promise<boolean> | boolean, what: string) => {
  for (let i = 0; i < 120; i++) { if (await ok()) return; await Bun.sleep(250); }
  throw new Error(`timed out waiting for ${what}`);
};

test("the tool hand alone leaves a done child uncollected and reports it as fresh news", async () => {
  const name = `tool-1-${core().parent}`;
  const dir = await dirOf(name);
  core().fakeIn(dir, FINISH);
  const out = await spawnCommand(spawnFlags("general", [writeBrief(core().root)], { name: "tool", lifecycle: "remove" }), process.env);
  expect(out.code, out.text).toBe(0);
  await until(() => existsSync(join(dir, "done-1.json")), "done-1.json");

  const p = await pass(await context(process.env), new Set([parseChildName(name)]), new Set(), { parent: false, tool: true });
  expect(p.fresh, "the done round is news for the parent").toEqual([{ dir, key: "r1" }]);
  expect(p.rows, "no row without the parent hand").toEqual([]);
  expect(existsSync(join(dir, "collected-1.json")), "not collected").toBe(false);
  expect((await hc.get(parseChildName(name)))?.live, "a remove child is not ended").toBe(true);
}, 60_000);

test("the parent hand alone sends no brief to an undelivered child and lists it as delivery due", async () => {
  const name = `par-1-${core().parent}`;
  core().fakeIn(await dirOf(name), { m: "dialog" });
  const out = await spawnCommand(spawnFlags("general", [writeBrief(core().root)], { name: "par" }), process.env);
  expect(out.code, out.text).toBe(0);
  const t = (await hc.get(parseChildName(name)))!.address;
  expect(hcCli(["keys", t, "enter"]).code, "the test answers the dialog as a person would").toBe(0);
  await until(async () => (await hc.get(t))?.status?.state === "idle", "the child to turn idle");

  const p = await pass(await context(process.env), new Set([parseChildName(name)]), new Set(), { parent: true, tool: false });
  expect(p.pending).toEqual([`${name} delivery due`]);
  expect(p.sends, "nothing queued to send").toEqual([]);
  await Bun.sleep(500);
  expect(core().log(t), "the brief never went in").not.toContain("message: Read ");
}, 60_000);
