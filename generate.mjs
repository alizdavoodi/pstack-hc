#!/usr/bin/env node
// Builds the pstack-hc skill tree: `node generate.mjs <upstream source> <out> [port dir] [--embed PATH]`.
// A pure function of its inputs: no git, no network. Upstream text changes only through a rule here or in port/.

import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const UPSTREAM_GENERATOR = "scripts/generate-pstack-harness-trees.mjs";
const ADAPTER = "docs/harness/claude-code.md";
const SETUP = "skills/setup-pstack/SKILL.md";
const LINK = /\]\(([^)\s]+)\)/g;
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// A skill can say "spawn a subagent" without any Cursor spawn name, and it still needs the block.
const SPAWN_WORDS = /\bspawn|\bsubagents?\b/i;
const ROLE_MENTION = /`([^`\n]+)` line\b/g;
// A step can ask for a worktree per child in plain words, with no Cursor field name to detect, so G5 reads the words too.
const WORKTREE_ASK = /\b(?:its|their|your) own (?:git )?(?:worktree|output location)|\beach (?:git )?worktree|\bacross worktrees|\bisolated working director/i;
const RESIDUE = /Cursor|\.cursor|cursor-/;
const BLOCK_START = "<!-- spawn-block:start -->";
const BLOCK_END = "<!-- spawn-block:end -->";

class Gate extends Error {}

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    if (name === ".DS_Store" || name === "node_modules") return [];
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const sha256 = (s) => createHash("sha256").update(s).digest("hex");

// The markdown section that starts at `heading` and ends before the next heading of the same or a higher level outside a code fence.
export function section(source, heading) {
  const lines = source.split("\n");
  const start = lines.findIndex((line) => line.startsWith(heading));
  if (start < 0) return null;
  const next = new RegExp(`^#{1,${heading.match(/^#+/)[0].length}} `);
  let fenced = false;
  let end = start + 1;
  for (; end < lines.length; end++) {
    if (lines[end].startsWith("```")) fenced = !fenced;
    else if (!fenced && next.test(lines[end])) break;
  }
  return lines.slice(start, end).join("\n");
}

// A find text that upstream changed or repeated fails the build, so upstream text never ships unpatched.
function patch(source, patches, where, problems) {
  for (const { find, replace } of patches) {
    const count = source.split(find).length - 1;
    if (count !== 1) problems.push(`G7 patches: ${where} contains a patched text ${count} times, not once: ${JSON.stringify(find.slice(0, 60))} … port the patch in port/patches.mjs to the new text`);
    else source = source.replace(find, () => replace);
  }
  return source;
}

// Upstream's generator is data, never code: each TERMS row is parsed by shape, and a row that does not fit fails the build.
function terms(gen, problems) {
  const where = `upstream ${UPSTREAM_GENERATOR}`;
  if (gen === undefined) throw new Gate(`G2 terms: ${where} is gone … find where upstream keeps TERMS now and point UPSTREAM_GENERATOR in generate.mjs at it`);
  const block = gen.match(/^const TERMS = \[\n([\s\S]*?)\n\];$/m)?.[1];
  if (block === undefined) throw new Gate(`G2 terms: ${where} has no \`const TERMS = [ … ];\` block … port the terms parser in generate.mjs to its new shape`);
  const ROW = /^\s*\{ key: ("(?:[^"\\]|\\.)*"), re: \/((?:[^/\\\n]|\\.)+)\/([a-z]*) \},$/;
  const rows = block.split("\n").flatMap((row) => {
    const m = row.match(ROW);
    if (m) return [{ key: JSON.parse(m[1]), re: new RegExp(m[2], m[3]) }];
    problems.push(`G2 terms: a TERMS row in ${where} does not parse as { key: "…", re: /…/ }: ${row.trim()} … port the row parser in generate.mjs`);
    return [];
  });
  const route = gen.match(/^const ROUTE_KEY = ("(?:[^"\\]|\\.)*");$/m)?.[1];
  if (route === undefined) problems.push(`G2 terms: ${where} has no \`const ROUTE_KEY = "…";\` line … port the ROUTE_KEY parser in generate.mjs`);
  return { TERMS: rows, ROUTE_KEY: route === undefined ? null : JSON.parse(route) };
}

// One role per line after `# budget:` in the step 5 code block, so the port never hard-codes the role list.
function roles(setup, port, problems) {
  const bad = (what) => problems.push(`G6 roles: upstream ${SETUP} step 5 ${what} … port the roles parser in generate.mjs, or ROLE_KIND in port/terms.mjs`);
  const step = setup === undefined ? null : section(setup, "### 5.");
  const block = step?.match(/\n```[^\n]*\n([\s\S]*?)\n```/)?.[1];
  if (block === undefined) return bad("has no fenced code block"), [];
  const lines = block.split("\n");
  const budget = lines.findIndex((line) => line.startsWith("# budget:"));
  if (budget < 0) return bad("has no `# budget:` line"), [];
  const out = lines.slice(budget + 1).filter((line) => line && !line.startsWith("#")).flatMap((line) => {
    const at = line.indexOf(": ");
    if (at < 1) return bad(`line ${JSON.stringify(line)} is not "role: value"`), [];
    const name = line.slice(0, at);
    const value = line.slice(at + 2);
    const kind = port.ROLE_KIND[name] ?? (value.includes(", ") ? null : "single");
    if (kind === null) return bad(`role ${JSON.stringify(name)} defaults to a list and has no ROLE_KIND entry`), [];
    return [{ name, kind, default: value }];
  });
  if (out.length === 0) bad("has no role lines after `# budget:`");
  const names = new Set(out.map((r) => r.name));
  for (const r of port.PORT_ROLES) if (names.has(r)) bad(`now has a role ${JSON.stringify(r)}, which collides with the port role of that name`);
  for (const r of Object.keys(port.ROLE_KIND)) if (!names.has(r)) bad(`no longer has the role ${JSON.stringify(r)} that ROLE_KIND names`);
  return out;
}

// Field names are the Cursor column of the adapter's "Subagent fields" table, plus `model`. G3 hashes that file, so a new field also fails G3.
function fieldNames(adapter) {
  const table = adapter === undefined ? null : section(adapter, "## Subagent fields");
  const names = new Set(["model"]);
  for (const line of (table ?? "").split("\n").filter((l) => l.startsWith("| `"))) {
    for (const [, tok] of line.split("|")[1].matchAll(/`([^`]+)`/g)) {
      const name = tok.match(/^([a-z_]+)(?::|$)/)?.[1];
      if (name) names.add(name);
    }
  }
  return names;
}

// The watcher sends PING and the block quotes it, so both come from terms.mjs. A block that tells the agent to loop on
// `wait` holds the user off for the whole run, which is what the ping replaced. Only a `next:` line may name `wait`.
function spawnBlock(manual, ping) {
  const [from, to] = [manual.indexOf(BLOCK_START), manual.indexOf(BLOCK_END)];
  if (from < 0 || to < from) throw new Gate(`G8 structure: port/manual.md has no ${BLOCK_START} … ${BLOCK_END} span … restore the markers`);
  const block = manual.slice(from + BLOCK_START.length, to).trim();
  if (typeof ping !== "string" || !block.includes("{{ping}}")) throw new Gate("G8 structure: the spawn block in port/manual.md does not quote {{ping}}, or port/terms.mjs has no PING … the main agent must recognise the watcher's message");
  if (!block.includes("{{approvals}}")) throw new Gate("G8 structure: the spawn block in port/manual.md does not quote {{approvals}} … the main agent must know the standing approval policy, whose one copy is port/approvals.md");
  if (/`(?:pstack-hc )?wait\b|\bRepeat until\b/.test(block)) throw new Gate("G8 structure: the spawn block in port/manual.md tells the agent to run or repeat `wait` … leave `wait` to the next: lines");
  return block;
}

const ticks = (xs) => (xs.length ? xs.map((x) => `\`${x}\``).join(", ") : "none");
const nameOf = (md) => md.match(/^---\n([\s\S]*?)\n---/)?.[1].match(/^name:(.*)$/m)?.[1].trim().replace(/^(["'])(.*)\1$/, "$2");

/** Every output file as tree path -> { bytes, exec }, plus a census. Throws Gate with every failed gate's lines. */
export async function build(src, out, portDir) {
  const load = async (f) => import(pathToFileURL(join(portDir, f)).href);
  const port = { ...(await load("terms.mjs")), ...(await load("patches.mjs")) };
  const acks = JSON.parse(readFileSync(join(portDir, "acks.json"), "utf8"));
  // The approval policy and the placeholder syntax have one copy each, and both renders of the manual use them.
  const { fill: fillPlaceholders } = await load("manual.mjs");
  const approvals = readFileSync(join(portDir, "approvals.md"), "utf8").trim();
  if (!approvals) throw new Gate("G8 structure: port/approvals.md is empty … it is the one copy of the standing approval policy, quoted by the spawn block and by port/contract.md");
  const block = spawnBlock(readFileSync(join(portDir, "manual.md"), "utf8"), port.PING);
  const pstack = join(src, "pstack");
  const problems = [];
  const check = () => {
    if (problems.length) throw new Gate(problems.join("\n"));
  };

  const files = new Map(walk(pstack).map((p) => [relative(pstack, p), { bytes: readFileSync(p), exec: (statSync(p).mode & 0o111) !== 0 }]));
  const text = (p) => files.get(p)?.bytes.toString("utf8");
  const put = (p, s) => (files.get(p).bytes = Buffer.from(s));

  // A companion is a skill from a sibling upstream plugin that pstack's playbooks invoke by name. Bundling it before the
  // skill loop puts it through the same gates, rows and link rewriting as pstack's own skills.
  for (const { plugin, skill } of JSON.parse(readFileSync(join(portDir, "companions.json"), "utf8"))) {
    const dir = join(src, plugin, "skills", skill);
    if (!existsSync(join(dir, "SKILL.md"))) problems.push(`G8 structure: companion skill ${plugin}/skills/${skill} is missing from upstream … remove or update it in port/companions.json`);
    else if (files.has(`skills/${skill}/SKILL.md`)) problems.push(`G8 structure: upstream pstack now ships skills/${skill}, which collides with companion ${plugin}/skills/${skill} … remove it from port/companions.json`);
    else for (const p of walk(dir)) files.set(`skills/${skill}/${relative(dir, p)}`, { bytes: readFileSync(p), exec: (statSync(p).mode & 0o111) !== 0 });
  }
  const genText = existsSync(join(src, UPSTREAM_GENERATOR)) ? readFileSync(join(src, UPSTREAM_GENERATOR), "utf8") : undefined;
  const { TERMS, ROUTE_KEY } = terms(genText, problems);

  for (const [key, entry] of Object.entries(acks)) {
    const want = typeof entry === "string" ? entry : entry.sha256;
    const guards = typeof entry === "string" ? null : entry.guards ?? null;
    const at = key.indexOf(" ");
    const [path, heading] = at < 0 ? [key, null] : [key.slice(0, at), key.slice(at + 1)];
    const body = text(path) === undefined ? null : heading ? section(text(path), heading) : text(path);
    const got = body === null ? "gone" : sha256(body);
    if (got !== want) {
      problems.push(
        guards
          ? `G3 acks: upstream ${key} changed (sha256 now ${got}) [guards: ${guards}] … review the guarded rule (keep, adapt, or retire), then set that hash in port/acks.json`
          : `G3 acks: upstream ${key} changed (sha256 now ${got}) … port the change into the rule that encodes it, then set that hash in port/acks.json`,
      );
    }
  }

  const roleList = roles(text(SETUP), port, problems);
  const roleNames = new Set(roleList.map((r) => r.name));
  check();

  const setup = text(SETUP);
  const lines = setup.split("\n");
  const [one, seven] = ["### 1.", "### 7."].map((h) => lines.findIndex((l) => l.startsWith(h)));
  if (one < 0 || seven < one) throw new Gate(`G6 roles: upstream ${SETUP} no longer has steps 1 to 6 before "### 7." … port the setup replacement in generate.mjs`);
  put(SETUP, [...lines.slice(0, one), port.SETUP_SECTION, ...lines.slice(seven)].join("\n"));

  // No adapter document exists in the port (decision 2). PATCHES removes each pointer to it as exact upstream text, so a
  // changed pointer fails G7, and a new one fails G10 here instead of shipping live.
  const pointerLines = () => [...files.keys()].filter((p) => p.startsWith("skills/") && p.endsWith(".md")).reduce((n, path) =>
    n + text(path).split("\n").filter((line) => [...line.matchAll(LINK)].some(([, href]) => posix.join(posix.dirname(path), href.split(/[#?]/)[0]) === ADAPTER)).length, 0);
  const linked = pointerLines();
  const fill = (s) => s.replaceAll("{{pstack}}", out);
  for (const [path, patches] of Object.entries(port.PATCHES)) {
    if (!files.has(path)) problems.push(`G7 patches: port/patches.mjs patches ${path}, which upstream no longer ships … port the patch to where that text lives now`);
    else put(path, patch(text(path), patches.map((p) => ({ find: p.find, replace: fill(p.replace) })), `upstream ${path}`, problems));
  }

  const live = pointerLines();
  if (live > 0) problems.push(`G10 adapter pointer: ${live} line(s) under skills/ still link to ${ADAPTER} … remove each with an exact PATCHES entry in port/patches.mjs`);
  const pointers = linked - live;

  const all = [...TERMS, ...port.PORT_TERMS];
  const known = fieldNames(text(ADAPTER));
  const skills = [...new Set([...files.keys()].filter((p) => /^skills\/[^/]+\/SKILL\.md$/.test(p)).map((p) => p.split("/")[1]))].sort();
  let wrapped = 0;
  let spawning = 0;
  for (const skill of skills) {
    const md = `skills/${skill}/SKILL.md`;
    const others = skills.filter((s) => s !== skill).join("|");
    const route = new RegExp(`the \\*\\*(?<bold>${others})\\*\\* skill|\`/(?<command>${others})\``, "g");
    const namesBareSkill = (line) => [...line.matchAll(route)].some(({ groups }) => !line.includes(`(../${groups.bold ?? groups.command}/`));
    const body = [...files.keys()].filter((p) => p.startsWith(`skills/${skill}/`) && p.endsWith(".md")).map(text).join("\n");
    const used = new Set(all.filter((t) => t.re.test(body)).map((t) => t.key));
    if (ROUTE_KEY && body.split("\n").some(namesBareSkill)) used.add(ROUTE_KEY);
    const spawns = SPAWN_WORDS.test(body) || port.SPAWN_KEYS.some((k) => used.has(k));

    if (nameOf(text(md)) !== skill) problems.push(`G8 structure: ${md} has name ${JSON.stringify(nameOf(text(md)) ?? "")}, not its folder name … report it upstream; nothing in the port can fix it`);
    if (!SKILL_NAME.test(skill) || skill.length > 64) problems.push(`G8 structure: skills/${skill} is not lowercase words joined by hyphens … report it upstream`);
    for (const key of used) {
      if (!(key in port.ROWS) && !port.SPAWN_KEYS.includes(key)) problems.push(`G4 coverage: ${skill} uses the term ${key}, which has no row … add it to ROWS (or SPAWN_KEYS) in port/terms.mjs`);
    }
    if (!spawns && used.size === 0) continue;

    const roleHere = roleList.map((r) => r.name).filter((r) => body.includes(`\`${r}\``));
    for (const [, r] of body.matchAll(ROLE_MENTION)) {
      if (!roleNames.has(r) && !port.PORT_ROLES.includes(r)) problems.push(`G5 spawn census: ${skill} names the role \`${r}\`, which roles.json lacks … add it to setup-pstack step 5 parsing or ROLE_KIND in port/terms.mjs`);
    }
    const fieldsHere = [...known].filter((f) => new RegExp(`\`${f}(?:\`|:)`).test(body));
    for (const f of fieldsHere) {
      if (!(f in port.FIELDS)) problems.push(`G5 spawn census: ${skill} uses the spawn field \`${f}\`, which has no FIELDS entry … add it to FIELDS in port/terms.mjs and as a spawn flag in src/main.ts`);
    }
    // A port patch names the flag itself, so a flag written in the text counts as its field.
    const named = Object.values(port.FIELDS).filter((flag) => flag && body.includes(`\`${flag}`));
    const flags = [...new Set([...fieldsHere.map((f) => port.FIELDS[f]), ...named].filter(Boolean))];
    const ask = spawns && !flags.includes("--environment") && body.match(WORKTREE_ASK)?.[0];
    if (ask) problems.push(`G5 spawn census: ${skill} asks for a worktree per child ("${ask}") and its fields lack --environment … name \`--environment cloud\` at that step with an exact patch in port/patches.mjs`);
    const rows = [...used].filter((k) => k in port.ROWS).map((k) => `- ${fill(port.ROWS[k])}`);
    const parts = [
      ...(spawns ? [(() => {
        try {
          return fillPlaceholders(block, { roles: ticks(roleHere), fields: ticks(flags), ping: port.PING, approvals });
        } catch (e) {
          // A name the block cannot fill is a build fault like any other, so it reports as a gate line with the fix.
          throw new Gate(`G8 structure: ${e instanceof Error ? e.message : String(e)}`);
        }
      })()] : []),
      ...(rows.length ? [`**Read these names in this skill as follows.**\n\n${rows.join("\n")}`] : []),
    ];
    const before = text(md);
    // A `# ` line inside the frontmatter is a YAML comment, not the H1.
    const fm = before.match(/^---\n[\s\S]*?\n---\n/)?.[0] ?? "";
    const after = fm + before.slice(fm.length).replace(/^(# .*)\n+/m, (_, h1) => `${h1}\n\n${parts.join("\n\n")}\n\n`);
    if (after === before) {
      problems.push(`G8 structure: ${md} needs the port's text but has no H1 … report it upstream`);
      continue;
    }
    put(md, after);
    wrapped++;
    if (spawns) spawning++;
  }

  // Each skill is installed as one symlink, and `..` through a symlink resolves outside the tree, so every link that climbs out of its folder becomes absolute.
  let rewritten = 0;
  for (const path of [...files.keys()].filter((p) => p.endsWith(".md"))) {
    put(path, text(path).replace(LINK, (link, href) => {
      if (!href.startsWith("../")) return link;
      const [rel, tail = ""] = href.split(/(?=[#?])/);
      const target = posix.join(posix.dirname(path), rel).replace(/\/$/, "");
      const exists = files.has(target) || [...files.keys()].some((k) => k.startsWith(`${target}/`));
      if (target.startsWith("..") || !exists) {
        problems.push(`G8 structure: ${path} links to ${href}, which is not in the tree … add a patch in port/patches.mjs`);
        return link;
      }
      rewritten++;
      return `](${posix.join(out, target)}${tail})`;
    }));
  }

  // Only skills and agents are followed as instructions. README, docs/ and automations/ describe Cursor itself and are read as reference.
  let residue = 0;
  for (const path of [...files.keys()].filter((p) => p.endsWith(".md") && /^(skills|agents)\//.test(p))) {
    text(path).split("\n").forEach((line, i) => {
      if (!RESIDUE.test(line) || all.some((t) => t.re.test(line))) return;
      residue++;
      problems.push(`G9 residue: ${path}:${i + 1} names Cursor and no term covers it: ${line.trim().slice(0, 100)} … add a PORT_TERMS entry and its ROWS line in port/terms.mjs`);
    });
  }
  check();

  files.set("roles.json", { bytes: Buffer.from(`${JSON.stringify({ roles: roleList }, null, 2)}\n`), exec: false });
  return { files, census: `terms ${all.length + (ROUTE_KEY ? 1 : 0)}, skills ${skills.length}, wrapped ${wrapped} (spawning ${spawning}), links rewritten ${rewritten}, adapter pointers removed ${pointers}, dangling 0, residue ${residue}, roles ${roleList.length}` };
}

/** G11: every `pstack-hc` command and flag the manual names exists in COMMANDS, the reverse, every FIELDS flag is a spawn flag, and any command/flag named in port/contract.md exists in COMMANDS. Run by the unit test, which can import src/main.ts. */
export function manualGate(manual, commands, fields, contract = "") {
  const problems = [];
  const extract = (doc) => {
    // A double-backtick span quotes text that holds backticks, such as the ping.
    const spans = [...doc.matchAll(/```[^\n]*\n([\s\S]*?)```|`` ([\s\S]+?) ``|`([^`]+)`/g)].flatMap((m) => (m[1] !== undefined ? m[1].split("\n") : [m[2] ?? m[3]]));
    // hc, herdr-app and git have flags of their own, which COMMANDS does not list.
    const ours = spans.map((s) => s.replace(/(?<![\w-])(?:hc|herdr-app|git) [^`]*/g, ""));
    return {
      named: new Set(ours.flatMap((s) => [...s.matchAll(/(?:^|[\s[])(--[a-z][a-z-]*)/g)].map((m) => m[1]))),
      cmds: new Set(ours.flatMap((s) => [...s.matchAll(/(?:pstack-hc|\{\{bin\}\}) ([a-z]+)/g)].map((m) => m[1]))),
    };
  };
  const { named, cmds } = extract(manual);
  const flags = new Set(Object.values(commands).flatMap((c) => Object.keys(c.flags)));
  for (const f of named) if (!flags.has(f) && f !== "--skill" && f !== "--help") problems.push(`G11 manual: port/manual.md names ${f}, which no command in COMMANDS has … add it to src/main.ts or drop it from the manual`);
  for (const f of flags) if (!named.has(f)) problems.push(`G11 manual: COMMANDS has ${f}, which port/manual.md never names … document it in port/manual.md`);
  for (const c of cmds) if (!(c in commands)) problems.push(`G11 manual: port/manual.md names \`pstack-hc ${c}\`, which COMMANDS lacks … add it to src/main.ts or drop it from the manual`);
  for (const c of Object.keys(commands)) if (!cmds.has(c)) problems.push(`G11 manual: COMMANDS has ${c}, which port/manual.md never shows as \`pstack-hc ${c}\` … document it in port/manual.md`);
  for (const [field, flag] of Object.entries(fields)) {
    if (flag && !(flag in (commands.spawn?.flags ?? {}))) problems.push(`G11 manual: FIELDS maps ${field} to ${flag}, which spawn does not parse … add it to COMMANDS.spawn in src/main.ts`);
  }
  if (contract) {
    const c = extract(contract);
    for (const f of c.named) if (!flags.has(f) && f !== "--skill" && f !== "--help") problems.push(`G11 contract: port/contract.md names ${f}, which no command in COMMANDS has … add it to src/main.ts or drop it from the contract`);
    for (const cmd of c.cmds) if (!(cmd in commands)) problems.push(`G11 contract: port/contract.md names \`pstack-hc ${cmd}\`, which COMMANDS lacks … add it to src/main.ts or drop it from the contract`);
  }
  return problems;
}

export function parseArgs(argv) {
  const pos = [];
  let embed = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--embed") embed = argv[++i] ?? "";
    else if (argv[i].startsWith("--embed=")) embed = argv[i].slice("--embed=".length);
    else pos.push(argv[i]);
  }
  const [src, out, portDir = join(import.meta.dirname, "port")] = pos;
  if (!src || !out || pos.length > 3 || embed === "") {
    throw new Gate("usage: node generate.mjs <upstream source> <out> [port dir] [--embed PATH]");
  }
  if (embed !== null && !embed.startsWith("/")) {
    throw new Gate(`--embed must be an absolute path: ${JSON.stringify(embed)}`);
  }
  return { src, out: resolve(out), portDir: resolve(portDir), embed: embed === null ? resolve(out) : embed.replace(/\/+$/, "") };
}

async function main(argv) {
  const { src, out, portDir, embed } = parseArgs(argv);
  const { files, census } = await build(src, embed, portDir);
  for (const [path, { bytes, exec }] of files) {
    mkdirSync(dirname(join(out, path)), { recursive: true });
    writeFileSync(join(out, path), bytes);
    chmodSync(join(out, path), exec ? 0o755 : 0o644);
  }
  console.log(census);
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  await main(process.argv.slice(2)).catch((e) => {
    if (!(e instanceof Gate)) throw e;
    for (const line of e.message.split("\n")) console.log(line.startsWith("FAIL") || line.startsWith("usage") ? line : `FAIL ${line}`);
    process.exit(1);
  });
}
