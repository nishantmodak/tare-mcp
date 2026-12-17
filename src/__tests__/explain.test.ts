import { describe, expect, it, vi } from "vitest";
import { explainTool } from "../analysis/explain.js";
import { renderExplanation } from "../reporters/explainReporter.js";
import { measureTools } from "../api/measureTools.js";
import { TareReportSchema } from "../diff/loadReport.js";

const tool = {
  name: "query",
  description: "Run a query.",
  input_schema: {
    type: "object",
    properties: {
      "a~/b": {
        type: "array",
        items: { type: "string", enum: Array.from({ length: 200 }, (_, i) => `private-value-${i}`) }
      },
      limit: { type: "integer" }
    }
  },
  outputSchema: { type: "object", properties: { result: { type: "string" } } },
  annotations: { readOnlyHint: true },
  metadata: { label: "private-metadata" }
};

describe("tool explanations", () => {
  it("preserves existing reports, reconciles all counters and only exposes schema paths", async () => {
    const normal = await measureTools([tool], { budget: 1 });
    const report = await measureTools([tool], { explain: true, budget: 1 });
    expect(normal.servers[0].tools[0]).not.toHaveProperty("breakdown");
    expect(report.summary).toEqual(normal.summary);
    expect(report.metadata).toEqual({ ...normal.metadata, optimizationTokenizer: "claude" });
    expect(normal.optimizations).toBeUndefined();
    const parsed = TareReportSchema.parse(JSON.parse(JSON.stringify(report)));
    const detail = parsed.servers[0].tools[0];
    const { fields, schemaContributors } = detail.breakdown!;
    for (const key of ["claude", "openaiCl100k", "openaiO200k"] as const) {
      expect(Object.values(fields).every((field) => field[key]! > 0)).toBe(true);
      expect(Object.values(fields).reduce((sum, field) => sum + field[key]!, 0)).toBe(
        detail.estimatedTokens[key]
      );
      expect(schemaContributors[0].estimatedTokens[key]).toBeLessThanOrEqual(
        fields.inputSchema[key]!
      );
    }
    expect(schemaContributors).toHaveLength(3);
    expect(schemaContributors[0].path).toBe("/inputSchema/properties/a~0~1b/items/enum");
    expect(JSON.stringify(report)).not.toContain("private-");
  });

  it("ranks one actionable section per tool and omits small edits", async () => {
    const report = await measureTools(
      [
        { name: "tiny", description: "Ping." },
        { name: "verbose", description: "example ".repeat(110) },
        tool
      ],
      { explain: true }
    );
    const suggestions = report.optimizations!;
    expect(suggestions.map((s) => s.tool)).toEqual(["query", "verbose"]);
    expect(suggestions[0].path).toBe("/inputSchema/properties/a~0~1b/items/enum");
    expect(suggestions[0].message).toContain("lookup");
    expect(suggestions[1].path).toBe("/description");
    expect(suggestions[0].estimatedTokens.claude).toBeGreaterThan(
      suggestions[1].estimatedTokens.claude
    );
    expect(TareReportSchema.parse(report).optimizations).toEqual(suggestions);
  });

  it("rejects a non-boolean API option", async () => {
    await expect(measureTools([tool], { explain: "false" as unknown as boolean })).rejects.toThrow(
      "options.explain"
    );
  });

  it("keeps missing fields at zero and assigns a bare tool to the wrapper", async () => {
    const report = await measureTools([{ name: "ping" }], { explain: true });
    const detail = report.servers[0].tools[0];
    expect(detail.breakdown?.fields.overhead).toEqual(detail.estimatedTokens);
    expect(detail.breakdown?.fields.inputSchema).toEqual({
      claude: 0,
      openaiCl100k: 0,
      openaiO200k: 0
    });
    expect(detail.breakdown?.schemaContributors).toEqual([]);
  });

  it("includes output schema paths and ignores property insertion order", async () => {
    const properties = { large: { description: "long ".repeat(100) }, small: { type: "integer" } };
    const explain = async (value: object) => {
      const report = await measureTools([{ name: "test", outputSchema: { properties: value } }], {
        explain: true
      });
      return report.servers[0].tools[0].breakdown!;
    };
    const detail = await explain(properties);
    expect(detail).toEqual(await explain({ small: properties.small, large: properties.large }));
    expect(detail.schemaContributors[0].path).toBe("/outputSchema/properties/large");
  });

  it("chooses the top three using the requested tokenizer before truncating", async () => {
    const properties = Object.fromEntries(
      Array.from({ length: 8 }, (_, i) => [
        "p" + i,
        { type: "string", description: "example ".repeat(5) }
      ])
    );
    const payload = {
      server: "a",
      transport: "programmatic" as const,
      tool: { name: "ping", inputSchema: { type: "object", properties } }
    };
    const tokens = { claude: 414, openaiCl100k: 375 };
    const claude = await explainTool(payload, tokens, "claude");
    const openai = await explainTool(payload, tokens, "openai");
    expect(claude.schemaContributors[0].path).toBe("/inputSchema/properties/p3");
    expect(openai.schemaContributors[0].path).toBe("/inputSchema/properties/p0");
  });

  it("keeps control characters in identifiers and paths out of displayed lines", async () => {
    const report = await measureTools(
      [
        {
          name: "query\n::warning::bad",
          inputSchema: { properties: { "field\r\u001b": { description: "test ".repeat(70) } } }
        }
      ],
      { explain: true }
    );
    const output = renderExplanation(report, "claude", {});
    expect(output).not.toContain("\n::warning::");
    expect(output).toContain("field\\u000d\\u001b");
    expect(report.servers[0].tools[0].name).toContain("\n");
  });

  it("does not mix suggestions for distinct server and tool pairs with the same display name", async () => {
    const report = await measureTools(
      [
        { server: "a.b", name: "c", description: "example ".repeat(200) },
        { server: "a", name: "b.c", metadata: { text: "metadata ".repeat(60) } }
      ],
      { explain: true }
    );
    expect(() => renderExplanation(report, "claude", { tool: "a.b.c" })).toThrow("Ambiguous");
    const output = renderExplanation(report, "claude", { top: 1 });
    expect(output).toContain("/description");
    expect(output).not.toContain("/metadata");
  });

  it("uses local shares for API totals without sending field-level requests", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => Response.json({ input_tokens: 137 }));
    try {
      const report = await measureTools([tool], {
        explain: true,
        claudeTokenizerMode: "api",
        anthropicApiKey: "test"
      });
      expect(fetch).toHaveBeenCalledTimes(2); // server metadata and the complete tool
      const fields = report.servers[0].tools[0].breakdown!.fields;
      expect(Object.values(fields).reduce((sum, field) => sum + field.claude, 0)).toBe(137);
    } finally {
      fetch.mockRestore();
    }
  });
});
