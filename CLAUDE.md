# Trafficity

Road traffic study software for Quebec: a React and TypeScript web app, also packaged for desktop with Tauri 2. The project conventions are in `CONTRIBUTING.md` and the visual values in `DESIGN.md`. Read them before changing code or the interface.

## Commands

- Install: `npm ci` (Node.js 22).
- Run: `npm run dev`, then http://localhost:5173.
- Check a change: `npx tsc -b`, `npx oxlint`, `npx vitest run src services/osm-proxy docs`. `src/accessibility.test.ts` needs Google Chrome.
- After a change in `engine-wasm/`: `npm run build:wasm` (needs Rust: without `cargo` it keeps the old file), then commit `src/engine/kernelWasm.ts`. CI rebuilds it and fails on a difference.

## Desktop builds

Never build the desktop app on the development server. It is built on GitHub Actions:

```sh
gh workflow run linux.yml --ref <branch>   # or windows.yml, macos.yml
```

## Structure

- `src/engine/`: the traffic model. `src/sim/` and `src/workers/` run it outside the interface thread.
- `src/state/`: application state. `src/ui/`: interface.
- `engine-wasm/`: the Rust kernel compiled to WebAssembly.
- `src-tauri/`: the desktop shell.
- `services/osm-proxy/`: the OpenStreetMap and GTFS proxy.
- `site/`: the presentation site. `docs/wiki/`: the Wiki pages, checked by tests.

## Rules

- Every assumption of the model is visible and editable in the interface and appears in the report. Never hide a value in the code.
- Interface text is in French. Documents are in English with a French version next to them (`<name>.fr.md`, or a `fr-` page with a French name in `docs/wiki/`): change both. This file has no French version.
- `package.json` holds the only declaration of the version.

## Publish a version

With the maintainer's agreement only. Tag `vX.Y.Z` on `main`, then run `gh workflow run windows.yml --ref vX.Y.Z`. The full steps are in `CONTRIBUTING.md`, under "Publish a version".
