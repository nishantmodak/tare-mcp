import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { compareProfiles } from "../analysis/compare.js";
import { loadProfile } from "../api/loadProfile.js";
import { measureTools } from "../api/measureTools.js";
import { renderComparison } from "../reporters/compareReporter.js";
import { baseReport } from "./fixtures/diffReportFixtures.js";
import { tempDir } from "./testUtils.js";

const read = { name: "read", inputSchema: { type: "object" } };
const write = { name: "write", description: "secret-description" };

describe("profile comparison", () => {
  it("measures all supplied catalogs independently and reports growth as well as reductions", async () => {
    const standard = await measureTools([read, write]);
    const readOnly = await measureTools([read]);
    const codeMode = await measureTools([{ name: "execute", description: "help ".repeat(500) }]);
    const codeModeReadOnly = await measureTools([{ name: "execute" }]);
    const budget = standard.summary.estimatedTokens.openaiCl100k;
    const result = compareProfiles(
      { standard, codeModeReadOnly, readOnly, codeMode },
      { tokenizer: "openai", budget }
    );
    const [base, ro, code, both] = result.profiles;
    expect(base).toMatchObject({ delta: 0, tokens: budget, budgetExceeded: false });
    const delta = readOnly.summary.estimatedTokens.openaiCl100k - budget;
    expect(ro).toMatchObject({
      profile: "readOnly",
      tools: 1,
      delta,
      deltaPercent: Math.round((delta * 1000) / budget) / 10
    });
    expect(code.delta).toBeGreaterThan(0);
    expect(code.budgetExceeded).toBe(true);
    expect(both).toMatchObject({
      profile: "codeModeReadOnly",
      tokens: codeModeReadOnly.summary.estimatedTokens.openaiCl100k
    });
    expect(result.passed).toBe(false);
    expect(renderComparison(result)).toContain("OVER BUDGET");
    expect(JSON.stringify(result)).not.toContain("secret-description");
  });

  it("requires a baseline and variant, with explicit live evidence in strict mode", async () => {
    const standard = await measureTools([read]);
    expect(() => compareProfiles({ standard })).toThrow("at least one variant");
    const inputs = { standard, codeModeReadOnly: standard };
    expect(compareProfiles(inputs).passed).toBe(true);
    expect(() =>
      compareProfiles({ ...inputs, readOnly: null as unknown as typeof standard })
    ).toThrow("needs a report");
    expect(() => compareProfiles(inputs, { strict: "false" as unknown as boolean })).toThrow(
      "Invalid strict"
    );
    const strict = compareProfiles(inputs, { strict: true });
    expect(strict.passed).toBe(false);
    expect(strict.profiles[0].reason).toContain("live reports");
  });

  it("checks the provenance of saved live measurements before accepting strict comparisons", () => {
    const standard = baseReport();
    const compare = (readOnly: typeof standard) =>
      compareProfiles(
        { standard, readOnly },
        { strict: true, budget: standard.summary.estimatedTokens.claude }
      );
    expect(compare(standard).passed).toBe(true);
    const changes: Array<(r: typeof standard) => void> = [
      (r) => (r.metadata.inspectionMode = "static-only"),
      (r) => (r.metadata.inspectionMode = "programmatic"),
      (r) => (r.metadata.strictFailures = ["failed"]),
      (r) => (r.summary.configFiles = -1),
      (r) => (r.servers[0].inspectionMode = "programmatic"),
      (r) => (r.servers[0].transport = "programmatic"),
      (r) => (r.servers[0].tools[0].hasInputSchema = false),
      (r) => (r.servers[0].tools[0].name = " "),
      (r) => (r.servers[0].warnings = ["warning"])
    ];
    for (const change of changes) {
      const readOnly = baseReport();
      change(readOnly);
      const result = compare(readOnly);
      expect(result.passed).toBe(false);
      expect(result.profiles[1]).toMatchObject({ delta: null, tokens: null, budgetExceeded: null });
    }
  });

  it("withholds deltas across the board when the baseline has warnings", async () => {
    const standard = await measureTools([read]);
    standard.warnings.push("secret warning");
    const readOnly = await measureTools([read]);
    const result = compareProfiles({ standard, readOnly });
    expect(result.passed).toBe(false);
    expect(result.profiles.every((r) => r.delta === null && r.deltaPercent === null)).toBe(true);
    expect(result.profiles[1].tokens).toBeGreaterThan(0);
    expect(JSON.stringify(result)).not.toContain("secret warning");
  });

  it("never treats an empty, partial, mismatched or inconsistent variant as savings", async () => {
    const standard = await measureTools([read]);
    const staticOnly = structuredClone(standard);
    staticOnly.metadata.staticOnly = true;
    const cached = structuredClone(standard);
    cached.metadata.inspectionMode = "live default";
    const invalid = structuredClone(standard);
    invalid.summary.estimatedTokens.claude = 0;
    const missing = structuredClone(standard);
    missing.summary.tools++;
    for (const readOnly of [
      staticOnly,
      cached,
      invalid,
      missing,
      await measureTools([]),
      await measureTools([read, read]),
      await measureTools([read], { serverName: "other" })
    ]) {
      const result = compareProfiles({ standard, readOnly });
      expect(result.passed).toBe(false);
      expect(result.profiles[1]).toMatchObject({ tokens: null, delta: null, deltaPercent: null });
      expect(renderComparison(result)).toContain("Incomplete");
    }
  });

  it("accepts 0.6 reports and normalizes tools/list metadata, rejecting malformed and paginated inputs", async () => {
    const tmp = await tempDir();
    try {
      const file = path.join(tmp.path, "profile.json");
      const load = async (value: unknown) => {
        await writeFile(file, JSON.stringify(value));
        return loadProfile(file);
      };
      const metadata = { label: "x" };
      const report = await measureTools([{ ...read, metadata }]);
      const standard = await load({ ...report, version: "0.6.0" });
      const readOnly = await load({ tools: [{ ...read, _meta: metadata }] });
      expect(compareProfiles({ standard, readOnly }).profiles[1].delta).toBe(0);
      for (const value of [
        { tools: [read], nextCursor: "more" },
        { tools: [{ name: "missing" }] },
        { tools: [{ ...read, name: " " }] },
        { tools: [{ ...read, inputSchema: { type: "object", properties: 37 } }] },
        { tools: [{ ...read, outputSchema: { type: "object", required: "oops" } }] },
        { tools: [{ ...read, annotations: { readOnlyHint: "false" } }] },
        { mcpServers: {} }
      ]) {
        await expect(load(value)).rejects.toThrow("complete tools/list");
      }
      await writeFile(file, '{"private":secret}');
      await expect(loadProfile(file)).rejects.toThrow(/^Cannot read profile JSON/);
    } finally {
      await tmp.cleanup();
    }
  });
});
