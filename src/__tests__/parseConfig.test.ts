import { describe, expect, it } from "vitest";
import { parseConfigText } from "../discovery/parseConfig.js";

describe("parseConfigText", () => {
  it("parses Claude-style mcpServers config", () => {
    const parsed = parseConfigText(
      JSON.stringify({
        mcpServers: {
          github: {
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-github"],
            env: { GITHUB_PERSONAL_ACCESS_TOKEN: "secret" }
          }
        }
      }),
      "/tmp/config.json"
    );

    expect(parsed.servers[0]).toMatchObject({
      name: "github",
      command: "npx",
      transport: "stdio"
    });
  });

  it.each([
    { command: "node", disabled: "true" },
    { command: "node", type: "http" },
    { url: "https://example.test", transport: "stdio" },
    { command: "node", args: ["--read-only", 1] },
    { command: "node", env: { LIMIT: false } },
    { url: "https://example.test", headers: { Authorization: 1 } },
    { command: "node", url: "https://example.test" }
  ])("never partially executes an ambiguous or malformed definition %j", (server) => {
    const result = parseConfigText(JSON.stringify({ mcpServers: { one: server } }), "mcp.json");
    expect(result.servers).toEqual([]);
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it("parses alternate servers config shape", () => {
    const parsed = parseConfigText(
      JSON.stringify({
        servers: {
          filesystem: {
            command: "node",
            args: ["server.js"]
          }
        }
      }),
      "/tmp/config.json"
    );

    expect(parsed.servers[0]).toMatchObject({
      name: "filesystem",
      command: "node",
      transport: "stdio"
    });
  });

  it("parses nested mcp.servers config shape", () => {
    const parsed = parseConfigText(
      JSON.stringify({
        mcp: {
          servers: {
            linear: {
              command: "linear-mcp"
            }
          }
        }
      }),
      "/tmp/config.json"
    );

    expect(parsed.servers[0]).toMatchObject({
      name: "linear",
      command: "linear-mcp",
      transport: "stdio"
    });
  });

  it("parses hosted Streamable HTTP config with url", () => {
    const parsed = parseConfigText(
      JSON.stringify({
        mcpServers: {
          last9: {
            url: "https://mcp.last9.io/mcp",
            headers: {
              Authorization: "Bearer ${LAST9_MCP_TOKEN}"
            }
          }
        }
      }),
      "/tmp/config.json"
    );

    expect(parsed.servers[0]).toMatchObject({
      name: "last9",
      url: "https://mcp.last9.io/mcp",
      transport: "streamable-http"
    });
  });

  it('treats type: "http" URL configs as Streamable HTTP', () => {
    const parsed = parseConfigText(
      JSON.stringify({
        mcpServers: {
          last9: {
            type: "http",
            url: "https://app.last9.io/mcp"
          }
        }
      }),
      "/tmp/config.json"
    );

    expect(parsed.servers[0]).toMatchObject({
      name: "last9",
      url: "https://app.last9.io/mcp",
      transport: "streamable-http"
    });
  });

  it("produces warnings for malformed config instead of crashing", () => {
    const parsed = parseConfigText('{"token": invalid-secret-value}', "/tmp/bad.json");
    expect(parsed.warnings.join(" ")).not.toContain("invalid-secret-value");
    expect(parsed.servers).toEqual([]);
    expect(parsed.warnings[0]).toContain("malformed JSON");
  });

  it("warns on a malformed map even when a second map is usable", () => {
    const parsed = parseConfigText(
      JSON.stringify({ servers: [], mcpServers: { live: { command: "node" } } }),
      "mcp.json"
    );
    expect(parsed.servers).toHaveLength(1);
    expect(parsed.warnings).toEqual(["mcp.json: servers must be a JSON object."]);
  });

  it("prefers a later enabled server over an earlier disabled duplicate", () => {
    const parsed = parseConfigText(
      JSON.stringify({
        mcpServers: {
          github: { command: "disabled-github", disabled: true }
        },
        mcp: {
          servers: {
            github: { command: "enabled-github" }
          }
        }
      }),
      "/tmp/config.json"
    );

    expect(parsed.servers).toHaveLength(1);
    expect(parsed.servers[0]).toMatchObject({
      name: "github",
      command: "enabled-github",
      disabled: false
    });
    expect(parsed.warnings.join("\n")).toContain("replaced by a later enabled definition");
  });
});
