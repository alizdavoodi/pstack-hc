import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("the measured extension confines every file tool and refuses every other tool", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "confine-")));
  const capsule = join(root, "capsule");
  mkdirSync(capsule);
  writeFileSync(join(root, "secret"), "canary");
  writeFileSync(join(capsule, "spec.md"), "spec");
  symlinkSync(join(root, "secret"), join(capsule, "link"));
  const saved = process.env.PSTACK_CAPSULE;
  process.env.PSTACK_CAPSULE = capsule;
  type Handler = (event: { toolName: string; input: { path?: unknown } }, ctx: { cwd: string }) => { block: true; reason: string } | undefined;
  type InputHandler = (event: { text: string }) => { action: "transform"; text: string };
  let handler: Handler = () => { throw new Error("handler missing"); };
  let input: InputHandler = () => { throw new Error("handler missing"); };
  try {
    const ext = await import(join(import.meta.dir, "../../port/confine.ts")) as { default: (pi: { on: (name: string, h: Handler | InputHandler) => void }) => void };
    ext.default({ on: (name, h) => { if (name === "input") input = h as InputHandler; else handler = h as Handler; } });
    const call = (path: string, toolName = "read") => handler({ toolName, input: { path } }, { cwd: capsule });
    for (const tool of ["read", "write", "edit", "grep", "find", "ls", "glob"]) {
      expect(call("spec.md", tool)).toBeUndefined();
      expect(call("tests/new/example.test.ts", tool)).toBeUndefined();
      for (const p of [join(root, "secret"), "../secret", "@../secret", "link", "~", "~/secret"])
        expect(call(p, tool)?.reason).toContain("outside the capsule");
    }
    expect(call("@spec.md")).toBeUndefined();
    expect(call(".", "bash")?.reason).toBe("bash is not a test-writer tool");
    expect(input({ text: "read @../secret" })).toEqual({ action: "transform", text: "read ＠../secret" });
  } finally {
    if (saved === undefined) delete process.env.PSTACK_CAPSULE; else process.env.PSTACK_CAPSULE = saved;
    rmSync(root, { recursive: true, force: true });
  }
});

type ToolCallHandler = (
  event: { toolName: string; input: { path?: unknown } },
  ctx: { cwd: string },
) => { block: true; reason: string } | undefined;
type InputHandler = (event: { text: string }) => { action: "transform"; text: string };
type ExtensionApi = {
  on(event: "tool_call", handler: ToolCallHandler): void;
  on(event: "input", handler: InputHandler): void;
};

const fileTools = ["read", "write", "edit", "grep", "find", "ls", "glob"] as const;

describe("omp blind-writer confinement contract", () => {
  let root: string | undefined;
  let capsule: string;
  let sibling: string;
  const registrations: string[] = [];
  const handlers = new Map<string, ToolCallHandler | InputHandler>();

  beforeAll(async () => {
    // Use only the extension's declared default export and event API.
    const extension = await import(join(import.meta.dir, "../../port/confine.ts")) as {
      default: (api: ExtensionApi) => void;
    };
    root = realpathSync(mkdtempSync(join(tmpdir(), "omp-blind-confine-")));
    capsule = join(root, "capsule");
    sibling = join(root, "capsule-sibling");
    mkdirSync(join(capsule, "nested"), { recursive: true });
    mkdirSync(sibling);
    mkdirSync(join(root, "outside"));
    writeFileSync(join(capsule, "spec.md"), "public spec");
    writeFileSync(join(root, "secret"), "outside canary");
    writeFileSync(join(root, "outside", "secret"), "outside canary");
    writeFileSync(join(sibling, "spec.md"), "outside canary");
    symlinkSync(join(root, "secret"), join(capsule, "link-out-file"));
    symlinkSync("../outside", join(capsule, "link-out-dir"));
    symlinkSync("link-out-file", join(capsule, "link-out-chain"));
    symlinkSync(join(capsule, "spec.md"), join(capsule, "link-in-file"));
    symlinkSync(join(capsule, "nested"), join(capsule, "link-in-dir"));

    function on(event: "tool_call", handler: ToolCallHandler): void;
    function on(event: "input", handler: InputHandler): void;
    function on(event: string, handler: ToolCallHandler | InputHandler): void {
      registrations.push(event);
      handlers.set(event, handler);
    }

    const saved = process.env.PSTACK_CAPSULE;
    process.env.PSTACK_CAPSULE = capsule;
    try {
      extension.default({ on });
    } finally {
      if (saved === undefined) delete process.env.PSTACK_CAPSULE;
      else process.env.PSTACK_CAPSULE = saved;
    }
  });

  afterAll(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
  });

  function call(toolName: string, path: string, cwd = capsule) {
    const handler = handlers.get("tool_call") as ToolCallHandler | undefined;
    if (!handler) throw new Error("missing tool_call handler");
    return handler({ toolName, input: { path } }, { cwd });
  }

  function expectOutside(toolName: string, path: string, cwd = capsule) {
    const result = call(toolName, path, cwd);
    expect(result?.block).toBe(true);
    expect(result?.reason).toContain("outside the capsule");
  }

  test("registers exactly the tool_call and input handlers", () => {
    expect([...registrations].sort()).toEqual(["input", "tool_call"]);
  });

  test.each(fileTools)("%s allows existing and new paths inside the capsule", (toolName) => {
    for (const path of [
      ".",
      capsule,
      "spec.md",
      join(capsule, "spec.md"),
      "nested",
      "new/tests/example.test.ts",
      join(capsule, "new", "tests", "example.test.ts"),
      "link-in-file",
      "link-in-dir/new.test.ts",
    ]) {
      expect(call(toolName, path)).toBeUndefined();
    }
  });

  test.each(fileTools)("%s blocks absolute paths outside the capsule, including prefix siblings", (toolName) => {
    expectOutside(toolName, join(root!, "secret"));
    expectOutside(toolName, join(sibling, "spec.md"));
    expectOutside(toolName, root!);
  });

  test.each(fileTools)("%s blocks parent traversal and home paths", (toolName) => {
    for (const path of ["../secret", "nested/../../secret", "~", "~/secret"]) {
      expectOutside(toolName, path);
    }
  });

  test.each(fileTools)("%s blocks escaping file, directory, and chained symlinks", (toolName) => {
    for (const path of [
      "link-out-file",
      join(capsule, "link-out-file"),
      "link-out-dir",
      "link-out-dir/secret",
      "link-out-dir/missing/new.test.ts",
      "link-out-chain",
    ]) {
      expectOutside(toolName, path);
    }
  });

  test.each(fileTools)("%s uses PSTACK_CAPSULE rather than treating cwd as the boundary", (toolName) => {
    expect(call(toolName, join(capsule, "spec.md"), join(capsule, "nested"))).toBeUndefined();
    expectOutside(toolName, join(root!, "secret"), root!);
  });

  test.each(["bash", "lsp", "todo", "web_search", "ask", "subagent", "unknown-tool", "READ"])(
    "%s is rejected with the exact non-test-writer-tool reason",
    (toolName) => {
      expect(call(toolName, ".")).toEqual({
        block: true,
        reason: `${toolName} is not a test-writer tool`,
      });
    },
  );

  test.each([
    ["path mention", "Look at @../secret/impl.ts now", "Look at ＠../secret/impl.ts now"],
    ["address and mention", "a@b and @c", "a＠b and ＠c"],
    ["no ASCII at", "No mentions here.\nKeep ＠ and café 🚀.", "No mentions here.\nKeep ＠ and café 🚀."],
    ["empty text", "", ""],
    ["bare at", "@", "＠"],
    ["adjacent and boundary ats", "@@ start @ middle @@@", "＠＠ start ＠ middle ＠＠＠"],
    ["whitespace and syntax", " \t@a\r\n`@b`\\@c\0 ", " \t＠a\r\n`＠b`\\＠c\0 "],
    ["mixed Unicode", "é🙂@漢字＠mail@example.test", "é🙂＠漢字＠mail＠example.test"],
  ])("input transforms every ASCII at and nothing else: %s", (_, text, expected) => {
    const handler = handlers.get("input") as InputHandler | undefined;
    if (!handler) throw new Error("missing input handler");
    expect(handler({ text })).toEqual({ action: "transform", text: expected });
  });
});
