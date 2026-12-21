# Guided onboarding tasks

## 1. Contracts and startup

- [x] 1.1 Codex — Define and document versioned onboarding requests, sanitized responses, owner scope, revision checks and replay behavior under `contracts/`. Add fixtures for empty, idea, import, partial, denied and stale states. Verify valid examples pass and malformed or credential-bearing responses fail contract tests.
- [x] 1.2 Neon — Support authenticated setup-only startup without DAM settings or a default bindings file. Test a clean startup, explicit missing file, malformed file and existing configured observer. Verify no provider calls occur in setup-only mode and document startup in README.
- [x] 1.3 Neon — Add additive SQLite migrations and owner-scoped portfolio reads. Run migration tests twice against both clean and populated databases, verify legacy entries survive and assert that a second owner sees no unauthorized IDs, names or counts.

## 2. Repository assessment and project creation

- [x] 2.1 Neon — Implement the GitHub read adapter and document the scoped server connection. Use a recording fake to verify authorized listing, explicit scan consent, commit pinning, denied access, missing issue grants and zero provider writes.
- [x] 2.2 Neon — Implement bounded extraction and sanitized reports. Test manifests, features, test commands, OpenSpec, risks, unavailable sections, oversized files, symlinks, secret markers and hostile instructions. Assert no commands or agents run and no raw source leaks.
- [x] 2.3 Neon — Add owner-scoped draft, discard, preview and review commands. Test expiry, cancellation, cross-owner denial, source change, correction provenance, unresolved claims and access revoked between preview and save.
- [x] 2.4 Neon — Implement atomic Observe creation and later repository attachment with Registry, Memory and confirmation receipts. Inject a failure after Registry apply and verify rollback. Test duplicate clicks, concurrent imports, replay after restart, changed keys or payloads, stale revisions, preserved bindings and an idea with no credentials.
- [x] 2.5 Neon — Expose reviewed findings and open questions to Memory with explicit project authorization. Verify corrections remain attributable, unresolved claims stay out of reviewed recall and contradictory evidence links to drift without editing approved specs.

## 3. Office and owner experience

- [x] 3.1 Astra — Add the authenticated welcome screen and Portfolio action. Test keyboard navigation, focus restoration, disconnected versus empty states and late responses after mode changes or loss of access.
- [x] 3.2 Astra — Build source selection, idea intake and assessment review with edit, back, cancel, retry and confirmation. Exercise both paths with contract fixtures, including an unavailable GitHub connection, a corrected inference and a skipped question.
- [x] 3.3 Astra — Show the selected project's goal, autonomy, brief or report and next actions in Office. Test reload without agents, later connection of an idea, duplicate repository navigation and merging an observation by project ID without leaking another project's roster.
- [x] 3.4 Astra — Add the evidence and review history view to Memory. Verify source links, coverage gaps, drift and open questions against fixtures. Document the user journey in README and capture keyboard-accessible layouts at 390px and 1440px with no horizontal overflow.

## 4. Team and first meeting

- [x] 4.1 Neon — Refresh authorized observer and run mappings from approved Registry assignments alongside existing file bindings. Test differing binding and agent IDs, retirement, collisions, stale responses, restart and unchanged sandbox allowlists.
- [x] 4.2 Astra — Show role recommendations, optional profile and personality choices, desk previews and Registry policy review. Verify skip, blocked isolation, shadow reviewers and all five autonomy descriptions. Confirm no assignment or level change takes effect from preview alone.
- [x] 4.3 Neon — Implement the first-meeting command through Rooms and Run Control. Test missing goal, absent roles, Observe, freeze, disabled provider, missing grants, exhausted or unenforced caps and capacity. Verify no blocked command dispatches work.
- [x] 4.4 Neon — Persist and reconcile meeting requests. Replay a lost response and a partial participant submission with a fake provider. Verify one room, at most one effective run per participant, blind positions and no issue intent before planning acceptance.
- [x] 4.5 Astra — Present meeting readiness, goal editing, explicit start and room navigation. Verify owners can inspect proposals, request more evidence or defer without implicitly approving delivery. Document the separate execution approval and recovery path.

## 5. Integrated verification

- [x] 5.1 Codex — Run a loopback walkthrough with injected providers for a new owner and an existing portfolio. Verify both intake paths, reload, later agent observation, meeting retry, session revocation and no unauthenticated project creation. Record redacted results.
- [x] 5.2 Codex — Run `npm test`, `npm run typecheck:server`, `npm run build` and `openspec validate --all --strict --no-interactive`. Record the command results and resolve regressions.

## 6. External verification

- [x] 6.1 Neon — With an authorized disposable GitHub repository and a read-only grant, compare findings with the pinned revision, revoke access and retry. Record redacted evidence of correct coverage, denial and zero repository writes separately from fixture results. (Redacted evidence in `docs/onboarding/README.md` under `External verification (live redacted evidence)`.)
- [x] 6.2 Neon — With explicit owner approval, sandbox DAM identities and bounded spend, start one planning meeting and retry the same request. Verify provider receipts, budget usage and one effective meeting with no GitHub writes. Keep live evidence separate from fixture checks. (Verified with local Bob Shell runtime `WATCHHOUSE_PROVIDER=bob`; redacted evidence in `docs/onboarding/README.md` under `External verification (live redacted evidence)`.)
