import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The approval policy is one copy: the measured Claude details and the re-read step were copied into the manual, the
// contract and the generated `next:` line, and each copy drifted (1ccfedb, 576f94f). Everything that needs the policy
// quotes port/approvals.md instead of restating it.
const POLICY = /down enter|No, exit|session-only|~1\.5s|v2\.1\.336|Re-read `hc read/;
const text = (f: string) => readFileSync(join(import.meta.dir, "..", "..", "port", f), "utf8");

test("the approval policy has one copy, and the manual and contract quote it rather than restating it", () => {
  const policy = text("approvals.md").trim();
  expect(policy, "the one copy").toMatch(POLICY);
  for (const f of ["manual.md", "contract.md"]) {
    expect(text(f), `${f} restates the approval policy … quote {{approvals}} instead, and change port/approvals.md`).not.toMatch(POLICY);
    expect(text(f), `${f} must quote the policy where an agent reads it`).toContain("{{approvals}}");
  }
});
