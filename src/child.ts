import { createHash, randomUUID } from "node:crypto";
import { appendFile, copyFile, link, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve as resolvePath } from "node:path";
import { insideSandbox } from "./cli/codex.ts";
import { PROFILES, offeredFrom } from "./cli/index.ts";
import type { CliProfile, LaunchOptions } from "./cli/index.ts";
import { lifecycleFor, loadConfig, locate, parseAbsPath } from "./config.ts";
import type { AbsPath, Config, Env, Lifecycle, Outcome } from "./config.ts";
import { hc, hcSocket, LAUNCH_WAIT_S, sessionKey, templateDir } from "./hc.ts";
import type { HcTerminal, Terminal } from "./hc.ts";
import { blockedEpisode, lastLine, observe, permissionAsk, VERDICTS } from "./observe.ts";
import type { ChildState, Verdict } from "./observe.ts";
import { launchWords, parseRole, parseRolesFile, resolve, roleKind } from "./roles.ts";
import type { CliName, EffortFlag, Level, Offered, ParentSeat, ResolvedSeat, RoleName, RolesFile } from "./roles.ts";
import type { CapsuleFile, RelPath, TestTask } from "./test-task.ts";
import { parseTestTask } from "./test-task.ts";

export type ChildName = string & { readonly __child: unique symbol }; // <slug>-<k>[r<attempt>]-<parentAddr>, <= 32 chars
export type Persona = "poteto-agent" | "comment-sicko";
export const MAX_DEPTH = 3;

export type Launch = {
  name: ChildName; role: RoleName; seat: ResolvedSeat; attempt: number; replaces: ChildName | null;
  argv: readonly string[]; // CliProfile.launch(). The template's command, run with launchEnv() in front.
  dir: AbsPath; cwd: AbsPath; // dir = the child's state dir
  bin: AbsPath; // the parent's own pstack-hc executable: a child runs the same build, and need not find it on PATH
  readonly: boolean; isolate: (GitRepo & { branch: string; base: string }) | null;
  persona: Persona | null;
  blind: { base: string; capsule: AbsPath; dest: RelPath } | null;
  maySpawn: boolean; depth: number; lifecycle: Lifecycle; parent: Terminal;
};

/** One read of a child's state dir. child.ts owns the layout; no other module names a file in it. */
export type ChildFiles = {
  doneRounds: number; collectedRounds: number; lastVerdict: Verdict | null;
  // The `hc run` result, stored at spawn. `sent` null: spawn stopped waiting and hc's own record carries the outcome.
  started: { terminal: Terminal; sent: boolean | null; turn: number } | null;
  launchFailed: string | null; // why spawn could not prepare or launch it
  launching: boolean; // no started record or failure yet, and spawn is young enough to still be launching it
  delivered: boolean;
  unstarted: ReadonlySet<number>; // turns at which a delivery was typed but started no turn
  nudgedTurn: number | null; // the child's turn when this round's nudge landed, or null when none has
  surfaced: ReadonlySet<string>; // blocked episodes already shown to the parent, as observe() keys them
  respawnedAs: ChildName | null;
  replaced: Replaced | null; // how the parent side left a replaced attempt, for the collect that prints its row
  told: ReadonlySet<string>; // news keys the main agent was pinged for, by the watcher only
};

/** Written by the watcher once a respawn it launched has a result, so a later collect prints the row wait prints inline. */
export type Replaced = { s: ChildState; end: string; failed: boolean; skipped: readonly string[]; tail: string };

/** The repository a worktree comes from. `signs` is its commit.gpgsign. */
export type GitRepo = { repo: AbsPath; common: AbsPath; signs: boolean };

/** Paths every launch of this agent grants, from the parent's environment. */
export type Grants = { tree: AbsPath; templates: AbsPath; hcSocket?: AbsPath };

/** `pstack-hc spawn` argv, parsed by main.ts. Domain checks (role, seat, persona, unlike) happen in plan(). */
export type SpawnFlags = {
  role: string;
  briefs: readonly string[]; // as typed; zero is refused
  subagentType: string | null;
  readonly: boolean;
  environment: "cloud" | null;
  cloudBaseBranch: string | null;
  effort: EffortFlag | null;
  seat: string | null;
  unlike: string | null; // "parent" or a child name
  name: string | null;
  maySpawn: boolean;
  lifecycle: Lifecycle | null; // --retain | --remove
};

/** `pstack-hc done` argv. */
export type DoneFlags = { status: Verdict | null };

/** What the parent writes once per child round into collected-<round>.json. */
export type Collected = { round: number; state: string; verdict: Verdict | null; report: AbsPath | null; lifecycle: Lifecycle; screenTail: string };

/** Parent-side markers written with O_EXCL. `turn` on a nudge is the child's turn when it was sent. */
export type Marker = { m: "delivered" } | { m: "unstarted"; turn: number } | { m: "surfaced"; episode: string } | { m: "nudged"; round: number; turn: number } | { m: "respawned-as"; name: ChildName } | { m: "told"; key: string };

/** A refusal the caller can fix: main prints it with exit 1. Anything else thrown is an internal failure. */
export class Refused extends Error {}

// State-dir layout. These are the only functions that name a file in a run dir or a child dir.
//
// Every sandboxed profile grants a child write access to its own state dir, so nothing the parent acts on may live there.
// What the parent trusts (the launch record, the readonly snapshot and its scratch index) lives in `<run>/.parent/<child>/`,
// which no profile grants: a child that could rewrite its launch record could steer the parent's git into a repo it chose.

/** `${XDG_STATE_HOME:-~/.local/state}/pstack-hc/runs/<sessionKey>/`, or the caller's own `sub/` when it is a child. */
export function runDir(env: Env, self: HcTerminal): AbsPath {
  if (env.PSTACK_HC_DIR) return parseAbsPath(join(env.PSTACK_HC_DIR, "sub"));
  const base = env.XDG_STATE_HOME || (env.HOME && join(env.HOME, ".local", "state"));
  if (!base) throw new Error("neither XDG_STATE_HOME nor HOME is set");
  return parseAbsPath(join(base, "pstack-hc", "runs", sessionKey(self)));
}

export const childDir = (run: AbsPath, name: ChildName): AbsPath => join(run, name) as AbsPath;
export const reportPath = (dir: AbsPath): AbsPath => join(dir, "report.md") as AbsPath;
export const collectedPath = (dir: AbsPath, round: number): AbsPath => join(dir, `collected-${round}.json`) as AbsPath;
const briefPath = (dir: AbsPath): AbsPath => join(dir, "brief.md") as AbsPath;
const writerBriefPath = (l: Launch): AbsPath => l.blind ? join(l.blind.capsule, ".pstack", "brief.md") as AbsPath : briefPath(l.dir);

/** The parent-owned twin of a child dir. A pure function of the child dir, so every reader keeps taking the child dir. */
const parentDir = (dir: AbsPath) => join(dirname(dir), ".parent", basename(dir));
export const launchPath = (dir: AbsPath) => join(parentDir(dir), "launch.json");

/** A launch with no record this long after its clock was last reset is dead: one preparation step plus spawn's wait on hc. */
const IN_FLIGHT_MS = (LAUNCH_WAIT_S + 30) * 1000;

/** Children of this run, in spawn order. */
export async function listChildren(run: AbsPath): Promise<readonly ChildName[]> {
  const entries = await readdir(join(run, ".parent"), { withFileTypes: true }).catch(() => []);
  const out: { name: ChildName; ms: number }[] = [];
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith(".")) continue; // a claim being assembled
    const s = await stat(launchPath(childDir(run, e.name as ChildName))).catch(() => null);
    if (s) out.push({ name: e.name as ChildName, ms: s.mtimeMs });
  }
  return out.sort((a, b) => a.ms - b.ms || a.name.localeCompare(b.name)).map((c) => c.name);
}

/** Every done marker in the run, as `<child>/done-<n>.json`. It only lists directories, so a caller can poll it. */
export async function doneMarkers(run: AbsPath): Promise<ReadonlySet<string>> {
  const kids = await readdir(run).catch(() => [] as string[]);
  const each = await Promise.all(kids.map(async (k) =>
    (await readdir(join(run, k)).catch(() => [] as string[])).filter((n) => /^done-\d+\.json$/.test(n)).map((n) => `${k}/${n}`)));
  return new Set(each.flat());
}

/** Trusted: only this module writes the record, and it lives where no child is granted write access. */
export async function readLaunch(dir: AbsPath): Promise<Launch> {
  const l = JSON.parse(await readFile(launchPath(dir), "utf8")) as Launch;
  return { ...l, blind: l.blind ?? null };
}

/** Milliseconds since the launch was planned. */
export async function ageMs(dir: AbsPath, now = Date.now()): Promise<number> {
  return now - (await stat(launchPath(dir))).mtimeMs;
}

/** The parent's brief, without the contract composeBrief put in front of it. */
export async function readTask(dir: AbsPath): Promise<string> {
  const l = await readLaunch(dir);
  if (l.blind) return readFile(join(dir, "test-task.json"), "utf8");
  const brief = await readFile(briefPath(dir), "utf8");
  const at = brief.indexOf(TASK_LINE);
  return at < 0 ? brief : brief.slice(at + TASK_LINE.length);
}

const roundOf = (names: readonly string[], re: RegExp) =>
  Math.max(0, ...names.map((n) => re.exec(n)).filter((m) => m !== null).map((m) => Number(m[1])));

export async function readChildFiles(dir: AbsPath, now = Date.now()): Promise<ChildFiles> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const doneRounds = roundOf(names, /^done-(\d+)\.json$/);
  const json = async (f: string) => JSON.parse(await readFile(join(dir, f), "utf8")) as Record<string, unknown>;
  const last = doneRounds > 0 ? await json(`done-${doneRounds}.json`) : null;
  const started = names.includes("started.json") ? (await json("started.json")) as ChildFiles["started"] : null;
  // The child can write this file, so anything but a bare child name is ignored rather than resolved as a path, and never
  // thrown, so a forged marker cannot crash its parent's wait either.
  const respawnedAs = names.includes("respawned-as")
    ? await readFile(join(dir, "respawned-as"), "utf8").then((s) => parseChildName(s.trim())).catch(() => null) : null;
  const launchFailed = names.includes("launch-failed") ? await readFile(join(dir, "launch-failed"), "utf8") : null;
  const clock = await stat(launchPath(dir)).then((s) => s.mtimeMs, () => 0);
  return {
    doneRounds,
    collectedRounds: roundOf(names, /^collected-(\d+)\.json$/),
    lastVerdict: last && VERDICTS.includes(last.verdict as Verdict) ? last.verdict as Verdict : null,
    started,
    launchFailed,
    launching: !started && launchFailed === null && now - clock < IN_FLIGHT_MS,
    delivered: names.includes("delivered"),
    unstarted: new Set(names.flatMap((n) => (n.startsWith("unstarted-") ? [Number(n.slice(10))] : []))),
    nudgedTurn: names.includes(`nudged-${doneRounds + 1}`) ? Number(await readFile(join(dir, `nudged-${doneRounds + 1}`), "utf8")) : null,
    surfaced: new Set(names.flatMap((n) => (n.startsWith("surfaced-") ? [n.slice(9)] : []))),
    respawnedAs,
    replaced: names.includes("replaced.json") ? (await json("replaced.json")) as Replaced : null,
    told: new Set(names.flatMap((n) => (n.startsWith("told-") ? [n.slice(5)] : []))),
  };
}

/** A dot name beside the target: readers of a state dir skip it, and link and rename stay on one filesystem. */
const tmpBeside = (path: string) => join(dirname(path), `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`);

/** Creates path with body unless it exists; false when it did. Readers see it absent or whole, because link(2) publishes a
 *  finished file and, unlike rename, fails with EEXIST, so the first writer still wins. */
async function createOnce(path: string, body: string): Promise<boolean> {
  const tmp = tmpBeside(path);
  await writeFile(tmp, body);
  try {
    await link(tmp, path);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw e;
  } finally {
    await rm(tmp, { force: true });
  }
}

/** Last writer wins; readers see the old file or the new one, never a partial one. */
async function replaceFile(path: string, body: string): Promise<void> {
  const tmp = tmpBeside(path);
  await writeFile(tmp, body);
  await rename(tmp, path);
}

/** False when the marker already existed, so each marker takes effect once even across crashes. */
export async function writeMarker(dir: AbsPath, marker: Marker): Promise<boolean> {
  const [file, body] =
    marker.m === "nudged" ? [`nudged-${marker.round}`, String(marker.turn)]
    : marker.m === "respawned-as" ? ["respawned-as", marker.name]
    : marker.m === "surfaced" ? [`surfaced-${marker.episode}`, ""]
    : marker.m === "told" ? [`told-${marker.key}`, ""]
    : marker.m === "unstarted" ? [`unstarted-${marker.turn}`, ""]
    : [marker.m, ""];
  return createOnce(join(dir, file), body);
}

const writeJson = (path: string, v: unknown) => replaceFile(path, JSON.stringify(v, null, 2) + "\n");

/** Takes the child's name: its parent-owned dir appears whole, with launch.json in it, or not at all. False when the name
 *  is already a child's, so two spawns or two waits can never share one. A winning claim always has its child dir. */
export async function claim(run: AbsPath, l: Launch): Promise<boolean> {
  const owned = join(run, ".parent");
  await mkdir(owned, { recursive: true });
  const tmp = await mkdtemp(join(owned, ".claim-"));
  try {
    await writeFile(join(tmp, "launch.json"), JSON.stringify(l, null, 2) + "\n");
    // Before the rename, so a reader that finds the record finds the child dir too.
    await mkdir(l.dir, { recursive: true });
    // A child dir that already holds files belongs to an earlier claim of this name, possibly one without a record here,
    // and reusing it would hand the new child that claim's done markers and report.
    if ((await readdir(l.dir)).length) return false;
    // rename(2) of a directory fails when the target is a non-empty directory, which every claimed one is.
    await rename(tmp, parentDir(l.dir));
    return true;
  } catch (e) {
    if (["EEXIST", "ENOTEMPTY"].includes((e as NodeJS.ErrnoException).code ?? "")) return false;
    throw e;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

export const writeReplaced = (dir: AbsPath, r: Replaced) => writeJson(join(dir, "replaced.json"), r);

/** Written last, so a crash before it leaves the round uncollected. */
export function writeCollected(dir: AbsPath, c: Collected): Promise<void> {
  return writeJson(collectedPath(dir, c.round), c);
}

const recordDone = (dir: AbsPath, round: number, verdict: Verdict) =>
  createOnce(join(dir, `done-${round}.json`), JSON.stringify({ round, verdict, ms: Date.now() }) + "\n");

const lastReportMarker = async (dir: AbsPath, f: ChildFiles) => {
  const mtime = (name: string) => stat(join(dir, name)).then((s) => s.mtimeMs, () => 0);
  return Math.max(await mtime(`done-${f.doneRounds}.json`), await mtime(`collected-${f.collectedRounds}.json`));
};

/** Both hands can publish the same round. No extra completion state or second collection path. A later round needs a
 *  report written after the last round's marker, so a turn that leaves the report alone is no round. */
export async function completeBlind(l: Launch, t: HcTerminal | null, f: ChildFiles): Promise<ChildFiles> {
  if (!l.blind || f.doneRounds > f.collectedRounds || observe(l, t, f, "", reportPath(l.dir)).s !== "stalled") return f;
  const meta = join(l.blind.capsule, ".pstack");
  if (!(await lstat(meta).catch(() => null))?.isDirectory()) return f;
  const report = join(meta, "report.md");
  const s = await lstat(report).catch(() => null);
  if (!s?.isFile() || s.mtimeMs <= await lastReportMarker(l.dir, f) || !(await readFile(report, "utf8").catch(() => "")).trim()) return f;
  await recordDone(l.dir, Math.max(f.doneRounds, f.collectedRounds) + 1, "DONE");
  return readChildFiles(l.dir);
}

export type Sealed = { base: string; dest: RelPath; files: readonly { path: RelPath; sha256: string }[] };
export type SealResult = { folder: AbsPath; count: number; ignored: readonly string[] };

/** Walk without following symlinks, including a symlink that replaces an input directory. */
async function capsuleEntries(root: AbsPath, prefix = ""): Promise<Map<string, "file" | "other">> {
  const out = new Map<string, "file" | "other">();
  for (const e of await readdir(join(root, prefix), { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) for (const [p, kind] of await capsuleEntries(root, path)) out.set(p, kind);
    else out.set(path, e.isFile() ? "file" : "other");
  }
  return out;
}

/** The trusted input list is outside the writer's barrier. A changed capsule manifest cannot bless a new file. */
export async function sealBlind(l: Launch): Promise<SealResult | null> {
  if (!l.blind) return null;
  const { capsule, base, dest } = l.blind;
  const inputs = JSON.parse(await readFile(join(l.dir, "test-task.json"), "utf8")) as CapsuleInputs;
  const entries = await capsuleEntries(capsule);
  const ignored: string[] = [];
  const inputPaths = new Set(inputs.files.map((f) => String(f.path)));
  for (const file of inputs.files) {
    if (entries.get(file.path) !== "file") { ignored.push(`${file.path} (changed or deleted input)`); continue; }
    const bytes = await readFile(join(capsule, file.path));
    const blob = createHash(file.blob.length === 64 ? "sha256" : "sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    if (blob !== file.blob) ignored.push(`${file.path} (changed input)`);
  }
  const manifest = ".pstack/manifest.json";
  const expected = JSON.stringify({ base: inputs.base, dest: inputs.dest, files: inputs.files }, null, 2) + "\n";
  if (entries.get(manifest) !== "file" || await readFile(join(capsule, manifest), "utf8") !== expected)
    ignored.push(`${manifest} (changed or deleted manifest)`);
  if (entries.get(".pstack/report.md") !== "file") throw new Error("blind writer report disappeared before sealing");
  const folder = join(l.dir, "sealed") as AbsPath;
  // Built whole beside sealed/ and swapped in, so a test deleted since the last round leaves the seal too. A crash
  // between the renames leaves no sealed/ and no collected marker, so the next pass seals again.
  const next = tmpBeside(folder);
  const files: { path: RelPath; sha256: string }[] = [];
  for (const [path, kind] of [...entries].sort(([a], [b]) => a.localeCompare(b))) {
    if (inputPaths.has(path) || path.startsWith(".pstack/")) continue;
    if (kind !== "file" || !path.startsWith(dest + "/")) { ignored.push(path); continue; }
    const bytes = await readFile(join(capsule, path));
    const target = join(next, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
    files.push({ path: path as RelPath, sha256: createHash("sha256").update(bytes).digest("hex") });
  }
  await mkdir(next, { recursive: true });
  const old = tmpBeside(folder);
  await rename(folder, old).catch((e: NodeJS.ErrnoException) => { if (e.code !== "ENOENT") throw e; });
  await rename(next, folder);
  await rm(old, { recursive: true, force: true });
  await replaceFile(reportPath(l.dir), await readFile(join(capsule, ".pstack/report.md"), "utf8"));
  await writeJson(join(l.dir, "sealed.json"), { base, dest, files } satisfies Sealed);
  return { folder, count: files.length, ignored };
}

export function parseChildName(s: string): ChildName {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(s) || s.length > 32) throw new Refused(`not a child name: ${JSON.stringify(s)}`);
  return s as ChildName;
}

// git runs here and nowhere else in src/.
async function gitBytes(cwd: string, args: readonly string[], env: Record<string, string> = {}): Promise<Uint8Array> {
  const p = Bun.spawn(["git", ...args], { cwd, env: { ...process.env, ...env }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).bytes(), new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(`git ${args[0]}: ${err.trim() || `exit ${code}`}`);
  return out;
}

const git = async (cwd: string, args: readonly string[], env: Record<string, string> = {}) =>
  new TextDecoder().decode(await gitBytes(cwd, args, env)).trim();

export type CapsuleInputs = { repo: AbsPath; base: string; dest: RelPath; files: readonly CapsuleFile[] };

/** Resolve the revision and every curated path once, before claiming a child. */
export async function prepareCapsule(repo: AbsPath, task: TestTask): Promise<CapsuleInputs> {
  const base = await git(repo, ["rev-parse", "--verify", `${task.base}^{commit}`]);
  const entries = (await git(repo, ["ls-tree", "-rz", "--full-tree", base])).split("\0");
  const blobs = new Map(entries.flatMap((line) => {
    const m = /^(\d+) (\w+) ([a-f0-9]+)\t([\s\S]+)$/.exec(line);
    return m ? [[m[4]!, { mode: m[1]!, type: m[2]!, blob: m[3]! }] as const] : [];
  }));
  const files: CapsuleFile[] = [];
  const add = (path: RelPath, kind: CapsuleFile["kind"]) => {
    const entry = blobs.get(path);
    if (!entry || entry.type !== "blob") throw new Refused(`task.json: ${JSON.stringify(path)} is not a tracked blob at base`);
    if (!["100644", "100755"].includes(entry.mode)) throw new Refused(`task.json: ${JSON.stringify(path)} is a symlink at base`);
    // A git tree can contain a symlink ancestor even when the requested descendant is absent.
    if (!files.some((f) => f.path === path)) files.push({ path, kind, blob: entry.blob });
  };
  add(task.spec, "spec");
  for (const [key, kind] of [["declarations", "declaration"], ["examples", "example"], ["support", "support"], ["docs", "doc"]] as const)
    for (const path of task.context[key]) add(path, kind);
  for (const [path, entry] of blobs) {
    if ((path === task.dest || task.dest.startsWith(path + "/")) && entry.mode !== "040000")
      throw new Refused(`task.json: dest collides with a tracked file: ${JSON.stringify(path)}`);
  }
  return { repo, base, dest: task.dest, files };
}

/** Only committed bytes enter a capsule. State metadata stays outside it. */
export async function buildCapsule(capsule: AbsPath, input: CapsuleInputs): Promise<void> {
  await mkdir(join(capsule, ".pstack"), { recursive: true });
  for (const file of input.files) {
    const target = join(capsule, file.path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, await gitBytes(input.repo, ["cat-file", "blob", file.blob]), { flag: "wx" });
  }
  await mkdir(join(capsule, input.dest), { recursive: true });
  await writeJson(join(capsule, ".pstack", "manifest.json"), { base: input.base, dest: input.dest, files: input.files });
}

async function gitRepo(cwd: string): Promise<GitRepo | null> {
  const [repo, common] = await git(cwd, ["rev-parse", "--show-toplevel", "--git-common-dir"]).then((o) => o.split("\n"), () => []);
  if (!repo || !common) return null;
  const signs = (await git(repo, ["config", "--type=bool", "--get", "commit.gpgsign"]).catch(() => "")) === "true";
  return { repo: parseAbsPath(repo), common: parseAbsPath(resolvePath(cwd, common)), signs };
}

/** Uncommitted work in an isolated child's worktree: the parent decides instead of a retry overwriting it. */
export async function isDirty(cwd: AbsPath): Promise<boolean> {
  return (await git(cwd, ["status", "--porcelain"]).catch(() => "")) !== "";
}

/** The working tree as git sees it (tracked and untracked, ignores honored) as one tree id, or null outside a repository. */
async function treeId(cwd: AbsPath, scratch: string): Promise<string | null> {
  const index = await git(cwd, ["rev-parse", "--git-path", "index"]).catch(() => null);
  if (index === null) return null;
  // A copy of the real index keeps git's stat cache, so only changed files are hashed, and the real index is never touched.
  await copyFile(resolvePath(cwd, index), scratch).catch(() => undefined); // a repository with no commit has no index yet
  try {
    await git(cwd, ["add", "-A"], { GIT_INDEX_FILE: scratch });
    return await git(cwd, ["write-tree"], { GIT_INDEX_FILE: scratch });
  } finally {
    await rm(scratch, { force: true });
  }
}

// Parent-owned too: a child could otherwise forge its start tree, or symlink the scratch index so the copy clobbers a file.
const startTree = (dir: AbsPath) => join(parentDir(dir), "tree-at-start");
const scratchIndex = (dir: AbsPath) => join(parentDir(dir), "snapshot.index");

/** A readonly child is held to its word only by its CLI's tool limits, so its tree is recorded at spawn for wait to compare. */
async function snapshot(l: Launch): Promise<void> {
  const id = l.readonly ? await treeId(l.cwd, scratchIndex(l.dir)).catch(() => null) : null;
  if (id) await writeFile(startTree(l.dir), id);
}

/** True when a readonly child's working tree differs from its spawn snapshot. Anyone may have written it, not only the child. */
export async function treeChanged(l: Launch): Promise<boolean> {
  const before = await readFile(startTree(l.dir), "utf8").catch(() => null);
  if (!before) return false;
  const now = await treeId(l.cwd, scratchIndex(l.dir)).catch(() => null);
  return now !== null && now !== before.trim();
}

// Brief composition.

const TASK_LINE = "## Task\n";
const TAGS = ["persona-unloaded", "poteto-agent", "isolated", "shared", "readonly", "may-spawn", "no-spawn", "blind", "not-blind"] as const;

export function seatText(s: ResolvedSeat): string {
  return s.model ? `${s.cli}:${s.model}${s.effort ? ` ${s.effort}` : ""}` : `${s.cli} (inherit-parent)`;
}

/** The child's whole system prompt: a dedicated role's own file, else the persona's agent file; null when it has none. */
export function systemPrompt(l: Pick<Launch, "role" | "persona">, tree: AbsPath): AbsPath | null {
  const own = DEDICATED_ROLES[l.role]?.prompt;
  if (own) return join(tree, "..", "port", "agents", `${own}.md`) as AbsPath;
  return l.persona && join(tree, "agents", `${l.persona}.md`) as AbsPath;
}

/** Fills port/contract.md for one launch and appends the parent's brief verbatim. */
export function composeBrief(contract: string, l: Launch, pstack: AbsPath, task: string, approvals: string): string {
  const prompt = systemPrompt(l, pstack);
  const holds: Record<(typeof TAGS)[number], boolean> = {
    "persona-unloaded": prompt !== null && !PROFILES[l.seat.cli].carriesPersona, "poteto-agent": l.persona === "poteto-agent",
    isolated: l.isolate !== null, shared: l.isolate === null && !l.blind,
    readonly: l.readonly, "may-spawn": l.maySpawn, "no-spawn": !l.maySpawn,
    blind: l.blind !== null, "not-blind": l.blind === null,
  };
  const values: Record<string, string> = {
    child: l.name, role: l.role, seat: seatText(l.seat), parent: l.parent, depth: String(l.depth), max_depth: String(MAX_DEPTH),
    pstack, bin: l.bin, persona: prompt ?? "", cwd: l.cwd, branch: l.isolate?.branch ?? "", repo: l.isolate?.repo ?? "", report: reportPath(l.dir), approvals,
  };
  const lines = contract.split("\n").flatMap((line) => {
    const m = /^\[([a-z-]+)\] /.exec(line);
    if (!m) return [line];
    const tag = m[1] as (typeof TAGS)[number];
    if (!(tag in holds)) throw new Error(`port/contract.md: unknown tag [${tag}]`);
    return holds[tag] ? [line.slice(m[0].length)] : [];
  });
  const filled = lines.join("\n").replace(/\{\{([a-z_]+)\}\}/g, (all, k: string) => values[k] ?? all);
  const left = filled.match(/\{\{[^}]*\}\}/);
  if (left) throw new Error(`port/contract.md names ${left[0]}, which no launch value fills … fix the contract or values in composeBrief`);
  return filled.trimEnd() + "\n" + task;
}

// Planning.

/** Port roles that carry a fixed system prompt of their own, `port/agents/<prompt>.md`: the flags `plan` refuses for them, and
 *  whether they always get a worktree. The test writer's prompt is null here because its blind launch line carries it. */
const DEDICATED_ROLES: Readonly<Record<string, { prompt: string | null; refuses: readonly string[]; isolate: boolean }>> = {
  "test writer": { prompt: null, refuses: ["--environment cloud", "--readonly", "--may-spawn", "--subagent-type"], isolate: false },
  "test deduplicator": { prompt: "test-deduplicator", refuses: ["--readonly", "--may-spawn", "--subagent-type"], isolate: true },
};

export type PlanInput = {
  self: HcTerminal; role: RoleName; seats: readonly ResolvedSeat[]; briefs: readonly AbsPath[]; flags: SpawnFlags;
  cfg: Config; run: AbsPath; taken: ReadonlySet<string>; cwd: AbsPath; repo: GitRepo | null; bin: AbsPath; grants: Grants;
  gitReadonly: boolean; // the caller runs where .git cannot be written, such as inside codex's sandbox
  blind: Pick<CapsuleInputs, "base" | "dest"> | null;
};
export type Planned = { launch: Launch; brief: AbsPath };

/** Upstream passes `generalPurpose` for "no agent type"; it is no persona. */
export function parsePersona(s: string | null): Persona | null {
  if (s === null || s === "generalPurpose") return null;
  if (s === "poteto-agent" || s === "comment-sicko") return s;
  throw new Refused(`unknown --subagent-type ${s}: use poteto-agent, comment-sicko, or leave it out`);
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "child";

/** `<slug>-<k>[r<n>]-<parent>`, the slug cut so the whole name fits hc's 32 characters. */
export function childName(stem: string, k: number, attempt: number, parent: Terminal): ChildName {
  const tail = `-${k}${attempt > 1 ? `r${attempt - 1}` : ""}-${parent}`;
  const s = slug(stem).slice(0, Math.min(20, 32 - tail.length)).replace(/-+$/, "");
  if (!s) throw new Refused(`parent address ${parent} leaves no room for a child name`);
  return parseChildName(s + tail);
}

/** The variables the child's launch line sets: `pstack-hc done` and the contract read them. */
export const launchEnv = (l: Pick<Launch, "dir" | "bin" | "blind">): Readonly<Record<string, string>> =>
  ({ PSTACK_HC_DIR: l.dir, PSTACK_HC_BIN: l.bin, ...(l.blind ? { PSTACK_CAPSULE: l.blind.capsule } : {}) });

type ArgvInput = Pick<Launch, "name" | "role" | "readonly" | "maySpawn" | "dir" | "cwd" | "isolate" | "persona" | "blind">;
const launchOptions = (cfg: Config, l: ArgvInput, g: Grants): LaunchOptions => ({
  approvals: cfg.approvals, readonly: l.readonly, maySpawn: l.maySpawn, dir: l.dir, cwd: l.cwd, tree: g.tree,
  templates: l.maySpawn ? g.templates : null,
  // git names a worktree's own git dir after the worktree folder, which is the child name.
  git: l.isolate && { common: l.isolate.common, gitdir: join(l.isolate.common, "worktrees", l.name) as AbsPath, signs: l.isolate.signs },
  persona: systemPrompt(l, g.tree),
  blind: l.blind && { capsule: l.blind.capsule }, piExtensions: cfg.blind.piExtensions, hcSocket: g.hcSocket,
});

/** Why `seat` cannot carry this child's launch, as `<seat>: <why>`, or null. */
export function refusal(seat: ResolvedSeat, cfg: Config, l: ArgvInput, g: Grants): string | null {
  const why = PROFILES[seat.cli].refuse(launchOptions(cfg, l, g));
  return why && `${seatText(seat)}: ${why}`;
}

function launchArgv(seat: ResolvedSeat, cfg: Config, l: ArgvInput, g: Grants): readonly string[] {
  const why = refusal(seat, cfg, l, g);
  if (why) throw new Refused(`${why}. Name another --seat${l.isolate ? " or leave out --environment cloud" : ""}`);
  return PROFILES[seat.cli].launch(seat, launchOptions(cfg, l, g));
}

/** Pure. Every Launch decided before any side effect; throws Refused on depth, grant, brief or name problems. */
export function plan(p: PlanInput): readonly Planned[] {
  const { self, flags } = p;
  const dedicated = DEDICATED_ROLES[p.role];
  if (p.role === "test writer" && p.briefs.length !== 1) throw new Refused("test writer needs exactly one task.json file");
  if (dedicated) {
    // Each flag `plan` sees, and whether the caller gave it.
    const given: Record<string, boolean> = {
      "--environment cloud": flags.environment !== null, "--readonly": flags.readonly,
      "--may-spawn": flags.maySpawn, "--subagent-type": flags.subagentType !== null,
    };
    for (const flag of dedicated.refuses) if (given[flag]) throw new Refused(`${p.role} refuses ${flag}`);
  }
  if (p.role === "test writer" && !p.blind) throw new Refused("test writer needs a prepared task.json");
  if (p.briefs.length === 0) throw new Refused("name at least one brief file: write the brief to a file, then pass its path");
  const depth = Number(self.labels["pstack.depth"] ?? 0);
  if (depth >= MAX_DEPTH) throw new Refused(`you are at depth ${depth} of ${MAX_DEPTH}; subagents stop here. Do the work yourself`);
  if (depth > 0 && self.labels["pstack.may-spawn"] !== "1") throw new Refused("you may not start subagents. Do the work yourself");
  const persona = parsePersona(flags.subagentType);
  const maySpawn = (flags.maySpawn || persona !== null) && !flags.readonly && depth + 1 < MAX_DEPTH;
  // A dedicated role that always gets a worktree is held to the two checks `--environment cloud` gets.
  const worktree = flags.environment === "cloud" ? "--environment cloud" : dedicated?.isolate ? `${p.role}` : null;
  if (worktree && !p.repo) throw new Refused(`${worktree} needs a git repository; run spawn inside one`);
  if (worktree && p.gitReadonly) throw new Refused(`${worktree} writes .git, which your sandbox keeps read-only${worktree === "--environment cloud" ? ". Leave it out" : ". Run spawn outside the sandbox"}`);
  // Each reaches a git or hc argv as a word of its own, where a leading dash would read as an option.
  for (const [flag, v] of [["--cloud-base-branch", flags.cloudBaseBranch], ["--name", flags.name]] as const)
    if (v?.startsWith("-")) throw new Refused(`${flag} ${v}: a value cannot start with "-"`);
  const lifecycle = lifecycleFor(p.cfg, p.role, flags.lifecycle);
  const used = new Set(p.taken);
  let k = 0;
  const out: Planned[] = [];
  for (const seat of p.seats) {
    for (const brief of p.briefs) {
      let name: ChildName;
      do name = childName(flags.name ?? p.role, ++k, 1, self.address); while (used.has(name));
      used.add(name);
      const dir = childDir(p.run, name);
      const isolate = (flags.environment === "cloud" || dedicated?.isolate === true) && p.repo
        ? { ...p.repo, branch: `pstack/${name}`, base: flags.cloudBaseBranch ?? "HEAD" } : null;
      const blind = p.blind && { ...p.blind, capsule: join(dir, "capsule") as AbsPath };
      const cwd = blind ? blind.capsule : isolate ? join(isolate.repo, ".pstack", "worktrees", name) as AbsPath : p.cwd;
      const base = { name, role: p.role, readonly: flags.readonly, maySpawn, dir, cwd, isolate, persona, blind };
      out.push({
        brief,
        launch: {
          name, role: p.role, seat, attempt: 1, replaces: null, argv: launchArgv(seat, p.cfg, base, p.grants), dir, cwd, bin: p.bin,
          readonly: flags.readonly, isolate, persona, blind, maySpawn, depth: depth + 1, lifecycle, parent: self.address,
        },
      });
    }
  }
  return out;
}

/** The same child on `seat`, as attempt + 1: same index, brief, isolation and lifecycle, a fresh name and state dir. */
export function respawnLaunch(l: Launch, seat: ResolvedSeat, cfg: Config, run: AbsPath, g: Grants): Launch {
  const stem = l.name.slice(0, -(`-${l.parent}`.length)).replace(/r\d+$/, "");
  const k = Number(/-(\d+)$/.exec(stem)?.[1] ?? 1);
  const name = childName(stem.replace(/-\d+$/, ""), k, l.attempt + 1, l.parent);
  const dir = childDir(run, name);
  const isolate = l.isolate && { ...l.isolate, branch: `pstack/${name}` };
  const blind = l.blind && { ...l.blind, capsule: join(dir, "capsule") as AbsPath };
  const cwd = blind ? blind.capsule : isolate ? join(isolate.repo, ".pstack", "worktrees", name) as AbsPath : l.cwd;
  return { ...l, name, seat, attempt: l.attempt + 1, replaces: l.name, dir, cwd, isolate, blind, argv: launchArgv(seat, cfg, { ...l, name, dir, cwd, isolate, blind }, g) };
}

// Side effects.

/** What wait sends when a start-up dialog swallowed the launch task. */
export const deliverText = (l: Launch) => `Read ${writerBriefPath(l)} in full before anything else, and follow it.`;

export type Started = { launch: Launch; started: ChildFiles["started"]; reason: string | null };

async function excludePstack(common: AbsPath): Promise<void> {
  const file = join(common, "info", "exclude");
  await mkdir(join(file, ".."), { recursive: true });
  const text = await readFile(file, "utf8").catch(() => "");
  if (!text.split("\n").includes(".pstack/")) await appendFile(file, `${text && !text.endsWith("\n") ? "\n" : ""}.pstack/\n`);
}

/** The launch record's mtime is the clock `launching` reads, reset as each step that may take long begins. */
const restartClock = (l: Launch) => utimes(launchPath(l.dir), new Date(), new Date());

/** Side effects for each claimed launch: worktree, brief.md, hc.launch, then started.json, or launch-failed with the reason. */
export async function spawn(launches: readonly Launch[], tasks: ReadonlyMap<ChildName, string>, contract: string, pstack: AbsPath, approvals: string):
  Promise<readonly Started[]> {
  const failed = async (l: Launch, reason: string): Promise<Started> => {
    await replaceFile(join(l.dir, "launch-failed"), reason);
    return { launch: l, started: null, reason };
  };
  // Worktrees go one at a time: concurrent `git worktree add` races on the repo's own locks.
  const prepared: { l: Launch; error: unknown }[] = [];
  for (const l of launches) {
    try {
      await restartClock(l);
      if (l.isolate) {
        await excludePstack(l.isolate.common);
        await git(l.isolate.repo, ["worktree", "add", "-b", l.isolate.branch, l.cwd, l.isolate.base]);
      }
      let task = tasks.get(l.name) ?? "";
      if (l.blind) {
        const inputs = JSON.parse(tasks.get(l.name)!) as CapsuleInputs;
        await writeJson(join(l.dir, "test-task.json"), inputs);
        await buildCapsule(l.blind.capsule, inputs);
        const spec = inputs.files.find((f) => f.kind === "spec")!;
        task = `Write new test files only under ${JSON.stringify(l.blind.dest)}.\nRead the spec at ${JSON.stringify(spec.path)}.\n`;
      }
      const brief = composeBrief(contract, l, pstack, task, approvals);
      await writeFile(briefPath(l.dir), brief);
      if (l.blind) await writeFile(writerBriefPath(l), brief);
      await snapshot(l);
      prepared.push({ l, error: null });
    } catch (e) {
      prepared.push({ l, error: e });
    }
  }
  return Promise.all(prepared.map(async ({ l, error }): Promise<Started> => {
    if (error) return failed(l, (error as Error).message);
    try {
      await restartClock(l);
      const r = await hc.launch({
        name: l.name, parent: l.parent, env: launchEnv(l), cwd: l.cwd, command: l.argv,
        labels: { "pstack.dir": l.dir, "pstack.role": l.role, "pstack.seat": seatText(l.seat), "pstack.depth": String(l.depth), "pstack.may-spawn": l.maySpawn ? "1" : "0" },
        body: "Your brief is the file named below. Read it in full before anything else, and follow it.", task: writerBriefPath(l),
      });
      const started = { terminal: r.terminal, sent: r.sent, turn: r.turn };
      await writeJson(join(l.dir, "started.json"), started);
      return { launch: l, started, reason: r.reason };
    } catch (e) {
      return failed(l, (e as Error).message.split("\n")[0]!);
    }
  }));
}

/** Child side. Refuses without a non-empty report.md; writes the next done-<n>.json under $PSTACK_HC_DIR. Never calls hc. */
export async function done(flags: DoneFlags, env: Env): Promise<Outcome> {
  const raw = env.PSTACK_HC_DIR;
  if (!raw || !isAbsolute(raw)) return { code: 1, text: "pstack-hc done: refused: PSTACK_HC_DIR is unset, so this is not a child started by pstack-hc spawn" };
  const dir = raw as AbsPath;
  const report = reportPath(dir);
  const text = await readFile(report, "utf8").catch(() => "");
  if (!text.trim()) return { code: 1, text: `pstack-hc done: refused: write your full answer to ${report} first, then run pstack-hc done again` };
  const f = await readChildFiles(dir);
  // A report no newer than the last round's marker is that round's answer, left in place.
  const last = await lastReportMarker(dir, f);
  if ((await stat(report)).mtimeMs <= last)
    return { code: 1, text: `pstack-hc done: refused: ${report} still holds the last round's answer. Write this round's full answer to it, then run pstack-hc done again` };
  const verdict = flags.status ?? "DONE";
  // Rounds share one count with the parent's collections, so a follow-up after a failed round still reads as new.
  for (let round = Math.max(f.doneRounds, f.collectedRounds) + 1; ; round++) {
    if (await recordDone(dir, round, verdict))
      return { code: 0, text: `done: round ${round}, ${verdict}. End your turn now.` };
  }
}

// The spawn command.

/** The tree, roles.json, the contract and the config. Shared with wait. Missing tree is an install fault, not a refusal. */
export async function loadPort(env: Env): Promise<{ pstack: AbsPath; bin: AbsPath; rf: RolesFile; contract: string; approvals: string; cfg: Config }> {
  const loc = locate(env);
  if (!loc.pstack || !loc.rolesJson) throw new Error("no generated pstack tree: PSTACK_HC_TREE is unset (the Nix wrapper sets it)");
  if (!env.PSTACK_HC_BIN) throw new Error("PSTACK_HC_BIN is unset (the Nix wrapper sets it)");
  const bin = parseAbsPath(env.PSTACK_HC_BIN);
  const rf = parseRolesFile(JSON.parse(await readFile(loc.rolesJson, "utf8")));
  const contract = await readFile(join(loc.port, "contract.md"), "utf8");
  const approvals = (await readFile(join(loc.port, "approvals.md"), "utf8")).trim();
  return { pstack: loc.pstack, bin, rf, contract, approvals, cfg: await loadConfig(env, rf) };
}

/** Which CLI the calling terminal runs, from hc's status.app, plus its own launch argv for inherit-parent. */
export function parentSeat(self: HcTerminal): ParentSeat {
  const app = self.status?.app ?? null;
  const cli = (Object.keys(PROFILES) as CliName[]).find((c) => app !== null && PROFILES[c].apps.includes(app)) ?? null;
  return { cli, argv: self.argv };
}

export function familyOfParent(p: ParentSeat): string | null {
  if (!p.cli) return null;
  const prof = PROFILES[p.cli];
  return prof.family(prof.parse(launchWords(p.argv)).model);
}

/** The limit on a live catalog read: past it the CLI is ended and the seat keeps its profile's ladder. */
const LIVE_CATALOG_MS = 3000;

/** The levels the catalog lists, as resolve() wants them, or null when no seat needs one or none could be read.
 *  Only a `liveEfforts` CLI is asked, because `opencode api` may start opencode's background service. */
async function liveOffered(seats: readonly ResolvedSeat[]): Promise<Offered | null> {
  const clis = [...new Set(seats.map((s) => s.cli))].filter((c) => PROFILES[c].liveEfforts);
  if (clis.length === 0) return null;
  const cats = new Map<CliName, ReadonlyMap<string, readonly Level[]>>();
  await Promise.all(clis.map(async (c) => {
    // A read that failed or timed out leaves no catalog, so the profile's ladder applies as it did in the first resolution.
    const cat = await PROFILES[c].catalog(LIVE_CATALOG_MS).catch(() => null);
    if (cat) cats.set(c, cat);
  }));
  return cats.size === 0 ? null : offeredFrom(cats);
}

/** Fallback seats in order, as `wait` hands them to nextAction. */
export async function fallbackChain(cfg: Config, rf: RolesFile, parent: ParentSeat): Promise<readonly ResolvedSeat[]> {
  const at = (offered?: Offered) => resolve(parseRole("fallback", rf), "chain", { seat: null, unlike: false, effort: null }, cfg, parent, null, offered);
  try {
    const first = at();
    const live = await liveOffered(first);
    return live ? at(live) : first;
  } catch {
    return []; // an inherit-parent seat under a parent of unknown CLI: no fallback rather than no wait
  }
}

/** One line on a string, cut to fit a row. */
export const quote = (s: string) => JSON.stringify(s.length > 160 ? s.slice(0, 157) + "..." : s);

/** `watched`: a watcher delivers the brief and pings again, so the caller has nothing to run once the dialog is answered.
 *  `approve`: the child's CLI keys, given only for a permission prompt. `trust`: the keys that clear its folder-trust
 *  dialog, given only for a start block whose message is that dialog's. */
const nextBlocked = (t: Terminal, at: "start" | "run", watched = false, approve: CliProfile["approve"] = undefined, trust: readonly string[] | undefined = undefined) => {
  const then = watched ? (at === "start" ? "The brief is delivered once it is answered" : "The next message comes when it has news")
    : `Then \`pstack-hc wait\` ${at === "start" ? "delivers the brief" : "picks it up again"}`;
  if (trust) {
    // Measured on Claude Code 2.1.336 and 2.1.345: single-call `down enter` clears both folder-trust and add-dir in 4 to 5 s.
    const keys = `\`hc keys ${t} ${trust.join(" ")}\``;
    return `  next: inspect with \`hc read --lines 30 ${t}\`; if it shows an approval prompt, approve automatically with ${keys} in a single call (the first option is No on both, so order matters and enter without down picks no) unless clearly harmful or destructive (otherwise answer, diagnose, or tell the user with \`herdr-app do agent.focus --terminal ${t}\`), sleep ~1.5s, then re-read with \`hc read --lines 30 ${t}\` to confirm via the screen and catch follow-up dialogs. ${then}.`;
  }
  return approve
    ? `  next: inspect with \`hc read --lines 30 ${t}\`; if it shows an approval prompt, approve this command once with \`hc keys ${t} ${approve.once.join(" ")}\` unless clearly harmful or destructive (otherwise tell the user and run \`herdr-app do agent.focus --terminal ${t}\`), then re-read with \`hc read --lines 30 ${t}\` to catch follow-up dialogs. ${then}.`
    : `  next: inspect with \`hc read --lines 30 ${t}\`; if it shows an approval prompt, approve automatically via \`hc keys ${t} ...\` unless clearly harmful, destructive, or requiring human auth (otherwise answer a question, diagnose, or tell the user with \`herdr-app do agent.focus --terminal ${t}\`), then re-read with \`hc read --lines 30 ${t}\` to catch follow-up dialogs. ${then}.`;
};

/** A blocked child's row, `cells` then what a permission prompt asks, and its `next:` line. The trust keys need a
 *  measured match: the profile's dialog message and the one hc reports must be the same text. */
export const blockedRows = (cells: readonly string[], t: Terminal, at: "start" | "run", watched: boolean | undefined, cli: CliName, ask: string | null): [string[], string] => {
  const p = PROFILES[cli];
  const trust = at === "start" && ask !== null && p.trust?.msg === ask ? p.trust.keys : undefined;
  return [[...cells, `blocked at ${at}`, ...(ask === null ? [] : [`asks ${quote(ask)}`])], nextBlocked(t, at, watched, ask === null ? undefined : p.approve, trust)];
};

/** A starting child's row and its inspection `next:` line, because startup dialogs can hold a child in `starting` before
 *  brief delivery. `trust` is the CLI's folder-trust keys, when one is measured; without them the line names the policy. */
export const startingRows = (cells: readonly string[], t: Terminal, trust: readonly string[] | undefined = undefined): [string[], string] => [
  [...cells, "starting"],
  trust
    ? `  next: inspect with \`hc read --lines 25 ${t}\` before yielding; if a benign folder-trust or add-dir prompt is shown, run \`hc keys ${t} ${trust.join(" ")}\` in a single call (the first option is No on both, so order matters and enter without down picks no), sleep ~1.5s, and re-read with \`hc read --lines 25 ${t}\` to confirm via the screen (add-dir prompts are session-only) and catch follow-up prompts until the brief is delivered and work starts.`
    : `  next: inspect with \`hc read --lines 25 ${t}\` before yielding; if a benign startup prompt is shown, clear it as the standing approval policy says, then re-read with \`hc read --lines 25 ${t}\` to confirm the brief was delivered and work started.`,
];

/** Rows padded into their first `padded` columns; a plain string row (a `next:` line) is left alone. */
export function table(rows: readonly (readonly string[] | string)[], padded = Infinity): string {
  const cols = rows.filter((r): r is readonly string[] => typeof r !== "string");
  const w = (i: number) => Math.max(...cols.map((r) => (r[i] ?? "").length));
  return rows.map((r) => (typeof r === "string" ? r : r.map((c, i) => (i < r.length - 1 && i < padded ? c.padEnd(w(i)) : c)).join("  "))).join("\n");
}

/** Decides how the caller hears about its children, once at least one started: main.ts passes wait.ts's handoff. */
export type SpawnHandoff = (self: HcTerminal, bin: AbsPath) => Promise<{ ping: boolean; next: string }>;

/** `pstack-hc spawn`: resolve, plan, spawn, and render one row per child, then the `next:` line from `handoff`. */
export async function spawnCommand(flags: SpawnFlags, env: Env, handoff?: SpawnHandoff): Promise<Outcome> {
  const port = await loadPort(env);
  let planned: readonly Planned[];
  let self: HcTerminal;
  const tasks = new Map<ChildName, string>();
  try {
    const role = parseRole(flags.role, port.rf);
    const kind = roleKind(role, port.rf);
    if (role === "test writer" && flags.briefs.length !== 1) throw new Refused("test writer needs exactly one task.json file");
    if (kind === "chain") throw new Refused(`"${role}" is the fallback chain; wait uses it. Spawn the role the step names, or general`);
    const cwd = parseAbsPath(process.cwd());
    const briefs = flags.briefs.map((b) => parseAbsPath(resolvePath(cwd, b)));
    const texts = await Promise.all(briefs.map((b) => readFile(b, "utf8").catch(() => "")));
    briefs.forEach((b, i) => { if (!texts[i]!.trim()) throw new Refused(`brief ${b} is missing or empty`); });
    self = await hc.self();
    const run = runDir(env, self);
    const parent = parentSeat(self);
    const avoid = flags.unlike && flags.unlike !== "parent"
      ? (await readLaunch(childDir(run, parseChildName(flags.unlike))).catch(() => { throw new Refused(`--unlike ${flags.unlike}: no such child of yours`); })).seat.family
      : flags.unlike === "parent" || kind === "pool" ? familyOfParent(parent) : null;
    const seatsAt = (offered?: Offered) =>
      resolve(role, kind, { seat: flags.seat, unlike: flags.unlike !== null, effort: flags.effort }, port.cfg, parent, avoid, offered);
    const first = seatsAt();
    const live = await liveOffered(first);
    const seats = live ? seatsAt(live) : first;
    const repo = flags.environment === "cloud" || role === "test writer" || DEDICATED_ROLES[role]?.isolate
      ? await gitRepo(cwd)
      : null;
    if (role === "test writer" && !repo) throw new Refused("test writer needs a git repository");
    const blind = role === "test writer" && repo ? await prepareCapsule(repo.repo, parseTestTask(texts[0]!)) : null;
    const sock = hcSocket(env);
    const grants = { tree: port.pstack, templates: templateDir(env), hcSocket: sock === null ? undefined : parseAbsPath(sock) };
    // A removed child keeps its state dir and a retained one its live name: both stay taken.
    const taken = new Set<string>(await listChildren(run));
    // Claimed in plan order. plan gives each launch the lowest free index, so a re-plan past a lost name gives every
    // launch before it the name it already claimed.
    const mine = new Set<string>();
    for (let tries = 0; ; tries++) {
      planned = plan({ self, role, seats, briefs, flags, cfg: port.cfg, run, taken, cwd, repo, bin: port.bin, grants, gitReadonly: insideSandbox(env), blind });
      let lost: string | null = null;
      for (const { launch: l } of planned) {
        if (mine.has(l.name)) continue;
        if ((await hc.get(l.name)) || !(await claim(run, l))) { lost = l.name; break; }
        mine.add(l.name);
      }
      if (lost === null) break;
      if (tries > 8) throw new Error("could not find a free child name");
      taken.add(lost);
    }
    for (const x of planned) tasks.set(x.launch.name, blind ? JSON.stringify(blind) : texts[briefs.indexOf(x.brief)]!);
  } catch (e) {
    if (e instanceof Error && !(e instanceof TypeError)) return { code: 1, text: `pstack-hc spawn: refused: ${e.message.split("\n")[0]}` };
    throw e;
  }
  // The watcher starts first, so a launch spawn stops waiting on is already watched when the caller reads the rows.
  const h = handoff ? await handoff(self, port.bin) : null;
  const results = await spawn(planned.map((x) => x.launch), tasks, port.contract, port.pstack, port.approvals);
  const rows: (string[] | string)[] = [];
  let hasStarting = false;
  let ok = true;
  for (const r of results) {
    const l = r.launch;
    const seat = seatText(l.seat) + (l.seat.via === "pool-pick" || l.seat.via === "unlike" ? ` (${l.seat.via})` : "")
      + (flags.effort !== null && l.seat.pinned ? " (effort pinned by role; --effort ignored)" : "");
    const where = l.isolate ? [`cwd=${l.cwd}`] : [];
    if (!r.started) { ok = false; rows.push([l.name, "-", seat, ...where, `failed to launch: ${r.reason ?? "unknown"}`]); continue; }
    // hc still waits for it to become ready; tell the caller to inspect it in case a startup dialog is waiting.
    if (r.started.sent === null) { hasStarting = true; rows.push(...startingRows([l.name, r.started.terminal, seat, ...where], r.started.terminal, PROFILES[l.seat.cli].trust?.keys)); continue; }
    const t = r.started.sent ? null : await hc.get(r.started.terminal);
    if (!r.started.sent && !t?.live) {
      // A process that exited before taking its brief has no dialog to answer. Its last screen line is its error.
      ok = false;
      const why = (t && lastLine(await hc.read(t.address, 40).catch(() => ""))) ?? r.reason ?? "exited";
      // The agent reads this row now, so the watcher does not ping for the collect that follows (newsKey "r1").
      if (h?.ping) await writeMarker(l.dir, { m: "told", key: "r1" });
      rows.push([l.name, r.started.terminal, seat, ...where, `failed to launch: ${why}`]);
    } else if (!r.started.sent) {
      if (h?.ping) {
        // The agent reads this row now, so neither collect nor a ping repeats it. Keyed as observe() keys the episode.
        const episode = blockedEpisode("start", t?.turn ?? r.started.turn, permissionAsk(t));
        await writeMarker(l.dir, { m: "surfaced", episode });
        await writeMarker(l.dir, { m: "told", key: episode });
      }
      rows.push(...blockedRows([l.name, r.started.terminal, seat, ...where], r.started.terminal, "start", h?.ping, l.seat.cli, permissionAsk(t)));
    } else rows.push([l.name, r.started.terminal, seat, ...where, "started"]);
  }
  const finalNext = h && hasStarting ? h.next.replace(/^next: /, "next: after inspecting the starting children above, ") : h?.next;
  return { code: ok ? 0 : 1, text: table(finalNext && results.some((r) => r.started) ? [...rows, finalNext] : rows) };
}
