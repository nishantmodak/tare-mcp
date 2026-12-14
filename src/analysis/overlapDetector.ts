import type { AnalyzedTool, OverlapCluster } from "./types.js";

type Signal = OverlapCluster["signals"][number];

type Intent = {
  score: number;
  reason: string;
  label: string;
  verb: VerbBucket;
};

const STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "in",
  "into",
  "is",
  "it",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with"
]);

const INTENT_BUCKETS = {
  search: ["search", "find", "query", "grep", "lookup", "list"],
  read: ["get", "read", "fetch", "retrieve", "show"],
  write: ["write", "create", "update", "edit", "patch", "delete", "remove"],
  file: ["file", "path", "directory", "filesystem", "fs"],
  issue: ["issue", "ticket", "task", "bug"],
  repo: ["repo", "repository", "code", "commit", "pull", "pr", "branch"],
  incident: ["incident", "alert", "page", "pager", "oncall"],
  database: ["sql", "query", "table", "database", "db"]
} as const;

const VERB_BUCKETS = ["search", "read", "write"] as const;
const NOUN_BUCKETS = ["file", "issue", "repo", "incident", "database"] as const;

type VerbBucket = (typeof VERB_BUCKETS)[number];
type NounBucket = (typeof NOUN_BUCKETS)[number];

function splitWords(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_./:-]+/g, " ")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.trim())
    .filter((word) => word.length > 1 && !STOPWORDS.has(word));
}

function toolDocument(tool: AnalyzedTool): string {
  return [
    `${tool.server}.${tool.name}`,
    tool.description ?? "",
    JSON.stringify(tool.inputSchema ?? {})
  ].join("\n");
}

function tokensForTool(tool: AnalyzedTool): string[] {
  return splitWords(toolDocument(tool));
}

function buckets(tokens: string[]): {
  verbs: Set<VerbBucket>;
  nouns: Set<NounBucket>;
} {
  const tokenSet = new Set(tokens);
  const verbs = new Set<VerbBucket>();
  const nouns = new Set<NounBucket>();

  for (const verb of VERB_BUCKETS) {
    if (INTENT_BUCKETS[verb].some((word) => tokenSet.has(word))) {
      verbs.add(verb);
    }
  }

  for (const noun of NOUN_BUCKETS) {
    if (INTENT_BUCKETS[noun].some((word) => tokenSet.has(word))) {
      nouns.add(noun);
    }
  }

  return { verbs, nouns };
}

type Vector = { weights: Map<string, number>; norm: number };

function buildVectors(documents: string[][]): Vector[] {
  // Document frequencies are corpus-wide. Compute them once, then reuse each
  // vector's norm for every cross-server comparison.
  const frequencies = new Map<string, number>();
  const counts = documents.map((tokens) => {
    const terms = new Map<string, number>();
    for (const term of tokens) terms.set(term, (terms.get(term) ?? 0) + 1);
    for (const term of terms.keys()) frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
    return terms;
  });
  return counts.map((terms, index) => {
    const weights = new Map<string, number>();
    for (const [term, count] of terms) {
      const idf = 1 + Math.log(documents.length / (1 + (frequencies.get(term) ?? 0)));
      weights.set(term, (count / documents[index].length) * idf);
    }
    // Preserve the summation order used by existing diff baselines.
    const sorted = new Map([...weights].sort((a, b) => b[1] - a[1]));
    let squared = 0;
    for (const value of sorted.values()) squared += value * value;
    return { weights: sorted, norm: Math.sqrt(squared) };
  });
}

function cosineSimilarity(a: Vector, b: Vector): number {
  if (!a.norm || !b.norm) return 0;
  let dot = 0;
  for (const [term, value] of a.weights) {
    dot += value * (b.weights.get(term) ?? 0);
  }
  return dot / (a.norm * b.norm);
}

function labelFor(verb?: VerbBucket, noun?: NounBucket): string {
  if (verb === "search") {
    return "search intent";
  }

  if (verb === "write" && noun === "issue") {
    return "issue creation";
  }

  if (verb === "write" && noun === "file") {
    return "file write";
  }

  if (verb && noun) {
    return `${noun} ${verb}`;
  }

  return "similar tools";
}

function recommendationFor(label: string, verb?: VerbBucket): string {
  if (label === "search intent") {
    return "Prefer one search surface per workflow.";
  }

  if (verb === "write") {
    return "Disable duplicate write paths unless explicitly needed.";
  }

  return "Create task-specific profiles.";
}

function sharedIntent(
  left: ReturnType<typeof buckets>,
  right: ReturnType<typeof buckets>
): Intent | undefined {
  const common = (verb: VerbBucket) => left.verbs.has(verb) && right.verbs.has(verb);
  if (common("search")) {
    return {
      score: 0.75,
      reason: "tools share a search intent",
      label: "search intent",
      verb: "search"
    };
  }

  const strongVerb = common("write") ? "write" : common("read") ? "read" : undefined;
  const noun = NOUN_BUCKETS.find((n) => left.nouns.has(n) && right.nouns.has(n));
  if (strongVerb && noun) {
    return {
      score: 0.7,
      reason: `tools share ${strongVerb} and ${noun} intent buckets`,
      label: labelFor(strongVerb, noun),
      verb: strongVerb
    };
  }

  return undefined;
}

// Every match from a given left-hand tool ends up in the same component.
// Aggregate that row as we scan. Merging rows in input order preserves the
// first reason, signal order and label tie-breaks without storing every edge.
class Matches {
  readonly signals = new Set<Signal>();
  readonly labels = new Map<string, number>();
  reason?: string;
  maxScore = 0;
  hasWrite = false;

  add(similarity: number, textual: boolean, intent?: Intent): void {
    if (intent) this.signals.add("intent-heuristic");
    if (textual) this.signals.add("tfidf");
    this.reason ??=
      intent?.reason ?? `tool definitions have TF-IDF cosine similarity ${similarity.toFixed(2)}`;
    this.maxScore = Math.max(this.maxScore, similarity, intent?.score ?? 0);
    this.hasWrite ||= intent?.verb === "write";
    const label = intent?.label ?? "similar tools";
    this.labels.set(label, (this.labels.get(label) ?? 0) + 1);
  }

  merge(row: Matches): void {
    for (const signal of row.signals) this.signals.add(signal);
    for (const [label, count] of row.labels) {
      this.labels.set(label, (this.labels.get(label) ?? 0) + count);
    }
    this.reason ??= row.reason;
    this.maxScore = Math.max(this.maxScore, row.maxScore);
    this.hasWrite ||= row.hasWrite;
  }
}

function root(parents: number[], index: number): number {
  while (parents[index] !== index) {
    parents[index] = parents[parents[index]];
    index = parents[index];
  }
  return index;
}

export class OverlapDetector {
  constructor(private readonly threshold = 0.42) {}

  detect(tools: AnalyzedTool[]): OverlapCluster[] {
    if (tools.length < 2 || tools.every((tool) => tool.server === tools[0].server)) return [];

    const tokenized = tools.map(tokensForTool);
    const bucketed = tokenized.map(buckets);
    const vectors = buildVectors(tokenized);
    const parents = tools.map((_, index) => index);
    const rows = tools.map(() => new Matches());

    for (let left = 0; left < tools.length; left += 1) {
      for (let right = left + 1; right < tools.length; right += 1) {
        if (tools[left].server === tools[right].server) continue;
        const similarity = cosineSimilarity(vectors[left], vectors[right]);
        const intent = sharedIntent(bucketed[left], bucketed[right]);
        const textual = similarity >= this.threshold;
        if (!textual && !intent) continue;
        rows[left].add(similarity, textual, intent);
        const a = root(parents, left);
        const b = root(parents, right);
        if (a !== b) parents[b] = a;
      }
    }

    const groups = new Map<number, { members: AnalyzedTool[]; matches: Matches }>();
    for (const [index, tool] of tools.entries()) {
      const key = root(parents, index);
      let group = groups.get(key);
      if (!group) {
        group = { members: [], matches: new Matches() };
        groups.set(key, group);
      }
      group.members.push(tool);
      group.matches.merge(rows[index]);
    }

    return [...groups.values()]
      .filter((group) => group.members.length > 1)
      .map(({ members, matches }) => {
        const label = [...matches.labels].sort((a, b) => b[1] - a[1])[0][0];
        return {
          label,
          score: Number(matches.maxScore.toFixed(2)),
          reason: matches.reason!,
          signals: [...matches.signals],
          tools: members
            .sort((a, b) => `${a.server}.${a.name}`.localeCompare(`${b.server}.${b.name}`))
            .map(({ server, name, description, estimatedTokens }) => ({
              server,
              name,
              description,
              estimatedTokens: { ...estimatedTokens }
            })),
          recommendation: recommendationFor(label, matches.hasWrite ? "write" : undefined)
        } satisfies OverlapCluster;
      })
      .sort((a, b) => b.score - a.score || b.tools.length - a.tools.length)
      .slice(0, 10);
  }
}
