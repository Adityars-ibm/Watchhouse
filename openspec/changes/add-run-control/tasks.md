## 1. 04 · Codex + Neon

- [x] 1.1 Codex — Define migrations, assignment states, typed commands, outbox receipts, unique keys and an injected provider adapter. Enforce project access and autonomy before reserving capacity.
- [x] 1.2 Codex — Implement atomic spend and capacity reservations across profiles and projects, review capacity, fair queues, reconciliation and pause, resume, freeze and cancel handling.
- [x] 1.3 Neon — Add permission-aware controls and pending, stalled, unknown and recovery states. Require explicit confirmation for risky commands. Keep observer-only mode read-only.
- [x] 1.4 Codex — Test repeated events, lost acknowledgements, stale lease writes, restart, cancellation delay, exhausted budgets and cross-project isolation using two workers and a fake clock.

## 2. Acceptance

- [x] 2.1 Codex + Neon — Map each [scenario](specs/run-control/spec.md) to a test or repeatable check. Run the [baseline commands](../../../docs/roadmap.md#verification) and record results, remaining gaps and the next owner.
