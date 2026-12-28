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
npx tsc -b
npx oxlint
npx vitest run src services/osm-proxy docs
```

`verification.yml` runs them on every PR.

## Publishing

Only with the maintainer's agreement: tag `vX.Y.Z` on `main`, then `gh workflow run windows.yml --ref vX.Y.Z`. That run builds and publishes all three platforms. The version PR that comes first is described in [`CONTRIBUTING.md`](CONTRIBUTING.md#publish-a-version-maintainers).
