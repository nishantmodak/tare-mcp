import { readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { measureProfile, type ProfileCache } from "../analysis/analyze.js";
import { TokenEstimator } from "../tokens/countTokens.js";
import { z } from "zod";
import { checkProfiles } from "../check.js";
import { configSchema, profileFiles } from "../config.js";
import { diffReports } from "../diff/diffReports.js";
import { evaluateDiffThresholds } from "../diff/thresholds.js";
import { renderCheck, renderDiffMarkdown, renderProfileBadge } from "../reporters/markdown.js";
import { measureTools } from "../api/measureTools.js";
import { baseReport } from "./fixtures/diffReportFixtures.js";
import { tempDir } from "./testUtils.js";
import { TareReportSchema } from "../diff/loadReport.js";

const config = {
  profiles: {
    standard: { config: "base.json", budget: 90000 },
    codeModeReadOnly: { config: "ro.json", budget: 3000 }
  }
};
function catalog(tokens: number) {
  const report = baseReport();
  report.servers[0].estimatedTokens.claude += tokens - 2000;
  report.summary.estimatedTokens.claude = tokens;
  return report;
}
it("ships the exact config schema and rejects unknown or malformed limits", async () => {
  const schema = JSON.parse(
    await readFile(new URL("../../tare.schema.json", import.meta.url), "utf8")
  );
  expect(schema).toEqual(z.toJSONSchema(configSchema));
  for (const v of [
    { foo: 1 },
    { budget: -1 },
    { budget: "500" },
    { regression: { maxTokenIncreasePct: 1 } }
  ]) {
    expect(configSchema.safeParse({ ...config, ...v }).success).toBe(false);
  }
  expect(
    configSchema.safeParse({ profiles: { standard: { config: "a", budget: 1.5 } } }).success
  ).toBe(false);
  const tmp = await tempDir();
  try {
    await writeFile(path.join(tmp.path, "base.json"), "{}");
    await symlink(import.meta.filename, path.join(tmp.path, "ro.json"));
    await expect(profileFiles(config, tmp.path)).rejects.toThrow("codeModeReadOnly");
  } finally {
    await tmp.cleanup();
  }
});
it("compares each profile to its own baseline and does not let the large cap mask growth", () => {
  const base = { standard: catalog(88898), codeModeReadOnly: catalog(2336) };
  const head = { ...base, codeModeReadOnly: catalog(8000) };
  const result = checkProfiles(
    { ...config, regression: { maxTokenIncreasePercent: 5 } },
    head,
    base
  );
  expect(result.passed).toBe(false);
  expect(result.profiles[0]).toMatchObject({ headroom: 1102, passed: true, revisionDelta: 0 });
  expect(result.profiles[1]).toMatchObject({
    budgetExceeded: true,
    headroom: -5000,
    revisionDelta: 5664,
    revisionPercent: 242.5
  });
  expect(result.profiles[1].thresholds[0].exceeded).toBe(true);
  expect(renderCheck(result)).toContain("Over budget");
  expect(renderProfileBadge(result)).toContain("#b42335");
  expect(checkProfiles(config, base, base).changed).toBe(false);
  expect(() => checkProfiles(config, base, { standard: catalog(2000) })).toThrow("Profile set");
});
it("enforces percentages without rounding and accepts equal budgets", () => {
  const head = { standard: catalog(2100), codeModeReadOnly: catalog(3000) };
  const base = { ...head, standard: catalog(2000) };
  expect(
    checkProfiles({ ...config, regression: { maxTokenIncreasePercent: 5 } }, head, base).passed
  ).toBe(true);
  const diff = diffReports(base.standard, head.standard, { basePath: "a", headPath: "b" });
  expect(
    evaluateDiffThresholds(diff, { tokenizer: "claude", maxTokenIncreasePercent: 4.9999 })[0]
      .exceeded
  ).toBe(true);
  expect(
    evaluateDiffThresholds(diff, { tokenizer: "openai", maxTokenIncreasePercent: 0 })[0].exceeded
  ).toBe(false);
});
it("rejects incomplete or incompatible comparisons before claiming savings", () => {
  const base = catalog(2400),
    head = catalog(2000);
  const one = { profiles: { standard: config.profiles.standard } };
  base.provenance = { claude: "api:model", openaiCl100k: "local" };
  head.provenance = { ...base.provenance, claude: "local" };
  const check = () => checkProfiles(one, { standard: head }, { standard: base });
  expect(check().profiles[0]).toMatchObject({ passed: false, revisionDelta: null, changes: [] });
  base.warnings.push("secret detail");
  expect(renderCheck(check())).not.toContain("secret detail");
  expect(check().profiles[0].reason).toMatch(/baseline/);
});
it("keeps small nested fields beyond the top three and reconciles changes for both counts", async () => {
  const report = async (s: string) =>
    TareReportSchema.parse(
      await measureTools(
        [
          {
            name: "query|@me",
            inputSchema: {
              type: "object",
              properties: {
                ...Object.fromEntries(
                  Array.from({ length: 5 }, (_, i) => [
                    "large" + i,
                    { description: "secret ".repeat(70) }
                  ])
                ),
                "a~/b": { type: "string", description: s }
              }
            }
          }
        ],
        { explain: true }
      )
    );
  const a = await report("old"),
    b = await report("new ".repeat(15));
  for (const tokenizer of ["claude", "openai"] as const) {
    const key = tokenizer === "claude" ? "claude" : "openaiCl100k";
    const diff = diffReports(a, b, { basePath: "a", headPath: "b", explain: true, tokenizer });
    expect(
      diff.changes!.some(
        (c) => c.path === "/inputSchema/properties/a~0~1b/description" && c.delta > 0
      )
    ).toBe(true);
    expect(diff.changes!.reduce((n, c) => n + c.delta, 0)).toBe(
      diff.summary.estimatedTokens.delta[key]
    );
    expect(renderDiffMarkdown(diff)).not.toMatch(/@me|secret/);
  }
  delete a.servers[0].tools[0].breakdown!.sections;
  const legacy = diffReports(a, b, { basePath: "a", headPath: "b", explain: true });
  expect(legacy.warnings.join(" ")).toContain("Partial attribution");
  expect(legacy.changes!.some((c) => c.path === "/inputSchema")).toBe(true);
});

it("reuses only identical measurements while still reading changed live definitions", async () => {
  const estimator = new TokenEstimator({ claudeTokenizerMode: "local" });
  const spy = vi.spyOn(estimator, "count");
  const cache: ProfileCache = new Map();
  const run = (description: string) =>
    measureProfile(
      [
        {
          name: "s",
          sourceConfigPath: "a",
          transport: "stdio",
          inspectionMode: "live",
          confidence: "high",
          warnings: [],
          toolDefinitions: [{ name: "t", inputSchema: {}, description }]
        }
      ],
      estimator,
      { configFiles: 1, staticOnly: false, explain: true },
      cache
    );
  const first = await run("same");
  const again = await run("same");
  expect(again.servers).toEqual(first.servers);
  expect(spy).toHaveBeenCalledTimes(3); // Two metadata counts and one tool.
  const changed = await run("different ".repeat(50));
  expect(spy).toHaveBeenCalledTimes(5);
  expect(changed.summary.estimatedTokens.claude).toBeGreaterThan(
    first.summary.estimatedTokens.claude
  );
});

it("does not attribute rounding changes to untouched schema fields", async () => {
  const measure = async (length: number) =>
    TareReportSchema.parse(
      await measureTools(
        [
          {
            name: "query",
            inputSchema: {
              type: "object",
              properties: Object.fromEntries(
                Array.from({ length: 30 }, (_, i) => [
                  "k" + i,
                  { description: "text ".repeat(i === 5 ? length : 50), type: "string" }
                ])
              )
            }
          }
        ],
        { explain: true }
      )
    );
  const before = await measure(50);
  for (const after of [await measure(51), await measure(75)]) {
    for (const tokenizer of ["claude", "openai"] as const) {
      const diff = diffReports(before, after, {
        basePath: "a",
        headPath: "b",
        explain: true,
        tokenizer
      });
      expect(diff.changes!.filter((c) => c.path !== "allocation").map((c) => c.path)).toEqual([
        "/inputSchema/properties/k5/description"
      ]);
      expect(diff.changes!.reduce((sum, c) => sum + c.delta, 0)).toBe(
        diff.summary.estimatedTokens.delta[tokenizer === "claude" ? "claude" : "openaiCl100k"]
      );
    }
  }
});

it("requires provenance for versioned reports without breaking unversioned baselines", () => {
  const current = catalog(2400);
  const policy = { profiles: { standard: config.profiles.standard } };
  expect(checkProfiles(policy, { standard: current }).passed).toBe(true);
  current.schemaVersion = 1;
  expect(TareReportSchema.safeParse(current).success).toBe(false);
  expect(checkProfiles(policy, { standard: current }).passed).toBe(false);
});

it("keeps fractional thresholds distinct in Markdown and respects overrides", () => {
  const base = { standard: catalog(2000), codeModeReadOnly: catalog(2000) };
  const head = { standard: catalog(2100), codeModeReadOnly: catalog(2100) };
  const policy = {
    regression: { maxTokenIncreasePercent: 4.9999, maxTokenIncrease: 100 },
    profiles: {
      ...config.profiles,
      codeModeReadOnly: {
        ...config.profiles.codeModeReadOnly,
        regression: { maxTokenIncreasePercent: 5 }
      }
    }
  };
  const result = checkProfiles(policy, head, base);
  expect(result.profiles.map((p) => p.passed)).toEqual([false, true]);
  expect(renderCheck(result)).toContain("5 exceeds 4.9999");
  const diff = diffReports(base.standard, head.standard, { basePath: "a", headPath: "b" });
  diff.thresholds = evaluateDiffThresholds(diff, { ...policy.regression, tokenizer: "claude" });
  expect(renderDiffMarkdown(diff)).toContain("5 / 4.9999");
});
