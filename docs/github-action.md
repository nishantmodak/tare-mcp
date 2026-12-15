# GitHub Actions

[README](../README.md) · [PR comments](#publish-one-comment-per-pull-request) · [Inputs](#action-inputs) · [Outputs](#action-outputs) · [Troubleshooting](#troubleshooting)

| What you want to check | Action inputs | What Tare reads |
| --- | --- | --- |
| Total cost of one project | `budget` | Live project configs |
| Several modes against one cap | `compare: "true"` and profile paths | Saved live reports, or MCP configs with `live: "true"` |
| Each mode against its own cap or PR base | `config: tare.config.json` | Files named in [the policy](profiles.md#set-limits-in-tareconfigjson) |

The Action always uses strict checks. Live inspection can run commands from either revision and contact hosted servers. Use a trusted checkout and keep credentials out of untrusted jobs. A read-only GitHub token doesn't isolate a process from other files or secrets on the runner.

## Check one project

Save the following workflow as `.github/workflows/tare.yml`. Run it from the project directory that contains your MCP config. Add any project-specific install or build steps before the check. Use a runner with Bash, Node.js 22.12+ and npm registry access.

The [composite Action](https://github.com/nishantmodak/tare-mcp/blob/v0.8.0/action.yml) installs locked dependencies in its own directory and uses the CLI from the same Git revision. Pin the Action to a reviewed commit for production.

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

A total of exactly 40,000 passes. Incomplete inspections fail even when the visible tools fit. See [strict checks](cli.md#strict-checks) for details.

## Compare profiles in GitHub Actions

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

**Saved reports are the default.** Comparison reads only the named files and starts no MCP servers. Strict mode checks report completeness and consistency. It cannot verify who produced the reports or whether they reflect the current commit. For a required CI check, generate them in a trusted job for the revision under test. For raw `tools/list` snapshots, use the [offline CLI](profiles.md#compare-saved-catalogs-offline) without `--strict`.

**For trusted live configs**, add `live: "true"` under `with` and point each file at an MCP config. This can run commands and contact endpoints. Use a trusted checkout and keep secrets away from untrusted pull requests. To try the [four-profile example](https://github.com/nishantmodak/tare-mcp/tree/v0.8.0/examples/profiles) in this repository, set `working-directory: examples/profiles` and `live: "true"` with the filenames above.

Each row in the job summary shows the change from standard. All profiles share the budget in this mode. For separate limits, switch to `config` and move the profile paths and limits into the policy file.

## Publish one comment per pull request

Use this workflow instead of the single-project example. Start with a [policy](profiles.md#set-limits-in-tareconfigjson) and a config file for each profile in both checkouts. Run live checks only on trusted code. If your profiles point to saved reports, omit `live` and make sure both revisions contain complete, freshly generated reports.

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

Pin both Actions to the same reviewed commit for production. Install or build the current server before the check.

### Choose a baseline

- **Automatic checkout.** `baseline: auto` compares the PR head with the PR base SHA in a temporary Git worktree. Fetch full history so the base is available. If the base needs a build, set `base-setup: prepare-base.sh`. Tare reads that trusted Bash file from the current revision and runs it in the corresponding base directory.
- **Prepared checkout.** Replace `baseline: auto` with `base-directory: path/to/prepared/base` relative to the workspace.
- **[Saved snapshot](profiles.md#try-the-four-profile-example).** Put its relative path in `baseline` and omit `base-setup`.

### Keep write access separate

Protect the policy and workflow files with code review so a PR cannot silently raise its own limits. The second job needs no checkout. It uses only bounded counts, sanitized identifiers and paths from the first job. These names can still be sensitive. Omit `comment` and the entire `publish` job to keep results in the job summary. Never execute pull request code with a write token or use `pull_request_target` to run live checks.

The publisher updates one bot comment and skips identical updates. An unchanged, passing PR gets no comment. A lower budget can still fail at zero growth. A passing revert clears the old result.

Forks, Dependabot, closed PRs, stale runs and incomplete checks skip publishing. If a previous comment is still visible, check the latest job summary. It also shows the result when write permission is missing.

The `!cancelled()` condition lets the publisher report a budget failure. Keep the nonempty data check so a failed inspection can't overwrite a previous result.

## Action inputs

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
| `tokenizer` | Policy or `claude` | Overrides the policy. Use `openai` for cl100k estimates |
| `timeout` | `5000` | Milliseconds allowed per live server |
| `badge` | Unset | Output path ending in `.svg`. Requires a budget for each profile. Unavailable with `compare` |
| `baseline` | Unset | Inspection JSON, or a snapshot path or `auto` for configured checks |
| `max-token-increase-percent` | Unset | Allowed percentage growth against an inspection baseline |
| `max-token-increase` | Unset | Allowed increase in estimated tokens |
| `max-tool-increase` | Unset | Allowed increase in total tool count |
| `max-server-increase` | Unset | Allowed increase in total server count |
| `max-overlap-increase` | Unset | Allowed number of new overlap clusters |

For a single-project growth check, [prepare a reviewed baseline](cli.md#pr-regression-checks) and add these inputs under `with`. A value of `0` rejects any increase.

```yaml
baseline: .tare/baseline.json
max-token-increase: 1000
max-tool-increase: 5
max-server-increase: 0
max-overlap-increase: 0
```

With `config`, set all budgets and growth limits in the policy. `max-overlap-increase` is only available for single-project diffs. `compare` accepts a shared budget and does not support a baseline.

## Action outputs

The Action writes a GitHub job summary. The output examples assume the step has `id: tare`. In the PR workflow above, use `steps.measure.outputs` instead. In inspection mode with `explain: "true"`, the summary and logs include up to three suggestions with sanitized server names, tool names and schema paths, even when the budget fails. Leave it off for sensitive catalogs. Treat the full JSON as private because it can include descriptions, arguments, paths and other config details.

| Output | Value |
| --- | --- |
| `${{ steps.tare.outputs.tokens }}` | Selected estimate, or the standard profile's estimate for comparisons and configured checks. Omitted if any inspection is incomplete |
| `${{ steps.tare.outputs.comment-data }}` | Bounded JSON for the publisher when requested on a complete configured check |
| `${{ steps.tare.outputs.report }}` | Absolute path on this runner to the inspection, comparison or configured check JSON. Only comparisons and configured checks contain `profiles[]` |

## Token budget badge

This badge measures the [two-tool stdio example](../examples/live-stdio) against a 40,000-token budget.

[![tare-mcp example token budget](../examples/live-stdio/tare-budget.svg)](../examples/live-stdio)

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

## Troubleshooting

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

To reproduce a failure, run `npx --yes tare-mcp@0.8.0 --strict --budget 40000` from the same project directory. For a [two-tool example](https://github.com/nishantmodak/tare-mcp/tree/v0.8.0/examples/live-stdio) without credentials, run these commands in a fresh directory.

```bash
npm install --no-save --ignore-scripts tare-mcp@0.8.0
cd node_modules/tare-mcp/examples/live-stdio
node ../../dist/cli.js --strict --budget 40000
```
