import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

const FILE_TOOLS = new Set(["read", "write", "edit", "grep", "find", "ls", "glob"]);

/** The real path of p, or of its deepest existing ancestor plus the rest, so a new file is judged by its real parent. */
function real(p: string): string {
  try { return realpathSync(p); } catch { const d = dirname(p); return d === p ? p : join(real(d), basename(p)); }
}

export default function (pi: ExtensionAPI) {
  const root = realpathSync(process.env.PSTACK_CAPSULE ?? process.cwd());
  pi.on("tool_call", (event, ctx) => {
    if (!FILE_TOOLS.has(event.toolName)) return { block: true, reason: `${event.toolName} is not a test-writer tool` };
    let p = String((event.input as { path?: unknown }).path ?? ".").trim().replace(/^@/, "");
    if (p === "~" || p.startsWith("~/")) p = join(homedir(), p.slice(1));
    const target = real(isAbsolute(p) ? p : resolve(ctx.cwd, p));
    if (target !== root && !target.startsWith(root + sep)) return { block: true, reason: `outside the capsule: ${p}` };
  });
  // omp expands an @path mention in a typed message by reading that file itself, before any tool call; pi does not.
  pi.on("input", (event) => ({ action: "transform", text: event.text.replaceAll("@", "＠") }));
}
