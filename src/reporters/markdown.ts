import { tokenLabel, tokenKey, readCount } from "../tokens/metrics.js";
import { profileLabels } from "../analysis/compare.js";
import type { CheckResult } from "../check.js";
import type { CostChange, TareDiffReport } from "../diff/diffTypes.js";
import { displayText } from "./displayText.js";

export const safeLabel = (s: string) => s.replace(/[^a-zA-Z0-9_./~-]/g, "_").slice(0, 150);
const fmt = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString("en-US"));
const signed = (n: number | null | undefined) => (n == null ? "—" : (n > 0 ? "+" : "") + fmt(n));
// Do not round an exceeded fractional limit and its actual value to the same number.
const thresholdValue = (n: number) => (Number.isInteger(n) ? fmt(n) : String(n));
const label = (row: CostChange) => [row.server, row.tool].filter(Boolean).join(".");

export function renderCostChanges(rows: CostChange[]) {
  return [
    "",
    "Estimated token changes by field",
    ...rows.map((r) =>
      displayText(`- ${label(r)} ${r.path}  ${fmt(r.base)} -> ${fmt(r.head)} (${signed(r.delta)})`)
    ),
    ""
  ].join("\n");
}

function changeTable(rows: CostChange[]) {
  if (!rows.length) return [];
  return [
    "",
    "| Tool | Field | Before | After | Change |",
    "| --- | --- | ---: | ---: | ---: |",
    ...rows.map(
      (r) =>
        `| \`${safeLabel(label(r))}\` | \`${safeLabel(r.path)}\` | ${fmt(r.base)} | ${fmt(r.head)} | ${signed(r.delta)} |`
    )
  ];
}

export function renderDiffMarkdown(report: TareDiffReport) {
  const key = tokenKey(report.tokenizer);
  const t = report.summary.estimatedTokens;
  const changes = report.changes ?? [
    ...report.tools.added.map((r) => ({
      server: r.server,
      tool: r.name,
      path: "added",
      base: 0,
      head: readCount(r.estimatedTokens, key),
      delta: readCount(r.estimatedTokens, key)
    })),
    ...report.tools.removed.map((r) => ({
      server: r.server,
      tool: r.name,
      path: "removed",
      base: readCount(r.estimatedTokens, key),
      head: 0,
      delta: -readCount(r.estimatedTokens, key)
    })),
    ...report.tools.changed.map((r) => ({
      server: r.server,
      tool: r.name,
      path: "total",
      base: readCount(r.estimatedTokens.base, key),
      head: readCount(r.estimatedTokens.head, key),
      delta: readCount(r.estimatedTokens.delta, key)
    }))
  ];
  return [
    `### tare-mcp · ${tokenLabel(report.tokenizer)} token estimates`,
    "",
    `**${fmt(readCount(t.base, key))} → ${fmt(readCount(t.head, key))} (${signed(readCount(t.delta, key))})**`,
    ...(report.modelChange
      ? [
          `Provider tool cost (${safeLabel(report.modelChange.model)}, advisory) · ${fmt(report.modelChange.toolTokens.base)} → ${fmt(report.modelChange.toolTokens.head)} (${signed(report.modelChange.toolTokens.delta)})`
        ]
      : []),
    ...report.thresholds.map(
      (r) =>
        `- ${r.flag} · ${thresholdValue(r.actual)} / ${thresholdValue(r.allowed)} · ${r.exceeded ? "failed" : "passed"}`
    ),
    ...report.warnings.map((w) => "- " + safeLabel(w).replaceAll("_", " ")),
    ...changeTable(changes),
    ""
  ].join("\n");
}

export function renderCheck(report: CheckResult) {
  const lines = [
    `### tare-mcp · ${tokenLabel(report.tokenizer)} token estimates`,
    "",
    "| Profile | Tools | Base | Current | PR change | vs standard | Budget | Remaining | Status |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |"
  ];
  for (const row of report.profiles) {
    const status = row.reason
      ? "Incomplete"
      : row.budgetExceeded
        ? "Over budget"
        : row.thresholds.some((t) => t.exceeded)
          ? "Regression"
          : "OK";
    const change =
      signed(row.revisionDelta) +
      (row.revisionPercent == null ? "" : ` (${signed(row.revisionPercent)}%)`);
    lines.push(
      `| ${profileLabels[row.profile]} | ${row.tools} | ${fmt(row.baseTokens)} | ${fmt(row.tokens)} | ${change} | ${row.profile === "standard" ? "—" : signed(row.delta)} | ${fmt(row.budget)} | ${fmt(row.headroom)} | ${status} |`
    );
  }
  for (const row of report.profiles) {
    const label = profileLabels[row.profile];
    if (row.reason) lines.push("", `**${label}** — ${row.reason}`);
    for (const t of row.thresholds.filter((t) => t.exceeded))
      lines.push(
        "",
        `**${label}** · ${t.flag} · ${thresholdValue(t.actual)} exceeds ${thresholdValue(t.allowed)}`
      );
    if (row.changes.length)
      lines.push("", `**${label}** · largest changes`, ...changeTable(row.changes.slice(0, 5)));
  }
  return [...lines, "", ...report.warnings, report.scope, ""].join("\n");
}

export function renderProfileBadge(report: CheckResult) {
  const title = `tare-mcp · ${tokenLabel(report.tokenizer)} token budgets`;
  const rows = report.profiles.map((r, i) => {
    const color = r.reason ? "#655023" : r.budgetExceeded ? "#b42335" : "#08775d";
    const value = r.reason ? "incomplete" : `${fmt(r.tokens)} / ${fmt(r.budget)}`;
    return `<g transform="translate(0 ${(i + 1) * 24})"><rect width="350" height="23" fill="#1d2939"/><rect x="182" width="168" height="23" fill="${color}"/><text x="10" y="16">${profileLabels[r.profile]}</text><text x="266" y="16" text-anchor="middle">${value}</text></g>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" role="img" width="350" height="${(rows.length + 1) * 24}" font-family="Verdana,sans-serif" font-size="12" fill="white"><title>${title}</title>
<rect width="350" height="23" fill="#0f172a"/><text x="10" y="16">${title}</text>
${rows.join("\n")}
</svg>\n`;
}
