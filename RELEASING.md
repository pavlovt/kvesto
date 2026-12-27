# Releasing Kvesto to npm

Published packages (all in `packages/`, always released together with the same version):

| npm package | Folder |
| --- | --- |
| `kvesto` | `packages/kvesto`: one install, re-exports `@kvesto/core`, plus the `<script>` bundle `dist/kvesto.min.js` |
| `create-kvesto` | `packages/create`: the `npm create kvesto` command |
| `@kvesto/core` | `packages/core` |
| `@kvesto/schema` | `packages/schema` |
| `@kvesto/server` | `packages/server` (also the `kvesto-server` CLI) |
| `@kvesto/editor` | `packages/editor`: Svelte component plus a `standalone` bundle |
| `@kvesto/dashboard` | `packages/dashboard`: Svelte components plus a `standalone` bundle |
| `@kvesto/react` | `packages/react` |
| `@kvesto/svelte` | `packages/svelte` |
| `@kvesto/vue` | `packages/vue` |
| `@kvesto/ui-kits` | `packages/ui-kits`: class maps for Tailwind CSS and shadcn/ui |
| `@kvesto/export` | `packages/export`: Excel export |
| `@kvesto/import` | `packages/import`: XLSForm and spreadsheet import |
| `@kvesto/integrations` | `packages/integrations`: Google Sheets, Slack and automation tools |
| `@kvesto/intercept` | `packages/intercept`: in-app survey targeting |
| `@kvesto/mcp` | `packages/mcp` (also the `kvesto-mcp` CLI) |
| `@kvesto/payments` | `packages/payments`: payment question |
| `@kvesto/scheduling` | `packages/scheduling`: booking question |

The release workflow publishes every folder in `packages/` that is not `private`, so a new package is included without
being listed anywhere. Add it to this table too. The SvelteKit apps in `apps/` are demos around the editor and dashboard
packages; they are private and not published.

## A new package: publish its first version by hand

The workflow publishes with npm trusted publishing, which can only be configured for a package that already exists. If a
release contains a package that npm doesn't have yet, the workflow stops there with `E404 Not Found - PUT`, and the
packages after it are not published. So do this once for each new package, after the version bump is committed and before
the tag is pushed (see the next section):

1. Push `main` without the tag, and wait for CI to pass.
2. Sign in and publish only the new package, from a clean `main`. Its `prepack` script builds it, and pnpm replaces
   `workspace:^` with real versions. Use `--tag next` for a pre-release and `--tag latest` otherwise. npm asks you to
   approve it in the browser.

   ```sh
   npm login
   pnpm install
   pnpm build
   pnpm --filter @kvesto/new-package publish --access public --tag next
   ```

3. On npmjs.com, open the package's **Settings > Trusted publishing > GitHub Actions**: owner `pavlovt`, repository
   `kvesto`, workflow `release.yml`. Then, under **Publishing access**, you can choose to disallow tokens.
4. Push the tag. The workflow skips the version you published and publishes the rest.

npm also makes the first version of a package `latest`, even when it is published with `--tag next`. A package published
by hand has no provenance until its next release from the workflow.

## Every release

In CHANGELOG.md, rename `## Unreleased` to `## [0.2.0] - YYYY-MM-DD` and add a new empty `## Unreleased` above it.
At the bottom, add links for the commits its entries don't link yet and the compare link
(`[0.2.0]: https://github.com/pavlovt/kvesto/compare/v0.1.2...v0.2.0`). Then:

```sh
pnpm release:version 0.2.0
git commit -am "Release v0.2.0"
git tag v0.2.0
git push origin main v0.2.0
```

The tag triggers `.github/workflows/release.yml`: it builds, type-checks and tests, checks that the tag matches the
package versions, and publishes with OIDC (no secrets) and provenance. Versions already on npm are skipped, so a
failed run can be re-run. A pre-release such as `0.2.0-beta.1` is published under the `next` dist-tag.

A tag alone doesn't mean that the version is on npm: check that the run passed (`gh run list --workflow release.yml`). If
it stopped at a new package, do the steps above for that package, then re-run it (`gh run rerun <run-id> --failed`).
New versions can take several minutes to show up on npm after they are accepted, so wait before publishing again.

## Release candidates

A release that gathers more than a few milestones goes out first as `x.y.0-rc.1`, with the same steps and tag
(`v0.5.0-rc.1`). The workflow publishes it under the `next` dist-tag, not `latest`. Use it for about a week of real
use, then publish the final `x.y.0` the same way.
