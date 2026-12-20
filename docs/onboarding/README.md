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

## External checks still open

The [OpenSpec task list](../../openspec/changes/add-project-onboarding/tasks.md) tracks disposable GitHub verification and a separately approved, budgeted sandbox DAM meeting. Local evidence does not establish live provider behavior.
