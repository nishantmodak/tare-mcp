import { defineConfig } from "tsup";

export default defineConfig({
  entry: { cli: "src/cli.ts", index: "src/index.ts" },
  format: ["esm"],
  target: "node22",
  banner: { js: "#!/usr/bin/env node" },
  clean: true,
  dts: true,
  splitting: false,
  shims: false
});
