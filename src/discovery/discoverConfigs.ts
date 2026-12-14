import os from "node:os";
import path from "node:path";
import { stat } from "node:fs/promises";
import fg from "fast-glob";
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

export async function discoverProjectConfigs(cwd = process.cwd()): Promise<DiscoverConfigResult> {
  const paths = await fg(LOCAL_CONFIG_PATTERNS, {
    cwd,
    absolute: true,
    onlyFiles: true,
    dot: true,
    unique: true
  });
  return { paths: paths.sort(), warnings: [] };
}

export async function discoverConfigs(
  cwd = process.cwd(),
  home = os.homedir()
): Promise<DiscoverConfigResult> {
  const project = await discoverProjectConfigs(cwd);
  const homeCandidates = HOME_CONFIG_PATTERNS.map((candidate) => expandHome(candidate, home));
  const homeMatches: string[] = [];

  for (const candidate of homeCandidates) {
    if (await isFile(candidate)) {
      homeMatches.push(candidate);
    }
  }

  const homeGlobMatches = await fg(HOME_GLOB_PATTERNS, {
    cwd: home,
    absolute: true,
    onlyFiles: true,
    dot: true,
    unique: true
  });

  const paths = [...new Set([...project.paths, ...homeMatches, ...homeGlobMatches])].sort();
  return { paths, warnings: project.warnings };
}

async function isFile(candidate: string): Promise<boolean> {
  try {
    return (await stat(candidate)).isFile();
  } catch {
    return false;
  }
}
