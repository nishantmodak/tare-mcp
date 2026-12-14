import { z } from "zod";
import type { NormalizedServer, TransportKind } from "../inspectors/types.js";

const nonBlank = z.string().refine((value) => value.trim().length > 0);
const stringMap = z.record(z.string(), z.string());
const ServerConfigSchema = z.object({
  command: nonBlank.optional(),
  args: z.array(z.string()).optional(),
  env: stringMap.optional(),
  url: nonBlank.optional(),
  headers: stringMap.optional(),
  disabled: z.boolean().default(false),
  transport: z.string().optional(),
  type: z.string().optional()
});

export type NormalizeResult = {
  server?: NormalizedServer;
  warnings: string[];
};

function inferTransport(
  config: z.infer<typeof ServerConfigSchema>,
  explicit: string
): TransportKind {
  if (explicit.includes("sse")) return "sse";
  if (config.command) return "stdio";
  if (config.url) return "streamable-http";
  return "unknown";
}

export function normalizeServer(
  name: string,
  rawConfig: unknown,
  sourceConfigPath: string
): NormalizeResult {
  // Invalid arguments or headers can change the access a server grants. Skip
  // the entire definition and never include raw values in a diagnostic.
  const prefix = `${sourceConfigPath}: server "${name}"`;
  const parsed = ServerConfigSchema.safeParse(rawConfig);
  if (!parsed.success || !name.trim()) {
    const field = parsed.success ? "name" : parsed.error.issues[0]?.path[0];
    const problem = field ? `has invalid ${String(field)}` : "is malformed";
    return { warnings: [`${prefix} ${problem} and was skipped.`] };
  }

  const { command, args, env, url, headers, disabled } = parsed.data;
  const declared = (parsed.data.transport ?? parsed.data.type ?? "").toLowerCase();
  if ((command && url) || (command && declared.includes("http")) || (url && declared === "stdio")) {
    return { warnings: [`${prefix} has conflicting transports and was skipped.`] };
  }
  return {
    server: {
      name,
      command,
      args,
      env,
      url,
      headers,
      disabled,
      sourceConfigPath,
      transport: inferTransport(parsed.data, declared)
    },
    warnings: command || url ? [] : [`${prefix} has no command or URL. Transport is unknown.`]
  };
}
