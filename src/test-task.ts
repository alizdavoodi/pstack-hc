import { isAbsolute } from "node:path";

export type RelPath = string & { readonly __rel: unique symbol };
export type TestTask = {
  version: 1; base: string; spec: RelPath; dest: RelPath;
  context: {
    declarations: readonly RelPath[]; examples: readonly RelPath[];
    support: readonly RelPath[]; docs: readonly RelPath[];
  };
};
export type CapsuleFile = { path: RelPath; kind: "spec" | "declaration" | "example" | "support" | "doc"; blob: string };

export function parseRelPath(v: unknown, key: string): RelPath {
  if (typeof v !== "string" || !v || isAbsolute(v) || /[\\\x00-\x1f]/.test(v) || /^[A-Za-z]:/.test(v))
    throw new Error(`${key}: want a non-empty repo-relative path`);
  const parts = v.split("/");
  if (parts.includes("..") || parts.some((p) => p.toLowerCase() === ".git" || p === ".pstack"))
    throw new Error(`${key}: forbidden path ${JSON.stringify(v)}`);
  if (parts.includes("__snapshots__") || parts.includes("golden") || v.endsWith(".snap"))
    throw new Error(`${key}: recorded output is excluded: ${JSON.stringify(v)}`);
  const path = parts.filter((p) => p && p !== ".").join("/");
  if (!path) throw new Error(`${key}: want a non-empty repo-relative path`);
  return path as RelPath;
}

function table(v: unknown, key: string): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`${key}: want an object`);
  return v as Record<string, unknown>;
}

function keys(v: Record<string, unknown>, allowed: readonly string[], key: string): void {
  for (const k of Object.keys(v)) if (!allowed.includes(k)) throw new Error(`${key}: unknown key ${JSON.stringify(k)}`);
}

export function parseTestTask(text: string): TestTask {
  let input: unknown;
  try { input = JSON.parse(text); } catch { throw new Error("task.json: invalid JSON"); }
  const t = table(input, "task.json");
  keys(t, ["version", "base", "spec", "dest", "context"], "task.json");
  if (t.version !== 1) throw new Error("task.json: version must be 1");
  if (typeof t.base !== "string" || !t.base.trim() || /[\x00-\x1f]/.test(t.base) || t.base.startsWith("-"))
    throw new Error("task.json: base must be a git revision");
  const c = table(t.context, "context");
  keys(c, ["declarations", "examples", "support", "docs"], "context");
  const paths = (key: string): RelPath[] => {
    const list = c[key];
    if (!Array.isArray(list)) throw new Error(`context.${key}: want a path array`);
    return list.map((p) => parseRelPath(p, `context.${key}`));
  };
  const context = { declarations: paths("declarations"), examples: paths("examples"), support: paths("support"), docs: paths("docs") };
  if (context.examples.length < 1 || context.examples.length > 3) throw new Error("context.examples: name 1 to 3 test files");
  return { version: 1, base: t.base, spec: parseRelPath(t.spec, "spec"), dest: parseRelPath(t.dest, "dest"), context };
}
