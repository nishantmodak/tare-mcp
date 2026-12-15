# tare-mcp

[![Build](https://github.com/nishantmodak/tare-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/nishantmodak/tare-mcp/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/tare-mcp?label=npm)](https://www.npmjs.com/package/tare-mcp)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Measure how many tokens your MCP tool definitions consume and catch unexpected increases in pull requests.

[GitHub Action](#github-action) · [CLI quickstart](#cli-quickstart) · [Node.js API](#using-tare-mcp-in-your-agent) · [Budget badge](#token-budget-badge)

**For GitHub Actions**, add this step after checking out a trusted project, setting up Node.js 24, and installing your MCP servers. The [complete workflow](#github-action) uses read-only repository permissions.

```yaml
- uses: nishantmodak/tare-mcp@v0.8.0
  with:
    budget: 40000
```

To see which schema field grew in a PR, [set profile budgets and publish one updating comment](#profile-budgets-and-pr-comments). For a quick comparison across modes, [compare profiles in GitHub Actions](#compare-profiles-in-github-actions).

**For Node.js**, install the library and pass it the tools your client already loaded.

```bash
npm install tare-mcp
```

```ts
import { measureTools } from "tare-mcp";

const tools = await mcpClient.listTools();
const report = await measureTools(tools, { budget: 40_000 });

console.log(
  `MCP tool surface: ${report.summary.tools} tools, ~${report.summary.estimatedTokens.claude} Claude tokens`
);

if (report.metadata.budgetExceeded) {
  throw new Error("MCP tool surface exceeds budget");
}
```

MCP made tools easy to connect. It did not make them cheap to carry.

`tare-mcp` shows, from inside your agent or from the CLI:

- how many tools your agent sees
- how much context those tools consume, estimated for Claude and OpenAI cl100k
- which servers dominate the budget
- which tools overlap and compete for model attention
- whether your setup exceeds a context budget

Use the CLI when you want to inspect config-discovered MCP servers locally:

```bash
npx tare-mcp
```

Choose the mode that matches where your MCP tools exist:

| Use case                                  | Use                                    |
| ----------------------------------------- | -------------------------------------- |
| Running agent already has tools in memory | `measureTools()`                       |
| Local MCP config audit                    | `npx tare-mcp`                         |
| PR regression checks                      | `tare-mcp --json` plus `tare-mcp diff` |
| Hosted MCP endpoint smoke test            | `npx tare-mcp --timeout 10000`         |
| Claude Code session telemetry             | `tare-mcp hook` (Claude Code hook)     |

Think of it as `du -sh node_modules`, but for agent tool context.

## Table of Contents

- [Why This Matters](#why-this-matters)
- [Why Token Count Is Not the Whole Problem](#why-token-count-is-not-the-whole-problem)
- [Using tare-mcp in your agent](#using-tare-mcp-in-your-agent)
- [CLI Quickstart](#cli-quickstart)
- [Explain tool costs](#explain-tool-costs)
- [Compare profiles](#compare-profiles)
- [Profile budgets and PR comments](#profile-budgets-and-pr-comments)
- [Hosted MCP Quickstart](#hosted-mcp-quickstart)
- [Scenario Examples](#scenario-examples)
- [Example Output](#example-output)
- [Supported Transports](#supported-transports)
- [Static vs Live Inspection](#static-vs-live-inspection)
- [Accuracy](#accuracy)
- [Security Model](#security-model)
- [Config Discovery](#config-discovery)
- [JSON Usage](#json-usage)
- [PR Regression Checks](#pr-regression-checks)
- [CI Usage](#ci-usage)
  - [GitHub Action](#github-action)
  - [Token budget badge](#token-budget-badge)
- [Claude Code Hook](#claude-code-hook)
- [Publishing to npm](#publishing-to-npm)
- [CLI](#cli)
- [Roadmap](#roadmap)
- [License](#license)

## Why this matters

Every MCP tool is context the model has to carry before it can act. Large tool lists and verbose schemas reduce the room left for the actual task, and they can make routing decisions noisier.

`tare-mcp` makes that weight visible locally, before a coding agent or assistant spends any of its working context on it.

## Why token count is not the whole problem

A bloated MCP setup hurts in two ways.

First, it consumes context.

Second, it creates ambiguity.

If three servers all expose tools that look like "search", the model has to choose between them before it can do useful work.

`tare-mcp` shows both:

- what your tools weigh
- where your tools overlap

## Using tare-mcp in your agent

Production agents often do not have a stable `.mcp.json` file to inspect. They connect to MCP servers, call `tools/list`, and pass those tool definitions to the model on each request.

Use `measureTools()` when you already have the tool definitions in memory:

```ts
import { measureTools } from "tare-mcp";

const tools = await mcpClient.listTools();
const report = await measureTools(tools);

console.log(
  `MCP tool surface: ${report.summary.tools} tools, ~${report.summary.estimatedTokens.claude} Claude tokens`
);
```

`measureTools()` returns the same `TareReport` shape as CLI JSON output, so reports can be logged, stored, or compared later with `tare-mcp diff`.

`measureTools()` accepts both MCP-style `inputSchema` and Claude-style `input_schema` fields. It counts MCP `_meta` in the metadata estimate. If both `metadata` and `_meta` are present, `metadata` takes precedence.

```ts
const claudeTools = mcpClient.getClaudeTools();

const report = await measureTools(
  claudeTools.map((tool) => ({
    server: tool.server ?? "agent",
    name: tool.name,
    description: tool.description,
    input_schema: tool.input_schema
  }))
);
```

For multiple MCP servers, add `server` per tool so overlap warnings and per-server totals remain useful:

```ts
import { measureTools } from "tare-mcp";

const last9Tools = await last9Client.listTools();
const githubTools = await githubClient.listTools();

const report = await measureTools([
  ...last9Tools.map((tool) => ({ ...tool, server: "last9" })),
  ...githubTools.map((tool) => ({ ...tool, server: "github" }))
]);
```

For unattributed tools, pass a fallback server name:

```ts
const report = await measureTools(tools, {
  serverName: "agent"
});
```

Budget checks are metadata, not exceptions. That keeps the library easy to use in request paths, logs, and CI:

```ts
const report = await measureTools(tools, { budget: 40_000 });

if (report.metadata.budgetExceeded) {
  throw new Error(
    `MCP tool surface exceeds budget: ~${report.summary.estimatedTokens.claude} Claude tokens`
  );
}
```

Structured logging example:

```ts
logger.info("mcp.tool_surface", {
  tools: report.summary.tools,
  servers: report.summary.servers,
  tokens_claude: report.summary.estimatedTokens.claude,
  tokens_openai_cl100k: report.summary.estimatedTokens.openaiCl100k,
  overlap_clusters: report.overlapClusters.length,
  budget_exceeded: report.metadata.budgetExceeded ?? false
});
```

Integration reference: [Last9](https://last9.io/) uses `tare-mcp` under its MCP client to log `mcp.tool_surface` at agent startup.

The programmatic API is local-first. It does not read config files, spawn MCP servers, or call cloud tokenization APIs by default. API-backed Claude token counting is opt-in:

```ts
const report = await measureTools(tools, {
  claudeTokenizerMode: "api",
  anthropicApiKey: process.env.ANTHROPIC_API_KEY
});
```

## CLI Quickstart

Run it without installing:

```bash
npx tare-mcp
```

On the first run you should see something like:

```txt
tare-mcp — MCP context weight

Config files found: 1
Servers analyzed: 2
Inspection mode: live default
Tools exposed: 47

Estimated context weight:
- Claude estimate:        ~18,400 tokens
- OpenAI cl100k estimate: ~17,800 tokens

Context window usage:
- 200k window:  9%
- 128k window: 14%
- 64k window:  29%
```

If the output is empty or shows "Config files found: 0", see [Config discovery](#config-discovery).

Install it in a project:

```bash
npm install --save-dev tare-mcp
npx tare-mcp
```

Install it globally:

```bash
npm install --global tare-mcp
tare-mcp
```

Static-only mode parses config without starting servers or calling hosted endpoints:

```bash
npx tare-mcp --no-exec
```

Set a budget:

```bash
npx tare-mcp --budget 40000
npx tare-mcp --budget 40000 --tokenizer openai
```

Emit JSON for CI or other tools:

```bash
npx tare-mcp --json
```

For local development from this repository:

```bash
pnpm install
pnpm build
pnpm dev
```

## Explain tool costs

When a tool pushes a project over budget, `tare-mcp explain` shows which parts of the definition take up space. It inspects the same servers as the normal command and ranks the five largest tools by estimated Claude tokens.

```bash
tare-mcp explain
tare-mcp explain --top 10 --tokenizer openai
tare-mcp explain --strict --json > report.json
```

To try the bundled example, run these commands from the repository root.

```bash
pnpm install --frozen-lockfile
pnpm build
cd examples/live-stdio
node ../../dist/cli.js explain --strict tare-live-example.summarize_text
```

```text
tare-mcp explain — Claude token estimates

~339 total = 296 in tool definitions + 43 in server metadata
Showing 1 of 2 tools.

tare-live-example.summarize_text  ~182 tokens
  Input schema            94   52%
  Name and wrapper        40   22%
  Description             24   13%
  Annotations             24   13%
  Largest schema sections (included above)
        38  /inputSchema/properties/maxSentences
        32  /inputSchema/properties/text
        15  /inputSchema/required

Where to trim first (current costs, savings depend on the edit)
  tare-live-example.summarize_text /inputSchema/properties/maxSentences  ~38 tokens
    Check this field for repeated constraints or verbose descriptions.

Field estimates use local token weights scaled to each tool total.
```

The input schema accounts for 94 of this tool's 182 tokens. The 38 tokens attributed to `maxSentences` are part of those 94. Inspect that property first, then measure again after editing. Removing a field can change how adjacent text tokenizes, so its estimate is only a guide to potential savings.

- Use a fully qualified `server.tool` name or `--top N` to narrow the display. If dots in the names make a selector ambiguous, use `explain --json` to see the server and tool names separately. Inspection, budgets and badges still cover the entire project with `--strict`.
- Use `--json` without display filters to get all tools in the usual [diff-compatible report](#pr-regression-checks). Each tool gains `breakdown.fields` and up to three `breakdown.schemaContributors` with JSON Pointer paths. Paths can reveal property names. The breakdown omits raw schema values.
- Use `await measureTools(tools, { explain: true })` for the same breakdown in an agent. Normal reports omit it.

**Where to trim first** ranks up to one suggestion per displayed tool by the current cost of its largest actionable section. It checks the description, metadata and top three schema sections, skipping sections below 32 estimated tokens. Look for long examples, repeated constraints and large enums. Keep validation and access controls intact, then rerun your tests and compare the reports.

JSON includes the complete ranked list in `optimizations` with server, tool, path, both estimates and a suggested edit. The CLI records the ranking tokenizer in `metadata.optimizationTokenizer`. The Node API defaults to Claude. Use `rankOptimizations(report, "openai")` to rerank the sections retained in an explained report by cl100k. The CLI selects the top three sections using the requested tokenizer.

**How estimates work.** Local cl100k counts weight the description, input and output schemas, annotations, metadata, and the tool name and wrapper. Tare scales those shares to each tool's existing Claude and cl100k estimates. The fields sum to the original totals, and percentages round independently. Even with API-backed Claude counting, field attribution stays local and adds no API requests. Static inspection cannot explain missing definitions.

## Compare profiles

A server can expose each tool directly (standard) or offer discovery and execution wrappers (code mode). Either can have full or read-only access. Measure the catalogs your server actually offers. Tare never derives permissions from tool names, adds flags to your server, or executes a tool to test access.

Supply `--standard` and at least one variant. Give each flag exactly one nonempty file path. Keep server names and transports identical across profiles so the comparison measures the same set of servers.

| Exposure | Full access | Read-only access |
| --- | --- | --- |
| Standard | `--standard` | `--read-only` |
| Code mode | `--code-mode` | `--code-mode-read-only` |

### Compare saved catalogs offline

Use one JSON file per profile. Supply complete `tools/list` results such as `{"tools":[{"name":"search","inputSchema":{"type":"object"}}]}` or saved `tare-mcp --json` reports. Combine all pages into one tools array and omit the final cursor. Raw catalogs use local counting and a single synthetic server named `agent`. Reports retain their original estimates. Use the same input format and counting settings throughout.

```bash
npx tare-mcp compare --standard standard.json --read-only read-only.json
npx tare-mcp compare --standard standard.json --code-mode code.json --tokenizer openai --json
```

By default, comparison reads only the specified files. It never starts a server or sends snapshots to a token API.

### Try all four profiles live

From a built checkout, run this example without credentials. The [sample server](examples/profiles/server.mjs) implements catalog listing only. Its flags are specific to this example.

```bash
cd examples/profiles
node ../../dist/cli.js compare --live --strict \
  --standard standard.json --read-only read-only.json \
  --code-mode code-mode.json --code-mode-read-only code-mode-read-only.json
```

```text
Profile                  Tools     Tokens   Change from standard
Standard                     5        535   baseline
Standard + read-only         3        346   -189 (-35.3%)
Code mode                    2        240   -295 (-55.1%)
Code mode + read-only        2        247   -288 (-53.8%)
```

Both code modes list two tools. The read-only version costs seven more tokens here because its description and launch arguments differ. The totals include upfront tool definitions and server metadata. Runtime discovery, execution, results and server instructions are outside this estimate. A smaller catalog alone cannot establish lower end-to-end cost or enforce read-only behavior.

**Use `--live` only with trusted MCP configs.** It runs commands or contacts endpoints in the files you name, skipping ambient configs and cached sessions. Use your server's own arguments, environment or endpoints to select each profile. Run from the directory where relative commands resolve. Set `--timeout <ms>` per server if needed.

### Use comparison in CI or Node.js

- The [GitHub Action](#compare-profiles-in-github-actions) supports profile comparison from v0.7.1. It applies strict checks to every profile.
- Use `--strict` for live configs or saved live reports. Raw snapshots and programmatic reports cannot pass this check.
- Use `--budget 40000` to check every supplied profile, including standard. Equality passes. Select `--tokenizer openai` for cl100k or omit it for Claude.
- Use `--json` for a comparison with `passed` and `profiles[]`. Each row includes the profile, tool count, tokens, signed delta and percentage relative to standard, budget result and any failure reason. Negative values mean a reduction. Keep the original reports for `tare-mcp diff`.
- Warnings, empty catalogs, partial inspections and inconsistent reports fail comparison. Every server must return at least one tool. A config with parsing warnings is skipped in live comparison to avoid launching a different profile. An incomplete row has null tokens and deltas. An incomplete baseline suppresses every delta. Failed comparisons and invalid inputs exit nonzero.

```js
import { compareProfiles, measureTools } from "tare-mcp";

const standard = await measureTools(standardTools);
const readOnly = await measureTools(readOnlyTools);
const result = compareProfiles({ standard, readOnly }, { budget: 40_000 });
console.table(result.profiles);
if (!result.passed) process.exitCode = 1;
```

### Upgrading from 0.6.0

Existing CLI commands, budgets and Action outputs still work. Upgrade the npm package and pin the Action to the new revision to use the new features.

- **Check existing baselines.** Complete 0.6.0 reports work with `diff`. Recompute your baseline if tools contain literal tokenizer markers such as `<|endoftext|>` or your Node integration passes `_meta` without `metadata`. Both can change the count.
- **Review configs.** Tare skips malformed definitions instead of dropping arguments, environment values or headers. Strict checks also reject duplicate server names, duplicate tools within a server and inconsistent totals.
- **Opt in to explanations.** Run a fresh inspection with `explain` to generate field breakdowns and ranked suggestions. Older reports omit the underlying schemas.

## Profile budgets and PR comments

Use `tare-mcp check` when a PR should answer two questions. How much room does each profile have left? Which tool or schema field accounts for the change?

![Four profile budgets for the bundled example](https://raw.githubusercontent.com/nishantmodak/tare-mcp/v0.8.0/examples/profiles/profiles.svg)

### Try the four-profile example

From the repository root after `pnpm install --frozen-lockfile` and `pnpm build`, run the bundled stdio servers. No credentials are needed.

```bash
cd examples/profiles
node ../../dist/cli.js check --live --explain --snapshot before.json
# Edit a tool description in server.mjs, then compare.
node ../../dist/cli.js check --live --explain --baseline before.json --badge profiles.svg
```

The first command records a baseline. The second highlights up to five changes per profile, with field changes ahead of allocation adjustments. Use `--json` for all changes. A snapshot contains full reports, which can include descriptions, command arguments and local paths. Use a new private `.json` file each time and keep it out of source control.

### Set limits in tare.config.json

Start with the [example policy](https://github.com/nishantmodak/tare-mcp/blob/v0.8.0/examples/profiles/tare.config.json). To limit growth too, add `regression` as shown here. Replace these sample budgets with your measured limits.

```json
{
  "$schema": "https://raw.githubusercontent.com/nishantmodak/tare-mcp/v0.8.0/tare.schema.json",
  "tokenizer": "claude",
  "budget": 600,
  "regression": { "maxTokenIncrease": 50, "maxTokenIncreasePercent": 5 },
  "profiles": {
    "standard": { "config": "standard.json" },
    "readOnly": { "config": "read-only.json", "budget": 400 },
    "codeMode": { "config": "code-mode.json", "budget": 300 },
    "codeModeReadOnly": {
      "config": "code-mode-read-only.json",
      "budget": 300,
      "regression": { "maxTokenIncrease": 10 }
    }
  }
}
```

- `standard` is required. Other profiles are optional. A profile inherits the shared budget and overrides individual regression limits. In the example, read-only Code Mode must stay within 300 tokens, 10 added tokens and 5% growth. Equality passes. Tare checks the unrounded percentage.
- `maxToolIncrease` and `maxServerIncrease` also work in `regression`. Limits must be nonnegative. Only the percentage accepts decimals. Unknown keys fail validation. `--tokenizer openai` overrides the policy to use cl100k.
- Paths resolve from the working directory, including when you pass `--config path/to/policy.json`. Profile files and baseline snapshots must resolve inside that directory. By default each profile file is a complete saved live inspection report. Add `--live` only for trusted MCP configs. Each profile must cover the same server names and transports, and every server must return tools without warnings.
- A budget applies to the current total. A growth limit needs `--baseline before.json` or `--base-directory ../base-checkout`. For initial capture, `--snapshot` alone checks absolute budgets and warns that it skipped growth limits. Snapshots must have the same profile set. Use a separate directory for the base checkout. Tare applies the current policy to both checkouts and parses all profile files before running any server. Each stdio command runs from its own checkout. An absolute executable path or a shared hosted endpoint may still point both revisions at the same server.
- `revisionDelta` compares a profile to its own baseline. `delta` compares it to standard on the current revision. `headroom` is the budget minus the current total. Incomplete measurements and known counting-method mismatches fail the check. Negative headroom means over budget. The SVG shows absolute budgets and requires one for each profile.

### Publish one comment per pull request

This example assumes the repository already contains `tare.config.json` and the profile files above, with self-contained MCP commands on both revisions. Run live checks only on trusted code. For repositories accepting untrusted changes, keep live jobs isolated from secrets and credentials. To check saved live reports instead, omit `live` and generate trustworthy reports for each revision.

```yaml
name: MCP profile budgets
on: pull_request
permissions:
  contents: read

jobs:
  tare:
    runs-on: ubuntu-latest
    outputs:
      data: ${{ steps.measure.outputs.comment-data }}
    steps:
      - uses: actions/checkout@v7
        with:
          ref: ${{ github.event.pull_request.head.sha }}
          fetch-depth: 0
          persist-credentials: false
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - uses: nishantmodak/tare-mcp@v0.8.0
        id: measure
        with:
          config: tare.config.json
          live: "true"
          baseline: auto
          explain: "true"
          comment: "true"

  publish:
    needs: tare
    if: >-
      ${{ !cancelled() && github.event_name == 'pull_request' &&
          github.event.pull_request.head.repo.full_name == github.repository &&
          github.event.pull_request.user.login != 'dependabot[bot]' &&
          github.actor != 'dependabot[bot]' && needs.tare.outputs.data != '' }}
    runs-on: ubuntu-latest
    permissions:
      pull-requests: write
    concurrency: tare-comment-${{ github.event.pull_request.number }}
    steps:
      - uses: nishantmodak/tare-mcp/comment@v0.8.0
        with:
          data: ${{ needs.tare.outputs.data }}
```

Pin both Actions to the same reviewed commit for production. The measurement job compares the checked-out code with the PR base SHA in a temporary Git worktree. Fetch full history so the base is available. Install or build the current server before the check. To prepare the base, set `base-setup: prepare-base.sh`. Tare reads that trusted Bash file from the current revision and runs it in the corresponding base directory. For separately built checkouts, replace `baseline: auto` with `base-directory: path/to/prepared/base` relative to the workspace. A private snapshot path also works as `baseline`.

Protect the policy and workflow files with code review so a PR cannot silently raise its own limits. The second job needs no checkout. It uses only bounded counts, sanitized identifiers and paths from the first job. These names can still be sensitive. Omit `comment` and the entire `publish` job to keep results in the job summary. Never execute pull request code with a write token or use `pull_request_target` to run live checks.

The publisher updates its existing bot comment, including on budget failures. It skips identical updates and stays quiet when token costs are unchanged and all checks pass. A lower budget can fail even with zero token growth. The comment shows the failure and any exceeded growth limits. A passing revert clears the old result. Forks, Dependabot, closed PRs, outdated revisions and incomplete checks skip publishing. A permission failure leaves the measurement in the job summary. The check remains the source of truth if an earlier comment is still visible.

### Measure the review workflow

Saved-report diffs skip loading the live MCP SDK, discovery library and tokenizer. A live check still lists tools on each revision. Within one invocation, Tare reuses up to 4,096 identical local tool measurements and their field breakdowns. API counts and live catalogs are excluded from that cache.

To compare CLI latency from a source checkout, point the benchmark at two installed CLI entry points and the same pair of complete live reports.

```bash
node scripts/bench-diff.mjs old/node_modules/tare-mcp/dist/cli.js new/node_modules/tare-mcp/dist/cli.js base.json head.json
```

It warms up once, alternates execution order across nine pairs, verifies matching summaries and reports median wall time including Node startup and JSON output. Measure server startup and CI setup separately. Smaller definitions alone cannot predict total task cost. Include discovery, tool calls, results, retries and answer quality in an agent evaluation.

### Upgrade from 0.7.1

Existing `compare: "true"` workflows and single-report baselines keep their behavior. For independent budgets and PR history, replace `compare` and its profile and limit inputs with `config`. Move those settings into the policy. Keep `live: "true"` for trusted configs. Use `check --snapshot` for a multi-profile baseline. Individual `--json` reports remain valid for `diff`.

In Node.js, `compareProfiles(reports, { budgets: { readOnly: 400 } })` applies per-profile caps. For a policy check, use `checkProfiles(policy, currentReports, baseReports, true)` with report objects keyed by profile. The final argument enables field changes. `renderCheck(result)` returns Markdown. The package also exports `configSchema`, `renderProfileBadge` and `renderDiffMarkdown`.

## Hosted MCP Quickstart

Use this when you want to inspect a real hosted MCP endpoint.

```bash
mkdir -p /tmp/tare-mcp-hosted
cd /tmp/tare-mcp-hosted
cat > .mcp.json <<'JSON'
{
  "mcpServers": {
    "last9": {
      "type": "http",
      "url": "https://mcp.last9.io/mcp",
      "headers": {
        "Authorization": "Bearer ${LAST9_MCP_TOKEN}"
      }
    }
  }
}
JSON
export LAST9_MCP_TOKEN="..."
npx tare-mcp --timeout 10000
```

The hosted example config points at Last9's observability MCP endpoint:

```txt
https://mcp.last9.io/mcp
```

To use a different hosted MCP server, edit the `url` and `headers` in `.mcp.json`. Any Streamable HTTP MCP server works here.

If the token is missing or invalid, `tare-mcp` reports a `401 Unauthorized` fallback instead of crashing.

Expected shape with valid credentials:

```txt
Inspecting last9 via streamable-http...

tare-mcp — MCP context weight

Config files found: 1
Servers analyzed: 1
Inspection mode: live default
Tools exposed: ...
```

## Scenario Examples

Scenario files live in [`examples/scenarios`](examples/scenarios):

- [`hosted-streamable-http.mcp.json`](examples/scenarios/hosted-streamable-http.mcp.json): hosted Streamable HTTP MCP with bearer-token auth.
- [`local-stdio.mcp.json`](examples/scenarios/local-stdio.mcp.json): packaged stdio MCP server.
- [`examples/scenarios/README.md`](examples/scenarios/README.md): copy-paste commands for each scenario.

For a no-credentials local Streamable HTTP smoke test, use [`examples/live-streamable-http`](examples/live-streamable-http):

```bash
pnpm install
pnpm build
cd examples/live-streamable-http
node server.mjs
```

Then in another terminal:

```bash
cd examples/live-streamable-http
mkdir -p .home
HOME="$PWD/.home" node ../../dist/cli.js
```

The temporary `HOME` keeps local smoke tests focused on the example `.mcp.json` instead of mixing in your real Claude or editor MCP configs.

Expected local smoke-test shape:

```txt
Inspecting tare-live-http-example via streamable-http...

tare-mcp — MCP context weight

Config files found: 1
Servers analyzed: 1
Inspection mode: live default
Tools exposed: 2

Worst servers:
1. tare-live-http-example ...

Worst tools:
1. tare-live-http-example.search_docs ...
2. tare-live-http-example.read_doc ...
```

## Example output

```txt
tare-mcp — MCP context weight

MCP made tools easy to connect. It did not make them cheap to carry.

Config files found: 2
Servers analyzed: 3
Inspection mode: live default
Tools exposed: 418

Estimated context weight:
- Claude estimate:        ~143,200 tokens
- OpenAI cl100k estimate: ~138,400 tokens

Context window usage:
- 200k window: 72%
- 128k window: 112%
- 64k window: 224%

Worst servers:
1. github       ~67,410 Claude tokens   188 tools
2. notion       ~41,800 Claude tokens    96 tools
3. linear       ~34,010 Claude tokens   134 tools

Worst tools:
1. github.create_pull_request      ~3,912 Claude tokens
2. notion.query_database           ~3,110 Claude tokens
3. linear.create_issue             ~2,440 Claude tokens

Overlap warnings: 3 clusters

1. search intent
   github.search_code
   filesystem.grep
   linear.search_issues
   → Prefer one search surface per workflow.

2. file write
   filesystem.write_file
   github.create_or_update_file
   → Disable duplicate write paths unless explicitly needed.

3. issue creation
   github.create_issue
   linear.create_issue
   jira.create_issue
   → Disable duplicate write paths unless explicitly needed.

Recommendations:
- Split large MCP servers into task-specific profiles.
- Prefer read-only profiles for common workflows.
- Avoid exposing multiple tools for the same intent unless needed.
- Disable rarely used write/admin tools.
- Use `tare-mcp --budget 40000` to enforce a context budget.
- Use `tare-mcp --json` to track this in CI.
```

## Supported transports

`tare-mcp` supports:

- stdio MCP servers
- Streamable HTTP MCP servers
- programmatic tool definitions through `measureTools()`

SSE may be supported best-effort later.

If a server cannot be inspected because credentials are missing, the endpoint is wrong, or the transport is unsupported, `tare-mcp` falls back to static-insufficient mode and says so clearly.

## Static vs live inspection

Live inspection is the default because it asks MCP servers for the tool definitions they actually expose through `tools/list`.

```bash
npx tare-mcp
```

Static-only mode does not spawn stdio MCP servers and does not call hosted MCP URLs:

```bash
npx tare-mcp --no-exec
```

Static-only mode is insufficient for packaged or hosted MCP servers because config files usually contain only commands, args, URLs, and headers. They do not contain the tool schemas the model receives.

## Accuracy

`tare-mcp` reports estimates, not exact truth.

Live inspection shows the actual tool definitions exposed by your MCP servers at inspection time.

Token counts are still model-dependent. `tare-mcp` shows both Claude and OpenAI cl100k estimates where possible.

By default, Claude token counts are local approximations. API-backed Claude token counting is optional and must be explicitly enabled:

```bash
npx tare-mcp --claude-tokenizer api
```

That mode requires `ANTHROPIC_API_KEY`. It sends tool definitions and server metadata, including command arguments, to Anthropic's `POST /v1/messages/count_tokens` endpoint. Offline profile comparison always stays local.

Environment variables that control tokenization:

| Variable                           | Values         | Default             | Description                                     |
| ---------------------------------- | -------------- | ------------------- | ----------------------------------------------- |
| `ANTHROPIC_API_KEY`                | string         | —                   | Required for `--claude-tokenizer api`           |
| `TARE_CLAUDE_TOKENIZER`            | `local`, `api` | `local`             | Override `--claude-tokenizer` via env           |
| `TARE_ANTHROPIC_MODEL`             | model ID       | `claude-sonnet-4-6` | Model used for API-backed token counting        |
| `TARE_DISABLE_ANTHROPIC_TOKEN_API` | `1`            | unset               | Disable API-backed counting even when requested |

## Security model

`tare-mcp` is local-first.

By default, it does not call cloud tokenization APIs.

Live inspection does execute configured stdio MCP server commands and calls configured hosted MCP URLs so it can ask them for their actual tool definitions.

Use `--no-exec` for static-only mode, but note that static-only mode is insufficient for packaged or hosted MCP servers because it cannot see exposed tool schemas.

Use an HTTP or HTTPS URL without embedded credentials for hosted MCP. Supply credentials in headers and use HTTPS for remote endpoints. Tare omits HTTP error bodies from diagnostics. For the optional token API and OTLP exporter, configure the final endpoint directly. Neither follows redirects.

Reports omit the configured environment and headers. Tare attempts to redact known credentials from inspection errors. Server-provided descriptions, names, command arguments and schema paths can still contain sensitive data. Review logs and reports before sharing them.

## Config discovery

`tare-mcp` discovers MCP configs from common locations:

```txt
./.mcp.json
./mcp.json
./.cursor/mcp.json
./.vscode/mcp.json
~/.claude.json
~/.claude/mcp.json
~/.claude/settings.json
~/.claude/settings.local.json
~/Library/Application Support/Claude/claude_desktop_config.json
~/.config/Claude/claude_desktop_config.json
~/.config/claude/claude_desktop_config.json
~/.config/tare/mcp.json
```

Supported server maps:

```json
{
  "mcpServers": {}
}
```

```json
{
  "servers": {}
}
```

```json
{
  "mcp": {
    "servers": {}
  }
}
```

See [`examples/stdio.mcp.json`](examples/stdio.mcp.json) and [`examples/streamable-http.mcp.json`](examples/streamable-http.mcp.json).

## JSON usage

```bash
npx tare-mcp --json > tare-report.json
```

The JSON report includes:

- version and generation time
- summary counts
- per-server inspection mode and confidence
- both Claude and OpenAI cl100k estimates
- per-tool estimates
- overlap clusters
- recommendations
- warnings

See the [security model](#security-model) before publishing a report.

## PR regression checks

`tare-mcp diff` compares two `tare-mcp --json` reports. It is built for pull requests: generate a fresh report in CI, compare it to a committed baseline, and fail when the MCP surface grows beyond a threshold.

Use `diff --strict` to reject incomplete inputs before comparing them. Both reports must describe live servers with at least one tool in total and no warnings. Invalid inputs exit with code 2. For programmatic reports from `measureTools()`, omit `--strict` on the diff command.

Diff mode only reads JSON files. It does not spawn stdio servers, call hosted MCP URLs, or re-run live inspection.

### Find the field that changed

Run `npx tare-mcp explain --strict --json` at each revision and save the outputs as `base.json` and `head.json`. Then run the comparison offline.

```bash
npx tare-mcp diff --strict --explain --markdown base.json head.json --max-token-increase-percent 5
```

For example, a longer parameter description could produce this row.

| Tool | Field | Before | After | Change |
| --- | --- | ---: | ---: | ---: |
| `notes.search_notes` | `/inputSchema/properties/query/description` | 12 | 44 | +32 |

The field is a JSON Pointer in the tool definition. It does not identify a source file or line number. Tare uses local token weights to allocate each whole-tool estimate across fields. If a field’s weight stays the same but its allocated share moves, Tare groups that movement into an `allocation` row after the changed fields. This keeps the totals consistent without pointing at untouched fields. Equal-weight text edits can be invisible to a token diff. Deep schemas stop splitting at depth 32. Enum values, defaults and examples stay grouped. New and removed tools appear as whole tools. Server overhead has its own `/serverMetadata` row. Use `--json` to preserve full paths and unsanitized identifiers in `changes[]`.

Version 0.8 adds `schemaVersion: 1` and requires counting provenance on versioned inspection reports. The reported method reflects the counter used. A disabled or unavailable Claude API produces a local estimate. A run that combines API counts with local estimates is marked `mixed`. Strict checks reject fallback warnings. Live configured checks also record the Git revision when available. Strict diffs reject known incompatible counting methods. Older reports remain readable. Without detailed `breakdown.sections` on both sides, Tare falls back to common top-level fields or whole tools and warns about partial attribution.

### Compare whole reports

Generate a baseline from a trusted revision. Before committing it, review the JSON for local paths, command arguments, tool descriptions, and other private details. Keep secrets out of command arguments.

```bash
mkdir -p .tare
npx tare-mcp --strict --json > .tare/baseline.json
git add .tare/baseline.json
```

Compare the current branch against that baseline:

```bash
npx tare-mcp --strict --json > tare-report.json
npx tare-mcp diff --strict --base .tare/baseline.json --head tare-report.json
```

Example output:

```txt
tare-mcp diff - MCP context regression

Base: .tare/baseline.json (0.2.0)
Head: tare-report.json (0.2.0)

Summary:
- Servers: 3 -> 4 (+1)
- Tools: 418 -> 443 (+25)
- Claude tokens: ~143,200 -> ~151,620 (~+8,420)
- OpenAI cl100k tokens: ~138,400 -> ~146,310 (~+7,910)
- Overlap clusters: 2 -> 3 (+1)

New servers:
- notion: 96 tools, ~41,800 Claude tokens

Largest changes to existing servers:
- github: 188 -> 200 (+12) tools, ~+8,420 Claude tokens
```

Fail a PR when context weight or tool surface grows too much:

```bash
npx tare-mcp diff \
  --base .tare/baseline.json \
  --head tare-report.json \
  --max-token-increase 5000 \
  --max-tool-increase 20 \
  --max-server-increase 1 \
  --max-overlap-increase 0
```

Token thresholds use the Claude estimate by default. Use OpenAI cl100k estimates when that is the budget you care about:

```bash
npx tare-mcp diff \
  --base .tare/baseline.json \
  --head tare-report.json \
  --max-token-increase 5000 \
  --tokenizer openai
```

The selected tokenizer applies to threshold math and to the server/tool detail sections in human output. Token values are always rendered as estimates with `~`.

Human output shows new servers, removed servers, largest changes to existing servers, new tools, removed tools, changed tools, and overlap-cluster changes. JSON output is available for automation:

```bash
npx tare-mcp diff --strict --base .tare/baseline.json --head tare-report.json --json
```

When a growth is intentional, regenerate `.tare/baseline.json` on the accepted setup and commit that change in the same PR.

Exit codes:

| Code | Meaning                                                                                          |
| ---: | ------------------------------------------------------------------------------------------------ |
|  `0` | Diff completed and thresholds passed, or no thresholds were set.                                 |
|  `1` | A configured regression threshold was exceeded.                                                  |
|  `2` | Invalid usage or invalid input, including missing files, invalid JSON, or missing report fields. |

Estimates are still estimates. The value of the baseline workflow is consistency: the same tool estimates are compared over time, so accidental MCP bloat becomes visible during review.

## CI usage

Use Node.js 22.12+ (24 recommended) and `tare-mcp` 0.6.0 or later. Install your MCP servers and provide any required credentials before running the check. Run it from the directory containing `.mcp.json`.

```bash
npx --yes tare-mcp --strict --budget 40000 --json > tare-report.json
```

`--strict` checks only the project files `.mcp.json`, `mcp.json`, `.cursor/mcp.json` and `.vscode/mcp.json` in the working directory. It ignores home-directory configs and cached Claude sessions. A project config that resolves outside this directory through a symlink fails the check. Tare checks all discovered configs for parsing warnings and duplicate enabled names before running any commands. Explicit `compare --live` paths are handled separately, one trusted config per profile.

The check exits with code 1 if any of these conditions apply.

- No project config, no enabled servers, or zero tools across all servers
- A server falls back to static inspection, or the report contains warnings
- The report has duplicate server or tool identifiers, invalid live inspection data or inconsistent token totals
- The selected token estimate exceeds the budget

The JSON report includes `metadata.strictFailures` and, when a budget is set, `metadata.budgetExceeded`. Without `--strict`, incomplete inspections remain advisory.

Live inspection runs configured commands and contacts hosted endpoints. Strict mode validates measurements and provides no process isolation. Use trusted configurations and keep secrets out of untrusted pull request jobs. For a static inventory, use `--no-exec --json`. Static data cannot pass a strict check.

### GitHub Action

Save the following workflow as `.github/workflows/tare.yml`. The example assumes your MCP commands are available on the runner. Add any project-specific install or build steps before the check. Use a runner with Bash, Node.js 22.12+ and npm registry access.

The [composite Action](https://github.com/nishantmodak/tare-mcp/blob/v0.8.0/action.yml) always runs in strict mode and uses the CLI from the same Git revision. It installs locked dependencies in the Action directory. Pin the Action to a reviewed commit for production.

```yaml
name: MCP context budget
on: pull_request
permissions:
  contents: read

jobs:
  tare:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - uses: nishantmodak/tare-mcp@v0.8.0
        id: tare
        with:
          budget: 40000
          badge: tare-budget.svg
          explain: "true"
```

#### Compare profiles in GitHub Actions

Replace the last step in the workflow above with this one. The example assumes you have saved one `tare-mcp --strict --json` report per profile in `.tare/`. Supply `standard` and at least one variant. Keep server names, transports and tokenizer settings consistent across profiles.

```yaml
- uses: nishantmodak/tare-mcp@v0.8.0
  id: tare
  with:
    compare: "true"
    working-directory: .tare
    standard: standard.json
    read-only: read-only.json
    code-mode: code-mode.json
    code-mode-read-only: code-mode-read-only.json
    budget: 40000
```

**Saved reports are the default.** Comparison reads only the named files and starts no MCP servers. Strict mode checks report completeness and consistency. It cannot verify who produced the reports or whether they reflect the current commit. For a required CI check, generate them in a trusted job for the revision under test. For raw `tools/list` snapshots, use the [offline CLI](#compare-saved-catalogs-offline) without `--strict`.

**For trusted live configs**, add `live: "true"` under `with` and point each file at an MCP config. This can run commands and contact endpoints. Use a trusted checkout and keep secrets away from untrusted pull requests. To try the [four-profile example](https://github.com/nishantmodak/tare-mcp/tree/v0.8.0/examples/profiles) in this repository, set `working-directory: examples/profiles` and `live: "true"` with the filenames above.

The job summary shows changes from standard. For the bundled example with the default Claude estimate, it looks like this.

| Profile | Tools | Tokens | Change from standard | Status |
| --- | ---: | ---: | ---: | --- |
| Standard | 5 | 535 | baseline | OK |
| Standard + read-only | 3 | 346 | -189 (-35.3%) | OK |
| Code mode | 2 | 240 | -295 (-55.1%) | OK |
| Code mode + read-only | 2 | 247 | -288 (-53.8%) | OK |

Every profile, including standard, must fit the budget. An incomplete measurement or budget overrun fails the step and appears in the table. An unreadable or invalid input can stop the step before a report is written. The estimates cover upfront definitions and metadata. Tare does not verify access permissions. For explanations, badges, baselines or growth limits across profiles, use a [configured check](#profile-budgets-and-pr-comments).

#### Action inputs

All inputs are optional. With no inputs, the Action checks that the project exposes a complete live tool list. Only configured limits can fail a check for growth.

| Input | Default | What it controls |
| --- | --- | --- |
| `working-directory` | `.` | Project directory for config discovery, server commands, profiles, baseline and badge paths |
| `config` | Unset | Relative path to a budget policy. Replaces `compare`, profile, budget and growth inputs |
| `comment` | `false` | Emit `comment-data` for the separate publisher. Requires `config` and a baseline |
| `base-setup` | Unset | Trusted Bash script in the current working directory for a live automatic base |
| `base-directory` | Unset | Prepared directory relative to the workspace. Replaces `baseline` with `config` |
| `compare` | `false` | Compare profiles. Use relative file paths that resolve inside `working-directory` |
| `live` | `false` | With `compare` or `config`, run trusted MCP configs instead of reading saved live reports |
| `standard` | Unset | Full-access standard profile, required for comparison |
| `read-only` | Unset | Standard read-only profile |
| `code-mode` | Unset | Full-access code mode profile |
| `code-mode-read-only` | Unset | Read-only code mode profile |
| `explain` | `false` | Set to `"true"` for field breakdowns and ranked suggestions in the report |
| `budget` | Unset | Maximum estimated tokens. A count equal to the budget passes |
| `tokenizer` | `claude` | Use `openai` for cl100k estimates in both budget and growth checks |
| `timeout` | `5000` | Milliseconds allowed per live server |
| `badge` | Unset | Output path ending in `.svg`. Requires a budget |
| `baseline` | Unset | Inspection JSON, or a snapshot path or `auto` for configured checks |
| `max-token-increase-percent` | Unset | Allowed percentage growth against an inspection baseline |
| `max-token-increase` | Unset | Allowed increase in estimated tokens |
| `max-tool-increase` | Unset | Allowed increase in total tool count |
| `max-server-increase` | Unset | Allowed increase in total server count |
| `max-overlap-increase` | Unset | Allowed number of new overlap clusters |

For growth limits, [commit a reviewed baseline](#pr-regression-checks) and add these inputs under `with`. A value of `0` rejects any increase.

```yaml
baseline: .tare/baseline.json
max-token-increase: 1000
max-tool-increase: 5
max-server-increase: 0
max-overlap-increase: 0
```

#### Action outputs

The Action writes a GitHub job summary. In inspection mode with `explain: "true"`, the summary and logs include up to three suggestions with sanitized server names, tool names and schema paths, even when the budget fails. Leave it off for sensitive catalogs. Treat the full JSON as private because it can include descriptions, arguments, paths and other config details.

| Output | Value |
| --- | --- |
| `${{ steps.tare.outputs.tokens }}` | Selected estimate, or the standard profile's estimate in comparison mode. Omitted if any inspection is incomplete |
| `${{ steps.tare.outputs.comment-data }}` | Bounded JSON for the publisher when requested on a complete configured check |
| `${{ steps.tare.outputs.report }}` | Absolute path to the inspection JSON or comparison JSON with `passed` and `profiles[]` on the runner |

#### Troubleshooting

| Symptom | What to check |
| --- | --- |
| No MCP configuration found | Set `working-directory` to the directory containing the tracked config. Strict mode skips personal configs. |
| Incomplete inspection | Check the server warning, install the command or build its entry point, and verify any required credentials on trusted runs. Increase `timeout` for slow startup. |
| Baseline rejected | Generate both reports with `--strict --json` and the same CLI version. Check the baseline path relative to the project. |
| Incomplete comparison | Check the row's status. Use complete saved live reports or enable `live` for trusted configs. Verify that all profiles expose the same servers and transports. |
| Budget exceeded | Check the job summary and inspect the largest tools in the JSON report. Review changes before raising limits. |
| Badge missing from README | Commit the SVG and reference its repository path. Files generated on a runner disappear when the job ends. |

To reproduce a failure, run `npx --yes tare-mcp@0.8.0 --strict --budget 40000` from the same project directory. For a [two-tool example](https://github.com/nishantmodak/tare-mcp/tree/v0.8.0/examples/live-stdio) without credentials, run these commands in a fresh directory.

```bash
npm install --no-save --ignore-scripts tare-mcp@0.8.0
cd node_modules/tare-mcp/examples/live-stdio
node ../../dist/cli.js --strict --budget 40000
```

### Token budget badge

This badge measures the [two-tool stdio example](examples/live-stdio) against a 40,000-token budget.

[![tare-mcp example token budget](examples/live-stdio/tare-budget.svg)](examples/live-stdio)

Generate your own SVG locally with the CLI or use the Action's `badge` input above. Both accept an `.svg` path and create missing parent directories.

```bash
npx --yes tare-mcp --strict --budget 40000 --badge tare-budget.svg
git add tare-budget.svg
```

Commit the SVG alongside your README and embed it with this Markdown.

```md
[![MCP token budget](./tare-budget.svg)](https://github.com/nishantmodak/tare-mcp)
```

The badge shows the estimated tokens and budget in green when within budget and red when over. Incomplete inspections show an amber “incomplete” label. The SVG is a snapshot with no tool definitions or external dependencies. The Action writes it on the runner and never pushes changes. To catch stale badges, add a step after the Action in a project that tracks the SVG.

```yaml
- run: git diff --exit-code -- tare-budget.svg
```

## Claude Code Hook

Register `tare-mcp hook` as a Claude Code `Stop` hook to automatically emit MCP tool surface telemetry after every session turn.

Add to `~/.claude/settings.json`:

```json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "tare-mcp hook"
          }
        ]
      }
    ]
  }
}
```

Set environment variables (e.g. in `~/.zshrc`):

```bash
export OTEL_EXPORTER_OTLP_ENDPOINT="https://otlp.last9.io"
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer <token>"
export TARE_HOOK_BUDGET=40000
```

On every session turn-end, `tare-mcp hook` emits up to three structured OTLP log events:

| Event                               | Severity | When                                        |
| ----------------------------------- | -------- | ------------------------------------------- |
| `mcp.tool_surface`                  | INFO     | Always                                      |
| `mcp.tool_surface.budget_exceeded`  | WARN     | When `TARE_HOOK_BUDGET` is set and exceeded |
| `mcp.tool_surface.overlap_detected` | WARN     | When overlap clusters exist                 |

Events include `claude.session_id` for cross-session correlation. The hook always exits 0 — it never blocks Claude Code.

### Environment variables

| Variable                      | Required | Default       | Purpose                                     |
| ----------------------------- | -------- | ------------- | ------------------------------------------- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | yes      | —             | Base OTLP URL, e.g. `https://otlp.last9.io` |
| `OTEL_EXPORTER_OTLP_HEADERS`  | no       | —             | Auth headers: `key=value,key=value`         |
| `OTEL_SERVICE_NAME`           | no       | `claude-code` | OTel resource service name                  |
| `TARE_HOOK_BUDGET`            | no       | —             | Token budget for `budget_exceeded` events   |

## Publishing to npm

This repository includes [`.github/workflows/publish-npm.yml`](.github/workflows/publish-npm.yml).
Maintainers should use the [release checklist](https://github.com/nishantmodak/tare-mcp/blob/main/docs/releasing.md).

To publish from GitHub Actions:

1. In the `tare-mcp` package settings on npm, add a GitHub Actions trusted publisher.
2. Set the repository to `nishantmodak/tare-mcp`, the workflow filename to `publish-npm.yml`, and allow direct publishing.
3. Leave the environment name empty, matching the workflow.
4. Publish a GitHub release or run the workflow manually.

The workflow authenticates through short-lived OIDC credentials. It does not use an npm access token or GitHub Actions secret.

The workflow runs:

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm run lint
pnpm build
npm pack --dry-run
npm publish --access public
```

The npm package is named `tare-mcp` because the unscoped `tare` package name is already occupied on npm.

Users can install it with:

```bash
npm install --save-dev tare-mcp
npx tare-mcp
```

For one-off usage:

```bash
npx tare-mcp
```

The installed binary is named `tare-mcp`, so global installs work as `tare-mcp`:

```bash
npm install --global tare-mcp
tare-mcp
```

## CLI

```txt
Usage: tare-mcp [options]

Analyze MCP context weight and tool ambiguity.

MCP made tools easy to connect. It did not make them cheap to carry.

Options:
  --no-exec                    Static-only mode. Does not spawn MCP servers or call hosted MCP URLs.
  --strict                     Inspect project configs only. Require live tools and no warnings.
  --badge <path>               Write an SVG token budget badge. Requires --budget.
  --timeout <ms>               Live inspection timeout per server. Default: 5000.
  --budget <tokens>            Fail if estimated context weight exceeds budget.
  --tokenizer <name>           Budget tokenizer: claude or openai. Default: claude.
  --json                       Output JSON report.
  --claude-tokenizer <mode>    Claude tokenizer mode: local or api. Default: local.
  -h, --help                   Display help.
```

```txt
Usage: tare-mcp explain [options] [server.tool]

Break down per-tool token estimates by field and schema section.

Options:
  --top <n>    Show the n largest tools. Default: 5.
  -h, --help   Display help.
```

```txt
Usage: tare-mcp compare [options]

Compare upfront token costs across server-provided tool catalogs.

Options:
  --standard <file>             Standard full-access baseline.
  --read-only <file>            Standard read-only profile.
  --code-mode <file>            Code mode full-access profile.
  --code-mode-read-only <file>  Code mode read-only profile.
  --live                        Inspect the supplied trusted MCP configs,
                                including running commands.
```

```txt
Usage: tare-mcp check [options]

  --config <file>           Policy file. Default: tare.config.json.
  --live                    Inspect trusted MCP configs instead of saved live reports.
  --baseline <file>         Compare with a multi-profile snapshot.
  --base-directory <dir>    Compare with a prepared checkout.
  --snapshot <file>         Write a new private .json file.
  --explain                 Include field attribution.
  --markdown                Render Markdown (default). Use --json for all changes.
  --badge <file>            Write an SVG showing each profile's budget.
```

```txt
Usage: tare-mcp diff [options] [base-report] [head-report]

Compare two tare-mcp JSON reports without inspecting MCP servers.

Options:
  --strict                           Require complete live inspections in both reports.
  --base <path>                      Baseline JSON report from tare-mcp --json.
  --head <path>                      Head JSON report from tare-mcp --json.
  --json                             Output JSON diff report.
  --explain                          Attribute changes to tools and schema fields.
  --markdown                         Render Markdown instead of terminal text.
  --max-token-increase-percent <n>   Fail if percentage growth exceeds this value.
  --max-token-increase <tokens>      Fail if token increase exceeds this value.
  --max-tool-increase <tools>        Fail if tool count increase exceeds this value.
  --max-server-increase <servers>    Fail if server count increase exceeds this value.
  --max-overlap-increase <clusters>  Fail if new overlap cluster count exceeds this value.
  --tokenizer <name>                 Tokenizer for --max-token-increase: claude or openai. Default: claude.
```

```txt
Usage: tare-mcp hook [options]

Emit MCP tool surface telemetry to an OTLP endpoint.
Register as a Claude Code Stop hook in ~/.claude/settings.json.
Requires OTEL_EXPORTER_OTLP_ENDPOINT to be set.

Env vars:
  OTEL_EXPORTER_OTLP_ENDPOINT  Base OTLP URL (required)
  OTEL_EXPORTER_OTLP_HEADERS   Auth headers: key=value,key=value
  OTEL_SERVICE_NAME            Resource service name (default: claude-code)
  TARE_HOOK_BUDGET             Token budget for budget_exceeded check
```

## Roadmap

Completed:

- [x] PR diff/regression mode for JSON reports (`tare-mcp diff`)
- [x] Threshold flags for token, tool, server, and overlap growth
- [x] Programmatic API for running agents through `measureTools()`
- [x] Programmatic JSON reports compatible with `tare-mcp diff`
- [x] Claude Code hook (`tare-mcp hook`) for OTLP telemetry on session end
- [x] Per-tool token breakdowns with `tare-mcp explain`
- [x] Ranked optimization suggestions in the CLI, Node.js and GitHub Action
- [x] Standard and code mode comparisons with independent read-only variants in the CLI, Node.js and GitHub Action
- [x] Strict CI checks, GitHub Action and SVG token budget badges
- [x] Cached Claude connector and plugin MCP config discovery
- [x] Per-profile budgets, growth limits, snapshots and badges in `tare.config.json`
- [x] Field-level diffs with Markdown and an optional PR comment

Next

- [ ] Flag duplicated tool and parameter guidance, estimate savings and evaluate task success after edits
- [ ] Compare total tokens per successful task, including discovery, code, results and retries

Later

- [ ] Better SSE fallback
- [ ] Improved Claude local token estimator
- [ ] Opt-in API-backed token counting improvements
- [ ] HTML reports
- [ ] MCP profile generator
- [ ] `tare-mcp --fix` to generate lean MCP profiles

Dashboards, profile generation, and auto-fix are intentionally out of scope for now.

## License

MIT
