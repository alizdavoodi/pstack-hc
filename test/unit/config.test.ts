import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configPath, lifecycleFor, loadConfig, locate, parseConfig } from "../../src/config.ts";
import { parseRole, parseRolesFile } from "../../src/roles.ts";

const rf = parseRolesFile(await Bun.file(`${import.meta.dir}/fixtures/core/roles.json`).json());
const errorsOf = (toml: string): string[] => {
  try { parseConfig(toml, rf); } catch (e) { return (e as Error).message.split("\n"); }
  throw new Error("expected parseConfig to throw");
};

describe("parseConfig", () => {
  test("an empty file takes every default", () => {
    const c = parseConfig("", rf);
    expect([c.budget, c.approvals, c.onDone, c.roles.size, c.onDoneByRole.size]).toEqual(["large", "auto", "retain", 0, 0]);
  });

  test("non-default values and seat lists parse", () => {
    const c = parseConfig(`
budget = "medium"
approvals = "full"
on_done = "remove"
[on_done_by_role]
"how explorer" = "retain"
[roles]
"arena runners" = ["claude:opus xhigh", "codex:gpt-6.1-sol xhigh"]
fallback = ["codex:gpt-6.1-sol high", "inherit-parent"]
general = "inherit-parent"
`, rf);
    expect([c.budget, c.approvals, c.onDone]).toEqual(["medium", "full", "remove"]);
    expect(c.roles.get(parseRole("arena runners", rf))).toEqual([
      { kind: "model", cli: "claude", model: "opus", effort: "xhigh" }, { kind: "model", cli: "codex", model: "gpt-6.1-sol", effort: "xhigh" }]);
    expect(c.roles.get(parseRole("general", rf))).toEqual([{ kind: "inherit" }]);
  });

  test("every problem is one line naming its key, all reported together", () => {
    expect(errorsOf(`
budget = "huge"
approvals = 3
colour = "red"
on_done = "keep"
[on_done_by_role]
"how explorer" = "delete"
"nobody" = "remove"
[roles]
"judgment and prose" = "claude"
"made up" = "claude:opus"
"arena runners" = []
"how explorer" = ["claude:opus", "codex:gpt"]
general = "inherit-parent max"
`)).toEqual([
      `colour: unknown key`,
      `budget: "huge" is not one of unlimited | large | medium | small`,
      `approvals: 3 is not one of auto | full`,
      `on_done: "keep" is not one of remove | retain`,
      `on_done_by_role."how explorer": "delete" is not one of remove | retain`,
      `on_done_by_role."nobody": unknown role "nobody"`,
      `roles."judgment and prose": malformed seat "claude": want "<cli>:<model> [effort]" or "inherit-parent"`,
      `roles."made up": unknown role "made up"`,
      `roles."arena runners": want a seat string or a non-empty list of them`,
      `roles."how explorer": a single role takes one seat, not a list`,
      `roles."general": malformed seat "inherit-parent max": want "<cli>:<model> [effort]" or "inherit-parent"`,
    ]);
  });

  test("a TOML syntax error is reported as one line", () => {
    expect(errorsOf(`budget = `)[0]).toStartWith("config.toml: ");
  });
});

describe("lifecycle precedence", () => {
  const c = parseConfig(`on_done = "remove"\n[on_done_by_role]\n"how explorer" = "retain"`, rf);
  const dflt = parseConfig("", rf);
  test("flag, then on_done_by_role, then on_done, then retain", () => {
    expect(lifecycleFor(c, parseRole("how explorer", rf), "remove")).toBe("remove");
    expect(lifecycleFor(c, parseRole("how explorer", rf), null)).toBe("retain");
    expect(lifecycleFor(c, parseRole("general", rf), null)).toBe("remove");
    expect(lifecycleFor(dflt, parseRole("general", rf), null)).toBe("retain");
  });
});

test("packaged locations require compiled binary with sibling data; symlink and wrapper overrides work independently", async () => {
  const prefix = await realpath(await mkdtemp(join(tmpdir(), "pstack-hc-locations-")));
  const binDir = join(prefix, "bin");
  const exe = join(binDir, "pstack-hc");
  const alias = join(prefix, "brew-bin/pstack-hc");
  const tree = join(prefix, "share/pstack-hc/pstack");
  await mkdir(binDir, { recursive: true });
  await writeFile(exe, "");
  await mkdir(join(prefix, "brew-bin"), { recursive: true });
  await symlink(exe, alias);
  const compiled = { exe, compiled: true };
  const viaSymlink = { exe: alias, compiled: true };
  const source = { exe, compiled: false };
  expect(locate({}, compiled).pstack).toBeNull();
  await mkdir(tree, { recursive: true });
  await writeFile(join(tree, "roles.json"), "{}");
  expect(locate({}, compiled)).toMatchObject({ pstack: tree, bin: exe });
  expect(locate({}, viaSymlink)).toMatchObject({ pstack: tree, bin: exe });
  expect(locate({ PSTACK_HC_BIN: "/wrapper" }, compiled)).toMatchObject({ pstack: tree, bin: "/wrapper" });
  expect(locate({ PSTACK_HC_TREE: "/data" }, compiled)).toMatchObject({ pstack: "/data/pstack", bin: exe });
  expect(locate({}, source)).toMatchObject({ pstack: null, bin: null });
});

describe("config file location", () => {
  test("XDG_CONFIG_HOME wins over HOME", () => {
    expect(String(configPath({ XDG_CONFIG_HOME: "/x", HOME: "/h" }))).toBe("/x/pstack-hc/config.toml");
    expect(String(configPath({ XDG_CONFIG_HOME: "", HOME: "/h" }))).toBe("/h/.config/pstack-hc/config.toml");
    expect(() => configPath({})).toThrow(/neither/);
  });

  test("loadConfig reads the file, names it in errors, and says how to create a missing one", async () => {
    const xdg = await mkdtemp(join(tmpdir(), "pstack-hc-config-"));
    await expect(loadConfig({ XDG_CONFIG_HOME: xdg }, rf)).rejects.toThrow(/no config at .*; run pstack-hc setup/);
    await mkdir(join(xdg, "pstack-hc"));
    await writeFile(join(xdg, "pstack-hc", "config.toml"), `budget = "small"`);
    expect((await loadConfig({ XDG_CONFIG_HOME: xdg }, rf)).budget).toBe("small");
    await writeFile(join(xdg, "pstack-hc", "config.toml"), `budget = "tiny"`);
    await expect(loadConfig({ XDG_CONFIG_HOME: xdg }, rf)).rejects.toThrow(/config\.toml:\nbudget: "tiny"/);
  });
});
