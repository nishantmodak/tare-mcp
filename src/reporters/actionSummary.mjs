import { appendFileSync, readFileSync } from "node:fs";

const { summary, metadata } = JSON.parse(readFileSync(process.argv[2], "utf8"));
const { GITHUB_OUTPUT, GITHUB_STEP_SUMMARY, TOKENIZER } = process.env;

// Only report counts and fixed CLI messages. Config, tool names and server logs stay out of Markdown.
const lines = ["### tare-mcp inspection", ""];
if (metadata.strictFailures.length) {
  lines.push(
    "**Incomplete inspection**",
    "",
    ...metadata.strictFailures.map((text) => `- ${text}`)
  );
  process.exitCode = 1;
} else {
  const openai = TOKENIZER === "openai";
  const tokens = summary.estimatedTokens[openai ? "openaiCl100k" : "claude"];
  const budget = metadata.budgetTokens ? ` / ${metadata.budgetTokens.toLocaleString("en-US")}` : "";
  const estimate = `~${tokens.toLocaleString("en-US")}${budget} ${openai ? "OpenAI cl100k" : "Claude"} tokens`;
  appendFileSync(GITHUB_OUTPUT, `tokens=${tokens}\n`);
  const count = (n, name) => `${n} ${name}${n === 1 ? "" : "s"}`;
  lines.push(
    `**${estimate}** · ${count(summary.servers, "server")} · ${count(summary.tools, "tool")}`
  );
  if (metadata.budgetExceeded) {
    console.error(`::error::Token budget exceeded (${tokens} > ${metadata.budgetTokens})`);
    lines.push("", "**Budget exceeded**");
  }
}

console.log(lines.join("\n"));
appendFileSync(GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
