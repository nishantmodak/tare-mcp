import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { McpToolDefinition } from "./types.js";

type SdkTool = {
  name: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: unknown;
  outputSchema?: unknown;
  _meta?: unknown;
  metadata?: unknown;
};

export function normalizeSdkTool(tool: SdkTool): McpToolDefinition {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: tool.annotations,
    outputSchema: tool.outputSchema,
    metadata: tool.metadata ?? tool._meta
  };
}

export async function listAllTools(client: Client): Promise<McpToolDefinition[]> {
  const tools: McpToolDefinition[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;

  do {
    const result = await client.listTools(cursor ? { cursor } : undefined);
    tools.push(...result.tools.map(normalizeSdkTool));
    cursor = result.nextCursor;
    if (cursor !== undefined) {
      if (!cursor || seen.has(cursor)) throw new Error("Invalid or repeated tools/list cursor.");
      seen.add(cursor);
    }
  } while (cursor !== undefined);

  return tools;
}
