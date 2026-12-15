import { appendFileSync, readFileSync } from "node:fs";
import type { CheckResult } from "../check.js";
import { renderCheck, safeLabel } from "./markdown.js";

const report: CheckResult = JSON.parse(readFileSync(process.argv[2], "utf8"));
const summary = renderCheck(report);
appendFileSync(process.env.GITHUB_STEP_SUMMARY!, summary);
process.stdout.write(summary);
const output = (key: string, value: string) =>
  appendFileSync(process.env.GITHUB_OUTPUT!, `${key}=${value}\n`);
const complete = report.profiles.every((p) => !p.reason && p.tokens !== null);
if (complete) output("tokens", String(report.profiles[0].tokens));
if (!report.passed) console.error("::error::One or more profiles failed. See the job summary.");
if (process.env.TARE_INPUT_COMMENT === "true" && complete) {
  const profiles = report.profiles.map((p) => ({
    profile: p.profile,
    base: p.baseTokens,
    tokens: p.tokens,
    budget: p.budget,
    tools: p.tools,
    failed: !p.passed,
    failures: p.thresholds.some((t) => t.exceeded)
      ? p.thresholds
          .filter((t) => t.exceeded)
          .map(({ flag, actual, allowed }) => ({ flag, actual, allowed }))
      : undefined,
    changes: p.changes.slice(0, 5).map((c) => ({
      server: safeLabel(c.server),
      tool: safeLabel(c.tool),
      path: safeLabel(c.path),
      base: c.base,
      head: c.head
    }))
  }));
  output("comment-data", JSON.stringify({ tokenizer: report.tokenizer, profiles }));
}
