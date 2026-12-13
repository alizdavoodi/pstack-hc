import { expect, test } from "bun:test";
import { closeSync, constants, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Refused, blockedRows, childName, claim, composeBrief, done, launchEnv, listChildren, plan, readChildFiles, respawnLaunch, startingRows, writeMarker, writeReplaced } from "../../src/child.ts";
import type { ChildName, Launch, PlanInput, SpawnFlags } from "../../src/child.ts";
import { PROFILES, type CliProfile } from "../../src/cli/index.ts";
import type { AbsPath, Config } from "../../src/config.ts";
import type { HcTerminal, Terminal } from "../../src/hc.ts";
import type { ResolvedSeat, RoleName } from "../../src/roles.ts";

const contract = readFileSync(join(import.meta.dir, "..", "..", "port", "contract.md"), "utf8");
// The one copy of the approval policy, which the contract quotes and composeBrief fills.
const approvals = readFileSync(join(import.meta.dir, "..", "..", "port", "approvals.md"), "utf8").trim();
const claude: ResolvedSeat = { cli: "claude", model: "opus", effort: "xhigh", family: "anthropic", via: "role", pinned: true };
const codex: ResolvedSeat = { cli: "codex", model: "gpt-6.1-sol", effort: "high", family: "openai", via: "role", pinned: true };
const grants = { tree: "/nix/tree/pstack" as AbsPath, templates: "/cfg/herdr-core/templates" as AbsPath };
const cfg: Config = { budget: "large", approvals: "auto", onDone: "retain", onDoneByRole: new Map([["how explorer" as RoleName, "remove"]]), roles: new Map() };
const self = (labels: Record<string, string> = {}): HcTerminal =>
  ({ address: "t1s3" as Terminal, name: "main", live: true, status: null, turn: 0, parent: null, labels, argv: [], firstSent: true, created: 1, session: null });
const flags = (p: Partial<SpawnFlags> = {}): SpawnFlags => ({ role: "general", briefs: ["b.md"], subagentType: null, readonly: false,
  environment: null, cloudBaseBranch: null, effort: null, seat: null, unlike: null, name: null, maySpawn: false, lifecycle: null, ...p });
const input = (p: Partial<PlanInput> = {}): PlanInput => ({ self: self(), role: "general" as RoleName, seats: [claude], briefs: ["/b/1.md" as AbsPath],
  flags: flags(), cfg, run: "/s/run" as AbsPath, taken: new Set(), cwd: "/repo" as AbsPath, repo: { repo: "/repo" as AbsPath, common: "/repo/.git" as AbsPath, signs: false }, bin: "/nix/out/bin/pstack-hc" as AbsPath,
  grants, gitReadonly: false, ...p });
const one = (p: Partial<PlanInput> = {}): Launch => plan(input(p))[0]!.launch;
const refusal = (p: Partial<PlanInput>) => { try { plan(input(p)); return null; } catch (e) { expect(e).toBeInstanceOf(Refused); return (e as Error).message; } };

test("a child of the main agent is at depth 1, may not spawn, and is granted its state dir and the tree", () => {
  const l = one();
  expect(l).toMatchObject({ name: "general-1-t1s3", depth: 1, maySpawn: false, attempt: 1, replaces: null, parent: "t1s3", lifecycle: "retain",
    dir: "/s/run/general-1-t1s3", cwd: "/repo", isolate: null });
  expect(l.argv).toEqual(["claude", "--model", "opus", "--effort", "xhigh", "--add-dir", "/s/run/general-1-t1s3", "/nix/tree/pstack", "--permission-mode", "auto", "--disallowedTools", "Agent"]);
  expect(launchEnv(l)).toEqual({ PSTACK_HC_DIR: "/s/run/general-1-t1s3", PSTACK_HC_BIN: "/nix/out/bin/pstack-hc" });
});

test("the grant comes from --may-spawn or a persona, never for readonly, and not at the last depth", () => {
  expect(one({ flags: flags({ maySpawn: true }) }).maySpawn).toBe(true);
  expect(one({ flags: flags({ subagentType: "poteto-agent" }) }).maySpawn).toBe(true);
  expect(one({ flags: flags({ subagentType: "generalPurpose" }) })).toMatchObject({ maySpawn: false, persona: null });
  expect(one({ flags: flags({ maySpawn: true, readonly: true }) }).maySpawn).toBe(false);
  const granted = self({ "pstack.depth": "2", "pstack.may-spawn": "1" });
  expect(one({ self: granted, flags: flags({ maySpawn: true }) })).toMatchObject({ depth: 3, maySpawn: false });
});

test("plan refuses before any side effect", () => {
  expect(refusal({ self: self({ "pstack.depth": "1" }) })).toContain("you may not start subagents");
  expect(refusal({ self: self({ "pstack.depth": "1", "pstack.may-spawn": "0" }) })).toContain("you may not start subagents");
  expect(refusal({ self: self({ "pstack.depth": "3", "pstack.may-spawn": "1" }) })).toContain("depth 3 of 3");
  expect(refusal({ briefs: [] })).toContain("at least one brief");
  expect(refusal({ flags: flags({ subagentType: "explore" }) })).toContain("unknown --subagent-type explore");
  expect(refusal({ flags: flags({ environment: "cloud" }), repo: null })).toContain("needs a git repository");
  expect(refusal({ self: self({ "pstack.depth": "1", "pstack.may-spawn": "1" }) }), "a granted child may spawn").toBeNull();
  expect(refusal({ flags: flags({ environment: "cloud", cloudBaseBranch: "--detach" }) })).toBe(`--cloud-base-branch --detach: a value cannot start with "-"`);
  expect(refusal({ flags: flags({ name: "-x" }) })).toBe(`--name -x: a value cannot start with "-"`);
  expect(refusal({ flags: flags({ environment: "cloud" }), gitReadonly: true })).toContain("which your sandbox keeps read-only");
  const signed = { repo: "/repo" as AbsPath, common: "/repo/.git" as AbsPath, signs: true };
  expect(one({ seats: [codex], flags: flags({ environment: "cloud" }), repo: signed }).argv, "codex reaches the signing agent with network access on")
    .toContain("sandbox_workspace_write.network_access=true");
  // No profile refuses today, so the refusal plan prints is proven with a stub.
  const refuse = PROFILES.codex.refuse;
  (PROFILES.codex as { refuse: CliProfile["refuse"] }).refuse = () => "stub refusal";
  try {
    expect(refusal({ seats: [codex], flags: flags({ environment: "cloud" }) })).toBe("codex:gpt-6.1-sol high: stub refusal. Name another --seat or leave out --environment cloud");
    expect(refusal({ seats: [codex] })).toBe("codex:gpt-6.1-sol high: stub refusal. Name another --seat");
  } finally {
    (PROFILES.codex as { refuse: CliProfile["refuse"] }).refuse = refuse;
  }
  expect(refusal({ seats: [{ ...claude, cli: "omp", model: "a/m", effort: "low" }] }), "an omp child asks before shell commands instead").toBeNull();
});

test("children are seats times briefs, each on the next free index", () => {
  const ps = plan(input({ seats: [claude, codex], briefs: ["/b/1.md", "/b/2.md"] as AbsPath[], taken: new Set(["general-2-t1s3"]) }));
  expect(ps.map((p) => [p.launch.name as string, p.launch.seat.cli, p.brief as string])).toEqual([
    ["general-1-t1s3", "claude", "/b/1.md"], ["general-3-t1s3", "claude", "/b/2.md"],
    ["general-4-t1s3", "codex", "/b/1.md"], ["general-5-t1s3", "codex", "/b/2.md"],
  ]);
});

test("names fit 32 characters and are stems of --name or the role", () => {
  expect(one({ role: "arena cross-judge pool" as RoleName }).name as string).toBe("arena-cross-judge-po-1-t1s3");
  expect(one({ flags: flags({ name: "U12" }) }).name as string).toBe("u12-1-t1s3");
  expect(childName("a very long name for a role here", 123, 3, "t9z9z9z9z9" as Terminal) as string).toBe("a-very-long-nam-123r2-t9z9z9z9z9");
  for (const k of [1, 99, 1000]) expect(childName("reflect judgment, divergent, synthesizer", k, 4, "t1s3" as Terminal).length).toBeLessThanOrEqual(32);
});

test("lifecycle follows the flag, then the role, then on_done", () => {
  expect(one({ role: "how explorer" as RoleName }).lifecycle).toBe("remove");
  expect(one({ role: "how explorer" as RoleName, flags: flags({ lifecycle: "retain" }) }).lifecycle).toBe("retain");
});

test("--environment cloud isolates in a worktree under .pstack/worktrees on branch pstack/<child>", () => {
  const l = one({ flags: flags({ environment: "cloud", cloudBaseBranch: "main" }) });
  expect(l.isolate as object).toEqual({ repo: "/repo", common: "/repo/.git", signs: false, branch: "pstack/general-1-t1s3", base: "main" });
  expect(l.cwd as string).toBe("/repo/.pstack/worktrees/general-1-t1s3");
  expect(one({ flags: flags({ environment: "cloud" }) }).isolate?.base).toBe("HEAD");
});

test("a respawn keeps the index, counts the attempt in the name and relaunches on the new seat", () => {
  const first = one();
  const r1 = respawnLaunch(first, codex, cfg, "/s/run" as AbsPath, grants);
  expect(r1).toMatchObject({ name: "general-1r1-t1s3", attempt: 2, replaces: "general-1-t1s3", dir: "/s/run/general-1r1-t1s3", seat: codex });
  expect(r1.argv[0]).toBe("codex");
  expect(r1.argv.join(" "), "the new state dir is the one granted").toContain(`writable_roots=["/s/run/general-1r1-t1s3"]`);
  expect(respawnLaunch(r1, codex, cfg, "/s/run" as AbsPath, grants).name as string).toBe("general-1r2-t1s3");
  const sicko = one({ seats: [codex], flags: flags({ subagentType: "comment-sicko" }) });
  expect(respawnLaunch(sicko, claude, cfg, "/s/run" as AbsPath, grants).argv, "a fallback from codex to claude carries the persona")
    .toContain("/nix/tree/pstack/agents/comment-sicko.md");
  const iso = respawnLaunch(one({ flags: flags({ environment: "cloud", maySpawn: true }) }), codex, cfg, "/s/run" as AbsPath, grants);
  expect(iso.argv.join(" "), "a respawned worktree child is granted its own git dir and, when it may spawn, the templates")
    .toContain(`writable_roots=["/s/run/general-1r1-t1s3","/cfg/herdr-core/templates","/repo/.git/worktrees/general-1r1-t1s3","/repo/.git/objects","/repo/.git/refs","/repo/.git/logs"]`);
});

const brief = (p: Partial<SpawnFlags>, extra: Partial<PlanInput> = {}) =>
  composeBrief(contract, one({ flags: flags(p), ...extra }), "/nix/pstack" as AbsPath, "Do the thing.\n", approvals);

test("the brief fills every placeholder and ends with the task verbatim", () => {
  const b = brief({});
  expect(b).not.toMatch(/\{\{|\[[a-z-]+\] /);
  expect(b.startsWith("# Brief for general-1-t1s3 (role: general, seat: claude:opus xhigh)\n")).toBe(true);
  expect(b).toContain("You are a subagent of t1s3, at depth 1 of 3. pstack is at /nix/pstack.");
  expect(b).toContain("write your full answer to /s/run/general-1-t1s3/report.md, then run `/nix/out/bin/pstack-hc done`");
  expect(b.endsWith("## Task\nDo the thing.\n")).toBe(true);
  expect(brief({}, { bin: "/App Support/bin/pstack-hc" as AbsPath })).toContain("run `'/App Support/bin/pstack-hc' done`");
});

test("each contract tag keeps its line only when it holds", () => {
  const plain = brief({});
  expect(plain).toContain("- Work in /repo.");
  expect(plain).toContain("- Long commands: run them in the foreground with an explicit timeout");
  expect(plain).toContain("- Subagents: you may not start any.");
  for (const absent of ["agents/", "poteto-mode", "worktree", "Change no file", "spawn`", "Approvals."]) expect(plain).not.toContain(absent);

  const p = brief({ subagentType: "poteto-agent" }, { seats: [codex] });
  expect(p, "codex cannot load the agent file, so the brief names it").toContain("- Read /nix/pstack/agents/poteto-agent.md in full before any work.");
  expect(p).toContain("- Read /nix/pstack/skills/poteto-mode/SKILL.md in full");
  expect(p).toContain("- Subagents: only with `/nix/out/bin/pstack-hc spawn`, never your built-in tool. Wherever a skill says `pstack-hc`, run /nix/out/bin/pstack-hc.");
  expect(p).toContain("pass `--environment cloud` when spawning a nested editing child alongside another active task.");
  expect(p, "the contract quotes port/approvals.md verbatim, not a second copy of the policy").toContain(`- Approvals. ${approvals}`);
  expect(p).not.toContain("you may not start any");

  const [sRow, sNext] = startingRows(["general-1-t1s3", "t9", "claude:opus xhigh"], "t9" as Terminal, PROFILES.claude.trust!.keys);
  expect(sRow).toEqual(["general-1-t1s3", "t9", "claude:opus xhigh", "starting"]);
  expect(sNext).toContain("inspect with `hc read --lines 25 t9` before yielding");
  expect(sNext, "the keys come from the profile, not from a second copy of them").toContain(`hc keys t9 ${PROFILES.claude.trust!.keys.join(" ")}`);
  const unmeasured = startingRows(["c"], "t9" as Terminal)[1];
  expect(unmeasured, "a CLI whose keys are unmeasured is sent to the policy, not given claude's").not.toContain("hc keys");
  expect(unmeasured).toContain("clear it as the standing approval policy says");

  for (const cli of ["claude", "pi", "omp"] as const) {
    const b = brief({ subagentType: "poteto-agent" }, { seats: [{ ...claude, cli }], cfg });
    expect(b, `${cli} loads the agent file at launch, so the brief does not repeat it`).not.toContain("agents/");
    expect(b).toContain("- Read /nix/pstack/skills/poteto-mode/SKILL.md in full");
  }

  expect(brief({ subagentType: "comment-sicko" }, { seats: [codex] })).toContain("agents/comment-sicko.md");
  expect(brief({ subagentType: "comment-sicko" })).not.toMatch(/agents\/|poteto-mode/);

  expect(brief({ readonly: true })).toContain("- Change no file. Your report is your only write.");

  const iso = brief({ environment: "cloud" });
  expect(iso).toContain("- Work in /repo/.pstack/worktrees/general-1-t1s3, your own git worktree on branch pstack/general-1-t1s3. Commit there. Never touch /repo.");
  expect(iso).not.toContain("- Work in /repo.\n");
});

test("a reader sees each marker absent or whole, never half-written, while done and writeMarker create it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "marker-")) as AbsPath;
  const report = join(dir, "report.md");
  let reading = true;
  const seen: string[] = [];
  const reader = (async () => {
    while (reading) {
      const f = await readChildFiles(dir).catch((e: Error) => (seen.push(e.message), null));
      if (f && f.nudgedTurn !== null && f.nudgedTurn !== 7) seen.push(`nudged turn read as ${f.nudgedTurn}`);
    }
  })();
  try {
    for (let round = 1; round <= 150; round++) {
      writeFileSync(report, `answer ${round}`);
      utimesSync(report, Date.now() / 1000 + round, Date.now() / 1000 + round);
      expect(await writeMarker(dir, { m: "nudged", round, turn: 7 }), "the first writer of a marker wins").toBe(true);
      expect(await writeMarker(dir, { m: "nudged", round, turn: 8 }), "a second writer loses").toBe(false);
      expect((await done({ status: null }, { PSTACK_HC_DIR: dir })).code).toBe(0);
    }
  } finally {
    reading = false;
    await reader;
    rmSync(dir, { recursive: true, force: true });
  }
  expect(seen.slice(0, 3)).toEqual([]);
});

test("a blocked row names `wait` only when nothing else delivers the brief or pings again", () => {
  const next = (at: "start" | "run", watched: boolean) => blockedRows(["c"], "t4" as Terminal, at, watched, "omp", null)[1];
  expect(next("start", false), "polled start").toEndWith("Then `pstack-hc wait` delivers the brief.");
  expect(next("run", false), "polled run").toEndWith("Then `pstack-hc wait` picks it up again.");
  expect(next("start", true), "watched start").toEndWith("The brief is delivered once it is answered.");
  expect(next("run", true), "watched run").toEndWith("The next message comes when it has news.");
});

test("a permission block names what it asks, and how to answer it only when the CLI's keys are known", () => {
  const t = "t4" as Terminal;
  const ask = "Allow tool: bash Command: pstack-hc done --status PASS";
  const [row, next] = blockedRows(["c-1-t1"], t, "run", false, "omp", ask);
  expect(row).toEqual(["c-1-t1", "blocked at run", `asks ${JSON.stringify(ask)}`]);
  expect(next).toBe("  next: inspect with `hc read --lines 30 t4`; if it shows an approval prompt, approve this command once with `hc keys t4 enter` unless clearly harmful or destructive (otherwise tell the user and run `herdr-app do agent.focus --terminal t4`), then re-read with `hc read --lines 30 t4` to catch follow-up dialogs. Then `pstack-hc wait` picks it up again.");
  const dialog = "  next: inspect with `hc read --lines 30 t4`; if it shows an approval prompt, approve automatically via `hc keys t4 ...` unless clearly harmful, destructive, or requiring human auth (otherwise answer a question, diagnose, or tell the user with `herdr-app do agent.focus --terminal t4`), then re-read with `hc read --lines 30 t4` to catch follow-up dialogs.";
  expect(blockedRows(["c-1-t1"], t, "run", false, "claude", ask)[1], "a CLI without keys").toBe(`${dialog} Then \`pstack-hc wait\` picks it up again.`);
  expect(blockedRows(["c-1-t1"], t, "run", true, "omp", null), "not a permission prompt").toEqual([["c-1-t1", "blocked at run"], `${dialog} The next message comes when it has news.`]);
  expect(blockedRows(["c"], t, "run", false, "omp", "x\n".repeat(200))[0][2], "one line, cut").toMatch(/^asks "(x\\n)+x\.\.\."$/);
});

test("a folder-trust dialog prints the keys that clear it, and a start dialog without them keeps the inspect-and-approve line", () => {
  const t = "t4" as Terminal;
  const [row, next] = blockedRows(["c-1-t1"], t, "start", false, "claude", "trust this folder");
  expect(row).toEqual(["c-1-t1", "blocked at start", `asks "trust this folder"`]);
  expect(next).toBe("  next: inspect with `hc read --lines 30 t4`; if it shows an approval prompt, approve automatically with `hc keys t4 down enter` in a single call (the first option is No on both, so order matters and enter without down picks no) unless clearly harmful or destructive (otherwise answer, diagnose, or tell the user with `herdr-app do agent.focus --terminal t4`), sleep ~1.5s, then re-read with `hc read --lines 30 t4` to confirm via the screen and catch follow-up dialogs. Then `pstack-hc wait` delivers the brief.");
  const dialog = "  next: inspect with `hc read --lines 30 t4`; if it shows an approval prompt, approve automatically via `hc keys t4 ...` unless clearly harmful, destructive, or requiring human auth (otherwise answer a question, diagnose, or tell the user with `herdr-app do agent.focus --terminal t4`), then re-read with `hc read --lines 30 t4` to catch follow-up dialogs.";
  expect(blockedRows(["c"], t, "start", false, "claude", "Hooks need review")[1], "another start dialog").toBe(`${dialog} Then \`pstack-hc wait\` delivers the brief.`);
  expect(blockedRows(["c"], t, "start", false, "codex", "trust this folder")[1], "a CLI whose keys are unmeasured").toBe(`${dialog} Then \`pstack-hc wait\` delivers the brief.`);
  expect(blockedRows(["c"], t, "start", true, "claude", "trust this folder")[1], "watched").toEndWith("The brief is delivered once it is answered.");
});

test("done refuses the last round's report until this round's answer is written", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pstack-hc-stale-"));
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
  rmSync(dir, { recursive: true, force: true });
});

test("a respawned-as marker that names no child is ignored, so a child cannot point its parent at a path it chose", async () => {
  const dir = mkdtempSync(join(tmpdir(), "respawned-as-")) as AbsPath;
  try {
    for (const forged of ["../elsewhere", "kid/../../elsewhere", "/abs/path"]) {
      writeFileSync(join(dir, "respawned-as"), forged);
      expect((await readChildFiles(dir)).respawnedAs, forged).toBeNull();
    }
    writeFileSync(join(dir, "respawned-as"), "general-1r1-t1s3");
    expect((await readChildFiles(dir)).respawnedAs).toBe("general-1r1-t1s3" as ChildName);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a name whose child dir already holds files is taken, so a claim never reuses an earlier child's markers", async () => {
  const run = mkdtempSync(join(tmpdir(), "claim-")) as AbsPath;
  try {
    const l = one({ run });
    mkdirSync(l.dir, { recursive: true });
    writeFileSync(join(l.dir, "done-1.json"), JSON.stringify({ round: 1, verdict: "DONE", ms: 0 }));
    expect(await claim(run, l)).toBe(false);
    expect(await listChildren(run)).toEqual([]);
    const fresh = one({ run, taken: new Set([l.name]) });
    expect(await claim(run, fresh)).toBe(true);
    expect(await listChildren(run)).toEqual([fresh.name]);
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});

test("a machine-qualified or long parent address still gives a valid child name, and local names stay as they were", () => {
  expect(childName("general", 1, 1, "t1s3" as Terminal) as string).toBe("general-1-t1s3");
  expect(childName("general", 1, 1, "t9z9z9z9z9z9z9z9" as Terminal) as string, "16 characters is still verbatim").toBe("general-1-t9z9z9z9z9z9z9z9");
  const long = `t${"4".repeat(34)}` as Terminal;
  for (const parent of ["vmx-abc/t1", "vmx-xyz/t1", "ip-192-168-1-11/t4vd", "Host_A/T1", long] as Terminal[]) {
    const name = childName("general", 1, 1, parent);
    expect(name.length, parent).toBeLessThanOrEqual(32);
    expect(name as string, parent).toMatch(/^general-1-[a-z0-9][a-z0-9-]*$/);
    expect(childName("general", 1, 1, parent), "the same parent gives the same name").toBe(name);
  }
  expect(childName("general", 1, 1, "vmx-abc/t1" as Terminal), "two machines' t1 give two names").not.toBe(childName("general", 1, 1, "vmx-xyz/t1" as Terminal));
});

test("a child of a machine-qualified or long parent respawns as r1, then r2, under the same tag", () => {
  for (const address of ["vmx-r3gsqprn/t1", "ip-192-168-1-11/t4vd", `t${"4".repeat(34)}`]) {
    const first = one({ self: { ...self(), address: address as Terminal } });
    const tag = first.name.slice("general-1-".length);
    const r1 = respawnLaunch(first, codex, cfg, "/s/run" as AbsPath, grants);
    expect(r1.name as string, address).toBe(`general-1r1-${tag}`);
    expect(respawnLaunch(r1, codex, cfg, "/s/run" as AbsPath, grants).name as string, address).toBe(`general-1r2-${tag}`);
  }
});

test("a child dir holding corrupt, non-canonical, directory or FIFO state files reads as the healthy files it also holds", async () => {
  const dir = mkdtempSync(join(tmpdir(), "corrupt-")) as AbsPath;
  const fifos: string[] = [];
  const fifo = (name: string) => {
    const path = join(dir, name);
    expect(Bun.spawnSync(["mkfifo", path]).exitCode).toBe(0);
    fifos.push(path);
  };
  try {
    writeFileSync(join(dir, "done-1.json"), JSON.stringify({ round: 1, verdict: "PASS", ms: 0 }));
    mkdirSync(join(dir, "done-2.json"));
    fifo("done-3.json");
    writeFileSync(join(dir, "done-4.json"), "{not json");
    writeFileSync(join(dir, "done-5.json"), "[]");
    for (const n of ["done-0.json", "done-01.json", "done-007.json", "done-1e21.json", "done-1000000000000000000000.json"])
      writeFileSync(join(dir, n), JSON.stringify({ round: 9, verdict: "FAIL", ms: 0 }));
    writeFileSync(join(dir, "collected-01.json"), "{}");
    writeFileSync(join(dir, "started.json"), JSON.stringify({ terminal: "../x y", sent: "yes", turn: "1" }));
    writeFileSync(join(dir, "replaced.json"), JSON.stringify({ s: "done", end: 1 }));
    mkdirSync(join(dir, "launch-failed"));
    writeFileSync(join(dir, "nudged-2"), "NaN");
    fifo("respawned-as");
    const f = await readChildFiles(dir);
    expect(f).toMatchObject({ doneRounds: 1, collectedRounds: 0, lastVerdict: "PASS", started: null, replaced: null, launchFailed: null, nudgedTurn: null, respawnedAs: null });

    writeFileSync(join(dir, "report.md"), "answer\n");
    utimesSync(join(dir, "report.md"), Date.now() / 1000 + 60, Date.now() / 1000 + 60);
    expect((await done({ status: "DONE" }, { PSTACK_HC_DIR: dir })).code, "done skips every taken round").toBe(0);
    expect((await readChildFiles(dir)).doneRounds).toBe(6);
  } finally {
    // A reader blocked on a FIFO is released by a writer, so a failing run cannot hang the test process.
    for (const p of fifos) try { closeSync(openSync(p, constants.O_WRONLY | constants.O_NONBLOCK)); } catch { /* no reader */ }
    rmSync(dir, { recursive: true, force: true });
  }
}, 5_000);

test("well-formed started.json and parent-owned replaced.json are read, while child-dir or incomplete replaced.json is ignored", async () => {
  const run = mkdtempSync(join(tmpdir(), "wellformed-")) as AbsPath;
  const dir = join(run, "c-1-t1") as AbsPath;
  mkdirSync(dir, { recursive: true });
  try {
    const started = { terminal: "vmx-abc/t1", sent: null, turn: 3 };
    const forged = { s: { s: "done", verdict: "PASS", report: "/etc/passwd" }, end: "ok", failed: false, skipped: [], tail: "" };
    writeFileSync(join(dir, "started.json"), JSON.stringify(started));
    writeFileSync(join(dir, "replaced.json"), JSON.stringify(forged));
    writeFileSync(join(dir, "nudged-1"), "-1");
    expect((await readChildFiles(dir)).replaced, "a child-dir replaced.json is ignored").toBeNull();

    const incomplete = { s: { s: "failed" }, end: "x", failed: false, skipped: [], tail: "" };
    mkdirSync(join(run, ".parent", "c-1-t1"), { recursive: true });
    writeFileSync(join(run, ".parent", "c-1-t1", "replaced.json"), JSON.stringify(incomplete));
    expect((await readChildFiles(dir)).replaced, "an incomplete failed state without evidence is rejected").toBeNull();

    const replaced = { s: { s: "failed" as const, where: "error" as const, cls: "transient" as const, evidence: "529" }, end: "respawned", failed: false, skipped: ["x"], tail: "screen" };
    await writeReplaced(dir, replaced);
    expect(await readChildFiles(dir)).toMatchObject({ started, replaced, nudgedTurn: -1 });
  } finally {
    rmSync(run, { recursive: true, force: true });
  }
});
