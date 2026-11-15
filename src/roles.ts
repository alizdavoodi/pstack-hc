import { PROFILES } from "./cli/index.ts";
import type { Config } from "./config.ts";

export const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type Level = (typeof LEVELS)[number];
export type Budget = "unlimited" | "large" | "medium" | "small"; // -> max | xhigh | high | medium
export type CliName = keyof typeof PROFILES; // derived, never listed twice
export type RoleName = string & { readonly __role: unique symbol }; // only parseRole() makes one
export type RoleKind = "single" | "panel" | "pool" | "chain"; // pool: pick one. chain: fallback, never spawned.
export type Seat = { kind: "inherit" } | { kind: "model"; cli: CliName; model: string; effort?: Level };
/** The levels a model really offers, or null when unknown so the profile's efforts() applies. */
export type Offered = (cli: CliName, model: string | null) => readonly Level[] | null;

/** Everything decided. null means "pass no flag". */
export type ResolvedSeat = {
  cli: CliName; model: string | null; effort: Level | null; family: string | null;
  via: "role" | "seat-flag" | "pool-pick" | "unlike" | "fallback";
  pinned: boolean; // the written seat named an effort, so --effort moves nothing
};

/** The level a budget gives a seat that names none (`target()` in the design). */
export const BUDGET_LEVEL:Readonly<Record<Budget, Level>> = { unlimited: "max", large: "xhigh", medium: "high", small: "medium" };

/** Roles upstream spawns with no role line. "fallback" is a chain: tried in order, never spawned by name. */
export const PORT_ROLES = {
  general: "single", fast: "single", fallback: "chain", "test writer": "single", "test deduplicator": "single",
} as const satisfies Record<string, RoleKind>;

/** The generated `roles.json`, emitted by generate.mjs from upstream setup-pstack step 5. */
export type RolesFile = {
  roles: readonly { name: string; kind: Exclude<RoleKind, "chain">; default: string }[];
};

/** `--effort ±N` steps the ladder; `--effort LEVEL` names a level. */
export type EffortFlag = { step: number } | { level: Level };

/** What resolve() needs from the calling terminal for `inherit-parent`. */
export type ParentSeat = { cli: CliName | null; argv: readonly string[] };

export const isLevel = (s: string): s is Level => (LEVELS as readonly string[]).includes(s);
const rank = (l: Level) => LEVELS.indexOf(l);
const isCli = (s: string): s is CliName => Object.hasOwn(PROFILES, s);

export function parseRolesFile(json: unknown): RolesFile {
  const roles = (json as { roles?: unknown } | null)?.roles;
  if (!Array.isArray(roles)) throw new Error("roles.json: no roles array");
  for (const r of roles) {
    const ok = typeof r?.name === "string" && ["single", "panel", "pool"].includes(r?.kind) && typeof r?.default === "string";
    if (!ok) throw new Error(`roles.json: malformed role ${JSON.stringify(r)}`);
  }
  return { roles };
}

/** Accepts upstream roles from roles.json plus PORT_ROLES. */
export function parseRole(s: string, rf: RolesFile): RoleName {
  if (Object.hasOwn(PORT_ROLES, s) || rf.roles.some((r) => r.name === s)) return s as RoleName;
  throw new Error(`unknown role "${s}"`);
}

export function roleKind(role: RoleName, rf: RolesFile): RoleKind {
  if (Object.hasOwn(PORT_ROLES, role)) return PORT_ROLES[role as keyof typeof PORT_ROLES];
  const r = rf.roles.find((x) => x.name === role);
  if (!r) throw new Error(`unknown role "${role}"`);
  return r.kind;
}

/** "<cli>:<model> [effort]" or "inherit-parent". */
export function parseSeat(s: string): Seat {
  const t = s.trim();
  if (t === "inherit-parent") return { kind: "inherit" };
  const m = /^([a-z]+):([^\s-]\S*)(?:\s+(\S+))?$/.exec(t); // a model starting with "-" would read as a flag on the launch line
  if (!m) throw new Error(`malformed seat "${s}": want "<cli>:<model> [effort]" or "inherit-parent"`);
  const [, cli = "", model = "", effort] = m;
  if (!isCli(cli)) throw new Error(`malformed seat "${s}": unknown cli "${cli}" (${Object.keys(PROFILES).join(" | ")})`);
  if (effort === undefined) return { kind: "model", cli, model };
  if (!isLevel(effort)) throw new Error(`malformed seat "${s}": unknown effort "${effort}" (${LEVELS.join(" | ")})`);
  return { kind: "model", cli, model, effort };
}

export function step(level: Level, effort: EffortFlag | null): Level {
  if (!effort) return level;
  if ("level" in effort) return effort.level;
  return LEVELS[Math.min(LEVELS.length - 1, Math.max(0, rank(level) + effort.step))]!;
}

/** The closest level the model offers, never above `want` when one at or below exists. */
export function nearest(offered: readonly Level[], want: Level): Level | null {
  return LEVELS.slice(0, rank(want) + 1).findLast((l) => offered.includes(l)) ?? LEVELS.find((l) => offered.includes(l)) ?? null;
}

/** Words of a terminal's argv. hc records a template launch as `sh -c "<line>"`; leading `NAME=value` words are env. */
export function launchWords(argv: readonly string[]): string[] {
  const words = argv[0] === "sh" && argv[1] === "-c" && argv[2] !== undefined ? shellWords(argv[2]) : [...argv];
  const i = words.findIndex((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
  return i < 0 ? [] : words.slice(i);
}

// shortcut: quotes and backslashes only, no $-expansion; enough for lines the port and a person type.
function shellWords(line: string): string[] {
  const out: string[] = [];
  let cur: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === "'") { const j = line.indexOf("'", i + 1); cur = (cur ?? "") + line.slice(i + 1, j < 0 ? line.length : j); i = j < 0 ? line.length : j; }
    else if (c === '"') {
      cur ??= "";
      for (i++; i < line.length && line[i] !== '"'; i++) cur += line[i] === "\\" && /["\\$`]/.test(line[i + 1] ?? "") ? line[++i] : line[i];
    } else if (c === "\\") cur = (cur ?? "") + (line[++i] ?? "");
    else if (/\s/.test(c)) { if (cur !== null) out.push(cur); cur = null; }
    else cur = (cur ?? "") + c;
  }
  if (cur !== null) out.push(cur);
  return out;
}

/** Seats for one spawn: one per panel seat, one for single or pool. `avoid` is a family to steer away from.
 * A chain role resolves to its seats in order, for the fallback in `wait`; spawning one is the caller's refusal. */
export function resolve(
  role: RoleName,
  kind: RoleKind,
  flags: { seat: string | null; unlike: boolean; effort: EffortFlag | null },
  cfg: Config,
  parent: ParentSeat,
  avoid: string | null,
  offered?: Offered,
): readonly ResolvedSeat[] {
  const at = (r: string) => cfg.roles.get(r as RoleName);
  const via: ResolvedSeat["via"] = kind === "chain" ? "fallback" : flags.seat ? "seat-flag" : "role";
  const written = flags.seat ? [parseSeat(flags.seat)] : at(role) ?? at("general") ?? [{ kind: "inherit" } as const];
  const one = (s: Seat, v: ResolvedSeat["via"]): ResolvedSeat => {
    if (s.kind === "inherit") {
      if (!parent.cli) throw new Error("cannot tell which CLI you are; name a seat");
      const p = PROFILES[parent.cli];
      const own = p.parse(launchWords(parent.argv));
      const levels = offered?.(parent.cli, own.model) ?? p.efforts(own.model);
      // The parent's own effort, or none so the CLI keeps its default; --effort steps from the budget when it has none.
      const want = flags.effort ? step(own.effort ?? BUDGET_LEVEL[cfg.budget], flags.effort) : own.effort;
      return { cli: parent.cli, model: own.model, effort: want && nearest(levels, want), family: p.family(own.model), via: v, pinned: false };
    }
    const p = PROFILES[s.cli];
    const levels = offered?.(s.cli, s.model) ?? p.efforts(s.model);
    const effort = nearest(levels, s.effort ?? step(BUDGET_LEVEL[cfg.budget], flags.effort));
    return { cli: s.cli, model: s.model, effort, family: p.family(s.model), via: v, pinned: s.effort !== undefined };
  };
  if (kind !== "pool" && !flags.unlike) return written.map((s) => one(s, via));
  const pool = [...written.map((s) => one(s, via)), ...(flags.unlike ? (at("fallback") ?? []).map((s) => one(s, "fallback")) : [])];
  const pick = pool.find((s) => s.family !== avoid) ?? pool[0]!;
  return [{ ...pick, via: flags.unlike ? "unlike" : flags.seat ? "seat-flag" : "pool-pick" }];
}
