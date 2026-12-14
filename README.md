# tare-mcp

[![Build](https://github.com/nishantmodak/tare-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/nishantmodak/tare-mcp/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/tare-mcp?label=npm)](https://www.npmjs.com/package/tare-mcp)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Measure the MCP tool surface your agent is about to send to a model.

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

`measureTools()` accepts both MCP-style `inputSchema` and Claude-style `input_schema` fields, which keeps runtime integrations thin:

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

That mode requires `ANTHROPIC_API_KEY` and uses Anthropic's `POST /v1/messages/count_tokens` endpoint.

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

`tare-mcp` redacts environment variable values and header values in logs, warnings, JSON, and errors.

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

Secrets from env vars and headers are redacted.

## PR regression checks

`tare-mcp diff` compares two `tare-mcp --json` reports. It is built for pull requests: generate a fresh report in CI, compare it to a committed baseline, and fail when the MCP surface grows beyond a threshold.

Use `diff --strict` to reject incomplete inputs before comparing them. Both reports must describe live servers with at least one tool in total and no warnings. Invalid inputs exit with code 2. For programmatic reports from `measureTools()`, omit `--strict` on the diff command.

Diff mode only reads JSON files. It does not spawn stdio servers, call hosted MCP URLs, or re-run live inspection.

Create an auditable baseline and commit it:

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

Use Node.js 22.12+ (24 recommended). The `--strict` and `--badge` flags require a version of `tare-mcp` newer than 0.5.0. Install your MCP servers and provide any required credentials before running the check. Run it from the directory containing `.mcp.json`.

```bash
npx --yes tare-mcp --strict --budget 40000 --json > tare-report.json
```

`--strict` checks only the project files `.mcp.json`, `mcp.json`, `.cursor/mcp.json` and `.vscode/mcp.json` in the working directory. It ignores home-directory configs and cached Claude sessions.

The check exits with code 1 if any of these conditions apply.

- No project config, no enabled servers, or zero tools across all servers
- A server falls back to static inspection, or the report contains warnings
- The selected token estimate exceeds the budget

The JSON report includes `metadata.strictFailures` and, when a budget is set, `metadata.budgetExceeded`. Without `--strict`, incomplete inspections remain advisory.

Live inspection runs configured commands and contacts hosted endpoints. Use trusted configurations and keep secrets out of untrusted pull request jobs. For a static inventory, use `--no-exec --json`. Static data cannot pass a strict check.

### GitHub Action

The [composite Action](action.yml) always runs in strict mode and uses the CLI from the same Git revision. It installs locked dependencies in the Action directory. Pin the Action to a reviewed commit for production.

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
      - uses: nishantmodak/tare-mcp@main
        id: tare
        with:
          budget: 40000
          badge: tare-budget.svg
```

To also check for regressions, [commit a baseline](#pr-regression-checks) and add these inputs under `with`. A value of `0` rejects any increase.

```yaml
baseline: .tare/baseline.json
max-token-increase: 1000
max-tool-increase: 5
max-server-increase: 0
max-overlap-increase: 0
```

Set `working-directory` for a subproject. The baseline and badge paths are relative to that directory. Both checks use `tokenizer` (`claude` by default or `openai` for cl100k). Set `timeout` in milliseconds per server (default 5000). The Action writes a GitHub job summary and exposes two outputs.

| Output | Value |
| --- | --- |
| `${{ steps.tare.outputs.tokens }}` | Selected estimate, omitted for incomplete inspections |
| `${{ steps.tare.outputs.report }}` | Absolute path to the JSON report on the runner |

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
Usage: tare-mcp diff [options] [base-report] [head-report]

Compare two tare-mcp JSON reports without inspecting MCP servers.

Options:
  --strict                           Require complete live inspections in both reports.
  --base <path>                      Baseline JSON report from tare-mcp --json.
  --head <path>                      Head JSON report from tare-mcp --json.
  --json                             Output JSON diff report.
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
- [x] Strict CI checks, GitHub Action and SVG token budget badges
- [x] Cached Claude connector and plugin MCP config discovery

Next:

- [ ] Per-tool schema breakdown
- [ ] Context budget config file (`tare.config.json`)

Later:

- [ ] Better SSE fallback
- [ ] Improved Claude local token estimator
- [ ] Opt-in API-backed token counting improvements
- [ ] HTML reports
- [ ] MCP profile generator
- [ ] `tare-mcp --fix` to generate lean MCP profiles

Dashboards, profile generation, and auto-fix are intentionally out of scope for now.

## License

MIT
