import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

// Put the pagination rule past the default Claude Code cutoff on purpose.
const rule = "Use the cursor from the previous response to retrieve the next page.";
const instructions = [
  "Search issues in a repository.",
  ...Array.from(
    { length: 100 },
    (_, i) => `Project ${i + 1} accepts a repository and an optional issue label.`
  ),
  rule
].join("\n");

const server = new Server(
  { name: "issues", version: "1.0.0" },
  { capabilities: { tools: {} }, instructions }
);
server.setRequestHandler(ListToolsRequestSchema, () => ({
  tools: [
    {
      name: "search_issues",
      description: `Search issues by repository, label and creation date. ${rule}`,
      inputSchema: {
        type: "object",
        properties: {
          cursor: {
            type: "string",
            description:
              "Opaque pagination cursor." + (process.argv.includes("--short") ? "" : " " + rule)
          }
        }
      }
    }
  ]
}));
await server.connect(new StdioServerTransport());
