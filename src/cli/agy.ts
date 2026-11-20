import { homedir } from "node:os";
import { join } from "node:path";
import type { AbsPath } from "../config.ts";
import type { Level } from "../roles.ts";
import type { CliProfile } from "./index.ts";
import { asLevel, familyOf, flagValue, output } from "./pi.ts";

// `agy --help`: --effort takes low, medium, high, xhigh, max.
const LEVELS: readonly Level[] = ["low", "medium", "high", "xhigh", "max"];
const EFFORT_SUFFIX = /^(.+)-(low|medium|high|xhigh|max)$/;

/** `agy models` table: `<id>  <Display Name>`. Effort-suffixed ids (e.g. `gemini-4-neon-high`) bake in their effort and
 *  conflict with a different `--effort` (measured), so the suffixed id offers no `--effort` levels while its base name
 *  (`gemini-4-neon`) accumulates the offered levels. Models without an effort suffix accept no `--effort` (measured). */
export function parseAgyModels(table: string): Map<string, readonly Level[]> {
  const out = new Map<string, Level[]>();
  for (const line of table.split("\n")) {
    const id = line.trim().split(/\s+/)[0];
    if (!id || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) continue;
    const m = EFFORT_SUFFIX.exec(id);
    if (m) {
      const base = m[1]!;
      const level = m[2] as Level;
      const levels = out.get(base) ?? [];
      if (!levels.includes(level)) levels.push(level);
      out.set(base, levels);
    }
    if (!out.has(id)) out.set(id, []);
  }
  return out;
}

export const agy: CliProfile = {
  binary: "agy",
  apps: ["antigravity"],
  nativeSpawnTools: ["invoke_subagent", "swarm", "run_workflow"],
  // agy has no system-prompt file flag (`--agent` only picks a named agent), so the brief names the file instead.
  carriesPersona: false,
  launch(seat, o) {
    // Measured: `--model gemini-4-neon-medium --effort high` fails with a conflict error, so a suffixed model never gets `--effort`.
    const passEffort = seat.effort !== null && !(seat.model !== null && EFFORT_SUFFIX.test(seat.model));
    const allow = [
      `write_file(${o.dir})`,
      `read_file(${o.tree})`,
      ...(o.templates ? [`write_file(${o.templates})`] : []),
    ];
    // Measured: `--dangerously-skip-permissions` overrides `permissions.deny`, so readonly always uses `--mode accept-edits`
    // with `--sandbox` and denies `write_file(o.cwd)` even when `approvals` is `full`.
    // Measured: `--mode auto` warns and falls back on accounts without it; `--mode accept-edits` accepts workspace edits unasked.
    const approvalArgs = o.readonly
      ? ["--mode", "accept-edits", "--sandbox", "--settings", JSON.stringify({ trustedWorkspaces: [o.cwd], permissions: { allow, deny: [`write_file(${o.cwd})`] } })]
      : o.approvals === "full"
      ? ["--dangerously-skip-permissions", "--settings", JSON.stringify({ trustedWorkspaces: [o.cwd] })]
      : ["--mode", "accept-edits", "--settings", JSON.stringify({ trustedWorkspaces: [o.cwd], permissions: { allow } })];
    return [
      "agy",
      ...(seat.model ? ["--model", seat.model] : []),
      ...(passEffort ? ["--effort", seat.effort!] : []),
      "--add-dir", o.dir,
      "--add-dir", o.tree,
      ...(o.templates ? ["--add-dir", o.templates] : []),
      ...approvalArgs,
    ];
  },
  refuse: (o) => o.blind ? "cannot carry a blind test writer: its read confinement is not measured" : null,
  parse: (argv) => ({ model: flagValue(argv, ["--model"]), effort: asLevel(flagValue(argv, ["--effort"]), LEVELS) }),
  efforts: () => LEVELS,
  liveEfforts: true,
  family: familyOf,
  catalog: async (timeoutMs) => parseAgyModels(await output(["agy", "models"], timeoutMs)),
  // Antigravity CLI stores conversation transcripts by conversation ID under ~/.gemini/antigravity-cli/brain, not by cwd.
  transcripts: () => join(homedir(), ".gemini", "antigravity-cli", "brain") as AbsPath,
  get skills() {
    return [
      join(homedir(), ".gemini", "config", "skills"),
      join(homedir(), ".gemini", "antigravity-cli", "skills"),
      join(homedir(), ".gemini", "skills"),
    ] as AbsPath[];
  },
  get rules() { return join(homedir(), ".gemini", "config", "AGENTS.md") as AbsPath; },
  invoke: (skill) => `/${skill}`,
};
