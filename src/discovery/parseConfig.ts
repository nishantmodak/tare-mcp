import { z } from "zod";
import { readUtf8 } from "../utils/fs.js";
import { normalizeServer } from "./normalizeServer.js";
import type { NormalizedServer } from "../inspectors/types.js";

const ObjectSchema = z.record(z.string(), z.unknown());

export type ParsedConfig = {
  path: string;
  servers: NormalizedServer[];
  warnings: string[];
};

function readServerMap(raw: Record<string, unknown>, keyPath: string): unknown {
  const segments = keyPath.split(".");
  let current: unknown = raw;

  for (const segment of segments) {
    if (!current || typeof current !== "object" || Array.isArray(current)) {
      return undefined;
    }

    current = (current as Record<string, unknown>)[segment];
  }

  return current;
}

export function parseConfigText(text: string, sourceConfigPath: string): ParsedConfig {
  let raw: unknown;

  try {
    raw = JSON.parse(text);
  } catch {
    return {
      path: sourceConfigPath,
      servers: [],
      warnings: [`${sourceConfigPath}: malformed JSON.`]
    };
  }

  const parsed = ObjectSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      path: sourceConfigPath,
      servers: [],
      warnings: [`${sourceConfigPath}: config root must be a JSON object.`]
    };
  }

  const servers: NormalizedServer[] = [];
  const warnings: string[] = [];
  const serverIndexes = new Map<string, number>();
  let foundMap = false;

  for (const key of ["mcpServers", "servers", "mcp.servers"]) {
    const map = readServerMap(parsed.data, key);
    if (map === undefined) {
      continue;
    }
    foundMap = true;
    if (!map || typeof map !== "object" || Array.isArray(map)) {
      warnings.push(`${sourceConfigPath}: ${key} must be a JSON object.`);
      continue;
    }
    for (const [name, serverConfig] of Object.entries(map)) {
      const existingIndex = serverIndexes.get(name);
      const existing = existingIndex === undefined ? undefined : servers[existingIndex];
      if (existing && !existing.disabled) {
        warnings.push(`${sourceConfigPath}: duplicate server "${name}" was ignored.`);
        continue;
      }

      const normalized = normalizeServer(name, serverConfig, sourceConfigPath);
      warnings.push(...normalized.warnings);
      if (!normalized.server) {
        continue;
      }

      if (existingIndex === undefined) {
        serverIndexes.set(name, servers.length);
        servers.push(normalized.server);
        continue;
      }

      if (existing?.disabled && !normalized.server.disabled) {
        servers[existingIndex] = normalized.server;
        warnings.push(
          `${sourceConfigPath}: disabled server "${name}" was replaced by a later enabled definition.`
        );
      } else {
        warnings.push(`${sourceConfigPath}: duplicate server "${name}" was ignored.`);
      }
    }
  }

  if (!foundMap) {
    warnings.push(`${sourceConfigPath}: no MCP server map found.`);
  }

  return { path: sourceConfigPath, servers, warnings };
}

export async function parseConfigFile(filePath: string): Promise<ParsedConfig> {
  return parseConfigText(await readUtf8(filePath), filePath);
}
