# Contributing to StackAtlas

Thank you for helping improve StackAtlas! The app is a local-first React + TypeScript + Vite control plane, so you can run, test, and build the app locally without external services or API keys.

## Prerequisites

- **Node.js** `>= 22.12.0` (`package.json` sets the minimum and `.nvmrc` selects Node 22)
- **npm** (uses the committed `package-lock.json`)

## Quickstart

```bash
git clone https://github.com/brunnojob/stackatlas.git
cd stackatlas
npm ci
npm run dev
```

Open the local URL printed by Vite. Workspace resources are stored locally in IndexedDB via Dexie.

## Verification Before Opening a PR

```bash
npm test          # runs node:test suites via tsx across src/ and tests/
npm run typecheck # runs tsc --noEmit
npm run build     # runs typecheck + vite build (PWA + assets)
```

Keep PRs focused, include unit tests for logic changes, and avoid unrelated churn.

## Repository Layout

| Path | Responsibility |
| --- | --- |
| `src/model.ts` | Core resource types, schemas, validation, and constants |
| `src/storage.ts` | Dexie/IndexedDB persistence and backup/restore helpers |
| `src/Topology.tsx` | Interactive `@xyflow/react` architecture canvas |
| `src/layout.ts` | Auto-layout, node positions, and grid snapping |
| `src/infrastructureImport.ts` | Importers (Docker Compose, Dockerfile, Terraform, `package.json`, etc.) |
| `src/InfrastructurePreview.tsx` | Preview & confirmation UI for imported stacks |
| `src/CommandPalette.tsx`, `src/commandPaletteLogic.ts` | Keyboard command palette (`Cmd/Ctrl+K`) |
| `src/topologyExport.ts`, `src/topologyHtml.ts` | SVG, PNG, Mermaid, and self-contained HTML exports |
| `src/i18n.ts` | Localized UI strings |
| `bin/cli.js` | Local `stackatlas` CLI server (`doctor`, `--port`, `--host`, `--export-json`) |
| `scripts/gen-large-stack.js` | Synthetic 100-node / 140-link workspace generator for canvas stress testing |
| `tests/` | Unit tests run via `npm test` |

## Recipe: Adding a New Importer

1. Add a pure parser function in `src/infrastructureImport.ts` that returns node specifications (`NodeSpec[]`) or a detection result (`Detected`), following an existing parser (no DOM/IndexedDB calls inside the parser).
2. Route file input in `readInfrastructureFile` and, if supported, pasted input in `parsePastedInfrastructure`, both in the same module. The shared preview in `src/InfrastructurePreview.tsx` already renders node specifications. Add any new UI strings to `src/i18n.ts`.
3. Add unit tests in `tests/infrastructureImport.test.ts` covering valid input, empty/malformed input, and edge cases.
4. Run `npm test && npm run build`.

## Recipe: Adding or Updating a Resource / Node Category

1. Update the type/label definitions in `src/model.ts`.
2. Add or update its icon/color/rendering metadata in `src/ui.tsx` and `src/Topology.tsx`.
3. Check export helpers (`src/topologyExport.ts`, `src/topologyHtml.ts`) and command palette items (`src/CommandPalette.tsx`) so the new type works consistently across search, canvas, and exports.
4. Run `npm test && npm run build` and verify in `npm run dev`.

## Submitting a Pull Request

1. Branch from `main` using a descriptive name (e.g. `feat/...`, `fix/...`, `docs/...`).
2. Push the branch to your fork and open a PR against `brunnojob/stackatlas` on `main`.
3. Reference the issue in your PR description (`Fixes #<issue-number>`).
4. List the exact verification commands you ran and their results.
