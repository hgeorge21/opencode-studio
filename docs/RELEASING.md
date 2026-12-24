# CI/CD and Release Process

OpenCode Studio uses GitHub Actions for continuous integration, PR-based release preparation, and automated GitHub Releases.

## Continuous Integration (`.github/workflows/ci.yml`)

Triggered on pull requests to `main`, pushes to `main`, and manual `workflow_dispatch`.

Two parallel verification jobs run on `ubuntu-latest`:

1. **Node 22 (`node`)**:
   - Clean install with `npm ci`
   - Verifies workspace package versions and lockfiles are in lockstep (`scripts/release.mjs check-versions`)
   - Runs TypeScript checks (`npm run typecheck`)
   - Runs the server Vitest suite against `node:sqlite` (`npm test`)
   - Builds all workspaces (`npm run build`)
2. **Bun (`bun`)** — mirrors the Linux production runtime:
   - Clean install with `bun install --frozen-lockfile`
   - Verifies workspace version lockstep and validates `deploy/*.sh` syntax (`bash -n`)
   - Runs TypeScript checks across `@opencode-studio/shared`, `@opencode-studio/server`, and `@opencode-studio/web`
   - Runs the server test suite against `bun:sqlite` (`bun test`)
   - Builds the production Web PWA (`bun run --cwd apps/web build`)
   - Packages a CI tarball (`scripts/package-release.mjs`) and runs an end-to-end smoke test (`scripts/verify-release.mjs`) that verifies SHA-256 checksums, extracts the archive, installs production dependencies, boots the control plane, and checks `/api/health`, `/`, `/manifest.webmanifest`, and `/sw.js`.

## Cutting a Release via GitHub Actions (Recommended)

### Step 1: Run **Prepare Release** (`.github/workflows/prepare-release.yml`)

1. Open **GitHub → Actions → Prepare Release → Run workflow** (or run `gh workflow run prepare-release.yml -f bump=patch`).
2. Choose `bump`: `patch`, `minor`, `major`, or `custom` (with an explicit semver such as `0.2.0` or `0.2.0-rc.1`).
3. The workflow automatically:
   - Bumps `package.json`, `packages/shared/package.json`, `apps/server/package.json`, `apps/web/package.json`, `package-lock.json`, and `bun.lock` in lockstep.
   - Verifies the target tag does not already exist.
   - Runs Node 22 and Bun verification checks on the bumped manifests.
   - Commits to branch `release/vX.Y.Z` and opens a **Release PR** (`chore(release): vX.Y.Z`) against `main`.

> **Branch protection note:** GitHub's default `GITHUB_TOKEN` cannot trigger `pull_request` workflows on PRs it opens. If `main` requires `CI` status checks on PRs, add an optional fine-grained PAT repository secret named `RELEASE_PR_TOKEN` (with `Contents: Read & Write` and `Pull requests: Read & Write`), or close and reopen the Release PR once to trigger `CI`.

### Step 2: Merge the Release PR

Merging the `release/vX.Y.Z` PR into `main` automatically triggers **`.github/workflows/release.yml`**, which:

1. **Validates (`validate`)** the merge commit on `main`, semver tag syntax, and lockstep versions.
2. **Tests (`test-node` & `test-bun`)** on the exact immutable merge commit SHA.
3. **Packages & Smoke-Tests (`package`)** `opencode-studio-<tag>.tar.gz`, `SHA256SUMS.txt`, and `build-info.json`, verifying checksums, archive layout, production install, and live HTTP responses (`/api/health`, `/`, `/manifest.webmanifest`, `/sw.js`).
4. **Tags & Publishes (`publish`)** — only after all tests and smoke tests pass — creating tag `vX.Y.Z` on the tested merge commit and publishing the GitHub Release with auto-generated categorized notes (`.github/release.yml`) and attached release assets:
   - `opencode-studio-<tag>.tar.gz`
   - `SHA256SUMS.txt`
   - `build-info.json`

Prerelease tags (e.g. `v0.2.0-rc.1`) are automatically marked as prereleases on GitHub.

## Alternative Release Triggers

`.github/workflows/release.yml` also supports two fallback triggers:

- **Manual publish (`workflow_dispatch`)**: Run **Actions → Release → Run workflow** on `main` (leave `tag` blank to release the current `package.json` version, or specify `vX.Y.Z`).
- **Manual Git tag (`push: tags: ['v*']`)**:
  ```bash
  bun run release:bump patch   # or minor | major | X.Y.Z | X.Y.Z-rc.1
  git add package.json packages/shared/package.json apps/server/package.json apps/web/package.json package-lock.json bun.lock
  git commit -m "chore(release): v0.1.1"
  git push origin main
  git tag -a v0.1.1 -m "Release v0.1.1"
  git push origin v0.1.1
  ```

## Installing from a Release Tarball

Download `opencode-studio-<tag>.tar.gz` and `SHA256SUMS.txt` from the GitHub Release page, then run:

```bash
sha256sum -c SHA256SUMS.txt
tar -xzf opencode-studio-<tag>.tar.gz
cd opencode-studio-<tag>
bun install --frozen-lockfile --production
bun run apps/server/src/index.ts
```

The tarball already includes the pre-built production PWA in `apps/web/dist` and the Linux host templates in `deploy/`.

## Testing Packaging Locally

```bash
bun run --cwd apps/web build
bun run release:check
bun run release:package
bun run release:verify
```
