import { TareReportSchema } from "../diff/loadReport.js";
import { readUtf8 } from "../utils/fs.js";
import { measureTools } from "./measureTools.js";

export async function loadProfile(path: string, label = path) {
  let value: unknown;
  try {
    value = JSON.parse(await readUtf8(path));
  } catch {
    throw new Error(`Cannot read profile JSON from ${label}.`);
  }
  const report = TareReportSchema.safeParse(value);
  if (report.success) return report.data;
  // Use the exact same protocol validation and field normalization as Client.listTools().
  const { ListToolsResultSchema } = await import("@modelcontextprotocol/sdk/types.js");
  const catalog = ListToolsResultSchema.safeParse(value);
  if (!catalog.success || catalog.data.tools.some((tool) => !tool.name.trim())) {
    throw new Error(
      `Expected a tare-mcp report or complete tools/list result in ${label}. Use --live only for trusted MCP configs.`
    );
  }
  if (catalog.data.nextCursor !== undefined) {
    throw new Error(
      `Expected a complete tools/list result in ${label}. Combine all pages before comparing.`
    );
  }
  return measureTools(catalog.data.tools);
}
