import { z } from "zod";
import type { InspectedServer } from "../inspectors/types.js";
import { OpenAIO200kCounter } from "../tokens/openaiO200kCounter.js";
import { OpenAICl100kCounter } from "../tokens/openaiCl100kCounter.js";
import { stableStringify } from "../utils/stableJson.js";

const positive = z.number().int().positive();
const count = z.number().int().nonnegative();
const selection = z.enum(["codex", "claude-code", "all"]);
export type ClientSelection = z.infer<typeof selection>;

export const clientOptionsSchema = z
  .object({
    client: selection,
    claudeCodeVersion: z
      .string()
      .regex(/^2\.1\.\d{1,5}$/, "Expected 2.1.x with a numeric patch")
      .optional(),
    claudeLimit: positive.optional()
  })
  .refine(
    (o) =>
      o.client !== "codex" || (o.claudeCodeVersion === undefined && o.claudeLimit === undefined),
    { message: "Claude Code settings require --client claude-code or compare-clients." }
  );

export type ClientOptions = z.infer<typeof clientOptionsSchema>;

const toolEstimate = z.object({
  name: z.string(),
  descriptionLength: count,
  descriptionVisible: count,
  definitionTokens: count
});

export const clientContextSchema = z.object({
  client: z.enum(["codex", "claude-code"]),
  version: z.string(),
  loading: z.enum(["direct", "deferred"]),
  counter: z.enum(["cl100k", "o200k", "cl100k × 1.1"]),
  initialToolNameTokens: count.optional(),
  initialNamespaceTokens: count.optional(),
  unit: z.enum(["Unicode scalars", "UTF-16 units"]),
  instructions: z.enum(["unknown", "absent", "present"]),
  instructionLength: count.nullable(),
  initialInstructionLength: count.nullable(),
  previewEllipsis: z.boolean(),
  instructionLimit: positive.nullable(),
  descriptionLimit: positive.nullable(),
  searchMatchLimit: positive.nullable(),
  initialTokens: count.nullable(),
  initialInstructionTokens: count.nullable(),
  matchedInstructionTokens: count.nullable(),
  tools: z.array(toolEstimate)
});
export type ClientContext = z.infer<typeof clientContextSchema>;

// Codex CLI rust-v0.177.4, core/src/context/world_state/tools.rs. This is a
// namespace preview. The matched namespace can still carry the entire text.
function preview(text: string) {
  const line = text.split("\n", 1)[0].trim();
  const chars = [];
  for (const char of line) {
    if (chars.length === 250) return { text: chars.slice(0, 247).join("") + "...", ellipsis: true };
    chars.push(char);
  }
  return { text: line, ellipsis: false };
}

function scalars(value: string) {
  let length = 0;
  for (const _ of value) length++;
  return length;
}

function claudeLimits(options: ClientOptions) {
  const version = options.claudeCodeVersion ?? "2.1.296";
  const patch = Number(version.split(".")[2]);
  const override = patch >= 280 ? options.claudeLimit : undefined;
  const upfront = override ?? (patch >= 296 ? 4096 : 2048);
  return { version, upfront, matched: override ?? (patch >= 295 ? 16384 : upfront) };
}

// Local estimates of the MCP contribution only. Ignore connection metadata,
// tool results and the client's own framing. Never pass instructions to an API.
export async function estimateClientContexts(
  server: InspectedServer,
  options: ClientOptions,
  legacyOpenAI = false
): Promise<ClientContext[]> {
  const rows: ClientContext[] = [];
  const text = server.instructions;
  const known = text !== undefined;
  const source = text ?? "";
  const cl = new OpenAICl100kCounter();
  const modern = new OpenAIO200kCounter();
  const claude = claudeLimits(options);
  for (const client of ["codex", "claude-code"] as const) {
    if (options.client !== "all" && client !== options.client) continue;
    const codex = client === "codex";
    const local = codex && !legacyOpenAI ? modern : cl;
    const length = codex ? scalars : (s: string) => s.length;
    // Each deferred tool has the same definition as its direct counterpart
    // unless Claude Code clips that description at a different length.
    const directTools: ClientContext["tools"] = [];
    async function cost(value: string) {
      if (!value) return 0;
      const n = await local.count(value);
      if (n.warning) throw new Error("Client context requires the local cl100k tokenizer.");
      return codex ? n.tokens : Math.ceil(n.tokens * 1.1);
    }
    const full = codex ? source : source.slice(0, claude.upfront);
    const fullTokens = await cost(full);
    for (const loading of ["direct", "deferred"] as const) {
      const deferred = loading === "deferred";
      const firstLine = codex && deferred ? preview(source) : undefined;
      const initial = firstLine?.text ?? full;
      const instructionTokens = initial === full ? fullTokens : await cost(initial);
      const limit = codex ? null : deferred ? claude.matched : claude.upfront;
      const tools: ClientContext["tools"] = deferred ? [] : directTools;
      // Claude Code keeps tool names available even with tool search enabled.
      const initialToolNameTokens =
        deferred && !codex ? await cost(server.toolDefinitions.map((t) => t.name).join("\n")) : 0;
      // Codex advertises a namespace even if it has no description. Use the MCP
      // server name as a proxy, excluding client-specific prefixes and wrappers.
      const initialNamespaceTokens =
        deferred && codex && server.toolDefinitions.length ? await cost(server.name) : 0;
      let initialTokens = instructionTokens + initialToolNameTokens + initialNamespaceTokens;
      for (const [index, tool] of server.toolDefinitions.entries()) {
        const direct = directTools[index];
        if (
          deferred &&
          (codex || claude.matched === claude.upfront || direct.descriptionLength <= claude.upfront)
        ) {
          tools.push({ ...direct });
          continue;
        }
        const description = limit === null ? tool.description : tool.description?.slice(0, limit);
        const definitionTokens = await cost(
          stableStringify(
            codex
              ? {
                  type: "function",
                  name: tool.name,
                  description,
                  parameters: tool.inputSchema,
                  strict: false
                }
              : { name: tool.name, description, input_schema: tool.inputSchema }
          )
        );
        if (!deferred) initialTokens += definitionTokens;
        tools.push({
          name: tool.name,
          descriptionLength: length(tool.description ?? ""),
          descriptionVisible: length(description ?? ""),
          definitionTokens
        });
      }
      rows.push({
        client,
        version: codex ? "0.177.4" : claude.version,
        loading,
        unit: codex ? "Unicode scalars" : "UTF-16 units",
        counter: codex ? (legacyOpenAI ? "cl100k" : "o200k") : "cl100k × 1.1",
        initialToolNameTokens,
        initialNamespaceTokens,
        instructions: !known ? "unknown" : source ? "present" : "absent",
        instructionLength: known ? length(source) : null,
        initialInstructionLength: known ? length(initial) - (firstLine?.ellipsis ? 3 : 0) : null,
        previewEllipsis: firstLine?.ellipsis ?? false,
        instructionLimit: codex ? (deferred ? 250 : null) : claude.upfront,
        descriptionLimit: limit,
        searchMatchLimit: !codex && deferred ? claude.upfront : null,
        initialTokens:
          known &&
          server.inspectionMode !== "static-insufficient" &&
          server.inspectionMode !== "fallback-static-insufficient"
            ? initialTokens
            : null,
        initialInstructionTokens: known ? instructionTokens : null,
        matchedInstructionTokens: codex && deferred && known ? fullTokens : null,
        tools
      });
    }
  }
  return rows;
}
