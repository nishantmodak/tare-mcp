import { DiffInputError } from "./diffTypes.js";
import type { DiffThresholdOptions, TareDiffReport, ThresholdResult } from "./diffTypes.js";

export function evaluateDiffThresholds(
  report: TareDiffReport,
  options: DiffThresholdOptions
): ThresholdResult[] {
  const results = evaluateGrowthThresholds(report.summary, options);
  addThreshold(results, {
    flag: "--max-overlap-increase",
    allowed: options.maxOverlapIncrease,
    actual: report.overlapClusters.added.length
  });

  return results;
}

export function evaluateGrowthThresholds(
  summary: TareDiffReport["summary"],
  options: Omit<DiffThresholdOptions, "maxOverlapIncrease">
): ThresholdResult[] {
  const results: ThresholdResult[] = [];

  addThreshold(results, {
    flag: "--max-token-increase",
    tokenizer: options.tokenizer,
    allowed: options.maxTokenIncrease,
    actual:
      options.tokenizer === "openai"
        ? summary.estimatedTokens.delta.openaiCl100k
        : summary.estimatedTokens.delta.claude
  });

  if (options.maxTokenIncreasePercent !== undefined) {
    const key = options.tokenizer === "openai" ? "openaiCl100k" : "claude";
    const before = summary.estimatedTokens.base[key];
    const delta = summary.estimatedTokens.delta[key];
    if (before === 0 && delta > 0)
      throw new DiffInputError("Percentage growth requires a positive baseline.");
    addThreshold(results, {
      flag: "--max-token-increase-percent",
      tokenizer: options.tokenizer,
      allowed: options.maxTokenIncreasePercent,
      actual: before ? (delta * 100) / before : 0
    });
  }
  addThreshold(results, {
    flag: "--max-tool-increase",
    allowed: options.maxToolIncrease,
    actual: summary.tools.delta
  });

  addThreshold(results, {
    flag: "--max-server-increase",
    allowed: options.maxServerIncrease,
    actual: summary.servers.delta
  });

  return results;
}

export function hasThresholdFailure(report: Pick<TareDiffReport, "thresholds">): boolean {
  return report.thresholds.some((threshold) => threshold.exceeded);
}

function addThreshold(
  results: ThresholdResult[],
  input: {
    flag: string;
    tokenizer?: ThresholdResult["tokenizer"];
    allowed?: number;
    actual: number;
  }
): void {
  if (input.allowed === undefined) {
    return;
  }

  const actualIncrease = Math.max(0, input.actual);
  const result: ThresholdResult = {
    flag: input.flag,
    allowed: input.allowed,
    actual: actualIncrease,
    exceeded: actualIncrease > input.allowed
  };
  if (input.tokenizer !== undefined) {
    result.tokenizer = input.tokenizer;
  }
  results.push(result);
}
