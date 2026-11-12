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
    return [
      "omp",
      ...(seat.model ? [`--model=${seat.model}`] : []),
      ...(seat.effort ? [`--thinking=${seat.effort}`] : []),
      // Measured: given a path, omp appends the file's text.
      ...(o.persona ? [`--append-system-prompt=${o.persona}`] : []),
      // Only reached under approvals = "full" (see refuse): yolo is the one mode that asks nothing.
      "--approval-mode=yolo",
      `--tools=${TOOLS.filter((t) => !o.readonly || !WRITING.includes(t)).join(",")}`,
      ...(o.cwd === homedir() ? ["--allow-home"] : []),
    ];
  },
  // Measured, omp 18.18.8: --approval-mode=write still asks before every shell command, and every child must run one,
  // `pstack-hc done`. Only yolo asks nothing, and running it under "auto" would break what "auto" promises.
  refuse: (o) => o.approvals === "full" ? null
    : `omp asks before every shell command unless approvals = "full", so an omp child cannot finish under approvals = "auto"`,
  parse: (argv) => ({ model: flagValue(argv, ["--model"]), effort: asLevel(flagValue(argv, ["--thinking"]), LEVELS) }),
  efforts: () => LEVELS,
  family: familyOf,
  catalog: async () => parseOmpModels(await output(["omp", "models", "--json"])),
  transcripts: (cwd) => join(homedir(), ".omp", "agent", "sessions", sessionFolder(cwd)) as AbsPath,
  get skills() { return [join(homedir(), ".agents", "skills"), join(homedir(), ".omp", "agent", "skills")] as AbsPath[]; },
  get rules() { return join(homedir(), ".omp", "agent", "AGENTS.md") as AbsPath; },
  invoke: (skill) => `/skill:${skill}`,
};
