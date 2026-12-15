# Use only explicit setup scripts from the caller, never shell expressions from policy files.
if [[ -n "$TARE_INPUT_BASE_SETUP" ]]; then
  [[ "$TARE_INPUT_LIVE" == true && "$TARE_INPUT_BASELINE" == auto ]] ||
    fail "base-setup requires live mode and baseline: auto."
  setup=$(realpath "./$TARE_INPUT_BASE_SETUP") || fail "Cannot resolve base-setup."
  [[ -f "$setup" && "$setup" == "$(pwd -P)/"* && "$setup" != *[[:cntrl:]]* ]] ||
    fail "Use a setup file inside working-directory."
fi
if [[ -n "$TARE_INPUT_BASE_DIRECTORY" ]]; then
  [[ -z "$TARE_INPUT_BASELINE" ]] || fail "Choose baseline or base-directory."
  workspace=$(realpath "$GITHUB_WORKSPACE")
  base=$(realpath "$workspace/$TARE_INPUT_BASE_DIRECTORY") || fail "Cannot resolve base-directory."
  [[ -d "$base" && "$base" == "$workspace/"* && ! "$base" -ef . ]] ||
    fail "Use a separate base-directory inside the workspace."
  args+=("--base-directory=$base")
elif [[ "$TARE_INPUT_BASELINE" == auto ]]; then
  [[ "$GITHUB_EVENT_NAME" == pull_request && "$TARE_PR_BASE" =~ ^[0-9a-f]{40}$ ]] ||
    fail "baseline: auto requires a pull_request event."
  git cat-file -e "$TARE_PR_BASE^{commit}" 2>/dev/null ||
    fail "PR base unavailable. Check out with fetch-depth: 0 or prepare base-directory."
  prefix=$(git rev-parse --show-prefix)
  scratch=$(mktemp -d "$RUNNER_TEMP/tare-base.XXXXXX")
  tree="$scratch/base"
  git -c core.hooksPath=/dev/null worktree add --quiet --detach "$tree" "$TARE_PR_BASE"
  trap 'git -c core.hooksPath=/dev/null worktree remove --force "$tree"; rmdir "$scratch"' EXIT
  base=$(realpath "$tree/$prefix") || fail "Working directory missing from PR base."
  root=$(realpath "$tree")
  [[ -d "$base" && ( "$base" == "$root" || "$base" == "$root/"* ) ]] ||
    fail "Invalid base working directory."
  if [[ -n "$TARE_INPUT_BASE_SETUP" ]]; then
    (cd "$base" && bash "$setup")
  fi
  args+=("--base-directory=$base")
elif [[ -n "$TARE_INPUT_BASELINE" ]]; then
  args+=("--baseline=$TARE_INPUT_BASELINE")
fi
