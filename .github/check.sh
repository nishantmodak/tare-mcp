#!/usr/bin/env bash
set -eo pipefail

fail() { echo "::error::$1" >&2; exit 1; }

# Resolve every requested path before any live server starts. Keep filenames
# out of runner commands and pass them as single --flag=value arguments.
add_profile() {
  local name="$1" file="$2" target
  [[ -n "$file" ]] || return 0
  [[ "$file" != /* && "$file" != *[[:cntrl:]]* ]] || fail "Invalid $name profile path."
  target=$(realpath "./$file" 2>/dev/null) || fail "Cannot resolve the $name profile."
  [[ "$target" == "$root/"* && -f "$target" && "$target" -ef "$file" ]] ||
    fail "The $name profile must be a file inside working-directory."
  args+=("--$name=$target")
}

tsx=("$GITHUB_ACTION_PATH/node_modules/.bin/tsx" --tsconfig "$GITHUB_ACTION_PATH/tsconfig.json")
cli=("${tsx[@]}" "$GITHUB_ACTION_PATH/src/cli.ts")
args=(--strict --json "--timeout=$TIMEOUT_MS" "--tokenizer=$TOKENIZER")
if [[ -n "$BUDGET" ]]; then args+=("--budget=$BUDGET"); fi
limits=()
if [[ -n "$MAX_TOKENS" ]]; then limits+=("--max-token-increase=$MAX_TOKENS"); fi
if [[ -n "$MAX_TOOLS" ]]; then limits+=("--max-tool-increase=$MAX_TOOLS"); fi
if [[ -n "$MAX_SERVERS" ]]; then limits+=("--max-server-increase=$MAX_SERVERS"); fi
if [[ -n "$MAX_OVERLAPS" ]]; then limits+=("--max-overlap-increase=$MAX_OVERLAPS"); fi

case "$COMPARE" in
  true)
    [[ "$EXPLAIN" == false && -z "$BADGE$BASELINE" && ${#limits[@]} -eq 0 ]] ||
      fail "Comparison cannot use explain, badge, baseline or regression limits."
    [[ -n "$STANDARD" && -n "$READ_ONLY$CODE_MODE$CODE_MODE_READ_ONLY" ]] ||
      fail "Comparison requires standard and at least one of read-only, code-mode or code-mode-read-only."
    args=(compare "${args[@]}")
    case "$LIVE" in
      true) args+=(--live) ;;
      false) ;;
      *) fail "live must be true or false." ;;
    esac
    root=$(pwd -P)
    add_profile standard "$STANDARD"
    add_profile read-only "$READ_ONLY"
    add_profile code-mode "$CODE_MODE"
    add_profile code-mode-read-only "$CODE_MODE_READ_ONLY"
    summary=("${tsx[@]}" "$GITHUB_ACTION_PATH/src/reporters/actionComparison.ts")
    ;;
  false)
    [[ "$LIVE" == false && -z "$STANDARD$READ_ONLY$CODE_MODE$CODE_MODE_READ_ONLY" ]] ||
      fail "Profile inputs and live require compare: true."
    [[ -n "$BASELINE" || ${#limits[@]} -eq 0 ]] || fail "Regression limits require a baseline."
    case "$EXPLAIN" in
      true) args=(explain "${args[@]}") ;;
      false) ;;
      *) fail "explain must be true or false." ;;
    esac
    if [[ -n "$BADGE" ]]; then args+=("--badge=$BADGE"); fi
    summary=(node "$GITHUB_ACTION_PATH/src/reporters/actionSummary.mjs")
    ;;
  *) fail "compare must be true or false." ;;
esac

report_dir=$(mktemp -d "$RUNNER_TEMP/tare.XXXXXX")
report="$report_dir/report.json"
result=0
"${cli[@]}" "${args[@]}" > "$report" || result=$?
[[ -s "$report" ]] || fail "tare-mcp did not produce a report."
echo "report=$report" >> "$GITHUB_OUTPUT"
"${summary[@]}" "$report"
if [[ "$result" != 0 ]]; then exit "$result"; fi
if [[ -n "$BASELINE" ]]; then
  "${cli[@]}" diff --strict "--base=$BASELINE" "--head=$report" "--tokenizer=$TOKENIZER" "${limits[@]}"
fi
