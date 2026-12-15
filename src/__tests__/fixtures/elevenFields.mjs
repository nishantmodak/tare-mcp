import { readFileSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

// A one-word edit used to put five unchanged type fields ahead of field9.
const suffix = readFileSync("suffix.txt", "utf8");
const properties = Object.fromEntries(
  Array.from({ length: 11 }, (_, i) => [
    "field" + i,
    { type: "string", description: "Find all matching notes by title" + (i === 9 ? suffix : "") }
  ])
);
const server = new Server({ name: "fixture", version: "1" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, () => ({
  tools: [
    {
      name: "query",
      description: "Search notes by their title",
      inputSchema: { type: "object", properties }
    }
  ]
}));
await server.connect(new StdioServerTransport());
