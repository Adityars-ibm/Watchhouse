# Office snapshot v1

This is an agreed interface for parallel development. The route is proposed. It does not exist in the prototype. [Types](office-v1.ts) and [synthetic examples](fixtures.ts) are shared. Coordinate any breaking change before editing them.

## Producer

Codex implements authenticated same-origin `GET /api/v1/office`. Return JSON conforming to OfficeSnapshot with Cache-Control no-store. The browser uses its application session. The server alone handles provider authentication. For the local pilot bind to loopback, validate Host and Origin, and require an owner session. Avoid arbitrary cross-origin access. Do not use a VITE_ credential. A local authenticated development proxy is the integrator's responsibility.

Return 200 with authorized projects only. An empty project list is valid. Distinguish a provider access failure for a known project (forbidden, no agents, null observedAt) from lost application access (omit the project entirely). On provider outage an authorized cached snapshot may be returned as unavailable, retaining the original observedAt. Never retain data after revoked access. Use 401/403 for application session failures and 503 for service unavailability. Error bodies are opaque to the client. No mutation endpoints in v1.

All timestamps are UTC ISO 8601. snapshotAt measures service response time. observedAt is the last confirmed observation for that project, never a proxy for agent progress. IDs are opaque strings. Group by profileId across visible projects. A bindingId belongs to one profile and project. Key runs by bindingId plus run id. Multiple runs per binding are legal. An empty runs list means no observed active work. A null room means unknown location. A role alone never establishes a physical position. Titles, safe tool summaries and blockers may be absent. Never send prompts, raw tool arguments, environment values, session transcripts or provider errors.

Verified DAM `0.3.5` / server `0.3.7` constraints for the producer:
- Run a background parallel poller with per-project cached snapshots. Never shell out sequentially per HTTP request: measured single-call latencies (`approval list` ~1.45s, `agent list` ~1.81s, `session list` ~3.96s) exceed the 15s p95 target once multiplied across agents and polling.
- Parse `stdout` strictly and ignore CLI version-skew warnings written to `stderr`.
- DAM `session.title` is the truncated first user prompt and MUST NOT be forwarded verbatim as `RunView.task` (use a Watchhouse task label or `null`).
- `dam session list` omits `lastToolSummary`, and `dam session show` fetches full transcripts; leave `lastToolSummary: null` by default in v1 and never fetch transcripts for inactive runs.
- DAM has no native `room`, `project`, `profileId`, `role` or `'waiting'` run state. In Milestone A, live DAM agents appear with `room: null` unless mapped by Watchhouse.

## Consumer

Neon implements simulation, explicit fixture preview and explicit read-only live view. Simulation remains the offline default. Use an injectable loader and clock. Simulation and fixture modes never request this endpoint. Production never returns fixture data. Reject mismatched source, unsupported version and malformed responses. Never silently substitute synthetic events.

Poll every 10 seconds while visible with one request in flight, a bounded timeout and immediate refresh on return. Discard late responses after a mode or session change. Replace the complete authorized snapshot. Clear removed projects, expired selections and their details. No cross-account or persistent browser cache. On 401/403 clear all live records immediately. On network or 503 failure show disconnected status and mark any remaining in-memory observations stale. Retry with bounded backoff up to 60 seconds. Do not infer a task is complete from a disconnected provider.

Compute staleness safely across client/server clock skew: `(Date.parse(snapshotAt) - Date.parse(observedAt)) + Math.max(0, localNowMs - receivedAtMs) > 30_000`. Show stale when status is unavailable, observedAt is absent or effective age exceeds 30 seconds. Keep the last known position labeled stale. A forbidden project has no visible prior runs. Refresh timestamps locally. Filter the selected project before grouping identities, counting or opening details. Preserve all assignment links in the portfolio. Never enable pause, cancel, edit, submit or merge actions in observer mode. Spend, control states (`paused`, `cancel_requested`, `cancelled`, `reconnecting`), server capabilities and the live activity feed are v2 (`04 add-run-control`) and require their own reviewed contract.

Deterministic profile and floor placement precedence when grouping by `profileId`:
- Profile `name` and `role`: take from the first visible project with `status === 'ok'` (tie-break lexicographically by `project.id`), falling back to the first visible binding; show per-project role in the inspector if bindings differ.
- Floor avatar room: prefer fresh (`ok`) over stale (`unavailable`), then `blocked` > `running` > `waiting` > `unknown`, then non-null `room` over `null`, then `design` over other rooms, tie-breaking by earliest `startedAt` then `bindingId`/`run.id`. If all runs have `room: null` or `runs` is empty, render in the explicit Unlocated/Idle roster group (never infer room from `role`).

## Shared examples

At fixture time Atlas has three profiles and two runs. Beacon has one stale assignment. The portfolio has three distinct profiles and three runs. Nova has two bindings, one presentation and one stale research task. The recovery snapshot updates the existing Beacon run without creating a duplicate. Use `emptyFixture()` for an empty project list and `edgeCasesFixture()` for a `forbidden` project (`cipher`), two runs on one binding (`delta-echo`), `role: 'unknown'`, `state: 'unknown'` and `room: null`. Also exercise denied HTTP access, timeout and an older response arriving after a mode switch.

```sh
node --experimental-strip-types --input-type=module -e "import {fixture} from './contracts/fixtures.ts'; console.log(JSON.stringify(fixture(), null, 2))"
npx --no-install tsc --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution bundler --allowImportingTsExtensions contracts/*.ts
```
