#!/usr/bin/env bun
// Complexity budget ratchet. The shared Biome config keeps the complexity
// rules off so `bun run lint` stays clean, while this gate re-enables them
// explicitly and fails when a file grows more violations than its baseline.
// Splitting an existing large function lowers the count; the baseline may be
// tightened afterwards, but never raised.
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";

const RULES = [
  "complexity/noExcessiveCognitiveComplexity",
  "complexity/noExcessiveLinesPerFunction",
];
const BASELINE = JSON.parse(await readFile("scripts/complexity-baseline.json", "utf8"));

const args = ["lint", "--reporter=json", ...RULES.flatMap((rule) => [`--only=${rule}`])];
const raw = execFileSync("node_modules/.bin/biome", args, {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "ignore"],
});
const report = JSON.parse(raw);

const counts = new Map();
for (const diagnostic of report.diagnostics ?? []) {
  const rule = diagnostic.category.split("/").pop();
  if (!RULES.some((enabled) => enabled.endsWith(rule))) continue;
  const key = `${rule}\u0000${diagnostic.location.path}`;
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

// Baseline entries whose file is fully fixed emit no diagnostics; include
// them as zero counts so the ratchet reports and drops the stale cap.
for (const [rule, files] of Object.entries(BASELINE)) {
  for (const file of Object.keys(files)) {
    const key = `${rule}\u0000${file}`;
    if (!counts.has(key)) counts.set(key, 0);
  }
}

const violations = [];
const tightenable = [];
for (const [key, count] of counts) {
  const [rule, file] = key.split("\u0000");
  const cap = BASELINE[rule]?.[file] ?? 0;
  if (count > cap) violations.push({ rule, file, count, cap });
  else if (count < cap) tightenable.push({ rule, file, count, cap });
}

if (violations.length > 0) {
  console.error("Complexity budget exceeded:");
  for (const { rule, file, count, cap } of violations) {
    console.error(`  ${file} ${rule}: ${count} (cap ${cap})`);
  }
  console.error("Split the function, or fix the baseline only if a split landed.");
  process.exit(1);
}

if (tightenable.length > 0) {
  console.log("Complexity baseline can be tightened:");
  for (const { rule, file, count, cap } of tightenable) {
    console.log(`  ${file} ${rule}: ${cap} -> ${count}`);
  }
}

const tracked = Object.values(BASELINE).reduce(
  (total, files) => total + Object.values(files).reduce((sum, n) => sum + n, 0),
  0,
);
console.log(`Complexity budget ok (${tracked} baselined findings, no growth).`);
