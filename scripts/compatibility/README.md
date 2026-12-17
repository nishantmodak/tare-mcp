# Released package compatibility

From the repository root, run `pnpm build` and `pnpm run test:package`. The check installs the local tarball into a temporary project using npm, with install scripts disabled. It uses the project's TypeScript compiler and Node types. A cold npm cache requires network access for dependencies. The example server runs locally without credentials.

`consumer.mts` imports the installed package by name. It checks the runtime and type exports from 0.9.0 and exercises a subset of their signatures. It also runs the installed CLI against the bundled stdio example, saved reports and an unsupported report version. The Action test in `src/__tests__/actionCompare.test.ts` reuses the same files and checks the public comment data.

## Why the numbers differ

The short server had a 115-token tool and 44 tokens of server metadata. The longer version has a 129-token tool and 40 tokens of metadata. The four-token difference comes from passing `--short` to the server.

- The catalog grew from 159 to 169 estimated Claude tokens, exactly at the configured budget and growth limit.
- Deleting just the repeated sentence would save 14 tokens on the longer tool.
- The offline diff exits with status 1 at a nine-token growth limit and still prints JSON. An unsupported report schema makes `diff` exit with status 2 and report the error on stderr.

## Reproducing the fixtures

Keep these historical inputs independent of the code under test. To reproduce them, run the following in an empty temporary directory with Node.js 22.12 or later.

```bash
npm install --no-save --ignore-scripts old@npm:tare-mcp@0.8.0 new@npm:tare-mcp@0.9.0
cd node_modules/new/examples/client-context
node ../../dist/cli.js explain --strict --client all --json > 0.9.0.report.json
node -e 'const fs = require("node:fs"), c = require("./.mcp.json"); c.mcpServers.issues.args.push("--short"); fs.writeFileSync(".mcp.json", JSON.stringify(c))'
node ../../../old/dist/cli.js explain --strict --json > short.json
echo '{"profiles":{"standard":{"config":"short.json"}}}' > tare.config.json
node ../../../old/dist/cli.js check --config tare.config.json --snapshot 0.8.0.snapshot.json
```

In both reports, replace `generatedAt` with `2000-01-01T00:00:00.000Z` and `servers[0].sourceConfigPath` with `.mcp.json`. In the snapshot the report is under `reports.standard`. Format the two files as indented JSON. The policy in this directory is for replay and uses the longer report as its input.
