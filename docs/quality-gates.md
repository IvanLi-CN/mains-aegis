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
- `bun run check:length` — checks tracked and non-ignored source files against a 1200-line default; exceptions must equal the measured lengths. Remove an exception when its file is removed or fits the default.
- `bun run check:complexity` — checks per-function budgets; the baseline in `scripts/complexity-baseline.json` is empty, so every new violation fails. Diagnostics showing that a file could not be analyzed also fail.

`just check` runs all three. The `Host tools check` CI job compares PR budgets with the target commit and rejects increases to established limits before typechecking. The pre-commit hook uses the repository-installed Biome to format staged Web source, not Markdown.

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
