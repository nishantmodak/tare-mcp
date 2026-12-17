// Keep this publisher dependency-free. Only the event determines the PR and repo.
// The read-only job's output is untrusted, including its Markdown and identifiers.
const marker = "<!-- tare-mcp:pr-cost:v1 -->";
const labels = new Map([
  ["standard", "Standard"],
  ["readOnly", "Standard + read-only"],
  ["codeMode", "Code mode"],
  ["codeModeReadOnly", "Code mode + read-only"]
]);
const growth = new Map([
  ["--max-token-increase", "token growth"],
  ["--max-token-increase-percent", "token growth (%)"],
  ["--max-tool-increase", "new tools (net)"],
  ["--max-server-increase", "new servers (net)"]
]);
const fmt = (n) => n.toLocaleString("en-US");
function count(n) {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error("Invalid count");
  return n;
}
const signed = (n) => (n > 0 ? "+" : "") + fmt(n);
const safe = (s) => s.replace(/[^a-zA-Z0-9_./~-]/g, "_").slice(0, 150);
function render(raw) {
  if (raw.length > 48000) throw new Error("Oversized report");
  const { tokenizer, profiles } = JSON.parse(raw);
  if (
    !["claude", "openai", "cl100k_base", "o200k_base"].includes(tokenizer) ||
    !Array.isArray(profiles) ||
    profiles[0]?.profile !== "standard" ||
    profiles.length > 4
  )
    throw new Error("Invalid comparison");
  const lines = [
    marker,
    `### tare-mcp · ${tokenizer === "claude" ? "Claude" : tokenizer === "o200k_base" ? "OpenAI o200k" : "OpenAI cl100k"} token estimates`,
    "",
    "| Profile | Tools | Before | After | Change | Budget | Remaining | Check |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |"
  ];
  const seen = new Set(),
    details = [];
  let changed = false;
  for (const p of profiles) {
    const label = labels.get(p.profile);
    if (!label || seen.has(label) || typeof p.failed !== "boolean" || !Array.isArray(p.changes))
      throw new Error("Invalid row");
    seen.add(label);
    const delta = count(p.tokens) - count(p.base);
    const percent = p.base ? ` (${signed(Math.round((delta * 1000) / p.base) / 10)}%)` : "";
    const budget = p.budget === undefined ? undefined : count(p.budget);
    const failures = p.failures === undefined ? [] : p.failures;
    if (
      !Array.isArray(failures) ||
      failures.length > growth.size ||
      p.failed !== ((budget !== undefined && p.tokens > budget) || failures.length > 0)
    )
      throw new Error("Inconsistent check status");
    for (const { flag, actual, allowed } of failures) {
      if (
        !growth.has(flag) ||
        !Number.isFinite(actual) ||
        !Number.isFinite(allowed) ||
        allowed < 0 ||
        actual <= allowed
      )
        throw new Error("Invalid growth limit");
      details.push("", `**${label}** · ${growth.get(flag)} · ${actual} exceeds ${allowed}`);
    }
    changed ||= p.failed || delta !== 0 || p.changes.length > 0;
    lines.push(
      `| ${label} | ${fmt(count(p.tools))} | ${fmt(p.base)} | ${fmt(p.tokens)} | ${signed(delta)}${percent} | ${budget === undefined ? "—" : fmt(budget)} | ${budget === undefined ? "—" : fmt(budget - p.tokens)} | ${p.failed ? "Failed" : "Passed"} |`
    );
    if (p.changes.length) details.push("", `**${label}** · largest changes`, "");
    for (const row of p.changes.slice(0, 5)) {
      const name = [safe(row.server), safe(row.tool)].filter(Boolean).join(".");
      const diff = count(row.head) - count(row.base);
      details.push(
        `- \`${name} ${safe(row.path)}\` · ${fmt(row.base)} → ${fmt(row.head)} (${signed(diff)})`
      );
    }
  }
  return changed
    ? [
        ...lines,
        ...details,
        "",
        "Estimates cover upfront tool definitions and server metadata."
      ].join("\n")
    : null;
}

export async function publish(pr, repo, actor, raw, request) {
  if (
    !pr ||
    pr.head?.repo?.full_name !== repo ||
    pr.base?.repo?.full_name !== repo ||
    [actor, pr.user?.login].includes("dependabot[bot]") ||
    !raw
  )
    return;
  const number = count(pr.number);
  const body = render(raw);
  const path = `issues/${number}/comments`;
  let previous;
  for (let page = 1; !previous; page++) {
    const comments = await request("GET", `${path}?per_page=100&page=${page}`);
    previous = comments.find(
      (c) => c.user?.login === "github-actions[bot]" && c.body?.startsWith(marker)
    );
    if (comments.length < 100) break;
  }
  if (!body && !previous) return;
  const update = body ?? marker + "\nNo remaining MCP token changes.";
  if (previous?.body === update) return;
  const current = await request("GET", `pulls/${number}`);
  if (
    current.state !== "open" ||
    current.head.sha !== pr.head.sha ||
    current.base.sha !== pr.base.sha
  )
    return;
  if (previous) await request("PATCH", `issues/comments/${count(previous.id)}`, update);
  else await request("POST", path, update);
}
