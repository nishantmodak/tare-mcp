import { afterEach, describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import {
  measureTools,
  compareProfiles,
  checkProfiles,
  countModelTools,
  diffReports,
  evaluateDiffThresholds,
  TareReportSchema,
  OpenAIO200kCounter,
  LocalClaudeEstimator,
  renderHumanReport,
  renderDiffMarkdown,
  renderClientComparison
} from "../index.js";
import { fixturePath } from "./testUtils.js";
import { analyzeServers } from "../analysis/analyze.js";
import { TokenEstimator } from "../tokens/countTokens.js";

const tool = {
  name: "query",
  description: "検索 東京の気温 🚦".repeat(12),
  inputSchema: { type: "object", properties: { region: { type: "string" } } },
  outputSchema: { type: "object", properties: { city: { type: "string" } } },
  annotations: { hint: "private" },
  metadata: { private: true }
};
const opts = { provider: "openai", model: "gpt-5.4", apiKey: "fake-secret" } as const;
const diffOpts = { basePath: "a", headPath: "b", tokenizer: "o200k_base", explain: true } as const;
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
function fakeCounts(...counts: number[]) {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ input_tokens: counts.shift() })
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("native request measurement", () => {
  it("remains local when credentials alone are available", async () => {
    const fetch = fakeCounts();
    vi.stubEnv("OPENAI_API_KEY", "fake");
    vi.stubEnv("ANTHROPIC_API_KEY", "fake");
    const report = await measureTools([tool], {
      anthropicApiKey: "fake",
      explain: true,
      clientOptions: { client: "all" }
    });
    expect(report.modelCount).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    expect(renderHumanReport(report)).toContain("Claude heuristic (cl100k × 1.1)");
    const output = renderHumanReport(report);
    expect(output).toContain(`o200k_base: ${report.summary.estimatedTokens.openaiO200k} tokens`);
    expect(output).toContain(`cl100k_base: ${report.summary.estimatedTokens.openaiCl100k} tokens`);
    expect(output).toContain("--count-model");
  });
  it.each(["openai", "anthropic"] as const)(
    "counts a single %s catalog against a matched baseline",
    async (provider) => {
      const fetch = fakeCounts(8, 148);
      const tools = [tool, { ...tool, name: "query_2" }];
      const config = {
        budget: 1,
        clientOptions: { client: "all" as const },
        serverInstructions: { agent: "private instructions" },
        explain: true
      };
      const report = await measureTools(tools, {
        ...config,
        countModel: { ...opts, provider, model: "model-v1" }
      });
      expect(report.summary).toEqual((await measureTools(tools, config)).summary);
      expect(report.metadata.budgetExceeded).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(2);
      const [[url, base], [second, full]] = fetch.mock.calls;
      expect(url).toBe(
        provider === "openai"
          ? "https://api.openai.com/v1/responses/input_tokens"
          : "https://api.anthropic.com/v1/messages/count_tokens"
      );
      expect(second).toBe(url);
      expect(full).toMatchObject({
        method: "POST",
        redirect: "error",
        headers:
          provider === "openai"
            ? { authorization: "Bearer fake-secret" }
            : { "x-api-key": "fake-secret", "anthropic-version": "2023-06-01" }
      });
      const body = JSON.parse(String(full.body));
      const { tools: definitions, ...rest } = body;
      expect(rest).toEqual(JSON.parse(String(base.body)));
      expect(rest.model).toBe("model-v1");
      expect(definitions).toHaveLength(2);
      expect(definitions[0]).toEqual(
        provider === "openai"
          ? {
              type: "function",
              name: tool.name,
              description: tool.description,
              parameters: tool.inputSchema,
              output_schema: tool.outputSchema,
              strict: false
            }
          : { name: tool.name, description: tool.description, input_schema: tool.inputSchema }
      );
      expect(String(full.body)).not.toMatch(/private|fake-secret|annotations|metadata/);
      expect(report.modelCount).toMatchObject({
        provider,
        method: "native-tools-v1",
        tools: 2,
        inputTokens: 148,
        baselineTokens: 8,
        toolTokens: 140,
        outputSchemas: provider === "openai" ? 2 : 0,
        omittedOutputSchemas: provider === "anthropic" ? 2 : 0
      });
      expect(renderClientComparison(report)).toContain("140 additional tokens");
      expect(renderHumanReport(report)).not.toContain("--count-model");
      const json = JSON.stringify(report);
      expect(json).not.toMatch(/private instructions|fake-secret/);
      expect(TareReportSchema.parse(JSON.parse(json)).modelCount).toEqual(report.modelCount);
    }
  );
  it("fails before making requests for invalid catalogs or missing authorization", async () => {
    const fetch = fakeCounts();
    await expect(countModelTools([tool, tool], opts)).rejects.toThrow(/unique/);
    await expect(countModelTools([{ name: "t" }], opts)).rejects.toThrow(/schema/);
    await expect(countModelTools([tool], { ...opts, apiKey: "" })).rejects.toThrow(/API key/);
    await expect(
      measureTools([tool], { countModel: opts, claudeTokenizerMode: "api" })
    ).rejects.toThrow(/either/);
    vi.stubEnv("TARE_DISABLE_OPENAI_TOKEN_API", "1");
    await expect(countModelTools([tool], opts)).rejects.toThrow(/disabled/);
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([0, -1, 0.5, NaN, 4, Number.MAX_SAFE_INTEGER + 1])(
    "never silently substitutes a bad count (%s)",
    async (n) => {
      fakeCounts(7, n);
      await expect(countModelTools([tool], opts)).rejects.toThrow(/count failed|fewer tokens/);
    }
  );
  it("hides private error responses and aborts timed out requests", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response("private", { status: 401 }))
        .mockImplementationOnce(
          (_url, init) =>
            new Promise((_, reject) =>
              init.signal.addEventListener("abort", () => reject(new Error("fake-secret")))
            )
        )
    );
    await expect(countModelTools([tool], opts)).rejects.toThrow(
      /^openai input token count failed \(HTTP 401\). No local substitution was made\.$/
    );
    await expect(countModelTools([tool], { ...opts, timeoutMs: 5 })).rejects.toThrow(
      /^openai input token count failed \(timeout\). No local substitution was made\.$/
    );
  });
  it("compares provider increments only for matching models, separately from budget totals", async () => {
    fakeCounts(10, 80, 12, 90);
    const a = await measureTools([tool], { countModel: opts });
    const b = await measureTools([tool], { countModel: opts });
    const diff = diffReports(a, b, diffOpts);
    expect(diff.modelChange?.toolTokens).toEqual({ base: 70, head: 78, delta: 8 });
    expect(diff.summary.estimatedTokens.delta.openaiO200k).toBe(0);
    expect(renderDiffMarkdown(diff)).toContain("advisory");
    b.modelCount!.model = "different";
    expect(diffReports(a, b, diffOpts).modelChange).toBeUndefined();
    expect(diffReports(a, b, diffOpts).warnings.join(" ")).toContain(
      "Provider comparison unavailable"
    );
  });
});

describe("deterministic catalog budgets", () => {
  it("counts delimiter text as ordinary input and keeps Claude on cl100k", async () => {
    const o = new OpenAIO200kCounter();
    expect((await o.count("こんにちは世界")).tokens).toBe(2);
    expect((await o.count("a <|endoftext|> b")).tokens).toBe(9);
    expect((await new LocalClaudeEstimator().count("こんにちは世界")).tokens).toBe(5);
  });
  it("preserves the legacy alias while offering an independent modern budget", async () => {
    const report = await measureTools([tool], {
      tokenizer: "o200k_base",
      budget: 1,
      clientOptions: { client: "codex" }
    });
    const totals = report.summary.estimatedTokens;
    expect(totals.openaiO200k).toBeLessThan(totals.openaiCl100k);
    expect(report.metadata.headroom).toBe(1 - totals.openaiO200k!);
    expect(report.servers[0].clientContexts![0].counter).toBe("o200k");
    for (const tokenizer of ["cl100k_base", "openai"] as const) {
      const legacy = await measureTools([tool], {
        tokenizer,
        budget: 1,
        clientOptions: { client: "codex" }
      });
      expect(legacy.metadata.headroom).toBe(1 - totals.openaiCl100k);
      expect(legacy.servers[0].clientContexts![0].counter).toBe("cl100k");
      expect(legacy.summary).toEqual(report.summary);
    }
  });
  it("uses o200k in strict profile checks, explanations and thresholds", async () => {
    const inspect = (description: string) =>
      analyzeServers(
        [
          {
            name: "s",
            transport: "stdio",
            inspectionMode: "live",
            confidence: "high",
            warnings: [],
            sourceConfigPath: "example",
            toolDefinitions: [{ ...tool, description }]
          }
        ],
        new TokenEstimator({ claudeTokenizerMode: "local" }),
        { tokenizer: "o200k_base", explain: true, staticOnly: false, configFiles: 1 }
      );
    const a = await inspect("short"),
      b = await inspect(tool.description);
    const delta = b.summary.estimatedTokens.openaiO200k! - a.summary.estimatedTokens.openaiO200k!;
    const budget = b.summary.estimatedTokens.openaiO200k!;
    const policy = {
      tokenizer: "o200k_base" as const,
      budget,
      profiles: { standard: { config: "head.json" } },
      regression: { maxTokenIncrease: delta }
    };
    const result = checkProfiles(policy, { standard: b }, { standard: a }, true);
    expect(result.passed).toBe(true);
    expect(result.profiles[0]).toMatchObject({ tokens: budget, headroom: 0, revisionDelta: delta });
    const comparison = compareProfiles(
      { standard: a, codeMode: b },
      { tokenizer: "o200k_base", budget: budget - 1 }
    );
    expect(comparison.profiles[1]).toMatchObject({ tokens: budget, delta, budgetExceeded: true });
    const diff = diffReports(a, b, diffOpts);
    expect(diff.changes?.reduce((n, c) => n + c.delta, 0)).toBe(delta);
    expect(diff.changes?.[0].path).toBe("/description");
    expect(
      evaluateDiffThresholds(diff, { tokenizer: "o200k_base", maxTokenIncrease: delta - 1 })[0]
        .exceeded
    ).toBe(true);
    expect(renderDiffMarkdown(diff)).toContain("OpenAI o200k");
    const old = TareReportSchema.parse(
      JSON.parse(
        await readFile(fixturePath("../../../scripts/compatibility/0.9.0.report.json"), "utf8")
      )
    );
    const missing = structuredClone(b);
    delete missing.provenance!.openaiO200k;
    expect(TareReportSchema.safeParse(missing).success).toBe(false);
    expect(() => diffReports(missing, b, diffOpts)).toThrow(/o200k_base/);
    expect(() => diffReports(old, b, diffOpts)).toThrow(/o200k_base/);
    expect(() => checkProfiles(policy, { standard: b }, { standard: old })).toThrow(/o200k_base/);
    expect(
      diffReports(old, b, { ...diffOpts, tokenizer: "openai" }).summary.estimatedTokens.delta
        .openaiO200k
    ).toBeUndefined();
  });
});
