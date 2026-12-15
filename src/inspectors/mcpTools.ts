import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { McpToolDefinition } from "./types.js";

export type McpToolInput = McpToolDefinition & {
  input_schema?: unknown;
  _meta?: unknown;
};

export function normalizeSdkTool(tool: McpToolInput): McpToolDefinition {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema ?? tool.input_schema,
    annotations: tool.annotations,
    outputSchema: tool.outputSchema,
    metadata: tool.metadata ?? tool._meta
  };
}

export async function readCatalog(client: Client, includeInstructions = false) {
  const toolDefinitions = await listAllTools(client);
  return {
    toolDefinitions,
    ...(includeInstructions ? { instructions: client.getInstructions() ?? null } : {})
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
