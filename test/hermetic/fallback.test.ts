import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { spawnCommand } from "../../src/child.ts";
import { PROFILES, type CliProfile } from "../../src/cli/index.ts";
import { wait } from "../../src/wait.ts";
import { FINISH, spawnFlags, useCore, writeBrief } from "./harness.ts";

const core = useCore();
const config = (fallback: string) => core().config(`on_done = "retain"
[roles]
general = "pi:google/gemini-3-pro high"
fallback = [${fallback}]
`);
const CODEX = `"codex:gpt-6.1-sol high"`;
const REFUSED = "codex:gpt-6.1-sol high: stub refusal";

// No CLI refuses an isolated child any more, so the skip path is proven with a stub refusal. It keys on `signs`, so the
// fallback rows also prove spawn read commit.gpgsign from the repository.
const saved = PROFILES.codex.refuse;
afterAll(() => { (PROFILES.codex as { refuse: CliProfile["refuse"] }).refuse = saved; });

let repo = "";
beforeAll(() => {
  (PROFILES.codex as { refuse: CliProfile["refuse"] }).refuse = (o) => (o.git?.signs ? "stub refusal" : null);
  repo = join(core().root, "signing-repo");
  mkdirSync(repo);
  for (const a of [["init", "-q", "-b", "main"], ["config", "commit.gpgsign", "true"],
    ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "base"]])
    expect(Bun.spawnSync(["git", ...a], { cwd: repo }).exitCode).toBe(0);
  process.chdir(repo);
});

async function spawnIsolated(name: string): Promise<string> {
  const out = await spawnCommand(spawnFlags("general", [writeBrief(core().root)], { environment: "cloud", name }), process.env);
  expect(out.code, out.text).toBe(0);
  return `${name}-1-${core().parent}`;
}

test("an account fallback skips a seat plan would refuse and respawns on the seat after it", async () => {
  config(`${CODEX}, "claude:opus xhigh"`);
  core().fake("pi", { m: "error", msg: "Your credit balance is too low" });
  core().fake("claude", FINISH);
  const name = await spawnIsolated("skip");
  const next = `skip-1r1-${core().parent}`;
  const out = await wait({ children: [name], any: false, timeoutS: 60 }, process.env);
  expect(out.code, out.text).toBe(0);
  expect(out.text).toContain(`respawned as ${next} on claude:opus xhigh`);
  expect(out.text, "the skipped seat and its reason are in the row").toContain(`skipped ${REFUSED}`);
  expect(out.text).toMatch(new RegExp(`^${next}\\s+done DONE`, "m"));
}, 90_000);

test("with only refused seats left, the child is collected as failed with a next line, and a second wait is clean", async () => {
  config(CODEX);
  core().fake("pi", { m: "error", msg: "Your credit balance is too low" });
  const name = await spawnIsolated("only");
  const out = await wait({ children: [name], any: false, timeoutS: 40 }, process.env);
  expect(out.code, out.text).toBe(0);
  expect(out.text).toMatch(new RegExp(`^${name}\\s+failed account "Your credit balance is too low"`, "m"));
  expect(out.text).toContain(`skipped ${REFUSED}`);
  expect(out.text).toContain("  next: decide yourself");
  expect(out.text).not.toContain("respawned as");
  const again = await wait({ children: [], any: false, timeoutS: 5 }, process.env);
  expect(again).toEqual({ code: 0, text: "nothing pending" });
}, 90_000);
