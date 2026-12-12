import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PROFILES } from "../../src/cli/index.ts";

const PORT = join(import.meta.dir, "..", "..", "port");
const text = (f: string) => readFileSync(join(PORT, f), "utf8");
const { fill } = await import(join(PORT, "manual.mjs"));

// The approval policy is one copy: the measured Claude details and the re-read step were copied into the manual, the
// contract and the generated `next:` line, and each copy drifted (1ccfedb, 576f94f). Everything that needs the policy
// quotes port/approvals.md instead of restating it.
const POLICY = /down enter|first option is No|session-only|~1\.5s|2\.1\.3\d\d|Re-read `hc read/;

test("the approval policy has one copy, and the manual and contract quote it rather than restating it", () => {
  expect(text("approvals.md").trim(), "the one copy").toMatch(POLICY);
  for (const f of ["manual.md", "contract.md"]) {
    expect(text(f), `${f} restates the approval policy … quote {{approvals}} instead, and change port/approvals.md`).not.toMatch(POLICY);
    expect(text(f), `${f} must quote the policy where an agent reads it`).toContain("{{approvals}}");
  }
});

test("the manual quotes the policy in both places a parent reads it: the spawn block and the Wait section", () => {
  // G8 only guards the block, so without this the Wait bullet can lose its quote and every test stays green.
  expect(text("manual.md").match(/\{\{approvals\}\}/g)).toHaveLength(2);
});

test("the prose names the keys the profile sends, so a changed profile cannot leave the policy stale", () => {
  const keys = PROFILES.claude.trust!.keys.join(" ");
  expect(text("approvals.md"), "the profile is what `hc keys` types; the policy text is the other copy").toContain(`hc keys <child> ${keys}`);
});

test("fill throws on any placeholder it cannot name, so a build cannot ship a raw {{max_depth}}", () => {
  expect(() => fill("roles {{roles}}", { roles: "none" })).not.toThrow();
  expect(() => fill("{{roles}} and {{ping}}", { roles: "none" })).toThrow("{{ping}} has no value");
  for (const leaked of ["{{max_depth}}", "{{Foo}}", "{{a1}}"]) {
    expect(() => fill(leaked, { roles: "none" }), leaked).toThrow(/has no value/);
  }
});
