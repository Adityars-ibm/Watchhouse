# Watchhouse

Explore how a shared team of DAM agents could take an idea through two meetings, a manager-owned issue and two independently reviewed pull requests.

**[Neon handoff](NEON_HANDOFF.md)** · [Product specification](SPEC.md) · [Work split and OpenSpec changes](docs/roadmap.md) · [Office v1 contract](contracts/README.md)

The current app simulates an office. The next milestone pairs a read-only DAM connector (Codex, 01) with a client built against synthetic data (Neon, 02). See the [delivery walkthrough](docs/workflow.md) and [existing prototype scenarios](openspec/changes/prototype-watchhouse/specs/control-room/spec.md).

![Simulated Watchhouse office](docs/office.png)

## Run locally

Use Node 22.15 or newer and npm.

```sh
npm ci
npm run dev -- --host 127.0.0.1
```

Open the URL Vite prints. For verification, run `npm test`, `npm run build` and, with the OpenSpec CLI installed, `openspec validate --all --strict --no-interactive`. The change remains open for review.

## Ask a DAM agent

The separate CLI helper sends a real question to one agent. The office remains simulated. If you need a new local configuration, copy `.env.example` to `.env`, set `DAM_SERVER` to the HTTPS deployment URL and choose `DAM_AGENT_ID` from `dam agent list` on that server. Use an existing `dam auth login` session or supply a scoped `DAM_TOKEN` for headless use. Keep credentials out of browser settings and source control.

```sh
npm run dam:ask -- "Which DAM documentation describes sessions and streaming responses?"
```

Each call starts a fresh session and can consume the agent's budget. `DAM_TIMEOUT_SECONDS` limits the CLI wait. The agent may continue working after the CLI stops waiting.

## Try a change

1. Click **Pause** to stop automatic steps. Choose **New idea**, pick a project and a developer, then start research.
2. Present the idea. Create the issue and read the planning responses. Open the spec PR and run one peer review.
3. Describe a blocker and request changes. Submit a revision and observe both approval slots reset. Run two peer reviews and merge the spec.
4. Present the prototype. Reopen the spec if scope changed, or record feedback to continue. Open the code PR, review it twice, and merge. Inspect the decision history.
5. Try **Agents → Add agent**. Enter a reference, team and personality and select multiple projects. Switch projects with the selector beside Watchhouse. Open agents to inspect or pause their assignments. Open **Design room** for current presentations.

## What runs

The demo uses scripted transitions, sample feedback and local IDs. It creates no real issues, PRs, agent instances or deployments. A profile stores personality for the future adapter. It does not invoke a model. Never paste tokens into any field.

The timer processes one action every 18 seconds at 1× while the page runs. Every sixth tick it attempts a research idea from a finite sample list. Pause stops the timer globally. Manual steps still work. Hold freezes an individual item. The office shows one avatar per identity and prioritizes presentations. Open the profile for simultaneous assignments within the selected project scope.

State lives in this browser under `watchhouse:v1`. Use one tab to avoid competing timers. A fresh browser profile starts the sample again. There is no server-side persistence, access control or audit guarantee. Production behavior is described in the workflow.
