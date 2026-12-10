import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";

export async function readBudgetBaseline(path) {
  const current = JSON.parse(await readFile(path, "utf8"));
  const base = process.env.WEB_BUDGET_BASE;
  if (!base) return { current, previous: null };

  const paths = execFileSync("git", ["ls-tree", "--name-only", base, "--", path], {
    encoding: "utf8",
  });
  // The first PR installing the gate has no previous baseline to compare.
  const previous = paths.trim()
    ? JSON.parse(execFileSync("git", ["show", `${base}:${path}`], { encoding: "utf8" }))
    : null;
  return { current, previous };
}
