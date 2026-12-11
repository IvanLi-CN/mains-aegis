# Code quality & CI

This repo uses a small set of quality gates to keep changes consistent and reviewable:

- Local Git hooks (`lefthook`) to catch issues before pushing
- GitHub Actions checks for formatting, firmware build, PR title lint, and dependency review

## Prerequisites

- `bun` (JS runtime + package manager)
- `lefthook` (git hooks manager)
- Rust toolchain(s):
  - `stable` toolchain (for `rustfmt`)
  - `esp` toolchain (for firmware builds; installed via `espup`)

## Install JS dev tools (bun)

From repo root:

```bash
bun install --frozen-lockfile
```

## Install Git hooks (lefthook)

From repo root:

```bash
lefthook install
```

Manual run for debugging:

```bash
lefthook run pre-commit
bun run commitlint -- --edit .git/COMMIT_EDITMSG
lefthook run pre-push
```

## Web format, lint and length

The Web UI is formatted and linted by Biome, and its source files have a line budget:

- `bun run lint` — Biome format + lint check (`biome.json`)
- `bun run lint:fix` — apply formatting and safe fixes
- `bun run check:length` — checks tracked and unignored, non-generated source candidates under `web/src`, `docs-site/src`, `docs-site/docs`, and `scripts`; default cap is 1200 physical lines, while baselined files use their exact recorded cap. Exceptions must be removed when stale or when a file is within the default cap; measured files may shrink but cannot exceed their cap.
- `bun run check:complexity` — runs Biome’s excessive cognitive complexity and lines-per-function diagnostics and compares per-file counts with `scripts/complexity-baseline.json`; the diagnostic count for every file must equal its baseline count (zero for files without an entry), so an unmatched increase or decrease fails until the baseline is updated; diagnostics indicating incomplete analysis also fail. The script exits nonzero on failure. Baselined findings record existing large functions and must ratchet down as they are split.

`just check` runs all three. The `Host tools check` CI job compares PR budgets with the target commit and rejects increases to established limits before typechecking. The pre-commit hook runs repository-installed Biome with `check --write` on staged JS/TS/JSX/MJS/CTS/CJS/CSS/JSON/JSONC files matched by its globs, auto-fixing and staging those files; it does not format Markdown. The separate Rust hook formats staged Rust files with `rustfmt`.

Two rules are deliberately configured in `biome.json` rather than followed blindly:

- `noDescendingSpecificity` is off: it flags every later rule that is less specific than any earlier rule matching the same element, so `:focus-visible` states before base rules and unrelated parent contexts all report. The single stylesheet is ordered by component, not by specificity.
- `useExhaustiveDependencies` is off for `web/src/app/**` and `web/src/device-registry/**`: those effects key on derived identity strings so they do not re-run on every registry object identity, which the rule cannot model.

## Commit / PR title rules

- Conventional Commits
- No CJK characters in subject/body
- Subject must not start with an uppercase letter

## Troubleshooting

- Hook fails with `rustfmt is required`: install `rustfmt` (e.g. `rustup component add rustfmt` on stable).
- `bun install --frozen-lockfile` fails: update `bun` to match `package.json` `engines.bun` constraint.
- Dependency review check fails with "not supported": enable Dependency graph (and GitHub Advanced Security for private repos) in repository settings.
