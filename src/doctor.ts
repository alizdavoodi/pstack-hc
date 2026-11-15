import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PROFILES, offeredFrom, type LaunchOptions } from "./cli/index.ts";
import { configPath, loadConfig, locate, type AbsPath, type Config, type Env, type Outcome } from "./config.ts";
import { hc, NotInHc, type HcTerminal } from "./hc.ts";
import { BUDGET_LEVEL, nearest, parseRole, parseRolesFile, parseSeat, PORT_ROLES, resolve, roleKind, type CliName, type Level, type Offered, type ParentSeat, type RoleName, type RolesFile, type Seat } from "./roles.ts";
import { cliOf } from "./where.ts";

type Catalog = ReadonlyMap<string, readonly Level[]>;
type Line = { level: "ok" | "warn" | "FAIL"; text: string };

const CLIS = Object.keys(PROFILES) as CliName[];

// DESIGN.md "The whole config file". setup drops each seat whose CLI or model this machine lacks.
const TEMPLATE = `# ~/.config/pstack-hc/config.toml. One file for every main CLI.
budget    = "large"    # effort for seats that name none: unlimited=max large=xhigh medium=high small=medium
approvals = "auto"     # nobody clicks for a child: auto | full. Under auto an omp child asks before each shell command
on_done   = "retain"   # a child's terminal once its result is collected: retain | remove

[on_done_by_role]                     # per-role override
"how explorer" = "remove"             # read-only explorers hold no state worth keeping

# A seat is "<cli>:<model> [effort]" or "inherit-parent".  cli: claude | codex | pi | omp | opencode
# A list is a panel (one child per seat). "arena cross-judge pool" is a pool (one seat is picked).
[roles]
"feature, refactoring"   = "inherit-parent"
"bug-fix"                = "inherit-parent"
"perf-issue"             = "inherit-parent"
"hillclimb"              = "inherit-parent"
"judgment and prose"     = "claude:opus xhigh"
"hardest tasks"          = "claude:opus xhigh"
"how explorer"           = "pi:openai-codex/gpt-6.1-sol high"
"how explainer"          = "claude:opus xhigh"
"why investigators"      = "inherit-parent"
"why synthesizer"        = "claude:opus xhigh"
"reflect tooling"        = "inherit-parent"
"reflect judgment, divergent, synthesizer" = "claude:opus xhigh"
"arena runners"          = ["claude:opus xhigh", "codex:gpt-6.1-sol xhigh"]
"arena cross-judge pool" = ["claude:opus xhigh", "codex:gpt-6.1-sol xhigh"]
"swarm workers"          = "inherit-parent"
"architect runners"      = ["claude:opus xhigh", "claude:fable xhigh"]
"interrogate reviewers"  = ["claude:opus xhigh", "codex:gpt-6.1-sol xhigh"]
# Port-owned roles: upstream spawns these with no role line.
general  = "inherit-parent"                               # a step that names no role
fast     = "claude:haiku low"                             # "a fast, cheap model"
fallback = ["codex:gpt-6.1-sol high", "inherit-parent"]   # tried in order when a seat's account or model fails
`;

/** The template with every seat `usable` rejects removed; a value left empty becomes `inherit-parent`. */
export function draftConfig(usable: (s: Seat) => boolean): string {
  const [head, roles = ""] = TEMPLATE.split("[roles]\n");
  return `${head}[roles]\n${roles.split("\n").map((line) => {
    const m = /^("[^"]+"|\w+)(\s*=\s*)(\[[^\]]*\]|"[^"]*")(.*)$/.exec(line);
    if (!m) return line;
    const written = JSON.parse(m[3]!) as string | string[];
    const kept = [...new Set([written].flat().filter((s) => usable(parseSeat(s))))];
    const value = kept.length === 0 ? `"inherit-parent"` : Array.isArray(written) ? `[${kept.map((s) => JSON.stringify(s)).join(", ")}]` : JSON.stringify(kept[0]);
    return `${m[1]}${m[2]}${value}${m[4]}`;
  }).join("\n")}`;
}

const seatText = (s: Seat) => (s.kind === "inherit" ? "inherit-parent" : `${s.cli}:${s.model}${s.effort ? ` ${s.effort}` : ""}`);

function found(env: Env): Map<CliName, string> {
  return new Map(CLIS.flatMap((c) => {
    const at = Bun.which(PROFILES[c].binary, { PATH: env.PATH ?? "" });
    return at ? [[c, at] as const] : [];
  }));
}

/** A CLI whose listing fails counts as one that cannot be verified, with the reason kept for doctor. */
async function catalogs(clis: Iterable<CliName>): Promise<Map<CliName, Catalog | Error>> {
  const out = new Map<CliName, Catalog | Error>();
  for (const c of clis) out.set(c, await PROFILES[c].catalog().catch((e: Error) => e));
  return out;
}

/** Writes the config from detected CLIs and models when absent; never overwrites. */
export async function setup(env: Env): Promise<Outcome> {
  const path = configPath(env);
  const refuse = { text: `pstack-hc setup: ${path} exists and was not changed. Edit it, then run pstack-hc doctor.`, code: 1 } as const;
  if (existsSync(path)) return refuse;
  const clis = found(env);
  const cats = await catalogs(clis.keys());
  const text = draftConfig((s) => {
    if (s.kind === "inherit") return true;
    const cat = cats.get(s.cli);
    return cat !== undefined && (cat instanceof Error || cat.size === 0 || cat.has(s.model));
  });
  mkdirSync(dirname(path), { recursive: true });
  try { writeFileSync(path, text, { flag: "wx" }); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "EEXIST") return refuse; throw e; }
  return { text: `wrote ${path} for ${[...clis.keys()].join(", ") || "no CLI on PATH"}. Next: pstack-hc doctor.`, code: 0 };
}

function hcLine(self: HcTerminal | Error): Line {
  if (!(self instanceof Error)) return { level: "ok", text: `hc: reachable; this is terminal ${self.address} running ${self.status?.app ?? "an unreported app"}` };
  if (self instanceof NotInHc) return { level: "FAIL", text: `hc: ${self.message}; start the main agent in an hc terminal` };
  return { level: "FAIL", text: `hc: unreachable: ${self.message.split("\n")[0]}` };
}

function seatLines(cfg: Config, clis: Map<CliName, string>, cats: Map<CliName, Catalog | Error>, child: LaunchOptions): Line[] {
  const byText = new Map<string, { seat: Seat & { kind: "model" }; roles: string[] }>();
  for (const [role, seats] of cfg.roles) for (const s of seats) {
    if (s.kind !== "model") continue;
    const e = byText.get(seatText(s)) ?? { seat: s, roles: [] };
    e.roles.push(role);
    byText.set(seatText(s), e);
  }
  return [...byText].map(([text, { seat, roles }]): Line => {
    const at = `seat "${text}" (${roles.join("; ")})`;
    if (!clis.has(seat.cli)) return { level: "FAIL", text: `${at}: ${seat.cli} is not on PATH` };
    const why = PROFILES[seat.cli].refuse(roles.includes("test writer") ? { ...child, blind: { capsule: child.cwd } } : child);
    if (why) return { level: "FAIL", text: `${at}: spawn refuses it: ${why}` };
    const cat = cats.get(seat.cli);
    if (cat === undefined || cat instanceof Error || cat.size === 0) {
      return { level: "warn", text: `${at}: cannot verify models for ${seat.cli}${cat instanceof Error ? ` (${cat.message})` : ""}` };
    }
    const levels = cat.get(seat.model);
    if (!levels) return { level: "FAIL", text: `${at}: ${seat.cli} lists no model "${seat.model}"` };
    // A live-efforts CLI is checked at the level the seat asks for: its written effort, or the budget's when it names none.
    const want = seat.effort ?? (PROFILES[seat.cli].liveEfforts ? BUDGET_LEVEL[cfg.budget] : null);
    if (want === null || levels.includes(want)) return { level: "ok", text: `${at}: listed by ${seat.cli}` };
    const clamped = nearest(levels, want);
    return { level: "warn", text: `${at}: the model offers ${levels.join(" | ") || "no effort"}; ${want} ${clamped === null ? "is left out" : `becomes ${clamped}`}` };
  });
}

const readJson = (path: string): unknown => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null);

/** Installs that put a second pstack in front of a CLI. doctor names them; removing them is the operator's call. */
function conflictLines(): Line[] {
  const claudeHome = dirname(PROFILES.claude.rules);
  const piHome = dirname(PROFILES.pi.rules);
  const hits: string[] = [];
  const problems: Line[] = [];
  const settings = (path: string, test: (j: Record<string, unknown>) => boolean) => {
    try { if (test((readJson(path) ?? {}) as Record<string, unknown>)) return true; }
    catch (e) { problems.push({ level: "warn", text: `conflicts: cannot read ${path}: ${(e as Error).message.split("\n")[0]}` }); }
    return false;
  };
  const claudeSettings = join(claudeHome, "settings.json");
  if (settings(claudeSettings, (j) => (j.enabledPlugins as Record<string, unknown> | undefined)?.["pstack@cursor-plugins"] === true)) {
    hits.push(`the upstream Claude plugin pstack@cursor-plugins is enabled in ${claudeSettings}`);
  }
  const piSettings = join(piHome, "settings.json");
  if (settings(piSettings, (j) => Array.isArray(j.packages) && j.packages.some((p) => /pstack-(pi|claude)/.test(JSON.stringify(p))))) {
    hits.push(`a pstack-pi package is installed in ${piSettings}`);
  }
  for (const rule of [join(PROFILES.claude.rules, "pstack-models.md"), join(piHome, "pstack-models.md")]) {
    if (existsSync(rule)) hits.push(`${rule} exists`);
  }
  const lines = hits.map((h): Line => ({ level: "FAIL", text: `conflict: ${h}` }));
  return [...problems, ...(lines.length ? lines : [{ level: "ok", text: "conflicts: none" } as Line])];
}

/** A name in a CLI's skill folder that is not a link into a pstack-hc tree shadows pstack's skill for that CLI. */
function collisionLines(tree: string): Line[] {
  const names = new Set(readdirSync(join(tree, "skills")));
  const folders = [...new Set(CLIS.flatMap((c) => PROFILES[c].skills.map(String)))];
  return folders.flatMap((folder): Line[] => {
    if (!existsSync(folder)) return [];
    const theirs = readdirSync(folder).filter((n) => {
      if (!names.has(n)) return false;
      const p = join(folder, n);
      // Any pstack-hc build counts as ours, so an older generation still linked by home-manager is not a collision.
      return !(lstatSync(p).isSymbolicLink() && existsSync(p) && realpathSync(p).includes("/share/pstack-hc/pstack/skills/"));
    }).sort();
    if (theirs.length === 0) return [{ level: "ok", text: `skills ${folder}: no name collides with pstack` }];
    return [{ level: "warn", text: `skills ${folder}: ${theirs.length} names are not pstack-hc's and shadow pstack's: ${theirs.join(", ")}` }];
  });
}

function roleTable(rf: RolesFile, cfg: Config, parent: ParentSeat, offered: Offered): string[] {
  const roles = [...rf.roles.map((r) => r.name), ...Object.keys(PORT_ROLES)].map((r) => parseRole(r, rf));
  const width = Math.max(...roles.map((r) => r.length));
  const shown = (role: RoleName, s: Seat) => {
    try {
      const [r] = resolve(role, "single", { seat: seatText(s), unlike: false, effort: null }, cfg, parent, null, offered);
      return `${r!.cli}:${r!.model ?? "(its default)"}${r!.effort ? ` ${r!.effort}` : ""}${s.kind === "inherit" ? " (inherit-parent)" : ""}`;
    } catch {
      return seatText(s);
    }
  };
  return roles.map((role) => {
    const own = cfg.roles.get(role);
    const seats = own ?? cfg.roles.get("general" as RoleName) ?? [{ kind: "inherit" } as const];
    return `  ${role.padEnd(width)}  ${roleKind(role, rf).padEnd(6)}  ${seats.map((s) => shown(role, s)).join(", ")}${own ? "" : "  (from general)"}`;
  });
}

/** Validates seats, hc reachability, conflicting installs and skill-name collisions; prints the resolved role table. Changes nothing. */
export async function doctor(env: Env): Promise<Outcome> {
  const self = await hc.self().catch((e: Error) => e);
  const clis = found(env);
  const lines: Line[] = [hcLine(self)];
  for (const c of CLIS) {
    const at = clis.get(c);
    lines.push(at ? { level: "ok", text: `cli ${c}: ${at}` } : { level: "warn", text: `cli ${c}: not on PATH` });
  }
  const loc = locate(env);
  let table: string[] = [];
  if (!loc.pstack || !loc.rolesJson) {
    lines.push({ level: "FAIL", text: "tree: no generated pstack tree (PSTACK_HC_TREE unset); seats, roles and collisions need the packaged pstack-hc" });
  } else {
    const rf = parseRolesFile(JSON.parse(readFileSync(loc.rolesJson, "utf8")));
    try {
      const cfg = await loadConfig(env, rf);
      const used = new Set([...cfg.roles.values()].flat().flatMap((s) => (s.kind === "model" && clis.has(s.cli) ? [s.cli] : [])));
      // An ordinary child: writable, no spawning, no worktree. A refusal that needs more than the config is spawn's to report.
      const cwd = process.cwd() as AbsPath;
      const child: LaunchOptions = { approvals: cfg.approvals, readonly: false, maySpawn: false, dir: cwd, cwd, tree: loc.pstack, templates: null, git: null, persona: null,
        blind: null, piExtensions: cfg.blind.piExtensions };
      const cats = await catalogs(used);
      lines.push(...seatLines(cfg, clis, cats, child));
      for (const ext of cfg.blind.piExtensions) lines.push({ level: existsSync(ext) ? "warn" : "FAIL", text: `blind provider extension (trusted code): ${ext}${existsSync(ext) ? "" : " is missing"}` });
      const parent: ParentSeat = self instanceof Error ? { cli: null, argv: [] } : { cli: cliOf(self), argv: self.argv };
      try {
        const writer = resolve(parseRole("test writer", rf), "single", { seat: null, unlike: false, effort: null }, cfg, parent, null)[0]!;
        const why = PROFILES[writer.cli].refuse({ ...child, blind: { capsule: cwd } });
        lines.push({ level: why ? "FAIL" : "ok", text: `test writer: ${writer.cli}${why ? `: spawn refuses it: ${why}` : " carries blind launches"}` });
      } catch (e) {
        lines.push({ level: "FAIL", text: `test writer: ${(e as Error).message}` });
      }
      table = [`roles (budget ${cfg.budget}, inherit-parent as ${parent.cli ?? "no calling CLI"}):`, ...roleTable(rf, cfg, parent, offeredFrom(cats))];
    } catch (e) {
      lines.push(...(e as Error).message.split("\n").map((t): Line => ({ level: "FAIL", text: `config: ${t}` })));
    }
  }
  lines.push(...conflictLines());
  if (loc.pstack) lines.push(...collisionLines(loc.pstack));
  const text = [...lines.map((l) => `${l.level.padEnd(4)}  ${l.text}`), ...table].join("\n");
  return { text, code: lines.some((l) => l.level === "FAIL") ? 1 : 0 };
}
