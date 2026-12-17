import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { measureTools } from "../api/measureTools.js";
import { tempDir } from "./testUtils.js";

it("keeps identifiers private by default and bounds and escapes opt-in budget advice", async () => {
  const tmp = await tempDir();
  try {
    const tools = Array.from({ length: 4 }, (_, i) => ({
      name: `tool${i}\n::warning::@someone`,
      description: "This private example contains repeated field guidance.",
      inputSchema: {
        type: "object",
        properties: {
          "bad\u0060<path>": {
            description:
              "This private example contains repeated field guidance. " + "private ".repeat(75)
          }
        }
      }
    }));
    for (const explain of [false, true]) {
      const report = await measureTools(tools, { explain });
      report.metadata.strictFailures = [];
      report.metadata.budgetExceeded = true;
      report.metadata.budgetTokens = 1;
      const input = path.join(tmp.path, "report.json");
      const summary = path.join(tmp.path, `summary-${explain}`);
      await writeFile(input, JSON.stringify(report));
      const logs = execFileSync(
        process.execPath,
        [path.join(import.meta.dirname, "../reporters/actionSummary.mjs"), input],
        {
          env: {
            ...process.env,
            TARE_INPUT_TOKENIZER: "openai",
            GITHUB_OUTPUT: path.join(tmp.path, "outputs"),
            GITHUB_STEP_SUMMARY: summary
          },
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"]
        }
      );
      expect(logs).toEqual(await readFile(summary, "utf8"));
      expect(logs).toContain("Budget exceeded");
      expect(logs).not.toMatch(/::warning::|@someone|<path>|private/);
      if (explain) {
        expect(logs).toContain("Repeated guidance");
        expect(logs.match(/agent\.tool/g)).toHaveLength(3);
        expect(logs).toContain(`~${report.optimizations![0].estimatedTokens.openaiCl100k} tokens`);
      } else {
        expect(logs).not.toContain("agent.tool");
      }
    }
  } finally {
    await tmp.cleanup();
  }
});
