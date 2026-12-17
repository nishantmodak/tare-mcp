# tare-mcp

[![Build](https://github.com/nishantmodak/tare-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/nishantmodak/tare-mcp/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/tare-mcp?label=npm)](https://www.npmjs.com/package/tare-mcp)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/nishantmodak/tare-mcp/blob/main/LICENSE)

`tare-mcp` counts the tokens in your MCP tool catalog, estimates [what Codex and Claude Code load](#what-does-the-client-load), and shows [which field changed in a PR](#what-changed-in-this-pr).

## CLI quickstart

With Node.js 22.12 or later, run this in a project whose `.mcp.json` you trust. If you don't have one, [try the MCP Budget Allocator](#try-the-mcp-budget-allocator).

```bash
npx tare-mcp explain --strict
```

Tare lists the tools and shows what each one costs. `--strict` checks only this project and fails if inspection is incomplete. The config can start server processes, so use `npx tare-mcp --no-exec` first in an unfamiliar project.

<table>
<tr>
<td width="228">

<span><a href="https://github.com/user-attachments/assets/35cff0a9-a3df-44bc-abaa-a2f6be603600"><img src="https://raw.githubusercontent.com/nishantmodak/tare-mcp/d3ff887bc7278acd3d6c42e497b483d96c141e59/docs/last9-code-mode.png" width="208" alt="Watch Last9 switch from the default catalog to read-only Code Mode in 25 seconds"></a></span>

</td>
<td>

**[Watch the 25-second Last9 demo](https://github.com/user-attachments/assets/35cff0a9-a3df-44bc-abaa-a2f6be603600)**

Last9 MCP Server v0.25.0 exposed 89 tools by default and three in read-only Code Mode. Tare estimated **88,573 → 1,849 catalog tokens**, a 98% reduction. [What a client loads at startup](#what-does-the-client-load) depends on how it discovers tools.

</td>
</tr>
</table>

## Contents

| Section | Jump to |
| --- | --- |
| [MCP Budget Allocator](#try-the-mcp-budget-allocator) | [Local example](#two-tool-example) · [What changed in this PR?](#what-changed-in-this-pr) |
| [Codex and Claude Code](#what-does-the-client-load) | [Try both clients](#try-both-clients) · [Instruction limits](#instruction-limits) · [Repeated guidance](#repeated-guidance) |
| [CLI reference](#cli-reference) | [Config discovery](#config-discovery) · [Hosted servers](#hosted-mcp-servers) · [Strict checks](#strict-checks) |
| [Explain tool costs](#explain-tool-costs) | [JSON reports](#json-usage) · [Diff two reports](#pr-regression-checks) · [Field attribution](#field-attribution) |
| [Compare profiles](#compare-profiles) | [Saved catalogs](#compare-saved-catalogs-offline) · [Live comparison](#try-all-four-profiles-live) |
| [Profile budgets](#profile-budgets-and-pr-comments) | [Snapshots](#try-the-four-profile-example) · [Growth limits](#set-limits-in-tareconfigjson) · [Compare two checkouts](#compare-two-checkouts) |
| [GitHub Action](#github-action) | [PR comments](#publish-one-comment-per-pull-request) · [Inputs](#action-inputs) · [Outputs](#action-outputs) · [Badges](#token-budget-badge) · [Troubleshooting](#troubleshooting) |
| [Node.js API](#using-tare-mcp-in-your-agent) | [MCP clients](#measure-an-existing-mcp-connection) · [Compare catalogs](#compare-in-memory-catalogs) · [Diff reports](#compare-saved-inspections) |
| [Claude Code hook](#claude-code-hook) | [OTLP settings](#environment-variables) |
| [Accuracy](#accuracy) | [Model counts](#count-a-model-request) · [Privacy](#privacy) · [Upgrading](#upgrading) · [Performance](#measure-performance) · [Roadmap](#roadmap) |

## Try the MCP Budget Allocator

The MCP project's [Budget Allocator demo](https://example-server.modelcontextprotocol.io/) exposes a single tool, `get-budget-data`.

Paste this into Bash or Zsh. It uses a temporary directory and needs no API key. Tare lists the tool without calling it.

```bash
(
  cd "$(mktemp -d)" || exit 1
  cat > .mcp.json <<'JSON'
{
  "mcpServers": {
    "budget": {
      "type": "http",
      "url": "https://example-server.modelcontextprotocol.io/budget-allocator/mcp"
    }
  }
}
JSON
  npx --yes tare-mcp@0.9.0 explain --strict --timeout 15000
)
```

Here's what we saw with the default Claude estimate.

```text
~1,027 total = 992 in tool definitions + 35 in server metadata

budget.get-budget-data  ~992 tokens
  Output schema          812   82%
  Metadata                52    5%
  Description             48    5%
  Input schema            43    4%
  Name and wrapper        37    4%
```

The output schema accounts for **82% of the tool's cost**. The `categories` field alone (`/outputSchema/properties/config/properties/categories`) took 147 tokens, about three times the entire tool description. Your numbers may differ as the demo changes.

## Two-tool example

The [example server](https://github.com/nishantmodak/tare-mcp/tree/v0.9.0/examples/live-stdio) has two tools and needs no credentials. Start in an empty directory.

```bash
npm install --no-save --ignore-scripts tare-mcp@0.9.0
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

Just over half the cost of `summarize_text` comes from its input schema.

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

## What does the client load?

A server can expose one small tool and send several pages of instructions when a client connects. `compare-clients` reads the instructions and the tool list in one inspection. It shows two scenarios per client. In the direct scenario every tool loads at startup. In the deferred scenario the client can look up tools later.

```bash
npx tare-mcp compare-clients --strict
npx tare-mcp explain --strict --client codex
npx tare-mcp explain --strict --client claude-code
```

Use `--client all` with `explain` to see both clients alongside the field breakdown. The client flag selects the estimate. Tare still reads [the usual project configs](#config-discovery). Supply a server with the same tool filters and permissions as your client.

### Try both clients

Run this example from the root of the 0.9.1 checkout. It needs no credentials.

```bash
pnpm install --frozen-lockfile
pnpm build
cd examples/client-context
node ../../dist/cli.js explain --strict --client all
```

The catalog costs about 169 Claude tokens. The example server also sends 6,191 characters of instructions. Its opening line is 30 characters long.

| Scenario | Initial instructions | Estimated initial tokens, including any direct tools |
| --- | --- | ---: |
| Codex CLI 0.177.4, direct | All 6,191 characters | 1,328 |
| Codex CLI 0.177.4, deferred | First line only, full instructions on a match | 7 |
| Claude Code 2.1.296, direct | First 4,096 characters | 995 |
| Claude Code 2.1.296, deferred | First 4,096 characters | 892 |

In deferred mode the Codex preview costs six tokens and the server name adds one. For Claude Code, 889 tokens cover the clipped instructions and three cover the tool name. Tare uses the server name as a proxy for a Codex namespace and joins Claude Code tool names with newlines. Actual prefixes and wrappers depend on the client.

Direct definitions include names, descriptions and input schemas. These local projections omit output schemas, annotations, connection details and client framing. Unknown instructions leave the initial total unavailable. Tare uses `o200k_base` for Codex unless you select `cl100k_base` or `openai`, and the [legacy heuristic](#accuracy) for Claude Code. Compare loading modes within a client. To measure task usage you need a trace of the tools actually retrieved, results, code, retries and other messages.

### Instruction limits

- **Codex CLI.** In the [0.177.4 deferred preview](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/core/src/context/world_state/tools.rs#L120-L153), the first trimmed line has room for 250 Unicode scalar values. Above that length, 247 remain before the ellipsis. The matched namespace can carry the full instructions. Check that the first line says when to use the server. Tare models one namespace at a time. Shared preview budgets and names-only lists can show less.
- **Claude Code.** The [documented defaults](https://code.claude.com/docs/en/mcp#tool-search-for-mcp-server-authors) limit server instructions and upfront tool descriptions to 4,096 characters. A description retrieved through tool search can reach 16,384, while search matching uses the shorter prefix. Tare models these lengths in UTF-16 units.

Model an older Claude Code version with `--claude-code-version 2.1.295`. The shorter limit was 2,048 before 2.1.296 and also applied to retrieved tools before 2.1.295. From 2.1.280, `--claude-limit 8192` overrides both limits. The CLI also reads `CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH` when no explicit limit is set.

Use `compare-clients --strict --json` for `servers[].clientContexts[]`. Each row includes the modeled version, loading mode, counter, visible lengths and per-tool estimates. For a single deferred Codex match, count the selected definition and `matchedInstructionTokens` once for the namespace. Actual task cost depends on which tools are discovered and used.

## CLI reference

Tare requests `tools/list` over stdio or Streamable HTTP. It never invokes the tools. Run `npx tare-mcp` for a one-off inspection, `npm install --save-dev tare-mcp` for a project, or `npm install --global tare-mcp` to put the command on your PATH.

| Command | What it reads |
| --- | --- |
| `tare-mcp` | Discovered project and personal configs, plus cached Claude connectors |
| `tare-mcp explain` | The same inputs, with a per-tool breakdown and a check for repeated guidance |
| `tare-mcp compare-clients` | The same servers, including instructions from the MCP handshake |
| `tare-mcp diff before.json after.json` | Two saved reports, offline |
| `tare-mcp compare` | Named reports or complete `tools/list` results. Add `--live` for MCP configs |
| `tare-mcp check` | `tare.config.json` and the reports it names. Add `--live` for MCP configs |
| `tare-mcp hook` | Claude Code hook input and discovered servers, with OTLP export enabled |

Run `npx tare-mcp --help` for shared flags or `npx tare-mcp diff --help` for command-specific options.

### Config discovery

For an inventory without starting servers, run `npx tare-mcp --no-exec`. A config file usually contains only launch instructions. If Tare can't read a tool definition, it marks the server as insufficient. A small static estimate can be misleading.

Plain inspection and `explain` look for `mcpServers`, `servers` or `mcp.servers` in these locations. `--strict` limits discovery to the first four files.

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
~/.claude/plugins/marketplaces/*/.codex-plugin/mcp.json
~/.cursor/extensions/*/mcp.json
```

On macOS, ordinary discovery also reads cached connector definitions under `~/Library/Application Support/Claude/claude-code-sessions/`. A configured server with the same name takes precedence. Strict mode ignores session data. `compare` and `check` only read the files you specify.

### Hosted MCP servers

Tare supports stdio and Streamable HTTP. Legacy SSE endpoints fall back to an incomplete inspection. For a public endpoint, see the [Budget Allocator example](#try-the-mcp-budget-allocator). If the server requires a bearer token, put the endpoint and header template in `.mcp.json`.

```json
{
  "mcpServers": {
    "last9": {
      "type": "http",
      "url": "https://mcp.last9.io/mcp",
      "headers": { "Authorization": "Bearer ${LAST9_MCP_TOKEN}" }
    }
  }
}
```

Supply `LAST9_MCP_TOKEN` through your environment and run `npx tare-mcp --strict --timeout 10000`. The timeout is in milliseconds per server and defaults to 5,000. A missing environment variable stops the request. If the endpoint returns 401, check the token and header format.

To try HTTP locally, run `pnpm install --frozen-lockfile` and `pnpm build` at the repository root. In [examples/live-streamable-http](https://github.com/nishantmodak/tare-mcp/tree/v0.9.0/examples/live-streamable-http), start `node server.mjs`. From the same directory in a second terminal, run `node ../../dist/cli.js --strict`. See also the [stdio config](https://github.com/nishantmodak/tare-mcp/blob/v0.9.0/examples/stdio.mcp.json) and [hosted config](https://github.com/nishantmodak/tare-mcp/blob/v0.9.0/examples/streamable-http.mcp.json).

### Explain tool costs

```bash
npx tare-mcp explain --strict --top 10
npx tare-mcp explain --strict --tokenizer openai
npx tare-mcp explain --strict --json > report.json
```

Use a qualified `server.tool` name instead of `--top` to display a single tool. Both filters affect display only. Budgets and badges still cover the entire inspection. With `--json`, omit both filters to get all the tools.

The report includes per-server and per-tool estimates, warnings, overlap clusters and recommendations. Explained reports add `breakdown.fields`, up to three `breakdown.schemaContributors` per tool and the full list of `breakdown.sections` used in diffs. The three largest sections are already included in the field totals.

The “Where to trim first” list shows the **current cost** of one section per tool. It considers descriptions, metadata and the three largest schema sections, skipping candidates under 32 estimated tokens.

### Repeated guidance

The [client example](#try-both-clients) repeats a pagination rule in the tool description and the `cursor` parameter. Here is the relevant part of `explain`.

```text
issues.search_issues  129 → 115 (~14 fewer tokens)
  Retained /description  "Use the cursor from the previous response to retrieve the next page."
  Simulated removal from /inputSchema/properties/cursor/description  "Use the cursor from the previous response to retrieve the next page."
```

Tare keeps the tool description, removes the matching sentences from a copy of the input schema and recounts the whole tool once. If a description becomes empty, the copy drops that field. The 14 tokens are potential savings from that specific edit. Make sure the client can see the copy you keep. Then check that the agent still selects the right tool and requests the correct page.

The check looks for matching sentences or lines of at least 24 characters after collapsing whitespace and ignoring a final period. It preserves case and checks nested input fields, including fields outside the three largest sections. Paraphrases and repetition confined to one field can go undetected.

`explain --json` includes `repeatedGuidance` ranked by potential savings, with both paths, excerpts of up to 240 UTF-16 units and local before/after counts. A match never fails a check. Server instructions and simulated edits stay local even with API counting enabled. Treat JSON as private. Terminal output hides excerpts when `CI` or `GITHUB_ACTIONS` is set.

### JSON usage

To extract the totals from the [two-tool example](#two-tool-example) with `jq`, run this before editing the server.

```bash
npx tare-mcp explain --strict --json > report.json
jq '.summary | {tools, estimatedTokens}' report.json
```

```json
{
  "tools": 2,
  "estimatedTokens": {
    "claude": 339,
    "openaiCl100k": 307,
    "openaiO200k": 305
  }
}
```

The new `openaiO200k` field appears in 0.9.1. The pinned 0.9.0 example prints the other two counts. Keep the full report for `diff`. In CI, check the command's exit status before using the totals. An inspection can write JSON and still exit with code 1 if it exceeds the budget or fails a strict check.

### PR regression checks

On the base revision, collect a complete report. Keep the baseline outside the checkout if switching branches would replace it.

```bash
npx tare-mcp explain --strict --json > before.json
```

On the revision under review, collect another report with the same counting settings.

```bash
npx tare-mcp explain --strict --json > after.json
npx tare-mcp diff --strict --explain --markdown before.json after.json \
  --max-token-increase 500 --max-token-increase-percent 5
```

Either limit can fail the check. Growth of exactly 500 tokens on a baseline of 10,000 passes both. The same increase on 8,000 fails the percentage limit. Growth from zero to a positive total has no defined percentage.

- Use `--max-tool-increase` and `--max-server-increase` for net growth. `--max-overlap-increase` limits newly added overlap clusters.
- `--tokenizer openai` selects cl100k for the comparison. Use `--tokenizer o200k_base` with two 0.9.1 reports for o200k. `--json` preserves full paths and the complete change list. Use `--base` and `--head` instead of positional arguments if you prefer.
- `diff` exits with 0 on success, 1 on a threshold failure and 2 for invalid reports or diff arguments. Omit `--strict` for reports from `measureTools()`.
- `diff` takes two inspection reports. A [multi-profile snapshot](#try-the-four-profile-example) belongs to `check --baseline`.

#### Field attribution

A path such as `/inputSchema/properties/query/description` is a JSON Pointer into the tool definition. MCP doesn't supply source line numbers.

Tare uses local token weights to allocate each whole-tool estimate across fields. If a field’s weight stays the same but its allocated share moves, Tare groups that movement into an `allocation` row after the changed fields. This keeps the totals consistent without pointing at untouched fields. Equal-weight text edits can be invisible to a token diff.

Deep schemas stop splitting at depth 32. Enum values, defaults and examples stay grouped. New and removed tools appear as whole tools. Server overhead has its own `/serverMetadata` row. Use `--json` to preserve full paths and unsanitized identifiers in `changes[]`.

#### Reading older reports

Version 0.8 adds `schemaVersion: 1` and requires counting provenance on versioned inspection reports. The reported method reflects the counter used. A disabled or unavailable Claude API produces a local estimate. A run that combines API counts with local estimates is marked `mixed`. Strict checks reject fallback warnings. Live configured checks also record the Git revision when available. Strict diffs reject known incompatible counting methods. Older reports remain readable. Without detailed `breakdown.sections` on both sides, Tare falls back to common top-level fields or whole tools and warns about partial attribution.

### Strict checks

```bash
npx tare-mcp --strict --budget 40000 --json > report.json
```

`--strict` checks only the project files `.mcp.json`, `mcp.json`, `.cursor/mcp.json` and `.vscode/mcp.json` in the working directory. It ignores home-directory configs and cached Claude sessions. A project config that resolves outside this directory through a symlink fails the check. Tare checks all discovered configs for parsing warnings and duplicate enabled names before running any commands. Explicit `compare --live` paths are handled separately, one trusted config per profile.

The check exits with code 1 if any of these conditions apply.

- No project config, no enabled servers, or zero tools across all servers
- A server falls back to static inspection, or the report contains warnings
- The report has duplicate server or tool identifiers, invalid live inspection data or inconsistent token totals
- The selected token estimate exceeds the budget

The JSON report includes `metadata.strictFailures` and, when a budget is set, `metadata.budgetExceeded`. Without `--strict`, incomplete inspections remain advisory.

## Compare profiles

Use `compare` to compare standard and Code Mode on the same revision. Use `check` to see how much each profile grew in a PR and whether it still fits its budget.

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

From the repository root, run `pnpm install --frozen-lockfile` and `pnpm build` first. No credentials are needed. The [sample server](https://github.com/nishantmodak/tare-mcp/blob/v0.9.0/examples/profiles/server.mjs) implements catalog listing only. Its flags are specific to this example.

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

Both code modes list two tools. The read-only version costs seven more tokens here because its description and launch arguments differ. The totals include catalog tool definitions and server metadata. Runtime discovery, execution, results and server instructions are outside this estimate. A smaller catalog alone cannot establish lower end-to-end cost or enforce read-only behavior.

**Use `--live` only with trusted MCP configs.** It runs commands or contacts endpoints in the files you name, skipping ambient configs and cached sessions. Use your server's own arguments, environment or endpoints to select each profile. Run from the directory where relative commands resolve. Set `--timeout <ms>` per server if needed.

### Reading the comparison

- Use `--strict` for live configs or saved live reports. Raw snapshots and programmatic reports cannot pass this check.
- Use `--budget 40000` to check every supplied profile, including standard. Equality passes. Select `--tokenizer openai` for cl100k, `--tokenizer o200k_base` for o200k in 0.9.1, or omit it for the Claude heuristic.
- Use `--json` for a comparison with `passed` and `profiles[]`. Each row includes the profile, tool count, tokens, signed delta and percentage relative to standard, budget result and any failure reason. Negative values mean a reduction. Keep the original reports for `tare-mcp diff`.

Every server must return tools. Warnings, duplicate tools, partial inspections and inconsistent reports fail the comparison. An incomplete row has no token total. When the standard measurement is incomplete, Tare suppresses deltas from standard. A budget failure still shows the measurement.

Use the [GitHub Action](#compare-profiles-in-github-actions) to run this comparison in CI or [`compareProfiles`](#compare-in-memory-catalogs) in Node.js.

## Profile budgets and PR comments

A 40,000-token cap won't catch a read-only Code Mode catalog growing from 2,300 to 8,000 tokens. Give that profile its own limit in `tare.config.json`.

```json
{
  "$schema": "https://raw.githubusercontent.com/nishantmodak/tare-mcp/v0.9.0/tare.schema.json",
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

Use `--live` only if you trust both configs. Without it, `check` expects saved live inspection reports.

The [four-profile example](https://github.com/nishantmodak/tare-mcp/tree/v0.9.0/examples/profiles) generates this badge.

![Example budgets for standard, read-only and both Code Mode profiles](https://raw.githubusercontent.com/nishantmodak/tare-mcp/v0.9.0/examples/profiles/profiles.svg)

To post the diff as a PR comment, use [the two-job workflow](#publish-one-comment-per-pull-request). The read-only job measures both revisions. The second job updates a single comment without checking out the project. If the counts stay the same and all checks pass, there's no new comment. Lowering a budget below an existing count still triggers a comment.

### Try the four-profile example

From the repository root after `pnpm install --frozen-lockfile` and `pnpm build`, run the bundled stdio servers. No credentials are needed.

```bash
cd examples/profiles
node ../../dist/cli.js check --live --explain --snapshot before.json
# Edit a tool description in server.mjs, then compare.
node ../../dist/cli.js check --live --explain --baseline before.json --badge profiles.svg
```

The first command records a baseline. The second highlights up to five changes per profile. See [field attribution](#field-attribution) for the meaning of `allocation`. Add `--json` to see all changes. A snapshot contains full reports, which can include descriptions, command arguments and local paths. Use a new private `.json` file each time and keep it out of source control.

### Set limits in tare.config.json

Start with the [example policy](https://github.com/nishantmodak/tare-mcp/blob/v0.9.0/examples/profiles/tare.config.json). To limit growth too, add `regression` as shown here. Replace these sample budgets with your measured limits.

```json
{
  "$schema": "https://raw.githubusercontent.com/nishantmodak/tare-mcp/v0.9.0/tare.schema.json",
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

### Compare two checkouts

Run from the head checkout. Build each server in its own directory first.

```bash
npx tare-mcp check --live --base-directory ../base-checkout --explain
```

For example, suppose the current standard catalog costs 535 tokens, read-only costs 346, and the previous read-only catalog cost 330. The read-only row shows `delta: -189` compared with standard, `revisionDelta: 16` compared with its own baseline, and `headroom: 54` under a 400-token budget.

Use [`baseline: auto`](#publish-one-comment-per-pull-request) in GitHub Actions to create a temporary base checkout.

## GitHub Action

The [tare-mcp Action](https://github.com/marketplace/actions/tare-mcp) checks a single project or compares several profiles.

| What you want to check | Action inputs | What Tare reads |
| --- | --- | --- |
| Total cost of one project | `budget` | Live project configs |
| Several modes against one cap | `compare: "true"` and profile paths | Saved live reports, or MCP configs with `live: "true"` |
| Each mode against its own cap or PR base | `config: tare.config.json` | Files named in [the policy](#set-limits-in-tareconfigjson) |

The Action always uses strict checks. Live inspection can run commands from either revision and contact hosted servers. Use a trusted checkout and keep credentials out of untrusted jobs. A read-only GitHub token doesn't isolate a process from other files or secrets on the runner.

### Check one project

Save the following workflow as `.github/workflows/tare.yml`. Run it from the project directory that contains your MCP config. Add any project-specific install or build steps before the check. Use a runner with Bash, Node.js 22.12+ and npm registry access.

The [composite Action](https://github.com/nishantmodak/tare-mcp/blob/v0.9.0/action.yml) installs locked dependencies in its own directory and uses the CLI from the same Git revision. Pin the Action to a reviewed commit for production.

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
      - uses: nishantmodak/tare-mcp@v0.9.0
        id: tare
        with:
          budget: 40000
          badge: tare-budget.svg
          explain: "true"
```

A total of exactly 40,000 passes. Incomplete inspections fail even when the visible tools fit. See [strict checks](#strict-checks) for details.

### Compare profiles in GitHub Actions

Replace the last step in the workflow above with this one. The example assumes you have saved one `tare-mcp --strict --json` report per profile in `.tare/`. Supply `standard` and at least one variant. Keep server names, transports and tokenizer settings consistent across profiles.

```yaml
- uses: nishantmodak/tare-mcp@v0.9.0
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

**For trusted live configs**, add `live: "true"` under `with` and point each file at an MCP config. This can run commands and contact endpoints. Use a trusted checkout and keep secrets away from untrusted pull requests. To try the [four-profile example](https://github.com/nishantmodak/tare-mcp/tree/v0.9.0/examples/profiles) in this repository, set `working-directory: examples/profiles` and `live: "true"` with the filenames above.

Each row in the job summary shows the change from standard. All profiles share the budget in this mode. For separate limits, switch to `config` and move the profile paths and limits into the policy file.

### Publish one comment per pull request

Use this workflow instead of the single-project example. Start with a [policy](#set-limits-in-tareconfigjson) and a config file for each profile in both checkouts. Run live checks only on trusted code. If your profiles point to saved reports, omit `live` and make sure both revisions contain complete, freshly generated reports.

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
      - uses: nishantmodak/tare-mcp@v0.9.0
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
      - uses: nishantmodak/tare-mcp/comment@v0.9.0
        with:
          data: ${{ needs.tare.outputs.data }}
```

Pin both Actions to the same reviewed commit for production. Install or build the current server before the check.

#### Choose a baseline

- **Automatic checkout.** `baseline: auto` compares the PR head with the PR base SHA in a temporary Git worktree. Fetch full history so the base is available. If the base needs a build, set `base-setup: prepare-base.sh`. Tare reads that trusted Bash file from the current revision and runs it in the corresponding base directory.
- **Prepared checkout.** Replace `baseline: auto` with `base-directory: path/to/prepared/base` relative to the workspace.
- **[Saved snapshot](#try-the-four-profile-example).** Put its relative path in `baseline` and omit `base-setup`.

#### Keep write access separate

Protect the policy and workflow files with code review so a PR cannot silently raise its own limits. The second job needs no checkout. It uses only bounded counts, sanitized identifiers and paths from the first job. These names can still be sensitive. Omit `comment` and the entire `publish` job to keep results in the job summary. Never execute pull request code with a write token or use `pull_request_target` to run live checks.

The publisher updates one bot comment and skips identical updates. An unchanged, passing PR gets no comment. A lower budget can still fail at zero growth. A passing revert clears the old result.

Forks, Dependabot, closed PRs, stale runs and incomplete checks skip publishing. If a previous comment is still visible, check the latest job summary. It also shows the result when write permission is missing.

The `!cancelled()` condition lets the publisher report a budget failure. Keep the nonempty data check so a failed inspection can't overwrite a previous result.

### Action inputs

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
| `explain` | `false` | Show ranked suggestions for an inspection or field changes in a configured check. Unavailable with `compare` |
| `budget` | Unset | Maximum estimated tokens. A count equal to the budget passes |
| `tokenizer` | Policy or `claude` | Overrides the policy. In 0.9.1 use `o200k_base` or `cl100k_base`. `openai` retains cl100k |
| `timeout` | `5000` | Milliseconds allowed per live server |
| `badge` | Unset | Output path ending in `.svg`. Requires a budget for each profile. Unavailable with `compare` |
| `baseline` | Unset | Inspection JSON, or a snapshot path or `auto` for configured checks |
| `max-token-increase-percent` | Unset | Allowed percentage growth against an inspection baseline |
| `max-token-increase` | Unset | Allowed increase in estimated tokens |
| `max-tool-increase` | Unset | Allowed increase in total tool count |
| `max-server-increase` | Unset | Allowed increase in total server count |
| `max-overlap-increase` | Unset | Allowed number of new overlap clusters |

For a single-project growth check, [prepare a reviewed baseline](#pr-regression-checks) and add these inputs under `with`. A value of `0` rejects any increase.

```yaml
baseline: .tare/baseline.json
max-token-increase: 1000
max-tool-increase: 5
max-server-increase: 0
max-overlap-increase: 0
```

With `config`, set all budgets and growth limits in the policy. `max-overlap-increase` is only available for single-project diffs. `compare` accepts a shared budget and does not support a baseline.

### Action outputs

The Action writes a GitHub job summary. The output examples assume the step has `id: tare`. In the PR workflow above, use `steps.measure.outputs` instead. In inspection mode with `explain: "true"`, the summary and logs include up to three suggestions with sanitized server names, tool names and schema paths, even when the budget fails. When guidance repeats, the summary adds the combined potential savings without the passages. Leave it off for sensitive catalogs. Treat the full JSON as private because it can include descriptions, arguments, paths and other config details.

| Output | Value |
| --- | --- |
| `${{ steps.tare.outputs.tokens }}` | Selected estimate, or the standard profile's estimate for comparisons and configured checks. Omitted if any inspection is incomplete |
| `${{ steps.tare.outputs.comment-data }}` | Bounded JSON for the publisher when requested on a complete configured check |
| `${{ steps.tare.outputs.report }}` | Absolute path on this runner to the inspection, comparison or configured check JSON. Only comparisons and configured checks contain `profiles[]` |

### Token budget badge

This is the [two-tool example](#two-tool-example) with a 40,000-token budget.

[![Two-tool example using 339 of 40,000 tokens](https://raw.githubusercontent.com/nishantmodak/tare-mcp/v0.9.0/examples/live-stdio/tare-budget.svg)](#two-tool-example)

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

### Troubleshooting

| Symptom | What to check |
| --- | --- |
| No MCP configuration found | Set `working-directory` to the directory containing the tracked config. Strict mode skips personal configs. |
| Incomplete inspection | Check the server warning, install the command or build its entry point, and verify any required credentials on trusted runs. Increase `timeout` for slow startup. |
| Inspection baseline rejected | Generate both reports with `--strict --json` and the same CLI version. Check the baseline path relative to the project. |
| Incomplete comparison | Check the row's status. Use complete saved live reports or enable `live` for trusted configs. Verify that all profiles expose the same servers and transports. |
| Budget exceeded | Check the job summary and inspect the largest tools in the JSON report. Review changes before raising limits. |
| Badge missing from README | Commit the SVG and reference its repository path. Files generated on a runner disappear when the job ends. |
| Snapshot rejected | Use `check --snapshot` with the same profiles. A single `--json` report belongs to `diff`. |
| PR base unavailable | Check the event type, `fetch-depth: 0` and the profile paths on the base revision. Build the base server with `base-setup` if needed. |
| No comment | Check whether there was a cost change or failure. Check the publisher job condition, `comment-data` and write permission. |

To reproduce a single-project check locally, run `npx --yes tare-mcp@0.9.0 --strict --budget 40000` from the same project directory. Adjust the budget to match your workflow.

## Using tare-mcp in your agent

If your agent already has the full `tools` array, pass it to `measureTools`. This counts locally without reconnecting to the server. The package uses ES modules.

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

### Measure an existing MCP connection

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

To include the client estimates, pass the instructions from initialization under the same server name used for the tools. With the connected SDK client above, use the following options.

```js
const comparison = await measureTools(tools, {
  explain: true,
  clientOptions: { client: "all" },
  serverInstructions: { notes: mcpClient.getInstructions() ?? null }
});
console.table(comparison.servers[0].clientContexts);
console.log(comparison.repeatedGuidance?.map(item => item.estimatedSavings));
```

Use `null` when the server sent no instructions. Omit the entry if you only have a tool list. The low-level stdio and HTTP inspectors return raw instructions only with `includeInstructions: true`. Keep those inspection objects private.

### Compare in-memory catalogs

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

### Compare saved inspections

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

For multiple profiles, pass a parsed policy and two objects keyed by profile name to `checkProfiles(policy, currentReports, baseReports, true)`. Each value is a complete live report. The final argument enables field changes. Use `renderCheck(result)` for Markdown or `renderProfileBadge(result)` for an SVG when every profile has a budget. See [profile settings](#set-limits-in-tareconfigjson).

### Count a model request in Node.js

`measureTools` works offline, even if your environment contains API keys. To send the tool definitions to a provider, pass `countModel` explicitly.

```ts
const report = await measureTools(tools, {
  tokenizer: "o200k_base",
  budget: 40000,
  countModel: {
    provider: "openai",
    model: "gpt-5.4",
    apiKey: process.env.OPENAI_API_KEY!
  }
});
console.log(report.summary.estimatedTokens.openaiO200k, report.metadata.budgetExceeded);
console.log(report.modelCount?.toolTokens);
```

For Anthropic use `provider: "anthropic"`, a Claude model ID and your Anthropic key. Use `countModelTools(tools, { provider, model, apiKey })` for just the provider measurement. Both calls reject on failure. The older `claudeTokenizerMode: "api"` with `anthropicApiKey` still counts text messages and can fall back to local estimates. See [what each mode sends](#count-a-model-request).

## Claude Code hook

To export catalog measurements at the end of each turn, make `tare-mcp` available on the hook's PATH. Merge this entry into `~/.claude/settings.json` alongside your existing hooks.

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

Set an OTLP base URL in Claude Code's environment. The exporter appends `/v1/logs`. Supply credentials through your secret manager. The exporter and optional token counter reject redirects.

```bash
export OTEL_EXPORTER_OTLP_ENDPOINT="https://otlp.last9.io"
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer <token>"
export TARE_HOOK_BUDGET=40000
```

The hook runs live inspection and counts locally. It can send up to three records.

| Event                               | Severity | When                                        |
| ----------------------------------- | -------- | ------------------------------------------- |
| `mcp.tool_surface`                  | INFO     | Always                                      |
| `mcp.tool_surface.budget_exceeded`  | WARN     | When `TARE_HOOK_BUDGET` is set and exceeded |
| `mcp.tool_surface.overlap_detected` | WARN     | When overlap clusters exist                 |

The surface event includes `tokens_claude`, `tokens_openai_cl100k` and, in 0.9.1, `tokens_openai_o200k`. Hook budgets still use the Claude estimate. Records include the session ID when available. Overlap events include cluster labels. Without an endpoint, the hook skips inspection. Export failures go to stderr and don't block the turn.

### Environment variables

| Variable                      | Required | Default       | Purpose                                     |
| ----------------------------- | -------- | ------------- | ------------------------------------------- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | yes      | —             | Base OTLP URL, e.g. `https://otlp.last9.io` |
| `OTEL_EXPORTER_OTLP_HEADERS`  | no       | —             | Auth headers: `key=value,key=value`         |
| `OTEL_SERVICE_NAME`           | no       | `claude-code` | OTel resource service name                  |
| `TARE_HOOK_BUDGET`            | no       | —             | Token budget for `budget_exceeded` events   |

## Accuracy

### Choose a catalog budget

A catalog is the part of the server you can compare on every commit. Tare sorts JSON keys, uses two-space indentation, and counts each tool and each server's metadata separately. Tool payloads include the server name, transport, name, description, input and output schemas, annotations and metadata when present. Server metadata can include the launch command, arguments or URL host. Instructions and task traffic are excluded.

| `--tokenizer` or policy `tokenizer` | JSON field in `estimatedTokens` | What the number means |
| --- | --- | --- |
| `o200k_base` | `openaiO200k` | Local text count shown by default for OpenAI and used for Codex projections |
| `cl100k_base` or `openai` | `openaiCl100k` | Local text count used by older OpenAI budgets |
| `claude` (default budget) | `claude` | Legacy heuristic, `ceil(cl100k × 1.1)` per payload |

In 0.9.1, plain `tare-mcp` shows both encodings and the Claude estimate together. **Catalog size** counts the text Tare serializes. Using that number to predict a model’s context usage is a heuristic. The **Claude heuristic** adds another assumption by scaling a different tokenizer’s count. `--tokenizer` picks the metric for ranking, thresholds and badges. Pin the Tare version and use the same config, tools and tokenizer on both revisions. Field costs allocate the whole tool count across its parts, so rounding can affect a small field.

[OpenAI's tokenizer map](https://github.com/openai/tiktoken/blob/main/tiktoken/model.py) assigns `o200k_base` to GPT-4o, GPT-4.1 and GPT-5 prefixes and `cl100k_base` to GPT-4 and GPT-3.5 Turbo. Other encodings exist. A prefix match cannot confirm the encoding of every model or Codex session. Local counts measure the serialized text. [Request formatting and tool overhead](https://developers.openai.com/api/docs/guides/token-counting) depend on the model.

There is no validated fixed conversion from cl100k to current Claude models. [Anthropic's older offline tokenizer](https://github.com/anthropics/anthropic-tokenizer-typescript) predates Claude 3. [Anthropic documents tokenizer changes](https://platform.claude.com/docs/en/build-with-claude/token-counting) even between Claude generations. Keep the heuristic for an existing trend line. Use the model endpoint when the distinction matters.

### Count a model request

**0.9.1 is unreleased.** From a built checkout, run these commands in `examples/live-stdio`. Choose one provider and set its key privately. Leaving out `--count-model` keeps token counting local unless you enabled the legacy API mode.

```bash
# OPENAI_API_KEY
node ../../dist/cli.js --strict --count-model openai:gpt-5.4

# ANTHROPIC_API_KEY
node ../../dist/cli.js --strict --count-model anthropic:claude-sonnet-4-6 --json
```

Tare sends “Describe the available tools.” twice to the selected counting endpoint, first alone, then with all tools from the live project. It subtracts `baselineTokens` from `inputTokens`. The difference, `modelCount.toolTokens`, includes the extra request framing. No model response is generated. Tare skips global configs and cached sessions and requires a complete inspection, unique provider-compatible tool names and object input schemas. Errors stop the measurement.

- [OpenAI Responses input tokens](https://developers.openai.com/api/reference/resources/responses/subresources/input_tokens/methods/count/) receives function names, descriptions and `parameters` with `strict: false`. Tare maps `outputSchema` to `output_schema` assuming JSON returned in a string. `modelCount.outputSchemas` records how many it sent. A client returning content arrays may omit those schemas.
- [Anthropic Messages count_tokens](https://platform.claude.com/docs/en/api/messages/count_tokens) receives names, descriptions and `input_schema`. Custom tool definitions omit MCP output schemas. Tare records the number in `modelCount.omittedOutputSchemas`. [Tool prompts](https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview) can add model-dependent overhead. Anthropic describes its count as an estimate and may include system tokens that are free of charge.

These requests exclude server instructions, launch arguments, headers from MCP configs, annotations, tool metadata and results. Review descriptions, schemas, defaults and examples before sending them. `TARE_DISABLE_OPENAI_TOKEN_API=1` or `TARE_DISABLE_ANTHROPIC_TOKEN_API=1` blocks the corresponding provider.

This measures a direct request. [OpenAI tool search](https://developers.openai.com/api/docs/guides/tools-tool-search) and [Claude Code tool search](https://code.claude.com/docs/en/mcp#tool-search-for-mcp-server-authors) can defer definitions. Use [compare-clients](#what-does-the-client-load) to estimate initial context. A saved `diff` shows an advisory `modelChange` only for matching providers, model IDs and counting methods. Pin a model snapshot where available. An alias can change over time. Provider deltas never drive the local catalog check.

**Legacy Claude API mode.** `--claude-tokenizer api` uses `ANTHROPIC_API_KEY` to send each serialized tool and server metadata payload, including command arguments, as a separate user message. It changes the Claude budget metric. `TARE_ANTHROPIC_MODEL` defaults to `claude-sonnet-4-6`. `TARE_CLAUDE_TOKENIZER=local` or `api` overrides the CLI mode. A failed request warns and falls back locally. Check `provenance.claude` for API, mixed or local results. Strict checks reject warnings. Use this mode separately from `--count-model`.

In the [synthetic benchmark](scripts/tokens/README.md), adding two large output schemas grew the local o200k catalog from 355 to 5,039 tokens. GPT-5.4 reported 142 additional input tokens with either catalog. A larger catalog can still pass through a client or model without a corresponding increase in input tokens. Use the local count for a repeatable budget and the provider result to check how a particular request is counted.

## Privacy

Only inspect trusted projects live. Strict mode checks the results and does not sandbox the configured commands. Use HTTPS for remote endpoints and keep credentials in headers, out of URLs and command arguments. Tare omits HTTP error bodies, configured environment values and headers from reports. Names, descriptions, paths, arguments and server errors can still contain private data. Review reports and snapshots before sharing them.

## Upgrading

[0.9.0 release notes](https://github.com/nishantmodak/tare-mcp/releases/tag/v0.9.0) · [Changelog](https://github.com/nishantmodak/tare-mcp/blob/main/CHANGELOG.md) · [Release checklist](https://github.com/nishantmodak/tare-mcp/blob/main/docs/releasing.md)

### Moving from 0.8 or 0.9.0 to 0.9.1

- **Keep your budget.** Existing `claude` and `openai` policies retain their local counts. The Action forces local counting for live inspections. If you relied on `TARE_CLAUDE_TOKENIZER=api` in the Action, run that legacy check separately with the CLI. Saved reports retain their recorded provenance.
- **Switch to o200k.** Regenerate base and head with the same build. Run `explain --strict --json` for a single catalog or `check --live --snapshot base.json` for profiles. Review the new totals before setting limits, then select `--tokenizer o200k_base`, `"tokenizer": "o200k_base"` in a policy or `tokenizer: o200k_base` in the updated Action. Both reports need o200k counts. A missing count fails the comparison. The published 0.9.0 Action cannot select this metric.
- **Reading JSON.** Schema version 1 adds optional `openaiO200k` counts and provenance, `modelCount` and deferred name costs. Keep reading `openaiCl100k` for old dashboards. Re-run `compare-clients` to pick up the new Codex proxy and deferred name estimates.

Try a complete policy in the built checkout. The second run compares the same servers, so each PR delta should be zero.

```bash
cd examples/profiles
node ../../dist/cli.js check --live --config tare.o200k.config.json --snapshot base.json
node ../../dist/cli.js check --live --config tare.o200k.config.json --baseline base.json
```

### Upgrade from 0.8.0

Existing policies and baselines still work. The new report fields are optional. Run a fresh live inspection for client estimates. Older reports lack the instructions and input schemas needed to reconstruct these results.

### Upgrade from 0.7.1

Existing `compare: "true"` workflows and single-report baselines keep their behavior. For independent budgets and PR history, replace `compare` and its profile and limit inputs with `config`. Move those settings into the policy. Keep `live: "true"` for trusted configs. Use `check --snapshot` for a multi-profile baseline. Individual `--json` reports remain valid for `diff`.

### Upgrade from 0.6.0

Existing CLI commands, budgets and Action outputs still work. Upgrade the npm package and pin the Action to the new revision to use the new features.

- **Check existing baselines.** Complete 0.6.0 reports work with `diff`. Recompute your baseline if tools contain literal tokenizer markers such as `<|endoftext|>` or your Node integration passes `_meta` without `metadata`. Both can change the count.
- **Review configs.** Tare skips malformed definitions instead of dropping arguments, environment values or headers. Strict checks also reject duplicate server names, duplicate tools within a server and inconsistent totals.
- **Opt in to explanations.** Run a fresh inspection with `explain` to generate field breakdowns and ranked suggestions. Older reports omit the underlying schemas.

## Measure performance

Saved-report diffs skip loading the live MCP SDK, discovery library and tokenizer. A live check still lists tools on each revision. Within one invocation, Tare reuses up to 4,096 identical local tool measurements and their field breakdowns. API counts and live catalogs are excluded from that cache.

To compare CLI latency from a source checkout, point the benchmark at two installed CLI entry points and the same pair of complete live reports.

```bash
node scripts/bench-diff.mjs old/node_modules/tare-mcp/dist/cli.js new/node_modules/tare-mcp/dist/cli.js base.json head.json
```

It warms up once, alternates execution order across nine pairs, verifies matching summaries and reports median wall time including Node startup and JSON output. Measure server startup and CI setup separately. Smaller definitions alone cannot predict total task cost. Include discovery, tool calls, results, retries and answer quality in an agent evaluation.

## Roadmap

- Replay the same tasks before and after a proposed edit to check tool selection and argument accuracy.
- Compare tokens per successful task across profiles, including retries.

Longer-term ideas include better SSE fallback, more accurate local and API counts for Claude, HTML reports, profile generation and `tare-mcp --fix`.

## License

[MIT](https://github.com/nishantmodak/tare-mcp/blob/main/LICENSE)
