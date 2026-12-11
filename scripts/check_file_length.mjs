#!/usr/bin/env bun
// Per-file line budget. Biome caps functions, not files, so this keeps a
// ratchet on the few files that are still large: a baselined file may shrink
// but never grow, and any new file must stay under the default budget.
import { execFileSync } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { readBudgetBaseline } from "./web-budget-baseline.mjs";

const DEFAULT_MAX_LINES = 1200;
const TARGETS = ["web/src", "docs-site/src", "docs-site/docs", "scripts"];
const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx|css)$/;
const GENERATED = /(?:^|\/)(?:node_modules|dist|public|\.impeccable|storybook-static)\/|\.min\./;

function countLines(text) {
  if (text.length === 0) return 0;
  let newlines = 0;
  for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", index + 1))
    newlines += 1;
  return text.endsWith("\n") ? newlines : newlines + 1;
}

const { current: baseline, previous } = await readBudgetBaseline(
  "scripts/file-length-baseline.json",
);
for (const target of TARGETS) {
  if (!(await stat(target)).isDirectory()) throw new Error(`Missing budget directory: ${target}`);
}

const candidates = new Set(
  execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...TARGETS],
    { encoding: "utf8" },
  )
    .split("\0")
    .filter((file) => SOURCE.test(file) && !GENERATED.test(file)),
);
const exceptions = new Set(Object.keys(baseline));
const violations = [];
let checked = 0;
for (const file of [...candidates].sort()) {
  const source = await readFile(file, "utf8").catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (source === null) continue;
  checked += 1;
  const lines = countLines(source);
  const cap = baseline[file] ?? DEFAULT_MAX_LINES;
  if (exceptions.delete(file) && lines > DEFAULT_MAX_LINES && lines < cap)
    violations.push(`${file}: lower baseline from ${cap} to ${lines}`);
  if (lines > cap) violations.push(`${file}: ${lines} lines (cap ${cap})`);
  else if (Object.hasOwn(baseline, file) && lines <= DEFAULT_MAX_LINES)
    violations.push(`${file}: remove exception; within default cap`);
}

for (const file of exceptions) violations.push(`${file}: remove stale exception`);
if (previous) {
  for (const [file, cap] of Object.entries(baseline)) {
    const priorCap = previous[file] ?? DEFAULT_MAX_LINES;
    if (cap > priorCap) violations.push(`${file}: cap increased from ${priorCap} to ${cap}`);
  }
}
if (violations.length > 0) {
  console.error(`File length budget failed:\n  ${violations.join("\n  ")}`);
  process.exit(1);
}

console.log(`File length budget ok (${checked} files, default cap ${DEFAULT_MAX_LINES}).`);
