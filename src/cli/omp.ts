import { homedir } from "node:os";
import { join } from "node:path";
import type { AbsPath } from "../config.ts";
import type { Level } from "../roles.ts";
import type { CliProfile } from "./index.ts";
import { asLevel, familyOf, flagValue, output, PI_LEVELS, sessionFolder } from "./pi.ts";

const LEVELS: readonly Level[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

// omp 18.18.8 has `--tools` (an allowlist) and no denylist flag or per-tool setting for `task`, so turning `task` off
// means naming the tools a child keeps. omp refuses to start on a name it does not know (measured: `notebook` and
// `browser`), so each name here is one it listed as built in.
const TOOLS = ["read", "bash", "edit", "write", "grep", "glob", "lsp", "todo", "web_search", "ask"];
const WRITING = ["edit", "write"];

/** `omp models --json`: `{ models: [{ selector, kind, thinking: Level[] | null }] }`. Only chat models can be a seat. */
export function parseOmpModels(json: string): Map<string, readonly Level[]> {
  const models = (JSON.parse(json) as { models?: unknown }).models;
  if (!Array.isArray(models)) throw new Error("omp models --json: no models array");
  return new Map(models.flatMap((m: { selector?: unknown; kind?: unknown; thinking?: unknown }) =>
    typeof m.selector === "string" && m.kind === "chat"
      ? [[m.selector, Array.isArray(m.thinking) ? m.thinking.flatMap((l) => asLevel(String(l), PI_LEVELS) ?? []) : []] as const]
      : []));
}

export const omp: CliProfile = {
  binary: "omp",
  apps: ["omp"],
  nativeSpawnTools: ["task"],
  carriesPersona: true,
  launch(seat, o) {
    // Measured, omp 18.19.0: with this extension its file tools stay in the capsule. No shell tool, no home, and the
    // writer's own fixed prompt instead of a caller's persona.
    if (o.blind) return [
      "omp", ...(seat.model ? [`--model=${seat.model}`] : []), ...(seat.effort ? [`--thinking=${seat.effort}`] : []),
      `--append-system-prompt=${join(o.tree, "..", "port", "agents", "test-writer.md")}`,
      "--no-extensions", "-e", join(o.tree, "..", "port", "confine.ts"),
      "--no-skills", "--no-rules", "--no-context-files", "--no-lsp", "--no-title",
      "--approval-mode=write", "--tools=read,grep,glob,edit,write",
    ];
    return [
      "omp",
      ...(seat.model ? [`--model=${seat.model}`] : []),
      ...(seat.effort ? [`--thinking=${seat.effort}`] : []),
      // Measured: given a path, omp appends the file's text.
      ...(o.persona ? [`--append-system-prompt=${o.persona}`] : []),
      // Measured: write edits files unasked and asks before each shell command; yolo asks nothing.
      `--approval-mode=${o.approvals === "full" ? "yolo" : "write"}`,
      `--tools=${TOOLS.filter((t) => !o.readonly || !WRITING.includes(t)).join(",")}`,
      ...(o.cwd === homedir() ? ["--allow-home"] : []),
    ];
  },
  refuse: () => null,
  // Measured, omp 18.18.8: the dialog lists Approve, Approve bash for this session, Deny, with the first selected.
  approve: { once: ["enter"], session: ["down", "enter"] },
  parse: (argv) => ({ model: flagValue(argv, ["--model"]), effort: asLevel(flagValue(argv, ["--thinking"]), LEVELS) }),
  efforts: () => LEVELS,
  family: familyOf,
  catalog: async () => parseOmpModels(await output(["omp", "models", "--json"])),
  transcripts: (cwd) => join(homedir(), ".omp", "agent", "sessions", sessionFolder(cwd)) as AbsPath,
  get skills() { return [join(homedir(), ".agents", "skills"), join(homedir(), ".omp", "agent", "skills")] as AbsPath[]; },
  get rules() { return join(homedir(), ".omp", "agent", "AGENTS.md") as AbsPath; },
  invoke: (skill) => `/skill:${skill}`,
};
