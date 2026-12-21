# Watchhouse

Control room for running a reusable team of DAM agents across isolated projects — taking an idea through evidence-led planning, OpenSpec-first specs, bounded execution, independent peer review, and governed delivery.

[Product specification](SPEC.md) · [Roadmap & work split](docs/roadmap.md) · [Delivery walkthrough](docs/workflow.md) · [Contracts](contracts/README.md)

![Watchhouse office](docs/office.png)

## Status

All nine OpenSpec packages (`01`–`09`, Milestones A–F) plus project onboarding are implemented, verified (`242` passing tests, strict TypeScript checks, production build), and on `main`:

| Milestone | Packages | What Works Today |
| --- | --- | --- |
| A · Observe | `01 add-dam-observer`, `02 add-live-office` | Live read-only DAM CLI observer (`agent list`, `approval list --status pending`, `session list`), background parallel poller, strict prompt redaction, `HttpOnly; SameSite=Strict` owner session auth, Fixture and Live Office UI |
| B · Configure | `03 add-team-registry` | SQLite store (`node:sqlite`), 4-layer persona overlays (Role → Personality → Preset → Flavour), dry-run drift diff, privilege-escalation rejection, cross-project isolation, retired binding history, Registry editor UI |
| C · Operate | `04 add-run-control`, `05 add-team-memory`, `06 add-owner-inbox` | Fenced leases, crash-after-submit reconciliation, hybrid dollar + token budgets, scoped MCP handoff service, 4-layer memory with 30-day private expiry & code-vs-spec drift, Needs You inbox with verified resume |
| D · Collaborate | `07 add-design-rooms` | Blind round-1 positions, two-round deadlock → inbox escalation, deduplicated planning issue intents (`queued_for_08`), demo scope-change reopening of spec gate, zero PR vote authority |
| E · Deliver | `08 add-governed-delivery` | Spec-first trace, `dam/peer-review` check evaluation, independent reviewer eligibility, revision-bound stale approval invalidation, G3 merge queue, single final archive & rollback receipts |
| F · Sustain | `09 add-bounded-research` | Quiet-source precheck (`Autonomy Level 1` on-demand vs `4` scheduled), RICE scoring (`effort > 0`), configurable open/weekly caps (default `20/20`, promotable overflow), deduplication/reconsideration, advisory-only reviewer scorecards |

> **External write boundary:** Live **read-only** observation of `https://dam.res.ibm.com` works today. External **write** adapters (`dam run` / `dam run cancel`, GitHub API writes, and unattended scheduled cron runs) are intentionally disabled/stubbed by default until explicitly enabled.

---

## Run Locally

Requires Node `22.15+` and npm.

### 1. Add your first project

Install dependencies with `npm ci`. Start `npm run dev:all` (or `npm run server:live` and `npm run dev` in separate terminals). Open the Vite URL and sign in with the owner secret. If you haven't configured `WATCHHOUSE_OWNER_SECRET`, the API prints a temporary secret once at startup. The owner session is required for project setup.

- **Start from an idea** saves a name and a first goal in Observe mode. No DAM server, GitHub connection or bindings file is required. A missing default bindings file means no file-based assignments. An explicitly configured missing or malformed file stops startup.
- **Import from GitHub** requires a server-side `WATCHHOUSE_IMPORT_TOKEN` with read-only access to selected repositories and a comma-separated `WATCHHOUSE_IMPORT_REPOS` allowlist such as `example/atlas,example/docs`. Grant metadata and contents read access, plus optional issues read access. Restart the API after editing the server environment. Keep these settings separate from the delivery adapter and never put credentials in Vite variables.
- **Authorize read-only scan** reads the default branch at a pinned revision. The scanner inspects paths, root package metadata, OpenSpec files and a sample of issue metadata. It never runs tests or executes repository code. Review assumptions, correct them or leave them open. Flag a conflict only when the linked specification is approved. Confirm **Add project** to save. Temporary previews expire after 15 minutes.
- **Portfolio → Add project** starts another intake. Select an existing idea and choose **Connect repository** to attach code without changing its brief or team. **View report** opens project Memory with source links and review history.

### Team and first planning meeting

In **Meet your team**, create profiles or assign existing ones to separate discovered DAM agents with verifiable isolation. Review the desk preview, stage permissions and run a Registry plan before applying. You can skip team setup. **Observe** never dispatches agents.

### Run a team from the browser

For local Bob Shell, select Bob in the runtime picker and use a signed-in Bob CLI. For remote DAM, the local server needs a signed-in DAM client, `DAM_SERVER`, `WATCHHOUSE_ENABLE_RUN_CONTROL=1`, `WATCHHOUSE_LIVE_DAM_RUN=1`, `WATCHHOUSE_ENFORCE_BUDGETS=1` and a comma-separated `WATCHHOUSE_SANDBOX_AGENTS` allowlist. This is server configuration. The owner does not need to issue terminal commands for each assignment. With no matching MCP principal, the server collects the final answer from the original DAM session. Existing project-scoped MCP participants continue to submit positions through MCP.

1. In **Meet your team**, expand **Set up a team from discovered agents** on an unassigned Observe project. Choose a manager, a researcher and a builder. Add other specialists as needed. Verify each agent’s workspace and credential isolation, enter a non-secret evidence reference and stage the team. Review **Run plan** before **Apply**. The starter grants Develop access with two concurrent slots. Blank spend and token caps mean uncapped. Registry represents these as zero. Positive caps are enforced using reservations and provider usage.
2. Choose **Research → New research pitch**. Record sources, assumptions, risks, experiment and scoring estimates. Save, review the planning team and start planning. Alternatively use **First meeting** on the project brief. Both routes queue two real runs. Opening an existing pending or accepted pitch resumes its room.
3. In **Rooms**, reveal both responses and record your rationale. Only accepting a plan queues an issue request. A veto blocks acceptance. Check **Runs** for interrupted or unknown submissions before retrying.
4. In the accepted room, choose an agent to **Draft spec**. Read the returned spec and choose **Approve spec for prototype**. Choose a builder and **Build prototype**. Download the proposed patch or request independent review from another agent and profile. The room retains each version and its source. Treat the patch as untrusted until inspected and tested.
5. This workflow ends with a reviewed prototype. Local approval does not authorize a PR, issue creation, merge or deployment. The separate delivery gates still apply. No generated code runs on the Watchhouse host.

See the [onboarding API contract](contracts/ONBOARDING-README.md) and [verification notes](docs/onboarding/README.md).

### 2. Live Read-Only Backend (Paired with DAM + Local SQLite)

1. Copy `.env.example` to `.env`, set `DAM_SERVER` (e.g. `https://dam.res.ibm.com`), and ensure `dam auth login` is active (or set a scoped `DAM_TOKEN`). Never commit `.env` or put tokens in `VITE_*`.
2. Create an untracked `bindings.local.json` (gitignored):
   ```json
   {
     "schemaVersion": 1,
     "bindings": [
       {
         "projectId": "watchhouse-pilot",
         "projectName": "Watchhouse Pilot",
         "profileId": "dammy",
         "bindingId": "agent-4ef462ff77ae1639",
         "displayName": "Dammy",
         "role": "unknown",
         "defaultRoom": null,
         "allowedOwnerIds": ["local-owner"]
       }
     ]
   }
   ```
3. Start the loopback API server and Vite dev server in separate terminals:
   ```sh
   WATCHHOUSE_BINDINGS_FILE=bindings.local.json npm run server:live
   npm run dev -- --host 127.0.0.1
   ```
   Optional environment variables:
   - `WATCHHOUSE_API_PORT` (default `8787`) — loopback API port (`127.0.0.1` only)
   - `WATCHHOUSE_DEV_PORT` (default `5173`) — exact loopback Vite origin allowed by `Host`/`Origin` checks
   - `WATCHHOUSE_DB_PATH` (default `watchhouse.local.sqlite`, gitignored) — SQLite database path
   - `WATCHHOUSE_OWNER_SECRET` — bootstrap bearer secret (if omitted, an ephemeral secret is printed once to local stdout)
   - `WATCHHOUSE_POLL_INTERVAL_MS` (default `8000`) — background DAM poll interval
   - `WATCHHOUSE_ENABLE_RUN_CONTROL=1` — enables the `/api/v1/runs*` mutation routes (paired with `WATCHHOUSE_LIVE_DAM_RUN=1` + `WATCHHOUSE_SANDBOX_AGENTS` for DAM, or local Bob Shell via `WATCHHOUSE_PROVIDER=bob`)
   - `WATCHHOUSE_RESEARCH_OPEN_CAP` / `WATCHHOUSE_RESEARCH_WEEKLY_CAP` (default `20`) — default open/weekly research pitch caps per project
4. Switch any panel to **Live** mode and enter `WATCHHOUSE_OWNER_SECRET` in the in-memory `Owner session required` prompt (or call `POST /api/v1/auth/session` with `Authorization: Bearer <secret>`), which sets an `HttpOnly; SameSite=Strict` cookie.

---

## Verify

```sh
npm test
npm run typecheck:server
npm run build
npm run test:e2e
openspec validate --all --strict --no-interactive
```

> Loopback HTTP integration tests require permission to bind and connect to `127.0.0.1`. Node `22.15` emits experimental warnings for `--experimental-strip-types` and `node:sqlite`; exit codes and JSON responses are unaffected.

---

## Ask a DAM Agent (One-Shot Helper)

The standalone helper sends one real question to a configured agent using `.env` (`DAM_SERVER`, `DAM_AGENT_ID`, `DAM_TIMEOUT_SECONDS`):

```sh
npm run dam:ask -- "Which DAM documentation describes sessions and streaming responses?"
```

Each call starts a fresh session and can consume the agent's budget.

---

## Running a Real End-to-End Pilot on a Disposable Repository

You can **observe** real working DAM agents live today (`server:live` + external `dam run` / `npm run dam:ask`). To have **Watchhouse itself drive a full end-to-end run** on a real dummy/disposable GitHub repository (dispatching agents, running meetings, opening PRs, checking `dam/peer-review`, and merging), you need:

### 1. External Prerequisites (You Provide)
- **A disposable GitHub repository** with branch protection requiring CI + the `dam/peer-review` status check.
- **At least 2–3 distinct DAM agents** on your DAM server (e.g., manager/researcher, developer author, and independent QA/peer reviewer) — each in an isolated container with scoped access to that disposable repository (independent reviewer cannot be the author or an alias).
- **A scoped GitHub App or fine-grained token** restricted strictly to the disposable repository (permissions: issues, pull requests, contents, checks) — stored server-side only, never in the browser or `.env` committed to git.

### 2. Real External Adapters (Implemented, Opt-In via Environment Variables)
All three real adapters are implemented behind safe opt-in env flags so default runs never mutate external state:
1. **Live DAM execution provider ([server/runs/dam-run-provider.ts](server/runs/dam-run-provider.ts)):**
   Enable with `WATCHHOUSE_ENABLE_RUN_CONTROL=1`, `WATCHHOUSE_LIVE_DAM_RUN=1`, and `WATCHHOUSE_SANDBOX_AGENTS=<agentId1>,<agentId2>`. Runs bounded `dam run --async --prompt-file -`, `dam run cancel`, `dam run get`, and `dam metrics` (combining dollar spend caps and token caps for zero-cost internal models).
2. **Real GitHub delivery adapter ([server/delivery/github-adapter.ts](server/delivery/github-adapter.ts)):**
   Uses async `gh` CLI subprocesses outside SQLite transactions, resolving the repository per project from onboarding metadata (`project_intake.review_json`) with `WATCHHOUSE_GITHUB_REPO=<owner>/<repo>` as fallback, and failing closed when unconfigured. Posts `dam/peer-review` commit statuses, enforces `shadowComparisonMode: true` without merging until enabled, merges with `--match-head-commit`, and records non-destructive archive/rollback audit-issue receipts.
3. **Live MCP JSON-RPC 2.0 endpoint ([server/mcp/http-server.ts](server/mcp/http-server.ts)):**
   Enable with `WATCHHOUSE_MCP_TOKENS='[{"token":"...","bindingId":"...","participantId":"...","projectId":"..."}]'`. Exposes `POST /api/v1/mcp/rpc` with timing-safe per-agent bearer scoping for `watchhouse_submit_handoff`, `watchhouse_submit_room_position`, and `watchhouse_submit_pr_verdict`.

*(Optional)* Default Owner Inbox verification callbacks in `server/index.ts` check live run/room/provider health before resuming work so **Needs You** verifies dependencies before clearing blockers.

---

## Key Contracts & Delivery Notes

- **Contracts (`contracts/`):** [office-v1.ts](contracts/office-v1.ts) · [registry-v1.ts](contracts/registry-v1.ts) · [run-control-v2.ts](contracts/run-control-v2.ts) · [memory-v1.ts](contracts/memory-v1.ts) · [inbox-v1.ts](contracts/inbox-v1.ts) · [rooms-v1.ts](contracts/rooms-v1.ts) · [delivery-v1.ts](contracts/delivery-v1.ts) · [research-v1.ts](contracts/research-v1.ts)
- **Delivery evidence (`docs/`):**
  - Milestone A (`01`–`02`): [neon-delivery.md](docs/neon-delivery.md) · [astra-delivery.md](docs/astra-delivery.md)
  - Milestone B (`03`): [neon-registry-delivery.md](docs/neon-registry-delivery.md) · [astra-registry-delivery.md](docs/astra-registry-delivery.md)
  - Milestone C (`04`–`06`): [neon-runs-delivery.md](docs/neon-runs-delivery.md) · [astra-runs-delivery.md](docs/astra-runs-delivery.md) · [neon-memory-inbox-delivery.md](docs/neon-memory-inbox-delivery.md) · [astra-memory-inbox-delivery.md](docs/astra-memory-inbox-delivery.md)
  - Milestone D (`07`): [neon-rooms-delivery.md](docs/neon-rooms-delivery.md) · [astra-rooms-delivery.md](docs/astra-rooms-delivery.md)
  - Milestones E & F (`08`–`09`): [neon-delivery-research-delivery.md](docs/neon-delivery-research-delivery.md) · [astra-delivery-research-delivery.md](docs/astra-delivery-research-delivery.md)

## Phase 2 manager pilot

See [manager setup, delivery gates and recovery](docs/manager-orchestration.md). The coordinator is disabled by default. Set `WATCHHOUSE_MANAGER=1` to enable it with the selected Bob Shell or DAM runtime.
