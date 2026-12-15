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
  [[ "$target" != *[[:cntrl:]]* && "$target" == "$root/"* && -f "$target" && "$target" -ef "$file" ]] ||
    fail "The $name profile must be a file inside working-directory."
  args+=("--$name=$target")
}

tsx=("$GITHUB_ACTION_PATH/node_modules/.bin/tsx" --tsconfig "$GITHUB_ACTION_PATH/tsconfig.json")
cli=("${tsx[@]}" "$GITHUB_ACTION_PATH/src/cli.ts")
args=(--strict --json "--timeout=$TARE_INPUT_TIMEOUT_MS")
if [[ -n "$TARE_INPUT_TOKENIZER" ]]; then args+=("--tokenizer=$TARE_INPUT_TOKENIZER"); fi
if [[ -n "$TARE_INPUT_BUDGET" ]]; then args+=("--budget=$TARE_INPUT_BUDGET"); fi
limits=()
if [[ -n "$TARE_INPUT_MAX_PERCENT" ]]; then limits+=("--max-token-increase-percent=$TARE_INPUT_MAX_PERCENT"); fi
if [[ -n "$TARE_INPUT_MAX_TOKENS" ]]; then limits+=("--max-token-increase=$TARE_INPUT_MAX_TOKENS"); fi
if [[ -n "$TARE_INPUT_MAX_TOOLS" ]]; then limits+=("--max-tool-increase=$TARE_INPUT_MAX_TOOLS"); fi
if [[ -n "$TARE_INPUT_MAX_SERVERS" ]]; then limits+=("--max-server-increase=$TARE_INPUT_MAX_SERVERS"); fi
if [[ -n "$TARE_INPUT_MAX_OVERLAPS" ]]; then limits+=("--max-overlap-increase=$TARE_INPUT_MAX_OVERLAPS"); fi

variants="$TARE_INPUT_READ_ONLY$TARE_INPUT_CODE_MODE$TARE_INPUT_CODE_MODE_READ_ONLY"
case "${TARE_INPUT_COMMENT:-false}" in
  true) [[ -n "$TARE_INPUT_CONFIG" && -n "$TARE_INPUT_BASELINE$TARE_INPUT_BASE_DIRECTORY" ]] ||
    fail "comment requires config and a baseline." ;;
  false) ;;
  *) fail "comment must be true or false." ;;
esac

if [[ -n "$TARE_INPUT_CONFIG" ]]; then
  [[ "$TARE_INPUT_COMPARE" == false && -z "$TARE_INPUT_STANDARD$variants$TARE_INPUT_BUDGET" && ${#limits[@]} -eq 0 ]] ||
    fail "Set profiles, budgets and regression limits in config."
  args=(check "--config=$TARE_INPUT_CONFIG" "${args[@]}")
  case "$TARE_INPUT_LIVE" in
    true) args+=(--live) ;;
    false) ;;
    *) fail "live must be true or false." ;;
  esac
  case "$TARE_INPUT_EXPLAIN" in
    true) args+=(--explain) ;;
    false) ;;
    *) fail "explain must be true or false." ;;
  esac
  if [[ -n "$TARE_INPUT_BADGE" ]]; then args+=("--badge=$TARE_INPUT_BADGE"); fi
  source "$GITHUB_ACTION_PATH/.github/baseline.sh"
  summary=("${tsx[@]}" "$GITHUB_ACTION_PATH/src/reporters/actionCheck.ts")
elif [[ -n "$TARE_INPUT_BASE_DIRECTORY$TARE_INPUT_BASE_SETUP" ]]; then
  fail "base-directory and base-setup require config."
else
  case "$TARE_INPUT_COMPARE" in
    true)
      [[ "$TARE_INPUT_EXPLAIN" == false && -z "$TARE_INPUT_BADGE$TARE_INPUT_BASELINE" && ${#limits[@]} -eq 0 ]] ||
        fail "Comparison cannot use explain, badge, baseline or regression limits."
      [[ -n "$TARE_INPUT_STANDARD" && -n "$variants" ]] ||
        fail "Comparison requires standard and at least one of read-only, code-mode or code-mode-read-only."
      args=(compare "${args[@]}")
      case "$TARE_INPUT_LIVE" in
        true) args+=(--live) ;;
        false) ;;
        *) fail "live must be true or false." ;;
      esac
      root=$(pwd -P)
      add_profile standard "$TARE_INPUT_STANDARD"
      add_profile read-only "$TARE_INPUT_READ_ONLY"
      add_profile code-mode "$TARE_INPUT_CODE_MODE"
      add_profile code-mode-read-only "$TARE_INPUT_CODE_MODE_READ_ONLY"
      summary=("${tsx[@]}" "$GITHUB_ACTION_PATH/src/reporters/actionComparison.ts")
      ;;
    false)
      [[ "$TARE_INPUT_LIVE" == false && -z "$TARE_INPUT_STANDARD$variants" ]] ||
        fail "Profile inputs and live require compare: true."
      [[ -n "$TARE_INPUT_BASELINE" || ${#limits[@]} -eq 0 ]] || fail "Regression limits require a baseline."
      case "$TARE_INPUT_EXPLAIN" in
        true) args=(explain "${args[@]}") ;;
        false) ;;
        *) fail "explain must be true or false." ;;
      esac
      if [[ -n "$TARE_INPUT_BADGE" ]]; then args+=("--badge=$TARE_INPUT_BADGE"); fi
      summary=(node "$GITHUB_ACTION_PATH/src/reporters/actionSummary.mjs")
      ;;
    *) fail "compare must be true or false." ;;
  esac
fi

report_dir=$(mktemp -d "$RUNNER_TEMP/tare.XXXXXX")
report="$report_dir/report.json"
result=0
"${cli[@]}" "${args[@]}" > "$report" || result=$?
[[ -s "$report" ]] || fail "tare-mcp did not produce a report."
echo "report=$report" >> "$GITHUB_OUTPUT"
"${summary[@]}" "$report"
if [[ "$result" != 0 ]]; then exit "$result"; fi
if [[ -z "$TARE_INPUT_CONFIG" && -n "$TARE_INPUT_BASELINE" ]]; then
  "${cli[@]}" diff --strict "--base=$TARE_INPUT_BASELINE" "--head=$report" "--tokenizer=${TARE_INPUT_TOKENIZER:-claude}" "${limits[@]}"
fi
