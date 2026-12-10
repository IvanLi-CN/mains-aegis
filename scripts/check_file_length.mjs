#!/usr/bin/env bun
// Per-file line budget. Biome caps functions, not files, so this keeps a
// ratchet on the few files that are still large: a baselined file may shrink
// but never grow, and any new file must stay under the default budget.
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const DEFAULT_MAX_LINES = 1200;
const TARGETS = ["web/src", "docs-site/src", "scripts"];
const EXTENSIONS = [".ts", ".tsx", ".css", ".mjs", ".js"];
const SKIP_DIRS = new Set(["node_modules", "dist", "public", ".impeccable", "storybook-static"]);

const baseline = JSON.parse(
  await readFile(join(ROOT, "scripts/file-length-baseline.json"), "utf8"),
);

async function walk(dir) {
  const entries = await readdir(join(ROOT, dir), { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(path)));
    else if (EXTENSIONS.some((extension) => entry.name.endsWith(extension))) files.push(path);
  }
  return files;
}

function countLines(text) {
  if (text.length === 0) return 0;
  const newlines = text.split("\n").length - 1;
  return text.endsWith("\n") ? newlines : newlines + 1;
}

const files = [];
const missingTargets = [];
for (const target of TARGETS) {
  try {
    files.push(...(await walk(target)));
  } catch (error) {
    // Only a missing target is a skip; anything else must fail the gate.
    if (error?.code === "ENOENT") {
      missingTargets.push(target);
      continue;
    }
    throw error;
  }
}

if (missingTargets.length > 0) {
  console.error("File length budget targets are missing (renamed or removed?):");
  for (const target of missingTargets) console.error(`  ${target}`);
  process.exit(1);
}

const violations = [];
const tightenable = [];
for (const file of files.sort()) {
  const lines = countLines(await readFile(join(ROOT, file), "utf8"));
  const cap = baseline[file] ?? DEFAULT_MAX_LINES;
  if (lines > cap) violations.push({ file, lines, cap });
  else if (baseline[file] !== undefined && lines < cap) tightenable.push({ file, lines, cap });
}

// A baseline entry whose file disappeared must surface so the stale cap is
// removed instead of silently granting headroom.
for (const file of Object.keys(baseline)) {
  if (!files.includes(file)) tightenable.push({ file, lines: 0, cap: baseline[file] });
}

if (violations.length > 0) {
  console.error("File length budget exceeded:");
  for (const { file, lines, cap } of violations) {
    console.error(`  ${relative(ROOT, file)}: ${lines} lines (cap ${cap})`);
  }
  console.error(
    "Split the file, or lower the baseline in scripts/file-length-baseline.json if it is a planned exception.",
  );
  process.exit(1);
}

if (tightenable.length > 0) {
  console.log("Baseline can be tightened:");
  for (const { file, lines, cap } of tightenable) {
    console.log(`  ${relative(ROOT, file)}: ${cap} -> ${lines}`);
  }
}
console.log(`File length budget ok (${files.length} files, default cap ${DEFAULT_MAX_LINES}).`);
