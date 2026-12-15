# MCP profiles and budgets

[README](../README.md) · [Compare](#compare-profiles) · [Policy](#set-limits-in-tareconfigjson) · [PR workflow](github-action.md#publish-one-comment-per-pull-request)

`compare` answers “How much smaller is Code Mode than standard?” `check` answers “How much did Code Mode grow in this PR, and is it still within budget?”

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

From the repository root, run `pnpm install --frozen-lockfile` and `pnpm build` first. No credentials are needed. The [sample server](../examples/profiles/server.mjs) implements catalog listing only. Its flags are specific to this example.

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

### Reading the comparison

- Use `--strict` for live configs or saved live reports. Raw snapshots and programmatic reports cannot pass this check.
- Use `--budget 40000` to check every supplied profile, including standard. Equality passes. Select `--tokenizer openai` for cl100k or omit it for Claude.
- Use `--json` for a comparison with `passed` and `profiles[]`. Each row includes the profile, tool count, tokens, signed delta and percentage relative to standard, budget result and any failure reason. Negative values mean a reduction. Keep the original reports for `tare-mcp diff`.

Every server must return tools. Warnings, duplicate tools, partial inspections and inconsistent reports fail the comparison. An incomplete row has no token total. When the standard measurement is incomplete, Tare suppresses deltas from standard. A budget failure still shows the measurement.

Use the [GitHub Action](github-action.md#compare-profiles-in-github-actions) to run this comparison in CI or [`compareProfiles`](node.md#compare-in-memory-catalogs) in Node.js.

## Check a policy

### Try the four-profile example

From the repository root after `pnpm install --frozen-lockfile` and `pnpm build`, run the bundled stdio servers. No credentials are needed.

```bash
cd examples/profiles
node ../../dist/cli.js check --live --explain --snapshot before.json
# Edit a tool description in server.mjs, then compare.
node ../../dist/cli.js check --live --explain --baseline before.json --badge profiles.svg
```

The first command records a baseline. The second highlights up to five changes per profile. See [field attribution](cli.md#field-attribution) for the meaning of `allocation`. Add `--json` to see all changes. A snapshot contains full reports, which can include descriptions, command arguments and local paths. Use a new private `.json` file each time and keep it out of source control.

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

### Compare two checkouts

Run from the head checkout. Build each server in its own directory first.

```bash
npx tare-mcp check --live --base-directory ../base-checkout --explain
```

For example, suppose the current standard catalog costs 535 tokens, read-only costs 346, and the previous read-only catalog cost 330. The read-only row shows `delta: -189` compared with standard, `revisionDelta: 16` compared with its own baseline, and `headroom: 54` under a 400-token budget.

Use [`baseline: auto`](github-action.md#publish-one-comment-per-pull-request) in GitHub Actions to create a temporary base checkout.

## Upgrade from 0.7.1

Existing `compare: "true"` workflows and single-report baselines keep their behavior. For independent budgets and PR history, replace `compare` and its profile and limit inputs with `config`. Move those settings into the policy. Keep `live: "true"` for trusted configs. Use `check --snapshot` for a multi-profile baseline. Individual `--json` reports remain valid for `diff`.

## Upgrade from 0.6.0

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
