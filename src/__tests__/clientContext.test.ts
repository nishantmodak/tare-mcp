import { expect, it, describe, vi } from "vitest";
import { measureTools } from "../api/measureTools.js";
import { TareReportSchema } from "../diff/loadReport.js";
import { renderClientComparison } from "../reporters/clientReporter.js";
import { renderExplanation } from "../reporters/explainReporter.js";
import type { ClientOptions } from "../analysis/clientContext.js";

const inputSchema = { type: "object", properties: { region: { type: "string" } } };
const tool = { name: "lookup", description: "Look up a sample.", inputSchema };
const clientOptions = { client: "all" } as const;
const secret = "private server instructions";
const render = (
  text: string | null,
  options: ClientOptions = clientOptions,
  description = tool.description
) =>
  measureTools([{ ...tool, description }], {
    clientOptions: options,
    serverInstructions: { agent: text }
  });

describe("client projections", () => {
  it("separates the first line, full instructions and catalog without exposing text", async () => {
    const instructions = "x".repeat(136) + "\n" + secret.padEnd(6309, "!");
    const report = await render(instructions);
    const [direct, preview, upfront, search] = report.servers[0].clientContexts!;
    expect(report.summary).toEqual((await measureTools([tool])).summary);
    expect(direct).toMatchObject({
      client: "codex",
      loading: "direct",
      initialInstructionLength: 6446
    });
    expect(preview).toMatchObject({
      client: "codex",
      loading: "deferred",
      initialInstructionLength: 136,
      matchedInstructionTokens: direct.initialInstructionTokens
    });
    expect(preview.initialNamespaceTokens).toBe(1);
    expect(preview.initialTokens).toBe(preview.initialInstructionTokens! + 1);
    expect(direct.initialTokens).toBe(
      direct.initialInstructionTokens! + direct.tools[0].definitionTokens
    );
    expect(upfront).toMatchObject({ client: "claude-code", initialInstructionLength: 4096 });
    expect(search.initialToolNameTokens).toBe(2);
    expect(search.initialTokens).toBe(upfront.initialInstructionTokens! + 2);
    const json = JSON.stringify(report);
    expect(TareReportSchema.parse(JSON.parse(json)).servers[0].clientContexts).toEqual(
      report.servers[0].clientContexts
    );
    expect(json + renderClientComparison(report)).not.toContain(secret);
    expect(renderClientComparison(report)).toContain("2350 beyond the limit");
  });
  it("distinguishes an absent initialize field from unknown programmatic input", async () => {
    const unknown = await measureTools([tool], { clientOptions });
    expect(
      unknown.servers[0].clientContexts!.every(
        (r) => r.instructions === "unknown" && r.initialTokens === null
      )
    ).toBe(true);
    const absent = await render(null);
    expect(absent.servers[0].clientContexts![0]).toMatchObject({
      instructions: "absent",
      instructionLength: 0
    });
    expect(absent.servers[0].clientContexts![0].initialTokens).toBeGreaterThan(0);
    expect((await measureTools([tool])).servers[0]).not.toHaveProperty("clientContexts");
    await expect(
      measureTools([tool], { clientOptions, serverInstructions: { agent: 42 as never } })
    ).rejects.toThrow(/serverInstructions/);
  });
  it("keeps the exact 250-scalar preview and signals an ellipsis only above 250", async () => {
    for (const n of [249, 250, 251]) {
      const r = await render("🦀".repeat(n), { client: "codex" });
      expect(r.servers[0].clientContexts![1]).toMatchObject({
        initialInstructionLength: n > 250 ? 247 : n,
        previewEllipsis: n > 250
      });
    }
  });

  it("keeps server data separate, including inherited property names", async () => {
    const report = await measureTools(
      [
        { ...tool, server: "toString" },
        { ...tool, server: "other" }
      ],
      { clientOptions, serverInstructions: { other: secret } }
    );
    expect(report.servers.find((s) => s.name === "toString")!.clientContexts![0].instructions).toBe(
      "unknown"
    );
    expect(
      report.servers.find((s) => s.name === "other")!.clientContexts![0].instructionLength
    ).toBe(secret.length);
  });
  it("models the first trimmed line and different Unicode units", async () => {
    const report = await render("  🦀" + "🦀".repeat(251) + "  \r\nmore", {
      client: "all",
      claudeLimit: 512
    });
    const [direct, deferred, claude] = report.servers[0].clientContexts!;
    expect(direct.instructionLength).toBe(262);
    expect(deferred.initialInstructionLength).toBe(247);
    expect(deferred.previewEllipsis).toBe(true);
    expect(claude.instructionLength).toBe(514);
    expect(claude.initialInstructionLength).toBe(512);
    const short = await render("  abc   \r\nxyz");
    expect(short.servers[0].clientContexts![1].initialInstructionLength).toBe(3);
  });
  it.each([
    ["2.1.279", 9, 2048, 2048],
    ["2.1.280", 9, 9, 9],
    ["2.1.294", undefined, 2048, 2048],
    ["2.1.295", undefined, 2048, 16384],
    ["2.1.296", undefined, 4096, 16384],
    ["2.1.300", 8192, 8192, 8192]
  ] as const)("models Claude Code %s and its override", async (version, limit, up, after) => {
    const r = await render(
      "a".repeat(up),
      { client: "claude-code", claudeCodeVersion: version, claudeLimit: limit },
      "b".repeat(after + 1)
    );
    const [direct, search] = r.servers[0].clientContexts!;
    expect(direct.initialInstructionLength).toBe(up);
    expect(direct.tools[0].descriptionVisible).toBe(up);
    expect(search.tools[0].descriptionVisible).toBe(after);
    expect(search.searchMatchLimit).toBe(up);
    expect(renderClientComparison(r)).not.toContain("beyond the limit");
    expect(renderClientComparison(r)).toContain("description cut");
  });
  it("does not count output schemas in the client projection or change the budget", async () => {
    const big = { ...tool, outputSchema: { type: "object", description: "long ".repeat(200) } };
    const plain = await render(secret, { client: "codex" });
    const result = await measureTools([big], {
      clientOptions: { client: "codex" },
      serverInstructions: { agent: secret },
      budget: 1
    });
    expect(result.servers[0].clientContexts).toEqual(plain.servers[0].clientContexts);
    expect(result.summary.estimatedTokens.claude).toBeGreaterThan(
      plain.summary.estimatedTokens.claude
    );
    expect(result.metadata.budgetExceeded).toBe(true);
  });
});

const shared = "Use the cursor from the previous response to retrieve the next page.";
const phrase = "Opaque pagination cursor.";
const duplicate = {
  name: "search_issues",
  description: "Search issues by repository, label and creation date. " + shared,
  inputSchema: {
    type: "object",
    properties: { cursor: { type: "string", description: phrase + " " + shared } }
  }
};
describe("repeated guidance", () => {
  it("recounts the edited payload and preserves the original tool, budget and field totals", async () => {
    const original = structuredClone(duplicate);
    const report = await measureTools([duplicate], { explain: true, budget: 1 });
    const [finding] = report.repeatedGuidance!;
    const edited = structuredClone(duplicate);
    edited.inputSchema.properties.cursor.description = phrase;
    const after = await measureTools([edited]);
    expect(finding.matches).toEqual([
      {
        toolPath: "/description",
        parameterPath: "/inputSchema/properties/cursor/description",
        toolPassage: shared,
        parameterPassage: shared
      }
    ]);
    expect(finding.before).toEqual(report.servers[0].tools[0].estimatedTokens);
    expect(finding.after).toEqual(after.servers[0].tools[0].estimatedTokens);
    expect(finding.estimatedSavings).toEqual({ claude: 14, openaiCl100k: 13, openaiO200k: 13 });
    expect(report.metadata.budgetExceeded).toBe(true);
    expect(duplicate).toEqual(original);
    expect(TareReportSchema.parse(report).repeatedGuidance).toEqual(report.repeatedGuidance);
    expect((await measureTools([duplicate])).repeatedGuidance).toBeUndefined();
    expect(renderExplanation(report, "claude", {})).toContain("130 → 116");
  });
  it("combines nested edits, escapes pointers, preserves unrelated formatting and ranks by savings", async () => {
    const property = {
      type: "string",
      description: shared.replace("the cursor", "the     cursor").slice(0, -1)
    };
    const original = {
      name: "nested",
      description: shared,
      inputSchema: {
        properties: {
          "a~/b": { items: { type: "object", properties: { next: property } } },
          x: property,
          y: { description: "First line.\n  Second line. " + shared }
        }
      }
    };
    const after = {
      name: "nested",
      description: shared,
      inputSchema: {
        properties: {
          "a~/b": { items: { type: "object", properties: { next: { type: "string" } } } },
          x: { type: "string" },
          y: { description: "First line.\n  Second line." }
        }
      }
    };
    const report = await measureTools([duplicate, original], { explain: true });
    const [a, b] = report.repeatedGuidance!;
    expect(a.tool).toBe("nested");
    expect(a.estimatedSavings.claude).toBeGreaterThan(b.estimatedSavings.claude);
    expect(a.matches).toHaveLength(3);
    expect(a.matches[0].parameterPath).toBe(
      "/inputSchema/properties/a~0~1b/items/properties/next/description"
    );
    expect(a.after).toEqual((await measureTools([after])).servers[0].tools[0].estimatedTokens);
    expect(renderExplanation(report, "claude", { tool: "agent.search_issues" })).not.toContain(
      "a~0~1b"
    );
  });
  it("ignores short labels, changed constraints and data examples", async () => {
    const r = await measureTools(
      [
        {
          ...duplicate,
          description: "Simple. " + shared,
          inputSchema: {
            properties: {
              x: {
                description: shared.replace("Use", "Do not use"),
                examples: [{ description: shared }],
                default: { description: shared }
              },
              y: { description: "Simple." }
            }
          },
          outputSchema: duplicate.inputSchema
        }
      ],
      { explain: true }
    );
    expect(r.repeatedGuidance).toEqual([]);
  });
  it("bounds reported passages without clipping the text used for comparison or pricing", async () => {
    const long = "a".repeat(236) + "🙂 " + shared;
    const original = {
      ...tool,
      description: long,
      inputSchema: { properties: { x: { type: "string", description: long } } }
    };
    const r = await measureTools([original], {
      explain: true,
      clientOptions: { client: "claude-code", claudeLimit: 80 }
    });
    const finding = r.repeatedGuidance![0];
    expect(finding.matches[0].toolPassage).toBe("a".repeat(236) + "...");
    expect(finding.matches[0].parameterPassage).toBe(finding.matches[0].toolPassage);
    const edited = { ...original, inputSchema: { properties: { x: { type: "string" } } } };
    expect(finding.after).toEqual(
      (await measureTools([edited])).servers[0].tools[0].estimatedTokens
    );
    expect(renderExplanation(r, "claude", {})).toContain("Verify the retained passage is visible");
    const different = await measureTools(
      [{ ...original, description: long.slice(0, -1) + " extra." }],
      {
        explain: true
      }
    );
    expect(different.repeatedGuidance).toEqual([]);
  });

  it("keeps passages out of CI terminal output", async () => {
    const report = await measureTools([duplicate], { explain: true });
    vi.stubEnv("CI", "true");
    try {
      const text = renderExplanation(report, "claude", {});
      expect(text).not.toContain(shared);
      expect(text).toContain("/inputSchema/properties/cursor/description");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("never sends instructions or simulated edits to the counting API", async () => {
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => Response.json({ input_tokens: 99 }));
    try {
      const report = await measureTools([duplicate], {
        clientOptions,
        serverInstructions: { agent: secret },
        explain: true,
        claudeTokenizerMode: "api",
        anthropicApiKey: "test"
      });
      expect(request).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(request.mock.calls)).not.toContain(secret);
      expect(report.provenance?.claude).toMatch(/^api:/);
      expect(report.repeatedGuidance![0].before.claude).toBe(130);
      expect(report.repeatedGuidance![0].counter).toMatch(/^local/);
    } finally {
      request.mockRestore();
    }
  });
});
