import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { AbsPath } from "../config.ts";
import type { Level } from "../roles.ts";
import type { CliProfile } from "./index.ts";
import { asLevel, familyOf, flagValue, output } from "./pi.ts";

// `agy --help`: --effort takes low, medium, high, xhigh, max.
const LEVELS: readonly Level[] = ["low", "medium", "high", "xhigh", "max"];
const EFFORT_SUFFIX = /^(.+)-(low|medium|high|xhigh|max)$/;

function canonicalPath(p: AbsPath): AbsPath {
  try {
    return realpathSync(p) as AbsPath;
  } catch {
    return p;
  }
}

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
    const realCwd = canonicalPath(o.cwd);
    const cwdPaths = realCwd === o.cwd ? [o.cwd] : [realCwd, o.cwd];
    // Measured (agy 1.5.20): `--dangerously-skip-permissions` runs in auto/yolo mode without prompts while still
    // enforcing `permissions.deny` for both `write_file` and `edit_file` (canonicalized `o.cwd` prevents symlink
    // bypass; `treeChanged()` still guards shell writes). `--mode auto` is unavailable on this account and falls back
    // to default mode. Under `approvals: "auto"`, `--mode accept-edits --sandbox` with `allowNonWorkspaceAccess: false`
    // and `toolPermission: "proceed-in-sandbox"` runs sandboxed commands unprompted, blocks silent sandbox escape, and
    // requires Nix `read_file` grants plus canonicalized `o.cwd` for `permissions.deny`. Passing `--add-dir` lets
    // `agy` pick the alphabetically first workspace dir as `run_command`'s cwd (often `~/.local/state/...` instead of
    // `o.cwd`), so extra dirs are granted via `permissions.allow` instead.
    let approvalArgs: string[];
    if (o.approvals === "full") {
      const settings = o.readonly
        ? { trustedWorkspaces: cwdPaths, permissions: { deny: cwdPaths.map((p) => `write_file(${p})`) } }
        : { trustedWorkspaces: cwdPaths };
      approvalArgs = ["--dangerously-skip-permissions", "--settings", JSON.stringify(settings)];
    } else {
      const runDir = dirname(o.dir);
      const gitPaths = o.git
        ? [
          o.git.common,
          ...(o.git.gitdir !== o.git.common && !o.git.gitdir.startsWith(`${o.git.common}/`) ? [o.git.gitdir] : []),
        ]
        : [];
      const gitGrant = o.readonly ? "read_file" : "write_file";
      const home = homedir();
      const allow = [
        `write_file(${o.dir})`,
        ...(runDir !== "/" ? [`read_file(${runDir})`] : []),
        `read_file(${o.tree})`,
        ...(o.templates ? [`write_file(${o.templates})`] : []),
        ...gitPaths.map((p) => `${gitGrant}(${p})`),
        "read_file(/nix)",
        `read_file(${join(home, ".nix-profile")})`,
        `read_file(${join(home, ".local", "state", "nix")})`,
      ];
      const permissions = o.readonly ? { allow, deny: cwdPaths.map((p) => `write_file(${p})`) } : { allow };
      approvalArgs = [
        "--mode", "accept-edits", "--sandbox", "--settings",
        JSON.stringify({ trustedWorkspaces: cwdPaths, allowNonWorkspaceAccess: false, toolPermission: "proceed-in-sandbox", permissions }),
      ];
    }
    return [
      "agy",
      ...(seat.model ? ["--model", seat.model] : []),
      ...(passEffort ? ["--effort", seat.effort!] : []),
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
