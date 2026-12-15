# Use Tare from Node.js

[README](../README.md) · [CLI](cli.md) · [Profiles and budgets](profiles.md)

Install `tare-mcp` with `npm install tare-mcp`. The package uses ES modules and requires Node.js 22.12 or later.

## Measure an existing MCP connection

The MCP TypeScript SDK returns a page with a `tools` array and an optional `nextCursor`. Pass the combined array to `measureTools`. The example assumes you already have a connected SDK client.

```js
import { measureTools } from "tare-mcp";

async function listTools(client, server) {
  const tools = [];
  const seen = new Set();
  let cursor;
  do {
    const page = await client.listTools(cursor ? { cursor } : {});
    for (const tool of page.tools) tools.push({ ...tool, server });
    cursor = page.nextCursor;
    if (cursor !== undefined && (!cursor || seen.has(cursor))) {
      throw new Error("Invalid tools/list cursor");
    }
    if (cursor) seen.add(cursor);
  } while (cursor);
  return tools;
}

const tools = await listTools(mcpClient, "notes");
const report = await measureTools(tools, { budget: 40_000, explain: true });

console.log({
  tools: report.summary.tools,
  tokens: report.summary.estimatedTokens,
  overBudget: report.metadata.budgetExceeded
});
```

The budget applies to the Claude estimate. Exceeding it sets `metadata.budgetExceeded`. Your application decides whether to log, warn or throw.

`measureTools` accepts MCP `inputSchema` and Claude `input_schema`. It counts `_meta` unless `metadata` is present. Set `serverName` in the options for tools without a `server`. The fallback is `agent`.

For multiple servers, keep the server names so Tare can report per-server totals and flag overlapping tools across servers.

```js
const [notes, issues] = await Promise.all([
  listTools(notesClient, "notes"),
  listTools(issuesClient, "issues")
]);
const combined = await measureTools([...notes, ...issues]);
console.log(combined.overlapClusters);
```

An explained report includes field costs and ranked suggestions in `optimizations`. Use `rankOptimizations(report, "openai")` to rerank the retained sections by cl100k. For logging, prefer counts over full reports, which can contain descriptions and other private data.

## Compare in-memory catalogs

```js
import { compareProfiles, measureTools } from "tare-mcp";

const standard = await measureTools(standardTools);
const readOnly = await measureTools(readOnlyTools);
const result = compareProfiles(
  { standard, readOnly },
  { budget: 40_000, budgets: { readOnly: 10_000 } }
);
console.table(result.profiles);
if (!result.passed) process.exitCode = 1;
```

Both catalogs must cover the same servers. `compareProfiles` accepts programmatic reports by default. Strict comparison and `checkProfiles` require live inspections.

## Compare saved inspections

`loadReport` validates an individual inspection report. For a single diff, pass its `report` property to `diffReports`.

```js
import { diffReports, loadReport, renderDiffMarkdown } from "tare-mcp";

const base = await loadReport("before.json");
const head = await loadReport("after.json");
const diff = diffReports(base.report, head.report, {
  basePath: base.path,
  headPath: head.path,
  explain: true
});
console.log(renderDiffMarkdown(diff));
```

For multiple profiles, pass a parsed policy and two objects keyed by profile name to `checkProfiles(policy, currentReports, baseReports, true)`. Each value is a complete live report. The final argument enables field changes. Use `renderCheck(result)` for Markdown or `renderProfileBadge(result)` for an SVG when every profile has a budget. See [profile settings](profiles.md#set-limits-in-tareconfigjson).

## Optional Claude API counting

`measureTools` counts locally by default. It doesn't discover configs or start servers. The following option sends tool definitions and server metadata to Anthropic's token counting API.

```ts
const apiReport = await measureTools(tools, {
  claudeTokenizerMode: "api",
  anthropicApiKey: process.env.ANTHROPIC_API_KEY
});
```

Check `apiReport.warnings` and `apiReport.provenance` before comparing results. See [accuracy](cli.md#accuracy) for the scope of the estimates.
