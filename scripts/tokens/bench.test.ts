import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

function run(provider?: string) {
  const fixture = `
    let calls=0;
    globalThis.fetch=async (_url, init) => {
      calls++;
      const { tools, input, messages }=JSON.parse(init.body);
      const exchange=Array.isArray(input)||messages?.length>1;
      const result=exchange?(input?.[2].output ?? messages[2].content[0].content):"";
      return Response.json({input_tokens:20+(tools?.length??0)*10+result.length});
    };
    process.argv=["node","bench.ts",...process.argv.slice(1)];
    await import("./scripts/tokens/bench.ts");
    if(calls!==${provider ? 17 : 0}) throw new Error("Unexpected request count");
  `;
  return JSON.parse(
    execFileSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        fixture,
        "--",
        ...(provider ? ["--model", provider + ":demo"] : [])
      ],
      {
        env: {
          PATH: process.env.PATH,
          OPENAI_API_KEY: "synthetic",
          ANTHROPIC_API_KEY: "synthetic"
        },
        encoding: "utf8"
      }
    )
  );
}

it("keeps reproducible catalog and result counts offline", () => {
  const report = run();
  expect(report.summary).toBeNull();
  expect(report.provider).toBeNull();
  const totals = report.rows.flatMap((row: { group: string; local: Record<string, number> }) =>
    ["catalog", "result-delta"].includes(row.group) ? [Object.values(row.local)] : []
  );
  expect(totals).toEqual([
    [357, 355, 395],
    [17017, 16917, 18819],
    [463, 463, 510],
    [2032, 2031, 2236],
    [5041, 5039, 5547],
    [1047, 1004, 1154],
    [867, 868, 953],
    [1798, 1798, 1977],
    [630, 632, 693],
    [899, 624, 989]
  ]);
});
it.each(["openai", "anthropic"])(
  "computes %s errors with simulated counting responses",
  (provider) => {
    const report = run(provider);
    expect(report.rows[0].reference).toBe(20);
    expect(report.rows[0].errors.o200k_base).toEqual({ absolute: 335, percentage: 1675 });
    expect(report.summary[provider + "-definitions"].cl100k_base.absolute.n).toBe(6);
    expect(report.summary["result-delta"].claudeHeuristic.percentage.n).toBe(4);
    expect(JSON.stringify(report)).not.toContain("synthetic");
  }
);
