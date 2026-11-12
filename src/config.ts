import { isAbsolute, join } from "node:path";
import { homedir } from "node:os";
import { parseRole, parseSeat, roleKind } from "./roles.ts";
import type { Budget, RoleName, RolesFile, Seat } from "./roles.ts";

export type AbsPath = string & { readonly __abs: unique symbol };
export type Env = Readonly<Record<string, string | undefined>>;

/** What a command hands main.ts to print. code 0 prints `text` to stdout, code 1 to stderr. */
export type Outcome = { text: string; code: 0 | 1 };

export type Lifecycle = "remove" | "retain";
export type Config = {
  budget: Budget; approvals: "auto" | "full"; onDone: Lifecycle;
  onDoneByRole: ReadonlyMap<RoleName, Lifecycle>; roles: ReadonlyMap<RoleName, readonly Seat[]>;
  blind: { piExtensions: readonly AbsPath[] };
};

/** Set by the Nix wrapper to `$out/share/pstack-hc`, which holds `pstack/` (with `roles.json`) and `port/`. */
export const TREE_ENV = "PSTACK_HC_TREE";

/** Where the executable finds its data. `pstack` is null when run from source, where no tree was generated. */
export type Locations = { pstack: AbsPath | null; rolesJson: AbsPath | null; port: AbsPath };

export function parseAbsPath(s: string): AbsPath {
  if (!isAbsolute(s)) throw new Error(`not an absolute path: ${s}`);
  return s as AbsPath;
}

export function locate(env: Env): Locations {
  const tree = env[TREE_ENV];
  if (!tree) return { pstack: null, rolesJson: null, port: parseAbsPath(join(import.meta.dir, "..", "port")) };
  const root = parseAbsPath(tree);
  return {
    pstack: parseAbsPath(join(root, "pstack")),
    rolesJson: parseAbsPath(join(root, "pstack", "roles.json")),
    port: parseAbsPath(join(root, "port")),
  };
}

/** `${XDG_CONFIG_HOME:-~/.config}/pstack-hc/config.toml`. */
export function configPath(env: Env): AbsPath {
  const base = env.XDG_CONFIG_HOME || (env.HOME && join(env.HOME, ".config"));
  if (!base) throw new Error("neither XDG_CONFIG_HOME nor HOME is set");
  return parseAbsPath(join(base, "pstack-hc", "config.toml"));
}

const BUDGETS: readonly Budget[] = ["unlimited", "large", "medium", "small"];
const APPROVALS: readonly Config["approvals"][] = ["auto", "full"];
const LIFECYCLES: readonly Lifecycle[] = ["remove", "retain"];
const TOP_KEYS = ["budget", "approvals", "on_done", "on_done_by_role", "roles", "blind"];

/** Every problem becomes one line naming its key; all of them are thrown together. */
export function parseConfig(toml: string, rf: RolesFile): Config {
  let raw: Record<string, unknown>;
  try { raw = Bun.TOML.parse(toml) as Record<string, unknown>; }
  catch (e) { throw new Error(`config.toml: ${(e as Error).message}`); }
  const errors: string[] = [];
  const oneOf = <T extends string>(key: string, allowed: readonly T[], dflt: T, v: unknown = raw[key]): T => {
    if (v === undefined) return dflt;
    if (typeof v === "string" && (allowed as readonly string[]).includes(v)) return v as T;
    errors.push(`${key}: ${JSON.stringify(v)} is not one of ${allowed.join(" | ")}`);
    return dflt;
  };
  const table = (key: string): Record<string, unknown> => {
    const v = raw[key] ?? {};
    if (typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
    errors.push(`${key}: must be a table`);
    return {};
  };
  const role = (key: string, name: string): RoleName | null => {
    try { return parseRole(name, rf); } catch (e) { errors.push(`${key}: ${(e as Error).message}`); return null; }
  };

  for (const k of Object.keys(raw)) if (!TOP_KEYS.includes(k)) errors.push(`${k}: unknown key`);
  const budget = oneOf("budget", BUDGETS, "large");
  const approvals = oneOf("approvals", APPROVALS, "auto");
  const onDone = oneOf("on_done", LIFECYCLES, "retain");
  const blind = table("blind");
  for (const k of Object.keys(blind)) if (k !== "pi_extensions") errors.push(`blind.${k}: unknown key`);
  const extensions = blind.pi_extensions ?? [];
  const piExtensions: AbsPath[] = [];
  if (!Array.isArray(extensions)) errors.push("blind.pi_extensions: want a path array");
  else for (const p of extensions) {
    const expanded = typeof p === "string" && p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
    if (typeof expanded !== "string" || !isAbsolute(expanded) || /[\x00-\x1f]/.test(expanded)) errors.push("blind.pi_extensions: want absolute paths or ~/paths");
    else piExtensions.push(parseAbsPath(expanded));
  }

  const onDoneByRole = new Map<RoleName, Lifecycle>();
  for (const [k, v] of Object.entries(table("on_done_by_role"))) {
    const key = `on_done_by_role."${k}"`;
    const r = role(key, k);
    const l = oneOf(key, LIFECYCLES, "retain", v);
    if (r) onDoneByRole.set(r, l);
  }

  const roles = new Map<RoleName, readonly Seat[]>();
  for (const [k, v] of Object.entries(table("roles"))) {
    const key = `roles."${k}"`;
    const r = role(key, k);
    const list = typeof v === "string" ? [v] : Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string") ? v as string[] : null;
    if (!list) { errors.push(`${key}: want a seat string or a non-empty list of them`); continue; }
    if (r && Array.isArray(v) && v.length > 1 && roleKind(r, rf) === "single") { errors.push(`${key}: a single role takes one seat, not a list`); continue; }
    const seats: Seat[] = [];
    for (const s of list) {
      try { seats.push(parseSeat(s)); } catch (e) { errors.push(`${key}: ${(e as Error).message}`); }
    }
    if (r && seats.length === list.length) roles.set(r, seats);
  }

  if (errors.length) throw new Error(errors.join("\n"));
  return { budget, approvals, onDone, onDoneByRole, roles, blind: { piExtensions } };
}

export async function loadConfig(env: Env, rf: RolesFile): Promise<Config> {
  const path = configPath(env);
  const file = Bun.file(path);
  if (!(await file.exists())) throw new Error(`no config at ${path}; run pstack-hc setup`);
  try { return parseConfig(await file.text(), rf); }
  catch (e) { throw new Error(`${path}:\n${(e as Error).message}`); }
}

/** `--retain`/`--remove` on the spawn, then `on_done_by_role`, then `on_done` (itself `retain` when absent). */
export function lifecycleFor(cfg: Config, role: RoleName, flag: Lifecycle | null): Lifecycle {
  return flag ?? cfg.onDoneByRole.get(role) ?? cfg.onDone;
}
