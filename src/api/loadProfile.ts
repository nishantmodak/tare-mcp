import { z } from "zod";
import { TareReportSchema } from "../diff/loadReport.js";
import { normalizeSdkTool } from "../inspectors/mcpTools.js";
import { readUtf8 } from "../utils/fs.js";
import { measureTools } from "./measureTools.js";

const objectSchema = z.object({ type: z.literal("object") }).passthrough();
const catalogSchema = z.object({
  nextCursor: z.never().optional(),
  tools: z.array(
    z.object({
      name: z.string().refine((value) => value.trim().length > 0),
      description: z.string().optional(),
      inputSchema: objectSchema,
      outputSchema: objectSchema.optional(),
      annotations: z.unknown().optional(),
      metadata: z.unknown().optional(),
      _meta: z.unknown().optional()
    })
  )
});

export async function loadProfile(path: string) {
  let value: unknown;
  try {
    value = JSON.parse(await readUtf8(path));
  } catch {
    throw new Error(`Cannot read profile JSON from ${path}.`);
  }
  const report = TareReportSchema.safeParse(value);
  if (report.success) return report.data;
  const catalog = catalogSchema.safeParse(value);
  if (!catalog.success) {
    throw new Error(
      `Expected a tare-mcp report or complete tools/list result in ${path}. Use --live only for trusted MCP configs.`
    );
  }
  return measureTools(catalog.data.tools.map(normalizeSdkTool));
}
