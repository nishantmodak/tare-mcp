# Changelog

All notable changes to `tare-mcp` are documented in this file.

## Unreleased

### 0.9.1

- Show `o200k_base` as the local OpenAI count and Codex proxy. Choose it for budgets, profiles, badges, Action checks and diffs with `tokenizer: o200k_base`. Existing `openai` budgets keep cl100k. Existing `claude` budgets keep the local heuristic. The Action now forces local counting on live inspections.
- Add optional `openaiO200k` totals and provenance to version 1 reports. Regenerate both sides of a comparison before enabling o200k limits. Deferred estimates now include the Codex namespace name or Claude Code tool names.
- Use `--count-model openai:MODEL` or `--count-model anthropic:MODEL` to send tool definitions for a separate, advisory provider measurement. Review the payload and credentials guidance in the README. The older Anthropic text-message counter remains available.
- Add synthetic catalog and tool-result benchmarks, a reference check against tiktoken and installed-package compatibility tests for 0.8 and 0.9.0.

## [0.9.0]

### Added

- Run `tare-mcp compare-clients --strict` to see how much of a server's instructions and tool definitions Codex CLI and Claude Code could load at startup. Compare direct and deferred loading, check the first line Codex previews and find text beyond Claude Code's limits. Use `explain --client all` to include the tool breakdown.
- `explain` now shows guidance repeated in a tool description and its input fields. Tare keeps the tool description, edits a copy of the schema and recounts the tool locally. Check the retained text is visible and test the change before editing the server.
- Try the bundled `examples/client-context` server without credentials. In Node.js, pass `clientOptions` and `serverInstructions` to `measureTools`.

### Compatibility and privacy

- Budgets, badges and diffs still measure the catalog. The new estimates use Codex CLI 0.177.4 and Claude Code 2.1.296 as reference versions. Actual task usage requires a trace. Older reports load without the optional fields.
- Server instructions stay out of reports and API token counting. Explained JSON can contain excerpts from descriptions. CI terminal output hides the excerpts and the Action summary reports only aggregate savings.

## [0.8.0]

### Added

- Check per-profile token budgets, remaining tokens and absolute or percentage growth with `tare-mcp check`. The package includes a JSON Schema, a four-profile example and a multi-profile SVG badge.
- Run `tare-mcp diff --explain --markdown` on explained reports to see tool and schema field changes with before and after estimates. JSON includes the full list. Changes to allocated shares on fields with unchanged local weights appear separately.
- Compare a PR with its base checkout or a saved snapshot. Publish one optional comment from a separate job with no checkout. The measurement job needs only read access. The comment reports failed budgets even when token counts stay flat.
- Use `checkProfiles` and Markdown renderers from Node.js. `compareProfiles` accepts individual budgets.

### Compatibility and performance

- Existing single-report inspections and `compare` workflows continue to work. Versioned reports include the actual counting methods, including local fallbacks and mixed API runs. Regenerate both sides with `explain` for nested fields. Older reports fall back to the available detail.
- Offline report diffs load the tokenizer and live SDK only when needed. Live comparisons reuse identical local tool estimates and explanations within a run. Every configured server is still inspected.

## [0.7.1] - 2026-12-14

### Added

- Compare standard, read-only and code mode profiles directly in the GitHub Action. Set `compare: "true"` for saved live reports or add `live: "true"` for trusted MCP configs. The job summary shows tool counts, token deltas and per-profile budget results. Existing inspection and baseline workflows keep their defaults.

### Changed

- Live comparisons skip overlap analysis and recommendations. Regular inspections still compute both.
- JSON comparisons omit server progress messages and use profile labels for saved input errors. The Action prefixes its input variables with `TARE_INPUT_` to avoid overriding workflow variables used in MCP headers.

## [0.7.0] - 2026-12-14

### Added

- Add `tare-mcp explain` and `measureTools(tools, { explain: true })` to attribute each tool's estimated tokens to fields and highlight its largest schema sections. Breakdowns reconcile to the full tool estimate.
- Compare standard and code mode profiles with full or read-only access using `tare-mcp compare` and `compareProfiles()`. Use saved catalogs or reports offline, or opt into trusted live configs with `--live`.
- Rank suggested edits by current field cost in explained reports. Enable `explain: "true"` in the GitHub Action to include up to three suggestions and their tool names and paths in the job summary.
- Ship a four-profile stdio example and exercise it in CI. Existing 0.6.0 baselines remain usable.

### Performance

- Skip overlap analysis for single-server catalogs. Compute document frequencies once and aggregate cross-server matches incrementally to avoid stack overflow on large catalogs.

### Security

- Skip malformed configurations before launching commands. Strict project discovery rejects symlinks outside the working directory.
- Omit HTTP error bodies from reports and reject redirects for token counting and OTLP export. Limit OpenID Connect permissions to the npm publish job.

### Fixed

- Include MCP `_meta` in Node.js estimates for consistency with live and saved catalogs. Refresh affected programmatic baselines.
- Reject incomplete or inconsistent reports in strict CI checks. Stop pagination on repeated cursors and reject malformed snapshots in profile comparisons.
- Count literal tokenizer markers in descriptions as ordinary text. Regenerate baselines for affected catalogs. Tokenizer fallbacks trigger a warning.
- Distinguish dotted server and tool names when tracking overlap regressions. Rank budget offenders and schema sections by the selected tokenizer. Keep control characters and malformed JSON excerpts out of displayed report details.

## [0.6.0] - 2026-12-13

### Added

- Add `--strict` to inspect project configs only and reject incomplete live inspections in both analysis and diffs.
- Add a composite GitHub Action for strict budget and baseline checks with a job summary.
- Generate self-contained SVG token budget badges with `--badge <path>` and `--budget`.

### Fixed

- Warn about malformed server maps even when a second map is valid. Keep malformed JSON excerpts out of warnings.
- Discard partial stderr lines when a server stops exactly at the 64 KiB capture limit.

## [0.5.0] - 2026-12-06

### Changed

- **Breaking**: Require Node.js `>=22.12.0` (Node 20 reached EOL in April 2026) and target `node22` in builds.
- Update runtime and dev dependencies (`@modelcontextprotocol/sdk`, `zod`, `commander`, `gpt-tokenizer`, `vitest`, `vite`, `tsup`, `eslint`, `typescript-eslint`, `prettier`, `tsx`, `@types/node`), resolving all known audit advisories.
- Modernize CI to test on Node 22 and 24 with `typecheck` and `format:check`, and add Dependabot configuration.

### Fixed

- Align `tare-mcp diff` change ordering with the selected tokenizer.
- Cap buffered `stderr` output in the stdio MCP inspector at 64 KiB while discarding incomplete trailing lines so secret redaction cannot be bypassed across truncation boundaries.
- Add timeout and payload size safeguards when reading `tare-mcp hook` payloads from stdin.
- Remove stale `v0.1` wording from the CLI unsupported-transport warning.

## [0.4.0] - 2026-09-04

### Added

- Add the `tare-mcp hook` command for emitting Claude Code MCP tool-surface telemetry over OTLP/HTTP JSON.
- Discover cached Claude hosted connectors and Claude Code plugin MCP configurations.
- Include session identifiers, budget checks, and overlap events in hook telemetry.

### Fixed

- Prefer enabled MCP server definitions when duplicate names appear across configuration sources.
- Discover Claude Code user-scope configurations and ignore directory-shaped configuration paths.
- Limit stdio MCP server environments to configured variables instead of forwarding host secrets.
- Use the correct `cl100k` tokenizer and recover from transient Anthropic token API failures.
- Restore two-tool overlap detection and preserve write intent in overlap recommendations.
- Keep budget metadata, diff recommendations, and change ordering aligned with the selected tokenizer.
- Include cached hosted connectors in hook telemetry and encode OTLP `int64` values as decimal strings.
- Reject malformed and non-positive `TARE_HOOK_BUDGET` values.

[0.8.0]: https://github.com/nishantmodak/tare-mcp/compare/v0.7.1...v0.8.0
[0.7.1]: https://github.com/nishantmodak/tare-mcp/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/nishantmodak/tare-mcp/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/nishantmodak/tare-mcp/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/nishantmodak/tare-mcp/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/nishantmodak/tare-mcp/compare/v0.3.0...v0.4.0
