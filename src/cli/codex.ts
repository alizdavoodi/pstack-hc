import { homedir } from "node:os";
import { join } from "node:path";
import type { AbsPath, Env } from "../config.ts";
import type { Level } from "../roles.ts";
import type { CliProfile } from "./index.ts";
import { asLevel, flagValue } from "./pi.ts";

// model_reasoning_effort values; "max" and "off" clamp to the nearest of these.
const LEVELS: readonly Level[] = ["minimal", "low", "medium", "high", "xhigh"];
const EFFORT_KEY = "model_reasoning_effort";

/** Set inside every codex sandbox (measured), where .git is read-only, so no worktree can be added from there. */
export const insideSandbox = (env: Env) => Boolean(env.CODEX_SANDBOX);

export const codex: CliProfile = {
  binary: "codex",
  apps: ["codex"],
  nativeSpawnTools: [],
  // codex has no system-prompt file flag; its developer_instructions key takes text, so the brief names the file instead.
  carriesPersona: false,
  launch(seat, o) {
    // Measured with `codex sandbox`: codex keeps a worktree's own git dir read-only unless it is a root itself, and a commit
    // also writes the shared objects, refs and logs.
    const git = o.git ? [o.git.gitdir, ...["objects", "refs", "logs"].map((d) => join(o.git!.common, d))] : [];
    const roots = [o.dir, ...(o.templates ? [o.templates] : []), ...git];
    return [
      "codex",
      "--no-daemon",
      ...(seat.model ? ["-m", seat.model] : []),
      ...(seat.effort ? ["-c", `${EFFORT_KEY}="${seat.effort}"`] : []),
      "-a", "never",
      // Measured: read-only ignores writable roots, so a readonly child works in a sandbox rooted at its state dir, which
      // leaves the project read-only and still lets it write report.md.
      ...(o.readonly ? ["-s", "workspace-write", "-C", o.dir]
        : o.approvals === "full" ? ["-s", "danger-full-access"]
        : ["-s", "workspace-write", "-c", `sandbox_workspace_write.writable_roots=${JSON.stringify(roots)}`,
          // Measured: a workspace-write sandbox reaches hc only with network access, which only a spawning child needs.
          ...(o.maySpawn ? ["-c", "sandbox_workspace_write.network_access=true"] : [])]),
    ];
  },
  refuse: (o) => o.git?.signs && o.approvals !== "full" && !o.readonly
    ? "this repository signs its commits (commit.gpgsign) and codex's sandbox cannot reach the signing agent (measured), so the child could not commit"
    : null,
  parse(argv) {
    const configs = argv.flatMap((w, i) => (w === "-c" || w === "--config") && argv[i + 1] ? [argv[i + 1]!] : w.startsWith("--config=") ? [w.slice(9)] : []);
    const fromConfig = (key: string) => configs.findLast((c) => c.startsWith(`${key}=`))?.slice(key.length + 1).replace(/^"(.*)"$/, "$1") ?? null;
    return { model: flagValue(argv, ["-m", "--model"]) ?? fromConfig("model"), effort: asLevel(fromConfig(EFFORT_KEY), LEVELS) };
  },
  efforts: () => LEVELS,
  family: () => "openai",
  // codex has no model-listing command, so doctor reports its seats as unverifiable.
  catalog: async () => new Map(),
  // Codex files sessions by date, not by cwd, so the folder is the same for every cwd.
  transcripts: () => join(homedir(), ".codex", "sessions") as AbsPath,
  get skills() { return [join(homedir(), ".codex", "skills") as AbsPath]; },
  get rules() { return join(homedir(), ".codex", "AGENTS.md") as AbsPath; },
  invoke: (skill) => `$${skill}`,
};
