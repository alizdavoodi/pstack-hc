import { homedir } from "node:os";
import { join } from "node:path";
import type { AbsPath } from "../config.ts";
import type { Level } from "../roles.ts";
import type { CliProfile } from "./index.ts";
import { asLevel, flagValue } from "./pi.ts";

// `claude --help`: --effort takes low, medium, high, xhigh, max.
const LEVELS: readonly Level[] = ["low", "medium", "high", "xhigh", "max"];

export const claude: CliProfile = {
  binary: "claude",
  apps: ["claude-code"],
  nativeSpawnTools: ["Agent", "Task"],
  carriesPersona: true,
  launch(seat, o) {
    const denied = ["Agent", ...(o.readonly ? ["Edit", "Write", "NotebookEdit"] : [])];
    return [
      "claude",
      ...(seat.model ? ["--model", seat.model] : []),
      ...(seat.effort ? ["--effort", seat.effort] : []),
      ...(o.persona ? ["--append-system-prompt-file", o.persona] : []),
      // Its brief and report (the state dir) and the pstack tree it reads live outside the project, where auto mode may otherwise prompt.
      // Variadic, like the next one.
      "--add-dir", o.dir, o.tree,
      "--permission-mode", o.approvals === "full" ? "bypassPermissions" : "auto",
      // The flag is variadic, so it must not be followed by a bare word; a flag or the end of argv stops it.
      "--disallowedTools", denied.join(","),
      // Readonly: Claude Code's own Bash sandbox, because without Edit and Write a shell command could still write the project.
      // allowWrite alone left the cwd writable, so denyWrite names it; allowUnsandboxedCommands: false removes the escape hatch.
      // Measured with real haiku children in both permission modes: the project write was refused, and the report write and
      // `pstack-hc done` still ran. A JSON string survives the launch line's `sh -c` quoting, so no settings file is needed.
      ...(o.readonly ? ["--settings", JSON.stringify({ sandbox: { enabled: true, allowUnsandboxedCommands: false, filesystem: { allowWrite: [o.dir], denyWrite: [o.cwd] } } })] : []),
    ];
  },
  refuse: (o) => o.blind ? "cannot carry a blind test writer: its read confinement is not measured" : null,
  // A new git root asks once, before the first turn; hc reports `kind: permission`, msg "trust this folder". The first
  // option is "No, exit", so `enter` alone ends the child and `down` reaches "Yes, I trust this folder" (measured, 2.1.327).
  // The add-dir dialog, which a brief outside the cwd raises, reads its first option "No, start without it"; the same
  // single-call `down enter` clears it (measured, 2.1.345).
  trust: { msg: "trust this folder", keys: ["down", "enter"] },
  parse: (argv) => ({ model: flagValue(argv, ["--model"]), effort: asLevel(flagValue(argv, ["--effort"]), LEVELS) }),
  // shortcut: one ladder for every model; doctor's catalog would refine it per model once one exists.
  efforts: () => LEVELS,
  family: () => "anthropic",
  // claude has no model-listing command, so doctor reports its seats as unverifiable.
  catalog: async () => new Map(),
  // Claude Code names a project folder after the cwd with every non-alphanumeric character turned into "-".
  transcripts: (cwd) => join(homedir(), ".claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-")) as AbsPath,
  get skills() { return [join(homedir(), ".claude", "skills") as AbsPath]; },
  get rules() { return join(homedir(), ".claude", "rules") as AbsPath; },
  invoke: (skill) => `/${skill}`,
};
