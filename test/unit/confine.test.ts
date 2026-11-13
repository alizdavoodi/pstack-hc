import { expect, test } from "bun:test";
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
