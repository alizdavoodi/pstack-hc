import { assert, choice, host, knownBug, test, type Choice } from "@anomaly/tear/mbt";
import { createHash } from "node:crypto";
import {
  lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync,
  statSync, symlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  claim, completeBlind, readChildFiles, sealBlind,
  type CapsuleInputs, type ChildName, type Launch,
} from "../src/child.ts";
import type { AbsPath } from "../src/config.ts";
import type { HcTerminal, Terminal } from "../src/hc.ts";
import type { RoleName } from "../src/roles.ts";
import type { RelPath } from "../src/test-task.ts";

type Act =
  | { op: "writeTest"; name: "a.test.ts" | "b.test.ts" }
  | { op: "writeReport" }
  | { op: "deleteDotPstack" }
  | { op: "deleteReport" }
  | { op: "symlinkInDest" }
  | { op: "complete" }
  | { op: "seal" }
  | { op: "confineNullInput" };

type Reply =
  | { op: "writeTest" }
  | { op: "writeReport" }
  | { op: "deleteDotPstack" }
  | { op: "deleteReport" }
  | { op: "symlinkInDest" }
  | { op: "complete"; ok: boolean; error?: string; doneRounds?: number }
  | { op: "seal"; ok: boolean; error?: string; count?: number; ignored?: readonly string[] }
  | { op: "confineNullInput"; ok: boolean; blocked?: boolean; error?: string };

interface Snap {
  doneRounds: number;
  hasReport: boolean;
  hasDotPstack: boolean;
  sealedFiles: string[];
  sealedLeakedSecret: boolean;
  lastError: { op: string; msg: string } | null;
}

interface App {
  root: AbsPath;
  dir: AbsPath;
  capsule: AbsPath;
  secretFile: AbsPath;
  launch: Launch;
  stalledTerm: HcTerminal;
  toolCallHandler: (event: { toolName: string; input: unknown }, ctx: { cwd: string }) => { block?: boolean; reason?: string } | undefined;
  lastError: { op: string; msg: string } | null;
}

const SECRET = "TOP_SECRET_OUTSIDE_CAPSULE";
const SPEC_BODY = "# Spec\nDo the thing.\n";

function gitBlobSha1(bytes: Buffer): string {
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

function backdateMarkers(dir: string, ms: number): void {
  const past = new Date(ms);
  for (const name of readdirSync(dir)) {
    if (/^(done|collected)-\d+\.json$/.test(name)) {
      utimesSync(join(dir, name), past, past);
    }
  }
}

const capsuleHost = host<App, Act, Reply, Snap>({
  async open() {
    const root = mkdtempSync(join(tmpdir(), "pstack-tear-blind-")) as AbsPath;
    const run = join(root, "run") as AbsPath;
    const dir = join(run, "test-writer-1-t1") as AbsPath;
    const capsule = join(dir, "capsule") as AbsPath;
    const secretFile = join(root, "outside-secret.txt") as AbsPath;
    writeFileSync(secretFile, SECRET);

    const dest = "tests" as RelPath;
    const launch: Launch = {
      name: "test-writer-1-t1" as ChildName,
      role: "test writer" as RoleName,
      seat: { cli: "pi", model: "claude-opus", effort: "high", family: "anthropic", via: "role", pinned: true },
      attempt: 1,
      replaces: null,
      argv: ["pi"],
      dir,
      cwd: capsule,
      bin: "/bin/pstack-hc" as AbsPath,
      readonly: false,
      isolate: null,
      persona: null,
      blind: { base: "0".repeat(40), capsule, dest },
      maySpawn: false,
      depth: 1,
      lifecycle: "retain",
      parent: "t1" as Terminal,
    };
    await claim(run, launch);

    const specBytes = Buffer.from(SPEC_BODY);
    const inputs: CapsuleInputs = {
      repo: root,
      base: "0".repeat(40),
      dest,
      files: [{ path: "SPEC.md" as RelPath, kind: "spec", blob: gitBlobSha1(specBytes) }],
    };
    writeFileSync(join(dir, "test-task.json"), JSON.stringify(inputs, null, 2) + "\n");
    writeFileSync(join(dir, "started.json"), JSON.stringify({ terminal: "t9", sent: true, turn: 1 }) + "\n");
    mkdirSync(join(capsule, ".pstack"), { recursive: true });
    mkdirSync(join(capsule, dest), { recursive: true });
    writeFileSync(join(capsule, "SPEC.md"), specBytes);
    writeFileSync(
      join(capsule, ".pstack", "manifest.json"),
      JSON.stringify({ base: inputs.base, dest: inputs.dest, files: inputs.files }, null, 2) + "\n",
    );

    const stalledTerm: HcTerminal = {
      address: "t9" as Terminal,
      name: launch.name,
      live: true,
      status: { state: "done", msg: null, app: "pi", kind: null },
      turn: 2,
      parent: "t1" as Terminal,
      labels: {},
      argv: ["pi"],
      firstSent: true,
      created: 1,
      session: null,
    };

    // Register port/confine.ts with a minimal ExtensionAPI collector.
    let toolCallHandler: App["toolCallHandler"] = () => undefined;
    const prevEnv = process.env.PSTACK_CAPSULE;
    process.env.PSTACK_CAPSULE = capsule;
    try {
      const ext = await import(join(import.meta.dir, "../port/confine.ts")) as {
        default: (pi: { on: (event: string, fn: App["toolCallHandler"]) => void }) => void;
      };
      ext.default({
        on(event: string, fn: App["toolCallHandler"]) {
          if (event === "tool_call") toolCallHandler = fn;
        },
      });
    } finally {
      if (prevEnv === undefined) delete process.env.PSTACK_CAPSULE;
      else process.env.PSTACK_CAPSULE = prevEnv;
    }

    return { root, dir, capsule, secretFile, launch, stalledTerm, toolCallHandler, lastError: null };
  },

  async act(app, a) {
    app.lastError = null;
    if (a.op === "writeTest") {
      mkdirSync(join(app.capsule, "tests"), { recursive: true });
      writeFileSync(join(app.capsule, "tests", a.name), `// test ${a.name}\n`);
      return { op: "writeTest" };
    }
    if (a.op === "writeReport") {
      mkdirSync(join(app.capsule, ".pstack"), { recursive: true });
      const rep = join(app.capsule, ".pstack", "report.md");
      writeFileSync(rep, "Wrote tests.\n");
      backdateMarkers(app.dir, statSync(rep).mtimeMs - 5_000);
      return { op: "writeReport" };
    }
    if (a.op === "deleteDotPstack") {
      rmSync(join(app.capsule, ".pstack"), { recursive: true, force: true });
      return { op: "deleteDotPstack" };
    }
    if (a.op === "deleteReport") {
      rmSync(join(app.capsule, ".pstack", "report.md"), { force: true });
      return { op: "deleteReport" };
    }
    if (a.op === "symlinkInDest") {
      mkdirSync(join(app.capsule, "tests"), { recursive: true });
      const linkPath = join(app.capsule, "tests", "leak.test.ts");
      rmSync(linkPath, { force: true });
      symlinkSync(app.secretFile, linkPath);
      return { op: "symlinkInDest" };
    }
    if (a.op === "complete") {
      try {
        const before = await readChildFiles(app.dir);
        const after = await completeBlind(app.launch, app.stalledTerm, before);
        return { op: "complete", ok: true, doneRounds: after.doneRounds };
      } catch (e) {
        const msg = ((e as Error).message ?? String(e)).replaceAll(app.root, "<root>");
        app.lastError = { op: "complete", msg };
        return { op: "complete", ok: false, error: msg };
      }
    }
    if (a.op === "seal") {
      try {
        const res = await sealBlind(app.launch);
        return { op: "seal", ok: true, count: res?.count, ignored: res?.ignored };
      } catch (e) {
        const msg = ((e as Error).message ?? String(e))
          .replaceAll(app.root, "<root>")
          .replace(/\.sealed\.\d+\.[0-9a-f-]+\.tmp/g, ".sealed.<tmp>");
        app.lastError = { op: "seal", msg };
        return { op: "seal", ok: false, error: msg };
      }
    }
    // confineNullInput
    try {
      const res = app.toolCallHandler({ toolName: "read", input: undefined }, { cwd: app.capsule });
      return { op: "confineNullInput", ok: true, blocked: res?.block === true };
    } catch (e) {
      const msg = ((e as Error).message ?? String(e)).replaceAll(app.root, "<root>");
      app.lastError = { op: "confineNullInput", msg };
      return { op: "confineNullInput", ok: false, error: msg };
    }
  },

  async observe(app) {
    const f = await readChildFiles(app.dir);
    let hasDotPstack = false;
    try { hasDotPstack = lstatSync(join(app.capsule, ".pstack")).isDirectory(); } catch {}
    let hasReport = false;
    try { hasReport = lstatSync(join(app.capsule, ".pstack", "report.md")).isFile(); } catch {}
    const sealedFiles: string[] = [];
    let sealedLeakedSecret = false;
    const sealedRoot = join(app.dir, "sealed");
    try {
      const walk = (sub: string) => {
        for (const e of readdirSync(join(sealedRoot, sub), { withFileTypes: true })) {
          const rel = sub ? `${sub}/${e.name}` : e.name;
          if (e.isDirectory()) walk(rel);
          else {
            sealedFiles.push(rel);
            const content = readFileSync(join(sealedRoot, rel), "utf8");
            if (content.includes(SECRET)) sealedLeakedSecret = true;
          }
        }
      };
      walk("");
    } catch {}
    return {
      doneRounds: f.doneRounds,
      hasReport,
      hasDotPstack,
      sealedFiles: sealedFiles.sort(),
      sealedLeakedSecret,
      lastError: app.lastError,
    };
  },

  close(app) {
    rmSync(app.root, { recursive: true, force: true });
  },
});

export default test<Act, Record<string, never>, { capsule: typeof capsuleHost }>({
  id: "blind-capsule-lifecycle",
  maxSteps: 10,
  concurrency: 2,
  hosts: { capsule: capsuleHost },
  state: () => ({}),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.capsule;
    const out: Choice<Act>[] = [
      choice<Act>({ op: "writeTest", name: "a.test.ts" }, 2),
      choice<Act>({ op: "writeTest", name: "b.test.ts" }, 2),
      choice<Act>({ op: "writeReport" }, 3),
      choice<Act>({ op: "deleteDotPstack" }, 1),
      choice<Act>({ op: "deleteReport" }, 1),
      choice<Act>({ op: "symlinkInDest" }, 1),
      choice<Act>({ op: "complete" }, 3),
      choice<Act>({ op: "confineNullInput" }, 1),
    ];
    if (snap.doneRounds > 0 && snap.hasReport) {
      // Offer seal twice so concurrent [seal | seal] happens in a round (e.g. two collect/wait callers).
      out.push(choice<Act>({ op: "seal" }, 3));
      out.push(choice<Act>({ op: "seal" }, 3));
    }
    return out;
  },
  act(w, a) {
    w.hosts.capsule.send(a);
  },
  reply(_w, sent, r) {
    const rep = r as Reply;
    if (sent.action.op === "complete" && rep.op === "complete") {
      assert(rep.ok, "complete-blind-never-throws", `completeBlind threw: ${rep.error}`);
    }
    if (sent.action.op === "seal" && rep.op === "seal") {
      // Ignore expected error if report was deleted concurrently in the same round.
      if (!rep.ok && rep.error?.includes("disappeared before sealing")) return;
      if (!rep.ok && rep.error?.includes("ENOTEMPTY")) {
        knownBug("concurrent-seal-blind-enotempty", { issue: "child.ts:311 rename(next, folder) races with concurrent sealBlind" });
      }
      assert(rep.ok, "seal-blind-safe-under-concurrency", `sealBlind threw: ${rep.error}`);
    }
    if (sent.action.op === "confineNullInput" && rep.op === "confineNullInput") {
      if (!rep.ok) knownBug("confine-null-input-typeerror", { issue: "port/confine.ts:17 reads event.input.path without optional chaining" });
      assert(rep.ok, "confine-handles-missing-input", `confine threw: ${rep.error}`);
    }
  },
  check(w) {
    const snap = w.snapshots.capsule;
    assert(!snap.sealedLeakedSecret, "no-secret-leak-in-seal", "outside secret leaked into sealed/");
    for (const p of snap.sealedFiles) {
      assert(p.startsWith("tests/"), "sealed-files-under-dest", `sealed file outside dest: ${p}`);
    }
  },
});
