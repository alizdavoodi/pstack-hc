import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { plan, respawnLaunch, type Grants, type PlanInput, type SpawnFlags } from "../../src/child.ts";
import { PROFILES, type LaunchOptions } from "../../src/cli/index.ts";
import type { AbsPath, Config, Env } from "../../src/config.ts";
import { hcSocket, type HcTerminal, type Terminal } from "../../src/hc.ts";
import type { Level, ResolvedSeat, RoleName } from "../../src/roles.ts";

const socket = "/hc/core.sock" as AbsPath;
const opencodeSeat: ResolvedSeat = {
  cli: "opencode", model: "ollama-cloud/deepseek-v4.1-flash:1017", effort: "low",
  family: "ollama-cloud", via: "role", pinned: false,
};
const options = (patch: Partial<LaunchOptions> = {}): LaunchOptions => ({
  approvals: "auto", readonly: false, maySpawn: false,
  dir: "/state/c1" as AbsPath, cwd: "/repo" as AbsPath, tree: "/nix/tree/pstack" as AbsPath,
  templates: null, git: null, persona: null, blind: null, piExtensions: [],
  ...patch,
});
const otherSeats: readonly ResolvedSeat[] = [
  { cli: "claude", model: "opus", effort: "high", family: "anthropic", via: "role", pinned: true },
  { cli: "codex", model: "gpt-6.1-sol", effort: "high", family: "openai", via: "role", pinned: true },
  { cli: "pi", model: "openai-codex/gpt-6.1-sol", effort: "high", family: "openai", via: "role", pinned: true },
  { cli: "omp", model: "openai/gpt-6.1-sol", effort: "high", family: "openai", via: "role", pinned: true },
];
const stateWords = (argv: readonly string[]) => argv.filter((word) =>
  word.startsWith("XDG_STATE_HOME=") || word.startsWith("HC_SOCKET="));

const grants: Grants = {
  tree: "/nix/tree/pstack" as AbsPath,
  templates: "/cfg/herdr-core/templates" as AbsPath,
};
const withSocket: Grants = { ...grants, hcSocket: socket };
const cfg: Config = {
  budget: "large", approvals: "auto", onDone: "retain", onDoneByRole: new Map(), roles: new Map(),
  blind: { piExtensions: [] },
};
const self: HcTerminal = {
  address: "t1s3" as Terminal, name: "main", live: true, status: null, turn: 0,
  parent: null, labels: {}, argv: [], firstSent: true, created: 1, session: null,
};
const flags: SpawnFlags = {
  role: "general", briefs: ["b.md"], subagentType: null, readonly: false,
  environment: null, cloudBaseBranch: null, effort: null, seat: null, unlike: null,
  name: null, maySpawn: false, lifecycle: null,
};
const input = (patch: Partial<PlanInput> = {}): PlanInput => ({
  self, role: "general" as RoleName, seats: [opencodeSeat], briefs: ["/b/1.md" as AbsPath],
  flags, cfg, run: "/s/run" as AbsPath, taken: new Set(), cwd: "/repo" as AbsPath,
  repo: { repo: "/repo" as AbsPath, common: "/repo/.git" as AbsPath, signs: false },
  bin: "/nix/out/bin/pstack-hc" as AbsPath, grants, gitReadonly: false, blind: null,
  ...patch,
});

// Spec clauses 1–3: only the two supplied environment values select a socket.
describe("hc socket selection contract", () => {
  test("an absolute HC_SOCKET wins, and is returned unchanged", () => {
    for (const primary of ["/hc/operator.sock", "/", "/hc/a/../operator.sock", "/hc/core with spaces.sock"]) {
      expect(hcSocket({ HC_SOCKET: primary, HC_TERMINAL_SOCKET: "/hc/terminal.sock" })).toBe(primary);
      expect(hcSocket({ HC_SOCKET: primary })).toBe(primary);
    }
  });

  test("an absent, empty, or relative HC_SOCKET falls back to an absolute HC_TERMINAL_SOCKET", () => {
    for (const primary of [undefined, "", "rel.sock", "./core.sock", "../core.sock"]) {
      expect(hcSocket({ HC_SOCKET: primary, HC_TERMINAL_SOCKET: "/a.sock" })).toBe("/a.sock");
    }
  });

  test("no usable absolute socket returns null, without deriving a path from XDG_STATE_HOME", () => {
    const environments: Env[] = [{}];
    for (const primary of [undefined, "", "rel.sock", "./core.sock"]) {
      for (const terminal of [undefined, "", "terminal.sock", "../terminal.sock"]) {
        environments.push({ HC_SOCKET: primary, HC_TERMINAL_SOCKET: terminal });
      }
    }
    for (const env of environments) {
      expect(hcSocket(env)).toBeNull();
      expect(hcSocket({ ...env, XDG_STATE_HOME: "/operator/state", HOME: "/operator" })).toBeNull();
    }
  });
});

describe("opencode isolated state launch contract", () => {
  test("socket-aware argv inserts the state and socket words in order, retaining the exact config word", () => {
    for (const approvals of ["auto", "full"] as const) {
      for (const readonly of [false, true]) {
        for (const persona of [null, "/trusted/persona's instructions.md" as AbsPath]) {
          const baseOptions = options({ approvals, readonly, persona });
          const before = PROFILES.opencode.launch(opencodeSeat, baseOptions);
          const after = PROFILES.opencode.launch(opencodeSeat, { ...baseOptions, hcSocket: socket });
          expect(before[0]).toBe("env");
          expect(before[1]!.startsWith("OPENCODE_CONFIG_CONTENT=")).toBe(true);
          expect(after).toEqual([
            "env", before[1]!, "XDG_STATE_HOME=/state/c1/xdg-state", "HC_SOCKET=/hc/core.sock",
            "opencode", "--standalone", ...(approvals === "full" ? ["--auto"] : []),
          ]);
          expect(JSON.parse(after[1]!.slice("OPENCODE_CONFIG_CONTENT=".length))).toEqual(
            JSON.parse(before[1]!.slice("OPENCODE_CONFIG_CONTENT=".length)),
          );
        }
      }
    }
  });

  test("without a socket argv retains its legacy shape and contains neither environment assignment", () => {
    for (const approvals of ["auto", "full"] as const) {
      const argv = PROFILES.opencode.launch(opencodeSeat, options({ approvals }));
      expect(argv[0]).toBe("env");
      expect(argv[1]!.startsWith("OPENCODE_CONFIG_CONTENT=")).toBe(true);
      expect(argv.slice(2)).toEqual(["opencode", "--standalone", ...(approvals === "full" ? ["--auto"] : [])]);
      expect(stateWords(argv)).toEqual([]);
    }
  });

  test("the isolated folder is join(dir, xdg-state), including trailing separators and spaces", () => {
    for (const dir of ["/different/run/child", "/state/c1/", "/", "/state/run with spaces/child's dir"]) {
      const customSocket = "/hc/core with spaces.sock" as AbsPath;
      const argv = PROFILES.opencode.launch(opencodeSeat, options({ dir: dir as AbsPath, hcSocket: customSocket }));
      expect(stateWords(argv)).toEqual([`XDG_STATE_HOME=${join(dir, "xdg-state")}`, `HC_SOCKET=${customSocket}`]);
      expect(argv[2]).toBe(`XDG_STATE_HOME=${join(dir, "xdg-state")}`);
      expect(argv[3]).toBe(`HC_SOCKET=${customSocket}`);
    }
  });

  test("socket-aware launches preserve config and parse the same model and effort as legacy launches", () => {
    const efforts: readonly (Level | null)[] = [null, "off", "minimal", "low", "medium", "high", "xhigh", "max"];
    for (const model of [null, "ollama-cloud/deepseek-v4.1-flash:1017", "openai/gpt-6.1-sol"]) {
      for (const effort of efforts) {
        const seat: ResolvedSeat = { ...opencodeSeat, model, effort };
        const before = PROFILES.opencode.launch(seat, options());
        const after = PROFILES.opencode.launch(seat, options({ hcSocket: socket }));
        expect(after[1]).toBe(before[1]);
        expect(PROFILES.opencode.parse(after)).toEqual(PROFILES.opencode.parse(before));
        expect(PROFILES.opencode.parse(after)).toEqual({ model, effort: model === null ? null : effort });
      }
    }
  });

  test("claude, codex, pi and omp ignore the socket option entirely", () => {
    for (const seat of otherSeats) {
      for (const approvals of ["auto", "full"] as const) {
        for (const readonly of [false, true]) {
          const baseOptions = options({ approvals, readonly });
          const profile = PROFILES[seat.cli];
          const before = profile.launch(seat, baseOptions);
          const after = profile.launch(seat, { ...baseOptions, hcSocket: socket });
          expect(after).toEqual(before);
          expect(stateWords(after)).toEqual([]);
        }
      }
    }
  });
});

describe("opencode socket grants through plan and respawn", () => {
  test("plan forwards the grant to the documented child's own state folder", () => {
    const launch = plan(input({ grants: withSocket }))[0]!.launch;
    expect(launch.name as string).toBe("general-1-t1s3");
    expect(launch.dir as string).toBe("/s/run/general-1-t1s3");
    expect(stateWords(launch.argv)).toEqual([
      "XDG_STATE_HOME=/s/run/general-1-t1s3/xdg-state", "HC_SOCKET=/hc/core.sock",
    ]);
  });

  test("every opencode launch in a multi-child plan uses its own dir under the selected run", () => {
    const launches = plan(input({
      run: "/s/another run" as AbsPath, grants: withSocket,
      seats: [opencodeSeat, { ...opencodeSeat, model: "openai/gpt-6.1-sol", effort: "high" }],
      briefs: ["/b/1.md", "/b/2.md"] as AbsPath[],
    })).map((p) => p.launch);
    expect(launches).toHaveLength(4);
    expect(new Set(launches.map((launch) => launch.dir)).size).toBe(4);
    for (const launch of launches) {
      expect(stateWords(launch.argv)).toEqual([`XDG_STATE_HOME=${join(launch.dir, "xdg-state")}`, `HC_SOCKET=${socket}`]);
      expect(launch.dir as string).toBe(join("/s/another run", launch.name));
    }
  });

  test("respawn onto opencode uses each retry's own folder instead of its predecessor's", () => {
    // Both a same-CLI retry and a fallback onto opencode must carry the grant.
    for (const firstSeat of [opencodeSeat, otherSeats[1]!]) {
      const first = plan(input({ seats: [firstSeat], grants: withSocket }))[0]!.launch;
      const retry = respawnLaunch(first, opencodeSeat, cfg, "/s/run" as AbsPath, withSocket);
      expect(retry.name as string).toBe("general-1r1-t1s3");
      expect(retry.dir as string).toBe("/s/run/general-1r1-t1s3");
      expect(stateWords(retry.argv)).toEqual([
        "XDG_STATE_HOME=/s/run/general-1r1-t1s3/xdg-state", "HC_SOCKET=/hc/core.sock",
      ]);
      const next = respawnLaunch(retry, opencodeSeat, cfg, "/s/run" as AbsPath, withSocket);
      expect(stateWords(next.argv)).toEqual([
        `XDG_STATE_HOME=${join(next.dir, "xdg-state")}`, "HC_SOCKET=/hc/core.sock",
      ]);
      expect(next.dir).not.toBe(first.dir);
      expect(next.dir).not.toBe(retry.dir);
      expect(next.argv).not.toContain(`XDG_STATE_HOME=${join(retry.dir, "xdg-state")}`);
    }
  });

  test("fallback from opencode to every other CLI carries neither state nor socket word", () => {
    const first = plan(input({ grants: withSocket }))[0]!.launch;
    for (const seat of otherSeats) {
      const retry = respawnLaunch(first, seat, cfg, "/s/run" as AbsPath, withSocket);
      const withoutSocket = respawnLaunch(first, seat, cfg, "/s/run" as AbsPath, grants);
      expect(stateWords(retry.argv)).toEqual([]);
      expect(retry.argv).toEqual(withoutSocket.argv);
    }
  });

  test("grants without a socket keep both initial and retry opencode argv free of either word", () => {
    const first = plan(input())[0]!.launch;
    const retry = respawnLaunch(first, opencodeSeat, cfg, "/s/run" as AbsPath, grants);
    for (const launch of [first, retry]) {
      expect(stateWords(launch.argv)).toEqual([]);
      expect(launch.argv[0]).toBe("env");
      expect(launch.argv[1]!.startsWith("OPENCODE_CONFIG_CONTENT=")).toBe(true);
      expect(launch.argv.slice(2)).toEqual(["opencode", "--standalone"]);
    }
  });
});
