import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const ROOT = join(import.meta.dir, "../..");
const home = mkdtempSync(join(tmpdir(), "pstack-hc-where-"));
const cwd = "/work/repo";
// homedir() is fixed at process start, so each answer is computed in a child process with HOME at the temp dir.
const env = { HOME: home, PATH: `${dirname(process.execPath)}:/bin:/usr/bin` };

function answers(): Record<string, Record<string, string>> {
  const script = `
    const { answer } = await import(${JSON.stringify(join(ROOT, "src/where.ts"))});
    const out = {};
    for (const cli of ["claude", "codex", "pi", "omp", "opencode", "agy"]) out[cli] = {
      transcripts: answer({ f: "transcripts", child: null }, cli, ${JSON.stringify(cwd)}).text,
      skills: answer({ f: "skills" }, cli, "/").text,
      rules: answer({ f: "rules" }, cli, "/").text,
      invoke: answer({ f: "invoke", name: "how" }, cli, "/").text,
    };
    console.log(JSON.stringify(out));`;
  const p = Bun.spawnSync([process.execPath, "-e", script], { env });
  expect(p.exitCode, p.stderr.toString()).toBe(0);
  return JSON.parse(p.stdout.toString());
}

test("where answers per CLI", () => {
  mkdirSync(join(home, ".claude/projects/-work-repo"), { recursive: true });
  expect(answers()).toEqual({
    claude: { transcripts: `${home}/.claude/projects/-work-repo`, skills: `${home}/.claude/skills`, rules: `${home}/.claude/rules`, invoke: "/how" },
    codex: { transcripts: "", skills: `${home}/.codex/skills`, rules: `${home}/.codex/AGENTS.md`, invoke: "$how" },
    pi: { transcripts: "", skills: `${home}/.agents/skills\n${home}/.pi/agent/skills`, rules: `${home}/.pi/agent/AGENTS.md`, invoke: "/skill:how" },
    omp: { transcripts: "", skills: `${home}/.agents/skills\n${home}/.omp/agent/skills`, rules: `${home}/.omp/agent/AGENTS.md`, invoke: "/skill:how" },
    opencode: { transcripts: "", skills: `${home}/.agents/skills\n${home}/.config/opencode/skills`, rules: `${home}/.config/opencode/AGENTS.md`, invoke: "@how" },
    agy: { transcripts: "", skills: `${home}/.gemini/config/skills\n${home}/.gemini/antigravity-cli/skills\n${home}/.gemini/skills`, rules: `${home}/.gemini/config/AGENTS.md`, invoke: "/how" },
  });
});

function where(...args: string[]) {
  const p = Bun.spawnSync([process.execPath, join(ROOT, "src/main.ts"), "where", ...args], { env: { ...env, PSTACK_HC_TREE: "/opt/pstack-hc" } });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}

test("where pstack needs no hc; a CLI fact outside hc is one clear line", () => {
  expect(where("pstack")).toEqual({ code: 0, out: "/opt/pstack-hc/pstack\n", err: "" });
  const r = where("skills");
  expect(r.code).toBe(1);
  expect(r.err).toBe("pstack-hc where: not inside an hc terminal: HC_TERMINAL_ID is unset; it answers for the CLI running in one\n");
});


test("where transcripts PATH prints every CLI's existing folder for PATH, outside hc", () => {
  mkdirSync(join(home, ".codex/sessions"), { recursive: true });
  mkdirSync(join(home, ".omp/agent/sessions/--work-wt--"), { recursive: true });
  expect(where("transcripts", "/work/wt")).toEqual({ code: 0, out: `${home}/.codex/sessions\n${home}/.omp/agent/sessions/--work-wt--\n`, err: "" });
});
