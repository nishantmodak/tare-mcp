import { appendFileSync, readFileSync } from "node:fs";

const { summary, metadata, optimizations, repeatedGuidance } = JSON.parse(
  readFileSync(process.argv[2], "utf8")
);
const { GITHUB_OUTPUT, GITHUB_STEP_SUMMARY, TARE_INPUT_TOKENIZER } = process.env;

// The default summary only reports counts and fixed CLI messages.
const lines = ["### tare-mcp inspection", ""];
if (metadata.strictFailures.length) {
  lines.push(
    "**Incomplete inspection**",
    "",
    ...metadata.strictFailures.map((text) => `- ${text}`)
  );
  process.exitCode = 1;
} else {
  const modern = TARE_INPUT_TOKENIZER === "o200k_base";
  const legacy = ["openai", "cl100k_base"].includes(TARE_INPUT_TOKENIZER);
  const key = modern ? "openaiO200k" : legacy ? "openaiCl100k" : "claude";
  const tokens = summary.estimatedTokens[key];
  const budget = metadata.budgetTokens ? ` / ${metadata.budgetTokens.toLocaleString("en-US")}` : "";
  const estimate = `~${tokens.toLocaleString("en-US")}${budget} ${modern ? "OpenAI o200k" : legacy ? "OpenAI cl100k" : "Claude"} tokens`;
  appendFileSync(GITHUB_OUTPUT, `tokens=${tokens}\n`);
  const count = (n, name) => `${n} ${name}${n === 1 ? "" : "s"}`;
  lines.push(
    `**${estimate}** · ${count(summary.servers, "server")} · ${count(summary.tools, "tool")}`
  );
  if (repeatedGuidance?.length) {
    const savings = repeatedGuidance.reduce((total, item) => total + item.estimatedSavings[key], 0);
    lines.push(
      "",
      `Repeated guidance · ~${savings} fewer tokens if removed (local estimate). Review the report locally before editing.`
    );
  }
  if (optimizations?.length) {
    // Only opt-in summaries include identifiers. Keep Markdown and runner commands inert.
    const safe = (s) => s.slice(0, 120).replace(/[^A-Za-z0-9_./~-]/g, "_");
    lines.push("", "**Where to trim first** (current costs, savings depend on the edit)", "");
    for (const item of optimizations.slice(0, 3)) {
      lines.push(
        `- \`${safe(item.server)}.${safe(item.tool)} ${safe(item.path)}\` (~${item.estimatedTokens[key]} tokens) — ${item.message}`
      );
    }
  }
  if (metadata.budgetExceeded) {
    console.error(`::error::Token budget exceeded (${tokens} > ${metadata.budgetTokens})`);
    lines.push("", "**Budget exceeded**");
  }
}

console.log(lines.join("\n"));
appendFileSync(GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
