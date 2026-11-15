import { homedir } from "node:os";
import { join } from "node:path";
import type { AbsPath } from "../config.ts";
import type { Level } from "../roles.ts";
import type { CliProfile } from "./index.ts";
import { asLevel, familyOf, output, PI_LEVELS } from "./pi.ts";

type Rule = { readonly action: string; readonly resource: "*"; readonly effect: "deny" };

const deny = (action: string): Rule => ({ action, resource: "*", effect: "deny" });

// opencode names reasoning effort a "variant", and calls "no reasoning" `none`. One mapping, both directions.
const variantOf = (e: Level): string => (e === "off" ? "none" : e);
const levelOf = (v: string): Level | null => asLevel(v === "none" ? "off" : v, PI_LEVELS);

/** `opencode api get /api/model`: `{ data: [{ id, providerID, variants: [{ id }] }] }`. Variants differ per model. */
export function parseOpencodeModels(json: string): Map<string, readonly Level[]> {
  const data = (JSON.parse(json) as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) throw new Error("opencode api get /api/model: no data array");
  return new Map(data.flatMap((m: { id?: unknown; providerID?: unknown; variants?: unknown }) =>
    typeof m.id === "string" && typeof m.providerID === "string"
      ? [[`${m.providerID}/${m.id}`, Array.isArray(m.variants)
          ? m.variants.flatMap((v) => (typeof v?.id === "string" ? levelOf(v.id) ?? [] : []))
          : []] as const]
      : []));
}

export const opencode: CliProfile = {
  binary: "opencode",
  apps: ["opencode"],
  nativeSpawnTools: ["subagent"],
  carriesPersona: true,
  launch(seat, o) {
    const permissions: readonly Rule[] = [deny("subagent"), ...(o.readonly ? [deny("edit")] : [])];
    const config = {
      // Measured: overriding `build` keeps opencode's own default agent instead of defining a new one.
      agents: { build: {
        // opencode names a variant only on a model, so an effort without one is left out. Its TUI saves the variant a person
        // last picked per model under XDG_STATE_HOME and applies that entry before this one, so the launch below moves it.
        ...(seat.model === null ? {} : { model: seat.effort === null ? seat.model : `${seat.model}#${variantOf(seat.effort)}` }),
        permissions,
      } },
      default_agent: "build",
      ...(o.persona === null ? {} : { instructions: [o.persona] }),
    };
    // `env` comes first because hc shell-quotes each word, so a leading `NAME=value` word would run as a command.
    // `--standalone` gives the child a private server, so this config applies to it and not to a shared background service.
    // A state folder nothing has written to holds no saved variant, so the seat's `#variant` stands; HC_SOCKET keeps `hc` in
    // that child on this core, which the moved folder would otherwise hide. With no socket the line stays as it was, and the
    // operator's saved variant still wins (DESIGN.md Tradeoffs).
    return [
      "env", `OPENCODE_CONFIG_CONTENT=${JSON.stringify(config)}`,
      ...(o.hcSocket === undefined ? [] : [`XDG_STATE_HOME=${join(o.dir, "xdg-state")}`, `HC_SOCKET=${o.hcSocket}`]),
      "opencode", "--standalone",
      ...(o.approvals === "full" ? ["--auto"] : []),
    ];
  },
  refuse: (o) => o.blind ? "cannot carry a blind test writer: its read confinement is not measured" : null,
  parse(argv) {
    const word = argv.findLast((w) => w.startsWith("OPENCODE_CONFIG_CONTENT="));
    if (word === undefined) return { model: null, effort: null };
    let model: unknown;
    try {
      model = (JSON.parse(word.slice("OPENCODE_CONFIG_CONTENT=".length)) as { agents?: { build?: { model?: unknown } } } | null)
        ?.agents?.build?.model;
    } catch {
      return { model: null, effort: null };
    }
    if (typeof model !== "string") return { model: null, effort: null };
    const hash = model.lastIndexOf("#");
    return hash < 0 ? { model, effort: null } : { model: model.slice(0, hash), effort: levelOf(model.slice(hash + 1)) };
  },
  efforts: () => PI_LEVELS,
  liveEfforts: true,
  family: familyOf,
  catalog: async (timeoutMs) => parseOpencodeModels(await output(["opencode", "api", "get", "/api/model"], timeoutMs)),
  // opencode keeps every session in one database, not in a folder named after the cwd.
  transcripts: () => join(homedir(), ".local", "share", "opencode") as AbsPath,
  get skills() { return [join(homedir(), ".agents", "skills"), join(homedir(), ".config", "opencode", "skills")] as AbsPath[]; },
  get rules() { return join(homedir(), ".config", "opencode", "AGENTS.md") as AbsPath; },
  invoke: (skill) => `@${skill}`,
};
