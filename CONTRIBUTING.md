[Version française](CONTRIBUTING.fr.md)

# Contributing to Trafficity

Thank you for your interest in Trafficity. Participation follows the [code of conduct](CODE_OF_CONDUCT.md). You can write in English or French.

## Run the project

You need Node.js 22 and npm.

```sh
npm install
npm run dev
```

Open http://localhost:5173. To build the production version: `npm run build`.

## Check your change

Before opening a PR, run:

```sh
npm run verifier
```

It checks the types, the lint rules and the WebAssembly kernel, then runs the tests that your change can reach. It compares your branch with `origin/main`: run `git fetch origin` first. In a fork, bring its `main` up to date.

GitHub runs the whole suite on every PR, including `src/accessibility.test.ts`, which goes through the application with the keyboard and checks it with axe. To run that one yourself after a change to the interface, you need Google Chrome: `npx vitest run src/accessibility.test.ts`.

A change to the engine (`src/engine/`) keeps `src/engine/engine*.test.ts` green.

## Model rule

Every assumption of the model is visible and editable in the interface. A default value (speed, capacity, signal cycle length, share of each mode, and so on) appears in the assumptions panel and in the report, and the user can change it. A value hidden in the code will not be accepted as is.

When OpenStreetMap lacks the information, the default value follows the Quebec Highway Safety Code.

The application's interface is in French: new interface text is written in French.

## Visual system

Text sizes, colours and button levels are listed in [`DESIGN.md`](DESIGN.md). A new screen uses these values only; `npx vitest run docs` checks it.

## Life of a PR

1. An idea starts in the [Discussions, Ideas category](https://github.com/adryserage/Trafficity/discussions/categories/ideas). Once the maintainers accept it, it becomes an issue, then a PR. A small fix can come straight as a PR.
2. Fork the repository, work on a branch and open a PR against `main`.
3. Sign the contributor licence agreement once. A bot (CLA Assistant) asks for it on your first PR, and the text is in [`CLA.md`](CLA.md). Without a signature, the PR cannot be merged.
4. A maintainer reviews the PR and may ask for changes.
5. If the PR is accepted and its check is green, a maintainer merges it into `main`. The change ships with the next version.

## Publish a version (maintainers)

1. In a PR, run `npm version X.Y.Z --no-git-tag-version`, add the version to `CHANGELOG.md` and `CHANGELOG.fr.md`, then merge it.
2. Tag the merged commit: `git fetch origin && git tag vX.Y.Z origin/main && git push origin vX.Y.Z`.
3. Build the installers: `gh workflow run windows.yml --ref vX.Y.Z`. The run leaves a draft release with the signed Windows, Linux and macOS builds, the notes taken from both changelogs, and the SHA-256 checksums. Nothing is public yet.
4. Read the draft and try its installers. Then publish it: `gh release edit vX.Y.Z --draft=false --latest`. Installed applications offer the update from that moment.

## Your signature data

CLA Assistant keeps the agreement signatures, with your GitHub username. The service is hosted in Europe. The repository holds no register of signatures.

## Licence

A contribution is published under the project licence, [AGPL-3.0-only](LICENSE), and under the terms of the contributor licence agreement. The data sources and third-party components are described in [`NOTICE`](NOTICE).

Community data, in [`data/communaute/`](data/communaute/README.md), is published under the ODbL 1.0 licence, like OpenStreetMap. A proposed count enters it through a pull request once its source, date and method are verified; the format is described in [`data/communaute/README.md`](data/communaute/README.md).
