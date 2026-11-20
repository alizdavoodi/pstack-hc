import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import type { AbsPath } from "../../src/config.ts";
import { PROFILES } from "../../src/cli/index.ts";
import type { LaunchOptions } from "../../src/cli/index.ts";
import type { ResolvedSeat } from "../../src/roles.ts";

const dir = "/state/c1" as AbsPath;
const cwd = "/repo" as AbsPath;
const tree = "/nix/tree/pstack" as AbsPath;
const templates = "/cfg/herdr-core/templates" as AbsPath;
const git = { common: "/repo/.git" as AbsPath, gitdir: "/repo/.git/worktrees/c1" as AbsPath, signs: false };
const signed = { ...git, signs: true };
const o = (p: Partial<LaunchOptions>): LaunchOptions => ({ approvals: "auto", readonly: false, maySpawn: false, dir, cwd, tree, templates: null, git: null, persona: null, blind: null, piExtensions: [], ...p });
const seat = (cli: ResolvedSeat["cli"], model: string | null, effort: ResolvedSeat["effort"]): ResolvedSeat =>
  ({ cli, model, effort, family: PROFILES[cli].family(model), via: "role", pinned: effort !== null });

describe("golden launch argv", () => {
  const claude = seat("claude", "opus", "xhigh");
  const sandbox = JSON.stringify({ sandbox: { enabled: true, allowUnsandboxedCommands: false, filesystem: { allowWrite: ["/state/c1"], denyWrite: ["/repo"] } } });
  test.each([
    ["auto", o({}), ["claude", "--model", "opus", "--effort", "xhigh", "--add-dir", "/state/c1", "/nix/tree/pstack", "--permission-mode", "auto", "--disallowedTools", "Agent"]],
    ["full", o({ approvals: "full" }), ["claude", "--model", "opus", "--effort", "xhigh", "--add-dir", "/state/c1", "/nix/tree/pstack", "--permission-mode", "bypassPermissions", "--disallowedTools", "Agent"]],
    ["auto readonly", o({ readonly: true }), ["claude", "--model", "opus", "--effort", "xhigh", "--add-dir", "/state/c1", "/nix/tree/pstack", "--permission-mode", "auto", "--disallowedTools", "Agent,Edit,Write,NotebookEdit", "--settings", sandbox]],
    ["full readonly", o({ approvals: "full", readonly: true }), ["claude", "--model", "opus", "--effort", "xhigh", "--add-dir", "/state/c1", "/nix/tree/pstack", "--permission-mode", "bypassPermissions", "--disallowedTools", "Agent,Edit,Write,NotebookEdit", "--settings", sandbox]],
  ])("claude %s", (_, opts, argv) => expect(PROFILES.claude.launch(claude, opts)).toEqual(argv));

  const codex = seat("codex", "gpt-6.1-sol", "high");
  const head = ["codex", "--no-daemon", "-m", "gpt-6.1-sol", "-c", `model_reasoning_effort="high"`, "-a", "never"];
  test.each([
    ["auto", o({}), [...head, "-s", "workspace-write", "-c", `sandbox_workspace_write.writable_roots=["/state/c1"]`]],
    ["auto may-spawn", o({ maySpawn: true, templates }), [...head, "-s", "workspace-write",
      "-c", `sandbox_workspace_write.writable_roots=["/state/c1","/cfg/herdr-core/templates"]`, "-c", "sandbox_workspace_write.network_access=true"]],
    ["auto isolated", o({ git }), [...head, "-s", "workspace-write",
      "-c", `sandbox_workspace_write.writable_roots=["/state/c1","/repo/.git/worktrees/c1","/repo/.git/objects","/repo/.git/refs","/repo/.git/logs"]`]],
    ["auto isolated signing", o({ git: signed }), [...head, "-s", "workspace-write",
      "-c", `sandbox_workspace_write.writable_roots=["/state/c1","/repo/.git/worktrees/c1","/repo/.git/objects","/repo/.git/refs","/repo/.git/logs"]`, "-c", "sandbox_workspace_write.network_access=true"]],
    ["auto isolated signing may-spawn", o({ git: signed, maySpawn: true }), [...head, "-s", "workspace-write",
      "-c", `sandbox_workspace_write.writable_roots=["/state/c1","/repo/.git/worktrees/c1","/repo/.git/objects","/repo/.git/refs","/repo/.git/logs"]`, "-c", "sandbox_workspace_write.network_access=true"]],
    ["full", o({ approvals: "full" }), [...head, "-s", "danger-full-access"]],
    ["full may-spawn", o({ approvals: "full", maySpawn: true, templates }), [...head, "-s", "danger-full-access"]],
    ["auto readonly", o({ readonly: true }), [...head, "-s", "workspace-write", "-C", dir]],
    ["full readonly", o({ approvals: "full", readonly: true }), [...head, "-s", "workspace-write", "-C", dir]],
    ["auto readonly signing", o({ readonly: true, git: signed }), [...head, "-s", "workspace-write", "-C", dir]],
  ])("codex %s", (_, opts, argv) => expect(PROFILES.codex.launch(codex, opts)).toEqual(argv));

  const pi = seat("pi", "openai-codex/gpt-6.1-sol", "high");
  test.each([
    ["auto", o({}), ["pi", "--model", "openai-codex/gpt-6.1-sol", "--thinking", "high", "--exclude-tools", "subagent"]],
    ["full", o({ approvals: "full" }), ["pi", "--model", "openai-codex/gpt-6.1-sol", "--thinking", "high", "--exclude-tools", "subagent"]],
    ["auto readonly", o({ readonly: true }), ["pi", "--model", "openai-codex/gpt-6.1-sol", "--thinking", "high", "--exclude-tools", "subagent,edit,write"]],
    ["full readonly", o({ approvals: "full", readonly: true }), ["pi", "--model", "openai-codex/gpt-6.1-sol", "--thinking", "high", "--exclude-tools", "subagent,edit,write"]],
  ])("pi %s", (_, opts, argv) => expect(PROFILES.pi.launch(pi, opts)).toEqual(argv));

  const omp = seat("omp", "anthropic/claude-opus-5-5", "xhigh");
  const all = "--tools=read,bash,edit,write,grep,glob,lsp,todo,web_search,ask";
  const ro = "--tools=read,bash,grep,glob,lsp,todo,web_search,ask";
  test.each([
    ["auto", o({}), ["omp", "--model=anthropic/claude-opus-5-5", "--thinking=xhigh", "--approval-mode=write", all]],
    ["auto readonly", o({ readonly: true }), ["omp", "--model=anthropic/claude-opus-5-5", "--thinking=xhigh", "--approval-mode=write", ro]],
    ["full", o({ approvals: "full" }), ["omp", "--model=anthropic/claude-opus-5-5", "--thinking=xhigh", "--approval-mode=yolo", all]],
    ["full readonly", o({ approvals: "full", readonly: true }), ["omp", "--model=anthropic/claude-opus-5-5", "--thinking=xhigh", "--approval-mode=yolo", ro]],
    ["cwd is home", o({ cwd: homedir() as AbsPath }), ["omp", "--model=anthropic/claude-opus-5-5", "--thinking=xhigh", "--approval-mode=write", all, "--allow-home"]],
  ])("omp %s", (_, opts, argv) => expect(PROFILES.omp.launch(omp, opts)).toEqual(argv));

  test("omp never refuses; only omp knows the keys that answer its permission prompt", () => {
    for (const p of [o({}), o({ readonly: true }), o({ approvals: "full" }), o({ approvals: "full", readonly: true })]) expect(PROFILES.omp.refuse(p)).toBeNull();
    expect(PROFILES.omp.approve).toEqual({ once: ["enter"], session: ["down", "enter"] });
    expect((["claude", "codex", "pi", "omp"] as const).filter((c) => PROFILES[c].approve)).toEqual(["omp"]);
    expect(PROFILES.claude.trust, "one `down`, because the dialog's default is No, exit")
      .toEqual({ msg: "trust this folder", keys: ["down", "enter"] });
    expect((["claude", "codex", "pi", "omp", "opencode", "agy"] as const).filter((c) => PROFILES[c].trust), "measured on claude only").toEqual(["claude"]);
  });

  test("claude, pi and omp append the persona's agent file to the system prompt; codex's argv does not change", () => {
    const file = "/nix/tree/pstack/agents/comment-sicko.md" as AbsPath;
    const p = o({ persona: file });
    expect(PROFILES.claude.launch(seat("claude", "haiku", "low"), p)).toEqual(["claude", "--model", "haiku", "--effort", "low", "--append-system-prompt-file", file,
      "--add-dir", "/state/c1", "/nix/tree/pstack", "--permission-mode", "auto", "--disallowedTools", "Agent"]);
    expect(PROFILES.pi.launch(seat("pi", "ollama/x", "low"), p)).toEqual(["pi", "--model", "ollama/x", "--thinking", "low", "--append-system-prompt", file,
      "--exclude-tools", "subagent"]);
    expect(PROFILES.omp.launch(seat("omp", null, "low"), p)).toEqual(["omp", "--thinking=low", `--append-system-prompt=${file}`, "--approval-mode=write",
      "--tools=read,bash,edit,write,grep,glob,lsp,todo,web_search,ask"]);
    expect(PROFILES.codex.launch(seat("codex", "m", null), p)).toEqual(PROFILES.codex.launch(seat("codex", "m", null), o({})));
    expect((["claude", "codex", "pi", "omp"] as const).filter((c) => PROFILES[c].carriesPersona)).toEqual(["claude", "pi", "omp"]);
  });

  test("an inherit seat with nothing known passes no model or effort flag", () => {
    for (const cli of ["claude", "codex", "pi", "omp"] as const) {
      const argv = PROFILES[cli].launch(seat(cli, null, null), o({}));
      expect(argv.join(" ")).not.toMatch(/--model|-m |--effort|--thinking|reasoning_effort/);
    }
  });
});

describe("parse recovers what launch wrote", () => {
  test.each([
    ["claude", seat("claude", "opus", "max")],
    ["codex", seat("codex", "gpt-6.1-sol", "minimal")],
    ["pi", seat("pi", "anthropic/claude-sonnet", "off")],
    ["omp", seat("omp", "openai/gpt-6.1-sol", "low")],
  ] as const)("%s", (cli, s) => {
    expect(PROFILES[cli].parse(PROFILES[cli].launch(s, o({})))).toEqual({ model: s.model, effort: s.effort });
  });

  test("forms a person types", () => {
    expect(PROFILES.claude.parse(["claude", "--model=sonnet"])).toEqual({ model: "sonnet", effort: null });
    expect(PROFILES.codex.parse(["codex", "-c", `model="o9"`, "-c", `model_reasoning_effort="xhigh"`])).toEqual({ model: "o9", effort: "xhigh" });
    expect(PROFILES.codex.parse(["codex", "-c", "model_reasoning_effort=high"])).toEqual({ model: null, effort: "high" });
    expect(PROFILES.pi.parse(["pi", "--model", "sonnet:high"])).toEqual({ model: "sonnet", effort: "high" });
    expect(PROFILES.pi.parse(["pi", "--model", "openai/gpt:high", "--thinking", "low"])).toEqual({ model: "openai/gpt", effort: "low" });
    expect(PROFILES.omp.parse(["omp", "--model", "opus", "--thinking", "auto"])).toEqual({ model: "opus", effort: null });
  });
});

describe("per-CLI facts", () => {
  test("family", () => {
    expect(PROFILES.claude.family("fable")).toBe("anthropic");
    expect(PROFILES.codex.family(null)).toBe("openai");
    expect(PROFILES.pi.family("openai-codex/gpt-6.1-sol")).toBe("openai");
    expect(PROFILES.omp.family("anthropic/claude-opus-5-5")).toBe("anthropic");
    expect(PROFILES.pi.family("opus")).toBe("anthropic");
    expect(PROFILES.pi.family(null)).toBeNull();
  });

  test("transcripts name each CLI's session folder for a cwd", () => {
    const h = homedir();
    expect(String(PROFILES.claude.transcripts("/private/tmp/a.b" as AbsPath))).toBe(`${h}/.claude/projects/-private-tmp-a-b`);
    expect(String(PROFILES.pi.transcripts("/private/tmp/x/-y" as AbsPath))).toBe(`${h}/.pi/agent/sessions/--private-tmp-x--y--`);
    expect(String(PROFILES.omp.transcripts("/private/tmp" as AbsPath))).toBe(`${h}/.omp/agent/sessions/--private-tmp--`);
    expect(String(PROFILES.codex.transcripts(cwd))).toBe(`${h}/.codex/sessions`);
  });

  test("efforts are each CLI's ladder", () => {
    expect(PROFILES.claude.efforts("opus")).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(PROFILES.codex.efforts(null)).toEqual(["minimal", "low", "medium", "high", "xhigh"]);
  });
});

test("blind pi and omp argv are the measured file-only lines, and claude and codex refuse it", () => {
  const opts = o({ blind: { capsule: dir }, piExtensions: ["/trusted/provider.ts" as AbsPath] });
  expect(PROFILES.pi.launch(seat("pi", "ollama-cloud/deepseek-v4.1-flash:1017", "low"), opts)).toEqual([
    "pi", "--model", "ollama-cloud/deepseek-v4.1-flash:1017", "--thinking", "low",
    "--append-system-prompt", "/nix/tree/port/agents/test-writer.md",
    "--offline", "--no-extensions",
    "-e", "/nix/tree/port/confine.ts", "-e", "/trusted/provider.ts", "--no-mcp", "--no-skills", "--no-context-files",
    "--no-prompt-templates", "--no-themes", "--tools", "read,grep,find,ls,edit,write",
  ]);
  expect(PROFILES.omp.launch(seat("omp", "ollama-cloud/glm-5.3-flash", "low"), opts)).toEqual([
    "omp", "--model=ollama-cloud/glm-5.3-flash", "--thinking=low",
    "--append-system-prompt=/nix/tree/port/agents/test-writer.md",
    "--no-extensions", "-e", "/nix/tree/port/confine.ts",
    "--no-skills", "--no-rules", "--no-context-files", "--no-lsp", "--no-title",
    "--approval-mode=write", "--tools=read,grep,glob,edit,write",
  ]);
  for (const cli of ["claude", "codex"] as const)
    expect(PROFILES[cli].refuse(opts)).toBe("cannot carry a blind test writer: its read confinement is not measured");
});
