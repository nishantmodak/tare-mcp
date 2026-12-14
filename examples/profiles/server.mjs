import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

// A catalog fixture only. It never evaluates code or implements tools/call.
const readOnly = process.argv.includes("--read-only");
const codeMode = process.argv.includes("--code-mode");
const server = new Server(
  { name: "notes", version: "1.0.0" },
  { capabilities: { tools: {} } }
);

function tool(name, description, parameter) {
  return {
    name,
    description,
    inputSchema: {
      type: "object",
      properties: { [parameter]: { type: "string" } },
      required: [parameter]
    }
  };
}

const reads = [
  tool("search_notes", "Find notes that match a phrase.", "query"),
  tool("get_note", "Fetch a note by ID.", "id"),
  tool("list_tags", "List tags used by a notebook.", "notebook")
];
const writes = [
  tool("create_note", "Save a new note.", "text"),
  tool("delete_note", "Delete a note by ID.", "id")
];
const wrappers = [
  tool("discover", "Find available note operations by keyword.", "query"),
  tool("execute", readOnly ? "Run a read-only notes query." : "Run a notes program.", "code")
];
server.setRequestHandler(ListToolsRequestSchema, () => ({
  tools: codeMode ? wrappers : readOnly ? reads : [...reads, ...writes]
}));
await server.connect(new StdioServerTransport());
