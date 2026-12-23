# Watchhouse

Control room for running a reusable team of AI agents across isolated projects — using either **local Bob Shell** or **remote DAM** — from project intake and planning rooms through specs, prototypes, independent peer review, and GitHub delivery.

## Quick Start

Requires **Node.js `22.15+`** and **npm**. No `.env` file or external tokens are needed to get started.

```sh
git clone https://github.com/Adityars-ibm/Watchhouse.git && cd Watchhouse && npm ci && npm start
```

1. Open `http://127.0.0.1:5173`.
2. Click **Sign in** and paste the owner secret printed in your terminal.
3. Click **Add project** (start from an idea with zero extra config, or import from GitHub).

`npm start` (also available as `npm run dev:all`) verifies your Node version, auto-detects local Bob Shell (`bob` on `PATH`) or starts in **Observe mode**, generates a session secret when one isn't already configured, prints your UI/API URLs and secret in a startup banner, and runs both API (`http://127.0.0.1:8787`) and UI (`http://127.0.0.1:5173`) together. Press `Ctrl+C` to stop both cleanly.

Want to explore the UI first without signing in or connecting an agent runtime? Switch **Live** → **Fixture** in the top bar.

![Watchhouse office](docs/office.png)

## What You Can Do

- **Onboard projects safely:** Start from an idea or run a read-only GitHub scan against a pinned commit without executing repo code.
- **Run locally or against DAM:** Switch between **Bob Shell** (local CLI) and **DAM** (remote server) directly from the Office header.
- **Configure isolated teams:** Assign roles, personas, autonomy levels (`Observe` → `Operate`), spend/token caps, and per-project boundaries in **Registry**.
- **Collaborate with guardrails:** Run blind round-1 planning meetings in **Rooms**, rank ideas in **Research**, resolve blockers in **Needs You**, and inspect live outputs, handoffs, and cost in **Runs**.
- **Retain context across runs:** Track shared decisions/handoffs alongside 30-day per-agent private notes in **Memory** that carry into consecutive runs.
- **Deliver with human oversight:** Require independent review (`dam/peer-review`) in **Delivery**, or opt into goal-driven **Manager** orchestration.

---

## Setup Guides

If you want to customize runtimes, workspaces, GitHub access, or Manager mode, copy the template first:

```sh
cp .env.example .env
```

*(You can also run `npm run server:live` and `npm run dev` in separate terminals.)*

### Option A: Local Bob Shell (Fastest Setup)

No remote server required. Make sure the `bob` CLI is signed in locally, then run `npm start` without setting `DAM_SERVER` — Watchhouse automatically detects `bob` on `PATH` and selects `WATCHHOUSE_PROVIDER=bob`.

By default, Watchhouse exposes `bob-manager`, `bob-researcher`, `bob-builder`, and `bob-reviewer` (plus `bob-architect` when Manager mode is enabled). To map projects to local directories and restrict where Bob can run, add to `.env`:

```env
WATCHHOUSE_PROVIDER=bob
WATCHHOUSE_BOB_WORKSPACE_ROOT=/abs/path/to/workspaces
WATCHHOUSE_BOB_PROJECT_WORKSPACES={"my-project-id":"/abs/path/to/repo"}
WATCHHOUSE_BOB_ALLOWED_ROOTS=/abs/path/to/workspaces,/abs/path/to/repo
```

### Option B: Remote DAM

Requires a signed-in `dam` CLI (`dam auth login`) or a `DAM_TOKEN`, plus your `DAM_SERVER` URL.

1. Add `DAM_SERVER=https://<your-dam-host>` to `.env` and make sure `dam auth login` is active (or set `DAM_TOKEN`).
2. **Read-only observation** works out of the box. To map pre-existing DAM agents at startup, create an untracked `bindings.local.json` and set `WATCHHOUSE_BINDINGS_FILE=bindings.local.json`:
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
3. **To let Watchhouse dispatch live DAM runs**, explicitly opt in on the server with only isolated sandbox agents:
   ```env
   WATCHHOUSE_ENABLE_RUN_CONTROL=1
   WATCHHOUSE_LIVE_DAM_RUN=1
   WATCHHOUSE_ENFORCE_BUDGETS=1
   WATCHHOUSE_SANDBOX_AGENTS=agent-id-1,agent-id-2,agent-id-3
   ```

### Optional: GitHub Repository Import & Delivery

- **Read-only repository import (Onboarding):** Set a fine-grained read-only token (`metadata` + `contents`, optional `issues`) and repo allowlist in `.env`, then restart the API:
  ```env
  WATCHHOUSE_IMPORT_TOKEN=<read-only-token>
  WATCHHOUSE_IMPORT_REPOS=owner/repo1,owner/repo2
  ```
- **PR checks & merges (Delivery):** Ensure `gh` is authenticated locally. Delivery automatically uses the project's onboarded repository, or falls back to `WATCHHOUSE_GITHUB_REPO=owner/repo` (and refuses to write if neither is set).
- **Never** put tokens in `VITE_*` variables or commit `.env`.

### Optional: Manager Mode & Scoped MCP Callbacks

- **Manager orchestration:** Set `WATCHHOUSE_MANAGER=1` (plus `WATCHHOUSE_MANAGER_GITHUB_TOKEN` and `WATCHHOUSE_GITHUB_REPO` for GitHub publication) to unlock goal-driven, scheduled, and continuous coordination under the Office brief. See [docs/manager-orchestration.md](docs/manager-orchestration.md).
- **MCP JSON-RPC 2.0 endpoint:** Set `WATCHHOUSE_MCP_TOKENS='[{"token":"...","bindingId":"...","participantId":"...","projectId":"..."}]'` to let agents submit handoffs, room positions, and PR verdicts directly to `POST /api/v1/mcp/rpc`.

---

## Using Watchhouse

1. **Create a project (Office → Add project):**
   - **Start from an idea** to save a brief in `Observe` mode immediately, or
   - **Import from GitHub** to run a read-only scan at a pinned commit, review/correct assumptions, and save the report to **Memory**.
   - You can connect a repository to an existing idea later via **Connect repository**.
2. **Assign your team (Meet your team / Registry):**
   - Choose **Bob Shell** or **DAM** in the runtime picker.
   - Expand **Set up a team from discovered agents**, assign a manager, researcher, builder, and reviewer(s), record workspace isolation evidence, preview **Run plan**, and **Apply**.
   - Set spend/token caps as needed (leave blank for uncapped).
3. **Plan work (Research & Rooms):**
   - Create a pitch in **Research → New research pitch** or click **First meeting** on the project brief to dispatch planning runs.
   - Open **Rooms** to reveal blind round-1 responses, review trade-offs, and record your decision.
4. **Draft specs & build prototypes (Rooms):**
   - In an accepted room, choose **Draft spec**, review and **Approve spec for prototype**, then **Build prototype** and request independent review from another agent.
   - Local prototype approval never pushes, opens PRs, or runs generated code on your host.
5. **Monitor, intervene, and deliver:**
   - **Runs:** Track active/past runs and click any row to inspect output, spend/tokens, MCP handoffs, and timeline — or **Cancel** / **Reconcile**.
   - **Needs You:** Resolve escalations, deadlocks, and approval gates; Watchhouse verifies live run/provider health before resuming work.
   - **Memory:** Review shared decisions/handoffs, add 30-day per-agent private notes for consecutive-run learning, and resolve code-vs-spec drift.
   - **Delivery:** Register PRs, record independent `dam/peer-review` verdicts (reviewers start in `shadow` mode), queue merges, and archive completed changes.

---

## Environment Reference

| Variable | Purpose | Default |
| --- | --- | --- |
| `WATCHHOUSE_OWNER_SECRET` | Owner sign-in secret (min 16 chars) | Generated (`wh-...`) & printed in startup banner |
| `WATCHHOUSE_DB_PATH` | SQLite database file path | `watchhouse.local.sqlite` |
| `WATCHHOUSE_API_PORT` / `WATCHHOUSE_DEV_PORT` | Loopback API & Vite ports (`127.0.0.1` only) | `8787` / `5173` |
| `WATCHHOUSE_PROVIDER` | Default runtime (`bob` or `dam`) | `dam` if `DAM_SERVER` set, `bob` if `bob` CLI found, else Observe mode |
| `WATCHHOUSE_DISABLE_BOB` | Set `1` to disable local Bob Shell | unset |
| `WATCHHOUSE_BOB_AGENTS` | Comma-separated Bob agent IDs | `bob-manager,bob-researcher,bob-builder,bob-reviewer` |
| `WATCHHOUSE_BOB_WORKSPACE_ROOT` / `WATCHHOUSE_BOB_PROJECT_WORKSPACES` / `WATCHHOUSE_BOB_ALLOWED_ROOTS` | Bob working directory & path allowlist config | unset |
| `WATCHHOUSE_BOB_ENABLE_MCP` | Set `1` to enable Watchhouse MCP for Bob runs | `0` |
| `DAM_SERVER` / `DAM_TOKEN` | Remote DAM URL & optional headless token | unset |
| `WATCHHOUSE_ENABLE_RUN_CONTROL`, `WATCHHOUSE_LIVE_DAM_RUN`, `WATCHHOUSE_ENFORCE_BUDGETS`, `WATCHHOUSE_SANDBOX_AGENTS` | Opt-in live DAM execution & budget enforcement | disabled |
| `WATCHHOUSE_IMPORT_TOKEN` / `WATCHHOUSE_IMPORT_REPOS` | Read-only GitHub scan credentials & repo allowlist | unset |
| `WATCHHOUSE_GITHUB_REPO` | Fallback `owner/repo` for Delivery & Manager | unset (uses onboarded repo) |
| `WATCHHOUSE_MANAGER` / `WATCHHOUSE_MANAGER_GITHUB_TOKEN` | Enable Phase 2 Manager (`=1`) & scoped GitHub token | disabled |
| `WATCHHOUSE_MCP_TOKENS` | Scoped per-agent JSON tokens for `/api/v1/mcp/rpc` | unset |
| `WATCHHOUSE_RESEARCH_OPEN_CAP` / `WATCHHOUSE_RESEARCH_WEEKLY_CAP` | Default open/weekly research pitch caps per project | `20` / `20` |

See `.env.example` for the full template (including polling/timeout tuning).

---

## Useful Commands

```sh
npm start                 # Run API + UI together (alias: npm run dev:all)
npm test                  # Run test suite (requires `openspec` CLI on PATH for manager spec tests)
npm run typecheck:server  # Type-check backend
npm run build             # Type-check frontend & build production bundle
npm run dam:ask -- "Your question"  # One-shot question to DAM_AGENT_ID in .env
```

Optional Playwright smoke test (requires `playwright` installed and a running stack):

```sh
WATCHHOUSE_E2E_URL=http://127.0.0.1:5173 WATCHHOUSE_OWNER_SECRET=<secret> npm run test:e2e
```

---

## Further Documentation

Architecture, product specs, API contracts, and contributor docs live in [SPEC.md](SPEC.md), [docs/workflow.md](docs/workflow.md), [docs/manager-orchestration.md](docs/manager-orchestration.md), and [contracts/README.md](contracts/README.md).
