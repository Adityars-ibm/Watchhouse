# Neon · Start here

**First assignment — 02, read-only live office.** You own the React client. Codex owns the backend in 01. You can deliver the entire client against shared fixtures without waiting for credentials, a running server or a Git remote.

## Copy-ready prompt

> Work in the Watchhouse project. Read NEON_HANDOFF.md, contracts/README.md and openspec/changes/add-live-office/. Implement Neon tasks 1.1 through 1.5 and 2.1 in that order. Start with the pure observer projection and tests. Keep Simulation working offline and add explicit Fixture preview and Live read-only views using the shared office v1 contract. Preserve the pixel office and keyboard roster. Keep real data separate from localStorage and never fall back to demo agents. Use an injected fake transport to test outages and late responses. Stay within the client file boundaries. Run the baseline checks, report evidence and return the changed files with a concise handoff. Leave real endpoint verification and task 1.6 to Codex. Do not provision agents, use credentials, modify provider state or archive the spec.

## Read only what you need

1. [Tasks](openspec/changes/add-live-office/tasks.md), [acceptance scenarios](openspec/changes/add-live-office/specs/live-office/spec.md) and [design](openspec/changes/add-live-office/design.md).
2. [Endpoint and UI semantics](contracts/README.md), [TypeScript types](contracts/office-v1.ts) and [two synthetic snapshots](contracts/fixtures.ts).
3. [Existing screenshot](docs/office.png), [app](src/main.tsx) and [styles](src/style.css). [Product spec](SPEC.md) gives context. The [roadmap](docs/roadmap.md) lists later work.

## Workspace boundary

| Change here | Leave to Codex or keep stable |
| --- | --- |
| New `src/office/` files, integration in `src/main.tsx`, scoped styles in `src/style.css` or the new folder | `server/`, `scripts/`, root configuration, package manifests and shared `contracts/` |
| Top-level `tests/office*.test.mjs`, a brief `docs/neon-delivery.md` and your rows in the 02 checklist | `src/model.ts`, `src/art.ts`, existing tests, other OpenSpec changes, credentials and private files |

The project uses React, TypeScript, Vite, Lucide and a custom canvas floor. A UI rewrite or additional package should not be necessary. If a dependency becomes essential, report the reason and coordinate the manifest change. The receiving workspace may have changed since the handoff. Compare files before integrating.

## First session

1. From the directory containing package.json, use Node 22.15 or newer. Run `npm ci` if dependencies are absent, then `npm test` and `npm run dev -- --host 127.0.0.1`. The starting suite has seven simulator tests. There is no need for a .env file in fixture mode.
2. Start in `src/office/projection.ts` and `tests/office-projection.test.mjs`. Keep this code pure so Node can run it with type stripping. Import the fixture with its explicit .ts extension. At a fixed clock, filter before grouping profiles, compute staleness, derive map positions and preserve individual assignments.
3. Add a source selector. The existing App owns the simulation timer, localStorage, modal state and navigation. Isolate that state from the observer. Stop the simulation clock while viewing another source. Keep the user's pause preference and saved data. The simulator's location and assignment functions infer work from stages, so never use them for real positions.
4. Reuse the existing floor and character drawing via a presentation layer. In Milestone A, live DAM agents will arrive with `room: null` until Watchhouse room mapping lands, so make the unlocated group / live roster a first-class view. Don't turn an unknown location into an assigned desk. Exercise `emptyFixture` and `edgeCasesFixture` from `contracts/fixtures.ts` alongside `fixture` and `recovery`. Provide distinct loading, stale, forbidden, empty, error and reconnect states. Remove simulation-only buttons and handlers from the observer.
5. Connect only the read endpoint through an injectable client. Follow the contract for timeouts, auth failures and poll lifecycle. Test against fake responses. A missing endpoint is expected until package 01 lands.
6. Run the [baseline commands](docs/roadmap.md#verification). Check 390px and 1440px widths, keyboard access and reduced motion. Capture both views with synthetic data. Complete your checklist rows only where evidence exists.

## Acceptance examples

| Exercise | Expected observation |
| --- | --- |
| Open Fixture preview | 3 profiles, 3 runs. Nova appears once with two assignments. Ada has a blocker. Sage has no observed work |
| Select Atlas while inspecting Nova | Only Atlas data remains, including inspector, badges, counts and activity. No Beacon title or stale state leaks |
| Replay recovery | Beacon becomes fresh. No duplicate assignment appears |
| Return an empty array or null room | A genuine empty state or unlocated agent appears. No sample characters are added |
| Break transport, recover, then deny access | Stale data is labeled, recovery replaces it, denial removes all live details |
| Leave Live before a response arrives | Late data is ignored. Simulation resumes with its previous state. No network activity continues from the observer |
| Attempt mutations | No live write controls, provider credentials or browser-side CLI access exist |

## Return to Codex

Use the [delivery note template](docs/roadmap.md#delivery-note-template). Include the patch or changed files with relative paths, two fixture screenshots, test results and any contract question. If time is short, finish task 1.1 with tests first and hand off the next unchecked task. Keep integration, real agent access, new backend dependencies and later features outside this first delivery.
