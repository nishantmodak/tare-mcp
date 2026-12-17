import { tokenLabel } from "../tokens/metrics.js";
import { profileLabels, type ProfileComparison } from "../analysis/compare.js";

function signed(n: number) {
  return (n > 0 ? "+" : "") + n.toLocaleString("en-US");
}

export function profileChange(row: ProfileComparison["profiles"][number]): string {
  if (row.delta === null || row.deltaPercent === null) return "—";
  if (row.profile === "standard") return "baseline";
  return `${signed(row.delta)} (${signed(row.deltaPercent)}%)`;
}

export function renderComparison(report: ProfileComparison): string {
  const lines = [
    `tare-mcp compare — ${tokenLabel(report.tokenizer)} token estimates`,
    "",
    "Profile                  Tools     Tokens   Change from standard"
  ];
  for (const row of report.profiles) {
    const note = row.reason
      ? `Incomplete — ${row.reason}`
      : profileChange(row) + (row.budgetExceeded ? "  OVER BUDGET" : "");
    lines.push(
      `${profileLabels[row.profile].padEnd(23)} ${String(row.tools).padStart(6)} ${(row.tokens?.toLocaleString("en-US") ?? "—").padStart(10)}   ${note}`
    );
  }
  if (report.budget !== undefined)
    lines.push(`Budget per profile: ${report.budget.toLocaleString("en-US")} tokens`);
  return [...lines, "", report.scope, ""].join("\n");
}
