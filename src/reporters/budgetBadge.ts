import { tokenLabel } from "../tokens/metrics.js";
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { BudgetTokenizer } from "./humanReporter.js";

export async function writeBudgetBadge(
  path: string,
  actual: number | undefined,
  budget: number,
  tokenizer: BudgetTokenizer
): Promise<void> {
  await writeSvg(path, renderBudgetBadge(actual, budget, tokenizer));
}

export async function writeSvg(path: string, svg: string) {
  await mkdir(dirname(path), { recursive: true });
  // Replace the badge atomically without following an existing output symlink.
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, svg, { flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function renderBudgetBadge(
  actual: number | undefined,
  budget: number,
  tokenizer: BudgetTokenizer
): string {
  const label = tokenLabel(tokenizer);
  const value =
    actual === undefined
      ? "incomplete"
      : `${actual.toLocaleString("en-US")} / ${budget.toLocaleString("en-US")} tokens`;
  const color = actual === undefined ? "#655023" : actual > budget ? "#b42335" : "#08775d";
  const status =
    actual === undefined ? "" : actual > budget ? " · over budget" : " · within budget";
  const title = `tare-mcp · ${label} estimate · ${value}${status}`;
  const right = 16 + value.length * 7;
  const width = 81 + right;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" viewBox="0 0 ${width} 20" role="img" aria-label="${title}">
  <title>${title}</title>
  <clipPath id="badge"><rect width="${width}" height="20" rx="4"/></clipPath>
  <g clip-path="url(#badge)">
    <path fill="#1d2939" d="M0 0h81v20H0z"/>
    <path fill="${color}" d="M81 0h${right}v20H81z"/>
  </g>
  <g fill="none" stroke="#80f5cc" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="M5 4h14l-3 3H8zM8 7l-2 9h12l-2-9"/>
    <path d="M9 12a3 3 0 0 1 6 0M12 13l2-3"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11">
    <text x="49" y="14">tare-mcp</text>
    <text x="${81 + right / 2}" y="14">${value}</text>
  </g>
</svg>
`;
}
