// Compare installed CLIs with the same Node executable and two local live reports.
// Include process startup and JSON output, exclude installation and inspection.
import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";

const [oldCli, newCli, base, head] = process.argv.slice(2);
if (!head)
  throw new Error("Usage: node scripts/bench-diff.mjs old-cli.js new-cli.js base.json head.json");
const timings = [[], []];
let reference;
for (let pair = 0; pair <= 9; pair++) {
  for (const index of pair % 2 ? [1, 0] : [0, 1]) {
    const cli = [oldCli, newCli][index];
    const start = performance.now();
    const json = execFileSync(process.execPath, [cli, "diff", "--strict", "--json", base, head], {
      maxBuffer: 64 * 1024 * 1024
    });
    const elapsed = performance.now() - start;
    const { summary } = JSON.parse(json);
    if (!summary || (reference && !isDeepStrictEqual(reference, summary)))
      throw new Error("Inconsistent diff summaries");
    reference = summary;
    if (pair) timings[index].push(elapsed);
  }
}
const [before, after] = timings.map((values) => values.sort((a, b) => a - b)[4]);
console.log(
  `${process.version} · nine paired runs after warmup · median ${before.toFixed(1)} ms → ${after.toFixed(1)} ms · ${(before / after).toFixed(2)}×`
);
