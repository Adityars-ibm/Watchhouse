# Phase 2 implementation tasks

## 1. Policy and contracts

- [x] 1.1 Codex — Define versioned policy, goal, plan, action and event contracts. Exercise valid, stale, malformed and unauthorized fixtures across clients and server.
- [x] 1.2 Neon — Extend Registry preview, apply and migration. Test all level and initiative combinations, unchanged existing schedules, concurrent edits and restriction expiry after revocation.
- [x] 1.3 Neon — Centralize effective action checks across orchestration entry points. Test denied, approval-required and automatic actions, sensitive overrides and missing grants.
- [x] 1.4 Astra — Build Registry controls with effective permissions and limiting reasons. Verify keyboard operation, rejected changes and previews without side effects.

## 2. Durable coordination

- [x] 2.1 Neon — Add project-scoped persistence, authenticated commands and event reads. Test duplicate keys, changed payloads, revoked sessions and cross-project isolation.
- [x] 2.2 Neon — Route a pinned Bob Shell or DAM manager through Run Control using reviewed Memory and eligible bindings. Test scoped context, disabled providers, runtime mismatch and budget reservations.
- [x] 2.3 Codex — Validate plans and compute ready steps. Test independent branches, cycles, stale revisions, invalid bindings, mandatory gates and bounded replanning.
- [x] 2.4 Neon — Add fenced claims and effect reconciliation. Inject crashes before and after submission, delayed responses and cancellation. Verify no duplicate effects or false completion.
- [x] 2.5 Neon — Implement Manual and Goal-driven starts plus L4 scheduled and continuous triggers. Test replay, idle behavior, missed ticks, cooldown, exhausted limits and freeze with a fake clock.

## 3. Delivery and supervision

- [x] 3.1 Neon — Connect Rooms acceptance to GitHub issue publication and Delivery registration. Test missing repositories, vetoes, repeated decisions and lost responses with an injected adapter.
- [x] 3.2 Neon — Prepare isolated workspaces and spec branches. Verify failed isolation, invalid OpenSpec changes, missing approvals and prototype-only approval block implementation.
- [x] 3.3 Codex — Coordinate task handoffs, trusted tests, demos and amendment loops. Verify scope changes pause dependent tasks and require a fresh demo.
- [x] 3.4 Neon — Enforce both PR gates, human L2 merges and eligible L3+ queueing. Test reviewer conflicts, stale evidence, security veto, one archive, parent closure and Memory receipts.
- [x] 3.5 Astra — Show goal progress, costs, decisions, evidence and controls in Office and Inbox. Verify stale approvals, denial, pause, freeze, cancellation and recovery at 390px and 1440px.
- [x] 3.6 Codex — Run a fixture walkthrough from goal through both merges with a crash and amendment. Record sanitized results for npm test, npm run typecheck:server, npm run build and openspec validate --all --strict --no-interactive. Document disable and recovery steps.

## 4. External verification

- [ ] 4.1 Codex — Check onboarding tasks 6.1 and 6.2 separately. Record actual pilot prerequisites, disposable repository, isolated bindings for the selected provider, independent reviewers, explicit grants and bounded spend before live execution.
- [ ] 4.2 Neon — With owner authorization run one L2 Goal-driven feature. Capture redacted live evidence of one issue, two independently reviewed PR stages, human merges, demo, one archive, costs and verified closure. Keep fixture and live results separate.
- [ ] 4.3 Codex — In an approved sandbox verify freeze and restart during a pending action, then reconcile without duplicates. Report untested higher levels separately from the L2 pilot.

## Implementation evidence

See [pilot notes](../../../docs/manager-orchestration.md) and [manager checks](../../../tests/manager.test.mjs). Checked tasks refer to local behavior and injected provider evidence only. The policy editor sits in Office beside the project brief and uses Registry grants and revisions. Local checks passed for all 20 level and initiative combinations, the isolated policy preview and simulated pause, resume, freeze, unfreeze, cancellation and rejected preview controls at 390px and 1440px. Keyboard discard restored the goal view. The browser checks used fixture responses. No live task is marked complete.

- `npm test` passed 217 tests, including 20 manager tests.
- `npm run typecheck:server` and `npm run build` passed. Vite flagged the main bundle over 500 kB.
- `openspec validate --all --strict --no-interactive` passed all 12 items.
