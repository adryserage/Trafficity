# Trafficity

Read [`CONTRIBUTING.md`](CONTRIBUTING.md) first: setup, model rule, visual system, life of a PR.

## Desktop builds

Build the desktop application (Tauri) on GitHub Actions, not on the workstation. Pick the workflow for the platform:

```sh
gh workflow run linux.yml --ref <branch>
gh workflow run windows.yml --ref <branch>
gh workflow run macos.yml --ref <branch>
```

PRs do not run these builds. macOS minutes cost ten times the Linux ones.

## Checks

Before opening a PR:

```sh
git fetch origin && npm run verifier
```

It runs only the tests the change can reach, or every unit test when `package.json` or `vite.config.ts` changed. `verification.yml` runs the whole suite on every PR and is required to merge: do not run the whole suite on the workstation, and do not rerun checks on a commit GitHub has already passed.

## Publishing

Tag `vX.Y.Z` on `main`, then `gh workflow run windows.yml --ref vX.Y.Z`. That run builds all three platforms and leaves a complete draft release. Check the draft, then ask for the maintainer's agreement. Only with it: `gh release edit vX.Y.Z --draft=false --latest`. The version PR that comes first is described in [`CONTRIBUTING.md`](CONTRIBUTING.md#publish-a-version-maintainers).
