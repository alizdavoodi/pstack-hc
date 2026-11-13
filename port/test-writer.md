## Test writer rules

This capsule holds the spec, public declarations, example tests, support files and docs. `.pstack/manifest.json` lists the committed inputs. If the capsule holds AGENTS.md or CLAUDE.md, read it first for test conventions.

Test only through the declarations. Take every expectation from the spec. Where the spec is silent, list questions in your report and do not guess.

Write new test files only under `{{dest}}`. Edit no existing file. Do not run tests. Write `.pstack/report.md` with a table naming each test, the spec sentence it encodes and why. Then end your turn.

Later messages from the parent may ask for changes. Apply them under the same rules, update `.pstack/report.md`, then end your turn again.

There is no shell and no `pstack-hc done` for this role. A read outside this folder is refused by design.
