# CLI reference

[README](../README.md) · [Profiles and budgets](profiles.md) · [GitHub Actions](github-action.md) · [Node.js](node.md)

Use Node.js 22.12 or later. Run `npx tare-mcp` for a one-off inspection, `npm install --save-dev tare-mcp` for a project, or `npm install --global tare-mcp` to put the command on your PATH.

| Command | What it reads |
| --- | --- |
| `tare-mcp` | Discovered project and personal configs, plus cached Claude connectors |
| `tare-mcp explain` | The same inputs, with a per-tool breakdown |
| `tare-mcp diff before.json after.json` | Two saved reports, offline |
| `tare-mcp compare` | Named reports or complete `tools/list` results. Add `--live` for MCP configs |
| `tare-mcp check` | `tare.config.json` and the reports it names. Add `--live` for MCP configs |
| `tare-mcp hook` | Claude Code hook input and discovered servers, with OTLP export enabled |

Run `npx tare-mcp --help` for shared flags or `npx tare-mcp diff --help` for command-specific options.

## Config discovery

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

## Hosted MCP servers

Tare supports stdio and Streamable HTTP. Legacy SSE endpoints fall back to an incomplete inspection. For a hosted server, put the endpoint and header template in `.mcp.json`.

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

To try HTTP locally, run `pnpm install --frozen-lockfile` and `pnpm build` at the repository root. In [examples/live-streamable-http](../examples/live-streamable-http), start `node server.mjs`. From the same directory in a second terminal, run `node ../../dist/cli.js --strict`. See also the [stdio config](../examples/stdio.mcp.json) and [hosted config](../examples/streamable-http.mcp.json).

## Explain tool costs

```bash
npx tare-mcp explain --strict --top 10
npx tare-mcp explain --strict --tokenizer openai
npx tare-mcp explain --strict --json > report.json
```

Use a qualified `server.tool` name instead of `--top` to display a single tool. Both filters affect display only. Budgets and badges still cover the entire inspection. With `--json`, omit both filters to get all the tools.

The report includes per-server and per-tool estimates, warnings, overlap clusters and recommendations. Explained reports add `breakdown.fields`, up to three `breakdown.schemaContributors` per tool and the full list of `breakdown.sections` used in diffs. The three largest sections are already included in the field totals.

Tare suggests at most one edit per tool. It considers descriptions, metadata and the three largest schema sections, skipping candidates under 32 estimated tokens. The number next to a suggestion is the section's **current cost**. To measure savings, make the edit and run a diff. Test that the tool still behaves as intended.

## PR regression checks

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
- `--tokenizer openai` selects cl100k for the comparison. `--json` preserves full paths and the complete change list. Use `--base` and `--head` instead of positional arguments if you prefer.
- `diff` exits with 0 on success, 1 on a threshold failure and 2 for invalid reports or diff arguments. Omit `--strict` for reports from `measureTools()`.
- `diff` takes two inspection reports. A [multi-profile snapshot](profiles.md#try-the-four-profile-example) belongs to `check --baseline`.

### Field attribution

A path such as `/inputSchema/properties/query/description` is a JSON Pointer into the tool definition. MCP doesn't supply source line numbers.

Tare uses local token weights to allocate each whole-tool estimate across fields. If a field’s weight stays the same but its allocated share moves, Tare groups that movement into an `allocation` row after the changed fields. This keeps the totals consistent without pointing at untouched fields. Equal-weight text edits can be invisible to a token diff.

Deep schemas stop splitting at depth 32. Enum values, defaults and examples stay grouped. New and removed tools appear as whole tools. Server overhead has its own `/serverMetadata` row. Use `--json` to preserve full paths and unsanitized identifiers in `changes[]`.

### Reading older reports

Version 0.8 adds `schemaVersion: 1` and requires counting provenance on versioned inspection reports. The reported method reflects the counter used. A disabled or unavailable Claude API produces a local estimate. A run that combines API counts with local estimates is marked `mixed`. Strict checks reject fallback warnings. Live configured checks also record the Git revision when available. Strict diffs reject known incompatible counting methods. Older reports remain readable. Without detailed `breakdown.sections` on both sides, Tare falls back to common top-level fields or whole tools and warns about partial attribution.

## Strict checks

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

## Accuracy

The default Claude estimate is the cl100k count multiplied by 1.1 and rounded up per payload. Tare counts a normalized representation of each tool plus server metadata. Model formatting can differ. Neither estimate includes runtime discovery, generated code, tool results, retries or server instructions.

Choose which estimate to display and enforce with `--tokenizer claude` or `--tokenizer openai`. `--claude-tokenizer api` changes how Tare obtains the Claude count.

That mode requires `ANTHROPIC_API_KEY`. It sends tool definitions and server metadata, including command arguments, to Anthropic's `POST /v1/messages/count_tokens` endpoint. Offline profile comparison always stays local.

The CLI reads these settings from the environment. An explicit `TARE_CLAUDE_TOKENIZER` takes precedence over the flag.

| Variable                           | Values         | Default             | Description                                     |
| ---------------------------------- | -------------- | ------------------- | ----------------------------------------------- |
| `ANTHROPIC_API_KEY`                | string         | —                   | Required for `--claude-tokenizer api`           |
| `TARE_CLAUDE_TOKENIZER`            | `local`, `api` | `local`             | Override `--claude-tokenizer` via env           |
| `TARE_ANTHROPIC_MODEL`             | model ID       | `claude-sonnet-4-6` | Model used for API-backed token counting        |
| `TARE_DISABLE_ANTHROPIC_TOKEN_API` | `1`            | unset               | Disable API-backed counting even when requested |

Field weighting stays local even with the API enabled. If the API is unavailable, Tare warns and falls back to a local estimate. Strict checks fail on the warning.

## Privacy

Only inspect trusted projects live. Strict mode checks the results and does not sandbox the configured commands. Use HTTPS for remote endpoints and keep credentials in headers, out of URLs and command arguments. Tare omits HTTP error bodies, configured environment values and headers from reports. Names, descriptions, paths, arguments and server errors can still contain private data. Review reports and snapshots before sharing them.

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

Records include the session ID when available. Overlap events include cluster labels. Without an endpoint, the hook skips inspection. Export failures go to stderr and don't block the turn.

### Environment variables

| Variable                      | Required | Default       | Purpose                                     |
| ----------------------------- | -------- | ------------- | ------------------------------------------- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | yes      | —             | Base OTLP URL, e.g. `https://otlp.last9.io` |
| `OTEL_EXPORTER_OTLP_HEADERS`  | no       | —             | Auth headers: `key=value,key=value`         |
| `OTEL_SERVICE_NAME`           | no       | `claude-code` | OTel resource service name                  |
| `TARE_HOOK_BUDGET`            | no       | —             | Token budget for `budget_exceeded` events   |
