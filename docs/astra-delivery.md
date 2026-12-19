# Astra delivery · Package 02

[Tasks 1.1–1.5 and 2.1](../openspec/changes/add-live-office/tasks.md) are complete. **Neon owns the remaining 1.6 pairing check** against the authenticated Package 01 endpoint. All evidence here comes from synthetic fixtures, injected transports and loopback HTTP. No live DAM access, credentials or provider freshness measurements were used.

## What changed

- `src/office/projection.ts` validates v1 snapshots and filters before deriving profiles, placements, assignment links and counts. Observations age from server time plus the nonnegative time since receipt.
- `src/office/client.ts` polls while visible every 10 seconds with an 8-second timeout. A failed request retries after 10, 20, 40 and then 60 seconds. A new session can call `start()` again to invalidate previous work. Denial clears the receipt and stops polling.
- `src/office/Observer.tsx`, `src/office/presentation.tsx`, `src/main.tsx` and `src/style.css` implement the three modes, shared pixel floor, roster and inspectors. Unlocated agents stay in the roster. Only Simulation runs the simulator or writes its state. An existing `damtown:v1` save takes precedence. Otherwise the checkout's `watchhouse:v1` key remains in use. No migration or copying occurs.
- `vite.config.ts` forwards `/api/v1` with `changeOrigin: false`. It uses the requested process variable `DAMTOWN_API_ORIGIN` and disables automatic environment file loading.
- `server/mock-office.ts` provides the loopback test service. `server/config/bindings-schema.ts` exports the binding types and pure `validateBindingsConfig(input)`. Only the validated fields are returned on success.
- Tests are in `tests/office-projection.test.mjs`, `tests/office-client.test.mjs` and `tests/bindings-schema.test.mjs`. Evidence and tracking are in this note, `docs/astra-screenshots/` and `openspec/changes/add-live-office/tasks.md`.

No runtime dependencies or package manifest changes were needed for this work. The standalone server type check requires Node declarations. This checkout lacked them, so verification used cached `@types/node` 26.6.6 and its companion `undici-types` in ignored `node_modules`. A clean installation needs those declarations supplied by the backend development toolchain. No v1 contract changes are requested.

## Verification

Node 22.15.1 and Vite 6.4.5 were used. The full suite needed loopback listening enabled for the server test.

| Command | Result |
| --- | --- |
| `npm test` | 39 passed, 0 failed. Includes 8 projection, 7 polling, 5 bindings, 7 simulation and 12 backend tests. |
| `npm run build` | TypeScript and production bundling passed. |
| `npx --no-install tsc --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution bundler --allowImportingTsExtensions contracts/*.ts server/config/bindings-schema.ts server/mock-office.ts` | Passed. |
| `openspec validate --all --strict --no-interactive` | 10 passed, 0 failed. No change archived. |

### Fixture screenshots

Full-page Chrome captures used reduced motion at 390 × 844 and 1440 × 950. All six had zero horizontal overflow.

| Fixture view | Mobile | Desktop | Visible evidence |
| --- | --- | --- | --- |
| Portfolio | [390 px](astra-screenshots/portfolio-390.png) | [1440 px](astra-screenshots/portfolio-1440.png) | Nova appears once in the roster with two assignments. Ada is blocked, Sage idle and Beacon stale. |
| Atlas | [390 px](astra-screenshots/atlas-390.png) | [1440 px](astra-screenshots/atlas-1440.png) | Three profiles, two runs and one blocker. Only Atlas appears in status and assignment details. |
| Edge cases | [390 px](astra-screenshots/edge-390.png) | [1440 px](astra-screenshots/edge-1440.png) | Cipher shows Forbidden, zero agents and no timestamp. Echo has two runs on delta-echo and no floor avatar. |

Keyboard checks at both widths used Tab and native select typeahead for source and project, Enter on roster and floor buttons, and Escape to close the dialog. Focus stayed on the source selector after switching and returned to the roster after closing. The computed avatar animation was `none` with reduced motion. Simulation and fixture preview made zero office requests.

### Reproduce with the mock

Run each command in its own terminal. The default target is `http://127.0.0.1:8787`. To isolate the mock from another service, the checks used `MOCK_OFFICE_PORT=18787` on the first command and `DAMTOWN_API_ORIGIN=http://127.0.0.1:18787` on the second.

```sh
node --experimental-strip-types server/mock-office.ts
npm run dev -- --host 127.0.0.1
```

Through Vite, check `GET /api/v1/health` for mock mode and `GET /api/v1/office?scenario=edge` for the fixture. All nine scenarios passed the proxy check with JSON and `Cache-Control: no-store`. These were `default`, `recovery`, `empty`, `edge`, `401`, `403`, `503`, `slow` and `malformed`. The slow response took at least 10 seconds. `MOCK_OFFICE_SCENARIO` sets the default. Setting `MOCK_OFFICE_HOST=0.0.0.0` failed before listening.

Live rejects the mock's default fixture source. For a synthetic success path, use a browser test route only against the loopback mock. The browser checks used this Playwright pattern before switching to Live. Change `scenario` before the next poll to exercise transitions. The application never adds `asDam`.

```js
let scenario = 'default'
await page.route('**/api/v1/office', route => {
  const url = new URL(route.request().url())
  url.searchParams.set('scenario', scenario)
  url.searchParams.set('asDam', '1')
  return route.continue({ url: url.href })
})
```

## OpenSpec scenario coverage

| [Scenario](../openspec/changes/add-live-office/specs/live-office/spec.md) | Repeated check and outcome |
| --- | --- |
| Source switch | Switch from running Simulation to Live with the slow mock. Loading changes to Disconnected after 8 seconds. No sample agents, activity or mutations appear. The unmodified default mock produces an invalid-response error. |
| Return to simulation | Switch back during a slow request. The same simulation and pause preference remain. Chrome checks compared storage before and after both observer modes and exercised each save key. Client tests also complete an obsolete response and a pending JSON body after cancellation. |
| Two projects | Open Nova in Portfolio and then Atlas. Two assignments become one and the inspector contains no Beacon data. Projection tests also verify Beacon-only counts and placement. |
| Recovery | Select Recovery in fixture preview. Beacon becomes fresh and retains one run keyed by `beacon-nova:b1`. With the mock, a 503 marked both projects and floor avatars stale before recovery replaced the receipt. |
| Access lost | In synthetic Live, filter to Atlas, open Nova, then return 401 or 403 on the next request. Both removed all details, selections, profiles and counts. Additional replacement checks removed a run from an open dialog, then removed the selected project and verified the dialog closed. |

For 1.6, Neon should pair the same-origin read endpoint with the owner session, verify real observation ages, check project revocation and session denial, and record sanitized evidence. The mock cannot establish those results.
