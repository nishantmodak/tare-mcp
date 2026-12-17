import { tokenizers } from "./tokens/metrics.js";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { profiles, type ProfileInputs } from "./analysis/compare.js";

const count = z.number().int().nonnegative();
export const regressionSchema = z.strictObject({
  maxTokenIncrease: count.optional(),
  maxTokenIncreasePercent: z.number().nonnegative().optional(),
  maxToolIncrease: count.optional(),
  maxServerIncrease: count.optional()
});
const profileSchema = z.strictObject({
  config: z.string().regex(/\S/),
  budget: count.optional(),
  regression: regressionSchema.optional()
});
export const configSchema = z.strictObject({
  $schema: z.string().optional(),
  tokenizer: z.enum(tokenizers).optional(),
  budget: count.optional(),
  regression: regressionSchema.optional(),
  profiles: z.strictObject({
    standard: profileSchema,
    readOnly: profileSchema.optional(),
    codeMode: profileSchema.optional(),
    codeModeReadOnly: profileSchema.optional()
  })
});
export type TareConfig = z.infer<typeof configSchema>;

export async function projectFile(root: string, file: string) {
  if (path.isAbsolute(file) || /[\p{Cc}]/u.test(file))
    throw new Error("Expected a relative project file.");
  const target = await realpath(path.resolve(root, file));
  const relative = path.relative(root, target);
  if (
    relative.startsWith(".." + path.sep) ||
    relative === ".." ||
    path.isAbsolute(relative) ||
    /[\p{Cc}]/u.test(target) ||
    !(await stat(target)).isFile()
  ) {
    throw new Error("Expected a file inside the project.");
  }
  return target;
}

export async function loadConfig(file: string) {
  let source: unknown;
  try {
    const resolved = await projectFile(await realpath("."), file);
    source = JSON.parse(await readFile(resolved, "utf8"));
  } catch {
    throw new Error("Expected a readable JSON configuration inside the working directory.");
  }
  const parsed = configSchema.safeParse(source);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`Invalid tare config at ${issue.path.join(".") || "root"} (${issue.code}).`);
  }
  return parsed.data;
}

// Resolve all paths before the first server starts.
export async function profileFiles(config: TareConfig, directory: string) {
  const root = await realpath(directory);
  const result: Partial<ProfileInputs<string>> = {};
  for (const profile of profiles) {
    const spec = config.profiles[profile];
    if (!spec) continue;
    try {
      result[profile] = await projectFile(root, spec.config);
    } catch {
      throw new Error(`Expected a readable ${profile} file inside the working directory.`);
    }
  }
  return result as ProfileInputs<string>;
}
