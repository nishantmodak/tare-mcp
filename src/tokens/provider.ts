import { z } from "zod";
import type { McpToolInput } from "../inspectors/mcpTools.js";
import { stableValue } from "../utils/stableJson.js";

const provider = z.enum(["openai", "anthropic"]);
const model = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/);
export const providerOptionsSchema = z.object({
  provider,
  model,
  apiKey: z.string().trim().min(1),
  timeoutMs: z.number().int().positive().max(2147483647).optional()
});
export type ProviderOptions = z.infer<typeof providerOptionsSchema>;

const tokens = z.number().int().nonnegative();
export const modelCountSchema = z
  .object({
    provider,
    model,
    method: z.literal("native-tools-v1"),
    tools: tokens.positive(),
    outputSchemas: tokens,
    omittedOutputSchemas: tokens,
    inputTokens: tokens.positive(),
    baselineTokens: tokens.positive(),
    toolTokens: tokens
  })
  .refine(
    (r) =>
      r.outputSchemas + r.omittedOutputSchemas <= r.tools &&
      (r.provider === "anthropic" || r.omittedOutputSchemas === 0) &&
      (r.provider === "openai" || r.outputSchemas === 0) &&
      r.inputTokens - r.baselineTokens === r.toolTokens,
    "Inconsistent provider counts"
  );
export type ModelCount = z.infer<typeof modelCountSchema>;

export function validateProvider(options: ProviderOptions) {
  const checked = providerOptionsSchema.safeParse(options);
  // Never interpolate credentials, rejected input or response bodies in diagnostics.
  if (!checked.success)
    throw new Error(
      "A provider, explicit model ID, positive timeout and API key are required for native counting."
    );
  const { provider: p } = checked.data;
  if (
    process.env[
      p === "anthropic" ? "TARE_DISABLE_ANTHROPIC_TOKEN_API" : "TARE_DISABLE_OPENAI_TOKEN_API"
    ] === "1"
  )
    throw new Error("Provider counting is disabled by the environment.");
  return checked.data;
}

export function nativeTools(tools: readonly McpToolInput[], p: ProviderOptions["provider"]) {
  const names = new Set<string>();
  if (!tools.length) throw new Error("Native counting requires a nonempty tool catalog.");
  return tools.map((t) => {
    const { name, description } = t;
    if (
      typeof name !== "string" ||
      !/^[a-zA-Z0-9_-]+$/.test(name) ||
      name.length > (p === "openai" ? 128 : 64) ||
      names.has(name)
    )
      throw new Error(
        "Native counting requires unique tool names within provider length limits using letters, digits, underscores or hyphens."
      );
    names.add(name);
    const schema = t.inputSchema ?? t.input_schema;
    if (
      !schema ||
      typeof schema !== "object" ||
      Array.isArray(schema) ||
      !("type" in schema) ||
      schema.type !== "object" ||
      (description !== undefined && typeof description !== "string")
    )
      throw new Error(
        "Native counting requires an object input schema and optional text description."
      );
    const input = stableValue(schema);
    if (p === "anthropic") return { name, description, input_schema: input };
    // Responses supports an output schema for JSON serialized as a string.
    const output = t.outputSchema;
    if (output !== undefined && (!output || typeof output !== "object" || Array.isArray(output)))
      throw new Error("Expected an object output schema.");
    return {
      type: "function",
      name,
      description,
      parameters: input,
      strict: false,
      ...(output === undefined ? {} : { output_schema: stableValue(output) })
    };
  });
}

export async function countInput(options: ProviderOptions, body: Record<string, unknown>) {
  const { provider: p, apiKey, model, timeoutMs } = validateProvider(options);
  const openai = p === "openai";
  const url = openai
    ? "https://api.openai.com/v1/responses/input_tokens"
    : "https://api.anthropic.com/v1/messages/count_tokens";
  const headers: Record<string, string> = openai
    ? { authorization: "Bearer " + apiKey }
    : { "x-api-key": apiKey, "anthropic-version": "2023-06-01" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs ?? 15000);
  let status: number | undefined;
  try {
    const res = await fetch(url, {
      method: "POST",
      redirect: "error",
      signal: controller.signal,
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ ...body, model })
    });
    status = res.status;
    if (res.ok) {
      const data = (await res.json()) as { input_tokens?: number };
      const n = data.input_tokens;
      if (typeof n === "number" && Number.isSafeInteger(n) && n > 0) return n;
    }
  } catch {
    // The provider can echo private schema content or the authorization header.
  } finally {
    clearTimeout(timer);
  }
  const why = controller.signal.aborted
    ? "timeout"
    : status === undefined
      ? "network error"
      : status >= 200 && status < 300
        ? "invalid input_tokens"
        : "HTTP " + status;
  throw new Error(`${p} input token count failed (${why}). No local substitution was made.`);
}

export async function countModelTools(
  tools: readonly McpToolInput[],
  options: ProviderOptions
): Promise<ModelCount> {
  const checked = validateProvider(options);
  const { provider, model } = checked;
  const definitions = nativeTools(tools, provider);
  const prompt = "Describe the available tools.";
  const base =
    provider === "openai" ? { input: prompt } : { messages: [{ role: "user", content: prompt }] };
  const baselineTokens = await countInput(checked, base);
  const inputTokens = await countInput(checked, { ...base, tools: definitions });
  if (inputTokens < baselineTokens)
    throw new Error("Provider returned fewer tokens with tools. Recheck this model.");
  return {
    provider,
    model,
    method: "native-tools-v1",
    tools: tools.length,
    omittedOutputSchemas:
      provider === "anthropic" ? tools.filter((t) => t.outputSchema !== undefined).length : 0,
    outputSchemas: definitions.filter((t) => "output_schema" in t).length,
    inputTokens,
    baselineTokens,
    toolTokens: inputTokens - baselineTokens
  };
}
