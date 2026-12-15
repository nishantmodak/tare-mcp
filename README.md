# tare-mcp

[![Build](https://github.com/nishantmodak/tare-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/nishantmodak/tare-mcp/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/tare-mcp?label=npm)](https://www.npmjs.com/package/tare-mcp)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

`tare-mcp` estimates how many tokens your MCP tools use before the first tool call. When that number goes up in a PR, Tare can [point to the field that changed](#what-changed-in-this-pr).

[Quickstart](#cli-quickstart) · [GitHub Action](#github-action) · [Profile budgets](#profile-budgets-and-pr-comments) · [Node.js](#using-tare-mcp-in-your-agent) · [Marketplace](https://github.com/marketplace/actions/tare-mcp)

## CLI quickstart

With Node.js 22.12 or later, run this from a project that has a trusted `.mcp.json`.

```bash
npx tare-mcp explain --strict
```

Tare starts the configured servers or connects over Streamable HTTP and asks for `tools/list`. It never calls the tools. `--strict` limits discovery to this project and fails if inspection is incomplete.

For an unfamiliar config, start with `npx tare-mcp --no-exec`. You can inspect the config without starting servers, but you'll need a live tool list for a reliable count.

To try the [two-tool example](https://github.com/nishantmodak/tare-mcp/tree/v0.8.0/examples/live-stdio) without credentials, start in an empty directory.

```bash
npm install --no-save --ignore-scripts tare-mcp@0.8.0
cd node_modules/tare-mcp/examples/live-stdio
node ../../dist/cli.js explain --strict tare-live-example.summarize_text
```

```text
~339 total = 296 in tool definitions + 43 in server metadata
Showing 1 of 2 tools.

tare-live-example.summarize_text  ~182 tokens
  Input schema            94   52%
  Name and wrapper        40   22%
  Description             24   13%
  Annotations             24   13%
```

Just over half the cost of `summarize_text` comes from its input schema. Here's what happens when you edit one parameter.

## What changed in this PR?

One extra sentence in the description of `maxSentences` took the example from **339 to 356 estimated Claude tokens**.

> If the input has fewer sentences than this limit, return the whole input.

| Tool | Field | Before | After | Change |
| --- | --- | ---: | ---: | ---: |
| `summarize_text` | `/inputSchema/properties/maxSentences/description` | 24 | 44 | +20 |
| `summarize_text` | `allocation` | 158 | 155 | −3 |

Why +17 when the description grew by 20? Tare counts the whole tool first, then divides the estimate among its fields. The other fields didn't change, but their combined share fell by three tokens. That's the `allocation` row.

To reproduce this, save a report in the example directory.

```bash
npx tare-mcp explain --strict --json > before.json
```

In `server.mjs`, append the sentence above to `maxSentences.description`, with a space before it. Save the file and compare.

```bash
npx tare-mcp explain --strict --json > after.json
npx tare-mcp diff --strict --explain --markdown before.json after.json
```

`diff` reads the two reports offline. Keep them private. They can contain command arguments, local paths and tool descriptions.

## GitHub Action

To fail a PR above 40,000 estimated tokens, add this step after checkout, Node setup and any build your server needs. The check needs only `contents: read`. Run live checks on trusted code.

```yaml
- uses: nishantmodak/tare-mcp@v0.8.0
  with:
    budget: 40000
    explain: "true"
```

The job summary shows the total and up to three suggestions for trimming it. Add `badge: tare-budget.svg` under `with` to generate a badge. Here's the one from the example above.

[![Two-tool example using 339 of 40,000 tokens](https://raw.githubusercontent.com/nishantmodak/tare-mcp/v0.8.0/examples/live-stdio/tare-budget.svg)](docs/github-action.md#token-budget-badge)

[Complete workflows, inputs and outputs](docs/github-action.md) · [Compare profiles in CI](docs/github-action.md#compare-profiles-in-github-actions) · [Token budget badge](docs/github-action.md#token-budget-badge)

## Profile budgets and PR comments

A 40,000-token cap won't catch a read-only Code Mode catalog growing from 2,300 to 8,000 tokens. Give that profile its own limit in `tare.config.json`.

```json
{
  "$schema": "https://raw.githubusercontent.com/nishantmodak/tare-mcp/v0.8.0/tare.schema.json",
  "profiles": {
    "standard": { "config": ".mcp.json", "budget": 40000 },
    "codeModeReadOnly": { "config": "read-only-code.json", "budget": 3000 }
  }
}
```

Configure the same server in both files. Use your server's read-only Code Mode settings in `read-only-code.json`. Tare measures the tools it sees and can't verify their permissions.

```bash
npx tare-mcp check --live
```

Use `--live` only if you trust both configs. Without it, `check` expects saved live inspection reports. For a single comparison without a policy, use [`compare`](docs/profiles.md#compare-profiles).

The [four-profile example](https://github.com/nishantmodak/tare-mcp/tree/v0.8.0/examples/profiles) generates this badge.

![Example budgets for standard, read-only and both Code Mode profiles](https://raw.githubusercontent.com/nishantmodak/tare-mcp/v0.8.0/examples/profiles/profiles.svg)

To post the diff as a PR comment, use [the two-job workflow](docs/github-action.md#publish-one-comment-per-pull-request). The read-only job measures both revisions. The second job updates a single comment without checking out the project. If the counts stay the same and all checks pass, there's no new comment. Lowering a budget below an existing count still triggers a comment.

## Using tare-mcp in your agent

If your agent already has the full `tools` array, pass it to `measureTools`. This counts locally without reconnecting to the server.

```bash
npm install tare-mcp
```

```js
import { measureTools } from "tare-mcp";

const report = await measureTools(tools, { budget: 40_000, explain: true });
console.log(report.summary.estimatedTokens);

if (report.metadata.budgetExceeded) {
  throw new Error("MCP tools exceed the context budget");
}
```

The MCP SDK returns one page at a time. Collect `page.tools` from every page before measuring. [Node.js examples](docs/node.md) cover pagination, multiple servers and comparing reports.

## What the numbers cover

The total includes tool definitions and server metadata. Tare also flags similar tools across servers. Counts are local by default. Use `--tokenizer openai` for cl100k or [opt into Claude API counting](docs/cli.md#accuracy).

Code Mode can reduce the upfront count. To compare the cost of completing a task, you'd also need to count discovery calls, generated code, results and retries.

## Documentation

- [CLI, config discovery, hosted servers and privacy](docs/cli.md)
- [Compare profiles, set growth limits and save baselines](docs/profiles.md)
- [GitHub Actions and troubleshooting](docs/github-action.md)
- [Claude Code hook and OTLP logs](docs/cli.md#claude-code-hook)
- [Changes in 0.8.0](https://github.com/nishantmodak/tare-mcp/releases/tag/v0.8.0) · [Upgrade from 0.7.1](docs/profiles.md#upgrade-from-071) · [Release checklist](docs/releasing.md)

## Roadmap

- Find instructions repeated in tool and parameter descriptions. Estimate the savings from removing a copy and test whether the shorter version still works.
- Compare tokens per successful task across profiles, including retries.

Longer-term ideas include better SSE fallback, more accurate local and API counts for Claude, HTML reports, profile generation and `tare-mcp --fix`.

## License

[MIT](https://github.com/nishantmodak/tare-mcp/blob/main/LICENSE)
