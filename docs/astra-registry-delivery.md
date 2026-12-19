# Watchhouse Registry · Astra delivery

Package 03 [task 1.3](../openspec/changes/add-team-registry/tasks.md) is complete. The Registry opens from the office header in **Fixture preview**. Switch to **Live registry** to use the same-origin registry service with an existing owner session.

This delivery covers the browser UI and synthetic integration checks. Joint task 2.1 remains open for authenticated pairing with Neon. Only row 1.3 was changed by Astra. No OpenSpec change was archived.

## Implementation

- `src/main.tsx` adds the Registry entry in each office mode and suspends simulation timers while the Registry is open. `src/style.css` contains the responsive Registry styles.
- `src/registry/Registry.tsx` and `Editors.tsx` manage staged projects, shared profiles, discovered DAM agents, bindings, reviewer evaluation and read-only retirement history. New projects start at autonomy level 0. Shadow reviewers require separate owner approval, evaluation evidence, missed defects and false positives.
- `src/registry/Comparison.tsx` displays classification labels, before and after values, violations, and side-by-side policy previews. Choose a profile to compare its bindings. The four layers are role, personality, preset and assignment flavour. The preview includes pinned versions, actions, evidence, limits, skills and the rendered summary.
- `src/registry/validation.ts` checks snapshot source, nested v1 records, reference-only credentials, plans, proposals and apply results. `src/registry/client.ts` implements all five routes with injectable fetch. Each live write includes the expected revision and an idempotency key. Edits invalidate prior approval. The client rejects stale plan revisions and treats a returned 422 diff as blocked.
- `src/registry/fixtures.ts` supports offline edits and fixture replay. `server/mock-registry.ts` is an optional, in-memory loopback demo. Neither performs real dispatch, grants, database writes or provider discovery. `tests/registry-ui.test.mjs` contains the pure and injected transport tests.
- The screenshots in `docs/astra-registry-screenshots/`, this note and the task checklist complete the evidence. Astra added no package dependencies.

The UI accepts provider references such as `dam://conn/atlas-observer`. It rejects extra credential fields, token-like input and inline credential payloads. Registry data stays in memory. Switching sources discards pending work and starts a new view. Denied access clears live records. Live failures never select fixtures automatically.

The optional office password prompt was omitted. The signed-off office client reports 401 and 403 as a single denied state, and its files were kept unchanged. No owner secrets, DAM CLI calls or live provider access were used for this work.

## Verification

| Command | Result |
| --- | --- |
| `npm test` | 64 passed, 0 failed. The suite included 39 Milestone A tests, 12 Registry UI tests and 13 Registry backend tests. Loopback permissions were enabled for the HTTP tests. |
| `npm run build` | Passed TypeScript and the Vite production build. |
| `npx --no-install tsc --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution bundler --allowImportingTsExtensions contracts/*.ts server/mock-registry.ts` | Passed. |
| `openspec validate --all --strict --no-interactive` | 10 passed, 0 failed. |

Chrome checks used reduced motion at 390 × 844 and 1440 × 990. All six fixture pages had zero horizontal overflow. Keyboard checks covered opening Registry, Tab to the scenario selector, native select typeahead, Enter to edit and Escape to restore focus. The reduced-motion check confirmed zero button transition duration. No API requests occurred during fixture use, and browser storage was unchanged across fixture and mock-backed live checks.

## Fixture evidence

| Scenario | Mobile | Desktop | What to verify |
| --- | --- | --- | --- |
| Registry | [390 px](astra-registry-screenshots/registry-390.png) | [1440 px](astra-registry-screenshots/registry-1440.png) | Ada has separate Atlas and Beacon bindings. Payments evidence applies to Atlas. |
| Tightened posture | [390 px](astra-registry-screenshots/tightened-390.png) | [1440 px](astra-registry-screenshots/tightened-1440.png) | Atlas moves to v1.3.0 with a $3 cap and ledger diff. Beacon stays at v1.0.0 and $8. Apply is enabled. |
| Rejected escalation | [390 px](astra-registry-screenshots/rejected-390.png) | [1440 px](astra-registry-screenshots/rejected-1440.png) | The merge action and $25 cap trigger violations. Apply stays disabled. |
| Missing isolation | [390 px](astra-registry-screenshots/isolation-390.png) | [1440 px](astra-registry-screenshots/isolation-1440.png) | The proposed Beacon binding lacks verified isolation. The diff shows the blocked proposal without inventing a profile. |
| Unchanged reapply | [390 px](astra-registry-screenshots/unchanged-390.png) | [1440 px](astra-registry-screenshots/unchanged-1440.png) | Revision 3 remains unchanged and Apply is disabled. |
| Retired binding | [390 px](astra-registry-screenshots/retired-390.png) | [1440 px](astra-registry-screenshots/retired-1440.png) | History shows the retained ID, pinned revision, retirement reason and time. |
| New binding | [390 px](astra-registry-screenshots/editor-390.png) | [1440 px](astra-registry-screenshots/editor-1440.png) | The discovered agent picker shows Dammy and the synthetic agent ID. |

The browser checks also staged unchanged forms for all three editors, created a project with a reference, rejected a token-like value, blocked a fast preset on high-risk work, and repaired missing isolation before applying a synthetic binding. Applying the tightened example produced a disabled no-op on the next plan.

## Repeat the loopback check

Use separate terminals for the mock and Vite. The mock defaults to port 8788 and source `fixture`, which Live rejects. These commands opt into synthetic live-shaped responses on a separate port.

```sh
MOCK_REGISTRY_PORT=18788 MOCK_REGISTRY_AS_LIVE=1 node --experimental-strip-types server/mock-registry.ts
```

```sh
DAMTOWN_API_ORIGIN=http://127.0.0.1:18788 npm run dev -- --host 127.0.0.1 --port 15174
```

1. Open Registry and select Live registry. Edit the Atlas payments spend cap, stage the change, run the plan and apply. Verify the revision advances and a second unchanged apply is disabled.
2. Select Promote for Sage. Verify empty evidence cannot be submitted. Enter synthetic evaluation results and approve. Retire a binding with a reason and check History.
3. Restart the mock with `MOCK_REGISTRY_STATUS` set to `401`, `403` or `503` and reload. The UI should show an access or availability message without sample data. Browser checks also injected 403 during planning and verified the loaded records disappeared.

The mock resets on restart and simulates policy only for UI testing. Authenticated backend behavior, persistent idempotency and real discovery still need joint browser evidence for 2.1.
