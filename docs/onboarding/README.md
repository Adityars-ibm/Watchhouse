# Authenticated onboarding verification

The checks used local, isolated SQLite databases and injected provider responses. No live repository or DAM agent was used. For setup instructions see the [project README](../../README.md#1-add-your-first-project).

## Automated checks

- `npm test` passed all 174 tests. The [onboarding suite](../../tests/onboarding.test.mjs) covers contract validation, startup, read consent, scan limits, revision changes, owner isolation, transactional rollback, restart, duplicate imports, changes to team membership and session revocation.
- A loopback test signed in with a test session and added an idea and a GitHub project. It verified that a later Registry mapping preserved the assignment ID, that retirement invalidated an in-flight observation and that revoked sessions could no longer read the portfolio.
- The planning test forced an enqueue failure after the first participant and verified rollback. It retried a command after a worker interruption, checked the two distinct submissions and verified blind positions, reveal and a request for more evidence without an issue intent.
- `npm run typecheck:server` and `npm run build` passed. `openspec validate --all --strict --no-interactive` passed all 11 items.

## Browser checks

Chrome used a clean owner session, a temporary database, a test GitHub reader and no DAM connection. The document and open dialog fit both viewport widths without horizontal scrolling.

| Check | Mobile | Desktop |
| --- | --- | --- |
| Sign in and use Enter to start a project | [390px](welcome-390.png) | [1440px](welcome-1440.png) |
| Save the brief in Observe and open the team controls | [390px](home-390.png) | [1440px](home-1440.png) |
| Review an assumption, correct another and inspect gaps | [390px](review-390.png) | [1440px](review-1440.png) |

Escape returned focus to the project picker. Closing the permissions editor left the team dialog open. Discarding a Registry plan kept the first meeting blocked. Connecting the repository preserved the brief, the correction appeared in Memory and the project survived reload. A duplicate import opened the original project. Clearing the session cookie and requesting team details returned the owner to sign-in with private details cleared.

## External verification (live redacted evidence)

The checks below ran separately from the local fixture and browser checks above against a disposable GitHub repository (`Adityars-ibm/dummy-test-repo`) with redacted receipts and zero tokens or secrets recorded.

### Task 6.1 — Live repository scan and revoked-token denial

- **Target repository:** `https://github.com/Adityars-ibm/dummy-test-repo` (project `Dummy Calculator Demo`, `project-374674ba-44f0-4d75-9984-7fe0ad4b8fdf`).
- **Pinned baseline revision:** `d01070ed8ba834fe6abda40351b0a8711e14dbc5` (scanned `2026-12-21T04:34:56.089Z`, reviewed `2026-12-21T04:34:57.014Z` by `local-owner`).
- **Coverage and gaps:** Produced `3` findings (`Features`: `README.md` documentation available; `Assumption`: default branch represents deployed application, kept open for review; `Issues`: `1` open issue in first `1` result) and `5` expected coverage gaps on the minimal repo (`Architecture`, `Dependencies`, `Tests`, `OpenSpec`, `Risk` — insufficient evidence).
- **Revoked/invalid token denial:** Invoking `githubReader(['Adityars-ibm/dummy-test-repo'], '<redacted-invalid-token>')` against the live GitHub API threw `IntakeError` with HTTP status `403` (`Repository access denied.`) after `1` `GET` request to `/repos/Adityars-ibm/dummy-test-repo` and `0` non-`GET` writes.
- **Repository writes during onboarding:** `0` writes performed.

### Task 6.2 — Live planning meeting, idempotent retry and budget usage

- **Runtime note:** This live check ran against the local Bob Shell runtime (`WATCHHOUSE_PROVIDER=bob`, `bobAvailable: true`, `damConfigured: true`) rather than a remote deployed DAM server, while exercising the full Run Control, Rooms, Registry and Budget pipeline.
- **Team & budget configuration:** Team Registry revision `2` with `4` isolated local Bob Shell agents (`bob-manager`, `bob-researcher`, `bob-builder`, `bob-reviewer`), autonomy level L2 (`Develop`), `$5.00` spend cap.
- **Meeting & idempotency:** First planning meeting created room `room-planning-6ddf116c` (present once in `GET /api/v1/rooms?projectId=project-374674ba-44f0-4d75-9984-7fe0ad4b8fdf` alongside the two subsequent Phase 1/2 planning rooms, `3` rooms total). An immediate duplicate retry with the identical `idempotencyKey` returned the same `roomId` and produced no duplicate runs.
- **Provider receipts (first planning meeting, `2` completed runs):**
  - `run-19207f29-81cd-4785-813d-4dee72717dab` (`binding-bob-manager`, session `bob-run-19207f29-81cd-4785-813d-4dee72717dab`, `pinnedRevision: 2`, `completed`, `$0.128626`).
  - `run-2f2e9f40-fb89-4100-87a2-7c1cfbd44553` (`binding-bob-researcher`, session `bob-run-2f2e9f40-fb89-4100-87a2-7c1cfbd44553`, `pinnedRevision: 2`, `completed`, `$0.085660`).
  - Combined first-meeting spend: `$0.214286` (within the `$5.00` cap).
- **Repository writes during planning:** `0` GitHub writes performed during planning.

### Subsequent end-to-end demo evidence (beyond 6.1/6.2)

- **Run Control & budget totals:** `GET /api/v1/runs` reports `12` completed runs (zero failures) across the roadmap, Phase 1 CLI Calculator (`room-planning-02569e6b`), and Phase 2 HTTP Service (`room-planning-11907db1`) with `$1.04 / $5.00` total spend (`$1.044722`, `budgetExhausted: false`).
- **GitHub delivery PRs (separate from onboarding/planning):**
  - Phase 1 PR #4 (`ca9db264fcccc05bb7d6554ebbf7db6af6787c07`): `dam/peer-review` passed (`2/2` eligible approvals), merged into `main` (`0d7e9c6a641d2bdde6e6b9c0cee142a6a0e062ae`).
  - Phase 2 PR #5 (`683842ef863256ad772e89902b98b0b5e29a8089`): `dam/peer-review` passed (`2/2` eligible approvals), reuses `calc/engine.mjs` unchanged, open for inspection.
- **Memory & Research:** Verified `1` OnboardingReport linked to the pinned revision, `7` `assignment_handoff` records, `4` `project_decision` records (including promoted `mem-handoff-84dc9b56-bc26-4047-820f-a4b8109a18f7`), and `5` distinct Research signals demonstrating RICE ranking (`270`, `153`, `136`, `72`, `56`) with the bounded `3/3` cap (`2` `backlog_overflow`).
