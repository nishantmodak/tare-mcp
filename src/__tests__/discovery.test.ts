import { mkdir, realpath, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  discoverConfigs,
  discoverProjectConfigs,
  getDefaultConfigCandidates
} from "../discovery/discoverConfigs.js";
import { tempDir } from "./testUtils.js";

describe("config discovery", () => {
  it("keeps strict discovery inside the project across file and directory symlinks", async () => {
    const tmp = await tempDir();
    try {
      const project = path.join(tmp.path, "project");
      const outside = path.join(tmp.path, "outside");
      await mkdir(project);
      await mkdir(outside);
      await writeFile(path.join(outside, "mcp.json"), "{}");
      await symlink(outside, path.join(project, ".cursor"), "dir");
      await symlink(path.join(outside, "mcp.json"), path.join(project, ".mcp.json"));
      const inside = path.join(project, "config.json");
      await writeFile(inside, "{}");
      await symlink(inside, path.join(project, "mcp.json"));
      const result = await discoverProjectConfigs(project);
      expect(result.paths).toEqual([await realpath(inside)]);
      expect(result.warnings.join(" ")).toContain("outside the project");
      expect((await discoverConfigs(project, tmp.path)).paths).toContain(
        path.join(project, ".mcp.json")
      );
    } finally {
      await tmp.cleanup();
    }
  });

  it("includes expected common locations", () => {
    const cwd = "/repo";
    const home = "/home/alice";
    expect(getDefaultConfigCandidates(cwd, home)).toEqual([
      "/repo/.mcp.json",
      "/repo/mcp.json",
      "/repo/.cursor/mcp.json",
      "/repo/.vscode/mcp.json",
      "/home/alice/.claude.json",
      "/home/alice/.claude/mcp.json",
      "/home/alice/.claude/settings.json",
      "/home/alice/.claude/settings.local.json",
      "/home/alice/Library/Application Support/Claude/claude_desktop_config.json",
      "/home/alice/.config/Claude/claude_desktop_config.json",
      "/home/alice/.config/claude/claude_desktop_config.json",
      "/home/alice/.config/tare/mcp.json"
    ]);
  });

  it("discovers ~/.claude/mcp.json (Claude Code default location)", async () => {
    const home = await tempDir();
    try {
      const claudeDir = path.join(home.path, ".claude");
      await mkdir(claudeDir, { recursive: true });
      await writeFile(path.join(claudeDir, "mcp.json"), "{}");

      const result = await discoverConfigs(home.path, home.path);
      expect(result.paths).toContain(path.join(home.path, ".claude", "mcp.json"));
    } finally {
      await home.cleanup();
    }
  });

  it("discovers ~/.claude.json for Claude Code user-scope servers", async () => {
    const home = await tempDir();
    try {
      await writeFile(path.join(home.path, ".claude.json"), "{}");
      const result = await discoverConfigs(home.path, home.path);
      expect(result.paths).toContain(path.join(home.path, ".claude.json"));
    } finally {
      await home.cleanup();
    }
  });

  it("discovers plugin MCPs via home glob", async () => {
    const home = await tempDir();
    try {
      const pluginDir = path.join(
        home.path,
        ".claude",
        "plugins",
        "marketplaces",
        "my-plugin",
        ".codex-plugin"
      );
      await mkdir(pluginDir, { recursive: true });
      await writeFile(path.join(pluginDir, "mcp.json"), "{}");
      const result = await discoverConfigs(home.path, home.path);
      expect(result.paths).toContain(path.join(pluginDir, "mcp.json"));
    } finally {
      await home.cleanup();
    }
  });

  it("ignores directories at fixed home config paths", async () => {
    const home = await tempDir();
    try {
      const configDirectory = path.join(home.path, ".claude", "mcp.json");
      await mkdir(configDirectory, { recursive: true });

      const result = await discoverConfigs(home.path, home.path);
      expect(result.paths).not.toContain(configDirectory);
    } finally {
      await home.cleanup();
    }
  });

  it("discovers local and home config files", async () => {
    const cwd = await tempDir();
    const home = await tempDir();

    try {
      await writeFile(path.join(cwd.path, ".mcp.json"), "{}");
      const claudeDir = path.join(home.path, ".config", "claude");
      await mkdir(claudeDir, { recursive: true });
      await writeFile(path.join(claudeDir, "claude_desktop_config.json"), "{}");

      const result = await discoverConfigs(cwd.path, home.path);

      expect(result.paths).toContain(path.join(cwd.path, ".mcp.json"));
      expect(result.paths).toContain(
        path.join(home.path, ".config", "claude", "claude_desktop_config.json")
      );
    } finally {
      await cwd.cleanup();
      await home.cleanup();
    }
  });
});
