import os from "node:os";
import path from "node:path";
import { realpath, stat } from "node:fs/promises";
import { expandHome } from "../utils/fs.js";

const LOCAL_CONFIG_PATTERNS = [".mcp.json", "mcp.json", ".cursor/mcp.json", ".vscode/mcp.json"];

const HOME_CONFIG_PATTERNS = [
  "~/.claude.json",
  "~/.claude/mcp.json",
  "~/.claude/settings.json",
  "~/.claude/settings.local.json",
  "~/Library/Application Support/Claude/claude_desktop_config.json",
  "~/.config/Claude/claude_desktop_config.json",
  "~/.config/claude/claude_desktop_config.json",
  "~/.config/tare/mcp.json"
];

// Glob patterns relative to home for directories that expand dynamically.
const HOME_GLOB_PATTERNS = [
  ".claude/plugins/marketplaces/*/.codex-plugin/mcp.json",
  ".cursor/extensions/*/mcp.json"
];

export function getDefaultConfigCandidates(cwd = process.cwd(), home = os.homedir()): string[] {
  return [
    ...LOCAL_CONFIG_PATTERNS.map((candidate) => path.resolve(cwd, candidate)),
    ...HOME_CONFIG_PATTERNS.map((candidate) => expandHome(candidate, home))
  ];
}

export type DiscoverConfigResult = {
  paths: string[];
  warnings: string[];
};

async function localConfigs(cwd: string): Promise<string[]> {
  const { default: fg } = await import("fast-glob");
  const paths = await fg(LOCAL_CONFIG_PATTERNS, {
    cwd,
    absolute: true,
    onlyFiles: true,
    dot: true,
    unique: true
  });
  return paths.sort();
}

// Strict discovery is project-only, even for a symlinked .cursor directory.
// Resolve the actual filename before reading it. Keep regular discovery permissive.
export async function discoverProjectConfigs(cwd = process.cwd()): Promise<DiscoverConfigResult> {
  const root = await realpath(cwd);
  const paths = new Set<string>();
  const warnings: string[] = [];
  for (const candidate of await localConfigs(root)) {
    const target = await realpath(candidate);
    const relative = path.relative(root, target);
    if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
      warnings.push(
        `${path.relative(root, candidate)} resolves outside the project and was skipped.`
      );
      continue;
    }
    paths.add(target);
  }
  return { paths: [...paths], warnings };
}

export async function discoverConfigs(
  cwd = process.cwd(),
  home = os.homedir()
): Promise<DiscoverConfigResult> {
  const project = await localConfigs(cwd);
  const homeCandidates = HOME_CONFIG_PATTERNS.map((candidate) => expandHome(candidate, home));
  const homeMatches: string[] = [];

  for (const candidate of homeCandidates) {
    if (await isFile(candidate)) {
      homeMatches.push(candidate);
    }
  }

  const { default: fg } = await import("fast-glob");
  const homeGlobMatches = await fg(HOME_GLOB_PATTERNS, {
    cwd: home,
    absolute: true,
    onlyFiles: true,
    dot: true,
    unique: true
  });

  const paths = [...new Set([...project, ...homeMatches, ...homeGlobMatches])].sort();
  return { paths, warnings: [] };
}

async function isFile(candidate: string): Promise<boolean> {
  try {
    return (await stat(candidate)).isFile();
  } catch {
    return false;
  }
}
