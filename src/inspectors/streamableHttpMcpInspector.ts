import { VERSION } from "../version.js";
import { resolveHeaderEnv } from "../utils/envInterpolation.js";
import { formatTimeout, TimeoutError, withTimeout } from "../utils/timeout.js";
import { readCatalog } from "./mcpTools.js";
import { createStaticInspection } from "./staticInspector.js";
import type { InspectorOptions, InspectedServer, NormalizedServer } from "./types.js";

function errorStatus(error: unknown): number | undefined {
  if (error && typeof error === "object" && "status" in error) {
    const status = Number((error as { status?: unknown }).status);
    return Number.isFinite(status) ? status : undefined;
  }

  const text = error instanceof Error ? error.message : String(error ?? "");
  const match = text.match(/\b(401|403|404|405|415|500|502|503|504)\b/);
  return match ? Number(match[1]) : undefined;
}

function failureWarnings(error: unknown, timeoutMs: number): string[] {
  const status = errorStatus(error);
  // HTTP errors may quote a signed URL or response body. Only expose the status.

  if (error instanceof TimeoutError) {
    return [
      `Streamable HTTP inspection failed after ${formatTimeout(timeoutMs)}.`,
      "The server may require credentials, an Authorization header, or a valid MCP session.",
      "Static config only sees URL/headers metadata, not actual tool schemas.",
      "Token estimate for this server is insufficient."
    ];
  }

  if (status === 401 || status === 403) {
    const label = status === 401 ? "401 Unauthorized" : "403 Forbidden";
    return [
      `Streamable HTTP inspection failed with ${label}.`,
      "The server requires valid credentials or Authorization headers.",
      "Static fallback cannot see actual tool schemas."
    ];
  }

  if (status === 404 || status === 405 || status === 415) {
    return [
      `Streamable HTTP inspection failed with ${status}.`,
      "The URL may not be the MCP endpoint or may use a different transport.",
      "Static fallback cannot see actual tool schemas."
    ];
  }

  return [
    status
      ? `Streamable HTTP inspection failed with ${status}.`
      : "Streamable HTTP inspection failed.",
    "The server may require credentials, an Authorization header, or a valid MCP session.",
    "Static config only sees URL/headers metadata, not actual tool schemas.",
    "Token estimate for this server is insufficient."
  ];
}

export async function inspectStreamableHttpServer(
  server: NormalizedServer,
  options: InspectorOptions
): Promise<InspectedServer> {
  if (!server.url) {
    return createStaticInspection(server, "fallback-static-insufficient", [
      "Streamable HTTP inspection failed.",
      "HTTP server config has no url.",
      "Static config only sees URL/headers metadata, not actual tool schemas.",
      "Token estimate for this server is insufficient."
    ]);
  }

  let url: URL;
  try {
    url = new URL(server.url);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new Error("Expected an HTTP(S) endpoint without embedded credentials.");
    }
  } catch {
    return createStaticInspection(server, "fallback-static-insufficient", [
      "Streamable HTTP inspection failed.",
      "HTTP server config has an invalid url.",
      "Static config only sees URL/headers metadata, not actual tool schemas.",
      "Token estimate for this server is insufficient."
    ]);
  }

  const headerResolution = resolveHeaderEnv(server.headers);
  if (!headerResolution.ok) {
    const firstMissing = headerResolution.missing[0] ?? "unknown";
    const headerName =
      Object.keys(server.headers ?? {}).find((key) =>
        (server.headers?.[key] ?? "").includes(firstMissing)
      ) ?? "configured";

    return createStaticInspection(server, "fallback-static-insufficient", [
      `missing environment variable ${firstMissing} for ${headerName} header.`,
      "Static config only sees URL/headers metadata, not actual tool schemas.",
      "Token estimate for this server is insufficient."
    ]);
  }

  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport, StreamableHTTPError } =
    await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: {
      headers: headerResolution.headers
    },
    fetch: options.fetch
  });
  const client = new Client({ name: "tare-mcp", version: VERSION }, { capabilities: {} });

  const close = async () => {
    await client.close().catch(() => undefined);
    await transport.close().catch(() => undefined);
  };

  try {
    const catalog = await withTimeout(
      (async () => {
        await client.connect(transport);
        return readCatalog(client, options.includeInstructions);
      })(),
      options.timeoutMs,
      close
    );

    await close();

    return {
      name: server.name,
      sourceConfigPath: server.sourceConfigPath,
      transport: "streamable-http",
      urlHost: url.host,
      ...catalog,
      inspectionMode: "live",
      confidence: "high",
      warnings: []
    };
  } catch (error) {
    await close();
    return createStaticInspection(
      server,
      "fallback-static-insufficient",
      failureWarnings(
        error instanceof StreamableHTTPError ? { status: error.code } : error,
        options.timeoutMs
      )
    );
  }
}
