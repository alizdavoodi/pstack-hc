# pstack-hc maintainer rules

Only rules that code, types, build gates (`nix build -L`), or unit tests (`bun test test/unit`) cannot enforce live here.

- **Measure launch flags before encoding them.** Run the real CLI (or `codex sandbox` for Codex) and record the measured behavior in `src/cli/` profile comments. When a combination cannot be measured or does not work, name it in the profile's `refuse` so `plan` refuses it in one line. (During the build, help text alone produced a readonly `codex` launch line that could not write `report.md`.)
- **Place operational guardrails at the lowest tier that works.** Fix in `src/` with a test first; else add general child or spawning rules to `port/contract.md` or the spawn block in `port/manual.md` (with a `{ sha256, guards }` watch in `port/acks.json` when overlapping an upstream file); use `port/patches.mjs` plus a `{ sha256, guards }` entry in `port/acks.json` only when a rule must sit at a specific upstream playbook step.
- **Never hand-edit the generated tree** (`result/` or `.pstack/out`). Upstream text changes only through `generate.mjs` and `port/`.
- **Never touch the operator's `hc` core.** Do not stop, restart, update, or point tests at it.
- **Test installers and skill linking only under a scratch `HOME` and prefix.**
- **Run full `bun test` before committing changes to `src/` or `port/`.** `nix flake check` runs T0 (`bun test test/unit`) only because the Nix sandbox has no `hc` core, so T1 hermetic regressions only surface under `bun test` (~7 min).
- **`bash verify/live.sh claude` (T2) spends real Claude tokens** (~3 short haiku sessions), requires `nix build` first, and runs children in the caller's own `hc` core.
