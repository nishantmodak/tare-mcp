import { tokenKey, readCount } from "../tokens/metrics.js";
import { DiffInputError } from "./diffTypes.js";
import type { TareReport } from "../analysis/types.js";
import type { CostChange, DiffTokenizer } from "./diffTypes.js";

type Tool = TareReport["servers"][number]["tools"][number];
type Key = keyof Tool["estimatedTokens"];

export function compatibleCounts(a: TareReport, b: TareReport, tokenizer: DiffTokenizer) {
  const key = tokenKey(tokenizer);
  if (key === "openaiO200k")
    return (
      a.provenance?.openaiO200k === "o200k_base-v1" && b.provenance?.openaiO200k === "o200k_base-v1"
    );
  return !a.provenance || !b.provenance || a.provenance[key] === b.provenance[key];
}

function sections(tool: Tool, key: Key, leaves: boolean) {
  const detail = tool.breakdown!;
  const rows = leaves
    ? detail.sections!
    : Object.entries(detail.fields).map(([field, estimatedTokens]) => ({
        path: "/" + field,
        localWeight: undefined,
        localWeightO200k: undefined,
        estimatedTokens
      }));
  const costs = new Map<string, { value: number; localWeight?: number }>();
  let sum = 0;
  for (const row of rows) {
    const { path, estimatedTokens } = row;
    const localWeight = key === "openaiO200k" ? row.localWeightO200k : row.localWeight;
    const value = readCount(estimatedTokens, key);
    if (!Number.isSafeInteger(value) || value < 0 || costs.has(path) || !path.startsWith("/"))
      throw new DiffInputError("Invalid field attribution.");
    costs.set(path, { value, localWeight });
    sum += value;
  }
  if (sum !== tool.estimatedTokens[key])
    throw new DiffInputError("Field costs do not match the tool estimate.");
  return costs;
}

// Disjoint changes sum to the full delta. Never interpret a truncated legacy top three as a snapshot.
export function costChanges(
  base: TareReport,
  head: TareReport,
  tokenizer: DiffTokenizer,
  explain: boolean
) {
  const key = tokenKey(tokenizer);
  const rows: CostChange[] = [];
  const servers = (report: TareReport) => new Map(report.servers.map((s) => [s.name, s]));
  const before = servers(base),
    after = servers(head);
  for (const server of new Set([...before.keys(), ...after.keys()])) {
    const left = before.get(server),
      right = after.get(server);
    const tools = (s: typeof left) => new Map(s?.tools.map((t) => [t.name, t]));
    const a = tools(left),
      b = tools(right);
    function add(tool: string, path: string, base = 0, head = 0) {
      if (head !== base) rows.push({ server, tool, path, base, head, delta: head - base });
    }
    const overhead = (s: typeof left) =>
      s
        ? readCount(s.estimatedTokens, key) -
          s.tools.reduce((n, t) => n + readCount(t.estimatedTokens, key), 0)
        : 0;
    add("", "/serverMetadata", overhead(left), overhead(right));
    for (const name of new Set([...a.keys(), ...b.keys()])) {
      const x = a.get(name),
        y = b.get(name);
      if (!explain || !x?.breakdown || !y?.breakdown) {
        add(
          name,
          !x ? "added" : !y ? "removed" : "total",
          x ? readCount(x.estimatedTokens, key) : 0,
          y ? readCount(y.estimatedTokens, key) : 0
        );
        continue;
      }
      const leaves = !!(x.breakdown.sections && y.breakdown.sections);
      const l = sections(x, key, leaves),
        r = sections(y, key, leaves);
      // A whole-tool estimate is allocated proportionally. A change to one parameter
      // can move rounding units between other fields with identical local weights.
      let unchangedBase = 0,
        unchangedHead = 0;
      for (const path of new Set([...l.keys(), ...r.keys()])) {
        const prev = l.get(path),
          next = r.get(path);
        if (
          prev &&
          next &&
          prev.localWeight !== undefined &&
          prev.localWeight === next.localWeight
        ) {
          unchangedBase += prev.value;
          unchangedHead += next.value;
        } else add(name, path, prev?.value, next?.value);
      }
      add(name, "allocation", unchangedBase, unchangedHead);
    }
  }
  return rows.sort(
    (a, b) =>
      Number(a.path === "allocation") - Number(b.path === "allocation") ||
      Math.abs(b.delta) - Math.abs(a.delta)
  );
}
