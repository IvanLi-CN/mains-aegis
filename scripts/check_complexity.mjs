#!/usr/bin/env bun
// Complexity budget ratchet. The shared Biome config keeps the complexity
// rules off so `bun run lint` stays clean, while this gate re-enables them
// explicitly and fails when a file grows more violations than its baseline.
// Splitting an existing large function lowers the count; the baseline may be
// tightened afterwards, but never raised.
import { spawnSync } from "node:child_process";
import { readBudgetBaseline } from "./web-budget-baseline.mjs";

const RULES = [
  "complexity/noExcessiveCognitiveComplexity",
  "complexity/noExcessiveLinesPerFunction",
];
const { current: BASELINE, previous } = await readBudgetBaseline(
  "scripts/complexity-baseline.json",
);

const args = [
  "lint",
  "--reporter=json",
  "--max-diagnostics=none",
  ...RULES.map((rule) => `--only=${rule}`),
];
const run = spawnSync("node_modules/.bin/biome", args, {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "inherit"],
});
if (run.error) throw run.error;
const report = JSON.parse(run.stdout);

const enabledCategories = new Set(RULES.map((rule) => `lint/${rule}`));
const counts = new Map();
const failures = [];
for (const diagnostic of report.diagnostics) {
  if (!enabledCategories.has(diagnostic.category)) {
    failures.push(
      `Analysis incomplete: ${diagnostic.category} (${diagnostic.location?.path ?? "Biome"})`,
    );
    continue;
  }
  const rule = diagnostic.category.split("/").at(-1);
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

for (const [key, count] of counts) {
  const [rule, file] = key.split("\u0000");
  const cap = BASELINE[rule]?.[file] ?? 0;
  if (count !== cap) failures.push(`${file} ${rule}: ${count} (baseline ${cap})`);
  if (previous && cap > (previous[rule]?.[file] ?? 0))
    failures.push(`${file} ${rule}: baseline increased`);
}

if (failures.length > 0 || run.status !== 0) {
  console.error(`Complexity budget failed (Biome exit ${run.status}):\n  ${failures.join("\n  ")}`);
  process.exit(1);
}

const tracked = Object.values(BASELINE).reduce(
  (total, files) => total + Object.values(files).reduce((sum, n) => sum + n, 0),
  0,
);
console.log(`Complexity budget ok (${tracked} baselined findings, no growth).`);
