# Watchhouse Runs · Astra delivery

Package 04 [task 1.3](../openspec/changes/add-run-control/tasks.md) is complete. Open **Runs** next to **Registry** in the office header. The default is **Fixture preview**. **Live control** uses the same-origin v2 endpoints.

Only row 1.3 was changed by Astra. The backend rows were already checked by Neon when the checklist was updated. Joint pairing and acceptance remain open under 2.1. No change was archived.

## Scope

- `src/main.tsx` adds the Runs entry and suspends the simulation while a panel is open. `src/style.css` adds scoped layouts, responsive navigation and reduced-motion styles.
- `src/runs/validation.ts` checks snapshots, sources, receipts, budgets, timestamps, required blockers, permissions and risky commands. It orders each project's feed by sequence and merges projects by timestamp.
- `src/runs/Runs.tsx` and `src/runs/client.ts` handle mode isolation, injected fetch, visible-tab polling every 10 seconds, cancellation on exit, command receipts and access loss. Live responses must declare source `live`. The UI checks each receipt against the request, then reloads authoritative state. It never retries a write automatically or infers a terminal state from elapsed time.
- `src/runs/Dashboard.tsx` and `src/runs/Controls.tsx` show project control, supervised runs, lease and revision details, both budgets, cross-project profile capacity and linked activity. The dispatch form suggests binding IDs already observed in the project and accepts a known ID. The live server decides eligibility and reservations.
- `src/runs/fixtures.ts` supports the six frozen examples and local interactions. `server/mock-runs.ts` exposes the same synthetic operations on loopback. `tests/runs-ui.test.mjs` contains 14 Node tests. Evidence is in `docs/astra-runs-screenshots/` and this note.

No dependencies were added by Astra. The provided Run Control spec and three contract files were untracked at the starting revision `2d0722b`. They were left unchanged. The application and tests depend on the supplied v2 contract and fixtures.

## Control behavior

A disabled run-control capability hides all operator controls. Autonomy 0 hides them for that project, including its run rows. Other projects retain their own permissions. Pause and Resume use `canPause`. Freeze and Unfreeze use `canFreeze`. Dispatch checks `canDispatch`, active dispatch state and both budget ceilings. Cancel uses `canCancel`. V2 has no separate reconciliation flag, so Reconcile requires enabled run control, autonomy above zero and an uncertain or explicitly flagged run. Terminal runs have neither action.

Freeze and Cancel require a reason and an explicit confirmation. Both the form and client enforce confirmation. Escape closes without a request. A delayed cancellation remains pending. A frozen fixture parks in-flight runs for reconciliation and leaves other projects alone.

A 401 clears live data and shows a password field. Submission clears the field immediately and posts the value only in the Authorization header to `POST /api/v1/auth/session`. A 200 restarts loading. A 403 clears records and dialogs without a secret prompt. No secret or live snapshot is persisted. Testing used a synthetic value and an intercepted response. The mock has no session endpoint.

## Verification

| Command | Result |
| --- | --- |
| `npm test` | 89 passed, 0 failed. Includes the 64 baseline tests, 14 Runs UI tests and 11 new backend tests. Temporary loopback sockets were enabled for HTTP tests. |
| `npm run build` | TypeScript and production Vite bundle passed. |
| `npx --no-install tsc --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution bundler --allowImportingTsExtensions contracts/*.ts server/mock-runs.ts` | Passed. |
| `openspec validate --all --strict --no-interactive` | 10 passed, 0 failed. |

Headless Chrome used 390 × 844 and 1440 × 980 viewports with reduced motion. All six full-page captures and both dialogs at each width had zero horizontal overflow. Keyboard checks covered the Runs entry, source and scenario selection, Enter, Escape, restored focus and navigating from an event to its run. The controls had zero transition duration under reduced motion. Fixture use made no API requests. Simulation storage stayed unchanged.

## Fixture evidence

| Scenario | Mobile | Desktop | Observed behavior |
| --- | --- | --- | --- |
| Run control | [390 px](astra-runs-screenshots/control-390.png) | [1440 px](astra-runs-screenshots/control-1440.png) | Ada is at 2/2 across projects with one queued assignment. Nova remains eligible. |
| Crash after submit | [390 px](astra-runs-screenshots/crash-390.png) | [1440 px](astra-runs-screenshots/crash-1440.png) | The original run is reconciling. The recovery action checks that run without a duplicate dispatch. |
| Pause during work | [390 px](astra-runs-screenshots/pause-390.png) | [1440 px](astra-runs-screenshots/pause-1440.png) | Atlas offers Resume and keeps existing active work visible. |
| Delayed cancel | [390 px](astra-runs-screenshots/delayed-390.png) | [1440 px](astra-runs-screenshots/delayed-1440.png) | The run shows Cancel requested and pending provider confirmation. |
| Budget exhausted | [390 px](astra-runs-screenshots/budget-390.png) | [1440 px](astra-runs-screenshots/budget-1440.png) | Beacon reaches 300,000 tokens at zero cost. Dispatch is unavailable. |
| Observer only | [390 px](astra-runs-screenshots/observer-390.png) | [1440 px](astra-runs-screenshots/observer-1440.png) | The read-only banner is visible and mutation buttons are absent. |
| Freeze confirmation | [390 px](astra-runs-screenshots/freeze-dialog-390.png) | [1440 px](astra-runs-screenshots/freeze-dialog-1440.png) | The dialog identifies the project and explains pending in-flight work. |
| Cancel confirmation | [390 px](astra-runs-screenshots/cancel-dialog-390.png) | [1440 px](astra-runs-screenshots/cancel-dialog-1440.png) | The dialog identifies the run and warns about delayed acknowledgement. |

## Repeat the synthetic HTTP check

Use two terminals. The default mock port is 8789 and its default response source is `fixture`. The following commands use a separate port and opt into synthetic live-shaped responses for the test.

```sh
MOCK_RUNS_PORT=18789 MOCK_RUNS_AS_LIVE=1 node --experimental-strip-types server/mock-runs.ts
```

```sh
DAMTOWN_API_ORIGIN=http://127.0.0.1:18789 npm run dev -- --host 127.0.0.1 --port 15175
```

1. Open Runs and select Live control. Pause and resume Atlas. Open Cancel, press Escape, then reopen and confirm with a synthetic reason. Choose Reconcile and verify cancellation remains pending.
2. Freeze and unfreeze Atlas. Dispatch a synthetic task using an existing fixture binding such as `agent-atlas-nova`. The mock returns a receipt and the UI reloads the current state.
3. Restart the mock with `MOCK_RUNS_SCENARIO='Observer only'` or set `MOCK_RUNS_STATUS` to 401, 403 or 503. Refresh and check that no operator actions appear. Never enter an actual secret into a mock.

The browser checks additionally intercepted a refresh during an open dialog, mixed autonomy levels, global control disablement, stalled and unknown runs, a mismatched source and opaque errors. The mock resets on restart and cannot establish real provider acceptance, persistent lease behavior or authenticated owner authority. Joint task 2.1 should verify those boundaries with Neon in the approved sandbox. No DAM CLI, real credentials or live provider requests were used here.
