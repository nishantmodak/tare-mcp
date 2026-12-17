# Releasing tare-mcp

Use this checklist for npm and GitHub Marketplace releases.

## Trusted publisher

The npm package must have a GitHub Actions trusted publisher configured with these exact values:

- Organization or user: `nishantmodak`
- Repository: `tare-mcp`
- Workflow filename: `publish-npm.yml`
- Environment name: empty
- Allowed action: direct publishing with `npm publish`

Only the npm publish job has GitHub OIDC permission. No `NPM_TOKEN` secret is required. For release events, the build first checks that the tag is `v` followed by the version in `package.json`.

## Prepare the release PR

1. Choose the next version. Use `minor` for new features or `patch` for fixes.

   ```bash
   npm version minor --no-git-tag-version
   ```

2. Match `src/version.ts` to `package.json`, update the changelog and check the README commands and Action pins.

3. Run the release checks.

   ```bash
   pnpm test
   pnpm run lint
   pnpm run typecheck
   pnpm run format:check
   pnpm build
   pnpm run test:package
   npm pack --dry-run
   ```

4. `test:package` installs the tarball in a temporary directory, compiles a strict TypeScript consumer and checks saved reports from earlier releases. See the [compatibility fixtures](../scripts/compatibility/README.md) for the expected results. Try the bundled examples, then push the changes to the release PR and confirm both Node jobs pass.

## After merge

1. Tag the reviewed merge commit. Replace the placeholders with the intended version and commit.

   ```bash
   git tag vx.y.z <merge-sha>
   git push origin vx.y.z
   ```

2. Create the GitHub release from that tag. Include the highlights, upgrade notes and tested commands. Enable Marketplace publishing and review both categories. If the release already exists, edit that release to update the listing. Creating the release triggers `.github/workflows/publish-npm.yml`.

3. Verify the publish workflow for the new tag.

   ```bash
   gh run list --workflow publish-npm.yml --limit 1
   gh run watch <run-id> --exit-status
   ```

4. Verify npm and confirm the public Marketplace listing shows the intended version and README.

   ```bash
   npm view tare-mcp version
   npx --yes tare-mcp@latest --version
   ```

## Notes

- npm versions are immutable. If a publish needs a correction, bump to the next patch version.
- The npm package page snapshots `README.md` at publish time. README-only improvements still need a patch release if npm should show them.
- `publish-npm.yml` also supports manual dispatch, but do not run manual dispatch and then create a release for the same version. Creating the release will trigger a second publish attempt for an immutable npm version.
- If a release-triggered publish fails before reaching npm, fix the cause and manually dispatch the workflow once from the tagged commit or an equivalent clean `main` commit.
