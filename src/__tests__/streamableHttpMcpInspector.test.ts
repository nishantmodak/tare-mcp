import { describe, expect, it, vi } from "vitest";
import { inspectStreamableHttpServer } from "../inspectors/streamableHttpMcpInspector.js";
import type { NormalizedServer } from "../inspectors/types.js";

function httpServer(overrides: Partial<NormalizedServer> = {}): NormalizedServer {
  return {
    name: "hosted",
    url: "http://127.0.0.1/mcp",
    sourceConfigPath: "/tmp/mcp.json",
    transport: "streamable-http",
    ...overrides
  };
}

function statusFetch(status: number): typeof fetch {
  return vi.fn(async () => new Response("fixture", { status })) as unknown as typeof fetch;
}

describe("inspectStreamableHttpServer", () => {
  it("reads instructions from the HTTP handshake without a second connection", async () => {
    let handshakes = 0;
    const result = await inspectStreamableHttpServer(httpServer(), {
      timeoutMs: 2000,
      includeInstructions: true,
      fetch: async (_, init) => {
        if (init?.method !== "POST") return new Response(null, { status: 405 });
        const { method, id, params } = JSON.parse(String(init.body));
        if (id === undefined) return new Response(null, { status: 202 });
        if (method === "initialize") handshakes++;
        const result =
          method === "initialize"
            ? {
                protocolVersion: params.protocolVersion,
                capabilities: { tools: {} },
                serverInfo: { name: "fixture", version: "1" },
                instructions: "private routing guidance"
              }
            : { tools: [{ name: "list", inputSchema: { type: "object" } }] };
        return Response.json({ jsonrpc: "2.0", id, result });
      }
    });
    expect(result.instructions).toBe("private routing guidance");
    expect(result.toolDefinitions).toHaveLength(1);
    expect(handshakes).toBe(1);
  });

  it("handles hosted server auth failure gracefully", async () => {
    const result = await inspectStreamableHttpServer(
      httpServer({ headers: { Authorization: "Bearer hosted-secret-token" } }),
      { timeoutMs: 500, fetch: statusFetch(401) }
    );

    const serialized = JSON.stringify(result);
    expect(result.inspectionMode).toBe("fallback-static-insufficient");
    expect(result.warnings.join("\n")).toContain("credentials");
    expect(serialized).not.toContain("hosted-secret-token");
  });

  it.each([404, 405, 415])(
    "handles %s as wrong endpoint or incompatible transport",
    async (status) => {
      const result = await inspectStreamableHttpServer(httpServer(), {
        timeoutMs: 500,
        fetch: statusFetch(status)
      });

      expect(result.inspectionMode).toBe("fallback-static-insufficient");
      expect(result.warnings.join("\n")).toContain("URL may not be the MCP endpoint");
    }
  );

  it("does not echo endpoint secrets or response bodies into reports", async () => {
    const result = await inspectStreamableHttpServer(
      httpServer({ url: "https://example.test/mcp?sig=private-query" }),
      {
        timeoutMs: 500,
        fetch: async () => new Response("private-response", { status: 500 })
      }
    );
    expect(result.inspectionMode).toBe("fallback-static-insufficient");
    expect(JSON.stringify(result)).not.toContain("private-");
    expect(result.warnings[0]).toContain("500");
  });

  it.each(["file:///example", "https://user:private-password@example.test/mcp"])(
    "rejects invalid endpoint %s before fetch",
    async (url) => {
      const fetch = statusFetch(500);
      const result = await inspectStreamableHttpServer(httpServer({ url }), {
        fetch,
        timeoutMs: 500
      });
      expect(result.inspectionMode).toBe("fallback-static-insufficient");
      expect(fetch).not.toHaveBeenCalled();
      expect(JSON.stringify(result)).not.toContain("private-password");
    }
  );

  it("falls back on timeout", async () => {
    const neverFetch = vi.fn(() => new Promise<Response>(() => undefined));

    const result = await inspectStreamableHttpServer(httpServer(), {
      timeoutMs: 50,
      fetch: neverFetch as unknown as typeof fetch
    });

    expect(result.inspectionMode).toBe("fallback-static-insufficient");
    expect(result.warnings.join("\n")).toContain("Streamable HTTP inspection failed after");
  });

  it("missing header env interpolation fails gracefully", async () => {
    const result = await inspectStreamableHttpServer(
      httpServer({ headers: { Authorization: "Bearer ${MISSING_TARE_TEST_TOKEN}" } }),
      { timeoutMs: 50 }
    );

    expect(result.inspectionMode).toBe("fallback-static-insufficient");
    expect(result.warnings.join("\n")).toContain(
      "missing environment variable MISSING_TARE_TEST_TOKEN"
    );
  });
});
